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
Σ_front [ Fy · (pneumatic_trail + caster_trail) + s · Fx · scrub_radius ] / steering_ratio
```

Here `s` is the sign of local hub X, positive on the driver's left.
The front slots are FR then FL. Symmetric braking cancels the scrub
terms, and a difference in braking forces produces a signed contribution.
Pneumatic trail falls as the patch slides. The AR-01 uses 25 mm of
mechanical trail, 8 mm of scrub radius and a 13:1 steering ratio.

## Native output

The Windows client uses DirectInput constant force. The render loop
samples the latest rack torque once per frame. The configured update
rate is a maximum, and the client skips unchanged commands. Other
platforms currently run without native force output.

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

The browser has an opt-in experimental Fanatec path through WebHID.
The normal Gamepad API handles inputs separately. Output follows rendered
frames and is rate limited to 125 updates per second during driving.
The browser scales low-speed demand from zero at 1.5 m/s to full at
4.5 m/s. Its default gain is 0.8 and its normalization scale is 18 N·m.

Both clients apply soft limiting above 85% normalized demand. In the browser
the **F** meter shows the magnitude of the last command and turns red when
demand before compression reaches full scale. This is a software signal.
The game does not measure output torque at the physical rim.

Force feedback reads the simulation without changing it. Only the driver's
subsequent inputs can affect the recorded lap.
