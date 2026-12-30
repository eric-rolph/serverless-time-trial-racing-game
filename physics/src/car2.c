// car2.c — what the driver changes from the wheel while driving
// (docs/DRIVING-NEXT.md §11a), and the place for the energy rule and the
// brake migration map of package 2.
//
// A change is an input like steering: it arrives in the tick's flags, is
// written to the lap log and is replayed by the referee. Nothing here runs on
// a track without SIM_FEATURE_CONTROLS.
//
// Built now: the commands, the limits, the setup bytes, the hash, brake
// balance (through Vehicle.bias, as the setup always did) and the three
// phases of the differential. Stored and logged but without effect until
// package 2: brake migration, recovery, deployment mode.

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
	// Pressures: package 3. Until a track can ask for them they must be stock.
	if ( s[3] != 0 || s[4] != 0 )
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

// --- Package 2 ---------------------------------------------------------------

void car2_brake_split( const Vehicle* v, float v_fwd, float brake, float* front, float* rear )
{
	(void)v;
	(void)v_fwd;
	(void)brake;
	(void)front;
	(void)rear;
}

float car2_rear_hold( const Vehicle* v, float v_fwd, float hold )
{
	(void)v;
	(void)v_fwd;
	return hold;
}

void car2_motor( Vehicle* v, float steer, float throttle, float brake, uint32_t flags, float v_fwd )
{
	(void)v;
	(void)steer;
	(void)throttle;
	(void)brake;
	(void)flags;
	(void)v_fwd;
}
