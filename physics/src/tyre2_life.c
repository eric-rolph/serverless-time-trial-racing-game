// tyre2_life.c — what a stint does to the tyre of track version 3: wear by
// zone, graining, blistering, flat spots, and a carcass that fails
// (docs/DRIVING-NEXT.md §8 and §14, package 7).
//
// Nothing here runs on a track without SIM_FEATURE_TYRELIFE, and nothing
// moves while the life factor of the session is 0 (sim_set_wear). With every
// state at nothing the tyre is the tyre of package 3b bit for bit.
//
// Rates [S: West, dissertation, University of Pretoria 2020, equations 3.85
// to 3.87 and table B.4, after Tremlett and Limebeer 2016; read by the author
// of artifacts/apex/TYRE-DATA.md §4, not opened again here], in mm of tread a
// second:
//   rubbing      0.09 (sliding power / 150 kW)^1.6
//   graining     0.4e-5 (turning point - tread)^2   below the turning point
//   blistering   0.8e-5 (tread - turning point)^2   above it
// The turning point is the middle of the compound's window. All three take
// rubber off; each zone has its own, from the share of the load it carries
// and its own temperature.
//
// What the source does not give, and what is therefore an estimate [E] or a
// choice [C] here: how much tread there is to lose, which temperature each
// rate reads in a tyre with zones and layers, what graining and blisters
// cost in grip and how they go away, flat spots, and the carcass.
//
// Deterministic: multiply, add, compare and sqrtf only. The slow step runs
// for one wheel per tick, every wheel each fourth tick, with the mean sliding
// power of its four ticks.

#include "gen3.h"

#define T2L_RUB 0.09f		   // mm/s at the reference power [S]
#define T2L_RUB_W 150000.0f   // W [S]
#define T2L_GRAIN 0.4e-5f	   // mm/s per K^2 [S]
#define T2L_BLISTER 0.8e-5f   // mm/s per K^2 [S]

#ifndef T2L_TREAD_MM
// Tread a zone can lose before the cords show [E, set against the stints of
// 2025 and 2026: a medium loses about 5 % of its grip in 25 to 30 laps before
// the cliff, TYRE-DATA §5].
#define T2L_TREAD_MM 5.0f
// The "tread" of the two rates by temperature is the surface of the zone:
// the source's tread is a layer of 0.5 kg, which is the three zones here
// (tyre2.c), and its carcass holds what is bulk and carcass here.
//
// Graining needs sliding: cold rubber is torn off by shear. The cold rate
// counts in full from this sliding power of a whole tyre on, and below it
// with the same power law as the rubbing [C]. A cold tyre on a straight tears
// nothing off. Graining as a layer: this much graining wear makes a full one,
// and the same depth of rubbing takes it off again (mm) [E]. With one law for
// both, how much a tyre grains follows from how far its surface is below the
// turning point (0.26 of a full layer at 21 K, 0.60 at 32 K, next to nothing
// at 5 K), and how fast it comes and goes from how hard the tyre is worked:
// the 6 to 12 laps to clear [M: race laps of 2026] are those of a loaded
// front tyre at a steady pace.
#define T2L_SLIDE_W 30000.0f
#define T2L_GRAIN_MM 0.12f
#define T2L_CLEAR_MM 0.12f
// Blisters: holes from heat inside the tread, so they read the bulk more
// than the surface (0.8 and 0.2) [C]: the pressure shows in the bulk (10 K
// between the ends of the setup) and hardly on the surface (2 K). They start
// 3 K below the blister limit of the compound's table [C] and build with
// West's hot rate over this much rubber for a full set of them (mm) [E].
// They stay until the zone, cool again, has worn a further 15 % of its
// tread [C].
#define T2L_BLISTER_BULK 0.8f
#define T2L_BLISTER_BELOW 3.0f
#define T2L_BLISTER_MM 0.30f
#define T2L_BLISTER_STAYS 0.15f
#endif
// Grip. Wear: 5 % gone at 75 % of the tread [M: TYRE-DATA §5], then the
// cliff of version 2. Graining up to 6 % and blistering up to 10 % [C caps of
// the plan; a typical case of graining costs 1 to 1.5 %].
#define T2L_WEAR_GRIP 0.067f
#define T2L_CLIFF_FROM 0.75f
#define T2L_CLIFF 1.6f
#define T2L_GRAIN_GRIP 0.06f
#define T2L_BLISTER_GRIP 0.10f
// A thin tread holds less heat: its share of the zone's heat capacity [E].
#define T2L_THIN 0.6f
// A locked wheel rubs one patch instead of the whole tread: the rubbing rate
// times the circumference over the patch length, 2.07 m over 0.14 m [E from
// the geometry]. A spot this deep is a full flat spot for the older outputs
// (mm) [C].
#define T2L_SPOT_FOCUS 15.0f
#define T2L_SPOT_MM 4.0f
// The carcass [E, no measurement]. It is hurt by heat above 150 deg C (a
// sound one runs at 105 to 126), fully in 10 s at 200 deg C; by running
// without air: 6 km at walking pace, a quarter of that at 250 km/h; and by a
// tread that is worn through (T2L_CORD_MM below). A
// carcass that has come apart lets its air go, grips half as well and drags
// with a quarter of its load.
#define T2L_CARCASS_C 150.0f
#define T2L_CARCASS_K 0.02f
#define T2L_CARCASS_S 10.0f
#define T2L_RIM_M 6000.0f
#define T2L_RIM_V 40.0f
#define T2L_RUIN_GRIP 0.5f
// A zone worn to the cords: the wear it would still take goes into what lies
// between the tread and a carcass that lets go, this much of it (mm) as the
// mean of the three zones [E, no measurement; that a tyre run past its tread
// fails is known from the ends of long stints, the size is not]. One shoulder
// on the cords counts a third, so the cliff is felt across the tread before
// the tyre goes. It is wear, so the life factor scales it like the tread.
#define T2L_CORD_MM 1.0f
#define T2L_RUIN_ROLLING 0.25f
#define T2L_RUIN_LEAK 0.5f
// The life factor of a session: 1 is real life, a short race up to this [C].
// It began at 8. Since a tyre that is worn through comes apart, 8 left no
// compound that lasts a pushed race of five laps on `gp`, and the soft came
// apart in the last of five steady ones; at 6 every compound lasts five
// steady laps and the hard five pushed ones (docs/DRIVING-NEXT.md, section 8).
#define T2L_FACTOR_MAX 6.0f

#define T2L_TICK ( 1.0f / 400.0f )
#define T2L_STEP ( 4.0f / 400.0f )

static float sClamp01( float x )
{
	return x < 0.0f ? 0.0f : ( x > 1.0f ? 1.0f : x );
}

// x^1.6 for x >= 0, as x^(1 + 1/2 + 1/16 + 1/32 + 1/128) = x^1.6016: within
// 1 % of the power from a hundredth of the reference to a hundred times it.
static float sPow16( float x )
{
	if ( !( x > 0.0f ) )
	{
		return 0.0f;
	}
	float r2 = sqrtf( x ), r4 = sqrtf( r2 ), r8 = sqrtf( r4 ), r16 = sqrtf( r8 ), r32 = sqrtf( r16 );
	float r128 = sqrtf( sqrtf( r32 ) );
	return x * r2 * r16 * r32 * r128;
}

int tyre2_life_on( const Vehicle* v )
{
	return ( v->features & SIM_FEATURE_TYRELIFE ) != 0u;
}

float tyre2_life_factor( const Vehicle* v, float rate )
{
	(void)v;
	return rate > 0.0f ? ( rate > T2L_FACTOR_MAX ? T2L_FACTOR_MAX : rate ) : 0.0f;
}

void tyre2_life_new_set( Vehicle* v )
{
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->t2l[i] = ( Tyre2Life ){ 0 };
		if ( tyre2_life_on( v ) )
		{
			v->wheels[i].wear = 0.0f;
			v->wheels[i].flat = 0.0f;
		}
	}
	v->t2l_phase = 0u;
}

void tyre2_life_rejoin( Vehicle* v, const Vehicle* before )
{
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->t2l[i] = before->t2l[i];
	}
	v->t2l_phase = before->t2l_phase;
}

uint64_t tyre2_life_hash( uint64_t h, const Vehicle* v )
{
	if ( tyre2_life_on( v ) )
	{
		h = gen3_fnv( h, v->t2l, sizeof( v->t2l ) );
		h = gen3_fnv( h, &v->t2l_phase, sizeof( v->t2l_phase ) );
		h = gen3_fnv( h, &v->wear_rate, sizeof( v->wear_rate ) );
	}
	return h;
}

static float sWorn( const Tyre2Life* l, int zone )
{
	return sClamp01( l->wear[zone] * ( 1.0f / T2L_TREAD_MM ) );
}

float tyre2_life_held( const Vehicle* v, int wheel, int zone )
{
	const Tyre2Life* l = &v->t2l[wheel];
	return T2L_GRAIN_GRIP * l->grain[zone] + T2L_BLISTER_GRIP * l->blister[zone];
}

float tyre2_life_tread( const Vehicle* v, int wheel, int zone )
{
	float w = sWorn( &v->t2l[wheel], zone );
	float cliff = w > T2L_CLIFF_FROM ? w - T2L_CLIFF_FROM : 0.0f;
	return 1.0f - T2L_WEAR_GRIP * w - T2L_CLIFF * cliff * cliff;
}

float tyre2_life_thin( const Vehicle* v, int wheel, int zone )
{
	return 1.0f - T2L_THIN * sWorn( &v->t2l[wheel], zone );
}

void tyre2_life_carcass( const Vehicle* v, int wheel, float* grip, float* rolling )
{
	float ruin = v->t2l[wheel].ruin;
	*grip = 1.0f - T2L_RUIN_GRIP * ruin;
	*rolling = T2L_RUIN_ROLLING * ruin;
}

float tyre2_life_out( const Vehicle* v, int wheel, uint32_t which )
{
	const Tyre2Life* l = &v->t2l[wheel];
	const Tyre2State* s = &v->t2[wheel];
	if ( !tyre2_life_on( v ) )
	{
		return 0.0f;
	}
	if ( which < 3u )
	{
		return sWorn( l, (int)which );
	}
	if ( which < 6u )
	{
		return l->grain[which - 3u];
	}
	if ( which < 9u )
	{
		return l->blister[which - 6u];
	}
	switch ( which )
	{
		case SIM_LIFE_GRAINING:
			return ( l->grain[0] + l->grain[1] + l->grain[2] ) * ( 1.0f / 3.0f );
		case SIM_LIFE_BLISTERING:
			return ( l->blister[0] + l->blister[1] + l->blister[2] ) * ( 1.0f / 3.0f );
		case SIM_LIFE_SPOT_MM:
			return l->spot;
		case SIM_LIFE_CARCASS:
			return l->ruin;
		case SIM_LIFE_HELD:
			return s->share[0] * tyre2_life_held( v, wheel, 0 ) + s->share[1] * tyre2_life_held( v, wheel, 1 ) +
				   s->share[2] * tyre2_life_held( v, wheel, 2 );
		case SIM_LIFE_TREAD:
			return 1.0f - s->share[0] * ( 1.0f - tyre2_life_tread( v, wheel, 0 ) ) -
				   s->share[1] * ( 1.0f - tyre2_life_tread( v, wheel, 1 ) ) -
				   s->share[2] * ( 1.0f - tyre2_life_tread( v, wheel, 2 ) );
		case SIM_LIFE_FACTOR:
			return v->wear_rate;
		case SIM_LIFE_WEAR_MM:
			return ( l->wear[0] + l->wear[1] + l->wear[2] ) * ( 1.0f / 3.0f );
		default:
			return 0.0f;
	}
}

void tyre2_life_tick( Vehicle* v, int wheel, int in_contact, float slide_w, float abrasion, int locked, float speed )
{
	if ( !tyre2_life_on( v ) || !( v->wear_rate > 0.0f ) )
	{
		return;
	}
	Tyre2Life* l = &v->t2l[wheel];
	Tyre2State* s = &v->t2[wheel];
	WheelRuntime* w = &v->wheels[wheel];
	float life, graining, turn, hot_turn, blister_from;
	tyre2_compound_life( v, &life, &graining, &turn, &hot_turn, &blister_from );
	blister_from -= T2L_BLISTER_BELOW;
	if ( wheel == 0 )
	{
		v->t2l_phase++;
	}
	if ( in_contact )
	{
		if ( locked )
		{
			// The whole sliding power rubs one patch. Not scaled by the life
			// factor: a lock-up is an event, not a rate of the stint [C].
			l->spot += T2L_RUB * sPow16( slide_w * ( 1.0f / T2L_RUB_W ) ) * abrasion * ( T2L_SPOT_FOCUS * T2L_TICK ) / life;
			l->spot = l->spot > T2L_SPOT_MM ? T2L_SPOT_MM : l->spot;
			w->flat = l->spot * ( 1.0f / T2L_SPOT_MM );
		}
		else
		{
			l->power += slide_w;
		}
	}
	if ( ( ( v->t2l_phase + (uint32_t)wheel ) & 3u ) != 0u )
	{
		return;
	}

	float sp = speed < 0.0f ? -speed : speed;
	float p = 0.25f * l->power;
	l->power = 0.0f;
	// Rolling: the hot rate and the blisters need a tread that is worked.
	float roll = in_contact ? ( sp < 20.0f ? sp * ( 1.0f / 20.0f ) : 1.0f ) : 0.0f;
	float base = T2L_RUB * sPow16( p * ( 1.0f / T2L_RUB_W ) ) * abrasion / life;
	float k = v->wear_rate * T2L_STEP;
	float worst = 0.0f, cords = 0.0f;
	for ( int z = 0; z < 3; ++z )
	{
		float u = 3.0f * s->share[z];
		float rub = base * sPow16( u );
		float cold = turn - s->zone[z];
		float hot = s->zone[z] - hot_turn;
		float slide = cold > 0.0f ? u * p * ( 1.0f / T2L_SLIDE_W ) : 0.0f;
		slide = slide < 1.0f ? sPow16( slide ) : 1.0f;
		float over = ( 1.0f - T2L_BLISTER_BULK ) * s->zone[z] + T2L_BLISTER_BULK * s->bulk - blister_from;
		float gr = cold > 0.0f ? T2L_GRAIN * cold * cold * slide : 0.0f;
		float bl = hot > 0.0f ? T2L_BLISTER * hot * hot * roll : 0.0f;
		float holes = over > 0.0f ? T2L_BLISTER * over * over * roll : 0.0f;
		float wear = rub + ( gr + bl ) / life;
		l->wear[z] += k * wear;
		if ( l->wear[z] > T2L_TREAD_MM )
		{
			cords += ( l->wear[z] - T2L_TREAD_MM ) * ( 1.0f / 3.0f );
			l->wear[z] = T2L_TREAD_MM;
		}
		// The layer is torn rubber: the rubbing takes it off by the law
		// itself, whatever the compound under it lasts.
		l->grain[z] = sClamp01( l->grain[z] + k * ( graining * gr * ( 1.0f / T2L_GRAIN_MM ) -
													 l->grain[z] * rub * life * ( 1.0f / T2L_CLEAR_MM ) ) );
		l->blister[z] = sClamp01( l->blister[z] + k * ( over > 0.0f ? holes * ( 1.0f / T2L_BLISTER_MM )
																	: -wear * ( 1.0f / ( T2L_BLISTER_STAYS * T2L_TREAD_MM ) ) ) );
		float worn = sWorn( l, z );
		worst = worn > worst ? worn : worst;
	}
	w->wear = worst; // the older output: the zone that is furthest gone

	// The carcass: heat, and running without air.
	float heat = s->carcass - T2L_CARCASS_C;
	float flat = v->t2p[wheel].flat;
	float ruin = cords * ( 1.0f / ( T2L_CORD_MM * T2L_STEP ) );
	if ( heat > 0.0f )
	{
		heat *= T2L_CARCASS_K;
		ruin += heat * heat * ( 1.0f / T2L_CARCASS_S );
	}
	if ( flat > 0.0f && in_contact )
	{
		float q = sp * ( 1.0f / T2L_RIM_V );
		ruin += flat * sp * ( 1.0f / T2L_RIM_M ) * ( 1.0f + q * q );
	}
	if ( ruin > 0.0f && l->ruin < 1.0f )
	{
		l->ruin += ruin * T2L_STEP;
		if ( l->ruin >= 1.0f )
		{
			l->ruin = 1.0f;
			s->leak = s->leak > T2L_RUIN_LEAK ? s->leak : T2L_RUIN_LEAK;
		}
	}
}
