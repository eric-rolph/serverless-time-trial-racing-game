# Offline setup sensitivity

Two independent adjustments produced consistent, measurable changes on the
flat handling fixture. Moving 4 kN/m of anti-roll stiffness rearward increased
turn response at a given angle. Reducing the coast differential setting increased
rotation after the throttle was released. Both effects held in both directions
on dry and wet surfaces, including the intermediate test speeds.

These are simulated responses from controlled test builds. A faster lap, a higher
grip limit and a match to a real car would each need separate evidence.
The measurement tool leaves the original physics and setup format intact.

## Try it on the circuit

Open **Time trial → Setup → Driving → Practice setup**. Select the bars and differential, then choose **Test drive**. The car also uses the wing, brake balance and final drive shown in Setup. Wing, brake and gearing edits also apply to your next regular start. Restarting an existing test keeps its original settings. Service stops are disabled so a pit visit cannot reset the car during a comparison. Enable the driving line for stock guidance.

The timer stops at the finish. Use **Save test CSV** for telemetry and **Setup → Feedback → More → Save as CSV** for the steering trace. Both filenames identify the weather, wing (w), brake balance (b) and gearing (g) in signed detents, then front and rear bar rates and coast lock. Save both before restarting or changing the car. A partial trace on a later attempt belongs to the current run.

**Restart lap** keeps the clean lap and sector comparisons for this setup. Another **Test drive** begins a fresh comparison. Leaving the track restores the regular car, records and tools. Track limits and rescue contact disqualify a test time. This mode has no replay, ghost competition, medals, submissions or ranking. The optional physics file only downloads after you request it.

## What changed in the test cars

Take the values from **kTuning** in [vehicle.c](../physics/src/vehicle.c).
Use the compiled settings for this build. The rates and lock fractions are
36/18 kN/m and power/coast fractions of 0.40/0.22, with 38 N·m of preload and
2.4 rad/s in the smooth transfer law.

| Independent test | Low | Stock | High |
| --- | ---: | ---: | ---: |
| Front / rear bar rate, kN/m | 32 / 22 | 36 / 18 | 40 / 14 |
| Coast lock fraction | 0.12 | 0.22 | 0.32 |
| Power lock fraction, exploratory | 0.25 | 0.40 | 0.55 |

The first row holds the sum at 54 kN/m. Each bar applies opposite forces
proportional to the left/right difference in suspension compression. With
equal axle tracks, the bars contribute the same combined nominal stiffness
for a common roll angle. Chassis roll and tyre loads can still change.

The front bar alone is 23/34 of the bar rates. Including the wheel springs gives
a nominal front roll stiffness fraction of (23 + 40/2) / (34 + 40/2 + 46/2),
or 55.8%. The measured quantity below is different. For each axle take
**outside tyre load minus inside tyre load** at every tick. Divide the sum of
the front differences over the window by the sum of both axle differences.
Roll centres, tyre and suspension compliance, aero and contact all contribute.

## Repeating the measurements

[setup-sensitivity.mjs](../tools/setup-sensitivity.mjs) reads the packaged
practice kernel and checks its SHA-256 against car-data.js and both local
Worker copies when present. It consumes optional, explicitly supplied local
WASM files and writes a new JSON report with exclusive creation. Every test
uses a fresh track load. No server, display or input device is involved.

### Quick check with the optional practice car

With **worker/public/setup-test/balance.wasm** available, use **--practice**
to compare two independent instances of that file against the original car.
The following PowerShell commands run from the repository root on the shared
PC. Choose unused output paths and run each queue entry in the background.

    $py = (Get-Command python.exe).Source
    $q = Join-Path $env:USERPROFILE 'beamng-mcp/artifacts/pc_queue/q.py'
    & $py $q run --name "Practice bars" --cpu 1 --ram 1.2 --workers 1 -- node tools/setup-sensitivity.mjs bars.json --practice --match
    & $py $q run --name "Practice coast" --cpu 1 --ram 1.2 --workers 1 -- node tools/setup-sensitivity.mjs coast.json --practice --exits

The first command selects 19/15 and 27/7 kN/m with 22% coast. The second
selects 12% and 32% coast with stock bars. The JSON **kernel** entries
identify both signed detents, physical settings and SHA-256. The two test
entries share a binary hash. Each selection is applied after track load
and before tick one. A mid-run adjustment must fail. The tool also resets
each driven instance and replays the original commands with no selector
call. **neutralReplays** counts these extra stock comparisons.

The `balance` suite runs these same two commands. It checks 100 bar
replays, 200 coast and power replays, and 120 extra neutral replays.
A missing turn, a rejected hold, an unmatched steering comparison or
a reversal in the expected direction fails the run. A fixed power trace
is a replay control. The coast measurement uses lift-off only.

| Setting | Mean change from stock | Cases in expected direction |
| --- | ---: | ---: |
| 19/15 bars | +0.0333 g held | 20/20 |
| 27/7 bars | −0.0310 g held | 20/20 |
| 12% coast | +0.3460°/s on lift | 20/20 |
| 32% coast | −0.3070°/s on lift | 20/20 |

Both detents matched all 20 speed and lateral acceleration targets.
These figures describe this car on a flat fixture. They establish
sensitivity and isolation. Independent reference calibration remains
pending. Missing or incompatible practice binaries stop the run. The ordinary stock-only
command and explicitly supplied comparison files work independently.

### Independent constant builds

The baseline in this study was revision 8ad5fe4d31ef69c41e921b7633b8f2625689c670,
Box3D 540ea387b0c02bf714fbfdcc8fb88c039c35fe6f, Emscripten 6.0.2.
The stock rebuild matched the 498,258-byte packaged file byte for byte.

    06f3f4d08ae1bf7b281e4f7728851b3da79c615fc4ebf5acfc7154bb631dfe1b

Use a private copy of the physics sources, headers, pinned Box3D source and
build_wasm.sh for each comparison. First reproduce the packaged stock hash.
Then change only arb_front and arb_rear together, or one of lsd_coast_lock
and lsd_power_lock, in a fresh copy. The rates in the C source are in N/m.
Keep all compiler flags and stock wing, bias and gearing unchanged. Leave these
constant builds outside the game and its asset directories.

Example PowerShell commands from the repository root, with the shared PC
queue and a pre-existing scratch directory in $lab, follow. The output names
must be new. The labels identify source changes supplied by the experimenter.
The tool records each input binary's actual hash.

    $py = (Get-Command python.exe).Source
    $q = Join-Path $env:USERPROFILE 'beamng-mcp/artifacts/pc_queue/q.py'
    & $py $q run --name "Stock handling" --cpu 1 --ram 1.2 --workers 1 -- node tools/setup-sensitivity.mjs "$lab/stock.json"
    & $py $q run --name "Steering sensitivity" --cpu 1 --ram 1.2 --workers 1 -- node tools/setup-sensitivity.mjs "$lab/bars.json" --match "arb19=$lab/arb19/out/sim.wasm" "arb27=$lab/arb27/out/sim.wasm"
    & $py $q run --name "Differential sensitivity" --cpu 1 --ram 1.2 --workers 1 -- node tools/setup-sensitivity.mjs "$lab/diff.json" --exits "coast12=$lab/coast12/out/sim.wasm" "coast32=$lab/coast32/out/sim.wasm" "power25=$lab/power25/out/sim.wasm" "power55=$lab/power55/out/sim.wasm"

### Test design

* Use the same flat oval as car_table.mjs, fresh medium tyres and no wear.
  At 400 Hz the stock car accelerates from rest, shifts automatically and
  settles for two seconds. Replay this entire approach on every car.
* Ramp the steering input over 0.5 s and hold it. The approach gear stays
  engaged. The last two seconds of the five-second turn form the measurement.
  Angles denote the central steering command on the 30° lock. Toe and
  steering geometry affect the actual angle at each contact patch.
  Compute lateral g from the horizontal velocity vector, yaw rate from body
  angular velocity and a separate radius estimate from the path.
* **Fixed** rows replay the same quantized steering, throttle, brake and
  flags on every car. SHA-256 covers the full sequence of four little-endian
  16-bit values per tick. **Trimmed** rows keep the same steering and
  regulate throttle separately to hold speed. Stock supplies the reference
  for both. A separate replay checks the entry, hold and end state hashes
  and selected telemetry for each row within its own kernel.
* **--match** searches quantized final steering near the reference angle,
  with each car regulating speed. It probes a 12.5% bracket and can extend to
  25%. It bisects a rising bracket and replays the selected command. Accept
  only valid holds within 0.003 g and 0.05 km/h of the reference. A negative
  deltaRoadDeg means less steering magnitude for the same target.
* **--exits** forks independent runs after the hold. One closes the throttle
  immediately, the other ramps it to full over 0.25 s. Both retain the
  steering input and measure the next second. The two runs share the same
  steady test and count as one steady condition.

The approach check compares gear, tick, speed, rpm, yaw, position and tyres.
Limits are 0.01 km/h, 1 rpm, 0.01°/s, 0.1 m per axis, 0.02 °C in skin and
core temperature, 10 N per wheel and zero wear. The same controls can yield
slightly different straight-line state hashes between builds. Across both
sweeps, the largest pre-turn differences were 0.00068 km/h, 0.0047 °C in
skin temperature, 0.0027 °C in core temperature and 3 N of tyre load.

Retain the reasons for every rejected hold. The speed must stay within
2 km/h of target. The eight quarter-second lateral means must span at most
0.08 g. Require positive lateral g, yaw within 0.025 rad/s of the path rate,
maximum radial error of 0.3 m, geometry within 0.05 g, positive load transfer
and continuous inside-wheel contact. These are quality filters on the
chosen manoeuvre. A rejected hold is still useful diagnostic data.

## Bar results

Each entry averages the left and right turns. The columns show speed-trimmed
lateral response in g at the same steering command. The last two speed pairs
were reserved to check the trend outside the three speeds used to select
the primary test angles.

| km/h | Surface | Command | 19 / 15 | Stock | 27 / 7 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 100 | Dry | 4.00° | 1.524 | 1.506 | 1.487 |
| 100 | Wet | 3.50° | 1.294 | 1.281 | 1.268 |
| 160 | Dry | 2.50° | 2.070 | 2.042 | 2.016 |
| 160 | Wet | 2.00° | 1.631 | 1.615 | 1.598 |
| 220 | Dry | 2.00° | 3.188 | 3.092 | 3.006 |
| 220 | Wet | 1.50° | 2.369 | 2.315 | 2.268 |
| 130 | Dry | 3.00° | 1.758 | 1.734 | 1.710 |
| 130 | Wet | 2.50° | 1.429 | 1.415 | 1.401 |
| 190 | Dry | 2.25° | 2.559 | 2.513 | 2.472 |
| 190 | Wet | 1.75° | 1.956 | 1.932 | 1.909 |

At 160 km/h in the dry, the measured front transfer shares were 48.25%,
51.33% and 54.48%. Across all 20 directional cases, moving 4 kN/m rearward
reduced the front share by 3.02–3.19 percentage points and increased yaw
rate at 500 ms by 0.097–0.310°/s. The same step forward increased the front
share by 3.07–3.29 points and reduced early yaw by 0.095–0.331°/s.
The smaller of the two changes in held g relative to stock was at least
0.0129 g. Left/right disagreement in the change was below 0.0009 g.

The rearward step also raised the outside rear tyre's mean surface
temperature by 0.19–1.98 °C at the same angle. Higher lateral acceleration
changes the work done by the tyres. This observation cannot predict tyre
life. The result also depends on the speed controller. With stock pedals
the 19/15 car averaged 0.13–0.99 km/h slower than stock during the holds.

Two wider probes used 15/19 and 31/3 kN/m. In the full sweep all 80
speed-trimmed candidate holds passed, with mean speed differing from stock
by at most 0.021 km/h. Two of the 80 fixed-input candidate holds failed.
Both were the 15/19 car at 220 km/h in the dry, averaging 217.75 km/h.
Keep the first experiment to the smaller steps.

## Differential results

At 160 km/h in the dry, after releasing the throttle at 2.5° of steering,
the one-second averages on the same command trace were as follows.

| Coast fraction | Yaw rate, °/s | Outside minus inside rear longitudinal force, N |
| ---: | ---: | ---: |
| 0.12 | 28.86 | −368 |
| 0.22 | 28.58 | −465 |
| 0.32 | 28.33 | −556 |

Across all 20 directional cases, the lower setting increased mean lift-off
yaw by 0.251–0.550°/s and the higher setting reduced it by 0.228–0.468°/s.
Before the lift the maximum difference from stock was below 0.000005 g.
Use the existing torque-sign test to distinguish power from coast. A pedal
position alone cannot identify the sign of axle torque.

Power lock changed the held response but the yaw difference on the throttle
ramp changed sign. On the fixed tape, 0.55 versus 0.40 gave changes between
−0.203 and +0.178°/s. Retain 0.40 until there are representative tests of
power application while unwinding steering, upshifting and using boost.

## Isolation required for any practice prototype

* Keep a separate, explicitly local free-run instance. Retain the original
  binary and its identity everywhere else. The existing practice flag also
  covers wet sessions and the normal lap path can save a personal best
  before checking that flag. The free-run completion path returns before
  building a lap log. Make the decision before selecting a simulator on reset.
* A private setter can accept two independent signed integers in −1…+1 at
  tick zero only. Reject both atomically on error. Validate integers in JS
  before WASM coercion. Track load, reset and grid placement all restore
  neutral values. Apply the selected values after the final reset and before
  the first tick. A pit service retains the selected car.
* The torque split and the implicit wheel-speed solver must use the same
  differential capacity. Altering one calculation alone produces a different
  model. Compare every detent, including the four combinations, against
  independently compiled constants.
* The current LAPLOG v2 records wing, bias and gearing only. Leave the
  reserved byte, verifier and setup signature intact. Exclude private
  practice runs from submissions, queued uploads, standard personal bests,
  sectors, ghosts, drills and replays. Restore the original instance before
  entering any counted, online, race, drill or playback mode.
