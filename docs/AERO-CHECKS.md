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
