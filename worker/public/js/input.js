// Input: keyboard fallback, zero-config standard controllers, and multi-device
// wheel rigs via per-channel calibration. Sim rigs are several USB devices
// (wheel base, pedals, handbrake...) — each channel binds to ITS OWN device:
// detection scans the axes of EVERY connected gamepad and picks whichever
// (device, axis) moved the most. Bindings persist by device id string, so a
// steering wheel, Heusinkveld pedals, and a handbrake all coexist.
//
// Browser quirk: a device only appears in navigator.getGamepads() after you
// interact with it once (press/turn it) — the setup panel says so.

import { cancelButtonCapture, readReportBit, startButtonCapture } from "./hid-input.js";
import {
  createNormalizedPadState,
  findHandheldPad,
  padGlyphs,
  readNormalizedPad,
} from "./gamepad-profiles.js";

const CAL_KEY = "sttr-input-cal-v2"; // v1 was single-device; ignored on load
const STEER_KEY = "sttr-steer-settings";
// kTuning in vehicle.c: ±30° of front steer at a 13:1 steering ratio.
export const RIM_LOCK_DEG = 30 * 13;
const finiteRange = (value, min, max, fallback) =>
  Number.isFinite(value) && value >= min && value <= max ? value : fallback;

function storageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}
function storageRemove(key) {
  try { localStorage.removeItem(key); } catch {}
}

const DEFAULT_STEER_SETTINGS = Object.freeze({
  sign2: true,
  invert: false,
  sensitivity: 1,
  range: 0, // 0 preserves legacy sensitivity
  deadZone: 0,
  brakeStart: 0,
  brakeEnd: 1,
  brakeCurve: 1, // iRacing Force Factor: 1.0 = linear load-cell, 1.6..2.4 = progressive trail-braking
  throttleStart: 0,
  throttleEnd: 1,
  handbrakeStart: 0,
  handbrakeEnd: 1,
});

export function sanitizeSteerSettings(s, base = DEFAULT_STEER_SETTINGS) {
  const b = base ?? DEFAULT_STEER_SETTINGS;
  const deadZone = finiteRange(s?.deadZone, 0, 0.1, b.deadZone);
  const brakeStart = finiteRange(s?.brakeStart, 0, 0.2, b.brakeStart);
  let brakeEnd = finiteRange(s?.brakeEnd, 0.5, 1, b.brakeEnd);
  if (brakeEnd < brakeStart + 0.05) brakeEnd = Math.min(1, brakeStart + 0.05);
  const brakeCurve = finiteRange(s?.brakeCurve, 1, 2.4, b.brakeCurve ?? 1);
  const throttleStart = finiteRange(s?.throttleStart, 0, 0.2, b.throttleStart ?? 0);
  let throttleEnd = finiteRange(s?.throttleEnd, 0.5, 1, b.throttleEnd ?? 1);
  if (throttleEnd < throttleStart + 0.05) throttleEnd = Math.min(1, throttleStart + 0.05);
  const handbrakeStart = finiteRange(s?.handbrakeStart, 0, 0.2, b.handbrakeStart ?? 0);
  let handbrakeEnd = finiteRange(s?.handbrakeEnd, 0.5, 1, b.handbrakeEnd ?? 1);
  if (handbrakeEnd < handbrakeStart + 0.05) handbrakeEnd = Math.min(1, handbrakeStart + 0.05);
  return {
    sign2: true,
    invert: typeof s?.invert === "boolean" ? s.invert : b.invert,
    sensitivity: finiteRange(s?.sensitivity, 0.4, 2.6, b.sensitivity),
    range: s?.range === 0 ? 0 : finiteRange(s?.range, 180, 2520, b.range),
    deadZone,
    brakeStart,
    brakeEnd,
    brakeCurve,
    throttleStart,
    throttleEnd,
    handbrakeStart,
    handbrakeEnd,
  };
}

function steeringOptions() {
  let s;
  try { s = JSON.parse(storageGet(STEER_KEY)); } catch { /* reset malformed settings */ }
  if (!s || typeof s !== "object" || Array.isArray(s)) return sanitizeSteerSettings(null);
  return sanitizeSteerSettings({ ...s, invert: !!s.sign2 && !!s.invert });
}
const EMPTY_PADS = Object.freeze([]);
const KB_ASSIST_KEY = "sttr-kb-assist";
const PAD_ASSIST_KEY = "sttr-pad-assist";
export const LAUNCH_FINE_THROTTLE = 0.58; // lands cleanly inside the 4,200–5,600 RPM standing-start launch zone
const DRIVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "Space",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "ShiftLeft", "ShiftRight"]);
const GEARBOX_KEY = "sttr-shift-mode"; // "auto" | "manual" (absent = auto, the default; key shared with the HUD's fallback read)
const DEFAULT_KB_ASSIST = {
  enabled: true, speedSteer: true, stability: true, traction: true, abs: true, response: 1, keyboardOnly: false,
};
const DEFAULT_PAD_ASSIST = {
  enabled: true, traction: false, abs: false, stability: false,
};

function keyboardOptions(saved) {
  const options = { ...DEFAULT_KB_ASSIST };
  for (const key of ["enabled", "speedSteer", "stability", "traction", "abs", "keyboardOnly"]) {
    if (typeof saved?.[key] === "boolean") options[key] = saved[key];
  }
  options.response = finiteRange(saved?.response, 0.6, 1.5, 1);
  return options;
}

function padOptions(saved) {
  const options = { ...DEFAULT_PAD_ASSIST };
  for (const key of ["enabled", "traction", "abs", "stability"]) {
    if (typeof saved?.[key] === "boolean") options[key] = saved[key];
  }
  return options;
}

const moveToward = (current, target, delta) =>
  current + Math.max(-delta, Math.min(delta, target - current));
const bounded = (x, limit) => Math.max(-limit, Math.min(limit, x));
const finite = v => Number.isFinite(v) ? v : 0;
const shapeSteer = (v, scale, invert) => Math.max(-1, Math.min(1, v * scale * (invert ? -1 : 1)));
const pedalStep = (value, target, rise, release, dt) =>
  moveToward(value, target, (value < target ? rise : release) * dt);

// Integrate pressure up to the driver's request. The slip error determines
// the rate of application or release. Damping the rise in slip prevents
// repeated lock and spin while the simulated contact patch is catching up.
function limitPedal(value, demand, step, release, dt) {
  return Math.max(0, Math.min(demand, value + Math.max(-release * dt, step)));
}

// Quadratic load-weighted axle braking slip so an unloaded inside tire during
// trail-braking never collapses brake pressure while the heavily loaded outside
// tire still has threshold grip. Smoothly enforces peak slip when straight
// (balanced axle load) so straight-line dry/wet braking stays arrow-straight.
// Falls back to peak slip when suspension compression is unavailable (mocks).
function computeAxleLock(sr0, sr1, comp0, comp1) {
  const l0 = Math.max(0, -sr0);
  const l1 = Math.max(0, -sr1);
  const peakLock = Math.max(l0, l1);
  const c0 = Math.max(0, comp0);
  const c1 = Math.max(0, comp1);
  if (c0 + c1 <= 1e-4) return peakLock;
  const maxC = Math.max(c0, c1);
  const minC = Math.min(c0, c1);
  const balance = minC / maxC;
  const heavyLock = c0 >= c1 ? l0 : l1;
  const lightLock = c0 >= c1 ? l1 : l0;
  const wH = maxC * maxC;
  const wL = minC * minC;
  const bT = Math.max(0, Math.min(1, (balance - 0.55) / 0.35));
  const bSmooth = bT * bT * (3 - 2 * bT);
  const lightEff = Math.min(lightLock, heavyLock + 0.015 + 0.38 * bSmooth);
  const weighted = (wH * heavyLock + wL * lightEff) / (wH + wL);
  const sT = Math.max(0, Math.min(1, (balance - 0.86) / 0.10));
  const straight = sT * sT * (3 - 2 * sT);
  return weighted + (peakLock - weighted) * straight;
}

// Axis channels (per-device analog detect). Shifter buttons ("shiftUp" /
// "shiftDown") live in the same calibration blob but bind (reportId, byte,
// bit) via hid-input's capture flow, not an axis.
export const CHANNELS = ["steer", "throttle", "brake", "handbrake"];

// Input flags bitfield per CONTRACTS §2. The kernel EDGE-DETECTS bits 1/2
// (DRIVETRAIN.md §1) — the client reports held button state as-is; a rising
// edge in the log is one shift request.
const FLAG_HANDBRAKE = 1;
const FLAG_SHIFT_UP = 2;
const FLAG_SHIFT_DOWN = 4;

// Client auto-shifter (DRIVETRAIN.md §6): emits the same logged shift bits
// from sim_rpm()/sim_gear() thresholds — still just input, replay-honest.
// GEAR_RATIOS mirrors the kernel's table (DRIVETRAIN.md §6.5 item 2; index
// 1..6, [0] = |reverse|) so a doomed downshift (matched rpm past the kernel's
// 7800 refuse line) is skipped instead of spamming refused requests.
const GEAR_RATIOS = [9.8, 9.8, 7.9, 6.06, 4.77, 3.75, 2.95];
// iRacing-authentic auto-shifter calibration:
//   Peak wheel-torque crossover on the AR-01 7-point race engine curve is ~7300 RPM
//   (broad plateau from 6600 to 7350 RPM before soft-cut). Automatic shifts
//   conservatively at 6950 RPM with a 55 ms ECU confirmation window and safe
//   coast/brake downshift margins — smooth, fast, and forgiving, while skilled
//   Manual drivers earn a genuine edge from optimal 7300 RPM crossover upshifts,
//   stronger high-RPM engine braking, short-shifting in wet/exit traction, and
//   holding gears through chutes.
export const OPTIMAL_MANUAL_SHIFT_RPM = 7300;
const AUTO_UP_RPM = 6950;
const AUTO_UP_DELAY_S = 0.055; // realistic ECU shift-confirmation latency (~55 ms)
const AUTO_DOWN_RPM = 3650;
const AUTO_DOWN_BRAKE_RPM = 5100;
const AUTO_DOWN_BRAKE_DELAY_S = 0.022;
const AUTO_MATCH_LIMIT_RPM = 7350; // safely below the kernel's 7800 refuse line
const AUTO_PULSE_S = 0.02; // bit held ~8 ticks — one clean rising edge
const AUTO_COOLDOWN_S = 0.27; // > the 120 ms downshift engagement; hysteresis
const AUTO_DOWN_BRAKE_COOLDOWN_S = 0.172; // crisp sequential hairpin downshifts under heavy braking

export class Input {
  constructor() {
    this.keys = new Set();
    this.pendingKeys = [];
    this.kbOwned = false;
    this.resetSmoothing();
    this.cal = null; // { steer: {id, axis, rest, ext}, throttle: {...}, ... }
    try {
      const stored = JSON.parse(storageGet(CAL_KEY) ?? "null");
      if (stored && typeof stored === "object" && !Array.isArray(stored) &&
          Object.values(stored).every((c) => typeof c?.id === "string")) {
        this.cal = stored;
      }
    } catch {
      /* corrupted -> recalibrate */
    }
    this.calibrating = null;
    this.onCalDone = null;
    this.steerSettings = steeringOptions();
    // Preallocated hot-path buffers (zero GC at 400 Hz).
    this._pads = [];
    this._framePadsReady = false;
    this._sampleOut = {
      steer: 0, rawSteer: 0, throttle: 0, brake: 0, handbrake: false,
      shiftUp: false, shiftDown: false, source: "keyboard", padTs: 0, device: "keyboard",
    };
    this._normPad = createNormalizedPadState();
    this._uiPad = createNormalizedPadState();
    this._kbOut = { steer: 0, throttle: 0, brake: 0, handbrake: false };
    this._liveOut = {
      speed: 0, steerAngle: 0, frontSlip: 0, rearSlip: 0,
      rearLon: 0, rearMinLon: 0, rearLock: 0, frontMinLon: 0, frontLock: 0,
      frontGrip: 1, rearGrip: 1, yawRate: 0,
    };
    this._liveDv = null;
    this._boundIds = [];
    this._calSnap = [null, null, null, null];
    this._calSnapIds = [null, null, null, null];
    // Keyboard driving assist: speed-sensitive lock + slip stability + TC + ABS
    // (shaping runs purely before quantize(), keeping replays 100% honest).
    try {
      this.kbAssist = keyboardOptions(JSON.parse(storageGet(KB_ASSIST_KEY)));
    } catch {
      this.kbAssist = { ...DEFAULT_KB_ASSIST };
    }
    // Opt-in handheld controller assists (TC / ABS / Counter-Steer Catch — all off by default
    // so default gamepad behavior stays untouched until opted in; runs strictly pre-quantize()).
    try {
      this.padAssist = padOptions(JSON.parse(storageGet(PAD_ASSIST_KEY)));
    } catch {
      this.padAssist = { ...DEFAULT_PAD_ASSIST };
    }
    // Gearbox mode: AUTO by default; mapping a wheel shifter flips the
    // profile to MANUAL (DRIVETRAIN §6 — wheel users shift for themselves).
    this.gearAuto = (storageGet(GEARBOX_KEY) ?? "auto") !== "manual";
    if (typeof document !== "undefined") document.body?.classList?.toggle("gear-auto", this.gearAuto);
    this.simHandle = null; // attachSim(), or discovered via globalThis.__sttr.sim
    this.onGearMode = null; // optional hook(msg); default announce = #statusText
    this.onBehaviorKey = null; // optional passive behavioral hook(code, down, isTrusted, atMs)
    addEventListener("keydown", (e) => {
      if (e.target.closest?.("input,textarea,select,dialog") || e.altKey || e.ctrlKey || e.metaKey) return; // typing in a field, not driving
      if (e.repeat || globalThis.document?.body?.classList.contains("reviewing")) return;
      if (e.code === "KeyG") this.setGearMode(!this.gearAuto);
      this.queueKey(e, true);
    });
    addEventListener("keyup", (e) => this.queueKey(e, false));
    this.wireGearPanel();
  }

  // Use event time on the same performance clock as requestAnimationFrame.
  // A press AND release between two rendered frames should still reach the
  // physics ticks in between. Touch controls continue to update keys directly.
  queueKey(e, down) {
    const { code, timeStamp, isTrusted } = e;
    if (!DRIVE_KEYS.has(code)) return;
    const now = performance.now();
    const at = Number.isFinite(timeStamp) && timeStamp >= 0 && timeStamp <= now + 1000
      ? timeStamp : now;
    this.pendingKeys.push({ code, down, at });
    this.onBehaviorKey?.(code, down, isTrusted !== false, at);
  }

  resetSmoothing() {
    this.kFine = false;
    this.kSteer = this.kThrottle = this.kBrake = this.kCounterEnv = 0;
    this.kTcEnv = this.kAbsEnv = 1;
    this.kFrontTrim = this.kYawTrim = 0;
    this.kPrevYawRate = this.kYawAccFilt = 0;
    this.kPriorRear = this.kPriorFront = 0;
    this.kThrottleDemand = this.kBrakeDemand = 0;
    this.padSteer = 0;
    this.padSteerActive = false;
    this.padThrottle = 0;
    this.padBrake = 0;
    this.padTcEnv = 1;
    this.padAbsEnv = 1;
    this.padCounterEnv = 0;
    this.autoPulseBits = this.autoPulseT = this.autoCooldown = 0;
    this.autoUpHoldT = 0;
    this.autoDownHoldT = 0;
  }

  /** True when either keyboard or controller TC is actively reducing throttle (< 0.94). */
  get tcIntervening() {
    return (this.kTcEnv < 0.94) || (this.padTcEnv < 0.94);
  }

  /** True when either keyboard or controller ABS is actively modulating brake (< 0.94). */
  get absIntervening() {
    return (this.kAbsEnv < 0.94) || (this.padAbsEnv < 0.94);
  }

  /** Fine-control throttle target for Shift+W: holds LAUNCH_FINE_THROTTLE (0.58)
   *  on the standing-start grid so keyboard drivers hit the optimal 4,200–5,600 RPM
   *  launch window, then blends smoothly to exact 0.50 once rolling (>= 3.5 m/s). */
  getLaunchThrottleTarget(speedMps) {
    const v = Math.max(0, finite(speedMps));
    if (v <= 1.0) return LAUNCH_FINE_THROTTLE;
    if (v >= 3.5) return 0.5;
    const t = (v - 1.0) / 2.5;
    return LAUNCH_FINE_THROTTLE + (0.5 - LAUNCH_FINE_THROTTLE) * (t * t * (3 - 2 * t));
  }

  releaseControls() {
    this.keys.clear();
    if (this.pendingKeys) this.pendingKeys.length = 0;
    this.kbOwned = false;
    this.resetSmoothing();
  }

  /** Gearbox mode as the HUD consumes it (app.js shiftModeLabel). */
  get shiftMode() {
    return this.gearAuto ? "auto" : "manual";
  }

  /** Give the auto-shifter its rpm/gear source (the live player sim). Falls
   *  back to the window.__sttr debug handle when never called. */
  attachSim(sim) {
    this.simHandle = sim;
  }

  sim() {
    return this.simHandle ?? globalThis.__sttr?.sim ?? null;
  }

  /** Engine rpm — null when unattached or on a pre-1.4 wasm (auto-shifter
   *  then stays silent; the 1st-gear fallback still drives). */
  simRpm() {
    const s = this.sim();
    if (!s) return null;
    if (typeof s.rpm === "function") return s.rpm();
    return s.e?.sim_rpm ? s.e.sim_rpm() : null;
  }

  /** Current gear (0 = R, 1..6) — null when unavailable. */
  simGear() {
    const s = this.sim();
    if (!s) return null;
    if (typeof s.gear === "function") return s.gear();
    return s.e?.sim_gear ? s.e.sim_gear() : null;
  }

  setGearMode(auto, note) {
    this.gearAuto = !!auto;
    storageSet(GEARBOX_KEY, this.gearAuto ? "auto" : "manual");
    if (typeof document !== "undefined") {
      document.body?.classList?.toggle("gear-auto", this.gearAuto);
      const box = document.getElementById("autoGear");
      if (box) box.checked = this.gearAuto;
    }
    const msg = note ?? (this.gearAuto ? "gearbox: AUTO — G for manual" : "gearbox: MANUAL — Q down / E up, G for auto");
    if (this.onGearMode) this.onGearMode(msg);
    else {
      const st = typeof document !== "undefined" ? document.getElementById("statusText") : null;
      if (st) {
        st.textContent = msg;
        st.className = "info";
      }
    }
  }

  _findStandardPad(pads) {
    return findHandheldPad(pads);
  }

  /** Active handheld gamepad (W3C standard or auto-normalized DirectInput/evdev). */
  activeHandheldPad(pads = this.gamepads()) {
    return this.kbAssist?.keyboardOnly ? null : findHandheldPad(pads);
  }

  /** Normalized UI/button snapshot for the active handheld gamepad (or null). */
  readHandheldUI(pads = this.gamepads()) {
    const pad = this.activeHandheldPad(pads);
    if (!pad) return null;
    return readNormalizedPad(pad, this._uiPad);
  }

  /** Held shift-button state across all sources: keyboard Q/E, handheld-pad
   *  LB/RB (L1/R1), and mapped wheel-shifter HID bits. Momentary state only —
   *  edge detection is the kernel's job (DRIVETRAIN §1). */
  readShiftBits(pads) {
    let up = this.keys.has("KeyE");
    let down = this.keys.has("KeyQ");
    if (this.kbAssist?.keyboardOnly) return (up ? FLAG_SHIFT_UP : 0) | (down ? FLAG_SHIFT_DOWN : 0);
    const std = this._findStandardPad(pads);
    if (std) {
      const np = readNormalizedPad(std, this._normPad);
      down ||= np.lb;
      up ||= np.rb;
    }
    if (!up && this.cal?.shiftUp) up = readReportBit(this.cal.shiftUp);
    if (!down && this.cal?.shiftDown) down = readReportBit(this.cal.shiftDown);
    return (up ? FLAG_SHIFT_UP : 0) | (down ? FLAG_SHIFT_DOWN : 0);
  }

  /** Auto-gearbox: pulse a shift bit when sim_rpm crosses the thresholds.
   *  Pure input-side sugar — the pulses land in the same quantized log as a
   *  human press, so replays are identical by construction. Hysteresis =
   *  wide up/down gap + a cooldown longer than any shift in progress. */
  autoShiftBits(dtSec, brake = this.kBrake, rearLon = 0, speed = 0) {
    this.autoCooldown = Math.max(0, this.autoCooldown - dtSec);
    if (this.autoPulseT > 0) {
      this.autoPulseT -= dtSec;
      return this.autoPulseBits;
    }
    if (!this.gearAuto || this.autoCooldown > 0) return 0;
    const rpm = this.simRpm();
    const gear = this.simGear();
    if (rpm === null || gear === null || gear < 1) return 0; // no sim / old wasm / reverse is the driver's call
    let bits = 0;
    const brk = Number.isFinite(brake) ? Math.max(0, Math.min(1, brake)) : 0;
    const braking = brk > 0.35;
    // Smoothly blend downshift RPM threshold across light trail-braking [0.05, 0.35]
    // so the gearbox drops cleanly into the right corner-entry gear before the apex.
    const trailT = brk <= 0.05 ? 0 : Math.min(1, (brk - 0.05) / 0.30);
    const downRpm = AUTO_DOWN_RPM + (AUTO_DOWN_BRAKE_RPM - AUTO_DOWN_RPM) * trailT;
    // Inhibit premature upshift while rear wheels are actively spinning (> 16% slip)
    const rearSpinning = Number.isFinite(rearLon) && rearLon > 0.16;
    const wantUp = gear < 6 && rpm >= AUTO_UP_RPM && !rearSpinning;
    // Guard against trail-braking wheel-slip fooling the downshift matcher into a
    // mechanical over-rev: floor the matched RPM check with vehicle ground speed.
    const groundRpm = Number.isFinite(speed) && speed > 1.0
      ? (speed / 0.34) * GEAR_RATIOS[gear] * 9.5492966
      : 0;
    const downCheckRpm = Math.max(rpm, groundRpm);
    const wantDown =
      !wantUp &&
      gear > 1 &&
      downCheckRpm <= downRpm &&
      (downCheckRpm * GEAR_RATIOS[gear - 1]) / GEAR_RATIOS[gear] <= AUTO_MATCH_LIMIT_RPM;

    if (wantUp) {
      this.autoUpHoldT = (this.autoUpHoldT || 0) + dtSec;
      this.autoDownHoldT = 0;
      if (this.autoUpHoldT >= AUTO_UP_DELAY_S) {
        bits = FLAG_SHIFT_UP;
        this.autoUpHoldT = 0;
      }
    } else if (wantDown) {
      this.autoDownHoldT = (this.autoDownHoldT || 0) + dtSec;
      this.autoUpHoldT = 0;
      const reqDelay = 0.04 + (AUTO_DOWN_BRAKE_DELAY_S - 0.04) * trailT;
      if (this.autoDownHoldT >= reqDelay) {
        bits = FLAG_SHIFT_DOWN;
        this.autoDownHoldT = 0;
      }
    } else {
      this.autoUpHoldT = 0;
      this.autoDownHoldT = 0;
    }

    if (bits) {
      this.autoPulseBits = bits;
      this.autoPulseT = AUTO_PULSE_S;
      this.autoCooldown = bits === FLAG_SHIFT_DOWN && braking ? AUTO_DOWN_BRAKE_COOLDOWN_S : AUTO_COOLDOWN_S;
    }
    return bits;
  }

  /** Wire the config-panel gearbox controls this module owns (checkbox +
   *  shifter capture-to-map buttons). No-ops when the panel isn't in the DOM
   *  (tests, tools). */
  wireGearPanel() {
    if (typeof document === "undefined") return;
    const $ = (id) => document.getElementById(id);
    const msg = (t) => {
      const el = $("calMsg");
      if (el) el.textContent = t;
    };
    const box = $("autoGear");
    if (box) {
      box.checked = this.gearAuto;
      box.addEventListener("change", () => this.setGearMode(box.checked));
    }
    const refresh = () => {
      for (const ch of ["shiftUp", "shiftDown"]) {
        const label = $(ch === "shiftUp" ? "bindShiftUp" : "bindShiftDown");
        const btn = $(ch === "shiftUp" ? "mapShiftUp" : "mapShiftDown");
        const c = this.cal?.[ch];
        if (label) {
          label.textContent = c
            ? `${c.id.replace("WebHID ", "").slice(0, 22)} · r${c.reportId} b${c.byte}.${c.bit}`
            : "Unbound";
        }
        if (btn) btn.textContent = c ? "Remap" : "Map";
      }
    };
    this.refreshShiftUI = refresh; // clearCalibration() re-renders through this
    refresh();
    const wire = (btnId, ch, name) => {
      $(btnId)?.addEventListener("click", () => {
        cancelButtonCapture();
        clearTimeout(this.mapPromptTimer);
        clearTimeout(this.mapTimeoutTimer);
        const ok = startButtonCapture((binding) => {
          clearTimeout(this.mapPromptTimer);
          clearTimeout(this.mapTimeoutTimer);
          this.cal ??= {};
          this.cal[ch] = binding;
          storageSet(CAL_KEY, JSON.stringify(this.cal));
          refresh();
          msg(`${name} → "${binding.id.replace("WebHID ", "").slice(0, 22)}" report ${binding.reportId}, byte ${binding.byte}, bit ${binding.bit}`);
          // A mapped wheel shifter defaults the profile to MANUAL (§6).
          if (this.gearAuto) this.setGearMode(false, `${name.toLowerCase()} mapped — gearbox now MANUAL (G toggles auto)`);
        });
        if (!ok) {
          msg("no raw-HID devices — click 'Add HID device' first, then map");
          return;
        }
        msg("HOLD EVERYTHING STILL…");
        this.mapPromptTimer = setTimeout(() => msg(`${name}: press it now!`), 750);
        this.mapTimeoutTimer = setTimeout(() => {
          if (cancelButtonCapture()) {
            msg(`${name}: no button press seen — check the device's report count climbs in the line above, then retry`);
          }
        }, 6000);
      });
    };
    wire("mapShiftUp", "shiftUp", "MAP UPSHIFT");
    wire("mapShiftDown", "shiftDown", "MAP DOWNSHIFT");
  }

  /** Register a function returning gamepad-shaped objects — WebHID-backed
   *  devices that Chrome's Gamepad API hides (once WebHID-opened) or simply
   *  never delivers data for (known with some Fanatec bases/pedals). */
  setVirtualPads(fn) {
    this.virtualPadsFn = fn;
  }

  _refreshPads() {
    const out = this._pads;
    out.length = 0;
    const native = navigator.getGamepads?.();
    if (native) {
      for (let i = 0; i < native.length; i++) {
        const g = native[i];
        if (g && g.connected) out.push(g);
      }
    }
    const virt = this.virtualPadsFn?.();
    if (virt) {
      for (let i = 0; i < virt.length; i++) {
        const v = virt[i];
        if (v && v.connected) out.push(v);
      }
    }
    return out;
  }

  /** Snapshot native + WebHID gamepads once per render frame so 400 Hz sub-ticks
   *  never re-poll navigator.getGamepads() or allocate arrays. */
  beginFrame() {
    this._framePadsReady = true;
    return this._refreshPads();
  }

  /** End the per-frame snapshot window so out-of-frame callers read live pads. */
  endFrame() {
    this._framePadsReady = false;
  }

  /** All connected input devices: native gamepads + WebHID virtual pads. */
  gamepads() {
    if (this._framePadsReady) return this._pads;
    return this._refreshPads();
  }

  padById(id, pads = this.gamepads()) {
    for (let i = 0; i < pads.length; i++) {
      if (pads[i].id === id) return pads[i];
    }
    return null;
  }

  _getBoundIds() {
    const cal = this.cal;
    const bound = this._boundIds;
    if (!cal) {
      if (bound.length) {
        bound.length = 0;
        for (let i = 0; i < 4; i++) { this._calSnap[i] = null; this._calSnapIds[i] = null; }
      }
      return bound;
    }
    let dirty = false;
    for (let i = 0; i < 4; i++) {
      const entry = cal[CHANNELS[i]] ?? null;
      const id = entry?.id ?? null;
      if (entry !== this._calSnap[i] || id !== this._calSnapIds[i]) {
        dirty = true;
        break;
      }
    }
    if (dirty) {
      bound.length = 0;
      for (let i = 0; i < 4; i++) {
        const entry = cal[CHANNELS[i]] ?? null;
        const id = entry?.id ?? null;
        this._calSnap[i] = entry;
        this._calSnapIds[i] = id;
        if (id && !bound.includes(id)) bound.push(id);
      }
    }
    return bound;
  }

  /** Lazy human-readable active device description (called only when setup UI is open). */
  describeDevice(pads = this.gamepads()) {
    const keyboardOnly = this.kbAssist?.keyboardOnly;
    if (!keyboardOnly) {
      const boundIds = this._getBoundIds();
      if (boundIds.length) {
        let present = 0;
        for (let i = 0; i < boundIds.length; i++) {
          if (this.padById(boundIds[i], pads)) present++;
        }
        if (present > 0) {
          return `rig: ${present}/${boundIds.length} bound device(s) present`;
        }
      }
      const std = this._findStandardPad(pads);
      if (std) {
        const g = padGlyphs(std);
        const mode = std.mapping === "standard" ? g.label : `${g.label} · auto-mapped`;
        return `${std.id.slice(0, 38)} (${mode}) — ${g.gas}/${g.brake} Gas/Brake, ${g.handbrake} Handbrake, ${g.shiftDown}/${g.shiftUp} Shift`;
      }
      if (boundIds.length) {
        return `rig: 0/${boundIds.length} bound device(s) present`;
      }
    }
    return !keyboardOnly && pads.length
      ? `keyboard (${pads.length} device(s) seen — press I to bind)`
      : "keyboard";
  }

  /** Begin per-channel detection across ALL devices. Two phases:
   *  0-700 ms  "hold still" — axes that move on their own get blacklisted
   *            (some devices report rolling counters/noise as axes, which
   *            would otherwise win every detection race);
   *  Pedals detect maximum travel automatically. The driver confirms
   *  each steering stop separately so neither sweep has a time limit. */
  startCalibration(channel, onDone) {
    const pads = this.gamepads();
    if (!pads.length) return false;
    this.calibrating = {
      channel,
      phase: channel === "steer" ? "left" : "pedal",
      baselines: new Map(pads.map((g) => [g.index, [...g.axes]])),
      noisy: new Set(),
      best: null,
      bestDev: 0,
      ticks: 0,
      padsAtStart: pads.map((g) => `${g.id.slice(0, 30)}(${g.axes.length}ax)`),
      t0: performance.now(),
    };
    this.onCalDone = onDone;
    return true;
  }

  /** Call every frame while a wizard is active. */
  tickCalibration() {
    const c = this.calibrating;
    if (!c) return;
    c.ticks++;
    const elapsed = performance.now() - c.t0;
    if (c.phase === "right") {
      const { id, axis, rest, ext } = c.best;
      const v = this.padById(id)?.axes[axis];
      // Only the same device and axis on the OTHER side can complete this.
      if (Number.isFinite(v) && (v - rest) * (ext - rest) < 0 &&
          Math.abs(v - rest) > Math.abs((c.best.right ?? rest) - rest)) c.best.right = v;
      return;
    }
    for (const gp of this.gamepads()) {
      let base = c.baselines.get(gp.index);
      if (!base) {
        c.baselines.set(gp.index, [...gp.axes]); // hot-plugged mid-calibration
        continue;
      }
      gp.axes.forEach((v, i) => {
        if (!Number.isFinite(v) || !Number.isFinite(base[i])) return;
        const dev = Math.abs(v - base[i]);
        const key = `${gp.index}:${i}`;
        if (elapsed < 700) {
          if (dev > 0.15) c.noisy.add(key); // self-moving axis: counter/noise
          return;
        }
        if (c.noisy.has(key)) return;
        if (dev > c.bestDev) {
          c.bestDev = dev;
          c.best = { id: gp.id, axis: i, rest: base[i], ext: v };
        }
      });
    }
    if (c.phase === "pedal" && elapsed > 3200) {
      // Snapshot for remote diagnostics (sent via the panel's diag button).
      this.lastCalDebug = {
        channel: c.channel,
        ticks: c.ticks,
        elapsedMs: Math.round(elapsed),
        bestDev: +c.bestDev.toFixed(3),
        best: c.best ? { id: c.best.id, axis: c.best.axis } : null,
        noisy: [...c.noisy],
        padsAtStart: c.padsAtStart,
      };
      if (c.best && c.bestDev > 0.15) {
        this.cal ??= {};
        this.cal[c.channel] = c.best;
        storageSet(CAL_KEY, JSON.stringify(this.cal));
        const short = c.best.id.split("(")[0].trim().slice(0, 28);
        this.onCalDone?.(
          `${c.channel} → "${short}" axis ${c.best.axis}` +
            (c.noisy.size ? ` (ignored ${c.noisy.size} self-moving axes)` : ""),
        );
      } else {
        // Name the best candidate even when it missed the bar — this makes
        // "nothing happened" failures diagnosable at a glance.
        const seen = c.best
          ? `largest movement: "${c.best.id.replace("WebHID ", "").split("(")[0].trim().slice(0, 22)}" axis ${c.best.axis} moved ${c.bestDev.toFixed(2)} (needs > 0.15)`
          : "zero movement on every axis of every device";
        this.onCalDone?.(`${c.channel}: not bound — ${seen}; ${c.noisy.size} noisy axes ignored`);
      }
      this.calibrating = null;
    }
  }

  confirmSteeringStop() {
    const c = this.calibrating;
    if (c?.channel !== "steer") return;
    this.tickCalibration();
    const b = c.best;
    if (!b || c.bestDev <= 0.15) return "Turn fully left before saving the left stop.";
    if (!Number.isFinite(this.padById(b.id)?.axes[b.axis])) return "Wheel disconnected. Reconnect it and retry.";
    if (c.phase === "left") {
      c.phase = "right";
      return "Turn fully right, then save the right stop.";
    }
    if (!(Math.abs(b.right - b.rest) > 0.15)) return "Turn fully right before saving the right stop.";
    this.cal ??= {};
    this.cal.steer = b;
    storageSet(CAL_KEY, JSON.stringify(this.cal));
    this.calibrating = null;
    this.onCalDone?.("Both stops saved. Center the wheel and check the steering meter.");
  }

  /** Human-readable current bindings for the setup panel. */
  bindingSummary() {
    if (!this.cal) return "no bindings yet";
    return Object.entries(this.cal)
      .map(([ch, c]) => {
        const dev = c.id.replace("WebHID ", "").split("(")[0].trim().slice(0, 18);
        // Axis channel vs shifter-button binding (reportId/byte/bit).
        return `${ch}: ${dev} ${c.axis !== undefined ? `ax${c.axis}` : `r${c.reportId} b${c.byte}.${c.bit}`}`;
      })
      .join(" · ");
  }

  /** Read one calibrated channel from its own device. null = unbound/missing. */
  readChannel(ch, signed, pads) {
    const c = this.cal?.[ch];
    if (!c) return null;
    const gp = this.padById(c.id, pads);
    if (!gp) return null;
    const v = gp.axes[c.axis];
    if (!Number.isFinite(v) || !Number.isFinite(c.rest) || !Number.isFinite(c.ext)) return null;
    const delta = v - c.rest;
    let span = c.ext - c.rest;
    // +1 is left, regardless of the hardware's polarity. A legacy one-stop
    // calibration retains its original mirrored range until detected again.
    if (signed && delta * span < 0 && Number.isFinite(c.right)) {
      const right = c.right - c.rest;
      if (right * span >= 0) return null;
      span = -right;
    }
    if (Math.abs(span) < 1e-3) return null;
    const n = delta / span;
    const s = this.steerSettings;
    if (signed) {
      const magnitude = (Math.abs(n) - s.deadZone) / (1 - s.deadZone);
      return magnitude > 0 ? Math.sign(n) * Math.min(1, magnitude) : 0;
    }
    // Per-channel min/max trim for brake, throttle, and handbrake (with optional
    // per-binding c.min / c.max overrides). Linear load-cell response by default
    // (brakeCurve = 1.0); values > 1.0 apply progressive trail-braking shaping.
    let lo = 0;
    let hi = 1;
    if (ch === "brake") {
      lo = s.brakeStart;
      hi = s.brakeEnd;
    } else if (ch === "throttle") {
      lo = s.throttleStart ?? 0;
      hi = s.throttleEnd ?? 1;
    } else if (ch === "handbrake") {
      lo = s.handbrakeStart ?? 0;
      hi = s.handbrakeEnd ?? 1;
    }
    if (Number.isFinite(c.min) && c.min >= 0 && c.min <= 0.25) lo = c.min;
    if (Number.isFinite(c.max) && c.max >= 0.5 && c.max <= 1 && c.max >= lo + 0.05) hi = c.max;
    const raw = (lo > 0 || hi < 1) ? (n - lo) / (hi - lo) : n;
    const clamped = Math.max(0, Math.min(1, raw));
    return ch === "brake" && s.brakeCurve > 1 ? Math.pow(clamped, s.brakeCurve) : clamped;
  }

  /** A 1 g turn requires about wheelbase * g / speed² radians of steering,
   *  plus the difference between front and rear tire slip. Normalize by 30°
   *  lock. The denominator softens the transition to full lock at low speed. */
  speedSteerCap(speedMps) {
    if (!this.kbAssist.enabled || !this.kbAssist.speedSteer) return 1;
    return Math.min(1, 0.15 + 51 / (speedMps * speedMps + 18));
  }

  /** Speed-sensitive steering authority for standard analog thumbsticks:
   *  preserves 100% full lock through hairpins and medium corners (<= 108 km/h)
   *  while smoothly narrowing high-speed authority (C1 continuous) for surgical
   *  precision at 250 km/h. */
  padSpeedSteerScale(speedMps) {
    const v = Math.max(0, finite(speedMps));
    if (v <= 30) return 1;
    const dv = v - 30;
    return 0.38 + 0.62 / (1 + 0.0022 * dv * dv);
  }

  /** Read-only snapshot of live vehicle speed, wheel slip, load weighting, and
   *  thermal tire grip directly from either the caller's SimStateV1 or wasm linear
   *  memory (never flips Sim._stateBufs). */
  readLiveTelemetry(simState = null, out = this._liveOut) {
    const sim = this.sim();
    const e = sim?.e;
    // Resolve optional exact tire loads (N) and thermal grip multipliers [0.88..1.00]
    // identically whether simState is supplied or read directly from wasm memory.
    const extLoads = simState?.tireLoads;
    const hasExtLoads = extLoads && extLoads.length >= 4;
    let l0 = NaN, l1 = NaN, l2 = NaN, l3 = NaN;
    if (hasExtLoads) {
      l0 = extLoads[0]; l1 = extLoads[1]; l2 = extLoads[2]; l3 = extLoads[3];
    } else if (typeof sim?.tireLoad === "function") {
      l0 = sim.tireLoad(0); l1 = sim.tireLoad(1); l2 = sim.tireLoad(2); l3 = sim.tireLoad(3);
    } else if (typeof e?.sim_tire_load === "function") {
      l0 = e.sim_tire_load(0); l1 = e.sim_tire_load(1); l2 = e.sim_tire_load(2); l3 = e.sim_tire_load(3);
    }
    const useFrontLoad = Number.isFinite(l0) && Number.isFinite(l1) && (l0 + l1) > 10;
    const useRearLoad = Number.isFinite(l2) && Number.isFinite(l3) && (l2 + l3) > 10;

    let frontGrip = 1;
    let rearGrip = 1;
    const extGrip = simState?.tireGrip;
    if (typeof extGrip === "number" && Number.isFinite(extGrip) && extGrip > 0) {
      frontGrip = rearGrip = Math.max(0.5, Math.min(1.2, extGrip));
    } else if (extGrip && extGrip.length >= 4) {
      const g0 = extGrip[0], g1 = extGrip[1], g2 = extGrip[2], g3 = extGrip[3];
      if (Number.isFinite(g0) && Number.isFinite(g1) && g0 > 0 && g1 > 0) {
        frontGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g0 + g1)));
      }
      if (Number.isFinite(g2) && Number.isFinite(g3) && g2 > 0 && g3 > 0) {
        rearGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g2 + g3)));
      }
    } else if (typeof sim?.tireGrip === "function") {
      const g0 = sim.tireGrip(0), g1 = sim.tireGrip(1), g2 = sim.tireGrip(2), g3 = sim.tireGrip(3);
      if (Number.isFinite(g0) && Number.isFinite(g1) && g0 > 0 && g1 > 0) {
        frontGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g0 + g1)));
      }
      if (Number.isFinite(g2) && Number.isFinite(g3) && g2 > 0 && g3 > 0) {
        rearGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g2 + g3)));
      }
    } else if (typeof e?.sim_tire_grip === "function") {
      const g0 = e.sim_tire_grip(0), g1 = e.sim_tire_grip(1), g2 = e.sim_tire_grip(2), g3 = e.sim_tire_grip(3);
      if (Number.isFinite(g0) && Number.isFinite(g1) && g0 > 0 && g1 > 0) {
        frontGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g0 + g1)));
      }
      if (Number.isFinite(g2) && Number.isFinite(g3) && g2 > 0 && g3 > 0) {
        rearGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g2 + g3)));
      }
    }
    out.frontGrip = frontGrip;
    out.rearGrip = rearGrip;

    if (simState?.wheels?.length === 4) {
      const w = simState.wheels;
      const a = w[0], b = w[1], c = w[2], d = w[3];
      const sr0 = finite(a.slipRatio), sr1 = finite(b.slipRatio);
      const sr2 = finite(c.slipRatio), sr3 = finite(d.slipRatio);
      out.speed = finite(simState.speed);
      out.steerAngle = 0.5 * (finite(a.steer) + finite(b.steer));
      out.frontSlip = 0.5 * (finite(a.slipAngle) + finite(b.slipAngle));
      out.rearSlip = 0.5 * (finite(c.slipAngle) + finite(d.slipAngle));
      out.rearLon = Math.max(sr2, sr3);
      out.rearMinLon = Math.min(sr2, sr3);
      out.rearLock = computeAxleLock(sr2, sr3, useRearLoad ? l2 : finite(c.compression), useRearLoad ? l3 : finite(d.compression));
      out.frontMinLon = Math.min(sr0, sr1);
      out.frontLock = computeAxleLock(sr0, sr1, useFrontLoad ? l0 : finite(a.compression), useFrontLoad ? l1 : finite(b.compression));
      out.yawRate = finite(simState.angVel?.[1]);
      return out;
    }
    if (!e?.memory || !e?.sim_state_ptr) {
      out.speed = finite(simState?.speed);
      out.steerAngle = 0;
      out.frontSlip = 0;
      out.rearSlip = 0;
      out.rearLon = 0;
      out.rearMinLon = 0;
      out.rearLock = 0;
      out.frontMinLon = 0;
      out.frontLock = 0;
      out.yawRate = finite(simState?.angVel?.[1]);
      return out;
    }
    const ptr = e.sim_state_ptr();
    if (this._liveDv?.buffer !== e.memory.buffer || this._liveDv.byteOffset !== ptr) {
      this._liveDv = new DataView(e.memory.buffer, ptr, 200);
    }
    const dv = this._liveDv;
    const read = offset => finite(dv.getFloat32(offset, true));
    const wheel = (i, offset) => read(56 + i * 32 + offset);
    const sr0 = wheel(0, 24), sr1 = wheel(1, 24);
    const sr2 = wheel(2, 24), sr3 = wheel(3, 24);
    out.speed = read(184);
    out.steerAngle = 0.5 * (wheel(0, 16) + wheel(1, 16));
    out.frontSlip = 0.5 * (wheel(0, 28) + wheel(1, 28));
    out.rearSlip = 0.5 * (wheel(2, 28) + wheel(3, 28));
    out.rearLon = Math.max(sr2, sr3);
    out.rearMinLon = Math.min(sr2, sr3);
    out.rearLock = computeAxleLock(sr2, sr3, useRearLoad ? l2 : wheel(2, 20), useRearLoad ? l3 : wheel(3, 20));
    out.frontMinLon = Math.min(sr0, sr1);
    out.frontLock = computeAxleLock(sr0, sr1, useFrontLoad ? l0 : wheel(0, 20), useFrontLoad ? l1 : wheel(1, 20));
    out.yawRate = read(48);
    return out;
  }

  /** Shape digital keyboard steering/throttle/brake BEFORE quantize() so
   *  replays stay 100% canonical while preventing abrupt tire snap-slip.
   *  Kernel convention (+Y yaw): +1 = full LEFT, -1 = full RIGHT. */
  sampleKeyboard(dtSec, simState = null) {
    const leftHeld = this.keys.has("ArrowLeft") || this.keys.has("KeyA");
    const rightHeld = this.keys.has("ArrowRight") || this.keys.has("KeyD");
    const thHeld = this.keys.has("ArrowUp") || this.keys.has("KeyW");
    const brHeld = this.keys.has("ArrowDown") || this.keys.has("KeyS");
    const hbHeld = this.keys.has("Space");

    const tel = this.readLiveTelemetry(simState);
    const wet = !!this.sim()?.wet;
    const { enabled, stability, traction, abs, response } = this.kbAssist;
    const fine = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    this.kFine = fine;
    const travel = fine ? 0.5 : 1;
    const dir = Number(leftHeld) - Number(rightHeld);
    // Slew in fractions of the *available* steering range. Short taps then
    // stay precise even at high speed, while a sustained press reaches lock.
    // Cross center quickly but never carry that rate into the opposite turn.
    // Speed-scale return-to-center (5 -> 8.2/s) for crisp high-speed recovery.
    if (dir * this.kSteer < 0) {
      this.kSteer = moveToward(this.kSteer, 0, 9 * dtSec);
    } else {
      const returnRate = 5 + 3.2 * Math.max(0, Math.min(1, (tel.speed - 15) / 55));
      const microBoost = dir && Math.abs(this.kSteer) < 0.18 ? 1.28 : 1.0;
      const rate = !dir ? returnRate : 2.9 * response * (fine ? 0.55 : 1) * microBoost;
      this.kSteer = moveToward(this.kSteer, dir * travel, rate * dtSec);
    }
    const u = this.kSteer;
    let steer = u * (0.42 + 0.58 * Math.abs(u)) * this.speedSteerCap(tel.speed);
    const frontGrip = finite(tel.frontGrip) || 1;
    const rearGrip = finite(tel.rearGrip) || 1;
    const minGrip = Math.min(frontGrip, rearGrip);
    const yawRate = finite(tel.yawRate);
    const rawYawAcc = dtSec > 1e-4 ? bounded((yawRate - this.kPrevYawRate) / dtSec, 8) : 0;
    this.kPrevYawRate = yawRate;
    this.kYawAccFilt += (rawYawAcc - this.kYawAccFilt) * Math.min(1, 24 * dtSec);
    if (enabled && stability && tel.speed > 5 && !hbHeld) {
      // The kernel exports signed radians. Positive rear slip corresponds to
      // the tail moving right, requiring right (negative) countersteer.
      const gripSlipScale = 0.65 + 0.35 * minGrip;
      const rearTrig = (wet ? 0.052 : 0.063) * gripSlipScale;
      const frontTrig = (wet ? 0.102 : 0.123) * (0.65 + 0.35 * frontGrip);
      const v2 = tel.speed * tel.speed;
      const maxLatA = (wet ? 7.9 + 0.0011 * v2 : 13.4 + 0.00175 * v2) * (0.65 + 0.35 * minGrip);
      const maxSteadyYaw = maxLatA / Math.max(tel.speed, 6);
      const slipCounter = -Math.sign(tel.rearSlip) * Math.min(0.65, Math.max(0, Math.abs(tel.rearSlip) - rearTrig) * 2.55);
      // Yaw-rate & smoothed yaw-acceleration derivative damping into kCounterEnv
      // arrests snap-oversteer tank-slappers without interfering with steady cornering.
      const excessYaw = Math.sign(yawRate) * Math.max(0, Math.abs(yawRate) - maxSteadyYaw * 0.92);
      const slideGate = Math.max(0, Math.min(1, (Math.abs(tel.rearSlip) - rearTrig * 0.65) / 0.06));
      const yawVelDamp = (yawRate * tel.rearSlip > 0 ? -yawRate * slideGate * 0.14 : 0) - excessYaw * 0.22;
      const yawAccGate = Math.max(slideGate, Math.min(1, Math.abs(excessYaw) / 0.25));
      const yawAccDamp = -bounded(this.kYawAccFilt * 0.028 * yawAccGate, 0.16);
      const counter = bounded(slipCounter + yawVelDamp + yawAccDamp, 0.65);
      this.kCounterEnv += (counter - this.kCounterEnv) * Math.min(1, 38 * dtSec);
      const trim = Math.max(0, Math.abs(tel.frontSlip) - frontTrig) * 2.8;
      this.kFrontTrim += (trim - this.kFrontTrim) * Math.min(1, 25 * dtSec);
      if (steer * tel.frontSlip > 0) steer -= Math.sign(steer) * Math.min(Math.abs(steer) * 0.65, this.kFrontTrim);

      // In the bicycle model, delta - alphaFront + alphaRear = wheelbase / radius.
      // Unwind early when rotation rises too quickly for speed-dependent aero & thermal grip.
      const bend = tel.steerAngle - tel.frontSlip + tel.rearSlip;
      const limit = 2.6 * maxLatA / v2;
      const yawTrim = Math.sign(bend) * Math.max(0, Math.abs(bend) - limit) * 5;
      this.kYawTrim += (yawTrim - this.kYawTrim) * Math.min(1, 55 * dtSec);
      if (steer * this.kYawTrim > 0) steer -= bounded(this.kYawTrim, Math.abs(steer));
      steer = bounded(steer + this.kCounterEnv, 1);
    } else {
      this.kCounterEnv = this.kFrontTrim = this.kYawTrim = this.kYawAccFilt = 0;
    }

    // Brake wins a key overlap. Integrate the pedal at the requested rate
    // until measured wheel slip calls for a hold or release. This avoids the
    // old fixed ABS floor, which could keep wet tires locked indefinitely.
    const gas = thHeld && !brHeld;
    const gasTarget = gas ? (fine ? this.getLaunchThrottleTarget(tel.speed) : 1) : 0;
    const brakeTarget = brHeld ? travel : 0;
    // Below 4% slip, let the pedals take up normally. Throttle watches the
    // highest-spin rear tire; braking uses quadratic load-weighted front slip
    // plus friction-circle & rear-lock stability modulation so trail-braking
    // maintains threshold pressure instead of collapsing on an unloaded inside tire.
    const rear = Math.max(0, tel.rearLon);
    const dRear = Math.max(0, rear - this.kPriorRear);
    let gasStep = 3.6 * dtSec;
    let tcRelease = 12;
    if (enabled && traction && gas && !hbHeld) {
      const tcTarget = (wet ? 0.060 : 0.080) * (0.65 + 0.35 * rearGrip);
      const error = tcTarget - tel.rearLon;
      gasStep = Math.min(gasStep, error * 65 * dtSec - 13.0 * dRear);
      if (tel.speed > 5) gasStep = Math.min(gasStep, (0.095 - Math.abs(tel.rearSlip)) * 75 * dtSec);
      if (error < 0 || dRear > 0.004) tcRelease = 48;
    }
    this.kPriorRear = rear;
    this.kThrottleDemand = pedalStep(this.kThrottleDemand, gasTarget, 3.6, 12, dtSec);
    const nextGas = pedalStep(this.kThrottle, gasTarget, 3.6, 12, dtSec);
    this.kThrottle = limitPedal(this.kThrottle, nextGas, gasStep, tcRelease, dtSec);
    this.kTcEnv = gas && this.kThrottleDemand ? this.kThrottle / this.kThrottleDemand : 1;

    const brakeRise = 11.5;
    const baseTarget = (wet ? 0.070 : 0.095) * (0.65 + 0.35 * frontGrip);
    const latFrac = Math.min(1, Math.abs(tel.frontSlip) / 0.145);
    const targetLock = baseTarget * Math.sqrt(Math.max(0.32, 1 - 0.52 * latFrac * latFrac));
    const rearLock = tel.rearLock;
    let effLock = tel.frontLock;
    // Catch rear braking/engine-braking slip right at the tire peak so rears
    // stay on the rising side of the Stribeck curve instead of diving to -24%.
    if (rearLock > targetLock + 0.012) {
      effLock = Math.max(effLock, rearLock - 0.012);
    }
    const front = Math.max(0, effLock - (wet ? 0.015 : 0.018));
    const dFront = bounded(front - this.kPriorFront, 0.075);
    const absActive = enabled && abs && brHeld && tel.speed > 2.5;
    let brakeRiseRate = brakeRise;
    let brakeStep = brakeRise * dtSec;
    let absRelease = 16;
    if (absActive) {
      const err = targetLock - effLock;
      if (err >= 0) {
        brakeStep = Math.min(brakeRise * dtSec, (3.2 + err * 95) * dtSec - 5.5 * Math.max(0, dFront));
      } else {
        brakeStep = Math.max(-14.5 * dtSec, err * 65 * dtSec - 2.8 * dFront);
        absRelease = 16;
      }
    } else if (brHeld && tel.speed > 2.5) {
      // Two-stage progressive pedal for ABS OFF: crisp initial bite up to the
      // knee, then slower modulation so keyboard drivers can tap 60-85% threshold.
      const knee = wet ? 0.38 : 0.55;
      const slowRise = wet ? 2.4 : 3.2;
      if (this.kBrake >= knee) {
        brakeRiseRate = slowRise;
        brakeStep = slowRise * dtSec;
      } else if (this.kBrake + brakeRise * dtSec > knee) {
        const fastDt = (knee - this.kBrake) / brakeRise;
        const remDt = Math.max(0, dtSec - fastDt);
        brakeStep = (knee - this.kBrake) + slowRise * remDt;
        brakeRiseRate = dtSec > 0 ? brakeStep / dtSec : brakeRise;
      }
    }
    this.kPriorFront = front;
    // Soften keyboard brake release rate (14/s -> 7.5/s) while actively turning
    // (|kSteer| > 0.25) so lifting off the brake into an apex produces smooth trail-braking.
    const absKSteer = Math.abs(this.kSteer);
    const brakeRelease = absKSteer > 0.25
      ? (14 - 6.5 * Math.min(1, (absKSteer - 0.25) / 0.08))
      : 14;
    this.kBrakeDemand = pedalStep(this.kBrakeDemand, brakeTarget, brakeRiseRate, brakeRelease, dtSec);
    const nextBrake = pedalStep(this.kBrake, brakeTarget, brakeRiseRate, brakeRelease, dtSec);
    let brakeVal = limitPedal(this.kBrake, nextBrake, brakeStep, absRelease, dtSec);
    if (absActive && effLock < 0.26) {
      const floor = Math.min(nextBrake, brakeTarget, this.kBrake + brakeRise * dtSec, wet ? 0.10 : 0.15);
      brakeVal = Math.max(brakeVal, floor);
    }
    this.kBrake = brakeVal;
    this.kAbsEnv = brHeld && this.kBrakeDemand ? this.kBrake / this.kBrakeDemand : 1;

    const kbOut = this._kbOut;
    kbOut.steer = steer;
    kbOut.throttle = this.kThrottle;
    kbOut.brake = this.kBrake;
    kbOut.handbrake = hbHeld;
    return kbOut;
  }

  _hasKbDrive() {
    const k = this.keys;
    return k.size > 0 && (
      k.has("KeyW") || k.has("KeyS") || k.has("KeyA") || k.has("KeyD") ||
      k.has("ArrowUp") || k.has("ArrowDown") || k.has("ArrowLeft") || k.has("ArrowRight") ||
      k.has("Space")
    );
  }

  /** Latest sample as floats: steer -1..1 (+1 = LEFT, -1 = RIGHT), throttle/brake
   *  0..1, plus the momentary shift buttons (quantize() packs them into flags). */
  sample(dtSec = 1 / 60, simState = undefined, tickEndMs = Infinity) {
    while (this.pendingKeys?.length && this.pendingKeys[0].at <= tickEndMs) {
      const {code, down} = this.pendingKeys.shift();
      if (down) this.keys.add(code);
      else this.keys.delete(code);
    }
    // One navigator.getGamepads() snapshot per render frame — threaded through helpers.
    // A single NaN dtSec would poison the slew accumulators permanently.
    if (!Number.isFinite(dtSec) || dtSec < 0) dtSec = 1 / 60;
    if (!Number.isFinite(this.kSteer)) this.kSteer = 0;
    if (!Number.isFinite(this.kThrottle)) this.kThrottle = 0;
    if (!Number.isFinite(this.kBrake)) this.kBrake = 0;
    if (!Number.isFinite(this.padSteer)) this.padSteer = 0;
    if (!Number.isFinite(this.padThrottle)) this.padThrottle = 0;
    if (!Number.isFinite(this.padBrake)) this.padBrake = 0;
    const keyboardOnly = this.kbAssist?.keyboardOnly;
    const pads = keyboardOnly ? EMPTY_PADS : this.gamepads();
    this.kFine = false;
    const s = this.steerSettings;
    const out = this._sampleOut;
    const hasKbDrive = this._hasKbDrive();
    const kbMoving = hasKbDrive || Math.abs(this.kSteer) > 1e-4 || this.kThrottle > 1e-4 || this.kBrake > 1e-4;
    let sampled = false;
    let telRead = false;
    // Calibrated multi-device rig takes precedence when at least one bound rig
    // device is actually connected. An offline saved rig never blocks a plugged-in
    // handheld controller, and an idle rig yields to active keyboard or pad driving.
    if (!keyboardOnly && this.cal) {
      const boundIds = this._getBoundIds();
      if (boundIds.length) {
        const rawSteer = this.readChannel("steer", true, pads);
        const rawThrottle = this.readChannel("throttle", false, pads);
        const rawBrake = this.readChannel("brake", false, pads);
        const rawHb = this.readChannel("handbrake", false, pads);
        const rigConnected =
          rawSteer !== null || rawThrottle !== null || rawBrake !== null || rawHb !== null;
        if (rigConnected) {
          const rigScale = s.range ? Math.max(1, s.range / (2 * RIM_LOCK_DEG)) : s.sensitivity;
          const unclampedRigSteer = rawSteer !== null
            ? rawSteer * rigScale * (s.invert ? -1 : 1)
            : null;
          const rigSteer = unclampedRigSteer !== null
            ? Math.max(-1, Math.min(1, unclampedRigSteer))
            : null;
          const rigThrottle = rawThrottle;
          const rigBrake = rawBrake;
          const rigHb = (rawHb ?? 0) > 0.5;
          const rigActive = Math.abs(rigSteer ?? 0) > 0.03 || (rigThrottle ?? 0) > 0.03 || (rigBrake ?? 0) > 0.03 || rigHb;
          // If the rig is idle, check whether a separate handheld gamepad is actively moving.
          let separatePadActive = false;
          if (!rigActive) {
            const hp = this._findStandardPad(pads);
            if (hp && !boundIds.includes(hp.id)) {
              const np = readNormalizedPad(hp, this._normPad);
              separatePadActive =
                Math.abs(np.steerX) > 0.12 || np.throttle > 0.05 || np.brake > 0.05 || np.south;
            }
          }
          if (rigActive || (!kbMoving && !this.kbOwned && !separatePadActive)) {
            if (rigActive) {
              this.kbOwned = false;
              this.padSteer = 0;
              this.padThrottle = 0;
              this.padBrake = 0;
              this.padTcEnv = 1;
              this.padAbsEnv = 1;
              this.padCounterEnv = 0;
              this.padSteerActive = false;
              if (rawSteer !== null) {
                this.kSteer = 0;
                this.kCounterEnv = this.kFrontTrim = this.kYawTrim = 0;
              }
              if (rawThrottle !== null) this.kThrottle = this.kThrottleDemand = 0;
              if (rawBrake !== null) this.kBrake = this.kBrakeDemand = 0;
            }
            const kb = (rawSteer === null || rawThrottle === null || rawBrake === null)
              ? (telRead = true, this.sampleKeyboard(dtSec, simState))
              : null;
            let rigTs = 0;
            for (let i = 0; i < boundIds.length; i++) {
              const ts = finite(this.padById(boundIds[i], pads)?.timestamp);
              if (ts > rigTs) rigTs = ts;
            }
            // Match rim degrees on high-rotation bases. Shorter ranges scale
            // to full car lock, so tight turns remain accessible.
            out.steer = rigSteer !== null ? rigSteer : kb.steer;
            out.rawSteer = unclampedRigSteer !== null ? unclampedRigSteer : out.steer;
            out.throttle = rigThrottle !== null ? rigThrottle : kb.throttle;
            out.brake = rigBrake !== null ? rigBrake : kb.brake;
            out.handbrake = rigHb || this.keys.has("Space");
            out.source = rawSteer !== null || rawThrottle !== null || rawBrake !== null ? "analog" : "keyboard";
            out.padTs = rigTs;
            out.device = "rig";
            sampled = true;
          }
        }
      }
    }
    // Zero-config handheld controllers: W3C "standard" pads (Xbox, PS5 DualSense,
    // PS4 DualShock 4, Switch Pro, Steam Input) AND auto-normalized raw DirectInput /
    // Linux evdev pads (Firefox DualSense, Logitech F310 D-mode, generic USB pads).
    // W3C / DirectInput axes[0] reports left = -1, right = +1 → negate for kernel (+1 = LEFT).
    // An idle connected gamepad never hijacks active or coasting keyboard driving.
    if (!sampled) {
      const std = this._findStandardPad(pads);
      if (std) {
        const np = readNormalizedPad(std, this._normPad);
        const d = s.deadZone > 0 ? s.deadZone : 0.08;
        const ax = finite(np.steerX);
        const dz = Math.abs(ax) < d ? 0 : (ax - Math.sign(ax) * d) / (1 - d);
        const rawPad = -dz || 0;
        const tel = simState === null ? null : (telRead = true, this.readLiveTelemetry(simState));
        const padSpeed = tel ? Math.max(0, finite(tel.speed)) : 0;
        const rearSlip = tel ? finite(tel.rearSlip) : 0;
        const speedNorm = Math.max(0, Math.min(1, (padSpeed - 12) / 58));
        const mag = Math.abs(rawPad);
        const lowCurve = 0.72 * mag + 0.28 * mag * mag;
        const hiCurve = 0.25 * mag + 0.35 * mag * mag + 0.40 * mag * mag * mag;
        const curved = Math.sign(rawPad) * (lowCurve + (hiCurve - lowCurve) * speedNorm);
        const rawPadSteer = shapeSteer(curved, s.sensitivity, s.invert);
        const baseScale = this.padSpeedSteerScale(padSpeed);
        const absRear = Math.abs(rearSlip);
        const counterSteering = rawPadSteer * rearSlip < 0 && absRear > 0.055;
        let steerScale = baseScale;
        if (counterSteering) {
          // Two-stage countersteer authority: smooth 0.38 -> 0.62 catch floor up to
          // moderate 10 deg slides, expanding up to 0.86 authority on deep oversteer saves.
          const slipT = Math.min(1, (absRear - 0.055) / 0.12);
          const deepT = absRear > 0.185 ? Math.min(1, (absRear - 0.185) / 0.175) : 0;
          const catchFloor = 0.38 + (0.62 - 0.38) * slipT + (0.86 - 0.62) * deepT;
          steerScale = Math.max(baseScale, catchFloor);
        }
        const targetPadSteer = rawPadSteer * steerScale;
        let padSteer = targetPadSteer;
        if (padSpeed > 6 && this.padSteerActive) {
          const reversing = targetPadSteer * this.padSteer < 0;
          const turningIn = targetPadSteer * this.padSteer >= 0 && Math.abs(targetPadSteer) > Math.abs(this.padSteer);
          let catchRate = 12.5;
          if (counterSteering) {
            if (reversing) {
              catchRate = 18.0;
            } else if (absRear > 0.185) {
              catchRate = 12.5 + 5.5 * Math.min(1, (absRear - 0.185) / 0.14);
            }
          }
          const rate = counterSteering
            ? catchRate
            : turningIn
              ? (6.4 - 2.4 * speedNorm)
              : (12.0 - 2.0 * speedNorm);
          padSteer = moveToward(this.padSteer, targetPadSteer, rate * dtSec);
          if (targetPadSteer === 0 && Math.abs(padSteer) < 0.002) padSteer = 0;
        }
        // Trigger rest-drift suppression (< 1%) prevents worn triggers from dragging
        // brakes/throttle down straights while keeping 0.50 linear inputs exact.
        const rawPadThrottleIn = np.throttle < 0.01 ? 0 : np.throttle;
        const rawPadThrottle = (s.throttleStart > 0 || s.throttleEnd < 1)
          ? Math.max(0, Math.min(1, (rawPadThrottleIn - s.throttleStart) / (s.throttleEnd - s.throttleStart)))
          : rawPadThrottleIn;
        const rawPadBrakeIn = np.brake < 0.01 ? 0 : np.brake;
        const brakeScaled = (s.brakeStart > 0 || s.brakeEnd < 1)
          ? Math.max(0, Math.min(1, (rawPadBrakeIn - s.brakeStart) / (s.brakeEnd - s.brakeStart)))
          : rawPadBrakeIn;
        // Progressive trail-braking curve & low-gear analog throttle shaping for handheld gamepads
        // during live driving (preserves linear calibration meter when simState === null).
        const drivingTrigger = simState !== null && (simState !== undefined || this.sim() !== null);
        const padBrakeExp = s.brakeCurve > 1 ? s.brakeCurve : (drivingTrigger ? 1.48 : 1);
        const curvedBrake = padBrakeExp > 1 ? Math.pow(brakeScaled, padBrakeExp) : brakeScaled;
        // Digital-trigger controllers (Switch Pro ZL/ZR, budget DirectInput USB pads)
        // smoothly modulate binary 0/1 triggers while driving so they don't snap-lock.
        let padThrottle = rawPadThrottle;
        if (drivingTrigger && !np.digitalTriggers && rawPadThrottle > 0 && rawPadThrottle < 1) {
          const padGear = this.simGear() ?? (Number.isFinite(simState?.gear) ? simState.gear : null);
          if (padGear !== null && padGear >= 1 && padGear <= 2) {
            padThrottle = 0.55 * rawPadThrottle + 0.45 * rawPadThrottle * rawPadThrottle;
          }
        }
        let padBrake = curvedBrake;
        if (np.digitalTriggers && simState !== null) {
          padThrottle = pedalStep(this.padThrottle, rawPadThrottle, 4.2, 14, dtSec);
          padBrake = pedalStep(this.padBrake, curvedBrake, 7.2, 16, dtSec);
        }
        const padHb = np.south;

        // Opt-in smooth Controller Assists (TC, ABS, Counter-Steer Catch):
        // strictly pre-quantize(), low-bandwidth (< 5 Hz continuous float envelopes,
        // zero plateaus, zero synthetic dither) — 100% inert until opted in via setPadAssist().
        const pa = this.padAssist;
        const paOn = Boolean(pa?.enabled) && simState !== null && Boolean(tel);
        if (paOn && (pa.stability || pa.traction || pa.abs)) {
          const padWet = !!this.sim()?.wet;
          const pFrontGrip = finite(tel.frontGrip) || 1;
          const pRearGrip = finite(tel.rearGrip) || 1;
          const pMinGrip = Math.min(pFrontGrip, pRearGrip);

          if (pa.stability && padSpeed > 6 && !padHb) {
            const pRearTrig = (padWet ? 0.068 : 0.082) * (0.65 + 0.35 * pMinGrip);
            const pSlipCounter = -Math.sign(rearSlip) * Math.min(0.42, Math.max(0, absRear - pRearTrig) * 1.85);
            const pYawRate = finite(tel.yawRate);
            const pSlideGate = Math.max(0, Math.min(1, (absRear - pRearTrig * 0.75) / 0.06));
            const pYawDamp = pYawRate * rearSlip > 0 ? -bounded(pYawRate * 0.08 * pSlideGate, 0.14) : 0;
            const pTargetCounter = bounded(pSlipCounter + pYawDamp, 0.42);
            this.padCounterEnv += (pTargetCounter - this.padCounterEnv) * Math.min(1, 26 * dtSec);
            padSteer = bounded(padSteer + this.padCounterEnv, 1);
          } else {
            this.padCounterEnv += (0 - this.padCounterEnv) * Math.min(1, 20 * dtSec);
            if (Math.abs(this.padCounterEnv) < 1e-4) this.padCounterEnv = 0;
          }

          if (pa.traction && padThrottle > 0.05 && !padHb) {
            const pTcTarget = (padWet ? 0.085 : 0.12) * (0.65 + 0.35 * pRearGrip);
            const exLon = Math.max(0, tel.rearLon - pTcTarget);
            const exLat = padSpeed > 6 ? Math.max(0, absRear - (padWet ? 0.09 : 0.115)) : 0;
            const tcGoal = Math.max(0.18, 1 - exLon * 4.5 - exLat * 3.8);
            const tcRate = tcGoal < this.padTcEnv ? 22 : 8;
            this.padTcEnv += (tcGoal - this.padTcEnv) * Math.min(1, tcRate * dtSec);
            padThrottle *= this.padTcEnv;
          } else {
            this.padTcEnv += (1 - this.padTcEnv) * Math.min(1, 10 * dtSec);
            if (this.padTcEnv > 0.999) this.padTcEnv = 1;
          }

          if (pa.abs && padBrake > 0.05 && padSpeed > 2.5) {
            const pBaseTarget = (padWet ? 0.082 : 0.118) * (0.65 + 0.35 * pFrontGrip);
            const pLatFrac = Math.min(1, Math.abs(tel.frontSlip) / 0.145);
            const pTargetLock = pBaseTarget * Math.sqrt(Math.max(0.35, 1 - 0.42 * pLatFrac * pLatFrac));
            const pEffLock = tel.rearLock > pTargetLock + 0.04
              ? Math.max(tel.frontLock, tel.rearLock - 0.025)
              : tel.frontLock;
            const exLock = Math.max(0, pEffLock - pTargetLock);
            const absGoal = Math.max(0.22, 1 - exLock * 5.2);
            const absRate = absGoal < this.padAbsEnv ? 24 : 10;
            this.padAbsEnv += (absGoal - this.padAbsEnv) * Math.min(1, absRate * dtSec);
            padBrake *= this.padAbsEnv;
          } else {
            this.padAbsEnv += (1 - this.padAbsEnv) * Math.min(1, 12 * dtSec);
            if (this.padAbsEnv > 0.999) this.padAbsEnv = 1;
          }
        } else {
          this.padTcEnv = 1;
          this.padAbsEnv = 1;
          this.padCounterEnv = 0;
        }

        const padActive = Math.abs(rawPadSteer) > 0.03 || rawPadThrottle > 0.03 || rawPadBrakeIn > 0.03 || padHb;
        if (padActive || (!kbMoving && !this.kbOwned)) {
          if (padActive) {
            this.kbOwned = false;
            this.kSteer = this.kThrottle = this.kBrake = 0;
            this.kThrottleDemand = this.kBrakeDemand = 0;
            this.kCounterEnv = this.kFrontTrim = this.kYawTrim = this.kYawAccFilt = 0;
            this.kTcEnv = this.kAbsEnv = 1;
          }
          this.padSteer = padSteer;
          this.padThrottle = padThrottle;
          this.padBrake = padBrake;
          this.padSteerActive = true;
          out.steer = padSteer;
          out.rawSteer = padSteer;
          out.throttle = padThrottle;
          out.brake = padBrake;
          out.handbrake = padHb;
          out.source = "gamepad";
          out.padTs = finite(std.timestamp);
          out.device = "gamepad";
          sampled = true;
        }
      }
    }
    if (!sampled) {
      // Keyboard: speed-sensitive progressive steering + optional TC/ABS/stability.
      if (hasKbDrive) this.kbOwned = true;
      this.padSteer = 0;
      this.padThrottle = 0;
      this.padBrake = 0;
      this.padTcEnv = 1;
      this.padAbsEnv = 1;
      this.padCounterEnv = 0;
      this.padSteerActive = false;
      const kb = this.sampleKeyboard(dtSec, simState);
      telRead = true;
      out.steer = kb.steer;
      out.rawSteer = kb.steer;
      out.throttle = kb.throttle;
      out.brake = kb.brake;
      out.handbrake = kb.handbrake;
      out.source = "keyboard";
      out.padTs = 0;
      out.device = "keyboard";
    }
    // Shift bits are path-independent and evaluated AFTER active brake is sampled
    // so auto-gearbox braking downshifts work identically on wheel, pad, and keyboard.
    const autoTel = simState === null
      ? null
      : (telRead ? this._liveOut : this.readLiveTelemetry(simState));
    const autoRearLon = autoTel ? autoTel.rearLon : 0;
    const autoSpeed = autoTel ? autoTel.speed : 0;
    const shiftBits = this.readShiftBits(pads) | this.autoShiftBits(dtSec, out.brake, autoRearLon, autoSpeed);
    out.shiftUp = (shiftBits & FLAG_SHIFT_UP) !== 0;
    out.shiftDown = (shiftBits & FLAG_SHIFT_DOWN) !== 0;
    return out;
  }

  setSteerSettings(patch) {
    this.steerSettings = sanitizeSteerSettings({ ...this.steerSettings, ...patch }, this.steerSettings);
    storageSet(STEER_KEY, JSON.stringify(this.steerSettings));
  }

  setKbAssist(patch) {
    const next = keyboardOptions({ ...this.kbAssist, ...patch });
    if (next.keyboardOnly !== this.kbAssist.keyboardOnly) this.releaseControls();
    this.kbAssist = next;
    storageSet(KB_ASSIST_KEY, JSON.stringify(this.kbAssist));
  }

  setPadAssist(patch) {
    const next = padOptions({ ...this.padAssist, ...patch });
    this.padAssist = next;
    if (!next.enabled || !next.traction) this.padTcEnv = 1;
    if (!next.enabled || !next.abs) this.padAbsEnv = 1;
    if (!next.enabled || !next.stability) this.padCounterEnv = 0;
    storageSet(PAD_ASSIST_KEY, JSON.stringify(this.padAssist));
  }

  clearCalibration() {
    this.calibrating = null;
    this.cal = null; // includes shiftUp/shiftDown button bindings
    storageRemove(CAL_KEY);
    this.refreshShiftUI?.();
  }
}

/** Quantize per CONTRACTS §2 — these integers are the canonical truth.
 *  flags: bit 0 = handbrake, bit 1 = shift up, bit 2 = shift down (held
 *  state; the kernel edge-detects, DRIVETRAIN §1). */
export function quantize(raw, out = {}) {
  const steer = Number.isFinite(raw.steer) ? raw.steer : 0;
  const throttle = Number.isFinite(raw.throttle) ? raw.throttle : 0;
  const brake = Number.isFinite(raw.brake) ? raw.brake : 0;
  out.steer = Math.max(-32767, Math.min(32767, Math.round(steer * 32767)));
  out.throttle = Math.max(0, Math.min(65535, Math.round(throttle * 65535)));
  out.brake = Math.max(0, Math.min(65535, Math.round(brake * 65535)));
  out.flags = (raw.handbrake ? FLAG_HANDBRAKE : 0) | (raw.shiftUp ? FLAG_SHIFT_UP : 0) |
    (raw.shiftDown ? FLAG_SHIFT_DOWN : 0);
  return out;
}
