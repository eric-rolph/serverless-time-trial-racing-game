// gen3.h — the seams of track version 3 (docs/DRIVING-NEXT.md §14, package 0).
//
// Every new behaviour of the next kernel release sits behind one feature bit
// of the track file (sim.h, SIM_FEATURE_*). vehicle.c, road.c and sim.c call
// the functions below once each, always behind that bit, so a version 1 or 2
// track never reaches them and a version 3 track with every bit off drives
// like its version 2 twin. Each later package fills in its own file.
//
// Rules for every function here: fixed iteration counts, the kernel's own
// trigonometry, no allocation outside the load functions, no clock, no IO.

#ifndef SIM_GEN3_H
#define SIM_GEN3_H

#include "road.h"
#include "vehicle.h"

#ifdef __cplusplus
extern "C" {
#endif

// Which features need what from vehicle.c.
#define SIM_GEN3_ROAD ( SIM_FEATURE_SURFACE | SIM_FEATURE_ROADSTATE | SIM_FEATURE_WATER ) // keep the road query
#define SIM_GEN3_GRIP                                                                                                  \
	( SIM_FEATURE_SURFACE | SIM_FEATURE_TYRE2 | SIM_FEATURE_ROADSTATE | SIM_FEATURE_TYRELIFE | SIM_FEATURE_WATER )
#define SIM_GEN3_SLOW ( SIM_FEATURE_TYRE2 | SIM_FEATURE_TYRELIFE | SIM_FEATURE_ROADSTATE | SIM_FEATURE_WATER )

// The same FNV-1a-64 as the state hash (CONTRACTS §1.4), for the blocks a
// feature adds to it.
static inline uint64_t gen3_fnv( uint64_t h, const void* data, size_t len )
{
	const unsigned char* p = (const unsigned char*)data;
	for ( size_t i = 0; i < len; ++i )
	{
		h ^= (uint64_t)p[i];
		h *= 0x00000100000001b3ull;
	}
	return h;
}

// ---------------------------------------------------------------------------
// car2.c — live controls (built), brake migration, energy rule (package 2)
// ---------------------------------------------------------------------------

// Read the control field of this tick's flags against the last tick's and
// move one setting by one step. Called before anything in the tick reads a
// setting and before the gearbox stores the flags, so every control acts in
// the tick of its command.
void car2_command( Vehicle* v, uint32_t flags );

// Position of a control, 0 for an unknown one. SIM_CTL_BRAKE_BALANCE reads
// the same value the setup wrote.
int32_t car2_control( const Vehicle* v, uint32_t which );

// Apply the 12 setup bytes of LAPLOG 3 (CONTRACTS §3). 1 = taken, 0 = refused
// with nothing changed.
int car2_setup( Vehicle* v, const int8_t setup[12] );

// Controls back to stock. Called from the vehicle's reset.
void car2_reset( Vehicle* v );

// A rejoin keeps what the driver had set, and a command still held across it
// stays held: it does not step a second time.
void car2_rejoin( Vehicle* v, const Vehicle* before );

// The controls as part of the state hash.
uint64_t car2_hash( uint64_t h, const Vehicle* v );

// Locking of the differential in its three phases: preload (middle), power
// ramp (exit), coast ramp (entry). Changes the three values in place.
void car2_diff( const Vehicle* v, float* preload, float* power_lock, float* coast_lock );

// Package 2, behind SIM_FEATURE_CAR2 (DRIVING-NEXT §11).
//
// Brake migration: torque of each axle at full pressure (Nm per wheel) from
// the map of physics/src/car2_brake.inc, which gives the rear axle's share of
// the whole retarding force by speed, wing and wetness. `held_front` and
// `held_rear` are what slows each wheel of the axle beside its brake (Nm):
// the engine and the motor at the rear, less what the turning masses push
// on while the car slows (the wheels, and at the rear the crank). The
// front brakes follow the pedal and the map alone; the by-wire rear brakes
// fill in what gives the rear tyres their share. `shifting`: the clutch is
// open in a gear change.
void car2_brake_split( Vehicle* v, float v_fwd, float held_front, float held_rear, int shifting, float* front, float* rear );
// How fast the car is slowing (m/s², never below 0), smoothed over 25 ms.
// Once per tick, before the split.
float car2_decel( Vehicle* v, float v_fwd );
// The most the rear brakes may give. No limit: the rear wheels can lock.
float car2_rear_hold( const Vehicle* v, float v_fwd, float hold );
// Deployment and the three harvests, once per tick after the wing and the
// boost request: sets Vehicle.boost, car2_charge, car2_clip and car2_regen.
// `turn`: the car's side acceleration (m/s²), forward speed times yaw rate.
void car2_motor( Vehicle* v, float steer, float throttle, float brake, uint32_t flags, float v_fwd, float turn );
// The motor as a generator on the crank, once per sub-step. `coupled` is the
// clutch (0..1), `full` the engine's torque at an open throttle now, `keep`
// what the rear tyres' slip leaves of any engine braking.
void car2_crank( Vehicle* v, float coupled, float th_eff, float full, float omega, float keep, float dt, float* t_comb,
				 float* t_eb );
// The combined axle torque the low gears may give (Nm): more as the
// downforce comes in.
float car2_axle_limit( float limit, float v_fwd );
// The heave element of each axle: force on each of its two wheels (N) from
// the mean compression beyond the standing car's (m) and its speed (m/s).
void car2_heave( float x_front, float x_rear, float v_front, float v_rear, float* f_front, float* f_rear );
// Ride heights for the aero map (m against the standing car, < 0 = lower):
// lowered by what the softer heave element of versions 1 and 2 would have
// moved further under the same load, so the map keeps its meaning.
void car2_aero_heights( float x_front, float x_rear, float* dh_front, float* dh_rear );
// The map's rear share for this wing and speed, before balance and migration.
float car2_brake_share( int wing, float kmh, float wetness );
// The same from the map made for the tyre of version 3 (car2_brake2.inc).
float car2_brake_share2( int wing, float kmh, float wetness );

// ---------------------------------------------------------------------------
// surface.c — the surface map of the track file (package 1)
// ---------------------------------------------------------------------------

// The materials of physics/src/materials.inc, by their number in a track file.
#define MAT( ident, name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, pic, pic_s,   \
			 snd, snd_s )                                                                                              \
	SURFACE_MAT_##ident,
enum
{
#include "materials.inc"
	SURFACE_MATERIAL_COUNT
};
#undef MAT

// SRF1 format 1 is the header alone (package 0); format 2 carries the map.
// The edition names the numbers of materials.inc: a track made for another
// edition is refused, so a material can never change under a stored lap.
#define SURFACE_FORMAT 2u
#define SURFACE_EDITION 1u
#define SURFACE_MAX_BANDS 16u

// The road that changes (roadstate.c): one cell of its grid, and what lies
// under a tyre between four of them. All 0..1: see roadstate.c for what they
// are worth.
#define ROADSTATE_COLUMNS 40u // from 3 m beyond the right edge to 3 m beyond the left, a row per sample
typedef struct RoadCell
{
	float rubber;
	float loose;
	float fine;
} RoadCell;

// What the map says about the ground under one tyre. The numbers are blended
// over the width of the tread where it stands on two bands.
typedef struct SurfaceContact
{
	uint32_t material; // number of the material under the middle of the tread, 0 = bedded-in asphalt
	uint32_t param;	   // the band's own byte: the kind of a kerb
	float grip;		   // dry grip against bedded-in asphalt
	float wet_factor;  // times grip on a wet cell
	float rolling;	   // rolling drag, share of the wheel load
	float roll_v;	   // and N per m/s of patch speed
	float digging;	   // digging drag, share of a quarter of the car's weight
	float dig_v;	   // and the same per m/s
	float drive;	   // share of the tyre's driving force that moves the car, above crawling speed
	float softness;	   // scale of the tyre spring, 1 on hard ground
	float heat;		   // times the sliding power that heats the tread
	float abrasion;	   // times the rubber the same sliding wears off: the texture of the surface
	float hard;		   // share of the tread on ground that carries a water film
	float firm;		   // share on ground that holds together: the rubber's friction sets the grip there
	float line;		   // share on ground where rubber and marbles count
	float paint;	   // share on paint: wet, it loses a little more with speed
	float rubber;	   // the terms that went into the grip rule
	float loose;
	float water;
	float mu;	 // the grip rule's answer: multiplier on the tyre's friction
	float state; // its state part alone: rubber and contamination
	float limit; // how far the hub is beyond the track limit of the file (m, < 0 inside)
	uint32_t sample; // the centreline sample whose bands these are
	RoadCell cell;	 // the road state there, 0 on a track without SIM_FEATURE_ROADSTATE
} SurfaceContact;

// Bytes of the SRF1 chunk after its 8-byte header. 0 = ok, else a SIM_ERR_*.
int32_t surface_load( Road* r, uint32_t format, const unsigned char* body, uint32_t len );
void surface_free( Road* r );

// What surface_relief.c reads of the map. The material of a sample's band at
// this place across the road and the band's own byte, SURFACE_MATERIAL_COUNT
// beyond the bands; the two level bytes of a sample (0 = the file says
// nothing); the single things of the road, SURFACE_FEATURE_BYTES each.
#define SURFACE_FEATURE_BYTES 16u
#define SURFACE_FEATURE_KINDS 7u
uint32_t surface_band_at( const Road* r, uint32_t sample, float l, uint32_t* param );
void surface_relief_levels( const Road* r, uint32_t sample, uint32_t* fine, uint32_t* wave );
const unsigned char* surface_features( const Road* r, uint32_t* count );

// surface_relief.c — the living road (package 4), behind SIM_FEATURE_RELIEF:
// the unevenness of the road, laid once at load and read by road_query, the
// four kinds of kerb, and what the car itself does differently on such a road.
int32_t relief_build( Road* r );
void relief_free( Road* r );
void relief_at( const struct Relief* m, float s, float l, float* out_h, float* out_dh_ds, float* out_dh_dl );
// What a kerb adds to the ground beside the road, on top of the shape road.c
// gives it: the ribs of a rumble kerb, the hump of a sausage, the paint of a
// flat one. `i1`, `i2`, `u`: the two samples of the query's piece and the way
// between them; `over`: metres beyond the road's edge; `s`: metres along the
// road; `ds_per_world`: road.c's metric factor.
void relief_kerb( const struct Relief* m, uint32_t i1, uint32_t i2, float u, int left, float over, float s, float seg_len,
				  float ds_per_world, float sign_l, float* h, float* dh_dl, float* dh_ds );
// How far a sausage lies over the teeth of a kerb here, 0..1, with its slopes
// across and along: a sausage is round, so the teeth end under it.
float relief_smooth( const struct Relief* m, uint32_t i1, uint32_t i2, float u, int left, float over, float seg_len,
					 float ds_per_world, float sign_l, float* dw_dl, float* dw_ds );
// The kind byte of a kerb band as a tyre `over` metres beyond the road's edge
// meets it: a kerb with a sausage is plain teeth on its inner half metre.
uint32_t relief_kerb_kind( uint32_t param, float over );
// How rough the ground under a tyre is to the hand, for the fine channel of
// wheel, pad and sound: 0 on glass, 1 on bedded-in asphalt of middle age.
float relief_texture( const Road* r, uint32_t sample, float l );
// The air under the floor damps the body's rise and fall: force on an axle
// (N, along the normal of the ground under it) from the car's speed and the
// speed of the axle along that normal (m/s).
float relief_air( float v_fwd, float w );
// How much of it one wheel lets through: all of it on the road under load,
// nothing beside the road (`over`: metres beyond its edge) or in the air.
float relief_air_keep( float over, float load );
// Once per tick and wheel. `speed` of the car and `wetness` of the session
// are for the water film.
void surface_contact( const Road* r, const RoadQuery* q, int wheel, float speed, float wetness, SurfaceContact* out );
// Bedded-in asphalt inside the limit, dry: where the map does not apply.
void surface_plain( SurfaceContact* out );
// The same under the session's water film: the pit lane.
void surface_pit( float speed, float wetness, SurfaceContact* out );
// Drag of the material against the patch's motion (N): rolling by load,
// digging by the car's weight and wheel slip, and the floor in the rut.
// `lowered`: how far the body stands below its standing height at this wheel (m).
float surface_drag( const SurfaceContact* s, int wheel, float load, float speed, float slip_ratio, float lowered );
// Share of a driving force that moves the car on this ground at this patch
// speed: 1 on firm ground and at crawling speed.
float surface_drive( const SurfaceContact* s, float speed );
// SIM_SURFACE_ROAD, _KERB or _GRASS for the older output sim_tire_surface.
uint32_t surface_old_kind( const SurfaceContact* s );
// Times the rubber the same sliding wears off on this material (1 = bedded-in
// asphalt), for the tests.
float surface_material_abrasion( uint32_t material );
// Session values of the file: 0 air and 1 road temperature (deg C), 2 rubber
// and 3 dust level 0..1. Nothing reads them before packages 3, 6 and 9.
float surface_session( const Road* r, uint32_t which );

// ---------------------------------------------------------------------------
// tyre2.c — pressure, zones and layers (package 3), wear by zone (package 7)
// ---------------------------------------------------------------------------

// The dry compounds of physics/src/compounds.inc: C1 (hardest) to C5.
#define TYRE2_COMPOUNDS 5u

void tyre2_reset( Vehicle* v );
// What the circuit names: its three compounds as hard, medium, soft (1..5,
// each softer than the one before) and its minimum starting pressures in
// hundredths of a bar. 0 = refused with nothing changed. Fits a new set.
int tyre2_circuit( Vehicle* v, const uint8_t trio[3], uint32_t min_front_cbar, uint32_t min_rear_cbar );
int tyre2_circuit_ok( const uint8_t trio[3], uint32_t min_front_cbar, uint32_t min_rear_cbar );
// C2, C3, C4 and the reference pressures: a track without a TYR1 chunk.
void tyre2_circuit_default( Vehicle* v );
// Which of C1..C5 (1..5) a compound slot (SIM_COMPOUND_*) is on this circuit.
uint32_t tyre2_compound( const Vehicle* v, uint32_t slot );
// A puncture: the tyre loses `rate` of its air per second from now on (0
// stops it). 1 = taken. A new set and a reset are tight again.
int tyre2_leak( Vehicle* v, int wheel, float rate );
void tyre2_rejoin( Vehicle* v, const Vehicle* before );
uint64_t tyre2_hash( uint64_t h, const Vehicle* v );
// The two pressure bytes of the setup, in steps of 0.05 bar above the
// circuit's minimum (0..8). 1 = taken, 0 = refused: out of range, or off
// stock on a track without SIM_FEATURE_TYRE2.
int tyre2_setup( Vehicle* v, int front, int rear );
// The pressure a tyre was set to at 70 deg C (bar, gauge).
float tyre2_set_pressure( const Vehicle* v, int wheel );
// A temperature of one tyre (deg C): 0 inner, 1 middle, 2 outer zone of the
// tread, 3 tread bulk, 4 carcass, 5 gas and rim.
float tyre2_layer( const Vehicle* v, int wheel, uint32_t layer );
// Once per tick and wheel, before the sub-steps: what the fast tyre code
// reads (Vehicle.t2p) from the slow states. `speed` of the car (m/s), `load`
// of the last tick (N).
void tyre2_patch( Vehicle* v, int wheel, float speed, float load );
// After the surface map has named the ground of this tick. `firm`: share of
// the tread on ground that holds together; the friction level counts there
// alone. Then holds the state part of the grip rule at its floor:
// `surface_state` is the rubber term times what contamination leaves.
void tyre2_ground( Vehicle* v, int wheel, float surface_state, float firm );
// A new set off the blankets at the pressures of the setup: a pit stop.
void tyre2_new_set( Vehicle* v );
// Slow states, once per 400 Hz tick, with the mean sliding and flexing power
// of the four sub-steps (W). `gamma`: lean against the road (rad, + = top to
// the left); `water`: depth of a puddle under the tyre, 0..1; air and road
// temperature of the session (deg C).
void tyre2_tick( Vehicle* v, int wheel, int in_contact, float load, float slide_w, float flex_w, float speed,
				 float gamma, float water, float air_c, float road_c );

// The compound that is fitted, for tyre2_life.c: tread life against C3, how
// readily it grains, the turning point of the wear by heat (the middle of
// its window, deg C) and the blister limit of its table (deg C).
void tyre2_compound_life( const Vehicle* v, float* life, float* graining, float* turn, float* hot_turn, float* blister_from );

// ---------------------------------------------------------------------------
// tyre2_life.c — wear by zone, graining, blistering, flat spots, the carcass
// (package 7), behind SIM_FEATURE_TYRELIFE
// ---------------------------------------------------------------------------

int tyre2_life_on( const Vehicle* v );
// What sim_set_wear makes of a rate on such a track: 0, or up to 6.
float tyre2_life_factor( const Vehicle* v, float rate );
// A new set: nothing worn, nothing held.
void tyre2_life_new_set( Vehicle* v );
void tyre2_life_rejoin( Vehicle* v, const Vehicle* before );
uint64_t tyre2_life_hash( uint64_t h, const Vehicle* v );
// Once per tick and wheel, before tyre2_tick. `slide_w`: mean sliding power
// of the sub-steps (W), as it is, without the heat of the material;
// `abrasion` of the ground under the tyre (1 = bedded-in asphalt); `locked`:
// the wheel slides without turning; `speed` of the car (m/s).
void tyre2_life_tick( Vehicle* v, int wheel, int in_contact, float slide_w, float abrasion, int locked, float speed );
// For tyre2.c, per zone: the share of the grip that graining and blistering
// hold back, the grip the tread that is left gives, and the share of its
// heat capacity a worn zone keeps. All exactly "nothing lost" on a new tyre.
float tyre2_life_held( const Vehicle* v, int wheel, int zone );
float tyre2_life_tread( const Vehicle* v, int wheel, int zone );
float tyre2_life_thin( const Vehicle* v, int wheel, int zone );
// What a damaged carcass leaves of the grip, and adds to the rolling loss.
void tyre2_life_carcass( const Vehicle* v, int wheel, float* grip, float* rolling );
// sim_tire_life.
float tyre2_life_out( const Vehicle* v, int wheel, uint32_t which );

// ---------------------------------------------------------------------------
// roadstate.c — rubber, loose, fine (package 6), behind SIM_FEATURE_ROADSTATE;
// water (package 8)
// ---------------------------------------------------------------------------

int32_t roadstate_load( Road* r );
void roadstate_free( Road* r );
void roadstate_reset( Road* r );
// The slow sweep, once per tick.
void roadstate_step( Road* r, uint32_t tick );
// The state under a place on the road; `i`, `next` the samples around it.
void roadstate_under( const Road* r, const RoadQuery* q, uint32_t i, uint32_t next, float u, RoadCell* out );
// Share of a tyre covered with marbles and stones (`fine` 0) or dirt (1).
float roadstate_tyre( const Road* r, int wheel, int fine );
void roadstate_clean_tyres( Road* r ); // a new set
// One tyre passing over its cell, once per tick and wheel on the ground:
// `speed` of the patch (m/s), `slide_w` its mean sliding power (W), `tread_c`
// the temperature of its surface (deg C).
void roadstate_pass( const Road* r, const RoadQuery* q, const SurfaceContact* ground, int wheel, float speed, float slide_w,
					 float tread_c );
// Another car over `rows` rows from `row` on, its middle going from `from` to
// `to` across the road (m, + = left), its two tyres on each side sliding
// `work` joules per metre together. 1 = taken.
int32_t roadstate_rival( Road* r, uint32_t row, uint32_t rows, float from, float to, float work );
// Broken bits around the point of a heavy contact, near this row.
void roadstate_debris( Road* r, uint32_t row, b3Vec3 at, float amount );
const RoadCell* roadstate_cells( const Road* r, uint32_t* rows );
uint64_t roadstate_hash( uint64_t h, const Road* r );

// ---------------------------------------------------------------------------
// grip_combine.c — one rule for combining grip losses (DRIVING-NEXT §2)
// ---------------------------------------------------------------------------

typedef struct GripTerms
{
	float material;		// the surface, dry: 1 = bedded-in asphalt
	float wet_factor;	// the surface's own factor when the cell is fully wet
	float rubber;		// rubber on the road: 1 = the session's reference level
	float loose_road;	// shares of grip lost, 0..1: marbles and stones in the cell,
	float fine_road;	// dust, sand or mud in the cell,
	float loose_tyre;	// the same carried on the tyre
	float fine_tyre;
	float pressure;		// factors, 1 = nominal
	float camber;
	float load;
	float thermal_now;	// share lost on the temperature curve right now
	float thermal_held; // share held from graining or blistering
	float tread;		// tread-left factor
	float water;		// share lost to the water film and floating
	float wetness;		// share of the contact that is wet: 0 dry, 1 from a closed damp film on.
						// Package 8 fills it from the water depth of the cell, never as a switch.
} GripTerms;

#define GRIP_CONTAMINATION_MAX 0.10f
#define GRIP_THERMAL_MAX 0.28f
#define GRIP_LOOSE_FULL 0.035f // a cell or a tyre full of marbles [lab]
#define GRIP_FINE_FULL 0.10f   // and of dust or mud [E]
#define GRIP_RUBBER_MIN 0.955f
#define GRIP_RUBBER_MAX 1.045f
// On a wet cell the rubber term is 1 - 0.36 (gain - 1): 1.016 on a green road
// down to 0.984 on a fully rubbered one, a fall of 3.2 % (tyre lab: 3.1 to 4.0).
#define GRIP_RUBBER_WET 0.36f
// Rubber, contamination, pressure and temperature together never take more
// than this from a tyre on its surface.
#define GRIP_STATE_FLOOR 0.64f

// The two places vehicle.c asks. `legacy` is what the version 2 code worked
// out and `tyre` its tyre part alone (axle, compound, temperature, wear). On
// a track with a surface map the answer is `tyre` times the grip rule on the
// map's ground; otherwise `legacy` comes back while the packages behind the
// other bits are not built:
// the tyre's friction multiplier on this surface (packages 1, 3, 6, 7 and 8
// fill a GripTerms from their own modules and return grip_combine times the
// axle and compound factor), and the scale of the tyre spring (soft ground,
// pressure).
float gen3_grip( const Vehicle* v, const Road* r, int wheel, const RoadQuery* q, const SurfaceContact* s,
				 float legacy, float tyre );
float gen3_spring( const Vehicle* v, int wheel, const SurfaceContact* s, float legacy );

// Every term at "nothing lost".
GripTerms grip_terms_none( void );
// The state part alone: rubber, contamination, pressure, temperature.
float grip_state( const GripTerms* g );
// The whole product, as a multiplier on the tyre's friction.
float grip_combine( const GripTerms* g );

#ifdef __cplusplus
}
#endif

#endif // SIM_GEN3_H
