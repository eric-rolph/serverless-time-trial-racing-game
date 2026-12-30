// car2_brake2.inc — rear axle's share of the whole retarding force with the tyre of version 3, by wing
// setting (rows, -3 to +3) and speed (columns, 40 to 320 km/h in steps of 40):
// seven rows for a dry road, then seven for a soaked one.
// Written by physics/tests/brake_envelope.c from the loads on the axles of the
// coasting car: the rear axle's part of what the tyres hold in a stop at the
// limit, less a margin of 11 % of the rear axle's grip so that the fronts
// lock first. The column for 320 km/h repeats 280. Do not edit by hand; run
// the program again when the car changes.
{ // dry
	{ 0.2323f, 0.2544f, 0.2887f, 0.3295f, 0.3732f, 0.4017f, 0.4188f, 0.4188f },
	{ 0.2327f, 0.2558f, 0.2913f, 0.3344f, 0.3768f, 0.4048f, 0.4233f, 0.4233f },
	{ 0.2332f, 0.2572f, 0.2947f, 0.3392f, 0.3804f, 0.4082f, 0.4290f, 0.4290f },
	{ 0.2337f, 0.2590f, 0.2973f, 0.3420f, 0.3835f, 0.4116f, 0.4348f, 0.4348f },
	{ 0.2341f, 0.2603f, 0.3004f, 0.3472f, 0.3862f, 0.4151f, 0.4392f, 0.4392f },
	{ 0.2345f, 0.2619f, 0.3022f, 0.3496f, 0.3888f, 0.4187f, 0.4452f, 0.4452f },
	{ 0.2350f, 0.2635f, 0.3044f, 0.3549f, 0.3918f, 0.4226f, 0.4495f, 0.4495f },
},
{ // soaked
	{ 0.3215f, 0.3391f, 0.3658f, 0.3952f, 0.4238f, 0.4397f, 0.4508f, 0.4508f },
	{ 0.3219f, 0.3403f, 0.3678f, 0.3990f, 0.4261f, 0.4417f, 0.4537f, 0.4537f },
	{ 0.3223f, 0.3415f, 0.3707f, 0.4026f, 0.4285f, 0.4440f, 0.4580f, 0.4580f },
	{ 0.3227f, 0.3430f, 0.3728f, 0.4046f, 0.4306f, 0.4463f, 0.4620f, 0.4620f },
	{ 0.3230f, 0.3442f, 0.3753f, 0.4087f, 0.4323f, 0.4487f, 0.4648f, 0.4648f },
	{ 0.3234f, 0.3455f, 0.3766f, 0.4103f, 0.4338f, 0.4512f, 0.4692f, 0.4692f },
	{ 0.3238f, 0.3469f, 0.3783f, 0.4143f, 0.4356f, 0.4538f, 0.4723f, 0.4723f },
},
