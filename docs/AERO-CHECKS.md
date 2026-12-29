# Straight mode and aerodynamic damage

Run `npm test -- --maxWorkers=1 test/aero-integrity.test.js` from `worker/` with the practice kernel present. The suite uses the public simulator interface, a flat oval and the local race manager.

## Wing availability

Either missing front wing half or a missing rear wing disables straight mode. Check the part bits in `sWingAndMotor` in [vehicle.c](../physics/src/vehicle.c) and `hasDrsWings` in [ai-race.js](../worker/public/js/ai-race.js) together. Other damage can change the handling while leaving both wings available.

The tests apply a car contact while the actuator is open. The zone ID survives, but the offer, advance distance and active indicator must clear on the collision tick. The actuator still takes time to close. Holding the request cannot reopen it until service restores the wing. A separate floor drop onto a narrow support detaches just the diffuser. The drop isolates the damage path and does not represent an ordinary corner.

For an in-car check, follow a rival within one second in a dry race. Confirm that a missing wing clears the HUD arc and that the gap reply no longer offers straight mode. Listen for an interrupted instruction as the damage occurs. After service, check availability on the next eligible straight and closure under braking.

When reviewing a recorded lap, seek across a wing loss, repair and back again. The HUD and cockpit should use the part state at the displayed wheel sample, even if the actuator reading is still above half travel. A tape ending between regular samples must include its last recorded repair.

## Handling

The same impact and impulse precede each damaged and serviced pair. At 65 m/s apply 4% left steer and half throttle for 0.4 s. A nose hit should reduce yaw rate. Losing the rear wing should increase it. Service also resets tyre and brake condition, so these comparisons measure the driving outcome of the whole collision and repair. The wake check separates the straight-line benefit of lower drag from the loss of steering response when the front axle loses downforce.

A high nose angle on an uphill track alone says little about aerodynamic work. When investigating a crest or crash, log velocity relative to the body, both axle loads, ride heights and missing parts. Sum drag power at the center of mass and downforce and sideforce power at their application points, including rotation. Separate imposed poses from driven histories. The public tests above do not measure signed work or establish physical calibration.

## Sustained loads and crests

From the repository root run `node tools/aero-loads.mjs new-report.json` with a fresh
filename. Run `npm test -- --maxWorkers=1 test/aero-loads.test.js` from `worker/`
to check the geometry and sign conventions. The [tool](../tools/aero-loads.mjs)
checks the practice kernel against the published car table. Each of the 20 cases
records the road and command digests and final simulation hash. Repeating the run
on the same build should give identical JSON. Keep the three stress observations
and the near-center contact distances separate from the pass criteria.

The stock AR-01 starts from rest on a wide test oval, on medium tyres with wear
disabled. Record a straight acceleration and shift sequence at 400 Hz for each
surface. Replay those commands without adjusting for later changes in speed.
Start the intervention at the flat control's first sample 800 m before the summit.
The imposed tow sets both drag and front aero factors to 0.86. Straight mode adds
the request bit on every subsequent tick. Check the actuator separately in rain.

On kernel `7729201e`, speeds six seconds later were 79.82 m/s in clear air,
82.94 in the tow, 85.59 in straight mode and 88.18 with both. The broad hill
uses a cosine height profile with a 400 m half-span and 11.4% peak grade.
The sum of four tyre loads at the first sample reaching the summit plane fell
in all three matched comparisons.

| Commands | Flat, kN | Broad crest, kN | Speed at crest, m/s |
|---|---:|---:|---:|
| Dry | 34.70 | 31.58 | 78.71 |
| Wet | 34.56 | 31.56 | 78.18 |
| Dry, tow and straight mode | 27.70 | 23.07 | 89.37 |

The samples pair incoming motion with the last tyre substep. Weight, suspension
motion, speed and aerodynamics all affect the reading. Above 20 m/s the broad
cases reached up to 7.80° nose up, but only 1.58° positive angle to the airflow.
The latter uses the negative projection of travel direction on body up in still
air. Count both axles at or below 60 N separately from all four contact flags
being clear. Neither event occurred on the broad profiles.

The 35 m and 100 m half-spans intentionally stress unloading. The short hill
exceeds even the 0.0052/m absolute crest cap. Check the speed-dependent crest
and dip limits in [terrain.py](../trackgen/terrain.py) before comparing any
synthetic hill to a generated circuit. A separate local force probe found
positive net aero work in episodes on the 35 m profile and on the 100 m profile
with tow and straight mode together. The same 100 m hill in clear air showed
none above 20 m/s. These are stress findings. The public report cannot diagnose
the sign of work from speed or chassis pitch alone.

## Refit the car in replay

From `worker/`, run `npm test -- --maxWorkers=1 test/replay-breakage.test.js`.
The test gets a nose loss, a wet rear-wing loss and a right-front wheel
and wing loss from AR-01 contacts. It applies service immediately and
passes the saved world events through the replay handler with test meshes.
It also repeats the original damage and stages a mixed repair and loss.
The contacts and service are imposed. Pit entry and the duration of the
stop are separate checks.

In a local race replay, watch the car continuously across a repair, then
seek before and after it. The full part mask can lose bits when the crew
refits a part. Check the mesh as well as the recorded mask. The wing or
wheel must return, a second loss must still work, and track damage must
remain. Seeking must be quiet. A stop that changes no part bits cannot
be identified from these events alone.

## Engine health after a rear strike

In the cockpit, press N until the wheel shows P3 · DAMAGE. Compare ENGINE
with `Math.round(100 * (1 - sim.engineDamage()))` on the current kernel.
This is mechanical condition. Available power also depends on engine speed,
throttle, energy deployment and the engine's response to damage. The cover
on the body diagram can be missing while the engine still works.

For a repeatable check use the same rear contact as the wing test at 45 m/s.
At 13 m/s closing speed on kernel `7729201e`, the rear wing was gone
and the engine retained 87% health. At 22 m/s the cover also came off
and engine health was 75%. Check the small engine strip separately from
the rear-wing warning. Both should clear on service.

From `worker/`, run `npm test -- --maxWorkers=1 test/car-rendering.test.js -t "steering-wheel OLED"`.
The test checks the displayed text at the recorded values and at synthetic
limits. Missing or invalid engine readings supplied to the wheel show a dash.

## Damage after six seconds

Stage one dry impact, then repeat with immediate service. Hold the same controls
for six seconds. Average axle load during the last second. The nose strike
(16.5 m/s approach, part mask 199) gave 7.35 vs 12.52 kN on the front.
The rear strike (13 m/s, mask 8) gave 16.51 vs 22.16 kN on the rear.
The uncorrected damaged cars drifted 78 and 168 m laterally on this deliberately
wide road. These are whole-car outcomes at different speeds with multiple
damage and service effects.

The smaller impacts use the race [contact calculation](../worker/public/js/rival-dynamics.js)
with an imposed 5 mm overlap, 7 m/s closing speed and ±0.2 mm lateral offset.
The resulting points are ±0.1 mm from center. Both deliver about 3,136 N·s.
No part separates. Both nose cases damage the front wheels equally. Neither
rear case damages a wheel. With the same steering input the two nose cases
separate laterally by 1.41 m after one second and the rear cases by 1.52 m.
At two seconds the gaps are 6.61 and 7.54 m. The crash toe term in
[vehicle.c](../physics/src/vehicle.c) flips sign at the center and steers both
wheels on its axle. The reported toe is an absolute value.

This discontinuity is open. The tool verifies the matched inputs and contact
conditions and prints the separation so a future fix can reduce it. Sweep
both signs through zero, check outboard and single-wheel strikes and repeat
recorded collisions before accepting a new kernel. Retain the previous kernel
for archived commands and use the new simulation identity for competition.
