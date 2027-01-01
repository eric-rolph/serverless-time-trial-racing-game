// vehicle.h — internal vehicle model interface.
// Quarter-car unsprung corners (docs/SUSPENSION.md) + continuous brush-model
// tires (docs/TIRE-MODEL.md) on a single Box3D rigid body.

#ifndef SIM_VEHICLE_H
#define SIM_VEHICLE_H

#include "box3d/box3d.h"
#include "road.h"
#include "sim/sim.h"

// Collision filter categories
#define SIM_CAT_TERRAIN 0x0001ull
#define SIM_CAT_CHASSIS 0x0002ull
// The landscape MESH shape carries SIM_CAT_MESH in ADDITION to SIM_CAT_TERRAIN
// (prop boxes carry SIM_CAT_TERRAIN only), so the off-corridor wheel ray
// (docs/TERRAIN.md §2) can ride the terrain without ever standing on a prop.
// Category bits only gate boolean filter checks — adding a bit changes no
// float math, so v1 replays are untouched (proven by the smoke hash).
#define SIM_CAT_MESH 0x0004ull

typedef struct WheelRuntime
{
	float steer_angle;		// rad, + = left per steering convention below (includes toe)
	float spin_angle;		// rad, wrapped to [-pi, pi]
	float omega;			// wheel angular speed (rad/s), + = rolling forward
	float compression;		// suspension SPRING compression (m), 0 = fully extended
	// Unsprung 1-DOF state (docs/SUSPENSION.md §1): wheel-center offset below
	// the hardpoint measured along the strut axis (-chassis up). travel =
	// rest_length at full droop, rest_length - max_travel at the bump stop.
	float travel;	  // m, + = down along the strut
	float travel_vel; // m/s, d(travel)/dt, + = extending toward droop
	float slip_ratio;
	float slip_angle;		// rad
	// Relaxed slip state (docs/DRIVETRAIN.md §5 slip relaxation): first-order
	// lateral lag and load-dependent longitudinal lag feed the brush
	// patch at the 1600 Hz substep. The EXPORTED
	// slip_ratio/slip_angle stay the raw kinematic values. Reset to 0 with the
	// car (deterministic replays); never hashed directly (feeds forces).
	float sigma_x_rel; // relaxed slip ratio seen by the contact patch
	float sigma_y_rel; // relaxed tan(slip angle) (incl. camber thrust) seen by the patch
	int in_contact;			// road within suspension reach this tick
	b3Vec3 contact_point;	// world
	b3Vec3 wheel_center;	// world (unsprung wheel center)
	float fx, fy;           // tick-mean patch forces, N, +forward / +left
	float utilization;      // tick mean of combined demand / local peak
	float load;				// tire-spring Fz (N) fed to the brush model, 0 if airborne
	// Tire thermal state (docs/TIRE-MODEL.md §2). Separate getters expose
	// both values outside SimStateV1. Temperature feeds the hashed forces
	// through grip. Both reset to ambient (25 C).
	float t_surf;  // tread surface temperature (deg C)
	float t_core;  // carcass core temperature (deg C)
	float t_brake; // brake rotor/pad temperature (deg C; 25 C reset, 250 C pit)
	// Previous 1600 Hz substep patch forces for geometric roll-center jacking
	// and anti-dive/anti-squat link transfer (zeroed on reset/airborne).
	float fx_prev;
	float fy_prev;
	float fz_prev;
	// Incremental analytic-road hint (docs/ROAD-SURFACE.md §1): last segment
	// index for the ±6 window search. Bootstrapped by a full deterministic
	// scan on the first query after create/reset (road_hint_valid == 0).
	uint32_t road_hint;
	int road_hint_valid;
	// How far the hub is outside the road edge plus the kerb band (m, < 0 inside)
	// and what it stands on (SIM_SURFACE_*). For the lap rules and telemetry.
	float outside;
	uint32_t surface;
	// Track version 3 with a surface map: material and band byte under the
	// tyre (sim_tire_material). Output only, 0 elsewhere.
	uint32_t material;
	float loose; // marbles and stones under the tyre, 0..1 (roadstate.c). Output only
	float road_lateral; // metres left of the centreline at the last road query, for sim_tire_texture
	// Tread wear 0..1 and flat spot 0..1. Both stay 0 unless wear is switched on.
	float wear;
	float flat;
} WheelRuntime;

// The damage one crash has already caused on one side of the car, so a scrape
// along ten rail segments or a slide on the roof is charged once.
// Tyre of track version 3 (tyre2.c, docs/DRIVING-NEXT.md §8). Per wheel:
// three tread zones across the width (0 inner, 1 middle, 2 outer), the tread
// bulk under them, the carcass, and the gas with the rim (deg C); the gauge
// pressure that follows from the gas (bar); the share of the load each zone
// carried in the last tick.
typedef struct Tyre2State
{
	float zone[3];
	float bulk;
	float carcass;
	float gas;
	float pressure;
	float share[3];
	float air;	// share of the air it was filled with that is still in it, 1 = all
	float leak; // share lost per second (a puncture), 0 = tight
} Tyre2State;

// What a stint does to the tread (tyre2_life.c, package 7), per zone: rubber
// worn off (mm), a layer of torn rubber rolled up on the surface (graining,
// 0..1) and holes from overheating inside the tread (blistering, 0..1). Per
// tyre: the depth of a flat spot (mm), damage to the carcass (0..1; at 1 it
// comes apart) and the sliding power since its last slow step.
typedef struct Tyre2Life
{
	float wear[3];
	float grain[3];
	float blister[3];
	float spot;
	float ruin;
	float power;
} Tyre2Life;

// What the fast tyre code reads, worked out once per tick from the state.
typedef struct Tyre2Patch
{
	float mu;		// friction against the version 2 tyre: level, compound, pressure
	float p_term;	// the pressure part of it alone, for the floor of the grip rule
	float thermal;	// grip left by the temperatures of the three zones, 1 inside the window
	float cp;		// bristle stiffness against version 2: level, compound, pressure
	float patch;	// patch length against version 2 at the same load
	float spring;	// vertical stiffness against 200 kN/m: pressure and speed
	float growth;	// free radius gained with speed (m)
	float radius;	// rolling radius (m)
	float rolling;	// rolling loss, share of the load
	float flex;		// flexing heat against version 2: pressure and compound
	float level;	// the friction level on this ground now: 1.33 dry and firm, 1 on loose ground or a soaked road
	float mu1;		// friction and bristle stiffness at level 1
	float cp1;
	float dry;		// share of the contact that is dry
	float flat;		// how far it is on its way from a quarter below the reference pressure to none, 0..1
} Tyre2Patch;

typedef struct DamageEpisode
{
	b3Vec3 local_normal;
	float v_eq;
	uint32_t tick;
	uint32_t valid;
} DamageEpisode;

typedef struct Vehicle
{
	b3BodyId chassis;
	// Chassis collision shape id, stored at create so chassis contact hit
	// events can be identified in vehicle_accumulate_damage (docs/SOFTBODY.md
	// Phase 2). Hit events are enabled on this shape.
	b3ShapeId chassis_shape;
	WheelRuntime wheels[SIM_WHEEL_COUNT]; // 0=FR 1=FL 2=RR 3=RL
	// Steering rack torque (Nm at the rim) for force feedback. Pure output —
	// never feeds back into the simulation, so it has no replay/hash impact.
	float rack_torque;
	float wetness; // session condition, survives a vehicle reset
	// Tyre compound (SIM_COMPOUND_*) and wear rate (0 = tyres never age). Session
	// conditions like the wetness.
	uint32_t compound;
	float wear_rate;
	// --- Drivetrain state (docs/DRIVETRAIN.md §1-§3) ---------------------
	// ONE engine, rigidly coupled to the mean rear wheel speed through the
	// engaged ratio except during shift cuts (free integration under engine
	// inertia + engine braking) and the low-speed auto-clutch slip zone.
	// All deterministic vehicle state: reset with the car, never hashed
	// directly (gearing scales forces, so divergence surfaces in the chassis
	// hash within ticks).
	float engine_omega; // crank speed (rad/s), >= idle; sim_rpm() reads this
	int gear;			// engaged gear: 0 = reverse, 1..8 (spawn/reset = 1)
	int shift_ticks;	// 400 Hz ticks remaining in the shift in progress (0 = engaged)
	int shift_target;	// gear engaged when shift_ticks reaches 0
	int shift_is_down;	// downshift: rev-match snap + driveline shock on engage
	int shock_ticks;	  // driveline-shock ticks remaining after a downshift engage
	float shock_torque;	  // axle-level retarding torque magnitude (Nm) during shock
	float throttle_plenum; // first-order intake plenum lag state [0..1]
	float brake_pressure;  // hydraulic brake line pressure state [0..1]
	uint32_t prev_flags;  // previous tick's input flags (edge detection, bits 1/2)
	// Deterministic per-region crash damage (docs/SOFTBODY.md Phase 2).
	// Accrued from chassis hit events above SIM_DAMAGE_THRESHOLD; feeds back
	// into vehicle_update (aero / steering / toe), so it IS part of the hashed
	// dynamics (like tire temperature — never hashed directly, but part of
	// deterministic vehicle state). Zeroed on create and reset. A CLEAN lap
	// never touches the chassis hard enough to move these off 0.
	float damage_overall;	 // 0..1, HUD + aero loss
	float damage_steer;		 // 0..1, max_steer reduction
	float damage_toe_front;	 // signed rad, front-axle toe offset
	float damage_toe_rear;	 // signed rad, rear-axle toe offset
	// 10-zone structural & per-wheel mechanical damage (ABI 1.6).
	// All zeroed on create/reset; strictly inert when undamaged (bit-exact
	// clean laps).
	float zone_damage[SIM_ZONE_COUNT];
	uint32_t part_flags;
	float wheel_damage[SIM_WHEEL_COUNT];      // 0=FR, 1=FL, 2=RR, 3=RL
	float wheel_toe_bend[SIM_WHEEL_COUNT];    // signed rad, [-0.24, +0.24]
	float wheel_camber_bend[SIM_WHEEL_COUNT]; // signed rad, [-0.26, +0.26]
	float wheel_puncture[SIM_WHEEL_COUNT];    // 0..1
	float engine_damage;                      // 0..1
	float crank_phase;                        // rad, only advanced when engine_damage > 0.55f
	float scrape_intensity;                   // 0..1 per-tick metal-on-asphalt drag
	// ABI 1.7 slipstream/dirty-air aero multipliers & pit-lane paved surface flag (reset on vehicle_reset).
	float draft_drag_scale;
	float draft_front_aero_scale;
	int in_pit_lane;
	// Energy store (J), active wings and boost. sim.c says each tick whether the car
	// is inside a DRS zone.
#ifdef SIM_PRACTICE_BALANCE
	int practice_roll, practice_coast; // local practice only
#endif
	int wing, bias, gearing; // signed setup detents from sim_set_setup
	// Track version 3 (gen3.h). `features` comes from the track and survives
	// reset; `ctl` holds the live controls by SIM_CTL_* and goes back to stock
	// on reset. Brake balance lives in `bias`, so ctl[1] is unused.
	uint32_t features;
	int8_t ctl[SIM_CTL_COUNT];
	// Package 2 (car2.c), on tracks with SIM_FEATURE_CAR2 only. Like the engine
	// and the store they follow from the inputs and are not hashed themselves.
	float car2_ramp;   // share of the deployment map let in, 0..1
	float car2_charge; // W the engine may put into the store beside the driver's demand
	float car2_clip;   // W taken from the engine at full throttle at the end of a straight
	float car2_regen;  // Nm at the crank that the motor holds back off the throttle
	float car2_v_prev; // m/s forward in the last tick, for the next line
	float car2_slowing; // m/s² the car is losing, smoothed over 25 ms, never below 0
	float car2_front;	// Nm each front brake gives at full pressure in this tick (sim_brake_front)
	// Package 3 (tyre2.c), on tracks with SIM_FEATURE_TYRE2 only. `t2` is
	// state and part of the hash; `t2p` follows from it once per tick; the two
	// pressure detents come from the setup and survive a rejoin.
	Tyre2State t2[SIM_WHEEL_COUNT];
	Tyre2Patch t2p[SIM_WHEEL_COUNT];
	int8_t t2_set[2];
	// What the circuit names (the TYR1 chunk, or the defaults of tyre2.c):
	// which of C1..C5 (0..4) is fitted as SIM_COMPOUND_SOFT, _MEDIUM and _HARD,
	// and the minimum starting pressure of each axle (bar at 70 deg C).
	uint8_t t2_trio[3];
	float t2_min[2];
	// Package 7 (tyre2_life.c), on tracks with SIM_FEATURE_TYRELIFE only:
	// state, part of the hash, with the life factor of the session
	// (`wear_rate`) and the phase of the slow step.
	Tyre2Life t2l[SIM_WHEEL_COUNT];
	uint32_t t2l_phase;
	float recovered; // J harvested this lap
	float electric_w; // instantaneous deployment at the motor
	float energy;
	int drs_allowed;
	int drs_shut;	// brake or lift closed it: the request must be let go first
	float drs_open; // 0 shut .. 1 open
	float boost;	// requested electric power (W)
	// Accumulated per-tick external forces/torques applied to the chassis
	// before b3World_Step, so the crush contacts can solve against the velocity
	// the car would have at the end of the tick.
	b3Vec3 step_force;
	b3Vec3 step_torque;
	int valid;

	// Crash bookkeeping (vehicle_charge_impact).
	DamageEpisode episodes[4];
	uint32_t episode_tick;
} Vehicle;

// Runtime record of one prop or registered world collider (crash.h).
typedef struct SimColliderRuntime
{
	uint32_t id;
	uint16_t kind;
	uint16_t material;
	b3Vec3 pos;
	float yaw;
	float cos_yaw;
	float sin_yaw;
	b3Vec3 half;
	float radius_xz;
	float mass;
	float break_speed;
	float deform_max;
	b3Vec3 axis[3]; // current box axes (a MOVABLE can lie at any angle)
	uint16_t movable; // index + 1 into the movable table, 0 = not movable
	uint8_t broken;
	uint8_t is_frangible;
	uint8_t is_breakable;
	uint8_t is_awake; // a dynamic body right now
	uint8_t has_body;
	b3BodyId body; // created only while a loose object is near
} SimColliderRuntime;

// Transient per-tick impact output sink passed from sim_step to vehicle_accumulate_damage_ex.
typedef struct SimImpactSink
{
	SimImpactEvent* events;
	uint32_t* count;
	uint32_t capacity;
} SimImpactSink;

// Create the chassis body and initialize wheel runtime. pos/yaw = spawn pose.
void vehicle_create( b3WorldId world, Vehicle* v, b3Vec3 pos, float yaw );

// Destroy the chassis body (world teardown destroys shapes with it).
void vehicle_destroy( Vehicle* v );

// Teleport back to spawn pose and zero all dynamic state.
void vehicle_reset( b3WorldId world, Vehicle* v, b3Vec3 pos, float yaw );

// Place the hubs for the first snapshot after a recovery, before any solver tick.
void vehicle_grid_revs( Vehicle* v );
void vehicle_seed_wheel_centers( Vehicle* v );

// ABI 1.7 (AI Race pit stop): clear mechanical/aero/wheel damage & fit new, warm slicks.
void vehicle_pit_service( Vehicle* v );

// Apply a world-space force at a world point to v->chassis and accumulate it
// into v->step_force / v->step_torque for the crush contacts (crash.c).
void vehicle_apply_force( Vehicle* v, b3Vec3 force, b3Pos world_point );

// Per-tick force computation, before b3World_Step. Inputs are unquantized
// floats: steer [-1,1], throttle [0,1], brake [0,1], flags bitfield.
// `road` is the analytic surface the wheels contact (docs/ROAD-SURFACE.md).
// On v2 tracks the query is total (§6): off-corridor wheels ride the real
// landscape mesh via a straight-down terrain ray (docs/TERRAIN.md §2, props
// excluded; ray miss → the flat ground_y grass plane) with reduced friction
// + rolling drag. On v1 tracks off-corridor wheels keep the legacy mesh
// raycast fallback — bit-identical replays.
void vehicle_update( b3WorldId world, Vehicle* v, const Road* road, float steer, float throttle, float brake,
					 uint32_t flags );

// Write per-wheel state into the packed SimStateV1 block.
void vehicle_export( const Vehicle* v, SimStateV1* state );

// --- Crash damage (docs/SOFTBODY.md Phase 2) -------------------------------

// Contact hit-event approach-speed threshold (m/s): hits at or below this
// accrue ZERO damage. Set well above anything a clean lap can produce
// (kerb strikes / banking / bumps ride on the WHEELS; the chassis box only
// touches terrain in a genuine crash) so leaderboard laps stay pristine.
#define SIM_DAMAGE_THRESHOLD 6.0f

// Accumulate deterministic damage from ONE chassis impact. approachSpeed is
// the b3ContactHitEvent approach speed (m/s, positive); localPoint is the hit
// point in chassis-local coordinates (+Z forward, +X left). Severity scales
// with (approachSpeed - threshold); region (front/rear via local Z, side via
// local X) routes it to steering / per-axle toe. Below threshold: no-op.
// Pure float math (mul/add/div/compare + b3ClampFloat) — deterministic.
// Exposed for tests/test_damage.c; NOT a wasm export.
void vehicle_apply_impact( Vehicle* v, float approachSpeed, b3Vec3 localPoint );

// Extended material- & zone-aware impact router (ABI 1.6). Routes approachSpeed
// and chassis-local point into 10 structural zones, per-wheel damage/toe/camber/
// puncture, engine damage, and part_flags. Optionally returns SIM_IMPACT_* flags
// triggered by this hit in *out_flags. NOT a wasm export.
void vehicle_apply_impact_ex( Vehicle* v, float approachSpeed, b3Vec3 localPoint, uint16_t colliderKind,
							  uint16_t material, uint32_t* out_flags );

// The same through the episode list: within 0.4 s and from the same side only a
// harder hit adds damage, and only the difference. Returns SIM_IMPACT_* flags.
uint32_t vehicle_charge_impact( Vehicle* v, float approachSpeed, b3Vec3 localPoint, b3Vec3 localNormal,
								uint16_t colliderKind, uint16_t material );

// Read this step's contact hit events from `world`, keep only those touching
// the chassis shape, and fold each into the damage scalars via
// vehicle_apply_impact. Called from sim_step AFTER b3World_Step, so damage
// accrues for the NEXT tick (correct causality, fully deterministic since
// Box3D is single-threaded here). NOT a wasm export.
void vehicle_accumulate_damage( b3WorldId world, Vehicle* v );

// The same for the landscape with a SimImpactEvent for the strongest hit of the
// tick. Props and world colliders go through crash.c instead.
void vehicle_accumulate_damage_ex( b3WorldId world, Vehicle* v, SimImpactSink* sink );

// Damage-scaled effect readouts at their vehicle_update use sites, exposed for
// tests/test_damage.c monotonicity checks (NOT wasm exports):
//   aero front/rear downforce coefficients after damage + part detachment,
//   max steering lock (rad) after damage_steer.
float vehicle_effect_aero_front( const Vehicle* v );
float vehicle_effect_aero_rear( const Vehicle* v );
float vehicle_effect_max_steer( const Vehicle* v );

// Brush contact-patch evaluation (docs/TIRE-MODEL.md §1) — the per-tire force
// model used inside vehicle_update, exposed for tests/test_tire.c sweeps.
// Internal linkage only: NOT in the wasm EXPORTED_FUNCTIONS list, so the
// CONTRACTS §1.1 export surface is unchanged.
//   sigma_x = slip ratio, sigma_y = tan(slip angle), fz = load (N),
//   t_surf = tread surface temperature (deg C).
// Outputs: fx (N, wheel forward), fy (N, wheel side/left), trail (m, emergent
// pneumatic trail: lateral-force centroid distance behind the patch center).
void vehicle_brush_patch( float sigma_x, float sigma_y, float fz, float t_surf, float* out_fx, float* out_fy,
						  float* out_trail );

// Surface-aware brush patch: identical to vehicle_brush_patch with the
// bristle friction (mu_s, and hence mu_k) additionally scaled by mu_scale
// (docs/ROAD-SURFACE.md §6 — grass uses ~0.55). mu_scale = 1.0f is an exact
// IEEE identity (x·1.0f == x), so the asphalt path is bit-identical to the
// pre-grass kernel. NOT a wasm export.
void vehicle_brush_patch_mu( float sigma_x, float sigma_y, float fz, float t_surf, float mu_scale, float* out_fx,
							 float* out_fy, float* out_trail );

// Full contact-patch evaluation including core-coupled bristle stiffness,
// sliding-velocity Stribeck weakening (v_slip), and road-relative camber
// contact-patch falloff (gamma). NOT a wasm export.
void vehicle_brush_patch_ex( float sigma_x, float sigma_y, float fz, float t_surf, float t_core, float mu_scale,
							 float v_slip, float gamma, float* out_fx, float* out_fy, float* out_trail );

// Two-node tire thermal step (docs/TIRE-MODEL.md §2 + ROAD-SURFACE.md §2):
// friction power into the surface, speed-scaled convection, surface↔core
// exchange, plus track conduction while in contact. Advances w->t_surf and
// w->t_core by dt. Exposed (like vehicle_brush_patch) for tests/test_road.c's
// lockup flash-heat gate; NOT a wasm export.
float vehicle_tire_grip_eff( float t_surf, float t_core );
float vehicle_tire_grip( float t_surf );
float vehicle_slip_power( float fx, float fy, float tread_minus_ground, float v_lat );
void vehicle_tire_thermal( WheelRuntime* w, float power, float speed, int in_contact, float dt );
void vehicle_brake_thermal( WheelRuntime* w, float brake_trq, float omega, float speed, float dt );
float vehicle_brake_pad_bite( float t_brake );

// One 1600 Hz sub-step of the per-corner quarter-car (docs/SUSPENSION.md §1):
// tire vertical spring vs suspension spring/damper acting on the 22 kg
// unsprung mass, semi-implicit Euler on (travel, travel_vel), travel clamps.
//   hit_dist     = road contact distance below the hardpoint along the strut
//                  (pass something > rest_length + wheel_radius when airborne)
//   hit_dist_dot = its rate of change (chassis approaching road < 0)
//   g_along      = gravity component along strut-down (9.81 * up.y upright)
//   f_arb        = anti-roll-bar force on this corner (N, same sign as the
//                  strut force: + pushes the wheel down / chassis up). The
//                  caller computes k_arb * (c_this - c_other) per axle
//                  (docs/DRIVETRAIN.md §5); pass 0 for a bar-less corner.
// Outputs the tire spring force (>= 0, the brush model's Fz) and the
// suspension strut force (+ = pushing chassis up / wheel down) BEFORE the
// integration, i.e. the forces acting across this sub-step. Exposed for
// tests/test_suspension.c; NOT a wasm export.
void vehicle_suspension_step( WheelRuntime* w, float hit_dist, float hit_dist_dot, float g_along, float f_arb,
							  float dt, float* out_tire_force, float* out_susp_force );

// Energy store 0..1 and the motor's push 0..1.
float vehicle_energy( const Vehicle* v );
float vehicle_boost( const Vehicle* v );

// Grip left on a worn, flat-spotted tyre of this compound, relative to a new
// medium one. Exactly 1 for a new medium tyre.
float vehicle_tire_condition( uint32_t compound, float wear, float flat );

// --- Drivetrain internals exposed for tests/test_drivetrain.c --------------
// (like vehicle_brush_patch: internal linkage, NOT wasm exports)

// Share rear braking between both friction brakes and the crank motor.
// Updates the store and mechanical recovery counter. Returns Nm per hub.
float vehicle_recover_rear_brake( Vehicle* v, int handbrake, const float demand[2], float dt );

// Overall gear ratio (incl. final drive), engine:wheel. gear 0 = reverse
// (negative), 1..8 forward. Out of range returns 0.
float vehicle_gear_ratio( int gear );

// Viscous-LSD torque split (docs/DRIVETRAIN.md §3): base 50/50 of t_axle plus
// transfer T = k_lsd * (omega_l - omega_r) clamped to +/- 40% of |t_axle|,
// FROM the faster wheel TO the slower one. Applies on power and coast.
void vehicle_lsd_split( float t_axle, float omega_l, float omega_r, float* out_t_left, float* out_t_right );

// Engine braking crank torque (Nm, <= 0): linear from -20 Nm at idle to
// -60 Nm at redline, faded to zero by 10% throttle (docs/DRIVETRAIN.md §2).
float vehicle_engine_brake_torque( float engine_omega, float throttle );
// Put mechanical joules into the store: the room left, the 8.5 MJ a lap may
// recover and the storage loss, as for braking. Returns the joules taken.
float vehicle_store( Vehicle* v, float joules );

// One 1600 Hz sub-step of the per-wheel slip relaxation filter
// (docs/DRIVETRAIN.md §5): advances w->sigma_x_rel / w->sigma_y_rel toward
// the raw targets with separate longitudinal and lateral time constants.
void vehicle_slip_relax( WheelRuntime* w, float target_x, float target_y, float speed, float fz, float dt );

// Kinematic camber/toe from suspension spring compression (docs/SUSPENSION.md
// §2). wheel = 0..3 (FR FL RR RL). Outputs conventional signed camber (rad,
// negative = top of the wheel leaning toward the car centerline — same value
// both sides of an axle) and the toe contribution to THIS wheel's steer angle
// (rad, + = left; toe-in steers left wheels right and right wheels left).
// Exposed for tests/test_suspension.c; NOT a wasm export.
void vehicle_wheel_kinematics( int wheel, float compression, float* out_camber, float* out_steer_add );

// Camber thrust as equivalent lateral slip (docs/SUSPENSION.md §3):
// sigma_y contribution = k_camber_thrust * sin(gamma), gamma = wheel camber
// relative to the road contact normal, + = wheel top leaning LEFT (+side).
// Exposed for tests/test_suspension.c sweeps; NOT a wasm export.
float vehicle_camber_thrust_sigma( float gamma );

// Steer-induced conventional camber change from caster (7 deg) + KPI (9 deg).
// Returns rad (negative = top leaning inward toward car centerline); 0 on rear.
float vehicle_steer_camber( int wheel, float delta );

// Ground-effect ride-height/pitch/rake/yaw/roll aero map (NOT a wasm export).
void vehicle_aero_coeffs( float dh_f, float dh_r, float sin2_beta, float sin2_roll, float cl_f_base, float cl_r_base,
						  float* out_cl_f, float* out_cl_r, float* out_drag_c );

// Composite mass properties from the docs/SUSPENSION.md §4 mass layout:
// mass = SPRUNG mass (total minus 4 unsprung corners — vertical loads reach
// the ground through the tire springs), center = composite CoM, inertia =
// full-layout principal tensor about that CoM (the wheels yaw/pitch/roll with
// the chassis; only their vertical DOF is separate). Exposed for
// tests/test_suspension.c; NOT a wasm export.
b3MassData vehicle_mass_data( void );

#endif // SIM_VEHICLE_H
