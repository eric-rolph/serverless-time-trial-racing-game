// test_ride.c — the car on a living road (SIM_FEATURE_RELIEF): the damping of
// the air under the floor, slopes, crests and banks, the way off the road,
// and every kind of kerb (docs/ROAD-SURFACE.md §8, docs/SUSPENSION.md §1b).
//
// One loop of road with a straight of 1.8 km. Each case gives the straight
// its own rise and bank, puts the car on it at speed and lets it run. The same
// case runs twice, with the force of relief_air() and without it (or with the
// living road and without it), and the wheel loads are compared.

#include "../src/sim.c"

#include <stdio.h>

static int g_fail, g_checks;
#define CHECK( cond, ... )                                                                                             \
	do                                                                                                                 \
	{                                                                                                                  \
		++g_checks;                                                                                                    \
		if ( !( cond ) )                                                                                               \
		{                                                                                                              \
			++g_fail;                                                                                                  \
			printf( "FAIL (line %d) ", __LINE__ );                                                                    \
			printf( __VA_ARGS__ );                                                                                     \
			printf( "\n" );                                                                                            \
		}                                                                                                              \
	} while ( 0 )

// --- The force, watched ---
static int g_air = 1;	   // 0: the car is told of no force
static int g_calls;		   // how often the car asked since the last reset
static float g_gain;	   // the largest power it ever put into the car (W)
static float g_most;	   // and its largest size (N)
float relief_air( float v_fwd, float w );
float ride_air( float v_fwd, float w )
{
	float f = relief_air( v_fwd, w );
	++g_calls;
	g_gain = b3MaxFloat( g_gain, f * w );
	g_most = b3MaxFloat( g_most, b3AbsFloat( f ) );
	return g_air ? f : 0.0f;
}

// --- The road ---
#define HALF 6.0f
#define ENDS 900.0 // the straight runs from x = -ENDS to ENDS, heading +x; left is -z
#define TURN 250.0
#define STEP 2.5
#define FEATURES_OLD ( SIM_FEATURE_CONTROLS | SIM_FEATURE_SURFACE | SIM_FEATURE_CAR2 | SIM_FEATURE_TYRE2 )
#define FEATURES_NEW ( FEATURES_OLD | SIM_FEATURE_RELIEF )
#define KERB_FROM 0.0
#define KERB_TO 60.0

typedef struct Shape
{
	double grade;		 // rise of the straight
	double bank;		 // its lean to the right (rad), whole way
	double bank_from;	 // and where it grows from nothing over 50 m (NAN: everywhere)
	double wave, length; // crests and dips: height (m) and spacing (m)
	int kerb;			 // -1 none, else the kind byte, on both sides from KERB_FROM to KERB_TO
	int level;			 // level bytes of the road, 1 = as smooth as glass
} Shape;
static const Shape kPlain = { 0.0, 0.0, NAN, 0.0, 200.0, -1, 64 };

typedef struct Out
{
	uint8_t* p;
	size_t n, cap;
} Out;
static void put( Out* o, const void* d, size_t n )
{
	if ( o->n + n > o->cap )
	{
		o->cap = 2 * o->cap + n + 65536;
		o->p = (uint8_t*)realloc( o->p, o->cap );
	}
	memcpy( o->p + o->n, d, n );
	o->n += n;
}
static void f32( Out* o, double v ) { float f = (float)v; put( o, &f, 4 ); }
static void u32( Out* o, uint32_t v ) { put( o, &v, 4 ); }
static void i16( Out* o, int v ) { int16_t s = (int16_t)v; put( o, &s, 2 ); }
static void u8( Out* o, int v ) { uint8_t b = (uint8_t)v; put( o, &b, 1 ); }

typedef struct Frame
{
	double p[3], t[3], u[3], s[3];
} Frame;

// The road's frame at `s` metres from the start of the straight.
static double loop_length( void ) { return 4.0 * ENDS + 2.0 * B3_PI * TURN; }
static Frame frame_at( const Shape* h, double s )
{
	Frame f;
	double x, z, a, rise = 0.0, slope = 0.0, bank = 0.0, turn = B3_PI * TURN;
	if ( s < 2.0 * ENDS )
	{
		x = s - ENDS, z = 0.0, a = 0.0;
		// A slope over the middle 1.2 km, back to level at both ends.
		double k = h->length > 0.0 ? 2.0 * B3_PI / h->length : 0.0, far = fabs( x ) < 600.0 ? 0.0 : ( fabs( x ) - 600.0 ) / 300.0;
		double side = x < 0.0 ? -1.0 : 1.0, fade = 1.0 - far * far * ( 3.0 - 2.0 * far );
		rise = h->grade * x * fade + h->wave * cos( k * x ) * fade;
		slope = h->grade * fade - h->wave * k * sin( k * x ) * fade -
				( h->grade * x + h->wave * cos( k * x ) ) * 6.0 * far * ( 1.0 - far ) / 300.0 * side;
		double in = isnan( h->bank_from ) ? 1.0 : ( x - h->bank_from ) / 50.0;
		in = in < 0.0 ? 0.0 : in > 1.0 ? 1.0 : in;
		bank = h->bank * in * in * ( 3.0 - 2.0 * in ) * fade;
	}
	else if ( s < 2.0 * ENDS + turn )
	{
		a = ( s - 2.0 * ENDS ) / TURN;
		x = ENDS + TURN * sin( a ), z = -TURN + TURN * cos( a );
	}
	else if ( s < 4.0 * ENDS + turn )
	{
		a = B3_PI;
		x = ENDS - ( s - 2.0 * ENDS - turn ), z = -2.0 * TURN;
	}
	else
	{
		a = B3_PI + ( s - 4.0 * ENDS - turn ) / TURN;
		x = -ENDS + TURN * sin( a ), z = -TURN + TURN * cos( a );
	}
	double len = sqrt( 1.0 + slope * slope ), t[3] = { cos( a ) / len, slope / len, -sin( a ) / len };
	double u0[3] = { -slope * cos( a ) / len, 1.0 / len, slope * sin( a ) / len };
	double s0[3] = { u0[1] * t[2] - u0[2] * t[1], u0[2] * t[0] - u0[0] * t[2], u0[0] * t[1] - u0[1] * t[0] }; // left
	f.p[0] = x, f.p[1] = rise, f.p[2] = z;
	for ( int k = 0; k < 3; ++k )
	{
		f.t[k] = t[k];
		f.u[k] = cos( bank ) * u0[k] - sin( bank ) * s0[k]; // leaning to the right
		f.s[k] = cos( bank ) * s0[k] + sin( bank ) * u0[k];
	}
	return f;
}

static int load_road( const Shape* h, uint32_t features )
{
	static const double kMesh[4] = { 90.0, 14.0, -14.0, -90.0 }; // beyond the shoulder the ground goes on as it lies
	Out o = { 0 };
	const uint32_t n = (uint32_t)( loop_length() / STEP ), across = 4;
	const double step = loop_length() / n;
	u32( &o, 0x4B525453u );
	i16( &o, 3 );
	i16( &o, 3 );
	u32( &o, 7u );
	u32( &o, 0u );
	u32( &o, n );
	u32( &o, n * across );
	u32( &o, n * ( across - 1 ) * 2 );
	for ( uint32_t i = 0; i < n; ++i )
	{
		Frame f = frame_at( h, i * step );
		for ( int k = 0; k < 9; ++k )
		{
			f32( &o, k < 3 ? f.p[k] : k < 6 ? f.u[k - 3] : f.t[k - 6] );
		}
		f32( &o, 2.0 * HALF );
	}
	u32( &o, n / 4 );
	u32( &o, n / 2 );
	u32( &o, 3 * n / 4 );
	for ( uint32_t i = 0; i < n; ++i )
	{
		Frame f = frame_at( h, i * step );
		for ( uint32_t j = 0; j < across; ++j )
		{
			for ( int k = 0; k < 3; ++k )
			{
				f32( &o, f.p[k] + kMesh[j] * f.s[k] - 1.2 * f.u[k] );
			}
		}
	}
	for ( uint32_t i = 0; i < n; ++i )
	{
		for ( uint32_t j = 0; j + 1 < across; ++j )
		{
			uint32_t a = i * across + j, b = ( i + 1 ) % n * across + j;
			const uint32_t tri[6] = { a, a + 1, b, b, a + 1, b + 1 };
			put( &o, tri, sizeof tri );
		}
	}
	u32( &o, 0 );
	f32( &o, B3_PI / 2.0 );
	f32( &o, 0.0 );
	u32( &o, 0 ); // props

	u32( &o, SIM_CHUNK_SRF1 );
	size_t length_at = o.n;
	u32( &o, 0 );
	size_t body = o.n;
	i16( &o, 2 );
	i16( &o, 1 );
	u32( &o, features );
	i16( &o, 250 );
	i16( &o, 300 );
	u32( &o, 128u );
	u32( &o, n );
	u32( &o, 0 );
	const int nx = 320, nz = 100;
	f32( &o, -1280.0 );
	f32( &o, -650.0 );
	i16( &o, nx );
	i16( &o, nz );
	i16( &o, 800 );
	i16( &o, 0 );
	const int relief = ( features & SIM_FEATURE_RELIEF ) != 0u;
	for ( uint32_t i = 0; i < n; ++i )
	{
		double x = i * step - ENDS;
		int kerb = h->kerb >= 0 && x >= KERB_FROM && x <= KERB_TO, kind = relief || h->kerb < 2 ? h->kerb : h->kerb - 2;
		u8( &o, kerb ? 5 : 3 );
		u8( &o, 0 );
		i16( &o, 900 );
		i16( &o, 710 );
		i16( &o, 710 );
		i16( &o, 250 );
		u8( &o, relief ? h->level : 0 );
		u8( &o, relief ? h->level : 0 );
#define BAND( right, mat, par ) ( i16( &o, right ), u8( &o, mat ), u8( &o, par ) )
		BAND( kerb ? 710 : 600, SURFACE_MAT_GRASS, 0 );
		if ( kerb )
		{
			BAND( 600, SURFACE_MAT_KERB, kind );
		}
		BAND( -600, SURFACE_MAT_ASPHALT, 0 );
		if ( kerb )
		{
			BAND( -710, SURFACE_MAT_KERB, kind );
		}
		BAND( -900, SURFACE_MAT_GRASS, 0 );
	}
	for ( int i = 0; i < nx * nz; ++i )
	{
		u8( &o, SURFACE_MAT_GRASS );
	}
	uint32_t length = (uint32_t)( o.n - body );
	memcpy( o.p + length_at, &length, 4 );
	int rc = sim_load_track( (sim_ptr_t)o.p, (uint32_t)o.n );
	free( o.p );
	if ( rc == 0 && ( h->kerb == 1 || h->kerb == 3 ) )
	{
		// road.c raises teeth where the road bends hard. Here the straight has
		// them: a kerb is met at every speed, not only at the speed of a hairpin.
		Road* r = &g_sim.track.road;
		for ( uint32_t i = 0; i < n; ++i )
		{
			double x = i * step - ENDS;
			if ( x >= KERB_FROM && x <= KERB_TO )
			{
				r->kappa[i] = 0.030f;
			}
		}
	}
	return rc;
}

// --- The car ---
typedef struct Ride
{
	float sum[2000]; // of the wheel loads, tick by tick
	float fall[2000]; // speed of the body along the road's own up
	int off[2000];	// every wheel well beyond the road's edge
	float hang;		// the longest time any wheel was without load (s)
	int calls;
	float gain, most;
	float speed, tilt; // at the end; upright = 1
	int ticks;
} Ride;

// From x, `lateral` left of the middle, at `kmh`, the nose `away` radians to
// the right of the road. Keeps its speed; steers straight on if `hold`.
static void ride( const Shape* h, Ride* r, double x, double lateral, float kmh, float away, int hold, int ticks, float kick )
{
	Vehicle* v = &g_sim.vehicle;
	memset( r, 0, sizeof *r );
	const float speed = kmh / 3.6f;
	sim_reset();
	Frame f = frame_at( h, x + ENDS );
	const int grass = fabs( lateral ) > HALF + 8.0;
	const double up = ( grass ? -1.2 : fabs( lateral ) > HALF ? -0.15 * ( fabs( lateral ) - HALF ) : 0.0 ) + 0.837; // as high as it stands
	b3Vec3 p, t = { (float)f.t[0], (float)f.t[1], (float)f.t[2] }, u = { (float)f.u[0], (float)f.u[1], (float)f.u[2] },
			  s = { (float)f.s[0], (float)f.s[1], (float)f.s[2] };
	p.x = (float)( f.p[0] + lateral * f.s[0] + up * f.u[0] );
	p.y = (float)( f.p[1] + lateral * f.s[1] + up * f.u[1] );
	p.z = (float)( f.p[2] + lateral * f.s[2] + up * f.u[2] );
	b3CosSin turn = b3ComputeCosSin( away );
	b3Vec3 nose = b3Add( b3MulSV( turn.cosine, t ), b3MulSV( -turn.sine, s ) );
	b3Vec3 left = b3Cross( u, nose );
	b3Matrix3 m = { left, u, nose };
	sim_set_grid_pose( p.x, p.y, p.z, 0.0f );
	b3Body_SetTransform( v->chassis, p, b3MakeQuatFromMatrix( &m ) );
	b3Body_SetLinearVelocity( v->chassis, b3MulSV( speed, nose ) );
	b3Body_SetAngularVelocity( v->chassis, b3Vec3_zero );
	int gear = 8;
	while ( gear > 1 && vehicle_gear_ratio( gear ) * speed / 0.345f < 700.0f )
	{
		--gear;
	}
	if ( speed > 1.0f )
	{
		v->gear = v->shift_target = gear;
		v->engine_omega = vehicle_gear_ratio( gear ) * speed / 0.345f;
	}
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->wheels[i].omega = speed / 0.345f;
		v->wheels[i].road_hint_valid = 0;
		v->wheels[i].travel = 0.31f - ( i < 2 ? 0.036f : 0.045f ); // as it stands on its springs
	}
	g_calls = 0;
	g_gain = g_most = 0.0f;
	float foot = 0.3f;
	int hung[SIM_WHEEL_COUNT] = { 0 };
	for ( int k = 0; k < ticks; ++k )
	{
		b3Vec3 vel = b3Body_GetLinearVelocity( v->chassis );
		b3Vec3 fwd = b3Body_GetWorldVector( v->chassis, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );
		b3Vec3 at = b3Body_GetPosition( v->chassis );
		if ( kick != 0.0f && k == 800 )
		{
			b3Body_SetLinearVelocity( v->chassis, b3Add( vel, ( b3Vec3 ){ 0.0f, kick, 0.0f } ) );
		}
		float want = b3ClampFloat( 0.4f + 0.4f * ( speed - b3Dot( vel, fwd ) ), 0.0f, 1.0f );
		foot += 0.03f * ( ( speed > 1.0f ? want : 0.0f ) - foot );
		// Straight on along the line it was put on: heading and distance.
		float aside = -at.z - (float)lateral, lean = b3Atan2( -fwd.z, fwd.x );
		float wheel = hold ? b3ClampFloat( -2.0f * lean - 0.10f * aside, -1.0f, 1.0f ) : 0.0f;
		sim_step( (int32_t)( 32767.0f * wheel ), (uint32_t)( 65535.0f * foot ), speed > 1.0f ? 0u : 20000u, 0u );
		int off = 1;
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			float load = sim_tire_load( (uint32_t)i );
			r->sum[k] += load;
			hung[i] = load < 50.0f && k > 40 ? hung[i] + 1 : 0;
			r->hang = b3MaxFloat( r->hang, (float)hung[i] * SIM_DT );
			off &= b3AbsFloat( v->wheels[i].road_lateral ) > HALF + 0.6f;
		}
		r->off[k] = off;
		r->fall[k] = b3Dot( b3Body_GetLinearVelocity( v->chassis ), u );
	}
	r->ticks = ticks;
	r->calls = g_calls;
	r->gain = g_gain;
	r->most = g_most;
	r->speed = b3Length( b3Body_GetLinearVelocity( v->chassis ) );
	r->tilt = b3Body_GetWorldVector( v->chassis, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } ).y;
}

static float mean( const float* x, int from, int to )
{
	double s = 0.0;
	for ( int k = from; k < to; ++k )
	{
		s += x[k];
	}
	return (float)( s / ( to - from ) );
}

// The largest difference of the summed wheel load between two runs, over
// windows of a quarter of a second, as a share of the larger of that load
// and the car's weight. `only_off`: windows with the whole car beside the road.
static float apart( const Ride* a, const Ride* b, int from, int only_off, int* windows )
{
	float worst = 0.0f;
	*windows = 0;
	for ( int k = from; k + 100 <= a->ticks; k += 50 )
	{
		int ok = 1;
		for ( int j = k; only_off && j < k + 100; ++j )
		{
			ok &= a->off[j] && b->off[j];
		}
		if ( ok )
		{
			float x = mean( a->sum, k, k + 100 ), y = mean( b->sum, k, k + 100 );
			worst = b3MaxFloat( worst, b3AbsFloat( x - y ) / b3MaxFloat( 7848.0f, y ) );
			++*windows;
		}
	}
	return worst;
}

static Ride A, B;
static void both( const Shape* h, double x, double lateral, float kmh, float away, int hold, int ticks )
{
	g_air = 1;
	ride( h, &A, x, lateral, kmh, away, hold, ticks, 0.0f );
	CHECK( A.gain <= 0.0f, "the air never adds energy (%.3f W)", A.gain );
	g_air = 0;
	ride( h, &B, x, lateral, kmh, away, hold, ticks, 0.0f );
	g_air = 1;
}

// 1. After a kick the body comes to rest. The first swing back against the
// kick, and what is left one swing later.
static void test_swing( void )
{
	Shape h = kPlain;
	h.level = 1;
	CHECK( load_road( &h, FEATURES_NEW ) == 0, "the smooth road loads" );
	printf( "swing after a kick of 0.10 m/s on a smooth road: rms of the second half second against the first, with the air (without)\n" );
	const float kmh[] = { 150.0f, 200.0f, 250.0f, 280.0f };
	for ( int k = 0; k < 4; ++k )
	{
		float left[2];
		for ( int on = 1; on >= 0; --on )
		{
			g_air = on;
			ride( &h, &A, -700.0, 0.0, kmh[k], 0.0f, 1, 1400, 0.10f );
			double e[2] = { 0, 0 };
			for ( int j = 0; j < 400; ++j )
			{
				e[j >= 100] += A.fall[800 + j + 0] * A.fall[800 + j] / ( j >= 100 ? 3.0 : 1.0 );
			}
			left[on] = (float)sqrt( e[1] / e[0] );
		}
		g_air = 1;
		printf( "   %3.0f km/h: %.2f (%.2f)\n", kmh[k], left[1], left[0] );
		CHECK( left[1] < 0.30f && left[1] < 0.75f * left[0], "at %.0f km/h the swing dies within a few swings, and faster than without the air", kmh[k] );
	}
}

// 2. Off the road at an angle: once the whole car is beside it, it stands on
// its wheels as if the force did not exist.
static void test_leaving( void )
{
	CHECK( load_road( &kPlain, FEATURES_NEW ) == 0, "the road loads" );
	printf( "off the road: largest difference of the wheel loads with and without the air, quarter seconds beside the road\n" );
	const float deg[] = { 5.0f, 10.0f, 15.0f }, kmh[] = { 80.0f, 150.0f, 220.0f };
	for ( int a = 0; a < 3; ++a )
	{
		for ( int k = 0; k < 3; ++k )
		{
			int n, runs = 0;
			float worst = 0.0f;
			for ( int side = -1; side <= 1; side += 2 )
			{
				both( &kPlain, -300.0, -side * 3.0, kmh[k], (float)side * deg[a] * B3_PI / 180.0f, 0, 1600 );
				worst = b3MaxFloat( worst, apart( &A, &B, 0, 1, &n ) );
				runs += n;
			}
			printf( "   %2.0f deg %3.0f km/h: %4.1f %% (%d)\n", deg[a], kmh[k], 100.0f * worst, runs );
			CHECK( runs >= 4 && worst < 0.10f, "leaving at %.0f degrees and %.0f km/h: loads within 10 %%", deg[a], kmh[k] );
		}
	}
}

// 3. Slopes up, down and across, on the road and on the grass beside it;
// crests and dips; a bank that grows.
static void test_slopes( void )
{
	printf( "slopes: largest difference of the wheel loads with and without the air (road, grass)\n" );
	const float kmh[] = { 80.0f, 150.0f, 220.0f };
	const double tilt[8][2] = { { 0.1, 0 }, { 0.2, 0 }, { -0.1, 0 }, { -0.2, 0 }, { 0, 0.1 }, { 0, 0.2 }, { 0, -0.1 }, { 0, -0.2 } };
	for ( int c = 0; c < 8; ++c )
	{
		Shape h = kPlain;
		h.grade = tilt[c][0];
		h.bank = atan( tilt[c][1] );
		CHECK( load_road( &h, FEATURES_NEW ) == 0, "the slope loads" );
		for ( int k = 0; k < 3; ++k )
		{
			int n, m;
			both( &h, -500.0, 1.0, kmh[k], 0.0f, 1, 1200 );
			float road = apart( &A, &B, 200, 0, &n ), whole = mean( A.sum, 200, 1200 ) / mean( B.sum, 200, 1200 );
			CHECK( A.calls > 1000, "on the road the air works" );
			both( &h, -500.0, 30.0, kmh[k], 0.0f, 0, 1200 );
			float grass = apart( &A, &B, 200, 0, &m );
			CHECK( A.calls == 0, "beside the road it does not" );
			printf( "   %+3.0f %% %s %3.0f km/h: %4.1f %%, %4.1f %%, mean load on the road %.3f of the run without\n", 100.0 * ( tilt[c][0] + tilt[c][1] ),
					c < 4 ? "along " : "across", kmh[k], 100.0f * road, 100.0f * grass, whole );
			CHECK( road < 0.10f && grass < 0.10f && b3AbsFloat( whole - 1.0f ) < 0.02f, "slope %d at %.0f km/h: loads within 10 %%", c, kmh[k] );
		}
	}
	for ( int c = 0; c < 4; ++c )
	{
		Shape h = kPlain;
		h.wave = c == 0 ? 2.0 : c == 1 ? 1.0 : 0.0; // crests every 200 m, or every 120
		h.length = c == 1 ? 120.0 : 200.0;
		h.bank = c == 2 ? 10.0 * B3_PI / 180.0 : c == 3 ? -10.0 * B3_PI / 180.0 : 0.0;
		h.bank_from = -420.0;
		CHECK( load_road( &h, FEATURES_NEW ) == 0, "the crests load" );
		for ( int k = 0; k < 3; ++k )
		{
			int n;
			both( &h, -500.0, 4.0, kmh[k], 0.0f, 1, 1500 );
			float d = apart( &A, &B, 200, 0, &n );
			printf( "   %s %3.0f km/h: %4.1f %%\n", c == 0 ? "crests of 4 m every 200 m" : c == 1 ? "crests of 2 m every 120 m" : c == 2 ? "a bank of 10 deg right  " : "a bank of 10 deg left   ",
					kmh[k], 100.0f * d );
			CHECK( d < 0.10f, "crest or bank %d at %.0f km/h: loads within 10 %%", c, kmh[k] );
		}
	}
}

// 4. Where it must be nothing.
static void test_nothing( void )
{
	CHECK( relief_air( 0.0f, 1.0f ) == 0.0f && relief_air( -20.0f, 1.0f ) == 0.0f, "no force on a car that stands or rolls backwards" );
	CHECK( relief_air( 60.0f, 0.0f ) == 0.0f, "none on a body that neither rises nor falls" );
	CHECK( relief_air_keep( -1.0f, 0.0f ) == 0.0f && relief_air_keep( 0.5f, 5000.0f ) == 0.0f && relief_air_keep( -1.0f, 2000.0f ) == 1.0f,
		   "none through a wheel without load or beyond the road's edge, all of it on the road" );
	Shape h = kPlain;
	h.grade = 0.1;
	CHECK( load_road( &h, FEATURES_NEW ) == 0, "the slope loads" );
	ride( &h, &A, 0.0, 1.0, 0.0f, 0.0f, 0, 1200, 0.0f );
	CHECK( A.most < 1.0f, "a car that stands on a hill feels nothing of it (%.2f N)", A.most );
	CHECK( load_road( &kPlain, FEATURES_NEW ) == 0, "the road loads" );
	// Thrown up at 30 m/s: while no wheel touches the road the force is not asked for.
	ride( &kPlain, &A, -300.0, 0.0, 110.0f, 0.0f, 1, 800, 0.0f );
	b3Vec3 vel = b3Body_GetLinearVelocity( g_sim.vehicle.chassis );
	vel.y = 4.0f;
	b3Body_SetLinearVelocity( g_sim.vehicle.chassis, vel );
	for ( int k = 0; k < 60; ++k )
	{
		sim_step( 0, 20000u, 0u, 0u );
	}
	g_calls = 0;
	int air = 0;
	for ( int k = 0; k < 160; ++k )
	{
		sim_step( 0, 20000u, 0u, 0u );
		air += sim_tire_load( 0 ) + sim_tire_load( 1 ) + sim_tire_load( 2 ) + sim_tire_load( 3 ) == 0.0f;
	}
	CHECK( air == 160 && g_calls == 0, "in the air there is no floor near a road (%d ticks, %d calls)", air, g_calls );
	CHECK( load_road( &kPlain, FEATURES_OLD ) == 0, "a road without the bit loads" );
	ride( &kPlain, &A, -300.0, 0.0, 150.0f, 0.0f, 1, 400, 0.0f );
	CHECK( A.calls == 0, "without the bit the car knows nothing of it" );
}

// 5. The matrix of kerbs: every kind, seven speeds, on the left and on the
// right, met end on (one side of the car on the shoulder before it) and
// slid onto from the road at two degrees. (A kerb with teeth stands only in
// hairpins; here the straight has one, so that it is met at every speed.) No wheel may hang for more than
// 0.15 s unless it does so on the kerb of version 3 without the bit, too.
static void test_kerbs( void )
{
	static const char* kKind[] = { "flat", "teeth", "rumble", "sausage" };
	const float kmh[] = { 60.0f, 80.0f, 100.0f, 120.0f, 150.0f, 200.0f, 250.0f };
	float hang[4][7][4], old[4][7][4];
	for ( int living = 0; living < 2; ++living )
	{
		for ( int kind = 0; kind < 4; ++kind )
		{
			Shape h = kPlain;
			h.kerb = kind;
			CHECK( load_road( &h, living ? FEATURES_NEW : FEATURES_OLD ) == 0, "the road with a kerb loads" );
			for ( int k = 0; k < 7; ++k )
			{
				for ( int way = 0; way < 4; ++way )
				{
					const int side = way & 1 ? 1 : -1, slide = way >= 2;
					const double mid = HALF + ( kind == 3 ? 0.86 : 0.45 ) - 0.80;
					const int ticks = b3MinInt( 2000, (int)( ( slide ? 110.0 : 130.0 ) / ( kmh[k] / 3.6 ) * 400.0 ) );
					// Slid onto: 0.035 rad, so 30 m before the kerb's middle the wheel is 1 m from it.
					ride( &h, &A, slide ? 0.0 : -45.0, side * ( slide ? mid - 0.9 : mid ), kmh[k], slide ? -side * 0.035f : 0.0f, !slide, ticks, 0.0f );
					( living ? hang : old )[kind][k][way] = A.hang;
				}
			}
		}
	}
	printf( "kerbs: longest time a wheel hangs (s): end on left, right, slid onto left, right | the same without the bit\n" );
	for ( int kind = 0; kind < 4; ++kind )
	{
		for ( int k = 0; k < 7; ++k )
		{
			const float *a = hang[kind][k], *b = old[kind][k];
			printf( "   %-7s %3.0f km/h: %.2f %.2f %.2f %.2f | %.2f %.2f %.2f %.2f\n", kKind[kind], kmh[k], a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3] );
			for ( int way = 0; way < 4; ++way )
			{
				CHECK( lroundf( 100.0f * a[way] ) <= 15 || b[way] > 0.15f, // to the hundredth
					   "%s at %.0f km/h, way %d: a wheel hangs for %.2f s (%.2f before)", kKind[kind], kmh[k], way, a[way], b[way] );
			}
		}
	}
}

int main( void )
{
	test_nothing();
	test_swing();
	test_leaving();
	test_slopes();
	test_kerbs();
	printf( g_fail ? "test_ride: %d of %d checks FAILED\n" : "test_ride: all %d%.0d checks passed\n", g_fail ? g_fail : g_checks, g_fail ? g_checks : 0 );
	return g_fail ? 1 : 0;
}
