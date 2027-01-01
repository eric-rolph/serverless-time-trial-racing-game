// Input: keyboard, touch, zero-config standard controllers, and multi-device
// wheel rigs via per-channel calibration. Sim rigs are several USB devices
// (wheel base, pedals, handbrake...) — each channel binds to ITS OWN device:
// detection scans the axes of EVERY connected gamepad and picks whichever
// (device, axis) moved the most. Bindings persist by device id string, so a
// steering wheel, Heusinkveld pedals, and a handbrake all coexist.
//
// Browser quirk: a device only appears in navigator.getGamepads() after you
// interact with it once (press/turn it) — the setup panel says so.

import { PedalGuard, BrakeFeedback, LOOSE, LOOSE_KEY, TIGHT, afterShift, cornerUse, rearHeat, pedalShare, rearRoom } from "./pedal-guard.js";
export { computeAxleLock } from "./pedal-guard.js";
import { TICK_RATE } from "./sim.js";
import { ABS, TC, STEER_SOFT, STEER_FULL } from "./online-pedals.js";
import { OnlineControls } from "./online-controls.js";
import { cancelButtonCapture, readReportBit, startButtonCapture } from "./hid-input.js";
import {
  BUTTONS,
  createNormalizedPadState,
  findHandheldPad,
  padGlyphs,
  padKey,
  readNormalizedPad,
  resetPadTrackers,
} from "./gamepad-profiles.js";
import { DEFAULT_LEVEL, DEVICES, LEVEL_AIDS, LevelButtons, LEVELS, LevelStore, nearestLevel, offerHelp, SpinWatch } from "./assist-levels.js";
import { Bindings, BindingsPanel } from "./bindings.js";
import { Stability, stickCurve, stickLimit, advanceStick, MAX_STICK_GAIN } from "./stick-steering.js";
import { CAR, steeringAt } from "./car-data.js";
import { brakeReference, QueuedKeyBrake } from "./brake-reference.js";
import { autoDeploy, FEATURE_CAR2 } from "./guide-lap.js";
import { BrakeHelp } from "./brake-help.js";
import { CarSignals } from "./haptics.js";
import { TouchControls } from "./touch-controls.js";

const CAL_KEY = "sttr-input-cal-v2"; // v1 was single-device; ignored on load
const STEER_KEY = "sttr-steer-settings";
// Nominal centre steer and the rack ratio in physics/src/vehicle.c.
// Keep the original gain for drivers who had already selected a wide base.
export const RIM_LOCK_DEG = CAR.steeringLockDeg * 11.4;
const CLASSIC_LOCK_DEG = CAR.steeringLockDeg * 13;

export function wheelLockDeg(settings) {
  if (!settings.range) return RIM_LOCK_DEG;
  return Math.min(settings.range / 2, settings.classicLock ? CLASSIC_LOCK_DEG : RIM_LOCK_DEG);
}

function rimDemand(axis, settings) {
  if (axis === null) return null;
  const scale = settings.range ? settings.range / (2 * wheelLockDeg(settings)) : settings.sensitivity;
  return axis * scale * (settings.invert ? -1 : 1);
}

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
  range: 0, // Auto uses the sensitivity slider
  classicLock: false,
  deadZone: 0,
  brakeStart: 0,
  brakeEnd: 1,
  brakeCurve: 1, // Force Factor: 1.0 = linear load-cell, 1.6..2.4 = progressive trail-braking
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
    sensitivity: finiteRange(s?.sensitivity, 0.4, MAX_STICK_GAIN, b.sensitivity),
    range: s?.range === 0 ? 0 : finiteRange(s?.range, 180, 2520, b.range),
    classicLock: typeof s?.classicLock === "boolean" ? s.classicLock : b.classicLock === true,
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
  const settings = sanitizeSteerSettings({ ...s, invert: !!s.sign2 && !!s.invert });
  if (!Object.hasOwn(s, "classicLock") && settings.range > 2 * RIM_LOCK_DEG) settings.classicLock = true;
  return settings;
}
const EMPTY_PADS = Object.freeze([]);
const samePad = (a, b) => a?.index === b.index && a?.id === b.id;
function stillConnected(pads, previous) {
  if (!pads) return false;
  for (let i = 0; i < pads.length; i++) {
    if (pads[i]?.connected && samePad(pads[i], previous)) return true;
  }
  return false;
}
const KB_ASSIST_KEY = "sttr-kb-assist";
const PAD_ASSIST_KEY = "sttr-pad-assist";
export const LAUNCH_FINE_THROTTLE = 0.58; // lands cleanly inside the 4,200–5,600 RPM standing-start launch zone
const GEARBOX_KEY = "sttr-shift-mode"; // "auto" | "manual" (absent = auto, the default; key shared with the HUD's fallback read)
const DEFAULT_KB_ASSIST = {
  enabled: true, speedSteer: true, stability: true, traction: true, abs: true, soft: false, deploy: false, brakes: false, response: 1, keyboardOnly: false,
};
// A controller somebody has set up by hand before the three steps existed.
const DEFAULT_PAD_ASSIST = {
  enabled: true, traction: false, abs: false, stability: false, speedSteer: false, soft: false, deploy: false, brakes: false,
};
const AID_KEYS = ["enabled", "speedSteer", "stability", "traction", "abs", "soft", "deploy", "brakes"];
const aidsOf = (level) => {
  const { traction, abs, stability, speedSteer, soft, deploy, brakes } = LEVEL_AIDS[level];
  return { enabled: true, traction, abs, stability, speedSteer, soft, deploy, brakes };
};

/** Settings from before the braking help existed: whoever had everything of "Easy" gets it too. */
function withBrakes(options, saved) {
  if (typeof saved?.brakes !== "boolean") options.brakes = nearestLevel({ ...options, brakes: true }) === "easy";
  return options;
}

function keyboardOptions(saved, base = DEFAULT_KB_ASSIST) {
  const options = { ...base };
  for (const key of [...AID_KEYS, "keyboardOnly"]) {
    if (typeof saved?.[key] === "boolean") options[key] = saved[key];
  }
  options.response = finiteRange(saved?.response, 0.6, 1.5, 1);
  options.proPedals = saved?.proPedals === true;
  options.fineGas = finiteRange(saved?.fineGas, .1, .95, .75);
  options.fineBrake = finiteRange(saved?.fineBrake, .1, .95, .5);
  return withBrakes(options, saved);
}

function padOptions(saved, base = DEFAULT_PAD_ASSIST) {
  const options = { ...base };
  for (const key of AID_KEYS) {
    if (typeof saved?.[key] === "boolean") options[key] = saved[key];
  }
  return withBrakes(options, saved);
}

function savedObject(key) {
  try {
    const v = JSON.parse(storageGet(key));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

// The same steering travel per physics tick, even when an online command
// spans ten ticks. No extra hardware reads or predictions of future grip.
const STEER_TICKS = TICK_RATE / 40;
const moveToward = (current, target, delta) =>
  current + Math.max(-delta, Math.min(delta, target - current));
const bounded = (x, limit) => Math.max(-limit, Math.min(limit, x));
const finite = v => Number.isFinite(v) ? v : 0;
const shapeSteer = (v, scale, invert) => Math.max(-1, Math.min(1, v * scale * (invert ? -1 : 1)));
const pedalStep = (value, target, rise, release, dt) =>
  moveToward(value, target, (value < target ? rise : release) * dt);
const unit = v => (v > 0 ? (v < 1 ? v : 1) : 0);

// One transfer function for the setup graph and driving, before slew and assists.
// Only uncalibrated triggers/touch have the 1% rest-drift filter. A calibrated
// axis can run backwards and can carry its own legacy trim overrides.
export function brakeDemand(travel, settings, binding = null) {
  if (!binding && travel < .01) return 0;
  let lo = settings.brakeStart, hi = settings.brakeEnd;
  if (binding) {
    const { min, max } = binding;
    if (Number.isFinite(min) && min >= 0 && min <= .25) lo = min;
    if (Number.isFinite(max) && max >= .5 && max <= 1 && max >= lo + .05) hi = max;
  }
  const value = unit(lo > 0 || hi < 1 ? (travel - lo) / (hi - lo) : travel);
  return settings.brakeCurve > 1 ? Math.pow(value, settings.brakeCurve) : value;
}
// Integrate pressure up to the driver's request. The slip error determines
// the rate of application or release. Damping the rise in slip prevents
// repeated lock and spin while the simulated contact patch is catching up.
function limitPedal(value, demand, step, release, dt) {
  return Math.max(0, Math.min(demand, value + Math.max(-release * dt, step)));
}

// Axis channels (per-device analog detect). Shifter buttons ("shiftUp" /
// "shiftDown") live in the same calibration blob but bind (reportId, byte,
// bit) via hid-input's capture flow, not an axis.
export const CHANNELS = ["steer", "throttle", "brake", "handbrake"];

// Input flags bitfield per CONTRACTS §2. The kernel EDGE-DETECTS bits 1/2
// (DRIVETRAIN.md §1) — the client reports held button state as-is; a rising
// edge in the log is one shift request.
// Full pedals per second for what has no travel of its own: a button is on or
// off, a thumb on glass lands anywhere between.
const BUTTON_GAS = 4.2;
const BUTTON_BRAKE = 7.2;
const THUMB_PEDAL = 9;
const DPAD = ["dpadUp", "dpadDown", "dpadLeft", "dpadRight"];
const FLAG_HANDBRAKE = 1;
const FLAG_SHIFT_UP = 2;
const FLAG_SHIFT_DOWN = 4;
const SHIFT_MASK = FLAG_SHIFT_UP | FLAG_SHIFT_DOWN;
// Only in the local HID history, the high byte marks missing reports.
const MISSING_REPORT_OFFSET = 8;

// A downshift from first is a direction change. Keep the existing gearbox
// bits and log format. Never request R from braking or the automatic shifter.
// Allow the small roll on a grade in either direction.
export const canChangeDirection = (gear, speed, throttle) =>
  (gear === 0 || gear === 1) && Math.abs(speed) < 1 && throttle < .001;

// In reverse driven wheels spin with negative slip, outside forward TC.
// Feather a held button for low-speed manoeuvres. A pedal or analogue
// trigger still has its full range, as do buttons with traction help off.
const reverseButtonGas = (speed, wet) => (wet ? .35 : .44) * unit((5.5 - speed) / 2.5);
// Requests: the kernel opens the wing only inside a zone and pushes only while
// the battery has something left.
const FLAG_DRS = 8;
const FLAG_BOOST = 16;

// Client auto-shifter (DRIVETRAIN.md §6): emits the same logged shift bits
// from sim_rpm()/sim_gear() thresholds — still just input, replay-honest.
// GEAR_RATIOS: index 1..8 are the gears, [0] = |reverse|, so a doomed downshift (matched rpm past the kernel's
// 7800 refuse line) is skipped instead of spamming refused requests.
const GEAR_RATIOS = [CAR.gears[0], ...CAR.gears];
// The automatic changes up at 6950 rpm with a short pause to think, safely early.
// A driver who shifts at the best moment by hand is a little faster out of every
// corner, can hold a gear through a chicane and brakes harder with the engine.
// Nine-second standing sprints give different cues under electric load.
export const OPTIMAL_MANUAL_SHIFT_RPM = 6750;
export const OPTIMAL_BOOST_SHIFT_RPM = 7250;
const AUTO_UP_RPM = CAR.shiftUpRpm;
const AUTO_UP_DELAY_S = 0.055; // realistic ECU shift-confirmation latency (~55 ms)
const AUTO_DOWN_RPM = 3650;
const AUTO_DOWN_BRAKE_RPM = 5100;
const AUTO_DOWN_BRAKE_DELAY_S = 0.022;
const AUTO_MATCH_LIMIT_RPM = 7350; // safely below the kernel's 7800 refuse line
const AUTO_FIRST_MPS = 60 / 3.6; // first gear above this only spins the rear wheels
const AUTO_PULSE_S = 0.02; // bit held ~8 ticks — one clean rising edge
const AUTO_COOLDOWN_S = 0.27; // > the 120 ms downshift engagement; hysteresis
const AUTO_DOWN_BRAKE_COOLDOWN_S = 0.172; // crisp sequential hairpin downshifts under heavy braking

export class Input {
  constructor() {
    this.keys = new Set();
    this.pendingKeys = [];
    this.kbOwned = false;
    // Keep hardware refusals across a pause. Resetting the key queue or
    // unplugging a controller is no evidence that a paddle was released.
    this._padRefusals = new Map();
    this._wheelRefusal = 0;
    this.bindings = new Bindings({ get: storageGet, set: storageSet });
    this.levels = new LevelStore({ get: storageGet, set: storageSet });
    this.kbStability = new Stability();
    this.padStability = new Stability();
    this.guard = new PedalGuard();
    this.keyBrakeFeedback=new BrakeFeedback();
    this.brakeFeedback=null;
    this.brakeHelp = new BrakeHelp(); // the page tells it the circuit: brakeHelp.load(track, wet)
    this.spins = new SpinWatch();
    this.carSignals = new CarSignals();
    this._deploy = { speed: 0, throttle: 0, brake: 0, steer: 0, energy: 1, slip: 0 };
    this._touch = { live: false, steer: 0, throttle: 0, brake: 0, handbrake: false, shiftUp: false, shiftDown: false, drs: false, boost: false, autoGas: false, at: 0, buttons: false, left: false, right: false, gas: false, stop: false };
    this.touch = new TouchControls(this, { get: storageGet, set: storageSet });
    this.onLevel = null; // (level, aids, device): the page follows with racing line and buttons
    this.onDevice = null; // (device): another one has started to drive, so hints change
    this.onOffer = () => offerHelp(this);
    this.dismissHelp = null;
    this.lastDevice = null;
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
    // Setup-only observer. Never packed in a driving command or saved replay.
    this.setupBrake = { travel: 0, binding: null };
    this.rimActive = false;
    // Preallocated hot-path buffers (zero GC at 400 Hz).
    this._pads = [];
    this._framePadsReady = false;
    this._sampleOut = {
      steer: 0, rawSteer: 0, throttle: 0, brake: 0, handbrake: false,
      onlineAids: 0, shiftUp: false, shiftDown: false, drs: false, boost: false, source: "keyboard", padTs: 0, device: "keyboard",
    };
    this._normPad = createNormalizedPadState();
    this._uiPad = createNormalizedPadState();
    this._pitGlance = this._limiterDown = this._requestDown = false;
    this._markHeld = this._returnHeld = false;
    this._rawPad = createNormalizedPadState();
    this.drivenAt = -Infinity; // when the physics last asked for inputs
    this.answerHelp = null; // a question on the screen takes the d-pad
    this._deferPedals = false;
    this._kbOut = { steer: 0, throttle: 0, brake: 0, handbrake: false, onlineAids: 0 };
    this._liveOut = {
      speed: 0, steerAngle: 0, frontSlip: 0, rearSlip: 0,
      rearLon: 0, rearMinLon: 0, rearLock: 0, frontMinLon: 0, frontLock: 0,
      frontGrip: 1, rearGrip: 1, yawRate: 0,
    };
    this._boundIds = [];
    this._calSnap = [null, null, null, null];
    this._calSnapIds = [null, null, null, null];
    // Driving help shapes the inputs strictly before quantize(), which keeps
    // replays honest. Keep old switches, even if only one was explicitly set.
    const kbSaved = savedObject(KB_ASSIST_KEY), padSaved = savedObject(PAD_ASSIST_KEY);
    const initial = (device, saved) => this.levels.get(device)
      ?? (AID_KEYS.some(key => typeof saved?.[key] === "boolean") ? null : DEFAULT_LEVEL);
    const kbLevel = initial("keyboard", kbSaved), padLevel = initial("pad", padSaved);
    this.kbAssist = keyboardOptions(kbSaved, kbLevel ? { ...DEFAULT_KB_ASSIST, ...aidsOf(kbLevel), speedSteer: true } : DEFAULT_KB_ASSIST);
    this.padAssist = padOptions(padSaved, padLevel ? aidsOf(padLevel) : DEFAULT_PAD_ASSIST);
    this.touchAssist = aidsOf(initial("touch"));
    this.wheelAssist = aidsOf(initial("wheel"));
    // Gearbox mode: AUTO by default; mapping a wheel shifter flips the
    // profile to MANUAL (DRIVETRAIN §6 — wheel users shift for themselves).
    this.gearAuto = (storageGet(GEARBOX_KEY) ?? "auto") !== "manual";
    if (typeof document !== "undefined") document.body?.classList?.toggle("gear-auto", this.gearAuto);
    this.simHandle = null; // attachSim(), or discovered via globalThis.__sttr.sim
    this.onGearMode = null; // optional hook(msg); default announce = #statusText
    this.onBehaviorKey = null; // optional passive hook(action name, down, isTrusted, atMs)
    addEventListener("keydown", (e) => {
      if (e.target.closest?.("input,textarea,select,dialog") || e.altKey || e.ctrlKey || e.metaKey) return; // typing in a field, not driving
      if (e.repeat || globalThis.document?.body?.classList.contains("reviewing")) return;
      const action = this.bindings.actionFor(e);
      if (action === "gears") this.setGearMode(!this.gearAuto);
      // On the track a key that drives the car does nothing else on this page.
      // Looking back is done there, so that one goes on.
      if (this.driving && this.bindings.isHeld(e.code) && action !== "lookBack") {
        if (e.target.closest?.("button")) e.preventDefault();
        e.stopImmediatePropagation?.();
      }
      this.queueKey(e, true);
    });
    addEventListener("keyup", (e) => this.queueKey(e, false));
    // A device can leave and return to the same slot between two polls.
    addEventListener("gamepaddisconnected", e => this._disconnectPad(e.gamepad));
    this.bindings.onChange = () => {
      this.releaseControls();
      this.bindings.fillHints();
    };
    this.bindings.onNames = () => {
      this.bindings.fillHints();
      this.bindingsPanel?.show();
    };
    this.bindings.readLayout();
    this.wireGearPanel();
    this.wirePages();
  }

  /** Fills the places the page keeps for the controls: Easy / Normal / Pro, the
   *  table of keys and buttons, and the touch controls. */
  wirePages(doc = globalThis.document) {
    const at = (id) => doc?.getElementById?.(id) ?? null;
    const levels = at("assistLevel"), table = at("bindings");
    if (table && !this.bindingsPanel) {
      // Beside it, not inside: the page writes the wheel's own buttons into #bindings.
      const keys = doc.createElement("div"), touch = doc.createElement("div");
      keys.className = touch.className = "slot";
      table.after(touch, keys);
      this.bindingsPanel = new BindingsPanel(keys, this.bindings, { readPad: () => this.readPadRaw() });
      this.touch.mount(at("touchPad")).settings(touch);
    } else this.touch.mount(at("touchPad"));
    // Mounting touch controls determines the active device on a fresh page.
    if (levels) this.levelButtons ??= new LevelButtons(levels, this);
    this.bindings.fillHints(doc);
  }

  // Use event time on the same performance clock as requestAnimationFrame.
  // A press AND release between two rendered frames should still reach the
  // physics ticks in between. Online touch events use the same clock.
  queueKey(e, down) {
    const { code, timeStamp, isTrusted } = e;
    if (!this.bindings.isHeld(code)) return;
    if (this.touchLive) this.releaseTouch(timeStamp); // a real key: the keyboard drives again
    const now = performance.now();
    const at = Number.isFinite(timeStamp) && timeStamp >= 0 && timeStamp <= now + 1000
      ? timeStamp : now;
    this.pendingKeys.push({ code, down, at });
    this.onBehaviorKey?.(this.bindings.nameOf(code), down, isTrusted !== false, at);
  }

  resetSmoothing() {
    if (this.queuedBrake) this.queuedBrake.held = 0;
    this.kFine = false;
    this.kSteer = this.kThrottle = this.kBrake = 0;
    this.kTcEnv = this.kAbsEnv = 1;
    this.kbStability?.reset();
    this.kPriorRear = this.kPriorFront = 0;
    this.kThrottleDemand = this.kBrakeDemand = 0;
    this.padSteer = 0;
    this.padSteerActive = false;
    this.padThrottle = 0;
    this.padBrake = 0;
    this.padStability?.reset();
    this.guard?.reset();
    this.keyBrakeFeedback?.reset();
    this.brakeFeedback=null;
    this.brakeHelp?.reset();
    this.drsOn = this.drsHeld = false;
    this.cornerUse = 0;
    this.blockReverse = this.blockFirst = false;
    this.autoPulseBits = this.autoPulseT = this.autoCooldown = 0;
    this.autoUpHoldT = 0;
    this.autoDownHoldT = 0;
  }

  /** Steering that the stability help adds now, by keyboard and by stick. */
  get kCounterEnv() { return this.kbStability.counter; }
  get padCounterEnv() { return this.padStability.counter; }
  /** Share of the pedal that traction control and ABS let through. */
  get padTcEnv() { return this.guard.gasShare; }
  get padAbsEnv() { return this.guard.brakeShare; }

  /** Help for keys, or for the arrow buttons on the screen. */
  get _keyAids() { return this._touch.buttons ? this.touchAssist : this.kbAssist; }

  /** The device that drives now, or the one that would. */
  get device() {
    if (this.lastDevice) return this.lastDevice;
    if (this.touchLive) return "touch";
    const pads = this.gamepads();
    if (this.kbAssist.keyboardOnly) return "keyboard";
    if (this.cal && this._getBoundIds().some((id) => this.padById(id, pads))) return "wheel";
    return findHandheldPad(pads) ? "pad" : this.touch.shown ? "touch" : "keyboard";
  }

  aidsFor(device) {
    return device === "pad" ? this.padAssist : device === "touch" ? this.touchAssist
      : device === "wheel" ? this.wheelAssist : this.kbAssist;
  }

  /** "easy", "normal" or "pro" of a device; for switches set by hand the closest. */
  levelOf(device) { return this.levels.get(device) ?? nearestLevel(this.aidsFor(device)); }
  get level() { return this.levelOf(this.device); }

  get canUseProPedals() {
    const a = this.kbAssist;
    return this.levelOf("keyboard") === "pro" && (!a.enabled || !(a.traction || a.abs || a.stability || a.deploy || a.brakes));
  }

  /** Choose a step of help. Only the named device changes; the gearbox is shared. */
  setLevel(level, { device = this.device } = {}) {
    if (!LEVELS.includes(level)) return false;
    this.dismissHelp?.();
    if (device === this.device) this.spins.reset();
    const aids = aidsOf(level);
    if (device === "keyboard") this.setKbAssist({ ...aids, speedSteer: true }); // a key has no in-between
    else if (device === "pad") this.setPadAssist(aids);
    else {
      this[device === "wheel" ? "wheelAssist" : "touchAssist"] = aids;
      this.guard.reset();
      this.padStability.reset();
    }
    this.levels.set(device, level);
    const { gears } = LEVEL_AIDS[level];
    if (gears && this.gearAuto !== (gears === "auto")) this.setGearMode(gears === "auto");
    this.levelButtons?.show();
    this.onLevel?.(level, LEVEL_AIDS[level], device);
    return true;
  }

  /** Reset this tab includes the switches without checkboxes (stability strength,
   *  wing and battery). The tab itself owns undo for the gearbox and line. */
  resetDrivingHelp() {
    const previous = DEVICES.map(device => [device, this.levels.get(device), { ...this.aidsFor(device) }]);
    for (const device of DEVICES) this.setLevel(DEFAULT_LEVEL, { device });
    this.levelButtons?.syncSwitches();
    return () => {
      for (const [device, level, aids] of previous) {
        if (device === "keyboard") this.setKbAssist(aids);
        else if (device === "pad") this.setPadAssist(aids);
        else if (device === "touch") this.touchAssist = aids;
        else this.wheelAssist = aids;
        this.levels.set(device, level);
      }
      this.levelButtons?.syncSwitches();
      this.onLevel?.(this.level, LEVEL_AIDS[this.level], this.device);
    };
  }

  /** Touch controls as their own source: `steer` -1 left .. +1 right like a stick,
   *  pedals 0..1. What is left out keeps its value. */
  setTouch(patch) {
    const t = this._touch;
    for (const key in patch) if (key in t) t[key] = patch[key];
    t.at = patch.at ?? performance.now();
    t.live = true;
    this.onlineControls?.observeTouch(t, t.at);
  }
  /** The same for arrow buttons on the screen: held or not, smoothed like keys. */
  touchKeys(steer, gas, brake, autoGas, at) {
    const t = this._touch;
    t.buttons = true;
    t.live = false;
    t.left = steer === "steerLeft";
    t.right = steer === "steerRight";
    t.gas = gas;
    t.stop = brake;
    t.autoGas = autoGas;
    this.onlineControls?.observeTouch(t, at);
  }
  /** Buttons that a thumb holds beside the pedals. */
  touchButtons(shiftUp, shiftDown, drs, boost, at) {
    const t = this._touch;
    // A quick tap can begin and end between samples. Keep its edge on
    // the touch reading so online controls still respect the event time.
    const bits = (shiftUp && !t.shiftUp ? FLAG_SHIFT_UP : 0) | (shiftDown && !t.shiftDown ? FLAG_SHIFT_DOWN : 0);
    if (bits) t.shiftTap = { bits, at: performance.now() };
    t.shiftUp = shiftUp;
    t.shiftDown = shiftDown;
    t.drs = drs;
    t.boost = boost;
    this.onlineControls?.observeTouch(t, at);
  }
  /** The screen has the car, until another device takes it or everything is let go. */
  get touchLive() { return this._touch.live || this._touch.buttons; }

  releaseTouch(at) {
    const t = this._touch;
    // Do not discard a newer physical tap while replaying an older idle
    // thumb reading in a frame that also contains gamepad movement.
    const historical = this._liveTouch && this.onlineControls?.touch.queue.length;
    if (!historical) this.touch.drop();
    t.shiftTap = null;
    t.left = t.right = t.gas = t.stop = false;
    t.live = t.buttons = t.handbrake = t.shiftUp = t.shiftDown = t.drs = t.boost = false;
    t.steer = t.throttle = t.brake = 0;
    if (this._liveTouch) {
      if (!historical) Object.assign(this._liveTouch, t);
    } else this.onlineControls?.observeTouch(t, at);
  }

  /** True while the braking help presses harder than the driver. */
  get brakeHelping() { return this.brakeHelp.active; }

  /** The second brake pedal of the braking help for this tick, on the help of the
   *  device that drives. `foot` = the driver's own pedal of the tick before. */
  _helpBrake(aids, simState, foot) {
    const help = this.brakeHelp;
    if (aids?.enabled && aids.brakes && simState && help.speeds) help.step(simState, foot);
    else {
      help.brake = 0;
      help.gas = 1;
      help.active = false;
    }
    return help;
  }

  /** True when the active accelerator's TC is reducing throttle (< 0.94). */
  get tcIntervening() {
    return (this.kTcEnv < 0.94) || (this.padTcEnv < 0.94);
  }

  /** The device that owns the actual pedal requested a slip-driven pressure release. */
  get absIntervening() {
    return !!this.brakeFeedback?.active;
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
    this.rimActive = false;
    this.keys.clear();
    if (this.pendingKeys) this.pendingKeys.length = 0;
    this.drivenAt = -Infinity;
    if (this.touch) {
      this.releaseTouch();
      // Drop pending hardware readings while keeping the race's command clock.
      if (this.onlineControls) this.onlineControls = new OnlineControls(this._touch);
      this.touch.awake(false);
    }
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

  // Use the setup locked for this run, including a recorded corner entry.
  setCarSetup({ gearing, bias, wing }) {
    this.finalDrive = 1 + .02 * gearing;
    this.brakeBias = bias;
    this.stockSetup = gearing === 0 && bias === 0 && wing === 0;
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

  /** Current gear (0 = R, 1..8) — null when unavailable. */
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
    const key = (id) => this.bindings.label(id, { device: this.lastDevice === "pad" ? "pad" : "keyboard" }) || this.bindings.label(id);
    const msg = note ?? (this.gearAuto ? "Automatic gears" : this.lastDevice === "touch" ? "Your own gears: tap + and −"
      : `Your own gears: ${key("shiftDown")} down, ${key("shiftUp")} up`);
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
    const out = readNormalizedPad(pad, this._uiPad);
    const driving = this.driving;
    // Observe the physical buttons in menus too. Holding a control on resume
    // must not count as asking for a stop or switching on the limiter.
    out.pitAction = this._pitPress(out, driving);
    // Sample in menus too so holding a control cannot save or jump on resume.
    const save = this.bindings.padPressed(out, "markPoint"), run = this.bindings.padPressed(out, "runPoint");
    const page = this.bindings.padPressed(out, "page");
    out.pageAction = driving && page && !this._pageHeld;
    this._pageHeld = page;
    out.practiceAction = !driving ? null : save && !this._markHeld ? "markPoint" : run && !this._returnHeld ? "runPoint" : null;
    this._markHeld = save;
    this._returnHeld = run;
    return driving ? this._padAsActions(out) : out;
  }

  _pitPress(pad, driving) {
    // Right-stick up is free while driving. A sideways glance rolling up
    // along the rim must pass through centre before it can request a stop.
    if (Math.abs(pad.rightX) > .20) this._pitGlance = true;
    else if (Math.abs(pad.rightY) < .25) this._pitGlance = false;
    const ignore = this._pitGlance ? BUTTONS["ry-"] : null;
    const limiter = this.bindings.padValue(pad, "limiter", ignore);
    const request = this.bindings.padValue(pad, "pitRequest", ignore);
    const limitEdge = limiter > .55 && !this._limiterDown;
    const requestEdge = request > .55 && !this._requestDown;
    this._limiterDown = limitEdge || (this._limiterDown && limiter > .25);
    this._requestDown = requestEdge || (this._requestDown && request > .25);
    if (!driving) return null;
    return limitEdge ? "limiter" : requestEdge ? "pitRequest" : null;
  }

  /** The page button of the steering wheel, once per press. Asked once a frame, in menus too, so that a held one does not count. */
  wheelPagePressed() {
    const down = !this.kbAssist.keyboardOnly && readReportBit(this.cal?.page), pressed = down && !this._wheelPageHeld;
    this._wheelPageHeld = down;
    return pressed && this.driving;
  }

  /** The controller as it is, for choosing a button and for answering a question. */
  readPadRaw(pads = this.gamepads()) {
    const pad = this.activeHandheldPad(pads);
    return pad ? readNormalizedPad(pad, this._rawPad) : null;
  }

  /** The car moves by this player's hand right now: not in a menu, not in a replay. */
  get driving() { return performance.now() - this.drivenAt < 300; }

  /** The page asks for Y, X, B, View and the right stick. On the track these stand
   *  for camera, pit limiter, gearbox, restart and looking back, wherever the player
   *  has put them, and a button that drives the car does nothing else. */
  _padAsActions(out) {
    const b = this.bindings;
    const camera = b.padPressed(out, "camera"), limiter = b.padPressed(out, "limiter"), gears = b.padPressed(out, "gears");
    const reset = b.padPressed(out, "reset"), back = b.padPressed(out, "lookBack");
    for (const name of DPAD) if (b.padUsed.has(name)) out[name] = false;
    if (b.padUsed.has("rx-") || b.padUsed.has("rx+")) out.rightX = 0;
    out.north = camera;
    out.west = limiter;
    out.east = gears;
    out.view = reset;
    out.south = false;
    if (!b.pad.lookBack.includes("ry+")) {
      out.rightY = back ? 1 : 0;
      if (back) out.rightX = 0;
    }
    return out;
  }

  /** Held shift-button state across all sources: keys, controller buttons, and mapped wheel-shifter HID bits. Momentary state only —
   *  edge detection is the kernel's job (DRIVETRAIN §1). */
  readShiftBits(pads) {
    const b = this.bindings;
    const up = b.pressed(this.keys, "shiftUp") || this._touch.shiftUp;
    const down = b.pressed(this.keys, "shiftDown") || this._touch.shiftDown;
    const keys = (up ? FLAG_SHIFT_UP : 0) | (down ? FLAG_SHIFT_DOWN : 0);
    this._padBits = this._wheelBits = this._stillHeld = 0;
    if (this.kbAssist?.keyboardOnly) return keys;
    const std = this._findStandardPad(pads);
    if (std) {
      const np = readNormalizedPad(std, this._normPad);
      this._padBits = (b.padPressed(np, "shiftDown") ? FLAG_SHIFT_DOWN : 0)
        | (b.padPressed(np, "shiftUp") ? FLAG_SHIFT_UP : 0);
      if (!this._shiftPad || !samePad(this._shiftPad, std)) {
        // The same controller may return in a different slot. Carry a
        // held refusal forward, but only a slot's own release clears it.
        const slot = { id: std.id, index: std.index, key: padKey(std), refused: 0 };
        for (const old of this._padRefusals.values()) if (old.id === slot.id) slot.refused |= old.refused;
        this._shiftPad = slot;
      }
      const slot = this._shiftPad;
      if (slot.refused) {
        slot.refused &= this._padBits;
        this._stillHeld = slot.refused;
        if (!slot.refused) this._padRefusals.delete(slot.key);
        else this._padRefusals.set(slot.key, slot);
      }
    }
    const hid = this._liveTouch ? this.onlineControls.shift.current : this.hidShifts(true);
    if (hid != null) {
      this._wheelBits = hid & SHIFT_MASK;
      this._wheelRefusal &= this._wheelBits | (hid >> MISSING_REPORT_OFFSET);
      this._stillHeld |= this._wheelRefusal & this._wheelBits;
    }
    return keys | this._padBits | this._wheelBits;
  }

  hidShifts(includeMissing = false) {
    if (!this.cal) return 0;
    const up = readReportBit(this.cal?.shiftUp, null), down = readReportBit(this.cal?.shiftDown, null);
    const held = (up ? FLAG_SHIFT_UP : 0) | (down ? FLAG_SHIFT_DOWN : 0);
    if (!includeMissing) return held;
    const missing = (up === null ? FLAG_SHIFT_UP : 0) | (down === null ? FLAG_SHIFT_DOWN : 0);
    return held | (missing << MISSING_REPORT_OFFSET);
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
    const wantUp = gear < CAR.gears.length && rpm >= AUTO_UP_RPM && !rearSpinning;
    // Guard against trail-braking wheel-slip fooling the downshift matcher into a
    // mechanical over-rev: floor the matched RPM check with vehicle ground speed.
    const groundRpm = Number.isFinite(speed) && speed > 1.0
      ? (speed / CAR.wheelRadius) * GEAR_RATIOS[gear] * (this.finalDrive ?? 1) * 9.5492966
      : 0;
    const downCheckRpm = Math.max(rpm, groundRpm);
    const wantDown =
      !wantUp &&
      gear > (speed > AUTO_FIRST_MPS ? 2 : 1) &&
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
      for (const [ch, name] of [["shiftUp", "ShiftUp"], ["shiftDown", "ShiftDown"], ["page", "Page"]]) {
        const label = $("bind" + name), btn = $("map" + name);
        const c = this.cal?.[ch];
        if (label) {
          label.textContent = c
            ? `${c.id.replace("WebHID ", "").slice(0, 22)} · r${c.reportId} b${c.byte}.${c.bit}`
            : "Not set";
        }
        if (btn) btn.textContent = c ? "Change" : "Set";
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
          if (this.gearAuto && ch !== "page") this.setGearMode(false, `${name.toLowerCase()} mapped, so you shift now`);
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
    wire("mapPage", "page", "DISPLAY PAGE");
  }

  /** Register a function returning gamepad-shaped objects — WebHID-backed
   *  devices that Chrome's Gamepad API hides (once WebHID-opened) or simply
   *  never delivers data for (known with some Fanatec bases/pedals). */
  setVirtualPads(fn) {
    this.virtualPadsFn = fn;
  }

  _disconnectPad(pad) {
    if (!pad) return;
    resetPadTrackers(pad);
    this.onlineControls?.disconnectPad(pad);
    if (this._sampleOut.source === "gamepad" && samePad(this._lastPad, pad)) this._dropStick();
  }

  _refreshPads() {
    const out = this._pads;
    const native = navigator.getGamepads?.();
    const virt = this.virtualPadsFn?.();
    // Also catch a missing slot without an event. Snapshot objects can
    // change every frame, even while a real half-press reads exactly zero.
    for (let i = 0; i < out.length; i++) {
      if (!stillConnected(native, out[i]) && !stillConnected(virt, out[i])) this._disconnectPad(out[i]);
    }
    out.length = 0;
    if (native) {
      for (let i = 0; i < native.length; i++) {
        const g = native[i];
        if (g && g.connected) out.push(g);
      }
    }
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
    const pads = this._refreshPads();
    if (this.onlineControls) this.onlineControls.observePads(pads, this.hidShifts(true));
    // Paused offline sessions have no driving ticks. A neutral report
    // on the pause page still releases a previously refused paddle.
    else if (this.drivenAt === -Infinity && (this._padRefusals.size || this._wheelRefusal)) this.readShiftBits(pads);
    return pads;
  }

  // The 40 Hz controls timer can wake between two render frames. Take
  // one current snapshot for that wake, including released or unplugged
  // devices. The next paint still owns its usual begin/endFrame window.
  observeOnlineHardware() {
    this.onlineControls?.observePads(this._refreshPads(), this.hidShifts(true));
  }

  // The confirmed online command is limited to full lock and can be old.
  // The local damper and end stop use this frame's physical travel.
  onlineRimSteer() {
    if (!this.onlineControls || !this.rimActive || !this._framePadsReady || this.kbAssist.keyboardOnly) return null;
    return rimDemand(this.readChannel("steer", true, this._pads), this.steerSettings);
  }

  setOnlineDriving(enabled) {
    this.rimActive = false;
    this.onlineControls = enabled ? new OnlineControls(this._touch) : null;
    this.queuedBrake = enabled ? new QueuedKeyBrake() : null;
  }

  sampleOnline(dt, state, at, latest) {
    const clock = this.onlineControls;
    if (!clock) return this.sample(dt, state, at);
    this._liveTouch = this._touch;
    this._touch = clock.sample(at, latest);
    this._deferPedals = true;
    try {
      const out = this.sample(dt, state, at, clock.pads);
      const pressed = out.source === "keyboard" && this.levels.get("keyboard") === "pro" &&
        this.stockSetup && this.simHandle?.wet === false && !this.gearAuto && !out.onlineAids &&
        !this.kFine && !out.handbrake && this.bindings.pressed(this.keys, "brake");
      const limit = this.queuedBrake.limit(dt, state, pressed, this.sim()?.brakeFront?.() ?? 0);
      // Start the usual release ramp at the pressure actually committed.
      if (pressed && out.brake > limit) this.kBrake = this.kBrakeDemand = out.brake = limit;
      return out;
    } finally {
      this._deferPedals = false;
      this._touch = this._liveTouch;
      this._liveTouch = null;
    }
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
        return `${std.id.slice(0, 38)} (${mode}) — ${this.bindings.padLegend()}`;
      }
      if (boundIds.length) {
        return `rig: 0/${boundIds.length} bound device(s) present`;
      }
    }
    return !keyboardOnly && pads.length
      ? `keyboard (${pads.length} device(s) seen, set them up in Controls)`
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
    this.onCalDone?.("Both stops saved. Centre the wheel and check the steering bar.");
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
  readChannel(ch, signed, pads, preview = null) {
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
    if (ch === "brake") {
      if (preview) { preview.travel = unit(n); preview.binding = c; }
      return brakeDemand(n, s, c);
    }
    let lo = 0;
    let hi = 1;
    if (ch === "throttle") {
      lo = s.throttleStart ?? 0;
      hi = s.throttleEnd ?? 1;
    } else if (ch === "handbrake") {
      lo = s.handbrakeStart ?? 0;
      hi = s.handbrakeEnd ?? 1;
    }
    if (Number.isFinite(c.min) && c.min >= 0 && c.min <= 0.25) lo = c.min;
    if (Number.isFinite(c.max) && c.max >= 0.5 && c.max <= 1 && c.max >= lo + 0.05) hi = c.max;
    const raw = (lo > 0 || hi < 1) ? (n - lo) / (hi - lo) : n;
    return Math.max(0, Math.min(1, raw));
  }

  /** Share of the lock that a held key reaches: where the front tyres grip most. */
  speedSteerCap(speedMps) {
    const { enabled, speedSteer } = this._keyAids;
    if (!enabled || !(speedSteer || this._touch.buttons)) return 1;
    return Math.min(1, steeringAt(Math.max(0, finite(speedMps)), !!this.sim()?.wet));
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

  /** Share of the lock for a stick or thumb pushed `mag` (0..1) of the way. */
  padSteerShare(mag, speedMps, aids = this.padAssist) {
    if (aids?.enabled && aids.speedSteer) {
      // Full stick is a touch more than the tyres can use: the driver feels
      // the limit, and the finer part of the travel lies below it.
      return stickCurve(mag) * stickLimit(Math.max(0, finite(speedMps)), !!this.sim()?.wet, aids.soft);
    }
    const speedNorm = Math.max(0, Math.min(1, (speedMps - 12) / 58));
    const low = 0.72 * mag + 0.28 * mag * mag;
    const high = 0.25 * mag + 0.35 * mag * mag + 0.40 * mag * mag * mag;
    return (low + (high - low) * speedNorm) * this.padSpeedSteerScale(speedMps);
  }

  readLiveTelemetry(simState = null, out = this._liveOut) {
    return this.guard.read(this.sim(), simState, out);
  }

  /** Shape digital keyboard steering/throttle/brake BEFORE quantize() so
   *  replays stay 100% canonical while preventing abrupt tire snap-slip.
   *  Kernel convention (+Y yaw): +1 = full LEFT, -1 = full RIGHT. */
  sampleKeyboard(dtSec, simState = null, sharedRig = false) {
    const b = this.bindings, keys = this.keys;
    const touch = this._touch;
    const leftHeld = b.pressed(keys, "steerLeft") || touch.left;
    const rightHeld = b.pressed(keys, "steerRight") || touch.right;
    const reversing = !!simState && this.simGear() === 0;
    const thHeld = b.pressed(keys, "gas") || touch.gas || (touch.buttons && touch.autoGas && !reversing && simState?.tick > 0);
    const brPressed = b.pressed(keys, "brake") || touch.stop;
    const hbHeld = b.pressed(keys, "handbrake");

    const tel = this.readLiveTelemetry(simState);
    const wet = !!this.sim()?.wet;
    const { enabled, stability, traction, abs, soft } = this._keyAids, { response } = this.kbAssist;
    const use = this.cornerUse = cornerUse(tel, wet);
    const fine = b.pressed(keys, "fine");
    this.kFine = fine;
    const travel = fine ? 0.5 : 1;
    const dir = Number(leftHeld) - Number(rightHeld);
    // Slew in fractions of the *available* steering range. Short taps then
    // stay precise even at high speed, while a sustained press reaches lock.
    // Cross center quickly but never carry that rate into the opposite turn.
    // Speed-scale return-to-center (5 -> 8.2/s) for crisp high-speed recovery.
    const steps = this._deferPedals && dtSec === 1 / 40 ? STEER_TICKS : 1;
    const dt = dtSec / steps;
    const calm = 1 - 0.3 * unit((tel.speed - 30) / 40);
    const rate = dir ? 2.9 * response * calm * (fine ? 0.55 : 1) : 5 + 3.2 * unit((tel.speed - 15) / 55);
    let u = this.kSteer, sum = 0;
    for (let i = 0; i < steps; i++) {
      if (dir * u < 0) u = moveToward(u, 0, 9 * dt);
      else {
        const microBoost = dir && Math.abs(u) < 0.18 ? 1.04 : 1.0;
        u = moveToward(u, dir * travel, rate * microBoost * dt);
      }
      sum += u * (0.42 + 0.58 * Math.abs(u));
    }
    this.kSteer = u;
    let steer = sum / steps * this.speedSteerCap(tel.speed);
    const frontGrip = finite(tel.frontGrip) || 1;
    const rearGrip = finite(tel.rearGrip) || 1;
    if (enabled && stability && tel.speed > 5 && !hbHeld) {
      steer = this.kbStability.apply(steer, tel, dtSec, wet, soft ? 0.55 : 1);
    } else {
      this.kbStability.reset();
    }

    // Brake wins a key overlap. Integrate the pedal at the requested rate
    // until measured wheel slip calls for a hold or release. This avoids the
    // old fixed ABS floor, which could keep wet tires locked indefinitely.
    const help = this._helpBrake(this._keyAids, simState, brPressed ? 1 : 0);
    const brHeld = brPressed || help.brake > 0;
    const gas = thHeld && !brHeld;
    // Local keyboard only. Both pedal stops come from the driver, independent
    // of current load, speed, slip and cornering. Keep the same steering curve.
    const direct = this.kbAssist.proPedals && !touch.buttons && !sharedRig && !this.onlineControls && this.canUseProPedals;
    const demand = direct ? (fine ? this.kbAssist.fineGas : 1)
      : reversing && enabled && traction ? reverseButtonGas(tel.speed, wet) * travel
      : fine ? this.getLaunchThrottleTarget(tel.speed) : 1;
    const gasTarget = gas ? Math.min(help.gas, demand) : 0;
    // A key has no in-between, so without ABS it stops where the tyres brake best on a
    // straight, less as the downforce goes. In a corner that locks a wheel: tap it.
    // Online commits several 25 ms commands ahead. A load dip seen now can
    // be over by the time that brake is applied, so start from its speed table.
    const best = !direct && brHeld && !(enabled && abs)
      ? brakeReference(tel.speed, wet, this.brakeBias, this._deferPedals ? null : this.sim(), this.sim()?.brakeFront?.() ?? 0)
      : 1;
    const press = !brPressed ? 0 : direct ? (fine ? this.kbAssist.fineBrake : 1)
      : travel * (enabled && abs ? 1 : tel.speed > 2.5 ? Math.min(1, 0.98 * best) : 1);
    this.brakePedal = press; // Driver movement before instructor pressure, cornering allowance and ABS.
    const brakeTarget = Math.max(press, help.brake) * (enabled && abs && !this._deferPedals ? pedalShare(use) : 1);
    // Below 4% slip, let the pedals take up normally. Throttle watches the
    // highest-spin rear tire; braking uses quadratic load-weighted front slip
    // plus friction-circle & rear-lock stability modulation so trail-braking
    // maintains threshold pressure instead of collapsing on an unloaded inside tire.
    const rear = Math.max(0, tel.rearLon);
    const dRear = Math.max(0, rear - this.kPriorRear);
    // On a straight the gas comes at once; in a corner a key takes the time a foot would.
    const gasRise = direct ? BUTTON_GAS : 3.6 - 1.8 * unit((use - 0.35) / 0.3);
    let gasStep = gasRise * dtSec;
    let tcRelease = 12;
    const hold = soft ? LOOSE_KEY : TIGHT;
    if (enabled && traction && gas && !hbHeld) {
      const tcTarget = (wet ? 0.080 : 0.095) * hold.slip * (0.65 + 0.35 * rearGrip) * rearHeat(this.sim()) * (1 - 0.35 * hold.turn * use);
      const error = tcTarget - tel.rearLon;
      gasStep = Math.min(gasStep, error * 65 * dtSec - 13.0 * hold.rise * dRear);
      if (tel.speed > 5) gasStep = Math.min(gasStep, ((wet ? 0.075 : 0.092) + hold.angle + rearRoom(tel.speed) - Math.abs(tel.rearSlip)) * 75 * dtSec);
      // Away from a standstill, as on a pad (pedal-guard.js): slip is a large number there for a small thing. Not in a room.
      if (!this._deferPedals && tel.speed < 3) gasStep = Math.max(gasStep, this.kThrottle < (wet ? 0.25 : 0.55) || tel.rearLon < 0.5 * tcTarget ? gasRise * dtSec : 0);
      if (error < 0 || dRear > 0.004) tcRelease = 48 * hold.fall;
    }
    this.kPriorRear = afterShift(rear, this.kPriorRear, dtSec);
    this.kThrottleDemand = pedalStep(this.kThrottleDemand, gasTarget, gasRise, 12, dtSec);
    const nextGas = pedalStep(this.kThrottle, gasTarget, gasRise, 12, dtSec);
    this.kThrottle = limitPedal(this.kThrottle, nextGas, gasStep, tcRelease, dtSec);
    this.kTcEnv = gas && this.kThrottleDemand ? this.kThrottle / this.kThrottleDemand : 1;

    const brakeRise = direct ? BUTTON_BRAKE : 11.5;
    const baseTarget = (wet ? 0.070 : 0.087) * hold.lock * (0.65 + 0.35 * frontGrip);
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
        // A wet tyre lets go sooner: come up to the limit with less swing.
        brakeStep = Math.min(brakeRise * dtSec, (3.2 + err * (wet ? 55 : 95)) * dtSec - (wet ? 8 : 5.5) * hold.unlock * Math.max(0, dFront));
      } else {
        brakeStep = Math.max(-14.5 * hold.unlock * dtSec, err * 65 * dtSec - 2.8 * hold.unlock * dFront);
        absRelease = 16;
      }
    } else if (!direct && brHeld && tel.speed > 2.5) {
      // Two-stage progressive pedal for ABS OFF: crisp initial bite up to the
      // knee, then slower modulation so keyboard drivers can tap 60-85% threshold.
      const knee = 0.85 * best;
      const slowRise = wet ? 1.1 : 1.6;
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
    const brakeRelease = !direct && absKSteer > 0.25
      ? (14 - 6.5 * Math.min(1, (absKSteer - 0.25) / 0.08))
      : 14;
    this.kBrakeDemand = pedalStep(this.kBrakeDemand, brakeTarget, brakeRiseRate, brakeRelease, dtSec);
    const nextBrake = pedalStep(this.kBrake, brakeTarget, brakeRiseRate, brakeRelease, dtSec);
    let brakeVal = limitPedal(this.kBrake, nextBrake, brakeStep, absRelease, dtSec);
    if (absActive && effLock < 0.26) {
      const floor = Math.min(nextBrake, brakeTarget, this.kBrake + brakeRise * dtSec, wet ? 0.10 : 0.15);
      brakeVal = Math.max(brakeVal, floor);
    }
    if (absActive && !this._deferPedals) {
      this.keyBrakeFeedback.observe(this.kBrake,Math.min(nextBrake,brakeTarget),brakeVal,
        brakeStep,effLock>tel.frontLock,dtSec,press);
    } else this.keyBrakeFeedback.off();
    this.brakeFeedback=this.keyBrakeFeedback;
    this.kBrake = brakeVal;
    this.kAbsEnv = brHeld && this.kBrakeDemand ? this.kBrake / this.kBrakeDemand : 1;

    const kbOut = this._kbOut;
    kbOut.steer = steer;
    kbOut.throttle = this.kThrottle;
    kbOut.brake = this.kBrake;
    kbOut.handbrake = hbHeld;
    kbOut.onlineAids = 0;
    // Commit driver demand after the key ramps. Shared feedback must
    // see current slip on the tick the command takes effect.
    if (this._deferPedals && enabled) {
      if (traction && !hbHeld) { kbOut.throttle = this.kThrottleDemand; kbOut.onlineAids |= TC; }
      if (abs) { kbOut.brake = this.kBrakeDemand; kbOut.onlineAids |= ABS; }
    }
    return kbOut;
  }

  _hasKbDrive() {
    const b = this.bindings, keys = this.keys, t = this._touch;
    return t.left || t.right || t.gas || t.stop || keys.size > 0 && (
      b.pressed(keys, "gas") || b.pressed(keys, "brake") || b.pressed(keys, "steerLeft") ||
      b.pressed(keys, "steerRight") || b.pressed(keys, "handbrake")
    );
  }

  /** The stick, the triggers or the thumbs of a player, with that device's help.
   *  `ax` -1 left .. +1 right after its quiet zone. `gasRate`, `brakeRate`: how
   *  fast a pedal without travel moves, 0 for a real one. Writes padSteer, padThrottle
   *  and padBrake. */
  _shapeStick(ax, gasIn, brakeIn, handbrake, gasRate, brakeRate, aids, dt, simState, tel) {
    const s = this.steerSettings;
    const speed = tel ? Math.max(0, finite(tel.speed)) : 0;
    const rearSlip = tel ? finite(tel.rearSlip) : 0;
    const wet = !!this.sim()?.wet;
    const helped = Boolean(aids?.enabled) && Boolean(tel);
    const pushed = -ax || 0;
    const scale = s.sensitivity * (s.invert ? -1 : 1);
    const capped = helped && aids.speedSteer;
    const lock = capped ? stickLimit(speed, wet, aids.soft) : this.padSpeedSteerScale(speed);
    const intent = Math.sign(pushed) * scale * stickCurve(Math.abs(pushed));
    const target = capped
      ? bounded(Math.sign(pushed) * scale * (stickCurve(Math.abs(pushed)) * lock), 1)
      : shapeSteer(Math.sign(pushed) * this.padSteerShare(Math.abs(pushed), speed, null) / lock, s.sensitivity, s.invert) * lock;
    const steps = this._deferPedals && dt === 1 / 40 ? STEER_TICKS : 1;
    const steer = advanceStick(this, target, lock, capped, speed, rearSlip, dt, steps);

    // Rest-drift suppression (< 1%) keeps a worn trigger from dragging the brake
    // down the straights, and leaves 0.50 at exactly 0.50.
    const gasRaw = gasIn < 0.01 ? 0 : gasIn;
    let gas = s.throttleStart > 0 || s.throttleEnd < 1 ? unit((gasRaw - s.throttleStart) / (s.throttleEnd - s.throttleStart)) : gasRaw;
    let brake = brakeDemand(brakeIn, s);
    if (simState === null) {
      this.setupBrake.travel = unit(brakeIn);
      this.setupBrake.binding = null;
    }
    // Low gears soften throttle only while driving.
    const driving = simState !== null && (simState !== undefined || this.sim() !== null);
    if (driving && gasRate === BUTTON_GAS && helped && aids.traction && this.simGear() === 0)
      gas = Math.min(gas, reverseButtonGas(speed, wet));
    if (driving && gasRate !== BUTTON_GAS && gas > 0 && gas < 1) {
      const gear = this.simGear() ?? (Number.isFinite(simState?.gear) ? simState.gear : null);
      if (gear !== null && gear >= 1 && gear <= 2) gas = 0.55 * gas + 0.45 * gas * gas;
    }
    if (simState !== null) {
      if (gasRate) gas = pedalStep(this.padThrottle, gas, gasRate, 14, dt);
      if (brakeRate) brake = pedalStep(this.padBrake, brake, brakeRate, 16, dt);
    }
    this.padThrottle = gas;
    this.padBrake = brake;
    this.brakePedal = brake;
    if (helped && !handbrake) {
      const help = this._helpBrake(aids, simState, brake);
      gas = Math.min(gas, help.gas);
      brake = Math.max(brake, help.brake);
    }
    const use = this.cornerUse = tel ? cornerUse(tel, wet) : 0;
    const guard = this.guard;
    if (helped && aids.stability && speed > 6 && !handbrake) this.stickSteer = this.padStability.apply(steer, tel, dt, wet, aids.soft ? 0.55 : 1);
    else {
      this.stickSteer = steer;
      this.padStability.reset();
    }
    if (this._deferPedals && helped) {
      this.stickGas = gas;
      this.stickBrake = brake;
      this._sampleOut.onlineAids = (aids.abs ? ABS : 0) | (aids.traction && !handbrake ? TC : 0);
      if (capped && aids.stability && !handbrake) {
        this._sampleOut.onlineAids |= aids.soft ? STEER_SOFT : STEER_FULL;
        this._sampleOut.onlineSteer = intent / MAX_STICK_GAIN;
      }
      return;
    }
    if (helped && aids.traction && !handbrake) this.stickGas = guard.limitGas(gas, tel, wet, dt, use, rearHeat(this.sim()), aids.soft ? LOOSE : TIGHT);
    else {
      this.stickGas = gas;
      guard.gas = gas;
      guard.gasShare = 1;
    }
    if (helped && aids.abs && speed > 2.5) {
      this.stickBrake = guard.limitBrake(brake, tel, wet, dt, use, aids.soft ? LOOSE : TIGHT);
      this.brakeFeedback=guard.feedback;
    }
    else {
      this.stickBrake = brake;
      guard.feedback.off();
      guard.brake = brake;
      guard.brakeShare = 1;
    }
  }

  /** A stick, trigger or handbrake of a controller is in use. */
  _padMoves(pads, except = null) {
    const pad = pads.length ? this._findStandardPad(pads) : null;
    if (!pad || except?.includes(pad.id)) return false;
    const np = readNormalizedPad(pad, this._normPad), b = this.bindings;
    return Math.abs(this._stickX(np)) > 0.12 || b.padValue(np, "gas") > 0.05 || b.padValue(np, "brake") > 0.05 || b.padPressed(np, "handbrake");
  }

  _dropKeyboard() {
    this.kbOwned = false;
    this.kSteer = this.kThrottle = this.kBrake = 0;
    this.kThrottleDemand = this.kBrakeDemand = 0;
    this.kTcEnv = this.kAbsEnv = 1;
    this.kbStability.reset();
    this.keyBrakeFeedback.off();
  }
  _dropStick(fromCentre = false) {
    this.padSteer = this.padThrottle = this.padBrake = 0;
    this.padSteerActive = fromCentre;
    this.padStability.reset();
    this.guard.reset();
  }

  /** Latest sample as floats: steer -1..1 (+1 = LEFT, -1 = RIGHT), throttle/brake
   *  0..1, plus the momentary shift buttons (quantize() packs them into flags). */
  sample(dtSec = 1 / 60, simState = undefined, tickEndMs = Infinity, scheduledPads = null) {
    let keyShifts = 0;
    while (this.pendingKeys?.length && this.pendingKeys[0].at <= tickEndMs) {
      const {code, down} = this.pendingKeys.shift();
      if (down) {
        this.keys.add(code);
        if (this.bindings.keys.shiftDown.includes(code)) keyShifts |= FLAG_SHIFT_DOWN;
        if (this.bindings.keys.shiftUp.includes(code)) keyShifts |= FLAG_SHIFT_UP;
      } else this.keys.delete(code);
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
    const pads = keyboardOnly ? EMPTY_PADS : scheduledPads ?? this.gamepads();
    this.kFine = false;
    const s = this.steerSettings;
    const out = this._sampleOut;
    out.onlineAids = 0;
    out.onlineSteer = 0;
    this.brakeFeedback=null;
    this.brakePedal=undefined;
    const preview = simState === null ? this.setupBrake : null;
    if (preview) { preview.travel = 0; preview.binding = null; }
    this.rimActive = false;
    const hasKbDrive = this._hasKbDrive(), touch = this._touch;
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
        const rawBrake = this.readChannel("brake", false, pads, preview);
        const rawHb = this.readChannel("handbrake", false, pads);
        const rigConnected =
          rawSteer !== null || rawThrottle !== null || rawBrake !== null || rawHb !== null;
        if (rigConnected) {
          const unclampedRigSteer = rimDemand(rawSteer, s);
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
            separatePadActive = this._padMoves(pads, boundIds);
          }
          if (rigActive || (!kbMoving && !this.kbOwned && !separatePadActive)) {
            if (rigActive) {
              this.kbOwned = false;
              this.padSteer = this.padThrottle = this.padBrake = 0;
              this.padSteerActive = false;
              this.padStability.reset();
              if (!this.wheelAssist.traction && !this.wheelAssist.abs) this.guard.reset();
              if (rawSteer !== null) {
                this.kSteer = 0;
                this.kbStability.reset();
              }
              if (rawThrottle !== null) this.kThrottle = this.kThrottleDemand = 0;
              if (rawBrake !== null) this.kBrake = this.kBrakeDemand = 0;
            } else if (this.padSteerActive && out.device !== "rig") {
              // The idle rig now owns the command. Leaving the old stick
              // ramps frozen here could reapply a released pedal or turn.
              // Restart steering progressively from the observed centre.
              this._dropStick(true);
            }
            const kb = (rawSteer === null || rawThrottle === null || rawBrake === null)
              ? (telRead = true, this.sampleKeyboard(dtSec, simState, true))
              : null;
            let rigTs = 0;
            for (let i = 0; i < boundIds.length; i++) {
              const ts = finite(this.padById(boundIds[i], pads)?.timestamp);
              if (ts > rigTs) rigTs = ts;
            }
            // Match rim degrees on high-rotation bases. Shorter ranges scale
            // to full car lock, so tight turns remain accessible.
            this.rimActive = rigSteer !== null;
            out.steer = rigSteer !== null ? rigSteer : kb.steer;
            out.rawSteer = unclampedRigSteer !== null ? unclampedRigSteer : out.steer;
            out.throttle = rigThrottle !== null ? rigThrottle : kb.throttle;
            out.brake = rigBrake !== null ? rigBrake : kb.brake;
            if(rigBrake!==null)this.brakePedal=rigBrake;
            if(rigBrake!==null)this.brakeFeedback=null;
            // A rim may share the keyboard's pedals, or just one of them.
            if (rigBrake === null) out.onlineAids |= kb.onlineAids & ABS;
            // Only the current accelerator can light TC. Clear any old pad
            // indication before the rig calculates its own share below.
            this.guard.gasShare = 1;
            if (rigThrottle === null) out.onlineAids |= kb.onlineAids & TC;
            else this.kTcEnv = 1;
            out.handbrake = rigHb || this.bindings.pressed(this.keys, "handbrake");
            // Pedal help only: the front wheels stay where the driver's hands are.
            const wheel = this.wheelAssist;
            if ((wheel.traction || wheel.abs) && simState !== null && (rigThrottle !== null || rigBrake !== null)) {
              if (!telRead) { this.readLiveTelemetry(simState); telRead = true; }
              const tel = this._liveOut, wet = !!this.sim()?.wet, use = this.cornerUse = cornerUse(tel, wet);
              const help = this._helpBrake(wheel, simState, rigBrake ?? 0);
              if (wheel.traction && rigThrottle !== null && !out.handbrake) {
                const demand = Math.min(rigThrottle, help.gas);
                if (this._deferPedals) { out.throttle = demand; out.onlineAids |= TC; }
                else out.throttle = this.guard.limitGas(demand, tel, wet, dtSec, use, rearHeat(this.sim()), wheel.soft ? LOOSE : TIGHT);
              }
              if (wheel.abs && rigBrake !== null && (this._deferPedals || tel.speed > 2.5)) {
                const demand = Math.max(rigBrake, help.brake);
                if (this._deferPedals) { out.brake = demand; out.onlineAids |= ABS; }
                else {
                  out.brake = this.guard.limitBrake(demand, tel, wet, dtSec, use, wheel.soft ? LOOSE : TIGHT);
                  this.brakeFeedback=this.guard.feedback;
                }
              }
            }
            out.source = rawSteer !== null || rawThrottle !== null || rawBrake !== null ? "analog" : "keyboard";
            out.padTs = rigTs;
            out.device = "rig";
            sampled = true;
          }
        }
      }
    }
    // Thumbs on the screen: the same shaping as a stick.
    if (touch.live && !touch.steer && !touch.throttle && !touch.brake && this._padMoves(pads)) this.releaseTouch();
    if (!sampled && touch.live && !hasKbDrive) {
      this._dropKeyboard();
      const tel = simState === null ? null : (telRead = true, this.readLiveTelemetry(simState));
      const autoGas = touch.autoGas && this.simGear() !== 0;
      const gas = autoGas ? this._gasForThumb(simState) : unit(touch.throttle);
      this._shapeStick(finite(touch.steer), gas, unit(touch.brake), touch.handbrake, autoGas ? BUTTON_GAS : THUMB_PEDAL, THUMB_PEDAL, this.touchAssist, dtSec, simState, tel);
      this.padSteerActive = true;
      out.steer = out.rawSteer = this.stickSteer;
      out.throttle = this.stickGas;
      out.brake = this.stickBrake;
      out.handbrake = touch.handbrake;
      out.source = "touch";
      out.padTs = touch.at;
      out.device = "touch";
      sampled = true;
    }
    // Zero-config handheld controllers: W3C "standard" pads (Xbox, PS5 DualSense,
    // PS4 DualShock 4, Switch Pro, Steam Input) AND auto-normalized raw DirectInput /
    // Linux evdev pads (Firefox DualSense, Logitech F310 D-mode, generic USB pads).
    // W3C / DirectInput axes[0] reports left = -1, right = +1 → negate for kernel (+1 = LEFT).
    // An idle connected gamepad never hijacks active or coasting keyboard driving.
    if (!sampled) {
      const std = this._findStandardPad(pads);
      if (std) {
        const np = readNormalizedPad(std, this._normPad), b = this.bindings;
        const d = s.deadZone > 0 ? s.deadZone : 0.08;
        const ax = this._stickX(np);
        const dz = Math.abs(ax) < d ? 0 : (ax - Math.sign(ax) * d) / (1 - d);
        const gas = b.padValue(np, "gas"), brake = b.padValue(np, "brake"), padHb = b.padPressed(np, "handbrake");
        const active = Math.abs(dz * s.sensitivity) > 0.03 || gas > 0.03 || brake > 0.03 || padHb;
        if (active || (!kbMoving && !this.kbOwned)) {
          if (active) this._dropKeyboard();
          const tel = simState === null ? null : (telRead = true, this.readLiveTelemetry(simState));
          this._shapeStick(dz, gas, brake, padHb, b.padIsDigital(np, "gas") ? BUTTON_GAS : 0, b.padIsDigital(np, "brake") ? BUTTON_BRAKE : 0, this.padAssist, dtSec, simState, tel);
          this.padSteerActive = true;
          out.steer = out.rawSteer = this.stickSteer;
          out.throttle = this.stickGas;
          out.brake = this.stickBrake;
          out.handbrake = padHb;
          out.source = "gamepad";
          out.padTs = finite(std.timestamp);
          out.device = "gamepad";
          this._lastPad = std;
          sampled = true;
        }
      }
    }
    if (!sampled) {
      // A connected but idle rig may have yielded to the keyboard.
      if (preview) { preview.travel = 0; preview.binding = null; }
      // Keyboard: speed-sensitive progressive steering + optional TC/ABS/stability.
      if (hasKbDrive) this.kbOwned = true;
      this._dropStick();
      const kb = this.sampleKeyboard(dtSec, simState);
      telRead = true;
      out.steer = kb.steer;
      out.rawSteer = kb.steer;
      out.throttle = kb.throttle;
      out.brake = kb.brake;
      out.handbrake = kb.handbrake;
      out.onlineAids = kb.onlineAids;
      out.source = out.device = touch.buttons ? "touch" : "keyboard";
      out.padTs = 0;
    }
    // Shift bits are path-independent and evaluated AFTER active brake is sampled
    // so auto-gearbox braking downshifts work identically on wheel, pad, and keyboard.
    const autoTel = simState === null
      ? null
      : (telRead ? this._liveOut : this.readLiveTelemetry(simState));
    const autoRearLon = autoTel ? autoTel.rearLon : 0;
    const autoSpeed = autoTel ? autoTel.speed : 0;
    let manual = this.readShiftBits(pads) | keyShifts;
    const tap = touch.shiftTap;
    if (tap && tap !== this.lastShiftTap) {
      this.lastShiftTap = tap;
      if (performance.now() - tap.at < 200) manual |= tap.bits;
    }
    let shiftBits = manual | this.autoShiftBits(dtSec, out.brake, autoRearLon, autoSpeed);
    if (!(manual & FLAG_SHIFT_DOWN)) this.blockReverse = false;
    if (!(manual & FLAG_SHIFT_UP)) this.blockFirst = false;
    if (shiftBits && simState) {
      // Don't carry a paddle across a direction change. A refused
      // request must be released before it can be made again at rest.
      const gear = this.simGear(), ready = canChangeDirection(gear, autoSpeed, out.throttle);
      const unsafe = !ready || (manual & SHIFT_MASK) === SHIFT_MASK;
      if ((manual & FLAG_SHIFT_DOWN) && (unsafe || gear !== 1 || (this._stillHeld & FLAG_SHIFT_DOWN))) this.blockReverse = true;
      if ((manual & FLAG_SHIFT_UP) && (unsafe || gear !== 0 || (this._stillHeld & FLAG_SHIFT_UP))) this.blockFirst = true;
      const blocked = (this.blockReverse ? FLAG_SHIFT_DOWN : 0) | (this.blockFirst ? FLAG_SHIFT_UP : 0);
      if (this._padBits & blocked) {
        this._shiftPad.refused = this._padBits & blocked;
        this._padRefusals.set(this._shiftPad.key, this._shiftPad);
      }
      this._wheelRefusal |= this._wheelBits & blocked;
      if (gear === 1 && (this.blockReverse || !(manual & FLAG_SHIFT_DOWN))) shiftBits &= ~FLAG_SHIFT_DOWN;
      if (gear === 0 && (this.blockFirst || !(manual & FLAG_SHIFT_UP))) shiftBits &= ~FLAG_SHIFT_UP;
    }
    out.shiftUp = (shiftBits & FLAG_SHIFT_UP) !== 0;
    out.shiftDown = (shiftBits & FLAG_SHIFT_DOWN) !== 0;
    this._wingAndBattery(out, pads, autoSpeed, autoRearLon);
    const source = out.source;
    if (sampled || hasKbDrive) this._drivenBy(source === "gamepad" ? "pad" : source === "touch" ? "touch" : source === "analog" ? "wheel" : "keyboard");
    if (simState) {
      this.drivenAt = performance.now();
      if (out.source === "touch" && !this.touch.wantAwake) this.touch.awake(true);
      this.carSignals.step(simState, this.sim(), out.brake, this.drivenAt);
    }
    if (autoTel && simState?.tick !== undefined && this.spins.update(autoTel.rearSlip, autoSpeed, finite(simState.lapProgress), simState.tick, dtSec)) this._offerHelp();
    return out;
  }

  /** "Automatic gas": full gas once the car may go, none under the brake, and a
   *  lift where a thumb at its stop asks for more than the tyres have. */
  _gasForThumb(simState) {
    const { brake, steer } = this._touch;
    if (brake > 0 || !(simState?.tick > 0)) return 0;
    return 1 - 0.65 * unit((Math.abs(finite(steer)) - 0.6) / 0.4) * unit((this.cornerUse - 0.6) / 0.3);
  }

  _stickX(np) { return finite(this.bindings.padValue(np, "steerRight") - this.bindings.padValue(np, "steerLeft")); }

  /** One press opens the wing until the driver brakes, lifts or presses again, so
   *  that nobody has to hold two buttons on a straight. The battery pushes while
   *  its button is held. On Easy both also work by themselves. */
  _wingAndBattery(out, pads, speed, rearSpin) {
    const b = this.bindings, touch = this._touch;
    let wing = b.pressed(this.keys, "drs") || touch.drs, push = b.pressed(this.keys, "boost") || touch.boost;
    const std = pads.length ? this._findStandardPad(pads) : null;
    if (std) {
      const np = readNormalizedPad(std, this._normPad);
      wing ||= b.padPressed(np, "drs");
      push ||= b.padPressed(np, "boost");
    }
    if (wing && !this.drsHeld) this.drsOn = !this.drsOn;
    this.drsHeld = wing;
    if (out.brake > 0.02 || out.throttle < 0.2) this.drsOn = false;
    out.drs = this.drsOn;
    out.boost = push;
    const source = out.source;
    const aids = source === "gamepad" ? this.padAssist : source === "touch" ? this.touchAssist : source === "analog" ? this.wheelAssist : this.kbAssist;
    if (!aids.enabled || !aids.deploy) return;
    const d = this._deploy;
    d.speed = speed;
    d.throttle = out.throttle;
    d.brake = out.brake;
    d.steer = out.steer;
    d.energy = this.sim()?.energy?.() ?? 0;
    d.slip = rearSpin;
    d.car2 = ((this.sim()?.features?.() ?? 0) & FEATURE_CAR2) !== 0;
    const flags = autoDeploy(d);
    if (flags & FLAG_DRS) out.drs = true;
    if (flags & FLAG_BOOST) out.boost = true;
  }

  _drivenBy(device) {
    if (device === this.lastDevice) return;
    if (this.lastDevice) {
      this.dismissHelp?.();
      this.spins.reset();
    }
    this.lastDevice = device;
    this.touch.follow(device);
    if (device === "pad") this.bindings.useFamily(this.activeHandheldPad());
    this.levelButtons?.show();
    this.bindings.fillHints();
    this.onDevice?.(device);
  }

  /** Two spins in one lap: ask once, ever, whether more help is welcome. */
  _offerHelp() {
    if (this.level !== "normal" || this.aidsFor(this.device).brakes || this.levels.offered || !this.onOffer) return;
    if (this.canOfferHelp && !this.canOfferHelp()) return;
    if (this.onOffer("easy", this.device) !== null) this.levels.offered = true;
  }

  setSteerSettings(patch) {
    this.steerSettings = sanitizeSteerSettings({ ...this.steerSettings, ...patch }, this.steerSettings);
    storageSet(STEER_KEY, JSON.stringify(this.steerSettings));
  }

  setKbAssist(patch) {
    const next = keyboardOptions({ ...this.kbAssist, ...patch });
    if (next.keyboardOnly !== this.kbAssist.keyboardOnly) this.releaseControls();
    this.kbAssist = next;
    if (AID_KEYS.some((key) => key in patch)) this.levels.set("keyboard", null);
    storageSet(KB_ASSIST_KEY, JSON.stringify(this.kbAssist));
  }

  setPadAssist(patch) {
    this.padAssist = padOptions({ ...this.padAssist, ...patch });
    this.guard.reset();
    this.padStability.reset();
    this.levels.set("pad", null);
    storageSet(PAD_ASSIST_KEY, JSON.stringify(this.padAssist));
  }

  clearCalibration() {
    this.calibrating = null;
    this.cal = null; // includes the shiftUp, shiftDown and page buttons
    storageRemove(CAL_KEY);
    this.refreshShiftUI?.();
  }
}

/** Quantize per CONTRACTS §2 — these integers are the canonical truth.
 *  flags: bit 0 = handbrake, bit 1 = shift up, bit 2 = shift down (held
 *  state; the kernel edge-detects, DRIVETRAIN §1), bit 3 = active aero, bit 4 =
 *  battery. */
export function quantize(raw, out = {}) {
  const steer = Number.isFinite(raw.steer) ? raw.steer : 0;
  const throttle = Number.isFinite(raw.throttle) ? raw.throttle : 0;
  const brake = Number.isFinite(raw.brake) ? raw.brake : 0;
  out.steer = Math.max(-32767, Math.min(32767, Math.round(steer * 32767)));
  out.throttle = Math.max(0, Math.min(65535, Math.round(throttle * 65535)));
  out.brake = Math.max(0, Math.min(65535, Math.round(brake * 65535)));
  out.flags = (raw.handbrake ? FLAG_HANDBRAKE : 0) | (raw.shiftUp ? FLAG_SHIFT_UP : 0) |
    (raw.shiftDown ? FLAG_SHIFT_DOWN : 0) | (raw.drs ? FLAG_DRS : 0) | (raw.boost ? FLAG_BOOST : 0);
  return out;
}

// Only private races can carry assist requests. Solo and ranked commands
// keep the kernel's five original flags.
export function quantizeOnline(raw) {
  const q = quantize(raw);
  q.flags |= raw.onlineAids & (ABS | TC | STEER_SOFT | STEER_FULL);
  if (q.flags & (STEER_SOFT | STEER_FULL)) q.steer = Math.round(32767 * bounded(finite(raw.onlineSteer), 1));
  return q;
}
