# AR-01 driving model and repeatable tests

## What changed on track

The stock car runs eight forward gears. Both wings move together in the dry straight zones, including when the car leads. Braking or lifting closes them. Electric assistance starts above 50 km/h, depends on available crank torque and charge, and tails off above 290 km/h. Braking recovers energy. Use **Setup → Driving** for wing trim, front brake balance and final drive. The [driving guide](DRIVING-GUIDE.md) explains how to adjust them.

### Same test on both cars

The comparison uses the previous practice kernel from `1eb618e` and the new one, a flat dry oval, warm tyres, standing start, stock trim and automatic changes. The driver asks for full throttle, boost and straight mode throughout a 40-second run. The kernel decides what can actually deploy. Braking and corner measurements use separate runs.

| Measurement | Previous car | New car |
| --- | ---: | ---: |
| 0–100 km/h | 3.033 s | 2.718 s |
| 0–200 km/h | 5.680 s | 4.885 s |
| Peak straight speed | 307.4 km/h | 341.1 km/h |
| Speed after 40 seconds | 304.3 km/h | 329.1 km/h |
| Peak lateral acceleration during steering ramp | 3.47 g at 247 km/h | 4.05 g at 246 km/h |
| Stop from 200 km/h | 75.85 m | 72.69 m |
| Forward gears | 6 | 8 |
| Electrical ceiling | 120 kW | 350 kW |

The old 6.58 s and 289 km/h figures describe a different run with the battery and active wings off. The new car in that condition does 6.41 s and about 296 km/h. A separate test through the Easy keyboard controller reached 200 km/h in 5.285 s with the accelerator held down. The peak above is transient. Longer straights, battery state, wind, traffic, surface and setup all matter when comparing real telemetry.

### What the targets mean

- [FIA 2026 technical regulations, issue 21](https://www.fia.com/system/files/documents/fia_2026_f1_regulations_-_section_c_technical_-_iss_21_-_2026-10-19.pdf#page=64) informed the two wing positions, eight gears, 4 MJ usable energy window, 500 Nm motor limit, 8.5 MJ lap recovery ceiling and normal electrical power curve. With speed v in km/h the maximum is the smaller of 350, 1800 − 5v and 6900 − 20v kW, floored at zero. The simulation assumes 94% electrical conversion efficiency in each direction.
- Official 2026 race speed traps recorded [338.1 km/h at Monza](https://www.fia.com/sites/default/files/2026_13_ita_f1_r0_timing_racemaximumspeeds_v01.pdf) and [356.2 km/h at Lusail](https://www.fia.com/sites/default/files/2026_22_qat_f1_r0_timing_racemaximumspeeds_v01.pdf). These are circuit observations. The oval has no tow.
- [Red Bull’s general comparison](https://www.redbull.com/ie-en/f1-vs-f2-vs-f3-guide) gives a 4.5–5.5 s range to 200 km/h. [Mercedes’ 2024 discussion](https://www.mercedesamgf1.com/news/g-force-and-formula-one-explained) describes over 5 g at Suzuka at more than 260 km/h. Neither establishes a universal 2026 target. The steering ramp measures a transient peak. Validating sustained grip needs a constant-radius run and comparable 2026 data.

The AR-01 retains its 800 kg model, wheelbase, effective crank curve and 7,500 rpm scale. Setup choices are game rules. Event-specific deployment overrides, full sporting regulations and a team-specific combustion model are outside this calibration. Passing the tests establishes repeatability within the model. Handling quality still needs driver assessment.

### Holding a corner at a target of 250 km/h

The response table in `car-data.js` uses a steering ramp and a 200 ms window. To check how much cornering the car could sustain, `tools/steady-corner.mjs` holds each of 18 steering angles in both directions. On the flat oval the car approaches with the wings closed and a full battery. The driver takes half a second to turn in. The optional boost request begins at turn-in. The test measures seconds three to five.

| Surface | Boost request | Accepted pairs | Best tested angle | Mean speed | Lateral acceleration | Fitted radius |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Dry | Off | 7 / 18 | 2.39° | 248.61 km/h | 3.774 g | 128.8 m |
| Dry | On | 14 / 18 | 2.95° | 249.95 km/h | 3.958 g | 124.0 m |
| Wet | Off | 18 / 18 | 3.25° | 249.88 km/h | 3.005 g | 163.4 m |
| Wet | On | 18 / 18 | 3.25° | 249.89 km/h | 3.005 g | 163.4 m |

Both directions must hold 248–252 km/h. The eight quarter-second averages may differ by at most 0.08 g. The path must stay within 30 cm of its fitted circle. Its radius and speed must reproduce the measured acceleration within 0.05 g, and mean yaw rate must agree within 0.025 rad/s. The table averages the best accepted pair for each condition.

In the dry at 2.5° without boost, the car spent the entire measurement window at full throttle and slowed to 246.97 km/h. With boost the same angle passed at 249.95 km/h. At 3.5° with boost the car held speed and averaged 4.006 g, but the quarter-second averages varied by 0.104 g. Power, available battery charge and the test window all affect these results. They establish a measured response over two seconds, leaving the ultimate grip limit open.

### Pro keyboard braking

In solo driving the digital brake and the yellow pedal mark use the average measured load of the two front tires, the model's load sensitivity, a wet speed correction, wheel radius and front brake torque for the selected balance. The reference assumes a straight line on medium tires. It does not sense lock or correct steering. A real pedal remains under the driver's control.

These paired runs used the same practice kernel, stock wings and gearing and the scripted launch in `tools/handling-check.mjs`. They held the brake key with ABS off, left the car in the entry gear and measured horizontal travel from 200 to 10 km/h. A locked tick means at least one front slip ratio at or below −0.99.

| Surface | Front balance | Previous distance | Current distance | Previous front lock | Current front lock |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dry | 58% | 73.21 m | 71.99 m | 723 ms | 0 ms |
| Dry | 62% | 81.89 m | 71.92 m | 2,788 ms | 0 ms |
| Wet | 58% | 119.11 m | 103.51 m | 3,600 ms | 0 ms |
| Wet | 62% | 122.49 m | 104.38 m | 4,083 ms | 0 ms |

Across 50 stops from 60, 100, 150, 200 and 250 km/h with five balance settings and both surfaces, the previous reference locked a front wheel in 39. The new one had zero locks. Forty-four distances decreased. The other six increased by 0.35–0.88 m, five of them from 60 km/h. These results cover the test surfaces and setups. A turn, curb, worn tire or damaged car can still produce a lock.

### Queued online brake commands

Using current axle load for a future command made a dry 200 km/h stop with one 25 ms command queued longer, from 72.09 to 78.52 m. Online driving therefore keeps the speed table as its reference. A dry stock car in Pro with manual gears can taper a sustained keyboard press below that reference. The rules use the speed visible to the input sampler when the press starts.

- With less than 150 ms queued, the original table stays in control.
- From 150 ms up to 200 ms exclusive, the press must start at 200 km/h or faster. The first half second stays on the regular table. The taper waits until the observed speed falls to 52 m/s or lower. If the car exceeds its entry speed or the queue falls below 150 ms before that first projected command, the press stays on the table. If the queue drains later, the controller uses the table at the estimated start of each shorter command.
- At 200 ms or more, the existing taper can begin on the fourth command from 180 km/h.

Fine control, handbrake, analog devices, touch, Easy and Normal keep their previous behavior.

The input compares the scheduled tick of the driver's next 40 Hz command to the latest local car tick. It estimates speed at the end of each 25 ms hold using the measured deceleration curve. The estimate counts only time under the current key press. A dry pressure curve then limits the request before recording. It reads no wheel slip, opponent position or network messages. The driver still initiates and releases braking. Neither peer changes a committed command.

The following pairs compare the original speed table with the current controller. They used the same dry oval launch to 210 km/h, then 28 coasting commands. The brake reached the car at 199.87 km/h. Travel starts with the first applied brake command and ends at 10 km/h. The queue depth is local simulation time ahead of the car, independent of network round-trip time.

| Queue at press | Previous travel | Current travel | Previous front lock | Current front lock |
| --- | ---: | ---: | ---: | ---: |
| 25 ms | 70.50 m | 70.50 m | 0 ms | 0 ms |
| 100 ms | 76.11 m | 76.11 m | 2,005 ms | 2,005 ms |
| 150 ms | 78.27 m | 75.20 m | 2,395 ms | 0 ms |
| 175 ms | 78.68 m | 75.17 m | 2,478 ms | 0 ms |
| 200 ms | 78.79 m | 76.36 m | 2,503 ms | 0 ms |
| 500 ms | 78.95 m | 76.61 m | 2,550 ms | 0 ms |

In an earlier trial two coast-in stops with 100 ms queued took 2.01 and 3.61 m longer. Keeping shorter queues on the original table avoids that regression. Locks can still occur with short queues or below the activation speed.

#### Earlier validation at 200 ms and above

The original 600 dry Pro straight stops used an oval and nine circuit files. Three files (`circuit1`, `week-902635` and `week-902640`) share the same centreline, banking and width samples. Eight combinations of road stations, starting conditions, speed and delay were identical, including both complete outputs. Counting each combination once leaves 592 pairs across an oval and seven circuit geometries. Of those, 411 shortened by 1.32–6.44 m and 181 ended in identical car states. The 411 changed stops averaged 3.39 m shorter. Front lock occurred in all 411 before the change and in eight afterward, for at most 338 ms. A further 162 unchanged stops still locked. These are local simulations of queued input. They exclude 14 baseline launches or straight runs that could not stay on track.

In 320 fixed-duration turn entries the change affected 192. In those entries the number with front lock fell from 78 to zero, with pressure fully released 75–125 ms after the release command. At the same elapsed time the car could travel up to 1.22 m farther and carry up to 5.51 km/h more speed. Drivers may need to start braking earlier for a bend.

#### Follow-up for 150 to under 200 ms

The comparison used [the previous build](https://github.com/eric-rolph/serverless-time-trial-racing-game/commit/b3e4257fb0dd4639dc1edd33f8040786d2653eff) with the same car, track and first applied brake command. Each run measured front lock when either front slip ratio reached −0.99 or lower. This is a test of keyboard input timing. The physics, assist flags, replay commands and referee stayed the same.

Four offline two-player races using the `online-delay` harness finished with matching results and simulation stamps. Their simulated round trips were 125, 143, 150 and 135 ms, with both peers sampled at 30 to 90 frames per second. The braking test replayed those command deadlines against the car on the oval, using both a coast and a throttle approach. It varied the launch speed from 214 to 264 km/h. These are simulated clocks. No packets crossed a real network.

There were 240 paired straight stops. Counting each pair of final car hashes once left 160 distinct results. Of these, 105 were identical and 55 stopped 0.03 to 4.20 m shorter, averaging 3.01 m shorter. Of the 55 changed stops, all had front lock previously and 11 still had some lock. The throttle approaches stayed identical.

The same timing profiles produced 96 fixed-duration turn entries. Of the 48 changed entries, front lock fell from 36 cases to 12. The brake released within 100 ms. At the same elapsed time the car could travel 0.41 m farther and carry 2.14 km/h more speed. Check the turn-in point before relying on a familiar braking marker.

A wider change starting at 100 ms added up to 5.82 m to a throttle approach. An earlier version that kept tapering when a queue cleared added 5.93 m to one stop. Both were rejected. The controller still allows lock, including the 100 ms example above.

## Reproduce and improve

Run from the repository root. On the shared PC, submit simulations, games and builds through the shared queue and use exclusive runs for timing. Choose fresh report names for every run.

```sh
node tools/formula-rsi.mjs assets/practice/ar01.wasm baseline.json
node tools/formula-rsi.mjs physics/out/sim.wasm candidate.json baseline.json
node tools/steady-corner.mjs sustained.json
npm test --prefix worker -- --maxWorkers=1 test/brake-reference.test.js test/handling-check.test.js
node tools/setup-rsi.mjs assets/tracks/club/track.bin club-dry.json
node tools/setup-rsi.mjs assets/tracks/club/track.bin club-wet.json --wet
```

1. **Freeze the test.** The first command records the baseline. Each report includes hashes of the kernel and test code, plus all three trials. Keep the same test code and line endings. A change to the kernel requires a new build. The second command compares it to the baseline. Comparing identical builds deliberately gives no improvement.
2. **Reject regressions.** Any non-repeatable result fails. With a parent report, a new pass must be gained without losing a pass or failing integrity. In the first campaign the baseline passed five of nine checks. Trial builds one and two failed battery depletion. The third passed all nine on all three runs. Keep the tests fixed for that campaign. When all checks pass, add independently justified tests in a new campaign before looking for more gains. Rerun native, WASM, referee and held-out circuit checks before accepting a change.
3. **Search legal setups.** The setup tool starts at stock, tries one step in both directions on each control and repeats from the fastest verified winner. It stops on a tie, a failed verification or after three rounds, with at most 19 unique setups. Each winner must reproduce in a fresh drive and a ghost replay with identical ticks and final state. A crash, limit excursion or unfinished lap cannot win. The report contains settings and measurements only. Nothing is posted or applied automatically.

On circuit `76254e5178f0a52f` the dry guide tried 17 setups. Wing 0, 58% front balance and 96% final drive cut the guide lap from 84.9025 to 84.8325 s. This is a controller-specific result. The quicker reference below comes from a separate search over driving pace.

## Event rollover

Use one set of kernel bytes for practice, the browser, the referee and generated laps. Rebuild both the response table and the dry circuit scoring data in `trackgen/ar01-dry.json` with `node tools/car_table.mjs` when replacing the kernel. Stage the circuit and matching WASM before bundling.

```sh
node tools/house_laps.mjs worker/assets/track.bin --wasm worker/assets/sim.wasm
node worker/build.mjs
```

For circuit `76254e5178f0a52f`, simulation `9089b4f6971adab3`, layout 3, the reference is **1:15.973**. Gold is **1:20.600**, silver **1:27.400** and bronze **1:38.800**. Generate a new set if the circuit or kernel changes. The event key separates standings and queued submissions. Old results stay in their own event. LAPLOG v2 stores the setup in the signed bytes. See [contracts](CONTRACTS.md) and [ADR-015](DECISIONS.md). A deployment changes the active board. Running these tools locally leaves the live service alone.

## The car of track version 3

The figures on this page are those of track versions 1 and 2, which every live circuit is. A version 3 circuit with the car bit drives a changed car: the battery is spent by a map without the button, the rear brakes take 29 to 43 % of the braking and can lock, the platform sinks a third less, and rev counters read 12,000 at the limiter (on every circuit). Nobody has driven it by hand yet. See [DRIVING-NEXT](DRIVING-NEXT.md) §11 and §14 and [drivetrain](DRIVETRAIN.md) §6.9.

## Loading, rivals and multiplayer

- **Loading.** The browser can start preparing track and car shaders while it builds the rest of the scene. It falls back to the normal grid pass when parallel compilation is unavailable. A fresh-profile Chrome pair on loopback measured 14.37 → 13.75 s to the grid and 18.56 → 17.71 s to Drive, about 4.6% faster to Drive. One pair cannot predict hosted performance. Repeat with `node tools/startup-benchmark.mjs --dir dist` and compare several cold runs on the same device before setting a budget. Local practice reuses complete staged house laps when available.
- **Rivals.** Each racing rival uses a 400 Hz planar two-axle model with slip, traction, yaw and limited combined grip. Steering follows a planned line. Contact changes momentum. Pit routines and some incidents remain scripted. The player retains the full three-dimensional WASM simulation. Sixteen two-lap race samples across dry and wet conditions had no barrier hits or retirements. They do not cover all incidents.
- **Two people.** Follow the [private duel instructions](../tools/duel/README.md). The separate top-down Club prototype uses a trusted LAN host that runs both cars. It accepts controls and calculates all timing and results. These races have no car-to-car collisions or ranked submission. No Cloudflare or GitHub service handles the race. The host, network and users with seat links must be trusted. A public ranked service would need independent authority and additional protection against automated driving.
