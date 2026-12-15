# AR-01 dynamics and steering tests

The AR-01 has a 1,350 kg mass layout, rear drive and the existing six-speed gearbox. The baseline for the measurements below is `f5e5c22`. The revised bundled WebAssembly SHA-256 is `eee6d1fff5eff2c3e3a0e9801bfa618ef68ef0289e970b8cfe4ddd18f294cf12`. Records are scoped to the physics build. A recorded input sequence for another build can take a different path.

## From the contact patch to the wheel

The [tire model](TIRE-MODEL.md) integrates the sticking and sliding parts of the footprint separately. The same calculated contact moment changes chassis yaw at all four tires and steering effort at both front wheels. Each front upright has its own turn radius. The handwheel still drives a virtual central wheel through a 13:1 ratio. With input held at 30° of central steer the inside wheel turns about 35° and the outside about 26°, before toe. The grip budget is shared between braking and turning.

| Controlled test | Baseline | Revised |
| --- | ---: | ---: |
| Warm longitudinal peak slip at 3.5 kN | 13.57% | 11.98% |
| Warm lateral peak angle at 3.5 kN | 7.75° | 7.80° |
| Warm lateral peak force at 3.5 kN | 3,990 N | 3,980 N |
| Distance to build 63.2% lateral slip at 15 m/s, 2 / 3.5 / 6 kN | 0.300 / 0.300 / 0.300 m | 0.262 / 0.300 / 0.328 m |
| Largest second difference of pneumatic moment in the slip sweep | 0.094950 N·m | 0.000657 N·m |
| 60 m skidpad limit | 1.089 g | 1.093 g |
| Front minus rear slip at that limit | 4.13° | 3.64° |

The moment sweep uses 2,500 equally spaced lateral slip inputs, step 0.0001 in tangent space, at 85 °C and fixed 3.5 kN. The second difference measures small irregularities in the calculated moment curve. It does not measure physical wheel vibration. An independent 2,048-element midpoint sum checks combined forces and pneumatic trail at 5,400 inputs. The tolerances are 0.05% force error and 0.05 mm trail error.

## Driving measurements

The WebAssembly benchmark starts each straight-line test from a fresh, cold reset and holds the brake for one second before accelerating. Steering steps refer to the central road-wheel command. Rack values are signed steering effort in the simulation averaged from 100 to 300 ms after the step.

| Revised test | Dry | Wet |
| --- | ---: | ---: |
| Summit Crest, full brake from 80 to ≤1 km/h | 25.37 m | 33.32 m |
| Summit Crest, full brake from 100 to ≤1 km/h | 38.05 m | 50.46 m |
| Summit Crest, 55% pedal from 80 to ≤1 km/h | 31.15 m | 36.71 m |
| Front lock at 55% pedal while ≥10 km/h | 0 ms | 2,700 ms |
| Rack with 6° left step at 80 km/h | 14.20 N·m | 9.65 N·m |
| Rack with 14° left step | 11.60 N·m | 8.80 N·m |
| Rack with 6° left step and 40% brake | 12.45 N·m | 3.18 N·m |
| Copper Ridge, 100–160 km/h, path-derived | 6.34 s | 6.40 s |

These tests capture the loss of steering effort past the grip peak and under combined braking. The full-brake stops include wheel lock. Fixed pedal levels do not identify an optimum braking technique. Grip, grade and where the car reaches the test speed all matter.

## Output signal

Both clients sample the simulated rack every 2.5 ms. They accumulate signed filtered samples between output opportunities. On a mock browser endpoint, 6 N·m of steady demand plus a 6 N·m, 60 Hz cosine at 60 fps produced a mean equivalent bias of +5.520 N·m before and −0.029 N·m after. This four-second test excludes the first second. It uses unity conversion back from the linear section of the command curve and covers nine display schedules from 30 to 240 fps. It exercises signal sampling without measuring USB latency or actual wheel torque.

Use **Setup → Feedback** for a raw 400 Hz trace. **Export run CSV** saves all driven ticks in the current run. A new run resets the trace. For filtered device demand, inspect **Run peak** and **Time at limit** with feedback connected. [Output details](FFB.md) explain the rate limits and low-speed fades. [iRacing's calibration guide](https://support.iracing.com/support/solutions/articles/31000133335) and [BeamNG's wheel setup guide](https://documentation.beamng.com/support/hardware/steering_wheel_setup/) describe why gain, linear response and clipping matter. No wheel output is required to run the regressions.

## Reproduce

From the repository root with Node.js and the tracked practice assets, run the following commands.

```sh
node tools/dynamics-benchmark.mjs --guide
node tools/vehicle_benchmark.mjs
node tools/vehicle_benchmark.mjs --wet
```

For a paired run pass the paths to the previous and updated WASM files after `--guide`. The dynamics tool runs the straight tests twice, requires identical results and checks for damage, road departure, steering polarity and wet stopping distance. The guide option also generates and verifies the Summit Crest demonstration on both surfaces. The native tests are part of the project's CMake/CTest suite. With practice on port 8788 and Playwright installed in `tools`, run `npm run test:feedback --prefix tools` to check a browser CSV, pause, resume and mock disconnect.

For a private motion comparison, `node tools/simhub-benchmark.mjs <iRacing.tm.gz> <matching.shtl> <LMU.tm.gz>` reads compatible local SimHub records and prints aggregate metrics. It unwraps progress using the matching circuit length or measures cumulative 3D position, resamples every 50 ms, estimates speed over 0.8 s and acceleration over one second. It checks the estimated peak speed against the reported maximum. Relative progress alone cannot identify lateral acceleration. Different cars, grades, tires and driver inputs preclude direct validation of a tire model from lap summaries.
