// test_roadstate.c — the road that changes (docs/DRIVING-NEXT.md §9 and §14,
// package 6): rubber, loose and fine on a grid over the road, what a tyre
// carries of them, and the grip that leaves.
//
// Sections 1 to 6 hold the module directly on a road of 14 m with grass beside
// it; section 7 drives the kernel through its public calls.
#include "gen3.h"
#include "make_test_track.h"
#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_fail, g_checks;
#define CHECK( cond, ... )                                                                                             \
	do                                                                                                                 \
	{                                                                                                                  \
		g_checks++;                                                                                                    \
		if ( !( cond ) )                                                                                               \
		{                                                                                                              \
			g_fail++;                                                                                                  \
			printf( "FAIL " __VA_ARGS__ );                                                                             \
			printf( "\n" );                                                                                            \
		}                                                                                                              \
	} while ( 0 )

#define SAMPLES 1984u // about 2.5 m apart
#define HALF 7.0f
#define MAP ( SIM_FEATURE_SURFACE | SIM_FEATURE_CONTROLS | SIM_FEATURE_CAR2 | SIM_FEATURE_TYRE2 )
#define STATE ( MAP | SIM_FEATURE_ROADSTATE )

static void put16( uint8_t* p, int v )
{
	int16_t s = (int16_t)v;
	memcpy( p, &s, 2 );
}

static void put32( uint8_t* p, uint32_t v )
{
	memcpy( p, &v, 4 );
}

// The body of an SRF1 chunk: 7 m of asphalt each side, then `beside`.
static uint8_t* body_of( uint32_t features, int rubber, int dust, uint8_t beside, uint32_t* len )
{
	const uint32_t nx = 360, nz = 90;
	uint8_t* b = (uint8_t*)calloc( 1, 8 + 32 + (size_t)SAMPLES * 24 + nx * nz );
	uint8_t* p = b;
	put16( p, 2 );
	put16( p + 2, 1 );
	put32( p + 4, features );
	put16( p + 8, 250 );
	put16( p + 10, 300 );
	p[12] = (uint8_t)rubber;
	p[13] = (uint8_t)dust;
	put32( p + 16, SAMPLES );
	float x0 = -1440.0f, z0 = -360.0f;
	memcpy( p + 24, &x0, 4 );
	memcpy( p + 28, &z0, 4 );
	put16( p + 32, (int)nx );
	put16( p + 34, (int)nz );
	put16( p + 36, 800 );
	p += 40;
	for ( uint32_t i = 0; i < SAMPLES; ++i, p += 24 )
	{
		p[0] = 3;
		put16( p + 2, 1500 );
		put16( p + 4, 700 );
		put16( p + 6, 700 );
		put16( p + 12, 700 );
		p[14] = beside;
		put16( p + 16, -700 );
		p[18] = SURFACE_MAT_ASPHALT;
		put16( p + 20, -1500 );
		p[22] = beside;
	}
	memset( p, beside, nx * nz );
	*len = (uint32_t)( p - b ) + nx * nz;
	return b;
}

static int32_t load( uint32_t features, int rubber, int dust, uint8_t beside )
{
	size_t n = 0;
	uint32_t body_len = 0;
	uint8_t* v1 = make_test_track_ex( &n, 1200.0f, 200.0f, SAMPLES, 2.0f * HALF, 60.0f );
	uint8_t* body = body_of( features, rubber, dust, beside, &body_len );
	uint8_t* b = (uint8_t*)malloc( n + 12 + body_len );
	memcpy( b, v1, n );
	b[4] = 3;
	put32( b + n, 0 );
	put32( b + n + 4, 0x31465253u );
	put32( b + n + 8, body_len );
	memcpy( b + n + 12, body, body_len );
	int32_t rc = sim_load_track( (sim_ptr_t)b, (uint32_t)( n + 12 + body_len ) );
	free( v1 );
	free( body );
	free( b );
	return rc;
}

// The module alone, on a straight road along +z.
static RoadSample g_samples[SAMPLES];
static uint8_t* g_body;
static Road g_road;

static Road* road( int rubber, int dust, uint8_t beside )
{
	uint32_t len = 0;
	if ( g_body != NULL )
	{
		roadstate_free( &g_road );
		surface_free( &g_road );
		road_free( &g_road );
		free( g_body );
	}
	memset( &g_road, 0, sizeof g_road );
	for ( uint32_t i = 0; i < SAMPLES; ++i )
	{
		g_samples[i].pos = ( b3Vec3 ){ 0.0f, 0.0f, 2.5f * (float)i };
		g_samples[i].up = ( b3Vec3 ){ 0.0f, 1.0f, 0.0f };
		g_samples[i].tangent = ( b3Vec3 ){ 0.0f, 0.0f, 1.0f };
		g_samples[i].width = 2.0f * HALF;
	}
	g_body = body_of( STATE, rubber, dust, beside, &len );
	road_load( &g_road, g_samples, SAMPLES, 1 );
	memset( g_road.line, 0, SAMPLES * sizeof( float ) ); // the line in the middle
	memset( g_road.kappa, 0, SAMPLES * sizeof( float ) );
	g_road.features = STATE;
	if ( surface_load( &g_road, 2u, g_body + 8, len - 8u ) != 0 || roadstate_load( &g_road ) != 0 )
	{
		printf( "FAIL the test road does not load\n" );
		exit( 1 );
	}
	return &g_road;
}

static SurfaceContact at( const Road* r, float s, float l, int wheel, RoadQuery* q )
{
	SurfaceContact c;
	// "Left" of a road along +z is +x (up cross tangent).
	road_query( r, ( b3Vec3 ){ l, 0.0f, s }, (uint32_t)( s / 2.5f ), q );
	surface_contact( r, q, wheel, 40.0f, 0.0f, &c );
	return c;
}

// One tyre rolls from s0 to s1 at 40 m/s, sliding `watts`. Returns its last contact.
static SurfaceContact roll( const Road* r, float s0, float s1, float l, int wheel, float watts, float tread_c )
{
	SurfaceContact c = { 0 };
	for ( float s = s0; s < s1; s += 0.1f )
	{
		RoadQuery q;
		c = at( r, s, l, wheel, &q );
		roadstate_pass( r, &q, &c, wheel, 40.0f, watts, tread_c );
	}
	return c;
}

static const RoadCell* cell( const Road* r, float s, float l )
{
	uint32_t rows;
	const RoadCell* c = roadstate_cells( r, &rows );
	return c + (size_t)( s / 2.5f + 0.5f ) * ROADSTATE_COLUMNS + (size_t)( ( l + HALF + 3.0f ) * 2.0f );
}

static void start( void )
{
	printf( "1. the road a reset lays\n" );
	RoadQuery q;
	float line[3], beside[3];
	for ( int k = 0; k < 3; ++k )
	{
		Road* r = road( k == 0 ? 0 : k == 1 ? 148 : 255, 0, SURFACE_MAT_GRASS );
		line[k] = at( r, 1000.0f, 0.3f, 0, &q ).mu;
		beside[k] = at( r, 1000.0f, 4.5f, 0, &q ).mu;
	}
	printf( "   grip on the line and beside it: green %.4f %.4f, level 0.58 %.4f %.4f, full %.4f %.4f\n", line[0], beside[0],
			line[1], beside[1], line[2], beside[2] );
	CHECK( fabsf( line[0] - 0.973f ) < 1e-4f && fabsf( beside[0] - 0.973f ) < 1e-4f, "a green road is -2.7 %% everywhere" );
	CHECK( fabsf( line[2] - 1.045f ) < 1e-3f, "a fully rubbered line is +4.5 %%: %.4f", line[2] );
	CHECK( fabsf( line[1] - 1.015f ) < 0.003f, "the line of a new circuit grips as today's groove: %.4f", line[1] );
	CHECK( fabsf( beside[1] / line[1] - 0.965f / 1.015f ) < 0.006f, "and the step to the marbles is today's: %.4f", beside[1] / line[1] );
	// Across the road the grip moves without a jump: 5 mm at a time.
	Road* r = road( 148, 77, SURFACE_MAT_GRASS );
	float worst = 0.0f, before = at( r, 1000.0f, -6.6f, 0, &q ).mu;
	for ( float l = -6.6f; l < 6.6f; l += 0.005f )
	{
		float now = at( r, 1000.0f, l, 0, &q ).mu;
		worst = fmaxf( worst, fabsf( now - before ) );
		before = now;
	}
	CHECK( worst < 0.0006f, "no step across the road: %.5f in 5 mm", worst );
	CHECK( at( r, 1000.0f, 0.0f, 0, &q ).cell.fine < 0.2f * at( r, 1000.0f, 5.5f, 0, &q ).cell.fine, "dust lies off the line" );
}

static void once( void )
{
	printf( "2. each loss counted once, by the larger of the two\n" );
	RoadQuery q;
	Road* r = road( 255, 0, SURFACE_MAT_GRAVEL );
	float clean = at( r, 1000.0f, 0.0f, 0, &q ).mu;
	float marbles = at( r, 1000.0f, 4.5f, 0, &q ).mu;
	roll( r, 500.0f, 560.0f, 9.0f, 0, 0.0f, 80.0f ); // 60 m of gravel: stones and dirt on tyre 0
	float dirty = at( r, 1000.0f, 0.0f, 0, &q ).mu, both = at( r, 1000.0f, 4.5f, 0, &q ).mu;
	printf( "   clean %.4f, marbles %.4f, dirty tyre %.4f, both %.4f (rubber beside the line %.4f)\n", clean, marbles, dirty, both, 0.9982f );
	CHECK( fabsf( dirty / clean - 0.94f ) < 0.001f, "a tyre out of gravel loses 6 %%: %.4f", dirty / clean );
	CHECK( fabsf( marbles / 0.9982f - 0.965f ) < 0.001f, "full marbles cost 3.5 %%" );
	CHECK( fabsf( both / 0.9982f - 0.94f ) < 0.001f, "both together cost the larger one alone: %.4f", both );
	CHECK( at( r, 1000.0f, 0.0f, 1, &q ).mu == clean, "the clean tyre beside it loses nothing" );
	float wet_clean, wet_dirty;
	SurfaceContact c;
	road_query( r, ( b3Vec3 ){ 0.0f, 0.0f, 1000.0f }, 400u, &q );
	surface_contact( r, &q, 0, 40.0f, 1.0f, &c );
	wet_dirty = c.mu;
	surface_contact( r, &q, 1, 40.0f, 1.0f, &c );
	wet_clean = c.mu;
	CHECK( wet_dirty == wet_clean, "on a soaked road the dirt term is gone" );
}

// Metres until the grip is back within half a per cent, and wholly.
static void distances( Road* r, float from, float* near_full, float* full )
{
	RoadQuery q;
	*near_full = *full = -1.0f;
	for ( float s = from; s < from + 900.0f; s += 1.0f )
	{
		SurfaceContact c = roll( r, s, s + 1.0f, 0.0f, 0, 2000.0f, 90.0f );
		float keep = at( r, 4500.0f, 0.0f, 0, &q ).mu / at( r, 4500.0f, 0.0f, 1, &q ).mu;
		(void)c;
		if ( *near_full < 0.0f && keep > 0.995f )
		{
			*near_full = s - from;
		}
		if ( *full < 0.0f && keep > 0.9995f )
		{
			*full = s - from;
		}
	}
}

static void pickup( void )
{
	printf( "3. a tyre picks up and cleans itself\n" );
	const char* name[4] = { "grass", "gravel", "sand", "dirt" };
	uint8_t material[4] = { SURFACE_MAT_GRASS, SURFACE_MAT_GRAVEL, SURFACE_MAT_SAND, SURFACE_MAT_DIRT };
	for ( int k = 0; k < 4; ++k )
	{
		RoadQuery q;
		Road* r = road( 148, 0, material[k] );
		roll( r, 500.0f, 700.0f, 9.0f, 0, 0.0f, 80.0f );
		float lost = 1.0f - at( r, 4500.0f, 0.0f, 0, &q ).mu / at( r, 4500.0f, 0.0f, 1, &q ).mu, a, b;
		distances( r, 700.0f, &a, &b );
		printf( "   200 m on %s: %.1f %% lost, within 0.5 %% after %.0f m, full after %.0f m\n", name[k], 100.0f * lost, a, b );
		CHECK( lost > 0.045f && lost < 0.10f, "%s: %.3f lost", name[k], lost );
		CHECK( b >= 300.0f && b <= 500.0f, "%s: full grip within 300 to 500 m: %.0f", name[k], b );
	}
	RoadQuery q;
	Road* r = road( 148, 0, SURFACE_MAT_GRASS );
	roll( r, 500.0f, 700.0f, 4.5f, 0, 2000.0f, 90.0f );
	float lost = 1.0f - at( r, 4500.0f, 0.0f, 0, &q ).mu / at( r, 4500.0f, 0.0f, 1, &q ).mu, a, b;
	distances( r, 700.0f, &a, &b );
	printf( "   200 m on the marbles: %.1f %% lost, full after %.0f m\n", 100.0f * lost, b );
	CHECK( lost > 0.015f && lost < 0.025f, "marbles on the tyre: %.3f", lost );
	CHECK( b >= 300.0f && b <= 500.0f, "and full grip within 300 to 500 m: %.0f", b );
	r = road( 148, 0, SURFACE_MAT_GRASS );
	roll( r, 500.0f, 505.0f, 4.5f, 0, 2000.0f, 90.0f );
	lost = 1.0f - at( r, 4500.0f, 0.0f, 0, &q ).mu / at( r, 4500.0f, 0.0f, 1, &q ).mu;
	CHECK( lost < 0.003f, "5 m across the marbles leave next to nothing: %.4f", lost );
}

static void own_dirt( void )
{
	printf( "4. dirt carried on to the road waits there\n" );
	Road* r = road( 148, 0, SURFACE_MAT_GRASS );
	roll( r, 500.0f, 560.0f, 9.0f, 0, 0.0f, 80.0f );
	roll( r, 560.0f, 1000.0f, 0.3f, 0, 2000.0f, 90.0f );
	float near_edge = cell( r, 565.0f, 0.3f )->fine, later = cell( r, 660.0f, 0.3f )->fine, far = cell( r, 980.0f, 0.3f )->fine;
	printf( "   dust in the track: %.3f at once, %.3f after 100 m, %.3f after 420 m\n", near_edge, later, far );
	CHECK( near_edge > 0.10f && later < 0.55f * near_edge && far < 0.01f, "it thins out over about 100 m" );
	for ( int pass = 0; pass < 10; ++pass )
	{
		roll( r, 550.0f, 600.0f, 0.3f, 1, 2000.0f, 90.0f );
	}
	float swept = cell( r, 565.0f, 0.3f )->fine;
	CHECK( swept < 0.65f * near_edge && swept > 0.2f * near_edge, "ten tyres sweep part of it away: %.3f", swept );
	for ( uint32_t t = 0; t < 600u * 400u; ++t )
	{
		roadstate_step( r, t );
	}
	float settled = cell( r, 565.0f, 0.3f )->fine;
	CHECK( fabsf( settled / swept - 0.368f ) < 0.02f, "and it goes back to the session's level in ten minutes: %.3f", settled / swept );
}

static void rubbered( void )
{
	printf( "5. rubber and marbles from driving\n" );
	RoadQuery q;
	Road* r = road( 148, 0, SURFACE_MAT_GRASS );
	float before = cell( r, 1000.0f, 0.3f )->rubber, away = cell( r, 1000.0f, 5.7f )->loose;
	roll( r, 990.0f, 1010.0f, 0.3f, 0, 20000.0f, 40.0f );
	CHECK( cell( r, 1000.0f, 0.3f )->rubber == before, "a cold tyre lays no rubber" );
	// Cars of a race, both tyres of a side at 250 J/m together: a bend at 2 g.
	for ( int pass = 1; pass <= 200; ++pass )
	{
		float wander = 0.25f * (float)( pass % 7 - 3 );
		CHECK( roadstate_rival( r, 390u, 20u, wander, wander, 250.0f ) == 1, "taken" );
		if ( pass == 1 )
		{
			printf( "   one car through a corner: +%.5f\n", cell( r, 1000.0f, 0.8f )->rubber - before );
		}
	}
	float line = cell( r, 1000.0f, 0.8f )->rubber, middle = cell( r, 1000.0f, 3.3f )->loose;
	printf( "   200 cars: line %.3f -> %.3f (%+.2f %% grip), marbles beside it %.3f, at 5.7 m %.3f -> %.3f\n", before, line,
			9.0f * ( line - before ), middle, away, cell( r, 1000.0f, 5.7f )->loose );
	CHECK( line > before + 0.05f && line < before + 0.20f, "a race lays rubber on its line" );
	CHECK( cell( r, 1000.0f, 0.3f )->loose < 0.05f, "the line stays clean" );
	CHECK( middle > 0.35f, "and marbles gather beside it: %.3f", middle );
	CHECK( at( r, 1000.0f, 0.3f, 0, &q ).mu > 1.005f * at( r, 2000.0f, 0.3f, 0, &q ).mu, "which a driver has under him" );
	// The same work by the player's own tyre and by a rival: the same rubber.
	Road* a = road( 148, 0, SURFACE_MAT_GRASS );
	roll( a, 990.0f, 1010.0f, 0.75f, 0, 40.0f * 250.0f, 90.0f );
	float mine = cell( a, 1000.0f, 0.75f )->rubber;
	a = road( 148, 0, SURFACE_MAT_GRASS );
	roadstate_rival( a, 390u, 20u, -0.05f, -0.05f, 250.0f );
	float his = cell( a, 1000.0f, 0.75f )->rubber;
	CHECK( fabsf( ( mine - before ) / ( his - before ) - 1.0f ) < 0.12f, "player %.6f and rival %.6f", mine - before, his - before );
	CHECK( roadstate_rival( a, SAMPLES, 1u, 0.0f, 0.0f, 1.0f ) == 0 && roadstate_rival( a, 0u, 65u, 0.0f, 0.0f, 1.0f ) == 0 &&
			   roadstate_rival( a, 0u, 0u, 0.0f, 0.0f, 1.0f ) == 0,
		   "a report off the grid is refused" );
	CHECK( roadstate_rival( a, SAMPLES - 3u, 8u, 0.0f, 0.0f, 500.0f ) == 1 && cell( a, 5.0f, 0.75f )->rubber > before, "and one over the line goes round" );
	roadstate_debris( a, 800u, ( b3Vec3 ){ 3.0f, 0.0f, 2001.0f }, 0.8f );
	CHECK( cell( a, 2000.0f, 3.2f )->loose > 0.75f && cell( a, 2000.0f, -3.0f )->loose < 0.7f && cell( a, 2010.0f, 0.0f )->loose == 0.0f,
		   "a contact leaves bits around its point" );
}

static void again( void )
{
	printf( "6. a reset lays the same road again\n" );
	Road* r = road( 148, 77, SURFACE_MAT_GRASS );
	uint64_t fresh = roadstate_hash( 1u, r );
	roll( r, 500.0f, 560.0f, 9.0f, 0, 0.0f, 80.0f );
	CHECK( roadstate_hash( 1u, r ) != fresh, "dirt on a tyre alone is in the hash" );
	roll( r, 560.0f, 700.0f, 0.3f, 0, 9000.0f, 90.0f );
	for ( uint32_t t = 0; t < 5000u; ++t )
	{
		roadstate_step( r, t );
	}
	uint64_t driven = roadstate_hash( 1u, r );
	roadstate_reset( r );
	CHECK( driven != fresh && roadstate_hash( 1u, r ) == fresh, "every cell and tyre is back" );
}

static uint64_t road_hash( void )
{
	return ( (uint64_t)sim_road_hash_hi() << 32 ) | sim_road_hash_lo();
}

static uint64_t state_hash( void )
{
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
}

static void kernel( void )
{
	printf( "7. in the kernel\n" );
	CHECK( load( SIM_FEATURE_ROADSTATE | MAP, 148, 26, SURFACE_MAT_GRASS ) == 0, "a track with the bit loads" );
	CHECK( sim_road_state_rows() == SAMPLES && sim_road_state_ptr() != 0, "the grid is there for the picture" );
	uint64_t fresh = road_hash(), end[2], ground[2];
	for ( int k = 0; k < 2; ++k )
	{
		sim_reset();
		CHECK( road_hash() == fresh, "a reset lays the road of the file" );
		float dirt = 0.0f;
		for ( int t = 0; t < 400 * 20; ++t )
		{
			sim_step( t > 2000 && t < 3200 ? 2500 : 0, t < 6000 ? 40000u : 0u, t < 6000 ? 0u : 30000u, 0u );
			if ( t == 3000 )
			{
				CHECK( sim_road_pass( 100u, 20u, -100, 50, 800u ) == 1, "a rival's pass is taken" );
			}
			dirt = fmaxf( dirt, sim_tire_dirt( 1u, SIM_DIRT_FINE ) );
		}
		end[k] = state_hash();
		ground[k] = road_hash();
		if ( k == 0 )
		{
			printf( "   dirt on the front left tyre at most %.2f\n", dirt );
		}
	}
	CHECK( end[0] == end[1] && ground[0] == ground[1] && ground[0] != fresh, "the same inputs and passes, the same road" );
	sim_reset();
	uint64_t before = state_hash();
	sim_road_pass( 100u, 20u, 0, 0, 800u );
	CHECK( state_hash() != before, "the road is part of the state hash" );
	// Off: nothing of it exists, and the map's track drives as before.
	CHECK( load( MAP, 148, 26, SURFACE_MAT_GRASS ) == 0 && sim_road_state_rows() == 0u && sim_road_pass( 1u, 1u, 0, 0, 1u ) == 0 &&
			   sim_tire_dirt( 0u, SIM_DIRT_FINE ) == 0.0f,
		   "without the bit the calls answer 0" );
	size_t n = 0;
	uint8_t* v1 = make_test_track_ex( &n, 1200.0f, 200.0f, SAMPLES, 2.0f * HALF, 60.0f );
	uint8_t* b = (uint8_t*)malloc( n + 20 );
	memcpy( b, v1, n );
	b[4] = 3;
	put32( b + n, 0 );
	put32( b + n + 4, 0x31465253u );
	put32( b + n + 8, 8u );
	put32( b + n + 12, 1u );
	put32( b + n + 16, SIM_FEATURE_ROADSTATE );
	CHECK( sim_load_track( (sim_ptr_t)b, (uint32_t)( n + 20 ) ) == SIM_ERR_BAD_FEATURES, "the bit without a map is refused" );
	free( v1 );
	free( b );
}

int main( void )
{
	start();
	once();
	pickup();
	own_dirt();
	rubbered();
	again();
	kernel();
	printf( "%d checks, %d failed\n", g_checks, g_fail );
	return g_fail != 0;
}
