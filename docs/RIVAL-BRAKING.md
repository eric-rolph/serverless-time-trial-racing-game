# Rival braking when two cars share a corner

On GP, grid seed 21, a Club driver near 517 m requested −2.47, −34.62 and −2.17 m/s² within five milliseconds. The brake crossed 20% and changed the corner priority decision, which in turn changed the brake. In rain, moving across the 4.9 m overlap boundary also repeated this cycle. [The regression](../worker/test/rival-room.test.js) counts opposite changes while two drivers still run side by side.

The local opponent now uses the existing 100 ms control interval for a full change in voluntary acceleration when giving another rival room. The time for a smaller change scales with the requested acceleration change. Spin or service clears the previous request. Cars blocking the same lane, direct player requests, simultaneous player overlap and emergency caps still take effect immediately. Smoothing the same-lane cap caused a new 4.71 m/s impact on dry GP seed 22 in an early trial. That change was rejected.

## Repeating the comparison

Run `node tools/rival-yields.mjs FRESH.json` in the shared queue from the repository root. An optional third argument selects `study`, `hold` or `confirm`. To check the previous build, invoke the same script by absolute path from the earlier checkout. Save both files. Compare each circuit hash and pair rows by seed, surface, field and skill. The 20 Hz digest covers seven cars' road positions, speed, lateral offset, attack state and energy. Use it to check repeatability of each revision separately.

Each race has eight grid places. The player remains outside the circuit while seven drivers complete two laps. The decision rate is 400 Hz. Above 10 m/s, count a change of at least 6 m/s² in achieved forward acceleration that follows an opposite change of that magnitude less than 40 ticks earlier. The corner subset requires the controller to see a blocked side or a squeeze near a bend. Multiple reversals may belong to the same encounter. Consecutive brake applications above 22% within 140 ticks are another indication. The script counts whole ticks so events exactly 100 or 350 ms apart stay outside their respective windows.

## Local results on 29 December 2026

Control 086d5bb and candidate 0a0fe19. All 80 race digests matched the corresponding earlier diagnostic captures. The earlier diagnostic used floating-point seconds and occasionally included a change exactly at the cutoff. Use the integer counts below for future comparisons.

| Dry and wet runs per build | Reversals near a contested corner | All rapid reversals | Contacts | Passes in race history | Swaps with 4 m clearance |
|---|---|---|---|---|---|
| 12 development races | 4,318 → 614 | 5,511 → 1,510 | 15 → 10 | 56 → 57 | 54 → 55 |
| 16 races on four other circuits | 3,793 → 279 | 5,783 → 1,485 | 28 → 16 | 66 → 64 | 57 → 49 |
| 12 more races with fresh grids | 3,412 → 723 | 4,897 → 1,964 | 8 → 5 | 54 → 63 | 48 → 52 |
| All 40 | 11,523 → 1,616 | 16,191 → 4,959 | 51 → 31 | 176 → 184 | 159 → 156 |

The corner rates were 5.72 and 0.85 per thousand qualifying observations. Early reversals up to 700 m fell from 3,594 to 1,793. Rapid brake reapplications fell from 4,795 to 1,078. All 280 drivers finished per build without a barrier strike or departure in this set.

Dry contacts fell from 46 to 25. Wet contacts rose from five to six. A 5.07 m/s impact on Club seed 371 persisted. Recorded passes can include mistakes. A swap requires the pair to reverse order and separate by more than four metres each way at 20 Hz. The four held circuits lost eight such swaps. Check prolonged side-by-side running, queues and closing speeds as well as pass counts.

## Player traffic

A fixed player path can drive into the rear of a slower rival when the preceding battle changes. On 40 original paths, affected runs rose from five to six. On the reverse comparison using 40 new paths, both builds had three. One new dry hit at seed 860 on 916937 was a scripted rear-end at 2.38 m/s. Keep this case for a human braking test.

Two additional automated checks used the practice kernel, the normal guide line, current wake and tyre state and an extra 20 Hz following response. A driver could lift and brake for a slower car ahead and could not choose a different steering line to avoid contact. In an initial trial the driver braked for a car almost exactly alongside. That trial was excluded and retained for diagnosis. The correction required at least 2.75 m longitudinal lead.

- In 32 starts lasting 28 s across seven circuits, player contact reports changed from 23 to 22, rival contacts from 14 to eight. No player impact exceeded 4.6 m/s.
- Across 16 other archived circuits, 32 starts to 40 s or the first lap, player contact reports rose from 20 to 23. In both builds one exceeded 4.6 m/s, on 902629. The driver crossed the line in under 33 s there. All other starts reached 16,000 steps. On dry 902642 one additional encounter produced three reports within 273 ms.
- Counting repeated reports against the same rival within half a second as one encounter gave 15 and 17 encounters respectively in each build. These are small scripted samples. A human player can steer or respond differently.

Keep wet contact frequency, long races and independent driver perception open. This comparison does not establish a ranking against other simulators.

## Wet following, 29 December 2026

A slower rival on the inside can catch a faster one because its arc is shorter. On wet Club, Pro grid 22, a gap of 5.199992 m became 5.200124 m one step later. Crossing 5.2 m flipped acceleration from −7.15 to +5.23 m/s² in 2.5 ms.

The full 1.5 m/s reduction still applies below 5.2 m. A rival following on the inside of a wet corner eases out of it by 5.275 m. The 7.5 cm band corresponds to half the reduction times one 100 ms control interval. Direct player, obstacle, spin, safety car and VSC limits remain unchanged. The transition also excludes targets moving at 12 m/s or less and closing speeds above 12 m/s.

A 15 cm band raised a wet 916938 seed 41 impact from 3.77 to 4.98 m/s, above the damage threshold. The shorter band gave 3.73 m/s. [Short tests](../worker/test/rival-room.test.js) cover Club, week-902651 and the limits above.

Repeat the groups above on `afca89d` and this revision. Add Pro grid 22 on Club, week-902651, GP and rotations 916936–916938, both surfaces. Count GP 22 once. After choosing the band, check the hold and confirm groups plus weekly layouts 902629, 902633, 902639, 902642, 902644 and 902645 in that order. Start at 1578, adding ten per layout and one for Pro after Club.

| Wet pairs | Contested reversals | All reversals | Contacts | Passes | Clear swaps |
|---|---|---|---|---|---|
| 11 development | 376 → 39 | 1,060 → 272 | 5 → 4 | 42 → 44 | 37 → 39 |
| 14 hold and confirm | 434 → 130 | 917 → 419 | 3 → 2 | 44 → 43 | 36 → 34 |
| 12 fresh | 331 → 326 | 537 → 460 | 0 → 0 | 25 → 25 | 25 → 23 |
| All 37 wet | 1,141 → 495 | 2,514 → 1,151 | 8 → 6 | 111 → 112 | 98 → 96 |

All 518 rivals per build finished without departures or barrier hits. All 37 dry digests and counts matched, including a 5.78 m/s hit on 902629 seed 1578. Wet peak impact fell from 4.34 to 4.26 m/s. Fresh results were mixed. Wet 902633 seed 1589 went from 77 to 86 contested reversals and three clear swaps to one.

Count active wet pairs at 400 Hz within 12 m in race distance and 2.05 m laterally, follower above 10 m/s. The longest run below 5.2 m fell from 5.575 to 3.525 s. The longest within 12 m remained 81.55 s. Ticks below 100 ms of headway rose from 2,479 to 2,593. The extra ticks on GP 362 and 902642 seed 1608 cleared even the conservative 5.6 m box.

Sweeping those two grids plus 916937 seed 162, 916938 seed 381 and 902633 seed 1589 across each full race gave mixed results. Overlapping pair intervals fell from 220 to 153 for the collision boxes and from 460 to 334 using [static body lengths](PIT-APPROACHES.md) with 2 m width. The larger 5.6 × 2 m screen rose from 43,342 to 51,011. These checks cannot establish rendered clearance.

Twenty stock AR-01 starts used 152,000 matched input steps per build. Contested reversals fell from 525 to 124. Four player contact reports, all dry, repeated exactly. Wet 902642 seed 1608 regressed from 90 to 91 reversals over 20 s. Four wet player hashes differed. Reapplying the original slipstream factors restored all four. All twelve [solo replays](STOCK-AR01.md) matched log and telemetry bytes. The seven pinned [pit traffic tests](../tools/pit-traffic.mjs) in dry and wet conditions produced 98 finishers, 86 stops and no swept pit overlaps.

Brake oscillation persists on the outside line and in slow traffic. Of 54 remaining contested reversals on wet GP 362, 34 followed the outside arc within 1 cm of 5.2 m. On wet 916938 seed 382, 49 of 54 occurred that close to the boundary behind a car travelling at or below 12 m/s. Check these alongside emergency stops and human traffic before widening the rule.
