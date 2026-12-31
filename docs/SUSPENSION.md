# Physics Wave 3 — unsprung mass, kinematics, camber thrust, inertia tensor

Binding spec. Completes the "suspension kinematics and mass distribution"
factor: isolate the unsprung corners from the sprung chassis, let geometry
change wheel angles with travel, and derive the inertia tensor from an actual
mass layout instead of hand-set principal values.

## 0. Current values (December 2026)

The car weighs 800 kg. Where a number further down differs, it describes the
earlier 1,350 kg car.

| | Front | Rear |
| --- | ---: | ---: |
| Spring | 40 kN/m | 46 kN/m |
| Damper, bump / rebound | 3,380 / 4,420 N·s/m | 3,770 / 4,940 N·s/m |
| Third spring, for both wheels moving together | 145 kN/m after 10 mm (3,000 N·s/m) | 185 kN/m after 10 mm (3,900 N·s/m) |
| Anti-roll bar | 36 kN/m | 18 kN/m |
| Spring compression at rest | 36 mm | 45 mm |
| Roll center height | 65 mm | 105 mm |

| Mass | kg | Position (x, y, z) |
| --- | ---: | --- |
| tub and body (box 1.9 × 1.1 × 4.4 m) | 350 | (0, −0.35, 0) |
| engine and gearbox | 220 | (0, −0.35, −0.90) |
| driver | 80 | (0, −0.15, +0.20) |
| fuel | 40 | (0, −0.40, −0.30) |
| ballast | 22 | (0, −0.55, +0.60) |
| 4 wheels with hubs and brakes | 4 × 22 | hardpoints |

`vehicle_mass_data()` computes the center of mass (0.51 m above the road,
0.226 m behind the middle of the wheelbase) and the inertia: pitch 905, yaw
1,033, roll 207 kg·m². The car starts to tip at 1.64 g without downforce, above
the grip of its tires. The skidpad harness measures 1.75 g on 60 m with
downforce, with 4.5° more slip at the front than at the rear.

## 1. Quarter-car unsprung mass (per corner)

Add per-wheel unsprung mass `m_u = 22 kg` (wheel + brake + upright) with 1-DOF
travel along the strut axis (chassis-local −Y at the hardpoint):

- State per wheel: `travel` (m, wheel center offset below hardpoint measured
  along the strut) and `travel_vel` (m/s). Integrated at the existing 1600 Hz
  sub-step (explicit; ω_tire ≈ 15 Hz ⇒ ω·dt ≈ 0.06 — stable).
- **Tire vertical spring** replaces the direct kinematic contact: penetration
  `p = (road contact height along strut) − (wheel bottom)`;
  tire force `F_t = k_tire·p + c_tire·ṗ` clamped ≥ 0, with
  `k_tire = 200 kN/m`, `c_tire = 300 N·s/m`. `Fz` fed to the brush model is
  **this tire force** (not the suspension force) — kerb/bump load spikes now
  come from tire stiffness + unsprung dynamics, which is the entire point.
- Suspension spring/damper (existing k, dampers) acts between chassis and the
  unsprung mass; its reaction applies to the chassis at the hardpoint (as
  today). Unsprung equation of motion along strut:
  `m_u·(dv) = F_t − F_susp − m_u·g_along_strut`.
- Sprung mass is the total less `4·22 = 88 kg`: 712 kg today, 1262 kg in the
  1,350 kg car this section was written for.
- Travel clamps as today (max_travel); on clamp, kill travel_vel toward the stop.

### 1a. Heave element of track version 3 (30 December 2026)

Versions 1 and 2 have a third spring per axle on the mean compression of its two wheels: 145 kN/m front and 185 kN/m rear per wheel, behind a gap of 10 mm, with a damper of 3.0 and 3.9 kN s/m. On a track with feature bit 2 it is replaced by `car2_heave` (`physics/src/car2.c`): 280 and 310 kN/m per wheel with no gap, 4.5 and 5.5 kN s/m, and a stop of 600 kN/m beyond 22 and 30 mm. The platform then sinks 38 mm front and 62 mm rear from standing to 280 km/h, tyres included, where versions 1 and 2 sink 57 and 82 mm; the rear tyres alone give 40 mm of that. The aero map is read at the height the softer element would have reached under the same load (`car2_aero_heights`), so downforce and balance stay within 1 % of versions 1 and 2. Reasons, measurements and what was tried: [DRIVING-NEXT](DRIVING-NEXT.md) §11.

### 1b. The body's swing on a living road (30 and 31 December 2026)

With the element of §1a the body stands on springs stiffer than its tyres (320 and 356 against 200 kN/m per wheel). A damper beside the spring can then take at most 0.12 of critical damping out of the body's swing, whatever its size; above 65 m/s the stall edge of the floor adds stiffness without damping, and near the heave stop only the tyre is left. Measured on a smooth road: 0.13 at 40 m/s, a few hundredths above 65. The recorded car has about 0.28 at 4.6 Hz. Stiffer tyres, softer heave springs, stronger dampers and tyres with ten times the damping were driven, alone and together, and do not reach it. So springs, dampers and tyres stay as they are.

On a track with feature bit 4 the air under the floor damps the body against the road (`relief_air` in `physics/src/surface_relief.c`): 100 N s/m per m/s of speed on each axle, along the normal of the designed road under it. The form follows from a floor that has to push air out through the gap round its edge; **the size is fitted**, three times what that estimate gives. It is nothing at a standstill, beside the road, on kerbs, and with a wheel of the axle in the air, and it can only take energy. `tests/test_ride.c` drives slopes, crests, banks and the way off the road with it and without it. Account and numbers: [ROAD-SURFACE](ROAD-SURFACE.md) §8.

## 2. Kinematic camber and toe

- Static setup: camber `−1.5°` front / `−1.0°` rear; toe `+0.05°` out front /
  `+0.15°` in rear (per side, conventional signs: toe-in = leading edge inward).
- Bump curves (linear in travel about static settle):
  camber gain `−1.0°` per 25 mm compression (both axles);
  bump toe `+0.10°` per 25 mm on the rear only (toe-in under load = stability).
- Toe adds to each wheel's steer angle (mind left/right sign); camber feeds §3.

### Wheel sides

The chassis faces +Z with +Y up. The left axis is `up × forward = +X`.
Wheel slots retain their original hardpoints in FR, FL, RR, RL order.
Let `s` denote the sign of the local hub X coordinate. A positive steering
angle turns left. The wheel receives `−s · toe_in` so the leading edge
moves inward for positive toe. Negative camber inclines the top of each
wheel inward through `γ = chassis_lean + s · camber`.

At the front axle, the kingpin scrub term in the rack demand is
`s · Fx · scrub_radius` before division by the steering ratio. Equal forces
on both sides cancel. Unequal forces leave a signed contribution.
The suspension test reverses longitudinal slip on one tire at a time to
isolate this contribution from the lateral trail term.

## 3. Camber thrust in the brush model

Camber acts as an equivalent lateral slip contribution at the patch:
`σy_eff = σy + k_camber_thrust · sin(γ)` with `k_camber_thrust = 0.6`
(γ = wheel camber relative to the ROAD normal, i.e. chassis roll and road
banking included via the contact-basis projection). It flows through the same
bristle adhesion/sliding split — thrust saturates with everything else, no
bolt-on force. Sign such that negative camber on the outside wheel adds grip
INTO the corner.

### Load transfer calibration

Correcting the side signs raised the 60 m skidpad result to 1.144 g.
Reducing the camber coefficient to 0.3 raised it further to 1.158 g.
The current calibration retains the 0.6 coefficient and uses
`k_load = 0.19` in the load sensitivity model in DRIVETRAIN.md §5.
At 3,500 N the load factor is still exactly 1. At 2,000 N and 5,000 N
the factors are about 1.081 and 0.919. The warm tire sweep yields a
combined peak of 7,703 N across the latter pair versus 7,980 N under
equal loads, a 3.5% reduction. These are model measurements.

The native skidpad harness measured 1.089 g with the front axle slipping
4.13° more than the rear. The launch harness measured 41.35 m to stop from
29 m/s. Wheel positions and the state format are unchanged. The new tire
forces change trajectories, so saved replays need their matching kernel.

## 4. Inertia tensor + CoM from a mass layout

Replace hand-set inertia with values computed from (first layout, today's is in §0):

| item | mass | local position (x,y,z) |
|---|---|---|
| tub/body (uniform box 1.9×1.1×4.4) | 900 kg | (0, 0, 0) |
| engine+gearbox | 220 kg | (0, −0.10, −0.90) |
| driver | 80 kg | (0, 0.00, +0.20) |
| fuel | 40 kg | (0, −0.20, −0.30) |
| 4 × unsprung (as points at hardpoints) | 4×22 | hardpoint positions |
| ballast (remainder to 1350 total) | 22 kg | (0, −0.30, +0.60) |

Compute composite CoM + principal inertia (box formula + parallel axis for
points) at compile time or in vehicle_create (fixed float math). Apply via the
Box3D mass-data API (keep the existing com_drop intent: aim for a CoM height
within ~2 cm of current so grip balance carries over; adjust ballast Y if
needed and note it). Log/report the computed tensor in NOTES.md — expect yaw
inertia well under the old 2600 kg·m² (mass concentrated near center).

## 5. Validation gates

1. Existing suites PASS. Justified threshold updates expected: test_vehicle
   settle (suspension now carries sprung weight only ⇒ ~mg_sprung/4k) and any
   lap-time drift. Determinism 2-run identity mandatory.
2. NEW test_suspension: (a) settle consistency: tire compression ≈
   corner_weight/k_tire and spring ≈ sprung_corner/k_s (±10 %);
   (b) unsprung resonance: after a 3 cm road step (use the analytic kerb or an
   initial travel offset), the wheel oscillates ~12–18 Hz and decays;
   (c) camber becomes more negative with compression (sign + magnitude);
   (d) warm brush sweep with γ = −3° vs 0°: Fy asymmetry/peak shift in the
   grip-adding direction.
3. wasm + smoke PASS; export surface unchanged; autopilot dev-next lap
   COMPLETES at --target-speed 18 (report time; some drift acceptable —
   justify direction: more grip from camber on loaded wheels, livelier yaw).
4. SimStateV1 unchanged (susp_compression now reports suspension-spring travel;
   wheel pos from unsprung state — keep fields meaningful).

## Addendum (2026-07-09, drivetrain & handling wave — anti-roll bars)

`vehicle_suspension_step` gained an `f_arb` input (docs/DRIVETRAIN.md §5):
per 1600 Hz substep the caller computes `F = k_arb · (c_this − c_other)` for
each axle pair from the CURRENT spring compressions and adds it to the strut
force (before the ±max_load clamp). Left/right forces are equal and opposite:
no net vertical force, pure roll-moment redistribution between the axles,
made meaningful by the tire load sensitivity of the same wave. Rates live in
kTuning (`arb_front = 20 kN/m`, `arb_rear = 14 kN/m`, front-stiffer per
DRIVETRAIN.md §5); tests/test_suspension.c passes `f_arb = 0` to keep the §5.2
single-corner gates unchanged.
