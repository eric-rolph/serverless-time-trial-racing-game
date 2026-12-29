// test_crash.c — crush contacts and MOVABLE colliders (docs/SOFTBODY.md Phase 3).
//
// Every scene launches the car along +X at a chosen speed on the flat oval and
// lets it roll into one or more registered colliders. The oval is large, so the
// first hundred metres are as good as straight.

#include "make_test_track.h"
#include "sim/sim.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_failures = 0;

#define CHECK( cond, msg )                                                                                              \
	do                                                                                                                 \
	{                                                                                                                  \
		if ( !( cond ) )                                                                                              \
		{                                                                                                              \
			fprintf( stderr, "FAIL: %s (line %d)\n", msg, __LINE__ );                                                \
			g_failures++;                                                                                              \
		}                                                                                                              \
		else                                                                                                           \
		{                                                                                                              \
			printf( "ok: %s\n", msg );                                                                                 \
		}                                                                                                              \
	} while ( 0 )

#define CAR_MASS 712.0f
#define TICK 0.0025f

typedef struct Crash
{
	float v_in;		  // speed just before the hit
	float v_100;	  // 100 ms after it
	float g10;		  // worst mean deceleration over 10 ms
	float rebound;	  // fastest speed back towards -X
	float max_y;	  // highest the chassis got
	float max_x; // furthest the nose got past the object's face
	float end_x; // where it ended up
	float damage;
	float first_speed; // approach speed of the first event
	uint32_t events;
	uint32_t broken_events; // SIM_IMPACT_BROKEN for id 1
	uint32_t first_flags;
	uint64_t hash;
} Crash;

static uint64_t state_hash( void )
{
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | (uint64_t)sim_state_hash_lo();
}

static uint64_t moved_hash( void )
{
	uint64_t h = 1469598103934665603ull;
	const unsigned char* p = (const unsigned char*)(uintptr_t)sim_moved_ptr();
	size_t n = (size_t)sim_moved_count() * sizeof( SimMovedObject );
	for ( size_t i = 0; i < n; ++i )
	{
		h = ( h ^ p[i] ) * 1099511628211ull;
	}
	return h;
}

static float planar( const SimStateV1* s )
{
	return sqrtf( s->lin_vel[0] * s->lin_vel[0] + s->lin_vel[2] * s->lin_vel[2] );
}

// Roll up to `speed` with light rubs from behind, then coast until level.
static void launch( float speed )
{
	const SimStateV1* s = sim_state();
	int calm = 0;
	for ( int t = 0; t < 4000 && calm < 160; ++t )
	{
		float need = speed - s->lin_vel[0];
		calm += need < 0.4f;
		for ( int k = 0; k < 3 && need > 0.0f; ++k )
		{
			float j = CAR_MASS * fminf( 0.10f, need / 3.0f );
			sim_apply_car_contact( s->pos[0], s->pos[1] - 0.1f, s->pos[2], 1.0f, 0.0f, 0.0f, 1.0f, j + 1.0f, 9u );
		}
		sim_step( 0, 0u, 0u, 0u );
	}
}

// Launch, put the colliders `gap` metres in front of the nose (x offsets are
// relative to it) and record what happens for `ticks`.
static Crash crash( float speed, const SimWorldCollider* cols, uint32_t count, int ticks )
{
	Crash c = { 0 };
	const SimStateV1* s = sim_state();
	sim_register_colliders( 0, 0u );
	sim_reset();
	launch( speed );
	static SimWorldCollider placed[SIM_MAX_WORLD_COLLIDERS];
	float nose = s->pos[0] + 2.2f + 0.5f + speed * 0.02f;
	for ( uint32_t i = 0; i < count; ++i )
	{
		placed[i] = cols[i];
		placed[i].pos[0] += nose;
		placed[i].pos[2] += s->pos[2];
	}
	sim_register_colliders( (sim_ptr_t)placed, count );

	float dv[4096];
	int n = 0, hit = -1;
	float prev[3] = { s->lin_vel[0], s->lin_vel[1], s->lin_vel[2] };
	for ( int t = 0; t < ticks; ++t )
	{
		sim_step( 0, 0u, 0u, 0u );
		const SimImpactEvent* ev = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
		for ( uint32_t k = 0; k < sim_impact_count(); ++k )
		{
			if ( ev[k].flags & SIM_IMPACT_REMOTE )
			{
				continue;
			}
			if ( hit < 0 )
			{
				hit = t;
				c.v_in = prev[0];
				c.first_flags = ev[k].flags;
				c.first_speed = ev[k].approach_speed;
			}
			c.events++;
			c.broken_events += ev[k].collider_id == 1u && ( ev[k].flags & SIM_IMPACT_BROKEN ) != 0u;
		}
		float dx = s->lin_vel[0] - prev[0], dy = s->lin_vel[1] - prev[1], dz = s->lin_vel[2] - prev[2];
		if ( hit >= 0 && n < 4096 )
		{
			dv[n++] = sqrtf( dx * dx + dy * dy + dz * dz );
			c.rebound = fmaxf( c.rebound, -s->lin_vel[0] );
			c.max_y = fmaxf( c.max_y, s->pos[1] );
			c.v_100 = t == hit + 40 ? planar( s ) : c.v_100;
		}
		c.max_x = fmaxf( c.max_x, s->pos[0] + 2.2f - nose );
		memcpy( prev, s->lin_vel, sizeof( prev ) );
	}
	for ( int i = 0; i + 4 <= n; ++i )
	{
		c.g10 = fmaxf( c.g10, ( dv[i] + dv[i + 1] + dv[i + 2] + dv[i + 3] ) / ( 4.0f * TICK * 9.81f ) );
	}
	// How far the hull still reaches past the wall's face, whichever way it has turned.
	const float* q = s->quat;
	float ahead = fabsf( 2.0f * ( q[0] * q[2] + q[3] * q[1] ) ), across = fabsf( 1.0f - 2.0f * ( q[1] * q[1] + q[2] * q[2] ) );
	c.end_x = s->pos[0] + 2.2f * ahead + 0.95f * across - nose;
	c.damage = sim_damage( 0u );
	c.hash = state_hash();
	return c;
}

static SimWorldCollider box( uint32_t id, uint16_t kind, uint16_t material, float hx, float hy, float hz )
{
	SimWorldCollider c = { 0 };
	c.id = id;
	c.kind = kind;
	c.material = material;
	c.pos[0] = hx;
	c.pos[1] = hy + 0.02f;
	c.half[0] = hx;
	c.half[1] = hy;
	c.half[2] = hz;
	return c;
}

static SimWorldCollider movable( uint32_t id, uint16_t material, float hx, float hy, float hz, float mass,
								 float break_speed, float deform )
{
	SimWorldCollider c = box( id, SIM_COLLIDER_MOVABLE, material, hx, hy, hz );
	c.mass = mass;
	c.break_speed = break_speed;
	c.deform_max = deform;
	return c;
}

static SimWorldCollider wall( uint16_t kind )
{
	int tyre = kind == SIM_COLLIDER_TIRE_STACK, rail = kind == SIM_COLLIDER_ARMCO_RAIL;
	SimWorldCollider c = box( 1u, kind, tyre ? SIM_MAT_RUBBER : ( rail ? SIM_MAT_STEEL : SIM_MAT_CONCRETE ),
							  tyre ? 1.1f : ( rail ? 0.2f : 0.28f ), tyre ? 0.55f : ( rail ? 0.62f : 1.0f ), 12.0f );
	c.deform_max = tyre ? 0.35f : ( rail ? 0.42f : 0.0f );
	return c;
}

static const SimMovedObject* moved( void )
{
	return (const SimMovedObject*)(uintptr_t)sim_moved_ptr();
}

// ---------------------------------------------------------------------------
// Barriers: no one-tick stop, damage that keeps rising, graze < head-on
// ---------------------------------------------------------------------------
static void test_barriers( void )
{
	const uint16_t kinds[3] = { SIM_COLLIDER_CONCRETE_WALL, SIM_COLLIDER_ARMCO_RAIL, SIM_COLLIDER_TIRE_STACK };
	const char* names[3] = { "concrete", "armco", "tyres" };
	Crash r[3][4];
	const float speeds[4] = { 15.0f, 30.0f, 50.0f, 70.0f };
	for ( int k = 0; k < 3; ++k )
	{
		SimWorldCollider w = wall( kinds[k] );
		for ( int v = 0; v < 4; ++v )
		{
			r[k][v] = crash( speeds[v], &w, 1u, 800 );
			printf( "%-8s %4.1f m/s: %5.1f g over 10 ms, rebound %.2f, damage %.3f, max y %.2f, into it %.2f m, ends %.2f\n",
					names[k], (double)r[k][v].v_in, (double)r[k][v].g10, (double)r[k][v].rebound,
					(double)r[k][v].damage, (double)r[k][v].max_y, (double)r[k][v].max_x, (double)r[k][v].end_x );
		}
	}
	CHECK( r[0][0].g10 > 35.0f && r[0][0].g10 < 80.0f, "concrete at 15 m/s: 35 to 80 g" );
	CHECK( r[0][1].g10 > 50.0f && r[0][1].g10 < 95.0f, "concrete at 30 m/s: 50 to 95 g" );
	int below = 1, rising = 1, soft = 1, stopped = 1, level = 1, parked = 1;
	for ( int k = 0; k < 3; ++k )
	{
		below &= r[k][2].g10 < 150.0f;
		for ( int v = 0; v < 4; ++v )
		{
			rising &= v == 0 || r[k][v].damage > r[k][v - 1].damage + 0.05f;
			stopped &= r[k][v].max_x < ( k == 2 ? 3.6f : 2.6f ) && r[k][v].rebound < 4.0f;
			parked &= r[k][v].end_x < 0.8f;
			level &= r[k][v].max_y < 1.3f;
			soft &= k == 0 || ( r[k][v].g10 < r[k - 1][v].g10 && r[k][v].damage < r[k - 1][v].damage );
		}
	}
	CHECK( below, "every barrier stays under 150 g at 50 m/s" );
	CHECK( rising, "damage keeps rising from 15 to 70 m/s" );
	CHECK( soft, "tyres are softer than armco, armco softer than concrete" );
	CHECK( stopped, "a barrier always stops the car and never throws it back faster than 4 m/s" );
	CHECK( parked, "and the wreck does not stay buried in it" );
	CHECK( level, "a head-on hit does not launch the car" );

	// Perimeter Armco with a catch mesh in front of the seats.
	// The posts can fold, but the cabin must stay on the approach side of an intact fence.
	SimWorldCollider fence = wall( SIM_COLLIDER_ARMCO_RAIL );
	fence.half[1] = 1.66f;
	fence.pos[1] = fence.half[1];
	fence.deform_max = 0.80f;
	Crash fast = crash( 90.0f, &fence, 1u, 800 );
	printf( "catch mesh %.1f m/s: %.1f g over 10 ms, nose %.2f m, rebound %.2f\n",
			(double)fast.v_in, (double)fast.g10, (double)fast.max_x, (double)fast.rebound );
	CHECK( fast.v_in > 85.0f && fast.max_x < 2.2f + fence.half[0], "the cabin cannot cross the rail during crush" );
	CHECK( fast.rebound < 4.0f && fast.end_x < 0.9f, "the cabin is not thrown back or left in the mesh" );
	CHECK( fast.hash == crash( 90.0f, &fence, 1u, 800 ).hash, "high-energy containment replays exactly" );

	// The same speed at 15 degrees.
	SimWorldCollider w = wall( SIM_COLLIDER_CONCRETE_WALL );
	const float a = 75.0f * 0.0174532925f; // the wall's normal, turned from the car's path
	w.yaw = a;
	w.half[2] = 40.0f;
	w.pos[0] = 0.0f;
	w.pos[2] = -( 0.28f + 2.2f * cosf( a ) + 0.95f * sinf( a ) + 0.3f ) / sinf( a );
	Crash g = crash( 30.0f, &w, 1u, 400 );
	printf( "graze at %.1f m/s: closing %.1f, damage %.3f, speed after %.1f\n", (double)g.v_in, (double)g.first_speed,
			(double)g.damage, (double)g.v_100 );
	CHECK( g.events > 0u && g.first_speed < 12.0f, "the graze touches the wall at a small closing speed" );
	CHECK( g.damage < 0.35f * r[0][1].damage, "a 15 degree graze costs far less than a head-on" );
	CHECK( g.v_100 > 0.75f * g.v_in, "a graze keeps most of the speed" );
}

// ---------------------------------------------------------------------------
// MOVABLE
// ---------------------------------------------------------------------------
static void test_movable_momentum( void )
{
	SimWorldCollider van = movable( 1u, SIM_MAT_STEEL, 1.1f, 1.1f, 2.6f, 2400.0f, 4.0f, 0.4f );
	Crash slow = crash( 3.0f, &van, 1u, 800 );
	CHECK( slow.events > 0u && slow.broken_events == 0u && sim_moved_count() == 0u,
		   "a light hit leaves a movable solid and in place" );
	CHECK( sim_collider_broken( 1u ) == 0u && slow.max_x < 0.1f, "and it stops the car like a wall" );

	Crash c = crash( 20.0f, &van, 1u, 60 );
	CHECK( sim_moved_count() == 1u && c.broken_events == 1u, "a hard hit dislodges it and reports BROKEN once" );
	const SimMovedObject* m = moved();
	float before = CAR_MASS * c.v_in;
	float after = CAR_MASS * sim_state()->lin_vel[0] + 2400.0f * m[0].vel[0];
	printf( "momentum %.0f -> %.0f N s, van %.2f m/s, car %.2f m/s\n", (double)before, (double)after,
			(double)m[0].vel[0], (double)sim_state()->lin_vel[0] );
	CHECK( after > 0.86f * before && after < 1.02f * before, "momentum is shared, less friction with the ground" );
	CHECK( m[0].id == 1u && ( m[0].flags & SIM_MOVED_AWAKE ) != 0u, "the record carries id and awake flag" );
	CHECK( sim_collider_broken( 1u ) == 1u, "sim_collider_broken reports a displaced movable" );

	float from = m[0].pos[0];
	for ( int t = 0; t < 4000; ++t )
	{
		sim_step( 0, 0u, 0u, 0u );
	}
	CHECK( ( m[0].flags & SIM_MOVED_AWAKE ) == 0u && m[0].vel[0] == 0.0f, "it comes to rest and is solid again" );
	CHECK( m[0].pos[0] > from && m[0].pos[1] > 0.5f && m[0].pos[1] < 1.6f, "it lies on the ground further on" );
	float rest = m[0].pos[0];

	// Hit it a second time where it lies.
	launch( 12.0f );
	uint32_t again = 0u;
	for ( int t = 0; t < 1600; ++t )
	{
		sim_step( 0, 0u, 0u, 0u );
		const SimImpactEvent* ev = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
		for ( uint32_t k = 0; k < sim_impact_count(); ++k )
		{
			again += ev[k].collider_id == 1u && ( ev[k].flags & SIM_IMPACT_BROKEN ) != 0u;
		}
	}
	CHECK( m[0].pos[0] > rest + 0.3f && sim_moved_count() == 1u, "a second hit moves it on, same record" );
	CHECK( again == 0u, "BROKEN is not reported again" );

	sim_reset();
	CHECK( sim_moved_count() == 0u && sim_collider_broken( 1u ) == 0u, "sim_reset puts it back" );
}

static void test_movable_light_and_heavy( void )
{
	SimWorldCollider chair = movable( 1u, SIM_MAT_PLASTIC, 0.3f, 0.42f, 0.3f, 5.0f, 0.8f, 0.05f );
	SimWorldCollider rv = movable( 1u, SIM_MAT_STEEL, 1.32f, 1.65f, 4.35f, 4500.0f, 4.0f, 0.45f );
	SimWorldCollider w = wall( SIM_COLLIDER_CONCRETE_WALL );
	Crash a = crash( 30.0f, &chair, 1u, 400 );
	Crash b = crash( 30.0f, &rv, 1u, 400 );
	Crash d = crash( 30.0f, &w, 1u, 400 );
	printf( "30 m/s damage: chair %.3f, motorhome %.3f, concrete %.3f\n", (double)a.damage, (double)b.damage,
			(double)d.damage );
	CHECK( a.damage < 0.01f && a.v_100 > 0.95f * a.v_in, "a chair costs nothing" );
	CHECK( b.damage > 0.2f && b.damage < d.damage, "a motorhome costs a lot, but less than concrete" );
	CHECK( b.g10 < 0.95f * d.g10 && b.v_100 > 1.0f, "and it gives way instead of stopping the car dead" );
	CHECK( a.max_y < 1.3f && b.max_y < 1.3f, "neither launches the car" );
}

static void test_no_tunnelling( void )
{
	SimWorldCollider thin = movable( 1u, SIM_MAT_STEEL, 0.03f, 0.55f, 1.2f, 60.0f, 4.0f, 0.05f );
	Crash p = crash( 80.0f, &thin, 1u, 200 );
	CHECK( p.v_in > 78.0f && sim_moved_count() == 1u, "a 6 cm panel is hit at 80 m/s" );
	CHECK( moved()[0].vel[0] > 20.0f, "and carried along, not passed through" );

	SimWorldCollider w = wall( SIM_COLLIDER_CONCRETE_WALL );
	w.half[0] = 0.05f;
	w.pos[0] = 0.05f;
	Crash c = crash( 80.0f, &w, 1u, 400 );
	CHECK( c.v_in > 78.0f && c.max_x < 2.3f, "a 10 cm wall stops the car at 80 m/s" );

	// A loose object must not pass a wall either.
	SimWorldCollider two[2] = { movable( 1u, SIM_MAT_WOOD, 0.8f, 0.4f, 0.9f, 45.0f, 1.5f, 0.1f ),
								wall( SIM_COLLIDER_CONCRETE_WALL ) };
	two[1].id = 2u;
	two[1].pos[0] = 9.0f;
	two[1].pos[1] = two[1].half[1] = 8.0f; // too high to fly over
	crash( 60.0f, two, 2u, 1600 );
	const SimMovedObject* m = moved();
	float wall_x = sim_state()->pos[0] + 2.2f;
	printf( "table at %.2f, car nose at the wall %.2f\n", (double)m[0].pos[0], (double)wall_x );
	CHECK( sim_moved_count() == 1u && m[0].pos[0] < wall_x + 0.3f, "a flung table stays on this side of the wall" );
}

static uint32_t build_pile( SimWorldCollider* cols )
{
	uint32_t n = 0u;
	for ( int row = 0; row < 9; ++row )
	{
		for ( int k = -3; k <= 3; ++k )
		{
			SimWorldCollider c = ( row + k ) & 1 ? movable( n + 1u, SIM_MAT_PLASTIC, 0.3f, 0.42f, 0.3f, 6.0f, 0.8f, 0.05f )
												 : movable( n + 1u, SIM_MAT_WOOD, 0.45f, 0.38f, 0.45f, 40.0f, 1.5f, 0.1f );
			c.pos[0] = 0.5f + 1.3f * (float)row;
			c.pos[2] = 0.95f * (float)k;
			c.yaw = 0.3f * (float)( row * 7 + k );
			cols[n++] = c;
		}
	}
	cols[n] = movable( n + 1u, SIM_MAT_STEEL, 1.1f, 1.1f, 2.6f, 2400.0f, 3.0f, 0.4f );
	cols[n].pos[0] = 14.5f;
	n++;
	cols[n] = box( n + 1u, SIM_COLLIDER_BREAKABLE_POST, SIM_MAT_STEEL, 0.2f, 1.2f, 0.2f );
	cols[n].mass = 65.0f;
	cols[n].break_speed = 9.0f;
	cols[n].pos[0] = 13.0f;
	n++;
	return n;
}

static void test_pile_limits_and_determinism( void )
{
	static SimWorldCollider cols[96];
	uint32_t n = build_pile( cols );
	const SimStateV1* s = sim_state();
	uint64_t car[3], objects[3];
	uint32_t most = 0u, remote = 0u;
	int finite = 1;
	for ( int run = 0; run < 3; ++run )
	{
		if ( run < 2 )
		{
			crash( 40.0f, cols, n, 0 );
		}
		else
		{
			// Same scene once more after a reset in the middle of it.
			for ( int t = 0; t < 77; ++t )
			{
				sim_step( 0, 0u, 0u, 0u );
			}
			sim_reset();
			CHECK( sim_moved_count() == 0u, "reset in the middle of a pile-up restores everything" );
			crash( 40.0f, cols, n, 0 );
		}
		for ( int t = 0; t < 6000; ++t )
		{
			sim_step( 0, 0u, 0u, 0u );
			uint32_t awake = 0u;
			const SimMovedObject* m = moved();
			for ( uint32_t i = 0; i < sim_moved_count(); ++i )
			{
				awake += m[i].flags & SIM_MOVED_AWAKE;
				finite &= isfinite( m[i].pos[0] ) && isfinite( m[i].quat[3] ) && fabsf( m[i].pos[1] ) < 40.0f;
			}
			most = awake > most ? awake : most;
			const SimImpactEvent* ev = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
			for ( uint32_t k = 0; k < sim_impact_count(); ++k )
			{
				remote += ( ev[k].flags & SIM_IMPACT_REMOTE ) != 0u;
			}
		}
		car[run] = state_hash();
		objects[run] = moved_hash();
	}
	uint32_t awake = 0u;
	for ( uint32_t i = 0; i < sim_moved_count(); ++i )
	{
		awake += moved()[i].flags & SIM_MOVED_AWAKE;
	}
	printf( "pile of %u: %u moved, at most %u awake, %u knocked over by others, car y %.2f\n", n, sim_moved_count(), most,
			remote / 3u, (double)s->pos[1] );
	CHECK( sim_moved_count() > 20u && remote > 0u, "objects knock each other over" );
	CHECK( most <= 32u, "never more than 32 loose at a time" );
	CHECK( finite, "every pose stays finite and near the ground" );
	CHECK( awake == 0u, "everything has come to rest after 15 s" );
	CHECK( car[0] == car[1] && objects[0] == objects[1], "two runs are bit-identical, car and objects" );
	CHECK( car[0] == car[2] && objects[0] == objects[2], "and so is a run after a reset in mid-crash" );
}

static void test_grid_pose_restores( void )
{
	SimWorldCollider t = movable( 1u, SIM_MAT_WOOD, 0.8f, 0.4f, 0.9f, 45.0f, 1.5f, 0.1f );
	crash( 20.0f, &t, 1u, 200 );
	CHECK( sim_moved_count() == 1u, "the table has moved" );
	uint64_t moved = moved_hash();
	CHECK( sim_rejoin( 0 ) && sim_moved_count() == 1u && moved_hash() == moved, "recovery leaves the table where it fell" );
	sim_set_grid_pose( 0.0f, 0.85f, 400.0f, 1.5707963f );
	CHECK( sim_moved_count() == 0u && sim_collider_broken( 1u ) == 0u, "sim_set_grid_pose puts it back" );
	crash( 20.0f, &t, 1u, 200 );
	CHECK( sim_moved_count() == 1u, "and it can be hit again there" );
}

static void test_rejoin_stint( void )
{
	sim_register_colliders( 0, 0u );
	sim_reset();
	sim_set_wear( 2.0f );
	sim_set_compound( SIM_COMPOUND_SOFT );
	CHECK( sim_set_setup( 2, 3, -1 ), "custom grid setup" );
	launch( 25.0f );
	for ( int t = 0; t < 320; ++t )
	{
		sim_step( 0, 50000u, 0u, SIM_FLAG_BOOST );
	}
	for ( int t = 0; t < 220; ++t )
	{
		sim_step( 4200, 0u, 65535u, 0u );
	}
	// Heavy braking can top the store up again. Deploy after harvesting
	// so a reset of either account is observable independently.
	for ( int t = 0; t < 200; ++t )
	{
		sim_step( 0, 50000u, 0u, SIM_FLAG_BOOST );
	}
	const SimStateV1* s = sim_state();
	const SimStateV1 before = *s;
	float charge = sim_energy(), harvest = sim_harvested();
	float wear[4], flat[4], tread[4], core[4], rotor[4];
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		wear[i] = sim_tire_wear( i );
		flat[i] = sim_tire_flat( i );
		tread[i] = sim_tire_temp( i );
		core[i] = sim_tire_core( i );
		rotor[i] = sim_brake_temp( i );
	}
	CHECK( charge < 1.0f, "fixture spent energy" );
	CHECK( harvest > 0.0f, "fixture recovered energy" );
	CHECK( wear[0] > 0.0f && wear[0] != wear[1] && wear[2] != wear[3] &&
		   flat[0] + flat[1] + flat[2] + flat[3] > 0.0f, "asymmetric wear and a locked wheel" );
	// A collision can leave several ticks of impulses queued at the old pose.
	sim_apply_car_contact( s->pos[0] + 2.0f, s->pos[1], s->pos[2], -1, 0, 0, 20.0f, 12000.0f, 9u );
	CHECK( sim_impact_count() > 0 && sim_damage( 0 ) > 0, "fixture includes a real damage event" );
	CHECK( !sim_rejoin_pose( -1 ) && !sim_rejoin( 2 ) && sim_damage( 0 ) > 0, "invalid lift cannot repair the car" );
	const float* p = (const float*)sim_rejoin_pose( 1 );
	CHECK( p != NULL, "preview far edge" );
	const float far_x = p[0], far_z = p[2];
	p = (const float*)sim_rejoin_pose( 0 );
	CHECK( p != NULL && hypotf( p[0] - far_x, p[2] - far_z ) > 5.0f, "distinct traffic checks at both edges" );
	CHECK( s->pos[0] == before.pos[0] && s->pos[2] == before.pos[2] && sim_damage( 0 ) > 0,
		   "preview does not move or repair the car" );
	CHECK( sim_rejoin( 0 ) == 1 && sim_damage( 0 ) == 0 && sim_impact_count() == 0, "marshals repair crash damage" );
	CHECK( s->pos[0] == p[0] && s->pos[1] == p[1] && s->pos[2] == p[2] && s->lap_progress == before.lap_progress,
		   "checked position exactly, no timing jump" );
	CHECK( s->tick == before.tick && s->checkpoint_mask == before.checkpoint_mask && s->lap_progress > 0 &&
		   fabsf( s->lap_progress - before.lap_progress ) < 0.001f && !sim_set_setup( 0, 0, 0 ),
		   "rejoin stays at the same station and time, after setup closed" );
	CHECK( sim_energy() == charge && sim_harvested() == harvest && sim_boost() == 0 && sim_brake_pressure() == 0 &&
		   s->speed == 0 && sim_gear() == 1, "energy history persists but commands and velocity do not" );
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		const SimWheelStateV1* w = &s->wheels[i];
		CHECK( wear[i] == sim_tire_wear( i ) && flat[i] == sim_tire_flat( i ) && tread[i] == sim_tire_temp( i ) &&
			   core[i] == sim_tire_core( i ) && rotor[i] == sim_brake_temp( i ), "same tyre and thermal history" );
		CHECK( sim_wheel_omega( i ) == 0 && !sim_wheel_contact( i ) && sim_tire_load( i ) == 0 &&
			   sim_tire_fx( i ) == 0 && sim_tire_fy( i ) == 0 && w->slip_ratio == 0 && w->slip_angle == 0 &&
			   fabsf( w->pos[2] - s->pos[2] ) < 2.0f && w->pos[1] < s->pos[1], "unloaded hub at the recovered car" );
	}
	sim_step( 0, 0u, 0u, 0u );
	CHECK( s->tick == before.tick + 1 && planar( s ) < 0.01f, "no old impact pulse after rejoin" );
	sim_pit_repair();
	for ( uint32_t i = 0; i < 4u; ++i )
	{
		CHECK( sim_tire_wear( i ) == 0 && sim_tire_flat( i ) == 0 && sim_tire_temp( i ) == 85.0f &&
			   sim_tire_core( i ) == 82.0f && sim_brake_temp( i ) == 250.0f, "service replaces tyres" );
	}
	sim_set_grid_pose( 0.0f, 0.85f, 400.0f, 1.5707963f );
	CHECK( s->tick == 0 && sim_energy() == 1.0f && sim_harvested() == 0 && sim_tire_temp( 0 ) == 70.0f &&
		   sim_brake_temp( 0 ) == 150.0f, "new grid still starts fresh" );
	sim_set_wear( 0.0f );
	sim_set_compound( SIM_COMPOUND_MEDIUM );
}

// Throw the rolling car up at `up` m/s and set it turning, nose up > 0. Pairs of
// opposite rubs cancel along the road, so only their small vertical part is left.
static void toss( float up, float pitch_rate )
{
	const SimStateV1* s = sim_state();
	for ( int k = 0; k < 24; ++k )
	{
		for ( int end = -1; end <= 1; end += 2 )
		{
			float j = CAR_MASS * up / ( 24.0f * 2.0f * 2.0f * 0.177f );
			float turn = (float)end * pitch_rate * 905.0f / ( 24.0f * 2.0f * 2.0f * 0.99f * 0.177f );
			for ( int dir = -1; dir <= 1; dir += 2 )
			{
				float x = s->pos[0] + 2.2f * (float)end;
				float push = j + turn;
				sim_apply_car_contact( x, s->pos[1], s->pos[2], (float)dir, push > 0.0f ? 0.18f : -0.18f, 0.0f, 1.0f,
									   fabsf( push ), 9u );
			}
		}
	}
}

// Sine of the nose's angle above the horizon.
static float nose_up( const SimStateV1* s )
{
	const float* q = s->quat;
	return 2.0f * ( q[1] * q[2] - q[3] * q[0] );
}

static void test_airborne_hits( void )
{
	const SimStateV1* s = sim_state();

	// Off a bank with the nose up, floor onto the top of a rail: no ramp.
	sim_register_colliders( 0, 0u );
	sim_reset();
	launch( 30.0f );
	toss( 6.0f, -0.80f );
	SimWorldCollider rail = wall( SIM_COLLIDER_ARMCO_RAIL );
	rail.half[1] = 0.62f;
	rail.pos[0] = s->pos[0] + 21.0f;
	rail.pos[1] = 0.62f;
	rail.pos[2] = s->pos[2];
	sim_register_colliders( (sim_ptr_t)&rail, 1u );
	int hit = -1;
	float y_hit = 0.0f, climb = 0.0f, rise = 0.0f, nose = 0.0f;
	for ( int t = 0; t < 1000; ++t )
	{
		sim_step( 0, 0u, 0u, 0u );
		if ( hit < 0 && sim_impact_count() > 0u )
		{
			const SimImpactEvent* ev = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
			CHECK( ev->collider_kind == SIM_COLLIDER_ARMCO_RAIL && ev->world_normal[1] > 0.9f, "the floor meets the top of the rail" );
			hit = t;
			y_hit = s->pos[1];
			nose = nose_up( s );
		}
		if ( hit >= 0 && t < hit + 200 )
		{
			climb = fmaxf( climb, s->lin_vel[1] );
			rise = fmaxf( rise, s->pos[1] - y_hit );
		}
	}
	printf( "    floor on a rail: nose %.1f deg, climbs at %.1f m/s, rises %.2f m\n", (double)( asinf( nose ) * 57.3f ),
			(double)climb, (double)rise );
	CHECK( hit >= 0 && nose > 0.05f, "it came down on it with the nose up" );
	CHECK( climb < 2.5f && rise < 0.8f, "a rail under the floor does not launch the car" );

	// Nose down into a wall: it stops there and does not somersault over it.
	sim_register_colliders( 0, 0u );
	sim_reset();
	launch( 15.0f );
	toss( 5.5f, -1.9f );
	SimWorldCollider block = wall( SIM_COLLIDER_CONCRETE_WALL );
	block.half[1] = 3.0f;
	block.pos[0] = s->pos[0] + 15.0f * 0.95f + 2.2f;
	block.pos[1] = 3.0f;
	block.pos[2] = s->pos[2];
	sim_register_colliders( (sim_ptr_t)&block, 1u );
	hit = -1;
	float lowest = 0.0f;
	for ( int t = 0; t < 1000; ++t )
	{
		sim_step( 0, 0u, 0u, 0u );
		if ( hit < 0 && sim_impact_count() > 0u )
		{
			hit = t;
			nose = nose_up( s );
			lowest = nose;
		}
		lowest = hit >= 0 ? fminf( lowest, nose_up( s ) ) : lowest;
	}
	printf( "    nose down into a wall: %.1f deg at the hit, lowest %.1f deg\n", (double)( asinf( nose ) * 57.3f ),
			(double)( asinf( lowest ) * 57.3f ) );
	CHECK( hit >= 0 && nose < -0.2f, "it hit the wall with the nose down" );
	CHECK( lowest > nose - 0.05f, "the wall does not trip the car over its nose" );
}

// Metres driven in 5 s of full throttle from standstill with something 5 cm in front of the nose.
static uint32_t g_knocked;
static float drive_off( const SimWorldCollider* thing )
{
	g_knocked = 0u;
	const SimStateV1* s = sim_state();
	sim_register_colliders( 0, 0u );
	sim_reset();
	for ( int t = 0; t < 200; ++t )
	{
		sim_step( 0, 0u, 0u, 0u );
	}
	float from = s->pos[0];
	if ( thing != NULL )
	{
		SimWorldCollider placed = *thing;
		placed.pos[0] += from + 2.2f + 0.05f;
		placed.pos[2] += s->pos[2];
		sim_register_colliders( (sim_ptr_t)&placed, 1u );
	}
	for ( int t = 0; t < 2000; ++t )
	{
		sim_step( 0, 65535u, 0u, 0u );
		const SimImpactEvent* ev = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
		for ( uint32_t k = 0; k < sim_impact_count(); ++k )
		{
			if ( ( ev[k].flags & SIM_IMPACT_BROKEN ) != 0u )
			{
				++g_knocked;
				const float* vel = moved()[0].vel;
				float speed = sqrtf( vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2] );
				printf( "    nudge %.0f kg at %.3f m/s: %.3f N s, object %.3f m/s\n", (double)thing->mass,
						(double)ev[k].approach_speed, (double)ev[k].impulse, (double)speed );
				// No rebound on a gentle push. The vertical wedge and ground
				// can affect the resultant speed but not the logged normal impulse.
				float limit = thing->mass * ev[k].approach_speed;
				CHECK( ev[k].impulse <= limit + 0.001f, "nudge uses released object mass" );
				CHECK( speed <= 1.1f * ev[k].approach_speed + 0.03f, "nudge does not launch a loose object" );
			}
		}
	}
	return s->pos[0] - from;
}

static void test_leaning_on_things( void )
{
	SimWorldCollider chair = movable( 1u, SIM_MAT_STEEL, 0.3f, 0.45f, 0.3f, 5.0f, 2.0f, 0.5f );
	SimWorldCollider table = movable( 1u, SIM_MAT_STEEL, 0.4f, 0.4f, 0.9f, 60.0f, 2.0f, 0.5f );
	SimWorldCollider van = movable( 1u, SIM_MAT_STEEL, 1.1f, 1.1f, 2.6f, 2400.0f, 4.0f, 0.4f );
	float open = drive_off( NULL ), past_chair = drive_off( &chair );
	CHECK( g_knocked == 1u, "the chair reports BROKEN once" );
	float past_table = drive_off( &table );
	CHECK( g_knocked == 1u, "so does the table" );
	// Neighbouring contact ticks and both sides of the nose exercise the
	// off-centre inertia term. drive_off checks each release impulse.
	for ( int side = -1; side <= 1; side += 2 )
	{
		for ( int gap = 2; gap <= 3; ++gap )
		{
			SimWorldCollider edge = table;
			edge.pos[0] += 0.01f * (float)gap;
			edge.pos[2] += 0.32f * (float)side;
			drive_off( &edge );
			CHECK( g_knocked == 1u, "one release per off-centre nudge" );
		}
	}
	float at_van = drive_off( &van );
	printf( "driving off: open %.1f m, chair %.1f m, table %.1f m, van %.1f m\n", (double)open, (double)past_chair,
			(double)past_table, (double)at_van );
	CHECK( open > 40.0f && past_chair > 0.8f * open && past_table > 0.6f * open, "a slow push shoves light things aside" );
	CHECK( at_van < 0.5f, "a van needs a real hit" );
}

int main( void )
{
	size_t blob_len = 0;
	uint8_t* blob = make_test_track_ex( &blob_len, 600.0f, 400.0f, 1024u, 14.0f, 14.0f );
	if ( blob == NULL || sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) != 0 )
	{
		fprintf( stderr, "test track failed\n" );
		return 1;
	}
	test_barriers();
	test_movable_momentum();
	test_movable_light_and_heavy();
	test_leaning_on_things();
	test_no_tunnelling();
	test_pile_limits_and_determinism();
	test_grid_pose_restores();
	test_rejoin_stint();
	test_airborne_hits();
	free( blob );
	if ( g_failures != 0 )
	{
		fprintf( stderr, "test_crash: %d failures\n", g_failures );
		return 1;
	}
	printf( "test_crash PASS\n" );
	return 0;
}
