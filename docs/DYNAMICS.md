# AR-01 dynamics and steering tests

The AR-01 weighs 800 kg with its driver, has rear drive, six gears, a 2 MJ battery and a rear wing that opens on the straights. Until December 2026 it weighed 1,350 kg. The tables below compare the two builds. The current kernel's SHA-256 is written into `worker/public/js/car-data.js`, together with speed tables for acceleration, braking, cornering and steering that `tools/car_table.mjs` measures in it. Records are scoped to the physics build. A recorded input sequence for another build takes a different path.

## What the car does

| Test on a flat road, dry, warm tires | Before | Now |
| --- | ---: | ---: |
| 0 to 100 km/h | 4.7 s | 3.0 s |
| 0 to 200 km/h | 16.0 s | 6.6 s |
| Top speed | 274 km/h | 289 km/h |
| Stop from 200 km/h with a careful foot / a flat foot | 127 / 120 m | 76 / 88 m |
| Stop from 100 km/h with a careful foot / a flat foot | 43 / 38 m | 27 / 31 m |
| Highest cornering at 60 / 110 / 180 / 250 km/h | 1.1 / 1.2 / 1.4 / 1.7 g | 1.4 / 1.7 / 2.4 / 3.5 g |
| Time to 90% of the cornering force after a step at 120 km/h | 475 ms | 212 ms |
| Steady-steering runs at 70, 110, 160, 200 and 240 km/h that end in a spin | 12 of 14 | 0 of 14 |
| Slide after a lift, 25% brake or 60% brake at 1.08 g | spins | under 3 degrees |

`physics/tests/test_balance.c` holds the car to these limits: no spin, brakes, tire wear, wing, battery, track limits and 200 random hits at up to 300 km/h.

### Brakes

The brakes are strong enough to use the downforce. Above about 215 km/h the whole pedal is right and the car slows with up to 3.7 g. As the speed falls the tires carry less, so the driver has to bleed off the pedal: about 90% at 180 km/h, 75% at 145 km/h and 60% below 60 km/h. In the rain it is between 37% and 51% at every speed. `BRAKE_PEDAL` in `car-data.js` holds the measured curve, and the yellow mark on the brake bar shows it while driving. From 100 km/h on a flat road a careful foot stops the car in 27 m. A flat foot locks the front wheels and needs 31 m. The rear axle is braked by wire: it follows the pedal up to a torque that its tires hold at that speed, so the front always locks first and the car stays straight.

### Changing up in a corner

While the gears change, the engine is brought down to the speed of the next gear and arrives 18 rad/s above it. The driver feels a short push. Without this the whole difference goes into the rear tires at once: on full throttle in a 90 km/h bend the car slid by 64 degrees, now by less than 3.

### Tires

A set starts at 70 °C and settles between 85 and 120 °C on a quick lap. Grip is full from 82 to 95 °C. At the end of a quick lap the rear tires, the hottest, still have 97% of it. A gentle lap leaves the front tires at 60 °C with 98%. In ranked laps tires do not wear. A session can switch wear on with `sim_set_wear` and choose a compound with `sim_set_compound`.

| Compound | Grip when new | Life |
| --- | ---: | ---: |
| Soft | +1.4% | 0.70 |
| Medium | 1 | 1 |
| Hard | −0.9% | 1.55 |

A medium set loses about 6% of its grip in 12 laps. Beyond 75% wear the loss grows quickly. A wheel that stays locked for tens of metres gets a flat spot, which costs up to 3%.

### Wing and battery

Flag bit 3 asks for the wing and bit 4 for the battery. The kernel works out at most two wing zones per circuit from the centerline (`physics/src/drs.c`), with the same rule as the race. Inside a zone the open wing cuts drag by 15% and rear downforce by 25%. It shuts on the brake or when the throttle closes, and stays shut until the driver lets go of the button. The battery holds 2 MJ and gives 120 kW from 100 km/h, less above 180 km/h. Braking charges it with up to 120 kW. From 150 km/h the two together save 0.77 s over 800 m. Outside a zone or with an empty battery the flags change nothing, not even one bit of the state hash.

### Track limits

An excursion is all four wheels beyond the road edge and the kerb for more than 0.25 s. The third in one lap, or one longer than a second, sets status bit 0x10: the lap can be finished but not ranked. The two seconds after contact with another car do not count.

## From the contact patch to the wheel

The [tire model](TIRE-MODEL.md) integrates the sticking and sliding parts of the footprint separately. The same calculated contact moment changes chassis yaw at all four tires and steering effort at both front wheels. Each front upright has its own turn radius. The handwheel drives a virtual central wheel through an 11.4:1 ratio. With input held at 30° of central steer the inside wheel turns about 35° and the outside about 26°, before toe. The grip budget is shared between braking and turning.

| Bench test at 3.5 kN | Now |
| --- | ---: |
| Longitudinal peak | 4,961 N at 12.4% slip |
| Lateral peak | 4,703 N at 7.9° |
| Lateral force left at 15° | 91% |
| Lateral relaxation length at 2 / 3.5 / 6 kN | 0.244 / 0.262 / 0.272 m |
| Largest second difference of the pneumatic moment in the slip sweep | 0.0008 N·m |
| 60 m skidpad limit with downforce at 116 km/h | 1.75 g |
| Front minus rear slip at that limit | 4.5° |

The moment sweep uses 2,500 equally spaced lateral slip inputs, step 0.0001 in tangent space, at 85 °C. The second difference measures small irregularities in the calculated moment curve. It does not measure physical wheel vibration. An independent 2,048-element midpoint sum checks combined forces and pneumatic trail at 5,400 inputs. The tolerances are 0.05% force error and 0.05 mm trail error.

## Driving measurements on real circuits

The WebAssembly benchmark starts each straight-line test from a fresh reset and holds the brake for one second before accelerating. Steering steps refer to the central road-wheel command. Rack values are signed steering effort in the simulation averaged from 100 to 300 ms after the step.

| Test | Before, dry | Now, dry | Before, wet | Now, wet |
| --- | ---: | ---: | ---: | ---: |
| Summit Crest, full brake from 80 to ≤1 km/h | 27.49 m | 20.86 m | 37.15 m | 27.40 m |
| Summit Crest, 55% pedal from 80 to ≤1 km/h | 32.73 m | 24.87 m | 32.73 m | 24.79 m |
| Rack with 6° left step at 80 km/h | 13.90 N·m | 11.56 N·m | 9.20 N·m | 7.90 N·m |
| Rack with 14° left step | 9.67 N·m | 7.31 N·m | 7.09 N·m | 4.67 N·m |
| Rack with 6° left step and 40% brake | 12.25 N·m | 10.99 N·m | 5.26 N·m | 5.03 N·m |
| Copper Ridge, 100–160 km/h, path-derived | 5.32 s | 1.83 s | 5.41 s | 2.43 s |

These tests capture the loss of steering effort past the grip peak and under combined braking. The full-brake stops include wheel lock. Grip, grade and where the car reaches the test speed all matter.

## Output signal

Both clients sample the simulated rack every 2.5 ms. They accumulate signed filtered samples between output opportunities. On a mock browser endpoint, 6 N·m of steady demand plus a 6 N·m, 60 Hz cosine at 60 fps produced a mean equivalent bias of +5.520 N·m before and −0.029 N·m after. This four-second test excludes the first second. It uses unity conversion back from the linear section of the command curve and covers nine display schedules from 30 to 240 fps. It exercises signal sampling without measuring USB latency or actual wheel torque.

Use **Setup → Feedback** for a raw 400 Hz trace. **Export run CSV** saves all driven ticks in the current run. A new run resets the trace. For filtered device demand, inspect **Run peak** and **Time at limit** with feedback connected. [Output details](FFB.md) explain the rate limits and low-speed fades. [iRacing's calibration guide](https://support.iracing.com/support/solutions/articles/31000133335) and [BeamNG's wheel setup guide](https://documentation.beamng.com/support/hardware/steering_wheel_setup/) describe why gain, linear response and clipping matter. No wheel output is required to run the regressions.

## Reproduce

From the repository root with Node.js and the tracked practice assets, run the following commands.

```sh
node tools/dynamics-benchmark.mjs --guide
node tools/vehicle_benchmark.mjs
node tools/vehicle_benchmark.mjs --wet
node tools/car_table.mjs --check
```

For a paired run pass the paths to the previous and updated WASM files after `--guide`. The dynamics tool runs the straight tests twice, requires identical results and checks for damage, road departure, steering polarity and wet stopping distance. The guide option also generates and verifies the Summit Crest demonstration on both surfaces. The native tests are part of the project's CMake/CTest suite. With practice on port 8788 and Playwright installed in `tools`, run `npm run test:feedback --prefix tools` to check a browser CSV, pause, resume and mock disconnect.

For a private motion comparison, `node tools/simhub-benchmark.mjs <iRacing.tm.gz> <matching.shtl> <LMU.tm.gz>` reads compatible local SimHub records and prints aggregate metrics. It unwraps progress using the matching circuit length or measures cumulative 3D position, resamples every 50 ms, estimates speed over 0.8 s and acceleration over one second. It checks the estimated peak speed against the reported maximum. Relative progress alone cannot identify lateral acceleration. Different cars, grades, tires and driver inputs preclude direct validation of a tire model from lap summaries.
