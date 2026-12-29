# Comparing pit sites

29 December 2026 · Steward · S3, D05.1, D06.1, D10.1, D15.1, D17.1, D18.1, D24.1, D28.1, D29.1, C.1 and H.1. Local design study on `17c02db`, world 5.

The normal planner tries the left grandstand first, then sites the pits opposite. That put **all 13** packaged lanes on the right. Hash bits choose the entry and exit shapes independently, but changing profiles alone does little to vary the side. The offline comparison now tries the opposite starting preference as well. Each plan rebuilds the stands, pits, barriers and track furniture on the same terrain. Keep the actual side and any fallback in the report.

The [São Paulo event notes §7](https://www.fia.com/system/files/decision-document/2026_sao_paulo_grand_prix_-_race_directors_competition_notes.pdf#page=5) describe a left entry with two distinct bollards. The [Japanese event notes §16](https://www.fia.com/system/files/decision-document/2026_japanese_grand_prix_-_race_directors_competition_notes_v2.pdf#page=6) identify a right entry and an exit boundary extending past the second safety-car line. These examples motivate checking the approach before the split and traffic space after the merge. Apex keeps its own geometry, markings and rules.

## Repeat the comparison

From the repository root with the usual dependencies, run these under the shared queue where applicable.

```sh
node tools/pit-approaches.mjs > sites.jsonl
node tools/pit-approaches.mjs assets/tracks/gp/track.bin assets/tracks/club/track.bin
node tools/pit-traffic.mjs --all --json > official.json
node tools/pit-traffic.mjs --all --preview-left --json > left.json
node tools/pit-traffic.mjs --all --wet --json > official-wet.json
node tools/pit-traffic.mjs --all --wet --preview-left --json > left-wet.json
cd worker
npm test -- --maxWorkers=1 test/pit-approaches.test.js test/pit-entry-paint.test.js test/pit-route.test.js test/pit-stripes.test.js
```

The first command emits a row per distinct packaged TRK1. Explicit paths replace that set. Keep the input hash, world version, both packed collider digests and reasons for holding any site. These advisory reports never enter weekly scoring. The traffic test fails if it cannot obtain the requested side. A preview changes collision geometry and has no playable identity. Introducing it in a game requires versioning and validation across server, room, replay and archived records, including local practice.

### Compare wet traffic

Keep dry qualifying, seeds and grid positions identical across sides. In the scheduled test, start the rivals on wets with the wet pace plan and force the same staggered stops as in the dry. This synthetic case checks routine wet service. In automatic mode switch the track to wet halfway through the first reference lap by time, leaving seven rivals on slicks. The live AI chooses the stops. Require seven weather calls, active wet plans on approach, wet tyres at each release and all seven finishing on wets. The JSON reports the switch tick at 400 Hz, weather calls and wet stops separately.

Both modes retain the existing swept vehicle, speed limit, service and lap checks. They exercise the AI planner and pit paths without a player, spray, a changing water film or four-wheel vehicle dynamics.

## What to hold

- `flags` identify missing or substituted sites, an absent opposing stand, folded travel, incomplete measurements and failed geometry screens. Hold grades above 12% between waypoints, or horizontal turns demanding over 16 m/s² at limiter speed. The latter uses the rival planner's lateral budget at a common speed to identify tight bends. Neither test measures actual suspension or player loads.
- Sweep a 5.6 × 2 m rectangle along each entry, through-lane and exit chord against placed colliders and packed track props. Hold any projected separating margin below 0.20 m. This catches posts between waypoints. It is a plan-view check with fixed heading per chord. Elevation separation, rotation at joins, box manoeuvres and passing require separate review.
- `review` marks an approach when the circuit guide or either nominal AI line lies within 3.6 m of the pit-side edge. This extends the [marking clearance](TRACK-TEST.md#finding-pit-entry-from-the-cockpit) as a review trigger. Take the minimum at track stations up to 50 m upstream of the fork and downstream of the merge. The AI lines are dry and wet targets at default scale. Actual traffic can yield or take other lines. These are Apex study thresholds.

## Results and limits

The 34 packaged folders contained 16 distinct circuits. Ten had ordinary approaches, three had short legacy bends and three lacked lanes. Both sites fitted the ten, with five parallel, three dogleg and two taper entries. Exits comprised four doglegs, three tapers, two sweeps and one parallel. No automatic side fallback occurred here. A synthetic blocked stand forced fallback and the check retained that reason. Across both sites the lowest projected margins were 1.842 m on entry, 0.810 m through the lane and 1.309 m on exit. Maximum grade was 5.509%. Seven of the ten sites on each side raised at least one line review.

Minimum exit distance to the pit-side edge in metres, existing right then preview left.

| Layout | Guide | Dry AI | Wet AI |
|---|---:|---:|---:|
| Club | 6.72 → 2.23 | 1.47 → 8.44 | 3.41 → 6.55 |
| Grand Prix | 5.00 → 5.00 | 5.96 → 3.78 | 5.43 → 4.45 |
| 916937 | 3.32 → 7.38 | 8.96 → 3.85 | 7.69 → 5.40 |

The guide alone would suggest opposite choices to dry AI on Club and 916937. Inspect both bends. In static local Chrome at 1600 × 900, high, midday, the new side showed upright PIT lettering and forward chevrons on all three. The 100 m board at Club left looked close. Its sampled footprint corners were at least 0.58 m beyond the outer pavement edge. Check sightlines in motion, rain and traffic before considering promotion.

Keep `dev3`, `dev4` and `dev5` as rejected legacy controls. Their measured right exit grades reached 134.04%, 154.96% and 191.72%. Left previews reached 253.20%, 252.92% and 263.30%, with entry margins of −1.54, −1.16 and −1.16 m. The measurements show waypoint height jumps and projected overlaps. No traffic simulation ran on those legacy fixtures. The three street 916942 variants also received a separate pit screen. Their results cannot clear the [existing venue rejections](STOCK-AR01.md).

The two dry CPU traffic runs used Club, GP, 916937 and 916938, seeds 67, 3 and 17, scheduled and automatic strategies. Each side produced 144 stops and 168 rival finishes over 24 ten-lap cases, with zero swept overlaps in the checked zones. Longest visits were 20.255 s right and 20.213 s left. The player was excluded and driver mistakes disabled. All 19 official collider and pit-route digests matched the prechange capture. Twelve [stock v3 replays](STOCK-AR01.md) matched over 459,568 ticks.

The paired wet runs used the same 24 cases per side. Each side had 72 scheduled wet services and 84 weather calls resulting in 84 changes to wets. All 168 rivals finished on wets on each side. No swept overlap was detected in the checked zones. Longest automatic visits were 25.453 s right and 25.450 s left. The scheduled maxima were 18.685 s and 19.663 s respectively.

Keep large-seed coverage, moving wet player traffic, simultaneous releases, full venue clearance, physical driving and human recognition open. No scoring, public layout or runtime setting changed.

## Comparing independent profiles on each side

29 December 2026 · Local preview on `3ce609b`, world 5.

Run `node tools/pit-approaches.mjs --profiles > profiles.jsonl` under the shared queue. Optional TRK1 paths follow the flag. Each row records all 32 requests, including rejected sites. Rebuild the entire candidate with `previewPitSide(bytes, request.sideOut, request)`. Never transplant a path into an existing world.

Each fit uses the screens above. Reject a shortened profile, missing approach paint, a waypoint or box centre more than 1 mm off sampled ground, or less than 0.20 m separating the stationary car from an obstacle in any stall. The sweep includes physical walls and signboards. Rank clear fits by the least of six distances to the pit-side edge, rounded to millimetres. Prefer fewer changes on ties. The shortlist keeps one entry per viable side and exit.

- `retain` keeps the original if its route and packed colliders match a clear fit.
- `preview` suggests a new arrangement for inspection.
- `hold` leaves the original in place, including a missing lane, and clears nothing.

Of 320 requests on ten ordinary packaged tracks, 113 cleared both screens. Three circuits cleared on the original, four with side choice alone and six with independent profiles. Club and weeks 902648, 902650 and 902651 still raised line reviews. All 192 requests on the six legacy or missing sites failed.

On six further generated controls, five retained the original and 931246 v0 improved from 2.629 to 6.650 m in preview. These are pit screens only. The separate 931246 v1 venue rejection stands. Default and both existing side-only results matched the baseline across all 22 tracks.

| Layout and entry | Original minimum (m) | Sweep exit (m) | Taper exit (m) |
|---|---:|---:|---:|
| Circuit 1, dogleg | Right 2.138 | Left 4.978 | Left 4.345 |
| 916937, taper | Right 2.790 | Left 4.382 | Left 3.851 |
| 902649, parallel | Right 3.080 | Right 4.964 | Right 4.260 |

Sweeps left more edge room here. The longer tapers reduced estimated lateral demand at 80 km/h from 12.45–12.47 to 5.82–5.83 m/s². These are geometry estimates. On the six previews, 658 wheel-path rays beyond the feathered tips hit the deck. All 12,288 sampled stripe triangle centres and 42 sampled pads cleared the pavement. All 168 sign placements matched physical boards.

The local AI check repeated seed 67 on these three layouts with original, sweep and taper exits in dry and wet conditions. Across 18 ten-lap runs with colliders, seven Club rivals completed 126 finishes and 108 stationary services. No barrier hits or swept overlaps in the checked pit zones were recorded. Whole-race contacts in original, sweep and taper order were 4, 6 and 9 dry and 2, 2 and 2 wet. Keep the dry contact increases open for review.

## Interrupted paint at the pit openings

On Club the white boundary broke into a thin spike 100.4 m before the pit origin, 7.88 m in from the garage baseline. The renderer sampled terrain every 0.32 m or less along each stripe. The asphalt spanned longer chords across the same dip. The paint now checks the height of the actual pavement triangle at each stripe vertex as the mesh is built. It keeps at least 12 mm there to clear creases between vertices. The stencil on the main straight, strip width, dashes, depth bias and material are unchanged.

The regression test casts downward from triangle centres and across quad diagonals on Club and both sides of 916938. Before the change the lowest Club centre lay 10.29 mm under the deck. On 916938 the right entry and exit centres reached −4.56 and −2.36 mm. Both left checks also failed. The 6 mm trial cleared the vertices but missed some diagonals.

The local comparison expanded this to ten ordinary packaged layouts and street 916942 variant 2 on both sides. It intersected the projected paint and deck triangles in plan view and evaluated the vertical difference at each intersection polygon vertex. Across 51,236 paint triangles, 290 crossed below a deck before and zero after. Minimum offset went from −14.00 to +3.21 mm, maximum stayed 29.46 mm. The deck positions, indices and paint X/Z coordinates matched exactly. This checks only shared surface area. Ends extending past a throat and the separate straight apron require their own checks.

After fixing the offsets, a separate holdout used both sides of street 916942 variants 0 and 1. Of 8,912 paint triangles, 122 crossed below the deck before and zero after. Minimum offset went from −22.16 to +2.97 mm. Both venues remain rejected for their unrelated floodlight overlaps.

In local Chrome, High at 1600 × 900 with midday lighting, use the same frozen camera for old and new heights. Aim at the listed boundary and compare the central 800 × 450 pixels with the paint turned off, counting RGB absolute differences totalling over 64. These are static diagnostic views. The lower camera was 1 m above the lane centre and 6.5 m upstream.

| Boundary | Along / outward (m) | Visible pixels, inspection | Visible pixels, lower camera |
|---|---:|---:|---:|
| Club entry | −100.42 / −7.88 | 23,362 → 45,208 | 5,396 → 5,631 |
| 916938 entry | −58.62 / −7.78 | 24,010 → 36,970 | 6,049 → 6,263 |
| 916938 exit | +100.53 / −7.86 | 10,923 → 29,454 | 4,757 → 5,008 |
| 916936 entry | −58.59 / −7.78 | 23,499 → 36,940 | 6,060 → 6,282 |

All eight views retained the same scene draw counts, with one paint draw and unchanged triangle counts. The revised paint masks matched a final paint pass with the depth buffer cleared. This corrects visible clipping in these views. Moving recognition in spray, night lighting and low settings still need review.

## Following a queue in a local race

Run `npm test -- --maxWorkers=1 test/pit-following.test.js` in `worker`. The seven driving cases use the stock AR-01 at 400 Hz, an occupied last stall, a second rival waiting or slowing for it and a player aiming down the lane. The remaining checks cover the app handoff, observation boundary, lane exit, manual controls and shared pit commands.

On wet Club, with a stationary rival first seen 32.22 m ahead, the old automatic limiter waited until 18.55 m to apply more than 1% brake. The player hit the car at 9.89 m/s. The local assist now accounts for the other car braking, the time to build pressure and the surface loaded by the simulation. Braking started at 26.00 m and the smallest centre gap was 6.53 m. A harder driver input still wins.

Local comparison against `e5af371`, kernel `7729201e`. Stage the queue when the player reaches the listed distance along the lane. The player starts 2 m inside the speed line and ramps to full requested throttle except where noted. Run wet and dry, stopped and moving traffic. Count a run once at the first player contact or end it at the exit speed line.

| Set | Layouts and sides | Queue appears at (m) | Moving rival | Contacts before → after |
|---|---|---|---:|---:|
| Development | Club, GP, 916937, 916938 on the right | −20, −16, −12, −8 | 12 m/s | 48 → 0 of 64 |
| Regression after tuning | 916936, 902651, 902636 on both sides | −18, −14 (62% throttle), −11, −8 | 12 m/s | 64 → 0 of 96 |
| Fresh check | 902648, 902649, 902650 on both sides | −17, −15 (72% throttle), −13 | 10 m/s | 47 → 0 of 72 |

The revised controller kept at least 6.48 m between centres in all 192 ordinary runs. None had a wheel below −0.90 signed slip ratio above 4 m/s. The 40 deliberately late cases at −8 m had 29 contacts before and none after, but 21 still crossed that slip threshold and the smallest gap was 4.92 m. This measure flags severe slip. It does not establish a stationary wheel.

These 232 comparisons use medium tyres with wear off. A separate set used each layout on both sides, soft tyres in the dry and medium in the wet with the ten-lap race wear rate. The moving rival arrived at 11 m/s. At −19 and −12 m, contacts fell from 88/160 to zero and none of the revised runs crossed the slip threshold. At −8 m, contacts fell from 46/80 to zero, with severe slip still present in 42. In an additional wet check at −11 m, two of 40 runs showed severe slip.

A final check used Club, 916937, 902651 and 902648 on both sides with the same race settings, moving speed 9 m/s. At −15.5 m (85% throttle) and −12.5 m, contacts fell from 37/64 to zero. One wet 916937 run behind a moving car reached severe slip for 69 ticks. At −9 m contacts fell from 20/32 to zero, with 12 severe slips. All revised traces repeated.

**Clearance.** No ordinary run went below the 5.6 m route screen. At −8 m, 15/40 medium and 36/80 race runs went below it, all wet. None did at −9 m. The shortest centre gap was 4.841 m on the wet 916937 left preview. The collision solver uses two 2.20 m half-lengths. The near and far body meshes reach 2.490 m forward and the rear brake lights reach 2.0562 m back, leaving about 0.295 m if aligned. A clean solver result cannot rule out visual overlap with pitched or turned bodywork.

The left lanes are offline previews. The fixtures use scripted steering and staged traffic with pedal aids off. They stop before the main-track merge. Check the closest gaps in motion, simultaneous releases, accumulated wear and human control.
