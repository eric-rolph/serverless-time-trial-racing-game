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

// A stop in a straight line, the driver shifting down. `target` > 0: the
// pedal follows the slip of the front tyres and holds the worse of the two
// at `target`, with no eye on the rear wheels: a stop at the front limit.
// `target` = 0: the pedal goes to full in 33 ticks and stays there. The
// stop is measured from nine tenths of the starting speed down to 20 km/h,
// so that the foot's way to the pedal does not count.
typedef struct LimitStop
{
	float metres;		 // from 0.9 x kmh to 20 km/h
	float front_gone;	 // share of those ticks with a front wheel beyond 20 % of slip
	float rear_gone;	 // the same for a rear wheel
	float mu_f, mu_r;	 // mean force over load of each axle
	float share;		 // rear axle's part of the tyres' retarding force
	float load_f, load_r; // mean load on each axle (N)
	float kmh_mean;		 // mean speed of those ticks
} LimitStop;

static LimitStop pad_limit_stop( int bias, float kmh, float target, float wetness )
{
	pad_start_setup( 0, bias, 0u, 0 );
	sim_set_wetness( wetness );
	g_shift_wait = 0;
	pad_reach( kmh + 8.0f, kmh > 150.0f ? SIM_FLAG_BOOST : 0u, 90.0f );
	for ( int t = 0; t < 4000 && pad_kmh() > kmh; ++t )
	{
		pad_step( 0, 0, 0, 0u, 1 );
	}
	const SimStateV1* s = sim_state();
	LimitStop o = { 0 };
	double fx_f = 0.0, fx_r = 0.0, fz_f = 0.0, fz_r = 0.0, v_sum = 0.0;
	float pedal = 0.0f;
	int n = 0;
	for ( int t = 0; t < 12000 && pad_kmh() > 20.0f; ++t )
	{
		float f = fminf( s->wheels[0].slip_ratio, s->wheels[1].slip_ratio );
		float r = fminf( s->wheels[2].slip_ratio, s->wheels[3].slip_ratio );
		if ( target > 0.0f )
		{
			float err = target + f;
			pedal += err > 0.0f ? fminf( 0.03f, 0.24f * err ) : 0.8f * err;
			pedal = pedal < 0.0f ? 0.0f : ( pedal > 1.0f ? 1.0f : pedal );
		}
		else
		{
			pedal = fminf( 1.0f, pedal + 0.03f );
		}
		pad_step( 0, 0, (uint32_t)( pedal * 65535.0f ), 0u, 1 );
		if ( pad_kmh() > 0.9f * kmh )
		{
			continue;
		}
		o.metres += s->speed / 400.0f;
		o.front_gone += f < PAD_GONE;
		o.rear_gone += r < PAD_GONE;
		fx_f -= sim_tire_fx( 0 ) + sim_tire_fx( 1 );
		fx_r -= sim_tire_fx( 2 ) + sim_tire_fx( 3 );
		fz_f += sim_tire_load( 0 ) + sim_tire_load( 1 );
		fz_r += sim_tire_load( 2 ) + sim_tire_load( 3 );
		v_sum += pad_kmh();
		n++;
	}
	sim_set_wetness( 0.0f );
	if ( n > 0 )
	{
		o.front_gone /= (float)n;
		o.rear_gone /= (float)n;
		o.mu_f = (float)( fx_f / fz_f );
		o.mu_r = (float)( fx_r / fz_r );
		o.share = (float)( fx_r / ( fx_f + fx_r ) );
		o.load_f = (float)( fz_f / n );
		o.load_r = (float)( fz_r / n );
		o.kmh_mean = (float)( v_sum / n );
	}
	return o;
}

// The same with the best of three slips for the front tyres: the shortest.
static LimitStop pad_best_stop( int bias, float kmh, float wetness )
{
	LimitStop best = { 0 };
	for ( int i = 0; i < 3; ++i )
	{
		LimitStop x = pad_limit_stop( bias, kmh, ( wetness > 0.0f ? 0.05f : 0.07f ) + 0.02f * (float)i, wetness );
		if ( i == 0 || x.metres < best.metres )
		{
			best = x;
		}
	}
	return best;
}

#endif // SIM_CAR2_PAD_H
