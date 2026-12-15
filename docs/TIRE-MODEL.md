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

- The contact strip has 16 elements and half-length
  `a = 0.075 sqrt(Fz/3500)` metres. The pressure profile is
  `q(ξ) = 3 Fz (1 − ξ²) / (4a)`, with `ξ = x/a − 1` and `x` measured from
  the leading edge.
- Raw longitudinal slip is `(ωr − v_long)/max(|v_long|, 0.8)`, clamped
  to ±4. The lateral target is `−v_lat/max(|v_long|, 0.8)` plus the camber
  contribution. Both components relax before entering the brush.
- The elastic force density is `6.55e6 |σ| x`. It acts along the relaxed
  slip vector. When it exceeds `μs q`, the local coefficient falls from
  static friction toward `μk = 0.72 μs` according to
  `μk + (μs − μk)/(1 + 1.9 excess)` with
  `excess = (elastic − μs q)/(μs q + 1)`.
- `μs = 1.325 μT μload μsurface`. The load term
  `clamp(1 − 0.19 (Fz − 3500)/3500, 0.70, 1.15)` reduces axle grip under
  load transfer. The warm paired peak drops by about 3.5% when 1.5 kN
  shifts between two 3.5 kN tires. Wetness and off-track material affect
  `μsurface`. See [Road surface §7](ROAD-SURFACE.md#7-wet-practice).

Summing the strip gives one force vector shared by braking and cornering.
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

`rack = Σfront [Fy (trail + 0.025) + side Fx 0.008] / 13`

Side is +1 on the left and −1 on the right. Symmetric braking cancels at
the rack. Trail falls as the patch starts sliding. A small negative
pneumatic trail is possible around the peak while the mechanical caster
term remains positive. The output is a simulated command at the rim.
It cannot establish physical wheel torque or latency.

## 4. Validation

`test_tire` measures a 3,990 N peak at 7.75° on a warm 3,500 N contact.
Lateral force at 15° falls 8.54% below peak. Trail at 1°, 8° and 15° is
20.46, −2.19 and −1.47 mm respectively. The tests check force, trail,
cold grip, lateral relaxation, combined slip and load sensitivity.

`test_tire_dynamics` rotates 5,400 combined braking and turning inputs
through two grip levels and nine loads. It also checks thermal power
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
`clamp(|F| / (0.8604 μs Fz), 0, 1)`. The denominator estimates the
combined peak from the reference sweep. A sliding tire can read below
100% because its force has dropped below peak. Use slip to detect a lock.
These channels are read-only and do not change replay results.

## 6. Slip relaxation

The lateral time constant is `min(0.3 / v, 0.05)` seconds, where `v`
is longitudinal speed with the numerical floor above. Using that same
lag on longitudinal slip left a braking force active as a released wheel
reached rolling speed, accelerating it well past the road speed.

For the longitudinal update let `C = 2 cp a²` be the initial brush slope,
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
| 10 m/s | 140.59% | 3.14% | 382.5 ms | 20 ms |
| 20 m/s | 39.20% | 1.94% | 145 ms | 42.5 ms |
| 30 m/s | 16.08% | 1.08% | 105 ms | 62.5 ms |

The comparison uses the previous build at `bda8ecf` and identical
controls. Speeds at release differ slightly. These are internal regression
measurements on the AR-01. They do not establish agreement with a
different simulator or with physical tire data.
