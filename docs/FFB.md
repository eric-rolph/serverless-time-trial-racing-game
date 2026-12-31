# Force Feedback — research & integration design

Surveyed 2026-07-07. Goal: physics-derived FFB for direct-drive wheels
(Fanatec CSL DD) in the native Rust client.

## Reference projects

| project | what its FFB model does | config parameters worth copying |
|---|---|---|
| [irFFB](https://github.com/nlp80/irFFB) (C++, iRacing) | Feeds 360 Hz *steering-column torque* telemetry straight to the wheel as DirectInput constant-force updates; upsampling + low-latency digital filters over the sim's 60 Hz output | max force (Nm), min force floor, damping (applied near lock stops), reduce-at-standstill (anti-oscillation), understeer/SoP effects |
| [LMUFFB](https://github.com/coasting-nc/LMUFFB) (Le Mans Ultimate) | Steering **rack torque** as the base signal; adds processing on top | gain, rear-align-torque weight, dynamic slope detection (tire saturation), torque anticipation from **pneumatic-trail drop**, damping, smoothing, vibrotactile layers |
| [OpenFFBoard](https://github.com/Ultrawipf/OpenFFBoard) (firmware) | The device side: universal FFB interface implementing the USB PID device class | effect gains per class (constant/spring/damper/friction/inertia), rotation range, endstop behavior — a good checklist of what effects a wheel consumes |
| [unity-ffb](https://github.com/skaughtx0r/unity-ffb) / [SimSteeringTest](https://github.com/amcgee7/SimSteeringTest) | Minimal DirectInput FFB host examples (effect acquisition, constant force + spring updates, focus-loss reacquisition) | the plumbing patterns, incl. the classic re-acquire-on-focus-loss bug |

## Rack torque

The brush patch supplies longitudinal force `Fx`, lateral force `Fy` and
pneumatic trail at 1,600 Hz. The kernel averages four substeps and reports
one simulated steering torque in N·m per 400 Hz physics tick through
`sim_ffb_torque()`.

```text
Σ_front gain · [ Fy · (signed_trail + caster_trail) + (s · Fx + Fz · sin(KPI) · sin(steer)) · scrub_radius ] / steering_ratio
```

Here `s` is the sign of local hub X, positive on the driver's left.
The front slots are FR then FL. Each wheel's linkage gain is the derivative
of its Ackermann angle with respect to virtual central steer. Signed trail
follows rolling direction, while caster stays fixed to the upright.
With the rack straight, symmetric braking cancels the scrub
terms, and a difference in braking forces produces a signed contribution.
Pneumatic trail falls as the patch slides. The AR-01 starts with 20 mm of
mechanical trail, 18 mm of scrub radius and 9 degrees of kingpin inclination.
The effective mechanical trail decreases under dive. See the [tyre model](TIRE-MODEL.md#3-steering-feedback).

The central lock of 30 degrees and the 11.4:1 rack give 342 degrees of nominal
rim movement each way. In the run and lap CSVs, `steer_wheel_deg` estimates the
angle from the quantized steering command and the mapping active at that tick.
A 540° wheel reaches full lock at ±270°. Classic allows up to ±390° on wide
rigs. Without an active rim or a configured range the estimate uses ±342°.
This column cannot measure hand position or overtravel at the soft stop.
The columns `rack_nm` and `ffb_nm` retain raw signed simulated steering torque
before shaping and gain. See [steering calibration](DRIVING-GUIDE.md).

## Native output

The Windows client uses DirectInput constant force. It filters signed torque on
every physics tick and averages those samples over the output interval.
The render loop sends at most one ordinary update per frame, limited by
the configured rate. Losing focus, a long frame or finishing a lap clears
the accumulator and requests zero. A steady nonzero command is refreshed
after 100 ms at the next eligible opportunity. The DirectInput effect
requests a 250 ms lifetime. Firmware and driver behavior can vary. Other
platforms currently run without native force output.

### Physical wheel range

On Windows, add `--input wheel --wheel-range-deg 900` to a native `race`
command for a wheel configured in its driver for 900° lock to lock. Supply
the actual total range, from 180° to 2520°. The option leaves the device
settings alone. Without it the existing steering and force settings apply.

This mode requires one identifiable USB force-feedback wheel classified as
a driving device by DirectInput, a unique matching vendor and product in
gilrs, and a mapped horizontal steering axis (`leftstickx` or `rightstickx`).
An unsupported or ambiguous match stops setup. A handheld controller cannot
stand in for the wheel. Drivers that expose only a joystick cannot use this
option. Only the selected rim axis bypasses the thumbstick dead zone and
jitter filter, keeping small movements and the configured lock angle intact.
The calibrated controls wait for the first axis reading. If the driver
only reports changes, turn the wheel slightly to supply it.

The car reaches full steering at ±342° or at the physical stops on shorter
ranges. At ±342° a 900° wheel still has 108° each way. Only local feedback
sees that extra travel and applies the progressive soft stop. The simulator
and lap log receive the same bounded command. A 540° wheel uses ±270° with
no extra travel. Losing focus, keyboard takeover or loss of the active wheel
requests zero force. Restart the driving session after unplugging the wheel.
The existing gain, rise limit and `--no-ffb` still apply.

### Native force settings

The client reads `ffb.toml` from its configuration directory at startup
and writes the defaults on first run. The `--no-ffb` flag overrides the
file. The torque scale normalizes simulated demand. The physical base
has its own output settings.

```toml
[ffb]
enabled      = true
max_torque_nm = 18.0   # rack torque normalization scale
gain          = 0.85
min_force     = 0.02   # deadzone-crossing floor (belt-drive rigs need more)
damping       = 0.10   # reserved
friction      = 0.03   # reserved
smoothing_hz  = 120    # 1-pole low-pass on rack torque
standstill_reduction = true   # fades in from 0.8 to 4.0 m/s
kerb_vibration_gain  = 0.5    # reserved
understeer_drop      = 1.0    # reserved
invert               = false
update_hz            = 400    # upper bound on effect updates
```

## Browser output

The browser has experimental WebHID output for Fanatec, Logitech and
USB HID PID constant-force devices. The input bindings can use either
the Gamepad API or the same open HID connection. During active driving,
the client checks for pending samples every 5 ms as well as on rendered
frames. Ordinary reports are at least 5 ms apart with the timer active,
8 ms otherwise. Actual output depends on fresh samples, browser scheduling
and the device. These intervals do not measure the wheel's response.
The browser scales low-speed demand from zero at 1.5 m/s to full at
4.5 m/s. It filters at each 400 Hz tick, integrates signed torque and
divides by elapsed simulation time when a write is available. The
settings panel starts at 30% strength and an 18 N·m scale, adjustable from
5 to 50 N·m. A standalone `FanatecFFB` instance starts at 80% strength.
A slow write postpones the next driving command. A release bypasses that
gate. A 100 ms timer requests neutral on stale output, but cannot run
if the browser event loop is blocked. No software timer guarantees release.

### Wheel damping in a race

The WebHID damper and the resistance beyond full lock follow the local
rim. The browser measures the change between rim readings on the display
clock. During an online race the car can still be applying steering from
an earlier input. Replaying that old motion through the damper can push
in the direction your hands are turning.

At the next permitted output, Apex uses the most recent rim motion.
It still averages the simulated rack and road forces over the verified
physics ticks. If the steering device disappears or its last reading is
at least 100 ms old, the next reading establishes a new starting position.
Neither steering commands nor replay timing change.

When steering input is known above 8 m/s, the 400 Hz Seat-of-Pants
yaw-rate gyro subtracts 72% of the expected clean-corner yaw rate while
turning in the same direction, keeping steady-state corners quiet while
leaving oversteer catches at full lead. `FanatecFFB` also supports a
`pureRack` flag that bypasses synthetic kerb, lockup, scrub, understeer
and gyro cues when enabled. In the wheel settings, choose **Pure rack** to
use this path. Steering stops, damping and the hardware limits remain active.
The gyro setting is disabled until you switch the extra cues back on.

### Startup, steering reversals and release

The browser checks the age of the oldest buffered sample against the
monotonic clock as well as checking accumulated simulation time. After a
stall, the first output opportunity discards expired samples. A request
for neutral can go out while an earlier write is still pending. Release
clears pending effects, steering velocity, the last road and grip values,
and live load and clipping meters. Session peak and clipping duration stay
available for review.

On the driving path, torque starts at zero after connection or release.
The first rise uses at most one report interval of the 380 N·m/s simulated
rise limit. When the signed ramp would keep pulling in the previous
direction after a reversal, the client sends neutral until the ramp reaches
the new side. The same applies when the newest filtered rack sample has
reversed and outweighs the other road cues in that interval. When demand
holds steady but the output is still rising, the client sends intermediate
steps through the same rate and pending-write checks. Those steps cannot
exceed the held target or postpone the 50 ms refresh.

These measurements used a software endpoint with a controlled clock and
default settings. Command magnitude is a percentage of full software output.

| Test signal | Previous | Current |
| --- | ---: | ---: |
| First 2.5 ms sample at 120 N·m | 74.73% | 4.22% |
| One 16 N·m tick buffered at 1 ms and flushed at 175 ms | 53.31% | 0% |
| Zero input after releasing combined kerb, yaw, lock and soft-stop cues | 60.39% | 0% |
| Frames still holding the old direction after a +24 to −24 N·m change | 33.33–44.44 ms | 0–6.06 ms |

The reversal test covered 30, 50, 60, 90, 100, 120, 144, 165 and 240 fps
with 5 and 8 ms report intervals. The old direction ends at the first
eligible report. The opposite command waits for the signed ramp. These
figures describe software scheduling. Actual rim response remains unmeasured.

With samples and output checks every 2.5 ms, a constant 24 N·m input
reached 99.5% of steady output in 45 ms with a 5 ms report interval and
52.5 ms with an 8 ms interval. A full reversal took 87.5 and 82.5 ms
respectively. The first available frame and the phase of each hold affect
these times.

### Weight of the wheel

The steering load grows with speed. A simulated 30.9 N·m in a fast corner
on the GP guide lap left too little room for additional road cues. With
driving hints the browser now applies the following curve before adding
the other effects. A bare `sample(torque, dt)` still bypasses this shaping.

```text
wheel = 1.25 · rack / √(1 + (rack / 16)²)
```

### Reducing clipping in the browser

In **Setup → Feedback**, **Reduce clipping** estimates a scale from this run.
It can raise **Strongest force** to reduce demand. It never lowers the scale
or changes **Strength**. If there is too little evidence, it keeps the current
settings. A wheel connection is optional.

Drive several loaded turns above 54 km/h. The estimator needs four seconds
in total and at least one second each way. It counts continuous quarter-second
blocks with at least 2% steering and 4 N·m of simulated torque. It skips impacts,
damaged cars, excursions, pit pavement and the next half-second of recovery.
These thresholds are software filters. Every sample still appears in the run CSV.

The estimate uses the 98th percentile of block medians of absolute rack torque.
It applies the wheel curve above, multiplies by the greater of unity and
the selected gain, divides by 0.92 and rounds up to the next 0.5 N·m step.
This leaves room for other signals without cancelling a low strength setting.
Road effects or a harder corner can still cause clipping. Check **Output now**
under **More**.

The following software tests start at 18 N·m. The straight holds 0.01 N·m for
one second at 25 m/s. The corner fixture holds ±30.9 N·m for three seconds each
way. After calibration, a separate steady input at 50 m/s drives a mock endpoint.
The percentages are decoded command magnitudes. Physical wheel torque is unknown.

| Calibration | Strength | Separate rack input | Previous command | Current command |
| --- | ---: | ---: | ---: | ---: |
| Straight | 30% | 12 N·m | 72.0% | 20.0% |
| Straight | 80% | 12 N·m | 100.0% | 53.3% |
| Corners | 30% | 25.5 N·m | 21.2% | 26.1% |
| Corners | 150% | 25.5 N·m | 98.3% | 87.6% |

The previous corner estimate hit its 24 N·m limit in both rows. The new
estimate gives 19.5 N·m at 30% and 29 N·m at 150%. The first retains more
of the starting command. The second brings pre-compression demand below
full scale. See `worker/test/rack-auto.test.js`.

### Guided lap

The GP guide used 1.45 times its normal pace and the default settings in
`node tools/feedback-regression.mjs lap`. Commands are shares of full output.
These are simulated commands to a mock endpoint. A real base can respond differently.

| GP lap | Previous curve | Current curve |
|---|---:|---:|
| Peak wheel command | 0.926 | 0.838 |
| Slow, medium and fast corner medians | 0.58, 0.65, 0.80 | 0.56, 0.62, 0.74 |
| Time at full scale | 0 s | 0 s |
| Peak high-frequency pad motor | 0.542 | 0.649 |

For a spinning rear tyre on launch, the pad estimates tread speed from the
positive slip ratio up to the full-spin threshold. It only uses that extra
detail on a loaded wheel, above 1.5 m/s and below 9 m/s. On pads with impulse
triggers the right trigger keeps its separate traction cue. A fresh gearshift
pulse now starts at the same strength regardless of the previous frame's length.

### Living road

On a circuit with a living road ([ROAD-SURFACE](ROAD-SURFACE.md) §8) the road reaches the rack through the tyres: on straights the simulated torque between 25 and 100 Hz is 0.14 to 0.48 N·m on the six stored circuits, where the older road gave 0.03 to 0.26. Three things follow in `ffb.js`.

- **Less of what stood in for the road.** The kerb punch (up to 2.6 N·m from the difference of the two front springs) is at 0.4 and the suspension jolt at 0.5 of what they were. Both were made for a road that gave the rack nothing; at full strength they would now say everything twice. The cues that tell of grip (lock, scrub, understeer lightness, the gyro) are as they were.
- **The grain.** A report carries the mean torque of its interval. At one report every 5 to 8 ms nothing above 60 to 100 Hz arrives, and the stones of a surface pass far faster. So the grain has a small voice of its own: 24 to 52 Hz rising with speed, two partials and a slow wander so that it is never a tone, as strong as `sim_tire_texture` says the ground is rough, by the root of the front tyres' load and by speed: 0.09 N·m at its peak on bedded-in asphalt at 4 kN [C]. It swings around zero.
- **The kinds of kerb.** The ribs of a rumble strip lie 0.30 m apart: 56 a second at 60 km/h, 185 at 200. The tyre swallows most of that and the reports the rest, so from 80 km/h on a strip felt like flat paint. Each kind therefore has a small voice (`_kerbTorque`), chosen by `sim_tire_material` under the front tyre that presses harder on a kerb, and it is the rhythm that tells them apart: flat paint a short tick 3 to 6 times a second (0.14 N·m), teeth a knock and a gap as long, 7 to 9.5 times a second (0.70), a rumble strip a hum without a gap at 30 to 36 Hz (0.65), a sausage two thumps and a rest, 3.4 to 4.6 times a second (1.00) [C]. All swing between 20 and 40 Hz around zero, by the root of the tyre's load (0.71 to 1.22 of the strength at 4 kN); a beat begins with a push away from the kerb. The grain steps back to a fifth on a kerb. Measured through the real `ffb.js` at 100 reports a second, the same strips driven as rumble and as flat paint (six circuits, middle values, command between 20 and 45 Hz in % of full): 1.49 against 0.44 at 60 km/h, 1.38 against 0.59 at 100, 1.78 against 0.92 at 150, 2.51 against 1.24 at 200 (kernel `b250cda5`). Without the voice, on the kernel before, the first numbers were 0.82, 0.79, 1.17 and 2.07.
- **Pure rack** stays clean: none of the cues, no grain, no kerb voice.

What the path to a wheel really carries is now counted as it happens: `reportHz` (reports per second that left, smoothed over about twenty) and `writeMs` (how long a write took). With a software endpoint that takes 1.5 ms per write, 8 ms asked for gives 105 reports a second. **No real wheel has been measured.** Until one is, the 125 to 200 reports a second of this document are what the code asks for, not what a base receives, and the pitch of the grain is a choice that has to be made again by hand.

The pad gets the same grain on its light motor (`haptics.js`, at most 0.16 of full, by texture and speed). It has the same four rhythms for the kinds of kerb (`kerbGate`, `kerbBeat`, `PAD_KERB`), because at speed the springs hardly move on a strip and both motors stood still; a trigger of the side that is on the kerb takes part where a pad has them. Its bumps come from the kernel's spring travel, as before.

### Short signals

`haptics.js` gives four signals to whatever the driver holds: the wheel, the
pad's motors or a phone. `CarSignals` watches the car once per tick and finds
three of them; the track limits come from the page.

| signal | when | wheel | pad | phone |
|---|---|---|---|---|
| `lock` | a front wheel stops under the brakes | the shudder it had before | one low thud | 22 ms |
| `wing` | the rear wing has opened | one tick, 34 Hz | one light tick | 12 ms |
| `empty` | the battery has run out | two ticks, 22 Hz | two light ticks | 12 ms |
| `limit` | beyond the track limits | two beats, 15 Hz | two low beats | 40 ms |

On the wheel a signal swings around zero, so it cannot pull to a side.

`node tools/feedback-regression.mjs lap` drives that lap without a browser. It
fails when a peak moves by more than 10%, when the output reaches full scale,
when the wheel does not get heavier with speed, or when it is not neutral after
a pause, the finish and a crash.

The Feedback tab shows the peak delivered-interval demand before gain
and the fraction of measured simulation time at full pre-compression
demand. The graph and CSV separately show raw simulated torque,
including when no output device is present. See [benchmarks](DYNAMICS.md).

Both clients apply soft limiting above 85% normalized demand. In the browser
the **F** meter shows the magnitude of the last command and turns red when
demand before compression reaches full scale. This is a software signal.
The game does not measure output torque at the physical rim.

Force feedback reads the simulation without changing it. Only the driver's
subsequent inputs can affect the recorded lap.
