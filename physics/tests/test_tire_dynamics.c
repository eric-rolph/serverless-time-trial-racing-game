// Contact-patch, vehicle, session and replay checks. No display or hardware.
#include "make_test_track.h"
#include "vehicle.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>

static int failures;
#define CHECK( expr ) do { if ( !( expr ) ) { fprintf( stderr, "FAIL %d: %s\n", __LINE__, #expr ); ++failures; } } while ( 0 )

// Independent dense integration in physical units. Does not assume a
// breakaway location or use the production quadrature. The two stiffness
// directions differ, so rotating raw slip no longer preserves force.
static void reference_patch( double sx, double sy, double load, double surface, double* fx, double* fy, double* trail )
{
	const int count = 2048;
	double a = 0.077 * sqrt( load / 3500 );
	double dx = 2 * a / count;
	double mu = 1.595 * surface * fmin( 1.15, fmax( 0.70, 1 - 0.138 * ( load / 3500 - 1 ) ) );
	double x_shear = sx * 1.18;
	double y_shear = sy * 1.65 / ( 1 + 0.65 * load / 3500 );
	double shear = hypot( x_shear, y_shear );
	double sxh = x_shear / shear;
	double sxh2 = sxh * sxh;
	mu *= ( 1.0 + 0.055 * sxh2 * sxh2 );
	double force = 0, moment = 0;
	for ( int i = 0; i < count; ++i )
	{
		double x = dx * ( i + 0.5 ), r = x / a - 1;
		double limit = mu * ( 3 * load / ( 4 * a ) ) * ( 1 - r * r );
		double f = 7.20e6 * shear * x;
		if ( f > limit )
		{
			f = limit * ( 0.70 + 0.30 / ( 1 + 2.25 * ( f / limit - 1 ) ) );
		}
		force += dx * f;
		moment += dx * f * ( x - a );
	}
	*fx = force * x_shear / shear;
	*fy = force * y_shear / shear;
	*trail = moment / force;
}

static void test_shear( void )
{
	// A reversed force can return energy. Only positive net work heats the patch.
	CHECK( vehicle_slip_power( -100, 50, -3, -2 ) == 400 );
	CHECK( vehicle_slip_power( -100, 50, -3, 2 ) == 200 );
	CHECK( vehicle_slip_power( -100, 50, 3, -2 ) == 0 );
	CHECK( vehicle_tire_grip( 85 ) == 1.0f );
	CHECK( vehicle_tire_grip( 25 ) < vehicle_tire_grip( 85 ) );
	CHECK( vehicle_tire_grip( 170 ) < vehicle_tire_grip( 85 ) );

	// Rotate a braking vector through the lateral axis, deep into
	// saturation. Both components must share the same finite capacity.
	for ( int load = 1000; load <= 9000; load += 1000 )
	{
		for ( int surface = 0; surface < 2; ++surface )
		{
			float mu = surface ? 0.55f : 1.0f;
			for ( int k = 1; k <= 20; ++k )
			{
				float slip = 0.05f * k;
				float trail;
				for ( int j = 1; j < 16; ++j )
				{
					float angle = j * ( B3_PI / 32.0f );
					float fx, fy;
					float sx = -slip * cosf( angle ), sy = slip * sinf( angle );
					double rx, ry, rt;
					reference_patch( sx, sy, load, mu, &rx, &ry, &rt );
					vehicle_brush_patch_mu( sx, sy, load, 85, mu, &fx, &fy, &trail );
					CHECK( fx < 0 && fy > 0 );
					CHECK( hypot( fx - rx, fy - ry ) < 0.0005 * hypot( rx, ry ) );
					CHECK( fabs( trail - rt ) < 0.00005 );
					CHECK( hypotf( fx, fy ) <= 1.595f * 0.8424f * 1.055f * 1.15f * load * mu * 1.001f );
				}
			}
		}
		// Unpowered wheel, constant hub velocity. A small speed mismatch
		// must decay even below walking speed at the maximum transient Fz
		// using the same semi-implicit linearized brush denominator as
		// sWheelSpinIntegrate (without steady-state v/vx attenuation).
		for ( int j = 0; j < 5; ++j )
		{
			const float vx = (float[]){ 0.8f, 2.0f, 6.0f, 20.0f, 55.0f }[j];
			float slip = 0.02f;
			WheelRuntime w = { 0 };
			const float sub_dt = SIM_DT / 4;
			const float cx = 2.0f * 7.20e6f * 1.18f * 0.077f * 0.077f * ( (float)load / 3500.0f );
			const float rate = cx * 0.33f * 0.33f / 1.0f;
			const float tau_x = 0.16f * vx / ( vx * vx + 0.16f * rate );
			const float alpha_x = sub_dt / ( tau_x + sub_dt );
			const float d_tire = alpha_x * cx * 0.33f * 0.33f / vx;
			for ( int i = 0; i < 3200; ++i )
			{
				float fx, fy, trail;
				vehicle_slip_relax( &w, slip, 0.0f, vx, load, sub_dt );
				vehicle_brush_patch( w.sigma_x_rel, 0.0f, load, 85.0f, &fx, &fy, &trail );
				slip -= fx * 0.33f * 0.33f * sub_dt / ( vx * ( 1.0f + sub_dt * d_tire ) );
			}
			CHECK( fabsf( slip ) < 0.0001f );
		}
		// Verify vehicle_slip_relax converges to full target_x (zero v/vx attenuation).
		{
			WheelRuntime w = { 0 };
			for ( int i = 0; i < 800; ++i )
			{
				vehicle_slip_relax( &w, 0.10f, 0.0f, 0.8f, load, SIM_DT / 4 );
			}
			CHECK( fabsf( w.sigma_x_rel - 0.10f ) < 1.0e-4f );
		}
	}
}

static void test_water( void )
{
	RoadQuery q = { .half_width = 6.0f };
	float groove = road_wet_grip( &q, 25, 1 );
	q.lateral = 2.5f;
	float clean = road_wet_grip( &q, 25, 1 );
	CHECK( clean > groove && clean < 1 );
	CHECK( road_wet_grip( &q, 25, 0.5f ) > clean );
	q.lateral = 5.88f;
	CHECK( road_wet_grip( &q, 25, 1 ) < groove );
	q.lateral = 6.50f;
	q.kerb = 1;
	CHECK( road_wet_grip( &q, 25, 1 ) < groove );
	q.lateral = 5.30f;
	float outside = road_wet_grip( &q, 55, 1 );
	q.point = (b3Vec3){ 1, 0, 2.9f };
	float pool = road_wet_grip( &q, 55, 1 );
	CHECK( pool < outside - 0.18f && pool >= 0.35f );
	CHECK( road_wet_grip( &q, 10, 1 ) > pool );
	CHECK( road_wet_grip( &q, 55, 0 ) == 1 );
	CHECK( road_wet_grip( &q, 110, 1 ) == pool );
}

static uint64_t state_hash( void )
{
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
}

static void reach_speed( float target )
{
	const SimStateV1* s = sim_state();
	sim_reset();
	for ( int j = 0; j < 400; ++j )
	{
		sim_step( 0, 0, 65535, 0 );
	}
	float weight = 0;
	for ( int i = 0; i < 4; ++i )
	{
		weight += sim_tire_load( i );
	}
	CHECK( fabsf( weight - 800.0f * 9.81f ) < 250.0f );
	for ( int j = 0; j < 10000 && s->speed < target; ++j )
	{
		sim_step( 0, 65535, 0, sim_gear() == 1 && sim_rpm() > 7000 ? SIM_FLAG_SHIFT_UP : 0 );
	}
	CHECK( s->speed >= target && s->speed < target + 0.05f );
}

static void test_lock_release( void )
{
	const SimStateV1* s = sim_state();
	for ( int start = 10; start <= 30; start += 10 )
	{
		reach_speed( (float)start );
		float before = sim_tire_temp( 0 ), core = sim_tire_core( 0 );
		for ( int i = 0; i < 160; ++i )
		{
			sim_step( 0, 0, 65535, 0 );
		}
		CHECK( s->wheels[0].slip_ratio < -0.99f );
		CHECK( sim_tire_temp( 0 ) > before + 1.0f );
		CHECK( fabsf( sim_tire_core( 0 ) - core ) < 0.2f * ( sim_tire_temp( 0 ) - before ) );
		CHECK( sim_tire_fx( 0 ) < -500.0f );
		CHECK( sim_tire_load( 0 ) > sim_tire_load( 2 ) );
		CHECK( sim_tire_utilization( 0 ) > 0.6f && sim_tire_utilization( 0 ) <= 1.0f );
		CHECK( sim_tire_grip( 0 ) == vehicle_tire_grip_eff( sim_tire_temp( 0 ), sim_tire_core( 0 ) ) );
		float peak = 0;
		int settle = 0;
		for ( int i = 0; i < 200; ++i )
		{
			sim_step( 0, 0, 0, 0 );
			float slip = s->wheels[0].slip_ratio;
			peak = fmaxf( peak, slip );
			if ( fabsf( slip ) > 0.04f )
			{
				settle = i + 1;
			}
		}
		printf( "%d m/s lock test: overshoot %.2f%%, settled within 4%% at %.1f ms\n", start, 100 * peak, 2.5 * settle );
		CHECK( peak < 0.08f && settle < 40 );
	}
}

static float stop( float wetness )
{
	sim_set_wetness( wetness );
	reach_speed( 20.0f );
	const SimStateV1* s = sim_state();
	float x = s->pos[0], z = s->pos[2];
	for ( int j = 0; j < 2000 && s->speed > 0.5f; ++j )
	{
		sim_step( 0, 0, 65535, 0 );
	}
	CHECK( s->speed <= 0.5f );
	return hypotf( x - s->pos[0], z - s->pos[2] );
}

// Start both phases from the same hot tire, speed and position. With the
// brakes held after a stop, the extra cooling comes from water contact.
static float post_stop_cooling( float wetness )
{
	stop( 0.0f );
	for ( int i = 0; i < 400; ++i )
	{
		sim_step( 0, 0, 65535, 0 );
	}
	float initial = sim_tire_temp( 0 );
	sim_set_wetness( wetness );
	for ( int i = 0; i < 2000; ++i )
	{
		sim_step( 0, 0, 65535, 0 );
	}
	return initial - sim_tire_temp( 0 );
}

static void test_wet_replay( void )
{
	uint16_t log[2000][4] = { { 0 } };
	sim_set_wetness( 1 );
	sim_reset();
	for ( int i = 0; i < 2000; ++i )
	{
		log[i][0] = i >= 1500 ? 2000 : 0;
		log[i][1] = i < 1500 ? 50000 : 0;
		log[i][2] = i >= 1500 ? 23000 : 0;
		sim_step( log[i][0], log[i][1], log[i][2], 0 );
		for ( int k = 0; k < 4; ++k )
		{
			CHECK( isfinite( sim_tire_fy( k ) ) && isfinite( sim_tire_fx( k ) ) );
			CHECK( sim_tire_utilization( k ) >= 0 && sim_tire_utilization( k ) <= 1 );
		}
	}
	uint64_t wet = state_hash();
	sim_reset();
	sim_replay( (sim_ptr_t)log, 2000 );
	CHECK( state_hash() == wet );
	sim_set_wetness( 0 );
	sim_reset();
	sim_replay( (sim_ptr_t)log, 2000 );
	CHECK( state_hash() != wet );
}

// Automated 80 km/h (22.22 m/s) modulated threshold vs 100%-locked braking
// comparison ([C6]): full lockup must take at least 14.4 % longer in the dry
// and 13.3 % in the wet, and the threshold stop must not lock the front wheels.
static float stop_80kmh( float wetness, int modulated )
{
	sim_set_wetness( wetness );
	reach_speed( 22.2222f );
	const SimStateV1* s = sim_state();
	float x0 = s->pos[0], z0 = s->pos[2];
	float b_nom = wetness > 0.5f ? 0.50f : 0.82f;
	float prev_sr = 0.0f;
	int lock_ticks = 0;
	for ( int j = 0; j < 4000 && s->speed * 3.6f > 1.0f; ++j )
	{
		float brake = 1.0f;
		if ( modulated )
		{
			float sr_f = fminf( s->wheels[0].slip_ratio, s->wheels[1].slip_ratio );
			float sr_r = fminf( s->wheels[2].slip_ratio, s->wheels[3].slip_ratio );
			float sr_min = fminf( sr_f, sr_r );
			float dsr = sr_min - prev_sr;
			prev_sr = sr_min;
			if ( s->speed * 3.6f > 6.0f )
			{
				// Smooth proportional-lead threshold braking regulator holding
				// peak slip (~-11.5% wet / -13.0% dry) without locking any wheel.
				float target = wetness > 0.5f ? -0.115f : -0.130f;
				float kp = wetness > 0.5f ? 2.5f : 3.0f;
				float ki = wetness > 0.5f ? 0.012f : 0.015f;
				float err = ( sr_min + 3.0f * dsr ) - target;
				b_nom = fmaxf( 0.30f, fminf( 0.95f, b_nom + err * ki ) );
				brake = fmaxf( 0.25f, fminf( 1.0f, b_nom + err * kp ) );
			}
			else
			{
				brake = b_nom;
			}
		}
		sim_step( 0, 0, (uint32_t)( brake * 65535.0f + 0.5f ), 0 );
		if ( s->speed * 3.6f >= 10.0f && fminf( s->wheels[0].slip_ratio, s->wheels[1].slip_ratio ) <= -0.95f )
		{
			lock_ticks++;
		}
	}
	CHECK( s->speed * 3.6f <= 1.0f );
	if ( modulated )
	{
		CHECK( lock_ticks == 0 );
	}
	return hypotf( s->pos[0] - x0, s->pos[2] - z0 );
}

static void test_lockup_penalty( void )
{
	float dry_lock = stop_80kmh( 0.0f, 0 );
	float dry_thr = stop_80kmh( 0.0f, 1 );
	float wet_lock = stop_80kmh( 1.0f, 0 );
	float wet_thr = stop_80kmh( 1.0f, 1 );
	printf( "80 km/h lockup penalty: dry %.2f vs %.2f m (adv +%.2f m); wet %.2f vs %.2f m (adv +%.2f m)\n",
			(double)dry_lock, (double)dry_thr, (double)( dry_lock - dry_thr ), (double)wet_lock, (double)wet_thr,
			(double)( wet_lock - wet_thr ) );
	CHECK( dry_lock >= 1.144f * dry_thr );
	CHECK( wet_lock >= 1.133f * wet_thr );
	sim_set_wetness( 0.0f );
}

int main( void )
{
	test_shear();
	test_water();
	CHECK( sim_tire_grip( 0 ) == 0 && sim_tire_load( 0 ) == 0 );
	size_t size;
	uint8_t* blob = make_test_track_ex( &size, 9000, 9000, 4096, 20, 30 );
	if ( !blob || sim_load_track( (sim_ptr_t)blob, (uint32_t)size ) != 0 )
	{
		free( blob );
		return 1;
	}
	CHECK( sim_tire_load( 4 ) == 0 && sim_tire_utilization( UINT32_MAX ) == 0 );
	test_lock_release();
	test_lockup_penalty();
	float dry = stop( 0 ), damp = stop( 0.5f ), wet = stop( 1 );
	printf( "20 m/s stopping distances: dry %.2f, damp %.2f, wet %.2f m\n", dry, damp, wet );
	CHECK( wet > damp && damp > dry && wet > 1.1f * dry );
	CHECK( stop( 2 ) == wet && stop( -1 ) == dry );
	float dry_drop = post_stop_cooling( 0 );
	float wet_drop = post_stop_cooling( 1 );
	printf( "5 s of stationary cooling: dry %.2f, wet %.2f C\n", dry_drop, wet_drop );
	CHECK( dry_drop > 0 && wet_drop > dry_drop + 0.5f );
	test_wet_replay();
	free( blob );
	return failures ? 1 : 0;
}
