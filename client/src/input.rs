//! Input sources. Hardware is polled at ~1 kHz on a dedicated thread; each
//! 400 Hz sim tick consumes the *latest* sample (CONTRACTS.md §2).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use gilrs::{Axis, Button, Gilrs};

/// Raw, un-quantized analog input state.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct RawInput {
    /// Kernel convention: +1.0 full left, −1.0 full right.
    pub steer: f32,
    /// 0.0 .. 1.0
    pub throttle: f32,
    /// 0.0 .. 1.0
    pub brake: f32,
    pub handbrake: bool,
    pub shift_up: bool,
    pub shift_down: bool,
}

pub trait InputSource: Send + Sync {
    /// Return the most recent input sample. Must be cheap (called at 400 Hz).
    fn sample(&self) -> RawInput;
}

// ---------------------------------------------------------------------------
// Axis/trigger binding configuration
// ---------------------------------------------------------------------------

/// A gilrs input a channel can be bound to: an axis or an analog button.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Binding {
    Axis(Axis),
    Button(Button),
}

/// Parse a CLI binding name, e.g. "leftstickx", "rightz", "righttrigger2".
pub fn parse_binding(name: &str) -> Option<Binding> {
    let n = name.to_ascii_lowercase();
    let axis = match n.as_str() {
        "leftstickx" => Some(Axis::LeftStickX),
        "leftsticky" => Some(Axis::LeftStickY),
        "rightstickx" => Some(Axis::RightStickX),
        "rightsticky" => Some(Axis::RightStickY),
        "leftz" => Some(Axis::LeftZ),
        "rightz" => Some(Axis::RightZ),
        "dpadx" => Some(Axis::DPadX),
        "dpady" => Some(Axis::DPadY),
        _ => None,
    };
    if let Some(a) = axis {
        return Some(Binding::Axis(a));
    }
    match n.as_str() {
        "lefttrigger" => Some(Binding::Button(Button::LeftTrigger)),
        "lefttrigger2" => Some(Binding::Button(Button::LeftTrigger2)),
        "righttrigger" => Some(Binding::Button(Button::RightTrigger)),
        "righttrigger2" => Some(Binding::Button(Button::RightTrigger2)),
        "south" => Some(Binding::Button(Button::South)),
        "east" => Some(Binding::Button(Button::East)),
        "north" => Some(Binding::Button(Button::North)),
        "west" => Some(Binding::Button(Button::West)),
        _ => None,
    }
}

pub fn parse_shift_button(name: &str) -> Result<Button, String> {
    match parse_binding(name) {
        Some(Binding::Button(Button::East)) => Err("east is reserved for the handbrake".into()),
        Some(Binding::Button(button)) => Ok(button),
        _ => Err(format!("unknown shift button '{name}'")),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct WheelConfig {
    pub steer: Binding,
    pub throttle: Binding,
    pub brake: Binding,
    pub handbrake: Button,
    pub shift_up: Option<Button>,
    pub shift_down: Option<Button>,
}

impl Default for WheelConfig {
    fn default() -> Self {
        WheelConfig {
            steer: Binding::Axis(Axis::LeftStickX),
            throttle: Binding::Button(Button::RightTrigger2),
            brake: Binding::Button(Button::LeftTrigger2),
            handbrake: Button::East,
            shift_up: Some(Button::RightTrigger),
            shift_down: Some(Button::LeftTrigger),
        }
    }
}

impl WheelConfig {
    fn read(&self, value: impl Fn(Binding) -> f32, pressed: impl Fn(Button) -> bool) -> RawInput {
        // gilrs horizontal axes are positive to the right. Keep custom
        // non-horizontal bindings in their original orientation.
        let steer = value(self.steer).clamp(-1.0, 1.0);
        let steer = match self.steer {
            Binding::Axis(Axis::LeftStickX | Axis::RightStickX | Axis::DPadX) => -steer,
            _ => steer,
        };
        RawInput {
            steer,
            throttle: value(self.throttle).clamp(0.0, 1.0),
            brake: value(self.brake).clamp(0.0, 1.0),
            handbrake: pressed(self.handbrake),
            shift_up: self.shift_up.is_some_and(&pressed),
            shift_down: self.shift_down.is_some_and(pressed),
        }
    }
}

// ---------------------------------------------------------------------------
// Wheel / gamepad input (gilrs, dedicated ~1 kHz poll thread)
// ---------------------------------------------------------------------------

pub struct WheelInput {
    latest: Arc<Mutex<Option<RawInput>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl WheelInput {
    /// Spawn the 1 kHz polling thread. Fails if gilrs cannot initialize or no
    /// gamepad is connected at startup.
    pub fn new(config: WheelConfig) -> Result<WheelInput, String> {
        // Probe on the calling thread so failure is synchronous.
        let probe = Gilrs::new().map_err(|e| format!("gilrs init failed: {e}"))?;
        if probe.gamepads().next().is_none() {
            return Err("no gamepad/wheel detected by gilrs".into());
        }
        drop(probe);

        let latest = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        let latest_t = Arc::clone(&latest);
        let stop_t = Arc::clone(&stop);

        let handle = std::thread::Builder::new()
            .name("input-poll-1khz".into())
            .spawn(move || poll_loop(config, latest_t, stop_t))
            .map_err(|e| format!("failed to spawn input thread: {e}"))?;

        Ok(WheelInput { latest, stop, handle: Some(handle) })
    }
}

fn read_binding(gamepad: &gilrs::Gamepad<'_>, b: Binding) -> f32 {
    match b {
        Binding::Axis(a) => gamepad.axis_data(a).map(|d| d.value()).unwrap_or(0.0),
        Binding::Button(btn) => gamepad.button_data(btn).map(|d| d.value()).unwrap_or(0.0),
    }
}

fn poll_loop(config: WheelConfig, latest: Arc<Mutex<Option<RawInput>>>, stop: Arc<AtomicBool>) {
    // gilrs context lives on this thread (it is not Send on every platform).
    let mut gilrs = match Gilrs::new() {
        Ok(g) => g,
        Err(e) => {
            eprintln!("input thread: gilrs init failed: {e}");
            return;
        }
    };
    const PERIOD: Duration = Duration::from_micros(1000);
    // sleep() overshoot margin before switching to the busy tail
    const SPIN_MARGIN: Duration = Duration::from_micros(300);

    // Stick to one device for the session. A disconnected wheel must never
    // leave a held pedal in the sample or hand control to a different pad.
    let mut device = None;
    while !stop.load(Ordering::Relaxed) {
        let t0 = Instant::now();

        // Drain events so cached gamepad state is current.
        while gilrs.next_event().is_some() {}

        if device.is_none() {
            device = gilrs.gamepads().next().map(|(id, _)| id);
        }
        let raw = device.and_then(|id| gilrs.connected_gamepad(id)).map(|pad| {
            config.read(|binding| read_binding(&pad, binding), |button| pad.is_pressed(button))
        });
        *latest.lock().unwrap() = raw;

        // ~1 kHz pacing: coarse sleep, then busy tail for precision.
        let elapsed = t0.elapsed();
        if elapsed + SPIN_MARGIN < PERIOD {
            std::thread::sleep(PERIOD - elapsed - SPIN_MARGIN);
        }
        while t0.elapsed() < PERIOD {
            std::hint::spin_loop();
        }
    }
}

impl InputSource for WheelInput {
    fn sample(&self) -> RawInput {
        self.latest.lock().unwrap().unwrap_or_default()
    }
}

impl Drop for WheelInput {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

/// Keyboard shifts are available even when a wheel supplies the axes.
pub struct SelectedInput {
    pub keyboard: KeyboardInput,
    wheel: Option<WheelInput>,
}

impl SelectedInput {
    pub fn new(wheel: Option<WheelInput>) -> Self {
        Self { wheel, keyboard: KeyboardInput::new() }
    }
}

impl InputSource for SelectedInput {
    fn sample(&self) -> RawInput {
        let Some(wheel) = &self.wheel else { return self.keyboard.sample() };
        let mut raw = wheel.sample();
        let keys = self.keyboard.state.lock().unwrap();
        raw.shift_up |= keys.shift_up;
        raw.shift_down |= keys.shift_down;
        raw
    }
}

/// Names of gamepads gilrs can currently see (for auto-select + `devices`).
pub fn detect_gamepads() -> Vec<String> {
    match Gilrs::new() {
        Ok(g) => g
            .gamepads()
            .map(|(_, gp)| format!("{} ({:?})", gp.name(), gp.power_info()))
            .collect(),
        Err(_) => Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Keyboard input (fed from winit events, smoothed so it is drivable)
// ---------------------------------------------------------------------------

/// Digital controls the window event loop maps keys onto.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Control {
    SteerLeft,
    SteerRight,
    Throttle,
    Brake,
    Handbrake,
    ShiftUp,
    ShiftDown,
}

#[derive(Debug, Default)]
struct KbState {
    left: bool,
    right: bool,
    throttle: bool,
    brake: bool,
    handbrake: bool,
    shift_up: bool,
    shift_down: bool,
    // smoothed analog values
    steer: f32,
    throttle_v: f32,
    brake_v: f32,
    last: Option<Instant>,
}

/// Digital keys with attack/release smoothing. Steer slews at
/// [`STEER_SLEW`]/s toward the held direction and recenters a bit faster.
pub struct KeyboardInput {
    state: Mutex<KbState>,
}

pub const STEER_SLEW: f32 = 3.0; // full-scale units per second, per spec
pub const STEER_RECENTER: f32 = 5.0;
pub const THROTTLE_ATTACK: f32 = 4.0;
pub const THROTTLE_RELEASE: f32 = 8.0;
pub const BRAKE_ATTACK: f32 = 6.0;
pub const BRAKE_RELEASE: f32 = 10.0;

impl KeyboardInput {
    pub fn new() -> Self {
        Self { state: Mutex::new(KbState::default()) }
    }

    pub fn clear(&self) {
        *self.state.lock().unwrap() = KbState::default();
    }

    /// Feed a key transition from the window event loop.
    pub fn set_control(&self, control: Control, pressed: bool) {
        let mut s = self.state.lock().unwrap();
        match control {
            Control::SteerLeft => s.left = pressed,
            Control::SteerRight => s.right = pressed,
            Control::Throttle => s.throttle = pressed,
            Control::Brake => s.brake = pressed,
            Control::Handbrake => s.handbrake = pressed,
            Control::ShiftUp => s.shift_up = pressed,
            Control::ShiftDown => s.shift_down = pressed,
        }
    }

    /// Advance smoothing by `dt` seconds and return the state. Split out from
    /// `sample()` so tests can drive time deterministically.
    /// Kernel convention (+Y yaw): +1.0 = full left, -1.0 = full right.
    fn advance(&self, dt: f32) -> RawInput {
        let mut s = self.state.lock().unwrap();
        let target_steer = (s.left as i32 - s.right as i32) as f32;

        let rate = if target_steer == 0.0 { STEER_RECENTER } else { STEER_SLEW };
        let max_delta = rate * dt;
        let delta = (target_steer - s.steer).clamp(-max_delta, max_delta);
        s.steer = (s.steer + delta).clamp(-1.0, 1.0);

        s.throttle_v = slew01(s.throttle_v, s.throttle, THROTTLE_ATTACK, THROTTLE_RELEASE, dt);
        s.brake_v = slew01(s.brake_v, s.brake, BRAKE_ATTACK, BRAKE_RELEASE, dt);

        RawInput {
            steer: s.steer,
            throttle: s.throttle_v,
            brake: s.brake_v,
            handbrake: s.handbrake,
            shift_up: s.shift_up,
            shift_down: s.shift_down,
        }
    }
}

fn slew01(current: f32, held: bool, attack: f32, release: f32, dt: f32) -> f32 {
    let target = if held { 1.0 } else { 0.0 };
    let rate = if held { attack } else { release };
    let max_delta = rate * dt;
    (current + (target - current).clamp(-max_delta, max_delta)).clamp(0.0, 1.0)
}

impl InputSource for KeyboardInput {
    fn sample(&self) -> RawInput {
        let now = Instant::now();
        let dt = {
            let mut s = self.state.lock().unwrap();
            let dt = s
                .last
                .map(|l| now.duration_since(l).as_secs_f32())
                .unwrap_or(0.0)
                .min(0.1);
            s.last = Some(now);
            dt
        };
        self.advance(dt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game_loop::quantize;

    #[test]
    fn wheel_horizontal_axis_matches_keyboard_at_the_kernel() {
        let config = WheelConfig::default();
        for (x, expected) in [(-1.0, 32767), (0.0, 0), (1.0, -32767)] {
            let raw = config.read(|binding| if binding == config.steer { x } else { 0.0 }, |_| false);
            assert_eq!(quantize(&raw).steer, expected);
        }
    }

    #[test]
    fn disconnected_wheel_clears_held_axes_and_buttons() {
        let config = WheelConfig::default();
        let held = config.read(|_| 1.0, |b| matches!(b, Button::East | Button::RightTrigger));
        let latest = Arc::new(Mutex::new(Some(held)));
        let input = SelectedInput::new(Some(WheelInput {
            latest: Arc::clone(&latest),
            stop: Arc::new(AtomicBool::new(false)),
            handle: None,
        }));
        assert_eq!(quantize(&input.sample()).flags, 0b011);
        assert_eq!(input.sample().throttle, 1.0);
        *latest.lock().unwrap() = None;
        assert_eq!(input.sample(), RawInput::default());

        // Reconnect, then use a keyboard downshift with wheel axes.
        *latest.lock().unwrap() = Some(config.read(|_| 0.5, |_| false));
        input.keyboard.set_control(Control::ShiftDown, true);
        assert_eq!(quantize(&input.sample()).flags, 0b100);
        assert_eq!(input.sample().throttle, 0.5);
        input.keyboard.clear();
        assert_eq!(quantize(&input.sample()).flags, 0);
    }

    #[test]
    fn shifters_and_keys_log_the_same_held_levels() {
        let input = SelectedInput::new(None);
        let config = WheelConfig::default();
        for (button, key, flags) in [
            (Button::RightTrigger, Control::ShiftUp, 2),
            (Button::LeftTrigger, Control::ShiftDown, 4),
        ] {
            let paddle = config.read(|_| 0.0, |b| b == button);
            assert_eq!(quantize(&paddle).flags, flags);
            input.keyboard.set_control(key, true);
            for _ in 0..100 {
                assert_eq!(quantize(&input.sample()).flags, flags);
            }
            input.keyboard.set_control(key, false);
            assert_eq!(quantize(&input.sample()).flags, 0);
        }
    }

    #[test]
    fn keyboard_steer_slews_at_3_per_second() {
        let kb = KeyboardInput::new();
        kb.set_control(Control::SteerLeft, true);
        // 0.1 s at 3/s -> +0.3 (kernel +Y yaw: +1 = left, -1 = right)
        let r = kb.advance(0.1);
        assert!((r.steer - 0.3).abs() < 1e-5, "steer = {}", r.steer);
        // saturates at +1.0
        for _ in 0..10 {
            kb.advance(0.1);
        }
        assert!((kb.advance(0.0).steer - 1.0).abs() < 1e-5);
        // release: recenters (faster than slew), never overshoots
        kb.set_control(Control::SteerLeft, false);
        let r = kb.advance(0.1);
        assert!(r.steer < 1.0 && r.steer > 0.0);
        for _ in 0..10 {
            kb.advance(0.1);
        }
        assert_eq!(kb.advance(0.0).steer, 0.0);
        // steer right -> negative steer
        kb.set_control(Control::SteerRight, true);
        let r = kb.advance(0.1);
        assert!((r.steer + 0.3).abs() < 1e-5, "steer right = {}", r.steer);
    }

    #[test]
    fn keyboard_throttle_attack_release() {
        let kb = KeyboardInput::new();
        kb.set_control(Control::Throttle, true);
        let r = kb.advance(0.1); // 4/s * 0.1 = 0.4
        assert!((r.throttle - 0.4).abs() < 1e-5);
        kb.set_control(Control::Throttle, false);
        let r = kb.advance(0.025); // 8/s * 0.025 = 0.2 down
        assert!((r.throttle - 0.2).abs() < 1e-5);
    }

    #[test]
    fn keyboard_handbrake_is_instant() {
        let kb = KeyboardInput::new();
        kb.set_control(Control::Handbrake, true);
        assert!(kb.advance(0.001).handbrake);
        kb.set_control(Control::Handbrake, false);
        assert!(!kb.advance(0.001).handbrake);
    }

    #[test]
    fn binding_parser() {
        assert_eq!(parse_binding("LeftStickX"), Some(Binding::Axis(Axis::LeftStickX)));
        assert_eq!(parse_binding("rightz"), Some(Binding::Axis(Axis::RightZ)));
        assert_eq!(
            parse_binding("righttrigger2"),
            Some(Binding::Button(Button::RightTrigger2))
        );
        assert_eq!(parse_binding("warpdrive"), None);
        assert_eq!(parse_shift_button("West"), Ok(Button::West));
        assert!(parse_shift_button("LeftStickX").is_err());
        assert!(parse_shift_button("East").is_err());
    }
}
