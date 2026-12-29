# What Apex can learn from the installed sims

29 December 2026 UTC · Integration, Steward and Audience · Apex 36fd497 · S1–S5, D01, D05, D08–D22, D28–D30 and audits B–I.

A driver should be able to set up a car, practise a difficult turn, race through a pit cycle and explain the result afterwards. The most urgent gaps found in this pass concern the pit controls and hybrid braking. The best existing evidence covers a single light-braking manoeuvre. Heavy braking, wet adhesion and trail braking still need independent measurements.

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

## Next comparisons by driver task

| ID and priority | Apex evidence or gap | Acceptance test |
| --- | --- | --- |
| D17.1a · P1 | D-pad down could order a stop and a second press could change tyres. [Separate bindings](DRIVING-GUIDE.md) now give the limiter and stop request distinct actions. | Run `node tools/pit-controls-check.mjs PORT` with the bundled game. Two limiter presses leave the plan untouched. A held request, stick jitter and a glance produce no extra command. Test a physical pad and an accessible fallback. |
| D16.1a · P1 | On the original module, energy recovered in seventh and eighth implied up to 557.4 and 658.5 Nm against the car’s 500 Nm limit. [FIA Technical Regulations C5.2.7–11](https://www.fia.com/system/files/documents/fia_2026_f1_regulations_-_section_c_technical_-_iss_19_-_2026-06-25.pdf#page=66) distinguish mechanical torque from bus power. | Brake at 180 km/h in fifth through eighth for one second at 60% pedal. Check crank torque, storage, disc heat, inactive drivetrain, replay and lap limits. |
| D01.1 · C · P1 | The archive has no qualifying sustained trail-braking, hard-braking or wet intervals. [Tyre model](TIRE-MODEL.md) and [road](ROAD-SURFACE.md) checks cover different questions. | Sweep steering with 0, 10, 25 and 50% brake under controlled load, camber, rubber and wetness. Measure each contact, lateral capacity, yaw, lock and recovery. Repeat in both directions. Keep a second course held out. |
| D11.1 · D22.1 · E | The standing launch uses brake or handbrake to hold revs. It lacks an independent calibrated clutch pedal. | Preserve assisted starts. Test clutch-only holds, bite, early release and exact green release with pedals and buttons. Check false starts and shared replay inputs. |
| D10.1 · D17.1 · D21.1 | Brake balance is a setup choice. Standing starts do not provide full formation and rolling procedures. | Record bounded bias changes in deterministic commands. Check live, replay and referee balance. Run a formation lap with a stalled car and a skipped formation with identical initial order. |
| D19.1 · D20.1 · D25.1 | Apex has guide-based corner drills, ghost fading and [lap CSV export](../worker/public/js/telemetry.js). A player-selected mid-lap reset with complete vehicle state and a multi-stop stint report remain separate needs. | Restore the same approach, temperatures, damage and battery in practice only. Prevent ranked submissions from restored states. Reconcile two services, a drive-through and classification against replay. |
| S3 · D05.1 · D18.1 · G/H | Track rotation and AI races do not demonstrate linked seasons, points or field continuity. | Save a seeded three-round championship and restore it after an interruption. Test ties, tyre requirements, race restarts and AI continuity. Retain pit-entry and merge failures by seed. |
| S1 · S2 · D03–08 · D13 · D15 | Off-track feedback, visible wheel action, camera and spectators share a moving scene. | Drive a split-surface event beside a full stand and through the pit approach. Synchronize individual contact, audio onset, spray, steering and replay. Review sightlines, delayed reactions and safe routes. |
| S5 · D09.1 · D21.1 · I | Existing hosted and direct races need independent network checks. | Reconcile lag, contacts, rematches and timing on real routes. Follow the audio stage with expiring short invitations and local QR generation. Preserve manual and offline LAN entry. |

The next measured run should declare its thresholds and commands before collection. Keep real hardware, remote proxies and synthetic tests separate. No performance, perceptual or comparative superiority claim follows from this review.
