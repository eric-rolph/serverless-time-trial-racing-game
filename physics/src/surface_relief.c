// surface_relief.c — the living road of a version 3 track (SIM_FEATURE_RELIEF).
//
// A scanned road is not a wave. Its unevenness covers every length from half a
// metre to fifty, grows with the length, differs between the two wheel tracks
// where it is short and is the same for both where it is long. It is calm on
// one stretch and restless on the next, and it carries single things a driver
// learns by heart: the edge of a patch, a joint, a settled trench, a hump. This
// file lays all of that once, when the track is loaded, into one table of
// heights over the road. The same track file always gives the same road, to
// the last bit: whole-number hashes, no clock, fixed loops.
//
// Reading it is one bicubic look-up with its exact slopes, cheaper than the
// sines of road.c that it replaces.

#include "gen3.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define RELIEF_STEP 0.25f // along the road (m)
#define RELIEF_LANE 0.5f  // across it (m)
#define RELIEF_LANES 40	  // +-9.75 m about the centreline
#define RELIEF_MID 19.5f
#define RELIEF_OCTAVES 8
#define RELIEF_UNIT 1.0e-6f // heights are kept in micrometres
#define RELIEF_TOP 32000.0f

// Height of the finest octave (m rms before the section's own level); every
// next octave is twice as long and RELIEF_GROW times as high. A road of ISO
// 8608 grows by sqrt(2) per octave; a race track is planed flat over long
// distances and keeps its fine texture, so it grows more slowly. Both numbers
// are set so that the car shakes as it does on laser-scanned circuits.
#define RELIEF_PITCH 0.35f
#define RELIEF_FINE 0.000450f
#define RELIEF_GROW 1.15f

struct Relief
{
	int16_t* h; // rows * RELIEF_LANES
	int32_t rows;
	float per_m;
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

static float sUnit( uint32_t x ) { return (float)( x >> 8 ) * ( 1.0f / 16777216.0f ); }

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

// The sections of a road: laid or repaired at different times. fine scales
// what is shorter than 3 m, wave what is longer.
typedef struct Section
{
	float from, fine, wave;
} Section;
#define RELIEF_MAX_SECTIONS 64

static int32_t sSections( uint32_t seed, float len, Section* out )
{
	int32_t n = 0;
	float s = 0.0f;
	while ( n < RELIEF_MAX_SECTIONS && s < len - 90.0f )
	{
		float a = sUnit( sMix( seed, (uint32_t)n, 11u ) ), b = sUnit( sMix( seed, (uint32_t)n, 12u ) );
		out[n].from = s;
		out[n].fine = 0.55f + 1.75f * a * a;
		out[n].wave = 0.60f + 1.30f * b * b;
		s += 90.0f + 330.0f * sUnit( sMix( seed, (uint32_t)n, 13u ) );
		++n;
	}
	return n;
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
	if ( m == NULL || h == NULL || q == NULL )
	{
		free( m );
		free( h );
		free( q );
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

	// --- Level of every row: section, braking zone ---
	float* fine = (float*)malloc( (size_t)rows * 3u * sizeof( float ) );
	if ( fine == NULL )
	{
		free( m );
		free( h );
		free( q );
		return SIM_ERR_ALLOC;
	}
	float *wave = fine + rows, *bz = wave + rows;
	Section sec[RELIEF_MAX_SECTIONS];
	const int32_t sections = sSections( seed, len, sec );
	for ( int32_t i = 0, k = 0, at = 0; i < rows; ++i )
	{
		float s = (float)i * step;
		while ( k + 1 < sections && s >= sec[k + 1].from )
		{
			++k;
		}
		const Section* a = &sec[k > 0 ? k - 1 : sections - 1];
		float t = sEase( ( s - sec[k].from ) / 1.5f );
		fine[i] = a->fine + ( sec[k].fine - a->fine ) * t;
		wave[i] = a->wave + ( sec[k].wave - a->wave ) * t;
		while ( at + 1 < (int32_t)n && s >= s_cum[at + 1] )
		{
			++at;
		}
		float u = ( s - s_cum[at] ) / ( s_cum[at + 1] - s_cum[at] );
		bz[i] = ( 1.0f - u ) * brake[at] + u * brake[( at + 1 ) % (int32_t)n];
	}

	// --- Unevenness of every length ---
	float pitch = RELIEF_PITCH, amp = RELIEF_FINE;
	for ( uint32_t o = 0; o < RELIEF_OCTAVES; ++o, pitch *= 2.0f, amp *= RELIEF_GROW )
	{
		const int32_t nodes = (int32_t)( len / pitch + 0.5f );
		const int32_t across = (int32_t)( ( RELIEF_LANES - 1 ) * RELIEF_LANE / pitch ) + 5;
		// A spline over random nodes keeps a third of their variance per axis.
		const float gain = amp * 2.05f;
		float node[4][64], w[4];
		int32_t have = -1;
		for ( int32_t i = 0; i < rows; ++i )
		{
			float x = (float)i / (float)rows * (float)nodes;
			int32_t c = (int32_t)x;
			if ( c != have )
			{
				for ( int32_t a = 0; a < 4; ++a )
				{
					uint32_t row = (uint32_t)( ( c + a + nodes - 1 ) % nodes );
					for ( int32_t b = 0; b < across && b < 64; ++b )
					{
						node[a][b] = sBell( sMix( seed + o, row, (uint32_t)b ) );
					}
				}
				have = c;
			}
			sSpline( x - (float)c, w );
			// Braking and pulling away push the surface into short waves.
			float level = pitch < 1.5f ? fine[i] : wave[i];
			if ( pitch > 0.5f && pitch < 3.0f )
			{
				level *= 1.0f + 0.9f * bz[i];
			}
			float* out = h + (size_t)i * RELIEF_LANES;
			for ( int32_t j = 0; j < RELIEF_LANES; ++j )
			{
				float y = (float)j * RELIEF_LANE / pitch, v[4];
				int32_t b = (int32_t)y;
				sSpline( y - (float)b, v );
				float sum = 0.0f;
				for ( int32_t a = 0; a < 4; ++a )
				{
					sum += w[a] * ( v[0] * node[a][b] + v[1] * node[a][b + 1] + v[2] * node[a][b + 2] + v[3] * node[a][b + 3] );
				}
				out[j] += gain * level * sum;
			}
		}
	}

	// --- Single things, one every 25 to 95 m ---
	float at = 30.0f;
	for ( uint32_t e = 0; at < len - 40.0f && e < 256u; ++e )
	{
		float kind = sUnit( sMix( seed, e, 21u ) ), a = sUnit( sMix( seed, e, 22u ) ), b = sUnit( sMix( seed, e, 23u ) ),
			  side = sUnit( sMix( seed, e, 24u ) ), wide = sUnit( sMix( seed, e, 25u ) );
		float from = -20.0f, to = 20.0f, size, height; // full width
		int32_t shape;
		if ( kind < 0.38f ) // a joint across the road, sunk or squeezed up
		{
			shape = 0;
			size = 0.45f + 0.35f * a;
			height = b < 0.65f ? -0.0016f - 0.0026f * a : 0.0012f + 0.0020f * a;
		}
		else if ( kind < 0.66f ) // a patch, a little proud or a little low, one part of the width
		{
			shape = 1;
			size = 4.0f + 22.0f * a;
			height = ( b < 0.6f ? 1.0f : -1.0f ) * ( 0.0014f + 0.0024f * wide );
			from = -8.0f + 9.0f * side;
			to = from + 3.0f + 5.0f * wide;
		}
		else if ( kind < 0.85f ) // a settled trench
		{
			shape = 0;
			size = 2.2f + 3.2f * a;
			height = -0.0030f - 0.0055f * b;
		}
		else // a hump over a root or a pipe
		{
			shape = 0;
			size = 1.6f + 2.4f * a;
			height = 0.0025f + 0.0045f * b;
			if ( side < 0.5f )
			{
				from = -9.0f + 18.0f * wide * 0.5f;
				to = from + 5.0f;
			}
		}
		const float skew = ( sUnit( sMix( seed, e, 26u ) ) - 0.5f ) * 0.35f; // joints are seldom square to the road
		const float half = 0.5f * size, reach = half + 4.0f;
		for ( int32_t i = (int32_t)( ( at - reach ) / step ); i <= (int32_t)( ( at + reach ) / step ); ++i )
		{
			float* out = h + (size_t)( ( i + rows ) % rows ) * RELIEF_LANES;
			for ( int32_t j = 0; j < RELIEF_LANES; ++j )
			{
				float l = ( (float)j - RELIEF_MID ) * RELIEF_LANE;
				float d = b3AbsFloat( (float)i * step - at - skew * l ), g;
				if ( shape == 0 )
				{
					float t = 1.0f - d * d / ( half * half );
					g = t > 0.0f ? t * t : 0.0f;
				}
				else
				{
					g = sEase( ( half - d ) / 0.40f + 0.5f );
				}
				if ( g > 0.0f )
				{
					out[j] += height * g * sEase( ( l - from ) / 0.6f + 0.5f ) * sEase( ( to - l ) / 0.6f + 0.5f );
				}
			}
		}
		at += 25.0f + 70.0f * sUnit( sMix( seed, e, 27u ) );
	}

	for ( int32_t i = 0; i < rows * RELIEF_LANES; ++i )
	{
		float v = b3ClampFloat( h[i] / RELIEF_UNIT, -RELIEF_TOP, RELIEF_TOP );
		q[i] = (int16_t)( v < 0.0f ? v - 0.5f : v + 0.5f );
	}
	free( fine );
	free( h );
	m->h = q;
	m->rows = rows;
	m->per_m = (float)rows / len;
	r->relief = m;
	return 0;
}

void relief_free( Road* r )
{
	if ( r->relief != NULL )
	{
		free( r->relief->h );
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
