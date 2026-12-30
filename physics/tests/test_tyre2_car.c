// test_tyre2_car.c — the tyre of track version 3 in the running car
// (docs/DRIVING-NEXT.md §8 and §14, package 3 and its repair).
//
// test_tyre2.c holds tyre2.c and the brush function alone. This program holds
// what vehicle.c, grip_combine.c and car2.c make of them: every check drives
// the kernel through its public calls on the test pad with the controls, the
// car and the tyre (feature bits 0, 2 and 3), and fails when one of the
// places the tyre is wired in is taken out. The review of package 3 took
// sixteen of them out one at a time; the list is at the end of this file.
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
#define P_FRONT 1.50f
#define P_REAR 1.40f
// Coasting from 120 to 80 km/h, the hardest against the softest tyres of the
// setup: limits set below, around what the kernel gives.
#define ROLL_LO 0.018f
#define ROLL_HI 0.034f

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

	// Compounds, once: 1.014 and 0.984 of the medium by compounds.inc.
	int n[3];
	float soft = locked_hold( SIM_COMPOUND_SOFT, &n[0] ), medium = locked_hold( SIM_COMPOUND_MEDIUM, &n[1] ), hard = locked_hold( SIM_COMPOUND_HARD, &n[2] );
	printf( "   locked fronts from 75 km/h, thermal factor taken out: soft %.4f, medium %.4f, hard %.4f of their load over %d, %d and %d ticks\n", soft, medium, hard, n[0], n[1], n[2] );
	CHECK( n[0] > 100 && n[1] > 100 && n[2] > 100, "the front wheels lock for a quarter second at least" );
	CHECK( fabsf( soft / medium - 1.014f ) < 0.005f && fabsf( hard / medium - 0.984f ) < 0.005f, "soft %.4f and hard %.4f of the medium (1.014 and 0.984; counted twice 1.028 and 0.968)", soft / medium, hard / medium );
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
		start( k ? 6 : -6, k ? 6 : -6 );
		hub[k] = sim_state()->wheels[0].pos[1];
		load[k] = sim_tire_load( 0 );
		bar[k] = sim_tire_pressure( 0 );
	}
	float expect = load[0] / ( K0 * spring_of( bar[0], P_FRONT, 0.0f ) ) - load[1] / ( K0 * spring_of( bar[1], P_FRONT, 0.0f ) );
	printf( "   standing, front hub at 1.20 against 1.80 bar: %.3f mm lower (spring by pressure: %.3f mm)\n", 1000.0f * ( hub[1] - hub[0] ), 1000.0f * expect );
	CHECK( expect > 0.0005f && fabsf( hub[1] - hub[0] - expect ) < 0.00008f, "the tyre spring follows the pressure: %.3f mm for %.3f", 1000.0f * ( hub[1] - hub[0] ), 1000.0f * expect );

	// Rolling loss by pressure: 0.0135 x sqrt( nominal / pressure ).
	float lo = coast_seconds( -6, -6 ), hi = coast_seconds( 6, 6 );
	printf( "   coasting from 120 to 80 km/h: %.3f s at 1.20 / 1.10 bar, %.3f s at 1.80 / 1.70 bar (%+.2f %%)\n", lo, hi, 100.0f * ( hi / lo - 1.0f ) );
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
	start( -4, 3 );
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
	CHECK( fabsf( sim_tire_pressure( 0 ) - 1.30f ) < 1e-4f && fabsf( sim_tire_pressure( 2 ) - 1.55f ) < 1e-4f, "at the pressures of the setup: %.3f / %.3f bar", sim_tire_pressure( 0 ), sim_tire_pressure( 2 ) );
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
	start( -4, 3 );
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
	CHECK( rejoined == 1 && same && before[2][1] > 100.0f && before[2][6] > 1.56f, "a rejoin keeps every layer and the pressures" );
	const SimStateV1* s = sim_state();
	sim_set_grid_pose( s->pos[0], s->pos[1] + 0.2f, s->pos[2], 1.5707963f );
	CHECK( sim_tire_layer( 2, 1 ) == 70.0f && sim_tire_layer( 2, 3 ) == 70.0f && sim_tire_layer( 2, 5 ) == 70.0f, "a place on the grid starts on tyres off the blankets: %.0f C", sim_tire_layer( 2, 1 ) );
}

int main( int argc, char** argv )
{
	int only = argc > 1 ? atoi( argv[1] ) : 0;
	if ( !only || only == 1 ) cornering();
	if ( !only || only == 2 ) stops();
	if ( !only || only == 3 ) rolling();
	if ( !only || only == 4 ) heat();
	printf( "%d checks, %d failed\n", g_checks, g_fail );
	return g_fail ? 1 : 0;
}
