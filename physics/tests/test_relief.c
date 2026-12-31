// test_relief.c — the living road of a version 3 track (surface_relief.c,
// docs/ROAD-SURFACE.md §8, DRIVING-NEXT §7 and package 4).
//
// Builds two rings of road by hand, lays a surface map with level bytes,
// single things and all four kinds of kerb over them, and reads the ground
// through road_query, as the wheels do.

#include "gen3.h"
#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_fail, g_checks;
#define CHECK( cond, msg )                                                                                             \
	do                                                                                                                 \
	{                                                                                                                  \
		++g_checks;                                                                                                    \
		if ( !( cond ) )                                                                                               \
		{                                                                                                              \
			++g_fail;                                                                                                  \
			printf( "FAIL %s (line %d)\n", msg, __LINE__ );                                                         \
		}                                                                                                              \
	} while ( 0 )

#define PI 3.14159265358979323846
#define HALF 6.0f // half the road's width (m)

typedef struct Ring
{
	RoadSample* samples;
	uint32_t n;
	double radius;
	Road road;
	uint8_t* body;
	uint32_t len;
} Ring;

typedef struct Thing
{
	uint8_t kind, edge;
	float height, at, lateral, length, width; // width < 0: the whole road
	float skew;
} Thing;

static void put16( uint8_t* p, int v )
{
	int16_t s = (int16_t)v;
	memcpy( p, &s, 2 );
}
static void put32( uint8_t* p, uint32_t v ) { memcpy( p, &v, 4 ); }
static void putf( uint8_t* p, float v ) { memcpy( p, &v, 4 ); }

// What lies across the ring at sample i, for the tests below.
typedef struct Spec
{
	uint8_t lane_left, lane_mid, lane_right; // materials of three lanes
	int kerb_left, kerb_right;				 // -1 none, else the kind byte
	uint8_t fine, wave;						 // level bytes
} Spec;
typedef Spec ( *SpecFn )( uint32_t i, uint32_t n );

// A ring of `n` samples and radius `radius`, driven anticlockwise seen from
// above (so the centre is on the left), with its map and relief.
static int32_t ring_make( Ring* g, uint32_t n, double radius, uint32_t features, SpecFn spec, const Thing* things, uint32_t count )
{
	memset( g, 0, sizeof( *g ) );
	g->n = n;
	g->radius = radius;
	g->samples = (RoadSample*)calloc( n, sizeof( RoadSample ) );
	for ( uint32_t i = 0; i < n; ++i )
	{
		double a = 2.0 * PI * (double)i / (double)n;
		g->samples[i].pos = ( b3Vec3 ){ (float)( radius * sin( a ) ), 0.0f, (float)( radius * cos( a ) ) };
		g->samples[i].tangent = ( b3Vec3 ){ (float)cos( a ), 0.0f, (float)-sin( a ) };
		g->samples[i].up = ( b3Vec3 ){ 0.0f, 1.0f, 0.0f };
		g->samples[i].width = 2.0f * HALF;
	}
	if ( road_load( &g->road, g->samples, n, 1 ) != 0 )
	{
		return -1;
	}
	g->road.features = features;
	const uint32_t nx = 8, nz = 8;
	uint32_t cap = 16 + 16 + n * ( 12 + 8 * 4 ) + nx * nz + count * 16 + 16;
	uint8_t* p = g->body = (uint8_t*)calloc( 1, cap );
	put16( p, 250 );
	put16( p + 2, 300 );
	p[4] = 128;
	put32( p + 8, n );
	put32( p + 12, count );
	p += 16;
	putf( p, (float)-radius - 100.0f );
	putf( p + 4, (float)-radius - 100.0f );
	put16( p + 8, (int)nx );
	put16( p + 10, (int)nz );
	put16( p + 12, (int)( ( 2.0 * radius + 200.0 ) / 8.0 * 100.0 ) > 30000 ? 30000 : (int)( ( 2.0 * radius + 200.0 ) / 8.0 * 100.0 ) );
	p += 16;
	for ( uint32_t i = 0; i < n; ++i )
	{
		Spec s = spec( i, n );
		uint8_t* head = p;
		int bands = 0;
		put16( p + 2, (int)( ( HALF + 3.0f ) * 100.0f ) );
		put16( p + 4, (int)( ( HALF + 1.1f ) * 100.0f ) );
		put16( p + 6, (int)( ( HALF + 1.1f ) * 100.0f ) );
		put16( p + 8, 250 );
		p[10] = s.fine;
		p[11] = s.wave;
		p += 12;
#define BAND( right, mat, par )                                                                                        \
	put16( p, (int)lroundf( ( right ) * 100.0f ) ), p[2] = ( mat ), p[3] = (uint8_t)( par ), p += 4, ++bands
		if ( s.kerb_left >= 0 )
		{
			BAND( HALF + 1.1f, SURFACE_MAT_GRASS, 0 );
			BAND( HALF, SURFACE_MAT_KERB, s.kerb_left );
		}
		else
		{
			BAND( HALF, SURFACE_MAT_GRASS, 0 );
		}
		BAND( 2.0f, s.lane_left, 0 );
		BAND( -2.0f, s.lane_mid, 0 );
		BAND( -HALF, s.lane_right, 0 );
		if ( s.kerb_right >= 0 )
		{
			BAND( -HALF - 1.1f, SURFACE_MAT_KERB, s.kerb_right );
		}
		BAND( -HALF - 3.0f, SURFACE_MAT_GRASS, 0 );
		head[0] = (uint8_t)bands;
	}
	memset( p, SURFACE_MAT_GRASS, nx * nz );
	p += nx * nz;
	for ( uint32_t k = 0; k < count; ++k, p += 16 )
	{
		const Thing* t = &things[k];
		p[0] = t->kind;
		p[1] = t->edge;
		put16( p + 2, (int)lroundf( t->height * 1.0e5f ) );
		put32( p + 4, (uint32_t)lroundf( t->at * 100.0f ) );
		put16( p + 8, (int)lroundf( t->lateral * 100.0f ) );
		uint16_t len = (uint16_t)lroundf( t->length * 100.0f ), wide = t->width < 0.0f ? 0xffffu : (uint16_t)lroundf( t->width * 100.0f );
		memcpy( p + 10, &len, 2 );
		memcpy( p + 12, &wide, 2 );
		p[14] = (uint8_t)(int8_t)lroundf( t->skew * 100.0f );
	}
	g->len = (uint32_t)( p - g->body );
	int32_t rc = surface_load( &g->road, 2, g->body, g->len );
	if ( rc == 0 && ( features & SIM_FEATURE_RELIEF ) != 0u )
	{
		rc = relief_build( &g->road );
	}
	return rc;
}

static void ring_free( Ring* g )
{
	relief_free( &g->road );
	surface_free( &g->road );
	road_free( &g->road );
	free( g->samples );
	free( g->body );
}

// Height of the ground above the ring's own plane, `s` metres along the
// centreline and `l` metres to its left. `hint` is kept by the caller.
static float ground( const Ring* g, double s, double l, b3Vec3* normal )
{
	double a = s / g->radius, r = g->radius - l;
	b3Vec3 p = { (float)( r * sin( a ) ), 1.0f, (float)( r * cos( a ) ) };
	RoadQuery q;
	uint32_t hint = (uint32_t)( a / ( 2.0 * PI ) * (double)g->n ) % g->n;
	road_query( &g->road, p, hint, &q );
	if ( normal != NULL )
	{
		*normal = q.normal;
	}
	return q.point.y;
}

// The road's own unevenness: the ground less the 25 mm crown.
static float relief( const Ring* g, double s, double l ) { return ground( g, s, l, NULL ) + 0.025f * (float)( l * l ) / ( HALF * HALF ); }

static double rms( const Ring* g, double from, double to, double l, double step )
{
	double sum = 0.0, sq = 0.0;
	int k = 0;
	for ( double s = from; s < to; s += step, ++k )
	{
		double h = relief( g, s, l );
		sum += h;
		sq += h * h;
	}
	return sqrt( sq / k - ( sum / k ) * ( sum / k ) );
}

// --- Layouts ---

// The long ring: quarters of different surface. 0: asphalt, level bytes 64.
// 1: new, plain and coarse asphalt in three lanes. 2: asphalt at level 128.
// 3: asphalt at level 32. Flat kerbs on the left, rumble on the right.
static Spec long_spec( uint32_t i, uint32_t n )
{
	uint32_t quarter = 4u * i / n;
	Spec s = { SURFACE_MAT_ASPHALT, SURFACE_MAT_ASPHALT, SURFACE_MAT_ASPHALT, 0, 2, 64, 64 };
	if ( quarter == 1u )
	{
		s.lane_left = SURFACE_MAT_ASPHALT_NEW;
		s.lane_right = SURFACE_MAT_ASPHALT_COARSE;
	}
	s.fine = s.wave = quarter == 2u ? 128 : quarter == 3u ? 32 : 64;
	return s;
}
static Spec silent_spec( uint32_t i, uint32_t n )
{
	Spec s = long_spec( i, n );
	s.fine = s.wave = 0;
	return s;
}
// The long ring again with kerbs that add nothing of their own (teeth, on a bend too gentle for road.c to raise them).
static Spec bare_spec( uint32_t i, uint32_t n )
{
	Spec s = long_spec( i, n );
	s.kerb_left = s.kerb_right = 1;
	return s;
}
// The tight ring (radius 38 m: beyond the curvature where road.c raises a
// kerb with teeth): teeth on both sides, and a sausage on the inside (left)
// over the second half.
static Spec tight_spec( uint32_t i, uint32_t n )
{
	Spec s = { SURFACE_MAT_ASPHALT, SURFACE_MAT_ASPHALT, SURFACE_MAT_ASPHALT, i >= n / 2u ? 3 : 1, 1, 64, 64 };
	return s;
}

#define LONG_R 800.0
#define LONG_N 2011u
#define QUARTER ( 2.0 * PI * LONG_R / 4.0 )

static const Thing kThings[] = {
	{ 1, 40, -0.0040f, 100.0f, 0.0f, 0.50f, -1.0f, 0.0f },	// a joint across the road
	{ 2, 25, 0.0030f, 200.0f, 2.5f, 12.0f, 3.0f, 0.0f },	// a patch, left of the middle
	{ 3, 40, -0.0080f, 300.0f, 0.0f, 2.4f, -1.0f, 0.0f },	// a settled trench
	{ 4, 40, 0.0150f, 400.0f, 0.0f, 5.0f, -1.0f, 0.0f },	// a swell
	{ 5, 8, -0.0070f, 500.0f, -3.5f, 0.70f, 0.70f, 0.0f },	// a drain cover, right
	{ 6, 10, -0.0030f, 600.0f, 0.0f, 0.30f, -1.0f, 0.0f },	// a slab joint
	{ 7, 40, 0.0090f, 700.0f, -3.0f, 2.5f, 3.5f, 0.0f },	// a bump of a braking zone, right
	{ 1, 40, -0.0040f, 800.0f, 0.0f, 0.50f, -1.0f, 0.30f }, // a joint that leans
};
#define THINGS ( sizeof( kThings ) / sizeof( kThings[0] ) )

static void test_loader( void )
{
	Ring g;
	CHECK( ring_make( &g, LONG_N, LONG_R, SIM_FEATURE_SURFACE, long_spec, NULL, 0 ) == SIM_ERR_BAD_CHUNK,
		   "level bytes without the relief bit are refused" );
	ring_free( &g );
	CHECK( ring_make( &g, LONG_N, LONG_R, SIM_FEATURE_SURFACE, silent_spec, kThings, THINGS ) == SIM_ERR_BAD_FEATURES,
		   "single things without the relief bit are refused" );
	ring_free( &g );
	CHECK( ring_make( &g, LONG_N, LONG_R, SIM_FEATURE_SURFACE, silent_spec, NULL, 0 ) == 0 && g.road.relief == NULL,
		   "a map without either loads, and has no relief" );
	ring_free( &g );
	Thing bad = kThings[0];
	bad.kind = 9;
	CHECK( ring_make( &g, LONG_N, LONG_R, SIM_FEATURE_SURFACE | SIM_FEATURE_RELIEF, long_spec, &bad, 1 ) == SIM_ERR_BAD_CHUNK,
		   "a thing of an unknown kind is refused" );
	ring_free( &g );
	bad = kThings[0];
	bad.length = 0.0f;
	CHECK( ring_make( &g, LONG_N, LONG_R, SIM_FEATURE_SURFACE | SIM_FEATURE_RELIEF, long_spec, &bad, 1 ) == SIM_ERR_BAD_CHUNK,
		   "a thing without a length is refused" );
	ring_free( &g );
}

static void test_road( void )
{
	Ring a, b, plain, silent, bare;
	const uint32_t bits = SIM_FEATURE_SURFACE | SIM_FEATURE_RELIEF;
	CHECK( ring_make( &a, LONG_N, LONG_R, bits, long_spec, kThings, THINGS ) == 0, "a ring with a living road loads" );
	CHECK( ring_make( &b, LONG_N, LONG_R, bits, long_spec, kThings, THINGS ) == 0, "and loads again" );
	CHECK( ring_make( &plain, LONG_N, LONG_R, bits, long_spec, NULL, 0 ) == 0, "the same ring without single things" );
	CHECK( ring_make( &silent, LONG_N, LONG_R, bits, silent_spec, NULL, 0 ) == 0, "a file that says nothing about age still gets a road" );
	CHECK( ring_make( &bare, LONG_N, LONG_R, bits, bare_spec, kThings, THINGS ) == 0, "the same ring with plain kerbs" );

	// The same file, the same road, to the last bit.
	int same = 1;
	for ( double s = 3.0; s < 4.0 * QUARTER; s += 7.31 )
	{
		for ( double l = -5.5; l <= 5.5; l += 1.37 )
		{
			float x = ground( &a, s, l, NULL ), y = ground( &b, s, l, NULL );
			same &= memcmp( &x, &y, 4 ) == 0;
		}
	}
	CHECK( same, "the same file gives the same road, bit for bit" );

	// Heights and steps stay those of a road.
	float top = 0.0f, step = 0.0f, slope_err = 0.0f;
	for ( double s = 900.0; s < 1200.0; s += 0.05 )
	{
		b3Vec3 n;
		float h0 = relief( &plain, s, 1.0 ), h1 = relief( &plain, s + 0.05, 1.0 );
		ground( &plain, s + 0.025, 1.0, &n );
		// The normal's lean along the ring against the slope of the heights.
		double ang = ( s + 0.025 ) / LONG_R;
		float along = -( n.x * (float)cos( ang ) - n.z * (float)sin( ang ) ) / n.y;
		top = fmaxf( top, fabsf( h0 ) );
		step = fmaxf( step, fabsf( h1 - h0 ) );
		slope_err = fmaxf( slope_err, fabsf( along - ( h1 - h0 ) / 0.05f ) );
	}
	CHECK( top > 0.004f && top < 0.030f, "plain asphalt stands 4 to 30 mm off its mean plane at most" );
	CHECK( step < 0.0012f, "no step of more than 1.2 mm in 5 cm on plain asphalt" );
	CHECK( slope_err < 0.004f, "the normal follows the slope of the heights" );

	// Levels: by the bytes of the file, and by the material of the lane.
	double base = rms( &plain, 20.0, QUARTER - 20.0, 0.0, 0.25 );
	double rough = rms( &plain, 2.0 * QUARTER + 20.0, 3.0 * QUARTER - 20.0, 0.0, 0.25 );
	double calm = rms( &plain, 3.0 * QUARTER + 20.0, 4.0 * QUARTER - 20.0, 0.0, 0.25 );
	CHECK( rough > 1.35 * base && rough < 2.2 * base, "a stretch at level 2 is rougher, between root two and twice (the long waves go by the root)" );
	CHECK( calm < 0.75 * base && calm > 0.45 * base, "a stretch at level one half is calmer" );
	// Short waves alone: what is left after a 3 m running mean.
	double fine[3] = { 0.0, 0.0, 0.0 };
	const double lane[3] = { 4.0, 0.0, -4.0 };
	for ( int k = 0; k < 3; ++k )
	{
		int count = 0;
		for ( double s = QUARTER + 30.0; s < 2.0 * QUARTER - 30.0; s += 0.25, ++count )
		{
			double mean = 0.0;
			for ( int j = -6; j <= 6; ++j )
			{
				mean += relief( &plain, s + 0.25 * j, lane[k] );
			}
			double d = relief( &plain, s, lane[k] ) - mean / 13.0;
			fine[k] += d * d;
		}
		fine[k] = sqrt( fine[k] / count );
	}
	CHECK( fine[0] < 0.75 * fine[1] && fine[2] > 1.25 * fine[1], "new asphalt is smoother than bedded-in asphalt, coarse asphalt rougher, lane by lane" );
	CHECK( fabs( rms( &silent, 20.0, QUARTER - 20.0, 0.0, 0.25 ) - base ) < 0.02 * base,
		   "a file that says nothing lies as a file that says middle age" );
	CHECK( relief_texture( &plain.road, LONG_N / 8u, 0.0f ) == 1.0f && relief_texture( &plain.road, 3u * LONG_N / 8u, 4.0f ) == 0.55f &&
			   relief_texture( &plain.road, 3u * LONG_N / 8u, -4.0f ) == 1.55f && relief_texture( &plain.road, 5u * LONG_N / 8u, 0.0f ) == 2.0f,
		   "the texture under a tyre is the material's times the stretch's" );

	// The two wheel tracks: alike where the road's waves are long, different where they are short.
	{
		double ll = 0, rr = 0, lr = 0, sl = 0, sr = 0, slr = 0;
		for ( double s = 30.0; s < QUARTER - 30.0; s += 0.5 )
		{
			double ml = 0, mr = 0, fl = 0, fr = 0;
			for ( int j = -10; j <= 10; ++j ) // 10 m running mean
			{
				ml += relief( &plain, s + 0.5 * j, 0.8 );
				mr += relief( &plain, s + 0.5 * j, -0.8 );
			}
			for ( int j = -2; j <= 2; ++j ) // 2 m running mean
			{
				fl += relief( &plain, s + 0.5 * j, 0.8 );
				fr += relief( &plain, s + 0.5 * j, -0.8 );
			}
			ml /= 21.0, mr /= 21.0;
			double dl = relief( &plain, s, 0.8 ) - fl / 5.0, dr = relief( &plain, s, -0.8 ) - fr / 5.0;
			ll += ml * ml, rr += mr * mr, lr += ml * mr;
			sl += dl * dl, sr += dr * dr, slr += dl * dr;
		}
		double longer = lr / sqrt( ll * rr ), shorter = slr / sqrt( sl * sr );
		printf( "left and right wheel track 1.6 m apart: alike by %.2f over 10 m and more, by %.2f under 2 m\n", longer, shorter );
		CHECK( longer >= 0.80, "the two wheel tracks are alike in waves longer than 10 m" );
		CHECK( shorter <= 0.40, "and different in waves shorter than 2 m" );
	}

	// Single things: where the file says, as high as the file says.
#define THING( s, l ) ( relief( &a, ( s ), ( l ) ) - relief( &plain, ( s ), ( l ) ) )
	float deepest = 0.0f, at = 0.0f;
	for ( float s = 98.0f; s < 102.0f; s += 0.02f )
	{
		float d = THING( s, 1.0 );
		if ( d < deepest )
		{
			deepest = d;
			at = s;
		}
	}
	CHECK( fabsf( at - 100.0f ) < 0.20f && deepest < -0.0030f && deepest > -0.0042f, "a joint lies within 0.2 m of its place and is as deep as written" );
	CHECK( fabsf( THING( 100.0, -5.0 ) - THING( 100.0, 4.0 ) ) < 0.0006f && fabsf( THING( 101.0, 0.0 ) ) < 0.0002f, "it runs across the whole road and is narrow" );
	CHECK( fabsf( THING( 200.0, 2.5 ) - 0.0030f ) < 0.0003f && fabsf( THING( 204.0, 2.5 ) - 0.0030f ) < 0.0003f && fabsf( THING( 200.0, -1.0 ) ) < 0.0002f &&
			   fabsf( THING( 207.5, 2.5 ) ) < 0.0002f && fabsf( THING( 206.0, 2.5 ) - 0.0015f ) < 0.0006f,
		   "a patch is flat on top, has its own width and ends in a ramp" );
	CHECK( fabsf( THING( 300.0, 0.0 ) + 0.0080f ) < 0.0008f && fabsf( THING( 301.2, 0.0 ) ) < 0.0003f, "a trench is deepest in its middle and gone at its end" );
	CHECK( fabsf( THING( 400.0, 2.0 ) - 0.0150f ) < 0.0010f && THING( 401.5, 2.0 ) > 0.004f && THING( 401.5, 2.0 ) < 0.012f, "a swell of 15 mm over 5 m" );
	CHECK( THING( 500.0, -3.5 ) < -0.0045f && fabsf( THING( 500.0, -2.6 ) ) < 0.0005f && fabsf( THING( 500.0, -4.4 ) ) < 0.0005f && fabsf( THING( 500.8, -3.5 ) ) < 0.0005f,
		   "a drain cover is under one wheel track alone, less than a metre long" );
	CHECK( THING( 600.0, 0.0 ) < -0.0020f && fabsf( THING( 600.6, 0.0 ) ) < 0.0003f, "a slab joint" );
	CHECK( THING( 700.0, -3.0 ) > 0.0075f && fabsf( THING( 700.0, 1.0 ) ) < 0.0003f, "a braking bump lies on its side of the road" );
	{
		float left = 0.0f, right = 0.0f, at_left = 0.0f, at_right = 0.0f;
		for ( float s = 797.0f; s < 803.0f; s += 0.02f )
		{
			if ( THING( s, 3.0 ) < left )
			{
				left = THING( s, 3.0 ), at_left = s;
			}
			if ( THING( s, -3.0 ) < right )
			{
				right = THING( s, -3.0 ), at_right = s;
			}
		}
		CHECK( fabsf( at_left - 800.9f ) < 0.20f && fabsf( at_right - 799.1f ) < 0.20f && left < -0.0019f && right < -0.0019f,
			   "a joint that leans lies further on at the left, within 0.2 m; where it steps from one row of the table to the next it is half as deep and twice as long" );
	}
	float away = 0.0f;
	for ( double s = 900.0; s < 1200.0; s += 1.7 )
	{
		away = fmaxf( away, fabsf( THING( s, 0.5 ) ) );
	}
	CHECK( away == 0.0f, "a single thing changes nothing away from itself" );

	// Kerbs of the long ring: its bend is too gentle for teeth, so the strips lie on the shoulder as drawn.
	{
		// Left: flat painted. Right: rumble. Both are slabs laid against the road, as the game draws them.
		float lo_l = 1.0f, hi_l = -1.0f, lo_r = 1.0f, hi_r = -1.0f, rib = 0.0f;
		double first_rib = -1.0, last_rib = -1.0;
		int ribs = 0;
		for ( double s = 1000.0; s < 1006.0; s += 0.01 )
		{
			float left = ground( &a, s, HALF + 0.55, NULL );
			float right = ground( &a, s, -HALF - 0.55, NULL );
			lo_l = fminf( lo_l, left ), hi_l = fmaxf( hi_l, left );
			lo_r = fminf( lo_r, right ), hi_r = fmaxf( hi_r, right );
			float depth = right - ( -0.025f - 0.137f * 0.55f + 0.008f );
			if ( depth < -0.009f && rib > -0.009f )
			{
				first_rib = first_rib < 0.0 ? s : first_rib;
				last_rib = s;
				++ribs;
			}
			rib = depth;
		}
		CHECK( fabsf( lo_l - ( -0.025f - 0.0754f + 0.008f ) ) < 0.0012f && hi_l - lo_l > 0.0012f && hi_l - lo_l < 0.0022f,
			   "a flat painted kerb is a slab that lies on the shoulder, and on it 1.5 mm of paint in blocks" );
		float back = ground( &a, 1000.0, HALF + 0.80, NULL ) - ground( &bare, 1000.0, HALF + 0.80, NULL );
		CHECK( back > 0.005f && back < 0.035f, "its back stands 2 cm above the ground, not 10: no axle drops off it" );
		CHECK( hi_r - lo_r > 0.0092f && hi_r - lo_r < 0.0108f && ribs >= 19 && ribs <= 21 && fabs( ( last_rib - first_rib ) / ( ribs - 1 ) - 0.30 ) < 0.01,
			   "a rumble strip has ribs 10 mm deep every 0.30 m" );
		CHECK( ground( &a, 1000.0, HALF - 0.5, NULL ) == ground( &bare, 1000.0, HALF - 0.5, NULL ), "a kerb changes nothing on the road" );
		float step = 0.0f;
		for ( double over = -0.2; over < 1.3; over += 0.01 )
		{
			step = fmaxf( step, fabsf( ground( &a, 1002.0, HALF + over + 0.01, NULL ) - ground( &a, 1002.0, HALF + over, NULL ) ) );
		}
		CHECK( step < 0.012f, "onto the slab and off it without a wall: 12 mm per centimetre at most" );
	}
	ring_free( &a );
	ring_free( &b );
	ring_free( &plain );
	ring_free( &silent );
	ring_free( &bare );
}

static void test_kerbs( void )
{
	Ring with, without;
	const double r = 38.0;
	const uint32_t n = 96u;
	CHECK( ring_make( &with, n, r, SIM_FEATURE_SURFACE | SIM_FEATURE_RELIEF, tight_spec, NULL, 0 ) == 0, "a tight ring with kerbs loads" );
	CHECK( ring_make( &without, n, r, SIM_FEATURE_SURFACE, silent_spec, NULL, 0 ) == 0, "and without the relief bit" );
	// Teeth: exactly the kerb the kernel raised before.
	float teeth = 0.0f, saw = 0.0f, hump = 0.0f, beside = 0.0f, climb = 0.0f;
	double quarter = 2.0 * PI * r / 4.0;
	for ( double s = 0.3 * quarter; s < 0.9 * quarter; s += 0.03 )
	{
		for ( double over = 0.1; over < 1.05; over += 0.19 )
		{
			// The inside of this ring is its left; the kerb there is narrower along the road than the centreline.
			teeth = fmaxf( teeth, fabsf( ground( &with, s, HALF + over, NULL ) - ground( &without, s, HALF + over, NULL ) ) );
		}
		saw = fmaxf( saw, ground( &with, s, HALF + 0.5, NULL ) );
	}
	CHECK( teeth < 0.0015f, "a kerb with teeth is the kerb road.c raised before (but for the road's own relief running out under it)" );
	CHECK( saw > 0.015f && saw < 0.035f, "its teeth stand 15 to 35 mm above the road's plane" );
	for ( double s = 2.4 * quarter; s < 3.4 * quarter; s += 0.05 )
	{
		float h = ground( &with, s, HALF + 0.86, NULL ) - ground( &without, s, HALF + 0.86, NULL );
		hump = fmaxf( hump, h );
		beside = fmaxf( beside, fabsf( ground( &with, s, HALF + 0.50, NULL ) - ground( &without, s, HALF + 0.50, NULL ) ) );
		b3Vec3 nrm;
		ground( &with, s, HALF + 0.72, &nrm );
		climb = fmaxf( climb, sqrtf( nrm.x * nrm.x + nrm.z * nrm.z ) / nrm.y );
	}
	CHECK( hump > 0.056f && hump < 0.0625f, "a sausage stands 50 mm above the middle of the teeth, 60 above their valleys" );
	{
		// Along its crest it is round: the teeth of the kerb end under it.
		float lo = 1.0f, hi = -1.0f, lo_teeth = 1.0f, hi_teeth = -1.0f;
		for ( double s = 2.6 * quarter; s < 3.2 * quarter; s += 0.02 )
		{
			float c = ground( &with, s, HALF + 0.86, NULL ), t = ground( &without, s, HALF + 0.86, NULL );
			lo = fminf( lo, c ), hi = fmaxf( hi, c ), lo_teeth = fminf( lo_teeth, t ), hi_teeth = fmaxf( hi_teeth, t );
		}
		CHECK( hi - lo < 0.002f && hi_teeth - lo_teeth > 0.015f, "its crest is smooth, where the teeth would rise and fall by 2 cm" );
		CHECK( relief_kerb_kind( 3u, 0.30f ) == 1u && relief_kerb_kind( 3u, 0.70f ) == 3u && relief_kerb_kind( 2u, 0.30f ) == 2u,
			   "a tyre on the inner half metre of such a kerb stands on teeth, not on the sausage" );
	}
	CHECK( beside < 0.0030f, "and leaves the teeth in front of it as they are" );
	CHECK( climb > 0.25f && climb < 0.60f, "its flank climbs by a quarter to six tenths" );
	// It begins and ends over one sample: no wall across the wheel's path.
	float wall = 0.0f;
	for ( double s = 1.9 * quarter; s < 2.2 * quarter; s += 0.02 )
	{
		wall = fmaxf( wall, fabsf( ground( &with, s + 0.02, HALF + 0.86, NULL ) - ground( &with, s, HALF + 0.86, NULL ) ) );
	}
	CHECK( wall < 0.004f, "a sausage rises over a sample's length, not as a wall" );
	ring_free( &with );
	ring_free( &without );
}

int main( void )
{
	test_loader();
	test_road();
	test_kerbs();
	printf( g_fail ? "test_relief: %d of %d checks FAILED\n" : "test_relief: all %d%.0d checks passed\n", g_fail ? g_fail : g_checks, g_fail ? g_checks : 0 );
	return g_fail ? 1 : 0;
}
