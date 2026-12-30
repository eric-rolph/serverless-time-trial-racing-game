# Listening notes · 30 December 2026

## What to play first

Start at a comfortable level. In the local listening room, play **Stands** with TV and then **Power** inside the car. Listen for the change of gear near 2 seconds, the cut at the top of the range and the lift at 4 seconds. Next try **Stress**. The engineer says “Hold it” before the impact. The radio must stay intelligible. Finally compare road materials at one speed, then repeat with the engine back in. Use the separate blind check for the first sign of grip loss.

The evidence is scripted Web Audio from Chrome. The car, track and HUD in the game still need their corresponding physics and cockpit updates. The listening room supplies those values. The recordings are the existing Apex project edits, including generated effects. The new synthesis and cuts do not turn them into field recordings. No outside recordings were imported.

## Source material

Compared the two local MP3 inventories by filename and SHA-256. All 406 banks match, totaling 86,950,878 bytes. All 406 hashes are distinct. The listen manifest has 1,257 unique IDs and 1,257 unique bank intervals. These checks cannot identify two differently processed versions of the same sound. There are 696 shots, 401 voice cuts, 158 loops and two sequences. The existing route manifest covers 312 event, 124 advice, 56 service, 49 radio, 35 field, 19 surface and 18 contact IDs. The remaining 644 have no direct route there. The additional wheel sprite reuses existing cuts and has its own map. Do not add its count to 613. Credits, long takes, duplicate perspectives and unmapped speech should stay opt-in or off the race path until they have a specific trigger.

## Listening references

A separate reviewer listened to public examples in mono and compared them with Apex takes. These are qualitative comparisons, with different cars, microphones, conditions and levels. Links identify the sources for listening. No rights to ship them are assumed.

| Source | What was heard and how it informed the mix |
| --- | --- |
| [2021 Turkish GP, turns 4–5](https://commons.wikimedia.org/wiki/File:Formula_1_Turkish_GP_2021_-_2.ogg) | Conversations disappear around the closest passes. Pitch rises at 29–32 s, with distinct tails over a lower pack wash. Keep a sharp Doppler peak with less high-frequency energy in the distance. External reference only. |
| [Goodwood Cosworth demonstration](https://commons.wikimedia.org/wiki/File:Red-Bull-Cosworth-STR1-2006-David-Coulthard.ogg), [Melbourne turn 11](https://freesound.org/people/Ears68/sounds/150338/), [Montréal pass](https://freesound.org/people/monkeyman535/sounds/400130/) | The PA gives way to rough rev attacks at 17–22 s in the demonstration. The Melbourne pass masks small voices by about 6 s. A lower engine bed persists under the Montréal pass. These cover placement and masking, not current onboard engine tuning. |
| [Applause building outdoors](https://commons.wikimedia.org/wiki/File:Slow_starting_applause.ogg) | Isolated hands around 2 s, many more by 5 s, then calls and whistles. Lowered initial clap density, varied timing, brought nearby voices forward. The crowd must recede for warnings. |
| [Vehicle tyre squeal](https://soundbible.com/1178-Tires-Squealing.html) | Ragged, pitched and brief. Apex's sustained lock had too much stable tone. Reduced the saturated tyre layer, kept the first bite and varied the slipping contact noise. A sliding tyre sample alone cannot identify thermal damage. |
| [Tyres on gravel](https://freesound.org/people/UnplugTheFridge/sounds/529225/), [gravel texture](https://freesound.org/people/OBXJohn/sounds/251662/) | Quiet ticks become rolling crunch over 1–6 s. Added a continuous bed with independent stones and a short carry onto asphalt. |
| [Rain and thunder](https://commons.wikimedia.org/wiki/File:Rain_and_thunder.ogg), [roof rain](https://commons.wikimedia.org/wiki/File:Rain_on_a_veranda_and_t.ogg), [wet road](https://freesound.org/people/BonnyOrbit/sounds/399822/), [spray](https://freesound.org/people/dobroide/sounds/426446/) | Rain persists through multiple thunder lobes. A diffuse wash supports sparse sharper drops. Reduced continuous wet masking and separated spray, close hits and delayed thunder. A roof is only a proxy for a halo. |
| [Turbo release](https://freesound.org/people/EwanPenman11/sounds/659544/) | Short flutter and falling hiss near 1.6 s. Keep shaft and intake audible on lift. |
| [Switch](https://soundbible.com/1705-Click2.html), [rotary action](https://freesound.org/people/kamgam/sounds/788043/), [belt](https://freesound.org/people/dobroide/sounds/315736/) | The switch has one short snap, the rotary a lighter return and the belt a scuff with multiple knocks. Cut single detents instead of playing a whole sequence. These are mechanical analogues. |

Matched modern V6 onboard audio, isolated electric deployment and regeneration, gear and differential loads, individual tyre wear and temperature, aero loads, suspension, impacts, service equipment, steering wheel hardware, drinks pump and a race harness still need corresponding authenticated recordings and synchronized telemetry. This review does not establish all-vehicle realism. Existing procedural and recorded layers remain in use.

## Review and regression protocol

The first independent review scored realism 4/10 and sense of place 3/10. The offline harness had disconnected earlier camera and radio branches and exhausted its pending click count. Preserve branches during offline scheduling, render night separately and count only controls still sounding. The next review identified all eleven events and recognized the warning. It still flagged tyre-tone dominance, the impact at 2.45 s, wet masking, a sudden lift and an indistinct grandstand. Those points drove a second pass. The TV test now positions two stands and verifies both a loaded bed and a response. Peak checks exclude sample overload in the rendered clips only.

The browser check uses real recordings with the settings controller and a minimal DOM. It exercises menu unlock, countdown, time trial, race victory, restart, return, mute and wake. The score harness covers pause, red flags, replay, retirement and credits at 44.1 and 48 kHz. One initial offline worklet run returned zero on the menu. Two subsequent runs passed. Retest cold worklet startup on target browsers. The live settings test and simulated game inputs do not replace complete end-to-end races.

The result cue is a one-shot, with the frozen player's motor muted. The finish film keeps car movement. A failed track uses a bounded fallback for results. Music is off under lights, live driving, technical replay and serious incidents. Replay music remains opt-in. The freely repeating time-trial mode already returns before classification. A genuine timed finish is required to hear the cue.

See SOUND-INPUTS.md for the test commands, blind trial design and open acceptance gates. Keep human scores separate from software checks.


## Blind comparison

An independent model listener heard randomly labelled pairs. Scores out of ten reflect that listener alone. Clips were rendered at game levels. They were not loudness matched. Natural dynamics and different inputs confound some comparisons.

| Clip | Earlier | Revised | Finding |
| --- | --- | --- | --- |
| Power | 5 | 4 | Clear shift but a new stutter before lift. Restored continuous intake during the limiter and kept the short interruption only for actual shifts. |
| TV pass and crowd | 5 | 5 | Speed read clearly but the stand disappeared. Added a local TV stand trim and a longer post-pass check. |
| Stress | 4 | 5 | Impact tail eased. Engine remained masked. Reduced wet noise further in cockpit and lifted pipe presence in rain. |
| Tyres | 4 | 5 | Lock was less piercing. Rechecked the short attacks and eased extra tearing. |
| Surfaces | 4 | 5 | Kerbs gained weight. Identification by ear remains open. |
| Controls | 5 | 6 | The radio switch sounded more mechanical. |
| Cameras | 4 | 5 | Chase was less abrasive. Added exhaust support at slow replay rates. |
| Weather | 5 | 6 | Individual drops emerged. The scripted drying step still cut too quickly, so the demonstration now tapers the falling rain while water persists. |
| Night | 4 | 4 | Incomparable source movements. The quieter preset is independent of track time of day. |
| Early grip | 5 | 5 | Lateral timing was clearer than axle identity. |

No perfect score or release approval was obtained. The revisions after this comparison require a fresh listen. The 40-trial file passed a browser check for unique conditions, playback, input and progression. No synthetic answers are counted as human evidence.

## Follow-up on eleven renders

The next independent review heard the shift without the pre-lift stutter and recognized spectators during the pass. Realism 5/10, setting 6/10. TV pass 7, terrace 6, power 6, controls 6, weather 6, surfaces 5, tyre states 5, cameras 5, early grip 5 and stress 4. The listener withheld a night score without equal input. Stress still sounds explosive and masks some motor detail, and slide and lock still sound tonal. The 11 renders peaked at or below 0.737 full scale. This is sample headroom, not a rating of perceptual balance. The next decision needs matched recordings, a physical stereo check, comparable compressor inputs and complete laps.
