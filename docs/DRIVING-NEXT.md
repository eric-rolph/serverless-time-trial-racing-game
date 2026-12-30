# Driving next: tyres, surfaces, a road that changes, truer circuits

Plan of 29 December 2026 for the next generation of the driving physics. Nothing here is built yet. The kernel code wins over every document, this one included.

Every number carries one of three labels: **[S]** from a source that is named, **[E]** an estimate that a recording or a paper should replace, **[C]** a choice we make for the game.

## 1. What the driver gets

1. Every surface the picture shows also exists for the tyres: gravel stops the car, artificial turf is slick, a paved run-off lets you carry on, sand and dirt each behave their own way.
2. Circuits differ under the wheels: young and old tarmac, concrete, patches, street bumps, four kinds of kerb, crossfall.
3. Tyres have a pressure, three temperatures across the tread, layers that heat at different speeds, and compounds that differ in character, not only in grip.
4. The road changes while you drive: rubber, marbles, dust, later water that collects and dries.
5. The car spends its battery like the real ones, and its rear wheels can lock.
6. Generated circuits follow the rules real designers follow, and are scored for that.

## 2. Three rules that shape the plan

**Old tracks stay bit for bit.** All new behaviour sits behind track version 3. A version 1 or 2 file takes exactly today's code path. The new tyre and the new car are gated the same way, by the track version, so no old lap changes.

**One release resets the standings once.** The board key holds the hash of the kernel file (CONTRACTS §7). So any change of kernel bytes starts new standings on every circuit, even when old tracks drive identically. Three things force new standings:

| What changes | Which boards restart |
|---|---|
| Kernel bytes, however small | All |
| A track file (for example `gp` repacked as version 3) | That circuit |
| `WORLD_LAYOUT_VERSION` | All |

All kernel work of this plan therefore ships as **one kernel release**. Each feature also has a bit in the track file, the light footprint of §5 included. A version 3 file with every bit off must drive exactly like its version 2 twin, which is the test that the gate holds. A feature that is not ready stays switched off in the tracks and can be switched on later by new track files alone. A later fix inside the kernel costs a second reset, and that is the user's decision. Generator and client packages need no reset.

**Budget.** Measured on this PC in Node, rotation circuit 916939, 40 s of driving (§10):

| | Microseconds per step | Against today |
|---|---|---|
| Today's kernel | 6.90 | |
| Allowed (+15 %, browser and referee) | 7.94 | +15 % |
| This plan, as tried | 4.37 | −37 % |

The plan comes out cheaper than today because it also removes today's largest cost, the five full road searches per tyre (§5). A 90 s lap replays in about 0.16 s instead of 0.25 s on this PC. Memory grows by about 1 MB per loaded track.

## 3. One surface truth per circuit

Today the kernel knows road, kerb and grass. The picture works out gravel, turf, paving, cobbles and soil by its own rules in `track.js` and `surface-geometry.js`. The two can disagree, and the tyre check of 29 December showed that visible dirt changes no force. From version 3 on, the generator decides and everybody else reads.

**Where.** TRK1 version 3 is version 2 plus a list of chunks after the props: `TRX1` (unchanged) and a new binary chunk `SRF1`. The kernel walks the chunks by magic and length and skips what it does not know. An old kernel refuses version 3, so nobody can drive a new track the old way by accident.

**What `SRF1` holds.**

```
u16 format, u16 materials table edition, u32 feature bits
session: air and road temperature, rubber level, dust level, rain plan (up to 8 points of time and rate)
per centreline sample (2.5 m): up to 12 bands from left to right,
    each { right edge in cm from the centreline, material, parameter }, plus crown in 0.1 mm
features: up to 4096 small things { sample, lateral, length, width, height 0.1 mm, kind, material }
```

- **Resolution.** 1 cm across the road, 2.5 m along it. A band may change between two samples, and the kernel blends over the tyre's own footprint, as it blends paint today. 52 bytes per sample, about 85 KB for a 4 km lap before compression.
- **Parameter** means the age of asphalt or concrete (0 to 15), the profile of a kerb, or the number of a patch.
- **Features** are single bumps, sunken patches, drain covers, slab joints and seams. They replace today's fixed seam every 42 m.
- **Road state** (rubber, marbles, dust, water) is not in the file. It is a grid in kernel memory, 32 columns across the road and one metre beyond each edge, one row per sample: cells of 2.5 m by about 0.45 m, 0.9 MB for 4 km. It starts from the session values in the file and then changes only through the laws in §7, so the referee rebuilds it exactly.

**Who reads it.**

| Reader | How |
|---|---|
| Kernel | `surface.c`: band under each tyre, and under the left and right edge of its footprint. Gives grip, rolling and digging drag, softness of the ground, height profile, what sticks. |
| Picture | New `surface-map.js` parses the chunk into band outlines and materials. The looks lane switches the ribbons in `track.js` to it. Rubber, marbles, dust and water are drawn from the kernel's grid (new export `sim_road_state_ptr`), no longer from a history of its own. |
| Sound | Loop and hit chosen by the material under each tyre (new export `sim_tire_material`). Level from load, speed and the material's roughness. |
| Force feedback | Nothing new needed for the wheel: height and grip already reach the rack through the tyre forces. For pads, one output `sim_tire_buzz` (roughness pitch times speed). |
| Dust, stones, spray | From material, slip and the kernel's pickup values. |
| Generator and scoring | The same Python module writes and reads the chunk. |

**One table of materials.** It lives in the kernel (`materials.inc`). The build writes it out as JSON for the client and the generator, with its edition number, and a test fails if the copies differ.

**Until the looks lane has switched over**, the generator writes bands that describe what `track.js` draws today, and `tools/surface-agree.mjs` compares material by material at some thousand points. Release needs 99 % agreement by area and no disagreement inside the white lines.

## 4. Materials

Grip is relative to clean, bedded-in asphalt in the dry. "Wet" is the further factor when soaked, relative to what asphalt keeps. Rolling drag is a share of the wheel load. Digging drag is a further share that applies when the ground gives way.

| Material | Grip dry | Wet factor | Rolling | Digging | Relief | Sticks to the tyre |
|---|---|---|---|---|---|---|
| Asphalt, bedded in (reference) | 1.00 | 1.00 | 0.0135 [existing] | 0 | today's 0.9 to 1.8 mm waves | rubber, off line |
| Asphalt, new (age 0 to 1) | 0.97 [E] | 0.85 [E] | same | 0 | half | little |
| Asphalt, old and open (age 10+) | 0.99 [E] | 1.08 [E] | same | 0 | 1.6 times, cracks | rubber; wears tyres 1.35 times [E] |
| Asphalt, polished (streets) | 0.94 [E] | 0.80 [E] | same | 0 | 1.2 times, bumps as features | dust |
| Concrete, brushed | 0.93 [E] | 0.92 [E] | 0.012 | 0 | joints every 5 m, 2 to 4 mm | dust; 4 °C cooler [E] |
| Paint (lines, markings) | 0.935 [existing] | 0.72 [from existing] | same | 0 | none | nothing |
| Kerb, painted concrete | 0.935 [existing] | 0.72 [from existing] | same | 0 | by profile, §5 | nothing |
| Artificial turf | 0.80 [E] | 0.45 [E] | 0.03 | 0 | 2 mm | nothing; wipes dust off |
| Paved run-off | 0.96 [E] | 0.95 | same | 0 | 1.3 times | dust |
| Abrasive run-off strip | 1.05 [C] | 1.05 | 0.02 | 0 | coarse | none; wears tyres 3 times [C] |
| Grass | 0.55 [existing] | 0.62 [existing] | 0.095 plus 12 N per m/s [existing] | 0 | today's turf waves | cuttings, moisture |
| Gravel | 0.60 [E] | 0.90 | 0.05 | 0.30 plus 0.004 per m/s [E] | 20 mm, short | stones, dust |
| Sand | 0.50 [E] | 1.05 | 0.06 | 0.40 [E] | 10 mm, long | sand |
| Dirt, soil | 0.65 [E] | 0.55 (mud) [E] | 0.04 | 0.08 | 15 mm | dust dry, mud wet |
| Concrete grass grid | 0.70 [E] | 0.80 | 0.03 | 0 | 8 mm blocks | soil |
| Cobbles | 0.80 [E] | 0.70 [E] | 0.02 | 0 | 6 mm every 12 cm | dust |
| Metal (drain cover) | 0.75 [E] | 0.45 [E] | same | 0 | step of 3 to 5 mm | nothing |

- **Digging.** The target for gravel is that a car with all four wheels in the bed and no brakes slows at about 0.7 g at 150 km/h and 0.4 g at walking pace [E]. Spinning wheels dig deeper: the digging share grows with wheel slip. The car can always crawl out, because the drive keeps at least 0.1 g in hand [C]. No sudden stop, no flip.
- **Soft ground** also softens the tyre spring, as grass does today (0.82).
- **Pickup** is two values per tyre: loose (marbles, stones, cuttings) and fine (dust, sand, mud). Each takes up to 6 % of grip [C]. Loose rubs off over about 400 m of loaded rolling, faster when the tyre is hot and sliding. Fine goes in about 150 m. Mud takes 800 m [C]. Dirt that comes off lands on the road and stays there for the next lap.
- **Telling them apart.** Each material has its own relief pitch (felt in the wheel and the pad), its own sound loop (eight exist already) and its own dust or stones. The generator must put a warning strip (kerb, turf or rumble strip, at least 0.8 m) wherever the racing line comes within a metre of anything worse than paved run-off.
- No simulator or road measurement backs these numbers yet. The recordings in §13 replace the [E] values in order of value.

## 5. Kerbs and the shape of the road

The kerb is a profile picked by the band's parameter. All are analytic and smooth, like today's sawtooth.

| Profile | Shape | Where the generator puts it |
|---|---|---|
| Flat painted | level with the road, paint grip only | entries, fast corners, streets |
| Ramp with teeth (today's) | 20 mm teeth every 42 cm, 8 mm lip | apex of medium corners |
| Rumble, sunk | ribs 10 mm deep every 30 cm, falls away 2 % | exits, 1.5 to 2.5 m wide |
| Sausage | smooth hump 50 mm high and 40 cm wide behind the apex kerb [E] | chicanes and slow apexes only |

- **Relief by material and age.** The three long waves keep their wavelengths, which were chosen to stay clear of the 15 Hz wheel-hop. Their height scales with the material (table above). The braking washboard grows with age. Seams, patches and covers come from the feature list.
- **Crossfall.** Today every road has a 25 mm crown, about 0.4 %. Real tracks drain with 1.5 to 3 % (FIA Appendix O, from memory, not verified: the public PDF gave error 404 on 29 December). The generator already tilts corners through the `up` vector. From version 3 it also tilts straights one way by 1.5 to 2.5 %, and writes a crown only for streets and old roads. The kernel takes the crown from the file.
- **Footprint.** The kernel samples five points under each tyre, each with a full search of the centreline. That is 44 % of a step (§10). On version 3 the four outer points reuse the centre's search and only evaluate the profile again. On plain asphalt, where no relief is shorter than a metre, they are skipped: over 10 cm such waves differ by micrometres. Near edges, on kerbs, on features and off the road they stay. This pays for everything else in the plan.

## 6. Tyre

**Exists:** brush model with combined slip, relaxation, load sensitivity, camber, a surface and a core temperature, wear as one number, flat spots, three compounds that differ in grip and life.

**Missing, and the simplest model that gives the sensation:**

| Item | Model | State per wheel |
|---|---|---|
| Inflation pressure | Gas at fixed volume: `p = p_cold (T_gas + 273) / (T_cold + 273)` [S: gas law]. Cold pressure front and rear in the setup. | gas temperature |
| Carcass flex and contact patch | Vertical stiffness `k = k0 (0.25 + 0.75 p/p0)` [E]. Half length of the patch `a = a0 sqrt(Fz/Fz0) sqrt(k0/k)`: a softer tyre lies longer on the road. Cornering stiffness, trail and steering weight follow from `a` in the brush model as today. Flexing heat grows with `k0/k`. Grip falls 12 % per doubling of contact pressure [E], the same mechanism as today's load sensitivity. The patch moves sideways by `Fy / 250 kN/m` [E], which shifts the load between its shoulders. | none |
| Tread zones | Inner, middle, outer. Share of load per zone: a third each, shifted by camber, by pressure (high pressure loads the middle) and by side force (loads the outer shoulder). The brush model runs once with the mean grip of the three; running it three times costs more and gave no gain in the trial. | 3 surface temperatures |
| Layers of heat | Surface per zone (flash, seconds), tread bulk (sets grip and wear, tens of seconds), carcass (flexing heat, sets stiffness, minutes), gas and rim (sets pressure, minutes; the brake heats it). Capacities and conductances start from today's two nodes, split: 3 times 800 J/K, 4,000, 8,500 and 6,000 J/K [E]. | bulk, carcass |
| Wear | Per zone, from sliding work in that zone, times the abrasion of the material. Thin tread holds less heat: bulk capacity falls by up to 60 % [E], so a worn tyre cools quicker. The cliff stays. | 3 wear values |
| Graining | Builds when the tread slides while its bulk is below the window. Up to 8 % grip [C]. Cleans up through wear once the tyre works inside its window, within about three laps [C]. | 3 values |
| Blistering | Builds when the bulk is above the compound's limit. Up to 10 % grip [C], and stays until that zone has worn a further 15 % [C]. | 3 values |
| Flat spots | As today, but grown by sliding energy at one spot (about 280 kJ, which equals today's 90 m in the dry), so a wet lock-up flattens less. | as today |
| Locked tyre | Stays at about 0.66 of peak grip in the dry. Road tyres measure 0.6 to 0.75 [S: SAE 2010-01-0054, peak near 1.2, locked 0.7 to 0.9]. rFactor 2 shows almost no loss, which no other source supports. No source for slicks found: open. | none |
| Compounds | A row of numbers each: grip, lower and upper end of the window, how fast grip falls outside it, wear energy, tendency to grain, blister limit, flexing heat, tread stiffness, water it can clear. | none |

Starting values for the three dry compounds [C], to be tuned against the stint check:

| | Grip | Window °C | Life | Graining | Blister limit °C | Flex heat | Stiffness |
|---|---|---|---|---|---|---|---|
| Soft | 1.020 | 75 to 95 | 0.65 | 1.4 | 120 | 1.10 | 0.96 |
| Medium | 1.000 | 82 to 100 | 1.00 | 1.0 | 127 | 1.00 | 1.00 |
| Hard | 0.982 | 90 to 110 | 1.60 | 0.7 | 135 | 0.93 | 1.04 |

The soft tyre is ready after half a lap and overheats in long fast corners. The hard one needs two laps and then stays. Intermediate and rain tyres are two more rows and come with the water package.

Nominal pressures [C]: 1.50 bar front, 1.40 rear when warm, setup range 0.2 bar each way. At nominal pressure and 85 °C the new tyre must reproduce today's reference sweep (4,703 N at 7.9°, trail within 1 mm), so every existing balance test stays meaningful. The lap log already has a spare setup byte, which carries the two pressures without a new log format.

That makes about 20 values per wheel, against 4 today. Ranked laps run without wear today, and stay so. Wear, graining, blistering and flat spots matter in local races and practice stints.

## 7. A road that changes

All four are fields on the state grid. They change through tyres passing and through a slow sweep that visits four rows per step in a fixed order, so the whole lap is refreshed about once a second. No random numbers. Reset rebuilds the grid from the file.

| Field | Starts as | Changes by | Effect |
|---|---|---|---|
| Rubber | Session level times the generator's racing line | Laid in proportion to sliding work of a warm tyre | Dry up to +2.5 % [E] against clean asphalt, green track −2 % [E]. Wet: slippery, as the groove is today |
| Marbles | Off line in proportion to the session level | Made from wear, thrown two cells to the outside of the corner. A tyre pushes them aside and picks some up | Up to −8 % [C], and loose pickup |
| Dust and dirt | Session level, by landscape; more off line | Carried on from run-off by tyres over about 100 m. Each pass cleans its cell. Settles back over ten minutes | Up to −10 % [E], and fine pickup |
| Water | Dry, or the session value | Rain plan from the file fills each cell toward a depth set by its drainage. Drainage is worked out at load from the real slopes: crossfall thins the film, hollows collect puddles. Dries by time, faster where rubber is and where tyres pass, so a dry line appears | Damp film: today's wet loss. Depth: aquaplaning from a speed of `6.36 sqrt(p in kPa)` km/h for a smooth tyre in deep water [S: Horne, NASA TN D-2056], higher for tyres that clear water. Pressure therefore matters in the rain |

- The current fixed groove, the fixed marbles band and the fixed puddle pattern apply to versions 1 and 2 only.
- Air and road temperature come from the session values in the file and replace today's fixed 25 and 30 °C. Concrete and new black asphalt shift the road temperature under the tyre by a few degrees.
- In a ranked lap only the player's car changes the road. One car lays little rubber in one lap, which is true to life. What the driver feels is the session level, the marbles off line, and the dirt brought back after an excursion.
- In a local race the host reports where rivals drove (`sim_road_pass`). Local races are not refereed.
- Ranked rain needs the rain plan in the track file, so that all drivers of that board get the same weather at the same lap time. Until that is decided, water stays a practice and local race feature. The referee stays dry.

## 8. Car

| Question | Finding | Plan |
|---|---|---|
| Engine speed, 7,500 against 12,000 rpm | The gears already match the real cars if the kernel's speed is read as units of 1.6 rpm: 9.0, 11.6, 14.4, 17.4, 19.8, 22.6, 25.4 and 30.0 km/h per 1,000 rpm against 8.8, 11.5, 14.0, 16.6, 19.7, 22.4, 25.9 and 29.1 in the 2026 laps [S]. Peak power falls at 11,760 rpm on that scale. | Change the presentation only: displays, shift lights and engine sound multiply by 1.6. No kernel change, no reset. Cost: one constant in `car-data.js`, the pitch table of the engine voice to be checked by ear, shift thresholds in the tools. Scaling the kernel instead would change every bit for no gain. |
| Battery above 200 km/h | With the button held Apex gives the full 350 kW up to the rule's taper and matches the best tenth of the real laps (1.10 against 1.12 g at 200 to 225 km/h). Without the button it gives nothing and falls below the real median (0.44 against 0.78 g). Real cars deploy by a map and run out along the straight. | Automatic deployment at full throttle, full power to about 190 km/h and then tapering, fitted to the real medians: about 160 kW at the wheels at 212 km/h, 100 kW at 237, 80 kW at 262 [E from the 2026 laps]. The button becomes an override to the full taper, at the cost of the store. The lap budget of 8.5 MJ stays. One less thing to hold on a pad. |
| Rears that never lock | The kernel caps the rear brake torque at what the tyres can hold at each speed (`brake_rear_hold`, `brake_rear_aero`). That is a help the driver cannot see or change. In rFactor 2 the rears locked at 90 km/h at 80 % pedal. | Replace the cap by a brake migration map, as real cars have: the rear share falls as speed falls, from about 50 % at 280 km/h toward 30 % at 60 km/h [E from the car's own loads]. Stock setting keeps the fronts locking first in a straight line by about 6 %. The rears lock when the balance is set rearward, or when braking deep into a turn. Assist levels may keep a visible rear guard for keyboard and pad. |
| Locked front loses too much or too little | Apex loses from 3.0 to 2.2 g on front lock. rFactor 2 loses nothing. | Keep. See the locked tyre row in §6 and open question 4. |
| Braking at 225 to 250 km/h | Apex 3.56 g, rFactor 2 2.96 g, real 90th percentile 3.60 g. | Keep: agrees with the real laps. |
| All gears, full throttle, full brake | The comparison did not use first gear or the limiter. | A test matter, not a car fault. `tools/full-gears.mjs` exists, and the real laps use gears 1 to 8 up to about 11,900 rpm. |
| Part pedal | At 40 % pedal Apex needs 229 m, rFactor 2 199 m. | No change: the two cars have different brakes and pedal maps. The real laps do not show pedal travel. |

## 9. Tracks

**Exists:** six characters, three landscapes, per-corner bank with now and then a corner that leans the wrong way, width 11 to 15 m with more room at passing places, a level start straight, land with cuttings and banks, kerbs wherever a corner is tighter than 45 m, run-off as scenery.

**Missing:**

| Item | Rule for the generator |
|---|---|
| Era | Each seed is modern, heritage or street. It sets the ranges below and the mix of materials. |
| Width | Modern 12 to 15 m, heritage 9.5 to 12 m, street 8.5 to 12 m with sudden changes at blocks. Change at most 1 m in 20 m elsewhere (today 1 m in 25 m). |
| Start straight | Grid 15 m wide to the exit of the first corner (today 14.6 and 13.2 m). Line at least 250 m before the first corner (today at least 250 m where the straight allows). Grade at most 2 %. [FIA Appendix O from memory, not verified] |
| Crossfall and crown | §5. Tilt toward the lower side of the land. Transitions at least 40 m. |
| Kerbs per corner | Entry outside: flat. Apex: teeth, taller the slower the corner, sausage behind it only below 110 km/h. Exit outside: sunk rumble strip 1.5 to 2.5 m, then 1 to 2 m of artificial turf. Corners above 200 km/h: flat kerbs only. |
| Run-off per corner | Depth from the speed at the point where a car would leave: modern circuits pave slow corners and chicanes and put gravel outside fast corners, with a 2 m gravel strip behind the exit kerb. Heritage: grass, then gravel. Street: none, the wall. Sand replaces gravel in the desert. |
| History | One to three resurfaced stretches of a different age, most likely braking zones and the pit straight. Patches at slow apexes. Concrete at the grid boxes and the pit lane. On heritage seeds a disused link of old asphalt across a run-off. On street seeds markings, drain covers and concrete at junctions. |
| Landscape fit | Score the earth moved per kilometre and prefer the lap that follows the land. |

**Scoring.** `circuit_quality.py` keeps its fun score and gains a realism score, 0 to 100, reported beside it. A circuit is picked by fun, but only among those with realism of 70 or more.

| Part of realism | Measure |
|---|---|
| Rules | Width range and rate of change, grid and first corner, grades, vertical curves, crossfall between 1.5 and 3 % on straights, bank at most 10 % except one named corner |
| Drainage | Share of road with less than 0.5 % of slope in every direction (puddles). A little is character, much is a fault |
| Safety | For each corner: run-off depth and material against the depth needed from the speed there |
| Warning | No place where the racing line comes within 1 m of grass, gravel or a wall without a warning strip (§4) |
| Kerbs and surfaces | Every braking corner has an apex kerb, no band narrower than 30 cm, no kerb longer than 120 m, one to four asphalt ages |
| Land | Earth moved per kilometre, height of cuttings and banks |
| Driven check | One guided lap in the kernel on the finished file: no wheel leaves the ground on the line, vertical load swing on the line under a limit |

## 10. Measured costs

Throwaway code in a copy of the kernel outside the repository, same compiler flags. The unchanged copy rebuilt to the shipped file (sha256 d26622ba). Each variant drove the same closed-loop lap, then its own inputs were replayed and timed, best of nine. The trial code computed everything but passed it on through a factor of exactly one, so the car's path stayed the same.

| Trial | Step | Against today | Same path as today |
|---|---|---|---|
| Today's kernel | 6.90 µs dry, 7.06 wet | | |
| Profile code moved into its own function (needed for the gate) | 6.92 | +0.3 % | yes, same state hash dry and wet |
| Outer footprint points reuse the centre's search | 5.62 | −18.5 % | no, by rounding |
| Footprint only within 35 cm of an edge and beyond it, centre point alone on plain asphalt | 3.84 | −44.4 % | no, by rounding |
| Surface map: bands at three points per tyre, state grid read and written, digging force, sweep of 4 rows per step | 7.21 | +4.5 % | yes |
| The same with a sweep of 16 rows per step | 7.62 | +10.5 % | yes |
| Tyre: three zones, four layers, pressure, graining, blistering, wear by zone, at 1,600 Hz | 7.46 | +8.2 % | yes |
| The same once per step (400 Hz) | 7.09 | +2.8 % | yes |
| Brush model three times per tyre, on top | | +10 to +13 % | no |
| **Plan: light footprint, surface map, sweep of 4 rows, slow tyre states once per step** | **4.37 dry, 4.38 wet** | **−37 %** | no |

What follows from it:

- The slow tyre states (zones, layers, pressure, wear, graining) step once per 400 Hz tick with the mean power of the four sub-steps. Only slip, brush and wheel spin stay at 1,600 Hz. Their time constants are seconds, so nothing is lost.
- The sweep stays at 4 rows per step. Each further 4 rows cost about 2 %.
- The light footprint is a feature bit of version 3 like the others. It changes results only by rounding, and only there.
- The trial code is a stand-in. It has the arithmetic of the plan but not its tuning, and it lacks the kerb profiles, the feature list and the water law. Expect the real total a few percent higher, still far below today. Package 0 adds `tools/step-cost.mjs`, and every package reports its own cost with it.
- Measured at guide-car pace with the wheels mostly on plain asphalt. On kerbs and verges the footprint runs in full, so the cost there is that of the second trial row.

## 11. Packages, in build order

Ranked by what the driver notices per unit of risk. New code goes into new files. Package 0 puts every call into `vehicle.c`, `road.c` and `sim.c` once, so that later packages stay out of each other's way.

| # | Package | The driver notices | Files | Needs | Check, with pass limits | Risk |
|---|---|---|---|---|---|---|
| 0 | Gate and seams | Nothing | `sim.c` (version 3, chunk walk), `road.c`, `road.h`, `vehicle.c` (calls only), stubs `surface.c`, `tyre2.c`, `car2.c`, `roadstate.c`, build lists, `tests/test_gen3_gate.c`, `tools/golden-laps.mjs`, `tools/step-cost.mjs`, CONTRACTS §8 | none | Smoke hashes of versions 1 and 2, dry and wet, equal today's. 20 stored laps on `gp`, `club` and four rotation circuits replay to the same state every 400 ticks. A version 3 file with all feature bits off equals its version 2 twin tick for tick. Step cost on old tracks within 2 % | low |
| 1 | Surface map and materials | Gravel, sand, dirt, turf and paved run-off drive differently and sound right | `trackgen/surface_map.py` (new), `pack_track.py`, one call in `circuit_build.py`, `surface.c`, `materials.inc`, `tests/test_surface.c`, `worker/public/js/surface-map.js` (new), `tools/surface-agree.mjs`, `tools/tyre-surface-check.mjs`, ROAD-SURFACE | 0 | Coasting from 120 km/h with four wheels on each material: deceleration within 10 % of the table. Two wheels on it: the car pulls toward it and full lock holds it without a spin up to 150 km/h. Out of gravel from rest in under 6 s. Picture agrees at 99 % of points. Two replays byte for byte equal | medium |
| 2 | Car: battery map, brake migration, 12,000 rpm on the displays | Straights feel right without a button. Rears can lock. Rev counter reads like the real cars | `car2.c` (new), `worker/public/js/car-data.js`, `tools/full-gears.mjs`, `tools/brake-envelope.mjs`, DRIVETRAIN, FORMULA-26 | 0 | Full throttle without the button within 0.08 g of the real medians in each band from 150 to 300 km/h, with it within 0.08 g of the 90th percentile. Top speed with override and open wing 335 to 345 km/h. From 280 km/h the fronts lock first at stock balance at every speed, the rears first with the balance three steps rearward. Braking into a turn: releasing the pedal recovers the car within 0.5 s. Keyboard and pad assist tests still pass | medium |
| 3 | Tyre A: pressure, patch, zones, layers, compounds | Out-lap warm-up, pressures in the setup, tyres that go off when overdriven, three compounds with character | `tyre2.c`, `compounds.inc`, `tests/test_tyre2.c`, `tools/tyre-stint.mjs` (new), `worker/public/js/car-setup.js`, TIRE-MODEL | 0 | At nominal pressure and 85 °C: peak force within 1 % of 4,703 N, slip angle of the peak within 0.3°, trail within 1 mm. Pressure 0.2 bar down: heavier wheel, slower answer, more heat, more grip; up: the opposite, each monotone. Guide car, 12 laps: temperatures settle within 3 laps, none runs away. Soft beats medium by 0.4 to 0.8 % of lap time on lap 1. All existing balance and limits tests pass on a version 3 twin of their track | high |
| 4 | Kerbs and relief | Four kinds of kerb, smooth new tarmac, rough old tarmac, concrete joints, street bumps, crossfall | `surface_relief.c` (new), `trackgen/surface_relief.py` (new), `tests/test_relief.c`, generated `kerb-profiles.json` for the looks lane | 1 | Each kerb with two wheels at 60, 120 and 200 km/h: load never reaches the 20 kN clamp, no wheel in the air longer than 0.15 s except on the sausage, the car leaves the sausage straight at 100 km/h. Plain asphalt of any age at 200 km/h: load ripple under 6 % | medium |
| 5 | Tracks | Circuits of three eras, kerbs and run-off that fit each corner, patches and resurfaced stretches, a proper grid | `circuit_designer.py`, `terrain.py`, `trackgen/corner_surfaces.py` (new), `circuit_quality.py`, `test_quality.py`, `test_designer.py`, TRACK-TEST | 1, and 4 for kerb kinds | 60 seeds: at least 80 % reach realism 70, mean fun score falls by no more than 2 points, every rule of §9 holds, the guided lap passes. Mean width of the three eras differs by at least 1.5 m. Time to generate within +25 % | medium |
| 6 | Road state: rubber, marbles, dust, pickup | Off line is slippery and dirties the tyres, a green track is slower, your own dirt waits for you next lap | `roadstate.c`, `tests/test_roadstate.c`, `surface-map.js` (state texture), `tools/tyre-surface-check.mjs` | 1 | The paired check of 29 December now shows a force difference where the tyre is dirty and none where it is clean. Guide car, green against rubbered: 1 to 2.5 % of lap time. 200 m off line, then back: full grip within 300 to 500 m. Reset restores the grid. Two replays byte for byte equal | medium |
| 7 | Tyre B: wear by zone, graining, blistering, flat spots | Stints: tyres that grain when pushed cold, blister when cooked, wear on the loaded shoulder | `tyre2_life.c` (new), `tests/test_tyre2_life.c`, `tools/tyre-stint.mjs`, TYRE-HISTORY | 3, and 1 for abrasion | 15 laps: soft and hard cross over between lap 4 and lap 10. Two pushed laps on cold tyres grain them, three normal laps clean them. With wear off the state hash equals package 3 | medium |
| 8 | Water | Rain that builds puddles where the road is flat, a drying line, aquaplaning, rain tyres | `roadstate_water.c` (new), two rows in `compounds.inc`, `tests/test_water.c`, ROAD-SURFACE | 6, 3 | Steady rain reaches steady depth in 60 to 120 s. Puddles sit in the 20 flattest cells the generator names. A dry line appears where the guide car drives. Aquaplaning speed follows pressure within 10 % of the formula. Slick, intermediate and rain tyre each fastest in their own range of depth. Two replays byte for byte equal | high |

After package 0, packages 1, 2 and 3 touch different files and can be built side by side. Package 5 touches only the generator.

Release: packages 0 to 4 and 6 form the kernel release. Packages 7 and 8 ship in it if their checks pass by then, otherwise their bits stay off. Package 5 needs no kernel.

## 12. Not worth it now

- **Running the brush model once per tread zone.** Costs a further 10 to 13 % of the step (§10). The weighted mean gives the same sensations.
- **A finite-element or ring model of the carcass.** A 400 Hz step cannot carry belt dynamics. Pressure, patch length and relaxation give what the driver feels.
- **A fluid solver for water.** The drainage map from the real slopes puts puddles in the right places at almost no cost.
- **A finer state grid.** The picture can add detail. The forces cannot use it: the tyre is 23 cm wide.
- **Scaling the kernel's engine to 12,000 rpm.** Same car, every bit different.
- **Copying rFactor 2's locked tyre.** It is the outlier.
- **Ruts that stay in gravel, tyre growth at speed, wind, weather that changes the air temperature, punctures from kerbs.** Small effect for the driver, each a new source of trouble.
- **Frame-by-frame analysis of broadcast video for tyre numbers.** Telemetry and controlled recordings answer more per hour. Video stays for looking at roll, kerb strikes and spray.

## 13. Recordings that would settle a number

For Codex's second driving task, in order of value. Each is short, on dry Portland unless stated, three repeats.

| # | Recording | Decision it settles |
|---|---|---|
| 1 | Straight wheel, no pedals, 60 and 120 km/h, first two wheels then four on: grass, gravel, paint, flat kerb, raised kerb, paved run-off. Then the same with 10 % brake | Drag and grip of each material in §4 (gravel 0.30 plus 0.004 per m/s, grass, turf), and how hard the car pulls with two wheels off |
| 2 | Out-lap and 10 laps at a steady hard pace, softest and hardest compound, with the three tread temperatures, inner layers, carcass and pressure of every wheel | The four heat capacities in §6 and the pressure rise per lap |
| 3 | Steering ramps well past the peak at 120, 160 and 200 km/h, left and right | Slip angle of the peak and the fall after it (today 9 % at 15°), and grip at speed |
| 4 | Braking into a corner at three pedal levels, stock balance and 4 % rearward | Margin of the brake migration map: where the rears let go |
| 5 | Three laps each at 15 kPa below, at and 15 kPa above the stock pressure | Grip per pressure (12 % per doubling) and the share of stiffness that comes from pressure (0.75) |
| 6 | Five laps on a green road and five on a saturated one. Then 200 m off line and back, noting the metres until grip returns | Rubber +2.5 %, green −2 %, marbles −8 %, clean-off 400 m |
| 7 | Flat and raised kerbs with two wheels at 80 and 140 km/h | Kerb heights and the load peak |
| 8 | Steady light rain for five laps, then five laps drying, slicks against intermediates | Drying times and the crossover of the tyres |
| 9 | Locked stop and best unlocked stop from 200 km/h in a second car, if one is installed | Only whether rFactor 2's locked tyre is the same in another car. It cannot settle the real value |

The telemetry stalled in three sessions. Keep each session short and one test per departure.

## 14. Open questions

1. **Standings.** Is one reset of every board acceptable for this release, and may `gp` and `club` be repacked as version 3 in it?
2. **Ranked rain.** Rain plan in the track file and wet boards, or water in practice and local races only?
3. **Looks lane.** `track.js`, `tyre-marks.js` and `kerb-profile.js` must draw from the surface map and the kernel's road state. Until then the agreement tool guards the gap. Who switches them, and when?
4. **Locked slick.** No independent measurement found. 0.66 of peak stays an estimate.
5. **OpenF1 licence.** Not found on its public pages. This plan quotes figures worked out from its data. Check before this branch goes to a public place, and tell the user if commercial use is excluded.
6. **FIA Appendix O** needs a readable source. Its numbers here are from memory. Real pressures and working ranges of the 2026 tyres were not looked up: the values in §6 are on Apex's own scale.
7. **Session level for ranked laps.** Green, medium or rubbered? Proposed: medium [C].
8. **Rear lock on keyboard and pad.** The plan keeps a visible rear guard in the assist levels. Should the top level of each device drop it?
9. **Heritage width.** 9.5 m is true to old circuits. Whether it leaves room to race the rivals needs a race test before it ships.

## 15. Evidence used

- Kernel sources at `b992c85`: `physics/src/vehicle.c`, `road.c`, `sim.c`; generator `trackgen/`.
- rFactor 2 against Apex: `RF2-RESULTS.md` and Codex's `SUMMARY.md` of 29 and 30 December (Formula ISI 2012, dry Portland, single runs).
- Real laps: fastest qualifying laps of 2026 from OpenF1 public telemetry at about 3.7 Hz. Peaks are lower bounds. Suzuka's brake channel is excluded. The raw data is not in this repository. Its licence must be checked before any figure from it is published.
- FIA Appendix O could not be read (error 404). All its numbers here are from memory and marked so.
- No video was analysed for this plan. Video can add roll, pitch, slip angle and kerb strikes later, by viewing only.
