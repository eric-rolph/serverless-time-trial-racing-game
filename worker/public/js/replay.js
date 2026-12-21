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

// ---- Zero-GC 30 Hz Multi-Car AI Race Replay Ring Buffer --------------------
// Fixed ~2.07 MB Float32Array (3600 frames × 9 cars × 16 floats = 120 s @ 30 Hz).
// Strictly separate from LAPLOG v1 Time Trial verification replays.
const RACE_MAX_FRAMES = 3600;
const RACE_MAX_CARS = 9;
const RACE_CAR_STRIDE = 16;
const RACE_SAMPLE_HZ = 30;
const RACE_SAMPLE_DT = 1 / RACE_SAMPLE_HZ;
const TWO_PI = Math.PI * 2;

function compoundToIdx(c) {
  if (typeof c === "number" && Number.isFinite(c)) return c;
  if (c === "S" || c === "soft") return 0;
  if (c === "M" || c === "medium") return 1;
  if (c === "H" || c === "hard") return 2;
  if (c === "W" || c === "wet") return 3;
  return 0;
}

function writeRaceCarSlot(buf, o, snap, isPlayer) {
  if (!snap) {
    for (let k = 0; k < RACE_CAR_STRIDE; k++) buf[o + k] = 0;
    buf[o + 6] = 1;
    return;
  }
  const pos = snap.pos;
  if (pos) {
    buf[o + 0] = pos.x !== undefined ? pos.x : (pos[0] ?? 0);
    buf[o + 1] = pos.y !== undefined ? pos.y : (pos[1] ?? 0);
    buf[o + 2] = pos.z !== undefined ? pos.z : (pos[2] ?? 0);
  } else {
    buf[o + 0] = snap.x ?? 0;
    buf[o + 1] = snap.y ?? 0;
    buf[o + 2] = snap.z ?? 0;
  }
  const q = snap.quat ?? snap.quaternion;
  if (q) {
    buf[o + 3] = q.x !== undefined ? q.x : (q[0] ?? 0);
    buf[o + 4] = q.y !== undefined ? q.y : (q[1] ?? 0);
    buf[o + 5] = q.z !== undefined ? q.z : (q[2] ?? 0);
    buf[o + 6] = q.w !== undefined ? q.w : (q[3] ?? 1);
  } else if (Number.isFinite(snap.qw) || Number.isFinite(snap.qx)) {
    buf[o + 3] = snap.qx ?? 0;
    buf[o + 4] = snap.qy ?? 0;
    buf[o + 5] = snap.qz ?? 0;
    buf[o + 6] = snap.qw ?? 1;
  } else if (Number.isFinite(snap.yaw)) {
    const half = snap.yaw * 0.5;
    buf[o + 3] = 0;
    buf[o + 4] = Math.sin(half);
    buf[o + 5] = 0;
    buf[o + 6] = Math.cos(half);
  } else {
    buf[o + 3] = 0;
    buf[o + 4] = 0;
    buf[o + 5] = 0;
    buf[o + 6] = 1;
  }
  buf[o + 7] = Number.isFinite(snap.speed) ? snap.speed : (Number.isFinite(snap.v) ? snap.v : 0);
  buf[o + 8] = Number.isFinite(snap.steer) ? snap.steer : (Number.isFinite(snap.steerRad) ? snap.steerRad : 0);
  buf[o + 9] = Number.isFinite(snap.rpm) ? snap.rpm : 0;
  buf[o + 10] = Number.isFinite(snap.gear) ? snap.gear : 1;
  buf[o + 11] = snap.drs ? 1 : (Number.isFinite(snap.drsOpen) ? snap.drsOpen : 0);
  buf[o + 12] = Number.isFinite(snap.damage) ? snap.damage : 0;
  buf[o + 13] = Number.isFinite(snap.wSpin) ? snap.wSpin : (Number.isFinite(snap.spinRad) ? snap.spinRad : 0);
  buf[o + 14] = compoundToIdx(snap.compoundIdx !== undefined ? snap.compoundIdx : snap.compound);
  if (Number.isFinite(snap.flags)) {
    buf[o + 15] = snap.flags;
  } else {
    let f = isPlayer ? 32 : 0;
    if (snap.inPit || (snap.pitPhase && snap.pitPhase !== "track")) f |= 1;
    if ((snap.brake ?? 0) > 0.2) f |= 2;
    if (snap.lockup || (snap.lockupTimer ?? 0) > 0) f |= 4;
    if ((snap.spinTimer ?? 0) > 0) f |= 8;
    if ((snap.overrunPop ?? 0) > 0.08) f |= 16;
    buf[o + 15] = f;
  }
}

export class RaceReplayRecorder {
  static MAX_FRAMES = RACE_MAX_FRAMES;
  static MAX_CARS = RACE_MAX_CARS;
  static STRIDE = RACE_CAR_STRIDE;
  static SAMPLE_HZ = RACE_SAMPLE_HZ;

  static createSamplePool(count = RACE_MAX_CARS) {
    const n = Math.max(1, Math.min(RACE_MAX_CARS, count | 0));
    const pool = new Array(n);
    for (let i = 0; i < n; i++) {
      pool[i] = {
        pos: [0, 0, 0],
        quat: [0, 0, 0, 1],
        x: 0,
        y: 0,
        z: 0,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
        speed: 0,
        steer: 0,
        rpm: 0,
        gear: 1,
        drs: 0,
        damage: 0,
        wSpin: 0,
        compoundIdx: 0,
        flags: 0,
      };
    }
    return pool;
  }

  constructor() {
    this.maxFrames = RACE_MAX_FRAMES;
    this.maxCars = RACE_MAX_CARS;
    this.stride = RACE_CAR_STRIDE;
    this._frameFloats = RACE_MAX_CARS * RACE_CAR_STRIDE;
    this._buf = new Float32Array(RACE_MAX_FRAMES * this._frameFloats);
    this._times = new Float64Array(RACE_MAX_FRAMES);
    this._counts = new Uint8Array(RACE_MAX_FRAMES);
    this._writeIdx = 0;
    this._frameCount = 0;
    this._lastSampleTime = -Infinity;
  }

  reset() {
    this._writeIdx = 0;
    this._frameCount = 0;
    this._lastSampleTime = -Infinity;
    this._times.fill(0);
    this._counts.fill(0);
  }

  /** Record one multi-car frame at 30 Hz (zero heap allocations). Returns true when captured. */
  recordFrame(simTimeSec, playerSnap, rivalSnaps = null) {
    if (!Number.isFinite(simTimeSec)) return false;
    if (this._frameCount > 0) {
      if (simTimeSec < this._lastSampleTime - 0.5) {
        this.reset();
      } else if (simTimeSec - this._lastSampleTime < RACE_SAMPLE_DT - 1e-4) {
        return false;
      }
    }

    const slot = this._writeIdx;
    const frameBase = slot * this._frameFloats;
    const buf = this._buf;
    let carIdx = 0;

    if (playerSnap) {
      writeRaceCarSlot(buf, frameBase, playerSnap, true);
      carIdx = 1;
    }
    if (rivalSnaps && rivalSnaps.length) {
      const limit = Math.min(rivalSnaps.length, RACE_MAX_CARS - carIdx);
      for (let i = 0; i < limit; i++) {
        writeRaceCarSlot(buf, frameBase + carIdx * RACE_CAR_STRIDE, rivalSnaps[i], false);
        carIdx++;
      }
    }

    this._times[slot] = simTimeSec;
    this._counts[slot] = carIdx;
    this._writeIdx = (slot + 1) % RACE_MAX_FRAMES;
    if (this._frameCount < RACE_MAX_FRAMES) this._frameCount++;
    this._lastSampleTime = simTimeSec;
    return true;
  }

  getFrameCount() {
    return this._frameCount;
  }

  getStartTime() {
    if (!this._frameCount) return 0;
    const oldest = this._frameCount < RACE_MAX_FRAMES ? 0 : this._writeIdx;
    return this._times[oldest];
  }

  getEndTime() {
    if (!this._frameCount) return 0;
    const newest = (this._writeIdx - 1 + RACE_MAX_FRAMES) % RACE_MAX_FRAMES;
    return this._times[newest];
  }

  getDuration() {
    if (this._frameCount < 2) return 0;
    return Math.max(0, this.getEndTime() - this.getStartTime());
  }

  /**
   * Zero-alloc interpolated multi-car replay sampler at `timeSec`.
   * Performs linear position interpolation + shortest-hemisphere normalized quaternion nlerp.
   * Accepts either a pre-allocated array of car sample objects OR a flat Float32Array.
   * Returns number of cars written into `outCars`.
   */
  sampleAt(timeSec, outCars) {
    const n = this._frameCount;
    if (!n || !outCars) return 0;
    const oldest = n < RACE_MAX_FRAMES ? 0 : this._writeIdx;
    const times = this._times;
    const tStart = times[oldest];
    const newest = (oldest + n - 1) % RACE_MAX_FRAMES;
    const tEnd = times[newest];
    const t = Number.isFinite(timeSec) ? Math.max(tStart, Math.min(tEnd, timeSec)) : tStart;

    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      const midSlot = (oldest + mid) % RACE_MAX_FRAMES;
      if (times[midSlot] <= t) lo = mid;
      else hi = mid;
    }

    const slotA = (oldest + lo) % RACE_MAX_FRAMES;
    const slotB = (oldest + hi) % RACE_MAX_FRAMES;
    const tA = times[slotA];
    const tB = times[slotB];
    const dt = tB - tA;
    const alpha = dt > 1e-6 ? Math.max(0, Math.min(1, (t - tA) / dt)) : 0;

    const countA = this._counts[slotA];
    const countB = this._counts[slotB];
    const carCount = Math.min(countA, countB);
    const buf = this._buf;
    const baseA = slotA * this._frameFloats;
    const baseB = slotB * this._frameFloats;
    const isFlat = outCars instanceof Float32Array;
    const maxWrite = isFlat
      ? Math.min(carCount, Math.floor(outCars.length / RACE_CAR_STRIDE))
      : carCount;

    for (let c = 0; c < maxWrite; c++) {
      const oA = baseA + c * RACE_CAR_STRIDE;
      const oB = baseB + c * RACE_CAR_STRIDE;

      const x = buf[oA + 0] + (buf[oB + 0] - buf[oA + 0]) * alpha;
      const y = buf[oA + 1] + (buf[oB + 1] - buf[oA + 1]) * alpha;
      const z = buf[oA + 2] + (buf[oB + 2] - buf[oA + 2]) * alpha;

      // Shortest-hemisphere normalized quaternion interpolation (nlerp)
      const q0x = buf[oA + 3], q0y = buf[oA + 4], q0z = buf[oA + 5], q0w = buf[oA + 6];
      const q1x = buf[oB + 3], q1y = buf[oB + 4], q1z = buf[oB + 5], q1w = buf[oB + 6];
      const dot = q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w;
      const s1 = dot < 0 ? -1 : 1;
      let qx = q0x + (q1x * s1 - q0x) * alpha;
      let qy = q0y + (q1y * s1 - q0y) * alpha;
      let qz = q0z + (q1z * s1 - q0z) * alpha;
      let qw = q0w + (q1w * s1 - q0w) * alpha;
      const qLen = Math.hypot(qx, qy, qz, qw);
      if (qLen > 1e-6) {
        const inv = 1 / qLen;
        qx *= inv;
        qy *= inv;
        qz *= inv;
        qw *= inv;
      } else {
        qx = 0; qy = 0; qz = 0; qw = 1;
      }

      const speed = buf[oA + 7] + (buf[oB + 7] - buf[oA + 7]) * alpha;
      const steer = buf[oA + 8] + (buf[oB + 8] - buf[oA + 8]) * alpha;
      const rpm = buf[oA + 9] + (buf[oB + 9] - buf[oA + 9]) * alpha;
      const gear = alpha < 0.5 ? buf[oA + 10] : buf[oB + 10];
      const drs = alpha < 0.5 ? buf[oA + 11] : buf[oB + 11];
      const damage = buf[oA + 12] + (buf[oB + 12] - buf[oA + 12]) * alpha;
      let dSpin = buf[oB + 13] - buf[oA + 13];
      if (dSpin > Math.PI) dSpin -= TWO_PI;
      else if (dSpin < -Math.PI) dSpin += TWO_PI;
      const wSpin = ((buf[oA + 13] + dSpin * alpha) % TWO_PI + TWO_PI) % TWO_PI;
      const compoundIdx = alpha < 0.5 ? buf[oA + 14] : buf[oB + 14];
      const flags = alpha < 0.5 ? buf[oA + 15] : buf[oB + 15];

      if (isFlat) {
        const dst = c * RACE_CAR_STRIDE;
        outCars[dst + 0] = x;
        outCars[dst + 1] = y;
        outCars[dst + 2] = z;
        outCars[dst + 3] = qx;
        outCars[dst + 4] = qy;
        outCars[dst + 5] = qz;
        outCars[dst + 6] = qw;
        outCars[dst + 7] = speed;
        outCars[dst + 8] = steer;
        outCars[dst + 9] = rpm;
        outCars[dst + 10] = gear;
        outCars[dst + 11] = drs;
        outCars[dst + 12] = damage;
        outCars[dst + 13] = wSpin;
        outCars[dst + 14] = compoundIdx;
        outCars[dst + 15] = flags;
      } else {
        let dst = outCars[c];
        if (!dst) {
          dst = { pos: [0, 0, 0], quat: [0, 0, 0, 1] };
          outCars[c] = dst;
        }
        if (dst.pos) {
          dst.pos[0] = x;
          dst.pos[1] = y;
          dst.pos[2] = z;
        }
        if (dst.quat) {
          dst.quat[0] = qx;
          dst.quat[1] = qy;
          dst.quat[2] = qz;
          dst.quat[3] = qw;
        }
        dst.x = x;
        dst.y = y;
        dst.z = z;
        dst.qx = qx;
        dst.qy = qy;
        dst.qz = qz;
        dst.qw = qw;
        dst.speed = speed;
        dst.steer = steer;
        dst.rpm = rpm;
        dst.gear = gear;
        dst.drs = drs;
        dst.damage = damage;
        dst.wSpin = wSpin;
        dst.compoundIdx = compoundIdx;
        dst.flags = flags;
      }
    }
    return maxWrite;
  }
}
