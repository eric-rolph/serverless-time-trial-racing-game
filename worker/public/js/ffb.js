// EXPERIMENTAL browser force feedback via WebHID (Chrome/Edge only).
//
// Speaks the Fanatec wheel-base protocol documented by the hid-fanatecff Linux
// driver (github.com/gotzl/hid-fanatecff): 7-byte output reports; constant
// force = [slot<<4|0x1, 0x08, lo, hi, 0, 0, 0x01] with the magnitude as
// unsigned-16 centered at 0x8000; init unlocks forces with three 0xf8 0x09
// commands. Torque source is the physics kernel's sim_ffb_torque() — the same
// rack-torque model desktop sims feed to DirectInput (docs/FFB.md).
//
// Firmware support varies. A sent command is not confirmation of the physical
// wheel's output. Keep a way to disable the base independently of the page.

const FANATEC_VID = 0x0eb7;
const SLOT = 1;
const NEUTRAL = 0x8000;
const REPORT_MS = 8;
const KEEPALIVE_MS = 50;
const STALE_MS = 100;

const INIT_REPORTS = Object.freeze([
  new Uint8Array([0xf8, 0x09, 0x01, 0x06, 0xff, 0x01, 0x00]),
  new Uint8Array([0xf8, 0x09, 0x01, 0x06, 0xff, 0x00, 0x00]),
  new Uint8Array([0xf8, 0x09, 0x01, 0x06, 0xff, 0x04, 0x00]),
]);
const DISABLE_REPORT = new Uint8Array([(SLOT << 4) | 0x3, 0x00, 0x80, 0x80, 0x00, 0x00, 0x01]);

// Same soft knee as client/src/ffb.rs. Preserve the linear response through
// 85%, then approach full output without boosting any part of the signal.
function softLimit(value) {
  const a = Math.abs(value);
  if (a <= 0.85) return value;
  return Math.sign(value) * (0.85 + 0.15 * Math.tanh((a - 0.85) / 0.15));
}

function smoothstep(x, lo, hi) {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

export class FanatecFFB {
  static supported() {
    return "hid" in navigator;
  }

  /** Must be called from a user gesture (button click). */
  static async connect() {
    const devices = await navigator.hid.requestDevice({ filters: [{ vendorId: FANATEC_VID }] });
    if (!devices.length) throw new Error("no device selected");
    // Prefer an interface that exposes output reports.
    const device =
      devices.find((d) => d.collections.some((c) => c.outputReports?.length)) ?? devices[0];
    if (!device.opened) await device.open();
    const ffb = new FanatecFFB(device);
    await ffb.init();
    return ffb;
  }

  constructor(device) {
    this.device = device;
    this.reportId = device.collections.flatMap((c) => c.outputReports ?? [])[0]?.reportId ?? 0;
    this.lastSent = -Infinity;
    this.lastValue = null;
    this.stopped = false;
    this.command = 0; // signed, quantized command actually issued, [-1, 1]
    this.saturated = false; // pre-knee demand reached full scale
    this.gain = 0.8;
    // Simulated torque corresponding to full demand at unity gain. The
    // physical wheel base has its own torque setting.
    this.maxNm = 18.0;
    this.invert = false;
    // Configurable deadband boost [0, 0.25] (default 0 = pure DD; ~0.08..0.15 for gear/belt wheels)
    this.minForce = 0;
    // True steering-velocity damping & Seat-of-Pants yaw-rate gyro gains (inert until hints supplied)
    this.dampingGain = 1.0;
    this.gyroGain = 1.0;
    // Wrist-safe crash/impact torque slew limiter (Nm/s, active on tactile driving path; never slows unloading)
    this.impactSlewNmPerSec = 380;
    this.smoothed = 0;
    this.impulse = 0;
    this.seconds = 0;
    this.watchdog = null;
    this.pending = 0;
    // Pre-allocated 7-byte force report array + Uint8Array view (zero per-report GC allocations in writeForce/send)
    this._reportArr = [(SLOT << 4) | 0x1, 0x08, 0x00, 0x80, 0x00, 0x00, 0x01];
    this._reportBuf = new Uint8Array(this._reportArr);
    // Optional read-only 400 Hz tactile & dynamics state (strictly inert unless setTactileHints / sample hints are supplied)
    this._tactileKerb = 0;
    this._tactileUndersteer = 0;
    this._tactileSpeed = 0;
    this._tactileSteer = null;
    this._tactileRawSteer = null;
    this._tactileYawRate = 0;
    this._tactileLock = 0;
    this._tactileFrontUtil = 0;
    this._tactileActive = false;
    this._tactileImpulse = 0;
    this._usImpulse = 0;
    this._kerbHpPrev = 0;
    this._kerbHpOut = 0;
    this._lockPhase = 0;
    this._scrubPhase = 0;
    this._shiftKickNm = 0;
    this._prevSteer = null;
    this._steerVel = 0;
    this._prevMeanNm = 0;
    this._prevOutNm = 0;
    this._hasPrevOut = false;
    this.resetStats();
    // Input-axis decoding for WebHID devices lives in hid-input.js — app.js
    // registers this device there on connect, so torque and steering input
    // share one open HID connection.
  }

  async send(bytes) {
    ++this.pending;
    try {
      let payload;
      if (bytes instanceof Uint8Array) {
        payload = bytes;
      } else if (bytes === this._reportArr && this._reportBuf) {
        const u8 = this._reportBuf;
        for (let i = 0; i < 7; i++) u8[i] = bytes[i];
        payload = u8;
      } else {
        payload = new Uint8Array(bytes);
      }
      await this.device.sendReport(this.reportId, payload);
    } finally {
      --this.pending;
    }
  }

  resetStats() {
    this.peakNm = 0;
    this.activeSec = 0;
    this.saturatedSec = 0;
  }

  async init() {
    // Unlock sequence per hid-fanatecff (three variants of the 0xf8 0x09 cmd).
    for (let i = 0; i < INIT_REPORTS.length; i++) {
      await this.send(INIT_REPORTS[i]);
    }
  }

  /**
   * Optional read-only 400 Hz tactile & dynamics hints (zero-allocation):
   *   - kerbDelta: signed L-R front suspension/kerb delta (400 Hz high-passed, zero steady pull)
   *   - frontUndersteer: [0, 1] high-slip front grip washout (smoothly lightens steady torque)
   *   - speedMps: vehicle speed (m/s) for speed-gated damping, gyro, and kerb scaling
   *   - steer: optional normalized steering angle [-1, 1] (enables true steering-velocity damping)
   *   - yawRate: optional chassis angVelY (rad/s) for Seat-of-Pants yaw-rate gyro self-aligning feel
   *   - frontLock: optional [0, 1] front brake lockup shudder intensity (400 Hz signed integration)
   *   - rawSteer: optional unclamped rim steer (|rawSteer| > 1.0 engages progressive soft-lock bumpstop)
   *   - frontUtil: optional [0, 1.4] front tire grip utilization (26..38 Hz peak-grip scrub texture)
   *   - shiftDir: optional -1 | 0 | +1 sequential dogbox shift direction (18 ms tactile shift kick <= 0.65 Nm)
   * Strictly inert when omitted or all zero (preserves bit-exact raw rack-torque path).
   */
  setTactileHints(
    kerbDelta = 0,
    frontUndersteer = 0,
    speedMps = 0,
    steer = undefined,
    yawRate = 0,
    frontLock = 0,
    rawSteer = undefined,
    frontUtil = 0,
    shiftDir = 0,
  ) {
    const kd = Number.isFinite(kerbDelta) ? Math.max(-2, Math.min(2, kerbDelta)) : 0;
    const us = Number.isFinite(frontUndersteer) ? Math.max(0, Math.min(1, frontUndersteer)) : 0;
    const sp = Number.isFinite(speedMps) ? Math.max(0, Math.min(150, speedMps)) : 0;
    const st = Number.isFinite(steer) ? Math.max(-2.5, Math.min(2.5, steer)) : null;
    const yr = Number.isFinite(yawRate) ? Math.max(-8, Math.min(8, yawRate)) : 0;
    const lk = Number.isFinite(frontLock) ? Math.max(0, Math.min(1, frontLock)) : 0;
    const rs = Number.isFinite(rawSteer) ? Math.max(-2.5, Math.min(2.5, rawSteer)) : null;
    const fu = Number.isFinite(frontUtil) ? Math.max(0, Math.min(1.4, frontUtil)) : 0;
    const sd = Number.isFinite(shiftDir) ? (shiftDir > 0 ? 1 : shiftDir < 0 ? -1 : 0) : 0;
    this._tactileKerb = kd;
    this._tactileUndersteer = us;
    this._tactileSpeed = sp;
    this._tactileSteer = st;
    this._tactileYawRate = yr;
    this._tactileLock = lk;
    this._tactileRawSteer = rs;
    this._tactileFrontUtil = fu;
    if (sd !== 0) {
      this._shiftKickNm = sd > 0 ? 0.58 : -0.48;
    }
    this._tactileActive = kd !== 0 || us > 0 || sp > 0 || st !== null || yr !== 0 || lk > 0 || rs !== null || fu > 0 || Math.abs(this._shiftKickNm) > 1e-4;
  }

  /** Sample once per physics tick (400 Hz). No HID traffic in the normal hot path.
   *  Optional 3rd arg `hints` accepts `{ kerbDelta, frontUndersteer, speedMps, steer, yawRate, frontLock, rawSteer, frontUtil, shiftDir }`. */
  sample(torqueNm, dtSec, hints = null) {
    if (this.stopped) return;
    // Never let NaN reach bitwise packing: it becomes 0x0000 (full negative
    // force). Release immediately, even within the normal transmit interval.
    if (!Number.isFinite(torqueNm) || !Number.isFinite(dtSec) || dtSec <= 0 ||
        !Number.isFinite(this.gain) || this.gain <= 0 || this.gain > 1.5 ||
        !Number.isFinite(this.maxNm) || this.maxNm <= 0) {
      this.release();
      return;
    }
    if (hints && typeof hints === "object") {
      this.setTactileHints(
        hints.kerbDelta ?? 0,
        hints.frontUndersteer ?? 0,
        hints.speedMps ?? 0,
        hints.steer,
        hints.yawRate ?? 0,
        hints.frontLock ?? 0,
        hints.rawSteer,
        hints.frontUtil ?? 0,
        hints.shiftDir ?? 0,
      );
    }
    // Keep the original 120 Hz pole, now evaluated on the simulation clock.
    // Integrate *signed* torque so an oscillating kerb cannot become a steady
    // pull when the display happens to sample only one phase of the vibration.
    const dtClamped = Math.min(dtSec, 0.05);
    const k = 1 - Math.exp(-2 * Math.PI * 120 * dtClamped);
    this.smoothed += (torqueNm - this.smoothed) * k;
    this.impulse += this.smoothed * dtSec;
    this.seconds += dtSec;

    // True 400 Hz integration of tactile kerb impulse, lockup shudder, steering-velocity
    // damping, SoP yaw-rate gyro, and progressive soft-lock endstop (zero display-rate aliasing).
    if (this._tactileActive) {
      const spd = this._tactileSpeed;
      const moveGate = spd > 0 ? Math.min(1, spd / 12) : 1;
      const hiSp = Math.max(0, Math.min(1, (spd - 25) / 50));

      // 1. 400 Hz high-pass (~8 Hz) asymmetric kerb bump-steer pulse (zero steady camber pull)
      const hpAlpha = Math.exp(-2 * Math.PI * 8 * dtClamped);
      this._kerbHpOut = hpAlpha * (this._kerbHpOut + (this._tactileKerb - this._kerbHpPrev));
      this._kerbHpPrev = this._tactileKerb;
      const kerbNm = Math.max(-1.45, Math.min(1.45, this._kerbHpOut * 0.78 * moveGate));

      // 2. 400 Hz front brake lockup / flatspot shudder (signed zero-mean sine)
      let lockNm = 0;
      if (this._tactileLock > 0.02 && spd > 5) {
        const lockHz = 16 + Math.min(10, spd * 0.14);
        this._lockPhase = (this._lockPhase + dtClamped * 2 * Math.PI * lockHz) % (Math.PI * 2);
        lockNm = Math.sin(this._lockPhase) * 0.78 * this._tactileLock * moveGate;
      }

      // 3. 400 Hz Seat-of-Pants (SoP) yaw-rate gyro: +angVelY (left yaw / right tail slide)
      //    adds +Nm (pushes wheel RIGHT into countersteer, naturally leading oversteer catches).
      let gyroNm = 0;
      const gGain = Number.isFinite(this.gyroGain) ? Math.max(0, Math.min(2, this.gyroGain)) : 1;
      if (this._tactileYawRate !== 0 && gGain > 0) {
        const rawGyro = this._tactileYawRate * (0.45 + 0.55 * hiSp) * moveGate * 1.15 * gGain;
        gyroNm = Math.max(-2.8, Math.min(2.8, rawGyro));
      }

      // 4. True steering-velocity damping (+steerVel turning left -> +Nm opposing motion)
      let dampNm = 0;
      const st = this._tactileSteer !== null ? this._tactileSteer : this._tactileRawSteer;
      if (st !== null) {
        if (this._prevSteer !== null) {
          const rawVel = (st - this._prevSteer) / Math.max(dtClamped, 1e-4);
          const velAlpha = 1 - Math.exp(-2 * Math.PI * 35 * dtClamped);
          this._steerVel += (Math.max(-18, Math.min(18, rawVel)) - this._steerVel) * velAlpha;
        }
        this._prevSteer = st;
        const dGain = Number.isFinite(this.dampingGain) ? Math.max(0, Math.min(2, this.dampingGain)) : 1;
        if (dGain > 0) {
          const dampCoeff = (0.18 + 0.42 * hiSp) * dGain;
          dampNm = Math.max(-2.4, Math.min(2.4, this._steerVel * dampCoeff));
        }
      }

      // 5. Progressive soft-lock bumpstop spring + one-way endstop damper past |rawSteer| > 1.0
      let bumpstopNm = 0;
      const rawSt = this._tactileRawSteer !== null ? this._tactileRawSteer : this._tactileSteer;
      if (rawSt !== null) {
        const absRaw = Math.abs(rawSt);
        if (absRaw > 1.0) {
          const ex = absRaw - 1.0;
          const sign = Math.sign(rawSt);
          const springNm = sign * Math.min(this.maxNm * 1.15, ex * 38 + ex * ex * 110);
          const intoStopVel = Math.max(0, sign * this._steerVel);
          const stopDampNm = sign * Math.min(4.0, intoStopVel * 0.85);
          bumpstopNm = springNm + stopDampNm;
        }
      }

      // 6. 400 Hz peak-grip front-tire scrub texture (26..38 Hz; lightens before understeer washout)
      let scrubNm = 0;
      if (this._tactileFrontUtil > 0.82 && moveGate > 0.05) {
        const scrubHz = 26 + Math.min(12, spd * 0.16);
        this._scrubPhase = (this._scrubPhase + dtClamped * 2 * Math.PI * scrubHz) % (Math.PI * 2);
        scrubNm = Math.sin(this._scrubPhase)
          * 0.42
          * smoothstep(this._tactileFrontUtil, 0.82, 0.98)
          * (1 - 0.55 * this._tactileUndersteer)
          * moveGate;
      }

      // 7. Crisp 18 ms sequential dogbox shift impulse (strictly <= 0.65 Nm)
      let shiftNm = 0;
      if (Math.abs(this._shiftKickNm) > 1e-4) {
        shiftNm = Math.max(-0.65, Math.min(0.65, this._shiftKickNm));
        this._shiftKickNm *= Math.exp(-dtClamped / 0.018);
        if (Math.abs(this._shiftKickNm) < 1e-4) this._shiftKickNm = 0;
      }

      this._tactileImpulse += (kerbNm + lockNm + gyroNm + dampNm + bumpstopNm + scrubNm + shiftNm) * dtSec;
      this._usImpulse += this._tactileUndersteer * dtSec;
    }

    if (!Number.isFinite(this.impulse) || !Number.isFinite(this.smoothed / this.maxNm * this.gain)) {
      this.release();
    }
  }

  /** One output opportunity per frame, including samples from skipped frames. */
  flush() {
    if (this.stopped || !this.seconds) return;
    const now = performance.now();
    // Drop accumulated catch-up ticks rather than replaying stale impacts.
    if (this.seconds > STALE_MS / 1000 + 1e-9) return this.release();
    // Do not queue additional force behind a slow write. Release reports
    // bypass this gate, including if the transport itself has stalled.
    if (this.pending || now - this.lastSent < REPORT_MS) return;
    const seconds = this.seconds;
    const meanNm = this.impulse / seconds;
    const meanTactileNm = this._tactileImpulse / seconds;
    const meanUs = this._usImpulse / seconds;
    this.impulse = this.seconds = 0;
    this._tactileImpulse = this._usImpulse = 0;

    let effNm = meanNm;
    if (this._tactileActive) {
      // Smooth high-slip front understeer lightness (up to 22% steady-torque dropoff)
      const usScale = 1 - 0.22 * meanUs * meanUs;
      // Fallback high-speed straight-line damping ONLY when caller did not supply steering angle
      let dampFallbackNm = 0;
      if (this._tactileSteer === null && this._tactileRawSteer === null) {
        const hiSp = Math.max(0, Math.min(1, (this._tactileSpeed - 35) / 40));
        const centerMask = Math.max(0, 1 - Math.abs(meanNm) / 4.0);
        dampFallbackNm = -Math.max(-0.6, Math.min(0.6, (meanNm - this._prevMeanNm) * 0.14 * hiSp * centerMask));
      }
      effNm = meanNm * usScale + meanTactileNm + dampFallbackNm;
      this._prevMeanNm = meanNm;

      // Safe impact torque slew limiter (protects wrists on sudden crash spikes
      // while never slowing wheel unloading back toward zero).
      const slew = Number.isFinite(this.impactSlewNmPerSec) && this.impactSlewNmPerSec > 0
        ? this.impactSlewNmPerSec
        : Infinity;
      if (this._hasPrevOut && slew < Infinity) {
        const prev = this._prevOutNm;
        const delta = effNm - prev;
        const towardZero = Math.abs(effNm) < Math.abs(prev) && effNm * prev >= 0;
        if (!towardZero) {
          const maxStep = slew * Math.max(seconds, REPORT_MS * 0.001);
          if (Math.abs(delta) > maxStep) {
            effNm = prev + Math.sign(delta) * maxStep;
          }
        }
      }
      this._prevOutNm = effNm;
      this._hasPrevOut = true;
    }

    // Base sign −1: the kernel's rack-torque convention lands opposite the
    // Fanatec constant-force direction (user-verified on a CSL DD, matching
    // the rig steering-axis flip in input.js). `invert` stays a relative
    // flip for bases that differ.
    const demand = (effNm / this.maxNm) * this.gain * (this.invert ? 1 : -1);
    if (!Number.isFinite(demand)) return this.neutral();
    const saturated = Math.abs(demand) >= 1;
    // Time-weight each interval before deadband suppression. Prolonged
    // clipping matters even when no change is required on the wire.
    this.peakNm = Math.max(this.peakNm, Math.abs(effNm));
    this.activeSec += seconds;
    if (saturated) this.saturatedSec += seconds;
    let shaped = softLimit(demand);
    const mf = Number.isFinite(this.minForce) ? Math.max(0, Math.min(0.25, this.minForce)) : 0;
    if (mf > 0) {
      const absS = Math.abs(shaped);
      if (absS > 1e-4) {
        const ramp = Math.min(1, absS / 0.015);
        shaped = Math.sign(shaped) * (mf * ramp + (1 - mf) * absS);
      }
    }
    const u16 = NEUTRAL + Math.round(shaped * 32767);
    if (this.lastValue !== null && this.saturated === saturated &&
        (u16 === NEUTRAL) === (this.lastValue === NEUTRAL) &&
        Math.abs(u16 - this.lastValue) < 64 && now - this.lastSent < KEEPALIVE_MS) {
      return; // unchanged within deadband — 50 ms keepalive still applies
    }
    this.writeForce(u16, saturated, now);
  }

  // Also accept a single sample for hosts that already aggregate per frame.
  update(torqueNm, dtSec, hints = null) {
    this.sample(torqueNm, dtSec, hints);
    this.flush();
  }

  writeForce(u16, saturated, now) {
    this.command = (u16 - NEUTRAL) / 32767;
    this.saturated = saturated;
    this.lastValue = u16;
    this.lastSent = now;
    // Best effort only. Browser timers cannot protect against a blocked
    // event loop or failed USB transport. Never synthesize continuing force.
    clearTimeout(this.watchdog);
    this.watchdog = u16 === NEUTRAL ? null : setTimeout(() => this.neutral(), STALE_MS);
    const arr = this._reportArr ?? (this._reportArr = [(SLOT << 4) | 0x1, 0x08, 0, 0, 0x00, 0x00, 0x01]);
    arr[2] = u16 & 0xff;
    arr[3] = (u16 >> 8) & 0xff;
    this.send(arr).catch(() => {
      // A rejected write must not leave us suppressing the next release.
      this.lastValue = null;
      if (u16 !== NEUTRAL) this.neutral();
    });
  }

  // Inactive frames, invalid input and standstill must discard the entire
  // filter history, including any ticks waiting for the next transmit slot.
  release() {
    this.impulse = this.seconds = this.smoothed = 0;
    this._tactileImpulse = this._usImpulse = 0;
    this._kerbHpPrev = this._kerbHpOut = this._prevMeanNm = 0;
    this._lockPhase = this._steerVel = this._prevOutNm = 0;
    this._scrubPhase = this._shiftKickNm = this._tactileFrontUtil = 0;
    this._prevSteer = null;
    this._hasPrevOut = false;
    if (this.lastValue !== NEUTRAL) this.neutral();
  }

  // Bypass the rate limiter when losing focus. A hidden tab may never
  // receive another animation frame on which to release the wheel.
  neutral() {
    if (this.stopped) return;
    this.impulse = this.seconds = this.smoothed = 0;
    this._tactileImpulse = this._usImpulse = 0;
    this._kerbHpPrev = this._kerbHpOut = this._prevMeanNm = 0;
    this._lockPhase = this._steerVel = this._prevOutNm = 0;
    this._scrubPhase = this._shiftKickNm = this._tactileFrontUtil = 0;
    this._prevSteer = null;
    this._hasPrevOut = false;
    this.writeForce(NEUTRAL, false, performance.now());
  }

  async stop() {
    if (this.stopped) return;
    // Render frames can still arrive while the disable report is pending.
    this.neutral();
    this.stopped = true;
    try {
      await this.send(DISABLE_REPORT); // disable slot
    } catch {
      /* device already gone */
    }
    try {
      await this.device.close();
    } catch {
      /* disconnected */
    }
  }
}
