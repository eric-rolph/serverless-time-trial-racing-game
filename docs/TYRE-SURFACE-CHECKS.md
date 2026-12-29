# Tyre contact and pickup checks

On 2026-12-29 the stock AR-01 responded differently to the groove, outer lane
and verge at 108 km/h. Clearing visible dirt and rubber alone produced **zero
difference in all four wheel force traces**. This is a local C.1 check of mixed
surfaces and wet running. It measures the implementation, with no external
tyre reference or claim of physical calibration.

## Repeat the check

Run `node tools/tyre-surface-check.mjs new-report.json` in the shared queue
from the repository root. Allow two CPU threads and 3 GB. Each output needs a
fresh path. Compare two reports byte for byte on the same build. Inspect
`reasons` before comparing any row. Unexpected contacts, failure to reach
the requested lane, loss of load, invalid laps or speed drift fail the run.
The tool also fails on missing telemetry, changed sources or a mismatch
between the two physical traces.

* Baseline `4ad315d`, Node 26.15.0, practice `ar01.wasm` SHA-256
  `7729201e29219d8ecf7a03878e768aeca1ac95935a8777d6fc77ec3f67aa1709`.
* Deterministic [TRK1 v2 oval](../tools/straight-oval.mjs), 3 km straights,
  500 m bends, spawn at station 50. The check sets the width field to 12 m
  in a private copy. No random seed, barriers, camera or lap time.
  Layout SHA-256 `b633991e9dfd45419f840924a83bc6ffd0dc8b6f8ed6d811620aebde9db7b8f0`.
* Stock wing, bias and gearing, all zero. Medium compound, dry or full wet
  with the same setup. [Handling launch](../tools/handling-check.mjs)
  modulates throttle for wheelspin and shifts up. Enable 1× wear at target
  speed. Hold speed while steering out and optionally back to the centre.
* At 4.5 s after launch reaches target, or 7 s for a return, freeze throttle
  and command 30% steering inward for 40 ticks at 400 Hz. No brake, boost
  or shift during the step. The response is the **inward lateral force
  divided by vertical load** of the outboard front tyre, using the means
  of the last 16 ticks. It is a transient response, unsuitable as a peak
  friction estimate.
* Sample [visual pickup](../worker/public/js/surface-geometry.js) at 50 Hz.
  Each pair starts in separate WASM instances. Only the second observer
  clears its history just before the steering step. Both keep sampling.
  Compare all physical fields, including the post-launch command hash,
  start, entry and end state hashes and the hash of all 480 force values
  (40 ticks × four wheels × Fx, Fy, Fz). This does not simulate a tyre wash.

## Local result

Pairs in the table are **right / left** excursions (−X / +X). Hub order
in the JSON is FR, FL, RR, RL. Each row includes entry material and
temperature per hub, then the mean response, raw slip angle and utilization.
`grassTicks` counts prior ID 2 ticks of the outboard front. `afterClear`
shows how much material the cleared observer reacquired during the step.

| Target car offset | Dry response | Wet response | Material at step, maximum across tyres |
|---|---|---|---|
| Centre | 1.2334 / 1.2334 | 0.7545 / 0.7545 | Clean |
| Outer 4.50 m | 1.1713 / 1.1713 | 0.9104 / 0.8301 | 1.00 rubber dry, clean wet |
| Margin 5.98 m | 1.1774 / 1.1799 | 0.8674 / 0.8203 | 1.00 dirt, four road IDs |
| Verge 7.60 m | 1.0488 / 1.0134 | 0.7219 / 0.7261 | 1.00 dirt, two grass IDs |
| Return from 4.50 m | 1.2091 / 1.2091 | 0.7497 / 0.7496 | 0.71 rubber dry, clean wet |
| Return from 7.10 m | 1.2257 / 1.2258 | 0.7605 / 0.7608 | 0.40 dirt dry, 0.20 wet |

All 24 pairs passed, 16 with a nonzero visual difference at entry. Two
complete runs matched byte for byte. Entry speeds were 29.971–30.025 m/s.
Worst error through the step was 0.134 m/s (limit 1 km/h). Minimum load
was 447 N (limit 250 N). Lane error must stay within 0.40 m and entry
lateral speed within 0.50 m/s. The planned excursions can set OFF_TRACK.
No hub changed surface ID during a step.

**Between lanes**, the road, temperatures, wheel loads, residual steering
and slip history differ. Entry lateral speed reached 0.384 m/s and yaw
rate reached 0.070 rad/s. The two signs encounter different wet patches.
A small deficit after returning cannot be assigned to dirt from these
runs. **Within a pair** the same driving history isolates the display
state. Any future physical carryover model needs a separate paired test
with controlled physical contamination, temperatures, wear and replay
hashes.

## What the model retains

* [Road](../physics/src/road.c) uses a geometry-derived dry groove, an
  off-line loss, paint, raised kerbs, water and speed-dependent wet grip.
  Turf undulations enter between 0.20 and 1.35 m beyond the nominal edge.
  [Wheel contact](../physics/src/vehicle.c) reports grass past 1.35 m and
  progressively reduces shoulder traction over the next 1.65 m. ID 2 on
  the shoulder differs from the separate off-corridor grass plane.
* [Wheel state](../physics/src/vehicle.h) carries relaxed slip, tread,
  carcass and brake temperatures, wear and flat spots. `sim_tire_grip`
  exposes just the thermal multiplier (65% tread and 35% core, optimum
  82–95 °C). It omits load, slip, compound, wear and surface factors.
  The short run's maximum wear fraction was 0.00026. It cannot validate a stint.
* [Tyre shading](../worker/public/js/car.js) adds a hot grain and blister
  pattern from 108 to 124 °C. [Session marks](../worker/public/js/tyre-marks.js)
  write rubber, drying, marble and braking textures. The checked wheel
  state carries no separate grain, blister, dirt or rubber pickup amount.
  Neither those textures nor the visible pickup history feed back into
  the stock contact forces. Thermal and mechanical history still can.

## Club edge cross-check

A separate local top-down inspection of Club (`1af3d34e95b4c727`) used
seven views, 42 settled poses and 21 short dry launches. At station 187
right, the loaded front tyre crossed visible soil at +0.788 m, reporting
road ID 0, 1,497 N and 0.446 dirt. On flat paint at 217 left, +0.811 m,
it reported road ID 0, 1,610 N and zero dirt. Suppressing all pickup for
ID 0 would hide a visible soil crossing.

At station 232, both fronts in separate launches crossed the woven green
kerb apron. At +1.378 / +1.414 m (left / right), both reported ID 2,
1,855 / 1,752 N and 0.398 / 0.445 dirt on baseline `cb1cede`.

## Visual apron correction

The visual observer now samples [the rendered strip](../worker/public/js/track.js)
at each wheel using its actual triangles, interpolated lift above ground and
feathering. Where the exposed mat covers at least half the sample, loose
soil pickup and its particle and furrow triggers stop. Existing dirt still
scrubs off with motion. The test omits individual tuft noise. It preserves
recorded deposits, exported surface IDs, audio maps and vehicle inputs.

To repeat the local check, run [the apron tests](../worker/test/tyre-apron.test.js)
and the stock check above. In Club practice compare both edges at stations
232 and 505. Start the car parallel to the tangent, with the outboard front
tyre aimed 1.40 m beyond the road edge. Roll forward across the station in
dry and wet conditions. Watch each axle separately. A wheel outside the mat
can still throw stones. Compare plain 187, flat paint at 217 left, the
verge beyond paint at 320 right and the ground 2 m out at 505 left.

Local Chrome effects comparison on 2026-12-29, 22 paired launches, 50 Hz
observations above 2 m/s, vehicle hidden to inspect particle origins.

* At 232 the outboard front showed zero fresh dirt on the mat on both
  sides. The rear still emitted on exposed ground during entry.
* At held-out 505 both sides together went from 48 to zero pebble emissions
  dry and 42 to zero wet on the mat. At 2 m left the counts stayed at
  25 dry and 25 wet. Plain and flat paint controls were unchanged.
* Of 2,072 wheel observations, 388 changed fresh soil, all on the mat.
  All 518 four-wheel audio map samples and 22 terminal simulation hashes
  matched. The stock check repeated all 24 rows exactly. Only the two
  edited source hashes changed in the report.
* A second check fed the two visual observers the same moving wheel traces
  near 232 and 505, both sides, three offsets and both conditions. Of
  6,109 wheel samples above 250 N and 8 m/s, the 377 dry and 456 wet
  changes were all on the mat with ID 2. Changed samples spanned
  17.79–17.93 m/s dry and 13.84–13.92 m/s wet.

These checks isolate local presentation. They do not verify full race
rendering, listener perception, every layout or performance on target
hardware. Rerun after integration and review the tapered ends on track.
