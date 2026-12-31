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
	{ 0.2337f, 0.2590f, 0.2974f, 0.3420f, 0.3835f, 0.4116f, 0.4348f, 0.4348f },
	{ 0.2341f, 0.2603f, 0.3004f, 0.3472f, 0.3861f, 0.4151f, 0.4392f, 0.4392f },
	{ 0.2345f, 0.2619f, 0.3022f, 0.3496f, 0.3888f, 0.4187f, 0.4452f, 0.4452f },
	{ 0.2350f, 0.2636f, 0.3044f, 0.3549f, 0.3918f, 0.4226f, 0.4496f, 0.4496f },
},
{ // soaked
	{ 0.3796f, 0.3943f, 0.4161f, 0.4381f, 0.4569f, 0.4645f, 0.4717f, 0.4717f },
	{ 0.3799f, 0.3954f, 0.4178f, 0.4413f, 0.4584f, 0.4658f, 0.4736f, 0.4736f },
	{ 0.3803f, 0.3965f, 0.4204f, 0.4442f, 0.4600f, 0.4674f, 0.4770f, 0.4770f },
	{ 0.3807f, 0.3978f, 0.4221f, 0.4456f, 0.4615f, 0.4690f, 0.4799f, 0.4799f },
	{ 0.3810f, 0.3988f, 0.4243f, 0.4490f, 0.4626f, 0.4707f, 0.4816f, 0.4816f },
	{ 0.3814f, 0.4000f, 0.4253f, 0.4500f, 0.4633f, 0.4724f, 0.4850f, 0.4850f },
	{ 0.3817f, 0.4013f, 0.4266f, 0.4533f, 0.4643f, 0.4743f, 0.4868f, 0.4868f },
},
