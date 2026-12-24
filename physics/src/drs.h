// drs.h — where the rear wing may open.
//
// The zones come from the centre line alone, once per track load, by the rule
// the race client has always drawn them with (computeCircuitDrsZones in
// ai-race.js): the one or two longest clean straights of 180 m or more. No
// track file stores them, so every older track has them too.

#ifndef SIM_DRS_H
#define SIM_DRS_H

#include "road.h"
#include "sim/sim.h"

typedef struct DrsMap
{
	SimDrsZone zones[SIM_MAX_DRS_ZONES];
	uint32_t count;
	float* station; // owned: distance along the centre line at each sample (m)
	float length;
} DrsMap;

// 0 on success, -1 when memory runs out.
int drs_load( DrsMap* m, const RoadSample* samples, uint32_t count );
void drs_free( DrsMap* m );

// Is this distance along the lap inside a zone?
int drs_inside( const DrsMap* m, float s );

#endif // SIM_DRS_H
