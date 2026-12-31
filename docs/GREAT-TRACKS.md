# What makes great circuits great, and how the generator uses it

December 2026. The aim: study well-known circuits and bring what makes them interesting, fun and hard
into the generated ones. Principles are copied, never a layout or a name. No lap, outline or telemetry
of a real circuit is in this repository; the numbers below are averages and ranges.

## 1. How laps are compared

`circuit_quality.lap_shape()` reads a lap off the line that is driven, on a 2 m grid: a corner is a run
that bends one way more tightly than 500 m and turns 9 degrees or more; a straight is line bending
under 1/900 per metre. Laps of 14 real circuits (one car, mostly one driver each) were read with the
same program, first at the speed they were really driven and then with the car of the game on the
same line. The second reading sets the targets, because speeds and corner times depend on the car.

Real laps with the game's car, middle value and range over the 14, against the generator before this
work (18 plans) and now (30 finished circuits, seeds 970000 to 970029, with their hills):

| Measure | Real circuits | Before | Now |
|---|---|---|---|
| Lap length | 5.1 km (3.1 to 6.9) | 3.5 km | 4.6 km (3.7 to 5.2) |
| Corners per km | 2.6 (1.9 to 3.5) | 3.0 | 2.7 |
| Degrees turned per km | 261 (141 to 353) | 334 | 256 |
| Longest straight | 677 m (274 to 1208) | 549 m | 687 m |
| Second-longest straight | 437 m (252 to 916) | 85 m | 472 m |
| Time in the middle corner | 4.0 s (2.4 to 5.7) | 4.3 s with the old, quicker car | 4.1 s |
| Evenness of a corner (1 = a perfect arc) | 0.64 (0.55 to 0.70) | 0.51 | 0.65 |
| Corners that open toward the exit | 34 % | | 31 % |
| Corners that tighten | 18 % | | 10 % |
| Corners with more than one apex | 8 % | | 0 in the middle, 8 % at most on nine of ten |
| Road that bends too gently to be a corner | 18 % | 8 % (second round) | 13 % |
| Corners that follow within a second | 48 % (12 to 67) | 70 % | 57 % |
| Changes of direction from corner to corner | 71 % (25 to 86) | 85 % | 73 % |
| Height difference | 35 m (15 to 88) | | 28 m (7 to 55), 32 m without street and stadium circuits |
| Up and down by 3 m or more, per km | 1.0 (0.2 to 1.7) | | 0.9 |
| Height carried by the two longest waves of the lap | 0.89 (0.44 to 0.95) | 0.50 (first version of the new generator) | 0.89 (0.52 to 0.96) |

The heights of the real laps are integrated from an accelerometer. Two of them were checked against a height
sensor and agree; the others are less certain, above all in small bumps.

Two rows of the first study did not survive this second reading. "How different the corners of one lap
are" was 1.18 for real laps and 0.86 for ours, but the real figure contained slopes and ours did not;
with the same car and no slopes real laps have 0.74 and the old plans had 0.86. And the generator's
corners were not uneven because of the road but because of the judge's racing line: it had the least bending in the
mean of squares, which turns in too early and winds a corner tighter and tighter. `racing_line()` now lowers the
mean of the fourth power, the power at which the car of the game laps quickest (4 % quicker than before), and
makes bending dearer behind an apex than before it, so that one corner in three opens, as on real laps.

**How quick is the judge's car?** Until the third round it used 92 % of the grip in the tables and lapped 8 to 18 % quicker
than anything drives in the game. Now it uses 70 % of grip and brakes (`circuit_quality.DRIVER`). With that its lap is as long as the
quickest clean lap of the game's controller, pushed until it slides off, on 15 circuits (1 % shorter in the middle),
and 4 % shorter than the author lap the rivals' levels are measured against. The fourteen real laps were read again
with this car and all targets set again from them. The same roads, in both units (middle values):

| | Judge at 92 % | Judge at 70 %, as driven in the game |
|---|---|---|
| Middle corner, real laps | 3.4 s | 4.0 s |
| Middle corner, finished circuits | 3.5 s | 4.1 s |
| Speed in the middle corner, real laps | 152 km/h | 125 km/h |
| Slow, medium and fast corners divide at | 110 and 175 km/h | 95 and 147 km/h |
| A "fast corner with real side force" | above 200 km/h | above 170 km/h |

The target "a corner lasts at most 3.6 s" was written in the first unit. In the second it is 4.2 s.

## 2. What the great ones have, as principles

| Principle | Rule for the generator | In the code |
|---|---|---|
| A rhythm that has to be earned | 3 to 6 linked fast bends whose radii change, so it is no slalom | `esses` piece, signature `rhythm` |
| One corner everybody talks about | One loaded corner of 300 to 650 m taken fast. Not on every circuit | `loaded` piece, signature `great` |
| A pass and an answer | Two stops in a row, each after a real straight, 5 to 13 s apart | `=answer` gap, signature `answer` |
| The corner before the straight decides | The exit onto the longest straight opens, or climbs | `decider` piece, signature `decider` |
| Room for two lines | One wide, steeply banked corner at the end of a straight | signature `banked` |
| The third dimension | A valley across the road: a dip into a fast climb | signature `compression` |
| Not seeing | A ridge that hides the next corner. Three blind places at most where the seed is known for its crest, two elsewhere, so that a crest stays special; most have a bank of people behind them | signature `crest`, `Places.behind_crests` |
| A downhill or falling stop | A hillside laid through a heavy stop, falling | signature `falling` |
| A corner that tilts the wrong way | The second of two slow corners leans out by 2 to 3 % | `falloff` piece |
| A steep climb to a stop | A hillside laid through a stop, climbing | signature `uphill` |
| A plunge | A hillside laid through a long straight, falling | signature `plunge` |
| One shape of land that defines the lap | One hillside, ridge, valley or knoll carries most of the height, with two small hills at most and small waves on top | `Land._large`, `shape1` in the judge |
| Up and down all the time, without hiding the road | About once a km the road turns from climbing to falling by 3 m or more | `waves` in the judge |
| Walls and houses | Every street circuit has one thing to remember: a stretch only 9.6 m wide, a short rise that hides the next corner, or a fast bend round a wall nobody sees past | `STREET_MARKS` |
| Rest | 4 s or more of nearly nothing at least twice a lap | `rests` in the judge |

Every seed gets two of these as its signature (`circuit_designer.signature_for`): one that the plan
makes and, where the character has hills, one that the land makes. The first is never the neighbouring
seed's, so two seeds in a row never share both. A hill counts as signature only where it was made for it and
only if it is the strongest of its kind on the lap (`circuit_quality.signature_held`). A finished circuit's `track.json` and `track.meta.json`
say which of the two the built road really has (`signature`). A candidate that lacks one of them, or has more blind places than
its seed may have, counts as failed: `generate_designer` goes on to other lands and to two more batches of plans, and takes an incomplete one
only when those are used up.

Each character has a real family, and its targets in `circuit_quality.TARGETS` come from that family:
power (long straights, few corners), flowing (fast linked bends), technical (medium corners in chains),
stadium (stop and go, repeated passing places), mountain (a climb, a blind top, a plunge), street
(right angles, blocks, one very long run).

## 3. Rules every new circuit meets (FIA Appendix O, 2023 text)

- Lap at most 5.25 km; no straight near the 2 km limit.
- 15 m wide on the grid and through the first corner, width changes by at most 1 m in 20 m, 250 m or
  more from the line to the first corner. Power, technical, flowing and stadium circuits are 12 m wide or more
  everywhere. Mountain circuits, which stand for the old ones, and street circuits go down to 11 m, one street mark to 9.6 m.
- Start straight at most 2 % steep.
- Straights fall 1.8 to 2.5 % to one side, by character, toward the lower side of the land, and gentle bends at
  least as much toward their inside. Each straight keeps its side. Two exceptions: the start area is
  level across, because grid, pit lane and boxes stand on one plateau, and within about 30 cm of the
  lap's lowest point the fall is less, because the low shoulder may not sink under the ground plane.
- Banking at most 10 %. Exception: the one corner of a `banked` signature, up to 12.4 %.
- A corner that leans the wrong way only where cars arrive at 125 km/h or less: the second of two slow corners. This is
  looked at again on the finished road with its hills, and where cars come faster the lean is taken out.
- The first corner may be fast (48 to 92 degrees, 80 to 150 m radius); the grid stays 15 m wide through it.

## 4. How a lap is made now

`circuit_designer.py` no longer grows an outline and bends every link. It tells the lap first:

1. **The story.** Each character has a list of acts, long and short: what happens between one named straight
   and the next, starting with the stop at the end of the straight. A lap draws two or three of them, in any
   order, each closed by the corner that decides the next straight. Some laps open with a fast corner. The
   seed's signature picks among the alternatives and adds what is missing.
2. **The outline.** Every corner is a vertex with an angle and a radius. Half of the corners turn 80 degrees or more, as on real
   circuits, and some seeds like a folded lap whose roads run side by side. The angles are adjusted until
   the lap turns round exactly once, and the lengths of straights and links are solved by least squares
   so that the loop closes, each within a fifth of what the story wanted.
3. **Corners and links.** Straight lines between perfect arcs are what gave a drawn circuit away. On laps of real ones
   18 % of the road bends so gently that nobody calls it a corner (radius 500 to 2500 m), on ours it was 8 %. So most links now bend a little, some one way and
   back, and named straights as much as still counts as straight; only the start straight is dead straight. Two corners close
   together that turn the same way often keep turning between them: one corner with two apexes. Corners tighten and open more
   than before, and the second hairpin of a lap is wider than the first.
4. **The judge** (`circuit_quality.py`) gives half of its points for straights, turning, corners and for how
   much the corners of a lap differ. Scored as their own family, the
   14 real laps get 83 to 100 points (middle 90), 60 new plans 85 to 100 (middle 94). The targets were set from
   the same 14 laps the score was checked on: there is no lap held back.
5. **The land.** Every plan that comes near the top is laid into three lands, and each land is chosen from up to
   44. The large shape is laid through a place where the seed's signature can have it. Where more crests hide the road than
   the seed may have, the road cuts through the smallest of them, as a road builder would. Lands with more than four
   hollows or about three changes of slope per km lose points, and so do lands without one large shape or without small ups and downs.
   A crest in one of the first two heavy braking zones costs points too: that is where a full field arrives side by side.
   The start plateau may lie at any height. Then the lap is driven again: a pass and an answer that the hills took away counts as lost.
6. **The game's own furniture.** `--check "node tools/venue-check.mjs"` asks the game to lay out its boards, posts, fences and
   cameras on a finished circuit. If two of them end up in each other, the next candidate is built.

## 5. Results and what is open

60 plans (seeds 970000 to 970059) and 30 finished circuits (970000 to 970029), all fresh seeds:

| Target | Plans | Finished, with hills |
|---|---|---|
| Second straight at least 300 m in the middle, none of power, flowing, stadium below 250 m | 419 m; 0 of 31 below | 472 m; 0 of 16 below |
| Degrees per km inside 178 to 335 on 85 % | 98 % | 93 % |
| Middle corner at most 3.6 s with the judge's old car, which is 4.2 s as driven in the game | 4.1 s in the game | 3.5 s; 4.1 s in the game |
| Evenness at least 0.58 | 0.63 | 0.65 |
| Laps 3.4 to 5.2 km | 3.9 to 5.2 km | 3.7 to 5.2 km |
| Difference between corners at least 1.0 | 0.87 without hills | 1.05 in the middle, but only **60 % of circuits** reach 1.0 |
| Two passing places on 90 % | 100 % | 100 % |
| A pass and an answer on half of power and stadium | 16 of 20 | 6 of 10 |
| Two principles as signature | | both held on 30 of 30 |
| Blind places: three at most where the crest is the signature, two elsewhere | | 30 of 30 |
| No wrong lean where cars arrive faster than 125 km/h | | 30 of 30 |
| At least 12 m wide on power, technical, flowing and stadium circuits | | all |
| Last corner at most 8 s, as driven in the game | | all |
| Blind judging against real maps, ours found at most 65 % | | **open**, see below |
| World gate, venue rules | | 30 of 30, 30 of 30 |

- **An independent judge** built another 60 plans and 30 finished circuits (seeds 655100 to 655159) and accepted them, with 7.5
  of 10 for the fun of driving. On his 30, both principles held on 29, blind places stayed inside the limit on 29, one bend of 22 degrees
  leaned out at 284 km/h, and one circuit had its first stop behind a crest. All three came from last-resort candidates or from
  gentle bends within a straight. Since then such a bend falls to its own inside, a circuit with a blind first stop comes last of all, and the
  camera rule, which only matters in a town, no longer turns mountain circuits down. In cut-outs of 1.1 km he found 14 of 24 of ours
  and took 10 of 24 real ones for ours; with heights 19 of 24, but he knew most of the real pieces by name. In 36 races of three laps
  with eight cars, 2 cars retired, both at a hairpin right after the start.
- **Telling them from real ones.** Cut-outs of 1.1 km, real driven lines and ours mixed: the builder himself found 18 of 36 of
  ours in three rounds during this work, which is guessing. He is no fresh judge, so the target stays open. A plain classifier does find a difference, as before: 73 % of our
  finished circuits by the line and 87 % with the heights (and it calls 43 % of the real laps ours); from round to round and
  set to set it said anything between 42 and 89 %. On cut-outs it finds 75 %, where it found 87 % before links bent. What
  is left: fewer corners with two apexes and fewer that tighten, less relief, and hardly any roads that run side by side
  (real laps have 7 % of their length within 90 m of another leg in the middle, ours nothing).
- **Blind places.** 21 of 26 corners behind a crest have a bank of people that is seen over the crest from 25 m
  before it hides the road. The bank stands on the outside of the corner; the file has no field for other marks. On 3 of 30
  circuits one of the first two heavy stops still begins behind a crest.
- **Speed over the crests.** `tools/crest-check.mjs` drives the game's controller harder and harder until it leaves
  the road. On its quickest clean lap the four tyres together never carried less than 0.87 of the car's weight on the six samples, and at every
  crest 1.9 times or more (the live circuit of the same car: 0.99 and 1.3). The target is worded that way because a single wheel does hang in the
  air: for 2 to 7 s of a lap, 6 s on the live circuit, nearly always in a slow corner. That is a habit of the car. The judge's laps of the six samples are between as quick as that lap and 8 % quicker; on one of them, 940005, the controller
  only manages a clean lap at an easy pace.
- **Races.** `tools/field-check.mjs` puts a car of the referee's kernel among seven rivals. 30 races on 18 finished circuits: nobody
  retired (3 of 16 races before had retirements), and in one race rivals touched a wall. The kernel car does not look at others and
  left the road for good in 4 of the 30, as it did in 2 of 3 on the live circuit.
- **Banking that grows toward the outside** cannot be built: a track file has one plane across the
  road at each sample. The `banked` corner is wide and evenly banked.
- **Lap length and the land.** Land far from the road is drawn in cells of 25 m, and heights are rounded to
  4 mm. The most any of the 30 needed is 24 400 terrain vertices, under the old limits of 27 000
  and 51 000 triangles. Zipped, a circuit is 590 to 740 KB (the two live ones: 543 and 694 KB).
- **The venue rules.** One circuit in five used to fail because the game put two things of its own into each other. That is code of
  the game (`world-colliders.js`). The generator now asks it first (`tools/venue-check.mjs`, under a second) and moves on.
- **Time.** 39 to 227 s per circuit on the development PC with two at a time, 85 s in the middle; one sample took 309 s. `tools/design_circuit.sh` allows 10 minutes.
- **Street circuits.** Concrete now begins at the apex on the outside of a corner, 1.8 m from the side of a car on the
  line at most exits. Closer is not possible while a kerb of 1.1 m lies there. Tyre rows still stand 7.4 m
  out, because the game's floodlights behind them would stand in its own fence otherwise. In pictures from the cockpit the
  narrow stretch and the wall inside a fast bend look mild: the wall is 1.2 m high.
- Gravel within 2 to 3 m of fast exits and a road with a past belong to the surface work
  (docs/DRIVING-NEXT.md sections 5 to 9), not to the plan.

## 6. Sources

- FIA Appendix O, 2023: https://www.fia.com/sites/default/files/appendix_o_2023_published_31.08.2023.pdf
- Tilke on design: https://www.porsche.com/stories/design/hermann-tilke-how-to-design-a-racetrack and https://www.espn.in/racing/story/_/id/39576811/what-makes-good-racetrack
- Height: https://mercedesamgf1.com/news/the-impact-of-track-elevation-in-f1 and https://www.racefans.net/2020/10/23/the-design-lessons-f1-is-hoping-to-learn-at-algarves-three-dimensional-track/
- Linked bends: https://www.motorsportmagazine.com/articles/single-seaters/f1/return-to-f1s-playground-why-drivers-rate-suzuka-as-their-favourite-track
- A loaded corner: https://www.autosport.com/f1/news/analysis-the-magic-of-turn-8-4445317/4445317/
- Banking for two lines: https://www.pmw-magazine.com/news/development-of-the-zandvoort-gp-circuit.html
- A pass and an answer: https://www.formula1.com/en/latest/article/drivers-predicting-aggressive-bahrain-strategies-after-drs-zone-addition.39q2U8vXlKeE1b85oVnDMj
- Pacing in racing games: https://34bigthings.com/a-word-on-racetrack-design/
