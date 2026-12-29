# Brake and tyre sound checks

The cockpit receives a continuous contact sound from each loaded wheel. A recorded attack may be present as well. Use a fresh playback from the same tick and separate the signals before changing their levels.

## Reproduction

Use the stock AR-01, kernel 7729201e and the test oval in [car_table.mjs](../tools/car_table.mjs). Keep both channels. Begin at the speed in the table, hold 25% throttle for 0.95 seconds, then release. Start braking at one second. Ramp to the commanded pedal over 125 ms, hold through 1.875 seconds and release over 225 ms. For the trail case ramp normalized steer from zero to +0.12 over 0.775–0.950 seconds and back to zero over 1.200–1.450 seconds. Observe rotors and wheel contacts at 400 Hz. Sample the cockpit every eight ticks.

| Surface and target | What to check |
|---|---|
| Dry 53 m/s at 40%, wet 46 m/s at 31% | Rolling controls. No lock or new recorded lock attack. |
| Dry 57 m/s at 86% | Peak loaded braking slip about .089. No full lock. Listen for the 5→4 shift at 1.82 s separately from the preceding front scrub. |
| Dry 54 m/s at 94%, steering | Left then right front. The measured full locks lasted 290 and 131 ticks. Attack clips at 1.18 and 1.58 s. Repeat with and without intercom and rivals. |
| Wet 49 m/s at 90%, wet 40 m/s at 92% with −0.10 steer | Dual front lock and staggered wet approach. Keep steering spray, warning, lock and release distinct. |
| Dry 74 m/s or wet 48 m/s, handbrake only | Hold for .44 or .52 s at zero service pressure. Repeat after nine seconds off the service pedal. The rear caliper should wake on loaded lock even after cooling. |

Use matched clean, muted and unavailable-bank controls. Compare 44.1 and 48 kHz. Check individual warnings with ABS on and off before judging overall level. A transient can be too prominent even if the final limiter has headroom.

## What the regression checks protect

- [Audio graph tests](../worker/test/audio.test.js) cover contact order, a cold handbrake, airborne and coasting wheels, radio start during an existing slide and a new warning over two locked wheels. The first wheel keeps the full intercom compensation. Multiple sustained locks yield to speech until a new warning begins.
- [Tyre signal checks](../worker/test/tyre-phase.test.js) cover clock rate, relative hop energy and the order of short rolling, warning and lock peaks. The fixtures use normalized snapshots and direct filter probes. They are mix regressions, not acoustic measurements from a physical car.
- Keep masked listening and the waveform detector separate. Use the [scorecard](../APEX-QUALITY-SCORECARD.md) B protocol with consent and calibrated physical playback. Retest wetness, single-corner warnings, mono compatibility and real shifts with a driver. The scripted results below cannot verify that a listener can identify the affected wheel.

## Local review on 29 December 2026

On f026f6e both shear paths advanced one shared filter twice per sample through a loaded lock. Separate state restores one update per input sample. A 48 kHz front probe had advanced its nominal 820 Hz shear oscillator at 1,454 cycles/s. The second path now advances its own oscillator. There are four additional filter histories and no new assets, requests or audio graph nodes.

Offline Chrome recordings used scripted controls, a warm bank, a simulated cockpit, two nearby rivals and the final-lap engineer. The dry 86% control and the staggered locks sounded like impacts. Removing recorded brake attacks alone changed measured full-mix RMS by at most 0.02 dB across the selected rough windows. Removing synthetic rolling scrub cleared the false impact on the straight. For the staggered case the second patch warning peaked near 1.51 s, before its recorded lock chirp. The response now reduces the extra rolling reinforcement under braking and brings in continuous friction as the tyre lets go. Wheel telemetry, event placement, radio voices and the engine source are unchanged.

In a randomized five-pair comparison against 2a4d9cd at matched −20.45 dBFS stereo RMS, an independent simulated reviewer favored an intermediate version on the dry straight and both dry trail cases, with and without competing audio. The other two cases tied, including one slight preference if forced. Both trail attacks still had sharp edges. The real downshift remained audible. This comparison used rendered files and no human listeners.

That intermediate version reduced both bands of rolling scrub at all four wheels. In a masked 43 and 66 m/s test, the waveform detector identified the right side but the wrong axle on two dry right rear events at 66 m/s, with ABS on and off. Restricting the change to the fronts alone still missed one of these in a spot check. The final mix keeps the upper scrub band and limits the rolling adjustment to the front low resonance. The blind votes above apply only to the intermediate version.

On retest the same detector identified 32/32 wheels and stayed quiet on eight controls. Median lead over the 16 full locks was 698 ms, down from 724 ms on 2a4d9cd. The other 16 trials included ABS. These single-wheel ramps used synthetic telemetry, traffic and radio. They omit the utilization signal and do not establish that a driver can identify a lock or hear the warning in time.

## Review of the final mix

An AI reviewer chose between seven anonymous stereo pairs matched to −20.446 dBFS RMS before seeing the key. The revised mix won four choices (unmasked trail braking, straight dry braking, quiet wet braking at 44.1 kHz and trail braking under radio). The earlier mix won wet trail braking under radio. Light braking and coasting tied. Every decisive choice went to the first clip presented. The order bias makes this weak evidence. Repeat with the order reversed and fresh listeners. In particular, check whether the two attacks around 1.2 and 1.5 seconds still resemble impacts. The downshift at 1.82 seconds should remain audible.

## Browser check

Use an isolated local practice server with a fresh bundled build. From the repository root, run these commands under the shared resource queue.

```sh
npm run build --prefix worker
node tools/practice.mjs --dir dist --port 0 --track assets/tracks/rot-916938/track.bin
```

Use the printed port in place of `PORT`. Run `node tools/entry-race-check.mjs PORT` and repeat with `--fault`. Both checks enter **Race → Start race** on a wet eight-car grid. At 21 m/s the check releases W, holds Space and then switches to S. Inspect the audio worklet parameters for rear lock with zero pedal pressure followed by a wet service-brake application. Chrome runs muted. This tests signal delivery only.

The fault case intercepts the entry module until the first successful cache refresh. Expect one document reload, a preserved query and fragment, no referrer on the repair and no worklet or script errors. A healthy run should enter on the first document with zero repairs.

## Recovering from an interrupted sound load

An early failure of the tyre processor used to leave the driver on a fallback for the rest of the session. If the noise buffer was still being prepared, its looping sources could start silent. Finish preparing the buffer before starting the fallback. On a transient load error retry the same hashed module after one second, then once more after another four seconds. Each retry uses its own query string. The browser can remember a failed module URL even when the server sends no-store. Allow the current engine to keep playing. Never retry a processor constructor error.

Use `node tools/entry-race-check.mjs PORT --road-fault` to simulate an initial AudioWorklet rejection. The retry fetches the real tyre module. Combine with `--fault` to also interrupt the entry script. Check for a single tyre processor, 75 parameters, a shared context with the brakes, rear lock with no service pressure and a wet pedal application. [The unit cases](../worker/test/audio.test.js) also check a closed or suspended context, muted audio, repeated failure and a successful first load.

### Local comparisons on 29 December

- Separate loopback tests returned a real 404 over HTTP. In Chrome and Firefox a retry of the identical URL issued no new request. A fresh query loaded the same bytes under both no-store and one-hour cache policies. This leaves Safari open.
- At 35 m/s in the 48 kHz cockpit fixture, RMS on the left tyre channel with a front-left flat fell from 0.097118 to 0.003578 after a failed load. A clean tyre gave the same failed reading. The recovery trial returned 0.097090. Slicing preparation previously left 46 sources without a buffer. It now leaves zero.
- Hold a wet front-left lock across the transition. Render the same scripted inputs at 50 updates per second, switch at 2 s and compare adjacent 50 ms stereo RMS windows every 10 ms on the road bus. The largest upward step was 13.06 dB for a 70 ms fade, 7.35 at 230 ms, 5.52 at 420 ms and 4.85 at 590 ms. With no lock it fell from 11.35 to 5.22 dB at 420 ms. Keep 70 ms on the tyre channel and on dry asphalt. Ease in a fully wet road over 420 ms to limit stale surface sound. The left tyre channel still led the right by 18.94 dB from 120 to 340 ms after the switch.
- The recovery is audible in the synthetic wet clip. Changes in texture, real speaker levels and human localization still need independent listening. This change adds no recordings and makes no change to the healthy worklet mix.
