# Driving next: tyres, surfaces, a road that changes, weather, truer circuits

Plan of 29 December 2026, revised on 30 December after an independent review (§19) and after the tyre lab (§20). Built so far: the tyre bench (package B); the gate, the seams, the live controls and lap log version 3 (package 0, §11a, §13, §14); the surface map, the materials and the track limit of the file, with a version 3 circuit through generator, game and referee (package 1, §5, §6, §13, §14); the car: heave element, energy rule, brake migration and the last three controls of the wheel (package 2, §11, §11a, §11b, §13, §14). Package 2 was repaired after its independent review (§11, §14): the rear brakes, the keyboard's brake, the map in corners. Package 3 is built: the tyre of version 3 with its friction level, pressure, zones, layers, growth and compounds (§8, §13, §14); it corrected this plan in several places, listed in §8. Package 3 was repaired after its independent review (§8 item 14, §14): a pit stop fits a new set in every layer, the friction level counts on dry, firm ground alone, and tests of their own hold the tyre in the running car. Package 3b is built (30 December, afternoon): the data of the user's five questions, part one (`artifacts/apex/TYRE-DATA.md`): gravel and sand, painted lines, the pressure as a rule with its level and a puncture, the compounds C1 to C5 with three named per circuit, the brake torque that grew with the tyre (§6, §8, §13, §14). Where that data contradicts this plan, the plan is corrected in place and says so. Nothing else is built yet. The kernel code wins over every document, this one included.

Every number carries one of four labels: **[S]** from a source that was opened and read, **[M]** worked out from public timing data (`TYRE-DATA.md`), **[E]** an estimate that a bench run, a recording or a paper should replace, **[C]** a choice we make for the game.

## 1. What the driver gets

1. A tyre that is complete and tested: every effect in §3 has a model, a bench test and a pass limit, or a stated reason for its absence.
2. Every surface the picture shows also exists for the tyres: gravel slows the car, artificial turf is slick, a paved run-off lets you carry on, sand and dirt each behave their own way.
3. Circuits differ under the wheels: young and old tarmac, concrete, patches, street bumps, four kinds of kerb, crossfall.
4. Tyres have a pressure, three temperatures across the tread, layers that heat at different speeds, and compounds that differ in character.
5. The road changes while you drive: rubber, marbles, dust, debris, water that collects and dries.
6. Weather follows one timeline that the sky, the light, the road and the rivals share.
7. The car spends its battery by a map that a lap can pay for, and its rear wheels can lock.
8. Generated circuits follow the rules real designers follow, and are scored for that.

## 2. Rules that shape the plan

**Old tracks stay bit for bit.** All new behaviour sits behind track version 3. A version 1 or 2 file takes exactly today's code path. The new tyre and the new car are gated the same way.

**One release resets the standings once.** The board key holds the hash of the kernel file (CONTRACTS §7).

| What changes | Which boards restart |
|---|---|
| Kernel bytes, however small | All |
| A track file (for example `gp` repacked as version 3) | That circuit |
| `WORLD_LAYOUT_VERSION` | All |

All kernel work therefore ships as **one kernel release**. Each feature has a bit in the track file. A version 3 file with every bit off must drive exactly like its version 2 twin. A feature that is not ready stays off in the tracks and can be switched on later by new track files alone. A later fix inside the kernel costs a second reset, and that is the user's decision. The tyre bench, the generator and the client need no reset.

**Budget.** Measured in Node on rotation circuit 916939 (§13): today 6.90 µs per step, allowed 7.94 (+15 %), this plan as tried 4.37 (−37 %). The reviewer re-timed the trial on a busy PC and found the same direction and size (−48 % dry, −37 % wet). The trial drove the centre line at 79 km/h and never touched a kerb, so the cost on kerbs, features and water is not measured yet. Package 0 measured today's kernel on a wet lap and on a lap over the kerbs (§13): 7.3 to 7.5 µs per step on all three, so the kerbs cost about 2 % more than the plain road and the budget of +15 % is about 8.4 µs on that day's PC. The plan's own saving is still measured only on the centre line.

**What a ranked lap shows.** A ranked run is at most 180 s from reset (72,000 ticks), on medium tyres, without wear, on a dry road, and the referee replays it from the lap log (CONTRACTS §2 and §3). That stays. So:

| Package | In a ranked lap | Only in practice and local races |
|---|---|---|
| 1 Surfaces | all of it | |
| 2 Car | all of it, from a full store | the sustained level of the battery after several laps |
| 3 Tyre A | pressures, patch, zones, warm-up from 70 °C over the first three minutes | steady temperatures after many laps, soft and hard compound |
| 3b Data, part one | the beds and the paint, the minimum pressure and the steps above it, the circuit's medium compound (one of C2 to C4), the stronger brakes | the circuit's soft and hard compound, a puncture (a session event like the wetness: not in a lap log) |
| 4 Kerbs and relief | all of it | |
| 6 Road state | the session level of rubber and dust, marbles off line, dirt and stones you bring back yourself | rubber laid by a field of cars, debris after contact |
| 7 Tyre B | nothing | wear, graining, blistering, flat spots |
| 8 Water | nothing | all of it |
| 9 Weather | fixed air and road temperature from the track file, no wind | the timeline, rain, wind, changeovers |

**One rule for combining grip losses.** Each cause is counted once. The grip of a contact is

```
grip = material x state x load law x camber term x tread-left factor x (1 - water loss)
material      = dry grip x (1 + wetness x (wet factor - 1))
state = rubber term x (1 - contamination) x pressure term x (1 - thermal loss)     at least 0.64
wetness       = the share of the contact that is wet, 0 (dry) to 1 (a closed damp film or more)
rubber term   = dry:  0.955 (green) to 1.045 (fully rubbered), 1 at the session's reference level
                wet:  1 - 0.36 (dry term - 1): 1.016 (green) down to 0.984 (fully rubbered)
                between: the two blended by wetness
contamination = the largest of: loose in the road cell, fine in the road cell,
                loose on the tyre, fine on the tyre              at most 0.10, times (1 - wetness)
thermal loss  = the larger of: the temperature curve's loss now,
                the damage held from graining or blistering      at most 0.28
```

Built in package 0 as `physics/src/grip_combine.c` (`grip_combine`, `grip_state`), tested in `tests/test_gen3_gate.c` and as bench row B17. The kernel does not drive with it yet: it takes over the tyre's friction multiplier when the first of packages 1, 3 and 6 fills its terms.

- Driving over marbles with a dirty tyre costs the larger of the two, not their product.
- A cold tyre that slides is cut by the temperature curve. Its graining shows only once it is warm again and the curve no longer hides it. A hot tyre is treated the same way with blistering.
- On a wet cell the contamination term is gone and the material's wet factor carries the dirt (dust becomes mud there).
- **Wetness is a share, not a switch** (repair of package 0 after review). The first build had a yes/no flag: the moment a cell counted as wet, the contamination dropped out, the rubber term changed sign and the wet factor applied, all in one tick: on a fully rubbered cell 8.6 % of grip in a step, before the material's factor. That breaks the brief's rule that loss of grip builds up and can be caught. Now every term that differs between dry and wet is blended by the wetness of the contact. Test: on the materials with the largest wet loss (metal 0.45, paint 0.72), with dust and full rubber in the cell, a hundredth more wetness never moves the grip by more than a hundredth (largest step 0.0052), and the two ends are exactly the dry and the wet cell. Package 8 fills the wetness from the water depth of the cell; how many tenths of a millimetre make a closed film is its number to set.
- **Rubber on a wet road** (repair of package 0 after review) **[lab]**. The first build mirrored only gains above 1, so a green wet cell lost as much as a fully rubbered one and the best wet grip was at the middle level. The lab's row B13 at water 0.2 falls steadily with the rubber level at every angle: 0.940 to 0.902 at 2° (−4.0 %), 0.868 to 0.841 at 5° (−3.1 %), 0.918 to 0.886 at 8° (−3.5 %). The wet term is now a straight line from 1.016 on a green road to 0.984 on a fully rubbered one (−3.2 %), 1 at the session's level as in the dry. So the greener side of the road is the grippier one in the rain, which is what makes drivers leave the rubbered line (§10). Test: five rubber levels, dry rising and wet falling at every step, full rubber costing 1 to 4.5 % against green (the B13 limit of §3) and inside the lab's 3.1 to 4.0 %.
- Stated floor, dry asphalt, tyre with tread left: 0.90 × 0.72 = 0.648. Test: the worst case as one number, at least 0.64. Today's floor is 0.965 × 0.72 = 0.69.
- **Corrected in package 0.** The 0.648 left out the green track and the pressure term. With the rubber range the tyre lab gives (§20) the plain product of every state term at its worst is 0.955 × 0.90 × 0.974 × 0.72 = 0.603, below the limit (0.974 is the pressure term at the highest pressure a tyre can reach, 1.8 bar set and the gas at 110 °C, 2.13 bar; the first count used 0.99 and gave 0.613). The rule therefore holds the state part at 0.64 or more [C]: a dusty, green, overheated tyre at the highest pressure loses 36 %, not 39 %. Material, tread and water stand outside this floor, because they are losses of another size (grass 0.55, a worn-out tyre, a flooded road).

## 3. Tyre coverage

One row per effect. "Bench" names the row of the matrix in §4. "State" is what the kernel stores per wheel (w) or per road cell (c). The table was written before the tyre lab of 30 December (`RF2-BENCH.md`, 450 tests on a GT slick and 166 on its rain tyre). Where a cell says "waits" and the lab could test it, §20 has the answer, and the numbers that the lab contradicted are corrected here in place and marked **[lab]**. Not possible in the lab and still waiting: response to a step (B9), standing still (B10), long heating (B11), wear, graining, blistering, flat spots.

| Effect | Apex now | Target and model | Evidence | Test and pass limit | State | Pkg |
|---|---|---|---|---|---|---|
| Vertical stiffness | 200 kN/m, fixed | `k = k0 (0.78 + 0.22 p/p0)`, gauge pressure **[lab]**: +12 % from 145 to 230 kPa, so pressure carries 20 to 25 % of the stiffness, not 75 % | tTool B1 (GT slick) | B1: k within 3 % of 200 kN/m at nominal, +2.3 to +3.5 % per 0.2 bar, monotone | none | 3 |
| Growth with speed | none | radius +1.3 mm at 300 km/h, with speed squared **[lab]** (was +3 mm); the stiffer tyre lifts the wheel 4 to 5 mm there; stiffness +8 % at 340 km/h [E] | tTool B1 (GT slick) | B1: ride height at 300 km/h changes by under 5 mm against today, and the aero tests still pass | none | 3 |
| Loaded and rolling radius | one fixed radius | loaded radius from deflection; rolling radius = free radius minus a third of the deflection [S: standard radial tyre relation, Pacejka] | tTool B1 waits | B1: free-rolling wheel speed within 0.5 % of speed over rolling radius | none | 3 |
| Patch length, width, pressure | half length 0.077 m at 3,500 N, grows with root of load | `a = a0 sqrt(Fz/Fz0) sqrt(k0/k)`; width fixed; contact pressure from load over area | tTool B1, B8 | B8: 0.2 bar down lengthens the patch by 1.5 % within 0.5 point **[lab]** (follows from the stiffness row; was 5 %) | none | 3 |
| Rolling loss | 0.0135 of load | times `sqrt(p0/p)` and +10 % per 100 km/h [E]; **[built]** as `0.0135 (0.9 + 0.1 v/100 km/h)`, so that the figure holds at 100 km/h as the test asks; version 2 rises with the square of speed and is 27 % higher at 300 km/h | rFactor 2 coasting (usable), tTool B2 waits | B2: 0.0135 within 5 % at nominal and 100 km/h | none | 3 |
| Side force | brush, peak 4,703 N at 7.9° and 3,500 N | **[built, package 3, corrects this row]** 1.33 times as high on a version 3 tyre on dry, firm ground (not on grass, gravel, sand or dirt, and fading to 1 on a soaked road: §8 item 14), at the same angle and with the same shape: 1.67 of the load at 3,500 N and 150 km/h (§8). The first plan said: unchanged at nominal. **[lab]** the GT slick peaks at 4° with the same grip (1.32 against 1.26) and answers 40 % firmer below the peak; the Formula ISI on the road still rose at 7.8°. The angle is a matter of feel and of F1 literature: not moved without a check on keyboard and pad (open question 13) | tTool B3; rFactor 2 ramp at 80 km/h had no peak; recording 8 of §16 | B3: peak within 1 %, angle within 0.3° | none | B |
| Aligning moment | from the brush patch, trail 0.077 m scale | unchanged; peak at about half the slip angle of the force peak, near zero past it [S: brush theory]. **[lab]** the reversal past the peak is normal for this kind of model (tTool turns at 3.5°, Apex at 6°) | tTool B3 | B3: trail within 1 mm at nominal; moment peak between 35 and 60 % of the force peak angle | none | B |
| Camber | thrust 0.12, best lean 0.022 rad | unchanged; also shifts zone loads. **[lab]** thrust alone agrees (0.20 against 0.26 at 4°), but at 5° of slip 4° of camber gains on one side in Apex and loses on both in tTool: package 3 looks at camber at the limit | tTool B4 | B4: force at 0 slip and peak change, sign and size frozen as regression | none | B, 3 |
| Braking and drive | brush, peak near 12.7 % slip | unchanged. **[lab]** the GT slick is best at 4 to 6 % slip: same question as the slip angle of the peak | real laps and rFactor 2 stops (§11); tTool B5 | B5: peak slip and force frozen; envelope tests of today pass | none | B |
| Locked wheel | 0.656 of peak in the dry | keep [E] | TRL PPR496 read (§18): per tyre 0.51 to 0.82, falling with speed. **[lab]** tTool slick 0.78, 0.61, 0.64 at 60, 150, 250 km/h against Apex 0.68, 0.73, 0.73: the right range, and the flat curve seen on the road in rFactor 2 was not a rule | B5: ratio 0.60 to 0.72 at 60, 150, 250 km/h | none | B |
| Combined slip | brush, one friction ellipse | unchanged | tTool B6 waits | B6: resultant never above the pure peak by more than 2 % | none | B |
| Load sensitivity | 13.8 % per doubling, clamp 0.70 to 1.15 | **[built, package 3, corrects this row]** on a version 3 tyre the slope is 0.183 per reference load and the clamp reaches down to 0.60: 1.81, 1.67, 1.46 and 1.19 of the load at 2,000, 3,500, 6,000 and 9,000 N (§8). The first plan kept the law as it is | existing balance tests; **[lab]** confirmed: peak falls 24 % from 2,000 to 9,000 N in tTool, 26 % in Apex | B3 at six loads frozen | none | B |
| Pressure and grip | none | **[built; corrected in package 3b]** grip times `(k/k0)^-0.30`: 0.9 % for 0.2 bar [E], more grip the lower the pressure, down to a quarter below the reference. The rule of package 3 that turned the gain into a loss below 97 % of nominal pressure **is gone: it was against the evidence** (`TYRE-DATA.md` §3: the teams run the lowest pressure they are allowed, because a larger patch grips more [S]). The limit is a rule, as in the sport: a minimum starting pressure per circuit, which is the lowest step of the setup (§8). Far below it (a puncture) the tyre loses grip fast [E]. **Corrected after review:** the exponent −0.086 belonged to the old stiffness law, where 0.2 bar moved `k` by 10 %; with `k = k0 (0.78 + 0.22 p/p0)` it moves `k` by 2.9 % and −0.086 would give 0.26 %, below this row's own limit | Mark Hughes, The Race 2021 and 2023 [S]; Singh and Sivaramakrishnan, arXiv 2305.18422 [S]: small and without a common direction; **[lab]** peak −0 to −4 % from 145 to 230 kPa. The formula gives −3.3 % over that range, so 0.9 % per 0.2 bar is the upper end of what the lab shows (0 to 0.94 %) | B8: 0.5 to 1.2 % per 0.2 bar, monotone from 2.3 bar down to a quarter below the reference (`test_tyre2.c`) | none | 3, 3b |
| Response length | 0.26 m, grows with load | **[lab]** the first plan had it backwards: in tTool cornering stiffness *falls* 6 to 12 % from 145 to 230 kPa, so a softer tyre answers firmer, through its longer patch. Cornering stiffness times `(k/k0)^-0.8` (about −9 % over that range) [E]; the response length stays as it is until a step test exists | tTool B3 at three pressures; B9 was not possible | B9: distance to 63 % within 10 % of today at nominal. B8: cornering stiffness falls 1.5 to 3 % per 0.2 bar | as today | 3 |
| Standing still | slip regularised below 0.8 m/s | unchanged; test added | tTool B10 waits | B10: holds a 5 % slope with the brake on, no creep over 10 s; force at rest builds with deflection | none | B |
| Tread temperature by zone | one surface value | inner, middle, outer (§8) | West and Limebeer; TRT (4 across) [S] | B11: zone time constant 1.5 to 4 s; outer hotter in a long corner | 3 w | 3 |
| Layers | surface and core | surface, tread bulk, carcass, gas and rim (§8) | West and Limebeer; Naples 2021 node list [S] | B11: bulk tens of seconds, carcass minutes | 3 w | 3 |
| Heating and cooling | 58 % of sliding power to the tyre | keep 58 % [S: 0.49 to 0.68 fitted, 0.55 calculated] | same | B11: 30 s at fixed slip then 60 s free, curve frozen | | 3 |
| Inflation pressure | none | gas law on absolute pressure (§8); since package 3b the share of the air that is left in the tyre is part of it (a puncture) | gas law; level: minimum starting pressures of 2026 [S] | B8 and a unit test: 1.72 bar gauge from 70 to 100 °C gives +0.24 bar within 0.01; a tenth of the air gone is a tenth of the absolute pressure | 2 w | 3, 3b |
| Compounds | grip and life only | **[built, package 3b corrects this row]** five dry compounds C1 to C5, a row of numbers each, and three of them named per circuit (§8) | `TYRE-DATA.md` §5: grip steps of C3 to C5 [S, second hand], life per step [M]; windows, graining and blister limits stay estimates | `test_tyre2.c`: grip steps, windows in order; stint tool, §14 | none | 3, 3b, 7 |
| Wear | one number, cliff at 75 % | per zone from sliding power, exponent 1.6 [S] | West and Limebeer: under 0.4 mm of 5 mm per lap | B12 and stint tool | 3 w | 7 |
| Graining | none | builds with the square of the temperature deficit while sliding [S form]; rate 0.4e-5 (turning point − tread)² mm/s [S: West 2020]; as grip 1 to 1.5 % in a typical case, cap 6 %, clearing over 6 to 12 laps [M] (`TYRE-DATA.md` §4; the plan had 8 % and three laps) | West 2020; race laps of 2026 [M] | stint tool: 0.3 to 0.5 s a lap in a typical case, gone in 6 to 12 laps | 3 w | 7 |
| Blistering | none | builds with the square of the excess [S form]; rate 0.8e-5 (tread − turning point)² mm/s [S: West 2020]; cap 10 % [C]. It must read the bulk of the tread, where the pressure shows (§8, package 3b) | same | stint tool | 3 w | 7 |
| Flat spots | by sliding distance | by sliding energy at one spot | none | lock-up in the wet flattens less than in the dry | as today | 7 |
| Rubber on the road | fixed groove +1.5 % | field on the grid (§9); **[lab]** dry 0 to 1 gives 0.955 to 1.045 at the peak (a span of 9 %, was 4.5 %); wet it falls steadily, 1.016 at green to 0.984 at full (lab: −3.1 to −4.0 % at water 0.2) | tTool B13 (GT slick); recording 6 | B13: 0 to 1 gives −4.5 % to +4.5 % dry within 1 point; on a wet cell full rubber costs 1 to 4.5 % against a green one, and each of five levels has less grip than the one before. The rule itself is tested for this now (`test_gen3_gate.c`) | 1 c | 6 |
| Marbles | fixed band −3.5 % | field, at most −3.5 % **[lab]** (tTool −1.5 to −3.5 % at full marbles; the −8 % was too strong for marbles alone) | tTool B14 | B14: 0 to 1 gives 0 to −3.5 %, and the paired dirt check | 1 c, 1 w | 6 |
| Dust, dirt, stones, debris | picture only | field and two pickup values | none | paired check: force differs only where the tyre is dirty | 1 c, 2 w | 6 |
| Cleaning | none | by loaded rolling distance, quicker hot and sliding | recording 6 | full grip within 300 to 500 m | | 6 |
| Water depth and floating | wet loss with two speed terms | depth on the grid; one aquaplaning law (§9). **[lab]** today's rain costs too little: tTool slick at 120 km/h and 8° keeps 0.79, 0.70 and 0.52 of its dry grip at water 0.2, 0.4 and 1, Apex keeps 0.78 at its wettest. Package 8 aims the damp film at 0.75 to 0.80 and standing water at about 0.5 of dry for a slick [E] | NASA TN D-2056 read (§18); tTool B15 | B15: slope with pressure, see package 8 | 1 c | 8 |
| Drying, rain tyres | none | §9 and §10; **[lab]** slick and rain tyre cross near water 0.2, and the rain tyre keeps 0.73 of its dry grip in full water | tTool B15 on both tyres; recording 9 | both changeovers, package 9 | | 8, 9 |
| Road roughness | one asphalt | **built in package 1 for grip, drag and heat; relief is package 4.** Each paved material carries a texture number (micro roughness on the lab's scale, 0.25 = bedded-in asphalt) and its dry grip follows it: `1 + 1.25 (texture − 0.25)`. **[lab]** micro roughness 0.05, 0.25, 0.45 gives 0.78, 1.00, 1.26 of the GT slick's grip at 5° (1.01, 1.27, 1.61 in force over load), more than any other surface number. The slope is the lab's; the textures of §6 stay [E] until recording 4 | tTool B16 | **built:** B16, one row per material: grip dry, grip fully wet, peak side force at 3,500 N, texture | none | 1, 4 |
| Road temperature | fixed 30 °C | from the session or the weather | West and Limebeer: 0 to 50 °C road changes wear by 0.06 of 0.67 mm [S]; **[lab]** under 1 % of grip within half a second: it acts over laps | B16: tread settles 1 to 3 °C higher per 10 °C of road | none | 3, 9 |
| Grass, gravel, kerbs | grass only | **built in package 1:** seventeen materials from the file (§6), eighteen since package 3b (plain road paint); kerb kinds are package 4 | **package 3b:** gravel and sand from measurements and design tables (§6) [S]; recording 4; Codex's first grass pass (one observation) | **built:** `test_surface.c`: every material slows a freely rolling car within 10 % of its own figure at 150, 60 and 10 km/h; rolling freely in gravel 0.27 to 0.33 g and in sand 0.16 to 0.20 g from 20 to 60 km/h, sand below gravel at every speed, brakes on in gravel 0.75 to 0.95 g at 60 km/h | none | 1, 3b, 4 |
| Interactions | products | the combination rule of §2 | tTool B17 was not run | **built:** B17, five pairs, none below the floor | | 0 |

**Left out, with the reason.** Belt and ring dynamics above 100 Hz: the step is 400 Hz and the driver's wheel cannot show them. Running the brush once per zone: 10 to 13 % of the step for no change in sensation. Tyre noise as a force. Punctures from kerbs or debris: a lottery in a three-minute lap. Change of tyre width with load: under 2 % of the patch.

## 4. The tyre bench (built first)

`physics/tests/tyre_bench.c`, a native program. It links the kernel sources unchanged and reaches the tyre through a small entry that exists only when `SIM_BENCH` is defined, so the shipped kernel file keeps its hash (d26622ba). It holds one tyre at fixed load, speed, slip angle, slip, camber, temperatures, pressure, wear and road state, and writes `bench.json` in the same layout as Codex's delivery.

| Row | Vary | Runs on today's tyre | Compared with |
|---|---|---|---|
| B1 Vertical | load 0 to 10 kN, 3 pressures, 0 to 300 km/h | yes (pressure and speed rows empty until package 3) | tTool, shapes only |
| B2 Rolling loss | 20 to 320 km/h, 3 loads | yes | rFactor 2 coasting, tTool |
| B3 Cornering | −15 to +15°, six loads | yes | Apex's own reference sweep; tTool shapes |
| B4 Camber | −5 to +5° at 3 loads | yes | tTool |
| B5 Braking and drive | slip −1 to +1, six loads, 60, 150, 250 km/h | yes | PPR496 for locked against peak; real laps for the envelope |
| B6 Combined | five slip angles with slip −1 to +1 | yes | tTool |
| B7 Temperature | tread 0 to 180 °C, then carcass | yes | West and Limebeer window (optimum near 100 °C for their super-soft) |
| B8 Pressure | five pressures, three loads | from package 3 | gas law, tTool |
| B9 Response | steps at 30, 100, 200 km/h | yes | tTool |
| B10 Standing still | side, forward, turning | yes | tTool |
| B11 Heating and cooling | 30 s slip, 60 s free | yes | West and Limebeer time scales |
| B12 Wear | five tread depths, wear rate at 3 slips and 3 temperatures | yes, one number | West and Limebeer wear law |
| B13 Rubber | 0 to 1 in six steps | from package 6 | tTool |
| B14 Marbles | 0 to 1 in six steps | from package 6 | tTool |
| B15 Water | depth in 8 steps, 4 speeds | yes (today's law), then package 8 | NASA TN D-2056, tTool |
| B16 Road | one row per material of §6 (built in package 1); road temperature from package 3 | yes | tTool |
| B17 Pairs | five pairs (built in package 0) | yes, the rule alone | the rule of §2 |

- The first run freezes today's tyre as `tests/bench-golden.json`. From then on the bench is a regression test: any package that moves a row it did not mean to move fails.
- **Built on 30 December** (`tests/tyre_bench.c`, table `tests/tyre-bench.csv`). It includes `vehicle.c` instead of using a `SIM_BENCH` entry, so no kernel source changed. The table is CSV, which a C program can compare without a parser. 901 rows take under 0.1 s.
- **Corrected limit.** A locked wheel keeps 0.680, 0.725 and 0.729 of the peak at 60, 150 and 250 km/h. The 0.656 of §3 divides by the reference peak, which leaves out sliding speed. Both now count at the same road speed, and the limit is 0.60 to 0.75. The tyre itself is unchanged.
- **What today's table shows.** Tread at 0 °C with a warm carcass still gives 91 % of the side force at 5°. Soft and hard differ by 3 % at the peak. The aligning moment changes sign near 6° and reaches 22 Nm the other way at 9°, against 38 Nm at 2°. Tread wear does not depend on temperature below 110 °C. Packages 3 and 7 address the first two and the last; the moment goes to the tTool comparison.
- **Package 0** added B17: marbles with a dusty tyre, cold with grained, hot with blistered, a wet cell with dust and rubber, and everything at its worst. 906 rows; the 901 before them did not move. B17 tests the rule alone: no tyre force is scaled by it until a package lets it drive the tyre. The repair after review moved two B17 rows on purpose (full rubber on a wet cell 0.955 to 0.984; the worst pressure term 0.99 to 0.974).
- **Package 1** added B16: seventeen rows, one per material, through the kernel's own `surface_contact` on a map of that material alone. 923 rows; the 906 before them did not move.
- **Package 3b** moved three rows of B16 on purpose and added one: paint and kerb on a wet road at 150 km/h hold 0.494 where they held 0.526 (wet paint loses a little more with speed, §6), gravel grips 0.48 where it gripped 0.60, and `paint-road` is new. 924 rows; the 906 of the tyre of version 2 did not move.
- `tools/bench-diff.mjs` (not written yet) makes the tables of difference against each reference. tTool tyres are GT and prototype tyres: forces are compared after scaling by load and peak, and only shapes and trends count. rFactor 2 is another model, not the truth. No tyre file or parameter table of it enters the repository.
- Order of trust: measured real tyres, published physics, tTool, driving in rFactor 2, estimates.

## 5. One surface truth per circuit

Today the kernel knows road, kerb and grass. The picture works out gravel, turf, paving and soil by its own rules. From version 3 on, the generator decides and everybody else reads.

**Where.** TRK1 version 3 is version 2 plus a list of chunks after the props: `TRX1` (unchanged) and a new binary chunk `SRF1`. The kernel walks the chunks by magic and length and skips what it does not know. An old kernel refuses version 3.

**What `SRF1` holds** (built in package 1; the bytes are in CONTRACTS §8).

```
u16 format (2), u16 materials table edition (1), u32 feature bits
session: air and road temperature, rubber level, dust level, weather (must be none until package 9)
outer ground: a grid of 2 m cells over the circuit's box, one material each
per centreline sample: up to 16 bands from left to right,
    each { right edge in cm from the centreline, material, parameter },
    crown in 0.1 mm, and the track limit on each side in cm
features: up to 4096 small things, 16 bytes each (none until package 4)
```

- **Bands end at the shoulder, 8 m beyond the edge** (decided by the run the plan asked for, `trackgen/surface_map.py folds` and `tools/surface-agree.mjs`, on the four rotation circuits). A band folds where its ground is nearer to another piece of road, or to the far side of a corner's centre. With bands 8 m deep no station folds on any of the four. At 15 m, 0.5 to 0.7 % of the station sides fold; at 30 m, 3.9 to 9.5 %, the first of them 11.5 to 13 m out. Eight metres is also where the kernel's own road ends and the terrain begins. The generator still shortens a band that would fold (none does today) and never ends one less than half a metre beyond the track limit. Beyond the bands, and wherever the kernel's road query is off the corridor, the kernel reads the outer ground grid by world position, four cells weighted by distance. The generator stamps the bands into the grid as well, the road last, so the cells are right where bands end.
- **Twelve bands were not enough.** A station with a raised kerb on both sides, a gravel bed and three lanes of different asphalt needs 14. The file allows 16.
- **Track limit.** Today a lap is off when all four wheels are more than 1.1 m beyond the road edge, kerb or not (`sim.c`, `vehicle.c`). On a version 3 circuit with the surface bit the limit is the line in the file, per sample and side. The generator writes the outer edge of the kerb where there is one and the outer edge of the white line where there is none [C]: 1.235 m tighter than today on a plain edge. Run-off of any kind lies beyond it. How long an excursion must last is unchanged (CONTRACTS §1.3).
- **Resolution.** 1 cm across, 2.5 m along. The kernel blends over the 23 cm of the tread, by the share of the tread on each band: across the whole map the grip never moves by more than 0.0092 for 5 mm of travel (tested). Along the road a tyre takes the bands of the nearer sample.
- **Features** are single bumps, sunken patches, drain covers, slab joints and seams. They replace today's fixed seam every 42 m. Not in package 1: a file that carries any is refused until the relief of package 4.
- **Road state** (rubber, loose, fine, water) is a grid in kernel memory: 40 columns from 3 m beyond the left edge to 3 m beyond the right, one row per sample, so that exit kerbs and turf have cells too. About 1.1 MB for 4 km. It starts from the session values and then changes only through the laws of §9. Until package 6 builds it, the driven line of today's kernel (groove +1.5 %, marbles −3.5 %) goes through the grip rule as its rubber and contamination terms, on the materials where rubber lies.
- **Size.** The chunk is 130 to 410 kB on the six circuits tried, four fifths of it the outer ground; a track file grows by 21 to 51 %. Compressed the chunk is 8 to 18 kB.

**Who reads it.**

| Reader | How |
|---|---|
| Kernel | **built:** `surface.c`: band or outer cell under each tyre, blended over the tread. Gives grip, rolling and digging drag, softness, the heat of an abrasive strip, the track limit. Height profile and what sticks: packages 4 and 6. |
| Picture | **built:** `surface-map.js` parses the chunk (`parseSurfaceMap`, `surfaceAt`, `groundAt`). Not done: the looks lane switches the ribbons in `track.js` to it. Rubber, dirt and water are drawn from the kernel's grid (`sim_road_state_ptr`, package 6). |
| Sound | **built:** `sim_tire_material` gives the material under each tyre and the kind of a kerb; `materialOf` in `surface-map.js` names its picture and its sound. Nothing in the game calls it yet. |
| Force feedback | Height and grip already reach the rack through the tyre forces. For pads, one output `sim_tire_buzz` (not built; the texture number of the table is what it would read). |
| Dust, stones, spray | From material, slip and the kernel's pickup values (package 6). |
| Generator and scoring | **built:** `trackgen/surface_map.py` writes and reads the chunk (`plan`, `encode`, `decode`). The scoring does not read it yet (package 5). |

**One table of materials** lives in the kernel (`physics/src/materials.inc`). `physics/tests/materials_dump.c` writes it out as `trackgen/materials.json` and `worker/public/js/materials.js`, and the test `materials` fails if a copy differs. A map names the edition of the table it was made for; the kernel refuses another edition, so a material can never change under a stored lap.

**Until the looks lane has switched over**, the generator writes bands that describe what the game draws today, and `tools/surface-agree.mjs` compares material by material. Release needs 99 % agreement by area and none inside the white lines. **As built:** 99.06 to 99.54 % on six circuits (club, gp and the four rotation circuits) with the pit lane counted, see below; 99.86 to 100.00 % without it, which is the figure first published and was too high; inside the white lines no station differs by more than one 5 cm step, which is the rounding of a lane border to whole centimetres. What that figure is and is not: the tool works out "what the game draws" from the game's own functions where a function decides (curvature, turns, painted kerbs, concrete edging, the three lanes of asphalt, the braking zones) and from numbers read by hand out of shaders and mesh builders where none does (white line 13.5 to 34.5 cm inside the edge, soil from 0.30 to 1.30 m, turf 1.0 m behind a raised kerb and 0.92 m behind a painted one, the rounded gravel beds outside the four hardest corners). It compares rules, not pixels. So the circuits of today get, as version 3: three asphalts in lanes as the picture lays them, paint, raised kerbs with turf behind them, flat painted kerbs, bare soil beside the edge, gravel beds, and grass or desert soil beyond.

**The pit lane is not in the map** (found by the review of package 1). The game lays the pit entry, lane and exit as asphalt by the hash of the circuit's file (`pit-route.js`: "only the circuit hash and the measured space on that side choose the shape"). The generator cannot know the hash of the file it is writing, so it cannot lay that asphalt, and the map has grass or soil there: 456 to 656 m² per circuit inside the 8 m bands. `tools/surface-agree.mjs` now counts it as a difference (club 99.06 %, gp 99.38 %, the rotation circuits 99.38 to 99.54 %; club passes the 99 % by a hair). For the tyres: the kernel is told about pit asphalt only when pit service is on (`pit-lane.js`, `sim_set_pit_surface`), which a ranked lap never has, because that call is not in the lap log. So a car on the pit road in a ranked lap on a version 3 twin stands on the map's grass or soil, with all of its drag, where version 2 kept 0.78 of the grip and a third of the grass drag. Not repaired here: the cure is that the generator decides the shape of the pit road and writes it into the map as bands of `concrete` or `asphalt` (package 5), and the game draws from there (open question 19).

**A circuit without a TRX1 chunk** (gp, club) takes its landscape from the hash of its file. Version 3 is another file with another hash: the first twins of gp and club were drawn as desert while their map said grass (50 and 55 % agreement). The generator now writes a TRX1 chunk with the landscape the version 2 bytes had. The scenery beside the road is seeded by the hash as well and is therefore new on every version 3 file; game and referee build the same one.

## 6. Materials

**Built in package 1** as `physics/src/materials.inc`, edition 1 (the repair after the review added the column `drive`, and package 3b changed gravel and sand and added `paint-road` at the end; the edition keeps its number because nothing of it was ever live). Grip is relative to clean, bedded-in asphalt in the dry. Rolling drag is a share of the wheel load. **Digging drag is a share of a quarter of the car's weight**, not of the wheel load: at 150 km/h the coasting wheel load is 2.29 times the weight because of the downforce (measured in `test_surface.c`; the first plan measured 2.36), and a load-based figure would stop the car twice as hard as intended. Since package 3b it is the figure at walking speed: from 20 km/h the wheel begins to skim and the furrow falls to 0.6 of itself at 130 km/h (below).

**Road texture** is a number per material: micro roughness on the scale of the tyre lab, 0.25 for bedded-in asphalt. For the paved materials dry grip is not a free number but follows the texture, `grip = 1 + 1.25 (texture − 0.25)` **[lab slope; the textures are E]**, and a test holds the table to that line. Loose ground has no texture number: its grip is the shear of the soil. For that reason the friction level of the version 3 tyre (§8) counts on every material but the four loose ones (grass, gravel, sand, dirt: the flag `MAT_LOOSE`), by the share of the tread that stands on firm ground; the loose ones keep the absolute grip this table gave them in package 1. **Drive** is the share of a tyre's driving force that moves the car above crawling speed; in gravel and sand the rest throws the ground backwards. Names are the binding ones (SYSTEMS §3).

| Material | Texture | Grip dry | Wet factor | Rolling | Digging | Drive | Soft | Picture, sound (stand-in in italics) |
|---|---|---|---|---|---|---|---|---|
| `asphalt`, bedded in (reference) | 0.250 | 1.00 | 1.00 | 0.0135 [existing] | 0 | 1 | 1 | asphalt-old, oldAsphalt |
| `asphalt-new` (age 0 to 1) | 0.226 [E] | 0.97 | 0.85 [E] | same | 0 | 1 | 1 | asphalt-new, freshAsphalt |
| `asphalt-coarse` (old and open, age 10+) | 0.270 [E] | 1.025 **[lab]** | 1.08 [E] | same | 0 | 1 | 1 | asphalt-coarse, coarseAsphalt |
| `asphalt-polished` (streets) | 0.202 [E] | 0.94 | 0.80 [E] | same | 0 | 1 | 1 | *asphalt-new*, *freshAsphalt* |
| `concrete`, brushed | 0.194 [E] | 0.93 | 0.92 [E] | same (was 0.012) | 0 | 1 | 1 | concrete, concrete |
| `paint` (circuit paint with grit) | 0.198 | 0.935 [E: no measurement with a slick was found] | 0.72 [C: 0.67 of wet asphalt, between the measured epoxy with crushed glass (0.71 to 0.80) and epoxy with beads (0.56 to 0.65), MnDOT 2025-30 [S]]; wet, 10 % less at 200 km/h [E] | same | 0 | 1 | 1 | drawn as marking, paint |
| `kerb` (kind in the band: flat, ramped, rumble, sausage) | 0.198 | 0.935 [E] | 0.72, and the same loss with speed | same | 0 | 1 | 1 | kerb model; flatKerb, rampedKerb, rumbleKerb, sausageKerb |
| `turf` (artificial) | none | 0.80 [E] | 0.45 [E] | 0.03 | 0 | 1 | 1 | artificial-turf, artificialTurf |
| `run-off` (paved) | 0.202 [E] | 0.94 | 0.95 | same | 0 | 1 | 1 | run-off, pavedRunoff |
| `run-off-abrasive` | 0.400 [C] | 0.95 [C] (was 0.98) | 1.00 | 0.03 | 0 | 1 | 1 | *run-off*, abrasiveRunoff |
| `grass` | none | 0.55 [existing] | 0.62 [existing] | 0.095 plus 12 N per m/s [existing] | 0 | 1 | 0.82 [existing] | grass, grass |
| `gravel` | none | 0.48 [S: set by the braked figure of Ambrož and others; was 0.60 E] | 0.90 | same as the tyre (was 0.05) | 0.25 [S: Caltrans, pea gravel; was 0.30 plus 0.001 per m/s E]; skims from 20 km/h [E] | 0.30 [E, no source; was 0.40] | 0.80 [E] | gravel, gravel |
| `sand` | none | 0.50 [E] | 1.05 | same as the tyre (was 0.06) | 0.145 [S: Caltrans, sand 0.15; was 0.38 E, which had sand slow a car more than gravel] | 0.20 [E, no source; was 0.40] | 0.75 [E] | sand, sand |
| `dirt` (soil) | none | 0.65 [E] | 0.55 (mud) [E] | 0.04 | 0.08 | 1 | 0.90 [E] | dirt, dirt |
| `grass-grid` (concrete grid) | none | 0.70 [E] | 0.80 | 0.03 | 0 | 1 | 1 | *grass*, *concrete* |
| `cobbles` | none | 0.80 [E] | 0.70 [E] | 0.02 | 0 | 1 | 1 | *concrete*, *coarseAsphalt* |
| `metal` (drain cover) | none | 0.75 [E] | 0.45 [E] | same | 0 | 1 | 1 | *concrete*, *paint* |
| `paint-road` (plain road paint with beads: streets, crossings, old lines; package 3b) | 0.198 | 0.935 [E] | 0.567 [S: 0.53 of wet asphalt, MnDOT 2025-30], and the same loss with speed | same | 0 | 1 | 1 | *marking*, *paint* |

Relief per material, what sticks to the tyre, and wear are not in the table yet: packages 4, 6 and 7 add their columns as a new edition. Eleven stand-ins wait for a picture or a sound of their own (two of them `paint-road`'s, which is drawn and heard as circuit paint and is not yet a name of `SYSTEMS.md` §3); the tests list them, and a material with neither fails.

**Package 3b: the beds and the paint against the data (30 December).** `TYRE-DATA.md` §1 and §2 hold the sources; where they contradict what stood here, the table above and the numbers below are corrected, and the paragraphs of package 1 further down keep their date.

- **What the plan had wrong.** Sand slowed a rolling car more than gravel (digging 0.38 against 0.30); the design tables say the opposite: pea gravel 0.25 of the weight, sand 0.15 [S: Caltrans Traffic Safety Bulletin 24, table 1, after AASHTO]. A car coasting in gravel lost 0.36 g at 10 km/h and 0.46 g at 60 km/h; two road cars rolling into a circuit's bed of round gravel lost 0.24 g (0.205 to 0.294) at 40 to 52 km/h [S: Ambrož, Trajkovski and Kunc, Sustainability 12 (2020) 1761]. And the bed bit harder with speed (0.001 per m/s); racing traps slow a car at no more than 0.6 g and only once it is below about 80 km/h [S, one news report: John Fitch's tests, grandprix.com, 21 August 2000].
- **The furrow.** Digging is the design tables' figure, by the car's weight and not by the wheel load; nothing of it stands in the rolling column any more, because that column grows with the downforce. The furrow of a rolling wheel is full up to 20 km/h and falls in a straight line to 0.6 of itself at 130 km/h, and stays there **[E in shape and size]**. The sources say only that speed "hardly matters" between 40 and 52 km/h and that a fast car skims; the line is set so that the limits below are met with the air and the tyres counted.
- **The floor** [E]. Road cars left ruts of 35 to 42 mm rolling [S]; the floor of this car stands about as high (0.055 m [C], the middle of what it is drawn at). The rut is taken in proportion to the furrow (40 mm in gravel at walking speed). A bed is not level, so the floor begins to plough 15 mm before the body is down to the mean depth of the rut, and ploughs in full 15 mm below it, with up to a tenth of a quarter of the weight per wheel. At standing height that is nothing; soft ground (4 mm), braking and downforce bring the body down. `surface_drag` takes how far the body stands below its standing height at each wheel.
- **Measured** (`test_surface.c`; rolling freely means top gear on the test ground, where the engine is at its idle speed and the clutch lets go, as the road cars rolled; in a low gear the engine adds 0.08 to 0.12 g on asphalt and less on loose ground, where the rear tyres slip):

  | km/h | asphalt | gravel | sand | gravel's own part |
  |---|---|---|---|---|
  | 10 | 0.013 | 0.273 | 0.160 | 0.260 |
  | 20 | 0.016 | **0.284** | **0.168** | 0.268 |
  | 40 | 0.026 | **0.275** | **0.168** | 0.249 |
  | 60 | 0.066 | **0.289** | **0.194** | 0.222 |
  | 100 | 0.125 | 0.313 | 0.230 | 0.189 |
  | 150 | 0.232 | 0.420 | 0.335 | 0.188 |
  | 200 | 0.451 | 0.673 | 0.585 | 0.222 |

  In g, with the car and the tyre of version 3 (bits 0, 2 and 3); on the car of version 2 gravel gives 0.294, 0.288 and 0.314 and sand 0.169, 0.169 and 0.196 at 20, 40 and 60 km/h. Limits [S for the level, E for the floor's share]: gravel 0.27 to 0.33 g and sand 0.16 to 0.20 g from 20 to 60 km/h; sand below gravel at every speed from 10 to 200 km/h; the bed's own part at 100, 150 and 200 km/h no more than at 60. All met. The asphalt figure at 60 km/h still holds about 0.02 g of engine, because the clutch is not quite open there; the sand's 0.194 at 60 km/h has that in it and is 0.006 inside its limit.
- **Brakes on** [S]. The road cars braked in the bed at 0.80 g (0.77 to 0.81) from 50 to 74 km/h. The grip of gravel is set by that: 0.48 (it was 0.60 [E]). Best braking of a foot at the limit or of locked wheels, at 60 km/h: **0.81 g** with the tyre of version 3, 0.85 g on the tyre of version 2 (limit 0.75 to 0.95); 0.73 and 0.75 g at 20 and 40 km/h. At speed it grows with the downforce: 1.00 g at 100 km/h, 1.88 g at 200 km/h. That is 35 to 46 % of what asphalt gives the tyre of version 3 (56 to 70 % on version 2; the limit of package 1 was 80 %). Sand brakes at 0.78 g at 60 km/h; its grip of 0.50 has no source.
- **Under power a bed still slows the car.** With less drag in the bed the thrust had to fall too, or the car would have driven through: gravel passes three tenths of a driving force and sand a fifth above crawling speed **[E, no source: the numbers are set by the limit below]**. Loss of speed over 2 s, in g, + = slower (`test_power`, the car and the tyre of version 3; the car changes up):

  | Into the bed at | asphalt | grass | soil | gravel | sand |
  |---|---|---|---|---|---|
  | 80 km/h, full throttle | −1.31 | −0.29 | −0.68 | **+0.24** | **+0.14** |
  | 120 km/h, full | −1.22 | −0.27 | −0.86 | **+0.19** | **+0.13** |
  | 150 km/h, full | −1.00 | −0.25 | −0.84 | **+0.19** | **+0.15** |
  | 200 km/h, full | −0.64 | −0.22 | −0.53 | **+0.27** | **+0.24** |
  | 80 km/h, half throttle | −0.42 | −0.19 | −0.32 | **+0.22** | **+0.13** |
  | 120 km/h, half | −0.38 | −0.07 | −0.30 | **+0.16** | **+0.12** |
  | 150 km/h, half | −0.26 | +0.09 | −0.16 | **+0.14** | **+0.13** |
  | 200 km/h, half | −0.08 | +0.39 | +0.05 | **+0.21** | **+0.21** |

  Limits [C, package 1's]: gravel and sand lose at least 0.10 g at full and at half throttle at all four speeds (met: 0.12 at least); they lose at least 0.05 g more than grass at full throttle at all four speeds and at half throttle **up to 120 km/h** (package 1: up to 150). **Not met as package 1 had it:** at 150 km/h with half the throttle a bed slows the car only 0.04 to 0.05 g more than grass, and at 200 km/h less than grass, because version 2's grass drags with 12 N per m/s and wheel, a figure without a source, while the beds now have theirs. Open question 20 is the sharper for it.
- **Out of the gravel** from rest with 5 m of bed ahead: 3.3 s at a third of the throttle, 3.9 s at half, 4.1 s with the throttle flat (limit 6 s).
- **Two wheels in a bed, no sudden spin.** Coasting from 50, 100 and 150 km/h with the right wheels in gravel: held within 0.2° and 0.06 m of the line with 1 % of the lock; hands off at 150 km/h the car turns 1.3° toward the bed in 2 s at no more than 0.02 rad/s. With the foot down from 80 km/h: 18 % of the lock and 3.8° (the car of version 2: 34 % and 8.6°), from 160 km/h 6 % and 1.2°. In sand: 18 % of the lock and 3.8° under power from 80 km/h, 0.2° with the hands off at 150 km/h. Nobody has caught any of it by hand.
- **Paint** [S]. Wet, a rubber slider on asphalt of 0.54 to 0.59 found latex line paint with beads at 0.28 to 0.34, 43 to 49 % less; epoxy with beads 35 to 44 % less, epoxy with crushed glass 20 to 29 % less, resin with corundum as the asphalt [S: University of Minnesota for MnDOT, report 2025-30, tables 6.2 and 6.3]; a review puts markings 15 to 20 % below the road on average [S: Bao and others, Lubricants 13 (2025) 29]. So: the paint and the kerbs of a circuit keep their 0.67 of wet asphalt, as paint with grit [C]; **plain road paint is a material of its own, `paint-road`, at 0.53 of wet asphalt [S]**, for street circuits, crossings and old lines, which the generator of package 5 has to lay (nothing lays it yet). Above 70 km/h the grip of wet markings drops further [S, without a size]: every painted material loses nothing up to 70 km/h and a tenth at 200 km/h, by the painted share of the tread, on a wet road only **[E in size]**. Dry, no measurement with a slick was found; 0.935 stays [E].
- **Still without a source:** the driving force in a bed, the grip and the braked figure of sand, the floor's share, the shape of the skim, dry paint under a slick.

**Where the tyre lab changed the table** (corrected in package 1):

- **Old, open asphalt has more grip, not less.** The first plan gave it 0.99 and 1.35 times the tyre wear. In the lab wear and grip rise together with the texture (wear 0.35, 1.0, 1.8 for texture 0.05, 0.25, 0.45 at 8°), so a surface cannot wear a tyre a third faster and grip less. It is now texture 0.27, grip 1.025; by the lab's slope that is 7 % more wear, for package 7 to decide. A 1.35 would need a number of its own and a reason.
- **The abrasive strip.** By the lab's slope a strip of texture 0.40 would grip 19 % better than the road. Its grip stays a choice, because run-off must never pay, and it is lowered from 0.98 to 0.95 [C]: the strip heats the tread twice as fast [C], the tyres of a ranked run start below their window, and at 0.98 the car cornered 1 % harder on the strip than on the road at 60 km/h (measured). At 0.95 it corners at 93 and 98 % of the road at 120 and 60 km/h.
- **Concrete** keeps the tyre's own rolling loss: the 0.0015 of the load between 0.012 and 0.0135 is 5 N a wheel and not worth a code path.

- **Gravel, as measured in package 1** (superseded by package 3b above, which has sources) (`test_surface.c`, four wheels in the bed, no brakes): **0.726 g at 150 km/h and 0.357 g at 10 km/h** against the targets 0.70 within 0.07 and 0.38 within 0.05 [E, no source]. The asphalt coast-down under it is 0.295 g at 150 km/h (air, engine, the tyre's rolling) and 0.015 g at 10.
- **Braking: digging and the tyre's own force are one furrow** [C, new in package 1; the rule stands, the figures are package 3b's above]. The plan added the digging drag to whatever the tyre did. That stopped a car in gravel at 88 to 110 % of what asphalt manages, against the plan's own limit of 80 %. Now a wheel that rolls freely ploughs in full; from 4 % of braking slip the tyre's force is the furrow's and the digging drag is gone; a locked wheel ploughs at half, the other half being the friction of the sliding tyre. Measured: **best braking in gravel is 64 to 80 % of asphalt** at every 20 km/h from 20 to 200 (79.8 % at 160 km/h: the limit is held by a hair, and asphalt's own figure there is held down by the car's brake torque, which package 2 changes). In a bed the best way to stop is to lock the wheels, as in a real one.
- **Under power a bed still slows the car** [C and E, repaired after the review of package 1; the rules stand, the shares and the table are package 3b's above]. As first built, the furrow rule also freed a *driven* wheel of its digging drag from 4 % of slip, at any speed, and the tyre returned the full shear of the ground (0.6 times a wheel load that the downforce more than doubles) at 2 to 3 % of slip. The reviewer drove through a bed with the foot down and gained speed: 120 to 148 km/h across 40 m, 200 to 210 km/h in a long bed, quicker than on grass. My own run before the repair: full throttle for 2 s gained 0.16 to 0.57 g in gravel and 0.05 to 0.40 g in sand from 80 to 200 km/h. The plan's plain sum gained speed as well, so its numbers lacked this too. Two changes, both only on ground that digs:
  - **A driven wheel ploughs like any other at speed.** The slip rule that frees it is kept only at crawling speed (in full below 3 m/s of patch speed, gone from 9 m/s [C]), where it is what lets a stuck car out. A wheel spinning beyond 50 % of slip digs a quarter deeper at any speed, as before.
  - **Loose ground returns only a share of the driving shear** (the column `drive`: gravel 0.40, sand 0.40 [E, no source]; 1 everywhere else, and the code is not entered on ground that does not dig, so hard ground is untouched to the last bit). Net thrust in soil is shear minus what the tyre throws backwards. The tyre's force is cut before it reaches both the car and the wheel, so the wheel feels less resistance and spins up: the driver sees and hears wheelspin, the spinning wheel digs deeper, and a gentle foot loses least. At crawling speed the share is 1, by the same blend.
  - **Measured** (`test_surface.c`, `test_power`; loss of speed in g over 2 s, + = slower; the car changes up):

    | Into the bed at | asphalt | grass | soil | gravel | sand |
    |---|---|---|---|---|---|
    | 80 km/h, full throttle | −1.06 | −0.31 | −0.68 | **+0.41** | **+0.58** |
    | 120 km/h, full | −0.85 | −0.29 | −0.71 | **+0.39** | **+0.55** |
    | 150 km/h, full | −0.67 | −0.32 | −0.55 | **+0.36** | **+0.54** |
    | 200 km/h, full | −0.45 | −0.00 | −0.30 | **+0.31** | **+0.53** |
    | 80 km/h, half throttle | −0.46 | −0.21 | −0.34 | **+0.37** | **+0.55** |
    | 120 km/h, half | −0.38 | −0.07 | −0.26 | **+0.28** | **+0.48** |
    | 150 km/h, half | −0.25 | +0.09 | −0.12 | **+0.19** | **+0.37** |
    | 200 km/h, half | −0.08 | +0.39 | +0.06 | **+0.33** | **+0.38** |

    Pass limits [C]: gravel and sand lose at least 0.10 g at full and at half throttle at all four speeds; they lose at least 0.05 g more than grass at full throttle at all four speeds and at half throttle up to 150 km/h; grass and soil never drive better than the road. Coasting in gravel is 0.73 g at 150 km/h, so the foot is still worth 0.4 g: a driver keeps momentum, and does not accelerate.
  - **Not met, and why:** at 200 km/h with half the throttle the car is all but coasting, and grass slows it more (0.39 g) than gravel (0.33 g). That is version 2's grass, which drags with 12 N per m/s and wheel on top of 9.5 % of the load [existing]; a bed does not grow with speed like that. Grass and soil still accelerate a car under power (soil up to 0.71 g), which is their grip and nothing new. Whether version 3 grass should lose its speed drag is open question 20.
- **Out of the gravel.** From rest with 5 m of bed ahead of the front axle: 4.2 s at a third of the throttle, 2.6 s at half, 4.1 s with the throttle flat and the wheels spinning (limit 6 s). No sudden stop, no flip. In a long bed a car under power settles between 3 and 9 m/s, where the two rules meet.
- **Two wheels in the gravel**, from 50, 100 and 150 km/h, coasting: a driver who steers holds the car within 0.3° and 0.11 m of its line with 2 % of the lock; hands off at 150 km/h the car turns 3.5° toward the bed in 2 s. **With the foot down** the wheel in the bed spins and digs while the other drives: from 80 km/h the test driver needs 36 % of the lock and the nose swings 8.9° before it is caught (the car still gains speed, 80 to 109 km/h in 2 s); from 160 km/h 4 % of the lock and 0.8°. That is a moment to catch, not a spin; nobody has caught it by hand yet.
- **The same ground everywhere** (`test_surface.c`, `test_lane`, added after the review: the first tests drove a pad 240 m wide and never reached the shoulder or the outer ground). On a road 12 m wide, run-off, turf, grass and gravel coast within 10 % of their own figure as road, on the shoulder 10 m out and off the corridor 25 m out; paved run-off drags there like the road within 4 % (0.167 against 0.163 g), so nothing of version 2's verge is counted beside the map; locked wheels stop within 10 % of the same ground laid as road (92 to 103 %). The shoulder and the plain are rough and the shoulder slopes at 15 %: their height is still version 2's, whatever the material, so paved run-off there brakes 6 to 8 % worse than as road until package 4.
- **Run-off must never be the quick way.** Ranked laps have no wear, so no cost may rest on wear alone. Both run-offs lie beyond the track limit of §5. Kernel test: every material beside the road corners below the road (run-off 97 %, abrasive 93 %, turf 84 %, concrete 93 %, cobbles 85 %, grid 78 %, metal 81 % at 120 km/h), drives no better and drags no less. **The guide-lap check of the plan does not hold as worded** (§14): a lap that runs wide is quicker because the line is wider, whatever lies there, and it is the track limit that voids it.
- **Soft ground** also softens the tyre spring, as grass does today (0.82).
- **Pickup** is two values per tyre: loose (marbles, stones, cuttings) and fine (dust, sand, mud). They enter grip only through the contamination term of §2. Loose rubs off over about 400 m of loaded rolling, faster when the tyre is hot and sliding. Fine goes in about 150 m, mud in 800 m [C]. What comes off lands on the road. (Package 6.)
- **Telling them apart.** Each material has its own relief pitch, sound loop and dust or stones. The generator must put a warning strip (kerb, turf or rumble strip, at least 0.8 m) wherever the racing line comes within a metre of anything worse than paved run-off. (Package 5. Today's layout has bare soil 0.30 m beyond a plain edge, as the picture draws it, with no strip between.)

## 7. Kerbs and the shape of the road

| Profile | Shape | Where the generator puts it |
|---|---|---|
| Flat painted | level with the road, paint grip only | entries, fast corners, streets |
| Ramp with teeth (today's) | 20 mm teeth every 42 cm, 8 mm lip | apex of medium corners |
| Rumble, sunk | ribs 10 mm deep every 30 cm, falls away 2 % | exits, 1.5 to 2.5 m wide |
| Sausage | smooth hump 50 mm high and 40 cm wide behind the apex kerb [E] | chicanes and slow apexes only |

- **Relief by material and age.** The three long waves keep their wavelengths, chosen to stay clear of the 15 Hz wheel-hop. Their height scales with the material. The braking washboard grows with age.
- **Crossfall.** Today every road has a 25 mm crown, about 0.4 %. Real tracks drain with 1.5 to 3 % (FIA Appendix O, from memory, not verified). From version 3 the generator tilts straights one way by 1.5 to 2.5 % and writes a crown only for streets and old roads. The driver will not feel this as a pull: 2 % of the weight is 157 N of side force, about 0.3 Nm at the steering wheel. It matters for where water runs (§9) and for corners that fall away.
- **Footprint.** The kernel samples five points under each tyre, each with a full search of the centreline: 44 % of a step. On version 3 the four outer points reuse the centre's search. On plain asphalt they are skipped, except inside a braking-zone washboard (3.8 mm at 1.35 m with a second harmonic) and within half a metre of a feature, an edge or a kerb, where the skipped points would change the height by about 0.1 mm.

## 8. Tyre model

**Kept as it is:** brush model with combined slip, relaxation, today's load law, camber, flat spots, the locked-wheel drop.

**Pressure.** The kernel stores **gauge** pressure in bar. The gas law works on absolute pressure:

```
p_gauge = (p_set + 1.013) (T_gas + 273) / (T_set + 273) - 1.013
```

`p_set` is the pressure in the setup, set at `T_set` = 70 °C, the temperature the tyres start at today. Stiffness, patch and aquaplaning use gauge pressure. Example: 1.72 bar at 70 °C becomes 1.96 bar at 100 °C.

**Level and rule, corrected in package 3b.** The plan had a nominal pressure of 1.50 bar front and 1.40 rear with a setup range of 0.3 bar each way [C], and package 3 made the low end of that range cost grip. Both are against the evidence (`TYRE-DATA.md` §3). The sport sets a **minimum starting pressure** for every circuit, and the teams run it: a larger patch gives "more grip than the tyre's structure is able to sustain" [S: Mark Hughes, The Race, 2021 and 2023]. So:

- The minimum is the lowest step of the setup. The setup goes up from it: 0 to 8 steps of 0.05 bar per axle [C]. A pressure below the minimum can be asked for nowhere; it comes only from a puncture or from tyres that have cooled.
- The reference tyre is the minimum of Barcelona 2026: **1.72 bar front and 1.65 rear** (25.0 and 24.0 psi) at 70 °C [S: The Race, 13 June 2026]; running, it is about 0.1 bar more, as there (1.83 and 1.76 bar [S]; Apex: +0.14 and +0.22 bar after two laps of `gp`). Stiffness, grip and heat are counted against that reference.
- A circuit may name its own minimum (the `TYR1` chunk of the track file, CONTRACTS §8), from 1.40 to 2.20 bar; Las Vegas 2026 had 1.90 and 1.93 bar [S]. A circuit with a higher minimum runs a harder tyre. The generator names 1.82 and 1.72 bar where it names the three harder compounds [C].
- What a low pressure costs is heat, as in the sport ("too much pressure: it slides, heats, and the pressure climbs further" is the other end [S: The Race, April 2025]): 10 % more flexing heat per 0.2 bar [E], a hotter carcass and bulk, and with package 7 earlier blistering and more wear.
- **Far too little air** is another matter [E, no measurement]: from a quarter below the reference pressure the tyre moves on the rim. By the share of the way from there to no pressure at all it loses 55 % of its grip, 60 % of its bristle stiffness (it answers late) and half of its vertical spring (the corner sinks), and its rolling loss is four times as high (the car pulls). Without air it runs on the rim.
- **A puncture** is a leak: the tyre loses a named share of its air per second (`sim_tire_leak`; 0.005 is a slow one, a quarter gone in 50 s). The air that is left is state of the tyre and part of the hash. A pit stop and a reset fit tight tyres. It is a session event like the wetness, not part of a lap log, so never in a ranked lap. Nothing in the game causes one yet: debris is package 6, contact damage belongs to the crash code (open question 46).

**What pressure does** [E until recording 5; the lab rows are marked]. "Why lower is not always better" stood here: on the evidence lower is better for grip at once, and the rule holds it up.

| Lower pressure gives | Size for 0.2 bar |
|---|---|
| softer vertical spring | 2.9 % (was 10 %) **[lab]** |
| longer patch, more trail, heavier wheel | 1.5 % (was 5 %) **[lab]** |
| a little more grip | 0.9 % [E], the upper end of the lab's 0 to 0.94 % |
| a firmer answer to the wheel below the peak | cornering stiffness +2.4 % (the first plan said a slower answer) **[lab]** |
| a lower car at speed, toward the floor's stall that the aero model already has | about 1.7 mm at 300 km/h (12 kN on a wheel there; was 5 mm) **[lab]** |
| more flexing heat, hotter shoulders | 10 % [E, not tested in the lab] |
| aquaplaning sooner | 7 % of speed |

After the lab every dry effect of lower pressure but the heat is small and in the driver's favour, so the trade rests on flexing heat, on the ride height and on water.

**The check, replaced in package 3b.** The plan asked that the quickest pressure of a three-minute run lie inside the range and not at its lower end, and package 3 met it with a loss of grip that had no source. The check is now the sport's: **the minimum is the quickest for one lap, and for a long hot stint a step or two above it may be** (`TYRE-DATA.md` §3). Measured as grip, since the guide drives a fixed speed plan (`tools/tyre-stint.mjs`, mean over the lap of thermal grip times pressure term and compound, medium):

| | lap 1 | lap 2 | lap 4 | laps 8 to 12 | rear carcass at the end |
|---|---|---|---|---|---|
| `gp`, road 30 °C, at the minimum | 0.9941 | 0.9931 | 0.9892 | 0.9884 | 117 °C |
| one step up | 0.9920 | 0.9913 | 0.9879 | 0.9871 | 115 °C |
| two steps up | 0.9900 | 0.9894 | 0.9864 | 0.9857 | 114 °C |
| eight steps up | 0.9781 | 0.9782 | 0.9764 | 0.9760 | 105 °C |
| `gp`, air 38 and road 52 °C, at the minimum | 0.9959 | 0.9887 | 0.9811 | 0.9800 | 126 °C |
| one step up | 0.9940 | 0.9874 | 0.9801 | 0.9789 | 125 °C |
| two steps up | 0.9921 | 0.9861 | 0.9790 | 0.9778 | 123 °C |
| eight steps up | 0.9809 | 0.9775 | 0.9718 | 0.9707 | 116 °C |

- **One lap: met.** The minimum has the most grip, by 0.19 to 0.21 % per step.
- **A long hot stint: not met.** The heat takes about four tenths of that advantage away (0.11 % per step is left at 52 °C of road after twelve laps), and does not turn it. With heat alone no step above the minimum pays at any length on `gp` or on rot-916939. The cost that should turn it is damage: blistering and wear, which are package 7. Two things for that package follow from these runs: the minimum pressure runs the **carcass and the bulk 10 °C hotter** than eight steps up, but the **surface of the zones only 2 °C**; blistering starts inside the tread, so its rate must read the bulk, or the pressure will not show in it either. Until package 7 a driver has no reason to leave the minimum, which is also what the teams do.

**Zones and layers.** Three tread zones (inner, middle, outer), each with a surface temperature, graining, blistering and wear. Load share per zone: a third each, shifted by camber, by pressure (high pressure loads the middle) and by side force (loads the outer shoulder, the patch moves by `Fy / 250 kN/m` [E]). The brush model runs once with the mean of the three.

| Node | Heat capacity | Linked to | Source |
|---|---|---|---|
| Surface, per zone | 400 J/K | bulk 60 W/K; road 12 kW/m²K over the gripping part of the patch; air by speed | West and Limebeer: tread 0.5 kg at 2.4 kJ/kg K; tread to carcass 182 to 311 W/m²K over 0.74 m²; road 12 kW/m²K [S] |
| Tread bulk | 3,500 J/K | carcass | split of the next row [E] |
| Carcass | 11,500 J/K front, 14,500 rear | gas, air | West and Limebeer: 9.5 and 11.5 kg at 1.6 kJ/kg K, for bulk and carcass together [S] |
| Gas and rim | 6,000 J/K | carcass (weak), brake | [E]; the flow from carcass to gas is the smallest in their model [S] |

- A zone settles in 2 to 3 s, the bulk in tens of seconds, the carcass and the pressure over minutes. Today's nodes are 2,400 and 12,500 J/K with 124.8 W/K between them, so the totals agree with the paper and only the split is new.
- 58 % of the sliding power heats the tyre, as today. The papers fit 0.49 to 0.68 and calculate about 0.55 [S].
- Flexing heat goes to the carcass in proportion to speed and to a mix of the three forces, as in West and Limebeer [S form], scaled by `k0/k`.
- The slow states step once per 400 Hz tick with the mean power of the four sub-steps. Only slip, brush and wheel spin stay at 1,600 Hz.

**Wear, graining, blistering** (package 7). Wear per zone grows with sliding power to the power 1.6 [S], times the abrasion of the material. Thin tread holds less heat. The cliff stays. Graining builds with the square of the shortfall below the window while the zone slides; blistering with the square of the excess [S form]. **Corrected by `TYRE-DATA.md` §4 (package 3b; package 7 builds it):** the rates are West's, in mm/s: rubbing 0.09 (sliding power / 150 kW)^1.6, graining 0.4e-5 (turning point − tread)², blistering 0.8e-5 (tread − turning point)², with each compound's turning point in the middle of its window [S: West, dissertation, University of Pretoria 2020, equations 3.85 to 3.87]. As grip a typical case of graining costs 1 to 1.5 % (0.3 to 0.5 s a lap) and a bad one 3 to 5 %, cap 6 % (the plan had 8 %); it clears over **6 to 12 laps** once the tyre works, not three [M: race laps of 2026]. Blistering up to 10 %, staying until the zone has worn a further 15 % [C]. One factor of tyre life in the session scales wear, graining and blistering together, is hashed and logged, and is 1 in ranked laps; for races it is 305 km over the race distance (decided by the user on 30 December). They enter grip only through the thermal term of §2.

**Compounds**, corrected in package 3b (`TYRE-DATA.md` §5). The plan had three compounds of its own. The sport has five dry compounds in 2026, C1 the hardest to C5, and no C6 [S]; a circuit names three of them as its hard, medium and soft, the harder ones on rough and hot circuits. So does a track file (`TYR1`, CONTRACTS §8); without the chunk the three are C2, C3 and C4. `sim_set_compound` still takes soft, medium or hard; `sim_compound_name` says which of the five that is here. C3 is the reference: the friction level is its, and the heat flows of the tyre were set on its window.

| | Grip | Window °C | Life | Graining | Blister limit °C | Flex heat | Stiffness |
|---|---|---|---|---|---|---|---|
| C1 | 0.984 [E] | 94 to 114 [E] | 1.56 [M] | 0.6 [E] | 139 [E] | 0.90 [E] | 1.06 [E] |
| C2 | 0.992 [E] | 88 to 107 [E] | 1.25 [M] | 0.8 | 133 | 0.95 | 1.03 |
| C3 | 1.000 | 82 to 100 [C: the medium's of package 3] | 1.00 | 1.0 | 127 | 1.00 | 1.00 |
| C4 | 1.008 [S, second hand] | 79 to 97 [E] | 0.80 [M] | 1.2 | 123 | 1.05 | 0.98 |
| C5 | 1.026 [S, second hand] | 74 to 93 [E] | 0.64 [M] | 1.4 | 119 | 1.10 | 0.96 |
| Intermediate (package 8) | 0.80 dry | 45 to 75 | 0.5 dry | 1.0 | 95 | 1.4 | 0.85 |
| Rain (package 8) | 0.72 dry | 35 to 65 | 0.35 dry | 1.0 | 85 | 1.7 | 0.75 |

- **Grip.** For one quick lap at Monza 2026 (87 s) C4 was 0.2 to 0.3 s quicker than C3 and C5 0.5 to 0.6 s quicker than C4 [S, second hand: Pirelli as quoted in a search summary, the page itself refused to open]; 1 % of grip is worth about 0.3 s a lap [S: Pat Symonds, Autosport, 8 December 2024]. That is +0.8 % and +1.8 %. C1 to C2 and C2 to C3 are taken as 0.8 % each [E]. The soft and the hard of package 3 were 1.4 and 1.6 % from the medium: right in size.
- **Windows** [E]: no figure for 2026 was found. C1 runs hottest and C5 coolest; each is 18 to 20 °C wide.
- **Life** [M]: in the same race the softer compound loses about a quarter more per lap (0 to 70 % more in 98 tyre cases of 2025 and 2026): 1.25 per step. Package 7 reads it; so it does the graining and the blister limit.
- **The generator's rule** [C] (`trackgen/surface_map.py`, `tyres`): C3, C4, C5 on a street circuit; C1, C2, C3, at 1.82 and 1.72 bar, where the road is hot or rough (0.5 or more of: road temperature above 30 °C, a point per 20 °C; share of old, open asphalt above 15 %, a point per 20 %); C2, C3, C4 at the reference pressures otherwise. Of the six stored circuits rot-916939 gets the harder three (26 % of its road is coarse) and the others C2 to C4.

At the reference pressure and 85 °C the medium tyre had to reproduce today's reference sweep (4,703 N at 7.9°, trail within 1 mm); package 3 replaced that with the friction level below.

**Setup and the lap log.** `LAPLOG` version 3 exists since package 0 (CONTRACTS §3): a 12-byte setup of wing, brake balance, final drive, front pressure, rear pressure, the six live controls of §11a and one reserved zero (the first plan had 8 bytes; the controls need the room). The kernel takes it through `sim_set_setup3`, the referee and the ghosts read it. Both pressure bytes must be zero until package 3 gives them a range and an effect: it changes `car2_setup`, `LIMITS3` in `car-setup.js` and the tests, nothing else. Since package 3b they are 0 to 8 steps above the circuit's minimum. Ranked laps stay on the medium tyre: the circuit's medium.

**As built (package 3, 30 December)**: `physics/src/tyre2.c`, `compounds.inc`, `car2_brake2.inc`; calls in `vehicle.c`, behind feature bit 3. Where the build contradicts the plan above, the build is right and the reason is here.

1. **Friction level and load law: the plan is corrected.** The plan kept the tyre at nominal (4,703 N at 7.9°) and the load law. `CORNERING.md` came after it: the real cars corner 25 to 40 % harder at slow and medium speed and 10 to 15 % harder at speed. The version 3 tyre has 1.33 times the friction [C inside the brief's target of 1.6 to 1.75 at 3,500 N] and a load law with slope 0.183 per 3,500 N, clamped at 0.60 instead of 0.70. Against Perantoni and Limebeer's fitted Formula One tyre (peak side friction 1.80 at 2,000 N, 1.45 at 6,000 N, peaks at 9° and 8°, slip 0.11 and 0.10): Apex gives 1.81 and 1.46, and 1.67 at 3,500 N. **The table was opened and read in the repair of 30 December**, in the same authors' paper with the same tyre: Limebeer, Perantoni and Rao, "Optimal control of Formula One car energy recovery systems" (author's copy in the Oxford University Research Archive, dated 7 March 2016), appendix A and its table 3, "Tyre friction parameters": reference loads 2,000 and 6,000 N; peak longitudinal friction 1.75 and 1.40 at slip 0.11 and 0.10; peak lateral friction 1.80 and 1.45 at 9° and 8°; shape factors 1.9 and 1.9; peaks and their places in a straight line between the two loads (equations 38 to 41). The figures quoted from memory were right. Label: **[S]** for the lateral level and the load law. The table of Perantoni and Limebeer's own paper (Vehicle System Dynamics 52, 2014) was still not opened: the only copy found came back empty. Their peak angles and slips support Apex's 7° to 8° and 11 % rather than the lab's GT slick at 4° (open question 13). **New from the reading: the fitted tyre holds 3 % less along than across** (1.75 against 1.80, 1.40 against 1.45; 1.62 against 1.67 at 3,500 N). Apex's tyre, on version 2 and on version 3, holds 5.8 % more along than across (6,182 N in braking against 5,845 N to the side at 3,500 N, `test_tyre2`): braking and traction are 9 % above the fitted tyre where cornering is on it. Not changed here: it would move every stop, the brake maps and the traction, and is a decision (open question 39).
2. **The limit is not more sudden.** The bristle stiffness rises with the level, so the force is the same share of the peak at every angle: 31, 74, 95, 93 and 83 % at 1°, 3°, 5°, 10° and 15°, to three digits as on version 2. The peak stays at 7.0° (150 km/h), braking at 11.0 % slip, a locked wheel keeps 0.724 of the peak, the trail at 2° is 15.7 mm as before. Below the peak the tyre answers 33 % firmer in force per degree, which closes most of the 40 % by which the lab found Apex soft.
3. **Stiffness, growth, radius**: as the plan. `k = k0 (0.78 + 0.22 p/p0)` times `1 + 0.08 (v / 340 km/h)²`; radius +1.3 mm at 300 km/h; rolling radius = 0.33 m + growth − a third of the deflection beyond that at 3,500 N. The version 2 proxy (stiffness from the carcass temperature) is switched off on this tyre, so pressure is not counted twice.
4. **Under-inflation [E, new] — taken out in package 3b.** With the plan's terms alone the lowest pressure of the setup gave the most grip in every run (+0.9 % at −0.3 bar in lap 1, still +1 % in lap 2). Package 3 therefore let the grip fall by `3 (0.97 − p/p0)²` below 97 % of the nominal pressure. No measurement stood behind the 3, and the evidence says the opposite (item 15). The rule is gone.
5. **Heat, as built** (the plan's capacities; flows set against the plan's time limits and the laps of `tools/tyre-stint.mjs`):

| Flow | Plan | Built | Why |
|---|---|---|---|
| Zone to bulk | 60 W/K | 80 W/K | a zone must answer within 4 s |
| Zone to road | 12 kW/m²K over the gripping part of the patch | 14 W/K at a third of the load, in proportion to the zone's load | with the paper's figure over a third of the patch (about 185 W/K) the tread sat at 45 °C on every straight; and a road 10 °C warmer must move the tread by 1 to 3 °C |
| Zone to air | by speed | 6 W/K + 0.18 per m/s | version 2's figure per third of the tread |
| Zone to zone | not named | 15 W/K | |
| Hot tread sheds rubber and heat | version 2: above 95 °C | 5.6 W/K² above the compound's blister limit less 27 K (100 °C on the medium) | keeps an overdriven tyre from running away |
| Bulk to carcass | not named | 250 W/K | |
| Carcass to air | not named | 40 W/K + 1.5 per m/s, times 1.33 at the rear (width) | rear carcass at 116 °C, not 140 |
| Carcass to gas | "the smallest" | 130 W/K | pressure must rise 0.10 to 0.30 bar in three minutes |
| Gas and rim to air | not named | 6 W/K, +2 % per m/s | |
| Brake to gas and rim | version 2: 37.5 W/K into the core | 6 W/K | with 37.5 the front pressure rose 0.5 bar in three laps |
| Flexing heat | to the carcass | a fifth to the bulk, the rest to the carcass; times the compound's figure and `1 + 0.75 (p0/p − 1)` | 10 % per 0.2 bar as the plan asks; `k0/k` alone gives 3 % |

   A zone answers in 3.8 s over held layers; with the layers following, the bulk covers 63 % of its way in about a minute, the carcass in two and the gas in three (`test_tyre2.c`).
6. **Thermal grip.** Each zone is placed on the compound's window with `0.65 zone + 0.35 bulk` (version 2: tread and core in the same proportion) and the three are weighed by the load they carry. The curve outside the window is version 2's. The carcass sets the bristle stiffness as the core did.
7. **Zone loads.** A third each; `2.0 per rad` of lean toward the outer shoulder; the side force over 250 kN/m and the tread width (0.305 and 0.405 m) toward the shoulder away from the force; a quarter of the relative pressure onto the middle. All [E].
8. **Compounds, corrected, and corrected again in package 3b.** Package 3: soft 1.014 and hard 0.984 as on version 2 (the plan: 1.020 and 0.982); with 1.020 the soft was 0.9 % quicker on its first lap, above the limit of 0.8. Package 3b: five compounds, three named per circuit (the table above and item 15). Life, graining and the blister damage wait for package 7. Intermediate and rain are package 8.
9. **Brakes.** Package 3 left the brake torques as they were: 23.5 kN at the four wheels at full pressure, about 3 g. Below about 150 km/h that was more than the old tyre held; the new one holds about as much, so a full pedal locked less. **Package 3b raises them with the tyre** (item 15). The brake migration map has a second table for this tyre (`car2_brake2.inc`, written by `brake_envelope -DTYRE2`): more grip moves more load forward, so the rear share is 23 % at 40 km/h (31 % on the old tyre) and 42 % at 280 km/h on a dry road. On a soaked road the tyre holds no more than the tyre of version 2 (item 14), so less load moves forward: 38 % at 40 km/h and 48 % at 280 km/h (the first build, with the level on the wet road too, had 32 and 46 %).
10. **Setup.** The two pressure bytes took −6 to 6 steps of 0.05 bar in package 3; since package 3b 0 to 8 steps above the circuit's minimum. The kernel refuses them off stock on a track without bit 3. `LIMITS3` follows, with `LOWEST3` for the two fields that do not go below stock.
11. **State.** Ten values per wheel in package 3 (three zones, bulk, carcass, gas, pressure, three load shares), twelve since package 3b (the air that is left, and the leak), hashed with the two pressure steps; copied on a rejoin. Not 22: wear, graining and blistering per zone are package 7.
12. **Outputs** that leave the hash alone: `sim_tire_layer(wheel, 0..5)`, `sim_tire_pressure(wheel)`; since package 3b `sim_tire_set_pressure(wheel)` and `sim_compound_name(slot)`; `sim_tire_grip` now reports the thermal factor of the three zones; `sim_tire_temp` and `sim_tire_core` report the load-weighted tread and the carcass.
13. **Not built from this section:** contact pressure from load over area as a number of its own (the patch length and the zone loads carry it); the heat of a thin tread (package 7).
14. **Repair after the independent review (30 December).** Three things in the kernel changed, all behind bit 3:
    - **The friction level is the rubber's on a dry, firm surface, and counts only there** (`tyre2.c`, `sLevel`). The first build multiplied every ground and a soaked road by 1.33. That undid limits package 1 had set (a car under power in gravel lost 0.15 to 0.31 g instead of 0.32 to 0.41; grass held locked wheels at 1.17 g instead of 0.93) and let slicks stop on a soaked road as the car of package 2 does on a dry one (17.0 m from 100 km/h). Now: on the four loose materials the level is 1, by the share of the tread on them, so they keep package 1's absolute grip; on a wet road the level fades in a straight line with the wetness to 1 on a soaked one **[C until package 8]**. A soaked road then holds 0.59 of the dry grip (0.98 against 1.67 of the load at the reference point; the lab's slick kept 0.52 in its deepest water, version 2 keeps 0.78). The bristle stiffness follows the level, so the peak keeps its slip on every ground. Kerbs, paint, turf, cobbles and the other firm materials keep their ratio to asphalt.
    - **A pit stop fits a new set in every layer.** `vehicle_pit_service` reset the two temperatures of version 2, which the next tick overwrote from the old set's zones and carcass: the "new" tyre started at 166 °C with 0.80 of its grip. It now puts zones, bulk, carcass, gas, load shares and pressure back to the blankets' 70 °C and keeps the two pressures of the setup (`tyre2_new_set`).
    - **The standing car** (below 0.15 m/s on the brake) is held by the thermal factor and the load law of this tyre, not by those of version 2 with this tyre's level on top. Found by reading; no test stands on a slope steep enough to show it.
    - **Tests.** `test_tyre2_car.c` (37 checks) drives the kernel through its public calls with bits 0, 2 and 3; `test_surface 13` runs package 1's tests with the same bits and adds the tyre on the map; `test_tyre2.c` checks every tyre state in the hash. The reviewer's sixteen one-line faults and six more of the repair's own were put into a copy one at a time: 21 of 22 are now caught (15 of 16 were not before). The one that is not is the standing car's hold.

15. **Package 3b (30 December): pressure as a rule, a puncture, five compounds, stronger brakes.** Files: `tyre2.c`, `compounds.inc`, `vehicle.c`, `sim.c` (the `TYR1` chunk and three calls), `car2.c` (the range of the pressure bytes), `car2_brake2.inc` (written again). All behind bit 3.
    - **Pressure.** The reference is 1.72 and 1.65 bar; the setup takes 0 to 8 steps above the circuit's minimum; the loss of grip below 97 % of nominal is gone; far too little air has its own terms (above). `test_tyre2`: grip rises all the way from 2.32 bar down to a quarter below the reference (+1.8 % there against the reference); at half the reference pressure 0.85 of the grip is left, at a quarter 0.67, without air 0.48, with the spring at 0.39 and the rolling loss 5.7 times.
    - **A slow puncture, felt and driven home** (`test_tyre2_car`, section 7). Front left losing 2 % of its air a second at 120 km/h: 1.17, 0.62 and 0.07 bar after 10, 20 and 30 s while the other front stays at 1.69; its hub sinks 15.5 mm; the car needs 0.5 % of the lock to stay straight and never yaws faster than 0.001 rad/s. Cornering at 120 km/h: 2.35 g both ways on sound tyres; with the flat, 1.68 g in the turn that leans on it (71 %) and 2.31 g the other way. A stop from 120 km/h at 46 % of the pedal takes 48.9 m with the nose within 0.5°. A pit stop fits a tight tyre. Nobody has felt it by hand, and nothing in the game starts a leak yet.
    - **Compounds.** Five rows; the circuit names three. `test_tyre2`: steps of the peak from C1 to C5 +0.73, +0.73, +0.75 and +1.72 %; the softer works first off the blankets and the harder lasts longer when hot. Over lap 1 of `gp` from the blankets, mean grip with pressure and compound: C1 0.9621, C2 0.9800, C3 0.9941, C4 1.0039, C5 1.0232. C3 to C4 is +0.99 % (0.30 s at 0.3 s per per cent; Monza: 0.2 to 0.3 s) and C4 to C5 +1.92 % (0.58 s; Monza: 0.5 to 0.6 s). **The two harder steps are larger on the first lap than their 0.8 % of grip**: +1.4 % from C2 to C3 and +1.9 % from C1 to C2, because a harder compound leaves the blankets further below its window; on lap 2 they are 1.0 and 1.3 %. That is the direction the sport reports (harder tyres come in slowly); the sizes are the estimated windows'. No lap time was measured: the guide drives a fixed speed plan.
    - **Brake torque** [C by the director, 30 December: raise it with the tyre, so that a full pedal reaches 4 to 4.5 g at 280 km/h where the downforce carries it, and locks below that without help]. On this tyre both axles' torques are 1.18 times those of versions 1 and 2 (`TYRE2_BRAKE`; 27.7 kN at the four tyres). A pedal stamped at 325 km/h: 4.37 g at 290, 4.43 g at 270, 4.33 g at 250, 4.03 g at 190 km/h, and the first front wheel passes 20 % of slip at **150 km/h** (rears at 60 km/h); the car of package 2 gave 3.76 g at 280 km/h. On a soaked road the same pedal locks the fronts at once (313 km/h) and the stop takes 271 m against 119 m dry: without ABS the driver has to lift. Stops held at the front limit: 79.7 m from 300 km/h (86.3 m before: that stop was held back by the brakes), 42.2 m from 200, 12.5 m from 100, 6.3 m from 70 km/h; a stamped pedal is 4, 6, 22 and 23 % longer. At 1.4 times the torque the pedal gave 5.1 g at 280 km/h and locked from 191 km/h; at 1.15 times 4.3 g and 136 km/h. **Read with care:** "locks below that" is met from 150 km/h down, not from 280: between 280 and 150 km/h the downforce still carries a full pedal. A torque that locks at 250 km/h gives 5.7 g at 280.
    - **Brake maps.** The map is the rear axle's share of what the tyres hold, by speed, wing and wetness; the torque is not in it. Both tables of `car2_brake2.inc` (dry and soaked) were written again by their program: six entries moved by one in the fourth digit, because the car sits a little differently on the tyre at 1.72 bar. Lock order with a stamped pedal from 70, 100 and 200 km/h: fronts first every time (`test_tyre2_car`).
    - **Pedal reference, keyboard and pad.** The reference and the keyboard's brake ask the kernel what a front brake gives (`sim_brake_front`), so the stronger brakes reach them without a change. Measured through `Input` with the committed kernel, from 100 km/h: keyboard with assists 18.0 m, pro keyboard 20.5 m (23.5 m from 108 km/h; 23.8 m before), pad with assists 17.3 m, no wheel locked. A full trigger on the pro pad is a full pedal and locks the fronts for the whole stop (19.7 m), as it did before.
    - **The three minor findings of the second check of package 3.** (1) *The reference on a damp road*: `brakeReference` took any water for a soaked road, so a pro keyboard stopped longer on a damp road (48.4 m at wetness 0.15) than on a soaked one (39.4 m). It now blends the friction level and the water's share with the wetness of the session, in the same straight line as `tyre2.c` (`Sim` keeps the share it told the kernel): 23.5, 25.2, 29.9 and 39.3 m at wetness 0, 0.15, 0.5 and 1, no wheel locked. Old circuits are untouched. (2) *The standing car's hold* has a test (`test_tyre2_car`, section 6): in the last ticks of a stop the hold is the friction limit itself; front tyres give 1.803 with the tyre and 1.355 on the car alone, ratio 1.330; rear tyres of the hard compound over the medium 0.9920 with each one's own thermal factor taken out (0.992 is the compounds' grip; the curve of version 2 would give 1.003). The reviewer asked for warm rear tyres: **not done**, every way tried to overheat them on the pad ended in a spin or beyond the pad's edge; the compound below its window tests the same line of code. (3) *The list and the heat check*: the list of faults is at the end of `test_tyre2_car.c`: the 47 that were put into a copy of the kernel one at a time in package 3b, with the first check that fails for each; the flexing heat has a check of its own (a minute at 250 km/h in a straight line: rear carcass 104.8 °C at the minimum pressure, 94.4 °C eight steps up).

**State.** About 22 values per wheel, against 4 today. Rejoin after a crash copies wear, flat spot and temperatures today (`sim.c`); the new states are added there, and to the state hash.

## 9. A road that changes

Four fields on the state grid. They change through tyres passing and through a slow sweep of four rows per step in a fixed order. No random numbers. Reset rebuilds the grid from the file.

| Field | Starts as | Changes by | Effect |
|---|---|---|---|
| Rubber | Session level times the generator's racing line | Laid in proportion to sliding work of a warm tyre | Dry from −4.5 % on a green track to +4.5 % fully rubbered **[lab, GT slick]** (was −2 to +2.5 %). Wet: the other way and a third as much, +1.6 % green to −1.6 % fully rubbered **[lab]** |
| Loose (marbles, stones, debris) | Off line, in proportion to the session level | Made from wear and thrown two cells outward. Carried from gravel. Laid around the point of a heavy contact. A tyre pushes it aside and picks some up | At most −3.5 % **[lab]** (was −8 %), through the contamination term |
| Fine (dust, sand, mud) | Session level, by landscape; more off line | Carried on from run-off over about 100 m. Each pass cleans its cell. Settles back over ten minutes | At most −10 % [E], through the contamination term |
| Water | Dry, or from the weather | Rain fills each cell toward a depth set by its drainage, worked out at load from the real slopes: crossfall thins the film, hollows collect. Dries by time, wind and road temperature, faster where tyres pass | Below |

**Water and grip: each cause once.** Today's wet loss is `0.15 + 0.12 u² + … + 0.22 pool u²` with `u` the speed (`road.c`): speed and puddles are already in it. On version 3 the two speed terms are dropped from the film loss. A damp film costs a fixed share by material. Depth acts through one aquaplaning law: a smooth tyre floats from `6.35 sqrt(p in kPa)` km/h once the water is deeper than 2.5 mm, and the grip falls toward that speed [S: NASA TN D-2056, 9 √p knots with p in psi, for smooth tyres and for treaded ones only where water is deeper than the grooves; tested from 24 psi up, Apex's 22 psi is just below]. Rain tyres raise the depth they can clear.

- The fixed groove, marbles band and puddle pattern apply to versions 1 and 2 only.
- In a ranked lap only the player's car changes the road.
- In a local race the host reports where rivals drove (`sim_road_pass`). Those calls are written into the race's replay record beside the inputs, so a replay sees the same road. Local races are not refereed.
- New export `sim_road_hash` covers the grid and the new wheel states. It is compared between Node and one browser engine, not only between two runs on one machine.

## 10. Weather

Today one fixed wetness per session, set after loading, practice only.

**One timeline.** A session's weather is up to 16 points of { time, rain in mm/h, cloud 0 to 1, wind speed and direction, air temperature }, as integers. `weather-timeline.js` makes them from a seed, the landscape and the season. The points are data: the client hands the same bytes to the kernel (`sim_set_weather`) and to the sky and light state of the looks lane (`SKY-BRIEF.md`), the host of a local race sends them to every player, and a replay stores them. The kernel interpolates with its own arithmetic. Nothing else may decide the weather.

**What the kernel does with it.**

| Quantity | Law |
|---|---|
| Rain | fills the water field (§9) |
| Road temperature | follows air temperature plus sun (less under cloud, none when wet) with a lag of about ten minutes [E] |
| Air temperature | cooling of tyres and brakes |
| Wind | the aero uses the speed of the car through the air, not over the ground: 5 m/s of headwind at 300 km/h is 12 % more downforce and drag. Steady wind that turns slowly; no gusts [C]. Wind also dries the road |
| Cloud | only through road temperature |

**Ranked laps: dry, no wind, fixed temperatures from the track file** [C, the user may overrule: open question 2]. A run of three minutes cannot show a changeover, and a board is only fair if everybody had the same road. The water and weather code still ships in the kernel release, and the track file has the weather field. So a fixed wet board can be opened later by a track file alone, as its own circuit with its own standings, without a second reset.

**Tyres.** Intermediate and rain rows in §8. On a drying road they run above their window within two laps and lose grip through the thermal term.

**Reactions** (client, no kernel): rivals take pace from the grip along their line, leave the rubbered line when it is wet, and change tyres at the crossover; the engineer reads the true timeline two to five minutes ahead and says so with a stated margin; race control declares a wet track; crowd, floodlights and rain lights follow the same points.

## 11. Car

| Question | Finding | Plan |
|---|---|---|
| Engine speed, 7,500 against 12,000 rpm | The gears match the real cars if the kernel's speed is read in units of 1.6 rpm: 9.0 to 30.0 km/h per 1,000 rpm against 8.8 to 29.1 in the 2026 laps [S]. Peak power, 399 kW, is at 6,175 kernel rpm, which reads 9,880. The upshift at 6,950 to 7,250 reads 11,100 to 11,600 and matches the real laps (11,600 to 12,100). | Presentation only: displays, shift lights and engine sound multiply by 1.6. No kernel change. **Built in package 2 for the readouts** (`worker/public/js/rev-display.js`, used by the driving display and the sound setup page, on every circuit); bars and lights work in shares of the range and needed nothing. **The engine sound is not changed**: nobody could listen to it here, and it belongs to the sound lane (§17, 24). |
| Battery | See below. | Energy rule below. |
| Rears that never lock | The kernel caps the rear brake torque at what the tyres can hold (`brake_rear_hold`, `brake_rear_aero`): a help the driver cannot see. | Brake migration map below. **Built in package 2**: on a track with the car bit the cap is gone. |
| Locked front | Apex loses from 3.0 to 2.2 g on front lock; rFactor 2 loses nothing. | Keep. PPR496 supports a drop (§18). |
| Braking at 225 to 250 km/h | Apex 3.56 g, rFactor 2 2.96 g, real 90th percentile 3.60 g. | Keep. |
| All gears, full throttle, full brake | The comparison did not use first gear or the limiter. | A test matter: `tools/full-gears.mjs`. |
| Part pedal | At 40 % pedal Apex needs 229 m, rFactor 2 199 m. | No change: different brakes and pedal maps. |

**Battery: sized from a lap, not from a straight.** Measured on guide laps in today's kernel: the store holds 4 MJ and starts full. Braking harvests 3.3, 2.4 and 1.8 MJ per lap on rot-916939, `gp` and `club`. Holding today's boost empties the store after 56 s and 54 s on the first two. The first version of this plan asked for 7.6 to 14 MJ per lap. The 8.5 MJ in the code is a ceiling on harvesting that is never reached. The guide is at full throttle for 45 to 56 % of the lap against 65 to 78 % in the real laps, so a quick driver draws more than these figures.

1. **Map at full throttle** [E, fitted to the real medians]: 350 kW at the wheels up to 165 km/h, 250 at 187, 160 at 212, 100 at 237, 80 at 262, 40 at 290, none from 310. That gives 1.38, about 1.12, 0.74, 0.47 and 0.27 g against medians of 1.42, 1.12, 0.78, 0.49 and 0.28. **As built** (`car2.c`, package 2): the first map gave 1.20, 1.01, 0.75, 0.43 and 0.23 g in the kernel, not the figures estimated here, for two reasons. From 150 to 175 km/h the car is not held by the motor but by the torque limit of the lower gears (4,350 Nm at the axle), which even the button could not pass (1.20 g). And the estimate had not counted the gear changes inside each band. So the map is now 350 kW of electric power up to 165 km/h, 300 at 187, 170 at 212, 115 at 237, 95 at 262, 40 at 290, none from 310 [E], and on a track with the car bit the torque limit rises with the downforce: from 120 km/h, by a fifth at 180 km/h and above [C]. Measured: 1.34, 1.07, 0.78, 0.46 and 0.26 g.
2. **The map is withheld** while steering times speed is 6 or more or a rear tyre slips 0.1 or more, the conditions the client uses today (`guide-lap.js`), and it ramps in over 0.4 s [C]. A keyboard throttle is full at every corner exit; without this the push would turn the car. **As built**: so, and taken away again in 0.1 s; it comes in over the last 15 % of the pedal, so that below 85 % throttle the motor never pushes. In a 60 m corner at 100 km/h the steering is at 10 % of the lock and steering times speed is 2.9, so there the rule does not withhold the map; what holds the car is the ramp and the slip condition. Measured there with the throttle floored from one tick to the next: 3.3° of body slip at most, the car drives out (version 2 without the button: 2.2°). **The button is not gated**: held on that circle it turns the car round, in version 2 (45°) as with the new car (46°). That is the driver's own doing, and the assists no longer press it (below). **Repaired after review**: one radius had been tried. On circles of 30 to 40 m at 55 to 78 km/h the wheel is turned too little for the steering rule and the motor pushed 350 kW into tyres that were cornering: 13 to 20° of body slip where version 2 has 2 to 3°. The map now also gives way step by step to the corner and to wheelspin [C]: from 0.35 of side force over load (the car's side acceleration against the load on its tyres) to nothing at 0.85, and from 5 % of rear slip to nothing at 10 %. Measured with the throttle floored for 3 s, wheel held: on 40 and 50 m at 0.6, 0.9 and 1.2 g 1.9 to 3.0° (version 2: 1.8 to 2.7°), but 8.8° on 40 m at 1.2 g (3.4°); on 30 m 7.6 to 11.0° against 3.6 to 5.5°. An earlier fade changed nothing on 30 m: there the map is already withheld, and what is left comes with the stiffer platform. On the 60 m circle 2.2° and 186 km/h after 3 s, as version 2 (2.2°, 184 km/h): with the wheel held the car never straightens, so the test no longer shows the push; a driver who unwinds the wheel gets it.
3. **The map fades with the store**: full above 60 %, none at 30 % [C]. The driver feels the pull weaken, not stop. Over several laps the store settles where a lap's draw equals its harvest. **Changed in package 2**: the first choice, full above 30 % and none at 5 %, left the store still falling by 12 % of its capacity from the second lap to the third on `gp`; the check asks for 2 %. With the fade from 60 to 30 % the store settles within two laps (1.1 % on `gp`, 0.1 % on rot-916939), and the last 30 % of the store, 1.2 MJ or 3.4 s of full power, is left to the button. **Changed again in the repair**: full above 70 %, none at 40 % [C]. With the map withheld in corners and the rear brakes harvesting more, the store stood higher and was still falling by 3.2 % on `gp` and 5.0 % on rot-916939 from the second lap to the third. With 70 and 40 % it is 0.9 and 1.5 %, and the last 40 % of the store, 1.6 MJ, is the button's.
4. **More harvest, as the real cars have**: up to 120 kW from the engine at part throttle (15 to 85 %), and up to 100 kW at full throttle above 300 km/h while the store is below 60 % [C]. Braking harvest as today. **As built**: at part throttle the engine runs fuller than the foot asks and the motor takes the difference, at most what the engine has to spare; the wheels get exactly what the foot asked for (measured: 113 kW into the store at half throttle). The harvest at full throttle begins at 310 km/h, where the map ends, and is whole at 320 km/h [C, not 300]: between 300 and 310 km/h the motor would otherwise push and charge at once. **Added**: off the throttle the motor holds the car back, 75 Nm at the crank and at most 60 kW at stock [C]; that is the recovery control of §11a. It gives way to the brake pedal, where the harvest of the rear brakes takes over as today, and to a rear tyre that starts to drag, as engine braking always did. Every harvest counts against the 8.5 MJ a lap may recover and against the room in the store.
5. **The button** gives the rule's full 350 kW taper and stops both extra harvests, at the cost of the store: 350 kW empties it in about 11 s. **As built**: so. With the button and an open wing the car reaches 341 km/h.

Estimated from the measured seconds per speed band, one lap from a full store: the map draws about 7.5 MJ on `gp` and 9.6 MJ on rot-916939, against 6.3 and 7.1 MJ from the store plus braking. Part-throttle harvest can add at most 2.9 and 2.7 MJ. So a single lap from a full store nearly gets the whole map, and a long run on a twisty circuit gets roughly 60 to 70 % of it. `tools/energy-balance.mjs` (first job of package 2) replaces these estimates, and the map is scaled until the checks of §14 hold. Guide, rivals and the Easy assist stop holding the flag all the time: `input.js`, `club-driver.js` and `guide-lap.js` change, and the house laps are driven again. **As built**: on a track with the car bit the three ask for the wing only (`autoDeploy` with `car2`); on today's circuits nothing changes, so no house lap had to be driven again.

**Measured with `tools/energy-balance.mjs`**, kernel `24fd6c1e` after the repair (the guide, three laps from a standing start and a full store, on the version 3 twins with the car bit, no button; beside it the same circuit without the bit, the guide pressing the button by its rule):

| Circuit | Lap | Time | Store at the end | Motor gave | Share of the map | Harvested | Without the car bit: time, store |
|---|---|---|---|---|---|---|---|
| `gp` | 1 | 90.92 s | 67.3 % | 4.91 MJ | 100 % | 3.83 MJ | 90.10 s, 2 % |
| | 2 | 87.33 s | 63.8 % | 3.91 MJ | 100 % | 4.01 MJ | 87.91 s, 2 % |
| | 3 | 87.39 s | 62.9 % | 3.79 MJ | 99 % | 3.99 MJ | 87.91 s, 2 % |
| rot-916939 | 1 | 98.51 s | 66.4 % | 5.18 MJ | 100 % | 4.08 MJ | 97.61 s, 2 % |
| | 2 | 95.44 s | 59.0 % | 4.41 MJ | 100 % | 4.37 MJ | 95.87 s, 2 % |
| | 3 | 95.55 s | 57.5 % | 4.14 MJ | 99 % | 4.35 MJ | 95.87 s, 2 % |
| `club` | 1 | 62.38 s | 81.2 % | 2.51 MJ | 100 % | 1.87 MJ | 62.14 s, 63.5 % |
| | 2 | 59.53 s | 74.0 % | 2.23 MJ | 100 % | 2.06 MJ | 59.27 s, 37.2 % |
| | 3 | 59.53 s | 67.0 % | 2.22 MJ | 100 % | 2.06 MJ | 59.27 s, 10.9 % |

- "Share of the map" is the energy the motor gave over what it would have given had the store never been low.
- The estimates above this table are replaced: the map draws 4.9 MJ on `gp` and 5.2 MJ on rot-916939 in a first lap, not 7.5 and 9.6, because the guide is at full throttle for 34 to 41 % of the lap and the map waits for the car to straighten. Harvest is 3.8 to 4.4 MJ a lap. The lowest store is 54.8 % on `gp` and 55.3 % on rot-916939.
- **Over a long run the guide now gets 99 % of the map on both circuits.** Before the repair it was 73 and 53 %: the rear brakes do more of the braking and so harvest 0.2 to 0.4 MJ more a lap, and the map draws less in corners. A driver who is at full throttle for longer than the guide draws more and gets a smaller share.
- On `club` the store is still falling after three laps (7.1 % from the second to the third). It is not one of the two circuits of the check; the fade will hold it somewhere above 40 %.
- A flying lap with the new car is 0.3 to 0.6 s quicker on `gp` and rot-916939 than with the button pressed by rule, because the store is no longer empty; on `club` it is 0.26 s slower. The first lap is 0.2 to 0.9 s slower, because the map gives less than the button did on a full store and waits in corners.
- The table of the first build (kernel `f7067da4`: 56.7, 50.0 and 48.9 % on `gp`) had been made with a kernel a few edits older than the committed one, which gave 56.5, 49.8 and 48.8 %; the reviewer found it. This table was made with the committed kernel.

**Brake migration: from the car's own loads.** Measured at full pedal from 300 km/h, the rear axle carries 56 % of the load at 260 to 280 km/h, 50 % at 180 to 200, 43 % at 100 to 140 and 40 to 42 % below 80. With the axle grip factors and the load law the rear holds about 56 % of the grip at 270 km/h and 44 % at 70. For the fronts to lock first by 6 % the **total** rear share of the retarding force must run from about 54.5 % at 280 km/h to about 42.5 % at 60 km/h [E]. The rear brakes give that share less the engine braking and the harvest on the rear axle, as brake-by-wire does. The map is derived per speed and per wing setting by `tools/brake-envelope.mjs`. The balance setting moves the whole map: 6 % of margin is about 1.5 points of share, so two steps rearward lets the rears go first. Assist levels may keep a visible rear guard for keyboard and pad.

**Brake migration as built (package 2), and the numbers above corrected.** The shares above were too far to the rear, at every speed. They came from a stop at full pedal in version 2, where the front wheels are locked below about 220 km/h: a car with locked fronts slows by little more than 1 g, so little load moves forward, and the rear axle seems to carry 40 % where at the limit it carries 28 %.

- The map is worked out by `physics/tests/brake_envelope.c` (a native program beside the tests, not `tools/brake-envelope.mjs`, which is an older pedal sweep with another purpose) and written to `physics/src/car2_brake.inc`. For each wing setting the car coasts down from 290 km/h and the load on each axle is averaged around every 40 km/h: weight and wings, without any braking. The program then solves a stop at the limit: the tyres' force moves load forward by the height of the centre of mass over the wheelbase (0.512 m over 2.60 m), and each axle holds its load times its friction times the load law [S: the kernel's own numbers].
- Two ways of finding the map by trial were tried first and given up. Looking for the share at which both axles lock together while the pedal rises gave 46 to 53 %, because a rear wheel hangs on the engine and stops turning later than a front one that is no more overloaded. Holding the front tyres at their peak with a foot in the program failed in the first build; the reviewer's foot, which holds them at 9 % of slip below the peak near 12.7 %, works, and the tests now use it.
- **No cap is left on the rear brakes**: `car2_rear_hold` gives no limit. Above about 200 km/h the car's brakes cannot lock a wheel at all; there the map only decides how evenly the tyres are used.

**Brake migration repaired after the review (30 December, kernel `24fd6c1e`).** The reviewer measured that the rear axle did 19 to 21 % of the braking below 100 km/h where the map said 31 to 32 %, that a stop held at the front limit was 9 to 11 % longer than in version 2 from 150 km/h down and 19 to 22 % longer in the wet, and that stamping on the pedal stopped the car as well as holding it at the limit. All confirmed here (27.2 m against 25.0 m from 100 km/h, rear tyres at 0.59 of their load against 1.35 at the front). Five things were wrong, and each is repaired at its cause:

1. **The turning masses were not counted** (the reviewer's cause). While the car slows, the crank pushes the rear wheels on: it is worth 5.5 rear wheels in first gear and 2.2 in third, 85 to 250 Nm per wheel in a hard stop. The rear brakes now give their share less what engine, motor and a downshift's shock hold back, **plus what the crank and the wheels push**, from the car's own deceleration smoothed over 25 ms [C]. The crank's part follows the clutch, which lets go as the engine nears idle; without that the rears locked below 18 km/h.
2. **The front brakes had to make up whatever the rear gave up**, because the two torques were made to add up to the pedal's. Every shift and every change of engine braking moved the front torque under a steady foot. Now the pedal works the front brakes alone, as on the real cars: a front brake gives (1 − share) of the 3,880 Nm of both axles, 2,680 Nm at 40 km/h and 2,200 Nm at 280 km/h at stock, and the by-wire rear brakes fill in what gives the rear tyres their share.
3. **The friction in the sum was a guess**, 1.47, which moved too much load forward. Measured with the front tyres held at 9 % of slip: 1.31 to 1.36 of their load from 70 to 100 km/h dry, 0.98 wet. The sum now uses 1.32 dry and 0.95 wet [S: the kernel's own tyre, measured in `test_car2`].
4. **The margin of 7 % was not a margin.** With the first three repaired and 7 %, a rear wheel passed 20 % of slip in stops at stock balance from 250, 200 and 100 km/h. It is now **11 %** [C, set by the test]: no rear wheel passes 20 % of slip in a stop at the front limit at stock balance or one step rearward, dry or wet, from 200, 150, 100 and 70 km/h; two steps rearward one goes from 100 km/h dry; three steps from 100 and 70 km/h dry and from 100 km/h wet.
5. **A wet road had no map.** The table is written twice, dry and soaked, and the kernel goes between the two with the wetness [C]: wet tyres hold less, less load moves forward, and the rear axle can do more.

And one thing was added: **while a shift has the clutch open the rear brakes give nine tenths of their share** [C]. The rear wheels are then free of the crank and lock as quickly as the fronts, and under a rising pedal the body bounces on its tyres (4.7 Hz, hardly damped) and takes up to a quarter of the rear axle's load away for a moment. With the whole share a downshift near 100 km/h took the rears first by up to 10 ticks. 0.75 held too and cost 2 to 4 % of a stop from 150 km/h and above, where the car is between gears for half the time.

- **The map at stock wing**, rear axle's share of all that slows the car: 31.0 % at 40 km/h, 32.9 % at 80, 35.5 % at 120, 38.5 % at 160, 40.4 % at 200, 41.8 % at 240, 43.4 % at 280 dry; 37.9, 39.5, 41.6, 43.9, 44.9, 45.6 and 46.8 % soaked. A step of wing moves it by 0.03 to 0.6 points. (First build: 29.1 to 43.2 %, of which the rear axle delivered two thirds.)
- **Stops at the front limit** (`test_car2`, section 6: the pedal follows the slip of the front tyres, nothing is done for the rear ones, the driver shifts down; measured from nine tenths of the starting speed to 20 km/h, best of three slips):

| From | Dry: car bit | version 2 | full pedal | rear axle does (map) | rear tyres work as hard as the front | Wet: car bit | version 2 | full pedal |
|---|---|---|---|---|---|---|---|---|
| 200 km/h | 55.5 m | 57.9 m | 58.0 m | 33.8 % (33.4) | 70 % | 81.4 m | 88.0 m | 103.2 m |
| 150 km/h | 36.7 m | 37.3 m | 37.7 m | 32.9 % (32.5) | 73 % | 52.5 m | 56.6 m | 69.6 m |
| 100 km/h | 17.1 m | 18.7 m | 20.8 m | 31.7 % (31.7) | 82 % | 22.7 m | 26.7 m | 35.6 m |
| 70 km/h | 8.2 m | 9.7 m | 10.4 m | 31.7 % (31.0) | 89 % | 11.5 m | 13.3 m | 18.0 m |

- So a stop at the limit is 2 to 15 % shorter than in version 2 dry and 7 to 15 % shorter wet, and the rear axle does what the map says within 0.7 points.
- **What is still thin.** From 150 and 200 km/h dry a stamped pedal costs only 3 to 5 % against the stop at the limit (22 to 27 % from 100 and 70 km/h, 27 to 57 % in the wet). The rear tyres work only 70 to 73 % as hard as the front ones there, and even three steps of balance rearward do not take a rear wheel past 20 % of slip. Two reasons were found: the car is between gears for half of such a stop, and the sum moves more load forward than the car does (at 160 km/h the rear axle carries 9,090 N in the stop where the sum says 7,180 N; the diving car seems to gain downforce at the rear [E, not followed up]). A map made from loads measured in the stop itself would win perhaps 3 % of distance from 150 km/h and above. Not done: such a table depends on the table it is measured with.
- **The stiffer platform costs the front tyres some of their grip in a stop.** In the first trials the front tyres gave 1.21 to 1.28 of their load where version 2 gives 1.32 to 1.36, while the front torque still jumped with every shift; with the front brakes on the pedal alone they give 1.19 to 1.36, as version 2. The load ripple of §11 below is still there. The tyre's own damping (300 N s/m) is the cause and belongs to package 3.
- **Under a rising pedal** (the test of the first build, the pedal to full in 0.6 s from every 20 km/h between 280 and 40 at each of the seven wings; an axle counts as gone at 20 % of slip): the fronts go first in all 91 runs with the gear held and all 91 with the driver shifting down, and likewise one step rearward. Two steps rearward the rears go first in none of 182 runs. That figure was the plan's check and says little: with a gear engaged the crank keeps a rear wheel turning for 0.1 to 0.2 s after it has passed its peak. The stops at the front limit replace it. The peak slip is Apex's own; if package 3 moves it toward the lab's 4 to 6 % (§20), the 20 % and the 9 % of these tests must move with it.
- **The migration control** (§11a) does not move the map by speed. It moves the balance as the pedal comes off: 0.4 points of share toward the rear per step with the pedal released, nothing at full pedal [C]. Measured from 260 km/h: the rear axle does 42.8, 43.7 and 44.5 % of the braking at 30 % pedal at −3, 0 and +3, and 41.0 % at full pedal at all three.
- **The keyboard's brake** (`worker/public/js/brake-reference.js`) used version 2's fixed 2,250 Nm for a front brake. With the car bit a front brake gives about 2,650 Nm below 80 km/h, so the key without ABS asked for too much pedal and locked the front wheels for 80 to 91 % of every dry stop (the reviewer's second finding, confirmed). The kernel now says what a front brake gives at full pressure (`sim_brake_front`, read-only, not hashed, 0 without the car bit), and the key, the queued key of online play and the yellow pedal marker work it out from that. Measured through the game's own `Input`, key held on a straight, stop to 20 km/h: at level "pro" 26.4 m from 100 km/h and 16.4 m from 70, no wheel locked (version 2: 27.9 and 17.1 m); at "normal" with ABS 88.4, 63.2, 41.9, 22.3 and 12.5 m from 250, 200, 150, 100 and 70 km/h against 95.1, 69.7, 46.6, 25.0 and 14.1 m in version 2; wet with ABS 29.4 m against 33.7 m from 100 km/h. A recording without that output (a replay of an older log) still shows the marker of version 2.
- **Braking in a turn** (the reviewer's circles, `trail` probe, not a test): at 80 to 120 km/h the body slip stays at 0.4 to 1.7° up to 80 % pedal and reaches 1.0 to 5.3° at full pedal, where the rear wheels lock (version 2: 0.5 to 2.3° at any pedal). On a 200 km/h circle at 1.9 g it reaches 9.5 to 10.1° at 35 to 65 % pedal against 7.0 to 7.7° in version 2. No spin in any of 72 runs; the largest body slip is 10.1°.
- **Not built: the visible rear guard for keyboard and pad.** A full pedal below 200 km/h takes the fronts past their peak and then the rears. With ABS or the repaired key the driver does not get there on a straight. Nobody has braked this car by hand (§17, 22).
- Not run with the car bit: the gravel check of package 1 (braking in gravel below 80 % of asphalt; asphalt's own figure is now better, so the check has become easier), and stops with a wing off stock.

**Ride height: a heave element per axle (package 2).** The car builders found the body drawn about 0.10 m too high, because the physics lets it sink far (`lanes/car2/proportions.md`). Measured here on a flat pad, the car coasting at 280 km/h against the standing car:

| | Version 1 and 2 | With the car bit |
|---|---|---|
| Springs, front / rear | 33.6 / 42.4 mm | 14.8 / 22.6 mm |
| Tyres, front / rear | 23.6 / 39.5 mm | 23.2 / 39.6 mm |
| **Platform, front / rear** | **57.2 / 81.9 mm** | **38.0 / 62.2 mm** |
| Largest in a full stop from 290 km/h, front / rear | 71.4 / 92.0 mm | 48.0 / 71.7 mm |
| Load of a front wheel on the plain road, ripple at 280, 240, 200, 160, 120, 80 km/h | 6.8, 4.3, 7.1, 6.9, 7.9, 4.7 % | 7.8, 4.0, 7.8, 7.6, 11.1, 4.9 % |

- Versions 1 and 2 already had a third spring per axle (145 and 185 kN/m per wheel), behind a gap of 10 mm. The new element (`car2_heave`) has no gap, 280 and 310 kN/m per wheel [C], a damper of 4.5 and 5.5 kN s/m on the mean speed of the axle's two wheels, and a stop of 600 kN/m beyond 22 and 30 mm, which the wings alone never reach. It works on the mean compression of an axle, so roll and a kerb under one wheel go through the corner springs and the anti-roll bars as before, with a quarter of the element's rate added for a single wheel.
- **The goal of 25 to 40 mm is met in front (38 mm) and not at the rear (62 mm).** The rear tyres alone give 40 mm at 280 km/h: 10.4 kN on a tyre of 200 kN/m. No spring can change that. The tyre's own stiffness and its growth with speed belong to package 3, and the tyre lab changed what to expect there: pressure carries only 20 to 25 % of the stiffness, and the wheel rides 4 to 5 mm higher at 300 km/h (§20). A rear tyre of about 300 kN/m [E] with that growth would bring the rear to about 45 mm. Package 3 must measure the platform again.
- **For the drawn car**: the floor can be drawn 0.06 m above the road at the front axle (12 mm left in the hardest stop) and must stay at 0.085 m at the rear axle until package 3, which is a rake of 0.55° over the wheelbase. The front wing, drawn 0.113 m above the road, keeps about 40 mm in the hardest stop, counting the pitch over its overhang [E]. Over a kerb a single wheel still travels as far as before.
- **Stiffer was tried and given up**: 400 and 420 kN/m held the platform 3 to 6 mm higher and made the wheel loads ripple by 13 to 16 % on the plain road where version 2 has 7 %, because the tyres themselves have almost no damping (300 N s/m) and little motion is left for the dampers. A stop inside the working range and a softly engaging spring made it worse or no better.
- **The wings press as before.** The aero map reads ride height against downforce and was made with the softer element. Read at the new heights it lost 3 to 5 % of the load between 120 and 200 km/h and gained 10 % at 280 km/h, where the old car stalls part of its floor. So the map is read at the height the softer element would have reached under the same load (`car2_aero_heights`) [C]: the loads on both axles are within 1 % of version 2 at every speed from 80 to 280 km/h, and the balance is unchanged.
- **Kerbs and bumps.** The guide told of a wider road, one lap on rot-916939 (a tyre on a kerb in 8 % of the ticks): the largest tyre load is 14.1 kN with the element and 14.0 kN without, far from the 20 kN clamp; a wheel is in the air for 6.9 s of the lap against 5.3 s. On `gp`: 13.5 against 12.7 kN, 0.32 against 0.03 s. The lap is finished either way and 0.6 s slower over a first lap, of which the battery explains part. So kerbs are harsher by about a third in time off the ground. Whether that is felt or punishes is a question for a hand on a wheel; nobody has driven it. On the plain road the ripple is that of version 2 except near 120 km/h (11 against 8 %).

## 11a. Controls on the wheel

The user, 30 December: "adjustable aspects of the simulation like in a real F1 wheel". Seven settings change while driving, the last three of them since package 2 and on a track with the car bit. A change is an input like steering: it rides in the tick's flags, is written to lap log version 3 and replayed by the referee, and a track of version 1 or 2 ignores it (CONTRACTS §2, §3, §8). The kernel side is built in package 0 (`physics/src/car2.c`); keys, buttons, the display and the assist levels belong to the interior lane (`INTERIOR-BRIEF.md` part B).

| Control | Steps from stock | What it does in the kernel now | Comes with |
|---|---|---|---|
| Brake balance | −4 to +4 | one point of front share per step, the value the setup always had. Measured at 45 % pedal after 5.5 s of full throttle, a stop of 13.7 m/s²: the front axle does 52.1, 56.2 and 60.2 % of the braking at −4, 0 and +4 | built |
| Differential, entry | −3 to +3 | coast-ramp locking 0.12 to 0.32 around 0.22 [C: the two ends the practice build already tried]. Lifting in a turn, the open end turns in 3 % more than the locked end | built |
| Differential, middle | −3 to +3 | preload 14 to 62 Nm around 38 [C] | built |
| Differential, exit | −3 to +3 | power-ramp locking 0.25 to 0.55 around 0.40 [C]. Under power in a tight circle the locked end yaws 3.5 % less than the open end | built |
| Brake migration | −3 to +3 | on a track with the car bit: moves the balance toward the rear (+) or the front (−) as the pedal comes off, 0.4 points of share per step with the pedal released, nothing at full pedal [C]. From 260 km/h at 30 % pedal the rear axle does 42.8, 43.7 and 44.5 % of the braking at −3, 0 and +3 | built (package 2) |
| Recovery | −3 to +3 | on a track with the car bit: how hard the motor holds the car back off the throttle, 25 Nm at the crank and at most 20 kW per step, from nothing at −3 to 150 Nm and 120 kW at +3 [C]. Lifting at 200 km/h slows the car by 0.41, 0.51 and 0.62 g and stores 0, 44 and 87 kJ in a second at −3, 0 and +3. **In a corner it does nothing**: the rule that keeps engine braking from dragging a rear tyre takes it away, at 1.3 g as at 1.75 g | built (package 2) |
| Deployment mode | −2 to +2 | on a track with the car bit: the share of the map that is asked for, 50, 75, 100, 120 and 140 %, never more than the rule's envelope [C]. 150 to 250 km/h takes 4.59, 3.62 and 3.22 s and 421, 641 and 723 kJ at −2, 0 and +2 | built (package 2) |

- One step per change of the command; holding a button does nothing more. Reset puts all seven back to stock, a rejoin keeps them, and the starting positions are in the setup of the lap log.
- **Repaired after review.** Every control acts in the tick of its command. The first build read the command after the brake balance of that tick and before the differential, so the balance was a tick late and the differential was not, and CONTRACTS said "from the tick after" for all. The command is now read first; the test compares one tick with and without a command for the four controls that have an effect. And a button still held across a rejoin no longer steps a second time: the rejoin's reset had forgotten the last tick's command.
- The state hash covers the seven positions on a track with live controls, so a control without an effect cannot be forged either. On a track with the controls but without the car bit the last three are stored and change nothing, as before.
- The car bit adds seven values to the vehicle (the share of the map let in, the three harvests asked for in this tick, the last tick's speed and the smoothed deceleration for the brake split, and the front brake torque for `sim_brake_front`). A reset clears them all; the first build left four standing, without any effect the reviewer or I could find. Like the engine speed and the store they follow from the inputs and are not hashed themselves.
- The limits are meant to be small enough that no combination breaks the car [C]. Tested: the car stays within a quarter of the stock yaw rate at every end of the three differential settings. **Not tested: how they feel by hand, on keyboard, pad or wheel.** Nobody has driven them.
- Ranked laps: all seven are allowed, as on a real lap, once ranked circuits are version 3 with the feature bit. Until then they are off everywhere, because every live circuit is version 2.

## 11b. Wheelbase: finding and recommendation (not built)

The kernel's car has a wheelbase of 2.60 m, a track of 1.68 m and a body box of 4.4 m; the drawn car is 4.51 m long. The 2026 class allows a wheelbase of up to 3.40 m and the cars are about 5.2 m long [E: from memory of the rules, not re-read, as in the builders' note]. Everything below is worked out from the kernel's numbers; nothing was built or driven.

| What | 2.60 m today | 3.40 m | Meaning |
|---|---|---|---|
| Smallest turning radius at full lock (30°) | 4.5 m | 5.9 m | a spun car needs 11.8 m to turn round instead of 9.0 m: on roads of 10 to 15 m it sometimes takes a second move |
| Steering for the tightest generated corners (19 to 41 m) | 7.8° to 3.6°, 26 to 12 % of the lock | 10.2° to 4.7°, 34 to 16 % | every corner still far inside the lock; the wheel turns about 30 % further everywhere at low speed |
| Load moved per g of braking or drive | 19.7 % of the weight | 15.1 % | a quarter less dive and squat. The brake map moves 5 to 7 points rearward [E, from the same sum as the map]; the rear axle keeps more grip under braking; traction out of slow corners falls by about 5 % (1.2 g moves 1,420 N instead of 1,860 N onto the rear axle) |
| Yaw inertia [E, box and wheels] | about 1,570 kg m² | about 2,130 kg m² with a body of 5.2 m | the car turns in about as quickly (the tyres' lever grows as much), but its own damping of a slide grows by about a quarter: slower to step out, easier to catch, less willing to rotate in a 20 m hairpin |
| Pitch angle for the same load transfer | 1 | 0.58 | the floor and the front wing change height less; less of the aero balance moves with the pedals |
| Kerbs | both axles meet a short kerb within 0.03 s at 300 km/h | 0.04 s | no real change |

What would have to change with it, all in one step: mass layout and inertia (`vehicle.c`, the box of 4.4 m becomes about 5.2 m), anti-dive and anti-squat (they use height over wheelbase), the brake map (`brake_envelope.c` has the wheelbase), the torque limit of the lower gears, the steering curves of keyboard and pad (they come from the car table), the collision box and its ten damage zones, contact between cars, the pit box and the grid slot, the crew's standing places (`crew-space.js`), the rivals' simpler car, ghosts, cameras and mirrors; and the drawn car in all eight liveries with its far models and the cockpit. A car drawn at 4.51 m cannot stand on a wheelbase of 3.40 m, so physics and picture must switch together.

**Recommendation.** Do it, in the same reset, as its own package after package 3: the tyre package moves the balance anyway, and a longer car makes the higher grip it brings easier to catch, which keyboard and pad need. Put it behind the car bit, so that versions 1 and 2 keep 2.60 m, which means the picture must be able to draw both lengths as long as old laps are shown as ghosts. Choose the length by the drawn car: if the builders redraw to about 5.2 m, take 3.40 m; if they stretch the present body only a little, take about 3.10 m. Before any number is fixed, read the class rule itself. The cost in the kernel is small (the wheelbase is one number, used in about fifteen places, and would become a value of the vehicle); the cost in the picture and in every box around the car is the real work. What cannot be said without building it: lap times, and how the car feels in the chicanes of today's circuits.

## 12. Tracks

**Exists:** six characters, three landscapes, per-corner bank, width 11 to 15 m, a level start straight, land with cuttings and banks, kerbs wherever a corner is tighter than 45 m, run-off as scenery.

| Item | Rule for the generator |
|---|---|
| Era | Each seed is modern, heritage or street. It sets the ranges below and the mix of materials. |
| Width | Modern 12 to 15 m, heritage 9.5 to 12 m, street 8.5 to 12 m with sudden changes at blocks. Change at most 1 m in 20 m elsewhere. |
| Start straight | Grid 15 m wide to the exit of the first corner. Line at least 250 m before the first corner. Grade at most 2 %. [FIA Appendix O from memory, not verified] |
| Crossfall and crown | §7. Tilt toward the lower side of the land. Transitions at least 40 m. |
| Kerbs per corner | Entry outside: flat. Apex: teeth, taller the slower the corner, sausage behind it only below 110 km/h. Exit outside: sunk rumble strip 1.5 to 2.5 m, then 1 to 2 m of artificial turf. Corners above 200 km/h: flat kerbs only. |
| Run-off per corner | Depth from the speed at the point where a car would leave: modern circuits pave slow corners and chicanes and put gravel outside fast corners, with a 2 m gravel strip behind the exit kerb. Heritage: grass, then gravel. Street: the wall. Sand replaces gravel in the desert. |
| Track limit | Written per sample (§5). |
| History | One to three resurfaced stretches of a different age. Patches at slow apexes. Concrete at the grid boxes and the pit lane. On heritage seeds a disused link of old asphalt. On street seeds markings, drain covers and concrete at junctions. |
| Landscape fit | Score the earth moved per kilometre and prefer the lap that follows the land. |

**Scoring.** `circuit_quality.py` keeps its fun score and gains a realism score, 0 to 100. A circuit is picked by fun among those with realism of 70 or more.

| Part of realism | Measure |
|---|---|
| Rules | Width range and rate of change, grid and first corner, grades, vertical curves, crossfall between 1.5 and 3 % on straights, bank at most 10 % except one named corner |
| Drainage | Share of road with less than 0.5 % of slope in every direction. A little is character, much is a fault |
| Safety | For each corner: run-off depth and material against the depth needed from the speed there |
| Warning | No place where the racing line comes within 1 m of grass, gravel or a wall without a warning strip |
| Kerbs and surfaces | Every braking corner has an apex kerb, no band narrower than 30 cm, no kerb longer than 120 m, one to four asphalt ages |
| Land | Earth moved per kilometre, height of cuttings and banks |
| Driven check | One guided lap in the kernel on the finished file: no wheel leaves the ground on the line, load swing under a limit, and a line that uses the run-off is not quicker |

## 13. Measured costs

Throwaway code in a copy of the kernel outside the repository, same compiler flags. The unchanged copy rebuilt to the shipped file (sha256 d26622ba). Each variant drove the same closed-loop lap, then its inputs were replayed and timed, best of nine.

| Trial | Step | Against today | Same path as today |
|---|---|---|---|
| Today's kernel | 6.90 µs dry, 7.06 wet | | |
| Profile code moved into its own function | 6.92 | +0.3 % | yes, same state hash |
| Outer footprint points reuse the centre's search | 5.62 | −18.5 % | no, by rounding |
| Footprint only near edges, centre point alone on plain asphalt | 3.84 | −44.4 % | no, by rounding |
| Surface map, state grid, digging force, sweep of 4 rows per step | 7.21 | +4.5 % | yes |
| The same with a sweep of 16 rows | 7.62 | +10.5 % | yes |
| Tyre: three zones, four layers, pressure, graining, blistering, at 1,600 Hz | 7.46 | +8.2 % | yes |
| The same once per step (400 Hz) | 7.09 | +2.8 % | yes |
| Brush model three times per tyre, on top | | +10 to +13 % | no |
| **Plan: light footprint, surface map, sweep of 4 rows, slow tyre states once per step** | **4.37 dry, 4.38 wet** | **−37 %** | no |

- The reviewer's re-timing through the queue on a busy PC: light footprint −45 %, whole plan −48 % dry and −37 % wet, surface map +5 %, same hashes where claimed.
- **Not measured by anyone:** cost on kerbs and verges where the footprint runs in full, the feature list, the kerb profiles, the outer ground grid, the water law, wind. The trial drove the centre line at 79 km/h over a fifth of a lap. Package 0 adds `tools/step-cost.mjs` with a lap that rides the kerbs and a lap in the wet, and every package reports its cost with it.
- The tyre bench costs nothing in the kernel.

**Package 0, measured on 30 December** with `tools/step-cost.mjs`: the referee's `sim_replay` over whole stored laps of rot-916939, best of nine, the PC reserved through the queue. Three passes, new kernel (d7240349, the first build of package 0) against the one before (d26622ba), microseconds per step:

| Lap | Old kernel | New kernel, three passes |
|---|---|---|
| Dry, guide line (39,059 ticks) | 7.21 to 7.37 | −0.1 %, −0.8 %, +0.7 % |
| Wet, guide line (51,633 ticks) | 7.36 to 7.44 | +1.3 %, −0.5 %, +1.0 % |
| Over the kerbs (38,578 ticks, a tyre on a kerb in 10 % of them, on grass in 4 %) | 7.35 to 7.49 | +1.2 %, +0.1 %, +0.4 % |
| The same three as version 3 with live controls | | +0.4 %, +1.9 %, +0.7 % (one pass) |

- The passes differ from each other by as much as the kernels do: the gate costs nothing that this method can see, and its limit of 2 % is as fine as the method gets. A run that had to settle less than 1 % would need many more repeats.
- **After the repair** (kernel e6f79146 against d26622ba, same method, PC reserved, two passes): dry −1.4 % and +1.0 %, wet −2.1 % and +0.8 %, kerbs −2.3 % and +2.1 %; as version 3 with live controls, one pass: +1.0 %, +1.2 %, +0.6 %. Same end states. The two passes lie 2 to 4 points apart on the same pair of kernels, so this day's noise is larger than the 2 % limit and the kerb figure of +2.1 % in one pass says nothing against the −2.3 % in the other. The repair moved one comparison in front of four additions; nothing in it can cost time on an old track.
- **Kerbs and water are cheap today**: 1 to 2 % above the dry lap. A lap spent on grass (gp-rough, 81 % of ticks) costs 5.9 µs, less than the road.
- The dry figure is 7.2 to 7.4 µs here against 6.90 in the table above: another day, whole laps and the world's colliders registered.
- Still not measured by anyone: the feature list, the kerb profiles, the water law, wind, and the plan's footprint saving away from the centre line.

**Package 1, measured on 30 December** with the new `tools/surface-cost.mjs`, the PC reserved through the queue, best of nine, one pass. An older kernel cannot drive a version 3 circuit and the stored laps leave the road when the road changes, so the tool drives the guide's own three laps on the version 3 twin of rot-916939 and replays them with `sim_replay`. Microseconds per step:

| Lap | New kernel (d9061ec5) on version 3 with its map | New kernel on the stored version 2 lap | Kernel of 29 December (d26622ba) on the same | Map against the old kernel |
|---|---|---|---|---|
| Dry, guide line (39,044 ticks) | 7.44 | 7.22 | 7.26 | +2.5 % |
| Wet, guide line (51,603 ticks) | 7.63 | 7.43 | 7.39 | +3.3 % |
| Wide line (38,606 ticks; a tyre on a kerb in 7.8 % of them, on turf 7.5 %, paint 6.7 %, soil 1.7 %, concrete 1.3 %) | 7.87 | 7.50 | 7.47 | +5.3 % |

- **After the repair of package 1** (kernel 226ce214, the same tool, PC reserved): dry 7.45 / 7.26 / 7.18, map against the old kernel +3.8 %; wet 7.61 / 7.36 / 7.26, +4.9 %; wide line 7.59 / 7.41 / 7.33, +3.5 %. On old tracks +1.1, +1.4 and +1.1 % against the old kernel. A pass an hour earlier, on a build that differed in one condition, gave +2.8, +5.9 and +4.3 % for the map and +1.0, +3.0 and +1.4 % on old tracks. The repair adds one test per wheel and sub-step on a surface track and nothing to the code an old track runs, so the differences between passes are the noise of the method.
- The budget is +15 %. On old tracks the new kernel is within 0.6 % of the old one in this pass (−0.6, +0.5, +0.4 %), inside the 2 to 4 points of noise that package 0 found; the limit of 2 % is again neither confirmed nor broken by a single pass.
- The map costs 2.5 to 5.9 % as built, over three passes: the band search and the grip rule once per wheel and tick, on top of the footprint code of version 2, which still runs in full for the height. The plan's saving from a lighter footprint is not taken yet.
- The outer ground grid is in these figures only as far as these laps touch it, which is not at all on the guide's lines. Its cost for a car that is off the corridor (four cells and a blend per wheel) is not measured.

**Package 2, measured on 30 December** with `tools/surface-cost.mjs --car2` (the guide's own three laps on the version 3 twin of rot-916939 with the map, the controls and the car bit, replayed with `sim_replay`), the PC reserved through the queue, best of nine, one pass each. Kernel `f7067da4`. Microseconds per step:

| Lap | Version 3 with the map and the car | Version 3 with the map alone | The stored version 2 lap in this kernel | The same in kernel `226ce214` (package 1) | The same in kernel `d26622ba` (29 December) |
|---|---|---|---|---|---|
| Dry, guide line | 7.64 | 7.56 | 7.36 and 7.31 | 7.32 | 7.34 |
| Wet, guide line | 7.74 | 7.71 | 7.41 and 7.50 | 7.42 | 7.45 |
| Wide line over the kerbs | 7.71 | 7.70 | 7.48 and 7.52 | 7.41 | 7.34 |

- **The car costs 0.1 to 1.1 %** on top of the map (two passes of the tool, one with and one without the car bit, about a minute apart): a table look-up, a few multiplications per tick and one call per sub-step. That is inside the noise of the method.
- Map and car together are 4.1 to 4.3 % above the kernel of package 1 on its version 2 lap, and 3.9 to 5.0 % above the kernel of 29 December. The budget is +15 %.
- **Old tracks**: +0.5, −0.1 and +0.9 % against the kernel of package 1 in the first pass; against the kernel of 29 December −0.4, +0.7 and +2.5 % in the second. The +2.5 % on the kerbs is inside the 2 to 4 points by which passes differ here (package 0 found the same), and the code a version 1 or 2 track runs gained about a dozen comparisons of the feature word per tick and nothing else. The limit of 2 % is again neither confirmed nor broken.
- Not measured: the cost in a browser, and of `test_car2` itself (18 s).
- **After the repair** (kernel `24fd6c1e`, the same tool, PC reserved, best of nine, two passes): version 3 with the map and the car 7.54 and 7.56 dry, 7.78 and 7.79 wet, 7.75 and 7.76 over the kerbs. Against the kernel before the repair on its version 2 lap (7.26, 7.28, 7.38) that is +3.9, +7.0 and +5.0 %; against the kernel of package 1 (7.16, 7.28, 7.34) +5.6, +7.0 and +5.8 %. The budget is +15 %. The repair added a filter, two multiplications and one more table look-up per tick. Old tracks in the new kernel: 7.28, 7.42, 7.43 and 7.29, 7.39, 7.48, which is +0.3, +1.9 and +0.7 % against the kernel before the repair and +1.8, +1.5 and +1.9 % against package 1. Inside 2 % in both passes, and still inside the scatter of the method. `test_car2` now runs for 40 s.

**Package 3, measured on 30 December** with `tools/surface-cost.mjs --tyre2` (the guide's own three laps on the version 3 twin of rot-916939 with map, controls, car and tyre, replayed with `sim_replay`), the PC to itself through the queue, best of nine, **one pass**. Kernel `2cf54ccd` against `24fd6c1e` (package 2). Microseconds per step:

| Lap | Version 3 with map, car and tyre | The stored version 2 lap in this kernel | The same in kernel `24fd6c1e` |
|---|---|---|---|
| Dry, guide line | 7.74 | 7.44 | 7.29 |
| Wet, guide line | 7.96 | 7.51 | 7.45 |
| Wide line over the kerbs | 7.91 | 7.57 | 7.40 |

- **Map, car and tyre together are 6.2, 6.9 and 7.0 % above the kernel of package 2 on its version 2 lap.** Package 2 measured 3.9, 7.0 and 5.0 % for map and car on another pass, so the tyre costs somewhere between nothing and 2 %: its slow states run once per tick and the old thermal step is skipped in their place. The tyre alone was not separated in one pass. The budget is +15 %.
- **Old tracks: +2.1, +0.8 and +2.3 % against the kernel of package 2 in this one pass.** Two of the three are above the limit of 2 % by less than the 2 to 4 points by which passes differ here. The code a version 1 or 2 track runs gained a test of one flag in about ten places per wheel and sub-step and a fourth-wheel loop that copies the fixed radius; nothing else. The limit is again neither confirmed nor broken, and this time the single figure leans the wrong way: a second and third pass would be worth their minute.
- Not measured: a browser; the referee's own replay; `test_tyre2` (about a second) and the stint tool are not part of any budget.
- **After the repair of package 3** (kernel `039e6be7`, the same tool, the PC reserved through the queue, best of nine, two passes about a quarter of an hour apart, on a day when many other jobs waited for the PC). Microseconds per step, dry / wet / kerbs:

| Pass | Version 3 with map, car and tyre | The stored version 2 lap in this kernel | The same in kernel `24fd6c1e` |
|---|---|---|---|
| 1 | 8.40 / 8.44 / 9.26 | 7.74 / 8.42 / 8.67 | 8.23 / 8.66 / 8.59 |
| 2 | 8.10 / 8.62 / 8.27 | 7.68 / 7.91 / 8.01 | 7.45 / 7.51 / 7.56 |

  With the features on, against the kernel of package 2 on its version 2 lap: +2.1, −2.6 and +7.8 % in the first pass, +8.8, +14.8 and +9.4 % in the second; the budget is +15 %. Old tracks: −6.0, −2.8 and +0.9 % in the first pass, +3.1, +5.3 and +6.0 % in the second, against a limit of 2 %. **The two passes differ by up to 9 points for the same code, and the same kernel on the same lap differs by up to 15 % between them, so this measurement settles nothing today.** What is known without it: the repair added no work to a version 1 or 2 track (its three changes sit behind bit 3 or in the pit service), and on a track with the tyre it added three multiplications per wheel and tick. The reviewer's two passes on the first build gave about zero for old tracks and +1.5 to +10.8 % with the features. A pass on a quiet PC is still owed before release.

**Package 3b, measured on 30 December** with `tools/surface-cost.mjs --tyre2`, the PC reserved through the queue, best of nine, three passes. The first pass ran while a test harness of this package was still compiling and is left out. The second is against kernel `24fd6c1e` (package 2), the third against `039e6be7` (package 3 as repaired). Every kernel ran about a fifth slower this afternoon than in the morning (9.0 against 7.3 to 7.7 µs on a version 2 lap): many jobs shared the PC all day, and something outside the queue was busy. Kernel `10cd1d32`. Microseconds per step, dry / wet / kerbs:

| Pass | Version 3 with map, car and tyre | The stored version 2 lap in this kernel | The same in the older kernel |
|---|---|---|---|
| 2, against `24fd6c1e` | 9.61 / 9.88 / 9.86 | 9.06 / 9.54 / 9.33 | 9.08 / 9.35 / 7.83 |
| 3, against `039e6be7` | 9.34 / 9.86 / 9.74 | 9.00 / 9.13 / 9.01 | 9.64 / 9.07 / 8.86 |

- **With the features on** the kernel is 6.1, 3.6 and 5.7 % above its own version 2 lap in pass 2 and 3.8, 8.0 and 8.1 % in pass 3. That comparison is the steadiest one here, because both figures are from one kernel in one pass. Against the older kernels' version 2 laps: +5.9, +5.6 and +25.9 % in pass 2, −3.1, +8.8 and +10.0 % in pass 3. The +25.9 % rests on one figure, 7.83 µs for the older kernel over the kerbs, which is 14 % below that kernel's own dry lap a minute earlier; over the kerbs every kernel has always cost 1 to 2 % more than dry. The budget is +15 %.
- **What package 3b adds per step, by reading:** on a track with the tyre, one multiplication of the leak per wheel and tick when a tyre leaks, a handful of multiplications for the flat tyre's terms once per wheel and tick, two for the brake torque; on a track with the map, the skim and the floor (a dozen operations) per wheel and tick on ground that digs and nothing elsewhere, and one test for paint. It took nothing away.
- **Old tracks:** −0.2, +2.0 and +19.2 % against `24fd6c1e` in pass 2 (the last figure is the same outlier), −6.6, +0.7 and +1.7 % against `039e6be7` in pass 3. The code a version 1 or 2 track runs gained one test of the feature word per tick (the brake torque) and one per sub-step (the rear hold), and nothing else. The limit of 2 % is again neither confirmed nor broken: the same kernel differs by more than that between two passes. A pass on a quiet PC is still owed before release, as after package 3.
- Not measured: a browser; `test_tyre2_car` now runs for about 6 s and the three parts of `test_surface` for 20 to 30 s each.

## 14. Packages, in build order

New code goes into new files. Package 0 puts every call into `vehicle.c`, `road.c` and `sim.c` once.

| # | Package | The driver notices | Files | Needs | Check, with pass limits | Risk |
|---|---|---|---|---|---|---|
| B | Tyre bench | Nothing. Everything after it can be trusted | `physics/tests/tyre_bench.c`, a `SIM_BENCH` entry in `vehicle.c`, `tests/bench-golden.json`, `tools/bench-diff.mjs`, `physics/CMakeLists.txt`, TIRE-MODEL | none | Rows B1 to B7, B9 to B12 and B15 run on today's tyre; rows that need later packages report "not yet". Repeat run identical. Shipped kernel file keeps sha256 d26622ba. B3 gives 4,703 N within 0.5 %. B5 gives locked over peak of 0.60 to 0.72 | low |
| 0 | Gate and seams, live controls, lap log 3 — **built 30 December**, results below the table | Nothing on today's circuits. On a version 3 circuit with the controls bit: brake balance and differential from the wheel | `sim.c` (version 3, chunk walk, rejoin copy, hash), `road.c`, `road.h`, `vehicle.c` (calls only), `gen3.h`, `car2.c` (controls built, the rest a stub), stubs `surface.c`, `tyre2.c`, `roadstate.c`, `grip_combine.c` (the rule of §2, built), `tests/test_gen3_gate.c`, `tools/golden-laps.mjs`, `tools/step-cost.mjs`, `worker/public/js/car-setup.js`, `lap.js`, `sim.js`, `pace.js`, `worker/src/protocol.ts`, `replay.ts`, `tools/validate_pending.mjs`, CONTRACTS §1 to §3 and §8 | B | Smoke hashes of versions 1 and 2, dry and wet, equal today's. 20 stored laps on `gp`, `club` and four rotation circuits replay to the same state every 400 ticks. Version 3 with all bits off equals its version 2 twin tick for tick. Step cost on old tracks within 2 %. Worst case of the grip rule at least 0.64. Bench golden unchanged | low |
| 1 | Surface map, materials, track limit — **built 30 December**, results below the table | Gravel, sand, dirt, turf and paved run-off drive differently and sound right. Cutting across run-off does not pay | `trackgen/surface_map.py`, `pack_track.py`, one call in `circuit_build.py`, `surface.c`, `materials.inc`, `tests/test_surface.c`, `worker/public/js/surface-map.js`, `tools/surface-agree.mjs`, `tools/tyre-surface-check.mjs`, ROAD-SURFACE | 0 | First: agreement run with 30 m bands on four rotation circuits decides the band depth. Coasting with four wheels in gravel: 0.70 g within 0.07 at 150 km/h and 0.38 g within 0.05 at 10 km/h; every other material within 10 % of its own figure in g. Braking in gravel below 80 % of asphalt at every 20 km/h. Two wheels on it: full lock holds the car up to 150 km/h. Out of gravel from rest in under 6 s. Under full and half throttle at 80, 120, 150 and 200 km/h a car in gravel or sand loses at least 0.10 g, and more than on grass (added after the review). Run-off gives nothing: every material beside the road corners below the road at 120 and 60 km/h, drives no better and drags no less, on a fixed test in the kernel (this replaces the first wording, a guide lap allowed onto abrasive and paved run-off is not quicker than the lap inside the limit, which cannot pass or fail: a wider line is quicker on any ground, and the guide scatters by 0.2 s). All four wheels beyond the limit line of their own side voids the lap. Shoulder and outer ground behave as the table says. Picture agrees at 99 %, pit lane counted. Hash equal between Node and one browser engine | medium |
| 2 | Car: energy rule, brake migration, effect of the migration, recovery and deployment controls (§11a), 12,000 rpm on the displays, heave element — **built 30 December**, results below the table | Straights feel right without a button, and the battery lasts the lap. Rears can lock. Three more settings on the wheel do something. Rev counter reads like the real cars. The car rides lower at speed | `car2.c` (`car2_brake_split`, `car2_rear_hold`, `car2_motor` are called behind feature bit 2 and empty), `tools/energy-balance.mjs` (new), `tools/full-gears.mjs`, `tools/brake-envelope.mjs`, `worker/public/js/car-data.js`, `input.js`, `guide-lap.js`, `club-driver.js`, `tools/house_laps.mjs` (house laps driven again), DRIVETRAIN, FORMULA-26 | 0 | Guide car on `gp` and rot-916939, no button: store at the end of lap 3 equals the end of lap 2 within 2 % of capacity, and never falls below 5 %. One lap from a full store on `gp` receives at least 85 % of the map. Full throttle from a full store: within 0.08 g of the real medians in each band from 150 to 275 km/h. With the button: within 0.10 g of the 90th percentile at 200 to 225 km/h and not below it above (no target below 200 km/h: the samples are few and the axle torque limit of 4,350 Nm holds the car there). Top speed with button and open wing 335 to 345 km/h. Keyboard throttle held through a 60 m corner exit: no spin. Fronts lock first at stock balance at every 20 km/h from 280 to 40, at each wing setting; one step rearward still fronts first, two steps rears first somewhere. Releasing the pedal in a turn recovers the car within 0.5 s. Shift lights at 11,100 to 11,600 shown | medium |
| 3 | Tyre A: pressure, patch, zones, layers, growth, compounds, the two pressure bytes of lap log 3 — **built 30 December**, results below the table; the first check of this row (peak within 1 % of 4,703 N, load law untouched) is replaced, §8 | Pressures in the setup that are a real trade. Warm-up over the first laps. Tyres that go off when overdriven | `tyre2.c`, `compounds.inc`, `tests/test_tyre2.c`, `tools/tyre-stint.mjs`, `worker/public/js/car-setup.js` (`LIMITS3`), `car2.c` (`car2_setup`), CONTRACTS §3, TIRE-MODEL | 0, B | Bench at nominal and 85 °C: peak within 1 % of 4,703 N, angle within 0.3°, trail within 1 mm; B3 at six loads unchanged (the load law is untouched). Pressure rise 1.50 bar from 70 to 100 °C: +0.22 bar within 0.01. Grip 0.6 to 1.2 % per 0.2 bar. Zone time constant 1.5 to 4 s. **Three-minute run from the starting temperatures on `gp`:** no temperature runs away, pressure rise 0.10 to 0.30 bar, quickest pressure inside the range and not at its lower end. Practice, 12 laps: temperatures settle within 3 laps; soft beats medium by 0.4 to 0.8 % on lap 1. Referee accepts a version 3 log and still rejects a non-zero reserved byte. All balance and limits tests pass on a version 3 twin | high |
| 3b | Data of the five questions, part one (`TYRE-DATA.md`): gravel and sand, painted lines, the pressure as a rule with its level, a puncture, C1 to C5 with three per circuit, brake torque, the minor findings left from package 3 — **built 30 December**, results below the table | A bed that slows a car as measured beds do; sand that is gentler than gravel; a damp street line that is slippery; pressures that start at the circuit's minimum; a tyre that goes down and can be driven home; a circuit's own three compounds; a brake pedal that can lock the wheels | `materials.inc`, `surface.c`, `tyre2.c`, `compounds.inc`, `vehicle.c`, `sim.c`, `car2_brake2.inc`, `trackgen/surface_map.py`, `car-setup.js`, `brake-reference.js`, `sim.js`, the three test programs, `tools/tyre-stint.mjs`, `tools/tyre-sweep.mjs` | 1, 2, 3 | Rolling freely in gravel 0.27 to 0.33 g and in sand 0.16 to 0.20 g at 20 to 60 km/h; sand below gravel at every speed; brakes on in gravel 0.75 to 0.95 g at 60 km/h; a car under power still loses speed in both; no sudden spin with two wheels in a bed. Plain road paint 0.53 of wet asphalt. The lowest allowed pressure quickest for one lap, not for a long hot stint. A slow puncture that can be felt and driven home. Each softer compound quicker for one lap by the steps of the data. A full pedal 4 to 4.5 g at 280 km/h, locking lower down. Old tracks bit for bit | low |
| 4 | Kerbs and relief | Four kinds of kerb, smooth new tarmac, rough old tarmac, concrete joints, street bumps | `surface_relief.c`, `trackgen/surface_relief.py`, `tests/test_relief.c`, generated `kerb-profiles.json` | 1 | Each kerb with two wheels at 60, 120 and 200 km/h: load never reaches the 20 kN clamp, no wheel in the air longer than 0.15 s except on the sausage, the car leaves the sausage straight at 100 km/h. Plain asphalt of any age at 200 km/h: load ripple under 6 %. Step cost on a lap that rides every kerb within the budget | medium |
| 5 | Tracks | Circuits of three eras, kerbs and run-off that fit each corner, patches and resurfaced stretches, a proper grid | `circuit_designer.py`, `terrain.py`, `trackgen/corner_surfaces.py`, `circuit_quality.py`, `test_quality.py`, `test_designer.py`, TRACK-TEST | 1, and 4 for kerb kinds | 60 seeds: at least 80 % reach realism 70, mean fun score falls by no more than 2 points, every rule of §12 holds, the guided lap passes. Mean width of the three eras differs by at least 1.5 m. Time to generate within +25 % | medium |
| 6 | Road state: rubber, loose, fine, debris, pickup | Off line is slippery and dirties the tyres, a green track is slower, your own dirt waits for you next lap | `roadstate.c`, `tests/test_roadstate.c`, `surface-map.js` (state texture), `tools/tyre-surface-check.mjs`, replay record of road passes | 1 | Paired check: a force difference where the tyre is dirty, none where it is clean. Marbles and a dirty tyre together cost no more than the larger of the two. Guide car, green against rubbered: 1 to 2.5 % of lap time. 200 m off line, then back: full grip within 300 to 500 m. Reset restores the grid. A local race replay with road passes reaches the same `sim_road_hash`. Hash equal between Node and one browser engine | medium |
| 7 | Tyre B: wear by zone, graining, blistering, flat spots | Stints: tyres that grain when pushed cold, blister when cooked, wear on the loaded shoulder | `tyre2_life.c`, `tests/test_tyre2_life.c`, `tools/tyre-stint.mjs`, TYRE-HISTORY | 3, and 1 for abrasion | 15 laps: soft and hard cross over between lap 4 and lap 10. Wear per lap 2 to 8 % of the tread on the medium. Two pushed laps on cold tyres grain them, three normal laps clean them. Cold and grained together cost no more than the temperature curve alone. With wear off the state hash equals package 3 | medium |
| 8 | Water and rain tyres | Puddles where the road is flat, a drying line, aquaplaning, two rain tyres | `roadstate_water.c`, two rows in `compounds.inc`, `tests/test_water.c`, ROAD-SURFACE | 6, 3 | Steady rain reaches steady depth in 60 to 120 s. Puddles sit in the 20 flattest cells the generator names. A dry line appears where the guide car drives. Aquaplaning speed at +0.2 and −0.2 bar differs by 13 % within 3 points. Same speed and depth on version 2 and 3 at 100 km/h in a 1 mm film: grip within 3 %, so nothing is counted twice. Slick, intermediate and rain tyre each quickest in its own range of depth | high |
| 9 | Weather timeline, wind, changeovers, reactions | Showers that come and go, a road that cools under cloud, head and tail wind, rivals and engineer who react | `weather.c` (timeline, road temperature, wind in the aero), `worker/public/js/weather-timeline.js`, `club-driver.js`, engineer and race-control scripts, `tests/test_weather.c`, `tools/changeover.mjs` | 8, and the looks lane's sky state | Kernel and sky read the same bytes: a test fails if rain, cloud or wind differ at any of 100 times. Same seed twice: same hash. **Dry to wet:** 3 dry laps, then 20 mm/h; slick lap time rises each lap; intermediates become quicker within 2 to 4 laps; rivals change within one lap of that. **Wet to dry:** rain stops; a dry line within 3 to 6 laps; intermediates run above their window within 2 laps on the dry line; slicks quicker from then on. 5 m/s headwind at 300 km/h: downforce +12 % within 1 point. Ranked track files carry no weather, and the referee refuses a log that sets one | high |

**Package 0 as built (30 December).**

| Check of the plan | Result |
|---|---|
| Smoke hashes of versions 1 and 2, dry and wet | equal: `c5a3a57b65af8dd4` dry and `2e7e76374110a4cf` wet in both kernels (`physics/tests/wasm_smoke.mjs`, the old kernel through `SIM_WASM`) |
| 20 stored laps replay to the same state every 400 ticks | 21 of 21, 790,630 ticks: `gp` (5 runs), `club` (3), rot-916936 to 916938 (3 each), rot-916939 (4). Twelve are complete guide laps dry and wet, one a quick lap, one rides the kerbs, seven wander off the road with a setup, the battery and the handbrake and end in the scenery. Compared: the state hash and a second hash over battery, temperatures, loads, wear, engine speed and gear. Recorded with the kernel of 29 December, `tools/golden-laps.mjs check` |
| Version 3 with all bits off equals its version 2 twin tick for tick | 8,000 scripted ticks with launch, weave, boost, wing, braking, grass and handbrake, every tick's hash equal, with control commands in the flags (`tests/test_gen3_gate.c`). And the 21 stored runs again with each circuit marked version 3: the same states (`golden-laps.mjs check --as-v3`) |
| Step cost on old tracks within 2 % | −0.8 to +1.3 % over three passes of three laps, inside the noise of the method (§13) |
| Worst case of the grip rule at least 0.64 | 0.648 for the case the plan stated. With the green track and the pressure term the product would be 0.603, so the rule now has a floor of 0.64 (§2) |
| Bench golden unchanged | 901 rows unmoved, 5 rows B17 added (two of them moved on purpose by the repair, §4) |
| Old native tests | all pass unchanged, except that `test_track_v2` now expects version 4, not 3, to be refused |
| Worker tests | 282 test files with 4,255 tests pass in six shards, and the two new files after them, with the new kernel committed as `assets/practice/ar01.wasm` (CI compares that file with the build). The stock lap corpus became version 5: same laps, ticks and final states, new kernel hash; its cases C4 and C8 were not run |

What the gate test also holds: the loader refuses a cut chunk, a second surface chunk, an unknown format, an unknown feature bit and a bit whose package is not built; each control moves one step per command and stops at its limit; reset, rejoin, the twelve setup bytes; a balance set from the wheel before braking is bit for bit the car with that balance set in the garage; stepping and `sim_replay` agree with commands in the log. 62 checks in the first build, 77 after the repair (a command held across a rejoin, every control in the tick of its command, rubber at five levels dry and wet, wetness as a share).

**Repair after the independent review (30 December).** Seven findings, all confirmed. (1) The browser's lap store could not read lap log version 3: `lap-store.js` took the tail as 16 bytes for version 2 and 12 for everything else, so a version 3 lap was neither kept as best lap nor used as a ghost nor held in the outbox. Its tail is now 12 bytes plus the setup of the log's version and unknown versions are refused; tested as a round trip of all three versions and through `buildTrace`, `PaceBook` and the outbox. (2) and (3) the grip rule on a wet cell, §2. (4) the exponent of pressure and peak grip, §3. (5) and (6) the tick of a command and a command held across a rejoin, §11a. (7) a comment in the bench promised a force check that does not exist. Findings 2, 3, 5 and 6 changed kernel sources, so the kernel in the repository is now `e6f79146`; the practice build, the car table and the stock corpus follow it. The 21 stored runs replay in it to the same states, as version 2 and as version 3 without features.

**Package 1 as built (30 December).** Kernel `226ce214` after the repair below (`d9061ec5` before it). Files: `physics/src/surface.c`, `materials.inc`, `grip_combine.c` (the two seams), `road.c` (two helpers for the driven line and the water film), `vehicle.c` and `sim.c` (calls and the loader), `physics/tests/test_surface.c` and `materials_dump.c`, `trackgen/surface_map.py` and `test_surface_map.py`, `pack_track.py`, one call in `circuit_build.py`, `worker/public/js/surface-map.js` and `materials.js`, `track.js` and `world-colliders.js` (version 3 is read), `tools/surface-agree.mjs`, `surface-cost.mjs`, `runoff-lap.mjs`, `v3-twin.mjs`, `tools/fixtures/surface/`, `worker/test/surface-map.test.js`, CONTRACTS §1.1 and §8, ROAD-SURFACE §6c. `tools/tyre-surface-check.mjs` was not touched.

| Check of the plan | Result |
|---|---|
| First: agreement run with 30 m bands on four rotation circuits decides the band depth | Done, §5: no fold at 8 m, 0.5 to 0.7 % of the station sides at 15 m, 3.9 to 9.5 % at 30 m. Bands end at the shoulder, 8 m |
| Coasting with four wheels in gravel: 0.70 g within 0.07 at 150 km/h, 0.38 g within 0.05 at 10 km/h | 0.726 g and 0.357 g |
| Every other material within 10 % of its own figure in g | All sixteen, at 150, 60 and 10 km/h. The largest gaps are at 60 km/h: grass 0.310 against 0.338, soil 0.230 against 0.251, gravel 0.461 against 0.499, 8 % under their figures (the engine brakes the rear wheels, and a braked wheel ploughs less). The car now comes onto the ground further above the speed of the measurement, which moved the figures at 60 km/h |
| Braking in gravel below 80 % of asphalt at every 20 km/h | 64 to 80 % from 20 to 200 km/h, 79.8 % at 160. Only after the furrow rule of §6; not tried above 200 km/h, the test pad is too short |
| Two wheels on it: full lock holds the car up to 150 km/h | Coasting: held with 1 to 2 % of the lock at 50, 100 and 150 km/h. At full throttle: 36 % of the lock and 8.9° from 80 km/h, 4 % and 0.8° from 160 km/h (§6) |
| Out of gravel from rest in under 6 s | 4.2 s, 2.6 s and 4.1 s at a third, half and all of the throttle |
| Under power a bed slows the car (added after the review) | Gravel loses 0.19 to 0.41 g and sand 0.37 to 0.58 g at full and half throttle from 80 to 200 km/h, where the first build gained up to 0.57 g. More than grass everywhere but at 200 km/h with half the throttle (§6) |
| Run-off gives nothing (kernel test; the check as reworded) | Every material beside the road corners below it (run-off 97 and 97 % at 120 and 60 km/h, abrasive 93 and 98 %, turf 84 and 85 %), drives no better and drags no less |
| The first wording: guide lap allowed onto abrasive and paved run-off is not quicker than the lap inside the limit | **Does not hold, and cannot be a check.** Kept as a measurement. `tools/runoff-lap.mjs`, the guide at 11 to 12 m/s² (at its usual 0.84 g it never asks the ground for grip): on gp a lap whose line runs 1 m beyond the edge is 0.38 to 0.44 s quicker than the lap to the edge on asphalt, paved or abrasive ground, on club 0.16 to 0.34 s; the kernel voids every one of them by the track limit. Against asphalt in the same place paved run-off costs 0.01 to 0.09 s and the abrasive strip 0.05 to 0.18 s. On rot-916939 (10 m/s², harder and the guide leaves the road) the laps differ by 0.2 s either way and none is voided, because the wide line there is over kerbs, and two wheels behind a kerb are legal. A closed-loop guide scatters by about 0.2 s, so this tool cannot rank grounds more finely. What keeps run-off from paying is the limit line, not the ground; with paved run-off directly behind an exit kerb two wheels on it would be legal and about as quick as asphalt. Package 5 must keep turf or soil behind exit kerbs, and package 6 adds the dirt |
| All four wheels beyond the limit line voids the lap | Yes, on both sides; two wheels over the line do nothing; the same place on a file with a wider limit is legal (`test_surface.c`). With a limit 7 m to the left and 10 m to the right, 8.5 m out is void on the left and legal on the right, 11.5 m is void on both (added after the review; swapping the sides in the kernel now fails the test). In the game: a car driven off the club twin is flagged (`surface-map.test.js`) |
| Picture agrees at 99 % | 99.06 to 99.54 % on six circuits against the rules of the picture with the pit lane counted, 99.86 to 100.00 % without it, §5. Not a comparison of pixels, and the looks lane does not draw from the map yet |
| Hash equal between Node and one browser engine | **Equal in two.** `tools/browser-agree.mjs`: the rough stored runs on the version 3 twins of club and rot-916939, dry and wet, give the same state hash every 400 ticks over 127,834 ticks under Node, in headless Firefox 162 (SpiderMonkey) and in headless WebKit 27.2 (JavaScriptCore); no window, no server, the Playwright package of another checkout. The native build (gcc, x64) agrees with them as well (`tools/native-agree.mjs`). Chromium shares Node's engine and was not run. The game itself was not opened in a browser |
| Old tracks bit for bit | The 21 stored runs replay to the same states as version 2 and as version 3 without features (790,630 ticks); smoke hash `c5a3a57b65af8dd4`; all 923 bench rows unmoved; the twelve laps of the stock corpus, **C4 and C8 included**, end on their tick counts and hashes in the new kernel |
| A version 3 circuit through generator, game and referee | `pack_track.py` writes one when asked and `surface_map.py upgrade` makes one of a version 2 file; the generator's bytes for six circuits are stored and tested; `track.js` and `world-colliders.js` read them; the guide's lap on the club twin is replayed by the referee with the world's objects (`replayLap`), and refused on the version 2 file; `tools/track_gate.mjs`, the gate every live circuit passes, passes rot-916939 as version 3 (guide lap 97.6 s) |

The loader refuses: another edition of the table, another format, a weather entry, another number of samples, single things without package 4, an unknown material in a band or a cell, no band, more than sixteen, a band that does not run to the right, bands that end before a track limit, a limit on the centreline, cells under half a metre, a map cut short, and the surface bit without a map. 79 checks in `test_surface.c`.

**Repair after the independent review of package 1 (30 December).** Four findings, all confirmed by my own runs. (1) Major: a car under power gained speed in gravel and sand. Repaired at its cause in `surface.c` and `vehicle.c`, with a new column in the table, a test at four speeds and two throttles, and the coasting, braking, two-wheel and escape checks repeated (§6). (2) The pit lane was missing from the picture the map is compared with; it is counted now and the figures are restated. It is still missing from the map, and §5 says why. (3) The tests could not see a fault on the shoulder, off the corridor or in the side of a limit: a road of normal width with unequal limits is added. Put into the kernel on purpose, version 2's verge drag beside the map now fails three checks and swapped limits one; the two new rules fail two and three checks when taken out. (4) The browser check is run, and the guide-lap check is reworded into one that can fail. The kernel is now `226ce214`; practice build, car table (only its hash line moved) and stock corpus follow.

**What package 1 changed in how today's circuits would drive as version 3** (nobody has driven it by hand):

- The first 1.35 m beyond a plain road edge had the grip of asphalt in version 2. Now 0.30 m of it is paved and the next metre is bare soil (grip 0.65, a little digging), because that is what the picture shows. Two wheels wide costs more than it did.
- Behind a kerb lies artificial turf (0.80), where version 2 had 0.25 m of asphalt grip and then a fade toward grass.
- The white line is 21 cm of paint 13.5 to 34.5 cm inside the edge, where the picture has it; version 2 had it at the edge itself.
- Three lanes of asphalt differ by up to 5.5 % in grip along the lap (new 0.97, bedded in 1.00, coarse 1.025), in the pieces the picture lays.
- Gravel beds outside the four hardest corners are gravel: they slow a car that coasts (0.73 g at 150 km/h), brakes, or keeps the foot down (0.3 to 0.4 g). Off the corridor the ground is grass, or desert soil (0.65) in the Moab landscape, where version 2 had grass everywhere.
- The track limit is the white line where there is no kerb.
- A rubbered line in the wet has 2 % less grip than version 2 gave it: the grip rule turns the rubber gain into a loss there, as the tyre lab found.

**What package 1 left open:**

- Nothing in the game reads the map or `sim_tire_material` yet: picture, sound, dust and force feedback still work out the ground by their own rules. Their agreement with the map is measured, not enforced.
- `sim_tire_buzz` for pads, and the per-tyre outputs loose, fine, water depth, graining, blistering and flat spot that the sound and picture lanes asked for: only the material exists. The others have no state behind them before packages 3, 6, 7 and 8.
- The height of the ground is still version 2's: the crown, today's kerb, the shoulder. The crown and the kind of each kerb are stored in the file and not read (package 4).
- The session values in the file (air, road, rubber, dust) are stored and not read (packages 3, 6, 9).
- Heat of the abrasive strip acts on today's two thermal nodes; package 3 must carry it over to the zones.
- Wet numbers of the materials are estimates on top of today's wet law and were only checked for asphalt (within 3 % of version 2 at 100 km/h), paint (within 6 %) and grass (equal).
- The rivals' simpler car does not know the materials.
- `test_practice.py` fails on this machine before and after this package (club and gp "need regeneration"); it is not in CI.

**Package 2 as built (30 December).** Kernel `f7067da4` in the first build, `24fd6c1e` after the repair below. Feature bit 2 (`SIM_FEATURE_CAR2`) is now accepted by the loader. Files: `physics/src/car2.c` (second half), `car2_brake.inc` (written by a program), `gen3.h`, `vehicle.c` (six calls behind the bit, the store's bookkeeping as a function, four values in the vehicle), `physics/tests/test_car2.c`, `brake_envelope.c`, `car2_pad.h`, `physics/CMakeLists.txt`, `tools/energy-balance.mjs`, `tools/surface-cost.mjs` and `tools/v3-twin.mjs` (the car bit), `worker/public/js/guide-lap.js`, `input.js`, `club-driver.js` (no button by rule on a track with the car), `rev-display.js` with its test, one line each in `app.js` and `sound-setup.js`, DRIVETRAIN §6.9, SUSPENSION §1a, FORMULA-26, CONTRACTS §2, STOCK-AR01. Not touched, against the plan's list: `tools/full-gears.mjs` and `tools/brake-envelope.mjs` (both exist with other purposes; the straight-line and brake checks are in `test_car2.c`, which runs natively in 18 s), `car-data.js` beyond its kernel line, `tools/house_laps.mjs` (today's circuits drive as before).

| Check of the plan | Result |
|---|---|
| Guide car on `gp` and rot-916939, no button: store at the end of lap 3 equals the end of lap 2 within 2 % of capacity | 0.9 % on `gp` (63.8 to 62.9 %), 1.5 % on rot-916939 (59.0 to 57.5 %), with the fade at 70 and 40 % (§11). First build, fade 60 and 30 %: 1.1 and 0.1 %. With the plan's 30 and 5 % it was 12.1 % on `gp` |
| and never falls below 5 % | lowest 54.8 % and 55.3 % |
| One lap from a full store on `gp` receives at least 85 % of the map | 100 % (rot-916939: 100 %) |
| Full throttle from a full store: within 0.08 g of the real medians in each band from 150 to 275 km/h | 1.342, 1.072, 0.779, 0.462, 0.262 g against 1.42, 1.12, 0.78, 0.49, 0.28: the largest gap is 0.078 g, at 150 to 175 km/h. Wing shut. With the wing open, as the real cars run their straights: 1.348, 1.149, 0.877, 0.572, 0.397 g, which is above the medians by up to 0.12 g from 200 km/h |
| With the button: within 0.10 g of the 90th percentile at 200 to 225 km/h | 1.115 g against 1.12 (wing shut) |
| and not below it above | **Only with the wing open, and short by 0.005 g at the top**: 1.020, 0.750, 0.593 and 0.375 g against 0.86, 0.64, 0.50 and 0.38 from 225 to 325 km/h. With the wing shut the car is below the 90th percentile in every band (0.804, 0.627, 0.447, 0.155 g): the button gives what it gives in version 2, and the real cars' best figures are made with the wing open |
| Top speed with button and open wing 335 to 345 km/h | 340.9 km/h (wing shut 327.5; without the button 291.5 and 325.0) |
| Keyboard throttle held through a 60 m corner exit: no spin | 2.2° of body slip at most, 186 km/h after 3 s (the map waits while the wheel is held), the same with the deployment mode at +2. On 40 and 50 m at 0.6 to 1.2 g: 1.9 to 3.0°, but 8.8° on 40 m at 1.2 g; on 30 m 7.6 to 11.0° against 3.6 to 5.5° in version 2 (§11) |
| Fronts lock first at stock balance at every 20 km/h from 280 to 40, at each wing setting | all 91 runs with the gear held and all 91 with the driver shifting down |
| one step rearward still fronts first | all 182 runs |
| two steps rears first somewhere | **replaced** after the review: under a rising pedal none of 182 runs. In stops held at the front limit a rear wheel passes 20 % of slip two steps rearward from 100 km/h dry, three steps rearward from 100 and 70 km/h dry and 100 km/h wet, and never at stock or one step (§11) |
| Releasing the pedal in a turn recovers the car within 0.5 s | body slip rises from 1.0° to 2.0° at 1.75 g (0.8° to 0.9° at 1.3 g) within 0.5 s and no further in 2 s, at every recovery setting; the setting makes no difference there (§11a) |
| Shift lights at 11,100 to 11,600 shown | the lights' thresholds of 6,950 to 7,250 read 11,120 to 11,600 and the limiter 12,000 (`rev-display.test.js`); the readout was not looked at on a screen |
| Ride height (added by the brief): platform sinks 25 to 40 mm from standing to top speed | front 38.0 mm, **rear 62.2 mm** at 280 km/h (§11): the rear is not met and cannot be before the tyre of package 3 |
| Stops at the front limit not longer than version 2, dry and wet, from 200, 150, 100 and 70 km/h (added by the review) | dry 55.5, 36.7, 17.1 and 8.2 m against 57.9, 37.3, 18.7 and 9.7 m; wet 81.4, 52.5, 22.7 and 11.5 m against 88.0, 56.6, 26.7 and 13.3 m. Rear axle within 0.7 points of the map; rear tyres work 70 to 89 % as hard as the front |
| A full pedal clearly longer than the stop at the limit (added by the review) | dry +22 and +27 % from 100 and 70 km/h, **only +3 and +5 % from 150 and 200 km/h**; wet +27 to +57 % |
| Keyboard without ABS: no front wheel locked on a straight (added by the review) | 26.4 m from 100 km/h and 16.4 m from 70, no wheel beyond 20 % of slip (version 2: 27.9 and 17.1 m), `brake-reference.test.js` |
| Old tracks bit for bit | smoke hashes `c5a3a57b65af8dd4` dry and `2e7e76374110a4cf` wet; the 21 stored runs replay to the same states as version 2 and as version 3 without features (790,630 ticks); all 923 bench rows unmoved; the twelve laps of the stock corpus end on their ticks and hashes; the car table is unchanged but for its kernel line. The same after the repair, kernel `24fd6c1e` |

| Hash equal between compilers (not asked by the plan) | the rough stored runs on the twins of club and rot-916939 with the car bit, dry and wet: the native build (gcc, x64) and the wasm kernel under Node give the same state hash every 400 ticks over 127,834 ticks (`tools/native-agree.mjs --car2`). No browser engine was run |
| Referee | the guide's lap on the club twin with the car bit is replayed by `replayLap` with the world's objects and refused on the twin without the bit (`surface-map.test.js`); the guide never presses the button there and the motor pushes in more than 2,000 ticks |
| Worker tests | after the repair: 288 files with 4,349 tests pass in six shards with kernel `24fd6c1e` committed; `tsc --noEmit` exits 0 |
| Old native tests and the bench | 13 programs pass unchanged, 923 bench rows unmoved |

43 checks in `test_car2.c` after the repair (31 in the first build). Also held there: the wings press each axle within 4 % of version 2 from 80 to 280 km/h (measured within 1 %); the map comes in over 0.4 s and is withheld with the wheel turned beyond the rule; part throttle fills the store; above 310 km/h a low store is charged by the engine; an emptied store gets nothing from the map; the same inputs twice give the same state; and on a version 2 pad the rear axle still never locks at any balance.

**What package 2 changed in how a circuit drives with the car bit** (nobody has driven it by hand):

- Full throttle pulls like the real cars' median lap from 150 km/h without any button, waits for the car to straighten out of a corner, and fades as the store falls from 70 to 40 %. The button is for overtaking and empties the store in 11 s.
- The rear brakes work: 33 % of the braking at 80 km/h and 43 % at 280 km/h is done by the rear axle where version 2 gave 25 % at 100 km/h, and nothing stops a rear wheel from locking. The fronts still go first. A good stop is 2 to 15 % shorter than in version 2, more in the wet.
- Lifting slows the car more (0.51 against 0.41 g at 200 km/h) and charges the store.
- The body moves less: 19 mm less sink at 280 km/h, and a third less dive in a hard stop.
- A lap is 0.3 to 0.6 s quicker for the guide on `gp` and rot-916939 once the first lap is over, and 0.26 s slower on `club`.

**What package 2 left open:**

- Nobody has driven it. The assists of keyboard and pad for braking were not looked at; with the rear cap gone they may need the visible rear guard the plan allows.
- Rear ride height (above), and the question whether kerbs are now too harsh (§11).
- The engine sound still follows the kernel's scale.
- The rivals' simpler car (`rival-dynamics.js`) has neither the map nor the new brakes; `club-driver.js` only stops pressing the button.
- Nothing shows the driver the three new settings or what the motor harvests; the interior lane has `Sim.control` and `sim_boost` and no output for the harvest.
- The referee's heuristics do not know that a car now accelerates harder without the boost flag.
- Not run: CMake and clang builds, a browser, `validate_pending.mjs` with a car-bit circuit, the gravel checks of package 1 with the car bit. (Braking distances against version 2 and the wet were run in the repair.)
- The deployment map, the margin, the fade, the three control ranges and the heave rates are estimates or choices set against these checks, not against a recording.

**Repair after the independent review of package 2 (30 December).** Seven findings; six confirmed by my own runs, one confirmed by reading. Kernel `24fd6c1e`; practice build, car table (only its hash line moved) and stock corpus follow.

1. Major, **the rear axle did far too little**: confirmed and repaired at its causes, of which the reviewer named the main one (§11: the crank's and the wheels' inertia, front brakes that made up the difference, a guessed friction, a margin that was none, no wet map).
2. Major, **the keyboard's brake without ABS locked the fronts**: confirmed and repaired with an output of the kernel (§11).
3. Major, **the lock-order test could not see a weak rear axle**: confirmed. `test_car2` has a new section with stops at the front limit, dry and wet: the rear axle's share against the map, how hard its tyres work against the front ones (65 to 95 % allowed), no rear wheel past 20 % of slip at stock and one step rearward, one that goes at three steps, the distance against version 2, and a full pedal that costs distance. The check "two steps rearward the rears go first somewhere" is gone.
4. Minor, **the motor pushed unasked out of slow corners**: confirmed (13 to 20° on 40 m). The map now gives way to side load and wheelspin; 40 and 50 m are as version 2 but for 40 m at 1.2 g, 30 m is not (§11).
5. Minor, **"Harvest" and the virtual safety car in an AI race no longer hold the battery back** on a car-bit track, because they only clear the button: confirmed by reading `raceFlags` in `app.js`. **Not repaired**: it needs the race code to step the deployment control, in a file of another lane, and no race was run here. Open (§17, 28).
6. Minor, **a reset left four values of the car standing**: repaired; 60 resets out of the middle of a lap against a fresh instance give the same hash, as before.
7. Minor, **the energy table was not made with the committed kernel**: confirmed, and made again with the committed one (§11).

The first build's own corrections of the plan stand, with these changes: brake map 31.0 to 43.4 % dry (not 29.1 to 43.2), margin 11 % (not 7), friction in the sum 1.32 measured (not 1.47 guessed), fade of the map from 70 to 40 % of the store (not 60 to 30), and the front and rear torques no longer add up to a fixed pedal torque. None of these comes from the tyre lab: its figures (§20) touch the tyre of package 3, not the car.

**What package 0 left open**, for the packages that follow:

- (Package 1 has since filled its call and read the track limit from the file; version 3 circuits exist as stored twins and can be made by the generator.) The calls for packages 3, 4, 6, 7 and 8 exist in `vehicle.c`, `sim.c` and `road.h` behind their bits, but **no track can switch them on**: the kernel refuses a bit until its package adds it to `SIM_FEATURE_READY`. So those calls are compiled and never run. Each package must expect to adjust its call when it fills it in; the track limit of §5 has no call yet (`WheelRuntime.outside` is still worked out in `vehicle.c`), and `road.c` has no call for relief by material.
- No version 3 circuit exists. `pack_track.py` writes versions 1 and 2, and the JavaScript readers `track.js` and `world-colliders.js` refuse version 3, so the game cannot show one and the referee would replay it without its world objects. `track.js` belongs to the looks lane.
- Nothing in the client sends a control command or writes a version 3 log by itself. `car-setup.js` has the codec (`STOCK3`, `controlFlag`), `Sim.setSetup` takes the new setup, `Sim.control` reads a position.
- The heuristics of the referee (`worker/src/heuristics.ts`, `behavior.ts`) were not taught about control commands; they read steer and pedals.

After package 0, packages 1, 2 and 3 touch different files and can be built side by side. Package 5 touches only the generator. The bench runs in every package's tests.

**Package 3 as built (30 December).** Kernel `2cf54ccd`. Files: `physics/src/tyre2.c`, `compounds.inc`, `car2_brake2.inc`, `vehicle.c` and `vehicle.h` (calls and state), `car2.c` (pressure bytes, second brake table), `grip_combine.c`, `surface.c` (the state part of the rule as an output), `sim.c`, `sim.h`, `physics/tests/test_tyre2.c` (76 checks), `brake_envelope.c`, `test_gen3_gate.c`, `tools/tyre-stint.mjs`, `surface-cost.mjs` and `native-agree.mjs` (`--tyre2`), `worker/public/js/car-setup.js` (`LIMITS3`), `sim.js`, CONTRACTS §1.1, §3 and §8. What the build changed in the plan is listed in §8.

| Check of the plan | Result |
|---|---|
| Bench at nominal and 85 °C: peak within 1 % of 4,703 N, angle within 0.3°, trail within 1 mm; B3 at six loads unchanged | **Replaced** (§8): the peak is 1.33 times version 2's within 1 % (5,845 N against 4,395 N at 150 km/h, 1.670 of the load), at the same angle (7.00°), trail equal (15.7 mm at 2°), the share of the peak equal at 1°, 3°, 5°, 10° and 15°. At six loads 1.90, 1.81, 1.67, 1.54, 1.36, 1.19 of the load (version 2: 1.39, 1.33, 1.26, 1.18, 1.08, 0.98). The version 2 tyre itself did not move: 923 bench rows, none moved |
| Pressure rise 1.50 bar from 70 to 100 °C: +0.22 bar within 0.01 | 1.720 bar |
| Grip 0.6 to 1.2 % per 0.2 bar | 0.9 % per 0.2 bar from nominal up. Below 97 % of nominal the under-inflated tyre loses (§8), so the curve is no longer monotone: most grip at 1.44 bar |
| Stiffness, patch, cornering stiffness per 0.2 bar (§3) | +2.9 %, −1.4 %, −2.2 to −2.4 % |
| Zone time constant 1.5 to 4 s | 3.8 s |
| **Three-minute run from the starting temperatures on `gp`:** no temperature runs away | Hottest zone 103 °C in two laps, 108 °C over twelve. Rear tread 92 °C, bulk 113, carcass 112 at the line after lap 2; front 69, 84, 87 |
| pressure rise 0.10 to 0.30 bar | after lap 2 (159 s): front +0.12, rear +0.20 bar; settled after twelve laps: +0.16 and +0.26 |
| quickest pressure inside the range and not at its lower end | **Measured as grip, not as lap time**: the guide drives a fixed speed plan, so its lap time does not follow the grip (77.75 to 77.80 s at every pressure). Mean of thermal grip times pressure term over lap 2, both axles moved together: 0.990 at −6 steps, **0.999 at −4**, 0.997 at −2, 0.993 at 0, 0.989 at +2, 0.980 at +6. Before the under-inflation term −6 steps was the best (1.002) |
| Practice, 12 laps: temperatures settle within 3 laps | From lap 3 to lap 4 no layer moves by more than 2 °C, from lap 4 on by less than 1 |
| soft beats medium by 0.4 to 0.8 % on lap 1 | 0.69 %, by an indirect measure: the guide drives a fixed speed plan, so it was told the soft's grip. Over lap 1 the soft has 1.7 % more grip than the medium (1.011 against 0.994: 1.4 % by compound, the rest because it is sooner in its window); told 10.58 instead of 10.4 m/s² the guide laps in 80.52 s against 81.08 s. With the plan's 1.020 it was 0.92 % (80.33 s), above the limit, hence 1.014. The hard, with the plan's 0.982, was 1.2 % slower on lap 1; not run again with 0.984 |
| Referee accepts a version 3 log and still rejects a non-zero reserved byte | The kernel takes the pressure bytes on a track with bit 3, refuses them without it and beyond 6 steps, and still refuses the reserved byte (`test_tyre2.c`, `test_gen3_gate.c`, `lap-controls.test.js`). **Not run:** a whole lap with pressures through `replay.ts` or `validate_pending.mjs` |
| All balance and limits tests pass on a version 3 twin | **Not run.** Those tools drive version 2 pads. In their place, on the pad of `car2_pad.h` (below) |
| Old tracks | 21 of 21 stored runs replay to the same states, as version 2 and as version 3 without features; smoke hashes `c5a3a57b65af8dd4` dry and `2e7e76374110a4cf` wet as before; every older native test passes; `test_car2` passes unchanged; the car table is the same but for the kernel's name |
| Same result in two compilers | gcc native and the wasm kernel give the same 98 hashes over three laps dry and wet on rot-916939 with map, car and tyre (127,834 ticks) |

**Cornering, braking and top speed on the pad** (scratch program, flat road, speed held by the throttle, the wheel turned from straight to full lock in 12 s, best quarter second):

| km/h | Version 2 | Car and tyre of version 3 | Gain | iRacing W13, 90th percentile (`CORNERING.md`) |
|---|---|---|---|---|
| 80 | 1.60 g | 2.00 g | +25 % | 2.4 |
| 120 | 1.96 g | 2.35 g | +20 % | 2.6 |
| 160 | 2.53 g | 2.89 g | +14 % | 3.3 |
| 200 | 3.25 g (24 s ramp) | 3.60 g | +11 % | 3.8 |
| 250 | 4.07 g | 4.33 g | +6 % | 3.1 (99th: 4.6) |

- The gain has the shape the comparison asked for: most where downforce counts least. **It does not reach the real cars at slow and medium speed.** A tyre with the fitted friction of 1.67 to 1.8 cannot give 3 g at 80 to 100 km/h on a car with this downforce; the rest of the gap is in the aero at low speed, in the balance (the front tyres are at 6.9° while the rears are at 2.4° to 2.7°: the car pushes, and the rear tyres are not used up), and in the banking and compressions that are inside the lap figures.
- **Past the limit:** one second after the best quarter second, with 8 % more lock, the car still makes 91, 94 and 96 % of it at 80, 120 and 160 km/h (version 2: 95, 95, 94 %). The front tyre is then at 106 to 144 °C. At 200 and 250 km/h this test driver spins the car two seconds past the limit, by holding the speed with the throttle; version 2 spins from 160 km/h in the same test.
- **Stops**, front tyres held at their best slip, from nine tenths of the speed to 20 km/h: 6.2, 12.9, 42.1 and 86.3 m from 70, 100, 200 and 300 km/h, against 8.2, 17.1, 55.5 and 99.6 m with the car of package 2 alone: 13 to 25 % shorter. No rear wheel passes 20 % of slip. A stamped pedal costs 19, 17, 9 and 4 %, with a rear wheel beyond 20 % of slip in 33, 19, 15 and 11 % of the ticks (93, 98, 53 and 51 % on the old tyre with its map).
- **Top speed** with button and wing: 341.2 km/h (340.9). The smaller rolling radius under load and the lower rolling loss cancel.
- **A lap of `gp`** by the guide told of the grip (10.4 m/s² at low speed against its own 8.2): 77.8 s against 87.3 s on the tyre of version 2. Told 11.6 it still completes two laps, in 74.2 s. It brakes as before: its pedal comes from the car table of the old tyre.

**Repair of package 3 after its independent review (30 December).** Kernel `039e6be7`. The review did not accept the first build. Each finding was checked; none was wrong.

1. Major, **a pit stop kept the old set's heat and pressure**: confirmed (rear tread 166 °C and thermal grip 0.80 straight after the service) and repaired in `vehicle_pit_service` (§8 item 14). After the service every layer of every tyre is at 70 °C, at the pressures of the setup, and a hard tyre fitted there has the grip of a cold hard tyre (0.981).
2. Major, **the friction level acted on every ground and on a soaked road**: confirmed and repaired at its cause (§8 item 14): the level is the rubber's on dry, firm ground. `test_surface` with the car and tyre bits passes where four of its checks failed. Wet is a stated choice until package 8: a soaked road holds this tyre as it held the tyre of version 2.
3. Major, **the committed tests did not hold the tyre in the running car**: confirmed with the reviewer's own fault list, and repaired with `test_tyre2_car.c`, `test_surface 13` and the hash check in `test_tyre2.c`. 21 of 22 one-line faults are caught now.
4. Minor, **the pro keyboard stopped longer on the new tyre**: confirmed (33.7 m from 108 km/h against 30.1 m on the car of package 2) and repaired: the pedal reference takes the tyre bit from the kernel (`brake-reference.js`). It now stops in 23.8 m, with no wheel locked.
5. Minor, **the standing car mixed two tyre models**: confirmed by reading and repaired; not held by a test.
6. Minor, **the source of the friction level was unread**: the table was opened in a paper of the same authors with the same tyre (§8 item 1). The lateral figures and the load law stand. The reading brought one new difference (braking and traction, open question 39).

| Check after the repair | Result |
|---|---|
| Old tracks bit for bit | 21 of 21 stored runs (790,630 ticks) replay to the same states, as version 2 and as version 3 without features; smoke hashes `c5a3a57b65af8dd4` dry and `2e7e76374110a4cf` wet; tyre bench 923 rows, none moved; a random session with setup, compound, wear, wet, rejoin and pit service against kernel `24fd6c1e`: no difference in 144,000 ticks in each form; car table the same but for the kernel's name; stock corpus: all eight cases verified |
| Native tests | `test_tyre2` 78 checks, `test_tyre2_car` 37 checks, `test_surface` plain and with bits 0, 2 and 3, `test_gen3_gate`, `test_car2`, `test_determinism` and the ten older tests pass; both brake tables are reproduced by their program |
| Same result in two compilers | gcc native and the wasm kernel: the same 98 hashes dry and wet on rot-916939 with map, car and tyre (127,834 ticks) |
| Worker tests | the same six files, 104 tests, pass (one new, for the pedal reference). The full suite and `tsc` were not run |
| Cornering, dry stops, top speed on the pad | unchanged by the repair: 2.00, 2.35, 2.89, 3.60 and 4.33 g; 6.2, 12.9, 42.1 and 86.3 m; 341.2 km/h |
| Stops from 100 km/h on a wet road, front tyres at their best slip | soaked 22.6 m with the fronts at 0.98 of their load (first build 17.0 m at 1.29; the car of package 2 alone 22.7 m); half wet 17.3 m (1.31); dry 12.9 m (1.73). No rear wheel passes 20 % of slip in any of the three. Rear share of the tyres' force 0.240 dry (map 0.243) and 0.390 soaked (map 0.387) |
| A pedal stamped in 80 ms from 70, 100 and 200 km/h, dry | the fronts lock after 35, 49 and 327 ticks, the rears never within the 0.2 s that follow |
| Loose ground with car and tyre (`test_surface 13`) | full throttle in gravel loses 0.39, 0.39, 0.38 and 0.38 g at 80, 120, 150 and 200 km/h (first build 0.31 to 0.15; package 1 0.41 to 0.32); half throttle 0.33 to 0.23 g; braking in gravel 46 to 73 % of asphalt (first build up to 83 %); locked wheels hold 0.82 of the load on grass and 0.88 on gravel (version 2: 0.89 and 0.87) |
| Compounds in the kernel | locked front tyres, thermal factor taken out: soft 1.0150 and hard 0.9838 of the medium (table 1.014 and 0.984) |
| Radius, growth, spring, rolling loss in the kernel | a coasting front wheel rolls on 332.6 mm at 60 km/h and 326.6 mm at 300 km/h, within 0.12 mm of `tyre2.c`; growth 1.21 mm from 60 to 300 km/h (1.25); the standing front hub sits 0.730 mm lower at 1.20 than at 1.80 bar, as the spring law says; coasting from 120 to 80 km/h takes 2.6 % longer on the hardest tyres than on the softest |
| Heat in the kernel | 20 s at 150 km/h: tread 57 °C dry, 43 °C on a wet road; three stops from 250 km/h: gas 72.4 °C over a carcass at 71.3 °C; abrasive run-off: treads at 103 °C where plain run-off gives 85 °C; a road 20 °C hotter warms the tread by 4 °C; air at 10 °C instead of 45 °C cools the carcass by 7 °C whatever the road |
| Rejoin and grid | a rejoin keeps every layer and both pressures; a place on the grid starts on tyres off the blankets |
| Three-minute run on `gp` | as before: front +0.12, rear +0.20 bar after lap 2; hottest zone 103 °C; mean grip with pressure 0.993 at nominal, 0.999 at −4 steps, 0.990 at −6, 0.986 at +3 |
| Step cost | two passes that disagree by up to 9 points (§13): with the features +2.1 to +14.8 % against a budget of 15; old tracks −6.0 to +6.0 % against a limit of 2. Not settled |
| Keyboard through `Input`, brake key held, from 108 km/h | dry, normal level: 20.1 m (car of package 2: 25.6; version 2: 29.1). Dry, pro: 23.8 m (30.1; 31.8). Soaked, the session told so: normal 29.3 m from 100 km/h (29.3; 33.8), pro 39.4 m (40.2; 42.6). No wheel locks in any of them. At half wetness the pro level stops in 44.5 m against 42.8 m on the car alone: the reference treats every wet road as soaked |

**What the repair found beside the findings:**

- **Lifting off slows the car harder on this tyre**: 0.36 g at 100 km/h in a held gear against 0.27 g on the car of package 2. The rule that eases engine braking and recovery as the rear tyres slip sees a quarter less slip on the stiffer tyre, so more of both reaches the road. The rear tyres then use 0.29 of their load. Nothing was changed; it wants a drive by hand (open question 41).
- **On rough ground a locked tyre of version 3 holds 9 to 12 % less than on the smooth road** (version 2: 5 to 8 %): at 1.8 g the wheel loads swing between 600 and 3,900 N on the shoulder, and the steeper load law takes more from the heavy tyre than it gives the light one. `test_surface 13` allows 15 % there where the plain test allows 10.
- **Three checks of `test_surface` fail with the car of package 2 alone**, as the reviewer saw, and have limits of their own with the car bit: the steering ramp is not the tyres' limit alone on that car (ground with 0.80 of the grip corners at 0.87 to 0.92 of the road), and the car drags 5 to 6 % more on the rough shoulder than on the road (0.008 g; cause not looked into). They are named in the test and in open question 40.
- **A free-rolling wheel's force is near zero while the car slows**: what the road must push to slow the wheel's own turning (about 32 N at 3.5 m/s²) all but cancels its rolling loss (35 N). The rolling loss is there: the softest tyres coast 2.6 % shorter, and without the tyre's figure the difference is −0.2 %.

**Package 3b as built (30 December).** Kernel `10cd1d32`. Bits 1 and 3 carry it; no new bit. Files as in the table. Where the data contradicts the plan the plan is corrected in §6 (materials) and §8 (pressure, compounds, tyre life rates), and each place says so.

| Check | Result |
|---|---|
| First: merge of `origin/main` (new cockpit, sound and cars) | No conflict: three files were changed on both sides (`app.js`, `input.js`, `sound-setup.js`) and merged by themselves. `main` did not touch `physics/`. After the merge, before any change: 295 worker test files with 4,446 tests pass in six shards |
| Rolling freely in gravel 0.27 to 0.33 g at 20 to 60 km/h | 0.284, 0.275, 0.289 g at 20, 40, 60 km/h with car and tyre of version 3; 0.294, 0.288, 0.314 g on the car of version 2 (§6) |
| in sand 0.16 to 0.20 g | 0.168, 0.168, 0.194 g; 0.169, 0.169, 0.196 g on version 2. The figure at 60 km/h is 0.004 to 0.006 inside the limit and holds about 0.02 g of engine |
| Sand below gravel at every speed | at 10, 20, 40, 60, 100, 150 and 200 km/h |
| The bed does not bite harder with speed | its own part is 0.222 g at 60 km/h and 0.189, 0.188, 0.222 g at 100, 150, 200 km/h |
| Brakes on in gravel 0.75 to 0.95 g at 60 km/h | 0.81 g (0.85 g on version 2) |
| A car under power still loses speed in both | gravel 0.14 to 0.27 g, sand 0.12 to 0.24 g, at full and half throttle from 80 to 200 km/h (limit 0.10) |
| More than grass does | at full throttle everywhere; at half throttle **only up to 120 km/h** (package 1: 150). Not met beyond: grass's speed drag has no source (open question 20) |
| No sudden spin with two wheels in a bed | gravel and sand, coasting, under power and hands off: at most 3.8° and 18 % of the lock (8.6° and 34 % on the car of version 2), yaw rate hands off 0.02 rad/s (§6) |
| Plain road paint 0.53 of wet asphalt | `paint-road`, 0.935 × 0.567 = 0.530; circuit paint and kerbs keep 0.67. Wet paint loses a tenth more at 200 km/h [E]. **Nothing lays `paint-road` yet**: the generator of package 5 has to |
| Pressure level | 1.72 and 1.65 bar at 70 °C; +0.14 and +0.22 bar after two laps of `gp` |
| Minimum pressure as a rule | the lowest step of the setup; a step below is refused by the kernel, by `car-setup.js` and so by the referee; a circuit names its own in `TYR1` |
| The lowest allowed pressure quickest for one lap | yes: +0.19 to +0.21 % of grip per step of 0.05 bar toward the minimum (§8). Measured as grip, not as lap time |
| not for a long hot stint | **Not met.** After twelve laps at 52 °C of road the minimum still has the most grip (+0.11 % per step). Heat alone does not turn it; blistering and wear are package 7 (§8) |
| A slow puncture that can be felt and driven home | felt: the corner sinks 15.5 mm, 0.5 % of the lock to stay straight, 1.68 g instead of 2.35 g in the turn that leans on it; driven home: 2.31 g the other way, a stop from 120 km/h within 0.5° (§8 item 15). By program only |
| Each softer compound quicker for one lap by the steps of the data | C3 to C4 +0.99 % of grip over lap 1 (0.30 s at 0.3 s per per cent; data 0.2 to 0.3 s), C4 to C5 +1.92 % (0.58 s; data 0.5 to 0.6 s). C1 to C2 +1.9 % and C2 to C3 +1.4 % on lap 1, larger than their 0.8 % because the hard ones leave the blankets below their windows [E windows]. As grip, not as lap time |
| Three compounds named per circuit | `TYR1`, written by the generator on a track with bit 3 and read by the kernel; of the stored circuits rot-916939 gets C1 to C3 at 1.82 and 1.72 bar, the others C2 to C4 |
| A full pedal 4 to 4.5 g at 280 km/h | 4.38 g from 290 to 270 km/h (3.76 g before) |
| and locks below that without help | the fronts pass 20 % of slip at **150 km/h**, not from 280 km/h down: in between the downforce carries the pedal (§8 item 15) |
| Both brake maps | written again by their program; six entries moved by one in the fourth digit |
| Pedal reference, keyboard and pad | they read the kernel's front torque; from 100 km/h keyboard 18.0 m, pro keyboard 20.5 m, pad 17.3 m, no wheel locked (§8 item 15) |
| Minor finding 1 of the second check of package 3: the reference on a damp road | repaired: pro keyboard from 108 km/h 25.2 m at wetness 0.15 (48.4 m before), 39.3 m soaked |
| Minor finding 2: the standing car's hold | tested: ratio 1.330 to the car alone; the compound below its window in place of warm rear tyres, which could not be staged |
| Minor finding 3: the list and the heat check | the list is at the end of `test_tyre2_car.c`; the flexing heat has its own check |
| Faults put into a copy one at a time | 47 faults: the 16 of the review of package 3, the 6 of its repair, the 8 its second check named, and 17 of package 3b. All 47 are caught by `test_tyre2`, `test_tyre2_car` or `test_surface 13`. One was not at first (the load law of version 2 in the standing car's hold) and got a check of its own; the list with the check that catches each is at the end of `test_tyre2_car.c` |
| Old tracks bit for bit | 21 of 21 stored runs (790,630 ticks) replay to the same states, as version 2 and as version 3 without features; smoke hashes `c5a3a57b65af8dd4` dry and `2e7e76374110a4cf` wet; the 906 bench rows of the tyre of version 2 unmoved; the car table identical but for the kernel's name |
| Same result in two compilers | gcc native and the wasm kernel give the same 98 hashes dry and wet on rot-916939 with map, car and tyre (127,834 ticks), and with the map alone. The kernel built again from the committed sources is the committed file |
| Native tests | `test_tyre2` 109 checks, `test_tyre2_car` 61 checks, `test_surface` plain and with bits 0, 2 and 3 (186 checks), `test_gen3_gate`, `test_car2`, `test_determinism` and ten older programs pass; both brake tables and both copies of the materials table are reproduced; tyre bench 924 rows, none outside a limit |
| Generator | `trackgen/test_surface_map.py`, 10 tests; the stored chunks of the six circuits are unchanged, since a track without bit 3 names no tyres |
| Worker tests | 295 files with 4,448 tests pass in six shards with kernel `10cd1d32` committed (one test of the referee's lap log still asked for the old pressure range and failed in the first run; corrected, its file run again); `tsc --noEmit` exits 0 |
| Stock corpus | version 5 names kernel `10cd1d32` at `07263ad`; all eight cases driven again and verified, C4 and C8 with the street venue; no track, command, tick count or final hash changed |
| Step cost | with the features 3.6 to 8.1 % above the same kernel on its version 2 lap, in two passes (budget 15 %). Old tracks against the two kernels before: −6.6 to +2.0 %, and one figure of +19 % that the pass itself contradicts; the limit of 2 % is neither confirmed nor broken (§13). Not measured: a browser |

**What package 3b changed in how a circuit drives** (nobody has driven it by hand):

- **Beds.** A car that rolls into gravel loses 0.27 g at 10 km/h where it lost 0.36 g, and the bed's own part no longer grows with speed (0.19 to 0.27 g from 10 to 200 km/h; before, 0.34 g at 10 km/h and 0.43 g at 150 km/h). Sand is now the gentler bed. Braking in gravel is a fifth weaker (0.81 g at 60 km/h). With the foot down the car still slows: by half to two thirds of what it was in gravel, by a third to a half in sand.
- **Tyres start 0.22 and 0.25 bar harder** than in package 3 and cannot go below. The reference tyre is unchanged in itself: at the minimum it has the stiffness and the grip the nominal tyre of package 3 had.
- **Soft and hard are closer to the medium** on a circuit that names nothing: C4 and C2, 0.8 % each side, where package 3 had 1.4 and 1.6 %.
- **The brake pedal is 18 % stronger** on the tyre. A full pedal locks the fronts from 150 km/h down (120 km/h before) and gives 4.4 g where it gave 3.8 g; stops from 300 km/h are 6.6 m shorter at the limit.

**What package 3b left open:**

- The long hot stint (above): package 7, with the blistering reading the bulk.
- `paint-road` is laid by nobody; the picture and the sound have no entry of their own for it.
- Nothing starts a puncture. The older crash puncture of versions 1 and 2 (`wheel_puncture`: a sudden loss of 38 % of grip and 6 cm of radius) still exists beside the leak and is not joined to it.
- The driving force in a bed, the grip of sand, the floor's share and the skim have no source (§6).
- **Grass now slows a coasting car more than a gravel bed does above 60 km/h** (0.70 g against 0.42 g at 150 km/h): the beds follow measurements, the grass is version 2's (open question 20).
- The windows of the five compounds are estimates; the first-lap steps of C1 and C2 follow from them.
- The pedal's "locks below 280 km/h" (above) and slow corners at 2.0 g (open question 33) wait for the balance work.
- The guide, the rivals, the lap time targets and the cornering allowance still do not know the tyre (open question 35), nor the stronger brakes: `car-data.js` is measured on the old car.

Release: packages 0 to 4 and 6 form the kernel release. Packages 7, 8 and the kernel part of 9 ship in it if their checks pass by then; otherwise their bits stay off, and switching them on later needs a second reset only if their code must change. Packages B and 5 and the client part of 9 need no kernel.

## 15. Not worth it now

- **Running the brush model once per tread zone.** 10 to 13 % of the step for the same sensations.
- **A finite-element or ring model of the carcass.** A 400 Hz step cannot carry belt dynamics.
- **A fluid solver for water.** The drainage map from the real slopes puts puddles in the right places.
- **A finer state grid.** The tyre is 23 cm wide.
- **Scaling the kernel's engine to 12,000 rpm.** Same car, every bit different.
- **Copying rFactor 2's locked tyre.** It is the outlier against PPR496.
- **A grip bonus on any run-off.** Dropped: it would be free lap time in ranked laps.
- **A 90th percentile acceleration target below 200 km/h.** Dropped: 20 and 38 samples, and it would need the axle torque limit changed.
- **Gusts, ruts that stay in gravel, punctures.** Each a lottery in a short lap.
- **Rain in ranked laps in this release.** See §10.
- **Frame-by-frame analysis of broadcast video for tyre numbers.** Telemetry, the bench and controlled recordings answer more per hour.

## 16. Recordings that would settle a number

For Codex, in order of value. Bench rows come before driving: they need nobody at the wheel.

| # | Recording | Decision it settles |
|---|---|---|
| 1 | tTool rows B1, B8 and B2 on the slick — **done in the lab of 30 December (§20)**, except rolling loss with pressure | Share of stiffness from pressure (0.22, was 0.75), patch law, growth with speed |
| 2 | tTool rows B7 and B11 | Shape of the temperature window and the three time scales of §8 |
| 3 | tTool rows B13 to B16 — **done in the lab (§20)** | Rubber ±4.5 %, marbles −3.5 %, water and the crossover of the rain tyre, road temperature |
| 4 | Driving: straight wheel, no pedals, 60 and 120 km/h, two then four wheels on grass, gravel, paint, kerb, paved run-off; once more with 10 % brake | Drag and grip of each material in §6, above all gravel (0.70 and 0.38 g have no source) |
| 5 | Driving: out-lap and 10 hard laps, softest tyre, all temperatures and pressures | Heat capacities of §8 and the pressure rise per lap |
| 6 | Driving: three laps each at 15 kPa below, at and above stock pressure | Whether low pressure is quicker over a lap, and by how much |
| 7 | Driving: braking into a corner at three pedal levels, stock balance and 4 % rearward | Margin of the brake migration map |
| 8 | Driving: steering ramps past the peak at 120, 160, 200 km/h | Slip angle of the peak and the fall after it |
| 9 | Driving: light rain for five laps, then five laps drying, slicks against intermediates | Drying times and the crossover |

The telemetry stalled in three sessions of the first task; Codex's new reader passed a 600 s check. Keep each session short and one test per departure.

## 17. Open questions

1. **Standings.** Is one reset of every board acceptable for this release, and may `gp` and `club` be repacked as version 3 in it?
2. **Ranked rain.** The plan decides: dry only now, wet boards later as their own circuits. Say so if you want it otherwise before the kernel release, because it fixes what the referee accepts.
3. **Looks lane.** `track.js`, `tyre-marks.js` and `kerb-profile.js` must draw from the surface map and the kernel's road state, and the sky state must read the weather points. Who switches them, and when?
4. **Locked slick.** PPR496 covers road and motorcycle tyres up to 100 km/h. 0.66 of peak stays an estimate for a slick.
5. **OpenF1 licence.** Not found on its public pages. Check before this branch goes to a public place, and tell the user if commercial use is excluded.
6. **FIA Appendix O** could not be read. Its numbers here are from memory. Real pressures and working ranges of the 2026 tyres were not looked up.
7. **Session level for ranked laps.** Green, medium or rubbered? Proposed: medium [C].
8. **Rear lock on keyboard and pad.** The plan keeps a visible rear guard in the assist levels. Should the top level of each device drop it?
9. **Heritage width.** 9.5 m is true to old circuits. Whether it leaves room to race needs a race test.
10. **Track limit without a kerb.** The white line [C], as in the real rules, or today's 1.1 m of grace?
11. **Sustained battery level.** On a twisty circuit a long run gets roughly 60 to 70 % of the deployment map. Acceptable, or should harvesting be raised until it gets all of it?

12. **The kernel in the repository.** CI demands that `assets/practice/ar01.wasm` is the build of the sources, so package 0 committed the new kernel (e6f79146 after the repair, d7240349 before it) on this branch, with the practice build and the stock lap corpus as version 5. Nothing is live. When this branch is merged the standings restart, as question 1 says: it should be merged once, with the whole release.
13. **Slip at the peak.** The GT slick of the tyre lab peaks at 4° and 4 to 6 % slip, Apex at 7.9° and 12.7 %. A firmer tyre is truer to the bench and harder to catch on a keyboard. Nothing is moved until both are tried by hand; say if that trial should be its own package.
14. **Controls by hand.** The differential's three settings and the brake balance work in the kernel and are tested by program only (§11a). Somebody has to drive them before their ranges are final.
15. **Version 3 in the client.** Answered in package 1: `track.js` and `world-colliders.js` read version 3, with four changed lines in `track.js`, which belongs to the looks lane. Still open: who makes the picture and the sound read the surface map, and when (§14).
16. **Soil at the road's edge.** As version 3, today's circuits have bare soil 0.30 m beyond a plain edge, because the picture draws it there, and the track limit on the white line. That is truer to the picture and much less forgiving than version 2. Should the generator of package 5 put a paved margin or a flat kerb there instead?
17. **Legal run-off behind kerbs.** Two wheels behind an exit kerb are legal. If package 5 paves there, that ground is used on every lap and costs about as little as asphalt (§14). The plan's rule "turf behind exit kerbs" becomes binding.
18. **gp and club as version 3** get a TRX1 chunk that names their landscape, and new scenery beside the road, because both come from the file's hash (§5).
19. **The pit road in the map.** Its shape comes from the hash of the file, so the generator cannot lay it, and in a ranked lap the kernel is never told of it (§5). Proposed: package 5 lets the generator decide the pit road and write it as bands; until then a version 3 circuit must not go live with a pit road a ranked car can reach.
20. **Grass at speed.** Version 2's grass drags with 12 N per m/s and wheel, so above about 190 km/h a coasting car slows more on grass than in gravel (0.39 against 0.33 g at 200 km/h and half throttle). Real grass slows a car far less than a bed. Should grass on version 3 circuits lose that term? It would change how every run onto the grass ends. **Package 3b makes this the wrong way round, and it needs a decision.** The beds now have sources and drag less than before; the grass has neither. A freely rolling car loses as much on grass as in gravel at 60 km/h (0.28 against 0.29 g) and far more above it: **0.70 g on grass against 0.42 g in gravel and 0.34 g in sand at 150 km/h**, because the grass's 9.5 % counts by the wheel load, which the downforce more than doubles, and its 12 N per m/s and wheel come on top. With half the throttle a bed slows the car only 0.04 to 0.05 g more than grass at 150 km/h and less than grass at 200 km/h. A bed that stops a car less than the lawn beside it is not what a driver expects. The numbers of grass on a version 3 circuit are one row of the table; changing them changes how every run onto the grass ends.
21. **Drive in a bed.** Gravel passes three tenths of the driving force and sand a fifth [E] (two fifths each before package 3b, which took the drag of both beds down to measured figures and had to take the thrust down with it). No source and no recording: the numbers are set so that a car loses 0.12 to 0.27 g with the foot down. A recording of a car driven through a bed under power would settle it (§16).

22. **Rear brakes without a guard** (package 2). On a track with the car bit nothing keeps a rear wheel from locking; at stock balance the fronts go first, and since the repair the key without ABS stops on a straight without locking a wheel. A full pedal still locks all four below 200 km/h, and in a turn that puts the car at 3 to 5° of body slip. Should the lower assist levels of keyboard and pad get a visible rear guard, and who builds it: this lane or the interior lane that owns the assist levels?
23. **Rear ride height** (package 2). The rear of the platform sinks 62 mm at 280 km/h, of which the tyre gives 40 mm. Draw the car with a rake now (floor 0.06 m front, 0.085 m rear), or wait for the tyre of package 3?
24. **Engine sound at 12,000.** The readouts are scaled by 1.6; the sound is not. Raising its pitch by 1.6 changes how every circuit sounds. The sound lane should decide and listen.
25. **Wheelbase** (§11b). Recommended: lengthen it in the same reset, as its own package after the tyre, together with the drawn car. 3.40 m or about 3.10 m?
26. **Battery over a long run.** Since the repair the guide gets 99 % of the map on `gp` and rot-916939 after the first lap (before: 73 and 53 %), with the fade from 70 to 40 %; the last 40 % of the store is the button's. Is 40 % for the button too much? This replaces the figures of question 11.
27. **Recovery in corners.** The recovery control does nothing while a rear tyre drags, which is always in a corner. That keeps the car calm and makes the control a matter of straights. Should it act in gentle corners?
28. **Harvest and the virtual safety car in an AI race** (review of package 2). On a car-bit track both only stop the button; the map goes on drawing the store. They should step the deployment mode down and the recovery up, or the kernel gets a flag that withholds the map. Who builds it: the race code is not in this lane.
29. **Brake map from measured loads.** From 150 km/h and above the rear tyres work 70 to 73 % as hard as the front ones and a stamped pedal costs only 3 to 5 %. A table made from loads measured in a stop at the limit would use the rear better; it depends on the table it is measured with, so it must be made in two passes. Worth it before the tyre of package 3 moves everything again?
30. **Throttle floored on 30 m.** 7.6 to 11.0° of body slip against 3.6 to 5.5° in version 2, with the map already withheld. It comes with the stiffer platform. Does it matter to a hand, and should the rear heave element be softer in roll?
31. **Online queued braking, pad and wheel** with the car bit were not run through `Input`; only the keyboard was.

32. **The friction level: read, in a sister paper.** The table (1.80 at 2,000 N, 1.45 at 6,000 N) was read in Limebeer, Perantoni and Rao's paper on energy recovery, which uses the same tyre (§8 item 1); the figures stand. The table in Perantoni and Limebeer's own paper of 2014 was not opened. Nothing moves.
33. **Slow corners are still short of the real cars** (2.0 g at 80 km/h against 2.4 in iRacing and about 3 in the real laps). The tyre is at the published friction. Closing the rest means more downforce at low speed or a car that pushes less. Whose package, and before or after the wheelbase?
34. **Under-inflation: answered by `TYRE-DATA.md` §3 and package 3b.** The loss of grip below 97 % of nominal pressure was against the evidence and is gone; the minimum pressure is a rule (§8). What is left without a source: the terms of a tyre a quarter and more below the reference pressure.
35. **The guide and the rivals do not know the new tyre.** `car-data.js` is measured on the old car. The guide was told the grip by hand and brakes as before; rivals, the lap time targets, the cornering allowance, the queued online brake and the pedal table used when no axle load is known need a table for a track with bit 3. Since the repair of package 3 the pedal reference of the keyboard and of the marker knows the tyre where it has the axle load (§14). No version 3 circuit should go live before the rest.
36. **A full pedal locks less: decided by the director and built in package 3b.** The torque is 1.18 times as high on the tyre: 4.4 g at 280 km/h, fronts locking from 150 km/h down (§8 item 15). Still open: whether it should lock higher up, which means more than 4.5 g at 280 km/h.
37. **Tests of package 2 are tied to the old tyre**: `test_car2` runs without bit 3. Since the repair of package 3, `test_tyre2_car.c` holds cornering at 80 and 120 km/h, stops from 100 km/h dry, half wet and soaked, the brake map and the lock order from 70, 100 and 200 km/h with the tyre. Not held: stops from 200 and 300 km/h, the other wings and balances, the energy rule with the tyre.
38. **Not looked at with the new tyre by anyone's hands:** keyboard, pad and wheel. The tyre gives 33 % more force per degree and the limit is 20 to 25 % higher at low speed. The car itself turns as much for the same lock as before (0.424 g against 0.416 g with 3 % of the lock at 100 km/h); its rear tyres need three quarters of the slip angle for it.
39. **Braking and traction are 9 % above the fitted tyre** (found on reading the table, §8 item 1). The paper's tyre holds 1.75 and 1.40 along where it holds 1.80 and 1.45 across; Apex holds 5.8 % more along than across, on version 2 and on version 3. Bringing the version 3 tyre to the paper would lengthen every stop by about 8 %, ease the locking of open question 36 the wrong way, and move both brake maps and the traction limit. Decision for the user. **Decided by the director, 30 December: keep.** The real cars of 2025 and 2026 brake at 2.5 to 4.1 g above 200 km/h.
40. **The car of package 2 and three checks of `test_surface`** (§14): cornering on the steering ramp follows the grip of the ground only half way on that car, and the rough shoulder drags 5 to 6 % more than the road. The checks have looser, stated limits with the car bit. They belong to the balance work of open question 33.
41. **Lift-off slows the car 0.36 g at 100 km/h on the new tyre** against 0.27 g before (§14). Is that wanted? The slip limits of the rule that eases engine braking and recovery were set on the old tyre. **Decided by the director, 30 December: keep.**
42. **Wet grip of the version 3 tyre is a choice until package 8**: the friction level fades in a straight line to 1 on a soaked road, which keeps version 2's absolute wet grip. The lab says water should cost more than it did on version 2, so this is the cautious end; the size is package 8's.
43. **The standing car's hold: tested in package 3b** (§8 item 15). The pads being flat was no obstacle: in the last ticks of a stop the hold is the friction limit itself. Not tested: overheated tyres.
44. **The long hot stint** (package 3b). With heat alone the minimum pressure has the most grip at every length. Package 7 must show that a step or two above it pays over a long hot stint, and for that its blistering has to read the bulk of the tread, which the pressure moves by 10 °C, and not the surface, which it moves by 2 °C. If it still does not turn, is that acceptable? The teams run the minimum too.
45. **Where the brakes lock.** A full pedal gives 4.4 g at 280 km/h and locks the fronts from 150 km/h down. "Locks below that" read as "from 280 km/h down" needs 5.7 g at 280 km/h. Which is meant?
46. **Who starts a puncture.** The kernel can leak a tyre (`sim_tire_leak`); nothing calls it. Debris is package 6, contact belongs to the crash code, and the crash code's own sudden puncture of versions 1 and 2 still stands beside it. Should a version 3 circuit turn that one into a leak?
47. **Compound windows** are estimates (C1 94 to 114 °C down to C5 74 to 93 °C). They decide how slow a hard tyre is on its first lap (1.9 % for C1 against C2 here). Pirelli's working ranges for 2026 would settle them.
48. **`paint-road`** needs a row in `SYSTEMS.md` §3 with its picture and its sound, and the generator of package 5 has to lay it on street circuits and crossings.
49. **The generator's rule for a circuit's tyres** is a choice in every limit (§8). On the stored circuits it gives the harder three only to rot-916939. Should the session's road temperature, which is 30 °C everywhere today, vary by circuit before package 9?
50. **Sand under the brakes** stops a car at 0.78 g at 60 km/h, a little less than gravel; its grip of 0.50 has no source. Road-car tests in sand beds would settle it.

## 18. Evidence used

- Kernel sources at `b992c85`: `physics/src/vehicle.c`, `road.c`, `sim.c`; generator `trackgen/`.
- rFactor 2 against Apex: `RF2-RESULTS.md` and Codex's summaries (Formula ISI 2012, dry Portland, single runs). Usable: braking, acceleration, coasting, one steering ramp. Tyre bench data from tTool: not delivered yet.
- Real laps: fastest qualifying laps of 2026 from OpenF1 public telemetry at about 3.7 Hz. Peaks are lower bounds. Suzuka's brake channel is excluded. A qualifying lap starts with a full store, like a ranked Apex run. Licence unchecked.
- **West and Limebeer, "Optimal tyre management for a high-performance race car", Vehicle System Dynamics 60 (2022), doi 10.1080/00423114.2020.1802047**, read in full from the University of Pretoria repository. Tread 0.5 kg at 2.4 kJ/kg K; carcass 9.5 kg front and 11.5 kg rear at 1.6 kJ/kg K; road to tread 12 kW/m²K; tread to carcass 182 to 311 W/m²K; share of sliding power to the tread 0.49 to 0.68; road 35 °C, air 25 °C; wear with sliding power to the power 1.6 against 150 kW; graining and blistering as wear that grows with the square of the distance from 100 °C; tread 5 mm, under 0.4 mm worn per lap; no gas state, because the flow to the gas is the smallest. Their graining and blistering are wear rates, not grip losses: the grip sizes in §8 are ours.
- **Farroni, Giordano, Russo, Timpone, "TRT: thermo racing tyre", Meccanica 49 (2014), doi 10.1007/s11012-013-9821-9**, page read. Three layers (surface, bulk, inner liner), four elements across the width; about 55 % of friction power to the tyre, varying from 0.5 to 0.8; road conductivity 0.55 W/m K. Its tyre material values are not printed.
- **Teodosio and others, Meccanica 56 (2021), doi 10.1007/s11012-021-01310-w**, page read. This is a study of the air inside the tyre, not a second tyre model: six nodes from tread surface to outer rim; tests at 2.0 to 3.0 bar on road-size loads. No capacities.
- **Mavros, "A thermo-frictional tyre model including the effect of flash temperature", Vehicle System Dynamics 57 (2019)**, Loughborough record 9224234: only the record and abstract were read (the page refused access). It supports friction that depends on sliding speed, flash temperature, pressure and road roughness. No number here comes from it.
- **Lambourn and Wesley, TRL PPR496 (2010)**, read. Three motorcycle tyres and one car tyre on a braked trailer wheel at 32, 64 and 100 km/h. Dry: peak about 1.2, locked 0.7 to 0.9. Per tyre, the car tyre on hot rolled asphalt: 0.76 over 0.93 at 32 km/h and 0.73 over 1.12 at 100 km/h. Three more car tyres at 64 km/h: 0.68 over 1.13, 0.70 over 1.15, 0.59 over 1.15. So locked over peak runs from 0.51 to 0.82 and falls with speed. Apex's 0.656 lies inside. Wet at 1 mm of water: locked 0.52 to 0.67 at 100 km/h.
- **Horne and Dreher, NASA TN D-2056 (1963)**, text read: 9 √p knots, p in psi, which is 6.35 √(p in kPa) km/h; valid for smooth tyres, and for treaded ones where the water is deeper than the grooves; minimum depth 2.5 to 10 mm; checked from 24 to 150 psi.
- **Limebeer, Perantoni and Rao, "Optimal control of Formula One car energy recovery systems"**, author's copy in the Oxford University Research Archive (dated 7 March 2016), appendix A and table 3 read from the file's text, in the repair of package 3. The tyre of Perantoni and Limebeer (2014): reference loads 2,000 and 6,000 N; peak longitudinal friction 1.75 and 1.40 at slip 0.11 and 0.10; peak lateral friction 1.80 and 1.45 at 9° and 8°; shape factors 1.9; straight lines between the loads. In the extracted text the column of values stood one row lower than the column of names; the values were taken in their order. Perantoni and Limebeer's own paper (doi 10.1080/00423114.2014.889315) was not opened: the copy found came back empty.
- **`artifacts/apex/TYRE-DATA.md` (30 December)**, read completely for package 3b; its sources were opened by its author, not again here. Used: Ambrož, Trajkovski and Kunc, Sustainability 12 (2020) 1761 (road cars in a circuit's gravel bed: 0.24 g rolling, 0.80 g braked, ruts); Caltrans Traffic Safety Bulletin 24, table 1, after AASHTO 1984 (rolling resistance: pea gravel 0.25, sand 0.15); John Fitch's tests as reported by grandprix.com, 21 August 2000 (one news report); University of Minnesota for MnDOT, report 2025-30, tables 6.2 and 6.3 (wet grip of road markings); Bao and others, Lubricants 13 (2025) 29; Mark Hughes, The Race, 2021 and 2023, and The Race of April 2025 and 13 June 2026 (minimum pressures); Singh and Sivaramakrishnan, arXiv 2305.18422; West, dissertation, University of Pretoria 2020 (wear, graining and blistering rates, for package 7); Pat Symonds, Autosport, 8 December 2024 (1 % of grip is about 0.3 s a lap); Pirelli as reported, one of them second hand (compound steps at Monza 2026); own averages of OpenF1 timing data [M]. The licence question of open question 5 stands for the last.
- FIA Appendix O could not be read (error 404). No video was analysed.

## 19. Review of 30 December

An independent reviewer read the first version and reported 2 blockers, 11 major and 7 minor findings. I re-ran its four scripts through the queue (same numbers), read the code lines it cites, and opened the papers. All findings but the three below were right and are worked in.

**Changed because the reviewer was right**

| Finding | Change |
|---|---|
| No tyre bench, no coverage table, no papers | Package B, §3, §4; papers read, §8 and §18 |
| The store cannot pay for the deployment map | Energy rule of §11 with a lap balance check |
| The map fails its own acceleration check | Taper from 165 km/h; no 90th percentile target below 200 km/h |
| Brake migration numbers give 29 to 87 % margin, not 6 % | 54.5 to 42.5 %, derived from loads, less engine braking |
| Automatic deployment turns a keyboard car | Steering and slip conditions and a ramp in the kernel; three client files added |
| Gravel twice as strong as its target | Digging as a share of static weight; checks in g |
| Run-off as free lap time | Track limit from the file; no grip above 1.00 off the road; cost without wear |
| Grip cut twice for one cause | Combination rule and floor in §2 |
| Gauge or absolute pressure | §8, with a test on the rise |
| Pressure term doubling the load law | Load law kept; pressure term on the deviation only |
| Ranked laps never see most of it; reserved byte | Table in §2; lap log version 3; three-minute checks |
| Bands fold inside hairpins | Bands capped, outer ground grid, agreement run before the format is fixed |
| Aquaplaning check wider than the effect; speed counted twice | Slope check; speed terms dropped from the film loss |
| No weather package | §10 and package 9, ranked rain decided |
| Road passes outside the log; hash; rejoin | §9, package 0 |
| Grid one metre beyond the edge | Three metres, 40 columns |
| Peak power at 11,760 rpm | Corrected to 9,880 |
| Zones not "flash" at 19 s; low pressure a non-choice | 400 J/K zones from the paper; costs of low pressure and a check |
| Crossfall "pulls" | Claim dropped |
| Footprint skip inside washboard | Kept in full there |
| Locked-tyre source mislabelled | PPR496 read and quoted per tyre |

**Where I did not follow the reviewer**

1. **Gravel refit "0.18 plus 0.0045 per m/s".** It gives 0.26 g at walking pace, not 0.4 (0.18 + 0.05 rolling + 0.02), because without downforce almost nothing is left; 0.30 plus 0.001 per m/s meets both targets.
2. **"The formula puts a smooth tyre at only 75 to 78 km/h."** That is what the source states for a smooth tyre in water deeper than 2.5 mm, so it stays, with the depth condition added.
3. **"Use of the tTool bench data."** None exists yet: the delivery folder holds three driving recordings and no `BENCH-DONE.md`, so the plan names the rows that wait for it instead.

## 20. Tyre lab of 30 December: what it changed

`C:/Users/ericr/beamng-mcp/artifacts/apex/RF2-BENCH.md`: Studio 397's tTool, 450 tests on the sample GT slick and 166 on its rain tyre, against Apex's own bench. A GT tyre is not an F1 tyre and rFactor 2 is a model, not a measurement, so only shapes and ratios are taken, and every number below stays an estimate with a better base than before.

| Plan said | Lab shows | Now in the plan | Where |
|---|---|---|---|
| Pressure carries 75 % of the vertical stiffness | 20 to 25 % (+12 % from 145 to 230 kPa) | `k = k0 (0.78 + 0.22 p/p0)` | §3, §8 |
| 0.2 bar less: spring −10 %, patch +5 %, car 5 mm lower at 300 km/h | follows from the row above | −2.9 %, +1.5 %, 1.7 mm | §3, §8 |
| Lower pressure answers the wheel more slowly | cornering stiffness falls 6 to 12 % with *higher* pressure | cornering stiffness times `(k/k0)^-0.8`; response length untouched until a step test exists | §3, §8 |
| Radius grows 3 mm at 340 km/h | 1.3 mm at 300 km/h, the wheel rides 4 to 5 mm higher | 1.3 mm; ride height check widened to 5 mm | §3 |
| Rubber gives −2 to +2.5 % | a span of 2 to 9 %, most at the peak; wet −1 to −4 % | 0.955 to 1.045 dry; wet the other way, 1.016 at green falling steadily to 0.984 at full | §2, §3, §9, `grip_combine.c` |
| Marbles cost up to 8 % | 1.5 to 3.5 % | at most 3.5 % | §3, §9 |
| Today's wet grip is about right | a slick keeps 0.79, 0.70, 0.52 of dry at water 0.2, 0.4, 1; Apex 0.78 at its wettest | target for package 8: damp 0.75 to 0.80, standing water about 0.5 | §3 |
| No rain tyre data | crosses the slick near water 0.2, keeps 0.73 in full water | target for package 8 | §3 |
| Relief is the main difference between asphalts | micro roughness moves grip from 0.97 to 1.60 | the grip column of §6 is the one to get right; **package 1:** a texture number per material, grip of paved materials on the lab's slope 1.25 per unit | §3, §6 |
| Old open asphalt: grip 0.99, wear 1.35 times | wear and grip rise together with the texture | texture 0.27, grip 1.025, wear by the slope 1.07 | §6 |
| Abrasive strip at grip 0.98 | a strip that sharp would grip better than the road | grip stays a choice, lowered to 0.95 because its heat helps a cool tyre | §6 |
| Locked wheel: rFactor 2 flat, Apex drops | tTool drops too: 0.78, 0.61, 0.64 | keep Apex's 0.68 to 0.73 | §3 |
| Pressure and peak grip 0.9 % per 0.2 bar | −0 to −4 % over 0.85 bar | size kept, at the upper end of the lab; exponent corrected from −0.086 to −0.30 to fit the new stiffness law | §3 |
| Load sensitivity 13.8 % per doubling | −24 % from 2,000 to 9,000 N against Apex's −26 % | kept | §3 |

Not decided by the lab: the slip angle and the slip of the peak (open question 13), camber at the limit (package 3). Consequences that are not worked through yet: the green-against-rubbered lap time check of package 6 (1 to 2.5 %) was sized for the smaller rubber span and has to be set again when the field is built; with pressure's dry effects this small, the "quickest pressure inside the range" check of package 3 rests on flexing heat. The assumption that the rubber gain is even on both sides of the session's level (0.955 at none, 1.045 at full) is ours [E]; the lab gives the span, not where the middle lies.
