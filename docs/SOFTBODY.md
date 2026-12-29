# Soft-body (BeamNG-style) crash physics — engineering assessment

BeamNG simulates the vehicle as a node/beam lattice (mass points + spring
beams) at ~2000 Hz; deformation IS the physics. Verdict for us: **a full
soft-body chassis is the wrong trade for this game, but a bounded node/beam
DAMAGE LAYER on top of the rigid core is a great fit.** Reasons and plan:

## Why not full soft-body

1. **The validated stack is the product.** Tires, suspension, FFB and the
   replay referee all hang off one rigid chassis + quarter-car corners. A
   node/beam chassis replaces all of it — months of re-validation for crash
   fidelity in a *time-trial* game where crashing means your lap is dead
   anyway.
2. **Determinism cost is fine, CPU is not.** ~60 nodes × ~200 beams at the
   1600 Hz substep is feasible in wasm (BeamNG uses ~4k beams/car), but the
   edge replay budget (~100 ms/lap today) would grow ~10×.
3. Time-trial competition needs identical cars; persistent deformation
   changing handling mid-lap makes leaderboard laps incomparable unless
   damage hard-invalidates the lap — which checkpoint logic already does
   for the crashes that matter.

## What we take from BeamNG: a damage lattice (phased)

**Phase 1 — visual deformation (web client, no kernel change). — DONE.**
Shipped as `worker/public/js/crumple.js` (45-node 3×3×5 lattice, 160 beams,
plastic-yield rest-length drag); player car only, ghost stays pristine, reset on
new lap/respawn. Render-only — no determinism/replay impact.
~40-node lattice mapped to the car-mesh vertices. On chassis contact events
(detectable today: chassis mesh collision ⇒ large Δvelocity spikes at the
body), apply impulse to the nearest lattice nodes; beams (neighbor springs
with plastic yield) relax each frame; skin the render mesh to the lattice.
Crumpled nose after a wall hit, permanent, cheap ((~200 spring evals/frame,
JS). Cosmetic ⇒ no determinism/replay impact.

**Phase 2 — deterministic damage state (kernel, ABI-additive). — DONE.**
Shipped as the `sim_damage(component)` export (ABI 1.3, CONTRACTS §1.1): overall +
steer + front/rear toe scalars, zero on a clean lap, driving both HUD and the
crumple severity so the visible dent matches the referee-scored damage.
Kernel tracks per-corner damage scalars from contact impulses (deterministic:
same log ⇒ same damage): aero_cl loss, toe offset, max_steer reduction.
Exported for HUD; affects physics ⇒ replays stay honest because it derives
purely from the input log. Lap validity rules unchanged.

**Phase 3 — crush contacts and loose objects (kernel, ABI 1.8). — DONE.**
Shipped as `physics/src/crash.c`. See below.

**Phase 4 (only if a sandbox mode ever exists): true node/beam chassis** as a
separate non-competitive mode with its own binary. Not planned.

## Phase 3: crush contacts

A rigid hull against a rigid wall stops in one tick: 535 g at 50 m/s, and the
same damage from 30 m/s up. The hull now meets every prop and world collider
through a contact solved before the Box3D step. Box3D keeps the hull against the
landscape mesh, so a lap that touches nothing is bit-identical to the old kernel.

**The contact.** The car enters through one face of the object (or of its own
hull) and keeps that face. Depth into it is crush. The contact asks for the
impulse that would stop the closing speed and gets at most `force(depth) * dt`:

1. The object folds first, at its own force: a tyre stack about 1.4 m at 100 to
   460 kN, armco 0.4 to 0.9 m at 280 to 460 kN, concrete and trees almost not.
2. Then the car folds: 22 g plus 62 g per metre at the nose, 26 plus 95 at the
   side, plus a part that grows with speed, and a steep rise where the hard
   parts meet (1.15 m nose, 0.8 m tail, 0.45 m side).

Crushed depth stays crushed. The contact ends with a small rebound (at most
3 m/s) and eases the car out until the hull is no deeper than the dent one can
see. Segments of one wall share the load by width, and an end closed off by the
next segment is not a face. A moment from the pressed bodywork keeps the car
from vaulting over its nose, and a level push always acts at the height of the
centre of mass above the ground: a nose that has dropped off a bank does not let
the wall trip the car. What lies under the floor folds instead of working as a
ramp. It lifts the car at 1.5 m/s at most and brakes it by 8 g at most.

Head-on, worst mean over 10 ms, and `sim_damage(0)`:

| m/s | concrete | armco | tyres |
|----:|----------|-------|-------|
| 15  | 49 g, 0.27 | 32 g, 0.24 | 22 g, 0.18 |
| 30  | 78 g, 0.58 | 60 g, 0.51 | 40 g, 0.36 |
| 50  | 121 g, 0.82 | 107 g, 0.72 | 97 g, 0.52 |
| 70  | 171 g, 0.97 | 148 g, 0.84 | 146 g, 0.62 |

**Damage** is charged when a crush starts, from an equivalent speed: the closing
speed along the normal, less for a corner hit, a little more for scraping along,
and times `sqrt(M / (M + m_car))` for an object of mass M that gives way. A chair
costs nothing, a motorhome about three quarters of a wall. Severity is
`2.325 x / (x + 40.8)` with `x` the speed above 6 m/s, so it still rises at
70 m/s. Hits on the same side within 0.4 s are one crash: only a harder one adds,
and only the difference. That covers landscape hits too.

**Posts and masts** shear and take the same share of the car's speed as before,
spread over the length of the nose. Heavy car-to-car contact is spread the same way.

## Phase 3: MOVABLE objects

A kind 10 collider that is hit at `break_speed` or more becomes a Box3D body with
its mass and a box inertia. Car and object get equal and opposite impulses from
the crush contact. Light things are also lifted and pushed aside a little, as a
low nose does. Static bodies for the surrounding objects are created only while
something is loose near them; a clean lap creates none.

On the tick an object breaks away the solver recomputes contact mass
with both bodies and their rotational inertia. A gentle push uses no
rebound or penetration bias on that release. The old stationary-wall
impulse launched a 5 kg chair at 83.12 m/s from a 0.77 m/s approach.
The same test now gives about 0.72 m/s. The [crash tests](../physics/tests/test_crash.c)
check the normal impulse against mass times approach speed, both edges
of a table, the distance driven afterwards and the heavy van control.

A loose object breaks boards and posts and dislodges other movables. Those
events carry flag `REMOTE` and are kept apart in `sim.js` (`secondaryImpacts()`).
Damping grows after 1.5 s. Below 0.2 m/s for 0.12 s the object is static again.
It is frozen after 12 s in any case, or when it is the oldest of more than 32.

**Reset.** Box3D's pools remember what they held, so a world that has seen a
loose object is rebuilt on reset. The result is the same as a fresh load.

## Lifting a car during a local race

The [rejoin test](../worker/test/tyre-rejoin.test.js) puts an overturned car 10 cm before an armed timing line. A rival approaches one edge from four metres back at 40 m/s and a truck occupies the other. The car stays where it is. When the truck leaves, the crew uses the clear edge. The next tick must preserve lap, checkpoint mask and prior contacts. A separate test puts the physical chassis 30 m below a 5% grade in each direction and checks both sides of the timing line.

The kernel previews the nearer and opposite positions against the same station. The chassis centre lands 1.6 m inside the edge, with a maximum lateral shift from the centreline of 10 m on wide test layouts. Vertical distance biases a nearest-point search down a slope. Below the local road by more than 4 m, the search follows horizontal position without awarding a checkpoint, crossing the line or resetting energy recovery. The search window stays local.

The race checks the next 1.5 s against moving and parked cars and emergency vehicles. A second check along the racing surface catches approaching rivals on bends. The safety car can cross to the pits, so it reserves both edges when close. The [rescue tests](../worker/test/rescue.test.js) check that the vehicle director supplies direction and speed. A fall cannot return a driver who has left the car.

The lift repairs impact damage and clears old contact impulses. It preserves setup, tyre wear, flat spots, temperatures, stored energy, recovery allowance, track objects, race timing and previous infringements. Only a stop can put on a fresh set. The previous grid reset remains available for historical modules that lack a rejoin operation. Time trials and duels never call it for a lift.

Run `node tools/race-report-check.mjs PORT OUTPUT --drive --lift` against a local bundled practice host through the shared queue. Supply a writable output directory. The test drives from eighth on the grid to 100 km/h with the keyboard, injects the fall signal for one browser tick and checks the actual simulation, traffic and returned car. The later finish, service and penalty events are scripted. It does not assess rescue animation quality or prove a safe gap for every trajectory.
