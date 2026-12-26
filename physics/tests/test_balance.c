// test_balance.c — what a driver can count on (docs/DYNAMICS.md).
//
//   1. steering on a trailing throttle never spins the car: 14 cases from 70 to
//      240 km/h, each held for 6 s
//   2. lifting, full power and braking in a corner do not either
//   3. a good foot beats a flat one, downforce brakes with more than 3 g, and an
//      upshift in a corner does not kick the tail out
//   4. tyre wear is off unless asked for, compounds rank soft, medium, hard
//   5. the wing and the battery obey zone, pedals and charge
//   6. track limits: one long excursion or three short ones
//   7. random hits at 100-300 km/h: nothing passes through a wall or takes off
//
// Everything runs through the public API on a very wide flat oval.

#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_failures = 0;

#define CHECK( cond, msg )                                                                                              \
	do                                                                                                                 \
	{                                                                                                                  \
		if ( !( cond ) )                                                                                              \
		{                                                                                                              \
			fprintf( stderr, "FAIL: %s (line %d)\n", msg, __LINE__ );                                                \
			g_failures++;                                                                                              \
		}                                                                                                              \
		else                                                                                                           \
		{                                                                                                              \
			printf( "ok: %s\n", msg );                                                                                 \
		}                                                                                                              \
	} while ( 0 )

#define HZ 400
#define KMH 3.6f
#define RAD 57.29578f
#define PI 3.14159265f

// --------------------------------------------------------------------- track
static uint8_t* g_blob;
static size_t g_at;

static void put( const void* p, size_t n )
{
	memcpy( g_blob + g_at, p, n );
	g_at += n;
}
static void put_u32( uint32_t v )
{
	put( &v, 4 );
}
static void put_u16( uint16_t v )
{
	put( &v, 2 );
}
static void put_f32( float v )
{
	put( &v, 4 );
}

// TRK1 v2: two straights and two half circles on level ground, LAND x LAND
// squares of it. A real verge falls 1.2 m to the ground beside it.
#define LAND 40u
static void load_oval( float straight, float radius, float width, float ground )
{
	const float ds = 2.5f;
	uint32_t ns = (uint32_t)( straight / ds ), na = (uint32_t)( PI * radius / ds ), n = 2u * ( ns + na );
	g_blob = malloc( 28 + 40 * (size_t)n + 12 + 12 * ( LAND + 1 ) * ( LAND + 1 ) + 24 * LAND * LAND + 16 );
	g_at = 0;
	put_u32( 0x4b525453u );
	put_u16( 2 );
	put_u16( 3 );
	put_u32( 1 );
	put_u32( 0 );
	put_u32( n );
	put_u32( ( LAND + 1 ) * ( LAND + 1 ) );
	put_u32( 2 * LAND * LAND );
	for ( uint32_t i = 0; i < n; ++i )
	{
		float x, z, tx, tz;
		uint32_t k = i % ( ns + na );
		float flip = i < ns + na ? 1.0f : -1.0f;
		if ( k < ns )
		{
			x = -radius;
			z = (float)k * ds - 0.5f * straight;
			tx = 0.0f;
			tz = 1.0f;
		}
		else
		{
			float a = PI * (float)( k - ns ) / (float)na;
			x = -radius * cosf( a );
			z = 0.5f * straight + radius * sinf( a );
			tx = sinf( a );
			tz = cosf( a );
		}
		put_f32( flip * x );
		put_f32( 0.0f );
		put_f32( flip * z );
		put_f32( 0.0f );
		put_f32( 1.0f );
		put_f32( 0.0f );
		put_f32( flip * tx );
		put_f32( 0.0f );
		put_f32( flip * tz );
		put_f32( width );
	}
	for ( uint32_t c = 1; c <= 3u; ++c )
	{
		put_u32( c * n / 4u );
	}
	const float b = 0.5f * straight + 2.0f * radius + 200.0f;
	for ( uint32_t i = 0; i <= LAND; ++i )
	{
		for ( uint32_t k = 0; k <= LAND; ++k )
		{
			put_f32( b * ( 2.0f * (float)i / LAND - 1.0f ) );
			put_f32( ground );
			put_f32( b * ( 2.0f * (float)k / LAND - 1.0f ) );
		}
	}
	for ( uint32_t i = 0; i < LAND; ++i )
	{
		for ( uint32_t k = 0; k < LAND; ++k )
		{
			uint32_t a = i * ( LAND + 1 ) + k, c = a + LAND + 1;
			const uint32_t tri[6] = { a, a + 1, c + 1, a, c + 1, c };
			put( tri, sizeof( tri ) );
		}
	}
	put_u32( 10 );
	put_f32( 0.0f );
	put_f32( 0.0f );
	put_u32( 0 );
	int loaded = sim_load_track( (sim_ptr_t)g_blob, (uint32_t)g_at );
	free( g_blob );
	if ( loaded != 0 )
	{
		fprintf( stderr, "FAIL: could not load the oval\n" );
		exit( 1 );
	}
}

// -------------------------------------------------------------------- driver
static const SimStateV1* s;
static int g_wait;

static uint32_t drive( float steer, float throttle, float brake, uint32_t flags )
{
	if ( --g_wait <= 0 && sim_rpm() > 6950.0f && sim_gear() < 8 )
	{
		flags |= SIM_FLAG_SHIFT_UP;
		g_wait = 60;
	}
	else if ( g_wait <= 0 && sim_rpm() < 4300.0f && sim_gear() > 1 )
	{
		flags |= SIM_FLAG_SHIFT_DOWN;
		g_wait = 70;
	}
	return sim_step( (int32_t)( steer * 32767.0f ), (uint32_t)( throttle * 65535.0f ), (uint32_t)( brake * 65535.0f ),
					 flags );
}

static float clamp01( float v )
{
	return v < 0.0f ? 0.0f : v > 1.0f ? 1.0f : v;
}

// Fresh car on warm tyres, driven up to a speed.
static void at_speed( float kmh )
{
	sim_reset();
	s = sim_state();
	g_wait = 0;
	for ( int i = 0; i < HZ; ++i )
	{
		sim_step( 0, 0u, 65535u, 0u );
	}
	sim_pit_repair();
	float gas = 1.0f;
	for ( int i = 0; i < 60 * HZ && s->speed * KMH < kmh; ++i )
	{
		float spin = fmaxf( s->wheels[2].slip_ratio, s->wheels[3].slip_ratio );
		gas += spin > 0.1f ? -0.02f : 0.006f;
		gas = gas < 0.2f ? 0.2f : gas > 1.0f ? 1.0f : gas;
		drive( 0.0f, gas, 0.0f, 0u );
	}
}

// Angle between where the car points and where it goes, in degrees.
static float slide( void )
{
	const float *q = s->quat, *v = s->lin_vel;
	float fx = 2.0f * ( q[0] * q[2] + q[1] * q[3] ), fz = 1.0f - 2.0f * ( q[0] * q[0] + q[1] * q[1] );
	return fabsf( atan2f( v[0] * fz - v[2] * fx, v[0] * fx + v[2] * fz ) ) * RAD;
}

// Turn the wheel over 0.6 s and hold the speed. Returns the largest slide.
static float g_gas;
static float corner( float kmh, float degrees, float seconds )
{
	float worst = 0.0f, before = s->speed;
	g_gas = 0.3f;
	for ( int i = 0; i < (int)( seconds * HZ ) && worst < 45.0f; ++i )
	{
		float v = s->speed, u = fminf( 1.0f, (float)i / 240.0f );
		g_gas = clamp01( g_gas + ( kmh - v * KMH ) * 0.0008f - ( v - before ) * KMH * 0.35f );
		before = v;
		drive( degrees / 30.0f * u * u * ( 3.0f - 2.0f * u ), g_gas, 0.0f, 0u );
		worst = fmaxf( worst, slide() );
	}
	return worst;
}

static float lateral_g( void )
{
	return fabsf( sim_tire_fy( 0 ) + sim_tire_fy( 1 ) + sim_tire_fy( 2 ) + sim_tire_fy( 3 ) ) / ( 800.0f * 9.81f );
}

static void test_steering( void )
{
	static const float cases[14][2] = { { 70, 5 },	   { 70, 8 },	 { 110, 2.5f }, { 110, 4 },	   { 110, 6 },
										{ 160, 1.1f }, { 160, 2 },	 { 160, 4 },	{ 200, 0.8f }, { 200, 1.4f },
										{ 200, 3 },	   { 240, 0.6f }, { 240, 1.2f }, { 240, 3 } };
	int spins = 0;
	float worst = 0.0f, g70 = 0.0f, g240 = 0.0f;
	for ( int c = 0; c < 14; ++c )
	{
		at_speed( cases[c][0] );
		float beta = corner( cases[c][0], cases[c][1], 6.0f );
		spins += beta > 30.0f;
		worst = fmaxf( worst, beta );
		g70 = c == 1 ? lateral_g() : g70;
		g240 = c == 13 ? lateral_g() : g240;
	}
	printf( "steady steering: %d of 14 spin, largest slide %.1f deg, %.2f g at 70 and %.2f g at 240 km/h\n", spins,
			(double)worst, (double)g70, (double)g240 );
	CHECK( spins == 0, "no spin from steering at 70, 110, 160, 200 or 240 km/h" );
	CHECK( worst < 10.0f, "and the slide stays under 10 degrees" );
	CHECK( g70 > 1.25f && g240 > 2.4f, "with the grip a car of this class has" );
}

static void test_pedals_in_corner( void )
{
	static const char* const name[4] = { "lift", "power", "25 % brake", "60 % brake" };
	float worst[4] = { 0 }, grip = 9.0f;
	for ( int action = 0; action < 4; ++action )
	{
		for ( int c = 0; c < 2; ++c )
		{
			float kmh = c ? 180.0f : 120.0f, degrees = c ? 1.1f : 2.2f;
			at_speed( kmh );
			corner( kmh, degrees, 3.0f );
			grip = fminf( grip, lateral_g() );
			for ( int i = 0; i < 3 * HZ && s->speed > 6.0f; ++i )
			{
				float gas = action == 1 ? fminf( 1.0f, g_gas + (float)i / 80.0f ) : 0.0f;
				float brake = action == 2 ? 0.25f * fminf( 1.0f, (float)i / 30.0f ) : action == 3 ? 0.6f * fminf( 1.0f, (float)i / 40.0f ) : 0.0f;
				drive( degrees / 30.0f, gas, brake, 0u );
				worst[action] = fmaxf( worst[action], slide() );
			}
		}
	}
	for ( int action = 0; action < 4; ++action )
	{
		printf( "%s in a corner: largest slide %.1f deg\n", name[action], (double)worst[action] );
	}
	printf( "at least %.2f g before the pedals move\n", (double)grip );
	CHECK( grip > 1.0f, "the corners are fast enough to matter" );
	CHECK( worst[0] < 8.0f && worst[1] < 8.0f && worst[2] < 8.0f && worst[3] < 8.0f, "none of them turns the car round" );
}

static float stop_from( float kmh, float pedal, float* lock_kmh )
{
	at_speed( kmh );
	float z = s->pos[2];
	*lock_kmh = 0.0f;
	for ( int i = 0; i < 20 * HZ && s->speed > 0.5f; ++i )
	{
		sim_step( 0, 0u, (uint32_t)( pedal * 65535.0f ), 0u );
		if ( *lock_kmh == 0.0f && fminf( s->wheels[0].slip_ratio, s->wheels[1].slip_ratio ) < -0.9f )
		{
			*lock_kmh = s->speed * KMH;
		}
	}
	return s->pos[2] - z;
}

static void test_brakes( void )
{
	static const float pedal[7] = { 0.4f, 0.5f, 0.55f, 0.6f, 0.7f, 0.85f, 1.0f };
	float metres[7], lock[7];
	int best = 0;
	for ( int i = 0; i < 7; ++i )
	{
		metres[i] = stop_from( 100.0f, pedal[i], &lock[i] );
		printf( "from 100 km/h with %3.0f %% pedal: %.1f m, fronts lock at %.0f km/h\n", (double)( 100.0f * pedal[i] ),
				(double)metres[i], (double)lock[i] );
		best = metres[i] < metres[best] ? i : best;
	}
	CHECK( pedal[best] >= 0.5f && pedal[best] <= 0.6f, "from 100 km/h the shortest stop needs 50 to 60 % pedal" );
	CHECK( lock[1] == 0.0f && lock[6] > 60.0f, "half the pedal never locks, a flat foot does" );
	CHECK( metres[6] > 1.08f * metres[best] && metres[6] < 1.2f * metres[best], "locked wheels cost 8 to 20 %" );

	// The downforce of a fast car has to be worth something under the brakes.
	at_speed( 275.0f );
	float v0 = 0.0f, rear = 0.0f;
	int t = 0;
	for ( ; t < 2 * HZ && s->speed * KMH > 220.0f; ++t )
	{
		sim_step( 0, 0u, 65535u, 0u );
		v0 = t == 40 ? s->speed : v0;
		rear = fminf( rear, fminf( s->wheels[2].slip_ratio, s->wheels[3].slip_ratio ) );
	}
	float g = ( v0 - s->speed ) / ( (float)( t - 41 ) / HZ ) / 9.81f;
	printf( "flat foot from 275 to 220 km/h: %.2f g, rear slip %.2f\n", (double)g, (double)rear );
	CHECK( g > 3.2f && g < 4.2f, "more than 3 g above 220 km/h" );
	CHECK( rear > -0.2f, "and the rear wheels keep turning" );
	float at;
	float far = stop_from( 250.0f, 1.0f, &at );
	printf( "from 250 km/h flat: %.1f m, fronts lock at %.0f km/h\n", (double)far, (double)at );
	CHECK( at < 215.0f, "downforce keeps the wheels turning above 215 km/h" );
	CHECK( stop_from( 200.0f, 1.0f, &at ) < 90.0f, "200 to 0 in under 90 m" );
}

// Full throttle out of a corner that uses 60 and 80 % of the grip, hands still: the
// engine must not kick the tail out when the next gear takes.
static void test_upshift_in_corner( void )
{
	static const float cases[3][2] = { { 90.0f, 2.2f }, { 90.0f, 3.2f }, { 120.0f, 2.2f } };
	float worst = 0.0f;
	int shifts = 0;
	for ( int c = 0; c < 3; ++c )
	{
		at_speed( cases[c][0] );
		corner( cases[c][0], cases[c][1], 2.0f );
		uint32_t gear = sim_gear();
		for ( int i = 0; i < 2 * HZ; ++i )
		{
			drive( cases[c][1] / 30.0f, fminf( 1.0f, g_gas + (float)i / 80.0f ), 0.0f, 0u );
			worst = fmaxf( worst, slide() );
		}
		shifts += sim_gear() > gear;
	}
	printf( "full throttle through %d upshifts in a corner: largest slide %.1f deg\n", shifts, (double)worst );
	CHECK( shifts >= 2, "the car changes up while it corners" );
	CHECK( worst < 10.0f, "an upshift in a corner does not turn the car round" );
}

// ------------------------------------------------------- tyres of a session
static void hard_lap( uint32_t compound, float wear )
{
	sim_set_compound( compound );
	sim_set_wear( wear );
	at_speed( 80.0f );
	corner( 160.0f, 4.0f, 8.0f );
	for ( int i = 0; i < 2 * HZ; ++i )
	{
		drive( 0.0f, 0.0f, 1.0f, 0u );
	}
}

static float grip_of( uint32_t compound )
{
	sim_set_compound( compound );
	at_speed( 110.0f );
	float best = 0.0f;
	for ( int i = 0; i < 4 * HZ; ++i )
	{
		drive( 0.33f * (float)i / ( 4.0f * HZ ), s->speed * KMH < 110.0f ? 0.6f : 0.0f, 0.0f, 0u );
		best = fmaxf( best, lateral_g() );
	}
	return best;
}

static void test_wear( void )
{
	hard_lap( 1u, 0.0f );
	float off = 0.0f, on = 0.0f, flat = 0.0f, soft = 0.0f, hard = 0.0f;
	uint64_t h0 = ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		off += sim_tire_wear( i ) + sim_tire_flat( i );
	}
	hard_lap( 1u, 1.0f );
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		on += sim_tire_wear( i );
		flat += sim_tire_flat( i );
	}
	hard_lap( 0u, 1.0f );
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		soft += sim_tire_wear( i );
	}
	hard_lap( 2u, 1.0f );
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		hard += sim_tire_wear( i );
	}
	printf( "wear after the same stint: off %.4f, soft %.4f, medium %.4f, hard %.4f, flat spots %.3f\n", (double)off,
			(double)soft, (double)on, (double)hard, (double)flat );
	CHECK( off == 0.0f, "no wear and no flat spot unless the session asks for it" );
	CHECK( soft > 1.2f * on && on > 1.2f * hard && hard > 0.0f, "soft wears fastest, hard slowest" );
	CHECK( flat > 0.0f, "a long lock leaves a flat spot" );
	hard_lap( 1u, 0.0f );
	uint64_t h1 = ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
	CHECK( h0 == h1, "a session with wear leaves nothing behind for the next one" );
	float g0 = grip_of( 0u ), g1 = grip_of( 1u ), g2 = grip_of( 2u );
	printf( "cornering at 110 km/h: soft %.3f g, medium %.3f g, hard %.3f g\n", (double)g0, (double)g1, (double)g2 );
	CHECK( g0 > g1 * 1.004f && g1 > g2 * 1.003f && g0 < g2 * 1.05f, "soft grips a little more than medium, hard a little less" );
	sim_set_compound( 1u );
}

// ----------------------------------------------------------- wing and battery
static float run_800( uint32_t flags, float* wing, float* spent )
{
	at_speed( 150.0f );
	float z = s->pos[2], charge = sim_energy();
	int ticks = 0;
	*wing = 0.0f;
	for ( ; s->pos[2] - z < 800.0f && ticks < 30 * HZ; ++ticks )
	{
		drive( 0.0f, 1.0f, 0.0f, flags );
		*wing = fmaxf( *wing, sim_drs_open() );
	}
	*spent = charge - sim_energy();
	return (float)ticks / HZ;
}

static void test_wing_and_battery( void )
{
	const SimDrsZone* zone = (const SimDrsZone*)(uintptr_t)sim_drs_zone_ptr();
	CHECK( sim_drs_zone_count() >= 1u, "the long straights have a zone for the wing" );
	printf( "first zone from %.0f to %.0f m\n", (double)zone[0].start_s, (double)zone[0].end_s );
	float wing, spent;
	float plain = run_800( 0u, &wing, &spent );
	CHECK( wing == 0.0f && spent == 0.0f, "nothing moves without the flags" );
	float both = run_800( SIM_FLAG_DRS | SIM_FLAG_BOOST, &wing, &spent );
	printf( "800 m from 150 km/h: %.3f s, with wing and battery %.3f s, %.0f %% of the charge\n", (double)plain,
			(double)both, (double)( 100.0f * spent ) );
	CHECK( wing == 1.0f && spent > 0.1f, "the wing opens and the battery empties" );
	CHECK( plain - both > 1.4f && plain - both < 2.4f, "straight mode and hybrid save 1.4 to 2.4 s over 800 m" );

	// Shut on the brake, and shut until the driver asks again.
	for ( int i = 0; i < HZ / 4; ++i )
	{
		drive( 0.0f, 0.0f, 0.3f, SIM_FLAG_DRS | SIM_FLAG_BOOST );
	}
	CHECK( sim_drs_open() == 0.0f && sim_boost() == 0.0f, "braking shuts both" );
	float before = sim_energy();
	for ( int i = 0; i < HZ; ++i )
	{
		drive( 0.0f, 0.0f, 0.5f, 0u );
	}
	printf( "one second of braking: charge %.3f to %.3f\n", (double)before, (double)sim_energy() );
	CHECK( sim_energy() > before + 0.02f && sim_energy() <= before + 0.0876f, "braking charges it with 350 kW at most" );
	at_speed( 200.0f );
	for ( int i = 0; i < HZ / 2; ++i )
	{
		drive( 0.0f, 1.0f, 0.0f, SIM_FLAG_DRS );
	}
	drive( 0.0f, 0.0f, 0.0f, SIM_FLAG_DRS );
	for ( int i = 0; i < HZ / 2; ++i )
	{
		drive( 0.0f, 1.0f, 0.0f, SIM_FLAG_DRS );
	}
	CHECK( sim_drs_open() == 0.0f, "after a lift the driver has to ask again" );
	drive( 0.0f, 1.0f, 0.0f, 0u );
	for ( int i = 0; i < HZ / 2; ++i )
	{
		drive( 0.0f, 1.0f, 0.0f, SIM_FLAG_DRS );
	}
	CHECK( sim_drs_open() == 1.0f, "and then gets it" );

	// A shorter straight, driven through with both flags held all the way.
	load_oval( 3000.0f, 120.0f, 12.0f, -1.2f );
	zone = (const SimDrsZone*)(uintptr_t)sim_drs_zone_ptr();
	sim_set_wetness( 0.0f );
	at_speed( 60.0f );
	float open_outside = 0.0f, open_inside = 0.0f, push = 0.0f, last = 0.0f;
	int empty = 0;
	for ( int i = 0; i < 60 * HZ && s->pos[2] < 1515.0f; ++i )
	{
		drive( 0.0f, 1.0f, 0.0f, SIM_FLAG_DRS | SIM_FLAG_BOOST );
		float metres = s->pos[2] + 1500.0f;
		if ( metres < zone[0].start_s || metres > zone[0].end_s + 14.0f )
		{
			open_outside = fmaxf( open_outside, sim_drs_open() );
			last = metres;
		}
		else
		{
			open_inside = fmaxf( open_inside, sim_drs_open() );
		}
		empty += sim_energy() <= 0.0f;
		push = empty > 1 ? fmaxf( push, sim_boost() ) : push;
	}
	printf( "zone %.0f to %.0f m of a 3000 m straight, last look at %.0f m, battery empty for %.1f s\n",
			(double)zone[0].start_s, (double)zone[0].end_s, (double)last, (double)empty / HZ );
	CHECK( last > zone[0].end_s && open_outside == 0.0f && open_inside == 1.0f, "the flag works inside the zone only" );
	CHECK( empty > HZ / 4 && push == 0.0f, "and an empty battery does nothing" );
}

// ---------------------------------------------------------------- track limits
// Steer off the road and back. Returns the ticks spent with all wheels outside.
static uint32_t wander( float seconds_out )
{
	float half = 6.0f, base = s->pos[0];
	uint32_t most = 0u;
	int back = 0;
	uint32_t want = (uint32_t)( seconds_out * HZ );
	for ( int i = 0; i < 20 * HZ; ++i )
	{
		uint32_t now = sim_limits( 2u );
		most = now > most ? now : most;
		back |= now >= want;
		// A lane beside the road until the time is up, then the middle again.
		float lane = back ? base : base + half + 3.0f;
		float fx = 2.0f * ( s->quat[0] * s->quat[2] + s->quat[1] * s->quat[3] );
		float heading = fmaxf( -0.16f, fminf( 0.16f, 0.06f * ( lane - s->pos[0] ) ) );
		float steer = fmaxf( -0.15f, fminf( 0.15f, 1.5f * ( heading - fx ) ) );
		drive( steer, s->speed < 15.0f ? 0.3f : 0.0f, 0.0f, 0u );
		if ( back && fabsf( s->pos[0] - base ) < 0.5f )
		{
			break;
		}
	}
	return most;
}

static void test_limits( void )
{
	load_oval( 6000.0f, 300.0f, 12.0f, -1.2f );
	at_speed( 55.0f );
	CHECK( sim_limits( 0u ) == 0u && sim_limits( 1u ) == 0u, "a clean run has no excursion" );
	for ( int i = 1; i <= 2; ++i )
	{
		uint32_t t = wander( 0.3f );
		printf( "excursion %d: %.2f s outside, counted %u, longest %.2f s\n", i, (double)t / HZ, sim_limits( 0u ),
				(double)sim_limits( 1u ) / HZ );
		CHECK( sim_limits( 0u ) == (uint32_t)i, "a short excursion counts once" );
	}
	CHECK( ( sim_step( 0, 0u, 0u, 0u ) & SIM_STATUS_LIMITS ) == 0u, "two short ones are forgiven" );
	wander( 0.3f );
	CHECK( ( sim_step( 0, 0u, 0u, 0u ) & SIM_STATUS_LIMITS ) != 0u, "the third is not" );
	at_speed( 55.0f );
	CHECK( sim_limits( 0u ) == 0u && ( sim_step( 0, 0u, 0u, 0u ) & SIM_STATUS_LIMITS ) == 0u, "a reset forgets them" );
	wander( 1.1f );
	CHECK( ( sim_step( 0, 0u, 0u, 0u ) & SIM_STATUS_LIMITS ) != 0u, "a whole second outside is one too many" );
	at_speed( 80.0f );
	sim_apply_car_contact( s->pos[0], s->pos[1], s->pos[2] - 2.2f, 1.0f, 0.0f, 0.0f, 3.0f, 900.0f, 7u );
	for ( int i = 0; i < 2 * HZ - 20; ++i )
	{
		drive( 0.25f, 0.3f, 0.0f, 0u );
	}
	printf( "pushed off by another car: %u counted, %u ticks under way\n", sim_limits( 0u ), sim_limits( 2u ) );
	CHECK( sim_limits( 0u ) == 0u && sim_limits( 2u ) == 0u, "two seconds after a car touched us do not count" );
}

// ------------------------------------------------------------------ hard hits
static uint32_t g_seed = 0x2545f491u;
static float rnd( float lo, float hi )
{
	g_seed ^= g_seed << 13;
	g_seed ^= g_seed >> 17;
	g_seed ^= g_seed << 5;
	return lo + ( hi - lo ) * (float)( g_seed >> 8 ) / 16777216.0f;
}

typedef struct Target
{
	const char* name;
	uint16_t kind, material;
	float half[3]; // half[0] is the side the car meets
	float mass, break_speed;
	int stops; // has to keep the car on its side
} Target;

static void test_hits( void )
{
	static const Target targets[10] = {
		{ "tyre stack", SIM_COLLIDER_TIRE_STACK, SIM_MAT_RUBBER, { 0.6f, 0.56f, 6.0f }, 0, 0, 1 },
		{ "rail", SIM_COLLIDER_ARMCO_RAIL, SIM_MAT_STEEL, { 0.20f, 0.63f, 7.4f }, 0, 0, 1 },
		{ "wall", SIM_COLLIDER_CONCRETE_WALL, SIM_MAT_CONCRETE, { 0.19f, 1.0f, 8.0f }, 0, 0, 1 },
		{ "trunk", SIM_COLLIDER_TREE_TRUNK, SIM_MAT_WOOD, { 0.25f, 4.0f, 0.25f }, 0, 0, 0 },
		{ "boulder", SIM_COLLIDER_BOULDER, SIM_MAT_ROCK, { 0.9f, 0.8f, 0.9f }, 0, 0, 0 },
		{ "brake board", SIM_COLLIDER_FOAM_BOARD, SIM_MAT_FOAM, { 0.05f, 0.77f, 0.5f }, 4, 2.5f, 0 },
		{ "bollard", SIM_COLLIDER_FLEX_BOLLARD, SIM_MAT_PLASTIC, { 0.08f, 0.45f, 0.08f }, 6, 3, 0 },
		{ "post", SIM_COLLIDER_BREAKABLE_POST, SIM_MAT_STEEL, { 0.05f, 1.6f, 0.05f }, 45, 7, 0 },
		{ "mast", SIM_COLLIDER_FLOODLIGHT_MAST, SIM_MAT_STEEL, { 0.17f, 8.0f, 0.17f }, 900, 22, 0 },
		{ "loose block", SIM_COLLIDER_MOVABLE, SIM_MAT_CONCRETE, { 0.19f, 1.0f, 3.1f }, 4200, 19, 0 },
	};
	int through = 0, high = 0, broken_number = 0, touched = 0;
	float top = 0.0f, fastest = 0.0f;
	for ( int n = 0; n < 200; ++n )
	{
		const Target* t = &targets[n % 10];
		float kmh = rnd( 100.0f, 300.0f ), angle = rnd( -1.4f, 1.4f );
		sim_register_colliders( 0, 0u );
		sim_reset();
		s = sim_state();
		// Up to speed with light rubs from behind, then let the springs settle.
		for ( int i = 0, calm = 0; i < 4000 && calm < 60; ++i )
		{
			float need = kmh / KMH - s->lin_vel[2];
			calm += need < 0.4f;
			for ( int k = 0; k < 3 && need > 0.0f; ++k )
			{
				sim_apply_car_contact( s->pos[0], s->pos[1] - 0.1f, s->pos[2], 0.0f, 0.0f, 1.0f, 1.0f,
									   712.0f * fminf( 0.10f, need / 3.0f ) + 1.0f, 9u );
			}
			sim_step( 0, 0u, 0u, 0u );
		}
		// The normal of its broad side at `angle` to the road, met off centre.
		float nx = sinf( angle ), nz = cosf( angle );
		float reach = 3.4f + t->half[0] + fabsf( nx ) * fminf( t->half[2], 2.0f );
		float along = rnd( -0.6f, 0.6f ) * t->half[2];
		SimWorldCollider c = { 0 };
		c.id = 5u;
		c.kind = t->kind;
		c.material = t->material;
		memcpy( c.half, t->half, sizeof( c.half ) );
		c.yaw = angle - 0.5f * PI;
		c.pos[0] = s->pos[0] + nz * along + rnd( -0.6f, 0.6f );
		c.pos[1] = t->half[1];
		c.pos[2] = s->pos[2] + reach / fmaxf( 0.17f, nz ) - nx * along;
		c.mass = t->mass;
		c.break_speed = t->break_speed;
		sim_register_colliders( (sim_ptr_t)&c, 1u );
		float highest = 0.0f;
		int passed = 0, bad = 0, hit = 0;
		for ( int i = 0; i < 2 * HZ && !bad; ++i )
		{
			sim_step( 0, 0u, 20000u, 0u );
			hit |= sim_impact_count() > 0u;
			float dx = s->pos[0] - c.pos[0], dz = s->pos[2] - c.pos[2];
			float depth = dx * nx + dz * nz, side = dx * nz - dz * nx;
			passed |= t->stops && depth > 1.0f && fabsf( side ) < t->half[2] - 1.0f;
			highest = fmaxf( highest, s->pos[1] );
			bad = !( fabsf( s->pos[0] ) + fabsf( s->pos[1] ) + fabsf( s->pos[2] ) + s->speed + fabsf( s->ang_vel[1] ) < 1.0e6f );
		}
		touched += hit;
		through += passed;
		high += highest > 6.0f;
		broken_number += bad;
		top = fmaxf( top, highest );
		fastest = fmaxf( fastest, kmh );
		if ( passed || highest > 6.0f || bad )
		{
			printf( "hit %d: %s at %.0f km/h, %.0f deg: %s\n", n, t->name, (double)kmh, (double)( angle * RAD ),
					bad ? "not a number" : passed ? "went through" : "took off" );
		}
	}
	printf( "200 hits up to %.0f km/h: %d touched, highest %.2f m\n", (double)fastest, touched, (double)top );
	sim_register_colliders( 0, 0u );
	CHECK( touched > 150, "most of them hit" );
	CHECK( broken_number == 0, "no hit ends in numbers that are none" );
	CHECK( through == 0, "nothing goes through a wall, a rail or a tyre stack" );
	CHECK( high == 0, "and no car flies higher than 6 m" );
}

int main( void )
{
	load_oval( 10000.0f, 500.0f, 3000.0f, -0.01f );
	test_steering();
	test_pedals_in_corner();
	test_brakes();
	test_upshift_in_corner();
	test_wear();
	test_hits();
	test_wing_and_battery();
	test_limits();
	if ( g_failures != 0 )
	{
		fprintf( stderr, "test_balance: %d failures\n", g_failures );
		return 1;
	}
	printf( "test_balance PASS\n" );
	return 0;
}
