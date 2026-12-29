# AR-01 driving limits

The 29 December 2026 baseline uses the stock medium tyre, default setup and kernel `9fce52b4` on `7c19cfb`. These are model measurements. The independent reference for light braking remains [the six first applications at two circuits](PHYSICS-REFERENCES.md). No new results enter that calibration.

## Acceleration and stopping

[Full gears](../tools/full-gears.mjs) runs a 9 km straight, no steering, boost, DRS, wear or ABS. The throttle steps to 100% from rest. The first six upshifts request 7,250 rpm. In seventh a two-second gain under 0.1 km/h triggers the shift to eighth. Without that rule the engine would stay in seventh below the threshold. Times are the first crossing to the nearest simulation step (2.5 ms). Hold eighth for 50 seconds.

A separate start lifts at 220 km/h, coasts for 100 ms and then requests 100% brake. Measure distance from brake application to the first sample at or below 0.5 km/h. Check for rollback for another 500 ms. To flag a near lock here, require ground contact, load above 250 N, at least 18 km/h, slip ≤ −0.90 and rolling speed at most 10% of road speed. Times below use the first qualifying 400 Hz sample. Both fronts reached that limit together. Neither rear did.

| Measurement | Dry | Wet |
|---|---:|---:|
| 0–100 km/h | 2.6175 s | 4.9325 s |
| 0–200 km/h | 6.1850 s | 11.3075 s |
| Seventh at shift request | 7,060 rpm | 7,066 rpm |
| Mean in eighth, seconds 45–50 | 293.870 km/h | 294.230 km/h |
| Speed at brake application | 219.086 km/h | 218.983 km/h |
| Time to 95% line pressure | 47.5 ms | 47.5 ms |
| First front near lock | 782.5 ms | 162.5 ms |
| Stopping distance | 87.06 m | 144.16 m |
| Stopping time | 3.5900 s | 5.7475 s |

Each of six pairs reproduced the command, telemetry and state trace digest. For the two crossover pairs, the trace through 20 s in eighth must match the corresponding constant-weather run before changing conditions. Switching to wet increased the final mean by 0.228 km/h. Switching to dry reduced it by 0.233 km/h. A difference of about 0.13 km/h remains between cars ending on the same surface. The rear tread temperature and sum of absolute lateral tyre forces changed together. Check alignment scrub, rolling work, water resistance and thermal history independently before changing drag or grip. This is a held-speed window, with no wind or racing traffic. It cannot establish terminal speed on a circuit.

## Heavy braking in third

[Brake envelope](../tools/brake-envelope.mjs) uses a 120 ms pedal ramp and interpolates the downward crossings of 115 and 65 km/h. It integrates horizontal speed between those crossings. It checks the unconditioned 25% stop against the reference command window, entry and exit hashes, time and distance. Each of 20 pedal settings starts from a new car, then repeats from a second new car. A second series does the same with three 45% conditioning stops before each measurement. Pressure at entry was zero in all 40 cases.

The 50 Hz diagnostic uses two consecutive observations exactly 20 ms apart within the crossing window. Each needs load above 250 N, slip ≤ −0.90 and rotation no higher than 10% of its own approach speed ratio. The first observation dates the event from pedal onset. Two consecutive zero readings are required to report stopped rotation. Missing observations invalidate the interval.

| Requested brake | Distance at 125 °C front discs | After conditioning, 135 °C | First front near lock, unconditioned |
|---|---:|---:|---:|
| 25% | 50.28 m | 50.20 m | None |
| 45% | 29.66 m | 29.60 m | None |
| 62% | 23.34 m | 23.28 m | None |
| 70% | 21.49 m | 21.44 m | None |
| 75% | 21.48 m | 22.68 m | 780 ms |
| 78% | 23.21 m | 23.62 m | 480 ms |
| 92% | 23.13 m | 23.34 m | 300 ms |
| 100% | 23.28 m | 23.67 m | 260 ms |

### Independent comparison and missing channels

One closed solo rFactor 2 Formula ISI 2012 practice capture at Portland Full Course contains 7,934 samples in 158.66 s with no detected gaps. A temporary controller drove the car in dry conditions, 17 °C air, 37 °C road, Super Soft tyres, normal wear and static RealRoad. Outside the pits in forward gear above 30 km/h the top gear used was third, peak speed 132.50 km/h, maximum **raw** throttle 51.95% and maximum raw brake 91.80%. All five apparent 100% filtered throttle samples occurred with zero raw throttle. No full-pedal or wet result from that simulator is available.

Three successive applications at 45%, 62% and 78% measured 34.52, 24.63 and 18.78 m over the same speed interval. Left-front rotor readings at application rose from 313 to 381 and 445 °C. Only the first stop began on a fresh approach. At 78% neither front showed sustained stopped rotation. Reject the 92% interval for distance because the approach ended before 65 km/h. In the partial record the right and left fronts showed stopped rotation at 79.58 and 78.14 km/h respectively, with the rears still rolling. Different brake hardware, temperatures, tyres, mass, control response and the lack of independent repeats prevent a calibration claim.

In the same capture, median left-front vertical deflection was 4.61 mm at 1,220 N (396 samples) and 11.82 mm at 3,126 N (374 samples). These bins use 65–115 km/h and all four loads above 250 N. The partial 92% stop took the right-front mean tread reading from 44 to a peak of 143 °C. The carcass stayed near 66 °C. The right-front wear channel ended at 0.99693. These observations describe a short stint. They cannot establish service life, contact-patch shape, lateral carcass flex, inner-layer temperature, graining, blistering or debris pickup. Keep those separate in future telemetry. See the [wheel fields and units](https://github.com/TheIronWolfModding/rF2SharedMemoryMapPlugin/blob/master/Include/InternalsPlugin.hpp#L118-L144).

RealRoad's [surface guide](https://docs.studio-397.com/pages/viewpage.action?pageId=37945632) distinguishes rubber on the racing line, marbles off it, dust and wet overlays. A visible overlay alone cannot establish a change in contact force. For the same seed and initial temperatures, measure per-wheel force at fixed load, slip and speed before traffic, after repeated laps, in rain, while drying and on crossing the line from a dirty shoulder. Retain a no-traffic control, a new-tyre control and the original validated command logs.

## Sustained grip

[Grip envelope](../tools/grip-envelope.mjs) sweeps 38 angles per condition, both directions, twice in reverse order. Each uses two seconds to settle before turning in over half a second. Evaluate the two seconds starting three seconds after turn-in. All 1,824 runs reproduced on reversal. Of 456 pairs, 373 qualified. The table shows the largest sampled mean among those pairs. Six of twelve curves showed both sides of a peak.

| km/h | Road | Boost requested | Accepted | Highest mean g | Leaders in each second, degrees | Later fall >0.08 g, degrees |
|---:|---|---|---:|---:|---|---|
| 80 | Dry | No | 27 | 1.560 | 7 / 7 | Open |
| 80 | Wet | No | 32 | 1.332 | 6 / 6 | Open |
| 120 | Dry | No | 33 | 1.949 | 5.5 / 5.5 | Open |
| 120 | Wet | No | 38 | 1.609 | 4.75 / 4.75 | 7 |
| 160 | Dry | No | 38 | 2.493 | 5.5 / 6 | 8.5 |
| 160 | Wet | No | 38 | 1.958 | 4.5 / 4.5 | 6.5 |
| 200 | Dry | No | 38 | 3.232 | 5 / 5 | 7 |
| 200 | Wet | No | 38 | 2.434 | 3.75 / 3.75 | 6 |
| 250 | Dry | No | 6 | 3.750 | 2.2 / 2.2 | Open |
| 250 | Dry | Yes | 22 | 4.042 | 3.75 / 3.5 | Open |
| 250 | Wet | No | 26 | 3.084 | 3 / 2.9 | Open |
| 250 | Wet | Yes | 37 | 3.091 | 3 / 3 | 4.5 |

The angles are requested road-wheel degrees. [Turn checks](../tools/steady-corner.mjs) reject speed excursions over 2 km/h, nonpositive lateral response, quarter-second spread over 0.08 g, yaw discrepancy over 0.025 rad/s, path error over 0.30 m or circle acceleration disagreement over 0.05 g. Each sampled load must exceed 250 N. Across directions require agreement within 0.01 g, 0.05 Nm of signed simulated rack effort relative to the turn, and 0.05° of mean absolute slip per axle. These are lab consistency limits. No physical steering device is measured.

A bracket requires a rise and fall each exceeding 0.08 g without crossing a rejection. The report also lists every eligible angle whose best quarter-second block reaches the strongest lower block bound within the 0.01 g mirror tolerance. This describes variation in one manoeuvre. It confers no statistical confidence. Without boost in the dry at 250 km/h, the next 2.25° run fell below 248 km/h. That leaves a power-limited lower bound.

At 80 km/h dry, 8° generated 1.601 g, but the inside front registered 10 ms at zero and 327.5 ms at or below 250 N. Keep the rejection. The 400 Hz trace samples the final substep. It cannot establish continuous contact during each of the four 1,600 Hz substeps. Investigate vertical loads, droop, steering demand, load transfer and the lateral falloff before calibrating to a limit.

## After the heat exchange correction

Revision `40fdea4`, kernel `7729201e`, 29 December 2026. Keep the tables above as the original baseline. [Heat transfer](TIRE-MODEL.md) between discs, cores and tread now charges the source and destination the same number of joules. The car also has a new local recovery operation. None of the three driving tests uses recovery. The dry manoeuvre comparison against the existing independent observations found no confirmed gain.

| New measurement | Dry | Wet |
|---|---:|---:|
| 0–100 km/h | 2.6175 s | 4.9325 s |
| 0–200 km/h | 6.1850 s | 11.3075 s |
| Mean in eighth, seconds 45–50 | 293.8700 km/h | 294.2312 km/h |
| Speed at brake application | 219.0863 km/h | 218.9835 km/h |
| Time to 95% line pressure | 47.5 ms | 47.5 ms |
| First front near lock | 795 ms | 165 ms |
| Stopping distance | 87.0543 m | 144.4047 m |
| Stopping time | 3.5900 s | 5.7525 s |

Both fronts reached near lock together. Neither rear reached it. Each of the six command, telemetry and state traces matched its repeat. After 20 seconds in eighth, the dry-to-wet run averaged 294.0997 km/h over seconds 45–50. Wet-to-dry averaged 293.9946 km/h. The wet advantage survives both controls. The sign is unresolved.

The third-gear test first registered a sustained front near lock at the tested 75% pedal command on the unconditioned set. The sustained-turn suite repeated 1,824 turns. It accepted 373 of 456 mirrored pairs and found six bracketed groups. All 12 groups retained their acceptance counts. Their best samples changed by at most 0.00136 g. At 250 km/h wet, the highest sample moved from 2.8° to 3° without boost and from 3° to 2.9° with boost. Both changes stayed inside the overlapping bands.

### Why the last few tenths need more testing

A diagnostic build of `e41ea07` reproduced the original four acceleration traces before probing individual forces. Switching weather at an identical dry state added 0.22835 km/h. Starting the two runs with different weather had already separated them by 368 m at the switch. Comparing only end speeds mixes tyre history with the position on the road.

Replaying dry core temperature into vertical stiffness alone removed 0.11472 km/h of the matched difference. Removing the wet lateral compliance term alone removed 0.14783 km/h. The effects interact, so adding the two figures would exaggerate the correction. In the dry control, body-normal downforce added about 35 kW along the path, while drag removed about 352 kW. Total aerodynamic work was still negative. See NASA's [force direction definitions](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/drag/).

Projecting downforce perpendicular to local airflow in a separate diagnostic from second 20 reduced the dry-start difference to 0.093 km/h but lost more than 10 km/h in both cases. Neither experiment changed the shipped force law. Compare opposite pitch at matched speed and ride height, then check independent dry speeds, wet starts and standing water. Keep load, pitch moment, tyre dissipation and aerodynamic work in the comparison. No new wet telemetry from another simulator was collected.

## Repeat the measurements

Run these commands separately through the shared queue. Use new output names. Each tool writes measurements, rejects and the input kernel identity. To compare an experimental AR-01 module, give its path after the first report name and before `--cross`. Keep the produced JSON with its commit. For a new physics revision, repeat all three, the [stock suite](STOCK-AR01.md) and the [independent light stop](PHYSICS-REFERENCES.md) before interpreting changes.

```sh
node tools/full-gears.mjs gears.json --cross
node tools/brake-envelope.mjs pedal.json
node tools/grip-envelope.mjs turns.json
```
