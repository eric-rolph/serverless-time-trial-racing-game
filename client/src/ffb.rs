//! Native force feedback — DirectInput8 constant-force output (docs/FFB.md).
//!
//! Signal path, sampled at each fixed step:
//!   kernel `sim_ffb_torque()` (steering rack torque, Nm, 400 Hz native)
//!     -> 1-pole low-pass at `smoothing_hz`
//!     -> signed average over all ticks in the output interval
//!     -> gain / max_torque_nm, soft knee, min_force floor, invert
//!     -> DirectInput once per eligible frame, capped at `update_hz`
//!
//! The DirectInput plumbing is Windows-only (`device` module below); every
//! other platform gets a stub whose `open` fails, so the client runs normally
//! with one warning. FFB is strictly read-only on sim state — it can never
//! feed back into the input log except through the driver's hands.

use std::time::{Duration, Instant};

use serde::Deserialize;

/// DirectInput nominal full-scale force (DI_FFNOMINALMAX).
pub const DI_MAX_MAGNITUDE: f32 = 10_000.0;

/// Normalized outputs below this are treated as zero instead of being lifted
/// to the min_force floor — keeps numeric noise from buzzing the wheel.
const MIN_FORCE_NOISE_EPS: f32 = 1e-4;

// ---------------------------------------------------------------------------
// Config (ffb.toml — docs/FFB.md §3)
// ---------------------------------------------------------------------------

/// `[ffb]` table of ffb.toml. Unknown keys are ignored (forward compat);
/// missing keys take the defaults below, which match docs/FFB.md §3.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default)]
pub struct FfbConfig {
    pub enabled: bool,
    /// Simulated steering torque at full demand with unity gain, in Nm.
    pub max_torque_nm: f32,
    /// Overall strength multiplier applied before clipping.
    pub gain: f32,
    /// Deadzone-crossing floor as a fraction of full force.
    pub min_force: f32,
    /// Steering-velocity damping gain (0..1; 0.10 nominal matches browser DSP).
    pub damping: f32,
    /// Smooth Coulomb steering-column friction gain (0..1).
    pub friction: f32,
    /// 1-pole low-pass cutoff (Hz) on rack torque.
    pub smoothing_hz: f32,
    /// Fade steering torque between 0.8 and 4 m/s.
    pub standstill_reduction: bool,
    /// High-pass asymmetric front kerb bump-steer vibration gain (0..2; 0.5 nominal).
    pub kerb_vibration_gain: f32,
    /// Front high-slip understeer lightness attenuation gain (0..2; 1.0 nominal).
    pub understeer_drop: f32,
    /// Flip force direction if the wheel pulls the wrong way.
    pub invert: bool,
    /// Max DirectInput effect updates per second.
    pub update_hz: f32,
}

impl Default for FfbConfig {
    fn default() -> FfbConfig {
        FfbConfig {
            enabled: true,
            max_torque_nm: 18.0, // rack Nm at full output; 8.0 clipped past ~1 deg slip
            gain: 0.85,
            min_force: 0.02,
            damping: 0.10,
            friction: 0.03,
            smoothing_hz: 120.0,
            standstill_reduction: true,
            kerb_vibration_gain: 0.5,
            understeer_drop: 1.0,
            invert: false,
            update_hz: 400.0,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
struct FfbFile {
    #[serde(default)]
    ffb: FfbConfig,
}

/// Commented default config written on first run. Kept in sync with
/// `FfbConfig::default()` by a unit test.
pub const DEFAULT_FFB_TOML: &str = r#"# sttr-client force feedback (docs/FFB.md §3).
# Kernel steering torque sampled at 400 Hz
#   -> 1-pole low-pass at smoothing_hz, signed output interval average
#   -> * gain / max_torque_nm, soft knee above 85%
#   -> min_force floor, invert
#   -> DirectInput constant force in [-10000, 10000], capped at update_hz.
# Delete this file to regenerate the defaults.

[ffb]
enabled = true

# Simulated steering torque at full demand with unity gain, in Nm.
# The physical base has its own torque settings.
max_torque_nm = 18.0

# Overall strength multiplier applied before clipping.
gain = 0.85

# Deadzone-crossing floor as a fraction of full force: any nonzero output is
# lifted to at least this. Direct drives want ~0; belt/gear rigs need more.
min_force = 0.02

# Steering-velocity damping and smooth Coulomb column friction layers.
damping = 0.10
friction = 0.03

# 1-pole low-pass cutoff (Hz) on rack torque before it reaches the wheel.
smoothing_hz = 120

# Fade steering effort at low speeds.
standstill_reduction = true
# 400 Hz tactile DSP: asymmetric front kerb bump-steer & front understeer drop.
kerb_vibration_gain = 0.5
understeer_drop = 1.0

# Flip force direction if the wheel pulls the wrong way.
invert = false

# Max DirectInput effect updates per second (the driver coalesces).
update_hz = 400
"#;

fn clamped(name: &str, v: f32, lo: f32, hi: f32) -> f32 {
    if !v.is_finite() {
        eprintln!("ffb.toml: {name} is not a finite number; using {lo}");
        return lo;
    }
    let c = v.clamp(lo, hi);
    if c != v {
        eprintln!("ffb.toml: {name} = {v} outside [{lo}, {hi}]; clamped to {c}");
    }
    c
}

impl FfbConfig {
    /// Parse the `[ffb]` table out of a toml string and clamp every field
    /// into a sane range (a hostile config must never panic or divide by 0).
    pub fn from_toml_str(s: &str) -> anyhow::Result<FfbConfig> {
        use anyhow::Context;
        let file: FfbFile = toml::from_str(s).context("parsing ffb.toml")?;
        Ok(file.ffb.sanitized())
    }

    fn sanitized(mut self) -> FfbConfig {
        self.max_torque_nm = clamped("max_torque_nm", self.max_torque_nm, 0.5, 50.0);
        self.gain = clamped("gain", self.gain, 0.0, 3.0);
        self.min_force = clamped("min_force", self.min_force, 0.0, 0.5);
        self.damping = clamped("damping", self.damping, 0.0, 1.0);
        self.friction = clamped("friction", self.friction, 0.0, 1.0);
        self.smoothing_hz = clamped("smoothing_hz", self.smoothing_hz, 1.0, 1000.0);
        self.kerb_vibration_gain = clamped("kerb_vibration_gain", self.kerb_vibration_gain, 0.0, 2.0);
        self.understeer_drop = clamped("understeer_drop", self.understeer_drop, 0.0, 2.0);
        self.update_hz = clamped("update_hz", self.update_hz, 10.0, 1000.0);
        self
    }

    /// ffb.toml lives next to the signing key in the OS config dir.
    pub fn config_path() -> anyhow::Result<std::path::PathBuf> {
        Ok(crate::signing::config_dir()?.join("ffb.toml"))
    }

    /// Load ffb.toml; on first run write the commented default file. Any
    /// failure (unreadable, malformed) logs a warning and returns defaults —
    /// a broken config must never take the race down.
    pub fn load_or_create_default() -> FfbConfig {
        let path = match Self::config_path() {
            Ok(p) => p,
            Err(e) => {
                eprintln!("ffb: {e:#}; using default config");
                return FfbConfig::default();
            }
        };
        if path.exists() {
            return match std::fs::read_to_string(&path) {
                Ok(s) => match FfbConfig::from_toml_str(&s) {
                    Ok(cfg) => cfg,
                    Err(e) => {
                        eprintln!("ffb: {e:#} in '{}'; using defaults", path.display());
                        FfbConfig::default()
                    }
                },
                Err(e) => {
                    eprintln!("ffb: cannot read '{}': {e}; using defaults", path.display());
                    FfbConfig::default()
                }
            };
        }
        // First run: persist the commented defaults so there is a file to edit.
        let write = path
            .parent()
            .map(std::fs::create_dir_all)
            .unwrap_or(Ok(()))
            .and_then(|()| std::fs::write(&path, DEFAULT_FFB_TOML));
        match write {
            Ok(()) => println!("ffb: wrote default config to {}", path.display()),
            Err(e) => eprintln!("ffb: could not write default '{}': {e}", path.display()),
        }
        FfbConfig::default()
    }
}

// ---------------------------------------------------------------------------
// Pure signal shaping (unit-testable without hardware)
// ---------------------------------------------------------------------------

/// 1-pole low-pass (discretized RC filter).
#[derive(Debug, Default)]
pub struct LowPass {
    y: f32,
}

impl LowPass {
    /// Advance one step: `cutoff_hz` in Hz, `dt` in seconds. Non-positive
    /// cutoff or dt degrades to pass-through; non-finite input is ignored.
    pub fn step(&mut self, x: f32, cutoff_hz: f32, dt: f32) -> f32 {
        if !x.is_finite() {
            return self.y;
        }
        if cutoff_hz <= 0.0 || dt <= 0.0 {
            self.y = x;
            return x;
        }
        let alpha = 1.0 - (-std::f32::consts::TAU * cutoff_hz * dt).exp();
        self.y += (x - self.y) * alpha;
        self.y
    }
}

/// Caps effect updates at `update_hz` (DirectInput/USB writes are not free).
#[derive(Debug)]
pub struct RateLimiter {
    interval: Duration,
    next: Option<Instant>,
}

impl RateLimiter {
    pub fn new(interval: Duration) -> RateLimiter {
        RateLimiter { interval, next: None }
    }

    /// True when a send is due at `now`; schedules the following slot.
    pub fn ready(&mut self, now: Instant) -> bool {
        match self.next {
            Some(t) if now < t => false,
            _ => {
                self.next = Some(now + self.interval);
                true
            }
        }
    }
}

/// Smooth standstill attenuation (0 below 0.8 m/s -> 1 above 4.0 m/s) so
/// direct-drive wheel bases stay calm when parked on the grid.
pub fn standstill_scale(speed_mps: f32, enabled: bool) -> f32 {
    if !enabled || !speed_mps.is_finite() {
        return 1.0;
    }
    ((speed_mps.abs() - 0.8) / 3.2).clamp(0.0, 1.0)
}

/// Smooth soft-knee saturation above 85% normalized torque so high-load
/// cornering preserves subtle kerb/rumble detail instead of hard square-clipping.
pub fn soft_limit(norm: f32) -> f32 {
    let a = norm.abs();
    if a <= 0.85 {
        return norm;
    }
    let excess = (a - 0.85) / 0.15;
    let shaped = 0.85 + 0.15 * excess.tanh();
    norm.signum() * shaped.min(1.0)
}

/// Map the filtered interval mean to DirectInput [-10000, 10000]. Gain,
/// soft compression, inversion and the force floor follow averaging.
fn torque_to_magnitude(torque_nm: f32, cfg: &FfbConfig) -> i32 {
    if !torque_nm.is_finite() || !cfg.max_torque_nm.is_finite() || cfg.max_torque_nm <= 0.0
        || !cfg.gain.is_finite() || !cfg.min_force.is_finite()
    {
        return 0;
    }
    let mut n = soft_limit(torque_nm * cfg.gain / cfg.max_torque_nm);
    if cfg.invert {
        n = -n;
    }
    let a = n.abs();
    if a < MIN_FORCE_NOISE_EPS {
        return 0;
    }
    // Smooth center ramp into min_force over |n| in [0, 0.015] (parity with ffb.js:850-856)
    // to eliminate step-discontinuity center clunk while lifting small deadzone torque.
    let ramp = (a / 0.015).min(1.0);
    let shaped = (cfg.min_force * ramp + a * (1.0 - cfg.min_force)).clamp(0.0, 1.0);
    (n.signum() * shaped * DI_MAX_MAGNITUDE).round() as i32
}

// ---------------------------------------------------------------------------
// Controller (owned by the race app; one per window)
// ---------------------------------------------------------------------------

/// Wrist-safe crash/impact torque slew ceiling (Nm/s); never slows unloading
/// back toward zero. Matches `worker/public/js/ffb.js`.
const IMPACT_SLEW_NM_PER_SEC: f32 = 380.0;

/// Per-tick 400 Hz physics telemetry fed into the native FFB DSP pipeline.
/// Strictly read-only on sim state — mirrors the browser WebHID tactile hints.
#[derive(Debug, Clone, Copy, Default)]
pub struct FfbTelemetry {
    /// Raw kernel steering rack torque (Nm) from `sim_ffb_torque()`.
    pub torque_nm: f32,
    /// Vehicle speed (m/s).
    pub speed_mps: f32,
    /// Normalized steering input in [-1, 1] (+ = left).
    pub steer_norm: f32,
    /// Unclamped rim steering position (values with `|raw_steer| > 1.0` engage the
    /// progressive soft-lock bumpstop spring + one-way endstop damper). Falls back
    /// to `steer_norm` when `0.0`.
    pub raw_steer: f32,
    /// Chassis yaw angular velocity `ang_vel[1]` (rad/s, + = yawing left).
    pub yaw_rate: f32,
    /// Normalized brake input in [0, 1].
    pub brake_norm: f32,
    /// Suspension compression (m) for [FR, FL, RR, RL].
    pub susp_comp: [f32; 4],
    /// Wheel slip angles (rad) for [FR, FL, RR, RL].
    pub slip_angle: [f32; 4],
    /// Front wheel slip ratios for [FR, FL].
    pub front_slip_ratio: [f32; 2],
    /// Mean front tire grip utilization in [0, 1.4].
    pub front_util: f32,
    /// Currently engaged gear from `sim_gear()` (0 if unavailable).
    pub gear: i32,
    /// Per-wheel structural damage [0..1] for [FR, FL, RR, RL] from `sim_wheel_damage()`.
    pub wheel_damage: [f32; 4],
    /// Kernel tire flat-spot severity [0..1] for [FR, FL, RR, RL].
    pub flat_spot: [f32; 4],
    /// Corresponding signed rotation in radians, and contact load in N.
    pub wheel_spin: [f32; 4],
    pub wheel_load: [f32; 4],
}

fn smoothstep(x: f32, lo: f32, hi: f32) -> f32 {
    let t = ((x - lo) / (hi - lo)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Zero-mean periodic once-per-revolution flat-spot impulse (parity with ffb.js):
/// `((1 + cos(phase))/2)^3` has exact integral `5/16` (`0.3125`) over `[0, 2*pi]`,
/// guaranteeing zero DC steering bias at every wheel speed.
fn wheel_thump_wave(phase: f32) -> f32 {
    let u = 0.5 + 0.5 * phase.cos();
    u * u * u - 0.3125
}

/// Uniform 400 Hz sampling makes the arithmetic mean a time-weighted mean.
/// Keep pending ticks across skipped frames, never across a release.
#[derive(Default)]
struct RackWindow {
    filter: LowPass,
    sum: f64,
    tactile_sum: f64,
    us_sum: f64,
    count: u32,
    release: bool,
    tactile_active: bool,
    // 400 Hz DSP state (parity with worker/public/js/ffb.js)
    prev_steer: Option<f32>,
    steer_vel: f32,
    prev_comp: Option<[f32; 4]>,
    kerb_delta: f32,
    kerb_hp_prev: f32,
    kerb_hp_out: f32,
    understeer: f32,
    lock_phase: f32,
    scrub_phase: f32,
    prev_gear: Option<i32>,
    shift_kick_nm: f32,
    prev_bumpstop: f32,
    bump_jolt: f32,
    bump_dir: f32,
    bump_phase: f32,
    wheel_phase: [Option<f32>; 4],
    rolling: [f32; 4],
    prev_out_nm: f32,
}

impl RackWindow {
    fn sample(&mut self, torque_nm: f32, speed: f32, cfg: &FfbConfig) {
        if self.release {
            return;
        }
        let fade = standstill_scale(speed, cfg.standstill_reduction);
        if !torque_nm.is_finite() || !speed.is_finite() || fade == 0.0 {
            self.release = true;
            return;
        }
        let nm = self.filter.step(torque_nm * fade, cfg.smoothing_hz, crate::game_loop::DT as f32);
        if !nm.is_finite() {
            self.release = true;
            return;
        }
        self.sum += f64::from(nm);
        self.count += 1;
    }

    fn sample_telemetry(&mut self, tel: FfbTelemetry, cfg: &FfbConfig) {
        if self.release {
            return;
        }
        let fade = standstill_scale(tel.speed_mps, cfg.standstill_reduction);
        if !tel.torque_nm.is_finite() || !tel.speed_mps.is_finite() || fade == 0.0 {
            self.release = true;
            return;
        }
        let dt = crate::game_loop::DT as f32;
        let nm = self.filter.step(tel.torque_nm * fade, cfg.smoothing_hz, dt);
        if !nm.is_finite() {
            self.release = true;
            return;
        }

        self.tactile_active = true;
        let spd = tel.speed_mps.abs().clamp(0.0, 150.0);
        let move_gate = (spd / 12.0).min(1.0);
        let hi_sp = ((spd - 25.0) / 50.0).clamp(0.0, 1.0);
        let steer = if tel.steer_norm.is_finite() {
            tel.steer_norm.clamp(-2.5, 2.5)
        } else {
            0.0
        };
        let yaw_rate = if tel.yaw_rate.is_finite() {
            tel.yaw_rate.clamp(-8.0, 8.0)
        } else {
            0.0
        };
        let brake = if tel.brake_norm.is_finite() {
            tel.brake_norm.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let front_util = if tel.front_util.is_finite() {
            tel.front_util.clamp(0.0, 1.4)
        } else {
            0.0
        };

        // 1. 400 Hz 8 Hz HPF asymmetric front kerb bump-steer (FL - FR).
        let (d_fl, d_fr) = if let Some(prev) = self.prev_comp {
            (
                (tel.susp_comp[1] - prev[1]) / dt,
                (tel.susp_comp[0] - prev[0]) / dt,
            )
        } else {
            (0.0, 0.0)
        };
        self.prev_comp = Some(tel.susp_comp);
        let k_diff = ((d_fl - d_fr) * 0.14).clamp(-1.0, 1.0);
        self.kerb_delta += (k_diff - self.kerb_delta) * 0.25;
        let kerb_in = self.kerb_delta * fade;
        let hp_alpha = (-std::f32::consts::TAU * 8.0 * dt).exp();
        self.kerb_hp_out = hp_alpha * (self.kerb_hp_out + (kerb_in - self.kerb_hp_prev));
        self.kerb_hp_prev = kerb_in;
        let kerb_nm = (self.kerb_hp_out * 3.56 * cfg.kerb_vibration_gain * move_gate).clamp(-2.6, 2.6);

        // 2. 400 Hz front brake lockup shudder (16..26 Hz zero-mean sine).
        let sr_fr = if tel.front_slip_ratio[0].is_finite() { tel.front_slip_ratio[0] } else { 0.0 };
        let sr_fl = if tel.front_slip_ratio[1].is_finite() { tel.front_slip_ratio[1] } else { 0.0 };
        let front_min_sr = sr_fr.min(sr_fl);
        let front_lock = if brake > 0.20 && spd > 6.0 {
            ((-front_min_sr - 0.13) / 0.24).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let mut lock_nm = 0.0f32;
        if front_lock > 0.02 && spd > 5.0 {
            let lock_hz = 16.0 + (spd * 0.14).min(10.0);
            self.lock_phase = (self.lock_phase + dt * std::f32::consts::TAU * lock_hz) % std::f32::consts::TAU;
            lock_nm = self.lock_phase.sin() * 0.78 * front_lock * move_gate;
        }

        // 3. 400 Hz Seat-of-Pants (SoP) yaw-rate gyro (+angVelY -> +Nm countersteer lead).
        let gyro_nm = (yaw_rate * (0.45 + 0.55 * hi_sp) * move_gate * 1.15).clamp(-2.8, 2.8);

        // 4. Steering-velocity damping (`cfg.damping`) + smooth Coulomb friction (`cfg.friction`).
        if let Some(prev_s) = self.prev_steer {
            let raw_vel = ((steer - prev_s) / dt).clamp(-18.0, 18.0);
            let vel_alpha = 1.0 - (-std::f32::consts::TAU * 35.0 * dt).exp();
            self.steer_vel += (raw_vel - self.steer_vel) * vel_alpha;
        }
        self.prev_steer = Some(steer);
        let damp_nm = if cfg.damping > 0.0 {
            let damp_coeff = (1.8 + 4.2 * hi_sp) * cfg.damping;
            (self.steer_vel * damp_coeff).clamp(-2.4, 2.4)
        } else {
            0.0
        };
        let fric_nm = if cfg.friction > 0.0 {
            (cfg.friction * 16.0 * (self.steer_vel / 0.15).tanh()).clamp(-2.0, 2.0)
        } else {
            0.0
        };

        // 4b. Progressive soft-lock endstop spring + one-way damper past |raw_steer| > 1.0
        // (parity with worker/public/js/ffb.js:682-695).
        let raw_st = if tel.raw_steer.is_finite() && tel.raw_steer != 0.0 {
            tel.raw_steer
        } else {
            steer
        };
        let mut soft_lock_nm = 0.0f32;
        let abs_raw = raw_st.abs();
        if abs_raw > 1.0 {
            let ex = abs_raw - 1.0;
            let sign = raw_st.signum();
            let spring_nm = sign * (cfg.max_torque_nm * 1.15).min(ex * 38.0 + ex * ex * 110.0);
            let into_stop_vel = (sign * self.steer_vel).max(0.0);
            let stop_damp_nm = sign * (into_stop_vel * 0.85).min(4.0);
            soft_lock_nm = spring_nm + stop_damp_nm;
        }

        // 5. Lateral-gated front understeer washout (straight braking never washes out feel).
        let f_slip_lat = 0.5 * (tel.slip_angle[0].abs() + tel.slip_angle[1].abs());
        let r_slip_lat = 0.5 * (tel.slip_angle[2].abs() + tel.slip_angle[3].abs());
        let f_slip_lon = 0.5 * (sr_fr.abs() + sr_fl.abs());
        let lat_gate = ((f_slip_lat - 0.025) / 0.075).clamp(0.0, 1.0)
            * (f_slip_lat / f_slip_lat.hypot(f_slip_lon * 0.85).max(0.02));
        let u_raw = ((f_slip_lat - r_slip_lat - 0.035) * 6.5).max((front_util - 0.94) * 5.0);
        let u_target = if spd > 8.0 {
            (u_raw * lat_gate).clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.understeer += (u_target - self.understeer) * 0.12;
        let us_now = self.understeer * fade;

        // 6. 400 Hz peak-grip front tire scrub texture (26..38 Hz).
        let mut scrub_nm = 0.0f32;
        if front_util > 0.82 && move_gate > 0.05 {
            let scrub_hz = 26.0 + (spd * 0.16).min(12.0);
            self.scrub_phase = (self.scrub_phase + dt * std::f32::consts::TAU * scrub_hz) % std::f32::consts::TAU;
            scrub_nm = self.scrub_phase.sin()
                * 0.42
                * smoothstep(front_util, 0.82, 0.98)
                * (1.0 - 0.55 * us_now)
                * move_gate;
        }

        // 7. Crisp 18 ms sequential dogbox shift kick (strictly <= 0.65 Nm).
        if tel.gear != 0 {
            if let Some(pg) = self.prev_gear {
                if tel.gear != pg {
                    self.shift_kick_nm = if tel.gear > pg { 0.58 } else { -0.48 };
                }
            }
            self.prev_gear = Some(tel.gear);
        }
        let mut shift_nm = 0.0f32;
        if self.shift_kick_nm.abs() > 1e-4 {
            shift_nm = self.shift_kick_nm.clamp(-0.65, 0.65);
            self.shift_kick_nm *= (-dt / 0.018).exp();
            if self.shift_kick_nm.abs() < 1e-4 {
                self.shift_kick_nm = 0.0;
            }
        }

        // 8. Sharp damped suspension bumpstop / bottoming jolt (0.115..0.145 m race travel).
        let max_comp = tel.susp_comp[0]
            .max(tel.susp_comp[1])
            .max(tel.susp_comp[2])
            .max(tel.susp_comp[3]);
        let bs = if max_comp > 0.115 {
            ((max_comp - 0.115) / 0.030).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let d_bs = bs - self.prev_bumpstop;
        self.prev_bumpstop = bs;
        if d_bs > 0.015 && spd > 3.0 {
            let dir = if kerb_in.abs() > 0.04 {
                kerb_in.signum()
            } else if steer.abs() > 0.05 {
                steer.signum()
            } else {
                1.0
            };
            let kick = (d_bs * 3.4 + bs * 0.6).min(1.0);
            if kick > self.bump_jolt {
                self.bump_jolt = kick;
                self.bump_dir = dir;
                self.bump_phase = 0.0;
            }
        }
        let mut susp_bump_nm = 0.0f32;
        if self.bump_jolt > 1e-3 || (bs > 0.15 && spd > 3.0) {
            self.bump_phase = (self.bump_phase + dt * std::f32::consts::TAU * 28.0) % std::f32::consts::TAU;
            let jolt_ring = self.bump_dir * self.bump_phase.cos() * self.bump_jolt * 2.1;
            let packer_buzz = if bs > 0.15 {
                (self.bump_phase * 1.25).sin() * (bs - 0.15) * 0.65
            } else {
                0.0
            };
            susp_bump_nm = ((jolt_ring + packer_buzz) * move_gate).clamp(-2.2, 2.2);
            self.bump_jolt *= (-dt / 0.032).exp();
            if self.bump_jolt < 1e-3 {
                self.bump_jolt = 0.0;
            }
        }

        // The car already accumulates damage. Only a turning, loaded wheel
        // may transmit that damage, at the angle reported by this same tick.
        let mut pulse = [0.0; 4];
        for (i, out) in pulse.iter_mut().enumerate() {
            let angle = tel.wheel_spin[i];
            let load = tel.wheel_load[i];
            let prev = self.wheel_phase[i].replace(angle);
            let last = self.rolling[i];
            self.rolling[i] = 0.0;
            let Some(old) = prev else { continue };
            if !angle.is_finite() || !old.is_finite() || !load.is_finite() || load <= 0.0 || spd <= 1.5 {
                continue;
            }
            let mut delta = angle - old;
            if delta.abs() > std::f32::consts::PI {
                delta -= std::f32::consts::TAU.copysign(delta);
            }
            let omega = delta.abs() / dt;
            if !(omega > 1.5 && omega < 500.0) {
                continue;
            }
            let roll = ((omega - 1.5) / 10.0).min(1.0) * (load / 400.0).min(1.0);
            self.rolling[i] = roll.min(last + 0.1);
            let severity = |v: f32| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
            let damage = severity(tel.wheel_damage[i]) * if i < 2 { 0.85 } else { 0.5 };
            let strength = damage.max(severity(tel.flat_spot[i]));
            if strength > 0.01 {
                *out = wheel_thump_wave(angle) * strength * self.rolling[i];
            }
        }
        let flat_spot_nm = (((pulse[0] - pulse[1]) * 2.15 + (pulse[2] - pulse[3]) * 0.45)
            * (spd / 10.0).min(1.0))
            .clamp(-2.2, 2.2);

        let tactile_nm = kerb_nm
            + lock_nm
            + gyro_nm
            + damp_nm
            + fric_nm
            + soft_lock_nm
            + scrub_nm
            + shift_nm
            + susp_bump_nm
            + flat_spot_nm;
        if !tactile_nm.is_finite() {
            self.release = true;
            return;
        }
        self.sum += f64::from(nm);
        self.tactile_sum += f64::from(tactile_nm);
        self.us_sum += f64::from(us_now);
        self.count += 1;
    }

    fn command(&mut self, cfg: &FfbConfig, limiter: &mut RateLimiter, now: Instant) -> Option<i32> {
        if self.release {
            *self = Self::default();
            return Some(0);
        }
        if self.count == 0 || !limiter.ready(now) {
            return None;
        }
        let count_f = f64::from(self.count);
        let mean_nm = (self.sum / count_f) as f32;
        let mean_tactile = (self.tactile_sum / count_f) as f32;
        let mean_us = (self.us_sum / count_f) as f32;
        let interval_sec = (count_f * crate::game_loop::DT) as f32;
        self.sum = 0.0;
        self.tactile_sum = 0.0;
        self.us_sum = 0.0;
        self.count = 0;

        let mut eff_nm = mean_nm;
        if self.tactile_active {
            // Smooth high-slip front understeer lightness drop (up to 22% at default gain 1.0).
            let us_drop = (0.22 * cfg.understeer_drop * mean_us * mean_us).clamp(0.0, 0.45);
            eff_nm = mean_nm * (1.0 - us_drop) + mean_tactile;

            // Never send the old direction after a reversal. A report may
            // straddle zero even when its mean still points the old way.
            let last = self.filter.y;
            let crossed = last * mean_nm < 0.0 && last * eff_nm < 0.0 && last.abs() > mean_tactile.abs();
            let prev = self.prev_out_nm;
            if crossed || eff_nm * prev < 0.0 {
                eff_nm = 0.0;
            } else {
                // An initial report can contain many catch-up ticks. Build
                // from rest over one tick, always permit immediate unloading.
                let dt = if prev == 0.0 { crate::game_loop::DT as f32 } else { interval_sec.min(0.025) };
                let limit = prev.abs() + IMPACT_SLEW_NM_PER_SEC * dt;
                eff_nm = eff_nm.clamp(-limit, limit);
            }
            self.prev_out_nm = eff_nm;
        }
        Some(torque_to_magnitude(eff_nm, cfg))
    }
}

/// Per-frame FFB driver. Owns the (optional) DirectInput device; when no
/// device is present every call is a cheap no-op, so the race loop never has
/// to care whether FFB is live.
pub struct Ffb {
    cfg: FfbConfig,
    rack: RackWindow,
    limiter: RateLimiter,
    device: Option<device::Device>,
    last_magnitude: i32,
    last_write: Option<Instant>,
    /// False while updates are failing (device lost and unrecoverable this
    /// frame) — used to log state *transitions* instead of spamming per frame.
    link_ok: bool,
}

impl Ffb {
    /// Open the first force-feedback game controller and start a zero-strength
    /// constant-force effect on it. Never fails: any problem (no device, no
    /// FFB support, non-Windows platform) logs one warning and yields an
    /// inert controller.
    pub fn new(cfg: FfbConfig, window: &winit::window::Window, product: Option<u32>) -> Ffb {
        let device = if cfg.enabled {
            match device::Device::open(window, product) {
                Ok(d) => {
                    println!(
                        "ffb: constant force on '{}' (full force = {} Nm rack torque, gain {}, {} Hz updates)",
                        d.name(),
                        cfg.max_torque_nm,
                        cfg.gain,
                        cfg.update_hz
                    );
                    Some(d)
                }
                Err(e) => {
                    eprintln!("ffb: unavailable — {e:#}; racing without force feedback");
                    None
                }
            }
        } else {
            println!("ffb: disabled (ffb.toml / --no-ffb)");
            None
        };
        Ffb {
            rack: RackWindow::default(),
            limiter: RateLimiter::new(Duration::from_secs_f64(1.0 / f64::from(cfg.update_hz.max(1.0)))),
            device,
            last_magnitude: 0,
            last_write: None,
            link_ok: true,
            cfg,
        }
    }

    pub fn connected(&self) -> bool {
        self.device.is_some()
    }

    #[allow(dead_code)]
    pub fn sample(&mut self, torque_nm: f32, speed: f32) {
        self.rack.sample(torque_nm, speed, &self.cfg);
    }

    /// Sample full 400 Hz physics telemetry through the native FFB DSP pipeline.
    pub fn sample_telemetry(&mut self, tel: FfbTelemetry) {
        self.rack.sample_telemetry(tel, &self.cfg);
    }

    pub fn release(&mut self) {
        self.rack = RackWindow::default();
        self.write(0, Instant::now());
    }

    pub fn flush(&mut self, now: Instant) {
        if let Some(magnitude) = self.rack.command(&self.cfg, &mut self.limiter, now) {
            self.write(magnitude, now);
        }
    }

    fn write(&mut self, magnitude: i32, now: Instant) {
        let Some(device) = self.device.as_mut() else { return };
        // Refresh a steady nonzero command before its finite lifetime expires.
        if magnitude == self.last_magnitude && self.link_ok
            && (magnitude == 0 || self.last_write.is_some_and(|t| now.duration_since(t) < Duration::from_millis(100)))
        {
            return;
        }
        match device.set_magnitude(magnitude) {
            Ok(()) => {
                self.last_magnitude = magnitude;
                self.last_write = Some(now);
                if !self.link_ok {
                    println!("ffb: device reacquired, forces restored");
                    self.link_ok = true;
                }
            }
            Err(e) => {
                if self.link_ok {
                    eprintln!("ffb: update failed ({e:#}); retrying in the background");
                    self.link_ok = false;
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// DirectInput8 device plumbing — Windows only
// ---------------------------------------------------------------------------

/// Identify the wheel without acquiring it or starting a force effect.
pub fn driving_product() -> anyhow::Result<u32> {
    #[cfg(windows)]
    return device::driving_product();
    #[cfg(not(windows))]
    anyhow::bail!("--wheel-range-deg requires a Windows DirectInput driving wheel")
}

#[cfg(windows)]
mod device {
    //! DirectInput8 constant-force effect host.
    //!
    //! Uses the `windows` crate (Win32::Devices::HumanInterfaceDevice), which
    //! has everything except `c_dfDIJoystick2` — that is a *data* export of
    //! dinput8.lib which win32metadata cannot describe, so instead of
    //! hardcoding its 164-entry object table we register a minimal custom
    //! DIDATAFORMAT with a single absolute X axis. That is all FFB needs:
    //! input is read by gilrs, not DirectInput; the data format only has to
    //! name the steering axis so the device can be acquired and the effect
    //! can address axis offset 0.

    use std::ffi::c_void;
    use std::mem::size_of;

    use anyhow::{anyhow, Context, Result};
    use windows::core::{Interface, BOOL, GUID, HRESULT, PCWSTR};
    use windows::Win32::Devices::HumanInterfaceDevice::{
        DirectInput8Create, IDirectInput8W, IDirectInputDevice8W, IDirectInputEffect,
        DICONSTANTFORCE, DIDATAFORMAT, DIDEVICEINSTANCEW, DIEB_NOTRIGGER, DIEDFL_ATTACHEDONLY,
        DIEDFL_FORCEFEEDBACK, DIEFFECT, DIEFF_CARTESIAN, DIEFF_OBJECTOFFSETS, DIENUM_CONTINUE,
        DIEP_START, DIEP_TYPESPECIFICPARAMS, DIERR_INPUTLOST, DIERR_NOTACQUIRED,
        DIERR_NOTEXCLUSIVEACQUIRED, DIDFT_ABSAXIS, DIDFT_ANYINSTANCE, DIDF_ABSAXIS,
        DIOBJECTDATAFORMAT, DIPH_DEVICE, DIPROPAUTOCENTER_OFF, DIPROPDWORD, DIPROPHEADER,
        DIRECTINPUT_VERSION, DISCL_BACKGROUND, DISCL_EXCLUSIVE, DI8DEVCLASS_GAMECTRL, DI8DEVTYPE_DRIVING,
        DI_FFNOMINALMAX, GUID_ConstantForce, GUID_XAxis,
    };
    use windows::Win32::Foundation::{HINSTANCE, HWND};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;

    /// DIPROP_AUTOCENTER the way DirectInput actually consumes predefined
    /// properties: MAKEDIPROP(9) is the integer 9 cast to REFGUID — a *fake
    /// pointer*. The `windows` crate exposes it as a real GUID constant whose
    /// address must NOT be passed (dinput checks the pointer value itself).
    const DIPROP_AUTOCENTER_FAKEPTR: *const GUID = 9 as *const GUID;

    pub struct Device {
        // Field order is drop order: effect, then device, then the API object.
        effect: IDirectInputEffect,
        dev: IDirectInputDevice8W,
        _di: IDirectInput8W,
        name: String,
    }

    struct EnumHit {
        guid: GUID,
        name: String,
        driving_product: Option<u32>,
    }

    fn wheel_product(kind: u32, guid: GUID) -> Option<u32> {
        // DirectInput USB product GUIDs encode the PID and VID in Data1.
        (kind & 0xff == DI8DEVTYPE_DRIVING && guid.data4[2..] == *b"PIDVID"
            && guid.data1 as u16 != 0 && guid.data1 >> 16 != 0).then_some(guid.data1)
    }

    #[test]
    fn only_driving_devices_with_usb_identity_can_supply_rim_travel() {
        use windows::Win32::Devices::HumanInterfaceDevice::DI8DEVTYPE_GAMEPAD;
        let id = GUID::from_u128(0x12345678_0000_0000_0000_504944564944);
        assert_eq!(wheel_product(DI8DEVTYPE_DRIVING | 0x100, id), Some(0x1234_5678));
        assert_eq!(wheel_product(DI8DEVTYPE_GAMEPAD, id), None);
        assert_eq!(wheel_product(DI8DEVTYPE_DRIVING, GUID::zeroed()), None);
        assert_eq!(wheel_product(DI8DEVTYPE_DRIVING, GUID { data1: 0x1234, ..id }), None);
    }

    unsafe extern "system" fn enum_ffb_devices(
        inst: *mut DIDEVICEINSTANCEW,
        ctx: *mut c_void,
    ) -> BOOL {
        let hits = unsafe { &mut *(ctx as *mut Vec<EnumHit>) };
        let inst = unsafe { &*inst };
        let end = inst
            .tszProductName
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(inst.tszProductName.len());
        hits.push(EnumHit {
            guid: inst.guidInstance,
            name: String::from_utf16_lossy(&inst.tszProductName[..end]),
            driving_product: wheel_product(inst.dwDevType, inst.guidProduct),
        });
        BOOL(DIENUM_CONTINUE as i32)
    }

    fn win32_hwnd(window: &winit::window::Window) -> Option<HWND> {
        use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
        match window.window_handle().ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(HWND(h.hwnd.get() as *mut c_void)),
            _ => None,
        }
    }

    fn enumerate() -> Result<(IDirectInput8W, Vec<EnumHit>)> {
        unsafe {
            let hmodule = GetModuleHandleW(PCWSTR::null()).context("GetModuleHandleW")?;
            let mut raw: *mut c_void = std::ptr::null_mut();
            DirectInput8Create(
                HINSTANCE(hmodule.0),
                DIRECTINPUT_VERSION,
                &IDirectInput8W::IID,
                &mut raw,
                None,
            )
            .context("DirectInput8Create")?;
            let di = IDirectInput8W::from_raw(raw);
            let mut hits = Vec::new();
            di.EnumDevices(
                DI8DEVCLASS_GAMECTRL,
                Some(enum_ffb_devices),
                &mut hits as *mut Vec<EnumHit> as *mut c_void,
                DIEDFL_ATTACHEDONLY | DIEDFL_FORCEFEEDBACK,
            )
            .context("EnumDevices(game controllers with force feedback)")?;
            Ok((di, hits))
        }
    }

    pub(super) fn driving_product() -> Result<u32> {
        let (_, hits) = enumerate()?;
        let mut wheels = hits.iter().filter_map(|hit| hit.driving_product);
        match (wheels.next(), wheels.next()) {
            (Some(id), None) => Ok(id),
            _ => anyhow::bail!("--wheel-range-deg needs one identifiable USB force-feedback driving wheel"),
        }
    }

    impl Device {
        pub fn name(&self) -> &str {
            &self.name
        }

        pub fn open(window: &winit::window::Window, product: Option<u32>) -> Result<Device> {
            let hwnd =
                win32_hwnd(window).context("window has no Win32 handle (FFB needs one)")?;
            let (di, mut hits) = enumerate()?;
            if let Some(id) = product {
                hits.retain(|hit| hit.driving_product == Some(id));
                if hits.len() != 1 {
                    anyhow::bail!("selected wheel missing or ambiguous");
                }
            }
            unsafe {
                if hits.len() > 1 {
                    let names: Vec<&str> = hits.iter().map(|h| h.name.as_str()).collect();
                    println!(
                        "ffb: {} force-feedback devices found ({}); using the first",
                        hits.len(),
                        names.join(", ")
                    );
                }
                let hit = hits.into_iter().next().ok_or_else(|| {
                    anyhow!(
                        "no force-feedback device found \
                         (wheel plugged in, powered, and driver installed?)"
                    )
                })?;

                let mut dev_opt: Option<IDirectInputDevice8W> = None;
                di.CreateDevice(&hit.guid, &mut dev_opt, None)
                    .with_context(|| format!("CreateDevice('{}')", hit.name))?;
                let dev = dev_opt.ok_or_else(|| anyhow!("CreateDevice returned no device"))?;

                // Minimal custom data format: one absolute X axis at offset 0
                // (see module docs for why we do not use c_dfDIJoystick2).
                let mut obj = DIOBJECTDATAFORMAT {
                    pguid: &GUID_XAxis,
                    dwOfs: 0,
                    dwType: DIDFT_ABSAXIS | DIDFT_ANYINSTANCE,
                    dwFlags: 0,
                };
                let mut fmt = DIDATAFORMAT {
                    dwSize: size_of::<DIDATAFORMAT>() as u32,
                    dwObjSize: size_of::<DIOBJECTDATAFORMAT>() as u32,
                    dwFlags: DIDF_ABSAXIS,
                    dwDataSize: 4, // one DWORD-sized axis slot
                    dwNumObjs: 1,
                    rgodf: &mut obj,
                };
                dev.SetDataFormat(&mut fmt).context("SetDataFormat(X axis)")?;

                // Keep the device acquired so the focus-loss handler can zero it.
                dev.SetCooperativeLevel(hwnd, DISCL_EXCLUSIVE | DISCL_BACKGROUND)
                    .context("SetCooperativeLevel(exclusive|background)")?;

                // Best-effort: switch off the driver's autocenter spring so it
                // does not fight the physics torque (many drivers ignore this).
                let mut prop = DIPROPDWORD {
                    diph: DIPROPHEADER {
                        dwSize: size_of::<DIPROPDWORD>() as u32,
                        dwHeaderSize: size_of::<DIPROPHEADER>() as u32,
                        dwObj: 0,
                        dwHow: DIPH_DEVICE,
                    },
                    dwData: DIPROPAUTOCENTER_OFF,
                };
                let _ = dev.SetProperty(DIPROP_AUTOCENTER_FAKEPTR, &mut prop.diph);

                dev.Acquire().context(
                    "Acquire(exclusive) — another program may hold the wheel \
                     (Fanatec app, another sim); close it and retry",
                )?;

                // DIEP_START restarts a short effect. Request expiry even if
                // the render thread stops and cannot explicitly release it.
                let mut axes = [0u32]; // DIEFF_OBJECTOFFSETS: X axis = data offset 0
                let mut dirs = [0i32]; // single axis: sign lives in lMagnitude
                let mut cf = DICONSTANTFORCE { lMagnitude: 0 };
                let mut eff = DIEFFECT {
                    dwSize: size_of::<DIEFFECT>() as u32,
                    dwFlags: DIEFF_CARTESIAN | DIEFF_OBJECTOFFSETS,
                    dwDuration: 250_000, // microseconds
                    dwSamplePeriod: 0,
                    dwGain: DI_FFNOMINALMAX,
                    dwTriggerButton: DIEB_NOTRIGGER,
                    dwTriggerRepeatInterval: 0,
                    cAxes: 1,
                    rgdwAxes: axes.as_mut_ptr(),
                    rglDirection: dirs.as_mut_ptr(),
                    lpEnvelope: std::ptr::null_mut(),
                    cbTypeSpecificParams: size_of::<DICONSTANTFORCE>() as u32,
                    lpvTypeSpecificParams: &mut cf as *mut DICONSTANTFORCE as *mut c_void,
                    dwStartDelay: 0,
                };
                let mut effect_opt: Option<IDirectInputEffect> = None;
                dev.CreateEffect(&GUID_ConstantForce, &mut eff, &mut effect_opt, None)
                    .context("CreateEffect(GUID_ConstantForce)")?;
                let effect =
                    effect_opt.ok_or_else(|| anyhow!("CreateEffect returned no effect"))?;
                if let Err(e) = effect.Start(1, 0) {
                    // Non-fatal: DIEP_START on the first update starts it too.
                    eprintln!("ffb: effect start deferred ({e})");
                }

                Ok(Device { effect, dev, _di: di, name: hit.name })
            }
        }

        /// Push a new constant-force magnitude ([-10000, 10000]). On
        /// DIERR_INPUTLOST / DIERR_NOTACQUIRED / DIERR_NOTEXCLUSIVEACQUIRED
        /// (the classic focus-loss failure) the device is reacquired and the
        /// update retried once.
        pub fn set_magnitude(&mut self, magnitude: i32) -> Result<()> {
            const LOST: [HRESULT; 3] = [
                DIERR_INPUTLOST,
                DIERR_NOTACQUIRED,
                HRESULT(DIERR_NOTEXCLUSIVEACQUIRED),
            ];
            match self.try_set(magnitude) {
                Err(code) if LOST.contains(&code) => {
                    unsafe { self.dev.Acquire() }
                        .map_err(|e| anyhow!("device lost; reacquire failed: {e}"))?;
                    self.try_set(magnitude)
                        .map_err(|c| anyhow!("update failed after reacquire: {c:?}"))
                }
                Err(code) => Err(anyhow!("SetParameters failed: {code:?}")),
                Ok(()) => Ok(()),
            }
        }

        fn try_set(&mut self, magnitude: i32) -> std::result::Result<(), HRESULT> {
            let mut cf = DICONSTANTFORCE { lMagnitude: magnitude };
            // With DIEP_TYPESPECIFICPARAMS only dwSize + the two type-specific
            // fields are read; everything else stays zeroed.
            let mut eff = DIEFFECT {
                dwSize: size_of::<DIEFFECT>() as u32,
                cbTypeSpecificParams: size_of::<DICONSTANTFORCE>() as u32,
                lpvTypeSpecificParams: &mut cf as *mut DICONSTANTFORCE as *mut c_void,
                ..Default::default()
            };
            unsafe {
                self.effect
                    .SetParameters(&mut eff, DIEP_TYPESPECIFICPARAMS | DIEP_START)
            }
            .map_err(|e| e.code())
        }
    }

    impl Drop for Device {
        fn drop(&mut self) {
            // Leave the wheel limp, not pulling: zero the force, stop, release.
            let _ = self.try_set(0);
            unsafe {
                let _ = self.effect.Stop();
                let _ = self.dev.Unacquire();
            }
        }
    }
}

#[cfg(not(windows))]
mod device {
    //! No-op stub: DirectInput FFB is Windows-only. (SDL3 haptics is the
    //! designated portable fallback per docs/FFB.md §2 — not implemented yet.)

    use anyhow::{bail, Result};

    pub struct Device {}

    impl Device {
        pub fn name(&self) -> &str {
            ""
        }
        pub fn open(_window: &winit::window::Window, _product: Option<u32>) -> Result<Device> {
            bail!("force feedback is only implemented on Windows (DirectInput8)")
        }
        pub fn set_magnitude(&mut self, _magnitude: i32) -> Result<()> {
            Ok(())
        }
    }
}

// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    // -- config -------------------------------------------------------------

    #[test]
    fn default_file_parses_to_defaults() {
        let cfg = FfbConfig::from_toml_str(DEFAULT_FFB_TOML).unwrap();
        assert_eq!(cfg, FfbConfig::default());
    }

    #[test]
    fn docs_ffb_md_example_parses() {
        // The exact block from docs/FFB.md §3 (8 Nm CSL DD override).
        let cfg = FfbConfig::from_toml_str(
            r#"
[ffb]
enabled      = true
max_torque_nm = 8.0
gain          = 0.85
min_force     = 0.02
damping       = 0.10
friction      = 0.03
smoothing_hz  = 120
standstill_reduction = true
kerb_vibration_gain  = 0.5
understeer_drop      = 1.0
invert               = false
update_hz            = 400
"#,
        )
        .unwrap();
        assert_eq!(cfg, FfbConfig { max_torque_nm: 8.0, ..FfbConfig::default() });
    }

    #[test]
    fn partial_and_empty_files_use_defaults() {
        let cfg = FfbConfig::from_toml_str("[ffb]\nenabled = false\ngain = 1.0\n").unwrap();
        assert!(!cfg.enabled);
        assert_eq!(cfg.gain, 1.0);
        assert_eq!(cfg.max_torque_nm, 18.0); // untouched fields keep defaults

        let cfg = FfbConfig::from_toml_str("").unwrap();
        assert_eq!(cfg, FfbConfig::default());
    }

    #[test]
    fn malformed_toml_is_an_error() {
        assert!(FfbConfig::from_toml_str("[ffb\nenabled = ").is_err());
        assert!(FfbConfig::from_toml_str("[ffb]\ngain = \"loud\"").is_err());
    }

    #[test]
    fn hostile_values_are_clamped() {
        let cfg = FfbConfig::from_toml_str(
            "[ffb]\ngain = 99.0\nmin_force = 0.9\nmax_torque_nm = 0.0\nupdate_hz = 1\nsmoothing_hz = -5\n",
        )
        .unwrap();
        assert_eq!(cfg.gain, 3.0);
        assert_eq!(cfg.min_force, 0.5);
        assert_eq!(cfg.max_torque_nm, 0.5); // never zero => no divide-by-zero
        assert_eq!(cfg.update_hz, 10.0);
        assert_eq!(cfg.smoothing_hz, 1.0);
        let cfg = FfbConfig::from_toml_str("[ffb]\ngain = nan\n").unwrap();
        assert_eq!(cfg.gain, 0.0);
    }

    // -- torque -> magnitude mapping -----------------------------------------

    fn cfg() -> FfbConfig {
        FfbConfig { max_torque_nm: 8.0, ..FfbConfig::default() } // 8 Nm reference for math checks
    }

    #[test]
    fn standstill_reduction_attenuates_when_stopped() {
        let c = cfg();
        let mut rack = RackWindow::default();
        let mut limiter = RateLimiter::new(Duration::ZERO);
        let now = Instant::now();
        rack.sample(6.0, 0.0, &c);
        assert_eq!(rack.command(&c, &mut limiter, now), Some(0));
        rack.sample(6.0, 10.0, &c);
        assert!(rack.command(&c, &mut limiter, now).unwrap() > 5000);
    }

    #[test]
    fn ripple_cannot_turn_into_a_steady_pull_at_display_rate() {
        let c = FfbConfig { gain: 1.0, min_force: 0.0, ..FfbConfig::default() };
        for fps in [30, 50, 60, 90, 100, 120, 144, 165, 240] {
            let mut rack = RackWindow::default();
            let mut limiter = RateLimiter::new(Duration::from_millis(8));
            let t0 = Instant::now();
            let mut tick = 0;
            let mut output = 0;
            let mut bias = 0.0;
            for frame in 1..=4 * fps {
                while tick < frame * 400 / fps {
                    tick += 1;
                    let phase = std::f64::consts::TAU * f64::from(fps.min(100)) * f64::from(tick) / 400.0;
                    rack.sample(6.0 + 6.0 * phase.cos() as f32, 20.0, &c);
                }
                let now = t0 + Duration::from_secs_f64(f64::from(frame) / f64::from(fps));
                if let Some(force) = rack.command(&c, &mut limiter, now) {
                    output = force;
                }
                if frame > fps {
                    bias += output as f32 * c.max_torque_nm / DI_MAX_MAGNITUDE - 6.0;
                }
            }
            assert!(bias.abs() / ((3 * fps) as f32) < 0.1, "bias at {fps} fps");
        }
    }

    #[test]
    fn skipped_reports_preserve_impulses_and_invalid_ticks_release_immediately() {
        let c = FfbConfig { gain: 1.0, min_force: 0.0, ..FfbConfig::default() };
        let mut rack = RackWindow::default();
        let mut limiter = RateLimiter::new(Duration::from_millis(10));
        let now = Instant::now();
        rack.sample(0.0, 10.0, &c);
        assert_eq!(rack.command(&c, &mut limiter, now), Some(0));
        rack.sample(12.0, 10.0, &c);
        assert_eq!(rack.command(&c, &mut limiter, now + Duration::from_millis(3)), None);
        for _ in 0..3 {
            rack.sample(0.0, 10.0, &c);
        }
        let t1 = now + Duration::from_millis(10);
        let pulse = rack.command(&c, &mut limiter, t1).unwrap();
        assert!((1660..=1668).contains(&pulse));
        for (nm, speed) in [(6.0, 0.0), (f32::NAN, 5.0), (6.0, f32::INFINITY)] {
            rack.sample(18.0, 5.0, &c);
            rack.sample(nm, speed, &c);
            rack.sample(-18.0, 5.0, &c);
            assert_eq!(rack.command(&c, &mut limiter, t1), Some(0));
            assert_eq!(rack.command(&c, &mut limiter, t1), None);
        }
        rack.sample(0.0, 10.0, &c);
        assert_eq!(rack.command(&c, &mut limiter, t1 + Duration::from_millis(10)), Some(0));
    }

    #[test]
    fn soft_limiter_preserves_headroom_and_stays_bounded() {
        assert!((soft_limit(0.5) - 0.5).abs() < 1e-6);
        let hi = soft_limit(1.5);
        assert!(hi > 0.85 && hi < 1.0);
        assert!((soft_limit(-1.5) + hi).abs() < 1e-6);
    }

    #[test]
    fn zero_torque_is_zero_force() {
        assert_eq!(torque_to_magnitude(0.0, &cfg()), 0);
    }

    #[test]
    fn mapping_scales_by_gain_over_max_torque() {
        // 4 Nm: n = 4 * 0.85 / 8 = 0.425 -> floor: 0.02 + 0.425*0.98 = 0.4365
        assert_eq!(torque_to_magnitude(4.0, &cfg()), 4365);
        assert_eq!(torque_to_magnitude(-4.0, &cfg()), -4365);
    }

    #[test]
    fn mapping_clamps_at_full_scale() {
        assert_eq!(torque_to_magnitude(100.0, &cfg()), 10_000);
        assert_eq!(torque_to_magnitude(-100.0, &cfg()), -10_000);
    }

    #[test]
    fn invert_flips_sign() {
        let mut c = cfg();
        c.invert = true;
        assert_eq!(torque_to_magnitude(4.0, &c), -4365);
        assert_eq!(torque_to_magnitude(-4.0, &c), 4365);
    }

    #[test]
    fn min_force_floor_lifts_small_signals() {
        // Smooth center ramp below |n| = 0.015 (eliminates step discontinuity):
        // 0.01 Nm -> a ~= 0.0010625, ramp = a / 0.015 ~= 0.07083 -> shaped ~= 0.00246 -> ~25.
        let m_tiny = torque_to_magnitude(0.01, &cfg());
        let m_mid = torque_to_magnitude(0.07, &cfg());
        let m_full = torque_to_magnitude(0.15, &cfg()); // a = 0.0159375 >= 0.015 -> full 2% floor
        assert!(m_tiny > 10 && m_tiny < 80, "smooth center ramp expected below 0.015: {m_tiny}");
        assert!(m_mid > m_tiny && m_full > m_mid, "monotonic ramp-in: {m_tiny} < {m_mid} < {m_full}");
        assert!(m_full >= 350, "full min_force floor at |n| >= 0.015: {m_full}");
        // numeric dust below the noise eps stays exactly zero
        assert_eq!(torque_to_magnitude(1e-6, &cfg()), 0);
        // min_force = 0 keeps pure proportional mapping
        let mut c = cfg();
        c.min_force = 0.0;
        assert_eq!(torque_to_magnitude(4.0, &c), 4250); // 0.425 * 10000
    }

    #[test]
    fn non_finite_torque_is_zero_force() {
        // is_finite() gate: NAN/INF must not reach the wheel as garbage.
        assert_eq!(torque_to_magnitude(f32::NAN, &cfg()), 0);
        assert_eq!(torque_to_magnitude(f32::INFINITY, &cfg()), 0);
        assert_eq!(torque_to_magnitude(f32::NEG_INFINITY, &cfg()), 0);
    }

    // -- low-pass -------------------------------------------------------------

    #[test]
    fn lowpass_time_constant() {
        // cutoff = 1/tau Hz with tau = 2*pi s => alpha = 1 - e^-1 after 1 s.
        let mut lp = LowPass::default();
        let fc = 1.0 / std::f32::consts::TAU;
        let y = lp.step(1.0, fc, 1.0);
        assert!((y - 0.632).abs() < 0.001, "one time constant ~63.2%, got {y}");
    }

    #[test]
    fn lowpass_converges_and_high_cutoff_passes_through() {
        let mut lp = LowPass::default();
        for _ in 0..10_000 {
            lp.step(2.5, 120.0, 1.0 / 300.0);
        }
        assert!((lp.step(2.5, 120.0, 1.0 / 300.0) - 2.5).abs() < 1e-4);

        let mut lp = LowPass::default();
        let y = lp.step(1.0, 100_000.0, 0.01); // cutoff >> frame rate
        assert!((y - 1.0).abs() < 1e-4);
    }

    #[test]
    fn lowpass_zero_cutoff_or_dt_passes_through_and_nan_is_ignored() {
        let mut lp = LowPass::default();
        assert_eq!(lp.step(3.0, 0.0, 0.016), 3.0);
        let before = lp.step(1.0, 120.0, 0.016);
        assert_eq!(lp.step(f32::NAN, 120.0, 0.016), before);
    }

    // -- rate limiter ---------------------------------------------------------

    #[test]
    fn rate_limiter_spaces_sends() {
        let mut rl = RateLimiter::new(Duration::from_millis(10));
        let t0 = Instant::now();
        assert!(rl.ready(t0), "first call is always due");
        assert!(!rl.ready(t0 + Duration::from_millis(5)));
        assert!(rl.ready(t0 + Duration::from_millis(10)));
        assert!(!rl.ready(t0 + Duration::from_millis(19)));
        assert!(rl.ready(t0 + Duration::from_millis(25)));
    }

    // -- 400 Hz telemetry DSP parity ([C7]) ----------------------------------

    fn base_tel() -> FfbTelemetry {
        FfbTelemetry {
            speed_mps: 30.0,
            susp_comp: [0.042, 0.042, 0.046, 0.046],
            gear: 3,
            ..FfbTelemetry::default()
        }
    }

    #[test]
    fn telemetry_damping_and_friction_oppose_steering_velocity() {
        let now = Instant::now();
        // Zero damping & friction yields zero force during a steer ramp with 0 rack Nm.
        let c_zero = FfbConfig {
            gain: 1.0,
            min_force: 0.0,
            damping: 0.0,
            friction: 0.0,
            ..FfbConfig::default()
        };
        let mut r_zero = RackWindow::default();
        let mut lim = RateLimiter::new(Duration::ZERO);
        for k in 0..20 {
            let mut tel = base_tel();
            tel.steer_norm = (k as f32) * 0.005;
            r_zero.sample_telemetry(tel, &c_zero);
        }
        assert_eq!(r_zero.command(&c_zero, &mut lim, now), Some(0));

        // Nonzero damping adds positive opposing Nm when turning left (+steer_vel).
        let c_damp = FfbConfig { damping: 0.35, friction: 0.0, ..c_zero.clone() };
        let mut r_damp = RackWindow::default();
        let mut lim_d = RateLimiter::new(Duration::ZERO);
        for k in 0..20 {
            let mut tel = base_tel();
            tel.steer_norm = (k as f32) * 0.005;
            r_damp.sample_telemetry(tel, &c_damp);
        }
        let mag_damp = r_damp.command(&c_damp, &mut lim_d, now).unwrap();
        assert!(mag_damp > 300, "damping should oppose +steer_vel, got {mag_damp}");

        // Nonzero Coulomb friction also opposes steering motion independently of damping.
        let c_fric = FfbConfig { damping: 0.0, friction: 0.08, ..c_zero };
        let mut r_fric = RackWindow::default();
        let mut lim_f = RateLimiter::new(Duration::ZERO);
        for k in 0..20 {
            let mut tel = base_tel();
            tel.steer_norm = (k as f32) * 0.005;
            r_fric.sample_telemetry(tel, &c_fric);
        }
        let mag_fric = r_fric.command(&c_fric, &mut lim_f, now).unwrap();
        assert!(mag_fric > 200, "friction should oppose +steer_vel, got {mag_fric}");
    }

    #[test]
    fn telemetry_kerb_hpf_fires_on_asymmetric_impulse_and_decays_to_zero() {
        let now = Instant::now();
        let c = FfbConfig {
            gain: 1.0,
            min_force: 0.0,
            damping: 0.0,
            friction: 0.0,
            kerb_vibration_gain: 0.8,
            ..FfbConfig::default()
        };
        let mut rack = RackWindow::default();
        let mut lim = RateLimiter::new(Duration::ZERO);
        // Prime steady baseline
        rack.sample_telemetry(base_tel(), &c);
        let _ = rack.command(&c, &mut lim, now);
        // Asymmetric FL kerb hit (+20 mm on FL, 0 on FR)
        let mut hit = base_tel();
        hit.susp_comp[1] = 0.062;
        rack.sample_telemetry(hit, &c);
        let impulse = rack.command(&c, &mut lim, now).unwrap();
        assert!(impulse.abs() > 150, "asymmetric kerb hit must kick rack, got {impulse}");
        // Hold constant compression for 200 ticks (0.5 s): 8 Hz HPF must decay DC offset to ~0
        for _ in 0..200 {
            rack.sample_telemetry(hit, &c);
            let _ = rack.command(&c, &mut lim, now);
        }
        rack.sample_telemetry(hit, &c);
        let settled = rack.command(&c, &mut lim, now).unwrap();
        assert!(settled.abs() < 5, "steady kerb offset must decay via HPF, got {settled}");
    }

    #[test]
    fn telemetry_understeer_drop_lightens_cornering_and_ignores_straight_braking() {
        let now = Instant::now();
        let c_on = FfbConfig {
            gain: 1.0,
            min_force: 0.0,
            damping: 0.0,
            friction: 0.0,
            understeer_drop: 1.0,
            ..FfbConfig::default()
        };
        let c_off = FfbConfig { understeer_drop: 0.0, ..c_on.clone() };
        let mut r_on = RackWindow::default();
        let mut r_off = RackWindow::default();
        let mut lim1 = RateLimiter::new(Duration::ZERO);
        let mut lim2 = RateLimiter::new(Duration::ZERO);

        let mut tel = base_tel();
        tel.torque_nm = 10.0;
        tel.slip_angle = [0.22, 0.22, 0.05, 0.05]; // heavy front understeer
        tel.front_util = 1.0;
        for _ in 0..60 {
            r_on.sample_telemetry(tel, &c_on);
            r_off.sample_telemetry(tel, &c_off);
            let _ = r_on.command(&c_on, &mut lim1, now);
            let _ = r_off.command(&c_off, &mut lim2, now);
        }
        r_on.sample_telemetry(tel, &c_on);
        r_off.sample_telemetry(tel, &c_off);
        let m_on = r_on.command(&c_on, &mut lim1, now).unwrap();
        let m_off = r_off.command(&c_off, &mut lim2, now).unwrap();
        assert!(
            m_on < m_off - 800,
            "understeer_drop=1.0 must lighten steady torque ({m_on} vs {m_off})"
        );

        // Straight-line hard braking (slip_angle == 0) must NOT wash out torque.
        let mut r_brk = RackWindow::default();
        let mut lim3 = RateLimiter::new(Duration::ZERO);
        let mut brk = base_tel();
        brk.torque_nm = 10.0;
        brk.brake_norm = 0.9;
        brk.front_slip_ratio = [-0.15, -0.15];
        brk.front_util = 1.0;
        for _ in 0..60 {
            r_brk.sample_telemetry(brk, &c_on);
            let _ = r_brk.command(&c_on, &mut lim3, now);
        }
        r_brk.sample_telemetry(brk, &c_on);
        let m_brk = r_brk.command(&c_on, &mut lim3, now).unwrap();
        assert!((m_brk - m_off).abs() < 300, "straight braking must not trigger understeer washout ({m_brk} vs {m_off})");
    }

    #[test]
    fn telemetry_sop_gyro_lockup_shift_bumpstop_and_slew_limiter() {
        let now = Instant::now();
        let c = FfbConfig {
            gain: 1.0,
            min_force: 0.0,
            damping: 0.0,
            friction: 0.0,
            kerb_vibration_gain: 0.0,
            understeer_drop: 0.0,
            ..FfbConfig::default()
        };

        // SoP yaw-rate gyro: +yaw_rate adds +Nm countersteer lead.
        let mut r_gyro = RackWindow::default();
        let mut lim = RateLimiter::new(Duration::ZERO);
        let mut tg = base_tel();
        tg.yaw_rate = 1.5;
        r_gyro.sample_telemetry(tg, &c);
        let m_gyro = r_gyro.command(&c, &mut lim, now).unwrap();
        assert!(m_gyro > 300, "SoP gyro must lead countersteer, got {m_gyro}");

        // Front brake lockup shudder oscillates with zero mean (both + and - peaks).
        let mut r_lk = RackWindow::default();
        let mut lim_lk = RateLimiter::new(Duration::ZERO);
        let mut tlk = base_tel();
        tlk.brake_norm = 1.0;
        tlk.front_slip_ratio = [-0.95, -0.95];
        let mut lo = 0i32;
        let mut hi = 0i32;
        for _ in 0..80 {
            r_lk.sample_telemetry(tlk, &c);
            let m = r_lk.command(&c, &mut lim_lk, now).unwrap();
            lo = lo.min(m);
            hi = hi.max(m);
        }
        assert!(hi > 200 && lo < -200, "lockup shudder must oscillate symmetrically: [{lo}, {hi}]");

        // Sequential shift kick on gear change (<= 0.65 Nm, decays over 18 ms).
        let mut r_sh = RackWindow::default();
        let mut lim_sh = RateLimiter::new(Duration::ZERO);
        let mut tsh = base_tel();
        tsh.gear = 2;
        r_sh.sample_telemetry(tsh, &c);
        assert_eq!(r_sh.command(&c, &mut lim_sh, now), Some(0));
        tsh.gear = 3;
        r_sh.sample_telemetry(tsh, &c);
        let m_sh = r_sh.command(&c, &mut lim_sh, now).unwrap();
        assert!(m_sh > 200 && m_sh <= 400, "upshift kick expected ~0.58 Nm (~322 mag), got {m_sh}");

        // Suspension bumpstop jolt past 0.115 m compression.
        let mut r_bs = RackWindow::default();
        let mut lim_bs = RateLimiter::new(Duration::ZERO);
        let mut tbs = base_tel();
        r_bs.sample_telemetry(tbs, &c);
        let _ = r_bs.command(&c, &mut lim_bs, now);
        tbs.susp_comp[0] = 0.135;
        r_bs.sample_telemetry(tbs, &c);
        let m_bs = r_bs.command(&c, &mut lim_bs, now).unwrap();
        assert!(m_bs.abs() > 300, "bumpstop compression past 0.115 m must jolt rack, got {m_bs}");

        // Wrist-safe 380 Nm/s slew limiter caps sudden upward crash spikes but NEVER slows unloading toward zero.
        let mut r_sl = RackWindow::default();
        let mut lim_sl = RateLimiter::new(Duration::ZERO);
        let mut t0 = base_tel();
        t0.torque_nm = 0.0;
        r_sl.sample_telemetry(t0, &c);
        let _ = r_sl.command(&c, &mut lim_sl, now);
        // Huge 18 Nm 1-tick crash spike: limited to 380 * 0.0025 = 0.95 Nm (~528 mag)!
        let mut tspike = base_tel();
        tspike.torque_nm = 18.0;
        let c_fast = FfbConfig { smoothing_hz: 1000.0, ..c };
        r_sl.sample_telemetry(tspike, &c_fast);
        let m_spike = r_sl.command(&c_fast, &mut lim_sl, now).unwrap();
        assert!(m_spike <= 600, "slew limiter must cap 1-tick crash spike, got {m_spike}");
        // Unloading back to 0.0 Nm from steady high torque must NOT be slowed down.
        for _ in 0..40 {
            r_sl.sample_telemetry(tspike, &c_fast);
            let _ = r_sl.command(&c_fast, &mut lim_sl, now);
        }
        let mut tdrop = base_tel();
        tdrop.torque_nm = 0.0;
        r_sl.sample_telemetry(tdrop, &c_fast);
        let m_drop = r_sl.command(&c_fast, &mut lim_sl, now).unwrap();
        assert!(m_drop < 1000, "unloading toward zero must never be slew-limited, got {m_drop}");
    }

    #[test]
    fn telemetry_engages_from_neutral_and_lets_go_on_reversal() {
        let now = Instant::now();
        let c = FfbConfig { smoothing_hz: 0.0, ..FfbConfig::default() };
        let mut lim = RateLimiter::new(Duration::ZERO);
        let initial = torque_to_magnitude(IMPACT_SLEW_NM_PER_SEC * crate::game_loop::DT as f32, &c);
        for dir in [-1, 1] {
            let mut r = RackWindow::default();
            let mut t = base_tel();
            t.torque_nm = 24.0 * dir as f32;
            for _ in 0..28 { r.sample_telemetry(t, &c); }
            assert_eq!(r.command(&c, &mut lim, now), Some(dir * initial));
            for _ in 0..32 {
                r.sample_telemetry(t, &c);
                r.command(&c, &mut lim, now);
            }
            assert!((r.prev_out_nm - t.torque_nm).abs() < 0.001);
            t.torque_nm = -t.torque_nm;
            r.sample_telemetry(t, &c);
            assert_eq!(r.command(&c, &mut lim, now), Some(0));
            r.sample_telemetry(t, &c);
            assert_eq!(r.command(&c, &mut lim, now), Some(-dir * initial));
            // Mean still points the old way, but the newest sample reversed.
            for _ in 0..3 { r.sample_telemetry(t, &c); }
            t.torque_nm = -t.torque_nm;
            r.sample_telemetry(t, &c);
            assert_eq!(r.command(&c, &mut lim, now), Some(0));
            t.speed_mps = f32::NAN;
            r.sample_telemetry(t, &c);
            assert_eq!(r.command(&c, &mut lim, now), Some(0));
            t.speed_mps = 30.0;
            r.sample_telemetry(t, &c);
            assert_eq!(r.command(&c, &mut lim, now), Some(dir * initial));
        }
    }

    #[test]
    fn mapped_rim_only_pushes_past_lock_and_releases_on_return() {
        let rim = crate::input::Rim { degrees: 900, product: 0x1234_5678 };
        let cfg = FfbConfig { damping: 0.0, friction: 0.0, ..FfbConfig::default() };
        for side in [-1.0, 1.0] {
            let mut rack = RackWindow::default();
            let mut limiter = RateLimiter::new(Duration::ZERO);
            let mut report = |degrees: f32| {
                let mut t = base_tel();
                t.raw_steer = rim.travel(-side * degrees / 450.0).unwrap();
                t.steer_norm = t.raw_steer.clamp(-1.0, 1.0);
                rack.sample_telemetry(t, &cfg);
                rack.command(&cfg, &mut limiter, Instant::now()).unwrap()
            };
            assert_eq!(report(342.0), 0);
            let first = report(450.0);
            let rise = torque_to_magnitude(IMPACT_SLEW_NM_PER_SEC * crate::game_loop::DT as f32, &cfg);
            assert_eq!(first, side as i32 * rise);
            for _ in 0..32 {
                let force = report(450.0) * side as i32;
                assert!((rise..=DI_MAX_MAGNITUDE as i32).contains(&force));
            }
            assert_eq!(report(342.0), 0);
            assert_eq!(report(0.0), 0);
        }
    }

    #[test]
    fn telemetry_soft_lock_endstop_opposes_over_rotation_only() {
        let now = Instant::now();
        let c = FfbConfig {
            gain: 1.0,
            min_force: 0.0,
            damping: 0.0,
            friction: 0.0,
            kerb_vibration_gain: 0.0,
            understeer_drop: 0.0,
            ..FfbConfig::default()
        };

        // Strictly inactive inside |raw_steer| <= 1.0.
        let mut r_in = RackWindow::default();
        let mut lim = RateLimiter::new(Duration::ZERO);
        let mut t = base_tel();
        t.steer_norm = 1.0;
        t.raw_steer = 1.0;
        r_in.sample_telemetry(t, &c);
        assert_eq!(r_in.command(&c, &mut lim, now), Some(0));

        // Strongly opposes over-rotation past +1.0 and symmetrically past -1.0.
        let mut r_pos = RackWindow::default();
        let mut lim_pos = RateLimiter::new(Duration::ZERO);
        let mut tp = base_tel();
        tp.steer_norm = 1.0;
        tp.raw_steer = 1.15;
        // Run enough ticks for slew limiter to settle on full endstop spring force.
        let mut m_pos = 0;
        for _ in 0..16 {
            r_pos.sample_telemetry(tp, &c);
            m_pos = r_pos.command(&c, &mut lim_pos, now).unwrap();
        }
        assert!(m_pos > 3500, "positive over-rotation must produce strong +Nm endstop, got {m_pos}");

        let mut r_neg = RackWindow::default();
        let mut lim_neg = RateLimiter::new(Duration::ZERO);
        let mut tn = base_tel();
        tn.steer_norm = -1.0;
        tn.raw_steer = -1.15;
        let mut m_neg = 0;
        for _ in 0..16 {
            r_neg.sample_telemetry(tn, &c);
            m_neg = r_neg.command(&c, &mut lim_neg, now).unwrap();
        }
        assert_eq!(m_neg, -m_pos, "soft-lock endstop must be odd-symmetric: {m_pos} vs {m_neg}");
    }

    #[test]
    fn no_damage_thump_on_locked_unloaded_or_fresh_tires() {
        let c = FfbConfig::default();
        for (spin, load, flat) in [(0.0_f32, 2400.0, 0.7), (0.1, 0.0, 0.7), (0.1, 2400.0, 0.0)] {
            let mut rack = RackWindow::default();
            let mut t = base_tel();
            t.flat_spot[0] = flat;
            t.wheel_load[0] = load;
            for step in 0..400 {
                t.wheel_spin[0] = spin * step as f32;
                rack.sample_telemetry(t, &c);
                assert!(rack.tactile_sum.abs() < 1e-6);
            }
        }
    }

    #[test]
    fn telemetry_wheel_phase_flat_spot_and_damage_thump_is_zero_mean() {
        let now = Instant::now();
        let c = FfbConfig {
            gain: 1.0,
            min_force: 0.0,
            damping: 0.0,
            friction: 0.0,
            kerb_vibration_gain: 0.0,
            understeer_drop: 0.0,
            ..FfbConfig::default()
        };

        // Pick speed so one wheel revolution = exact integer tick count (N = 40 ticks -> 0.10 s):
        // omega = 2*pi / 0.10 = 62.83185 rad/s -> speed = omega * 0.33 = 20.73451 m/s.
        let speed_exact = (std::f32::consts::TAU / 0.10) * 0.33;

        // Asymmetric FR wheel damage -> rhythmic zero-mean thump over 10 exact revolutions.
        let mut r_fr = RackWindow::default();
        let mut lim_fr = RateLimiter::new(Duration::ZERO);
        let mut t_fr = base_tel();
        t_fr.speed_mps = speed_exact;
        t_fr.wheel_damage = [0.8, 0.0, 0.0, 0.0];
        let mut sum_fr = 0i64;
        let mut hi_fr = 0i32;
        let mut lo_fr = 0i32;
        t_fr.wheel_load[0] = 2400.0;
        for step in 0..400 {
            t_fr.wheel_spin[0] = (step % 40) as f32 * std::f32::consts::TAU / 40.0;
            r_fr.sample_telemetry(t_fr, &c);
            let m = r_fr.command(&c, &mut lim_fr, now).unwrap();
            sum_fr += i64::from(m);
            hi_fr = hi_fr.max(m);
            lo_fr = lo_fr.min(m);
        }
        let mean_fr = (sum_fr as f32) / 400.0;
        assert!(hi_fr > 400 && lo_fr < -150, "FR wheel damage must thump rhythmically: [{lo_fr}, {hi_fr}]");
        assert!(mean_fr.abs() < 25.0, "wheel thump must be zero-mean across revolutions, got {mean_fr}");

        // Asymmetric FL flat-spot has opposite polarity to FR!
        let mut r_fl = RackWindow::default();
        let mut lim_fl = RateLimiter::new(Duration::ZERO);
        let mut t_fl = base_tel();
        t_fl.speed_mps = speed_exact;
        t_fl.flat_spot = [0.0, 0.8, 0.0, 0.0];
        let mut hi_fl = 0i32;
        let mut lo_fl = 0i32;
        let mut sum_fl = 0i64;
        t_fl.wheel_load[1] = 2400.0;
        for step in 0..400 {
            t_fl.wheel_spin[1] = (step % 40) as f32 * std::f32::consts::TAU / 40.0;
            r_fl.sample_telemetry(t_fl, &c);
            let m = r_fl.command(&c, &mut lim_fl, now).unwrap();
            sum_fl += i64::from(m);
            hi_fl = hi_fl.max(m);
            lo_fl = lo_fl.min(m);
        }
        let mean_fl = (sum_fl as f32) / 400.0;
        assert!(lo_fl < -400 && hi_fl > 150, "FL flat-spot must thump with opposite polarity: [{lo_fl}, {hi_fl}]");
        assert!(mean_fl.abs() < 25.0, "FL flat-spot thump must be zero-mean, got {mean_fl}");
    }
}
