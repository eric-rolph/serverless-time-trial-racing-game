# Apex audio 004 follow-up

30 December 2026 · Codex · Local branch `codex/sound-004`

The reference game audio is [PR 230](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/230), deployed as `492d17b` and retained in `f549583`. This review covers changes after that release. It adds no multiplayer, car, physics, weather or cockpit code. The first-play radio warning remains with 003.

## What to listen for

- **Strike and recovery**. At 2.45 s in the barrier scenes the throttle stays constant. The sound now uses the original contact strength for the drivetrain, even when a warm recording reduces the synthesized layer to 11.5%. Torque through the gears, intake and exhaust recovers over 540 ms. A bystander's crash, a panel rub and a foam board should leave the player's driveline alone.
- **Slide, lock and spin**. In the six-second tyre comparison the front pair locks at 3 s and the rear pair spins at 4.5 s. Each corner re-arms after release. Rotating wear follows the same-tick wheel speed, including a measured zero. On unloading, the sample above the grip warning stops. An audio quality change preserves the lock state.
- **Shift and lift**. The power runs shift at 2 s and lift at 4 s. Residual exhaust charge decays with a 310 ms time constant in playback time. At trailing throttle the burn varies in groups of crank cycles. High-load jet noise follows absolute rpm. The collector response on lift follows the engine's redline. The 7,500 rpm scene uses the game's display range. The 12,000 rpm scene is a separate test.
- **Performance**. Gravel follow-up strikes are spaced across wheels and use reusable envelopes. Rain and stone impacts can borrow noise from their current bed. Optional road filters can be prepared during a background bank request before decoding. No buffer source starts until contact. Settled tarmac can hold a small speed increment for up to 21 ms. Wheel load, slip and warning changes bypass this hold.

## Listening evidence

Each round used a new automated listener, with no access to the identity key or earlier reviews. Each pair used an independent random order, matching duration and integrated stereo loudness before mono audition. The meter used a 260 ms block and a nominal −21 LUFS target with shared attenuation where needed. The largest measured mismatch in rounds 5–7 was under 0.00003 LU. The downloadable examples retain both channels. These listens cannot establish physical stereo localization.

The numbers in each cell are **realism / sense of place** out of 10, candidate first. A separate listener rated each round, so use within-round comparisons. The first four rounds and their earlier control are in [the original review](SOUND-004.md).

| Round | Revision | Candidate | PR 230 | Wins / ties / losses |
| --- | --- | ---: | ---: | ---: |
| 5 | `2cb707f` | 6.46 / 6.00 | 6.54 / 6.08 | 0 / 11 / 2 |
| 6 | `57cc47f` | 6.42 / 5.88 | 6.46 / 5.81 | 3 / 8 / 2 |
| 7 | `b3662c2` | 6.15 / 5.96 | 6.12 / 5.81 | 2 / 8 / 3 |

Round 5 lost the rear squeal too early. Round 6 restored road texture but the critic preferred the old slide at 3.2–5.5 s and the body of the old hit. Round 7 restored the slide and won the skid comparison, 7 / 7 versus 5.5 / 5.5. The critic still heard a buzz after the shift and an almost unchanged engine after impact. The broad scores plateaued. Further listening targets the missing live-scale and recorded-hit evidence. The quiet preset is a dynamic-range setting and supplies no time-of-day environment.

### Against the released audio

| Scene | Round 5 | Round 6 | Round 7 |
| --- | ---: | ---: | ---: |
| 12,000 rpm | 6 / 5 vs 6 / 5 | 6 / 5 vs 6 / 5 | 6 / 5 vs 6 / 5 |
| Camera cuts | 6 / 7 vs 6 / 7 | 6 / 6 vs 6 / 6 | 6.5 / 7 vs 6 / 6 |
| Wet hit and radio | 6 / 6 vs 6 / 6 | 6 / 6 vs 6.5 / 6 | 5 / 5.5 vs 5 / 5.5 |
| Night listening preset | 6 / 4 vs 6 / 4 | 6 / 4 vs 6 / 4 | 6 / 4 vs 6 / 4 |
| Loose ground | 7 / 6 vs 7 / 6 | 7.5 / 7 vs 6.5 / 6 | 5.5 / 6 vs 6 / 6 |
| Grip onset | 6 / 5 vs 6 / 5 | 6 / 5 vs 6 / 5 | 6 / 5.5 vs 6 / 5.5 |
| Grid, cobbles and plate | 6 / 6 vs 6 / 6 | 5.5 / 5 vs 5.5 / 5 | 5.5 / 5 vs 5.5 / 5 |
| Slide, lock and spin | 6 / 6 vs 7 / 6 | 5.5 / 5 vs 7 / 6 | 7 / 7 vs 5.5 / 5.5 |
| Spectators | 8 / 8 vs 8 / 9 | 7.5 / 8 vs 7.5 / 8 | 6.5 / 7 vs 7 / 7.5 |
| Storm | 8 / 8 vs 8 / 8 | 7.5 / 8 vs 7.5 / 8 | 7.5 / 8 vs 7.5 / 8 |
| Wheel and cockpit | 7 / 4 vs 7 / 4 | 7 / 4 vs 7 / 4 | 7 / 5 vs 7 / 5 |
| Pass | 6 / 8 vs 6 / 8 | 7 / 8 vs 7 / 7.5 | 6 / 7 vs 6 / 7 |
| Tread condition | 6 / 5 vs 6 / 5 | 6 / 5.5 vs 5.5 / 5 | 5.5 / 5.5 vs 6 / 5.5 |

### Against recordings

The [source ledger](SOUND-SOURCES.md) documents the files and edits. These are approximate timbre references. The available V6 launch is an exterior hillclimb. Other examples include road-car tyres, a gravel trailer, window rain and a stadium. Several references share source material with the game. Synchronized V6 cockpit and trackside takes, measured RPM and isolated wheel microphones are still missing.

| Scene | Round 5 | Round 6 | Round 7 |
| --- | ---: | ---: | ---: |
| Formula V6 | 6 / 5 vs 9 / 8 | 6 / 5 vs 8.5 / 7.5 | 6 / 5 vs 8.5 / 8 |
| Loaded rubber | 7 / 7 vs 6 / 4 | 5 / 4.5 vs 8 / 6.5 | 8 / 8 vs 5.5 / 5 |
| Gravel | 6 / 5 vs 8 / 6 | 5.5 / 5 vs 8 / 7 | 5.5 / 5 vs 7.5 / 6.5 |
| Rain | 8 / 8 vs 7 / 5 | 6 / 6 vs 8 / 7 | 8 / 7.5 vs 5 / 5 |
| Applause | 8 / 9 vs 7 / 7 | 8 / 8.5 vs 7 / 7.5 | 6 / 6.5 vs 8 / 8.5 |
| Trackside | 6 / 8 vs 8 / 8 | 7 / 8 vs 8.5 / 8 | 6 / 7 vs 8 / 8.5 |
| Latch | 6 / 3 vs 6 / 3 | 6 / 3 vs 6.5 / 3 | 6.5 / 4 vs 7 / 4 |

The seven reference pairs averaged 6.57 versus 6.57 in round 5, 5.96 versus 7.21 in round 6 and 6.36 versus 6.79 in round 7, averaging the two dimensions. A 0.4 s switch recording gives little evidence of space.

### What changed after round 7

`327cb6a` and `c709ac1` added the recorded barrier and lower-redline checks. A replay regression in round 7 changed the call signature of a light panel rub. All eight playback-rate and refresh-rate cases now use the original four arguments. A new test exercises a 9.5 m/s impact at the live severity of 9.5 / 22. Reverse, stationary neutral and quality changes also have regression cases. `ec8c4e5` prepares unstarted road sources and consolidates tyre worklet controls.

### Focused follow-up

Rounds 8 and 9 use the same six game comparisons and two field comparisons. They isolate the three requested changes. The separate 7,500 rpm scenes now exercise the game's redline with the concrete bank decoded. The fixture holds speed, throttle and gear constant through an 18 m/s normal impact to make any audible recovery attributable to the sound. The radio scene has no passing rival. Its name in the data is `traffic`. The set does not simulate vehicle dynamics after a collision.

Round 8 (`ec8c4e5`) scored 6.25 realism and 5.75 place, compared with 6.33 and 5.67 for PR 230. One win, three ties and two losses. The critic preferred the recorded dry hit by half a point and heard a persistent whine. They also heard a quick loss of road noise as the tyres slid, and too little release between gears. The two field comparisons averaged 6.00 versus 8.13 across the two dimensions.

Round 9 uses `9a8d45f` with the scheduling changes in `7627c8a`. A short, separate body rattle arrives 94 ms after a strong steel or concrete contact. The case resonance drops under load. The shift reduces exhaust flow over the first 85 ms, and the road keeps rolling underneath a sustained slide. The engine worklet still receives crank speed. The new scheduler keeps the synthetic fallback immediate while the optional collision bank starts fetching in a background task. A browser with the task scheduler can prepare four silent tread layers and five silent weather layers after unlock. Each starts only on demand. The camera settings refresh on a cut and follow the moving trackside camera continuously.

Round 9 scored **5.50 realism and 5.17 sense of place**, the same averages as the control. The reviewer preferred both recorded barrier hits. They heard the second metal response in the dry hit at about 2.7 s. The reviewer preferred the previous slide, lock and spin pulses as well as the weight and release of the wet synthetic hit. Both acceleration runs tied. The field pairs averaged 5.75 for the game and 8.00 for the recordings. No pair in either focused review differed in stereo loudness by as much as 0.00001 LU.

| Scene | Round 8 | Round 9 |
| --- | ---: | ---: |
| Recorded strike | 5.5 / 4.5 vs 5 / 4 | 6 / 6 vs 5 / 4 |
| Recorded strike in rain | 6 / 5.5 vs 6 / 5.5 | 5 / 5 vs 4 / 5 |
| 7,500 rpm | 6.5 / 6 vs 6.5 / 6 | 6 / 5 vs 6 / 5 |
| 12,000 rpm | 7 / 6 vs 7 / 6 | 6 / 5 vs 6 / 5 |
| Slide, lock and spin | 6.5 / 6.5 vs 7 / 6.5 | 6 / 6 vs 7 / 7 |
| Wet hit and radio | 6 / 6 vs 6.5 / 6 | 4 / 4 vs 5 / 5 |
| Formula V6 | 7 / 6 vs 9 / 8.5 | 6 / 5 vs 9 / 8 |
| Loaded rubber | 5.5 / 5.5 vs 8 / 7 | 6 / 6 vs 8 / 7 |

The mean advantage over PR 230 was zero twice. That is the plateau in the 004 review instructions. The new and old sounds are distinguishable in parts of the test, without a consistent overall preference. These are automated mono listening results. A perfect rating and a claim of overall superiority would both be unwarranted.

### Level and spectrum

The 14 stereo renders were non-silent, each below full scale. The largest sample was 0.833 of full scale in the trackside pass. The 7,500 rpm dry strike peaked at 0.401 and the wet one at 0.467. The following values are stereo RMS in dBFS averaged over each time window before comparison normalization. The procedural layers have some run-to-run variation.

| Scene and window | PR 230 | Candidate |
| --- | ---: | ---: |
| Dry strike, 2.45–2.55 s | −20.56 | −20.49 |
| Dry recovery, 2.55–2.77 s | −21.61 | −22.07 |
| Wet strike, 2.45–2.55 s | −20.29 | −20.07 |
| Wet recovery, 2.55–2.77 s | −21.22 | −21.49 |
| Front lock, 12–13.5 s of Tyre states | −23.60 | −22.62 |
| Rear spin, 13.5–15 s | −25.23 | −22.52 |
| 7,500 rpm lift, 4.21–4.65 s | −23.59 | −21.42 |
| 12,000 rpm lift, 4.21–4.65 s | −23.19 | −20.96 |

The hit now has an audible second part. The change in overall level through recovery is small. The engine retains more energy on lift. The shift still gets louder in the first 170 ms after engagement, by 4.64 dB in the 7,500 rpm case and 6.02 dB in the high-rev case, relative to 1.65–2.00 s. A short ignition cut does not resolve the sustained level step.

In the isolated drag sample the share of 400–4,500 Hz energy near 1,560 Hz (±65 Hz) fell from −4.79 to −8.80 dB. Around 900 Hz (±50 Hz) the share rose from −9.56 to −9.23 dB. The complete recorded references still differ markedly. The high to low energy ratio (1,700–6,000 Hz over 100–900 Hz, 40 ms Hann windows at 10 ms steps) was −8.90 dB for the high-rev game scene versus −17.88 dB for the field launch, and −10.01 versus −2.76 for the rubber pair. Differences in microphone, vehicle, load and environment make these unsuitable as precise equalizer targets.

### Stereo warning check

The [meter](../tools/sound-grip-meter.py) reads the 40 clips directly. It compares each loaded corner with the clear pass at the same speed (112 or 182 km/h), road condition (dry or wet) and ABS setting, during 1.15–1.80 s of a warning that reaches lock or release at 2.00 s. It measures stereo balance in the 250–5,000 Hz band. Spectral tilt is the 680–3,000 Hz level relative to 300–680 Hz on the loaded side. Both quantities subtract the matching clear value.

| Change from clean pass, median dB | Front left | Front right | Rear left | Rear right |
| --- | ---: | ---: | ---: | ---: |
| Balance toward loaded side | 9.78 | 9.73 | 7.10 | 7.30 |
| Spectral tilt | 5.83 | 5.76 | −2.47 | −1.49 |

Balance moved toward the correct wheel in 32/32 cases. The front signal was brighter than the same-side rear in 16/16 pairs. Round 8 gave the same counts. Audit B remains open. The test has no human responses. The player supplies 32 events and eight clean controls. Assess side, wheel, false alarms and reaction lead using the criteria in [the first review](SOUND-004.md).

### Build and regression checks

- All 544 tests in 21 audio suites passed on `7627c8a`. The production build compared with `f549583` using the same builder. The main JavaScript entry shrank from 6,191,659 to 6,189,595 bytes, and from 2,401,955 to 2,401,678 bytes gzip. This does not measure the entire cold-load transfer or the 17 s network target.
- Chrome decoded the four on-demand field banks from hashed assets and found all 20 surfaces, a 2.054875 s controls bank, the classification track and an active grid worklet. The on-demand banks total 692,004 bytes, unchanged. SHA-256 checks matched the four banks and all 20 source previews. Nineteen CC0 recordings are documented. The CC BY 4.0 file was a comparison only. The noncommercial reference stayed out of the game and sample pack.
- A browser played all 14 scenes and both choices of six revision pairs and five field pairs. It checked the reveal labels, event repeats and credit links, and counted 40 loaded grip stimuli. No consent box was selected for that check.
- Final music checks passed. At 44.1 and 48 kHz the checks covered 17 score states and 16 recorded transitions each. In the Chrome click-through, menu, time-trial results, race victory, menu return and re-enabling music after sleep played. Countdown, both restarts and the disabled option were silent. One earlier 44.1 kHz offline synth check measured a zero initial menu peak. An unchanged rerun passed, followed by two later passing builds. The cause of that intermittent offline failure is unverified. These checks drive the real scene functions using scripted results. They do not run an entire race.

### Main-thread timing

Chrome 159.0.8154.113 at 48 kHz. The queue reserved the PC for each run. Chrome ran muted with GPU disabled and the full quality graph, using a local server, no external downloads and a high-resolution clock. At each animation frame the script advanced the fixture by 1/60 s. The first 90 frames warm the graph. The next 360 include four 90-frame segments of power, heavy rain with radio, a TV pass and a gravel slide. The extension covers 808 more updates with a gear change, lift, impact, front lock, rear spin and block joints. All scene changes within each measurement window count.

These times cover `EngineAudio.update` on the main thread. They exclude worklet rendering, scheduled downloads and calls elsewhere in the frame. `total` in the JSON is the larger scripted step including calls outside update. The thresholds are 0.100 ms median and 0.300 ms p99. The tail mean is the mean of the slowest 1% rounded up to whole frames.

| Revision | Mixed median | Mixed p99 | Mixed tail mean | Frames above 0.3 ms | Extension median | Extension p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `57cc47f` | 0.120 | 0.500 | 1.456 | 14 | 0.125 | 0.365 |
| `327cb6a` | 0.115 | 0.595 | 1.390 | 11 | 0.115 | 0.395 |
| `9a8d45f` | 0.105 | 0.385 | 1.511 | 7 | 0.105 | 0.440 |
| `7627c8a` | 0.110 | 0.385 | 1.093 | 8 | 0.120 | 0.395 |
| `0ba113c` | 0.110 | 0.415 | 1.348 | 7 | 0.115 | 0.360 |

A separate paired run earlier in the work measured 0.120 / 0.715 ms for stock `f549583` and 0.125 / 0.590 for `327cb6a`. The recorded values vary between runs. The older and newer checks both include the four changes of scene. The periodic spikes no longer appeared at the same intervals after the bank scheduling change. Between those two runs, the largest cut fell from 4.180 to 2.550 ms. Four additional slow frames near the start of gravel (indices 377, 378, 381, 382, including warm-up) prompted one more scheduling change.

### Final check

`0ba113c` refills consumed edge voices in the background, keeps at most one unstarted stone rebound per rear wheel and skips settled open-track reflection gains. A missed preparation still takes the original synchronous path. The samples, listening scores and stereo measurements above are from `7627c8a`. This subsequent scheduling revision had no additional subjective review.

**The performance budget remains open.** The final 360-frame check had seven updates above 0.300 ms. The earlier gravel cluster at 377–382 did not recur. A later gravel update at 407 took 1.020 ms. The rain cut at 180 was the largest at 2.980 ms. Other misses were at 117, 119, 199, 270 and 360. The full scripted step measured 0.130 ms median and 0.795 ms p99. In the extension the update median and p99 improved, with 11 misses and a 1.450 ms maximum. The original p99 increased from 0.385 to 0.415 ms. There is no reliable overall improvement over `7627c8a` from this single comparison. The next performance work should isolate the rain entry and remaining gravel voice setup before repeating this test.

All **546 tests in 21 suites** passed on the final code. The production build and music checks passed again at both rates. The entry is 6,189,796 bytes raw and 2,401,759 bytes gzip, smaller by 1,863 and 196 bytes respectively than the same-input baseline. Browser checks on the hashed output again found all four field banks, the controls recording, 20 surfaces, the classification cue and the grid worklet.

### Reproducing and extending the review

- Use the shared queue for Chrome, builds and renders. For the isolated timing check use `q.py run --name "Apex audio timing" --cpu 3 --ram 3 --workers 6 --alone -- node tools/sound-timing.mjs <timing.json>`. Use the same browser, local machine and 48 kHz output. The script writes raw rows and summary statistics. Keep timeline cuts in the measurement.
- Use `node tools/sound-scenes.mjs` for music. Run the audio suites with one Vitest worker. Check a real time trial and race finish on the integrated revision before release.
- Run `node tools/sound-audition.mjs <output>` for 11 studio scenes, then give it `--onboard` for three additional scenes. The optional positional argument after `--onboard` points the same driver at the control public directory. Use `--grip` separately for the 40 stimuli. Run `python tools/sound-grip-meter.py <Grip.html> <report.json>` to reproduce the stereo checks with NumPy.
- Prepare blind pairs with `python tools/sound-pairs.py <candidate> <control> <previews> <new directory> --onboard`. Keep the key outside the audition folder. Carry the source credits with any samples. Use a new listener when there is new evidence.
- A meaningful next comparison needs synchronized interior and exterior V6 recordings with driver inputs, speed and engine RPM during a shift and coast. The release and candidate both have a large level step just after the shift. Get an impact with measured wheel deceleration, a controlled slide into partial recovery and a pass near a known reflecting wall. Keep road and exhaust audible during coast. Test a second vehicle independently of the radio. For the synthetic wet hit preserve a longer rough release. Keep the warning intelligible under the heaviest mix. Protect the measured left/right and front/rear distinction when revisiting the tyre pulses.

Local only. No merge, deployment, real-device listener certification or change to the first-play radio path in task 003.
