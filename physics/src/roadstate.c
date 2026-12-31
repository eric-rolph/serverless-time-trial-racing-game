// roadstate.c — the road that changes: rubber, loose, fine, water
// (docs/DRIVING-NEXT.md §9).
//
// Package 0: the calls exist and do nothing. Package 6 allocates the grid in
// roadstate_load (the only place that may allocate), rebuilds it from the
// file in roadstate_reset and folds it into the hash.

#include "gen3.h"

int32_t roadstate_load( Road* r )
{
	r->state = NULL;
	return 0;
}

void roadstate_free( Road* r )
{
	r->state = NULL;
}

void roadstate_reset( Road* r )
{
	(void)r;
}

void roadstate_step( Road* r, uint32_t tick )
{
	(void)r;
	(void)tick;
}

void roadstate_pass( const Road* r, const RoadQuery* q, Vehicle* v, int wheel, float load, float slide_w )
{
	(void)r;
	(void)q;
	(void)v;
	(void)wheel;
	(void)load;
	(void)slide_w;
}

uint64_t roadstate_hash( uint64_t h, const Road* r )
{
	(void)r;
	return h;
}
