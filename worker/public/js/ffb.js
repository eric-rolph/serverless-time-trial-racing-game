// EXPERIMENTAL browser force feedback via WebHID (Chrome/Edge only).
//
// Decoupled 400 Hz FFB DSP core + pluggable WebHID transports:
//   1. Fanatec (vid 0x0eb7) — hid-fanatecff 7-byte slot protocol (CSL DD, DD1/DD2, CSW)
//   2. Standard USB HID PID Constant-Force (usagePage 0x0F) — Simucube, Moza,
//      Simagic, VRS, Asetek, Cammus, OpenFFBoard, Thrustmaster/Logitech PID
//   3. Logitech Classic / HID++ Constant-Force (vid 0x046d) — G29, G920, G923, G Pro
//
// Torque source is the physics kernel's sim_ffb_torque() — the same rack-torque
// model desktop sims feed to DirectInput (docs/FFB.md).
//
// Firmware support varies. A sent command is not confirmation of the physical
// wheel's output. Keep a way to disable the base independently of the page.

import { KERB_PULSE, kerbBeat, kerbGate, kerbUnder, receivers } from "./haptics.js";

const FANATEC_VID = 0x0eb7;
const LOGITECH_VID = 0x046d;
const PID_USAGE_PAGE = 0x000f;
const SLOT = 1;
const NEUTRAL = 0x8000;
const REPORT_MS = 8;
// On a living road (docs/FFB.md, "Living road"): what is left of the kerb punch and of the suspension jolt, which were
// made for a road that gave the rack nothing, and the strength of the grain on bedded-in asphalt at 4 kN and speed [C].
const LIVING_KERB = 0.4, LIVING_JOLT = 0.5, GRAIN_NM = 0.09;
// The voice of each kind of kerb on a living road, in the order of haptics.js: flat paint, teeth, rumble strip, sausage.
// Strength at 4 kN on the tyre in N m, and whole swings in each knock, so that none leaves a pull behind; the strip has no
// knocks but a pitch, 30 Hz at walking pace and 36 from 250 km/h on. All of it lies between 20 and 40 Hz, where a hundred
// reports a second still carry it [C].
const KERB_VOICE = Object.freeze([
  null,
  { nm: 0.14, swings: 1 },
  { nm: 0.70, swings: 2 },
  { nm: 0.65, hz: 30, more: 6 },
  { nm: 1.00, swings: 1 },
]);
const KEEPALIVE_MS = 50;
const STALE_MS = 100;
const IMPACT_SLEW = 380; // simulated N·m/s

// The AR-01 weighs 800 kg, so its rack is light in slow corners, and its wings
// press the front down so hard that the rack passes 25 Nm in fast ones. The
// curve lifts the light end and bends the heavy one towards a ceiling: the wheel
// still gets heavier with speed, and its loudest moment stays below the point
// where the output would flatten.
const RACK_LIFT = 1.25;
const RACK_BEND_NM = 16;
export function rackWeight(nm) {
  const x = nm / RACK_BEND_NM;
  return RACK_LIFT * nm / Math.sqrt(1 + x * x);
}

// Short signals: strength in Nm, frequency, length and number of beats. All of
// them swing around zero, so none can pull the wheel to a side.
const CUES = Object.freeze({
  wing: { nm: 0.55, hz: 34, sec: 0.07, beats: 1 },
  empty: { nm: 0.5, hz: 22, sec: 0.09, beats: 2 },
  limit: { nm: 1.1, hz: 15, sec: 0.14, beats: 2 },
});
const CUE_PAUSE_SEC = 0.07;

// USB HID PID 1.0 Usage IDs (Usage Page 0x000F)
const PID_U_SET_EFFECT = 0x000f0021;
const PID_U_EFFECT_BLOCK_IDX = 0x000f0022;
const PID_U_EFFECT_TYPE = 0x000f0025;
const PID_U_MAGNITUDE = 0x000f0070;
const PID_U_SET_CONST_FORCE = 0x000f0073;
const PID_U_EFFECT_OP = 0x000f0077;
const PID_U_EFFECT_OP_FIELD = 0x000f0078;
const PID_U_DEVICE_GAIN_REP = 0x000f007d;
const PID_U_DEVICE_GAIN = 0x000f007e;
const PID_U_BLOCK_LOAD = 0x000f0089;
const PID_U_DEVICE_CONTROL = 0x000f0096;
const PID_U_CREATE_EFFECT = 0x000f00ab;

export const FFB_FILTERS = Object.freeze([
  { vendorId: FANATEC_VID },
  { usagePage: PID_USAGE_PAGE },
  { vendorId: LOGITECH_VID },
]);

const INIT_REPORTS = Object.freeze([
  new Uint8Array([0xf8, 0x09, 0x01, 0x06, 0xff, 0x01, 0x00]),
  new Uint8Array([0xf8, 0x09, 0x01, 0x06, 0xff, 0x00, 0x00]),
  new Uint8Array([0xf8, 0x09, 0x01, 0x06, 0xff, 0x04, 0x00]),
]);
const DISABLE_REPORT = new Uint8Array([(SLOT << 4) | 0x3, 0x00, 0x80, 0x80, 0x00, 0x00, 0x01]);

// Logitech classic 7-byte wheel protocol (hid-lg4ff: G29, G920, G923, G27, DFGT)
const LG_AUTOCENTER_OFF = new Uint8Array([0xf5, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
const LG_STOP_ALL = new Uint8Array([0xf3, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

function hasUsagePage(collections, targetPage) {
  if (!Array.isArray(collections)) return false;
  for (let i = 0; i < collections.length; i++) {
    const c = collections[i];
    if (!c) continue;
    if (c.usagePage === targetPage) return true;
    if (c.children?.length && hasUsagePage(c.children, targetPage)) return true;
  }
  return false;
}

function collectHidReports(collections, outReports, featReports) {
  if (!Array.isArray(collections)) return;
  for (let i = 0; i < collections.length; i++) {
    const c = collections[i];
    if (!c) continue;
    const colUsage = c.usagePage != null && c.usage != null
      ? ((c.usagePage << 16) | c.usage) >>> 0
      : 0;
    if (Array.isArray(c.outputReports)) {
      for (let r = 0; r < c.outputReports.length; r++) {
        outReports.push({ report: c.outputReports[r], colUsage, usagePage: c.usagePage });
      }
    }
    if (Array.isArray(c.featureReports)) {
      for (let r = 0; r < c.featureReports.length; r++) {
        featReports.push({ report: c.featureReports[r], colUsage, usagePage: c.usagePage });
      }
    }
    if (c.children?.length) collectHidReports(c.children, outReports, featReports);
  }
}

function reportByteLength(report, fallback) {
  const items = report?.items;
  if (!Array.isArray(items) || !items.length) return fallback;
  let bits = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    bits += (it.reportSize || 0) * (it.reportCount || 0);
  }
  const bytes = Math.ceil(bits / 8);
  return bytes > 0 ? bytes : fallback;
}

function reportHasUsage(entry, usageFull) {
  if (entry.colUsage === usageFull) return true;
  const items = entry.report?.items;
  if (!Array.isArray(items)) return false;
  for (let i = 0; i < items.length; i++) {
    const us = items[i]?.usages;
    if (Array.isArray(us) && us.includes(usageFull)) return true;
  }
  return false;
}

function findItemLayout(report, usageFull) {
  const items = report?.items;
  if (!Array.isArray(items)) return null;
  let bitOff = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const size = it.reportSize || 0;
    const count = it.reportCount || 0;
    if (Array.isArray(it.usages) && it.usages.includes(usageFull)) {
      return {
        byteOffset: Math.floor(bitOff / 8),
        bitSize: size,
        logicalMinimum: Number.isFinite(it.logicalMinimum) ? it.logicalMinimum : -10000,
        logicalMaximum: Number.isFinite(it.logicalMaximum) ? it.logicalMaximum : 10000,
      };
    }
    bitOff += size * count;
  }
  return null;
}

/** Detect the optimal FFB wire protocol for a WebHID device descriptor. */
export function detectFFBProtocol(device) {
  if (!device) return "fanatec";
  if (device.vendorId === FANATEC_VID) return "fanatec";
  if (hasUsagePage(device.collections, PID_USAGE_PAGE)) return "pid";
  if (device.vendorId === LOGITECH_VID) return "logitech";
  return "fanatec";
}

function buildPidDescriptor(device, fallbackReportId) {
  const outReports = [];
  const featReports = [];
  collectHidReports(device?.collections, outReports, featReports);

  const pidOut = outReports.filter((e) => e.usagePage === PID_USAGE_PAGE);
  const searchOut = pidOut.length ? pidOut : outReports;

  const constEntry =
    searchOut.find((e) => reportHasUsage(e, PID_U_SET_CONST_FORCE) || reportHasUsage(e, PID_U_MAGNITUDE)) ??
    searchOut.find((e) => e.report?.reportId === 0x05) ??
    searchOut[0] ??
    null;
  const setEffectEntry =
    searchOut.find((e) => reportHasUsage(e, PID_U_SET_EFFECT) || reportHasUsage(e, PID_U_EFFECT_TYPE)) ??
    searchOut.find((e) => e.report?.reportId === 0x01 && e !== constEntry) ??
    null;
  const opEntry =
    searchOut.find((e) => reportHasUsage(e, PID_U_EFFECT_OP) || reportHasUsage(e, PID_U_EFFECT_OP_FIELD)) ??
    searchOut.find((e) => e.report?.reportId === 0x0a && e !== constEntry) ??
    null;
  const ctrlEntry =
    searchOut.find((e) => reportHasUsage(e, PID_U_DEVICE_CONTROL)) ??
    searchOut.find((e) => e.report?.reportId === 0x0c && e !== constEntry) ??
    null;
  const gainEntry =
    searchOut.find((e) => reportHasUsage(e, PID_U_DEVICE_GAIN_REP) || reportHasUsage(e, PID_U_DEVICE_GAIN)) ??
    searchOut.find((e) => e.report?.reportId === 0x0d && e !== constEntry) ??
    null;

  const createFeat = featReports.find((e) => reportHasUsage(e, PID_U_CREATE_EFFECT)) ?? null;
  const loadFeat = featReports.find((e) => reportHasUsage(e, PID_U_BLOCK_LOAD)) ?? null;

  const magLayout = constEntry ? findItemLayout(constEntry.report, PID_U_MAGNITUDE) : null;
  const idxLayout = constEntry ? findItemLayout(constEntry.report, PID_U_EFFECT_BLOCK_IDX) : null;
  const constBytes = Math.max(3, reportByteLength(constEntry?.report, 3));
  const magByteOffset = magLayout ? Math.min(constBytes - (magLayout.bitSize <= 8 ? 1 : 2), magLayout.byteOffset) : 1;
  const magBitSize = magLayout?.bitSize <= 8 ? 8 : 16;
  const magMin = magLayout ? magLayout.logicalMinimum : -10000;
  const magMax = magLayout ? magLayout.logicalMaximum : 10000;

  return {
    effectIndex: 1,
    constForceReportId: constEntry?.report?.reportId ?? fallbackReportId ?? 0x05,
    constBytes,
    idxByteOffset: idxLayout ? Math.min(constBytes - 1, idxLayout.byteOffset) : 0,
    magByteOffset,
    magBitSize,
    magMin,
    magMax,
    constBuf: new Uint8Array(constBytes),
    setEffectReportId: setEffectEntry?.report?.reportId ?? null,
    setEffectBytes: setEffectEntry ? Math.max(10, reportByteLength(setEffectEntry.report, 15)) : 15,
    opReportId: opEntry?.report?.reportId ?? null,
    opBytes: opEntry ? Math.max(3, reportByteLength(opEntry.report, 3)) : 3,
    ctrlReportId: ctrlEntry?.report?.reportId ?? null,
    ctrlBytes: ctrlEntry ? Math.max(1, reportByteLength(ctrlEntry.report, 1)) : 1,
    gainReportId: gainEntry?.report?.reportId ?? null,
    gainBytes: gainEntry ? Math.max(1, reportByteLength(gainEntry.report, 1)) : 1,
    createFeatId: createFeat?.report?.reportId ?? null,
    createFeatBytes: createFeat ? Math.max(1, reportByteLength(createFeat.report, 1)) : 1,
    loadFeatId: loadFeat?.report?.reportId ?? null,
  };
}

// Same soft knee as client/src/ffb.rs. Preserve the linear response through
// 85%, then approach full output without boosting any part of the signal.
function softLimit(value) {
  const a = Math.abs(value);
  if (a <= 0.85) return value;
  return Math.sign(value) * (0.85 + 0.15 * Math.tanh((a - 0.85) / 0.15));
}

function forceValue(demand, floor) {
  let shaped = softLimit(demand);
  const magnitude = Math.abs(shaped);
  if (floor > 0 && magnitude > 1e-4) {
    const ramp = Math.min(1, magnitude / 0.015);
    shaped = Math.sign(shaped) * (floor * ramp + (1 - floor) * magnitude);
  }
  return NEUTRAL + Math.round(shaped * 32767);
}

function smoothstep(x, lo, hi) {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

// Force supplements the rack only when a wheel is actually turning on
// the ground. Preserve the old peak budget and mirror opposite sides.
function wheelImpulse(contact, i, flat, damage) {
  const roll = contact.roll[i], angle = contact.spin[i];
  if (!(roll > 0) || !Number.isFinite(angle)) return 0;
  const severity = Math.max(flat, damage * (i < 2 ? .85 : .5));
  if (!(severity > .01)) return 0;
  // Spread the narrow suspension impulse over the rim's lower bandwidth.
  // The peak is still spin zero. The cubic's full-turn mean is 5/16.
  const u = .5 + .5 * Math.cos(angle);
  return (u * u * u - .3125) * severity * Math.min(1, roll);
}

export class FanatecFFB {
  static supported() {
    return typeof navigator !== "undefined" && "hid" in navigator;
  }

  static detectProtocol(device) {
    return detectFFBProtocol(device);
  }

  /** Must be called from a user gesture (button click). */
  static async connect() {
    const devices = await navigator.hid.requestDevice({ filters: FFB_FILTERS });
    if (!devices.length) throw new Error("no device selected");
    // Prefer an interface that exposes USB HID PID or standard output reports.
    const device =
      devices.find((d) =>
        hasUsagePage(d.collections, PID_USAGE_PAGE) &&
        d.collections?.some((c) => c.outputReports?.length),
      ) ??
      devices.find((d) => d.collections?.some((c) => c.outputReports?.length)) ??
      devices[0];
    if (!device.opened) await device.open();
    const ffb = new FanatecFFB(device);
    await ffb.init();
    return ffb;
  }

  constructor(device) {
    this.device = device;
    const allOut = device.collections?.flatMap((c) => c.outputReports ?? []) ?? [];
    this.reportId = allOut[0]?.reportId ?? 0;
    this.protocol = detectFFBProtocol(device);
    this.vendorLabel =
      this.protocol === "pid" ? "USB HID PID" :
      this.protocol === "logitech" ? "Logitech" : "Fanatec";
    this._pid = this.protocol === "pid" ? buildPidDescriptor(device, this.reportId) : null;
    if (this._pid) this.reportId = this._pid.constForceReportId;
    this.lastSent = -Infinity;
    this.lastValue = null;
    this._lastDemand = null;
    this._previousDemand = null;
    this._demandAt = -Infinity;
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
    // Pure rack mode: when true, bypasses synthetic kerb/lockup/scrub/understeer/gyro cues.
    this.pureRack = false;
    // A circuit with a living road (track feature bit 4): the road itself now reaches the rack through the tyres, so
    // the two cues that stood in for it are turned down (LIVING_KERB, LIVING_JOLT), and the grain of the surface, too
    // fine for the report rate, gets a small voice of its own. The app sets both before each sample().
    this.livingRoad = false;
    this.roadTexture = 0; // sim.tireTexture() of the front tyres, mean: 1 = bedded-in asphalt
    this.frontLoadN = 0; // mean load of the front tyres (N)
    this._texPhase = this._texDrift = 0;
    this.kerb = 0; // kind of kerb under the front tyre that presses harder on one (haptics.js, kerbUnder), 0 = none
    this.kerbSide = 0; // -1 = under the right tyre, +1 = under the left one
    this.kerbLoadN = 0;
    this._kerbKind = this._kerbEnv = this._kerbBeats = this._kerbPhase = 0;
    // What the wheel's path really carries: reports per second and how long a write takes, measured as they go out.
    this.reportHz = 0;
    this.writeMs = 0;
    // True steering-velocity damping & Seat-of-Pants yaw-rate gyro gains (inert until hints supplied)
    this.dampingGain = 1.0;
    this.gyroGain = 1.0;
    // Limit rising simulated torque on the driving path. Physical torque depends on the base.
    this.impactSlewNmPerSec = IMPACT_SLEW;
    this.smoothed = 0;
    this.impulse = 0;
    this.seconds = 0;
    this._bufferedAt = null;
    this.watchdog = null;
    this.pending = 0;
    // Live FFB headroom & clipping telemetry (smoothed 0..1)
    this.lastClipFrac = 0;
    this.lastLoadFrac = 0;
    // Decoupled 125–200 Hz WebHID pump state (zero allocations; auto-cleaned on disconnect/stop)
    this._pumpTimer = null;
    this._pumpIntervalMs = REPORT_MS;
    this._reportMs = REPORT_MS;
    this._onHidDisconnect = null;
    // Pre-allocated transport report buffers (zero per-report GC allocations in writeForce/send)
    this._reportArr = [(SLOT << 4) | 0x1, 0x08, 0x00, 0x80, 0x00, 0x00, 0x01];
    this._reportBuf = new Uint8Array(this._reportArr);
    this._lgReportBuf = new Uint8Array([0x11, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00]);
    // Optional read-only 400 Hz tactile & dynamics state (strictly inert unless setTactileHints / sample hints are supplied)
    this._tactileKerb = 0;
    this._tactileUndersteer = 0;
    this._tactileSpeed = 0;
    this._tactileSteer = null;
    this._tactileRawSteer = null;
    this._tactileYawRate = 0;
    this._tactileLock = 0;
    this._tactileFrontUtil = 0;
    this._tactileSuspBump = 0;
    this._wheelContact = null;
    this._wheelDmg = new Float32Array(4);
    this._flatSpot = new Float32Array(4);
    this._hasWheelImperfection = false;
    this._prevSuspBump = 0;
    this._suspBumpJolt = 0;
    this._suspBumpDir = 1;
    this._suspBumpPhase = 0;
    this._tactileActive = false;
    this._tactileImpulse = 0;
    this._usImpulse = 0;
    this._kerbHpPrev = 0;
    this._kerbHpOut = 0;
    this._lockPhase = 0;
    this._scrubPhase = 0;
    this._shiftKickNm = 0;
    this._cue = null;
    this._cueSec = 0;
    this._rimNm = 0;
    this._rimSource = null;
    this._rimAt = null;
    this._prevSteer = null;
    this._steerVel = 0;
    this._prevMeanNm = 0;
    this._prevOutNm = 0;
    this._driveNm = 0;
    this._hasPrevOut = false;
    receivers.wheel = this;
    this.resetStats();
    // Input-axis decoding for WebHID devices lives in hid-input.js — app.js
    // registers this device there on connect, so torque and steering input
    // share one open HID connection.
  }

  async send(bytes, reportId = this.reportId) {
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
      const began = performance.now();
      await this.device.sendReport(reportId, payload);
      const took = performance.now() - began;
      this.writeMs += ((Number.isFinite(took) ? took : 0) - this.writeMs) * (this.writeMs ? 0.05 : 1);
    } finally {
      --this.pending;
    }
  }

  resetStats() {
    this.peakNm = 0;
    this.activeSec = 0;
    this.saturatedSec = 0;
    this.lastClipFrac = 0;
    this.lastLoadFrac = 0;
  }

  get highRatePumpActive() {
    return this._pumpTimer !== null;
  }

  /** Give buffered samples an output opportunity between rendered frames.
   *  The timer cannot create fresh physics samples or guarantee a device rate. */
  startHighRatePump(intervalMs = 5) {
    this.stopHighRatePump();
    if (this.stopped || !this.device || typeof setInterval !== "function") return false;
    const ms = Number.isFinite(intervalMs) ? Math.max(4, Math.min(20, Math.round(intervalMs))) : 5;
    this._pumpIntervalMs = ms;
    this._reportMs = Math.max(4, Math.min(REPORT_MS, ms));
    if (typeof navigator !== "undefined" && navigator.hid?.addEventListener) {
      this._onHidDisconnect = (ev) => {
        if (!ev || ev.device === this.device) {
          this.stopHighRatePump();
        }
      };
      navigator.hid.addEventListener("disconnect", this._onHidDisconnect);
    }
    this._pumpTimer = setInterval(() => {
      if (this.stopped || !this.device || this.device.opened === false) {
        this.stopHighRatePump();
        return;
      }
      if (this.seconds > 0) {
        this.flush();
      }
    }, ms);
    return true;
  }

  stopHighRatePump() {
    if (this._pumpTimer !== null) {
      clearInterval(this._pumpTimer);
      this._pumpTimer = null;
    }
    this._reportMs = REPORT_MS;
    if (this._onHidDisconnect && typeof navigator !== "undefined" && navigator.hid?.removeEventListener) {
      navigator.hid.removeEventListener("disconnect", this._onHidDisconnect);
    }
    this._onHidDisconnect = null;
  }

  async init() {
    if (this.protocol === "pid" && this._pid) {
      const p = this._pid;
      try {
        if (p.ctrlReportId != null) {
          const resetBuf = new Uint8Array(p.ctrlBytes);
          resetBuf[0] = 0x04; // PID Device Control: Device Reset
          await this.send(resetBuf, p.ctrlReportId);
          resetBuf[0] = 0x01; // PID Device Control: Enable Actuators
          await this.send(resetBuf, p.ctrlReportId);
        }
      } catch { /* optional control report */ }
      try {
        if (p.gainReportId != null) {
          const gainBuf = new Uint8Array(p.gainBytes);
          gainBuf[0] = 0xff;
          if (gainBuf.length >= 2) gainBuf[1] = 0xff;
          await this.send(gainBuf, p.gainReportId);
        }
      } catch { /* optional device gain */ }
      try {
        if (p.createFeatId != null && typeof this.device.sendFeatureReport === "function") {
          const createBuf = new Uint8Array(p.createFeatBytes);
          createBuf[0] = 0x01; // Constant Force effect type
          await this.device.sendFeatureReport(p.createFeatId, createBuf);
          if (p.loadFeatId != null && typeof this.device.receiveFeatureReport === "function") {
            const loadView = await this.device.receiveFeatureReport(p.loadFeatId);
            if (loadView && loadView.byteLength >= 1) {
              const allocated = loadView.getUint8(0);
              if (allocated >= 1 && allocated <= 40) p.effectIndex = allocated;
            }
          }
        }
      } catch { /* firmware uses implicit slot 1 */ }
      try {
        if (p.setEffectReportId != null) {
          const effBuf = new Uint8Array(p.setEffectBytes);
          effBuf[0] = p.effectIndex;
          effBuf[1] = 0x01; // Constant Force
          effBuf[2] = 0xff; // Infinite duration lo
          effBuf[3] = 0xff; // Infinite duration hi
          if (effBuf.length > 8) effBuf[8] = 0xff; // Gain = 100%
          if (effBuf.length > 9) effBuf[9] = 0xff; // Trigger button = none
          if (effBuf.length > 10) effBuf[10] = 0x04; // Direction Enable / Axis X
          await this.send(effBuf, p.setEffectReportId);
        }
      } catch { /* optional set-effect */ }
      try {
        if (p.opReportId != null) {
          const opBuf = new Uint8Array(p.opBytes);
          opBuf[0] = p.effectIndex;
          opBuf[1] = 0x01; // Op Effect Start
          opBuf[2] = 0x01; // Loop count = 1
          await this.send(opBuf, p.opReportId);
        }
      } catch { /* optional effect start */ }
      this._packPidConstForce(0);
      await this.send(p.constBuf, p.constForceReportId);
      return;
    }
    if (this.protocol === "logitech") {
      // Disable Logitech hardware autocenter spring & clear active force slots
      await this.send(LG_AUTOCENTER_OFF);
      await this.send(LG_STOP_ALL);
      return;
    }
    // Unlock sequence per hid-fanatecff (three variants of the 0xf8 0x09 cmd).
    for (let i = 0; i < INIT_REPORTS.length; i++) {
      await this.send(INIT_REPORTS[i]);
    }
  }

  _packPidConstForce(cmd) {
    const p = this._pid;
    const buf = p.constBuf;
    buf.fill(0);
    buf[p.idxByteOffset] = p.effectIndex & 0xff;
    const clamped = Math.max(-1, Math.min(1, cmd));
    const scale = clamped >= 0 ? p.magMax : -p.magMin;
    const raw = Math.max(p.magMin, Math.min(p.magMax, Math.round(clamped * scale)));
    if (p.magBitSize === 8) {
      buf[p.magByteOffset] = raw & 0xff;
    } else {
      buf[p.magByteOffset] = raw & 0xff;
      buf[p.magByteOffset + 1] = (raw >> 8) & 0xff;
    }
    return buf;
  }

  /**
   * Optional read-only 400 Hz tactile & dynamics hints (zero-allocation):
   *   - kerbDelta: signed L-R front suspension/kerb delta (400 Hz high-passed, zero steady pull)
   *   - frontUndersteer: [0, 1] high-slip front grip washout (smoothly lightens steady torque)
   *   - speedMps: vehicle speed (m/s) for speed-gated damping, gyro, and kerb scaling
   *   - steer: normalized steering command, also used by legacy hosts without rawSteer
   *   - yawRate: optional chassis angVelY (rad/s) for Seat-of-Pants yaw-rate gyro self-aligning feel
   *   - frontLock: optional [0, 1] front brake lockup shudder intensity (400 Hz signed integration)
   *   - rawSteer: local rim position including overtravel, null on loss of the steering device
   *   - frontUtil: optional [0, 1.4] front tire grip utilization (26..38 Hz peak-grip scrub texture)
   *   - shiftDir: optional -1 | 0 | +1 sequential dogbox shift direction (18 ms tactile shift kick <= 0.65 Nm)
   *   - wheelDamage: optional 4-element array [FR, FL, RR, RL] or scalar [0, 1] for wheel-phase damage thump
   *   - flatSpotSev: optional 4-element array [FR, FL, RR, RL] or scalar [0, 1] for wheel-phase flat-spot thump
   *   - bumpstop: optional [0, 1] suspension bottoming / packer jolt intensity
   *   - wheelContact: measured roll gates and spin angles from this tick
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
    wheelDamage = null,
    flatSpotSev = null,
    bumpstop = 0,
    wheelContact = null,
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
    const bs = Number.isFinite(bumpstop) ? Math.max(0, Math.min(1, bumpstop)) : 0;
    this._tactileKerb = kd;
    this._tactileUndersteer = us;
    this._tactileSpeed = sp;
    this._tactileSteer = st;
    this._tactileYawRate = yr;
    this._tactileLock = lk;
    this._tactileRawSteer = rs;
    // An omitted field is a single-channel host. Explicit null or an
    // invalid reading disconnects the damper, even when the car is turning.
    const source = rs !== null ? "rim" : rawSteer === undefined && st !== null ? "command" : null;
    if (source !== this._rimSource) {
      this._rimSource = source;
      this._prevSteer = null;
      this._steerVel = 0;
    }
    this._tactileFrontUtil = fu;
    this._tactileSuspBump = bs;
    this._wheelContact = wheelContact?.roll?.length === 4 && wheelContact?.spin?.length === 4 ? wheelContact : null;

    let maxImp = 0;
    const wdArr = this._wheelDmg;
    if (typeof wheelDamage === "number") {
      const v = Number.isFinite(wheelDamage) ? Math.max(0, Math.min(1, wheelDamage)) : 0;
      wdArr[0] = wdArr[1] = wdArr[2] = wdArr[3] = v;
      if (v > maxImp) maxImp = v;
    } else if (wheelDamage && wheelDamage.length >= 4) {
      for (let i = 0; i < 4; i++) {
        const v = Number.isFinite(wheelDamage[i]) ? Math.max(0, Math.min(1, wheelDamage[i])) : 0;
        wdArr[i] = v;
        if (v > maxImp) maxImp = v;
      }
    } else if (wdArr) {
      wdArr[0] = wdArr[1] = wdArr[2] = wdArr[3] = 0;
    }

    const fsArr = this._flatSpot;
    if (typeof flatSpotSev === "number") {
      const v = Number.isFinite(flatSpotSev) ? Math.max(0, Math.min(1, flatSpotSev)) : 0;
      fsArr[0] = fsArr[1] = fsArr[2] = fsArr[3] = v;
      if (v > maxImp) maxImp = v;
    } else if (flatSpotSev && flatSpotSev.length >= 4) {
      for (let i = 0; i < 4; i++) {
        const v = Number.isFinite(flatSpotSev[i]) ? Math.max(0, Math.min(1, flatSpotSev[i])) : 0;
        fsArr[i] = v;
        if (v > maxImp) maxImp = v;
      }
    } else if (fsArr) {
      fsArr[0] = fsArr[1] = fsArr[2] = fsArr[3] = 0;
    }
    this._hasWheelImperfection = maxImp > 0.01;

    if (sd !== 0) {
      this._shiftKickNm = sd > 0 ? 0.58 : -0.48;
    }
    this._tactileActive =
      kd !== 0 || us > 0 || sp > 0 || st !== null || yr !== 0 || lk > 0 ||
      rs !== null || fu > 0 || bs > 0 || this._hasWheelImperfection ||
      Math.abs(this._shiftKickNm) > 1e-4 || this._suspBumpJolt > 1e-3;
  }

  /** A short signal on top of the road: "wing", "empty" or "limit". A locked wheel
   *  needs none, its shudder is part of the hints. */
  signal(name) {
    const cue = CUES[name];
    if (!cue || this.stopped || (this._cue?.nm ?? 0) > cue.nm) return;
    this._cue = cue;
    this._cueSec = 0;
  }

  _cueTorque(dt) {
    const cue = this._cue, beat = cue.sec + CUE_PAUSE_SEC, t = this._cueSec;
    this._cueSec += dt;
    if (t >= beat * cue.beats) {
      this._cue = null;
      return 0;
    }
    const s = t % beat;
    return s < cue.sec ? cue.nm * Math.sin(2 * Math.PI * cue.hz * s) * Math.sin(Math.PI * s / cue.sec) : 0;
  }

  // A display snapshot can supply several physics ticks. Differentiate
  // consecutive snapshots once on their own clock, never a queued command.
  // Untimed hosts supply a new reading on every sample as before.
  _observeRim(position, at, dt) {
    const timed = at !== null;
    const elapsed = timed ? (at - this._rimAt) * .001 : dt;
    if (position === null || this._prevSteer === null || timed !== (this._rimAt !== null) ||
        elapsed < 0 || elapsed >= STALE_MS / 1000) {
      this._steerVel = 0;
    } else if (elapsed > 0) {
      const v = Math.max(-18, Math.min(18, (position - this._prevSteer) / Math.max(elapsed, .0001)));
      if (v * this._steerVel <= 0) this._steerVel = 0;
      this._steerVel += (v - this._steerVel) * (1 - Math.exp(-2 * Math.PI * 35 * elapsed));
    }
    this._prevSteer = position;
    this._rimAt = at;
  }

  /** The ground under the front tyres, once per physics tick before sample(): its grain and the kind of a kerb. */
  ground(sim, loads) {
    const right = loads[0] || 0, left = loads[1] || 0, a = kerbUnder(sim, 0), b = kerbUnder(sim, 1), onLeft = b && (!a || left > right);
    this.roadTexture = 0.5 * ((sim.tireTexture?.(0) ?? 0) + (sim.tireTexture?.(1) ?? 0));
    this.frontLoadN = 0.5 * (right + left);
    this.kerb = onLeft ? b : a;
    this.kerbSide = onLeft ? 1 : a ? -1 : 0;
    this.kerbLoadN = onLeft ? left : right;
  }

  /** Torque of the kerb's voice. The ribs of a rumble strip pass 56 times a second at 60 km/h and 185 times at 200: the
   *  tyre swallows most of that and the reports the rest. So each kind speaks at a pitch that arrives, and it is the
   *  rhythm that tells them apart. Every beat begins with a push away from the kerb (+ turns the
   *  rim to the right) and swings around zero. */
  _kerbTorque(dt, speed) {
    if (this.kerb && this.livingRoad) {
      if (this.kerb !== this._kerbKind) { this._kerbKind = this.kerb; this._kerbBeats = this._kerbPhase = 0; }
      const want = Math.sqrt(Math.max(0.5, Math.min(1.5, this.kerbLoadN / 4000)));
      this._kerbEnv += (want - this._kerbEnv) * (1 - Math.exp(-dt / 0.012));
      this._kerbWay = this.kerbSide;
    } else if (this._kerbEnv > 0) this._kerbEnv = this._kerbEnv < 0.01 ? 0 : this._kerbEnv * Math.exp(-dt / 0.035); // a wheel that hops for a moment does not break the rhythm
    if (!this._kerbEnv) { this._kerbKind = 0; return 0; }
    const voice = KERB_VOICE[this._kerbKind], beat = kerbBeat(this._kerbKind, speed), gate = kerbGate(this._kerbKind, this._kerbBeats);
    const hz = voice.hz ? voice.hz + voice.more * Math.min(1, speed / 70) : voice.swings * beat / KERB_PULSE[this._kerbKind];
    this._kerbBeats = (this._kerbBeats + dt * beat) % 1000;
    if (!gate) { this._kerbPhase = 0; return 0; }
    const nm = this._kerbWay * Math.sin(this._kerbPhase) * voice.nm * gate * this._kerbEnv * Math.min(1, speed / 8);
    this._kerbPhase = (this._kerbPhase + dt * 2 * Math.PI * hz) % (2 * Math.PI);
    return nm;
  }

  /** Sample once per physics tick (400 Hz). No HID traffic in the normal hot path.
   *  Optional 3rd arg `hints` accepts `{ kerbDelta, frontUndersteer, speedMps, steer, yawRate, frontLock, rawSteer, rimTimeMs, frontUtil, shiftDir, wheelDamage, flatSpotSev, bumpstop, wheelContact }`. */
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
      // Match the driving loop's standstill cutoff before adding road cues.
      // A soft stop, shift or old yaw rate can otherwise pull on a quiet rack.
      if (hints.speedMps != null && (!Number.isFinite(hints.speedMps) || hints.speedMps <= 1.5)) {
        this.release();
        return;
      }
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
        hints.wheelDamage ?? null,
        hints.flatSpotSev ?? null,
        hints.bumpstop ?? 0,
        hints.wheelContact ?? null,
      );
      torqueNm = rackWeight(torqueNm);
    }
    // Keep the original 120 Hz pole, now evaluated on the simulation clock.
    // Integrate *signed* torque so an oscillating kerb cannot become a steady
    // pull when the display happens to sample only one phase of the vibration.
    const dtClamped = Math.min(dtSec, 0.05);
    if (!this.seconds) this._bufferedAt = performance.now();
    const k = 1 - Math.exp(-2 * Math.PI * 120 * dtClamped);
    this.smoothed += (torqueNm - this.smoothed) * k;
    this.impulse += this.smoothed * dtSec;
    this.seconds += dtSec;

    // Integrate road and car cues per physics tick. A timed wheel uses the
    // latest local motion for its damper and stop at each output slot.
    if (this._tactileActive) {
      const spd = this._tactileSpeed;
      const moveGate = spd > 0 ? Math.min(1, spd / 12) : 1;
      const hiSp = Math.max(0, Math.min(1, (spd - 25) / 50));

      // 1. 400 Hz high-pass (~8 Hz) asymmetric front kerb bump-steer punch
      //    (0.14 -> 0.32 equivalent authority, safely capped at 2.6 Nm inside slew/torque clamps)
      const hpAlpha = Math.exp(-2 * Math.PI * 8 * dtClamped);
      this._kerbHpOut = hpAlpha * (this._kerbHpOut + (this._tactileKerb - this._kerbHpPrev));
      this._kerbHpPrev = this._tactileKerb;
      const kerbNm = Math.max(-2.6, Math.min(2.6, this._kerbHpOut * 1.78 * moveGate)) * (this.livingRoad ? LIVING_KERB : 1);

      // 2. 400 Hz front brake lockup shudder (signed zero-mean sine)
      let lockNm = 0;
      if (this._tactileLock > 0.02 && spd > 5) {
        const lockHz = 16 + Math.min(10, spd * 0.14);
        this._lockPhase = (this._lockPhase + dtClamped * 2 * Math.PI * lockHz) % (Math.PI * 2);
        lockNm = Math.sin(this._lockPhase) * 0.78 * this._tactileLock * moveGate;
      }

      // 3. 400 Hz Seat-of-Pants (SoP) yaw-rate gyro: +angVelY (left yaw / right tail slide)
      //    adds +Nm (pushes wheel RIGHT into countersteer, naturally leading oversteer catches).
      //    When steering input is known at speed, attenuate the expected clean-corner yaw component
      //    so steady-state turns stay pure while oversteer / opposite-lock gets full lead.
      let gyroNm = 0;
      const gGain = Number.isFinite(this.gyroGain) ? Math.max(0, Math.min(2, this.gyroGain)) : 1;
      if (!this.pureRack && this._tactileYawRate !== 0 && gGain > 0) {
        let effYaw = this._tactileYawRate;
        const stRef = this._tactileSteer ?? this._tactileRawSteer;
        if (stRef !== null && Math.abs(stRef) > 0.02 && spd > 8) {
          const expectedYaw = stRef * 0.5235988 * spd / (2.9 + 0.0022 * spd * spd);
          const sameWay = Math.sign(effYaw) === Math.sign(expectedYaw);
          if (sameWay) {
            const excess = effYaw - expectedYaw * 0.72;
            effYaw = Math.sign(effYaw) === Math.sign(excess) ? excess : 0;
          }
        }
        const rawGyro = effYaw * (0.45 + 0.55 * hiSp) * moveGate * 1.15 * gGain;
        gyroNm = Math.max(-2.8, Math.min(2.8, rawGyro));
      }

      // The car's steering can be several command groups behind the rim.
      // Only the driver's local motion supplies damping and stop velocity.
      const st = this._tactileSteer ?? this._tactileRawSteer;
      const rawSt = this._rimSource === "command" ? st : this._tactileRawSteer;
      const at = Number.isFinite(hints?.rimTimeMs) ? hints.rimTimeMs : null;
      this._observeRim(rawSt, at, dtClamped);
      const dGain = Number.isFinite(this.dampingGain) ? Math.max(0, Math.min(2, this.dampingGain)) : 1;
      const dampNm = Math.max(-2.4, Math.min(2.4, this._steerVel * (0.18 + 0.42 * hiSp) * dGain));

      // 5. Progressive soft-lock spring and one-way damper beyond full lock.
      let bumpstopNm = 0;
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

      // 8. Wheel-rotation-locked flat-spot & wheel-damage rhythmic thump (zero-mean)
      let flatSpotNm = 0;
      const contact = this._wheelContact;
      if (this._hasWheelImperfection && contact && spd > 1.5) {
        const wd = this._wheelDmg, fs = this._flatSpot;
        const front = wheelImpulse(contact, 0, fs[0], wd[0]) - wheelImpulse(contact, 1, fs[1], wd[1]);
        const rear = wheelImpulse(contact, 2, fs[2], wd[2]) - wheelImpulse(contact, 3, fs[3], wd[3]);
        flatSpotNm = Math.max(-2.2, Math.min(2.2, (front * 2.15 + rear * .45) * Math.min(1, spd / 10)));
      }

      // 9. Sharp damped suspension bumpstop / bottoming jolt (32 ms rebound ring)
      let suspBumpNm = 0;
      const bs = this._tactileSuspBump;
      const dBs = bs - this._prevSuspBump;
      this._prevSuspBump = bs;
      if (dBs > 0.015 && spd > 3) {
        const dir = Math.abs(this._tactileKerb) > 0.04
          ? Math.sign(this._tactileKerb)
          : (st !== null && Math.abs(st) > 0.05 ? Math.sign(st) : 1);
        const kick = Math.min(1, dBs * 3.4 + bs * 0.6);
        if (kick > this._suspBumpJolt) {
          this._suspBumpJolt = kick;
          this._suspBumpDir = dir;
          this._suspBumpPhase = 0;
        }
      }
      if (this._suspBumpJolt > 1e-3 || (bs > 0.15 && spd > 3)) {
        this._suspBumpPhase = (this._suspBumpPhase + dtClamped * 2 * Math.PI * 28) % (Math.PI * 2);
        const joltRing = this._suspBumpDir * Math.cos(this._suspBumpPhase) * this._suspBumpJolt * 2.1;
        const packerBuzz = bs > 0.15 ? Math.sin(this._suspBumpPhase * 1.25) * (bs - 0.15) * 0.65 : 0;
        suspBumpNm = Math.max(-2.2, Math.min(2.2, (joltRing + packerBuzz) * moveGate)) * (this.livingRoad ? LIVING_JOLT : 1);
        this._suspBumpJolt *= Math.exp(-dtClamped / 0.032);
        if (this._suspBumpJolt < 1e-3) this._suspBumpJolt = 0;
      }

      // 10. The grain of the road. A wheel's reports go out 125 to 200 times a second and each carries the mean of its
      //     interval, so nothing of the rack above 60 to 100 Hz arrives, and the stones of the surface pass far faster
      //     than that (0.02 m at 60 m/s: 3 kHz). What a hand feels of them is not their rate but how strong they are.
      //     So the grain speaks at a pitch the reports can carry, 24 to 52 Hz rising with speed, never a pure tone, and
      //     as strong as the kernel says the ground is rough, the tyre loaded and the car quick. Zero-mean.
      //     On a kerb it steps back for the kerb's own voice.
      let grainNm = 0;
      const kindNm = this._kerbTorque(dtClamped, spd);
      if (this.livingRoad && this.roadTexture > 0 && spd > 3) {
        const hz = 24 + 28 * Math.min(1, spd / 70);
        this._texPhase = (this._texPhase + dtClamped * 2 * Math.PI * hz) % (Math.PI * 200);
        this._texDrift = (this._texDrift + dtClamped * 2 * Math.PI * 3.1) % (Math.PI * 200);
        const wander = 0.62 + 0.38 * Math.sin(this._texDrift) * Math.sin(this._texDrift * 0.37 + 1.1);
        const load = Math.sqrt(Math.max(0, Math.min(2.5, this.frontLoadN / 4000)));
        grainNm = (0.62 * Math.sin(this._texPhase) + 0.38 * Math.sin(this._texPhase * 1.37 + 1.3)) * wander
          * GRAIN_NM * Math.min(2.5, this.roadTexture) * load * Math.min(1, spd / 25) * moveGate * (1 - 0.8 * Math.min(1, this._kerbEnv));
      }

      // One output slot can span a reversal. A timed rim reports the
      // driver's current movement, not the area under the previous push.
      const rimNm = dampNm + bumpstopNm;
      this._rimNm = at !== null ? rimNm : 0;
      const synthNm = this.pureRack ? 0 : (kerbNm + lockNm + gyroNm + scrubNm + shiftNm + flatSpotNm + suspBumpNm + grainNm + kindNm);
      this._tactileImpulse += (synthNm + (at === null ? rimNm : 0) + (this._cue ? this._cueTorque(dtClamped) : 0)) * dtSec;
      this._usImpulse += (this.pureRack ? 0 : this._tactileUndersteer) * dtSec;
    }

    if (!Number.isFinite(this.impulse) || !Number.isFinite(this.smoothed / this.maxNm * this.gain)) {
      this.release();
    }
  }

  /** Alias for 400 Hz per-tick DSP step. */
  step(torqueNm, dtSec, hints = null) {
    this.sample(torqueNm, dtSec, hints);
  }

  /** One output opportunity per frame, including samples from skipped frames. */
  flush() {
    if (this.stopped) return;
    const now = performance.now();
    // The watchdog itself can be delayed by a blocked frame. A single tick
    // can also sit behind a slow write for much longer than its simulated dt.
    if (this.seconds > STALE_MS / 1000 + 1e-9 ||
        (this._bufferedAt != null && now - this._bufferedAt >= STALE_MS) ||
        (this.command && now - this.lastSent >= STALE_MS)) return this.release();
    if (!this.seconds) return;
    // Do not queue additional force behind a slow write. Release reports
    // bypass this gate, including if the transport itself has stalled.
    const minReportMs = this._reportMs ?? REPORT_MS;
    if (this.pending || now - this.lastSent < minReportMs) return;
    const seconds = this.seconds;
    const meanNm = this.impulse / seconds;
    const meanTactileNm = this._tactileImpulse / seconds + this._rimNm;
    const meanUs = this._usImpulse / seconds;
    this.impulse = this.seconds = 0;
    this._bufferedAt = null;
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

      // Limit sudden impacts while allowing immediate unloading toward zero.
      const slew = Number.isFinite(this.impactSlewNmPerSec) && this.impactSlewNmPerSec > 0
        ? this.impactSlewNmPerSec
        : IMPACT_SLEW;
      const requested = effNm;
      if (this._hasPrevOut) {
        const prev = this._prevOutNm;
        const delta = effNm - prev;
        const towardZero = Math.abs(effNm) < Math.abs(prev) && effNm * prev >= 0;
        if (!towardZero) {
          const maxStep = slew * Math.max(seconds, minReportMs * 0.001);
          if (Math.abs(delta) > maxStep) {
            effNm = prev + Math.sign(delta) * maxStep;
          }
        }
      }
      this._prevOutNm = effNm;
      this._hasPrevOut = true;

      // Keep the signed slew trajectory above as an upper bound. While it
      // still points the wrong way after a reversal, let go immediately.
      // Start a fresh rise from neutral on connection and after every release.
      const sameSide = this._driveNm * effNm > 0;
      const rise = sameSide ? Math.abs(this._driveNm) + slew * seconds
        : slew * Math.min(seconds, minReportMs / 1000);
      // A report can straddle the crossing. Let go if the latest filtered
      // rack has reversed and outweighs the other cues in this interval.
      const reversed = this.smoothed * meanNm < 0 && this.smoothed * effNm < 0 &&
        Math.abs(this.smoothed) > Math.abs(meanTactileNm);
      this._driveNm = reversed || requested * effNm < 0 ? 0 : Math.sign(effNm) * Math.min(Math.abs(effNm), rise);
    }

    // Base sign −1: the kernel's rack-torque convention lands opposite the
    // Fanatec constant-force direction (user-verified on a CSL DD, matching
    // the rig steering-axis flip in input.js). `invert` stays a relative
    // flip for bases that differ.
    const demand = (effNm / this.maxNm) * this.gain * (this.invert ? 1 : -1);
    if (!Number.isFinite(demand)) return this.neutral();
    const absDemand = Math.abs(demand);
    const saturated = absDemand >= 1;
    // Time-weight each interval before deadband suppression. Prolonged
    // clipping matters even when no change is required on the wire.
    this.peakNm = Math.max(this.peakNm, Math.abs(effNm));
    this.activeSec += seconds;
    if (saturated) this.saturatedSec += seconds;
    const clipAlpha = 1 - Math.exp(-seconds / 0.35);
    const loadAlpha = 1 - Math.exp(-seconds / 0.08);
    const prevClip = Number.isFinite(this.lastClipFrac) ? this.lastClipFrac : 0;
    const prevLoad = Number.isFinite(this.lastLoadFrac) ? this.lastLoadFrac : 0;
    this.lastClipFrac = prevClip + ((saturated ? 1 : 0) - prevClip) * clipAlpha;
    this.lastLoadFrac = prevLoad + (Math.min(1, absDemand) - prevLoad) * loadAlpha;
    const mf = Number.isFinite(this.minForce) ? Math.max(0, Math.min(0.25, this.minForce)) : 0;
    const u16 = forceValue(demand, mf);
    const output = this._tactileActive && this._driveNm !== effNm
      ? forceValue((this._driveNm / this.maxNm) * this.gain * (this.invert ? 1 : -1), mf) : u16;
    const age = now - this._demandAt;
    const steady = this._previousDemand === u16;
    this._previousDemand = u16;
    if (this.lastValue !== null && this.saturated === saturated &&
        // A slew-limited target can stay large while the actual drive
        // releases. Never suppress a release or a change in direction.
        Math.sign(output - NEUTRAL) === Math.sign(this.lastValue - NEUTRAL) &&
        (u16 === NEUTRAL) === (this._lastDemand === NEUTRAL) &&
        Math.abs(u16 - this._lastDemand) < 64 && age < KEEPALIVE_MS) {
      // A constant target can still have a rising output. Use ordinary free
      // slots up to that target and leave room for the scheduled refresh.
      if (!steady || this.lastValue === this._lastDemand || age + minReportMs > KEEPALIVE_MS) return;
      const low = Math.min(NEUTRAL, this._lastDemand), high = Math.max(NEUTRAL, this._lastDemand);
      const progress = Math.max(low, Math.min(high, output));
      if (Math.abs(progress - this.lastValue) >= 64) {
        this.writeForce(progress, saturated, now, this._lastDemand, this._demandAt);
      }
      return;
    }
    this.writeForce(output, saturated, now, u16);
  }

  // Also accept a single sample for hosts that already aggregate per frame.
  update(torqueNm, dtSec, hints = null) {
    this.sample(torqueNm, dtSec, hints);
    this.flush();
  }

  writeForce(u16, saturated, now, requested = u16, demandAt = now) {
    this.command = (u16 - NEUTRAL) / 32767;
    this.saturated = saturated;
    this.lastValue = u16;
    this._lastDemand = requested;
    this._demandAt = demandAt;
    // Reports per second as they really leave, smoothed over about twenty of them. A pause starts the count anew.
    const gap = now - this.lastSent;
    if (gap > 0 && gap < 60) this.reportHz += (1000 / gap - this.reportHz) * (this.reportHz ? 0.05 : 1);
    else if (!(gap < 60)) this.reportHz = 0;
    this.lastSent = now;
    // Best effort only. Browser timers cannot protect against a blocked
    // event loop or failed USB transport. Never synthesize continuing force.
    clearTimeout(this.watchdog);
    this.watchdog = u16 === NEUTRAL ? null : setTimeout(() => this.neutral(), STALE_MS);

    let promise;
    if (this.protocol === "pid" && this._pid) {
      const buf = this._packPidConstForce(u16 === NEUTRAL ? 0 : this.command);
      promise = this.send(buf, this._pid.constForceReportId);
    } else if (this.protocol === "logitech") {
      const lg = this._lgReportBuf ?? (this._lgReportBuf = new Uint8Array([0x11, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00]));
      lg[0] = 0x11;
      lg[1] = 0x00;
      lg[2] = u16 === NEUTRAL ? 0x80 : Math.max(0, Math.min(255, Math.round(0x80 + this.command * 127)));
      promise = this.send(lg);
    } else {
      const arr = this._reportArr ?? (this._reportArr = [(SLOT << 4) | 0x1, 0x08, 0, 0, 0x00, 0x00, 0x01]);
      arr[2] = u16 & 0xff;
      arr[3] = (u16 >> 8) & 0xff;
      promise = this.send(arr);
    }
    promise.catch(() => {
      // A rejected write must not leave us suppressing the next release.
      this.lastValue = null;
      if (u16 !== NEUTRAL) this.neutral();
    });
  }

  _clearFilterHistory() {
    this.impulse = this.seconds = this.smoothed = 0;
    this._bufferedAt = null;
    this._lastDemand = NEUTRAL;
    this._previousDemand = null;
    this.saturated = false;
    this.lastLoadFrac = this.lastClipFrac = 0;
    this._tactileActive = false;
    this._tactileKerb = this._tactileUndersteer = this._tactileSpeed = 0;
    this._tactileYawRate = this._tactileLock = 0;
    this._tactileSteer = this._tactileRawSteer = null;
    this._tactileImpulse = this._usImpulse = 0;
    this._kerbHpPrev = this._kerbHpOut = this._prevMeanNm = 0;
    this._lockPhase = this._steerVel = this._prevOutNm = this._driveNm = 0;
    this._scrubPhase = this._shiftKickNm = this._tactileFrontUtil = 0;
    this._tactileSuspBump = this._prevSuspBump = this._suspBumpJolt = this._suspBumpPhase = 0;
    this._wheelContact = null;
    this._cue = null;
    this._cueSec = 0;
    this._hasWheelImperfection = false;
    if (this._wheelDmg) this._wheelDmg.fill(0);
    if (this._flatSpot) this._flatSpot.fill(0);
    this._rimNm = 0;
    this._rimSource = null;
    this._rimAt = null;
    this._prevSteer = null;
    this._hasPrevOut = false;
  }

  // Inactive frames, invalid input and standstill must discard the entire
  // filter history, including any ticks waiting for the next transmit slot.
  release() {
    this._clearFilterHistory();
    if (this.lastValue !== NEUTRAL) this.neutral();
  }

  // Bypass the rate limiter when losing focus. A hidden tab may never
  // receive another animation frame on which to release the wheel.
  neutral() {
    if (this.stopped) return;
    this._clearFilterHistory();
    this.writeForce(NEUTRAL, false, performance.now());
  }

  async stop() {
    if (this.stopped) return;
    this.stopHighRatePump();
    if (receivers.wheel === this) receivers.wheel = null;
    // Render frames can still arrive while the disable report is pending.
    this.neutral();
    this.stopped = true;
    try {
      if (this.protocol === "pid" && this._pid) {
        const p = this._pid;
        if (p.opReportId != null) {
          const stopOp = new Uint8Array(p.opBytes);
          stopOp[0] = p.effectIndex;
          stopOp[1] = 0x03; // Op Effect Stop
          await this.send(stopOp, p.opReportId);
        }
        if (p.ctrlReportId != null) {
          const dis = new Uint8Array(p.ctrlBytes);
          dis[0] = 0x02; // Disable Actuators
          await this.send(dis, p.ctrlReportId);
        }
      } else if (this.protocol === "logitech") {
        await this.send(LG_STOP_ALL);
      } else {
        await this.send(DISABLE_REPORT); // disable slot
      }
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
