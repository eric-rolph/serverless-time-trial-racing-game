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
const GRAVITY = 9.81;
const TIRE_CHANNELS = [
  ["tireLoad", "load", "_n", 1], ["tireFx","fx","_n",1], ["tireFy","fy","_n",1],
  ["tireCore","core","_c",2], ["tireGrip","thermal_grip","",4], ["tireUtilization","utilization","",4],
];
const WHEEL_NAMES = ["fl","fr","rl","rr"];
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
    this.clear();
  }

  clear() { this.length = this.peak = 0; }

  record(nm, speed, steer) {
    if (this.length >= this.rack.length) return;
    const i = this.length++;
    this.rack[i] = nm;
    this.speed[i] = speed;
    this.steer[i] = steer;
    this.peak = Math.max(this.peak, Math.abs(nm));
  }

  // Plot min and max in each column. Sampling a single point per pixel
  // would hide exactly the short impulses the 400 Hz trace is for.
  plot(canvas) {
    const {width, height} = canvas;
    const ctx = canvas.getContext("2d");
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
    this.ctx = canvas ? canvas.getContext("2d") : null;
    this.w = 310;
    this.h = 112;
    this.ctx?.setTransform(canvas.width / this.w, 0, 0, canvas.height / this.h, 0, 0);
    this.visible = true;

    this.traceThrottle = new Float32Array(TRACE_LEN);
    this.traceBrake = new Float32Array(TRACE_LEN);
    this.traceSteer = new Float32Array(TRACE_LEN);
    this.head = 0;
    this.count = 0;

    this.gTrail = [];
    this.latG = 0;
    this.lonG = 0;
    this.peakG = 0;
    this.prevVel = null;

    this.throttle = 0;
    this.brake = 0;
    this.steer = 0;

    // Lap CSV recorder (sampled at 20 Hz so a 90 s lap is ~1800 lightweight rows)
    this.lapRows = [];
    this.lastCompletedRows = [];
    this.lastTick = 0;
    this.contactSource = null;
    this.contactFrame = -1;
    this.lockup = false;
  }

  toggle() {
    this.visible = !this.visible;
    if (this.canvas) this.canvas.style.display = this.visible ? "block" : "none";
    return this.visible;
  }

  resetLap(state) {
    this.head = 0;
    this.count = 0;
    this.gTrail.length = 0;
    this.latG = 0;
    this.lonG = 0;
    this.peakG = 0;
    this.prevVel = state ? [...state.linVel] : null;
    this.lapRows = [];
    this.throttle = this.brake = this.steer = 0;
    this.lastTick = 0;
    this.contactSource = null;
    this.contactFrame = -1;
    this.lockup = false;
  }

  finishLap() {
    if (this.lapRows.length) this.lastCompletedRows = this.lapRows.slice();
  }

  // Sample in the physics loop. The HUD gets a four-second history regardless
  // of screen refresh. Export every twentieth tick plus the exact finish.
  record(state, tick, q, sim, ffb, finished) {
    if (tick % (TICK_RATE / TRACE_HZ) && !finished) return;
    const dt = (tick - this.lastTick) / TICK_RATE;
    this.lastTick = tick;
    const throttle = this.throttle = q.throttle / 65535;
    const brake = this.brake = q.brake / 65535;
    const steer = this.steer = q.steer / 32767;
    this.lockup = brake > 0 && state.speed * 3.6 >= 10 &&
      state.wheels.some(w => w.slipRatio <= -0.99);

    // World velocity delta rotated into car-local axes via inverse chassis quat
    const v = state.linVel;
    if (this.prevVel) {
      const ax = (v[0] - this.prevVel[0]) / dt;
      const ay = (v[1] - this.prevVel[1]) / dt;
      const az = (v[2] - this.prevVel[2]) / dt;
      // Rotate world accel by conjugate of quat (qx, qy, qz, qw)
      const [qx, qy, qz, qw] = state.quat;
      const ix = -qx, iy = -qy, iz = -qz, iw = qw;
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
    this.prevVel = [...v];

    this.traceThrottle[this.head] = throttle;
    this.traceBrake[this.head] = brake;
    this.traceSteer[this.head] = steer;
    this.head = (this.head + 1) % TRACE_LEN;
    if (this.count < TRACE_LEN) this.count++;
    this.gTrail.push([this.latG, this.lonG]);
    if (this.gTrail.length > TRAIL_LEN) this.gTrail.shift();
    if (tick % (TICK_RATE / 20) && !finished) return;
    const ffbCommand = ffb?.command ?? null;
    const corners = driverWheelIndices(state);
    const w = corners.map(i => state.wheels[i]);
    this.lapRows.push([
      (tick / TICK_RATE).toFixed(4),
      (finished ? 1 : state.lapProgress).toFixed(5),
      (state.speed * 3.6).toFixed(2),
      Math.round(sim.rpm() ?? 0),
      sim.gear() ?? 1,
      throttle.toFixed(3),
      brake.toFixed(3),
      steer.toFixed(3),
      this.latG.toFixed(3),
      this.lonG.toFixed(3),
      sim.ffbTorque().toFixed(2),
      ...w.map(tire => tire.slipAngle.toFixed(3)),
      ...corners.map(i => Math.round(sim.tireTemp(i) ?? 0)),
      (steer * RIM_LOCK_DEG).toFixed(2),
      ffbCommand === null ? "" : ffbCommand.toFixed(5),
      ffbCommand === null ? "" : Number(ffb.saturated),
      ...w.map(tire => tire.slipRatio.toFixed(4)),
      ...contactChannels(sim, corners),
      ...w.map(tire => (tire.compression * 1000).toFixed(2)),
    ]);
  }

  /** Export latest completed lap (or live lap so far) as a MoTeC-ready CSV file. */
  exportCSV(trackHashHex = "track") {
    const rows = this.lastCompletedRows.length ? this.lastCompletedRows : this.lapRows;
    if (!rows.length) return false;
    const header = [
      "time_s", "lap_progress", "speed_kmh", "rpm", "gear",
      "throttle", "brake", "steer", "lat_g", "lon_g", "ffb_nm",
      "slip_fl_rad", "slip_fr_rad", "slip_rl_rad", "slip_rr_rad",
      "temp_fl_c", "temp_fr_c", "temp_rl_c", "temp_rr_c",
      "steer_wheel_deg", "ffb_command", "ffb_saturated",
      "slip_ratio_fl", "slip_ratio_fr", "slip_ratio_rl", "slip_ratio_rr",
      ...contactHeader,
      "compression_fl_mm", "compression_fr_mm", "compression_rl_mm", "compression_rr_mm",
    ].join(",");
    const csv = header + "\n" + rows.map((r) => r.join(",")).join("\n") + "\n";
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
  drawTires(canvas, state, sim, wet) {
    if (innerHeight <= 605 || innerWidth <= 805) return;
    const tick = Math.floor(state.tick / 8);
    if (this.contactFrame === tick && this.contactSource === sim) return;
    this.contactFrame = tick;
    this.contactSource = sim;
    const c = canvas.getContext("2d");
    c.setTransform(2,0,0,2,0,0);
    c.clearRect(0,0,212,124);
    c.textAlign = "left";
    c.font = '700 11px "Titillium Web",sans-serif';
    c.fillStyle = "#f4f7ff";
    c.fillText("TIRE FORCES",12,18);
    c.textAlign = "right";
    c.fillStyle = wet ? "#70dafa" : "#b2bdce";
    c.fillText(wet ? "WET" : "DRY",200,18);
    const hubs = driverWheelIndices(state);
    for (let n=0; n<4; n++) {
      const i = hubs[n], x = 30 + n%2*99, y = 48 + (n>>1)*47;
      const load = sim.tireLoad(i), t = sim.tireTemp(i);
      const u = Math.max(0, Math.min(1, sim.tireUtilization(i)));
      const fx = sim.tireFx(i), fy = sim.tireFy(i);
      const scale = 16*u/Math.max(1e-5,Math.hypot(fx,fy));
      const px = x - fy*scale, py = y - fx*scale;
      const color = u >= .98 ? "#ff604e" : u > .83 ? "#ffc15a" : "#62eddb";
      c.beginPath();
      c.arc(x,y,16,0,2*Math.PI);
      c.strokeStyle = "#7b8b9d";
      c.lineWidth = 1;
      c.stroke();
      c.beginPath();
      c.moveTo(x-16,y); c.lineTo(x+16,y); c.moveTo(x,y-16); c.lineTo(x,y+16);
      c.strokeStyle = "#435163";
      c.stroke();
      c.beginPath(); c.moveTo(x,y); c.lineTo(px,py);
      c.lineWidth = 1.6; c.strokeStyle = color; c.stroke();
      c.beginPath(); c.arc(px,py,2.8,0,Math.PI*2);
      c.fillStyle = load > 0 ? color : "#647181"; c.fill();
      c.textAlign = "left";
      c.font = '700 11px "Titillium Web",sans-serif';
      c.fillStyle = "#bbc6d9";
      c.fillText(WHEEL_NAMES[n].toUpperCase(),x+23,y-3);
      c.font = '700 12px "JetBrains Mono",monospace';
      c.fillStyle = t > 115 ? "#ff9563" : t < 60 ? "#81caff" : "#90eab5";
      c.fillText(Math.round(t)+"°",x+42,y-3);
      c.fillStyle = "#f6f8fc";
      c.font = '10px "JetBrains Mono",monospace';
      c.fillText(state.tick ? (load / 1000).toFixed(2)+" kN" : "— kN",x+23,y+11);
    }
  }

  draw(ffb) {
    if (!this.visible || !this.ctx) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);

    // ---- 1. Rolling 4s Pedal & Steering Trace (left 168 px) ----------------
    const gx = 6, gy = 14, gw = 158, gh = 78;
    // Subtle baseline & midline hairlines (unboxed)
    ctx.strokeStyle = "rgba(233,237,244,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gx, gy + gh); ctx.lineTo(gx + gw, gy + gh);
    ctx.moveTo(gx, gy + gh * 0.5); ctx.lineTo(gx + gw, gy + gh * 0.5);
    ctx.moveTo(gx, gy); ctx.lineTo(gx + gw, gy);
    ctx.stroke();

    const drawSeries = (arr, color, mapY, lw = 1.6) => {
      if (this.count < 2) return;
      ctx.beginPath();
      for (let i = 0; i < this.count; i++) {
        const idx = (this.head - this.count + i + TRACE_LEN) % TRACE_LEN;
        const x = gx + (i / (TRACE_LEN - 1)) * gw;
        const y = mapY(arr[idx]);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.strokeStyle = "rgba(5,9,15,0.65)";
      ctx.lineWidth = lw + 2;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.stroke();
    };

    // Steering centered on midline, throttle & brake 0..1 bottom→top
    drawSeries(this.traceSteer, "rgba(34,224,208,0.85)", (v) => gy + gh * (0.5 - v * 0.45), 1.3);
    drawSeries(this.traceBrake, "#ff4b42", (v) => gy + gh * (1 - v * 0.96), 1.8);
    drawSeries(this.traceThrottle, "#37d67a", (v) => gy + gh * (1 - v * 0.96), 1.8);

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

    // ---- 2. Live Vertical Pedal + FFB Command Bars ------------
    const bx = 176;
    const barW = 7;
    const drawBar = (x, val, color, clip = false) => {
      ctx.fillStyle = "rgba(233,237,244,0.14)";
      ctx.fillRect(x, gy, barW, gh);
      const h = Math.max(0, Math.min(1, val)) * gh;
      ctx.fillStyle = clip ? "#ff3b2e" : color;
      ctx.fillRect(x, gy + gh - h, barW, h);
    };
    drawBar(bx, this.brake, "#ff4b42");
    drawBar(bx + 11, this.throttle, "#37d67a");
    // No wheel attached means no command. Never mark raw rack torque as clipping.
    drawBar(bx + 22, Math.abs(ffb?.command ?? 0), "#22e0d0", ffb?.saturated);
    if (this.lockup) {
      ctx.fillStyle = "#ffb32c";
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillText("LOCK", bx - 1, gy - 3);
    }
    ctx.fillStyle = "#dbe4f0";
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillText("B", bx + 1, gy + gh + 13);
    ctx.fillText("T", bx + 12, gy + gh + 13);
    ctx.fillText(ffb ? "F" : "–", bx + 23, gy + gh + 13);

    // ---- 3. 2D G-Force Friction Circle (right 92 px) -----------------------
    const cx = 258, cy = 53, rad = 38;
    ctx.strokeStyle = "rgba(5,9,15,0.6)";
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();

    ctx.strokeStyle = "rgba(233,237,244,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke(); // 1.5 G outer ring
    ctx.strokeStyle = "rgba(233,237,244,0.12)";
    ctx.beginPath(); ctx.arc(cx, cy, rad * (1 / 1.5), 0, Math.PI * 2); ctx.stroke(); // 1.0 G ring
    ctx.beginPath();
    ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
    ctx.stroke();

    const gToPx = (lat, lon) => [
      cx + Math.max(-1.6, Math.min(1.6, lat)) * (rad / 1.5),
      cy - Math.max(-1.6, Math.min(1.6, lon)) * (rad / 1.5),
    ];

    // Breadcrumb trail
    for (let i = 1; i < this.gTrail.length; i++) {
      const [x0, y0] = gToPx(this.gTrail[i - 1][0], this.gTrail[i - 1][1]);
      const [x1, y1] = gToPx(this.gTrail[i][0], this.gTrail[i][1]);
      ctx.strokeStyle = `rgba(34,224,208,${(0.55 * (i / this.gTrail.length)).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    }

    // Live G dot
    const [gxDot, gyDot] = gToPx(this.latG, this.lonG);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#22e0d0";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(gxDot, gyDot, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Numeric G readout
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = "#eef2f6";
    ctx.textAlign = "center";
    ctx.fillText(`${Math.hypot(this.latG, this.lonG).toFixed(2)}G  PK ${this.peakG.toFixed(1)}`, cx, gy + gh + 14);
    ctx.textAlign = "left";
  }
}
