# AR-01 tire model

The chassis integrates at 400 Hz. Each of the four corners runs four fixed
substeps per tick for vertical load, slip, shared contact force, temperature
and wheel rotation. The controller, track and replay all use the same kernel.
This is a reduced-order brush model with two thermal nodes per tire, wear, flat
spots and three compounds. It has no inflation pressure or finite-element
carcass model.

## 1. The brush model

The normal force `Fz` comes from the tire spring and damper, including the
effects of the suspension, anti-roll bars and road height. Positive wheel
forces point forward and left. A contact with no load loses its shear state
and transmits zero force.

- The continuous contact strip has half-length
  `a = 0.077 sqrt(Fz/3500)` metres. The pressure profile is
  `q(ξ) = 3 Fz (1 − ξ²) / (4a)`, with `ξ = x/a − 1` and `x` measured from
  the leading edge.
- Raw longitudinal slip is `(ωr − v_long)/max(|v_long|, 0.8)`, clamped
  to ±4. The lateral target is `−v_lat/max(|v_long|, 0.8)` plus the camber
  contribution scaled by `|v_long|/max(|v_long|,0.8)`. Both components
  relax before entering the brush.
- With `r = Fz/3500`, the elastic demand vector is
  `d = (1.18 σx, 1.65 k σy / (1 + 0.65 r))`, where `k` is 1.05 at the front and
  1.20 at the rear. The bristle shear density `7.2e6 |d| x` acts along that
  vector and softens by 0.1% per °C of core temperature above 85 °C.
  Cornering stiffness grows sublinearly with load. The stiffer rear axle
  answers first and keeps a smaller slip angle than the front, which is what
  holds the car straight after a lift or a touch of brake in a corner.
- Where elastic demand exceeds `μs q`, friction falls toward `μk = 0.70 μs`
  as `μk + (μs − μk)/(1 + 2.25 (elastic / (μs q) − 1))`. A tread that slides
  faster than 2 m/s loses a further share, down to 0.79 of `μk` in the dry and
  0.63 in the wet. A wheel spinning under power keeps 0.955. This is why a
  locked wheel stops later than one held just short of locking.
- `μs = 1.595 μT μload μsurface μaxle μtread`. `μaxle` is 0.985 at the front and
  1.065 at the rear. The load term `clamp(1 − 0.138 (Fz − 3500)/3500, 0.70, 1.15)`
  reduces axle grip under load transfer: the warm paired peak drops by about
  2.5% when 1.5 kN shifts between two 3.5 kN tires. Wetness and off-track
  material affect `μsurface`. See [Road surface §7](ROAD-SURFACE.md#7-wet-practice).
  `μtread` holds the compound, wear and flat spots of §2b.

In normalized coordinates `u = x/(2a)`, the adhering region ends at
`max(0, 1 − 2 cp a² |d| / (3 μs Fz))`. We integrate its force and first
moment analytically. A four-point Gauss–Legendre rule follows the
remaining sliding interval. The moving boundary avoids the periodic
change in slope caused by whole bristles switching between states.

Integrating the strip gives one force vector shared by braking and cornering.
The ratio of its first moment about the center to its magnitude gives the
pneumatic trail, positive toward the rear of the patch.

## 2. Thermal layer

A new set starts at 70 °C, as if it came out of warming blankets. Dissipated
power is `P = max(0, Fx (ωr − v_long) − Fy v_lat)`. During a reversal, a
returning component can cancel work on another axis. Taking the absolute value
on each axis would heat a tire as it returned energy. Rolling and flexing add
the carcass power `H`.

The surface receives `(0.58 P + 0.35 H) / 2400` °C/s. It exchanges heat with the
air at `0.0075 (1 + 0.03 v)` per second and with the core at 0.052 per second.
Contact adds exchange with 30 °C pavement at 0.022 per second and, in the wet,
with ambient water at `wetness (0.025 + 0.002 min(v,55))` per second. Above
95 °C the surface sheds `0.007 (T − 95)²` °C/s, so a hard-worked rear tire
levels off near 115 °C. The core takes 0.65 H over 12,500 J/K.
Speed is in m/s.

One heat flow of `124.8 (Tsurf − Tcore)` watts connects the two masses.
The sign reverses when the core is hotter. A hot brake also transfers
`37.5 max(0, Tbrake − Tcore)` watts into the core. This effective path is
one-way. Each transfer debits its source by the same joules that reach
the destination. Disc heat capacity is 2,400 J/K. Convection, radiation,
water, contact and temperature bounds still exchange energy with the
environment. The brake path also operates on attached airborne tyres.
A missing wheel receives no heat.

A parked 400 °C brake with both tyre layers at 35 °C previously gained
1.93 J across the combined system in 0.625 ms despite zero driver work.
After the correction that interval loses 6.56 J, close to the 6.60 J
external cooling estimate. See the parked and six-second checks in
[test_road.c](../physics/tests/test_road.c) and the sheared-wheel
control in [test_damage.c](../physics/tests/test_damage.c).

This checks the exchange terms. Hysteresis remains an empirical heat
source. At 3,000 N, 40 m/s and zero tangential force the 1.35 multiplier
alone estimates more heat than the basic rolling work. A separate
power balance must account for deflection and dissipation before using
thermal traces for setup advice. Pressure uses a core-temperature
proxy. Neither a three-dimensional carcass nor a distributed thermal
field, graining or blistering is resolved.

Grip follows `T = 0.65 Tsurf + 0.35 Tcore`:

| T | Grip |
| --- | --- |
| below 82 °C | `1 − 4.8e-5 (82 − T)²`, not under 0.78 |
| 82 to 95 °C | 1 |
| above 95 °C | `1 − 7.5e-5 (T − 95)²`, not under 0.72 |

On a clean lap at a good club pace the fronts run at 75 to 95 °C and the rears at
90 to 115 °C, and the car crosses the line with at least 96% of its grip.

## 2b. Compounds, wear and flat spots

`sim_set_compound` picks soft (grip 1.014, life 0.70), medium (1, 1) or hard
(0.984, 1.55). At 1× a medium tire wears out after 17 MJ of sliding work,
sooner if the surface exceeds 110 °C. Above 8 m/s, a wheel rolling below
one tenth of its longitudinal road speed accumulates a flat spot. At 1×
and the 3,500 N reference load it reaches full severity after 90 m of sliding.
The grip loss for wear `w` and flat severity `f` is
`0.093 w + 1.6 max(0, w − 0.75)² + 0.03 f`. The flat also reduces the
radius at the road contact by up to 1.6 mm once per revolution.

`sim_set_wear` scales both forms of damage. Zero stops accumulation and
ranked runs start with both at zero. See [the lock and recovery checks](TYRE-HISTORY.md)
for the different race-length settings. `sim_pit_repair` clears both values
and sets the tread to 85 °C, core to 82 °C and brakes to 250 °C.

## 3. Steering feedback

The virtual central wheel uses ±30° for ±342° at the nominal 11.4:1 ratio. For each
front hub define `D = cos(δ) − side (0.84/2.60) sin(δ)`. Its heading
is `atan2(sin(δ),D)` plus toe. The 20 mm of caster trail shrink as the nose
dives. The virtual-work multiplier at that
knuckle is `J = 1 / (D² + sin²(δ))`.

`rack = Σfront J [Fy (signed_trail + 0.020) + side Fx 0.018 + Fz 0.018 sin(9°) sin(δ)] / 11.4`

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

`test_tire` measures a 4,703 N peak at 7.90° on a warm 3,500 N contact.
Lateral force at 15° falls 9.2% below peak. Trail at 1°, 8° and 15° is
20.6, −2.3 and −1.6 mm respectively. The tests check force, trail,
cold grip, lateral relaxation, combined slip and load sensitivity.
`test_balance` checks wear, compounds and the balance of the whole car.

`test_tire_dynamics` rotates 5,400 combined braking and turning inputs
through two grip levels and nine loads, comparing force and trail to an
independent 2,048-point integration. It also checks thermal power
signs, 45 free-wheel stability cases, release from lock, local wet grip,
wet replay and telemetry. `node physics/tests/wasm_smoke.mjs` verifies
step and replay hashes in dry and wet conditions in the compiled module.

## 4b. Skidpad retuning (2026-07-08, after real-rig feedback)

History: the numbers in this section belong to the 1,350 kg car.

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
`clamp(|F| / (0.8424 μs Fz), 0, 1)`. The denominator estimates the
combined peak from the reference sweep. A sliding tire can read below
100% because its force has dropped below peak. Use slip to detect a lock.
These channels are read-only and do not change replay results.

## 6. Slip relaxation

With load ratio `r = Fz/3500` and road speed `v` in m/s, the lateral
relaxation length in metres is
`L = 0.26 sqrt(r) 1.65/(1+0.65r) clamp(1+0.003(v−15),0.95,1.15)`.
This models lateral stiffness divided by carcass stiffness, taking
carcass stiffness proportional to patch length. The time constant
`min(L / v, 0.05)` uses the numerical speed floor above. The bounded
implicit midpoint step takes a fraction `min(1, dt/(τ+0.5 dt))` of
the remaining error. The coefficients are AR-01 calibration choices.
[Experimental tire research](https://doi.org/10.3390/s22176380)
informs the direction of speed and load effects, using a different tire.

For the longitudinal update let `C = 2 × 1.18 cp a²` be the initial brush slope,
`R = C r²/I` the free-wheel response coefficient, `r = 0.33 m` and
`I = 1.0 kg m²`. The model uses a reference longitudinal length of
0.16 m, comparable with the full 0.15 m nominal contact strip. It adds
the wheel feedback rate to the contact renewal rate.

```
τx = 0.16 v / (v² + 0.16 R)
σx += dt / (τx + dt) (target_x − σx)
```

The update is backward Euler on the longitudinal lag at the
current wheel speed. The applied force then changes angular velocity
through reaction torque. The driven axle can carry additional reflected
inertia. This calibration uses the free-wheel inertia for the lag.

The native test accelerates on a 9 km radius flat circle, applies full
brakes for 0.4 s, then releases. Overshoot is the maximum positive raw
slip of the right front during the following half second. Recovery is the
first time after which absolute slip stays within 4%.

| Starting speed | Overshoot | Recovery |
|---|---:|---:|
| 10 m/s | 1.72% | 42.5 ms |
| 20 m/s | 1.57% | 65.0 ms |
| 30 m/s | 1.14% | 87.5 ms |

These are internal regression
measurements on the AR-01. They do not establish agreement with a
different simulator or with physical tire data.

## 7. The tyre of track version 3

On a track file with feature bit 3 the brush model above runs with a friction
level 1.33 times as high and bristles as much stiffer, a steeper load law,
inflation pressure, three tread zones over a tread bulk, a carcass and the gas
with its rim, growth with speed and a compound table. The code is
`physics/src/tyre2.c`, the numbers and their labels are in
[DRIVING-NEXT](DRIVING-NEXT.md) §8, the test is `physics/tests/test_tyre2.c`
and laps are looked at with `tools/tyre-stint.mjs`. Everything in sections 1
to 6 describes the tyre of track versions 1 and 2, which did not change.

On a track that also carries feature bit 6 that tyre has a life
(`physics/src/tyre2_life.c`, [DRIVING-NEXT](DRIVING-NEXT.md) §8 item 17, test
`physics/tests/test_tyre2_life.c`): wear, graining and blistering by tread
zone at published rates, flat spots by the sliding power at one spot, a
carcass that fails, and one factor of tyre life for the session. The wear and
the flat spot of section 6 here (`sWearStep`) do not run there.
