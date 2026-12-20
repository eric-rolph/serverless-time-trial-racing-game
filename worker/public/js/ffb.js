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
    this.smoothed = 0;
    this.impulse = 0;
    this.seconds = 0;
    this.watchdog = null;
    this.pending = 0;
    // Pre-allocated 7-byte force report array + Uint8Array view (zero per-report GC allocations in writeForce/send)
    this._reportArr = [(SLOT << 4) | 0x1, 0x08, 0x00, 0x80, 0x00, 0x00, 0x01];
    this._reportBuf = new Uint8Array(this._reportArr);
    // Optional read-only tactile micro-texture state (strictly inert unless setTactileHints is called with non-zero hints)
    this._tactileKerb = 0;
    this._tactileUndersteer = 0;
    this._tactileSpeed = 0;
    this._tactileActive = false;
    this._kerbHpPrev = 0;
    this._kerbHpOut = 0;
    this._prevMeanNm = 0;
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
   * Optional read-only tactile micro-texture hints (zero-allocation):
   *   - kerbDelta: signed L-R front suspension/kerb delta (high-passed so steady camber never pulls)
   *   - frontUndersteer: [0, 1] high-slip front grip washout (smoothly lightens steady torque)
   *   - speedMps: vehicle speed (m/s) for subtle high-speed straight-line center damping
   * Strictly inert when omitted or all zero (preserves bit-exact raw rack-torque path).
   */
  setTactileHints(kerbDelta = 0, frontUndersteer = 0, speedMps = 0) {
    const kd = Number.isFinite(kerbDelta) ? Math.max(-2, Math.min(2, kerbDelta)) : 0;
    const us = Number.isFinite(frontUndersteer) ? Math.max(0, Math.min(1, frontUndersteer)) : 0;
    const sp = Number.isFinite(speedMps) ? Math.max(0, Math.min(150, speedMps)) : 0;
    this._tactileKerb = kd;
    this._tactileUndersteer = us;
    this._tactileSpeed = sp;
    this._tactileActive = kd !== 0 || us > 0 || sp > 0;
  }

  /** Sample once per physics tick. No HID traffic in the normal hot path. */
  sample(torqueNm, dtSec) {
    if (this.stopped) return;
    // Never let NaN reach bitwise packing: it becomes 0x0000 (full negative
    // force). Release immediately, even within the normal transmit interval.
    if (!Number.isFinite(torqueNm) || !Number.isFinite(dtSec) || dtSec <= 0 ||
        !Number.isFinite(this.gain) || this.gain <= 0 || this.gain > 1.5 ||
        !Number.isFinite(this.maxNm) || this.maxNm <= 0) {
      this.release();
      return;
    }
    // Keep the original 120 Hz pole, now evaluated on the simulation clock.
    // Integrate *signed* torque so an oscillating kerb cannot become a steady
    // pull when the display happens to sample only one phase of the vibration.
    const k = 1 - Math.exp(-2 * Math.PI * 120 * Math.min(dtSec, 0.05));
    this.smoothed += (torqueNm - this.smoothed) * k;
    this.impulse += this.smoothed * dtSec;
    this.seconds += dtSec;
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
    this.impulse = this.seconds = 0;

    let effNm = meanNm;
    if (this._tactileActive) {
      // 1. High-pass (~8 Hz) asymmetric kerb bump-steer pulse (zero steady pull)
      const hpAlpha = Math.exp(-2 * Math.PI * 8 * seconds);
      this._kerbHpOut = hpAlpha * (this._kerbHpOut + (this._tactileKerb - this._kerbHpPrev));
      this._kerbHpPrev = this._tactileKerb;
      const moveGate = this._tactileSpeed > 0 ? Math.min(1, this._tactileSpeed / 12) : 1;
      const kerbNm = Math.max(-1.35, Math.min(1.35, this._kerbHpOut * 0.72 * moveGate));
      // 2. Smooth high-slip front understeer lightness (up to 22% steady-torque dropoff)
      const us = this._tactileUndersteer;
      const usScale = 1 - 0.22 * us * us;
      // 3. Subtle high-speed straight-line micro-chatter damping near center (> 35 m/s)
      const hiSp = Math.max(0, Math.min(1, (this._tactileSpeed - 35) / 40));
      const centerMask = Math.max(0, 1 - Math.abs(meanNm) / 4.0);
      const dampNm = -Math.max(-0.6, Math.min(0.6, (meanNm - this._prevMeanNm) * 0.14 * hiSp * centerMask));
      effNm = meanNm * usScale + kerbNm + dampNm;
      this._prevMeanNm = meanNm;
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
    const u16 = NEUTRAL + Math.round(softLimit(demand) * 32767);
    if (this.lastValue !== null && this.saturated === saturated &&
        (u16 === NEUTRAL) === (this.lastValue === NEUTRAL) &&
        Math.abs(u16 - this.lastValue) < 64 && now - this.lastSent < KEEPALIVE_MS) {
      return; // unchanged within deadband — 50 ms keepalive still applies
    }
    this.writeForce(u16, saturated, now);
  }

  // Also accept a single sample for hosts that already aggregate per frame.
  update(torqueNm, dtSec) {
    this.sample(torqueNm, dtSec);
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
    this._kerbHpPrev = this._kerbHpOut = this._prevMeanNm = 0;
    if (this.lastValue !== NEUTRAL) this.neutral();
  }

  // Bypass the rate limiter when losing focus. A hidden tab may never
  // receive another animation frame on which to release the wheel.
  neutral() {
    if (this.stopped) return;
    this.impulse = this.seconds = this.smoothed = 0;
    this._kerbHpPrev = this._kerbHpOut = this._prevMeanNm = 0;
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
