// test_tyre2_life.c — what a stint does to the tyre of track version 3
// (docs/DRIVING-NEXT.md §8 and §14, package 7): wear by zone, graining,
// blistering, flat spots, a carcass that fails, and the one factor of tyre
// life.
//
// Sections 1 to 8 hold one car's tyres through tyre2_life.c and tyre2.c
// directly; sections 9 to 13 drive the kernel through its public calls on
// the pad of car2_pad.h.
//
//   test_tyre2_life [section]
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
#define LIFE ( TYRE | SIM_FEATURE_TYRELIFE )
// The numbers of tyre2_life.c the checks work out their expectations from.
#define TREAD_MM 5.0f
#define TURN_C3 91.0f // the middle of C3's window, 82 to 100

static Vehicle g_v;

// A car with the tyre and its life, off the blankets, every zone held at the
// turning point of the medium so that only what a check asks for moves.
static Vehicle* fresh( uint32_t compound, float factor )
{
	memset( &g_v, 0, sizeof g_v );
	g_v.features = SIM_FEATURE_TYRE2 | SIM_FEATURE_TYRELIFE;
	g_v.compound = compound;
	g_v.wear_rate = factor;
	tyre2_circuit_default( &g_v );
	tyre2_reset( &g_v );
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		g_v.wheels[i].t_brake = 25.0f;
	}
	return &g_v;
}

static void temps( Vehicle* v, float zone, float bulk )
{
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		Tyre2State* s = &v->t2[i];
		s->zone[0] = s->zone[1] = s->zone[2] = zone;
		s->bulk = bulk;
	}
}

// Seconds of sliding at `watts` on every tyre, the temperatures held.
static void slide( Vehicle* v, float seconds, float watts, float abrasion, int locked )
{
	for ( int t = 0; t < (int)( seconds * 400.0f + 0.5f ); ++t )
	{
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			tyre2_life_tick( v, i, 1, watts, abrasion, locked, 50.0f );
		}
	}
}

static float near( float got, float want, float share )
{
	return fabsf( got - want ) <= share * fabsf( want );
}

// ---------------------------------------------------------------------------
// 1. The three rates of the source
// ---------------------------------------------------------------------------

static void rates( void )
{
	printf( "1. the three rates [S: West 2020]\n" );
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 10.0f, 150000.0f, 1.0f, 0 );
	float at150 = v->t2l[1].wear[1] / 10.0f;
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 10.0f, 15000.0f, 1.0f, 0 );
	float at15 = v->t2l[1].wear[1] / 10.0f;
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 10.0f, 1500.0f, 1.0f, 0 );
	float at1 = v->t2l[1].wear[1] / 10.0f;
	printf( "   rubbing: %.5f mm/s at 150 kW, %.6f at 15 kW, %.3g at 1.5 kW (the law: 0.09, 0.002261, 5.68e-05)\n", at150, at15, at1 );
	CHECK( near( at150, 0.09f, 0.005f ), "0.09 mm/s at 150 kW: %.5f", at150 );
	CHECK( near( at15, 0.09f * powf( 0.1f, 1.6f ), 0.012f ), "the power 1.6 at a tenth: %.6f", at15 );
	CHECK( near( at1, 0.09f * powf( 0.01f, 1.6f ), 0.012f ), "and at a hundredth: %.3g", at1 );

	// 30 K too cold, sliding with the whole gate; 30 K too hot, rolling.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3 - 30.0f, TURN_C3 - 30.0f );
	slide( v, 10.0f, 30000.0f, 1.0f, 0 );
	float rub30 = 0.09f * powf( 0.2f, 1.6f );
	float cold = v->t2l[1].wear[1] / 10.0f - rub30;
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3 + 30.0f, TURN_C3 );
	slide( v, 10.0f, 0.0f, 1.0f, 0 );
	float hot = v->t2l[1].wear[1] / 10.0f;
	printf( "   30 K too cold while sliding: %.5f mm/s beside the rubbing; 30 K too hot: %.5f mm/s (0.0036 and 0.0072)\n", cold, hot );
	CHECK( near( cold, 0.0036f, 0.03f ), "graining 0.4e-5 x 30^2: %.5f", cold );
	CHECK( near( hot, 0.0072f, 0.01f ), "blistering 0.8e-5 x 30^2: %.5f", hot );
	// 0.3 mm in 90 s for 30 K too cold, as the data file works it out.
	CHECK( near( 90.0f * cold, 0.32f, 0.05f ), "0.3 mm in 90 s: %.3f", 90.0f * cold );

	// A cold tyre on a straight tears nothing off; a hot tyre in the air
	// loses nothing.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3 - 30.0f, TURN_C3 - 30.0f );
	slide( v, 60.0f, 300.0f, 1.0f, 0 );
	CHECK( v->t2l[1].wear[1] < 0.0005f && v->t2l[1].grain[1] < 0.003f, "cold and rolling straight: %.5f mm, layer %.4f",
		   v->t2l[1].wear[1], v->t2l[1].grain[1] );
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3 + 30.0f, TURN_C3 );
	for ( int t = 0; t < 4000; ++t )
	{
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			tyre2_life_tick( v, i, 0, 0.0f, 1.0f, 0, 50.0f );
		}
	}
	CHECK( v->t2l[1].wear[1] == 0.0f, "hot in the air: %.5f mm", v->t2l[1].wear[1] );

	// The texture of the road: 7 % more on old, open asphalt.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 10.0f, 150000.0f, 1.072f, 0 );
	CHECK( near( v->t2l[1].wear[1] / 10.0f, 0.09f * 1.072f, 0.005f ), "abrasion scales the rubbing: %.5f", v->t2l[1].wear[1] / 10.0f );
}

// ---------------------------------------------------------------------------
// 2. Zones, compounds, the life factor
// ---------------------------------------------------------------------------

static void zones_and_factor( void )
{
	printf( "2. zones, compounds and the one factor of tyre life\n" );
	// The loaded shoulder wears more.
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	v->t2[1].share[0] = 0.20f;
	v->t2[1].share[1] = 0.30f;
	v->t2[1].share[2] = 0.50f;
	slide( v, 10.0f, 60000.0f, 1.0f, 0 );
	const Tyre2Life* l = &v->t2l[1];
	printf( "   shares 0.20 / 0.30 / 0.50 at 60 kW: %.4f / %.4f / %.4f mm in 10 s\n", l->wear[0], l->wear[1], l->wear[2] );
	CHECK( l->wear[2] > 1.8f * l->wear[1] && l->wear[1] > 1.6f * l->wear[0], "the loaded shoulder wears more" );
	CHECK( near( l->wear[2] / l->wear[0], powf( 2.5f, 1.6f ), 0.02f ), "by the same power law: %.3f", l->wear[2] / l->wear[0] );
	CHECK( near( g_v.wheels[1].wear, l->wear[2] / TREAD_MM, 0.001f ), "sim_tire_wear is the zone furthest gone: %.4f", g_v.wheels[1].wear );

	// Each softer compound wears a quarter faster: by rubbing, and by heat
	// at the same temperature. The wear by heat turns at 91 C for every
	// compound (the reference compound's turning point); a turning point per
	// window made the steps 1.5 and 2.3 on a circuit, where the stints of
	// 2025 and 2026 say a quarter.
	float worn[SIM_COMPOUND_COUNT], heat[SIM_COMPOUND_COUNT], just[SIM_COMPOUND_COUNT];
	for ( uint32_t c = 0; c < SIM_COMPOUND_COUNT; ++c )
	{
		// Rubbing: at the compound's own turning point or the common one,
		// whichever is hotter, so nothing is torn off cold; what the heat
		// adds there is taken off again.
		float at = c == SIM_COMPOUND_HARD ? 97.5f : TURN_C3, life = c == SIM_COMPOUND_SOFT ? 0.8f : c == SIM_COMPOUND_HARD ? 1.25f : 1.0f;
		v = fresh( c, 1.0f );
		temps( v, at, at );
		slide( v, 10.0f, 60000.0f, 1.0f, 0 );
		worn[c] = v->t2l[1].wear[1] - 10.0f * 0.8e-5f * ( at - TURN_C3 ) * ( at - TURN_C3 ) / life;
		// Heat alone: 30 K above the common turning point, rolling.
		v = fresh( c, 1.0f );
		temps( v, TURN_C3 + 30.0f, TURN_C3 );
		slide( v, 10.0f, 0.0f, 1.0f, 0 );
		heat[c] = v->t2l[1].wear[1];
		// And just above it, where a turning point per window would give the
		// hard nothing at all.
		v = fresh( c, 1.0f );
		temps( v, TURN_C3 + 5.0f, TURN_C3 );
		slide( v, 10.0f, 0.0f, 1.0f, 0 );
		just[c] = v->t2l[1].wear[1];
	}
	printf( "   10 s at 60 kW: soft (C4) %.4f, medium (C3) %.4f, hard (C2) %.4f mm; 10 s at 121 C: %.4f, %.4f, %.4f mm\n", worn[0], worn[1],
			worn[2], heat[0], heat[1], heat[2] );
	CHECK( near( worn[0] / worn[1], 1.25f, 0.01f ) && near( worn[1] / worn[2], 1.25f, 0.01f ), "a quarter per step by rubbing: %.3f and %.3f",
		   worn[0] / worn[1], worn[1] / worn[2] );
	CHECK( near( heat[0] / heat[1], 1.25f, 0.01f ) && near( heat[1] / heat[2], 1.25f, 0.01f ) && near( heat[1], 0.072f, 0.01f ),
		   "and a quarter per step by heat, from one turning point: %.3f and %.3f", heat[0] / heat[1], heat[1] / heat[2] );
	CHECK( near( just[0] / just[1], 1.25f, 0.01f ) && near( just[1] / just[2], 1.25f, 0.01f ) && just[2] > 0.0f,
		   "also 5 K above it, inside the hard's own window: %.5f, %.5f, %.5f mm", just[0], just[1], just[2] );

	// The factor scales wear, graining, blistering and the clearing together.
	float wear[3], grain[3], blister[3];
	const float factor[3] = { 1.0f, 3.0f, 6.0f };
	for ( int k = 0; k < 3; ++k )
	{
		v = fresh( SIM_COMPOUND_MEDIUM, tyre2_life_factor( &g_v, factor[k] ) );
		temps( v, 71.0f, 150.0f );
		slide( v, 3.0f, 20000.0f, 1.0f, 0 );
		wear[k] = v->t2l[1].wear[1];
		grain[k] = v->t2l[1].grain[1];
		blister[k] = v->t2l[1].blister[1];
	}
	printf( "   3 s cold on top and hot inside at factor 1, 3, 6: wear %.4f %.4f %.4f mm, layer %.4f %.4f %.4f, holes %.4f %.4f %.4f\n", wear[0],
			wear[1], wear[2], grain[0], grain[1], grain[2], blister[0], blister[1], blister[2] );
	CHECK( near( wear[2] / wear[0], 6.0f, 0.002f ) && near( wear[1] / wear[0], 3.0f, 0.002f ), "wear by the factor" );
	CHECK( near( blister[2] / blister[0], 6.0f, 0.002f ), "blistering by the factor: %.3f", blister[2] / blister[0] );
	CHECK( grain[2] > 4.2f * grain[0] && grain[2] < 6.0f * grain[0], "graining by the factor, less what it clears meanwhile: %.3f",
		   grain[2] / grain[0] );
	// The clearing: a layer at 0.5 in a warm tyre, the same number of steps.
	float left[2];
	for ( int k = 0; k < 2; ++k )
	{
		v = fresh( SIM_COMPOUND_MEDIUM, k ? 8.0f : 1.0f );
		temps( v, 95.0f, 95.0f );
		v->t2l[1].grain[1] = 0.5f;
		slide( v, k ? 1.0f : 8.0f, 30000.0f, 1.0f, 0 );
		left[k] = v->t2l[1].grain[1];
	}
	CHECK( near( left[1], left[0], 0.01f ) && left[0] < 0.4f, "the layer clears 8 times as fast at factor 8: %.4f after 8 s, %.4f after 1 s",
		   left[0], left[1] );
	CHECK( tyre2_life_factor( &g_v, 12.0f ) == 6.0f && tyre2_life_factor( &g_v, -1.0f ) == 0.0f && tyre2_life_factor( &g_v, 2.5f ) == 2.5f,
		   "the factor is 0 or up to 6" );

	// Factor 0: nothing moves, whatever is done to the tyre.
	v = fresh( SIM_COMPOUND_MEDIUM, 0.0f );
	temps( v, 60.0f, 150.0f );
	v->t2[1].carcass = 250.0f;
	v->t2p[1].flat = 1.0f;
	slide( v, 5.0f, 200000.0f, 2.0f, 0 );
	slide( v, 1.0f, 200000.0f, 2.0f, 1 );
	Tyre2Life none = { 0 };
	CHECK( memcmp( &v->t2l[1], &none, sizeof none ) == 0 && v->t2l_phase == 0u && v->wheels[1].wear == 0.0f && v->wheels[1].flat == 0.0f,
		   "factor 0 leaves every state at nothing" );
}

// ---------------------------------------------------------------------------
// 3. Graining
// ---------------------------------------------------------------------------

static float layer_after( uint32_t compound, float zone, float seconds, float watts )
{
	Vehicle* v = fresh( compound, 1.0f );
	temps( v, zone, zone );
	slide( v, seconds, watts, 1.0f, 0 );
	return v->t2l[1].grain[1];
}

static void graining( void )
{
	printf( "3. graining\n" );
	// How much: by how far the surface is below the turning point.
	float at5 = layer_after( SIM_COMPOUND_MEDIUM, TURN_C3 - 5.0f, 600.0f, 30000.0f );
	float at21 = layer_after( SIM_COMPOUND_MEDIUM, TURN_C3 - 21.0f, 600.0f, 30000.0f );
	float at32 = layer_after( SIM_COMPOUND_MEDIUM, TURN_C3 - 32.0f, 600.0f, 30000.0f );
	float at32_low = layer_after( SIM_COMPOUND_MEDIUM, TURN_C3 - 32.0f, 6000.0f, 6000.0f );
	printf( "   settled layer at 5, 21 and 32 K below the turning point: %.3f, %.3f, %.3f (at a fifth of the sliding power %.3f)\n", at5, at21,
			at32, at32_low );
	printf( "   as grip: %.2f %%, %.2f %%, %.2f %%\n", 6.0f * at5, 6.0f * at21, 6.0f * at32 );
	CHECK( 6.0f * at21 > 1.0f && 6.0f * at21 < 1.8f, "a typical case costs 1 to 1.5 %%: %.2f %%", 6.0f * at21 );
	CHECK( 6.0f * at32 > 3.0f && 6.0f * at32 < 5.0f, "a bad one 3 to 5 %%: %.2f %%", 6.0f * at32 );
	CHECK( 6.0f * at5 < 0.15f, "a tyre near its window has next to none: %.2f %%", 6.0f * at5 );
	CHECK( near( at32_low, at32, 0.03f ), "how much does not depend on how hard the tyre is worked: %.3f against %.3f", at32_low, at32 );
	// How fast: by how hard it is worked.
	float quick = layer_after( SIM_COMPOUND_MEDIUM, TURN_C3 - 32.0f, 20.0f, 30000.0f );
	float slow = layer_after( SIM_COMPOUND_MEDIUM, TURN_C3 - 32.0f, 20.0f, 6000.0f );
	CHECK( quick > 5.0f * slow, "a tyre worked hard grains sooner: %.3f against %.3f after 20 s", quick, slow );
	// The softer compound grains more readily at the same shortfall.
	float soft = layer_after( SIM_COMPOUND_SOFT, 88.0f - 21.0f, 600.0f, 30000.0f );
	float hard = layer_after( SIM_COMPOUND_HARD, 97.5f - 21.0f, 600.0f, 30000.0f );
	printf( "   21 K below its own turning point: C4 %.3f, C3 %.3f, C2 %.3f\n", soft, at21, hard );
	CHECK( near( soft / at21, 1.2f, 0.02f ) && near( hard / at21, 0.8f, 0.02f ), "by the compound's figure" );
	// It never passes a full layer, 6 % of the grip.
	Vehicle* v = fresh( SIM_COMPOUND_SOFT, 8.0f );
	temps( v, 20.0f, 20.0f );
	slide( v, 600.0f, 30000.0f, 1.0f, 0 );
	CHECK( v->t2l[1].grain[1] == 1.0f && near( tyre2_life_held( v, 1, 1 ), 0.06f, 0.001f ), "the cap is 6 %%: layer %.3f, held %.4f",
		   v->t2l[1].grain[1], tyre2_life_held( v, 1, 1 ) );

	// It clears once the tyre works: seconds of sliding until a quarter is left.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, 93.0f, 93.0f );
	v->t2l[1].grain[1] = at32;
	float t_quarter = 0.0f;
	for ( int t = 0; t < 400 * 600 && v->t2l[1].grain[1] > 0.25f * at32; ++t )
	{
		slide( v, 1.0f / 400.0f, 20000.0f, 1.0f, 0 );
		t_quarter += 1.0f / 400.0f;
	}
	printf( "   a warm tyre at 20 kW clears three quarters of it in %.0f s of sliding\n", t_quarter );
	CHECK( t_quarter > 20.0f && t_quarter < 90.0f, "it clears with the rubbing: %.0f s", t_quarter );

	// Cold and grained cost no more than the larger of the two.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	for ( int z = 0; z < 3; ++z )
	{
		v->t2l[1].grain[z] = 0.5f; // 3 %
	}
	temps( v, 91.0f, 91.0f );
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	float warm = v->t2p[1].thermal;
	temps( v, 60.0f, 60.0f ); // the curve alone takes 2.3 %
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	float cold_grained = v->t2p[1].thermal;
	temps( v, 45.0f, 45.0f ); // the curve alone takes 6.6 %
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	float colder = v->t2p[1].thermal;
	for ( int z = 0; z < 3; ++z )
	{
		v->t2l[1].grain[z] = 0.0f;
	}
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	float colder_clean = v->t2p[1].thermal;
	printf( "   thermal grip with half a layer: %.4f warm, %.4f at 60 C, %.4f at 45 C (%.4f there without the layer)\n", warm, cold_grained,
			colder, colder_clean );
	CHECK( near( warm, 0.97f, 0.0005f ), "half a layer holds 3 %% back: %.4f", warm );
	CHECK( near( cold_grained, 0.97f, 0.0005f ), "a little cold and grained: the layer alone, not both: %.4f", cold_grained );
	CHECK( colder == colder_clean && colder < 0.94f, "very cold and grained: the temperature curve alone: %.4f", colder );
}

// ---------------------------------------------------------------------------
// 4. Blistering
// ---------------------------------------------------------------------------

static void blistering( void )
{
	printf( "4. blistering\n" );
	// The inside of the tread: 0.8 bulk and 0.2 surface, from 124 deg C on C3.
	float after[4];
	const float bulk[4] = { 128.0f, 133.0f, 138.0f, 148.0f };
	for ( int k = 0; k < 4; ++k )
	{
		Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
		temps( v, 100.0f, bulk[k] );
		slide( v, 80.0f, 10000.0f, 1.0f, 0 );
		after[k] = v->t2l[3].blister[1];
	}
	printf( "   one lap of 80 s with the bulk at 128, 133, 138 and 148 C, the surface at 100 C: %.3f, %.3f, %.3f, %.3f of a full set\n", after[0],
			after[1], after[2], after[3] );
	CHECK( after[0] == 0.0f, "none below the limit" );
	CHECK( near( after[1], 80.0f * 0.8e-5f * 2.4f * 2.4f / 0.3f, 0.02f ) && near( after[2] / after[1], 6.4f * 6.4f / ( 2.4f * 2.4f ), 0.02f ) &&
			   near( after[3] / after[1], 14.4f * 14.4f / ( 2.4f * 2.4f ), 0.02f ),
		   "then with the square of the excess over 124 C" );
	// 10 K of bulk between the ends of the pressure range show.
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, 104.0f, 135.0f );
	slide( v, 800.0f, 10000.0f, 1.0f, 0 );
	float low = v->t2l[3].blister[1];
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, 102.0f, 125.0f );
	slide( v, 800.0f, 10000.0f, 1.0f, 0 );
	float high = v->t2l[3].blister[1];
	printf( "   ten laps with the bulk at 135 C: %.3f; at 125 C, as eight steps of pressure up: %.3f\n", low, high );
	CHECK( low > 0.25f && high == 0.0f, "the pressure shows in the blisters" );
	// The softer compound blisters sooner.
	float soft_c, hard_c;
	v = fresh( SIM_COMPOUND_SOFT, 1.0f );
	temps( v, 100.0f, 133.0f );
	slide( v, 80.0f, 10000.0f, 1.0f, 0 );
	soft_c = v->t2l[3].blister[1];
	v = fresh( SIM_COMPOUND_HARD, 1.0f );
	temps( v, 100.0f, 133.0f );
	slide( v, 80.0f, 10000.0f, 1.0f, 0 );
	hard_c = v->t2l[3].blister[1];
	CHECK( soft_c > 1.5f * after[1] && hard_c == 0.0f, "C4 %.3f, C3 %.3f, C2 %.3f at the same heat", soft_c, after[1], hard_c );
	// The cap, and what it holds back.
	v = fresh( SIM_COMPOUND_MEDIUM, 8.0f );
	temps( v, 130.0f, 160.0f );
	slide( v, 300.0f, 10000.0f, 1.0f, 0 );
	CHECK( v->t2l[3].blister[1] == 1.0f && near( tyre2_life_held( v, 3, 1 ), 0.10f, 0.001f ), "the cap is 10 %%: %.3f, held %.4f",
		   v->t2l[3].blister[1], tyre2_life_held( v, 3, 1 ) );
	// Cool again, the holes stay until the zone has worn a further 15 %.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, 100.0f );
	v->t2l[3].blister[1] = 1.0f;
	slide( v, 20.0f, 0.0f, 1.0f, 0 );
	CHECK( v->t2l[3].blister[1] == 1.0f, "they do not heal by standing" );
	float before = v->t2l[3].wear[1];
	while ( v->t2l[3].blister[1] > 0.5f )
	{
		slide( v, 0.01f, 150000.0f, 1.0f, 0 );
	}
	float half = v->t2l[3].wear[1] - before;
	while ( v->t2l[3].blister[1] > 0.0f )
	{
		slide( v, 0.01f, 150000.0f, 1.0f, 0 );
	}
	float gone = v->t2l[3].wear[1] - before;
	printf( "   a full set of blisters is half gone after %.3f mm of wear and gone after %.3f mm (15 %% of 5 mm is 0.75)\n", half, gone );
	CHECK( near( gone, 0.75f, 0.02f ) && near( half, 0.375f, 0.03f ), "gone with 15 %% of the tread" );
	// Hot again while they are there: they do not wear off, they grow.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, 100.0f, 140.0f );
	v->t2l[3].blister[1] = 0.5f;
	slide( v, 5.0f, 150000.0f, 1.0f, 0 );
	CHECK( v->t2l[3].blister[1] > 0.5f, "a tyre that is still cooked keeps them: %.3f", v->t2l[3].blister[1] );
}

// ---------------------------------------------------------------------------
// 5. The tread that is left
// ---------------------------------------------------------------------------

static float grip_at( float worn_share, int zone_only )
{
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	for ( int z = 0; z < 3; ++z )
	{
		v->t2l[1].wear[z] = zone_only < 0 || zone_only == z ? worn_share * TREAD_MM : 0.0f;
	}
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	return v->t2p[1].mu1;
}

static void tread( void )
{
	printf( "5. the tread that is left\n" );
	float new_tyre = grip_at( 0.0f, -1 );
	float g25 = grip_at( 0.25f, -1 ) / new_tyre, g75 = grip_at( 0.75f, -1 ) / new_tyre, g90 = grip_at( 0.90f, -1 ) / new_tyre,
		  g100 = grip_at( 1.0f, -1 ) / new_tyre;
	printf( "   grip at 25, 75, 90 and 100 %% of the tread gone: %.4f, %.4f, %.4f, %.4f\n", g25, g75, g90, g100 );
	CHECK( near( 1.0f - g75, 0.05f, 0.02f ), "5 %% at 75 %%: %.4f", 1.0f - g75 );
	CHECK( near( g25, 1.0f - 0.067f * 0.25f, 0.0003f ), "in a straight line before that: %.4f", g25 );
	CHECK( g75 - g90 > 3.0f * ( 0.067f * 0.15f ) && g100 < 0.84f, "then the cliff: %.4f at 90 %%, %.4f at the cords", g90, g100 );
	// A worn shoulder costs by the load it carries.
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	v->t2l[1].wear[2] = TREAD_MM;
	v->t2[1].share[0] = 0.25f;
	v->t2[1].share[1] = 0.30f;
	v->t2[1].share[2] = 0.45f;
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	float loaded = v->t2p[1].mu1 / new_tyre;
	v->t2[1].share[0] = 0.45f;
	v->t2[1].share[2] = 0.25f;
	tyre2_patch( v, 1, 40.0f, 3500.0f );
	float unloaded = v->t2p[1].mu1 / new_tyre;
	CHECK( near( 1.0f - loaded, 0.45f * 0.167f, 0.01f ) && near( 1.0f - unloaded, 0.25f * 0.167f, 0.01f ),
		   "a shoulder down to the cords: %.4f leaning on it, %.4f leaning away", loaded, unloaded );
	// A thin tread holds less heat: the same sliding warms it faster.
	float rise[2];
	for ( int k = 0; k < 2; ++k )
	{
		v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
		for ( int z = 0; z < 3; ++z )
		{
			v->t2l[1].wear[z] = k ? 0.8f * TREAD_MM : 0.0f;
		}
		for ( int t = 0; t < 200; ++t )
		{
			tyre2_tick( v, 1, 1, 3500.0f, 20000.0f, 0.0f, 40.0f, 0.0f, 0.0f, 25.0f, 30.0f );
		}
		rise[k] = v->t2[1].zone[1] - 70.0f;
	}
	printf( "   half a second at 20 kW warms the middle zone by %.1f K new and %.1f K at 80 %% worn\n", rise[0], rise[1] );
	CHECK( rise[1] > 1.5f * rise[0] && rise[1] < 2.2f * rise[0], "a thin tread swings more" );
	// A new tyre with the life is the tyre without it, to the bit.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	v->t2[1].share[0] = 0.31f;
	v->t2[1].share[1] = 0.36f;
	v->t2[1].share[2] = 0.33f;
	v->t2[1].zone[0] = 77.0f;
	v->t2[1].zone[2] = 104.0f;
	tyre2_patch( v, 1, 61.0f, 4100.0f );
	Tyre2Patch with = v->t2p[1];
	v->features = SIM_FEATURE_TYRE2;
	tyre2_patch( v, 1, 61.0f, 4100.0f );
	with.flat = v->t2p[1].flat;
	CHECK( memcmp( &with, &v->t2p[1], sizeof with ) == 0, "nothing worn, nothing held: the patch of package 3b bit for bit" );
}

// ---------------------------------------------------------------------------
// 6. Flat spots
// ---------------------------------------------------------------------------

static void flat_spots( void )
{
	printf( "6. flat spots\n" );
	// A locked wheel rubs one patch: at 5.4 kN and 55 m/s the dry road gives
	// about 300 kW, a soaked one 100 kW.
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 0.5f, 300000.0f, 1.0f, 1 );
	float dry = v->t2l[1].spot;
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 0.5f, 100000.0f, 1.0f, 1 );
	float wet = v->t2l[1].spot;
	printf( "   half a second locked: %.2f mm at 300 kW, %.2f mm at 100 kW\n", dry, wet );
	CHECK( near( dry, 0.5f * 15.0f * 0.09f * powf( 2.0f, 1.6f ), 0.01f ), "the rubbing law on one patch: %.3f mm", dry );
	CHECK( wet < 0.2f * dry, "less sliding power flattens much less: %.3f mm", wet );
	CHECK( near( v->wheels[1].flat, wet / 4.0f, 0.001f ), "sim_tire_flat is the depth against 4 mm: %.3f", v->wheels[1].flat );
	CHECK( v->t2l[1].wear[1] == 0.0f, "what goes into the spot does not wear the rest" );
	slide( v, 5.0f, 300000.0f, 1.0f, 1 );
	CHECK( v->t2l[1].spot == 4.0f && v->wheels[1].flat == 1.0f, "never deeper than a full flat spot" );
	// The life factor does not scale it; factor 0 switches it off.
	v = fresh( SIM_COMPOUND_MEDIUM, 8.0f );
	slide( v, 0.5f, 100000.0f, 1.0f, 1 );
	CHECK( near( v->t2l[1].spot, wet, 0.001f ), "a lock-up is the same at every factor: %.3f", v->t2l[1].spot );
	// Loose ground gives way: a fifth of the abrasion, a fifth of the spot.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	slide( v, 0.5f, 100000.0f, 0.2f, 1 );
	CHECK( near( v->t2l[1].spot, 0.2f * wet, 0.001f ), "the spot follows the abrasion of the ground: %.3f mm", v->t2l[1].spot );
	// A new set has none.
	tyre2_new_set( v );
	CHECK( v->t2l[1].spot == 0.0f && v->wheels[1].flat == 0.0f && v->wheels[1].wear == 0.0f, "a new set is round" );
}

// ---------------------------------------------------------------------------
// 7. The carcass
// ---------------------------------------------------------------------------

static void carcass( void )
{
	printf( "7. the carcass\n" );
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	v->t2[3].carcass = 140.0f;
	slide( v, 600.0f, 0.0f, 1.0f, 0 );
	CHECK( v->t2l[3].ruin == 0.0f, "a carcass at 140 C lasts" );
	float secs[2];
	const float at[2] = { 175.0f, 200.0f };
	for ( int k = 0; k < 2; ++k )
	{
		v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
		temps( v, TURN_C3, TURN_C3 );
		v->t2[3].carcass = at[k];
		secs[k] = 0.0f;
		while ( v->t2l[3].ruin < 1.0f && secs[k] < 900.0f )
		{
			slide( v, 0.5f, 0.0f, 1.0f, 0 );
			secs[k] += 0.5f;
		}
	}
	printf( "   it comes apart after %.0f s at 175 C and %.0f s at 200 C\n", secs[0], secs[1] );
	CHECK( near( secs[1], 10.0f, 0.06f ) && near( secs[0], 40.0f, 0.06f ), "with the square of the excess over 150 C" );
	CHECK( v->t2[3].leak == 0.5f, "and lets its air go: leak %.2f", v->t2[3].leak );
	tyre2_patch( v, 3, 40.0f, 3500.0f );
	float grip = v->t2p[3].mu1, rolling = v->t2p[3].rolling;
	v->t2l[3].ruin = 0.0f;
	tyre2_patch( v, 3, 40.0f, 3500.0f );
	CHECK( near( grip / v->t2p[3].mu1, 0.5f, 0.001f ) && near( rolling - v->t2p[3].rolling, 0.25f, 0.001f ),
		   "what is left grips half as well and drags with a quarter of its load: %.3f, +%.3f", grip / v->t2p[3].mu1, rolling - v->t2p[3].rolling );
	// Without air: by the distance, and sooner at speed.
	float metres[2];
	const float ms[2] = { 27.8f, 69.4f };
	for ( int k = 0; k < 2; ++k )
	{
		v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
		temps( v, TURN_C3, TURN_C3 );
		v->t2p[3].flat = 1.0f;
		metres[k] = 0.0f;
		while ( v->t2l[3].ruin < 1.0f && metres[k] < 20000.0f )
		{
			for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
			{
				tyre2_life_tick( v, i, 1, 0.0f, 1.0f, 0, ms[k] );
			}
			metres[k] += ms[k] / 400.0f;
		}
	}
	printf( "   without air it lasts %.0f m at 100 km/h and %.0f m at 250 km/h\n", metres[0], metres[1] );
	CHECK( metres[0] > 3500.0f && metres[0] < 4500.0f && metres[1] < 0.45f * metres[0], "a flat tyre gets home slowly, not fast" );
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	v->t2p[3].flat = 0.0f;
	slide( v, 600.0f, 0.0f, 1.0f, 0 );
	CHECK( v->t2l[3].ruin == 0.0f, "a tyre on its air is not hurt by rolling" );

	// Worn through: the wear a zone on the cords would still take goes into
	// the carcass, 1 mm as the mean of the three zones [E]. At 150 kW a zone
	// loses 0.09 mm/s.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	for ( int z = 0; z < 3; ++z )
	{
		v->t2l[3].wear[z] = 0.99f * TREAD_MM;
	}
	slide( v, 0.5f, 150000.0f, 1.0f, 0 );
	CHECK( v->t2l[3].ruin == 0.0f && v->t2l[3].wear[1] < TREAD_MM, "a tread at 99 %% and above does not hurt the carcass: %.3f", v->t2l[3].ruin );
	float through = 0.0f;
	while ( v->t2l[3].ruin < 1.0f && through < 60.0f )
	{
		slide( v, 0.05f, 150000.0f, 1.0f, 0 );
		through += 0.05f;
	}
	// 0.5 s were spent on the last 0.05 mm of tread.
	printf( "   worn through at 150 kW: it comes apart %.2f s after the cords show\n", through - 0.05f );
	CHECK( near( through - 0.05f, 1.0f / 0.09f, 0.03f ) && v->t2l[3].wear[1] == TREAD_MM && v->t2[3].leak == 0.5f,
		   "a tyre worn through comes apart after 1 mm more: %.2f s at 0.09 mm/s", through - 0.05f );
	// One shoulder on the cords counts a third.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, TURN_C3, TURN_C3 );
	v->t2l[3].wear[2] = TREAD_MM;
	slide( v, 5.0f, 150000.0f, 1.0f, 0 );
	CHECK( near( v->t2l[3].ruin, 5.0f * 0.09f / 3.0f, 0.02f ) && v->t2l[1].ruin == 0.0f, "one zone on the cords counts a third: %.4f",
		   v->t2l[3].ruin );
	// It is wear: the life factor scales it, and factor 0 stops it.
	v = fresh( SIM_COMPOUND_MEDIUM, 8.0f );
	temps( v, TURN_C3, TURN_C3 );
	v->t2l[3].wear[2] = TREAD_MM;
	slide( v, 0.5f, 150000.0f, 1.0f, 0 );
	CHECK( near( v->t2l[3].ruin, 8.0f * 0.5f * 0.09f / 3.0f, 0.02f ), "eight times as fast at factor 8: %.4f", v->t2l[3].ruin );
}

// ---------------------------------------------------------------------------
// 8. State: hash, new set, rejoin, outputs
// ---------------------------------------------------------------------------

static void state( void )
{
	printf( "8. state and outputs\n" );
	Vehicle* v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	uint64_t base = tyre2_hash( 1u, v );
	int moved = 0, fields = 0;
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		float* f = (float*)&v->t2l[i];
		for ( size_t k = 0; k < sizeof( Tyre2Life ) / sizeof( float ); ++k )
		{
			float keep = f[k];
			f[k] = 0.25f;
			moved += tyre2_hash( 1u, v ) != base;
			f[k] = keep;
			fields++;
		}
	}
	CHECK( moved == fields && fields == 48, "each of the %d life states is in the hash (%d)", fields, moved );
	v->wear_rate = 2.0f;
	CHECK( tyre2_hash( 1u, v ) != base, "so is the life factor" );
	v->wear_rate = 1.0f;
	v->t2l_phase = 1u;
	CHECK( tyre2_hash( 1u, v ) != base, "and the phase of the slow step" );
	v->t2l_phase = 0u;
	CHECK( tyre2_hash( 1u, v ) == base, "back to where it was" );
	// Without the bit the life is not in the hash: package 3b's.
	v->features = SIM_FEATURE_TYRE2;
	uint64_t off = tyre2_hash( 1u, v );
	v->t2l[2].wear[0] = 1.0f;
	v->wear_rate = 3.0f;
	CHECK( tyre2_hash( 1u, v ) == off && off != base, "a track without the bit hashes as package 3b" );

	// Rejoin keeps the tyres as they were; a new set is new.
	v = fresh( SIM_COMPOUND_MEDIUM, 1.0f );
	temps( v, 60.0f, 150.0f );
	v->t2[2].carcass = 160.0f;
	slide( v, 3.0f, 40000.0f, 1.0f, 0 );
	slide( v, 0.1f, 200000.0f, 1.0f, 1 );
	static Vehicle after;
	memset( &after, 0, sizeof after );
	after.features = v->features;
	tyre2_circuit_default( &after );
	tyre2_rejoin( &after, v );
	CHECK( memcmp( after.t2l, v->t2l, sizeof after.t2l ) == 0 && after.t2l_phase == v->t2l_phase && v->t2l[2].wear[1] > 0.0f &&
			   v->t2l[2].grain[1] > 0.0f && v->t2l[2].blister[1] > 0.0f && v->t2l[2].spot > 0.0f && v->t2l[2].ruin > 0.0f,
		   "a rejoin keeps wear, layer, holes, spot and carcass" );
	// Outputs.
	const Tyre2Life* l = &v->t2l[2];
	CHECK( near( tyre2_life_out( v, 2, 1u ), l->wear[1] / TREAD_MM, 0.001f ) && tyre2_life_out( v, 2, 4u ) == l->grain[1] &&
			   tyre2_life_out( v, 2, 7u ) == l->blister[1],
		   "zones by number" );
	CHECK( near( tyre2_life_out( v, 2, SIM_LIFE_GRAINING ), ( l->grain[0] + l->grain[1] + l->grain[2] ) / 3.0f, 0.001f ) &&
			   near( tyre2_life_out( v, 2, SIM_LIFE_BLISTERING ), ( l->blister[0] + l->blister[1] + l->blister[2] ) / 3.0f, 0.001f ) &&
			   tyre2_life_out( v, 2, SIM_LIFE_SPOT_MM ) == l->spot && tyre2_life_out( v, 2, SIM_LIFE_CARCASS ) == l->ruin &&
			   tyre2_life_out( v, 2, SIM_LIFE_FACTOR ) == 1.0f,
		   "the tyre's graining, blistering, spot, carcass and the factor" );
	CHECK( near( tyre2_life_out( v, 2, SIM_LIFE_HELD ), 0.06f * l->grain[1] + 0.10f * l->blister[1], 0.01f ) &&
			   tyre2_life_out( v, 2, SIM_LIFE_TREAD ) < 1.0f && tyre2_life_out( v, 2, SIM_LIFE_WEAR_MM ) > 0.0f &&
			   tyre2_life_out( v, 2, 99u ) == 0.0f,
		   "held, tread and wear in mm" );
	uint64_t worn = tyre2_hash( 1u, v );
	tyre2_new_set( v );
	Tyre2Life none = { 0 };
	CHECK( memcmp( &v->t2l[2], &none, sizeof none ) == 0 && tyre2_hash( 1u, v ) != worn, "a new set has nothing of the old one" );
	v->features = SIM_FEATURE_TYRE2;
	CHECK( tyre2_life_out( v, 2, 1u ) == 0.0f && tyre2_life_out( v, 2, SIM_LIFE_FACTOR ) == 0.0f, "outputs are 0 without the bit" );
}

// ---------------------------------------------------------------------------
// 9. On the pad: the gate
// ---------------------------------------------------------------------------

// A drive that uses everything: away, weave, a stamped pedal, away again.
static void drive_tick( int t )
{
	int phase = t / 400;
	int32_t steer = phase >= 6 && phase < 14 ? (int32_t)( 9000.0f * ( ( ( t / 300 ) & 1 ) ? 1.0f : -1.0f ) ) : 0;
	uint32_t brake = phase >= 16 && phase < 19 ? 65535u : 0u;
	pad_step( steer, brake ? 0u : 65535u, brake, phase < 6 ? SIM_FLAG_BOOST : 0u, 1 );
}

static void gate( void )
{
	printf( "9. the gate\n" );
	// The life of a tyre that is not there is refused.
	CHECK( pad_load( CAR | SIM_FEATURE_TYRELIFE, 3 ) == SIM_ERR_BAD_FEATURES, "the life bit without the tyre bit is refused" );
	// Bit on, factor 0: the car of package 3b tick for tick.
	enum { N = 400 * 26, EVERY = 40 };
	static unsigned char ref[N / EVERY][184];
	static uint64_t ref_hash[N / EVERY];
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	sim_set_wear( 0.0f );
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	for ( int t = 0; t < N; ++t )
	{
		drive_tick( t );
		if ( t % EVERY == EVERY - 1 )
		{
			memcpy( ref[t / EVERY], sim_state(), 184 );
			ref_hash[t / EVERY] = pad_hash();
		}
	}
	float top = 0.0f;
	CHECK( pad_load( LIFE, 3 ) == 0, "pad with the tyre and its life" );
	CHECK( sim_tire_life( 0, SIM_LIFE_FACTOR ) == 1.0f, "a new track starts at real life: factor %.1f", sim_tire_life( 0, SIM_LIFE_FACTOR ) );
	sim_set_wear( 20.0f );
	CHECK( sim_tire_life( 0, SIM_LIFE_FACTOR ) == 6.0f, "the factor stops at 6" );
	sim_set_wear( 0.0f );
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	int same = 0, hash_same = 0;
	for ( int t = 0; t < N; ++t )
	{
		drive_tick( t );
		top = fmaxf( top, pad_kmh() );
		if ( t % EVERY == EVERY - 1 )
		{
			same += memcmp( ref[t / EVERY], sim_state(), 184 ) == 0;
			hash_same += ref_hash[t / EVERY] == pad_hash();
		}
	}
	printf( "   26 s of driving to %.0f km/h, weaving and a stamped pedal: %d of %d states equal with the bit on and factor 0\n", top, same,
			N / EVERY );
	CHECK( same == N / EVERY, "bit on, factor 0: the state of package 3b at every sample" );
	CHECK( hash_same == 0, "the hash differs: the life states and the factor are in it" );
	CHECK( sim_tire_wear( 0 ) == 0.0f && sim_tire_flat( 0 ) == 0.0f && sim_tire_life( 0, SIM_LIFE_SPOT_MM ) == 0.0f, "and nothing aged" );
	// Factor 1: the same drive ages the tyres, and the car is no longer the same.
	sim_set_wear( 1.0f );
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	for ( int t = 0; t < N; ++t )
	{
		drive_tick( t );
	}
	printf( "   the same drive at real life: front left worn %.2f %%, flat spot %.2f mm, rear left worn %.2f %%\n", 100.0f * sim_tire_wear( 1 ),
			sim_tire_life( 1, SIM_LIFE_SPOT_MM ), 100.0f * sim_tire_wear( 3 ) );
	CHECK( sim_tire_wear( 1 ) > 0.0f && sim_tire_wear( 3 ) > 0.0f && memcmp( ref[N / EVERY - 1], sim_state(), 184 ) != 0, "real life ages them" );
	// A reset and a pit stop fit new tyres; the factor is the session's and stays.
	sim_pit_repair();
	CHECK( sim_tire_wear( 1 ) == 0.0f && sim_tire_flat( 1 ) == 0.0f && sim_tire_life( 3, SIM_LIFE_WEAR_MM ) == 0.0f, "a pit stop fits a new set" );
	sim_set_wear( 3.0f );
	sim_reset();
	CHECK( sim_tire_life( 0, SIM_LIFE_FACTOR ) == 3.0f && sim_tire_wear( 1 ) == 0.0f, "a reset keeps the factor of the session" );
	// On a track without the bit sim_set_wear is what it was.
	CHECK( pad_load( TYRE, 3 ) == 0, "pad with the tyre" );
	CHECK( sim_tire_life( 0, SIM_LIFE_FACTOR ) == 0.0f && sim_tire_life( 0, 0u ) == 0.0f, "no life outputs without the bit" );
}

// ---------------------------------------------------------------------------
// 10. On the pad: a lock-up, dry and wet
// ---------------------------------------------------------------------------

typedef struct LockUp
{
	float spot[2]; // front tyres (mm)
	float metres;
	float thump; // largest change of the front left load from one tick to the next after the stop, at 100 km/h (N)
} LockUp;

static LockUp lock_up( float kmh, float wetness )
{
	LockUp o = { 0 };
	pad_start_setup( 0, 0, 0u, 0 );
	sim_set_wetness( wetness );
	g_shift_wait = 0;
	pad_reach( kmh, kmh > 150.0f ? SIM_FLAG_BOOST : 0u, 90.0f );
	for ( int t = 0; t < 4000 && pad_kmh() > 30.0f; ++t )
	{
		pad_step( 0, 0, 65535u, 0u, 1 );
		o.metres += sim_state()->speed / 400.0f;
	}
	o.spot[0] = sim_tire_life( 0, SIM_LIFE_SPOT_MM );
	o.spot[1] = sim_tire_life( 1, SIM_LIFE_SPOT_MM );
	sim_set_wetness( 0.0f );
	return o;
}

static void lock_ups( void )
{
	printf( "10. a lock-up\n" );
	CHECK( pad_load( LIFE, 3 ) == 0, "pad with the tyre and its life" );
	LockUp dry = lock_up( 140.0f, 0.0f ), wet = lock_up( 140.0f, 1.0f ), fast = lock_up( 200.0f, 0.0f );
	printf( "   a stamped pedal from 140 km/h to 30: dry %.1f m, flat spots %.2f and %.2f mm; soaked %.1f m, %.2f and %.2f mm\n", dry.metres,
			dry.spot[0], dry.spot[1], wet.metres, wet.spot[0], wet.spot[1] );
	printf( "   from 200 km/h, dry: %.1f m, %.2f and %.2f mm\n", fast.metres, fast.spot[0], fast.spot[1] );
	float d = fmaxf( dry.spot[0], dry.spot[1] ), w = fmaxf( wet.spot[0], wet.spot[1] ), f = fmaxf( fast.spot[0], fast.spot[1] );
	CHECK( d > 0.3f, "a stamped pedal from 140 km/h flattens a front tyre: %.2f mm", d );
	CHECK( w < 0.7f * d, "a lock-up in the wet flattens less than in the dry, though it slides further: %.2f against %.2f mm", w, d );
	CHECK( wet.metres > dry.metres, "the wet stop is the longer one" );
	CHECK( f >= d, "and from higher speed no less: %.2f mm", f );
	// It thumps once a turn, and it costs grip, as on version 2.
	CHECK( sim_tire_flat( 0 ) > 0.0f && near( sim_tire_flat( 0 ), sim_tire_life( 0, SIM_LIFE_SPOT_MM ) / 4.0f, 0.001f ) &&
			   near( sim_tire_flat( 1 ), sim_tire_life( 1, SIM_LIFE_SPOT_MM ) / 4.0f, 0.001f ),
		   "sim_tire_flat reports it, once: %.3f for %.2f mm", sim_tire_flat( 0 ), sim_tire_life( 0, SIM_LIFE_SPOT_MM ) );
	// A stop held at the limit leaves the tyres round.
	LimitStop held = pad_limit_stop( 0, 140.0f, 0.07f, 0.0f );
	CHECK( sim_tire_life( 0, SIM_LIFE_SPOT_MM ) == 0.0f && sim_tire_life( 1, SIM_LIFE_SPOT_MM ) == 0.0f && held.front_gone < 0.05f,
		   "a stop held at the limit flattens nothing" );
}

// ---------------------------------------------------------------------------
// 11. On the pad: a tyre without air (open question 52)
// ---------------------------------------------------------------------------

static int g_left = 1;
static float g_yaw, g_foot;
static void straight( float kmh, uint32_t flags )
{
	const SimStateV1* s = sim_state();
	g_yaw += s->ang_vel[1] / 400.0f;
	float want = -( 3.0f * g_yaw + 0.4f * s->ang_vel[1] );
	want = want > 0.5f ? 0.5f : ( want < -0.5f ? -0.5f : want );
	float err = kmh - pad_kmh();
	g_foot += 0.0008f * err;
	g_foot = g_foot < 0.0f ? 0.0f : ( g_foot > 1.0f ? 1.0f : g_foot );
	float cmd = g_foot + 0.08f * err;
	cmd = cmd < 0.0f ? 0.0f : ( cmd > 1.0f ? 1.0f : cmd );
	pad_step( (int32_t)( 32767.0f * want ) * g_left, (uint32_t)( cmd * 65535.0f ), 0, flags, 1 );
}

static void which_way( void )
{
	pad_start( 0u, 0 );
	pad_reach( 60.0f, 0u, 30.0f );
	for ( int t = 0; t < 200; ++t )
	{
		pad_step( 3000, 20000u, 0, 0u, 1 );
	}
	g_left = sim_state()->ang_vel[1] > 0.0f ? 1 : -1;
}

static void no_air( void )
{
	printf( "11. a tyre without air\n" );
	CHECK( pad_load( LIFE, 3 ) == 0, "pad with the tyre and its life" );
	which_way();
	// Flat out with the rear left tyre losing its air at speed.
	float top[2] = { 0 }, ruin_s = -1.0f, ruin_m = 0.0f, carcass_then = 0.0f, after = 0.0f;
	for ( int k = 0; k < 2; ++k )
	{
		pad_start( 0u, 0 );
		g_shift_wait = 0;
		g_yaw = 0.0f;
		g_foot = 1.0f;
		pad_reach( 250.0f, SIM_FLAG_BOOST, 60.0f );
		if ( k )
		{
			sim_tire_leak( 3, 0.5f );
		}
		float metres = 0.0f;
		for ( int t = 0; t < 400 * 50; ++t )
		{
			straight( 400.0f, SIM_FLAG_BOOST );
			metres += sim_state()->speed / 400.0f;
			top[k] = fmaxf( top[k], pad_kmh() );
			if ( k && ruin_s < 0.0f && sim_tire_life( 3, SIM_LIFE_CARCASS ) >= 1.0f )
			{
				ruin_s = (float)t / 400.0f;
				ruin_m = metres;
				carcass_then = sim_tire_layer( 3, 4 );
			}
		}
		after = pad_kmh();
	}
	printf( "   flat out: %.0f km/h on sound tyres; the rear left without air comes apart after %.1f s and %.0f m (carcass %.0f C), and the car "
			"then runs %.0f km/h\n",
			top[0], ruin_s, ruin_m, carcass_then, after );
	CHECK( ruin_s > 3.0f && ruin_s < 25.0f, "a flat tyre driven flat out comes apart within seconds: %.1f s", ruin_s );
	CHECK( after < top[0] - 25.0f, "and what is left holds the car back: %.0f against %.0f km/h", after, top[0] );
	// Driven home at 100 km/h: how far it gets.
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	g_yaw = 0.0f;
	g_foot = 0.3f;
	pad_reach( 100.0f, 0u, 30.0f );
	sim_tire_leak( 3, 0.5f );
	float metres = 0.0f, worst = 0.0f;
	int t = 0;
	for ( ; t < 400 * 400 && sim_tire_life( 3, SIM_LIFE_CARCASS ) < 1.0f; ++t )
	{
		straight( 100.0f, 0u );
		metres += sim_state()->speed / 400.0f;
		worst = fmaxf( worst, fabsf( sim_state()->ang_vel[1] ) );
	}
	printf( "   at 100 km/h it lasts %.0f m (%.0f s), carcass %.0f C at the end, the nose never turning faster than %.3f rad/s\n", metres,
			(float)t / 400.0f, sim_tire_layer( 3, 4 ), worst );
	CHECK( metres > 2500.0f && metres < 5000.0f, "driven home slowly it lasts 2.5 to 5 km: %.0f m", metres );
	CHECK( worst < 0.2f, "and the car stays in hand: %.3f rad/s", worst );
	// Sound tyres flat out for the same time: nothing happens to the carcass.
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	g_yaw = 0.0f;
	g_foot = 1.0f;
	for ( int k = 0; k < 400 * 60; ++k )
	{
		straight( 400.0f, SIM_FLAG_BOOST );
	}
	CHECK( sim_tire_life( 2, SIM_LIFE_CARCASS ) == 0.0f && sim_tire_life( 0, SIM_LIFE_CARCASS ) == 0.0f,
		   "a minute flat out on sound tyres does not hurt the carcass (rear %.0f C)", sim_tire_layer( 2, 4 ) );
}

// ---------------------------------------------------------------------------
// 12. On the pad: wear in a corner
// ---------------------------------------------------------------------------

static void corner_wear( void )
{
	printf( "12. wear in a corner\n" );
	CHECK( pad_load( LIFE, 3 ) == 0, "pad with the tyre and its life" );
	which_way();
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	g_foot = 0.3f;
	pad_reach( 120.0f, 0u, 30.0f );
	// To the left at 0.22 of the lock for 25 s: the right tyres carry it.
	for ( int t = 0; t < 400 * 25; ++t )
	{
		float lock = fminf( 0.22f, (float)t / 2000.0f );
		float err = 120.0f - pad_kmh();
		g_foot += 0.0008f * err;
		g_foot = g_foot < 0.0f ? 0.0f : ( g_foot > 1.0f ? 1.0f : g_foot );
		float cmd = g_foot + 0.08f * err;
		cmd = cmd < 0.0f ? 0.0f : ( cmd > 1.0f ? 1.0f : cmd );
		pad_step( (int32_t)( lock * 32767.0f ) * g_left, (uint32_t)( cmd * 65535.0f ), 0, 0u, 1 );
	}
	const SimStateV1* s = sim_state();
	float g_side = fabsf( s->speed * s->ang_vel[1] ) / G;
	float fr[3], fl[3];
	for ( uint32_t z = 0; z < 3; ++z )
	{
		fr[z] = 100.0f * sim_tire_life( 0, z );
		fl[z] = 100.0f * sim_tire_life( 1, z );
	}
	printf( "   25 s to the left at %.2f g and %.0f km/h: front right worn %.2f / %.2f / %.2f %% (inner, middle, outer), front left %.2f / %.2f / "
			"%.2f %%; rear right %.2f %%, rear left %.2f %%\n",
			g_side, pad_kmh(), fr[0], fr[1], fr[2], fl[0], fl[1], fl[2], 100.0f * sim_tire_wear( 2 ), 100.0f * sim_tire_wear( 3 ) );
	CHECK( g_side > 1.5f, "the car corners: %.2f g", g_side );
	CHECK( fr[1] > 2.0f * fl[1], "the tyre that carries the corner wears more: %.2f against %.2f %%", fr[1], fl[1] );
	CHECK( fr[2] > fr[0], "and on its loaded shoulder: outer %.2f, inner %.2f %%", fr[2], fr[0] );
	CHECK( near( sim_tire_wear( 0 ), fmaxf( fr[0], fmaxf( fr[1], fr[2] ) ) / 100.0f, 0.001f ), "sim_tire_wear is its worst zone" );
}

// ---------------------------------------------------------------------------
// 13. On the pad: worn tyres cost grip once
// ---------------------------------------------------------------------------

// The pressure part of the grip, as tyre2.c works it out.
static float p_term( int wheel )
{
	float d = 0.22f * ( sim_tire_pressure( (uint32_t)wheel ) / ( wheel < 2 ? 1.72f : 1.65f ) - 1.0f );
	return 1.0f - 0.30f * d + 0.195f * d * d;
}

// From 150 km/h the pedal rises to full in two seconds, without a reset: the
// most the front tyres hold over their load on the way to locking (the mean
// of 20 ticks), and what their state says they should hold then, against a
// new tyre at the reference pressure inside its window.
static float front_hold( float* by_state )
{
	double fx[20] = { 0 }, fz[20] = { 0 }, sum_x = 0.0, sum_z = 0.0;
	float best = 0.0f;
	for ( int t = 0; t < 400 * 30 && pad_kmh() < 150.0f; ++t )
	{
		straight( 400.0f, 0u );
	}
	*by_state = 0.0f;
	for ( int t = 0; t < 800 && pad_kmh() > 30.0f; ++t )
	{
		pad_step( 0, 0, (uint32_t)( 65535.0f * (float)( t + 1 ) / 800.0f ), 0u, 1 );
		int k = t % 20;
		sum_x += -( sim_tire_fx( 0 ) + sim_tire_fx( 1 ) ) - fx[k];
		sum_z += ( sim_tire_load( 0 ) + sim_tire_load( 1 ) ) - fz[k];
		fx[k] = -( sim_tire_fx( 0 ) + sim_tire_fx( 1 ) );
		fz[k] = sim_tire_load( 0 ) + sim_tire_load( 1 );
		if ( t >= 20 && sum_x / sum_z > best )
		{
			best = (float)( sum_x / sum_z );
			*by_state = 0.5f * ( sim_tire_life( 0, SIM_LIFE_TREAD ) * sim_tire_grip( 0 ) * p_term( 0 ) +
								 sim_tire_life( 1, SIM_LIFE_TREAD ) * sim_tire_grip( 1 ) * p_term( 1 ) );
		}
	}
	return best;
}

// Circles at 120 km/h with the tyre life at `factor`: to the left, then to
// the right, each side until its outer front tyre is 45 % worn (or, with
// `ticks` given, for that long) and the car points down the pad again, so
// the circles stay beside the line it came on. Then eight seconds straight,
// and the stop. Returns what front_hold returns.
static float circles_then_stop( float factor, int ticks[2], float worn[2], float* by_state )
{
	pad_start( 0u, 0 );
	g_shift_wait = 0;
	g_foot = 0.5f;
	g_yaw = 0.0f;
	sim_set_wear( factor );
	pad_reach( 120.0f, 0u, 30.0f );
	const SimStateV1* s = sim_state();
	float yaw = 0.0f, lock = 0.0f;
	int t = 0, side = 1, since = 0;
	for ( ; t < 400 * 400 && side != 0; ++t, ++since )
	{
		yaw += s->ang_vel[1] / 400.0f;
		yaw = yaw > 3.14159265f ? yaw - 6.2831853f : ( yaw < -3.14159265f ? yaw + 6.2831853f : yaw );
		int enough = factor > 0.0f ? sim_tire_wear( side > 0 ? 0u : 1u ) >= 0.55f : since >= ticks[side > 0 ? 0 : 1];
		if ( enough && fabsf( yaw ) < 0.03f )
		{
			if ( factor > 0.0f )
			{
				ticks[side > 0 ? 0 : 1] = since - 200; // the other run may come round a little earlier or later
			}
			side = side > 0 ? -1 : 0;
			since = 0;
		}
		float want = 0.22f * (float)side;
		lock += want > lock ? fminf( 0.0005f, want - lock ) : -fminf( 0.0005f, lock - want );
		float err = 120.0f - pad_kmh();
		g_foot += 0.0008f * err;
		g_foot = g_foot < 0.0f ? 0.0f : ( g_foot > 1.0f ? 1.0f : g_foot );
		float cmd = g_foot + 0.08f * err;
		cmd = cmd < 0.0f ? 0.0f : ( cmd > 1.0f ? 1.0f : cmd );
		pad_step( (int32_t)( lock * 32767.0f ) * g_left, (uint32_t)( cmd * 65535.0f ), 0, 0u, 1 );
	}
	worn[0] = sim_tire_wear( 0 );
	worn[1] = sim_tire_wear( 1 );
	sim_set_wear( factor > 0.0f ? 1.0f : 0.0f );
	g_yaw = yaw;
	for ( int k = 0; k < 400 * 8; ++k )
	{
		straight( 120.0f, 0u );
	}
	return front_hold( by_state );
}

static void worn_in_the_car( void )
{
	printf( "13. worn tyres in the car\n" );
	CHECK( pad_load( LIFE, 3 ) == 0, "pad with the tyre and its life" );
	which_way();
	// The same drive twice: with the tyre life at its most, and with it off,
	// so that both sets of tyres are equally warm.
	int ticks[2] = { 0, 0 };
	float worn[2], none[2], state_worn, state_new;
	float hold_worn = circles_then_stop( 6.0f, ticks, worn, &state_worn );
	float hold_new = circles_then_stop( 0.0f, ticks, none, &state_new );
	sim_set_wear( 1.0f );
	float got = hold_worn / hold_new, want = state_worn / state_new;
	printf( "   front tyres worn to %.0f and %.0f %% in %.0f s of circling: they hold %.3f of their load at the most, against %.3f after the "
			"same drive without wear: %.4f of it; tread, temperature and pressure say %.4f\n",
			100.0f * worn[0], 100.0f * worn[1], (float)( ticks[0] + ticks[1] + 400 ) / 400.0f, hold_worn, hold_new, got, want );
	CHECK( fminf( worn[0], worn[1] ) >= 0.45f && fmaxf( worn[0], worn[1] ) < 0.75f && none[0] + none[1] < 1e-6f,
		   "the circles wear the front tyres, short of the cliff: %.2f and %.2f (without wear %g and %g)", worn[0], worn[1], none[0], none[1] );
	CHECK( want < 0.975f, "worn tyres hold less: %.4f", want );
	CHECK( fabsf( got / want - 1.0f ) < 0.015f, "and the car loses what the zones say, once: %.4f against %.4f", got, want );
}

int main( int argc, char** argv )
{
	int only = argc > 1 ? atoi( argv[1] ) : 0;
	void ( *section[] )( void ) = { rates, zones_and_factor, graining, blistering, tread, flat_spots, carcass, state, gate, lock_ups, no_air,
									corner_wear, worn_in_the_car };
	for ( int i = 0; i < (int)( sizeof section / sizeof section[0] ); ++i )
	{
		if ( only == 0 || only == i + 1 )
		{
			section[i]();
		}
	}
	printf( "%s: %d checks, %d failed\n", g_fail ? "FAILED" : "ok", g_checks, g_fail );
	return g_fail ? 1 : 0;
}
