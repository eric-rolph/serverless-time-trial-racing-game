// test_gen3_gate.c — the gate of track version 3 (docs/DRIVING-NEXT.md §14,
// package 0).
//
//  1. A version 3 track with every feature bit off drives tick for tick like
//     the same bytes marked version 2, whatever stands in the flags.
//  2. The loader: chunks are walked, unknown ones skipped, broken ones and
//     features this kernel does not have are refused.
//  3. Live controls: one step per change of the control field, limits, hash,
//     setup bytes, reset, rejoin (also with a command held across it), every
//     control in the tick of its command, step equals replay. Brake balance moves the
//     braking between the axles; the differential changes how the car turns;
//     migration, recovery and deployment mode are stored and change nothing.
//  4. The rule for combining grip losses, its floor, rubber on a dry and on
//     a wet road at five levels, and wetness as a share instead of a switch.

#include "gen3.h"
#include "make_test_track.h"
#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_fail;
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

// ---------------------------------------------------------------------------
// Track files
// ---------------------------------------------------------------------------

#define SRF1 0x31465253u
#define TRX1 0x31585254u

typedef struct Blob
{
	uint8_t* p;
	size_t len;
} Blob;

static void put32( uint8_t* p, uint32_t v )
{
	memcpy( p, &v, 4 );
}

// Version 2 with no props. The circuit is an oval of 700 m by 300 m with a
// road 14 m wide; the pad is 2.4 km long and 80 m wide, for a straight stop
// and a circle on clean asphalt.
static int g_pad;

static Blob make_v2( void )
{
	size_t v1_len = 0;
	uint8_t* v1 = g_pad ? make_test_track_ex( &v1_len, 1200.0f, 200.0f, 4096u, 80.0f, 50.0f )
						: make_test_track_ex( &v1_len, 350.0f, 150.0f, 1024u, 14.0f, 12.0f );
	Blob b = { (uint8_t*)malloc( v1_len + 4 ), v1_len + 4 };
	memcpy( b.p, v1, v1_len );
	free( v1 );
	b.p[4] = 2;
	put32( b.p + v1_len, 0 ); // prop count
	return b;
}

static void add_chunk( Blob* b, uint32_t magic, const void* body, uint32_t len )
{
	b->p = (uint8_t*)realloc( b->p, b->len + 8 + len );
	put32( b->p + b->len, magic );
	put32( b->p + b->len + 4, len );
	if ( len > 0 )
	{
		memcpy( b->p + b->len + 8, body, len );
	}
	b->len += 8 + len;
}

static void add_surface( Blob* b, uint16_t format, uint16_t edition, uint32_t features, uint32_t extra )
{
	uint8_t body[16] = { 0 };
	memcpy( body, &format, 2 );
	memcpy( body + 2, &edition, 2 );
	put32( body + 4, features );
	add_chunk( b, SRF1, body, 8 + extra );
}

// Version 3 with an unknown chunk, a TRX1 chunk as the generator writes it and
// the surface chunk with the given feature bits.
static Blob make_v3( uint32_t features )
{
	Blob b = make_v2();
	b.p[4] = 3;
	add_chunk( &b, 0x21544F4Eu, "skip me!", 8 );
	add_chunk( &b, TRX1, "{\"v\":1}     ", 12 );
	add_surface( &b, 1, 0, features, 0 );
	return b;
}

static int32_t load( Blob b )
{
	return sim_load_track( (sim_ptr_t)b.p, (uint32_t)b.len );
}

static uint64_t hash64( void )
{
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
}

// ---------------------------------------------------------------------------
// Scripted driving
// ---------------------------------------------------------------------------

static uint32_t ctl( uint32_t which, int down )
{
	return ( which << SIM_FLAG_CTL_SHIFT ) | ( down ? SIM_FLAG_CTL_DOWN : 0u );
}

// Launch through the gears, weave, brake, boost, run wide onto the grass and
// come back. `noise` puts changing control bits into the flags.
static void script( uint32_t t, int noise, int32_t* steer, uint32_t* throttle, uint32_t* brake, uint32_t* flags )
{
	*steer = 0;
	*throttle = 65535;
	*brake = 0;
	*flags = ( t % 700 ) > 640 ? SIM_FLAG_SHIFT_UP : 0u;
	if ( t >= 2400 && t < 4200 )
	{
		double phase = ( (double)( t - 2400 ) / 600.0 ) * 2.0 * 3.14159265358979323846;
		*steer = (int32_t)( 9000.0 * sin( phase ) );
		*throttle = 45000;
		*flags |= SIM_FLAG_BOOST | SIM_FLAG_DRS;
	}
	else if ( t >= 4200 && t < 4800 )
	{
		*throttle = 0;
		*brake = 52000;
		*flags = ( t % 150 ) > 120 ? SIM_FLAG_SHIFT_DOWN : 0u;
	}
	else if ( t >= 4800 && t < 6000 )
	{
		*steer = -6500; // out over the edge
		*throttle = 30000;
	}
	else if ( t >= 6000 )
	{
		*steer = 7000;
		*throttle = 26000;
		if ( t > 7700 )
		{
			*flags |= SIM_FLAG_HANDBRAKE;
		}
	}
	if ( noise )
	{
		*flags |= ctl( 1u + ( t / 37u ) % 9u, ( t / 53u ) & 1 );
	}
}

#define GATE_TICKS 8000

// Runs the script and keeps the state hash of every tick.
static int drive( Blob b, int noise, uint64_t* hashes )
{
	if ( load( b ) != 0 )
	{
		return 0;
	}
	for ( uint32_t t = 0; t < GATE_TICKS; ++t )
	{
		int32_t steer;
		uint32_t throttle, brake, flags;
		script( t, noise, &steer, &throttle, &brake, &flags );
		sim_step( steer, throttle, brake, flags );
		hashes[t] = hash64();
	}
	return 1;
}

static uint32_t first_difference( const uint64_t* a, const uint64_t* b )
{
	for ( uint32_t t = 0; t < GATE_TICKS; ++t )
	{
		if ( a[t] != b[t] )
		{
			return t;
		}
	}
	return GATE_TICKS;
}

// ---------------------------------------------------------------------------
// 1. Version 3 with every bit off is its version 2 twin
// ---------------------------------------------------------------------------

static void test_twin( void )
{
	static uint64_t v2[GATE_TICKS], v2_noise[GATE_TICKS], got[GATE_TICKS];
	Blob two = make_v2();
	CHECK( drive( two, 0, v2 ) && drive( two, 1, v2_noise ), "version 2 loads and drives" );
	CHECK( sim_features() == 0u, "a version 2 track has no features" );
	CHECK( first_difference( v2, v2_noise ) == GATE_TICKS, "version 2: control bits in the flags change nothing" );
	{
		const SimStateV1* s = sim_state();
		printf( "   script ends at %.1f m/s, %.0f %% of the lap\n", s->speed, 100.0f * s->lap_progress );
	}

	Blob bare = make_v2();
	bare.p[4] = 3;
	CHECK( drive( bare, 1, got ) && first_difference( v2, got ) == GATE_TICKS && sim_features() == 0u,
		   "version 3 without chunks: every tick as version 2" );

	Blob off = make_v3( 0u );
	CHECK( drive( off, 1, got ) && first_difference( v2, got ) == GATE_TICKS && sim_features() == 0u,
		   "version 3 with chunks and every bit off: every tick as version 2" );

	// With the controls on and nobody touching them the car is the same; only
	// the hash carries the controls block.
	Blob on = make_v3( SIM_FEATURE_CONTROLS );
	CHECK( drive( on, 0, got ) && sim_features() == SIM_FEATURE_CONTROLS, "version 3 with live controls loads" );
	SimStateV1 with_controls = *sim_state();
	drive( two, 0, v2_noise );
	CHECK( memcmp( &with_controls, sim_state(), sizeof( SimStateV1 ) ) == 0 && first_difference( v2, got ) == 0u,
		   "controls untouched: the same state as version 2, under a hash of its own" );

	free( two.p );
	free( bare.p );
	free( off.p );
	free( on.p );
}

// ---------------------------------------------------------------------------
// 2. The loader
// ---------------------------------------------------------------------------

static void test_loader( void )
{
	{
		Blob b = make_v2();
		b.p[4] = 4;
		CHECK( load( b ) == SIM_ERR_BAD_VERSION, "version 4 is refused" );
		free( b.p );
	}
	{
		Blob b = make_v3( 0u );
		b.len -= 2;
		CHECK( load( b ) == SIM_ERR_BAD_CHUNK, "a chunk cut short is refused" );
		b.len -= 12; // inside the header of the last chunk
		CHECK( load( b ) == SIM_ERR_BAD_CHUNK, "a chunk header cut short is refused" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_chunk( &b, 0x21544F4Eu, "odd", 3 );
		CHECK( load( b ) == SIM_ERR_BAD_CHUNK, "a chunk length that is no multiple of 4 is refused" );
		free( b.p );
	}
	{
		Blob b = make_v3( 0u );
		add_surface( &b, 1, 0, 0u, 0 );
		CHECK( load( b ) == SIM_ERR_BAD_CHUNK, "two surface chunks are refused" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 3, 0, 0u, 0 );
		CHECK( load( b ) == SIM_ERR_BAD_CHUNK, "an unknown surface format is refused" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 1, 0, 0u, 8 );
		CHECK( load( b ) == SIM_ERR_BAD_CHUNK, "format 1 is the header alone: bytes behind it are refused" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 1, 0, 1u << 20, 0 );
		CHECK( load( b ) == SIM_ERR_BAD_FEATURES, "an unknown feature bit is refused" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 1, 0, SIM_FEATURE_CONTROLS | SIM_FEATURE_SURFACE, 0 );
		CHECK( load( b ) == SIM_ERR_BAD_FEATURES, "the surface bit without a map is refused" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 1, 0, SIM_FEATURE_CONTROLS | SIM_FEATURE_ROADSTATE, 0 );
		CHECK( load( b ) == SIM_ERR_BAD_FEATURES, "a feature whose package is not built is refused" );
		free( b.p );
	}
	{
		// The living road needs no map: without one it lies as plain asphalt of middle age.
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 1, 0, SIM_FEATURE_CONTROLS | SIM_FEATURE_RELIEF, 0 );
		CHECK( load( b ) == 0 && sim_features() == ( SIM_FEATURE_CONTROLS | SIM_FEATURE_RELIEF ), "the relief bit without a map loads" );
		free( b.p );
	}
	{
		Blob b = make_v2();
		b.p[4] = 3;
		add_surface( &b, 1, 1, 0u, 0 );
		CHECK( load( b ) == SIM_ERR_BAD_FEATURES, "a materials table this kernel does not have is refused" );
		free( b.p );
	}
	{
		// Version 2 keeps ignoring what follows its props, chunk or not.
		Blob b = make_v2();
		add_chunk( &b, 0x21544F4Eu, "odd", 3 );
		b.len -= 1;
		CHECK( load( b ) == 0 && sim_features() == 0u, "version 2 still ignores the bytes behind its props" );
		free( b.p );
	}
	{
		Blob b = make_v3( SIM_FEATURE_CONTROLS );
		CHECK( load( b ) == 0 && sim_features() == SIM_FEATURE_CONTROLS, "a good track loads after refused ones" );
		free( b.p );
	}
}

// ---------------------------------------------------------------------------
// 3. Live controls
// ---------------------------------------------------------------------------

static const int kLimits[SIM_CTL_COUNT] = { 0, 4, 3, 3, 3, 3, 3, 2 };

static void idle( uint32_t flags )
{
	sim_step( 0, 0, 0, flags );
}

static void click( uint32_t which, int down )
{
	idle( ctl( which, down ) );
	idle( 0u );
}

static void test_commands( void )
{
	Blob on = make_v3( SIM_FEATURE_CONTROLS );
	load( on );

	int ok = 1;
	for ( uint32_t which = 1; which < SIM_CTL_COUNT; ++which )
	{
		ok &= sim_control( which ) == 0;
		for ( int n = 1; n <= 6; ++n )
		{
			click( which, 0 );
			ok &= sim_control( which ) == ( n < kLimits[which] ? n : kLimits[which] );
		}
		for ( int n = 1; n <= 12; ++n )
		{
			click( which, 1 );
			int want = kLimits[which] - n;
			ok &= sim_control( which ) == ( want > -kLimits[which] ? want : -kLimits[which] );
		}
	}
	CHECK( ok, "each control moves one step per click and stops at its limits" );

	sim_reset();
	CHECK( sim_control( SIM_CTL_BRAKE_BALANCE ) == 0 && sim_control( SIM_CTL_DEPLOY ) == 0, "reset puts the controls back to stock" );

	for ( int n = 0; n < 50; ++n )
	{
		idle( ctl( SIM_CTL_DIFF_EXIT, 0 ) );
	}
	CHECK( sim_control( SIM_CTL_DIFF_EXIT ) == 1, "a held button is one step" );
	idle( ctl( SIM_CTL_DIFF_EXIT, 1 ) );
	CHECK( sim_control( SIM_CTL_DIFF_EXIT ) == 0, "up then down without a gap is two commands" );
	idle( ctl( 9u, 0 ) );
	idle( ctl( 15u, 1 ) );
	idle( SIM_FLAG_CTL_DOWN );
	ok = 1;
	for ( uint32_t which = 0; which < 16u; ++which )
	{
		ok &= sim_control( which ) == 0;
	}
	CHECK( ok, "unknown controls and a direction without a control do nothing" );

	// A step beyond the limit leaves the hash alone; a step that counts moves it.
	sim_reset();
	for ( int n = 0; n < 2; ++n )
	{
		click( SIM_CTL_DEPLOY, 0 );
	}
	uint64_t at_limit = hash64();
	sim_reset();
	for ( int n = 0; n < 2; ++n )
	{
		click( SIM_CTL_DEPLOY, 0 );
	}
	uint64_t again = hash64();
	sim_reset();
	click( SIM_CTL_DEPLOY, 0 );
	click( SIM_CTL_DEPLOY, 0 );
	uint64_t two_steps = hash64();
	sim_reset();
	click( SIM_CTL_DEPLOY, 0 );
	click( SIM_CTL_RECOVERY, 0 );
	CHECK( at_limit == again && again == two_steps && hash64() != two_steps, "the hash knows where each control stands" );
	sim_reset();
	click( SIM_CTL_DEPLOY, 0 );
	click( SIM_CTL_DEPLOY, 0 );
	idle( ctl( SIM_CTL_DEPLOY, 0 ) ); // a third step: refused
	idle( 0u );
	uint64_t past = hash64();
	sim_reset();
	click( SIM_CTL_DEPLOY, 0 );
	click( SIM_CTL_DEPLOY, 0 );
	idle( 0u );
	idle( 0u );
	CHECK( past == hash64(), "a step beyond the limit leaves the state hash as it is" );

	// Setup bytes.
	int8_t setup[12] = { 2, -3, 1, 0, 0, 3, -3, 2, -1, 3, -2, 0 };
	sim_reset();
	CHECK( sim_set_setup3( (sim_ptr_t)setup ) == 1 && sim_control( SIM_CTL_BRAKE_BALANCE ) == -3 &&
			   sim_control( SIM_CTL_BRAKE_MIGRATION ) == 3 && sim_control( SIM_CTL_DIFF_ENTRY ) == -3 &&
			   sim_control( SIM_CTL_DIFF_MID ) == 2 && sim_control( SIM_CTL_DIFF_EXIT ) == -1 &&
			   sim_control( SIM_CTL_RECOVERY ) == 3 && sim_control( SIM_CTL_DEPLOY ) == -2,
		   "the twelve setup bytes set every control" );
	static const struct
	{
		int index;
		int8_t value;
		const char* what;
	} kBad[] = {
		{ 0, 4, "wing out of range" },		   { 1, -5, "brake balance out of range" }, { 2, 4, "final drive out of range" },
		{ 3, 1, "a front pressure on a track without the tyre of version 3" },
		{ 4, -1, "a rear pressure on a track without the tyre of version 3" },
		{ 3, 7, "front pressure out of range" },
		{ 5, 4, "migration out of range" },	   { 8, -4, "differential out of range" },	 { 10, 3, "deployment out of range" },
		{ 11, 1, "the reserved byte" },
	};
	for ( size_t i = 0; i < sizeof( kBad ) / sizeof( kBad[0] ); ++i )
	{
		int8_t bad[12] = { 0 };
		bad[kBad[i].index] = kBad[i].value;
		sim_reset();
		char msg[96];
		snprintf( msg, sizeof msg, "setup refused: %s", kBad[i].what );
		CHECK( sim_set_setup3( (sim_ptr_t)bad ) == 0 && sim_control( SIM_CTL_BRAKE_BALANCE ) == 0, msg );
	}
	sim_reset();
	idle( 0u );
	CHECK( sim_set_setup3( (sim_ptr_t)setup ) == 0, "setup refused once the car is under way" );

	// Rejoin keeps what the driver had set.
	sim_reset();
	sim_set_setup3( (sim_ptr_t)setup );
	for ( int n = 0; n < 400; ++n )
	{
		sim_step( 0, 40000, 0, 0u );
	}
	click( SIM_CTL_BRAKE_BALANCE, 0 );
	CHECK( sim_rejoin( 0 ) == 1 && sim_control( SIM_CTL_BRAKE_BALANCE ) == -2 && sim_control( SIM_CTL_RECOVERY ) == 3 &&
			   sim_control( SIM_CTL_DEPLOY ) == -2,
		   "a rejoin keeps the controls" );

	// A command held across the rejoin is still the same command.
	for ( int n = 0; n < 20; ++n )
	{
		sim_step( 0, 40000, 0, ctl( SIM_CTL_BRAKE_BALANCE, 0 ) );
	}
	int32_t held = sim_control( SIM_CTL_BRAKE_BALANCE );
	int rejoined = sim_rejoin( 0 );
	for ( int n = 0; n < 20; ++n )
	{
		sim_step( 0, 40000, 0, ctl( SIM_CTL_BRAKE_BALANCE, 0 ) );
	}
	CHECK( held == -1 && rejoined == 1 && sim_control( SIM_CTL_BRAKE_BALANCE ) == -1,
		   "a command held across a rejoin does not step a second time" );
	idle( 0u );
	idle( ctl( SIM_CTL_BRAKE_BALANCE, 0 ) );
	CHECK( sim_control( SIM_CTL_BRAKE_BALANCE ) == 0, "released and pressed again, it steps" );
	// A different command in the first tick after a rejoin is a new one.
	sim_reset();
	for ( int n = 0; n < 400; ++n )
	{
		sim_step( 0, 40000, 0, 0u );
	}
	for ( int n = 0; n < 5; ++n )
	{
		sim_step( 0, 40000, 0, ctl( SIM_CTL_DIFF_MID, 0 ) | SIM_FLAG_SHIFT_UP );
	}
	rejoined = sim_rejoin( 0 );
	sim_step( 0, 40000, 0, ctl( SIM_CTL_DIFF_MID, 1 ) | SIM_FLAG_SHIFT_UP );
	CHECK( rejoined == 1 && sim_control( SIM_CTL_DIFF_MID ) == 0, "another command right after the rejoin counts at once" );

	// Without the feature: commands ignored, a control off stock in the setup refused.
	Blob off = make_v3( 0u );
	load( off );
	click( SIM_CTL_BRAKE_BALANCE, 0 );
	click( SIM_CTL_DIFF_ENTRY, 1 );
	CHECK( sim_control( SIM_CTL_BRAKE_BALANCE ) == 0 && sim_control( SIM_CTL_DIFF_ENTRY ) == 0,
		   "a track without the feature ignores the commands" );
	sim_reset();
	CHECK( sim_set_setup3( (sim_ptr_t)setup ) == 0, "and refuses a setup with a control off stock" );
	int8_t plain[12] = { 2, -3, 1 };
	CHECK( sim_set_setup3( (sim_ptr_t)plain ) == 1, "but takes wing, balance and final drive" );
	for ( int n = 0; n < 1200; ++n )
	{
		sim_step( 1500, 50000, n > 900 ? 30000u : 0u, 0u );
	}
	uint64_t by_three = hash64();
	sim_reset();
	sim_set_setup( 2, -3, 1 );
	for ( int n = 0; n < 1200; ++n )
	{
		sim_step( 1500, 50000, n > 900 ? 30000u : 0u, 0u );
	}
	CHECK( by_three == hash64(), "which is the same car as sim_set_setup makes" );

	free( on.p );
	free( off.p );
}

// Straight run to speed, then a steady 45 % pedal. Returns the front axle's
// share of the braking force over the second half of the stop.
typedef struct Stop
{
	float front_share;
	float decel; // m/s2
	uint64_t hash;
} Stop;

static Stop brake_run( int setup_bias, int live_clicks )
{
	sim_reset();
	if ( setup_bias != 0 )
	{
		sim_set_setup( 0, setup_bias, 0 );
	}
	for ( int n = 0; n < 8; ++n )
	{
		uint32_t flags = n < abs( live_clicks ) ? ctl( SIM_CTL_BRAKE_BALANCE, live_clicks < 0 ) : 0u;
		sim_step( 0, 65535, 0, flags );
		sim_step( 0, 65535, 0, 0u );
	}
	uint32_t t = 16;
	for ( ; t < 2200; ++t )
	{
		sim_step( 0, 65535, 0, ( t % 500 ) > 440 ? SIM_FLAG_SHIFT_UP : 0u );
	}
	float v0 = 0.0f, front = 0.0f, rear = 0.0f;
	for ( ; t < 2700; ++t )
	{
		sim_step( 0, 0, 29500, 0u );
		if ( t == 2400 )
		{
			v0 = sim_state()->speed;
		}
		if ( t >= 2400 )
		{
			front += sim_tire_fx( 0 ) + sim_tire_fx( 1 );
			rear += sim_tire_fx( 2 ) + sim_tire_fx( 3 );
		}
	}
	Stop s = { front / ( front + rear ), ( v0 - sim_state()->speed ) / ( 300.0f * SIM_DT ), hash64() };
	return s;
}

static void test_brake_balance( void )
{
	g_pad = 1;
	Blob on = make_v3( SIM_FEATURE_CONTROLS );
	load( on );
	Stop stock = brake_run( 0, 0 );
	Stop fore = brake_run( 0, 4 );
	Stop aft = brake_run( 0, -4 );
	Stop garage = brake_run( 4, 0 );
	printf( "   front share of the braking force: -4 %.3f, stock %.3f, +4 %.3f; %.1f m/s2 at stock\n", aft.front_share,
			stock.front_share, fore.front_share, stock.decel );
	CHECK( stock.decel > 8.0f, "the stop is a real one" );
	CHECK( fore.front_share > stock.front_share + 0.015f && aft.front_share < stock.front_share - 0.015f,
		   "brake balance from the wheel moves the braking between the axles" );
	CHECK( fore.front_share - aft.front_share > 0.04f && fore.front_share - aft.front_share < 0.12f,
		   "eight points of balance move 4 to 12 points of force" );
	CHECK( fore.hash == garage.hash, "set from the wheel before braking or in the garage: the same car, bit for bit" );
	free( on.p );
	g_pad = 0;
}

// One tick with a command against the same tick without it, after the same
// 1,400 ticks: does a tyre force of that very tick differ?
static int acts_at_once( uint32_t which, int32_t steer, uint32_t throttle, uint32_t brake )
{
	float fx[2][SIM_WHEEL_COUNT];
	uint64_t hash[2];
	for ( int with = 0; with < 2; ++with )
	{
		sim_reset();
		for ( int n = 0; n < 1200; ++n )
		{
			sim_step( steer, 40000u, 0, 0u );
		}
		for ( int n = 0; n < 200; ++n )
		{
			sim_step( steer, throttle, brake, 0u );
		}
		hash[with] = hash64();
		sim_step( steer, throttle, brake, with ? ctl( which, 0 ) : 0u );
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			fx[with][i] = sim_tire_fx( i );
		}
	}
	return hash[0] == hash[1] && memcmp( fx[0], fx[1], sizeof fx[0] ) != 0;
}

static void test_tick_of_command( void )
{
	g_pad = 1;
	Blob on = make_v3( SIM_FEATURE_CONTROLS );
	load( on );
	CHECK( acts_at_once( SIM_CTL_BRAKE_BALANCE, 0, 0u, 29500u ), "brake balance acts in the tick of its command" );
	CHECK( acts_at_once( SIM_CTL_DIFF_ENTRY, 15000, 0u, 0u ), "differential, entry: in the tick of its command" );
	CHECK( acts_at_once( SIM_CTL_DIFF_MID, 15000, 40000u, 0u ), "differential, middle: in the tick of its command" );
	CHECK( acts_at_once( SIM_CTL_DIFF_EXIT, 15000, 40000u, 0u ), "differential, exit: in the tick of its command" );
	CHECK( !acts_at_once( SIM_CTL_RECOVERY, 15000, 40000u, 0u ), "a stored control changes no force" );
	free( on.p );
	g_pad = 0;
}

// A tight circle under power, then two seconds off the throttle with the
// wheel still turned. Returns the yaw rate at the end of the powered part;
// *out is the state at the very end. Every run takes the same ticks.
static float circle_run( uint32_t which, int clicks, SimStateV1* out )
{
	sim_reset();
	for ( int n = 0; n < 3; ++n )
	{
		if ( n < abs( clicks ) )
		{
			click( which, clicks < 0 );
		}
		else
		{
			idle( 0u );
			idle( 0u );
		}
	}
	for ( int n = 0; n < 2400; ++n )
	{
		sim_step( 15000, n < 800 ? 40000u : 30000u, 0, 0u );
	}
	float yaw = sim_state()->ang_vel[1];
	for ( int n = 0; n < 800; ++n )
	{
		sim_step( 15000, 0, 0, 0u );
	}
	*out = *sim_state();
	return yaw;
}

static void test_differential_and_stored( void )
{
	g_pad = 1;
	Blob on = make_v3( SIM_FEATURE_CONTROLS );
	load( on );
	SimStateV1 stock, s;
	float yaw0 = circle_run( 0u, 0, &stock );
	int moved = 1, sane = 1;
	float powered[3][2], lifted[3][2]; // [phase][open, locked]
	static const uint32_t kDiff[3] = { SIM_CTL_DIFF_ENTRY, SIM_CTL_DIFF_MID, SIM_CTL_DIFF_EXIT };
	for ( int i = 0; i < 3; ++i )
	{
		for ( int clicks = -3; clicks <= 3; clicks += 6 )
		{
			float yaw = circle_run( kDiff[i], clicks, &s );
			powered[i][clicks > 0] = yaw;
			lifted[i][clicks > 0] = s.ang_vel[1];
			moved &= memcmp( &s, &stock, 184 ) != 0;
			sane &= s.speed == s.speed && s.speed > 3.0f && s.speed < 60.0f && fabsf( yaw - yaw0 ) < 0.25f * fabsf( yaw0 ) &&
					fabsf( s.ang_vel[1] - stock.ang_vel[1] ) < 0.25f * fabsf( stock.ang_vel[1] );
			printf( "   differential %u at %+d: yaw %.4f rad/s under power, %.4f after the lift at %.2f m/s (stock %.4f, %.4f, %.2f)\n",
					kDiff[i], clicks, yaw, s.ang_vel[1], s.speed, yaw0, stock.ang_vel[1], stock.speed );
		}
	}
	CHECK( moved, "each phase of the differential changes how the car turns under power or on the overrun" );
	CHECK( sane, "and none of its limits upsets the car" );
	CHECK( powered[0][0] == yaw0 && powered[0][1] == yaw0 && lifted[0][0] > lifted[0][1],
		   "entry: nothing under power, a more open differential turns in more off the throttle" );
	CHECK( powered[2][0] > powered[2][1] && powered[1][0] > powered[1][1],
		   "exit and middle: more locking pushes the nose wide under power" );

	static const uint32_t kStored[3] = { SIM_CTL_BRAKE_MIGRATION, SIM_CTL_RECOVERY, SIM_CTL_DEPLOY };
	int same = 1;
	for ( int i = 0; i < 3; ++i )
	{
		same &= circle_run( kStored[i], 2, &s ) == yaw0;
		same &= memcmp( &s, &stock, sizeof( SimStateV1 ) ) == 0;
	}
	CHECK( same, "migration, recovery and deployment mode are stored and change nothing on a track without the car bit" );

	// The three numbers themselves.
	Vehicle v;
	memset( &v, 0, sizeof v );
	float preload = 38.0f, power = 0.40f, coast = 0.22f;
	car2_diff( &v, &preload, &power, &coast );
	int exact = preload == 38.0f && power == 0.40f && coast == 0.22f;
	v.ctl[SIM_CTL_DIFF_ENTRY] = v.ctl[SIM_CTL_DIFF_MID] = v.ctl[SIM_CTL_DIFF_EXIT] = 3;
	car2_diff( &v, &preload, &power, &coast );
	int high = fabsf( preload - 62.0f ) < 0.01f && fabsf( power - 0.55f ) < 0.001f && fabsf( coast - 0.32f ) < 0.001f;
	preload = 38.0f, power = 0.40f, coast = 0.22f;
	v.ctl[SIM_CTL_DIFF_ENTRY] = v.ctl[SIM_CTL_DIFF_MID] = v.ctl[SIM_CTL_DIFF_EXIT] = -3;
	car2_diff( &v, &preload, &power, &coast );
	int low = fabsf( preload - 14.0f ) < 0.01f && fabsf( power - 0.25f ) < 0.001f && fabsf( coast - 0.12f ) < 0.001f;
	CHECK( exact && high && low, "differential: stock untouched, preload 14 to 62 Nm, power 0.25 to 0.55, coast 0.12 to 0.32" );
	free( on.p );
	g_pad = 0;
}

// The gate script with live commands in it: stepping and sim_replay agree.
static void test_replay( void )
{
	Blob on = make_v3( SIM_FEATURE_CONTROLS );
	static uint8_t log[8 * GATE_TICKS];
	load( on );
	for ( uint32_t t = 0; t < GATE_TICKS; ++t )
	{
		int32_t steer;
		uint32_t throttle, brake, flags;
		script( t, 1, &steer, &throttle, &brake, &flags );
		int16_t s16 = (int16_t)steer;
		uint16_t th = (uint16_t)throttle, br = (uint16_t)brake, fl = (uint16_t)flags;
		memcpy( log + 8 * t, &s16, 2 );
		memcpy( log + 8 * t + 2, &th, 2 );
		memcpy( log + 8 * t + 4, &br, 2 );
		memcpy( log + 8 * t + 6, &fl, 2 );
		sim_step( steer, throttle, brake, flags );
	}
	uint64_t stepped = hash64();
	int touched = 0;
	for ( uint32_t which = 1; which < SIM_CTL_COUNT; ++which )
	{
		touched += sim_control( which ) != 0;
	}
	sim_reset();
	sim_replay( (sim_ptr_t)log, GATE_TICKS );
	uint64_t replayed = hash64();
	load( on );
	sim_replay( (sim_ptr_t)log, GATE_TICKS );
	printf( "   %d controls off stock at the end, hash %016llx\n", touched, (unsigned long long)stepped );
	CHECK( touched > 0 && stepped == replayed && stepped == hash64(), "live commands: step, replay after reset and replay after load agree" );
	free( on.p );
}

// ---------------------------------------------------------------------------
// 4. The grip rule
// ---------------------------------------------------------------------------

static void test_grip_rule( void )
{
	GripTerms none = grip_terms_none();
	CHECK( grip_combine( &none ) == 1.0f && grip_state( &none ) == 1.0f, "nothing lost is exactly 1" );

	GripTerms g = none;
	g.loose_road = 0.035f;
	float marbles = grip_combine( &g );
	g.fine_tyre = 0.06f;
	float both = grip_combine( &g );
	g.loose_road = 0.0f;
	float dirty = grip_combine( &g );
	CHECK( both == dirty && dirty < marbles, "marbles under a dirty tyre cost the larger of the two" );

	g = none;
	g.thermal_now = 0.20f;
	g.thermal_held = 0.08f;
	float cold_grained = grip_combine( &g );
	g.thermal_held = 0.0f;
	CHECK( cold_grained == grip_combine( &g ), "a cold, grained tyre costs what the temperature curve costs" );
	g.thermal_now = 0.0f;
	g.thermal_held = 0.08f;
	CHECK( fabsf( grip_combine( &g ) - 0.92f ) < 1.0e-6f, "warm again, the graining shows" );

	g = none;
	g.fine_road = g.loose_tyre = 1.0f;
	g.thermal_now = g.thermal_held = 1.0f;
	float stated = grip_combine( &g );
	printf( "   stated worst case on dry asphalt, tread left: %.4f\n", stated );
	CHECK( fabsf( stated - 0.648f ) < 1.0e-4f, "contamination at most 0.10 and temperature at most 0.28: 0.648" );
	g.rubber = 0.0f;	  // a green track, clamped to its lowest gain
	g.pressure = 0.974f; // and the highest pressure: 1.8 bar set, gas at 110 degrees (plan, section 2)
	float worst = grip_combine( &g );
	float product = GRIP_RUBBER_MIN * 0.90f * 0.974f * 0.72f;
	printf( "   every state term at its worst: %.4f (the plain product would be %.4f)\n", worst, product );
	CHECK( worst >= 0.64f, "the worst case as one number is at least 0.64" );

	g = none;
	g.wetness = 1.0f;
	g.wet_factor = 0.85f;
	g.fine_road = 0.10f;
	g.rubber = 1.04f;
	g.water = 0.30f;
	CHECK( fabsf( grip_combine( &g ) - 0.85f * ( 1.0f - 0.36f * 0.04f ) * 0.70f ) < 1.0e-6f,
		   "wet: the material's factor carries the dirt, rubber costs grip, water once" );

	// Rubber at five levels from a green road to a fully rubbered one: in the
	// dry every level gives more grip, in the wet every level gives less.
	float dry[5], wet[5];
	int rising = 1, falling = 1;
	for ( int i = 0; i < 5; ++i )
	{
		g = none;
		g.rubber = GRIP_RUBBER_MIN + 0.25f * (float)i * ( GRIP_RUBBER_MAX - GRIP_RUBBER_MIN );
		dry[i] = grip_combine( &g );
		g.wetness = 1.0f;
		wet[i] = grip_combine( &g );
		if ( i > 0 )
		{
			rising &= dry[i] > dry[i - 1] + 0.02f;
			falling &= wet[i] < wet[i - 1] - 0.005f;
		}
	}
	float wet_cost = 1.0f - wet[4] / wet[0];
	printf( "   rubber 0 to 1, dry: %.4f %.4f %.4f %.4f %.4f; wet: %.4f %.4f %.4f %.4f %.4f (full rubber costs %.2f %%)\n", dry[0],
			dry[1], dry[2], dry[3], dry[4], wet[0], wet[1], wet[2], wet[3], wet[4], 100.0f * wet_cost );
	CHECK( rising && fabsf( dry[0] - 0.955f ) < 1.0e-6f && fabsf( dry[4] - 1.045f ) < 1.0e-6f,
		   "dry: grip rises steadily with the rubber on the road, 0.955 to 1.045" );
	CHECK( falling, "wet: grip falls steadily with the rubber on the road, at every level" );
	CHECK( wet_cost > 0.010f && wet_cost < 0.045f, "wet: full rubber costs 1 to 4.5 % against a green road (the plan's B13 limit)" );
	CHECK( wet_cost > 0.031f && wet_cost < 0.040f, "and stands inside what the tyre lab measured, 3.1 to 4.0 %" );
	CHECK( fabsf( dry[2] - 1.0f ) < 1.0e-6f && fabsf( wet[2] - 1.0f ) < 1.0e-6f, "the session's reference level is 1, dry and wet" );

	// Wetness is a share, not a switch: a hundredth more of it never moves the
	// grip by more than a hundredth, on the materials with the largest wet loss
	// and with dust and full rubber in the cell.
	static const float kWetFactor[4] = { 0.45f, 0.72f, 0.85f, 1.08f };
	float largest = 0.0f;
	int ends = 1;
	for ( int m = 0; m < 4; ++m )
	{
		g = none;
		g.wet_factor = kWetFactor[m];
		g.fine_road = 0.10f;
		g.rubber = GRIP_RUBBER_MAX;
		float at_dry = grip_combine( &g ), before = at_dry;
		ends &= fabsf( at_dry - 0.90f * GRIP_RUBBER_MAX ) < 1.0e-6f;
		for ( int i = 1; i <= 100; ++i )
		{
			g.wetness = 0.01f * (float)i;
			float now = grip_combine( &g );
			largest = fabsf( now - before ) > largest ? fabsf( now - before ) : largest;
			before = now;
		}
		ends &= fabsf( before - kWetFactor[m] * ( 1.0f - GRIP_RUBBER_WET * ( GRIP_RUBBER_MAX - 1.0f ) ) ) < 1.0e-6f;
		g.wetness = 7.0f;
		ends &= grip_combine( &g ) == before;
		g.wetness = -1.0f;
		ends &= grip_combine( &g ) == at_dry;
	}
	printf( "   largest change of grip for a hundredth of wetness: %.4f\n", largest );
	CHECK( largest < 0.01f, "a small change of water gives a small change of grip" );
	CHECK( ends, "and the two ends are the dry cell and the wet cell" );

	g = none;
	g.material = 0.60f;
	g.tread = 0.9f;
	g.loose_tyre = 0.05f;
	CHECK( fabsf( grip_combine( &g ) - 0.60f * 0.9f * 0.95f ) < 1.0e-6f, "material and tread are outside the floor" );

	// More of any loss never gives more grip.
	int monotone = 1;
	float last = 2.0f;
	for ( int i = 0; i <= 40; ++i )
	{
		g = none;
		g.fine_road = 0.005f * (float)i;
		g.thermal_now = 0.01f * (float)i;
		g.water = 0.02f * (float)i;
		float now = grip_combine( &g );
		monotone &= now <= last;
		last = now;
	}
	CHECK( monotone, "more loss never gives more grip" );
}

int main( void )
{
	test_twin();
	test_loader();
	test_commands();
	test_brake_balance();
	test_tick_of_command();
	test_differential_and_stored();
	test_replay();
	test_grip_rule();
	if ( g_fail )
	{
		printf( "test_gen3_gate: %d failures\n", g_fail );
		return 1;
	}
	printf( "test_gen3_gate PASS\n" );
	return 0;
}
