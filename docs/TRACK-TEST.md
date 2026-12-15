# AR-01 track test

The comparison baseline is `bda8ecf`. Use the physics binary with SHA-256 `f18c179a439113e30cdb73a8cfdda763bd4b62d0194bddd0a6ff04838cd4d464` for the revised results. The browser, offline package and local referee used identical bytes.

## Stopping on the Summit Crest grid straight

`node tools/vehicle_benchmark.mjs` resets tire temperatures, settles the car for a second, accelerates at full throttle, shifts at 7,000 rpm and brakes from 100 km/h to at most 1 km/h. Add `--wet` to run the wet series. Inputs are unassisted with zero steer. Distances are horizontal, on a slight uphill grade. The car reached 100 km/h in 5.180 s dry and 6.530 s wet, so the brake application position differs between surfaces. Every run matched when repeated.

| Brake input | Dry | Wet |
|---:|---:|---:|
| 50% | 51.81 m | 57.07 m |
| 60% | 44.01 m | 53.48 m |
| 70% | 40.99 m | 50.42 m |
| 80% | 39.04 m | **49.73 m** |
| 90% | **37.41 m** | 50.29 m |
| 100% | 37.95 m | 50.32 m |

The shortest sampled stops were at 90% dry and 80% wet. Those inputs are specific to this maneuver. A separate, level [lock-release test](TIRE-MODEL.md) at 10 m/s measured right-front speed overshoot of 140.59% before the change and 3.14% after it. Recovery to within 4% slip fell from 382.5 ms to 20 ms.

## Reference standard

The [iRacing discussion of tire testing](https://www.iracing.com/the-sticking-points-in-modeling-tires/) identifies load, slip and thermal state as coupled variables. Native tests exercise 5,400 combined braking and turning vectors and 45 free-wheel stability cases. The AR-01 uses a 16-element brush model and two thermal nodes. There is no inflation pressure, tire wear or resolved carcass geometry.

The [iRacing rain guide](https://support.iracing.com/support/solutions/articles/31000172636-rain-q-a) describes why a polished line loses grip. The [APEX surface model](ROAD-SURFACE.md#7-wet-practice) estimates this effect from track geometry. It uses fixed water locations. The [iRacing weather system](https://support.iracing.com/support/solutions/articles/31000172630-2024-season-2-release-notes-2024-03-05-01-) also accounts for moving water and drying. APEX has neither process. No matched car, track, tire or physical steering torque data were available to establish agreement with another simulator.

## Visual and replay checks

The browser test matrix covers three circuits, four camera and screen pairs, two rendering pipelines and five conditions. The 120 checks verify the selected condition, depth buffer dimensions, light counts, color variation, render target restoration and WebGL and console health. Review screenshots separately for image quality, legibility and cockpit sightlines.

Short headless Chrome runs used an RTX 5090 at 1600 × 900 with hardware acceleration. Each sample covered 180 animation frame intervals after warm-up during a turn eight chase replay.

| Condition | Baseline p95 interval | Revised p95 interval |
|---|---:|---:|
| Golden hour | 6.5 ms | 6.9 ms |
| Rain | 6.7 ms | 7.7 ms |
| Night | — | 7.1 ms |

Average throughput was close to the 165 Hz display rate in each run. Rain previously changed only the visuals. The wet guide now uses different controls and speeds. These samples include browser scheduling, and do not predict sustained performance on other hardware.

All 35 corners on each surface finished on the expected simulation tick from a fresh, warmed instance. The practice suite rejects a wet log under the dry rule. A signed dry lap ran through the local referee and returned as a playable ghost. The offline wet lap exported 55 columns at 20 Hz plus the exact finish. A physical force-feedback rig was not exercised.
