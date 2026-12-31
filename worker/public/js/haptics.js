// Physics-derived Dual-Rumble, Impulse Trigger & PS5 DualSense WebHID Haptics.
// Translates live 4-corner suspension shock velocity, front tire lockup / brake
// threshold (leftTrigger / L2 adaptive resistance + ABS kickback), rear traction
// slip / oversteer (rightTrigger / R2 traction tension), live driving engine-order
// thrum, asymmetric L/R kerb pulses, gear-shift thud, chassis impacts, and DualSense
// RGB lightbar telemetry into clean rate-limited actuator output. Read-only on
// simulation state; silently falls back or no-ops when unsupported.

import { roadContact, travelSlip } from "./wheel-contact.js";

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const finite = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const fade = (x, lo, hi) => {
  const a = clamp((x - lo) / (hi - lo));
  return a * a * (3 - 2 * a);
};

// Who can play a short signal right now. The phone is set by touch-controls.js
// ({ buzz(ms, nowMs) }), pad and wheel by the objects that own their motors.
export const receivers = { phone: null, pad: null, wheel: null };
export const usePhone = (p) => { receivers.phone = p; };

// Short signals for the hands. Each has its own rhythm, so that a driver knows
// without looking which one it was: motors, length of a beat, beats, and the
// shortest time before the same one may come again.
const SIGNALS = Object.freeze({
  lock: { strong: 0.52, weak: 0.18, ms: 55, beats: 1, phone: 22, gapMs: 700 },
  wing: { strong: 0, weak: 0.42, ms: 50, beats: 1, phone: 12, gapMs: 400 },
  empty: { strong: 0, weak: 0.36, ms: 50, beats: 2, phone: 12, gapMs: 3000 },
  limit: { strong: 0.48, weak: 0.3, ms: 90, beats: 2, phone: 40, gapMs: 1500 },
});
const SIGNAL_PAUSE_MS = 70;
const signalAt = { lock: -Infinity, wing: -Infinity, empty: -Infinity, limit: -Infinity };

/** Play "lock", "wing", "empty" or "limit" on whatever the driver holds. */
export function signal(name, nowMs = performance.now()) {
  const s = SIGNALS[name];
  if (!s || (nowMs >= signalAt[name] && nowMs - signalAt[name] < s.gapMs)) return false;
  signalAt[name] = nowMs;
  receivers.pad?.signal(name);
  receivers.wheel?.signal(name);
  receivers.phone?.buzz(s.phone, nowMs);
  return true;
}

// Compression speed of a wheel (m/s) that only kerbs and bad landings reach.
const KERB_SPEED = 0.6;

/** Watches the car once per physics tick and gives the signals: a front wheel
 *  stops turning under the brakes, the wing has opened, the battery is empty.
 *  A phone has no motor that could follow the road, so it also gets a tick for
 *  a kerb. The track limits are known to the game only: signal("limit"). */
export class CarSignals {
  constructor() {
    this.comp = new Float32Array(4);
    this.reset();
  }

  reset() {
    this.tick = -1;
    this.locked = this.open = this.charged = false;
  }

  step(state, sim, brake, nowMs) {
    const w = state?.wheels;
    if (!w || w.length < 4 || !(state.tick > 0)) return this.reset();
    const next = state.tick === this.tick + 1;
    this.tick = state.tick;
    const energy = sim?.energy?.() ?? 0, open = (sim?.drsOpen?.() ?? 0) > 0.5;
    let kerb = 0, slip = 0, flags;
    for (let i = 0; i < 4; ++i) {
      const c = finite(w[i].compression);
      const rate = next ? Math.abs(c - this.comp[i]) * 400 : 0;
      this.comp[i] = c;
      const ratio = i < 2 ? travelSlip(state, w[i]) : 0;
      if (rate <= KERB_SPEED && ratio > -.12) continue;
      flags ??= sim?.partFlags?.() ?? 0;
      if (!roadContact(w[i], i, sim?.tireLoad?.(i), flags)) continue;
      kerb = Math.max(kerb, rate);
      slip = Math.min(slip, ratio);
    }
    if (!next) {
      // First tick after a start or a jump: learn the state, stay silent.
      this.locked = slip < -0.3;
      this.open = open;
      this.charged = energy > 0.12;
      return;
    }
    if (kerb > KERB_SPEED && state.speed > 8) receivers.phone?.buzz(14, nowMs);
    if (slip < -0.3 && brake > 0.3 && state.speed > 8) {
      if (!this.locked) signal("lock", nowMs);
      this.locked = true;
    } else if (slip > -0.12) this.locked = false;
    if (open && !this.open) signal("wing", nowMs);
    this.open = open;
    if (energy > 0.12) this.charged = true;
    else if (this.charged && energy < 0.02) {
      this.charged = false;
      signal("empty", nowMs);
    }
  }
}

const UPDATE_MS = 16;
const PULSE_MS = 44;
const PEAK_ANGLE = 0.136;
const PEAK_RATIO = 0.12;
// Wheel loads of the AR-01 at rest (front, rear). A tyre counts as standing on
// the road from there on, so a slide in a slow corner is felt in full.
const REST_LOAD_F = 1660;
const REST_LOAD_R = 2264;
const REST_COMP_F = 0.036;
const REST_COMP_R = 0.0445;
// The springs reach their stops in the last 3 cm of travel.
const STOP_FROM = 0.115;
const STOP_RANGE = 0.03;

// Kernel slots are FR, FL, RR, RL.
export function roadContactMask(wheels, loads, partFlags = 0) {
  let mask = 0;
  for (let i = 0; i < 4; ++i) {
    if (roadContact(wheels?.[i], i, loads?.[i], partFlags)) mask |= 1 << i;
  }
  return mask;
}

/**
 * The kind of kerb a tyre of a living road stands on (docs/ROAD-SURFACE.md section 8): 0 none, 1 flat painted, 2 teeth,
 * 3 rumble strip, 4 sausage. The kernel gives a texture only there and only to a tyre on the ground, so the old circuits
 * keep the cues they had.
 */
export function kerbUnder(sim, i) {
  if (!(sim.tireTexture?.(i) > 0)) return 0;
  const code = sim.tireMaterial?.(i) ?? 0;
  return (code & 255) === 6 ? 1 + ((code >> 8) & 3) : 0;
}

/**
 * Where in its rhythm a kerb is, 0 to 1 = silent to full: the same for wheel and pad, so that a hand learns it once.
 * `beat` counts beats. Flat paint: a short tick. Teeth: a knock with a gap as long. Rumble strip: no gap at all.
 * Sausage: two thumps and a rest.
 */
export const KERB_PULSE = Object.freeze([0, 0.15, 0.56, 1, 0.17]); // length of a knock as a share of its beat
export function kerbGate(kind, beat) {
  const t = beat % 1, long = KERB_PULSE[kind];
  return t < long ? 1 : kind === 4 && t >= 0.30 && t < 0.30 + long ? 0.7 : 0;
}

/** Beats per second of each kind at a speed in m/s. A flat kerb ticks at every second to eighth block of its paint, 2.5 m
 *  apart: the blocks themselves would soon be a buzz, and that is the rumble strip's. */
export function kerbBeat(kind, speed) {
  if (kind === 1) { const blocks = speed / 2.5; return blocks / Math.max(1, Math.ceil(blocks / 6)); }
  return kind === 2 ? 7 + 2.5 * Math.min(1, speed / 70) : kind === 4 ? 3.4 + 1.2 * Math.min(1, speed / 70) : 0;
}

// What a pad plays for each kind: heavy motor, light motor. The bumps of its springs come on top.
const PAD_KERB = [[0, 0], [0, 0.14], [0.26, 0.14], [0.05, 0.30], [0.46, 0.10]];

// Capture contact before averaging sides or holding a peak. Filtering at
// the display frame would lose brief real strikes between two frames.
export class RoadSample {
  constructor() {
    this.prev = new Float32Array(4);
    this.rate = new Float32Array(4);
    this.ratio = new Float32Array(4);
    this.loads = new Float32Array(4);
    this.reset();
  }

  reset() {
    this.tick = -1;
    this.frontUndersteer = this.frontUtil = 0;
  }

  sample(state, sim, motors, shift) {
    const wheels = state.wheels;
    const continuous = this.tick >= 0 && this.tick + 1 === state.tick;
    this.tick = state.tick;
    for (let i = 0; i < 4; i++) this.loads[i] = sim.tireLoad?.(i) ?? NaN;
    const mask = this.mask = roadContactMask(wheels, this.loads, sim.partFlags?.());
    let peak = 0, stop = 0;
    let front = 0, rear = 0, longitudinal = 0, nf = 0, nr = 0;
    for (let i = 0; i < 4; i++) {
      const comp = finite(wheels[i]?.compression);
      const onRoad = mask & (1 << i);
      this.rate[i] = onRoad && continuous ? (comp - this.prev[i]) * 400 : 0;
      this.prev[i] = comp; // keep following droop, so a true landing still registers
      this.ratio[i] = onRoad ? travelSlip(state, wheels[i]) : 0;
      if (!onRoad) continue;
      peak = Math.max(peak, Math.abs(this.ratio[i]));
      stop = Math.max(stop, comp);
      // Match the HUD's comparison of supported wheels. Older snapshots
      // without loads rely on spring travel to confirm a usable angle.
      const w = wheels[i];
      if (!Number.isFinite(w?.slipAngle) ||
          (!Number.isFinite(this.loads[i]) && !Number.isFinite(w.load) && comp <= .005)) continue;
      if (i < 2) {
        front += Math.abs(w.slipAngle);
        longitudinal += Math.abs(this.ratio[i]);
        nf++;
      } else {
        rear += Math.abs(w.slipAngle);
        nr++;
      }
    }
    // Preserve front scrub even when there is no rear axle to compare.
    this.frontUtil = .5 * ((mask & 1 ? finite(sim.tireUtilization?.(0)) : 0) +
                           (mask & 2 ? finite(sim.tireUtilization?.(1)) : 0));
    let target = 0;
    if (state.speed > 8 && nf && nr) {
      front /= nf;
      rear /= nr;
      longitudinal /= nf;
      // Straight-line braking alone cannot cause lateral washout.
      const gate = clamp((front - .025) / .075) * (front / Math.max(.02, Math.hypot(front, longitudinal * .85)));
      target = clamp(Math.max((front - rear - .035) * 6.5, (this.frontUtil - .94) * 5) * gate);
    }
    if (!continuous) this.frontUndersteer = 0;
    this.frontUndersteer += (target - this.frontUndersteer) * .12;
    this.stop = clamp((stop - STOP_FROM) / STOP_RANGE);
    motors.ground?.(sim);
    const v = this.rate;
    // Signed motion is useful at the rack. Opposite spring movement on
    // the same side should still reach that hand on a controller.
    motors.accumulateSubtick((Math.abs(v[1]) + Math.abs(v[3])) / 2,
      (Math.abs(v[0]) + Math.abs(v[2])) / 2, peak, shift, this.stop);
  }
}

// Feed the adaptive triggers from the same corners as ordinary rumble.
export function triggerGrip(out, wheels, mask, use, brake, speed, state) {
  const front = Math.min(mask & 1 ? travelSlip(state, wheels?.[0]) : 0,
                         mask & 2 ? travelSlip(state, wheels?.[1]) : 0);
  out.frontLock = brake > .15 && speed > 6 ? clamp((-front - .12) / .28) : 0;
  out.frontUtil = Math.max(mask & 1 ? finite(use?.[0]) : 0, mask & 2 ? finite(use?.[1]) : 0);
  out.rearSpin = Math.max(0, mask & 4 ? travelSlip(state, wheels?.[2]) : 0,
                             mask & 8 ? travelSlip(state, wheels?.[3]) : 0);
  out.rearUtil = Math.max(mask & 4 ? finite(use?.[2]) : 0, mask & 8 ? finite(use?.[3]) : 0);
}


// Sony DualSense (054c:0ce6) & DualSense Edge (054c:0df2) WebHID constants
const SONY_VID = 0x054c;
const DUALSENSE_PID = 0x0ce6;
const DUALSENSE_EDGE_PID = 0x0df2;
const DS_USB_REPORT_ID = 0x02;
const DS_USB_LEN = 47;
const DS_BT_REPORT_ID = 0x31;
const DS_BT_LEN = 77;
const DS_UPDATE_MS = 20;
const DS_KEEPALIVE_MS = 250;

export const DUALSENSE_FILTERS = Object.freeze([
  { vendorId: SONY_VID, productId: DUALSENSE_PID },
  { vendorId: SONY_VID, productId: DUALSENSE_EDGE_PID },
]);

// Pre-computed IEEE 802.3 CRC-32 lookup table for DualSense Bluetooth reports (zero runtime allocs)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32_TABLE[i] = c >>> 0;
}

function dualSenseBtCrc32(buf, len) {
  // Seeded with Bluetooth HID output transaction header 0xA2 + report ID 0x31
  let crc = 0xffffffff;
  crc = CRC32_TABLE[(crc ^ 0xa2) & 0xff] ^ (crc >>> 8);
  crc = CRC32_TABLE[(crc ^ DS_BT_REPORT_ID) & 0xff] ^ (crc >>> 8);
  for (let i = 0; i < len; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function detectDualSenseTransport(device) {
  const cols = device?.collections;
  if (Array.isArray(cols)) {
    let hasUsb = false;
    let hasBt = false;
    for (let i = 0; i < cols.length; i++) {
      const reps = cols[i]?.outputReports;
      if (!Array.isArray(reps)) continue;
      for (let r = 0; r < reps.length; r++) {
        const id = reps[r]?.reportId;
        if (id === DS_USB_REPORT_ID) hasUsb = true;
        else if (id === DS_BT_REPORT_ID) hasBt = true;
      }
    }
    if (hasBt && !hasUsb) return "bluetooth";
  }
  return "usb";
}

export class GamepadHaptics {
  constructor() {
    this.prevComp = new Float32Array(4);
    this.prevGear = null;
    this.hasPrev = false;
    this.lastSent = -Infinity;
    this.activePad = null;
    this.activeStrong = 0;
    this.activeWeak = 0;
    this.activeLeftTrigger = 0;
    this.activeRightTrigger = 0;
    this._noTriggerRumble = typeof WeakSet !== "undefined" ? new WeakSet() : null;
    this.impactEnv = 0;
    this.shiftEnv = 0;
    this.kerbEnv = 0;
    this.bumpstopEnv = 0;
    this.shiftPointEnv = 0;
    this._aboveShiftRpm = false;
    this.absPhase = 0;
    this.lockShudderPhase = 0;
    this.wakePhase = 0;
    this.redlinePhase = 0;
    this.wheelDmgPhase = 0;
    this.gridPhase = 0;
    this.enginePhase = 0;
    this.kerbSawPhase = 0;
    this.kerbKind = this.kerbLeft = this.kerbRight = this.kerbBeats = 0;
    this.pitLimPhase = 0;
    this.intensity = 1.0;
    this._pendingImpact = false;
    this._pulseStrong = 0;
    this._pulseWeak = 0;
    this._pulseTimerSec = 0;
    this._pulseDurationSec = 0;
    this._pendingPulse = false;
    this._cue = null;
    this._cueSec = 0;
    receivers.pad = this;
    // Zero-allocation 400 Hz peak-hold subtick accumulator (drained once per display frame in update())
    this._subPeakBumpL = 0;
    this._subPeakBumpR = 0;
    this._subPeakSlip = 0;
    this._subShiftPulse = 0;
    this._subBumpstop = 0;
    // Reusable playEffect parameter bags (zero per-frame heap allocs)
    this._dualOpts = { startDelay: 0, duration: PULSE_MS, strongMagnitude: 0, weakMagnitude: 0 };
    this._trigOpts = {
      startDelay: 0, duration: PULSE_MS, strongMagnitude: 0, weakMagnitude: 0,
      leftTrigger: 0, rightTrigger: 0,
    };
  }

  /** Set user-configurable master rumble intensity [0..1] (default 1.0). */
  setIntensity(value) {
    this.intensity = clamp(finite(value, 1), 0, 1);
    if (this.intensity <= 0.001 && this.activePad) this.stop();
  }

  _supportsTriggerRumble(act) {
    return (
      Array.isArray(act?.effects) &&
      act.effects.includes("trigger-rumble") &&
      !(this._noTriggerRumble?.has(act))
    );
  }

  /**
   * 400 Hz zero-allocation peak-hold accumulator called per physics subtick so high-speed
   * Sawtooth kerbs (> 30 Hz), transient slip spikes, shift impulses, and bumpstop hits
   * never alias at 60 Hz display rates. Drained automatically once per frame inside update().
   */
  accumulateSubtick(dCompL, dCompR, slipMax = 0, shiftPulse = 0, bumpstop = 0) {
    const bL = Number.isFinite(dCompL) ? Math.abs(dCompL) : 0;
    const bR = Number.isFinite(dCompR) ? Math.abs(dCompR) : 0;
    const sl = Number.isFinite(slipMax) ? Math.max(0, slipMax) : 0;
    const sh = Number.isFinite(shiftPulse) ? Math.max(0, shiftPulse) : 0;
    const bs = Number.isFinite(bumpstop) ? clamp(bumpstop) : 0;
    if (bL > this._subPeakBumpL) this._subPeakBumpL = bL;
    if (bR > this._subPeakBumpR) this._subPeakBumpR = bR;
    if (sl > this._subPeakSlip) this._subPeakSlip = sl;
    if (sh > this._subShiftPulse) this._subShiftPulse = sh;
    if (bs > this._subBumpstop) this._subBumpstop = bs;
  }

  /** Once per physics tick: the kerb of a living road under any of the four tyres, held until the next picture. */
  ground(sim) {
    for (let i = 0; i < 4; i++) {
      const kind = kerbUnder(sim, i);
      if (!kind) continue;
      if (kind !== this.kerbKind) { this.kerbKind = kind; this.kerbBeats = 0; }
      if (i % 2) this.kerbLeft = 1; else this.kerbRight = 1;
    }
  }

  /** Trigger a short low-frequency actuator pulse on chassis impact (0..1.5). */
  impact(severity) {
    if (!Number.isFinite(severity) || severity <= 0) return;
    this.impactEnv = Math.max(this.impactEnv, clamp(severity * 0.85));
    receivers.phone?.buzz(60);
    this._pendingImpact = true;
  }

  /** One of the short signals above. A stronger one is not cut off by a weaker one. */
  signal(name) {
    const s = SIGNALS[name];
    if (!s || (this._cue && this._cue.strong > s.strong)) return;
    this._cue = s;
    this._cueSec = 0;
    this._pendingPulse = true;
  }

  /** Trigger a zero-alloc timed discrete haptic pulse (lights-out thud, 5-light heartbeat, pit limiter click, wheel-gun/jack). */
  triggerPulse(strong = 0, weak = 0, durationMs = 60) {
    const s = clamp(finite(strong, 0), 0, 0.92);
    const w = clamp(finite(weak, 0), 0, 0.88);
    const dMs = clamp(finite(durationMs, 60), 8, 600);
    if (s <= 0.005 && w <= 0.005) return;
    const dSec = dMs * 0.001;
    this._pulseStrong = Math.max(this._pulseStrong, s);
    this._pulseWeak = Math.max(this._pulseWeak, w);
    this._pulseTimerSec = Math.max(this._pulseTimerSec, dSec);
    this._pulseDurationSec = Math.max(this._pulseDurationSec, dSec);
    this._pendingPulse = true;
  }

  /** Immediately silence any active rumble actuator and clear filter state. */
  stop() {
    this.hasPrev = false;
    this.prevGear = null;
    this.impactEnv = 0;
    this.shiftEnv = 0;
    this.kerbEnv = 0;
    this.bumpstopEnv = 0;
    this.shiftPointEnv = 0;
    this._aboveShiftRpm = false;
    this.absPhase = 0;
    this.lockShudderPhase = 0;
    this.wakePhase = 0;
    this.redlinePhase = 0;
    this.wheelDmgPhase = 0;
    this.gridPhase = 0;
    this.enginePhase = 0;
    this.kerbSawPhase = 0;
    this.kerbKind = this.kerbLeft = this.kerbRight = this.kerbBeats = 0;
    this.pitLimPhase = 0;
    this._pendingImpact = false;
    this._pulseStrong = 0;
    this._pulseWeak = 0;
    this._pulseTimerSec = 0;
    this._pulseDurationSec = 0;
    this._pendingPulse = false;
    this._cue = null;
    this._subPeakBumpL = 0;
    this._subPeakBumpR = 0;
    this._subPeakSlip = 0;
    this._subShiftPulse = 0;
    this._subBumpstop = 0;
    this.activeStrong = 0;
    this.activeWeak = 0;
    this.activeLeftTrigger = 0;
    this.activeRightTrigger = 0;
    const prevPad = this.activePad;
    const act = prevPad?.vibrationActuator;
    const legacyPulse = prevPad?.hapticActuators?.[0];
    this.activePad = null;
    if (act && typeof act.reset === "function") {
      try { Promise.resolve(act.reset()).catch(() => {}); } catch {}
    } else if (act && typeof act.playEffect === "function") {
      try {
        if (this._supportsTriggerRumble(act)) {
          Promise.resolve(act.playEffect("trigger-rumble", {
            startDelay: 0, duration: 1,
            weakMagnitude: 0, strongMagnitude: 0,
            leftTrigger: 0, rightTrigger: 0,
          })).catch(() => {});
        } else {
          Promise.resolve(act.playEffect("dual-rumble", {
            startDelay: 0, duration: 1, weakMagnitude: 0, strongMagnitude: 0,
          })).catch(() => {});
        }
      } catch {}
    } else if (legacyPulse && typeof legacyPulse.pulse === "function") {
      try { Promise.resolve(legacyPulse.pulse(0, 1)).catch(() => {}); } catch {}
    }
  }

  /** Sample current frame and update the connected standard gamepad's rumble motors. */
  update({
    pads = null,
    state = null,
    gear = null,
    dtSec = 1 / 60,
    offTrack = false,
    wetness = 0,
    brake = undefined,
    throttle = undefined,
    absActive = false,
    rpm = 0,
    draftLevel = 0,
    frontUndersteer = 0,
    tireLoads = null,
    partFlags = 0,
    tireUtil = null,
    pitLimiter = false,
    manualShift = true,
    shiftCueRpm = undefined,
    scrapeIntensity = 0,
    wheelDamage = 0,
    bumpstop = 0,
    gridRpm = 0,
    intensity = undefined,
    idle = false,
    disabled = false,
    nowMs = performance.now(),
    texture = 0,
  } = {}) {
    // Drain 400 Hz peak-hold subtick accumulator once per display frame
    const subBumpL = this._subPeakBumpL;
    const subBumpR = this._subPeakBumpR;
    const subBump = Math.max(subBumpL, subBumpR);
    const subSlip = this._subPeakSlip;
    const subShift = this._subShiftPulse;
    const subBumpstop = this._subBumpstop;
    this._subPeakBumpL = 0;
    this._subPeakBumpR = 0;
    this._subPeakSlip = 0;
    this._subShiftPulse = 0;
    this._subBumpstop = 0;

    const userGain = intensity === undefined ? this.intensity : clamp(finite(intensity, 1), 0, 1);
    const gridRpmVal = Math.max(0, finite(gridRpm, 0));
    const allowGridRev = !disabled && gridRpmVal > 500;
    const hasActivePulse = !disabled && (this._pulseTimerSec > 0 || this._pendingPulse || this._cue);
    const hasWheels = Boolean(state?.wheels && state.wheels.length >= 4);
    if (disabled) this._cue = null;
    if (disabled || userGain <= 0.001 || (idle && !allowGridRev && !hasActivePulse) || (!hasWheels && !hasActivePulse)) {
      if (this.activePad || this.activeStrong > 0 || this.activeWeak > 0 ||
          this.activeLeftTrigger > 0 || this.activeRightTrigger > 0) this.stop();
      return;
    }

    // Find the best connected handheld gamepad with rumble support:
    // prefer W3C "standard" pads with vibrationActuator, then non-standard DirectInput/
    // DualSense pads with vibrationActuator, then Firefox hapticActuators[].pulse.
    let pad = null;
    let fallbackPad = null;
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        const g = pads[i];
        if (!g?.connected || String(g.id ?? "").startsWith("WebHID ")) continue;
        const hasModern = typeof g.vibrationActuator?.playEffect === "function";
        const hasLegacy = typeof g.hapticActuators?.[0]?.pulse === "function";
        if (!hasModern && !hasLegacy) continue;
        if (g.mapping === "standard" && hasModern) {
          pad = g;
          break;
        }
        if (!fallbackPad) fallbackPad = g;
      }
    }
    pad ??= fallbackPad;
    if (!pad) {
      if (this.activePad) this.stop();
      return;
    }

    const dt = clamp(finite(dtSec, 1 / 60), 0.002, 0.08);
    const speed = Math.max(0, finite(state?.speed));
    const moving = fade(speed, 1.5, 9);
    const wheels = hasWheels ? state.wheels : null;

    if (hasWheels && !this.hasPrev) {
      for (let i = 0; i < 4; i++) this.prevComp[i] = finite(wheels[i].compression);
      this.prevGear = gear;
      this.hasPrev = true;
    }

    // 1. Real 4-corner suspension bump/kerb velocity + gear-shift thud + impact -> strong motor (low-freq)
    const wet = clamp(finite(wetness)) > 0.35;
    const biteOnset = wet ? 0.060 : 0.085;
    const lockKnee = wet ? 0.16 : 0.22;
    const spinOnset = wet ? 0.065 : 0.095;
    const spinFull = wet ? 0.24 : 0.35;
    let peakBump = subBump;
    let peakBumpL = subBumpL;
    let peakBumpR = subBumpR;
    let peakSlip = subSlip;
    let peakBite = 0;
    let peakHardLock = 0;
    let peakLock = 0;
    let peakRearTraction = 0, launchSpin = 0;
    let frontLatPeak = 0;
    let rearLatPeak = 0, hasRearAngle = false;
    let compBumpstop = 0;
    const contacts = roadContactMask(wheels, tireLoads, partFlags);
    if (!(contacts & 3)) absActive = false;
    if (!contacts) offTrack = false;
    const hasExactLoads = tireLoads && tireLoads.length >= 4;
    if (hasWheels) {
      for (let i = 0; i < 4; i++) {
        const w = wheels[i];
        const comp = finite(w.compression);
        const compRate = Math.abs(comp - this.prevComp[i]) / dt;
        this.prevComp[i] = comp;
        if (!(contacts & (1 << i))) continue;
        if (compRate > peakBump) peakBump = compRate;
        if (i === 1 || i === 3) {
          if (compRate > peakBumpL) peakBumpL = compRate;
        } else if (compRate > peakBumpR) {
          peakBumpR = compRate;
        }
        if (comp > STOP_FROM) {
          const bs = clamp((comp - STOP_FROM) / STOP_RANGE);
          if (bs > compBumpstop) compBumpstop = bs;
        }

        const exactLoad = hasExactLoads ? tireLoads[i] : NaN;
        const load = Number.isFinite(exactLoad)
          ? clamp(exactLoad / (i < 2 ? REST_LOAD_F : REST_LOAD_R), 0, 1.35)
          : clamp(comp / (i < 2 ? REST_COMP_F : REST_COMP_R), 0, 1.2);
        if (load > 0.08) {
          const lat = Math.abs(finite(w.slipAngle)) / PEAK_ANGLE;
          const sr = travelSlip(state, w);
          const slip = Math.hypot(lat, sr / PEAK_RATIO) * Math.min(1, load);
          if (slip > peakSlip) peakSlip = slip;
          if (i < 2) {
            if (lat > frontLatPeak) frontLatPeak = lat;
          } else if (Number.isFinite(w.slipAngle)) {
            hasRearAngle = true;
            if (lat > rearLatPeak) rearLatPeak = lat;
          }
          // Front brake threshold-bite & lockup shudder (wet-aware):
          // gentle pulse from threshold bite (-0.085 dry / -0.060 wet),
          // escalating sharply past incipient lock (-0.22 dry / -0.16 wet).
          if (i < 2 && sr < -biteOnset) {
            const slipMag = -sr;
            const loadScale = Math.min(1, load);
            const bite = fade(slipMag, biteOnset, lockKnee) * 0.28 * loadScale;
            const lock = fade(slipMag, lockKnee, 0.85) * 0.72 * loadScale;
            const lk = bite + lock;
            if (bite > peakBite) peakBite = bite;
            if (lock > peakHardLock) peakHardLock = lock;
            if (lk > peakLock) peakLock = lk;
          }
          // Rear traction wheelspin & oversteer slip -> right impulse trigger
          if (i >= 2) {
            const spin = sr > spinOnset ? fade(sr, spinOnset, spinFull) : 0;
            // On launch the driven tread is moving faster than the car.
            // Estimate its speed from longitudinal slip and bound the boost
            // at full spin. Only a loaded tyre contributes.
            if (spin > 0 && speed < 9 && moving > 0) {
              const tread = speed * (1 + Math.min(spinFull, sr));
              launchSpin = Math.max(launchSpin, spin * Math.min(1, load) * fade(tread, 1.5, 9));
            }
            const oversteer = lat > 0.85 ? fade(lat, 0.85, 1.45) * 0.55 : 0;
            const rearSlip = Math.max(spin, oversteer) * Math.min(1, load);
            if (rearSlip > peakRearTraction) peakRearTraction = rearSlip;
          }
        }
      }
    }

    // Optional live per-tire grip utilization [0..1.4] for peak-grip cornering grain & pre-spin right-trigger tension
    const hasTireUtil = Boolean(tireUtil && tireUtil.length >= 4);
    let frontUtilMax = 0;
    let rearUtilMax = 0;
    if (hasTireUtil) {
      const u0 = contacts & 1 ? clamp(finite(tireUtil[0]), 0, 1.4) : 0;
      const u1 = contacts & 2 ? clamp(finite(tireUtil[1]), 0, 1.4) : 0;
      const u2 = contacts & 4 ? clamp(finite(tireUtil[2]), 0, 1.4) : 0;
      const u3 = contacts & 8 ? clamp(finite(tireUtil[3]), 0, 1.4) : 0;
      frontUtilMax = Math.max(u0, u1);
      rearUtilMax = Math.max(u2, u3);
    }
    const effRearTraction = hasTireUtil
      ? Math.max(peakRearTraction, fade(rearUtilMax, 0.80, 0.98) * 0.34)
      : peakRearTraction;

    // A fresh shift reaches the motor at its initial strength even if
    // this frame took a long time. Only the previous pulse has aged.
    this.shiftEnv *= Math.exp(-dt / 0.045);
    const gearChange = gear != null && this.prevGear != null && gear !== this.prevGear;
    const shifted = moving > 0.2 && (subShift > 0.01 || gearChange);
    if (shifted) {
      const pulse = Math.max(subShift, gearChange ? 1 : 0);
      this.shiftEnv = Math.max(this.shiftEnv, Math.min(pulse * 0.23, 0.45));
    }
    this.prevGear = gear;

    const effBumpstop = Math.max(clamp(finite(bumpstop)), subBumpstop, compBumpstop);
    if (effBumpstop > 0.05 && moving > 0.15) {
      this.bumpstopEnv = Math.max(this.bumpstopEnv, effBumpstop * 0.68 * moving);
    }

    this.impactEnv *= Math.exp(-dt / 0.11);
    this.bumpstopEnv *= Math.exp(-dt / 0.055);
    this.shiftPointEnv *= Math.exp(-dt / 0.028);

    let pulseStrong = 0;
    let pulseWeak = 0;
    if (this._pulseTimerSec > 0) {
      const env = this._pulseDurationSec > 1e-4
        ? clamp(this._pulseTimerSec / this._pulseDurationSec, 0, 1)
        : 1;
      const shape = Math.sqrt(env);
      pulseStrong = this._pulseStrong * shape;
      pulseWeak = this._pulseWeak * shape;
      this._pulseTimerSec = Math.max(0, this._pulseTimerSec - dt);
      if (this._pulseTimerSec <= 0) {
        this._pulseStrong = 0;
        this._pulseWeak = 0;
        this._pulseDurationSec = 0;
      }
    }

    if (this._cue) {
      const cue = this._cue, beat = (cue.ms + SIGNAL_PAUSE_MS) / 1000;
      if (this._cueSec % beat < cue.ms / 1000) {
        pulseStrong = Math.max(pulseStrong, cue.strong);
        pulseWeak = Math.max(pulseWeak, cue.weak);
      }
      this._cueSec += dt;
      if (this._cueSec >= beat * cue.beats) this._cue = null;
    }

    const act = pad.vibrationActuator;
    const useTriggers = this._supportsTriggerRumble(act);
    const brakeActive = brake === undefined ? true : clamp(finite(brake)) > 0.05;
    const throttleVal = throttle === undefined ? 0 : clamp(finite(throttle));
    const throttleEmphasis = throttle === undefined ? 1 : (throttleVal > 0.15 ? 1 : 0.35);

    // Slipstream dirty-air turbulent wake buffet on strong motor when tucked behind a rival at speed
    const draft = clamp(finite(draftLevel));
    let draftStrong = 0;
    if (draft > 0.04 && speed > 24) {
      this.wakePhase = (this.wakePhase + dt * (8.5 + 3.5 * draft) * Math.PI * 2) % (Math.PI * 2);
      draftStrong = draft * fade(speed, 24, 62) * 0.11 * (0.68 + 0.32 * Math.sin(this.wakePhase));
    }

    // Non-ABS full-lockup low-frequency flatspot shudder on strong motor (~11 Hz sub-Nyquist),
    // cleanly differentiating gentle pre-lock threshold bite (weak/trigger only) from full lockup!
    const effHardLock = brakeActive && !absActive ? peakHardLock : 0;
    let lockStrong = 0;
    if (effHardLock > 0.04 && moving > 0.1) {
      this.lockShudderPhase = (this.lockShudderPhase + dt * 11 * Math.PI * 2) % (Math.PI * 2);
      lockStrong = moving * effHardLock * 0.36 * (0.72 + 0.28 * Math.sin(this.lockShudderPhase));
    }

    // Floor-plank / wall scrape chatter, punctured-wheel cyclic throb, and standing-start grid revs
    const scrapeAmt = clamp(finite(scrapeIntensity));
    const scrapeStrong = scrapeAmt > 0.01 ? scrapeAmt * (0.25 + 0.75 * moving) * 0.26 : 0;
    const scrapeWeak = scrapeAmt > 0.01 ? scrapeAmt * (0.30 + 0.70 * moving) * 0.44 : 0;

    let wDmgMax = 0;
    if (wheelDamage && contacts) {
      if (typeof wheelDamage === "number") {
        wDmgMax = clamp(finite(wheelDamage));
      } else if (wheelDamage.length >= 4) {
        for (let i = 0; i < 4; ++i) {
          if (contacts & (1 << i)) wDmgMax = Math.max(wDmgMax, clamp(finite(wheelDamage[i])));
        }
      }
    }
    let wheelDmgStrong = 0;
    let wheelDmgWeak = 0;
    if (wDmgMax > 0.02 && moving > 0.05) {
      // Sub-Nyquist wheel-rotation pulse (<= 12 Hz)
      const rotHz = Math.min(12, speed / (2 * Math.PI * 0.33));
      this.wheelDmgPhase = (this.wheelDmgPhase + dt * rotHz * Math.PI * 2) % (Math.PI * 2);
      const pulse = 0.42 + 0.58 * Math.max(0, Math.sin(this.wheelDmgPhase));
      wheelDmgStrong = wDmgMax * moving * 0.34 * pulse;
      wheelDmgWeak = wDmgMax * moving * 0.24 * pulse;
    }

    let gridStrong = 0;
    let gridWeak = 0;
    if (allowGridRev && speed < 4) {
      const gridNorm = clamp((gridRpmVal - 900) / 6500);
      const gridHz = 7.5 + gridNorm * 4.5; // strictly sub-Nyquist 7.5..12 Hz engine throb
      this.gridPhase = (this.gridPhase + dt * gridHz * Math.PI * 2) % (Math.PI * 2);
      const throb = 0.65 + 0.35 * Math.sin(this.gridPhase);
      gridStrong = (0.04 + 0.22 * gridNorm * gridNorm) * throb;
      gridWeak = (0.03 + 0.24 * gridNorm) * (0.72 + 0.28 * Math.cos(this.gridPhase * 1.5));
    }

    // Subtle live driving RPM engine-order thrum (weighted smoothly by throttle load, sub-Nyquist 9..20 Hz)
    const rpmVal = finite(rpm, 0);
    let engStrong = 0;
    let engWeak = 0;
    if (!idle && rpmVal > 1400 && moving > 0.1 && throttleVal > 0.08) {
      const rpmNorm = clamp((rpmVal - 1400) / 6200, 0, 1);
      const engHz = 9 + rpmNorm * 11;
      this.enginePhase = (this.enginePhase + dt * engHz * Math.PI * 2) % (Math.PI * 2);
      const loadW = clamp((throttleVal - 0.08) / 0.92, 0, 1) * (0.35 + 0.65 * rpmNorm);
      engStrong = moving * loadW * 0.055 * (0.72 + 0.28 * Math.sin(this.enginePhase));
      engWeak = moving * loadW * 0.045 * (0.70 + 0.30 * Math.cos(this.enginePhase * 1.35));
    }

    // Speed-locked 14..22 Hz sawtooth kerb tooth modulation when L-R suspension deltas are asymmetric
    const kerbAsym = Math.abs(peakBumpL - peakBumpR);
    let kerbMod = 1.0;
    if (kerbAsym > 0.18 && moving > 0.1) {
      const sawHz = 14 + clamp((speed - 12) / 50, 0, 1) * 8; // 14..22 Hz strictly sub-Nyquist
      this.kerbSawPhase = (this.kerbSawPhase + dt * sawHz) % 1;
      const tooth = 0.58 + 0.42 * (1 - this.kerbSawPhase);
      kerbMod = 1 - fade(kerbAsym, 0.18, 0.55) * (1 - tooth);
    }

    // Subtle 13 Hz pit-limiter cylinder-cut flutter when riding the 80 km/h speed limit
    let pitLimStrong = 0;
    let pitLimWeak = 0;
    if (pitLimiter && speed > 21 && throttleVal > 0.25) {
      this.pitLimPhase = (this.pitLimPhase + dt * 13 * Math.PI * 2) % (Math.PI * 2);
      const cut = Math.sin(this.pitLimPhase) >= 0 ? 1.0 : 0.18;
      const limEnv = fade(speed, 21, 22.4) * clamp((throttleVal - 0.25) / 0.55);
      pitLimStrong = 0.12 * limEnv * cut;
      pitLimWeak = 0.18 * limEnv * cut;
    }

    // The kind of kerb, by its rhythm. At speed the springs hardly move on a rumble strip: the tyre swallows ribs that
    // pass 60 to 180 times a second, and without this a strip would feel like flat paint.
    const onKerb = Math.max(this.kerbLeft, this.kerbRight), gate = onKerb > 0.05 ? onKerb * moving * kerbGate(this.kerbKind, this.kerbBeats) : 0;
    const kindStrong = gate * PAD_KERB[this.kerbKind][0], kindWeak = gate * PAD_KERB[this.kerbKind][1];
    const kindLeft = this.kerbLeft * gate, kindRight = this.kerbRight * gate;
    this.kerbBeats = (this.kerbBeats + dt * kerbBeat(this.kerbKind, speed)) % 1000;
    this.kerbLeft *= Math.exp(-dt / 0.03);
    this.kerbRight *= Math.exp(-dt / 0.03);

    const kerbStrong = moving * fade(peakBump, 0.28, 1.55) * 0.56 * kerbMod;
    this.kerbEnv = Math.max(this.kerbEnv * Math.exp(-dt / 0.040), kerbStrong);
    const gravelStrong = offTrack ? moving * clamp(speed / 30) * 0.24 : 0;
    const rearStrong = !useTriggers ? moving * effRearTraction * 0.18 * throttleEmphasis : 0;
    const strongRaw = clamp(Math.max(
      this.impactEnv,
      this.shiftEnv,
      this.bumpstopEnv,
      pulseStrong,
      this.kerbEnv + kindStrong + gravelStrong + rearStrong + draftStrong + lockStrong + scrapeStrong + wheelDmgStrong + pitLimStrong + engStrong,
      gridStrong,
    ), 0, 0.92);

    // 2. Pre-limit tire scrub (with front-understeer washout dropoff) + front brake threshold/lockup
    //    + gravel + dual-rumble rear wheelspin + crisp sub-Nyquist shift-point pulse -> weak motor (high-freq)
    // At UPDATE_MS = 16 ms (62.5 Hz -> Nyquist 31.25 Hz), 18 Hz ABS modulation is strictly sub-Nyquist.
    this.absPhase = (this.absPhase + dt * 18 * Math.PI * 2) % (Math.PI * 2);
    const absPulse = absActive ? (0.45 + 0.55 * Math.max(0, Math.sin(this.absPhase))) : 1;
    const effLock = brakeActive ? peakLock : 0;
    // Ensure ABS hydraulic kick activates cleanly whenever absActive is asserted (keyboard OR gamepad)
    // even when ABS has already prevented deep slip past lockKnee.
    const effLockAbs = absActive && brakeActive ? Math.max(effLock, 0.26) : effLock;
    const derivedWashout = hasRearAngle && frontLatPeak > 1.25 && frontLatPeak > rearLatPeak + 0.25
      ? fade(frontLatPeak, 1.25, 2.05)
      : 0;
    const understeerWashout = Math.max(clamp(finite(frontUndersteer)), derivedWashout);
    const baseScrubWeak = moving * fade(peakSlip, 0.58, 1.25) * 0.38 * (1 - 0.42 * understeerWashout);
    const utilGrainWeak = hasTireUtil
      ? moving * fade(frontUtilMax, 0.78, 0.98) * 0.28 * (1 - 0.55 * understeerWashout)
      : 0;
    const scrubWeak = Math.max(baseScrubWeak, utilGrainWeak);
    const lockWeak = moving * effLockAbs * 0.62 * absPulse;
    const gravelWeak = offTrack ? moving * clamp(speed / 28) * 0.30 : 0;
    const rearWeak = !useTriggers ? Math.max(moving * effRearTraction, launchSpin) * 0.38 * throttleEmphasis : 0;
    const allowShiftCue = manualShift !== false;
    const cueRpm = Number.isFinite(shiftCueRpm) && shiftCueRpm > 1000 ? shiftCueRpm : 7300;
    let redlineWeak = 0;
    if (allowShiftCue && rpmVal > cueRpm - 30 && moving > 0.2) {
      if (!this._aboveShiftRpm && rpmVal >= cueRpm) {
        this._aboveShiftRpm = true;
        this.shiftPointEnv = 0.24; // crisp 28 ms one-shot optimal shift-point tap
      }
      // Sub-Nyquist 10 Hz gated shift-point pulse (replaces aliased 26 Hz sine)
      this.redlinePhase = (this.redlinePhase + dt * 10 * Math.PI * 2) % (Math.PI * 2);
      const gate = Math.sin(this.redlinePhase) >= 0 ? 1.0 : 0.32;
      redlineWeak = Math.max(
        this.shiftPointEnv,
        moving * fade(rpmVal, cueRpm - 30, Math.max(cueRpm + 200, 7450)) * 0.16 * gate,
      );
    } else if (!allowShiftCue || rpmVal < cueRpm - 230) {
      this._aboveShiftRpm = false;
    }
    // The grain of a living road (sim.tireTexture): light, and only as strong as the ground is rough and the car quick.
    const grainWeak = moving * clamp(finite(texture) / 2.5) * 0.16 * fade(speed, 6, 45);
    const weakRaw = clamp(Math.max(
      lockWeak,
      pulseWeak,
      scrubWeak + gravelWeak + rearWeak + scrapeWeak + wheelDmgWeak + pitLimWeak + engWeak + grainWeak + kindWeak,
      redlineWeak,
      gridWeak,
    ), 0, 0.88);

    // 3. Impulse triggers:
    //    - leftTrigger  = front brake threshold/lockup with 18 Hz ABS pulse + left-side kerb routing
    //    - rightTrigger = rear traction slip + pre-spin utilization tension + right-side kerb routing
    const kerbTrigL = (useTriggers && peakBumpL > peakBumpR + 0.14)
      ? moving * fade(peakBumpL - peakBumpR * 0.45, 0.28, 1.55) * 0.34 * kerbMod
      : 0;
    const kerbTrigR = (useTriggers && peakBumpR > peakBumpL + 0.14)
      ? moving * fade(peakBumpR - peakBumpL * 0.45, 0.28, 1.55) * 0.34 * kerbMod
      : 0;
    const leftTriggerRaw = useTriggers
      ? clamp(Math.max(moving * effLockAbs * 0.90 * absPulse, kerbTrigL, 0.18 * kindLeft), 0, 0.92)
      : 0;
    const rightTriggerRaw = useTriggers
      ? clamp(Math.max(moving * effRearTraction * 0.85 * throttleEmphasis, kerbTrigR, 0.18 * kindRight), 0, 0.88)
      : 0;

    // Apply user master intensity scale [0..1]
    const strong = strongRaw * userGain;
    const weak = weakRaw * userGain;
    const leftTrigger = leftTriggerRaw * userGain;
    const rightTrigger = rightTriggerRaw * userGain;

    const urgent = this._pendingImpact || this._pendingPulse || shifted || effBumpstop > 0.45 || (strong - this.activeStrong > 0.22);
    if (!urgent && nowMs - this.lastSent < UPDATE_MS) return;
    this._pendingImpact = false;
    this._pendingPulse = false;
    if (strong < 0.015 && weak < 0.015 && leftTrigger < 0.015 && rightTrigger < 0.015) {
      // Between two beats of a signal or of a kerb the motors run out by themselves
      if (this._cue || onKerb > 0.05) this.activeStrong = this.activeWeak = this.activeLeftTrigger = this.activeRightTrigger = 0;
      else if (this.activeStrong > 0 || this.activeWeak > 0 ||
          this.activeLeftTrigger > 0 || this.activeRightTrigger > 0) this.stop();
      return;
    }

    this.activePad = pad;
    this.activeStrong = strong;
    this.activeWeak = weak;
    this.activeLeftTrigger = leftTrigger;
    this.activeRightTrigger = rightTrigger;
    this.lastSent = nowMs;
    if (useTriggers) {
      const trigOpts = this._trigOpts;
      trigOpts.strongMagnitude = strong;
      trigOpts.weakMagnitude = weak;
      trigOpts.leftTrigger = leftTrigger;
      trigOpts.rightTrigger = rightTrigger;
      try {
        Promise.resolve(act.playEffect("trigger-rumble", trigOpts)).catch(() => {
          this._noTriggerRumble?.add(act);
          if (strong >= 0.015 || weak >= 0.015) {
            try {
              const fbOpts = this._dualOpts;
              fbOpts.strongMagnitude = strong;
              fbOpts.weakMagnitude = weak;
              Promise.resolve(act.playEffect("dual-rumble", fbOpts)).catch(() => {});
            } catch {}
          }
        });
      } catch {
        this._noTriggerRumble?.add(act);
        if (strong >= 0.015 || weak >= 0.015) {
          try {
            const fbOpts = this._dualOpts;
            fbOpts.strongMagnitude = strong;
            fbOpts.weakMagnitude = weak;
            Promise.resolve(act.playEffect("dual-rumble", fbOpts)).catch(() => {});
          } catch {}
        }
      }
      return;
    }
    if (!act || typeof act.playEffect !== "function") {
      const legacyPulse = pad.hapticActuators?.[0];
      if (legacyPulse && typeof legacyPulse.pulse === "function") {
        const intensity = clamp(Math.max(strong, weak * 0.75), 0, 0.92);
        try { Promise.resolve(legacyPulse.pulse(intensity, PULSE_MS)).catch(() => {}); } catch {}
      }
      return;
    }
    const dualOpts = this._dualOpts;
    dualOpts.strongMagnitude = strong;
    dualOpts.weakMagnitude = weak;
    try {
      Promise.resolve(act.playEffect("dual-rumble", dualOpts)).catch(() => {});
    } catch {}
  }
}

/**
 * Opt-in zero-GC PS5 DualSense / DualSense Edge WebHID Adaptive Trigger & Lightbar controller.
 * Supports USB (report 0x02, 47 bytes) and Bluetooth (report 0x31, 77 bytes + IEEE CRC-32).
 * Strictly browser-guarded so Node/Vitest environments never fail.
 */
export class DualSenseHaptics {
  static supported() {
    return typeof navigator !== "undefined" && "hid" in navigator;
  }

  /** Must be called from a user gesture (button click). */
  static async connect() {
    if (!DualSenseHaptics.supported()) throw new Error("WebHID unsupported");
    const devices = await navigator.hid.requestDevice({ filters: DUALSENSE_FILTERS });
    if (!devices.length) throw new Error("no DualSense selected");
    const device = devices[0];
    if (!device.opened) await device.open();
    return new DualSenseHaptics(device);
  }

  constructor(device = null) {
    this.device = null;
    this.transport = "usb";
    this.reportId = DS_USB_REPORT_ID;
    this.intensity = 1.0;
    this.pending = 0;
    this.lastSent = -Infinity;
    this._btSeq = 0;
    this._phase = 0;
    this._hasSent = false;
    // Pre-allocated zero-GC report buffers
    this._usbBuf = new Uint8Array(DS_USB_LEN);
    this._btBuf = new Uint8Array(DS_BT_LEN);
    this._prevBuf = new Uint8Array(DS_USB_LEN);
    this.lightbarRgb = new Uint8Array(3);
    this.leftTriggerMode = 0;
    this.rightTriggerMode = 0;
    if (device) this.attach(device);
  }

  get connected() {
    return Boolean(this.device && (this.device.opened !== false));
  }

  attach(device) {
    this.device = device ?? null;
    this.transport = detectDualSenseTransport(device);
    this.reportId = this.transport === "bluetooth" ? DS_BT_REPORT_ID : DS_USB_REPORT_ID;
    this.lastSent = -Infinity;
    this._hasSent = false;
  }

  setIntensity(value) {
    this.intensity = clamp(finite(value, 1), 0, 1);
    if (this.intensity <= 0.001 && this.connected) this.stop();
  }

  _sendCurrent(nowMs, force = false) {
    if (!this.connected || typeof this.device?.sendReport !== "function") return false;
    if (this.pending > 0 && !force) return false;
    const usb = this._usbBuf;
    const prev = this._prevBuf;
    let changed = force || !this._hasSent;
    if (!changed) {
      for (let i = 0; i < DS_USB_LEN; i++) {
        if (usb[i] !== prev[i]) { changed = true; break; }
      }
    }
    if (!force && !changed && nowMs - this.lastSent < DS_KEEPALIVE_MS) return false;
    if (!force && nowMs - this.lastSent < DS_UPDATE_MS) return false;

    prev.set(usb);
    this.lastSent = nowMs;
    this._hasSent = true;
    ++this.pending;

    let payload;
    let repId;
    if (this.transport === "bluetooth") {
      const bt = this._btBuf;
      bt.fill(0);
      bt[0] = (this._btSeq & 0x0f) << 4;
      bt[1] = 0x10; // DS_OUTPUT_TAG
      this._btSeq = (this._btSeq + 1) & 0x0f;
      bt.set(usb, 2);
      const crc = dualSenseBtCrc32(bt, 73);
      bt[73] = crc & 0xff;
      bt[74] = (crc >>> 8) & 0xff;
      bt[75] = (crc >>> 16) & 0xff;
      bt[76] = (crc >>> 24) & 0xff;
      payload = bt;
      repId = DS_BT_REPORT_ID;
    } else {
      payload = usb;
      repId = DS_USB_REPORT_ID;
    }
    try {
      Promise.resolve(this.device.sendReport(repId, payload))
        .catch(() => { this._hasSent = false; })
        .finally(() => { --this.pending; });
    } catch {
      --this.pending;
      this._hasSent = false;
      return false;
    }
    return true;
  }

  /**
   * Update DualSense L2/R2 adaptive triggers & RGB lightbar (zero-GC).
   *   - L2: progressive hydraulic brake resistance + ABS / lockup vibration kickback
   *   - R2: rear-tire traction tension (rearUtil > 0.82) + wheelspin / TC vibration kickback
   *   - LED Lightbar: Yellow Flag amber > DRS cyan > Pit Limiter blue > Launch emerald > RPM shift ramp
   */
  update({
    brake = 0,
    throttle = 0,
    speed = 0,
    rpm = 0,
    shiftCueRpm = 7300,
    frontLock = 0,
    frontUtil = 0,
    rearUtil = 0,
    rearSpin = 0,
    wetness = 0,
    absActive = false,
    tcActive = false,
    drs = false,
    yellowFlag = false,
    flagMode = 0,
    pitLimiter = false,
    launchMode = false,
    launchOk = false,
    gridRpm = 0,
    intensity = undefined,
    dtSec = 1 / 60,
    idle = false,
    disabled = false,
    nowMs = typeof performance !== "undefined" ? performance.now() : 0,
  } = {}) {
    if (!this.connected) return;
    const gain = intensity === undefined ? this.intensity : clamp(finite(intensity, 1), 0, 1);
    if (disabled || gain <= 0.001) {
      if (this.leftTriggerMode !== 0 || this.rightTriggerMode !== 0) this.stop();
      return;
    }

    const dt = clamp(finite(dtSec, 1 / 60), 0.002, 0.08);
    this._phase = (this._phase + dt * Math.PI * 2) % (Math.PI * 20);
    const usb = this._usbBuf;
    usb.fill(0);
    // Valid flag 0: 0x04 (R2 trigger) | 0x08 (L2 trigger) — preserves native Gamepad API rumble
    usb[0] = 0x0c;
    // Valid flag 1: 0x04 (RGB lightbar control)
    usb[1] = 0x04;

    const spd = Math.max(0, finite(speed, 0));
    const moving = fade(spd, 1.5, 10);
    const brk = clamp(finite(brake, 0));
    const thr = clamp(finite(throttle, 0));
    const fLock = clamp(finite(frontLock, 0));
    const fUtil = clamp(finite(frontUtil, 0), 0, 1.4);
    const wet = clamp(finite(wetness, 0), 0, 1);
    const rUtil = clamp(finite(rearUtil, 0), 0, 1.4);
    const rSpin = clamp(finite(rearSpin, 0), 0, 1.5);

    // 1. L2 Adaptive Trigger (bytes 21..31): hydraulic brake resistance + ABS/lockup kickback
    let lMode = 0x00;
    if (!idle && moving > 0.05) {
      if ((absActive && brk > 0.06) || (fLock > 0.18 && brk > 0.08)) {
        // Mode 0x06: hydraulic vibration / kickback pulse
        lMode = 0x06;
        const ampNorm = absActive ? clamp(0.62 + 0.35 * brk, 0, 1) : clamp(0.42 + 0.55 * fLock, 0, 1);
        const hz = absActive ? Math.round(18 + 4 * brk) : Math.round(12 + 4 * fLock);
        usb[21] = lMode;
        usb[22] = 0x18; // start travel (~10%)
        usb[23] = Math.round(ampNorm * 235 * gain);
        usb[24] = hz;
      } else {
        // Mode 0x01: progressive hydraulic pedal stiffness scaling with speed, pressure, grip & front utilization
        lMode = 0x01;
        const wetSoft = wet > 0.05 ? 1 - 0.30 * clamp(wet, 0, 1) : 1;
        const utilWarn = clamp(fUtil - 0.72, 0, 0.28) * 0.75;
        const stiffness = clamp((0.24 + 0.32 * fade(spd, 8, 78) + 0.34 * brk - utilWarn * 0.35) * wetSoft * gain, 0.10, 0.92);
        usb[21] = lMode;
        usb[22] = Math.round((0x20 + (wet > 0.05 ? 0x08 * clamp(wet, 0, 1) : 0))); // slightly later bite in rain
        usb[23] = Math.round(stiffness * 225);
      }
    }
    this.leftTriggerMode = lMode;

    // 2. R2 Adaptive Trigger (bytes 10..20): rear-tire traction limit (rearUtil > 0.82) & wheelspin
    let rMode = 0x00;
    if (!idle && moving > 0.05) {
      if ((tcActive && thr > 0.08) || rSpin >= 0.16) {
        // Mode 0x06: rear wheelspin / TC flutter kickback
        rMode = 0x06;
        const ampNorm = tcActive ? clamp(0.55 + 0.35 * thr, 0, 1) : clamp(0.45 + 0.55 * fade(rSpin, 0.16, 0.45), 0, 1);
        const hz = tcActive ? 19 : Math.round(14 + 8 * fade(rSpin, 0.16, 0.45));
        usb[10] = rMode;
        usb[11] = 0x30;
        usb[12] = Math.round(ampNorm * 215 * gain);
        usb[13] = hz;
      } else if (rUtil > 0.82) {
        // Mode 0x01: progressive rear traction resistance as tire approaches breakaway
        rMode = 0x01;
        const tension = fade(rUtil, 0.82, 1.06) * gain;
        usb[10] = rMode;
        usb[11] = 0x42; // engages past quarter-throttle so light modulation stays effortless
        usb[12] = Math.round(clamp(0.18 + tension * 0.72, 0, 0.90) * 210);
      }
    }
    this.rightTriggerMode = rMode;

    // 3. DualSense RGB Lightbar (bytes 44..46): Yellow Flag > DRS > Pit Limiter > Launch > RPM shift zone
    let r = 16, g = 68, b = 148;
    const isYellow = Boolean(yellowFlag) || flagMode === 1;
    const effRpm = gridRpm > 500 ? finite(gridRpm, 0) : finite(rpm, 0);
    const cue = Number.isFinite(shiftCueRpm) && shiftCueRpm > 1000 ? shiftCueRpm : 7300;
    if (isYellow) {
      const pulse = 0.45 + 0.55 * Math.max(0, Math.sin(this._phase * 3.5));
      r = Math.round(255 * pulse);
      g = Math.round(168 * pulse);
      b = 0;
    } else if (!idle && drs) {
      r = 0; g = 235; b = 255;
    } else if (!idle && pitLimiter) {
      const pulse = 0.55 + 0.45 * Math.sin(this._phase * 5.0);
      r = Math.round(35 * pulse);
      g = Math.round(140 * pulse);
      b = 255;
    } else if (launchMode && launchOk) {
      r = 24; g = 255; b = 92;
    } else if (!idle || gridRpm > 500) {
      const low = cue * 0.70;
      if (effRpm >= cue) {
        // High-visibility 10 Hz shift flash (red/white)
        const flash = Math.sin(this._phase * 10.0) >= 0;
        r = 255;
        g = flash ? 240 : 24;
        b = flash ? 240 : 18;
      } else if (effRpm > low) {
        const t = clamp((effRpm - low) / (cue - low), 0, 1);
        if (t < 0.5) {
          const u = t * 2;
          r = Math.round(30 + 225 * u);
          g = Math.round(220 - 30 * u);
          b = Math.round(60 * (1 - u));
        } else {
          const u = (t - 0.5) * 2;
          r = 255;
          g = Math.round(190 * (1 - u) + 28 * u);
          b = Math.round(18 * u);
        }
      }
    }
    usb[44] = r;
    usb[45] = g;
    usb[46] = b;
    this.lightbarRgb[0] = r;
    this.lightbarRgb[1] = g;
    this.lightbarRgb[2] = b;

    this._sendCurrent(nowMs, false);
  }

  /** Immediately release L2/R2 adaptive resistance and return lightbar to calm standby blue. */
  stop() {
    this.leftTriggerMode = 0;
    this.rightTriggerMode = 0;
    const usb = this._usbBuf;
    usb.fill(0);
    usb[0] = 0x0c; // R2 + L2 off (mode 0x00)
    usb[1] = 0x04; // lightbar update
    usb[44] = 16;
    usb[45] = 68;
    usb[46] = 148;
    this.lightbarRgb[0] = 16;
    this.lightbarRgb[1] = 68;
    this.lightbarRgb[2] = 148;
    this._sendCurrent(typeof performance !== "undefined" ? performance.now() : 0, true);
  }

  async disconnect() {
    if (!this.device) return;
    this.stop();
    const dev = this.device;
    this.device = null;
    try {
      await dev.close();
    } catch { /* already disconnected */ }
  }
}
