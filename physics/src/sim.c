// sim.c — deterministic kernel: world lifecycle, TRK1 parsing, lap logic,
// state export, FNV-1a-64 state hash. See docs/CONTRACTS.md §1, §8 (binding).

#include "sim/sim.h"
#include "crash.h"
#include "drs.h"
#include "gen3.h"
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
	DrsMap drs;

	uint32_t spawn_index;
	float spawn_yaw;

	// TRK1 v3: feature bits of the SRF1 chunk (sim.h). 0 on version 1 and 2.
	uint32_t features;
	// TRK1 v3: the TYR1 chunk, if the file has one: hard, medium, soft as
	// 1..5 and the minimum starting pressures in hundredths of a bar.
	int have_tyres;
	uint8_t tyre_trio[3];
	uint8_t tyre_min[2];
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

	// Track limits (sUpdateLimits)
	uint32_t out_ticks;	   // length of the excursion in progress
	uint32_t in_ticks;	   // since the last wheel came back
	uint32_t limit_count;  // this lap
	uint32_t limit_longest;
	uint32_t limit_total;  // since reset
	uint32_t limit_broken; // sticky until next start-line crossing
	uint32_t contact_grace; // ticks left after a contact with another car

	// ABI 1.6: TRK1 v2 props, registered world colliders, and the per-tick
	// impact event buffer. crash.c works on both collider arrays.
	SimColliderRuntime* track_props;
	SimColliderRuntime world_colliders[SIM_MAX_WORLD_COLLIDERS];
	CrashWorld crash;
	uint32_t col_hash_keys[SIM_COL_HASH_SIZE];
	uint16_t col_hash_vals[SIM_COL_HASH_SIZE]; // index + 1; 0 = empty

	SimImpactEvent impacts[SIM_MAX_IMPACTS];
	uint32_t impact_count;
} Sim;

static Sim g_sim; // zero-initialized: world_valid = 0, track_valid = 0

// Incremental nearest-centerline search window (samples each direction).
#define SIM_SEARCH_WINDOW 12

// Track limits (sim.h, sim_limits)
#define SIM_LIMIT_MIN_TICKS 100u	// 0.25 s before it counts
#define SIM_LIMIT_LONG_TICKS 400u	// 1 s: this one alone breaks the lap
#define SIM_LIMIT_MAX 3u			// so does the third
#define SIM_LIMIT_BACK_TICKS 40u	// 0.1 s with a wheel inside ends an excursion
#define SIM_LIMIT_CONTACT_TICKS 800u // 2 s after another car hit us
// A gate still counts this far outside the kerb: how long a car was off is the
// business of the track limits, the gates only stop short cuts.
#define SIM_GATE_MARGIN 6.0f

// TRK1 v2 static props (CONTRACTS §8): hard cap on prop_count and the packed
// on-disk record stride (type u16, _pad u16, pos f32[3], yaw f32, half f32[3],
// reserved u32 — 36 bytes).
// TRK1 v3 chunks (CONTRACTS §8).
#define SIM_MAX_CHUNKS 64u
#define SIM_CHUNK_SRF1 0x31465253u // "SRF1"
#define SIM_CHUNK_TYR1 0x31525954u // "TYR1"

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
// A feature of a version 3 track adds the state it owns behind that, so a
// track without features hashes as it always did.
static uint64_t sStateHash( const Sim* sim )
{
	const SimStateV1* s = &sim->state;
	uint64_t h = FNV_OFFSET;
	h = sFnv1a64( h, s, 184 );
	h = sFnv1a64( h, &s->checkpoint_mask, 4 );
	uint32_t features = sim->track_valid ? sim->track.features : 0u;
	if ( features != 0u )
	{
		if ( ( features & SIM_FEATURE_CONTROLS ) != 0u )
		{
			h = car2_hash( h, &sim->vehicle );
		}
		if ( ( features & ( SIM_FEATURE_TYRE2 | SIM_FEATURE_TYRELIFE ) ) != 0u )
		{
			h = tyre2_hash( h, &sim->vehicle );
		}
		if ( ( features & ( SIM_FEATURE_ROADSTATE | SIM_FEATURE_WATER ) ) != 0u )
		{
			h = roadstate_hash( h, &sim->track.road );
		}
	}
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
	roadstate_free( &t->road );
	surface_free( &t->road );
	relief_free( &t->road );
	road_free( &t->road );
	drs_free( &t->drs );
	free( t->samples );
	free( t->checkpoints );
	if ( t->mesh != NULL )
	{
		b3DestroyMesh( t->mesh );
	}
	memset( t, 0, sizeof( *t ) );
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

static void sTeardownWorld( void )
{
	if ( g_sim.world_valid )
	{
		vehicle_destroy( &g_sim.vehicle );
		b3DestroyWorld( g_sim.world );
		g_sim.world_valid = 0;
	}
	crash_free( &g_sim.crash );
	free( g_sim.track_props );
	g_sim.track_props = NULL;
	memset( g_sim.col_hash_vals, 0, sizeof( g_sim.col_hash_vals ) );
	g_sim.impact_count = 0u;
	if ( g_sim.track_valid )
	{
		sFreeTrack( &g_sim.track );
		g_sim.track_valid = 0;
	}
}

// Landscape and car in a new Box3D world. Everything else in it is created on
// demand by crash.c, so a world that is built again behaves exactly like the
// one a fresh load makes.
static void sBuildWorld( void )
{
	const Track* t = &g_sim.track;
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
	// SIM_CAT_MESH marks the landscape mesh for the chassis hull and the
	// off-corridor wheel ray (docs/TERRAIN.md §2): wheels may ride the mesh,
	// never a prop box. The legacy v1 wheel ray masks TERRAIN.
	groundShape.filter.categoryBits = SIM_CAT_TERRAIN | SIM_CAT_MESH;
	groundShape.filter.maskBits = ~0ull;
	b3CreateMeshShape( ground, &groundShape, t->mesh, b3Vec3_one );

	const CenterlineSample* spawn = &t->samples[t->spawn_index];
	b3Vec3 spawn_pos = b3MulAdd( spawn->pos, 0.9f, spawn->up );
	vehicle_create( g_sim.world, &g_sim.vehicle, spawn_pos, t->spawn_yaw );
	g_sim.vehicle.features = t->features;
	vehicle_grid_revs( &g_sim.vehicle );
	if ( ( t->features & SIM_FEATURE_TYRELIFE ) != 0u )
	{
		// Real tyre life, until the session says otherwise: what ranked laps use.
		g_sim.vehicle.wear_rate = 1.0f;
	}
	if ( t->have_tyres )
	{
		tyre2_circuit( &g_sim.vehicle, t->tyre_trio, t->tyre_min[0], t->tyre_min[1] );
	}
	crash_bind( &g_sim.crash, g_sim.world, &g_sim.vehicle, t->road.ground_y );
}

// Put every object back. If a loose object has been through this world, its
// contact and id pools remember that, so the world itself is replaced: a reset
// must replay bit for bit like a fresh load, whatever was hit before it.
static void sRestoreObjects( void )
{
	Sim* sim = &g_sim;
	if ( sim->crash.dirty )
	{
		// Session conditions survive.
		float wetness = sim->vehicle.wetness;
		float wear_rate = sim->vehicle.wear_rate;
		uint32_t compound = sim->vehicle.compound;
		vehicle_destroy( &sim->vehicle );
		b3DestroyWorld( sim->world );
		sBuildWorld();
		sim->vehicle.wetness = wetness;
		sim->vehicle.wear_rate = wear_rate;
		sim->vehicle.compound = compound;
	}
	crash_reset( &sim->crash );
	sim->impact_count = 0u;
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
	if ( version != 1 && version != 2 && version != 3 )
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

	// --- TRK1 v3: a list of chunks { magic u32, length u32, bytes } to the end
	// of the file (CONTRACTS §8). Walked here, before anything is allocated.
	// Unknown chunks are skipped; SRF1 carries the feature bits. Version 2
	// never reaches this block: what follows its props stays unread. ---
	uint32_t features = 0;
	const unsigned char* surface_body = NULL;
	uint32_t surface_len = 0;
	uint32_t surface_format = 0;
	int have_tyres = 0;
	uint8_t tyre_trio[3] = { 0 }, tyre_min[2] = { 0 };
	if ( version >= 3 )
	{
		size_t off = need;
		uint32_t chunks = 0;
		int have_surface = 0;
		while ( off < (size_t)len )
		{
			uint32_t chunk_magic, chunk_len;
			if ( (size_t)len - off < 8 || ++chunks > SIM_MAX_CHUNKS )
			{
				return SIM_ERR_BAD_CHUNK;
			}
			memcpy( &chunk_magic, r.p + off, 4 );
			memcpy( &chunk_len, r.p + off + 4, 4 );
			if ( ( chunk_len & 3u ) != 0u || (size_t)chunk_len > (size_t)len - off - 8 )
			{
				return SIM_ERR_BAD_CHUNK;
			}
			if ( chunk_magic == SIM_CHUNK_SRF1 )
			{
				uint16_t format, edition;
				if ( have_surface || chunk_len < 8u )
				{
					return SIM_ERR_BAD_CHUNK;
				}
				have_surface = 1;
				memcpy( &format, r.p + off + 8, 2 );
				memcpy( &edition, r.p + off + 10, 2 );
				memcpy( &features, r.p + off + 12, 4 );
				// Format 1 is the header alone and names no materials; format
				// 2 carries the map, made for one edition of the table.
				if ( format != 1u && format != SURFACE_FORMAT )
				{
					return SIM_ERR_BAD_CHUNK;
				}
				if ( edition != ( format == 1u ? 0u : SURFACE_EDITION ) || ( features & ~SIM_FEATURE_READY ) != 0u )
				{
					return SIM_ERR_BAD_FEATURES;
				}
				surface_body = r.p + off + 16;
				surface_len = chunk_len - 8u;
				surface_format = format;
			}
			else if ( chunk_magic == SIM_CHUNK_TYR1 )
			{
				// The circuit's tyres: format u16 = 1, hard, medium, soft
				// (1..5), minimum pressure front and rear (0.01 bar), 0.
				const unsigned char* b = r.p + off + 8;
				uint16_t format;
				if ( have_tyres || chunk_len != 8u )
				{
					return SIM_ERR_BAD_CHUNK;
				}
				memcpy( &format, b, 2 );
				memcpy( tyre_trio, b + 2, 3 );
				memcpy( tyre_min, b + 5, 2 );
				if ( format != 1u || b[7] != 0u || !tyre2_circuit_ok( tyre_trio, tyre_min[0], tyre_min[1] ) )
				{
					return SIM_ERR_BAD_CHUNK;
				}
				have_tyres = 1;
			}
			off += 8 + (size_t)chunk_len;
		}
		if ( ( features & SIM_FEATURE_TYRELIFE ) != 0u && ( features & SIM_FEATURE_TYRE2 ) == 0u )
		{
			return SIM_ERR_BAD_FEATURES; // the life of a tyre that is not there
		}
		if ( ( features & SIM_FEATURE_ROADSTATE ) != 0u && ( features & SIM_FEATURE_SURFACE ) == 0u )
		{
			return SIM_ERR_BAD_FEATURES; // the session levels and the materials stand in the map
		}
		if ( have_tyres && ( features & SIM_FEATURE_TYRE2 ) == 0u )
		{
			return SIM_ERR_BAD_FEATURES; // tyres named for a track that does not drive on them
		}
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
	if ( road_load( &t->road, t->samples, sample_count, version >= 2 ) != 0 || drs_load( &t->drs, t->samples, sample_count ) != 0 )
	{
		free( props );
		sFreeTrack( t );
		return SIM_ERR_ALLOC;
	}
	if ( version >= 3 )
	{
		// The surface map and the road state grid: the only allocations the
		// new modules make. Without an SRF1 chunk the track has no features.
		t->features = features;
		t->road.features = features;
		t->have_tyres = have_tyres;
		memcpy( t->tyre_trio, tyre_trio, sizeof( tyre_trio ) );
		memcpy( t->tyre_min, tyre_min, sizeof( tyre_min ) );
		int32_t rc = surface_body != NULL ? surface_load( &t->road, surface_format, surface_body, surface_len ) : 0;
		if ( rc == 0 )
		{
			rc = roadstate_load( &t->road );
		}
		if ( rc == 0 && ( features & SIM_FEATURE_RELIEF ) != 0u )
		{
			rc = relief_build( &t->road );
		}
		if ( rc != 0 )
		{
			free( props );
			sFreeTrack( t );
			return rc;
		}
	}
	g_sim.track_valid = 1;

	// --- TRK1 v2 props (CONTRACTS §8): id 0x80000000|i, kind and material from
	// the record type. ---
	if ( prop_count > 0 )
	{
		g_sim.track_props = (SimColliderRuntime*)calloc( prop_count, sizeof( SimColliderRuntime ) );
		if ( g_sim.track_props == NULL )
		{
			free( props );
			sTeardownWorld();
			return SIM_ERR_ALLOC;
		}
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
		e->half = pr->half;
		e->deform_max = pr->type == 0 ? 0.35f : ( pr->type == 1 ? 0.20f : 0.0f );
		crash_init_collider( e );
	}
	free( props );
	props = NULL;
	g_sim.crash.props = g_sim.track_props;
	g_sim.crash.prop_count = prop_count;
	crash_set_colliders( &g_sim.crash, g_sim.world_colliders, 0u );

	sBuildWorld();

	sim_reset();
	return 0;
}

// ---------------------------------------------------------------------------
// Lap logic — incremental nearest-centerline tracking, deterministic.
// ---------------------------------------------------------------------------

static float sDistSqToSample( b3Vec3 p, const CenterlineSample* s, int planar )
{
	b3Vec3 d = b3Sub( p, s->pos );
	if ( planar )
	{
		d.y = 0.0f;
	}
	return b3Dot( d, d );
}

// Search a fixed window around the previous nearest index; fixed iteration
// order and strict '<' make the result deterministic.
static uint32_t sFindNearest( const Track* t, b3Vec3 p, uint32_t last, int planar )
{
	uint32_t n = t->sample_count;
	uint32_t best = last;
	float best_d = sDistSqToSample( p, &t->samples[last], planar );
	for ( int k = -SIM_SEARCH_WINDOW; k <= SIM_SEARCH_WINDOW; ++k )
	{
		if ( k == 0 )
		{
			continue;
		}
		uint32_t idx = (uint32_t)( ( (int)last + k + (int)n ) % (int)n );
		float d = sDistSqToSample( p, &t->samples[idx], planar );
		if ( d < best_d )
		{
			best_d = d;
			best = idx;
		}
	}
	return best;
}

static void sClearLimits( Sim* sim )
{
	sim->out_ticks = 0u;
	sim->in_ticks = 0u;
	sim->limit_count = 0u;
	sim->limit_longest = 0u;
	sim->limit_broken = 0u;
}

// Count how long the whole car is off the circuit.
static void sUpdateLimits( Sim* sim )
{
	int outside = 1;
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		outside &= sim->vehicle.wheels[i].outside > 0.0f;
	}
	int excused = sim->contact_grace > 0u;
	if ( excused )
	{
		sim->contact_grace--;
	}
	if ( !outside )
	{
		if ( sim->out_ticks > 0u && ++sim->in_ticks >= SIM_LIMIT_BACK_TICKS )
		{
			sim->out_ticks = 0u;
			sim->in_ticks = 0u;
		}
		return;
	}
	sim->in_ticks = 0u;
	if ( excused )
	{
		return;
	}
	if ( ++sim->out_ticks == SIM_LIMIT_MIN_TICKS + 1u )
	{
		sim->limit_count++;
		sim->limit_total++;
	}
	if ( sim->out_ticks > SIM_LIMIT_MIN_TICKS && sim->out_ticks > sim->limit_longest )
	{
		sim->limit_longest = sim->out_ticks;
	}
	if ( sim->out_ticks > SIM_LIMIT_LONG_TICKS || sim->limit_count >= SIM_LIMIT_MAX )
	{
		sim->limit_broken = 1u;
	}
}

static void sUpdateLap( uint32_t* status )
{
	Sim* sim = &g_sim;
	const Track* t = &sim->track;
	uint32_t n = t->sample_count;

	b3Pos body_pos = b3Body_GetPosition( sim->vehicle.chassis );
	b3Vec3 p = { body_pos.x, body_pos.y, body_pos.z };

	uint32_t prev_idx = sim->nearest_idx;
	// Deep below the roadway, height biases the nearest sample downhill.
	// Track the local horizontal station for recovery, but do not score
	// sectors, cross the line or reset the harvest account from below.
	int below = p.y < t->samples[prev_idx].pos.y - 4.0f;
	uint32_t idx = sFindNearest( t, p, prev_idx, below );
	sim->nearest_idx = idx;
	if ( below )
	{
		*status |= SIM_STATUS_OFF_TRACK;
		return;
	}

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
	sim->vehicle.drs_allowed = drs_inside( &t->drs, t->drs.station[idx] + b3ClampFloat( along, -0.5f * seg, 0.5f * seg ) );
	sUpdateLimits( sim );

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
			if ( b3AbsFloat( lateral ) > 0.5f * s->width + ROAD_KERB_WIDTH + SIM_GATE_MARGIN )
			{
				// Went past the gate instead of through it.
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
			sim->vehicle.recovered = 0.0f;
			*status |= sim->limit_broken ? SIM_STATUS_LIMITS : 0u;
		}
		else if ( mask != 0 || sim->lap_invalid )
		{
			*status |= SIM_STATUS_LAP_INVALID;
		}
		// New lap begins either way.
		sim->state.checkpoint_mask = 0;
		sim->lap_invalid = 0;
		sim->lap_start_tick = sim->state.tick;
		sClearLimits( sim );
	}
	else if ( wrapped_back )
	{
		// Reversed across the start line: restart lap tracking.
		sim->state.checkpoint_mask = 0;
		sim->lap_invalid = 0;
		sim->lap_start_tick = sim->state.tick;
		sClearLimits( sim );
	}

	if ( sim->lap_invalid )
	{
		*status |= SIM_STATUS_LAP_INVALID;
	}
	if ( sim->limit_broken )
	{
		*status |= SIM_STATUS_LIMITS;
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
// Public API
// ---------------------------------------------------------------------------

// A reset rebuilds the road state from the file (rubber, dirt, water).
static void sResetRoadState( Sim* sim )
{
	if ( ( sim->track.features & ( SIM_FEATURE_ROADSTATE | SIM_FEATURE_WATER ) ) != 0u )
	{
		roadstate_reset( &sim->track.road );
	}
}

void sim_reset( void )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->track_valid )
	{
		return;
	}

	sRestoreObjects();

	const Track* t = &sim->track;
	const CenterlineSample* spawn = &t->samples[t->spawn_index];
	b3Vec3 spawn_pos = b3MulAdd( spawn->pos, 0.9f, spawn->up );
	vehicle_reset( sim->world, &sim->vehicle, spawn_pos, t->spawn_yaw );
	sResetRoadState( sim );

	memset( &sim->state, 0, sizeof( sim->state ) );
	sim->nearest_idx = t->spawn_index;
	sim->lap_start_tick = 0;
	sim->lap_invalid = 0;
	sim->lap_time_ticks = 0;
	sim->last_status = SIM_STATUS_RUNNING;
	sClearLimits( sim );
	sim->limit_total = 0u;
	sim->contact_grace = 0u;

	sExportState();
}

int32_t sim_set_setup( int32_t wing, int32_t bias, int32_t gearing )
{
	if ( !g_sim.world_valid || !g_sim.track_valid || g_sim.state.tick != 0 ||
		 wing < -3 || wing > 3 || bias < -4 || bias > 4 || gearing < -3 || gearing > 3 )
	{
		return 0;
	}
	g_sim.vehicle.wing = wing;
	g_sim.vehicle.bias = bias;
	g_sim.vehicle.gearing = gearing;
	return 1;
}

uint32_t sim_features( void )
{
	return g_sim.track_valid ? g_sim.track.features : 0u;
}

float sim_brake_front( void )
{
	return g_sim.track_valid && ( g_sim.track.features & SIM_FEATURE_CAR2 ) != 0u ? g_sim.vehicle.car2_front : 0.0f;
}

float sim_tire_layer( uint32_t wheel, uint32_t layer )
{
	return g_sim.track_valid && g_sim.world_valid && wheel < SIM_WHEEL_COUNT &&
				   ( g_sim.track.features & SIM_FEATURE_TYRE2 ) != 0u
			   ? tyre2_layer( &g_sim.vehicle, (int)wheel, layer )
			   : 0.0f;
}

float sim_tire_pressure( uint32_t wheel )
{
	return g_sim.track_valid && g_sim.world_valid && wheel < SIM_WHEEL_COUNT &&
				   ( g_sim.track.features & SIM_FEATURE_TYRE2 ) != 0u
			   ? g_sim.vehicle.t2[wheel].pressure
			   : 0.0f;
}

uint32_t sim_compound_name( uint32_t slot )
{
	return g_sim.track_valid && g_sim.world_valid && ( g_sim.track.features & SIM_FEATURE_TYRE2 ) != 0u
			   ? tyre2_compound( &g_sim.vehicle, slot )
			   : 0u;
}

float sim_tire_set_pressure( uint32_t wheel )
{
	return g_sim.track_valid && g_sim.world_valid && wheel < SIM_WHEEL_COUNT &&
				   ( g_sim.track.features & SIM_FEATURE_TYRE2 ) != 0u
			   ? tyre2_set_pressure( &g_sim.vehicle, (int)wheel )
			   : 0.0f;
}

float sim_tire_life( uint32_t wheel, uint32_t which )
{
	return g_sim.track_valid && g_sim.world_valid && wheel < SIM_WHEEL_COUNT
			   ? tyre2_life_out( &g_sim.vehicle, (int)wheel, which )
			   : 0.0f;
}

int32_t sim_tire_leak( uint32_t wheel, float rate )
{
	return g_sim.track_valid && g_sim.world_valid && wheel < SIM_WHEEL_COUNT ? tyre2_leak( &g_sim.vehicle, (int)wheel, rate ) : 0;
}

int32_t sim_set_setup3( sim_ptr_t ptr )
{
	if ( !g_sim.world_valid || !g_sim.track_valid || g_sim.state.tick != 0 || ptr == 0 )
	{
		return 0;
	}
	int8_t setup[12];
	memcpy( setup, (const void*)ptr, sizeof( setup ) );
	return car2_setup( &g_sim.vehicle, setup );
}

int32_t sim_control( uint32_t which )
{
	return g_sim.world_valid ? car2_control( &g_sim.vehicle, which ) : 0;
}

#ifdef SIM_PRACTICE_BALANCE
int32_t sim_set_practice_balance( int32_t roll, int32_t coast )
{
	if ( !g_sim.world_valid || !g_sim.track_valid || g_sim.state.tick != 0 ||
		 roll < -1 || roll > 1 || coast < -1 || coast > 1 )
	{
		return 0;
	}
	g_sim.vehicle.practice_roll = roll;
	g_sim.vehicle.practice_coast = coast;
	return 1;
}
#endif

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

	vehicle_update( sim->world, &sim->vehicle, &sim->track.road, steer_f, throttle_f, brake_f, flags );
	SimImpactSink sink = { sim->impacts, &sim->impact_count, SIM_MAX_IMPACTS };
	crash_pre_step( &sim->crash, &sink );
	b3World_Step( sim->world, SIM_DT, 4 );

	// Landscape hits of this step, then boards, bollards and loose objects.
	vehicle_accumulate_damage_ex( sim->world, &sim->vehicle, &sink );
	crash_post_step( &sim->crash, &sink );
	if ( ( sim->track.features & ( SIM_FEATURE_ROADSTATE | SIM_FEATURE_WATER ) ) != 0u )
	{
		for ( uint32_t i = 0; i < sim->impact_count; ++i )
		{
			// A hard hit leaves bits of both on the road around it.
			const SimImpactEvent* hit = &sim->impacts[i];
			if ( hit->approach_speed > 6.0f )
			{
				b3Vec3 at = { hit->world_pos[0], hit->world_pos[1], hit->world_pos[2] };
				roadstate_debris( &sim->track.road, sim->nearest_idx, at, b3MinFloat( 0.9f, 0.04f * hit->approach_speed ) );
			}
		}
		roadstate_step( &sim->track.road, sim->state.tick );
	}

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
	return (uint32_t)( sStateHash( &g_sim ) & 0xFFFFFFFFull );
}

uint32_t sim_state_hash_hi( void )
{
	return (uint32_t)( sStateHash( &g_sim ) >> 32 );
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
	if ( w && ( g_sim.track.features & SIM_FEATURE_TYRE2 ) != 0u )
	{
		return g_sim.vehicle.t2p[wheel].thermal; // the three zones, as the tyre itself counts them
	}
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

	if ( sim->crash.dirty )
	{
		sRestoreObjects(); // the bodies of the old set go with the old world
	}
	memset( sim->col_hash_vals, 0, sizeof( sim->col_hash_vals ) );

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
		e->half = ( b3Vec3 ){ rec.half[0], rec.half[1], rec.half[2] };
		e->mass = rec.mass;
		e->break_speed = rec.break_speed;
		e->deform_max = rec.deform_max;
		crash_init_collider( e );

		sColHashInsert( sim, e->id, (uint16_t)( reg + 1u ) );
		reg++;
	}

	if ( crash_set_colliders( &sim->crash, sim->world_colliders, reg ) != 0 )
	{
		return SIM_ERR_ALLOC;
	}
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
	if ( !sim->world_valid || sim->crash.col_count == 0u )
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

uint32_t sim_moved_count( void )
{
	return g_sim.world_valid ? g_sim.crash.moved_count : 0u;
}

sim_ptr_t sim_moved_ptr( void )
{
	return (sim_ptr_t)&g_sim.crash.moved[0];
}

// ---------------------------------------------------------------------------
// ABI 1.9 (additive): DRS, energy store, compounds and wear, track limits.
// ---------------------------------------------------------------------------

uint32_t sim_drs_zone_count( void )
{
	return g_sim.track_valid ? g_sim.track.drs.count : 0u;
}

sim_ptr_t sim_drs_zone_ptr( void )
{
	return (sim_ptr_t)&g_sim.track.drs.zones[0];
}

float sim_drs_open( void )
{
	return g_sim.world_valid ? g_sim.vehicle.drs_open : 0.0f;
}

float sim_energy( void )
{
	return g_sim.world_valid ? vehicle_energy( &g_sim.vehicle ) : 0.0f;
}

float sim_boost( void )
{
	return g_sim.world_valid ? vehicle_boost( &g_sim.vehicle ) : 0.0f;
}

void sim_set_compound( uint32_t compound )
{
	if ( g_sim.world_valid && compound < SIM_COMPOUND_COUNT )
	{
		g_sim.vehicle.compound = compound;
	}
}

void sim_set_wear( float rate )
{
	if ( g_sim.world_valid )
	{
		g_sim.vehicle.wear_rate = tyre2_life_on( &g_sim.vehicle ) ? tyre2_life_factor( &g_sim.vehicle, rate )
																   : rate > 0.0f ? b3MinFloat( 20.0f, rate ) : 0.0f;
	}
}

float sim_tire_wear( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->wear : 0.0f;
}

float sim_tire_flat( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->flat : 0.0f;
}

float sim_brake_temp( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->t_brake : 25.0f;
}

float sim_brake_pressure( void )
{
	const Sim* sim = &g_sim;
	return ( sim->world_valid && sim->vehicle.valid ) ? sim->vehicle.brake_pressure : 0.0f;
}

float sim_wheel_omega( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->omega : 0.0f;
}

uint32_t sim_wheel_contact( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return ( w && w->in_contact ) ? 1u : 0u;
}

float sim_harvested( void )
{
	const Sim* sim = &g_sim;
	return ( sim->world_valid && sim->vehicle.valid ) ? sim->vehicle.recovered : 0.0f;
}

uint32_t sim_tire_surface( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->surface : SIM_SURFACE_ROAD;
}

float sim_tire_texture( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	if ( w == NULL || !g_sim.track_valid || !w->in_contact || !w->road_hint_valid || w->surface == SIM_SURFACE_GRASS )
	{
		return 0.0f;
	}
	return relief_texture( &g_sim.track.road, w->road_hint, w->road_lateral );
}

int32_t sim_road_pass( uint32_t row, uint32_t rows, int32_t from_cm, int32_t to_cm, uint32_t work )
{
	if ( !g_sim.world_valid || !g_sim.track_valid || from_cm < -5000 || from_cm > 5000 || to_cm < -5000 || to_cm > 5000 )
	{
		return 0;
	}
	return roadstate_rival( &g_sim.track.road, row, rows, 0.01f * (float)from_cm, 0.01f * (float)to_cm,
							(float)( work > 20000u ? 20000u : work ) );
}

sim_ptr_t sim_road_state_ptr( void )
{
	uint32_t rows = 0u;
	return g_sim.track_valid ? (sim_ptr_t)(uintptr_t)roadstate_cells( &g_sim.track.road, &rows ) : 0;
}

uint32_t sim_road_state_rows( void )
{
	uint32_t rows = 0u;
	if ( g_sim.track_valid )
	{
		(void)roadstate_cells( &g_sim.track.road, &rows );
	}
	return rows;
}

static uint64_t sRoadHash( void )
{
	return g_sim.track_valid ? roadstate_hash( FNV_OFFSET, &g_sim.track.road ) : 0u;
}

uint32_t sim_road_hash_lo( void )
{
	return (uint32_t)sRoadHash();
}

uint32_t sim_road_hash_hi( void )
{
	return (uint32_t)( sRoadHash() >> 32 );
}

float sim_tire_dirt( uint32_t wheel, uint32_t which )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	if ( w == NULL || !g_sim.track_valid || which > SIM_DIRT_ON_LOOSE )
	{
		return 0.0f;
	}
	return which == SIM_DIRT_LOOSE	? ( w->in_contact ? w->loose : 0.0f )
		   : which == SIM_DIRT_FINE ? roadstate_tyre( &g_sim.track.road, (int)wheel, 1 )
									: roadstate_tyre( &g_sim.track.road, (int)wheel, 0 );
}

uint32_t sim_tire_material( uint32_t wheel )
{
	const WheelRuntime* w = sTelemetryWheel( wheel );
	return w ? w->material : 0u;
}

uint32_t sim_limits( uint32_t which )
{
	const Sim* sim = &g_sim;
	switch ( sim->world_valid ? which : 4u )
	{
		case SIM_LIMIT_COUNT:
			return sim->limit_count;
		case SIM_LIMIT_LONGEST:
			return sim->limit_longest;
		case SIM_LIMIT_NOW:
			return sim->out_ticks;
		case SIM_LIMIT_TOTAL:
			return sim->limit_total;
		default:
			return 0u;
	}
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

	sRestoreObjects();

	b3Vec3 pos = { x, y, z };
	vehicle_reset( sim->world, &sim->vehicle, pos, yaw );
	sResetRoadState( sim );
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
	sClearLimits( sim );
	sim->limit_total = 0u;
	sim->contact_grace = 0u;

	sExportState();
}

// Preview and commit use identical geometry. The caller can hold a lift
// while traffic passes without stepping, rewinding or moving the car.
static int sRejoinPose( int32_t opposite, float pose[4] )
{
	const Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->track_valid || !sim->vehicle.valid || sim->nearest_idx >= sim->track.sample_count ||
		 ( opposite != 0 && opposite != 1 ) )
	{
		return 0;
	}
	const CenterlineSample* s = &sim->track.samples[sim->nearest_idx];
	const b3Vec3 t = s->tangent;
	const float h2 = t.x * t.x + t.z * t.z;
	if ( !( h2 > 1.0e-8f && h2 < 1.0e6f && s->width > 3.0f ) )
	{
		return 0;
	}

	// Follow the bank, leaving 1.6 m between the chassis centre and the
	// white line, capped at 10 m offset on wide proving grounds.
	// Keep signed horizontal progress, even just before the
	// timing line. A vertical fall must not gain distance on a slope.
	const b3Vec3 side = b3Normalize( b3Cross( s->up, t ) );
	const b3Pos p = b3Body_GetPosition( sim->vehicle.chassis );
	const float dx = p.x - s->pos.x, dz = p.z - s->pos.z;
	const float sign = ( ( dx * t.z - dz * t.x < 0.0f ) != opposite ) ? -1.0f : 1.0f;
	const b3Vec3 shift = b3MulSV( sign * b3ClampFloat( 0.5f * s->width - 1.6f, 0.0f, 10.0f ), side );
	const float lon = ( ( dx - shift.x ) * t.x + ( dz - shift.z ) * t.z ) / h2;
	const uint32_t n = sim->track.sample_count, i = sim->nearest_idx;
	const uint32_t adj = lon < 0.0f ? ( i + n - 1 ) % n : ( i + 1 ) % n;
	const float reach = 0.5f * b3Distance( sim->track.samples[adj].pos, s->pos );
	b3Vec3 pos = b3Add( b3Add( s->pos, shift ), b3MulSV( b3ClampFloat( lon, -reach, reach ), t ) );
	pos.y += 0.86f;
	if ( !( pos.x >= -1.0e6f && pos.x <= 1.0e6f && pos.y >= -1.0e5f && pos.y <= 1.0e5f &&
			pos.z >= -1.0e6f && pos.z <= 1.0e6f ) )
	{
		return 0;
	}
	pose[0] = pos.x;
	pose[1] = pos.y;
	pose[2] = pos.z;
	pose[3] = b3Atan2( t.x, t.z );
	return 1;
}

sim_ptr_t sim_rejoin_pose( int32_t opposite )
{
	static float pose[4];
	return sRejoinPose( opposite, pose ) ? (sim_ptr_t)pose : 0;
}

int32_t sim_rejoin( int32_t opposite )
{
	Sim* sim = &g_sim;
	Vehicle* v = &sim->vehicle;
	float pose[4];
	if ( !sRejoinPose( opposite, pose ) )
	{
		return 0;
	}
	const b3Vec3 pos = { pose[0], pose[1], pose[2] };

	// The marshals still repair the car. Restore only persistent stint data
	// after vehicle_reset clears damage, velocities, contacts and slip history.
	const Vehicle before = *v;
	vehicle_reset( sim->world, v, pos, pose[3] );
	v->wing = before.wing;
	v->bias = before.bias;
	v->gearing = before.gearing;
#ifdef SIM_PRACTICE_BALANCE
	v->practice_roll = before.practice_roll;
	v->practice_coast = before.practice_coast;
#endif
	v->energy = before.energy;
	v->recovered = before.recovered;
	// Track version 3: what the driver had set from the wheel, and the new
	// tyre states, come along as wear and temperatures do.
	car2_rejoin( v, &before );
	tyre2_rejoin( v, &before );
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		WheelRuntime* w = &v->wheels[i];
		const WheelRuntime* old = &before.wheels[i];
		w->wear = old->wear;
		w->flat = old->flat;
		w->t_surf = old->t_surf;
		w->t_core = old->t_core;
		w->t_brake = old->t_brake;
	}
	vehicle_seed_wheel_centers( v );

	// Keep tick, checkpoints, lap timing, infringements and displaced scenery.
	// End the excursion without advancing the clock or awarding a sector.
	memset( sim->crash.contacts, 0, sizeof( sim->crash.contacts ) );
	memset( sim->crash.pulses, 0, sizeof( sim->crash.pulses ) );
	sim->crash.near_valid = 0u;
	sim->impact_count = 0u;
	sim->contact_grace = 0u;
	sim->out_ticks = sim->in_ticks = 0u;
	sim->last_status = SIM_STATUS_RUNNING | ( sim->lap_invalid ? SIM_STATUS_LAP_INVALID : 0u ) |
					   ( sim->limit_broken ? SIM_STATUS_LIMITS : 0u );
	sExportState();
	return 1;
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

	sim->contact_grace = SIM_LIMIT_CONTACT_TICKS;

	b3BodyId chassis = sim->vehicle.chassis;
	b3Vec3 local_com = b3Body_GetLocalCenter( chassis );
	b3Vec3 raw_world = { world_x, world_y, world_z };
	b3Vec3 local = b3Body_GetLocalPoint( chassis, raw_world );
	local.x = b3ClampFloat( local.x, -0.95f, 0.95f );
	local.y = b3ClampFloat( local.y, local_com.y - 0.12f, local_com.y + 0.12f );
	local.z = b3ClampFloat( local.z, -2.20f, 2.20f );
	b3Vec3 world_hit = b3Body_GetWorldPoint( chassis, local );

	float clamped_j = b3ClampFloat( impulse_mag, 0.0f, approach_speed < 4.6f ? 16000.0f : 45000.0f );
	// Callers work the impulse out from the present speed, tick by tick. What an
	// earlier hit on this side still has to deliver is already on its way.
	clamped_j = b3MaxFloat( 0.0f, clamped_j - crash_pending_push( &sim->crash, nrm ) );
	if ( clamped_j > 0.0f )
	{
		// Scale lever arm slightly inward on glancing light rubs to prevent unrealistic instant spin-outs
		// while preserving authentic pit-maneuver yaw on firm rear-quarter hits.
		b3Vec3 lever_local = local;
		if ( approach_speed < 4.6f )
		{
			lever_local.z *= 0.45f;
		}
		b3Vec3 J = b3MulSV( clamped_j, nrm );
		if ( approach_speed < 4.6f )
		{
			b3Body_ApplyLinearImpulse( chassis, J, b3Body_GetWorldPoint( chassis, lever_local ), true );
		}
		else
		{
			// Both cars crush: the shunt takes 10 to 30 ms, not one tick.
			crash_push_car( &sim->crash, J, lever_local, 24.0f + 1.4f * approach_speed );
		}
	}

	// Tuned wheel-to-wheel damage curve:
	//   < 4.6 m/s (~16.5 km/h closing delta): forgiving light racing rub -> 0 damage, 0 detached parts!
	//   4.6..10.2 m/s (~16.5..37 km/h): progressive structural denting / aero/mirror damage.
	//   >= 10.2 m/s (> 37 km/h): full crash damage & part/wheel detachment.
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
	if ( !( drag_scale == drag_scale ) )
	{
		drag_scale = 1.0f;
	}
	if ( !( front_aero_scale == front_aero_scale ) )
	{
		front_aero_scale = 1.0f;
	}
	sim->vehicle.draft_drag_scale = b3ClampFloat( drag_scale, 0.75f, 1.0f );
	sim->vehicle.draft_front_aero_scale = b3ClampFloat( front_aero_scale, 0.76f, 1.0f );
}

void sim_pit_repair( void )
{
	Sim* sim = &g_sim;
	if ( !sim->world_valid || !sim->vehicle.valid )
	{
		return;
	}
	vehicle_pit_service( &sim->vehicle );
	roadstate_clean_tyres( &sim->track.road ); // a new set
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
