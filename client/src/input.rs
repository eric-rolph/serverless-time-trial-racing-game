//! Input sources. Hardware is polled at ~1 kHz on a dedicated thread; each
//! 400 Hz sim tick consumes the *latest* sample (CONTRACTS.md §2).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use gilrs::{Axis, Button, Gilrs};

use crate::game_loop::DT;
use crate::sim::SimState;

/// Raw, un-quantized analog input state.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct RawInput {
    /// Kernel convention: +1.0 full left, −1.0 full right.
    pub steer: f32,
    /// Signed physical travel in car locks. Local feedback only, never logged.
    pub rim_travel: Option<f32>,
    /// 0.0 .. 1.0
    pub throttle: f32,
    /// 0.0 .. 1.0
    pub brake: f32,
    pub handbrake: bool,
    pub shift_up: bool,
    pub shift_down: bool,
}

pub trait InputSource: Send + Sync {
    /// Called exactly once per physics tick with the last committed state.
    fn sample(&self, state: &SimState) -> RawInput;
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

/// Only set for a positively identified DirectInput driving device.
#[derive(Debug, Clone, Copy)]
pub struct Rim {
    pub degrees: u16,
    pub product: u32,
}

impl Rim {
    fn matches(self, pad: &gilrs::Gamepad<'_>) -> bool {
        pad.vendor_id() == Some(self.product as u16) && pad.product_id() == Some((self.product >> 16) as u16)
    }

    pub fn travel(self, axis: f32) -> Option<f32> {
        // AR-01 has ±30° road lock and an 11.4:1 steering ratio.
        let range = f32::from(self.degrees);
        (-1.0..=1.0).contains(&axis).then(|| -axis * range / range.min(684.0))
    }
}

#[derive(Debug, Clone, Copy)]
pub struct WheelConfig {
    pub rim: Option<Rim>,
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
            rim: None,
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
        let axis = value(self.steer);
        let (steer, rim_travel) = if let Some(rim) = self.rim {
            let Some(travel) = rim.travel(axis) else { return RawInput::default() };
            (travel.clamp(-1.0, 1.0), Some(travel))
        } else {
            // Keep the handheld drift gate and existing bindings unchanged.
            let x = if axis.abs() < 0.025 { 0.0 } else { axis.clamp(-1.0, 1.0) };
            let steer = match self.steer {
                Binding::Axis(Axis::LeftStickX | Axis::RightStickX | Axis::DPadX) => -x,
                _ => x,
            };
            (steer, None)
        };
        let raw_throttle = value(self.throttle).clamp(0.0, 1.0);
        let raw_brake = value(self.brake).clamp(0.0, 1.0);
        let south_handbrake = self.handbrake == Button::East
            && self.shift_up != Some(Button::South)
            && self.shift_down != Some(Button::South)
            && pressed(Button::South);
        RawInput {
            steer,
            rim_travel,
            throttle: if raw_throttle < 0.01 { 0.0 } else { raw_throttle },
            brake: if raw_brake < 0.01 { 0.0 } else { raw_brake },
            handbrake: pressed(self.handbrake) || south_handbrake,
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
    product: Option<u32>,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl WheelInput {
    /// Spawn the 1 kHz polling thread. Fails if gilrs cannot initialize or no
    /// gamepad is connected at startup.
    pub fn new(config: WheelConfig) -> Result<WheelInput, String> {
        // Probe on the calling thread so failure is synchronous.
        let probe = Gilrs::new().map_err(|e| format!("gilrs init failed: {e}"))?;
        if let Some(rim) = config.rim {
            let mut matches = probe.gamepads().filter(|(_, pad)| rim.matches(pad));
            let Some((_, pad)) = matches.next() else {
                return Err("no matching wheel input for the DirectInput device".into());
            };
            if matches.next().is_some() {
                return Err("ambiguous wheel input for this USB product".into());
            }
            if !matches!(config.steer, Binding::Axis(a @ (Axis::LeftStickX | Axis::RightStickX)) if pad.axis_code(a).is_some()) {
                return Err("wheel range requires a mapped horizontal steering axis".into());
            }
        } else if probe.gamepads().next().is_none() {
            return Err("no gamepad/wheel detected by gilrs".into());
        }
        drop(probe);

        let latest = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        let paused = Arc::new(AtomicBool::new(false));
        let latest_t = Arc::clone(&latest);
        let stop_t = Arc::clone(&stop);
        let paused_t = Arc::clone(&paused);

        let handle = std::thread::Builder::new()
            .name("input-poll-1khz".into())
            .spawn(move || poll_loop(config, latest_t, stop_t, paused_t))
            .map_err(|e| format!("failed to spawn input thread: {e}"))?;

        Ok(WheelInput { latest, product: config.rim.map(|r| r.product), stop, paused, handle: Some(handle) })
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Relaxed);
        if self.product.is_some() {
            // Do not replay a pre-pause angle before the next device poll.
            *self.latest.lock().unwrap() = None;
        }
    }
}

#[derive(Default)]
struct TriggerAxisTracker {
    left_z_bipolar: bool,
    right_z_bipolar: bool,
}

fn read_axis_trigger(raw: f32, bipolar: &mut bool) -> f32 {
    if raw <= -0.5 {
        *bipolar = true;
    }
    if *bipolar {
        ((raw + 1.0) * 0.5).clamp(0.0, 1.0)
    } else {
        raw.clamp(0.0, 1.0)
    }
}

fn read_binding(gamepad: &gilrs::Gamepad<'_>, b: Binding, tracker: &mut TriggerAxisTracker) -> f32 {
    match b {
        Binding::Axis(Axis::LeftZ) => {
            let v = gamepad.axis_data(Axis::LeftZ).map(|d| d.value()).unwrap_or(0.0);
            read_axis_trigger(v, &mut tracker.left_z_bipolar)
        }
        Binding::Axis(Axis::RightZ) => {
            let v = gamepad.axis_data(Axis::RightZ).map(|d| d.value()).unwrap_or(0.0);
            read_axis_trigger(v, &mut tracker.right_z_bipolar)
        }
        Binding::Axis(a) => gamepad.axis_data(a).map(|d| d.value()).unwrap_or(0.0),
        Binding::Button(Button::RightTrigger2) => {
            let bv = gamepad.button_data(Button::RightTrigger2).map(|d| d.value()).unwrap_or(0.0);
            if bv > 0.01 {
                bv
            } else if let Some(ad) = gamepad.axis_data(Axis::RightZ) {
                read_axis_trigger(ad.value(), &mut tracker.right_z_bipolar)
            } else {
                bv
            }
        }
        Binding::Button(Button::LeftTrigger2) => {
            let bv = gamepad.button_data(Button::LeftTrigger2).map(|d| d.value()).unwrap_or(0.0);
            if bv > 0.01 {
                bv
            } else if let Some(ad) = gamepad.axis_data(Axis::LeftZ) {
                read_axis_trigger(ad.value(), &mut tracker.left_z_bipolar)
            } else {
                bv
            }
        }
        Binding::Button(btn) => gamepad.button_data(btn).map(|d| d.value()).unwrap_or(0.0),
    }
}

fn poll_loop(
    config: WheelConfig,
    latest: Arc<Mutex<Option<RawInput>>>,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
) {
    // gilrs context lives on this thread (it is not Send on every platform).
    let defaults = config.rim.is_none();
    let mut gilrs = match gilrs::GilrsBuilder::new()
        .with_default_filters(defaults)
        .set_update_state(defaults)
        .build()
    {
        Ok(g) => g,
        Err(e) => {
            eprintln!("input thread: gilrs init failed: {e}");
            return;
        }
    };
    const PERIOD: Duration = Duration::from_micros(1000);
    // sleep() overshoot margin before switching to the busy tail
    const SPIN_MARGIN: Duration = Duration::from_micros(50);

    // Stick to one device for the session. A disconnected wheel must never
    // leave a held pedal in the sample or hand control to a different pad.
    let mut device = if let Some(rim) = config.rim {
        let mut pads = gilrs.gamepads().filter(|(_, p)| rim.matches(p));
        match (pads.next(), pads.next()) {
            (Some((id, _)), None) => Some(id),
            _ => return, // missing or ambiguous between the probe and first poll
        }
    } else {
        None
    };
    let mut tracker = TriggerAxisTracker::default();
    while !stop.load(Ordering::Relaxed) {
        if paused.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(50));
            continue;
        }
        let t0 = Instant::now();

        // Drain events so cached gamepad state is current.
        while let Some(event) = gilrs.next_event() {
            if defaults { continue; } // gilrs already filtered and cached it
            use gilrs::ev::filter::{axis_dpad_to_button, deadzone, Filter, Jitter};
            use gilrs::EventType;
            if device == Some(event.id) && matches!(event.event, EventType::Disconnected) {
                // A replacement with the same product ID is not proof of
                // the same physical wheel. Require a new range selection.
                *latest.lock().unwrap() = None;
                return;
            }
            // A stick's radial dead zone would move the stop and couple
            // steering to the paired axis. Preserve all other gilrs filters.
            if device == Some(event.id) &&
                matches!(event.event, EventType::AxisChanged(a, ..) if config.steer == Binding::Axis(a)) {
                gilrs.update(&event);
            } else if let Some(filtered) = Some(event)
                .filter_ev(&axis_dpad_to_button, &mut gilrs)
                .filter_ev(&Jitter::new(), &mut gilrs)
                .filter_ev(&deadzone, &mut gilrs)
            {
                gilrs.update(&filtered);
            }
        }

        if device.is_none() {
            device = gilrs.gamepads().next().map(|(id, _)| id);
        }
        let raw = device.and_then(|id| gilrs.connected_gamepad(id)).map(|pad| {
            if config.rim.is_some() &&
                !matches!(config.steer, Binding::Axis(axis) if pad.axis_data(axis).is_some()) {
                return RawInput::default();
            }
            let tr = std::cell::RefCell::new(&mut tracker);
            config.read(
                |binding| read_binding(&pad, binding, &mut tr.borrow_mut()),
                |button| pad.is_pressed(button),
            )
        });
        {
            let mut sample = latest.lock().unwrap();
            if !paused.load(Ordering::Relaxed) {
                *sample = raw;
            }
        }

        if raw.is_none() {
            std::thread::sleep(Duration::from_millis(50));
            continue;
        }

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
    fn sample(&self, _: &SimState) -> RawInput {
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

/// Keyboard shifts are available even when a wheel supplies the axes, and an
/// idle connected wheel/pad never blocks keyboard driving or coasting.
pub struct SelectedInput {
    pub keyboard: KeyboardInput,
    wheel: Option<WheelInput>,
    kb_owned: AtomicBool,
}

impl SelectedInput {
    pub fn new(wheel: Option<WheelInput>) -> Self {
        Self { wheel, keyboard: KeyboardInput::new(), kb_owned: AtomicBool::new(false) }
    }

    pub fn is_analog(&self) -> bool {
        self.wheel.is_some()
    }

    pub fn rim_product(&self) -> Option<u32> {
        self.wheel.as_ref()?.product
    }

    pub fn set_paused(&self, paused: bool) {
        if let Some(wheel) = &self.wheel {
            wheel.set_paused(paused);
        }
    }
}

impl InputSource for SelectedInput {
    fn sample(&self, state: &SimState) -> RawInput {
        let Some(wheel) = &self.wheel else { return self.keyboard.sample(state) };
        let mut raw = wheel.sample(state);
        let wheel_active =
            raw.steer.abs() > 0.03 || raw.throttle > 0.03 || raw.brake > 0.03 || raw.handbrake;
        if wheel_active {
            self.kb_owned.store(false, Ordering::Relaxed);
            let mut keys = self.keyboard.state.lock().unwrap();
            keys.clear_drive_smoothers();
            raw.shift_up |= keys.shift_up;
            raw.shift_down |= keys.shift_down;
            return raw;
        }
        let (kb_active, has_kb_drive, kb_moving) = {
            let keys = self.keyboard.state.lock().unwrap();
            let has_drive =
                keys.left || keys.right || keys.throttle || keys.brake || keys.handbrake;
            let moving = has_drive
                || keys.steer.abs() > 1e-4
                || keys.throttle_v > 1e-4
                || keys.brake_v > 1e-4;
            (keys.active, has_drive, moving)
        };
        if !kb_active {
            self.kb_owned.store(false, Ordering::Relaxed);
        } else if has_kb_drive || kb_moving || self.kb_owned.load(Ordering::Relaxed) {
            self.kb_owned.store(true, Ordering::Relaxed);
            let mut kb = self.keyboard.sample(state);
            kb.shift_up |= raw.shift_up;
            kb.shift_down |= raw.shift_down;
            return kb;
        }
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
    FineLeft,
    FineRight,
    ShiftUp,
    ShiftDown,
}

#[derive(Debug, Default)]
struct KbState {
    active: bool,
    left: bool,
    right: bool,
    throttle: bool,
    brake: bool,
    handbrake: bool,
    fine_left: bool,
    fine_right: bool,
    shift_up: bool,
    shift_down: bool,
    // smoothed analog values
    steer: f32,
    throttle_v: f32,
    brake_v: f32,
    counter_steer: f32,
    front_trim: f32,
    yaw_trim: f32,
    previous_rear: f32,
    previous_front: f32,
}

/// Drive all keyboard ramps from the simulation clock. A slow frame can
/// contain many ticks, even though almost no wall time elapses between them.
pub struct KeyboardInput {
    state: Mutex<KbState>,
}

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
        s.active |= pressed;
        match control {
            Control::SteerLeft => s.left = pressed,
            Control::SteerRight => s.right = pressed,
            Control::Throttle => s.throttle = pressed,
            Control::Brake => s.brake = pressed,
            Control::Handbrake => s.handbrake = pressed,
            Control::FineLeft => s.fine_left = pressed,
            Control::FineRight => s.fine_right = pressed,
            Control::ShiftUp => s.shift_up = pressed,
            Control::ShiftDown => s.shift_down = pressed,
        }
    }
}

const STEP: f32 = DT as f32;

fn finite(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

// Quadratic load-weighted axle braking slip so an unloaded inside tire during
// trail-braking never collapses brake pressure while the heavily loaded outside
// tire still has threshold grip. Smoothly enforces peak slip when straight
// (balanced axle load). Falls back to peak slip when compression is absent.
fn compute_axle_lock(sr0: f32, sr1: f32, comp0: f32, comp1: f32) -> f32 {
    let l0 = (-finite(sr0)).max(0.0);
    let l1 = (-finite(sr1)).max(0.0);
    let peak_lock = l0.max(l1);
    let c0 = finite(comp0).max(0.0);
    let c1 = finite(comp1).max(0.0);
    if c0 + c1 <= 1e-4 {
        return peak_lock;
    }
    let max_c = c0.max(c1);
    let min_c = c0.min(c1);
    let balance = min_c / max_c;
    let (heavy_lock, light_lock) = if c0 >= c1 { (l0, l1) } else { (l1, l0) };
    let w_h = max_c * max_c;
    let w_l = min_c * min_c;
    let b_t = ((balance - 0.55) / 0.35).clamp(0.0, 1.0);
    let b_smooth = b_t * b_t * (3.0 - 2.0 * b_t);
    let light_eff = light_lock.min(heavy_lock + 0.015 + 0.38 * b_smooth);
    let weighted = (w_h * heavy_lock + w_l * light_eff) / (w_h + w_l);
    let s_t = ((balance - 0.86) / 0.10).clamp(0.0, 1.0);
    let straight = s_t * s_t * (3.0 - 2.0 * s_t);
    weighted + (peak_lock - weighted) * straight
}

fn approach(from: f32, target: f32, rate: f32) -> f32 {
    let step = rate * STEP;
    from + (target - from).clamp(-step, step)
}

// The tire can call for a negative step even with the key held. Integrate
// actual pedal travel so lifting a key never exposes a hidden full pedal.
fn pedal(current: f32, target: f32, step: f32, release: f32) -> f32 {
    let request = target.max(current - release * STEP);
    (current + step).clamp(0.0, request)
}

impl KbState {
    fn clear_drive_smoothers(&mut self) {
        self.steer = 0.0;
        self.throttle_v = 0.0;
        self.brake_v = 0.0;
        self.counter_steer = 0.0;
        self.front_trim = 0.0;
        self.yaw_trim = 0.0;
        self.previous_rear = 0.0;
        self.previous_front = 0.0;
    }

    fn steering(&mut self, state: &SimState, rear_slip: f32, fine: bool) -> f32 {
        let dir = (self.left as i32 - self.right as i32) as f32;
        self.steer = if dir * self.steer < 0.0 {
            // Never carry the fast reversal rate into the opposite turn.
            approach(self.steer, 0.0, 9.0)
        } else if dir == 0.0 {
            approach(self.steer, 0.0, 5.0)
        } else if fine {
            approach(self.steer, dir * 0.5, 2.9 * 0.55)
        } else {
            approach(self.steer, dir, 2.9)
        };

        // Match the browser's default response. At fixed lateral force,
        // wheelbase / turning radius scales as 1/v². Allow extra lock for
        // front-to-rear tire slip and keep short taps precise near center.
        let speed2 = state.speed * state.speed;
        let cap = (0.15 + 51.0 / (speed2 + 18.0)).min(1.0);
        let mut steer = cap * self.steer * (0.42 + 0.58 * self.steer.abs());
        let [fr, fl, ..] = &state.wheels;
        let front_slip = 0.5 * (fr.slip_angle + fl.slip_angle);
        let angle = 0.5 * (fr.steer_angle + fl.steer_angle);

        // In the bicycle model, steer − front slip + rear slip approximates
        // wheelbase / radius. Unwind toward center above roughly 1 g.
        let bend = angle - front_slip + rear_slip;
        if state.speed <= 5.0 || self.handbrake || !bend.is_finite() {
            self.counter_steer = 0.0;
            self.front_trim = 0.0;
            self.yaw_trim = 0.0;
            return steer;
        }
        let max_lat_a = 10.8 + 0.00165 * speed2;
        let yaw = bend.signum() * (bend.abs() - 2.6 * max_lat_a / speed2).max(0.0) * 5.0;
        let trim = (front_slip.abs() - 0.123).max(0.0) * 2.8;
        self.yaw_trim += (yaw - self.yaw_trim) * (55.0 * STEP);
        self.front_trim += (trim - self.front_trim) * (25.0 * STEP);
        if steer * front_slip > 0.0 {
            steer -= steer.signum() * (steer.abs() * 0.65).min(self.front_trim);
        }
        if steer * self.yaw_trim > 0.0 {
            steer -= self.yaw_trim.clamp(-steer.abs(), steer.abs());
        }

        // A positive rear slip angle means the tail is moving right.
        let counter = -rear_slip.signum() * ((rear_slip.abs() - 0.063) * 2.55).clamp(0.0, 0.65);
        self.counter_steer += (counter - self.counter_steer) * (38.0 * STEP);
        (steer + self.counter_steer).clamp(-1.0, 1.0)
    }

    fn pedals(&mut self, state: &SimState, rear_slip: f32, fine: bool) {
        let [fr, fl, rr, rl] = &state.wheels;
        let spin = finite(rr.slip_ratio).max(finite(rl.slip_ratio));
        let front_lock = compute_axle_lock(
            fr.slip_ratio,
            fl.slip_ratio,
            fr.susp_compression,
            fl.susp_compression,
        );
        let rear_lock = compute_axle_lock(
            rr.slip_ratio,
            rl.slip_ratio,
            rr.susp_compression,
            rl.susp_compression,
        );
        let front_slip = 0.5 * (finite(fr.slip_angle) + finite(fl.slip_angle));
        let lat_frac = (front_slip.abs() / 0.145).min(1.0);
        let target_lock = 0.113_f32 * (1.0 - 0.45 * lat_frac * lat_frac).max(0.32).sqrt();
        let eff_lock = if rear_lock > target_lock + 0.035 {
            front_lock.max(rear_lock - 0.025)
        } else {
            front_lock
        };
        // Above threshold slip, damp changes as well as responding to the
        // absolute slip. This avoids bang-bang cycles of lock and release.
        let rear = (spin - 0.04).max(0.0);
        let front = (eff_lock - 0.055).max(0.0);
        let d_front = (front - self.previous_front).clamp(-0.075, 0.075);
        let limit = if fine { 0.5 } else { 1.0 };
        let gas = self.throttle && !self.brake;
        let mut gas_step = 3.6 * STEP;
        if gas && !self.handbrake {
            gas_step = gas_step.min((0.115 - spin) * 45.0 * STEP - 2.0 * (rear - self.previous_rear));
            if state.speed > 5.0 {
                gas_step = gas_step.min((0.095 - rear_slip.abs()) * 75.0 * STEP);
            }
        }
        let brake_rise = 11.5_f32;
        let mut brake_step = brake_rise * STEP;
        let abs_active = self.brake && state.speed > 2.5;
        if abs_active {
            let err = target_lock - eff_lock;
            brake_step = if err >= 0.0 {
                (brake_rise * STEP).min((3.4 + err * 105.0) * STEP - 1.25 * d_front.max(0.0))
            } else {
                (-20.0 * STEP).max(err * 95.0 * STEP - 1.6 * d_front)
            };
        }
        self.previous_rear = rear;
        self.previous_front = front;
        let gas_target = if gas { limit } else { 0.0 };
        let brake_target = if self.brake { limit } else { 0.0 };
        self.throttle_v = pedal(self.throttle_v, gas_target, gas_step.max(-12.0 * STEP), 12.0);
        let next_brake_cap = approach(
            self.brake_v,
            brake_target,
            if self.brake_v < brake_target { brake_rise } else { 14.0 },
        );
        let mut next_brake = pedal(self.brake_v, brake_target, brake_step.max(-16.0 * STEP), 14.0);
        if abs_active && eff_lock < 0.26 {
            let floor = next_brake_cap
                .min(brake_target)
                .min(self.brake_v + brake_rise * STEP)
                .min(0.15);
            next_brake = next_brake.max(floor);
        }
        self.brake_v = next_brake;
    }
}

impl InputSource for KeyboardInput {
    fn sample(&self, state: &SimState) -> RawInput {
        let mut s = self.state.lock().unwrap();
        if !s.active {
            return RawInput::default(); // focus loss also disarms automatic corrections
        }
        let fine = s.fine_left || s.fine_right;
        let rear_slip = 0.5 * (state.wheels[2].slip_angle + state.wheels[3].slip_angle);
        s.pedals(state, rear_slip, fine);
        RawInput {
            steer: s.steering(state, rear_slip, fine),
            rim_travel: None,
            throttle: s.throttle_v,
            brake: s.brake_v,
            handbrake: s.handbrake,
            shift_up: s.shift_up,
            shift_down: s.shift_down,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game_loop::quantize;

    fn rim_sample(degrees: u16, axis: f32) -> RawInput {
        let config = WheelConfig { rim: Some(Rim { degrees, product: 0x1234_5678 }), ..WheelConfig::default() };
        config.read(|b| if b == config.steer { axis } else { 0.0 }, |_| false)
    }

    #[test]
    fn physical_range_keeps_local_travel_out_of_lap_records() {
        for side in [-1.0, 1.0] {
            for degrees in [180, 540, 684, 720, 900, 1080, 2520] {
                let end = 684.0_f32.min(degrees as f32) / degrees as f32;
                let lock = rim_sample(degrees, -side * end);
                assert!((lock.rim_travel.unwrap() - side).abs() < 1e-6);
                assert_eq!(quantize(&lock).steer, (side * 32767.0) as i16);
                let full = rim_sample(degrees, -side);
                assert_eq!(quantize(&full), quantize(&lock));
                assert_eq!(full.steer, side);
                assert_eq!(full.rim_travel.unwrap().abs() > 1.0, degrees > 684);
            }
            let half = rim_sample(900, -side * 0.5);
            assert!((half.steer * 342.0 - side * 225.0).abs() < 1e-4);
        }
        for axis in [f32::NAN, f32::INFINITY, -1.5, 1.5] {
            assert_eq!(rim_sample(900, axis), RawInput::default());
        }
        let pad = WheelConfig::default().read(|_| 0.5, |_| false);
        assert_eq!((pad.steer, pad.rim_travel), (-0.5, None));
    }

    #[test]
    fn rim_travel_clears_on_release_focus_loss_keyboard_and_unplug() {
        let state = SimState::default();
        let held = rim_sample(900, -1.0);
        let latest = Arc::new(Mutex::new(Some(held)));
        let input = SelectedInput::new(Some(WheelInput {
            latest: Arc::clone(&latest),
            product: Some(0x1234_5678),
            stop: Arc::new(AtomicBool::new(false)),
            paused: Arc::new(AtomicBool::new(false)),
            handle: None,
        }));
        assert!(input.sample(&state).rim_travel.unwrap() > 1.0);
        *latest.lock().unwrap() = Some(rim_sample(900, 0.0));
        assert_eq!(input.sample(&state).rim_travel, Some(0.0));
        input.keyboard.set_control(Control::SteerLeft, true);
        assert_eq!(input.sample(&state).rim_travel, None);
        *latest.lock().unwrap() = Some(held);
        assert_eq!(input.sample(&state), held);
        input.keyboard.clear();
        input.set_paused(true);
        input.set_paused(false);
        assert_eq!(input.sample(&state), RawInput::default());
        *latest.lock().unwrap() = Some(held);
        assert_eq!(input.sample(&state), held);
        *latest.lock().unwrap() = None;
        assert_eq!(input.sample(&state), RawInput::default());
    }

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
        let state = SimState::default();
        let config = WheelConfig::default();
        let held = config.read(|_| 1.0, |b| matches!(b, Button::East | Button::RightTrigger));
        let latest = Arc::new(Mutex::new(Some(held)));
        let paused = Arc::new(AtomicBool::new(false));
        let input = SelectedInput::new(Some(WheelInput {
            latest: Arc::clone(&latest),
            product: None,
            stop: Arc::new(AtomicBool::new(false)),
            paused: Arc::clone(&paused),
            handle: None,
        }));
        input.set_paused(true);
        assert!(paused.load(Ordering::Relaxed));
        input.set_paused(false);
        assert!(!paused.load(Ordering::Relaxed));
        assert_eq!(quantize(&input.sample(&state)).flags, 0b011);
        assert_eq!(input.sample(&state).throttle, 1.0);
        *latest.lock().unwrap() = None;
        assert_eq!(input.sample(&state), RawInput::default());

        // Reconnect, then use a keyboard downshift with wheel axes.
        *latest.lock().unwrap() = Some(config.read(|_| 0.5, |_| false));
        input.keyboard.set_control(Control::FineRight, true);
        input.keyboard.set_control(Control::SteerLeft, true);
        input.keyboard.set_control(Control::ShiftDown, true);
        assert_eq!(input.sample(&state).steer, -0.5);
        assert_eq!(quantize(&input.sample(&state)).flags, 0b100);
        assert_eq!(input.sample(&state).throttle, 0.5);
        input.keyboard.clear();
        assert_eq!(quantize(&input.sample(&state)).flags, 0);
    }

    #[test]
    fn shifters_and_keys_log_the_same_held_levels() {
        let state = SimState::default();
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
                assert_eq!(quantize(&input.sample(&state)).flags, flags);
            }
            input.keyboard.set_control(key, false);
            assert_eq!(quantize(&input.sample(&state)).flags, 0);
        }
    }

    fn hold(kb: &KeyboardInput, state: &SimState, ticks: u32) -> RawInput {
        assert!(ticks > 0);
        for _ in 1..ticks {
            kb.sample(state);
        }
        kb.sample(state)
    }

    #[test]
    fn keyboard_taps_hold_reverse_and_release() {
        let kb = KeyboardInput::new();
        kb.set_control(Control::SteerLeft, true);
        let fast = SimState { speed: 30.0, ..Default::default() };
        let tap = hold(&kb, &fast, 20).steer; // 50 ms at 108 km/h
        assert!((0.002..0.035).contains(&tap), "tap={tap}");
        let held = hold(&kb, &fast, 200).steer;
        assert!((0.13..0.35).contains(&held), "held={held}");
        kb.set_control(Control::SteerLeft, false);
        kb.set_control(Control::SteerRight, true);
        assert!(hold(&kb, &fast, 70).steer < 0.0);
        let slow = SimState { speed: 3.0, ..Default::default() };
        assert_eq!(hold(&kb, &slow, 240).steer, -1.0);
        kb.set_control(Control::SteerRight, false);
        assert_eq!(hold(&kb, &slow, 120).steer, 0.0);
    }

    #[test]
    fn keyboard_precision_keys_overlap_and_clear_with_focus() {
        let kb = KeyboardInput::new();
        let state = SimState::default();
        kb.set_control(Control::FineLeft, true);
        kb.set_control(Control::FineRight, true);
        kb.set_control(Control::FineLeft, false);
        kb.set_control(Control::SteerLeft, true);
        kb.set_control(Control::Throttle, true);
        let tap = hold(&kb, &state, 20);
        assert!(tap.throttle > 0.0 && tap.throttle < 0.5);
        let held = hold(&kb, &state, 200);
        assert!((0.2..0.61).contains(&held.steer));
        assert_eq!(held.throttle, 0.5);
        kb.set_control(Control::Brake, true);
        let braking = hold(&kb, &state, 120);
        assert_eq!(braking.throttle, 0.0);
        assert_eq!(braking.brake, 0.5);
        kb.clear();
        assert_eq!(kb.sample(&state), RawInput::default());
        kb.set_control(Control::Brake, true);
        assert_eq!(hold(&kb, &state, 160).brake, 1.0);
        kb.set_control(Control::Brake, false);
        assert_eq!(hold(&kb, &state, 48).brake, 0.0);
    }

    #[test]
    fn keyboard_responds_to_slip_and_recovers() {
        let kb = KeyboardInput::new();
        let mut state = SimState { speed: 20.0, ..Default::default() };
        kb.set_control(Control::Throttle, true);
        assert_eq!(hold(&kb, &state, 200).throttle, 1.0);
        state.wheels[2].slip_ratio = 0.9;
        assert!(hold(&kb, &state, 60).throttle < 0.75);
        state.wheels[2].slip_ratio = 0.01;
        assert_eq!(hold(&kb, &state, 300).throttle, 1.0);
        kb.set_control(Control::Brake, true);
        assert_eq!(hold(&kb, &state, 150).brake, 1.0);
        state.wheels[1].slip_ratio = -0.95;
        assert!(hold(&kb, &state, 40).brake < 0.7);
        state.wheels[1].slip_ratio = 0.0;
        assert_eq!(hold(&kb, &state, 300).brake, 1.0);
    }

    #[test]
    fn keyboard_catches_the_slide_until_handbrake_or_focus_loss() {
        let kb = KeyboardInput::new();
        let mut state = SimState { speed: 24.0, ..Default::default() };
        kb.set_control(Control::SteerLeft, true);
        let under_limit = hold(&kb, &state, 200).steer;
        for wheel in &mut state.wheels[..2] {
            wheel.slip_angle = 0.25;
        }
        let pushing = hold(&kb, &state, 80).steer;
        assert!(pushing > 0.0 && pushing < under_limit);
        kb.set_control(Control::SteerLeft, false);
        for wheel in &mut state.wheels[2..] {
            wheel.slip_angle = 0.21;
        }
        assert!(hold(&kb, &state, 120).steer < -0.1);
        kb.set_control(Control::Handbrake, true);
        assert_eq!(kb.sample(&state).steer, 0.0);
        kb.set_control(Control::Handbrake, false);
        assert!(kb.sample(&state).steer < 0.0);
        kb.clear();
        assert_eq!(kb.sample(&state), RawInput::default());
    }

    #[test]
    fn keyboard_handbrake_is_instant() {
        let kb = KeyboardInput::new();
        let state = SimState::default();
        kb.set_control(Control::Handbrake, true);
        assert!(kb.sample(&state).handbrake);
        kb.set_control(Control::Handbrake, false);
        assert!(!kb.sample(&state).handbrake);
    }

    #[test]
    fn keyboard_trail_braking_holds_pressure_with_unloaded_inside_front() {
        let kb = KeyboardInput::new();
        let mut state = SimState { speed: 35.0, ..Default::default() };
        // Left-turn trail-braking: heavily loaded outside front (FR, slot 0) is near
        // threshold while unloaded inside front (FL, slot 1) slips heavily.
        state.wheels[0].susp_compression = 0.088;
        state.wheels[0].slip_ratio = -0.075;
        state.wheels[0].slip_angle = 0.08;
        state.wheels[1].susp_compression = 0.028;
        state.wheels[1].slip_ratio = -0.45;
        state.wheels[1].slip_angle = 0.08;
        state.wheels[2].susp_compression = 0.062;
        state.wheels[2].slip_ratio = -0.035;
        state.wheels[3].susp_compression = 0.022;
        state.wheels[3].slip_ratio = -0.22;

        kb.set_control(Control::Brake, true);
        kb.set_control(Control::SteerLeft, true);
        let mut sum_brake = 0.0_f32;
        for _ in 0..200 {
            sum_brake += kb.sample(&state).brake;
        }
        let avg_brake = sum_brake / 200.0;
        let held = kb.sample(&state).brake;
        assert!(avg_brake > 0.55, "avg_brake={avg_brake}");
        assert!(held > 0.55, "held={held}");

        // Once the heavily loaded outside front tire also exceeds threshold, ABS modulates down.
        state.wheels[0].slip_ratio = -0.35;
        let modulated = hold(&kb, &state, 80).brake;
        assert!(modulated < held - 0.2, "modulated={modulated}, held={held}");
    }

    #[test]
    fn idle_wheel_yields_to_keyboard_driving_coasting_and_reclaims_immediately() {
        let mut state = SimState { speed: 25.0, ..Default::default() };
        let config = WheelConfig::default();
        let idle = config.read(|_| 0.0, |_| false);
        let latest = Arc::new(Mutex::new(Some(idle)));
        let input = SelectedInput::new(Some(WheelInput {
            latest: Arc::clone(&latest),
            product: None,
            stop: Arc::new(AtomicBool::new(false)),
            paused: Arc::new(AtomicBool::new(false)),
            handle: None,
        }));

        // Idle wheel with untouched keyboard stays centered at zero.
        assert_eq!(input.sample(&state), RawInput::default());

        // Keyboard driving & braking work smoothly despite connected idle wheel,
        // and wheel paddle shifts still OR cleanly into the keyboard sample.
        *latest.lock().unwrap() = Some(config.read(|_| 0.0, |b| b == Button::RightTrigger));
        input.keyboard.set_control(Control::Throttle, true);
        input.keyboard.set_control(Control::SteerLeft, true);
        let mut out = RawInput::default();
        for _ in 0..80 {
            out = input.sample(&state);
        }
        assert!(out.throttle > 0.5, "throttle={}", out.throttle);
        assert!(out.steer > 0.05, "steer={}", out.steer);
        assert!(out.shift_up);

        // Lifting off throttle to coast >120 ms keeps keyboard ownership (countersteer stays active).
        *latest.lock().unwrap() = Some(idle);
        input.keyboard.set_control(Control::Throttle, false);
        input.keyboard.set_control(Control::SteerLeft, false);
        state.wheels[2].slip_angle = 0.20;
        state.wheels[3].slip_angle = 0.20;
        for _ in 0..80 {
            out = input.sample(&state);
        }
        assert_eq!(out.throttle, 0.0);
        assert!(out.steer < -0.1, "expected keyboard countersteer while coasting, got {}", out.steer);

        // Braking on keyboard while idle wheel is connected.
        state.wheels[2].slip_angle = 0.0;
        state.wheels[3].slip_angle = 0.0;
        input.keyboard.set_control(Control::Brake, true);
        for _ in 0..60 {
            out = input.sample(&state);
        }
        assert!(out.brake > 0.8, "brake={}", out.brake);

        // Deflecting the wheel immediately reclaims control, clears keyboard smoothers,
        // and preserves keyboard shift bits.
        input.keyboard.set_control(Control::Brake, false);
        input.keyboard.set_control(Control::ShiftDown, true);
        *latest.lock().unwrap() = Some(config.read(
            |b| match b {
                Binding::Axis(Axis::LeftStickX) => -0.75,
                Binding::Button(Button::LeftTrigger2) => 0.6,
                _ => 0.0,
            },
            |_| false,
        ));
        let reclaimed = input.sample(&state);
        assert_eq!(reclaimed.steer, 0.75);
        assert_eq!(reclaimed.brake, 0.6);
        assert!(reclaimed.shift_down);
        assert_eq!(input.keyboard.state.lock().unwrap().brake_v, 0.0);
        assert!(!input.kb_owned.load(Ordering::Relaxed));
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

    #[test]
    fn handheld_drift_gate_south_handbrake_and_bipolar_trigger_axes() {
        let config = WheelConfig::default();
        // Tiny resting thumbstick/trigger drift is gated to zero.
        let drift = config.read(
            |b| match b {
                Binding::Axis(Axis::LeftStickX) => 0.018,
                Binding::Button(Button::RightTrigger2) => 0.006,
                Binding::Button(Button::LeftTrigger2) => 0.008,
                _ => 0.0,
            },
            |_| false,
        );
        assert_eq!(drift, RawInput::default());

        // South (A / Cross) triggers handbrake by default, unless rebound as a shift button.
        let south_hb = config.read(|_| 0.0, |b| b == Button::South);
        assert!(south_hb.handbrake);
        let rebound = WheelConfig { shift_up: Some(Button::South), ..config };
        let south_shift = rebound.read(|_| 0.0, |b| b == Button::South);
        assert!(!south_shift.handbrake);
        assert!(south_shift.shift_up);

        // Untouched 0.0 axis stays 0.0 (no phantom 50% throttle); -1..+1 DirectInput axis normalizes 0..1.
        let mut bipolar = false;
        assert_eq!(read_axis_trigger(0.0, &mut bipolar), 0.0);
        assert!(!bipolar);
        assert_eq!(read_axis_trigger(-1.0, &mut bipolar), 0.0);
        assert!(bipolar);
        assert!((read_axis_trigger(0.0, &mut bipolar) - 0.5).abs() < 1e-6);
        assert!((read_axis_trigger(1.0, &mut bipolar) - 1.0).abs() < 1e-6);
    }
}
