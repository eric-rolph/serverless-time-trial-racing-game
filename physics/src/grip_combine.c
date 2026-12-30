// grip_combine.c — one rule for combining grip losses (docs/DRIVING-NEXT.md §2).
//
//   grip = material x rubber gain x (1 - contamination) x load law x pressure term
//          x camber term x (1 - thermal loss) x tread-left factor x (1 - water loss)
//
// Each cause is counted once. Marbles under a dirty tyre cost the larger of
// the two, not their product. A cold tyre that slides is cut by the
// temperature curve, and its graining shows only when the curve no longer
// hides it. On a wet cell the contamination term is dropped: the material's
// wet factor carries the dirt, and the rubber on the road costs grip there
// instead of giving it.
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
	float rubber = sClamp( g->rubber, GRIP_RUBBER_MIN, GRIP_RUBBER_MAX );
	float contamination = 0.0f;
	if ( g->wet )
	{
		// Laid rubber is slippery under water: its gain turns into a loss of
		// the same size (tyre lab, 30 December: -1 to -4 %).
		rubber = rubber > 1.0f ? 2.0f - rubber : rubber;
	}
	else
	{
		contamination = sMax( sMax( g->loose_road, g->fine_road ), sMax( g->loose_tyre, g->fine_tyre ) );
		contamination = sClamp( contamination, 0.0f, GRIP_CONTAMINATION_MAX );
	}
	float thermal = sClamp( sMax( g->thermal_now, g->thermal_held ), 0.0f, GRIP_THERMAL_MAX );
	float state = rubber * ( 1.0f - contamination ) * g->pressure * ( 1.0f - thermal );
	return state < GRIP_STATE_FLOOR ? GRIP_STATE_FLOOR : state;
}

float grip_combine( const GripTerms* g )
{
	float surface = g->material * ( g->wet ? g->wet_factor : 1.0f );
	float water = sClamp( g->water, 0.0f, 1.0f );
	return surface * grip_state( g ) * g->load * g->camber * g->tread * ( 1.0f - water );
}

float gen3_grip( const Vehicle* v, const Road* r, int wheel, const RoadQuery* q, const SurfaceContact* s,
				 float legacy )
{
	(void)v;
	(void)r;
	(void)wheel;
	(void)q;
	(void)s;
	return legacy;
}

float gen3_spring( const Vehicle* v, int wheel, const SurfaceContact* s, float legacy )
{
	(void)v;
	(void)wheel;
	(void)s;
	return legacy;
}
