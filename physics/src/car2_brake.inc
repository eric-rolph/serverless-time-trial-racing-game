// car2_brake.inc — rear axle's share of the whole retarding force, by wing
// setting (rows, -3 to +3) and speed (columns, 40 to 320 km/h in steps of 40):
// seven rows for a dry road, then seven for a soaked one.
// Written by physics/tests/brake_envelope.c from the loads on the axles of the
// coasting car: the rear axle's part of what the tyres hold in a stop at the
// limit, less a margin of 11 % of the rear axle's grip so that the fronts
// lock first. The column for 320 km/h repeats 280. Do not edit by hand; run
// the program again when the car changes.
{ // dry
	{ 0.3103f, 0.3259f, 0.3497f, 0.3766f, 0.3991f, 0.4111f, 0.4217f, 0.4217f },
	{ 0.3093f, 0.3264f, 0.3513f, 0.3788f, 0.4009f, 0.4136f, 0.4259f, 0.4259f },
	{ 0.3096f, 0.3273f, 0.3529f, 0.3809f, 0.4030f, 0.4154f, 0.4306f, 0.4306f },
	{ 0.3100f, 0.3289f, 0.3547f, 0.3850f, 0.4041f, 0.4175f, 0.4343f, 0.4343f },
	{ 0.3104f, 0.3301f, 0.3573f, 0.3870f, 0.4058f, 0.4203f, 0.4404f, 0.4404f },
	{ 0.3108f, 0.3315f, 0.3591f, 0.3902f, 0.4070f, 0.4234f, 0.4439f, 0.4439f },
	{ 0.3111f, 0.3326f, 0.3617f, 0.3927f, 0.4084f, 0.4269f, 0.4475f, 0.4475f },
},
{ // soaked
	{ 0.3795f, 0.3926f, 0.4120f, 0.4323f, 0.4462f, 0.4511f, 0.4585f, 0.4585f },
	{ 0.3785f, 0.3930f, 0.4133f, 0.4339f, 0.4473f, 0.4529f, 0.4619f, 0.4619f },
	{ 0.3788f, 0.3938f, 0.4147f, 0.4355f, 0.4486f, 0.4541f, 0.4655f, 0.4655f },
	{ 0.3792f, 0.3952f, 0.4161f, 0.4389f, 0.4492f, 0.4556f, 0.4682f, 0.4682f },
	{ 0.3795f, 0.3963f, 0.4185f, 0.4405f, 0.4504f, 0.4578f, 0.4733f, 0.4733f },
	{ 0.3799f, 0.3976f, 0.4199f, 0.4430f, 0.4510f, 0.4602f, 0.4759f, 0.4759f },
	{ 0.3802f, 0.3986f, 0.4222f, 0.4449f, 0.4518f, 0.4630f, 0.4787f, 0.4787f },
},
