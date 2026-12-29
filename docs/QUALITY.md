# Apex driving and review tests

**Private races** support two people and optionally two AI drivers. The race uses both PCs. There is no new paid service, cloud log, or ranked result. A direct connection can reveal IP addresses and may be blocked by a router. Share invite codes privately. [Race and replay instructions](ONLINE.md)

The launch instructions below use the portable build. For the source checkout, see [development](DEVELOPMENT.md) and the [recording for circuit 916937](../worker/test/fixtures/club-race-v1.json).

For parallel physics, AI and animation tests, see [Run the CPU checks on GitHub](SIMULATION-CHECKS.md).

## Run a check

1. In the extracted game, launch **Play-Club.cmd**. To inspect a full scripted race by yourself, leave the default dry layout selected, choose **Online → Open replay**, and pick **Apex-Club-Example.json**. Follow Host and Guest around the first contact.
2. For a frame report, choose 1920 × 1080 with a 60 fps target. Keep the driving window visible, focused and uninterrupted for at least 60 active seconds. In Graphics, use **Save report** before starting another drive and before the rolling window wraps at 16,384 intervals. A new drive, drawing buffer size, target or race mode starts a new window.
3. In the extracted folder run `node tools/drive-report.mjs --check --native apex-drive.json`. Leave off `--native` to assess adaptive resolution separately. Save each run and its CLI result. The manual export omits hardware identifiers, network addresses, driver names and inputs. It stays on the PC.

### E.1 and K01 · Version 2 frame reports

The CLI checks at least 300 intervals over 60 active seconds, mean ≥60 fps and 1% low ≥50 fps. It also retains the existing pacing limits of p95 ≤20 ms, p99 ≤33.34 ms and zero intervals above 50 ms. A native run requires scale 1 throughout at 1920 × 1080. Any measured reduction marks the run adaptive. Keep those results separate. A pass applies only to the captured browser callback cadence. Physical screen refresh, input-to-display delay, audio output delay and force feedback require independent instrumentation.

The raw `series` arrays preserve callback intervals, main-thread work from frame start to submission, GPU samples and scale in chronological order. All times are milliseconds. Element zero corresponds to `firstFrame` in the one-based drive log. Accumulate intervals for active time. An unavailable GPU query stays null. Delayed results attach to their originating interval. The main thread can wait for the GPU, so do not sum their budgets.

Compute average fps from elapsed time. Sort intervals from slowest to fastest and take the first ⌈N/100⌉ for the 1% low or ⌈N/1000⌉ for the 0.1% low. Divide 1000 by their mean milliseconds. The CLI computes p95 and p99 separately by nearest rank. Decisions use unrounded values. Startup covers intervals beginning in the first five active seconds, including any stall crossing the boundary. All startup frames also count in the full run. The automated solo profile additionally saves navigation-to-ready and navigation-to-first-driving-tick times. Manual captures omit pre-drive loading and countdown.

Menus, replay, background time and transitions between unconnected frames are excluded. On resume, `series.breaks` gives the first 64 interruptions, previous frame number, reason and skipped time if known. `breakCount` counts all. Foreground stalls stay in the series. Interrupted or wrapped captures and old version 1 aggregates are incomplete for this gate. Repeat the run in one continuous window. The CLI returns 1 for a failed or incomplete requested check and 2 for inconsistent input.

Use `--environment development`, `--environment windows-vm` or `--environment linux-vm` to label proxies. Use `--environment target-candidate` only on an actual i7-4790K and GTX 1080. The tool never certifies hardware. This command labels a local capture from an existing Linux VM.

```sh
node tools/drive-report.mjs --environment linux-vm --check --native run-01.json
```

Record the revision, fixture and seed, CPU, GPU, driver, OS, browser, display and refresh settings, VM details where applicable, graphics preset, camera, full physics configuration, inputs and cache state beside each run. Preserve cold and warm captures. Report each representative full grid, crowded wet start, pit, incident and online run independently. The target remains open until repeated native runs on the designated physical hardware pass each demanding case. Keep diagnostic profiling and long-session stability checks separate from short, exclusive speed measurements. Historical results below used the earlier criteria.

### E.1 / F.1 · Reproducible solo sample

Use a clean checkout with the worker and tools dependencies installed, an installed Chrome browser and a matching local `worker/dist` build. Run the following capture under an exclusive reservation on a shared computer. Give each run a new output path. The last two commands analyze saved files.

```sh
node tools/solo-profile.mjs --dir dist --quality auto --environment development --out runs/club-01.json
node tools/drive-report.mjs --check --native runs/club-01.json
node tools/club-load.mjs --check runs/club-01.json
```

The stock AR-01 follows a deterministic Club input tape in a fresh headless browser. The runner compares simulation ticks, lap completion and final state hash with its reference. Keep the JSON and its `.evidence.json` companion. The companion records the source revision, reference hashes, CPU, OS, browser graphics renderer when available, viewport, internal sizes derived from observed scale steps and final resource counts. Review machine details before sharing. Record the specific graphics driver and machine configuration separately. A fresh profile does not flush driver caches.

For loading, compare navigation to the observed ready screen, Drive click and first nonzero simulation tick. The click-to-tick interval includes the countdown. Completed same-origin resource entries provide browser-reported transfer, encoded and decoded body sizes at each milestone. Check unmatched requests, entries with zero transfer, synthetic leaderboard replies and timing-buffer overflow. These fresh loopback, no-store results do not cover deployed compression, worker-only downloads missing from the page timeline, warm caches, a constrained connection or physical input.

In Chrome 159 some worker responses had a reported end before their start. The loader summary lists those paths in `invertedClocks` and leaves `complete` false. Their browser-reported bytes count toward the total. At a milestone between conflicting timestamps, the summary puts the uncertain amount in `uncertainEncodedBytes` separately. The `bytesComplete` flag only checks that document responses reconcile with intercepted requests and no zero transfers or overflows occurred. Avoid inferring request duration from inverted clocks.

For a **separate diagnostic** run, append `--budgets` and choose another output. It groups the synchronous costs of physics steps, audio updates, spectator and campsite updates and post-processing submission by the JavaScript callback that ran them. Inspect raw call counts, unavailable hooks, timer precision, dropped rows and tick coverage first. A zero under the timer's resolution is not proof of free work. Main-thread audio updates exclude audio-thread processing and output latency. Submission costs exclude asynchronous GPU work. The counters overlap the main-thread frame total. Diagnostic captures cannot satisfy the uninstrumented cadence gate.

### F.1b · Club first-tick byte limits

For fresh 1920 × 1080 Club solo captures using automatic graphics and the default chase camera, require **≤29,000,000 encoded body bytes in total** and **≤250,000 from `/field/`** by the first observed driving tick. These provisional limits apply to uncompressed local builds. Two control runs on 673b87b measured 28,903,823 bytes with zero from field banks. The total allows 96,177 additional bytes. The field check also catches multiple early banks if other assets shrink.

The checker recomputes totals from the saved report and companion. It includes repeat responses and excludes synthetic `/house/` replies. A transfer counts only once its reported timestamps all fall on or before the tick. Inverted clocks spanning that tick prevent a pass. A pending request, unmatched response, failed resource, compressed data, invalid lap or incompatible profile also prevents a pass. With `--check`, exit status 1 indicates a miss or incomplete capture and 2 indicates unreadable or malformed input. Keep the full-run bytes and timestamps for deferred banks. This check leaves deployed transfer sizes, streaming stalls and time-to-drive limits open.

### Weather, sound and camera playtests

Match a recording to its build, session, inputs, saved settings and clock. Preserve the original symptom and timestamp. Listen separately when a test clip is silent. For a comparison, hide the mix names, match listening levels and log the preferences before revealing the versions. Use the untouched signals for level measurements.

| Symptom to reproduce | What to check | Repeat under pressure |
| --- | --- | --- |
| Rain is missing | Start from a fresh public grid. Enable Ranked and check the dry-only explanation. Disable it and choose wet weather. The trial must be unranked and use wet tyres. | Choose four cars, five laps and qualifying. Switch back to dry and then wet, start, restart, and check player and rivals. Check the button at 320 px and on a short desktop. |
| Music never starts | In a new tab, check the saved mix and the interaction hint. After the first key or tap, check the requested score file, the audio context and the signal. | On a wet reload, expect *Rain on the Chicane*. Try mute, a saved zero music level, the last light, live driving, technical review and a serious incident. Each should silence music. |
| A balloon looks pointed or flies at night | Inspect the crown edge-on. Switch between daylight and night and inspect the same part of the sky. | Reload a saved night, then try the circuit clock at night, rain and the low preset. The envelope and burner should both be absent. |
| The camera loses a driver | Select Drone with **8**. Use **Tab** or a race tower row to follow a rival. Inspect the line crossing frame by frame and check the driver at the first bend. | Leave your car on the grid. Its dash should show **YOU** and the parked engine should recede as the camera follows the other car. Check a return cut, a saved binding on **8**, the mirror, portrait framing and replay. |

For handling reports, repeat matched speed windows with assistance disabled and include a surface transition or a wheel near a grip boundary. Report actual pedal pressure, wheel loads, slip, tyre state, timing and rejected runs. Use ratios from comparable real conditions when available. A driver's estimate or a different car can suggest a check without establishing a tuning target.

## What ran on the available PC

Ryzen 7 9800X3D, RTX 5090, Windows, headless Chrome with hardware acceleration requested. Fresh browser contexts on a shared PC. The job queue reserved these benchmark windows exclusively among queued jobs. Other processes could still compete for resources. The intended GTX 1080 and older Intel CPU remain untested.

| Test | Seconds | Mean fps | p95 ms | p99 ms | Worst ms | Over 50 ms | Scale |
|---|---:|---:|---:|---:|---:|---:|---:|
| Club solo, 1080p | 74.87 | 139.2 | 12.2 | 12.2 | 290.9 | 5 | 1 |
| Club mixed, host 1080p | 73.21 | 66.0 | 24.3 | 30.3 | 315.1 | 2 | 1 |
| Same mixed race, guest 1024 × 640 | 73.20 | 64.5 | 24.3 | 30.4 | 321.2 | 2 | 1 |

Both 1080p tests missed the gate. The five long solo frames fell between 2.66 and 6.18 seconds into the drive. The renderer reported 267 programs before and after each. That observation alone cannot identify a cause. The shared queue ran out of time before the extra solo diagnostic could reserve enough memory. The mixed race used two clients sharing a GPU. Its timings came from the first profiling build, before separating the final verification phase from active driving.

The original mixed test (driver revision 1) drove two scripted humans through real browser WebRTC on loopback. At tick 29,265, both peers and an offline reference agreed on all four car states and the AI 1 win. At 400 Hz this is 73.1625 s of simulation. A separate four-car test added 20 ms one way, marked a moment, compared live states, exported the recording, opened it on the guest, restored the guest's own race, ran a rematch, cut the link and recovered solo play. A real internet pair, cross-browser determinism and racing on two separate machines are still open checks.

## Local race review

An incident from an AI race keeps the driver’s four wheel positions, steering angles, spin, travel, slip, load and temperature with the body samples. It also keeps the rim rotation and both pedals. Rivals use their own steering angle and shared axle rotation. Select a different driver to follow their pedals. Gear 0 appears as **R**. The live game counts turns between samples, so slowing down or stepping through a high-speed pass preserves the direction of rotation.

The recorder samples at up to 30 Hz, interpolating between frames. A brief pulse entirely between samples can be missed. This is a viewing aid for local races. The additional data lives in RAM, up to 1,108,800 bytes for the main frame arrays plus 896,896 bytes for all eight incident buffers. The two-player file still rebuilds its independent wheels from verified controls.

## Four-car racing

Two independent worlds drove each race from the same human inputs. The test covers Club, GP and rotations 916936 and 916937, with stationary players and a delayed start in each seat order. The original driver remains in the client so older reviews can reproduce it. The new driver reads wheel slip, front load and energy, and plans a lane around the nearest traffic. The kernel still decides whether the wing opens and how much power is delivered.

| Twelve scripted races | Original | Revision 2 |
| --- | ---: | ---: |
| Average time to first finish | 100.19 s | 95.44 s |
| Logged contacts involving an AI | 8 | 0 |
| Sustained AI passes on moving test drivers | 8 | 14 |
| AI samples with high wheelspin | 651 | 40 |
| AI samples with front lock | 0 | 0 |
| AI exits or track penalties | 0 | 0 |

A pass requires a change of order by more than two track stations and a half second clear. Slip is sampled at 40 Hz above 5 m/s, with thresholds of +0.25 rear and −0.98 front. This measures samples, so brief events between samples may be missed. These are repeatable regression cases with scripted driving. They cannot establish a crash rate for real people.

Run `node tools/club-check.mjs new-report.json --extended` on an unused path. Check the contact counts, finish reasons, deployment during braking, synchronisation and laps. The comparison used the same evaluator and kernel throughout. The extra patterns include simultaneous starts, a sudden stop and a pair of late starts. The sudden stop observation ends after 12 seconds.

### Timing passes in a saved race

Run `node tools/club-corners.mjs path-to-new-report.json` in the shared queue. The report records the lane at peak curvature, nearby traffic, time alongside, place changes, events, finish and final state. Each track has four starts with the two scripted drivers swapping seats against the same two AI. Data below begins four seconds after the lights. A jump is more than 0.5 m in a single 400 Hz step, equivalent to over 720 km/h. The comparison uses the same simulation state for both readings.

| Track | Car steps | Jumps before | Jumps after | Largest step before / after | Passes | In turns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Club | 429,040 | 10,745 | 0 | 1.572 / 0.167 m | 7 | 7 |
| GP | 633,032 | 24,387 | 0 | 1.473 / 0.195 m | 12 | 5 |
| 916936 | 708,752 | 20,023 | 0 | 1.614 / 0.195 m | 16 | 8 |
| 916937 | 596,344 | 19,047 | 0 | 1.565 / 0.181 m | 9 | 9 |

The nearest road sample can be ahead of the car. Projecting between adjacent road sections removes the jump as the nearest sample changes. Only the timing display and replay use this distance. The referee, AI and finishing order keep the original physics.

All sixteen races finished without a logged collision or track exit. The viewer looks for one full length clear for half a second after drawing level. This differs from the older station count above. Most overtakes are early because the scripted starts are staggered. A judgement about the quality of the racing needs drivers of similar pace over a full lap.

## Where the driving changed

- **Controls.** The online control loop now uses the scheduled time of each 25 ms sample. A short key press during a slow render no longer applies to all the samples it delayed. The input tests include a press 12 ms after lights out and release at 57 ms during an 80 ms frame. Confirmed simulation still governs contact, times and review. See the [delay and interruption comparison](ONLINE.md#local-timing-comparison).
- **Race context.** Grid paint uses the physical slots of the private race. The prior offset reached 18.45 m. The placement checks cover both field sizes on four circuits. The timing boards show the active order with distances along the circuit. They exclude a backwards crossing from a false lead. The crowd receives the active rivals and the confirmed clock.
- **Kerbs.** The banked v2 cross-section now follows the nominal physics profile. In 602 sampled station and side combinations across four circuits, mean absolute height error 70 cm from the asphalt fell from 37.43 mm to 1.35 mm. This comparison accounts for the 5 mm drawing lift. It omits end caps, the outer terrain seam, micro-relief and tyre contact. Legacy terrain and the physics binary are unchanged.
- **Frame pacing.** Under sustained CPU load the graphics controller can now shed effects even when GPU queries are inexpensive. In eight synthetic frame patterns repeated with three seeds, six passed at baseline and eight passed after the change. Average trigger time in the CPU case was 470 ms. The resolution remained at 1.0. This is a controller test, separate from the browser gate above.

## Handling checks before tuning

The staged WASM kernel starts with SHA-256 `06f3f4d0`. The test runs on a synthetic flat oval with medium tyres, stock wing and gearing. Each manoeuvre is repeated left and right. No steering wheel was connected for this test.

| Held input | Dry, left / right | Wet, left / right |
|---|---:|---:|
| 250 km/h, 2° road-wheel request | 3.500 / 3.500 g | 2.837 / 2.835 g |
| 100 km/h, 4° road-wheel request | about 1.51 g | about 1.38 g |

These are means from seconds 2 through 4 under a held input. They cannot tell us the maximum cornering force. A previous steering ramp produced a transient peak, so it should not be used to scale these results to a headline g target.

At 55% pedal, dry 100 to 10 km/h took 27.75, 26.64 and 30.17 m across the −4, stock and +4 bias settings. Only +4 locked the front in that test. At full pedal all three locked the front, with 30.43–30.45 m stopping distances. The integrated front share of retarding tyre force converged near 63.5%. Check the rear brake cap and load transfer before changing bias or grip.

### Braking into a turn

The follow-up sweep used eight pedal positions across three bias settings on both surfaces. A second test held the initial braking request for 0.25 seconds. Over the next 0.75 seconds the pedal fell to zero as the steering request rose to 2°. The table shows the integrated yaw for that first second with stock balance, turning left from 100 km/h. The mirrored turn differed by at most 0.015° across the sweep.

| Surface | Initial pedal | Front lock | Direction change | Exit speed |
|---|---:|---:|---:|---:|
| Dry | 35% | None | 5.34° | 72.7 km/h |
| Dry | 55% | None | 4.85° | 62.6 km/h |
| Wet | 35% | None | 5.11° | 72.5 km/h |
| Wet | 55% | 158 ms | 0.05° | 69.8 km/h |

The car almost stopped turning after the wet front lock. In the straight-line wet test, stock balance and 35% pedal reached 10 km/h in 37.33 m. At 55% pedal the same stop took 46.14 m. These open-loop tests bypass input assists. Next, run identical requests through Normal and Easy with the same starting tyre temperatures. Look for short lock events before changing the slip controller. No change was made to the vehicle's forces or setup defaults.

## Critic findings and the next tests

| Perspective | Specific shortfall | Evidence needed to close it |
|---|---|---|
| Wheel driver | No physical steering calibration or clipping trace. The mock rig now checks the nominal steering ratio and both front wheels. | Sweep a calibrated wheel with torque disabled first. Then log commanded versus measured travel and clipping on a supported device. Repeat dry, wet, straight, trail braking and kerb passes. |
| Vehicle engineer | Held-steer response does not show the limit, and full braking hides some bias effects. | Sweep slip and speed on a constant-radius fixture. Compare tyre force, load, lock onset and yaw with an independent reference. Retain original times until evidence justifies a versioned physics update. |
| Track designer | These are fictional circuits. A smooth racing line and aligned paint do not demonstrate interesting passing opportunities. | Count clean overtakes, overlap duration, contact and missed apexes by corner in paired seat-swapped races. Validate banking, sight lines and runoff against authored survey points. |
| Driver coach | The new drivers leave space and use energy, but the scripted players are predictable. | Record consenting pairs using different lines, measure overlap and time lost to traffic, and test delayed starts, abrupt lane changes and defensive braking. |
| Marshal and animator | Prior character tests found 1.5 cm p95 foot slip, a 34 cm worst case and six idle waits over 20 seconds. | Record the support point, assigned task, hand target and obstruction. Constrain the support foot through turns. Proposed gates are ≤2 cm p95, no >10 cm stance and no unexplained >20 s waits. [Character measurements](CHARACTER-MOTION.md) |
| Race steward | Locally reproduced controls can explain contact. An unsigned file cannot identify a driver or prove intent. | Compare both perspectives, reject altered logs and keep private results out of ranked play. Test two independent networks with packet delay, loss and asymmetric routes before broad play. |
| Performance reviewer | The 1080p average hides cold-run hitches. Target hardware is unverified. | Repeat cold and warm on the target machine, three runs each. Compare identical cameras and laps, timing worst frames separately. Retain the full gate for every run. |

These are engineering reviews and proposed gates. No independent human panel has certified the driving feel.

## Comparison sources

iRacing describes how it measures track surfaces and evolves rubber and heat. A useful Apex comparison is repeatable wheel contact on the depicted surface. Any grip evolution needs a deterministic clock and recorded state for both peers and the referee. [iRacing track technology](https://www.iracing.com/track-technology/)

The rFactor 2 road and curb shader separates the racing groove, loose rubber and surface detail. Validate that visible layers correspond to measured grip before calling the surface dynamic. [Studio 397 road and curb shader](https://docs.studio-397.com/pages/viewpage.action?pageId=37945397)

iRacing's hosted AI depends on the host transmitting AI state. In Apex, each peer computes the same AI inputs to avoid server traffic. That choice requires cross-machine verification of every controller update. [Hosted AI FAQ](https://support.iracing.com/support/solutions/articles/31000161915-hosted-ai-faq)

Wheel calibration and actual device testing are separate from numerical validation. [iRacing setup and calibration](https://support.iracing.com/support/solutions/articles/31000133335-controller-setup-and-calibration)

Footplant constraints provide a measurable way to tackle skating during movement. [Kovar, Schreiner and Gleicher, Footskate Cleanup](https://graphics.cs.wisc.edu/Papers/2002/KSG02/)

## Regression coverage

The combined run included 132 test files. It passed 2,189 checks. A crowd setup hook timed out before 32 tests could run, and one loader test raced native decompression against a synthetic clock. The loader test now awaits the actual byte buffer and checks the request count. All 42 checks in those two files passed together when rerun in isolation. That covers all 2,222 tests across runs. The 22 grounding tests passed in the original combined run. Two additional inspector checks passed separately. These verify steering, pedal levels, focus and rewind for recordings made from each seat, bringing the total to 2,224 checks. These are component tests. The last completed two-browser review validated seeking, import, driver switching and restore. A stricter comparison of all six displayed control values against the binary tape in Chrome still needs a free GPU window.

The repeat virtual network experiment matched the same reference tick and winner in 14 cases. A 451 ms start was refused and a 950 ms delivery gap voided the race. This covers protocol timing under the specified conditions. It says nothing about whether two home routers can establish a direct connection.

## Brake calibration

With **Brake curve** at 1.0, half travel asks for half pressure. A setting of 2.0 asks for a quarter at the same position. Pedal trims apply first. Touch smoothing and enabled assists can change the pressure that reaches the tyres.

The test sends simulated wheel, trigger, thumb, key and touch button inputs through the real controller into the stock practice kernel. With aids off, 180 analog readings now agree with the meter after the thumb slider settles. Previously, driving at 1.0 silently selected a curve of 1.48 for the trigger and thumb.

In Normal, on a flat oval from 100 to 10 km/h, at 55% trigger travel and 400 Hz, dry distance fell from 31.96 to 27.31 m. Wet distance fell from 35.36 to 34.02 m. All twenty full-pedal straight stops kept identical final state hashes. In the separate 40 Hz wet trigger test the distance rose from 35.75 to 36.17 m, matching the wheel at the same travel. Online races currently use a dry track. The 40 Hz test holds commands for 25 ms with immediate feedback. It does not simulate network delay.

## Online pedal feedback

The original online assist reacted to wheel slip from an earlier part of a stop. A 25 ms command could arrive after the tyres had already locked. Both peers now regulate a verified pedal request at 400 Hz and check the controller state along with the cars. The guest and host can independently choose their assists. Each driver still uses seven bytes per group in a saved review.

Dry stock test, 100 to 10 km/h, full trigger, Normal, measured in metres from the first applied command. The backlog is the age of the feedback used for the next group. It is separate from the connection’s ping.

| Queued feedback | Previously | Revision 3 |
| --- | ---: | ---: |
| 0 ms | 26.00 | 24.59 |
| 25 ms | 39.82 | 24.60 |
| 50 ms | 39.91 | 24.60 |
| 100 ms | 42.92 | 24.63 |
| 150 ms | 43.79 | 24.61 |
| 225 ms | 45.41 | 24.54 |

At 100 km/h the car travels another 2.78 m during 100 ms before a brake command arrives. The table excludes that travel. The full stress test includes 144 stops from 100 and 180 km/h at two demands, three brake balances, six backlogs and two surfaces. Peak slip on a tyre carrying more than 250 N was 22.5%. Wet and non-stock conditions are bench tests only.

With assisted pedals, the two simulated peers agreed with the offline reference in 15 of 16 timing scenarios for each grid. The 950 ms freeze correctly voided the remaining case. The two-car race finished at tick 30,201, the four-car race at 27,699. These scripted laps exercise the protocol and physics with synthetic network delivery.

## Browser interoperability

A Chrome 159 host and Firefox 162 guest finished a four-car race with AI 1 winning at tick 27,699. With Firefox hosting a duel, the host won at tick 30,201. In both runs the two browsers agreed with the Node reference, regenerated the final state from the saved controls and could seek to their marked moments. The four-car check also covered a retirement at tick 1,600.

These are actual WebRTC data channels between independent browser processes on one PC. The test runs the car and track code without a 3D renderer, STUN, a relay, or external HTTP requests. It cannot verify a connection between houses or frame pacing with the scene loaded. The browser test uses installed Chrome plus Playwright Firefox. Both are needed for the default pairing.

A separate 390 px Chrome check used the game dialog, a local copy of the circuit archive and the original Caldanche example. The tab reloaded the matching archive, reproduced all 40,601 ticks and discarded the transfer without replacing the last race.

## Grandstand gestures and aisle clearance

Run `node tools/crowd-escape.mjs` from the repo root with the tools dependencies installed. The default channel is Google Chrome. Set `CHROME_CHANNEL=chromium` to use Playwright’s bundled browser. Use the resource queue for these WebGL 2 checks. Compare the regular run to `--middle`. Repeat both with `--guests` for a different seated crowd, including more wheelchair users. Each run samples the actual vertex programs at the assigned level of detail.

- Inspect the timing range as well as the number of spectators raising a phone. A spectator who is reading should look up at the incident before putting the phone away. A spectator in danger should stop filming and move.
- Hand contact uses the nearest skinned points to each other or to the phone, cup and rim surfaces. Small negative distances represent pressure. The shirt and shoulder checks use interior volumes, so they can miss cloth touching cloth. Check front, side and over-the-shoulder shots before accepting a pose.
- Watch a wheelchair user stowing the case, making two-handed contact with the rims, turning out of the bay, stopping and returning. Compare the maximum wrist step to the 30 Hz samples before looking for a missed frame. Recheck the wider adult builds when the elbow clearance changes.
- Look up under a canopy and along the flag pole. Verify that fingers close on the actual handle, the wrist follows the forearm and the shaft stays clear of the face, including through the wave.
- For the middle rows, `tools/stand-hands.py` describes the offline mesh build. Capture `--landmarks` on the detailed bodies. Keep the guest crowd out of that fit.
- Compare the ground positions used to select visible people with those of the moving seats and pedestrians. The stair tests also check the loaded sole through changes in grade. Run `node tools/gait_check.mjs --runs 18 --tracks gp,club` for a longer look at the same walk cycle around stopped cars.

## Foot placement at vehicle doors

A rescuer used to switch directly from the last walking pose to the vehicle's foot targets. The new handoff finishes a step in progress, then moves each boot in turn. The first 450 ms of the original entry timeline cover the approach. The climb uses the remaining time. Exits keep their previous timing.

We measured the heel, midsole, ball and toe from the same bones used by the renderer. The table compares b139314 with the handoff and retimed climb. Run the two sets separately so each begins with a fresh crew pool. The second set was reserved for validation.

| First 450 ms of visible entries | First 16 scenes | Next 16 scenes |
| --- | ---: | ---: |
| Entries and sampled frames | 145 / 3,052 | 135 / 2,828 |
| Frames with either midsole moving over 10 cm | 82 → 0 | 98 → 3 |
| Frames with both soles over 2 cm above ground | 9 → 5 | 3 → 4 |
| Frames with a sole over 2 cm below ground | 0 → 0 | 4 → 1 |
| 99th percentile of faster midsole, m/s | 6.82 → 1.68 | 7.19 → 1.92 |

The three remaining jumps are in GP scene 29. The full-sequence contact counter also reports a 96 s gap between submitted poses in GP scene 15. The entry metric excludes off-camera gaps. Both raw counters remain available. Counting every elevated foot as an error includes intended steps, so check the supporting boot as well.

All 32 scenes cleared. The separate geometry sweep still flags two existing overlaps, a crew member and the escaping driver's head in Club scene 12 and two bags in Club scene 30. The same sweep found zero entry, exit, door or vehicle faults on either build. The driver-only test still reports contact in two crashes.

- `node tools/foot-support.mjs first.json 16 0`
- `node tools/foot-support.mjs next.json 16 16`
- `node tools/crew_clip.mjs --tracks club,gp --runs 32 --json overlaps.json`

For comparison, append a checkout path to the foot test, relative to this repository. Use a fresh output path each time. The tests exercise animation matrices without a GPU. Review the poses in motion before drawing conclusions about acting quality.

## Space around recovery vehicles

The crew now checks the whole path before stepping out of a standstill. In a narrow gap the safety check still covers people, loads, obstacles, moving vehicles and the next foot placement. Helpers near an overturned car reserve the driver's actual helmet and pelvis positions. A waiting responder looks for space with a direct path to the door and lowers their arms before turning in.

The same 128 Club and GP scenes ran before and after these changes. Each batch reset its seed and reused the rig between scenes. This exercises both fresh and reused crews. The tests report sustained geometric overlaps, not injuries or a visual quality score.

| Measure | Before | After |
| --- | ---: | ---: |
| Recorded crew overlaps | 18 | 3 |
| Scenes with a crew overlap | 15 | 3 |
| Worst crew overlap | 17.0 cm | 6.0 cm |
| Samples with centres closer than 30 cm | 3 | 0 |
| Recoveries still active at the time limit | 1 | 0 |
| Mean seconds to clear, capped at the scene limit | 147.59 | 146.59 |

The remaining three contacts also occurred in the original run. A hand reaches into the airbox in scene 76, two responders touch at the chest and upper arm in 106, and the doctor's thigh intersects the side board in 126. Separate driver-only checks still counted 16 overlaps. They are excluded from the crew figures in both runs. A separate fresh run of 126 showed a waiting spot across a barrier. Picking one with a clear return path reduced the full recovery from 306.1 to 286.8 seconds.

For each starting index 0, 32, 64 and 96, run `node tools/crew_clip.mjs --tracks club,gp --from 0 --runs 32 --json clip0.json` with the corresponding index and a distinct file name. The tool returns a failure status when it records a crew fault. Keep the reports from every batch.

## Driver movement near responders

The browser and the scene tests now give the driver the same list of moving rescue vehicles. The browser already did this in the entry point. Connecting the list in the incident simulation itself removed an artificial crossing with the crane truck from the test. With that correction alone, the first 128 scenes had seven sustained driver overlaps. The following comparison uses that corrected baseline on both sides.

- The driver draws the hand away from the tyre while standing, faces the marshals before waving near a barrier and braces the free hand above the doorway while carrying the helmet.
- A first trial added time to the gestures. Two other scenes developed new overlaps. The retained version follows the original schedule.
- The same four batches above went from seven sustained driver overlaps to zero. Three crew contacts remained. A further 64 scenes went from one sustained driver overlap to zero, with eight separate crew contacts. All 192 scenes finished with the same recorded completion times and sets of crew actions as their baselines.
- To repeat the second check, run `node tools/crew_clip.mjs --tracks club,gp,rot-916937 --from 128 --runs 32 --json check128.json`, then repeat from 160 using a new file. The tool counts sustained overlap for at least 0.1 seconds. Brief contact can remain. The tests measure geometry and timing, with no score for how natural a gesture looks.

## Matching the driver's traffic to the live scene

The earlier driver count of 16 used a test rig missing the live list of recovery vehicles. The director now supplies it when constructing the same scene in the browser and in tests. Repeating the 128 scenes with that list on both versions gave seven driver contacts before the changes to signalling, reaching and boarding, and zero afterwards. Mean recovery time was 147.015 seconds on both versions. The next 64 scenes went from one driver contact to zero. The three crew contacts in the first 128 remained for the medical pass.

## Medical crew at the cockpit

The 128 scenes above recorded three sustained contacts with the previous medical poses and zero with the new poses. In two more batches with `--tracks club,gp,rot-916937 --from 128 --runs 32` and `--from 160`, contacts fell from eight to three. Scene durations, crew actions and peak headcounts matched throughout. The remaining contacts involve a responder entering a pickup, two arms crossing during loading, and a hand beside a sidepod.

The dedicated medical sweep is harder. Run `node tools/medic_clip.mjs --part 0/2 --json even.json` and repeat with `--part 1/2` and a fresh output file. Across 100 injury and car position combinations, the crew detector went from 53 events in 29 scenes to 41 in 26. Summed duration fell from 36.27 to 24.73 seconds. All scenes ended. Those counts use the tool's crew categories. It also reports 480 unchanged driver-only flags, including the path into the ambulance, separately. Some hand contacts during righting and a long leg overlap during assistance still need work.

The new 30 Hz fixtures also check that the helper keeps a wrist at a target for at least three seconds in each assisted exit shot and that the first marshal reaches the car with the extinguisher carrier nearby. These checks catch a missing or unreachable helper even if a scene records zero overlaps.

## Stepping past a driver and into a vehicle

A planted ankle now stays at its target as the knee turns clear of the sill. Walkers also leave room for a driver's low elbow and choose a nearer grip on the underside of an overturned car. No contact thresholds changed.

On top of the medical changes, the same 128 scenes retained zero sustained overlaps. In the 64 additional scenes the count went from three to zero. All 192 scenes ended and none recorded two people with centres closer than 30 cm. These scenes were used for tuning. This result does not cover every rig, injury, camera cut or momentary touch.

In Club scene 158 the right knee moved about 7 cm away from the pickup at the turn. In matching samples over the turn the two right boot capsule endpoints differed from the previous path by at most 9 mm. Trying to turn the entire responder earlier had changed other scenes' timing and introduced new contacts, so the change is confined to leg placement. In Club scene 169 a reachable grip let the helper continue working. The scene ended 27 s earlier. Mean completion time for the second set went from 152.60 to 152.23 s.

## Assisted walks and helmet support

In two-person walks the driver's arms now come over the shoulders from behind. Both helpers support the back at reachable points. In the cockpit the doctor stands clear of the side board, and the helper moves the near hand up the helmet while the headrest is still in place.

On GP 111 and Club 116, 121, 123 and 124, a 15 Hz sample of the two helpers' four wrist targets during the walk found 220 misses over 6 cm in 2,240 observations before and 9 afterwards. The 95th percentile fell from 6.49 cm to 1.80 cm. These are hand target errors in the pose solver. Finger contact and appearance still need visual review. The 30 Hz tests now require all four wrist targets to stay within 6 cm simultaneously for more than 98% of three walks. Two more fixtures check the helmet and side board.

Using the two medical batches above and identical thresholds, sustained crew overlaps fell from 41 in 26 scenes to 29 in 21. Summed time fell from 24.73 to 10.67 seconds. All 100 scenes finished with the same duration as before. No previously clear scene acquired a crew overlap. Fourteen remaining events occur while turning over the car. The separate 480 driver-only flags still require investigation.

## Rolling a car back onto its wheels

The four responders stand about 62 cm apart and the outer two turn in toward the sidepod. Each hand approaches from the outside. The arm solver tracks the moving panels, leaves room for neighbours and aims at the same wrist position when limiting twist near a straight elbow.

The following tests read the hand capsules from the drawn skeleton. Each row covers 60 scenes on GP and Club. The 30 Hz seeds were 0, 67 and 139. The 60 Hz seeds were 19, 47 and 92. Use `node tools/rollover-grip.mjs 60 19 both` with the corresponding rate, seed and starting position (`roof`, `side` or `both`). These are tuning cases. The before and after measurements use the same crew and fault thresholds.

| Start | Sustained overlaps before and after | Hands within 4 cm during the push | Peak fingertip speed |
| --- | ---: | ---: | ---: |
| Roof, 30 Hz | 56 to 0 | 59.9% to 79.3% | 6.97 to 3.55 m/s |
| Roof, 60 Hz | 33 to 0 | 60.8% to 79.2% | 18.32 to 4.83 m/s |
| Side, 60 Hz | 1 to 0 | 30.6% to 57.2% | 16.01 to 6.04 m/s |

At 60 Hz, 230 of 450,240 hand samples still crossed 2 cm of penetration, down from 1,954. Distance to a panel is a proxy for contact. It cannot tell whether the fingers grip correctly or whether a hand is bearing weight. A further Club case at seed 307 had no room for any of the four operators beside a barrier in both builds. The measurement rejects that case as incomplete.

Across the 100 medical cases sampled at 15 Hz the 14 sustained rollover overlaps cleared. The 15 other crew events remain, 4.80 s in total. All scenes finished in the same time and none of the previously clear cases gained a fault.

### Inside the ambulance

`node tools/ambulance-check.mjs` cross-checks the driver against the vehicle model and doors while loaded. All 480 driver-only hull flags in the medical sweep fell within this phase. In the 30 ambulance cases the detailed check sampled 62,704 body capsules. The maximum reported depth was 1.5 cm and no sample exceeded 2 cm. The model uses 3 cm cells, so this check cannot rule out small contacts. The original hull flags are retained.

### A car on its side against a barrier

Club case 435 from the extra seed 307 run now has all four people in view. If the normal line is blocked, the crew checks the open side for standing room and a clear retreat. They grip the underside and step back as the wheels come down. The roll itself is unchanged. This requires space on the opposite side. Cars on their roof use the existing choice of roll direction.

Run `node tools/rail-clearance.mjs 48 313` from the repository root. The test covers 50 fixed crash sites on Club, GP and rot-916937. They were selected for an obstruction in the push line and enough room opposite. A missing responder, a blocked position, a retreat under one metre or a sustained overlap on approach or during turnover fails the check.

| Cases | Four responders throughout | Sustained overlaps on approach | During turnover |
| --- | ---: | ---: | ---: |
| Seed 313 at 30, 48 and 60 Hz, before | 0 of 150 | 905 | 163 |
| Same cases, after | 150 of 150 | 0 | 0 |
| Seed 67 at 43 Hz and seed 29 at 39 Hz, after | 100 of 100 | 0 | 0 |

There were 18 runs with nobody at the car before this change. All 250 runs now finish the lift. Tracking both hand capsules on each frame still found 31 of 688,000 samples more than 2 cm inside a panel. Peak fingertip speed was 4.97 m/s or less. The sustained threshold is 0.1 s. These counts cover the approach and lift only. The driver extraction, transport and ambulance tests are separate.

## Starting a fresh browser

Run `node tools/startup-benchmark.mjs --dir dist --max-ready-ms 18000 --max-task-ms 1500` after building the site. Add `--surface wet` for rain. Chrome opens one 1920 × 1080 tab on loopback, selects Time Trial and presses Drive as soon as the grid opens. The longest task comes from the browser's Long Tasks API. It measures time the main thread could not handle other work. Neither gate measures download time over a phone network.

| Dry circuit 916937 | Grid | Drive | Longest task |
|---|---:|---:|---:|
| Before, release 98 | 12.97 s | 16.36 s | 3.96 s |
| Staged scenery | 11.32 s | 14.64 s | 0.99 s |

These are column medians from six alternating fresh-browser launches in the order ABBAAB on the Ryzen 7 9800X3D and RTX 5090, Chrome 159 on Windows. The queue reserved the PC exclusively for each short measurement with normal process priority. Other desktop programs and the driver cache can affect these results. Drive ranged from 15.89 to 16.58 seconds before and 14.22 to 15.04 seconds after. All launches prepared 269 programs by Drive and drew a frame without WebGL errors.

The landscape now yields between construction steps. The flag masks reuse adjacent samples and match the original filter at all 65,536 flag texels. On desktops with parallel shader compilation the browser can queue another batch and upload pending textures while the driver works. The full warm-up and final image checks still run. Phones and synchronous drivers retain their existing shader fences.

## Delayed scenery on a live lap

To reproduce the slow-network case, run `node tools/solo-profile.mjs --dir dist --native --late-textures --no-shader-cache --out delayed.json` after a production build. This holds the optional character and camp images until 4.5 seconds into the drive. It also checks that the detailed people replaced the loading geometry and that the finished lap matches the reference physics. The Chrome flag disables the browser shader disk cache. It cannot flush the graphics driver's own cache.

The previous client could ask the graphics driver for its first indexed character draw mid-corner. The prewarm pass now draws a triangle with the same vertex layout as the loaded crowd. Image decoding preserves packed colour channels. A failed set leaves the simple models available. Complete sets upload one texture per animation frame.

| Chrome 159 on Windows at native 1920 × 1080 | Average fps | 99th percentile | Worst frame | Frames over 50 ms |
| --- | ---: | ---: | ---: | ---: |
| Before, release 93 | 153.9 | 12.2 ms | 145.5 ms | 3 |
| Scenery changes alone | 153.6 | 12.2 ms | 36.4 ms | 0 |
| With assisted walks included | 155.3 | 12.2 ms | 42.5 ms | 0 |

These single runs used the same 74.845 s Club driving trace, nine held files and a 56,295-vertex replacement mesh on a Ryzen 7 9800X3D and an RTX 5090. They measure a specific hitch on that machine. They do not establish GTX 1080 performance, a faster average or a shorter download. `--draws` adds per-draw timing and upload data for diagnosis and changes the workload. Leave it off for performance comparisons.

## Car shadows

The side panels use several paint materials. When the entire indexed surface casts the same opaque shadow, a single draw can cover all those groups. The colour pass still uses the original paint. Movement, crumpling and visibility use the same meshes.

Run `node tools/panel-shadow-check.mjs` with Chrome and the tools dependencies installed. It compares every byte of the 1024 × 1024 shadow map and a 384 × 384 colour image on the same GPU, before and after grouping. Cases include the starting grid, low sun, a dent, a missing wing and reset. All ten comparisons matched on the RTX 5090.

| Isolated body, one directional light | Triangles | Previous shadow draws | Grouped |
| --- | ---: | ---: | ---: |
| Detailed body | 111,356 | 76 | 59 |
| Detailed, missing wing | 106,764 | 74 | 58 |
| Fallback body | 49,136 | 89 | 62 |
| Fallback, missing wing | 48,548 | 86 | 61 |

These counts cover the car model in one shadow pass. Total frame time also depends on the rest of the scene, reflections, shading and browser load.

Check the separate contact shadow under each car in a dry GP race. From a low trackside camera, follow the leaders through the first corner and replay the same passage. The front wing leaves a wide, shallow shadow ahead of the front tyres. The rear diffuser leaves a narrower one behind the rear tyres. Check that the shadow follows the banking while a car leans under braking. Try sunset and a wet road too.

In `worker`, run `npm test -- test/rival-shadow.test.js` for the texture orientation, lap seam, slope, lift and reuse checks. Each visible rival still uses one two-triangle sheet in the main view. To check it in a frame, compare the render with the same camera and the rival sheets hidden. Keep the shadows from the sun enabled for both images.

### Opponent wheel travel

Run `npm test -- test/car-corners.test.js test/ai-projection.test.js test/rival-wheel-shell.test.js` in `worker`. Local opponents use the four shadow heights to move each hub within the AR-01 suspension stroke. The body still dives and leans. On a sharp crest a tyre can lift after reaching full extension. Pit crews retain their own poses. Local replay can rebuild the bank from a recorded heading, but that heading alone cannot recover the exact pitch and roll. Online cars and reviews use the recorded wheel centres.

For a visual comparison use an eight-car GP grid with seed 275. Follow the first car at the start, under braking and through turn one, then seek through those moments in the replay. Check the gap between tread and road, the direction of the front ducts and the alignment of the rear shafts. Compare the same cars and main camera when counting draw calls. Near the edge of the frame a whole assembly can enter or leave view. On the full grid the seven opponents took 300 draws before and 294 after, with 427,679 triangles either way.

### Two online drivers at 1080p

On release 104, two local Chrome clients ran the same dry race with two AI. Both rendered 1920 × 1080 on the 9800X3D and RTX 5090. Added transport delay was 35 ms in each direction and measured round trip was 72 ms. Both clients finished on tick 27,699 and replayed the same result. This was a local network test with scripted inputs.

| Client | Average fps | Frame p95 | Frame p99 | Longest frame | Frames over 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Host | 70.4 | 24.3 ms | 36.3 ms | 60.6 ms | 2 |
| Guest | 65.7 | 24.3 ms | 36.4 ms | 72.6 ms | 7 |

The averages hide slow frames. A steady 60 fps would require 16.7 ms frames. Test separate machines over a real route and repeat on older hardware.

### Smoke, fire and debris

The five particle rings contain 3,300 slots. Empty rings are skipped. Each occupied ring retains its original drawing order, including sparks that bounce and spawn new sparks. The check in `worker/test/world-fire.test.js` compares the same bursts with and without a full scan and checks that clear frames read zero particle slots.

A local comparison with release 105 covered 245 frames each of a stationary car, a dry run, spray, a crash, fire suppression and mixed bursts with resets. Counts, cursors, visibility and the active instance data matched on every frame. A separate warmed Node check on the 9800X3D took about 1.3 µs per dry-road update, down from 6.7 µs. That is a small part of the frame. This check excludes the renderer.

## Incident review and wheel motion

Run `node tools/review-motion.mjs` with the staged kernel. The default case uses the archived Caldanche revision 1 race. Give it a four-car recording from that circuit to check another version. It replays the inputs in a second world, checks each active driver's controls on every tick and compares all the wheels at recorded marks, incidents, start and finish. It samples intermediate wheel errors every ten ticks.

| Four-car review | Wheel samples | Prior rotation error p95 | New rotation error p95 | Hub position error p95 | Peak hub error |
| --- | ---: | ---: | ---: | ---: | ---: |
| Archived revision 1 | 64,976 | 167.39 deg | 0.34 deg | 1.93 mm | 10.35 mm |
| Assisted revision 3 | 62,112 | 167.95 deg | 0.36 deg | 2.11 mm | 4.89 mm |

Previously all four tyres used the first tyre's rotation. Counting each tyre's full turns between samples preserves rotation through wraps and reversals. The two recordings produced 317,672 matching sets of steering and pedal values. At the 304 selected wheel poses, hub errors were below 0.01 mm and rotation errors below 0.0001 degrees. This measures agreement with the simulation. It does not measure a real tyre. The extra local wheel and command cache is bounded at 2.86 MiB for a four-car race. It adds no bytes to network packets or exported recordings.

With the moving hubs and distance-based detail enabled, two 69.25 s Club runs on this PC produced 77.6 and 79.4 fps on the 1080p host and 75.8 and 77.3 fps on the 1024 x 640 guest. Both hosts measured 18.3 ms p95 and 24.3 ms p99. One run exceeded 50 ms once on each client and the other passed the full frame gate. Both browsers and the offline world agreed on the state of all cars and a finish on tick 27,699. These runs preceded the final audio and inspector changes. The results still vary, especially when both clients share hardware.

### Comparing two recordings

For Caldanche, run `node tools/review-motion.mjs host.json guest.json` and repeat with the files reversed. Both orders of the assisted example passed 155,264 control comparisons and 96 wheel checks each. That includes each driver's two private marks, the start and the finish. The comparison uses the existing frame limit. A second local cache can exist during verification until the viewer switches over. The old view stays available if the check fails.

`node tools/online-smoke.mjs --dir dist --grid --delay 35` compares all four rendered car transforms at a host mark from both seats. With interpolation the host position differed by 1.39 mm in one run. With the additional sampled ticks the test found identical positions and orientations. These are two automated browsers using WebRTC on one PC.

## Wheel and controller calibration

A simulated wheel swept 41 positions on each of 16 ranges from 180 to 2,520 degrees, including a sensor with different travel on each side of centre. A separate check measured the two front uprights at eleven positions in the released WASM. After removing toe, each angle was within 0.01 degrees of the steering geometry. Chrome showed 90.001 and 134.996 degrees of rim rotation for 90 degrees left and 135 degrees right. The setup test covered range changes, reset, undo and the previous 900-degree profile.

Three independent GP guide laps updated the pad every seven, eight or nine physics ticks. The minimum and maximum gearshift peaks changed from 0.206 and 0.230 to 0.230 in all three. The peak wheel command fell from 0.926 to 0.838. The high-frequency motor peaked at 0.648 to 0.649, up from 0.542 to 0.553. All runs produced the same simulation state on tick 30,103. The original [feedback test](FFB.md) also checks neutral output and a simulated crash. The driving tests used mock endpoints only.

A separate comparison used the normal guide pace on Club and Caldanche in dry and wet conditions. All four laps kept the original tick count and state hash. Neither build saturated output. A local Chrome run also passed the 400 Hz CSV, steering reversal, keyboard override, pause, resume and mock wheel disconnect tests.

## Source checks

Use the shared PC queue for game, heavy or graphics jobs. Request exclusive timing windows for measurements. Run from the checkout root, with dependencies installed, a staged kernel, and the production build prepared.

- `node tools/rig-smoke.mjs`
- `node tools/feedback-regression.mjs lap`
- `node tools/solo-profile.mjs --dir dist --trace --out solo.json --native`
- `node tools/online-smoke.mjs --dir dist --grid --lap --profile --out mixed`
- `node tools/drive-report.mjs --check --native mixed/host.json`
- `node tools/online-smoke.mjs --dir dist --grid --delay 20`
- `node tools/review-touch.mjs --dir dist --out touch`
- `node tools/handling-check.mjs assets/practice/ar01.wasm handling.json`
- `node tools/online-delay.mjs`
- `node tools/pedal-check.mjs pedals.json`
- `node tools/online-pedals.mjs feedback.json --compare`
- `node tools/online-delay.mjs --matrix --aids`
- `node tools/online-delay.mjs --matrix --grid --aids`
- `node tools/online-browsers.mjs --grid --lap`
- `node tools/online-browsers.mjs --host firefox --guest chrome --lap`

## A crowd getting clear

Use `worker/test/crowd-escape.test.js` for pit and ground actors. The first reaction and preferred pace have separate seeds. A hesitant start can lead to a sprint. On steps or in a queue a person's preferred pace is an upper bound. The actors accelerate and brake, and the animation follows actual travel. The test also checks that the escape route is open and that changing the frame rate doesn't change who gets away.

Run `node tools/crowd-escape.mjs` from the repo root on a WebGL 2 machine with Chrome and the tools dependencies. It samples the live vertex programs by transform feedback. In the fixed trackside sample of 224 runners the 10th, 50th and 90th percentiles of peak speed went from 3.9 m/s for all three to 3.04, 3.87 and 4.77 m/s. The stand sample held its position at full evacuation and kept row order on the way back. The minimum center spacing there was 0.354 m. These are scripted checks on the centers of the people. They do not test every seat layout or contact between arms.

## Through the halo and into the crew vehicle

- `node tools/driver-exit.mjs` samples the actual joints in 36 climbs, on both sides, with intact or missing sidepods, at 30, 48 and 60 Hz. Pass a new JSON filename for the frame data. The largest interval without a supporting hand or boot went from 0.63 seconds to zero in these climbs. During the swing the ankle stayed at least 0.269 m from the hip. The largest estimated overlaps against the halo were 8 mm at the thigh and 6 mm at the forearm. These measurements use segments with radii, not a cloth contact solver.
- The crossing waits on the actual feet. At a roadside barrier the supporting hand stays in world space until the hips settle. The regression covers a change of grade on the return from the protected side.
- `node tools/medical-reach.mjs reach.json` uses eight staged recoveries at three frame rates. Of 10,048 settled grip samples, 8,923 came within 6 cm of the scripted target, up from 7,336. This counts the distance to the glove, including misses. A successful script alone does not imply a good grip.
- The 100-case split medical sweep above went from 15 sustained crew contacts in 12 scenes to zero at its 15 Hz sampling rate. All scenes ended and cleared the area. The 480 separate driver-only ambulance hull reports were unchanged. See “Inside the ambulance” for the vehicle check. This test does not prove clearance between samples or in every crash.
- The rear passenger exits at the door assigned to that seat. A blocked door or occupied aisle delays boarding or prompts a check of the other side. A sideways step on a pod no longer starts a second walking stride.

## Suit deformation under load

Treat the mesh as cloth panels around moving joints. We fit only the existing weights. A corner at a texture seam shares the fit of its matching corner, and a painted finger, visor or shoe sole stays anchored. The helper fits the driver suit below the belt and the eight crew bodies at three levels of detail. It adds no joint, vertex, material or browser code. The compressed crew file grew by 393 bytes.

Use the original inputs at `c874536` or a fresh export of the same models. The solver expects unmodified inputs. Capture on that same revision with the seeded version of `body_shape.mjs`. These are development jobs. Use the shared queue for captures and fitting.

```sh
node tools/body_shape.mjs --tracks gp,club --from 15 --runs 5 --hurt helped,arm,unconscious,leg,trapped --every 0.26 --poses poses.json --pose-seed 193
python tools/fit-suits.py poses.json out --device cuda --assets path/to/original/worker/public
node tools/body_shape.mjs --tracks circuit1,rot-916937 --from 27 --runs 4 --hurt arm,leg,unconscious --every 0.26 --poses holdout.json --pose-seed 672
```

The offline fitter uses NumPy and PyTorch. CPU is the default. Check the outputs before copying them to `worker/public/models/crew.bin` and `worker/public/js/driver-figure-mesh.js`. No texture, index, rest position, normal or bone ID changed. On the two unseen circuits, the driver thigh went from 25 flagged poses to zero out of 6,900. Worst sampled thigh stretch fell from 3.81 to 2.68 times the standing edge length. The sampled crew knees went from 1.42 to 1.29. Some local folds remain. On that same sparse sample the worst elbow edge rose from 2.05 to 2.34. Inspect sleeves in motion as well as checking the body totals.

### Driving and rules, December 2026

- Run `node tools/cockpit-view-check.mjs` with a desktop browser. Check that 27-inch 16:9 and 34-inch 3440×1440 at 65 cm both measure 29° vertically. Verify the line controls and both cameras after changing speed and reloading.
- Run `node tools/steady-corner.mjs` for steady dry, boosted and wet measurements. See [Formula 26](FORMULA-26.md) for the speed, slip and spread gates. Two 144-row runs agreed. Keep peak telemetry separate from sustained lateral acceleration.
- In 50 paired straight-line stops on Pro, 39 front lockups fell to zero. Six shorter approaches grew by 0.35–0.88 m. Check the wet 200–10 km/h case at stock balance (119.11 m to 103.51 m). Preserve analog inputs and check for an inside lock if you stay on the brakes when turning.
- In 92 scripted virtual safety car returns on both sides of the circuit at 90–95% of the limit, the previous controller left 32 unresolved after eight seconds and made 13 contacts. All 92 cleared without contact on the new controller. Race rule tests cover reciprocal passes, expiry, pits, retirement and the chequered flag.
- The combined change passed 276 tests in 20 suites, including replay, input, AI and race rules. This is a browser and software check. Physical wheel response and multi-monitor setups remain unmeasured.

### Longer direct races and local review

- Use `node tools/online-smoke.mjs --grid --lap --three` to compare two local Chrome WebRTC clients with a four-car offline simulation. The reference race finished at tick 80,349. Check eight lap markers and seek to both players' third laps. `--grid --lap --rematch` covers two one-lap races on a single connection. Both reproduced tick 27,699. Two earlier runs voided on a timing fault. The cause remains unconfirmed. Never relax the input deadlines for a browser test.
- Use `node tools/race-review-check.mjs` to inject synthetic race frames into the practice build. At 270 seconds, verify incidents at 16, 32 and 58 seconds after they have left the rolling buffer. Check keyboard, touch, result focus and player and rival camera placement. No network service or persistent storage is needed for local clips.
- The combined regression run included 278 tests in 26 suites. All of the browser proofs use the local machine. They do not measure long-distance jitter or physical touch and wheel latency.

### Checking crash cameras

From `worker`, run `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism test/rescue-medical.test.js -t "pinned broadcast|passing replay|blocked replay|departing ambulance"`. The GP case puts the car behind a sign at station 150. It checks the uncorrected sightline first. The other cases distinguish a passing car from a lasting obstruction, check the return to the usual chase height and follow a patient through loading and departure.

In local practice, use `window.__sttr.setCamera("tv")` or `window.__sttr.setCamera("chase")`. Read the current mode with `window.__sttr.info().camera`. During recovery, inspect `window.__sttr.rescue.medical`. Its `eye` records the staged shot, `view2.eye` records the ordinary response, and `incident.alternate` holds the fallback broadcast tripod when one is in use. `view.clear` measures the environment and `view.cover` estimates crew obstruction at shot selection. Check the actual picture through the full walk and door closure. A privacy screen should still hide the patient.

### Braking references, queued braking and wheel output

- The dry approach survey covered 14 Caldanche turns with a speed loss of at least 100 km/h and braking at least 70 m before entry. Twelve previously had the full 150, 100 and 50 m sequence. All 14 now do. The cockpit check saw all 47 boards by day and at night on both default and low detail (188 views). The six new boards add 36 triangles and share the existing batch. Short approaches retain only the signs that fit.
- In 592 paired dry Pro keyboard stops with local simulations of online input queues, 411 shortened and 181 stayed identical. Across the changed stops, front lock dropped from 411 to eight. The 162 other locks remain. An audit removed eight duplicate road and input combinations from the original 600. Short queues, analog controls and Normal mode keep their behavior. See [the test conditions and corner entry trade-off](FORMULA-26.md#queued-online-brake-commands).
- In the wheel output harness, after 175 ms without a frame, the old buffered impulse was dropped. Peak initial demand in the startup probe fell from 74.73% to 4.22%. Reversed effort spent at most 6 ms pushing the old way in the sampled traces, down from 33–44 ms. These readings describe browser output. Physical motor response, driver comfort and the effect of device-specific filtering still require a wheel test. See [FFB timing](FFB.md#startup-steering-reversals-and-release).
- The combined local run passed 173 tests in 11 suites. No changes to physics, saved driving commands or leaderboard formats.

### Spectators in a moving camera

The WebGL2 check in `node tools/crowd-escape.mjs` now records wrists, forearms and fingers from the same shaders and model that draw the crowd. A close-up pass follows 112 people over 137 frames, including three wheelchair users and seven builds. The check samples 48 vertices per hand. A contact counts once per actor and frame if a sample enters the inner 88% of a moving torso ellipse.

| Measure | Previous | Current |
| --- | ---: | ---: |
| Frames with a hand or forearm deep in the person's own shirt | 5,964 | 0 |
| Contacts with the next spectator | 2,185 | 517 |
| Contacts with the previous spectator | 103 | 0 |
| People with hands at least 17 cm apart vertically in the flinch sample | 3 | 61 |

All measured hip and leg paths matched the fallback. The 224-person movement run retained its 10th, 50th and 90th percentile start times of 0.783, 1.167 and 1.600 seconds. Peak speeds at those percentiles were 2.307, 3.002 and 3.854 m/s. Three further layouts with broad builds recorded zero deep self contacts in 46,032 samples. The proxy leaves some overlap in compressed rows unmeasured.

For a tracking shot the same test compares 1,432 displaced positions against the shader on curves, slopes, multiple scares and recovery. The row displacement and ground checks each differed by less than 0.01 mm. A separate 27 cm forward path in the shader stays inside the original 1.3 m visibility sphere. The previously missing runner appears on high and low detail. This fixture kept one detailed batch and its respective limits of eight and three fine bodies. Escapes cost extra visibility work and can place more occupied cells in view. Sustained frame time on older graphics cards remains unverified.

The integrated local regression run passed 292 tests across eight suites.

### Mirrors at small render sizes

With three Club rivals behind the player, lock the grid clock and compare
the same view with and without those cars in the rear pass. Check a wide
cockpit, a 29° cockpit, driver glances, T-cam, chase and the TV director.
Include a resize to 768 × 432 with the top mirror switched on, a 1024 × 576
viewport at 70% scale and a 390 × 844 portrait viewport. The first frame
after a switch needs a live view. Traffic on the driver's left must appear on
the left and move toward the centre as it pulls into line. Spectator, photo
and review cuts must drop the live player's picture.

The top view uses one continuous rear camera shared with any visible glass.
Large cockpits with just the two wings can alternate side cameras. A visible
part smaller than 16 × 5 drawing-buffer pixels can skip the wing feed. Low
detail or a buffer less than 820 pixels wide uses a 320 × 80 panorama with
up to 18 scheduled updates per second. Cuts and resizes can refresh earlier.
At a 29° cockpit field of view with the top view off, both wings were outside
the image. The repeated four-frame sample eliminated two extra scene passes.
This measures draw work. Hardware frame times and physical phones need a
separate test. Run `worker/test/mirrors.test.js` for camera selection, cadence,
damage, context recovery and invalidation at the size boundary.

### Wheel contact in a shared race

Run `worker/test/tyre-marks.test.js` and the Club WebRTC smoke test with two and four seats. The smoke test compares the complete road texture on both peers at the flag as well as the winner and car states against the offline race. A matching empty texture fails. On the dry Club fixture the two drivers finished at tick 30,201 with matching red-channel totals of 54,306. With two additional AI cars the totals were 101,170 at tick 27,699.

The texture integrates confirmed contact every ten physics ticks. This keeps the rubber budget constant at 30, 60 and 144 Hz even during skipped draws. Near-camera skid strips and smoke are cosmetic and can differ by viewpoint. Line-following rivals use approximate contact. The referee, grip model, network messages and ghost format are unchanged.

### Seeing an overlap and reading a split

A driver moving past two metres to either side first triggers the flank warning at the existing boundary. The light persists briefly as the other car leaves. A fixture moves that car by one centimetre per step with five centimetres of alternating position error. The light comes on once and clears once on both sides. The lateral and rear sweeps exercise amber and red as well. These tests use calculated car positions. They do not measure whether a driver sees or reacts to the warning.

Time trial, an AI start and an online grid have separate records. Each grid gets a fresh clock. The timing tests compare sectors against the previous lap's bests, check both signs at 2.5 ms, and keep a tie neutral. The elapsed time to the last checkpoint must be subtracted once on a four-sector lap. A finish closes the final mini-sector. Driving backwards across the start cannot paint a whole strip green.

The focused checks for timing, warning lights, guidance and frame reports passed 70 tests. Run `node tools/race-review-check.mjs` for an AI clock and review transition, or `node tools/online-smoke.mjs --dir dist --lap --grid --profile` for both seats, the finish line and the [local delay report](ONLINE.md#check-your-own-controls). Browser tests require a local build and the tools dependencies.

The 35 ms each-way browser test exercised two 1920×1080 Chrome windows and two AI cars at Club. Both seats finished the same tick as the offline field, with the same winner and hashes. Each captured 2,770 groups. The measured input-to-physics 95th percentiles were 145.4 and 151.2 ms. The corresponding times to CPU submission were 155.3 and 162.8 ms. The test excludes the wait before the input group, the GPU and the display. This is a repeatable local link simulation. A real long-distance race needs its own measurement.

In the browser layout test, 40 flank cases, 60 active indicators, 69,453 steering points and 84 control hit areas passed. At 844 × 390, the wing control covered none of the right mirror glass in normal cockpit or helmet view. Smaller screens and manual shifts need a separate check.

### Extra online launch delay

The virtual clock reproduces an 80 ms best round trip with two late probes and a 125 ms starting buffer. It schedules paints independently of the real time the host spends on the checks. Real WebCrypto completions for a single simulated instant are delivered in request order in this test. The production protocol is unchanged.

A first attempt added one stationary frame to each seat in a retry case. After stabilising the test clock we compared the unchanged scheduler (0ee6c87) and a two-second quiet period after a spike (2ac195b). Across both seeds, 32 ordinary cases kept identical timings and 22 launch cases retained their outcomes. No completed launch case added a stationary frame, a stall, a gap over 50 ms or a longer worst gap. A 350 ms interruption recovered and 950 ms voided.

| Display | Settled input deadline to physics p95, before | After |
| --- | ---: | ---: |
| 84 Hz | 138.8 ms | 129.3 ms |
| 78 Hz | 139.8 ms | 131.4 ms |

Both seeds gave this result. Display refresh and route changes affect the benefit. These times exclude graphics and input hardware. For browser profiling, match the negotiated delay and both display rates before comparing runs.

### Cockpit exits and walking support

For the unassisted exit, put weight on a hand and boot before lifting the pelvis. For the assisted exit the shots share one seated pose. The leading foot follows a curve over the edge. The driver uses the other leg to lower their weight. Helpers track the moving forearms. When a wrist is injured, one palm is near the elbow and the other is closer to the middle of the forearm. The helpers start the walk at the actual ground height.

The wrist test compares each fully engaged hand's reach point to its assigned contact. A miss exceeds 6 cm. This checks the skeleton. It cannot detect every finger clipping the suit. The first twelve scenes stay fixed across trials. Each scene contributes equally to these means. The starting version already includes the new solo exit and leg path.

| Measurement | Initial | Selected |
| --- | ---: | ---: |
| Missed while rising with help, 11 scenes | 33.46% | 7.94% |
| Missed while crossing the cockpit edge, 12 scenes | 58.07% | 2.91% |
| Time all four hands supported the walk, 8 leg injuries | 98.57% | 99.94% |

A wider test exposed a medic's upper arm inside a thigh for 0.20 s. A shuffle to reach the injured arm cleared the collision but left 30.54% of grips short in one scene. Keeping the helper's feet planted and changing the cradle brought that case to 1.56%. The expanded checks also include the opposite arm, sloping ground and 48 Hz. Reproduce with `node tools/assisted-exit.mjs --details`.

## Local grid practice and interrupted controls

Use **Online → Race AI** on dry Club. Test with a partner disconnected, then with WebRTC unavailable. Choose **Add two AI drivers** for a four-car grid. Save an online review before testing. Mark a new incident, retire, rewind, swap seats, rematch and leave. The prior saved run should still open. A restart during a local pause must never create an opponent or publish evidence.

`node tools/practice-grid.mjs report.json` checks two circuits, one or three laps, two or four cars, and a parked or moving human. The 16 runs checked 1,085,510 ticks and 2,707 replay checkpoints. These are fixed inputs, with no claim about how a human will race. The pause tests cover a 200 ms control backlog, a 710 ms interruption, a combination of slow frames and a partial input group, and the time limit for each distance.

On a shared PC use the graphics queue for the Chrome checks. Run `node tools/grid-practice-check.mjs` and `node tools/grid-layout-check.mjs` with ordinary drawing enabled for hardware review. The public CPU jobs check the DOM, navigation and simulation with WebGL draws suppressed. `grid-practice.test.js` also checks the final replay stamp with both fields and stale throttle released after a pause.

## Private setup testing

Use the test car on Club, restart, leave and drive a standard car. Check both CSV exports before restarting. In the optional setup, a failed module download must leave the garage usable. In the standard car, personal bests and online checks must still work. See [the setup tests](SETUP-SENSITIVITY.md) for inputs and expected directions of change.

The automated Chrome check compares a complete lap with an independent Node replay, including its tick count and final state. It also tries an invalid module, retries, navigates the panels and checks the session requests. The public runner skips GPU drawing. A separate physics job exercises 20 steering runs and 40 power and lift-off runs. The stock WASM still has to match the referee build byte for byte.

## From the cockpit to the stretcher

The crew now lift the board clear of the halo before a separate shot shows five people lowering it by 562 mm. The medic supports the helmet while the bearers take the weight at the shoulders and legs. Urgent scenes keep the short route. Both hands release the last strap before the attendant stands up. The four carriers stay over planted boots, bend their knees and start walking after the lift.

The contact check evaluates the rendered glove bones. A pad lies 55 mm along the palm and 19 mm inward. The verifier casts a ray from inside the actual helmet mesh and checks the gap at the pad, knuckle and fingertip. The gap is radial. It can differ from shortest distance at a glancing angle. Positive gaps point away from the shell. Near means a pad within 42 mm, with a separate guard on direction. A deep sample is any of those three points more than 40 mm inside. The support check requires at least one inward glove within 54 mm during a requested hold. It does not infer a force or medical outcome.

In 36 cockpit lifts at six frame rates, 24,374 of 26,004 glove samples (93.73%) were near the shell. 98.11% faced it within the stricter angle limit (cosine above 0.65). 11 samples (0.04%) went deep. The worst was 56.8 mm. 110 pads missed by more than 75 mm. Across cockpit support and the transfer together, at least one hand supported the helmet on all 20,170 measured frames. The shell still clips occasionally. An earlier 18-case cockpit pass found only 57.22% near and 10.42% deep. The full set adds different crash sites and frame rates.

The other test measures the rendered grip in stretcher coordinates, including pitch and roll. The side rails have a radius of 15.5 mm. Require the centre of each grip to stay within 42 mm of its rail and in the intended section. Require both boots on the ground through the squat, with at most 20 mm vertical error at the lowest sole point and 30 mm horizontal drift from the first frame.

In 86,672 grip samples from the lift and walk, the largest distance to the intended rail was 41.5 mm. The four-point check on each of 66,208 boot samples gave a lowest point between -2.7 and +0.9 mm relative to terrain. The largest lateral movement of a sole marker was 1.6 mm. In Club 118 at 24 Hz, keeping more weight over the heels as the bed rises reduced one hand’s worst rail gap from 45.2 to 19.0 mm. The separate pose test uses eight slope, scale and stance variations, up to a 23.32% grade. Steeper banks off the road remain a risk. This check covers the four bearers through the squat. Other actors can still slide.

During the descent, each lower bearer follows the solved thigh and shin. The test checks all four palms against tapered leg shapes, including which way the palm faces. Every hand must spend over 90% of the loaded frames within 30 mm, with a 40 mm guard on penetration at the palm and three finger points. Four upper palms must stay within 45 mm of the board handles. These checks approximate the surfaces. Use close views to inspect the actual cloth and thumbs. The attendant now works at the waist buckle, away from the shoulder bearer, and the rescuer takes a shorter step back when space behind the heels is tight.

The suit test sweeps 336 poses across eight body builds and two levels of detail. The mean elbow contour error dropped from 0.293 to 0.254. The knee error dropped from 0.208 to 0.164. Severe elbow compression counts fell from 12,556 to 9,910. Stretched elbow edges increased from 404 to 460 and severely pinched knee edges from 112 to 114. In 65 additional scene poses, both elbows and both knees lost less surface area, with the same bone transforms outside the suit changes. Elbow width and the outer silhouette of both joints remain visible limits at full flexion.

To reproduce, run the two glove suites in [Simulation checks](SIMULATION-CHECKS.md). Each group also scores 24 transfer checks at each of three frame rates. The two sets use distinct sites and frame rates. Both sets informed the final tuning.

A rescuer changing speed keeps the same foot arc until the boot lands. `worker/test/gait-crossing.test.js` varies the pace across the shuffle threshold on level ground and a slope, forward and backward at 30, 48, 60 and 120 Hz. It checks foot height, pitch and movement during ground contact.

## Hand contact during rescue

Run `node tools/rescue-grips.mjs results.json --every-frame` through the shared queue. Use a fresh output path each time. The five rescues include a steering wheel handoff, a hydraulic cutter, a panel being lifted away, a transfer to the board and the ambulance doors. The report separates the nearest vertex of a posed glove from the wrist's animation target. A small distance alone cannot tell which side of the glove the bar is on. The board check also measures how far the bar sits inside the curl and how much clearance it has from the back of the glove.

Replace `--every-frame` with `--assisted` to check a supported exit. Watch the elbow as the leading hand releases the rail, passes the driver's knee and takes the sleeve. Use `--banks` to check the load on the two sides of the cockpit at different frame rates. In particular, a high shoulder and low foot on opposite sides of the car can leave the near bearer's elbow in the head supporter's path. A successful run covers the named holds and sampled postures. The distances do not exclude short intersections elsewhere.

Repeat `--banks` with `--app-track` to use the circuit hash that selects the cast in the browser. Keep both results. A change in a bearer's height can put a sleeve through the intake or a hand behind the bar. The two runs each sample 58 lifts on GP and Club, including Club 136 at 24, 25 and 30 Hz. Check the elbow at the middle handle as the medic rises beside it. In GP 123, watch both sides of the helmet and the far sleeve at the intake. Follow the shoulder, elbow and wrist continuously through each change of grip.

The lift check needs at least nine seconds of support **per glove**. It skins the glove and measures the distance to the closest triangle of the shipped helmet, with limits of 12 mm peak gap and 5 mm mean gap. Its 22 mm depth check estimates the inside from the shell centre. The sign can be unreliable at the liner or spoiler. Keep the independent outer-surface ray test below. Review the raw `faults` array for incidents before and after the lift, which this gate does not cover.

The same bank runs measure each supporting fingertip in world space on consecutive frames. Keep the 7.5 m/s continuity limit from the helmet check. In the GP 126 circuit cast at 48 Hz, inspect the far wrist from both sides as the helmet clears the intake, especially 2.4–2.95 seconds into the lift. A hand can touch the helmet in both frames and still jump from one side to the other.

For the same shot at 48 Hz, require at least two fingers within 5 mm of the helmet in 18 of the 24 frames from 116 to 139, including every frame from 128 to 134. The test separates the four fingers beyond the webbing on the rest mesh and follows their skinned vertices.

While the driver rises, inspect both gloves at frames 144–171. Each needs two fingers within 5 mm and the palm within 12 mm in at least 21 of those 28 frames. Use only the inner palm, 12–88 mm from the wrist and at least 3 mm toward the gripping side in the rest mesh. During the upper hand’s turn from the crown to the ear at frames 188–249, require the same palm distance with one finger in every frame and two fingers in at least 28 frames. Check the thumb and the outer fingers from above at frames 195 and 226. The fingers share joints, so some can remain raised even when these checks pass.

Contact with the back of a glove can pass the distance check. For each supporting hand the bank tests also measure the direction from the palm to its pad, 55 mm along the hand and 19 mm towards the gripping side. A negative `facing` value means the hand turned away from the helmet centre. Inspect both gloves together on film as the upper hand passes the lower one, including the approach over the engine cover.

Also watch the two front bearers’ lower hands on the cockpit lip. Both should slide forward with the lift and rise before turning towards the hoop. The close-up checks 210 or more poses per glove, a finger within 5 mm of the chassis, at least 25 mm of forward movement from 2.05 to 3.58 seconds and a peak tip speed of 7.5 m/s or less through the release. On surfaces within 50 mm, the estimated depth along the nearest face normal must stay within 12 mm. Inspect the other hand on the hoop separately.

For GP 126, check the thumb against the firefighter’s brim from behind the car at frames 124–128. Look down from the nose at frame 131 to see which fingers support the driver. A positive palm direction and two fingertips on the shell can still leave the palm or the index finger raised.

In that circuit close-up, also inspect the four shoulder holds before the bearers reach for the board. One glove vertex can touch the suit while the rest of the hand passes through it. The test checks every sampled glove vertex against the posed driver. For a point to count as inside, its nearest triangle must face away from the point and three rays must each cross the surface an odd number of times. The maximum confirmed depth along the face normal must stay within 20 mm. Seams and overlapping layers can hide contact. As the driver rises, the far bearer’s forward sleeve must keep at least 1 mm between its sampled vertices and the car. Watch the open hand clear the helper’s own helmet and the cockpit rim as well.

Follow both rear hands from 1.8 to 3.8 seconds into the lift. Keep estimated helmet and suit penetration within 20 mm throughout the release. During the rest at the cockpit edge, require a glove vertex within 5 mm of the drawn chassis on each frame. Check the rear hands from 2.31 to 2.50 and 2.48 to 2.67 seconds, then the far forward hand from 3.41 to 4.68 seconds. View both sides during the reach to the handles. A finger near the cockpit edge alone cannot prove the wrist went around the hoop.

### Steadying a lowered helmet

Run `node tools/rescue-grips.mjs fixed.json --pulse` and repeat with a fresh path and `--pulse --app-track` for the browser cast. The five cases use the cadence, slope and orientation from the medical sweep. They cover GP 124, 128 and 131 and Club 134 and 137. Use the shared queue for both runs.

Watch the first 1.2 seconds in particular. The helper takes the ear and crown high enough to clear the rim, then follows the head as it comes upright. Check from the front over the halo and from the opposite side. Look for the hand jumping through the shell or dropping behind the headrest. Review the actual game camera as well. A marshal can block a clear grip.

Each hand has to stay within 6 mm for seven seconds, with no more than 12 mm penetration in these fixtures. The test compares the closest skinned glove vertex to the helmet mesh and checks the orientation of the palm and the fingertip speed. A finger alone can pass the distance check. Look for broad support and check the other medic's hands separately.

On both casts combined, 5,900 glove samples at 30 or 60 Hz had a maximum gap of 2.83 mm, a maximum penetration of 8.53 mm and peak fingertip speed of 3.77 m/s. The earlier poses failed in all five cases against the cockpit. Rerun both halves of `tools/medic_clip.mjs` after any adjustment. Include GP 121 and 123, where a reach up the bank or a step back from the panel can put a boot inside the floor or a barrier.

## Officials at the car and the Turn 6 signal

For a wall-side check run `node tools/medic_wall.mjs` from the project root. It places a car at 45 positions and angles on the inside of the covered tyre stacks on rot-916938. It checks the fascia and individual stacks, sustained body contacts and whether everyone arrived with a gaze target. Use `--root` with another checkout to compare the same impacts. On 28c5e29, five cases had sustained intersections and six were missing crew. The revised approach cleared all 45. This is an arrival check at 30 Hz. It cannot rule out momentary contact later in a rescue.

The space for a rescuer’s head changes when the arms take the driver’s weight. During helmet support, reserve it before reaching and carry the shoulder roll through the neck. On a free reach, compensate after bending. Both poses use the finished head for eye direction. Test both halves of `tools/medic_clip.mjs`, then run `tools/helmet-contact.mjs` and `tools/stretcher-check.mjs` with and without `--extra`. Give each run a fresh output file. In particular, watch the nose-up Club approach at incident 138 and the first two seconds of the rapid lift at 24 Hz. Support by at least one glove and the deepest point of either glove are separate checks.

The fabric fix changes only joint indices and weights in the two packed sets of uniforms. It leaves positions, topology, textures, tools and skeleton size alone. A sleeve once controlled the centre of the jacket and even part of the opposite sleeve. We transfer that influence to the torso, give the collar and sleeve their own share of the shoulder rise, then minimize edge strain over many poses. No neural network or cloth solver runs in the browser.

To repeat the fitting pass, use the **input** models from 28c5e29 in a separate directory, with the layout `before/models/crew.bin` and `before/models/pit.bin`. Fitting already fitted models would change them again. Use this revision of the rig for capture. The first command uses the ordinary and medical rescues from GP and Club. The second includes both arms signalling, cross-body reaches and a full pit service on each side. The third runs offline with NumPy and PyTorch (CUDA was used for the shipped pass). The last command checks two other circuits and a different sample of incidents.

```sh
node tools/body_shape.mjs --tracks gp,club --from 15 --runs 3 --hurt arm,leg,unconscious,trapped --every .26 --poses rescue.json --pose-seed 193
node tools/jacket-poses.mjs actions.json
python tools/fit-suits.py --jackets actions.json --assets before --steps 217 --device cuda rescue.json fitted
# Review and copy the two fitted files to worker/public/models before validation.
node tools/body_shape.mjs --tracks circuit1,rot-916937 --from 27 --runs 3 --hurt arm,leg,unconscious --every .26 --pose-seed 672
```

The new `coveralls.test.js` compares each body with itself as one arm goes up, keeping the same spine pose. It checks both arms on all 12 bodies at all three distances. Inside the central 280 mm of the jacket at 1.01–1.156 m above the sole, maximum movement fell from 264 mm to 2.8 mm or less. Every tested edge over 3 mm in the upper garment stays below three times its standing length. The pit figures use the same standardized arm sweep here. Separate pit tests exercise their own tool and wheel targets.

Across 12 held-out rescues, the sparse shape check flagged none of the 48,122 crew samples for shoulders, upper arms, elbows, chest or neck. Some folds remain at the inside of a bent elbow. These shape scores do not assess joint angular speed, sole contact, individual fingers or the driver's own skeleton. Watch the actual signal and the supporting glove from the side, the helmet and the stands as well. The hand should settle around the front curve of the halo with an unobstructed view of the driver's face.
