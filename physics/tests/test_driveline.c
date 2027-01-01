// test_driveline.c: SIM_FEATURE_DRIVELINE (docs/DRIVETRAIN.md, "Launch and
// upshifts of a circuit with feature bit 9"). The revs of the grid, a pull
// without surge or sag until the clutch has closed, upshifts of 30 ms, the old
// car without the bit, and step == step == replay.

#include "car2_pad.h"

static int g_fail = 0, g_checks = 0;
#define CHECK( cond, text )                                                                                            \
	do                                                                                                                 \
	{                                                                                                                  \
		g_checks++;                                                                                                    \
		if ( !( cond ) )                                                                                               \
		{                                                                                                              \
			g_fail++;                                                                                                  \
			printf( "FAIL %s\n", text );                                                                               \
		}                                                                                                              \
	} while ( 0 )

#define CAR ( SIM_FEATURE_CAR2 | SIM_FEATURE_CONTROLS )
#define NEW ( CAR | SIM_FEATURE_DRIVELINE )
#define TAPE 4000

typedef struct Launch
{
	float first_rpm, kmh_half, least_g, most_g, least_rpm, sec100;
} Launch;

// Gas that the plain asphalt of the pad holds without spinning a wheel.
static Launch run_launch( uint32_t features )
{
	Launch r = { 0.0f, 0.0f, 9.0f, 0.0f, 9000.0f, 0.0f };
	CHECK( pad_load( features, 3 ) == 0, "the track loads" );
	sim_reset();
	r.first_rpm = sim_rpm();
	float last = 0.0f;
	g_shift_wait = 0;
	for ( int t = 1; t <= 2000; ++t )
	{
		pad_step( 0, t < 20 ? 30000u : 56000u, 0u, 0u, 0 );
		if ( t == 200 )
		{
			r.kmh_half = pad_kmh();
		}
		if ( t % 40 == 0 )
		{
			float g = ( pad_kmh() - last ) / KMH / 0.1f / G;
			last = pad_kmh();
			if ( t > 80 && last < 90.0f )
			{
				r.least_g = fminf( r.least_g, g );
				r.most_g = fmaxf( r.most_g, g );
				r.least_rpm = fminf( r.least_rpm, sim_rpm() );
			}
		}
		if ( r.sec100 == 0.0f && pad_kmh() >= 100.0f )
		{
			r.sec100 = (float)t / 400.0f;
		}
	}
	return r;
}

// Ticks without drive in the change from first to second.
static int shift_ticks( uint32_t features )
{
	pad_load( features, 3 );
	sim_reset();
	while ( sim_rpm() < 7000.0f || pad_kmh() < 80.0f )
	{
		sim_step( 0, 60000u, 0u, 0u );
	}
	int n = 0;
	sim_step( 0, 60000u, 0u, SIM_FLAG_SHIFT_UP );
	while ( sim_gear() < 2 && n < 100 )
	{
		sim_step( 0, 60000u, 0u, 0u );
		n++;
	}
	return n;
}

static uint64_t tape( uint32_t features, int again )
{
	if ( !again )
	{
		pad_load( features, 3 );
	}
	sim_reset();
	g_shift_wait = 0;
	for ( int t = 0; t < TAPE; ++t )
	{
		int stop = t > 2600 && t < 3300;
		pad_step( t > 1500 ? 2500 : 0, stop ? 0u : 65535u, stop ? 50000u : 0u, 0u, 1 );
	}
	return pad_hash();
}

int main( void )
{
	Launch was = run_launch( CAR ), now = run_launch( NEW );
	printf( "        first rpm   km/h at 0.5 s   least g   most g   least rpm   0-100 s\n" );
	printf( "before  %8.0f  %12.1f  %9.2f  %7.2f  %9.0f  %8.2f\n", was.first_rpm, was.kmh_half, was.least_g, was.most_g, was.least_rpm, was.sec100 );
	printf( "now     %8.0f  %12.1f  %9.2f  %7.2f  %9.0f  %8.2f\n", now.first_rpm, now.kmh_half, now.least_g, now.most_g, now.least_rpm, now.sec100 );
	CHECK( was.first_rpm < 950.0f, "without the bit the lights go out at idle" );
	CHECK( now.first_rpm > 4400.0f && now.first_rpm < 4600.0f, "with it at the launch revs" );
	CHECK( now.kmh_half > 1.4f * was.kmh_half, "the car is away at once" );
	CHECK( was.most_g > 1.7f * was.least_g, "the old clutch pulls in a surge and a sag" );
	CHECK( now.most_g < 1.35f * now.least_g, "the new one evenly" );
	CHECK( now.least_rpm > 4200.0f, "the engine does not bog" );
	CHECK( now.sec100 > 1.9f && now.sec100 < was.sec100, "0 to 100 km/h" );
	CHECK( shift_ticks( CAR ) == 28 && shift_ticks( NEW ) == 12, "an upshift takes 70 ms, and 30 ms with the bit" );

	uint64_t a = tape( NEW, 0 ), b = tape( NEW, 1 ), c = tape( NEW, 0 );
	CHECK( a == b && a == c, "reset and a fresh load drive the same" );
	CHECK( a != tape( CAR, 0 ), "the bit does something" );
	printf( "%d checks, %d failed\n", g_checks, g_fail );
	return g_fail != 0;
}
