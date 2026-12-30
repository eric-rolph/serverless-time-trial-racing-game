// test_tyre2.c — the tyre of track version 3 (docs/DRIVING-NEXT.md §8 and
// §14, package 3): friction level and load law against the fitted Formula
// One tyre, pressure, growth, zones and layers, compounds, the setup bytes.
//
// The kernel's vehicle.c is included, as in tyre_bench.c, so the test holds
// one tyre through the same brush model the car drives on.
#include "../src/vehicle.c"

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
#define DEG 0.017453293f

static Vehicle g_v;

// A car with the tyre of version 3, off the blankets.
static Vehicle* fresh( uint32_t compound )
{
	memset( &g_v, 0, sizeof g_v );
	g_v.features = SIM_FEATURE_TYRE2;
	g_v.compound = compound;
	tyre2_reset( &g_v );
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		g_v.wheels[i].t_brake = 25.0f;
	}
	return &g_v;
}

static void all_at( Vehicle* v, float c )
{
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		Tyre2State* s = &v->t2[i];
		s->zone[0] = s->zone[1] = s->zone[2] = s->bulk = s->carcass = c;
	}
}

// Side force (N) of the front left tyre at an angle, at 150 km/h. `p2` NULL:
// the tyre of version 2 at 85 deg C.
static float side( const Tyre2Patch* p2, float load, float deg, float camber_deg, float* trail )
{
	float v = 150.0f / 3.6f, fx, fy, tr;
	b3CosSin cs = b3ComputeCosSin( deg * DEG );
	float gamma = camber_deg * DEG;
	float sy = ( v * cs.sine + vehicle_camber_thrust_sigma( gamma ) * v * cs.cosine ) / ( v * cs.cosine );
	sBrushPatchEx( 0.0f, sy, load, 85.0f, 85.0f, p2 ? p2->mu : 1.0f, v * cs.sine, gamma, 0.0f, 1.0f, p2, &fx, &fy, &tr );
	if ( trail )
	{
		*trail = tr;
	}
	return fy;
}

static float peak( const Tyre2Patch* p2, float load, float camber_deg, float* at_deg )
{
	float best = 0.0f;
	for ( float a = 1.0f; a <= 15.0f; a += 0.05f )
	{
		float f = side( p2, load, a, camber_deg, NULL );
		if ( f > best )
		{
			best = f;
			if ( at_deg )
			{
				*at_deg = a;
			}
		}
	}
	return best;
}

// Forward force at a slip, at 150 km/h.
static float drive( const Tyre2Patch* p2, float load, float slip )
{
	float v = 150.0f / 3.6f, fx, fy, tr;
	sBrushPatchEx( slip, 0.0f, load, 85.0f, 85.0f, p2 ? p2->mu : 1.0f, fabsf( slip ) * v, 0.0f, 0.0f, 1.0f, p2, &fx, &fy, &tr );
	return fx;
}

static const Tyre2Patch* patch_at( Vehicle* v, int wheel, float bar, float kmh, float load )
{
	v->t2[wheel].pressure = bar;
	tyre2_patch( v, wheel, kmh / 3.6f, load );
	return &v->t2p[wheel];
}

// Seconds until a value has covered 63 % of its way: `get` after each tick of `tick`.
typedef struct Rise
{
	float t63, start, end;
} Rise;

static void run( Vehicle* v, int wheel, float seconds, float slide, float flex, float kmh, float road )
{
	for ( int t = 0; t < (int)( seconds * 400.0f ); ++t )
	{
		tyre2_tick( v, wheel, 1, 3500.0f, slide, flex, kmh / 3.6f, 0.0f, 0.0f, 25.0f, road );
	}
}

static void level_and_shape( void )
{
	printf( "1. friction level, load law and the shape of the curve\n" );
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM );
	all_at( v, 85.0f );
	const Tyre2Patch* p = patch_at( v, 1, 1.50f, 150.0f, 3500.0f );
	CHECK( p->thermal == 1.0f && fabsf( p->p_term - 1.0f ) < 1e-6f && fabsf( p->spring - 1.0f - 0.08f * ( 150.0f / 340.0f ) * ( 150.0f / 340.0f ) ) < 1e-3f,
		   "nominal patch: thermal %.4f pressure term %.5f spring %.4f", p->thermal, p->p_term, p->spring );
	float a_old = 0, a_new = 0, tr_old, tr_new;
	float old = peak( NULL, 3500.0f, 0.0f, &a_old ), now = peak( p, 3500.0f, 0.0f, &a_new );
	side( NULL, 3500.0f, 2.0f, 0.0f, &tr_old );
	side( p, 3500.0f, 2.0f, 0.0f, &tr_new );
	printf( "   3,500 N at 150 km/h: peak %.0f N at %.2f deg (version 2: %.0f N at %.2f deg), %.3f of the load; trail at 2 deg %.1f mm (%.1f)\n",
			now, a_new, old, a_old, now / 3500.0f, 1000.0f * tr_new, 1000.0f * tr_old );
	CHECK( now / 3500.0f >= 1.60f && now / 3500.0f <= 1.75f, "peak %.3f of the load, target 1.60 to 1.75", now / 3500.0f );
	CHECK( fabsf( now / old - 1.33f ) < 0.0133f, "peak %.3f times version 2, level 1.33 within 1 %%", now / old );
	CHECK( fabsf( a_new - a_old ) <= 0.3f, "peak at %.2f deg against %.2f", a_new, a_old );
	CHECK( fabsf( tr_new - tr_old ) < 0.001f, "trail %.4f against %.4f m", tr_new, tr_old );
	// The limit is no more sudden: the same share of the peak below it and past it.
	for ( int k = 0; k < 5; ++k )
	{
		float deg = (float[]){ 1.0f, 3.0f, 5.0f, 10.0f, 15.0f }[k];
		float s_old = side( NULL, 3500.0f, deg, 0.0f, NULL ) / old, s_new = side( p, 3500.0f, deg, 0.0f, NULL ) / now;
		printf( "   %4.1f deg: %.3f of the peak (version 2: %.3f)\n", deg, s_new, s_old );
		CHECK( fabsf( s_new - s_old ) < 0.01f, "share of the peak at %.0f deg: %.3f against %.3f", deg, s_new, s_old );
	}
	// Braking and drive keep the slip of their peak.
	float bs_old = 0, bs_new = 0, bf_old = 0, bf_new = 0;
	for ( float s = 0.02f; s < 0.4f; s += 0.002f )
	{
		float fo = drive( NULL, 3500.0f, -s ), fn = drive( p, 3500.0f, -s );
		if ( -fo > bf_old ) { bf_old = -fo; bs_old = s; }
		if ( -fn > bf_new ) { bf_new = -fn; bs_new = s; }
	}
	float locked = -drive( p, 3500.0f, -1.0f ) / bf_new, locked_old = -drive( NULL, 3500.0f, -1.0f ) / bf_old;
	printf( "   braking: peak %.0f N at %.1f %% slip (version 2: %.0f N at %.1f %%); locked %.3f of the peak (%.3f)\n", bf_new,
			100.0f * bs_new, bf_old, 100.0f * bs_old, locked, locked_old );
	CHECK( fabsf( bs_new - bs_old ) <= 0.006f, "braking peak at %.3f against %.3f", bs_new, bs_old );
	CHECK( locked >= 0.60f && locked <= 0.75f && fabsf( locked - locked_old ) < 0.01f, "locked wheel %.3f of the peak", locked );
	// The fitted Formula One tyre: 1.80 at 2,000 N and 1.45 at 6,000 N.
	static const float kLoad[6] = { 1000, 2000, 3500, 5000, 7000, 9000 };
	float mu[6];
	printf( "   peak over load at" );
	for ( int k = 0; k < 6; ++k )
	{
		mu[k] = peak( patch_at( v, 1, 1.50f, 150.0f, kLoad[k] ), kLoad[k], 0.0f, NULL ) / kLoad[k];
		printf( " %.0f N: %.3f (%.3f)", kLoad[k], mu[k], peak( NULL, kLoad[k], 0.0f, NULL ) / kLoad[k] );
		CHECK( k == 0 || mu[k] < mu[k - 1], "more load, less friction: %.3f after %.3f", mu[k], mu[k - 1] );
	}
	printf( "\n" );
	float at6 = peak( patch_at( v, 1, 1.50f, 150.0f, 6000.0f ), 6000.0f, 0.0f, NULL ) / 6000.0f;
	CHECK( fabsf( mu[1] - 1.80f ) < 0.06f, "2,000 N: %.3f against 1.80", mu[1] );
	CHECK( fabsf( at6 - 1.45f ) < 0.05f, "6,000 N: %.3f against 1.45", at6 );
	// Camber at the limit (the lab's question): 4 degrees of lean at the peak.
	p = patch_at( v, 1, 1.50f, 150.0f, 3500.0f );
	float lean_in = peak( p, 3500.0f, 4.0f, NULL ) / now, lean_out = peak( p, 3500.0f, -4.0f, NULL ) / now;
	printf( "   4 deg of camber at the peak: %.3f leaning into the corner, %.3f leaning out\n", lean_in, lean_out );
	CHECK( lean_in <= 1.011f && lean_out < 1.0f, "camber gives more than 1 %% at the peak: %.3f %.3f", lean_in, lean_out );
}

static void pressure( void )
{
	printf( "2. pressure, growth, radius, rolling loss\n" );
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM );
	CHECK( fabsf( v->t2[1].pressure - 1.50f ) < 1e-5f && fabsf( v->t2[3].pressure - 1.40f ) < 1e-5f, "nominal %.3f / %.3f bar", v->t2[1].pressure, v->t2[3].pressure );
	v->t2[1].gas = 100.0f;
	tyre2_setup( v, 0, 0 );
	printf( "   1.50 bar at 70 deg C is %.3f bar at 100\n", v->t2[1].pressure );
	CHECK( fabsf( v->t2[1].pressure - 1.72f ) <= 0.01f, "gas law: %.3f bar", v->t2[1].pressure );
	all_at( v, 85.0f );
	static const float kBar[5] = { 1.30f, 1.50f, 1.70f, 1.90f, 2.10f };
	float grip[5], stiff[5], spring[5], len[5];
	for ( int k = 0; k < 5; ++k )
	{
		const Tyre2Patch* p = patch_at( v, 1, kBar[k], 0.0f, 3500.0f );
		float tr;
		grip[k] = peak( p, 3500.0f, 0.0f, NULL );
		stiff[k] = side( p, 3500.0f, 0.5f, 0.0f, &tr );
		spring[k] = p->spring;
		len[k] = p->patch;
		printf( "   %.2f bar: stiffness %.4f, patch %.4f, peak %.0f N, side force at 0.5 deg %.0f N, flexing heat %.3f, rolling %.5f\n", kBar[k], spring[k], len[k], grip[k], stiff[k], p->flex, p->rolling );
		if ( k > 0 )
		{
			float dk = spring[k] / spring[k - 1] - 1.0f, dg = 1.0f - grip[k] / grip[k - 1], dc = 1.0f - stiff[k] / stiff[k - 1], dl = 1.0f - len[k] / len[k - 1];
			CHECK( dk >= 0.023f && dk <= 0.035f, "stiffness +%.2f %% per 0.2 bar (2.3 to 3.5)", 100.0f * dk );
			if ( k > 1 ) // from nominal up; below it the under-inflated tyre has its own check
			{
				CHECK( dg >= 0.006f && dg <= 0.012f, "grip -%.2f %% per 0.2 bar (0.6 to 1.2)", 100.0f * dg );
			}
			CHECK( dc >= 0.015f && dc <= 0.030f, "cornering stiffness -%.2f %% per 0.2 bar (1.5 to 3)", 100.0f * dc );
			CHECK( dl >= 0.010f && dl <= 0.020f, "patch -%.2f %% per 0.2 bar (1 to 2)", 100.0f * dl );
		}
	}
	// The most grip is a little below nominal, not at the end of the range.
	float best = 0.0f, best_bar = 0.0f, at_low = 0.0f, at_nominal = grip[1];
	for ( float bar = 1.10f; bar <= 1.9001f; bar += 0.01f )
	{
		float g = peak( patch_at( v, 1, bar, 0.0f, 3500.0f ), 3500.0f, 0.0f, NULL );
		if ( g > best ) { best = g; best_bar = bar; }
		if ( at_low == 0.0f ) at_low = g;
	}
	printf( "   most grip at %.2f bar: %.2f %% above nominal; at 1.10 bar %.2f %% below nominal\n", best_bar, 100.0f * ( best / at_nominal - 1.0f ), 100.0f * ( 1.0f - at_low / at_nominal ) );
	CHECK( best_bar >= 1.38f && best_bar <= 1.50f && at_low < 0.98f * at_nominal, "most grip at %.2f bar", best_bar );
	const Tyre2Patch* lo = patch_at( v, 1, 1.30f, 100.0f, 3500.0f );
	float flex_lo = lo->flex, roll_lo = lo->rolling;
	const Tyre2Patch* p = patch_at( v, 1, 1.50f, 100.0f, 3500.0f );
	CHECK( flex_lo / p->flex >= 1.08f && flex_lo / p->flex <= 1.13f, "0.2 bar less: flexing heat x %.3f", flex_lo / p->flex );
	CHECK( fabsf( p->rolling / 0.0135f - 1.0f ) < 0.05f && roll_lo > p->rolling, "rolling loss %.5f at 100 km/h", p->rolling );
	p = patch_at( v, 1, 1.50f, 0.0f, 3500.0f );
	CHECK( fabsf( p->radius - 0.33f ) < 1e-6f && p->growth == 0.0f, "the nominal tyre rolls on %.5f m", p->radius );
	p = patch_at( v, 1, 1.50f, 300.0f, 3500.0f );
	printf( "   300 km/h: radius +%.2f mm, stiffness x %.4f; ", 1000.0f * p->growth, p->spring );
	CHECK( fabsf( p->growth - 0.0013f ) < 2e-5f, "growth %.5f m at 300 km/h", p->growth );
	p = patch_at( v, 1, 1.50f, 340.0f, 3500.0f );
	CHECK( fabsf( p->spring - 1.08f ) < 0.002f, "stiffness x %.4f at 340 km/h", p->spring );
	p = patch_at( v, 1, 1.50f, 0.0f, 9500.0f );
	printf( "9,500 N standing: rolling radius %.2f mm less\n", 1000.0f * ( 0.33f - p->radius ) );
	CHECK( fabsf( ( 0.33f - p->radius ) - ( 9500.0f - 3500.0f ) / 200000.0f / 3.0f ) < 1e-5f, "a third of the deflection: %.5f m", 0.33f - p->radius );
}

static void heat( void )
{
	printf( "3. zones and layers\n" );
	// A step of sliding power on a rolling tyre: how fast each layer answers.
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM );
	run( v, 1, 1800.0f, 0.0f, 2500.0f, 180.0f, 30.0f );
	Tyre2State base = v->t2[1];
	run( v, 1, 1800.0f, 6000.0f, 2500.0f, 180.0f, 30.0f );
	Tyre2State end = v->t2[1];
	v->t2[1] = base;
	float t_zone = 0, t_bulk = 0, t_carcass = 0, t_gas = 0;
	for ( int t = 1; t <= 400 * 1200; ++t )
	{
		tyre2_tick( v, 1, 1, 3500.0f, 6000.0f, 2500.0f, 50.0f, 0.0f, 0.0f, 25.0f, 30.0f );
		const Tyre2State* s = &v->t2[1];
		float sec = (float)t / 400.0f;
		if ( t_zone == 0 && s->zone[1] - base.zone[1] >= 0.632f * ( end.zone[1] - base.zone[1] ) ) t_zone = sec;
		if ( t_bulk == 0 && s->bulk - base.bulk >= 0.632f * ( end.bulk - base.bulk ) ) t_bulk = sec;
		if ( t_carcass == 0 && s->carcass - base.carcass >= 0.632f * ( end.carcass - base.carcass ) ) t_carcass = sec;
		if ( t_gas == 0 && s->gas - base.gas >= 0.632f * ( end.gas - base.gas ) ) t_gas = sec;
	}
	// The zone alone, the layers under it held: its own time constant.
	v->t2[1] = base;
	float t_own = 0, own_end = 0;
	for ( int pass = 0; pass < 2; ++pass )
	{
		v->t2[1] = base;
		for ( int t = 1; t <= 400 * 60; ++t )
		{
			tyre2_tick( v, 1, 1, 3500.0f, 6000.0f, 2500.0f, 50.0f, 0.0f, 0.0f, 25.0f, 30.0f );
			v->t2[1].bulk = base.bulk;
			if ( pass == 1 && t_own == 0 && v->t2[1].zone[1] - base.zone[1] >= 0.632f * ( own_end - base.zone[1] ) ) t_own = (float)t / 400.0f;
		}
		own_end = v->t2[1].zone[1];
	}
	printf( "   6 kW of sliding from a rolling tyre at 180 km/h: zones %.0f to %.0f C, bulk %.0f to %.0f, carcass %.0f to %.0f, gas %.0f to %.0f\n",
			base.zone[1], end.zone[1], base.bulk, end.bulk, base.carcass, end.carcass, base.gas, end.gas );
	printf( "   63 %% of the way: a zone over held layers %.1f s; with the layers following: zone %.0f s, bulk %.0f s, carcass %.0f s, gas %.0f s\n", t_own, t_zone, t_bulk, t_carcass, t_gas );
	CHECK( t_own >= 1.5f && t_own <= 4.0f, "a zone answers in %.2f s (1.5 to 4)", t_own );
	CHECK( t_bulk >= 10.0f && t_bulk <= 90.0f, "the bulk in %.0f s (tens of seconds)", t_bulk );
	CHECK( t_carcass >= 60.0f && t_carcass <= 600.0f && t_gas > t_carcass, "carcass %.0f s and gas %.0f s (minutes)", t_carcass, t_gas );
	CHECK( end.zone[1] < 200.0f && end.gas < 150.0f, "steady: zone %.0f gas %.0f", end.zone[1], end.gas );

	// A long left-hander: the right front leans on its outer shoulder.
	v = fresh( SIM_COMPOUND_MEDIUM );
	v->wheels[0].fy = 7000.0f;
	for ( int t = 0; t < 400 * 8; ++t )
	{
		tyre2_tick( v, 0, 1, 7000.0f, 30000.0f, 5000.0f, 50.0f, -3.0f * DEG, 0.0f, 25.0f, 30.0f );
	}
	const Tyre2State* s = &v->t2[0];
	printf( "   8 s of a long corner, outer front: zones %.0f %.0f %.0f C, shares %.2f %.2f %.2f\n", s->zone[0], s->zone[1], s->zone[2], s->share[0], s->share[1], s->share[2] );
	CHECK( s->zone[2] > s->zone[1] + 3.0f && s->zone[1] > s->zone[0], "the outer shoulder is the hottest: %.0f %.0f %.0f", s->zone[0], s->zone[1], s->zone[2] );
	CHECK( fabsf( s->share[0] + s->share[1] + s->share[2] - 1.0f ) < 1e-5f, "shares add up" );
	// Static camber alone loads the inner shoulder.
	v = fresh( SIM_COMPOUND_MEDIUM );
	tyre2_tick( v, 0, 1, 3500.0f, 0.0f, 0.0f, 50.0f, 3.0f * DEG, 0.0f, 25.0f, 30.0f ); // right wheel, top to the left = inward
	CHECK( v->t2[0].share[0] > v->t2[0].share[2] + 0.1f, "negative camber loads the inner zone: %.2f %.2f", v->t2[0].share[0], v->t2[0].share[2] );
	// Pressure above nominal loads the middle.
	v = fresh( SIM_COMPOUND_MEDIUM );
	tyre2_setup( v, 6, 6 );
	tyre2_tick( v, 0, 1, 3500.0f, 0.0f, 0.0f, 50.0f, 0.0f, 0.0f, 25.0f, 30.0f );
	CHECK( v->t2[0].share[1] > v->t2[0].share[0] + 0.03f, "high pressure loads the middle: %.3f %.3f", v->t2[0].share[1], v->t2[0].share[0] );

	// Nothing runs away: a tyre held far past its peak for a minute.
	v = fresh( SIM_COMPOUND_MEDIUM );
	for ( int t = 0; t < 400 * 60; ++t )
	{
		tyre2_tick( v, 3, 1, 8000.0f, 80000.0f, 9000.0f, 60.0f, 0.0f, 0.0f, 25.0f, 30.0f );
	}
	tyre2_patch( v, 3, 60.0f, 8000.0f );
	printf( "   80 kW of sliding for a minute: zones %.0f C, bulk %.0f, carcass %.0f, gas %.0f, %.2f bar, thermal grip %.3f\n", v->t2[3].zone[1], v->t2[3].bulk, v->t2[3].carcass, v->t2[3].gas, v->t2[3].pressure, v->t2p[3].thermal );
	CHECK( v->t2[3].zone[1] < 260.0f && v->t2[3].zone[1] > 127.0f, "hottest zone %.0f C", v->t2[3].zone[1] );
	CHECK( v->t2p[3].thermal >= 0.72f && v->t2p[3].thermal < 0.95f, "an overdriven tyre goes off: %.3f", v->t2p[3].thermal );
	// And it comes back: half a minute of rolling.
	for ( int t = 0; t < 400 * 30; ++t )
	{
		tyre2_tick( v, 3, 1, 4000.0f, 300.0f, 2500.0f, 60.0f, 0.0f, 0.0f, 25.0f, 30.0f );
	}
	tyre2_patch( v, 3, 60.0f, 4000.0f );
	printf( "   30 s of rolling later: zones %.0f C, bulk %.0f, thermal grip %.3f\n", v->t2[3].zone[1], v->t2[3].bulk, v->t2p[3].thermal );
	CHECK( v->t2p[3].thermal > 0.97f, "it recovers: %.3f", v->t2p[3].thermal );

	// A warmer road: the tread settles 1 to 3 deg C higher per 10.
	float settle[2];
	for ( int k = 0; k < 2; ++k )
	{
		v = fresh( SIM_COMPOUND_MEDIUM );
		run( v, 1, 1200.0f, 3000.0f, 2500.0f, 180.0f, k ? 40.0f : 30.0f );
		settle[k] = v->t2[1].zone[1];
	}
	printf( "   road 30 to 40 deg C: tread settles at %.1f and %.1f C\n", settle[0], settle[1] );
	CHECK( settle[1] - settle[0] >= 1.0f && settle[1] - settle[0] <= 3.0f, "+%.2f C per 10 of road (1 to 3)", settle[1] - settle[0] );
	// The floor of the grip rule.
	v = fresh( SIM_COMPOUND_MEDIUM );
	all_at( v, 200.0f );
	tyre2_setup( v, 6, 6 );
	v->t2[1].gas = 110.0f;
	tyre2_setup( v, 6, 6 );
	tyre2_patch( v, 1, 50.0f, 3500.0f );
	float before = v->t2p[1].thermal;
	tyre2_ground( v, 1, 0.955f * 0.90f, 1.0f );
	float state = 0.955f * 0.90f * v->t2p[1].p_term * v->t2p[1].thermal;
	printf( "   green, dusty, overheated, 1.8 bar set and hot (%.2f bar): thermal %.3f held at %.3f, state %.3f\n", v->t2[1].pressure, before, v->t2p[1].thermal, state );
	CHECK( before < 0.73f && state >= GRIP_STATE_FLOOR - 1e-4f, "state %.4f under the floor", state );
}

static void compounds( void )
{
	printf( "4. compounds\n" );
	float grip[3], win[3][3];
	static const float kAt[3] = { 70.0f, 88.0f, 108.0f };
	for ( uint32_t c = 0; c < 3; ++c )
	{
		Vehicle* v = fresh( c );
		all_at( v, 92.0f );
		const Tyre2Patch* p = patch_at( v, 1, 1.50f, 150.0f, 3500.0f );
		grip[c] = peak( p, 3500.0f, 0.0f, NULL );
		for ( int k = 0; k < 3; ++k )
		{
			all_at( v, kAt[k] );
			win[c][k] = patch_at( v, 1, 1.50f, 150.0f, 3500.0f )->thermal;
		}
		printf( "   %s: peak %.0f N at 92 C; thermal grip at 70, 88, 108 C: %.3f %.3f %.3f; flexing heat %.2f\n", c == 0 ? "soft  " : c == 1 ? "medium" : "hard  ", grip[c], win[c][0], win[c][1], win[c][2], p->flex );
	}
	CHECK( fabsf( grip[0] / grip[1] - 1.014f ) < 0.004f && fabsf( grip[2] / grip[1] - 0.984f ) < 0.004f, "soft %.4f, hard %.4f of the medium", grip[0] / grip[1], grip[2] / grip[1] );
	CHECK( win[0][0] > win[1][0] && win[1][0] > win[2][0], "cold: the soft works first" );
	CHECK( win[2][2] > win[1][2] && win[1][2] > win[0][2], "hot: the hard lasts longest" );
	CHECK( win[1][1] == 1.0f && win[0][1] == 1.0f, "inside the window" );
}

static void kernel( void )
{
	printf( "5. in the kernel\n" );
	uint32_t car = SIM_FEATURE_CAR2 | SIM_FEATURE_CONTROLS;
	CHECK( pad_load( car, 3 ) == 0, "pad without the tyre" );
	int8_t setup[12] = { 0 };
	setup[3] = 2;
	CHECK( sim_set_setup3( (sim_ptr_t)setup ) == 0, "a pressure off stock is refused without the tyre bit" );
	CHECK( sim_tire_pressure( 0 ) == 0.0f && sim_tire_layer( 0, 0 ) == 0.0f, "no outputs without the tyre bit" );
	for ( int t = 0; t < 2000; ++t ) pad_step( 0, 65535, 0, 0u, 0 );
	uint64_t without = pad_hash();
	float fz_without = sim_tire_load( 2 );

	CHECK( pad_load( car | SIM_FEATURE_TYRE2, 3 ) == 0, "pad with the tyre" );
	uint64_t h[2];
	float bar[2], top[2];
	for ( int pass = 0; pass < 2; ++pass )
	{
		sim_reset();
		memset( setup, 0, sizeof setup );
		setup[3] = -4;
		setup[4] = 3;
		CHECK( sim_set_setup3( (sim_ptr_t)setup ) == 1, "pressures -4 / +3 are taken" );
		CHECK( fabsf( sim_tire_pressure( 0 ) - 1.30f ) < 1e-4f && fabsf( sim_tire_pressure( 3 ) - 1.55f ) < 1e-4f, "set: %.3f / %.3f bar", sim_tire_pressure( 0 ), sim_tire_pressure( 3 ) );
		g_shift_wait = 0;
		for ( int t = 0; t < 8000; ++t ) pad_step( t > 4000 && t < 6000 ? 6000 : 0, t < 6500 ? 65535 : 0, t >= 6500 ? 40000 : 0, 0u, 1 );
		h[pass] = pad_hash();
		bar[pass] = sim_tire_pressure( 0 );
		top[pass] = sim_tire_layer( 0, 2 );
	}
	CHECK( h[0] == h[1] && bar[0] == bar[1] && top[0] == top[1], "the same run twice: the same state" );
	CHECK( h[0] != without, "the tyre changes the run" );
	printf( "   20 s of driving: front %.3f bar, zones %.0f %.0f %.0f C, bulk %.0f, carcass %.0f, gas %.0f\n", sim_tire_pressure( 0 ), sim_tire_layer( 0, 0 ), sim_tire_layer( 0, 1 ), sim_tire_layer( 0, 2 ), sim_tire_layer( 0, 3 ), sim_tire_layer( 0, 4 ), sim_tire_layer( 0, 5 ) );
	CHECK( sim_tire_layer( 0, 6 ) == 0.0f && sim_tire_layer( 9, 0 ) == 0.0f, "unknown layer or wheel" );
	setup[3] = 7;
	sim_reset();
	CHECK( sim_set_setup3( (sim_ptr_t)setup ) == 0, "7 steps are refused" );
	CHECK( fabsf( sim_tire_pressure( 0 ) - 1.50f ) < 1e-4f, "and a reset is back at nominal: %.3f", sim_tire_pressure( 0 ) );
	// The pressure is part of the state: two runs that differ only in it differ.
	uint64_t hp[2];
	for ( int pass = 0; pass < 2; ++pass )
	{
		sim_reset();
		memset( setup, 0, sizeof setup );
		setup[4] = pass ? 1 : 0;
		sim_set_setup3( (sim_ptr_t)setup );
		for ( int t = 0; t < 400; ++t ) sim_step( 0, 0, 65535, 0u );
		hp[pass] = pad_hash();
	}
	CHECK( hp[0] != hp[1], "one step of rear pressure changes the hash" );
	(void)fz_without;

	// Every slow state of the tyre is part of the state hash, and none of it
	// on a track without the tyre.
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM );
	uint64_t base = tyre2_hash( 1469598103934665603ull, v );
	int all = 1;
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		float* field[] = { &v->t2[i].zone[0], &v->t2[i].zone[1], &v->t2[i].zone[2], &v->t2[i].bulk, &v->t2[i].carcass,
						   &v->t2[i].gas,	  &v->t2[i].pressure, &v->t2[i].share[0], &v->t2[i].share[1], &v->t2[i].share[2] };
		for ( int k = 0; k < 10; ++k )
		{
			float keep = *field[k];
			*field[k] = keep + 0.25f;
			all &= tyre2_hash( 1469598103934665603ull, v ) != base;
			*field[k] = keep;
		}
	}
	CHECK( all && tyre2_hash( 1469598103934665603ull, v ) == base, "each of the ten states of each tyre changes the hash" );
	v->features = 0u;
	v->t2[2].gas += 5.0f;
	CHECK( tyre2_hash( 77ull, v ) == 77ull, "and none of them on a track without the tyre" );
}

int main( int argc, char** argv )
{
	int only = argc > 1 ? atoi( argv[1] ) : 0;
	if ( !only || only == 1 ) level_and_shape();
	if ( !only || only == 2 ) pressure();
	if ( !only || only == 3 ) heat();
	if ( !only || only == 4 ) compounds();
	if ( !only || only == 5 ) kernel();
	printf( "%d checks, %d failed\n", g_checks, g_fail );
	return g_fail ? 1 : 0;
}
