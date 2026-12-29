# Brake balance and what the driver hears

29 December 2026 UTC · Integration · S2, S4, D01.1, D08.3, D11.1, D12.1, D13.1, D16.1, D19.1, D20.1, D21.1, D22.1, D28.1, D29.1 and audits A, B, C, E, G and J

## Three quantities worth separating

* Brake balance sets how the model allocates the requested brake torque. In the AR-01, the stock front and rear torques are 2,250 and 1,630 Nm per wheel. The front setting rounds to 58%. A click transfers 38.8 Nm per wheel at maximum demand. The rear control can cap the request as the car slows. Temperature changes the pad response.
* The load on the front axle changes under braking. Measure its share by summing front tyre loads and dividing by all four loads over the same interval.
* The tyres produce the force that slows the car. For the comparison, integrate only opposing longitudinal tyre forces in the wheel frames. The front share can fall when the fronts slide. It excludes drag, normal forces, steering projections and ground slope.

At 100 km/h in a straight line on a wet test surface, these quantities moved in different directions. The rows use the same 55% brake command. Force and load are ratios of sums from just after 350 ms through 600 ms. Lock time covers the full second.

| Front setting | Front load | Front share of braking force | At least one loaded tyre locked | Radio eligible |
|---|---:|---:|---:|---|
| 54% | 55.69% | 66.70% | 0 ms | No |
| 58% | 52.89% | 56.42% | 122.5 ms | No |
| 62% | 51.21% | 49.31% | 300 ms | Yes |

Moving the balance forward in this manoeuvre made the fronts lock for longer. A single straight stop cannot identify the best setup in a turn.

## Local reference

The [historical solo sample screen](SIM-REFERENCE-REVIEW.md) retained 66,301 moving samples from 12 rFactor 2 recordings. Requiring at least 0.4 s of uninterrupted filtered brake at or above 10% yielded 29 intervals totalling 55.00 s and 2,779 sampled instants. All interval medians rounded to 25% command. The per-interval duration runs from first through last timestamp. The sample count includes both endpoints.

For every retained sample the pressure channels on each axle matched left to right. The rear pair's share of the four pressure readings equalled the 45% rear balance channel. Half the sum of all four readings equalled 0.75 times the filtered pedal. Both residuals were below 0.000001. Front tyre load share ranged from 45.75% to 54.81%, with sample median 50.46%. The calculation treats the four normalized wheel channels in front pair, rear pair order. No channel here measures actual pad torque.

These comparisons concern the historical Formula ISI 2012 car, dry running and one setting. The repeated low-pedal data give no basis to transfer the bias, pressure gain or tyre limits to the AR-01. Independent heavy stops, trail braking and wet runs remain open. The archive was read without launching or altering any simulator. No recordings are distributed.

## Reproducing the observer test

Use the shared queue. From the repository root run `node tools/brake-report-check.mjs results.json` with a fresh output path. The public practice kernel starts with 9fce52b4. Use `node tools/lock-warning-check.mjs` with the tools dependencies and Chrome to inspect the instrument separately.

The [straight section of the oval](COMBINED-INPUTS.md) starts each unassisted medium-tyre test. Combine dry and wet with 100 and 160 km/h, three bias choices, straight or ±3° steering demand, and 25%, 45%, 55%, 70% or full brake. The steering command ramps to its target over 250 ms. Ramp the brake for 100 ms, hold until 600 ms, release by 700 ms and observe until one second. Each of 180 manoeuvres ran twice with identical output and final hash. The script records the actual entry speed, forces, ticks and per-wheel intervals in FR, FL, RR, RL order. Time intervals include the start tick and exclude the end. This test uses a ramp. The separate steering display test applies an immediate 55% command.

* **95** manoeuvres had at least one measured lock. The old radio check qualified **103**, using a sustained 35% front slip cutoff even on dry pavement. Eight cases had no loaded-wheel lock. Thirteen had a lock without a qualifying continuous front interval at speed.
* **82** met the revised radio rule. A left turn at 160 km/h on wet asphalt with stock balance and a 55% command gave 72 consecutive front-left ticks, or 180 ms. Its mirror affected only the right front. At 100 km/h in the stock straight wet stop the two front locks overlapped. Each lasted 122.5 ms. Their union also lasted 122.5 ms.
* The legacy calculation and the new one each produced consistent eligibility at 24, 60 and 165 Hz in this matrix. The old display timing introduced a risk, with no frame-dependent case demonstrated in these 180 runs. Separate edge tests cover 71 and 72 samples, interrupted readings, alternating wheels, missed ticks, late collection and reset.
* Each qualified tyre's nominal tread speed was at most 1.10% of forward speed in the test. No rear lock was observed in this matrix. Test rear locks and other speeds independently. The slip threshold sets a near-stop criterion and does not prove zero angular velocity.

The observer checks contact, command, hydraulic pressure, shaft speed, at least 99% braking slip, load above 250 N and speed above 10 km/h. A radio candidate requires 180 ms on the same front tyre above 16 m/s. The 110 ms audio hold cannot extend the measured duration. Silence, priority, damage, pit and flag rules still govern delivery. A recording suggesting an earlier brake point requires the driver to have braked earlier on a matching clean personal best and to be going slower on that reference at this location. Confirm speech intelligibility and usefulness with drivers. The timing and eligibility tests establish neither.

## Turn debrief

A 180 ms lock can fall between two of the 640 chart stations. The live lap now remembers the station occupied when the same front tyre reaches 72 continuous qualifying ticks, even if the renderer already collected the radio event. It keeps the plotted samples unchanged. Brief hops and alternating wheels do not add up to a lock.

For the debrief to highlight a lock, the turn must lose at least 80 ms against the reference. The approach through the apex and the interval from the confirmation station to the apex must each lose at least 80 ms too. An off-track excursion takes priority. This establishes when the loss occurred to within the chart spacing. A lock alone cannot explain the whole time difference. Graphs without live confirmation retain their three-station fallback.

In a dry stock GP guide lap on the 7729201e kernel, applying full brake and zero throttle for 210 ticks from tick 4222 produced 171 consecutive locked ticks on the front left, but just one sampled lock. Of the 532.5 ms lost in T1, 495 ms had accrued by the apex. The debrief now highlights the front lock instead of recommending earlier throttle. The guide resumed control after the imposed input. See `worker/test/entry-lock.test.js` for synthetic timing, reset and release checks.

## Compatibility

The [driver controls survey](DRIVER-CONTROLS-AUDIT.md) identifies live brake adjustment as an open request. [FIA 2026 C11.1.4](https://www.fia.com/system/files/documents/fia_2026_f1_regulations_-_section_c_technical_-_iss_19_-_2026-06-25.pdf#page=119) describes direct driver input and rear-control exceptions. The local controller profiles establish available actions across classes. They give no evidence for a particular increment or automatic change by corner. The online pedal format already assigns 0x20 and 0x40 to retirement and ABS. A future change needs explicit protocol and kernel support, signed log validation across clients and the referee, and tests of older logs and events.

The changes here leave the physics, log format, bindings and online controls alone. Rebuild previously cached lap graphs from the recorded inputs so old slip warnings cannot become lock advice. The compact race replay flag lacks detailed tyre evidence. It appears as **Slip** during playback.
