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

const UPDATE_MS = 16;
const PULSE_MS = 44;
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
    this.bumpstopEnv = 0;
    this.shiftPointEnv = 0;
    this._aboveShiftRpm = false;
    this.absPhase = 0;
    this.lockShudderPhase = 0;
    this.wakePhase = 0;
    this.redlinePhase = 0;
    this.wheelDmgPhase = 0;
    this.gridPhase = 0;
    this.intensity = 1.0;
    this._pendingImpact = false;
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
   * FIA sawtooth kerbs (> 30 Hz), transient slip spikes, shift impulses, and bumpstop hits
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
    this.bumpstopEnv = 0;
    this.shiftPointEnv = 0;
    this._aboveShiftRpm = false;
    this.absPhase = 0;
    this.lockShudderPhase = 0;
    this.wakePhase = 0;
    this.redlinePhase = 0;
    this.wheelDmgPhase = 0;
    this.gridPhase = 0;
    this._pendingImpact = false;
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
    scrapeIntensity = 0,
    wheelDamage = 0,
    bumpstop = 0,
    gridRpm = 0,
    intensity = undefined,
    idle = false,
    disabled = false,
    nowMs = performance.now(),
  } = {}) {
    // Drain 400 Hz peak-hold subtick accumulator once per display frame
    const subBump = Math.max(this._subPeakBumpL, this._subPeakBumpR);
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
    if (disabled || userGain <= 0.001 || (idle && !allowGridRev) || !state?.wheels || state.wheels.length < 4) {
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
    let peakBite = 0;
    let peakHardLock = 0;
    let peakLock = 0;
    let peakRearTraction = 0;
    let frontLatPeak = 0;
    let rearLatPeak = 0;
    let compBumpstop = 0;
    const hasExactLoads = tireLoads && tireLoads.length >= 4;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const comp = finite(w.compression);
      const compRate = Math.abs(comp - this.prevComp[i]) / dt;
      this.prevComp[i] = comp;
      if (compRate > peakBump) peakBump = compRate;
      if (comp > 0.215) {
        const bs = clamp((comp - 0.215) / 0.035);
        if (bs > compBumpstop) compBumpstop = bs;
      }

      const exactLoad = hasExactLoads ? tireLoads[i] : NaN;
      const load = Number.isFinite(exactLoad)
        ? clamp(exactLoad / (i < 2 ? 3000 : 3600), 0, 1.35)
        : clamp(comp / (i < 2 ? 0.046 : 0.057), 0, 1.2);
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

    const effBumpstop = Math.max(clamp(finite(bumpstop)), subBumpstop, compBumpstop);
    if (effBumpstop > 0.05 && moving > 0.15) {
      this.bumpstopEnv = Math.max(this.bumpstopEnv, effBumpstop * 0.68 * moving);
    }

    this.impactEnv *= Math.exp(-dt / 0.11);
    this.shiftEnv *= Math.exp(-dt / 0.045);
    this.bumpstopEnv *= Math.exp(-dt / 0.055);
    this.shiftPointEnv *= Math.exp(-dt / 0.035);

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
    if (wheelDamage) {
      if (typeof wheelDamage === "number") {
        wDmgMax = clamp(finite(wheelDamage));
      } else if (wheelDamage.length >= 4) {
        wDmgMax = clamp(Math.max(
          finite(wheelDamage[0]), finite(wheelDamage[1]),
          finite(wheelDamage[2]), finite(wheelDamage[3]),
        ));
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

    const kerbStrong = moving * fade(peakBump, 0.28, 1.55) * 0.56;
    this.kerbEnv = Math.max(this.kerbEnv * Math.exp(-dt / 0.040), kerbStrong);
    const gravelStrong = offTrack ? moving * clamp(speed / 30) * 0.24 : 0;
    const rearStrong = !useTriggers ? moving * peakRearTraction * 0.18 * throttleEmphasis : 0;
    const strongRaw = clamp(Math.max(
      this.impactEnv,
      this.shiftEnv,
      this.bumpstopEnv,
      this.kerbEnv + gravelStrong + rearStrong + draftStrong + lockStrong + scrapeStrong + wheelDmgStrong,
      gridStrong,
    ), 0, 0.92);

    // 2. Pre-limit tire scrub (with front-understeer washout dropoff) + front brake threshold/lockup
    //    + gravel + dual-rumble rear wheelspin + crisp sub-Nyquist shift-point pulse -> weak motor (high-freq)
    // At UPDATE_MS = 16 ms (62.5 Hz -> Nyquist 31.25 Hz), 18 Hz ABS modulation is strictly sub-Nyquist.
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
      if (!this._aboveShiftRpm && rpmVal >= 6680) {
        this._aboveShiftRpm = true;
        this.shiftPointEnv = 0.22; // crisp one-shot optimal shift-point tap
      }
      // Sub-Nyquist 10 Hz gated shift-point pulse (replaces aliased 26 Hz sine)
      this.redlinePhase = (this.redlinePhase + dt * 10 * Math.PI * 2) % (Math.PI * 2);
      const gate = Math.sin(this.redlinePhase) >= 0 ? 1.0 : 0.32;
      redlineWeak = Math.max(this.shiftPointEnv, moving * fade(rpmVal, 6650, 7450) * 0.16 * gate);
    } else if (rpmVal < 6450) {
      this._aboveShiftRpm = false;
    }
    const weakRaw = clamp(Math.max(
      lockWeak,
      scrubWeak + gravelWeak + rearWeak + scrapeWeak + wheelDmgWeak,
      redlineWeak,
      gridWeak,
    ), 0, 0.88);

    // 3. Impulse triggers (leftTrigger = front brake threshold/lockup with 18 Hz ABS pulse,
    //    rightTrigger = rear traction slip emphasized under throttle)
    const leftTriggerRaw = useTriggers ? clamp(moving * effLock * 0.90 * absPulse, 0, 0.92) : 0;
    const rightTriggerRaw = useTriggers ? clamp(moving * peakRearTraction * 0.85 * throttleEmphasis, 0, 0.88) : 0;

    // Apply user master intensity scale [0..1]
    const strong = strongRaw * userGain;
    const weak = weakRaw * userGain;
    const leftTrigger = leftTriggerRaw * userGain;
    const rightTrigger = rightTriggerRaw * userGain;

    const urgent = this._pendingImpact || shifted || effBumpstop > 0.45 || (strong - this.activeStrong > 0.22);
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
