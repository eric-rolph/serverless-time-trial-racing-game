# What a half-second lock leaves on the tyre

Race length changes the damage from the same lock. In [sWearStep](../physics/src/vehicle.c)
the [race wear multiplier](../worker/public/js/rival-pace.js) accelerates both
sliding wear and flat spots. A saturated flat costs three percentage points
of compound grip and reduces the contact radius once per turn. A low wear
percentage can therefore hide a significant mechanical change.

This describes the tyre of track versions 1 and 2. On a version 3 track with
feature bit 6 a lock-up is counted by sliding power at one spot and is no longer
scaled by the race length ([DRIVING-NEXT](DRIVING-NEXT.md) §8 item 17).

## Reproduce

From the repo root run `node tools/tyre-history.mjs NEW.json` through the
shared queue (2 threads, 3 GB). Supply a fresh path. The [tool](../tools/tyre-history.mjs)
checks the stock kernel and course hashes, repeats every case from a fresh
instance, retains rejected cases and fails if any are rejected. Each trace
digest covers controls, state bytes and wheel telemetry at 400 Hz.
[Regression tests](../worker/test/tyre-history.test.js) cover lock, rolling
load phase, thermal grip, steering and race length.

Local revision `afca89d`, kernel `7729201e2921`, stock setup. All 136 pairs
repeated exactly, with 444,125 ticks per pass and no rejects. Launch at full
throttle with automatic shifts. Lift for 100 ms, hold gear, then command full
brake without assists for 250 or 500 ms. Start from the grid (tread/core/disc
70/70/150 °C) or fresh pit service (85/82/250 °C). Check service resets each
wheel after every run.

* 64 medium runs on a neutral straight. Match approaches to 160 km/h.
  Enable wear only for braking and the following 300 ms. Coast to 110 km/h
  and apply full left or right steering for 100 ms.
* 24 straight runs with wear active throughout, including the rate from
  rotation 916937. Use soft in the dry and medium in the wet.
* 48 solo starts on Club and GP with their colliders. Use continuous race
  settings, lift at 120 or 145 km/h and stop sampling 300 ms after releasing
  the 500 ms brake. All 16 five- and ten-lap comparisons matched exactly.

## Wet grid start, 500 ms brake, neutral straight

The right front stopped for 155 loaded ticks at every rate (zero angular
velocity, slip ≤ −0.99, load above 250 N, speed above 18 km/h). At steering onset
all four wheels were rolling, with less than 4% absolute slip and no brake pressure.

| Wear setting | Right front flat | Wear | Load swing | Front response |
|---|---:|---:|---:|---:|
| Disabled | 0 | 0% | 453 N | 0.5362 |
| Three laps, 1× | 0.220 | 0.253% | 452 N | 0.5331 |
| GP, 3.297× | 0.725 | 0.829% | 528 N | 0.5259 |
| Club, 6.454× | 1 | 1.611% | 624 N | 0.5223 |

Load swing averages peak minus trough over the final four complete wheel
turns. At Club rate every minimum fell within 0.13 radians of the flat.
Other load changes contribute too. Front response divides summed lateral
force in the steering direction by summed vertical load over the last 40 ms.
This transient includes speed history, temperature, wear and suspension motion.
Even with the dry pit set's thermal factor at 1.000, response fell from
0.9549 to 0.9366 between three laps and Club rate.

On **Club itself**, wet at the 145 km/h lift, the right front stopped for
155 ticks at all three settings. Flat severity reached 0.174 in three-lap mode
and 1 in both longer modes. GP gave 0.184 and 0.609.

## What the driver can measure

* [Telemetry](../worker/public/js/telemetry.js) samples at 20 Hz. Thermal
  grip uses 65% tread and 35% core temperature. Inspect wear and flat
  separately. Suspension travel alone cannot measure tyre deformation.
  The [tyre model](TIRE-MODEL.md) uses a compliant contact and brush forces.
  Impacts can cause radius, grip and drag penalties through a puncture
  scalar. Wheel damage is observable, air leakage over time is unmodelled.
* [Road physics](../physics/src/road.c) includes rubber, marbles and water.
  [Visible pickup](TYRE-SURFACE-CHECKS.md), debris and drying marks do not
  record transferable material on each tyre. [Graining and blistering](../worker/public/js/car.js)
  share a temperature-driven effect without separate evolving damage states.
  The hottest tread here reached only 97 °C.

These are local simulation checks. Real damage rates, sustained stints and
force feedback remain unverified. Compare separate lock and wear rates in
a versioned offline trial before changing physics or replay rules.
