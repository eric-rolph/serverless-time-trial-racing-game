// vehicle.c — raycast-suspension vehicle with continuous brush-model tires
// (docs/TIRE-MODEL.md, replacing the Pacejka MF of ADR-007) contacting the
// analytic C1 road surface of docs/ROAD-SURFACE.md.
//
// Chassis: one dynamic Box3D rigid body (box hull ~1.9 x 1.1 x 4.4 m; sprung
// mass 712 kg with CoM + inertia tensor computed from the docs/SUSPENSION.md
// §4 mass layout). Wheels are NOT Box3D bodies: each is a 22 kg unsprung
// quarter-car corner with 1-DOF strut travel below the hardpoint
// (docs/SUSPENSION.md §1) — a 200 kN/m tire vertical spring against the
// analytic road (road_query(); mesh raycast only as the off-domain fallback)
// works against the suspension spring/damper to the chassis. Fz for the
// brush contact patch IS the tire spring force, so kerb/bump load spikes
// come from tire stiffness + unsprung dynamics. Kinematic camber/toe follow
// spring travel and camber feeds the patch as equivalent lateral slip
// (docs/SUSPENSION.md §2-3). The contact strip uses a continuous
// parabolic pressure distribution; grip, combined-slip budget sharing and
// the pneumatic-trail collapse all emerge from the moving
// adhesion/sliding split. A two-node thermal layer (T_surf/T_core per tire,
// plus track conduction) scales friction with surface temperature. The
// per-wheel pipeline (strut -> slip -> brush -> thermal -> spin) runs 4
// fixed sub-steps per 400 Hz tick (ROAD-SURFACE §3).
//
// Coordinate convention (recorded in physics/NOTES.md):
//   chassis local: +X left, +Y up, +Z forward. Yaw about +Y; yaw = 0 faces +Z.
//   world: Y up (Box3D default gravity direction is -Y).
//
// Determinism: scalar steering series and Box3D's trigonometric routines
// with FP contraction disabled. sqrtf lowers to the IEEE-exact
// hardware/wasm sqrt instruction. No time(), no rand(), no I/O.

#include "vehicle.h"
#include "gen3.h"

#include "box3d/math_functions.h"

#include <math.h> // sqrtf only (IEEE-754 exact, bit-stable in wasm)
#include <string.h>

// ---------------------------------------------------------------------------
// Tunables — every vehicle parameter lives in this one struct.
// ---------------------------------------------------------------------------

typedef struct VehicleTuning
{
	// Chassis. Mass properties (CoM + inertia tensor) are COMPUTED from the
	// docs/SUSPENSION.md §4 mass layout in vehicle_mass_data(), not hand-set.
	float half_extent_x; // half width (m)
	float half_extent_y; // half height (m)
	float half_extent_z; // half length (m)
	float mass;			 // TOTAL vehicle mass (kg); sprung = mass - 4*unsprung_mass

	// Aerodynamics: F = -drag_coef * v * |v|, applied at center of mass
	float drag_coef; // 0.5 * rho * Cd * A
	// Downforce: F = -cl * v^2 along body up, applied per axle. This is what
	// makes it a RACE car — grip that grows with speed (skidpad-diagnosed:
	// without it the ceiling is ~0.9 g, street-car territory).
	float aero_cl_front; // N/(m/s)^2 at the front axle
	float aero_cl_rear;	 // N/(m/s)^2 at the rear axle (rear-biased: stability)

	// Suspension (per wheel, axle-matched rates + race-car travel + heave third-spring)
	float hardpoint_y;	  // chassis-local Y of the suspension hardpoints
	float track_half;	  // chassis-local |X| of the hardpoints
	float wheelbase_half; // chassis-local |Z| of the hardpoints
	float rest_length;	  // spring rest length (m)
	float max_travel;	  // max compression (m)
	float wheel_radius;	  // m
	float spring_k_front;		// N/m (front axle)
	float spring_k_rear;		// N/m (rear axle)
	float damper_bump_front;	// N s/m (front slow bump)
	float damper_rebound_front; // N s/m (front slow rebound)
	float damper_bump_rear;		// N s/m (rear slow bump)
	float damper_rebound_rear;	// N s/m (rear slow rebound)
	float heave_k_front;		// N/m front axle aero third-spring
	float heave_k_rear;			// N/m rear axle aero third-spring
	float heave_gap;			// m beyond settle_comp before heave engages
	float heave_c_front;		// N s/m per wheel, third damper: calms both wheels of an axle together
	float heave_c_rear;
	float rc_height_front;		// m geometric front roll center height
	float rc_height_rear;		// m geometric rear roll center height
	float anti_dive_frac;		// front braking anti-dive fraction
	float anti_squat_frac;		// rear acceleration anti-squat fraction

	// Quarter-car unsprung corner (docs/SUSPENSION.md §1)
	float unsprung_mass; // kg per corner (wheel + brake + upright)
	float tire_k;		 // tire vertical spring rate (N/m)
	float tire_c;		 // tire vertical damping (N s/m)

	// Kinematic camber/toe (docs/SUSPENSION.md §2). Conventional signs:
	// camber negative = top of the wheel toward the centerline; toe positive =
	// toe-IN (leading edge inward). Bump curves are linear in spring travel
	// about the per-axle static settle compression below.
	float camber_static_front;	// rad
	float camber_static_rear;	// rad
	float camber_bump_gain;		// rad per m of compression (both axles)
	float caster_angle;			// rad (front steering axis caster)
	float kpi_angle;			// rad (front kingpin inclination)
	float toe_in_front;			// rad per side (+ = in; front runs toe-OUT)
	float toe_in_rear;			// rad per side
	float toe_bump_gain_rear;	// rad per m of compression (rear only)
	float settle_comp_front;	// static settle spring compression, front (m)
	float settle_comp_rear;		// static settle spring compression, rear (m)
	float ride_front;			// hub hardpoint above the road at rest, front (m)
	float ride_rear;			// the same, rear (m)
	float com_height;			// centre of mass above the road at rest (m)
	float camber_thrust;		// sigma_y += camber_thrust * sin(gamma) (§3)

	// Tires — continuous brush contact patch (docs/TIRE-MODEL.md §1).
	// brush_mu_s is the BRISTLE-level static friction coefficient; the
	// patch-level peak grip that the car actually sees is lower because the
	// rear of the patch always slides at mu_k. Tuned so the emergent peak is
	// ~1.02 * (mu_s0 = 1.05) * Fz — see NOTES.md "Brush tire model".
	float brush_x_gain;     // longitudinal stiffness / nominal cornering stiffness
	float brush_y_flex;     // load dependence of lateral compliance
	float brush_cp;			// bristle stiffness per unit length^2 (N/m^2)
	float brush_a0;			// patch half-length at reference load (m)
	float brush_fz0;		// reference load Fz0 (N)
	float brush_mu_s;		// bristle static friction at T_opt
	float mu_front;			// friction of the front tyres against brush_mu_s
	float mu_rear;			// and of the wider rear ones
	float stiff_front;		// cornering stiffness factor, front
	float stiff_rear;		// and rear: a stiffer rear answers first and stays behind
	float brush_mu_k_ratio; // kinetic/static friction floor ratio
	float brush_stribeck;	// progressive Stribeck decay rate past bristle adhesion limit
	float brush_stribeck_vel; // sliding-speed Stribeck weakening coefficient
	float brush_slide_wet;	  // how much more of it a soaked road takes away
	float max_load;		  // Fz clamp (N) to bound force spikes
	float slip_v_min;	  // low-speed epsilon for slip computation (m/s)
	float wheel_inertia;  // kg m^2 per wheel

	// Tire thermal layer, two nodes per tire (docs/TIRE-MODEL.md §2,
	// docs/ROAD-SURFACE.md §2 for track conduction)
	float thermal_t_start;	   // tyres off the blankets: spawn, reset (deg C)
	float thermal_brake_start; // brakes after the formation lap (deg C)
	float thermal_slip_share;  // part of the sliding work that stays in the tread
	float thermal_t_amb;	   // ambient temperature (deg C)
	float thermal_t_opt;	   // optimal surface temperature (deg C)
	float thermal_c_surf;	   // surface-layer heat capacity (J/K)
	float thermal_c_core;	   // carcass core heat capacity (J/K)
	float thermal_h_conv;	   // convective cooling rate (1/s, scaled by speed)
	float thermal_g_tire;      // tread <-> core conductance (W/K)
	float thermal_g_brake;     // hot brake -> core effective conductance (W/K)
	float thermal_c_brake;     // brake assembly heat capacity (J/K)
	float thermal_h_core_amb;  // carcass->wheel-well ambient cooling rate (1/s)
	float thermal_t_track;	   // asphalt temperature (deg C)
	float thermal_h_track;	   // surface->track conduction while in contact (1/s)
	float thermal_t_shed;	   // above this the hot skin rubs off and takes heat along (deg C)
	float thermal_h_shed;	   // how fast (1/(s K))

	// Drivetrain (RWD, sequential 8-speed + reverse, docs/DRIVETRAIN.md §1-3)
	float gear_ratios[9];	 // overall engine:wheel ratios; [0] = reverse (< 0), [1..8] forward
	float gear_torque[9];	 // torque map (Nm): the low gears never get more than the tyres can almost take
	float gear_torque_wet;	 // what the rain map takes from 1st gear, none from 8th
	float driveline_eff;	 // torque efficiency
	float engine_rpm_pts[7];
	float engine_trq_pts[7]; // Nm at engine, piecewise-linear lookup
	float engine_inertia;	 // crank+flywheel inertia (kg m^2), free-spin during shift cuts
	float idle_omega;		 // 900 rpm floor (rad/s) — the engine never stalls
	float clutch_omega;		 // below this coupled speed the auto-clutch slips (1100 rpm, rad/s)
	float clutch_hold_omega; // slipping-clutch engine speed at full throttle (rad/s)
	float clutch_min;		 // launch floor of the clutch torque factor [0..1]
	float creep_throttle;	 // minimum effective throttle in the slip zone (idle creep)
	float limiter_omega;	 // nominal redline (7500 rpm, rad/s)
	float overrev_omega;	 // downshift protection ceiling (7800 rpm, rad/s)
	float eb_torque_idle;	 // engine braking at idle (Nm, negative)
	float eb_torque_red;	 // engine braking at redline (Nm, negative)
	float eb_fade_throttle;	 // engine braking fades to zero by this throttle
	float eb_slip_lo;		 // engine braking starts to give way at this rear slip
	float eb_slip_hi;		 // and is gone at this one
	float lsd_preload;		 // Salisbury clutch-pack preload (Nm)
	float lsd_power_lock;	 // Salisbury power-ramp lock fraction
	float lsd_coast_lock;	 // Salisbury coast-ramp lock fraction
	float lsd_viscous_omega; // smooth lockup transition speed (rad/s)
	float shock_k;			 // downshift driveline shock: axle Nm per rad/s of rev-match snap
	float shock_max;		 // shock torque cap (Nm at the axle)
	float shift_push;		 // engine speed above the wheels' when the next higher gear takes (rad/s)

	// Anti-roll bars (docs/DRIVETRAIN.md §5): F = k_arb * (c_this - c_other)
	// added to the strut force per corner — pure roll-moment redistribution
	// (equal and opposite left/right), meaningful through tire load sensitivity.
	float arb_front; // N per m of left/right spring-compression difference
	float arb_rear;

	// Tire load sensitivity (docs/DRIVETRAIN.md §5):
	// mu_s(Fz) = mu_s0 * clamp(1 - k_load * (Fz - Fz0)/Fz0, lo, hi).
	float k_load;
	float load_clamp_lo;
	float load_clamp_hi;

	// Slip relaxation (docs/DRIVETRAIN.md §5): first-order lag on the slip
	// vector, tau = L/|v| clamped at low speed, at the 1600 Hz substep.
	float relax_len;	 // relaxation length L (m)
	float relax_tau_max; // tau clamp at low speed (s)

	// Brakes
	float brake_torque_front; // Nm per front wheel at full brake
	float brake_torque_rear;  // Nm per rear wheel at full brake
	float brake_rear_hold;	  // by-wire rear axle: most it gives at rest (Nm per wheel)
	float brake_rear_aero;	  // and what the downforce adds to that (Nm per wheel per m²/s²)
	float brake_rear_wet;	  // share of both that a soaked road takes away
	float handbrake_torque;	  // Nm per rear wheel when handbrake held

	// Energy store, boost and DRS
	float ers_capacity;		// J
	float ers_power;		// W, both ways
	float ers_torque_max;	// Nm at the crank
	float ers_speed;		// boost works above this speed (m/s)
	float drs_front_aero; // share of the front downforce left
	float drs_drag;			// share of the drag left with the wing open
	float drs_rear_aero;	// share of the rear downforce left
	float drs_travel;		// seconds from shut to open

	// Tyre wear, only when sim_set_wear is on
	float wear_energy; // J of sliding work that wear out a medium tyre
	float flat_metres; // metres of locked sliding that ruin a tyre

	// Steering
	float max_steer; // virtual central wheel, rad (±30°)

	// Force-feedback signal (docs/TIRE-MODEL.md §3). Output-only; the
	// pneumatic trail is emergent from the brush patch, not a tunable.
	float ffb_caster_trail;	  // mechanical (caster) trail (m)
	float ffb_scrub_radius;	  // kingpin scrub radius (m)
	float ffb_steering_ratio; // rack:rim ratio
} VehicleTuning;

static const VehicleTuning kTuning = {
	.half_extent_x = 0.95f,
	.half_extent_y = 0.55f,
	.half_extent_z = 2.2f,
	.mass = 800.0f,

	// Base drag; induced drag 0.040*(cl_f+cl_r) and rolling resistance come on
	// top before active aero and setup trim.
	.drag_coef = 0.486f,
	.aero_cl_front = 1.72f,
	.aero_cl_rear = 3.38f,

	.hardpoint_y = -0.25f,
	.track_half = 0.84f,
	.wheelbase_half = 1.30f,
	.rest_length = 0.31f,
	.max_travel = 0.145f,
	.wheel_radius = 0.33f,
	.spring_k_front = 40000.0f,
	.spring_k_rear = 46000.0f,
	.damper_bump_front = 3380.0f,
	.damper_rebound_front = 4420.0f,
	.damper_bump_rear = 3770.0f,
	.damper_rebound_rear = 4940.0f,
	.heave_k_front = 145000.0f,
	.heave_k_rear = 185000.0f,
	.heave_gap = 0.010f,
	.heave_c_front = 3000.0f,
	.heave_c_rear = 3900.0f,
	.rc_height_front = 0.065f,
	.rc_height_rear = 0.105f,
	.anti_dive_frac = 0.44f,
	.anti_squat_frac = 0.28f,

	.unsprung_mass = 22.0f,
	.tire_k = 200000.0f, // docs/SUSPENSION.md §1
	.tire_c = 300.0f,

	// docs/SUSPENSION.md §2: camber -1.5 deg F / -1.0 deg R; camber gain
	// -1.0 deg per 25 mm compression; caster 7.0 deg + KPI 9.0 deg; toe +0.05 deg
	// OUT front / +0.15 deg IN rear; bump toe +0.10 deg per 25 mm on rear only.
	.camber_static_front = -0.02617994f, // -1.5 deg
	.camber_static_rear = -0.01745329f,	 // -1.0 deg
	.camber_bump_gain = -0.69813170f,	 // -1.0 deg / 0.025 m
	.caster_angle = 0.12217305f,		 // 7.0 deg
	.kpi_angle = 0.15707963f,			 // 9.0 deg
	.toe_in_front = -8.7266462e-4f,		 // 0.05 deg toe-out
	.toe_in_rear = 2.6179939e-3f,		 // 0.15 deg toe-in
	.toe_bump_gain_rear = 0.069813170f,	 // +0.10 deg / 0.025 m
	// Static settle spring compression per axle: 712 kg of sprung mass with 41 %
	// on the front give 1442 N per front wheel (40 kN/m) and 2050 N per rear one
	// (46 kN/m).
	.settle_comp_front = 0.036052f,
	.settle_comp_rear = 0.044561f,
	.ride_front = 0.595659f,
	.ride_rear = 0.584111f,
	.com_height = 0.512f,
	.camber_thrust = 0.12f, // physical lateral camber stiffness coefficient

	.brush_x_gain = 1.18f, // warm peak near 12.7% longitudinal slip
	.brush_y_flex = 0.65f, // loaded sidewall compliance (strictly < 0.763 so relax_len grows with load)
	.brush_cp = 7.2e6f,
	.brush_a0 = 0.077f,
	.brush_fz0 = 3500.0f,
	// Friction falls from peak to sliding by two terms: the kinetic ratio, which
	// shapes the way past the peak, and a decay with slip speed, which makes a
	// locked wheel stop about 10 % longer than one held at its peak.
	.brush_mu_s = 1.595f,
	.mu_front = 0.985f,
	.mu_rear = 1.065f,
	.stiff_front = 1.05f,
	.stiff_rear = 1.20f,
	.brush_mu_k_ratio = 0.70f,
	.brush_stribeck = 2.25f,
	.brush_stribeck_vel = 0.79f,
	.brush_slide_wet = 0.16f,
	.max_load = 20000.0f,
	.slip_v_min = 0.8f,
	.wheel_inertia = 1.0f,

	.thermal_t_start = 70.0f,
	.thermal_brake_start = 150.0f,
	.thermal_slip_share = 0.58f,
	.thermal_t_amb = 25.0f,
	.thermal_t_opt = 85.0f,
	.thermal_c_surf = 2400.0f,
	.thermal_c_core = 12500.0f,
	.thermal_h_conv = 0.0075f,
	.thermal_g_tire = 124.8f,
	.thermal_g_brake = 37.5f,
	.thermal_c_brake = 2400.0f,
	.thermal_h_core_amb = 0.010f,
	.thermal_t_track = 30.0f, // ROAD-SURFACE §2
	.thermal_h_track = 0.022f, // ROAD-SURFACE §2
	.thermal_t_shed = 95.0f,
	.thermal_h_shed = 0.007f,

	// Wheel-pipeline sub-stepping (docs/ROAD-SURFACE.md §3): fixed 4 inner
	// steps of SIM_DT/4 (1600 Hz) — see SIM_TIRE_SUBSTEPS below.

	.gear_ratios = { -9.0f, 8.6f, 6.7f, 5.4f, 4.48f, 3.92f, 3.44f, 3.06f, 2.59f },
	.gear_torque = { 300.0f, 390.0f, 515.0f, 650.0f, 775.0f, 800.0f, 800.0f, 800.0f, 800.0f },
	.gear_torque_wet = 0.47f,
	.driveline_eff = 0.95f,
	// 7-point race engine curve: effective gearbox input shaft, about 400 kW at the top.
	.engine_rpm_pts = { 1000.0f, 2500.0f, 4200.0f, 5600.0f, 6600.0f, 7350.0f, 7550.0f },
	.engine_trq_pts = { 584.0f, 707.0f, 738.0f, 675.0f, 575.0f, 450.0f, 210.0f },
	.engine_inertia = 0.15f,			// docs/DRIVETRAIN.md §2
	.idle_omega = 94.24778f,			// 900 rpm
	.clutch_omega = 115.19173f,			// 1100 rpm (docs/DRIVETRAIN.md §1)
	.clutch_hold_omega = 471.23890f,	// 4500 rpm: launch-flare rpm at full throttle
	.clutch_min = 0.9f,					// clutch torque-factor floor at standstill
	.creep_throttle = 0.0f,				// a racing clutch: no creep at idle
	.limiter_omega = 785.39816f,		// 7500 rpm
	.overrev_omega = 816.81409f,		// 7800 rpm
	.eb_torque_idle = -22.0f,
	.eb_torque_red = -82.0f,
	.eb_fade_throttle = 0.10f,
	.eb_slip_lo = 0.02f,
	.eb_slip_hi = 0.06f,
	.lsd_preload = 38.0f,
	.lsd_power_lock = 0.40f,
	.lsd_coast_lock = 0.22f,
	.lsd_viscous_omega = 2.4f,
	.shock_k = 1.0f,
	.shock_max = 400.0f,
	.shift_push = 18.0f,

	.arb_front = 36000.0f, // the front takes most of the roll: it lets go first
	.arb_rear = 18000.0f,

	// Realistic racing-slick load sensitivity: 1.5 kN lateral transfer reduces
	// warm axle grip by ~2.6% while keeping heavily loaded braking tires responsive.
	.k_load = 0.138f, // docs/SUSPENSION.md §3
	.load_clamp_lo = 0.70f,
	.load_clamp_hi = 1.15f,

	.relax_len = 0.26f,	   // docs/DRIVETRAIN.md §5
	.relax_tau_max = 0.05f,

	// 58/42. Enough to use the downforce: a full pedal stops the car with 3.7 g at
	// 280 km/h. Below about 220 km/h it is more than the front tyres can hold, so the
	// foot has to come off the pedal as the car slows down.
	.brake_torque_front = 2250.0f,
	.brake_torque_rear = 1630.0f,
	.brake_rear_hold = 540.0f,
	.brake_rear_aero = 0.27f,
	.brake_rear_wet = 0.30f,
	.handbrake_torque = 2500.0f,

	.ers_capacity = 4.0e6f,
	.ers_power = 350000.0f,
	.ers_torque_max = 500.0f,
	.ers_speed = 50.0f / 3.6f,
	.drs_drag = 0.68f,
	.drs_front_aero = 0.66f,
	.drs_rear_aero = 0.62f,
	.drs_travel = 0.12f,

	.wear_energy = 1.7e7f,
	.flat_metres = 90.0f,

	.max_steer = 0.5235988f, // 30 degrees

	.ffb_caster_trail = 0.020f,
	.ffb_scrub_radius = 0.018f,
	.ffb_steering_ratio = 11.4f,
};

#define TWO_PI_F 6.2831855f

// In this right-handed chassis frame, up cross forward = +X = driver left.
// Preserve the original right-first wheel slots (FR, FL, RR, RL). Use the
// same side sign for hub position, toe, camber thrust and kingpin scrub.
static float sWheelSide( int i )
{
	return ( i & 1 ) ? 1.0f : -1.0f;
}

static b3Vec3 sVehicleHardpoint( int i )
{
	const VehicleTuning* t = &kTuning;
	float x = sWheelSide( i ) * t->track_half;
	float z = ( i < 2 ) ? t->wheelbase_half : -t->wheelbase_half;
	return ( b3Vec3 ){ x, t->hardpoint_y, z };
}

static int sIsFront( int i )
{
	return i < 2;
}

// ---------------------------------------------------------------------------
// Mass layout -> composite CoM + inertia tensor (docs/SUSPENSION.md §4)
// ---------------------------------------------------------------------------

// Point masses of the layout table (the tub/body is the uniform box below;
// the 4 unsprung corners are appended from the hardpoint positions).
typedef struct MassPoint
{
	float m;
	b3Vec3 p;
} MassPoint;

#define SIM_BOX_MASS 350.0f // tub/body: uniform 1.9 x 1.1 x 4.4 box
// A race car carries its heavy parts on the floor. With the tub at the origin
// the car would tip before it slides; from here the centre of mass sits 0.51 m
// up, which puts the tipping limit at 1.64 g without downforce, above the grip.
#define SIM_BOX_CENTER_Y ( -0.35f ) // floor/undertray-heavy monocoque

static const MassPoint kMassPoints[] = {
	{ 220.0f, { 0.0f, -0.35f, -0.90f } }, // engine + gearbox (dry sump, low)
	{ 80.0f, { 0.0f, -0.15f, 0.20f } },	  // driver (reclined)
	{ 40.0f, { 0.0f, -0.40f, -0.30f } },  // fuel (floor cell)
	{ 22.0f, { 0.0f, -0.55f, 0.60f } },	  // ballast (bolted to the floor)
};
#define SIM_MASS_POINT_COUNT 4

// Composite CoM + principal (diagonal) inertia: box formula for the tub,
// parallel-axis for every point mass. The small Iyz product (~10 kg m^2,
// <1% of pitch) is dropped — principal axes assumed body-aligned. Fixed
// float math, fixed iteration order: bit-identical native/wasm.
b3MassData vehicle_mass_data( void )
{
	const VehicleTuning* t = &kTuning;

	// Gather all point masses: table + 4 unsprung corners at the hardpoints.
	MassPoint pts[SIM_MASS_POINT_COUNT + SIM_WHEEL_COUNT];
	for ( int i = 0; i < SIM_MASS_POINT_COUNT; ++i )
	{
		pts[i] = kMassPoints[i];
	}
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		pts[SIM_MASS_POINT_COUNT + i].m = t->unsprung_mass;
		pts[SIM_MASS_POINT_COUNT + i].p = sVehicleHardpoint( i );
	}

	// Composite CoM (box center contributes its moment at SIM_BOX_CENTER_Y).
	float total = SIM_BOX_MASS;
	b3Vec3 moment = { 0.0f, SIM_BOX_MASS * SIM_BOX_CENTER_Y, 0.0f };
	for ( int i = 0; i < SIM_MASS_POINT_COUNT + SIM_WHEEL_COUNT; ++i )
	{
		total += pts[i].m;
		moment = b3MulAdd( moment, pts[i].m, pts[i].p );
	}
	b3Vec3 com = b3MulSV( 1.0f / total, moment );

	// Uniform box about its own center, then parallel-axis to the CoM.
	float w = 2.0f * t->half_extent_x;
	float h = 2.0f * t->half_extent_y;
	float d = 2.0f * t->half_extent_z;
	float box_dy = SIM_BOX_CENTER_Y - com.y;
	float ixx = ( SIM_BOX_MASS / 12.0f ) * ( h * h + d * d ) + SIM_BOX_MASS * ( box_dy * box_dy + com.z * com.z );
	float iyy = ( SIM_BOX_MASS / 12.0f ) * ( w * w + d * d ) + SIM_BOX_MASS * ( com.x * com.x + com.z * com.z );
	float izz = ( SIM_BOX_MASS / 12.0f ) * ( w * w + h * h ) + SIM_BOX_MASS * ( com.x * com.x + box_dy * box_dy );

	for ( int i = 0; i < SIM_MASS_POINT_COUNT + SIM_WHEEL_COUNT; ++i )
	{
		float dx = pts[i].p.x - com.x;
		float dy = pts[i].p.y - com.y;
		float dz = pts[i].p.z - com.z;
		ixx += pts[i].m * ( dy * dy + dz * dz );
		iyy += pts[i].m * ( dx * dx + dz * dz );
		izz += pts[i].m * ( dx * dx + dy * dy );
	}

	// Translational mass is the SPRUNG mass (docs/SUSPENSION.md §1): the four
	// unsprung corners carry their own weight to the ground through the tire
	// springs. Rotationally the wheels move with the chassis (only their
	// strut DOF is separate), so the tensor keeps the full layout.
	b3MassData md;
	md.mass = total - 4.0f * t->unsprung_mass;
	md.center = com;
	md.inertia = ( b3Matrix3 ){
		.cx = { ixx, 0.0f, 0.0f },
		.cy = { 0.0f, iyy, 0.0f },
		.cz = { 0.0f, 0.0f, izz },
	};
	return md;
}

// ---------------------------------------------------------------------------
// Creation / reset
// ---------------------------------------------------------------------------

static b3Quat sYawQuat( float yaw )
{
	// Rotation about world +Y using Box3D's deterministic cos/sin.
	b3CosSin cs = b3ComputeCosSin( 0.5f * yaw );
	b3Quat q = { { 0.0f, cs.sine, 0.0f }, cs.cosine };
	return q;
}

static void sClearDamage( Vehicle* v )
{
	memset( v->episodes, 0, sizeof( v->episodes ) );
	v->damage_overall = 0.0f;
	v->damage_steer = 0.0f;
	v->damage_toe_front = 0.0f;
	v->damage_toe_rear = 0.0f;
	memset( v->zone_damage, 0, sizeof( v->zone_damage ) );
	v->part_flags = 0u;
	memset( v->wheel_damage, 0, sizeof( v->wheel_damage ) );
	memset( v->wheel_toe_bend, 0, sizeof( v->wheel_toe_bend ) );
	memset( v->wheel_camber_bend, 0, sizeof( v->wheel_camber_bend ) );
	memset( v->wheel_puncture, 0, sizeof( v->wheel_puncture ) );
	v->engine_damage = 0.0f;
	v->crank_phase = 0.0f;
	v->scrape_intensity = 0.0f;
	v->step_force = b3Vec3_zero;
	v->step_torque = b3Vec3_zero;
}

void vehicle_apply_force( Vehicle* v, b3Vec3 force, b3Pos world_point )
{
	b3Body_ApplyForce( v->chassis, force, world_point, true );
	v->step_force = b3Add( v->step_force, force );
	b3Pos world_com = b3Body_GetWorldCenter( v->chassis );
	v->step_torque = b3Add( v->step_torque, b3Cross( b3Sub( world_point, world_com ), force ) );
}

static void sApplyForceToCenter( Vehicle* v, b3Vec3 force )
{
	b3Body_ApplyForceToCenter( v->chassis, force, true );
	v->step_force = b3Add( v->step_force, force );
}

static void sApplyTorque( Vehicle* v, b3Vec3 torque )
{
	b3Body_ApplyTorque( v->chassis, torque, true );
	v->step_torque = b3Add( v->step_torque, torque );
}

// A full store and a shut wing.
static void sResetWingAndMotor( Vehicle* v )
{
	v->energy = kTuning.ers_capacity;
	v->recovered = 0.0f;
	v->wing = v->bias = v->gearing = 0;
	car2_reset( v );
	tyre2_reset( v );
#ifdef SIM_PRACTICE_BALANCE
	v->practice_roll = v->practice_coast = 0;
#endif
	v->drs_allowed = 0;
	v->drs_shut = 0;
	v->drs_open = 0.0f;
	v->boost = 0.0f;
	v->electric_w = 0.0f;
}

void vehicle_create( b3WorldId world, Vehicle* v, b3Vec3 pos, float yaw )
{
	const VehicleTuning* t = &kTuning;

	// Compounds and minimum pressures until the track names its own.
	v->t2_set[0] = v->t2_set[1] = 0;
	tyre2_circuit_default( v );

	b3BodyDef bodyDef = b3DefaultBodyDef();
	bodyDef.type = b3_dynamicBody;
	bodyDef.position = pos;
	bodyDef.rotation = sYawQuat( yaw );
	bodyDef.enableSleep = false; // forces are ignored on sleeping bodies
	bodyDef.name = "chassis";

	v->chassis = b3CreateBody( world, &bodyDef );

	b3ShapeDef shapeDef = b3DefaultShapeDef();
	shapeDef.density = 1.0f; // overridden by explicit mass data below
	shapeDef.baseMaterial.friction = 0.5f;
	shapeDef.baseMaterial.restitution = 0.0f;
	shapeDef.filter.categoryBits = SIM_CAT_CHASSIS;
	// Landscape only. Everything else is a crush contact (crash.c).
	shapeDef.filter.maskBits = SIM_CAT_MESH;
	// Crash damage (docs/SOFTBODY.md Phase 2): hit events on the chassis feed
	// the deterministic damage model. Output-only telemetry that also drives
	// physics — the events themselves never alter the step, only what we read.
	shapeDef.enableHitEvents = true;

	b3BoxHull box = b3MakeBoxHull( t->half_extent_x, t->half_extent_y, t->half_extent_z );
	v->chassis_shape = b3CreateHullShape( v->chassis, &shapeDef, &box.base );

	// Mass properties computed from the docs/SUSPENSION.md §4 mass layout
	// (sprung translational mass, full-layout CoM + principal tensor).
	b3Body_SetMassData( v->chassis, vehicle_mass_data() );

	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->wheels[i] = ( WheelRuntime ){ 0 };
		v->wheels[i].travel = t->rest_length; // full droop: the car hangs
		v->wheels[i].t_surf = t->thermal_t_start;
		v->wheels[i].t_core = t->thermal_t_start;
		v->wheels[i].t_brake = t->thermal_brake_start;
	}
	sResetWingAndMotor( v );
	v->rack_torque = 0.0f;
	// Drivetrain at spawn: 1st gear engaged, engine at idle, no shift pending.
	v->engine_omega = t->idle_omega;
	v->gear = 1;
	v->shift_ticks = 0;
	v->shift_target = 1;
	v->shift_is_down = 0;
	v->shock_ticks = 0;
	v->shock_torque = 0.0f;
	v->throttle_plenum = 0.0f;
	v->brake_pressure = 0.0f;
	v->prev_flags = 0;
	sClearDamage( v );
	v->draft_drag_scale = 1.0f;
	v->draft_front_aero_scale = 1.0f;
	v->in_pit_lane = 0;
	v->wetness = 0.0f;
	v->compound = SIM_COMPOUND_MEDIUM;
	v->wear_rate = 0.0f;
	v->features = 0u;
	v->valid = 1;
}

void vehicle_destroy( Vehicle* v )
{
	if ( v->valid && b3Body_IsValid( v->chassis ) )
	{
		b3DestroyBody( v->chassis );
	}
	v->valid = 0;
}

void vehicle_reset( b3WorldId world, Vehicle* v, b3Vec3 pos, float yaw )
{
	(void)world;
	// Tear down any stale chassis contacts / transient TOI flags before
	// placing the body back at spawn so post-crash resets replay bit-exact.
	b3Body_Disable( v->chassis );
	b3Body_SetTransform( v->chassis, pos, sYawQuat( yaw ) );
	b3Body_Enable( v->chassis );
	b3Body_SetLinearVelocity( v->chassis, b3Vec3_zero );
	b3Body_SetAngularVelocity( v->chassis, b3Vec3_zero );
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->wheels[i] = ( WheelRuntime ){ 0 };
		v->wheels[i].travel = kTuning.rest_length; // full droop, as created
		// Tires & brakes back to the start: a reset run must replay identically.
		v->wheels[i].t_surf = kTuning.thermal_t_start;
		v->wheels[i].t_core = kTuning.thermal_t_start;
		v->wheels[i].t_brake = kTuning.thermal_brake_start;
	}
	sResetWingAndMotor( v );
	v->rack_torque = 0.0f;
	// Drivetrain back to the spawn state (1st gear, idle, no shift/shock
	// pending, edge-detector cleared) — a reset run must replay identically.
	v->engine_omega = kTuning.idle_omega;
	v->gear = 1;
	v->shift_ticks = 0;
	v->shift_target = 1;
	v->shift_is_down = 0;
	v->shock_ticks = 0;
	v->shock_torque = 0.0f;
	v->throttle_plenum = 0.0f;
	v->brake_pressure = 0.0f;
	v->prev_flags = 0;
	vehicle_grid_revs( v );
	// A reset run must replay identically: crash damage back to pristine.
	sClearDamage( v );
	v->draft_drag_scale = 1.0f;
	v->draft_front_aero_scale = 1.0f;
	v->in_pit_lane = 0;
}

// A driver on the grid holds the engine at its launch revs with the clutch in.
// Without the feature the lights go out with the engine at idle.
void vehicle_grid_revs( Vehicle* v )
{
	if ( ( v->features & SIM_FEATURE_DRIVELINE ) != 0u )
	{
		v->engine_omega = kTuning.clutch_hold_omega;
	}
}

void vehicle_seed_wheel_centers( Vehicle* v )
{
	// Rejoin at full droop. The next solver tick owns contact, load and travel.
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		b3Vec3 hub = sVehicleHardpoint( i );
		hub.y -= v->wheels[i].travel;
		v->wheels[i].wheel_center = b3Body_GetWorldPoint( v->chassis, hub );
	}
}

void vehicle_pit_service( Vehicle* v )
{
	if ( !v || !v->valid )
	{
		return;
	}
	sClearDamage( v );
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		v->wheels[i].t_surf = kTuning.thermal_t_opt;
		v->wheels[i].t_core = kTuning.thermal_t_opt - 3.0f;
		v->wheels[i].t_brake = 250.0f;
		v->wheels[i].wear = 0.0f;
		v->wheels[i].flat = 0.0f;
	}
	if ( ( v->features & SIM_FEATURE_TYRE2 ) != 0u )
	{
		// The new set comes off the blankets at the pressures of the setup:
		// nothing of the old set's heat stays in zones, bulk, carcass or gas.
		tyre2_new_set( v );
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			// The two temperatures the older code reads, as tyre2_tick leaves them.
			v->wheels[i].t_surf = v->t2[i].zone[1];
			v->wheels[i].t_core = v->t2[i].carcass;
		}
	}
}

// ---------------------------------------------------------------------------
// Crash damage (docs/SOFTBODY.md Phase 2)
// ---------------------------------------------------------------------------

// Severity of a hit equal to running into a rigid wall at `v`: 0 at the
// threshold, 0.4 at 15 m/s, 0.8 at 28, and still rising at 70 (1.4), where the
// old straight line stopped at 28.
#define SIM_DAMAGE_SEV_MAX 2.325f
#define SIM_DAMAGE_SEV_HALF 40.8f
#define SIM_DAMAGE_EFF_MAX 1.75f
// Per-component gains from one impact's severity.
#define SIM_DAMAGE_K_OVERALL 0.60f	  // damage_overall increment at sev=1
#define SIM_DAMAGE_K_STEER 0.55f	  // damage_steer increment (front impacts)
#define SIM_DAMAGE_K_TOE 0.015f		  // toe bend (rad) increment at sev=1
#define SIM_DAMAGE_TOE_CLAMP 0.030f	  // |toe damage| clamp (rad) ~1.7 deg
// Effect magnitudes felt in vehicle_update.
#define SIM_DAMAGE_AERO_LOSS 0.40f	  // cl *= (1 - LOSS*damage_overall)
#define SIM_DAMAGE_STEER_LOSS 0.30f	  // max_steer *= (1 - LOSS*damage_steer)

static float sClampMag( float x, float m )
{
	return b3ClampFloat( x, -m, m );
}

// ---------------------------------------------------------------------------
// Grass surface (docs/ROAD-SURFACE.md §6) — off-corridor wheels ride the flat
// grass plane: reduced bristle friction plus a rolling drag, so going off
// costs time but is recoverable. Both effects are completely inert for
// on-corridor wheels (mu scale is exactly 1.0f, the drag branch is untaken),
// which keeps v1 replay hashes byte-identical.
// ---------------------------------------------------------------------------

#define SIM_GRASS_MU_SCALE 0.55f  // bristle-friction multiplier on grass
#define SIM_GRASS_DRAG_COEF 30.0f // N per (m/s) of in-plane patch velocity
								  // (~600 N per wheel at 20 m/s, linear in speed)

// Matches road.c sTurfUndulation so off-corridor v2 mesh raycasts (circuit
// aprons/runoff) carry the same C1 ±21.5 mm turf/gravel undulations & normal
// perturbation as the analytic off-corridor grass surface. Never called on v1.
static void sTurfUndulation( float x, float z, float* out_h, float* out_dx, float* out_dz )
{
	static const float kx[4] = { 2.267249f, -1.009653f, 0.543112f, -0.808803f };
	static const float kz[4] = { 1.308997f, 2.165209f, -0.747530f, -0.294380f };
	static const float amp[4] = { 0.0055f, 0.0045f, 0.0065f, 0.0050f };
	static const float ph[4] = { 0.37f, 1.91f, 4.13f, 2.67f };

	float h = 0.0f;
	float dx = 0.0f;
	float dz = 0.0f;
	for ( int m = 0; m < 4; ++m )
	{
		b3CosSin cs = b3ComputeCosSin( kx[m] * x + kz[m] * z + ph[m] );
		h += amp[m] * cs.sine;
		float d = amp[m] * cs.cosine;
		dx += d * kx[m];
		dz += d * kz[m];
	}
	*out_h = h;
	*out_dx = dx;
	*out_dz = dz;
}

// Off-corridor terrain raycast (docs/TERRAIN.md §2, v2 tracks only): one
// straight-down world-space ray per off-corridor wheel per TICK against the
// landscape mesh (SIM_CAT_MESH — prop boxes excluded, you cannot drive on a
// tire stack). Origin SIM_TERRAIN_RAY_UP above the hardpoint (immune to a
// hardpoint momentarily below a slope after a hard landing), total length
// SIM_TERRAIN_RAY_LEN (reaches RAY_LEN − RAY_UP below the hardpoint — anything
// farther is far out of suspension reach anyway). Ray miss falls back to the
// flat ground_y grass plane from the road query — exactly the pre-raycast
// surface. One ray per tick, not per substep: the ray origin is the hardpoint,
// which is FROZEN within the tick (the chassis integrates at tick level), so a
// per-substep ray against static geometry would return the identical hit 4x —
// the tick-level hit plane is exact, not an approximation.
#define SIM_TERRAIN_RAY_UP 5.0f
#define SIM_TERRAIN_RAY_LEN 10.0f

static float sDamageSeverity( float v )
{
	float x = v - SIM_DAMAGE_THRESHOLD;
	return x > 0.0f ? SIM_DAMAGE_SEV_MAX * x / ( x + SIM_DAMAGE_SEV_HALF ) : 0.0f;
}

static float sMaterialDamageFactor( uint16_t colliderKind, uint16_t material )
{
	switch ( colliderKind )
	{
		case SIM_COLLIDER_MOVABLE:
			// Its mass is already in the equivalent speed (crash.c), so plastic
			// is only softer here, not harmless.
			return material == SIM_MAT_FOAM	   ? 0.008f
				   : material == SIM_MAT_PLASTIC ? 0.50f
				   : material == SIM_MAT_RUBBER	 ? 0.72f
				   : material == SIM_MAT_WOOD	   ? 0.90f
				   : material == SIM_MAT_STEEL	   ? 0.95f
											   : 1.15f;
		case SIM_COLLIDER_FOAM_BOARD:
			return 0.008f;
		case SIM_COLLIDER_FLEX_BOLLARD:
			return 0.015f;
		case SIM_COLLIDER_TIRE_STACK:
			return 0.72f;
		case SIM_COLLIDER_ARMCO_RAIL:
		case SIM_COLLIDER_FLOODLIGHT_MAST:
			return 1.00f;
		case SIM_COLLIDER_BREAKABLE_POST:
			return 0.65f;
		case SIM_COLLIDER_CAR:
			return 0.78f;
		case SIM_COLLIDER_CONCRETE_WALL:
		case SIM_COLLIDER_TREE_TRUNK:
		case SIM_COLLIDER_BOULDER:
			return 1.15f;
		default:
			break;
	}
	switch ( material )
	{
		case SIM_MAT_FOAM:
			return 0.008f;
		case SIM_MAT_PLASTIC:
			return 0.015f;
		case SIM_MAT_RUBBER:
			return 0.72f;
		case SIM_MAT_STEEL:
			return 1.00f;
		case SIM_MAT_CONCRETE:
		case SIM_MAT_WOOD:
		case SIM_MAT_ROCK:
			return 1.15f;
		default:
			return 1.00f;
	}
}

static void sDamageWheelCorner( Vehicle* v, int w, float eff_sev, float scale, b3Vec3 localPoint )
{
	float wd = eff_sev * 1.15f * scale;
	v->wheel_damage[w] = b3ClampFloat( v->wheel_damage[w] + wd, 0.0f, 1.0f );

	float side = sWheelSide( w ); // +1 left (FL/RL), -1 right (FR/RR)
	float axle_z = ( w < 2 ) ? kTuning.wheelbase_half : -kTuning.wheelbase_half;
	float toe_dir = ( localPoint.z > axle_z ) ? -side : side;
	v->wheel_toe_bend[w] = sClampMag( v->wheel_toe_bend[w] + toe_dir * eff_sev * 0.14f * scale, 0.24f );

	float cam_dir = ( localPoint.y >= 0.0f ) ? -side : side;
	v->wheel_camber_bend[w] = sClampMag( v->wheel_camber_bend[w] + cam_dir * eff_sev * 0.16f * scale, 0.26f );

	if ( v->wheel_damage[w] > 0.30f )
	{
		v->wheel_puncture[w] = b3ClampFloat( v->wheel_puncture[w] + eff_sev * 0.70f * scale, 0.0f, 1.0f );
	}
}

static void sApplyImpactFrom( Vehicle* v, float approachSpeed, float chargedSpeed, b3Vec3 localPoint,
								uint16_t colliderKind, uint16_t material, uint32_t* out_flags )
{
	if ( out_flags != NULL )
	{
		*out_flags = 0u;
	}
	if ( approachSpeed <= SIM_DAMAGE_THRESHOLD || approachSpeed <= chargedSpeed )
	{
		return; // below threshold: pristine, no damage (clean-lap guarantee)
	}

	float sev = sDamageSeverity( approachSpeed ) - sDamageSeverity( chargedSpeed );

	float mat_factor = sMaterialDamageFactor( colliderKind, material );
	float eff_sev = b3ClampFloat( sev * mat_factor, 0.0f, SIM_DAMAGE_EFF_MAX );
	int is_light = ( colliderKind == SIM_COLLIDER_FOAM_BOARD || colliderKind == SIM_COLLIDER_FLEX_BOLLARD ||
					 material == SIM_MAT_FOAM ||
					 ( material == SIM_MAT_PLASTIC && colliderKind != SIM_COLLIDER_MOVABLE ) );

	// Legacy overall damage accrues from every above-threshold impact (light
	// foam/plastic impacts cap cosmetic scuff contribution to 0.12f).
	float prev_overall = v->damage_overall;
	float next_overall = v->damage_overall + eff_sev * SIM_DAMAGE_K_OVERALL;
	if ( is_light )
	{
		float cap_overall = prev_overall > 0.12f ? prev_overall : 0.12f;
		v->damage_overall = b3ClampFloat( next_overall, 0.0f, cap_overall );
	}
	else
	{
		v->damage_overall = b3ClampFloat( next_overall, 0.0f, 1.0f );
	}

	// Region: front (+Z) vs rear (-Z); side sign from local X (+ = left).
	if ( !is_light )
	{
		int front = localPoint.z >= 0.0f;
		float side = ( localPoint.x >= 0.0f ) ? 1.0f : -1.0f;
		if ( front )
		{
			v->damage_steer = b3ClampFloat( v->damage_steer + eff_sev * SIM_DAMAGE_K_STEER, 0.0f, 1.0f );
			v->damage_toe_front =
				sClampMag( v->damage_toe_front + side * eff_sev * SIM_DAMAGE_K_TOE, SIM_DAMAGE_TOE_CLAMP );
		}
		else
		{
			v->damage_toe_rear =
				sClampMag( v->damage_toe_rear + side * eff_sev * SIM_DAMAGE_K_TOE, SIM_DAMAGE_TOE_CLAMP );
		}
	}

	// 10-zone structural routing (+Z forward, +X left, +Y up).
	// Strictly mutually exclusive lateral/vertical routing prevents zone &
	// engine double-counting in overlap bands and keeps normal-height wall
	// scrapes out of SIM_ZONE_UNDERBODY.
	float z_gain = eff_sev * 1.40f;
	float prev_zones[SIM_ZONE_COUNT];
	float prev_zone_sum = 0.0f;
	for ( uint32_t z = 0; z < SIM_ZONE_COUNT; ++z )
	{
		prev_zones[z] = v->zone_damage[z];
		prev_zone_sum += prev_zones[z];
	}

	if ( localPoint.z > 0.95f )
	{
		if ( b3AbsFloat( localPoint.x ) < 0.28f )
		{
			v->zone_damage[SIM_ZONE_FRONT_CENTER] += z_gain;
			v->zone_damage[SIM_ZONE_FRONT_LEFT] += z_gain * 0.48f;
			v->zone_damage[SIM_ZONE_FRONT_RIGHT] += z_gain * 0.48f;
			if ( !is_light )
			{
				// Frontal crashbox shock propagates rearward into both sidepods/radiators.
				v->zone_damage[SIM_ZONE_SIDE_LEFT] += z_gain * 0.45f;
				v->zone_damage[SIM_ZONE_SIDE_RIGHT] += z_gain * 0.45f;
				v->engine_damage += eff_sev * 0.18f;
				// A square hit pushes the whole nose back into both front corners.
				sDamageWheelCorner( v, 0, eff_sev, 0.48f, localPoint );
				sDamageWheelCorner( v, 1, eff_sev, 0.48f, localPoint );
			}
		}
		else if ( localPoint.x >= 0.28f )
		{
			v->zone_damage[SIM_ZONE_FRONT_LEFT] += z_gain;
			v->zone_damage[SIM_ZONE_FRONT_CENTER] += z_gain * 0.58f;
			if ( !is_light )
			{
				// Oblique front-left impact propagates structural shock into the left sidepod/radiator.
				v->zone_damage[SIM_ZONE_SIDE_LEFT] += z_gain * 0.58f;
				v->engine_damage += eff_sev * 0.20f;
				sDamageWheelCorner( v, 1, eff_sev, 1.0f, localPoint ); // 1 = FL
			}
		}
		else
		{
			v->zone_damage[SIM_ZONE_FRONT_RIGHT] += z_gain;
			v->zone_damage[SIM_ZONE_FRONT_CENTER] += z_gain * 0.58f;
			if ( !is_light )
			{
				// Oblique front-right impact propagates structural shock into the right sidepod/radiator.
				v->zone_damage[SIM_ZONE_SIDE_RIGHT] += z_gain * 0.58f;
				v->engine_damage += eff_sev * 0.20f;
				sDamageWheelCorner( v, 0, eff_sev, 1.0f, localPoint ); // 0 = FR
			}
		}
	}
	else if ( localPoint.z < -0.95f )
	{
		if ( b3AbsFloat( localPoint.x ) < 0.28f )
		{
			v->zone_damage[SIM_ZONE_REAR_CENTER] += z_gain;
			v->zone_damage[SIM_ZONE_REAR_LEFT] += z_gain * 0.40f;
			v->zone_damage[SIM_ZONE_REAR_RIGHT] += z_gain * 0.40f;
			if ( !is_light )
			{
				v->zone_damage[SIM_ZONE_SIDE_LEFT] += z_gain * 0.28f;
				v->zone_damage[SIM_ZONE_SIDE_RIGHT] += z_gain * 0.28f;
				v->engine_damage += eff_sev * 0.48f;
			}
		}
		else if ( localPoint.x >= 0.28f )
		{
			v->zone_damage[SIM_ZONE_REAR_LEFT] += z_gain;
			v->zone_damage[SIM_ZONE_REAR_CENTER] += z_gain * 0.48f;
			if ( !is_light )
			{
				v->zone_damage[SIM_ZONE_SIDE_LEFT] += z_gain * 0.42f;
				sDamageWheelCorner( v, 3, eff_sev, 1.0f, localPoint ); // 3 = RL
				v->engine_damage += eff_sev * 0.26f;
			}
		}
		else
		{
			v->zone_damage[SIM_ZONE_REAR_RIGHT] += z_gain;
			v->zone_damage[SIM_ZONE_REAR_CENTER] += z_gain * 0.48f;
			if ( !is_light )
			{
				v->zone_damage[SIM_ZONE_SIDE_RIGHT] += z_gain * 0.42f;
				sDamageWheelCorner( v, 2, eff_sev, 1.0f, localPoint ); // 2 = RR
				v->engine_damage += eff_sev * 0.26f;
			}
		}
	}
	else
	{
		if ( localPoint.y > 0.45f )
		{
			v->zone_damage[SIM_ZONE_ROOF_HALO] += z_gain;
		}
		else if ( ( localPoint.y < -0.35f && b3AbsFloat( localPoint.x ) <= 0.75f ) ||
				  ( colliderKind == SIM_COLLIDER_TERRAIN && localPoint.y < -0.05f ) )
		{
			v->zone_damage[SIM_ZONE_UNDERBODY] += z_gain;
			if ( !is_light )
			{
				v->engine_damage += eff_sev * 0.20f;
			}
		}
		else if ( localPoint.x > 0.25f )
		{
			v->zone_damage[SIM_ZONE_SIDE_LEFT] += z_gain;
			if ( !is_light )
			{
				v->engine_damage += eff_sev * 0.40f;
				if ( localPoint.z > 0.45f )
				{
					v->zone_damage[SIM_ZONE_FRONT_LEFT] += z_gain * 0.45f;
					v->zone_damage[SIM_ZONE_FRONT_CENTER] += z_gain * 0.30f;
					sDamageWheelCorner( v, 1, eff_sev, 0.55f, localPoint );
				}
				else if ( localPoint.z < -0.45f )
				{
					v->zone_damage[SIM_ZONE_REAR_LEFT] += z_gain * 0.45f;
					sDamageWheelCorner( v, 3, eff_sev, 0.55f, localPoint );
				}
			}
		}
		else if ( localPoint.x < -0.25f )
		{
			v->zone_damage[SIM_ZONE_SIDE_RIGHT] += z_gain;
			if ( !is_light )
			{
				v->engine_damage += eff_sev * 0.40f;
				if ( localPoint.z > 0.45f )
				{
					v->zone_damage[SIM_ZONE_FRONT_RIGHT] += z_gain * 0.45f;
					v->zone_damage[SIM_ZONE_FRONT_CENTER] += z_gain * 0.30f;
					sDamageWheelCorner( v, 0, eff_sev, 0.55f, localPoint );
				}
				else if ( localPoint.z < -0.45f )
				{
					v->zone_damage[SIM_ZONE_REAR_RIGHT] += z_gain * 0.45f;
					sDamageWheelCorner( v, 2, eff_sev, 0.55f, localPoint );
				}
			}
		}
		else
		{
			v->zone_damage[SIM_ZONE_UNDERBODY] += z_gain * 0.50f;
		}
	}

	float new_zone_sum = 0.0f;
	for ( uint32_t z = 0; z < SIM_ZONE_COUNT; ++z )
	{
		if ( is_light )
		{
			// Foam boards & flexible bollards produce cosmetic paint scuff only (cap 0.12f).
			float cap = prev_zones[z] > 0.12f ? prev_zones[z] : 0.12f;
			v->zone_damage[z] = b3ClampFloat( v->zone_damage[z], 0.0f, cap );
		}
		else
		{
			v->zone_damage[z] = b3ClampFloat( v->zone_damage[z], 0.0f, 1.0f );
		}
		new_zone_sum += v->zone_damage[z];
	}
	v->engine_damage = b3ClampFloat( v->engine_damage, 0.0f, 1.0f );

	// Monotonic part & wheel detachment thresholds (never triggered by foam/plastic).
	uint32_t old_parts = v->part_flags;
	uint32_t pf = old_parts;
	if ( !is_light )
	{
		if ( v->zone_damage[SIM_ZONE_FRONT_LEFT] >= 0.26f || v->zone_damage[SIM_ZONE_FRONT_CENTER] >= 0.44f )
		{
			pf |= SIM_PART_FRONT_WING_L;
		}
		if ( v->zone_damage[SIM_ZONE_FRONT_RIGHT] >= 0.26f || v->zone_damage[SIM_ZONE_FRONT_CENTER] >= 0.44f )
		{
			pf |= SIM_PART_FRONT_WING_R;
		}
		if ( v->zone_damage[SIM_ZONE_FRONT_CENTER] >= 0.42f )
		{
			pf |= SIM_PART_NOSE_CONE;
		}
		if ( v->zone_damage[SIM_ZONE_REAR_CENTER] >= 0.34f )
		{
			pf |= SIM_PART_REAR_WING;
		}
		if ( v->zone_damage[SIM_ZONE_SIDE_LEFT] >= 0.38f )
		{
			pf |= SIM_PART_SIDEPOD_L;
		}
		if ( v->zone_damage[SIM_ZONE_SIDE_RIGHT] >= 0.38f )
		{
			pf |= SIM_PART_SIDEPOD_R;
		}
		if ( v->zone_damage[SIM_ZONE_SIDE_LEFT] >= 0.14f || v->zone_damage[SIM_ZONE_FRONT_LEFT] >= 0.22f )
		{
			pf |= SIM_PART_MIRROR_L;
		}
		if ( v->zone_damage[SIM_ZONE_SIDE_RIGHT] >= 0.14f || v->zone_damage[SIM_ZONE_FRONT_RIGHT] >= 0.22f )
		{
			pf |= SIM_PART_MIRROR_R;
		}
		if ( v->zone_damage[SIM_ZONE_ROOF_HALO] >= 0.38f ||
			 ( v->zone_damage[SIM_ZONE_REAR_CENTER] >= 0.55f &&
			   ( v->zone_damage[SIM_ZONE_SIDE_LEFT] + v->zone_damage[SIM_ZONE_SIDE_RIGHT] ) >= 0.30f ) )
		{
			pf |= SIM_PART_ENGINE_COVER;
		}
		if ( v->zone_damage[SIM_ZONE_REAR_CENTER] >= 0.46f || v->zone_damage[SIM_ZONE_UNDERBODY] >= 0.48f )
		{
			pf |= SIM_PART_DIFFUSER;
		}
		for ( int w = 0; w < SIM_WHEEL_COUNT; ++w )
		{
			if ( v->wheel_damage[w] >= 0.54f )
			{
				pf |= ( 1u << ( 10u + (uint32_t)w ) );
			}
		}
	}
	v->part_flags = pf;

	if ( out_flags != NULL )
	{
		uint32_t added = pf & ~old_parts;
		uint32_t fl = 0u;
		if ( new_zone_sum > prev_zone_sum )
		{
			fl |= SIM_IMPACT_DEFORMED;
		}
		if ( added & 0x03FFu )
		{
			fl |= SIM_IMPACT_PART_OFF;
		}
		if ( added & 0x3C00u )
		{
			fl |= SIM_IMPACT_WHEEL_OFF;
		}
		*out_flags = fl;
	}
}

void vehicle_apply_impact( Vehicle* v, float approachSpeed, b3Vec3 localPoint )
{
	vehicle_apply_impact_ex( v, approachSpeed, localPoint, SIM_COLLIDER_CONCRETE_WALL, SIM_MAT_CONCRETE, NULL );
}

void vehicle_apply_impact_ex( Vehicle* v, float approachSpeed, b3Vec3 localPoint, uint16_t colliderKind,
							  uint16_t material, uint32_t* out_flags )
{
	sApplyImpactFrom( v, approachSpeed, 0.0f, localPoint, colliderKind, material, out_flags );
}

uint32_t vehicle_charge_impact( Vehicle* v, float approachSpeed, b3Vec3 localPoint, b3Vec3 localNormal,
								uint16_t colliderKind, uint16_t material )
{
	DamageEpisode* ep = NULL;
	DamageEpisode* oldest = &v->episodes[0];
	for ( int i = 0; i < 4; ++i )
	{
		DamageEpisode* o = &v->episodes[i];
		if ( o->valid && v->episode_tick - o->tick < 160u && b3Dot( o->local_normal, localNormal ) > 0.6f )
		{
			ep = o;
			break;
		}
		if ( !o->valid || ( oldest->valid && o->tick < oldest->tick ) )
		{
			oldest = o;
		}
	}
	if ( ep == NULL )
	{
		ep = oldest;
		ep->valid = 1u;
		ep->v_eq = 0.0f;
	}
	float charged = ep->v_eq;
	ep->local_normal = localNormal;
	ep->tick = v->episode_tick;
	ep->v_eq = b3MaxFloat( charged, approachSpeed );
	uint32_t flags = 0u;
	sApplyImpactFrom( v, approachSpeed, charged, localPoint, colliderKind, material, &flags );
	return flags;
}

void vehicle_accumulate_damage_ex( b3WorldId world, Vehicle* v, SimImpactSink* sink )
{
	b3ContactEvents ev = b3World_GetContactEvents( world );
	const b3ContactHitEvent* best = NULL;
	int car_is_a = 0;
	for ( int i = 0; i < ev.hitCount; ++i )
	{
		const b3ContactHitEvent* h = &ev.hitEvents[i];
		int is_a = B3_ID_EQUALS( h->shapeIdA, v->chassis_shape );
		if ( !is_a && !B3_ID_EQUALS( h->shapeIdB, v->chassis_shape ) )
		{
			continue;
		}
		if ( best == NULL || h->approachSpeed > best->approachSpeed )
		{
			best = h;
			car_is_a = is_a;
		}
	}
	// Kerbs and bottoming need more than 4.5 m/s, so clean laps emit nothing.
	if ( best == NULL || best->approachSpeed < 4.5f )
	{
		return;
	}

	b3Vec3 normal = car_is_a ? b3Neg( best->normal ) : best->normal; // inward onto the car
	b3Vec3 local = b3Body_GetLocalPoint( v->chassis, best->point );
	uint32_t flags = vehicle_charge_impact( v, best->approachSpeed, local, b3Body_GetLocalVector( v->chassis, normal ),
											SIM_COLLIDER_TERRAIN, SIM_MAT_CONCRETE );

	// Bodywork crunches into the ground instead of bouncing off it.
	if ( best->approachSpeed > 9.0f )
	{
		b3Vec3 v_now = b3Body_GetLinearVelocity( v->chassis );
		float v_reb = b3Dot( v_now, normal );
		if ( v_reb > 0.25f )
		{
			b3Body_SetLinearVelocity( v->chassis, b3MulAdd( v_now, -0.18f * v_reb, normal ) );
		}
	}

	if ( sink != NULL && *sink->count < sink->capacity )
	{
		SimImpactEvent* dst = &sink->events[( *sink->count )++];
		dst->world_pos[0] = best->point.x;
		dst->world_pos[1] = best->point.y;
		dst->world_pos[2] = best->point.z;
		dst->local_pos[0] = local.x;
		dst->local_pos[1] = local.y;
		dst->local_pos[2] = local.z;
		dst->world_normal[0] = normal.x;
		dst->world_normal[1] = normal.y;
		dst->world_normal[2] = normal.z;
		dst->approach_speed = best->approachSpeed;
		dst->impulse = b3Body_GetMass( v->chassis ) * best->approachSpeed;
		dst->collider_id = 0xFFFFFFFFu;
		dst->collider_kind = SIM_COLLIDER_TERRAIN;
		dst->material = SIM_MAT_CONCRETE;
		dst->flags = flags;
	}
}

void vehicle_accumulate_damage( b3WorldId world, Vehicle* v )
{
	vehicle_accumulate_damage_ex( world, v, NULL );
}

float vehicle_effect_aero_front( const Vehicle* v )
{
	float body_keep = 1.0f - SIM_DAMAGE_AERO_LOSS * v->damage_overall;
	if ( v->part_flags == 0u )
	{
		return kTuning.aero_cl_front * body_keep;
	}
	float part_loss = 0.0f;
	if ( v->part_flags & SIM_PART_FRONT_WING_L )
	{
		part_loss += 0.18f;
	}
	if ( v->part_flags & SIM_PART_FRONT_WING_R )
	{
		part_loss += 0.18f;
	}
	if ( v->part_flags & SIM_PART_NOSE_CONE )
	{
		part_loss += 0.14f;
	}
	// Multiplicative survival avoids double-penalizing missing wings on top of
	// overall bodywork distortion while staying strictly monotonic & positive.
	float f = b3ClampFloat( body_keep * ( 1.0f - part_loss ), 0.18f, 1.0f );
	return kTuning.aero_cl_front * f;
}

float vehicle_effect_aero_rear( const Vehicle* v )
{
	float body_keep = 1.0f - SIM_DAMAGE_AERO_LOSS * v->damage_overall;
	if ( v->part_flags == 0u )
	{
		return kTuning.aero_cl_rear * body_keep;
	}
	float part_loss = 0.0f;
	if ( v->part_flags & SIM_PART_REAR_WING )
	{
		part_loss += 0.38f;
	}
	if ( v->part_flags & SIM_PART_DIFFUSER )
	{
		part_loss += 0.18f;
	}
	float r = b3ClampFloat( body_keep * ( 1.0f - part_loss ), 0.18f, 1.0f );
	return kTuning.aero_cl_rear * r;
}

float vehicle_effect_max_steer( const Vehicle* v )
{
	return kTuning.max_steer * ( 1.0f - SIM_DAMAGE_STEER_LOSS * v->damage_steer );
}

// ---------------------------------------------------------------------------
// Tire model — continuous brush contact patch (docs/TIRE-MODEL.md §1)
// ---------------------------------------------------------------------------

// Cornering stiffness grows sublinearly with vertical load. The longitudinal
// belt and lateral carcass have distinct elastic rates but share one cap.
static float sLateralGain( float load_ratio )
{
	const float flex = kTuning.brush_y_flex;
	return ( 1.0f + flex ) / ( 1.0f + flex * load_ratio );
}

static float sSmoothstep( float e0, float e1, float x )
{
	float u = b3ClampFloat( ( x - e0 ) / ( e1 - e0 ), 0.0f, 1.0f );
	return u * u * ( 3.0f - 2.0f * u );
}

// Small-angle series on the steering linkage's bounded range (|a| < 0.7).
// Keeping sin and cos consistent matters when converting angles to radii.
// Use only scalar operations with FP contraction disabled on both targets.
static b3CosSin sSteerTrig( float a )
{
	float z = a * a;
	float s = a * ( 1.0f + z * ( -1.0f / 6 + z * ( 1.0f / 120 - z / 5040 ) ) );
	float c = 1.0f + z * ( -0.5f + z * ( 1.0f / 24 + z * ( -1.0f / 720 + z / 40320 ) ) );
	return ( b3CosSin ){ .sine = s, .cosine = c };
}

float vehicle_tire_grip_eff( float t_surf, float t_core )
{
	float t_eff = 0.65f * t_surf + 0.35f * t_core;
	if ( t_eff < 82.0f )
	{
		float d = 82.0f - t_eff;
		return b3MaxFloat( 0.78f, 1.0f - 4.8e-5f * d * d );
	}
	if ( t_eff > 95.0f )
	{
		float d = t_eff - 95.0f;
		return b3MaxFloat( 0.72f, 1.0f - 7.5e-5f * d * d );
	}
	return 1.0f;
}

float vehicle_tire_grip( float t_surf )
{
	return vehicle_tire_grip_eff( t_surf, t_surf );
}

// Soft, medium, hard: grip when new and how long the tread lasts.
static const float kCompoundGrip[SIM_COMPOUND_COUNT] = { 1.014f, 1.0f, 0.984f };
static const float kCompoundLife[SIM_COMPOUND_COUNT] = { 0.70f, 1.0f, 1.55f };

float vehicle_tire_condition( uint32_t compound, float wear, float flat )
{
	float grip = kCompoundGrip[compound < SIM_COMPOUND_COUNT ? compound : SIM_COMPOUND_MEDIUM];
	if ( wear > 0.0f || flat > 0.0f )
	{
		// A steady loss, then the cords show through and it falls off a cliff.
		float cliff = b3MaxFloat( 0.0f, wear - 0.75f );
		grip *= 1.0f - 0.093f * wear - 1.6f * cliff * cliff - 0.03f * flat;
	}
	return grip;
}

// Rubber lost over one sub-step. Hot tread wears faster; a locked wheel is
// ground flat on one side.
static void sWearStep( WheelRuntime* w, uint32_t compound, float rate, float p_fric, float v_long, float r_eff,
					   float fz, float dt )
{
	float life = kTuning.wear_energy * kCompoundLife[compound < SIM_COMPOUND_COUNT ? compound : SIM_COMPOUND_MEDIUM];
	float hot = 1.0f + 0.02f * b3MaxFloat( 0.0f, w->t_surf - 110.0f );
	w->wear = b3MinFloat( 1.0f, w->wear + rate * hot * p_fric * dt / life );
	float roll = b3AbsFloat( w->omega ) * r_eff;
	if ( b3AbsFloat( v_long ) > 8.0f && roll < 0.10f * b3AbsFloat( v_long ) )
	{
		float press = b3MinFloat( 2.0f, fz / kTuning.brush_fz0 );
		w->flat = b3MinFloat( 1.0f, w->flat + rate * press * b3AbsFloat( v_long ) * dt / kTuning.flat_metres );
	}
}

float vehicle_brake_pad_bite( float t_brake )
{
	if ( t_brake < 180.0f )
	{
		return 0.90f + 0.10f * b3ClampFloat( ( t_brake - 25.0f ) / 155.0f, 0.0f, 1.0f );
	}
	if ( t_brake > 650.0f )
	{
		return 1.00f - 0.18f * b3ClampFloat( ( t_brake - 650.0f ) / 250.0f, 0.0f, 1.0f );
	}
	return 1.00f;
}

// Frictional dissipation is the scalar product in the patch frame. Stored
// elastic energy returned during reversals must not turn into heat twice.
float vehicle_slip_power( float fx, float fy, float tread_minus_ground, float v_lat )
{
	return b3MaxFloat( 0.0f, fx * tread_minus_ground - fy * v_lat );
}

// Load law of the tyre of track version 3: the slope of Perantoni and
// Limebeer's fitted Formula One tyre (1.80 at 2,000 N to 1.45 at 6,000 N),
// carried on to heavier loads than the old clamp allowed (tyre2.c).
#define TYRE2_K_LOAD 0.183f
#define TYRE2_LOAD_LO 0.60f
// Brake torque with that tyre, against versions 1 and 2 (23.5 kN at the four
// tyres, about 3 g): a full pedal gives 4 to 4.5 g at 280 km/h, where the
// downforce carries it, and locks the wheels below that without help, as the
// real cars of 2025 and 2026 do (2.5 to 4.1 g above 200 km/h in their
// quickest laps, lower bounds; artifacts/apex/f1_2026.txt) [C by the
// director, 30 December; the size is set by test_tyre2_car].
#ifndef TYRE2_BRAKE
#define TYRE2_BRAKE 1.18f
#endif

// Evaluate the brush patch for one tire with core-coupled bristle stiffness,
// sliding-velocity Stribeck weakening (v_slip), and road-relative camber
// contact-patch falloff (gamma). Calling with t_core=t_surf, v_slip=0, gamma=0
// reduces cleanly to the static reference patch.
static float sBrushPatchEx( float sigma_x, float sigma_y, float fz, float t_surf, float t_core, float mu_scale,
							float v_slip, float gamma, float wetness, float stiff, const Tyre2Patch* p2, float* out_fx,
							float* out_fy, float* out_trail )
{
	const VehicleTuning* t = &kTuning;

	float w_wet = b3ClampFloat( wetness, 0.0f, 1.0f );
	float load_ratio = b3MaxFloat( 0, fz / t->brush_fz0 );
	float a = t->brush_a0 * sqrtf( load_ratio );
	if ( p2 != NULL )
	{
		a *= p2->patch; // pressure: a softer tyre lies longer on the road
	}
	sigma_x *= t->brush_x_gain;
	// Moore leading-edge wet squeeze-film compliance softens lateral sidewall
	// cornering stiffness on wet asphalt while keeping longitudinal belt response crisp.
	sigma_y *= stiff * sLateralGain( load_ratio ) * ( 1.0f - 0.17f * w_wet );
	float sig = sqrtf( sigma_x * sigma_x + sigma_y * sigma_y );
	if ( sig < 1.0e-6f || fz <= 0.0f || mu_scale <= 0.0f )
	{
		*out_fx = 0.0f;
		*out_fy = 0.0f;
		*out_trail = a * ( 1.0f / 3.0f ); // adhesion-only limit as |sigma| -> 0
		return 0.0f;
	}
	float inv_sig = 1.0f / sig;
	float sx_hat = sigma_x * inv_sig;
	float sy_hat = sigma_y * inv_sig;

	// Core-coupled bristle stiffness (unity at t_core = 85 C).
	float cp_eff = t->brush_cp * b3ClampFloat( 1.0f + 0.0010f * ( 85.0f - t_core ), 0.90f, 1.08f );

	// Asymmetric dual-node thermal grip factor, then surface & load sensitivity.
	float mu_t, mu_load;
	if ( p2 != NULL )
	{
		// Tyre of track version 3 (tyre2.c): the bristles stiffen with the
		// friction level, so the peak keeps its slip; the three zones of the
		// tread give the thermal factor; the load law has the slope of the
		// fitted Formula One tyre and reaches further down.
		cp_eff *= p2->cp;
		mu_t = p2->thermal;
		mu_load = b3ClampFloat( 1.0f - TYRE2_K_LOAD * ( ( fz - t->brush_fz0 ) / t->brush_fz0 ), TYRE2_LOAD_LO,
								t->load_clamp_hi );
	}
	else
	{
		mu_t = vehicle_tire_grip_eff( t_surf, t_core );
		mu_load = 1.0f - t->k_load * ( ( fz - t->brush_fz0 ) / t->brush_fz0 );
		mu_load = b3ClampFloat( mu_load, t->load_clamp_lo, t->load_clamp_hi );
	}

	// Directional camber contact-patch grip falloff: optimal road-relative lean
	// +0.022 rad toward the turn center (+gamma leans top LEFT, matching +sy).
	// Strictly 1.0f when gamma == 0.0f for reference-patch parity.
	float cam_dir = 1.0f;
	if ( gamma != 0.0f )
	{
		float cam_x = b3MaxFloat( 0.75f, 1.0f - 1.8f * gamma * gamma );
		float sy_sign = b3ClampFloat( sigma_y / 0.01f, -1.0f, 1.0f );
		float g_opt = 0.022f * sy_sign;
		float cam_y = b3ClampFloat( 1.0f - 2.2f * ( gamma * gamma - 2.0f * gamma * g_opt ), 0.78f, 1.01f );
		cam_dir = sx_hat * sx_hat * cam_x + sy_hat * sy_hat * cam_y;
	}

	// Radial racing slick friction ellipse: modest +5.5% longitudinal belt
	// advantage over lateral cornering within a unified friction budget.
	float sx_hat2 = sx_hat * sx_hat;
	float mu_ellip = 1.0f + 0.055f * sx_hat2 * sx_hat2;
	float mu_s = t->brush_mu_s * mu_t * mu_load * mu_scale * cam_dir * mu_ellip;
	const float capacity = mu_s * fz;

	// Sliding-velocity Stribeck weakening on the kinetic floor (strictly < 1.0):
	// Below 2.0 m/s micro-creep sliding, viscoelastic adhesion dominates with
	// minimal flash-heating; above 2.0 m/s, sliding friction decays smoothly
	// toward c_floor_base (0.79 dry / 0.63 wet) for locked braking & deep scrub,
	// and c_floor_drive (0.955 dry / 0.910 wet, strictly < 1.0) for rotating spin.
	float drive_spin = sSmoothstep( 0.05f, 0.35f, sigma_x );
	float c_floor_base = b3MaxFloat( 0.55f, t->brush_stribeck_vel - t->brush_slide_wet * w_wet );
	float c_floor_drive = 0.955f - 0.045f * w_wet;
	float c_floor = c_floor_base + drive_spin * ( c_floor_drive - c_floor_base );
	float v_ex = b3MaxFloat( 0.0f, v_slip - 2.0f );
	float v_norm = v_ex;
	float v_norm2 = v_norm * v_norm;
	float mu_k_vel = t->brush_mu_k_ratio * ( 1.0f + c_floor * v_norm2 ) / ( 1.0f + v_norm2 );

	const float b = ( 2 * cp_eff * t->brush_a0 * t->brush_a0 / ( 3 * t->brush_fz0 ) ) * sig / mu_s;
	const float slide = b3MinFloat( 1, b );
	const float h = 1 - slide;
	float force = 0.5f * b * h * h;
	float moment = force * ( ( 4.0f / 3.0f ) * h - 1.0f );

	static const float nodes[4] = { .0694318442f, .3300094782f, .6699905218f, .9305681558f };
	static const float weights[4] = { .1739274226f, .3260725774f, .3260725774f, .1739274226f };
	for ( int j = 0; j < 4; j++ )
	{
		float y = slide * nodes[j];
		float falloff = y / ( y + t->brush_stribeck * ( b - y ) );
		float traction = mu_k_vel + ( 1.0f - mu_k_vel ) * falloff;
		float df = weights[j] * slide * y * ( 1 - y ) * traction;
		force += df;
		moment += df * ( 1 - 2 * y );
	}

	*out_fx = ( 6 * capacity * force ) * sx_hat;
	*out_fy = ( 6 * capacity * force ) * sy_hat;
	*out_trail = a * moment / force;
	// Normalized peak from the continuous reference curve at mu_k = 0.70, stribeck = 2.25.
	return b3MinFloat( 1.0f, 6.0f * force / 0.8424f );
}

void vehicle_brush_patch_ex( float sigma_x, float sigma_y, float fz, float t_surf, float t_core, float mu_scale,
							 float v_slip, float gamma, float* out_fx, float* out_fy, float* out_trail )
{
	sBrushPatchEx( sigma_x, sigma_y, fz, t_surf, t_core, mu_scale, v_slip, gamma, 0.0f, 1.0f, NULL, out_fx, out_fy,
				   out_trail );
}

void vehicle_brush_patch_mu( float sigma_x, float sigma_y, float fz, float t_surf, float mu_scale, float* out_fx,
							 float* out_fy, float* out_trail )
{
	sBrushPatchEx( sigma_x, sigma_y, fz, t_surf, t_surf, mu_scale, 0.0f, 0.0f, 0.0f, 1.0f, NULL, out_fx, out_fy, out_trail );
}

// Asphalt-only wrapper (the historical signature, kept for the test sweeps).
void vehicle_brush_patch( float sigma_x, float sigma_y, float fz, float t_surf, float* out_fx, float* out_fy,
						  float* out_trail )
{
	vehicle_brush_patch_mu( sigma_x, sigma_y, fz, t_surf, 1.0f, out_fx, out_fy, out_trail );
}

static void sTireThermalFull( WheelRuntime* w, float p_fric, float p_hyst, float speed, int in_contact, float wetness,
							  float water_depth, float dt )
{
	const VehicleTuning* t = &kTuning;
	// Exchange watts, so the heat lost by one mass enters the other even
	// when the two heat capacities differ.
	float tread_to_core = t->thermal_g_tire * ( w->t_surf - w->t_core );
	float d_surf = ( t->thermal_slip_share * p_fric + 0.35f * p_hyst - tread_to_core ) / t->thermal_c_surf -
				   t->thermal_h_conv * ( 1.0f + 0.030f * speed ) * ( w->t_surf - t->thermal_t_amb );
	if ( in_contact )
	{
		float hot = b3MaxFloat( 0.0f, w->t_surf - t->thermal_t_shed );
		d_surf -= t->thermal_h_track * ( w->t_surf - t->thermal_t_track ) + t->thermal_h_shed * hot * hot;
		if ( wetness > 0.0f || water_depth > 0.0f )
		{
			float sp_c = b3MinFloat( speed, 55.0f );
			float water = wetness * ( 0.025f + 0.002f * sp_c ) + 0.045f * water_depth * ( 0.5f + 0.03f * sp_c );
			d_surf += water * ( t->thermal_t_amb - w->t_surf );
		}
	}
	float d_core = ( 0.65f * p_hyst + tread_to_core ) / t->thermal_c_core -
				   t->thermal_h_core_amb * ( 1.0f + 0.015f * speed ) * ( w->t_core - t->thermal_t_amb );
	w->t_surf += d_surf * dt;
	w->t_core += d_core * dt;
}

void vehicle_tire_thermal( WheelRuntime* w, float power, float speed, int in_contact, float dt )
{
	sTireThermalFull( w, power, 0.0f, speed, in_contact, 0.0f, 0.0f, dt );
}

void vehicle_brake_thermal( WheelRuntime* w, float brake_trq, float omega, float speed, float dt )
{
	const VehicleTuning* t = &kTuning;
	float tb = w->t_brake >= 1.0f ? w->t_brake : t->thermal_t_amb;
	float p_brk = brake_trq * b3AbsFloat( omega );
	float tk = tb + 273.15f;
	float tk2 = tk * tk;
	float tk4 = tk2 * tk2;
	const float tamb_k4 = 7.901988e9f; // (25.0 + 273.15)^4
	float cool_conv = 0.0080f * ( 1.0f + 0.08f * speed ) * ( tb - t->thermal_t_amb );
	float cool_rad = 3.5e-12f * b3MaxFloat( 0.0f, tk4 - tamb_k4 );
	// Lumped one-way soak through wheel and hub. Charge the same energy
	// to the rotor even with the pedal up, stationary or off the ground.
	float brake_to_core = t->thermal_g_brake * b3MaxFloat( 0.0f, tb - w->t_core );
	w->t_core += ( brake_to_core / t->thermal_c_core ) * dt;
	float d_tb = ( p_brk - brake_to_core ) / t->thermal_c_brake - cool_conv - cool_rad;
	w->t_brake = b3ClampFloat( tb + d_tb * dt, t->thermal_t_amb, 1100.0f );
}

// ---------------------------------------------------------------------------
// Quarter-car unsprung corner (docs/SUSPENSION.md §1)
// ---------------------------------------------------------------------------

static float sDigressiveDamper( float c_dot, float bump_rate, float reb_rate )
{
	const float v_knee = 0.055f;
	const float hs_slope_bump = 0.32f;
	const float hs_slope_reb = 0.55f;
	float rate = c_dot >= 0.0f ? bump_rate : reb_rate;
	float hs_slope = c_dot >= 0.0f ? hs_slope_bump : hs_slope_reb;
	float v = b3AbsFloat( c_dot );
	float v_eff = ( v <= v_knee ) ? v : ( v_knee + hs_slope * ( v - v_knee ) );
	return ( c_dot >= 0.0f ? rate : -rate ) * v_eff;
}

static float sBumpStopForce( float c, float max_travel )
{
	const float bs_zone = 0.030f;
	float bs_start = max_travel - bs_zone;
	if ( c <= bs_start )
	{
		return 0.0f;
	}
	float pen = b3MinFloat( c - bs_start, bs_zone );
	return 150000.0f * pen * ( 1.0f + pen / 0.015f );
}

// Unified 1600 Hz quarter-car suspension step supporting axle-matched rates,
// digressive dampers, bump stops, heave third-spring, roll-center/anti-dive
// geometric forces, hot-pressure tire vertical stiffness, grass compliance,
// and wheel damage/puncture.
static void sSuspensionStepEx( WheelRuntime* w, int front, float hit_dist, float hit_dist_dot, float g_along,
							   float f_ext, float dt, float spring_scale, float tire_k_scale, float radius_drop,
							   float tk_fixed, float growth, float* out_tire_force, float* out_susp_force )
{
	const VehicleTuning* t = &kTuning;

	float spring_k = ( front ? t->spring_k_front : t->spring_k_rear ) * spring_scale;
	float damp_b = front ? t->damper_bump_front : t->damper_bump_rear;
	float damp_r = front ? t->damper_rebound_front : t->damper_rebound_rear;

	float c = t->rest_length - w->travel;
	float c_dot = -w->travel_vel;
	float f_damp = sDigressiveDamper( c_dot, damp_b, damp_r );
	float f_bs = sBumpStopForce( c, t->max_travel );
	float f_cap = 3.5f * t->max_load;
	float f_susp = spring_k * c + f_damp + f_bs + f_ext;
	f_susp = b3ClampFloat( f_susp, -t->max_load, f_cap );

	float eff_radius = t->wheel_radius - radius_drop;
	if ( tk_fixed > 0.0f )
	{
		eff_radius += growth; // track version 3: the tyre grows with speed
	}
	float pen = w->travel + eff_radius - hit_dist;
	float f_tire = 0.0f;
	if ( pen > 0.0f )
	{
		// Core-coupled hot inflation pressure stiffness (default to nominal 65 C
		// when unit tests zero-initialize WheelRuntime).
		float t_core_nom = ( w->t_core >= 1.0f ) ? w->t_core : 65.0f;
		float tk_core = b3ClampFloat( 1.0f + 0.0012f * ( t_core_nom - 65.0f ), 0.94f, 1.08f );
		if ( tk_fixed > 0.0f )
		{
			tk_core = tk_fixed; // the pressure of tyre2.c is in tire_k_scale: not counted twice
		}
		float eff_tire_k = t->tire_k * tk_core * tire_k_scale * ( 1.0f - 0.45f * ( radius_drop / 0.06f ) );
		f_tire = eff_tire_k * pen + t->tire_c * ( w->travel_vel - hit_dist_dot );
		f_tire = b3ClampFloat( f_tire, 0.0f, f_cap );
	}

	float accel = ( f_susp - f_tire ) / t->unsprung_mass + g_along;
	w->travel_vel += accel * dt;
	w->travel += w->travel_vel * dt;

	float travel_min = t->rest_length - t->max_travel;
	if ( w->travel > t->rest_length )
	{
		w->travel = t->rest_length;
		if ( w->travel_vel > 0.0f )
		{
			w->travel_vel = 0.0f;
		}
	}
	else if ( w->travel < travel_min )
	{
		w->travel = travel_min;
		if ( w->travel_vel < 0.0f )
		{
			w->travel_vel = 0.0f;
		}
	}

	*out_tire_force = f_tire;
	*out_susp_force = f_susp;
}

void vehicle_suspension_step( WheelRuntime* w, float hit_dist, float hit_dist_dot, float g_along, float f_arb,
							  float dt, float* out_tire_force, float* out_susp_force )
{
	sSuspensionStepEx( w, 1, hit_dist, hit_dist_dot, g_along, f_arb, dt, 1.0f, 1.0f, 0.0f, 0.0f, 0.0f, out_tire_force,
					   out_susp_force );
}

// ---------------------------------------------------------------------------
// Kinematic camber/toe + camber thrust (docs/SUSPENSION.md §2, §3)
// ---------------------------------------------------------------------------

void vehicle_wheel_kinematics( int wheel, float compression, float* out_camber, float* out_steer_add )
{
	const VehicleTuning* t = &kTuning;
	int front = wheel < 2;
	float bump = compression - ( front ? t->settle_comp_front : t->settle_comp_rear );

	float camber = ( front ? t->camber_static_front : t->camber_static_rear ) + t->camber_bump_gain * bump;
	float toe_in = front ? t->toe_in_front : ( t->toe_in_rear + t->toe_bump_gain_rear * bump );

	// Toe-in points the leading edge inward, opposite the hub's X sign.
	*out_camber = camber;
	*out_steer_add = -sWheelSide( wheel ) * toe_in;
}

float vehicle_camber_thrust_sigma( float gamma )
{
	b3CosSin cs = b3ComputeCosSin( gamma );
	return kTuning.camber_thrust * cs.sine;
}

float vehicle_steer_camber( int wheel, float delta )
{
	if ( wheel < 0 || wheel >= 2 || delta == 0.0f )
	{
		return 0.0f;
	}
	b3CosSin cs = sSteerTrig( delta );
	const float sin_caster = 0.12186934f; // sin(7.0 deg)
	const float sin_kpi = 0.15643447f;	  // sin(9.0 deg)
	// Turning LEFT (delta > 0): outside RIGHT wheel (s = -1) gains negative camber
	// (-1.08 deg at 10 deg steer); inside LEFT wheel (s = +1) gains positive camber.
	return sWheelSide( wheel ) * sin_caster * cs.sine + sin_kpi * ( 1.0f - cs.cosine );
}

void vehicle_aero_coeffs( float dh_f, float dh_r, float sin2_beta, float sin2_roll, float cl_f_base, float cl_r_base,
						  float* out_cl_f, float* out_cl_r, float* out_drag_c )
{
	const VehicleTuning* t = &kTuning;
	float rake = dh_r - dh_f;
	float gf_f = b3ClampFloat( 1.0f - 6.5f * dh_f, 0.72f, 1.24f );
	float stall_f = 1.0f - 0.36f * sSmoothstep( -0.045f, -0.072f, dh_f );
	float gf_r = b3ClampFloat( 1.0f - 4.0f * dh_r + 3.0f * b3ClampFloat( rake, -0.035f, 0.030f ), 0.76f, 1.20f );
	float stall_r = 1.0f - 0.24f * sSmoothstep( -0.050f, -0.075f, dh_r );
	float yaw_df = b3MaxFloat( 0.55f, 1.0f - 0.85f * sin2_beta );
	float roll_df = b3MaxFloat( 0.85f, 1.0f - 3.5f * sin2_roll );

	float cl_f = cl_f_base * gf_f * stall_f * yaw_df * roll_df;
	float cl_r = cl_r_base * gf_r * stall_r * yaw_df * roll_df;
	float drag_c = ( t->drag_coef + 0.040f * ( cl_f + cl_r ) ) * ( 1.0f + 1.10f * sin2_beta );

	*out_cl_f = cl_f;
	*out_cl_r = cl_r;
	*out_drag_c = drag_c;
}

static float sEngineTorque( float rpm )
{
	const VehicleTuning* t = &kTuning;
	if ( rpm <= t->engine_rpm_pts[0] )
	{
		return t->engine_trq_pts[0];
	}
	for ( int i = 1; i < 7; ++i )
	{
		if ( rpm <= t->engine_rpm_pts[i] )
		{
			float f = ( rpm - t->engine_rpm_pts[i - 1] ) / ( t->engine_rpm_pts[i] - t->engine_rpm_pts[i - 1] );
			return t->engine_trq_pts[i - 1] + f * ( t->engine_trq_pts[i] - t->engine_trq_pts[i - 1] );
		}
	}
	return 0.0f; // past soft-cut ceiling
}

// What the crank gives in this gear, before throttle and damage.
static float sGearTorque( const Vehicle* v, float rpm )
{
	float rain = v->wetness * kTuning.gear_torque_wet *
				 b3ClampFloat( ( 7.0f - (float)v->gear ) / 5.0f, 0.0f, 1.0f );
	return b3MinFloat( sEngineTorque( rpm ), kTuning.gear_torque[v->gear] ) * ( 1.0f - rain );
}

// Fixed sub-step count for the per-wheel pipeline (docs/ROAD-SURFACE.md §3):
// slip -> brush patch -> thermal -> wheel spin at 1600 Hz inside each 400 Hz
// tick. Compile-time constant — determinism requires a fixed loop bound.
#define SIM_TIRE_SUBSTEPS 4

// rad/s <-> rpm
#define W_TO_RPM 9.5492966f

// Shift timing (400 Hz ticks, docs/DRIVETRAIN.md §1): upshift ignition cut,
// downshift engagement delay, downshift driveline-shock duration.
#define SIM_SHIFT_UP_TICKS 28	// 70 ms
#define SIM_SHIFT_SEAMLESS_TICKS 12 // 30 ms with SIM_FEATURE_DRIVELINE [C]: real gearboxes of the class change without a pause
#define SIM_SHIFT_DOWN_TICKS 48 // 120 ms
#define SIM_SHIFT_SHOCK_TICKS 8 // 20 ms
// Reverse engages from 1st only below this forward speed (m/s).
#define SIM_REVERSE_MAX_SPEED 1.0f

float vehicle_gear_ratio( int gear )
{
	if ( gear < 0 || gear > 8 )
	{
		return 0.0f;
	}
	return kTuning.gear_ratios[gear];
}

// Use exactly the same friction capacity in torque transfer and in the
// implicit wheel-speed solve. Only negative axle torque uses coast lock.
static float sLsdCapacity( const Vehicle* v, float t_axle )
{
	const VehicleTuning* t = &kTuning;
	float coast = t->lsd_coast_lock;
#ifdef SIM_PRACTICE_BALANCE
	if ( v && v->practice_coast != 0 )
	{
		coast = v->practice_coast < 0 ? 0.12f : 0.32f;
	}
#else
	(void)v;
#endif
	float preload = t->lsd_preload;
	float power = t->lsd_power_lock;
	if ( v && ( v->features & SIM_FEATURE_CONTROLS ) != 0u )
	{
		car2_diff( v, &preload, &power, &coast );
	}
	float lock_frac = t_axle >= 0.0f ? power : coast;
	return preload + lock_frac * b3AbsFloat( t_axle );
}

static void sLsdSplit( const Vehicle* v, float t_axle, float omega_l, float omega_r,
					   float* out_t_left, float* out_t_right )
{
	const VehicleTuning* t = &kTuning;
	float dw = omega_l - omega_r;
	if ( dw == 0.0f )
	{
		*out_t_left = 0.5f * t_axle;
		*out_t_right = 0.5f * t_axle;
		return;
	}
	float cap = sLsdCapacity( v, t_axle );
	float transfer = cap * dw / sqrtf( dw * dw + t->lsd_viscous_omega * t->lsd_viscous_omega );
	*out_t_left = 0.5f * t_axle - transfer;
	*out_t_right = 0.5f * t_axle + transfer;
}

// Preserve the stock single-function C test interface.
void vehicle_lsd_split( float t_axle, float omega_l, float omega_r, float* out_t_left, float* out_t_right )
{
	sLsdSplit( NULL, t_axle, omega_l, omega_r, out_t_left, out_t_right );
}

// Engine braking (docs/DRIVETRAIN.md §2): closed throttle => negative crank
// torque, linear from eb_torque_idle at idle to eb_torque_red at the limiter
// (clamped there for the over-rev bounce), fading to zero by 10% throttle.
float vehicle_engine_brake_torque( float engine_omega, float throttle )
{
	const VehicleTuning* t = &kTuning;
	float fade = 1.0f - throttle / t->eb_fade_throttle;
	if ( fade <= 0.0f )
	{
		return 0.0f;
	}
	if ( fade > 1.0f )
	{
		fade = 1.0f;
	}
	float u = ( engine_omega - t->idle_omega ) / ( t->limiter_omega - t->idle_omega );
	u = b3ClampFloat( u, 0.0f, 1.0f );
	return ( t->eb_torque_idle + u * ( t->eb_torque_red - t->eb_torque_idle ) ) * fade;
}

// Slip relaxation (docs/TIRE-MODEL.md §6). Lateral lag follows the
// contact travel distance. Longitudinal lag includes wheel feedback.
// Semi-implicit wheel spin stabilization in sWheelSpinIntegrate removes any
// need for steady-state v/vx attenuation at low speed.
// One 1600 Hz sub-step; plain float math, deterministic.
void vehicle_slip_relax( WheelRuntime* w, float target_x, float target_y, float speed, float fz, float dt )
{
	const VehicleTuning* t = &kTuning;
	float v = speed > 0.001f ? speed : 0.001f;
	// Relaxation length = cornering stiffness / lateral carcass stiffness.
	// Take carcass stiffness proportional to patch length, with a small
	// bounded increase of relaxation length with road speed.
	const float load_ratio = b3MaxFloat( 0, fz / t->brush_fz0 );
	float speed_factor = b3ClampFloat( 1.0f + 0.003f * ( v - 15.0f ), 0.95f, 1.15f );
	float length = t->relax_len * sqrtf( load_ratio ) * sLateralGain( load_ratio ) * speed_factor;
	float tau = length / v;
	if ( tau > t->relax_tau_max )
	{
		tau = t->relax_tau_max;
	}
	// Midpoint integration tracks the exponential step at 1600 Hz.
	float alpha = b3MinFloat( 1, dt / ( tau + 0.5f * dt ) );
	// Contact renewal is shorter longitudinally. Account for the wheel
	// and tire as a coupled oscillator, especially during lock release.
	const float cx = 2.0f * t->brush_cp * t->brush_x_gain * t->brush_a0 * t->brush_a0 * load_ratio;
	const float rate = cx * t->wheel_radius * t->wheel_radius / t->wheel_inertia;
	float tau_x = 0.16f * v / ( v * v + 0.16f * rate );
	float alpha_x = dt / ( tau_x + dt ); // backward Euler
	w->sigma_x_rel += alpha_x * ( target_x - w->sigma_x_rel );
	w->sigma_y_rel += alpha * ( target_y - w->sigma_y_rel );
}

// ---------------------------------------------------------------------------
// Gearbox state machine (docs/DRIVETRAIN.md §1) — one call per 400 Hz tick.
// Edge-detects shift bits (rising edge = one request; both bits rising in the
// same tick: up wins), runs the shift timers, and performs the engagement:
// upshift engages after the 28-tick ignition cut (engine re-couples to the
// wheel-matched speed on the next sub-step); downshift engages after the
// 48-tick delay with the engine snapped to the wheel-matched speed (auto-blip
// illusion) plus a brief driveline shock torque sized by the snap delta.
// ---------------------------------------------------------------------------
// Mean intact rear wheel angular velocity (exact legacy expression when both
// rear wheels are intact, surviving wheel omega when one is sheared, 0 when both off).
static float sRearMeanOmega( const Vehicle* v )
{
	uint32_t rear_off = v->part_flags & ( SIM_PART_WHEEL_RR | SIM_PART_WHEEL_RL );
	if ( rear_off == 0u )
	{
		return 0.5f * ( v->wheels[2].omega + v->wheels[3].omega );
	}
	if ( rear_off == SIM_PART_WHEEL_RR )
	{
		return v->wheels[3].omega;
	}
	if ( rear_off == SIM_PART_WHEEL_RL )
	{
		return v->wheels[2].omega;
	}
	return 0.0f;
}

static float sRatio( const Vehicle* v, int gear )
{
	return kTuning.gear_ratios[gear] * ( 1.0f + 0.02f * (float)v->gearing );
}

static void sShiftMachine( Vehicle* v, uint32_t flags, float v_fwd )
{
	const VehicleTuning* t = &kTuning;
	uint32_t rising = flags & ~v->prev_flags;
	v->prev_flags = flags;

	// Downshift-shock decay runs independently of the shift timer.
	if ( v->shock_ticks > 0 )
	{
		v->shock_ticks--;
	}

	if ( v->shift_ticks > 0 )
	{
		// Shift in progress: requests are dropped (spec §1).
		v->shift_ticks--;
		if ( v->shift_ticks == 0 )
		{
			v->gear = v->shift_target;
			if ( v->shift_is_down )
			{
				float w_mean = sRearMeanOmega( v );
				float w_matched = w_mean * sRatio( v, v->gear );
				w_matched = b3ClampFloat( w_matched, t->idle_omega, t->overrev_omega );
				float delta = w_matched - v->engine_omega;
				if ( delta > 0.0f )
				{
					float shock = t->shock_k * delta;
					v->shock_torque = shock > t->shock_max ? t->shock_max : shock;
					v->shock_ticks = SIM_SHIFT_SHOCK_TICKS;
				}
				v->engine_omega = w_matched; // auto-blip illusion
			}
		}
		return;
	}

	if ( rising & SIM_FLAG_SHIFT_UP )
	{
		if ( v->gear == 0 )
		{
			// R -> 1: forward-safe at any speed (spec §1 reverse rule).
			v->shift_target = 1;
			v->shift_ticks = SIM_SHIFT_UP_TICKS;
			v->shift_is_down = 0;
		}
		else if ( v->gear < 8 )
		{
			v->shift_target = v->gear + 1;
			v->shift_ticks = ( v->features & SIM_FEATURE_DRIVELINE ) != 0u ? SIM_SHIFT_SEAMLESS_TICKS : SIM_SHIFT_UP_TICKS;
			v->shift_is_down = 0;
		}
	}
	else if ( rising & SIM_FLAG_SHIFT_DOWN )
	{
		if ( v->gear == 1 )
		{
			// 1 -> R engages only when |v| < 1 m/s (spec §1 reverse rule).
			if ( b3AbsFloat( v_fwd ) < SIM_REVERSE_MAX_SPEED )
			{
				v->shift_target = 0;
				v->shift_ticks = SIM_SHIFT_DOWN_TICKS;
				v->shift_is_down = 1;
			}
		}
		else if ( v->gear >= 2 )
		{
			// Downshift protection: refuse any downshift that would put the
			// engine above 7800 rpm at the current wheel speed.
			float w_mean = sRearMeanOmega( v );
			float w_pred = w_mean * sRatio( v, v->gear - 1 );
			if ( w_pred <= t->overrev_omega )
			{
				v->shift_target = v->gear - 1;
				v->shift_ticks = SIM_SHIFT_DOWN_TICKS;
				v->shift_is_down = 1;
			}
		}
	}
}

// Duplicate sSmoothstep removed (moved above sBrushPatchEx)
// One sub-step of single-wheel spin integration: semi-implicit stabilization
// using the linearized brush slope d_tire = r_eff * dFx/domega in the inertia
// denominator, plus brake clamp that cannot reverse the wheel within the step.
static void sWheelSpinIntegrate( WheelRuntime* w, float inertia, float drive, float reaction_torque,
								 float brake_trq, int hard_lock, float d_tire, float dt )
{
	if ( hard_lock )
	{
		w->omega = 0.0f;
		return;
	}
	float i_eff = inertia + dt * d_tire;
	float omega_new = w->omega + ( ( drive + reaction_torque ) / i_eff ) * dt;
	float brake_dw = ( brake_trq / i_eff ) * dt;
	if ( omega_new > 0.0f )
	{
		omega_new = omega_new > brake_dw ? omega_new - brake_dw : 0.0f;
	}
	else if ( omega_new < 0.0f )
	{
		omega_new = omega_new < -brake_dw ? omega_new + brake_dw : 0.0f;
	}
	w->omega = omega_new;
	w->spin_angle += w->omega * dt;
}

// Solve the coupled 2x2 rear differential + crank inertia + Salisbury LSD matrix:
//   [ I_w + c + d_L + k_lsd,    c - k_lsd           ] [ dw_L ] = dt * [ tau_L ]
//   [    c - k_lsd         , I_w + c + d_R + k_lsd  ] [ dw_R ]        [ tau_R ]
// where c = 0.25 * beta * I_e * r^2, d_{L,R} = dt * d_tire_{L,R}, and
// k_lsd = dt * d(transfer)/d(dw) semi-implicitizes the Salisbury clutch pack
// so high preload/ramp lock never oscillates at 1600 Hz.
static void sRearSpinCoupleSolve( float w_l, float w_r, float i_w, float c_coup, float k_lsd_dt, float d_l_dt,
								  float d_r_dt, float tau_l, float tau_r, float brake_l, float brake_r, float dt,
								  float* out_wl, float* out_wr )
{
	float a_l = i_w + c_coup + d_l_dt + k_lsd_dt;
	float a_r = i_w + c_coup + d_r_dt + k_lsd_dt;
	float b_c = c_coup - k_lsd_dt;
	float det = a_l * a_r - b_c * b_c;

	float dw_lu = dt * ( a_r * tau_l - b_c * tau_r ) / det;
	float dw_ru = dt * ( a_l * tau_r - b_c * tau_l ) / det;
	float wl_u = w_l + dw_lu;
	float wr_u = w_r + dw_ru;

	float tau_lb = tau_l + ( wl_u > 0.0f ? -brake_l : ( wl_u < 0.0f ? brake_l : 0.0f ) );
	float tau_rb = tau_r + ( wr_u > 0.0f ? -brake_r : ( wr_u < 0.0f ? brake_r : 0.0f ) );

	float wl_1 = w_l + dt * ( a_r * tau_lb - b_c * tau_rb ) / det;
	float wr_1 = w_r + dt * ( a_l * tau_rb - b_c * tau_lb ) / det;

	int clamp_l = ( brake_l > 0.0f ) && ( ( wl_u >= 0.0f && wl_1 <= 0.0f ) || ( wl_u <= 0.0f && wl_1 >= 0.0f ) );
	int clamp_r = ( brake_r > 0.0f ) && ( ( wr_u >= 0.0f && wr_1 <= 0.0f ) || ( wr_u <= 0.0f && wr_1 >= 0.0f ) );

	if ( clamp_l && clamp_r )
	{
		*out_wl = 0.0f;
		*out_wr = 0.0f;
	}
	else if ( clamp_l )
	{
		*out_wl = 0.0f;
		float wr_c = w_r + ( dt * tau_rb + b_c * w_l ) / a_r;
		if ( brake_r > 0.0f && ( ( wr_u >= 0.0f && wr_c <= 0.0f ) || ( wr_u <= 0.0f && wr_c >= 0.0f ) ) )
		{
			wr_c = 0.0f;
		}
		*out_wr = wr_c;
	}
	else if ( clamp_r )
	{
		*out_wr = 0.0f;
		float wl_c = w_l + ( dt * tau_lb + b_c * w_r ) / a_l;
		if ( brake_l > 0.0f && ( ( wl_u >= 0.0f && wl_c <= 0.0f ) || ( wl_u <= 0.0f && wl_c >= 0.0f ) ) )
		{
			wl_c = 0.0f;
		}
		*out_wl = wl_c;
	}
	else
	{
		*out_wl = wl_1;
		*out_wr = wr_1;
	}
}

static float sLsdSecantStiffness( const Vehicle* v, float t_axle, float omega_l, float omega_r )
{
	const VehicleTuning* t = &kTuning;
	float cap = sLsdCapacity( v, t_axle );
	float dw = omega_l - omega_r;
	return cap / sqrtf( dw * dw + t->lsd_viscous_omega * t->lsd_viscous_omega );
}

static void sSplitRearAxleTorque( const Vehicle* v, float t_axle, float w_mean, float* out_t_rl, float* out_t_rr )
{
	const VehicleTuning* t = &kTuning;
	int rr_off = ( v->part_flags & SIM_PART_WHEEL_RR ) != 0u;
	int rl_off = ( v->part_flags & SIM_PART_WHEEL_RL ) != 0u;
	if ( !rr_off && !rl_off )
	{
		sLsdSplit( v, t_axle, v->wheels[3].omega, v->wheels[2].omega, out_t_rl, out_t_rr );
		if ( v->shock_ticks > 0 )
		{
			float sgn = w_mean >= 0.0f ? 1.0f : -1.0f;
			*out_t_rl -= 0.5f * v->shock_torque * sgn;
			*out_t_rr -= 0.5f * v->shock_torque * sgn;
		}
	}
	else if ( rr_off ^ rl_off )
	{
		float t_limp = t->lsd_power_lock * t_axle;
		if ( v->shock_ticks > 0 )
		{
			float sgn = w_mean >= 0.0f ? 1.0f : -1.0f;
			t_limp -= t->lsd_power_lock * v->shock_torque * sgn;
		}
		*out_t_rl = rl_off ? 0.0f : t_limp;
		*out_t_rr = rr_off ? 0.0f : t_limp;
	}
	else
	{
		*out_t_rl = 0.0f;
		*out_t_rr = 0.0f;
	}
}

// ---------------------------------------------------------------------------
// Regenerative braking replaces part of the hydraulic demand at both hubs.
// The crank sees the average rear wheel speed through the selected ratio.
// A slipping clutch cannot supply extra power from the faster side. Count
// mechanical joules here, as in sim_harvested(), before the storage loss.
float vehicle_recover_rear_brake( Vehicle* v, int handbrake, const float demand[2], float dt )
{
	const VehicleTuning* t = &kTuning;
	// The raw pedal releases before hydraulic pressure has decayed. A
	// deployment request takes precedence and the discs absorb that tail.
	if ( v->boost > 0.0f || handbrake || v->gear <= 0 || v->shift_ticks > 0 ||
		 ( v->part_flags & ( SIM_PART_WHEEL_RR | SIM_PART_WHEEL_RL ) ) != 0u ||
		 v->wheels[2].omega < 0.0f || v->wheels[3].omega < 0.0f )
	{
		return 0.0f;
	}

	float axle_speed = sRearMeanOmega( v );
	float coupled = axle_speed * sRatio( v, v->gear );
	float power = 2.0f * axle_speed * b3MinFloat( demand[0], demand[1] );
	if ( power <= 1.0f || coupled <= t->idle_omega )
	{
		return 0.0f;
	}

	float clutch = sSmoothstep( t->idle_omega, 1.35f * t->clutch_omega, coupled );
	float shaft_power = clutch * t->ers_torque_max * b3MinFloat( coupled, v->engine_omega );
	power = b3MinFloat( power, b3MinFloat( shaft_power, t->ers_power ) );
	float room = b3MinFloat( ( t->ers_capacity - v->energy ) / 0.94f, 8.5e6f - v->recovered );
	float harvested = b3ClampFloat( power * dt, 0.0f, b3MaxFloat( 0.0f, room ) );
	v->energy = b3MinFloat( t->ers_capacity, v->energy + 0.94f * harvested );
	v->recovered += harvested;
	return harvested / ( 2.0f * axle_speed * dt );
}

// The same bookkeeping for the harvests of track version 3 (car2.c).
float vehicle_store( Vehicle* v, float joules )
{
	const VehicleTuning* t = &kTuning;
	float room = b3MinFloat( ( t->ers_capacity - v->energy ) / 0.94f, 8.5e6f - v->recovered );
	float harvested = b3ClampFloat( joules, 0.0f, b3MaxFloat( 0.0f, room ) );
	v->energy = b3MinFloat( t->ers_capacity, v->energy + 0.94f * harvested );
	v->recovered += harvested;
	return harvested;
}

// Drivetrain + coupled 2x2 rear wheel spin sub-step:
//   - Smooth dynamic slipping clutch integrating v->engine_omega continuously
//     (eliminates the discontinuous w_c >= clutch_omega torque & 7x inertia jump)
//   - Suppresses idle creep whenever brake > 0.05 or |v_fwd| > 2.0
//   - Exact 2x2 coupled rear differential crank inertia (I_w + c, c = 0.25*I_e*r^2)
//   - Semi-implicit brush stabilization d_tire = r_eff * dFx/domega
// ---------------------------------------------------------------------------
static void sDrivetrainAndRearSpin( Vehicle* v, int handbrake, float throttle, float brake, float v_fwd,
									const float reaction_rear[2], const float brake_rear[2],
									const float d_tire_rear[2], int static_hold_rl, int static_hold_rr, float dt )
{
	const VehicleTuning* t = &kTuning;
	int rr_off = ( v->part_flags & SIM_PART_WHEEL_RR ) != 0u;
	int rl_off = ( v->part_flags & SIM_PART_WHEEL_RL ) != 0u;
	int both_rear_off = rr_off && rl_off;
	int one_rear_off = rr_off ^ rl_off;
	float w_mean = sRearMeanOmega( v );
	float ratio = sRatio( v, v->gear );

	float eng_scale = 1.0f;
	if ( v->engine_damage > 0.0f )
	{
		eng_scale = 1.0f - 0.52f * v->engine_damage;
		if ( v->engine_damage > 0.55f )
		{
			v->crank_phase += v->engine_omega * dt;
			if ( v->crank_phase >= TWO_PI_F )
			{
				v->crank_phase -= TWO_PI_F;
			}
			b3CosSin mf = b3ComputeCosSin( v->crank_phase * 3.0f + v->engine_omega * 0.17f );
			if ( mf.sine < -0.35f )
			{
				eng_scale *= 1.0f - 0.35f * ( ( v->engine_damage - 0.55f ) / 0.45f );
			}
		}
	}

	float creep_active = 0.0f;
	if ( brake <= 0.05f && b3AbsFloat( v_fwd ) <= 2.0f )
	{
		creep_active = sSmoothstep( 0.05f, 0.0f, brake ) * sSmoothstep( 2.0f, 1.2f, b3AbsFloat( v_fwd ) );
	}

	// Mild progressive butterfly + first-order intake plenum lag (tau = 0.016 s).
	float th_target = 0.74f * throttle + 0.26f * throttle * throttle;
	v->throttle_plenum += ( dt / ( 0.016f + dt ) ) * ( th_target - v->throttle_plenum );
	float th_eff = v->throttle_plenum;

	// Smooth soft-cut rev limiter over 7350..7550 RPM.
	float rpm_now = v->engine_omega * W_TO_RPM;
	float rev_cut = 1.0f - sSmoothstep( 7350.0f, 7550.0f, rpm_now );
	const float soft_ceil_omega = 7550.0f / W_TO_RPM;

	if ( v->shift_ticks > 0 || handbrake || both_rear_off )
	{
		if ( v->shift_ticks > 0 )
		{
			if ( v->shift_is_down && v->shift_target >= 1 && v->shift_ticks <= 24 )
			{
				// Dynamic downshift auto-blip over the final 24 ticks (60 ms):
				// accelerate engine_omega smoothly under engine_inertia toward
				// wheel-matched speed in the target gear.
				float w_target = b3ClampFloat( w_mean * sRatio( v, v->shift_target ), t->idle_omega, t->overrev_omega );
				float dw = w_target - v->engine_omega;
				if ( dw > 0.0f )
				{
					float t_rem = b3MaxFloat( 0.010f, (float)v->shift_ticks * SIM_DT );
					float t_need = t->engine_inertia * ( dw / t_rem );
					float t_max_blip = sEngineTorque( rpm_now ) * eng_scale;
					float t_blip = b3ClampFloat( t_need, 0.0f, t_max_blip );
					float w_e = v->engine_omega + ( t_blip / t->engine_inertia ) * dt;
					v->engine_omega = b3ClampFloat( w_e, t->idle_omega, w_target );
				}
				else
				{
					float w_e =
						v->engine_omega + ( vehicle_engine_brake_torque( v->engine_omega, 0.0f ) / t->engine_inertia ) * dt;
					v->engine_omega = w_e > t->idle_omega ? w_e : t->idle_omega;
				}
			}
			else
			{
				float w_e =
					v->engine_omega + ( vehicle_engine_brake_torque( v->engine_omega, 0.0f ) / t->engine_inertia ) * dt;
				if ( !v->shift_is_down && v->shift_target >= 2 )
				{
					// The next gear is already dragging the engine down: it arrives a
					// little fast, which the driver feels as a push. With the whole
					// difference left it would kick the rear tyres loose in a corner.
					float w_next = w_mean * sRatio( v, v->shift_target ) + t->shift_push;
					float t_rem = b3MaxFloat( dt, (float)v->shift_ticks * SIM_DT );
					w_e = b3MinFloat( w_e, v->engine_omega - b3MaxFloat( 0.0f, v->engine_omega - w_next ) * dt / t_rem );
				}
				v->engine_omega = w_e > t->idle_omega ? w_e : t->idle_omega;
			}
		}
		else
		{
			float t_comb = rev_cut * th_eff * sEngineTorque( rpm_now ) * eng_scale;
			float t_eb = vehicle_engine_brake_torque( v->engine_omega, th_eff );
			float w_e = v->engine_omega + ( ( t_comb + t_eb ) / t->engine_inertia ) * dt;
			v->engine_omega = b3ClampFloat( w_e, t->idle_omega, soft_ceil_omega );
		}

		// Mechanical Salisbury clutch-pack preload stays active across the rear
		// axle during shift cuts whenever both rear wheels are rolling freely.
		if ( !handbrake && !rr_off && !rl_off && !static_hold_rl && !static_hold_rr )
		{
			float wl_0 = v->wheels[3].omega;
			float wr_0 = v->wheels[2].omega;
			float t_rl_cut, t_rr_cut;
			sLsdSplit( v, 0.0f, wl_0, wr_0, &t_rl_cut, &t_rr_cut );
			float k_lsd_dt = dt * sLsdSecantStiffness( v, 0.0f, wl_0, wr_0 );
			float wl_new = wl_0, wr_new = wr_0;
			sRearSpinCoupleSolve( wl_0, wr_0, t->wheel_inertia, 0.0f, k_lsd_dt, dt * d_tire_rear[1],
								  dt * d_tire_rear[0], t_rl_cut + reaction_rear[1], t_rr_cut + reaction_rear[0],
								  brake_rear[1], brake_rear[0], dt, &wl_new, &wr_new );
			v->wheels[3].omega = wl_new;
			v->wheels[2].omega = wr_new;
			v->wheels[3].spin_angle += wl_new * dt;
			v->wheels[2].spin_angle += wr_new * dt;
		}
		else
		{
			if ( rl_off || static_hold_rl || handbrake )
			{
				v->wheels[3].omega = 0.0f;
			}
			else
			{
				sWheelSpinIntegrate( &v->wheels[3], t->wheel_inertia, 0.0f, reaction_rear[1], brake_rear[1], 0,
									 d_tire_rear[1], dt );
			}
			if ( rr_off || static_hold_rr || handbrake )
			{
				v->wheels[2].omega = 0.0f;
			}
			else
			{
				sWheelSpinIntegrate( &v->wheels[2], t->wheel_inertia, 0.0f, reaction_rear[0], brake_rear[0], 0,
									 d_tire_rear[0], dt );
			}
		}
		return;
	}

	float w_c = w_mean * ratio;
	float w_c_pos = w_c > 0.0f ? w_c : 0.0f;
	float beta = sSmoothstep( t->idle_omega, 1.35f * t->clutch_omega, w_c_pos );
	int driveline = ( v->features & SIM_FEATURE_DRIVELINE ) != 0u;
	if ( driveline )
	{
		// On the throttle the clutch goes on slipping until the gearbox has
		// nearly caught the engine. Closing by road speed alone dropped the
		// flywheel's energy into the tyres and left the engine bogged at 2400.
		// Spinning wheels are not the road: the driver closes it by speed.
		float w_road = b3MinFloat( w_c_pos, 1.15f * b3MaxFloat( 0.0f, v_fwd ) * ratio / t->wheel_radius );
		float meet = b3MaxFloat( sSmoothstep( 0.86f, 0.99f, w_road / b3MaxFloat( v->engine_omega, 1.0f ) ),
								 sSmoothstep( 0.92f * t->clutch_hold_omega, 1.04f * t->clutch_hold_omega, w_road ) );
		float pull = sSmoothstep( 0.05f, 0.30f, th_eff );
		beta = b3MinFloat( beta, 1.0f - pull * ( 1.0f - meet ) );
	}

	// Limit the combined axle torque in the lower gears. This open-loop map
	// has no access to tyre slip. Recompute the power and SOC limits at 1600 Hz.
	float omega = b3MaxFloat( v->engine_omega, 1.0f );
	float limit = 4350.0f * ( 1.0f - 0.54f * v->wetness );
	if ( ( v->features & SIM_FEATURE_CAR2 ) != 0u )
	{
		limit = car2_axle_limit( limit, v_fwd );
	}
	float headroom = b3MaxFloat( 0.0f, limit / b3MaxFloat( ratio, 1.0f ) - sGearTorque( v, rpm_now ) );
	float motor = b3MinFloat( headroom, b3MinFloat( t->ers_torque_max, v->boost / omega ) );
	float requested = rev_cut * th_eff * motor * omega;
	float drawn = b3MinFloat( requested * dt, v->energy );
	v->energy -= drawn;
	v->electric_w = drawn / dt;
	float t_boost = 0.94f * v->electric_w / omega; // inverter and motor efficiency
	float t_comb = rev_cut * th_eff * sGearTorque( v, rpm_now ) * eng_scale + t_boost;
	// A lift must not lock the rear axle against the engine: closed throttle
	// opens a little again as soon as a rear tyre starts to drag.
	float drag_slip = -b3MinFloat( v->wheels[2].sigma_x_rel, v->wheels[3].sigma_x_rel );
	float eb_keep = 1.0f - sSmoothstep( t->eb_slip_lo, t->eb_slip_hi, drag_slip );
	float t_eb = vehicle_engine_brake_torque( v->engine_omega, th_eff ) * ( 1.0f - creep_active ) * eb_keep;
	if ( ( v->features & SIM_FEATURE_CAR2 ) != 0u )
	{
		// Track version 3: the motor as a generator on the crank.
		car2_crank( v, beta, th_eff, rev_cut * sGearTorque( v, rpm_now ) * eng_scale, omega, eb_keep, dt, &t_comb, &t_eb );
	}
	float t_eng = t_comb + t_eb;

	float w_hold = t->idle_omega + th_eff * ( t->clutch_hold_omega - t->idle_omega );
	float t_slip_launch = 0.0f;
	if ( th_eff > 0.0f )
	{
		float flare =
			b3ClampFloat( ( v->engine_omega - t->idle_omega ) / b3MaxFloat( w_hold - t->idle_omega, 1.0f ), 0.0f, 1.0f );
		t_slip_launch = flare * th_eff * sGearTorque( v, rpm_now ) * eng_scale;
		if ( driveline )
		{
			// The clutch carries the motor too and bites harder above the launch
			// revs, so that the engine waits for the gearbox instead of running away.
			t_slip_launch += flare * t_boost + 3.0f * th_eff * b3MaxFloat( 0.0f, v->engine_omega - t->clutch_hold_omega );
		}
	}
	float t_slip_creep = creep_active * t->creep_throttle * sGearTorque( v, t->idle_omega * W_TO_RPM ) * eng_scale *
						 ( 1.0f - b3MinFloat( 1.0f, th_eff / 0.10f ) );
	float tau_slip_fwd = t_slip_launch + t_slip_creep;
	float slip_excess = v->engine_omega - w_c;
	float pull_margin = driveline ? 40.0f : 40.0f + 120.0f * th_eff;
	float pull_excess = b3MinFloat( pull_margin, 15.0f * b3MaxFloat( 0.0f, slip_excess ) );
	float locked_near = sSmoothstep( 1.0f, 0.1f, slip_excess );
	float sync_cap = beta * ( t_comb + pull_excess + locked_near * 500.0f );
	float tau_cap_pos = b3MaxFloat( tau_slip_fwd, sync_cap );
	float tau_cap_neg = beta * 550.0f;

	float wl_0 = v->wheels[3].omega;
	float wr_0 = v->wheels[2].omega;
	float wl_new = wl_0;
	float wr_new = wr_0;

	if ( beta > 0.0f )
	{
		float tau_cl_exp = ( 1.0f - beta ) * tau_slip_fwd + beta * t_eng +
						   ( beta * t->engine_inertia / dt ) * ( v->engine_omega - w_c );
		float t_axle_trial = tau_cl_exp * ratio * t->driveline_eff;
		float t_rl_trial, t_rr_trial;
		sSplitRearAxleTorque( v, t_axle_trial, w_mean, &t_rl_trial, &t_rr_trial );

		if ( !one_rear_off )
		{
			float c_coup = 0.25f * beta * t->engine_inertia * ratio * ratio;
			float k_lsd_dt = dt * sLsdSecantStiffness( v, t_axle_trial, wl_0, wr_0 );
			sRearSpinCoupleSolve( wl_0, wr_0, t->wheel_inertia, c_coup, k_lsd_dt, dt * d_tire_rear[1],
								  dt * d_tire_rear[0], t_rl_trial + reaction_rear[1], t_rr_trial + reaction_rear[0],
								  brake_rear[1], brake_rear[0], dt, &wl_new, &wr_new );
		}
		else
		{
			float c_single = beta * t->engine_inertia * ratio * ratio;
			if ( !rl_off )
			{
				WheelRuntime tmp = v->wheels[3];
				sWheelSpinIntegrate( &tmp, t->wheel_inertia + c_single, t_rl_trial, reaction_rear[1], brake_rear[1], 0,
									 d_tire_rear[1], dt );
				wl_new = tmp.omega;
				wr_new = 0.0f;
			}
			else
			{
				WheelRuntime tmp = v->wheels[2];
				sWheelSpinIntegrate( &tmp, t->wheel_inertia + c_single, t_rr_trial, reaction_rear[0], brake_rear[0], 0,
									 d_tire_rear[0], dt );
				wr_new = tmp.omega;
				wl_new = 0.0f;
			}
		}

		float w_mean_try = one_rear_off ? ( rl_off ? wr_new : wl_new ) : ( 0.5f * ( wl_new + wr_new ) );
		float w_c_try = w_mean_try * ratio;
		float tau_cl_real = ( 1.0f - beta ) * tau_slip_fwd + beta * t_eng +
							( beta * t->engine_inertia / dt ) * ( v->engine_omega - w_c_try );

		if ( tau_cl_real >= -tau_cap_neg && tau_cl_real <= tau_cap_pos )
		{
			float w_e = v->engine_omega + ( ( t_eng - tau_cl_real ) / t->engine_inertia ) * dt;
			v->engine_omega = b3ClampFloat( w_e, t->idle_omega, t->overrev_omega );
		}
		else
		{
			float tau_cl = b3ClampFloat( tau_cl_real, -tau_cap_neg, tau_cap_pos );
			float t_axle_slip = tau_cl * ratio * t->driveline_eff;
			float t_rl_s, t_rr_s;
			sSplitRearAxleTorque( v, t_axle_slip, w_mean, &t_rl_s, &t_rr_s );

			if ( !one_rear_off )
			{
				float k_lsd_dt = dt * sLsdSecantStiffness( v, t_axle_slip, wl_0, wr_0 );
				sRearSpinCoupleSolve( wl_0, wr_0, t->wheel_inertia, 0.0f, k_lsd_dt, dt * d_tire_rear[1],
									  dt * d_tire_rear[0], t_rl_s + reaction_rear[1], t_rr_s + reaction_rear[0],
									  brake_rear[1], brake_rear[0], dt, &wl_new, &wr_new );
			}
			else if ( !rl_off )
			{
				WheelRuntime tmp = v->wheels[3];
				sWheelSpinIntegrate( &tmp, t->wheel_inertia, t_rl_s, reaction_rear[1], brake_rear[1], 0,
									 d_tire_rear[1], dt );
				wl_new = tmp.omega;
				wr_new = 0.0f;
			}
			else
			{
				WheelRuntime tmp = v->wheels[2];
				sWheelSpinIntegrate( &tmp, t->wheel_inertia, t_rr_s, reaction_rear[0], brake_rear[0], 0,
									 d_tire_rear[0], dt );
				wr_new = tmp.omega;
				wl_new = 0.0f;
			}
			float w_e = v->engine_omega + ( ( t_eng - tau_cl ) / t->engine_inertia ) * dt;
			v->engine_omega = b3ClampFloat( w_e, t->idle_omega, t->overrev_omega );
		}
	}
	else
	{
		float tau_cl = ( v->engine_omega >= w_c ) ? tau_slip_fwd : 0.0f;
		float t_axle_slip = tau_cl * ratio * t->driveline_eff;
		float t_rl_s, t_rr_s;
		sSplitRearAxleTorque( v, t_axle_slip, w_mean, &t_rl_s, &t_rr_s );

		if ( !one_rear_off )
		{
			float k_lsd_dt = dt * sLsdSecantStiffness( v, t_axle_slip, wl_0, wr_0 );
			sRearSpinCoupleSolve( wl_0, wr_0, t->wheel_inertia, 0.0f, k_lsd_dt, dt * d_tire_rear[1],
								  dt * d_tire_rear[0], t_rl_s + reaction_rear[1], t_rr_s + reaction_rear[0],
								  brake_rear[1], brake_rear[0], dt, &wl_new, &wr_new );
		}
		else if ( !rl_off )
		{
			WheelRuntime tmp = v->wheels[3];
			sWheelSpinIntegrate( &tmp, t->wheel_inertia, t_rl_s, reaction_rear[1], brake_rear[1], 0, d_tire_rear[1],
								 dt );
			wl_new = tmp.omega;
			wr_new = 0.0f;
		}
		else
		{
			WheelRuntime tmp = v->wheels[2];
			sWheelSpinIntegrate( &tmp, t->wheel_inertia, t_rr_s, reaction_rear[0], brake_rear[0], 0, d_tire_rear[0],
								 dt );
			wr_new = tmp.omega;
			wl_new = 0.0f;
		}
		float w_e = v->engine_omega + ( ( t_eng - tau_cl ) / t->engine_inertia ) * dt;
		v->engine_omega = b3ClampFloat( w_e, t->idle_omega, t->overrev_omega );
	}

	if ( rl_off || static_hold_rl )
	{
		v->wheels[3].omega = 0.0f;
	}
	else
	{
		v->wheels[3].omega = wl_new;
		v->wheels[3].spin_angle += wl_new * dt;
	}
	if ( rr_off || static_hold_rr )
	{
		v->wheels[2].omega = 0.0f;
	}
	else
	{
		v->wheels[2].omega = wr_new;
		v->wheels[2].spin_angle += wr_new * dt;
	}
}

// Wrap the accumulated spin angle once per tick (|omega|·SIM_DT << pi).
static void sWrapSpin( WheelRuntime* w )
{
	if ( w->spin_angle > 3.1415927f )
	{
		w->spin_angle -= TWO_PI_F;
	}
	else if ( w->spin_angle < -3.1415927f )
	{
		w->spin_angle += TWO_PI_F;
	}
}

// ---------------------------------------------------------------------------
// Per-tick update
// ---------------------------------------------------------------------------

// Per-wheel per-tick context: contact, patch basis and slip inputs are
// per-tick constants (the chassis pose/velocity integrate at tick level).
// Filled by phase A of vehicle_update; consumed by the 1600 Hz phase-B loop,
// which couples the rear wheels through the drivetrain and left/right
// through the anti-roll bars.
typedef struct WheelTick
{
	b3Vec3 origin; // hardpoint, world
	int contact;
	int grass;
	float shoulder_grass; // [0..1] v2-only off-asphalt grass shoulder factor (0 on v1/asphalt/kerb)
	float surface_scale;
	float water_depth; // [0..1] standing-water puddle depth
	float hit_dist;
	float hit_dist_dot;
	float air_keep; // living road: share of the floor's damping this wheel lets through (surface_relief.c)
	b3Vec3 ground;	// and the normal of the road under it, without unevenness
	b3Vec3 contact_point;
	b3Vec3 wheel_fwd;
	b3Vec3 wheel_side;
	float v_long;
	float v_lat;
	float ground_speed;
	float denom;
	float facing;
	float sigma_y;		 // lateral slip target incl. camber thrust
	float gamma;		 // road-relative wheel camber (rad, + = top leaning left)
	float delta_steer;	 // Ackermann steering angle (rad, excl. static toe)
	float mirror;
	float steering_gain; // d(wheel heading)/d(central steer) for virtual work
	// Sub-step accumulators / last values
	float fx_sum;
	float fy_sum;
	float utilization_sum;
	float rack_sum;
	float aligning_sum; // external pneumatic moment about the road normal
	b3Vec3 normal;
	float fnorm_sum;  // road-supported strut reaction (along contact_normal / facing)
	float fstrut_sum; // airborne / unloaded / rebound strut reaction (along chassis up)
	float fz;		  // last sub-step's tire spring force (clamped to max_load)
	// Track version 3 only (gen3.h): the road query of this tick, what the
	// surface map says there, and the sliding and flexing power over the
	// sub-steps for the slow tyre states.
	int have_query;
	RoadQuery query;
	SurfaceContact surface;
	float slide_sum;
	float flex_sum;
	float heat_sum; // the sliding power that heats the tread: more on an abrasive surface
} WheelTick;

// Active aero and electric motor, once per tick. Both wings open on request
// inside a dry zone. Braking or lifting closes them until a new request.
static void sWingAndMotor( Vehicle* v, float throttle, float brake, uint32_t flags, float v_fwd )
{
	const VehicleTuning* t = &kTuning;
	uint32_t wings = SIM_PART_REAR_WING | SIM_PART_FRONT_WING_L | SIM_PART_FRONT_WING_R;
	int want = ( flags & SIM_FLAG_DRS ) != 0u && v->drs_allowed && ( v->part_flags & wings ) == 0u &&
			   v->wetness == 0.0f;
	int drive = throttle >= 0.20f && brake <= 0.02f;
	if ( !want )
	{
		v->drs_shut = 0;
	}
	else if ( !drive && v->drs_open > 0.0f )
	{
		v->drs_shut = 1;
	}
	float step = SIM_DT / t->drs_travel;
	v->drs_open = b3ClampFloat( v->drs_open + ( want && drive && !v->drs_shut ? step : -step ), 0.0f, 1.0f );

	v->boost = 0.0f;
	v->electric_w = 0.0f;
	if ( ( flags & SIM_FLAG_BOOST ) != 0u && v->energy > 0.0f && v->gear > 0 && brake <= 0.02f && v_fwd > t->ers_speed )
	{
		// FIA 2026 C5.2 normal deployment envelope. Overtake is a different
		// sporting permission and cannot be claimed with a client input bit.
		float kmh = v_fwd * 3.6f;
		float limit_kw = b3MinFloat( 1800.0f - 5.0f * kmh, 6900.0f - 20.0f * kmh );
		v->boost = b3ClampFloat( 1000.0f * limit_kw, 0.0f, t->ers_power );
	}
}

void vehicle_update( b3WorldId world, Vehicle* v, const Road* road, float steer, float throttle, float brake,
					 uint32_t flags )
{
	const VehicleTuning* t = &kTuning;
	b3BodyId chassis = v->chassis;
	v->step_force = b3Vec3_zero;
	v->step_torque = b3Vec3_zero;
	v->episode_tick++;

	b3WorldTransform xf = b3Body_GetTransform( chassis );
	b3Quat q = xf.q;
	b3Vec3 up = b3RotateVector( q, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
	b3Vec3 fwd = b3RotateVector( q, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );
	b3Vec3 side_body = b3RotateVector( q, ( b3Vec3 ){ 1.0f, 0.0f, 0.0f } );

	int handbrake = ( flags & SIM_FLAG_HANDBRAKE ) != 0;

	// Vehicle speed for tire convective cooling (and reused for drag below).
	b3Vec3 chassis_vel = b3Body_GetLinearVelocity( chassis );
	float chassis_speed = b3Length( chassis_vel );
	float v_fwd = b3Dot( chassis_vel, fwd );
	// Track version 3 (gen3.h). A step on a live control counts in the tick of
	// its command, for every control alike: the command is read before the
	// brake balance below and before the differential further down.
	const uint32_t features = v->features;
	if ( ( features & SIM_FEATURE_CONTROLS ) != 0u )
	{
		car2_command( v, flags );
	}
	// Each point of brake balance moves 1% of total torque between axles.
	float transfer = (float)v->bias * 0.01f * ( t->brake_torque_front + t->brake_torque_rear );
	float front_brake = t->brake_torque_front + transfer;
	float rear_brake = t->brake_torque_rear - transfer;
	if ( ( features & SIM_FEATURE_TYRE2 ) != 0u )
	{
		// The brakes grow with the tyre (TYRE2_BRAKE).
		front_brake *= TYRE2_BRAKE;
		rear_brake *= TYRE2_BRAKE;
	}
	int static_hold = ( brake > 0.1f && chassis_speed < 0.15f && throttle <= 0.05f );
	if ( ( features & SIM_FEATURE_CAR2 ) != 0u )
	{
		// What already slows each rear wheel beside its brake: the engine and
		// the motor. And what pushes every wheel on while the car slows: its
		// own inertia, and at the rear the crank's, which is worth five rear
		// wheels in first gear. A brake that forgets it leaves the rear tyres
		// a third of their grip unused in the low gears.
		float spin = car2_decel( v, v_fwd ) / t->wheel_radius; // rad/s² the wheels lose
		float held_front = -t->wheel_inertia * spin;
		float held = held_front;
		if ( v->gear > 0 && v->shift_ticks == 0 && !handbrake )
		{
			// As in the drivetrain: both give way when a rear tyre starts to drag.
			float drag_slip = -b3MinFloat( v->wheels[2].sigma_x_rel, v->wheels[3].sigma_x_rel );
			float keep = 1.0f - sSmoothstep( t->eb_slip_lo, t->eb_slip_hi, drag_slip );
			float ratio = sRatio( v, v->gear );
			// The clutch lets go as the engine nears its idle speed (the
			// drivetrain's own rule, from the speed of the rear wheels): from there
			// the crank neither holds the wheels back nor pushes them on.
			float clutch = sSmoothstep( t->idle_omega, 1.35f * t->clutch_omega,
										0.5f * ( v->wheels[2].omega + v->wheels[3].omega ) * ratio );
			held += clutch * 0.5f * keep * ( v->car2_regen - vehicle_engine_brake_torque( v->engine_omega, v->throttle_plenum ) ) *
					ratio * t->driveline_eff;
			held -= clutch * 0.5f * t->engine_inertia * ratio * ratio * spin;
		}
		if ( v->shock_ticks > 0 )
		{
			held += 0.5f * v->shock_torque; // a downshift that has just gone in
		}
		car2_brake_split( v, v_fwd, held_front, held, v->shift_ticks != 0, &front_brake, &rear_brake );
	}

	// Gearbox state machine (docs/DRIVETRAIN.md §1): edge-detected shift bits,
	// shift timers, engagement. Once per 400 Hz tick, BEFORE the wheel
	// pipeline so cut timing is exact in ticks. Forward speed gates reverse.
	sShiftMachine( v, flags, v_fwd );
	sWingAndMotor( v, throttle, brake, flags, v_fwd );
	if ( ( features & SIM_FEATURE_CAR2 ) != 0u )
	{
		car2_motor( v, steer, throttle, brake, flags, v_fwd, v_fwd * b3Dot( b3Body_GetAngularVelocity( chassis ), up ) );
	}

	// Friction of each tyre against the reference one: axle, compound, wear.
	float mu_tire[SIM_WHEEL_COUNT];
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		// With the tyre of version 3 the compound's grip comes from its own table.
		// With the life of package 7 the wear is the zones' (tyre2_life.c); the
		// flat spot keeps this path.
		mu_tire[i] = ( sIsFront( i ) ? t->mu_front : t->mu_rear ) *
					 vehicle_tire_condition( ( features & SIM_FEATURE_TYRE2 ) != 0u ? SIM_COMPOUND_MEDIUM : v->compound,
											 ( features & SIM_FEATURE_TYRELIFE ) != 0u ? 0.0f : v->wheels[i].wear,
											 v->wheels[i].flat );
	}
	// Rolling radius of each wheel: fixed, or from load and speed (tyre2.c).
	const int tyre2 = ( features & SIM_FEATURE_TYRE2 ) != 0u;
	float wr[SIM_WHEEL_COUNT];
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		wr[i] = t->wheel_radius;
	}

	// The rim drives a virtual central wheel. Front-end crash damage shrinks the
	// lock (docs/SOFTBODY.md Phase 2). At damage_steer = 0 the factor is exactly
	// 1.0, so a clean lap is bit-identical to an undamaged car.
	float damaged_max_steer = t->max_steer * ( 1.0f - SIM_DAMAGE_STEER_LOSS * v->damage_steer );
	float steer_angle = steer * damaged_max_steer;
	const b3CosSin central = sSteerTrig( steer_angle );

	// FFB: front-axle rack torque accumulated over the wheel loop.
	float rack = 0.0f;

	b3QueryFilter rayFilter = b3DefaultQueryFilter();
	rayFilter.categoryBits = SIM_CAT_CHASSIS;
	rayFilter.maskBits = SIM_CAT_TERRAIN;

	// Off-corridor terrain ray (docs/TERRAIN.md §2): landscape mesh ONLY —
	// prop boxes are not wheel-ridable. The legacy fallback ray above keeps
	// masking SIM_CAT_TERRAIN (mesh + props), bit-identical to before.
	b3QueryFilter meshRayFilter = b3DefaultQueryFilter();
	meshRayFilter.categoryBits = SIM_CAT_CHASSIS;
	meshRayFilter.maskBits = SIM_CAT_MESH;

	const float ray_len = t->rest_length + t->wheel_radius;
	const float sub_dt = SIM_DT / (float)SIM_TIRE_SUBSTEPS;

	// Gravity component along strut-down (-up): the same for all four corners.
	const float g_along = 9.81f * up.y;

	WheelTick wt[SIM_WHEEL_COUNT];
	float tick_scrape = 0.0f;

	// --- Phase A: per-wheel kinematics, contact and slip inputs -------------
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		WheelRuntime* w = &v->wheels[i];
		WheelTick* c = &wt[i];
		int front = sIsFront( i );
		int sheared = ( v->part_flags & ( 1u << ( 10u + (uint32_t)i ) ) ) != 0u;
		float wd = v->wheel_damage[i];
		*c = ( WheelTick ){ .surface_scale = 1.0f, .facing = 1.0f };
		if ( ( features & SIM_FEATURE_SURFACE ) != 0u )
		{
			surface_plain( &c->surface ); // until the road query of this tick says otherwise
		}
		if ( tyre2 )
		{
			tyre2_patch( v, i, v_fwd, w->load );
			wr[i] = v->t2p[i].radius;
		}

		// Kinematic camber/toe from the CURRENT spring compression
		// (docs/SUSPENSION.md §2). Travel clamps keep it in [0, max_travel].
		float camber_conv, toe_add;
		vehicle_wheel_kinematics( i, t->rest_length - w->travel, &camber_conv, &toe_add );
		// Crash toe damage bends the axle (docs/SOFTBODY.md Phase 2); 0 when
		// undamaged, so a clean lap adds exactly 0.0f (bit-identical).
		float damage_toe = front ? v->damage_toe_front : v->damage_toe_rear;
		w->steer_angle = toe_add + damage_toe;
		float delta_steer = 0.0f;
		if ( front )
		{
			// Ackermann geometry. Each front rolls about the same instantaneous
			// center on the rear axle. The atan2 form is regular at straight ahead.
			float offset = sWheelSide( i ) * t->track_half / ( 2.0f * t->wheelbase_half );
			float den = central.cosine - offset * central.sine;
			delta_steer = b3Atan2( central.sine, den );
			w->steer_angle += delta_steer;
			c->steering_gain = 1.0f / ( den * den + central.sine * central.sine );
			// Caster (7 deg) + KPI (9 deg) steer-camber gain on front wheels.
			camber_conv += vehicle_steer_camber( i, delta_steer );
		}
		c->delta_steer = delta_steer;
		if ( wd > 0.0f && !sheared )
		{
			// Bent hub/tie-rod toe offset + spin-coupled wobble (inert when wd == 0).
			b3CosSin wcs = b3ComputeCosSin( w->spin_angle );
			w->steer_angle += v->wheel_toe_bend[i] + wcs.sine * 0.025f * wd;
		}

		b3Vec3 hp_local = sVehicleHardpoint( i );
		b3Pos origin = b3Body_GetWorldPoint( chassis, hp_local );
		c->origin = origin;

		// Pre-rotate steered wheel heading about chassis up (reused for both
		// v2 5-point contact-patch envelopment and the final contact-plane basis).
		b3Vec3 wheel_fwd_raw = fwd;
		if ( w->steer_angle != 0.0f )
		{
			b3CosSin cs = sSteerTrig( 0.5f * w->steer_angle );
			b3Quat steer_q = { { up.x * cs.sine, up.y * cs.sine, up.z * cs.sine }, cs.cosine };
			wheel_fwd_raw = b3RotateVector( steer_q, fwd );
		}

		// --- Wheel contact (docs/ROAD-SURFACE.md §1): analytic road query at
		// the hardpoint projected down; compression from the analytic height
		// along the suspension axis (-chassis up); contact normal from the
		// query (or 5-point finite contact-patch envelopment on TRK1 v2). ---
		int have_contact = 0;
		int grass = 0; // contact is the off-corridor grass plane (§6)
		float shoulder_grass = 0.0f;
		float hit_dist = 0.0f;
		b3Vec3 contact_point = origin;
		b3Vec3 contact_normal = up;
		int need_mesh_fallback = 1;

		if ( road != NULL && road->count > 0 )
		{
			if ( !w->road_hint_valid )
			{
				// One-time deterministic bootstrap after create/reset.
				w->road_hint = road_nearest_global( road, origin );
				w->road_hint_valid = 1;
			}
			RoadQuery rq;
			road_query( road, origin, w->road_hint, &rq );
			w->road_hint = rq.seg;
			if ( ( features & SIM_FEATURE_RELIEF ) != 0u && rq.kind == ROAD_KIND_ASPHALT && rq.on_road && !v->in_pit_lane )
			{
				c->ground = rq.ground;
				c->air_keep = relief_air_keep( rq.over, w->load );
			}
			w->road_lateral = rq.lateral;
			w->outside = v->in_pit_lane ? -1.0f : b3AbsFloat( rq.lateral ) - rq.half_width - ROAD_KERB_WIDTH;
			w->surface = w->outside > 0.25f						   ? SIM_SURFACE_GRASS
						 : rq.kerb && w->outside > -ROAD_KERB_WIDTH ? SIM_SURFACE_KERB
																   : SIM_SURFACE_ROAD;
			if ( v->wetness > 0.0f )
			{
				c->surface_scale = road_wet_grip( &rq, chassis_speed, v->wetness );
				c->water_depth = road_water_depth( &rq, v->wetness );
			}
			if ( ( features & SIM_GEN3_ROAD ) != 0u )
			{
				c->have_query = 1;
				c->query = rq;
				if ( ( features & SIM_FEATURE_SURFACE ) != 0u )
				{
					// The map of the track file names the ground, the track
					// limit and what the older output calls it. The pit lane
					// is plain asphalt inside the limit, as on version 2.
					if ( v->in_pit_lane )
					{
						surface_pit( chassis_speed, v->wetness, &c->surface );
					}
					else
					{
						surface_contact( road, &rq, i, chassis_speed, v->wetness, &c->surface );
					}
					w->outside = c->surface.limit;
					w->surface = surface_old_kind( &c->surface );
					w->material = c->surface.material | ( c->surface.param << 8 );
					w->loose = c->surface.cell.loose * c->surface.line;
					if ( ( features & SIM_FEATURE_RELIEF ) != 0u && c->surface.material == SURFACE_MAT_KERB && !v->in_pit_lane )
					{
						w->material = SURFACE_MAT_KERB | ( relief_kerb_kind( c->surface.param, rq.over ) << 8 );
					}
					if ( tyre2 )
					{
						tyre2_ground( v, i, c->surface.state, c->surface.firm );
					}
				}
			}

			if ( rq.on_road || rq.kind == ROAD_KIND_GRASS )
			{
				need_mesh_fallback = 0;
				b3Vec3 surf_point = rq.point;
				b3Vec3 surf_normal = rq.normal;

				if ( rq.kind == ROAD_KIND_GRASS )
				{
					b3Pos ray_origin = origin;
					ray_origin.y += SIM_TERRAIN_RAY_UP;
					b3Vec3 ray_translation = { 0.0f, -SIM_TERRAIN_RAY_LEN, 0.0f };
					b3RayResult tray = b3World_CastRayClosest( world, ray_origin, ray_translation, meshRayFilter );
					if ( tray.hit )
					{
						float h_turf, dtx, dtz;
						sTurfUndulation( tray.point.x, tray.point.z, &h_turf, &dtx, &dtz );
						surf_point = b3MulAdd( tray.point, h_turf, tray.normal );
						surf_normal =
							b3Normalize( ( b3Vec3 ){ tray.normal.x - dtx, tray.normal.y, tray.normal.z - dtz } );
					}
				}
				else if ( road->grass_fallback )
				{
					if ( !sheared )
					{
						// 5-point finite tire footprint envelopment (±0.095 m long, ±0.115 m lat)
						// with concave-trough bridging, blended normal, dry/wet surface grip, and
						// width-blended puddle depth on TRK1 v2 tracks.
						b3Vec3 wf0 = wheel_fwd_raw;
						b3Vec3 proj0 = b3MulAdd( wf0, -b3Dot( wf0, rq.normal ), rq.normal );
						float len0 = b3Dot( proj0, proj0 );
						if ( len0 > 1.0e-6f )
						{
							wf0 = b3MulSV( 1.0f / sqrtf( len0 ), proj0 );
						}
						b3Vec3 ws0 = b3Cross( rq.normal, wf0 );
						road_envelop_5pt( road, origin, up, wf0, ws0, &rq, chassis_speed, v->wetness, &surf_point,
										  &surf_normal, &c->surface_scale, &c->water_depth );
					}
					// Beyond the 1.1 m kerb band onto the grass verge shoulder:
					// progressive mild turf drag & natural traction fade.
					float turf_start = rq.half_width + ROAD_KERB_WIDTH + 0.25f;
					float al = b3AbsFloat( rq.lateral );
					if ( al > turf_start )
					{
						shoulder_grass = b3ClampFloat( ( al - turf_start ) / 1.65f, 0.0f, 1.0f );
						c->surface_scale *= ( 1.0f - 0.22f * shoulder_grass );
					}
				}

				float facing = b3Dot( up, surf_normal );
				if ( facing > 0.2f ) // surface must face the ray
				{
					float d = b3Dot( b3Sub( origin, surf_point ), surf_normal ) / facing;
					if ( d <= ray_len )
					{
						have_contact = 1;
						hit_dist = d > 0.0f ? d : 0.0f; // below surface → full compression
						contact_point = b3MulAdd( origin, -hit_dist, up );
						contact_normal = surf_normal;
						grass = ( rq.kind == ROAD_KIND_GRASS );
					}
				}
			}
		}

		if ( need_mesh_fallback )
		{
			b3Vec3 translation = b3MulSV( -ray_len, up );
			b3RayResult ray = b3World_CastRayClosest( world, origin, translation, rayFilter );
			if ( ray.hit )
			{
				have_contact = 1;
				hit_dist = ray.fraction * ray_len;
				contact_point = ray.point;
				contact_normal = ray.normal;
			}
		}

		if ( !have_contact )
		{
			c->contact = 0;
			c->hit_dist = ray_len + 1.0f;
			c->hit_dist_dot = 0.0f;
			continue;
		}

		float hit_dist_dot = 0.0f;
		float facing = b3Dot( up, contact_normal );
		if ( facing > 0.2f )
		{
			b3Vec3 v_hp = b3Body_GetWorldPointVelocity( chassis, origin );
			hit_dist_dot = b3Dot( v_hp, contact_normal ) / facing;
		}
		c->facing = b3MaxFloat( facing, 0.5f );

		if ( sheared )
		{
			c->contact = 1;
			c->grass = grass;
			c->hit_dist = hit_dist;
			c->hit_dist_dot = hit_dist_dot;
			c->contact_point = contact_point;
			c->normal = contact_normal;
			w->in_contact = 0;
			w->contact_point = contact_point;
			w->slip_angle = 0.0f;
			continue;
		}

		w->in_contact = 1;
		w->contact_point = contact_point;

		// --- Contact patch basis, projected onto the contact plane ---
		b3Vec3 wheel_fwd = wheel_fwd_raw;
		{
			b3Vec3 proj = b3MulAdd( wheel_fwd, -b3Dot( wheel_fwd, contact_normal ), contact_normal );
			float len2 = b3Dot( proj, proj );
			if ( len2 > 1.0e-6f )
			{
				wheel_fwd = b3MulSV( 1.0f / sqrtf( len2 ), proj );
			}
		}
		b3Vec3 wheel_side = b3Cross( contact_normal, wheel_fwd ); // points left

		// --- Camber vs the ROAD normal (docs/SUSPENSION.md §3) ---
		float mirror = sWheelSide( i );
		float lean = b3Atan2( b3Dot( up, wheel_side ), b3Dot( up, contact_normal ) );
		float gamma = lean + mirror * camber_conv;
		if ( wd > 0.0f )
		{
			gamma += v->wheel_camber_bend[i];
		}
		float sigma_camber = vehicle_camber_thrust_sigma( gamma );

		// --- Slip inputs from contact-patch velocity ---
		b3Vec3 vel = b3Body_GetWorldPointVelocity( chassis, contact_point );
		float v_long = b3Dot( vel, wheel_fwd );
		float v_lat = b3Dot( vel, wheel_side );

		float denom = b3AbsFloat( v_long );
		if ( denom < t->slip_v_min )
		{
			denom = t->slip_v_min;
		}

		w->slip_angle = b3Atan2( -v_lat, denom );

		c->contact = 1;
		// With a surface map grass and verge are materials: their grip, drag
		// and softness come from the map alone, never from these two as well.
		int mapped = v->in_pit_lane || ( features & SIM_FEATURE_SURFACE ) != 0u;
		c->grass = mapped ? 0 : grass;
		c->shoulder_grass = mapped ? 0.0f : shoulder_grass;
		c->hit_dist = hit_dist;
		c->hit_dist_dot = hit_dist_dot;
		c->contact_point = contact_point;
		c->wheel_fwd = wheel_fwd;
		c->wheel_side = wheel_side;
		c->normal = contact_normal;
		c->v_long = v_long;
		c->v_lat = v_lat;
		c->ground_speed = sqrtf( v_long * v_long + v_lat * v_lat );
		c->denom = denom;
		c->sigma_y = ( -v_lat + sigma_camber * b3AbsFloat( v_long ) ) / denom;
		c->gamma = gamma;
		c->mirror = mirror;
	}

	// Dynamic axle ride heights relative to static nominal for ground-effect
	// aero map and pitch-coupled steering caster trail.
	const float h_f0 = t->ride_front;
	const float h_r0 = t->ride_rear;
	float dh_w[SIM_WHEEL_COUNT];
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		int sheared = ( v->part_flags & ( 1u << ( 10u + (uint32_t)i ) ) ) != 0u;
		float h0 = sIsFront( i ) ? h_f0 : h_r0;
		dh_w[i] = ( wt[i].contact && !sheared ) ? ( wt[i].hit_dist - h0 ) : 0.12f;
	}
	float dh_f = 0.5f * ( dh_w[0] + dh_w[1] );
	float dh_r = 0.5f * ( dh_w[2] + dh_w[3] );
	if ( ( features & SIM_FEATURE_CAR2 ) != 0u )
	{
		// Track version 3: the stiff heave element moves less, and the aero map
		// is read at the height the softer one would have reached.
		car2_aero_heights( t->rest_length - 0.5f * ( v->wheels[0].travel + v->wheels[1].travel ) - t->settle_comp_front,
						   t->rest_length - 0.5f * ( v->wheels[2].travel + v->wheels[3].travel ) - t->settle_comp_rear,
						   &dh_f, &dh_r );
	}
	float pitch_dn = b3ClampFloat( ( dh_r - dh_f ) / ( 2.0f * t->wheelbase_half ), -0.10f, 0.15f );
	float caster_eff = b3MaxFloat( 0.008f, t->ffb_caster_trail * ( 1.0f - 2.5f * pitch_dn ) );
	const float sin_kpi = 0.15643447f; // sin(9.0 deg)
	const float wheelbase = 2.0f * t->wheelbase_half;
	const float h_com_nom = t->com_height;

#ifdef SIM_PRACTICE_BALANCE
	// Keep the sum of the two bars at 54 kN/m (36/18 nominal), with a 4 kN/m step.
	const float balance = 4000.0f * (float)v->practice_roll;
#else
	const float balance = 0.0f;
#endif

	// Compliance at light pedal loads. The correction and its derivative
	// vanish at half travel, retaining the high-pressure curve exactly.
	float brk_target = brake * ( 0.68f + 0.32f * brake );
	if ( brake < 0.5f )
	{
		float remaining = 1.0f - 2.0f * brake;
		brk_target -= 0.086f * brake * remaining * remaining;
	}

	// --- Phase B: 1600 Hz sub-stepped pipeline ---
	for ( int k = 0; k < SIM_TIRE_SUBSTEPS; ++k )
	{
		float tau_b = ( brk_target >= v->brake_pressure ) ? 0.015f : 0.010f;
		v->brake_pressure += ( sub_dt / ( tau_b + sub_dt ) ) * ( brk_target - v->brake_pressure );

		// Anti-roll bars + axle heave (aero third-spring).
		float c_fr = t->rest_length - v->wheels[0].travel;
		float c_fl = t->rest_length - v->wheels[1].travel;
		float c_rr = t->rest_length - v->wheels[2].travel;
		float c_rl = t->rest_length - v->wheels[3].travel;

		float dc_front = c_fr - c_fl;
		float dc_rear = c_rr - c_rl;
		float f_arb[SIM_WHEEL_COUNT];
		f_arb[0] = ( t->arb_front + balance ) * dc_front;
		f_arb[1] = -f_arb[0];
		f_arb[2] = ( t->arb_rear - balance ) * dc_rear;
		f_arb[3] = -f_arb[2];

		float c_avg_f = 0.5f * ( c_fr + c_fl );
		float c_avg_r = 0.5f * ( c_rr + c_rl );
		float f_heave_f = ( c_avg_f > t->settle_comp_front + t->heave_gap )
							  ? t->heave_k_front * ( c_avg_f - ( t->settle_comp_front + t->heave_gap ) )
							  : 0.0f;
		float f_heave_r = ( c_avg_r > t->settle_comp_rear + t->heave_gap )
							  ? t->heave_k_rear * ( c_avg_r - ( t->settle_comp_rear + t->heave_gap ) )
							  : 0.0f;
		float heave_v_f = -0.5f * ( v->wheels[0].travel_vel + v->wheels[1].travel_vel );
		float heave_v_r = -0.5f * ( v->wheels[2].travel_vel + v->wheels[3].travel_vel );
		f_heave_f += t->heave_c_front * heave_v_f;
		f_heave_r += t->heave_c_rear * heave_v_r;
		if ( ( features & SIM_FEATURE_CAR2 ) != 0u )
		{
			// Track version 3: the stiff heave element of car2.c in place of the one above.
			car2_heave( c_avg_f - t->settle_comp_front, c_avg_r - t->settle_comp_rear, heave_v_f, heave_v_r,
						&f_heave_f, &f_heave_r );
		}

		if ( v->part_flags & ( SIM_PART_WHEEL_FR | SIM_PART_WHEEL_FL ) )
		{
			f_arb[0] = 0.0f;
			f_arb[1] = 0.0f;
			f_heave_f = 0.0f;
		}
		if ( v->part_flags & ( SIM_PART_WHEEL_RR | SIM_PART_WHEEL_RL ) )
		{
			f_arb[2] = 0.0f;
			f_arb[3] = 0.0f;
			f_heave_r = 0.0f;
		}

		float fx_k[SIM_WHEEL_COUNT];
		float d_tire[SIM_WHEEL_COUNT];
		float rr_trq_k[SIM_WHEEL_COUNT];

		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			WheelRuntime* w = &v->wheels[i];
			WheelTick* c = &wt[i];
			int front = sIsFront( i );
			int sheared = ( v->part_flags & ( 1u << ( 10u + (uint32_t)i ) ) ) != 0u;

			rr_trq_k[i] = 0.0f;
			if ( sheared )
			{
				w->travel = t->rest_length;
				w->travel_vel = 0.0f;
				w->sigma_x_rel = 0.0f;
				w->sigma_y_rel = 0.0f;
				w->slip_ratio = 0.0f;
				w->omega = 0.0f;
				w->fx_prev = 0.0f;
				w->fy_prev = 0.0f;
				w->fz_prev = 0.0f;
				c->fz = 0.0f;
				fx_k[i] = 0.0f;
				d_tire[i] = 0.0f;
				continue;
			}

			// Geometric roll-center jacking & anti-dive / anti-squat link forces
			// from previous substep patch forces.
			float f_geom = 0.0f;
			if ( c->contact && w->fz_prev > 0.0f )
			{
				float rc_h = front ? t->rc_height_front : t->rc_height_rear;
				float f_link_lat = -sWheelSide( i ) * w->fy_prev * ( rc_h / t->track_half );
				float f_link_long = front ? ( -( t->anti_dive_frac * ( h_com_nom / wheelbase ) ) * w->fx_prev )
										  : ( +( t->anti_squat_frac * ( h_com_nom / wheelbase ) ) * w->fx_prev );
				f_geom = b3ClampFloat( f_link_lat + f_link_long, -0.45f * w->fz_prev, 0.45f * w->fz_prev );
			}

			float f_ext = f_arb[i] + ( front ? f_heave_f : f_heave_r ) + f_geom;
			float spring_scale = 1.0f - 0.35f * v->wheel_damage[i];
			float radius_drop = 0.06f * v->wheel_puncture[i];
			if ( w->flat > 0.0f )
			{
				// The flat comes round once a turn and thumps through the car.
				b3CosSin at = b3ComputeCosSin( w->spin_angle );
				float c2 = at.cosine > 0.0f ? at.cosine * at.cosine : 0.0f;
				radius_drop += 0.0016f * w->flat * c2 * c2 * c2;
			}
			float tire_k_scale = c->grass ? 0.82f : ( 1.0f - 0.18f * c->shoulder_grass );
			if ( ( features & ( SIM_FEATURE_SURFACE | SIM_FEATURE_TYRE2 ) ) != 0u )
			{
				tire_k_scale = gen3_spring( v, i, &c->surface, tire_k_scale );
			}

			float fz_vert, f_susp;
			sSuspensionStepEx( w, front, c->hit_dist, c->hit_dist_dot, g_along, f_ext, sub_dt, spring_scale,
							   tire_k_scale, radius_drop, tyre2 ? 1.0f : 0.0f, tyre2 ? v->t2p[i].growth : 0.0f, &fz_vert,
							   &f_susp );
			float fz = b3MinFloat( fz_vert, t->max_load );
			if ( c->contact && fz > 0.0f && f_susp > 0.0f )
			{
				c->fnorm_sum += f_susp;
			}
			else
			{
				c->fstrut_sum += f_susp;
			}
			c->fz = fz;

			fx_k[i] = 0.0f;
			d_tire[i] = 0.0f;
			if ( c->contact && fz > 0.0f )
			{
				float eff_radius = v->wheel_puncture[i] > 0.0f ? ( wr[i] - 0.06f * v->wheel_puncture[i] ) : wr[i];

				if ( static_hold )
				{
					w->omega = 0.0f;
					w->slip_ratio = 0.0f;
					w->sigma_x_rel = 0.0f;
					w->sigma_y_rel = 0.0f;
					w->fx_prev = 0.0f;
					w->fy_prev = 0.0f;
					w->fz_prev = 0.0f;
					if ( !tyre2 )
					{
						sTireThermalFull( w, 0.0f, 0.0f, chassis_speed, 1, v->wetness, c->water_depth, sub_dt );
					}
					vehicle_brake_thermal( w, 0.0f, 0.0f, chassis_speed, sub_dt );
					continue;
				}

				float slip_ratio = ( w->omega * eff_radius - c->v_long ) / c->denom;
				slip_ratio = b3ClampFloat( slip_ratio, -4.0f, 4.0f );
				w->slip_ratio = slip_ratio; // last sub-step's RAW value is exported

				vehicle_slip_relax( w, slip_ratio, c->sigma_y, c->ground_speed, fz, sub_dt );

				float load_ratio = fz / t->brush_fz0;
				float cp_eff = t->brush_cp * b3ClampFloat( 1.0f + 0.0010f * ( 85.0f - w->t_core ), 0.90f, 1.08f );
				float cx = 2.0f * cp_eff * t->brush_x_gain * t->brush_a0 * t->brush_a0 * load_ratio;
				if ( tyre2 )
				{
					cx *= v->t2p[i].cp; // the stiffer bristles, for the wheel's own damping below
				}
				float v_rel = c->ground_speed > 0.001f ? c->ground_speed : 0.001f;
				float rate = cx * t->wheel_radius * t->wheel_radius / t->wheel_inertia;
				float tau_x = 0.16f * v_rel / ( v_rel * v_rel + 0.16f * rate );
				float alpha_x = sub_dt / ( tau_x + sub_dt );
				d_tire[i] = alpha_x * cx * eff_radius * eff_radius / c->denom;

				float mu_scale = c->surface_scale * ( c->grass ? SIM_GRASS_MU_SCALE : 1.0f ) * mu_tire[i];
				if ( ( features & SIM_GEN3_GRIP ) != 0u )
				{
					mu_scale = gen3_grip( v, road, i, c->have_query ? &c->query : NULL, &c->surface, mu_scale, mu_tire[i] );
				}
				if ( v->wheel_puncture[i] > 0.0f )
				{
					mu_scale *= ( 1.0f - 0.38f * v->wheel_puncture[i] );
				}

				float v_slip_x = w->omega * eff_radius - c->v_long;
				float v_slip = sqrtf( v_slip_x * v_slip_x + c->v_lat * c->v_lat );
				float fx, fy, trail;
				c->utilization_sum += sBrushPatchEx( w->sigma_x_rel, w->sigma_y_rel, fz, w->t_surf, w->t_core, mu_scale,
													 v_slip, c->gamma, v->wetness,
													 front ? t->stiff_front : t->stiff_rear, tyre2 ? &v->t2p[i] : NULL,
													 &fx, &fy, &trail );
				if ( ( features & SIM_FEATURE_SURFACE ) != 0u && fx > 0.0f && c->surface.digging > 0.0f )
				{
					// Loose ground gives way under a driven tyre: part of the
					// shear throws stones and does not push the car. The wheel
					// feels the smaller force too, and spins up.
					fx *= surface_drive( &c->surface, c->ground_speed );
				}
				c->fx_sum += fx;
				c->fy_sum += fy;
				fx_k[i] = fx;
				w->fx_prev = fx;
				w->fy_prev = fy;
				w->fz_prev = fz;

				// Aquaplaning pneumatic-trail attenuation in standing-water puddles.
				if ( c->water_depth > 0.0f )
				{
					float u_aq = b3ClampFloat( c->ground_speed / 55.0f, 0.0f, 1.0f );
					trail *= ( 1.0f - 0.45f * c->water_depth * u_aq * u_aq );
				}

				float pneumatic = trail * ( c->v_long / c->denom );
				c->aligning_sum -= fy * pneumatic;

				// FFB rack torque (front axle only): pneumatic + pitch-coupled caster
				// trail + kingpin scrub radius + KPI vertical-load jacking torque.
				if ( front )
				{
					b3CosSin cs_d = sSteerTrig( c->delta_steer );
					float m_kpi = fz * t->ffb_scrub_radius * sin_kpi * cs_d.sine;
					float moment = fy * ( pneumatic + caster_eff ) + c->mirror * fx * t->ffb_scrub_radius + m_kpi;
					c->rack_sum += c->steering_gain * moment;
				}

				// Asphalt rolling resistance + cyclic carcass flexing hysteresis power.
				float p_hyst = 0.0f;
				if ( !c->grass )
				{
					float v_roll = w->omega * eff_radius;
					float c_rr = tyre2 ? v->t2p[i].rolling : 0.0135f * ( 1.0f + 0.000075f * v_roll * v_roll );
					float f_rr_mag = c_rr * fz * b3MinFloat( 1.0f, b3AbsFloat( v_roll ) / 0.5f );
					rr_trq_k[i] = f_rr_mag * eff_radius * ( 1.0f - c->shoulder_grass );
					p_hyst = ( 1.35f * c_rr * fz + 0.085f * b3AbsFloat( fy ) + 0.045f * b3AbsFloat( fx ) ) *
							 b3AbsFloat( v_roll );
				}

				float p_fric = vehicle_slip_power( fx, fy, v_slip_x, c->v_lat );
				c->slide_sum += p_fric;
				c->flex_sum += p_hyst;
				// An abrasive surface heats the tread faster for the same sliding.
				float p_heat = ( features & SIM_FEATURE_SURFACE ) != 0u ? p_fric * c->surface.heat : p_fric;
				c->heat_sum += p_heat;
				if ( !tyre2 )
				{
					sTireThermalFull( w, p_heat, p_hyst, chassis_speed, 1, v->wetness, c->water_depth, sub_dt );
				}
				if ( v->wear_rate > 0.0f && ( features & SIM_FEATURE_TYRELIFE ) == 0u )
				{
					sWearStep( w, v->compound, v->wear_rate, p_fric, c->v_long, eff_radius, fz, sub_dt );
				}
			}
			else
			{
				w->sigma_x_rel = 0.0f;
				w->sigma_y_rel = 0.0f;
				w->slip_ratio = 0.0f;
				w->fx_prev = 0.0f;
				w->fy_prev = 0.0f;
				w->fz_prev = 0.0f;
				if ( !tyre2 )
				{
					sTireThermalFull( w, 0.0f, 0.0f, chassis_speed, 0, 0.0f, 0.0f, sub_dt );
				}
			}
		}

		// Front wheels spin independently (hydraulic brake pressure + rotor thermal + rolling resistance).
		for ( int i = 0; i < 2; ++i )
		{
			WheelRuntime* w = &v->wheels[i];
			if ( v->part_flags & ( 1u << ( 10u + (uint32_t)i ) ) )
			{
				w->omega = 0.0f;
				continue;
			}
			if ( static_hold && wt[i].contact && wt[i].fz > 0.0f )
			{
				w->omega = 0.0f;
				continue;
			}
			float brk_hyd = v->brake_pressure * front_brake * vehicle_brake_pad_bite( w->t_brake );
			vehicle_brake_thermal( w, brk_hyd, w->omega, chassis_speed, sub_dt );
			float brake_trq = brk_hyd + rr_trq_k[i];
			if ( v->wheel_damage[i] > 0.0f )
			{
				brake_trq += v->wheel_damage[i] * 180.0f;
			}
			float eff_radius = v->wheel_puncture[i] > 0.0f ? ( wr[i] - 0.06f * v->wheel_puncture[i] ) : wr[i];
			sWheelSpinIntegrate( w, t->wheel_inertia, 0.0f, -fx_k[i] * eff_radius, brake_trq, 0, d_tire[i], sub_dt );
		}

		// Rear axle: smooth dynamic clutch + Salisbury LSD + 2x2 rear differential.
		float eff_r_rr =
			v->wheel_puncture[2] > 0.0f ? ( wr[2] - 0.06f * v->wheel_puncture[2] ) : wr[2];
		float eff_r_rl =
			v->wheel_puncture[3] > 0.0f ? ( wr[3] - 0.06f * v->wheel_puncture[3] ) : wr[3];
		float reaction_rear[2] = { -fx_k[2] * eff_r_rr, -fx_k[3] * eff_r_rl };
		float brake_rear[2];
		// Brake by wire: the rear axle follows the pedal up to a torque that its tyres
		// hold at this speed, with something to spare for a corner. The front axle has
		// no such limit, so it always locks first and the car stays straight.
		float hold = ( t->brake_rear_hold + t->brake_rear_aero * v_fwd * v_fwd ) * ( 1.0f - t->brake_rear_wet * v->wetness );
		if ( tyre2 )
		{
			hold *= TYRE2_BRAKE; // only without the car of package 2, which has no such limit
		}
		if ( ( features & SIM_FEATURE_CAR2 ) != 0u )
		{
			hold = car2_rear_hold( v, v_fwd, hold );
		}
		// The motor takes part of the rear brake work into the store. The torque at
		// the wheels stays the same, so charging never upsets the balance.
		float brk_rear[2];
		for ( int r_i = 0; r_i < 2; ++r_i )
		{
			const WheelRuntime* wr = &v->wheels[2 + r_i];
			brk_rear[r_i] =
				b3MinFloat( v->brake_pressure * rear_brake, hold ) * vehicle_brake_pad_bite( wr->t_brake );
		}
		float motor_brake = vehicle_recover_rear_brake( v, handbrake, brk_rear, sub_dt );
		for ( int r_i = 0; r_i < 2; ++r_i )
		{
			int widx = 2 + r_i;
			WheelRuntime* wr = &v->wheels[widx];
			float brk_hyd = brk_rear[r_i];
			int sheared = ( v->part_flags & ( SIM_PART_WHEEL_FR << widx ) ) != 0u;
			if ( !sheared && !( static_hold && wt[widx].contact && wt[widx].fz > 0.0f ) )
			{
				vehicle_brake_thermal( wr, b3MaxFloat( 0.0f, brk_hyd - motor_brake ), wr->omega, chassis_speed, sub_dt );
			}
			float bt = brk_hyd + ( handbrake ? t->handbrake_torque : 0.0f ) + rr_trq_k[widx];
			if ( v->wheel_damage[widx] > 0.0f )
			{
				bt += v->wheel_damage[widx] * 180.0f;
			}
			brake_rear[r_i] = bt;
		}
		float d_tire_rear[2] = { d_tire[2], d_tire[3] };
		int hold_rr = static_hold && wt[2].contact && wt[2].fz > 0.0f;
		int hold_rl = static_hold && wt[3].contact && wt[3].fz > 0.0f;
		sDrivetrainAndRearSpin( v, handbrake, throttle, brake, v_fwd, reaction_rear, brake_rear, d_tire_rear, hold_rl,
								hold_rr, sub_dt );
	}

	float fz_total = 0.0f;
	if ( static_hold )
	{
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			int sheared = ( v->part_flags & ( 1u << ( 10u + (uint32_t)i ) ) ) != 0u;
			if ( !sheared && wt[i].contact && wt[i].fz > 0.0f )
			{
				fz_total += wt[i].fz;
			}
		}
	}

	// --- Per-wheel epilogue: exports + chassis forces ---
	const float inv_n = 1.0f / (float)SIM_TIRE_SUBSTEPS;
	b3Vec3 ang_vel = static_hold ? b3Body_GetAngularVelocity( chassis ) : b3Vec3_zero;
	float m_sprung = static_hold ? b3Body_GetMass( chassis ) : 0.0f;
	b3Pos world_com = static_hold ? b3Body_GetWorldCenter( chassis ) : b3Vec3_zero;

	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		WheelRuntime* w = &v->wheels[i];
		WheelTick* c = &wt[i];
		int front = sIsFront( i );
		int sheared = ( v->part_flags & ( 1u << ( 10u + (uint32_t)i ) ) ) != 0u;

		if ( sheared )
		{
			w->compression = 0.0f;
			w->wheel_center = b3MulAdd( c->origin, -t->rest_length, up );
			w->in_contact = 0;
			w->load = 0.0f;
			w->fx = 0.0f;
			w->fy = 0.0f;
			w->utilization = 0.0f;
			w->slip_ratio = 0.0f;
			w->slip_angle = 0.0f;

			float stub_reach = t->rest_length + 0.22f;
			if ( c->contact && c->hit_dist < stub_reach )
			{
				float stub_pen = stub_reach - c->hit_dist;
				float f_stub = 110000.0f * stub_pen - 5500.0f * c->hit_dist_dot;
				f_stub = b3ClampFloat( f_stub, 0.0f, t->max_load );
				if ( f_stub > 0.0f )
				{
					vehicle_apply_force( v, b3MulSV( f_stub, c->normal ), c->origin );
					b3Vec3 v_pt = b3Body_GetWorldPointVelocity( chassis, c->contact_point );
					b3Vec3 v_tan = b3MulAdd( v_pt, -b3Dot( v_pt, c->normal ), c->normal );
					float v_tan_len = b3Length( v_tan );
					if ( v_tan_len > 0.05f )
					{
						float ramp = b3MinFloat( 1.0f, v_tan_len / 0.5f );
						float f_scrape = 0.83f * f_stub * ramp;
						b3Vec3 scrape_force = b3MulSV( -f_scrape / v_tan_len, v_tan );
						vehicle_apply_force( v, scrape_force, c->contact_point );
						float si = b3ClampFloat( ( f_stub / 3200.0f ) * ( v_tan_len / 10.0f ), 0.0f, 1.0f );
						if ( si > tick_scrape )
						{
							tick_scrape = si;
						}
					}
				}
			}
			continue;
		}

		sWrapSpin( w );

		w->compression = t->rest_length - w->travel;
		w->wheel_center = b3MulAdd( c->origin, -w->travel, up );

		if ( c->fnorm_sum != 0.0f )
		{
			float f_n = ( c->fnorm_sum * inv_n ) / c->facing;
			vehicle_apply_force( v, b3MulSV( f_n, c->normal ), c->origin );
		}
		if ( c->fstrut_sum != 0.0f )
		{
			vehicle_apply_force( v, b3MulSV( c->fstrut_sum * inv_n, up ), c->origin );
		}

		w->fx = c->fx_sum * inv_n;
		w->fy = c->fy_sum * inv_n;
		w->utilization = c->utilization_sum * inv_n;
		if ( !c->contact )
		{
			w->in_contact = 0;
			w->load = 0.0f;
			w->slip_ratio = 0.0f;
			w->slip_angle = 0.0f;
			continue;
		}

		w->load = c->fz; // last sub-step's tire spring force

		if ( static_hold && fz_total > 0.0f && c->fz > 0.0f )
		{
			float g_long = -9.81f * c->wheel_fwd.y;
			float g_lat = -9.81f * c->wheel_side.y;
			float yaw_rate = b3Dot( ang_vel, c->normal );
			b3Vec3 v_rot = b3Cross( b3MulSV( yaw_rate, c->normal ), b3Sub( c->contact_point, world_com ) );
			b3Vec3 v_hold = b3Add( chassis_vel, v_rot );
			float v_hold_long = b3Dot( v_hold, c->wheel_fwd );
			float v_hold_lat = b3Dot( v_hold, c->wheel_side );
			float m_corner = m_sprung * ( c->fz / fz_total );
			float f_hold_long = -m_corner * ( v_hold_long / SIM_DT + g_long );
			float f_hold_lat = -m_corner * ( v_hold_lat / SIM_DT + g_lat );

			float mu_t = vehicle_tire_grip_eff( w->t_surf, w->t_core );
			float mu_load = b3ClampFloat( 1.0f - t->k_load * ( ( c->fz - t->brush_fz0 ) / t->brush_fz0 ),
										  t->load_clamp_lo, t->load_clamp_hi );
			if ( tyre2 )
			{
				// The standing car holds on the same tyre it drives on: its
				// zones and its load law, not those of version 2.
				mu_t = v->t2p[i].thermal;
				mu_load = b3ClampFloat( 1.0f - TYRE2_K_LOAD * ( ( c->fz - t->brush_fz0 ) / t->brush_fz0 ),
										TYRE2_LOAD_LO, t->load_clamp_hi );
			}
			float mu_scale = c->surface_scale * ( c->grass ? SIM_GRASS_MU_SCALE : 1.0f ) * mu_tire[i];
			if ( ( features & SIM_GEN3_GRIP ) != 0u )
			{
				mu_scale = gen3_grip( v, road, i, c->have_query ? &c->query : NULL, &c->surface, mu_scale, mu_tire[i] );
			}
			if ( v->wheel_puncture[i] > 0.0f )
			{
				mu_scale *= ( 1.0f - 0.38f * v->wheel_puncture[i] );
			}
			float f_max = t->brush_mu_s * 0.85f * mu_t * mu_load * mu_scale * c->fz;
			float eff_r = v->wheel_puncture[i] > 0.0f ? ( wr[i] - 0.06f * v->wheel_puncture[i] ) : wr[i];
			float brk_eff = b3MaxFloat( brake, v->brake_pressure );
			float brk_cap = ( front ? front_brake : rear_brake ) * brk_eff *
								vehicle_brake_pad_bite( w->t_brake ) +
							( ( handbrake && !front ) ? t->handbrake_torque : 0.0f );
			float f_brk_max = brk_cap / eff_r;
			f_hold_long = b3ClampFloat( f_hold_long, -f_brk_max, f_brk_max );
			float f_mag = sqrtf( f_hold_long * f_hold_long + f_hold_lat * f_hold_lat );
			if ( f_mag > f_max && f_mag > 1.0e-6f )
			{
				float sc = f_max / f_mag;
				f_hold_long *= sc;
				f_hold_lat *= sc;
			}
			b3Vec3 hold_force =
				b3Add( b3MulSV( f_hold_long, c->wheel_fwd ), b3MulSV( f_hold_lat, c->wheel_side ) );
			vehicle_apply_force( v, hold_force, c->contact_point );
			w->fx = f_hold_long;
			w->fy = f_hold_lat;
			continue;
		}

		// Tire in-plane force at the patch.
		b3Vec3 tire_force =
			b3Add( b3MulSV( c->fx_sum * inv_n, c->wheel_fwd ), b3MulSV( c->fy_sum * inv_n, c->wheel_side ) );
		vehicle_apply_force( v, tire_force, c->contact_point );
		sApplyTorque( v, b3MulSV( c->aligning_sum * inv_n, c->normal ) );

		// Standing-water puddle hydrodynamic drag along wheel_fwd.
		if ( c->water_depth > 0.0f )
		{
			float f_hydro = -0.28f * c->water_depth * c->v_long * b3AbsFloat( c->v_long );
			vehicle_apply_force( v, b3MulSV( f_hydro, c->wheel_fwd ), c->contact_point );
		}

		// Load-dependent grass / verge rolling resistance (properly accounted via
		// vehicle_apply_force so the crush contacts can predict this tick).
		if ( ( c->grass || c->shoulder_grass > 0.0f ) && c->ground_speed > 1.0e-4f )
		{
			float scale_g = c->grass ? 1.0f : ( 0.35f * c->shoulder_grass );
			float ramp_v = b3MinFloat( 1.0f, c->ground_speed / 0.5f );
			float f_g_mag = scale_g * ( 0.095f * c->fz + 12.0f * c->ground_speed ) * ramp_v;
			float inv_sp = 1.0f / c->ground_speed;
			b3Vec3 grass_drag = b3Add( b3MulSV( -f_g_mag * c->v_long * inv_sp, c->wheel_fwd ),
									   b3MulSV( -f_g_mag * c->v_lat * inv_sp, c->wheel_side ) );
			vehicle_apply_force( v, grass_drag, c->contact_point );
		}

		// Rolling and digging drag of the material under the tyre (surface.c).
		if ( ( features & SIM_FEATURE_SURFACE ) != 0u && c->ground_speed > 1.0e-4f )
		{
			float f_s_mag = surface_drag( &c->surface, i, c->fz, c->ground_speed, w->slip_ratio, -dh_w[i] );
			if ( f_s_mag > 0.0f )
			{
				float inv_sp = 1.0f / c->ground_speed;
				b3Vec3 surface_force = b3Add( b3MulSV( -f_s_mag * c->v_long * inv_sp, c->wheel_fwd ),
											  b3MulSV( -f_s_mag * c->v_lat * inv_sp, c->wheel_side ) );
				vehicle_apply_force( v, surface_force, c->contact_point );
			}
		}

		// Punctured tire rolling resistance (inert when wheel_puncture == 0).
		if ( v->wheel_puncture[i] > 0.0f )
		{
			b3Vec3 flat_drag = b3MulSV( -25.0f * v->wheel_puncture[i] * c->v_long, c->wheel_fwd );
			vehicle_apply_force( v, flat_drag, c->contact_point );
		}

		if ( front )
		{
			rack += c->rack_sum * inv_n;
		}
	}

	// Slow states of track version 3, once per tick with the mean power of the
	// sub-steps: tyre layers and wear (tyre2.c), the road cell under each tyre
	// (roadstate.c).
	if ( ( features & SIM_GEN3_SLOW ) != 0u )
	{
		// Air and road of the session: the track file's, or those of version 2.
		float air_c = t->thermal_t_amb, road_c = t->thermal_t_track;
		if ( ( features & SIM_FEATURE_SURFACE ) != 0u && road != NULL && road->surface != NULL )
		{
			air_c = surface_session( road, 0u );
			road_c = surface_session( road, 1u );
		}
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			const WheelTick* c = &wt[i];
			int rolling = c->contact && v->wheels[i].in_contact;
			if ( ( features & SIM_FEATURE_TYRELIFE ) != 0u )
			{
				// As the flat spot of version 2: sliding along at speed with
				// the wheel all but standing.
				float along = b3AbsFloat( c->v_long );
				int locked = along > 8.0f && b3AbsFloat( v->wheels[i].omega ) * wr[i] < 0.10f * along;
				tyre2_life_tick( v, i, rolling, c->slide_sum * inv_n,
								 ( features & SIM_FEATURE_SURFACE ) != 0u ? c->surface.abrasion : 1.0f, locked,
								 chassis_speed );
			}
			if ( ( features & ( SIM_FEATURE_TYRE2 | SIM_FEATURE_TYRELIFE ) ) != 0u )
			{
				tyre2_tick( v, i, rolling, c->fz, c->heat_sum * inv_n, c->flex_sum * inv_n, chassis_speed, c->gamma,
							c->water_depth, air_c, road_c );
			}
			if ( ( features & ( SIM_FEATURE_ROADSTATE | SIM_FEATURE_WATER ) ) != 0u && rolling && c->have_query )
			{
				if ( !v->in_pit_lane )
				{
					roadstate_pass( road, &c->query, &c->surface, i, c->ground_speed, c->slide_sum * inv_n, v->wheels[i].t_surf );
				}
			}
		}
	}

	v->rack_torque = rack / t->ffb_steering_ratio;

	// --- Aerodynamics: ride-height/pitch/rake ground-effect map, bottoming
	// stall, yaw/roll sensitivity, induced drag & stabilizing aero sideforce ---
	{
		float v_air_fwd = b3MaxFloat( 0.0f, v_fwd );
		float v_lat_air = b3Dot( chassis_vel, side_body );
		float v_horiz2 = v_air_fwd * v_air_fwd + v_lat_air * v_lat_air;
		float sin2_beta = ( v_horiz2 > 1.0f ) ? b3ClampFloat( ( v_lat_air * v_lat_air ) / v_horiz2, 0.0f, 1.0f ) : 0.0f;
		float roll_sin =
			b3ClampFloat( 0.25f * ( ( dh_w[1] + dh_w[3] ) - ( dh_w[0] + dh_w[2] ) ) / t->track_half, -0.5f, 0.5f );
		float sin2_roll = roll_sin * roll_sin;

		float cl_front_base, cl_rear_base;
		if ( v->part_flags == 0u )
		{
			float aero_factor = 1.0f - SIM_DAMAGE_AERO_LOSS * v->damage_overall;
			cl_front_base = t->aero_cl_front * aero_factor;
			cl_rear_base = t->aero_cl_rear * aero_factor;
		}
		else
		{
			cl_front_base = vehicle_effect_aero_front( v );
			cl_rear_base = vehicle_effect_aero_rear( v );
		}
		// As the floor approaches the road the tunnels choke. Limit the
		// additional load progressively at high dynamic pressure.
		float flatten = sSmoothstep( 68.0f, 86.0f, v_air_fwd );
		cl_front_base *= 1.0f - 0.23f * flatten;
		cl_rear_base *= 1.0f - 0.20f * flatten;
		float trim = (float)v->wing;
		cl_front_base *= 1.0f + 0.028f * trim;
		cl_rear_base *= 1.0f + 0.036f * trim;
		if ( v->draft_front_aero_scale < 0.9999f )
		{
			cl_front_base *= v->draft_front_aero_scale;
		}

		float cl_f_eff, cl_r_eff, drag_c_eff;
		vehicle_aero_coeffs( dh_f, dh_r, sin2_beta, sin2_roll, cl_front_base, cl_rear_base, &cl_f_eff, &cl_r_eff,
							 &drag_c_eff );
		drag_c_eff *= 1.0f + 0.025f * trim;
		if ( v->drs_open > 0.0f )
		{
			drag_c_eff *= 1.0f - ( 1.0f - t->drs_drag ) * v->drs_open;
			cl_f_eff *= 1.0f - ( 1.0f - t->drs_front_aero ) * v->drs_open;
			cl_r_eff *= 1.0f - ( 1.0f - t->drs_rear_aero ) * v->drs_open;
		}

		if ( chassis_speed > 0.01f )
		{
			float drag_c = drag_c_eff;
			if ( v->draft_drag_scale < 0.9999f )
			{
				drag_c *= v->draft_drag_scale;
			}
			if ( v->damage_overall > 0.0f || v->part_flags != 0u )
			{
				float part_drag = 0.0f;
				// Exposed uprights and torn suspension disrupt the airflow.
				if ( v->part_flags & ( SIM_PART_WHEEL_FR | SIM_PART_WHEEL_FL | SIM_PART_WHEEL_RR | SIM_PART_WHEEL_RL ) )
				{
					part_drag += 0.12f;
				}
				if ( v->part_flags & SIM_PART_FRONT_WING_L )
				{
					part_drag += 0.04f;
				}
				if ( v->part_flags & SIM_PART_FRONT_WING_R )
				{
					part_drag += 0.04f;
				}
				if ( v->part_flags & SIM_PART_NOSE_CONE )
				{
					part_drag += 0.08f;
				}
				if ( v->part_flags & SIM_PART_SIDEPOD_L )
				{
					part_drag += 0.07f;
				}
				if ( v->part_flags & SIM_PART_SIDEPOD_R )
				{
					part_drag += 0.07f;
				}
				if ( v->part_flags & SIM_PART_ENGINE_COVER )
				{
					part_drag += 0.09f;
				}
				drag_c *= 1.0f + b3MinFloat( 0.42f, 0.22f * v->damage_overall + part_drag );
			}
			b3Vec3 drag = b3MulSV( -drag_c * chassis_speed, chassis_vel );
			sApplyForceToCenter( v, drag );
		}

		// A lifted floor loses its ground effect. Retain only the wings
		// when the car has left the road, fading out over the droop travel.
		float floor_keep = 1.0f - 0.65f * sSmoothstep( 0.025f, 0.090f, 0.5f * ( dh_f + dh_r ) );
		float v2 = v_air_fwd * v_air_fwd * floor_keep;
		b3Pos front_ax = b3Body_GetWorldPoint( chassis, ( b3Vec3 ){ 0.0f, t->hardpoint_y, t->wheelbase_half } );
		b3Pos rear_ax = b3Body_GetWorldPoint( chassis, ( b3Vec3 ){ 0.0f, t->hardpoint_y, -t->wheelbase_half } );
		vehicle_apply_force( v, b3MulSV( -cl_f_eff * v2, up ), front_ax );
		vehicle_apply_force( v, b3MulSV( -cl_r_eff * v2, up ), rear_ax );
		if ( ( features & SIM_FEATURE_RELIEF ) != 0u )
		{
			// A living road: the air under the floor damps the body's rise
			// and fall over it, axle by axle.
			for ( int axle = 0; axle < 2; ++axle )
			{
				const WheelTick* a = &wt[2 * axle];
				const WheelTick* b = a + 1;
				float keep = b3MinFloat( a->contact ? a->air_keep : 0.0f, b->contact ? b->air_keep : 0.0f );
				if ( keep > 0.0f )
				{
					b3Pos at = axle == 0 ? front_ax : rear_ax;
					b3Vec3 n = b3Normalize( b3Add( a->ground, b->ground ) );
					float w = b3Dot( b3Body_GetWorldPointVelocity( chassis, at ), n );
					vehicle_apply_force( v, b3MulSV( keep * relief_air( v_fwd, w ), n ), at );
				}
			}
		}

		// Rear-biased yaw-stabilizing aerodynamic sideforce at z = -0.65 m.
		if ( v_air_fwd > 0.5f && b3AbsFloat( v_lat_air ) > 1.0e-4f )
		{
			float fy_aero = -0.35f * v_lat_air * v_air_fwd;
			b3Pos side_cp = b3Body_GetWorldPoint( chassis, ( b3Vec3 ){ 0.0f, t->hardpoint_y, -0.65f } );
			vehicle_apply_force( v, b3MulSV( fy_aero, side_body ), side_cp );
		}
	}

	// Severe underbody crush scraping on heavy compression while moving.
	if ( v->zone_damage[SIM_ZONE_UNDERBODY] > 0.65f && chassis_speed > 2.0f )
	{
		for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
		{
			if ( v->wheels[i].compression > 0.118f )
			{
				float fs = b3ClampFloat(
					( ( v->zone_damage[SIM_ZONE_UNDERBODY] - 0.65f ) / 0.35f ) * ( chassis_speed / 22.0f ), 0.0f,
					0.75f );
				if ( fs > tick_scrape )
				{
					tick_scrape = fs;
				}
			}
		}
	}
	v->scrape_intensity = b3ClampFloat( tick_scrape, 0.0f, 1.0f );
}

float vehicle_energy( const Vehicle* v )
{
	return v->energy / kTuning.ers_capacity;
}

float vehicle_boost( const Vehicle* v )
{
	return b3MinFloat( 1.0f, v->electric_w / kTuning.ers_power );
}

void vehicle_export( const Vehicle* v, SimStateV1* state )
{
	for ( int i = 0; i < SIM_WHEEL_COUNT; ++i )
	{
		const WheelRuntime* w = &v->wheels[i];
		SimWheelStateV1* ws = &state->wheels[i];
		ws->pos[0] = w->wheel_center.x;
		ws->pos[1] = w->wheel_center.y;
		ws->pos[2] = w->wheel_center.z;
		ws->spin_angle = w->spin_angle;
		ws->steer_angle = w->steer_angle;
		ws->susp_compression = w->compression;
		ws->slip_ratio = w->slip_ratio;
		ws->slip_angle = w->slip_angle;
	}
}
