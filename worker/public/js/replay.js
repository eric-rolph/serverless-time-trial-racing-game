import { Sim, STATUS, TICK_RATE } from "./sim.js";
import { gridState } from "./presentation.js";

// Sample every fourth tick during verified replay. A five-minute lap
// needs about 10 MB. Seeking cannot change the live car or its log.
const STRIDE = 4;
const SNAPSHOT = 200;  // SimStateV1
const METRICS = ["tireLoad", "tireCore", "tireUtilization", "tireGrip", "tireFx", "tireFy"];
const FIELDS = 10 + 4 * METRICS.length;
const BYTES = SNAPSHOT + FIELDS * 4;

export class ReplayTape {
  constructor(lapTicks, ticks, frames = null) {
    this.lapTicks = lapTicks;
    this.ticks = ticks;
    const size = (Math.ceil(lapTicks / STRIDE) + 1) * BYTES;
    if (frames && frames.byteLength !== size) throw new Error("Invalid replay snapshot size");
    this.data = frames ?? new ArrayBuffer(size);
    const isView = ArrayBuffer.isView(this.data);
    const buf = isView ? this.data.buffer : this.data;
    const byteOff = isView ? this.data.byteOffset : 0;
    const byteLen = this.data.byteLength;
    this._view = new DataView(buf, byteOff, byteLen);
    this._bytes = new Uint8Array(buf, byteOff, byteLen);
    this._frameScratch = new Uint8Array(SNAPSHOT);
    this._frameView = new DataView(this._frameScratch.buffer);
    this.info = new Float32Array(FIELDS);
    this._wasmBuf = null;
    this._wasmBytes = null;
    this.prev = Sim._blankState();
    this.curr = Sim._blankState();
    this.time = 0;
    this.rate = 1;
    this.playing = true;
  }

  _readSnapshot(frameIdx, target) {
    const base = frameIdx * BYTES;
    const src = this._view;
    const dst = this._frameView;
    for (let o = 0; o < SNAPSHOT; o += 4) {
      dst.setUint32(o, src.getUint32(base + o, false), false);
    }
    Sim.readFrame(dst, target);
  }

  capture(sim, tick, status) {
    if (tick % STRIDE && tick !== this.lapTicks) return;
    const offset = Math.ceil(tick / STRIDE) * BYTES;
    const memBuf = sim.e.memory.buffer;
    if (this._wasmBuf !== memBuf) {
      this._wasmBuf = memBuf;
      this._wasmBytes = new Uint8Array(memBuf);
    }
    const ptr = sim.e.sim_state_ptr();
    const dstBytes = this._bytes;
    const srcBytes = this._wasmBytes;
    for (let i = 0; i < SNAPSHOT; i++) dstBytes[offset + i] = srcBytes[ptr + i];
    const dv = this._view;
    const infoOff = offset + SNAPSHOT;
    dv.setFloat32(infoOff, sim.rpm(), true);
    dv.setFloat32(infoOff + 4, sim.gear(), true);
    dv.setFloat32(infoOff + 8, status & STATUS.OFF_TRACK, true);
    dv.setFloat32(infoOff + 12, sim.ffbTorque(), true);
    for (let i = 0; i < 4; ++i) dv.setFloat32(infoOff + (4 + i) * 4, sim.tireTemp(i), true);
    dv.setFloat32(infoOff + 32, sim.damage(0), true);
    dv.setFloat32(infoOff + 36, sim.damage(1), true);
    for (let j = 0; j < METRICS.length; j++) {
      const fn = sim[METRICS[j]];
      const rowBase = infoOff + (10 + 4 * j) * 4;
      for (let i = 0; i < 4; i++) {
        dv.setFloat32(rowBase + i * 4, fn ? (fn.call(sim, i) ?? NaN) : NaN, true);
      }
    }
    // At reset the kernel hasn't written any hub positions yet.
    if (!tick) {
      const wheels = gridState(sim).wheels;
      for (let i = 0; i < wheels.length; i++) {
        const pos = wheels[i].pos;
        const wOff = 56 + i * 32;
        dv.setFloat32(wOff, pos[0], true);
        dv.setFloat32(wOff + 4, pos[1], true);
        dv.setFloat32(wOff + 8, pos[2], true);
      }
    }
  }

  // Read interpolated speed without moving the playhead. The final interval
  // can be shorter than STRIDE if the car crossed between sample ticks.
  speedAt(tick) {
    const t = Math.max(0, Math.min(this.lapTicks, tick));
    const left = Math.floor(t / STRIDE);
    const data = this._view;
    const a = data.getFloat32(left * BYTES + 184, true);
    const delta = t - left * STRIDE;
    if (!delta) return a;
    const b = data.getFloat32((left + 1) * BYTES + 184, true);
    return a + (b - a) * delta / Math.min(STRIDE, this.lapTicks - left * STRIDE);
  }

  seek(tick) {
    this.time = Math.max(0, Math.min(this.lapTicks, tick));
    if (this.time === this.lapTicks) this.playing = false;
  }

  advance(ms) {
    if (this.playing) this.seek(this.time + ms * TICK_RATE / 1000 * this.rate);
    const left = Math.min(Math.floor(this.time / STRIDE), Math.ceil(this.lapTicks / STRIDE) - 1);
    const right = left + 1;
    const a = left * STRIDE, b = Math.min(this.lapTicks, right * STRIDE);
    this.alpha = (this.time - a) / (b - a);
    this._readSnapshot(left, this.prev);
    this._readSnapshot(right, this.curr);
    const at = this.alpha < .5 ? left : right;
    const infoOff = at * BYTES + SNAPSHOT;
    const dv = this._view;
    const info = this.info;
    for (let i = 0; i < FIELDS; i++) info[i] = dv.getFloat32(infoOff + i * 4, true);
    const o = Math.max(0, Math.ceil(this.time) - 1) * 8;
    this.steer = this.time ? this.ticks.getInt16(o, true) / 32767 : 0;
    this.throttle = this.time ? this.ticks.getUint16(o+2, true) / 65535 : 0;
    this.brake = this.time ? this.ticks.getUint16(o+4, true) / 65535 : 0;
    this.offTrack = !!info[2];
  }

  rpm() { return this.info[0]; }
  gear() { return this.info[1]; }
  tireTemp(i) { return this.info[4+i]; }
  metric(offset, i) {
    const value = this.info[offset + i];
    return Number.isFinite(value) ? value : null;
  }
  tireLoad(i) { return this.metric(10, i); }
  tireCore(i) { return this.metric(14, i); }
  tireUtilization(i) { return this.metric(18, i); }
  tireGrip(i) { return this.metric(22, i); }
  tireFx(i) { return this.metric(26, i); }
  tireFy(i) { return this.metric(30, i); }
  damage(i) { return this.info[8+i]; }
  ffbTorque() { return this.info[3]; }
}

// Divide the lap halfway between consecutive apexes. Every tick belongs
// to just one interval so segment gaps add back to the full lap delta.
export function cornerSplits(graph, reference, guide) {
  const n = graph.tick.length - 1;
  const turns = guide.turns;
  let start = 0;
  return turns.map((turn, i) => {
    const next = turns[i+1];
    const apex = turn.peakIdx;
    const end = next ? Math.round(n * (apex + next.peakIdx) / (2 * (guide.distance.length - 1))) : n;
    const elapsed = g => g.tick[end] - g.tick[start];
    const split = {
      number: i+1, direction: turn.direction > 0 ? "Right" : "Left",
      time: elapsed(graph) / TICK_RATE,
      delta: reference ? (elapsed(graph) - elapsed(reference)) / TICK_RATE : null,
      tick: Math.max(0, graph.tick[Math.round(n * apex / (guide.distance.length - 1))] - 3 * TICK_RATE),
    };
    start = end;
    return split;
  });
}
