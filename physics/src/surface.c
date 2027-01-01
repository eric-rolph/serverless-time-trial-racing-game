// surface.c — the surface map of a version 3 track (docs/DRIVING-NEXT.md §5
// and §6, package 1).
//
// The generator decides what lies where and writes it into the SRF1 chunk of
// the track file (docs/CONTRACTS.md §8). This file reads it: for the ground
// under one tyre it gives the material and its numbers, blended over the width
// of the tyre, and the distance to the track limit. Grip goes through the one
// rule of grip_combine.c; drag, the softness of the ground and the heat of an
// abrasive surface are applied by vehicle.c behind SIM_FEATURE_SURFACE.
//
// Fixed work per call: one pass over at most SURFACE_MAX_BANDS bands of one
// centreline sample, or four cells of the outer ground. No allocation after
// surface_load.

#include "gen3.h"

#include <stdlib.h>
#include <string.h>

#define MAT_HARD 1u
#define MAT_LINE 2u
#define MAT_LOOSE 4u
#define MAT_PAINT 8u

typedef struct Material
{
	float grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat;
	uint32_t flags;
	float abrasion;
} Material;

// Wear follows the texture: in the tyre lab the same sliding wore 0.35, 1.0
// and 1.8 times as much rubber off at texture 0.05, 0.25 and 0.45 (row B16 at
// 8 degrees) [lab], a slope of 3.6. Loose ground (grass, gravel, sand, dirt)
// gives way under a sliding tyre instead of rubbing it: a fifth of bedded-in
// asphalt [E, no measurement; below the 0.35 of the smoothest paved surface
// of the lab]. Firm ground without a texture figure (artificial turf, the
// grass grid, cobbles, metal) wears as bedded-in asphalt does [C].
#define SURFACE_ABRASION_LOOSE 0.2f
#define SURFACE_ABRASION( texture, flags )                                                                             \
	( ( ( flags ) & MAT_LOOSE ) != 0u ? SURFACE_ABRASION_LOOSE                                                         \
									  : ( ( texture ) > 0.0f ? 1.0f + 3.6f * ( ( texture ) - 0.25f ) : 1.0f ) )

#define MAT( ident, name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, pic, pic_s,   \
			 snd, snd_s )                                                                                              \
	{ grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, SURFACE_ABRASION( texture, flags ) },
static const Material kMaterial[SURFACE_MATERIAL_COUNT] = {
#include "materials.inc"
};
#undef MAT

// The tyre's own rolling loss (vehicle.c) is part of every material's figure.
#define SURFACE_TYRE_ROLLING 0.0135f
// Half the width of the tread (m): bands are blended over it.
#define SURFACE_HALF_TREAD 0.115f
// A quarter of the car's weight (N): digging drag is a share of it, not of
// the wheel load, which the downforce more than doubles at speed.
#define SURFACE_QUARTER_WEIGHT ( 0.25f * 800.0f * 9.81f )
// Patch speed over the ground (m/s) up to which a driven wheel in a bed is
// treated as crawling out, and from which it is treated as a car at speed.
#define SURFACE_CRAWL 3.0f
#define SURFACE_SPEED_FULL 9.0f
// A bed does not bite harder with speed: a car that comes fast skims
// [S: racing gravel traps slow a car at no more than 0.6 g, and only once it
// is below about 80 km/h; tests looked at by John Fitch, grandprix.com,
// 21 August 2000]. The furrow of a rolling wheel is full up to 20 km/h and
// falls in a straight line to 0.6 of itself at 130 km/h [E in shape and
// size: set so that a car rolling freely loses 0.27 to 0.33 g in gravel and
// 0.16 to 0.20 g in sand from 20 to 60 km/h, air and tyres included].
#define SURFACE_SKIM_FROM 5.56f
#define SURFACE_SKIM_FULL 36.1f
#define SURFACE_SKIM 0.60f
// The floor in the bed. Road cars leave ruts of 35 to 42 mm when they roll
// into round gravel [S: Ambroz and others 2020]; a Formula One car's floor
// stands about as high as that above the road [C: 0.055 m, the middle of the
// 0.04 to 0.07 m it is drawn at]. The rut is taken in proportion to the
// digging drag (0.040 m in gravel), and to the skim. A bed is not level:
// the floor begins to plough 15 mm before it reaches the mean depth of the
// rut and ploughs in full 15 mm below it, with up to a tenth of a quarter
// of the weight per wheel [E]. At standing height that is nothing; the
// soft ground, braking and downforce bring the body down.
#define SURFACE_RUT_PER_DIG 0.16f
#define SURFACE_FLOOR_HEIGHT 0.055f
#define SURFACE_FLOOR_FULL 0.030f
#define SURFACE_FLOOR 0.10f
// Paint in the wet loses a little more with speed: nothing up to 70 km/h
// [S: MnDOT report 2025-30, sliders up to 70 km/h, "drops further" above],
// 10 % at 200 km/h [E in size].
#define SURFACE_PAINT_FROM 19.4f
#define SURFACE_PAINT_FULL 55.6f
#define SURFACE_PAINT_LOSS 0.10f
#define SURFACE_SESSION_BYTES 16u
#define SURFACE_GRID_BYTES 16u
#define SURFACE_SAMPLE_BYTES 12u
#define SURFACE_BAND_BYTES 4u
#define SURFACE_FEATURE_BYTES 16u
#define SURFACE_MAX_FEATURES 4096u
#define SURFACE_MAX_CELLS ( 4096u * 4096u )

struct SurfaceMap
{
	unsigned char* body;  // owned copy of the chunk body
	uint32_t* sample_off; // owned: where each sample's record begins in `body`
	uint32_t count;
	// Outer ground: cells of grid_cell metres over the circuit's box.
	const unsigned char* cells;
	float grid_x0, grid_z0, grid_cell, grid_inv;
	uint32_t grid_nx, grid_nz;
	// Session values of the file, for the packages that read them (3, 6, 9).
	float air_c, road_c, rubber, dust;
	// Single things of the road (package 4), 16 bytes each.
	const unsigned char* features;
	uint32_t feature_count;
};
typedef struct SurfaceMap SurfaceMap;

static uint16_t sU16( const unsigned char* p )
{
	uint16_t v;
	memcpy( &v, p, 2 );
	return v;
}

static int16_t sI16( const unsigned char* p )
{
	int16_t v;
	memcpy( &v, p, 2 );
	return v;
}

static uint32_t sU32( const unsigned char* p )
{
	uint32_t v;
	memcpy( &v, p, 4 );
	return v;
}

static float sF32( const unsigned char* p )
{
	float v;
	memcpy( &v, p, 4 );
	return v;
}

int32_t surface_load( Road* r, uint32_t format, const unsigned char* body, uint32_t len )
{
	r->surface = NULL;
	if ( format == 1u )
	{
		// The header alone: a track with features that need no map.
		if ( len != 0u )
		{
			return SIM_ERR_BAD_CHUNK;
		}
		return ( r->features & SIM_FEATURE_SURFACE ) != 0u ? SIM_ERR_BAD_FEATURES : 0;
	}
	if ( format != SURFACE_FORMAT || len < SURFACE_SESSION_BYTES + SURFACE_GRID_BYTES )
	{
		return SIM_ERR_BAD_CHUNK;
	}

	// --- Session and counts ---
	uint32_t sample_count = sU32( body + 8 );
	uint32_t feature_count = sU32( body + 12 );
	if ( body[6] != 0u || body[7] != 0u || sample_count != r->count || feature_count > SURFACE_MAX_FEATURES )
	{
		return SIM_ERR_BAD_CHUNK; // a weather timeline is package 9's
	}
	if ( feature_count != 0u && ( r->features & SIM_FEATURE_RELIEF ) == 0u )
	{
		return SIM_ERR_BAD_FEATURES; // bumps and covers need the relief of package 4
	}

	// --- Outer ground ---
	const unsigned char* g = body + SURFACE_SESSION_BYTES;
	uint32_t nx = sU16( g + 8 ), nz = sU16( g + 10 ), cell_cm = sU16( g + 12 );
	float x0 = sF32( g ), z0 = sF32( g + 4 );
	if ( nx == 0u || nz == 0u || nx * nz > SURFACE_MAX_CELLS || cell_cm < 50u || sU16( g + 14 ) != 0u ||
		 !( x0 > -1.0e6f && x0 < 1.0e6f ) || !( z0 > -1.0e6f && z0 < 1.0e6f ) )
	{
		return SIM_ERR_BAD_CHUNK;
	}

	// --- Samples: walk them once, checking every band ---
	uint32_t* offsets = (uint32_t*)malloc( sizeof( uint32_t ) * sample_count );
	if ( offsets == NULL )
	{
		return SIM_ERR_ALLOC;
	}
	uint32_t off = SURFACE_SESSION_BYTES + SURFACE_GRID_BYTES;
	for ( uint32_t i = 0; i < sample_count; ++i )
	{
		if ( len - off < SURFACE_SAMPLE_BYTES )
		{
			free( offsets );
			return SIM_ERR_BAD_CHUNK;
		}
		const unsigned char* s = body + off;
		uint32_t bands = s[0];
		int32_t left = sI16( s + 2 ), limit_l = sI16( s + 4 ), limit_r = sI16( s + 6 );
		// The two level bytes of a sample belong to the relief of package 4.
		if ( bands == 0u || bands > SURFACE_MAX_BANDS || s[1] != 0u ||
			 ( sU16( s + 10 ) != 0u && ( r->features & SIM_FEATURE_RELIEF ) == 0u ) || limit_l <= 0 ||
			 limit_r <= 0 || left < limit_l || len - off - SURFACE_SAMPLE_BYTES < bands * SURFACE_BAND_BYTES )
		{
			free( offsets );
			return SIM_ERR_BAD_CHUNK;
		}
		int32_t edge = left;
		for ( uint32_t k = 0; k < bands; ++k )
		{
			const unsigned char* b = s + SURFACE_SAMPLE_BYTES + k * SURFACE_BAND_BYTES;
			int32_t right = sI16( b );
			if ( right >= edge || b[2] >= SURFACE_MATERIAL_COUNT )
			{
				free( offsets );
				return SIM_ERR_BAD_CHUNK; // bands run from left to right, each at least 1 cm wide
			}
			edge = right;
		}
		if ( edge > -limit_r )
		{
			free( offsets );
			return SIM_ERR_BAD_CHUNK; // the bands must reach both track limits
		}
		offsets[i] = off;
		off += SURFACE_SAMPLE_BYTES + bands * SURFACE_BAND_BYTES;
	}

	// --- Cells and features to the end of the body ---
	uint32_t cell_bytes = ( nx * nz + 3u ) & ~3u;
	if ( len - off != cell_bytes + feature_count * SURFACE_FEATURE_BYTES )
	{
		free( offsets );
		return SIM_ERR_BAD_CHUNK;
	}
	for ( uint32_t i = 0; i < cell_bytes; ++i )
	{
		if ( body[off + i] >= SURFACE_MATERIAL_COUNT || ( i >= nx * nz && body[off + i] != 0u ) )
		{
			free( offsets );
			return SIM_ERR_BAD_CHUNK;
		}
	}

	for ( uint32_t i = 0; i < feature_count; ++i )
	{
		// A single thing of the road: a kind the relief knows, a size, zero in its last byte.
		const unsigned char* f = body + off + cell_bytes + i * SURFACE_FEATURE_BYTES;
		if ( f[0] == 0u || f[0] > SURFACE_FEATURE_KINDS || sU16( f + 10 ) == 0u || f[15] != 0u )
		{
			free( offsets );
			return SIM_ERR_BAD_CHUNK;
		}
	}

	SurfaceMap* m = (SurfaceMap*)malloc( sizeof( SurfaceMap ) );
	unsigned char* copy = (unsigned char*)malloc( len );
	if ( m == NULL || copy == NULL )
	{
		free( m );
		free( copy );
		free( offsets );
		return SIM_ERR_ALLOC;
	}
	memcpy( copy, body, len );
	m->body = copy;
	m->sample_off = offsets;
	m->count = sample_count;
	m->cells = copy + off;
	m->grid_x0 = x0;
	m->grid_z0 = z0;
	m->grid_cell = 0.01f * (float)cell_cm;
	m->grid_inv = 1.0f / m->grid_cell;
	m->grid_nx = nx;
	m->grid_nz = nz;
	m->air_c = 0.1f * (float)sI16( body );
	m->road_c = 0.1f * (float)sI16( body + 2 );
	m->rubber = (float)body[4] / 255.0f;
	m->dust = (float)body[5] / 255.0f;
	m->features = copy + off + cell_bytes;
	m->feature_count = feature_count;
	r->surface = m;
	return 0;
}

void surface_free( Road* r )
{
	if ( r->surface != NULL )
	{
		free( r->surface->body );
		free( r->surface->sample_off );
		free( r->surface );
	}
	r->surface = NULL;
}

// --- What the relief of package 4 reads (surface_relief.c) ---

uint32_t surface_band_at( const Road* r, uint32_t sample, float l, uint32_t* param )
{
	const SurfaceMap* m = r->surface;
	*param = 0u;
	if ( m == NULL || sample >= m->count )
	{
		return SURFACE_MAT_ASPHALT;
	}
	const unsigned char* s = m->body + m->sample_off[sample];
	uint32_t bands = s[0];
	const unsigned char* band = s + SURFACE_SAMPLE_BYTES;
	if ( l >= 0.01f * (float)sI16( s + 2 ) )
	{
		return SURFACE_MATERIAL_COUNT; // beyond the bands
	}
	for ( uint32_t k = 0; k < bands; ++k, band += SURFACE_BAND_BYTES )
	{
		if ( l >= 0.01f * (float)sI16( band ) )
		{
			*param = band[3];
			return band[2];
		}
	}
	return SURFACE_MATERIAL_COUNT;
}

void surface_relief_levels( const Road* r, uint32_t sample, uint32_t* fine, uint32_t* wave )
{
	const SurfaceMap* m = r->surface;
	*fine = *wave = 0u;
	if ( m != NULL && sample < m->count )
	{
		const unsigned char* s = m->body + m->sample_off[sample];
		*fine = s[10];
		*wave = s[11];
	}
}

const unsigned char* surface_features( const Road* r, uint32_t* count )
{
	const SurfaceMap* m = r->surface;
	*count = m != NULL ? m->feature_count : 0u;
	return m != NULL ? m->features : NULL;
}

float surface_material_abrasion( uint32_t material )
{
	return material < SURFACE_MATERIAL_COUNT ? kMaterial[material].abrasion : 1.0f;
}

// One material into the blend.
static void sAdd( SurfaceContact* out, uint32_t material, float w )
{
	const Material* m = &kMaterial[material];
	out->grip += w * m->grip;
	out->wet_factor += w * m->wet;
	out->rolling += w * m->rolling;
	out->roll_v += w * m->roll_v;
	out->digging += w * m->dig;
	out->dig_v += w * m->dig_v;
	out->drive += w * m->drive;
	out->softness += w * m->soft;
	out->heat += w * m->heat;
	out->abrasion += w * m->abrasion;
	out->hard += ( m->flags & MAT_HARD ) != 0u ? w : 0.0f;
	out->firm += ( m->flags & MAT_LOOSE ) == 0u ? w : 0.0f;
	out->line += ( m->flags & MAT_LINE ) != 0u ? w : 0.0f;
	out->paint += ( m->flags & MAT_PAINT ) != 0u ? w : 0.0f;
}

void surface_plain( SurfaceContact* out )
{
	memset( out, 0, sizeof( *out ) );
	sAdd( out, SURFACE_MAT_ASPHALT, 1.0f );
	out->rubber = 1.0f;
	out->mu = 1.0f;
	out->state = 1.0f;
	out->limit = -1.0f;
}

void surface_pit( float speed, float wetness, SurfaceContact* out )
{
	surface_plain( out );
	if ( wetness > 0.0f )
	{
		GripTerms g = grip_terms_none();
		g.material = out->grip;
		g.wet_factor = out->wet_factor;
		g.wetness = wetness;
		g.water = road_wet_film_open( speed, wetness );
		out->water = g.water;
		out->mu = grip_combine( &g );
	}
}

// The outer ground under a point: four cells, weighted by distance.
static void sOuter( const SurfaceMap* m, float x, float z, SurfaceContact* out )
{
	float fx = ( x - m->grid_x0 ) * m->grid_inv - 0.5f;
	float fz = ( z - m->grid_z0 ) * m->grid_inv - 0.5f;
	float max_x = (float)( m->grid_nx - 1u ), max_z = (float)( m->grid_nz - 1u );
	fx = fx < 0.0f ? 0.0f : ( fx > max_x ? max_x : fx );
	fz = fz < 0.0f ? 0.0f : ( fz > max_z ? max_z : fz );
	uint32_t ix = (uint32_t)fx, iz = (uint32_t)fz;
	float tx = fx - (float)ix, tz = fz - (float)iz;
	uint32_t ix1 = ix + 1u < m->grid_nx ? ix + 1u : ix;
	uint32_t iz1 = iz + 1u < m->grid_nz ? iz + 1u : iz;
	const unsigned char* row0 = m->cells + iz * m->grid_nx;
	const unsigned char* row1 = m->cells + iz1 * m->grid_nx;
	sAdd( out, row0[ix], ( 1.0f - tx ) * ( 1.0f - tz ) );
	sAdd( out, row0[ix1], tx * ( 1.0f - tz ) );
	sAdd( out, row1[ix], ( 1.0f - tx ) * tz );
	sAdd( out, row1[ix1], tx * tz );
	out->material = ( tz < 0.5f ? row0 : row1 )[tx < 0.5f ? ix : ix1];
	out->param = 0u;
}

void surface_contact( const Road* r, const RoadQuery* q, int wheel, float speed, float wetness, SurfaceContact* out )
{
	const SurfaceMap* m = r->surface;
	if ( m == NULL )
	{
		surface_plain( out );
		return;
	}
	memset( out, 0, sizeof( *out ) );

	// The sample this point belongs to: the nearer end of the query's piece.
	uint32_t i = q->seg < m->count ? q->seg : 0u;
	uint32_t next = i + 1u == m->count ? 0u : i + 1u;
	const RoadSample* a = &r->samples[i];
	const RoadSample* b = &r->samples[next];
	b3Vec3 ab = b3Sub( b->pos, a->pos );
	float along = b3Dot( b3Sub( q->point, a->pos ), ab );
	float whole = b3Dot( ab, ab );
	if ( r->state != NULL && q->kind == ROAD_KIND_ASPHALT )
	{
		roadstate_under( r, q, i, next, whole > 0.0f ? along / whole : 0.0f, &out->cell );
	}
	if ( along + along > whole )
	{
		i = next;
	}
	out->sample = i;
	const unsigned char* s = m->body + m->sample_off[i];
	uint32_t bands = s[0];
	float left = 0.01f * (float)sI16( s + 2 );
	float l = q->lateral;
	out->limit = ( l >= 0.0f ? l - 0.01f * (float)sI16( s + 4 ) : -l - 0.01f * (float)sI16( s + 6 ) );

	// Bands lie between `left` and the last right edge. A tyre wholly beyond
	// them, or off the corridor, stands on the outer ground.
	const unsigned char* band = s + SURFACE_SAMPLE_BYTES;
	float right_end = 0.01f * (float)sI16( band + ( bands - 1u ) * SURFACE_BAND_BYTES );
	float lo = l - SURFACE_HALF_TREAD, hi = l + SURFACE_HALF_TREAD;
	if ( q->kind != ROAD_KIND_ASPHALT || lo >= left || hi <= right_end )
	{
		sOuter( m, q->point.x, q->point.z, out );
	}
	else
	{
		// Share of the tread on each band; what hangs over the ends of the
		// bands counts as the band at that end.
		float inv = 1.0f / ( hi - lo );
		float edge = hi > left ? hi : left;
		float centre_gap = 1.0e9f;
		for ( uint32_t k = 0; k < bands; ++k, band += SURFACE_BAND_BYTES )
		{
			float right = 0.01f * (float)sI16( band );
			if ( k + 1u == bands && right > lo )
			{
				right = lo;
			}
			float top = edge < hi ? edge : hi;
			float bottom = right > lo ? right : lo;
			if ( top > bottom )
			{
				sAdd( out, band[2], ( top - bottom ) * inv );
				// The band under the middle of the tread names the contact.
				float gap = l > edge ? l - edge : ( l < right ? right - l : 0.0f );
				if ( gap < centre_gap )
				{
					centre_gap = gap;
					out->material = band[2];
					out->param = band[3];
				}
			}
			edge = right;
		}
	}

	// The state of the road on that ground and the water film of the session.
	// Without the grid of roadstate.c: the rubbered groove and the marbles of
	// the driven line, as they always lie.
	float groove = 0.0f, marbles = 0.0f;
	if ( r->state == NULL && out->line > 0.0f && q->kind == ROAD_KIND_ASPHALT )
	{
		road_line_terms( q, &groove, &marbles );
	}
	GripTerms g = grip_terms_none();
	g.material = out->grip;
	g.wet_factor = out->wet_factor;
	if ( out->paint > 0.0f && speed > SURFACE_PAINT_FROM )
	{
		// Only the wet factor moves, so a dry line is untouched.
		float u = ( speed - SURFACE_PAINT_FROM ) * ( 1.0f / ( SURFACE_PAINT_FULL - SURFACE_PAINT_FROM ) );
		g.wet_factor *= 1.0f - SURFACE_PAINT_LOSS * out->paint * ( u > 1.0f ? 1.0f : u );
	}
	g.rubber = 1.0f + 0.015f * groove * out->line;
	g.loose_road = 0.035f * marbles * out->line;
	if ( r->state != NULL )
	{
		// Rubber and dirt count on a surface that can carry them, and what
		// sticks to the tyre on any hard one: in grass and gravel the soil
		// itself sets the grip.
		g.rubber = 1.0f + ( GRIP_RUBBER_MIN + ( GRIP_RUBBER_MAX - GRIP_RUBBER_MIN ) * out->cell.rubber - 1.0f ) * out->line;
		g.loose_road = GRIP_LOOSE_FULL * out->cell.loose * out->line;
		g.fine_road = GRIP_FINE_FULL * out->cell.fine * out->line;
		g.loose_tyre = GRIP_LOOSE_FULL * roadstate_tyre( r, wheel, 0 ) * out->firm;
		g.fine_tyre = GRIP_FINE_FULL * roadstate_tyre( r, wheel, 1 ) * out->firm;
	}
	g.wetness = wetness;
	g.water = out->hard > 0.0f && q->kind == ROAD_KIND_ASPHALT ? out->hard * road_wet_film( q, speed, wetness ) : 0.0f;
	out->rubber = g.rubber;
	out->loose = g.loose_road;
	out->water = g.water;
	out->mu = grip_combine( &g );
	out->state = grip_state( &g );
}

// 0 at crawling speed, 1 from SURFACE_SPEED_FULL on: how far the rules of a
// car at speed hold over those that let a stuck car crawl out of a bed.
static float sAtSpeed( float speed )
{
	float u = ( speed - SURFACE_CRAWL ) * ( 1.0f / ( SURFACE_SPEED_FULL - SURFACE_CRAWL ) );
	return u < 0.0f ? 0.0f : ( u > 1.0f ? 1.0f : u );
}

float surface_drive( const SurfaceContact* s, float speed )
{
	return 1.0f - ( 1.0f - s->drive ) * sAtSpeed( speed );
}

// What is left of a rolling wheel's furrow at this speed.
static float sSkim( float speed )
{
	float u = ( speed - SURFACE_SKIM_FROM ) * ( 1.0f / ( SURFACE_SKIM_FULL - SURFACE_SKIM_FROM ) );
	u = u < 0.0f ? 0.0f : ( u > 1.0f ? 1.0f : u );
	return 1.0f - ( 1.0f - SURFACE_SKIM ) * u;
}

float surface_drag( const SurfaceContact* s, int wheel, float load, float speed, float slip_ratio, float lowered )
{
	(void)wheel;
	// Rolling: by load, above the tyre's own loss, and by speed (long grass).
	float rolling = s->rolling - SURFACE_TYRE_ROLLING;
	float force = ( rolling > 0.0f ? rolling * load : 0.0f ) + s->roll_v * speed;
	// Digging: a rolling wheel ploughs a furrow by the car's weight.
	//
	// Braking: once the tyre holds against the ground (4 % of slip) that
	// force is the furrow's and is not counted beside it, so braking in a bed
	// is the tyre's grip alone. A locked wheel ploughs at half: the other
	// half of its furrow is already in the friction of the sliding tyre.
	//
	// Driving: at speed the driven wheel ploughs like any other, and its
	// thrust is what is left of the shear after the furrow (the material's
	// `drive`, surface_drive). Only at crawling speed is the furrow taken as
	// paid by the tyre's push from 4 % of slip, so that a stuck car gets out
	// on a third of the throttle. A wheel that spins wildly digs itself in
	// by a quarter more, at any speed.
	float dig = ( s->digging + s->dig_v * speed ) * sSkim( speed );
	if ( dig > 0.0f )
	{
		// The floor: how far it reaches into the rut the wheels leave.
		float into = 0.5f + ( SURFACE_RUT_PER_DIG * dig - ( SURFACE_FLOOR_HEIGHT - lowered ) ) * ( 1.0f / SURFACE_FLOOR_FULL );
		into = into < 0.0f ? 0.0f : ( into > 1.0f ? 1.0f : into );
		force += SURFACE_QUARTER_WEIGHT * SURFACE_FLOOR * into;
		float slip = slip_ratio < 0.0f ? -slip_ratio : slip_ratio;
		float held = slip * ( 1.0f / 0.04f );
		float deep = ( slip - 0.5f ) * 2.0f;
		held = held > 1.0f ? 1.0f : held;
		deep = deep < 0.0f ? 0.0f : ( deep > 1.0f ? 1.0f : deep );
		if ( slip_ratio > 0.0f )
		{
			held *= 1.0f - sAtSpeed( speed );
		}
		force += SURFACE_QUARTER_WEIGHT * dig * ( 1.0f - held + ( slip_ratio > 0.0f ? 1.25f : 0.5f ) * deep );
	}
	// As the tyre's own loss: nothing at a standstill.
	return force * ( speed < 0.5f ? speed * 2.0f : 1.0f );
}

uint32_t surface_old_kind( const SurfaceContact* s )
{
	if ( s->material == SURFACE_MAT_KERB )
	{
		return SIM_SURFACE_KERB;
	}
	return ( kMaterial[s->material].flags & MAT_LOOSE ) != 0u ? SIM_SURFACE_GRASS : SIM_SURFACE_ROAD;
}

float surface_session( const Road* r, uint32_t which )
{
	const SurfaceMap* m = r->surface;
	if ( m == NULL )
	{
		return 0.0f;
	}
	return which == 0u ? m->air_c : which == 1u ? m->road_c : which == 2u ? m->rubber : m->dust;
}
