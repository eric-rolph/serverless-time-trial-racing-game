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
    this._pendingImpact = false;
  }

  _supportsTriggerRumble(act) {
    return (
      Array.isArray(act?.effects) &&
      act.effects.includes("trigger-rumble") &&
      !(this._noTriggerRumble?.has(act))
    );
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
    this._pendingImpact = false;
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
    idle = false,
    disabled = false,
    nowMs = performance.now(),
  } = {}) {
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
    let peakBump = 0;
    let peakSlip = 0;
    let peakLock = 0;
    let peakRearTraction = 0;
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

    const kerbStrong = moving * fade(peakBump, 0.28, 1.55) * 0.56;
    this.kerbEnv = Math.max(this.kerbEnv * Math.exp(-dt / 0.040), kerbStrong);
    const gravelStrong = offTrack ? moving * clamp(speed / 30) * 0.24 : 0;
    const rearStrong = !useTriggers ? moving * peakRearTraction * 0.18 * throttleEmphasis : 0;
    const strong = clamp(Math.max(this.impactEnv, this.shiftEnv, this.kerbEnv + gravelStrong + rearStrong), 0, 0.92);

    // 2. Pre-limit tire scrub + front brake threshold/lockup + gravel + dual-rumble rear wheelspin -> weak motor (high-freq)
    this.absPhase = (this.absPhase + dt * 18 * Math.PI * 2) % (Math.PI * 2);
    const absPulse = absActive ? (0.45 + 0.55 * Math.max(0, Math.sin(this.absPhase))) : 1;
    const effLock = brakeActive ? peakLock : 0;
    const scrubWeak = moving * fade(peakSlip, 0.58, 1.25) * 0.38;
    const lockWeak = moving * effLock * 0.62 * (!useTriggers ? absPulse : 1);
    const gravelWeak = offTrack ? moving * clamp(speed / 28) * 0.30 : 0;
    const rearWeak = !useTriggers ? moving * peakRearTraction * 0.38 * throttleEmphasis : 0;
    const weak = clamp(Math.max(lockWeak, scrubWeak + gravelWeak + rearWeak), 0, 0.88);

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
      try {
        Promise.resolve(act.playEffect("trigger-rumble", {
          startDelay: 0,
          duration: PULSE_MS,
          strongMagnitude: strong,
          weakMagnitude: weak,
          leftTrigger,
          rightTrigger,
        })).catch(() => {
          this._noTriggerRumble?.add(act);
          if (strong >= 0.015 || weak >= 0.015) {
            try {
              Promise.resolve(act.playEffect("dual-rumble", {
                startDelay: 0,
                duration: PULSE_MS,
                strongMagnitude: strong,
                weakMagnitude: weak,
              })).catch(() => {});
            } catch {}
          }
        });
      } catch {
        this._noTriggerRumble?.add(act);
        if (strong >= 0.015 || weak >= 0.015) {
          try {
            Promise.resolve(act.playEffect("dual-rumble", {
              startDelay: 0,
              duration: PULSE_MS,
              strongMagnitude: strong,
              weakMagnitude: weak,
            })).catch(() => {});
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
    try {
      Promise.resolve(act.playEffect("dual-rumble", {
        startDelay: 0,
        duration: PULSE_MS,
        strongMagnitude: strong,
        weakMagnitude: weak,
      })).catch(() => {});
    } catch {}
  }
}
