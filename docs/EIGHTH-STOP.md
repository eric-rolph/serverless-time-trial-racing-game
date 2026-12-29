# Braking from eighth gear

A front wheel can stop rotating long before the car stops. The resulting flat
spot can be severe while overall wear remains low. On the wet run below the
front left reached **2.40% wear and 1.00 flat-spot severity**. With wear
disabled it still locked, with both damage measures at zero. This motivated
adding separate rotation and flat-spot channels to the [driver CSV](DRIVING-GUIDE.md#traces).

## Repeat the comparison

Run from the repository root with fresh output filenames. Use the shared
queue on a shared PC.

```sh
node tools/eighth-stop.mjs eighth-stop.json
node tools/full-gears.mjs full-gears.json --cross
node tools/brake-envelope.mjs brake-envelope.json
node tools/stock-ar01.mjs C1 C5 C7
```

The first command drives each case twice. It checks the shipped AR-01 module
against `car-data.js` and writes the kernel and road hashes with per-case
digests of commands, vehicle and wheel measurements. For this 29 December
2026 run they begin `7729201e` and `1a450d2a`. No change to the kernel,
ranked inputs, event, circuit or existing fixtures.

- Use the flat 9 km straight in `straightOval()`, a fresh stock setup,
  medium tyres, no traffic, no steering, traction control, boost or DRS.
  Run both dry and wet from rest. At 400 Hz, request full throttle through
  every automatic upshift. Lift at 292 km/h in eighth, coast for 100 ms,
  then request full brake until 0.5 km/h or less. Hold another 500 ms.
- **Full** sends the entire request. **Guard** uses the game's brake
  limiter at every tick. Both use 1× wear. **Wear off** repeats full with
  0× wear. These are isolated driver helpers and scripted inputs. Actual
  race compounds and wear rates can differ.
- Reject a missing gear in either direction, reverse, invalid kernel or
  track status, drift over 2 m, wheel loss, damage, non-asphalt contact,
  nonfinite measurements, falling wear or flat severity, a stop taking
  over 20 s or rebound over 0.5 km/h. Above 18 km/h require all loads
  over 250 N. Measure braking slip ≤ −0.99 and shaft zero separately.
- Use horizontal speed and integrate distance by the trapezoid rule to
  the first qualifying stop tick. Interpolate only the 289 and 92 km/h
  crossings inside a tick. Confirm the subsequent service clears wear
  and flats. Check every 20 Hz export row against the raw wheel channels,
  including the four suspension readings, at CSV precision.

## Results

All six pairs matched across 87,235 ticks and 4,359 export rows per pass.
Each car went from first to eighth and down to first. Dry reached 100 and
200 km/h at 2.615 and 6.085 s with wear enabled, wet at 5.0075 and 10.8125 s.
Braking started at 290.20 km/h dry and 290.15 wet. The minimum sampled load
above 18 km/h was 478.8 N and maximum lateral drift was under 5 mm.

| Surface and input | To stop (s) | Distance (m) | 289–92 km/h (s / m) | First FL shaft zero (s) | FL wear | FL flat |
|---|---:|---:|---:|---:|---:|---:|
| Dry full | 4.175 | 127.57 | 2.056 / 100.12 | 1.355 | 1.13% | 0.4945 |
| Dry guard | 3.5425 | 117.88 | 1.897 / 95.62 | — | 0.28% | 0 |
| Dry wear off | 4.150 | 127.28 | 2.054 / 100.05 | 1.355 | 0 | 0 |
| Wet full | 6.680 | 206.47 | 3.411 / 164.92 | 0.2575 | 2.40% | 1 |
| Wet guard | 5.425 | 182.74 | 3.021 / 151.61 | — | 0.28% | 0 |
| Wet wear off | 6.585 | 204.21 | 3.373 / 163.30 | 0.2575 | 0 | 0 |

The two fronts stopped together on full input. Neither rear stopped above
18 km/h. Wet full crossed the slip threshold at 255 ms, one tick before
shaft zero. A 20 Hz export cannot resolve that ordering. The guard reduced
brake commands on 958 dry and 2,187 wet ticks. No loaded locks above 18 km/h
were detected in either guarded stop. Formula 1 also distinguishes a lock
from the flat spot it can produce. [Formula 1 glossary](https://www.formula1.com/en/latest/article/f1-glossary-k-o.6g2hrWHA2pyxbXoe8FT9Db)

For scale, Brembo gives 103 m and 2.19 s from 289 to 92 km/h at Suzuka
Turn 16 in 2024. [Brembo Japanese Grand Prix circuit sheet](https://mediakit.brembo.com/component/phocadownload/category/520-inglese?download=2304%3A04-gp-giappone-suzuka-international-racing-course#page=1)
The simulated dry full window was 2.88 m shorter and 0.134 s quicker.
Vehicle, setup, driver, tyre history, line and braking onset differ. The
Apex interval starts as speed crosses 289, with pressure already building.
The comparison cannot validate brake capacity or set a tuning target.

## Heat, load and flex

Across the dry run, front-left tread peaked at 108.7 °C with full brake
and 83.7 °C with the guard. Corresponding rotor peaks were 237.6 and
291.9 °C. Wet full reached 97.6 °C on that tread but only 70.0 °C in the core.
The wet front-left rotor peak of 150 °C includes the warm start.

At 100 and 292 km/h on dry acceleration the front left carried 1,912 and
6,108 N. Suspension travel was 39.36 and 69.75 mm. Dividing load by the
[model's vertical tyre rate](../physics/src/vehicle.c), 200 N/mm scaled
with core temperature, gives static equivalents of 9.51 and 30.43 mm.
These estimates omit the damper term, load cap, local radius and road
profile. The public contact data are end-of-tick readings. Instantaneous
sidewall deformation, contact patch shape and substep extremes remain
unmeasured. This test does not establish human perception or hardware feel.

## Export checks

The first 69 CSV fields retain their order. The eight appended readings
are front left, front right, rear left, rear right for each of signed rad/s
and flat severity. A detached or unavailable wheel leaves blanks in both.
A stored solo lap survives staging, cancellation and a return to practice.
After the first accepted race tick it cannot substitute for race data.

A race counts accepted 400 Hz commands beyond the 120,000-command storage
limit. The separate 20 Hz recorder grows with elapsed driving. A synthetic
300.100 s test retained 6,002 rows and 960,000 stored command bytes. The
extra eight doubles cost 64 bytes per allocated row before formatting.
That adds 163,840 bytes to the initial 2,560-row recorder.
Long-session memory and export stalls remain unverified.

Run `worker/test/eighth-stop.test.js` and `worker/test/wheel-export.test.js`
with Vitest. Against a private practice server, use
`node tools/race-report-check.mjs <port> <output-directory> --drive`.
In local Chrome a keyboard launch reached 100 km/h in 3.195 s. The scripted
eight-car classification gave a race report and 64 telemetry samples
through 3.2 s. Only the start was driven.

In a second local test, seed the recorder with a completed one-row solo
lap at 1.025 s, start a four-car Club race from pole and brake at 17 m/s.
Both runs gave 47 race samples. Before this fix (4ad315d) pressing X while
paused downloaded just the old row. After the fix all 47 rows through
2.35 s matched the kernel. Early throttle and the subsequent red flag
were scripted. The results button fit at 320, 390, 844 and 1200 px.
The pause shortcut, results click, Enter at 390 px and download after
seeking in the race replay gave identical files. Returning to solo
restored the prior row.

Online practice has a separate pause interface. Calling the download
handler directly on a local practice grid yielded 28 matching rows
through 1.4 s with no flat spots. This tests the local prediction
recorder only. No online export UI, authoritative network trace or
physical-controller result is implied.
