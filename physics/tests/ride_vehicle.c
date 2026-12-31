// ride_vehicle.c — the car for test_ride.c: vehicle.c itself, with its one
// call to relief_air() led through the test, which can switch the force off
// and watch what it does.
#include "gen3.h"

float ride_air( float v_fwd, float w );
#define relief_air ride_air
#include "../src/vehicle.c"
