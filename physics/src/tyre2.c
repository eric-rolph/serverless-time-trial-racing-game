// tyre2.c — the tyre of track version 3: inflation pressure, three tread
// zones, four layers, growth with speed, compounds, and a friction level
// that matches the real cars (docs/DRIVING-NEXT.md §8, package 3).
//
// Nothing here runs on a track without SIM_FEATURE_TYRE2. The brush model,
// its combined slip, the relaxation and the locked-wheel drop stay those of
// vehicle.c: this file gives them a friction level, a bristle stiffness, a
// patch length and a thermal grip factor once per tick (tyre2_patch), and
// moves the slow states once per tick with the mean power of the four
// sub-steps (tyre2_tick).
//
// Labels as in the plan: [S] from a source, [lab] from the tyre lab of
// 30 December (a GT slick: shapes and ratios only), [E] estimate, [C] choice.
//
// Deterministic: multiply, add, compare and sqrtf only. Powers of a number
// near 1 are a two-term series, good to 1e-4 over the range of the setup.

#include "gen3.h"

// --- Friction level and load law --------------------------------------------
//
// The warm medium at 3,500 N and 150 km/h peaked at 1.26 times its load; the
// real cars corner 25 to 40 % harder at slow and medium speed
// (artifacts/apex/CORNERING.md). Perantoni and Limebeer's fitted Formula One
// tyre (Vehicle System Dynamics 52, 2014) has a peak side friction of 1.80 at
// 2,000 N and 1.45 at 6,000 N, falling in a straight line, with the peak at
// 9 and 8 degrees. That is 1.67 at 3,500 N [S, quoted from memory of the
// paper's table, to be opened again]. Level 1.33 gives 1.676 there, and the
// slope 0.183 per reference load gives 1.81 at 2,000 N and 1.46 at 6,000 N.
// The bristle stiffness rises with the level, so the peak stays at the same
// slip angle and slip and the curve keeps its shape on both sides of it.
//
// The level is the rubber's friction on a dry, firm surface, and counts only
// there (sLevel):
//  - On ground that gives way (grass, gravel, sand, dirt: MAT_LOOSE of
//    materials.inc) the shear of the soil sets the grip, not the rubber. Such
//    ground keeps the absolute grip of package 1, by its share of the tread.
//  - On a wet road the level fades in a straight line with the wetness, to 1
//    on a soaked one [C]: a soaked road holds this tyre as it held the tyre
//    of version 2 (0.98 of the load at the reference point), which is 0.59
//    of its dry grip; the tyre lab's slick kept 0.52 in its deepest water.
//    The water itself is package 8's.
#define T2_LEVEL 1.33f
// Pressure. The sport sets a minimum starting pressure for every circuit,
// and the teams run it: a larger patch grips more, and the minimum is there
// to protect the structure [S: Mark Hughes, The Race, 2021 and 2023]. So the
// minimum is the lowest step of the setup, and the setup only goes up from
// it. Barcelona 2026: 25.0 psi front and 24.0 rear, 1.72 and 1.65 bar [S: The
// Race, 13 June 2026]; that is the reference tyre here, at 70 deg C, the
// temperature the tyres leave the blankets with [C]. A circuit may name its
// own minimum (the TYR1 chunk; Las Vegas 2026 had 1.90 and 1.93 bar [S]).
// Stiffness, grip and heat are counted against the reference pressure, so a
// circuit with a higher minimum runs a harder tyre.
#define T2_P_FRONT 1.72f
#define T2_P_REAR 1.65f
#define T2_P_STEP 0.05f
#define T2_P_STEPS 8
#define T2_P_MIN_LO 1.40f // what a track file may name as its minimum (bar)
#define T2_P_MIN_HI 2.20f
#define T2_ATM 1.013f
#define T2_T_SET 70.0f
// Vertical stiffness: pressure carries 22 % of it [lab: +12 % from 145 to
// 230 kPa], and it rises 8 % by 340 km/h [E].
#define T2_K_PRESSURE 0.22f
#define T2_K_SPEED 0.08f
#define T2_K_SPEED_AT 94.44f
// Free radius +1.3 mm at 300 km/h, with speed squared [lab].
#define T2_GROWTH 0.0013f
#define T2_GROWTH_AT 83.33f
// Rolling radius: free radius less a third of the deflection [S: the
// standard relation for a radial tyre], counted from the deflection at the
// reference load so that the nominal tyre rolls on 0.33 m.
#define T2_RADIUS 0.33f
#define T2_K0 200000.0f
#define T2_FZ0 3500.0f
// Rolling loss 0.0135 of the load at 100 km/h, +10 % per 100 km/h [E].
#define T2_ROLLING 0.0135f
// Far too little air (a slow puncture, damage): from a quarter below the
// reference pressure the tyre moves on the rim, answers late and loses grip
// fast; without air it runs on the rim [E, no measurement]. By the share u of
// the way from there to no pressure at all: grip -55 %, bristle stiffness
// -60 %, vertical spring -50 %, rolling loss four times. Between the minimum
// and that point the trends of the lab go on: a little more grip, a softer
// spring, and more flexing heat, which is the price.
#define T2_FLAT_FROM 0.75f
#define T2_FLAT_GRIP 0.55f
#define T2_FLAT_STIFF 0.60f
#define T2_FLAT_SPRING 0.50f
#define T2_FLAT_ROLLING 3.0f
// A leak lets out this share of the air a second at most; the gauge
// pressure never falls below nothing.
#define T2_LEAK_MAX 0.5f
#define T2_AIR_MIN 0.30f
// Flexing heat per pressure: 10 % for 0.2 bar [E].
#define T2_FLEX_PRESSURE 0.75f

// --- Heat --------------------------------------------------------------------
//
// Capacities from West and Limebeer (tread 0.5 kg at 2.4 kJ/kg K over three
// zones; bulk and carcass together 9.5 and 11.5 kg at 1.6 kJ/kg K) [S]; the
// split between bulk and carcass and the gas with its rim are [E]. The flows
// are set so that a zone answers in 1.5 to 4 s, the bulk in tens of seconds
// and the carcass and the gas over minutes [C against those limits].
#define T2_C_ZONE 400.0f
#define T2_C_BULK 3500.0f
#define T2_C_CARCASS_FRONT 11500.0f
#define T2_C_CARCASS_REAR 14500.0f
#define T2_C_GAS 6000.0f
#ifndef T2_G_ZONE_BULK
#define T2_G_ZONE_BULK 80.0f	// W/K, each zone to the bulk
#define T2_G_ZONE_ZONE 15.0f	// between neighbours
#define T2_G_ROAD 14.0f			// a zone with a third of the load to the road
#define T2_G_AIR 6.0f			// a zone to the air, standing
#define T2_G_AIR_V 0.18f		// and per m/s
#define T2_G_SHED 5.6f			// W/K², hot tread shedding rubber above the blister limit less 27 K
#define T2_G_BULK_CARCASS 250.0f
#define T2_G_CARCASS_GAS 130.0f
#define T2_G_CARCASS_AIR 40.0f
#define T2_G_CARCASS_AIR_V 1.50f
#define T2_G_GAS_AIR 6.0f
#define T2_G_BRAKE 6.0f			// the hot brake soaks through hub and rim into the gas [E]
#define T2_SLIDE_SHARE 0.58f	// of the sliding power stays in the tread [S: 0.49 to 0.68 fitted]
#define T2_FLEX_BULK 0.20f		// of the flexing heat is made in the tread bulk, the rest in the carcass
#endif
#define T2_DT ( 1.0f / 400.0f )

// Load on the zones: a third each, moved by camber, side force and pressure.
#define T2_SHARE_CAMBER 2.0f	   // per rad of lean toward the outer shoulder [E]
#define T2_SHARE_SIDE 250000.0f   // N/m: the patch moves by the side force over this [E]
#define T2_WIDTH_FRONT 0.305f
#define T2_WIDTH_REAR 0.405f
#define T2_SHARE_PRESSURE 0.25f   // of the relative pressure onto the middle zone [E]
#define T2_SHARE_MIN 0.08f

typedef struct Compound
{
	float grip, lo, hi, life, graining, blister, flex, stiff;
} Compound;

#define COMPOUND( ident, grip, lo, hi, life, graining, blister, flex, stiff ) { grip, lo, hi, life, graining, blister, flex, stiff },
static const Compound kCompound[TYRE2_COMPOUNDS] = {
#include "compounds.inc"
};
#undef COMPOUND
// Without a TYR1 chunk: C4, C3 and C2 as soft, medium and hard.
static const uint8_t kTrio[SIM_COMPOUND_COUNT] = { 3u, 2u, 1u };

static float sClamp( float x, float lo, float hi )
{
	return x < lo ? lo : ( x > hi ? hi : x );
}

static const Compound* sCompound( const Vehicle* v )
{
	uint32_t which = v->t2_trio[v->compound < SIM_COMPOUND_COUNT ? v->compound : SIM_COMPOUND_MEDIUM];
	return &kCompound[which < TYRE2_COMPOUNDS ? which : 2u];
}

static int sFront( int wheel )
{
	return wheel < 2;
}

float tyre2_set_pressure( const Vehicle* v, int wheel )
{
	int axle = sFront( wheel ) ? 0 : 1;
	return v->t2_min[axle] + T2_P_STEP * (float)v->t2_set[axle];
}

// Gas law on absolute pressure: set at 70 deg C, read at the gas's own, with
// the share of the air that is still in the tyre.
static float sPressure( float set, float gas, float air )
{
	float p = ( set + T2_ATM ) * air * ( gas + 273.0f ) / ( T2_T_SET + 273.0f ) - T2_ATM;
	return p > 0.0f ? p : 0.0f;
}

int tyre2_circuit_ok( const uint8_t trio[3], uint32_t min_front_cbar, uint32_t min_rear_cbar )
{
	// Hard, medium, soft as 1..5, each softer than the one before.
	float lo = 100.0f * T2_P_MIN_LO - 0.5f, hi = 100.0f * T2_P_MIN_HI + 0.5f;
	return trio[0] >= 1u && trio[0] < trio[1] && trio[1] < trio[2] && trio[2] <= TYRE2_COMPOUNDS &&
		   (float)min_front_cbar > lo && (float)min_front_cbar < hi && (float)min_rear_cbar > lo && (float)min_rear_cbar < hi;
}

int tyre2_circuit( Vehicle* v, const uint8_t trio[3], uint32_t min_front_cbar, uint32_t min_rear_cbar )
{
	if ( !tyre2_circuit_ok( trio, min_front_cbar, min_rear_cbar ) )
	{
		return 0;
	}
	v->t2_trio[SIM_COMPOUND_HARD] = (uint8_t)( trio[0] - 1u );
	v->t2_trio[SIM_COMPOUND_MEDIUM] = (uint8_t)( trio[1] - 1u );
	v->t2_trio[SIM_COMPOUND_SOFT] = (uint8_t)( trio[2] - 1u );
	v->t2_min[0] = 0.01f * (float)min_front_cbar;
	v->t2_min[1] = 0.01f * (float)min_rear_cbar;
	tyre2_new_set( v );
	return 1;
}

void tyre2_circuit_default( Vehicle* v )
{
	for ( uint32_t i = 0; i < SIM_COMPOUND_COUNT; ++i )
	{
		v->t2_trio[i] = kTrio[i];
	}
	v->t2_min[0] = T2_P_FRONT;
	v->t2_min[1] = T2_P_REAR;
	tyre2_new_set( v );
}

uint32_t tyre2_compound( const Vehicle* v, uint32_t slot )
{
	return slot < SIM_COMPOUND_COUNT ? (uint32_t)v->t2_trio[slot] + 1u : 0u;
}

void tyre2_compound_life( const Vehicle* v, float* life, float* graining, float* turn, float* hot_turn, float* blister_from )
{
	const Compound* c = sCompound( v );
	*life = c->life;
	*graining = c->graining;
	*turn = 0.5f * ( c->lo + c->hi );
	// Wear by heat turns at one temperature for every compound, the middle
	// of the reference compound's window: how much longer a harder compound
	// lasts is its life column, which is the measured figure, and a second
	// step from its estimated window would count the same thing twice.
	*hot_turn = 0.5f * ( kCompound[2].lo + kCompound[2].hi );
	*blister_from = c->blister;
}

int tyre2_leak( Vehicle* v, int wheel, float rate )
{
	if ( ( v->features & SIM_FEATURE_TYRE2 ) == 0u || wheel < 0 || wheel >= SIM_WHEEL_COUNT || !( rate >= 0.0f ) )
	{
		return 0;
	}
	v->t2[wheel].leak = rate > T2_LEAK_MAX ? T2_LEAK_MAX : rate;
	return 1;
}

// Grip left by one zone: the version 2 curve on the compound's own window.
static float sWindow( const Compound* c, float t )
{
	if ( t < c->lo )
	{
		float d = c->lo - t;
		float g = 1.0f - 4.8e-5f * d * d;
		return g < 0.78f ? 0.78f : g;
	}
	if ( t > c->hi )
	{
		float d = t - c->hi;
		float g = 1.0f - 7.5e-5f * d * d;
		return g < 0.72f ? 0.72f : g;
	}
	return 1.0f;
}

// Friction and bristle stiffness with the level on `share` of the contact:
// the dry, firm part of it.
static void sLevel( Tyre2Patch* p, float share )
{
	p->level = 1.0f + ( T2_LEVEL - 1.0f ) * share;
	p->mu = p->level * p->mu1;
	p->cp = p->level * p->cp1;
}

int tyre2_setup( Vehicle* v, int front, int rear )
{
	int on = ( v->features & SIM_FEATURE_TYRE2 ) != 0u;
	if ( front < 0 || front > T2_P_STEPS || rear < 0 || rear > T2_P_STEPS ||
		 ( ( front != 0 || rear != 0 ) && !on ) )
	{
		return 0;
	}
	v->t2_set[0] = (int8_t)front;
	v->t2_set[1] = (int8_t)rear;
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->t2[i].pressure = sPressure( tyre2_set_pressure( v, i ), v->t2[i].gas, v->t2[i].air );
	}
	return 1;
}

void tyre2_new_set( Vehicle* v )
{
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		Tyre2State* s = &v->t2[i];
		s->zone[0] = s->zone[1] = s->zone[2] = T2_T_SET;
		s->bulk = s->carcass = s->gas = T2_T_SET;
		s->share[0] = s->share[1] = s->share[2] = 1.0f / 3.0f;
		s->air = 1.0f;
		s->leak = 0.0f;
		s->pressure = tyre2_set_pressure( v, i );
		v->t2p[i] = ( Tyre2Patch ){ .mu = T2_LEVEL, .p_term = 1.0f, .thermal = 1.0f, .cp = T2_LEVEL, .patch = 1.0f,
									.spring = 1.0f, .growth = 0.0f, .radius = T2_RADIUS, .rolling = T2_ROLLING, .flex = 1.0f,
									.level = T2_LEVEL, .mu1 = 1.0f, .cp1 = 1.0f, .dry = 1.0f };
	}
	tyre2_life_new_set( v );
}

void tyre2_reset( Vehicle* v )
{
	v->t2_set[0] = v->t2_set[1] = 0;
	tyre2_new_set( v );
}

void tyre2_rejoin( Vehicle* v, const Vehicle* before )
{
	v->t2_set[0] = before->t2_set[0];
	v->t2_set[1] = before->t2_set[1];
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->t2[i] = before->t2[i];
		v->t2p[i] = before->t2p[i];
	}
	tyre2_life_rejoin( v, before );
}

uint64_t tyre2_hash( uint64_t h, const Vehicle* v )
{
	if ( ( v->features & SIM_FEATURE_TYRE2 ) != 0u )
	{
		h = gen3_fnv( h, v->t2, sizeof( v->t2 ) );
		h = gen3_fnv( h, v->t2_set, sizeof( v->t2_set ) );
	}
	return tyre2_life_hash( h, v );
}

float tyre2_layer( const Vehicle* v, int wheel, uint32_t layer )
{
	const Tyre2State* s = &v->t2[wheel];
	return layer < 3u ? s->zone[layer] : layer == 3u ? s->bulk : layer == 4u ? s->carcass : layer == 5u ? s->gas : 0.0f;
}

void tyre2_patch( Vehicle* v, int wheel, float speed, float load )
{
	const Compound* c = sCompound( v );
	const Tyre2State* s = &v->t2[wheel];
	Tyre2Patch* p = &v->t2p[wheel];
	float nominal = sFront( wheel ) ? T2_P_FRONT : T2_P_REAR;
	float ratio = sClamp( s->pressure / nominal, 0.0f, 1.6f );
	// How far the tyre is on its way from a quarter below the reference to
	// no pressure at all.
	float flat = ratio < T2_FLAT_FROM ? ( T2_FLAT_FROM - ratio ) * ( 1.0f / T2_FLAT_FROM ) : 0.0f;
	const int life = tyre2_life_on( v );
	p->flat = flat;
	// Stiffness against the reference, from the pressure alone; a tyre that
	// has lost most of its air also loses the help of its walls.
	float d = T2_K_PRESSURE * ( ratio - 1.0f );
	float xp = ( 1.0f + d ) * ( 1.0f - T2_FLAT_SPRING * flat );
	float u = speed / T2_K_SPEED_AT;
	p->spring = xp * ( 1.0f + T2_K_SPEED * u * u );
	// Grip (k/k0)^-0.30 [E, the upper end of the lab's 0 to 0.94 % per
	// 0.2 bar], cornering stiffness (k/k0)^-0.8 [lab: -6 to -12 % from 145 to
	// 230 kPa], patch length (k/k0)^-0.5.
	// Lower pressure gives a little more grip at once, as in the lab and in
	// the sport [S: TYRE-DATA §3]; the rule of package 3 that took grip away
	// below 97 % of nominal was against the evidence and is gone. What a low
	// pressure costs is heat (p->flex below) and, far down, the tyre itself.
	p->p_term = 1.0f - 0.30f * d + 0.195f * d * d;
	p->mu1 = c->grip * p->p_term * ( 1.0f - T2_FLAT_GRIP * flat );
	p->cp1 = c->stiff * ( 1.0f - 0.80f * d + 0.72f * d * d ) * ( 1.0f - T2_FLAT_STIFF * flat );
	// Plain asphalt until the surface map says what lies under the tread
	// (tyre2_ground); the wetness is the session's.
	p->dry = 1.0f - sClamp( v->wetness, 0.0f, 1.0f );
	sLevel( p, p->dry );
	p->patch = 1.0f / sqrtf( xp );
	// Each zone on its own place in the window, weighed by the load it carries.
	// Graining and blistering hold a share of the grip back; a cold or cooked
	// zone that is also grained or blistered loses the larger of the two, not
	// both (the grip rule, §2). The tread that is left is a factor of its own.
	float thermal = 0.0f, worn = 0.0f;
	for ( int z = 0; z < 3; ++z )
	{
		float g = sWindow( c, 0.65f * s->zone[z] + 0.35f * s->bulk );
		if ( life )
		{
			float most = 1.0f - tyre2_life_held( v, wheel, z );
			g = g > most ? most : g;
			worn += s->share[z] * ( 1.0f - tyre2_life_tread( v, wheel, z ) );
		}
		thermal += s->share[z] * g;
	}
	p->thermal = thermal;
	if ( life )
	{
		float whole, drag;
		tyre2_life_carcass( v, wheel, &whole, &drag );
		p->mu1 *= ( 1.0f - worn ) * whole;
		sLevel( p, p->dry );
	}
	u = speed / T2_GROWTH_AT;
	p->growth = T2_GROWTH * u * u;
	float squash = sClamp( load, 0.0f, 20000.0f ) / ( T2_K0 * p->spring ) - T2_FZ0 / T2_K0;
	p->radius = T2_RADIUS + p->growth - ( 1.0f / 3.0f ) * squash;
	float kmh100 = ( speed < 0.0f ? -speed : speed ) * ( 3.6f / 100.0f );
	float soft = ratio < 0.5f ? 0.5f : ratio; // the two laws below are for a tyre that still stands on its air
	p->rolling = T2_ROLLING * sqrtf( 1.0f / soft ) * ( 0.9f + 0.1f * kmh100 ) * ( 1.0f + T2_FLAT_ROLLING * flat );
	p->flex = c->flex * ( 1.0f + T2_FLEX_PRESSURE * ( 1.0f / soft - 1.0f ) );
	if ( life )
	{
		float whole, drag;
		tyre2_life_carcass( v, wheel, &whole, &drag );
		p->rolling += drag;
	}
}

void tyre2_ground( Vehicle* v, int wheel, float surface_state, float firm )
{
	Tyre2Patch* p = &v->t2p[wheel];
	// The friction level counts on the firm part of the contact alone.
	sLevel( p, p->dry * sClamp( firm, 0.0f, 1.0f ) );
	// Rubber, contamination, pressure and temperature together never take
	// more than the floor of the grip rule (§2).
	float least = GRIP_STATE_FLOOR / ( surface_state * p->p_term );
	if ( p->thermal < least )
	{
		p->thermal = least < 1.0f ? least : 1.0f;
	}
}

void tyre2_tick( Vehicle* v, int wheel, int in_contact, float load, float slide_w, float flex_w, float speed,
				 float gamma, float water, float air_c, float road_c )
{
	if ( ( v->features & SIM_FEATURE_TYRE2 ) == 0u )
	{
		return;
	}
	const Compound* c = sCompound( v );
	Tyre2State* s = &v->t2[wheel];
	WheelRuntime* w = &v->wheels[wheel];
	int front = sFront( wheel );
	float side = ( wheel & 1 ) ? 1.0f : -1.0f; // + = a left wheel: its outer shoulder is on the left

	// Where the load sits across the tread. A wheel leaning out loads its
	// outer shoulder; side force rolls the patch onto the shoulder away from
	// the force; pressure above nominal lifts the shoulders.
	float nominal = front ? T2_P_FRONT : T2_P_REAR;
	float out = side * ( T2_SHARE_CAMBER * gamma - w->fy / ( T2_SHARE_SIDE * ( front ? T2_WIDTH_FRONT : T2_WIDTH_REAR ) ) );
	out = sClamp( out, -0.22f, 0.22f );
	float mid = sClamp( T2_SHARE_PRESSURE * ( s->pressure / nominal - 1.0f ), -0.10f, 0.10f );
	float share[3] = { 1.0f / 3.0f - out - 0.5f * mid, 1.0f / 3.0f + mid, 1.0f / 3.0f + out - 0.5f * mid };
	float sum = 0.0f;
	for ( int z = 0; z < 3; ++z )
	{
		share[z] = share[z] < T2_SHARE_MIN ? T2_SHARE_MIN : share[z];
		sum += share[z];
	}
	for ( int z = 0; z < 3; ++z )
	{
		s->share[z] = share[z] / sum;
	}

	float flex = flex_w * v->t2p[wheel].flex;
	float sp = speed < 0.0f ? -speed : speed;
	float g_air = T2_G_AIR + T2_G_AIR_V * sp;
	float shed_from = c->blister - 27.0f;
	float sp_c = sp < 55.0f ? sp : 55.0f;
	// Water on the road cools the tread as on version 2 (1/s there, times a
	// third of that tread's heat capacity here).
	float g_wet = in_contact && ( v->wetness > 0.0f || water > 0.0f )
					  ? 800.0f * ( v->wetness * ( 0.025f + 0.002f * sp_c ) + 0.045f * water * ( 0.5f + 0.03f * sp_c ) )
					  : 0.0f;
	float q_bulk = T2_FLEX_BULK * flex;
	float d_zone[3];
	for ( int z = 0; z < 3; ++z )
	{
		float tz = s->zone[z];
		float q = T2_SLIDE_SHARE * slide_w * s->share[z] - T2_G_ZONE_BULK * ( tz - s->bulk ) - g_air * ( tz - air_c );
		if ( in_contact )
		{
			float hot = tz > shed_from ? tz - shed_from : 0.0f;
			q -= T2_G_ROAD * 3.0f * s->share[z] * ( tz - road_c ) + T2_G_SHED * hot * hot + g_wet * ( tz - air_c );
		}
		q_bulk += T2_G_ZONE_BULK * ( tz - s->bulk );
		d_zone[z] = q;
	}
	float across01 = T2_G_ZONE_ZONE * ( s->zone[0] - s->zone[1] );
	float across12 = T2_G_ZONE_ZONE * ( s->zone[1] - s->zone[2] );
	d_zone[0] -= across01;
	d_zone[1] += across01 - across12;
	d_zone[2] += across12;

	float bulk_carcass = T2_G_BULK_CARCASS * ( s->bulk - s->carcass );
	float carcass_gas = T2_G_CARCASS_GAS * ( s->carcass - s->gas );
	float t_brake = w->t_brake >= 1.0f ? w->t_brake : air_c;
	float brake_gas = T2_G_BRAKE * ( t_brake > s->gas ? t_brake - s->gas : 0.0f );
	float q_carcass = bulk_carcass + ( 1.0f - T2_FLEX_BULK ) * flex - carcass_gas -
					  ( front ? 1.0f : T2_WIDTH_REAR / T2_WIDTH_FRONT ) * ( T2_G_CARCASS_AIR + T2_G_CARCASS_AIR_V * sp ) *
						  ( s->carcass - air_c ); // the wider rear tyre has more wall in the wind
	float q_gas = carcass_gas + brake_gas - T2_G_GAS_AIR * ( 1.0f + 0.02f * sp ) * ( s->gas - air_c );

	if ( tyre2_life_on( v ) )
	{
		// A thin tread holds less heat.
		for ( int z = 0; z < 3; ++z )
		{
			s->zone[z] += d_zone[z] * ( T2_DT / ( T2_C_ZONE * tyre2_life_thin( v, wheel, z ) ) );
		}
	}
	else
	{
		for ( int z = 0; z < 3; ++z )
		{
			s->zone[z] += d_zone[z] * ( T2_DT / T2_C_ZONE );
		}
	}
	s->bulk += ( q_bulk - bulk_carcass ) * ( T2_DT / T2_C_BULK );
	s->carcass += q_carcass * ( T2_DT / ( front ? T2_C_CARCASS_FRONT : T2_C_CARCASS_REAR ) );
	s->gas += q_gas * ( T2_DT / T2_C_GAS );
	if ( s->leak > 0.0f )
	{
		s->air -= s->leak * T2_DT;
		s->air = s->air < T2_AIR_MIN ? T2_AIR_MIN : s->air;
	}
	s->pressure = sPressure( tyre2_set_pressure( v, wheel ), s->gas, s->air );

	// The older outputs and the fast code keep reading two temperatures: the
	// tread as the load sees it, and the carcass.
	w->t_surf = s->share[0] * s->zone[0] + s->share[1] * s->zone[1] + s->share[2] * s->zone[2];
	w->t_core = s->carcass;
	(void)load;
}
