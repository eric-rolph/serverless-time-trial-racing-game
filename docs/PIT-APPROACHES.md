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
