# Apex audio 004 • Field recording review

**Release candidate `6a8b8fe` on `codex/sound-004` from `64c2ba6`.** The fourth blind critic scored the 13 game scenes **6.69/10 for realism** and **6.85/10 for sense of place**. The new mix won 12 comparisons with the previous game and tied the wet-impact mix. Across seven reference pairs the game averaged 6.79 versus 7.64 for field recordings. User listening and physical stereo verification are open.

## What changed

The Web Audio engine combines existing synthesis with 19 CC0 field recordings. The looped V6 changes pitch with the car. To preserve its mechanical texture, the bank builder tracks the rising engine order of a hillclimb launch and removes that pitch ramp before playback. A separate edit reduces tonal peaks. The simulation supplies revs, load, shift, overrun, replay and relative speed. A 12,000 rpm six-cylinder four-stroke has 600 firing events per second. That is a test input and a calculated firing rate. The reference car has no synchronized RPM or throttle trace.

The four contacts retain their own pan and load. Abrasion, intermittent braking squeak, chassis vibration, carried stones, plate edges and rotating tyre damage use different cues. The front and rear use different timbres. The 20 surface presets use a combination of recorded textures and procedural contact sounds. Several share recordings. Collision severity now produces a brief engine dip with a shorter secondary metal response. A recorded visor latch and rotary detent supplement the existing wheel and cockpit bank.

Rain on the car, standing water, spray and delayed thunder have independent controls. A nearby audience reaction now spreads between individual claps, a whistle and a more distant group. The crowd yields to incident hush and the intercom. Music follows the existing scene score. The field voices stop when classification or a menu replaces driving. Finish footage can retain its results music.

[Source ledger, including the limits of the comparisons](SOUND-SOURCES.md) · [Input contract](SOUND-INPUTS.md)

## Blind review

Each round used a fresh automated listener. A and B were independently randomized for every row. A key was held out until the reviewer had reported scores. Stereo clips were cut to the same duration, independently matched to −21 integrated LUFS with a 260 ms meter block, then attenuated together if either would peak over 0.889. Reviewers scored audible realism and place on a 10-point scale. These are subjective judgments. Differences across critics can reflect different scales. Compare each candidate with the control heard by the same critic.

For the 13 scenes the control is the preceding audio version in the base game, rendered with the same inputs. For R1–R7 the control is a real recording. The field comparisons are approximate in perspective, car, speed and load. Some of the same original recordings supply game layers. No frame-synchronized modern hybrid onboard and trackside reference was available. Night is a quieter playback preset, not a different time of day.

### Revisions and listening notes

1. **`d5fdc62`** added optional bank playback. The reviewer heard the new visor latch at 4.8 s and improved depth in the storm. The sharp squeak at 3.3–4.9 s of the skid pair became a whistle. Stress had a metallic splash after the hit. The first regression run also caught insufficient engine attenuation for a severe steel strike.
2. **`9c975b4`** shortened the metal response, restored a brief dip, broke up the squeak and added a less tonal engine layer, shift contact, turbo release and a staggered crowd. The second reviewer heard more weight after the camera change at 4 s and clearer machinery under the collision at 2.6 s. The tyre condition sequence still sounded too uniform. The trackside sweep sounded thin around 3–4 s. The reviewer used 24 kHz playback, primarily mono. Stereo placement and detection by a driver remain unverified.
3. **`9eb7c1e`** added a load-sensitive low-pass on the engine roughness, more body through the pass, wheel-rate tyre disturbance, individual stone rebounds, variable rain and a single decoded motor layer in light mode. Targeted tests passed after restoring the intake order between cameras and guarding the metal hit when the bank is absent.
4. **`6a8b8fe`** flattened the volume swell baked into the passing tyre take, extended the abrasion loop and adjusted shift, exhaust recession, rain, pavement edge, applause and whistle decay. Both final reviewers used 24 kHz mono previews. All 80 stereo comparison pairs matched within 0.001 LU before preview conversion.

### Recorded marks

Each entry gives **Apex / control** after revealing the anonymous key. The two numbers are separate scores out of ten. Scene and field means are simple unweighted averages. A different listener assessed each round.

**Control from the preceding game version**

| Comparison | Round 1 | Round 2 | Round 3 | Round 4 |
| --- | ---: | ---: | ---: | ---: |
| Power | 4.5 / 4.5 | 6 / 5 | 6.5 / 5.5 | 6.75 / 6 |
| Camera changes | 5.5 / 5 | 6.5 / 5.5 | 7 / 5.5 | 7.25 / 6 |
| Wet impact and radio | 5 / 5.5 | 7 / 6 | 5.75 / 5.25 | 5.5 / 5.5 |
| Quiet listening | 4.5 / 4.5 | 6 / 5 | 6.5 / 5.75 | 6.75 / 6 |
| Loose surfaces | 6.5 / 5.5 | 6.5 / 5.5 | 6.75 / 5.75 | 7 / 5.75 |
| Early grip | 5.5 / 5 | 6 / 5.5 | 6.5 / 6 | 6.25 / 5.5 |
| Grid, cobbles and metal | 5.5 / 4.5 | 6 / 4.5 | 5.5 / 4.75 | 6.25 / 4 |
| Slide, lock and spin | 4 / 6 | 6.5 / 5.5 | 5.5 / 5.75 | 6.75 / 6.25 |
| Stands alone | 7 / 7 | 7.5 / 7 | 7.25 / 7.5 | 7.75 / 7.25 |
| Heavy rain through drying | 7.5 / 6.5 | 7.5 / 6.5 | 8 / 7 | 7.75 / 6.5 |
| Controls | 7 / 5.5 | 7 / 6 | 7 / 6.25 | 6 / 5.25 |
| TV pass | 4.5 / 4.5 | 6.5 / 5.5 | 7.25 / 5.5 | 7.5 / 6.25 |
| Tyre condition | 5 / 5 | 5.5 / 5.5 | 6.5 / 6.25 | 6.5 / 5.5 |
| **Mean** | 5.54 / 5.31 | 6.50 / 5.62 | 6.62 / 5.90 | 6.77 / 5.83 |

**Control from the real recordings**

| Comparison | Round 1 | Round 2 | Round 3 | Round 4 |
| --- | ---: | ---: | ---: | ---: |
| R1 · V6 launch | 4.5 / 8.5 | 6 / 8.5 | 6.5 / 8.5 | 6.75 / 8.5 |
| R2 · Hard corner | 5.5 / 8 | 6 / 8 | 5.75 / 8 | 6.25 / 8 |
| R3 · Gravel trailer | 5 / 8 | 5.5 / 8 | 6.25 / 7.75 | 6.75 / 7.5 |
| R4 · Window rain | 5 / 7.5 | 5 / 8 | 6 / 8 | 6.5 / 7.5 |
| R5 · Stadium reaction | 7 / 8 | 7 / 8 | 7 / 8 | 7.75 / 7.75 |
| R6 · Montreal pass | 4.5 / 8.5 | 6.5 / 8.5 | 7.25 / 8.5 | 7.5 / 8.25 |
| R7 · Visor | 7 / 6 | 7 / 7 | 6.75 / 6.75 | 6 / 6 |
| **Mean** | 5.50 / 7.79 | 6.14 / 8.00 | 6.50 / 7.93 | 6.79 / 7.64 |

### Fourth reviewer’s separate ratings

| Game clip | Realism | Sense of place |
| --- | ---: | ---: |
| accel | 7 | 6.5 |
| camera | 7 | 7.5 |
| load | 5 | 6 |
| night | 7 | 6.5 |
| offtrack | 7 | 7 |
| onset | 6 | 6.5 |
| paving | 6 | 6.5 |
| skid | 7 | 6.5 |
| spectators | 7.5 | 8 |
| storm | 7.5 | 8 |
| switches | 6.5 | 5.5 |
| trackside | 7 | 8 |
| wear | 6.5 | 6.5 |

### What to listen for next

At 4.2 s in Power, the overrun still drops too abruptly. Compare a real shift under load before adjusting torque recovery. In Stress, “Hold it” remains audible but the engine sounds steady after the hit at 2.4 s. Check the recorded car response to an actual impact before adding pitch changes. In the skid pair, the repeated high note around 4.4–5.8 s still needs more irregular tearing as slip rises. In the TV pass, the engine cedes too much to the crowd after 3.4 s. Check the tail from a measured microphone position with the track acoustics enabled. The reviewer heard an isolated hiss near 3.5 s in Controls. The short visor pair and stadium reaction tied their references.

## Verification and limits

- 525 tests across 21 audio suites passed locally. Chrome decoded the four new banks from the hashed production output. The entry measured 6,183,767 bytes (2,393,816 gzip) versus 6,185,256 (2,393,886 gzip) at `64c2ba6`. This tests the bundle, not total transfer time over a cold network. No new field bank is embedded in startup. Once driving starts, the four on-demand files can add 692,004 bytes. See the source ledger for decoded sizes.
- The final 11 scripted stereo scenes peaked at 0.8204 full scale or less. The 40 grip stimuli peaked at or below 0.7386. Automated playback tests do not establish human perception.
- At 44.1 and 48 kHz the score check covered 17 states and 16 transitions. Menu, time-trial classification, victory, return to menu and re-enabling music after sleep produced music. Grid, driving, restart and the disabled setting were silent on the music bus. The test deliberately admitted an active field engine before classification and checked that it cleared.
- On revision 2, an unranked Club time trial ended valid at tick 24,841. Field layers played under real telemetry and the results score continued into finish playback. A separate eight-car session used a simulated final flag after a real start. Its victory screen played music. This was not a complete race. Both real-time sessions reached light quality under shared load. The subsequent revision retained one decoded motor voice in that mode. Its unit test passes.
- Audit B remains open. Use the blind headphone page with an actual listener. The test needs 32 events, eight clean controls, at least 26 correct sides, 24 exact wheels, five correct on each wheel, zero clean false alarms and at least 300 ms median warning lead. Check masking and mono separately. No listener results have been inferred from a browser test.
- A defensible realism sign-off still needs synchronized interior and exterior recordings with speed, RPM, throttle, gear, tyre slip, surface and stand positions. Tests can then compare the same load and distance at the same moment. No perfect listening result is claimed.

## Reproducing the comparisons

Use the shared queue and `node tools/sound-audition.mjs <directory>` in each revision. Supply a separate folder of the credited HQ previews. Run `python tools/sound-pairs.py <candidate> <baseline> <previews> <new directory>` with FFmpeg, NumPy and pyloudnorm 0.1.1. Keep the answers separate until scoring. The accompanying credit sheet identifies the R6 comparison. Procedural voices and ambience vary between renders.
