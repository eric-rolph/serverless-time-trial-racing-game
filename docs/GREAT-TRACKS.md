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
work (18 plans) and now (30 finished circuits, seeds 980000 to 980029, with their hills):

| Measure | Real circuits | Before | Now |
|---|---|---|---|
| Lap length | 5.1 km (3.1 to 6.9) | 3.5 km | 4.5 km (3.7 to 5.2) |
| Corners per km | 2.6 (1.9 to 3.5) | 3.0 | 2.8 |
| Degrees turned per km | 261 (141 to 353) | 334 | 288 |
| Longest straight | 677 m (274 to 1208) | 549 m | 674 m |
| Second-longest straight | 437 m (252 to 916) | 85 m | 422 m |
| Time in the middle corner | 3.4 s (2.0 to 4.9) | 4.3 s | 3.5 s |
| Evenness of a corner (1 = a perfect arc) | 0.64 (0.55 to 0.70) | 0.51 | 0.64 |
| Corners that open toward the exit | 34 % | | 30 % |
| Corners that follow within a second | 52 % (25 to 67) | 70 % | 50 % |
| Changes of direction from corner to corner | 71 % (25 to 86) | 85 % | 69 % |
| Height carried by the two longest waves of the lap | 0.89 (0.44 to 0.95) | 0.50 (first version of the new generator) | 0.87 (0.66 to 0.96) |

The heights of the real laps are integrated from an accelerometer. Two of them were checked against a height
sensor and agree; the others are less certain, above all in small bumps.

Two rows of the first study did not survive this second reading. "How different the corners of one lap
are" was 1.18 for real laps and 0.86 for ours, but the real figure contained slopes and ours did not;
with the same car and no slopes real laps have 0.76 and the old plans had 0.86. And the generator's
corners were not uneven because of the road but because of the judge's racing line: it had the least bending in the
mean of squares, which turns in too early and winds a corner tighter and tighter. `racing_line()` now lowers the
mean of the fourth power, the power at which the car of the game laps quickest (4 % quicker than before), and
makes bending dearer behind an apex than before it, so that one corner in three opens, as on real laps.

## 2. What the great ones have, as principles

| Principle | Rule for the generator | In the code |
|---|---|---|
| A rhythm that has to be earned | 3 to 6 linked fast bends whose radii change, so it is no slalom | `esses` piece, signature `rhythm` |
| One corner everybody talks about | One loaded corner of 300 to 650 m taken fast. Not on every circuit | `loaded` piece, signature `great` |
| A pass and an answer | Two stops in a row, each after a real straight, 5 to 13 s apart | `=answer` gap, signature `answer` |
| The corner before the straight decides | The exit onto the longest straight opens, or climbs | `decider` piece, signature `decider` |
| Room for two lines | One wide, steeply banked corner at the end of a straight | signature `banked` |
| The third dimension | A valley across the road: a dip into a fast climb | signature `compression` |
| Not seeing | A ridge that hides the next corner; three blind places at most, each with a bank of people behind it | signature `crest`, `Places.behind_crests` |
| A downhill or falling stop | A hillside laid through a heavy stop, falling | signature `falling` |
| A corner that tilts the wrong way | The second of two slow corners leans out by 2 to 3 % | `falloff` piece |
| A steep climb to a stop | A hillside laid through a stop, climbing | signature `uphill` |
| A plunge | A hillside laid through a long straight, falling | signature `plunge` |
| One shape of land that defines the lap | One hillside, ridge, valley or knoll carries most of the height, with two small hills at most and small waves on top | `Land._large`, `shape1` in the judge |
| Rest | 4 s or more of nearly nothing at least twice a lap | `rests` in the judge |

Every seed gets two of these as its signature (`circuit_designer.signature_for`): one that the plan
makes and, where the character has hills, one that the land makes. The first is never the neighbouring
seed's, so two seeds in a row never share both. A hill counts as signature only where it was made for it and
only if it is the strongest of its kind on the lap (`circuit_quality.signature_held`). A finished circuit's `track.json` and `track.meta.json`
say which of the two the built road really has (`signature`).

Each character has a real family, and its targets in `circuit_quality.TARGETS` come from that family:
power (long straights, few corners), flowing (fast linked bends), technical (medium corners in chains),
stadium (stop and go, repeated passing places), mountain (a climb, a blind top, a plunge), street
(right angles, blocks, one very long run).

## 3. Rules every new circuit meets (FIA Appendix O, 2023 text)

- Lap at most 5.25 km; no straight near the 2 km limit.
- 15 m wide on the grid and through the first corner, width changes by at most 1 m in 20 m, 250 m or
  more from the line to the first corner. Mountain and street circuits may be narrower than 12 m.
- Start straight at most 2 % steep.
- Straights fall 1.8 to 2.5 % to one side, by character, toward the lower side of the land, and gentle bends at
  least as much toward their inside. Each straight keeps its side. Two exceptions: the start area is
  level across, because grid, pit lane and boxes stand on one plateau, and within about 30 cm of the
  lap's lowest point the fall is less, because the low shoulder may not sink under the ground plane.
- Banking at most 10 %. Exception: the one corner of a `banked` signature, up to 12.4 %.
- A corner that leans the wrong way only where cars arrive at 125 km/h or less: the second of two slow corners.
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
3. **Corners and links** as before, but links stay straight. A few of the longer links that are no
   named straight become one lazy arc.
4. **The judge** (`circuit_quality.py`) gives half of its points for straights, turning, corners and for how
   much the corners of a lap differ. Scored as their own family, the
   14 real laps get 80 to 98 points (middle 90), 60 new plans 83 to 99 (middle 92). The targets were set from
   the same 14 laps the score was checked on: there is no lap held back.
5. **The land.** Every plan that comes near the top is laid into three lands, and each land is chosen from up to
   44. The large shape is laid through a place where the seed's signature can have it. Lands with more than three blind
   places, four hollows or about two changes of slope per km lose points, and so do lands without one large shape.
   The start plateau may lie at any height. Then the lap is driven again: a pass and an answer that the hills
   took away counts as lost.

## 5. Results and what is open

60 plans (seeds 980000 to 980059) and 30 finished circuits (980000 to 980029), all fresh seeds:

| Target | Plans | Finished, with hills |
|---|---|---|
| Second straight at least 300 m in the middle, none of power, flowing, stadium below 250 m | 420 m; 0 of 30 below | 422 m; 0 of 14 below |
| Degrees per km inside 178 to 335 on 85 % | 93 % | 97 % |
| Middle corner at most 3.6 s | **3.7 s** | 3.5 s |
| Evenness at least 0.58 | 0.61 | 0.64 |
| Laps 3.4 to 5.2 km | 3.8 to 5.2 km | 3.7 to 5.2 km |
| Difference between corners at least 1.0 | 0.80 without hills | 1.03 in the middle, 60 % of circuits |
| Two passing places on 90 % | 100 % | 100 % |
| A pass and an answer on half of power and stadium | 14 of 19 | 7 of 9 |
| Two principles as signature | | both held on 21 of 30, one on 9 |
| At most three blind places, four hollows | | 83 %, 100 % |
| Blind judging against real maps | | **not repeated with a person**, see below |
| World gate | | 30 of 30 |
| Venue rules | | 22 of 30 |

- **Telling them from real ones.** A plain classifier, trained on all laps but one and asked about that one, finds
  73 % of ours by the line alone and 80 % with the heights (it found 81 % by the line without evenness, and all with
  it, before). The aim is 65 %. What is left: real laps have more relief and more small bumps, partly an
  effect of how the real heights were recorded.
- **Blind places.** 34 of 43 corners behind a crest have a bank of people that is seen over the crest from 25 m
  before it hides the road. The bank stands on the outside of the corner; the file has no field for other marks.
- **Speed over the crests.** `tools/crest-check.mjs` drives the game's controller harder and harder until it leaves
  the road and reads the load on the tyres over every crest on the quickest clean lap. On one circuit of each
  character that lap was between 5 % quicker and 4 % slower than the rivals' author lap (the hardest level is
  another 1 to 3 % quicker), and the least load at a crest was 1.3 times the car's weight. 105 races with seven cars
  on them: nobody retired, no barrier was hit.
- **Banking that grows toward the outside** cannot be built: a track file has one plane across the
  road at each sample. The `banked` corner is wide and evenly banked.
- **Lap length and the land.** Land far from the road is drawn in cells of 25 m, and heights are rounded to
  4 mm. The most any of the 30 needed is 24 300 terrain vertices (about 44 000 triangles), under the old limits of 27 000
  and 51 000. Zipped, a circuit is 580 to 740 KB (the two live ones: 543 and 694 KB).
- **The venue rules** (`worker/test/race-day-and-pits.test.ts`) reject 8 of 30 finished circuits, every time because
  the game puts two things of its own into each other (a marshal post and a board, a board and a rail, a
  building and a rail) or a camera a few millimetres too far out. That is code of the game
  (`world-colliders.js`), not of the generator. The rotation builds six variants for this reason.
- **Street circuits.** Concrete now begins at the apex on the outside of a corner, 1.8 m from the side of a car on the
  line at most exits. Closer is not possible while a kerb of 1.1 m lies there. Tyre rows still stand 7.4 m
  out, because the game's floodlights behind them would stand in its own fence otherwise.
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
