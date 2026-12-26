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

## Reproduce and improve

Run from the repository root. On the shared PC, submit simulations, games and builds through the shared queue and use exclusive runs for timing. Choose fresh report names for every run.

```sh
node tools/formula-rsi.mjs assets/practice/ar01.wasm baseline.json
node tools/formula-rsi.mjs physics/out/sim.wasm candidate.json baseline.json
node tools/setup-rsi.mjs assets/tracks/club/track.bin club-dry.json
node tools/setup-rsi.mjs assets/tracks/club/track.bin club-wet.json --wet
```

1. **Freeze the test.** The first command records the baseline. Each report includes hashes of the kernel and test code, plus all three trials. Keep the same test code and line endings. A change to the kernel requires a new build. The second command compares it to the baseline. Comparing identical builds deliberately gives no improvement.
2. **Reject regressions.** Any non-repeatable result fails. With a parent report, a new pass must be gained without losing a pass or failing integrity. In the first campaign the baseline passed five of nine checks. Trial builds one and two failed battery depletion. The third passed all nine on all three runs. Keep the tests fixed for that campaign. When all checks pass, add independently justified tests in a new campaign before looking for more gains. Rerun native, WASM, referee and held-out circuit checks before accepting a change.
3. **Search legal setups.** The setup tool starts at stock, tries one step in both directions on each control and repeats from the fastest verified winner. It stops on a tie, a failed verification or after three rounds, with at most 19 unique setups. Each winner must reproduce in a fresh drive and a ghost replay with identical ticks and final state. A crash, limit excursion or unfinished lap cannot win. The report contains settings and measurements only. Nothing is posted or applied automatically.

On circuit `76254e5178f0a52f` the dry guide tried 17 setups. Wing 0, 58% front balance and 96% final drive cut the guide lap from 84.9025 to 84.8325 s. This is a controller-specific result. The quicker reference below comes from a separate search over driving pace.

## Event rollover

Use one set of kernel bytes for practice, the browser, the referee and generated laps. Rebuild the response table with `node tools/car_table.mjs` when replacing the kernel. Stage the circuit and matching WASM before bundling.

```sh
node tools/house_laps.mjs worker/assets/track.bin --wasm worker/assets/sim.wasm
node worker/build.mjs
```

For circuit `76254e5178f0a52f`, simulation `9089b4f6971adab3`, layout 3, the reference is **1:15.973**. Gold is **1:20.600**, silver **1:27.400** and bronze **1:38.800**. Generate a new set if the circuit or kernel changes. The event key separates standings and queued submissions. Old results stay in their own event. LAPLOG v2 stores the setup in the signed bytes. See [contracts](CONTRACTS.md) and [ADR-015](DECISIONS.md). A deployment changes the active board. Running these tools locally leaves the live service alone.

## Loading, rivals and multiplayer

- **Loading.** The browser can start preparing track and car shaders while it builds the rest of the scene. It falls back to the normal grid pass when parallel compilation is unavailable. A fresh-profile Chrome pair on loopback measured 14.37 → 13.75 s to the grid and 18.56 → 17.71 s to Drive, about 4.6% faster to Drive. One pair cannot predict hosted performance. Repeat with `node tools/startup-benchmark.mjs --dir dist` and compare several cold runs on the same device before setting a budget. Local practice reuses complete staged house laps when available.
- **Rivals.** Each racing rival uses a 400 Hz planar two-axle model with slip, traction, yaw and limited combined grip. Steering follows a planned line. Contact changes momentum. Pit routines and some incidents remain scripted. The player retains the full three-dimensional WASM simulation. Sixteen two-lap race samples across dry and wet conditions had no barrier hits or retirements. They do not cover all incidents.
- **Two people.** Follow the [private duel instructions](../tools/duel/README.md). The separate top-down Club prototype uses a trusted LAN host that runs both cars. It accepts controls and calculates all timing and results. These races have no car-to-car collisions or ranked submission. No Cloudflare or GitHub service handles the race. The host, network and users with seat links must be trusted. A public ranked service would need independent authority and additional protection against automated driving.
