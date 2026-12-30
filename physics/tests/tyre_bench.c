// tyre_bench.c — one tyre on a test rig (docs/DRIVING-NEXT.md §4).
//
//   tyre_bench                 writes the whole matrix as CSV to stdout
//   tyre_bench golden.csv      runs it again and fails where a row has moved
//
// Load, road speed, slip angle, slip, camber, temperatures, wear and wetness
// are held; everything else is the kernel's own code. The kernel source is
// included instead of linked, so the rig reaches the private tyre functions
// and the shipped module does not change by a byte.
//
// Reference tyre: medium, no axle factor, stiffness 1. Slip angle and side
// force are positive to the left, slip and forward force positive in drive.
#include "../src/vehicle.c"

#include <stdio.h>
#include <stdlib.h>

#define DEG 0.017453293f
#define SUB ( 1.0f / 1600.0f )

typedef struct Rig
{
	float load, kmh, angle, slip, camber, tread, carcass, wear, flat, wet, pool;
	uint32_t compound;
} Rig;

typedef struct Force
{
	float fx, fy, mz, power, hyst;
} Force;

static const Rig kBase = { 3500.0f, 150.0f, 0, 0, 0, 90.0f, 90.0f, 0, 0, 0, 0, SIM_COMPOUND_MEDIUM };

static FILE* g_golden;
static int g_rows, g_moved, g_pair_bad;
// The ground of row B16: the grip rule's answer for a material of the surface map. 1 = bedded-in asphalt.
static float g_ground = 1.0f;

// The names of the materials, for the first column of B16.
#define MAT( ident, name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, pic, pic_s,   \
			 snd, snd_s )                                                                                              \
	name,
static const char* const kMaterialName[SURFACE_MATERIAL_COUNT] = {
#include "../src/materials.inc"
};
#undef MAT
#define MAT( ident, name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, pic, pic_s,   \
			 snd, snd_s )                                                                                              \
	texture,
static const float kMaterialTexture[SURFACE_MATERIAL_COUNT] = {
#include "../src/materials.inc"
};
#undef MAT

// One row: a name, eleven settings, four results. Against a golden file each
// number may differ by 0.01 % of itself or by the last printed digit.
static void row( const char* test, const Rig* r, float a, float b, float c, float d )
{
	char line[400];
	snprintf( line, sizeof line, "%s,%g,%g,%g,%g,%g,%g,%g,%g,%g,%g,%u,%.3f,%.3f,%.4f,%.4f", test, r->load, r->kmh, r->angle,
			  r->slip, r->camber, r->tread, r->carcass, r->wear, r->wet, r->pool, r->compound, a, b, c, d );
	g_rows++;
	if ( !g_golden )
	{
		puts( line );
		return;
	}
	char old[400] = "";
	int same = fgets( old, sizeof old, g_golden ) != NULL;
	if ( same )
	{
		old[strcspn( old, "\r\n" )] = 0;
		const char *p = line, *q = old;
		for ( int field = 0; same && field < 16; field++ )
		{
			size_t n = strcspn( p, "," ), m = strcspn( q, "," );
			if ( field < 12 )
				same = n == m && memcmp( p, q, n ) == 0;
			else
			{
				double x = strtod( p, NULL ), y = strtod( q, NULL );
				double slack = 1.0e-4 * ( y < 0 ? -y : y ) + ( field < 14 ? 2.0e-3 : 2.0e-4 );
				same = x - y <= slack && y - x <= slack;
			}
			p += n + ( p[n] == ',' );
			q += m + ( q[m] == ',' );
		}
	}
	if ( !same && ++g_moved <= 12 )
	{
		fprintf( stderr, "moved: %s\n  was: %s\n", line, old );
	}
}

// Steady state: the slip has settled in the patch.
static Force force( const Rig* r )
{
	const VehicleTuning* t = &kTuning;
	Force f = { 0 };
	float v = r->kmh / 3.6f;
	b3CosSin cs = b3ComputeCosSin( r->angle * DEG );
	float v_long = v * cs.cosine, v_lat = -v * cs.sine;
	float denom = b3MaxFloat( b3AbsFloat( v_long ), t->slip_v_min );
	float gamma = r->camber * DEG;
	float sy = ( -v_lat + vehicle_camber_thrust_sigma( gamma ) * b3AbsFloat( v_long ) ) / denom;
	float slide_x = r->slip * denom;
	// The road's own wet law on plain asphalt beside the groove, plus a pool of the given depth.
	float u = b3ClampFloat( v / 55.0f, 0.0f, 1.0f );
	float road = b3MaxFloat( 0.35f, 1.0f - r->wet * ( 0.15f + 0.12f * u * u + 0.22f * r->pool * u * u ) );
	float mu = g_ground * road * vehicle_tire_condition( r->compound, r->wear, r->flat ), trail;
	sBrushPatchEx( r->slip, sy, r->load, r->tread, r->carcass, mu, sqrtf( slide_x * slide_x + v_lat * v_lat ), gamma,
				   r->wet, 1.0f, NULL, &f.fx, &f.fy, &trail );
	f.mz = -f.fy * trail * ( 1.0f - 0.45f * r->wet * r->pool * u * u );
	f.power = vehicle_slip_power( f.fx, f.fy, slide_x, v_lat );
	float roll = v_long + slide_x;
	f.hyst = ( 1.35f * 0.0135f * ( 1.0f + 0.000075f * roll * roll ) * r->load + 0.085f * b3AbsFloat( f.fy ) +
			   0.045f * b3AbsFloat( f.fx ) ) *
			 b3AbsFloat( roll );
	return f;
}

static void put( const char* test, Rig r )
{
	Force f = force( &r );
	row( test, &r, f.fx, f.fy, f.mz, sqrtf( f.fx * f.fx + f.fy * f.fy ) / r.load );
}

#define EACH( type, name, ... )                                                                                        \
	for ( type name##_v[] = { __VA_ARGS__ }, *name = name##_v; name < name##_v + sizeof name##_v / sizeof *name##_v;   \
		  name++ )

static const float kLoads[6] = { 1000, 2000, 3500, 5000, 7000, 9000 };

int main( int argc, char** argv )
{
	if ( argc > 1 && !( g_golden = fopen( argv[1], "r" ) ) )
	{
		fprintf( stderr, "cannot open %s\n", argv[1] );
		return 2;
	}
	const VehicleTuning* t = &kTuning;
	Rig r;

	// B1 load at rest on the rim: deflection mm, stiffness N/mm, half length and width of the patch as the brush sees it.
	EACH( float, core, 50, 95 )
	for ( int i = 1; i <= 10; i++ )
	{
		r = kBase, r.load = 1000.0f * i, r.carcass = r.tread = *core, r.kmh = 0;
		float k = t->tire_k * b3ClampFloat( 1.0f + 0.0012f * ( *core - 65.0f ), 0.94f, 1.08f );
		row( "B1", &r, 1000.0f * r.load / k, 0.001f * k, t->brush_a0 * sqrtf( r.load / t->brush_fz0 ), 0 );
	}
	// B2 rolling: drag N, heat W
	EACH( float, kmh, 20, 60, 100, 150, 200, 250, 320 )
	EACH( float, load, 2000, 3500, 7000 )
	{
		r = kBase, r.kmh = *kmh, r.load = *load;
		float v = r.kmh / 3.6f;
		row( "B2", &r, 0.0135f * ( 1.0f + 0.000075f * v * v ) * r.load, force( &r ).hyst, 0, 0 );
	}
	// B3 cornering
	for ( int l = 0; l < 6; l++ )
		EACH( float, a, -15, -12, -10, -8, -6, -4, -2, 0, .5f, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15 )
		{
			r = kBase, r.load = kLoads[l], r.angle = *a;
			put( "B3", r );
		}
	// B4 camber, plus towards the left
	EACH( float, load, 2000, 3500, 7000 )
	EACH( float, a, 0, 5 )
	for ( int c = -5; c <= 5; c++ )
	{
		r = kBase, r.load = *load, r.angle = *a, r.camber = (float)c;
		put( "B4", r );
	}
	// B5 braking and drive
	for ( int l = -2; l < 6; l++ )
		EACH( float, s, -1, -.8f, -.6f, -.4f, -.3f, -.2f, -.15f, -.12f, -.1f, -.08f, -.06f, -.04f, -.02f, 0, .02f, .04f, .06f, .08f,
			  .1f, .12f, .15f, .2f, .3f, .4f, .6f, .8f, 1 )
		{
			r = kBase, r.slip = *s;
			if ( l < 0 )
				r.kmh = l == -2 ? 60.0f : 250.0f;
			else
				r.load = kLoads[l];
			put( "B5", r );
		}
	// B6 combined
	EACH( float, load, 2000, 3500, 7000 )
	EACH( float, a, 0, 2, 4, 6, 10 )
	EACH( float, s, -1, -.4f, -.2f, -.12f, -.08f, -.05f, -.02f, 0, .02f, .05f, .08f, .12f, .2f, .4f, 1 )
	{
		r = kBase, r.load = *load, r.angle = *a, r.slip = *s;
		put( "B6", r );
	}
	// B7 temperature: tread with a warm carcass, then carcass with a warm tread, at three slip angles
	for ( int side = 0; side < 2; side++ )
		for ( int k = 0; k <= 12; k++ )
			EACH( float, a, 1, 5, 8 )
			{
				r = kBase, r.angle = *a;
				*( side ? &r.carcass : &r.tread ) = 15.0f * k;
				put( "B7", r );
			}
	// B9 response: metres until side and brake force stand at 63 % after a step of slip
	EACH( float, kmh, 30, 100, 200 )
	EACH( float, load, 2000, 3500, 7000 )
	{
		r = kBase, r.kmh = *kmh, r.load = *load;
		float v = r.kmh / 3.6f, metres[2] = { -1, -1 };
		for ( int axis = 0; axis < 2; axis++ )
		{
			WheelRuntime w = { 0 };
			Rig end = r;
			*( axis ? &end.slip : &end.angle ) = axis ? -.04f : 1.0f;
			Force goal = force( &end );
			for ( int n = 1; n < 16000 && metres[axis] < 0; n++ )
			{
				float x, y, trail;
				vehicle_slip_relax( &w, axis ? -.04f : 0, axis ? 0 : 0.0174551f, v, r.load, SUB );
				sBrushPatchEx( w.sigma_x_rel, w.sigma_y_rel, r.load, r.tread, r.carcass, 1, 0, 0, 0, 1, NULL, &x, &y,
							   &trail );
				if ( ( axis ? x / goal.fx : y / goal.fy ) >= 0.632f )
					metres[axis] = n * SUB * v;
			}
		}
		row( "B9", &r, metres[0], metres[1], 0, 0 );
	}
	// B10 at rest: force after pushing the contact 1 to 20 mm/s sideways, then forwards. No slope test here.
	EACH( float, mm, 1, 2, 5, 10, 20 )
	{
		r = kBase, r.kmh = 0;
		float x, y, x2, y2, trail, s = *mm * 0.001f / t->slip_v_min;
		sBrushPatchEx( 0, s, r.load, 90, 90, 1, 0, 0, 0, 1, NULL, &x, &y, &trail );
		sBrushPatchEx( s, 0, r.load, 90, 90, 1, 0, 0, 0, 1, NULL, &x2, &y2, &trail );
		r.slip = *mm;
		row( "B10", &r, x2, y, trail, 0 );
	}
	// B11 heat: 30 s at 4 degrees, then 60 s straight. Tread and carcass every 5 s.
	EACH( float, kmh, 100, 200 )
	{
		WheelRuntime w = { .t_surf = 70, .t_core = 70 };
		for ( int n = 0; n <= 90 * 1600; n++ )
		{
			r = kBase, r.kmh = *kmh, r.angle = n < 30 * 1600 ? 4.0f : 0.0f, r.tread = w.t_surf, r.carcass = w.t_core;
			Force f = force( &r );
			if ( n % 8000 == 0 )
			{
				Rig at = kBase;
				at.kmh = *kmh;
				row( "B11", &at, n / 1600.0f, w.t_surf, w.t_core, vehicle_tire_grip_eff( w.t_surf, w.t_core ) );
			}
			sTireThermalFull( &w, f.power, f.hyst, r.kmh / 3.6f, 1, 0, 0, SUB );
		}
	}
	// B12 wear: grip as the tread goes, then wear per kilometre at three slips and temperatures
	EACH( float, worn, 0, .25f, .5f, .75f, .95f )
	{
		r = kBase, r.wear = *worn, r.angle = 7;
		put( "B12", r );
	}
	EACH( float, a, 2, 4, 7 )
	EACH( float, c, 70, 100, 130 )
	{
		r = kBase, r.angle = *a, r.tread = *c;
		WheelRuntime w = { .t_surf = *c, .omega = r.kmh / 3.6f / t->wheel_radius };
		for ( int n = 0; n < 1600; n++ )
			sWearStep( &w, r.compound, 1, force( &r ).power, r.kmh / 3.6f, t->wheel_radius, r.load, SUB );
		row( "B12r", &r, 1000.0f * w.wear / ( r.kmh / 3.6f ), 0, 0, 0 );
	}
	// B15 water: film with a pool of growing depth. Side force near the peak, then a locked wheel.
	EACH( float, kmh, 60, 120, 200, 280 )
	EACH( float, wet, 0, .1f, .35f, .7f, 1 )
	EACH( float, pool, 0, 1 )
	{
		r = kBase, r.kmh = *kmh, r.wet = *wet, r.pool = *pool, r.angle = 6;
		put( "B15", r );
		r.angle = 0, r.slip = -1;
		put( "B15", r );
	}
	// Compounds at the peak
	for ( uint32_t c = 0; c < SIM_COMPOUND_COUNT; c++ )
	{
		r = kBase, r.compound = c, r.angle = 7;
		put( "BC", r );
	}

	// B16 road: one row per material of the surface map (physics/src/materials.inc), through the kernel's own
	// surface_contact on a map of that material alone, beside the driven line. Columns: the grip rule's answer dry,
	// the same with the contact fully wet at this speed, the peak side force at 3,500 N on it (N), and the texture
	// number of the table. The tyre lab's GT slick moves 0.78, 1.00, 1.26 of its grip over texture 0.05, 0.25, 0.45.
	{
		static RoadSample samples[4];
		for ( int i = 0; i < 4; i++ )
		{
			samples[i].pos = ( b3Vec3 ){ 2.5f * (float)i, 0, 0 };
			samples[i].up = ( b3Vec3 ){ 0, 1, 0 };
			samples[i].tangent = ( b3Vec3 ){ 1, 0, 0 };
			samples[i].width = 12;
		}
		for ( uint32_t m = 0; m < SURFACE_MATERIAL_COUNT; m++ )
		{
			unsigned char body[16 + 16 + 4 * 16 + 4] = { 0 };
			uint32_t count = 4;
			float corner = -100;
			uint16_t one = 1, cell = 10000;
			int16_t left = 800, limit = 600, right = -800;
			memcpy( body + 8, &count, 4 );
			memcpy( body + 16, &corner, 4 ), memcpy( body + 20, &corner, 4 );
			memcpy( body + 24, &one, 2 ), memcpy( body + 26, &one, 2 ), memcpy( body + 28, &cell, 2 );
			for ( unsigned char* s = body + 32; s < body + 96; s += 16 )
			{
				s[0] = 1, s[14] = (unsigned char)m;
				memcpy( s + 2, &left, 2 ), memcpy( s + 4, &limit, 2 ), memcpy( s + 6, &limit, 2 ), memcpy( s + 12, &right, 2 );
			}
			body[96] = (unsigned char)m;
			Road road = { .samples = samples, .count = 4, .features = SIM_FEATURE_SURFACE };
			RoadQuery q = { .point = { 3, 0, -2.2f }, .half_width = 6, .lateral = 2.2f, .on_road = 1, .seg = 1 };
			SurfaceContact dry, wet;
			g_pair_bad += surface_load( &road, SURFACE_FORMAT, body, sizeof body ) != 0;
			surface_contact( &road, &q, 0, kBase.kmh / 3.6f, 0, &dry );
			surface_contact( &road, &q, 0, kBase.kmh / 3.6f, 1, &wet );
			surface_free( &road );
			float best = 0;
			g_ground = dry.mu;
			for ( int i = 1; i <= 60; i++ )
			{
				r = kBase, r.angle = .25f * i;
				best = b3MaxFloat( best, force( &r ).fy );
			}
			g_ground = 1;
			char name[48];
			snprintf( name, sizeof name, "B16.%s", kMaterialName[m] );
			row( name, &kBase, dry.mu, wet.mu, best, kMaterialTexture[m] );
		}
	}

	// B17 pairs: two causes at once through the grip rule (grip_combine.c). Columns: the first
	// cause alone, the second alone, both together, and how far "both" stands above the floor.
	// The rule alone: no tyre force is scaled by it until a package lets it drive the tyre.
	{
		GripTerms pairs[5][2];
		for ( int i = 0; i < 5; i++ )
			pairs[i][0] = pairs[i][1] = grip_terms_none();
		pairs[0][0].loose_road = .035f, pairs[0][1].fine_tyre = .06f;	   // marbles in the cell, a dusty tyre
		pairs[1][0].thermal_now = .20f, pairs[1][1].thermal_held = .08f;   // cold, and grained
		pairs[2][0].thermal_now = .15f, pairs[2][1].thermal_held = .10f;   // hot, and blistered
		pairs[3][0].wetness = pairs[3][1].wetness = 1;							   // a wet cell: dust, and laid rubber
		pairs[3][0].fine_road = .10f, pairs[3][1].rubber = GRIP_RUBBER_MAX;
		pairs[4][0].fine_road = 1, pairs[4][0].rubber = 0;				   // everything in the cell at its worst,
		pairs[4][1].thermal_now = 1, pairs[4][1].pressure = .974f;		   // and everything in the tyre
		for ( int i = 0; i < 5; i++ )
		{
			GripTerms both = pairs[i][0];
			const GripTerms* second = &pairs[i][1];
			both.fine_tyre = second->fine_tyre, both.thermal_now = b3MaxFloat( both.thermal_now, second->thermal_now );
			both.thermal_held = second->thermal_held, both.pressure = second->pressure;
			if ( second->rubber != 1 )
				both.rubber = second->rubber;
			float one = grip_combine( &pairs[i][0] ), two = grip_combine( second ), all = grip_combine( &both );
			row( "B17", &kBase, one, two, all, all - GRIP_STATE_FLOOR );
			g_pair_bad += !( all >= GRIP_STATE_FLOOR && all <= b3MinFloat( one, two ) + 1e-6f &&
							 ( i == 4 || i == 3 || all == b3MinFloat( one, two ) ) );
		}
	}

	// Limits of the plan. The first is the kernel's old reference: 3,500 N, warm, no sliding-speed loss.
	float peak = 0, at = 0, fx, fy, trail, bad = 0;
	for ( int i = 1; i < 400; i++ )
	{
		b3CosSin cs = b3ComputeCosSin( .05f * i * DEG );
		vehicle_brush_patch( 0, cs.sine / cs.cosine, 3500, 85, &fx, &fy, &trail );
		if ( fy > peak )
			peak = fy, at = .05f * i;
	}
	bad += !( peak > 4680 && peak < 4727 && at > 7.6f && at < 8.2f );
	fprintf( stderr, "peak %.0f N at %.2f degrees\n", peak, at );
	// Locked against rolling peak, both at the same road speed. Sliding speed also lowers the
	// peak, so the share stands above the 0.656 of the reference sweep, which leaves that out.
	EACH( float, kmh, 60, 150, 250 )
	{
		float best = 0;
		r = kBase, r.kmh = *kmh;
		for ( int i = 1; i < 100; i++ )
		{
			r.slip = -.005f * i;
			best = b3MaxFloat( best, -force( &r ).fx );
		}
		r.slip = -1;
		float share = -force( &r ).fx / best;
		bad += !( share > .60f && share < .75f );
		fprintf( stderr, "locked wheel at %.0f km/h keeps %.3f of the peak\n", *kmh, share );
	}
	bad += g_pair_bad;
	fprintf( stderr, "grip rule: %d of 5 pairs outside the rule\n", g_pair_bad );
	if ( g_golden && fgetc( g_golden ) != EOF )
		g_moved++, fprintf( stderr, "the golden file has more rows\n" );
	fprintf( stderr, "%d rows, %d moved, %.0f outside a limit\n", g_rows, g_moved, bad );
	return g_moved > 0 || bad > 0;
}
