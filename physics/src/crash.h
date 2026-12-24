// crash.h — everything solid the car can hit except the landscape mesh.
//
// The car meets props and world colliders through a crush contact solved here,
// not through Box3D: a capped force over a real crush distance instead of a
// one-tick stop. Box3D keeps the chassis against the landscape mesh and runs
// the MOVABLE objects once they have been knocked loose. Design notes:
// docs/SOFTBODY.md "Phase 3".

#ifndef SIM_CRASH_H
#define SIM_CRASH_H

#include "vehicle.h"

// Box3D filter bit of every solid object body. The chassis hull never collides
// with it and no wheel ray sees it.
#define SIM_CAT_SOLID 0x0008ull

#define SIM_MAX_AWAKE 32u
#define SIM_MAX_CRUSH 24u
#define SIM_MAX_PULSES 8u
#define SIM_MAX_NEIGHBOURS 64u

enum
{
	SIM_MOVABLE_HOME = 0,  // where the layout put it, solid
	SIM_MOVABLE_AWAKE = 1, // a dynamic Box3D body
	SIM_MOVABLE_REST = 2,  // came to rest somewhere else, solid again
};

// One MOVABLE collider (kind 10).
typedef struct Movable
{
	uint32_t col;		 // index into CrashWorld.cols
	uint32_t state;		 // SIM_MOVABLE_*
	uint32_t just_moved; // knocked loose during the current tick
	uint32_t record;	 // index into CrashWorld.moved once it has moved
	uint32_t awake_ticks;
	uint32_t slow_ticks;
	b3Vec3 lean_pos; // where the car last leaned on it
	uint32_t leans;	 // how often it did there without moving it
	b3Vec3 home;
	b3Quat quat;
	b3Vec3 vel;
	b3Vec3 scan_pos; // centre of the last neighbour scan
	uint32_t scan_valid;
	uint32_t nb_count;
	uint16_t nb[SIM_MAX_NEIGHBOURS]; // things it could knock over from there
} Movable;

// A crush contact between the car and one solid object. It lives as long as the
// two boxes overlap and keeps the face it entered through.
typedef struct CrushContact
{
	SimColliderRuntime* col; // NULL = free
	uint8_t on_car;			 // the face belongs to the car hull, else to the object
	uint8_t axis;			 // 0..2
	uint8_t rebounded;		 // the spring-back has been spent
	uint8_t touched;		 // seen this tick
	float sign;
	float set;	  // depth already crushed flat (m)
	float v_hit;  // approach speed this crush started with (m/s)
} CrushContact;

// A momentum change spread over several ticks (sheared posts, car contact).
typedef struct CrushPulse
{
	b3Vec3 impulse; // per tick (N s)
	b3Vec3 local;	// chassis-local point of application
	uint32_t ticks; // left
} CrushPulse;

typedef struct CrashWorld
{
	b3WorldId world;
	Vehicle* vehicle;
	float floor_y;

	SimColliderRuntime* props;
	uint32_t prop_count;
	SimColliderRuntime* cols;
	uint32_t col_count;

	Movable* movables;
	uint32_t movable_count;
	uint16_t awake[SIM_MAX_AWAKE]; // movable indices, oldest first
	uint32_t awake_count;
	uint32_t dirty; // the Box3D world holds more than ground and chassis

	// Objects around the car, refreshed when it has moved SIM_NEAR_MARGIN.
	b3Vec3 near_center;
	uint32_t near_valid;
	uint32_t near_count;
	uint32_t near_soft_count;
	uint16_t near[2u * SIM_MAX_WORLD_COLLIDERS];	  // solids: props first, then world
	uint16_t near_soft[SIM_MAX_WORLD_COLLIDERS]; // foam boards and bollards

	CrushContact contacts[SIM_MAX_CRUSH];
	CrushPulse pulses[SIM_MAX_PULSES];

	SimMovedObject moved[SIM_MAX_WORLD_COLLIDERS];
	uint32_t moved_count;
} CrashWorld;

// Point the module at a freshly built world. Keeps the registered colliders.
void crash_bind( CrashWorld* c, b3WorldId world, Vehicle* v, float floor_y );

// Fill the derived fields of a parsed collider (axes, radius, defaults).
void crash_init_collider( SimColliderRuntime* e );

// Rebuild the movable table after `cols` changed. Returns 0, or -1 on no memory.
int crash_set_colliders( CrashWorld* c, SimColliderRuntime* cols, uint32_t count );

// Everything back to where the layout put it. The caller rebuilds the Box3D
// world first when `dirty` is set.
void crash_reset( CrashWorld* c );

// Before b3World_Step: crush contacts, pulses, wake and chain logic.
void crash_pre_step( CrashWorld* c, SimImpactSink* sink );

// After b3World_Step: foam boards and bollards, poses, settling.
void crash_post_step( CrashWorld* c, SimImpactSink* sink );

// Spread an impulse on the car over as many ticks as a sane g load needs.
void crash_push_car( CrashWorld* c, b3Vec3 impulse, b3Vec3 local, float peak_g );

// The part of such impulses still to come along `n` (N s).
float crash_pending_push( const CrashWorld* c, b3Vec3 n );

void crash_free( CrashWorld* c );

#endif // SIM_CRASH_H
