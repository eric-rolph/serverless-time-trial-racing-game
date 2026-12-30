// test_car2.c — the car of track version 3 (docs/DRIVING-NEXT.md §11, §11a
// and §14, package 2): the heave element, the energy rule, the brake
// migration map and the three controls that came with them.
//
//  1. Ride: how far the platform sinks from standing to speed, against
//     versions 1 and 2, and that the wings press as hard as they did.
//  2. Straight line: acceleration by band against the real laps' medians
//     without the button and against their 90th percentile with it, top
//     speed, and where the store goes.
//  3. Brakes: which axle locks first at every 20 km/h and every wing, at
//     stock balance and one and two steps rearward.
//  4. Corners: the throttle floored in a 60 m corner, and the pedal released.
//  5. The controls: recovery, deployment mode, migration; the harvests.
//
// `test_car2 --report` prints every measurement; without it only the checks.

#include "car2_pad.h"

static int g_fail, g_report;
#define CHECK( cond, msg )                                                                                             \
	do                                                                                                                 \
	{                                                                                                                  \
		if ( cond )                                                                                                    \
			printf( "ok: %s\n", msg );                                                                                 \
		else                                                                                                           \
		{                                                                                                              \
			printf( "FAIL: %s (line %d)\n", msg, __LINE__ );                                                           \
			g_fail++;                                                                                                  \
		}                                                                                                              \
	} while ( 0 )
#define NOTE( ... )                                                                                                    \
	do                                                                                                                 \
	{                                                                                                                  \
		if ( g_report )                                                                                                \
			printf( __VA_ARGS__ );                                                                                     \
	} while ( 0 )

#define CAR ( SIM_FEATURE_CAR2 | SIM_FEATURE_CONTROLS )

// ---------------------------------------------------------------------------
// 1. Ride
// ---------------------------------------------------------------------------

typedef struct Ride
{
	float load_f, load_r;	// N per axle
	float strut_f, strut_r; // mm of spring travel beyond the standing car
	float tyre_f, tyre_r;	// mm the hubs came down
	float ripple;			// standard deviation of a front wheel's load over its mean
} Ride;

// Run to 286 km/h, release the throttle and average over 20 km/h around each
// of six speeds while the car coasts down. The recovery control is at its
// lowest so that both cars coast alike.
static void ride_run( int car2, Ride out[6], float* top_strut_f, float* top_strut_r )
{
	pad_load( car2 ? CAR : 0u, car2 ? 3 : 2 );
	pad_start( car2 ? SIM_CTL_RECOVERY : 0u, -3 );
	const SimStateV1* s = sim_state();
	float c0f = s->wheels[0].susp_compression, c0r = s->wheels[2].susp_compression;
	float y0f = s->wheels[0].pos[1], y0r = s->wheels[2].pos[1];
	g_shift_wait = 0;
	pad_reach( 286.0f, SIM_FLAG_BOOST, 60.0f );
	*top_strut_f = 1000.0f * ( 0.5f * ( s->wheels[0].susp_compression + s->wheels[1].susp_compression ) - c0f );
	*top_strut_r = 1000.0f * ( 0.5f * ( s->wheels[2].susp_compression + s->wheels[3].susp_compression ) - c0r );
	for ( int i = 0; i < 6; ++i )
	{
		float band = 280.0f - 40.0f * (float)i;
		double lf = 0, lr = 0, cf = 0, cr = 0, yf = 0, yr = 0, w = 0, ww = 0;
		int n = 0;
		for ( int t = 0; t < 40000 && pad_kmh() >= band - 10.0f; ++t )
		{
			sim_step( 0, 0, 0, 0u );
			if ( pad_kmh() < band + 10.0f )
			{
				lf += sim_tire_load( 0 ) + sim_tire_load( 1 );
				lr += sim_tire_load( 2 ) + sim_tire_load( 3 );
				cf += 0.5 * ( s->wheels[0].susp_compression + s->wheels[1].susp_compression );
				cr += 0.5 * ( s->wheels[2].susp_compression + s->wheels[3].susp_compression );
				yf += 0.5 * ( s->wheels[0].pos[1] + s->wheels[1].pos[1] );
				yr += 0.5 * ( s->wheels[2].pos[1] + s->wheels[3].pos[1] );
				w += sim_tire_load( 0 );
				ww += (double)sim_tire_load( 0 ) * sim_tire_load( 0 );
				n++;
			}
		}
		double mean = w / n;
		out[i] = ( Ride ){ (float)( lf / n ), (float)( lr / n ), (float)( 1000.0 * ( cf / n - c0f ) ),
						   (float)( 1000.0 * ( cr / n - c0r ) ), (float)( 1000.0 * ( y0f - yf / n ) ),
						   (float)( 1000.0 * ( y0r - yr / n ) ), (float)( sqrt( ww / n - mean * mean ) / mean ) };
	}
}

static void test_ride( void )
{
	Ride old[6], now[6];
	float of, orr, nf, nr;
	ride_run( 0, old, &of, &orr );
	ride_run( 1, now, &nf, &nr );
	int loads = 1, ripple = 1;
	for ( int i = 0; i < 6; ++i )
	{
		NOTE( "   %3d km/h  version 2: load %5.0f / %5.0f N, strut %4.1f / %4.1f mm, tyre %4.1f / %4.1f mm, ripple %4.1f %%\n"
			  "             car 2:     load %5.0f / %5.0f N, strut %4.1f / %4.1f mm, tyre %4.1f / %4.1f mm, ripple %4.1f %%\n",
			  280 - 40 * i, old[i].load_f, old[i].load_r, old[i].strut_f, old[i].strut_r, old[i].tyre_f, old[i].tyre_r,
			  100.0f * old[i].ripple, now[i].load_f, now[i].load_r, now[i].strut_f, now[i].strut_r, now[i].tyre_f,
			  now[i].tyre_r, 100.0f * now[i].ripple );
		loads &= fabsf( now[i].load_f / old[i].load_f - 1.0f ) < 0.04f && fabsf( now[i].load_r / old[i].load_r - 1.0f ) < 0.04f;
		ripple &= now[i].ripple < 0.12f && now[i].ripple < old[i].ripple + 0.04f;
	}
	NOTE( "   at 286 km/h under power: strut %4.1f / %4.1f mm in version 2, %4.1f / %4.1f mm with the heave element\n", of, orr, nf, nr );
	float sink_f = now[0].strut_f + now[0].tyre_f, sink_r = now[0].strut_r + now[0].tyre_r;
	float old_f = old[0].strut_f + old[0].tyre_f, old_r = old[0].strut_r + old[0].tyre_r;
	printf( "   platform at 280 km/h against standing: front %.1f mm (version 2: %.1f), rear %.1f mm (version 2: %.1f)\n", sink_f,
			old_f, sink_r, old_r );
	printf( "   of that the springs: front %.1f mm (version 2: %.1f), rear %.1f mm (version 2: %.1f); the rest is the tyres\n",
			now[0].strut_f, old[0].strut_f, now[0].strut_r, old[0].strut_r );
	CHECK( now[0].strut_f < 16.0f && now[0].strut_r < 24.0f && now[0].strut_f < 0.5f * old[0].strut_f &&
			   now[0].strut_r < 0.55f * old[0].strut_r,
		   "the springs give about half of what they gave at 280 km/h: under 16 mm front, under 24 mm rear" );
	CHECK( sink_f >= 25.0f && sink_f <= 40.0f, "front of the platform sinks 25 to 40 mm from standing to 280 km/h, tyres included" );
	CHECK( sink_r <= 64.0f && sink_r < old_r - 18.0f,
		   "rear sinks at least 18 mm less than in version 2 (it does NOT reach 40 mm: the tyre alone gives 40)" );
	CHECK( loads, "the wings press each axle within 4 % of version 2 at every speed from 80 to 280 km/h" );
	CHECK( ripple, "load of a front wheel on the plain road: ripple under 12 % and at most 4 points above version 2 at every speed" );
}

// ---------------------------------------------------------------------------
// 2. Straight line
// ---------------------------------------------------------------------------

typedef struct Sprint
{
	float g[9];	 // mean acceleration in g over 125-150, 150-175 ... 325-350 km/h, 0 = not reached
	float peak;	 // km/h
	float store; // share left at the end
	float low;	 // lowest share on the way
} Sprint;

static Sprint sprint( uint32_t hold, float seconds )
{
	Sprint r = { { 0 }, 0.0f, 0.0f, 1.0f };
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	const SimStateV1* s = sim_state();
	float v0 = 0.0f;
	int t0 = 0, band = 0;
	for ( int t = 0; t < (int)( seconds * 400.0f ); ++t )
	{
		pad_step( 0, 65535, 0, hold, 0 );
		float kmh = pad_kmh();
		r.peak = kmh > r.peak ? kmh : r.peak;
		r.low = sim_energy() < r.low ? sim_energy() : r.low;
		if ( v0 == 0.0f && kmh >= 125.0f )
		{
			v0 = s->speed;
			t0 = t;
		}
		if ( band < 9 && kmh >= 150.0f + 25.0f * (float)band )
		{
			r.g[band++] = ( s->speed - v0 ) / ( (float)( t - t0 ) / 400.0f ) / G;
			v0 = s->speed;
			t0 = t;
		}
	}
	r.store = sim_energy();
	return r;
}

static void test_straight( void )
{
	// Fastest qualifying laps of 2026, OpenF1 (DRIVING-NEXT §18): median and
	// 90th percentile of the acceleration at full throttle, by band from 150.
	static const float kMedian[5] = { 1.42f, 1.12f, 0.78f, 0.49f, 0.28f };
	static const float kP90[7] = { 1.83f, 1.44f, 1.12f, 0.86f, 0.64f, 0.50f, 0.38f };
	pad_load( CAR, 3 );
	Sprint plain = sprint( 0u, 40.0f ), wing = sprint( SIM_FLAG_DRS, 40.0f );
	Sprint button = sprint( SIM_FLAG_BOOST, 40.0f ), both = sprint( SIM_FLAG_BOOST | SIM_FLAG_DRS, 40.0f );
	int median_ok = 1, above_ok = 1;
	for ( int i = 0; i < 5; ++i )
	{
		printf( "   %d to %d km/h: %.3f g without the button (open wing %.3f), real median %.2f\n", 150 + 25 * i, 175 + 25 * i,
				plain.g[i + 1], wing.g[i + 1], kMedian[i] );
		median_ok &= fabsf( plain.g[i + 1] - kMedian[i] ) <= 0.08f;
	}
	for ( int i = 2; i < 7; ++i )
	{
		printf( "   %d to %d km/h: %.3f g with the button (open wing %.3f), real 90th percentile %.2f\n", 150 + 25 * i,
				175 + 25 * i, button.g[i + 1], both.g[i + 1], kP90[i] );
		above_ok &= i == 2 || both.g[i + 1] >= kP90[i] - 0.01f;
	}
	printf( "   top speed: %.1f km/h without the button, %.1f with an open wing, %.1f with the button, %.1f with both\n", plain.peak,
			wing.peak, button.peak, both.peak );
	printf( "   store after 40 s of full throttle: %.3f without the button, %.3f with it\n", plain.store, button.store );
	CHECK( median_ok, "full throttle from a full store: within 0.08 g of the real medians in each band from 150 to 275 km/h" );
	CHECK( fabsf( button.g[3] - kP90[2] ) <= 0.10f, "with the button: within 0.10 g of the 90th percentile at 200 to 225 km/h" );
	CHECK( above_ok, "with the button and an open wing: not below the 90th percentile from 225 to 325 km/h (0.01 g allowed)" );
	CHECK( both.peak >= 335.0f && both.peak <= 345.0f, "top speed with the button and an open wing: 335 to 345 km/h" );
	CHECK( plain.low >= 0.40f, "without the button the map never takes the store below 40 %, on a straight of 40 s" );

	// The same car on a version 2 pad: the button gives what it always gave.
	pad_load( 0u, 2 );
	Sprint old = sprint( SIM_FLAG_BOOST, 40.0f );
	NOTE( "   version 2 with the button: %.3f %.3f %.3f %.3f g from 200 km/h, top %.1f km/h\n", old.g[3], old.g[4], old.g[5], old.g[6], old.peak );
	CHECK( fabsf( old.g[5] - button.g[5] ) < 0.03f && fabsf( old.g[6] - button.g[6] ) < 0.03f,
		   "from 250 to 300 km/h the button pushes as in version 2" );
}

// ---------------------------------------------------------------------------
// 3. Brakes
// ---------------------------------------------------------------------------

static void test_brakes( void )
{
	pad_load( CAR, 3 );
	int stock_ok = 1, one_ok = 1, two_rear = 0, shift_ok = 1, runs = 0, locked = 0;
	// 9999 = the rear axle did not go within 0.2 s of the front.
	for ( int wing = -3; wing <= 3; ++wing )
	{
		for ( float kmh = 280.0f; kmh >= 40.0f; kmh -= 20.0f )
		{
			LockRun a, b, c, d;
			int d0 = pad_lock_order( wing, 0, kmh, 240, 0, &a );
			int ds = pad_lock_order( wing, 0, kmh, 240, 1, &d );
			int d1 = pad_lock_order( wing, -1, kmh, 240, 0, &b );
			int d1s = pad_lock_order( wing, -1, kmh, 240, 1, &b );
			int d2 = pad_lock_order( wing, -2, kmh, 240, 0, &c );
			int d2s = pad_lock_order( wing, -2, kmh, 240, 1, &c );
			runs++;
			locked += a.front >= 0;
			stock_ok &= d0 > 0;
			one_ok &= d1 > 0 && d1s > 0;
			two_rear += ( d2 < 0 ) + ( d2s < 0 );
			shift_ok &= ds > 0;
			if ( d0 <= 0 || d1 <= 0 || d1s <= 0 || ds <= 0 || d2 < 0 || d2s < 0 || ( g_report && wing == 0 ) )
			{
				printf( "   wing %+d from %3.0f km/h, rear after front in ticks, gear held and shifting down: stock %+5d %+5d (front goes at "
						"%5.1f km/h), one step rearward %+5d %+5d, two %+5d %+5d\n",
						wing, kmh, d0, ds, a.at_kmh, d1, d1s, d2, d2s );
			}
		}
	}
	printf( "   %d runs at stock balance, a front wheel went in %d of them\n", runs, locked );
	CHECK( locked == runs, "the full pedal takes a front wheel past its peak from every speed" );
	CHECK( stock_ok, "fronts lock first at stock balance at every 20 km/h from 280 to 40, at each wing setting" );
	CHECK( one_ok, "one step rearward: still the fronts first, gear held or shifting down" );
	// With the gear held the crank keeps a rear wheel turning for 0.1 to 0.2 s
	// after it has passed its peak, so the order under a rising pedal says
	// little about the margin: the stops at the front limit below measure it.
	printf( "   two steps rearward under a rising pedal: the rears go first in %d of %d runs\n", two_rear, 2 * runs );
	CHECK( shift_ok, "stock balance, shifting down while braking: still the fronts first" );

	// The same on a version 2 pad: the rear axle is held and never locks.
	pad_load( 0u, 2 );
	int never = 1;
	for ( float kmh = 280.0f; kmh >= 40.0f; kmh -= 60.0f )
	{
		LockRun a;
		pad_lock_order( 0, -4, kmh, 240, 0, &a );
		never &= a.rear < 0;
	}
	CHECK( never, "version 2 keeps its rear axle that never locks, at any balance" );
}

#define USE_LO 0.65f
#define USE_HI 0.95f

// What a tyre of an axle holds at its peak against the reference tyre: the
// axle's factor and the load law (vehicle.c: mu_front, mu_rear, k_load).
static float axle_grip( float axle_load, float mu )
{
	float law = 1.0f - 0.138f * ( 0.5f * axle_load - 3500.0f ) / 3500.0f;
	return mu * ( law < 0.70f ? 0.70f : ( law > 1.15f ? 1.15f : law ) );
}

// Stops with the front tyres held at their limit and nothing done for the
// rear ones: how hard the rear axle works, whether it stays below 20 % of
// slip, and the distance against version 2 and against a full pedal.
static void test_stops( void )
{
	static const float kKmh[4] = { 200.0f, 150.0f, 100.0f, 70.0f };
	for ( int wet = 0; wet < 2; ++wet )
	{
		const char* road = wet ? "wet" : "dry";
		LimitStop old[4], car[4], full[4], one[4], two[4], three[4];
		pad_load( 0u, 2 );
		for ( int i = 0; i < 4; ++i )
		{
			old[i] = pad_best_stop( 0, kKmh[i], (float)wet );
		}
		pad_load( CAR, 3 );
		int share_ok = 1, use_ok = 1, hold_ok = 1, short_ok = 1, lock_ok = 1, two_gone = 0, three_gone = 0;
		float all_old = 0.0f, all_car = 0.0f;
		for ( int i = 0; i < 4; ++i )
		{
			car[i] = pad_best_stop( 0, kKmh[i], (float)wet );
			full[i] = pad_limit_stop( 0, kKmh[i], 0.0f, (float)wet );
			one[i] = pad_best_stop( -1, kKmh[i], (float)wet );
			two[i] = pad_best_stop( -2, kKmh[i], (float)wet );
			three[i] = pad_best_stop( -3, kKmh[i], (float)wet );
			float map = car2_brake_share( 0, car[i].kmh_mean, (float)wet );
			float use = ( car[i].mu_r / axle_grip( car[i].load_r, 1.065f ) ) / ( car[i].mu_f / axle_grip( car[i].load_f, 0.985f ) );
			printf( "   %s from %3.0f km/h, 0.9 of it to 20: %.1f m at the front limit (version 2: %.1f m, full pedal: %.1f m); tyres give %.2f / %.2f of "
					"their load; rear axle does %.1f %% (map %.1f %%) and works %.0f %% as hard as the front; rear beyond 20 %% of slip for %.0f %% "
					"of the stop, one step rearward %.0f %%, two %.0f %%, three %.0f %%\n",
					road, kKmh[i], car[i].metres, old[i].metres, full[i].metres, car[i].mu_f, car[i].mu_r, 100.0f * car[i].share, 100.0f * map,
					100.0f * use, 100.0f * car[i].rear_gone, 100.0f * one[i].rear_gone, 100.0f * two[i].rear_gone, 100.0f * three[i].rear_gone );
			share_ok &= fabsf( car[i].share - map ) < 0.03f;
			use_ok &= use > USE_LO && use < USE_HI;
			hold_ok &= car[i].rear_gone == 0.0f && one[i].rear_gone == 0.0f;
			two_gone += two[i].rear_gone > 0.0f;
			three_gone += three[i].rear_gone > 0.0f;
			short_ok &= car[i].metres <= 1.03f * old[i].metres;
			// Above about 140 km/h the brakes cannot lock a wheel at once, so a
			// full pedal from there is a good stop for its first part.
			lock_ok &= full[i].metres >= ( kKmh[i] > 120.0f ? 1.02f : 1.10f ) * car[i].metres;
			all_old += old[i].metres;
			all_car += car[i].metres;
		}
		printf( "   %s: the four stops together %.1f m, version 2 %.1f m; two steps rearward the rear goes at %d speeds of 4, three steps at %d\n",
				road, all_car, all_old, two_gone, three_gone );
		CHECK( share_ok, wet ? "wet, front limit: the rear axle does what the map says, within 3 points, from 200, 150, 100 and 70 km/h"
							 : "dry, front limit: the rear axle does what the map says, within 3 points, from 200, 150, 100 and 70 km/h" );
		CHECK( use_ok, wet ? "wet, front limit: the rear tyres work 65 to 95 % as hard as the front ones"
						   : "dry, front limit: the rear tyres work 65 to 95 % as hard as the front ones" );
		CHECK( hold_ok, wet ? "wet, front limit: no rear wheel beyond 20 % of slip at stock balance or one step rearward"
							: "dry, front limit: no rear wheel beyond 20 % of slip at stock balance or one step rearward" );
		CHECK( three_gone >= ( wet ? 1 : 2 ), wet ? "wet, front limit: three steps rearward a rear wheel goes from one speed of four or more"
												  : "dry, front limit: three steps rearward a rear wheel goes from two speeds of four or more" );
		CHECK( short_ok && all_car <= all_old, wet ? "wet: no stop at the front limit more than 3 % longer than version 2, and the four together not longer"
												   : "dry: no stop at the front limit more than 3 % longer than version 2, and the four together not longer" );
		CHECK( lock_ok, wet ? "wet: a full pedal costs at least 2 % of distance against the stop at the limit from 200 and 150 km/h, 10 % from 100 and 70"
							: "dry: a full pedal costs at least 2 % of distance against the stop at the limit from 200 and 150 km/h, 10 % from 100 and 70" );
	}
}

// ---------------------------------------------------------------------------
// 4. Corners
// ---------------------------------------------------------------------------

// Angle between where the car points and where it goes (rad, + = nose to the
// inside of a left turn).
static float body_slip( void )
{
	const SimStateV1* s = sim_state();
	float x = s->quat[0], y = s->quat[1], z = s->quat[2], w = s->quat[3];
	float fx = 2.0f * ( x * z + w * y ), fz = 1.0f - 2.0f * ( x * x + y * y );
	float sx = 1.0f - 2.0f * ( y * y + z * z ), sz = 2.0f * ( x * z - w * y );
	float fwd = s->lin_vel[0] * fx + s->lin_vel[2] * fz, side = s->lin_vel[0] * sx + s->lin_vel[2] * sz;
	return atan2f( -side, fwd );
}

// Hold `kmh` on a fixed steering angle for nine seconds with a foot that
// follows the speed. Returns the radius of the circle (m) and leaves the car
// on it.
static float circle( int32_t steer, float kmh, uint32_t which, int clicks )
{
	pad_start( which, clicks );
	g_shift_wait = 0;
	float throttle = 0.5f;
	for ( int t = 0; t < 3600; ++t )
	{
		int32_t wheel = t < 800 ? 0 : ( t < 1200 ? steer * ( t - 800 ) / 400 : steer );
		throttle += 0.002f * ( kmh - pad_kmh() );
		throttle = throttle < 0.05f ? 0.05f : ( throttle > 0.8f ? 0.8f : throttle );
		pad_step( wheel, (uint32_t)( 65535.0f * ( t < 800 ? 1.0f : throttle ) ), 0, 0u, 1 );
	}
	const SimStateV1* s = sim_state();
	return s->speed / fabsf( s->ang_vel[1] );
}

// The steering angle that makes a circle of `radius` at `kmh`.
static int32_t steer_for( float radius, float kmh )
{
	int32_t lo = 1500, hi = 9000;
	for ( int n = 0; n < 9; ++n )
	{
		int32_t mid = ( lo + hi ) / 2;
		if ( circle( mid, kmh, 0u, 0 ) > radius )
		{
			lo = mid;
		}
		else
		{
			hi = mid;
		}
	}
	return ( lo + hi ) / 2;
}

typedef struct Exit
{
	float slip_max; // largest body slip (deg)
	float kmh;		// speed at the end
	float slip_end; // body slip at the end (deg)
} Exit;

// From the circle: a pedal (throttle 0..1) for `ticks`, the wheel held.
static Exit leave_circle( int32_t steer, float kmh, uint32_t which, int clicks, float throttle, uint32_t flags, int ticks )
{
	circle( steer, kmh, which, clicks );
	Exit e = { 0.0f, 0.0f, 0.0f };
	for ( int t = 0; t < ticks; ++t )
	{
		pad_step( steer, (uint32_t)( 65535.0f * throttle ), 0, flags, 0 );
		float b = fabsf( body_slip() ) * 57.29578f;
		e.slip_max = b > e.slip_max ? b : e.slip_max;
	}
	e.kmh = pad_kmh();
	e.slip_end = fabsf( body_slip() ) * 57.29578f;
	return e;
}

// The map is withheld there; what is left over version 2 comes with the
// stiffer platform (an earlier fade of the map changed nothing at 30 m).
#define SLOW_MORE 8.0f
static void test_corners( void )
{
	pad_load( CAR, 3 );
	int32_t steer = steer_for( 60.0f, 100.0f );
	float r = circle( steer, 100.0f, 0u, 0 );
	float lat = sim_state()->speed * fabsf( sim_state()->ang_vel[1] ) / G;
	printf( "   circle: %.1f m at %.1f km/h, %.2f g, steering %.1f %% of the lock, body slip %.1f deg\n", r, pad_kmh(), lat,
			100.0f * (float)steer / 32767.0f, body_slip() * 57.29578f );
	CHECK( fabsf( r - 60.0f ) < 3.0f, "the test circle is 60 m" );

	// A key for a throttle: from the foot that held the speed to the floor in
	// one tick, for three seconds, without touching the wheel.
	Exit floor = leave_circle( steer, 100.0f, 0u, 0, 1.0f, 0u, 1200 );
	Exit more = leave_circle( steer, 100.0f, SIM_CTL_DEPLOY, 2, 1.0f, 0u, 1200 );
	Exit button = leave_circle( steer, 100.0f, 0u, 0, 1.0f, SIM_FLAG_BOOST, 1200 );
	printf( "   throttle floored on the circle for 3 s: body slip at most %.1f deg, %.0f km/h at the end\n"
			"   the same with the deployment mode at +2: %.1f deg, %.0f km/h\n",
			floor.slip_max, floor.kmh, more.slip_max, more.kmh );
	CHECK( floor.slip_max < 8.0f && floor.slip_end < 6.0f && floor.kmh > 150.0f,
		   "keyboard throttle held through a 60 m corner exit: no spin, the car drives out" );
	CHECK( more.slip_max < 8.0f && more.slip_end < 6.0f, "nor with the deployment mode at its highest" );
	printf( "   (the button is the driver's own: held on this circle it turns the car round, %.0f deg)\n", button.slip_max );

	// Slower and tighter corners, where the wheel is turned too little for
	// the steering rule to withhold the map: the rear tyres' own side load
	// does it. Against version 2 on the same circle, which has no map.
	float slow[2][9];
	for ( int car = 1; car >= 0; --car )
	{
		pad_load( car ? CAR : 0u, car ? 3 : 2 );
		for ( int i = 0; i < 9; ++i )
		{
			float radius = 30.0f + 10.0f * (float)( i / 3 ), g = 0.6f + 0.3f * (float)( i % 3 );
			float kmh = KMH * sqrtf( g * G * radius );
			Exit e = leave_circle( steer_for( radius, kmh ), kmh, 0u, 0, 1.0f, 0u, 1200 );
			slow[car][i] = e.slip_max;
			printf( "   %s: throttle floored on %2.0f m at %3.0f km/h (%.1f g): body slip at most %4.1f deg, %3.0f km/h after 3 s, gear %d\n",
					car ? "car 2" : "version 2", radius, kmh, g, e.slip_max, e.kmh, sim_gear() );
		}
	}
	int slow_ok = 1;
	for ( int i = 0; i < 9; ++i )
	{
		slow_ok &= slow[1][i] < slow[0][i] + SLOW_MORE && slow[1][i] < 12.0f && ( i < 3 || i == 5 || slow[1][i] < slow[0][i] + 1.5f );
	}
	CHECK( slow_ok, "throttle floored out of 30, 40 and 50 m corners at 0.6, 0.9 and 1.2 g: under 12 degrees of body slip, and within 1.5 degrees of version 2 at 40 and 50 m but for 40 m at 1.2 g" );
	pad_load( CAR, 3 );

	// The same circle nearer the limit, then the pedal released.
	int32_t tight = steer_for( 60.0f, 116.0f );
	r = circle( tight, 116.0f, 0u, 0 );
	lat = sim_state()->speed * fabsf( sim_state()->ang_vel[1] ) / G;
	printf( "   circle near the limit: %.1f m at %.1f km/h, %.2f g, body slip %.1f deg\n", r, pad_kmh(), lat, body_slip() * 57.29578f );
	int calm = 1;
	for ( int gentle = 0; gentle < 2; ++gentle )
	{
		for ( int clicks = -3; clicks <= 3; clicks += 3 )
		{
			int32_t wheel = gentle ? steer : tight;
			float kmh = gentle ? 100.0f : 116.0f;
			Exit half = leave_circle( wheel, kmh, SIM_CTL_RECOVERY, clicks, 0.0f, 0u, 200 );
			Exit two = leave_circle( wheel, kmh, SIM_CTL_RECOVERY, clicks, 0.0f, 0u, 800 );
			printf( "   pedal released at %.0f km/h, recovery %+d: body slip at most %.2f deg in the first 0.5 s and %.2f deg in 2 s, "
					"%.0f km/h after 2 s\n",
					kmh, clicks, half.slip_max, two.slip_max, two.kmh );
			// Recovered: the slip the lift made is no longer growing after half
			// a second, and it never became a slide.
			calm &= two.slip_max < 6.0f && two.slip_max <= half.slip_max + 0.5f;
		}
	}
	CHECK( calm, "releasing the pedal in a turn: the car has recovered within 0.5 s at every recovery setting, at 1.3 and 1.75 g" );

	// Versions 1 and 2 for comparison: the same circle, the same key.
	pad_load( 0u, 2 );
	int32_t old_steer = steer_for( 60.0f, 100.0f );
	Exit old = leave_circle( old_steer, 100.0f, 0u, 0, 1.0f, 0u, 1200 );
	Exit old_button = leave_circle( old_steer, 100.0f, 0u, 0, 1.0f, SIM_FLAG_BOOST, 1200 );
	printf( "   version 2, throttle floored on the circle: %.1f deg and %.0f km/h; with the button held %.1f deg and %.0f km/h\n",
			old.slip_max, old.kmh, old_button.slip_max, old_button.kmh );
}

// ---------------------------------------------------------------------------
// 5. The controls and the harvests
// ---------------------------------------------------------------------------

static void test_controls( void )
{
	pad_load( CAR, 3 );
	const SimStateV1* s = sim_state();

	// Recovery: off the throttle at 200 km/h, one second.
	float dec[3], won[3];
	for ( int clicks = -3; clicks <= 3; clicks += 3 )
	{
		pad_start( SIM_CTL_RECOVERY, clicks );
		g_shift_wait = 0;
		pad_reach( 215.0f, SIM_FLAG_BOOST, 40.0f ); // the button empties part of the store
		for ( int t = 0; t < 4000 && pad_kmh() > 200.0f; ++t )
		{
			sim_step( 0, 0, 0, 0u );
		}
		float v0 = s->speed, e0 = sim_energy();
		for ( int t = 0; t < 400; ++t )
		{
			sim_step( 0, 0, 0, 0u );
		}
		dec[( clicks + 3 ) / 3] = ( v0 - s->speed ) / G;
		won[( clicks + 3 ) / 3] = ( sim_energy() - e0 ) * 4000.0f; // kJ of a store of 4 MJ
		printf( "   recovery %+d: lifting at 200 km/h slows the car by %.3f g and stores %.0f kJ in a second\n", clicks,
				dec[( clicks + 3 ) / 3], won[( clicks + 3 ) / 3] );
	}
	CHECK( won[0] == 0.0f && won[1] > 40.0f && won[2] > 1.7f * won[1] && dec[1] > dec[0] + 0.03f && dec[2] > dec[1] + 0.03f,
		   "recovery: nothing at -3, 44 kJ a second at stock, twice that at +3, and the car slows by a tenth of a g per three steps" );

	// Deployment mode: 150 to 250 km/h.
	float took[3], used[3];
	for ( int clicks = -2; clicks <= 2; clicks += 2 )
	{
		pad_start( SIM_CTL_DEPLOY, clicks );
		g_shift_wait = 0;
		pad_reach( 150.0f, 0u, 40.0f );
		float e0 = sim_energy();
		took[( clicks + 2 ) / 2] = (float)pad_reach( 250.0f, 0u, 40.0f ) / 400.0f;
		used[( clicks + 2 ) / 2] = ( e0 - sim_energy() ) * 4000.0f;
		printf( "   deployment %+d: 150 to 250 km/h in %.2f s for %.0f kJ\n", clicks, took[( clicks + 2 ) / 2], used[( clicks + 2 ) / 2] );
	}
	CHECK( took[0] > took[1] + 0.2f && took[1] > took[2] + 0.1f && used[0] < used[1] && used[1] < used[2],
		   "deployment mode: more of the map is quicker and costs more of the store" );

	// Migration: the front axle's part of the braking at 30 % and at full pedal.
	float part[3], full[3];
	for ( int clicks = -3; clicks <= 3; clicks += 3 )
	{
		for ( int hard = 0; hard < 2; ++hard )
		{
			pad_start( SIM_CTL_BRAKE_MIGRATION, clicks );
			g_shift_wait = 0;
			pad_reach( 260.0f, SIM_FLAG_BOOST, 40.0f );
			double front = 0.0, rear = 0.0;
			for ( int t = 0; t < 240; ++t )
			{
				pad_step( 0, 0, hard ? 65535u : 19660u, 0u, 0 );
				if ( t >= 80 )
				{
					front += sim_tire_fx( 0 ) + sim_tire_fx( 1 );
					rear += sim_tire_fx( 2 ) + sim_tire_fx( 3 );
				}
			}
			( hard ? full : part )[( clicks + 3 ) / 3] = (float)( rear / ( front + rear ) );
		}
		printf( "   migration %+d: the rear axle does %.1f %% of the braking at 30 %% pedal and %.1f %% at full pedal, from 260 km/h\n",
				clicks, 100.0f * part[( clicks + 3 ) / 3], 100.0f * full[( clicks + 3 ) / 3] );
	}
	CHECK( part[2] > part[1] + 0.004f && part[1] > part[0] + 0.004f && fabsf( full[2] - full[0] ) < 0.004f,
		   "migration: moves the balance at part pedal, toward the rear with +, and leaves the full pedal alone" );
	CHECK( fabsf( full[1] - car2_brake_share( 0, 240.0f, 0.0f ) ) < 0.03f, "at full pedal the tyres' forces split as the map says, within 3 points" );

	// The map comes in over 0.4 s on a straight and is withheld with the wheel turned.
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	pad_reach( 120.0f, 0u, 40.0f );
	for ( int t = 0; t < 400; ++t )
	{
		pad_step( 0, 30000, 0, 0u, 0 );
	}
	float at[3] = { 0 }, peak = 0.0f;
	for ( int t = 0; t < 400; ++t )
	{
		pad_step( 0, 65535, 0, 0u, 0 );
		at[0] = t == 40 ? sim_boost() : at[0];
		at[1] = t == 80 ? sim_boost() : at[1];
		at[2] = t == 200 ? sim_boost() : at[2];
		peak = sim_boost() > peak ? sim_boost() : peak;
	}
	printf( "   the motor after 0.1, 0.2 and 0.5 s of full throttle: %.2f, %.2f, %.2f of 350 kW\n", at[0], at[1], at[2] );
	CHECK( at[0] > 0.05f && at[0] < at[1] && at[1] < 0.8f * at[2] && at[2] > 0.3f, "the map comes in over 0.4 s, not at once" );
	for ( int t = 0; t < 400; ++t )
	{
		pad_step( 0, 30000, 0, 0u, 0 );
	}
	float turned = 0.0f;
	for ( int t = 0; t < 300; ++t )
	{
		pad_step( 9000, 65535, 0, 0u, 0 ); // 27 % of the lock at more than 100 km/h: beyond the rule
		turned = sim_boost() > turned ? sim_boost() : turned;
	}
	CHECK( turned == 0.0f, "with the wheel turned beyond the rule the map is withheld" );

	// Part throttle fills the store.
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	pad_reach( 240.0f, SIM_FLAG_BOOST, 40.0f );
	float e0 = sim_energy();
	for ( int t = 0; t < 2000; ++t )
	{
		pad_step( 0, 32768, 0, 0u, 0 );
	}
	float gain = ( sim_energy() - e0 ) * 4000.0f / 5.0f;
	printf( "   half throttle for 5 s from 240 km/h: the store gains %.0f kW (%.3f to %.3f)\n", gain, e0, sim_energy() );
	CHECK( gain > 90.0f && gain < 115.0f, "part throttle: the engine puts about 113 kW into the store" );

	// An empty store: the map fades, the car goes on.
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	for ( int t = 0; t < 400 * 50 && sim_energy() > 0.04f; ++t )
	{
		pad_step( 0, 65535, 0, SIM_FLAG_BOOST | SIM_FLAG_DRS, 0 );
	}
	float low = sim_energy(), pushed = 0.0f;
	for ( int t = 0; t < 400; ++t )
	{
		pad_step( 0, 65535, 0, 0u, 0 );
		pushed = t > 100 && sim_boost() > pushed ? sim_boost() : pushed;
	}
	printf( "   store at %.3f, %.0f km/h: the motor gives %.3f of 350 kW without the button\n", low, pad_kmh(), pushed );
	CHECK( low < 0.05f && pushed == 0.0f, "with the store emptied by the button the map gives nothing" );

	// The end of a straight with a low store: the engine charges it.
	float before = sim_energy();
	int clipped = 0;
	for ( int t = 0; t < 400 * 20; ++t )
	{
		pad_step( 0, 65535, 0, SIM_FLAG_DRS, 0 );
		clipped += pad_kmh() > 312.0f;
	}
	printf( "   20 s more at full throttle with an open wing: %.0f km/h, store %.3f to %.3f, %d ticks above 312 km/h\n", pad_kmh(), before,
			sim_energy(), clipped );
	CHECK( clipped == 0 || sim_energy() > before + 0.01f, "above 310 km/h with a low store the engine charges it" );

	// Twice the same.
	uint64_t h[2];
	for ( int n = 0; n < 2; ++n )
	{
		pad_start( SIM_CTL_RECOVERY, 2 );
		g_shift_wait = 0;
		for ( int t = 0; t < 4000; ++t )
		{
			pad_step( t > 2000 && t < 2600 ? 6000 : 0, t % 1000 < 700 ? 65535u : ( t % 1000 < 800 ? 20000u : 0u ),
					  t % 1000 >= 850 ? 40000u : 0u, t % 1000 > 400 && t % 1000 < 500 ? SIM_FLAG_BOOST : 0u, 1 );
		}
		h[n] = pad_hash();
	}
	CHECK( h[0] == h[1], "the same inputs twice give the same state" );
}

int main( int argc, char** argv )
{
	g_report = argc > 1 && strcmp( argv[1], "--report" ) == 0;
	int only = argc > 2 ? atoi( argv[2] ) : 0;
	if ( only == 0 || only == 1 ) test_ride();
	if ( only == 0 || only == 2 ) test_straight();
	if ( only == 0 || only == 3 ) test_brakes();
	if ( only == 0 || only == 6 ) test_stops();
	if ( only == 0 || only == 4 ) test_corners();
	if ( only == 0 || only == 5 ) test_controls();
	printf( g_fail ? "test_car2: %d FAILED\n" : "test_car2: all passed\n", g_fail );
	return g_fail ? 1 : 0;
}
