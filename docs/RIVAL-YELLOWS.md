# Rival decisions under local yellow

A spinning or retired rival can bring out a local yellow before anyone needs to steer round it. The race director and the drivers now use the same distance along the lap, including across the timing line. The zone starts inside 90 m ahead and ends 10 m past the incident. A spin qualifies while its timer exceeds 0.4 s. A wreck counts until removal, including on the verge.

Drivers drop the attack and defensive line immediately. The existing local speed target and nearby hazard avoidance still apply. A full-course caution keeps its own pace logic.

## Regression

Run the steward flag cases in [ai-retire.test.js](../worker/test/ai-retire.test.js). The two moving rivals start 12 m apart. Checks include a split flag across the pair at both ends of the zone, a removed wreck and a recovering driver. A driver outside the zone must still be able to race.

## Matched two-lap races, 2026-12-29

Local comparison against `971c761` with seven simulated rivals, player parked away, Club level 72, slot eight, walls and pit lane enabled, 400 Hz. Use the production `AIRaceManager` and fallback grid. Seed the random stream with `seeded(seed * 104729 + 11)` as in [race_batch.mjs](../tools/race_batch.mjs).

| Layout | Dry race seeds | Wet race seeds |
| --- | --- | --- |
| GP | 1, 156, 218 | 152, 211 |
| Club | 153, 212 | 2, 157, 217 |
| week-902651 | 150, 213 | 154, 216 |
| dev4 | 155, 215 | 151, 214 |

After 7 s, every tenth tick, look for a running car 18–86 m in front of a rival attacking someone else. Try `_breakDown` in descending race distance until one succeeds. Keep its normal safety checks. Remove the stopped wreck after 16 s. Wet dev4 seeds 151 and 214 never qualified. Repeat GP 1 and Club 2 without intervention. All four unaffected pairs matched at 20 Hz on distance along the lap, speed, lateral position, attack state and energy.

| Across 20 paired runs | Before | After |
| --- | ---: | ---: |
| Rival decisions in a local steward yellow | 157,039 | 164,968 |
| Decisions still attacking | 25,817 | 0 |
| Fresh attacks under yellow | 10 | 0 |
| Order reversals with the new leader under yellow | 5 | 0 |
| Contacts in the 16 s intervention windows | 4 | 1 |
| All rival contacts | 5 | 5 |
| Retirements beyond the 16 engine failures | 1 | 0 |

Count decisions per car tick. Sample pair order at 20 Hz with 4 m clearance on either side and exclude retirements, finishers and pit traffic. Reversals can include moves already in progress. These counts do not establish race-wide safety or a real-world incident rate.

On week-902651 seed 213, SAT failed at 39.225 s. MOR hit the coasting car at 43.1775 s with 26.44 m/s closing speed and retired in the original run. Six rivals finished after the change. A light touch remained during the dev4 215 intervention. GP 156 and 218 had three additional contacts after clearance. Retest with a live player, active rescue crews, longer races and more seeds.
