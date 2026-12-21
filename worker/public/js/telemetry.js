// Unboxed APEX Pro Telemetry Overlay + Lap CSV Exporter (read-only on SimStateV1).
// Draws directly onto a transparent canvas with dark halo strokes (zero boxes):
//   • Rolling 4-second pedal & steering sparkline (throttle green, brake red,
//     steering cyan — Garage 61 / MoTeC style);
//   • Live vertical pedal + FFB command and saturation meter;
//   • Live 2D G-force friction circle with fading trail & peak G readout;
//   • Compact 20 Hz lap telemetry ring/log for 1-click CSV export (KeyX).
import { RIM_LOCK_DEG } from "./input.js";
import { TICK_RATE } from "./sim.js";

const TRACE_HZ = 100;
const TRACE_LEN = TRACE_HZ * 4;
const TRAIL_LEN = 45;
const TAPE_STRIDE = TICK_RATE / TRACE_HZ; // 4 physics ticks per 100 Hz sample
const TAPE_RECORD_BYTES = 8;
const TAPE_SNAPSHOT_BYTES = 200 + 34 * 4; // matches ReplayTape BYTES (SimStateV1 + 34 info floats)
const GRAVITY = 9.81;
const STATIC_WEIGHT_N = 13243; // AR-01 nominal 1350 kg static weight (N)
const MAX_SUSP_TRAVEL_M = 0.25;
const DRAW_MIN_MS = 16; // 60 Hz cap for 2D Skia telemetry redraws
const G_METER_MAX = 3.0; // 3.0 G full scale (1G / 2G / 3G rings)
const ROW_STRIDE = 55;
const INIT_ROW_CAP = 2560; // ~128 s at 20 Hz without reallocation
// 4 batched alpha buckets for zero-allocation G-force breadcrumb trail (4 strokes vs 44)
const G_TRAIL_BUCKETS = Object.freeze([
  "rgba(34,224,208,0.12)",
  "rgba(34,224,208,0.26)",
  "rgba(34,224,208,0.44)",
  "rgba(34,224,208,0.68)",
]);
function tempColor(t) {
  return t > 115 ? "#ff9563" : t < 60 ? "#81caff" : "#90eab5";
}
const TIRE_CHANNELS = [
  ["tireLoad", "load", "_n", 1], ["tireFx","fx","_n",1], ["tireFy","fy","_n",1],
  ["tireCore","core","_c",2], ["tireGrip","thermal_grip","",4], ["tireUtilization","utilization","",4],
];
const WHEEL_NAMES = ["fl","fr","rl","rr"];
const CSV_HEADER = [
  "time_s", "lap_progress", "speed_kmh", "rpm", "gear",
  "throttle", "brake", "steer", "lat_g", "lon_g", "ffb_nm",
  "slip_fl_rad", "slip_fr_rad", "slip_rl_rad", "slip_rr_rad",
  "temp_fl_c", "temp_fr_c", "temp_rl_c", "temp_rr_c",
  "steer_wheel_deg", "ffb_command", "ffb_saturated",
  "slip_ratio_fl", "slip_ratio_fr", "slip_ratio_rl", "slip_ratio_rr",
  "surface", ...TIRE_CHANNELS.flatMap(([, quantity, unit]) =>
    WHEEL_NAMES.map(name => quantity + "_" + name + unit)),
  "compression_fl_mm", "compression_fr_mm", "compression_rl_mm", "compression_rr_mm",
].join(",");

function formatRow(buf, base) {
  const row = new Array(ROW_STRIDE);
  row[0] = (buf[base] / TICK_RATE).toFixed(4);
  row[1] = buf[base + 1].toFixed(5);
  row[2] = buf[base + 2].toFixed(2);
  row[3] = buf[base + 3];
  row[4] = buf[base + 4];
  row[5] = buf[base + 5].toFixed(3);
  row[6] = buf[base + 6].toFixed(3);
  row[7] = buf[base + 7].toFixed(3);
  row[8] = buf[base + 8].toFixed(3);
  row[9] = buf[base + 9].toFixed(3);
  row[10] = buf[base + 10].toFixed(2);
  row[11] = buf[base + 11].toFixed(3);
  row[12] = buf[base + 12].toFixed(3);
  row[13] = buf[base + 13].toFixed(3);
  row[14] = buf[base + 14].toFixed(3);
  row[15] = buf[base + 15];
  row[16] = buf[base + 16];
  row[17] = buf[base + 17];
  row[18] = buf[base + 18];
  row[19] = buf[base + 19].toFixed(2);
  const ffbCmd = buf[base + 20];
  row[20] = Number.isFinite(ffbCmd) ? ffbCmd.toFixed(5) : "";
  const ffbSat = buf[base + 21];
  row[21] = Number.isFinite(ffbSat) ? ffbSat : "";
  row[22] = buf[base + 22].toFixed(4);
  row[23] = buf[base + 23].toFixed(4);
  row[24] = buf[base + 24].toFixed(4);
  row[25] = buf[base + 25].toFixed(4);
  row[26] = buf[base + 26] ? "wet" : "dry";
  for (let c = 0; c < TIRE_CHANNELS.length; c++) {
    const dec = TIRE_CHANNELS[c][3];
    const col0 = 27 + c * 4;
    for (let k = 0; k < 4; k++) {
      const v = buf[base + col0 + k];
      row[col0 + k] = Number.isFinite(v) ? v.toFixed(dec) : "";
    }
  }
  row[51] = buf[base + 51].toFixed(2);
  row[52] = buf[base + 52].toFixed(2);
  row[53] = buf[base + 53].toFixed(2);
  row[54] = buf[base + 54].toFixed(2);
  return row;
}

function formatTable(buf, count) {
  const out = new Array(count);
  for (let i = 0; i < count; i++) out[i] = formatRow(buf, i * ROW_STRIDE);
  return out;
}
export const contactHeader = ["surface", ...TIRE_CHANNELS.flatMap(([, quantity, unit]) =>
  WHEEL_NAMES.map(name => quantity + "_" + name + unit))];
export function contactChannels(sim, corners) {
  return [sim.wet ? "wet" : "dry", ...TIRE_CHANNELS.flatMap(([method,,, decimals]) =>
    corners.map(i => sim[method]?.(i)?.toFixed(decimals) ?? ""))];
}

// ABI slots are axle pairs. The published build puts slot 0 on the
// driver's RIGHT. Resolve actual sides from the hubs and chassis quaternion
// so labels stay correct if a future kernel changes the hardpoint order.
const RIGHT_FIRST = Object.freeze([1, 0, 3, 2]);
const LEFT_FIRST = Object.freeze([0, 1, 2, 3]);
export function driverWheelIndices({ wheels, quat: [x, y, z, w] }) {
  const a = wheels[0].pos, b = wheels[1].pos;
  // Local +X = up cross forward = left. Project the axle onto that axis.
  const side = (a[0] - b[0]) * (1 - 2*(y*y + z*z))
    + (a[1] - b[1]) * 2*(x*y + z*w)
    + (a[2] - b[2]) * 2*(x*z - y*w);
  return side > 0 ? LEFT_FIRST : RIGHT_FIRST;
}

// Keep raw steering effort independent of device calibration and frame
// timing. These arrays are reused on every run. Only export formats strings.
export class RackTrace {
  constructor(limit) {
    this.rack = new Float32Array(limit);
    this.speed = new Float32Array(limit);
    this.steer = new Int16Array(limit);
    // 0..25.6 Nm histogram in 0.1 Nm bins (256 buckets) for 1-click iRacing Auto-FFB
    this.hist = new Uint32Array(256);
    this.histSamples = 0;
    this.clear();
  }

  clear() {
    this.length = this.peak = 0;
    this.hist.fill(0);
    this.histSamples = 0;
  }

  record(nm, speed, steer, crashing = false) {
    const absNm = Math.abs(nm);
    if (this.length < this.rack.length) {
      const i = this.length++;
      this.rack[i] = nm;
      this.speed[i] = speed;
      this.steer[i] = steer;
      this.peak = Math.max(this.peak, absNm);
    }
    // Accumulate clean-driving |rackNm| distribution (speed > 15 m/s, not crashing)
    if (!crashing && Number.isFinite(absNm) && Number.isFinite(speed) && speed > 15) {
      const bin = Math.min(255, Math.floor(absNm * 10));
      this.hist[bin]++;
      this.histSamples++;
    }
  }

  /**
   * 1-click iRacing-style Auto-FFB calibration:
   * returns clamp(P98(|rackNm|) / 0.92, 4.5, 24.0), or null if fewer than 400 clean samples.
   */
  computeAutoFfbMaxNm() {
    const n = this.histSamples;
    if (n < 400) return null;
    const target = Math.ceil(n * 0.98);
    const hist = this.hist;
    let cum = 0;
    let p98Nm = 25.55;
    for (let bin = 0; bin < 256; bin++) {
      const c = hist[bin];
      if (!c) continue;
      cum += c;
      if (cum >= target) {
        p98Nm = (bin + 0.5) * 0.1;
        break;
      }
    }
    const maxNm = p98Nm / 0.92;
    return Math.max(4.5, Math.min(24.0, maxNm));
  }

  // Plot min and max in each column. Sampling a single point per pixel
  // would hide exactly the short impulses the 400 Hz trace is for.
  plot(canvas) {
    const {width, height} = canvas;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const mid = height / 2;
    const count = Math.min(this.length, 5 * TICK_RATE);
    const first = this.length-count;
    let scale = 5;
    for (let i=first; i<this.length; i++) scale = Math.max(scale, Math.abs(this.rack[i]));
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle = "#334054";
    for (let x=0; x<width; x+=width/5) ctx.fillRect(x,0,1,height);
    ctx.fillRect(0,mid,width,1);
    const y = nm => mid - nm*(mid-4)/scale;
    let last = mid;
    for (let x=0; x<width && count; x++) {
      const a = first+Math.floor(x*count/width);
      const b = first+Math.floor((x+1)*count/width);
      let lo = y(this.rack[a]), hi = lo;
      if (x) { lo = Math.min(lo,last); hi = Math.max(hi,last); }
      for (let i=a+1; i<b; i++) {
        const v = y(this.rack[i]);
        lo = Math.min(lo,v);
        hi = Math.max(hi,v);
      }
      last = y(this.rack[Math.max(a,b-1)]);
      ctx.fillStyle = "#5ee0d1";
      if (lo <= mid) ctx.fillRect(x,lo-1,1,Math.min(mid,hi)-lo+2);
      ctx.fillStyle = "#ff786b";
      if (hi > mid) ctx.fillRect(x,Math.max(mid,lo)-1,1,hi-Math.max(mid,lo)+2);
    }
    return { seconds:count/TICK_RATE, scale };
  }

  csv() {
    const rows = ["tick,time_s,speed_m_s,steer_wheel_deg,rack_nm"];
    for (let i=0; i<this.length; i++) {
      rows.push([i+1,(i+1)/TICK_RATE,this.speed[i].toFixed(4),
        (this.steer[i]*RIM_LOCK_DEG/32767).toFixed(3),this.rack[i].toFixed(6)].join(","));
    }
    return rows.join("\n")+"\n";
  }
}

export class TelemetryHUD {
  constructor(canvas) {
    this.canvas = canvas;
    // Keep live 2D telemetry overlays on CPU Skia rasterization so toggling HUD
    // overlays mid-lap never stalls CrGpuMain on Dawn 2D shader compilation.
    this.ctx = canvas ? canvas.getContext("2d", { willReadFrequently: true }) : null;
    this.w = 310;
    this.h = 112;
    this.ctx?.setTransform(canvas.width / this.w, 0, 0, canvas.height / this.h, 0, 0);
    this.visible = true;

    this.traceThrottle = new Float32Array(TRACE_LEN);
    this.traceBrake = new Float32Array(TRACE_LEN);
    this.traceSteer = new Float32Array(TRACE_LEN);
    // Pre-allocated Ghost/PB reference pedal overlay ring buffers (NaN = unavailable)
    this.traceRefBrake = new Float32Array(TRACE_LEN);
    this.traceRefThrottle = new Float32Array(TRACE_LEN);
    this.traceRefBrake.fill(NaN);
    this.traceRefThrottle.fill(NaN);
    this.hasRefTrace = false;
    this._pendingRefBrake = NaN;
    this._pendingRefThrottle = NaN;
    this.head = 0;
    this.count = 0;
    // Smoothed Understeer (-1) / Sweet Spot (0) / Oversteer (+1) slip-balance telemetry
    this.slipBalance = 0;
    this.slipDelta = 0; // slipFront - slipRear (rad; >0 = understeer, <0 = oversteer)

    this.gTrailLat = new Float32Array(TRAIL_LEN);
    this.gTrailLon = new Float32Array(TRAIL_LEN);
    this.gTrailHead = 0;
    this.gTrailCount = 0;
    this.latG = 0;
    this.lonG = 0;
    this.peakG = 0;
    this.prevVel = new Float32Array(3);
    this.hasPrevVel = false;

    this.throttle = 0;
    this.brake = 0;
    this.steer = 0;

    // Lap CSV recorder (flat numeric columns at 20 Hz; zero string/array allocs during driving;
    // CSV strings formatted lazily ONLY on exportCSV() or lapRows getter inspection).
    this._lapCap = INIT_ROW_CAP;
    this._lapBuf = new Float64Array(this._lapCap * ROW_STRIDE);
    this._lapCount = 0;
    this._lapRowsCache = null;
    this._doneCap = 0;
    this._doneBuf = null;
    this._doneCount = 0;
    this._doneRowsCache = null;
    this.lastTick = 0;
    this.contactSource = null;
    this.contactFrame = -1;
    this._lastDrawMs = -Infinity;
    this._lastSyncTape = null;
    this._lastSyncTick = -1;
    this.lockup = false;
    this.preLock = false;
  }

  get lapRowCount() { return this._lapCount; }
  get completedRowCount() { return this._doneCount; }

  get lapRows() {
    if (!this._lapRowsCache) this._lapRowsCache = formatTable(this._lapBuf, this._lapCount);
    return this._lapRowsCache;
  }

  get lastCompletedRows() {
    if (!this._doneRowsCache) {
      this._doneRowsCache = this._doneCount && this._doneBuf
        ? formatTable(this._doneBuf, this._doneCount)
        : [];
    }
    return this._doneRowsCache;
  }

  toggle() {
    this.visible = !this.visible;
    if (this.visible) this._lastDrawMs = -Infinity;
    if (this.canvas) this.canvas.style.display = this.visible ? "block" : "none";
    return this.visible;
  }

  resetLap(state) {
    this.head = 0;
    this.count = 0;
    this.traceRefBrake.fill(NaN);
    this.traceRefThrottle.fill(NaN);
    this.hasRefTrace = false;
    this._pendingRefBrake = NaN;
    this._pendingRefThrottle = NaN;
    this.slipBalance = 0;
    this.slipDelta = 0;
    this.gTrailHead = 0;
    this.gTrailCount = 0;
    this.latG = 0;
    this.lonG = 0;
    this.peakG = 0;
    if (state?.linVel) {
      this.prevVel[0] = state.linVel[0];
      this.prevVel[1] = state.linVel[1];
      this.prevVel[2] = state.linVel[2];
      this.hasPrevVel = true;
    } else {
      this.prevVel[0] = this.prevVel[1] = this.prevVel[2] = 0;
      this.hasPrevVel = false;
    }
    this._lapCount = 0;
    this._lapRowsCache = null;
    this.throttle = this.brake = this.steer = 0;
    this.lastTick = 0;
    this.contactSource = null;
    this.contactFrame = -1;
    this._lastDrawMs = -Infinity;
    this._lastSyncTape = null;
    this._lastSyncTick = -1;
    this.lockup = false;
    this.preLock = false;
  }

  finishLap() {
    if (!this._lapCount) return;
    const needed = this._lapCount * ROW_STRIDE;
    if (!this._doneBuf || this._doneCap < this._lapCount) {
      this._doneCap = Math.max(this._lapCount, INIT_ROW_CAP);
      this._doneBuf = new Float64Array(this._doneCap * ROW_STRIDE);
    }
    this._doneBuf.set(this._lapBuf.subarray(0, needed), 0);
    this._doneCount = this._lapCount;
    this._doneRowsCache = null;
  }

  /** Optional zero-alloc setter for live ghost/PB reference pedal values (0..1 or null). */
  setReferencePedals(refBrake = null, refThrottle = null) {
    this._pendingRefBrake = refBrake !== null && Number.isFinite(refBrake)
      ? Math.max(0, Math.min(1, refBrake))
      : NaN;
    this._pendingRefThrottle = refThrottle !== null && Number.isFinite(refThrottle)
      ? Math.max(0, Math.min(1, refThrottle))
      : NaN;
  }

  // Sample in the physics loop. The HUD gets a four-second history regardless
  // of screen refresh. Export every twentieth tick plus the exact finish.
  // Optional 7th/8th args accept `(refBrake, refThrottle)` (0..1 or null) OR a `{ brake, throttle }` ref object.
  record(state, tick, q, sim, ffb, finished, refBrake = undefined, refThrottle = undefined) {
    if (tick % (TICK_RATE / TRACE_HZ) && !finished) return;
    const dt = (tick - this.lastTick) / TICK_RATE;
    this.lastTick = tick;
    const throttle = this.throttle = q.throttle / 65535;
    const brake = this.brake = q.brake / 65535;
    const steer = this.steer = q.steer / 32767;
    let lockup = false;
    let preLock = false;
    const wheels = state.wheels;
    if (brake > 0 && state.speed * 3.6 >= 10) {
      const lockThresh = sim?.wet ? -0.35 : -0.45;
      const preThresh = sim?.wet ? -0.11 : -0.16;
      for (let i = 0; i < 4; i++) {
        const w = wheels[i];
        if (!(w.compression > 0.008)) continue;
        if (w.slipRatio <= lockThresh) {
          lockup = true;
          preLock = true;
          break;
        }
        if (w.slipRatio <= preThresh) preLock = true;
      }
    }
    this.lockup = lockup;
    this.preLock = preLock;

    // Front vs. Rear slip-angle balance (negative = Understeer, positive = Oversteer)
    if (wheels?.length >= 4 && state.speed > 6) {
      let fSum = 0, fCnt = 0, rSum = 0, rCnt = 0;
      for (let i = 0; i < 2; i++) {
        const w = wheels[i];
        if (w && w.compression > 0.005 && Number.isFinite(w.slipAngle)) {
          fSum += Math.abs(w.slipAngle);
          fCnt++;
        }
      }
      for (let i = 2; i < 4; i++) {
        const w = wheels[i];
        if (w && w.compression > 0.005 && Number.isFinite(w.slipAngle)) {
          rSum += Math.abs(w.slipAngle);
          rCnt++;
        }
      }
      const slipFront = fCnt > 0 ? fSum / fCnt : 0;
      const slipRear = rCnt > 0 ? rSum / rCnt : 0;
      const rawDelta = slipFront - slipRear; // >0 understeer, <0 oversteer
      this.slipDelta = rawDelta;
      const totalSlip = slipFront + slipRear;
      const gate = Math.max(0, Math.min(1, (totalSlip - 0.014) / 0.024)) * Math.min(1, (state.speed - 6) / 10);
      const targetBal = Math.max(-1, Math.min(1, (-rawDelta / 0.095) * gate));
      const balAlpha = dt > 0 ? (1 - Math.exp(-14 * Math.min(dt, 0.1))) : 0.25;
      this.slipBalance += (targetBal - this.slipBalance) * balAlpha;
    } else {
      this.slipDelta = 0;
      const decayAlpha = dt > 0 ? (1 - Math.exp(-10 * Math.min(dt, 0.1))) : 0.2;
      this.slipBalance *= (1 - decayAlpha);
      if (Math.abs(this.slipBalance) < 1e-4) this.slipBalance = 0;
    }

    // World velocity delta rotated into car-local axes via inverse chassis quat
    const v = state.linVel;
    if (this.hasPrevVel && dt > 0) {
      const ax = (v[0] - this.prevVel[0]) / dt;
      const ay = (v[1] - this.prevVel[1]) / dt;
      const az = (v[2] - this.prevVel[2]) / dt;
      // Rotate world accel by conjugate of quat (qx, qy, qz, qw)
      const q = state.quat;
      const ix = -q[0], iy = -q[1], iz = -q[2], iw = q[3];
      // t = 2 * cross(q_xyz, a)
      const tx = 2 * (iy * az - iz * ay);
      const ty = 2 * (iz * ax - ix * az);
      const tz = 2 * (ix * ay - iy * ax);
      const lx = ax + iw * tx + (iy * tz - iz * ty);
      const lz = az + iw * tz + (ix * ty - iy * tx);
      const rawLat = Math.max(-3.5, Math.min(3.5, lx / GRAVITY));
      const rawLon = Math.max(-3.5, Math.min(3.5, lz / GRAVITY));
      const alpha = 1 - Math.exp(-12 * dt);
      this.latG += (rawLat - this.latG) * alpha;
      this.lonG += (rawLon - this.lonG) * alpha;
      const totalG = Math.hypot(this.latG, this.lonG);
      if (totalG > this.peakG) this.peakG = totalG;
    }
    this.prevVel[0] = v[0];
    this.prevVel[1] = v[1];
    this.prevVel[2] = v[2];
    this.hasPrevVel = true;

    let rBrk = NaN;
    let rThr = NaN;
    if (refBrake !== undefined) {
      if (refBrake !== null && typeof refBrake === "object") {
        const b = refBrake.brake ?? refBrake.refBrake;
        const t = refBrake.throttle ?? refBrake.refThrottle;
        if (b !== null && Number.isFinite(b)) rBrk = Math.max(0, Math.min(1, b));
        if (t !== null && Number.isFinite(t)) rThr = Math.max(0, Math.min(1, t));
      } else {
        if (refBrake !== null && Number.isFinite(refBrake)) rBrk = Math.max(0, Math.min(1, refBrake));
        if (refThrottle !== undefined && refThrottle !== null && Number.isFinite(refThrottle)) {
          rThr = Math.max(0, Math.min(1, refThrottle));
        }
      }
    } else {
      rBrk = this._pendingRefBrake;
      rThr = this._pendingRefThrottle;
    }

    this.traceThrottle[this.head] = throttle;
    this.traceBrake[this.head] = brake;
    this.traceSteer[this.head] = steer;
    this.traceRefBrake[this.head] = rBrk;
    this.traceRefThrottle[this.head] = rThr;
    if (Number.isFinite(rBrk) || Number.isFinite(rThr)) this.hasRefTrace = true;
    this.head = (this.head + 1) % TRACE_LEN;
    if (this.count < TRACE_LEN) this.count++;
    this.gTrailLat[this.gTrailHead] = this.latG;
    this.gTrailLon[this.gTrailHead] = this.lonG;
    this.gTrailHead = (this.gTrailHead + 1) % TRAIL_LEN;
    if (this.gTrailCount < TRAIL_LEN) this.gTrailCount++;
    if (tick % (TICK_RATE / 20) && !finished) return;
    if (this._lapCount >= this._lapCap) {
      const nextCap = this._lapCap * 2;
      const nextBuf = new Float64Array(nextCap * ROW_STRIDE);
      nextBuf.set(this._lapBuf, 0);
      this._lapBuf = nextBuf;
      this._lapCap = nextCap;
    }
    const base = this._lapCount * ROW_STRIDE;
    const buf = this._lapBuf;
    const corners = driverWheelIndices(state);
    const ffbCommand = ffb?.command ?? null;
    buf[base] = tick;
    buf[base + 1] = finished ? 1 : state.lapProgress;
    buf[base + 2] = state.speed * 3.6;
    buf[base + 3] = Math.round(sim.rpm() ?? 0);
    buf[base + 4] = sim.gear() ?? 1;
    buf[base + 5] = throttle;
    buf[base + 6] = brake;
    buf[base + 7] = steer;
    buf[base + 8] = this.latG;
    buf[base + 9] = this.lonG;
    buf[base + 10] = sim.ffbTorque();
    buf[base + 19] = steer * RIM_LOCK_DEG;
    buf[base + 20] = ffbCommand === null ? NaN : ffbCommand;
    buf[base + 21] = ffbCommand === null ? NaN : Number(ffb.saturated);
    buf[base + 26] = sim.wet ? 1 : 0;
    const fnLoad = sim.tireLoad;
    const fnFx = sim.tireFx;
    const fnFy = sim.tireFy;
    const fnCore = sim.tireCore;
    const fnGrip = sim.tireGrip;
    const fnUtil = sim.tireUtilization;
    for (let k = 0; k < 4; k++) {
      const idx = corners[k];
      const tire = wheels[idx];
      buf[base + 11 + k] = tire.slipAngle;
      buf[base + 15 + k] = Math.round(sim.tireTemp(idx) ?? 0);
      buf[base + 22 + k] = tire.slipRatio;
      buf[base + 27 + k] = fnLoad ? (fnLoad.call(sim, idx) ?? NaN) : NaN;
      buf[base + 31 + k] = fnFx ? (fnFx.call(sim, idx) ?? NaN) : NaN;
      buf[base + 35 + k] = fnFy ? (fnFy.call(sim, idx) ?? NaN) : NaN;
      buf[base + 39 + k] = fnCore ? (fnCore.call(sim, idx) ?? NaN) : NaN;
      buf[base + 43 + k] = fnGrip ? (fnGrip.call(sim, idx) ?? NaN) : NaN;
      buf[base + 47 + k] = fnUtil ? (fnUtil.call(sim, idx) ?? NaN) : NaN;
      buf[base + 51 + k] = tire.compression * 1000;
    }
    this._lapCount++;
    this._lapRowsCache = null;
  }

  /**
   * Scrub-exact 100 Hz replay telemetry sync (zero heap allocations).
   * Directly populates the 400-sample (4s @ 100 Hz) rolling throttle/brake/steer
   * trace backward from `tape.ticks` around `Math.floor(tape.time)` and reconstructs
   * the spike-free G-force friction circle + breadcrumb trail from `tape._view`
   * snapshots. Works identically at 0.25x, 0.5x, 1x, 2x, paused, single-frame step,
   * and arbitrary forward/backward timeline scrubbing.
   */
  syncFromTape(tape, wet = false) {
    if (!tape || !tape.ticks) {
      this.head = this.count = 0;
      this.traceRefBrake.fill(NaN);
      this.traceRefThrottle.fill(NaN);
      this.hasRefTrace = false;
      this.slipBalance = 0;
      this.slipDelta = 0;
      this.gTrailHead = this.gTrailCount = 0;
      this.throttle = this.brake = this.steer = 0;
      this.latG = this.lonG = this.peakG = 0;
      this.lockup = this.preLock = false;
      this.hasPrevVel = false;
      this._lastSyncTape = null;
      this._lastSyncTick = -1;
      return false;
    }

    const lapTicks = Math.max(0, Number.isFinite(tape.lapTicks) ? Math.floor(tape.lapTicks) : 0);
    const rawTime = Number.isFinite(tape.time) ? Math.floor(tape.time) : 0;
    const curTick = Math.max(0, Math.min(lapTicks, rawTime));
    if (tape === this._lastSyncTape && curTick === this._lastSyncTick) return false;

    this._lastSyncTape = tape;
    this._lastSyncTick = curTick;
    this._lastDrawMs = -Infinity;
    this.hasPrevVel = false;
    this.lastTick = curTick;

    const ticks = tape.ticks;
    const maxRec = Math.floor(ticks.byteLength / TAPE_RECORD_BYTES) - 1;
    if (curTick <= 0 || maxRec < 0) {
      this.head = this.count = 0;
      this.gTrailHead = this.gTrailCount = 0;
      this.throttle = this.brake = this.steer = 0;
      this.latG = this.lonG = this.peakG = 0;
      this.lockup = this.preLock = false;
      return true;
    }

    // 1. Populate exact 100 Hz rolling 4s pedal & steering trace backward from curTick
    const samples = Math.min(TRACE_LEN, Math.floor((curTick - 1) / TAPE_STRIDE) + 1);
    const startTick = curTick - (samples - 1) * TAPE_STRIDE;
    const tThr = this.traceThrottle;
    const tBrk = this.traceBrake;
    const tStr = this.traceSteer;
    const tRefB = this.traceRefBrake;
    const tRefT = this.traceRefThrottle;
    for (let i = 0; i < samples; i++) {
      const tick = startTick + i * TAPE_STRIDE;
      const rec = Math.min(maxRec, Math.max(0, tick - 1));
      const o = rec * TAPE_RECORD_BYTES;
      tStr[i] = ticks.getInt16(o, true) / 32767;
      tThr[i] = ticks.getUint16(o + 2, true) / 65535;
      tBrk[i] = ticks.getUint16(o + 4, true) / 65535;
      tRefB[i] = NaN;
      tRefT[i] = NaN;
    }
    this.hasRefTrace = false;
    this.count = samples;
    this.head = samples % TRACE_LEN;
    this.steer = tStr[samples - 1];
    this.throttle = tThr[samples - 1];
    this.brake = tBrk[samples - 1];

    // 2. Lockup / pre-lock & slip-balance readout from current replay frame
    let lockup = false;
    let preLock = false;
    const curr = tape.curr;
    const isWet = Boolean(wet || tape.wet);
    if (this.brake > 0 && curr?.wheels?.length >= 4 && curr.speed * 3.6 >= 10) {
      const lockThresh = isWet ? -0.35 : -0.45;
      const preThresh = isWet ? -0.11 : -0.16;
      const wheels = curr.wheels;
      for (let i = 0; i < 4; i++) {
        const w = wheels[i];
        if (!(w.compression > 0.008)) continue;
        if (w.slipRatio <= lockThresh) {
          lockup = true;
          preLock = true;
          break;
        }
        if (w.slipRatio <= preThresh) preLock = true;
      }
    }
    this.lockup = lockup;
    this.preLock = preLock;
    if (curr?.wheels?.length >= 4 && curr.speed > 6) {
      const w = curr.wheels;
      const sf = 0.5 * (Math.abs(w[0].slipAngle || 0) + Math.abs(w[1].slipAngle || 0));
      const sr = 0.5 * (Math.abs(w[2].slipAngle || 0) + Math.abs(w[3].slipAngle || 0));
      this.slipDelta = sf - sr;
      const gate = Math.max(0, Math.min(1, (sf + sr - 0.014) / 0.024));
      this.slipBalance = Math.max(-1, Math.min(1, (-(sf - sr) / 0.095) * gate));
    } else {
      this.slipDelta = 0;
      this.slipBalance = 0;
    }

    // 3. Spike-free G-force & 45-sample breadcrumb trail directly from 100 Hz snapshots
    const dv = tape._view;
    const totalFrames = Math.ceil(lapTicks / TAPE_STRIDE) + 1;
    const hasSnapshots =
      dv instanceof DataView &&
      totalFrames >= 2 &&
      dv.byteLength >= totalFrames * TAPE_SNAPSHOT_BYTES;

    if (hasSnapshots) {
      const curFrame = Math.min(totalFrames - 1, Math.max(0, Math.floor(curTick / TAPE_STRIDE)));
      if (curFrame >= 1) {
        const warmStart = Math.max(1, curFrame - (TRAIL_LEN + 12));
        const trailStart = Math.max(1, curFrame - TRAIL_LEN + 1);
        const gLatArr = this.gTrailLat;
        const gLonArr = this.gTrailLon;
        let smLat = 0;
        let smLon = 0;
        let hasSm = false;
        let trailIdx = 0;
        let peakG = 0;
        for (let f = warmStart; f <= curFrame; f++) {
          const pBase = (f - 1) * TAPE_SNAPSHOT_BYTES;
          const cBase = f * TAPE_SNAPSHOT_BYTES;
          const tPrev = dv.getUint32(pBase, true);
          const tCurr = dv.getUint32(cBase, true);
          const dt = (tCurr - tPrev) / TICK_RATE;
          if (dt > 0) {
            const ax = (dv.getFloat32(cBase + 32, true) - dv.getFloat32(pBase + 32, true)) / dt;
            const ay = (dv.getFloat32(cBase + 36, true) - dv.getFloat32(pBase + 36, true)) / dt;
            const az = (dv.getFloat32(cBase + 40, true) - dv.getFloat32(pBase + 40, true)) / dt;
            const ix = -dv.getFloat32(cBase + 16, true);
            const iy = -dv.getFloat32(cBase + 20, true);
            const iz = -dv.getFloat32(cBase + 24, true);
            const iw = dv.getFloat32(cBase + 28, true);
            const tx = 2 * (iy * az - iz * ay);
            const ty = 2 * (iz * ax - ix * az);
            const tz = 2 * (ix * ay - iy * ax);
            const lx = ax + iw * tx + (iy * tz - iz * ty);
            const lz = az + iw * tz + (ix * ty - iy * tx);
            const rawLat = Math.max(-3.5, Math.min(3.5, lx / GRAVITY));
            const rawLon = Math.max(-3.5, Math.min(3.5, lz / GRAVITY));
            if (Number.isFinite(rawLat) && Number.isFinite(rawLon)) {
              if (!hasSm) {
                smLat = rawLat;
                smLon = rawLon;
                hasSm = true;
              } else {
                const alpha = 1 - Math.exp(-12 * dt);
                smLat += (rawLat - smLat) * alpha;
                smLon += (rawLon - smLon) * alpha;
              }
            }
          }
          if (f >= trailStart) {
            gLatArr[trailIdx] = smLat;
            gLonArr[trailIdx] = smLon;
            trailIdx++;
            const gMag = Math.hypot(smLat, smLon);
            if (gMag > peakG) peakG = gMag;
          }
        }
        this.latG = smLat;
        this.lonG = smLon;
        this.peakG = peakG;
        this.gTrailCount = trailIdx;
        this.gTrailHead = trailIdx % TRAIL_LEN;
      } else {
        this.latG = this.lonG = this.peakG = 0;
        this.gTrailCount = this.gTrailHead = 0;
      }
    } else if (tape.prev?.linVel && curr?.linVel && curr?.quat && curr.tick > tape.prev.tick) {
      // Fallback for lightweight tapes without raw snapshot DataView
      const dt = (curr.tick - tape.prev.tick) / TICK_RATE;
      const ax = (curr.linVel[0] - tape.prev.linVel[0]) / dt;
      const ay = (curr.linVel[1] - tape.prev.linVel[1]) / dt;
      const az = (curr.linVel[2] - tape.prev.linVel[2]) / dt;
      const q = curr.quat;
      const ix = -q[0], iy = -q[1], iz = -q[2], iw = q[3];
      const tx = 2 * (iy * az - iz * ay);
      const ty = 2 * (iz * ax - ix * az);
      const tz = 2 * (ix * ay - iy * ax);
      const lx = ax + iw * tx + (iy * tz - iz * ty);
      const lz = az + iw * tz + (ix * ty - iy * tx);
      const lat = Math.max(-3.5, Math.min(3.5, lx / GRAVITY));
      const lon = Math.max(-3.5, Math.min(3.5, lz / GRAVITY));
      this.latG = Number.isFinite(lat) ? lat : 0;
      this.lonG = Number.isFinite(lon) ? lon : 0;
      this.peakG = Math.hypot(this.latG, this.lonG);
      this.gTrailLat[0] = this.latG;
      this.gTrailLon[0] = this.lonG;
      this.gTrailCount = 1;
      this.gTrailHead = 1;
    } else {
      this.latG = this.lonG = this.peakG = 0;
      this.gTrailCount = this.gTrailHead = 0;
    }

    return true;
  }

  /** Export latest completed lap (or live lap so far) as a MoTeC-ready CSV file. */
  exportCSV(trackHashHex = "track") {
    const useDone = this._doneCount > 0 && this._doneBuf;
    const buf = useDone ? this._doneBuf : this._lapBuf;
    const count = useDone ? this._doneCount : this._lapCount;
    if (!count) return false;
    const lines = new Array(count + 1);
    lines[0] = CSV_HEADER;
    for (let i = 0; i < count; i++) {
      lines[i + 1] = formatRow(buf, i * ROW_STRIDE).join(",");
    }
    const csv = lines.join("\n") + "\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sttr-telemetry-${trackHashHex.slice(0, 8)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  // Each dot is a force vector. Rotate lateral force into the driver's view
  // (+Fy is left) and express the radius as a fraction of available grip.
  // Also displays Surface vs. Core temps, thermal grip %, suspension travel /
  // bumpstop micro-bars, and live aero downforce + F/R balance readout.
  drawTires(canvas, state, sim, wet) {
    if (innerHeight <= 605 || innerWidth <= 805) return;
    const tick = Math.floor(state.tick / 8);
    if (this.contactFrame === tick && this.contactSource === sim) return;
    this.contactFrame = tick;
    this.contactSource = sim;
    const c = canvas.getContext("2d", { willReadFrequently: true });
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.clearRect(0, 0, 212, 124);
    c.textAlign = "left";
    c.font = '700 10px "Titillium Web",sans-serif';
    c.fillStyle = "#f4f7ff";
    c.fillText("TIRE FORCES", 8, 13);
    c.textAlign = "right";
    c.fillStyle = wet ? "#70dafa" : "#b2bdce";
    c.fillText(wet ? "WET" : "DRY", 204, 13);

    const hubs = driverWheelIndices(state);
    const wheels = state.wheels;
    const r = 14;
    let totalLoad = 0;
    let frontLoad = 0;
    for (let n = 0; n < 4; n++) {
      const i = hubs[n];
      const ox = n % 2 === 0 ? 6 : 109;
      const x = ox + 21;
      const y = 41 + (n >> 1) * 44;
      const load = sim.tireLoad(i) ?? 0;
      const tSurf = sim.tireTemp(i) ?? 0;
      const tCore = sim.tireCore?.(i);
      const tGrip = sim.tireGrip?.(i);
      const u = Math.max(0, Math.min(1, sim.tireUtilization(i) ?? 0));
      const fx = sim.tireFx(i) ?? 0;
      const fy = sim.tireFy(i) ?? 0;
      totalLoad += load;
      if (n < 2) frontLoad += load;

      // 1. Suspension travel / bumpstop vertical micro-bar (compression / 0.25 m)
      const comp = wheels?.[i]?.compression ?? 0;
      const trav = Math.max(0, Math.min(1, comp / MAX_SUSP_TRAVEL_M));
      const barH = r * 2;
      const barTop = y - r;
      c.fillStyle = "rgba(233,237,244,0.14)";
      c.fillRect(ox, barTop, 4, barH);
      const fillH = trav * barH;
      c.fillStyle = trav >= 0.90 ? "#ff4b42" : trav >= 0.78 ? "#ffc15a" : "#58c7e8";
      c.fillRect(ox, barTop + barH - fillH, 4, fillH);
      // 90% bumpstop threshold tick
      c.fillStyle = "rgba(255,96,78,0.65)";
      c.fillRect(ox, barTop + barH * 0.10, 4, 1);

      // 2. Tire friction circle & force vector
      const scale = (r * u) / Math.max(1e-5, Math.hypot(fx, fy));
      const px = x - fy * scale;
      const py = y - fx * scale;
      const color = u >= 0.98 ? "#ff604e" : u > 0.83 ? "#ffc15a" : "#62eddb";
      c.beginPath();
      c.arc(x, y, r, 0, 2 * Math.PI);
      c.strokeStyle = "#7b8b9d";
      c.lineWidth = 1;
      c.stroke();
      c.beginPath();
      c.moveTo(x - r, y); c.lineTo(x + r, y);
      c.moveTo(x, y - r); c.lineTo(x, y + r);
      c.strokeStyle = "#435163";
      c.stroke();
      c.beginPath(); c.moveTo(x, y); c.lineTo(px, py);
      c.lineWidth = 1.5; c.strokeStyle = color; c.stroke();
      c.beginPath(); c.arc(px, py, 2.5, 0, Math.PI * 2);
      c.fillStyle = load > 0 ? color : "#647181"; c.fill();

      // 3. Compact right-side readout: Surface °C + Grip %, Core °C + S/C bar, Load kN
      const tx = ox + 39;
      c.textAlign = "left";
      c.font = '700 9.5px "Titillium Web",sans-serif';
      c.fillStyle = "#bbc6d9";
      c.fillText(WHEEL_NAMES[n].toUpperCase(), tx, y - 6);
      c.font = '700 10px "JetBrains Mono",monospace';
      c.fillStyle = tempColor(tSurf);
      c.fillText(Math.round(tSurf) + "°", tx + 14, y - 6);
      if (Number.isFinite(tGrip) && tGrip > 0) {
        const gPct = Math.round(tGrip * 100);
        c.font = '600 8.5px "JetBrains Mono",monospace';
        c.fillStyle = gPct >= 98 ? "#90eab5" : gPct >= 93 ? "#ffc15a" : "#81caff";
        c.fillText(gPct + "%", tx + 39, y - 6);
      }

      // Surface vs. Core temperature indicator (core °C + dual stacked heat bars)
      const hasCore = Number.isFinite(tCore);
      c.font = '600 8.5px "JetBrains Mono",monospace';
      c.fillStyle = "#8a98ad";
      c.fillText("C", tx, y + 4);
      c.fillStyle = hasCore ? tempColor(tCore) : "#8a98ad";
      c.fillText(hasCore ? Math.round(tCore) + "°" : "—", tx + 7, y + 4);
      // Dual 22 px thermal strip: top = Surface (20..130°C), bottom = Core (20..130°C)
      const stripX = tx + 34;
      const stripW = 24;
      const surfNorm = Math.max(0, Math.min(1, (tSurf - 20) / 110));
      const coreNorm = hasCore ? Math.max(0, Math.min(1, (tCore - 20) / 110)) : surfNorm;
      c.fillStyle = "rgba(233,237,244,0.12)";
      c.fillRect(stripX, y - 2, stripW, 2.5);
      c.fillRect(stripX, y + 1.5, stripW, 2.5);
      c.fillStyle = tempColor(tSurf);
      c.fillRect(stripX, y - 2, stripW * surfNorm, 2.5);
      c.fillStyle = hasCore ? tempColor(tCore) : "#62eddb";
      c.fillRect(stripX, y + 1.5, stripW * coreNorm, 2.5);

      // Vertical load in kN
      c.fillStyle = "#f6f8fc";
      c.font = '9px "JetBrains Mono",monospace';
      c.fillText(state.tick ? (load / 1000).toFixed(2) + " kN" : "— kN", tx, y + 14);
    }

    // 4. Compact live Aero Downforce (+X.X kN) & F/R Balance footer
    c.fillStyle = "rgba(233,237,244,0.12)";
    c.fillRect(8, 106, 196, 1);
    c.font = '600 9px "JetBrains Mono",monospace';
    c.textAlign = "left";
    const aeroN = state.tick ? Math.max(0, totalLoad - STATIC_WEIGHT_N) : 0;
    const aeroKn = aeroN / 1000;
    c.fillStyle = aeroKn > 0.25 ? "#62eddb" : "#9aa8bd";
    c.fillText(state.tick ? `DF +${aeroKn.toFixed(1)} kN` : "DF — kN", 8, 118);
    c.textAlign = "right";
    if (state.tick && totalLoad > 500) {
      const fPct = Math.max(0, Math.min(100, Math.round((frontLoad / totalLoad) * 100)));
      c.fillStyle = "#dbe4f0";
      c.fillText(`BAL ${fPct}/${100 - fPct} F/R`, 204, 118);
    } else {
      c.fillStyle = "#9aa8bd";
      c.fillText("BAL —", 204, 118);
    }
    c.textAlign = "left";
  }

  _drawRefSeries(ctx, arr, color, gx, gy, gw, gh, yOffset, yScale, lw = 1.3) {
    if (this.count < 2) return;
    ctx.save();
    ctx.setLineDash?.([4, 3]);
    ctx.beginPath();
    let inSeg = false;
    let anySeg = false;
    for (let i = 0; i < this.count; i++) {
      const idx = (this.head - this.count + i + TRACE_LEN) % TRACE_LEN;
      const v = arr[idx];
      if (!Number.isFinite(v)) {
        inSeg = false;
        continue;
      }
      const x = gx + (i / (TRACE_LEN - 1)) * gw;
      const y = gy + gh * (yOffset - v * yScale);
      if (!inSeg) {
        ctx.moveTo(x, y);
        inSeg = true;
      } else {
        ctx.lineTo(x, y);
        anySeg = true;
      }
    }
    if (anySeg) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawSeries(ctx, arr, color, gx, gy, gw, gh, yOffset, yScale, lw = 1.6) {
    if (this.count < 2) return;
    ctx.beginPath();
    for (let i = 0; i < this.count; i++) {
      const idx = (this.head - this.count + i + TRACE_LEN) % TRACE_LEN;
      const x = gx + (i / (TRACE_LEN - 1)) * gw;
      const y = gy + gh * (yOffset - arr[idx] * yScale);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "rgba(5,9,15,0.65)";
    ctx.lineWidth = lw + 2;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.stroke();
  }

  _drawBar(ctx, x, gy, barW, gh, val, color, clip = false) {
    ctx.fillStyle = "rgba(233,237,244,0.14)";
    ctx.fillRect(x, gy, barW, gh);
    const h = Math.max(0, Math.min(1, val)) * gh;
    ctx.fillStyle = clip ? "#ff3b2e" : color;
    ctx.fillRect(x, gy + gh - h, barW, h);
  }

  draw(ffb, nowMs = undefined) {
    if (!this.visible || !this.ctx) return;
    const now = Number.isFinite(nowMs) ? nowMs : (typeof performance !== "undefined" ? performance.now() : 0);
    if (now - this._lastDrawMs < DRAW_MIN_MS) return;
    this._lastDrawMs = now;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);

    // ---- 1. Rolling 4s Pedal & Steering Trace (left 168 px) ----------------
    const gx = 6, gy = 14, gw = 158, gh = 78;

    // ---- 1a. Compact Understeer / Oversteer Slip-Balance Bar (top header y=2..10) ----
    const bal = Math.max(-1, Math.min(1, this.slipBalance || 0));
    const absBal = Math.abs(bal);
    const sbX = gx + 15;
    const sbW = gw - 30;
    const sbY = 4;
    const sbH = 4;
    const sbMid = sbX + sbW * 0.5;
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = "left";
    ctx.fillStyle = bal < -0.18 ? (bal < -0.58 ? "#ff594f" : "#ffb32c") : "rgba(219,228,240,0.48)";
    ctx.fillText("US", gx, 9);
    ctx.textAlign = "right";
    ctx.fillStyle = bal > 0.18 ? (bal > 0.58 ? "#c084fc" : "#22e0d0") : "rgba(219,228,240,0.48)";
    ctx.fillText("OS", gx + gw, 9);
    ctx.textAlign = "left";
    // Track trough & neutral emerald sweet-spot window (±16% around center)
    ctx.fillStyle = "rgba(233,237,244,0.14)";
    ctx.fillRect(sbX, sbY, sbW, sbH);
    const sweetHalf = sbW * 0.08;
    ctx.fillStyle = "rgba(55,214,122,0.22)";
    ctx.fillRect(sbMid - sweetHalf, sbY, sweetHalf * 2, sbH);
    ctx.fillStyle = "rgba(233,237,244,0.45)";
    ctx.fillRect(sbMid - 0.5, sbY - 1, 1, sbH + 2);
    // Live slip-balance fill & marker needle
    const fillPx = bal * (sbW * 0.5);
    const balColor = absBal <= 0.16
      ? "#37d67a"
      : bal < 0
        ? (bal < -0.58 ? "#ff594f" : "#ffb32c")
        : (bal > 0.58 ? "#c084fc" : "#22e0d0");
    if (Math.abs(fillPx) >= 0.6) {
      ctx.fillStyle = balColor;
      if (fillPx < 0) ctx.fillRect(sbMid + fillPx, sbY, -fillPx, sbH);
      else ctx.fillRect(sbMid, sbY, fillPx, sbH);
    }
    const needleX = sbMid + fillPx;
    ctx.fillStyle = "#f4f8ff";
    ctx.fillRect(needleX - 1, sbY - 1.5, 2, sbH + 3);

    // Subtle baseline & midline hairlines (unboxed)
    ctx.strokeStyle = "rgba(233,237,244,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gx, gy + gh); ctx.lineTo(gx + gw, gy + gh);
    ctx.moveTo(gx, gy + gh * 0.5); ctx.lineTo(gx + gw, gy + gh * 0.5);
    ctx.moveTo(gx, gy); ctx.lineTo(gx + gw, gy);
    ctx.stroke();

    // Ghost/PB translucent dashed reference brake & throttle curves directly behind live trace
    if (this.hasRefTrace) {
      this._drawRefSeries(ctx, this.traceRefThrottle, "rgba(82,232,146,0.44)", gx, gy, gw, gh, 1, 0.96, 1.3);
      this._drawRefSeries(ctx, this.traceRefBrake, "rgba(255,118,108,0.50)", gx, gy, gw, gh, 1, 0.96, 1.35);
    }

    // Steering centered on midline, throttle & brake 0..1 bottom→top
    this._drawSeries(ctx, this.traceSteer, "rgba(34,224,208,0.85)", gx, gy, gw, gh, 0.5, 0.45, 1.3);
    this._drawSeries(ctx, this.traceBrake, "#ff4b42", gx, gy, gw, gh, 1, 0.96, 1.8);
    this._drawSeries(ctx, this.traceThrottle, "#37d67a", gx, gy, gw, gh, 1, 0.96, 1.8);

    // Compact legend caption beneath trace
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = "#dbe4f0";
    ctx.fillText("THR", gx, gy + gh + 14);
    ctx.fillStyle = "#37d67a"; ctx.fillRect(gx + 22, gy + gh + 8, 8, 3);
    ctx.fillStyle = "#dbe4f0";
    ctx.fillText("BRK", gx + 38, gy + gh + 14);
    ctx.fillStyle = "#ff4b42"; ctx.fillRect(gx + 60, gy + gh + 8, 8, 3);
    ctx.fillStyle = "#dbe4f0";
    ctx.fillText("STR", gx + 76, gy + gh + 14);
    ctx.fillStyle = "#22e0d0"; ctx.fillRect(gx + 98, gy + gh + 8, 8, 3);
    if (this.hasRefTrace) {
      ctx.fillStyle = "rgba(219,228,240,0.72)";
      ctx.fillText("REF", gx + 114, gy + gh + 14);
      ctx.fillStyle = "rgba(255,118,108,0.75)";
      ctx.fillRect(gx + 136, gy + gh + 8, 4, 2);
      ctx.fillRect(gx + 142, gy + gh + 8, 4, 2);
    }

    // ---- 2. Live Vertical Pedal + FFB Command Bars ------------
    const bx = 176;
    const barW = 7;
    if (this.preLock && !this.lockup) {
      // Fast dual-stroke amber highlight (replaces slow software ctx.shadowBlur)
      const bh = Math.max(0, Math.min(1, this.brake)) * gh;
      if (bh > 0.5) {
        ctx.fillStyle = "rgba(255,179,44,0.28)";
        ctx.fillRect(bx - 2, gy + gh - bh - 1, barW + 4, bh + 2);
      }
      this._drawBar(ctx, bx, gy, barW, gh, this.brake, "#ffb32c");
      if (bh > 0.5) {
        ctx.strokeStyle = "rgba(255,216,120,0.82)";
        ctx.lineWidth = 1;
        ctx.strokeRect(bx - 0.5, gy + gh - bh - 0.5, barW + 1, bh + 1);
      }
    } else {
      this._drawBar(ctx, bx, gy, barW, gh, this.brake, this.lockup ? "#ff2e22" : "#ff4b42");
    }
    this._drawBar(ctx, bx + 11, gy, barW, gh, this.throttle, "#37d67a");
    // No wheel attached means no command. Never mark raw rack torque as clipping.
    this._drawBar(ctx, bx + 22, gy, barW, gh, Math.abs(ffb?.command ?? 0), "#22e0d0", ffb?.saturated);
    if (ffb && ffb.lastClipFrac > 0.04) {
      ctx.fillStyle = ffb.lastClipFrac > 0.18 ? "#ff3b2e" : "#ffb32c";
      ctx.fillRect(bx + 22, gy - 2, barW, 2);
    }
    if (this.lockup) {
      ctx.fillStyle = "#ff4b42";
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillText("LOCK", bx - 1, gy - 3);
    } else if (this.preLock) {
      ctx.fillStyle = "#ffb32c";
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillText("SLIP", bx - 1, gy - 3);
    }
    ctx.fillStyle = "#dbe4f0";
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillText("B", bx + 1, gy + gh + 13);
    ctx.fillText("T", bx + 12, gy + gh + 13);
    ctx.fillText(ffb ? "F" : "–", bx + 23, gy + gh + 13);

    // ---- 3. 3.0 G Dynamic 2D Friction Circle (right 92 px) -----------------
    const cx = 258, cy = 53, rad = 38;
    const gScale = rad / G_METER_MAX;
    const gClamp = G_METER_MAX + 0.05;

    // Dark outer halo + 3G / 2G / 1G rings + crosshairs
    ctx.strokeStyle = "rgba(5,9,15,0.6)";
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();

    ctx.strokeStyle = "rgba(233,237,244,0.24)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke(); // 3.0 G outer ring
    ctx.strokeStyle = "rgba(233,237,244,0.14)";
    ctx.beginPath();
    ctx.arc(cx, cy, rad * (2 / G_METER_MAX), 0, Math.PI * 2); // 2.0 G ring
    ctx.moveTo(cx + rad * (1 / G_METER_MAX), cy);
    ctx.arc(cx, cy, rad * (1 / G_METER_MAX), 0, Math.PI * 2); // 1.0 G ring
    ctx.stroke();
    ctx.strokeStyle = "rgba(233,237,244,0.12)";
    ctx.beginPath();
    ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
    ctx.stroke();

    // Subtle 1G / 2G / 3G ring markers (cleanly spaced, zero overlap)
    ctx.font = '600 7.5px "JetBrains Mono", monospace';
    ctx.fillStyle = "rgba(219,228,240,0.48)";
    ctx.textAlign = "left";
    ctx.fillText("1", cx + 2.5, cy - rad * (1 / G_METER_MAX) + 2);
    ctx.fillText("2", cx + 2.5, cy - rad * (2 / G_METER_MAX) + 2);
    ctx.fillText("3G", cx + rad * 0.68, cy - rad * 0.76);

    // Batched breadcrumb trail: 4 alpha buckets (4 strokes instead of 44, zero allocations)
    const count = this.gTrailCount;
    if (count > 1) {
      const segs = count - 1;
      const nBuckets = G_TRAIL_BUCKETS.length;
      ctx.lineWidth = 1.6;
      for (let b = 0; b < nBuckets; b++) {
        const s0 = Math.floor((b * segs) / nBuckets);
        const s1 = Math.floor(((b + 1) * segs) / nBuckets);
        if (s1 <= s0) continue;
        ctx.strokeStyle = G_TRAIL_BUCKETS[b];
        ctx.beginPath();
        for (let i = s0; i <= s1; i++) {
          const idx = (this.gTrailHead - count + i + TRAIL_LEN) % TRAIL_LEN;
          const px = cx + Math.max(-gClamp, Math.min(gClamp, this.gTrailLat[idx])) * gScale;
          const py = cy - Math.max(-gClamp, Math.min(gClamp, this.gTrailLon[idx])) * gScale;
          if (i === s0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }

    // Live G dot (fast dual-layer glow, zero shadowBlur)
    const gxDot = cx + Math.max(-gClamp, Math.min(gClamp, this.latG)) * gScale;
    const gyDot = cy - Math.max(-gClamp, Math.min(gClamp, this.lonG)) * gScale;
    ctx.fillStyle = "rgba(34,224,208,0.28)";
    ctx.beginPath(); ctx.arc(gxDot, gyDot, 5.8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#22e0d0";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(gxDot, gyDot, 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Numeric G readout
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = "#eef2f6";
    ctx.textAlign = "center";
    ctx.fillText(`${Math.hypot(this.latG, this.lonG).toFixed(2)}G  PK ${this.peakG.toFixed(1)}`, cx, gy + gh + 14);
    ctx.textAlign = "left";
  }
}
