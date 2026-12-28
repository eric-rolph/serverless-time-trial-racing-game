# Comparing steering, braking and suspension

The [library](../physics/references/) records small, repeatable manoeuvres. A historic FISI 2012 is useful for diagnosing response shapes. Its acceleration, braking limits, grip and steering loads do not set 2026 Formula One performance targets.

## First measured comparison

[Edition 2](../physics/references/rf2-v2.json) measures slowing from 115 to 65 km/h in third gear with a 120 ms rise to 25% brake. [The baseline](../physics/references/rf2-v2/0001.json) uses the production Apex car at `5d7203d`. The earlier Apex-only edition remains closed.

| Source | Distance, m | Time, s | Mean deceleration, g | Peak 200 ms mean, g |
|---|---:|---:|---:|---:|
| Apex baseline (`5d7203d`) | 39.975 | 1.595 | 0.887 | 0.958 |
| Apex accepted ([`0002.json`](../physics/references/rf2-v2/0002.json), `#166`) | 49.211 | 1.970 | 0.719 | 0.780 |
| Apex accepted ([`0003.json`](../physics/references/rf2-v2/0003.json)) | 50.281 | 2.013 | 0.703 | 0.764 |
| rFactor 2, Portland | 50.778 | 2.043 | 0.693 | 0.747 |
| rFactor 2, Zandvoort | 50.886 | 2.047 | 0.692 | 0.752 |

In the accepted calibration ([`rf2-v2/0002.json`](../physics/references/rf2-v2/0002.json), PR `#166`), Apex stopping distance moved from 39.975 m to 49.211 m (**+9.235 m closer** on both Portland and Zandvoort, leaving −1.57 m and −1.68 m respectively) and stopping time moved from 1.595 s to 1.970 s (**+0.374 s closer**).

The next calibration reduces demand below half pedal. It preserves the original value and slope from half pedal upward. The 25% stop gets another 1.070 m and 0.043 s closer on both tracks. Residual distances are −0.497 m at Portland and −0.605 m on the held-out Zandvoort trials. Both are inside the 1 m allowance. The gains in mean and peak deceleration are smaller than their uncertainties. Wet grip, kerb response and high-speed balance need separate trials.

Each value is the median of three runs. The Apex command and state hashes repeated exactly. The FISI covered 50.758–50.814 m at Portland and 50.852–50.903 m on the full Zandvoort 2021 layout in package 2.62. On its own test road, the original Apex baseline covered **10.80 m less than the Portland median and 10.91 m less than the Zandvoort median**. The distance uncertainty allowance is 1 m per site. Time and mean deceleration describe the same speed change.

Each FISI run started from the garage with the default setup, 203 L of fuel and Super Soft tyres. Only the first prescribed application on each out lap counts. The three Portland runs followed a pilot. The Zandvoort group includes the first drive under the same protocol and two independent repeats. One interrupted Portland departure, the earlier second-gear trials with excess filtered throttle and all later applications within a run are excluded. Recorded temperatures at brake onset across all four corners of all six runs were 310.7–312.6 °C. Filtered throttle peaked near 2% with the accelerator released.

Both sites show a stronger partial-pedal response in Apex. The brake commands pass the timing checks below, but the cars can deliver different wheel torque. Entry speed corresponds to about 5,019 rpm in Apex and 10,576–10,586 rpm in the FISI. Check coasting, pedal maps, brake temperature, mass and gearing before changing the car. This baseline establishes no gain or deficit in maximum braking. Steering, suspension and wheel force remain outside this comparison.

## Run a comparison

Choose **Simulation checks → audit** in GitHub Actions for the portable checks, or **reference** to require measurements. The public Linux jobs have read-only permissions, use the checked-in WebAssembly binary and publish a table in the summary and a single JSON object in the job log. The reference job has no package installation, service, cache or artifact upload. Git contains the permanent experiment history. No game installation is required by the verifier.

For local verification on Node 22, run the following through the shared PC queue when applicable. Paths for generated reports should point outside the library.

```sh
node --test tools/reference/*.test.mjs
node tools/reference/verify.mjs --out /tmp/result.json --report /tmp/result.md
node tools/reference/verify.mjs --require-reference
```

Use `--kernel path/to/experimental.wasm` for an isolated development sample. The CLI checks the stock binary against the car data digest by default. A kernel variant must retain the state ABI and setup protocol. Only a checked-in release kernel can be used for a baseline or acceptance.

## What a run measures

* The probe prepares a dry car on medium tyres at stock wing, gearing and brake balance. No wear, boost, DRS, control aids or mid-test gear changes. Entry requires a settled 200 ms speed window within 0.25 km/h. Only preparation uses a speed controller. Measurement uses explicit quantised commands.
* Three fresh 400 Hz runs must agree exactly, including the command and vehicle-state digests. The ordinary fixtures run left and right at 100 and 150 km/h, 40% and 70% braking from 180 to 80 km/h, and a 20 mm rise paired with a flat control on identical commands. The v2 road uses the production contact model and road texture.
* Steering uses the actual mean front wheel angle. Positive yaw and lateral acceleration mean left. The final half-second captures transient response after the ramp. Peak acceleration is the most extreme signed 200 ms moving mean. Horizontal distance integrates speed between interpolated downward crossings. Average deceleration uses the same interval and 9.81 m/s².
* A synthetic rise cannot establish real-world kerb accuracy. Compare spring travel to the settled position. Keep suspension and vertical peaks out of scoring until surface profile and bandwidth match. The FFB column measures torque at the Apex rim before device processing. A steering shaft reading and a normalised force command cannot substitute for that channel.

## Admitting a measured edition

Use controlled offline sessions. Keep recordings, screenshots, player details, installation paths, game files, tools that operate the game and plug-ins outside the repository. Add only a reviewed `physics/references/rf2-vN.json` and its associated numeric experiment records. The schema in [library.mjs](../tools/reference/library.mjs) restricts every key, unit and label. A new edition starts with a fresh baseline. Existing records are append-only on pull requests.

1. Record the simulator build, car, package versions, [telemetry interface](https://github.com/TheIronWolfModding/rF2SharedMemoryMapPlugin), extractor version, controls and conditions. Prove the surface is dry and level, the wing closed, and assists disabled apart from any documented auto clutch. Verify steering lock and range independently. Use filtered steering, pedal and achieved speed. Wheel range alone does not establish a road-wheel angle.
2. Select the protocol on Portland, freeze it and repeat independently at Zandvoort. Never use the holdout to optimise a candidate. Each track needs 3–12 independently numbered trials per input, consecutive 50 Hz telemetry, matching controls and comparable setup, surface, fuel and temperature. Keep one gear throughout each test. The two circuits must agree on that gear and engine speed. Apex and rFactor 2 can choose different gears. Angle minima and maxima during the hold must be within 0.075° and RMS within 0.035° of the request. Treat unknown channels as missing. Withhold the case if the mandatory inputs are unavailable.
3. Store only the sanitised per-trial summaries and uncertainty in physical units. State measurement error separately from observed dispersion. The effective noise band is the maximum of the declared uncertainty, farthest repeat from the median and a conservative resolution floor. Bounds and floors are in `CHANNELS`. They are engineering guardrails, not estimates of statistical confidence.
4. For a steering test, compare speed at the end, over the final half-second and during the peak 200 ms acceleration window. Use only measurements matched within 1 km/h of every trial on both tracks. Losing a previously valid speed match blocks promotion. For travel diagnostics, compare ten 20 ms bins before the manoeuvre with the final twenty bins. Require the ramp to have finished before those twenty bins. Front and rear roll use outside minus inside on a turn and right minus left under braking. Pitch uses the mean front change less the mean rear change. Keep these diagnostics separate until the motion ratio, load and surface can be matched.
5. For braking, the falling speed crossing starts the distance and time measurement. Compare how long the pedal has already been rising, its fraction at the crossing and the integral of that fraction for the next 200 ms. Interpolate linearly at both ends. Do this with the filtered control in rFactor 2 and the applied command in Apex. The comparison describes input timing and demand. Hydraulic pressure, torque and grip may differ.
6. Allow at most one sample interval, half the time floor or the time to cover half the distance floor at entry speed, whichever is smallest. At 115 km/h this permits 15.65 ms. Convert that budget to pedal fraction using the requested rise rate and to fraction-seconds using the held demand. For a rise shorter than a sample, allow 0.02 pedal fraction. Every trial must fit all three limits for the original, previous accepted and candidate runs. A missed match excludes the stop from ranking. Losing an existing match blocks promotion.
7. Check the same Apex response on a level test road against each circuit’s repeats using the same edition, Apex protocol, test road and verifier as the original and prior accepted runs. The result reports reference ranges, medians, signed candidate error and the reduction in absolute error since each baseline. A positive gain means closer. Rank a gap only when it exceeds noise in the same direction on both tracks. Stopping distance, yaw and lateral response take priority over their secondary measures. Break ties by the smaller noise multiple across the tracks. Investigate car design differences before changing physics.

## Separate repeated stops from repeated approaches

Brake trials need one fresh garage departure per repeat. Assign each departure an anonymous integer within the study. Use only the first prescribed application on the test straight. Keep later stops for warm-up diagnosis. Grouping the second or third application with the first can hide a systematic change in response. A stint number records that selection. Verify the actual departures against the private recording before admitting the study.

For each application store the four rotor temperatures in °C at command onset, ordered front left, front right, rear left, rear right. Across **all** development and held-out trials, each corner must fit a 10 °C band. This is a conservative screening rule for repeatability within the reference car. It does not imply equal temperatures between cars or a universal brake-material tolerance. From 40 ms after measured pedal onset to the exit crossing, require raw throttle at most 0.003, filtered throttle at most 0.04 and clutch at most 0.02. Save those three maxima. Omit a trial if any channel is missing.

The optional `third-115` preparation tests 25% brake with a 120 ms rise from 115 to 65 km/h. Shift the Apex car into third above 103 km/h, settle for at least two seconds and start the ramp at 115.080 ± 0.004 km/h. Keep the full 200 ms precondition and the crossing-based input checks. This preparation is part of the case digest. The original seven tests keep their original preparation. Use the full 2021 Road Course in the Zandvoort 2020 v2.62 package. The National layout is a different circuit.

## Record every decision

Land the observer before admitting a measured edition. Use schema 3 and extractor `rf2-study-v2` for the new case summaries. Every edition still runs all seven original inputs and preserves prior measured scenarios. Introduce a new edition with exactly one baseline and no changes to the car. Run the comparison from the exact committed Apex revision. A recorded promotion must reference an ancestor present in the bounded checkout with identical physics and verifier files. Review the proposed JSON before staging the numbered record. Never commit a raw local report or a game installation folder.

```sh
node tools/reference/verify.mjs --record baseline
node tools/reference/verify.mjs --record observed
node tools/reference/verify.mjs --kernel path/to/experimental.wasm --record rejected
node tools/reference/verify.mjs --require-reference --record accepted
```

These are separate decisions. Use `baseline` once per edition, `observed` when a trial is inconclusive, and `rejected` for failed experiments. A regression still returns a failing exit code after saving the rejected result. Retain that record when reverting the experimental physics. Each numbered record includes the previous record digest, immutable reference and verifier digests, original and last accepted revisions, candidate revision, binary, command and state digests, comparisons, exclusions and disposition. A rejected or observed run never becomes the next baseline. A `check` is a preview only.

A gain must exceed noise at both sites on the same measure and remain positive at both ends of each uncertainty band. A regression beyond noise on either site against either baseline fails the comparison, including the least favourable endpoint. A passing comparison only makes the change eligible for review. Require the independent vehicle, brake, grid, delay, replay, determinism, referee and safety checks before merging. A measured edition or method change needs a new baseline and a new identifier. Do not splice improvement percentages across editions.
