# Apex quality scorecard

**Baseline 2026-12-28** · [Master goal](APEX-MASTER-GOAL.md) · [Reviewed main revision](https://github.com/eric-rolph/serverless-time-trial-racing-game/tree/2947c205d45aa440dbfafe518e996bc5bf5a6642) · [Gameplay release #175](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/175) · [CI](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/runs/52339443541)

This baseline reviews existing evidence. No fresh driving, human judging or hardware certification was performed for this document. Links point to starting evidence or test procedures. A green build establishes only what those checks cover.

## How to update

- **Partial** means a documented implementation exists with acceptance work outstanding. **Unverified** means the decisive evaluation is missing. **Verified** requires dated, reproducible evidence for the stated scope. **Regressed** reopens a previous pass.
- All open entries start unassigned. Claim an ID with a thread or owner before editing. Use child IDs such as D03.1 for individual requirements. Keep findings and past runs when adding results. Review the master goal for details beyond each row.
- Record implementation stage separately as branch, merged, deployed or verified in production. For each review record completeness, realism, correctness, player experience, performance, reliability, integration and evidence quality. Give confidence and reasons. Leave unsupported scores blank. For any score below 10/10, record the defect, severity, player impact, likely cause, priority, fix and retest. Label simulated reviews.
- Update affected IDs at integration and after deployment. Reopen failed checks and link regressions to a fixture. Never infer overall completion from a count of rows.

## Signature capabilities

| ID | Experience | Status | Acceptance demonstration |
|---|---|---|---|
| S1 | Living Circuit | Partial | D03–04, D17, D24. Observe one incident across the track from onset through safe recovery without synchronized motion or broken contact. |
| S2 | Four-Wheel Experience | Partial | D01, D08, D13–14, D22. Pass B and E together with full race audio and physical controls. |
| S3 | Infinite Championship | Partial | D05, D10, D15, D18, D25. Complete a reproducible varied season, save, resume and share it. |
| S4 | Intelligent Race Engineer | Partial | D08, D16, D19. Verify advice against telemetry, held-out laps and driver workload. |
| S5 | Instant Competitive Racing | Partial | D09, D20–21. Complete consent-based joining, racing and rematches on hosted and offline routes. |

## Verification matrix

IDs match master goal numbering. Audit letters refer to the backlog below. The next test is the first gap to close, not the entire acceptance scope.

| ID | Discipline | Status | Evidence or reference | Next test | Audit |
|---|---|---|---|---|---|
| D01 | Physics | Partial | [DYNAMICS](docs/DYNAMICS.md) | Compare combined slip and transient steering traces with measured reference envelopes. | C,E |
| D02 | Vehicle models | Partial | [QUALITY](docs/QUALITY.md) | Inspect all liveries, wing travel, damage and near/far geometry for clipping. | C |
| D03 | Human animation | Partial | [CHARACTER-MOTION](docs/CHARACTER-MOTION.md) | Replay handoffs at several frame rates and review joint limits, foot slip and helmet contact from three angles. | D |
| D04 | Track life | Partial | [QUALITY](docs/QUALITY.md) | Check independent reactions, vendor contact, fire escape and return paths across detail levels. | D |
| D05 | Procedural circuits | Partial | [TRACK-TEST](docs/TRACK-TEST.md) | Review distinct corner sequences and safe entry, service and merge on every pit variant. | C,H |
| D06 | Rendering and effects | Partial | [QUALITY](docs/QUALITY.md) | Capture wet, night, impact and floor-contact scenes. Check sparks, visibility and stalls. | C,F |
| D07 | Cameras | Partial | [QUALITY](docs/QUALITY.md) | Verify chase intensity, continuous TV tracking and unobstructed incident cuts. | C |
| D08 | Audio | Partial | [worker/public/js/radio-catalog.js](worker/public/js/radio-catalog.js) | Reconcile banks by ID and test the complete mix against B. Check off-track, collision, voice and music transitions. | B,F |
| D09 | Multiplayer access | Partial | [ONLINE](docs/ONLINE.md) | Test hosted QR and direct joining without a reply exchange, including offline recovery. | I |
| D10 | Race gameplay | Partial | [DRIVING-GUIDE](docs/DRIVING-GUIDE.md) | Finish races with traffic, pit strategy and incident recovery at different skills. | C,D |
| D11 | User experience | Partial | [README.md](README.md) | Observe beginners configuring controls and completing their first race without assistance. | B |
| D12 | Scientific validation | Unverified | [PHYSICS-REFERENCES](docs/PHYSICS-REFERENCES.md) | Publish reference provenance, tolerances, errors and omitted cases for each maneuver. | C |
| D13 | Sensory feedback | Unverified | [FFB](docs/FFB.md) | Compare actual wheel, sound and camera timing in matched grip-loss trials. | B,E |
| D14 | Input latency | Unverified | [QUALITY](docs/QUALITY.md) | Measure physical input to displayed response and compare with engine timestamps. | E,I |
| D15 | Dynamic environment | Unverified | [worker/test/night-and-rain.test.js](worker/test/night-and-rain.test.js) | Measure localized grip changes with rubber, drainage, wet lines and contamination. | C,H |
| D16 | Mechanical depth | Partial | [DRIVETRAIN](docs/DRIVETRAIN.md) | Test temperature, wear, setup and failure interactions over a stint. | C,D |
| D17 | Race operations | Partial | [worker/public/js/stewards.js](worker/public/js/stewards.js) | Replay flags, penalties, neutralization, recovery and restart against applicable rules. | C |
| D18 | Opponent intelligence | Partial | [SIMULATION-CHECKS](docs/SIMULATION-CHECKS.md) | Compare complete races by seed and skill for mistakes, passing, adaptation and fairness. | H |
| D19 | Driver coaching | Partial | [SETUP-SENSITIVITY](docs/SETUP-SENSITIVITY.md) | Validate advice on held-out laps and check whether drivers improve consistently. | B,G |
| D20 | Replay | Partial | [tools/check-replay-forces.mjs](tools/check-replay-forces.mjs) | Reproduce incidents, mechanical state, finish order and replay hashes across clients. | D,I |
| D21 | Multiplayer integrity | Partial | [ONLINE](docs/ONLINE.md) | Measure remote corrections, contact disputes and results across real routes. | I |
| D22 | Hardware | Unverified | [FFB](docs/FFB.md) | Run representative wheel and pedal tests. Track display, tactile and VR support separately. | E |
| D23 | Spatial perception | Unverified | [DRIVING-GUIDE](docs/DRIVING-GUIDE.md) | Compare calibrated fields of view and driver estimates of speed, distance and closing rate. | B,E |
| D24 | World continuity | Partial | [QUALITY](docs/QUALITY.md) | Follow damage, responders, debris and surface state through replay and restart. | D |
| D25 | Engagement | Unverified | [worker/public/js/season.js](worker/public/js/season.js) | Observe repeat play, recovery after losses and championship persistence. | G |
| D26 | Architecture | Partial | [ARCHITECTURE](docs/ARCHITECTURE.md) | Map resource ownership, loading boundaries and branch dependencies. Verify teardown. | D,F,J |
| D27 | Original innovation | Unverified | [APEX](docs/APEX.md) | Compare all five signature experiences with alternatives in observed play. | B,G |
| D28 | Benchmarking | Unverified | [TRACK-TEST](docs/TRACK-TEST.md) | Publish matched conditions and uncertainty for every claimed competitive advantage. | B,C |
| D29 | Regression laboratory | Partial | [SIMULATION-CHECKS](docs/SIMULATION-CHECKS.md) | Retain reproducible failures and rerun them on the merged build. | C,H,J |
| D30 | Quality governance | Partial | [APEX-MASTER-GOAL.md](APEX-MASTER-GOAL.md) | Reconcile all IDs, evidence, open defects and reviewer findings each release. | A,J |

## Prioritized backlog and benchmark register

Start with A, B and E alongside ongoing work. Keep invitation implementation after the audio overhaul. Respect the shared queue and run short performance measurements exclusively. Schedule endurance work separately from isolated speed tests.

| ID | Priority | Open action and acceptance evidence |
|---|---|---|
| A | First | Reconcile goal, [older checklist](docs/MUST-HAVES.md), [room guide](docs/ONLINE.md) and shipped behavior. Assign owners and link each release to its tests. |
| B | First | Run randomized human stereo trials on all wheels, matched speeds, wet/dry and ABS on/off, with 32 events and 8 clean controls. Require ≥26/32 sides, ≥24/32 exact wheels, ≥5/8 per wheel, zero clean false alarms and ≥300 ms median audible lead before gradual lock. Check mono fallback and radio masking separately. Record consent, equipment and anonymized results. |
| C | Next | Pin stock AR-01 and eight fixture IDs C1–C8 in order from master section C. Store seed, geometry hash, version, inputs, surface, setup, camera and reference trace. Verify repeatability before comparison. |
| D | Next | At 30/60/120 minutes compare driving, repeated incidents, rematches and replays. Log heap, GPU, voices, stalls, state and post-teardown recovery against warm baseline. |
| E | First | On i7-4790K + GTX 1080 at native 1920×1080 with full simulation, require sustained ≥60 FPS and ≥50 FPS 1% low in each demanding scenario. Use full grids, crowds, wet starts, pits, incidents and online play. Record device tests and latency separately. |
| F | Next | Measure cold/warm first drive, slow network and offline restart. Set explicit byte, time, decoded audio, GPU and stall limits from data before enforcing them. |
| G | Follow-up | Evaluate all retention features in master section G. Test saved history through upgrades and measure voluntary repeat play in consenting cohorts. |
| H | Next | Run thousands of seeds with predeclared limits for all section H metrics. Archive rejected seeds, distributions, human choices and difficult outliers. |
| I | After audio for invites | Compare local simulation, separate LAN machines and distant peers. Test jitter, loss, reconnection, contact, final hashes, link validation, expiry, explicit Join, QR, copy fallback and offline LAN. |
| J | Ongoing | Inventory worktrees read-only before integration. Record owners, bases, unique work, duplication, conflicts and storage. Preserve changes and request separate approval for cleanup. |

### Measurement conventions

For E, retain raw foreground frame intervals. Compute the 1% low as 1000 divided by the mean of the slowest 1% of frame times in milliseconds, rounding the sample count up. Report mean, 0.1% low, p95, p99, worst frame and time series per run. Include startup stalls separately and disclose exclusions. Pair [drive report](tools/drive-report.mjs) with raw captures where needed. Record native and adaptive resolution independently. Track CPU, GPU, physics, main thread, audio and animation budgets. Browser callback cadence cannot certify physical latency.

## Known issues and verification gaps

| ID | Evidence and impact | Next decision |
|---|---|---|
| K01 · E | [Historical checks](docs/QUALITY.md) used a 9800X3D and RTX 5090. Two later mixed host runs averaged 77.6 and 79.4 FPS with 24.3 ms p99. The older ≥59 FPS mean gate cannot certify the target. | Update tooling and measure on target hardware. Keep certification open. |
| K02 · B | [Grip release](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/169) reported two 32/32 signal detections. Detection does not establish what drivers hear. | Collect blinded physical listening results. Preserve failures by wheel and masking event. |
| K03 · B/F | Handoff inventory lists 1,257 IDs in 406 banks, about 87 MB. The baseline [radio catalog](worker/public/js/radio-catalog.js) lists 42 clips in 15 banks. These are different measures. | Reconcile 401 voice lines, 158 loops and 698 effects/sequences. Count packaged, mapped, heard and excluded IDs with reasons. |
| K04 · I | [Hosted rooms](docs/ONLINE.md) already offer codes and links. Direct duels still describe a manual reply. Historical latency tests used simulated links. | Test both paths independently on real machines. Preserve LAN and avoid regressions in privacy. |
| K05 · D03 | [Motion checks](docs/CHARACTER-MOTION.md) document slip and idle waits. [Contact checks](docs/QUALITY.md) include helmet penetration. | Reproduce on current build before closing. Compare front, side and rear footage and measured contact. |
| K06 · A/J | [Older checklist](docs/MUST-HAVES.md) describes racing between players as open while [current instructions](docs/ONLINE.md) cover eight drivers. | Reconcile documentation and integration evidence. Do not infer release status from branch names. |

## Append-only review log

| Date | IDs | Owner / stage / revision | Scenario and evidence | Result and confidence | Open defect, next action and retest |
|---|---|---|---|---|---|
| 2026-12-28 | A, D30 | Documentation audit · main 2947c20 | Baseline links above | Partial. High confidence in documented scope, limited confidence in current physical experience. | K01–K06 open. Assign B and E alongside ongoing work. |
