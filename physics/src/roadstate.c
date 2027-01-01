// roadstate.c — the road that changes: rubber, loose, fine (package 6), and
// what a tyre carries of it (docs/DRIVING-NEXT.md §9). Water is package 8.
//
// A grid lies over the road: one row per centreline sample, 40 columns from
// 3 m beyond the left edge to 3 m beyond the right, three values 0..1 each:
//   rubber  laid by tyres. 0.5 is the grip the materials table means, the
//           whole range is -4.5 to +4.5 % in the dry [lab, 30 December].
//   loose   marbles and stones, at most -3.5 % [lab].
//   fine    dust, sand, mud, at most -10 % [E].
// The same two sizes hold for what sticks to a tyre. The grip rule takes the
// largest of the four losses, never their product (grip_combine.c).
//
// A reset lays the road again from the file's session levels and the driven
// line of the circuit's shape, so every ranked lap meets the same road, and
// only what drives after that changes it: the car (roadstate_pass), the
// rivals the host reports (roadstate_rival) and a heavy contact
// (roadstate_debris). No random numbers, no clock. The grid and the four
// tyres are part of the state hash.

#include "gen3.h"

#include <stdlib.h>
#include <string.h>

#define RS_BEYOND 3.0f // the grid reaches this far beyond each edge (m)

// A circuit keeps some rubber in its pores over the winter [C]: a green road
// starts from that, everywhere the same. The session's level comes on top,
// whole on the driven line and about a third of it beside. At the level of a
// new circuit (0.58) that is +1.5 % on the line, -1.2 % beside it and 2.0 %
// less where marbles lie: the groove and marbles of versions 1 and 2 within
// 0.3 points. Green to fully rubbered is 7.2 % of grip on the line.
#define RS_OLD 0.2f
#define RS_LINE_SHARE 0.65f
#define RS_DUST_ON_LINE 0.15f // of the session's dust: traffic keeps the line clean

// Tyres laying rubber: share of the way to a fully rubbered cell per joule of
// sliding work in it. The guide's laps put 30 J/m into the road with the two
// tyres of a side on a straight and 250 to 600 at 2 to 3.5 g, so 200 cars
// through a corner (ten cars, twenty laps) bring its line about 1 % of grip
// [C], and the one car of a ranked lap under 0.1 %.
#define RS_LAY 8.0e-6f
#define RS_WARM_FROM 55.0f // a cold tyre lays none, a warm one all (deg C, tread)
#define RS_WARM_FULL 80.0f
#define RS_SHED 3.0e-6f // marbles from the same work, thrown two columns outward

// A tyre that passes takes this share of what lies in its track out of it:
// loose goes one column outward, dust flies off.
#define RS_SWEEP_LOOSE 0.10f
#define RS_SWEEP_FINE 0.08f

// What a tyre picks up and how it cleans itself. Metres are of rolling.
#define RS_PICK_ROAD 40.0f  // toward what lies on the road
#define RS_PICK_SOIL 8.0f   // toward what the ground beside it leaves on it
#define RS_CLEAN 140.0f	    // e-length of the cleaning, and the last of it goes
#define RS_CLEAN_REST 0.03f // evenly: clean 495 m after fully dirty, 400 m after gravel
#define RS_TRAIL 0.5f	    // a dirty tyre marks its track up to half its own dirt

#define RS_SETTLE 600.0f // dust comes back to the session's level in this time (s)

struct RoadState
{
	uint32_t rows;
	float level, dust;
	uint32_t sweep;
	unsigned char* used; // rows something has driven over since the reset
	// The hashed part: four tyres, then the grid.
	float tyre[SIM_WHEEL_COUNT][2]; // loose, fine
	RoadCell cells[];
};

static float sClamp01( float x )
{
	return x < 0.0f ? 0.0f : ( x > 1.0f ? 1.0f : x );
}

static float sRamp( float lo, float hi, float x )
{
	float a = sClamp01( ( x - lo ) / ( hi - lo ) );
	return a * a * ( 3.0f - 2.0f * a );
}

static float sAbs( float x )
{
	return x < 0.0f ? -x : x;
}

// Column of a place across the road, as a number with its fraction: 0 is the
// middle of the column furthest to the right.
static float sColumn( float half, float lateral )
{
	float c = ( lateral + half + RS_BEYOND ) * ( (float)ROADSTATE_COLUMNS / ( 2.0f * ( half + RS_BEYOND ) ) ) - 0.5f;
	return c < 0.0f ? 0.0f : ( c > (float)( ROADSTATE_COLUMNS - 1 ) ? (float)( ROADSTATE_COLUMNS - 1 ) : c );
}

static float sLateral( float half, uint32_t column )
{
	return ( (float)column + 0.5f ) * ( 2.0f * ( half + RS_BEYOND ) / (float)ROADSTATE_COLUMNS ) - half - RS_BEYOND;
}

static float sSessionFine( const struct RoadState* s, float off )
{
	return s->dust * ( RS_DUST_ON_LINE + ( 1.0f - RS_DUST_ON_LINE ) * sRamp( 1.1f, 3.4f, off ) );
}

int32_t roadstate_load( Road* r )
{
	r->state = NULL;
	if ( ( r->features & SIM_FEATURE_ROADSTATE ) == 0u )
	{
		return 0;
	}
	size_t cells = (size_t)r->count * ROADSTATE_COLUMNS;
	struct RoadState* s = (struct RoadState*)calloc( 1, sizeof( struct RoadState ) + cells * sizeof( RoadCell ) );
	if ( s == NULL )
	{
		return SIM_ERR_ALLOC;
	}
	s->used = (unsigned char*)calloc( r->count, 1 );
	if ( s->used == NULL )
	{
		free( s );
		return SIM_ERR_ALLOC;
	}
	s->rows = r->count;
	s->level = surface_session( r, 2u );
	s->dust = surface_session( r, 3u );
	r->state = s;
	roadstate_reset( r );
	return 0;
}

void roadstate_free( Road* r )
{
	if ( r->state != NULL )
	{
		free( r->state->used );
		free( r->state );
	}
	r->state = NULL;
}

void roadstate_reset( Road* r )
{
	struct RoadState* s = r->state;
	if ( s == NULL )
	{
		return;
	}
	memset( s->used, 0, s->rows );
	memset( s->tyre, 0, sizeof( s->tyre ) );
	s->sweep = 0u;
	for ( uint32_t i = 0; i < s->rows; ++i )
	{
		float half = 0.5f * r->samples[i].width;
		RoadCell* row = s->cells + (size_t)i * ROADSTATE_COLUMNS;
		for ( uint32_t k = 0; k < ROADSTATE_COLUMNS; ++k )
		{
			float l = sLateral( half, k );
			float off = sAbs( l - r->line[i] );
			float line = 1.0f - sRamp( 1.1f, 2.0f, off );
			row[k].rubber = RS_OLD + ( 1.0f - RS_OLD ) * s->level * ( 1.0f - RS_LINE_SHARE + RS_LINE_SHARE * line );
			row[k].loose = s->level * sRamp( 2.4f, 3.4f, off ) * ( 1.0f - sRamp( -0.15f, 0.05f, sAbs( l ) - half ) );
			row[k].fine = sSessionFine( s, off );
		}
	}
}

// What lies under a place on the road, between four cells. `i`, `next`: the
// samples before and after it, `u` the way between them.
void roadstate_under( const Road* r, const RoadQuery* q, uint32_t i, uint32_t next, float u, RoadCell* out )
{
	const struct RoadState* s = r->state;
	float c = sColumn( q->half_width, q->lateral );
	uint32_t k = (uint32_t)c;
	uint32_t k1 = k + 1u < ROADSTATE_COLUMNS ? k + 1u : k;
	float t = c - (float)k;
	u = sClamp01( u );
	const RoadCell* a = s->cells + (size_t)i * ROADSTATE_COLUMNS;
	const RoadCell* b = s->cells + (size_t)next * ROADSTATE_COLUMNS;
	float w00 = ( 1.0f - u ) * ( 1.0f - t ), w01 = ( 1.0f - u ) * t, w10 = u * ( 1.0f - t ), w11 = u * t;
	out->rubber = w00 * a[k].rubber + w01 * a[k1].rubber + w10 * b[k].rubber + w11 * b[k1].rubber;
	out->loose = w00 * a[k].loose + w01 * a[k1].loose + w10 * b[k].loose + w11 * b[k1].loose;
	out->fine = w00 * a[k].fine + w01 * a[k1].fine + w10 * b[k].fine + w11 * b[k1].fine;
}

float roadstate_tyre( const Road* r, int wheel, int fine )
{
	return r->state != NULL ? r->state->tyre[wheel][fine ? 1 : 0] : 0.0f;
}

void roadstate_clean_tyres( Road* r )
{
	if ( r->state != NULL )
	{
		memset( r->state->tyre, 0, sizeof( r->state->tyre ) );
	}
}

// One tyre over a part of a cell. `pass`: how much of the cell it rolled over,
// 0..1; `work`: what it slid into the ground there (J); `warm` 0..1; `out`:
// +1 or -1, the way things fly; `mark_loose` and `mark_fine`: what a dirty
// tyre leaves behind at most.
static void sTread( RoadCell* row, uint32_t k, float pass, float work, float warm, int out, float mark_loose, float mark_fine )
{
	RoadCell* c = row + k;
	c->rubber += ( 1.0f - c->rubber ) * sClamp01( RS_LAY * work * warm );

	float moved = c->loose * RS_SWEEP_LOOSE * pass;
	c->loose -= moved;
	c->fine -= c->fine * RS_SWEEP_FINE * pass;
	int32_t next = (int32_t)k + out;
	if ( next >= 0 && next < (int32_t)ROADSTATE_COLUMNS )
	{
		row[next].loose = sClamp01( row[next].loose + moved );
	}
	int32_t thrown = (int32_t)k + 2 * out;
	if ( thrown >= 0 && thrown < (int32_t)ROADSTATE_COLUMNS )
	{
		row[thrown].loose += ( 1.0f - row[thrown].loose ) * sClamp01( RS_SHED * work );
	}

	if ( c->loose < mark_loose )
	{
		c->loose += ( mark_loose - c->loose ) * pass;
	}
	if ( c->fine < mark_fine )
	{
		c->fine += ( mark_fine - c->fine ) * pass;
	}
}

// Which way marbles fly from a tyre: away from the driven line, and on the
// line itself to the outside of the bend.
static int sOutward( const Road* r, uint32_t i, float lateral )
{
	float off = lateral - r->line[i];
	if ( off > 0.9f || off < -0.9f )
	{
		return off > 0.0f ? 1 : -1;
	}
	return r->kappa[i] < 0.0f ? -1 : 1; // kappa > 0 bends to the right, lateral + is left
}

// What the ground beside the road leaves on a tyre.
static void sSoil( uint32_t material, float* loose, float* fine )
{
	*loose = material == SURFACE_MAT_GRAVEL ? 1.0f : ( material == SURFACE_MAT_SAND ? 0.5f : 0.0f );
	*fine = material == SURFACE_MAT_SAND	 ? 0.8f
			: material == SURFACE_MAT_DIRT	 ? 0.7f
			: material == SURFACE_MAT_GRAVEL ? 0.6f
											 : 0.5f;
}

static float sCarry( float have, float want, float metres, float pick )
{
	if ( want > have )
	{
		float a = metres / pick;
		return have + ( want - have ) * ( a > 1.0f ? 1.0f : a );
	}
	have -= ( have + RS_CLEAN_REST ) * metres * ( 1.0f / RS_CLEAN );
	return have < want ? want : have;
}

void roadstate_pass( const Road* r, const RoadQuery* q, const SurfaceContact* ground, int wheel, float speed, float slide_w,
					 float tread_c )
{
	struct RoadState* s = r->state;
	if ( s == NULL )
	{
		return;
	}
	float metres = speed * SIM_DT;
	float* tyre = s->tyre[wheel];
	float soil = 1.0f - ground->firm;
	if ( soil > 0.05f )
	{
		float loose, fine;
		sSoil( ground->material, &loose, &fine );
		float a = soil * metres;
		tyre[0] = tyre[0] < loose ? sCarry( tyre[0], loose, a, RS_PICK_SOIL ) : tyre[0];
		tyre[1] = tyre[1] < fine ? sCarry( tyre[1], fine, a, RS_PICK_SOIL ) : tyre[1];
		return;
	}
	tyre[0] = sCarry( tyre[0], ground->cell.loose, metres, RS_PICK_ROAD );
	tyre[1] = sCarry( tyre[1], ground->cell.fine, metres, RS_PICK_ROAD );

	if ( q->kind != ROAD_KIND_ASPHALT || sAbs( q->lateral ) > q->half_width + RS_BEYOND || metres <= 0.0f )
	{
		return;
	}
	// The tread is half a column wide, so it works on two columns by its
	// place between them, in the row it is in now.
	uint32_t i = ground->sample;
	float c = sColumn( q->half_width, q->lateral );
	uint32_t k = (uint32_t)c;
	float t = c - (float)k;
	float pass = metres * ( 1.0f / ROAD_SPACING );
	pass = pass > 1.0f ? 1.0f : pass;
	float work = slide_w * SIM_DT * ground->line;
	float warm = sClamp01( ( tread_c - RS_WARM_FROM ) * ( 1.0f / ( RS_WARM_FULL - RS_WARM_FROM ) ) );
	RoadCell* row = s->cells + (size_t)i * ROADSTATE_COLUMNS;
	int out = sOutward( r, i, q->lateral );
	float mark_loose = RS_TRAIL * tyre[0], mark_fine = RS_TRAIL * tyre[1];
	sTread( row, k, pass * ( 1.0f - t ), work * ( 1.0f - t ), warm, out, mark_loose, mark_fine );
	if ( t > 0.0f )
	{
		sTread( row, k + 1u, pass * t, work * t, warm, out, mark_loose, mark_fine );
	}
	s->used[i] = 1u;
}

// The slow sweep, one row per tick: dust settles again where something drove.
void roadstate_step( Road* r, uint32_t tick )
{
	(void)tick;
	struct RoadState* s = r->state;
	if ( s == NULL )
	{
		return;
	}
	uint32_t i = s->sweep;
	s->sweep = i + 1u < s->rows ? i + 1u : 0u;
	if ( s->used[i] == 0u )
	{
		return;
	}
	float back = sClamp01( (float)s->rows * ( SIM_DT / RS_SETTLE ) );
	float half = 0.5f * r->samples[i].width;
	RoadCell* row = s->cells + (size_t)i * ROADSTATE_COLUMNS;
	for ( uint32_t k = 0; k < ROADSTATE_COLUMNS; ++k )
	{
		row[k].fine += ( sSessionFine( s, sAbs( sLateral( half, k ) - r->line[i] ) ) - row[k].fine ) * back;
	}
}

int32_t roadstate_rival( Road* r, uint32_t row, uint32_t rows, float from, float to, float work )
{
	struct RoadState* s = r->state;
	if ( s == NULL || row >= s->rows || rows == 0u || rows > 64u || rows > s->rows )
	{
		return 0;
	}
	float share = 1.0f / (float)rows;
	for ( uint32_t n = 0; n < rows; ++n )
	{
		uint32_t i = row + n < s->rows ? row + n : row + n - s->rows;
		float half = 0.5f * r->samples[i].width;
		float middle = from + ( to - from ) * ( (float)n + 0.5f ) * share;
		RoadCell* cells = s->cells + (size_t)i * ROADSTATE_COLUMNS;
		for ( int side = -1; side <= 1; side += 2 )
		{
			float l = middle + 0.8f * (float)side;
			if ( sAbs( l ) > half + RS_BEYOND )
			{
				continue;
			}
			// Two axles, one behind the other, on a warm tyre.
			float c = sColumn( half, l );
			uint32_t k = (uint32_t)c;
			float t = c - (float)k, j = work * ROAD_SPACING;
			int out = sOutward( r, i, l );
			sTread( cells, k, 2.0f * ( 1.0f - t ), j * ( 1.0f - t ), 1.0f, out, 0.0f, 0.0f );
			if ( t > 0.0f )
			{
				sTread( cells, k + 1u, 2.0f * t, j * t, 1.0f, out, 0.0f, 0.0f );
			}
		}
		s->used[i] = 1u;
	}
	return 1;
}

void roadstate_debris( Road* r, uint32_t row, b3Vec3 at, float amount )
{
	struct RoadState* s = r->state;
	if ( s == NULL || row >= s->rows )
	{
		return;
	}
	for ( int32_t n = -6; n <= 6; ++n )
	{
		uint32_t i = (uint32_t)( ( (int32_t)row + n + (int32_t)s->rows ) % (int32_t)s->rows );
		const RoadSample* a = &r->samples[i];
		b3Vec3 d = b3Sub( at, a->pos );
		float along = b3Dot( d, a->tangent );
		float side = b3Dot( d, b3Cross( a->up, a->tangent ) );
		float half = 0.5f * a->width;
		for ( uint32_t k = 0; k < ROADSTATE_COLUMNS; ++k )
		{
			float e = sLateral( half, k ) - side;
			float gap2 = along * along + e * e;
			if ( gap2 < 16.0f )
			{
				RoadCell* c = s->cells + (size_t)i * ROADSTATE_COLUMNS + k;
				c->loose += ( 1.0f - c->loose ) * amount * ( 1.0f - gap2 * ( 1.0f / 16.0f ) );
			}
		}
		s->used[i] = 1u;
	}
}

const RoadCell* roadstate_cells( const Road* r, uint32_t* rows )
{
	*rows = r->state != NULL ? r->state->rows : 0u;
	return r->state != NULL ? r->state->cells : NULL;
}

// FNV-1a over 64-bit words: the grid is about a megabyte, and the host asks
// for the state hash once per lap or checkpoint.
uint64_t roadstate_hash( uint64_t h, const Road* r )
{
	const struct RoadState* s = r->state;
	if ( s == NULL )
	{
		return h;
	}
	h = gen3_fnv( h, s->tyre, sizeof( s->tyre ) );
	const unsigned char* p = (const unsigned char*)s->cells;
	size_t words = (size_t)s->rows * ROADSTATE_COLUMNS * sizeof( RoadCell ) / 8u; // rows times 40 cells of 12 bytes: no rest
	for ( size_t i = 0; i < words; ++i )
	{
		uint64_t w;
		memcpy( &w, p + 8u * i, 8 );
		h ^= w;
		h *= 0x00000100000001b3ull;
	}
	return h;
}
