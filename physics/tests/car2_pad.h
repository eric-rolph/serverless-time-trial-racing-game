// car2_pad.h — the test pad and the scripted driver shared by test_car2.c and
// brake_envelope.c (docs/DRIVING-NEXT.md §11 and §14, package 2).
//
// The pad is the flat side of an ellipse 24 km long with a road 300 m wide:
// a car that never steers stays on plain asphalt for more than 8 km, which is
// room for a run to top speed and a stop. The file is track version 2, or
// version 3 with the feature bits asked for.

#ifndef SIM_CAR2_PAD_H
#define SIM_CAR2_PAD_H

#include "gen3.h"
#include "make_test_track.h"
#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define PAD_SRF1 0x31465253u
#define KMH 3.6f
#define G 9.81f

typedef struct Blob
{
	uint8_t* p;
	size_t len;
} Blob;

static Blob pad_make( uint32_t features, int version )
{
	size_t n = 0;
	uint8_t* v1 = make_test_track_ex( &n, 12000.0f, 600.0f, 16384u, 300.0f, 170.0f );
	Blob b = { (uint8_t*)malloc( n + 4 + 16 ), n + 4 };
	memcpy( b.p, v1, n );
	free( v1 );
	b.p[4] = 2;
	memset( b.p + n, 0, 4 ); // prop count
	if ( version == 3 )
	{
		// SRF1 format 1: the header alone, with the feature bits.
		uint32_t head[4] = { PAD_SRF1, 8u, 1u, features };
		b.p[4] = 3;
		memcpy( b.p + b.len, head, 16 );
		b.len += 16;
	}
	return b;
}

static int32_t pad_load( uint32_t features, int version )
{
	Blob b = pad_make( features, version );
	int32_t rc = sim_load_track( (sim_ptr_t)b.p, (uint32_t)b.len );
	free( b.p );
	return rc;
}

static uint64_t pad_hash( void )
{
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
}

static float pad_kmh( void )
{
	return sim_state()->speed * KMH;
}

static uint32_t pad_ctl( uint32_t which, int down )
{
	return ( which << SIM_FLAG_CTL_SHIFT ) | ( down ? SIM_FLAG_CTL_DOWN : 0u );
}

// Reset with a wing and a balance, stand for two seconds, then move a
// control by `clicks` steps.
static void pad_start_setup( int wing, int bias, uint32_t which, int clicks )
{
	sim_reset();
	sim_set_setup( wing, bias, 0 );
	for ( int t = 0; t < 800; ++t )
	{
		sim_step( 0, 0, 65535, 0u );
	}
	for ( int n = 0; n < 8; ++n )
	{
		sim_step( 0, 0, 65535, which != 0u && n < abs( clicks ) ? pad_ctl( which, clicks < 0 ) : 0u );
		sim_step( 0, 0, 65535, 0u );
	}
}

static void pad_start( uint32_t which, int clicks )
{
	pad_start_setup( 0, 0, which, clicks );
}

// One tick with the gearbox worked by rule: up at 7,250 on the kernel's
// scale, down below 4,300 when `down` is set, never twice within 0.15 s.
static int g_shift_wait;
static void pad_step( int32_t steer, uint32_t throttle, uint32_t brake, uint32_t flags, int down )
{
	if ( g_shift_wait > 0 )
	{
		g_shift_wait--;
	}
	else if ( sim_rpm() > 7250.0f && sim_gear() < 8 && throttle > 0u )
	{
		flags |= SIM_FLAG_SHIFT_UP;
		g_shift_wait = 60;
	}
	else if ( down && sim_rpm() < 4300.0f && sim_gear() > 1 )
	{
		flags |= SIM_FLAG_SHIFT_DOWN;
		g_shift_wait = 60;
	}
	sim_step( steer, throttle, brake, flags );
}

// Full throttle until `kmh`, at most `seconds`. Returns the ticks used.
static int pad_reach( float kmh, uint32_t flags, float seconds )
{
	int t = 0;
	for ( ; t < (int)( seconds * 400.0f ) && pad_kmh() < kmh; ++t )
	{
		pad_step( 0, 65535, 0, flags, 0 );
	}
	return t;
}

// Which axle locks first when the pedal goes down in a straight line: the
// car runs to a little above `kmh`, coasts down to it, and the pedal rises to
// full in `ramp` ticks and stays there. With `down` the driver shifts down as the
// engine speed falls; without, the gear is held. A wheel counts as gone at
// a slip of -0.2: well past the peak of the tyre near -0.12 and on its way to
// standing still. (A rear wheel hangs on the engine and takes longer than a
// front one to stop turning altogether, so waiting for that would flatter
// the rear axle.) Returns the ticks by which the rear axle locked after the
// front one (< 0: the rear locked first; 9999: the rear never did; -9999:
// only the rear did; 0 with both at -1: nothing locked).
#define PAD_GONE ( -0.2f )
typedef struct LockRun
{
	int front, rear; // tick of the ramp, -1 = never
	float at_kmh;	 // speed when the first axle locked
} LockRun;

static int pad_lock_order( int wing, int bias, float kmh, int ramp, int down, LockRun* out )
{
	pad_start_setup( wing, bias, 0u, 0 );
	g_shift_wait = 0;
	pad_reach( kmh + 10.0f, kmh > 150.0f ? SIM_FLAG_BOOST : 0u, 60.0f );
	for ( int t = 0; t < 4000 && pad_kmh() > kmh; ++t )
	{
		pad_step( 0, 0, 0, 0u, 1 );
	}
	LockRun r = { -1, -1, 0.0f };
	for ( int t = 0; t < 3200 && ( r.front < 0 || r.rear < 0 ) && pad_kmh() > 8.0f; ++t )
	{
		float pedal = (float)( t + 1 ) / (float)ramp;
		pad_step( 0, 0, pedal >= 1.0f ? 65535u : (uint32_t)( pedal * 65535.0f ), 0u, down );
		const SimStateV1* s = sim_state();
		int front = s->wheels[0].slip_ratio < PAD_GONE || s->wheels[1].slip_ratio < PAD_GONE;
		int rear = s->wheels[2].slip_ratio < PAD_GONE || s->wheels[3].slip_ratio < PAD_GONE;
		if ( ( front || rear ) && r.front < 0 && r.rear < 0 )
		{
			r.at_kmh = pad_kmh();
		}
		if ( front && r.front < 0 )
		{
			r.front = t;
		}
		if ( rear && r.rear < 0 )
		{
			r.rear = t;
		}
		// Once one axle has gone the other has 0.2 s to follow.
		if ( ( r.front >= 0 && t - r.front > 80 ) || ( r.rear >= 0 && t - r.rear > 80 ) )
		{
			break;
		}
	}
	if ( out )
	{
		*out = r;
	}
	if ( r.rear < 0 )
	{
		return r.front < 0 ? 0 : 9999;
	}
	return r.front < 0 ? -9999 : r.rear - r.front;
}

#endif // SIM_CAR2_PAD_H
