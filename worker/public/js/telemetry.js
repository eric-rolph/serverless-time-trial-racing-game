// Unboxed APEX Pro Telemetry Overlay + Lap CSV Exporter (read-only on SimStateV1).
// Draws directly onto a transparent canvas with dark halo strokes (zero boxes):
//   • Rolling 4-second pedal & steering sparkline (throttle green, brake red,
//     steering cyan — Garage 61 / MoTeC style);
//   • Live vertical pedal + FFB command and saturation meter;
//   • Live 2D G-force friction circle with fading trail & peak G readout;
//   • Compact 20 Hz lap telemetry ring/log for 1-click CSV export (KeyX).
import { RIM_LOCK_DEG } from "./input.js";
import { roadContactMask } from "./haptics.js";
import { brakingSlipLevel, travelSlip } from "./wheel-contact.js";
import { rackWeight } from "./ffb.js";
import { Sim, TICK_RATE } from "./sim.js";

const TRACE_HZ = 100;
const TRACE_LEN = TRACE_HZ * 4;
const TRAIL_LEN = 45;
const TAPE_STRIDE = TICK_RATE / TRACE_HZ; // 4 physics ticks per 100 Hz sample
const TAPE_RECORD_BYTES = 8;
const GRAVITY = 9.81;
// vehicle.c: max_travel and sBumpStopForce's final 30 mm of stroke.
const MAX_SUSP_TRAVEL_M = 0.145;
const BUMP_STOP_M = 0.115;
const DRAW_MIN_MS = 16; // 60 Hz cap for 2D Skia telemetry redraws
const G_METER_MAX = 4; // the outer ring: fast turns reach 3.8
// Presentation travel is bounded for comfort before filtering, separately
// from the measured accelerations shown in the G meter and written to CSV.
const VIEW_G_LIMIT = 3.5;

function sampleAcceleration(out, previous, state, dt, alpha) {
  const v = state.linVel;
  const ax = (v[0] - previous[0]) / dt;
  const ay = (v[1] - previous[1]) / dt + GRAVITY;
  const az = (v[2] - previous[2]) / dt;
  // Rotate the velocity difference by the inverse chassis quaternion.
  const q = state.quat;
  const ix = -q[0], iy = -q[1], iz = -q[2], iw = q[3];
  const tx = 2 * (iy * az - iz * ay);
  const ty = 2 * (iz * ax - ix * az);
  const tz = 2 * (ix * ay - iy * ax);
  const lat = (ax + iw * tx + (iy * tz - iz * ty)) / GRAVITY;
  const lon = (az + iw * tz + (ix * ty - iy * tx)) / GRAVITY;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    out.latG = out.lonG = out.viewLatG = out.viewLonG = 0;
    return;
  }
  out.latG += (lat - out.latG) * alpha;
  out.lonG += (lon - out.lonG) * alpha;
  out.viewLatG += (Math.max(-VIEW_G_LIMIT, Math.min(VIEW_G_LIMIT, lat)) - out.viewLatG) * alpha;
  out.viewLonG += (Math.max(-VIEW_G_LIMIT, Math.min(VIEW_G_LIMIT, lon)) - out.viewLonG) * alpha;
  out.peakG = Math.max(out.peakG, Math.hypot(out.latG, out.lonG));
}

// Keep direction when a braking and cornering vector extends beyond the dial.
function dialScale(radius, lat, lon) {
  return radius / Math.max(G_METER_MAX, Math.hypot(lat, lon));
}

const ROW_STRIDE = 77;
const INIT_ROW_CAP = 2560; // ~128 s at 20 Hz without reallocation
const MAX_ROWS = 16 * INIT_ROW_CAP; // 34 min, 25 MB: a longer race keeps its latest part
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
  "brake_temp_fl_c", "brake_temp_fr_c", "brake_temp_rl_c", "brake_temp_rr_c",
  "brake_pressure", "ers_soc", "drs_open",
  "tire_wear_fl", "tire_wear_fr", "tire_wear_rl", "tire_wear_rr",
  "pos_x_m", "pos_y_m", "pos_z_m",
  ...WHEEL_NAMES.map(name => "wheel_omega_" + name + "_rad_s"),
  ...WHEEL_NAMES.map(name => "tire_flat_" + name),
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
  for (let k = 0; k < 4; k++) {
    const bt = buf[base + 55 + k];
    row[55 + k] = Number.isFinite(bt) ? bt.toFixed(1) : "";
  }
  const bp = buf[base + 59], es = buf[base + 60], dr = buf[base + 61];
  row[59] = Number.isFinite(bp) ? bp.toFixed(4) : "";
  row[60] = Number.isFinite(es) ? es.toFixed(4) : "";
  row[61] = Number.isFinite(dr) ? dr.toFixed(3) : "";
  for (let k = 0; k < 4; k++) {
    const tw = buf[base + 62 + k];
    row[62 + k] = Number.isFinite(tw) ? tw.toFixed(4) : "";
    const omega = buf[base + 69 + k], flat = buf[base + 73 + k];
    row[69 + k] = Number.isFinite(omega) ? omega.toFixed(3) : "";
    row[73 + k] = Number.isFinite(flat) ? flat.toFixed(4) : "";
  }
  for (let k = 0; k < 3; k++) {
    const px = buf[base + 66 + k];
    row[66 + k] = Number.isFinite(px) ? px.toFixed(3) : "";
  }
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

// Keep raw torque for the plot and CSV. Auto uses sustained turns only.
const TURN_TICKS = TICK_RATE / 4;
const RECOVERY_TICKS = TICK_RATE / 2;
const MIN_TURN_STEER = .02 * 32767;
const MIN_TURN_NM = 4;
const MIN_TURN_MPS = 15;

export class RackTrace {
  constructor(limit) {
    this.rack = new Float32Array(limit);
    this.speed = new Float32Array(limit);
    this.steerDeg = new Float32Array(limit);
    this.turn = new Int8Array(limit);
    this.clear();
  }

  clear() {
    this.length = this.peak = this.recovery = 0;
  }

  record(nm, speed, steer, excludeFromAuto = false, lockDeg = RIM_LOCK_DEG) {
    if (this.length >= this.rack.length) return;
    const i = this.length++;
    const absNm = Math.abs(nm);
    this.rack[i] = nm;
    this.speed[i] = speed;
    this.steerDeg[i] = steer * lockDeg / 32767;
    if (Number.isFinite(nm)) this.peak = Math.max(this.peak, absNm);

    this.turn[i] = 0;
    if (excludeFromAuto) this.recovery = RECOVERY_TICKS;
    else if (this.recovery > 0) this.recovery--;
    else if (Number.isFinite(nm) && absNm >= MIN_TURN_NM && Number.isFinite(speed) && speed > MIN_TURN_MPS &&
        Math.abs(steer) >= MIN_TURN_STEER && Math.abs(steer) <= 32767) {
      this.turn[i] = Math.sign(steer);
    }
  }

  // Estimate only on request. Median effort over each continuous quarter
  // second rejects short kicks, even when there is no collision event.
  computeAutoFfbMaxNm(currentNm = 18, gain = 1) {
    if (!Number.isFinite(currentNm) || currentNm < 5 || currentNm > 50 ||
        !Number.isFinite(gain) || gain < 0 || gain > 1.5 || this.length < 4 * TICK_RATE) return null;
    const block = new Float32Array(TURN_TICKS);
    const loads = new Float32Array(Math.floor(this.length / TURN_TICKS));
    let side = 0, fill = 0, count = 0, left = 0;
    for (let i = 0; i < this.length; i++) {
      if (this.turn[i] !== side) {
        side = this.turn[i];
        fill = 0;
      }
      if (!side) continue;
      block[fill++] = Math.abs(this.rack[i]);
      if (fill !== TURN_TICKS) continue;
      block.sort();
      loads[count++] = (block[TURN_TICKS / 2 - 1] + block[TURN_TICKS / 2]) / 2;
      if (side > 0) left++;
      fill = 0;
    }
    if (count * TURN_TICKS < 4 * TICK_RATE || Math.min(left, count - left) * TURN_TICKS < TICK_RATE) return null;
    // rackWeight is monotone. Apply the same curve as the driving path to
    // P98, reserve 8% at unity or higher gain and round UP to a slider step.
    // Only raise the divisor. Auto must never amplify the driver's setting.
    const p98 = loads.subarray(0, count).sort()[Math.ceil(count * .98) - 1];
    const estimate = rackWeight(p98) * Math.max(1, gain) / .92;
    return Math.max(currentNm, Math.min(50, Math.ceil(estimate * 2) / 2));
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
        this.steerDeg[i].toFixed(3),this.rack[i].toFixed(6)].join(","));
    }
    return rows.join("\n")+"\n";
  }
}

export class TelemetryHUD {
  constructor(canvas, playback = false) {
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
    this.viewLatG = this.viewLonG = 0;
    this.prevVel = new Float32Array(3);
    this._contacts = { tireLoads: new Float32Array(4), partFlags: 0 };
    this.hasPrevVel = false;

    this.throttle = 0;
    this.brake = 0;
    this.steer = 0;

    // Lap CSV recorder (flat numeric columns at 20 Hz; zero string/array allocs during driving;
    // CSV strings formatted lazily ONLY on exportCSV() or lapRows getter inspection).
    this._lapCap = playback ? 1 : INIT_ROW_CAP; // playback never records a lap
    this._lapBuf = new Float64Array(this._lapCap * ROW_STRIDE);
    this._lapCount = this._lapFirst = 0;
    this._lapRowsCache = null;
    this._doneCap = 0;
    this._doneBuf = null;
    this._doneCount = 0;
    this._doneRowsCache = null;
    this._race = this._raceStarted = false;
    this._raceLapStartMs = 0;
    this.lastTick = 0;
    this.contactSource = null;
    this.contactFrame = -1;
    this._lastDrawMs = -Infinity;
    this._lastSyncTape = null;
    this._lastSyncTick = -1;
    this._replayForces = null;
    this.fullLock = this.lockup = false;
    this.preLock = false;
  }

  get lapRowCount() { return this._lapCount; }
  get completedRowCount() { return this._raceStarted ? 0 : this._doneCount; }

  get lapRows() {
    if (!this._lapRowsCache) this._lapRowsCache = formatTable(this._ordered(), this._lapCount);
    return this._lapRowsCache;
  }

  get lastCompletedRows() {
    if (this._raceStarted) return [];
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

  resetLap(state, discardFinished = false, race = false) {
    if (discardFinished) {
      this._doneCount = 0;
      this._doneRowsCache = null;
    }
    // Keep the last solo lap available through grid cancellation and
    // after returning to practice. A live race has its own continuous trace.
    this._race = race;
    this._raceLapStartMs = 0;
    this._raceStarted = false;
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
    this.viewLatG = this.viewLonG = 0;
    if (state?.linVel) {
      this.prevVel[0] = state.linVel[0];
      this.prevVel[1] = state.linVel[1];
      this.prevVel[2] = state.linVel[2];
      this.hasPrevVel = true;
    } else {
      this.prevVel[0] = this.prevVel[1] = this.prevVel[2] = 0;
      this.hasPrevVel = false;
    }
    this._lapCount = this._lapFirst = 0;
    this._lapRowsCache = null;
    this.throttle = this.brake = this.steer = 0;
    this.lastTick = 0;
    this.contactSource = null;
    this.contactFrame = -1;
    this._lastDrawMs = -Infinity;
    this._lastSyncTape = null;
    this._lastSyncTick = -1;
    this._replayForces = null;
    this.fullLock = this.lockup = false;
    this.preLock = false;
  }

  /** The rows from the oldest to the latest, once a long race has gone round the store. */
  _ordered() {
    if (!this._lapFirst) return this._lapBuf;
    const cut = this._lapFirst * ROW_STRIDE, out = new Float64Array(this._lapBuf.length);
    out.set(this._lapBuf.subarray(cut), 0);
    out.set(this._lapBuf.subarray(0, cut), this._lapBuf.length - cut);
    return out;
  }

  finishLap() {
    if (!this._lapCount) return;
    const needed = this._lapCount * ROW_STRIDE;
    if (!this._doneBuf || this._doneCap < this._lapCount) {
      this._doneCap = Math.max(this._lapCount, INIT_ROW_CAP);
      this._doneBuf = new Float64Array(this._doneCap * ROW_STRIDE);
    }
    this._doneBuf.set(this._ordered().subarray(0, needed), 0);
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

  // One filter for live readings and recorded laps. The replay accumulator
  // is independent of the live velocity history and the CSV recorder.
  static _sampleGrip(out, state, dt, brake, wet, contact) {
    const wheels = state?.wheels;
    const loads = contact?.tireLoads;
    const mask = roadContactMask(wheels, loads, contact?.partFlags);
    const moving = state?.speed > 6;
    const braking = brake > 0 && state?.speed * 3.6 >= 10;
    let front = 0, rear = 0, nf = 0, nr = 0;
    out.fullLock = out.lockup = out.preLock = false;
    for (let i = 0; i < 4; i++) {
      const w = wheels?.[i];
      if (!w || !(mask & (1 << i))) continue;
      // Trust an explicit load, including zero. Only older samples
      // without a load reading infer support from spring travel.
      const known = Number.isFinite(loads?.[i]) || Number.isFinite(w.load);
      if (braking && (known || w.compression > .008)) {
        const level = brakingSlipLevel(travelSlip(state, w), wet, loads?.[i] ?? w.load);
        if (level) out.preLock = true;
        if (level >= 2) out.lockup = true;
        if (level === 3) out.fullLock = true;
      }
      if (!moving || (!known && !(w.compression > .005)) || !Number.isFinite(w.slipAngle)) continue;
      if (i < 2) { front += Math.abs(w.slipAngle); nf++; }
      else { rear += Math.abs(w.slipAngle); nr++; }
    }
    // Comparing against an airborne axle would turn lift into understeer.
    let target = 0;
    if (nf && nr) {
      front /= nf;
      rear /= nr;
      out.slipDelta = front - rear;
      const gate = Math.max(0, Math.min(1, (front + rear - .014) / .024)) * Math.min(1, (state.speed - 6) / 10);
      target = Math.max(-1, Math.min(1, -out.slipDelta / .095 * gate));
    } else {
      out.slipDelta = 0;
    }
    // A pair-only viewer has no previous sample to smooth from.
    const rate = nf && nr ? 14 : 10;
    const alpha = dt > 0 ? 1 - Math.exp(-rate * Math.min(dt, .1)) : 1;
    out.slipBalance += (target - out.slipBalance) * alpha;
    if ((!nf || !nr) && Math.abs(out.slipBalance) < 1e-4) out.slipBalance = 0;
  }

  static _sampleForces(out, state, dt, brake, wet, contact) {
    TelemetryHUD._sampleGrip(out, state, dt, brake, wet, contact);
    const v = state.linVel;
    if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
      out.hasPrevVel = false;
      out.latG = out.lonG = out.viewLatG = out.viewLonG = 0;
      return;
    }
    if (out.hasPrevVel && dt > 0) {
      sampleAcceleration(out, out.prevVel, state, dt, 1 - Math.exp(-12 * dt));
    }
    out.prevVel[0] = v[0];
    out.prevVel[1] = v[1];
    out.prevVel[2] = v[2];
    out.hasPrevVel = true;
  }

  // Sample in the physics loop. The HUD gets a four-second history regardless
  // of screen refresh. Export every twentieth tick plus the exact finish.
  // Optional 7th/8th args accept `(refBrake, refThrottle)` (0..1 or null) OR a `{ brake, throttle }` ref object.
  record(state, tick, q, sim, ffb, finished, refBrake = undefined, refThrottle = undefined, lockDeg = RIM_LOCK_DEG, race = null) {
    // A solo lap ends at the nearest station wrap. The local race uses
    // the projected line, potentially several ticks later. Sample that
    // tick once, even off cadence. A lap of honour never starts a new lap.
    if (race) {
      finished = race.playerLapStartMs > this._raceLapStartMs;
      this._raceLapStartMs = race.playerLapStartMs;
    }
    if (this._race && tick > 0) this._raceStarted = true;
    if (tick % (TICK_RATE / TRACE_HZ) && !finished) return;
    const dt = (tick - this.lastTick) / TICK_RATE;
    this.lastTick = tick;
    const throttle = this.throttle = q.throttle / 65535;
    const brake = this.brake = q.brake / 65535;
    const steer = this.steer = q.steer / 32767;
    const contact = this._contacts;
    for (let i = 0; i < 4; i++) contact.tireLoads[i] = sim?.tireLoad?.(i) ?? NaN;
    contact.partFlags = sim?.partFlags?.() ?? 0;
    TelemetryHUD._sampleForces(this, state, dt, brake, sim?.wet, contact);
    const wheels = state.wheels;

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
    let at = this._lapCount;
    if (at >= MAX_ROWS) { // write over the oldest row
      at = this._lapFirst;
      this._lapFirst = (at + 1) % MAX_ROWS;
      this._lapCount--;
    } else if (at >= this._lapCap) {
      const nextCap = this._lapCap * 2;
      const nextBuf = new Float64Array(nextCap * ROW_STRIDE);
      nextBuf.set(this._lapBuf, 0);
      this._lapBuf = nextBuf;
      this._lapCap = nextCap;
    }
    const base = at * ROW_STRIDE;
    const buf = this._lapBuf;
    const corners = driverWheelIndices(state);
    const ffbCommand = ffb?.command ?? null;
    buf[base] = tick;
    // At five decimals only a timed crossing should print 1.00000.
    const progress = race ? Math.min(.99999, race.playerProgress) : state.lapProgress;
    buf[base + 1] = finished ? 1 : progress;
    buf[base + 2] = state.speed * 3.6;
    buf[base + 3] = Math.round(sim.rpm() ?? 0);
    buf[base + 4] = sim.gear() ?? 1;
    buf[base + 5] = throttle;
    buf[base + 6] = brake;
    buf[base + 7] = steer;
    buf[base + 8] = this.latG;
    buf[base + 9] = this.lonG;
    buf[base + 10] = sim.ffbTorque();
    buf[base + 19] = steer * lockDeg;
    buf[base + 20] = ffbCommand === null ? NaN : ffbCommand;
    buf[base + 21] = ffbCommand === null ? NaN : Number(ffb.saturated);
    buf[base + 26] = sim.wet ? 1 : 0;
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
      buf[base + 27 + k] = contact.tireLoads[idx];
      buf[base + 31 + k] = fnFx ? (fnFx.call(sim, idx) ?? NaN) : NaN;
      buf[base + 35 + k] = fnFy ? (fnFy.call(sim, idx) ?? NaN) : NaN;
      buf[base + 39 + k] = fnCore ? (fnCore.call(sim, idx) ?? NaN) : NaN;
      buf[base + 43 + k] = fnGrip ? (fnGrip.call(sim, idx) ?? NaN) : NaN;
      buf[base + 47 + k] = fnUtil ? (fnUtil.call(sim, idx) ?? NaN) : NaN;
      buf[base + 51 + k] = tire.compression * 1000;
      buf[base + 55 + k] = sim.brakeTemp ? sim.brakeTemp(idx) : NaN;
      buf[base + 62 + k] = sim.tireWear ? sim.tireWear(idx) : NaN;
      // The convenience getters return zero for an older kernel with no
      // reading. Reserve zero for measured standstill or undamaged tread.
      const attached = !tire.detached && !(contact.partFlags & (1 << (10 + idx)));
      const omega = sim.e ? sim.e.sim_wheel_omega?.(idx) : sim.wheelOmega?.(idx);
      const flat = sim.e ? sim.e.sim_tire_flat?.(idx) : sim.tireFlat?.(idx);
      buf[base + 69 + k] = attached && Number.isFinite(omega) ? omega : NaN;
      buf[base + 73 + k] = attached && Number.isFinite(flat) && flat >= 0 && flat <= 1 ? flat : NaN;
    }
    buf[base + 59] = sim.brakePressure ? sim.brakePressure() : NaN;
    buf[base + 60] = sim.energy ? sim.energy() : NaN;
    buf[base + 61] = sim.drsOpen ? sim.drsOpen() : NaN;
    const p = state.pos;
    buf[base + 66] = p ? p[0] : NaN;
    buf[base + 67] = p ? p[1] : NaN;
    buf[base + 68] = p ? p[2] : NaN;
    this._lapCount++;
    this._lapRowsCache = null;
  }

  // Extend the prefix once per sample, even when jumping straight to a lap's
  // finish. Rewinding restores the running peak and filters at the playhead.
  // One cache per active tape, 57 bytes per sample (~1.7 MB for five minutes).
  _syncForces(tape, tick, wet) {
    const end = tape.lapTicks;
    const frame = tick === end ? Math.ceil(end / TAPE_STRIDE) : Math.floor(tick / TAPE_STRIDE);
    if (!this._replayForces) {
      const count = Math.ceil(end / TAPE_STRIDE) + 1;
      const state = tape.stateAt(0, Sim._blankState());
      this._replayForces = {
        through: 0, state, prevVel: new Float32Array(state.linVel), hasPrevVel: true,
        latG: 0, lonG: 0, viewLatG: 0, viewLonG: 0, peakG: 0, slipDelta: 0, slipBalance: 0,
        lat: new Float64Array(count), lon: new Float64Array(count), peak: new Float64Array(count),
        viewLat: new Float64Array(count), viewLon: new Float64Array(count),
        delta: new Float64Array(count), balance: new Float64Array(count), locks: new Uint8Array(count),
      };
    }
    const c = this._replayForces;
    while (c.through < frame) {
      const f = ++c.through;
      // stateAt indexes snapshots on the 4-tick grid. The last snapshot
      // occupies the next slot even when the final interval was shorter.
      tape.stateAt(f * TAPE_STRIDE, c.state);
      const t = Math.min(end, f * TAPE_STRIDE);
      const dt = (t - (f - 1) * TAPE_STRIDE) / TICK_RATE;
      const brake = tape.ticks.getUint16((t - 1) * TAPE_RECORD_BYTES + 4, true) / 65535;
      const contact = tape.wheelContactsAt?.(t, this._contacts);
      TelemetryHUD._sampleForces(c, c.state, dt, brake, wet, contact);
      c.lat[f] = c.latG;
      c.lon[f] = c.lonG;
      c.peak[f] = c.peakG;
      c.viewLat[f] = c.viewLatG;
      c.viewLon[f] = c.viewLonG;
      c.delta[f] = c.slipDelta;
      c.balance[f] = c.slipBalance;
      c.locks[f] = c.fullLock ? 3 : c.lockup ? 2 : c.preLock ? 1 : 0;
    }
    this.latG = c.lat[frame];
    this.lonG = c.lon[frame];
    this.peakG = c.peak[frame];
    this.viewLatG = c.viewLat[frame];
    this.viewLonG = c.viewLon[frame];
    this.slipDelta = c.delta[frame];
    this.slipBalance = c.balance[frame];
    this.fullLock = c.locks[frame] === 3;
    this.lockup = c.locks[frame] >= 2;
    this.preLock = c.locks[frame] > 0;
    this.gTrailCount = Math.min(frame, TRAIL_LEN);
    this.gTrailHead = this.gTrailCount % TRAIL_LEN;
    for (let i = 0; i < this.gTrailCount; i++) {
      const f = frame - this.gTrailCount + 1 + i;
      this.gTrailLat[i] = c.lat[f];
      this.gTrailLon[i] = c.lon[f];
    }
  }

  /** A replay can sit on top of a paused run. Share the canvas, while
   * keeping the recorder, velocity history and pedal traces independent. */
  replayPanel(tape, wet, includeTraces = true) {
    const panel = this._replayPanel ??= new TelemetryHUD(this.canvas, true);
    panel.syncFromTape(tape, wet, includeTraces);
    return panel;
  }

  closeReplay() {
    this._replayPanel = null;
    this._lastDrawMs = -Infinity;
  }

  /** Rebuild controls and forces without changing the playhead or live lap. */
  syncFromTape(tape, wet = false, includeTraces = true) {
    if (!tape || !tape.ticks) {
      this.head = this.count = 0;
      this.traceRefBrake.fill(NaN);
      this.traceRefThrottle.fill(NaN);
      this.hasRefTrace = false;
      this.slipBalance = 0;
      this.slipDelta = 0;
      this.gTrailHead = this.gTrailCount = 0;
      this.throttle = this.brake = this.steer = 0;
      this.latG = this.lonG = this.viewLatG = this.viewLonG = this.peakG = 0;
      this.fullLock = this.lockup = this.preLock = false;
      this.hasPrevVel = false;
      this._lastSyncTape = null;
      this._lastSyncTick = -1;
      this._replayForces = null;
      return false;
    }

    const lapTicks = Math.max(0, Number.isFinite(tape.lapTicks) ? Math.floor(tape.lapTicks) : 0);
    const rawTime = Number.isFinite(tape.time) ? Math.floor(tape.time) : 0;
    const curTick = Math.max(0, Math.min(lapTicks, rawTime));
    const isWet = Boolean(wet || tape.wet);
    if (tape !== this._lastSyncTape || isWet !== this._lastSyncWet) {
      this._replayForces = null;
      this._lastSyncWet = isWet;
    } else if (curTick === this._lastSyncTick && (!includeTraces || this._tracesSynced)) return false;
    this._tracesSynced = includeTraces;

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
      this.latG = this.lonG = this.viewLatG = this.viewLonG = this.peakG = 0;
      this.fullLock = this.lockup = this.preLock = false;
      this.slipBalance = this.slipDelta = 0;
      return true;
    }

    // The camera uses the same filtered samples, even on a seek or a
    // paused frame. Hidden panels can skip rebuilding four seconds of inputs.
    const fullTape = typeof tape.stateAt === "function" && maxRec + 1 >= lapTicks;
    if (!includeTraces && fullTape) {
      this._syncForces(tape, curTick, isWet);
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

    // 2. Recorded laps own their snapshot layout. Never duplicate its byte size here.
    if (fullTape) {
      this._syncForces(tape, curTick, isWet);
      return true;
    }

    // Lightweight viewers with only a pair of states.
    const curr = tape.curr;
    TelemetryHUD._sampleGrip(this, curr, 0, this.brake, isWet, tape.currentWheelContacts?.());

    if (tape.prev?.linVel && curr?.linVel && curr?.quat && curr.tick > tape.prev.tick) {
      const dt = (curr.tick - tape.prev.tick) / TICK_RATE;
      this.latG = this.lonG = this.viewLatG = this.viewLonG = this.peakG = 0;
      sampleAcceleration(this, tape.prev.linVel, curr, dt, 1);
      this.gTrailLat[0] = this.latG;
      this.gTrailLon[0] = this.lonG;
      this.gTrailCount = 1;
      this.gTrailHead = 1;
    } else {
      this.latG = this.lonG = this.viewLatG = this.viewLonG = this.peakG = 0;
      this.gTrailCount = this.gTrailHead = 0;
    }

    return true;
  }

  /** Export latest completed lap (or live lap so far) as a MoTeC-ready CSV file. */
  exportCSV(trackHashHex = "track", suffix = "") {
    const useDone = this.completedRowCount > 0 && this._doneBuf;
    const buf = useDone ? this._doneBuf : this._ordered();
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
    a.download = `sttr-telemetry-${trackHashHex.slice(0, 8)}${suffix}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  // Each dot is a force vector. Rotate lateral force into the driver's view
  // (+Fy is left) and express the radius as a fraction of available grip.
  // Beside it the surface temperature and the load, under it the heat of the
  // surface and the core as two bars. The last line has total contact load and front share.
  drawTires(canvas, state, sim, wet) {
    if (innerHeight <= 605 || innerWidth <= 805) return;
    // Match ReplayTape.advance's nearest load/temperature sample. Its curr
    // is the interpolation endpoint, often one full sample in the future.
    const replay = sim === this._lastSyncTape && sim?.prev && sim.curr;
    if (replay) state = sim.alpha < .5 ? sim.prev : sim.curr;
    const tick = replay ? state.tick : Math.floor(state.tick / 8);
    if (this.contactFrame === tick && this.contactSource === sim) return;
    this.contactFrame = tick;
    this.contactSource = sim;
    const c = canvas.getContext("2d", { willReadFrequently: true });
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.clearRect(0, 0, 212, 124);
    c.textAlign = "left";
    c.font = '700 12px "Titillium Web",sans-serif';
    c.fillStyle = "#f4f7ff";
    c.fillText("Tyre grip in use", 8, 14);
    c.textAlign = "right";
    c.fillStyle = wet ? "#70dafa" : "#b2bdce";
    c.fillText(wet ? "Wet" : "Dry", 204, 14);

    const hubs = driverWheelIndices(state);
    const wheels = state.wheels;
    const r = 14;
    let totalLoad = 0;
    let frontLoad = 0;
    let complete = state.tick > 0;
    for (let n = 0; n < 4; n++) {
      const i = hubs[n];
      const ox = n % 2 === 0 ? 6 : 109;
      const x = ox + 21;
      const y = 38 + (n >> 1) * 40;
      const reading = sim.tireLoad(i);
      const valid = Number.isFinite(reading);
      if (!valid) complete = false;
      const load = valid ? reading : 0;
      const tSurf = sim.tireTemp(i) ?? 0;
      const tCore = sim.tireCore?.(i);
      const u = Math.max(0, Math.min(1, sim.tireUtilization(i) ?? 0));
      const fx = sim.tireFx(i) ?? 0;
      const fy = sim.tireFy(i) ?? 0;
      totalLoad += load;
      if (n < 2) frontLoad += load;

      // 1. Compression against full stroke. Amber within 10 mm of the stop.
      const comp = wheels?.[i]?.compression ?? 0;
      const trav = Math.max(0, Math.min(1, comp / MAX_SUSP_TRAVEL_M));
      const barH = r * 2;
      const barTop = y - r;
      c.fillStyle = "rgba(233,237,244,0.14)";
      c.fillRect(ox, barTop, 4, barH);
      const fillH = trav * barH;
      c.fillStyle = comp > BUMP_STOP_M ? "#ff4b42" : comp >= BUMP_STOP_M - .010 ? "#ffc15a" : "#58c7e8";
      c.fillRect(ox, barTop + barH - fillH, 4, fillH);
      c.fillStyle = "rgba(255,96,78,0.65)";
      c.fillRect(ox, barTop + barH * (1 - BUMP_STOP_M / MAX_SUSP_TRAVEL_M), 4, 1);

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

      // 3. Surface temperature, load, and the heat of surface and core as bars
      const tx = ox + 41;
      c.textAlign = "left";
      c.font = '700 13px "JetBrains Mono",monospace';
      c.fillStyle = tempColor(tSurf);
      c.fillText(Math.round(tSurf) + "\u00b0C", tx, y - 3);
      const surfNorm = Math.max(0, Math.min(1, (tSurf - 20) / 110));
      const coreNorm = Number.isFinite(tCore) ? Math.max(0, Math.min(1, (tCore - 20) / 110)) : surfNorm;
      c.fillStyle = "rgba(233,237,244,0.12)";
      c.fillRect(tx, y + 1, 48, 2);
      c.fillRect(tx, y + 4, 48, 2);
      c.fillStyle = tempColor(tSurf);
      c.fillRect(tx, y + 1, 48 * surfNorm, 2);
      c.fillStyle = Number.isFinite(tCore) ? tempColor(tCore) : "#62eddb";
      c.fillRect(tx, y + 4, 48 * coreNorm, 2);
      c.fillStyle = "#f6f8fc";
      c.font = '600 12px "JetBrains Mono",monospace';
      c.fillText(state.tick && valid ? (load / 1000).toFixed(1) + " kN" : "\u2013", tx, y + 17);
    }

    // Contact load includes bumps and landings. It cannot isolate aero.
    c.fillStyle = "rgba(233,237,244,0.12)";
    c.fillRect(8, 101, 196, 1);
    c.font = '600 12px "Titillium Web",sans-serif';
    c.textAlign = "left";
    c.fillStyle = complete ? "#62eddb" : "#9aa8bd";
    c.fillText(complete ? "Tyre load " + (totalLoad / 1000).toFixed(1) + " kN" : "Tyre load \u2013", 8, 116);
    c.textAlign = "right";
    if (complete && totalLoad > 500) {
      const fPct = Math.max(0, Math.min(100, Math.round((frontLoad / totalLoad) * 100)));
      c.fillStyle = "#dbe4f0";
      c.fillText(`Front ${fPct}%`, 204, 116);
    } else {
      c.fillStyle = "#9aa8bd";
      c.fillText("Front \u2013", 204, 116);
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
    const gx = 6, gy = 17, gw = 158, gh = 74;

    // ---- 1a. Compact Understeer / Oversteer Slip-Balance Bar (top header y=2..10) ----
    const bal = Math.max(-1, Math.min(1, this.slipBalance || 0));
    const absBal = Math.abs(bal);
    const sbX = gx + 38;
    const sbW = gw - 70;
    const sbY = 5;
    const sbH = 4;
    const sbMid = sbX + sbW * 0.5;
    ctx.font = '600 12px "Titillium Web", sans-serif';
    ctx.textAlign = "left";
    ctx.fillStyle = bal < -0.18 ? (bal < -0.58 ? "#ff594f" : "#ffb32c") : "rgba(219,228,240,0.72)";
    ctx.fillText("Under", gx, 11);
    ctx.textAlign = "right";
    ctx.fillStyle = bal > 0.18 ? (bal > 0.58 ? "#c084fc" : "#22e0d0") : "rgba(219,228,240,0.72)";
    ctx.fillText("Over", gx + gw, 11);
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

    // The words carry the colour of their line
    ctx.font = '700 12px "Titillium Web", sans-serif';
    ctx.fillStyle = "#37d67a"; ctx.fillText("Gas", gx, gy + gh + 15);
    ctx.fillStyle = "#ff6a61"; ctx.fillText("Brake", gx + 28, gy + gh + 15);
    ctx.fillStyle = "#22e0d0"; ctx.fillText("Steering", gx + 66, gy + gh + 15);
    if (this.hasRefTrace) {
      ctx.fillStyle = "rgba(219,228,240,0.72)";
      ctx.fillText("- Ghost", gx + 118, gy + gh + 15);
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
      ctx.font = '700 12px "Titillium Web", sans-serif';
      ctx.fillText(this.fullLock ? "Lock" : "Ease", bx, gy - 5);
    } else if (this.preLock) {
      ctx.fillStyle = "#ffb32c";
      ctx.font = '700 12px "Titillium Web", sans-serif';
      ctx.fillText("Slip", bx, gy - 5);
    }
    ctx.fillStyle = "#dbe4f0";
    ctx.font = '600 12px "Titillium Web", sans-serif';
    ctx.fillText("B", bx, gy + gh + 15);
    ctx.fillText("G", bx + 11, gy + gh + 15);
    ctx.fillText(ffb ? "F" : "", bx + 22, gy + gh + 15);

    // ---- 3. Combined acceleration (right 92 px) -----------------
    const cx = 258, cy = 53, rad = 38;

    // Dark outer halo, one ring per g and crosshairs
    ctx.strokeStyle = "rgba(5,9,15,0.6)";
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();

    ctx.strokeStyle = "rgba(233,237,244,0.24)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = "rgba(233,237,244,0.14)";
    ctx.beginPath();
    for (let g = 1; g < G_METER_MAX; g++) {
      ctx.moveTo(cx + rad * (g / G_METER_MAX), cy);
      ctx.arc(cx, cy, rad * (g / G_METER_MAX), 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(233,237,244,0.12)";
    ctx.beginPath();
    ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
    ctx.stroke();

    // Only the outer ring is named; the rings inside it are 1, 2 and 3
    ctx.font = '600 12px "Titillium Web", sans-serif';
    ctx.fillStyle = "rgba(219,228,240,0.72)";
    ctx.textAlign = "left";
    ctx.fillText(`${G_METER_MAX} g`, cx + rad * 0.76, cy - rad * 0.76);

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
          const lat = this.gTrailLat[idx], lon = this.gTrailLon[idx];
          const scale = dialScale(rad, lat, lon);
          const px = cx + lat * scale, py = cy - lon * scale;
          if (i === s0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }

    // Live G dot (fast dual-layer glow, zero shadowBlur)
    const scale = dialScale(rad, this.latG, this.lonG);
    const gxDot = cx + this.latG * scale;
    const gyDot = cy - this.lonG * scale;
    ctx.fillStyle = "rgba(34,224,208,0.28)";
    ctx.beginPath(); ctx.arc(gxDot, gyDot, 5.8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#22e0d0";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(gxDot, gyDot, 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Numeric G readout
    ctx.font = '600 12px "Titillium Web", sans-serif';
    ctx.fillStyle = "#eef2f6";
    ctx.textAlign = "center";
    ctx.fillText(`${Math.hypot(this.latG, this.lonG).toFixed(1)} g \u00b7 most ${this.peakG.toFixed(1)}`, cx, gy + gh + 15);
    ctx.textAlign = "left";
  }
}
