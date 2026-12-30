# When the AR-01 asks for a hot brake sound

The cue is reachable. The ordinary GP laps here stayed well below its threshold, including a dry pass with 12 hard applications. With 42% deliberate pedal overlap on the straights, one of six hard applications qualified. Keep the threshold for now. This is a short attack on a heavy application. A driver relying on it as a fade warning would miss most of the time above the fade threshold.

## Reproduce

Run through the shared CPU queue from the repository root with new output filenames.

```sh
node tools/full-gears.mjs gears.json --cross
node tools/brake-stint.mjs stints.json
```

[The stint tool](../tools/brake-stint.mjs) checks stock v3 hashes, tracks and colliders. It advances one 400 Hz WASM car from rest, with medium tyres and wear at 1× unless specified. No resets, traffic, service, tuning, boost, DRS, imposed speed or injected temperatures. Each stint repeats from scratch. The digest includes commands, the 200-byte state and wheel samples. [Regression tests](../worker/test/brake-stint.test.js) check the difference between heat and attack eligibility, the direction of front force change and locked fronts with hot rears.

## Measured on 29 December 2026

Local base `a11e78b`, AR-01 kernel `7729201e`. All six [gearbox controls](LIMITS-TESTS.md) repeated. The last five seconds in eighth averaged 293.870 km/h dry and 294.231 wet. Switching from dry to wet after 20 seconds in eighth still gained 0.230 km/h relative to staying dry. That difference remains unexplained. In separate full stops from 219.09 and 218.98 km/h respectively, the distance to ≤0.5 km/h was 87.05 and 144.40 m. These stops began in fifth.

All 11 stint pairs matched across 805,150 ticks per pass. Each circuit case completed two consecutive laps. The practice driver uses ClubDriver steering and shifting at 40 Hz with the guide speed plan. The hard control scales its ordinary braking demand by 1.625, raising the maximum rolling request from 49% to 80%. The stress controls deliberately hold brake against power on straights. At least 35 seconds apart, as speed, steering and road allow, they lift for 300 ms then brake at 80% for 500 ms. The driver reads no temperatures. These inputs test the simulation, with no claim about typical racing or a human driver.

| Circuit and pedal treatment | Peak speed km/h | Peak disc °C | Ordinary / hot requests at 50 Hz |
|---|---:|---:|---:|
| GP dry control | 264.2 | 249.3 | 0 / 0 |
| GP wet control | 246.6 | 168.0 | 0 / 0 |
| GP dry hard | 264.2 | 256.9 | 12 / 0 |
| GP wet hard | 246.6 | 169.6 | 0 / 0 |
| GP dry 28% drag | 187.0 | 552.9 | 5 / 0 |
| GP dry 40% drag | 177.6 | 681.2 | 6 / 0 |
| GP dry 42% drag | 177.6 | 696.9 | 5 / 1 |
| Club dry 42% drag | 165.5 | 474.6 | 3 / 0 |

[Measured rotor heat](../worker/public/js/rotor-telemetry.js) above 0.64 corresponds to above 635.4 °C. [The recording selector](../worker/public/js/event-recordings.js) tests the hottest wheel when line pressure crosses 0.62 above 10 m/s. It rearms below 0.24. The [pad model](../physics/src/vehicle.c) begins reducing bite above 650 °C. On GP at 42% drag, the right front spent 37.47 s above 650 °C. Only the last application qualified, at 212.88 s and 649.46 °C at 50 Hz. At 24 and 120 Hz the hottest wheel read 650.98 and 649.64 °C on the qualifying frame. All three sampling rates agreed on the number and type of requests in each case. Voice limits, missing recordings, render stalls and perception remain outside this test.

## Distinguishing fade, lock and wear

On the neutral 9 km [test straight](../tools/straight-oval.mjs), accelerate for six seconds, then apply 40% brake under power for 114 seconds. With wear off, compare one-second windows beginning at 30 and 100 seconds. Both held fourth gear at 0.3218 pressure with front slip magnitude below 0.04. Mean front disc temperature rose from 555.8 to 696.2 °C and total front longitudinal force magnitude fell from 4,480 to 4,343 N. With wear enabled it fell from 4,480 to 4,346 N. This is consistent with mild fade. Speed also increased from 142.4 to 147.6 km/h, and thermal grip changed, so the force difference cannot isolate pad torque.

At 50% drag both fronts locked. At 120 s the loaded left front had zero shaft speed, 139.2 °C tread, 70.9 °C core, a cooling 34.7 °C disc, 87.0% wear and a full flat spot. Its exported thermal factor was still 0.969. The [tyre model](TIRE-MODEL.md) applies compound, wear and flat spots separately. The rotating rear discs reached 677.8 °C and qualified on the fresh application after a half-second lift. A single tyre temperature or grip percentage cannot describe the condition of that car.

These are simulated loads. Matching real brake hardware, continuous pedal traces, wet high-temperature calibration, steering feedback and masked cockpit listening with consenting drivers remain open. Retain the earlier rejected off-track Club and week-902651 exploratory runs as exclusions from the comparison.

## Reading the wheel

Press `N` to cycle to the **Tyres** page. It shows surface and core temperature, and wear or the flat spot of each tyre. **GRIP** shows how tread and core temperatures affect the tyre's potential grip, rounded to five percentage points. At 100%, the tyre is in or close to its preferred temperature range. It can still be worn, flat-spotted, sliding or on a wet patch. The telemetry CSV calls this factor `thermal_grip`. The overlay's **Tyre grip in use** shows force utilisation, a different measurement.

**BRK** shows disc temperature in whole degrees Celsius. Its bar keeps the same scale starting at 80 °C. Cold readings can fall below that. A dash replaces an unavailable grip or disc sample on the tyre page.

The locked-front sample above previously showed 80° for both fronts. A browser check feeding the measured wheel channels to the display showed 35° fronts and 678° rears after the correction. A separate core-only change from 71 to 77 °C refreshed the front-left card. Repeating invalid readings did not repaint it. The 512 × 256 texture was legible close up. Small type remains difficult to read at the default 1600 × 900 cockpit distance.
