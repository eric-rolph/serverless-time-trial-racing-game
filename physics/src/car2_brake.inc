// car2_brake.inc — rear axle's share of the whole retarding force, by wing
// setting (rows, -3 to +3) and speed (columns, 40 to 320 km/h in steps of 40).
// Written by physics/tests/brake_envelope.c from the loads on the axles of the
// coasting car: the rear axle's part of what the tyres hold in a stop at the
// limit, less a margin of 7 % of the rear axle's grip so that the fronts
// lock first. The column for 320 km/h repeats 280. Do not edit by hand; run
// the program again when the car changes.
	{ 0.2916f, 0.3085f, 0.3345f, 0.3645f, 0.3908f, 0.4057f, 0.4177f, 0.4177f },
	{ 0.2906f, 0.3091f, 0.3362f, 0.3670f, 0.3928f, 0.4086f, 0.4223f, 0.4223f },
	{ 0.2909f, 0.3101f, 0.3380f, 0.3693f, 0.3953f, 0.4106f, 0.4274f, 0.4274f },
	{ 0.2914f, 0.3117f, 0.3399f, 0.3737f, 0.3966f, 0.4130f, 0.4316f, 0.4316f },
	{ 0.2918f, 0.3130f, 0.3428f, 0.3760f, 0.3986f, 0.4160f, 0.4381f, 0.4381f },
	{ 0.2921f, 0.3145f, 0.3446f, 0.3794f, 0.4000f, 0.4195f, 0.4420f, 0.4420f },
	{ 0.2925f, 0.3156f, 0.3474f, 0.3822f, 0.4016f, 0.4233f, 0.4459f, 0.4459f },
