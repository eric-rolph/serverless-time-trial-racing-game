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

### Independent grids and a remaining rear-gap discontinuity

Keep `4f3e390` unchanged against `afca89d`. The six earlier fresh weekly names
cover only **two geometries**. Weeks 902630–902647 share Circuit 1 track bytes.
Use eight distinct hashes in order, weeks 902648, 902649, 902650, 902633,
Club, GP and rotations 916937, 916938. Add ten per course and one per skill
(Rookie, Club, Pro, Alien) starting at 7431 and again at 14923.

| Wet two-lap starts | Contested | All reversals | Brake returns | Contacts | Passes | Clear swaps |
|---|---:|---:|---:|---:|---:|---:|
| First 32 | 984 → 542 | 3,547 → 1,225 | 854 → 376 | 5 → 4 | 98 → 96 | 84 → 82 |
| Second 32 | 1,250 → 350 | 2,506 → 846 | 676 → 275 | 2 → 2 | 103 → 105 | 88 → 90 |
| Combined | 2,234 → 892 | 6,053 → 2,071 | 1,530 → 651 | 7 → 6 | 201 → 201 | 172 → 172 |

All 448 rivals finished per build without recorded departures or barrier
hits. The six remaining contacts matched by tick, pair and severity.
Two remained above 4.6 m/s. Eight dry controls (first seeds, skill index
equal to zero-based course index modulo four) matched exactly.

GP 7483 alone accounted for 456 fewer contested reversals in the first set.
Removing GP from both sets leaves 909 → 751. Across 64 races, 19 improved,
36 tied and nine worsened on this measure. Pro passes fell from 44 to 39.
On 902633 the eight new grids worsened from 169 to 251 contested reversals.

On wet 902633 Pro 1589 the first 76 contested reversals at the outside
5.2 m boundary persisted. Nine extra reversals by rival index 3 at 975–990 m
involved a different boundary. At zero-based tick 13326, index 4 dropped
from 6.6998 to 6.7003 m behind. The right-side block cleared. In
[`_attack`](../worker/public/js/ai-race.js) this cancelled late braking,
cutting target speed from 31.71 to 29.72 m/s. The forward speed cap never
bound during those nine reversals. Club 7462 avoided a 6.75 m/s impact
but went from 33 to 118 contested reversals, 83 at this same rear boundary.

CPU geometry check, Pro 1589. At each 400 Hz step take the seven active
rival poses through `_poseBody`, including track tilt, body roll and pitch.
Use the packed rival bodies and wheels at their actual steer and spin.
Screen pairs within 6.6 m by oriented bounds, then measure closest triangle
distances. The minimum sampled gap rose from 0.579 m to 0.610 m. Separately
check the rear pair at all nine extra reversals, extending the range.
Those gaps were 2.100–2.104 m. This excludes interpolation between steps,
shader effects and rendered camera checks.

Keep the 7.5 cm adjustment scoped to wet inside following. Test separating
a rear lane reservation from genuine overlap before changing late braking.
Retest these two grids, player protection, emergency limits and passing.

### Rechecking the rear lane reservation

Run `node tools/rival-yields.mjs NEW.json rear` from the checkout root
through the shared queue. This optional group repeats 902633 Pro 1589 and
Club 7462 on both surfaces. The original groups remain unchanged. To
compare with `3a63629`, run the same updated tool by absolute path with
that checkout as the working directory and use a second output file.

The leader still reserves the lane until the rival falls 6.7 m behind.
In rain, the defensive late-braking allowance tapers over the final 0.2 m.
At the existing 2 m/s limit, a driver covers that much extra distance in
one 100 ms control interval. A second rival alongside still demands the
full allowance. Direct player, stopped obstacle and dry rules stay intact.

| Wet grid | Contested reversals | All reversals | Repeated braking | Clear swaps |
|---|---:|---:|---:|---:|
| 902633 Pro 1589 | 86 → 81 | 104 → 84 | 13 → 6 | 1 → 2 |
| 902633 Club 7462 | 118 → 33 | 257 → 112 | 39 → 22 | 2 → 2 |
| 64 earlier starts | 892 → 339 | 2,071 → 984 | 651 → 513 | 172 → 165 |
| Eight fresh starts | 124 → 129 | 434 → 424 | 127 → 130 | 23 → 26 |

Club 7462 is included in the 64. All 448 rivals finished in both runs.
Six contacts on each side involved the same pairs. One rose from 4.7064
to 4.7229 m/s. Recorded passes fell from 201 to 190. Of the 64 grids, 16
improved on contested reversals, 43 tied and five worsened. Across the
eight 902633 starts that count fell from 251 to 109. Ten dry results and
20 short stock player input replays matched exactly.

The fresh starts visit 902633, GP, 902648, 916937, Club, 902649, 916938
and 902650 in order. Start at seed 24071 and add 37 per track, cycling
Club, Rookie, Alien and Pro. All 56 finished, passes rose from 32 to 37
and contacts fell from one to zero. On Pro 24330 the contested count rose
from 97 to 104. Fifteen reversals coincided with the lane limit switching
as `onLine` changed. The lane stayed blocked throughout those transitions.
The late-braking target changed by less than 0.007 m/s per transition,
but the final target jumped by 0.60–0.83 m/s. Retest that limit separately.

In the 64 earlier starts, same-lane samples below 4.9 m rose from 3,643
to 3,792. Below 4 m both recorded 396. Ten paired wet races covering
every increase below 4.9 m produced 161 → 139 swept collision-box
intervals. Both builds still show a wheel intersection in the CPU mesh
check at GP 7484, tick 12655. Check moving views and human traffic before
drawing conclusions about visible clearance or passing quality.

### A wet defence at a blocked lane

On week-902650 Pro 24330 the car in defence was already obeying a
lower limit for a blocked lane. A change of the preferred line on the
next road sample would release the brake for a few ticks and then put
it straight back on. Keep that existing limit through the small change
in line if the natural plan fits and only the defensive late-braking
bonus would exceed it. The driver still responds immediately to an actual
obstruction. The [seeded test](../worker/test/rival-room.test.js) requires
both drivers to reach this part of the race with an active battle.

In the 1,275–1,300 m section the number of changes of at least 6 m/s²
fell from 18 to one. Total variation of acceleration fell from 159.56
to 26.52 m/s². Over the race, contested reversals fell from 104 to 89.
There were four passes and no contact both times. The conservative
5.6 × 2.0 m screen counted three extra adjacent tick intervals in
this race. None of the five rechecked grid cases had overlap in the
smaller 4.4 × 1.9 m screen. These five exclude the GP7484 incident.

On the prior 64 wet races the extra change took the contested count from
339 to 327, with the same 448 finishes, six contacts, 190 passes and
165 swaps. One control set of eight new wet races finished with 56 of 56
drivers, zero contacts, 28 passes and eight contested reversals on both
builds. Seven matched exactly. One extra tick on seed 29860 contributed
to 75 more pair samples under 0.20 s. Run these alongside the eight
dry controls and the player replays when changing the brake limit.

### Returning from a blocked pass

In the wet GP Alien race, seed 7484, LIN abandoned the tow behind FRA
at tick 12343. BEL occupied the line 6.607 m ahead. Dropping the braking
lane lock moved the target by 2.54 m towards BEL. By the time ordinary
side-by-side protection applied, LIN was crossing at about 3.3 m/s.
The driver now holds the existing lane when a nearer car blocks that
return and there is room to stay put. The collision shapes, steering
limits, wheel positions and player controls keep their previous behaviour.

Repeat the [GP 7484 test](../worker/test/rival-room.test.js) with the
same 400 Hz inputs. Include both laps, seven opponents and the
player held away from traffic. For a close-up, use the actual LIN and
BEL team meshes. A slot number alone can select a different car in a
fresh session. Compare the wing and tread at tick 12630 and the two
tyres at 12655, 12670 and 12700. Count impulses at the original call,
before the contact solver changes either velocity.

| Check | Earlier | Held braking lane |
| --- | ---: | ---: |
| Closest lateral separation, ticks 12135–13185 | 1.7915 m | 3.2520 m |
| Ticks with tyre crossing body triangles | 52 | 0 |
| Ticks with tyre crossing tyre triangles | 55 | 0 |
| Selected Chrome frames with either crossing | 16/27 | 0/27 |
| Contact impulses | 33 | 0 |
| Scored contacts | 1 | 0 |
| Passes / order swaps / finishers | 1 / 2 / 7 | 1 / 2 / 7 |

A full-race sweep of the 4.4 × 1.9 m rectangles found 99 overlapping
tick intervals before and none after. The larger 5.6 × 2.0 m warning
screen still counted 687 intervals. At tick 12700 on the original tape,
the physics boxes were separated by 18.51 mm while the wheel surfaces
still crossed. Keep checking the meshes as well as the contact log. This
specific decision fix leaves the general collision envelope open.

In the combined build only GP 7484 changed among the 64 prior wet grids.
Contested reversals fell from 327 to 324, all reversals from 973 to 956,
brake switches from 513 to 502 and contacts from six to five. There were
still 448 finishers, 190 passes and 165 order swaps. The eight fresh wet
grids, eight dry grids and 20 player comparisons matched the previous
revision. Other contacts include Club 7472 and GP 7482. Check those
encounters independently before extending the rule.
