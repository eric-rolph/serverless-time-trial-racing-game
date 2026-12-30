// test_surface.c — the surface map, the materials and the track limit of track
// version 3 (docs/DRIVING-NEXT.md §5, §6 and §14, package 1).
//
//  1. The table of materials: grip follows the road texture where the table
//     says so, nothing off the road grips better than the road, the numbers
//     the plan names are the numbers the kernel has.
//  2. The loader: a map is taken, and every way of breaking one is refused.
//  3. One tyre on the map: bands, the blend over the tread, the outer ground,
//     the track limit, the driven line and the water film counted once.
//  4. The car on each material: coasting in g against the material's own
//     figure; gravel at 150 and 10 km/h; braking in gravel against asphalt;
//     two wheels in the gravel; out of the gravel from rest; run-off that
//     gives nothing; the track limit of the file.
//
// The pad is the flat side of an oval 2.4 km long with a road 240 m wide, so
// a car that drives straight stays on the bands for more than a kilometre.

#include "gen3.h"
#include "make_test_track.h"
#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_fail;
#define CHECK( cond, msg )                                                                                             \
	do                                                                                                                 \
	{                                                                                                                  \
		if ( cond )                                                                                                    \
			printf( "ok: %s\n", msg );                                                                                 \
		else                                                                                                           \
		{                                                                                                              \
			printf( "FAIL: %s (line %d)\n", msg, __LINE__ );                                                           \
			g_fail++;                                                                                                  \
		}                                                                                                              \
	} while ( 0 )

// ---------------------------------------------------------------------------
// The table, as the test sees it
// ---------------------------------------------------------------------------

typedef struct Row
{
	const char* name;
	float texture;
	int law;
	float grip, wet, rolling, roll_v, dig, dig_v, soft, heat;
} Row;

#define MAT_HARD 1u
#define MAT_LINE 2u
#define MAT_LOOSE 4u
#define MAT( ident, name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, soft, heat, flags, pic, pic_s, snd,    \
			 snd_s )                                                                                                   \
	{ name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, soft, heat },
static const Row kRow[SURFACE_MATERIAL_COUNT] = {
#include "materials.inc"
};
#undef MAT

#define G 9.81f
#define CAR_WEIGHT ( 800.0f * G )

static void test_table( void )
{
	int law_ok = 1, off_road_ok = 1, sane = 1;
	for ( int i = 0; i < SURFACE_MATERIAL_COUNT; ++i )
	{
		const Row* m = &kRow[i];
		if ( m->law && fabsf( m->grip - ( 1.0f + 1.25f * ( m->texture - 0.25f ) ) ) > 0.0051f )
		{
			printf( "   %s: grip %.3f, texture %.3f gives %.3f\n", m->name, m->grip, m->texture,
					1.0f + 1.25f * ( m->texture - 0.25f ) );
			law_ok = 0;
		}
		// Only the three asphalts of a racing surface may reach the road's grip.
		if ( i != SURFACE_MAT_ASPHALT && i != SURFACE_MAT_ASPHALT_COARSE && m->grip > 0.985f )
		{
			off_road_ok = 0;
		}
		if ( !( m->grip >= 0.45f && m->grip <= 1.05f && m->wet >= 0.40f && m->wet <= 1.10f && m->rolling >= 0.0135f &&
				m->rolling <= 0.10f && m->soft >= 0.70f && m->soft <= 1.0f && m->heat >= 1.0f && m->dig >= 0.0f ) )
		{
			sane = 0;
		}
	}
	CHECK( SURFACE_MATERIAL_COUNT == 17, "seventeen materials" );
	CHECK( law_ok, "paved materials: grip = 1 + 1.25 (texture - 0.25), the slope of the tyre lab" );
	CHECK( off_road_ok, "nothing beside the racing surface grips as well as bedded-in asphalt" );
	CHECK( sane, "every number of the table inside its range" );
	CHECK( kRow[SURFACE_MAT_GRASS].grip == 0.55f && kRow[SURFACE_MAT_GRASS].wet == 0.62f &&
			   kRow[SURFACE_MAT_GRASS].rolling == 0.095f && kRow[SURFACE_MAT_GRASS].roll_v == 12.0f &&
			   kRow[SURFACE_MAT_GRASS].soft == 0.82f,
		   "grass keeps the numbers of today's kernel" );
	CHECK( kRow[SURFACE_MAT_PAINT].grip == 0.935f && kRow[SURFACE_MAT_KERB].grip == 0.935f,
		   "paint and kerb keep today's 0.935" );
	CHECK( strcmp( kRow[0].name, "asphalt" ) == 0 && strcmp( kRow[SURFACE_MAT_RUNOFF_ABRASIVE].name, "run-off-abrasive" ) == 0 &&
			   strcmp( kRow[SURFACE_MAT_METAL].name, "metal" ) == 0,
		   "numbers and names in the binding order" );
}

// ---------------------------------------------------------------------------
// Track files
// ---------------------------------------------------------------------------

#define SRF1 0x31465253u
#define PAD_RX 1200.0
#define PAD_RZ 200.0
#define PAD_SAMPLES 4096u
#define PAD_HALF 120.0f

typedef struct Blob
{
	uint8_t* p;
	size_t len;
} Blob;

typedef struct Band
{
	float right; // m, + = left of the centreline
	uint8_t material, param;
} Band;

// What the pad is made of. Along the road: plain asphalt up to sample
// `from`, the test ground from there to `to`. Across it, the test ground is
// `left` and `right` of a line: the centreline, or (split_world) the straight
// line z = 200 that a car follows when it never steers.
typedef struct Layout
{
	uint32_t from, to;
	uint8_t left, right;
	int split_world;
	float limit; // track limit on both sides (m)
	uint8_t outer;
} Layout;

static void put16( uint8_t* p, int v )
{
	int16_t s = (int16_t)v;
	memcpy( p, &s, 2 );
}

static void put32( uint8_t* p, uint32_t v )
{
	memcpy( p, &v, 4 );
}

static void putf( uint8_t* p, float v )
{
	memcpy( p, &v, 4 );
}

static int bands_of( const Layout* L, uint32_t i, Band* out )
{
	if ( i < L->from || i >= L->to )
	{
		out[0] = ( Band ){ -PAD_HALF, SURFACE_MAT_ASPHALT, 0 };
		return 1;
	}
	float split = 0.0f;
	if ( L->split_world )
	{
		double theta = ( 2.0 * 3.14159265358979323846 * (double)i ) / (double)PAD_SAMPLES;
		double dx = PAD_RX * cos( theta ), dz = -PAD_RZ * sin( theta );
		split = (float)( ( PAD_RZ * cos( theta ) - PAD_RZ ) / ( dx / sqrt( dx * dx + dz * dz ) ) );
	}
	if ( L->left == L->right )
	{
		out[0] = ( Band ){ -PAD_HALF, L->left, 0 };
		return 1;
	}
	out[0] = ( Band ){ split, L->left, 0 };
	out[1] = ( Band ){ -PAD_HALF, L->right, 1 };
	return 2;
}

// The body of an SRF1 chunk of format 2 for the pad.
static Blob surface_body( const Layout* L, uint32_t features )
{
	const uint32_t nx = 2 * 180, nz = 2 * 45; // cells of 8 m over the oval and its verges
	size_t cap = 8 + 16 + 16 + (size_t)PAD_SAMPLES * ( 12 + 2 * 4 ) + nx * nz + 4;
	Blob b = { (uint8_t*)calloc( 1, cap ), 0 };
	uint8_t* p = b.p;
	put16( p, 2 ); // format
	put16( p + 2, 1 ); // edition
	put32( p + 4, features );
	p += 8;
	put16( p, 250 ); // air 25.0
	put16( p + 2, 300 ); // road 30.0
	p[4] = 128; // rubber level
	p[5] = 0;
	put32( p + 8, PAD_SAMPLES );
	put32( p + 12, 0 );
	p += 16;
	putf( p, -1440.0f );
	putf( p + 4, -360.0f );
	put16( p + 8, (int)nx );
	put16( p + 10, (int)nz );
	put16( p + 12, 800 );
	p += 16;
	for ( uint32_t i = 0; i < PAD_SAMPLES; ++i )
	{
		Band bands[4];
		int n = bands_of( L, i, bands );
		p[0] = (uint8_t)n;
		put16( p + 2, (int)( PAD_HALF * 100.0f ) );
		put16( p + 4, (int)( L->limit * 100.0f ) );
		put16( p + 6, (int)( L->limit * 100.0f ) );
		put16( p + 8, 250 ); // crown, 25 mm
		p += 12;
		for ( int k = 0; k < n; ++k, p += 4 )
		{
			put16( p, (int)lroundf( bands[k].right * 100.0f ) );
			p[2] = bands[k].material;
			p[3] = bands[k].param;
		}
	}
	memset( p, L->outer, nx * nz );
	p += ( nx * nz + 3u ) & ~3u;
	b.len = (size_t)( p - b.p );
	return b;
}

static Blob make_track( const Layout* L, uint32_t features )
{
	size_t v1_len = 0;
	uint8_t* v1 = make_test_track_ex( &v1_len, (float)PAD_RX, (float)PAD_RZ, PAD_SAMPLES, 2.0f * PAD_HALF, 60.0f );
	Blob body = surface_body( L, features );
	Blob b = { (uint8_t*)malloc( v1_len + 4 + 8 + body.len ), 0 };
	memcpy( b.p, v1, v1_len );
	free( v1 );
	b.p[4] = 3;
	put32( b.p + v1_len, 0 ); // prop count
	put32( b.p + v1_len + 4, SRF1 );
	put32( b.p + v1_len + 8, (uint32_t)body.len );
	memcpy( b.p + v1_len + 12, body.p, body.len );
	b.len = v1_len + 12 + body.len;
	free( body.p );
	return b;
}

static int32_t load( Blob b )
{
	return sim_load_track( (sim_ptr_t)b.p, (uint32_t)b.len );
}

static const Layout kPlain = { 0, 0, 0, 0, 0, PAD_HALF, SURFACE_MAT_GRASS };

// The sample whose centre lies `x` metres along the flat side.
static uint32_t sample_at( double x )
{
	return (uint32_t)lround( asin( x / PAD_RX ) / ( 2.0 * 3.14159265358979323846 ) * (double)PAD_SAMPLES );
}

// ---------------------------------------------------------------------------
// 2. The loader
// ---------------------------------------------------------------------------

// Offset of the surface chunk's body (behind its 8-byte chunk header).
static size_t g_body;

static Blob plain_track( void )
{
	Blob b = make_track( &kPlain, SIM_FEATURE_SURFACE );
	size_t v1_len = 0;
	free( make_test_track_ex( &v1_len, (float)PAD_RX, (float)PAD_RZ, PAD_SAMPLES, 2.0f * PAD_HALF, 60.0f ) );
	g_body = v1_len + 12;
	return b;
}

static void test_loader( void )
{
	Blob b = plain_track();
	CHECK( load( b ) == 0 && sim_features() == SIM_FEATURE_SURFACE, "a track with a surface map loads" );
	uint8_t* body = b.p + g_body;	  // header of the chunk body
	uint8_t* first = body + 8 + 16 + 16; // first sample record

#define REFUSED( edit, undo, err, msg )                                                                                \
	do                                                                                                                 \
	{                                                                                                                  \
		edit;                                                                                                          \
		int32_t rc = load( b );                                                                                        \
		undo;                                                                                                          \
		CHECK( rc == err, msg );                                                                                       \
	} while ( 0 )

	REFUSED( body[2] = 2, body[2] = 1, SIM_ERR_BAD_FEATURES, "a map made for another edition of the materials is refused" );
	REFUSED( body[0] = 3, body[0] = 2, SIM_ERR_BAD_CHUNK, "an unknown format is refused" );
	REFUSED( body[0] = 1, body[0] = 2, SIM_ERR_BAD_FEATURES, "format 1 with a body: its edition is not ours" );
	REFUSED( body[8 + 6] = 1, body[8 + 6] = 0, SIM_ERR_BAD_CHUNK, "a weather entry is refused until package 9" );
	REFUSED( put32( body + 8 + 8, PAD_SAMPLES - 1 ), put32( body + 8 + 8, PAD_SAMPLES ), SIM_ERR_BAD_CHUNK,
			 "a map for another number of samples is refused" );
	REFUSED( put32( body + 8 + 12, 1 ), put32( body + 8 + 12, 0 ), SIM_ERR_BAD_FEATURES,
			 "single bumps and covers need the relief of package 4" );
	REFUSED( first[12 + 2] = SURFACE_MATERIAL_COUNT, first[12 + 2] = 0, SIM_ERR_BAD_CHUNK, "an unknown material is refused" );
	REFUSED( first[0] = 0, first[0] = 1, SIM_ERR_BAD_CHUNK, "a sample without bands is refused" );
	REFUSED( first[0] = 17, first[0] = 1, SIM_ERR_BAD_CHUNK, "more than sixteen bands are refused" );
	REFUSED( put16( first + 12, 12000 ), put16( first + 12, -12000 ), SIM_ERR_BAD_CHUNK,
			 "a band that does not run to the right is refused" );
	REFUSED( put16( first + 12, -100 ), put16( first + 12, -12000 ), SIM_ERR_BAD_CHUNK,
			 "bands that end before the track limit are refused" );
	REFUSED( put16( first + 4, 0 ), put16( first + 4, 12000 ), SIM_ERR_BAD_CHUNK, "a track limit on the centreline is refused" );
	REFUSED( put16( body + 8 + 16 + 12, 20 ), put16( body + 8 + 16 + 12, 800 ), SIM_ERR_BAD_CHUNK,
			 "outer ground cells under half a metre are refused" );
	REFUSED( b.p[b.len - 8] = SURFACE_MATERIAL_COUNT, b.p[b.len - 8] = SURFACE_MAT_GRASS, SIM_ERR_BAD_CHUNK,
			 "an unknown material in the outer ground is refused" );
	{
		// Four bytes fewer: the chunk is still whole, its map is not.
		Blob cut = { (uint8_t*)malloc( b.len ), b.len - 4 };
		memcpy( cut.p, b.p, b.len );
		put32( cut.p + g_body - 4, (uint32_t)( b.len - g_body - 4 ) );
		CHECK( load( cut ) == SIM_ERR_BAD_CHUNK, "a map cut short is refused" );
		free( cut.p );
	}
	{
		// The surface bit with a chunk that carries no map.
		Blob bare = { (uint8_t*)malloc( b.len ), g_body + 8 };
		memcpy( bare.p, b.p, bare.len );
		put32( bare.p + g_body - 4, 8 );
		bare.p[g_body] = 1;
		bare.p[g_body + 2] = 0;
		CHECK( load( bare ) == SIM_ERR_BAD_FEATURES, "the surface bit without a map is refused" );
		put32( bare.p + g_body + 4, SIM_FEATURE_CONTROLS );
		CHECK( load( bare ) == 0 && sim_features() == SIM_FEATURE_CONTROLS, "a track of package 0 still loads" );
		free( bare.p );
	}
	CHECK( load( b ) == 0, "and the untouched map loads again" );
	free( b.p );
}

// ---------------------------------------------------------------------------
// 3. One tyre on the map
// ---------------------------------------------------------------------------

// A road of two samples with one hand-made map: from the left, grass to 6 m,
// kerb to 5 m, asphalt to 4.8, paint to 4.6, asphalt to -4.6, paint, asphalt,
// gravel from -5 to -10. Limits at 5 m.
static void test_contact( void )
{
	static RoadSample samples[4];
	for ( int i = 0; i < 4; ++i )
	{
		samples[i].pos = ( b3Vec3 ){ 2.5f * (float)i, 0.0f, 0.0f };
		samples[i].up = ( b3Vec3 ){ 0.0f, 1.0f, 0.0f };
		samples[i].tangent = ( b3Vec3 ){ 1.0f, 0.0f, 0.0f };
		samples[i].width = 10.0f;
	}
	static const Band bands[] = { { 5.0f, SURFACE_MAT_GRASS, 0 },	   { 4.8f, SURFACE_MAT_KERB, 2 },
								  { 4.6f, SURFACE_MAT_ASPHALT, 0 },   { 4.4f, SURFACE_MAT_PAINT, 0 },
								  { -4.4f, SURFACE_MAT_ASPHALT, 0 },  { -4.6f, SURFACE_MAT_PAINT, 0 },
								  { -5.0f, SURFACE_MAT_ASPHALT, 0 },  { -10.0f, SURFACE_MAT_GRAVEL, 0 } };
	uint8_t body[16 + 16 + 4 * ( 12 + 8 * 4 ) + 4];
	memset( body, 0, sizeof body );
	put32( body + 8, 4 );
	putf( body + 16, -100.0f );
	putf( body + 20, -100.0f );
	put16( body + 24, 2 );
	put16( body + 26, 2 );
	put16( body + 28, 10000 );
	uint8_t* p = body + 32;
	for ( int i = 0; i < 4; ++i )
	{
		p[0] = 8;
		put16( p + 2, 600 );
		put16( p + 4, 500 );
		put16( p + 6, 500 );
		p += 12;
		for ( int k = 0; k < 8; ++k, p += 4 )
		{
			put16( p, (int)lroundf( bands[k].right * 100.0f ) );
			p[2] = bands[k].material;
			p[3] = bands[k].param;
		}
	}
	p[0] = SURFACE_MAT_SAND;
	p[1] = SURFACE_MAT_SAND;
	p[2] = SURFACE_MAT_DIRT;
	p[3] = SURFACE_MAT_DIRT;

	Road road;
	memset( &road, 0, sizeof road );
	road.samples = samples;
	road.count = 4;
	road.features = SIM_FEATURE_SURFACE;
	CHECK( surface_load( &road, 2, body, sizeof body ) == 0, "a hand-made map loads" );

	RoadQuery q;
	memset( &q, 0, sizeof q );
	q.half_width = 5.0f;
	q.kind = ROAD_KIND_ASPHALT;
	q.on_road = 1;
	q.seg = 1;
	q.line = 100.0f; // far from any tyre: no groove; marbles only inside the edge
	SurfaceContact c;

#define AT( lat )                                                                                                      \
	q.lateral = lat;                                                                                                   \
	q.point = ( b3Vec3 ){ 3.0f, 0.0f, -( lat ) };                                                                      \
	surface_contact( &road, &q, 0, 30.0f, 0.0f, &c )

	q.line = 0.0f;
	AT( 0.0f );
	CHECK( c.material == SURFACE_MAT_ASPHALT && fabsf( c.mu - 1.015f ) < 1e-5f && c.limit == -5.0f,
		   "on the driven line: asphalt with the rubbered groove, 5 m inside the limit" );
	AT( 3.6f );
	CHECK( c.material == SURFACE_MAT_ASPHALT && fabsf( c.mu - 0.965f ) < 1e-4f, "off line: the marbles, through the contamination term" );
	AT( 4.5f );
	CHECK( c.material == SURFACE_MAT_PAINT && c.mu < 0.95f && c.mu > 0.925f, "the white line is a material; no marbles are added on paint" );
	float paint = c.mu;
	AT( 4.4f );
	CHECK( c.mu > paint && c.mu < 0.97f, "a tread half on the paint lies between paint and asphalt" );
	{
		// Across the whole map in steps of 5 mm: the grip never jumps.
		float worst = 0.0f, last = -1.0f;
		for ( float lat = 5.9f; lat > -9.9f; lat -= 0.005f )
		{
			AT( lat );
			if ( last >= 0.0f && fabsf( c.mu - last ) > worst )
			{
				worst = fabsf( c.mu - last );
			}
			last = c.mu;
		}
		printf( "   largest step of grip for 5 mm across the map: %.4f\n", worst );
		CHECK( worst < 0.012f, "grip changes smoothly across every band edge" );
	}
	AT( 4.9f );
	CHECK( c.material == SURFACE_MAT_KERB && c.param == 2u && surface_old_kind( &c ) == SIM_SURFACE_KERB,
		   "the kerb carries its kind" );
	AT( 5.5f );
	CHECK( c.material == SURFACE_MAT_GRASS && c.limit > 0.49f && c.limit < 0.51f && fabsf( c.mu - 0.55f ) < 1e-5f &&
			   surface_old_kind( &c ) == SIM_SURFACE_GRASS,
		   "grass, half a metre beyond the limit" );
	AT( -7.0f );
	CHECK( c.material == SURFACE_MAT_GRAVEL && fabsf( c.limit - 2.0f ) < 1e-4f && fabsf( c.digging - 0.30f ) < 1e-5f && fabsf( c.softness - 0.80f ) < 1e-5f,
		   "gravel on the right, 2 m beyond the limit" );
	{
		float coast = surface_drag( &c, 0, 3000.0f, 20.0f, 0.0f );
		float drive = surface_drag( &c, 0, 3000.0f, 20.0f, 0.12f );
		float spin = surface_drag( &c, 0, 3000.0f, 20.0f, 1.2f );
		float lock = surface_drag( &c, 0, 3000.0f, 20.0f, -1.0f );
		printf( "   gravel drag at 3 kN and 20 m/s: rolling free %.0f N, driving %.0f N, spinning %.0f N, locked %.0f N\n",
				coast, drive, spin, lock );
		CHECK( coast > 700.0f && coast < 760.0f, "gravel digs by the car's weight, not by the wheel load" );
		CHECK( drive < 0.2f * coast && spin > 1.15f * coast && lock < 0.65f * coast && lock > 0.5f * coast,
			   "a wheel that drives is free of its furrow, one that spins digs itself in, a locked one ploughs at half" );
		CHECK( surface_drag( &c, 0, 3000.0f, 0.0f, 0.0f ) == 0.0f, "no drag at a standstill" );
	}
	AT( -20.0f );
	CHECK( c.material == SURFACE_MAT_SAND || c.material == SURFACE_MAT_DIRT, "beyond the bands: the outer ground" );
	q.kind = ROAD_KIND_GRASS;
	q.lateral = 30.0f;
	q.point = ( b3Vec3 ){ -90.0f, 0.0f, -50.0f };
	surface_contact( &road, &q, 0, 30.0f, 0.0f, &c );
	CHECK( c.material == SURFACE_MAT_SAND && fabsf( c.mu - 0.50f ) < 1e-5f, "off the corridor: the cell of the outer ground" );
	q.point = ( b3Vec3 ){ 0.0f, 0.0f, 0.0f };
	surface_contact( &road, &q, 0, 30.0f, 0.0f, &c );
	CHECK( c.mu > 0.55f && c.mu < 0.60f && c.digging > 0.20f && c.digging < 0.26f, "between four cells the ground is blended" );
	q.kind = ROAD_KIND_ASPHALT;

	// Wet: on asphalt the rule gives what today's kernel gives, so the water
	// is counted once; paint and grass lose by their own factor.
	q.line = 0.0f;
	q.lateral = 1.0f;
	q.point = ( b3Vec3 ){ 3.0f, 0.0f, -1.0f };
	surface_contact( &road, &q, 0, 27.8f, 1.0f, &c );
	float v2 = road_dry_grip( &q ) * road_wet_grip( &q, 27.8f, 1.0f );
	printf( "   wet asphalt at 100 km/h: the map %.4f, version 2 %.4f\n", c.mu, v2 );
	CHECK( fabsf( c.mu / v2 - 1.0f ) < 0.03f, "wet asphalt: within 3 % of version 2, nothing counted twice" );
	// Version 2 paints its line 15 cm inside the edge, the map 50 cm.
	q.lateral = 4.5f;
	surface_contact( &road, &q, 0, 27.8f, 1.0f, &c );
	q.lateral = 4.85f;
	v2 = road_dry_grip( &q ) * road_wet_grip( &q, 27.8f, 1.0f );
	printf( "   wet paint at 100 km/h: the map %.4f, version 2 %.4f\n", c.mu, v2 );
	CHECK( fabsf( c.mu / v2 - 1.0f ) < 0.06f, "wet paint: within 6 % of version 2" );
	q.lateral = 5.5f;
	surface_contact( &road, &q, 0, 27.8f, 1.0f, &c );
	CHECK( fabsf( c.mu - 0.55f * 0.62f ) < 1e-4f, "wet grass: 0.55 times 0.62, as today" );
	{
		float last = 2.0f, worst = 0.0f;
		for ( int w = 0; w <= 100; ++w )
		{
			q.lateral = 4.5f;
			surface_contact( &road, &q, 0, 50.0f, 0.01f * (float)w, &c );
			worst = last < 2.0f && last - c.mu > worst ? last - c.mu : worst;
			last = c.mu;
		}
		CHECK( worst < 0.01f && worst > 0.0f, "wetness is a share: a hundredth more never costs a hundredth of grip" );
	}
	surface_plain( &c );
	CHECK( c.mu == 1.0f && c.softness == 1.0f && c.limit < 0.0f && surface_drag( &c, 0, 5000.0f, 50.0f, 0.0f ) == 0.0f,
		   "the pit lane: plain asphalt inside the limit, no drag from the ground" );
	surface_free( &road );
#undef AT
}

// ---------------------------------------------------------------------------
// 4. The car on the pad
// ---------------------------------------------------------------------------

static int g_steer_left = 1; // sign of a steering input that turns left

// A brake value above the pedal's range: hold the most slipping wheel at
// (value - BRAKE_HOLD) per cent of slip.
#define BRAKE_HOLD 100000u

typedef struct Drive
{
	float entry;	   // speed to bring onto the test ground (m/s)
	uint32_t brake;	   // pedal on the test ground
	uint32_t throttle; // and throttle
	float measure;	   // speed at which the deceleration is taken (m/s)
	int hold;		   // steer to keep the car straight
	int ticks;		   // on the test ground
	float window;	   // the deceleration is taken from `measure` plus to minus this share (0: 3 %)
	int ramp;		   // hold the entry speed and wind on lock to the left over four seconds
} Drive;

typedef struct Result
{
	float decel;	   // m/s2 around `measure`, -1 if the speed was never crossed
	float load;		   // sum of the wheel loads there (N)
	float heading_max; // largest heading error (rad)
	float steer_max;   // largest steering share of full lock used
	float drift_max;   // largest distance from the straight line (m)
	float yaw_max;
	float lat_max; // largest sideways acceleration (m/s2)
	uint32_t materials[4];
	int reached;
} Result;

static float heading_of( const SimStateV1* s )
{
	float x = s->quat[0], y = s->quat[1], z = s->quat[2], w = s->quat[3];
	float fx = 2.0f * ( x * z + w * y ), fz = 1.0f - 2.0f * ( x * x + y * y );
	return atan2f( -fz, fx ); // + = turned left of the +x direction
}

// From rest at the start line along the straight z = 200: up to `entry` on
// plain asphalt, then onto the test ground that begins at `x0`.
static Result drive( const Drive* d, double x0 )
{
	Result r;
	memset( &r, 0, sizeof r );
	r.decel = -1.0f;
	sim_reset();
	int shift_wait = 0, on = 0, on_ticks = 0;
	float span = fmaxf( 0.3f, ( d->window > 0.0f ? d->window : 0.03f ) * d->measure );
	float v_hi = d->measure + span, v_lo = d->measure - span, v_last = 0.0f, t_hi_exact = 0.0f;
	int t_hi = -1;
	float load_sum = 0.0f, foot = 0.3f;
	int load_n = 0;
	for ( int t = 0; t < 40000; ++t )
	{
		const SimStateV1* s = sim_state();
		float v = s->speed;
		uint32_t flags = 0, throttle = 0, brake = 0;
		int32_t steer = 0;
		if ( !on && s->pos[0] >= (float)x0 + 3.0f )
		{
			on = 1;
		}
		if ( shift_wait > 0 )
		{
			shift_wait--;
		}
		else if ( sim_rpm() > 6900.0f && !on )
		{
			flags = SIM_FLAG_SHIFT_UP;
			shift_wait = 100;
		}
		else if ( sim_rpm() < 3200.0f && sim_gear() > 1 && on )
		{
			flags = SIM_FLAG_SHIFT_DOWN;
			shift_wait = 100;
		}
		if ( !on )
		{
			throttle = v < d->entry ? ( v < d->entry - 2.0f ? 65535u : 26000u ) : 0u;
		}
		else
		{
			throttle = d->throttle;
			brake = d->brake;
			if ( brake >= BRAKE_HOLD )
			{
				float most = 0.0f, want = 0.01f * (float)( brake - BRAKE_HOLD );
				for ( int i = 0; i < 4; ++i )
				{
					most = fmaxf( most, -s->wheels[i].slip_ratio );
				}
				foot += 0.05f * ( want - most );
				foot = foot < 0.0f ? 0.0f : ( foot > 1.0f ? 1.0f : foot );
				brake = (uint32_t)( 65535.0f * foot );
			}
			if ( ++on_ticks > d->ticks )
			{
				break;
			}
			float psi = heading_of( s ), off = s->pos[2] - (float)PAD_RZ;
			r.heading_max = fmaxf( r.heading_max, fabsf( psi ) );
			r.drift_max = fmaxf( r.drift_max, fabsf( off ) );
			r.yaw_max = fmaxf( r.yaw_max, fabsf( s->ang_vel[1] ) );
			if ( d->ramp )
			{
				// Sideways acceleration of a car that still points where it goes.
				float fx = cosf( psi ), fz = -sinf( psi );
				float slide = fabsf( s->lin_vel[0] * fz - s->lin_vel[2] * fx ) / fmaxf( v, 1.0f );
				if ( slide < 0.12f )
				{
					r.lat_max = fmaxf( r.lat_max, fabsf( s->ang_vel[1] ) * v );
				}
				throttle = v < d->entry ? 42000u : 0u;
				steer = (int32_t)( 32767.0f * fminf( 1.0f, (float)on_ticks / 1600.0f ) ) * ( g_steer_left ? 1 : -1 );
			}
			if ( t_hi < 0 && v <= v_hi )
			{
				t_hi = on_ticks;
				r.reached = on_ticks > 1; // it came onto the ground faster than the upper speed
				// The moment between two ticks at which the speed was crossed.
				t_hi_exact = (float)on_ticks - ( v_last > v ? ( v_hi - v ) / ( v_last - v ) : 0.0f );
			}
			if ( t_hi >= 0 && r.decel < 0.0f )
			{
				for ( int i = 0; i < 4; ++i )
				{
					load_sum += sim_tire_load( (uint32_t)i );
				}
				load_n++;
				if ( v <= v_lo )
				{
					float t_lo = (float)on_ticks - ( v_last > v ? ( v_lo - v ) / ( v_last - v ) : 0.0f );
					r.decel = ( v_hi - v_lo ) / ( ( t_lo - t_hi_exact ) / 400.0f );
					r.load = load_sum / (float)load_n;
					for ( int i = 0; i < 4; ++i )
					{
						r.materials[i] = sim_tire_material( (uint32_t)i ) & 0xffu;
					}
				}
			}
		}
		v_last = v;
		if ( ( d->hold && !d->ramp ) || !on )
		{
			// Keep the nose along +x and the car on the line z = 200.
			const float psi = heading_of( s ), off = s->pos[2] - (float)PAD_RZ; // + = right of the line
			float want = -2.2f * psi - 0.35f * s->ang_vel[1] * ( g_steer_left ? 1.0f : 1.0f ) + 0.05f * off;
			want = want > 1.0f ? 1.0f : ( want < -1.0f ? -1.0f : want );
			if ( on )
			{
				r.steer_max = fmaxf( r.steer_max, fabsf( want ) );
			}
			steer = (int32_t)( 32767.0f * want ) * ( g_steer_left ? 1 : -1 );
		}
		sim_step( steer, throttle, brake, flags );
	}
	return r;
}

static void find_steer_sign( void )
{
	Blob b = make_track( &kPlain, SIM_FEATURE_SURFACE );
	load( b );
	sim_reset();
	for ( int t = 0; t < 1200; ++t )
	{
		sim_step( t > 800 ? 6000 : 0, 30000u, 0, 0u );
	}
	g_steer_left = heading_of( sim_state() ) > 0.0f;
	free( b.p );
}

// Where the test ground begins, m along the straight: far enough to reach the
// entry speed, near enough that a slow car does not roll for minutes.
static double g_x0;

static Result on_material( uint8_t left, uint8_t right, int split, const Drive* d )
{
	const double X0 = d->entry < 12.0f ? 40.0 : ( d->entry < 30.0f ? 160.0 : ( d->entry < 50.0f ? 420.0 : 560.0 ) );
	g_x0 = X0;
	// The line z = 200 leaves the bands of the bending road after 500 m.
	Layout L = { sample_at( X0 ), sample_at( X0 + ( split || X0 > 500.0 ? 500.0 : 700.0 ) ), left, right, split, PAD_HALF, SURFACE_MAT_GRASS };
	Blob b = make_track( &L, SIM_FEATURE_SURFACE );
	Result r;
	memset( &r, 0, sizeof r );
	if ( load( b ) == 0 )
	{
		r = drive( d, X0 );
	}
	free( b.p );
	return r;
}

static float coast_g( uint8_t material, float kmh, float* load )
{
	float v = kmh / 3.6f;
	Drive d = { v + fmaxf( 1.2f, 0.07f * v ), 0u, 0u, v, 1, 6000 };
	Result r = on_material( material, material, 0, &d );
	if ( load != NULL )
	{
		*load = r.load;
	}
	if ( r.decel > 0.0f && material != SURFACE_MAT_ASPHALT && r.materials[0] != material )
	{
		printf( "   (wheel on material %u, wanted %u)\n", r.materials[0], material );
		return -1.0f;
	}
	return r.reached ? r.decel / G : -1.0f;
}

static void test_coasting( void )
{
	static const float speeds[] = { 150.0f, 60.0f, 10.0f };
	float base[3], base_load[3];
	for ( int k = 0; k < 3; ++k )
	{
		base[k] = coast_g( SURFACE_MAT_ASPHALT, speeds[k], &base_load[k] );
	}
	printf( "   coasting on asphalt: %.3f g at 150 km/h (load %.2f of the weight), %.3f g at 60, %.3f g at 10\n", base[0],
			base_load[0] / CAR_WEIGHT, base[1], base[2] );
	CHECK( base[0] > 0.15f && base[0] < 0.45f && base[2] > 0.0f && base[2] < 0.08f, "the asphalt run is a plain coast-down" );

	int all = 1;
	float gravel[3] = { 0 };
	printf( "   %-18s  150 km/h          60 km/h           10 km/h        (measured g, the material's own figure)\n", "material" );
	for ( int m = 1; m < SURFACE_MATERIAL_COUNT; ++m )
	{
		const Row* row = &kRow[m];
		printf( "   %-18s", row->name );
		for ( int k = 0; k < 3; ++k )
		{
			float load = 0.0f, v = speeds[k] / 3.6f;
			float got = coast_g( (uint8_t)m, speeds[k], &load );
			// Its own figure: the asphalt run plus what the table adds.
			float own = base[k] + ( ( row->rolling - 0.0135f ) * load + 4.0f * row->roll_v * v +
									( row->dig + row->dig_v * v ) * CAR_WEIGHT ) /
									  CAR_WEIGHT;
			int ok = got > 0.0f && fabsf( got - own ) <= 0.10f * own;
			printf( "  %.3f %.3f %s", got, own, ok ? "  " : "!!" );
			all &= ok;
			if ( m == SURFACE_MAT_GRAVEL )
			{
				gravel[k] = got;
			}
		}
		printf( "\n" );
	}
	CHECK( all, "every material coasts within 10 % of its own figure in g at 150, 60 and 10 km/h" );
	printf( "   gravel, four wheels, no brakes: %.3f g at 150 km/h, %.3f g at 10 km/h\n", gravel[0], gravel[2] );
	CHECK( fabsf( gravel[0] - 0.70f ) <= 0.07f, "gravel at 150 km/h: 0.70 g within 0.07" );
	CHECK( fabsf( gravel[2] - 0.38f ) <= 0.05f, "gravel at 10 km/h: 0.38 g within 0.05" );
}

static float best_braking( uint8_t material, float kmh )
{
	// A foot that holds the most slipping wheel at 8, 11 or 14 % of slip, and
	// one that stands on the pedal: in a gravel bed locked wheels plough.
	static const uint32_t pedals[] = { BRAKE_HOLD + 8u, BRAKE_HOLD + 11u, BRAKE_HOLD + 14u, 65535u };
	float best = 0.0f, v = kmh / 3.6f;
	for ( int p = 0; p < 4; ++p )
	{
		// Onto the ground a quarter faster, so that pressure, pitch and
		// the tyres have settled when the speed is crossed.
		Drive d = { v + fmaxf( 6.0f, 0.25f * v ), pedals[p], 0u, v, 1, 3000, 0.10f };
		Result r = on_material( material, material, 0, &d );
		if ( getenv( "SURFACE_TRACE" ) != NULL )
		{
			printf( "      %s %3.0f km/h mode %d: %.2f g\n", kRow[material].name, kmh, p, r.decel / G );
		}
		if ( r.reached && r.decel > best )
		{
			best = r.decel;
		}
	}
	return best / G;
}

static void test_braking( void )
{
	int all = 1, some = 0;
	printf( "   best braking of a foot at the limit, g:   km/h  asphalt  gravel  share\n" );
	for ( float kmh = 20.0f; kmh <= 200.0f; kmh += 20.0f )
	{
		float a = best_braking( SURFACE_MAT_ASPHALT, kmh ), g = best_braking( SURFACE_MAT_GRAVEL, kmh );
		printf( "   %45.0f  %.2f     %.2f    %.0f %%\n", kmh, a, g, 100.0f * g / a );
		all &= a > 0.0f && g > 0.0f && g < 0.80f * a;
		some |= g > 0.5f * a;
	}
	CHECK( all, "braking in gravel stays below 80 % of asphalt at every 20 km/h up to 200" );
	CHECK( some, "and gravel still stops the car" );
}

static void test_two_wheels( void )
{
	int all = 1;
	for ( float kmh = 50.0f; kmh <= 150.0f; kmh += 50.0f )
	{
		float v = kmh / 3.6f;
		Drive d = { v + 1.0f, 0u, 0u, v - 6.0f, 1, 1200 };
		Result r = on_material( SURFACE_MAT_ASPHALT, SURFACE_MAT_GRAVEL, 1, &d );
		printf( "   right wheels in the gravel from %.0f km/h, 3 s: heading within %.1f deg, %.2f m off the line, "
				"%.0f %% of full lock, wheels on %u %u %u %u\n",
				kmh, r.heading_max * 57.2958f, r.drift_max, 100.0f * r.steer_max, r.materials[0], r.materials[1],
				r.materials[2], r.materials[3] );
		all &= r.heading_max < 0.14f && r.drift_max < 1.5f && r.steer_max < 1.0f;
	}
	CHECK( all, "two wheels in the gravel up to 150 km/h: the steering holds the car inside full lock" );

	// Nobody steering: the car is pulled toward the gravel, and does not spin.
	Drive loose = { 150.0f / 3.6f + 1.0f, 0u, 0u, 20.0f, 0, 800 };
	Result r = on_material( SURFACE_MAT_ASPHALT, SURFACE_MAT_GRAVEL, 1, &loose );
	printf( "   hands off at 150 km/h, 2 s: heading %.1f deg, yaw rate up to %.2f rad/s\n", r.heading_max * 57.2958f, r.yaw_max );
	CHECK( r.heading_max > 0.01f && r.heading_max < 0.8f, "hands off, the gravel pulls the car round, and it does not spin" );
}

// At rest in a gravel bed with the front axle `ahead` metres from the
// asphalt: seconds until all four wheels are out, or -1.
static float out_of_gravel( uint32_t throttle, float ahead )
{
	Layout L = { 0, sample_at( 60.0 ), SURFACE_MAT_GRAVEL, SURFACE_MAT_GRAVEL, 0, PAD_HALF, SURFACE_MAT_GRASS };
	Blob b = make_track( &L, SIM_FEATURE_SURFACE );
	float seconds = -1.0f;
	if ( load( b ) == 0 )
	{
		sim_reset();
		float y = sim_state()->pos[1];
		double edge = PAD_RX * sin( 2.0 * 3.14159265358979323846 * ( (double)L.to - 0.5 ) / (double)PAD_SAMPLES );
		sim_set_grid_pose( (float)edge - ahead - 1.30f, y, (float)PAD_RZ, 1.5707963f );
		for ( int t = 0; t < 4000; ++t )
		{
			sim_step( 0, throttle, 0, 0u );
			if ( getenv( "SURFACE_TRACE" ) != NULL && t % 200 == 0 )
			{
				printf( "      t %4d  x %.2f  v %.2f  gear %d rpm %.0f  slip %.2f %.2f  fx %.0f %.0f\n", t, sim_state()->pos[0],
						sim_state()->speed, sim_gear(), sim_rpm(), sim_state()->wheels[0].slip_ratio,
						sim_state()->wheels[2].slip_ratio, sim_tire_fx( 0 ), sim_tire_fx( 2 ) );
			}
			int out = 1;
			for ( int i = 0; i < 4; ++i )
			{
				out &= ( sim_tire_material( (uint32_t)i ) & 0xffu ) == SURFACE_MAT_ASPHALT;
			}
			if ( t == 40 )
			{
				for ( int i = 0; i < 4; ++i )
				{
					if ( ( sim_tire_material( (uint32_t)i ) & 0xffu ) != SURFACE_MAT_GRAVEL )
					{
						free( b.p );
						return -2.0f; // it did not start in the bed
					}
				}
			}
			if ( out )
			{
				seconds = (float)( t + 1 ) / 400.0f;
				break;
			}
		}
	}
	free( b.p );
	return seconds;
}

static void test_out_of_gravel( void )
{
	float gentle = out_of_gravel( 22000u, 5.0f ), half = out_of_gravel( 36000u, 5.0f ), full = out_of_gravel( 65535u, 5.0f );
	printf( "   out of 5 m of gravel from rest: %.2f s at a third of the throttle, %.2f s at half, %.2f s at full\n", gentle,
			half, full );
	CHECK( gentle > 0.0f && gentle < 6.0f && half > 0.0f && half < 6.0f, "out of the gravel from rest in under 6 s" );
	CHECK( full > 0.0f, "even with the throttle flat the car gets out" );
}

// Cornering, drive and drag on a run-off material against asphalt.
static float cornering_g( uint8_t material, float kmh )
{
	Drive d = { kmh / 3.6f, 0u, 0u, 500.0f, 1, 1700, 0.0f, 1 };
	return on_material( material, material, 0, &d ).lat_max / G;
}

static void test_runoff( void )
{
	static const uint8_t mats[] = { SURFACE_MAT_RUNOFF, SURFACE_MAT_RUNOFF_ABRASIVE, SURFACE_MAT_TURF, SURFACE_MAT_ASPHALT_NEW,
									SURFACE_MAT_CONCRETE,  SURFACE_MAT_COBBLES,		 SURFACE_MAT_GRASS_GRID, SURFACE_MAT_METAL };
	Drive power = { 80.0f / 3.6f, 0u, 65535u, 200.0f, 1, 800 };
	float road_turn = cornering_g( SURFACE_MAT_ASPHALT, 120.0f ), road_slow = cornering_g( SURFACE_MAT_ASPHALT, 60.0f );
	on_material( SURFACE_MAT_ASPHALT, SURFACE_MAT_ASPHALT, 0, &power );
	float road_speed = sim_state()->speed;
	float road_coast = coast_g( SURFACE_MAT_ASPHALT, 150.0f, NULL );
	int all = 1, ordered = 1;
	printf( "   %-17s cornering %.2f g at 120 km/h and %.2f g at 60\n", "asphalt", road_turn, road_slow );
	for ( int k = 0; k < 8; ++k )
	{
		float turn = cornering_g( mats[k], 120.0f ), slow = cornering_g( mats[k], 60.0f );
		on_material( mats[k], mats[k], 0, &power );
		float speed = sim_state()->speed;
		float coast = coast_g( mats[k], 150.0f, NULL );
		printf( "   %-17s cornering %.2f g at 120 km/h and %.2f g at 60 (%.0f and %.0f %% of the road), 2 s of full throttle "
				"from 80 km/h reach %.1f km/h (road %.1f), coasting %.3f g (road %.3f)\n",
				kRow[mats[k]].name, turn, slow, 100.0f * turn / road_turn, 100.0f * slow / road_slow, 3.6f * speed,
				3.6f * road_speed, coast, road_coast );
		all &= turn < road_turn && slow < road_slow && speed <= road_speed && coast >= road_coast - 0.0005f;
		ordered &= fabsf( turn / road_turn - kRow[mats[k]].grip ) < 0.09f;
	}
	CHECK( road_turn > 1.5f && road_slow > 1.0f, "the asphalt run is a real cornering limit" );
	CHECK( all, "every material beside the road: less cornering, no more drive and no less drag than the road" );
	CHECK( ordered, "cornering at 120 km/h follows the grip of the table within 9 points" );
}

static void test_limit( void )
{
	// The limit of the file at 5 m on both sides of a road 240 m wide.
	Layout L = kPlain;
	L.limit = 5.0f;
	Blob b = make_track( &L, SIM_FEATURE_SURFACE );
	CHECK( load( b ) == 0, "a track with its limit 5 m from the centreline loads" );
	float y = sim_state()->pos[1];
	uint32_t status = 0;
	// z = 200 - lateral on the start straight.
	sim_set_grid_pose( 20.0f, y, (float)PAD_RZ - 7.5f, 1.5707963f );
	for ( int t = 0; t < 700; ++t )
	{
		status |= sim_step( 0, 20000u, 0, 0u );
	}
	CHECK( sim_limits( SIM_LIMIT_NOW ) > 600u && ( status & SIM_STATUS_LIMITS ) != 0u,
		   "all four wheels beyond the line of the file: the lap is void" );
	status = 0;
	sim_set_grid_pose( 20.0f, y, (float)PAD_RZ - 5.2f, 1.5707963f );
	for ( int t = 0; t < 700; ++t )
	{
		status |= sim_step( 0, 20000u, 0, 0u );
	}
	CHECK( sim_limits( SIM_LIMIT_NOW ) == 0u && ( status & SIM_STATUS_LIMITS ) == 0u, "two wheels on the line: nothing" );
	status = 0;
	sim_set_grid_pose( 20.0f, y, (float)PAD_RZ + 7.5f, 1.5707963f );
	for ( int t = 0; t < 700; ++t )
	{
		status |= sim_step( 0, 20000u, 0, 0u );
	}
	CHECK( ( status & SIM_STATUS_LIMITS ) != 0u, "the same on the right" );
	free( b.p );

	// The same place on a file whose limit is the edge of the wide road.
	b = make_track( &kPlain, SIM_FEATURE_SURFACE );
	load( b );
	status = 0;
	sim_set_grid_pose( 20.0f, y, (float)PAD_RZ - 7.5f, 1.5707963f );
	for ( int t = 0; t < 700; ++t )
	{
		status |= sim_step( 0, 20000u, 0, 0u );
	}
	CHECK( ( status & SIM_STATUS_LIMITS ) == 0u, "the limit is the file's, not a fixed distance from the edge" );
	free( b.p );
}

// Same inputs twice give the same states, and stepping equals replay.
static void test_determinism( void )
{
	Layout L = { sample_at( 150.0 ), sample_at( 600.0 ), SURFACE_MAT_GRASS, SURFACE_MAT_GRAVEL, 1, 30.0f, SURFACE_MAT_SAND };
	Blob b = make_track( &L, SIM_FEATURE_SURFACE | SIM_FEATURE_CONTROLS );
	enum { N = 5000 };
	static uint8_t log[N * 8];
	uint64_t first = 0;
	int same = 1;
	for ( int pass = 0; pass < 2; ++pass )
	{
		load( b );
		for ( uint32_t t = 0; t < N; ++t )
		{
			int16_t steer = (int16_t)( 5000.0 * sin( (double)t / 170.0 ) );
			uint16_t throttle = t < 3200 ? 52000 : 0, brake = t > 4000 ? 30000 : 0, flags = ( t % 500 ) > 460 ? SIM_FLAG_SHIFT_UP : 0;
			memcpy( log + t * 8, &steer, 2 );
			memcpy( log + t * 8 + 2, &throttle, 2 );
			memcpy( log + t * 8 + 4, &brake, 2 );
			memcpy( log + t * 8 + 6, &flags, 2 );
			sim_step( steer, throttle, brake, flags );
		}
		uint64_t h = ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo();
		same &= pass == 0 || h == first;
		first = h;
	}
	printf( "   5,000 ticks over grass and gravel end at %.1f m/s, hash %016llx\n", sim_state()->speed, (unsigned long long)first );
	CHECK( same, "the same inputs twice: the same state" );
	load( b );
	sim_replay( (sim_ptr_t)log, N );
	CHECK( ( ( (uint64_t)sim_state_hash_hi() << 32 ) | sim_state_hash_lo() ) == first, "stepping and replay agree on a surface track" );
	free( b.p );
}

int main( void )
{
	test_table();
	test_loader();
	test_contact();
	find_steer_sign();
	test_coasting();
	test_braking();
	test_two_wheels();
	test_out_of_gravel();
	test_runoff();
	test_limit();
	test_determinism();
	printf( g_fail ? "\n%d check(s) FAILED\n" : "\nall surface checks passed\n", g_fail );
	return g_fail ? 1 : 0;
}
