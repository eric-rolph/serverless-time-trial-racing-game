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
work (18 plans) and now (60 plans of seeds 941000 to 941059, flat, before the land):

| Measure | Real circuits | Before | Now |
|---|---|---|---|
| Lap length | 5.1 km (3.1 to 6.9) | 3.5 km | 4.4 km (3.6 to 5.1) |
| Corners per km | 2.6 (1.9 to 3.5) | 3.0 | 2.9 |
| Degrees turned per km | 261 (141 to 353) | 334 | 236 |
| Longest straight | 677 m (274 to 1208) | 549 m | 621 m |
| Second-longest straight | 437 m (252 to 916) | 85 m | 400 m |
| Third-longest straight | 273 m (166 to 552) | 36 m | 253 m |
| Time in the middle corner | 3.4 s (2.0 to 4.9) | 4.3 s | 3.3 s |
| Slowest tenth of the corners | 92 km/h (75 to 116) | 73 km/h | 97 km/h |
| Evenness of a corner (1 = a perfect arc) | 0.64 (0.55 to 0.70) | 0.51 | 0.55 |
| Corners that follow within a second | 52 % (25 to 67) | 70 % | 50 % |
| Changes of direction from corner to corner | 71 % (25 to 86) | 85 % | 73 % |

Two rows of the first study did not survive this second reading. "How different the corners of one lap
are" was 1.18 for real laps and 0.86 for ours, but the real figure contained slopes and ours did not;
with the same car and no slopes real laps have 0.76 and the old plans had 0.86. And the old generator's
corners were not uneven because of its road: see section 5.

## 2. What the great ones have, as principles

| Principle | Rule for the generator | In the code |
|---|---|---|
| A rhythm that has to be earned | 3 to 6 linked fast bends whose radii change, so it is no slalom | `esses` piece, signature `rhythm` |
| One corner everybody talks about | One loaded corner of 300 to 650 m taken fast. Not on every circuit | `loaded` piece, signature `great` |
| A pass and an answer | Two stops in a row, each after a real straight, 5 to 13 s apart | `=answer` gap, signature `answer` |
| The corner before the straight decides | The exit onto the longest straight opens, or climbs | `decider` piece, signature `decider` |
| Room for two lines | One wide, steeply banked corner at the end of a straight | signature `banked` |
| The third dimension | A dip into a fast climb | hill site `hollow`, signature `compression` |
| Not seeing | A crest that hides the next corner | hill site `brow`, signature `crest` |
| A downhill or falling stop | A heavy stop on a falling road | hill sites `downhill braking`, `falling` |
| A steep climb to a stop | Braking uphill, wide entrance | hill site `uphill braking`, signature `uphill` |
| A plunge | The road drops down a long straight | hill site `plunge` |
| Many ups and downs, not one hill | Changes of slope per km are counted as well as total height | `swings` in the judge |
| Rest | 4 s or more of nearly nothing at least twice a lap | `rests` in the judge |

Every seed gets two of these as its signature (`circuit_designer.signature_for`): one that the plan
makes and, where the character has hills, one that the land makes. The first is never the neighbouring
seed's, so two seeds in a row never share both. A finished circuit's `track.json` and `track.meta.json`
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
- A corner that leans the wrong way only where cars arrive at 125 km/h or less.

## 4. How a lap is made now

`circuit_designer.py` no longer grows an outline and bends every link. It tells the lap first:

1. **The story.** Each character has two stories: straights, the stop at the end of each, what happens
   between them, and the corner that decides the speed down the next straight. The seed's signature
   picks among the alternatives and adds what is missing.
2. **The outline.** Every corner is a vertex with an angle and a radius. The angles are adjusted until
   the lap turns round exactly once, and the lengths of straights and links are solved by least squares
   so that the loop closes, each within a fifth of what the story wanted.
3. **Corners and links** as before, but links stay straight. A few of the longer links that are no
   named straight become one lazy arc.
4. **The judge** (`circuit_quality.py`) gives half of its points for straights, turning and corners
   as real laps have them. Scored as their own family, the 14 real laps get 84 to 100 points (middle
   96); the 18 plans of the old generator get 47 to 83 (middle 62) and 60 new plans 85 to 100 (middle 96).
   The old score gave real laps and old plans both about 70. The targets were set from the same 14 laps the score was checked on: there is no lap held back.

## 5. Results and what is open

Measured on 30 finished circuits (seeds 941012 to 941035 and one of each character), with hills:

| Target | Result |
|---|---|
| Second straight at least 300 m in the middle, none of power, flowing, stadium below 250 m | 385 m; 0 of 15 below |
| Degrees per km inside 178 to 335 on 85 % | 97 % |
| Middle corner at most 3.6 s | 3.5 s |
| Evenness at least 0.58 | **0.53, not met** |
| Laps 3.4 to 5.2 km | 3.9 to 5.0 km |
| Difference between corners at least 1.0 | 1.11 in the middle, 63 % of circuits |
| Two passing places on 90 % | 100 % |
| A pass and an answer on half of power and stadium | **4 of 10 finished; 16 of 21 as plans** |
| Two principles as signature | both built on 25 of 30, one on 5 |
| Blind judging against real maps | **not done** |
| Guide lap, race with eight cars | six circuits, one per character: all pass the world gate; 90 races, nobody retired |

- **Evenness.** The road's own corners have 0.64 to 0.69. The judge's racing line turns in earlier
  and unwinds later than drivers do, and on that line the figure falls to about 0.55. To meet the
  target the line model has to change, not the road. Not done.
- **Banking that grows toward the outside** cannot be built: a track file has one plane across the
  road at each sample. The `banked` corner is wide and evenly banked.
- **Blind crests have no landmark of their own yet.** The file has no field for one.
- **Lap length and the land.** A lap of 5.0 km in a circle of 900 m needs 33 500 terrain vertices and
  62 000 terrain triangles; the limits were 27 000 and 51 000 and are now 34 000 and 64 000. Files
  grow from 1.2 to 1.9 MB to 2.0 to 2.8 MB. What the larger land costs to draw on the slowest
  supported computer has not been measured. The referee's limit is far away: guide laps take 83 to
  108 s of the 135 s the gate allows.
- **The venue rules** (`worker/test/race-day-and-pits.test.ts`) passed 20 of 24 finished circuits
  that had passed the world gate. The rotation builds six variants for this reason. Street circuits
  failed four times in five at first: the game's floodlights behind a tyre row 4.6 m from the road
  stood in its own fence. Street tyre rows now stand 7.4 m out like the others, and five of five pass.
  How often the old generator's circuits failed these rules was measured on three street circuits
  only (one failed).
- Gravel within 2 to 3 m of fast exits, walls within half a metre of the line and a road with a past
  belong to the surface work (docs/DRIVING-NEXT.md sections 5 to 9), not to the plan.

## 6. Sources

- FIA Appendix O, 2023: https://www.fia.com/sites/default/files/appendix_o_2023_published_31.08.2023.pdf
- Tilke on design: https://www.porsche.com/stories/design/hermann-tilke-how-to-design-a-racetrack and https://www.espn.in/racing/story/_/id/39576811/what-makes-good-racetrack
- Height: https://mercedesamgf1.com/news/the-impact-of-track-elevation-in-f1 and https://www.racefans.net/2020/10/23/the-design-lessons-f1-is-hoping-to-learn-at-algarves-three-dimensional-track/
- Linked bends: https://www.motorsportmagazine.com/articles/single-seaters/f1/return-to-f1s-playground-why-drivers-rate-suzuka-as-their-favourite-track
- A loaded corner: https://www.autosport.com/f1/news/analysis-the-magic-of-turn-8-4445317/4445317/
- Banking for two lines: https://www.pmw-magazine.com/news/development-of-the-zandvoort-gp-circuit.html
- A pass and an answer: https://www.formula1.com/en/latest/article/drivers-predicting-aggressive-bahrain-strategies-after-drs-zone-addition.39q2U8vXlKeE1b85oVnDMj
- Pacing in racing games: https://34bigthings.com/a-word-on-racetrack-design/
