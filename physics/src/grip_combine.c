// grip_combine.c — one rule for combining grip losses (docs/DRIVING-NEXT.md §2).
//
//   grip = material x rubber gain x (1 - contamination) x load law x pressure term
//          x camber term x (1 - thermal loss) x tread-left factor x (1 - water loss)
//
// Each cause is counted once. Marbles under a dirty tyre cost the larger of
// the two, not their product. A cold tyre that slides is cut by the
// temperature curve, and its graining shows only when the curve no longer
// hides it.
//
// Wet and dry are the two ends of one scale, not a switch: `wetness` is the
// share of the contact that is wet, and every term that differs between a dry
// and a wet cell is blended by it, so a little more water changes the grip a
// little. At the wet end the contamination term is gone (the material's wet
// factor carries the dirt) and the rubber on the road costs grip instead of
// giving it: the more rubber, the less grip, steadily from a green road to a
// fully rubbered one (tyre lab row B13, 30 December: -3.1 to -4.0 % from green
// to full at water 0.2).
//
// Pure arithmetic: multiply, compare. No state.

#include "gen3.h"

static float sClamp( float x, float lo, float hi )
{
	return x < lo ? lo : ( x > hi ? hi : x );
}

static float sMax( float a, float b )
{
	return a > b ? a : b;
}

GripTerms grip_terms_none( void )
{
	GripTerms g = { 0 };
	g.material = 1.0f;
	g.wet_factor = 1.0f;
	g.rubber = 1.0f;
	g.pressure = 1.0f;
	g.camber = 1.0f;
	g.load = 1.0f;
	g.tread = 1.0f;
	return g;
}

float grip_state( const GripTerms* g )
{
	float wetness = sClamp( g->wetness, 0.0f, 1.0f );
	float rubber = sClamp( g->rubber, GRIP_RUBBER_MIN, GRIP_RUBBER_MAX );
	// Laid rubber is slippery under water: the term runs the other way there,
	// 1 at the session's reference level as in the dry.
	float rubber_wet = 1.0f - GRIP_RUBBER_WET * ( rubber - 1.0f );
	rubber += wetness * ( rubber_wet - rubber );
	float contamination = sMax( sMax( g->loose_road, g->fine_road ), sMax( g->loose_tyre, g->fine_tyre ) );
	contamination = sClamp( contamination, 0.0f, GRIP_CONTAMINATION_MAX ) * ( 1.0f - wetness );
	float thermal = sClamp( sMax( g->thermal_now, g->thermal_held ), 0.0f, GRIP_THERMAL_MAX );
	float state = rubber * ( 1.0f - contamination ) * g->pressure * ( 1.0f - thermal );
	return state < GRIP_STATE_FLOOR ? GRIP_STATE_FLOOR : state;
}

float grip_combine( const GripTerms* g )
{
	float wetness = sClamp( g->wetness, 0.0f, 1.0f );
	float surface = g->material * ( 1.0f + wetness * ( g->wet_factor - 1.0f ) );
	float water = sClamp( g->water, 0.0f, 1.0f );
	return surface * grip_state( g ) * g->load * g->camber * g->tread * ( 1.0f - water );
}

float gen3_grip( const Vehicle* v, const Road* r, int wheel, const RoadQuery* q, const SurfaceContact* s,
				 float legacy, float tyre )
{
	(void)q;
	(void)r;
	// Package 1: the material, the driven line and the water film were put
	// through the rule once this tick (surface_contact). Paint, kerb, grass
	// and the verge of the version 2 code are materials now, so nothing of
	// `legacy` is counted beside them.
	float grip = ( v->features & SIM_FEATURE_SURFACE ) != 0u ? tyre * s->mu : legacy;
	// Package 3: the tyre's own level, compound and pressure term. Its
	// temperatures go to the brush model as the thermal factor.
	return ( v->features & SIM_FEATURE_TYRE2 ) != 0u ? grip * v->t2p[wheel].mu : grip;
}

float gen3_spring( const Vehicle* v, int wheel, const SurfaceContact* s, float legacy )
{
	float spring = ( v->features & SIM_FEATURE_SURFACE ) != 0u ? s->softness : legacy;
	return ( v->features & SIM_FEATURE_TYRE2 ) != 0u ? spring * v->t2p[wheel].spring : spring;
}
