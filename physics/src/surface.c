// surface.c — the surface map of a version 3 track (docs/DRIVING-NEXT.md §5).
//
// Package 0: the place where the map will be read. The chunk has a header
// and nothing behind it yet, and every contact is bedded-in asphalt.

#include "gen3.h"

int32_t surface_load( Road* r, const unsigned char* body, uint32_t len )
{
	(void)body;
	r->surface = NULL;
	// Format 1 is the header alone. Bytes behind it belong to a format this
	// kernel does not know.
	return len == 0u ? 0 : SIM_ERR_BAD_CHUNK;
}

void surface_free( Road* r )
{
	r->surface = NULL;
}

void surface_contact( const Road* r, const RoadQuery* q, int wheel, SurfaceContact* out )
{
	(void)r;
	(void)q;
	(void)wheel;
	out->material = 0u;
	out->grip = 1.0f;
	out->wet_factor = 1.0f;
	out->rolling = 0.0135f;
	out->digging = 0.0f;
	out->softness = 1.0f;
}

float surface_drag( const SurfaceContact* s, int wheel, float load, float speed, float slip_ratio )
{
	(void)s;
	(void)wheel;
	(void)load;
	(void)speed;
	(void)slip_ratio;
	return 0.0f;
}
