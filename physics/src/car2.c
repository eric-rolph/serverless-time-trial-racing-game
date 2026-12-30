// car2.c — what the driver changes from the wheel while driving
// (docs/DRIVING-NEXT.md §11a), and the place for the energy rule and the
// brake migration map of package 2.
//
// A change is an input like steering: it arrives in the tick's flags, is
// written to the lap log and is replayed by the referee. Nothing here runs on
// a track without SIM_FEATURE_CONTROLS.
//
// On a track with SIM_FEATURE_CONTROLS: the commands, the limits, the setup
// bytes, the hash, brake balance (through Vehicle.bias, as the setup always
// did) and the three phases of the differential. Brake migration, recovery
// and deployment mode are stored and logged there too, and act on a track
// that also has SIM_FEATURE_CAR2: the second half of this file.

#include "gen3.h"

// Most each control moves from stock, in steps. Small enough that no
// combination makes the car undriveable [C].
static const int8_t kLimit[SIM_CTL_COUNT] = { 0, 4, 3, 3, 3, 3, 3, 2 };

// Differential, per step [C]: the coast ramp runs from 0.12 to 0.32 as the
// practice build's two extremes did, the power ramp from 0.25 to 0.55, the
// preload from 14 to 62 Nm.
#define CAR2_DIFF_ENTRY_STEP ( 0.10f / 3.0f )
#define CAR2_DIFF_MID_STEP 8.0f
#define CAR2_DIFF_EXIT_STEP 0.05f

int32_t car2_control( const Vehicle* v, uint32_t which )
{
	if ( which == SIM_CTL_BRAKE_BALANCE )
	{
		return v->bias;
	}
	return which > 0u && which < SIM_CTL_COUNT ? v->ctl[which] : 0;
}

static void sSet( Vehicle* v, uint32_t which, int32_t value )
{
	if ( which == SIM_CTL_BRAKE_BALANCE )
	{
		v->bias = value;
	}
	else
	{
		v->ctl[which] = (int8_t)value;
	}
}

void car2_command( Vehicle* v, uint32_t flags )
{
	uint32_t field = flags & SIM_FLAG_CTL_FIELD;
	if ( field == ( v->prev_flags & SIM_FLAG_CTL_FIELD ) )
	{
		return; // held, or nothing asked
	}
	uint32_t which = ( field & SIM_FLAG_CTL_WHICH ) >> SIM_FLAG_CTL_SHIFT;
	if ( which == 0u || which >= SIM_CTL_COUNT )
	{
		return;
	}
	int32_t value = car2_control( v, which ) + ( ( field & SIM_FLAG_CTL_DOWN ) != 0u ? -1 : 1 );
	if ( value >= -kLimit[which] && value <= kLimit[which] )
	{
		sSet( v, which, value );
	}
}

int car2_setup( Vehicle* v, const int8_t s[12] )
{
	int controls = ( v->features & SIM_FEATURE_CONTROLS ) != 0u;
	if ( s[0] < -3 || s[0] > 3 || s[1] < -4 || s[1] > 4 || s[2] < -3 || s[2] > 3 || s[11] != 0 )
	{
		return 0;
	}
	// Pressures (package 3): steps of 0.05 bar above the circuit's minimum,
	// which is stock; stock alone on a track without the tyre of version 3. Nothing is changed when any byte is refused.
	if ( s[3] < 0 || s[3] > 8 || s[4] < 0 || s[4] > 8 ||
		 ( ( s[3] != 0 || s[4] != 0 ) && ( v->features & SIM_FEATURE_TYRE2 ) == 0u ) )
	{
		return 0;
	}
	for ( uint32_t which = SIM_CTL_BRAKE_MIGRATION; which < SIM_CTL_COUNT; ++which )
	{
		int8_t value = s[3u + which];
		if ( value < -kLimit[which] || value > kLimit[which] || ( value != 0 && !controls ) )
		{
			return 0;
		}
	}
	v->wing = s[0];
	v->bias = s[1];
	v->gearing = s[2];
	tyre2_setup( v, s[3], s[4] );
	for ( uint32_t which = SIM_CTL_BRAKE_MIGRATION; which < SIM_CTL_COUNT; ++which )
	{
		v->ctl[which] = s[3u + which];
	}
	return 1;
}

void car2_reset( Vehicle* v )
{
	for ( uint32_t which = 0u; which < SIM_CTL_COUNT; ++which )
	{
		v->ctl[which] = 0;
	}
	v->car2_ramp = 0.0f;
	v->car2_charge = 0.0f;
	v->car2_clip = 0.0f;
	v->car2_regen = 0.0f;
	v->car2_v_prev = 0.0f;
	v->car2_slowing = 0.0f;
	v->car2_front = 0.0f;
}

void car2_rejoin( Vehicle* v, const Vehicle* before )
{
	for ( uint32_t which = 0u; which < SIM_CTL_COUNT; ++which )
	{
		v->ctl[which] = before->ctl[which];
	}
	// The reset cleared the last tick's flags. A command the driver is still
	// holding must not count as a new one. Only where commands are read at
	// all: version 1 and 2 tracks keep their reset as it is.
	if ( ( v->features & SIM_FEATURE_CONTROLS ) != 0u )
	{
		v->prev_flags |= before->prev_flags & SIM_FLAG_CTL_FIELD;
	}
}

uint64_t car2_hash( uint64_t h, const Vehicle* v )
{
	int8_t block[SIM_CTL_COUNT];
	for ( uint32_t which = 0u; which < SIM_CTL_COUNT; ++which )
	{
		block[which] = (int8_t)car2_control( v, which );
	}
	return gen3_fnv( h, block, sizeof( block ) );
}

void car2_diff( const Vehicle* v, float* preload, float* power_lock, float* coast_lock )
{
	// Stock leaves the three values untouched, not multiplied by one.
	if ( v->ctl[SIM_CTL_DIFF_ENTRY] != 0 )
	{
		*coast_lock += CAR2_DIFF_ENTRY_STEP * (float)v->ctl[SIM_CTL_DIFF_ENTRY];
	}
	if ( v->ctl[SIM_CTL_DIFF_MID] != 0 )
	{
		*preload += CAR2_DIFF_MID_STEP * (float)v->ctl[SIM_CTL_DIFF_MID];
	}
	if ( v->ctl[SIM_CTL_DIFF_EXIT] != 0 )
	{
		*power_lock += CAR2_DIFF_EXIT_STEP * (float)v->ctl[SIM_CTL_DIFF_EXIT];
	}
}

// --- Package 2: the car ------------------------------------------------------
//
// Nothing below runs on a track without SIM_FEATURE_CAR2. Labels as in the
// plan: [S] from a source, [E] estimate, [C] choice.

// Deployment map at full throttle without the button: electric power (kW) by
// speed [E, fitted to the medians of the real 2026 laps, DRIVING-NEXT §11].
#define CAR2_MAP_POINTS 8
static const float kMapKmh[CAR2_MAP_POINTS] = { 0.0f, 165.0f, 187.0f, 212.0f, 237.0f, 262.0f, 290.0f, 310.0f };
static const float kMapKw[CAR2_MAP_POINTS] = { 350.0f, 350.0f, 300.0f, 170.0f, 115.0f, 95.0f, 40.0f, 0.0f };
// Deployment mode, -2..+2: how much of the map is asked for [C].
static const float kDeploy[5] = { 0.50f, 0.75f, 1.00f, 1.20f, 1.40f };

#define CAR2_RAMP_IN 0.4f		 // s from nothing to the whole map [C]
#define CAR2_RAMP_OUT 0.1f		 // s to take it away again [C]
#define CAR2_HOLD_TURN 6.0f		 // steering share times m/s from which the map is withheld (the client's rule)
#define CAR2_HOLD_SLIP 0.10f	 // and the rear slip
#ifndef CAR2_SIDE_LO
#define CAR2_SIDE_LO 0.35f		 // side force over load of the tyres from which the map is cut back [C]
#define CAR2_SIDE_HI 0.85f		 // and at which nothing of it is left
#define CAR2_SPIN_LO 0.05f		 // rear slip from which it is cut back, to nothing at CAR2_HOLD_SLIP [C]
#endif
#define CAR2_MASS 800.0f
#define CAR2_PEDAL_LO 0.85f		 // the map comes in over the last part of the pedal [C]
// 0.60 and 0.30 until the map was withheld in corners and the rear brakes
// harvested more: the store then stood higher and was still falling by 3 to
// 5 % in the third lap. With these it settles within three laps (§11).
#define CAR2_FADE_FULL 0.70f	 // the map is whole above this share of the store [C]
#define CAR2_FADE_NONE 0.40f	 // and gone at this one: the rest is the button's
#define CAR2_CHARGE_W 120000.0f	 // most the engine gives to the store at part throttle [C]
#define CAR2_CLIP_W 100000.0f	 // most it gives at full throttle at the end of a straight [C]
#define CAR2_CLIP_LO 310.0f		 // km/h: where that begins, the end of the map,
#define CAR2_CLIP_HI 320.0f		 // and where it is whole
#define CAR2_CLIP_STORE 0.60f	 // only while the store is below this share
#define CAR2_REGEN_NM 25.0f		 // per step of the recovery control: Nm at the crank off the throttle [C]
#define CAR2_REGEN_W 20000.0f	 // and its ceiling in W
#define CAR2_MIGRATION_STEP 0.004f // rear share per step of the migration control, at a released pedal [C]
#define CAR2_DT ( 1.0f / 400.0f )

static float sClamp01( float x )
{
	return x < 0.0f ? 0.0f : ( x > 1.0f ? 1.0f : x );
}

static float sAbs( float x )
{
	return x < 0.0f ? -x : x;
}

static float sMin( float a, float b )
{
	return a < b ? a : b;
}

static float sMapKw( float kmh )
{
	for ( int i = 1; i < CAR2_MAP_POINTS; ++i )
	{
		if ( kmh < kMapKmh[i] )
		{
			float u = ( kmh - kMapKmh[i - 1] ) / ( kMapKmh[i] - kMapKmh[i - 1] );
			return kMapKw[i - 1] + u * ( kMapKw[i] - kMapKw[i - 1] );
		}
	}
	return 0.0f;
}

// Rear share of the whole retarding force, by wing and speed, on a dry road
// and on a soaked one.
#define CAR2_BRAKE_SPEEDS 8
#define CAR2_BRAKE_STEP 40.0f // km/h between the columns, the first at 40
static const float kBrakeShare[2][7][CAR2_BRAKE_SPEEDS] = {
#include "car2_brake.inc"
};
// The same for a track that also has the tyre of version 3: it holds more,
// so more load moves forward in a stop and the rear axle's share is smaller.
static const float kBrakeShare2[2][7][CAR2_BRAKE_SPEEDS] = {
#include "car2_brake2.inc"
};

static float sShareRow( const float* row, float kmh )
{
	float x = ( kmh - CAR2_BRAKE_STEP ) / CAR2_BRAKE_STEP;
	if ( x <= 0.0f )
	{
		return row[0];
	}
	if ( x >= (float)( CAR2_BRAKE_SPEEDS - 1 ) )
	{
		return row[CAR2_BRAKE_SPEEDS - 1];
	}
	int i = (int)x;
	return row[i] + ( x - (float)i ) * ( row[i + 1] - row[i] );
}

float car2_brake_share2( int wing, float kmh, float wetness )
{
	int row = wing < -3 ? 0 : ( wing > 3 ? 6 : wing + 3 );
	float dry = sShareRow( kBrakeShare2[0][row], kmh );
	return wetness > 0.0f ? dry + sClamp01( wetness ) * ( sShareRow( kBrakeShare2[1][row], kmh ) - dry ) : dry;
}

float car2_brake_share( int wing, float kmh, float wetness )
{
	int row = wing < -3 ? 0 : ( wing > 3 ? 6 : wing + 3 );
	float dry = sShareRow( kBrakeShare[0][row], kmh );
	// A wet road holds less, so less load moves forward and the rear axle
	// can do more: the same sum as the dry map, with the wet tyre's friction.
	return wetness > 0.0f ? dry + sClamp01( wetness ) * ( sShareRow( kBrakeShare[1][row], kmh ) - dry ) : dry;
}

// While a shift has the clutch open the rear wheels are free of the crank,
// which is worth three to five wheels in the low gears: they then lock as
// quickly as the fronts, and the body's bounce on its tyres takes up to a
// quarter of the rear axle's load away for a moment. The rear brakes give
// this much of their share until the gear is in [C, set by test_car2: with
// the whole share a downshift near 100 km/h took the rears first under a
// rising pedal; 0.75 held too, and cost 2 to 4 % of a stop from 150 km/h
// and above, where the car is between gears for half the time].
#ifndef CAR2_SHIFT_SHARE
#define CAR2_SHIFT_SHARE 0.90f
#endif
#define CAR2_SLOWING_TAU 0.025f // s [C]
#define CAR2_SLOWING_MAX 70.0f	// m/s²: more than any stop, less than a wall

float car2_decel( Vehicle* v, float v_fwd )
{
	float now = ( v->car2_v_prev - v_fwd ) / CAR2_DT;
	v->car2_v_prev = v_fwd;
	// A car driving backwards or one put down at speed after a reset is not braking.
	now = v_fwd <= 0.0f || now < 0.0f ? 0.0f : ( now > CAR2_SLOWING_MAX ? CAR2_SLOWING_MAX : now );
	v->car2_slowing += ( CAR2_DT / ( CAR2_SLOWING_TAU + CAR2_DT ) ) * ( now - v->car2_slowing );
	return v->car2_slowing;
}

void car2_brake_split( Vehicle* v, float v_fwd, float held_front, float held_rear, int shifting, float* front, float* rear )
{
	float total = *front + *rear;
	float share = ( v->features & SIM_FEATURE_TYRE2 ) != 0u ? car2_brake_share2( v->wing, 3.6f * sAbs( v_fwd ), v->wetness )
															: car2_brake_share( v->wing, 3.6f * sAbs( v_fwd ), v->wetness );
	float pressure = v->brake_pressure;
	// Balance: a point of front share per step, as the setup always meant it.
	// Migration: toward the rear (+) or the front (-) as the pedal comes off.
	share -= 0.01f * (float)v->bias;
	share += CAR2_MIGRATION_STEP * (float)v->ctl[SIM_CTL_BRAKE_MIGRATION] * ( 1.0f - sClamp01( pressure ) );
	share = share < 0.05f ? 0.05f : ( share > 0.80f ? 0.80f : share );
	// The pedal works the front brakes alone, as on the real cars: their
	// torque follows the foot and the slow map and nothing else. A front axle
	// that took over whatever the rear gave up would jump with every shift.
	float f = ( 1.0f - share ) * total;
	// The by-wire rear brakes then fill in what makes the rear tyres give
	// `share` of all that slows the car, with the bite the pads of each axle
	// have at their temperature now:
	// p x rear x bite_r + held_r = share / ( 1 - share ) x ( p x front x bite_f + held_f ).
	float bite_f = 0.5f * ( vehicle_brake_pad_bite( v->wheels[0].t_brake ) + vehicle_brake_pad_bite( v->wheels[1].t_brake ) );
	float bite_r = 0.5f * ( vehicle_brake_pad_bite( v->wheels[2].t_brake ) + vehicle_brake_pad_bite( v->wheels[3].t_brake ) );
	float p = pressure > 0.05f ? pressure : 0.05f;
	float rear_share = shifting ? CAR2_SHIFT_SHARE * share : share;
	float r = ( rear_share / ( 1.0f - rear_share ) * ( p * f * bite_f + held_front ) - held_rear ) / ( p * bite_r );
	*rear = r < 0.0f ? 0.0f : ( r > total ? total : r );
	*front = f;
	v->car2_front = f;
}

float car2_rear_hold( const Vehicle* v, float v_fwd, float hold )
{
	(void)v;
	(void)v_fwd;
	(void)hold;
	return 1.0e9f;
}

void car2_motor( Vehicle* v, float steer, float throttle, float brake, uint32_t flags, float v_fwd, float turn )
{
	float kmh = 3.6f * v_fwd;
	float store = vehicle_energy( v );
	int button = ( flags & SIM_FLAG_BOOST ) != 0u;
	int rolling = v->gear > 0 && v_fwd > 50.0f / 3.6f;
	v->car2_charge = 0.0f;
	v->car2_clip = 0.0f;
	v->car2_regen = 0.0f;

	// The map: let in while the car is straight enough and the rear tyres
	// hold, taken away quickly when not.
	float slip = v->wheels[2].sigma_x_rel > v->wheels[3].sigma_x_rel ? v->wheels[2].sigma_x_rel : v->wheels[3].sigma_x_rel;
	int free = sAbs( steer ) * v_fwd < CAR2_HOLD_TURN && slip < CAR2_HOLD_SLIP && throttle > CAR2_PEDAL_LO && brake <= 0.02f &&
			   rolling && !button;
	// And only as far as the rear tyres have room for it. They give up the
	// map step by step as the corner takes their grip (`turn`: the car's
	// side acceleration, set against the load on all four tyres) and as
	// they begin to spin, so that a throttle floored out of a slow corner
	// gets the push as the car straightens and as the tyres take it.
	float load = v->wheels[0].load + v->wheels[1].load + v->wheels[2].load + v->wheels[3].load;
	float side = CAR2_MASS * sAbs( turn ) / ( load > 2000.0f ? load : 2000.0f );
	float u = sClamp01( ( side - CAR2_SIDE_LO ) / ( CAR2_SIDE_HI - CAR2_SIDE_LO ) );
	float w = sClamp01( ( slip - CAR2_SPIN_LO ) / ( CAR2_HOLD_SLIP - CAR2_SPIN_LO ) );
	float room = free ? ( 1.0f - u * u * ( 3.0f - 2.0f * u ) ) * ( 1.0f - w * w * ( 3.0f - 2.0f * w ) ) : 0.0f;
	if ( v->car2_ramp < room )
	{
		v->car2_ramp = sMin( room, v->car2_ramp + CAR2_DT / CAR2_RAMP_IN );
	}
	else
	{
		float down = v->car2_ramp - CAR2_DT / CAR2_RAMP_OUT;
		v->car2_ramp = down > room ? down : room;
	}
	if ( button )
	{
		// The button: the rule's whole envelope, set by the caller, and no
		// harvest beside it.
		return;
	}
	if ( v->car2_ramp > 0.0f && rolling && brake <= 0.02f && v->energy > 0.0f )
	{
		float pedal = sClamp01( ( throttle - CAR2_PEDAL_LO ) / ( 1.0f - CAR2_PEDAL_LO ) );
		float fade = sClamp01( ( store - CAR2_FADE_NONE ) / ( CAR2_FADE_FULL - CAR2_FADE_NONE ) );
		float kw = sMapKw( kmh ) * kDeploy[v->ctl[SIM_CTL_DEPLOY] + 2];
		// Never more than the rule's envelope, which the button gives.
		float rule = sMin( 350.0f, sMin( 1800.0f - 5.0f * kmh, 6900.0f - 20.0f * kmh ) );
		kw = sMin( kw, rule );
		v->boost = kw > 0.0f ? 1000.0f * kw * v->car2_ramp * pedal * fade : 0.0f;
	}
	if ( !rolling )
	{
		return;
	}
	// Part throttle: the engine runs fuller than the foot asks and the motor
	// takes the difference. The wheels get what the foot asked for.
	if ( throttle > 0.15f && throttle < 0.85f )
	{
		float u = throttle < 0.30f ? ( throttle - 0.15f ) / 0.15f : ( throttle > 0.70f ? ( 0.85f - throttle ) / 0.15f : 1.0f );
		v->car2_charge = CAR2_CHARGE_W * u;
	}
	// End of a straight at full throttle: the engine feeds the store and the
	// car stops gaining speed, while the store is low.
	if ( throttle > 0.98f && kmh > CAR2_CLIP_LO && store < CAR2_CLIP_STORE )
	{
		v->car2_clip = CAR2_CLIP_W * sClamp01( ( kmh - CAR2_CLIP_LO ) / ( CAR2_CLIP_HI - CAR2_CLIP_LO ) ) *
					   sClamp01( ( CAR2_CLIP_STORE - store ) / 0.05f );
	}
	// Off the throttle the motor holds the car back, as hard as the recovery
	// control says, and gives way to the brake pedal: under braking the
	// harvest of the rear brakes takes over.
	int level = 3 + v->ctl[SIM_CTL_RECOVERY];
	if ( level > 0 && throttle < 0.10f )
	{
		float omega = v->engine_omega > 1.0f ? v->engine_omega : 1.0f;
		float lift = ( 1.0f - throttle / 0.10f ) * ( 1.0f - sClamp01( v->brake_pressure / 0.20f ) );
		v->car2_regen = lift * sMin( CAR2_REGEN_NM * (float)level, CAR2_REGEN_W * (float)level / omega );
	}
}

void car2_crank( Vehicle* v, float coupled, float th_eff, float full, float omega, float keep, float dt, float* t_comb,
				 float* t_eb )
{
	if ( v->car2_charge > 0.0f )
	{
		float spare = full * ( 1.0f - th_eff );
		float watts = sMin( v->car2_charge, spare * omega );
		if ( watts > 0.0f )
		{
			vehicle_store( v, watts * dt );
		}
	}
	if ( v->car2_clip > 0.0f && *t_comb > 0.0f )
	{
		float torque = sMin( v->car2_clip / omega, 0.5f * *t_comb );
		*t_comb -= vehicle_store( v, torque * omega * dt ) / ( omega * dt );
	}
	if ( v->car2_regen > 0.0f )
	{
		float torque = coupled * keep * v->car2_regen;
		*t_eb -= vehicle_store( v, torque * omega * dt ) / ( omega * dt );
	}
}

// The open-loop torque limit of the lower gears is set for the grip of a
// slow car. From 120 km/h the wings press the rear tyres down and the limit
// rises with them, to a fifth more at 180 km/h [C, set so that third and
// fourth gear reach the real cars' acceleration at 150 to 175 km/h].
#define CAR2_LIMIT_GAIN 0.20f
#define CAR2_LIMIT_LO ( 120.0f / 3.6f )
#define CAR2_LIMIT_HI ( 180.0f / 3.6f )

float car2_axle_limit( float limit, float v_fwd )
{
	float u = sClamp01( ( v_fwd - CAR2_LIMIT_LO ) / ( CAR2_LIMIT_HI - CAR2_LIMIT_LO ) );
	return limit * ( 1.0f + CAR2_LIMIT_GAIN * u * u * ( 3.0f - 2.0f * u ) );
}

// Heave element [C, DRIVING-NEXT §11]: a spring per wheel of the axle on
// the mean compression beyond the standing car's, with no gap, a damper on
// the mean speed, and a stop well beyond what the wings press the car down
// to (15 mm front, 23 mm rear at 280 km/h), for crests and kerbs taken with
// both wheels. Versions 1 and 2 have 145 and 185 kN/m behind a gap of 10 mm.
// Stiffer springs than these hold the platform a few millimetres higher and
// make the wheel loads ripple on the plain road: 400 kN/m gave 13 to 16 %
// where version 2 has 7 %, because little of the motion is left for the
// dampers and the tyres themselves have next to no damping.
#define CAR2_HEAVE_K_FRONT 280000.0f
#define CAR2_HEAVE_K_REAR 310000.0f
#define CAR2_HEAVE_STOP_FRONT 0.022f
#define CAR2_HEAVE_STOP_REAR 0.030f
#define CAR2_HEAVE_STOP_K 600000.0f
#define CAR2_HEAVE_C_FRONT 4500.0f
#define CAR2_HEAVE_C_REAR 5500.0f

static float sHeave( float x, float speed, float k, float stop, float c )
{
	float f = c * speed;
	if ( x > 0.0f )
	{
		f += k * x;
		if ( x > stop )
		{
			f += CAR2_HEAVE_STOP_K * ( x - stop );
		}
	}
	return f;
}

void car2_heave( float x_front, float x_rear, float v_front, float v_rear, float* f_front, float* f_rear )
{
	*f_front = sHeave( x_front, v_front, CAR2_HEAVE_K_FRONT, CAR2_HEAVE_STOP_FRONT, CAR2_HEAVE_C_FRONT );
	*f_rear = sHeave( x_rear, v_rear, CAR2_HEAVE_K_REAR, CAR2_HEAVE_STOP_REAR, CAR2_HEAVE_C_REAR );
}

// The element of versions 1 and 2, for the aero map alone: corner spring and
// heave spring per wheel (N/m) and the gap before the heave spring took load
// (vehicle.c, kTuning). The map of ride height against downforce was made
// with that element; a platform that moves a third as far would otherwise
// lose the ground effect the map gives a lower car.
#define CAR2_OLD_GAP 0.010f
#define CAR2_SPRING_FRONT 40000.0f
#define CAR2_SPRING_REAR 46000.0f
#define CAR2_OLD_HEAVE_FRONT 145000.0f
#define CAR2_OLD_HEAVE_REAR 185000.0f

static float sOldTravel( float x, float spring, float heave, float stop, float old_heave )
{
	if ( x <= 0.0f )
	{
		return x;
	}
	float load = ( spring + heave ) * x + ( x > stop ? CAR2_HEAVE_STOP_K * ( x - stop ) : 0.0f );
	float soft = spring * CAR2_OLD_GAP;
	return load < soft ? load / spring : CAR2_OLD_GAP + ( load - soft ) / ( spring + old_heave );
}

void car2_aero_heights( float x_front, float x_rear, float* dh_front, float* dh_rear )
{
	*dh_front -= sOldTravel( x_front, CAR2_SPRING_FRONT, CAR2_HEAVE_K_FRONT, CAR2_HEAVE_STOP_FRONT, CAR2_OLD_HEAVE_FRONT ) - x_front;
	*dh_rear -= sOldTravel( x_rear, CAR2_SPRING_REAR, CAR2_HEAVE_K_REAR, CAR2_HEAVE_STOP_REAR, CAR2_OLD_HEAVE_REAR ) - x_rear;
}
