// Physics-derived Dual-Rumble & Impulse Trigger Gamepad Haptics (Xbox / DualSense / standard pads).
// Translates live 4-corner suspension shock velocity, front tire lockup / brake
// threshold (leftTrigger), rear traction slip / oversteer (rightTrigger), gear-shift
// thud, and chassis impacts into clean rate-limited actuator rumble. Read-only on
// simulation state; silently falls back to dual-rumble or no-ops when unsupported.

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const finite = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const fade = (x, lo, hi) => {
  const a = clamp((x - lo) / (hi - lo));
  return a * a * (3 - 2 * a);
};

const UPDATE_MS = 32;
const PULSE_MS = 72;
const PEAK_ANGLE = 0.136;
const PEAK_RATIO = 0.12;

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
    this.absPhase = 0;
    this.wakePhase = 0;
    this.redlinePhase = 0;
    this._pendingImpact = false;
    // Zero-allocation 400 Hz peak-hold subtick accumulator (drained once per display frame in update())
    this._subPeakBumpL = 0;
    this._subPeakBumpR = 0;
    this._subPeakSlip = 0;
    this._subShiftPulse = 0;
    // Reusable playEffect parameter bags (zero per-frame heap allocs)
    this._dualOpts = { startDelay: 0, duration: PULSE_MS, strongMagnitude: 0, weakMagnitude: 0 };
    this._trigOpts = {
      startDelay: 0, duration: PULSE_MS, strongMagnitude: 0, weakMagnitude: 0,
      leftTrigger: 0, rightTrigger: 0,
    };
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
   * FIA sawtooth kerbs (> 30 Hz), transient slip spikes, and shift impulses never alias
   * at 60 Hz display rates. Drained automatically once per frame inside update().
   */
  accumulateSubtick(dCompL, dCompR, slipMax = 0, shiftPulse = 0) {
    const bL = Number.isFinite(dCompL) ? Math.abs(dCompL) : 0;
    const bR = Number.isFinite(dCompR) ? Math.abs(dCompR) : 0;
    const sl = Number.isFinite(slipMax) ? Math.max(0, slipMax) : 0;
    const sh = Number.isFinite(shiftPulse) ? Math.max(0, shiftPulse) : 0;
    if (bL > this._subPeakBumpL) this._subPeakBumpL = bL;
    if (bR > this._subPeakBumpR) this._subPeakBumpR = bR;
    if (sl > this._subPeakSlip) this._subPeakSlip = sl;
    if (sh > this._subShiftPulse) this._subShiftPulse = sh;
  }

  /** Trigger a short low-frequency actuator pulse on chassis impact (0..1.5). */
  impact(severity) {
    if (!Number.isFinite(severity) || severity <= 0) return;
    this.impactEnv = Math.max(this.impactEnv, clamp(severity * 0.85));
    this._pendingImpact = true;
  }

  /** Immediately silence any active rumble actuator and clear filter state. */
  stop() {
    this.hasPrev = false;
    this.prevGear = null;
    this.impactEnv = 0;
    this.shiftEnv = 0;
    this.kerbEnv = 0;
    this.absPhase = 0;
    this.wakePhase = 0;
    this.redlinePhase = 0;
    this._pendingImpact = false;
    this._subPeakBumpL = 0;
    this._subPeakBumpR = 0;
    this._subPeakSlip = 0;
    this._subShiftPulse = 0;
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
    idle = false,
    disabled = false,
    nowMs = performance.now(),
  } = {}) {
    // Drain 400 Hz peak-hold subtick accumulator once per display frame
    const subBump = Math.max(this._subPeakBumpL, this._subPeakBumpR);
    const subSlip = this._subPeakSlip;
    const subShift = this._subShiftPulse;
    this._subPeakBumpL = 0;
    this._subPeakBumpR = 0;
    this._subPeakSlip = 0;
    this._subShiftPulse = 0;

    if (disabled || idle || !state?.wheels || state.wheels.length < 4) {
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
    const speed = Math.max(0, finite(state.speed));
    const moving = fade(speed, 1.5, 9);
    const wheels = state.wheels;

    if (!this.hasPrev) {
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
    let peakSlip = subSlip;
    let peakLock = 0;
    let peakRearTraction = 0;
    let frontLatPeak = 0;
    let rearLatPeak = 0;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const comp = finite(w.compression);
      const compRate = Math.abs(comp - this.prevComp[i]) / dt;
      this.prevComp[i] = comp;
      if (compRate > peakBump) peakBump = compRate;

      const load = clamp(comp / (i < 2 ? 0.046 : 0.057), 0, 1.2);
      if (load > 0.08) {
        const lat = Math.abs(finite(w.slipAngle)) / PEAK_ANGLE;
        const sr = finite(w.slipRatio);
        const slip = Math.hypot(lat, sr / PEAK_RATIO) * Math.min(1, load);
        if (slip > peakSlip) peakSlip = slip;
        if (i < 2) {
          if (lat > frontLatPeak) frontLatPeak = lat;
        } else {
          if (lat > rearLatPeak) rearLatPeak = lat;
        }
        // Front brake threshold-bite & lockup shudder (wet-aware):
        // gentle pulse from threshold bite (-0.085 dry / -0.060 wet),
        // escalating sharply past incipient lock (-0.22 dry / -0.16 wet).
        if (i < 2 && sr < -biteOnset) {
          const slipMag = -sr;
          const bite = fade(slipMag, biteOnset, lockKnee) * 0.28;
          const lock = fade(slipMag, lockKnee, 0.85) * 0.72;
          const lk = (bite + lock) * Math.min(1, load);
          if (lk > peakLock) peakLock = lk;
        }
        // Rear traction wheelspin & oversteer slip -> right impulse trigger
        if (i >= 2) {
          const spin = sr > spinOnset ? fade(sr, spinOnset, spinFull) : 0;
          const oversteer = lat > 0.85 ? fade(lat, 0.85, 1.45) * 0.55 : 0;
          const rearSlip = Math.max(spin, oversteer) * Math.min(1, load);
          if (rearSlip > peakRearTraction) peakRearTraction = rearSlip;
        }
      }
    }

    let shifted = false;
    if (subShift > 0.01 && moving > 0.2) {
      this.shiftEnv = Math.max(this.shiftEnv, clamp(subShift * 0.34, 0, 0.45));
      shifted = true;
    }
    if (gear != null && this.prevGear != null && gear !== this.prevGear && moving > 0.2) {
      this.shiftEnv = Math.max(this.shiftEnv, 0.34);
      shifted = true;
    }
    this.prevGear = gear;

    this.impactEnv *= Math.exp(-dt / 0.11);
    this.shiftEnv *= Math.exp(-dt / 0.045);

    const act = pad.vibrationActuator;
    const useTriggers = this._supportsTriggerRumble(act);
    const brakeActive = brake === undefined ? true : clamp(finite(brake)) > 0.05;
    const throttleEmphasis = throttle === undefined ? 1 : (clamp(finite(throttle)) > 0.15 ? 1 : 0.35);

    // Slipstream dirty-air turbulent wake buffet on strong motor when tucked behind a rival at speed
    const draft = clamp(finite(draftLevel));
    let draftStrong = 0;
    if (draft > 0.04 && speed > 24) {
      this.wakePhase = (this.wakePhase + dt * (8.5 + 3.5 * draft) * Math.PI * 2) % (Math.PI * 2);
      draftStrong = draft * fade(speed, 24, 62) * 0.11 * (0.68 + 0.32 * Math.sin(this.wakePhase));
    }

    const kerbStrong = moving * fade(peakBump, 0.28, 1.55) * 0.56;
    this.kerbEnv = Math.max(this.kerbEnv * Math.exp(-dt / 0.040), kerbStrong);
    const gravelStrong = offTrack ? moving * clamp(speed / 30) * 0.24 : 0;
    const rearStrong = !useTriggers ? moving * peakRearTraction * 0.18 * throttleEmphasis : 0;
    const strong = clamp(Math.max(this.impactEnv, this.shiftEnv, this.kerbEnv + gravelStrong + rearStrong + draftStrong), 0, 0.92);

    // 2. Pre-limit tire scrub (with front-understeer washout dropoff) + front brake threshold/lockup
    //    + gravel + dual-rumble rear wheelspin + subtle redline shift-point micro-buzz -> weak motor (high-freq)
    this.absPhase = (this.absPhase + dt * 18 * Math.PI * 2) % (Math.PI * 2);
    const absPulse = absActive ? (0.45 + 0.55 * Math.max(0, Math.sin(this.absPhase))) : 1;
    const effLock = brakeActive ? peakLock : 0;
    const derivedWashout = frontLatPeak > 1.25 && frontLatPeak > rearLatPeak + 0.25
      ? fade(frontLatPeak, 1.25, 2.05)
      : 0;
    const understeerWashout = Math.max(clamp(finite(frontUndersteer)), derivedWashout);
    const scrubWeak = moving * fade(peakSlip, 0.58, 1.25) * 0.38 * (1 - 0.42 * understeerWashout);
    const lockWeak = moving * effLock * 0.62 * (!useTriggers ? absPulse : 1);
    const gravelWeak = offTrack ? moving * clamp(speed / 28) * 0.30 : 0;
    const rearWeak = !useTriggers ? moving * peakRearTraction * 0.38 * throttleEmphasis : 0;
    const rpmVal = finite(rpm, 0);
    let redlineWeak = 0;
    if (rpmVal > 6650 && moving > 0.2) {
      this.redlinePhase = (this.redlinePhase + dt * 26 * Math.PI * 2) % (Math.PI * 2);
      redlineWeak = moving * fade(rpmVal, 6650, 7450) * 0.13 * (0.72 + 0.28 * Math.sin(this.redlinePhase));
    }
    const weak = clamp(Math.max(lockWeak, scrubWeak + gravelWeak + rearWeak, redlineWeak), 0, 0.88);

    // 3. Impulse triggers (leftTrigger = front brake threshold/lockup with 18 Hz ABS pulse,
    //    rightTrigger = rear traction slip emphasized under throttle)
    const leftTrigger = useTriggers ? clamp(moving * effLock * 0.90 * absPulse, 0, 0.92) : 0;
    const rightTrigger = useTriggers ? clamp(moving * peakRearTraction * 0.85 * throttleEmphasis, 0, 0.88) : 0;

    const urgent = this._pendingImpact || shifted || (strong - this.activeStrong > 0.22);
    if (!urgent && nowMs - this.lastSent < UPDATE_MS) return;
    this._pendingImpact = false;
    if (strong < 0.015 && weak < 0.015 && leftTrigger < 0.015 && rightTrigger < 0.015) {
      if (this.activeStrong > 0 || this.activeWeak > 0 ||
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
