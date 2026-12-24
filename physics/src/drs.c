// drs.c — see drs.h. Plain float math in a fixed order.

#include "drs.h"

#include <math.h> // sqrtf only
#include <stdlib.h>
#include <string.h>

typedef struct Run
{
	uint32_t from;
	float start;  // m
	float length; // m
} Run;

#define SIM_MAX_RUNS 256

static float sWrap( float s, float total )
{
	while ( s >= total )
	{
		s -= total;
	}
	while ( s < 0.0f )
	{
		s += total;
	}
	return s;
}

// Every stretch whose curvature stays under `limit`; one that crosses the
// finish line counts as one.
static int sCollect( const float* kappa, const float* station, const float* seg, uint32_t n, float limit, Run* out )
{
	int runs = 0;
	uint32_t i = 0;
	int last_open = 0;
	while ( i < n )
	{
		if ( b3AbsFloat( kappa[i] ) >= limit )
		{
			++i;
			continue;
		}
		Run r = { i, station[i], 0.0f };
		while ( i < n && b3AbsFloat( kappa[i] ) < limit )
		{
			r.length += seg[i];
			++i;
		}
		last_open = i == n;
		if ( runs < SIM_MAX_RUNS )
		{
			out[runs++] = r;
		}
	}
	if ( runs >= 2 && last_open && out[0].from == 0u )
	{
		const Run* tail = &out[runs - 1];
		out[0].from = tail->from;
		out[0].start = tail->start;
		out[0].length += tail->length;
		--runs;
	}
	return runs;
}

// Index of the longest run of at least `least` metres that is not taken and
// keeps its middle `apart` metres from `other` (the earlier start wins a tie).
static int sLongest( const Run* run, int count, float least, const Run* other, float apart, float total )
{
	int best = -1;
	for ( int i = 0; i < count; ++i )
	{
		if ( &run[i] == other || run[i].length < least )
		{
			continue;
		}
		if ( other != NULL )
		{
			float a = sWrap( run[i].start + 0.5f * run[i].length, total );
			float b = sWrap( other->start + 0.5f * other->length, total );
			float d = b3AbsFloat( a - b );
			if ( b3MinFloat( d, total - d ) < apart )
			{
				continue;
			}
		}
		if ( best < 0 || run[i].length > run[best].length ||
			 ( run[i].length == run[best].length && run[i].start < run[best].start ) )
		{
			best = i;
		}
	}
	return best;
}

static void sAddZone( DrsMap* m, const Run* r )
{
	float total = m->length;
	float raw = b3MinFloat( r->length, 0.85f * total );
	float entry = b3MinFloat( 20.0f, 0.10f * raw );
	float exit = b3MinFloat( 25.0f, 0.12f * raw );
	SimDrsZone* z = &m->zones[m->count++];
	z->length = b3MaxFloat( 25.0f, raw - entry - exit );
	z->start_s = sWrap( r->start + entry, total );
	z->end_s = sWrap( r->start + entry + z->length, total );
	z->detect_s = sWrap( z->start_s - b3ClampFloat( 0.04f * total, 55.0f, 140.0f ), total );
}

int drs_load( DrsMap* m, const RoadSample* s, uint32_t n )
{
	memset( m, 0, sizeof( *m ) );
	m->station = (float*)malloc( sizeof( float ) * n );
	float* seg = (float*)malloc( sizeof( float ) * 3 * (size_t)n );
	Run* run = (Run*)malloc( sizeof( Run ) * SIM_MAX_RUNS );
	if ( m->station == NULL || seg == NULL || run == NULL )
	{
		free( seg );
		free( run );
		drs_free( m );
		return -1;
	}
	float* raw = seg + n;
	float* kappa = raw + n;
	for ( uint32_t i = 0; i < n; ++i )
	{
		const RoadSample* a = &s[i];
		const RoadSample* b = &s[i + 1u == n ? 0u : i + 1u];
		float d = b3Distance( a->pos, b->pos );
		seg[i] = d > 1.0e-4f ? d : ROAD_SPACING;
		m->station[i] = m->length;
		m->length += seg[i];
		raw[i] = ( a->tangent.x * b->tangent.z - a->tangent.z * b->tangent.x ) / b3MaxFloat( 0.001f, d );
	}
	for ( uint32_t i = 0; i < n; ++i )
	{
		float sum = 0.0f;
		for ( uint32_t k = 0; k < 7u; ++k )
		{
			sum += raw[( i + n + k - 3u ) % n];
		}
		kappa[i] = sum / 7.0f;
	}

	int count = sCollect( kappa, m->station, seg, n, 0.0045f, run );
	int first = sLongest( run, count, 180.0f, NULL, 0.0f, m->length );
	if ( first >= 0 )
	{
		int second = sLongest( run, count, 180.0f, &run[first], b3MaxFloat( 90.0f, 0.08f * m->length ), m->length );
		int early = second >= 0 && run[second].start < run[first].start;
		sAddZone( m, &run[early ? second : first] );
		if ( second >= 0 )
		{
			sAddZone( m, &run[early ? first : second] );
		}
		// The trimmed entry can carry a start past the line.
		if ( m->count == 2u && m->zones[1].start_s < m->zones[0].start_s )
		{
			SimDrsZone z = m->zones[0];
			m->zones[0] = m->zones[1];
			m->zones[1] = z;
		}
	}
	else
	{
		// A small circuit: its longest straight, or its straightest place.
		int one = sLongest( run, count, 35.0f, NULL, 0.0f, m->length );
		if ( one < 0 )
		{
			count = sCollect( kappa, m->station, seg, n, 0.010f, run );
			one = sLongest( run, count, 25.0f, NULL, 0.0f, m->length );
		}
		if ( one >= 0 )
		{
			sAddZone( m, &run[one] );
		}
		else
		{
			uint32_t at = 0;
			for ( uint32_t i = 1; i < n; ++i )
			{
				at = b3AbsFloat( kappa[i] ) < b3AbsFloat( kappa[at] ) ? i : at;
			}
			Run r = { at, m->station[at], b3ClampFloat( 0.15f * m->length, 40.0f, 200.0f ) };
			sAddZone( m, &r );
		}
	}
	free( seg );
	free( run );
	return 0;
}

void drs_free( DrsMap* m )
{
	free( m->station );
	memset( m, 0, sizeof( *m ) );
}

int drs_inside( const DrsMap* m, float s )
{
	for ( uint32_t i = 0; i < m->count; ++i )
	{
		const SimDrsZone* z = &m->zones[i];
		int in = z->start_s <= z->end_s ? ( s >= z->start_s && s <= z->end_s ) : ( s >= z->start_s || s <= z->end_s );
		if ( in )
		{
			return 1;
		}
	}
	return 0;
}
