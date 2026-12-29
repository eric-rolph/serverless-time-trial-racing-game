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

## Finding pit entry from the cockpit

For alternate entry and exit sites, [compare both sides offline](PIT-APPROACHES.md). The site check keeps the circuit guide and the dry and wet rival targets separate.

Survey on 29 December 2026, base `971c761`. The 34 packaged folders contain 16 different layouts. Ten have straight pit approaches, three have short legacy bends and three have no lane. All 13 entries are on the right. The ten straight entries use taper, parallel and dogleg profiles. Their first white stripe is only 69.6–94.5 m before the 80 km/h line. From the GP and Club cockpits the fork was visible but the gantry text was hard to read before it.

The approach now carries **PIT** on the side of the branch. The two words are centred 45 m and 7.5 m before the split. Follow the edge until the lane opens. The bollard, existing channel and speed lines retain their roles. Real circuits distinguish the approach marking from the entry bollard and can place entry on either side. See the [Abu Dhabi notes, §12](https://www.fia.com/sites/default/files/decision-document/2024%20Abu%20Dhabi%20Grand%20Prix%20-%20Race%20Director%27s%20Event%20Notes%20.pdf#page=5) and [São Paulo notes, §7](https://www.fia.com/system/files/decision-document/2026_sao_paulo_grand_prix_-_race_directors_competition_notes.pdf#page=5). The lettering and distances are Apex design choices. The marks carry no new penalty or braking instruction.

Each word follows the sampled width, bank and road crown, starting 44 cm inside the edge. It shares the approach paint draw. Skip a word if the run to the fork includes a bend or brings the nominal racing line within 3.6 m of that edge. Leave legacy bend entries unchanged.

From `worker`, run `npm test -- --maxWorkers=1 test/pit-entry-paint.test.js test/pit-route.test.js`. The checks include left and right approaches, nonuniform sampling, changing width, bank and curvature. Repeat the [stock v3 checks](STOCK-AR01.md#repeat-a-check) to verify the original inputs, colliders and outcomes. On the final straight in GP and Club, inspect the cockpit from both the racing line and the pit side at 56 m and 21 m before the fork. Check that the lettering reads left to right and leaves the edge stripe and racing guide clear. Repeat at night. A parked view alone cannot establish recognition time at speed.

The 12 stock solo replays matched over 459,568 ticks. The minimum horizontal distance from any wheel hub to a letter triangle was 1.238 m at Club dry tick 23,561. None of the 3,897 samples with the chassis centre within 6 m of a letter had over 5% brake. Unranked Chrome playbacks on Club and GP also matched their final hashes. At 269 km/h on GP the text passes quickly and looks compressed from the centre line. The paint shares the existing unlit material, so shadows across it look light. Test driver recognition in traffic and rain before relying on it as the only reference.
