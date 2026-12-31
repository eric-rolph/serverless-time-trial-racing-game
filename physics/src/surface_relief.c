// surface_relief.c — the living road of a version 3 track (SIM_FEATURE_RELIEF,
// docs/DRIVING-NEXT.md §7 and package 4, docs/ROAD-SURFACE.md §8).
//
// A scanned road is not a wave. Its unevenness covers every length from half a
// metre to ninety, differs between the two wheel tracks where it is short and
// is the same for both where it is long. It is calm on one stretch and
// restless on the next, and it carries single things a driver learns by heart:
// the edge of a patch, a joint, a settled trench, a drain cover, a bump where
// everybody brakes. This file lays all of that once, when the track is loaded,
// into one table of heights over the road.
//
// The track file decides, not this file: which asphalt lies where (the bands
// of the surface map), how old each stretch is (two level bytes per sample)
// and every single thing (the feature list). The picture and the sound read
// the same file, so what is felt is what is seen. A file that says nothing
// gets a road by its materials alone, with no single things. The same file
// always gives the same road, to the last bit: whole-number hashes, no clock,
// fixed loops.
//
// Reading it is one bicubic look-up with its exact slopes, cheaper than the
// sines of road.c that it replaces.

#include "gen3.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define RELIEF_STEP 0.25f // along the road (m)
#define RELIEF_LANE 0.30f // across it (m)
#define RELIEF_LANES 64	  // +-9.45 m about the centreline
#define RELIEF_MID 31.5f
#define RELIEF_OCTAVES 8
#define RELIEF_UNIT 2.0e-6f // heights are kept in steps of two micrometres: +-64 mm
#define RELIEF_TOP 32000.0f

// Height of each octave (m rms on bedded-in asphalt of middle age). The nodes
// of octave o lie 0.25 * 2^o m apart and each octave holds the waves of about
// 3.3 node spacings: 0.8, 1.7, 3.3, 6.6, 13, 26, 53 and 106 m. A road of ISO
// 8608 grows by sqrt(2) per octave. A race track does not: it is planed flat
// over the lengths a car's body answers to and keeps both its short waves and
// its long settlement. The eight numbers are set so that this car's body
// shakes in five bands of frequency as the same class of car does on
// laser-scanned circuits (only averages of such laps were used) [E]. Around
// 3 m they are four to five times what ISO class A would give: this car's
// soft tyre passes less of that length on to the body than the scanned
// simulator's does, and the numbers answer for it.
#ifndef RELIEF_AMPS
#define RELIEF_AMPS 0.00035f, 0.0006f, 0.0026f, 0.0020f, 0.0017f, 0.0023f, 0.0034f, 0.0030f
#endif
static const float kOctave[RELIEF_OCTAVES] = { RELIEF_AMPS };
#define RELIEF_PITCH 0.30f
// The first three octaves take the `fine` level of a place: texture and
// washboard, up to about 4 m. The next two take its `wave` level: the bumps a
// car's body answers to. The last three are the long settlement of the ground
// under the road, which a new surface only half hides: the root of `wave`.
#define RELIEF_FINE_OCTAVES 3
#define RELIEF_WAVE_OCTAVES 5

// How rough each material lies, against bedded-in asphalt: fine, wave [E].
// New asphalt is laid by a paver with a long ski and is smooth in both. Coarse
// asphalt is old and open. Polished asphalt is worn smooth to the hand but has
// settled. Concrete is smooth between its joints. Paint lies on asphalt and
// fills it. Kerbs have their own shape (relief_kerb). Ground beside the road
// only carries the road's relief out to where road.c fades it.
static void sMaterialLevel( uint32_t material, float* fine, float* wave )
{
	switch ( material )
	{
		case SURFACE_MAT_ASPHALT_NEW:
			*fine = 0.55f;
			*wave = 0.60f;
			break;
		case SURFACE_MAT_ASPHALT_COARSE:
			*fine = 1.55f;
			*wave = 1.20f;
			break;
		case SURFACE_MAT_ASPHALT_POLISHED:
			*fine = 0.75f;
			*wave = 1.30f;
			break;
		case SURFACE_MAT_CONCRETE:
			*fine = 0.85f;
			*wave = 0.80f;
			break;
		case SURFACE_MAT_PAINT:
		case SURFACE_MAT_PAINT_ROAD:
			*fine = 0.80f;
			*wave = 1.00f;
			break;
		case SURFACE_MAT_RUNOFF:
			*fine = 0.70f;
			*wave = 0.90f;
			break;
		case SURFACE_MAT_RUNOFF_ABRASIVE:
			*fine = 1.80f;
			*wave = 0.90f;
			break;
		case SURFACE_MAT_COBBLES:
			*fine = 3.00f;
			*wave = 1.50f;
			break;
		case SURFACE_MAT_KERB:
		case SURFACE_MAT_METAL:
			*fine = 0.30f;
			*wave = 1.00f;
			break;
		default: // asphalt, and whatever lies beyond the road
			*fine = 1.00f;
			*wave = 1.00f;
			break;
	}
}

// Kinds of kerb, as a sample and side has them: none, then the band's byte
// (0 flat painted, 1 ramp with teeth, 2 rumble, 3 sausage behind teeth) + 1.
enum
{
	KERB_NONE,
	KERB_FLAT,
	KERB_TEETH,
	KERB_RUMBLE,
	KERB_SAUSAGE
};

struct Relief
{
	int16_t* h; // rows * RELIEF_LANES
	int32_t rows;
	float per_m;
	uint8_t* kerb; // per sample: kind on the right in the low four bits, on the left in the high
};

static uint32_t sMix( uint32_t a, uint32_t b, uint32_t c )
{
	uint32_t x = a * 0x9e3779b1u ^ ( b + 0x7f4a7c15u ) * 0x85ebca6bu ^ ( c + 0x165667b1u ) * 0xc2b2ae35u;
	x ^= x >> 15;
	x *= 0x2c1b3c6du;
	x ^= x >> 12;
	x *= 0x297a2d39u;
	x ^= x >> 15;
	return x;
}

// Rounder than a uniform number, mean 0, variance 1.
static float sBell( uint32_t x )
{
	return ( (float)( x & 0xffffu ) + (float)( x >> 16 ) - 65535.0f ) * ( 2.4494897f / 65535.0f );
}

static void sSpline( float t, float w[4] )
{
	float u = 1.0f - t;
	w[0] = u * u * u / 6.0f;
	w[1] = ( 3.0f * t * t * t - 6.0f * t * t + 4.0f ) / 6.0f;
	w[2] = ( 3.0f * u * u * u - 6.0f * u * u + 4.0f ) / 6.0f;
	w[3] = t * t * t / 6.0f;
}

static float sEase( float t )
{
	t = b3ClampFloat( t, 0.0f, 1.0f );
	return t * t * ( 3.0f - 2.0f * t );
}

static float sEaseDeriv( float t ) { return t <= 0.0f || t >= 1.0f ? 0.0f : 6.0f * t * ( 1.0f - t ); }

// One octave while the rows are walked: four rows of nodes, each already
// spread over the lanes.
typedef struct Octave
{
	float lane[4][RELIEF_LANES];
	float pitch, gain;
	int32_t nodes, have;
	int32_t base[RELIEF_LANES]; // first of the four nodes across, per lane
	float across[RELIEF_LANES][4];
} Octave;

static void sNodeRow( const Octave* o, uint32_t seed, int32_t row, float* out )
{
	float node[RELIEF_LANES + 8];
	int32_t count = o->base[RELIEF_LANES - 1] + 4;
	uint32_t r = (uint32_t)( ( row % o->nodes + o->nodes ) % o->nodes );
	// Each node less the mean of its two neighbours along the road: the octave
	// then holds waves of about its own length (three to four node spacings)
	// and none of the longer ones, which belong to the octaves above it.
	uint32_t before = r == 0u ? (uint32_t)o->nodes - 1u : r - 1u, after = r + 1u == (uint32_t)o->nodes ? 0u : r + 1u;
	for ( int32_t b = 0; b < count; ++b )
	{
		node[b] = ( sBell( sMix( seed, r, (uint32_t)b ) ) -
					0.5f * ( sBell( sMix( seed, before, (uint32_t)b ) ) + sBell( sMix( seed, after, (uint32_t)b ) ) ) ) *
				  0.81649658f;
	}
	for ( int32_t j = 0; j < RELIEF_LANES; ++j )
	{
		const float* n = node + o->base[j];
		const float* v = o->across[j];
		out[j] = v[0] * n[0] + v[1] * n[1] + v[2] * n[2] + v[3] * n[3];
	}
}

// The single things of the road. 16 bytes each in the file (CONTRACTS §8):
//   u8  kind      1 joint across the road, 2 patch, 3 settled trench, 4 hump,
//                 5 drain cover, 6 slab joint, 7 bump of a braking zone
//   u8  edge      width of the ramp at its borders, cm (0 = 40)
//   i16 height    in 0.01 mm, + = proud of the road
//   u32 at        cm along the centreline from the first sample, its middle
//   i16 lateral   cm left of the centreline, its middle
//   u16 length    cm along the road
//   u16 width     cm across it, 0xffff = the whole road
//   i8  skew      cm it leans forward per metre to the left
//   u8  zero
// Kinds 1, 3, 4, 7 rise and fall like a bell along the road. Kinds 2, 5 and
// 6 are flat on top with a ramp of `edge` at their borders.
static void sFeature( float* h, int32_t rows, float step, float len, const unsigned char* f )
{
	int16_t i16;
	uint16_t u16;
	uint32_t u32;
	memcpy( &i16, f + 2, 2 );
	float height = 1.0e-5f * (float)i16;
	memcpy( &u32, f + 4, 4 );
	float at = 0.01f * (float)u32;
	memcpy( &i16, f + 8, 2 );
	float mid = 0.01f * (float)i16;
	memcpy( &u16, f + 10, 2 );
	float size = 0.01f * (float)u16;
	memcpy( &u16, f + 12, 2 );
	float wide = u16 == 0xffffu ? 40.0f : 0.01f * (float)u16;
	float skew = 0.01f * (float)(int8_t)f[14];
	float edge = f[1] != 0u ? 0.01f * (float)f[1] : 0.40f;
	int bell = f[0] == 1u || f[0] == 3u || f[0] == 4u || f[0] == 7u;
	if ( !( at < len ) || size > 200.0f )
	{
		return;
	}
	const float half = 0.5f * size, from = mid - 0.5f * wide, to = mid + 0.5f * wide;
	const float reach = half + edge + 0.36f * RELIEF_MID * RELIEF_LANE + RELIEF_STEP;
	const float side = edge < 0.30f ? edge : 0.30f; // a narrow thing has narrow sides
	for ( int32_t i = (int32_t)( ( at - reach ) / step ) - 1; i <= (int32_t)( ( at + reach ) / step ) + 1; ++i )
	{
		float* out = h + (size_t)( ( i % rows + rows ) % rows ) * RELIEF_LANES;
		for ( int32_t j = 0; j < RELIEF_LANES; ++j )
		{
			float l = ( (float)j - RELIEF_MID ) * RELIEF_LANE;
			float across = sEase( ( l - from ) / side + 0.5f ) * sEase( ( to - l ) / side + 0.5f );
			if ( across <= 0.0f )
			{
				continue;
			}
			// A short thing has its middle on a row of the table, so that it is
			// as deep in the table as in the file wherever it lies: moved by an
			// eighth of a metre at most.
			float centre = at + skew * ( l - mid );
			if ( size < 1.5f && centre > 0.0f )
			{
				centre = step * (float)(int32_t)( centre / step + 0.5f );
			}
			float d = b3AbsFloat( (float)i * step - centre ), g;
			if ( bell )
			{
				float t = 1.0f - d * d / ( half * half );
				g = t > 0.0f ? t * t : 0.0f;
			}
			else
			{
				g = sEase( ( half - d ) / edge + 0.5f );
			}
			out[j] += height * g * across;
		}
	}
}

int32_t relief_build( Road* r )
{
	const uint32_t n = r->count;
	const float* s_cum = r->kappa + 2 * (size_t)n;
	const float* brake = r->kappa + 3 * (size_t)n + 1;
	const float len = s_cum[n];
	const int32_t rows = (int32_t)( len / RELIEF_STEP + 0.5f );
	struct Relief* m = (struct Relief*)malloc( sizeof( struct Relief ) );
	float* h = (float*)calloc( (size_t)rows * RELIEF_LANES, sizeof( float ) );
	int16_t* q = (int16_t*)malloc( (size_t)rows * RELIEF_LANES * sizeof( int16_t ) );
	// Levels of every sample and lane: fine and wave, and the octaves' state.
	float* level = (float*)malloc( (size_t)n * RELIEF_LANES * 3u * sizeof( float ) );
	Octave* oct = (Octave*)malloc( RELIEF_OCTAVES * sizeof( Octave ) );
	uint8_t* kerb = (uint8_t*)calloc( n, 1 );
	if ( m == NULL || h == NULL || q == NULL || level == NULL || oct == NULL || kerb == NULL || rows < 8 )
	{
		free( m );
		free( h );
		free( q );
		free( level );
		free( oct );
		free( kerb );
		return SIM_ERR_ALLOC;
	}

	uint32_t seed = 2166136261u;
	for ( uint32_t i = 0; i < n; i += 7u )
	{
		uint32_t w[2];
		memcpy( &w[0], &r->samples[i].pos.x, 4 );
		memcpy( &w[1], &r->samples[i].pos.z, 4 );
		seed = sMix( seed, w[0], w[1] );
	}
	const float step = len / (float)rows;

	// --- What the file says about every sample: materials, age, kerbs ---
	int told = 0;
	for ( uint32_t i = 0; i < n && !told; ++i )
	{
		uint32_t a, b;
		surface_relief_levels( r, i, &a, &b );
		told = a != 0u || b != 0u;
	}
	for ( uint32_t i = 0; i < n; ++i )
	{
		uint32_t fine_byte, wave_byte, param;
		surface_relief_levels( r, i, &fine_byte, &wave_byte );
		// A file that says nothing: middle age, and the short waves that
		// braking pushes into a road where the kernel's own guess of the
		// braking zones lies.
		float age_fine = told ? (float)fine_byte * ( 1.0f / 64.0f ) : 1.0f + 0.6f * brake[i];
		float age_wave = told ? (float)wave_byte * ( 1.0f / 64.0f ) : 1.0f;
		float half = 0.5f * r->samples[i].width;
		float* lv = level + (size_t)i * RELIEF_LANES * 3u;
		for ( int32_t j = 0; j < RELIEF_LANES; ++j )
		{
			float l = ( (float)j - RELIEF_MID ) * RELIEF_LANE, fine, wave;
			// Beside the road its own edge goes on: road.c fades it out there.
			float inside = b3ClampFloat( l, -half + 0.40f, half - 0.40f );
			sMaterialLevel( surface_band_at( r, i, inside, &param ), &fine, &wave );
			lv[3 * j] = fine * age_fine;
			lv[3 * j + 1] = wave * age_wave;
			lv[3 * j + 2] = sqrtf( wave * age_wave );
		}
		uint32_t left = surface_band_at( r, i, half + 0.30f, &param );
		uint32_t kind_l = left == SURFACE_MAT_KERB ? ( param & 3u ) + 1u : KERB_NONE;
		uint32_t right = surface_band_at( r, i, -half - 0.30f, &param );
		uint32_t kind_r = right == SURFACE_MAT_KERB ? ( param & 3u ) + 1u : KERB_NONE;
		kerb[i] = (uint8_t)( kind_r | ( kind_l << 4 ) );
	}

	// --- Unevenness of every length ---
	float pitch = RELIEF_PITCH;
	for ( uint32_t o = 0; o < RELIEF_OCTAVES; ++o, pitch *= 2.0f )
	{
		Octave* c = &oct[o];
		c->pitch = pitch;
		c->nodes = (int32_t)( len / pitch + 0.5f );
		c->nodes = c->nodes < 4 ? 4 : c->nodes;
		c->have = -1000000;
		// A spline over random nodes keeps a third of their variance per axis.
		c->gain = kOctave[o] * 2.05f;
		for ( int32_t j = 0; j < RELIEF_LANES; ++j )
		{
			float y = (float)j * RELIEF_LANE / pitch;
			c->base[j] = (int32_t)y;
			sSpline( y - (float)c->base[j], c->across[j] );
		}
	}
	for ( int32_t i = 0, at = 0; i < rows; ++i )
	{
		float s = (float)i * step;
		while ( at + 1 < (int32_t)n && s >= s_cum[at + 1] )
		{
			++at;
		}
		float u = ( s - s_cum[at] ) / ( s_cum[at + 1] - s_cum[at] );
		const float* la = level + (size_t)at * RELIEF_LANES * 3u;
		const float* lb = level + (size_t)( ( at + 1 ) % (int32_t)n ) * RELIEF_LANES * 3u;
		float* out = h + (size_t)i * RELIEF_LANES;
		for ( uint32_t o = 0; o < RELIEF_OCTAVES; ++o )
		{
			Octave* c = &oct[o];
			float x = (float)i / (float)rows * (float)c->nodes, w[4];
			int32_t cell = (int32_t)x;
			if ( cell != c->have )
			{
				if ( cell == c->have + 1 )
				{
					memmove( c->lane[0], c->lane[1], 3u * sizeof( c->lane[0] ) );
					sNodeRow( c, seed + o, cell + 2, c->lane[3] );
				}
				else
				{
					for ( int32_t a = 0; a < 4; ++a )
					{
						sNodeRow( c, seed + o, cell + a - 1, c->lane[a] );
					}
				}
				c->have = cell;
			}
			sSpline( x - (float)cell, w );
			const int which = o < RELIEF_FINE_OCTAVES ? 0 : o < RELIEF_WAVE_OCTAVES ? 1 : 2;
			const float g0 = c->gain * ( 1.0f - u ), g1 = c->gain * u;
			for ( int32_t j = 0; j < RELIEF_LANES; ++j )
			{
				float sum = w[0] * c->lane[0][j] + w[1] * c->lane[1][j] + w[2] * c->lane[2][j] + w[3] * c->lane[3][j];
				out[j] += ( g0 * la[3 * j + which] + g1 * lb[3 * j + which] ) * sum;
			}
		}
	}

	// --- Single things ---
	uint32_t count;
	const unsigned char* things = surface_features( r, &count );
	for ( uint32_t e = 0; e < count; ++e )
	{
		sFeature( h, rows, step, len, things + (size_t)e * SURFACE_FEATURE_BYTES );
	}

	for ( int32_t i = 0; i < rows * RELIEF_LANES; ++i )
	{
		float v = b3ClampFloat( h[i] / RELIEF_UNIT, -RELIEF_TOP, RELIEF_TOP );
		q[i] = (int16_t)( v < 0.0f ? v - 0.5f : v + 0.5f );
	}
	free( level );
	free( oct );
	free( h );
	m->h = q;
	m->rows = rows;
	m->per_m = (float)rows / len;
	m->kerb = kerb;
	r->relief = m;
	return 0;
}

void relief_free( Road* r )
{
	if ( r->relief != NULL )
	{
		free( r->relief->h );
		free( r->relief->kerb );
		free( r->relief );
		r->relief = NULL;
	}
}

static void sCurve( float t, float w[4], float d[4] )
{
	float t2 = t * t;
	w[0] = 0.5f * ( -t + 2.0f * t2 - t2 * t );
	w[1] = 0.5f * ( 2.0f - 5.0f * t2 + 3.0f * t2 * t );
	w[2] = 0.5f * ( t + 4.0f * t2 - 3.0f * t2 * t );
	w[3] = 0.5f * ( t2 * t - t2 );
	d[0] = 0.5f * ( -1.0f + 4.0f * t - 3.0f * t2 );
	d[1] = 0.5f * ( -10.0f * t + 9.0f * t2 );
	d[2] = 0.5f * ( 1.0f + 8.0f * t - 9.0f * t2 );
	d[3] = 0.5f * ( 3.0f * t2 - 2.0f * t );
}

void relief_at( const struct Relief* m, float s, float l, float* out_h, float* out_dh_ds, float* out_dh_dl )
{
	float x = s * m->per_m;
	int32_t i = (int32_t)x;
	float y = b3ClampFloat( l / RELIEF_LANE + RELIEF_MID, 1.0f, (float)RELIEF_LANES - 2.001f );
	int32_t j = (int32_t)y;
	float ws[4], ds[4], wl[4], dl[4];
	sCurve( x - (float)i, ws, ds );
	sCurve( y - (float)j, wl, dl );
	float h = 0.0f, hs = 0.0f, hl = 0.0f;
	for ( int32_t a = 0; a < 4; ++a )
	{
		int32_t row = i + a - 1;
		row = row < 0 ? row + m->rows : row >= m->rows ? row - m->rows : row;
		const int16_t* p = m->h + (size_t)row * RELIEF_LANES + j - 1;
		float v = wl[0] * p[0] + wl[1] * p[1] + wl[2] * p[2] + wl[3] * p[3];
		h += ws[a] * v;
		hs += ds[a] * v;
		hl += ws[a] * ( dl[0] * p[0] + dl[1] * p[1] + dl[2] * p[2] + dl[3] * p[3] );
	}
	*out_h = h * RELIEF_UNIT;
	*out_dh_ds = hs * RELIEF_UNIT * m->per_m;
	*out_dh_dl = hl * ( RELIEF_UNIT / RELIEF_LANE );
}

// ---------------------------------------------------------------------------
// Kerbs (DRIVING-NEXT §7). road.c gives the ground beside the road its
// shape: the falling shoulder, and the ramp with teeth where the road bends
// hard. This adds what tells the four kinds apart in the wheel:
//   flat painted  a slab that lies on the shoulder and falls almost as fast,
//                 its back 3 cm above the ground behind it, and on it the
//                 paint itself: blocks of 1.25 m, 1.5 mm thick
//   teeth         nothing more (20 mm teeth every 0.42 m, 8 mm lip: road.c)
//   rumble        the same slab with ribs 10 mm deep every 0.30 m
//   sausage       a smooth hump 50 mm high and 0.40 m wide along the back
//                 of a kerb with teeth, which end where it begins
// A wheel on each has its own rhythm: a soft tick at speed over 2.5 m, the
// hard saw of the teeth, the fine buzz of the ribs, one heavy blow.
// ---------------------------------------------------------------------------
#define KERB_PAINT_M 0.0015f
#define KERB_PAINT_PERIOD 2.5f
#define KERB_RIB_M 0.010f
#define KERB_RIB_PERIOD 0.30f
// The slab stands 12 mm proud of the road's edge, reached over 12 cm, and
// falls by 13 % where the shoulder falls by 14.7. (A slab level with the road,
// 28 mm proud at its edge and 10 cm above the ground at its back, twisted the
// car when one axle came off it: a front wheel then hung for up to 0.6 s.)
#define KERB_SLAB_M 0.012f
#define KERB_SLAB_RISE 0.12f
#define KERB_SLAB_END 0.30f
#define KERB_SLAB_FALL 0.13f
#define KERB_SAUSAGE_M 0.050f
#define KERB_SAUSAGE_AT 0.86f
#define KERB_SAUSAGE_HALF 0.20f

// The round back of a sausage across the kerb, 0..1, and its slope outwards.
static float sBell2( float over, float* slope )
{
	float d = ( over - KERB_SAUSAGE_AT ) * ( 1.0f / KERB_SAUSAGE_HALF ), t = 1.0f - d * d;
	*slope = t > 0.0f ? -4.0f * d * t * ( 1.0f / KERB_SAUSAGE_HALF ) : 0.0f;
	return t > 0.0f ? t * t : 0.0f;
}

float relief_smooth( const struct Relief* m, uint32_t i1, uint32_t i2, float u, int left, float over, float seg_len,
					 float ds_per_world, float sign_l, float* dw_dl, float* dw_ds )
{
	float a = ( left ? m->kerb[i1] >> 4 : m->kerb[i1] & 15u ) == KERB_SAUSAGE ? 1.0f : 0.0f;
	float b = ( left ? m->kerb[i2] >> 4 : m->kerb[i2] & 15u ) == KERB_SAUSAGE ? 1.0f : 0.0f;
	float slope, bell = sBell2( over, &slope ), share = a + ( b - a ) * sEase( u );
	*dw_dl = share * slope * sign_l;
	*dw_ds = ( b - a ) * sEaseDeriv( u ) / seg_len * ds_per_world * bell;
	return share * bell;
}

void relief_kerb( const struct Relief* m, uint32_t i1, uint32_t i2, float u, int left, float over, float s, float seg_len,
				  float ds_per_world, float sign_l, float* h, float* dh_dl, float* dh_ds )
{
	uint32_t ka = left ? m->kerb[i1] >> 4 : m->kerb[i1] & 15u;
	uint32_t kb = left ? m->kerb[i2] >> 4 : m->kerb[i2] & 15u;
	if ( ( ka | kb ) == KERB_NONE || ( ka == KERB_TEETH && kb == KERB_TEETH ) )
	{
		return;
	}
	// How much of each kind lies here: the two samples' kinds, eased over the piece between them.
	float wb = sEase( u ), wa = 1.0f - wb, dwb = sEaseDeriv( u ) / seg_len * ds_per_world;
	const float base = *h, base_dl = *dh_dl, base_ds = *dh_ds;
	float add = 0.0f, add_dl = 0.0f, add_ds = 0.0f;
	for ( uint32_t kind = KERB_FLAT; kind <= KERB_SAUSAGE; ++kind )
	{
		float w = ( ka == kind ? wa : 0.0f ) + ( kb == kind ? wb : 0.0f );
		float dw = ( kb == kind ? dwb : 0.0f ) - ( ka == kind ? dwb : 0.0f );
		if ( w <= 0.0f || kind == KERB_TEETH )
		{
			continue;
		}
		float p = 0.0f, p_dl = 0.0f, p_ds = 0.0f;
		if ( kind == KERB_SAUSAGE )
		{
			float bell_dl;
			p = KERB_SAUSAGE_M * sBell2( over, &bell_dl );
			p_dl = KERB_SAUSAGE_M * bell_dl * sign_l;
		}
		else
		{
			// A painted strip is a slab laid against the road, as it is drawn
			// (trackside-edge.js, SLAB_ROWS), and goes back to the shoulder
			// over its last 30 cm.
			float up = sEase( over / KERB_SLAB_RISE ), out = sEase( ( ROAD_KERB_WIDTH - over ) / KERB_SLAB_END );
			float d_up = sEaseDeriv( over / KERB_SLAB_RISE ) / KERB_SLAB_RISE;
			float d_out = -sEaseDeriv( ( ROAD_KERB_WIDTH - over ) / KERB_SLAB_END ) / KERB_SLAB_END;
			float deck = -ROAD_CROWN_M - KERB_SLAB_FALL * over + KERB_SLAB_M * up;
			float deck_dl = ( -KERB_SLAB_FALL + KERB_SLAB_M * d_up ) * sign_l;
			// What lies on the slab: ribs or paint, in over the first 12 cm.
			float in = sEase( over / 0.12f ), d_in = sEaseDeriv( over / 0.12f ) / 0.12f;
			float period = kind == KERB_RUMBLE ? KERB_RIB_PERIOD : KERB_PAINT_PERIOD;
			float x = s / period;
			b3CosSin cs = b3ComputeCosSin( 2.0f * B3_PI * ( x - (float)(int32_t)x ) );
			float wave, dwave;
			if ( kind == KERB_RUMBLE )
			{
				// Grooves between flat ribs: the lower half of a sine, squared.
				float g = 0.5f - 0.5f * cs.cosine;
				wave = -KERB_RIB_M * g * g;
				dwave = -KERB_RIB_M * 2.0f * g * 0.5f * cs.sine * ( 2.0f * B3_PI / period );
			}
			else
			{
				// Every second block of paint is laid over the first.
				float g = b3ClampFloat( 0.5f + 4.0f * cs.sine, 0.0f, 1.0f );
				wave = KERB_PAINT_M * g * g * ( 3.0f - 2.0f * g );
				dwave = g > 0.0f && g < 1.0f ? KERB_PAINT_M * 6.0f * g * ( 1.0f - g ) * 4.0f * cs.cosine * ( 2.0f * B3_PI / period ) : 0.0f;
			}
			float top = deck + in * wave, top_dl = deck_dl + d_in * sign_l * wave;
			p = out * ( top - base );
			p_dl = d_out * sign_l * ( top - base ) + out * ( top_dl - base_dl );
			p_ds = out * ( in * dwave * ds_per_world - base_ds );
		}
		add += w * p;
		add_dl += w * p_dl;
		add_ds += w * p_ds + dw * p;
	}
	*h = base + add;
	*dh_dl = base_dl + add_dl;
	*dh_ds = base_ds + add_ds;
}

uint32_t relief_kerb_kind( uint32_t param, float over ) { return param == KERB_SAUSAGE - 1u && over < 0.5f ? KERB_TEETH - 1u : param; }

float relief_texture( const Road* r, uint32_t sample, float l )
{
	if ( r == NULL || r->relief == NULL || sample >= r->count )
	{
		return 0.0f;
	}
	uint32_t fine_byte, wave_byte, param;
	float fine, wave;
	surface_relief_levels( r, sample, &fine_byte, &wave_byte );
	uint32_t material = surface_band_at( r, sample, l, &param );
	if ( material >= SURFACE_MATERIAL_COUNT )
	{
		return 0.0f;
	}
	sMaterialLevel( material, &fine, &wave );
	return fine * ( fine_byte != 0u ? (float)fine_byte * ( 1.0f / 64.0f ) : 1.0f );
}

// ---------------------------------------------------------------------------
// The car on such a road. With the heave element of version 3 the body
// stands on springs stiffer than its tyres (320 and 356 against 200 kN/m per
// wheel). A damper beside a spring of k in series with a tyre of K can take
// at most (r - 1) / (4 sqrt(r)) of critical out of the body's swing, r = 1 +
// K/k: 0.12 here, whatever the damper. Measured on a road as smooth as glass
// it is 0.13 at 40 m/s and falls to a few hundredths above 65, where the
// front of the floor begins to stall (stiffness without damping) and the
// rear comes near its heave stop. That swinging hid the road. The same class
// of car on laser-scanned circuits swings at 4.6 Hz with about 0.28 (the
// middle of 21 recorded laps, from the shape of the body's vertical shake on
// straights). Stiffer tyres (1.5 and 2 times), softer heave springs (0.4 and
// 0.5), heave dampers up to 2.5 times and tyre damping up to 10 times, alone
// and together, were driven and do not reach it.
//
// What the kernel does not have is the air under the floor. Its suction is
// read from the ride height alone, as if the floor stood still. A floor that
// comes down has to push the air out from under it, and against a stream of
// 80 m/s that costs pressure: dp = rho U u, with u = A w / (h P) the speed of
// the air pushed out through the gap h round the edge P. With A = 5 m2,
// P = 10 m, h = 50 mm and U = 80 m/s it makes about 5 kN s/m for the car. So
// it is a damper between floor and road that grows with speed. The form is
// that estimate; the size is FITTED: twice as much, 70 N s/m per m/s on
// each axle, so that the measure above reads as the recordings do. What
// stands in it beside the air is the damping a stiffer tyre and its platform
// would have (DRIVING-NEXT, question 62).
//
// It works along the normal of the road under each axle, against the axle's
// own speed along that normal: driving down a hill, across a bank or over a
// crest is no heave. So it can only take energy. It is nothing at a
// standstill, on kerbs, on the verge and beyond, or with a wheel of the axle
// off the ground.
// ---------------------------------------------------------------------------
#ifndef RELIEF_AIR
#define RELIEF_AIR 70.0f
#endif
#define RELIEF_AIR_EDGE 0.40f  // gone this far beyond the road's edge (m)
#define RELIEF_AIR_LOAD 600.0f // whole from this wheel load on (N)

float relief_air( float v_fwd, float w ) { return v_fwd > 0.0f ? -RELIEF_AIR * v_fwd * w : 0.0f; }

float relief_air_keep( float over, float load )
{
	return ( 1.0f - sEase( over / RELIEF_AIR_EDGE ) ) * sEase( load / RELIEF_AIR_LOAD );
}
