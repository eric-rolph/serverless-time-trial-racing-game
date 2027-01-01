// sim.h — public C API of the deterministic physics kernel.
//
// This is the single authority for SIM_TICK_RATE / SIM_DT and the SimStateV1
// layout. See docs/CONTRACTS.md §1 (binding).

#ifndef SIM_SIM_H
#define SIM_SIM_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

// ---------------------------------------------------------------------------
// Constants (CONTRACTS §2)
// ---------------------------------------------------------------------------

#define SIM_TICK_RATE 400

// A single float literal, defined once. Never computed as 1.0/400.0 at runtime.
#define SIM_DT 0.0025f

#define SIM_ABI_VERSION 1u

// ---------------------------------------------------------------------------
// Status bits (CONTRACTS §1.3)
// ---------------------------------------------------------------------------

#define SIM_STATUS_RUNNING 0x00000001u
#define SIM_STATUS_LAP_COMPLETE 0x00000002u
#define SIM_STATUS_OFF_TRACK 0x00000004u
#define SIM_STATUS_LAP_INVALID 0x00000008u
#define SIM_STATUS_LIMITS 0x00000010u // ABI 1.9: this lap broke the track limits, it cannot be ranked
#define SIM_STATUS_ERROR 0x80000000u

// Input flag bits (CONTRACTS §2)
#define SIM_FLAG_HANDBRAKE 0x0001u
// Sequential gearbox shift requests (docs/DRIVETRAIN.md §1). The kernel
// EDGE-DETECTS these: a rising edge (0 -> 1 vs the previous tick) is one
// shift request; holding the bit does nothing further. Part of the
// deterministic input log, so replays are bit-honest by construction.
#define SIM_FLAG_SHIFT_UP 0x0002u
#define SIM_FLAG_SHIFT_DOWN 0x0004u
#define SIM_FLAG_DRS 0x0008u   // ABI 1.9: open both wings (works inside a zone only)
#define SIM_FLAG_BOOST 0x0010u // ABI 1.9: spend the energy store

// ABI 1.11: live controls, on tracks with SIM_FEATURE_CONTROLS only. Bits 8-11
// name a control (SIM_CTL_*, 0 = none), bit 12 is the direction (0 = one step
// up, 1 = one step down). The kernel acts when these five bits differ from the
// previous tick's: one step per change, holding does nothing further. A step
// beyond a limit, an unknown control and every tick on a track without the
// feature do nothing and leave the state hash as it is.
#define SIM_FLAG_CTL_SHIFT 8
#define SIM_FLAG_CTL_WHICH 0x0F00u
#define SIM_FLAG_CTL_DOWN 0x1000u
#define SIM_FLAG_CTL_FIELD 0x1F00u

#define SIM_CTL_BRAKE_BALANCE 1u   // -4..4 points of front share from 58 %, as in the setup
#define SIM_CTL_BRAKE_MIGRATION 2u // -3..3 balance toward the rear (+) as the pedal comes off (needs SIM_FEATURE_CAR2)
#define SIM_CTL_DIFF_ENTRY 3u	   // -3..3 locking off the throttle
#define SIM_CTL_DIFF_MID 4u		   // -3..3 preload
#define SIM_CTL_DIFF_EXIT 5u	   // -3..3 locking under power
#define SIM_CTL_RECOVERY 6u		   // -3..3 how hard the motor holds the car back off the throttle (SIM_FEATURE_CAR2)
#define SIM_CTL_DEPLOY 7u		   // -2..2 how much of the deployment map is asked for (SIM_FEATURE_CAR2)
#define SIM_CTL_COUNT 8u

// ---------------------------------------------------------------------------
// SimStateV1 (CONTRACTS §1.2) — packed little-endian, fixed offsets, 200 bytes
// ---------------------------------------------------------------------------

#define SIM_WHEEL_COUNT 4

// Per-wheel state block: 8 floats = 32 bytes.
typedef struct SimWheelStateV1
{
	float pos[3];			 // wheel center, world space (m)
	float spin_angle;		 // accumulated spin (rad), wrapped
	float steer_angle;		 // steering angle (rad)
	float susp_compression;	 // suspension compression (m), 0 = fully extended
	float slip_ratio;		 // longitudinal slip ratio
	float slip_angle;		 // lateral slip angle (rad)
} SimWheelStateV1;

typedef struct SimStateV1
{
	uint32_t tick;								  // offset 0
	float pos[3];								  // offset 4   chassis position (m)
	float quat[4];								  // offset 16  chassis orientation (x,y,z,w)
	float lin_vel[3];							  // offset 32  linear velocity (m/s)
	float ang_vel[3];							  // offset 44  angular velocity (rad/s)
	SimWheelStateV1 wheels[SIM_WHEEL_COUNT];	  // offset 56  4 * 32 = 128 bytes
	float speed;								  // offset 184 speed (m/s)
	float lap_progress;							  // offset 188 [0,1]
	uint32_t checkpoint_mask;					  // offset 192
	uint32_t lap_time_ticks;					  // offset 196 valid on LAP_COMPLETE
} SimStateV1;

_Static_assert( sizeof( SimWheelStateV1 ) == 32, "SimWheelStateV1 must be 32 bytes" );
_Static_assert( offsetof( SimStateV1, tick ) == 0, "tick offset" );
_Static_assert( offsetof( SimStateV1, pos ) == 4, "pos offset" );
_Static_assert( offsetof( SimStateV1, quat ) == 16, "quat offset" );
_Static_assert( offsetof( SimStateV1, lin_vel ) == 32, "lin_vel offset" );
_Static_assert( offsetof( SimStateV1, ang_vel ) == 44, "ang_vel offset" );
_Static_assert( offsetof( SimStateV1, wheels ) == 56, "wheels offset" );
_Static_assert( offsetof( SimStateV1, speed ) == 184, "speed offset" );
_Static_assert( offsetof( SimStateV1, lap_progress ) == 188, "lap_progress offset" );
_Static_assert( offsetof( SimStateV1, checkpoint_mask ) == 192, "checkpoint_mask offset" );
_Static_assert( offsetof( SimStateV1, lap_time_ticks ) == 196, "lap_time_ticks offset" );
_Static_assert( sizeof( SimStateV1 ) == 200, "SimStateV1 must be 200 bytes" );

// ---------------------------------------------------------------------------
// Kernel API (CONTRACTS §1.1). On wasm these are the module exports
// (via src/wasm_api.c); natively they are called directly by the tests.
// ---------------------------------------------------------------------------

// Pointer-sized integer for buffer addresses. On wasm32 uintptr_t IS uint32_t,
// so the wasm export signatures match CONTRACTS §1.1 exactly (i32 params and
// results). Native (x64) test builds get full-width pointers.
typedef uintptr_t sim_ptr_t;

// = SIM_ABI_VERSION
uint32_t sim_abi_version( void );

// Allocate a buffer inside the kernel heap for host→kernel data (track blob,
// input log). Returns 0 on failure. Never freed individually in v1.
sim_ptr_t sim_alloc( uint32_t len );

// Parse a TRK1 blob (CONTRACTS §8), build the static collision world and the
// vehicle. 0 = ok, <0 = error (see SIM_ERR_*). Implicitly resets.
int32_t sim_load_track( sim_ptr_t ptr, uint32_t len );

#define SIM_ERR_BAD_MAGIC ( -1 )
#define SIM_ERR_BAD_VERSION ( -2 )
#define SIM_ERR_TRUNCATED ( -3 )
#define SIM_ERR_BAD_COUNTS ( -4 )
#define SIM_ERR_ALLOC ( -5 )
#define SIM_ERR_BAD_GEOMETRY ( -6 )
#define SIM_ERR_BAD_CHUNK ( -7 )	// TRK1 v3: a chunk is cut short, repeated or malformed
#define SIM_ERR_BAD_FEATURES ( -8 ) // TRK1 v3: asks for a feature this kernel does not have

// Car to spawn pose, tick = 0, lap state cleared.
void sim_reset( void );

// One 400 Hz tick with quantized inputs (CONTRACTS §2):
//   steer:    i16 range −32767..32767 → −1..1 (passed as i32)
//   throttle: u16 0..65535 → 0..1
//   brake:    u16 0..65535 → 0..1
//   flags:    u16 bitfield, bit 0 = handbrake
// Returns status bits (CONTRACTS §1.3).
uint32_t sim_step( int32_t steer, uint32_t throttle, uint32_t brake, uint32_t flags );

// Run tick_count 8-byte records {i16 steer, u16 throttle, u16 brake, u16 flags}
// at max speed. Does NOT reset first — the host calls sim_reset() before this.
// Returns the final status bits (ORed lap-completion bits are sticky, see NOTES).
uint32_t sim_replay( sim_ptr_t log_ptr, uint32_t tick_count );

// Pointer (wasm linear-memory offset / native address) to the SimStateV1 block.
sim_ptr_t sim_state_ptr( void );
uint32_t sim_state_size( void );

// FNV-1a-64 over: tick, chassis pos/quat/vel/angvel, all wheel state,
// checkpoint mask (CONTRACTS §1.4). Recomputed on demand, split for JS.
uint32_t sim_state_hash_lo( void );
uint32_t sim_state_hash_hi( void );

// Lap time in ticks; valid when the last sim_step returned LAP_COMPLETE.
uint32_t sim_lap_time_ticks( void );

// Steering rack torque (Nm at the rim) for force feedback. Output-only —
// reads never affect simulation or hashes. Added in ABI 1.1; hosts may ignore.
float sim_ffb_torque( void );

// Tire tread surface temperature (deg C) for wheel 0-3 (FR FL RR RL); out of
// range (or no loaded world) returns 0. Output-only — reads never affect
// simulation or hashes. Added in ABI 1.2 (additive); hosts may ignore.
float sim_tire_temp( uint32_t wheel );

// Optional ABI 1.5. Set the practice condition AFTER loading a track.
// A new track is dry. Reset and replay preserve wetness (0 dry, 1 wet).
void sim_set_wetness( float wetness );
// Read-only telemetry. No world or invalid wheel index returns 0.
float sim_tire_load( uint32_t wheel );        // vertical reaction, N
float sim_tire_fx( uint32_t wheel );          // mean force along wheel, N (+forward)
float sim_tire_fy( uint32_t wheel );          // mean force across wheel, N (+left)
float sim_tire_utilization( uint32_t wheel ); // fraction of estimated local peak, 0..1
float sim_tire_grip( uint32_t wheel );        // thermal multiplier alone, 0.88..1
float sim_tire_core( uint32_t wheel );        // carcass temperature, deg C

// Deterministic crash-damage readout (docs/SOFTBODY.md Phase 2) for the HUD:
//   component 0 → overall damage (0..1)
//   component 1 → steering damage (0..1)
//   component 2 → |front toe damage| (rad)
//   component 3 → |rear toe damage| (rad)
// Out of range (or no loaded world) returns 0. Output-only — reads never affect
// simulation or hashes (the damage state itself is part of the hashed dynamics,
// like tire temperature). Added in ABI 1.3 (additive); hosts may ignore.
float sim_damage( uint32_t component );

// Engine speed in rpm (docs/DRIVETRAIN.md §4) for the HUD / auto-shifter /
// audio. No loaded world returns 0. Output-only — reads never affect
// simulation or hashes (engine speed is deterministic dynamics state like
// tire temperature). Added in ABI 1.4 (additive); hosts may ignore.
float sim_rpm( void );

// Engaged gear: 0 = reverse, 1..8 forward (docs/DRIVETRAIN.md §4). During a
// shift the outgoing gear is reported until the new gear engages. No loaded
// world returns 1 (the spawn gear). Output-only. Added in ABI 1.4 (additive).
int32_t sim_gear( void );

// ---------------------------------------------------------------------------
// ABI 1.6 (additive): Full-World Collidable & Destructible Registry, Impact
// Event Ring Buffer, and 10-Zone / Per-Wheel Mechanical Damage Telemetry.
// ---------------------------------------------------------------------------

#define SIM_MAX_WORLD_COLLIDERS 4096u

// World collider kinds
#define SIM_COLLIDER_TIRE_STACK      0u
#define SIM_COLLIDER_ARMCO_RAIL      1u
#define SIM_COLLIDER_CONCRETE_WALL   2u
#define SIM_COLLIDER_TREE_TRUNK      3u
#define SIM_COLLIDER_BOULDER         4u
#define SIM_COLLIDER_FOAM_BOARD      5u
#define SIM_COLLIDER_FLEX_BOLLARD    6u
#define SIM_COLLIDER_BREAKABLE_POST  7u
#define SIM_COLLIDER_FLOODLIGHT_MAST 8u
#define SIM_COLLIDER_CAR             9u
#define SIM_COLLIDER_MOVABLE         10u // ABI 1.8: solid until hit hard, then a loose rigid body
#define SIM_COLLIDER_TERRAIN         0xFFFFu

// Collider surface materials
#define SIM_MAT_RUBBER   0u
#define SIM_MAT_STEEL    1u
#define SIM_MAT_CONCRETE 2u
#define SIM_MAT_WOOD     3u
#define SIM_MAT_ROCK     4u
#define SIM_MAT_FOAM     5u
#define SIM_MAT_PLASTIC  6u

// Packed 48-byte world collider descriptor passed to sim_register_colliders.
typedef struct SimWorldCollider
{
	uint32_t id;        // offset 0
	uint16_t kind;      // offset 4: 0..8 or 10 (SIM_COLLIDER_*)
	uint16_t material;  // offset 6: 0..6 (SIM_MAT_*)
	float pos[3];       // offset 8  world center (m)
	float yaw;          // offset 20 radians about +Y
	float half[3];      // offset 24 half-extents (m)
	float mass;         // offset 36 kg
	float break_speed;  // offset 40 m/s (0 = immovable or static deformable barrier)
	float deform_max;   // offset 44 m the object itself can be crushed
} SimWorldCollider;

_Static_assert( offsetof( SimWorldCollider, id ) == 0, "SimWorldCollider.id offset" );
_Static_assert( offsetof( SimWorldCollider, kind ) == 4, "SimWorldCollider.kind offset" );
_Static_assert( offsetof( SimWorldCollider, material ) == 6, "SimWorldCollider.material offset" );
_Static_assert( offsetof( SimWorldCollider, pos ) == 8, "SimWorldCollider.pos offset" );
_Static_assert( offsetof( SimWorldCollider, yaw ) == 20, "SimWorldCollider.yaw offset" );
_Static_assert( offsetof( SimWorldCollider, half ) == 24, "SimWorldCollider.half offset" );
_Static_assert( offsetof( SimWorldCollider, mass ) == 36, "SimWorldCollider.mass offset" );
_Static_assert( offsetof( SimWorldCollider, break_speed ) == 40, "SimWorldCollider.break_speed offset" );
_Static_assert( offsetof( SimWorldCollider, deform_max ) == 44, "SimWorldCollider.deform_max offset" );
_Static_assert( sizeof( SimWorldCollider ) == 48, "SimWorldCollider must be 48 bytes" );

// Per-tick impact event ring buffer (cleared at the start of every sim_step).
#define SIM_MAX_IMPACTS      32u
#define SIM_IMPACT_BROKEN    0x1u
#define SIM_IMPACT_DEFORMED  0x2u
#define SIM_IMPACT_WHEEL_OFF 0x4u
#define SIM_IMPACT_PART_OFF  0x8u
#define SIM_IMPACT_REMOTE    0x10u // ABI 1.8: a loose object hit this one, the car did not

typedef struct SimImpactEvent
{
	float world_pos[3];     // offset 0
	float local_pos[3];     // offset 12
	float world_normal[3];  // offset 24 (points inward onto car)
	float approach_speed;   // offset 36 (m/s)
	float impulse;          // offset 40 (N*s estimate)
	uint32_t collider_id;   // offset 44 (0xFFFFFFFF = terrain, 0x80000000|i = TRK1 prop i)
	uint16_t collider_kind; // offset 48 (0..10, 0xFFFF = terrain)
	uint16_t material;      // offset 50 (0..6)
	uint32_t flags;         // offset 52 (SIM_IMPACT_*)
} SimImpactEvent;

_Static_assert( offsetof( SimImpactEvent, world_pos ) == 0, "SimImpactEvent.world_pos offset" );
_Static_assert( offsetof( SimImpactEvent, local_pos ) == 12, "SimImpactEvent.local_pos offset" );
_Static_assert( offsetof( SimImpactEvent, world_normal ) == 24, "SimImpactEvent.world_normal offset" );
_Static_assert( offsetof( SimImpactEvent, approach_speed ) == 36, "SimImpactEvent.approach_speed offset" );
_Static_assert( offsetof( SimImpactEvent, impulse ) == 40, "SimImpactEvent.impulse offset" );
_Static_assert( offsetof( SimImpactEvent, collider_id ) == 44, "SimImpactEvent.collider_id offset" );
_Static_assert( offsetof( SimImpactEvent, collider_kind ) == 48, "SimImpactEvent.collider_kind offset" );
_Static_assert( offsetof( SimImpactEvent, material ) == 50, "SimImpactEvent.material offset" );
_Static_assert( offsetof( SimImpactEvent, flags ) == 52, "SimImpactEvent.flags offset" );
_Static_assert( sizeof( SimImpactEvent ) == 56, "SimImpactEvent must be 56 bytes" );

// 10 structural damage zones
#define SIM_ZONE_COUNT        10u
#define SIM_ZONE_FRONT_CENTER 0u
#define SIM_ZONE_FRONT_LEFT   1u
#define SIM_ZONE_FRONT_RIGHT  2u
#define SIM_ZONE_SIDE_LEFT    3u
#define SIM_ZONE_SIDE_RIGHT   4u
#define SIM_ZONE_REAR_LEFT    5u
#define SIM_ZONE_REAR_RIGHT   6u
#define SIM_ZONE_REAR_CENTER  7u
#define SIM_ZONE_UNDERBODY    8u
#define SIM_ZONE_ROOF_HALO    9u

// Detachable part & sheared wheel bit flags (sim_part_flags)
#define SIM_PART_FRONT_WING_L ( 1u << 0 )
#define SIM_PART_FRONT_WING_R ( 1u << 1 )
#define SIM_PART_NOSE_CONE    ( 1u << 2 )
#define SIM_PART_REAR_WING    ( 1u << 3 )
#define SIM_PART_SIDEPOD_L    ( 1u << 4 )
#define SIM_PART_SIDEPOD_R    ( 1u << 5 )
#define SIM_PART_MIRROR_L     ( 1u << 6 )
#define SIM_PART_MIRROR_R     ( 1u << 7 )
#define SIM_PART_ENGINE_COVER ( 1u << 8 )
#define SIM_PART_DIFFUSER     ( 1u << 9 )
#define SIM_PART_WHEEL_FR     ( 1u << 10 )
#define SIM_PART_WHEEL_FL     ( 1u << 11 )
#define SIM_PART_WHEEL_RR     ( 1u << 12 )
#define SIM_PART_WHEEL_RL     ( 1u << 13 )

// Register up to SIM_MAX_WORLD_COLLIDERS world colliders (48-byte records).
// Replaces any previously registered world colliders. Returns registered count
// (>= 0) on success or < 0 on error.
int32_t sim_register_colliders( sim_ptr_t ptr, uint32_t count );

// Impact events emitted during the most recent sim_step().
uint32_t sim_impact_count( void );
sim_ptr_t sim_impact_ptr( void );

// Per-zone structural damage [0..1] for zone 0..9.
float sim_zone_damage( uint32_t zone );

// Bitmask of detached bodywork parts and sheared wheels (SIM_PART_*).
uint32_t sim_part_flags( void );

// Per-wheel mechanical damage telemetry (0=FR, 1=FL, 2=RR, 3=RL).
float sim_wheel_damage( uint32_t wheel );
float sim_wheel_toe( uint32_t wheel );
float sim_wheel_camber( uint32_t wheel );

// Engine/radiator damage [0..1] and metal-on-asphalt scrape intensity [0..1].
float sim_engine_damage( void );
float sim_scrape_intensity( void );

// Returns 1 if the registered world collider with `id` is currently broken, else 0.
uint32_t sim_collider_broken( uint32_t id );

// ---------------------------------------------------------------------------
// ABI 1.7 (additive, AI Race Mode — never called during Time Trial replays):
//   sim_set_grid_pose: spawn cleanly in any standing grid slot (x, y, z, yaw).
//   sim_apply_car_contact: apply genuine 3D Box3D impulse + tuned wheel-to-wheel
//     damage (light bumps < 4.6 m/s stay undamaged; real shunts deform/detach).
//   sim_set_draft_factor: slipstream drag multiplier [0.82..1.0] & dirty-air
//     front aero multiplier [0.85..1.0] (1.0 = clean air, zero Time Trial impact).
// ---------------------------------------------------------------------------
void sim_set_grid_pose( float x, float y, float z, float yaw );
// Local AI race only. Preview the nearer edge (opposite = 0) or the other
// edge (1). Four floats x,y,z,yaw, valid until the next call, or null.
// After a traffic check, stand the car there without resetting the stint.
// Returns 1 on success, 0 without changing state for an invalid request.
sim_ptr_t sim_rejoin_pose( int32_t opposite );
int32_t sim_rejoin( int32_t opposite );
void sim_apply_car_contact( float world_x, float world_y, float world_z,
							float normal_x, float normal_y, float normal_z,
							float approach_speed, float impulse_mag, uint32_t other_id );
void sim_set_draft_factor( float drag_scale, float front_aero_scale );
void sim_pit_repair( void );
void sim_set_pit_surface( uint32_t on_pit_asphalt );

// ---------------------------------------------------------------------------
// ABI 1.8 (additive): MOVABLE colliders. A kind 10 collider is solid until the
// car (or another loose object) hits it at break_speed or more. Then it is a
// rigid body of its real mass until it comes to rest, where it is solid again
// and can be hit again. At most 32 are loose at a time; the oldest settles
// first. sim_reset and sim_set_grid_pose put every one of them back.
// ---------------------------------------------------------------------------
#define SIM_MOVED_AWAKE 0x1u // still moving
#define SIM_MOVED_JUST  0x2u // knocked loose during the last sim_step

typedef struct SimMovedObject
{
	uint32_t id;    // offset 0
	uint32_t flags; // offset 4  SIM_MOVED_*
	float pos[3];   // offset 8  world centre of the box (m)
	float quat[4];  // offset 20 orientation (x,y,z,w)
	float vel[3];   // offset 36 linear velocity (m/s)
} SimMovedObject;

_Static_assert( offsetof( SimMovedObject, pos ) == 8, "SimMovedObject.pos offset" );
_Static_assert( offsetof( SimMovedObject, quat ) == 20, "SimMovedObject.quat offset" );
_Static_assert( offsetof( SimMovedObject, vel ) == 36, "SimMovedObject.vel offset" );
_Static_assert( sizeof( SimMovedObject ) == 48, "SimMovedObject must be 48 bytes" );

// Every collider that has left its place since the last reset, in the order
// they were first knocked loose. Output only.
uint32_t sim_moved_count( void );
sim_ptr_t sim_moved_ptr( void );

// ---------------------------------------------------------------------------
// ABI 1.9 (additive): DRS, energy store, tyre compounds and wear, track limits.
// ---------------------------------------------------------------------------

// Zones along the lap, worked out from the centre line at track load. Distances
// in metres along the centre line from the start line; end_s < start_s when a
// zone crosses it.
#define SIM_MAX_DRS_ZONES 2u

typedef struct SimDrsZone
{
	float detect_s;
	float start_s;
	float end_s;
	float length;
} SimDrsZone;

_Static_assert( sizeof( SimDrsZone ) == 16, "SimDrsZone must be 16 bytes" );

uint32_t sim_drs_zone_count( void );
sim_ptr_t sim_drs_zone_ptr( void );

// Wing position: 0 shut .. 1 open. It opens while SIM_FLAG_DRS is held inside a
// zone, shuts on brake or lift and then stays shut until the flag is released
// or the zone ends.
float sim_drs_open( void );

// ABI 1.10: signed setup detents. Only before the first tick, after reset/grid placement.
// Returns 1 on success, 0 for invalid settings or a car already under way.
int32_t sim_set_setup( int32_t wing, int32_t bias, int32_t gearing );

#ifdef SIM_PRACTICE_BALANCE
// Private practice binary only. After load/reset/grid, before tick one.
// Each signed detent is -1, 0 or +1. Rejection leaves both unchanged.
int32_t sim_set_practice_balance( int32_t roll, int32_t coast );
#endif

// Energy store 0..1 (4 MJ), full at reset. Braking recovers up to 350 kW.
// SIM_FLAG_BOOST requests up to 350 kW above 50 km/h. On a track with
// SIM_FEATURE_CAR2 the kernel also deploys by its own map at full throttle
// without the flag, and harvests at part throttle and off the throttle.
float sim_energy( void );
float sim_boost( void ); // 0..1, how hard the motor pushes right now

#define SIM_COMPOUND_SOFT 0u
#define SIM_COMPOUND_MEDIUM 1u
#define SIM_COMPOUND_HARD 2u
#define SIM_COMPOUND_COUNT 3u

// Session conditions like the wetness: set after loading a track, kept by reset.
// A new track is on medium tyres that never wear, which is what ranked laps use.
// `rate` 0 switches wear off, 1 is the normal rate (a medium set loses about 6 %
// of its grip in 12 laps), 2 twice that.
void sim_set_compound( uint32_t compound );
void sim_set_wear( float rate );
float sim_tire_wear( uint32_t wheel ); // 0 new .. 1 worn out
float sim_tire_flat( uint32_t wheel ); // flat spot, 0..1

// Read-only brake/wheel/ERS telemetry (additive; never affects simulation or hashes).
float sim_brake_temp( uint32_t wheel );     // rotor temperature (deg C; 25 if unavailable)
float sim_brake_pressure( void );           // hydraulic line pressure 0..1
float sim_wheel_omega( uint32_t wheel );    // wheel angular speed (rad/s)
uint32_t sim_wheel_contact( uint32_t wheel ); // 1 if wheel is in road contact, else 0
float sim_harvested( void );                // cumulative energy harvested this lap (J)

#define SIM_SURFACE_ROAD 0u
#define SIM_SURFACE_KERB 1u
#define SIM_SURFACE_GRASS 2u
uint32_t sim_tire_surface( uint32_t wheel ); // what the wheel runs over

// Track limits. An excursion is all four wheels beyond the road edge plus the
// kerb band for more than 0.25 s. One longer than 1 s, or the third in a lap,
// sets SIM_STATUS_LIMITS until the next start-line crossing. The 2 s after a
// contact with another car do not count.
#define SIM_LIMIT_COUNT 0u	 // excursions in this lap
#define SIM_LIMIT_LONGEST 1u // the longest one, ticks
#define SIM_LIMIT_NOW 2u	 // ticks outside right now
#define SIM_LIMIT_TOTAL 3u	 // excursions since the last reset
uint32_t sim_limits( uint32_t which );

// ---------------------------------------------------------------------------
// ABI 1.11 (additive): track version 3, feature bits, live controls.
// ---------------------------------------------------------------------------

// Feature bits of a version 3 track (SRF1 chunk, CONTRACTS §8). A version 1 or
// 2 track has none. With every bit off a version 3 track drives exactly like
// the same bytes marked version 2.
#define SIM_FEATURE_CONTROLS ( 1u << 0 )  // live controls
#define SIM_FEATURE_SURFACE ( 1u << 1 )	  // surface map, materials, track limit (package 1)
#define SIM_FEATURE_CAR2 ( 1u << 2 )	  // energy rule, brake migration (package 2)
#define SIM_FEATURE_TYRE2 ( 1u << 3 )	  // pressure, zones, layers (package 3)
#define SIM_FEATURE_RELIEF ( 1u << 4 )	  // kerb kinds, relief by material (package 4)
#define SIM_FEATURE_ROADSTATE ( 1u << 5 ) // rubber, loose, fine (package 6)
#define SIM_FEATURE_TYRELIFE ( 1u << 6 )  // wear by zone, graining, blistering (package 7)
#define SIM_FEATURE_WATER ( 1u << 7 )	  // water on the road, rain tyres (package 8)
#define SIM_FEATURE_WEATHER ( 1u << 8 )	  // weather timeline, wind (package 9)
#define SIM_FEATURE_DRIVELINE ( 1u << 9 ) // revs held on the grid, clutch that slips until the speeds meet, seamless upshifts
// What this kernel has built. A track that asks for anything else is refused
// with SIM_ERR_BAD_FEATURES, so a bit can never mean two things.
#define SIM_FEATURE_READY                                                                                              \
	( SIM_FEATURE_CONTROLS | SIM_FEATURE_SURFACE | SIM_FEATURE_CAR2 | SIM_FEATURE_TYRE2 | SIM_FEATURE_RELIEF |            \
	  SIM_FEATURE_ROADSTATE | SIM_FEATURE_TYRELIFE | SIM_FEATURE_DRIVELINE )

uint32_t sim_features( void ); // of the loaded track, 0 without one

// Additive, read-only, not in the state hash: the torque each front brake
// gives at full pressure in the last tick (Nm), on a track with
// SIM_FEATURE_CAR2, where it follows the brake migration map, the balance
// and the wetness. 0 on every other track and before the first tick: there
// the front brakes are the 2,250 Nm of the car table plus the balance.
// For the client's pedal reference and its marker; no input to the kernel.
float sim_brake_front( void );

// ABI 1.12 (additive): the material under a tyre on a track with a surface
// map (SIM_FEATURE_SURFACE): bits 0-7 its number in physics/src/materials.inc
// (0 = bedded-in asphalt, which is also the answer on every other track),
// bits 8-15 the band's own byte (the kind of a kerb). Output only: picture,
// sound, dust and force feedback read it, the state hash does not.
uint32_t sim_tire_material( uint32_t wheel );

// Setup of LAPLOG 3: 12 signed bytes at `ptr` — wing, brake balance, final
// drive, front and rear pressure (must be 0 until package 3), brake migration,
// differential entry, middle and exit, recovery, deployment mode, one zero.
// Same moment as sim_set_setup: after reset or grid placement, before tick
// one. A control off stock needs SIM_FEATURE_CONTROLS. Returns 1 when taken,
// 0 with nothing changed.
int32_t sim_set_setup3( sim_ptr_t ptr );

// ABI 1.13 (additive): the tyre of track version 3 (SIM_FEATURE_TYRE2).
// Outputs only, 0 on a track without it; they leave the state hash alone.
// A temperature of one tyre (deg C): layer 0 inner, 1 middle, 2 outer zone of
// the tread, 3 tread bulk, 4 carcass, 5 gas and rim.
float sim_tire_layer( uint32_t wheel, uint32_t layer );
// Inflation pressure now (bar, gauge).
float sim_tire_pressure( uint32_t wheel );

// ABI 1.14 (additive): compounds and pressures by circuit, a puncture
// (SIM_FEATURE_TYRE2; docs/DRIVING-NEXT.md §8, package 3b).
// Which of the five dry compounds C1 (hardest) to C5 a slot of
// sim_set_compound is on this circuit: 1..5, 0 on a track without the tyre.
// The track file names them (TYR1 chunk, CONTRACTS §8); C4, C3 and C2 are
// soft, medium and hard without it.
uint32_t sim_compound_name( uint32_t slot );
// The pressure a tyre was set to at 70 deg C (bar, gauge): the circuit's
// minimum plus the steps of the setup.
float sim_tire_set_pressure( uint32_t wheel );
// A puncture: from now on the tyre loses `rate` of its air per second (0.005
// is a slow one: a quarter gone in 50 s; at most 0.5). 0 stops the leak; a
// pit stop and a reset fit tight tyres. A session event like the wetness:
// not part of a lap log, so never in a ranked lap. Returns 1 when taken.
int32_t sim_tire_leak( uint32_t wheel, float rate );

// ABI 1.15 (additive): what a stint does to the tyre (SIM_FEATURE_TYRELIFE;
// docs/DRIVING-NEXT.md §8, package 7): wear by zone, graining, blistering,
// flat spots, a carcass that fails. On such a track sim_set_wear sets the
// life factor of the session: 1 is real life and what a new track starts
// with, so what ranked laps use; a short race may run up to 6 (wear,
// graining, blistering and the clearing of graining that much faster; heat
// and pressure stay real); 0 switches all of it off. The factor is part of
// the state hash. sim_tire_wear is then the zone that is furthest gone and
// sim_tire_flat the flat spot against one 4 mm deep.
// sim_tire_life: outputs only, 0 on a track without the bit; they leave the
// state hash alone. `which` 0..2: share of the tread worn off the inner,
// middle and outer zone (0 new .. 1 down to the cords); 3..5 graining and
// 6..8 blistering of the same zones (0..1); then per tyre:
#define SIM_LIFE_GRAINING 9u	// graining, mean of the zones, 0..1 (a full layer costs 6 % of the grip)
#define SIM_LIFE_BLISTERING 10u // blistering, mean of the zones, 0..1 (full costs 10 %)
#define SIM_LIFE_SPOT_MM 11u	// depth of the flat spot (mm)
#define SIM_LIFE_CARCASS 12u	// damage to the carcass, 0..1; at 1 it has come apart
#define SIM_LIFE_HELD 13u		// share of the grip that graining and blistering hold back now, by the load on the zones
#define SIM_LIFE_TREAD 14u		// grip left by the tread that is left, by the load on the zones
#define SIM_LIFE_FACTOR 15u		// the life factor of the session
#define SIM_LIFE_WEAR_MM 16u	// tread worn off, mean of the zones (mm)
float sim_tire_life( uint32_t wheel, uint32_t which );

// ABI 1.16 (additive): the living road (SIM_FEATURE_RELIEF; docs/ROAD-SURFACE.md
// §8). How rough the ground under a tyre is to the hand: 0 on a track without
// the bit, off the road and in the air, 1 on bedded-in asphalt of middle age,
// less on new asphalt and paint, more on coarse and old asphalt. For the fine
// channel of wheel, pad and sound, which the reports of a wheel cannot carry
// as torque. Output only; it leaves the state hash alone.
float sim_tire_texture( uint32_t wheel );

// ABI 1.17 (additive): the road that changes (SIM_FEATURE_ROADSTATE;
// docs/DRIVING-NEXT.md §9). Without the bit the calls answer 0.
//
// Another car of a local race drove over `rows` rows (1..64) of the grid from
// `row` on (a row per centreline sample), its middle going from `from_cm` to
// `to_cm` across the road (+ = left), the tyres of one side sliding `work`
// joules per metre into it together. The host calls it between two steps and
// keeps the calls with their tick beside the race's inputs, so that the same
// inputs and calls give the same road again. Never in a ranked lap: the
// referee has no such record. 1 = taken, 0 = refused.
int32_t sim_road_pass( uint32_t row, uint32_t rows, int32_t from_cm, int32_t to_cm, uint32_t work );
// The grid for the picture: rows × 40 cells of three f32 each (rubber, loose,
// fine, 0..1), a row's cells from 3 m beyond the right edge to 3 m beyond the
// left one. The address holds until the next sim_load_track. Read only.
sim_ptr_t sim_road_state_ptr( void );
uint32_t sim_road_state_rows( void );
// FNV-1a over the grid and what the four tyres carry; also part of the state
// hash of such a track.
uint32_t sim_road_hash_lo( void );
uint32_t sim_road_hash_hi( void );
#define SIM_DIRT_LOOSE 0u	 // marbles and stones under the tyre, 0..1
#define SIM_DIRT_FINE 1u	 // dust and mud on the tyre, 0..1 (1 costs 10 % of the grip)
#define SIM_DIRT_ON_LOOSE 2u // marbles and stones on the tyre, 0..1 (1 costs 3.5 %)
float sim_tire_dirt( uint32_t wheel, uint32_t which );

// Where a control stands now (SIM_CTL_*). Output only.
int32_t sim_control( uint32_t which );

// Native-test helper (not a wasm export): direct state access.
const SimStateV1* sim_state( void );

#ifdef __cplusplus
}
#endif

#endif // SIM_SIM_H
