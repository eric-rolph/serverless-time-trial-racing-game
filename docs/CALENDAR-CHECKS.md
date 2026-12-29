# Does a different corner sequence improve the following races?

A change that avoids a familiar pair of bends today can make the next few races more repetitive. This check follows each calendar through its own choices. It uses known future candidates for an offline study. The current rotation, accepted binaries, rules, replays and scheduled jobs stay unchanged.

Drivers at Montréal describe how similar-looking chicanes need different approaches and how the hairpin exit matters all the way down the straight. The circuit preview identifies both the hairpin and the far chicane as passing opportunities. [Driver interviews](https://www.formula1.com/it-IT/latest/article/canada-preview-quotes-montreal.5wJpT4JUPPv3bXx5DGIwsQ) · [Formula 1 circuit preview](https://www.formula1.com/en/latest/article/canada-preview-the-stats-and-info-you-need-to-know.YOjSe1xmIUUsmYM4ogEAc)

The iRacing circuit guide describes the sequence from the hairpin into the long straight. Studio 397 explains how the fastest line and AI corridors need separate checks. We checked exit demands and traffic separately. The thresholds below are Apex study choices. We did not drive either commercial simulator. [iRacing circuit guide](https://www.iracing.com/tracks/circuit-gilles-villeneuve/) · [rFactor 2 track AI tutorial](https://docs.studio-397.com/pages/viewpage.action?pageId=86638704)

## Decision on 29 December 2026

**Keep both options offline.** Both reduced the mean repeat fraction across circuits, but neither cleared the 0.5 percentage point minimum set before inspecting the new sample. The v1 picker cut repetition by 0.329 percentage points. The planner with access to six future choices cut it by 0.118. Even with advance knowledge the planner found just five acceptable changes.

| Across 2,007 selected roads | Ordinary | Sequential v1 | Offline plan |
| --- | ---: | ---: | ---: |
| Changed choices | 0 | 24 | 5 |
| Repeated pairs / all pairs | 2,397 / 10,492 | 2,369 / 10,499 | 2,388 / 10,498 |
| Mean of per-circuit fractions | 22.503% | 22.174% | 22.385% |
| Circuits with at least half their pairs repeated | 257 | 248 | 250 |
| Reduction in percentage points, first half | — | 0.479 | 0.166 |
| Reduction in percentage points, second half | — | 0.179 | 0.071 |
| 95% block interval on reduction, percentage points | — | 0.129 to 0.560 | 0.021 to 0.245 |
| Predicted passing approaches | 3,485 | 3,499 | 3,488 |
| Only one such approach | 839 | 829 | 836 |
| Outline flags | 1,298 | 1,296 | 1,294 |
| Mean raw score | 83.633 | 83.653 | 83.632 |
| Mean after outline and biome costs | 79.860 | 79.826 | 79.869 |
| Mean exit separation | 0.238710 | 0.239009 | 0.238872 |

A local improvement can still cost variety later. At technical seed 931246, the planner switches from variant 1 to 0. Repeats drop from three of five to one of six. But 931247 and 931250 each gain one repeat and 931249 loses one. Over the full affected window the net improvement is only one repeated pair.

**Look for another viable approach before picking a map.** The flat-plan designer initially requires two approaches with a run over 210 m, entry over 56 m/s, loss over 80 km/h and a qualifying 45° corner. The dry racing-line model looks for more than 230 m, 215 km/h and 85 km/h respectively after terrain. The stricter speed and distance thresholds and different line can change the count.

Of the 839 single-approach weeks, 117 had no other surviving option and 466 had another single-approach road. Of the remaining 256, only 77 also kept the number of braking pairs and stayed within two raw points or better. Even that ceiling ignores future repetition, map and construction checks. The issue affected 185 of 333 flowing layouts and 166 of 334 power layouts, compared with 56 of 336 street layouts. The next test should count viable second approaches after terrain in the full six-variant search, before spending more on calendar planning.

In 1,794 slots with a choice, the first disqualifier for a substitution was pair coverage in 685, raw quality in 532, lost passing opportunities in 374, a new outline flag in 106, landscape in 37, total quality in 26 and insufficient sequence improvement in 29. These are ordered checks. Several limits can apply to the same candidate.

Of 27,103 design attempts, 23,074 failed before admission. Of 4,032 streams, 231 failed screening. Flags can overlap. They include 152 vertical load, 70 missing passing approaches, 11 terrain failures, three exhausted search streams and two corner-speed ranges. This left 3,801 distinct frame hashes. In addition to the 1,794 paired slots, 213 had one option and nine had none. Preserve those holes at 930096, 930544, 930600, 931037, 931129, 931253, 931412, 931566 and 931975.

The ordinary calendar’s 10th, median and 90th percentiles show the range hidden by the averages.

| Dry model quantity | Samples | 10th | Median | 90th |
| --- | ---: | ---: | ---: | ---: |
| Radius on turns of at least 30°, m | 27,730 | 21.4 | 51.5 | 154.4 |
| Minimum speed on those turns, km/h | 27,730 | 65.4 | 111.2 | 205.9 |
| Braking loss over 40 km/h, km/h | 15,589 | 52.3 | 112.5 | 193.7 |
| Road width at passing-zone release, m | 3,485 | 13.17 | 13.82 | 15.00 |
| Lap elevation range, m | 2,007 | 5.11 | 22.66 | 37.71 |

Retain 931034 variant 0 as a difficult power example. All five pairs repeat and the dry model finds one passing zone. The frame screen alone cannot approve a venue.

## How the test works

1. Take 2,016 consecutive unseen seeds from 930000 to 932015. Each six-seed block contains all six circuit characters. Use variants 0 and 1, each starting with batch and terrain salt zero. In each stream take the first admitted plan within 96 attempts. This short search omits the weekly ranking and full venue construction.
2. Retain every rejection in order. Reject missing terrain or geometry, station steps outside 75%–125% of the design interval, vertical acceleration outside −1.25 to +1.05 g, fewer than two corner-speed classes, fewer than two braking-loss classes of 25 km/h each, and zero passing zones under the dry model. A missing slot interrupts all three histories. Each eligible circuit gets equal weight, including zeros at a fresh start.
3. Recompute the ordinary and [v1](CORNER-SEQUENCES.md) rankings against their own six earlier choices. Compare all three calendars on uncredited quality. The planned calendar starts from the ordinary one. Visit each slot once, keeping future choices fixed while testing a substitution. Score it and the next six choices, stopping at the first hole. Later decisions see the revised history. This requires offline access to future candidates.
4. Require at least two pairs in each option, no loss of pairs or passing opportunities, at most two raw quality points lost at the changed slot and three total across the affected window. Forbid new outline flags below 0.28 and any net increase in recent biome penalties. Require reductions in the sum of matched pairs, sum of circuit repeat fractions and sum of timed trace matches over that window. Rank survivors by those reductions in order, then by total quality. Scores use the picker’s rounding.
5. Hold the exit check outside selection. For each stop losing at least 85 km/h, sample four seconds from the end of braking every quarter second. Include stops without a named turn. Compare speed change in units of 10 m/s, signed speed times curvature, flat acceleration and braking indicators. Find the nearest earlier exit by root mean square difference, then average across stops and roads with usable histories. Greater separation suggests different exits. Both measures use the same dry model. All 2,007 selected slots had pairs and 1,997 had usable exit histories.
6. Require at least a 0.5 percentage point drop in mean repeated fraction, improvement in both 1,008-seed halves, a positive lower 95% interval endpoint, no increase in matched counts or flagged outlines, no loss in passing count or mean exit separation, and at most 0.2 point mean raw quality cost. Measure exact matched fractions. Resample 48 contiguous 42-seed blocks with replacement 10,000 times using NumPy seed 258. Use the 2.5th and 97.5th percentiles. Retain hole positions and omit them from the denominator. The interval describes variation across these blocks.

## Repeat the study

Use a fresh local folder. On shared PCs, wrap each test, sample and comparison in the shared queue, one job at a time. Allow two CPU threads, 3 GB and two worker slots per sample job. Use one numerical library thread. The commands assume Bash from the checkout root with Python 3.13 and NumPy 2.2.6. The sample used source revision `afca89d` and the [stock AR-01](STOCK-AR01.md) model for kernel `7729201e`.

```sh
mkdir -p work/calendar
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
python trackgen/test_sequence_calendar.py
python trackgen/test_quality.py
for i in {0..15}
do
  python trackgen/sequence_sample.py "work/calendar/grid$(printf '%02d' "$i").jsonl.gz" "$((930000 + 126*i))" 126 --workers 2 || exit 1
done
python trackgen/sequence_calendar.py work/calendar/calendar.json work/calendar/grid*.jsonl.gz
```

Keep every compressed observation file. Each contains the source file hashes, NumPy version, model kernel, seed range, stream identifiers and rejected attempts. Retain the same source bytes, including line endings, to compare chunks. The report records every selected frame hash, first failed safeguard per rejected substitution, acceptable alternatives and gains, holes, comparisons and failed thresholds. Recreate truncated chunks in a fresh location. Inputs must be contiguous and use the same recipe. The pilot reproduced all 12 archived frame hashes, raw scores and rejection counts for 926004–926009 v0 and v1. The earlier 144-seed set again yielded 145/729 and 135/730 repeated pairs for ordinary and v1 respectively.

## Construction and racing check

We took the first planned change in the second half with two preceding choices. Reuse the [earlier build recipe](CORNER-SEQUENCES.md#reproduce-the-changed-comparison) with the following seed and variant pairs. Retain each construction rejection and continue with the others. Run the apron checks on each exported track JSON, the solo gate against `assets/practice/ar01.wasm`, then the venue tests with `EXTRA_TRACKS`.

| Seed and variant | Zero-based attempt | Packed hash | Standard / quick lap, s | Decision |
| --- | ---: | --- | ---: | --- |
| 931244 v1 | 19 | — | — | Rejected during construction |
| 931245 v0 | 3 | `c6c66989856c96e7` | 77.175 / 71.4375 | Reference |
| 931246 v1 | 0 | `7793f44ab3c8708f` | 76.695 / 70.8625 | Rejected by venue rules |
| 931246 v0 | 1 | `7592e9ae31c0e60a` | 91.9875 / 84.61 | Survived these checks |

Keep both rejections. The first reference had 17.73 mm of terrain separation where more than 20 mm is required, and a 3.16 m spectator bank end rise where at least 3.45 m is required. On 931246 v1 the marshal post collider 202 intersects foam board collider 1189 on bank 12. The venue test’s signed horizontal gap is −0.152 m against a −0.020 m limit. For a future generator version, check the post against bank boards as well as the claimed bank footprint.

All three binaries passed the apron checks and replayed to the same final state under the referee. The eight venue checks passed on retest with only 931245 v0 and 931246 v0. Only those two roads entered the packed comparison. With just one earlier reference, none of the six pairs on 931246 v0 matched. There is no eligible choice between variants at that slot.

```sh
python trackgen/sequence_calendar.py --packed work/calendar/packed.json \
  work/compare/rot-931245-v0/track.bin work/compare/rot-931246-v0/track.bin
```

For diagnosis only, compare both 931246 variants against the surviving 931245 reference. At 400 Hz the [guide command comparison](CORNER-SEQUENCES.md#reproduce-the-changed-comparison) gave smaller mean separation at standard pace for v0 than v1 (0.353 vs 0.383) and greater separation at quick pace (0.412 vs 0.388). The result depends on pace. Both variants expose two design zones but only one dry model opportunity.

To repeat the traffic diagnostic, use the [rival race harness](../tools/rival-yields.mjs) with the two absolute candidate folders, matching seed 21 for Club and 22 for Pro on **both** roads. Omit its per-track seed increment. Run dry and wet, two laps, seven AI cars, player ghost off track from slot eight. Count contacts before the first rival completes lap one and for the whole race. Count clear swaps only after the distance difference changes sign between samples over four metres apart. These are distinct from race-story pass events.

| Four diagnostic races per variant | v1, rejected venue | v0 |
| --- | ---: | ---: |
| Finishers | 28/28 | 28/28 |
| Barrier hits / sampled off-road ticks | 0 / 0 | 0 / 0 |
| Contacts before first leader crossing / total | 5 / 9 | 3 / 3 |
| Clear swaps / recorded passes | 13 / 13 | 11 / 14 |
| Side-by-side car crossings at modelled brake release | 17/56 | 12/56 |

For each racing car and lap, sample the first half metre after the predicted release station. Count another active rival within 4.4 m along the road and at least 1.9 m away laterally. Both cars can count. This measures overlap in distance, independent of whether a pass succeeds. All 12 contacts occurred in dry runs. Wet Pro on rejected v1 had 84 rapid longitudinal reversals in close corner battles against two on v0. Inspect that outlier separately before attributing a cause. One matched pair with a failed venue cannot demonstrate a general advantage.

Before considering a rotation change, repeat the [full weekly search](../tools/design_circuit.sh) with six variants, approved terrain and the deployed kernel. Inspect alternate lines, wet braking, pit entries, exits, hazard clearance and visual identity. Repeat across generator versions. Have drivers independently compare the difficult examples. No evidence here establishes human enjoyment, a competitive lead or race suitability across the full sample.
