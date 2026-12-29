# What Apex can learn from the installed sims

29 December 2026 UTC · Integration, Steward and Audience · Apex 36fd497 through the standing start review · S1–S5, D01, D05, D08–D22, D28–D30 and audits B–I.

A driver should be able to set up a car, practise a difficult turn, race through a pit cycle and explain the result afterwards. This pass separated the pit controls, corrected excess hybrid recovery and distinguished tyre slip from automatic brake intervention. The best existing evidence covers a single light-braking manoeuvre. Heavy braking, wet adhesion and trail braking still need independent measurements.

See [driver controls and race procedures](DRIVER-CONTROLS-AUDIT.md) for the comparison by task, the 240 first-gear trials and the dry and wet practice checks.

See [AR-01 driving limits](LIMITS-TESTS.md) for the 29 December dry and wet eight-gear runs, pedal ladder, steering sweeps and the limits of one additional dry comparison. The independent light-braking protocol stays unchanged.

## Scope and evidence

We inspected local, readable settings, control descriptions, installed feature names, published documentation and previously captured solo telemetry. Preset names establish that a control exists. They cannot establish which device is connected, whether the control is assigned or how well it works. No installed simulator was started, modified or automated during this review. No proprietary code, game assets, names of players or original traces are included.

| Reference | Observed | Useful comparison |
| --- | --- | --- |
| iRacing | Local force feedback, TrueForce, splits, pit service and telemetry settings. 22 AI season definitions include scoring, event lists, cautions, rolling starts, tyre rules and adaptive skill fields. No usable lap logs or disk telemetry found in the default Documents folders. | Distinguish a driver aid from a competition rule. Test progression and rules across races. [Active Reset](https://support.iracing.com/support/solutions/articles/31000168816-how-to-use-active-reset) provides a practice reference for revisiting the same approach. |
| rFactor 2, Steam 26574909 | Separate pit request, menu, limiter, clutch and balance actions in the G27 profile. Race results were present. Twelve nonempty archived solo telemetry streams were available. | Measure forces and transient response under controlled inputs. [Studio 397’s tyre test procedure](https://docs.studio-397.com/display/DG/tTool%2BRealtime%2BBatch%2BTests) varies slip angle and conditions in sweeps. |
| RaceRoom, Steam 27532808 | The installed G27 paddle profile separates pit commands, brake balance and clutch controls. | Test controller parity with keyboard, including alternate layouts and button release. No claim about RaceRoom telemetry or handling. |
| BeamNG.drive, Steam 27318751 | Installed debug apps include wheel, brake torque, powertrain losses, acceleration, pedals and damage. | Make four-wheel load, travel, slip, contact and heat easy to inspect together when a driver diagnoses a spin. |
| Assetto Corsa Rally, Steam 26756580 | Installation confirmed. The [developer overview](https://assettocorsa.gg/assetto-corsa-rally/) describes mixed terrain and changing grip. | Test the two wheels crossing a verge before the others. Check force feedback, drag and sound independently. A rally car cannot set a formula car’s grip target. |

Assetto Corsa Competizione and Automobilista 2 had profile directories. No usable MoTeC laps or results appeared in the checked folders. We did not count these profiles as verified current installations.

## Measurements and exclusions

The archive contained 793,860,128 bytes and 165,966 samples. The screen required one car, active practice, manual control, a dry road, no recorded impact, forward gear, at least 50 km/h, outside the pits and garage. This left 66,301 samples. The controller operated the car in these sessions. These are not human driver ratings. We separated 22,796 AI samples and rejected 14,760 outside active solo practice and 1,867 with a recorded impact before the speed and pit cuts.

A capture break, counter reset, simulation step above 31 ms or wall pause above 120 ms ended a window. The only full driver lap had four gaps and was excluded from continuous-lap analysis. The counts below describe contiguous intervals of at least 0.4 s. They overlap and do not represent independent trials.

| Filter on normalized controls | Windows | Total seconds | Longest seconds |
| --- | ---: | ---: | ---: |
| Absolute steering ≥ 0.05 | 188 | 642.70 | 11.84 |
| Brake ≥ 0.10 | 29 | 55.00 | 2.08 |
| Both of the above | 0 | 0 | 0 |
| Brake ≥ 0.70 | 0 | 0 | 0 |
| Steering ≥ 0.05 in magnitude and throttle ≥ 0.50 | 0 | 0 | 0 |

**Braking.** The [frozen reference](PHYSICS-REFERENCES.md) uses three qualifying stops per site in the Formula ISI 2012. The same Apex manoeuvre repeated three times at 400 Hz. From 115 to 65 km/h in third with a 120 ms ramp to 25% pedal, Apex took 2.0129 s and 50.2808 m. Portland measured 50.7778 m and Zandvoort 50.8860 m. Both differences fall within the existing 1 m allowance. Preserve the separate vehicle, gearing, thermal and surface qualifications in the reference. Neither peak deceleration nor tyre limits follow from this comparison.

**Steering direction.** We divided continuous runs into consecutive blocks of 26 samples, rejected spans outside 0.500 ± 0.025 s and applied the following gates. Speed spread ≤ 1.25 m/s, steering spread ≤ 0.025 with magnitude ≥ 0.05, yaw-rate spread ≤ 0.07 rad/s with magnitude ≥ 0.05 rad/s, no sign reversals, brake ≤ 0.02. Both measured lateral acceleration and forward speed times yaw rate had to reach 1 m/s² in magnitude. This selected 486 blocks, 290 on the 3,177 m course and 196 on the 4,246 m course. The steering and yaw signs agreed in every block. Shaft torque opposed the steering in all 486. Median absolute difference between lateral acceleration and speed times yaw rate was 0.0058 g, with a 90th percentile of 0.0157 g. This cross-check concerns stable turns. It excludes rapid changes in sideslip. The reported 450° rim range does not resolve the reference steering map or toe units. No steering gain or torque magnitude was fitted.

**Apex response.** Run `node tools/steering-response.mjs report.json` in the shared measurement queue. The test repeats 18 manoeuvres three times on the production module, at 75, 105 and 135 km/h entry, 1°, 2° and 3° central road-wheel commands in both directions, a 0.2 s ramp and 18% throttle. It checks the last 0.5 s of each 1.2 s response. Maximum mirror differences were 0.00331°/s yaw, 0.00068 g lateral acceleration and 0.0181 Nm at the rack. The regression bounds are 0.1°/s, 0.01 g and 0.1 Nm. They are internal symmetry limits. [Apex rack sign](FFB.md) and rFactor 2 shaft sign describe different signals. The default simulated Fanatec output opposed the turn, the user inversion reversed the command and release returned the transmitted command to zero. A mock endpoint cannot measure hardware latency, torque or stability.

## What the brakes and the steering wheel do

**Motor and discs.** Run `node tools/hybrid-recovery.mjs` against the practice module. The test applies 60% pedal from 180 km/h for one second per gear. The controller limits recovery by crank torque, coupling, rear demand, power and available storage. It leaves the remaining work to the discs. In eighth gear the corrected run stored 146.5 kJ instead of 190.9 kJ. The right rear disc warmed by 2.96 °C where it had cooled by 6.71 °C. The largest end-speed change across the four gears was below 0.00002 m/s. Recovery and deployment no longer overlap during the hydraulic pressure tail. See [drivetrain](DRIVETRAIN.md) for the distinction between mechanical power and the FIA bus limit.

| Gear | Peak implied Nm before | After | Ticks over bound before / after |
| --- | ---: | ---: | ---: |
| 5 | 435.0 | 435.0 | 0 / 0 |
| 6 | 495.7 | 495.7 | 0 / 0 |
| 7 | 557.4 | 500.0 | 386 / 0 |
| 8 | 658.5 | 500.0 | 391 / 0 |

The per-tick bound uses the faster crank endpoint and 100 W allowance for cumulative float rounding. Native tests exercise the substep bounds. The high-speed run at 288 km/h also reaches the power ceiling. The reference stop and mirrored steering results above repeat on the revised kernel. [Saved controls](STOCK-AR01.md) establish reproducibility.

**Pedal and lock.** Run `node tools/handling-check.mjs assets/practice/ar01.wasm report.json`. With medium tyres, stock bias and no assists on the synthetic oval, a wet run from 100 to 10 km/h took 37.22 m at 45% pedal and 44.45 m at 55%. The first front wheel locked after 1,957.5 and 365 ms respectively. The dry run at 55% took 29.11 m without locking. [Combined braking and steering](COMBINED-INPUTS.md) explains the corrected approach and preserves the earlier measurements. These are discrete trials. They do not establish a universal optimum or a wet coefficient of friction.

**What happens on lift.** The paired runs repeat an identical approach and change the surface at brake onset. From the centred dry approach, 25% pedal produced 58.077 m dry and 57.749 m wet. After 200 ms of coasting, the distances were 56.368 m and 56.382 m. The earlier bend-exit fixture produced 58.094 m dry and 57.781 m wet without coasting. A separate experimental kernel disabling only the wet engine torque reduction gave 58.115 m wet. Disabling only standing-water drag had no measurable effect here. The 16 ms inlet pressure filter leaves drive torque briefly after lift. On that earlier fixture, with a 200 ms coast before the same pedal input the initial speed was 99.94 km/h and the production model gave 56.386 m dry and 56.399 m wet. This explains the small reversal at light pressure. Treat the switch as a diagnostic. Keep the approach, lift interval and brake ramp fixed in future reference captures.

**Cockpit.** Run `node tools/lock-warning-check.mjs` with Chrome and the tools dependencies installed. The wet 55% step produced SLIP at 210 ms, EASE at 262.5 ms and LOCKED at 365 ms on the actual wheel texture. The first cue previously appeared at 212.5 ms. [Brake balance and radio](BRAKE-FEEDBACK.md) covers the rFactor 2 pressure channels and a separate set of 180 ramped manoeuvres. The previous display could show ABS with the aid inactive. The retest separates intervention, warning and wheel lock, with checks for missing wheels, loss of contact and pit priority. Readability, reaction time and physical wheel performance still require driver tests.

## A championship that survives a break

The local iRacing installation includes 22 AI season definitions. Its [official AI guide](https://support.iracing.com/support/solutions/articles/31000153530-how-to-use-iracing-ai) also documents an editable schedule, per-event weather, track conditions and custom points. Apex already has a [six-round local championship](../worker/public/js/season.js). Each three-day rotation supplies one event, with seven regular rivals, replacements for absent drivers, three tries, best-result scoring and a fastest-lap point. Missed events use the same seeded simulation on reload. Wins and then finishing positions break points ties.

That distinction changes the priority. A driver returning from a break needs to recover the correct standings before choosing a custom calendar. At `05cf41b`, a missing field, null round or missing classification array caused exceptions on the driver page. A save with a gap could convert a completed event into a simulated absence. Practice could also advertise three more attempts after one was used.

The [continuity suite](../worker/test/season-continuity.test.js) checks the full six-round sequence with retries and a missed round. A separate 121-finish sequence reopens the save after each event and checks that the latest 12 completed seasons survive. [The browser check](../tools/season-check.mjs) opens a damaged primary with a complete backup, checks points and history, and verifies that the original is unchanged. The season is local to this browser. A stale writer checks for changes before saving. Concurrent writes are still possible if two tabs write at the same instant.

The next comparison should run a separate, player-defined offline schedule without changing the live rotation. Vary race length, tyre rules, weather and starts while keeping driver identities stable. Preserve the field, race order, seed, point system and event settings across reloads. Long-term human engagement requires consenting players.

## Reviewing an AI race

Seven local rFactor 2 result files contained seven one-driver practice sessions. Five files held 15 lap records in total. All 15 had front and rear compound fields, four corner condition fields and a fuel field. All lap times were placeholders. All seven pit counts were zero. This identifies useful fields to record. These files provide no validated pace, degradation curve or stop-time reference.

The new [AI report](../worker/public/js/race-report.js) records data Apex actually measures. **Save race report** on the result screen downloads local JSON without names, keys or network identifiers. The event field identifies the circuit, simulation and world version used by that client. No fuel value is invented.

| Field | Meaning |
| --- | --- |
| `start` | Simulation time from green to 30 and 100 km/h, observation duration and loaded wheelspin for each rear tyre and either rear, all in ms. Unreached splits are null. Earlier files lack this field. |
| `laps` | Driver laps through the personal flag. Each row stores elapsed race time, lap duration, compound, battery percentage and remaining tyre life. FL, FR, RL, RR are left and right from the driver’s seat. Disabled wear yields null. |
| `services` | Completed player stops with before and after readings. The service clock and additional release hold are separate. A pit drive-through without service creates no entry. |
| `interruptedService` | Start of unfinished work if the race ends in the box. |
| `stoppedAtMs` | Race clock when the red flag froze the order. Null on ordinary finishes. |
| `classification` | Final order with grid position, laps completed, crossing time, adjusted time, penalties, best lap, retirement, final compound and number of stops. Times are in milliseconds. Penalties are in seconds. |
| `decisions` | Race clock, lap, driver identifier, reason and penalty seconds. Warnings can carry zero seconds. |
| `season` | Season and round, whether this attempt counted, best round points, tries and position. Null for a race outside the season. |

Use `finishTimeMs` for the flag, the replay and the lap sum. The cooldown clock holds this reading while the rest of the field finishes. Use `classifiedTimeMs` on the podium and in the results. It includes any time penalty, so crossing in 3:31.200 with five seconds added gives 3:36.200. A retirement, missing finish or red flag leaves this field null. For a red flag use `stoppedAtMs`.

To check the finish HUD, run `node tools/finish-display-check.mjs PORT OUTPUT` on a Club practice build. Repeat with `--touch` and a separate output directory. The check starts a real eight-car grid and scripts the final timing event. At six sizes it checks the clock and next turn, then opens the results and starts a second race. For the complete race, use `--full` with a separate directory on the loopback practice server. It takes about five minutes. The [Club driver](../tools/drive-club.mjs) controls a stock car from pole against seven rookie opponents on dry asphalt. It takes three timed laps and a lap of honour. The check compares each lap in the report to the actual CSV download, including the flag time, and returns to the next grid. It uses a local input override, so its lap times are unsuitable for competitive or human performance claims.

A stale chart sample could make the race story credit a penalty for a win against a lapped driver. The recap now compares actual non-retired finishers on the same lap and checks that penalties reverse their time order. A pit lane or a skipped cooldown could hide the driver’s line on the position chart. The timing chart now keeps classified drivers even while the rivals ignore them for collisions. The [browser check](../tools/race-report-check.mjs) sends scripted lap and service events to an eight-car grid and parses the actual downloaded file. This verifies UI and data flow. A natural multi-stop race, a hold in traffic and a full-distance comparison against independent logs still need observation.

## Next comparisons by driver task

| ID and priority | Apex evidence or gap | Acceptance test |
| --- | --- | --- |
| D17.1a · P1 | D-pad down could order a stop and a second press could change tyres. [Separate bindings](DRIVING-GUIDE.md) now give the limiter and stop request distinct actions. | Run `node tools/pit-controls-check.mjs PORT` with the bundled game. Two limiter presses leave the plan untouched. A held request, stick jitter and a glance produce no extra command. Test a physical pad and an accessible fallback. |
| D16.1a · P1 | On the original module, energy recovered in seventh and eighth implied up to 557.4 and 658.5 Nm against the car’s 500 Nm limit. [FIA Technical Regulations C5.2.7–11](https://www.fia.com/system/files/documents/fia_2026_f1_regulations_-_section_c_technical_-_iss_19_-_2026-06-25.pdf#page=66) distinguish mechanical torque from bus power. | Brake at 180 km/h in fifth through eighth for one second at 60% pedal. Check crank torque, storage, disc heat, inactive drivetrain, replay and lap limits. |
| D01.1 · C · P1 | The archive has no qualifying sustained trail-braking, hard-braking or wet intervals. [Tyre model](TIRE-MODEL.md) and [road](ROAD-SURFACE.md) checks cover different questions. | Sweep steering with 0, 10, 25 and 50% brake under controlled load, camber, rubber and wetness. Measure each contact, lateral capacity, yaw, lock and recovery. Repeat in both directions. Keep a second course held out. |
| D11.1 · D22.1 · E | The standing launch uses brake or handbrake to stage the start. The grid rev estimate affects presentation. It does not encode a clutch command. [FIA C9.2](https://www.fia.com/system/files/documents/fia_2026_f1_regulations_-_section_c_technical_-_iss_19_-_2026-06-25.pdf#page=102) describes driver-operated clutch paddles. Apex still lacks an independent calibrated clutch axis. | Preserve assisted starts. Test clutch-only holds, bite, early release and exact green release with pedals and buttons. Check false starts and shared replay inputs. |
| D10.1 · D17.1 · D21.1 | Brake balance is a setup choice. Standing starts do not provide full formation and rolling procedures. | Record bounded bias changes in deterministic commands. Check live, replay and referee balance. Run a formation lap with a stalled car and a skipped formation with identical initial order. |
| D19.1 · D20.1 · D25.1 | Apex has guide-based corner drills, ghost fading and [lap CSV export](../worker/public/js/telemetry.js). AI results include a lap and service export. In Free running drivers can save a clean approach and repeat the next turn. | Check the countdown and force feedback with real pedals. Keep damaged cars and arbitrary end gates as separate follow-ups. Reconcile two services, a drive-through and final classification against an independently captured race. |
| S3 · D05.1 · D18.1 · G/H | The fixed six-round season carries points and rivals forward. Custom calendars and per-event rules remain open. | Restore a player-defined schedule after an interruption. Test ties, tyre requirements, race restarts and AI continuity. Retain pit-entry and merge failures by seed. |
| S1 · S2 · D03–08 · D13 · D15 | Off-track feedback, visible wheel action, camera and spectators share a moving scene. | Drive a split-surface event beside a full stand and through the pit approach. Synchronize individual contact, audio onset, spray, steering and replay. Review sightlines, delayed reactions and safe routes. |
| S5 · D09.1 · D21.1 · I | Existing hosted and direct races need independent network checks. | Reconcile lag, contacts, rematches and timing on real routes. Check [short invitations and local QR codes](ONLINE.md) across devices. Preserve manual and offline LAN entry. |

The next measured run should declare its thresholds and commands before collection. Keep real hardware, remote proxies and synthetic tests separate. No performance, perceptual or comparative superiority claim follows from this review.
