# Terrain apron — binding spec (kills the cliff)

Problem: the terrain strip ends at the shoulders; beyond it a vertical skirt
drops to the flat ground plane at ground_y = min(sample y) − 1.35. Any track
elevation reads as a mesa with cliffs. The car physically falls off an
invisible ledge at the shoulder edge.

## Design

**1. Apron geometry (trackgen).** Replace the skirt walls with apron rows:
extend each cross-section beyond the shoulder with 4 extra vertex rows per
side that blend shoulder-edge height → ground_y using a C1 cosine falloff
  h(d) = ground_y + (h_edge − ground_y) · ½(1 + cos(π·d/W))   d ∈ [0, W]
where W is a **per-sample, per-side safe apron width**: W = clamp(
(distance from this sample's shoulder edge to the nearest NON-ADJACENT
segment's shoulder edge) / 2, 10 m, 45 m). This prevents aprons overlapping
in tight loop interiors (hairpin bowl forms a valley instead). The far-field
ground quad stays as the catch-all. The apron triangles are part of the
COLLISION mesh (that is the point).

**2. Physics = the mesh, off-corridor (kernel).** Wheels keep the analytic
road inside the corridor (bit-identical, as today). OFF-corridor on v2
tracks, instead of the flat ground_y plane, each wheel raycasts DOWN against
the static Box3D collision world (the same mesh the player sees — apron,
ground quad, everything). Grass classification (kind=1, μ×0.55, drag) keys
off the corridor test exactly as today. Ray miss (shouldn't happen — ground
quad) falls back to the ground_y plane. Version-gated identically to the
existing grass fallback: v1 behavior stays bit-identical (smoke hash
unchanged). Determinism: Box3D raycasts on static geometry are pure float
math — same mesh + same query = same answer everywhere.

**3. Client (ambience.js).** On v2 tracks skip the skirt walls (the apron
replaces them). Trees/props near the track must sit ON the terrain: sample
height by raycasting the terrain mesh once at placement time (three.js
Raycaster, build-time only) instead of assuming the flat ground plane.

## Consequences

- Regenerating circuit1 with aprons changes its bytes → new hash → board
  rotation. **Bundle with the drivetrain deploy** (one rotation, not two).
- Visual-physics match is by construction (wheels ride the rendered mesh),
  so no shared-formula drift risk beyond the corridor test itself.
- The skirt-color wedge artifact disappears; lighting shades a real slope.

## Gates

1. v1 smoke hash byte-identical (version gate holds).
2. circuit1 regen: lint gate passes; apron self-intersection check (no apron
   vertex above any other segment's road surface); autopilot completes.
3. Grass excursion harness: drive off at speed on a high section — car
   descends the apron slope (no ledge drop > 0.4 m), returns to track.
4. step==replay equality on the new track with an excursion-heavy log.
5. Visual: no skirts on v2, trees grounded on slopes, no z-fighting at the
   apron/ground-quad seam (share the exact ground_y).

## Status (2026-07-09)

- **§2 physics = the mesh: DONE** (kernel wave, bundled with the drivetrain
  deploy — one board rotation). Off-corridor wheels on v2 tracks cast one
  straight-down ray per wheel per TICK against the static collision world,
  filtered to the landscape mesh only (`SIM_CAT_MESH` category bit on the
  mesh shape; prop boxes deliberately excluded — wheels cannot ride a tire
  stack, the chassis still crashes into props as before). The hit's tangent
  plane is the wheel surface for all 4 substeps (the hardpoint is frozen
  within a tick, so a per-substep ray would return the identical hit — the
  tick-level ray is exact, not an approximation). Grass classification
  (kind = 1, μ×0.55 + rolling drag) keys off the corridor test exactly as
  before; ray miss falls back to the flat ground_y plane bit-identically.
  Version gate proven: wasm smoke hash `7acf8c978fae724b` unchanged (the
  smoke oval is v1 WITH an off-corridor wheel excursion). Sloped-mesh
  follow + on-corridor capture-compare + v2 excursion step==replay live in
  physics/tests/test_track_v2.c §5. Measured cost: ≈0.5 µs/tick native with
  all four wheels raycasting (~0.02 % of the 2.5 ms tick budget); ray API
  caveats in physics/NOTES.md.
- **§1 apron geometry (trackgen): DONE** (trackgen wave, bundled with the
  same drivetrain deploy). `assemble_circuit` (v2/circuit path ONLY — the v1
  `generate()` ribbon is frozen; dev5 regen byte-identity `162adead4bdf1931`
  re-proven post-change) appends 4 apron rows per side at geometric spacing
  (gaps W·(1,2,4,8)/15), heights on the C1 cosine falloff, W = clamp(gap/2,
  10, 45) from the nearest non-adjacent (index distance > 40) shoulder edge,
  circularly smoothed over 15 samples. **Fold cap (spec refinement)**: on the
  inside of a corner the offset rays converge at the local curvature center;
  W is additionally capped at 0.8·(1/|κ_raw,max-in-window| − lat_edge) on the
  converging side (re-applied after smoothing), and this cap may undercut the
  10 m floor — without it the ruled surface folds over itself (284 flipped,
  back-face-culled triangles the wheel ray would miss; measured before the
  fix). Hairpin inside bottoms out at W = 1.61 m (a steep funnel — still
  strictly better than the vertical skirt it replaces). Vertex layout: apron
  block at [4S, 12S), v(i,side,row) = 4S + i·8 + side·4 + row; kerbs then
  ground quad follow. Z-fight choice: far apron row at ground_y − 0.001, quad
  exactly at ground_y (1 mm resolves in-depth out to ~40 m at near=0.1;
  beyond that the seam sliver is dark-green-on-dark-green). circuit1
  regenerated in place: 555 276 bytes, track_hash `79a40d1c2b08fbe0` (was
  `99f5ea59bd905065`) — centerline/props/ground_y bit-identical, mesh
  +8 verts/+16 tris per sample (V 14 856, T 26 952). Gates live in
  trackgen/check_apron.py (mesh integrity/normals, corridor intersection,
  prop clearance, apron stats); W min/max/mean = 1.61/45.00/38.91 m, outer
  edge step 0.001 m. Autopilot on the staged wasm completes (142.977 s,
  target-speed 22) with a final state hash bit-identical to the pre-apron
  mesh — on-corridor physics untouched. track.js mottling extended to the
  apron rows (stepped slightly darker toward the plain).
- **§3 client (ambience.js): DONE** (same bundle) — skirt walls skipped on
  v2 tracks (apron replaces them; v1 path keeps them), trees and stands
  grounded by a single build-time raycast against the real terrain mesh
  (aprons included automatically), trees on slopes > 20° skipped.

## Land around designer circuits (2026-12)

`generate_track.py --circuit designer --seed N [--variant K] [--character NAME]`
builds the circuit and the country around it together. The older modes and their
files are unchanged. Four files do the work:

- `circuit_designer.py` draws the lap. It tells it first as a story (two or three straights, the
  stop at the end of each, linked bends, one loaded corner, the corner that decides the next
  straight), makes every corner a vertex with an angle and a radius and solves the lengths of the
  straights so that the loop closes. Links between corners bend a little, as real roads do. Each seed has two
  principles of well-loved circuits as its signature. See [GREAT-TRACKS](GREAT-TRACKS.md).
- `circuit_quality.py` is the judge. It lays a racing line, drives it with the grip,
  brakes and power of the game's own car and reads the lap as corners and straights. It gives
  0 to 100 points; half of them are for what laps of real circuits have: straights, how much the
  lap turns, how long and how even its corners are. The rest is for pace, the mix of slow, medium
  and fast corners, places to pass, rhythm, corners worth remembering, hills and flow. The best
  plans are laid into three landscapes each and judged again with their hills; the best one is built.
  `python trackgen/circuit_quality.py path/to/track.bin` prints the same for any circuit.
- `terrain.py` makes the land. One large shape comes first: a hillside, a ridge, a valley or a knoll
  that carries most of the height, laid through the place on the lap that the seed is known for (a climb to
  a stop, a falling stop, a plunge down a long straight, a dip before a fast corner, a crest that hides
  one). At most two small hills and small waves lie on it. The road is laid over it as a smoothed
  profile that cuts through crests which would hide the road too often, and each earthwork limits how far the land may
  differ from its own height: nothing at the road, more with every metre away.
  Straights fall 1.8 to 2.5 % toward the lower side of the land.
- `circuit_build.py` places banks, camp terraces and barriers, builds the mesh and
  runs the gates. If one fails it goes on to the next candidate, always in
  the same order, so a seed always gives the same track.

Circuits already in `assets/tracks` keep their files: a change to these files shows from
the next seed of the rotation on.

**Aprons end on the land.** The four apron rows run from the shoulder to the land
height, at most 13 m out, less where two legs or the inside of a corner leave no
room. The outer row lies on the terrain grid's own triangles. The grid continues
about 2.5 m under the apron and then sinks; cells wholly hidden under the road and
aprons are left out. Where the two surfaces would differ by more than about
4 cm, the generator rounds the land there a little more.

**Terrain grid.** 12.5 m cells over a disc to `r1` (118 m past the farthest point
of the lap), split to 6.25 and 3.125 m without cracks, and joined to 25 m where the land is even and
more than 75 m from the road. It stays under 27 000 vertices. Heights are rounded to 4 mm, which packs better. At its edge the land is within 8 cm of the ground quad, which still
catches everything beyond.

**Heights.** Crests and dips are limited by the speed the car can have there and by its
downforce, so the tyres always keep a good part of their load. Grades stay below
4 to 13 % depending on the character, and below 2 % for 130 m each side of the line.
Part of the height of the large shape is gained in one steep piece, close to the character's limit, and the rest
over a stretch four to six times as long.

**Kerb strips.** Car bodies slide on the kerb strips, wheels do not. Designer circuits
slope each strip down onto the shoulder. The older modes keep their level strip.

**Barriers.** The game fences in the lap 8.85 m from the road edge, but leaves 2.2 m
free around every prop, so a car fits through where a tyre row ends. If a row
reaches the front of a bank or terrace, it therefore covers the whole front.

**Gates.** `check_apron.py` walks rays across the seam between apron and grid. It
fails on a miss, on a step of 5 cm or if the grid shows through the road. `test_designer.py`
checks the rest on twelve seeds. Banks and terraces are measured on the finished triangles.
