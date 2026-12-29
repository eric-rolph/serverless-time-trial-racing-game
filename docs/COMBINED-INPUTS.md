# Steering under braking and standing starts

29 December 2026 UTC · Integration and Audience · S2, S4, D01.1, D12.1, D13.1, D16.1, D19.1, D20.1, D28.1, D29.1 and C.1

**Move the test start 100 m farther down the straight.** The previous test started close enough to a bend that the rear wheels encountered different grip. That explained a large apparent difference between left and right turns. The change affects the measurement tools. Production physics, circuits, the original car table, the pinned reference probe and the archived results are unchanged.

## Reproduce

Use the repo root, a fresh output directory and the shared queue on a shared workstation. These commands use the bundled practice kernel and synthetic controls. They refuse to replace a previous result.

```sh
mkdir results
node tools/combined-inputs.mjs results/straight.json
node tools/combined-inputs.mjs results/bend.json --bend
node tools/standing-start-check.mjs results/starts.json
node tools/stock-ar01.mjs C6 --out results/club
```

Practice kernel SHA-256 `9fce52b4f7c74a3d83c42ab61133e65b698283434021d5bbb351aaf01275665e`. The reports include layout digests, per-trial state checks and all flagged comparisons. The bend run intentionally retains failures as a control.

## Test plan fixed before collecting the first pairs

Compare stock AR-01 in the bundled practice kernel against itself. This tests response and internal consistency. The twelve archived rFactor 2 practice files contain no sustained trail-braking control for external calibration.

Use a wide level TRK1 v2 oval, 58% front brake balance, stock medium compound, separate normal dry and fully wet approaches, no assists, no boost and no brake or steering before the measurement. Match initial state hashes within each entry and surface. Turn either way at commands equivalent to 1.5°, 3° and 5° with a 250 ms steering ramp. Apply 0, 10, 25, 50, 55 or 75% brake with a 100 ms ramp. Hold to 600 ms, release the pedal over 100 ms and hold steering to 1.0 s. Entry speeds 100 and 160 km/h. Repeat each independently after reloading the car. Inspect the 350–600 ms part under braking and 850–1000 ms after release. Do not compare average force across different vehicle speeds as a tyre calibration. This is a controlled overlap and release, distinct from a complete trail-braking lap.

Require identical entry and repeated state and reading digests, valid on-course status, finite measurements, nonnegative wheel loads, utilization in [0,1] within 1e-5, and positive signed mean yaw and lateral acceleration in non-locking, coasting baseline turns. Flag differences of over 0.25°/s signed mean yaw or 0.025 g between mirrors, 50 ms of left versus right disparity in matched loaded lock duration, or an adverse sign on average after release for diagnosis. Use thresholds to find behavior deserving review. They do not certify the vehicle or track. Count a loaded lock at longitudinal slip ratio ≤ −0.99 and wheel load >250 N. Record time from the start of release to the first free sample after the last loaded lock. Require at least 50 ms of free samples to confirm recovery. Distinguish failure to recover within the observed window from no lock to recover. Report force, temperature, utilization, yaw, contact and lock in driver-side wheel order.

Reserve the published Club course for a separate follow-up. Keep all exclusions with the run. No changes to the production simulation or attribution of a vehicle error solely on the basis of this test.

## Which effect belongs to the car?

The original TRK1 v2 flat oval has 2.5 m per sample. Its start at index 10 is 25 m after a curve. The road model smooths curvature and the rubbered line over neighbouring samples. The 1,600 m test width exaggerates the effect. Front and rear axles sample different parts of the transition. The dry line gives a small grip advantage and the wet polished line can reverse it. On tick 19, rear right minus rear left longitudinal force was −10.951 N dry and +0.268 N wet in the Pro launch.

We reflected the track, then separately changed only the spawn index to 50. Each column uses **identical 400 Hz commands**, including the shift ticks, until the original launch reached 100 km/h. Positions are lateral metres in the test coordinate system. A fresh run on the relocated start independently measured times and wheelspin with automatic shifts and full pedal from green.

| Surface and assists | Original | Reflected | Relocated | Fresh 0–100 km/h | Spin on either rear |
|---|---:|---:|---:|---:|---:|
| Dry Pro | −4.83312 | +4.83313 | −0.00002 | 2.615 s | 1,472.5 ms |
| Wet Pro | +1.96166 | −1.96166 | ≈0 | 5.0075 s | 867.5 ms |
| Dry Normal | −0.01258 | +0.01258 | ≈0 | 2.9625 s | 0 ms |
| Wet Normal | +0.08137 | −0.08137 | ≈0 | 5.250 s | 0 ms |

The finish report measures from green, including player reaction. It stops at 100 km/h, ten seconds or reverse selection. It counts rear slip above 25% with more than 250 N on the wheel, vehicle speed above 2 m/s, throttle above 5%, brake below 15% and no handbrake. When both rears spin at once that interval appears only once in the combined time. This threshold detects pronounced wheelspin and says nothing about optimal launch technique.

## What changed in the paired tests?

Each row below covers 72 pairs, twice in each direction, across four independently matched entry states. Forces are the maximum difference of window means after swapping wheels and reversing the lateral component.

| Approach | Flagged pairs | Largest yaw gap | Lateral gap | Lock duration gap | Force gap |
|---|---:|---:|---:|---:|---:|
| Original bend exit | 16, all wet | 2.770°/s | 0.13040 g | 82.5 ms | 455.433 N |
| Relocated | 0 | 0.000101°/s | 0.00000571 g | 0 ms | 0.037 N |

All repeated readings and state checks matched. On the relocated start, 12 dry and 16 wet pairs had at least one loaded lock. In the wet 160 km/h left turn at 3° and 55% brake, the inside front locked for 180 ms. The last locked sample was at 652.5 ms. The first continuously free sample was at 655 ms, **55 ms after pedal release began**. Mean lateral acceleration rose from 0.479 g under braking to 1.342 g after release, and yaw rate rose from 2.83°/s to 29.06°/s. Speed was 132–144 km/h and 123–125 km/h in those windows. The car was also settling into the turn. This observation cannot isolate a tyre coefficient or prove an ideal release point.

## Cross-check against previous results

- On the original approach, stopping from 100 to 10 km/h in the wet took 36.11 m at 45% brake and 44.32 m at 55%. Moving the start gave 37.22 m and 44.45 m. **More pedal still added 7.23 m**, down from the earlier 8.21 m.
- The archived light-brake comparison from 115 to 65 km/h in third at 25% with a 120 ms ramp measured 50.281 m. Changing only the spawn for a separate probe produced 50.264 m on three repeats. The two archived rFactor 2 examples measured 50.778 m and 50.886 m. Agreement here provides a narrow check on light braking.
- Independent review prompted the geometry control. Repeating the same commands on a real bent, graded or worn track may correctly give asymmetric results. The [local sim review](SIM-REFERENCE-REVIEW.md) records missing matched wet, high-pedal and combined-input data. Maintain these gaps until measured with comparable controls, vehicle state and road conditions.

## Held-out circuit check

The [pinned C6 laps](STOCK-AR01.md) use the actual Club layout, stock car and colliders. First we checked the start splits and spin independently against the commands and rear slots. The C6 replay now compares the collector to those counts. The original command, telemetry and final state hashes matched over 104,388 ticks.

| Club lap | 30 km/h | 100 km/h | Either rear above the slip threshold |
|---|---:|---:|---:|
| Dry | 962.5 ms | 2,567.5 ms | 142.5 ms |
| Wet | 1,667.5 ms | 4,957.5 ms | 165 ms |
| Left verge | 962.5 ms | Unreached in 10 s | 125 ms |

We also searched each lap for at least 100 ms with 25% or more brake and at least 1.5° mean front steer magnitude. The dry lap had five windows lasting 105–212.5 ms, all on asphalt, with no loaded locks. Wet and verge laps had none. These guided inputs verify the reporting path. They leave sustained wet steering under braking untested on this circuit.
