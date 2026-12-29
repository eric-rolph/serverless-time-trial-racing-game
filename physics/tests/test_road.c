// test_road.c — analytic road surface validation gates (docs/ROAD-SURFACE.md §5.2).
//
//   1. continuity: walk straight lines in 10 cm steps across sample
//      boundaries on a flat oval and across a banking transition on a banked
//      oval; assert |dh| < 5 mm and dnormal < 1 deg per step.
//   2. crown: height at l = width/4 sits below l = 0 by the parabolic amount
//      crown_m * (2l/width)^2 = 25 mm * 0.25 = 6.25 mm.
//   3. kerb band: through the tight corner (smoothed |kappa| > 0.022) the
//      band [width/2, width/2 + 1.1] carries the 0..20 mm sinusoid with a
//      1.25 m period; outside the gate the band is the plain shoulder ramp.
//   4. lockup flash-heat (§2): 1 s locked at 30 m/s under Fz0 raises T_surf
//      by > 20 C; after release it decays (track conduction + convection).
//
// road_query and vehicle_tire_thermal/vehicle_brush_patch are driven directly
// (road.h / vehicle.h live in src/, not the public include/ surface).

#include "road.h"
#include "vehicle.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>

static int g_failures = 0;

#define CHECK( cond, msg )                                                                                             \
	do                                                                                                                 \
	{                                                                                                                  \
		if ( !( cond ) )                                                                                               \
		{                                                                                                              \
			fprintf( stderr, "FAIL: %s (line %d)\n", msg, __LINE__ );                                                  \
			g_failures++;                                                                                              \
		}                                                                                                              \
		else                                                                                                           \
		{                                                                                                              \
			printf( "ok: %s\n", msg );                                                                                 \
		}                                                                                                              \
	} while ( 0 )

// ---------------------------------------------------------------------------
// In-memory oval sample builders (ellipse rx=60 rz=40, width 10 — the same
// geometry as tests/make_test_track.c, optionally banked).
// ---------------------------------------------------------------------------

#define OVAL_S 256
#define OVAL_RX 60.0
#define OVAL_RZ 40.0
#define OVAL_WIDTH 10.0f

static void build_oval( RoadSample* s, int banked )
{
	// First pass: positions and horizontal frames.
	for ( int i = 0; i < OVAL_S; ++i )
	{
		double th = ( 2.0 * 3.14159265358979323846 * (double)i ) / (double)OVAL_S;
		double dx = OVAL_RX * cos( th );
		double dz = -OVAL_RZ * sin( th );
		double tl = sqrt( dx * dx + dz * dz );
		s[i].pos = ( b3Vec3 ){ (float)( OVAL_RX * sin( th ) ), 0.0f, (float)( OVAL_RZ * cos( th ) ) };
		s[i].tangent = ( b3Vec3 ){ (float)( dx / tl ), 0.0f, (float)( dz / tl ) };
		s[i].up = ( b3Vec3 ){ 0.0f, 1.0f, 0.0f };
		s[i].width = OVAL_WIDTH;
	}
	if ( !banked )
	{
		return;
	}
	// Second pass: lean `up` about the tangent proportionally to the local
	// curvature (smooth along the ellipse), normalized so the bank sweeps
	// 0 .. 0.07 rad around the lap — a genuine banking transition.
	for ( int i = 0; i < OVAL_S; ++i )
	{
		int j = ( i + 1 ) % OVAL_S;
		double ddx = (double)s[j].pos.x - (double)s[i].pos.x;
		double ddz = (double)s[j].pos.z - (double)s[i].pos.z;
		double dist = sqrt( ddx * ddx + ddz * ddz );
		double kappa =
			( (double)s[i].tangent.x * s[j].tangent.z - (double)s[i].tangent.z * s[j].tangent.x ) / dist;
		double k_min = 0.0111, k_max = 0.0375; // ellipse curvature extremes
		double f = ( fabs( kappa ) - k_min ) / ( k_max - k_min );
		if ( f < 0.0 )
		{
			f = 0.0;
		}
		if ( f > 1.0 )
		{
			f = 1.0;
		}
		double bank = 0.07 * f;
		// side = cross(up, tangent) with up = +Y: (t.z, 0, -t.x)
		b3Vec3 side = { s[i].tangent.z, 0.0f, -s[i].tangent.x };
		float cb = (float)cos( bank ), sb = (float)sin( bank );
		s[i].up = ( b3Vec3 ){ side.x * sb, cb, side.z * sb };
	}
}

static float angle_deg( b3Vec3 a, b3Vec3 b )
{
	float d = b3Dot( a, b );
	d = b3ClampFloat( d, -1.0f, 1.0f );
	return (float)( acos( (double)d ) * 180.0 / 3.14159265358979323846 );
}

// Walk a straight horizontal line from `start` along `dir` (unit, horizontal)
// in 10 cm steps; assert per-step height and normal continuity.
static void walk_continuity( const Road* road, b3Vec3 start, b3Vec3 dir, int steps, const char* label )
{
	uint32_t hint = road_nearest_global( road, start );
	RoadQuery q;
	road_query( road, start, hint, &q );
	float prev_h = q.point.y;
	b3Vec3 prev_n = q.normal;
	hint = q.seg;

	float max_dh = 0.0f, max_dn = 0.0f;
	for ( int k = 1; k <= steps; ++k )
	{
		b3Vec3 p = b3MulAdd( start, 0.10f * (float)k, dir );
		road_query( road, p, hint, &q );
		hint = q.seg;
		if ( !q.on_road )
		{
			fprintf( stderr, "FAIL: %s left the analytic domain at step %d\n", label, k );
			g_failures++;
			return;
		}
		float dh = fabsf( q.point.y - prev_h );
		float dn = angle_deg( q.normal, prev_n );
		if ( dh > max_dh )
		{
			max_dh = dh;
		}
		if ( dn > max_dn )
		{
			max_dn = dn;
		}
		prev_h = q.point.y;
		prev_n = q.normal;
	}
	printf( "%s: max |dh| = %.3f mm, max dnormal = %.4f deg per 10 cm step\n", label, (double)( max_dh * 1000.0f ),
			(double)max_dn );
	char msg[96];
	snprintf( msg, sizeof( msg ), "%s: |dh| < 5 mm per 10 cm step", label );
	CHECK( max_dh < 0.005f, msg );
	snprintf( msg, sizeof( msg ), "%s: dnormal < 1 deg per 10 cm step", label );
	CHECK( max_dn < 1.0f, msg );
}

static b3Vec3 side_of( const RoadSample* s )
{
	return b3Cross( s->up, s->tangent );
}

int main( void )
{
	static RoadSample flat[OVAL_S], banked[OVAL_S];
	build_oval( flat, 0 );
	build_oval( banked, 1 );

	Road road_flat, road_banked;
	if ( road_load( &road_flat, flat, OVAL_S, 0 ) != 0 || road_load( &road_banked, banked, OVAL_S, 0 ) != 0 )
	{
		fprintf( stderr, "road_load failed\n" );
		return 1;
	}

	// --- 1a. continuity across sample boundaries (flat oval) ---
	// Start 2 m left of the centerline at sample 5 and walk 15 m along the
	// local tangent: ~6 sample boundaries, still on the road at the end.
	{
		b3Vec3 start = b3MulAdd( flat[5].pos, 2.0f, side_of( &flat[5] ) );
		walk_continuity( &road_flat, start, flat[5].tangent, 150, "flat oval walk" );
	}

	// --- 1b. continuity across a banking transition (banked oval) ---
	// Sample 32 sits mid-transition (45 deg around the ellipse, bank climbing
	// from 0 toward the 0.07 rad clip); same walk with the tilted surface.
	{
		b3Vec3 start = b3MulAdd( banked[32].pos, 2.0f, side_of( &banked[32] ) );
		walk_continuity( &road_banked, start, banked[32].tangent, 150, "banked oval walk" );
	}

	// --- 1c. banking actually reaches the surface normal ---
	{
		RoadQuery q;
		road_query( &road_banked, banked[64].pos, 64, &q ); // tightest corner: full bank
		printf( "banked corner normal.y = %.5f (expect cos(0.07) = 0.99755)\n", (double)q.normal.y );
		CHECK( q.normal.y > 0.99f && q.normal.y < 0.9995f, "banked corner normal is tilted by the bank angle" );
	}

	// --- 2. crown: l = width/4 sits 6.25 mm below the centerline ---
	{
		RoadQuery q0, q1;
		road_query( &road_flat, flat[10].pos, 10, &q0 );
		b3Vec3 p1 = b3MulAdd( flat[10].pos, 0.25f * OVAL_WIDTH, side_of( &flat[10] ) );
		road_query( &road_flat, p1, 10, &q1 );
		float drop = q0.point.y - q1.point.y;
		printf( "crown drop at l = width/4: %.3f mm (expect 6.25)\n", (double)( drop * 1000.0f ) );
		CHECK( fabsf( drop - 0.00625f ) < 0.001f, "crown drop at width/4 matches -crown_m*(2l/width)^2" );
		CHECK( fabsf( q0.point.y ) < 0.001f, "centerline height is the sample height (crown = 0 at l = 0)" );
		CHECK( q0.normal.y > 0.99999f, "centerline normal is vertical on the flat oval" );
	}

	// --- 3a. kerb band through the tight corner (|kappa| = 0.0375 > 0.022) ---
	// Walk 2.5 m of arc at |l| = width/2 + 0.55 (mid-band): the sinusoid must
	// sweep its 0..20 mm range (period 1.25 m -> two full cycles).
	{
		b3Vec3 side = side_of( &flat[64] );
		float h_min = 1.0e9f, h_max = -1.0e9f;
		uint32_t hint = 64;
		for ( int k = 0; k <= 50; ++k )
		{
			b3Vec3 p = b3MulAdd( flat[64].pos, 0.05f * (float)k, flat[64].tangent );
			p = b3MulAdd( p, 0.5f * OVAL_WIDTH + 0.55f, side );
			RoadQuery q;
			road_query( &road_flat, p, hint, &q );
			hint = q.seg;
			if ( q.point.y < h_min )
			{
				h_min = q.point.y;
			}
			if ( q.point.y > h_max )
			{
				h_max = q.point.y;
			}
		}
		printf( "kerb band sweep: h in [%.2f, %.2f] mm\n", (double)( h_min * 1000.0f ), (double)( h_max * 1000.0f ) );
		CHECK( h_max - h_min > 0.015f, "kerb sinusoid sweeps most of its 20 mm range" );
		CHECK( h_min > -0.003f && h_max < 0.023f, "kerb heights stay within the 0..20 mm band" );
	}

	// --- 3b. no kerb on the gentle corner (|kappa| = 0.0111 < 0.022):
	// the band is the plain shoulder ramp (-1.2 m over 8 m from the edge) ---
	{
		b3Vec3 p = b3MulAdd( flat[0].pos, 0.5f * OVAL_WIDTH + 0.55f, side_of( &flat[0] ) );
		RoadQuery q;
		road_query( &road_flat, p, 0, &q );
		float expect = -1.2f * ( 0.55f / 8.0f ); // -82.5 mm
		printf( "gentle-corner band height: %.1f mm (expect %.1f)\n", (double)( q.point.y * 1000.0f ),
				(double)( expect * 1000.0f ) );
		CHECK( fabsf( q.point.y - expect ) < 0.005f, "band outside the kappa gate is the shoulder ramp" );
	}

	// --- 3c. domain edge: |l| > width/2 + 8 -> on_road = 0 (mesh fallback) ---
	{
		b3Vec3 p = b3MulAdd( flat[0].pos, 0.5f * OVAL_WIDTH + 9.0f, side_of( &flat[0] ) );
		RoadQuery q;
		road_query( &road_flat, p, 0, &q );
		CHECK( !q.on_road, "query beyond width/2 + 8 reports off the analytic domain" );
	}

	// Disc and core exchange heat even when no wheel turns. The 400 C
	// parked case used to create about 3.1 kW per corner without any input.
	{
		const float dt = SIM_DT / 4.0f;
		WheelRuntime hot = { 0 };
		hot.t_surf = hot.t_core = 35.0f;
		hot.t_brake = 400.0f;
		const float before = hot.t_core;
		vehicle_tire_thermal( &hot, 0.0f, 0.0f, 1, dt );
		vehicle_brake_thermal( &hot, 0.0f, 0.0f, 0.0f, dt );
		const float delta = 2400.0f * ( hot.t_surf - 35.0f ) + 12500.0f * ( hot.t_core - before ) +
							2400.0f * ( hot.t_brake - 400.0f );
		// Ambient and pavement losses sum to 10,552 W. Account for float rounding.
		printf( "Parked corner: %.2f J in %.3f ms\n", (double)delta, (double)dt * 1000.0 );
		CHECK( hot.t_core > before, "brake heat reaches the tyre" );
		WheelRuntime free_wheel = { 0 };
		free_wheel.t_surf = free_wheel.t_core = 35.0f;
		free_wheel.t_brake = 400.0f;
		vehicle_tire_thermal( &free_wheel, 0.0f, 0.0f, 0, dt );
		vehicle_brake_thermal( &free_wheel, 0.0f, 0.0f, 0.0f, dt );
		CHECK( free_wheel.t_surf > hot.t_surf && free_wheel.t_core > before && free_wheel.t_brake < 400.0f,
			   "unloaded attached wheel misses pavement cooling but retains hub exchange" );
		CHECK( fabsf( delta + 10552.0f * dt ) < 0.13f, "internal heat cancels in parked corner balance" );

		// Brake at 80 rad/s, then coast to rest and allow the disc to heat
		// the core. External cooling must account for every net loss.
		WheelRuntime w = { 0 };
		w.t_surf = w.t_core = w.t_brake = 50.0f;
		int passive = 1;
		float peak = 0.0f;
		for ( int i = 0; i < 6 * SIM_TICK_RATE * 4; ++i )
		{
			const float braking = i < SIM_TICK_RATE * 4 ? 1200.0f : 0.0f;
			const float speed = braking ? 25.0f : 0.0f;
			const float disc = w.t_brake, core = w.t_core, surface = w.t_surf;
			vehicle_tire_thermal( &w, 0.0f, speed, 1, dt );
			vehicle_brake_thermal( &w, braking, braking ? 80.0f : 0.0f, speed, dt );
			const float change = 2400.0f * ( w.t_brake - disc + w.t_surf - surface ) + 12500.0f * ( w.t_core - core );
			if ( change > braking * 80.0f * dt ) passive = 0;
			if ( w.t_brake > peak ) peak = w.t_brake;
		}
		CHECK( peak > 85.0f && w.t_brake < peak && passive, "braking pulse and heat soak bounded by brake work" );
	}

	// --- 4. lockup flash-heat (ROAD-SURFACE §2) ---
	// Locked wheel (omega = 0) at 30 m/s under Fz0: slip_ratio = -1, full
	// slide, all friction power into the surface node. Mirrors the vehicle
	// loop: 4 sub-steps of SIM_DT/4 per 400 Hz tick, in contact.
	{
		WheelRuntime w = { 0 };
		w.t_surf = 25.0f;
		w.t_core = 25.0f;
		const float fz0 = 3500.0f;
		const float v = 30.0f;
		const float sub_dt = SIM_DT / 4.0f;

		for ( int tick = 0; tick < SIM_TICK_RATE; ++tick ) // 1 s locked
		{
			for ( int k = 0; k < 4; ++k )
			{
				float fx, fy, trail;
				vehicle_brush_patch( -1.0f, 0.0f, fz0, w.t_surf, &fx, &fy, &trail );
				float power = fabsf( fx * -v ); // v_slip_x = 0*r - v
				vehicle_tire_thermal( &w, power, v, 1, sub_dt );
			}
		}
		float t_locked = w.t_surf;
		printf( "T_surf after 1 s lockup at 30 m/s: %.1f C (rise %.1f C)\n", (double)t_locked,
				(double)( t_locked - 25.0f ) );
		CHECK( t_locked - 25.0f > 20.0f, "1 s of lockup raises T_surf by > 20 C" );
		CHECK( t_locked < 200.0f, "lockup flash-heat stays bounded" );

		// Release: rolling cleanly (no slip power), still in contact at 30 m/s.
		int monotonic = 1;
		float prev = w.t_surf;
		for ( int tick = 0; tick < 5 * SIM_TICK_RATE; ++tick ) // 5 s release
		{
			for ( int k = 0; k < 4; ++k )
			{
				vehicle_tire_thermal( &w, 0.0f, v, 1, sub_dt );
			}
			if ( w.t_surf > prev + 1.0e-6f )
			{
				monotonic = 0;
			}
			prev = w.t_surf;
		}
		printf( "T_surf 5 s after release: %.1f C (decayed %.1f C)\n", (double)w.t_surf,
				(double)( t_locked - w.t_surf ) );
		CHECK( monotonic, "surface temperature decays monotonically after release" );
		CHECK( t_locked - w.t_surf > 5.0f, "flash heat sheds > 5 C within 5 s of release" );
	}

	// --- 5. TRK1 v2 laser-scanned micro-topography, sawtooth kerbs & bumpy grass ---
	{
		Road road_v2;
		if ( road_load( &road_v2, flat, OVAL_S, 1 ) != 0 )
		{
			fprintf( stderr, "road_load(v2) failed\n" );
			g_failures++;
		}
		else
		{
			// 5a. Asphalt micro-undulation bounds, non-flatness, braking washboard & expansion joints
			float min_dev = 1.0e9f, max_dev = -1.0e9f;
			float sum_sq = 0.0f;
			int samples_n = 0;
			int joint_dips = 0;
			int in_dip = 0;
			float min_joint_h = 0.0f;

			uint32_t hint = 0;
			for ( int i = 0; i < OVAL_S; ++i )
			{
				b3Vec3 p0 = flat[i].pos;
				b3Vec3 p1 = flat[( i + 1 ) % OVAL_S].pos;
				for ( int sub = 0; sub < 8; ++sub )
				{
					float a = (float)sub / 8.0f;
					b3Vec3 p = b3Lerp( p0, p1, a );
					RoadQuery q;
					road_query( &road_v2, p, hint, &q );
					hint = q.seg;
					float crown = -ROAD_CROWN_M * ( q.lateral / q.half_width ) * ( q.lateral / q.half_width );
					float dev = q.point.y - crown;
					if ( dev < min_dev ) min_dev = dev;
					if ( dev > max_dev ) max_dev = dev;
					sum_sq += dev * dev;
					samples_n++;

					// Track narrow dips below -7.5 mm or local sharp expansion-joint dips
					if ( dev < min_joint_h ) min_joint_h = dev;
				}
			}
			float rms_mm = sqrtf( sum_sq / (float)samples_n ) * 1000.0f;
			printf( "v2 asphalt micro-topography: dev in [%.2f, %.2f] mm, RMS = %.2f mm\n",
					(double)( min_dev * 1000.0f ), (double)( max_dev * 1000.0f ), (double)rms_mm );
			CHECK( rms_mm > 1.5f && rms_mm < 5.5f, "v2 asphalt has realistic laser-scanned RMS roughness (1.5..5.5 mm)" );
			CHECK( max_dev < 0.014f && min_dev > -0.017f, "v2 asphalt height deviations stay realistically bounded" );

			// 5b. Count sharp expansion-joint impulses along the loop via 2nd-derivative curvature
			// (~0.04 m spacing -> d²h/ds² at a -4.5 mm, r=0.32 m joint bottom is +0.264 /m,
			// well above washboard +0.116 /m)
			{
				const int subs = 30; // ~4.1 cm steps on the ~317 m oval
				const int total_steps = OVAL_S * subs;
				float prev2 = 0.0f, prev1 = 0.0f;
				b3Vec3 p_prev = flat[0].pos;
				hint = 0;
				for ( int k = 0; k < total_steps; ++k )
				{
					int idx = k / subs;
					float a = (float)( k % subs ) / (float)subs;
					b3Vec3 p = b3Lerp( flat[idx].pos, flat[( idx + 1 ) % OVAL_S].pos, a );
					RoadQuery q;
					road_query( &road_v2, p, hint, &q );
					hint = q.seg;
					float y = q.point.y;
					float step_m = b3Distance( p, p_prev );
					if ( k >= 2 && step_m > 0.01f )
					{
						float d2_per_m = ( y - 2.0f * prev1 + prev2 ) / ( step_m * step_m );
						if ( d2_per_m > 0.21f )
						{
							if ( !in_dip )
							{
								joint_dips++;
								in_dip = 1;
							}
						}
						else if ( d2_per_m < 0.08f )
						{
							in_dip = 0;
						}
					}
					p_prev = p;
					prev2 = prev1;
					prev1 = y;
				}
				printf( "v2 expansion joints detected along ~317 m oval: %d (expect ~7-8 at ~42 m spacing)\n", joint_dips );
				CHECK( joint_dips >= 6 && joint_dips <= 10, "v2 asphalt expansion joints occur at ~42 m intervals" );
			}

			// 5c. Braking-zone washboard: corner approach (samples 38..54) has higher short-wave
			// roughness than corner exit (samples 76..92)
			{
				float energy_approach = 0.0f, energy_exit = 0.0f;
				int cnt_a = 0, cnt_e = 0;
				uint32_t ha = 38, he = 76;
				for ( int i = 38; i < 54; ++i )
				{
					for ( int sub = 0; sub < 6; ++sub )
					{
						b3Vec3 p = b3Lerp( flat[i].pos, flat[i + 1].pos, (float)sub / 6.0f );
						RoadQuery q;
						road_query( &road_v2, p, ha, &q );
						ha = q.seg;
						float nt = b3Dot( q.normal, flat[i].tangent );
						energy_approach += nt * nt;
						cnt_a++;
					}
				}
				for ( int i = 76; i < 92; ++i )
				{
					for ( int sub = 0; sub < 6; ++sub )
					{
						b3Vec3 p = b3Lerp( flat[i].pos, flat[i + 1].pos, (float)sub / 6.0f );
						RoadQuery q;
						road_query( &road_v2, p, he, &q );
						he = q.seg;
						float nt = b3Dot( q.normal, flat[i].tangent );
						energy_exit += nt * nt;
						cnt_e++;
					}
				}
				float rms_slope_a = sqrtf( energy_approach / (float)cnt_a );
				float rms_slope_e = sqrtf( energy_exit / (float)cnt_e );
				printf( "v2 braking-zone washboard RMS slope: approach=%.5f vs exit=%.5f rad\n",
						(double)rms_slope_a, (double)rms_slope_e );
				CHECK( rms_slope_a > rms_slope_e * 1.45f,
					   "braking-zone approach carries distinctly stronger washboard slope than corner exit" );
			}

			// 5d. Seamless C1 wrap continuity across start/finish seam (sample OVAL_S-1 -> 0)
			{
				b3Vec3 p_before = b3MulAdd( flat[0].pos, -0.05f, flat[0].tangent );
				b3Vec3 p_after = b3MulAdd( flat[0].pos, 0.05f, flat[0].tangent );
				RoadQuery qb, qa;
				road_query( &road_v2, p_before, OVAL_S - 1, &qb );
				road_query( &road_v2, p_after, 0, &qa );
				float dh = fabsf( qa.point.y - qb.point.y );
				float dn = angle_deg( qa.normal, qb.normal );
				printf( "v2 start/finish wrap (10 cm across seam): |dh|=%.4f mm, dnormal=%.4f deg\n",
						(double)( dh * 1000.0f ), (double)dn );
				CHECK( dh < 0.002f && dn < 0.5f, "v2 micro-topography wraps seamlessly across start/finish seam" );
			}

			// 5e. Exact analytical C1 normal accuracy via finite differences (asphalt, braking zone, kerb, grass)
			{
				const float eps = 0.004f;
				float max_err_deg = 0.0f;
				b3Vec3 probes[5];
				uint32_t hints[5] = { 10, 44, 64, 0, 128 };
				probes[0] = b3MulAdd( flat[10].pos, 1.8f, side_of( &flat[10] ) );                   // asphalt micro-undulation
				probes[1] = b3MulAdd( flat[44].pos, -1.2f, side_of( &flat[44] ) );                 // braking-zone washboard
				probes[2] = b3MulAdd( flat[64].pos, 0.5f * OVAL_WIDTH + 0.55f, side_of( &flat[64] ) ); // Sawtooth kerb
				probes[3] = b3MulAdd( flat[0].pos, 0.5f * OVAL_WIDTH + 3.0f, side_of( &flat[0] ) );    // bumpy grass shoulder
				probes[4] = ( b3Vec3 ){ 14.0f, 0.0f, 8.0f };                                       // off-corridor bumpy grass

				const char* zone_names[5] = { "asphalt", "washboard", "kerb", "shoulder", "grass" };
				for ( int m = 0; m < 5; ++m )
				{
					RoadQuery qc, qxp, qxm, qzp, qzm;
					road_query( &road_v2, probes[m], hints[m], &qc );
					road_query( &road_v2, ( b3Vec3 ){ probes[m].x + eps, probes[m].y, probes[m].z }, qc.seg, &qxp );
					road_query( &road_v2, ( b3Vec3 ){ probes[m].x - eps, probes[m].y, probes[m].z }, qc.seg, &qxm );
					road_query( &road_v2, ( b3Vec3 ){ probes[m].x, probes[m].y, probes[m].z + eps }, qc.seg, &qzp );
					road_query( &road_v2, ( b3Vec3 ){ probes[m].x, probes[m].y, probes[m].z - eps }, qc.seg, &qzm );
					float dh_dx = ( qxp.point.y - qxm.point.y ) / ( 2.0f * eps );
					float dh_dz = ( qzp.point.y - qzm.point.y ) / ( 2.0f * eps );
					b3Vec3 fd_n = b3Normalize( ( b3Vec3 ){ -dh_dx, 1.0f, -dh_dz } );
					float err = angle_deg( qc.normal, fd_n );
					printf( "  zone[%s]: normal err = %.4f deg\n", zone_names[m], (double)err );
					if ( err > max_err_deg ) max_err_deg = err;
				}
				printf( "v2 analytical normal max error vs finite diff across all 5 zones: %.4f deg\n",
						(double)max_err_deg );
				CHECK( max_err_deg < 0.55f, "v2 analytical normals match finite-difference surface gradients (<0.55 deg)" );
			}

			// 5f. Crisp asymmetric sawtooth kerb (~0.42 m pitch, raised outer lip, perturbed normal)
			{
				b3Vec3 side = side_of( &flat[64] );
				float h_min = 1.0e9f, h_max = -1.0e9f;
				float max_pos_slope = 0.0f, max_neg_slope = 0.0f;
				int peaks = 0;
				float y_prev2 = 0.0f, y_prev1 = 0.0f;
				uint32_t khint = 64;
				// Walk 2.52 m along the kerb arc in 2 cm steps (126 steps -> ~6 teeth at 0.42 m pitch)
				for ( int k = 0; k <= 126; ++k )
				{
					b3Vec3 p = b3MulAdd( flat[64].pos, 0.02f * (float)k, flat[64].tangent );
					p = b3MulAdd( p, 0.5f * OVAL_WIDTH + 0.55f, side );
					RoadQuery q;
					road_query( &road_v2, p, khint, &q );
					khint = q.seg;
					if ( q.point.y < h_min ) h_min = q.point.y;
					if ( q.point.y > h_max ) h_max = q.point.y;
					// Longitudinal slope dh/ds = -dot(normal, tangent) / normal.y
					float slope = -b3Dot( q.normal, flat[64].tangent ) / b3MaxFloat( 0.2f, q.normal.y );
					if ( slope > max_pos_slope ) max_pos_slope = slope;
					if ( -slope > max_neg_slope ) max_neg_slope = -slope;
					if ( k >= 2 && y_prev1 > y_prev2 && y_prev1 > q.point.y )
					{
						peaks++;
					}
					y_prev2 = y_prev1;
					y_prev1 = q.point.y;
				}
				// Raised outer shoulder lip check (mean height at over=0.75 > over=0.22)
				float mean_in = 0.0f, mean_out = 0.0f;
				for ( int k = 0; k < 21; ++k )
				{
					RoadQuery qi, qo;
					b3Vec3 pi = b3MulAdd( b3MulAdd( flat[64].pos, 0.02f * (float)k, flat[64].tangent ),
										  0.5f * OVAL_WIDTH + 0.22f, side );
					b3Vec3 po = b3MulAdd( b3MulAdd( flat[64].pos, 0.02f * (float)k, flat[64].tangent ),
										  0.5f * OVAL_WIDTH + 0.75f, side );
					road_query( &road_v2, pi, 64, &qi );
					road_query( &road_v2, po, 64, &qo );
					mean_in += qi.point.y;
					mean_out += qo.point.y;
				}
				mean_in /= 21.0f;
				mean_out /= 21.0f;
				printf( "v2 sawtooth kerb: h in [%.2f, %.2f] mm, peaks/2.52m=%d, slope(+%.3f / -%.3f), lip=%.2f mm\n",
						(double)( h_min * 1000.0f ), (double)( h_max * 1000.0f ), peaks, (double)max_pos_slope,
						(double)max_neg_slope, (double)( ( mean_out - mean_in ) * 1000.0f ) );
				CHECK( peaks >= 5 && peaks <= 7, "v2 kerb has ~0.42 m sawtooth pitch (5..7 peaks per 2.52 m)" );
				CHECK( h_max - h_min > 0.017f && h_max < 0.036f, "v2 kerb sweeps ~20 mm sawtooth + raised lip" );
				CHECK( max_neg_slope > max_pos_slope * 1.6f, "v2 kerb has asymmetric sawtooth (drop steeper than rise)" );
				CHECK( mean_out - mean_in > 0.004f, "v2 kerb includes a raised outer shoulder lip" );
			}

			// 5g. Off-track bumpy grass undulations (±16..32 mm with perturbed normals)
			{
				float g_min = 1.0e9f, g_max = -1.0e9f, max_tilt_deg = 0.0f;
				for ( int gx = -20; gx <= 20; gx += 2 )
				{
					for ( int gz = -14; gz <= 14; gz += 2 )
					{
						RoadQuery q;
						road_query( &road_v2, ( b3Vec3 ){ (float)gx, 0.0f, (float)gz }, 0, &q );
						if ( q.kind != ROAD_KIND_GRASS ) continue;
						float dy = q.point.y - road_v2.ground_y;
						if ( dy < g_min ) g_min = dy;
						if ( dy > g_max ) g_max = dy;
						float tilt = angle_deg( q.normal, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
						if ( tilt > max_tilt_deg ) max_tilt_deg = tilt;
					}
				}
				printf( "v2 off-track grass undulations: dy in [%.1f, %.1f] mm, max normal tilt=%.2f deg\n",
						(double)( g_min * 1000.0f ), (double)( g_max * 1000.0f ), (double)max_tilt_deg );
				CHECK( g_max > 0.014f && g_min < -0.014f && g_max < 0.032f && g_min > -0.032f,
					   "v2 off-track grass has realistic ±16..32 mm spatial undulations" );
				CHECK( max_tilt_deg > 1.0f && max_tilt_deg < 4.5f,
					   "v2 off-track grass normals tilt realistically across undulations" );
			}

			// 5h. 5-point finite contact-patch envelopment over v2 sawtooth kerb ([C2])
			{
				b3Vec3 side = side_of( &flat[64] );
				b3Vec3 up = { 0.0f, 1.0f, 0.0f };
				float raw_min = 1.0e9f, raw_max = -1.0e9f;
				float env_min = 1.0e9f, env_max = -1.0e9f;
				float raw_max_tilt = 0.0f, env_max_tilt = 0.0f;
				uint32_t hint = 64;
				for ( int k = 0; k <= 120; ++k )
				{
					b3Vec3 p = b3MulAdd( flat[64].pos, 0.02f * (float)k, flat[64].tangent );
					p = b3MulAdd( p, 0.5f * OVAL_WIDTH + 0.50f, side );
					RoadQuery q;
					road_query( &road_v2, p, hint, &q );
					hint = q.seg;
					b3Vec3 ep, en;
					float emu, ewd;
					road_envelop_5pt( &road_v2, p, up, flat[64].tangent, side, &q, 30.0f, 0.0f, &ep, &en, &emu, &ewd );
					if ( q.point.y < raw_min ) raw_min = q.point.y;
					if ( q.point.y > raw_max ) raw_max = q.point.y;
					if ( ep.y < env_min ) env_min = ep.y;
					if ( ep.y > env_max ) env_max = ep.y;
					float rt = angle_deg( q.normal, up );
					float et = angle_deg( en, up );
					if ( rt > raw_max_tilt ) raw_max_tilt = rt;
					if ( et > env_max_tilt ) env_max_tilt = et;
				}
				float raw_pp = raw_max - raw_min;
				float env_pp = env_max - env_min;
				printf( "5pt kerb envelopment: raw p2p=%.2f mm (tilt %.2f deg) -> env p2p=%.2f mm (tilt %.2f deg)\n",
						(double)( raw_pp * 1000.0f ), (double)raw_max_tilt, (double)( env_pp * 1000.0f ),
						(double)env_max_tilt );
				CHECK( env_pp < raw_pp * 0.90f && env_pp > 0.005f,
					   "5-point finite contact patch attenuates sawtooth kerb sharpness while preserving feel" );
				CHECK( env_max_tilt < raw_max_tilt * 0.92f,
					   "5-point envelopment smooths peak kerb normal tilt" );
			}

			// 5i. Dry surface grip variation & standing-water puddle depth ([C2])
			{
				RoadQuery qg = { .half_width = 5.0f, .lateral = 0.0f, .line = 0.0f, .kind = ROAD_KIND_ASPHALT };
				RoadQuery qc = { .half_width = 5.0f, .lateral = 2.1f, .line = 0.0f, .kind = ROAD_KIND_ASPHALT };
				RoadQuery qm = { .half_width = 5.0f, .lateral = 3.8f, .line = 0.0f, .kind = ROAD_KIND_ASPHALT };
				RoadQuery qp = { .half_width = 5.0f, .lateral = 4.88f, .line = 0.0f, .kind = ROAD_KIND_ASPHALT };
				RoadQuery qk = { .half_width = 5.0f, .lateral = 5.45f, .line = 0.0f, .kind = ROAD_KIND_ASPHALT, .kerb = 1 };
				float mu_g = road_dry_grip( &qg );
				float mu_c = road_dry_grip( &qc );
				float mu_m = road_dry_grip( &qm );
				float mu_p = road_dry_grip( &qp );
				float mu_k = road_dry_grip( &qk );
				printf( "dry grip: groove=%.4f clean=%.4f marbles=%.4f paint=%.4f kerb=%.4f\n", (double)mu_g,
						(double)mu_c, (double)mu_m, (double)mu_p, (double)mu_k );
				CHECK( fabsf( mu_g - 1.015f ) < 1e-4f, "dry rubbered-in groove yields 1.015x grip" );
				CHECK( fabsf( mu_c - 1.000f ) < 1e-4f, "dry clean tarmac yields 1.000x grip" );
				CHECK( fabsf( mu_m - 0.965f ) < 1e-4f, "dry outer marbles yield 0.965x grip" );
				CHECK( fabsf( mu_p - 0.935f ) < 1e-4f && fabsf( mu_k - 0.935f ) < 1e-4f,
					   "dry white paint & kerb yield 0.935x grip" );

				float max_pool = 0.0f, dry_pool = 0.0f;
				for ( uint32_t i = 0; i < OVAL_S; i += 4 )
				{
					b3Vec3 side = side_of( &flat[i] );
					b3Vec3 p = b3MulAdd( flat[i].pos, 0.42f * OVAL_WIDTH, side );
					RoadQuery q;
					road_query( &road_v2, p, i, &q );
					float wd_dry = road_water_depth( &q, 0.0f );
					float wd_wet = road_water_depth( &q, 1.0f );
					if ( wd_dry > dry_pool ) dry_pool = wd_dry;
					if ( wd_wet > max_pool ) max_pool = wd_wet;
				}
				printf( "standing water depth: dry max=%.3f, wet basin peak=%.3f\n", (double)dry_pool, (double)max_pool );
				CHECK( dry_pool == 0.0f, "standing water depth is identically 0 when dry" );
				CHECK( max_pool > 0.25f && max_pool <= 1.0f, "wet off-center basins carry bounded puddle depth (0, 1]" );
			}

			road_free( &road_v2 );
		}
	}

	road_free( &road_flat );
	road_free( &road_banked );

	if ( g_failures != 0 )
	{
		fprintf( stderr, "test_road: %d failures\n", g_failures );
		return 1;
	}
	printf( "test_road PASS\n" );
	return 0;
}
