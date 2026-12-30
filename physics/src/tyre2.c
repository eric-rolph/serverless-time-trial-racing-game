// tyre2.c — pressure, tread zones and layers (docs/DRIVING-NEXT.md §8).
//
// Package 0: the calls exist and do nothing. Package 3 adds the states to
// Vehicle and fills these in; whatever it stores must also be copied on a
// rejoin and folded into the hash here.

#include "gen3.h"

void tyre2_reset( Vehicle* v )
{
	(void)v;
}

void tyre2_rejoin( Vehicle* v, const Vehicle* before )
{
	(void)v;
	(void)before;
}

uint64_t tyre2_hash( uint64_t h, const Vehicle* v )
{
	(void)v;
	return h;
}

void tyre2_tick( Vehicle* v, int wheel, int in_contact, float load, float slide_w, float flex_w, float speed )
{
	(void)v;
	(void)wheel;
	(void)in_contact;
	(void)load;
	(void)slide_w;
	(void)flex_w;
	(void)speed;
}
