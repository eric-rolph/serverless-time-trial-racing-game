# Physics Wave 2 — analytic road surface, thermal depth, tire sub-stepping

Binding spec. Companion to docs/TIRE-MODEL.md. Motivation: the tire model is
only as good as the surface it reads. Today the wheel raycasts hit the same
low-poly triangle mesh the renderer draws — hard edges at every 2.5 m sample
boundary, worst at banking transitions (the classic launched-into-orbit spike
risk). Real sims decouple: a smooth, high-continuity physics surface underneath
a low-poly visual layer.

## 1. Analytic road query (replaces wheel raycasts ON the road)

The TRK1 centerline (pos/up/tangent/width every 2.5 m) already defines the
road; interpolate it instead of meshing it.

`road_query(world_point) -> { height_point, normal, on_road, lateral, seg }`

- **Longitudinal**: Catmull-Rom through centerline `pos[i]` (the 4 samples
  around the segment), parameter found by projecting the query point onto the
  polyline near the last-known index (window search ±6, per wheel — same
  incremental trick as the lap logic; deterministic fixed iteration).
  Refine u by 2 fixed Newton/bisection steps on the CR curve (fixed count).
- **Frames**: `up(u)`, `tangent(u)` interpolated with the same CR weights,
  re-orthonormalized; `side = normalize(cross(up, tangent))`;
  `width(u)` linear.
- **Lateral profile** (l = signed lateral offset from centerline):
  - base: the CR surface point `c(u) + side·l`
  - **crown** (drainage camber): `h_crown = -0.020 · (l / (width/2))² · (width/2) · 0.02`
    — simplified: `h_crown(l) = -crown_m · (2l/width)²` with `crown_m = 0.025`
    (25 mm center-to-edge parabolic cross-fall).
  - **kerb band**: for `width/2 ≤ |l| ≤ width/2 + 1.1` AND smoothed |κ(u)| >
    0.022 (mirror trackgen constants): `h_kerb = 0.02 · (0.5 + 0.5·sin(2π·s/1.25))`
    where `s` = arc length (use `u · 2.5 m` per segment accumulated by index —
    sample index × 2.5 is fine). A smooth sinusoidal rumble (≈13 Hz at 17 m/s)
    replaces the stepped mesh teeth for the TIRES; the visual/chassis mesh
    keeps its geometry.
  - **shoulders**: `width/2 + 1.1 < |l| ≤ width/2 + 8`: linear drop to
    −1.2 m at the outer edge (matches the mesh within tolerance).
- **Normal**: analytic from the lateral profile derivative crossed with
  tangent (continuous camber through banking transitions — this is the point).
- `on_road = |l| ≤ width/2 + 8`. Curvature κ(u): reuse the per-sample smoothed
  κ computed once at track load (precompute an S-length float array in
  sim_load_track; kappa from tangents, window 15 — mirror trackgen).

**Wheel contact** in vehicle_update: replace `b3World_CastRayClosest` with
`road_query` at the hardpoint projected down; compression from the analytic
height along the suspension axis; contact normal from the query.
**Fallback**: if `on_road` is false → keep the existing mesh raycast (car on
shoulders' outer void, rollover recovery, etc.). Chassis body still collides
with the Box3D mesh; only WHEELS go analytic.

Track loading allocates one block with S curvature values and S polished line offsets. Both arrays are released by road_free.
All math fixed-iteration, no transcendentals beyond b3ComputeCosSin/b3Atan2 and
sqrtf (sinf for the kerb: implement via b3ComputeCosSin on wrapped phase).

## 2. Thermal depth (extends TIRE-MODEL §2)

- **Track conduction**: contact adds `h_track·(T_surf − T_track)·dt` cooling
  (T_track = 30 °C, h_track = 0.02/s, only while in contact) — surface sheds
  heat into the asphalt it touches, not just the air. Today's rate is 0.022/s,
  see [Tire model §2](TIRE-MODEL.md#2-thermal-layer).
- **Lockup flash-heat sanity**: with a locked wheel at 30 m/s (σx → −1, full
  slide) friction power all lands on the surface node: verify in the new test
  that 1 s of lockup at Fz0 raises T_surf by > 20 °C and that it decays with a
  time constant of a few seconds after release. Tune C_s/h if needed (justify
  in NOTES.md).

## 3. Tire/wheel sub-stepping (1600 Hz inner loop)

Inside each 400 Hz tick, run the per-wheel force pipeline (slip calc → brush
patch → wheel spin integration → thermal) **4 sub-steps** at `SIM_DT/4`,
accumulating chassis force/torque applications (apply the summed force once
per tick at the patch, or apply per-substep — pick one, justify; forces on the
chassis are integrated by Box3D at the tick level either way). Purpose: wheel
rotational dynamics (lockup, spin-up) are the stiffest ODE in the system;
sub-stepping tames the explicit-Euler oscillation at low speed / high brake
torque. Fixed 4 iterations — determinism unaffected.

## 4. New export (ABI 1.2, additive)

`sim_tire_temp(uint32_t wheel) -> f32` returns surface temperature in °C.
Indices 0–3 follow the wheel slots in `SimStateV1` (FR, FL, RR, RL).
An out-of-range index returns zero.

## 5. Validation gates

1. test_determinism, test_vehicle, test_tire: PASS (thresholds may shift with
   the smoother surface + substepping — justify any change in NOTES.md).
2. NEW test_road: (a) continuity — walk a straight line crossing sample
   boundaries and a banking transition on the loaded flat-oval test track;
   assert height and normal change smoothly (|Δh| < 5 mm, Δnormal < 1° per
   10 cm step); (b) crown — height at l=width/4 below l=0 by the parabolic
   amount; (c) lockup flash-heat per §2.
3. wasm build + smoke PASS; autopilot lap on assets/tracks/dev-next/track.bin
   COMPLETES (--target-speed 15; report time — expect equal or faster than
   65.4 s thanks to the smoother surface).
4. See the current additive exports in [CONTRACTS §1](CONTRACTS.md), including tire forces and the wet practice setting.

## 6. Off-corridor fallback (addendum, 2026-07-09)

On **TRK1 v2 tracks** `road_query` is now TOTAL: outside the corridor
(|lateral| > width/2 + 8) it no longer reports an unusable domain — it returns
a flat **grass** plane: `point = (p.x, ground_y, p.z)`, normal exactly +Y,
zero curvature, and a new `surface_kind` output = 1 (grass; 0 = asphalt /
kerb / shoulder as before). `ground_y = (min over centerline samples of
pos.y) − 1.35`, computed once in `road_load` — the same shared formula
trackgen uses for the ground quad baked into the collision mesh and
`ambience.js` uses for the visual ground disc (CONTRACTS §8).

**Superseded in part (2026-07-09 later wave, docs/TERRAIN.md §2)**: on v2
tracks the flat grass plane is no longer what the wheels ride — it is only
the RAY-MISS fallback. When `road_query` reports kind = grass, the wheel
(vehicle.c) casts one straight-down ray per TICK against the static Box3D
collision world, landscape mesh only (`SIM_CAT_MESH`; prop boxes are excluded
— you cannot drive on a tire stack), and uses the hit point/normal as its
surface plane for all 4 substeps. A miss keeps the ground_y plane above,
bit-identically. The `road_query` contract in this section is UNCHANGED —
the query still returns the plane; the raycast lives in the wheel-contact
layer. Grass classification and forces below are also unchanged.

Wheels on grass (vehicle.c): the brush-model bristle friction is scaled by
**0.55** and a rolling drag of **30 N per (m/s)** of in-plane patch velocity
(~600 N per wheel at 20 m/s, linear in speed) is applied at the patch — grass
is drivable but slow and slippery; going off costs time but is recoverable
instead of a void fall. The transition at the corridor skirt is a physical
drop from the shoulder edge to ground_y (intended). OFF_TRACK / LAP_INVALID
logic is untouched: grass is off the drivable surface, so checkpoints crossed
on grass still invalidate the lap — grass shortcuts cannot produce valid laps.

**Compatibility (binding)**: on **v1 tracks the fallback is disabled** and
off-corridor behavior is bit-identical to the pre-addendum kernel (query
reports `on_road = 0` with the extrapolated shoulder profile; wheels
mesh-raycast). This is not optional caution: the wasm smoke script provably
dangles a wheel ~0.6 m past the corridor edge around tick 3741, so an ungated
grass plane changes v1 hashes (measured). For on-corridor wheels the math is
bit-identical on every version (the grass mu multiplier is exactly 1.0f on
asphalt — an IEEE identity — and the drag branch is untaken); verified by the
byte-identical smoke hash and a bit-exact pre-change query capture in
tests/test_track_v2.c.


## 6b. Where a wheel is

`sim_tire_surface(wheel)` tells what each wheel runs over: 0 road, 1 kerb, 2
anything beyond. The kernel measures how far each wheel is outside the road edge
plus the 1.1 m kerb band. When all four are outside for more than 0.25 s the
[track limits](CONTRACTS.md#13-status-bits) count an excursion. The pit lane is
exempt.

## 6c. Surface map (track version 3)

On a track with a surface map ([CONTRACTS §8](CONTRACTS.md#8-track-data-trk1-little-endian),
[DRIVING-NEXT §5 and §6](DRIVING-NEXT.md)) the ground under a tyre is no longer
"road, kerb or grass" by distance from the edge. The file says what lies where,
and one table (`physics/src/materials.inc`) says what each material does:

| Reads | From the table |
|---|---|
| Grip | dry grip and wet factor, through the one rule for combining grip losses (`grip_combine.c`), with the rubbered groove (+1.5 %) and the marbles (−3.5 %) of §7 as the rule's rubber and contamination terms. Paint, kerb, grass and verge are materials and are counted nowhere else |
| Drag | rolling by wheel load above the tyre's own 1.35 %, long grass by speed, digging by a quarter of the car's weight |
| Drive | the share of a driving force that moves the car above crawling speed: 0.40 in gravel and sand, 1 elsewhere |
| Tyre spring | softness of the ground (grass 0.82 as before) |
| Tread heat | an abrasive strip doubles the sliding power that heats the tread |
| Track limit | the line of the file, per sample and side |
| `sim_tire_surface` | 1 on a kerb, 2 on grass, gravel, sand and dirt, else 0 |
| `sim_tire_material` | the material's number and the kind of a kerb, for picture, sound, dust and force feedback |

The height of the ground is still §1 and §6: the road, today's kerb where the
road bends, the shoulder, the terrain. Kerb kinds and relief by material are
package 4.

**Road texture.** Each paved material has a texture number: micro roughness on
the scale of the tyre lab, 0.25 for bedded-in asphalt. Dry grip follows it,
`1 + 1.25 (texture − 0.25)`, which is the slope the lab's GT slick showed (0.78,
1.00, 1.26 of its grip at 0.05, 0.25, 0.45). The slope is from a model of
another tyre; the textures themselves are estimates. Loose ground, paint and
the abrasive strip have grip numbers of their own.

**Digging.** A wheel that rolls freely through gravel, sand or soil ploughs a
furrow: a drag of a share of a quarter of the car's weight, not of the wheel
load. Under braking, from 4 % of slip the tyre's own force is the furrow's and
the drag is gone: braking in a bed is the tyre's grip there, and a locked wheel
ploughs at half on top. Under power the same holds only at crawling speed (in
full below 3 m/s, gone from 9 m/s), so that a third of the throttle crawls out
of a bed. At speed a driven wheel ploughs like any other, one spinning beyond
50 % of slip digs a quarter deeper, and gravel and sand pass only two fifths
of the tyre's driving force to the car (`drive` in the table; the wheel feels
the smaller force and spins up). Measured (`test_surface.c`): four wheels in
gravel coast at 0.726 g at 150 km/h and 0.357 g at 10 km/h; best braking in
gravel is 64 to 80 % of asphalt from 20 to 200 km/h; with the throttle flat a
car in gravel loses 0.31 to 0.41 g from 80 to 200 km/h, in sand 0.53 to
0.58 g; out of 5 m of gravel from rest takes 4.2 s at a third of the throttle,
2.6 s at half, 4.1 s flat.

**The pit road** is not in the map: the game lays it by the hash of the file,
which the generator cannot know. The kernel takes it as plain asphalt only
while pit service is on; otherwise it is the map's grass or soil
([DRIVING-NEXT §5](DRIVING-NEXT.md)).

## 8. The living road (track version 3, feature bit 4)

Laser-scanned circuits feel alive because their road is not a wave: it is uneven
at every length, differently under the two wheel tracks, calm here and restless
there, and it carries single things a driver learns by heart. We have no scans.
What we have is what a scanned road does to a car: 21 recorded laps of one car
on 14 scanned circuits give the shake of its body by frequency, and how fast a
bump dies away. The road of a circuit with feature bit 4 is built so that our
car shakes the same way. Only averages of those laps were used; none of their
data is in the repository.

**The file decides** (`trackgen/surface_relief.py`, written into the `SRF1` chunk
by `surface_map.py`; bytes in [CONTRACTS §8](CONTRACTS.md#8-track-data-trk1-little-endian)):

| In the file | What the kernel makes of it (`physics/src/surface_relief.c`) |
|---|---|
| The material of each band | how rough that lane lies: new asphalt 0.55 in short waves and 0.60 in long, bedded-in 1 and 1, coarse 1.55 and 1.20, polished 0.75 and 1.30, concrete 0.85 and 0.80, paint 0.80 and 1, cobbles 3 and 1.5 [E] |
| Two level bytes per sample | the age of the stretch: `fine` scales waves up to 4 m, `wave` those of 5 to 20 m, its root the settlement beyond. The generator lays stretches of 150 to 600 m, each with its own two numbers, raises `fine` by up to 35 % where cars brake, lowers it by up to 65 % where they pull away (the front wheels are light there and short waves would lift them), and lays the road smoother for 14 m around every single thing |
| The list of single things | joints, patches, settled trenches, humps and swells, drain covers, slab joints, and a short row of bumps in the last part of every braking zone, each with its place, size and height. They are few and strong (joints 6 to 13 mm, humps and trenches 10 to 30 mm) and at least 38 m apart, so that the car has come to rest before the next one; a row of bumps and a stretch of slabs count as one |
| The parameter of a kerb band | flat painted, ramp with teeth, rumble strip, sausage |

A file that says nothing (all level bytes 0, no things) gets a road by its
materials alone, at middle age, with the short waves of the kernel's own guess
of the braking zones. That is the default, and what a twin of an older map
drives on.

**Every circuit has a character**, taken from the kind of circuit it is, or
from its own geometry where the file names none: *modern* (laid in one piece),
*classic* (long waves, bumps where everybody brakes), *patched* (mended many
times), *street* (drain covers, joints, patches), *slabs* (stretches of
concrete slabs with a joint every 6 m), *mountain* (settled outer edges, humps
where the frost lifted the road). The six stored circuits are classic (gp),
patched (club, rot-916937), slabs (rot-916936), modern (rot-916938) and
mountain (rot-916939). No stored circuit is a street circuit yet.

**How the height is made.** Once, when the track is loaded (about 10 to 50 ms
more than without it, in Node, for 2.2 to 4 km), into a table of 0.25 m by 0.30 m cells over the road, heights in steps
of 2 µm; a tyre reads it with one bicubic look-up and its exact slopes, in
place of the three sines of §1. Eight octaves of smooth noise from whole-number
hashes of the circuit's own shape, with nodes 0.30 m to 38 m apart. Each node
is taken less the mean of its two neighbours along the road, so every octave
holds only waves of about its own length (1, 2, 4, 8, 16, 32, 63 and 127 m)
and the eight heights can be set one by one: 0.35, 0.6, 3.0, 2.0, 1.6, 2.2,
3.4 and 3.0 mm rms on bedded-in asphalt of middle age [E]. Across the road the
nodes are as far apart as along it, so the two wheel tracks are alike in long
waves and different in short ones (measured in `test_relief`: alike by 0.99
over 10 m and more, by 0.29 under 2 m). A thing shorter than 1.5 m has its
middle moved onto a row of the table, by an eighth of a metre at most, so that
it is as deep in the table as in the file.

Around 4 m these heights are four to five times what ISO 8608 class A would
give. That is not a claim about real circuits. Our car's tyre is soft (200
kN/m) and passes less of that length on to the body than the recorded car's
does; the numbers were raised until the body shakes alike, and the price is in
the table below.

**Kerbs.** `road.c` still raises the ramp with teeth where the road bends hard.
The rest is new: a flat painted kerb and a rumble strip are slabs that lie on
the shoulder, as the game draws them: 8 mm proud of the road's edge, falling by
13.7 % where the shoulder falls by 14.7, so that their back stands 2 cm above
the ground behind it. (The first version was level with the road, 28 mm proud
at its edge and 10 cm above the ground at its back. An axle that came off that
back twisted the car, and a front wheel hung for up to 0.6 s.) On a flat kerb
lies its paint, 1.5 mm in blocks of 1.25 m; on a rumble strip ribs 10 mm deep
every 0.30 m; a sausage is a round hump 50 mm high and 0.40 m wide along the
back of a kerb with teeth, which end under it. A tyre on the inner half metre
of such a kerb is reported on teeth, not on the sausage. The generator makes a
painted kerb on the way out of a corner a rumble strip, and puts a sausage
behind the middle third of a kerb on the inside of a corner tighter than 25 m.
Width and place of every kerb are as before, so a twin without the bit is the
old map byte for byte.

**The car.** The body swung on after every bump, and that swinging hid the
road. Three causes were found, none of them a mistake in a number:

1. With the heave element of version 3 the body stands on springs stiffer than
   its tyres. A damper beside a spring k, in series with a tyre K, can take at
   most (r − 1) / (4 √r) of critical damping, r = 1 + K/k: 0.12 here, whatever
   the damper.
2. Above about 65 m/s the front of the floor begins to stall. That edge of the
   aero map is stiffness without damping. On a road as smooth as glass the
   damping falls from 0.13 at 40 m/s to a few hundredths.
3. In fast corners the rear comes near its heave stop, where only the tyre is
   left. At 79 m/s on rot-916938 the body then swung by 1.7 g.

Tyres 1.5 and 2 times as stiff, heave springs of 0.4 and 0.5, heave dampers up
to 2.5 times and tyre damping of 2 to 10 times were driven on the six circuits,
alone and in five combinations. None passed 0.22, most stayed near 0.10, and
the stiffer tyre lifted the front wheels up to four and a half times as often. The
recorded car swings at 4.6 Hz with about 0.28 (middle of 21 laps).

What the kernel did not have is **the air under the floor**: it reads the
suction from the ride height as if the floor stood still. A floor that comes
down pushes air out through the gap round its edge, against the stream; that
costs pressure in proportion to the car's speed. By size of floor, gap and
stream that is about 5 kN s/m for the car at 80 m/s. So on a circuit with bit 4
a damper of that form works between floor and road (`relief_air`): 100 N s/m
per m/s on each axle. **The form is an estimate from geometry, the size is
fitted**: three times the estimate, so that the measure reads 0.17 to 0.38
where it can be read. What stands in it beside the air is not known.

It works along the normal of the designed road under each axle (its rise, bank,
twist and crown, without unevenness), against the axle's own speed along that
normal. So it can only take energy, and driving down a hill, across a bank or
over a crest is no heave. It is nothing at a standstill, from 0.4 m beyond the
road's edge (so on kerbs, verge, grass and paved run-off), and with a wheel of
the axle off the ground. The first version measured against the road's up, or
the horizon beyond the corridor, and took three quarters of the load off a car
that ran wide down the verge. `test_ride.c` holds all of this:

| Run with the force against the same run without | Largest difference of the summed wheel load, quarter seconds |
|---|---|
| Off the road at 5, 10, 15 degrees, at 80, 150, 220 km/h | 0.1 to 7.3 % |
| Slopes of 10 and 20 % up, down and across, on the road | 1.8 to 4.0 % |
| The same on the grass | 0 |
| Crests of 4 m every 200 m and 2 m every 120 m; a bank growing to 10 degrees | 1.6 to 4.2 % |

On the open ground beside five stored circuits a car now carries, at every rate
of climb and fall, exactly what it carries on the road without the bit.

**Seen and heard.** `worker/public/js/road-things.js` reads the same list: tar
joints, patches with a sealed border and a worn pale rim, trenches, drain
covers in their frame, slab joints, the dark prints and pale scrapes of humps
and bumps. The marks multiply what the road is there, so they lie in its light,
shadow and haze. From the seat, a metre above the road, a line 12 cm wide is a
tenth of a pixel high at 25 m; so a mark is never drawn thinner than about a
pixel, at most 1.3 m of road for a line and 3.2 m for a hump. The seam every
42 m, the repairs and the cross joints of the old road are not drawn on such a
circuit: nobody would feel them. The kerbs come from the file as well
(`track.js`, `kerb-profile.js`): flat kerbs and rumble strips keep their 1.1 m
to the end and sink into the ground over the last 2.5 m, as the kernel eases
them; ribs lie at its phase; the sausage is a round roll on the back of the
kerb, and bollards beside one stand 0.38 m further out. Checked against
`road_query` on club and rot-916936: teeth and the crest of the sausage lie
within 10 mm of the kernel (the picture as a whole is 5 mm higher), the slab of
flat and rumble kerbs within 6 mm in the middle of all points, and where the
drawn terrain is rough up to 20 mm lower and 50 mm higher; the grooves within
1 % of their period. A wheel that reaches a single thing is heard with
that thing's own sound (`sound-detail.js`, `thing`); the ground under each tyre
has the sound of its material and its kind of kerb, as before. Pad, picture
and wheel take the bumps from the kernel's own suspension and rack, tick by
tick, as they did. [FFB](FFB.md#living-road) has the wheel's side.

**Measured** (31 December 2026, kernel `b250cda5`, the guide's lap with
smoothed hands on the six stored circuits; vertical acceleration of the body
read 60 times a second, as the recordings are; "first" is kernel `f9877a36`):

| Target | Scanned circuits | Old road | First living road | Now |
|---|---|---|---|---|
| Body shake on straights, 1-3 / 3-6 / 6-10 / 10-16 / 16-25 Hz (g) | 0.05-0.095 / 0.06-0.24 / 0.03-0.29 / 0.04-0.20 / 0.06-0.17 | 0.047-0.079 / 0.26-0.57 / 0.04-0.18 / 0.02-0.05 / 0.008-0.023 | 0.057-0.084 / 0.11-0.23 / 0.09-0.15 / 0.031-0.076 / 0.061-0.12 | 0.057-0.089 / 0.09-0.24 / 0.08-0.16 / 0.036-0.059 / 0.061-0.085 |
| Bands inside the scanned range | | 1 to 3 of 5 | 5 of 5 on five circuits | 5 of 5 on five circuits, 4 on rot-916936 (10-16 Hz: 0.036) |
| The same, straights counted as in the recordings (under 0.6 g sideways) | | | 1 to 5 of 5 | club 5, rot-916936, 916937, 916939 4, **gp 3, rot-916938 1**; 1 to 3 windows on four circuits |
| Strongest tone against the middle of the spectrum (below 60) | 4 to 33 times | 1,800 to 4,700 | 11 to 32 | 16 to 45 |
| Rough and calm 60 m pieces, 10th / 50th / 90th percentile (g) | 0.10-0.20 / 0.11-0.34 / 0.25-0.64 | 0.15-0.19 / 0.25-0.34 / 0.33-0.52 | 0.08-0.18 / 0.13-0.25 / 0.28-0.35 | 0.07-0.13 / 0.12-0.25 / 0.29-0.38 |
| Single events (kurtosis, target 8) | 6 to 98 | 4.5 to 13.7 | 5.4 to 10.3, one circuit of six | 7.8 to 12.4, four of six (gp 7.8, rot-916937 7.9) |
| A single thing stands out of the road around it, in body or wheel (chance: 19 %) | | | 56 % | 80 % (body 62, wheel 54) |
| Roughest against smoothest circuit (target 2) | | 1.36 | 1.96 | 2.02 |
| A wheel off the ground on plain road above 30 m/s, crests left out (below 0.5 %) | | 0.03 to 1.16 % | 0.33 to 1.71 %, three of six | 0.30 to 0.51 %, five of six (gp 0.51) |
| Wheel torque 25 to 100 Hz on straights (0.2 to 0.5 N m) | not recorded | 0.03 to 0.26 | 0.21 to 0.49 | 0.14 to 0.48; **club 0.14 and gp 0.18 are below** |
| Ripple of the front and rear wheel loads on straights | | 11-16 / 9-13 % | 10-21 / 7-13 % | 10-21 / 7-14 % |
| Guide's lap time against the lap without the bit | | | −0.17 to +0.11 % | −0.04 to 0.00 % |
| How fast a bump dies away (damping) | 0.28 (0.15 to 0.33) | 0.06 to 0.14 | 0.18 to 0.30 | 0.17 to 0.38 on four circuits, not readable on two |

A trained sorter that has to tell pieces of six seconds of our laps from the
recorded ones is right on 67 % of the scanned and 47 % of ours: near chance.

**The price of calm between the things** is less for the hands: on club and gp
the straight road alone gives the wheel less than the 0.2 N m asked for. The
calmest tenth of the pieces lies below the scanned range on rot-916938 (0.07)
and rot-916936 (0.09), and on its main straight rot-916938 is smoother than any
scanned circuit in four of five bands. It is the modern one.

**Kerbs** (`test_ride.c`: every kind at 60 to 250 km/h, on both sides, met end
on and slid onto from the road; longest time a wheel hangs): flat and rumble
0.05 s at most, as before. Teeth 0.15 s or less from 150 km/h, up to 0.6 s
below, as on the road without the bit; the sausage up to 0.6 s where the teeth
alone gave 0.5. No kind lifts a wheel for more than 0.15 s where the old kerb
did not. On the real kerbs of the six circuits, driven by a simple driver, 5 of
523 such drives do (0.16 to 0.22 s; the first version: 119 of 486, up to 1.3 s).

Not measured: what any of this is like in the hands. No real wheel was used.

## 7. Wet practice

The practice host sets a fixed wetness after loading the track. The
referee remains dry. Wetness survives a vehicle reset. Reloading a track
starts dry so that a previous session cannot silently affect a replay.

Each wheel queries the same analytic surface used by the suspension.
The following fields vary continuously across most of the road.

- **Groove.** At load time the kernel estimates a polished line with
  the approach, apex, exit and smoothing logic in the browser's
  `circuitGuide`. The kernel and renderer both use measured segment
  lengths. Floating-point rounding and the trigonometric approximations
  in the kernel can cause small differences. The weight is 1 within 0.9 m of the line and fades
  to zero at 2.2 m using a cubic smoothstep.
- **Paint.** The line covers 2–23 cm inside each edge. The raised kerb
  covers the first 1.1 m outside the edge when smoothed curvature exceeds
  the existing kerb threshold. Each boundary blends over ±5 cm. The two
  weights sum to at most 1.
- **Pools.** A fixed world-space pattern places water away from the
  crown. Let `f = |lateral| / half_width`. The weight is
  `smoothstep(0.52, 0.88, f) smoothstep(0.55, 0.92, b)` where
  `b = 0.55 sin(0.31 x + 0.24 z) + 0.45 sin(0.63 z − 0.27 x)`.
  The kernel uses Box3D's deterministic trigonometry. The effect on grip
  increases with speed.

For speed in m/s, `s = clamp(speed/55, 0, 1)²`. The multiplier on the
local bristle coefficient is

```
loss = 0.15 + 0.12 s + 0.10 groove + 0.21 paint + 0.22 pool s
multiplier = max(0.35, 1 − wetness loss)
```

Off-corridor grass instead receives a further factor
`1 − 0.38 wetness` on top of its dry grass coefficient. Water also cools
the loaded patch as described in [Tire model §2](TIRE-MODEL.md#2-thermal-layer).
This is a fixed surface approximation. It does not simulate evolving
drainage, tread evacuation or a hydrodynamic lift force.

The native `tire_dynamics` test accelerates from rest on a level 9 km
radius circle, then applies full brake from 20 m/s to 0.5 m/s. Measured
distances on this synthetic fixture were 17.42 m dry, 19.85 m at half
wetness and 22.70 m fully wet. Launch and braking both use the selected
condition, so position and tire temperature at brake onset also vary.
