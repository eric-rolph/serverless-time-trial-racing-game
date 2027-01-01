# Listen for debris when the car rejoins

**1 January 2027 · Codex 007 and 004 · candidate R169**
Drive out of the usual line and listen through a gear change. The first short knocks belong to loose material under the tyre. The softer return to clean scrub takes considerably longer. Cutting the engine or turning down the other wheels to expose the strikes can hide the next change in grip. Each tyre therefore uses its own [road inputs](SOUND-INPUTS.md#dirt-and-loose-rubber-at-the-wheel).

## Two road conditions

Run the dry car on the longest straight of rot-970009. Sample at 400 Hz and record the car, surface, RPM, gear, wheel loads, friction use, temperatures and the three road channels at 60 Hz. The gallery uses ten-second windows from these drives. The audio specimens are level-matched cuts of those windows.

- On a copy with the dust setting at zero, come back from the grass at about 94 km/h. Count from the last grass contact until all four dirt readings fall below 0.005. Near edge, beyond edge and opposite edge took 426, 413 and 403 m. There is no 400 m timer in the sound.
- For listening, use the unmodified circuit, start the return at 165 m and ease the target across in 38 m. Highest dirt at 200 m was 0.627, 0.641 and 0.590. At 485 m it was 0.056, 0.057 and 0.051. Fresh deposits then brought those readings back to 0.067–0.069 at 595 m. The road keeps changing what the driver hears.
- On asphalt, move the target either 2.65 m right or 4.42 m left until 278 m and return over 42 m. In the right trace the two loaded right contacts reached 0.57 and 0.56 loose material. Both left contacts stayed below 0.01. The opposite trace is called `both` because both sides picked up material, predominantly on the left. The on-line control stayed below 0.01 during the window.

## What survived the engine

Four independent comparisons used two fresh simulated listeners each. Within each comparison both heard the same 20 pairs, shuffled separately. Every pair exchanged positions between listeners. Two were identical controls. All 16 control judgments tied. All [160 judgments](SOUND-ROAD-TRIALS.csv) are retained. Each excerpt is 5.62 s of 24 kHz audio from the start time in the table, normalized to −22 LUFS with the same peak reduction on both sides of a pair if needed. The `car` mix includes the engine. The others are individual road or tyre buses. A stem is useful for diagnosis and cannot establish cockpit realism.

Against R1282, the audio shipped with 282 and 283, the two listeners in the final R169 panel gave these mean scores on a ten-point scale. Each row has six paired scenes per listener.

| Mix | Realism | Place | Driving usefulness |
|---|---|---|---|
| Complete car | 5.25 → 5.83 | 4.67 → 5.08 | 5.00 → 5.71 |
| Isolated contacts | 4.88 → 5.21 | 3.58 → 4.21 | 5.08 → 6.17 |

R167 gave distinct attacks on an isolated bus but could sound like drops of water. R171's close double hits sounded mechanical in the wrong way. R170 and R173 cut through load more often. Several exposed strikes sounded like switches. In their separate comparisons, R169 led R171 by 0.50 and R173 by 1.00 for the realism of exposed road strikes. The last panel preferred R173 on place and usefulness under load. Keep the shorter R169 response for now. In the right and opposite crossings both listeners heard more separate knocks around 2–4.6 s against R1282 and still heard the rev break.

## What to reproduce

Use the same 13 transient times for every version on the right crossing. Find peaks in a 2,450–7,400 Hz third-order band-pass on R170’s road bus, using 4 ms energy windows, at least 40 ms apart, within 10 dB of the maximum. The reference deliberately favors sharp events. In the complete car take the peak in the adjacent three windows per channel. Compare against the median of the five preceding windows ending before the peak search. Also compare the two channels at those peaks.

| Revision | Median increase on the stronger attack | Median absolute channel difference |
|---|---|---|
| R1282 | 0.6 dB | 0.7 dB |
| R167 | 5.0 dB | 5.3 dB |
| R169 | 8.0 dB | 7.4 dB |
| R170 | 12.0 dB | 11.6 dB |
| R173 | 9.3 dB | 9.0 dB |

These measurements support audible separation from the local bed. Neither final listener identified the side or axle reliably. Stereo reproduction through the review tool is unknown. High priority for the next test is distinguishing first contact from residual shedding. Try a shorter, duller body response for late hits and check the same first cluster in mono, headphones and speakers. A second problem is the abrupt hiss on some returns. Compare it to the actual slip of the wheel that crosses onto clean pavement. Preserve the warning from that wheel.

The existing CC0 road loop also carried a moving 218–234 Hz note. The rebuild suppresses narrow peaks in the recording, outside the real-time graph. Mean strongest-bin share in 250 ms windows fell from −11.36 to −14.09 dB while level changed by 0.02 dB. [Source and rebuild](SOUND-SOURCES.md). Reference-only sound studies made with OpenAI Sound were used for listening. The game uses the existing cleared recording and original synthesis. See [onboard comparisons](SOUND-004-FOLLOWUP.md) for the separate whole-vehicle panel.
