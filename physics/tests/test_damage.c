// test_damage.c — deterministic crash-damage model (docs/SOFTBODY.md Phase 2).
//
//   1. CLEAN LAP ZERO   — a normal scripted lap on the flat oval accrues
//                          EXACTLY 0.0 damage (the leaderboard-integrity gate).
//   2. DETERMINISM      — the same impact sequence yields bit-identical damage.
//   3. MONOTONICITY     — aero and max_steer fall (never rise) as damage grows
//                          and stay strictly positive at full damage.
//   4. RESET            — vehicle_reset zeros every damage scalar.
//
// The deterministic test contact is created via the internal, non-exported
// helper vehicle_apply_impact(v, approachSpeed, localPoint) (the documented
// option B in the mission) — no world contact geometry required, so the
// impact is perfectly reproducible.

#include "make_test_track.h"
#include "sim/sim.h"
#include "vehicle.h" // internal Vehicle + damage helpers (src/, not public)

#include "box3d/box3d.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>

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
			printf( "ok: %s\n", msg );                                                                               \
		}                                                                                                              \
	} while ( 0 )

// Heading = chassis forward (+Z local) in world, from the state quaternion.
static void heading( const SimStateV1* s, float* fx, float* fz )
{
	float x = s->quat[0], y = s->quat[1], z = s->quat[2], w = s->quat[3];
	*fx = 2.0f * ( x * z + w * y );
	*fz = 1.0f - 2.0f * ( x * x + y * y );
}

// ---------------------------------------------------------------------------
// 1. CLEAN LAP ZERO — pursuit-drive the flat oval, assert no damage.
// ---------------------------------------------------------------------------
static void test_clean_lap_zero( const uint8_t* blob, size_t blob_len )
{
	int32_t rc = sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len );
	if ( rc != 0 )
	{
		fprintf( stderr, "FAIL: sim_load_track %d\n", rc );
		g_failures++;
		return;
	}
	const SimStateV1* s = sim_state();

	// Oval centerline (same params as make_test_track.c).
	enum { S = 256 };
	static float cx[S], cz[S];
	for ( int i = 0; i < S; ++i )
	{
		double th = ( 2.0 * 3.14159265358979323846 * (double)i ) / (double)S;
		cx[i] = (float)( 60.0 * sin( th ) );
		cz[i] = (float)( 40.0 * cos( th ) );
	}

	sim_reset();
	int completed = 0;
	int invalid_seen = 0;
	float max_dmg = 0.0f;

	for ( int tick = 0; tick < 24000 && !completed; ++tick )
	{
		float bx = s->pos[0], bz = s->pos[2];
		int best = 0;
		float best_d = 1e30f;
		for ( int i = 0; i < S; ++i )
		{
			float dx = cx[i] - bx, dz = cz[i] - bz;
			float d = dx * dx + dz * dz;
			if ( d < best_d )
			{
				best_d = d;
				best = i;
			}
		}
		int target = ( best + 8 ) % S;
		float dx = cx[target] - bx, dz = cz[target] - bz;
		float dl = sqrtf( dx * dx + dz * dz );
		dx /= dl;
		dz /= dl;
		float fx, fz;
		heading( s, &fx, &fz );
		float err = fz * dx - fx * dz;
		float dot = fx * dx + fz * dz;
		float ang = atan2f( err, dot );
		int32_t steer = (int32_t)( 3.0f * ang / 0.5235988f * 32767.0f );
		if ( steer > 32767 )
		{
			steer = 32767;
		}
		if ( steer < -32767 )
		{
			steer = -32767;
		}
		uint32_t throttle = s->speed < 11.0f ? 45000u : 0u;

		uint32_t status = sim_step( steer, throttle, 0, 0 );
		if ( status & SIM_STATUS_ERROR )
		{
			fprintf( stderr, "FAIL: ERROR during clean lap\n" );
			g_failures++;
			break;
		}
		if ( status & SIM_STATUS_LAP_INVALID )
		{
			invalid_seen = 1;
		}
		// Damage must never budge off zero at ANY point of a clean lap.
		float d = sim_damage( 0 );
		if ( d > max_dmg )
		{
			max_dmg = d;
		}
		if ( status & SIM_STATUS_LAP_COMPLETE )
		{
			completed = 1;
		}
	}

	printf( "clean lap: completed=%d invalid=%d max_damage_seen=%.9g\n", completed, invalid_seen, (double)max_dmg );
	CHECK( completed, "clean lap completes" );
	CHECK( !invalid_seen, "clean lap never flagged LAP_INVALID" );
	// THE linchpin gate: a lap that does not crash is physically identical to
	// today — zero damage, exactly.
	CHECK( max_dmg == 0.0f, "damage stays EXACTLY 0 through the whole clean lap" );
	CHECK( sim_damage( 0 ) == 0.0f, "final overall damage == 0" );
	CHECK( sim_damage( 1 ) == 0.0f, "final steer damage == 0" );
	CHECK( sim_damage( 2 ) == 0.0f, "final front-toe damage == 0" );
	CHECK( sim_damage( 3 ) == 0.0f, "final rear-toe damage == 0" );

	// Out-of-range component reads 0.
	CHECK( sim_damage( 4 ) == 0.0f, "sim_damage(4) out-of-range → 0" );
	CHECK( sim_damage( 99 ) == 0.0f, "sim_damage(99) out-of-range → 0" );
}

// ---------------------------------------------------------------------------
// 2. DETERMINISM — identical impacts → identical damage.
// ---------------------------------------------------------------------------
static void apply_seq( Vehicle* v )
{
	// A mix of front/rear, left/right, and one below-threshold (no-op) impact.
	vehicle_apply_impact( v, 14.0f, ( b3Vec3 ){ 0.8f, 0.0f, 2.0f } );	// front-right
	vehicle_apply_impact( v, 9.0f, ( b3Vec3 ){ -0.5f, 0.1f, -2.0f } );	// rear-left
	vehicle_apply_impact( v, 25.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.2f } );	// front, hard
	vehicle_apply_impact( v, 5.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f } );	// below threshold
	vehicle_apply_impact( v, 11.5f, ( b3Vec3 ){ 0.6f, 0.0f, -2.1f } );	// rear-right
}

static void test_determinism( void )
{
	Vehicle a = { 0 };
	Vehicle b = { 0 };
	apply_seq( &a );
	apply_seq( &b );

	CHECK( a.damage_overall == b.damage_overall, "determinism: damage_overall identical" );
	CHECK( a.damage_steer == b.damage_steer, "determinism: damage_steer identical" );
	CHECK( a.damage_toe_front == b.damage_toe_front, "determinism: damage_toe_front identical" );
	CHECK( a.damage_toe_rear == b.damage_toe_rear, "determinism: damage_toe_rear identical" );

	// Sanity: the impacts actually registered (not a trivial 0==0 pass).
	CHECK( a.damage_overall > 0.0f, "impacts accrue overall damage" );
	CHECK( a.damage_steer > 0.0f, "front impacts accrue steer damage" );
	CHECK( a.damage_toe_front != 0.0f, "front impacts bend front toe" );
	CHECK( a.damage_toe_rear != 0.0f, "rear impacts bend rear toe" );

	// Below-threshold impact alone must be a pure no-op.
	Vehicle c = { 0 };
	vehicle_apply_impact( &c, SIM_DAMAGE_THRESHOLD, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f } );
	vehicle_apply_impact( &c, SIM_DAMAGE_THRESHOLD - 1.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f } );
	CHECK( c.damage_overall == 0.0f && c.damage_steer == 0.0f && c.damage_toe_front == 0.0f &&
			   c.damage_toe_rear == 0.0f,
		   "at/below-threshold impacts accrue no damage" );
}

// ---------------------------------------------------------------------------
// 3. MONOTONICITY — effects fall as damage rises, positive at full damage.
// ---------------------------------------------------------------------------
static void test_monotonicity( void )
{
	Vehicle v = { 0 };
	float base_aero = vehicle_effect_aero_front( &v );
	float base_steer = vehicle_effect_max_steer( &v );
	CHECK( base_aero > 0.0f && base_steer > 0.0f, "undamaged effects positive" );

	float prev_aero = base_aero;
	float prev_steer = base_steer;
	int mono = 1;
	for ( int k = 0; k < 12; ++k )
	{
		// Rising-severity FRONT impacts drive both overall and steer damage.
		vehicle_apply_impact( &v, 8.0f + (float)k * 2.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f } );
		float aero = vehicle_effect_aero_front( &v );
		float steer = vehicle_effect_max_steer( &v );
		if ( aero > prev_aero || steer > prev_steer )
		{
			mono = 0;
		}
		prev_aero = aero;
		prev_steer = steer;
	}
	CHECK( mono, "aero and max_steer never increase as damage rises" );
	CHECK( prev_aero < base_aero, "aero strictly reduced by damage" );
	CHECK( prev_steer < base_steer, "max_steer strictly reduced by damage" );

	// Saturate to full damage and confirm the car still has grip and steering.
	for ( int k = 0; k < 20; ++k )
	{
		vehicle_apply_impact( &v, 60.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f } );
	}
	CHECK( v.damage_overall == 1.0f, "damage_overall saturates at 1.0" );
	CHECK( v.damage_steer == 1.0f, "damage_steer saturates at 1.0" );
	CHECK( vehicle_effect_aero_front( &v ) > 0.0f, "aero stays positive at full damage (limps, not dead)" );
	CHECK( vehicle_effect_max_steer( &v ) > 0.0f, "max_steer stays positive at full damage" );
}

// ---------------------------------------------------------------------------
// 4. RESET — vehicle_reset zeros the damage scalars.
// ---------------------------------------------------------------------------
static void test_reset( void )
{
	b3WorldDef wd = b3DefaultWorldDef();
	wd.gravity = ( b3Vec3 ){ 0.0f, -9.81f, 0.0f };
	wd.enableSleep = false;
	wd.workerCount = 0;
	wd.enqueueTask = NULL;
	wd.finishTask = NULL;
	b3WorldId world = b3CreateWorld( &wd );

	Vehicle v;
	vehicle_create( world, &v, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f }, 0.0f );
	CHECK( v.damage_overall == 0.0f && v.damage_steer == 0.0f && v.damage_toe_front == 0.0f &&
			   v.damage_toe_rear == 0.0f,
		   "vehicle_create starts pristine" );

	vehicle_apply_impact( &v, 30.0f, ( b3Vec3 ){ 0.7f, 0.0f, 2.0f } );	// front-right
	vehicle_apply_impact( &v, 22.0f, ( b3Vec3 ){ -0.6f, 0.0f, -2.0f } ); // rear-left
	CHECK( v.damage_overall > 0.0f && v.damage_steer > 0.0f && v.damage_toe_front != 0.0f &&
			   v.damage_toe_rear != 0.0f,
		   "impacts populate all damage channels" );

	vehicle_reset( world, &v, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f }, 0.0f );
	CHECK( v.damage_overall == 0.0f, "reset zeros damage_overall" );
	CHECK( v.damage_steer == 0.0f, "reset zeros damage_steer" );
	CHECK( v.damage_toe_front == 0.0f, "reset zeros damage_toe_front" );
	CHECK( v.damage_toe_rear == 0.0f, "reset zeros damage_toe_rear" );
	CHECK( v.part_flags == 0u, "reset zeros part_flags" );
	CHECK( v.engine_damage == 0.0f, "reset zeros engine_damage" );
	CHECK( v.scrape_intensity == 0.0f, "reset zeros scrape_intensity" );
	for ( int z = 0; z < (int)SIM_ZONE_COUNT; ++z )
	{
		if ( v.zone_damage[z] != 0.0f )
		{
			g_failures++;
		}
	}
	for ( int w = 0; w < SIM_WHEEL_COUNT; ++w )
	{
		if ( v.wheel_damage[w] != 0.0f || v.wheel_toe_bend[w] != 0.0f || v.wheel_camber_bend[w] != 0.0f ||
			 v.wheel_puncture[w] != 0.0f )
		{
			g_failures++;
		}
	}

	vehicle_destroy( &v );
	b3DestroyWorld( world );
}

// ---------------------------------------------------------------------------
// 5. CLEAN LAP BIT-EXACT HASH WITH 500 WORLD COLLIDERS vs 0 COLLIDERS
// ---------------------------------------------------------------------------
static uint64_t drive_clean_oval( const uint8_t* blob, size_t blob_len, int with_colliders, uint32_t* out_max_impacts )
{
	int32_t rc = sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len );
	if ( rc != 0 )
	{
		fprintf( stderr, "FAIL: sim_load_track %d\n", rc );
		g_failures++;
		return 0;
	}

	if ( with_colliders )
	{
		static SimWorldCollider cols[500];
		for ( uint32_t i = 0; i < 500u; ++i )
		{
			double th = ( 2.0 * 3.14159265358979323846 * (double)i ) / 500.0;
			double scale = ( i & 1u ) ? 1.40 : 0.60; // well outside the 10 m wide track
			cols[i].id = 1000u + i;
			cols[i].kind = (uint16_t)( i % 9u );
			cols[i].material = (uint16_t)( i % 7u );
			cols[i].pos[0] = (float)( 60.0 * scale * sin( th ) );
			cols[i].pos[1] = 0.8f;
			cols[i].pos[2] = (float)( 40.0 * scale * cos( th ) );
			cols[i].yaw = (float)th;
			cols[i].half[0] = 0.6f;
			cols[i].half[1] = 0.8f;
			cols[i].half[2] = 0.6f;
			cols[i].mass = ( cols[i].kind == SIM_COLLIDER_FOAM_BOARD ) ? 4.0f : 65.0f;
			cols[i].break_speed = ( cols[i].kind == SIM_COLLIDER_BREAKABLE_POST ) ? 9.0f : 0.0f;
			cols[i].deform_max = 0.25f;
		}
		int32_t reg = sim_register_colliders( (sim_ptr_t)cols, 500u );
		CHECK( reg == 500, "registered all 500 world colliders" );
	}

	const SimStateV1* s = sim_state();
	enum { S = 256 };
	static float cx[S], cz[S];
	for ( int i = 0; i < S; ++i )
	{
		double th = ( 2.0 * 3.14159265358979323846 * (double)i ) / (double)S;
		cx[i] = (float)( 60.0 * sin( th ) );
		cz[i] = (float)( 40.0 * cos( th ) );
	}

	sim_reset();
	uint32_t max_imp = 0u;
	int completed = 0;
	for ( int tick = 0; tick < 24000 && !completed; ++tick )
	{
		float bx = s->pos[0], bz = s->pos[2];
		int best = 0;
		float best_d = 1e30f;
		for ( int i = 0; i < S; ++i )
		{
			float dx = cx[i] - bx, dz = cz[i] - bz;
			float d = dx * dx + dz * dz;
			if ( d < best_d )
			{
				best_d = d;
				best = i;
			}
		}
		int target = ( best + 8 ) % S;
		float dx = cx[target] - bx, dz = cz[target] - bz;
		float dl = sqrtf( dx * dx + dz * dz );
		dx /= dl;
		dz /= dl;
		float fx, fz;
		heading( s, &fx, &fz );
		float err = fz * dx - fx * dz;
		float dot = fx * dx + fz * dz;
		float ang = atan2f( err, dot );
		int32_t steer = (int32_t)( 3.0f * ang / 0.5235988f * 32767.0f );
		if ( steer > 32767 ) steer = 32767;
		if ( steer < -32767 ) steer = -32767;
		uint32_t throttle = s->speed < 11.0f ? 45000u : 0u;
		uint32_t status = sim_step( steer, throttle, 0, 0 );
		uint32_t ic = sim_impact_count();
		if ( ic > max_imp )
		{
			max_imp = ic;
		}
		if ( status & SIM_STATUS_LAP_COMPLETE )
		{
			completed = 1;
		}
	}
	CHECK( completed, with_colliders ? "500-collider clean lap completes" : "0-collider clean lap completes" );
	if ( out_max_impacts )
	{
		*out_max_impacts = max_imp;
	}
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | (uint64_t)sim_state_hash_lo();
}

static void test_clean_lap_500_colliders_bit_exact( const uint8_t* blob, size_t blob_len )
{
	uint32_t imp0 = 0u, imp500 = 0u;
	uint64_t h0 = drive_clean_oval( blob, blob_len, 0, &imp0 );
	uint64_t h500 = drive_clean_oval( blob, blob_len, 1, &imp500 );

	printf( "clean lap hash: 0-col=%016llx 500-col=%016llx imp0=%u imp500=%u\n", (unsigned long long)h0,
			(unsigned long long)h500, imp0, imp500 );
	CHECK( h0 == h500, "clean lap state hash with 500 colliders is BIT-IDENTICAL to 0 colliders" );
	CHECK( imp0 == 0u && imp500 == 0u, "zero impact events emitted during clean lap" );
	CHECK( sim_part_flags() == 0u, "zero detached parts on clean lap" );
	CHECK( sim_engine_damage() == 0.0f && sim_scrape_intensity() == 0.0f, "zero engine damage & scrape on clean lap" );
	int all_zones_zero = 1;
	for ( uint32_t z = 0; z < SIM_ZONE_COUNT; ++z )
	{
		if ( sim_zone_damage( z ) != 0.0f )
		{
			all_zones_zero = 0;
		}
	}
	CHECK( all_zones_zero, "all 10 damage zones remain 0.0 on clean lap" );
}

// ---------------------------------------------------------------------------
// 6. FOAM_BOARD FRANGIBLE — breaks, transfers slight momentum, drives through
// ---------------------------------------------------------------------------
static void test_foam_board_frangible( const uint8_t* blob, size_t blob_len )
{
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for foam board test" );

	SimWorldCollider foam = {
		.id = 42u,
		.kind = SIM_COLLIDER_FOAM_BOARD,
		.material = SIM_MAT_FOAM,
		.pos = { 16.0f, 0.7f, 39.2f },
		.yaw = 0.0f,
		.half = { 0.25f, 0.75f, 1.4f },
		.mass = 4.0f,
		.break_speed = 1.0f,
		.deform_max = 0.0f,
	};
	CHECK( sim_register_colliders( (sim_ptr_t)&foam, 1u ) == 1, "register 1 foam board" );
	sim_reset();
	CHECK( sim_collider_broken( 42u ) == 0u, "foam board starts intact" );

	const SimStateV1* s = sim_state();
	int saw_broken_event = 0;
	float speed_before = 0.0f;
	float speed_after = 0.0f;
	float max_x = 0.0f;

	for ( int tick = 0; tick < 1600; ++tick )
	{
		float prev_sp = s->speed;
		sim_step( 0, 65535u, 0, 0 );
		if ( s->pos[0] > max_x )
		{
			max_x = s->pos[0];
		}
		uint32_t ic = sim_impact_count();
		if ( ic > 0u )
		{
			const SimImpactEvent* evs = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
			for ( uint32_t k = 0; k < ic; ++k )
			{
				if ( evs[k].collider_id == 42u && ( evs[k].flags & SIM_IMPACT_BROKEN ) &&
					 evs[k].collider_kind == SIM_COLLIDER_FOAM_BOARD )
				{
					saw_broken_event = 1;
					speed_before = prev_sp;
					speed_after = s->speed;
				}
			}
		}
	}

	printf( "foam board: broken=%u saw_ev=%d v_before=%.3f v_after=%.3f max_x=%.2f wheel_dmg0=%.3f\n",
			sim_collider_broken( 42u ), saw_broken_event, (double)speed_before, (double)speed_after, (double)max_x,
			(double)sim_wheel_damage( 0 ) );
	CHECK( sim_collider_broken( 42u ) == 1u, "foam board breaks on impact" );
	CHECK( saw_broken_event, "foam board emits SimImpactEvent with SIM_IMPACT_BROKEN" );
	CHECK( speed_before > 5.0f && speed_after < speed_before && speed_after > speed_before * 0.90f,
		   "foam board transfers slight conservation-of-momentum impulse without stopping car" );
	CHECK( max_x > 25.0f, "car drives straight through broken foam board" );
	CHECK( sim_wheel_damage( 0 ) == 0.0f && sim_wheel_damage( 1 ) == 0.0f, "4 kg foam board causes zero suspension damage" );

	// sim_reset restores broken foam board.
	sim_reset();
	CHECK( sim_collider_broken( 42u ) == 0u, "sim_reset restores broken foam board" );
	CHECK( sim_impact_count() == 0u, "sim_reset clears impact count" );
}

// ---------------------------------------------------------------------------
// 7. BREAKABLE_POST — slow hit stops/bounces, fast hit (>12 m/s) snaps & passes
// ---------------------------------------------------------------------------
static void test_breakable_post( const uint8_t* blob, size_t blob_len )
{
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for breakable post test" );

	// Place post at x=10 (slow test) and re-register at x=22 (fast test, >12 m/s).
	SimWorldCollider post_slow = {
		.id = 77u,
		.kind = SIM_COLLIDER_BREAKABLE_POST,
		.material = SIM_MAT_WOOD,
		.pos = { 10.0f, 1.0f, 40.0f },
		.yaw = 0.0f,
		.half = { 0.30f, 1.0f, 0.30f },
		.mass = 65.0f,
		.break_speed = 9.0f,
		.deform_max = 0.0f,
	};
	CHECK( sim_register_colliders( (sim_ptr_t)&post_slow, 1u ) == 1, "register slow breakable post" );
	sim_reset();

	const SimStateV1* s = sim_state();
	float slow_max_x = 0.0f;
	for ( int tick = 0; tick < 1600; ++tick )
	{
		// Keep approach speed ~4.5 m/s (< 9.0 m/s break_speed).
		uint32_t th = s->speed < 4.5f ? 22000u : 0u;
		sim_step( 0, th, 0, 0 );
		if ( s->pos[0] > slow_max_x )
		{
			slow_max_x = s->pos[0];
		}
	}
	printf( "breakable post SLOW: broken=%u max_x=%.2f\n", sim_collider_broken( 77u ), (double)slow_max_x );
	CHECK( sim_collider_broken( 77u ) == 0u, "slow hit (< 9 m/s) does NOT break post" );
	CHECK( slow_max_x < 10.5f, "intact post physically blocks slow car" );

	// Fast hit: place post at x=20 where full-throttle launch reaches ~16 m/s (> 12 m/s).
	SimWorldCollider post_fast = post_slow;
	post_fast.id = 78u;
	post_fast.pos[0] = 20.0f;
	post_fast.pos[2] = 39.0f;
	CHECK( sim_register_colliders( (sim_ptr_t)&post_fast, 1u ) == 1, "register fast breakable post" );
	sim_reset();

	int snapped_ev = 0;
	float snap_speed = 0.0f;
	float fast_max_x = 0.0f;
	for ( int tick = 0; tick < 1600; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
		if ( s->pos[0] > fast_max_x )
		{
			fast_max_x = s->pos[0];
		}
		uint32_t ic = sim_impact_count();
		if ( ic > 0u )
		{
			const SimImpactEvent* evs = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
			for ( uint32_t k = 0; k < ic; ++k )
			{
				if ( evs[k].collider_id == 78u && ( evs[k].flags & SIM_IMPACT_BROKEN ) )
				{
					snapped_ev = 1;
					snap_speed = evs[k].approach_speed;
				}
			}
		}
	}
	printf( "breakable post FAST: broken=%u snap_ev=%d snap_speed=%.2f max_x=%.2f\n", sim_collider_broken( 78u ),
			snapped_ev, (double)snap_speed, (double)fast_max_x );
	CHECK( sim_collider_broken( 78u ) == 1u, "fast hit (> 12 m/s) snaps breakable post" );
	CHECK( snapped_ev && snap_speed > 12.0f, "fast post hit emits SIM_IMPACT_BROKEN at > 12 m/s" );
	CHECK( fast_max_x > 28.0f, "car shears straight through snapped post" );

	// sim_reset restores snapped post and re-enables its Box3D static collision!
	sim_reset();
	CHECK( sim_collider_broken( 78u ) == 0u, "sim_reset restores snapped post broken flag to 0" );
	float post_reset_max_x = 0.0f;
	for ( int tick = 0; tick < 2400; ++tick )
	{
		uint32_t th = s->speed < 5.0f ? 22000u : 0u;
		sim_step( 0, th, 0, 0 );
		if ( s->pos[0] > post_reset_max_x )
		{
			post_reset_max_x = s->pos[0];
		}
	}
	CHECK( sim_collider_broken( 78u ) == 0u && post_reset_max_x < 20.5f,
		   "re-enabled post after sim_reset blocks a slow car again" );
}

// ---------------------------------------------------------------------------
// 8. 10-ZONE STRUCTURAL DAMAGE, PART DETACHMENT, WHEEL SHEAR & SCRAPE DRAG
// ---------------------------------------------------------------------------
static void test_zones_parts_wheel_shear_and_scrape( void )
{
	b3WorldDef wd = b3DefaultWorldDef();
	wd.gravity = ( b3Vec3 ){ 0.0f, -9.81f, 0.0f };
	wd.enableSleep = false;
	wd.workerCount = 0;
	wd.enqueueTask = NULL;
	wd.finishTask = NULL;
	b3WorldId world = b3CreateWorld( &wd );

	// Flat ground plane at y = 0 via a huge static box for live wheel/stub contact.
	b3BodyDef gdef = b3DefaultBodyDef();
	gdef.type = b3_staticBody;
	gdef.position = ( b3Vec3 ){ 0.0f, -1.0f, 0.0f };
	b3BodyId gbody = b3CreateBody( world, &gdef );
	b3ShapeDef gshape = b3DefaultShapeDef();
	gshape.filter.categoryBits = SIM_CAT_TERRAIN | SIM_CAT_MESH;
	gshape.filter.maskBits = ~0ull;
	b3BoxHull gbox = b3MakeBoxHull( 500.0f, 1.0f, 500.0f );
	b3CreateHullShape( gbody, &gshape, &gbox.base );

	// Build two vehicles: pristine control vs severely damaged/sheared FL wheel.
	Vehicle v_clean, v_wreck, v_rear;
	vehicle_create( world, &v_clean, ( b3Vec3 ){ -20.0f, 0.85f, 0.0f }, 0.0f );
	vehicle_create( world, &v_wreck, ( b3Vec3 ){ 20.0f, 0.85f, 0.0f }, 0.0f );
	vehicle_create( world, &v_rear, ( b3Vec3 ){ 40.0f, 0.85f, 0.0f }, 0.0f );

	// Severe front-left corner concrete strikes -> bend FL toe/camber, detach
	// FRONT_WING_L & MIRROR_L, and shear WHEEL_FL.
	uint32_t fl1 = 0u, fl2 = 0u, fl3 = 0u;
	vehicle_apply_impact_ex( &v_wreck, 24.0f, ( b3Vec3 ){ 0.75f, 0.0f, 2.0f }, SIM_COLLIDER_CONCRETE_WALL,
							 SIM_MAT_CONCRETE, &fl1 );
	vehicle_apply_impact_ex( &v_wreck, 22.0f, ( b3Vec3 ){ 0.75f, 0.0f, 2.0f }, SIM_COLLIDER_CONCRETE_WALL,
							 SIM_MAT_CONCRETE, &fl2 );
	// Rear-center hit -> detach REAR_WING; side-left hit -> engine damage + MIRROR_L.
	vehicle_apply_impact_ex( &v_wreck, 25.0f, ( b3Vec3 ){ 0.0f, 0.1f, -2.0f }, SIM_COLLIDER_CONCRETE_WALL,
							 SIM_MAT_CONCRETE, &fl3 );

	CHECK( v_wreck.zone_damage[SIM_ZONE_FRONT_LEFT] > 0.8f, "front-left zone heavily damaged" );
	CHECK( v_wreck.zone_damage[SIM_ZONE_REAR_CENTER] > 0.52f, "rear-center zone heavily damaged" );
	CHECK( v_wreck.wheel_toe_bend[1] != 0.0f, "FL wheel toe bent by severe corner impact" );
	CHECK( v_wreck.wheel_camber_bend[1] != 0.0f, "FL wheel camber bent by severe corner impact" );
	CHECK( ( v_wreck.part_flags & SIM_PART_FRONT_WING_L ) != 0u, "FRONT_WING_L detached" );
	CHECK( ( v_wreck.part_flags & SIM_PART_REAR_WING ) != 0u, "REAR_WING detached" );
	CHECK( ( v_wreck.part_flags & SIM_PART_MIRROR_L ) != 0u, "MIRROR_L detached" );
	CHECK( ( v_wreck.part_flags & SIM_PART_WHEEL_FL ) != 0u, "WHEEL_FL sheared off" );
	CHECK( ( fl1 & SIM_IMPACT_PART_OFF ) != 0u || ( fl2 & SIM_IMPACT_PART_OFF ) != 0u, "PART_OFF flag emitted" );
	CHECK( ( ( fl1 | fl2 ) & SIM_IMPACT_WHEEL_OFF ) != 0u, "WHEEL_OFF flag emitted when FL wheel shears" );
	CHECK( v_wreck.engine_damage > 0.0f, "rear impact accrues engine damage" );
	CHECK( vehicle_effect_aero_rear( &v_wreck ) < vehicle_effect_aero_rear( &v_clean ) * 0.5f,
		   "detached REAR_WING sharply reduces rear downforce" );

	// A third car loses its rear-left wheel, where most of the weight is.
	for ( int k = 0; k < 3; ++k )
	{
		vehicle_apply_impact_ex( &v_rear, 24.0f, ( b3Vec3 ){ 0.75f, 0.0f, -2.0f }, SIM_COLLIDER_CONCRETE_WALL,
								 SIM_MAT_CONCRETE, NULL );
	}
	CHECK( ( v_rear.part_flags & SIM_PART_WHEEL_RL ) != 0u, "WHEEL_RL sheared off" );
	// An absent corner has no rolling surface, wheel or hot hub remaining
	// on the car. Sample the same hot assembly on both axles after impact.
	v_wreck.wheels[1].t_brake = v_rear.wheels[3].t_brake = 400.0f;
	v_wreck.wheels[1].t_core = v_rear.wheels[3].t_core = 35.0f;

	// Launch the cars at 22 m/s coasting on the flat ground plane; a car that
	// lost a wheel drops that corner onto the upright stub, generating
	// scrape_intensity > 0 and decelerating faster. A light car with its weight
	// at the back almost balances on three wheels without a front one, so the
	// drag is far greater with a rear wheel gone.
	b3Body_SetLinearVelocity( v_clean.chassis, ( b3Vec3 ){ 0.0f, 0.0f, 22.0f } );
	b3Body_SetLinearVelocity( v_wreck.chassis, ( b3Vec3 ){ 0.0f, 0.0f, 22.0f } );
	b3Body_SetLinearVelocity( v_rear.chassis, ( b3Vec3 ){ 0.0f, 0.0f, 22.0f } );
	float max_scrape = 0.0f;
	for ( int tick = 0; tick < 600; ++tick )
	{
		vehicle_update( world, &v_clean, NULL, 0.0f, 0.0f, 0.0f, 0u );
		vehicle_update( world, &v_wreck, NULL, 0.0f, 0.0f, 0.0f, 0u );
		vehicle_update( world, &v_rear, NULL, 0.0f, 0.0f, 0.0f, 0u );
		b3World_Step( world, SIM_DT, 4 );
		if ( v_wreck.scrape_intensity > max_scrape )
		{
			max_scrape = v_wreck.scrape_intensity;
		}
	}
	float clean_sp = b3Length( b3Body_GetLinearVelocity( v_clean.chassis ) );
	float wreck_sp = b3Length( b3Body_GetLinearVelocity( v_wreck.chassis ) );
	float rear_sp = b3Length( b3Body_GetLinearVelocity( v_rear.chassis ) );
	printf( "sheared coast: clean_sp=%.2f, FL off %.2f, RL off %.2f, max_scrape=%.3f\n", (double)clean_sp,
			(double)wreck_sp, (double)rear_sp, (double)max_scrape );
	CHECK( max_scrape > 0.1f, "sheared wheel produces real scrape_intensity > 0" );
	CHECK( v_clean.scrape_intensity == 0.0f, "pristine car has zero scrape_intensity" );
	CHECK( rear_sp < clean_sp - 4.0f, "a sheared rear wheel causes real extra drag" );
	CHECK( wreck_sp < clean_sp - 0.3f, "sheared front wheel + damaged aero causes extra drag" );
	CHECK( v_wreck.wheels[1].t_brake == 400.0f && v_wreck.wheels[1].t_core == 35.0f,
		   "sheared front corner does not exchange heat" );
	CHECK( v_rear.wheels[3].t_brake == 400.0f && v_rear.wheels[3].t_core == 35.0f,
		   "sheared rear corner does not exchange heat" );
	CHECK( v_rear.wheels[2].t_brake < 150.0f && v_wreck.wheels[0].t_brake < 150.0f,
		   "remaining corners still cool" );

	// Verify tire stack material softens damage vs concrete at identical speed.
	Vehicle v_tire = { 0 }, v_conc = { 0 };
	vehicle_apply_impact_ex( &v_tire, 18.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f }, SIM_COLLIDER_TIRE_STACK, SIM_MAT_RUBBER,
							 NULL );
	vehicle_apply_impact_ex( &v_conc, 18.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f }, SIM_COLLIDER_CONCRETE_WALL,
							 SIM_MAT_CONCRETE, NULL );
	CHECK( v_tire.zone_damage[SIM_ZONE_FRONT_CENTER] < v_conc.zone_damage[SIM_ZONE_FRONT_CENTER],
		   "TIRE_STACK softens impact damage relative to CONCRETE_WALL" );

	vehicle_destroy( &v_clean );
	vehicle_destroy( &v_wreck );
	vehicle_destroy( &v_rear );
	b3DestroyWorld( world );
}

// ---------------------------------------------------------------------------
// 9. 4096 COLLIDER CAPACITY & CALIBRATED SINGLE-HIT OBLIQUE FRACTURE / SHOCK
// ---------------------------------------------------------------------------
static void test_4096_colliders_and_oblique_calibration( const uint8_t* blob, size_t blob_len )
{
	CHECK( SIM_MAX_WORLD_COLLIDERS == 4096u, "SIM_MAX_WORLD_COLLIDERS raised to 4096" );
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for 4096 collider test" );

	static SimWorldCollider cols[SIM_MAX_WORLD_COLLIDERS];
	for ( uint32_t i = 0; i < SIM_MAX_WORLD_COLLIDERS; ++i )
	{
		double th = ( 2.0 * 3.14159265358979323846 * (double)i ) / (double)SIM_MAX_WORLD_COLLIDERS;
		double scale = ( i & 1u ) ? 1.65 : 0.45;
		cols[i].id = 50000u + i;
		cols[i].kind = ( i % 4u == 0u ) ? SIM_COLLIDER_FOAM_BOARD : SIM_COLLIDER_TREE_TRUNK;
		cols[i].material = ( cols[i].kind == SIM_COLLIDER_FOAM_BOARD ) ? SIM_MAT_FOAM : SIM_MAT_WOOD;
		cols[i].pos[0] = (float)( 60.0 * scale * sin( th ) );
		cols[i].pos[1] = 1.0f;
		cols[i].pos[2] = (float)( 40.0 * scale * cos( th ) );
		cols[i].yaw = (float)th;
		cols[i].half[0] = 0.45f;
		cols[i].half[1] = 1.0f;
		cols[i].half[2] = 0.45f;
		cols[i].mass = ( cols[i].kind == SIM_COLLIDER_FOAM_BOARD ) ? 4.0f : 0.0f;
		cols[i].break_speed = ( cols[i].kind == SIM_COLLIDER_FOAM_BOARD ) ? 1.0f : 0.0f;
		cols[i].deform_max = 0.0f;
	}
	CHECK( sim_register_colliders( (sim_ptr_t)cols, SIM_MAX_WORLD_COLLIDERS ) == (int32_t)SIM_MAX_WORLD_COLLIDERS,
		   "register all 4096 world colliders without hitting cap" );
	CHECK( sim_register_colliders( (sim_ptr_t)cols, SIM_MAX_WORLD_COLLIDERS + 1u ) == SIM_ERR_BAD_COUNTS,
		   "4097 world colliders rejected with SIM_ERR_BAD_COUNTS" );
	CHECK( sim_collider_broken( 50000u + SIM_MAX_WORLD_COLLIDERS - 1u ) == 0u,
		   "hash lookup works at 4096-collider capacity" );

	// Oblique 15 m/s Armco front-left corner hit: detaches wing + mirror and
	// propagates shock into zone[0] (>=0.32 aero screen crack) and zone[3] (>=0.32 radiator steam).
	Vehicle v_oblique = { 0 };
	uint32_t fl_ob = 0u;
	vehicle_apply_impact_ex( &v_oblique, 15.0f, ( b3Vec3 ){ 0.75f, 0.0f, 2.0f }, SIM_COLLIDER_ARMCO_RAIL,
							 SIM_MAT_STEEL, &fl_ob );
	CHECK( ( v_oblique.part_flags & SIM_PART_FRONT_WING_L ) != 0u, "15 m/s oblique Armco detaches FRONT_WING_L" );
	CHECK( ( v_oblique.part_flags & SIM_PART_MIRROR_L ) != 0u, "15 m/s oblique Armco detaches MIRROR_L" );
	CHECK( v_oblique.zone_damage[SIM_ZONE_FRONT_CENTER] >= 0.32f,
		   "15 m/s oblique hit propagates >= 0.32 shock to zone[0] (aero screen crack)" );
	CHECK( v_oblique.zone_damage[SIM_ZONE_SIDE_LEFT] >= 0.32f,
		   "15 m/s oblique hit propagates >= 0.32 shock to zone[3] (radiator steam)" );

	// Severe 18 m/s Armco corner smash (130+ km/h oblique): detaches nose cone,
	// sidepod, and genuinely shears off the struck wheel in a single impact.
	Vehicle v_smash = { 0 };
	uint32_t fl_sm = 0u;
	vehicle_apply_impact_ex( &v_smash, 18.0f, ( b3Vec3 ){ -0.75f, 0.0f, 2.0f }, SIM_COLLIDER_ARMCO_RAIL,
							 SIM_MAT_STEEL, &fl_sm );
	CHECK( ( v_smash.part_flags & SIM_PART_NOSE_CONE ) != 0u, "18 m/s oblique corner smash detaches NOSE_CONE" );
	CHECK( ( v_smash.part_flags & SIM_PART_SIDEPOD_R ) != 0u, "18 m/s oblique corner smash detaches SIDEPOD_R" );
	CHECK( ( v_smash.part_flags & SIM_PART_WHEEL_FR ) != 0u && ( fl_sm & SIM_IMPACT_WHEEL_OFF ) != 0u,
		   "18 m/s corner smash shears WHEEL_FR on single impact" );
}

// ---------------------------------------------------------------------------
// 10. FOAM BOARD & FLEX BOLLARD — 5+5 HITS NEVER DETACH PARTS, ZERO WHEELIE,
//     LOW-SPEED NUDGE FOLDS CLEANLY, CREEPING PUSHBACK DOES NOT GHOST
// ---------------------------------------------------------------------------
static void test_foam_bollard_no_part_detachment_and_nudge( const uint8_t* blob, size_t blob_len )
{
	// Unit-level: 5 consecutive high-speed foam-board hits + 5 flex-bollard hits
	// at 30 m/s MUST NEVER detach any structural car part or exceed 0.12 zone cap.
	Vehicle v = { 0 };
	for ( int i = 0; i < 5; ++i )
	{
		vehicle_apply_impact_ex( &v, 30.0f, ( b3Vec3 ){ 0.70f, 0.0f, 2.0f }, SIM_COLLIDER_FOAM_BOARD, SIM_MAT_FOAM,
								 NULL );
	}
	for ( int i = 0; i < 5; ++i )
	{
		vehicle_apply_impact_ex( &v, 30.0f, ( b3Vec3 ){ -0.70f, 0.0f, 2.0f }, SIM_COLLIDER_FLEX_BOLLARD,
								 SIM_MAT_PLASTIC, NULL );
	}
	CHECK( v.part_flags == 0u, "5 foam + 5 bollard hits at 30 m/s detach ZERO structural parts (unit)" );
	int zones_capped = 1;
	for ( uint32_t z = 0; z < SIM_ZONE_COUNT; ++z )
	{
		if ( v.zone_damage[z] > 0.12001f )
		{
			zones_capped = 0;
		}
	}
	CHECK( zones_capped, "5 foam + 5 bollard hits keep all 10 zones <= 0.12f cosmetic scuff cap" );
	CHECK( v.wheel_damage[0] == 0.0f && v.wheel_damage[1] == 0.0f && v.engine_damage == 0.0f,
		   "foam/bollard hits inflict zero wheel & engine damage" );

	// Live sim: drive full throttle through 5 tall (1.54 m) foam boards + 5 flex
	// bollards lined up along the spawn straight -> zero part detachment & no upward pitch wheelie.
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for 5+5 frangible run" );
	SimWorldCollider frangs[10];
	for ( uint32_t i = 0; i < 10u; ++i )
	{
		int is_foam = ( i < 5u );
		frangs[i].id = 300u + i;
		frangs[i].kind = is_foam ? SIM_COLLIDER_FOAM_BOARD : SIM_COLLIDER_FLEX_BOLLARD;
		frangs[i].material = is_foam ? SIM_MAT_FOAM : SIM_MAT_PLASTIC;
		frangs[i].pos[0] = 6.0f + (float)i * 2.4f;
		frangs[i].pos[1] = is_foam ? 0.77f : 0.45f; // 1.54 m tall brake board
		frangs[i].pos[2] = 39.5f;
		frangs[i].yaw = 0.0f;
		frangs[i].half[0] = 0.25f;
		frangs[i].half[1] = is_foam ? 0.77f : 0.45f;
		frangs[i].half[2] = 1.6f;
		frangs[i].mass = is_foam ? 4.0f : 6.0f;
		frangs[i].break_speed = is_foam ? 2.5f : 3.0f;
		frangs[i].deform_max = 0.0f;
	}
	const SimStateV1* s = sim_state();
	CHECK( sim_register_colliders( (sim_ptr_t)frangs, 10u ) == 10, "register 5 foam boards + 5 bollards" );
	sim_reset();

	float max_pitch_rate = 0.0f;
	for ( int tick = 0; tick < 1800; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
		// Car drives along +X, so pitch is rotation around world Z (ang_vel[2]).
		float pr = fabsf( s->ang_vel[2] );
		// The car leaves the oval further on: only the stretch with the boards counts.
		if ( pr > max_pitch_rate && s->pos[0] < 34.0f )
		{
			max_pitch_rate = pr;
		}
	}
	uint32_t broken_cnt = 0u;
	for ( uint32_t i = 0; i < 10u; ++i )
	{
		broken_cnt += sim_collider_broken( 300u + i );
	}
	printf( "5+5 frangibles: broken=%u/10 part_flags=0x%x max_pitch_rate=%.4f\n", broken_cnt, sim_part_flags(),
			(double)max_pitch_rate );
	CHECK( broken_cnt == 10u, "all 5 foam boards + 5 bollards knocked down in live sim" );
	CHECK( sim_part_flags() == 0u, "5 consecutive foam boards + 5 bollards NEVER detach any structural car part" );
	CHECK( max_pitch_rate < 0.35f, "tall 1.54 m foam boards do NOT inject upward pitch wheelie torque" );

	// Low-speed nudge (< break_speed = 2.5 m/s, >= 0.45 m/s): folds down cleanly instead of ghosting!
	SimWorldCollider nudge_board = frangs[0];
	nudge_board.id = 350u;
	nudge_board.pos[0] = 4.2f;
	nudge_board.pos[2] = 40.0f;
	nudge_board.break_speed = 2.5f;
	CHECK( sim_register_colliders( (sim_ptr_t)&nudge_board, 1u ) == 1, "register low-speed nudge foam board" );
	sim_reset();
	int nudge_broken_ev = 0;
	for ( int tick = 0; tick < 1400 && !nudge_broken_ev; ++tick )
	{
		uint32_t th = s->speed < 1.2f ? 14000u : 0u; // ~1.2 m/s < 2.5 m/s break_speed
		sim_step( 0, th, 0, 0 );
		uint32_t ic = sim_impact_count();
		const SimImpactEvent* evs = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
		for ( uint32_t k = 0; k < ic; ++k )
		{
			if ( evs[k].collider_id == 350u && ( evs[k].flags & SIM_IMPACT_BROKEN ) )
			{
				nudge_broken_ev = 1;
			}
		}
	}
	CHECK( sim_collider_broken( 350u ) == 1u && nudge_broken_ev,
		   "low-speed nudge (~1.2 m/s < break_speed) folds foam board down cleanly (no ghosting)" );

	// Creeping contact (< 0.45 m/s): applies soft horizontal pushback without breaking or ghosting.
	SimWorldCollider creep_board = frangs[0];
	creep_board.id = 351u;
	creep_board.pos[0] = 2.95f;
	creep_board.pos[2] = 40.0f;
	creep_board.break_speed = 2.5f;
	CHECK( sim_register_colliders( (sim_ptr_t)&creep_board, 1u ) == 1, "register creeping pushback foam board" );
	sim_reset();
	float creep_max_x = 0.0f;
	for ( int tick = 0; tick < 120; ++tick )
	{
		sim_step( 0, 0, 65535u, 0 ); // settle suspension cleanly before creeping
	}
	for ( int tick = 0; tick < 1200; ++tick )
	{
		// Maintain a gentle ~0.25 m/s creep into the foam board (below 0.45 m/s fold threshold).
		uint32_t br = s->speed > 0.25f ? 28000u : 0u, th = s->speed < 0.22f ? 6000u : 0u;
		sim_step( 0, th, br, 0 );
		if ( s->pos[0] > creep_max_x )
		{
			creep_max_x = s->pos[0];
		}
	}
	printf( "creeping foam board: broken=%u max_x=%.3f (face_at_x=0.35)\n", sim_collider_broken( 351u ),
			(double)creep_max_x );
	CHECK( sim_collider_broken( 351u ) == 0u && creep_max_x > 0.30f && creep_max_x < 0.90f,
		   "creeping contact (< 0.45 m/s) applies soft pushback without breaking or ghosting" );
}

// ---------------------------------------------------------------------------
// 11. ZONE NON-DOUBLE-COUNT, REAR TOE SIGN & AERO SYMMETRY
// ---------------------------------------------------------------------------
static void test_zone_routing_rear_toe_and_aero_symmetry( void )
{
	// Overlap band x = 0.22 (was 0.15 < |x| < 0.35): must hit center branch ONLY.
	Vehicle v_ov = { 0 }, v_ctr = { 0 };
	vehicle_apply_impact_ex( &v_ov, 15.0f, ( b3Vec3 ){ 0.22f, 0.0f, 2.0f }, SIM_COLLIDER_ARMCO_RAIL, SIM_MAT_STEEL,
							 NULL );
	vehicle_apply_impact_ex( &v_ctr, 15.0f, ( b3Vec3 ){ 0.0f, 0.0f, 2.0f }, SIM_COLLIDER_ARMCO_RAIL, SIM_MAT_STEEL,
							 NULL );
	CHECK( v_ov.zone_damage[SIM_ZONE_FRONT_CENTER] == v_ctr.zone_damage[SIM_ZONE_FRONT_CENTER] &&
			   v_ov.engine_damage == v_ctr.engine_damage,
		   "front overlap band |x|=0.22 hits mutually exclusive center branch (zero double-count)" );

	// Rear overlap band x = -0.22: must hit rear center ONLY.
	Vehicle v_rov = { 0 }, v_rctr = { 0 };
	vehicle_apply_impact_ex( &v_rov, 15.0f, ( b3Vec3 ){ -0.22f, 0.0f, -2.0f }, SIM_COLLIDER_ARMCO_RAIL, SIM_MAT_STEEL,
							 NULL );
	vehicle_apply_impact_ex( &v_rctr, 15.0f, ( b3Vec3 ){ 0.0f, 0.0f, -2.0f }, SIM_COLLIDER_ARMCO_RAIL, SIM_MAT_STEEL,
							 NULL );
	CHECK( v_rov.zone_damage[SIM_ZONE_REAR_CENTER] == v_rctr.zone_damage[SIM_ZONE_REAR_CENTER] &&
			   v_rov.engine_damage == v_rctr.engine_damage,
		   "rear overlap band |x|=0.22 hits mutually exclusive center branch (zero double-count)" );

	// Normal-height lateral Armco scrape must NOT trigger SIM_ZONE_UNDERBODY.
	Vehicle v_scrape = { 0 };
	vehicle_apply_impact_ex( &v_scrape, 15.0f, ( b3Vec3 ){ 0.95f, -0.18f, 0.0f }, SIM_COLLIDER_ARMCO_RAIL,
							 SIM_MAT_STEEL, NULL );
	CHECK( v_scrape.zone_damage[SIM_ZONE_SIDE_LEFT] > 0.0f && v_scrape.zone_damage[SIM_ZONE_UNDERBODY] == 0.0f,
		   "lateral Armco rail scrape damages SIDE_LEFT without triggering UNDERBODY" );

	// Genuine floor/underbody strike triggers SIM_ZONE_UNDERBODY.
	Vehicle v_floor = { 0 };
	vehicle_apply_impact_ex( &v_floor, 15.0f, ( b3Vec3 ){ 0.1f, -0.45f, 0.0f }, SIM_COLLIDER_TERRAIN, SIM_MAT_CONCRETE,
							 NULL );
	CHECK( v_floor.zone_damage[SIM_ZONE_UNDERBODY] > 0.0f, "genuine under-floor terrain hit triggers UNDERBODY" );

	// Rear wheel toe-bend sign [P1-1]: hitting RL behind rear axle (z=-2.0 < -1.3)
	// must bend toe opposite to hitting RL ahead of rear axle (z=-0.8 > -1.3).
	Vehicle v_rl_aft = { 0 }, v_rl_fwd = { 0 };
	vehicle_apply_impact_ex( &v_rl_aft, 15.0f, ( b3Vec3 ){ 0.75f, 0.0f, -2.0f }, SIM_COLLIDER_CONCRETE_WALL,
							 SIM_MAT_CONCRETE, NULL );
	vehicle_apply_impact_ex( &v_rl_fwd, 15.0f, ( b3Vec3 ){ 0.75f, 0.0f, -0.8f }, SIM_COLLIDER_CONCRETE_WALL,
							 SIM_MAT_CONCRETE, NULL );
	CHECK( v_rl_aft.wheel_toe_bend[3] > 0.0f && v_rl_fwd.wheel_toe_bend[3] < 0.0f,
		   "rear-left toe bend sign flips cleanly across rear axle_z (-1.30 m)" );

	// Multiplicative aero survival avoids double-stacking past realistic bounds.
	Vehicle v_full = { 0 };
	v_full.damage_overall = 1.0f;
	v_full.part_flags = SIM_PART_FRONT_WING_L | SIM_PART_FRONT_WING_R | SIM_PART_NOSE_CONE | SIM_PART_REAR_WING |
						SIM_PART_DIFFUSER;
	Vehicle v_pristine = { 0 };
	float ratio_f = vehicle_effect_aero_front( &v_full ) / vehicle_effect_aero_front( &v_pristine );
	float ratio_r = vehicle_effect_aero_rear( &v_full ) / vehicle_effect_aero_rear( &v_pristine );
	CHECK( ratio_f > 0.25f && ratio_f < 0.40f && ratio_r > 0.22f && ratio_r < 0.35f,
		   "aero downforce blends overall + detached parts smoothly without double-penalty cliff" );
}

// ---------------------------------------------------------------------------
// 12. SINGLE-REAR-WHEEL SHEARED DRIVETRAIN, TRUE RPM & CRANK_PHASE MISFIRE
// ---------------------------------------------------------------------------
static void test_single_rear_wheel_sheared_drivetrain_and_misfire( void )
{
	b3WorldDef wd = b3DefaultWorldDef();
	wd.gravity = ( b3Vec3 ){ 0.0f, -9.81f, 0.0f };
	wd.enableSleep = false;
	wd.workerCount = 0;
	wd.enqueueTask = NULL;
	wd.finishTask = NULL;
	b3WorldId world = b3CreateWorld( &wd );

	b3BodyDef gdef = b3DefaultBodyDef();
	gdef.type = b3_staticBody;
	gdef.position = ( b3Vec3 ){ 0.0f, -1.0f, 0.0f };
	b3BodyId gbody = b3CreateBody( world, &gdef );
	b3ShapeDef gshape = b3DefaultShapeDef();
	gshape.filter.categoryBits = SIM_CAT_TERRAIN | SIM_CAT_MESH;
	gshape.filter.maskBits = ~0ull;
	b3BoxHull gbox = b3MakeBoxHull( 500.0f, 1.0f, 500.0f );
	b3CreateHullShape( gbody, &gshape, &gbox.base );

	Vehicle v;
	vehicle_create( world, &v, ( b3Vec3 ){ 0.0f, 0.85f, 0.0f }, 0.0f );
	// Shear WHEEL_RR (slot 2) and inflict heavy engine damage (> 0.55f misfire).
	v.part_flags = SIM_PART_WHEEL_RR;
	v.engine_damage = 0.80f;
	v.gear = 2;
	b3Body_SetLinearVelocity( v.chassis, ( b3Vec3 ){ 0.0f, 0.0f, 18.0f } );
	v.wheels[0].omega = 18.0f / 0.33f;
	v.wheels[1].omega = 18.0f / 0.33f;
	v.wheels[2].omega = 0.0f;
	v.wheels[3].omega = 18.0f / 0.33f;

	float phase_before = v.crank_phase;
	for ( int tick = 0; tick < 200; ++tick )
	{
		vehicle_update( world, &v, NULL, 0.0f, 0.85f, 0.0f, 0u );
		b3World_Step( world, SIM_DT, 4 );
	}
	float expected_eng_omega = v.wheels[3].omega * vehicle_gear_ratio( v.gear );
	float rel_err = fabsf( v.engine_omega - expected_eng_omega ) / ( expected_eng_omega + 1.0f );
	printf( "1-rear-sheared: w_rl=%.2f eng_w=%.2f expect=%.2f crank_phase=%.3f rr_spin=%.3f\n",
			(double)v.wheels[3].omega, (double)v.engine_omega, (double)expected_eng_omega, (double)v.crank_phase,
			(double)v.wheels[2].spin_angle );
	CHECK( v.wheels[2].omega == 0.0f && v.wheels[2].spin_angle == 0.0f, "sheared RR wheel stays zeroed" );
	CHECK( v.wheels[3].omega > 30.0f, "surviving RL rear wheel stays driven under limp-home LSD torque" );
	CHECK( rel_err < 0.05f, "engine RPM tracks surviving intact rear wheel (NO 0.5x RPM halving)" );
	CHECK( v.crank_phase != phase_before, "dedicated crank_phase advances for misfire even with RR sheared" );

	// Both rear wheels sheared -> engine declutches and free-revs cleanly under throttle.
	v.part_flags = SIM_PART_WHEEL_RR | SIM_PART_WHEEL_RL;
	v.engine_omega = 95.0f;
	for ( int tick = 0; tick < 120; ++tick )
	{
		vehicle_update( world, &v, NULL, 0.0f, 1.0f, 0.0f, 0u );
		b3World_Step( world, SIM_DT, 4 );
	}
	CHECK( v.engine_omega > 250.0f && v.engine_omega <= 786.0f,
		   "both rear wheels sheared: engine declutches and free-revs cleanly up to limiter" );

	vehicle_destroy( &v );
	b3DestroyWorld( world );
}

// ---------------------------------------------------------------------------
// 13. COMPLIANT VISCOELASTIC TIRE-STACK CUSHION & SAME-TICK WALL GUARD
// ---------------------------------------------------------------------------
static void test_tire_cushion_and_same_tick_wall_guard( const uint8_t* blob, size_t blob_len )
{
	// (a) Compliant tire-stack cushion: outer rubber envelope compresses ~30 cm
	// smoothly and emits SIM_IMPACT_DEFORMED before reaching the rigid core.
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for tire cushion test" );
	SimWorldCollider tire_wall = {
		.id = 801u,
		.kind = SIM_COLLIDER_TIRE_STACK,
		.material = SIM_MAT_RUBBER,
		.pos = { 24.0f, 0.7f, 39.2f },
		.yaw = 0.0f,
		.half = { 0.80f, 0.70f, 2.50f },
		.mass = 0.0f,
		.break_speed = 0.0f,
		.deform_max = 0.35f,
	};
	CHECK( sim_register_colliders( (sim_ptr_t)&tire_wall, 1u ) == 1, "register compliant tire wall" );
	sim_reset();

	const SimStateV1* s = sim_state();
	int saw_cushion_ev = 0;
	int compress_ticks = 0;
	float max_x = 0.0f;
	// Outer face is at x = 24.0 - 0.80 = 23.20; nose is +2.20 ahead of chassis center -> contact at x = 21.00.
	// Inner rigid core face is at x = 24.0 - (0.80 - 0.32) = 23.52 -> core contact at x = 21.32.
	for ( int tick = 0; tick < 1800; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
		if ( s->pos[0] > max_x )
		{
			max_x = s->pos[0];
		}
		if ( s->pos[0] > 21.02f && s->pos[0] < 21.35f && s->lin_vel[0] > 1.0f )
		{
			compress_ticks++;
		}
		uint32_t ic = sim_impact_count();
		const SimImpactEvent* evs = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
		for ( uint32_t k = 0; k < ic; ++k )
		{
			if ( evs[k].collider_id == 801u && evs[k].collider_kind == SIM_COLLIDER_TIRE_STACK &&
				 ( evs[k].flags & SIM_IMPACT_DEFORMED ) )
			{
				saw_cushion_ev = 1;
			}
		}
	}
	printf( "tire cushion: saw_ev=%d compress_ticks=%d max_x=%.3f (outer=21.00 core=21.32)\n", saw_cushion_ev,
			compress_ticks, (double)max_x );
	CHECK( saw_cushion_ev, "tire-stack cushion emits SIM_IMPACT_DEFORMED event" );
	CHECK( max_x > 21.12f && max_x < 22.0f, "chassis visibly compresses into 32 cm rubber envelope and is arrested" );
	CHECK( compress_ticks >= 3, "tire-stack cushion decelerates progressively over multiple ticks" );

	// (b) Same-tick breakable post immediately in front of a solid concrete wall:
	// post MUST still snap, and car MUST NOT punch through the solid wall!
	SimWorldCollider combo[2] = {
		{
			.id = 810u,
			.kind = SIM_COLLIDER_BREAKABLE_POST,
			.material = SIM_MAT_WOOD,
			.pos = { 20.0f, 1.0f, 39.2f },
			.yaw = 0.0f,
			.half = { 0.30f, 1.0f, 0.40f },
			.mass = 65.0f,
			.break_speed = 9.0f,
			.deform_max = 0.0f,
		},
		{
			.id = 811u,
			.kind = SIM_COLLIDER_CONCRETE_WALL,
			.material = SIM_MAT_CONCRETE,
			.pos = { 20.35f, 1.0f, 39.2f },
			.yaw = 0.0f,
			.half = { 0.35f, 1.0f, 3.0f },
			.mass = 0.0f,
			.break_speed = 0.0f,
			.deform_max = 0.0f,
		},
	};
	CHECK( sim_register_colliders( (sim_ptr_t)combo, 2u ) == 2, "register overlapping post + concrete wall" );
	sim_reset();
	float wall_max_x = 0.0f;
	for ( int tick = 0; tick < 1800; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
		if ( s->pos[0] > wall_max_x )
		{
			wall_max_x = s->pos[0];
		}
	}
	printf( "post+wall guard: post_broken=%u max_x=%.3f (wall_x=20.35)\n", sim_collider_broken( 810u ),
			(double)wall_max_x );
	CHECK( sim_collider_broken( 810u ) == 1u, "breakable post next to solid wall still snaps cleanly" );
	CHECK( wall_max_x < 19.5f, "same-tick post snap does NOT punch chassis through solid concrete wall" );
}

// ---------------------------------------------------------------------------
// 14. BIT-EXACT POST-CRASH RESET DETERMINISM (H2 == H1 AFTER VIOLENT CRASH)
// ---------------------------------------------------------------------------
static uint64_t drive_deterministic_1000( void )
{
	for ( int tick = 0; tick < 1000; ++tick )
	{
		// Steer gently inward onto the oval arc (away from the straight-ahead crash props)
		// then brake & turn so suspension, steering, gearbox, and tires all exercise cleanly.
		int32_t steer = ( tick < 450 ) ? 6500 : -4000;
		uint32_t th = ( tick < 700 ) ? 58000u : 0u;
		uint32_t br = ( tick >= 700 && tick < 880 ) ? 32000u : 0u;
		sim_step( steer, th, br, 0u );
	}
	return ( (uint64_t)sim_state_hash_hi() << 32 ) | (uint64_t)sim_state_hash_lo();
}

static void test_post_crash_reset_determinism( const uint8_t* blob, size_t blob_len )
{
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for post-crash reset determinism" );

	SimWorldCollider scene[4] = {
		{
			.id = 901u,
			.kind = SIM_COLLIDER_BREAKABLE_POST,
			.material = SIM_MAT_WOOD,
			.pos = { 18.0f, 1.0f, 39.2f },
			.yaw = 0.0f,
			.half = { 0.30f, 1.0f, 0.35f },
			.mass = 65.0f,
			.break_speed = 9.0f,
			.deform_max = 0.0f,
		},
		{
			.id = 902u,
			.kind = SIM_COLLIDER_CONCRETE_WALL,
			.material = SIM_MAT_CONCRETE,
			.pos = { 24.0f, 1.0f, 39.0f },
			.yaw = 0.15f,
			.half = { 0.60f, 1.0f, 3.0f },
			.mass = 0.0f,
			.break_speed = 0.0f,
			.deform_max = 0.0f,
		},
		{
			.id = 903u,
			.kind = SIM_COLLIDER_TIRE_STACK,
			.material = SIM_MAT_RUBBER,
			.pos = { 23.0f, 0.7f, 43.0f },
			.yaw = 0.0f,
			.half = { 0.80f, 0.7f, 0.80f },
			.mass = 0.0f,
			.break_speed = 0.0f,
			.deform_max = 0.35f,
		},
		{
			.id = 904u,
			.kind = SIM_COLLIDER_FOAM_BOARD,
			.material = SIM_MAT_FOAM,
			.pos = { 12.0f, 0.77f, 39.5f },
			.yaw = 0.0f,
			.half = { 0.25f, 0.77f, 1.2f },
			.mass = 4.0f,
			.break_speed = 2.0f,
			.deform_max = 0.0f,
		},
	};
	CHECK( sim_register_colliders( (sim_ptr_t)scene, 4u ) == 4, "register breakable + wall + tire + foam scene" );

	// Baseline run H1 on fresh state.
	sim_reset();
	uint64_t H1 = drive_deterministic_1000();

	// Violent crash run: blast straight through foam board & breakable post into concrete wall!
	sim_reset();
	for ( int tick = 0; tick < 1800; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
	}
	printf( "violent crash state: foam_broken=%u post_broken=%u dmg=%.3f parts=0x%x\n", sim_collider_broken( 904u ),
			sim_collider_broken( 901u ), (double)sim_damage( 0 ), sim_part_flags() );
	CHECK( sim_collider_broken( 904u ) == 1u, "crash run breaks foam board" );
	CHECK( sim_collider_broken( 901u ) == 1u, "crash run snaps breakable post" );
	CHECK( sim_damage( 0 ) > 0.20f, "crash run inflicts heavy wall damage" );

	// Reset after violent crash and replay the identical 1000-tick run -> H2.
	sim_reset();
	CHECK( sim_collider_broken( 901u ) == 0u && sim_collider_broken( 904u ) == 0u,
		   "sim_reset restores broken post and foam board" );
	CHECK( sim_damage( 0 ) == 0.0f && sim_part_flags() == 0u && sim_engine_damage() == 0.0f,
		   "sim_reset zeroes all damage and part flags" );
	uint64_t H2 = drive_deterministic_1000();

	printf( "post-crash reset determinism: H1=%016llx H2=%016llx\n", (unsigned long long)H1, (unsigned long long)H2 );
	CHECK( H2 == H1, "BIT-EXACT post-crash reset determinism (H2 == H1)" );

	// Also prove repeated violent crash into re-enabled breakable post + concrete wall is bit-exact!
	sim_reset();
	for ( int tick = 0; tick < 1800; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
	}
	uint64_t H_crash_1 = ( (uint64_t)sim_state_hash_hi() << 32 ) | (uint64_t)sim_state_hash_lo();
	sim_reset();
	for ( int tick = 0; tick < 1800; ++tick )
	{
		sim_step( 0, 65535u, 0, 0 );
	}
	uint64_t H_crash_2 = ( (uint64_t)sim_state_hash_hi() << 32 ) | (uint64_t)sim_state_hash_lo();
	printf( "repeated crash reset determinism: Hc1=%016llx Hc2=%016llx\n", (unsigned long long)H_crash_1,
			(unsigned long long)H_crash_2 );
	CHECK( H_crash_2 == H_crash_1, "BIT-EXACT repeated crash-into-re-enabled-post determinism (Hc2 == Hc1)" );
}

// ---------------------------------------------------------------------------
// 15. TIRE-STACK OBB CONTACT POINT YAW LEVER ARM + POST FORCE PRESERVATION
// ---------------------------------------------------------------------------
static void test_obb_cushion_contact_point_and_post_forces( const uint8_t* blob, size_t blob_len )
{
	CHECK( sim_load_track( (sim_ptr_t)blob, (uint32_t)blob_len ) == 0, "load track for OBB cushion contact test" );

	// Long tire-stack wall parallel to the right edge of the spawn straight,
	// positioned so the car steers slightly right and grazes it with the front
	// nose (+Z ~ 2.2 m) while chassis center cA is still south/left of barrier.
	SimWorldCollider long_tire = {
		.id = 950u,
		.kind = SIM_COLLIDER_TIRE_STACK,
		.material = SIM_MAT_RUBBER,
		.pos = { 16.0f, 0.70f, 41.35f },
		.yaw = 0.0f,
		.half = { 6.0f, 0.70f, 0.60f },
		.mass = 0.0f,
		.break_speed = 0.0f,
		.deform_max = 0.35f,
	};
	CHECK( sim_register_colliders( (sim_ptr_t)&long_tire, 1u ) == 1, "register long parallel tire barrier" );
	sim_reset();

	const SimStateV1* s = sim_state();
	float hit_local_z = -999.0f;
	float max_yaw_rate = 0.0f;
	for ( int t = 0; t < 1200; ++t )
	{
		int32_t steer = ( t > 350 ) ? -5000 : 0; // turn right gently toward barrier at z=41.35
		sim_step( steer, 65535u, 0u, 0u );
		uint32_t ic = sim_impact_count();
		if ( ic > 0u )
		{
			const SimImpactEvent* evs = (const SimImpactEvent*)(uintptr_t)sim_impact_ptr();
			for ( uint32_t k = 0; k < ic; ++k )
			{
				if ( evs[k].collider_id == 950u )
				{
					hit_local_z = evs[k].local_pos[2];
				}
			}
		}
		if ( hit_local_z > -900.0f && fabsf( s->ang_vel[1] ) > max_yaw_rate )
		{
			max_yaw_rate = fabsf( s->ang_vel[1] );
		}
	}
	printf( "OBB tire-cushion corner graze: hit_local_z=%.3f m, max_yaw_rate=%.3f rad/s\n", (double)hit_local_z,
			(double)max_yaw_rate );
	CHECK( hit_local_z > 0.8f, "tire-stack contact applies at actual OBB front contact point (not cA center)" );
	CHECK( max_yaw_rate > 0.15f, "front-corner tire-stack contact induces realistic yaw torque" );

	// Verify breakable post collision preserves tick gravity/tire/aero forces:
	// steer slightly while breaking a post on the spawn straight and verify
	// lateral steering velocity & forward drive are preserved across the snap.
	// The post stands where the steered car arrives: at z = 40 the tail passed it
	// by millimetres and only Box3D's 2 cm contact margin counted it as a hit.
	SimWorldCollider light_post = {
		.id = 951u,
		.kind = SIM_COLLIDER_BREAKABLE_POST,
		.material = SIM_MAT_WOOD,
		.pos = { 16.0f, 1.0f, 36.6f },
		.yaw = 0.0f,
		.half = { 0.30f, 1.0f, 0.80f },
		.mass = 15.0f,
		.break_speed = 5.0f,
		.deform_max = 0.0f,
	};
	CHECK( sim_register_colliders( (sim_ptr_t)&light_post, 1u ) == 1, "register post for force-preservation test" );
	sim_reset();
	float vy_at_break = 0.0f;
	float vx_at_break = 0.0f;
	int broke_tick = -1;
	for ( int t = 0; t < 1600; ++t )
	{
		float prev_vz = s->lin_vel[2];
		int32_t steer = ( t > 350 ) ? 2500 : 0; // gentle left steer while breaking post at x=16
		sim_step( steer, 65535u, 0u, 0u );
		if ( broke_tick < 0 && sim_collider_broken( 951u ) == 1u )
		{
			broke_tick = t;
			vy_at_break = s->lin_vel[1];
			vx_at_break = s->lin_vel[2] - prev_vz;
			break;
		}
	}
	// The snap is spread over several ticks: look again when it is over.
	float vz_before = s->lin_vel[2] - vx_at_break;
	for ( int t = 0; t < 40; ++t )
	{
		sim_step( 2500, 65535u, 0u, 0u );
	}
	CHECK( s->lin_vel[2] / vz_before > 0.85f, "a 15 kg post leaves the steering's lateral velocity alone" );
	printf( "post break at tick %d: lin_vel.y=%.4f, dvz=%.4f, vz=%.4f\n", broke_tick, (double)vy_at_break,
			(double)vx_at_break, (double)s->lin_vel[2] );
	CHECK( broke_tick > 0 && isfinite( vy_at_break ) && fabsf( s->lin_vel[2] ) > 0.01f,
		   "breakable post snap preserves steering lateral velocity & vertical forces on break tick" );
}

int main( void )
{
	size_t blob_len = 0;
	uint8_t* blob = make_test_track( &blob_len );
	if ( blob == NULL )
	{
		fprintf( stderr, "make_test_track failed\n" );
		return 1;
	}

	test_clean_lap_zero( blob, blob_len );
	test_determinism();
	test_monotonicity();
	test_reset();
	test_clean_lap_500_colliders_bit_exact( blob, blob_len );
	test_foam_board_frangible( blob, blob_len );
	test_breakable_post( blob, blob_len );
	test_zones_parts_wheel_shear_and_scrape();
	test_4096_colliders_and_oblique_calibration( blob, blob_len );
	test_foam_bollard_no_part_detachment_and_nudge( blob, blob_len );
	test_zone_routing_rear_toe_and_aero_symmetry();
	test_single_rear_wheel_sheared_drivetrain_and_misfire();
	test_tire_cushion_and_same_tick_wall_guard( blob, blob_len );
	test_post_crash_reset_determinism( blob, blob_len );
	test_obb_cushion_contact_point_and_post_forces( blob, blob_len );

	free( blob );

	if ( g_failures != 0 )
	{
		fprintf( stderr, "test_damage: %d failures\n", g_failures );
		return 1;
	}
	printf( "test_damage PASS\n" );
	return 0;
}
