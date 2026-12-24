# What real crashes do to drivers, and what the game makes of it

`worker/public/js/injury.js` decides what a crash does to the driver. This page lists the figures behind it, where they come from, how sure
they are, and how the model compares. Real accidents are named by series, year, circuit and speed. Where the address of a source contains the
name of a driver, only the publisher is given. Everything was looked up in December 2026.

Three questions are kept apart:

1. **What does this crash do?** Curves of risk for each way to get hurt, from speed, angle, what was hit and what came into the cockpit.
2. **How often do such crashes happen in real racing?** The mix of crashes that end a race.
3. **How do players crash?** Harder and more often. Nothing is bent to make their figures look better.

The model is right when 1 applied to 2 gives the real figures. `node tools/injury_real.mjs` checks that; `node tools/injury_batch.mjs` counts 3.

## How often drivers are hurt or killed, 2016 to 2026

| Per 1,000 race-ending crashes | Real | 95 % range | Cases | Base |
| --- | --- | --- | --- | --- |
| killed, all classes | 0.20 | 0.02 to 0.73 | 2 | 9,856 crashes, about 116,400 starts |
| killed, F1, IndyCar, F2 and F3 | 0.5 | 0.01 to 2.9 | 1 | 1,956 crashes |
| serious: out for about 60 days or more, race crashes, same four classes | 3.6 | 1.4 to 7.4 (8.1 if counted generously) | 7 | 1,956 |
| a broken bone, same classes (lower limit) | 8.2 | 4.7 to 13.3 | 16 | 1,956 |
| missed at least one race, same classes | 10.2 | 6.2 to 15.8 | 20 | 1,956 |
| any reported injury, IndyCar 2026 | 121 | 33 to 310 | 4 | 33 |

- Share of starts that end in a crash: F1 6.9 %, IndyCar 9.9 %, F2 10 to 11 %, F3 7 to 9.5 %. [F1 2026 season](https://en.wikipedia.org/wiki/2026_Formula_One_World_Championship), [IndyCar box scores](http://www.champcarstats.com/races/202601.htm), [F2](https://en.wikipedia.org/wiki/2025_Formula_2_Championship), [F3](https://en.wikipedia.org/wiki/2025_FIA_Formula_3_Championship), counted over all seasons.
- The two deaths: F2 at Spa in 2019 and Formula Regional at Spa in 2023. Both cars had lost control and were then struck in the side by a following car. [List of deaths](https://en.wikipedia.org/wiki/Driver_deaths_in_motorsport), [FIA on Spa 2019](https://www.fia.com/news/fia-concludes-investigation-formula-2-accident-spa-francorchamps).
- At least seven more drivers died in club, historic and test events in single-seaters, five of them alone against a barrier, a wall or a block. They are not in the rates, because nobody has counted those starts. A plain wall does kill, in older and less protected cars.
- Minor injuries: 50 in 1,030 single-seater starts at Fuji 1996 to 2000, 29 of them bruises and 17 strained necks. [Study](https://bjsm.bmj.com/content/bjsports/38/5/613.full.pdf).

How sure: deaths are well known and few. The crash counts of F4 and the regional series (80 % of the base for deaths) are estimates from retirements, and
injuries there are badly under-reported; the game does not treat the lower classes as safer. Light injuries are a lower limit everywhere.

## What the car and the barriers are tested for

| Protection | Figure | In the model |
| --- | --- | --- |
| nose | 900 kg at 17 m/s, at most 40 g; with a broken tip still 14 m/s | nose and front of the cell take 325 kJ before the footwell moves; less than a third of it when one hard thing (gearbox, trunk, post) meets the nose |
| front of the cell | 900 to 925 kg at 15 m/s, at least 52 g, at most 425 mm | the same 325 kJ |
| side of the cockpit | 300 kN on a pad 225 mm wide, at most 30 mm | a trunk or a post meets 300 kN, another car 650 kN, a flat wall 1,300 kN (the last two are estimates) |
| rear structure | 875 kg at 11 m/s, at most 25 g | 0.5 m of crush |
| roll hoop | 172 kN down | it fails in a very hard landing, the halo is the second line |
| halo | 125 kN for 5 s, mountings 140 kN | a quarter of the blow still reaches the head; damaged by a hard hit |
| head and neck restraint | neck pull at 50 g from 4.98 to 0.93 kN | the same ratio |
| belts | sled test 67 km/h and more than 60 g | 12 cm of ride; weaker after a very hard stop |
| overalls and underwear | 12 s and 5 s of direct flame | seconds in the flames until the hands burn, then the rest |
| tyre wall | three rows stop 780 kg from 80 km/h in 2 m, peak below 30 g; blocks 150 km/h in 4 m, 42 to 46 g | 2.6 m of give when it is pressed flat, 1.6 m at 80 km/h |
| approved energy barriers | nose first at up to 165 km/h with at most 50 g | the game has none of these |
| guard rail | gives up to 0.5 m; one was pierced at 192 km/h and 29 degrees | 0.75 m of give |
| gravel | cars lose 0.3 to 0.6 g in it | the kernel does that |

Sources: [F1 technical rules 2026](https://api.fia.com/system/files/documents/fia_2026_f1_regulations_-_section_c_technical_-_iss_17_-_2026-04-28.pdf), [halo standard](https://www.fia.com/sites/default/files/fia_standard_8869-2018_afp_v1.2.pdf),
[barriers, tyres, concrete](https://www.grandprix.com/features/peter-wright/technical-barriers.html), [barrier standard](https://www.fia.com/file/69427/download), [F1 Sochi 2015](https://www.fia.com/news/auto-18-barrier-breakthrough),
[restraint test](https://wiki.ubc.ca/Documentation:FIB_book/The_Capabilities_of_The_Head_and_Neck_Support_(HANS)_Device_in_Reducing_Acute_Head_and_Cervical_Spine_Injuries_During_High-Velocity_Impacts_in_Motorsports), [overalls](https://www.fia.com/file/70770/download),
[belts](https://hmsmotorsport.com/post/fia-8853-2016-harness-standard), [gravel](https://www.mdpi.com/2071-1050/12/5/1761). F4 cars are tested to lower loads (cockpit side 200 kN); the game has one class of car, close to F1.

## Curves of risk

Chance = 1 / (1 + (half / load) ^ sharp). The load is the mean deceleration in g over the way the body has to stop in (peak on the car = about twice that), less for pulses
shorter than 60 ms. A blow from each direction counts for each part of the body by its own share (`by` in `WAYS`). The curves are wide on purpose: g tells something
about groups, not about one driver. An FIA review of 30 heavy crashes found no link between g and injury at all, and 374 recorded crashes show a clear one between groups.

| Way to get hurt | Tied to |
| --- | --- |
| concussion | head injury in 1.6 % of recorded open-wheel hits below 50 g and 16 % above, 1996 to 2003, spread `sharp` 2.8. The level is set lower for today, because the padding round the head is better since. [Study](https://pubmed.ncbi.nlm.nih.gov/16531891/), [pads](https://pubmed.ncbi.nlm.nih.gov/17458756/) |
| skull base | breaks from 3.1 to 4.1 kN of neck pull; none reported in the studied series since restraints are compulsory. [Study](https://pubmed.ncbi.nlm.nih.gov/27401028/) |
| something meets the helmet | separate from g on the car: F1 Suzuka 2014 had 58.8 g on the car and 254 g at the head |
| vertebrae | more than about 20 g along the spine; tail first is the commonest, nose first rarer and worse, flat landings; the lying seat turns the blow along the spine. [Review](https://journal.aspetar.com/en/journals/volume-1-issue-3/spine-fractures-in-drivers-of-open-wheeled-open-cockpit-race-cars), [38 incidents](https://saemobilus.sae.org/papers/spine-fractures-open-cockpit-open-wheel-race-car-drivers-2006-01-3630). They also happen at low speed: Formula E Berlin 2021, 26 g |
| ribs, lung | F1 Melbourne 2016, 45 and 46 g: ribs and a small collapsed lung |
| pelvis | IndyCar Indianapolis 2017, 118 g at nearly 45 degrees |
| wrist and hand | the wheel throws the hand, at any speed; broken hands were the leading injury in Formula E in 2023. [FIA university](https://fia.university/wp-content/uploads/2026/04/FIAU_SeanP.pdf) |
| foot and leg | nose first into a slow or standing car: F2 Spa 2019, F2 Jeddah 2021, F3 Spielberg 2016, F4 Donington 2017 |
| crushed at the side | no published limit exists for a racing cockpit. Half of the drivers die at 42 cm. Set so that F2 Spa 2019 comes out as it was |
| pierced | a suspension arm at Indianapolis in 2015. Rare; set by judgement |
| torn organs from the stop alone | by judgement between F1 Silverstone 1977 (173 km/h in 0.66 m, survived with many fractures) and road cars, where half die at a change of speed of 90 km/h. [Road data](https://crashstats.nhtsa.dot.gov/Api/Public/ViewPublication/813219) |

Recorded open-wheel crashes give the size of ordinary ones: 202 above 20 g had a mean peak of 53 g and a mean change of speed of 46 km/h, up to 127 g and 113 km/h, mostly
without a significant injury ([study](https://saemobilus.sae.org/papers/biomechanical-analysis-indy-race-car-crashes-983161)); 81 crashes from 2017 to 2019 had a median of 38 g ([study](https://pmc.ncbi.nlm.nih.gov/articles/PMC10155066/)).

## Real crashes and the model

<!-- CASES -->
The outcome that happened is bold; % of 3,000 drivers for each.

| Crash | Unhurt | Bruised | Hurt | Serious | Critical | Dead | Most frequent, AIS 2 and more (%) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F2 2019 Spa, struck at the cockpit, 218 km/h | 0.0 | 0.0 | 1.1 | 7.7 | 33.6 | **57.7** | crush 100, brain 69, ribs 5, cervical 4 |
| F2 2019 Spa, the car that struck, 218 km/h | 0.0 | 16.3 | 49.9 | 33.0 | **0.8** | 0.0 | foot 66, leg 46, brain 5, hand 2 |
| F1 2014 Suzuka, under a crane, 126 km/h | 0.0 | 0.2 | 0.2 | 0.1 | 1.2 | **98.3** | brain 100, foot 23, leg 15, hand 2 |
| F1 2020 Bahrain, rail, 192 km/h at 29 deg, fire | 2.3 | 89.7 | **7.9** | 0.2 | 0.0 | 0.0 | brain 4, hand 1, ribs 1, foot 1 |
| F1 2016 Melbourne, wall, gravel, roll | 0.9 | 81.8 | 16.7 | **0.7** | 0.0 | 0.0 | brain 13, spine 1, cervical 1, hand 1 |
| F1 2007 Montreal, wall, 230 km/h at 30 deg | 0.4 | 85.0 | **14.0** | 0.4 | 0.2 | 0.0 | brain 9, hand 2, ribs 2, arm 1 |
| F1 2015 Sochi, blocks, 150 km/h | **14.5** | 82.4 | 3.1 | 0.0 | 0.0 | 0.0 | brain 1, hand 1 |
| F1 1999 Silverstone, tyres, 107 km/h | 0.7 | 36.7 | 34.3 | **14.9** | 12.5 | 1.0 | brain 39, skull 35, cervical 2 |
| F1 2021 Silverstone, tyres, 51 g (est) | 8.1 | **87.6** | 4.3 | 0.0 | 0.0 | 0.0 | brain 3, ribs 1 |
| F1 2022 Miami, bare concrete, 51 g (est) | 12.5 | **84.6** | 2.9 | 0.0 | 0.0 | 0.0 | brain 2, hand 1 |
| F1 2024 Las Vegas, two walls, 50 g (est) | **10.8** | 85.6 | 3.6 | 0.0 | 0.0 | 0.0 | brain 2, hand 1 |
| F1 2025 Sao Paulo, two walls, 57 g (est) | 6.7 | **88.3** | 4.9 | 0.1 | 0.0 | 0.0 | brain 2, hand 1, foot 1 |
| F1 2026 Suzuka, tyres sideways, 50 g (est) | 5.9 | **89.1** | 5.0 | 0.0 | 0.0 | 0.0 | brain 3, ribs 1, hand 1 |
| F1 2021 Imola, side by side, 30 g (est) | 43.2 | **55.9** | 0.9 | 0.0 | 0.0 | 0.0 | brain 1 |
| F1 2015 Barcelona, wall, about 30 g (est), rare | 45.2 | 53.6 | **1.2** | 0.0 | 0.0 | 0.0 | brain 1 |
| F1 2018 Spa, wheel on the halo, 58 kN | **98.5** | 1.5 | 0.0 | 0.0 | 0.0 | 0.0 |  |
| F1 2018 Abu Dhabi, half a roll | **87.5** | 12.3 | 0.2 | 0.0 | 0.0 | 0.0 |  |
| F1 2022 Silverstone, on the roll hoop (est) | **53.9** | 44.6 | 1.4 | 0.0 | 0.0 | 0.0 | brain 1 |
| F1 2026 Miami, turned over slowly | **95.5** | 4.4 | 0.1 | 0.0 | 0.0 | 0.0 |  |
| IndyCar 2025 Indianapolis, wall, 94 g (est) | 0.2 | **82.7** | 16.6 | 0.6 | 0.0 | 0.0 | brain 9, spine 5, ribs 2, hand 1 |
| IndyCar 2017 Indianapolis, soft wall, 118 g (est) | 0.0 | 53.3 | 41.8 | **4.4** | 0.5 | 0.0 | brain 17, foot 13, ribs 8, leg 6 |
| F3 2016 Spielberg, into a standing car, 192 km/h | 0.0 | 40.2 | 51.8 | **7.8** | 0.3 | 0.0 | spine 39, foot 25, leg 7, brain 3 |
| F3 2016 Spielberg, the standing car | 2.2 | 86.0 | **11.3** | 0.5 | 0.0 | 0.0 | spine 7, brain 4 |
| F4 2017 Donington, into a standing car, 193 km/h | 0.0 | 27.3 | 52.3 | 20.2 | **0.3** | 0.0 | foot 59, leg 30, brain 3, hand 1 |
| F4 2017 Donington, the standing car | 1.2 | **87.6** | 10.6 | 0.6 | 0.0 | 0.0 | spine 7, brain 4 |
| F2 2021 Jeddah, into a stalled car (est) | 1.9 | 86.2 | **11.5** | 0.3 | 0.0 | 0.0 | foot 8, brain 2, leg 1, hand 1 |
| F2 2021 Jeddah, the stalled car (est) | 6.1 | **87.8** | 5.9 | 0.3 | 0.0 | 0.0 | spine 4, brain 2 |
| F2 2020 Sochi, blocks, 195 km/h (est), first car | **29.2** | 68.8 | 2.0 | 0.0 | 0.0 | 0.0 | brain 1 |
| F2 2020 Sochi, blocks, 195 km/h (est), second car | **28.3** | 69.6 | 2.1 | 0.0 | 0.0 | 0.0 | brain 1, hand 1 |
| IndyCar 2023 Mid-Ohio, seven rolls (est) | 9.2 | 83.4 | **7.2** | 0.2 | 0.0 | 0.0 | brain 4, spine 2, arm 1 |
| F3 2019 Monza, off a kerb onto the barrier (est) | 6.3 | 79.5 | **13.3** | 0.9 | 0.0 | 0.0 | spine 11, brain 3 |
| F2 2020 Barcelona, landing after a kerb (est) | 8.1 | 69.1 | **20.7** | 1.9 | 0.1 | 0.0 | spine 23 |
| Formula E 2021 Berlin, start, 26 g, rare | 48.1 | 51.0 | **0.9** | 0.0 | 0.0 | 0.0 |  |
| IndyCar 2026 Barber, backwards, 105 km/h | **56.6** | 42.5 | 0.8 | 0.0 | 0.0 | 0.0 | brain 1 |
<!-- end of CASES -->

Speed, angle or g are published for some of them only; `(est)` marks an estimated change of speed. The list is what the press wrote about, so it holds more bad ends than
chance would give: only the kind of outcome can be compared, never a rate. Not used, because a source was missing or doubtful: 214 g (Texas 2003), 17.7 g (Monza 2020), 78 g (Indianapolis 2004).

## The real mix of crashes

Nobody publishes how hard race-ending crashes are. The mix in `tools/injury_real.mjs` is an estimate tied to what is counted: half of them are touches that break a wing or a wheel;
barriers are hit with a change of speed of 38 km/h in the middle; about 4 % roll over (F1 2014 to 2016: five in 50 races); three known cases in some 9,900 crashes were struck in the side at speed.

<!-- MIX -->
| Per 1,000 race-ending crashes (400,000 drawn) | Model | Real | 95 % range |
| --- | --- | --- | --- |
| killed | 0.32 | 0.2 | 0.02 to 0.73 |
| out for 60 days or more, or grade 3 and more | 4.87 | 3.6 | 1.4 to 8.1 |
| a broken bone (lower limit) | 7.60 | 8.2 | 4.7 to 13.3 |
| missed a race | 10.64 | 10.2 | 6.2 to 15.8 |
| hurt: concussion, broken bone or worse | 10.64 |  | 0 to 121 |

Bruised or strained only 122, concussion 4.3 (17 % of them lost consciousness). Change of speed: half below 20 km/h, 1 in 20 above 72, 1 in 1,000 above 162. Parts of the body among those hurt: head 31 %, back 23 %, chest 11 %, foot 10 %, leg 9 %, hand 8 %, pelvis 5 %, arm 2 %, neck 1 %, belly 1 %.

| Kind of crash | Of 1,000 crashes | Hurt per 1,000 of them | Serious | Dead |
| --- | --- | --- | --- | --- |
| a wing or a wheel broken in a touch | 484.3 | 0 | 0.0 | 0.00 |
| into a barrier | 420.5 | 18 | 7.2 | 0.39 |
| rolls over | 40.1 | 28 | 14.2 | 0.00 |
| launched, lands flat | 12.0 | 72 | 70.9 | 0.00 |
| into a slow or standing car | 20.0 | 13 | 2.9 | 0.00 |
| hit from behind by a fast car | 20.1 | 6 | 3.4 | 0.00 |
| struck in the side by a following car | 0.3 | 504 | 470.1 | 495.73 |
| flies into the catch fence | 0.7 | 207 | 103.4 | 3.83 |
| into a barrier and burns | 2.0 | 85 | 34.7 | 2.48 |
<!-- end of MIX -->

## 230 km/h

What counts is the speed into the wall and the way there is to stop: at 15 degrees 60 km/h go into it, at 30 degrees 115, at 60 degrees 199. The best real case is F1 Montreal 2007: 230 km/h at
about 30 degrees, 75 g, a sprained ankle and a slight concussion. No modern single-seater is known to have been stopped dead from 230 km/h by something that does not move. That row is a judgement.

<!-- SPEED -->
| Crash | Unhurt | Bruised | Hurt | Serious | Critical | Dead | Most frequent, AIS 2 and more (%) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tyre wall, 15 degrees | 89.2 | 10.7 | 0.1 | 0.0 | 0.0 | 0.0 |  |
| tyre wall, 30 degrees | 41.7 | 57.0 | 1.2 | 0.0 | 0.0 | 0.0 | brain 1 |
| tyre wall, 60 degrees | 0.2 | 84.5 | 15.1 | 0.1 | 0.0 | 0.1 | brain 7, hand 3, foot 2, spine 2 |
| tyre wall, 90 degrees | 0.0 | 11.1 | 53.0 | 34.5 | 1.3 | 0.1 | foot 58, leg 50, brain 22, spine 13 |
| steel rail, 15 degrees | 49.0 | 50.4 | 0.6 | 0.0 | 0.0 | 0.0 |  |
| steel rail, 30 degrees | 0.5 | 89.1 | 10.0 | 0.3 | 0.1 | 0.0 | brain 6, ribs 2, hand 1 |
| steel rail, 60 degrees | 0.0 | 0.2 | 4.7 | 58.5 | 36.0 | 0.6 | leg 93, foot 89, brain 35, spine 26 |
| steel rail, 90 degrees | 0.0 | 0.0 | 0.0 | 0.4 | 73.0 | 26.6 | leg 100, foot 99, skull 75, spine 74 |
| bare concrete, 15 degrees | 10.4 | 85.0 | 4.6 | 0.1 | 0.0 | 0.0 | brain 3, hand 1, ribs 1 |
| bare concrete, 30 degrees | 0.0 | 61.6 | 34.8 | 3.2 | 0.3 | 0.0 | brain 19, ribs 11, pelvis 4, hand 4 |
| bare concrete, 60 degrees | 0.0 | 0.0 | 0.0 | 0.4 | 83.7 | 15.9 | leg 100, foot 99, skull 73, brain 59 |
| bare concrete, 90 degrees | 0.0 | 0.0 | 0.0 | 0.0 | 10.4 | 89.6 | leg 100, foot 100, spine 90, organs 89 |
| tree or pillar, nose in the middle | 0.0 | 0.0 | 0.0 | 0.0 | 6.7 | 93.3 | leg 100, foot 100, spine 92, organs 92 |
| tree or pillar, corner of the car, spun round | 0.0 | 0.0 | 0.7 | 28.6 | 70.5 | 0.1 | foot 98, leg 97, brain 15, spine 7 |
| tree or pillar, side of the cockpit | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 100.0 | brain 100, organs 100, crush 100, ribs 100 |
| into the back of a standing car | 0.0 | 9.7 | 42.2 | 46.8 | 1.3 | 0.0 | foot 75, leg 57, brain 5, hand 3 |
| standing, struck from behind | 0.2 | 70.8 | 26.7 | 2.3 | 0.1 | 0.0 | spine 22, brain 8, ribs 1 |
| standing, struck in the side of the cockpit | 0.0 | 0.0 | 0.4 | 2.4 | 19.8 | 77.5 | crush 100, brain 64, ribs 17, pelvis 7 |
| standing, struck in the side at the engine | 0.1 | 82.6 | 16.6 | 0.7 | 0.1 | 0.0 | brain 9, ribs 3, hand 2, foot 1 |
| rolls over four times on grass | 24.4 | 71.3 | 4.2 | 0.1 | 0.0 | 0.0 | brain 2, spine 2 |
| rolls, then its side meets a tree at 90 km/h | 0.0 | 0.0 | 0.0 | 0.0 | 0.7 | 99.3 | crush 100, brain 97, ribs 62, pelvis 45 |
| flies one metre high and lands flat | 46.3 | 51.4 | 2.2 | 0.2 | 0.0 | 0.0 | spine 2 |
| flies three metres high and lands flat | 4.7 | 61.1 | 30.0 | 4.0 | 0.1 | 0.0 | spine 34 |
| a loose wheel at the halo | 14.1 | 75.2 | 10.4 | 0.2 | 0.0 | 0.0 | brain 10 |
| the same without a halo | 0.0 | 0.0 | 0.0 | 0.0 | 0.1 | 99.9 | brain 100, foot 1 |
<!-- end of SPEED -->

## Players

| Players' accidents, 10 circuits | Count | Unhurt | Bruised | Hurt | Serious | Critical | Dead |
| --- | --- | --- | --- | --- | --- | --- | --- |
| mistakes near the limit, a tenth as often elsewhere | 13439 | 68.1 % | 27.5 % | 3.0 % | 0.72 % | 0.54 % | 0.16 % (21) |
| mistakes spread evenly over the lap (`--anywhere`) | 17048 | 65.1 % | 29.4 % | 3.0 % | 0.94 % | 1.3 % | 0.45 % (76) |

| Per 1,000 accidents | Near the limit | Spread evenly | Near the limit, at real speeds | Real, 95 % range |
| --- | --- | --- | --- | --- |
| dead | 1.6 | 4.5 | 0.5 | 0.02 to 0.73 |
| out 60 days or grade 3 | 21 | 30 | 9.2 | 1.4 to 8.1 |
| a broken bone | 34 | 43 | 14 | 4.7 to 13.3 |
| missed a race | 42 | 52 | 17 | 6.2 to 15.8 |

An accident here is a change of speed of 3 m/s or more. "At real speeds" counts each accident as often as real cars hit something that hard; what is left above the
range comes from what stands beside the game's roads (bare walls, steel rails, trees) and from nose first hits being more frequent.

Nose first into things at rising speed, from the game's own physics, 200 each, % (hurt or worse, and dead):

| Into | 54 km/h | 108 km/h | 162 km/h | 216 km/h | 260 to 288 km/h |
| --- | --- | --- | --- | --- | --- |
| tyres | 0, 0 | 1, 0 | 11, 0 | 76, 0 | 100, 1.5 |
| steel rail | 1, 0 | 15, 0 | 100, 0 | 100, 11 | 100, 79 |
| bare concrete | 2, 0 | 59, 0 | 100, 3.5 | 100, 75 | 100, 100 |

Side of the cockpit first:

| Into | 54 km/h | 108 km/h | 180 km/h | 270 km/h |
| --- | --- | --- | --- | --- |
| tyres | 1, 0 | 2, 0 | 39, 0 | 95, 10 |
| steel rail | 1, 0 | 24, 0 | 98, 22 | 100, 81 |
| bare concrete | 6, 0 | 54, 1 | 100, 42 | 100, 100 |
| tree | 97, 5.5 | 100, 100 | 100, 100 | 100, 100 |

## Afterwards

| | Real | Source |
| --- | --- | --- |
| who dies of what | worst grade 4: 17 %, 5: about 57 %, 6: nearly all (belted road drivers). With a doctor there after a minute and a half the game loses 2 to 5 % and about 60 %; the first is lower by judgement, because help is so near | [study](https://doi.org/10.1080/15389588.2017.1355053) |
| first help | medical car after 11 s at best, 1 to 2 minutes is normal | FIA, Bahrain 2020 and [Spa 2019](https://www.fia.com/news/fia-concludes-investigation-formula-2-accident-spa-francorchamps) |
| getting out | 91 % by themselves; splint or short board about 2 minutes; at once with no answer or a fire; trapped legs 12 minutes to 2 hours. Lifting out with the seat ended in 2026 | [Silverstone](https://www.fia.com/sites/default/files/auto-medical-6.pdf), [FIA](https://www.fia.com/news/rapid-responders-how-new-tools-and-technologies-are-helping-improve-motor-sport-medicine) |
| concussion | signs can come hours later; 14 to 21 days off at least, some never return | [FIA](https://www.fia.com/sites/default/files/auto-medical-2.pdf), [FIA](https://api.fia.com/sites/default/files/auto_medical_12_0.pdf) |
| cracked vertebra | six weeks to three months; with surgery about four months | F3 2019 and 2026, W Series 2021, F3 2018 |
| hand or wrist | none to five races, about eight weeks | F1 Zandvoort 2023, Formula E Mexico 2023 |
| pelvis | 14 weeks | IndyCar Indianapolis 2017 |
| ribs, small lung injury | one race to several weeks | F1 Melbourne 2016, F3 Melbourne 2026 |
| foot | days to one race | F2 Jeddah 2021, IndyCar Indianapolis 2026 |
| both legs | 2.5 to 18 months | endurance Spa 2018, F2 Spa 2019 |
| burned hands | the last two races of the season | F1 Bahrain 2020 |

Times out come from news about single cases, not from a study.
