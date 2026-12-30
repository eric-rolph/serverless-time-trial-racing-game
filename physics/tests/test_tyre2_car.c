// test_tyre2_car.c — the tyre of track version 3 in the running car
// (docs/DRIVING-NEXT.md §8 and §14, package 3 and its repair).
//
// test_tyre2.c holds tyre2.c and the brush function alone. This program holds
// what vehicle.c, grip_combine.c and car2.c make of them: every check drives
// the kernel through its public calls on the test pad with the controls, the
// car and the tyre (feature bits 0, 2 and 3), and fails when one of the
// places the tyre is wired in is taken out. The review of package 3 took
// sixteen of them out one at a time, and its second check eight more; the
// list of all faults tried, with the check that catches each, is at the end
// of this file. Package 3b added sections 5 to 7: the
// brakes that grew with the tyre, the standing car's hold, a puncture; its
// repair added section 8, a flat rear tyre.
//
//   test_tyre2_car [section]

#include "car2_pad.h"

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

#define CAR ( SIM_FEATURE_CAR2 | SIM_FEATURE_CONTROLS )
#define TYRE ( CAR | SIM_FEATURE_TYRE2 )

// The numbers of tyre2.c the checks work out their expectations from.
#define K0 200000.0f
#define FZ0 3500.0f
#define P_FRONT 1.72f
#define P_REAR 1.65f
// Coasting from 120 to 80 km/h, the hardest tyres of the setup against the
// minimum (0.4 bar): limits set below, around what the kernel gives.
#define ROLL_LO 0.009f
#define ROLL_HI 0.017f

static int set_pressures( int front, int rear )
{
	int8_t s[12] = { 0 };
	s[3] = (int8_t)front;
	s[4] = (int8_t)rear;
	return sim_set_setup3( (sim_ptr_t)s );
}

// Reset, pressures, two seconds standing.
static void start( int front, int rear )
{
	sim_reset();
	set_pressures( front, rear );
	g_shift_wait = 0;
	for ( int t = 0; t < 800; ++t )
	{
		sim_step( 0, 0, 65535, 0u );
	}
}

// One tick holding `kmh` with the throttle.
static float g_foot;
static void hold( float kmh, int32_t steer )
{
	float err = kmh - pad_kmh();
	g_foot += 0.0008f * err;
	g_foot = g_foot < 0.0f ? 0.0f : ( g_foot > 1.0f ? 1.0f : g_foot );
	float cmd = g_foot + 0.08f * err;
	cmd = cmd < 0.0f ? 0.0f : ( cmd > 1.0f ? 1.0f : cmd );
	pad_step( steer, (uint32_t)( cmd * 65535.0f ), 0, 0u, 1 );
}

static float layer_sum( int layer )
{
	float sum = 0.0f;
	for ( uint32_t w = 0; w < 4; ++w )
	{
		sum += sim_tire_layer( w, (uint32_t)layer );
	}
	return 0.25f * sum;
}

// ---------------------------------------------------------------------------
// 1. Cornering: the level, and a limit that is not sudden
// ---------------------------------------------------------------------------

// The lock is wound on over twelve seconds at a held speed. Returns the best
// quarter second of sideways acceleration in g while the rear slides less
// than 12 degrees; `after`: what is left one second later, as a share.
static float corner( float kmh, float* after )
{
	start( 0, 0 );
	pad_reach( kmh, 0u, 60.0f );
	const SimStateV1* s = sim_state();
	float best = 0.0f, win = 0.0f, hist[64];
	int n = 0, nh = 0, best_at = 0;
	g_foot = 0.3f;
	for ( int t = 0; t < 400 * 10; ++t )
	{
		float steer = (float)t / ( 400.0f * 12.0f );
		hold( kmh, (int32_t)( steer * 32767.0f ) );
		float beta = 57.3f * fabsf( 0.5f * ( s->wheels[2].slip_angle + s->wheels[3].slip_angle ) );
		win += fabsf( s->speed * s->ang_vel[1] ) / G;
		if ( ++n == 100 )
		{
			win /= 100.0f;
			hist[nh] = win;
			if ( fabsf( kmh - pad_kmh() ) < 5.0f && beta < 12.0f && win > best )
			{
				best = win;
				best_at = nh;
			}
			nh++;
			win = 0.0f;
			n = 0;
		}
	}
	*after = best > 0.0f && best_at + 4 < nh ? hist[best_at + 4] / best : 0.0f;
	return best;
}

// 3 % of the lock held at 100 km/h, well inside the tyres' limit: sideways
// acceleration (g), and the slip angle the rear tyres need for it (degrees).
static float answer( uint32_t features, float* rear_deg )
{
	*rear_deg = 0.0f;
	if ( pad_load( features, 3 ) != 0 )
	{
		return 0.0f;
	}
	start( 0, 0 );
	pad_reach( 100.0f, 0u, 60.0f );
	const SimStateV1* s = sim_state();
	double sum = 0.0, slip = 0.0;
	g_foot = 0.3f;
	for ( int t = 0; t < 1600; ++t )
	{
		hold( 100.0f, 983 );
		if ( t >= 1200 )
		{
			sum += fabsf( s->speed * s->ang_vel[1] ) / G;
			slip += 57.3f * fabsf( 0.5f * ( s->wheels[2].slip_angle + s->wheels[3].slip_angle ) );
		}
	}
	*rear_deg = (float)( slip / 400.0 );
	return (float)( sum / 400.0 );
}

static void cornering( void )
{
	printf( "1. cornering on the pad\n" );
	float deg_car, deg_tyre;
	float small_car = answer( CAR, &deg_car ), small_tyre = answer( TYRE, &deg_tyre );
	float per_g_car = deg_car / small_car, per_g_tyre = deg_tyre / small_tyre;
	printf( "   3 %% of the lock at 100 km/h: %.3f g at %.3f degrees of rear slip with the tyre, %.3f g at %.3f degrees without\n", small_tyre, deg_tyre, small_car, deg_car );
	// Bristles 1.33 times as stiff: the rear tyres need three quarters of
	// the slip angle for the same side force. The path of the car hardly
	// changes, since both axles stiffen alike.
	CHECK( per_g_tyre / per_g_car > 0.66f && per_g_tyre / per_g_car < 0.86f, "rear slip angle per g is 0.66 to 0.86 of the tyre of version 2: %.3f", per_g_tyre / per_g_car );
	CHECK( small_tyre / small_car > 0.95f && small_tyre / small_car < 1.10f, "the car turns as much for the same lock: %.3f", small_tyre / small_car );

	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	static const float kKmh[2] = { 80.0f, 120.0f }, kLo[2] = { 1.90f, 2.25f }, kHi[2] = { 2.10f, 2.45f };
	for ( int k = 0; k < 2; ++k )
	{
		float after, g = corner( kKmh[k], &after );
		printf( "   %3.0f km/h: %.2f g, %.0f %% of it one second past the best\n", kKmh[k], g, 100.0f * after );
		CHECK( g > kLo[k] && g < kHi[k], "%.0f km/h: %.3f g (%.2f to %.2f)", kKmh[k], g, kLo[k], kHi[k] );
		CHECK( after > 0.88f, "%.0f km/h: %.0f %% left one second past the limit (88 at least)", kKmh[k], 100.0f * after );
	}
}

// ---------------------------------------------------------------------------
// 2. Stops: dry, soaked, the brake map, soft against hard
// ---------------------------------------------------------------------------

// What locked front tyres hold of their load, with the tyres' own thermal
// factor taken out tick by tick: the pedal is stamped at 75 km/h and held.
// A sliding tyre gives its friction and nothing else, so two compounds
// differ here by their grip in compounds.inc alone.
static float locked_hold( uint32_t compound, int* ticks )
{
	sim_set_compound( compound );
	start( 0, 0 );
	pad_reach( 75.0f, 0u, 60.0f );
	const SimStateV1* s = sim_state();
	double held = 0.0;
	int n = 0;
	for ( int t = 0; t < 4000 && pad_kmh() > 25.0f; ++t )
	{
		pad_step( 0, 0, 65535u, 0u, 1 );
		if ( s->wheels[0].slip_ratio < -0.95f && s->wheels[1].slip_ratio < -0.95f )
		{
			held -= 0.5 * ( sim_tire_fx( 0 ) / ( sim_tire_load( 0 ) * sim_tire_grip( 0 ) ) + sim_tire_fx( 1 ) / ( sim_tire_load( 1 ) * sim_tire_grip( 1 ) ) );
			n++;
		}
	}
	sim_set_compound( SIM_COMPOUND_MEDIUM );
	*ticks = n;
	return n > 0 ? (float)( held / n ) : 0.0f;
}

static void stops( void )
{
	printf( "2. stops\n" );
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	LimitStop dry = pad_best_stop( 0, 100.0f, 0.0f ), wet = pad_best_stop( 0, 100.0f, 1.0f ), half = pad_best_stop( 0, 100.0f, 0.5f );
	printf( "   from 100 km/h at the front limit: dry %.1f m (fronts %.2f of their load), half wet %.1f m (%.2f), soaked %.1f m (%.2f)\n",
			dry.metres, dry.mu_f, half.metres, half.mu_f, wet.metres, wet.mu_f );
	CHECK( dry.metres > 12.0f && dry.metres < 14.0f && dry.mu_f > 1.60f, "dry: %.2f m, fronts %.3f (12 to 14 m, 1.60 at least)", dry.metres, dry.mu_f );
	// The friction level is the rubber's on a dry road. A soaked road holds
	// this tyre as it held the tyre of version 2: the car of package 2 alone
	// needs 22.7 m there.
	CHECK( wet.metres > 20.5f && wet.metres < 25.0f && wet.mu_f < 1.10f, "soaked: %.2f m, fronts %.3f (20.5 to 25 m, under 1.10)", wet.metres, wet.mu_f );
	CHECK( half.metres > dry.metres + 1.5f && half.metres < wet.metres - 1.5f, "half wet lies between: %.2f m", half.metres );
	CHECK( dry.rear_gone == 0.0f && wet.rear_gone == 0.0f && half.rear_gone == 0.0f, "no rear wheel passes 20 %% of slip: %.3f %.3f %.3f", dry.rear_gone, half.rear_gone, wet.rear_gone );

	// The brake map made for this tyre, not the one of the car alone.
	float own = car2_brake_share2( 0, dry.kmh_mean, 0.0f ), old = car2_brake_share( 0, dry.kmh_mean, 0.0f );
	float own_wet = car2_brake_share2( 0, wet.kmh_mean, 1.0f );
	printf( "   rear axle's part of the tyres' force: dry %.3f (map for this tyre %.3f, map of the car alone %.3f), soaked %.3f (map %.3f)\n", dry.share, own, old, wet.share, own_wet );
	CHECK( old - own > 0.03f, "the two maps differ by more than 3 points here: %.3f and %.3f", own, old );
	CHECK( fabsf( dry.share - own ) < 0.5f * ( old - own ), "the dry stop follows the map for this tyre: %.3f", dry.share );
	CHECK( own_wet - own > 0.03f && wet.share > dry.share + 0.02f, "on a soaked road the rear axle does more: %.3f against %.3f", wet.share, dry.share );

	// Lock order with a pedal stamped in 80 ms: the fronts go first, or nothing does.
	static const float kFrom[3] = { 70.0f, 100.0f, 200.0f };
	for ( int k = 0; k < 3; ++k )
	{
		LockRun r;
		int order = pad_lock_order( 0, 0, kFrom[k], 33, 1, &r );
		printf( "   stamped from %3.0f km/h: front %d, rear %d (ticks; -1 = never)\n", kFrom[k], r.front, r.rear );
		CHECK( order >= 0, "from %.0f km/h the rear axle does not lock before the front", kFrom[k] );
	}

	// Compounds, once: the pad names none, so soft, medium and hard are C4,
	// C3 and C2: 1.008 and 0.992 of the medium by compounds.inc.
	int n[3];
	float soft = locked_hold( SIM_COMPOUND_SOFT, &n[0] ), medium = locked_hold( SIM_COMPOUND_MEDIUM, &n[1] ), hard = locked_hold( SIM_COMPOUND_HARD, &n[2] );
	printf( "   locked fronts from 75 km/h, thermal factor taken out: soft %.4f, medium %.4f, hard %.4f of their load over %d, %d and %d ticks\n", soft, medium, hard, n[0], n[1], n[2] );
	CHECK( n[0] > 100 && n[1] > 100 && n[2] > 100, "the front wheels lock for a quarter second at least" );
	CHECK( fabsf( soft / medium - 1.008f ) < 0.003f && fabsf( hard / medium - 0.992f ) < 0.003f, "soft %.4f and hard %.4f of the medium (1.008 and 0.992; counted twice 1.016 and 0.984)", soft / medium, hard / medium );
}

// ---------------------------------------------------------------------------
// 3. Radius, growth, spring and rolling loss
// ---------------------------------------------------------------------------

typedef struct Rolling
{
	float radius, expect; // of a front wheel: speed over turning speed, and tyre2.c's figure (m)
	float hub;			  // height of its hub plus the squash of its tyre (m)
	float load, bar;
} Rolling;

static float spring_of( float bar, float nominal, float ms )
{
	float u = ms / 94.44f;
	return ( 1.0f + 0.22f * ( bar / nominal - 1.0f ) ) * ( 1.0f + 0.08f * u * u );
}

// A second of coasting from `kmh`. `tyre` 0: on a pad without the tyre bit,
// where the spring is 200 kN/m and nothing grows.
static Rolling rolling_at( float kmh, int tyre )
{
	start( 0, 0 );
	pad_reach( kmh + 3.0f, kmh > 150.0f ? SIM_FLAG_BOOST : 0u, 90.0f );
	const SimStateV1* s = sim_state();
	double r = 0.0, e = 0.0, h = 0.0, l = 0.0, p = 0.0;
	for ( int t = 0; t < 400; ++t )
	{
		sim_step( 0, 0, 0, 0u );
		float load = sim_tire_load( 0 ), bar = sim_tire_pressure( 0 ), v = s->speed;
		float spring = tyre ? spring_of( bar, P_FRONT, v ) : 1.0f, u = v / 83.33f;
		r += v / sim_wheel_omega( 0 );
		e += 0.33f + 0.0013f * u * u - ( load / ( K0 * spring ) - FZ0 / K0 ) / 3.0f;
		h += s->wheels[0].pos[1] + load / ( K0 * spring );
		l += load;
		p += bar;
	}
	return ( Rolling ){ (float)( r / 400.0 ), (float)( e / 400.0 ), (float)( h / 400.0 ), (float)( l / 400.0 ), (float)( p / 400.0 ) };
}

// Seconds of coasting from 120 to 80 km/h in a held gear.
static float coast_seconds( int front, int rear )
{
	start( front, rear );
	pad_reach( 126.0f, 0u, 60.0f );
	int ticks = 0, from = -1;
	for ( int t = 0; t < 40000 && pad_kmh() > 80.0f; ++t )
	{
		sim_step( 0, 0, 0, 0u );
		if ( from < 0 && pad_kmh() <= 120.0f )
		{
			from = t;
		}
		ticks = t;
	}
	return (float)( ticks - from ) / 400.0f;
}

static void rolling( void )
{
	printf( "3. radius, growth, spring and rolling loss\n" );
	// The hub of a wheel stands on its free radius less the squash of the
	// tyre. With the squash added back, what the hub rises between two speeds
	// is the growth, plus what the wheel's lean under load does to it; the
	// car without the tyre shows that part alone.
	CHECK( pad_load( CAR, 3 ) == 0, "pad without the tyre" );
	float lean = rolling_at( 300.0f, 0 ).hub - rolling_at( 60.0f, 0 ).hub;
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	Rolling slow = rolling_at( 60.0f, 1 ), fast = rolling_at( 300.0f, 1 );
	printf( "   front wheel coasting from 60 km/h: %.0f N, rolls on %.2f mm (tyre2.c says %.2f); from 300 km/h: %.0f N, %.2f mm (%.2f)\n",
			slow.load, 1000.0f * slow.radius, 1000.0f * slow.expect, fast.load, 1000.0f * fast.radius, 1000.0f * fast.expect );
	CHECK( fabsf( slow.radius - slow.expect ) < 0.0006f && fabsf( fast.radius - fast.expect ) < 0.0006f, "the wheel rolls on the radius of its load and speed within 0.6 mm" );
	CHECK( slow.expect - 0.33f > 0.0015f && 0.33f - fast.expect > 0.0015f, "and that is not the fixed 330 mm: %.2f and %.2f mm", 1000.0f * slow.expect, 1000.0f * fast.expect );
	float grown = fast.hub - slow.hub - lean;
	printf( "   hub height with the squash added back, 60 to 300 km/h: +%.2f mm, of which %.2f mm without the tyre; growth %.2f mm (tyre2.c: 1.25)\n", 1000.0f * ( fast.hub - slow.hub ), 1000.0f * lean, 1000.0f * grown );
	CHECK( grown > 0.0009f && grown < 0.0016f, "the tyre grows 0.9 to 1.6 mm from 60 to 300 km/h: %.2f mm", 1000.0f * grown );

	// The spring by pressure: the standing car sits lower on soft tyres.
	float hub[2], load[2], bar[2];
	for ( int k = 0; k < 2; ++k )
	{
		start( k ? 8 : 0, k ? 8 : 0 );
		hub[k] = sim_state()->wheels[0].pos[1];
		load[k] = sim_tire_load( 0 );
		bar[k] = sim_tire_pressure( 0 );
	}
	float expect = load[0] / ( K0 * spring_of( bar[0], P_FRONT, 0.0f ) ) - load[1] / ( K0 * spring_of( bar[1], P_FRONT, 0.0f ) );
	printf( "   standing, front hub at 1.72 against 2.12 bar: %.3f mm lower (spring by pressure: %.3f mm)\n", 1000.0f * ( hub[1] - hub[0] ), 1000.0f * expect );
	CHECK( expect > 0.0003f && fabsf( hub[1] - hub[0] - expect ) < 0.00008f, "the tyre spring follows the pressure: %.3f mm for %.3f", 1000.0f * ( hub[1] - hub[0] ), 1000.0f * expect );

	// Rolling loss by pressure: 0.0135 x sqrt( nominal / pressure ).
	float lo = coast_seconds( 0, 0 ), hi = coast_seconds( 8, 8 );
	printf( "   coasting from 120 to 80 km/h: %.3f s at 1.72 / 1.65 bar, %.3f s at 2.12 / 2.05 bar (%+.2f %%)\n", lo, hi, 100.0f * ( hi / lo - 1.0f ) );
	CHECK( hi / lo - 1.0f > ROLL_LO && hi / lo - 1.0f < ROLL_HI, "the hard tyre rolls further: %+.2f %%", 100.0f * ( hi / lo - 1.0f ) );
}

// ---------------------------------------------------------------------------
// 4. Heat in the car: water, brakes, a new set, a rejoin
// ---------------------------------------------------------------------------

static void heat( void )
{
	printf( "4. heat in the car\n" );
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	// Twenty seconds at 150 km/h in a straight line, dry and wet.
	float tread[2], bulk[2];
	for ( int k = 0; k < 2; ++k )
	{
		start( 0, 0 );
		sim_set_wetness( k ? 0.6f : 0.0f );
		pad_reach( 150.0f, 0u, 60.0f );
		g_foot = 0.3f;
		for ( int t = 0; t < 8000; ++t )
		{
			hold( 150.0f, 0 );
		}
		tread[k] = layer_sum( 1 );
		bulk[k] = layer_sum( 3 );
		sim_set_wetness( 0.0f );
	}
	printf( "   20 s at 150 km/h: tread %.1f C dry and %.1f C on a wet road, bulk %.1f and %.1f C\n", tread[0], tread[1], bulk[0], bulk[1] );
	CHECK( tread[0] - tread[1] > 8.0f && bulk[0] - bulk[1] > 2.0f, "water cools the tread: %.1f C, and the bulk under it: %.1f C", tread[0] - tread[1], bulk[0] - bulk[1] );

	// Three stops from 250 km/h: the hot brakes soak into the rim and the gas.
	start( 0, 0 );
	for ( int k = 0; k < 3; ++k )
	{
		pad_reach( 250.0f, SIM_FLAG_BOOST, 60.0f );
		for ( int t = 0; t < 4000 && pad_kmh() > 60.0f; ++t )
		{
			pad_step( 0, 0, 30000u, 0u, 1 );
		}
	}
	float gas = sim_tire_layer( 0, 5 ), carcass = sim_tire_layer( 0, 4 ), bar = sim_tire_pressure( 0 );
	printf( "   three stops from 250 km/h: front brake %.0f C, gas %.1f C, carcass %.1f C, %.3f bar\n", sim_brake_temp( 0 ), gas, carcass, bar );
	// Without the brake the gas only follows the carcass and can never pass it.
	CHECK( gas > carcass + 0.5f, "the gas is warmer than the carcass that would otherwise heat it: %.2f against %.2f C", gas, carcass );
	CHECK( fabsf( bar - ( ( P_FRONT + 1.013f ) * ( gas + 273.0f ) / 343.0f - 1.013f ) ) < 0.002f, "and the pressure follows the gas: %.3f bar", bar );

	// A pit stop fits a new set: nothing of the old set's heat stays.
	start( 4, 3 );
	for ( int t = 0; t < 400 * 60; ++t )
	{
		pad_step( ( ( t / 800 ) & 1 ) ? 9000 : -9000, 65535, 0, 0u, 1 );
	}
	// To a standstill, the rear wheels too: they were spinning.
	for ( int t = 0; t < 8000 && ( pad_kmh() > 0.2f || fabsf( sim_wheel_omega( 2 ) ) > 0.5f || fabsf( sim_wheel_omega( 3 ) ) > 0.5f ); ++t )
	{
		pad_step( 0, 0, 65535, 0u, 1 );
	}
	float hot_zone = sim_tire_layer( 2, 1 ), hot_bulk = sim_tire_layer( 2, 3 ), hot_bar = sim_tire_pressure( 2 ), hot_grip = sim_tire_grip( 2 );
	printf( "   a minute of weaving under power: rear tread %.0f C, bulk %.0f C, %.3f bar, thermal grip %.3f\n", hot_zone, hot_bulk, hot_bar, hot_grip );
	CHECK( hot_zone > 120.0f && hot_bulk > 100.0f && hot_grip < 0.95f, "the old set is overheated" );
	sim_set_compound( SIM_COMPOUND_HARD );
	sim_pit_repair();
	int cold = 1;
	for ( uint32_t w = 0; w < 4; ++w )
	{
		for ( uint32_t l = 0; l < 6; ++l )
		{
			cold &= sim_tire_layer( w, l ) == 70.0f;
		}
		cold &= sim_tire_temp( w ) == 70.0f && sim_tire_core( w ) == 70.0f;
	}
	CHECK( cold, "after the service every layer of every tyre is at the blankets' 70 C" );
	CHECK( fabsf( sim_tire_pressure( 0 ) - 1.92f ) < 1e-4f && fabsf( sim_tire_pressure( 2 ) - 1.80f ) < 1e-4f, "at the pressures of the setup: %.3f / %.3f bar", sim_tire_pressure( 0 ), sim_tire_pressure( 2 ) );
	for ( int t = 0; t < 1200; ++t )
	{
		sim_step( 0, 0, 65535, 0u );
	}
	printf( "   3 s after the service, hard fitted: rear tread %.1f C, bulk %.1f C, thermal grip %.3f\n", sim_tire_layer( 2, 1 ), sim_tire_layer( 2, 3 ), sim_tire_grip( 2 ) );
	// The hard at 70 C stands 20 C under its window (1 - 4.8e-5 x 20² =
	// 0.981), and cools a little more while the car stands.
	CHECK( sim_tire_layer( 2, 3 ) < 70.5f && sim_tire_temp( 2 ) < 70.5f && sim_tire_grip( 2 ) > 0.965f && sim_tire_grip( 2 ) < 0.982f, "and it stays a cold new hard tyre: %.1f C, grip %.3f", sim_tire_layer( 2, 3 ), sim_tire_grip( 2 ) );
	sim_set_compound( SIM_COMPOUND_MEDIUM );

	// A rejoin keeps the tyres as they are; a place on the grid is a new start.
	start( 4, 3 );
	for ( int t = 0; t < 400 * 40; ++t )
	{
		pad_step( ( ( t / 800 ) & 1 ) ? 9000 : -9000, 65535, 0, 0u, 1 );
	}
	float before[4][7];
	for ( uint32_t w = 0; w < 4; ++w )
	{
		for ( uint32_t l = 0; l < 6; ++l )
		{
			before[w][l] = sim_tire_layer( w, l );
		}
		before[w][6] = sim_tire_pressure( w );
	}
	int rejoined = sim_rejoin( 0 ), same = 1;
	for ( uint32_t w = 0; w < 4; ++w )
	{
		for ( uint32_t l = 0; l < 6; ++l )
		{
			same &= before[w][l] == sim_tire_layer( w, l );
		}
		same &= before[w][6] == sim_tire_pressure( w );
	}
	printf( "   rejoin %d: rear tread %.0f C before and %.0f C after, %.3f and %.3f bar\n", rejoined, before[2][1], sim_tire_layer( 2, 1 ), before[2][6], sim_tire_pressure( 2 ) );
	CHECK( rejoined == 1 && same && before[2][1] > 100.0f && before[2][6] > 1.81f, "a rejoin keeps every layer and the pressures" );
	const SimStateV1* s = sim_state();
	sim_set_grid_pose( s->pos[0], s->pos[1] + 0.2f, s->pos[2], 1.5707963f );
	CHECK( sim_tire_layer( 2, 1 ) == 70.0f && sim_tire_layer( 2, 3 ) == 70.0f && sim_tire_layer( 2, 5 ) == 70.0f, "a place on the grid starts on tyres off the blankets: %.0f C", sim_tire_layer( 2, 1 ) );
}

// ---------------------------------------------------------------------------
// 5. The brakes that grew with the tyre (package 3b)
// ---------------------------------------------------------------------------

// A pedal stamped in 80 ms at a little over 320 km/h and held to the end:
// what the car loses between two speeds (g), and the speed at which the
// first front wheel passes 20 % of slip (km/h, -1 = never).
static float stamped( float from, float to, float* front_gone )
{
	pad_start_setup( 0, 0, 0u, 0 );
	g_shift_wait = 0;
	pad_reach( 325.0f, SIM_FLAG_BOOST, 90.0f );
	const SimStateV1* s = sim_state();
	float v0 = 0.0f, g = 0.0f;
	int t0 = -1;
	*front_gone = -1.0f;
	for ( int t = 0; t < 6000 && pad_kmh() > 5.0f; ++t )
	{
		pad_step( 0, 0, t < 33 ? (uint32_t)( 65535.0f * (float)( t + 1 ) / 33.0f ) : 65535u, 0u, 1 );
		if ( *front_gone < 0.0f && ( s->wheels[0].slip_ratio < PAD_GONE || s->wheels[1].slip_ratio < PAD_GONE ) )
		{
			*front_gone = pad_kmh();
		}
		if ( t0 < 0 && pad_kmh() <= from )
		{
			t0 = t;
			v0 = s->speed;
		}
		if ( t0 >= 0 && g == 0.0f && pad_kmh() <= to )
		{
			g = ( v0 - s->speed ) / ( (float)( t - t0 ) / 400.0f ) / G;
		}
	}
	return g;
}

static void brakes( void )
{
	printf( "5. the brakes that grew with the tyre\n" );
	float gone_car, gone_tyre;
	CHECK( pad_load( CAR, 3 ) == 0, "pad without the tyre" );
	float car = stamped( 290.0f, 270.0f, &gone_car );
	float front_car = sim_brake_front();
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	float tyre = stamped( 290.0f, 270.0f, &gone_tyre );
	float front_tyre = sim_brake_front();
	printf( "   a full pedal from 290 to 270 km/h: %.2f g (the car alone %.2f g); the fronts pass 20 %% of slip at %.0f km/h (the car alone %.0f)\n", tyre, car, gone_tyre, gone_car );
	// [C by the director, 30 December]: 4 to 4.5 g at 280 km/h, where the
	// downforce carries it, and locked wheels below that without help.
	CHECK( tyre >= 4.0f && tyre <= 4.5f, "a full pedal at 280 km/h: %.2f g (4 to 4.5)", tyre );
	CHECK( gone_tyre > 120.0f && gone_tyre < 260.0f, "the downforce carries it at 280 km/h, and lower down the fronts lock: at %.0f km/h", gone_tyre );
	CHECK( front_tyre > 1.10f * front_car && tyre > car + 0.4f, "the front brakes give more than the car's alone: %.0f against %.0f Nm at the end of the stop", front_tyre, front_car );
	// The stop at the limit from 300 km/h was held back by the brakes; it no longer is.
	LimitStop best = pad_best_stop( 0, 300.0f, 0.0f ), full = pad_limit_stop( 0, 300.0f, 0.0f, 0.0f );
	printf( "   from 300 km/h: %.1f m at the front limit, %.1f m with the pedal stamped\n", best.metres, full.metres );
	CHECK( best.metres > 72.0f && best.metres < 84.0f && full.metres > best.metres, "from 300 km/h at the limit: %.1f m (72 to 84), a stamped pedal is longer: %.1f m", best.metres, full.metres );
}

// ---------------------------------------------------------------------------
// 6. The standing car's hold (second check of package 3)
// ---------------------------------------------------------------------------

// In the last ticks of a stop, below 0.15 m/s on the brake, the hold asks
// for more than the tyre has, so the force is the friction limit itself:
// 0.85 x the peak x the friction level x the load law x the thermal factor
// of the tyre the car drives on. Returns the largest force over load, load
// law and thermal factor seen on an axle in those ticks. `tyre`: the load
// law and the thermal factor of the tyre of version 3.
static float hold_of( int rear, int tyre, int* ticks, float* thermal )
{
	const SimStateV1* s = sim_state();
	float best = 0.0f;
	*ticks = 0;
	// Gently down to walking speed, then the whole pedal: the hold may give
	// what the brake can, and only a full pedal asks more than the tyre has.
	for ( int t = 0; t < 20000 && s->speed > 1.0f; ++t )
	{
		pad_step( 0, 0, 20000u, 0u, 1 );
	}
	for ( int t = 0; t < 2000 && ( s->speed > 0.005f || t < 40 ); ++t )
	{
		float before = s->speed;
		pad_step( 0, 0, 65535u, 0u, 1 );
		// The force of this tick was the hold's if the tick began below 0.15 m/s.
		if ( before > 0.03f && before < 0.15f )
		{
			for ( uint32_t w = rear ? 2u : 0u; w < ( rear ? 4u : 2u ); ++w )
			{
				float load = sim_tire_load( w );
				float law = 1.0f - ( tyre ? 0.183f : 0.138f ) * ( load - FZ0 ) / FZ0;
				law = law < ( tyre ? 0.60f : 0.70f ) ? ( tyre ? 0.60f : 0.70f ) : ( law > 1.15f ? 1.15f : law );
				float held = fabsf( sim_tire_fx( w ) ) / ( load * law * sim_tire_grip( w ) );
				best = held > best ? held : best;
				*thermal = sim_tire_grip( w );
			}
			( *ticks )++;
		}
	}
	return best;
}

static void standing( void )
{
	printf( "6. the standing car's hold\n" );
	int n[5];
	float th[5], held[5];
	CHECK( pad_load( CAR, 3 ) == 0, "pad without the tyre" );
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	held[0] = hold_of( 0, 0, &n[0], &th[0] );
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	held[4] = hold_of( 1, 0, &n[4], &th[4] );
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	held[1] = hold_of( 0, 1, &n[1], &th[1] );
	printf( "   front tyres in the last ticks of a stop, force over load, load law and thermal factor: %.3f with the tyre, %.3f on the car alone (ratio %.3f) over %d and %d ticks\n",
			held[1], held[0], held[1] / held[0], n[1], n[0] );
	CHECK( n[0] > 0 && n[1] > 0 && fabsf( held[1] / held[0] - 1.33f ) < 0.02f, "the hold has the friction level and the load law of this tyre: %.3f (1.33)", held[1] / held[0] );
	// The thermal factor in the hold is this tyre's: the hard compound off
	// the blankets stands further below its window than the medium, and with
	// each tyre's own factor taken out the two differ by the compounds' grip
	// alone (0.992). With the curve of version 2, which knows no compound,
	// they would differ by 1.003. (Overheated rear tyres could not be staged
	// on the pad: every way to cook them ends in a spin.)
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	held[2] = hold_of( 1, 1, &n[2], &th[2] );
	sim_set_compound( SIM_COMPOUND_HARD );
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	held[3] = hold_of( 1, 1, &n[3], &th[3] );
	sim_set_compound( SIM_COMPOUND_MEDIUM );
	printf( "   rear tyres off the blankets: medium %.4f (thermal factor %.4f), hard %.4f (thermal factor %.4f) over %d and %d ticks; hard over medium %.4f\n",
			held[2], th[2], held[3], th[3], n[2], n[3], held[3] / held[2] );
	// The rear tyres stand at about 900 N in those ticks, where the two load
	// laws differ by 3 % (the fronts stand near the reference load, where
	// they do not): with the law of version 2 in the hold this would be 1.29.
	CHECK( n[4] > 0 && fabsf( held[2] / held[4] - 1.33f ) < 0.02f, "rear tyres against the car alone: %.3f (1.33), the load law of this tyre", held[2] / held[4] );
	CHECK( n[2] > 0 && n[3] > 0 && th[3] < th[2] - 0.008f && fabsf( held[3] / held[2] - 0.992f ) < 0.003f,
		   "a tyre below its window holds by its own thermal factor: hard over medium %.4f (0.992)", held[3] / held[2] );
}

// ---------------------------------------------------------------------------
// 7. Flexing heat, and a slow puncture (package 3b)
// ---------------------------------------------------------------------------

static int g_left = 1; // sign of a steering input that turns the car left (yaw rate > 0)

// One tick holding a speed and the line the car is on.
static float g_yaw;
static float keep_straight( float kmh )
{
	const SimStateV1* s = sim_state();
	g_yaw += s->ang_vel[1] / 400.0f;
	float want = -( 3.0f * g_yaw + 0.4f * s->ang_vel[1] );
	want = want > 0.5f ? 0.5f : ( want < -0.5f ? -0.5f : want );
	hold( kmh, (int32_t)( 32767.0f * want ) * g_left );
	return want;
}

// The lock wound on over nine seconds at a held speed, to the left (+1) or
// to the right, without a reset: best quarter second of sideways
// acceleration (g). The car is somewhere on the pad afterwards.
static float corner_now( float kmh, int dir )
{
	const SimStateV1* s = sim_state();
	float best = 0.0f, win = 0.0f;
	int n = 0;
	for ( int t = 0; t < 400 * 9; ++t )
	{
		float steer = (float)t / ( 400.0f * 12.0f );
		hold( kmh, (int32_t)( steer * 32767.0f ) * g_left * dir );
		float beta = 57.3f * fabsf( 0.5f * ( s->wheels[2].slip_angle + s->wheels[3].slip_angle ) );
		win += fabsf( s->speed * s->ang_vel[1] ) / G;
		if ( ++n == 100 )
		{
			win /= 100.0f;
			if ( fabsf( kmh - pad_kmh() ) < 6.0f && beta < 12.0f && win > best )
			{
				best = win;
			}
			win = 0.0f;
			n = 0;
		}
	}
	return best;
}

static void puncture( void )
{
	printf( "7. flexing heat, and a slow puncture\n" );
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	// Which way a positive steering input turns the car.
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	for ( int t = 0; t < 200; ++t )
	{
		pad_step( 3000, 20000u, 0, 0u, 1 );
	}
	g_left = sim_state()->ang_vel[1] > 0.0f ? 1 : -1;

	// Flexing heat: a minute at 250 km/h in a straight line. The carcass
	// warms by the flexing alone (nothing slides), and more at the minimum
	// pressure than eight steps above it.
	float carcass[2], bulk[2];
	for ( int k = 0; k < 2; ++k )
	{
		start( k ? 8 : 0, k ? 8 : 0 );
		pad_reach( 250.0f, SIM_FLAG_BOOST, 60.0f );
		g_foot = 0.6f;
		g_yaw = 0.0f;
		for ( int t = 0; t < 400 * 60; ++t )
		{
			keep_straight( 250.0f );
		}
		carcass[k] = 0.5f * ( sim_tire_layer( 2, 4 ) + sim_tire_layer( 3, 4 ) );
		bulk[k] = 0.5f * ( sim_tire_layer( 2, 3 ) + sim_tire_layer( 3, 3 ) );
	}
	printf( "   a minute at 250 km/h, rear tyres: carcass %.1f C and bulk %.1f C at the minimum pressure, %.1f and %.1f C eight steps up\n", carcass[0], bulk[0], carcass[1], bulk[1] );
	CHECK( carcass[0] > 74.0f, "the carcass warms by its flexing: %.1f C from 70", carcass[0] );
	CHECK( carcass[0] - carcass[1] > 1.0f, "and more at the lower pressure: %.1f C", carcass[0] - carcass[1] );

	// A slow puncture of the front left tyre: 2 % of its air a second.
	// Three runs: half a minute in a straight line and then a turn to the
	// left, the same and a turn to the right, the same and a stop.
	float sound[2], flat[2], bar_at[3] = { 0 }, worst_yaw = 0.0f, pull = 0.0f, sunk = 0.0f, other = 0.0f, flat_bar = 0.0f;
	for ( int run = 0; run < 2; ++run )
	{
		start( 0, 0 );
		pad_reach( 120.0f, 0u, 60.0f );
		g_foot = 0.3f;
		g_yaw = 0.0f;
		for ( int t = 0; t < 1200; ++t )
		{
			keep_straight( 120.0f );
		}
		sound[run] = corner_now( 120.0f, run ? -1 : 1 );
	}
	float stop_m = 0.0f, yaw_stop = 0.0f;
	for ( int run = 0; run < 3; ++run )
	{
		start( 0, 0 );
		pad_reach( 120.0f, 0u, 60.0f );
		g_foot = 0.3f;
		g_yaw = 0.0f;
		double steer0 = 0.0, steer1 = 0.0;
		for ( int t = 0; t < 2000; ++t )
		{
			float want = keep_straight( 120.0f );
			steer0 += t >= 1200 ? want : 0.0f;
		}
		float hub0 = sim_state()->wheels[1].pos[1] - sim_state()->wheels[0].pos[1];
		CHECK( sim_tire_leak( 1, 0.02f ) == 1, "the front left tyre is holed" );
		for ( int t = 0; t < 400 * 30; ++t )
		{
			float want = keep_straight( 120.0f );
			if ( run == 0 )
			{
				worst_yaw = fmaxf( worst_yaw, fabsf( sim_state()->ang_vel[1] ) );
				steer1 += t >= 400 * 28 ? want : 0.0f;
				if ( t % 4000 == 3999 )
				{
					bar_at[t / 4000] = sim_tire_pressure( 1 );
				}
			}
		}
		if ( run == 0 )
		{
			sunk = hub0 - ( sim_state()->wheels[1].pos[1] - sim_state()->wheels[0].pos[1] );
			pull = (float)( steer1 / 800.0 - steer0 / 800.0 );
			other = sim_tire_pressure( 0 );
			flat_bar = sim_tire_pressure( 1 );
		}
		if ( run < 2 )
		{
			flat[run] = corner_now( 120.0f, run ? -1 : 1 );
			continue;
		}
		// A stop from 120 km/h at 46 % of the pedal.
		g_yaw = 0.0f;
		for ( int t = 0; t < 4000 && pad_kmh() > 5.0f; ++t )
		{
			const SimStateV1* st = sim_state();
			g_yaw += st->ang_vel[1] / 400.0f;
			float want = -( 3.0f * g_yaw + 0.4f * st->ang_vel[1] );
			want = want > 0.5f ? 0.5f : ( want < -0.5f ? -0.5f : want );
			pad_step( (int32_t)( 32767.0f * want ) * g_left, 0, 30000u, 0u, 1 );
			yaw_stop = fmaxf( yaw_stop, fabsf( g_yaw ) );
			stop_m += st->speed / 400.0f;
		}
	}
	printf( "   front left at %.2f, %.2f and %.2f bar after 10, 20 and 30 s (the other front %.2f); its hub %.1f mm lower; "
			"%.2f %% of the lock to stay straight at 120 km/h; yaw rate never above %.3f rad/s\n",
			bar_at[0], bar_at[1], bar_at[2], other, 1000.0f * sunk, 100.0f * fabsf( pull ), worst_yaw );
	CHECK( bar_at[0] > 1.0f && bar_at[2] < 0.45f && other > 1.6f, "it loses its air over half a minute and the others keep theirs" );
	CHECK( sunk > 0.008f, "the corner sinks: %.1f mm", 1000.0f * sunk );
	CHECK( fabsf( pull ) > 0.002f && fabsf( pull ) < 0.10f && worst_yaw < 0.05f, "it can be felt, and held with a little lock: %.2f %%, yaw rate below %.3f rad/s", 100.0f * fabsf( pull ), worst_yaw );
	// Driven home: a left turn loads the sound right tyre, a right turn the flat left one.
	printf( "   cornering at 120 km/h: %.2f g to the left and %.2f g to the right on four sound tyres, %.2f and %.2f g with the front left at %.2f bar\n",
			sound[0], sound[1], flat[0], flat[1], flat_bar );
	CHECK( fabsf( sound[0] / sound[1] - 1.0f ) < 0.03f, "sound tyres turn alike both ways" );
	CHECK( flat[1] < 0.90f * sound[1] && flat[1] > 0.45f * sound[1], "the turn that leans on the flat tyre loses grip and can still be driven: %.0f %% left", 100.0f * flat[1] / sound[1] );
	CHECK( flat[0] > flat[1] && flat[0] > 0.70f * sound[0], "the other way the sound tyre carries the car: %.0f %% left", 100.0f * flat[0] / sound[0] );
	printf( "   a stop from 120 km/h at 46 %% of the pedal: %.1f m, the nose within %.1f degrees\n", stop_m, 57.3f * yaw_stop );
	CHECK( yaw_stop < 0.12f, "braking on a flat front tyre: the nose stays within 7 degrees (%.1f)", 57.3f * yaw_stop );
	// A pit stop fits a tight set.
	sim_pit_repair();
	for ( int t = 0; t < 2000; ++t )
	{
		sim_step( 0, 0, 65535, 0u );
	}
	CHECK( fabsf( sim_tire_pressure( 1 ) - sim_tire_pressure( 0 ) ) < 0.01f && sim_tire_pressure( 1 ) > 1.65f, "a pit stop fits a tight tyre: %.2f bar five seconds later", sim_tire_pressure( 1 ) );
}

// ---------------------------------------------------------------------------
// 8. A flat rear tyre (the repair of package 3b)
// ---------------------------------------------------------------------------

// Half a minute at a held speed, the rear right tyre (wheel 2) losing its
// air on the way when `flat` is set, then the car as it stands on the pad.
static void rear_ready( float kmh, int flat )
{
	start( 0, 0 );
	pad_reach( kmh, 0u, 60.0f );
	g_foot = 0.3f;
	g_yaw = 0.0f;
	for ( int t = 0; t < 800; ++t )
	{
		keep_straight( kmh );
	}
	if ( flat )
	{
		sim_tire_leak( 2, 0.035f );
	}
	for ( int t = 0; t < 8000; ++t )
	{
		keep_straight( kmh );
	}
	sim_tire_leak( 2, 0.0f );
}

// The direction the car travels in (rad), and the turn from `before` to it.
static float course( void )
{
	const SimStateV1* s = sim_state();
	return atan2f( s->lin_vel[2], s->lin_vel[0] );
}

static float turned_since( float before )
{
	float d = course() - before;
	return d > 3.14159f ? d - 6.28319f : ( d < -3.14159f ? d + 6.28319f : d );
}

// The lock wound on over twenty seconds at a held speed: the best half
// second of sideways acceleration (g) before the rear tyres pass 15 degrees
// of slip, by the turn of the car's path, not of its nose: a car that comes
// round turns its nose faster than its path. `spun`: the share of the lock
// at which it came round, 0 if it never did.
static float wound( float kmh, int dir, float* spun )
{
	const SimStateV1* s = sim_state();
	float best = 0.0f, from = course(), sum = 0.0f;
	int n = 0;
	*spun = 0.0f;
	for ( int t = 0; t < 400 * 20; ++t )
	{
		float lock = (float)t / ( 400.0f * 26.0f );
		hold( kmh, (int32_t)( lock * 32767.0f ) * g_left * dir );
		sum += turned_since( from );
		from = course();
		if ( *spun == 0.0f && 57.3f * fabsf( 0.5f * ( s->wheels[2].slip_angle + s->wheels[3].slip_angle ) ) > 15.0f )
		{
			*spun = lock;
		}
		if ( ++n == 200 )
		{
			float g = fabsf( sum ) / 0.5f * s->speed / G;
			if ( *spun == 0.0f && fabsf( kmh - pad_kmh() ) < 6.0f && g > best )
			{
				best = g;
			}
			sum = 0.0f;
			n = 0;
		}
	}
	return best;
}

// A lock held at a held speed for six seconds, then the mean of a second:
// sideways acceleration (g, by the turn of the path), what each rear tyre
// drives with (N) and what the two front tyres carry (N).
static float steady( float kmh, int dir, float lock, float* inner, float* outer, float* front )
{
	const SimStateV1* s = sim_state();
	int32_t steer = (int32_t)( lock * 32767.0f ) * g_left * dir;
	for ( int t = 0; t < 2400; ++t )
	{
		hold( kmh, (int32_t)( ( t < 1600 ? (float)t / 1600.0f : 1.0f ) * (float)steer ) );
	}
	double in = 0.0, out = 0.0, load = 0.0, turn = 0.0, speed = 0.0;
	float from = course();
	for ( int t = 0; t < 400; ++t )
	{
		hold( kmh, steer );
		turn += turned_since( from );
		from = course();
		speed += s->speed;
		// A left turn (dir +1) has the right wheels outside: wheel 2 is the rear right.
		in += sim_tire_fx( dir > 0 ? 3u : 2u );
		out += sim_tire_fx( dir > 0 ? 2u : 3u );
		load += sim_tire_load( 0u ) + sim_tire_load( 1u );
	}
	*inner = (float)( in / 400.0 );
	*outer = (float)( out / 400.0 );
	*front = (float)( load / 400.0 );
	return (float)( fabs( turn ) * ( speed / 400.0 ) / G );
}

// The same lock held, then the foot off for half a second and the mean of
// the next quarter second: sideways acceleration (g) of the coasting car.
static float coasting( float kmh, int dir, float lock )
{
	const SimStateV1* s = sim_state();
	int32_t steer = (int32_t)( lock * 32767.0f ) * g_left * dir;
	for ( int t = 0; t < 2400; ++t )
	{
		hold( kmh, (int32_t)( ( t < 1600 ? (float)t / 1600.0f : 1.0f ) * (float)steer ) );
	}
	for ( int t = 0; t < 200; ++t )
	{
		pad_step( steer, 0u, 0u, 0u, 1 );
	}
	double turn = 0.0, speed = 0.0;
	float from = course();
	for ( int t = 0; t < 100; ++t )
	{
		pad_step( steer, 0u, 0u, 0u, 1 );
		turn += turned_since( from );
		from = course();
		speed += s->speed;
	}
	return (float)( fabs( turn ) * 4.0 * ( speed / 100.0 ) / G );
}

static void rear_puncture( void )
{
	printf( "8. a flat rear tyre\n" );
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	start( 0, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	for ( int t = 0; t < 200; ++t )
	{
		pad_step( 3000, 20000u, 0, 0u, 1 );
	}
	g_left = sim_state()->ang_vel[1] > 0.0f ? 1 : -1;

	// The lock wound on at 80 and 120 km/h, both ways: [0] to the left, which
	// leans on the rear right tyre, [1] to the right, which takes load off it.
	float best[2][2][2], spun[2][2][2], bar = 0.0f;
	for ( int v = 0; v < 2; ++v )
	{
		float kmh = v ? 120.0f : 80.0f;
		for ( int flat = 0; flat < 2; ++flat )
		{
			for ( int k = 0; k < 2; ++k )
			{
				rear_ready( kmh, flat );
				bar = sim_tire_pressure( 2 );
				best[v][flat][k] = wound( kmh, k ? -1 : 1, &spun[v][flat][k] );
			}
		}
		printf( "   cornering at %.0f km/h under power: %.2f g to the left and %.2f g to the right on four sound tyres, %.2f and %.2f g with the rear right at %.2f bar",
				kmh, best[v][0][0], best[v][0][1], best[v][1][0], best[v][1][1], bar );
		printf( spun[v][1][0] > 0.0f ? "; to the left it comes round at %.2f of the lock\n" : "\n", spun[v][1][0] );
	}
	CHECK( bar < 0.05f, "the rear right tyre is flat: %.2f bar", bar );
	CHECK( fabsf( best[1][0][0] / best[1][0][1] - 1.0f ) < 0.03f && fabsf( best[0][0][0] / best[0][0][1] - 1.0f ) < 0.03f, "sound tyres turn alike both ways" );
	for ( int v = 0; v < 2; ++v )
	{
		CHECK( best[v][1][0] < 0.92f * best[v][0][0] && best[v][1][0] > 0.60f * best[v][0][0],
			   "at %d km/h the turn that leans on the flat rear tyre loses grip and can still be driven: %.0f %% left", v ? 120 : 80, 100.0f * best[v][1][0] / best[v][0][0] );
		// The turn that takes the load off the flat tyre is quicker than on
		// four sound tyres while the car is driven, by 8 to 10 %. No tyre
		// grips more: the sound car drives through its inner rear wheel,
		// which pushes the nose out of the turn, and a flat inner tyre cannot
		// carry the drive, so the outer wheel does and pulls the nose in. The
		// front tyres limit this car and the rear ones have room. Known and
		// left to the balance work (docs/DRIVING-NEXT.md, open question 51);
		// the limit keeps it from growing.
		CHECK( best[v][1][1] > 0.95f * best[v][0][1] && best[v][1][1] < 1.12f * best[v][0][1],
			   "at %d km/h the other way the car is no more than 12 %% quicker than on sound tyres (known, question 51): %+.1f %%", v ? 120 : 80,
			   100.0f * ( best[v][1][1] / best[v][0][1] - 1.0f ) );
	}
	CHECK( spun[0][0][0] == 0.0f && spun[0][0][1] == 0.0f, "on sound tyres the car does not come round at 80 km/h with three quarters of the lock" );
	float g_power[2], in[2], out[2], front[2];
	for ( int flat = 0; flat < 2; ++flat )
	{
		rear_ready( 120.0f, flat );
		g_power[flat] = steady( 120.0f, -1, 0.18f, &in[flat], &out[flat], &front[flat] );
	}
	printf( "   the right turn at 0.18 of the lock: sound %.2f g, the inner rear wheel drives with %.0f N and the outer with %.0f N, front tyres carry %.0f N; "
			"flat %.2f g, %.0f and %.0f N, %.0f N\n",
			g_power[0], in[0], out[0], front[0], g_power[1], in[1], out[1], front[1] );
	CHECK( in[0] > out[0] + 500.0f && out[1] > in[1], "the cause: the sound car drives through its inner rear wheel, the flat inner tyre leaves the drive to the outer one" );
	CHECK( fabsf( front[1] / front[0] - 1.0f ) < 0.03f, "and not the load on the front tyres, which is the same: %.0f and %.0f N", front[0], front[1] );
	float coast[2] = { 0.0f, 0.0f };
	for ( int flat = 0; flat < 2; ++flat )
	{
		for ( int k = 0; k < 2; ++k )
		{
			rear_ready( 120.0f, flat );
			coast[flat] = fmaxf( coast[flat], coasting( 120.0f, -1, k ? 0.23f : 0.18f ) );
		}
	}
	printf( "   the same turn half a second after the foot came off (the better of 0.18 and 0.23 of the lock): %.2f g sound, %.2f g flat\n", coast[0], coast[1] );
	CHECK( coast[1] < 1.06f * coast[0], "coasting, where no wheel is driven, the flat tyre makes the car hardly quicker: %+.1f %%", 100.0f * ( coast[1] / coast[0] - 1.0f ) );

	// Full throttle for four seconds from 60 km/h, the heading held.
	rear_ready( 60.0f, 1 );
	g_yaw = 0.0f;
	float turned = 0.0f, lock = 0.0f;
	for ( int t = 0; t < 1600; ++t )
	{
		const SimStateV1* st = sim_state();
		g_yaw += st->ang_vel[1] / 400.0f;
		float want = -( 3.0f * g_yaw + 0.4f * st->ang_vel[1] );
		want = want > 0.5f ? 0.5f : ( want < -0.5f ? -0.5f : want );
		pad_step( (int32_t)( 32767.0f * want ) * g_left, 65535u, 0u, 0u, 0 );
		turned = fmaxf( turned, fabsf( g_yaw ) );
		lock = fmaxf( lock, fabsf( want ) );
	}
	printf( "   full throttle from 60 km/h for four seconds: %.0f km/h, the nose within %.1f degrees with %.0f %% of the lock\n", pad_kmh(), 57.3f * turned, 100.0f * lock );
	CHECK( pad_kmh() > 180.0f && turned < 0.06f && lock < 0.25f, "the car still pulls away on a flat rear tyre and can be held" );

	// Stops from 120 and 200 km/h with the heading held: 46 %% of the pedal,
	// and the pedal stamped. A stamped pedal locks the flat tyre and then the
	// other rear one, and the car comes round: that is what the brake help
	// of the game is for (worker/test/low-tyre-brake.test.js).
	float metres[2][2], nose[2][2];
	for ( int from = 0; from < 2; ++from )
	{
		for ( int full = 0; full < 2; ++full )
		{
			rear_ready( from ? 200.0f : 120.0f, 1 );
			g_yaw = 0.0f;
			metres[from][full] = nose[from][full] = 0.0f;
			for ( int t = 0; t < 4000 && pad_kmh() > 10.0f; ++t )
			{
				const SimStateV1* st = sim_state();
				g_yaw += st->ang_vel[1] / 400.0f;
				float want = -( 3.0f * g_yaw + 0.4f * st->ang_vel[1] );
				want = want > 0.5f ? 0.5f : ( want < -0.5f ? -0.5f : want );
				pad_step( (int32_t)( 32767.0f * want ) * g_left, 0, full ? 65535u : 30000u, 0u, 1 );
				nose[from][full] = fmaxf( nose[from][full], fabsf( g_yaw ) );
				metres[from][full] += st->speed / 400.0f;
			}
		}
		printf( "   a stop from %d km/h: %.1f m and the nose within %.1f degrees at 46 %% of the pedal, %.1f m and %.1f degrees with the pedal stamped\n",
				from ? 200 : 120, metres[from][0], 57.3f * nose[from][0], metres[from][1], 57.3f * nose[from][1] );
	}
	CHECK( nose[0][0] < 0.12f && nose[1][0] < 0.12f, "at 46 %% of the pedal the nose stays within 7 degrees (%.1f and %.1f)", 57.3f * nose[0][0], 57.3f * nose[1][0] );
}

int main( int argc, char** argv )
{
	int only = argc > 1 ? atoi( argv[1] ) : 0;
	if ( !only || only == 1 ) cornering();
	if ( !only || only == 2 ) stops();
	if ( !only || only == 3 ) rolling();
	if ( !only || only == 4 ) heat();
	if ( !only || only == 5 ) brakes();
	if ( !only || only == 6 ) standing();
	if ( !only || only == 7 ) puncture();
	if ( !only || only == 8 ) rear_puncture();
	printf( "%d checks, %d failed\n", g_checks, g_fail );
	return g_fail ? 1 : 0;
}

// The faults put into a copy of the kernel one at a time (package 3b, 30 December), and the first check that
// fails for each, in test_tyre2, in this program or in test_surface with bits 0, 2 and 3. 1 to 16 are those of
// the review of package 3, 17 to 22 those of its repair, 23 to 30 the eight its second check named (put in again here, by their names), 31 to 47 those of
// package 3b. All 47 are caught. Number 37 was not until the check of the rear tyres against the car alone was
// added to section 6: the front tyres stand near the reference load at the end of a stop, where the two load
// laws agree.
//
//  1 rejoin does nothing
//      test_tyre2_car: a rejoin keeps every layer and the pressures
//  2 t2 not hashed
//      test_tyre2: each of the twelve states of each tyre changes the hash
//  3 rolling radius not used
//      test_tyre2_car: the wheel rolls on the radius of its load and speed within 0.6 mm
//  4 growth not used
//      test_tyre2_car: the tyre grows 0.9 to 1.6 mm from 60 to 300 km/h: 0.06 mm
//  5 tyre spring ignores pressure and speed
//      test_tyre2_car: the tyre grows 0.9 to 1.6 mm from 60 to 300 km/h: -0.60 mm
//  6 rolling loss not used
//      test_tyre2_car: the hard tyre rolls further: -0.08 %
//  7 rain does not cool the tread
//      test_tyre2_car: water cools the tread: 0.5 C, and the bulk under it: 0.7 C
//  8 brake does not heat the gas
//      test_tyre2_car: the gas is warmer than the carcass that would otherwise heat it: 68.45 agai...
//  9 abrasive surface ignored
//      test_surface 13, part 3: the abrasive run-off heats a sliding tread more than the plain one
// 10 air and road swapped
//      test_tyre2_car: the gas is warmer than the carcass that would otherwise heat it: 72.81 agai...
// 11 ground not told to the tyre (floor, firm share)
//      test_surface 13, part 1: brakes on in gravel at 60 km/h: 0.75 to 0.95 g
// 12 old brake table
//      test_tyre2_car: no rear wheel passes 20 % of slip: 0.862 0.000 0.000
// 13 compound counted twice
//      test_tyre2_car: soft 1.0216 and hard 0.9766 of the medium (1.008 and 0.992; counted twice 1...
// 14 level missing in the kernel
//      test_tyre2_car: 80 km/h: 1.609 g (1.90 to 2.10)
// 15 tread zones not passed to brush
//      test_tyre2_car: rear slip angle per g is 0.66 to 0.86 of the tyre of version 2: 0.964
// 16 front and rear bytes swapped
//      test_tyre2: eight and two steps up: 1.820 / 2.050 bar
// 17 pit service keeps the old set
//      test_tyre2_car: after the service every layer of every tyre is at the blankets' 70 C
// 18 level not faded on a wet road
//      test_tyre2_car: soaked: 17.76 m, fronts 1.157 (20.5 to 25 m, under 1.10)
// 19 level on loose ground too
//      test_surface 13, part 1: brakes on in gravel at 60 km/h: 0.75 to 0.95 g
// 20 floor of the grip rule not applied
//      test_tyre2: state 0.6018 under the floor
// 21 standing car held by the old tyre
//      test_tyre2_car: the hold has the friction level and the load law of this tyre: 0.665 (1.33)
// 22 new set keeps the old pressure state
//      test_tyre2: minimum 0.000 / 0.000 bar
// 23 old load law in the brush
//      test_tyre2: 6,000 N: 1.502 against 1.45
// 24 no thermal loss
//      test_tyre2: an overdriven tyre goes off: 1.000
// 25 bristles not stiffened
//      test_tyre2: peak at 9.35 deg against 7.00
// 26 no flexing heat
//      test_tyre2_car: a rejoin keeps every layer and the pressures
// 27 set pressures lost at the stop
//      test_tyre2_car: at the pressures of the setup: 1.720 / 1.650 bar
// 28 dry brake map in the wet
//      test_tyre2_car: soaked: 30.66 m, fronts 0.970 (20.5 to 25 m, under 1.10)
// 29 sliding heat halved
//      test_tyre2: hottest zone 124 C
// 30 pressure not following the gas
//      test_tyre2: a tenth of the air is a tenth of the absolute pressure
// 31 brake torque not raised with the tyre
//      test_tyre2_car: a full pedal at 280 km/h: 3.81 g (4 to 4.5)
// 32 a leak that lets no air out
//      test_tyre2: a tenth of the air is a tenth of the absolute pressure
// 33 a flat tyre that keeps its grip
//      test_tyre2: from a quarter below the reference down, every step costs grip, answer and...
// 34 a flat tyre that keeps its spring
//      test_tyre2: without air: spring x 0.79, rolling loss x 5.7
// 35 a new set that keeps the leak
//      test_tyre2: eight and two steps up: 0.000 / 0.000 bar
// 36 thermal factor of version 2 in the hold
//      test_tyre2_car: a tyre below its window holds by its own thermal factor: hard over medium 1...
// 37 load law of version 2 in the hold
//      test_tyre2_car: rear tyres against the car alone: 1.294 (1.33), the load law of this tyre
// 38 the circuit's compounds ignored
//      test_tyre2: C3 to C4 +0.00 % (0.7 to 1.0), C4 to C5 +0.00 % (1.7 to 2.0)
// 39 the circuit's minimum pressure ignored
//      test_tyre2: a rough, hot circuit: C1 to C3 at 1.90 and 1.93 bar
// 40 the TYR1 chunk read and not used
//      test_tyre2: C1, C2, C3 as hard, medium, soft
// 41 the loss below 97 % of nominal back in
//      test_tyre2: grip --1.42 % per 0.2 bar (0.5 to 1.2)
// 42 a pressure step below the minimum taken
//      test_tyre2: the minimum is the lowest step of the setup; eight steps up at most
// 43 no skim: the furrow full at every speed
//      test_surface 13, part 1: gravel digs by the car's weight, not by the wheel load
// 44 no floor in the bed
//      test_surface 13, part 1: the floor ploughs only once the body is down in the rut, by at most a tenth...
// 45 wet paint does not know the speed
//      test_surface 13, part 1: wet paint loses nothing up to 70 km/h and a tenth at 200 km/h, by the paint...
// 46 sand digs as gravel
//      test_surface 13, part 1: rolling and digging beside the tyre's own loss: 0.25 of the weight in grave...
// 47 gravel passes two fifths of the drive again
//      test_surface 13, part 1: three tenths of a driving force move the car in gravel at speed, all of it...
//
// The repair of package 3b (30 December): five faults its review put in and no program noticed. Each has a
// check since, and each was put into a copy again; the unchanged copy passes.
// 48 the floor sees the body rise instead of sink (vehicle.c, the sign of the lowering handed to surface_drag)
//      test_surface, with and without bits 0, 2 and 3: the floor ploughs as the downforce lowers the body
// 49 the limit of the leak rate removed
//      test_tyre2: the fastest leak is half the air a second
// 50 the compound's flexing heat ignored
//      test_tyre2: the tyre flexes with its compound's own heat
// 51 the compound's bristle stiffness ignored
//      test_tyre2: and answers with its own bristle stiffness
// 52 every compound sheds hot rubber from C3's temperature
//      test_tyre2: and sheds hot rubber from its own temperature
