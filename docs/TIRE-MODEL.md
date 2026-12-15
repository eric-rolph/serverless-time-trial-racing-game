# AR-01 tire model

The chassis integrates at 400 Hz. Each of the four corners runs four fixed
substeps per tick for vertical load, slip, shared contact force, temperature
and wheel rotation. The controller, track and replay all use the same kernel.
This is a reduced-order brush model with two thermal nodes. It has no wear,
inflation pressure, local tread damage or finite-element carcass model.

## 1. The brush model

The normal force `Fz` comes from the tire spring and damper, including the
effects of the suspension, anti-roll bars and road height. Positive wheel
forces point forward and left. A contact with no load loses its shear state
and transmits zero force.

- The continuous contact strip has half-length
  `a = 0.075 sqrt(Fz/3500)` metres. The pressure profile is
  `q(ξ) = 3 Fz (1 − ξ²) / (4a)`, with `ξ = x/a − 1` and `x` measured from
  the leading edge.
- Raw longitudinal slip is `(ωr − v_long)/max(|v_long|, 0.8)`, clamped
  to ±4. The lateral target is `−v_lat/max(|v_long|, 0.8)` plus the camber
  contribution scaled by `|v_long|/max(|v_long|,0.8)`. Both components
  relax before entering the brush.
- With `r = Fz/3500`, the elastic demand vector is
  `d = (1.14 σx, 1.42 σy / (1 + 0.42 r))`. The bristle shear density
  `6.55e6 |d| x` acts along that vector. The longitudinal belt and lateral
  carcass have different elastic rates. Cornering stiffness grows
  sublinearly with load. Where elastic demand exceeds `μs q`, friction
  falls toward `μk = 0.72 μs` as
  `μk + (μs − μk)/(1 + 1.9 (elastic / (μs q) − 1))`.
- `μs = 1.325 μT μload μsurface`. The load term
  `clamp(1 − 0.19 (Fz − 3500)/3500, 0.70, 1.15)` reduces axle grip under
  load transfer. The warm paired peak drops by about 3.5% when 1.5 kN
  shifts between two 3.5 kN tires. Wetness and off-track material affect
  `μsurface`. See [Road surface §7](ROAD-SURFACE.md#7-wet-practice).

In normalized coordinates `u = x/(2a)`, the adhering region ends at
`max(0, 1 − 2 cp a² |d| / (3 μs Fz))`. We integrate its force and first
moment analytically. A four-point Gauss–Legendre rule follows the
remaining sliding interval. The moving boundary avoids the periodic
change in slope caused by whole bristles switching between states.

Integrating the strip gives one force vector shared by braking and cornering.
The ratio of its first moment about the center to its magnitude gives the
pneumatic trail, positive toward the rear of the patch.

## 2. Thermal layer

Both surface and core start at 25 °C. Dissipated power is
`P = max(0, Fx (ωr − v_long) − Fy v_lat)`. During a reversal, a returning
component can cancel work on another axis. Taking the absolute value on
each axis would heat a tire as it returned energy.

The surface receives `P / 3000` °C/s. It exchanges heat with ambient air
at `0.008 (1 + 0.05 v)` per second and with the core at 0.006 per second.
The core follows the surface at 0.002 per second. Contact adds exchange
with 30 °C pavement at 0.02 per second and, in the wet, with ambient water
at `wetness (0.025 + 0.002 min(v,55))` per second. Speed is in m/s.

The grip multiplier `μT = clamp(1 − 0.000025 (Tsurf − 85)², 0.88, 1)`
is 0.91 at 25 and 145 °C. Thermal and slip state influence the replay hash
through the forces.

## 3. Steering feedback

The virtual central wheel uses ±30° for ±390° of rim input. For each
front hub define `D = cos(δ) − side (0.84/2.60) sin(δ)`. Its heading
is `atan2(sin(δ),D)` plus toe. The virtual-work multiplier at that
knuckle is `J = 1 / (D² + sin²(δ))`.

`rack = Σfront J [Fy (signed_trail + 0.025) + side Fx 0.008] / 13`

Pneumatic trail follows travel via `signed_trail = trail v_long / max(|v_long|,0.8)`.
All four wheels apply the corresponding external moment `−Fy signed_trail`
about the road normal to the chassis. Caster and scrub act only in the
steering linkage, avoiding a second application of the contact force.

Side is +1 on the left and −1 on the right. Symmetric braking cancels
with the rack centered. Trail falls as the patch starts sliding. A small negative
pneumatic trail is possible around the peak while the mechanical caster
term remains positive. The output is a simulated command at the rim.
It cannot establish physical wheel torque or latency.

## 4. Validation

`test_tire` measures a 3,980 N peak at 7.80° on a warm 3,500 N contact.
Lateral force at 15° falls 8.50% below peak. Trail at 1°, 8° and 15° is
19.95, −2.20 and −1.45 mm respectively. The tests check force, trail,
cold grip, lateral relaxation, combined slip and load sensitivity.

`test_tire_dynamics` rotates 5,400 combined braking and turning inputs
through two grip levels and nine loads, comparing force and trail to an
independent 2,048-point integration. It also checks thermal power
signs, 45 free-wheel stability cases, release from lock, local wet grip,
wet replay and telemetry. `node physics/tests/wasm_smoke.mjs` verifies
step and replay hashes in dry and wet conditions in the compiled module.

## 4b. Skidpad retuning (2026-07-08, after real-rig feedback)

Player report: "skids out too quickly above 75 km/h." Verified on a synthetic
60 m constant-radius skidpad (scratchpad harness, pure-pursuit radius hold,
0.125 m/s² speed ramp): breakaway at 83 km/h (0.88 g), terminal understeer,
**outside-front tire at 157 °C** — sustained cornering drove the loaded front
past the thermal cliff (μ floor 0.80) in ~90 s. Two root causes, two fixes:

1. **Thermal balance**: `C_s 1500 → 3000 J/K` (equilibrium arrives over
   minutes, not one lap), `k_T → 2.5e-5` with floor `0.88` (cold ≈ 0.91,
   worst-case hot ≈ 0.88 — a warning, not a cliff).
2. **Aerodynamic downforce** (it's a race car): `F = cl·v²` per axle,
   `cl_front = 1.1`, `cl_rear = 1.4 N/(m/s)²` (rear-biased for stability).
   ≈ +10 % grip at 23 m/s, +17 % at 30 m/s.

After: breakaway 89.9 km/h (1.04 g) cold or warm, outside-front peaks 125 °C,
still front-limited at the absolute limit (stable). Autopilot lap on the
archetype track: 65.4 s → 57.6 s at its original target pace.

## 5. Wheel telemetry

The packed ABI still reports raw kinematic slip. Additive getters expose
surface and core temperatures, applied mean patch forces, final substep
load and thermal grip. Utilization is the substep mean of
`clamp(|F| / (0.85832 μs Fz), 0, 1)`. The denominator estimates the
combined peak from the reference sweep. A sliding tire can read below
100% because its force has dropped below peak. Use slip to detect a lock.
These channels are read-only and do not change replay results.

## 6. Slip relaxation

With load ratio `r = Fz/3500` and road speed `v` in m/s, the lateral
relaxation length in metres is
`L = 0.3 sqrt(r) 1.42/(1+0.42r) clamp(1+0.003(v−15),0.95,1.15)`.
This models lateral stiffness divided by carcass stiffness, taking
carcass stiffness proportional to patch length. The time constant
`min(L / v, 0.05)` uses the numerical speed floor above. The bounded
implicit midpoint step takes a fraction `min(1, dt/(τ+0.5 dt))` of
the remaining error. The coefficients are AR-01 calibration choices.
[Experimental tire research](https://doi.org/10.3390/s22176380)
informs the direction of speed and load effects, using a different tire.

For the longitudinal update let `C = 2 × 1.14 cp a²` be the initial brush slope,
`R = C r²/I` the free-wheel response coefficient, `r = 0.33 m` and
`I = 1.2 kg m²`. The model uses a reference longitudinal length of
0.16 m, comparable with the full 0.15 m nominal contact strip. It adds
the wheel feedback rate to the contact renewal rate.

```
vx = max(v, dt R / 2.70)
1/τx = vx / 0.16 + R / vx
σx += dt / (τx + dt) (target_x v / vx − σx)
```

The denominator floor bounds the discrete wheel gain at low speed and
high load. The update is backward Euler on the longitudinal lag at the
current wheel speed. The applied force then changes angular velocity
through reaction torque. The driven axle can carry additional reflected
inertia. This calibration uses the free-wheel inertia for the lag.

The native test accelerates on a 9 km radius flat circle, applies full
brakes for 0.4 s, then releases. Overshoot is the maximum positive raw
slip of the right front during the following half second. Recovery is the
first time after which absolute slip stays within 4%.

| Starting speed | Previous overshoot | Current overshoot | Previous recovery | Current recovery |
|---|---:|---:|---:|---:|
| 10 m/s | 3.14% | 2.84% | 20 ms | 20 ms |
| 20 m/s | 1.94% | 1.86% | 42.5 ms | 42.5 ms |
| 30 m/s | 1.08% | 1.08% | 62.5 ms | 62.5 ms |

The comparison uses the previous build at `f5e5c22` and identical
controls. Speeds at release differ slightly. These are internal regression
measurements on the AR-01. They do not establish agreement with a
different simulator or with physical tire data.
