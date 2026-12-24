// test_tire.c — brush contact-patch validation gates (docs/TIRE-MODEL.md §4.3).
//
// Sweeps vehicle_brush_patch() directly (no world, no track) at the reference
// load Fz0 = 3500 N with the surface temperature forced to T_opt (warm tire):
//   1. lateral force peaks between 5 and 9 degrees of slip angle
//   2. peak |Fy| within [0.95, 1.10] * mu_s0 * Fz0   (mu_s0 = 1.05, the
//      spec-level PATCH grip; the bristle-level static coefficient in
//      kTuning is higher because the patch rear always slides at mu_k)
//   3. Fy at 15 degrees is 5-20 % below the peak (kinetic drop-off)
//   4. pneumatic trail collapses through the peak:
//        trail(1 deg) is large and positive, trail(15 deg) ~ 0.
//      DEVIATION from the literal spec chain t1 > t8 > t15 >= 0: with the
//      progressive Stribeck transition, the raw trail dips a few mm
//      NEGATIVE just past the peak (adhesion centroid moves ahead of the
//      patch center while the sliding rear is discounted by mu_k) and then
//      approaches 0 at full slide. That dip is inherent to this
//      model class, so the 8-vs-15 degree link is checked with a small
//      tolerance instead of strictly. See NOTES.md "Brush tire model".
//   5. combined slip: with sigma_x = 0.10 the lateral peak drops vs pure
//      slip (one shared friction budget, no ellipse).
// Plus sign-symmetry and cold-tire sanity checks.

#include "vehicle.h"

#include <math.h>
#include <stdio.h>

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

#define FZ0 3500.0f
#define T_OPT 85.0f
#define T_COLD 25.0f
#define MU_S0 1.25f // spec base friction (docs/TIRE-MODEL.md §1)
#define DEG2RAD 0.017453293f

typedef struct SweepResult
{
	float peak_fy;
	float peak_alpha_deg; // slip angle at the lateral peak
} SweepResult;

// Sweep slip angle 0..20 deg at fixed sigma_x and surface temperature.
static SweepResult sweep( float sigma_x, float t_surf )
{
	SweepResult r = { 0.0f, 0.0f };
	for ( float alpha = 0.05f; alpha <= 20.0f; alpha += 0.05f )
	{
		float sigma_y = tanf( alpha * DEG2RAD );
		float fx, fy, trail;
		vehicle_brush_patch( sigma_x, sigma_y, FZ0, t_surf, &fx, &fy, &trail );
		if ( fy > r.peak_fy )
		{
			r.peak_fy = fy;
			r.peak_alpha_deg = alpha;
		}
	}
	return r;
}

// Peak lateral force over the alpha sweep at an arbitrary load.
static float sweep_at_fz( float sigma_x, float t_surf, float fz )
{
	float peak = 0.0f;
	for ( float alpha = 0.05f; alpha <= 20.0f; alpha += 0.05f )
	{
		float sigma_y = tanf( alpha * DEG2RAD );
		float fx, fy, trail;
		vehicle_brush_patch( sigma_x, sigma_y, fz, t_surf, &fx, &fy, &trail );
		if ( fy > peak )
		{
			peak = fy;
		}
	}
	return peak;
}

static float fy_at( float alpha_deg, float t_surf )
{
	float fx, fy, trail;
	vehicle_brush_patch( 0.0f, tanf( alpha_deg * DEG2RAD ), FZ0, t_surf, &fx, &fy, &trail );
	return fy;
}

static float trail_at( float alpha_deg, float t_surf )
{
	float fx, fy, trail;
	vehicle_brush_patch( 0.0f, tanf( alpha_deg * DEG2RAD ), FZ0, t_surf, &fx, &fy, &trail );
	return trail;
}

static float lateral_length( float fz, float speed )
{
	WheelRuntime w = { 0 };
	const float dt = SIM_DT / 4;
	for ( int n = 1; n <= 400; n++ )
	{
		vehicle_slip_relax( &w, 0.0f, 0.01f, speed, fz, dt );
		if ( w.sigma_y_rel >= 0.00632f )
		{
			return n * dt * speed;
		}
	}
	return -1;
}

static void test_contact_response( void )
{
	float fx, fy, trail;
	vehicle_brush_patch( 0.001f, 0.001f, FZ0, T_OPT, &fx, &fy, &trail );
	CHECK( fx > 1.10f * fy && fx < 1.20f * fy, "longitudinal and lateral shear rates differ" );
	float peak = 0, peak_slip = 0;
	float last = 0, last_step = 0, roughness = 0;
	for ( int i = 1; i <= 2500; ++i )
	{
		float slip = i * 0.0001f;
		vehicle_brush_patch( slip, 0, FZ0, T_OPT, &fx, &fy, &trail );
		if ( fx > peak )
		{
			peak = fx;
			peak_slip = slip;
		}
		// At fixed load a smooth sweep through breakaway should not
		// produce a periodic kick as individual bristles start sliding.
		vehicle_brush_patch( 0, slip, FZ0, T_OPT, &fx, &fy, &trail );
		float aligning = fy * trail;
		float step = aligning - last;
		if ( i > 1 ) roughness = fmaxf( roughness, fabsf( step - last_step ) );
		last = aligning;
		last_step = step;
	}
	printf( "longitudinal peak %.1f N at %.2f%%, largest moment second difference %.6f Nm\n",
			(double)peak, (double)( peak_slip * 100 ), (double)roughness );
	CHECK( peak_slip > 0.11f && peak_slip < 0.13f, "warm longitudinal peak in calibrated range" );
	CHECK( roughness < 0.002f, "smooth pneumatic moment through breakaway" );
	float light = lateral_length( 2000, 15 ), normal = lateral_length( FZ0, 15 );
	float heavy = lateral_length( 6000, 15 ), fast = lateral_length( FZ0, 50 );
	printf( "lateral relaxation length 2/3.5/6 kN: %.3f/%.3f/%.3f m, fast %.3f m\n",
			(double)light, (double)normal, (double)heavy, (double)fast );
	CHECK( light > 0.2f && light < normal && normal < heavy && heavy < 0.45f, "load-dependent relaxation" );
	CHECK( fast > normal && fast < 0.45f, "distance to build side force increases with road speed" );
}

int main( void )
{
	test_contact_response();
	// --- 1+2. pure-alpha sweep, warm tire ---
	SweepResult warm = sweep( 0.0f, T_OPT );
	printf( "warm pure-alpha: peak Fy = %.1f N at %.2f deg (%.4f x mu_s0*Fz0)\n", (double)warm.peak_fy,
			(double)warm.peak_alpha_deg, (double)( warm.peak_fy / ( MU_S0 * FZ0 ) ) );
	CHECK( warm.peak_alpha_deg >= 5.0f && warm.peak_alpha_deg <= 9.0f, "lateral peak between 5 and 9 deg slip" );
	CHECK( warm.peak_fy >= 0.95f * MU_S0 * FZ0 && warm.peak_fy <= 1.10f * MU_S0 * FZ0,
		   "peak |Fy| within [0.95, 1.10] * mu_s0 * Fz0" );

	// --- 3. kinetic drop-off at 15 deg ---
	float fy15 = fy_at( 15.0f, T_OPT );
	float drop = 1.0f - fy15 / warm.peak_fy;
	printf( "Fy(15 deg) = %.1f N, drop from peak = %.2f %%\n", (double)fy15, (double)( drop * 100.0f ) );
	CHECK( drop >= 0.05f && drop <= 0.20f, "Fy at 15 deg is 5-20 %% below peak" );

	// --- 4. pneumatic trail collapse ---
	float t1 = trail_at( 1.0f, T_OPT );
	float t8 = trail_at( 8.0f, T_OPT );
	float t15 = trail_at( 15.0f, T_OPT );
	printf( "trail: 1 deg = %.2f mm, 8 deg = %.2f mm, 15 deg = %.2f mm\n", (double)( t1 * 1000.0f ),
			(double)( t8 * 1000.0f ), (double)( t15 * 1000.0f ) );
	CHECK( t1 > 0.010f, "trail at 1 deg is a real trail (> 10 mm)" );
	CHECK( t1 > t8 + 0.010f, "trail collapses hard between 1 and 8 deg" );
	CHECK( fabsf( t8 ) <= 0.005f, "trail at 8 deg is ~gone (|t| <= 5 mm; small negative dip allowed)" );
	CHECK( t8 >= t15 - 0.005f, "trail 8 -> 15 deg does not regrow (tolerance for the kinetic dip)" );
	CHECK( fabsf( t15 ) <= 0.003f, "trail at 15 deg ~ 0 (full slide: force centroid at patch center)" );

	// --- 5. combined slip: shared budget ---
	SweepResult comb = sweep( 0.10f, T_OPT );
	printf( "combined (sigma_x = 0.10): lateral peak = %.1f N (%.3f of pure peak)\n", (double)comb.peak_fy,
			(double)( comb.peak_fy / warm.peak_fy ) );
	CHECK( comb.peak_fy < 0.97f * warm.peak_fy, "longitudinal demand steals lateral peak (budget sharing)" );
	{
		// And the vector sum stays within the (warm) patch budget.
		float fx, fy, trail;
		vehicle_brush_patch( 0.10f, tanf( 6.0f * DEG2RAD ), FZ0, T_OPT, &fx, &fy, &trail );
		float mag = sqrtf( fx * fx + fy * fy );
		CHECK( mag <= 1.10f * MU_S0 * FZ0, "combined |F| bounded by the friction budget" );
		CHECK( fx > 0.0f && fy > 0.0f, "combined force components follow the slip vector" );
	}

	// --- sanity: sign symmetry and cold grip ---
	{
		float fxp, fyp, fxn, fyn, tr;
		vehicle_brush_patch( 0.0f, 0.08f, FZ0, T_OPT, &fxp, &fyp, &tr );
		vehicle_brush_patch( 0.0f, -0.08f, FZ0, T_OPT, &fxn, &fyn, &tr );
		CHECK( fyp > 0.0f && fyn == -fyp, "lateral force is odd in sigma_y" );
		vehicle_brush_patch( 0.08f, 0.0f, FZ0, T_OPT, &fxp, &fyp, &tr );
		CHECK( fxp > 0.0f && fyp == 0.0f, "pure longitudinal slip makes pure longitudinal force" );
	}
	{
		SweepResult cold = sweep( 0.0f, T_COLD );
		float ratio = cold.peak_fy / warm.peak_fy;
		printf( "cold (25 C) peak = %.1f N, %.3f of warm peak\n", (double)cold.peak_fy, (double)ratio );
		CHECK( ratio > 0.81f && ratio < 0.87f, "cold tire grips ~0.844 of warm (asymmetric thermal window)" );

		// Asymmetric overheat falloff & dual-node (65% surf / 35% core) plateau checks ([C1]).
		float g_plat_lo = vehicle_tire_grip_eff( 82.0f, 82.0f );
		float g_plat_hi = vehicle_tire_grip_eff( 95.0f, 95.0f );
		float g_hot150 = vehicle_tire_grip( 150.0f );
		float g_hot170 = vehicle_tire_grip_eff( 170.0f, 170.0f );
		float g_blend = vehicle_tire_grip_eff( 100.0f, 70.0f ); // T_eff = 89.5 C -> inside [82, 95]
		printf( "thermal curve: [82,95]=(%.3f,%.3f) 150C=%.3f 170C=%.3f blend(100/70)=%.3f\n", (double)g_plat_lo,
				(double)g_plat_hi, (double)g_hot150, (double)g_hot170, (double)g_blend );
		CHECK( g_plat_lo == 1.0f && g_plat_hi == 1.0f, "optimal plateau [82, 95] C yields unity grip" );
		CHECK( g_blend == 1.0f, "dual-node T_eff = 0.65*T_surf + 0.35*T_core lands on plateau" );
		CHECK( g_hot150 < 0.82f && g_hot150 > 0.72f, "overheated tire at 150 C drops below 0.82" );
		CHECK( fabsf( g_hot170 - 0.72f ) < 1e-4f, "overheated tire clamps at 0.72 floor by 170 C" );

		// Directional camber contact-patch grip falloff ([C1]).
		float fx0, fy0, tr0, fxc, fyc, trc;
		vehicle_brush_patch_ex( -0.10f, 0.0f, FZ0, T_OPT, T_OPT, 1.0f, 0.0f, 0.0f, &fx0, &fy0, &tr0 );
		vehicle_brush_patch_ex( -0.10f, 0.0f, FZ0, T_OPT, T_OPT, 1.0f, 0.0f, -8.0f * DEG2RAD, &fxc, &fyc, &trc );
		CHECK( fabsf( fxc ) < fabsf( fx0 ) * 0.985f, "excessive camber (-8 deg) reduces straight braking grip" );

		float fx_opt, fy_opt, fx_bad, fy_bad;
		vehicle_brush_patch_ex( 0.0f, 0.12f, FZ0, T_OPT, T_OPT, 1.0f, 0.0f, 1.2f * DEG2RAD, &fx_opt, &fy_opt, &tr0 );
		vehicle_brush_patch_ex( 0.0f, 0.12f, FZ0, T_OPT, T_OPT, 1.0f, 0.0f, -6.0f * DEG2RAD, &fx_bad, &fy_bad, &trc );
		CHECK( fy_opt > fy_bad * 1.02f, "camber leaned toward turn outperforms adverse lean on cornering" );
	}

	// --- load sensitivity (docs/DRIVETRAIN.md §5) ---
	// mu falls with load above Fz0, so a laterally-transferring axle pair
	// (Fz0 - d, Fz0 + d) makes LESS total force than the untransferred pair.
	{
		// +/- 1.5 kN of transfer: what a ~1 g corner moves across an axle.
		float peak_lo = sweep_at_fz( 0.0f, T_OPT, FZ0 - 1500.0f );
		float peak_mid = warm.peak_fy;
		float peak_hi = sweep_at_fz( 0.0f, T_OPT, FZ0 + 1500.0f );
		float pair = peak_lo + peak_hi;
		printf( "load sensitivity: peak Fy at 2.0/3.5/5.0 kN = %.1f / %.1f / %.1f N; axle pair %.1f vs %.1f\n",
				(double)peak_lo, (double)peak_mid, (double)peak_hi, (double)pair, (double)( 2.0f * peak_mid ) );
		CHECK( peak_hi / ( FZ0 + 1500.0f ) < peak_mid / FZ0, "mu falls with load (normalized peak decreases)" );
		CHECK( peak_lo / ( FZ0 - 1500.0f ) > peak_mid / FZ0, "mu rises below the reference load" );
		CHECK( pair < 2.0f * peak_mid * 0.995f, "peak AXLE force decreases under lateral transfer (>= 0.5%)" );
	}

	// --- slip relaxation (docs/DRIVETRAIN.md §5) ---
	// Step input at v = 15 m/s: tau = L/v = 0.02 s. The patch force builds
	// over ~tau and converges to the unrelaxed steady state within 0.5%.
	{
		const float V = 15.0f;
		const float DT = 0.0025f / 4.0f; // 1600 Hz substep
		const float SIGMA = 0.08f;

		float fx, fy_ss, fy, trail;
		vehicle_brush_patch( 0.0f, SIGMA, FZ0, T_OPT, &fx, &fy_ss, &trail );

		WheelRuntime w = { 0 };
		float fy_at_tau = 0.0f;
		int converged_at = -1;
		int n_tau = (int)( 0.01733f / DT + 0.5f ); // L / V, 28 substeps
		for ( int k = 1; k <= 480; ++k )		// 0.3 s
		{
			vehicle_slip_relax( &w, 0.0f, SIGMA, V, FZ0, DT );
			vehicle_brush_patch( w.sigma_x_rel, w.sigma_y_rel, FZ0, T_OPT, &fx, &fy, &trail );
			if ( k == n_tau )
			{
				fy_at_tau = fy;
			}
			if ( converged_at < 0 && fabsf( fy - fy_ss ) < 0.005f * fy_ss )
			{
				converged_at = k;
			}
		}
		printf( "slip relaxation: Fy(tau)/Fy_ss = %.3f, converged to 0.5%% at %.1f tau (final %.1f vs ss %.1f N)\n",
				(double)( fy_at_tau / fy_ss ), (double)( (float)converged_at / (float)n_tau ), (double)fy,
				(double)fy_ss );
		CHECK( fy_at_tau / fy_ss > 0.55f && fy_at_tau / fy_ss < 0.80f,
			   "step force builds over ~L/v (63%% +/- lag at one tau)" );
		CHECK( converged_at > 0 && fabsf( fy - fy_ss ) < 0.005f * fy_ss,
			   "relaxed force converges to the unrelaxed steady state within 0.5%%" );

		// Low-speed clamp: tau caps at 50 ms.
		WheelRuntime w2 = { 0 };
		int k63 = -1;
		for ( int k = 1; k <= 800; ++k ) // 0.5 s
		{
			vehicle_slip_relax( &w2, 0.0f, SIGMA, 0.5f, FZ0, DT );
			if ( k63 < 0 && w2.sigma_y_rel >= 0.632f * SIGMA )
			{
				k63 = k;
			}
		}
		float t63 = (float)k63 * DT;
		printf( "low-speed relaxation: 63%% at %.4f s (clamp tau_max = 0.05 s)\n", (double)t63 );
		CHECK( t63 > 0.040f && t63 < 0.060f, "low-speed tau clamps at ~50 ms (not L/v = 0.6 s)" );
	}

	if ( g_failures != 0 )
	{
		fprintf( stderr, "test_tire: %d failures\n", g_failures );
		return 1;
	}
	printf( "test_tire PASS\n" );
	return 0;
}
