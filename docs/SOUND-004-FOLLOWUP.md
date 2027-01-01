# Apex audio 004 follow-up

30 December 2026 · Codex · Local branch `codex/sound-004`

[Generation instructions for the next pass](SOUND-GENERATION.md) pair each remaining audible problem with a specific sound prompt, an isolated mix change and a listening test. The R40 and R39 comparison also needs counterbalanced playback.

The reference game audio is [PR 230](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/230), deployed as `492d17b` and retained in `f549583`. This review covers changes after that release. It adds no multiplayer, car, physics, weather or cockpit code. The first-play radio warning remains with 003.

> **Latest result** · [Round 16](#round-16--the-return-to-idle) scored 6.3/10 for realism and 5.8/10 for sense of place. See [the paired tests](#wheelspin-brake-recovery-and-wet-contact) and [corrected grip checks](#corrected-grip-comparison). The earlier batch player dropped the radio in 32 trials. The older balance figures remain here only to explain the correction.

## What to listen for

- **Strike and recovery**. The fixed-throttle tests hold speed through the collision at 2.45 s. In the separate wet oval test the car slows to a stop. The sound now uses the original contact strength for the drivetrain, even when a warm recording reduces the synthesized layer to 11.5%. Torque through the gears, intake and exhaust recovers over 540 ms. A bystander's crash, a panel rub and a foam board should leave the player's driveline alone.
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
- Run `node tools/sound-audition.mjs <output>` for 11 studio scenes, then give it `--onboard` for six additional scenes. The optional positional argument after `--onboard` points the same driver at the control public directory. Use `--grip` separately for the 40 stimuli. Run `python tools/sound-grip-meter.py <Grip.html> <report.json>` to reproduce the stereo checks with NumPy. Add `--check-radio` with ffmpeg installed to reject missing calls.
- Prepare blind pairs with `python tools/sound-pairs.py <candidate> <control> <previews> <new directory> --onboard`. Keep the key outside the audition folder. Carry the source credits with any samples. Use a new listener when there is new evidence.
- A meaningful next comparison needs synchronized interior and exterior V6 recordings with driver inputs, speed and engine RPM during a shift and coast. The release and candidate both have a large level step just after the shift. Get an impact with measured wheel deceleration, a controlled slide into partial recovery and a pass near a known reflecting wall. Keep road and exhaust audible during coast. Test a second vehicle independently of the radio. For the synthetic wet hit preserve a longer rough release. Keep the warning intelligible under the heaviest mix. Protect the measured left/right and front/rear distinction when revisiting the tyre pulses.

Local only. No merge, deployment, real-device listener certification or change to the first-play radio path in task 003.

## 30 December 2026 · Continuous drives and the audition clock

Codex 004 · `c2c641bf` on `codex/sound-004` · local implementation and tests

The old offline player scheduled the full run before Chrome processed its first sample. On a gain with no prior automation, the first linear ramp could start at time zero. That made the whole approach to an upshift quieter. A controlled 12,000 rpm render measured **+7.1 dB** across the change. Holding the gain at unity until engagement reduced it to **+1.1 dB**, the same as omitting the shift effect. This explains a problem with the evidence. It does not establish a two-second fade in the live game.

The player now advances the offline context as it schedules gear changes and contacts. Both versions of the comparison used this clock and the same scripts. Runtime gain automation also starts explicitly at the event time and preserves a dip already in progress. Treat earlier listening comments about shift and impact levels with caution.

The three new 7,500 rpm drives are scripted. In the bend, front slip peaks near 1.8 s and rear slip builds from 3.36 s. In the coast, the pedal closes from 1.62 s and reopens from 3.9 s without a gear change. In threshold braking the left front locks and speeds up again with ABS off. All three keep engine, road and tyre feedback together. The preset tyre gallery is still useful for isolated states.

- Keep the lower case resonance turning through the cut. Let the air release decay faster, and reduce the electric and gear tones under braking. Retain the measured crank speed.
- Give scrub and sliding different entry and exit thresholds. The tyre recording and tread filter follow the same adhesion pulse, including on a stopped wheel. No added loop per wheel.
- Reduce the duplicated crunch on a synthetic wall hit and delay the second body response to 151 ms. A warm concrete strike retains its 94 ms response. Both continue to unload the shafts from the full impulse.
- An original eight-second OpenAI Sound study informed the listening pass. It resembled an outside pass more than a fixed cockpit microphone. It was kept separate from the field recordings, blind pairs and game assets. No new sample, input or licensing changes.

### Corrected render checks

The reference is a new local render of `f549583` with the PR 230 audio. Pre-shift RMS uses 1.65–2.00 s, re-engaged RMS uses 2.17–2.40 s. The last column compares 1.7–6 kHz with 100–900 Hz during 4.65–5.45 s. A more negative number indicates a darker coast.

| Revision | Range | Pre-shift dBFS | Re-engaged dBFS | Difference | Coast tilt |
|---|---:|---:|---:|---:|---:|
| PR 230 | 7,500 | −19.25 | −19.51 | −0.26 dB | −12.17 dB |
| c2c641bf | 7,500 | −18.57 | −18.24 | +0.33 dB | −16.32 dB |
| PR 230 | 12,000 | −17.70 | −17.35 | +0.35 dB | −11.70 dB |
| c2c641bf | 12,000 | −16.78 | −16.42 | +0.36 dB | −15.53 dB |

At 7,500 rpm, the first 210 ms after lift measured −16.86 dBFS against −18.30 immediately before lift. Check this brief rise by ear. Circumstances differ between the real and synthetic clips. For the V6 comparison, tilt measured −9.21 dB in the game and −17.88 dB in the exterior recording. For the tyre comparison, −9.41 and −2.76 dB. Neither pair has matched car, speed, microphone or surroundings.

All 552 checks in 21 suites passed. The entry bundle measured 6,189,873 bytes and 2,401,817 gzip, respectively 1,786 and 138 bytes below the control. Production banks decoded. The scene test passed 17 states and 16 transitions per rate at 44.1 and 48 kHz. The browser played menu, time trial results, race win, return and wake, and fell silent during countdown, restarts and mute. It also played 17 audition scenes, both sides of nine revision and five recording comparisons, and loaded all 40 grip trials. The highest peak was 0.833. The first grip comparison is withdrawn because only the clear pass in each group retained the radio call. See the corrected comparison below. No further speed runs. The last measured budget overrun stays open.

### Follow-up after the first continuous comparison

A fresh blind listener gave `c2c641bf` **5.44 realism and 5.22 place** across nine game pairs. PR 230 earned 5.33 and 4.89 in that comparison. The dry barrier and coast improved, six pairs tied and the skid lost. The two field pairs gave 5.00 and 4.50 to the game against 8.50 and 7.00 for the recordings. The reviewer heard mechanical chatter under sliding and a sudden end to the brake noise. They heard the 4.1 s clack as separate from the engine. The largest paired loudness difference was 0.000017 LU.

The next local revision, `ae8a66ac`, reduced pulse depth and the extra rasp under spin, kept a steadier road bed and eased the lower resonance in as the remaining charge decays. The previous vent trigger needed a large pedal change in one frame. Retained charge now distinguishes a 160 ms lift from a slow roll-off at 30, 60 and 120 frames per second. At 7,500 rpm the short lift window changed from a 1.44 dB rise to a 0.65 dB fall. Across the shift itself, the change measured +0.29 dB at 7,500 rpm and +0.44 dB at 12,000 rpm.

For the final comparison, the three continuous drives supply same-tick wheel speeds and derive crank speed from the driven axle and the selected gear. Both roots warm the same drive and rotor event banks. The audition page fixes its random seed before initialization to reduce variation between comparisons. The game keeps its own random source. The old and new review panels have different listeners and inputs. Compare the two sides within each panel.

### Corrected grip comparison

The old player scheduled five trials into one offline graph. Starting the next radio call immediately disconnected the previous source before Chrome rendered the sound. The clear pass was last each time. Brake heat could also carry between wheels. The new player starts one graph per trial. Use the new Grip page for listening.

The radio check measures normalized correlation against the first 560 ms of the supplied call, in the 900–3,600 Hz band and within 10 ms of its expected position. With a detection threshold of 0.20 the two earlier batches tested had **8 of 40** matches. The rebuilt batch has **40 of 40**, minimum 0.580. This checks presence. It cannot establish speech intelligibility.

| Median change from matched clear pass, dB | Front left | Front right | Rear left | Rear right |
|---|---:|---:|---:|---:|
| Balance toward loaded wheel | 4.52 | 4.23 | 2.25 | 2.31 |
| Spectral tilt | 3.60 | 3.92 | −0.92 | −0.60 |

All 32 balance changes point toward the affected wheel. Front tilt exceeds rear tilt in 16 of 16 comparisons. The corrected shifts are substantially smaller than the old figures. Human wheel identification with radio and traffic is unverified.

555 tests passed across 21 suites. The production entry measured 6,189,873 bytes and 2,401,816 gzip, 139 gzip bytes below the reference. Both playback rates and all menu and result checks above passed again. The final browser check exercised every scene and every A/B button, verified the nine repeat windows, checked the five field links and counted the 40 grip trials. No game session or new frame time measurement ran.

### Final blind listening pass on ae8a66ac

A second fresh reviewer heard 22 mono previews from randomized stereo pairs. No pair differed by more than 0.000006 LU. **Realism was 6.61/10 against 6.17 and sense of place was 6.33/10 against 5.89** on nine comparisons with PR 230. Averaging the two dimensions within each pair gave five wins, three ties and one loss. The last two rows use field recordings as the comparison and are excluded from those means.

| Scene | Revised realism | Revised place | Comparison realism | Comparison place |
|---|---:|---:|---:|---:|
| 12,000 rpm | 7 | 6 | 6.5 | 6 |
| Recorded concrete strike | 6.5 | 6 | 5.5 | 4.5 |
| Corner exit | 7 | 7.5 | 7 | 7.5 |
| Braking and recovery | 6 | 5.5 | 6 | 5.5 |
| In-gear coast | 7 | 6.5 | 6 | 5.5 |
| Synthetic strike in rain | 6 | 6 | 6 | 6.5 |
| 7,500 rpm | 7 | 6.5 | 6 | 5.5 |
| Slide, lock, spin | 7 | 7 | 6.5 | 6 |
| Recorded strike in rain | 6 | 6 | 6 | 6 |
| Exterior V6 reference | 6.5 | 6 | 9 | 8 |
| Road-car tyre reference | 6.5 | 6 | 8 | 6.5 |

The reviewer heard a lower, more gradual release at 1.8–2.6 s in the coast, and a clearer connection between contact noise and tyre squeal at 3.5–5.5 s in the skid. The secondary response in the recorded dry hit was preferred. The released synthetic hit in rain still had a more distinct rattling tail. The motor underneath barely changed to this listener.

Both continuous reviews identified a strong exit howl around 4–5 s that obscures the driver's motor, and a sudden loss of brake texture near 3.3 s followed by a thin ring. Both braking comparisons tied the released build. The full-load sweep still sounded too regular against the V6 recording. More scores on the same scripts cannot resolve those gaps. The next useful evidence is synchronized crank, tyre and pedal traces with a matched onboard recording, and a driver identifying the threshold on headphones with the corrected radio mask. No 10/10 or human sign-off. No push, merge or deployment.

For reproduction, run both sets of auditions with the same version of the tools. Set `APEX_SOUND_ROOT` to an absolute path to the control's `worker/public` only in the control process. Keep the variable unset when rendering the candidate. The two event banks and shaft inputs should be the same for each pair. The game does not read this test setting.

## Wheelspin, brake recovery and wet contact

30 December 2026 · Codex 004 · Local follow-up to `de902c7c`. The two blind reviews below used a new listener each. Each scored 12 randomly ordered A/B pairs. They heard mono previews of stereo files. Each cell gives realism / sense of place out of 10, revision first. The repeated scenes are checks against two controls, not additional independent listeners. Field references are outside the means.

### Round 13 · aed22711

The powered rear tyre left the warning zone earlier, the patch retained a brief rolling scrub after brake release and the wall displaced water on the struck side. The first change put the engine above the tyres under sustained power. The reviewer still heard the scrape change abruptly into a whistle, the exit growl disconnect from the engine and the synthetic hit swallow its tail. Maximum loudness mismatch below 0.000007 LU.

| Scene | PR 230 · revised vs comparison | ae8a66ac · revised vs comparison | Field · revised vs comparison |
|---|---:|---:|---:|
| Corner exit | 6.5/6 vs 6.5/6 | 6.5/6 vs 6.5/6 | — |
| Brake recovery | 6/6 vs 6/6 | 6/6 vs 6/6 | — |
| Wet synthetic | 5.5/5.5 vs 6/5.5 | 5.5/5.5 vs 5.5/5.5 | — |
| Wet recorded | 6/5.5 vs 5.5/5 | 6/5.5 vs 6/5.5 | — |
| Slide, lock, spin | 6/6 vs 6.5/6 | 6/6 vs 6/6 | — |
| Exterior V6 | — | — | 5.5/5 vs 8/7 |
| Road car tyre | — | — | 7/6 vs 5/4.5 |

Averaged across the five paired scenes, **6.00 / 5.80** against PR 230 at 6.10 / 5.70, one win, two ties and two losses. All five tied the previous local revision.

### Round 14 · 4dad22f0

Crossing the same slip band on the way back to grip had triggered the warning again. Retain a brief gain limit after full slip and give a new warning priority. Wet impacts now reduce the synthesized leading crack separately from the recorded strike. Listen for a delayed rattle and the wash. Maximum mismatch below 0.000006 LU.

| Scene | PR 230 · revised vs comparison | ae8a66ac · revised vs comparison | Field · revised vs comparison |
|---|---:|---:|---:|
| Corner exit | 7/6.5 vs 6/5.5 | 7/6.5 vs 7/6.5 | — |
| Brake recovery | 7/6.5 vs 5.5/5 | 7/6.5 vs 5.5/5 | — |
| Wet synthetic | 6.5/6 vs 5.5/5.5 | 6.5/6 vs 5.5/5.5 | — |
| Wet recorded | 6/5.5 vs 5.5/5.5 | 6/5.5 vs 6/5.5 | — |
| Slide, lock, spin | 6.5/6 vs 5/5 | 6.5/6 vs 6.5/6 | — |
| Exterior V6 | — | — | 5.5/5 vs 7/6 |
| Road car tyre | — | — | 6.5/5.5 vs 5/4 |

**6.60 / 6.10** against PR 230 at 5.50 / 5.30, five wins on the mean of both dimensions. Against the previous local revision at 6.10 / 5.70 the same listener preferred brake recovery and the synthetic wet strike, with three ties. They could follow the engine under the loaded tyre and distinguish the first impact from the clatter but still heard a thin whistle during braking and a steady motor after an impact.

The measured change in the brake test occurs at **wheel recovery**, before the driver lets go of the pedal. The left front starts turning again at 2.82 s. The driver holds 36% brake from 3.27 to 3.80 s and releases it by 4.66 s. The stress tests hold throttle, crank speed and road speed fixed before and after the collision. This helps compare the initial hit, and it also explains the unchanging drone. These tests alone cannot demonstrate the sound of a car coming to rest.

### Level checks

Run `node tools/sound-audition.mjs <folder> --balance` under the shared queue. Sample stereo RMS in 50 ms blocks at 48 kHz. Average power across each window before converting back to dB. The listener mix includes the limiter and radio. Engine and tyre readings are before the final mix. Branches overlap, so do not sum readings. The same player with the old source files supplied the baseline.

| Scene and window | ae8a66ac | 4dad22f0 |
|---|---:|---:|
| Engine minus tyres, exit 4.15–4.50 s | −2.5 dB | +2.9 dB |
| Engine minus tyres, lift 4.50–4.90 s | −4.2 dB | −2.8 dB |
| Mix change, 3.00–3.15 to 3.25–3.35 s, braking | −7.1 dB | −3.6 dB |
| Synthetic impact bus, 2.45–2.55 s | −14.6 dBFS | −20.4 dBFS |
| Recorded impact bus, 2.45–2.55 s | −15.4 dBFS | −15.4 dBFS |
| Recorded impact bus, 2.75–3.00 s | −29.8 dBFS | −27.4 dBFS |

The smaller brake drop came mainly from taming the repeated warning before release. The engine still sat below the rear tyres as the driver backed out of the throttle. At this stage 560 checks passed. The four banks remained optional. The production entry exceeded its reference by 49 gzip bytes, so this revision did not qualify for release. The 40 masked trials again had audible radio evidence in 40/40, 32/32 side shifts and 16/16 brighter fronts. These are signal checks.

### Round 15 · lift and a simulated wet stop

The monitor identified an exposed tone after the wheel started rolling. Its pitch followed twice the gear mesh frequency. In `f803e412` its strength follows applied load, preserving the original frequencies and shift cue. The 1,540–1,820 Hz band in the braking scene from 4.30 to 5.70 s fell from −40.09 to −48.80 dBFS in the stereo mix. The whole window changed by only −0.37 dB. These band levels include sound from all sources.

A spinning rear tyre now retains its changing scrub through a lift. `5cf18a38` restores a genuine warning on the same wheel when a driver goes from wheelspin to braking. It keeps updating the surface loop through recovery, cancels pending spray on seek and scales the delayed contact layers with camera distance. A 140 m TV position should receive one tenth of the gain at 14 m for all three layers, with either a warm or a cold recording bank.

| Scene and window | ae8a66ac | 5cf18a38 |
|---|---:|---:|
| Engine minus tyres, exit 4.15–4.50 s | −2.5 dB | +6.1 dB |
| Engine minus tyres, lift 4.50–4.90 s | −4.2 dB | +0.3 dB |
| Mix change at brake recovery | −7.1 dB | −3.6 dB |
| Synthetic impact bus, 2.45–2.55 s | −14.6 dBFS | −20.4 dBFS |
| Recorded impact bus, 2.45–2.55 s | −15.4 dBFS | −15.4 dBFS |
| Recorded impact bus, 2.75–3.00 s | −29.8 dBFS | −25.5 dBFS |

A positive difference here means more RMS energy on the engine branch. A small positive difference cannot rule out masking at particular frequencies. The brake figure refers to the left front regaining grip. The recorded strike gained a lower body response and longer wash while the initial transient stayed at the same level.

Run `node tools/sound-audition.mjs <folder> --wet-strike` through the queue. This new test in `277fe6eb` and `5cf18a38` drives the local practice WASM at 400 Hz into an oblique concrete wall on a wet flat oval. Each 60 Hz update carries the actual crank, wheel, load, contact and rotor data. The driver lifts at contact and begins braking 150 ms later. The weather mix uses heavy rain and full road wetness. Impact strength comes from the car. The script checks that the concrete recording starts. The fixture and fixed-throttle tests answer different questions.

| Time | Speed | Engine | Event |
|---|---:|---:|---|
| 2.43 s | 106.6 km/h | 5,757 rpm | In second gear |
| 2.45 s | 94.7 km/h | 5,706 rpm | Right front strikes concrete at 17.74 m/s normal speed |
| 2.60 s | 40.8 km/h | 4,183 rpm | Driver starts braking |
| 3.00 s | 30.9 km/h | 1,076 rpm | First gear, brake held at 34% |
| 3.75 s | 6.0 km/h | 900 rpm | Engine reaches idle |
| 5.98 s | 0.0 km/h | 900 rpm | Stopped with rain still falling |

The 360 input frames matched byte for byte on PR 230 and all three follow-up versions used for this comparison. SHA-256 `819b3be6c1aaadf75e6aff26fc4708c844ae07a53fd6129a219092f52a5bb698`. Render wet strikes in the same directories as the corresponding onboard clips for `tools/sound-pairs.py --onboard` to check the traces and include this pair. For reproduction, the four rendered roots were `f549583a`, `ae8a66ac`, `4dad22f0` and `5cf18a38`. Tests use a staged collision. There is no matched field recording of this manoeuvre.

Two original OpenAI Sound effects served as listening studies. The second helped distinguish the initial punch, closely spaced clatter, displaced water and quiet idle. Neither study is in the code, the blind comparisons or the distributed audio. The [source ledger](SOUND-SOURCES.md) still applies. No additional car or weather inputs were introduced.

The fresh listener heard all 24 extracts twice at 24 kHz in mono and two-channel playback. The third pair of columns compares texture with two real recordings. Maximum level mismatch below 0.000009 LU. This panel replaces the isolated skid with the wet oval stop.

| Scene | PR 230 · revised vs comparison | 4dad22f0 · revised vs comparison | Field · revised vs comparison |
|---|---:|---:|---:|
| Corner exit | 6.5/6.5 vs 5.5/6 | 6.5/6.5 vs 6.5/6.5 | — |
| Brake recovery | 6/5.5 vs 4.5/5 | 6/5.5 vs 5.5/6 | — |
| Wet synthetic | 5.5/5.5 vs 4.5/5 | 5.5/5.5 vs 5.5/5.5 | — |
| Wet recorded | 5/5.5 vs 5/5.5 | 5/5.5 vs 5/5.5 | — |
| Wet oval stop | 6/5 vs 4/4.5 | 6/5 vs 6/5 | — |
| Exterior V6 | — | — | 6/6.5 vs 7/5 |
| Road car tyre | — | — | 6/5.5 vs 4.5/4 |

**5.80 / 5.60** against PR 230 at 4.70 / 5.20, four wins, a tie on the constant-throttle recorded hit, and no losses. Compared with `4dad22f0` at 5.70 / 5.70 all five tied on the average of both scores. Brake release gained half a point for realism and lost half a point for place. The reviewer heard a more continuous scrub and a less conspicuous gear whine. They preferred the uneven crunch and final knock on the wet oval to the repeated bangs on PR 230. Both local versions lost engine presence quickly and had a thin putter at rest.

In the first full run, three assertions on the dry gain parameter failed after camera distance moved to a separate argument. `fc485974` restored the existing call and scaled dry level, reusing the tone and noise envelopes for the fallback collision sounds. The six affected checks then passed unchanged. `6c0a2918` keeps the low firing order audible at rolling speed, respects a stall and delays water reaching the visor after a strike. Two further checks cover idle, stalls, distance, the struck side and replay reset.

### Round 16 · the return to idle

In `6c0a2918` the recorded power loop follows the firing rate below 1,650 rpm in the cockpit. Its level eases back as the car stops. A stall or a dead car still silences it. The lower case vibration settles after the torque dip. A wet wall strike redirects a brief swell of droplets toward the struck side of the visor. Camera gain applies to this swell and the earlier water noise.

The wet oval stop used the same input hash as round 15. Motor RMS rose by 1.90 dB while rolling from 2.80 to 3.40 s and by 1.96 dB at idle from 4.00 to 5.95 s. The impact bus level remained unchanged across those revisions. The first 100 ms of the strike in the listener mix measured −23.01 dBFS left, −19.16 right. Two independent renders had a correlation of 0.9990, with a 0.003 dB difference in overall RMS. For the fixed cloudburst hit, impact onset measured −21.4 dBFS compared with −14.6 on `ae8a66ac`. The fixed recorded hit retained its −15.4 dBFS onset. The exit margin stayed at +6.1 dB and +0.3 dB on lift. The brake recovery drop remained 3.6 dB. The 1,540–1,820 Hz band during release measured −48.76 dBFS.

The last randomized pairs differed by less than 0.000010 LU. The five scenarios compared to two builds are the same as in round 15. The two real recordings remain separate texture comparisons.

| Scene | PR 230 · revised vs comparison | 5cf18a38 · revised vs comparison | Field · revised vs comparison |
|---|---:|---:|---:|
| Corner exit | 7/6.5 vs 6/6 | 7/6.5 vs 7/6.5 | — |
| Brake recovery | 6.5/6 vs 5/5 | 6.5/6 vs 6.5/6 | — |
| Wet synthetic | 6/5.5 vs 4.5/5 | 6/5.5 vs 6/5.5 | — |
| Wet recorded | 6/5.5 vs 5.5/5.5 | 6/5.5 vs 6/5.5 | — |
| Wet oval stop | 6/5.5 vs 4/4.5 | 6/5.5 vs 6/5.5 | — |
| Exterior V6 | — | — | 5.5/5.5 vs 7.5/6.5 |
| Road car tyre | — | — | 6.5/5.5 vs 4/4 |

**6.30 / 5.80** against PR 230 at 5.00 / 5.20. The new reviewer preferred the revision on the combined score in all five scenes, with only a slight preference for the recorded contact in rain. They heard more motor under the slide, less abrupt brake recovery and a more varied wet impact. Both passes used 24 kHz excerpts, one mono and one two-channel. The reviewer could not verify stereo separation at their endpoint.

**All five scenes tied round 15.** The two most recent panels found no net gain over their respective preceding local versions. Following the 004 review rule, stop repeating the same comparisons. No perfect score or human acceptance. The persistent issues are the impression that the vehicle recedes during a slide, a thin isolated idle after the stop and a very smooth high-load sweep compared with the exterior V6. The steady-pedal contact test still sounds static. The next useful evidence is a matching onboard pass with synchronized engine and wheel speeds, a known microphone position, and a blind headphone trial where a driver identifies the affected wheel while the radio is active. Trackside and road-car recordings are only approximate references.

### Verification on 6c0a2918

- 568/568 checks passed across 21 audio suites, including all three previously failing contact checks. The production entry bundle was 6,188,586 bytes, 2,401,874 gzip. The PR 230 reference was 6,191,659 bytes, 2,401,955 gzip. This checks entry bytes only. The four field banks stayed optional and unchanged during these rounds.
- The production build loaded the contact banks, score and controls. Both 44.1 and 48 kHz covered 17 score states and 16 recorded transitions. Menu, countdown, time trial result, race win, silent restarts, menu return, mute and wake passed in the browser harness. A full played race and cold network startup remain unverified.
- The listening room passed playback checks for all 18 stereo scenes. Six pairs compare with `ae8a66ac` and ten with PR 230. Five field comparisons have their individual source links. Both buttons, reveal states, repeat windows, the synchronized telemetry panel and all clip identities were checked. The player files retain 48 kHz stereo.
- All 40 masked trials contained the call, minimum correlation 0.580. All 32 balance shifts favored the affected wheel. All 16 matched front signals had more high-frequency energy than the rear. These signal checks cannot score human direction finding.
- Timing remains open. No new speed runs. Last measured at `0ba113c`, 0.110 ms median and 0.415 ms p99 in the shorter test, above 0.1/0.3. Results here are local. No push, merge, deployment or live verification.

## 2026-12-30 · Driver's seat, idle and loaded shifts

Work on `codex/sound-004` from `75edbd55`. The new practice test uses the branch's AR-01 module. At rest the crank runs at 900 rpm in first. The pedal opens after 4 s, reaches full travel at 5.22 s and closes at 10.6 s. The same 12-second run goes through five gears. The 12,000 rpm scene remains a separate scripted stress test. The practice car keeps its existing 7,500 rpm limit.

### Listening method

Use `node tools/sound-audition.mjs <output> --cockpit [public-root]` for each revision. Use the same tool checkout, input module and driver. This exercises the real audio graph in a muted browser with 48 kHz stereo output and frame-by-frame context advancement. Use `python tools/sound-pairs.py <new> <other> <source-tree> <empty-new-path> --cockpit` separately for the release audio and previous revision. The pair builder checks the trace byte for byte. Each pair targets −21 LUFS with one common attenuation to keep peaks below 0.89. Renders used local copies of the PR 230 audio and branch code. This does not establish current service behavior.

Every reviewer was a new model listener with no earlier scores, file identities or targets. Each heard five pairs against PR 230, the same five against the preceding local revision and six against recordings, shuffled together under anonymous labels. The reviewers used inline listening copies. User files preserve the stereo masters. Each table cell gives candidate realism/place, then comparator realism/place. The ten simulated pairs repeat five candidate excerpts. Scores reflect judgments from one listener per round, with different scoring ranges. The direct within-round comparison is the strongest evidence of a change. Scores do not represent independent participants in a human listening test.

### What changed

- R17 · `0485fdcb`. The airbox responds to the two banks and the crank now excites it at closed-pedal cockpit idle. Cutting reflections aggressively made the car sound too isolated. The critic heard a papery flutter and a repeated, abrupt return to power.
- R18 · `86cf44e9`. The new idle cut uses the 76 Hz region of the Formula V6 recording and follows the sixth order, about 90 Hz at rest. The engine retains its 45 Hz firing order. A second cut from two contact microphones supplies engine strain. The processing suppresses the donor car's pitched lines. Early reflections returned and the handoff between idle and running load widened. The critic scored the scripted high-rev run 8/8, still hearing repeated gear changes and a hollow lift.
- R19 · `20c0d370`. Cylinder charge returns over individual firings after a cut. The higher gears recover faster. Residual pressure reaches the exhaust as the throttle shuts. The reviewer scored the new and previous versions identically in all five direct comparisons. Release comparisons favored the new version on four scenes. The loaded shifts still lost.
- R20 · `7bca01fb`. The case keeps a share of the load through a detected upshift according to gear. Engagement consumes the immediately preceding cut state. A seek clears that state. The rolling bed strengthens with speed and the idle relies less on a slowed launch sample.
- Replay and fallback check · `c89cd714`. A 900 rpm idle at ¼ speed had hit a 600 rpm lower bound, making the running samples start early. The worklet still receives 900 rpm while the field layers now advance at an equivalent 225 rpm. Fast-forward could also leave a shift cut active. Crossing the detection boundary releases the cut and clears the previous RPM reading. Carryover requires a single adjacent upward change. These are the changes included in the R20 render.

### Source boundaries

The [source ledger](SOUND-SOURCES.md) records authors, licences, excerpt times, bank edits and SHA-256 hashes. The Clio rally car and Regera at Goodwood are real onboard comparisons with unknown microphone positions. The Mini uses a chassis and a block microphone. The Formula racer was recorded from outside. Only CC0 material supplies the game. The Mini comparison overlaps the new case texture. The Formula idle comparison uses another time range in the same source recording. Neither supplies independent validation. The other two vehicles are independent proxies. None supplies a synchronized cockpit feed of the target V6.

Two original OpenAI Sound studies, an 11-second idle and pull and an 8-second loaded shift and coast, informed the balance of valve chatter, induction and motion across the cut. They were listening references only. The Williams FW29 [sound effects preview](https://www.asoundeffect.com/sound-library/formula1-sound-effects/) provided another listening reference for the texture under load. The [recording notes](https://pole.se/product/f1-williams-fw29-2007/) describe a different V8 and mixed perspectives. The game, comparison clips and repository contain no audio from that preview or the two new studies.

The [Clio source](https://commons.wikimedia.org/wiki/File:Vasja_Miklav%C4%8Di%C4%8D_(Renault_Clio_2.0)_OnBoard_1._Rally_Nova_Gorica_2012_Banj%C5%A1ice.webm) has a very strong narrow low end and substantial saturation. We left the field comparison as recorded except for the excerpt, PCM conversion and loudness match. The [Goodwood clip](https://commons.wikimedia.org/wiki/File:Regera_Goodwood_2018.ogg) starts after the spoken remark. Neither driver calls nor commentary appear in the cuts. The [Mini microphones](https://freesound.org/people/TheLittleCrow/sounds/669622/) isolate structure-borne vibration. In the game cut, local level normalization and suppression of narrow spectral peaks leave the worklet in control of pitch. The idle sample comes from a short stretch of [Formula V6](https://freesound.org/people/Ears68/sounds/185152/) before the launch. The source masters and their licence records stay outside the game checkout.

### Blind results

| Round | Candidate | Release audio | Previous mix | Candidate vs previous, wins / ties / losses | Largest level gap in LU |
|---|---:|---:|---:|---:|---:|
| 17 | 5.20 / 3.60 | 5.30 / 4.60 | 5.50 / 4.30 | 0 / 2 / 3 | 0.000024 |
| 18 | 6.00 / 5.40 | 6.00 / 5.30 | 5.80 / 5.20 | 1 / 4 / 0 | 0.000027 |
| 19 | 6.60 / 5.56 | 6.10 / 5.10 | 6.60 / 5.56 | 0 / 5 / 0 | 0.000025 |
| 20 | 6.94 / 5.98 | 6.80 / 5.64 | 6.94 / 5.98 | 0 / 5 / 0 | 0.000027 |

Means use the five driving excerpts. The candidate received the same mean across the five previous-mix comparisons as across the release comparisons in each round. Level gaps are upper bounds after 16-bit conversion. Wins use the average of the two dimensions within each pair.

#### Against the release audio

| Scene | R17 | R18 | R19 | R20 |
|---|---:|---:|---:|---:|
| Idle | 4/2.5 vs 4/2.5 | 5.5/4.5 vs 4.5/3.5 | 6.3/5.1 vs 4.4/3.3 | 6.6/5.3 vs 5.9/4.4 |
| Launch | 5.5/3.5 vs 5.5/5 | 6/5 vs 6.5/5.5 | 7.1/5.3 vs 6.7/5.6 | 7/5.9 vs 7.2/6.2 |
| Loaded shifts | 5/3 vs 5.5/4.5 | 5/4.5 vs 5.5/5 | 5.8/4.8 vs 6/5.1 | 6.5/5.4 vs 6.9/5.9 |
| Lift | 5/4 vs 5/5 | 5.5/5 vs 6/5.5 | 6.2/5.7 vs 5.9/5.2 | 7.1/6.5 vs 6.8/5.6 |
| 12,000 rpm | 6.5/5 vs 6.5/6 | 8/8 vs 7.5/7 | 7.6/6.9 vs 7.5/6.3 | 7.5/6.8 vs 7.2/6.1 |

#### Against the previous local revision

| Scene | R17 | R18 | R19 | R20 |
|---|---:|---:|---:|---:|
| Idle | 4/2.5 vs 4/2.5 | 5.5/4.5 vs 4.5/3.5 | 6.3/5.1 vs 6.3/5.1 | 6.6/5.3 vs 6.6/5.3 |
| Launch | 5.5/3.5 vs 6/5 | 6/5 vs 6/5 | 7.1/5.3 vs 7.1/5.3 | 7/5.9 vs 7/5.9 |
| Loaded shifts | 5/3 vs 5.5/4.5 | 5/4.5 vs 5/4.5 | 5.8/4.8 vs 5.8/4.8 | 6.5/5.4 vs 6.5/5.4 |
| Lift | 5/4 vs 5.5/4.5 | 5.5/5 vs 5.5/5 | 6.2/5.7 vs 6.2/5.7 | 7.1/6.5 vs 7.1/6.5 |
| 12,000 rpm | 6.5/5 vs 6.5/5 | 8/8 vs 8/8 | 7.6/6.9 vs 7.6/6.9 | 7.5/6.8 vs 7.5/6.8 |

#### Against the recordings

| Scene | R17 | R18 | R19 | R20 |
|---|---:|---:|---:|---:|
| Idle · Clio | 4/2.5 vs 7/5.5 | 5/4 vs 7/6 | 6.3/5.1 vs 5.2/4.5 | 6.6/5.3 vs 6.2/5 |
| Idle · Formula V6 | 4/2.5 vs 7/5 | 5/4 vs 7.5/6.5 | 6.3/5.1 vs 6/5.7 | 6.6/5.3 vs 5.9/4.9 |
| Contact · Mini | 5.5/3.5 vs 8/5 | 5.5/5 vs 8.5/7.5 | 6.8/5.4 vs 7.7/7.2 | 7/5.9 vs 7.1/3.6 |
| Onboard · Regera | 5/3 vs 7/5 | 5/4.5 vs 8/7 | 5.8/4.8 vs 5.8/5.8 | 6.5/5.4 vs 6.9/5.8 |
| Lift · Clio | 5/4 vs 6.5/5 | 5.5/5 vs 7/6.5 | 6.2/5.7 vs 4.4/4 | 7.1/6.5 vs 5.4/4.7 |
| Climb · Clio | 5/3 vs 6.5/5 | 5/4.5 vs 7/6 | 5.8/4.9 vs 4/3.6 | 6.5/5.4 vs 5.2/4.5 |

### Verification and remaining work

- The dry trace matched across all six builds, with 720 snapshots, four upshifts, 6,952 peak rpm and 197 km/h peak speed. The independent wet-stop traces matched as well. The 12k script is separate from these measurements. No game physics, telemetry inputs, menu transitions or global volume settings changed.
- Stereo RMS in the unnormalized dry run moved from −42.12 to −33.61 dBFS at idle (0.70–3.75 s), from −19.06 to −17.90 under load (7.50–10.50 s) and from −21.65 to −19.72 on lift (10.80–11.98 s), relative to R16. The idle-to-load gap fell from 23.06 to 15.71 dB. Levels at 4.37–4.55 s relative to 4.19–4.31 s changed from −3.22 to −0.68 dB. For the last 60 ms before engagement relative to 180–90 ms before it, shifts one through four showed −4.90, −3.83, −2.07 and −3.97 dB. The changes are measurable. The reviewer still heard repeated edges around 0.8, 1.9 and 3.1 s in the loaded-shift excerpt.
- All 575 checks passed in 21 audio suites. In 40 trials the radio remained present, with minimum correlation 0.583. All 32 measured side shifts favored the loaded wheel and all 16 matched fronts were brighter than the rears. Human wheel identification remains open.
- Production entry 6,188,072 bytes, gzip 2,401,903, against 6,191,659 and 2,401,955 on the reference build. This removes a 54-byte gzip overage in the intermediate R19 build. The optional contact bank grew 39,648 bytes to 163,005. Chrome decoded the hashed assets. Menu, countdown, time-trial result, race win, restart, option off and wake behaved as expected. The test covered 17 score states and 16 recorded transitions at both 44.1 and 48 kHz. The results are from a local test harness. Timing was closed to further measurements. The last evidence remains 0.110 / 0.415 ms median / p99 at `0ba113c`, above the 0.1 / 0.3 target.
- Browser QA passed all 19 local scenes, five R16 comparisons, five release comparisons and six recording comparisons. Both sides played. Reveal, looping and the trace display worked on the applicable pages. The grip page started with consent unchecked and 40 trials. Playback copies retain source credits.
- The last reviewer preferred the new idle, scripted high-rpm case and lift to the release. Launch and the loaded changes still lost. At idle, a believable low pulse needs quieter and less periodic mechanical details. Under load, engine sound still buries air and road noise. Gear engagements retain similar edges. The upper sweep still has a sustained vowel quality. Two successive independent reviewers gave identical scores to both versions in every direct previous-revision pair. Stop under the 004 plateau rule. **10/10 is unverified.** Scores for the real recordings also reflect microphone placement, vehicle differences and recording quality.
- Next useful evidence is a clean cockpit recording of the target hybrid with synchronized crank, throttle, wheel and gear telemetry. Use it to compare the shift envelope, quiet body vibration, road level and wind independently at the same speed. Repeat with a human driver on headphones before release. Local implementation only. No merge, push, deployment or live sign-off for this pass.

## 2026-12-30 · Shifts and cockpit ambience

The listener heard the same bark after each gear change and lost the sense of being in the car. The user asked to continue beyond the previous plateau. Codex 004 owns the audio work on `codex/sound-004`. The radio initialization task stays separate.

### What changed

- R21 · `290f6b6e`. On a measured shift, the crank tells us the pitch. During the first cut its readings went from 6,673 to 5,522 rpm. The old estimate substituted about 5,338 to 5,320. The selected gear still controls the tooth mesh. Replays without usable shaft data retain the estimate. A played paddle or engagement suppresses its duplicate. The worklet varies its catch, residual fuel and recharge by load and gear. An optional synchronized left/right pair brings speed-dependent air over the visor through a cut. It reacts to draft, lateral wind, rain, replay speed and radio ducking. Leaving the car or dropping audio quality frees the pair.
- R22 · `9340f398`. For consecutive loaded gears, use the crank drop during the outgoing cut to adjust the time to regain pressure. Keep the differential and road audible under the motor. The steady case sound and the lighter idle were easier to separate. On lift the wash became too loud.
- R23 · `a4b95c34`. The model of paths around the head and tub now starts at 0.47 and 0.63 ms and vents sooner. The longer path is an estimate. A motor under engine braking retains inlet suction after the pedal closes. Suspension travel excites the case toward the loaded side, without changing its pitch. Reduce the final drive and air on lift. This uses existing driver inputs. The vehicle simulation and recorded traces are unchanged.

### Listening references

The [ledger](SOUND-SOURCES.md) lists source pages, contributors, licences, edits and hashes. The 4.36 s left/right loops came from Félix Blume’s CC0 open-window highway recording. The 280–5,700 Hz band excludes most of the donor motor. Each channel shares the same interval, seam, starting fraction and playback rate. The ground bank gained 124,320 bytes and remains optional. These are road-car air sounds. Window geometry and microphone position differ from a helmet. The V6 and Mini CC0 sources were already in the optional contact bank.

The newer [rally onboard by efksound](https://freesound.org/people/efksound/sounds/193679/) has several loaded changes in one clean passage. The [luminadii gravel recording](https://freesound.org/people/luminadii/sounds/336796/) separates the dry rattles near the occupants from the lower engine note. Both recordings contain speech elsewhere. Only the speech-free excerpt of the first is in the audition, attributed under CC BY 3.0. No rally samples ship with the game. Clio, Regera, Mini and exterior Formula V6 comparisons retain their individual limitations, including different powertrains, contact microphones and overlap between the Mini comparison and the case source.

OpenAI Sound generated isolated studies of a 7 s wind bed and 9 s light cockpit rattle, then an 8 s shift and lift. The first two informed how much the air could move and how intermittent the fine knocks should be. In the combined take the wind overwhelmed the motor, so it was excluded from level calibration. These were private listening studies. No generated sound, voices or music entered the game or comparison clips.

### Checks during development

The first audio run began before the rebuilt cut table had been written. Five tests hit missing entries. With the matching table and bank, all 132 passed. A same-gear-pair recovery test compares the level 50 ms after seating to the steady level at the same rpm. That normalization isolates the timing from the change in pitch. A separate test checks the direction of the load transfer without moving the pitch. The 12,000 rpm clip is scripted. The practice car has a 7,500 rpm limit and changes gear near 6,950 rpm.

The R21 and R22 production entries were 6,187,743 and 6,187,750 bytes, or 2,401,812 and 2,401,815 gzip. The PR 230 control was 6,191,659 and 2,401,955. This is a build size check. It does not establish timing or playback performance.

### Later revisions and repeat checks

- R24 · `f8b08d14`. The onboard reference keeps the low mechanical sound moving through a short shift while the sharper component falls. Carry a share of the firing order with the turning crank, rebalance the low body resonance and clear history on a seek. This cut depth improved without winning the blind comparison.
- R25 · `b4d34a32`. The Mini’s left contact microphone supplies quieter mount vibration off centre. The idle surge was attenuated, the open-air breeze at low speed raised and the low-frequency boost on lift reduced. The optional contact bank was 181,485 bytes. A stale 12-second test double no longer covered the bank. Use the actual final cut plus the encoder guard in the fixture. The production duration check stays intact.
- R26 · `ebe80017`. Slow the fall of the rougher engine orders when the driver lifts, keep the lower order moving across a cut and expose the crankcase during recovery. A test checks release and return without a second vent. The production entry was 6,187,813 raw and 2,401,808 gzip. R25 used 2,401,806 gzip.
- R27 · `f8949b29`. The R25 listener located a recurring double cough around 0.7 and 2.4 seconds. At 900 rpm the old 1.013 s source turned over every 0.8554 seconds. Its second repeat fell 1.711 seconds later. Rebuild the sustained idle and mount textures offline from short sections of the credited recordings. For each join, find the best normalized waveform match in a local search and blend over the aligned interval. This preserves short firing sequences. The two loops now last 5.087 and 4.397 s at unit playback rate. The sharper exhaust component falls earlier than the lower mechanical response in a cut. The game still controls pitch and engagement timing.

For the 0.5–3.9 s practice idle, use the mono sum of the two ears after a third-order Butterworth bandpass and compare the waveform with a delayed copy. In the 42–250 Hz band, correlation at 1.711 s fell from 0.695 to 0.065 between R25 and R27. At the mount’s old 1.247 s period in the 1,400–3,500 Hz band it went from 0.736 to 0.006. These measurements check the previous repetitions. The new edits can still repeat during a long stationary wait.

### Cut measurement

Run `python tools/sound-cut-meter.py <193679 preview> <previous cockpit folder> <new cockpit folder>`. Each entry is the minimum of 20 ms RMS windows from 140 ms before to 80 ms after engagement, relative to the mean of the seven dB readings 300–160 ms before it. The lower and upper bands use 20 ms Hann-windowed mid-channel spectra. Their minima need not coincide. The full-band result uses both ears. Negative values mean a dip. The launch report separately compares whole 60 ms periods immediately before engagement with a 90 ms reference.

| Cut | R20 full, dB | R27 full, dB | R20 55–510 Hz, dB | R27 55–510 Hz, dB |
|---|---:|---:|---:|---:|
| 1 → 2 | −8.69 | −4.20 | −13.21 | −6.74 |
| 2 → 3 | −6.00 | −4.95 | −7.83 | −7.11 |
| 3 → 4 | −3.48 | −3.54 | −4.84 | −5.80 |
| 4 → 5 | −4.30 | −2.04 | −7.17 | −6.16 |

The rally passage has five apparent changes by ear. Its full-band dips range from 1.80 to 4.35 dB, and 55–510 Hz dips range from 2.19 to 6.25 dB. Second gear still loses more than this example and the upper range is often less interrupted. Different ratios, recording chains and levels of insulation limit the comparison. Preserve the observed gear intervals and pitch. Do not randomize a physical shift to avoid perceived repetition.

### Continuous drive and browser checks

R28 · `49c12de2` sends gearbox case vibration through the gear channel. This keeps its position near the driver during a throttle lift. Reduce the sustained upper rasp when the rate of climb slows, and let the lighter mount vibration come through the idle. A moving lift holds the same source, then lets it settle as road speed falls. The suspension test compares stillness with and without travel, separating the contribution of the spinning shafts from damper motion.

The input files for the dry and wet runs match byte for byte between the PR 230 control, R20 and all eight iterations. In R28 the four whole-signal dips are 3.72, 4.61, 3.43 and 1.97 dB. The 55–510 Hz dips are 6.62, 7.10, 5.77 and 6.10 dB. The idle waveform correlation at the old double period is 0.046. In the unnormalized practice render the stationary, loaded and lift levels are −39.87, −18.46 and −19.24 dBFS. A good first cut does not guarantee good overrun or an accurate in-car spectrum.

- 583/583 tests across 21 suites. Browser audition includes 19 scenes, six previous and six release comparisons, seven real-reference pairs, 40 grip samples and an independent switchable player with a gear overlay. Playback, switching, seeking, looping and mobile width checks passed.
- The radio meter found all 40 warning clips, minimum correlation 0.592. All 32 loaded corners moved the stereo image to the intended side. All 16 matched front pairs had the brighter spectral tilt. Those measurements do not certify that a driver identifies the correct wheel.
- At 44.1 and 48 kHz the harness exercised 17 score states and 16 recorded transitions per rate. Music played in the menu, at time-trial completion, after a race win, on return to the menu and after re-enabling the option. Countdown, restarts and music-off were silent on the score channel.
- The hashed entry was 6,187,813 bytes raw and 2,401,807 gzip in both R27 and R28, 3,846 raw and 148 compressed bytes below the control. Four separately requested banks total 975,588 bytes, up 243,936 from R20. The largest is 282,621 bytes. Chrome decoded all four. Timing was not rerun. The last reported 0.110 ms median and 0.415 ms p99 exceed the 0.100 / 0.300 ms budget. The current revision has no new timing evidence.

### Why the engine receded on lift

- R29 · `34b0dcc6`. A played lift event and three additional synthetic attacks had overlapped. Strip out the additional attacks, reduce the coasting texture and delay the body resonance. The reviewer still heard the abrupt transition. The entry measured 6,187,752 bytes raw and 2,401,788 gzip. All 584 tests passed.
- R30 · experimental render. Separate the motion of the valves from the flow noise. Carry the mechanical intake pulses through a closed pedal, with less high-speed air at the visor. Tests at 29.4, 44.1 and 48 kHz cover the change in intake output at 5,700, 10,000 and 11,800 rpm. The release comparisons improved on all five scenes but every direct comparison against R29 tied. The entry measured 6,187,803 bytes raw and 2,401,928 gzip. The browser passed. One of 587 tests caught the inlet only 6.02 dB below the pipe while freely rolling at 5,000 rpm. The limit was 10 dB. The experimental mix was rejected.

The driver lifts at 10.60 s. Compare 10.40–10.60 s with 11.10–11.90 s in the same practice launch. In R29 the mid signal of the induction channel fell from −23.15 to −48.95 dB and the stereo road stayed within 1 dB of its previous level. The trial airbox brought the settled inlet to −30.88 dB, yet the total motor level fell slightly. Attenuating the asphalt recording made only a small difference to that wash, so the original asphalt levels remain.

At identical arrival times the R30 exhaust and intake channels had a correlation of −0.505 in the settled window. Adding the two mono sums with the outlet 134 samples later at 48 kHz recovered 2.04 dB. The production change uses an estimated path difference of about 96 cm between the nearer airbox and the more distant exhaust. A real helmet microphone would be needed to calibrate this. The effect varies with rpm. The value is specific to this window and those two paths.

The CSV named `Path study.csv` compares the mono signals at the same time and with that digital offset, before the master compressor. The stem30 capture predates the final high-rpm trim and wind change. The path31 capture uses the corrected free-rolling model before the final level and shift changes. The CSV named `Cockpit balance.csv` uses the full stereo renders from the named revisions, combining 50 ms power readings from the audition harness. The engine meter includes the gearbox. Its levels must not be added a second time.

### R31 · `68b528ae` · driver location and gear engagement

R31 scales the closed-pedal contribution by piston speed and engine braking. The original free-rolling limit stays in the test. The optional exhaust delay runs at 2.8 ms in the cockpit and helmet and returns to zero outside. The nearby intake follows its original path. A more prominent firing order and less lower block resonance separate engine braking from airflow. The real visor air remains tied to vehicle speed even as the engine unloads.

The last two fully loaded changes had both reached the cap on retained pressure. Apply the correction to the missing fraction. At the four observed ratios with full pedal, the model now gives 0.00, 0.47, 0.84 and 1.00, previously 0.00, 0.47, 1.00 and 1.00. These are normalized model values. A test measures the recovery of the sharper upper sound 50 ms after each change relative to the same steady rpm. A separate test checks the outlet response on entering and leaving both seated views.

| Shift | Engagement s | R20 dB | R31 dB | R31 55–510 Hz dB | R31 600–2,500 Hz dB |
|---|---:|---:|---:|---:|---:|
| 1 → 2 | 7.183 | −8.69 | −4.08 | −5.42 | −2.68 |
| 2 → 3 | 7.967 | −6.00 | −4.64 | −5.74 | −2.33 |
| 3 → 4 | 8.917 | −3.48 | −3.86 | −6.02 | −4.93 |
| 4 → 5 | 10.267 | −4.30 | −3.43 | −4.39 | −3.69 |

R31 reduces the level drop in three of the four changes. Third to fourth dips 0.38 dB more. Second to third still falls slightly outside the depth range of the five rally events. During 11.10–11.90 s the engine including the gears changed from 1.73 dB below the road in R29 to 0.85 dB above it in R31. The master measured −19.70 dBFS for both. In the 7.50–10.50 s window the balance rose from +3.53 to +6.07 dB. More motor definition can mask the road on the straight.

Every dry launch used identical practice inputs from PR 230 through all eleven rounds. So did the separate wet impact runs. The practice trace contains four full-pedal shifts on one straight under the same conditions. This limits how much variation can be assessed. Retain the actual timing and gear sequence for every comparison.

### Verification on the local branch

- R31 passed 589 of 589 tests across 21 suites. The matched browser build decoded the four on-demand banks. Total size 975,588 bytes. The largest bank measured 282,621 bytes. The initial app entry was 6,187,895 bytes raw and 2,401,743 gzip, respectively 3,764 and 212 bytes below PR 230. Other assets, cold page load time and frame cost need separate verification. The last measured timing remained above budget. No new speed tests were requested.
- Chrome verified all 19 audition scenes, six pairs with R20, six with PR 230 and seven recording comparisons. The two synchronized players switch mixes during playback, retain position, offer the real rally reference separately, and fit at mobile width. `Drive.html` also jumps to the launch, first change or last change and lift. Start with low volume. `Shifts.html` expands the four changes. The game recordings use the local sound graph with headphones as the intended listening perspective.
- On the grip trials, all 40 warnings were present with a minimum correlation of 0.597. The side moved correctly on 32 of 32 loads. The front was brighter on all 16 axle comparisons. Human identification and perception of onset remain open.
- At 44.1 and 48 kHz Chrome exercised 17 score scenes and 16 recorded transitions per rate. Menu, time-trial finish, race victory, menu return and re-enabling music played the score. Countdown, restarts and music-off were silent on the music bus. No live race or time trial was completed in this review.
- No change to the simulation, input contracts or 003 radio initialization. No merge, deployment or claim of production readiness.

### R32 · `6d6338fd` · what the total level missed

R31 won five comparisons against PR 230 but tied all six against the R30 trial. The listener heard a nasal buzz above the road from 6.5 to 10.8 s and a hollow rush after 10.9 s. The full signal changed only 0.39 dB just after lift, yet the 2–6 kHz band fell 9.22 dB in that window. The low and high components were trading places too abruptly.

As the shafts drive the engine, the revised mix opens the upper range of the case and exhaust texture. It reduces the bass boost under engine braking and lets more vibration from the road and suspension reach the driver. The original pressure and pitch trajectories remain in use. At a lower shaft speed that upper band closes again. Test coverage includes both ends of this transition.

| Upper detail, 2–6 kHz | 10.40–10.60 s | 10.70–10.86 s | 11.10–11.90 s |
|---|---:|---:|---:|
| PR 230 | −29.98 | −38.12 | −38.61 |
| R20 | −30.16 | −40.61 | −42.08 |
| R31 | −29.93 | −39.15 | −40.82 |
| R32 | −29.83 | −36.36 | −38.98 |

Values are stereo dBFS. Average the channel powers in consecutive 20 ms Hann windows with energy normalization. The R32 fall to the first post-lift window was 6.53 dB, down 2.69 dB from R31. The settled power unit including gears sits 0.65 dB above the road, with the master at −19.58 dBFS. R32’s four dips were 3.97, 3.82, 3.76 and 3.41 dB. The dips now fall within the span of the five apparent rally shifts, but they cluster more tightly. In the 55–510 Hz band the second change still dips 6.82 dB, deeper than any of those five. A similar level change does not imply the same tone, engagement or sense of place.

The R32 production entry measured 6,187,911 bytes raw and 2,401,744 gzip, respectively 3,748 and 211 below PR 230. The optional banks are unchanged from R31. All 590 checks passed across 21 suites.

The final browser pass verified 19 scenes, both six-pair game comparisons, seven field pairs and both synchronized players. At both sample rates menu and results scoring and silence on restart and music-off passed again. Radio 40/40 with minimum correlation 0.595, direction 32/32, brighter front in 16/16 measured comparisons. The dry and wet input traces are byte-identical across R20–R32 and PR 230. The performance gap and live finish checks remain open.

### Independent blind comparisons

Each round used a fresh blind AI listener. The judge heard randomized A/B pairs through the audio interface, with no keys or history. The game comparisons use matched inputs and the PR 230 and preceding local versions. Field comparisons use different vehicles, microphones and paths. The same judge rates all pairs in a round, so repeated clips are not independent observations. A win counts both scores equally. Judge scales differ. Within-round comparisons are more useful than ranking revisions by raw average.

The first five scenes were idle, launch, loaded shifts, lift and a scripted 12,000 rpm run. The full 12 s drive is reported separately to preserve those five-scene means. Values are realism / place out of ten. The revised mix is always shown first.

#### Five scenes against the release audio

| R | Revised | Other | Win | Tie | Loss |
|---:|---:|---:|---:|---:|---:|
| 21 | 5.50 / 5.10 | 5.20 / 4.50 | 3 | 0 | 2 |
| 22 | 5.60 / 4.50 | 5.50 / 4.60 | 3 | 0 | 2 |
| 23 | 7.10 / 6.30 | 6.10 / 5.10 | 5 | 0 | 0 |
| 24 | 6.54 / 5.76 | 7.10 / 6.78 | 1 | 0 | 4 |
| 25 | 7.40 / 6.76 | 7.06 / 6.10 | 5 | 0 | 0 |
| 26 | 6.90 / 6.12 | 6.12 / 5.24 | 5 | 0 | 0 |
| 27 | 7.50 / 6.50 | 6.10 / 5.10 | 5 | 0 | 0 |
| 28 | 6.98 / 6.46 | 6.42 / 5.76 | 4 | 0 | 1 |
| 29 | 7.00 / 6.78 | 5.80 / 4.98 | 5 | 0 | 0 |
| 30 | 6.68 / 6.18 | 5.50 / 4.70 | 5 | 0 | 0 |
| 31 | 6.48 / 5.58 | 4.92 / 4.02 | 5 | 0 | 0 |
| 32 | 7.18 / 6.50 | 6.32 / 5.58 | 5 | 0 | 0 |

#### Five scenes against the preceding local mix

| R | Revised | Other | Win | Tie | Loss |
|---:|---:|---:|---:|---:|---:|
| 21 | 5.50 / 5.10 | 5.60 / 5.20 | 0 | 4 | 1 |
| 22 | 5.60 / 4.50 | 6.00 / 5.00 | 0 | 3 | 2 |
| 23 | 7.10 / 6.30 | 7.00 / 6.20 | 1 | 4 | 0 |
| 24 | 6.54 / 5.76 | 6.56 / 5.78 | 0 | 4 | 1 |
| 25 | 7.40 / 6.76 | 7.50 / 6.74 | 0 | 4 | 1 |
| 26 | 6.90 / 6.12 | 6.90 / 6.12 | 0 | 5 | 0 |
| 27 | 7.50 / 6.50 | 7.40 / 6.40 | 1 | 4 | 0 |
| 28 | 6.98 / 6.46 | 6.98 / 6.46 | 0 | 5 | 0 |
| 29 | 7.00 / 6.78 | 7.00 / 6.78 | 0 | 5 | 0 |
| 30 | 6.68 / 6.18 | 6.68 / 6.18 | 0 | 5 | 0 |
| 31 | 6.48 / 5.58 | 6.48 / 5.58 | 0 | 5 | 0 |
| 32 | 7.18 / 6.50 | 6.94 / 6.30 | 1 | 4 | 0 |

#### Real recordings

R21 and R22 use six comparisons. R23 adds the efksound rally excerpt. A high preference in these trials does not establish that the game reproduces a real racing cockpit. In particular, several listeners disliked the limited bandwidth of genuine onboard recordings.

| R | Revised | Other | Win | Tie | Loss |
|---:|---:|---:|---:|---:|---:|
| 21 | 5.08 / 4.50 | 6.42 / 5.25 | 0 | 1 | 5 |
| 22 | 5.42 / 4.42 | 7.75 / 6.25 | 0 | 1 | 5 |
| 23 | 6.93 / 6.00 | 4.86 / 3.21 | 7 | 0 | 0 |
| 24 | 6.54 / 5.40 | 6.87 / 5.80 | 2 | 1 | 4 |
| 25 | 7.23 / 6.31 | 6.79 / 5.37 | 5 | 0 | 2 |
| 26 | 6.70 / 5.83 | 5.86 / 4.89 | 6 | 0 | 1 |
| 27 | 7.29 / 6.21 | 5.07 / 4.00 | 7 | 0 | 0 |
| 28 | 7.03 / 6.36 | 6.20 / 5.43 | 5 | 0 | 2 |
| 29 | 6.94 / 6.60 | 5.34 / 4.11 | 7 | 0 | 0 |
| 30 | 6.50 / 5.93 | 5.99 / 4.54 | 6 | 1 | 0 |
| 31 | 6.36 / 5.44 | 5.60 / 4.26 | 5 | 0 | 2 |
| 32 | 6.63 / 5.83 | 6.16 / 5.01 | 6 | 0 | 1 |

#### Scene scores against PR 230, preceding mix and real references

##### Release

| Scene | R21 | R22 | R23 | R24 |
|---|---:|---:|---:|---:|
| Idle | 5.5/4.5 vs 4.5/3.5 | 6/4.5 vs 4.5/3.5 | 6.5/4.5 vs 6/4 | 7.4/5 vs 6.8/4.5 |
| Launch | 5.5/5 vs 6/5 | 6.5/5.5 vs 6/5 | 7.5/6.5 vs 6.5/5.5 | 6.7/5.5 vs 7.6/7.3 |
| Loaded shifts | 4.5/4 vs 5/4.5 | 5/4.5 vs 4/3.5 | 7/6.5 vs 5.5/5 | 6/5.3 vs 6.9/7.2 |
| Lift | 5.5/5.5 vs 4.5/4 | 5/4 vs 6/5 | 7/7 vs 6/5.5 | 6.4/6.4 vs 6.7/7.2 |
| 12,000 rpm | 6.5/6.5 vs 6/5.5 | 5.5/4 vs 7/6 | 7.5/7 vs 6.5/5.5 | 6.2/6.6 vs 7.5/7.7 |

| Scene | R25 | R26 | R27 | R28 |
|---|---:|---:|---:|---:|
| Idle | 7.1/5.8 vs 7.2/5.3 | 6.8/6.3 vs 5.1/4.4 | 6.5/5 vs 4.5/3.5 | 6.7/5.8 vs 5.5/4.3 |
| Launch | 8.1/7.2 vs 7.5/6.8 | 7.6/6.7 vs 7.4/6.1 | 8/7 vs 7/6 | 7.6/6.4 vs 6.7/5.8 |
| Loaded shifts | 7.1/6.2 vs 6.6/5.8 | 6.6/5.4 vs 5.6/5 | 7.5/6.5 vs 6/5 | 7.3/6.6 vs 6.2/5.7 |
| Lift | 7.3/7 vs 6.8/6.5 | 6.3/5.9 vs 5.7/5.1 | 7.5/7 vs 6.5/5.5 | 6.3/6.6 vs 5.8/5.5 |
| 12,000 rpm | 7.4/7.6 vs 7.2/6.1 | 7.2/6.3 vs 6.8/5.6 | 8/7 vs 6.5/5.5 | 7/6.9 vs 7.9/7.5 |

| Scene | R29 | R30 | R31 | R32 |
|---|---:|---:|---:|---:|
| Idle | 6.7/6 vs 5/3.8 | 6.4/5.9 vs 4.6/3.6 | 6/5.2 vs 5.1/3.7 | 6.7/5.6 vs 5.9/4.7 |
| Launch | 7.5/6.9 vs 6.3/5.5 | 7.1/6.6 vs 5.9/5 | 6.8/5.8 vs 5.1/4.3 | 7.6/6.5 vs 6.9/5.5 |
| Loaded shifts | 7/6.8 vs 5.1/4.3 | 6.5/5.8 vs 5.3/4.5 | 6.4/5.4 vs 4.6/3.9 | 6.4/5.6 vs 5.6/5.1 |
| Lift | 6.8/6.9 vs 5.4/4.6 | 6.6/6.2 vs 5.5/4.8 | 6.6/5.8 vs 4.8/4 | 6.7/6.7 vs 5.3/5.3 |
| 12,000 rpm | 7/7.3 vs 7.2/6.7 | 6.8/6.4 vs 6.2/5.6 | 6.6/5.7 vs 5/4.2 | 8.5/8.1 vs 7.9/7.3 |

##### Previous local

| Scene | R21 | R22 | R23 | R24 |
|---|---:|---:|---:|---:|
| Idle | 5.5/4.5 vs 5.5/4.5 | 6/4.5 vs 6/4.5 | 6.5/4.5 vs 6.5/4.5 | 7.4/5 vs 7.4/5 |
| Launch | 5.5/5 vs 5.5/5 | 6.5/5.5 vs 6.5/5.5 | 7.5/6.5 vs 7/6 | 6.7/5.5 vs 6.8/5.6 |
| Loaded shifts | 4.5/4 vs 5/4.5 | 5/4.5 vs 5/4.5 | 7/6.5 vs 7/6.5 | 6/5.3 vs 6/5.3 |
| Lift | 5.5/5.5 vs 5.5/5.5 | 5/4 vs 6/5 | 7/7 vs 7/7 | 6.4/6.4 vs 6.4/6.4 |
| 12,000 rpm | 6.5/6.5 vs 6.5/6.5 | 5.5/4 vs 6.5/5.5 | 7.5/7 vs 7.5/7 | 6.2/6.6 vs 6.2/6.6 |

| Scene | R25 | R26 | R27 | R28 |
|---|---:|---:|---:|---:|
| Idle | 7.1/5.8 vs 7.6/5.7 | 6.8/6.3 vs 6.8/6.3 | 6.5/5 vs 6/4.5 | 6.7/5.8 vs 6.7/5.8 |
| Launch | 8.1/7.2 vs 8.1/7.2 | 7.6/6.7 vs 7.6/6.7 | 8/7 vs 8/7 | 7.6/6.4 vs 7.6/6.4 |
| Loaded shifts | 7.1/6.2 vs 7.1/6.2 | 6.6/5.4 vs 6.6/5.4 | 7.5/6.5 vs 7.5/6.5 | 7.3/6.6 vs 7.3/6.6 |
| Lift | 7.3/7 vs 7.3/7 | 6.3/5.9 vs 6.3/5.9 | 7.5/7 vs 7.5/7 | 6.3/6.6 vs 6.3/6.6 |
| 12,000 rpm | 7.4/7.6 vs 7.4/7.6 | 7.2/6.3 vs 7.2/6.3 | 8/7 vs 8/7 | 7/6.9 vs 7/6.9 |

| Scene | R29 | R30 | R31 | R32 |
|---|---:|---:|---:|---:|
| Idle | 6.7/6 vs 6.7/6 | 6.4/5.9 vs 6.4/5.9 | 6/5.2 vs 6/5.2 | 6.7/5.6 vs 6.7/5.6 |
| Launch | 7.5/6.9 vs 7.5/6.9 | 7.1/6.6 vs 7.1/6.6 | 6.8/5.8 vs 6.8/5.8 | 7.6/6.5 vs 7.6/6.5 |
| Loaded shifts | 7/6.8 vs 7/6.8 | 6.5/5.8 vs 6.5/5.8 | 6.4/5.4 vs 6.4/5.4 | 6.4/5.6 vs 6.4/5.6 |
| Lift | 6.8/6.9 vs 6.8/6.9 | 6.6/6.2 vs 6.6/6.2 | 6.6/5.8 vs 6.6/5.8 | 6.7/6.7 vs 6.7/6.7 |
| 12,000 rpm | 7/7.3 vs 7/7.3 | 6.8/6.4 vs 6.8/6.4 | 6.6/5.7 vs 6.6/5.7 | 8.5/8.1 vs 7.3/7.1 |

##### Real references

| Scene | R21 | R22 | R23 | R24 |
|---|---:|---:|---:|---:|
| Idle · Clio | 5.5/4.5 vs 7/6.5 | 6/4.5 vs 7.5/7 | 6.5/4.5 vs 4/3 | 7.4/5 vs 6.3/5.5 |
| Idle · Formula V6 | 5.5/4.5 vs 6/5.5 | 6/4.5 vs 8/7 | 6.5/4.5 vs 5/4 | 7.4/5 vs 6.6/5.8 |
| Contact · Mini | 5/4.5 vs 6.5/3 | 5.5/4.5 vs 7.5/2.5 | 7.5/6.5 vs 6.5/3 | 6.6/5.5 vs 7.2/5 |
| Onboard · Regera | 4.5/4 vs 6.5/5 | 5/4.5 vs 7.5/6 | 7/6.5 vs 7.5/5 | 6/5.3 vs 7.9/6.7 |
| Lift · Clio | 5.5/5.5 vs 6.5/6 | 5/4 vs 8/7.5 | 7/7 vs 3.5/2.5 | 6.4/6.4 vs 7.6/7 |
| Shift · Clio | 4.5/4 vs 6/5.5 | 5/4.5 vs 8/7.5 | 7/6.5 vs 3/2 | 6/5.3 vs 7.1/6.8 |
| Loaded changes · rally | — | — | 7/6.5 vs 4.5/3 | 6/5.3 vs 5.4/3.8 |

| Scene | R25 | R26 | R27 | R28 |
|---|---:|---:|---:|---:|
| Idle · Clio | 7.1/5.8 vs 6.2/5.3 | 6.8/6.3 vs 5.6/4.8 | 6.5/5 vs 5.5/4.5 | 6.7/5.8 vs 5.9/5.4 |
| Idle · Formula V6 | 7.1/5.8 vs 6.6/5.9 | 6.8/6.3 vs 6.6/6.1 | 6.5/5 vs 5.5/4 | 6.7/5.8 vs 6.5/6.1 |
| Contact · Mini | 7.8/7 vs 7.2/4.4 | 7.2/6.1 vs 5.7/3.5 | 8/7 vs 5.5/3.5 | 7.6/6.6 vs 8.2/6.1 |
| Onboard · Regera | 7.1/6.2 vs 7.4/6.2 | 6.6/5.4 vs 7.3/6.8 | 7.5/6.5 vs 6/5 | 7.2/6.5 vs 6.4/5.6 |
| Lift · Clio | 7.3/7 vs 6.4/5.2 | 6.3/5.9 vs 4.5/4 | 7.5/7 vs 4.5/4 | 6.3/6.6 vs 5.6/5.3 |
| Shift · Clio | 7.1/6.2 vs 5.9/4.8 | 6.6/5.4 vs 4.6/4.1 | 7.5/6.5 vs 4/3.5 | 7.3/6.6 vs 5.7/5.3 |
| Loaded changes · rally | 7.1/6.2 vs 7.8/5.8 | 6.6/5.4 vs 6.7/4.9 | 7.5/6.5 vs 4.5/3.5 | 7.4/6.6 vs 5.1/4.2 |

| Scene | R29 | R30 | R31 | R32 |
|---|---:|---:|---:|---:|
| Idle · Clio | 6.7/6 vs 6/4.9 | 6.4/5.9 vs 6.5/5.7 | 6/5.2 vs 6.7/6 | 6.7/5.6 vs 5.8/5.8 |
| Idle · Formula V6 | 6.7/6 vs 5.8/4.7 | 6.4/5.9 vs 6.2/5.5 | 6/5.2 vs 6.6/6.2 | 6.7/5.6 vs 5.6/5.8 |
| Contact · Mini | 7.4/6.9 vs 6.2/3.6 | 6.6/6.1 vs 7.3/3.2 | 6.7/5.7 vs 6.9/2.9 | 7.4/6.4 vs 8.1/3.6 |
| Onboard · Regera | 7/6.8 vs 5.9/4.8 | 6.5/5.8 vs 7/5.3 | 6.4/5.4 vs 6.9/4.4 | 6.4/5.6 vs 6.8/6.6 |
| Lift · Clio | 6.8/6.9 vs 4.3/3.5 | 6.6/6.2 vs 4.8/4 | 6.6/5.8 vs 4.1/3.8 | 6.7/6.7 vs 5.1/4.4 |
| Shift · Clio | 7/6.8 vs 4.1/3.4 | 6.5/5.8 vs 5.2/4.7 | 6.4/5.4 vs 3.6/3.3 | 6.1/5.3 vs 5.1/4.5 |
| Loaded changes · rally | 7/6.8 vs 5.1/3.9 | 6.5/5.8 vs 4.9/3.4 | 6.4/5.4 vs 4.4/3.2 | 6.4/5.6 vs 6.6/4.4 |

#### Twelve seconds from idle through lift

| Round | Revised vs PR 230 | Revised vs previous |
|---|---|---|
| 28 | 7.3/6.9 vs 6.1/5.5 | 7.4/6.6 vs 5.1/4.2 |
| 29 | 7.3/7 vs 5.7/4.8 | 7.3/7 vs 7.3/7 |
| 30 | 6.9/6.3 vs 5.5/4.8 | 6.9/6.3 vs 6.9/6.3 |
| 31 | 6.7/5.8 vs 4.8/4.1 | 6.7/5.8 vs 6.7/5.8 |
| 32 | 7.4/6.8 vs 6.3/5.5 | 7.4/6.8 vs 7.4/6.8 |

Five rounds also included a full run. R28's listener described a rise in the first three seconds of the previous mix even though the logged car was stationary and idling throughout that interval. Treat that high margin cautiously. R29 and R30 tied on every direct comparison with their immediate predecessors. Both listeners heard more continuous mechanical sound through the shifts than on the release. They also heard a bass-heavy rush beginning at about 10.7 s and several similar upper sweeps. This prompted the separate intake and road measurements.

### R32 blind verdict and open questions

Twelve fresh AI listeners reviewed 212 randomized pairs across R21–R32. The largest difference in integrated level within any prepared pair was below 0.001 LU. The five core scenes and the continuous drive reuse material. The evidence comes from twelve listeners.

The R32 judge preferred it on all five scenes against PR 230, 7.18/6.50 against 6.32/5.58. The full drive scored 7.4/6.8 against 6.3/5.5. Against R31 the 12,000 rpm passage improved from 7.3/7.1 to 8.5/8.1. The judge heard the extra chatter and air at about 3.5–4.6 s. The remaining four scenes and full drive tied R31. The loaded shift excerpt scored 6.4/5.6, with the Regera comparison preferred at 6.8/6.6.

The most exposed retriggered bark was on the release. The repeated rise and recovery still felt similar on the new full drive between 7 and 10.9 s. The reviewer found the remaining road rush believable but wanted a longer audible fall of the engine into it. The stronger intake and separated pressure paths can be measured. Their benefit on this specific drive was too small for multiple listeners to identify reliably. These judgments leave both 10/10 targets open.

The next useful comparison needs a modern V6 hybrid recorded from the driver's position, with synchronized rpm, throttle, gear and speed, including partial lifts at different loads. None of the available onboard examples supply those conditions together. The four shifts in this run all start near 6,950 rpm at full pedal, on the same surface. Artificially changing the pitch or timing for this passage would compromise what it tells a driver. A driver listening test in the game and an instrumented comparison on varied laps remain outstanding.

## 2026-12-30 · Matching the engine to hybrid onboards

Codex 004 on `codex/sound-004`. R32 was the starting mix (`6c2ab2bc`). The selected mix is R40 (`a6c362db`), with repeatable analysis and playback in `815b1a72`. Local implementation only. No changes to car, physics, weather inputs, controls, camera visuals, the 003 radio preparation path or live service.

### Reference laps

I matched three entries in [Govinda Madhava's v1 onboard collection](https://www.kaggle.com/datasets/govindamadhava/formula1-f1-pure-engine-audio-dataset-2012-2024) to the fastest qualifying laps for the relevant drivers in the [OpenF1 laps and car data](https://openf1.org/docs/#car-data). The labels and timing are consistent with the published results below. The sources came separately. The clocks and microphones are unverified. The uploader marks the dataset CC BY-NC 4.0. It credits third-party material in aggregate, with no verified chain of redistribution rights. See the hashes and comparison windows in [SOUND-SOURCES.md](SOUND-SOURCES.md). Only listening, measurement and private evaluation. No source audio in the game, repository or listening pack. No wave extraction, training or synthesis from the files. A private eight-second OpenAI Sound study gave a useful comparison for the growl as torque returned. Its acceleration started too low and its cut timing differed from reality, so only the measured laps informed timing.

| 2024 qualifying | Session / driver / lap | Time (s) | High-load samples | First 60% / final 40% fit (s) | Whole-lap offset (s) | 10 s replay starts at lap second |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [Norris · Spain](https://www.formula1.com/en/results/2024/races/1238/spain/qualifying) | 9535 / 4 / 11 | 71.383 | 188 | 5.68 / 5.57 | 5.65 | 30.15 |
| [Leclerc · Monaco](https://www.formula1.com/en/results/2024/races/1236/monaco/qualifying) | 9519 / 16 / 25 | 70.270 | 124 | 5.54 / 5.49 | 5.53 | 32.47 |
| [Verstappen · Austria](https://www.formula1.com/en/results/2024/races/1239/austria/qualifying) | 9541 / 1 / 17 | 64.314 | 168 | 5.51 / 5.49 | 5.50 | 47.20 |

Add the offset to elapsed lap time to get WAV time. The alignment sums peaks near 3 and 6 times crank speed, plus half weights at 1.5 and 9, against a local spectral background. The analysis uses 80 ms windows on a 10 ms grid and high-pedal samples above 6,600 rpm. The early and late fits differ by 20–110 ms. This checks consistency within one recording. It gives no confidence interval. OpenF1 samples are typically about 0.24 s apart here. No measured ignition duration, exact engagement time, torque or continuously sampled brake pressure can be inferred.

The replay interpolates pedals, speed and RPM at 60 Hz. A bracketed upshift gets a nominal 60 ms crank drop with measured speed on either side and an estimated gear ratio. The brake signal interpolates a binary flag. The 13,500 rpm ceiling is a diagnostic setting only. Static tyre state, dry tarmac, straight travel, and no lateral slip isolate the engine. The replays cannot establish circuit acoustics, crowd distance or the sound of real suspension travel. The practice car still runs on its own 7,500 rpm scale. The 12,000 rpm clip is scripted.

### Reproduction

Use an external working directory. Keep all third-party files private. With locally supplied 44.1 kHz stereo PCM16 and the OpenF1 `laps` and `car_data` JSON responses for a single session and driver, run the following from the checkout. Use the shared PC queue for renders. The existing cockpit audition supplies the dry template. Use the example filenames and the start time from the table, changing the circuit as needed. The replay needs no audio file.

```text
python tools/sound-lap-sync.py PATH/spain.wav PATH/spain.laps.json PATH/spain.car_data.json
node tools/sound-audition.mjs PATH/cab --cockpit
python tools/sound-lap-replay.py PATH/spain.laps.json PATH/spain.car_data.json PATH/cab/launch-trace.json 30.15 PATH/spain.trace.json
node tools/sound-audition.mjs PATH/renders --laps PATH
```

The sync tool needs NumPy and SciPy. The replay generator uses NumPy. The renderer only reads files named like `spain.trace.json`. The tool reproduced all three offsets. Rebuilding the 600-frame inputs from lap-relative time changed the interpolated RPM by at most 0.000000000211 rpm through rounding. Against the original evaluation renders the stereo PCM correlations were 0.99971 Spain, 0.99999999 or better Monaco and Austria. These are reproducibility measures for the game clips. They do not compare the game to the real audio.

### What changed

- R33 `3c30db6a` added a crank-synchronous second order from the reciprocating assembly. The pitch keeps winding down when the intake quietens.
- R34 `1223729a` kept the cam and valve sound moving during the cut. The measured live ignition cut no longer triggers a second recorded cut on engagement. The mechanical dog contact, paddle and backup path remain. A guard for the missing worklet was added after the R34 listening trial. Subsequent trials include it.
- R35 `cc6462f7` tied charge and the strength of the first re-lit strokes to the fraction of shaft energy lost. Pressure returns faster on a close ratio. This trial exceeded the compressed entry target by seven bytes.
- R36 `26d56df7` kept the driven crank audible as plenum pressure decays. Unifying duplicated initialization and listener pose storage recovered entry space. The trial audio preceded that cleanup. The separate free-rolling limit and cockpit shelf still needed correction.
- R37 `213a203a` separated the rushing air, the lower mechanical bed and the returning pressure pulse. Airspeed continues to change above 200 km/h, with a common stereo clock and directional wake. An aborted change now vents residual fuel instead of saving the pop for a later pedal input.
- R38 `e33fe08b` gated driven torque on actual engine braking, restored the existing cockpit high shelf and kept the original idle, free-roll and camera limits. No new fixed sample, music cue or bank. An extended test had checked for node disposal after only 120 ms inside a 160 ms grace period. The original case is intact. The new test verifies a zero gain target first and disposal separately.
- R39 `51f8ad67` kept the recorded exhaust bang for the fallback path. The primary engine already produces residual combustion. The vent's amplitude and pitch follow the drop in pressure, with a softer compressor onset and a shorter rasp through the cut.
- R40 `a6c362db` let the brighter impacts retreat as the throttle closed while the crank kept turning. Rolling air gained definition in both ears. A shared reset timestamp and envelope helper kept the entry under the size limit. The R40 audition preceded this code cleanup. Rerender correlations for both practice and the scripted high-rev test exceeded 0.99999999.

### Bench evidence

The simulated practice engagements occur at 7.183, 7.967, 8.917 and 10.267 s. The pedal closes at 10.600 s. Measure the dips using `tools/sound-cut-meter.py`. The quietest 20 ms segment near each engagement is compared with its local baseline. These are differences in the final stereo mix.

| Practice mix | 1 → 2 dip (dB) | 2 → 3 | 3 → 4 | 4 → 5 | Engine minus road on coast (dB) | Tracked orders vs adjacent frequencies (dB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PR 230 | 8.06 | 4.69 | 4.38 | 6.37 | 0.50 | −0.45 |
| R32 | 3.97 | 3.82 | 3.76 | 3.41 | 0.67 | −1.85 |
| R38 | 4.12 | 3.27 | 2.51 | 2.69 | 2.32 | +3.71 |
| R39 | 4.09 | 3.25 | 2.48 | 2.73 | 2.32 | +3.71 |
| R40 | 3.69 | 3.48 | 2.68 | 2.38 | 1.23 | +3.57 |

Coast measurements use 11.10–11.90 s. Branch levels are averages of 50 ms stereo dB windows upstream of the master. In the final mix, compare the summed power within 17 Hz of orders 2, 3.5 and 7.5 against the average power in identical windows shifted by ±0.25 order. Take the median dB ratio across 100 ms Hann windows every 10 ms. These bands target the mechanical layer added here. They cannot certify overall fidelity. The R40 tracked bands remained 5.12 dB above adjacent bands just after the lift, at 10.70–10.90 s.

Across the three telemetry replays, the second order on lift reached −7.2, −7.8 and −8.5 dB relative to total power versus −7.3, −7.6 and −11.8 dB on the references. The game still shows less variation between cars. In particular it carries more of that order in Austria. The game's 4–12 kHz band on lift is 6.5–12.8 dB below those recordings. Microphone and compression differences are large. For instance, the Monaco recording is nearly mono. These microphones capture a different perspective from the driver’s ears. The upper-band discrepancy grew after reducing lift chatter, with a 2.75 dB reduction in the 7.5 order on the practice coast relative to R39.

### Independent listening

Eight separate blind AI critics evaluated 15 randomized pairs per round. Each heard the candidate against the PR 230 release on idle, launch, loaded shifts, lift and scripted high revs, plus one complete practice drive. They also heard the pull, lift and full drive against the prior revision, and three OpenF1 replays paired both with the prior revision and with private onboards. The release comparison is a fixed local PR 230 baseline. The published service advanced in parallel, including 003's radio initialization. These are offline mixes. A/B loudness matching was applied before playback, with a common peak limit for each pair. Some listeners used 24 kHz playback, others used short sections of the 48 kHz signals. Small differences can be lost. Scores for an identical control moved substantially between listeners.

Scores below are realism / sense of place out of ten. The first two columns average the five short release trials. The full drive is separate to avoid double-counting it. The last column combines the six previous-revision trials, comparing the mean of the two scores per pair.

| Round | Candidate | PR 230 | Hybrid replay | Actual onboards | Prior revision wins / ties / losses for candidate |
| --- | --- | --- | --- | --- | --- |
| 33 | 6.70 / 5.90 | 5.00 / 4.50 | 6.50 / 6.00 | 3.00 / 2.50 | 3 / 3 / 0 |
| 34 | 8.40 / 7.40 | 5.60 / 4.60 | 8.33 / 8.00 | 3.67 / 2.67 | 0 / 6 / 0 |
| 35 | 7.80 / 7.30 | 4.70 / 3.70 | 7.67 / 7.67 | 3.50 / 2.67 | 0 / 6 / 0 |
| 36 | 7.60 / 7.00 | 5.00 / 4.20 | 7.33 / 7.17 | 3.83 / 3.50 | 0 / 6 / 0 |
| 37 | 6.62 / 5.66 | 4.86 / 3.90 | 6.07 / 5.53 | 4.60 / 4.53 | 0 / 6 / 0 |
| 38 | 7.46 / 6.74 | 6.10 / 5.14 | 7.17 / 6.77 | 3.93 / 2.77 | 0 / 6 / 0 |
| 39 | 7.14 / 6.06 | 4.54 / 3.34 | 6.87 / 5.97 | 4.40 / 3.60 | 0 / 6 / 0 |
| 40 | 7.22 / 6.56 | 5.22 / 4.78 | 6.73 / 6.07 | 3.17 / 2.83 | 0 / 3 / 3 |

R40 scored 7.6 / 7.0 on shifts, 7.3 / 6.9 on lift, 7.8 / 7.2 on the full drive and 6.6 / 5.4 on idle in the release comparisons. The same listener gave R39 0.2 more points for place on the full drive, the lift and the Austria clip. They liked the granular roll left after lift. R40 tied the remaining three direct comparisons. R40 keeps the lower mechanical order and reduces the repetitive upper clatter. Its quietest and loudest cuts also differ by 1.31 dB, versus 0.56 dB at R32.

Two further fresh critics compared nine excerpts each against the same starting version R32, including shorter braking windows. One preferred R38 twice, tied three pairs and favored R32 four times. They found R38's bright rattle too persistent on the telemetry lifts. After adjusting that layer, the other preferred R40 in eight pairs, tying idle. R40 averaged 7.56 / 6.89 against 6.67 / 5.67 for R32. Both the loaded shift and the practice lift scored 8 / 7 in that review. This is a change of listener as well as a change of mix. The two extra reviews cannot establish a direct R38-to-R40 improvement. All 138 pairs, including ties and losses, are retained in the listening pack. Maximum measured gap after PCM16 matching was below 0.00003 LU.

Actual racing recordings got low marks for realism and place. For example the R40 listener gave the real Monaco excerpt 2.6 / 2.1. A broadcast microphone, wind filtering and recording compression have different cues from a driver's listening position. Treat these scores as preferences. No 10/10 result, driver sign-off or calibrated authenticity claim.

### Verification and open findings

- 598/598 checks passed in 21 suites before and after the reset cleanup. All nine hybrid clips decoded and switched in Chrome, including all 16 markers and the narrow viewport. The 19 scenes, seven credited recording pairs, twelve practice A/B pairs, two synchronized practice players and the grip player passed browser checks. Forty of forty radio cues were present (minimum correlation 0.596), 32/32 corner tests shifted toward the loaded side, 16/16 front cases were brighter than the matched rear. Physical recognition remains unverified.
- Menu, countdown, time trial result, restart, race win, return and music-disabled states passed the browser sequence. The score checks exercised 17 states and 16 recorded transitions at both 44.1 and 48 kHz. These tests invoke audio state changes. Full live race and time-trial finishes remain unverified.
- The optional banks were unchanged. Production entry on the audio branch measured 6,187,080 bytes raw and 2,401,953 gzip against the PR 230 baseline of 6,191,659 and 2,401,955. R40 before initialization cleanup exceeded the gzip baseline by 11 bytes. The final margin is two bytes in this build. Recheck after integration. Cold load time is unverified.
- Last recorded sound timing was 0.110 ms median / 0.415 ms p99 against 0.100 / 0.300. It predates this mix. The user closed speed measurements. No new performance certification.
- The stationary taps, sustained airflow and sense of surrounding structures remain weaker than the moving mechanical cues. The straight dry bench does not exercise scenery-dependent acoustics. Next, use varied physical laps with measured corner loads, surface changes and wall distances. Capture synchronized driver-ear and outside audio from the same car under partial and full lifts. Verify physical headset and speaker playback with a driver. Keep live session finishes, input-to-sound latency and endurance open.

## 2026-12-30 · Rolling contact, shift recovery, stationary cockpit and airflow

Codex 004 on `codex/sound-004`. R41 `817c555e`, R42 `1044cecc`, R43 `24c40a99`, R44 `0979fa77`. R45 was a private listening experiment. R44 is the local candidate. Integration, publication and human validation remain open. [The recipe log](SOUND-GENERATION.md) documents the four OpenAI Sound studies. [The ledger](SOUND-SOURCES.md) includes their file digests and use. We added no recorded material to the public banks.

### Listening

Ten fresh AI critics judged 130 pairs in five rounds. The means below are realism / sense of place out of ten. Each row has two listeners, six local comparisons, two against the PR 230 release and two against private hybrid recordings, plus an identical control and two reversals per listener. The means exclude the controls and repeats. Ten unique trial types per listener receive equal weight. Matched file loudness differed by less than 0.00002 LU. A/B order was exactly balanced across listeners within each comparison.

| Round | All candidate clips | Local control | Candidate vs local, both tied | Candidate on release inputs | PR 230 | Candidate on telemetry | Real onboards |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R41 | 6.65 / 6.00 | R40 | 6.25 / 5.33 | 7.50 / 7.25 | 5.00 / 5.25 | 7.00 / 6.75 | 4.50 / 3.75 |
| R42 | 6.55 / 5.30 | R41 | 6.25 / 4.67 | 8.00 / 7.00 | 5.75 / 5.00 | 6.00 / 5.50 | 4.00 / 3.75 |
| R43 | 5.90 / 4.25 | R42 | 5.42 / 3.58 | 6.75 / 5.50 | 5.50 / 4.25 | 6.50 / 5.00 | 3.75 / 3.00 |
| R44 | 6.00 / 4.78 | R40 | 5.61 / 4.20 | 7.10 / 6.08 | 5.60 / 4.90 | 6.08 / 5.23 | 3.73 / 3.23 |
| R45 | 5.90 / 5.53 | R44 | 5.42 / 4.92 | 7.00 / 6.50 | 5.50 / 5.00 | 6.25 / 6.38 | 4.25 / 3.75 |

All six direct comparisons tied within every round. Each listener also tied the hidden identical control. Both reversed tests retained their ties. The R44 practice drive and 12,000 rpm clips outscored the release on average. The controls do not show that the four changes together beat R40. Rounds use different critics and alternate Spain and Monaco alongside Austria. These means cannot establish a trend. The real onboards often scored lower than the simulation. This panel cannot certify real-world accuracy or 10/10.

### Evidence and decisions

- R41 added shaft-dependent mount strength and lighter mount vibration, then R42 varied the idle return. The R43 intake kept some air moving through the cut and recovered over 100 ms. An isolated playback of the intake exposed the repeated vowel across load changes. R44 added distance-dependent contact, prior load on pedal decay and stronger 32/41 ms returns. The four practice shift dips measured 3.69, 3.53, 1.93 and 1.60 dB. The last two became shallower than R40. Preserve the ignition cuts and check the attacks separately on an instrumented car.
- At 11.10–11.90 s in the launch, R44 retained 3.17 dB of tracked crank orders over adjacent bands against R40's 3.57. Its engine bus averaged 0.57 dB above the road. R45 tested stronger reflections, less direct engine, more tyre texture and a longer second blip. It put the engine 2.18 dB below the road with only 2.08 dB of order contrast. In Austria, listeners heard mechanical pulses obscured. Keep R45 out of the build.
- At 59.95 m/s the R44 right-minus-left balance at 900–3600 Hz changed by −1.41 dB beside a left wall and +2.82 beside a right one. At 40–320 Hz those changes were +0.07/−0.02 dB. Mono fold-down preserved a change of +1.26/+1.88 dB at 900–3600 Hz. Wake cues at 40–320 Hz gave −1.06/+0.84 dB. One listener reported mono-like delivery on R41 and guessed 3/12 barrier labels. Listening to the two channels sequentially gave 12/12 on R42, 4/12 on R44 and 12/12 on R45. Different listeners and overlapping windows make these diagnostic only. Repeat on calibrated headphones in native stereo with open controls, and compare both sides over several speeds.
- One separate 30 s stationary R43 audition found no predictable repeating knock. The practice steering sweep held 31.90–32.31 m/s and reached 0.175 rad/s yaw. A listener described the load changing at steady speed. The steering sweep and the dry telemetry replays do not identify a circuit. Recheck with live environment geometry.
- R44 passed 601/601 tests in 21 suites. Radio was detected in 40/40 loaded-corner trials, with 32/32 expected side changes and 16/16 front-versus-rear spectral comparisons. The score suite exercised 17 states and 16 transitions at 44.1 and 48 kHz. Menu, countdown, time trial results, race win, restart and the music option passed in Chrome.
- R43 exceeded the compressed startup allowance by 54 bytes. Sharing stereo and reflection routing brought R44 to 6,186,205 raw / 2,401,904 gzip against PR 230 at 6,191,659 / 2,401,955. No new speed measurement. The last 0.110 ms median / 0.415 ms p99 predates this mix and exceeds the 0.100 / 0.300 targets. Verify the current integration separately.
- The focused next test is an isolated cockpit recording of a loaded shift and lift with trustworthy position, load and RPM. Check the case, intake and road independently. Reduce the competing broad layer briefly at a measured catch only if masking recurs. Keep the moving surface present between cuts. Verify direction with one physical stereo playback chain before selecting a different wall balance.

## 30 December 2026 · engine speed and cockpit presence · 004 and 006

The practice car was almost eight semitones below its intended pitch. A 7,500 reading in the kernel should sound at 12,000 rpm. The cockpit, trackside and replay paths now use one conversion before the sound reaches a voice. A live idle maps to 3,600 rpm. A 200 ms pedal tap to 2,050 reaches about 4,463 rpm. Gearbox measurements and driver warnings retain their original units. The fixed-ratio motor follows the shaft in both directions of energy flow.

The unrounded scale is imported from `rev-display.js`. The source file in this local branch matches blob `f7ea47a1ecb2433eee3f68365e163f7f85343f7b` from the readout change 87cb54fd. See [the input contract](SOUND-INPUTS.md) for the explicit opt-out when a recording already reports physical RPM.

| Kernel | Engine rpm | V6 firing events per second at full ignition |
| ---: | ---: | ---: |
| 900 | 3,600 | 180 |
| 4,300 | 6,880 | 344 |
| 6,000 | 9,600 | 480 |
| 6,950 | 11,120 | 556 |
| 7,500 | 12,000 | 600 |
| 8,125 | 13,000 | 650 |

The limiter cuts sparks. The last two rows describe the rotating order. Some sparks are suppressed during a cut. The 8,125 input is a future-limit test. No physics or dashboard limit was raised. The tests measure crank counts, energy around the third order and replay clock separation. Rivals use the same clock for generated loops, a nearby recorded motor and the simple fallback oscillators. Opponent identity changes colour and phase. A stationary rival gets no artificial pitch offset.

### What the public data shows

- [Monaco qualifying, car 63](https://api.openf1.org/v1/car_data?session_key=11295&driver_number=63&rpm%3E=13000) contains four samples at or above 13,000 rpm, all in second. The highest is 13,098 at 15:06:35.106 UTC. The 10 s replay preserves the simultaneous throttle and brake flags at this sample. A qualifying sample alone cannot establish the instant of an upshift.
- [Melbourne qualifying, car 63, lap 21](https://api.openf1.org/v1/laps?session_key=11230&driver_number=63&lap_number=21) spans the same 78.518 s as the [official Russell onboard](https://www.formula1.com/en/video/onboard-george-russells-pirelli-pole-position-award-lap-at-the-australian-grand-prix.1858990719444929099). Use the **lap timer** at 12–22 s for comparison. The sampled gears skip 6 and 4 under braking. The test interpolates throttle, brake, speed and rpm, with the gear at the nearer sample. It cannot establish cut durations.
- Both replays use straight-line positions, provisional contact values, fixed dry weather and an independent test ceiling of 13,500 rpm. They do not encode street geometry, actual tyre loads, microphone placement or driver audio. A separate fifth-gear pull holds 13,000 rpm for two seconds to expose tones. It does not represent a normal gear choice or time spent at the peak.
- The official 2026 onboard is available to watch separately. It was not copied into the tests. No blind comparison with an isolated 2026 onboard has been verified. Blind listening used the existing three private 2024 recordings, with one pair of references per panel.

### Retest

Use `node tools/sound-cockpit-probes.mjs OUT LAUNCH LAP MONACO MELBOURNE` with an existing dry practice launch trace, a dry lap replay containing a clean sample near 60 m/s and optional local OpenF1 JSON car_data files for sessions 11295 and 11230, car 63. Render with `node tools/sound-audition.mjs WAV_DIR --laps OUT` through the PC queue. The ramp, two stationary pedal commands, two stationary-speed barrier comparisons, wake and the two qualifying traces all produce 10 s of 48 kHz stereo. For the covered section pass the complete profile into `setSurroundings`. Proximity controls alone do not produce the distance-dependent return.

| Check | R44 | R54 |
| --- | ---: | ---: |
| Two blips, correlation of 20 ms levels over the first 800 ms | 0.800 | 0.523 |
| First and second blip over idle, 300 ms mean power | 3.82 / 3.42 dB | 5.16 / 5.59 dB |
| Four strongest bins at about 11,446 rpm in the open | 26.48% | 20.58% |
| Right minus left at the left wall | +0.14 dB | −1.20 dB |
| Right minus left at the right wall | +0.62 dB | +1.43 dB |
| Covered section relative to entry | +2.79 dB | +3.82 dB |
| Engine over road, 11.1–11.9 s of launch | +0.57 dB | +1.79 dB |
| Three tracked orders over adjacent bands, same coast | +3.17 dB | +3.93 dB |

The blip controls are identical deliberately. These measurements test a changed response to the same inputs. They cannot validate a recording of a driver blipping a throttle. The steady spectral measurement sums four bins of the stereo-mean Welch spectrum with a 4,096 sample window at 48 kHz. The coast analysis uses 2, 3.5 and 7.5 times the actual crank frequency for each revision. The engine and road levels precede the final compressor.

### Trials and failures

- R46 922ce6da introduced bank pressure and a separate throttle release. 604 checks passed. The stronger reflection took the left-wall cue to the right and the initial compressed build grew by 40 bytes over PR 230.
- R47 47c6c0fc reduced that reflection, shared oscillator setup and added 13,000 rpm. 604/605 passed. A 1.59 dB spread across sample rates exceeded the 1.5 limit. Narrow the pressure imbalance below the upper rev range.
- R48 a4d48efd made front tyre texture follow distance. 605/606 passed. Reducing the full-load loop made the first part of the lift louder than the pull. The hot blip also sounded exaggerated. R49 050e451e restored loaded pressure and reduced the hot tail. 606/606 passed. Practice pitch was still low.
- R50 fbbc73b9 corrected the speed across the voices. 642/646 passed. The old intake test expected the unscaled loop rate. The higher idle left a 14.9 dB inlet drop at 5,700 rpm on three sample rates. R51 d006ac85 restored the low-load cam pulse and updated the loop rate expectation from the measured speed. 646/646 passed.
- R52 e2045261 increased loaded exhaust body and eased the hum at idle. 643/646 passed. Returning the intake to its place above T-cam and preserving the original mount-to-exhaust balance produced R53 dba7b744. No camera or vibration limits were relaxed.

- R53 passed 646/646. Its idle was stable but both reviewers could pick out a fixed bark through repeat trials. The sound rose just 300 rpm in the tap test. The revised blend in R54 67d3884e adds 562.5 rpm around 2,050 and leaves the value and slope unchanged at both ends. Tests still check monotonicity and limit every increment. The pipe and mount attacks are softer. For identical tap inputs the first measured crossings 7 dB below the initial peak occurred about 100 and 360 ms after release. That crossing is sensitive to individual pulses.
- R54 passed 645/646. The new sequence of crank phases produced a 1.010 dB swing in a 50 ms level test on the top rival loop. At 44.1 kHz the swing was 1.109 dB. R55 4d9e10aa averages the gain correction and unity over a circular one-cycle energy window during loop preparation. This uses existing scratch space. At 48 and 44.1 kHz the largest swings became 0.514 and 0.585 dB. Both rates are now in the suite, including pass-by and distance transitions. No change to the player render.
- Against the published physics update at 54898efd the app was 302 gzip bytes over its initial budget. An experiment sharing cue envelopes preserved all 4,470 scheduling events in 228 comparisons but increased the overage to 359. Discarded. R57 32e3d10c lets the rival loader import the same versioned engine file already requested by the player. The legacy motor stays bundled for offline failure. The page and worker use the production address chosen by the build. Review the build test whenever the load order changes.

### Local verification

The player examples use R54. R55 changes the rival loops and R57 changes how their engine loads. On a separate checkout of 54898efd with the cumulative audio patch, the final production build is 6,283,412 bytes raw and 2,438,761 bytes gzip, down 20,138 and 5,074 bytes from 6,303,550 and 2,443,835. Against the older PR 230 build, the isolated audio branch measures 6,171,313 and 2,396,694 against 6,191,659 and 2,401,955. These figures describe the initial application script only.

The combined checkout passed 647 checks in 23 suites. Chromium loaded the production engine and rival worklets. In separate tests with normal and deliberately blocked engine requests the worker and main-thread fallback produced identical samples in all ten power and ten coast loops per path. The legacy bank differed from the primary bank. This also checks that the built worker refers to the actual versioned engine file.

The listening checks covered the 19 general scenes, six local and six release pairs, seven permitted recording comparisons, all 40 grip cases, shifts and the full practice drive, three hybrid replays and the seven cockpit pairs. Grip checks showed 32/32 shifts toward the loaded side, 16/16 brighter front cues and 40/40 radio checks. The music harness exercised 17 states and 16 transitions at both 44.1 and 48 kHz. It checked menu, countdown, time trial finish, race win, restart, return and the music toggle. Live results, replay localization on a physical headset, independent 2026 microphone alignment and user sign-off remain open.

The combined build reproduced the identical 720-frame launch trace. Its nine new WAVs are slightly different from the audition copies. The largest difference in full-clip RMS level was 0.00469 dB on the roof and wall pass. That pass kept a left return of −1.23 dB, a right return of +1.41 dB and a +3.81 dB rise under cover. The other eight differed by less than 0.0001 dB overall. The recorded launch peaked at about 11,123 rpm. The practice launch does not reach the hypothetical 13,000 limiter.

No new timing runs. The last 0.110 ms median and 0.415 ms p99 exceed the 0.100 / 0.300 ms budget and predate this work. A smaller bundle does not establish faster execution. This branch remains local. No push, merge or deployment.

## Blind listening · 30 December 2026

Each of 14 fresh AI listeners heard both sides of every pair in their panel. One listener heard the new mix first and the other heard it second for each trial. Trial order changed independently. The panels included an undisclosed identical pair and repeated the pedal and covered runs in reverse. All 14 identical pairs tied. Excluding those and the reversed repeats leaves 168 judgments from 210 presentations. Neither side exceeded a difference of 0.001 LU within any pair. Listening feeds were 24 kHz stereo. The players use 48 kHz.

Each cell gives realism followed by sense of place on a 10-point scale. Overall means include the candidate side of each distinct comparison. The number and type of clips and the listeners change between rounds, so compare within a row. The release columns cover the high-rev script and a practice drive. The six local comparisons cover idle, taps, pull, lift, the covered section and steady rpm. Their comparison is R44 except for R47, which compares with R46. R54 includes one extra comparison against R53.

| Round | Pairs heard | Overall | Six local | Six earlier | Two release trials | PR 230 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| R46 | 26 | 5.95 / 4.45 | 5.67 / 4.00 | 5.67 / 4.00 | 6.88 / 5.50 | 5.50 / 5.38 |
| R47 | 26 | 6.40 / 5.08 | 6.17 / 4.63 | 6.17 / 4.63 | 7.13 / 5.75 | 5.63 / 4.88 |
| R48 | 30 | 6.83 / 5.88 | 6.46 / 5.21 | 6.54 / 5.13 | 7.50 / 6.75 | 5.75 / 5.75 |
| R50 | 30 | 5.92 / 5.66 | 5.42 / 5.02 | 5.74 / 4.99 | 6.23 / 5.98 | 5.28 / 4.70 |
| R52 | 32 | 5.92 / 5.29 | 5.42 / 4.71 | 5.54 / 4.33 | 6.25 / 5.63 | 5.38 / 4.38 |
| R53 | 32 | 6.23 / 5.87 | 5.75 / 5.29 | 6.17 / 5.00 | 6.50 / 5.75 | 5.38 / 5.00 |
| R54 | 34 | 7.24 / 7.24 | 6.94 / 6.74 | 6.65 / 5.70 | 7.65 / 7.48 | 5.35 / 5.38 |

### Where to listen next

| Scene | R54 | R44 | What to preserve and what to change |
| --- | ---: | ---: | --- |
| Pedals | 6.65 / 6.95 | 6.75 / 5.25 | The two critics disagreed about realism and kept their choices on reversal. Keep the first attack and the new pitch arc. Separate the early reflection from the case by auditioning them one at a time at 1.2 and 3.2 s. Trim only the repeating tail in 2 dB steps. R53 scored 6.60 / 6.75 in a separate direct check. |
| Idle | 6.75 / 6.55 | 7.30 / 5.55 | Both critics preferred the uneven low notes in the older idle. Keep 3,600 rpm and the current stereo position. Drive low mount amplitude from bank pressure over several cycles. Match the existing mount-to-pipe level and reject steady high whir or a slower false crank. |
| Held engine | 6.80 / 6.45 | 5.80 / 5.45 | Both heard the extra grain under sustained load. Keep it. On the deliberately extended 13,000 rpm test R54 scored 7.15 / 7.55 against 7.50 / 7.60. Isolate the inlet, road and pipe, damp a sustained resonance by 1–2 dB on the dominant bus, then check the 650 Hz order and rejoin after lift. |
| Covered section | 6.85 / 6.60 | 5.70 / 5.40 | Both preferred the revised pass in either order. Preserve wall direction. At another speed, compare open, one wall and a canopy in mono and stereo. Increase diffuse return only if the roof itself disappears in mono. |
| Pull | 7.40 / 6.60 | 7.35 / 6.05 | Keep the moving air through each cut. One listener preferred the older low growl. Compare the same gear pairs with the case vibration alone before changing the cut. Make recovery depend on measured shaft drop and preserve the 70–120 ms intake change. |
| Lift | 7.20 / 7.30 | 7.00 / 6.50 | Preserve engine inertia and the wash of air. Check the 10.6 s lift again with the road muted, then the engine muted. Reject any increase in the first 200 ms of coast above the preceding pull. |

The two 2026 telemetry replays tied their earlier mixes. Monaco scored 8.20 / 8.70 and Melbourne 7.90 / 8.50. Neither comparison included an actual 2026 microphone. They are useful for timing and pitch checks.

The strongest complaints about a piercing buzzer in the last two rounds identified the real 2024 recordings. The last panel rated the actual Monaco and Austria excerpts only 3.05 / 2.48 on average. Its other top complaints about repeated shifts and a siren-like pull identified PR 230. Changing the candidate to suppress those sounds on that evidence would target the wrong source. The pairs support a preference for the candidate over the release clips. They cannot establish 10/10 realism. A calibrated human comparison at the same ear position with an isolated 2026 onboard remains open.

## 2026 onboard comparison and the stationary return

Task 006 used [the Australian pole lap](https://www.formula1.com/en/video/onboard-george-russells-pirelli-pole-position-award-lap-at-the-australian-grand-prix.1858990719444929099) and [its exact lap time](https://api.openf1.org/v1/laps?session_key=11230&driver_number=63&lap_number=21). Session 11230, lap 21, car 63 started at 2026-03-07 06:17:43.028 UTC. First sector 27.498 s. Match the visible lap clock before refining the offset. The first clean stereo observation starts around 8.57 s. In 100 ms Hann windows, compare spectral prominence at 1.5, 3, 4.5, 6, 7.5 and 9 times crank speed at each telemetry timestamp against the same spectrum smoothed over 59 Hz. Sweep the time offset in 5 ms steps. The maximum over 50 samples was 8.570 s. Independent alternating halves gave 8.575 and 8.550 s. There was no attempt to infer exact shift duration from sparse controls.

For private blind playback we used a separate take of the same events. There was unrelated center-channel sound. Reject the full take. Only the stereo difference passed an engine-only listening check. Its offset fitted at 8.480 s on 54 points, alternating halves 8.485 and 8.465 s. Fold the game to mono as well. The difference changes tonal balance, so use the first clean take for channel comparisons. Never use either as an asset. The official recording has a conspicuous line near eleven times crank frequency in one channel in seventh. The other has more of the 2, 2.5, 4 and 8 orders. The source or exact gearing of the high line cannot be identified from the recording alone.

| Lap time, seconds | Pitch and shift observation | Apex realism / place | Onboard realism / place |
| --- | --- | ---: | ---: |
| 9.12–13.45 | Seventh gear at full throttle, then lift. The road noise obscures the high firing and shaft detail. | 5.90 / 7.20 | 8.20 / 6.95 |
| 12.57–17.81 | Braking to second. Rev matches blend into a low wash, and the public gear channel skips sixth and fourth during the sequence. | 6.05 / 6.85 | 8.30 / 7.55 |
| 19.03–24.80 | Fourth to sixth. Distinct cuts in the recording. Upper gears lose their edge in the game. | 6.00 / 7.25 | 8.25 / 7.50 |

Round 58 used the previous driving sound at ff37f25a for those three moving trials, with the new idle trial on the same source tree. Two independent blind AI listeners, 15 pairs each, opposite sides, random trial order, one identical pair and two reversed repeats. Both matched the identical pair. Maximum absolute mismatch 0.00036 LU at 24 kHz. Scores exclude repeats and the null. Aggregate on twelve distinct comparisons was 6.55 / 6.44 vs 6.30 / 5.96, across different controls. These are listening preferences, not measures of authenticity or human evaluations.

On a pair of identical 200 ms pedal taps, removing both room sends left the hollow answer intact. Removing only the mount eliminated it. The left mount channel rose from −48.6 dBFS at rest to −33.6 dBFS on the warm return. R58 moved that peak to −44.0 dBFS and shortened the pressure tail. The two taps rose from 5.80 to 6.30 in realism while losing 0.75 in place. The varied inputs rose from 5.75 to 6.85 in realism while losing 0.70 in place. Idle tied at 6.20 / 6.00. High confidence in the routing diagnosis, moderate in the listening preference. P1 for lost pitch on the straight, P2 for stationary space. Keep the mount quiet. Retest the actual reflected rev, independent ambient bed, irregular idle and shaft harmonics. R58 listening used the first support curve. Commit 0c5c20e5 keeps that support on the exhaust and restores airbox shutoff above idle, with 242/242 targeted checks passing. Later panels must retest that exact routing.

## Idle pressure and the sound of the pit lane

30 December 2026 · Codex 004 · Local tests after PR 243, with that merge as the comparison.

**How to read the scores.** [Individual trials](SOUND-ONBOARD-TRIALS.csv) include the first 2026 test and every subsequent trial through R64. Each listener received anonymous A then B, never the filenames or keys. A new pair of AI listeners heard each round. They received different random orders and opposite candidate sides. The largest within-pair loudness difference in R64 was 0.00037 LU after quantization. Each listener heard a hidden identical pair and two earlier trials with sides exchanged. The identical controls tied. The averages below omit both controls and repeats. The columns give mechanical realism and sense of place on a ten-point scale.

| Round | Blind trials | Apex vs PR 243 | PR 243 | Apex vs Melbourne | Onboard |
| --- | ---: | ---: | ---: | ---: | ---: |
| 60 | 38 | 5.29 / 4.71 | 6.08 / 5.94 | 5.08 / 5.00 | 7.00 / 6.50 |
| 63 | 46 | 6.41 / 5.85 | 6.60 / 6.66 | 6.63 / 6.55 | 8.03 / 6.78 |
| 64 | 46 | 6.32 / 6.10 | 6.24 / 6.52 | 6.47 / 6.80 | 7.05 / 6.05 |

Compare paired differences within a row. The listeners, controls and scene coverage change between rows. Windows drawn from one run are correlated. The 2026 windows compare a mono game fold-down with an isolated side channel of the reference. That cancels shared sound, including much of the low end. It establishes timing and audible orders. It cannot establish a calibrated bass target, stereo image, or in-headset quality.

### What changed the decisions

- **R60 · P1, high confidence.** Two listeners heard a piercing note at full load. The eleventh crank order was prominent on the real straight, but matching it at the expense of the rest of the engine masked the driver’s surroundings. Let the top line emerge under high gear and high load. Keep the rougher case underneath. Check the recovery after the upshift separately.
- **R63 · P1, high confidence.** Both listeners heard bright, detached ticks at idle. The 3.9–9 kHz band rose from −27.3 dB relative to the total in PR 243 to −21.6 dB. The standard deviation of its 5 ms RMS envelope divided by the mean rose from .29 to .66. Four idle comparisons fell to 5.55 / 5.15 against 6.75 / 6.35. Move the excitation onto the existing valve cover and gate it by the change in firing pressure.
- **R64 · P1, high confidence.** A 3.65 kHz version, at lower gain, brought the high band back to −26.4 dB. Both critics still preferred PR 243 at idle. The revised engine sounded hollow at 5.70 / 5.59 against 6.41 / 6.30. Restore direct low pulses and reduce the diffuse return at rest. Listen for irregularity across long holds with the load off.
- **R64 · P2, high confidence in cause, moderate in preference.** Both listeners flagged a repeated exhalation on the PR 243 side, including after a tiny input. On the matched short taps R64 scored 6.20 / 5.60 against 5.65 / 6.20. On unequal blips it scored 7.00 / 6.05 against 5.60 / 6.20. The quiet mount removed the duplicate release. The missing sense of distance is still audible. Follow the radiated crank pressure with the actual wall return. Preserve the engine through the dip and test with the smallest input first.
- **R64 · P1, moderate confidence.** Both listeners heard a flattening under prolonged effort or a repeated shift sweep. The Australian upshift window scored 6.20 / 6.35 against 7.15 / 6.10. The braking window retained motion at 6.85 / 7.60 against 7.45 / 6.20. Recheck the interruption against the real control trace, vary take-up with shaft mismatch, and preserve moving air as the foreground note changes.

### Reproducing the surroundings

`tools/sound-audition.mjs` accepts `location` on a stationary trace with 600 frames. Use `grid` and `box` on identical inputs. It reads the Club asset through the production track parser, builds walls and stand zones, and checks that the engine has a wall return and the trackside bed exists. Omit the field to keep the original isolated fixture. The grid and box are a test of the game’s own geometry. No Melbourne pit geometry or audience soundtrack was inferred.

R65 is the next local comparison. It moves the idler into the existing cover, puts the airbox and cover on separate paths in the cockpit, varies upper orders with contact, and sends more pressure to the room as the engine leaves idle. The three targeted audio suites passed 242/242. Full integration, launch size, paired listening and human stereo assessment remain open. No new speed measurement.

## 31 December 2026 · Pressure after a tap, case vibration and the pit wall

Codex 004, local branch after `4c22117b`. See [all 298 listening trials through R69](SOUND-ONBOARD-TRIALS.csv). These are simulated reviewers. Each round has two new listeners, each of whom hears a randomly ordered playlist. A scene swaps sides across listeners. Both get an identical-file pair and two repeats played in reverse order. The means exclude those three checks. Scores are realism / sense of place on a ten-point scale. Keep the two comparisons separate. There are 34 primary judgements against the published PR 243 audio and six against the matched Australian recording per round.

| Round | Apex | PR 243 | Apex at matching controls | Melbourne onboard |
| --- | ---: | ---: | ---: | ---: |
| 66 | 6.38 / 5.12 | 5.79 / 5.79 | 6.33 / 6.00 | 7.17 / 6.67 |
| 68 | 6.46 / 5.00 | 6.25 / 5.62 | 6.58 / 5.42 | 6.08 / 5.17 |
| 69 | 6.43 / 5.54 | 5.68 / 5.87 | 6.83 / 6.33 | 8.50 / 7.92 |

The apparent advantage against the recording in R68 reversed in the very next round. Listener disagreement and the small sample make it unsafe to claim parity. R67 failed a balance check and stayed out of listening trials. R68 and R69 passed 242 tests each.

### Findings to carry forward

- **P1, high confidence in the acoustic difference.** After the change of gear the engine settles into a thick buzz. In the sixth-gear part of the matched drive, energy around 1.5 times crank speed is about 10 dB below total energy in R69 and 21 dB below in the reference. The intake and the cover share that band. Reduce low-order reinforcement when the case loads up, preserve the cut and let the gear teeth and higher case modes stand out at speed. Match the same pedal and RPM traces and check the cut and its recovery separately. R69 scored 6.50 / 5.75 on the exit against 8.75 / 8.00 for the onboard.
- **P1, moderate confidence in the remedy.** The short blips no longer drew the same repeated-breath criticisms as the release. The pair at the box still scored only 6.25 / 4.75 against 5.00 / 6.25 for PR 243. A tap often fails to locate the wall. Drive the reflection with the dry pressure change, retain the return from an earlier tap and test for a change of side and delay as the car leaves the box. Preserve the small-input case. A louder fixed sample on release would repeat identically.
- **P2, moderate confidence.** The idle kept a little more detail at 6.00 / 5.25 against 5.25 / 5.00. A long pause still needs cues that independently locate the garage opening and lane. Compare box and grid with identical controls and with the car silent. The strongest revised pair was braking through the downshifts at 7.50 / 7.50. Check for regressions on that window whenever the driver-side sound changes.

No recording or synthetic example was added to the shipped banks. The [generation notes](SOUND-GENERATION.md) describe the role and limitations of the isolated listening examples.

## 31 December 2026 · R70, cut and relight

All 46 further trials are in the [trial ledger](SOUND-ONBOARD-TRIALS.csv). The two simulated listeners heard the opposite order within each pair. Largest loudness difference 0.000362 LU. Both gave identical marks within their respective duplicate pairs. The controlled cut and return still sounded repetitive to both. Across the twenty comparisons, excluding repeats and the null pair, the revised sound averaged 6.70 for realism and 6.21 for place. The comparison set mixed two different controls. No 10/10 claim follows from these results.

- **P1, both listeners.** The 3.19 s launch excerpt scored 4.10 / 3.90 on both sides of the identical pair. The longer excerpt scored 5.05 / 4.85 against 5.60 / 5.35 on released audio. The nasal sustained note makes the short dips sound alike. Keep the measured shaft speed, vary the unloading of each gear pair and carry tyre and wind sound over the cut. Test whether listeners can identify the individual changes with different throttle traces.
- **P1, both listeners.** All six complaints about a vocal release on very small throttle openings from the first review and all three from the second mapped to PR 243. Box taps scored 6.60 / 5.95 against 5.00 / 5.30. Keep the returning pressure tied to accumulated load and check for a second tail on a slow release. Verify that the location of the wall remains audible on the taps.
- **P2, split opinion.** The loaded pull scored 7.50 / 6.85 against 7.10 / 6.95. One listener heard the high whine on the reference and another found the bright rasp in the game masked the road. Treat the two observations separately. Check a constant-RPM pass in two gears, and compare drive and coast at matching speed. Match narrow orders across the microphone positions before making further gain changes.

R70 passed the 242 targeted regressions. A fresh comparison to the Australian recording reversed R69’s rankings again. The meagre sample and the different capture perspectives limit the comparison. The real trace remains useful for timing and order analysis.

## 31 December 2026 · R71 and R72, acceleration under load

[390 simulated judgements through R72](SOUND-ONBOARD-TRIALS.csv). R71 was an engineering comparison. R72 passed 242 focused regressions. The two new blind listeners in R72 heard the scenes in shuffled order and opposite presentation within each pair, with at most 0.000357 LU difference. The null pairs were tied within each listener at 4.0 / 3.5 and 5.0 / 4.0. Excluding repeats and nulls, 34 comparisons with PR 243 gave R72 6.09 / 5.19 against 5.68 / 5.18. Six comparisons at matching controls gave R72 6.25 / 5.58 against 8.08 / 6.42 for the actual onboard. Confidence in absolute scores and small differences remains low.

- **P1, regression in the pull.** The bright metal rush masked load changes for both listeners. Flat out, 5.25 / 4.50 against 8.00 / 6.00 for the reference and 6.50 / 5.50 for PR 243. The narrow eleventh crank order became too prominent. It stands out in the measured seventh-gear run on approach but does not carry the whole acceleration. Back off the sustained resonance and check how much of it comes from the cover and inlet. Retest long pulls and lift separately.
- **P1, broken illusion on launch.** The longer sequence scored 5.00 / 4.50 against 6.25 / 5.25 on PR 243. Each torque break repeats a similar vowel. Track the two shafts through a change, let the casing react to the load and ratio change, keep the mechanical contact short and check its relation to the gear event. Compare the isolated and fully mixed versions on the same telemetry.
- **P2, preserve the quieter improvements.** Both listeners' reports of a vocal release and cyclic idle mapped to PR 243. Idle scored 6.50 / 5.50 against 5.50 / 4.00, box taps 6.25 / 5.00 against 4.50 / 5.00. Retain the quiet valve and pressure responses while listening from the grid, apron and box. Compare decay direction and length from the same throttle input.

Do not promote this version. Keep the live launch as a control and the [new gearbox studies](SOUND-GENERATION.md) separate from production content.

## 31 December 2026 · R73 and R74, gearbox load

Two new simulated listeners each heard 23 masked pairs in opposite orders. Both gave the identical-file comparison equal scores. See the [436 trial records](SOUND-ONBOARD-TRIALS.csv) for repeats and positions. The largest loudness difference was below 0.0004 LU. These are diagnostic scores from two listeners. They cannot establish a population preference.

| Comparison | R74 realism / place | Control realism / place | Distinct listener and scene combinations |
|---|---:|---:|---:|
| Live PR 243 | 5.30 / 4.82 | 5.36 / 5.13 | 34 |
| Australian 2026 recording | 5.23 / 5.30 | 7.28 / 6.12 | 6 |
| Launch against live | 4.80 / 4.30 | 5.60 / 4.80 | 2 |

The launch is still the first repair. Hear the four changes at 7.18, 7.97, 8.92 and 10.27 seconds. Both listeners heard edits in the pull. At the second engagement the recorded crank has already fallen from 6,952 to 5,627 kernel rpm over four frames. The live rear shaft data is valid. Pitch interpolation for missing telemetry cannot repair that cut. Compare twenty millisecond windows around the engagement instead. The dry worklet fell about 22 dB. The auxiliary path used to cover most of that drop. R73 made that path lose about 11 dB too. Keep a lower mechanical order tied to the turning shaft, let the high combustion orders recede separately and use the smaller ratio change to vary the return.

The listeners associated a vocal release with the previous version. On the revision the harshness was more metallic. Reduce the steady upper rasp while retaining short valve and load details. At idle the new sound was diffuse, especially from the apron and box. Compare the first wall return and driver position at fixed throttle. Check the road and helmet apart from the engine. R74 lowered the steady pavement band from about −20 to −27 dBFS in a fast dry sample. That change alone did little for the shift. Both versions passed 242 focused tests. The broader R74 run passed 451 tests across 16 suites. Keep this experiment off production.

## 31 December 2026 · Idle pressure, repeated blips and shifts under load

Two new blind panels compared candidates against the released PR 243 build and the synchronized Australian onboard reference. The four listeners were independent simulated critics. These scores describe listening trials, not an audience survey. Each listener heard 23 pairs in a different order. The second listener heard the sources on the opposite sides of each original comparison. Each list included two reversed repeats and an identical-source control. Excluding repeats and controls leaves 34 judgments against PR 243 and six against the reference per candidate. See [all raw scores](SOUND-ONBOARD-TRIALS.csv).

| Revision | Comparison | Candidate realism | Candidate place | Comparison realism | Comparison place |
|---|---|---:|---:|---:|---:|
| R76 | PR 243 | 5.341 | 5.221 | 5.406 | 5.171 |
| R76 | AU26 | 4.883 | 4.683 | 6.933 | 6.133 |
| R87 | PR 243 | 4.971 | 4.250 | 5.471 | 4.544 |
| R87 | AU26 | 4.083 | 3.250 | 7.500 | 6.750 |

R87 improved some stationary scenes. The pit idle averaged 5.5/5.0 against 5.0/3.5, and the short taps scored 5.5/5.0 against 5.0/3.75. Each pair is realism then place. Hard acceleration fell to 4.5/3.5 against 6.75/6.0. Launch fell to 4.25/3.0 against 6.5/5.5. The upshift sequence against PR 243 scored 4.0/3.0 against 6.0/5.5. Maximum within-pair level differences were below 0.001 LU. Do not ship R87.

### Listening notes and next changes

- The high note held the same bright, nasal colour on both sides of a shift. Listen to R87 listener Y, T13 A, then T05 B at high load. Keep the last released high-load voice as the control. Vary pressure at the inlet independently of the gear teeth. At a cut, preserve the rotating rear assembly while reducing the level of the engaged teeth.
- The lower note changed into a sustained vowel on release in the control. Compare T04 B at 1 and 3 seconds with T12 A around 0.6, 1.4, 2.7 and 5 seconds. Give coast and free revs different physical inputs. Keep the air and road sound continuous through pedal changes. Compare the timing and depth of the cuts against synchronized telemetry.
- Give successive stationary jabs a shared pressure history. Store the remaining pressure after the pedal closes. Keep a strong early intake sound on a fresh jab and let the wall return depend on load and the distance to the current surface. Check one open pit, one covered bay and a moving car on the same pedal schedule.
- R88 and R89 explored a softer cover and returning load. Both still have an intrusive high register. R90 and R91 recover the earlier full-load voice. R91 separates the driven pair from the rear axle. The first 1.3 seconds of the acceleration comparison are still too dark. The median 1.5–2.2 kHz band is about 9 dB farther down relative to whole-clip power than in the measured reference. The 120–250 Hz band is about 8 dB higher. These figures are relative spectral differences, not EQ instructions for every camera.

The AU26 audio remains outside the repository and the game. Only timing and spectrum measurements informed the experiments. No generated study is used as an in-game sample. Performance, a fresh blind comparison and native listening on the target hardware are still required before a new release.

## January 2027 · Grid, garage and the throttle return

**Codex 004, S1/S2/S4, D08.1–5 and D08.5b, D13.1, D16.1, D20.1, D23.1, D29.1, B/F/J, K03.** The controls used in R100 and R101 had stale rotor ticks and an incorrect listener direction. They also missed the distinction between a starting grid and regular asphalt. The table preserves those historical scores. Only R102 and later use the corrected probes. The comparison labelled R1243 is a new rendering of the live PR 243 sound with corrected inputs. R108, R118, R125, R134, R136, R141, R276 and R1291 are development controls. R1282 is the deployed PR 282 sound, unchanged in PR 283. R1291 is the audio in 6f7a5196.

Each round uses two fresh simulated listeners. They hear the same scenes in independently shuffled orders. The new version alternates sides between listeners. Each listener hears 17 game pairs, three comparisons with the 2026 Australian onboard above, one identical pair and two reversed repeats. The identical pair and repeats stay in the [raw scores](SOUND-ONBOARD-TRIALS.csv) and are excluded from both means. The paired comparisons are more informative than a score difference between panels. The listeners can disagree even on a pair of identical clips.

Each score pair is realism / place on a ten-point scale. W, T and L count the 17 scene means on realism, before rounding. The last two columns use only the three real-reference comparisons in each round. They use a matched mono perspective. No reference audio entered the sound engine.

| Round | Game control | New | Control | W / T / L | New against onboard | Onboard |
|---|---|---|---|---|---|---|
| R95 | PR243 | 5.891 / 5.156 | 5.962 / 5.335 | 9 / 1 / 7 | 5.850 / 5.817 | 7.650 / 6.750 |
| R99 | PR243 | 6.612 / 6.356 | 6.832 / 6.850 | 6 / 0 / 11 | 6.367 / 6.550 | 7.100 / 6.333 |
| R100 | PR243 | 6.715 / 6.024 | 6.609 / 6.318 | 6 / 11 / 0 | 6.783 / 6.533 | 6.800 / 7.300 |
| R101 | PR243 | 6.576 / 5.756 | 6.462 / 6.018 | 3 / 14 / 0 | 6.783 / 6.533 | 5.317 / 4.800 |
| R102 | R1243 | 5.324 / 5.338 | 5.962 / 6.038 | 1 / 1 / 15 | 6.533 / 6.650 | 7.817 / 7.467 |
| R103 | R1243 | 4.191 / 3.868 | 5.515 / 5.162 | 0 / 0 / 17 | 5.333 / 5.167 | 6.500 / 5.833 |
| R104 | R1243 | 6.506 / 6.288 | 6.153 / 6.026 | 10 / 7 / 0 | 6.817 / 6.700 | 8.200 / 7.533 |
| R105 | R1243 | 6.541 / 5.994 | 6.091 / 5.744 | 9 / 7 / 1 | 6.650 / 6.200 | 8.317 / 7.650 |
| R106 | R1243 | 6.462 / 6.071 | 5.568 / 5.168 | 13 / 4 / 0 | 5.633 / 5.600 | 7.917 / 7.017 |
| R107 | R1243 | 6.429 / 6.018 | 6.221 / 6.053 | 6 / 1 / 10 | 6.833 / 6.533 | 8.267 / 7.600 |
| R108 | R1243 | 7.729 / 7.338 | 6.979 / 6.768 | 17 / 0 / 0 | 7.883 / 7.733 | 7.867 / 7.483 |
| R109 | R1243 | 5.985 / 5.491 | 5.803 / 5.391 | 11 / 0 / 6 | 6.133 / 5.933 | 7.367 / 6.800 |
| R110 | R1243 | 7.297 / 6.632 | 6.291 / 5.756 | 10 / 7 / 0 | 6.900 / 6.400 | 6.600 / 5.700 |
| R111 | R1243 | 7.426 / 6.971 | 6.518 / 6.229 | 10 / 7 / 0 | 7.400 / 7.233 | 6.900 / 6.100 |
| R112 | R1243 | 7.144 / 6.835 | 7.050 / 7.006 | 8 / 0 / 9 | 7.200 / 7.317 | 7.750 / 7.300 |
| R113 | R108 | 6.994 / 6.721 | 7.000 / 6.691 | 3 / 11 / 3 | 7.400 / 7.267 | 6.933 / 6.467 |
| R114 | R1243 | 7.782 / 7.409 | 7.365 / 7.194 | 12 / 2 / 3 | 8.133 / 7.933 | 8.217 / 7.650 |
| R115 | R108 | 6.962 / 6.756 | 6.932 / 6.756 | 2 / 14 / 1 | 7.917 / 7.817 | 7.233 / 6.850 |
| R116 | R1291 | 7.241 / 6.918 | 7.235 / 6.915 | 2 / 15 / 0 | 7.217 / 7.133 | 7.900 / 7.417 |
| R117 | R1291 | 7.582 / 7.303 | 7.582 / 7.303 | 0 / 17 / 0 | 7.700 / 7.467 | 7.817 / 7.167 |
| R118 | R1291 | 7.326 / 6.829 | 7.215 / 6.765 | 7 / 10 / 0 | 6.750 / 6.700 | 8.467 / 8.000 |
| R119 | R1291 | 7.524 / 6.944 | 7.476 / 6.938 | 6 / 10 / 1 | 7.767 / 7.233 | 7.583 / 6.983 |
| R120 | R118 | 7.691 / 7.647 | 7.715 / 7.659 | 0 / 14 / 3 | 7.750 / 7.833 | 8.400 / 7.950 |
| R121 | R1243 | 7.171 / 6.815 | 6.379 / 6.021 | 11 / 0 / 6 | 6.617 / 6.333 | 7.750 / 7.150 |
| R122 | R1291 | 6.891 / 6.294 | 7.271 / 6.894 | 0 / 7 / 10 | 7.150 / 6.917 | 7.650 / 6.867 |
| R123 | R1243 | 7.165 / 6.535 | 6.162 / 5.926 | 10 / 7 / 0 | 6.833 / 6.617 | 6.517 / 6.183 |
| R124 | R1291 | 7.988 / 7.697 | 7.959 / 7.644 | 3 / 12 / 2 | 7.767 / 7.667 | 7.450 / 6.800 |
| R125 | R1291 | 7.221 / 6.897 | 7.050 / 6.571 | 7 / 10 / 0 | 7.383 / 7.317 | 8.083 / 7.450 |
| R126 | R118 | 7.271 / 7.029 | 7.271 / 7.029 | 0 / 17 / 0 | 7.150 / 7.050 | 7.850 / 7.467 |
| R127 | R1291 | 6.618 / 5.915 | 6.706 / 6.171 | 1 / 10 / 6 | 6.233 / 5.733 | 6.950 / 6.017 |
| R128 | R125 | 7.494 / 7.165 | 7.626 / 7.350 | 0 / 10 / 7 | 7.200 / 7.200 | 7.283 / 6.783 |
| R129 | R125 | 7.485 / 7.156 | 7.359 / 7.065 | 7 / 10 / 0 | 6.717 / 6.567 | 8.167 / 7.567 |
| R130 | R118 | 7.226 / 6.735 | 7.126 / 6.688 | 7 / 8 / 2 | 7.333 / 6.950 | 7.467 / 7.050 |
| R131 | R1243 | 7.100 / 6.906 | 6.676 / 6.712 | 12 / 1 / 4 | 6.317 / 6.183 | 8.117 / 7.667 |
| R135 | R134 | 7.394 / 7.129 | 7.400 / 7.150 | 1 / 13 / 3 | 7.183 / 7.067 | 7.833 / 7.367 |
| R140 | R136 | 7.547 / 7.200 | 7.609 / 7.238 | 0 / 10 / 7 | 7.167 / 7.050 | 7.733 / 7.350 |
| R141 | R136 | 7.379 / 7.147 | 7.353 / 7.124 | 4 / 12 / 1 | 6.617 / 6.533 | 7.133 / 6.817 |
| R144 | R141 | 6.753 / 6.344 | 6.753 / 6.344 | 0 / 17 / 0 | 6.083 / 5.667 | 8.100 / 7.517 |
| R145 | R276 | 6.397 / 6.250 | 5.735 / 5.456 | 13 / 3 / 1 | 5.833 / 5.833 | 7.583 / 6.750 |
| R148 | R145 | 7.421 / 6.906 | 7.421 / 6.906 | 0 / 17 / 0 | 7.300 / 7.067 | 7.167 / 6.433 |
| R150 | R149 | 7.871 / 7.465 | 7.871 / 7.465 | 3 / 9 / 5 | 8.283 / 7.917 | 7.050 / 6.600 |
| R152 | R151 | 7.268 / 6.853 | 7.268 / 6.853 | 0 / 17 / 0 | 7.483 / 7.467 | 7.150 / 6.617 |
| R156 | R151 | 6.994 / 6.735 | 6.994 / 6.735 | 0 / 17 / 0 | 6.433 / 6.350 | 7.367 / 6.867 |
| R161 | R151 | 6.568 / 6.329 | 6.568 / 6.329 | 0 / 17 / 0 | 6.083 / 6.000 | 7.750 / 7.117 |
| R164 | R161 | 7.415 / 7.282 | 7.415 / 7.282 | 0 / 17 / 0 | 7.150 / 7.167 | 7.483 / 6.683 |
| R169 | R1282 | 7.841 / 7.618 | 7.838 / 7.609 | 1 / 16 / 0 | 7.483 / 7.133 | 8.400 / 7.817 |

Across the corrected trials the maximum difference within a loudness-matched pair was 0.000368 LU. From R95 through R169 the mean absolute realism difference on 92 identical pairs was 0.00 points. Reversing 184 pairs changed the realism margin by 0.01 points on average in absolute terms. Treat changes of only a few hundredths as inconclusive. These results cannot certify localization, headset comfort or a 10/10 result for a human listener.

### Decisions and retests

- R100 and R101 improved the average realism comparison slightly but lost place. In R102 and R103 the upper rattle was too strong. R104 restored a firing engine on the grid. R105 still lost depth on a restart.
- R106 kept the crank turning on a lift. R107 lost ten scenes. R108 won 17 comparisons but the upper tone could stick through a cut. Raising that line further in R109 made it sound like a siren.
- R110 carries the low-speed change into the branch. The ten affected comparisons improved on realism. The other seven tied. In R111 the advantage over its own control narrowed. R112 lost nine scenes. R113 split the vote against R108.
- R114 made the loaded engine easier to follow on a straight. The two listeners still heard the nasal return around 1.4 and 3.4 seconds and a broad rushing layer that covered the pitch. R115 had 14 ties against R108. The lower case did not respond enough to the release.
- R116 changed pressure and vibration under a short tap. Only two small improvements survived, with fifteen ties. Preserve the attack and shorten the time the return competes with the next tap.
- R117 tied the control on all 17 game scenes. In the stationary pair the return pulses near 0.7 and 2.8 s sounded alike. On the straight a steady, bright line covered the second catch around 3.6 s. Test for two distinct changes and the moment the power returns, at fixed road noise.
- R118 made seven scenes more convincing than 6f7a5196. It put a case resonance into the high gears. R119 softened it and lost the launch. R120 won none of the comparisons against R118 and lost three. R121 won 11 but lost six against the earlier release. Keep the rotational weight, reduce the sustained whistle and require listeners to mark gear changes before hearing their times.
- R122 lost ten to the branch and won none. A rough valve attack covered the room sound. R123 won ten against the earlier release, a different control. This does not establish an improvement over the branch. Retest with the same clock and location.
- R124 retained the short rev, with three small wins, twelve ties and two losses. R125 gave seven wins and ten ties against the branch. Listeners heard a longer, warmer answer from the garage around the second tap near 2.7 seconds, but also a hiss that could pass for spray. Medium priority. Shorten inlet flow relative to body vibration. Compare a single tap with one after a long pull. Include both the apron and the pit box and ask where the reflection came from.
- R126 added a loaded case path to R118 and softened the wind. All 17 scenes tied. Both listeners heard two likely upshifts in the real comparison but neither reliably identified the two game changes. The high line hid the power interruption. High priority for timing shifts without looking at the dash. Separate the gears by the part of the casing they excite, then check shift counts in mono, stereo and traffic. The trace changes near 2.32 and 3.49 seconds in the exit comparison. The telemetry spacing limits the precision of any reference timing.
- R127 lost six of 17 against 6f7a5196. R128 and R129 changed the air after a rev. The truncated return in R128 lost seven to R125. R129 kept more weight in the reflected note while the hiss decayed faster. It gained seven against R125 in that panel. At 1.7 and 3 seconds in the garage, the air still sounded like a replay to one listener. Check different combinations of long and short taps.
- R130 changed the casing bands with engagement. Seven wins and two losses against R118. In the exit one listener heard two likely changes around 2.5 and 4.0 seconds. Both listeners heard the whine interrupt the sense of torque. R131 won twelve against the earlier PR 243 render but lost four. The launch was stronger. Flat running lost realism and place. Compare one change to the gear path at a time and retain the surface under acceleration.
- R132 to R134 joined the approved R125 and R118 trials. R134 follows R125 near rest and R118 as speed and revs rise. It keeps the previous upper-gear attenuation, camera separation, and a synthetic dry road when the recordings have not loaded. The first five regression failures included that fallback, the downshift with unknown ratios and the first cut. All 406 focused tests passed at 8ba6ddfb. The repeated garage rev differed from R125 by at most one 16-bit step in the 7.9 s excerpt. On the two Melbourne excerpts the upper-gear correction left a residual 35.7 and 37.5 dB below the reference signal. The largest mean-square level change in the five excerpts was 0.01 dB.
- R135 repeated the R129 change against R134. Only one mean realism advantage, three losses and thirteen ties. Both critics heard instances of air separating from the engine. The advantage did not repeat. Keep the approved R125 shape. At full throttle Chrome reported −14.54 LUFS on R134, outside the required −18.5 to −15. R136 reduced the steady auxiliary case contribution. The identical 2.5 s probe measured −15.22 LUFS.
- R140 varied the relative strength of the case bands with gear and pulled back the rush at speed. It lost seven realism comparisons and tied ten against R136. Neither listener reliably identified the rising gear sequence. Both heard a sustained whine cover the motor, especially around re-engagement. Keep R136. Compare the timing of the next trial with gear telemetry. Keep a low mechanical bed during lift, change whine with transmitted torque and listen for an audible catch without exaggerating every cut.
- R136 also cleared the full local browser regression. Full throttle measured −16.33 LUFS in chase, −15.22 in cockpit, −15.15 in T-cam and −15.26 in bumper. Score and incident silence passed across 17 transitions at both sample rates. The loudness checks do not establish realism.
- R141 redistributed the strongest gearcase modes towards the sixth, ninth and fifteenth camshaft orders. Against R136 it won four comparisons, tied twelve and lost one. The judges disagreed on the Melbourne acceleration. One heard two likely changes at about 2.2 and 3.5 seconds. The other heard a possible extra change at 2.9. The supplied frame sequence selects at 2.32 and 3.49 in this cut. The second fall in measured RPM occurs before the selection flag. Judge torque and re-engagement independently of pitch. The gallery contains no gear change and remains a useful control for invented changes.
- R142 increased the auxiliary level as well. The sixteenth and higher orders no longer dominated, but the sixth remained too steady. Hold this version. Try a touch of load on the case as the first cylinders fire again. Keep the rotating vibration under the cut and avoid a second thump when the gear flag follows late.
- The [loading check](../worker/test/load-meter.test.js) caught an obsolete module preload for the separated crash processor. Fixed in 2dcfe1fd with the 34 loading and sound-module tests green locally. The initial branch also contained a repeated keyword in the Python lap tool. Removed it and generated three dry 600-frame traces from Spain, Monaco and Austria. All frames had matching rotor and state stamps. These are diagnostic resamplings. They cannot give the exact duration of a torque cut.
- R144 softened the intake and upper case during the ignition cut and fed a brief load into the lower casing on recovery. All 17 game pairs tied on the two listeners’ mean realism and place scores. One heard three likely changes on launch and the other heard four. Both could hear the rev drop more readily than the return of drive. I kept R141. For a follow-up, measure gear engagement separately from pitch, vary the motor and case recovery with ratio and load and leave a continuous contact bed. Retest with a free rev, a lift without a shift and a driven gear change.
- R141 on the release branch (5830494b) passed 406 unit checks, but measured −14.90 LUFS at full load and put the loudest trackside window 18 m after closest approach. R145 cuts the sustained contribution to the cabin. That alone brought the cockpit to −15.23 LUFS. Changing the distance filter alone still left the pass 18 m late. Reducing the full-level region of the trackside microphone from 12 m to 10 m placed the peak 10 m after closest approach, then 18.19 dB lower at 230 m. This last change in 80f38d1a affects the TV listener only, after the cockpit renders. Original thresholds retained.
- **R145 vs R276**. R276 denotes a fresh control render of [PR 276](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/276) at bd83f170 with the identical drive script. Two new simulated listeners with reversed sides favored R145 for realism on 13 of 17 game scenes by average score. Three tied and one lost. Largest gains for garage taps (+2 realism, +2.5 place), garage idle and the starting grid. The power excerpt lost .25 on both axes. Neither listener could consistently separate the return of torque from the pitch change on acceleration. In T19 the second listener heard pitch and return around 2.15/2.4 s and 3.4/3.6 s, then a less certain ripple around 5.2. The first listener heard a third change. Compare counts against the exact input channel, separate short shaft recovery from the sustained sound of the road and check against lifts without a change of gear. Keep a passing car audible behind high-load firing.
- R148 tied R145 in all 17 scenes. On the launch each upshift already produced one cut. The sixth to seventh replay had three cuts for a single shift when the RPM drop led the gear reading by 152 ms. Keep the first cut and allow the delayed gear to confirm it. Verify the shaft envelope as well as counting cuts.
- R150's upper case sound split three wins, nine ties and five losses against R149. R152 tied R151 in every scene. Retain the existing high-load blend. The repeated kick needs a comparison against a lift with no shift at the same speed.
- R156 and R161 did not separate from R151 in the 17 game pairs. R164 tied R161 too. Keep R161's reduced road-bed tone. Reject the louder upper engine experiment. Check the power return after a long lift against the continuous road and wind.
- R169 combines the corrected cut, a moving road bed, quieter tonal peaks and the [wheel-arch trial](SOUND-ROAD.md). Against R1282, 16 comparisons tied and one garage idle moved just +0.05 on realism. That is too little to call a perceptible improvement. Both listeners heard some gear catches through the engine. Both identified stretches where a sustained line made the changes hard to count. Check load and timing against the moving engine order, without changing the background during the lift.


### Reproducible checks for the branch

The grid, low-speed crank and listener changes are in 8d0af11a and 7a61c282. The trailing camera correction is in 6f7a5196. An earlier pass failed the camera comparison. The ratio of the powered to the coasting engine in chase was 1.06. The television pass also peaked too late.

- The probes now advance the rotor stamp, identify the grid and pit and aim the seat in the same direction as the drive camera. An extra meter had opened the brake return before the first pedal application. The corrected probe and the unmetered render differed by at most ten signed 16-bit steps on the 13 checked stereo inputs.
- In Chrome, 44.1 and 48 kHz worklets and the 48 kHz fallback passed the level and channel checks. Locked over coasting side ratios were 3.53, 3.33 and 4.85. The mix check peaked at 0.60. Full chase, cockpit, roof and bumper were −16.49, −16.16, −15.45 and −15.66 dB respectively. The television pass peaked at 10 m and receded 18.09 dB. Preference, keyboard, incident silence and 17 score transitions passed at both sample rates.
- Local, unranked Chrome sessions checked the reported music problem. For time trial the main menu, results and return from replay showed music peaks of 0.286, 0.207 and 0.210. For the race the menu and victory page peaked at 0.369 and 0.214. The music bus was silent in 1,047 time-trial and 4,337 race driving windows. These cases passed. A blocked or interrupted media fetch, a resumed tab and the sound heard at the device remain separate checks.
- The 360-frame timing window was over budget on this PC. The main control measured 0.105 ms median and 0.415 ms p99. This branch measured 0.175 and 0.525 ms. Splitting wheel work in a temporary build measured 0.130 and 0.470 ms. Check initial rain and loose stones and repeat with the same scripts. The first compressed build grew 227 bytes against 36c53cc6. Recover that difference and measure the integration against its actual base.

The source studies and reference pages are in [the recording register](SOUND-SOURCES.md) and [the generation record](SOUND-GENERATION.md). These trials added no recording to the game. The synthesized samples are still under review.
