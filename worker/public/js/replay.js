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
    this.prev = Sim._blankState();
    this.curr = Sim._blankState();
    this.time = 0;
    this.rate = 1;
    this.playing = true;
  }

  capture(sim, tick, status) {
    if (tick % STRIDE && tick !== this.lapTicks) return;
    const offset = Math.ceil(tick / STRIDE) * BYTES;
    const raw = new Uint8Array(sim.e.memory.buffer, sim.e.sim_state_ptr(), SNAPSHOT);
    new Uint8Array(this.data, offset, SNAPSHOT).set(raw);
    const info = new Float32Array(this.data, offset + SNAPSHOT, FIELDS);
    info[0] = sim.rpm(); info[1] = sim.gear();
    info[2] = status & STATUS.OFF_TRACK;
    info[3] = sim.ffbTorque();
    for (let i = 0; i < 4; ++i) info[4+i] = sim.tireTemp(i);
    info[8] = sim.damage(0); info[9] = sim.damage(1);
    for (let j = 0; j < METRICS.length; j++) {
      for (let i = 0; i < 4; i++) info[10 + 4*j + i] = sim[METRICS[j]]?.(i) ?? NaN;
    }
    // At reset the kernel hasn't written any hub positions yet.
    if (!tick) {
      const wheels = gridState(sim).wheels;
      wheels.forEach(({pos}, i) => new Float32Array(this.data, 56 + i*32, 3).set(pos));
    }
  }

  // Read interpolated speed without moving the playhead. The final interval
  // can be shorter than STRIDE if the car crossed between sample ticks.
  speedAt(tick) {
    const t = Math.max(0, Math.min(this.lapTicks, tick));
    const left = Math.floor(t / STRIDE);
    const data = new DataView(this.data);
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
    Sim.readFrame(new DataView(this.data, left * BYTES, SNAPSHOT), this.prev);
    Sim.readFrame(new DataView(this.data, right * BYTES, SNAPSHOT), this.curr);
    const at = this.alpha < .5 ? left : right;
    this.info = new Float32Array(this.data, at * BYTES + SNAPSHOT, FIELDS);
    const o = Math.max(0, Math.ceil(this.time) - 1) * 8;
    this.steer = this.time ? this.ticks.getInt16(o, true) / 32767 : 0;
    this.throttle = this.time ? this.ticks.getUint16(o+2, true) / 65535 : 0;
    this.brake = this.time ? this.ticks.getUint16(o+4, true) / 65535 : 0;
    this.offTrack = !!this.info[2];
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
