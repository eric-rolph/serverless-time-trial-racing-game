# Radio during a race

S4, S2, D08.3, D19.1, D18.1c, B.1, F.1 and K03. Integration and Steward, 28 December 2026.

## Who is talking

In **Setup → Sound**, choose **Spotter + engineer** to hear both members of the crew. The label beside each message identifies the speaker. A race control flag can come through the spotter. The engineer relays the pit wall’s orders.

| Speaker | What to listen for | Try it |
|---|---|---|
| Spotter | A higher Welsh female voice. Short calls about traffic and flags. Directional warnings come from the affected side. | Drive alongside a rival and wait for the all-clear. |
| Engineer | A lower American male voice. Starting position, pace, car condition, strategy and finish. | Ask for the gap with F3, then change a tyre-only pit order. |
| Trackside | A quieter PA in the stands, marshals and individual fans. These voices move relative to the camera. | Uncheck **Trackside voices** to keep the two crew voices and crowd cheers. |

On a standing start the engineer calls your grid position once, provided the recording is ready with at least 2.6 seconds to go. A late call stays on screen. Pause or lights out ends the briefing. A pit request during it still registers without a second voice talking over the start.

**Spotter only** keeps spoken warnings about traffic and flags. Pit holds and wheel loss still have a warning tone and a caption. **Text only** keeps captions and alert tones. **Off** silences the radio. Switching away from full radio suspends trackside speech and remembers the preference.

Apex plays edited, local recordings. The new cast uses 241 performances made with OpenAI Sound and 17 earlier library takes. No browser voice or speech service fills in missing words. When a clip is unavailable or would omit live information, read the exact caption. An urgent call can also play a tone. A late download never speaks an old message.

## Build and review

The 16 primary banks contain 57 mono takes (1,242,288 bytes). Nine optional banks contain 201 mono takes (3,036,501 bytes). All 258 clips together add 66,114 encoded bytes over the previous mix. The game loads banks on demand after interaction. The original listening library keeps its 1,257 source entries. In-game offsets for catalogue IDs refer to the current performance. The eight grid positions, 36 single-digit decimal readings and 41 temperatures from 68 to 108 °C are additional game phrases. When optional phrases are unavailable, a complete reading can use the original number tokens.

The short front-lock warning ends after “Ease off.” Its in-game caption follows the shorter take. The original library entry retains its full wording. Brake-point advice still requires an earlier braking reference.

To verify a reviewed set of masters, run `python tools/pack_cast.py MASTERS` with FFmpeg on the path. Add `--write` to rebuild. The [packer](../tools/pack_cast.py) checks source hashes, format, length, peak level and phrase coverage before writing. Keep the original WAVs and mix sheet outside the public tree. Use `node tools/advice-check.mjs` in the shared queue to exercise the actual browser decoders. Check both compact and full playback. At race speed, trigger a traffic alert just before a virtual safety car and confirm the caption and audio switch together. Repeat with blocked recordings and check the same text and speaker tag.

The earlier measurements below describe previous mixes. Use the current bank sizes and playback rules above for new checks.

## Spoken measurements and service calls

The first F3 query reads intervals from the same standings update as the text. In a five-lap race, the gap uses tenths of a second. The timing words can also report tyre temperatures, wear, pit loss and forecast position. The text keeps the opponent's name and supporting detail. A straight-mode instruction, missing recording or report over 6.8 seconds keeps the normal fallback. A late download cannot replay an old reading. An urgent warning can interrupt a report.

Four individual temperatures take priority over the axle averages when one corner is overheating. A wheel detachment can interrupt a forecast. Service calls use the real nose change, signed position at the box and release after the traffic hold. A driver who stops short or sideways should never hear an overshoot call.

The 124 optional recordings use seven banks totalling 2,111,328 bytes. With full radio enabled after interaction, the 16 kHz decoder retained 22,465,648 bytes in Chrome. The compact path retained 10,692,328 bytes across three banks with 76 cuts. Reduced data and disabled speech skip these recordings. Muting clears the cache. The pinned spotter and strategy orders have their own budget.

## At the flag

A driver who stays out after the flag hears the grandstand before the engineer. Two win recordings alternate on successive wins. Second and third share a podium call. Other finishers hear the flag acknowledged. The full mix uses four takes from the existing catalog in the 105,696-byte `finish` bank. A quiet tail with an isolated click was trimmed from the second win call. The compact mix keeps the usual caption and speech fallback.

A penalty, unsafe scene, caution, immediate skip or busy radio can suppress the congratulations. There is no delayed queue. Automatic instructions about tyres, pursuing a rival or spending battery stop at the flag. Spotter and safety calls remain available. In a controlled eight-car test a stale clean-air call after the line exposed the issue. Check a flying finish, a prompt skip, a penalty, a neutralised finish and a red flag after any changes to this path.

## Two cars within earshot

When the driver requests gaps, the caption includes both available intervals. Previously the recording could say “6.5 behind” while the text left that car out. Automatic warnings still require a threat.

A timing report gets 6.8 seconds. For example, a 5.6 second gap ahead and 6.5 behind needed 6.848 seconds of recorded speech. That left the driver with the fallback voice. The same readings now take 6.418 seconds. The 1.4 and 2.3 second pair went from 6.233 to 5.803 seconds. The much longer 24.5 and 23.7 second pair still falls back as a whole.

A click in the original “Gap ahead” take sounded like a second radio opening. The [packer](../tools/pack_advice.py) moves the start past that click without changing any bank bytes or adjacent cuts. Only a report containing both intervals skips the added 26 ms between parts of a number. The [player](../worker/public/js/advice-recordings.js) removes at most 16 ms of quiet tail at these joins after checking both channels. The pauses before the next heading and after complete readings remain. Pit loss, tyre temperatures and single intervals keep their pacing.

The simulated blind review preferred the shorter paired intervals in two rounds. It also preferred the original pit timing. The shorter report is still audibly assembled from separate words. In a follow-up cockpit mix without extra radio tones, the pit and temperature speech buffers matched the old build sample for sample. A physical listener has yet to evaluate these calls.

Run `node tools/advice-check.mjs` to check the shipped speech at both memory budgets. The [cadence tests](../worker/test/advice-recordings-cadence.test.js) exercise both channels and the start and end of each word at 16, 44.1 and 48 kHz.

## Earlier radio coverage

## What you can try

Start a five-lap race from eighth. Press F3 to ask for the interval to the driver ahead. The answer uses the current standings and the gap at the time of the question. Missing timing used to make a midfield runner sound like the leader. The director now checks the actual position. A [separate projection error](RACE-PROJECTION.md) made the same stationary grid slot jump between seven track samples. This affected both timing and how rivals saw other traffic.

Press P to choose a compound. Request a stop, change the order or cancel while the strategist is speaking. The radio cuts off a superseded order. If the stop includes repairs, the director keeps the actual job and duration in the answer. A warning from the spotter still takes priority. A damage call that had to wait gets rechecked against the car before it can play.

Only a confirmed leader in green racing, clear of traffic and out of the pits, can get the clean-air advice. The driver must be moving at least 10 m/s, more than 22 seconds into the race and over 1.8 seconds clear. The conditions must hold for three consecutive seconds. Losing the lead, slowing down, a neutralization or a nearby rival can interrupt the call.

## Seven more takes

| Source and condition | IDs in the [new bank](../worker/public/js/radio-catalog.js) |
|---|---|
| Pit wall, explicit tyre-only order | `v_strategy_box_soft`, `v_strategy_box_medium`, `v_strategy_box_hard`, `v_strategy_box_wet` |
| Pit wall, cancelled order | `v_strategy_plan_off_b` |
| Engineer, sustained lead | `v_stint_leader`, `v_stint_leader_b` |

The first audition exposed a caption problem. The strategist appeared as the engineer and the text could differ from the leader's advice. The [speaker and complete subtitle](../worker/public/js/radio-recordings.js) now follow the selected take only when playback starts. The original dynamic caption remains available if the file is missing, the player disables the voice or the browser cannot start it. Timed gaps, warnings and repair details keep their original text.

The previous [strategy packer](../tools/pack_strategy.py) compared two lossless sources against their pinned hashes and verified the MP3 bytes, frame offsets and catalog. That bank had 695,161 stereo frames, 349,056 transfer bytes and 5,561,288 decoded bytes at 48 kHz. Its SHA-256 is `d4373a5dab3f3e01ebaddfacc737ec33f6cdafcfb4769366d5dc67681f23e926`.

The 16 radio banks contain 49 takes, 2,101,347 encoded bytes and 33,254,504 bytes of stereo float samples at 48 kHz. The radio cache has a 32 MiB limit. On faster devices the decoder uses 48 kHz where available. Without that decoder the safety calls have first claim on memory. This accounting excludes decoder scratch space, channel nodes and other audio.

The [coverage audit](AUDIO-COVERAGE.md) includes the 35 trackside recordings and subsequent additions. A sustained loss of the lead uses the existing public-address recording without a second local cheer.

## How to repeat the checks

1. In `worker`, run `npx vitest run radio-recordings gap-query damage-radio rival-lockup tyre-query ai-projection`. Check cold, muted, failed playback, high sample rates, priority, absent data, alternate lines and the replacement of an active box order.
2. Against the bundled practice server, run `node tools/trackside-audio.mjs PORT fresh.json --advice` from the repository root. Use `--live` instead of the port for the weekly build. This starts real browser races, enters TV, returns to chase and verifies the F3 response against a snapshot from the input event. The order and its cancellation must update the pit plan, voice ID and caption together. The unavailable case denies the eight requested field banks and the new voice bank.
3. Repeat the cockpit, camera, incident-silence and worklet tests with `node tools/sound-regression.mjs PORT` on the unbundled practice server. Check for a heavy start, a long voice over the spotter, repeated instructions and missed tyre onset with both audio paths.

## Local evidence

At `6887a2b` the complete suite passed 3,357 checks. At `07e1bed`, the caption build passed 188 focused checks. In each of two separate Chrome audits, one per revision, the isolated event taps produced a nonzero signal for all 49 radio takes and 35 trackside takes at both 44.1 and 48 kHz. The bundled dry and wet starts at `07e1bed` stopped the initial order after 320 and 670 ms respectively. Its source was stopped in the same audio clock interval as the cancellation started. Both played the announced compound. With nine downloads denied, the instructions remained on screen, no traced source started and 45 other buffer starts were recorded.

These are automated checks and simulated listening. They do not establish a physical listener's ability to pick out a voice in a full race. The next listening test needs timed questions, interruptions and corner identification on the same playback gear. Recheck the lead-change PA call at a crossing and watch for two nearby battles producing stale passing advice.

## Heat warnings on the opening lap

The automatic call uses each wheel's temperature. Previously a hot rear pair could mean one tyre at 119.57 °C and the other at 101.61 °C. A single right rear at 111 °C could also go unmentioned.

- Above 22 m/s, wait for 1.8 continuous seconds above 108 °C in the dry or 90 °C in the wet. A marginal excursion already cooling can pass silently. Use recent temperature history over about 250 ms to keep a small fluctuation from triggering a late call. A further rise of more than 4 °C is required for a repeat on that wheel.
- Keep traffic, urgent lock and safety calls ahead of temperature advice. Reset the heat history on a tyre change. A sustained overheat followed by a cool-down must not trigger a new-set warm-up report.
- The grid briefing still leaves eight seconds of breathing room. Allow two routine calls in 45 seconds while driving. A fastest sector and clear-road reassurance share one of those slots. When encouragement and a tactical call use both, one heat warning can still play. The warning requires eight seconds of silence and starts its normal 90-second cooldown. Two tactical calls still take priority. After 0.9 seconds of continuous heat, hold the encouragement so it cannot cover the warning. The driver can still request the current readings.

### Retest

Run `worker/test/engineer-thermals.test.js` with the radio tests. In the GPU queue, use a bundled local practice session for each circuit. From the repository root, start `node tools/practice.mjs --dir dist --track assets/tracks/rot-916938/track.bin --port 0` after building the Worker. Use the printed port with `node tools/tyre-radio-check.mjs PORT rot-916938`. Repeat both commands for `rot-916937`. Keep the server and Chrome within the same reservation.

Chrome drove from pole at Club level 30 with eight cars and five laps selected. The script supplied steering and pedals, including shifts and energy use. It did not supply tyre temperatures, traffic, calls or sector times. Traffic and radio timing vary between runs.

| Dry circuit | Before | After at b0adf65 |
|---|---|---|
| 916938 | A closing rival at 12.01 s and a sector compliment at 21.27 s left no slot for a warning. Without the rival call the same compliment delayed the warning to 29.28 s. | Rival at 12.01 s and left rear at 21.57 s with 117.60 °C on the left and 100.47 °C on the right. Six spotter calls got through at 39.84–43.29 s. |
| 916937 | Sector at 22.62 s and reassurance at 30.63 s. No warning during 5.49 s of heat. | Sector at 22.62 s and right rear at 60.92 s with 93.36 °C on the left and 108.83 °C on the right. Clear-road advice followed at 68.92 s. |

A wet start from fifth on 916938 produced 13 successful recorded playback requests, including three-wide traffic, and no heat warning. These checks verify the selected voice and visible caption. Human intelligibility over the engine, advice under sustained high traffic and the effect on driving remain open.
