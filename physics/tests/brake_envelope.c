// brake_envelope.c — works out the brake migration map of track version 3
// from the car's own loads (docs/DRIVING-NEXT.md §11) and writes
// physics/src/car2_brake.inc.
//
// For every wing setting the car is taken to 290 km/h and left to coast.
// Around every 40 km/h from 280 down to 40 the program averages the load on
// each axle: the car's weight and what the wings press on it at that speed.
// A stop at the limit then moves load forward by the tyres' force times the
// height of the centre of mass over the wheelbase, and each tyre holds its
// load times the axle's friction times the load law (vehicle.c: com_height,
// wheelbase, mu_front, mu_rear, k_load, brush_fz0). The program solves that
// for the deceleration and takes the rear axle's part of the grip: the share
// at which both axles are used alike. The map gives the rear axle less of
// its grip than the front, so that the fronts lock first:
// share' = m s / ( m s + 1 - s ) with m = MARGIN.
//
// The table is written twice: for a dry road and for a soaked one, where
// the tyres hold less, less load moves forward and the rear axle can do
// more. The kernel goes between the two with the wetness.
//
// MU_DRY and MU_WET are the friction of a tyre at its peak with the axle
// factor and the load law taken out, measured: front tyres held at 9 % of
// slip (7 % in the wet) by a program give 1.31 to 1.36 of their load from
// 70 to 100 km/h dry and 0.98 to 1.01 wet (tests/test_car2.c prints them).
// The first build guessed 1.47, which moved too much load forward and hid
// a rear axle that did too little. Nothing here measures a locked wheel:
// tests/test_car2.c does that, and decides whether the margin is enough.
//
//   brake_envelope > physics/src/car2_brake.inc
//
// Built with -DTYRE2 it writes physics/src/car2_brake2.inc, the map for a
// track that also has the tyre of version 3 (package 3): the car coasts on
// that tyre, the friction is 1.33 times as high on a dry road and as on
// version 2 on a soaked one (tyre2.c, T2_LEVEL) and the load law is the
// steeper one of vehicle.c (TYRE2_K_LOAD, TYRE2_LOAD_LO). More grip moves
// more load forward, so the rear axle's share is smaller on a dry road.

#include "car2_pad.h"

#ifndef MARGIN
// [C, set by test_car2]: 11 %. With it no rear wheel passes 20 % of slip in
// a stop held at the front tyres' limit, at stock balance or one step
// rearward, dry or wet, from 200, 150, 100 and 70 km/h; two steps rearward
// one goes from 100 km/h, three steps from 100 and 70. 7 % was the first
// build's figure, on a rear axle that in truth did a fifth to a third less
// than the map said; with a true 7 % the rear went at stock balance.
#define MARGIN 0.89f
#endif
#define MASS 800.0f
#define COM_HEIGHT 0.512f
#define WHEELBASE 2.60f
#define MU_FRONT 0.985f
#define MU_REAR 1.065f
#define FZ0 3500.0f
#ifdef TYRE2
#define K_LOAD 0.183f
#define LOAD_LO 0.60f
#define MU_DRY ( 1.33f * 1.32f )
#define MU_WET 0.95f // the friction level fades to 1 on a soaked road (tyre2.c)
#define FEATURES ( SIM_FEATURE_CAR2 | SIM_FEATURE_CONTROLS | SIM_FEATURE_TYRE2 )
#define NAME "car2_brake2.inc"
#define WHAT " with the tyre of version 3"
#else
#define K_LOAD 0.138f
#define LOAD_LO 0.70f
#define MU_DRY 1.32f
#define MU_WET 0.95f
#define FEATURES ( SIM_FEATURE_CAR2 | SIM_FEATURE_CONTROLS )
#define NAME "car2_brake.inc"
#define WHAT ""
#endif
static float g_mu = MU_DRY;

// What one axle holds with `fz` on its two tyres.
static float grip( float fz, float mu )
{
	float law = 1.0f - K_LOAD * ( 0.5f * fz - FZ0 ) / FZ0;
	law = law < LOAD_LO ? LOAD_LO : ( law > 1.15f ? 1.15f : law );
	return fz * g_mu * mu * law;
}

int main( void )
{
	if ( pad_load( FEATURES, 3 ) != 0 )
	{
		fprintf( stderr, "the pad does not load\n" );
		return 1;
	}
	printf( "// " NAME " — rear axle's share of the whole retarding force" WHAT ", by wing\n"
			"// setting (rows, -3 to +3) and speed (columns, 40 to 320 km/h in steps of 40):\n"
			"// seven rows for a dry road, then seven for a soaked one.\n"
			"// Written by physics/tests/brake_envelope.c from the loads on the axles of the\n"
			"// coasting car: the rear axle's part of what the tyres hold in a stop at the\n"
			"// limit, less a margin of %.0f %% of the rear axle's grip so that the fronts\n"
			"// lock first. The column for 320 km/h repeats 280. Do not edit by hand; run\n"
			"// the program again when the car changes.\n",
			100.0f * ( 1.0f - MARGIN ) );
	for ( int wet = 0; wet < 2; ++wet )
	{
	g_mu = wet ? MU_WET : MU_DRY;
	printf( wet ? "},\n{ // soaked\n" : "{ // dry\n" );
	for ( int wing = -3; wing <= 3; ++wing )
	{
		pad_start_setup( wing, 0, SIM_CTL_RECOVERY, -3 );
		g_shift_wait = 0;
		pad_reach( 291.0f, SIM_FLAG_BOOST, 60.0f );
		float row[8];
		for ( int i = 6; i >= 0; --i )
		{
			float band = 40.0f * (float)( i + 1 );
			double lf = 0.0, lr = 0.0;
			int n = 0;
			for ( int t = 0; t < 60000 && pad_kmh() >= band - 10.0f; ++t )
			{
				sim_step( 0, 0, 0, 0u );
				if ( pad_kmh() < band + 10.0f )
				{
					lf += sim_tire_load( 0 ) + sim_tire_load( 1 );
					lr += sim_tire_load( 2 ) + sim_tire_load( 3 );
					n++;
				}
			}
			float front = (float)( lf / n ), rear = (float)( lr / n ), force = 0.0f, f = front, r = rear;
			for ( int k = 0; k < 40; ++k )
			{
				float moved = force * COM_HEIGHT / WHEELBASE;
				f = front + moved;
				r = rear - moved > 0.0f ? rear - moved : 0.0f;
				force = 0.5f * force + 0.5f * ( grip( f, MU_FRONT ) + grip( r, MU_REAR ) );
			}
			float s = grip( r, MU_REAR ) / ( grip( f, MU_FRONT ) + grip( r, MU_REAR ) );
			row[i] = MARGIN * s / ( MARGIN * s + 1.0f - s );
			fprintf( stderr, "%s wing %+d %3.0f km/h: coasting %5.0f / %5.0f N; at the limit %.2f g from the tyres, %5.0f / %5.0f N, rear holds %.4f, map %.4f\n",
					 wet ? "wet" : "dry", wing, band, front, rear, force / ( MASS * G ), f, r, s, row[i] );
		}
		row[7] = row[6];
		printf( "\t{ " );
		for ( int i = 0; i < 8; ++i )
		{
			printf( "%.4ff%s", row[i], i < 7 ? ", " : " },\n" );
		}
	}
	}
	printf( "},\n" );
	return 0;
}
