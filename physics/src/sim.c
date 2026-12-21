// sim.c — deterministic kernel: world lifecycle, TRK1 parsing, lap logic,
// state export, FNV-1a-64 state hash. See docs/CONTRACTS.md §1, §8 (binding).

#include "sim/sim.h"
#include "road.h"
#include "vehicle.h"

#include "box3d/box3d.h"

#include <math.h> // sqrtf only (IEEE-754 exact, bit-stable in wasm)
#include <stdlib.h>
#include <string.h>

// ---------------------------------------------------------------------------
// Track data (parsed TRK1, CONTRACTS §8)
// ---------------------------------------------------------------------------

// Centerline samples are stored directly as RoadSample (road.h) — the
// analytic road surface borrows the array.
typedef RoadSample CenterlineSample;

typedef struct Track
{
	CenterlineSample* samples;
	uint32_t sample_count;
	uint32_t* checkpoints; // ascending centerline indices
	uint32_t checkpoint_count;

	// Geometry retained for the lifetime of the mesh shape (Box3D keeps a
	// reference to b3MeshData; the def arrays below are cloned by b3CreateMesh).
	b3MeshData* mesh;

	// Analytic road surface for wheel contact (docs/ROAD-SURFACE.md §1).
	// Borrows `samples`; owns its precomputed smoothed-curvature array.
	Road road;

	uint32_t spawn_index;
	float spawn_yaw;
} Track;

#define SIM_COL_HASH_SIZE 8192u
#define SIM_COL_HASH_MASK ( SIM_COL_HASH_SIZE - 1u )

typedef struct Sim
{
	b3WorldId world;
	int world_valid;
	Track track;
	int track_valid;
	Vehicle vehicle;

	SimStateV1 state;

	// Lap tracking
	uint32_t nearest_idx;	// centerline sample nearest to the car
	uint32_t lap_start_tick;
	uint32_t lap_invalid;	// sticky until next start-line crossing
	uint32_t lap_time_ticks;
	uint32_t last_status;

	// ABI 1.6: TRK1 v2 prop metadata, registered world colliders, and
	// per-tick impact event ring buffer.
	SimColliderRuntime* track_props;
	uint32_t track_prop_count;
	uint16_t* track_tire_indices;
	uint32_t track_tire_count;

	SimColliderRuntime world_colliders[SIM_MAX_WORLD_COLLIDERS];
	uint32_t world_collider_count;
	uint16_t frangible_indices[SIM_MAX_WORLD_COLLIDERS];
	uint32_t frangible_count;
	uint16_t world_tire_indices[SIM_MAX_WORLD_COLLIDERS];
	uint32_t world_tire_count;
	uint32_t col_hash_keys[SIM_COL_HASH_SIZE];
	uint16_t col_hash_vals[SIM_COL_HASH_SIZE]; // index + 1; 0 = empty

	SimImpactEvent impacts[SIM_MAX_IMPACTS];
	uint32_t impact_count;
} Sim;

static Sim g_sim; // zero-initialized: world_valid = 0, track_valid = 0

// Incremental nearest-centerline search window (samples each direction).
#define SIM_SEARCH_WINDOW 12

// TRK1 v2 static props (CONTRACTS §8): hard cap on prop_count and the packed
// on-disk record stride (type u16, _pad u16, pos f32[3], yaw f32, half f32[3],
// reserved u32 — 36 bytes).
#define SIM_MAX_PROPS 4096u
#define SIM_PROP_RECORD_SIZE 36u

// One parsed v2 prop record (parse-time only — the Box3D static body created
// from it lives and dies with the world).
typedef struct TrackProp
{
	uint16_t type; // 0 tire_stack, 1 armco_segment, 2 wall_generic (render-only)
	b3Vec3 pos;	   // world-space center of the collision box
	float yaw;	   // rotation about +Y (radians)
	b3Vec3 half;   // box half-extents (m)
} TrackProp;

// ---------------------------------------------------------------------------
// FNV-1a-64 (CONTRACTS §1.4)
// ---------------------------------------------------------------------------

#define FNV_OFFSET 0xcbf29ce484222325ull
#define FNV_PRIME 0x00000100000001b3ull

static uint64_t sFnv1a64( uint64_t h, const void* data, size_t len )
{
	const unsigned char* p = (const unsigned char*)data;
	for ( size_t i = 0; i < len; ++i )
	{
		h ^= (uint64_t)p[i];
		h *= FNV_PRIME;
	}
	return h;
}

// Hash exactly: tick, chassis pos/quat/vel/angvel, all wheel state, checkpoint
// mask. In SimStateV1 the first group is contiguous: bytes [0, 184).
static uint64_t sStateHash( const SimStateV1* s )
{
	uint64_t h = FNV_OFFSET;
	h = sFnv1a64( h, s, 184 );
	h = sFnv1a64( h, &s->checkpoint_mask, 4 );
	return h;
}

// ---------------------------------------------------------------------------
// TRK1 parsing — IEEE bit-pattern reads via memcpy, no text parsing.
// ---------------------------------------------------------------------------

typedef struct Reader
{
	const unsigned char* p;
	size_t len;
	size_t off;
	int fail;
} Reader;

static uint16_t sReadU16( Reader* r )
{
	uint16_t v = 0;
	if ( r->off + 2 > r->len )
	{
		r->fail = 1;
		return 0;
	}
	memcpy( &v, r->p + r->off, 2 );
	r->off += 2;
	return v;
}

static uint32_t sReadU32( Reader* r )
{
	uint32_t v = 0;
	if ( r->off + 4 > r->len )
	{
		r->fail = 1;
		return 0;
	}
	memcpy( &v, r->p + r->off, 4 );
	r->off += 4;
	return v;
}

static uint64_t sReadU64( Reader* r )
{
	uint64_t v = 0;
	if ( r->off + 8 > r->len )
	{
		r->fail = 1;
		return 0;
	}
	memcpy( &v, r->p + r->off, 8 );
	r->off += 8;
	return v;
}

static float sReadF32( Reader* r )
{
	uint32_t bits = sReadU32( r );
	float f;
	memcpy( &f, &bits, 4 );
	return f;
}

static void sFreeTrack( Track* t )
{
	road_free( &t->road );
	free( t->samples );
	free( t->checkpoints );
	if ( t->mesh != NULL )
	{
		b3DestroyMesh( t->mesh );
	}
	memset( t, 0, sizeof( *t ) );
}

static void sColliderMaterialProps( uint16_t kind, uint16_t material, float* out_friction, float* out_restitution )
{
	switch ( kind )
	{
		case SIM_COLLIDER_TIRE_STACK:
			*out_friction = 0.95f;
			*out_restitution = 0.04f;
			return;
		case SIM_COLLIDER_ARMCO_RAIL:
			*out_friction = 0.42f;
			*out_restitution = 0.08f;
			return;
		case SIM_COLLIDER_CONCRETE_WALL:
			*out_friction = 0.78f;
			*out_restitution = 0.05f;
			return;
		case SIM_COLLIDER_TREE_TRUNK:
			*out_friction = 0.72f;
			*out_restitution = 0.06f;
			return;
		case SIM_COLLIDER_BOULDER:
			*out_friction = 0.80f;
			*out_restitution = 0.06f;
			return;
		case SIM_COLLIDER_BREAKABLE_POST:
			*out_friction = 0.55f;
			*out_restitution = 0.07f;
			return;
		case SIM_COLLIDER_FLOODLIGHT_MAST:
			*out_friction = 0.48f;
			*out_restitution = 0.08f;
			return;
		default:
			break;
	}
	switch ( material )
	{
		case SIM_MAT_RUBBER:
			*out_friction = 0.95f;
			*out_restitution = 0.04f;
			return;
		case SIM_MAT_STEEL:
			*out_friction = 0.42f;
			*out_restitution = 0.08f;
			return;
		case SIM_MAT_CONCRETE:
			*out_friction = 0.78f;
			*out_restitution = 0.05f;
			return;
		case SIM_MAT_WOOD:
			*out_friction = 0.72f;
			*out_restitution = 0.06f;
			return;
		case SIM_MAT_ROCK:
			*out_friction = 0.80f;
			*out_restitution = 0.06f;
			return;
		default:
			*out_friction = 0.75f;
			*out_restitution = 0.05f;
			return;
	}
}

static uint32_t sColHashSlot( uint32_t id )
{
	uint32_t h = id * 2654435761u;
	return h & SIM_COL_HASH_MASK;
}

static void sColHashInsert( Sim* sim, uint32_t id, uint16_t index1 )
{
	uint32_t slot = sColHashSlot( id );
	for ( uint32_t probe = 0; probe < SIM_COL_HASH_SIZE; ++probe )
	{
		uint32_t idx = ( slot + probe ) & SIM_COL_HASH_MASK;
		if ( sim->col_hash_vals[idx] == 0u || sim->col_hash_keys[idx] == id )
		{
			sim->col_hash_keys[idx] = id;
			sim->col_hash_vals[idx] = index1;
			return;
		}
	}
}

static void sClearWorldColliders( Sim* sim )
{
	if ( sim->world_valid )
	{
		for ( uint32_t i = 0; i < sim->world_collider_count; ++i )
		{
			SimColliderRuntime* c = &sim->world_colliders[i];
			if ( !c->is_frangible && b3Body_IsValid( c->body ) )
			{
				b3DestroyBody( c->body );
			}
		}
	}
	sim->world_collider_count = 0u;
	sim->frangible_count = 0u;
	sim->world_tire_count = 0u;
	memset( sim->col_hash_vals, 0, sizeof( sim->col_hash_vals ) );
}

static void sTeardownWorld( void )
{
	if ( g_sim.world_valid )
	{
		vehicle_destroy( &g_sim.vehicle );
		b3DestroyWorld( g_sim.world );
		g_sim.world_valid = 0;
	}
	free( g_sim.track_props );
	g_sim.track_props = NULL;
	g_sim.track_prop_count = 0u;
	free( g_sim.track_tire_indices );
	g_sim.track_tire_indices = NULL;
	g_sim.track_tire_count = 0u;
	g_sim.world_collider_count = 0u;
	g_sim.frangible_count = 0u;
	g_sim.world_tire_count = 0u;
	memset( g_sim.col_hash_vals, 0, sizeof( g_sim.col_hash_vals ) );
	g_sim.impact_count = 0u;
	if ( g_sim.track_valid )
	{
		sFreeTrack( &g_sim.track );
		g_sim.track_valid = 0;
	}
}

int32_t sim_load_track( sim_ptr_t ptr, uint32_t len )
{
	sTeardownWorld();
	memset( &g_sim.state, 0, sizeof( g_sim.state ) );
	g_sim.last_status = SIM_STATUS_ERROR;

	Reader r = { .p = (const unsigned char*)(uintptr_t)ptr, .len = len, .off = 0, .fail = 0 };

	// Header
	if ( len < 28 )
	{
		return SIM_ERR_TRUNCATED;
	}
	uint32_t magic = sReadU32( &r );
	if ( magic != 0x4B525453u ) // "STRK" little-endian: S,T,R,K
	{
		return SIM_ERR_BAD_MAGIC;
	}
	uint16_t version = sReadU16( &r );
	if ( version != 1 && version != 2 )
	{
		return SIM_ERR_BAD_VERSION;
	}
	uint16_t checkpoint_count = sReadU16( &r );
	(void)sReadU64( &r ); // seed (provenance only)
	uint32_t sample_count = sReadU32( &r );
	uint32_t vertex_count = sReadU32( &r );
	uint32_t triangle_count = sReadU32( &r );

	if ( sample_count < 8 || sample_count > 1000000 || vertex_count < 3 || vertex_count > 4000000 ||
		 triangle_count < 1 || triangle_count > 8000000 || checkpoint_count < 1 || checkpoint_count > 32 )
	{
		return SIM_ERR_BAD_COUNTS;
	}

	// Total size check before allocating. For v2 the prop count lives at a
	// computable offset (right after the v1 tail), so it is peeked and folded
	// into the size check here — still BEFORE any allocation.
	size_t need = 28 + (size_t)40 * sample_count + (size_t)4 * checkpoint_count + (size_t)12 * vertex_count +
				  (size_t)12 * triangle_count + 12;
	uint32_t prop_count = 0;
	if ( version >= 2 )
	{
		if ( (size_t)len < need + 4 )
		{
			return SIM_ERR_TRUNCATED;
		}
		memcpy( &prop_count, r.p + need, 4 );
		if ( prop_count > SIM_MAX_PROPS )
		{
			return SIM_ERR_BAD_COUNTS;
		}
		need += 4 + (size_t)SIM_PROP_RECORD_SIZE * prop_count;
	}
	if ( (size_t)len < need )
	{
		return SIM_ERR_TRUNCATED;
	}

	Track* t = &g_sim.track;
	t->samples = (CenterlineSample*)malloc( sizeof( CenterlineSample ) * sample_count );
	t->checkpoints = (uint32_t*)malloc( sizeof( uint32_t ) * checkpoint_count );
	b3Vec3* verts = (b3Vec3*)malloc( sizeof( b3Vec3 ) * vertex_count );
	int32_t* indices = (int32_t*)malloc( sizeof( int32_t ) * 3 * (size_t)triangle_count );
	if ( t->samples == NULL || t->checkpoints == NULL || verts == NULL || indices == NULL )
	{
		free( verts );
		free( indices );
		sFreeTrack( t );
		return SIM_ERR_ALLOC;
	}
	t->sample_count = sample_count;
	t->checkpoint_count = checkpoint_count;

	for ( uint32_t i = 0; i < sample_count; ++i )
	{
		CenterlineSample* s = &t->samples[i];
		s->pos.x = sReadF32( &r );
		s->pos.y = sReadF32( &r );
		s->pos.z = sReadF32( &r );
		s->up.x = sReadF32( &r );
		s->up.y = sReadF32( &r );
		s->up.z = sReadF32( &r );
		s->tangent.x = sReadF32( &r );
		s->tangent.y = sReadF32( &r );
		s->tangent.z = sReadF32( &r );
		s->width = sReadF32( &r );
	}

	for ( uint32_t i = 0; i < checkpoint_count; ++i )
	{
		t->checkpoints[i] = sReadU32( &r );
		if ( t->checkpoints[i] >= sample_count || ( i > 0 && t->checkpoints[i] <= t->checkpoints[i - 1] ) )
		{
			free( verts );
			free( indices );
			sFreeTrack( t );
			return SIM_ERR_BAD_COUNTS;
		}
	}

	for ( uint32_t i = 0; i < vertex_count; ++i )
	{
		verts[i].x = sReadF32( &r );
		verts[i].y = sReadF32( &r );
		verts[i].z = sReadF32( &r );
	}

	for ( uint32_t i = 0; i < 3 * triangle_count; ++i )
	{
		uint32_t idx = sReadU32( &r );
		if ( idx >= vertex_count )
		{
			free( verts );
			free( indices );
			sFreeTrack( t );
			return SIM_ERR_BAD_GEOMETRY;
		}
		indices[i] = (int32_t)idx;
	}

	t->spawn_index = sReadU32( &r );
	t->spawn_yaw = sReadF32( &r );
	(void)sReadF32( &r ); // reserved

	if ( r.fail || t->spawn_index >= sample_count )
	{
		free( verts );
		free( indices );
		sFreeTrack( t );
		return SIM_ERR_TRUNCATED;
	}

	// --- TRK1 v2: static prop records appended after the v1 tail (CONTRACTS
	// §8). Version 1 blobs never reach this block — their read sequence is
	// byte-identical to the pre-v2 parser. ---
	TrackProp* props = NULL;
	if ( version >= 2 )
	{
		uint32_t prop_count_again = sReadU32( &r );
		(void)prop_count_again; // same bytes peeked for the size check above
		if ( prop_count > 0 )
		{
			props = (TrackProp*)malloc( sizeof( TrackProp ) * prop_count );
			if ( props == NULL )
			{
				free( verts );
				free( indices );
				sFreeTrack( t );
				return SIM_ERR_ALLOC;
			}
		}
		for ( uint32_t i = 0; i < prop_count; ++i )
		{
			TrackProp* pr = &props[i];
			pr->type = sReadU16( &r );
			(void)sReadU16( &r ); // _pad
			pr->pos.x = sReadF32( &r );
			pr->pos.y = sReadF32( &r );
			pr->pos.z = sReadF32( &r );
			pr->yaw = sReadF32( &r );
			pr->half.x = sReadF32( &r );
			pr->half.y = sReadF32( &r );
			pr->half.z = sReadF32( &r );
			(void)sReadU32( &r ); // reserved (record stride = 36 bytes)

			// Collision-shape sanity: positive bounded half extents, finite
			// pose (the `>=`/`<=` comparisons reject NaN as well).
			int ok = pr->half.x > 0.0f && pr->half.x <= 100.0f && pr->half.y > 0.0f && pr->half.y <= 100.0f &&
					 pr->half.z > 0.0f && pr->half.z <= 100.0f && pr->pos.x >= -1.0e6f && pr->pos.x <= 1.0e6f &&
					 pr->pos.y >= -1.0e6f && pr->pos.y <= 1.0e6f && pr->pos.z >= -1.0e6f && pr->pos.z <= 1.0e6f &&
					 pr->yaw >= -1.0e4f && pr->yaw <= 1.0e4f;
			if ( !ok )
			{
				free( props );
				free( verts );
				free( indices );
				sFreeTrack( t );
				return SIM_ERR_BAD_GEOMETRY;
			}
		}
		if ( r.fail )
		{
			free( props );
			free( verts );
			free( indices );
			sFreeTrack( t );
			return SIM_ERR_TRUNCATED;
		}
	}

	// --- Build the collision mesh (static triangle soup, mapping decision in NOTES.md) ---
	b3MeshDef meshDef = { 0 };
	meshDef.vertices = verts;
	meshDef.indices = indices;
	meshDef.vertexCount = (int)vertex_count;
	meshDef.triangleCount = (int)triangle_count;
	meshDef.weldVertices = false;	// trackgen emits indexed triangles; welding would be redundant
	meshDef.useMedianSplit = false; // SAH build, deterministic for fixed input
	meshDef.identifyEdges = true;	// adjacency info avoids internal-edge catching

	t->mesh = b3CreateMesh( &meshDef, NULL, 0 );

	// b3CreateMesh clones vertex/index data into the b3MeshData block.
	free( verts );
	free( indices );

	if ( t->mesh == NULL )
	{
		free( props );
		sFreeTrack( t );
		return SIM_ERR_BAD_GEOMETRY;
	}

	// --- Analytic road surface: precompute the smoothed curvature array
	// (S floats, docs/ROAD-SURFACE.md §1). The §6 off-corridor grass fallback
	// is enabled for TRK1 v2 tracks only — v1 tracks must replay bit-identically
	// to the pre-§6 kernel forever (archived laps). ---
	if ( road_load( &t->road, t->samples, sample_count, version >= 2 ) != 0 )
	{
		free( props );
		sFreeTrack( t );
		return SIM_ERR_ALLOC;
	}
	g_sim.track_valid = 1;

	// --- World ---
	b3WorldDef worldDef = b3DefaultWorldDef();
	worldDef.gravity = ( b3Vec3 ){ 0.0f, -9.81f, 0.0f };
	worldDef.enableSleep = false; // the car must always accept forces
	// workerCount = 0 and no task callbacks → Box3D runs strictly
	// single-threaded on the calling thread (no internal scheduler).
	worldDef.workerCount = 0;
	worldDef.enqueueTask = NULL;
	worldDef.finishTask = NULL;

	g_sim.world = b3CreateWorld( &worldDef );
	g_sim.world_valid = 1;

	b3BodyDef groundDef = b3DefaultBodyDef();
	groundDef.type = b3_staticBody;
	groundDef.name = "terrain";
	b3BodyId ground = b3CreateBody( g_sim.world, &groundDef );

	b3ShapeDef groundShape = b3DefaultShapeDef();
	groundShape.baseMaterial.friction = 1.0f;
	groundShape.baseMaterial.restitution = 0.0f;
	// SIM_CAT_MESH marks the landscape mesh for the off-corridor wheel ray
	// (docs/TERRAIN.md §2): wheels may ride the mesh, never the prop boxes.
	// Pair/query filtering is boolean-only, so the extra category bit changes
	// nothing for existing masks (chassis + legacy wheel rays use TERRAIN).
	groundShape.filter.categoryBits = SIM_CAT_TERRAIN | SIM_CAT_MESH;
	groundShape.filter.maskBits = ~0ull;
	b3CreateMeshShape( ground, &groundShape, t->mesh, b3Vec3_one );

	// --- TRK1 v2 props: one static Box3D box body per record (CONTRACTS §8).
	// Store per-prop SimColliderRuntime metadata attached via shape userData so
	// chassis impacts identify exact collider_id (0x80000000|i), collider_kind,
	// material, and apply material-calibrated friction/restitution. ---
	if ( prop_count > 0 )
	{
		g_sim.track_props = (SimColliderRuntime*)calloc( prop_count, sizeof( SimColliderRuntime ) );
		g_sim.track_tire_indices = (uint16_t*)malloc( sizeof( uint16_t ) * prop_count );
		if ( g_sim.track_props == NULL || g_sim.track_tire_indices == NULL )
		{
			free( props );
			sTeardownWorld();
			return SIM_ERR_ALLOC;
		}
		g_sim.track_prop_count = prop_count;
		g_sim.track_tire_count = 0u;
	}
	for ( uint32_t i = 0; i < prop_count; ++i )
	{
		const TrackProp* pr = &props[i];
		SimColliderRuntime* e = &g_sim.track_props[i];

		e->id = 0x80000000u | i;
		e->kind = pr->type == 0 ? SIM_COLLIDER_TIRE_STACK
								: ( pr->type == 1 ? SIM_COLLIDER_ARMCO_RAIL : SIM_COLLIDER_CONCRETE_WALL );
		e->material = pr->type == 0 ? SIM_MAT_RUBBER : ( pr->type == 1 ? SIM_MAT_STEEL : SIM_MAT_CONCRETE );
		e->pos = pr->pos;
		e->yaw = pr->yaw;
		{
			b3CosSin csy = b3ComputeCosSin( pr->yaw );
			e->cos_yaw = csy.cosine;
			e->sin_yaw = csy.sine;
		}
		e->half = pr->half;
		e->radius_xz = sqrtf( pr->half.x * pr->half.x + pr->half.z * pr->half.z );
		e->mass = 0.0f;
		e->break_speed = 0.0f;
		e->deform_max = pr->type == 0 ? 0.35f : ( pr->type == 1 ? 0.20f : 0.0f );
		e->broken = 0;
		e->is_frangible = 0;
		e->is_breakable = 0;
		e->cushion_active = 0;

		b3BodyDef propDef = b3DefaultBodyDef();
		propDef.type = b3_staticBody;
		propDef.position = pr->pos;
		// Yaw about +Y via Box3D's deterministic cos/sin (same construction
		// as the vehicle spawn quat).
		{
			b3CosSin cs = b3ComputeCosSin( 0.5f * pr->yaw );
			propDef.rotation = ( b3Quat ){ { 0.0f, cs.sine, 0.0f }, cs.cosine };
		}
		propDef.name = "prop";
		b3BodyId prop_body = b3CreateBody( g_sim.world, &propDef );

		b3ShapeDef propShape = b3DefaultShapeDef();
		float fric, rest;
		sColliderMaterialProps( e->kind, e->material, &fric, &rest );
		propShape.baseMaterial.friction = fric;
		propShape.baseMaterial.restitution = rest;
		propShape.filter.categoryBits = SIM_CAT_TERRAIN;
		propShape.filter.maskBits = ~0ull;
		propShape.userData = (void*)e;

		// For tire stacks, shrink the rigid inner Box3D core hull horizontally
		// by 0.32 m (clamped >= 0.25 m) while retaining full outer `e->half`
		// as a deterministic viscoelastic rubber cushion zone.
		float hx_core = pr->half.x;
		float hz_core = pr->half.z;
		if ( e->kind == SIM_COLLIDER_TIRE_STACK )
		{
			hx_core = ( pr->half.x > 0.25f ) ? b3MaxFloat( 0.25f, pr->half.x - 0.32f ) : pr->half.x;
			hz_core = ( pr->half.z > 0.25f ) ? b3MaxFloat( 0.25f, pr->half.z - 0.32f ) : pr->half.z;
			g_sim.track_tire_indices[g_sim.track_tire_count++] = (uint16_t)i;
		}

		// b3CreateHullShape clones the hull data (same pattern as the chassis).
		b3BoxHull box = b3MakeBoxHull( hx_core, pr->half.y, hz_core );
		e->body = prop_body;
		e->shape = b3CreateHullShape( prop_body, &propShape, &box.base );
	}
	free( props );
	props = NULL;

	// --- Vehicle at spawn ---
	CenterlineSample* spawn = &t->samples[t->spawn_index];
	b3Vec3 spawn_pos = b3MulAdd( spawn->pos, 0.9f, spawn->up );
	vehicle_create( g_sim.world, &g_sim.vehicle, spawn_pos, t->spawn_yaw );

	sim_reset();
	return 0;
}

// ---------------------------------------------------------------------------
// Lap logic — incremental nearest-centerline tracking, deterministic.
// ---------------------------------------------------------------------------

static float sDistSqToSample( b3Vec3 p, const CenterlineSample* s )
{
	b3Vec3 d = b3Sub( p, s->pos );
	return b3Dot( d, d );
}

// Search a fixed window around the previous nearest index; fixed iteration
// order and strict '<' make the result deterministic.
static uint32_t sFindNearest( const Track* t, b3Vec3 p, uint32_t last )
{
	uint32_t n = t->sample_count;
	uint32_t best = last;
	float best_d = sDistSqToSample( p, &t->samples[last] );
	for ( int k = -SIM_SEARCH_WINDOW; k <= SIM_SEARCH_WINDOW; ++k )
	{
		if ( k == 0 )
		{
			continue;
		}
		uint32_t idx = (uint32_t)( ( (int)last + k + (int)n ) % (int)n );
		float d = sDistSqToSample( p, &t->samples[idx] );
		if ( d < best_d )
		{
			best_d = d;
			best = idx;
		}
	}
	return best;
}

static void sUpdateLap( uint32_t* status )
{
	Sim* sim = &g_sim;
	const Track* t = &sim->track;
	uint32_t n = t->sample_count;

	b3Pos body_pos = b3Body_GetPosition( sim->vehicle.chassis );
	b3Vec3 p = { body_pos.x, body_pos.y, body_pos.z };

	uint32_t prev_idx = sim->nearest_idx;
	uint32_t idx = sFindNearest( t, p, prev_idx );
	sim->nearest_idx = idx;

	const CenterlineSample* s = &t->samples[idx];

	// Off-track: lateral distance from the centerline exceeds half width.
	b3Vec3 rel = b3Sub( p, s->pos );
	b3Vec3 side = b3Cross( s->up, s->tangent );
	float lateral = b3Dot( rel, side );
	int off_track = b3AbsFloat( lateral ) > 0.5f * s->width;
	if ( off_track )
	{
		*status |= SIM_STATUS_OFF_TRACK;
	}

	// Continuous lap progress: sample index plus projection onto the tangent.
	float along = b3Dot( rel, s->tangent );
	uint32_t next = ( idx + 1 == n ) ? 0 : idx + 1;
	float seg = b3Distance( t->samples[next].pos, s->pos );
	float frac = seg > 0.0001f ? b3ClampFloat( along / seg, 0.0f, 0.999f ) : 0.0f;
	sim->state.lap_progress = ( (float)idx + frac ) / (float)n;

	// Checkpoints: award checkpoint k when the nearest index reaches its
	// sample (within the search window step) while on track, in order.
	// Reaching a later checkpoint first = corner cut → LAP_INVALID.
	//
	// Signed shortest-path delta distinguishes a genuine forward move (with
	// wrap) from a small backward move near the wrap point; the search window
	// bounds |delta| well below n/2 for real motion.
	int32_t delta = (int32_t)( ( idx + n - prev_idx ) % n );
	if ( delta > (int32_t)( n / 2 ) )
	{
		delta -= (int32_t)n; // actually moved backward
	}

	uint32_t mask = sim->state.checkpoint_mask;
	for ( uint32_t k = 0; k < t->checkpoint_count; ++k )
	{
		if ( mask & ( 1u << k ) )
		{
			continue;
		}
		uint32_t cp = t->checkpoints[k];
		// Forward offset from the previous index to the checkpoint sample.
		uint32_t offset = ( cp + n - prev_idx ) % n;
		int crossed = delta > 0 && offset > 0 && offset <= (uint32_t)delta;
		if ( crossed )
		{
			if ( off_track )
			{
				// Passed the checkpoint region while off the drivable surface.
				sim->lap_invalid = 1;
				*status |= SIM_STATUS_LAP_INVALID;
			}
			else
			{
				// Order check: all lower checkpoints must already be set.
				uint32_t lower = ( 1u << k ) - 1u;
				if ( ( mask & lower ) != lower )
				{
					sim->lap_invalid = 1;
					*status |= SIM_STATUS_LAP_INVALID;
				}
				mask |= ( 1u << k );
			}
		}
	}
	sim->state.checkpoint_mask = mask;

	// Start-line crossing: nearest index wraps from the last quarter to the
	// first quarter in the forward direction.
	int wrapped_fwd = prev_idx > ( 3 * n ) / 4 && idx < n / 4;
	int wrapped_back = idx > ( 3 * n ) / 4 && prev_idx < n / 4;

	if ( wrapped_fwd )
	{
		uint32_t all = ( 1u << t->checkpoint_count ) - 1u;
		if ( mask == all && !sim->lap_invalid )
		{
			sim->lap_time_ticks = sim->state.tick - sim->lap_start_tick;
			sim->state.lap_time_ticks = sim->lap_time_ticks;
			*status |= SIM_STATUS_LAP_COMPLETE;
		}
		else if ( mask != 0 || sim->lap_invalid )
		{
			*status |= SIM_STATUS_LAP_INVALID;
		}
		// New lap begins either way.
		sim->state.checkpoint_mask = 0;
		sim->lap_invalid = 0;
		sim->lap_start_tick = sim->state.tick;
	}
	else if ( wrapped_back )
	{
		// Reversed across the start line: restart lap tracking.
		sim->state.checkpoint_mask = 0;
		sim->lap_invalid = 0;
		sim->lap_start_tick = sim->state.tick;
	}

	if ( sim->lap_invalid )
	{
		*status |= SIM_STATUS_LAP_INVALID;
	}
}

// ---------------------------------------------------------------------------
// State export
// ---------------------------------------------------------------------------

static void sExportState( void )
{
	Sim* sim = &g_sim;
	SimStateV1* st = &sim->state;

	b3WorldTransform xf = b3Body_GetTransform( sim->vehicle.chassis );
	b3Vec3 lv = b3Body_GetLinearVelocity( sim->vehicle.chassis );
	b3Vec3 av = b3Body_GetAngularVelocity( sim->vehicle.chassis );

	st->pos[0] = xf.p.x;
	st->pos[1] = xf.p.y;
	st->pos[2] = xf.p.z;
	st->quat[0] = xf.q.v.x;
	st->quat[1] = xf.q.v.y;
	st->quat[2] = xf.q.v.z;
	st->quat[3] = xf.q.s;
	st->lin_vel[0] = lv.x;
	st->lin_vel[1] = lv.y;
	st->lin_vel[2] = lv.z;
	st->ang_vel[0] = av.x;
	st->ang_vel[1] = av.y;
	st->ang_vel[2] = av.z;
	st->speed = b3Length( lv );

	vehicle_export( &sim->vehicle, st );
}

// ---------------------------------------------------------------------------
// Frangible OBB-vs-Chassis-OBB collision (FOAM_BOARD, FLEX_BOLLARD)
// ---------------------------------------------------------------------------

// Exact 15-axis 3D OBB-OBB SAT overlap test (pure deterministic scalar float).
static int sObbOverlap( b3Vec3 cA, const b3Vec3 uA[3], const float eA[3], b3Vec3 cB, const b3Vec3 uB[3],
						const float eB[3] )
{
	float R[3][3], AbsR[3][3];
	for ( int i = 0; i < 3; ++i )
	{
		for ( int j = 0; j < 3; ++j )
		{
			R[i][j] = b3Dot( uA[i], uB[j] );
			AbsR[i][j] = b3AbsFloat( R[i][j] ) + 1.0e-5f;
		}
	}

	b3Vec3 d = b3Sub( cB, cA );
	float t[3] = { b3Dot( d, uA[0] ), b3Dot( d, uA[1] ), b3Dot( d, uA[2] ) };

	// Axes L = A0, A1, A2
	for ( int i = 0; i < 3; ++i )
	{
		float ra = eA[i];
		float rb = eB[0] * AbsR[i][0] + eB[1] * AbsR[i][1] + eB[2] * AbsR[i][2];
		if ( b3AbsFloat( t[i] ) > ra + rb )
		{
			return 0;
		}
	}

	// Axes L = B0, B1, B2
	for ( int j = 0; j < 3; ++j )
	{
		float ra = eA[0] * AbsR[0][j] + eA[1] * AbsR[1][j] + eA[2] * AbsR[2][j];
		float rb = eB[j];
		if ( b3AbsFloat( t[0] * R[0][j] + t[1] * R[1][j] + t[2] * R[2][j] ) > ra + rb )
		{
			return 0;
		}
	}

	// 9 edge cross-product axes Ai x Bj
	// A0 x B0
	if ( b3AbsFloat( t[2] * R[1][0] - t[1] * R[2][0] ) >
		 ( eA[1] * AbsR[2][0] + eA[2] * AbsR[1][0] ) + ( eB[1] * AbsR[0][2] + eB[2] * AbsR[0][1] ) )
		return 0;
	// A0 x B1
	if ( b3AbsFloat( t[2] * R[1][1] - t[1] * R[2][1] ) >
		 ( eA[1] * AbsR[2][1] + eA[2] * AbsR[1][1] ) + ( eB[0] * AbsR[0][2] + eB[2] * AbsR[0][0] ) )
		return 0;
	// A0 x B2
	if ( b3AbsFloat( t[2] * R[1][2] - t[1] * R[2][2] ) >
		 ( eA[1] * AbsR[2][2] + eA[2] * AbsR[1][2] ) + ( eB[0] * AbsR[0][1] + eB[1] * AbsR[0][0] ) )
		return 0;
	// A1 x B0
	if ( b3AbsFloat( t[0] * R[2][0] - t[2] * R[0][0] ) >
		 ( eA[0] * AbsR[2][0] + eA[2] * AbsR[0][0] ) + ( eB[1] * AbsR[1][2] + eB[2] * AbsR[1][1] ) )
		return 0;
	// A1 x B1
	if ( b3AbsFloat( t[0] * R[2][1] - t[2] * R[0][1] ) >
		 ( eA[0] * AbsR[2][1] + eA[2] * AbsR[0][1] ) + ( eB[0] * AbsR[1][2] + eB[2] * AbsR[1][0] ) )
		return 0;
	// A1 x B2
	if ( b3AbsFloat( t[0] * R[2][2] - t[2] * R[0][2] ) >
		 ( eA[0] * AbsR[2][2] + eA[2] * AbsR[0][2] ) + ( eB[0] * AbsR[1][1] + eB[1] * AbsR[1][0] ) )
		return 0;
	// A2 x B0
	if ( b3AbsFloat( t[1] * R[0][0] - t[0] * R[1][0] ) >
		 ( eA[0] * AbsR[1][0] + eA[1] * AbsR[0][0] ) + ( eB[1] * AbsR[2][2] + eB[2] * AbsR[2][1] ) )
		return 0;
	// A2 x B1
	if ( b3AbsFloat( t[1] * R[0][1] - t[0] * R[1][1] ) >
		 ( eA[0] * AbsR[1][1] + eA[1] * AbsR[0][1] ) + ( eB[0] * AbsR[2][2] + eB[2] * AbsR[2][0] ) )
		return 0;
	// A2 x B2
	if ( b3AbsFloat( t[1] * R[0][2] - t[0] * R[1][2] ) >
		 ( eA[0] * AbsR[1][2] + eA[1] * AbsR[0][2] ) + ( eB[0] * AbsR[2][1] + eB[1] * AbsR[2][0] ) )
		return 0;

	return 1;
}

// Exact 15-axis 3D OBB-OBB SAT overlap test returning Minimum Translation
// Vector (penetration depth, unit normal pointing from B into A, and winning
// axis metadata for exact contact-point extraction). Pure deterministic float math.
static int sObbOverlapMtv( b3Vec3 cA, const b3Vec3 uA[3], const float eA[3], b3Vec3 cB, const b3Vec3 uB[3],
						   const float eB[3], float* out_pen, b3Vec3* out_normal, int* out_type, int* out_ia,
						   int* out_ib )
{
	b3Vec3 d = b3Sub( cA, cB ); // points from tire stack B toward chassis A
	float best_pen = 1.0e30f;
	b3Vec3 best_axis = { 0.0f, 0.0f, 0.0f };
	int best_type = 0;
	int best_ia = 0;
	int best_ib = 0;

	// 3 face axes of B (tested first so barrier face normals win ties)
	for ( int j = 0; j < 3; ++j )
	{
		b3Vec3 axis = uB[j];
		float ra = eA[0] * b3AbsFloat( b3Dot( uA[0], axis ) ) + eA[1] * b3AbsFloat( b3Dot( uA[1], axis ) ) +
				   eA[2] * b3AbsFloat( b3Dot( uA[2], axis ) );
		float rb = eB[j];
		float proj = b3Dot( d, axis );
		float overlap = ( ra + rb ) - b3AbsFloat( proj );
		if ( overlap <= 0.0f )
		{
			return 0;
		}
		if ( overlap < best_pen )
		{
			best_pen = overlap;
			best_axis = ( proj >= 0.0f ) ? axis : b3Neg( axis );
			best_type = 0;
			best_ib = j;
		}
	}

	// 3 face axes of A (chassis faces)
	for ( int i = 0; i < 3; ++i )
	{
		b3Vec3 axis = uA[i];
		float ra = eA[i];
		float rb = eB[0] * b3AbsFloat( b3Dot( uB[0], axis ) ) + eB[1] * b3AbsFloat( b3Dot( uB[1], axis ) ) +
				   eB[2] * b3AbsFloat( b3Dot( uB[2], axis ) );
		float proj = b3Dot( d, axis );
		float overlap = ( ra + rb ) - b3AbsFloat( proj );
		if ( overlap <= 0.0f )
		{
			return 0;
		}
		if ( overlap < best_pen )
		{
			best_pen = overlap;
			best_axis = ( proj >= 0.0f ) ? axis : b3Neg( axis );
			best_type = 1;
			best_ia = i;
		}
	}

	// 9 edge cross-product axes Ai x Bj
	for ( int i = 0; i < 3; ++i )
	{
		for ( int j = 0; j < 3; ++j )
		{
			b3Vec3 L = b3Cross( uA[i], uB[j] );
			float len2 = b3Dot( L, L );
			if ( len2 <= 1.0e-6f )
			{
				continue;
			}
			b3Vec3 axis = b3MulSV( 1.0f / sqrtf( len2 ), L );
			float ra = eA[0] * b3AbsFloat( b3Dot( uA[0], axis ) ) + eA[1] * b3AbsFloat( b3Dot( uA[1], axis ) ) +
					   eA[2] * b3AbsFloat( b3Dot( uA[2], axis ) );
			float rb = eB[0] * b3AbsFloat( b3Dot( uB[0], axis ) ) + eB[1] * b3AbsFloat( b3Dot( uB[1], axis ) ) +
					   eB[2] * b3AbsFloat( b3Dot( uB[2], axis ) );
			float proj = b3Dot( d, axis );
			float overlap = ( ra + rb ) - b3AbsFloat( proj );
			if ( overlap <= 0.0f )
			{
				return 0;
			}
			if ( overlap < best_pen * 0.98f )
			{
				best_pen = overlap;
				best_axis = ( proj >= 0.0f ) ? axis : b3Neg( axis );
				best_type = 2;
				best_ia = i;
				best_ib = j;
			}
		}
	}

	*out_pen = best_pen;
	*out_normal = best_axis;
	*out_type = best_type;
	*out_ia = best_ia;
	*out_ib = best_ib;
	return 1;
}

static int sClipPolyPlane( const b3Vec3* in_pts, int in_n, b3Vec3* out_pts, b3Vec3 plane_pt, b3Vec3 plane_n )
{
	if ( in_n <= 0 )
	{
		return 0;
	}
	int out_n = 0;
	b3Vec3 prev = in_pts[in_n - 1];
	float prev_d = b3Dot( b3Sub( prev, plane_pt ), plane_n );
	for ( int i = 0; i < in_n; ++i )
	{
		b3Vec3 curr = in_pts[i];
		float curr_d = b3Dot( b3Sub( curr, plane_pt ), plane_n );
		if ( curr_d <= 0.0f )
		{
			if ( prev_d > 0.0f && out_n < 16 )
			{
				float t = prev_d / ( prev_d - curr_d );
				out_pts[out_n++] = b3Add( prev, b3MulSV( t, b3Sub( curr, prev ) ) );
			}
			if ( out_n < 16 )
			{
				out_pts[out_n++] = curr;
			}
		}
		else if ( prev_d <= 0.0f && out_n < 16 )
		{
			float t = prev_d / ( prev_d - curr_d );
			out_pts[out_n++] = b3Add( prev, b3MulSV( t, b3Sub( curr, prev ) ) );
		}
		prev = curr;
		prev_d = curr_d;
	}
	return out_n;
}

static void sBuildBoxFaceQuad( b3Vec3 c, const b3Vec3 u[3], const float e[3], int axis, float sign, b3Vec3 out[4] )
{
	int a1 = ( axis + 1 ) % 3;
	int a2 = ( axis + 2 ) % 3;
	b3Vec3 fc = b3MulAdd( c, sign * e[axis], u[axis] );
	b3Vec3 s1 = b3MulSV( e[a1], u[a1] );
	b3Vec3 s2 = b3MulSV( e[a2], u[a2] );
	out[0] = b3Sub( b3Sub( fc, s1 ), s2 );
	out[1] = b3Sub( b3Add( fc, s1 ), s2 );
	out[2] = b3Add( b3Add( fc, s1 ), s2 );
	out[3] = b3Add( b3Sub( fc, s1 ), s2 );
}

static b3Vec3 sObbContactPoint( b3Vec3 cA, const b3Vec3 uA[3], const float eA[3], b3Vec3 cB, const b3Vec3 uB[3],
								const float eB[3], int axis_type, int ia, int ib, b3Vec3 sep_normal )
{
	if ( axis_type == 0 || axis_type == 1 )
	{
		int ref_is_b = ( axis_type == 0 );
		b3Vec3 ref_c = ref_is_b ? cB : cA;
		const b3Vec3* ref_u = ref_is_b ? uB : uA;
		const float* ref_e = ref_is_b ? eB : eA;
		int ref_axis = ref_is_b ? ib : ia;
		b3Vec3 ref_n = ref_is_b ? sep_normal : b3Neg( sep_normal );

		b3Vec3 inc_c = ref_is_b ? cA : cB;
		const b3Vec3* inc_u = ref_is_b ? uA : uB;
		const float* inc_e = ref_is_b ? eA : eB;

		int inc_axis = 0;
		float best_abs = -1.0f;
		float inc_sign = 1.0f;
		for ( int k = 0; k < 3; ++k )
		{
			float d = b3Dot( inc_u[k], ref_n );
			float ad = b3AbsFloat( d );
			if ( ad > best_abs )
			{
				best_abs = ad;
				inc_axis = k;
				inc_sign = ( d >= 0.0f ) ? -1.0f : 1.0f;
			}
		}

		b3Vec3 buf0[16], buf1[16];
		sBuildBoxFaceQuad( inc_c, inc_u, inc_e, inc_axis, inc_sign, buf0 );
		int n = 4;

		for ( int k = 0; k < 3; ++k )
		{
			if ( k == ref_axis )
			{
				continue;
			}
			b3Vec3 p_pos = b3MulAdd( ref_c, ref_e[k], ref_u[k] );
			n = sClipPolyPlane( buf0, n, buf1, p_pos, ref_u[k] );
			b3Vec3 p_neg = b3MulAdd( ref_c, -ref_e[k], ref_u[k] );
			n = sClipPolyPlane( buf1, n, buf0, p_neg, b3Neg( ref_u[k] ) );
		}

		b3Vec3 ref_face_pt = b3MulAdd( ref_c, ref_e[ref_axis], ref_n );
		int n_depth = sClipPolyPlane( buf0, n, buf1, ref_face_pt, ref_n );
		if ( n_depth > 0 )
		{
			b3Vec3 sum = b3Vec3_zero;
			for ( int k = 0; k < n_depth; ++k )
			{
				sum = b3Add( sum, buf1[k] );
			}
			return b3MulSV( 1.0f / (float)n_depth, sum );
		}
		if ( n > 0 )
		{
			b3Vec3 sum = b3Vec3_zero;
			for ( int k = 0; k < n; ++k )
			{
				sum = b3Add( sum, buf0[k] );
			}
			return b3MulSV( 1.0f / (float)n, sum );
		}
		return b3MulAdd( inc_c, inc_sign * inc_e[inc_axis], inc_u[inc_axis] );
	}

	// Edge-edge contact: closest point between the two supporting edges.
	b3Vec3 pA = cA;
	for ( int k = 0; k < 3; ++k )
	{
		if ( k == ia )
		{
			continue;
		}
		float sgn = ( b3Dot( sep_normal, uA[k] ) <= 0.0f ) ? 1.0f : -1.0f;
		pA = b3MulAdd( pA, sgn * eA[k], uA[k] );
	}
	b3Vec3 pB = cB;
	for ( int m = 0; m < 3; ++m )
	{
		if ( m == ib )
		{
			continue;
		}
		float sgn = ( b3Dot( sep_normal, uB[m] ) >= 0.0f ) ? 1.0f : -1.0f;
		pB = b3MulAdd( pB, sgn * eB[m], uB[m] );
	}
	b3Vec3 dA = uA[ia];
	b3Vec3 dB = uB[ib];
	b3Vec3 r = b3Sub( pA, pB );
	float b = b3Dot( dA, dB );
	float c = b3Dot( dA, r );
	float f = b3Dot( dB, r );
	float denom = 1.0f - b * b;
	float s = denom > 1.0e-6f ? b3ClampFloat( ( b * f - c ) / denom, -eA[ia], eA[ia] ) : 0.0f;
	float t = b3ClampFloat( b * s + f, -eB[ib], eB[ib] );
	s = b3ClampFloat( b * t - c, -eA[ia], eA[ia] );
	return b3MulSV( 0.5f, b3Add( b3MulAdd( pA, s, dA ), b3MulAdd( pB, t, dB ) ) );
}

static void sStepTireCushionObj( Sim* sim, SimColliderRuntime* obj, b3BodyId chassis, b3Vec3 cA, const b3Vec3 uA[3],
								 const float eA[3], b3Vec3 local_com, float m_car )
{
	const float r_car = 2.60f;
	float dx = obj->pos.x - cA.x;
	float dz = obj->pos.z - cA.z;
	float r_sum = r_car + obj->radius_xz;
	if ( dx * dx + dz * dz >= r_sum * r_sum )
	{
		if ( obj->cushion_active )
		{
			obj->cushion_active = 0;
		}
		return;
	}
	float dy = obj->pos.y - cA.y;
	if ( b3AbsFloat( dy ) >= 0.85f + obj->half.y )
	{
		if ( obj->cushion_active )
		{
			obj->cushion_active = 0;
		}
		return;
	}

	b3Vec3 uB[3] = {
		{ obj->cos_yaw, 0.0f, -obj->sin_yaw },
		{ 0.0f, 1.0f, 0.0f },
		{ obj->sin_yaw, 0.0f, obj->cos_yaw },
	};
	const float eB[3] = { obj->half.x, obj->half.y, obj->half.z };
	float pen = 0.0f;
	b3Vec3 sep_normal = { 0.0f, 0.0f, 0.0f };
	int axis_type = 0, ia = 0, ib = 0;
	if ( !sObbOverlapMtv( cA, uA, eA, obj->pos, uB, eB, &pen, &sep_normal, &axis_type, &ia, &ib ) )
	{
		if ( obj->cushion_active )
		{
			obj->cushion_active = 0;
		}
		return;
	}

	// Actual OBB-to-OBB contact centroid clamped inside chassis bounds (vertical
	// clamped near CoM to avoid spurious pitch flips against tall tire stacks).
	b3Vec3 contact_pt = sObbContactPoint( cA, uA, eA, obj->pos, uB, eB, axis_type, ia, ib, sep_normal );

	b3Vec3 local_hit = b3Body_GetLocalPoint( chassis, contact_pt );
	local_hit.x = b3ClampFloat( local_hit.x, -0.95f, 0.95f );
	local_hit.y = b3ClampFloat( local_hit.y, local_com.y - 0.15f, local_com.y + 0.15f );
	local_hit.z = b3ClampFloat( local_hit.z, -2.20f, 2.20f );
	b3Vec3 world_hit = b3Body_GetWorldPoint( chassis, local_hit );

	b3Vec3 v_pt = b3Body_GetWorldPointVelocity( chassis, world_hit );
	float approach_v = -b3Dot( v_pt, sep_normal ); // positive compressing into rubber
	float pen_c = b3ClampFloat( pen, 0.0f, 0.45f );

	// Progressive nonlinear rubber spring + one-sided viscous damper
	// F_cushion = (k_tire * pen * (1 + 2.5*pen) + c_tire * max(0, approach_v)) * sep_normal
	const float k_tire = 145000.0f;
	const float c_tire = 9500.0f;
	float f_spring = k_tire * pen_c * ( 1.0f + 2.5f * pen_c );
	float f_damp = ( approach_v > 0.0f ) ? ( c_tire * approach_v ) : 0.0f;
	float f_norm = b3ClampFloat( f_spring + f_damp, 0.0f, 340000.0f );
	b3Vec3 f_vec = b3MulSV( f_norm, sep_normal );

	// Sliding rubber wall friction along barrier face (capped for tick stability).
	b3Vec3 v_tan = b3MulAdd( v_pt, -b3Dot( v_pt, sep_normal ), sep_normal );
	float v_tan_len = b3Length( v_tan );
	if ( v_tan_len > 0.05f && f_norm > 0.0f )
	{
		float ramp = b3MinFloat( 1.0f, v_tan_len / 0.5f );
		float f_fric = 0.85f * f_norm * ramp;
		float f_fric_cap = ( 0.25f * m_car * v_tan_len ) / SIM_DT;
		if ( f_fric > f_fric_cap )
		{
			f_fric = f_fric_cap;
		}
		f_vec = b3MulAdd( f_vec, -f_fric / v_tan_len, v_tan );
	}

	if ( f_norm > 0.0f )
	{
		vehicle_apply_force( &sim->vehicle, f_vec, world_hit );
	}

	// Emit a TIRE_STACK impact event (SIM_IMPACT_DEFORMED) on initial compression.
	if ( !obj->cushion_active && approach_v >= 2.2f && sim->impact_count < SIM_MAX_IMPACTS )
	{
		SimImpactEvent* dst = &sim->impacts[sim->impact_count++];
		dst->world_pos[0] = world_hit.x;
		dst->world_pos[1] = world_hit.y;
		dst->world_pos[2] = world_hit.z;
		dst->local_pos[0] = local_hit.x;
		dst->local_pos[1] = local_hit.y;
		dst->local_pos[2] = local_hit.z;
		dst->world_normal[0] = sep_normal.x;
		dst->world_normal[1] = sep_normal.y;
		dst->world_normal[2] = sep_normal.z;
		dst->approach_speed = approach_v;
		dst->impulse = f_norm * SIM_DT;
		dst->collider_id = obj->id;
		dst->collider_kind = obj->kind;
		dst->material = obj->material;
		dst->flags = SIM_IMPACT_DEFORMED;
	}
	obj->cushion_active = 1;
}

static void sStepTireCushions( Sim* sim )
{
	if ( sim->track_tire_count == 0u && sim->world_tire_count == 0u )
	{
		return;
	}

	b3BodyId chassis = sim->vehicle.chassis;
	b3WorldTransform xf = b3Body_GetTransform( chassis );
	b3Vec3 cA = xf.p;
	b3Vec3 uA[3];
	uA[0] = b3RotateVector( xf.q, ( b3Vec3 ){ 1.0f, 0.0f, 0.0f } );
	uA[1] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
	uA[2] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );
	const float eA[3] = { 0.95f, 0.55f, 2.20f };
	b3Vec3 local_com = b3Body_GetLocalCenter( chassis );
	float m_car = b3Body_GetMass( chassis );

	for ( uint32_t ti = 0; ti < sim->track_tire_count; ++ti )
	{
		SimColliderRuntime* obj = &sim->track_props[sim->track_tire_indices[ti]];
		sStepTireCushionObj( sim, obj, chassis, cA, uA, eA, local_com, m_car );
	}
	for ( uint32_t wi = 0; wi < sim->world_tire_count; ++wi )
	{
		SimColliderRuntime* obj = &sim->world_colliders[sim->world_tire_indices[wi]];
		sStepTireCushionObj( sim, obj, chassis, cA, uA, eA, local_com, m_car );
	}
}

static void sStepFrangibles( Sim* sim )
{
	if ( sim->frangible_count == 0u )
	{
		return;
	}

	b3BodyId chassis = sim->vehicle.chassis;
	b3WorldTransform xf = b3Body_GetTransform( chassis );
	b3Vec3 cA = xf.p;
	b3Vec3 uA[3];
	uA[0] = b3RotateVector( xf.q, ( b3Vec3 ){ 1.0f, 0.0f, 0.0f } );
	uA[1] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
	uA[2] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );
	const float eA[3] = { 0.95f, 0.50f, 2.35f };
	const float r_car = 2.60f;
	b3Vec3 local_com = b3Body_GetLocalCenter( chassis );
	float m_car = b3Body_GetMass( chassis );

	for ( uint32_t fi = 0; fi < sim->frangible_count; ++fi )
	{
		SimColliderRuntime* obj = &sim->world_colliders[sim->frangible_indices[fi]];
		if ( obj->broken )
		{
			continue;
		}

		// Fast XZ broad-phase (4 flops) skips >99.9% of world frangibles.
		float dx = obj->pos.x - cA.x;
		float dz = obj->pos.z - cA.z;
		float r_sum = r_car + obj->radius_xz;
		if ( dx * dx + dz * dz >= r_sum * r_sum )
		{
			continue;
		}
		float dy = obj->pos.y - cA.y;
		if ( b3AbsFloat( dy ) >= 0.85f + obj->half.y )
		{
			continue;
		}

		b3Vec3 uB[3] = {
			{ obj->cos_yaw, 0.0f, -obj->sin_yaw },
			{ 0.0f, 1.0f, 0.0f },
			{ obj->sin_yaw, 0.0f, obj->cos_yaw },
		};
		const float eB[3] = { obj->half.x, obj->half.y, obj->half.z };
		if ( !sObbOverlap( cA, uA, eA, obj->pos, uB, eB ) )
		{
			continue;
		}

		// Compute chassis-clamped hit point BEFORE applying any impulse so tall
		// 1.54 m brake boards never inject spurious upward pitch torque!
		b3Vec3 local = b3Body_GetLocalPoint( chassis, obj->pos );
		local.x = b3ClampFloat( local.x, -0.95f, 0.95f );
		local.y = b3ClampFloat( local.y, local_com.y - 0.10f, local_com.y + 0.10f );
		local.z = b3ClampFloat( local.z, -2.20f, 2.20f );
		b3Vec3 world_hit = b3Body_GetWorldPoint( chassis, local );

		b3Vec3 v_rel = b3Body_GetWorldPointVelocity( chassis, world_hit );
		float sp = b3Length( v_rel );

		// Creeping contact (< 0.45 m/s): apply soft horizontal pushback spring
		// instead of silently ghosting through or prematurely snapping.
		if ( sp < 0.45f )
		{
			b3Vec3 sep = { cA.x - obj->pos.x, 0.0f, cA.z - obj->pos.z };
			float sep_len = sqrtf( sep.x * sep.x + sep.z * sep.z );
			if ( sep_len > 1.0e-4f )
			{
				sep.x /= sep_len;
				sep.z /= sep_len;
			}
			else
			{
				sep.x = -uA[2].x;
				sep.z = -uA[2].z;
				float fl = sqrtf( sep.x * sep.x + sep.z * sep.z );
				if ( fl > 1.0e-4f )
				{
					sep.x /= fl;
					sep.z /= fl;
				}
				else
				{
					sep = ( b3Vec3 ){ 0.0f, 0.0f, -1.0f };
				}
			}
			float f_push = ( obj->kind == SIM_COLLIDER_FOAM_BOARD ) ? 1200.0f : 1800.0f;
			b3Vec3 J_push = b3MulSV( f_push * SIM_DT, sep );
			b3Body_ApplyLinearImpulse( chassis, J_push, world_hit, true );
			continue;
		}

		// Low-speed nudge (0.45 m/s <= sp < break_speed) folds/knocks the board
		// or flex bollard down cleanly with gentle drag instead of ghosting.
		int soft_nudge = ( obj->break_speed > 0.0f && sp < obj->break_speed );
		float m_obj = obj->mass > 0.1f ? obj->mass : ( obj->kind == SIM_COLLIDER_FOAM_BOARD ? 4.0f : 6.0f );
		float coef = soft_nudge ? ( obj->kind == SIM_COLLIDER_FOAM_BOARD ? 0.40f : 0.55f )
								: ( obj->kind == SIM_COLLIDER_FOAM_BOARD ? 0.65f : 0.85f );
		float j_mag = ( m_car * m_obj / ( m_car + m_obj ) ) * sp * coef;
		b3Vec3 v_dir = b3MulSV( 1.0f / sp, v_rel );
		if ( j_mag > 0.0f )
		{
			b3Vec3 J = b3MulSV( -j_mag, v_dir );
			b3Body_ApplyLinearImpulse( chassis, J, world_hit, true );
		}

		obj->broken = 1;

		uint32_t dmg_flags = 0u;
		vehicle_apply_impact_ex( &sim->vehicle, sp, local, obj->kind, obj->material, &dmg_flags );

		if ( sim->impact_count < SIM_MAX_IMPACTS )
		{
			b3Vec3 inward = b3Neg( v_dir );
			SimImpactEvent* dst = &sim->impacts[sim->impact_count++];
			dst->world_pos[0] = world_hit.x;
			dst->world_pos[1] = world_hit.y;
			dst->world_pos[2] = world_hit.z;
			dst->local_pos[0] = local.x;
			dst->local_pos[1] = local.y;
			dst->local_pos[2] = local.z;
			dst->world_normal[0] = inward.x;
			dst->world_normal[1] = inward.y;
			dst->world_normal[2] = inward.z;
			dst->approach_speed = sp;
			dst->impulse = j_mag;
			dst->collider_id = obj->id;
			dst->collider_kind = obj->kind;
			dst->material = obj->material;
			dst->flags = SIM_IMPACT_BROKEN | dmg_flags;
		}
	}
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

void sim_reset( void )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->track_valid )
	{
		return;
	}

	// Clear tire-stack cushion overlap state on all TRK1 v2 props.
	for ( uint32_t i = 0; i < sim->track_prop_count; ++i )
	{
		sim->track_props[i].cushion_active = 0;
	}

	// Restore any broken registered world colliders (re-enabling disabled
	// Box3D breakable bodies cleanly in deterministic registration order) and
	// clear tire-stack cushion overlap state.
	for ( uint32_t i = 0; i < sim->world_collider_count; ++i )
	{
		SimColliderRuntime* c = &sim->world_colliders[i];
		c->cushion_active = 0;
		if ( c->broken )
		{
			c->broken = 0;
			if ( c->is_breakable && b3Body_IsValid( c->body ) )
			{
				b3Body_Enable( c->body );
			}
		}
	}
	sim->impact_count = 0u;

	const Track* t = &sim->track;
	const CenterlineSample* spawn = &t->samples[t->spawn_index];
	b3Vec3 spawn_pos = b3MulAdd( spawn->pos, 0.9f, spawn->up );
	vehicle_reset( sim->world, &sim->vehicle, spawn_pos, t->spawn_yaw );

	memset( &sim->state, 0, sizeof( sim->state ) );
	sim->nearest_idx = t->spawn_index;
	sim->lap_start_tick = 0;
	sim->lap_invalid = 0;
	sim->lap_time_ticks = 0;
	sim->last_status = SIM_STATUS_RUNNING;

	sExportState();
}

uint32_t sim_step( int32_t steer, uint32_t throttle, uint32_t brake, uint32_t flags )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->track_valid )
	{
		return SIM_STATUS_ERROR;
	}

	sim->impact_count = 0u;

	// Quantized inputs → floats (CONTRACTS §2). The integers are canonical.
	int32_t s = steer;
	if ( s < -32767 )
	{
		s = -32767;
	}
	if ( s > 32767 )
	{
		s = 32767;
	}
	uint32_t th = throttle > 65535u ? 65535u : throttle;
	uint32_t br = brake > 65535u ? 65535u : brake;

	float steer_f = (float)s / 32767.0f;
	float throttle_f = (float)th / 65535.0f;
	float brake_f = (float)br / 65535.0f;

	b3Vec3 pre_vel = b3Body_GetLinearVelocity( sim->vehicle.chassis );
	b3Vec3 pre_ang = b3Body_GetAngularVelocity( sim->vehicle.chassis );

	vehicle_update( sim->world, &sim->vehicle, &sim->track.road, steer_f, throttle_f, brake_f, flags );
	// Compliant viscoelastic tire-stack rubber cushion forces (0 flops when no
	// tire stacks are overlapping the chassis).
	sStepTireCushions( sim );
	b3World_Step( sim->world, SIM_DT, 4 );

	// Fold this step's chassis contact hit events into the deterministic crash
	// damage and impact event buffer (docs/SOFTBODY.md Phase 2 + ABI 1.6).
	SimImpactSink sink = { sim->impacts, &sim->impact_count, SIM_MAX_IMPACTS };
	vehicle_accumulate_damage_ex( sim->world, &sim->vehicle, pre_vel, pre_ang, &sink );

	// Lightweight frangible world colliders (foam boards, flex bollards).
	sStepFrangibles( sim );

	sim->state.tick += 1;

	uint32_t status = SIM_STATUS_RUNNING;
	sUpdateLap( &status );
	sExportState();

	sim->last_status = status;
	return status;
}

sim_ptr_t sim_state_ptr( void )
{
	return (sim_ptr_t)&g_sim.state;
}

uint32_t sim_state_size( void )
{
	return (uint32_t)sizeof( SimStateV1 );
}

uint32_t sim_state_hash_lo( void )
{
	return (uint32_t)( sStateHash( &g_sim.state ) & 0xFFFFFFFFull );
}

uint32_t sim_state_hash_hi( void )
{
	return (uint32_t)( sStateHash( &g_sim.state ) >> 32 );
}

uint32_t sim_lap_time_ticks( void )
{
	return g_sim.lap_time_ticks;
}

float sim_ffb_torque( void )
{
	return g_sim.vehicle.rack_torque;
}

float sim_tire_temp( uint32_t wheel )
{
	// ABI 1.2 (additive): tire surface temperature, output-only — reads never
	// affect simulation state or hashes. Out of range / no world → 0.
	if ( !g_sim.world_valid || wheel >= SIM_WHEEL_COUNT )
	{
		return 0.0f;
	}
	return g_sim.vehicle.wheels[wheel].t_surf;
}

void sim_set_wetness( float wetness )
{
	if ( g_sim.world_valid )
	{
		g_sim.vehicle.wetness = wetness > 0.0f ? b3MinFloat( 1.0f, wetness ) : 0.0f;
	}
}

static const WheelRuntime* sTelemetryWheel( uint32_t wheel )
{
	return g_sim.world_valid && wheel < SIM_WHEEL_COUNT ? &g_sim.vehicle.wheels[wheel] : NULL;
}

float sim_tire_load( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->load : 0.0f;
}

float sim_tire_fx( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->fx : 0.0f;
}

float sim_tire_fy( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->fy : 0.0f;
}

float sim_tire_utilization( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->utilization : 0.0f;
}

float sim_tire_grip( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? vehicle_tire_grip_eff( w->t_surf, w->t_core ) : 0.0f;
}

float sim_tire_core( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->t_core : 0.0f;
}

float sim_damage( uint32_t component )
{
	// ABI 1.3 (additive): deterministic crash-damage readout for the HUD,
	// output-only — reads never affect simulation state or hashes. No world or
	// out-of-range component → 0.
	if ( !g_sim.world_valid )
	{
		return 0.0f;
	}
	const Vehicle* v = &g_sim.vehicle;
	switch ( component )
	{
		case 0:
			return v->damage_overall; // 0..1 overall (HUD)
		case 1:
			return v->damage_steer; // 0..1 steering
		case 2:
			return b3AbsFloat( v->damage_toe_front ); // |front toe| (rad)
		case 3:
			return b3AbsFloat( v->damage_toe_rear ); // |rear toe| (rad)
		default:
			return 0.0f;
	}
}

float sim_rpm( void )
{
	// ABI 1.4 (additive): engine speed for the HUD/auto-shifter/audio,
	// output-only — reads never affect simulation state or hashes.
	if ( !g_sim.world_valid )
	{
		return 0.0f;
	}
	return g_sim.vehicle.engine_omega * 9.5492966f; // rad/s -> rpm (60 / 2 pi)
}

int32_t sim_gear( void )
{
	// ABI 1.4 (additive): engaged gear, 0 = reverse, 1..6. Output-only.
	if ( !g_sim.world_valid )
	{
		return 1; // spawn gear
	}
	return (int32_t)g_sim.vehicle.gear;
}

// ---------------------------------------------------------------------------
// ABI 1.6 (additive): World Collider Registry & Extended Damage Telemetry
// ---------------------------------------------------------------------------

int32_t sim_register_colliders( sim_ptr_t ptr, uint32_t count )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid )
	{
		return SIM_ERR_BAD_GEOMETRY;
	}
	if ( count > SIM_MAX_WORLD_COLLIDERS )
	{
		return SIM_ERR_BAD_COUNTS;
	}
	if ( count > 0u && ptr == 0u )
	{
		return SIM_ERR_BAD_GEOMETRY;
	}

	sClearWorldColliders( sim );

	const unsigned char* base = (const unsigned char*)(uintptr_t)ptr;
	uint32_t reg = 0u;

	for ( uint32_t i = 0; i < count; ++i )
	{
		SimWorldCollider rec;
		memcpy( &rec, base + (size_t)i * sizeof( SimWorldCollider ), sizeof( SimWorldCollider ) );

		// Sanity-check finite bounds (range comparisons reject NaN as well).
		int ok = rec.half[0] > 0.02f && rec.half[0] <= 120.0f && rec.half[1] > 0.02f && rec.half[1] <= 120.0f &&
				 rec.half[2] > 0.02f && rec.half[2] <= 120.0f && rec.pos[0] >= -1.0e6f && rec.pos[0] <= 1.0e6f &&
				 rec.pos[1] >= -1.0e6f && rec.pos[1] <= 1.0e6f && rec.pos[2] >= -1.0e6f && rec.pos[2] <= 1.0e6f &&
				 rec.yaw >= -1.0e4f && rec.yaw <= 1.0e4f && rec.mass >= 0.0f && rec.mass <= 1.0e7f &&
				 rec.break_speed >= 0.0f && rec.break_speed <= 1.0e4f && rec.deform_max >= 0.0f &&
				 rec.deform_max <= 10.0f;
		if ( !ok )
		{
			continue;
		}

		SimColliderRuntime* e = &sim->world_colliders[reg];
		memset( e, 0, sizeof( *e ) );
		e->id = rec.id;
		e->kind = rec.kind;
		e->material = rec.material;
		e->pos = ( b3Vec3 ){ rec.pos[0], rec.pos[1], rec.pos[2] };
		e->yaw = rec.yaw;
		{
			b3CosSin csy = b3ComputeCosSin( rec.yaw );
			e->cos_yaw = csy.cosine;
			e->sin_yaw = csy.sine;
		}
		e->half = ( b3Vec3 ){ rec.half[0], rec.half[1], rec.half[2] };
		e->radius_xz = sqrtf( rec.half[0] * rec.half[0] + rec.half[2] * rec.half[2] );
		e->mass = rec.mass;
		e->break_speed = rec.break_speed;
		e->deform_max = rec.deform_max;
		e->broken = 0;

		uint8_t is_frangible =
			( rec.kind == SIM_COLLIDER_FOAM_BOARD || rec.kind == SIM_COLLIDER_FLEX_BOLLARD ) ? 1u : 0u;
		uint8_t is_breakable =
			( rec.kind == SIM_COLLIDER_BREAKABLE_POST || rec.kind == SIM_COLLIDER_FLOODLIGHT_MAST ) ? 1u : 0u;
		e->is_frangible = is_frangible;
		e->is_breakable = is_breakable;

		if ( is_breakable )
		{
			if ( e->break_speed <= 0.0f )
			{
				e->break_speed = ( rec.kind == SIM_COLLIDER_BREAKABLE_POST ) ? 9.0f : 26.0f;
			}
			if ( e->mass <= 0.0f )
			{
				e->mass = ( rec.kind == SIM_COLLIDER_BREAKABLE_POST ) ? 65.0f : 420.0f;
			}
		}

		if ( is_frangible )
		{
			e->body = b3_nullBodyId;
			e->shape = b3_nullShapeId;
			sim->frangible_indices[sim->frangible_count++] = (uint16_t)reg;
		}
		else
		{
			b3BodyDef bdef = b3DefaultBodyDef();
			bdef.type = b3_staticBody;
			bdef.position = e->pos;
			{
				b3CosSin cs = b3ComputeCosSin( 0.5f * e->yaw );
				bdef.rotation = ( b3Quat ){ { 0.0f, cs.sine, 0.0f }, cs.cosine };
			}
			bdef.name = "world_collider";
			e->body = b3CreateBody( sim->world, &bdef );

			b3ShapeDef sdef = b3DefaultShapeDef();
			float fric, rest;
			sColliderMaterialProps( e->kind, e->material, &fric, &rest );
			sdef.baseMaterial.friction = fric;
			sdef.baseMaterial.restitution = rest;
			sdef.filter.categoryBits = SIM_CAT_TERRAIN;
			sdef.filter.maskBits = ~0ull;
			sdef.userData = (void*)e;

			float hx_core = e->half.x;
			float hz_core = e->half.z;
			if ( e->kind == SIM_COLLIDER_TIRE_STACK )
			{
				hx_core = ( e->half.x > 0.25f ) ? b3MaxFloat( 0.25f, e->half.x - 0.32f ) : e->half.x;
				hz_core = ( e->half.z > 0.25f ) ? b3MaxFloat( 0.25f, e->half.z - 0.32f ) : e->half.z;
				sim->world_tire_indices[sim->world_tire_count++] = (uint16_t)reg;
			}

			b3BoxHull box = b3MakeBoxHull( hx_core, e->half.y, hz_core );
			e->shape = b3CreateHullShape( e->body, &sdef, &box.base );
		}

		sColHashInsert( sim, e->id, (uint16_t)( reg + 1u ) );
		reg++;
	}

	sim->world_collider_count = reg;
	return (int32_t)reg;
}

uint32_t sim_impact_count( void )
{
	return g_sim.world_valid ? g_sim.impact_count : 0u;
}

sim_ptr_t sim_impact_ptr( void )
{
	return (sim_ptr_t)&g_sim.impacts[0];
}

float sim_zone_damage( uint32_t zone )
{
	if ( !g_sim.world_valid || zone >= SIM_ZONE_COUNT )
	{
		return 0.0f;
	}
	return g_sim.vehicle.zone_damage[zone];
}

uint32_t sim_part_flags( void )
{
	return g_sim.world_valid ? g_sim.vehicle.part_flags : 0u;
}

float sim_wheel_damage( uint32_t wheel )
{
	if ( !g_sim.world_valid || wheel >= SIM_WHEEL_COUNT )
	{
		return 0.0f;
	}
	return g_sim.vehicle.wheel_damage[wheel];
}

float sim_wheel_toe( uint32_t wheel )
{
	if ( !g_sim.world_valid || wheel >= SIM_WHEEL_COUNT )
	{
		return 0.0f;
	}
	return g_sim.vehicle.wheel_toe_bend[wheel];
}

float sim_wheel_camber( uint32_t wheel )
{
	if ( !g_sim.world_valid || wheel >= SIM_WHEEL_COUNT )
	{
		return 0.0f;
	}
	return g_sim.vehicle.wheel_camber_bend[wheel];
}

float sim_engine_damage( void )
{
	return g_sim.world_valid ? g_sim.vehicle.engine_damage : 0.0f;
}

float sim_scrape_intensity( void )
{
	return g_sim.world_valid ? g_sim.vehicle.scrape_intensity : 0.0f;
}

uint32_t sim_collider_broken( uint32_t id )
{
	const Sim* sim = &g_sim;
	if ( !sim->world_valid || sim->world_collider_count == 0u )
	{
		return 0u;
	}
	uint32_t slot = sColHashSlot( id );
	for ( uint32_t probe = 0; probe < SIM_COL_HASH_SIZE; ++probe )
	{
		uint32_t idx = ( slot + probe ) & SIM_COL_HASH_MASK;
		uint16_t v1 = sim->col_hash_vals[idx];
		if ( v1 == 0u )
		{
			return 0u;
		}
		if ( sim->col_hash_keys[idx] == id )
		{
			return (uint32_t)sim->world_colliders[v1 - 1u].broken;
		}
	}
	return 0u;
}

const SimStateV1* sim_state( void )
{
	return &g_sim.state;
}

// ---------------------------------------------------------------------------
// ABI 1.7 (additive, AI Race Mode): grid placement, wheel-to-wheel contact,
// and slipstream/dirty-air scaling. Untouched in Time Trial mode.
// ---------------------------------------------------------------------------

void sim_set_grid_pose( float x, float y, float z, float yaw )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->track_valid )
	{
		return;
	}
	if ( !( x >= -1.0e6f && x <= 1.0e6f && y >= -1.0e5f && y <= 1.0e5f && z >= -1.0e6f && z <= 1.0e6f &&
			yaw >= -1.0e4f && yaw <= 1.0e4f ) )
	{
		return;
	}

	for ( uint32_t i = 0; i < sim->track_prop_count; ++i )
	{
		sim->track_props[i].cushion_active = 0;
	}
	for ( uint32_t i = 0; i < sim->world_collider_count; ++i )
	{
		SimColliderRuntime* c = &sim->world_colliders[i];
		c->cushion_active = 0;
		if ( c->broken )
		{
			c->broken = 0;
			if ( c->is_breakable && b3Body_IsValid( c->body ) )
			{
				b3Body_Enable( c->body );
			}
		}
	}
	sim->impact_count = 0u;

	b3Vec3 pos = { x, y, z };
	vehicle_reset( sim->world, &sim->vehicle, pos, yaw );
	memset( &sim->state, 0, sizeof( sim->state ) );

	// Locate nearest centerline index across full track so lap progress starts accurate.
	const Track* t = &sim->track;
	uint32_t best_i = t->spawn_index;
	float best_d2 = 1.0e30f;
	for ( uint32_t i = 0; i < t->sample_count; ++i )
	{
		float dx = t->samples[i].pos.x - x;
		float dz = t->samples[i].pos.z - z;
		float d2 = dx * dx + dz * dz;
		if ( d2 < best_d2 )
		{
			best_d2 = d2;
			best_i = i;
		}
	}
	sim->nearest_idx = best_i;
	sim->lap_start_tick = 0;
	sim->lap_invalid = 0;
	sim->lap_time_ticks = 0;
	sim->last_status = SIM_STATUS_RUNNING;

	sExportState();
}

void sim_apply_car_contact( float world_x, float world_y, float world_z,
							float normal_x, float normal_y, float normal_z,
							float approach_speed, float impulse_mag, uint32_t other_id )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->vehicle.valid )
	{
		return;
	}
	if ( !( approach_speed >= 0.0f && approach_speed <= 150.0f && impulse_mag >= 0.0f && impulse_mag <= 60000.0f ) )
	{
		return;
	}
	float nlen = sqrtf( normal_x * normal_x + normal_y * normal_y + normal_z * normal_z );
	if ( !( nlen > 1.0e-4f ) )
	{
		return;
	}
	b3Vec3 nrm = { normal_x / nlen, normal_y / nlen, normal_z / nlen };
	// Keep car-to-car push primarily horizontal so sidepod rubs never launch the chassis airborne.
	nrm.y = b3ClampFloat( nrm.y, -0.18f, 0.18f );
	float nlen2 = sqrtf( nrm.x * nrm.x + nrm.y * nrm.y + nrm.z * nrm.z );
	if ( nlen2 > 1.0e-4f )
	{
		nrm.x /= nlen2;
		nrm.y /= nlen2;
		nrm.z /= nlen2;
	}

	b3BodyId chassis = sim->vehicle.chassis;
	b3Vec3 local_com = b3Body_GetLocalCenter( chassis );
	b3Vec3 raw_world = { world_x, world_y, world_z };
	b3Vec3 local = b3Body_GetLocalPoint( chassis, raw_world );
	local.x = b3ClampFloat( local.x, -0.95f, 0.95f );
	local.y = b3ClampFloat( local.y, local_com.y - 0.12f, local_com.y + 0.12f );
	local.z = b3ClampFloat( local.z, -2.20f, 2.20f );
	b3Vec3 world_hit = b3Body_GetWorldPoint( chassis, local );

	float clamped_j = b3ClampFloat( impulse_mag, 0.0f, 16000.0f );
	if ( clamped_j > 0.0f )
	{
		// Scale lever arm slightly inward on glancing light rubs to prevent unrealistic instant spin-outs
		// while preserving authentic pit-maneuver yaw on firm rear-quarter hits.
		b3Vec3 lever_local = local;
		if ( approach_speed < 4.6f )
		{
			lever_local.z *= 0.45f;
		}
		b3Vec3 apply_pt = b3Body_GetWorldPoint( chassis, lever_local );
		b3Vec3 J = b3MulSV( clamped_j, nrm );
		b3Body_ApplyLinearImpulse( chassis, J, apply_pt, true );
	}

	// Tuned wheel-to-wheel damage curve:
	//   < 4.6 m/s (~16.5 km/h closing delta): forgiving light racing rub -> 0 damage, 0 detached parts!
	//   4.6..10.2 m/s (~16.5..37 km/h): progressive structural denting / aero/mirror damage.
	//   >= 10.2 m/s (> 37 km/h): full BeamNG-class crash damage & part/wheel detachment.
	uint32_t dmg_flags = 0u;
	if ( approach_speed >= 4.6f )
	{
		float eff_speed = approach_speed < 10.2f
			? ( SIM_DAMAGE_THRESHOLD + ( approach_speed - 4.6f ) * 0.78f )
			: approach_speed;
		vehicle_apply_impact_ex( &sim->vehicle, eff_speed, local, SIM_COLLIDER_CAR, SIM_MAT_STEEL, &dmg_flags );
	}

	if ( sim->impact_count < SIM_MAX_IMPACTS )
	{
		SimImpactEvent* dst = &sim->impacts[sim->impact_count++];
		dst->world_pos[0] = world_hit.x;
		dst->world_pos[1] = world_hit.y;
		dst->world_pos[2] = world_hit.z;
		dst->local_pos[0] = local.x;
		dst->local_pos[1] = local.y;
		dst->local_pos[2] = local.z;
		dst->world_normal[0] = nrm.x;
		dst->world_normal[1] = nrm.y;
		dst->world_normal[2] = nrm.z;
		dst->approach_speed = approach_speed;
		dst->impulse = clamped_j;
		dst->collider_id = 0x40000000u | ( other_id & 0x0FFFFFFFu );
		dst->collider_kind = SIM_COLLIDER_CAR;
		dst->material = SIM_MAT_STEEL;
		dst->flags = dmg_flags;
	}
}

void sim_set_draft_factor( float drag_scale, float front_aero_scale )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid )
	{
		return;
	}
	sim->vehicle.draft_drag_scale = ( drag_scale >= 0.80f && drag_scale <= 1.0f ) ? drag_scale : 1.0f;
	sim->vehicle.draft_front_aero_scale =
		( front_aero_scale >= 0.82f && front_aero_scale <= 1.0f ) ? front_aero_scale : 1.0f;
}

void sim_pit_repair( void )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->vehicle.valid )
	{
		return;
	}
	vehicle_pit_service( &sim->vehicle );
}

void sim_set_pit_surface( uint32_t on_pit_asphalt )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->vehicle.valid )
	{
		return;
	}
	sim->vehicle.in_pit_lane = on_pit_asphalt ? 1 : 0;
}
