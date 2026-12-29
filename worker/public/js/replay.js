import { Sim, STATUS, TICK_RATE } from "./sim.js";
import { gridState } from "./presentation.js";

// Sample every fourth tick during verified replay. A five-minute lap
// needs about 10 MB. Seeking cannot change the live car or its log.
const STRIDE = 4;
const SNAPSHOT = 200;  // SimStateV1
const METRICS = ["tireLoad", "tireCore", "tireUtilization", "tireGrip", "tireFx", "tireFy"];
const FIELDS = 11 + 4 * METRICS.length, WING = FIELDS - 1;
const BYTES = SNAPSHOT + FIELDS * 4;

// One row per blow: tick, kind (-1 = the set of torn-off car parts changed), material, flags, collider, speed, impulse,
// then world position, position on the car and world normal. One row per loose object and sample while it moves:
// tick, collider, position, rotation.
const HIT = 16, MOVE = 9, MAX_HITS = 6000, MAX_MOVES = 60000;
const HIT_REST = 11; // ticks between two blows of the same thing that count as one, unless the second is much harder

class Rows {
  constructor(width, max, data = null) {
    this.width = width;
    this.max = max;
    this.data = data ?? new Float64Array(0);
    this.n = this.data.length / width;
  }
  /** Room for one more row: its offset, or -1 when full. */
  add() {
    if (this.n >= this.max) return -1;
    const at = this.n * this.width;
    if (at + this.width > this.data.length) {
      const next = new Float64Array(Math.max(32 * this.width, this.data.length * 2));
      next.set(this.data);
      this.data = next;
    }
    this.n++;
    return at;
  }
  get trimmed() { return this.data.slice(0, this.n * this.width); }
}

/** What a lap did to the world beside the road, so that its replay can do the same. */
export class WorldLog {
  constructor(saved = null) {
    this.hits = new Rows(HIT, MAX_HITS, saved?.hits);
    this.moves = new Rows(MOVE, MAX_MOVES, saved?.moves);
    this._parts = 0;
    this._nextPartHit = this._viewParts = 0;
    this._last = new Map(); // collider -> tick and speed of the last blow kept
    this._awake = new Map(); // collider -> was it still moving when last kept
    this._objects = null;
    this._out = [];
  }

  get saved() { return { hits: this.hits.trimmed, moves: this.moves.trimmed }; }

  capture(sim, tick, sample) {
    this._keep(sim.impacts?.(), tick);
    this._keep(sim.secondaryImpacts?.(), tick);
    if (!sample) return;
    const parts = sim.partFlags?.() ?? 0;
    if (parts !== this._parts) {
      this._parts = parts;
      const at = this.hits.add();
      if (at >= 0) { this.hits.data[at] = tick; this.hits.data[at + 1] = -1; this.hits.data[at + 3] = parts; }
    }
    const moved = sim.movedObjects?.();
    for (let i = 0; moved && i < moved.length; i++) {
      const m = moved[i];
      if (!m.awake && this._awake.get(m.id) === false) continue;
      this._awake.set(m.id, m.awake);
      const at = this.moves.add();
      if (at < 0) return;
      const d = this.moves.data;
      d[at] = tick; d[at + 1] = m.id;
      for (let k = 0; k < 3; k++) d[at + 2 + k] = m.pos[k];
      for (let k = 0; k < 4; k++) d[at + 5 + k] = m.quat[k];
    }
  }

  _keep(list, tick) {
    for (let i = 0; list && i < list.length; i++) {
      const ev = list[i], was = this._last.get(ev.colliderId);
      if (!(ev.flags & 1) && was && tick - was.tick < HIT_REST && ev.approachSpeed <= was.speed * 1.35) continue;
      if (was) { was.tick = tick; was.speed = ev.approachSpeed; } else this._last.set(ev.colliderId, { tick, speed: ev.approachSpeed });
      const at = this.hits.add();
      if (at < 0) return;
      const d = this.hits.data;
      d[at] = tick; d[at + 1] = ev.colliderKind; d[at + 2] = ev.material; d[at + 3] = ev.flags;
      d[at + 4] = ev.colliderId; d[at + 5] = ev.approachSpeed; d[at + 6] = ev.impulse;
      for (let k = 0; k < 3; k++) { d[at + 7 + k] = ev.worldPos[k]; d[at + 10 + k] = ev.localPos[k]; d[at + 13 + k] = ev.worldNormal[k]; }
    }
  }

  hitTick(i) { return i < this.hits.n ? this.hits.data[i * HIT] : Infinity; }

  // Keep a separate cursor from the visual effects. Reset it on a backwards seek.
  partFlagsAt(tick) {
    if (this._nextPartHit && this.hitTick(this._nextPartHit - 1) > tick) {
      this._nextPartHit = this._viewParts = 0;
    }
    while (this._nextPartHit < this.hits.n && this.hitTick(this._nextPartHit) <= tick) {
      const at = this._nextPartHit++ * HIT;
      if (this.hits.data[at + 1] === -1) this._viewParts = this.hits.data[at + 3];
    }
    return this._viewParts;
  }

  /** Blow number `i`, in the form of Sim.impacts(). `colliderKind` -1: `flags` holds the car parts gone since. */
  hit(i, out) {
    const d = this.hits.data, at = i * HIT;
    out.colliderKind = d[at + 1]; out.material = d[at + 2]; out.flags = d[at + 3];
    out.colliderId = d[at + 4]; out.approachSpeed = d[at + 5]; out.impulse = d[at + 6];
    for (let k = 0; k < 3; k++) { out.worldPos[k] = d[at + 7 + k]; out.localPos[k] = d[at + 10 + k]; out.worldNormal[k] = d[at + 13 + k]; }
    return out;
  }

  static blankHit() {
    return { colliderKind: 0, material: 0, flags: 0, colliderId: 0, approachSpeed: 0, impulse: 0, worldPos: [0, 0, 0], localPos: [0, 0, 0], worldNormal: [0, 1, 0] };
  }

  /** Every object that is out of its place at `tick`, in the form of Sim.movedObjects(): `awake` = not where the last call had it. */
  moved(tick) {
    const d = this.moves.data;
    if (!this._objects) {
      const byId = new Map();
      for (let i = 0; i < this.moves.n; i++) {
        const id = d[i * MOVE + 1];
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(i * MOVE);
      }
      this._objects = [...byId].map(([id, rows]) => ({ rows, k: -1, u: -1, out: { id, awake: false, pos: [0, 0, 0], quat: [0, 0, 0, 1] } }));
    }
    const list = this._out;
    list.length = 0;
    for (const o of this._objects) {
      let k = o.k;
      while (k >= 0 && d[o.rows[k]] > tick) k--;
      while (k + 1 < o.rows.length && d[o.rows[k + 1]] <= tick) k++;
      if (k < 0) { o.k = -1; continue; }
      const a = o.rows[k], next = o.rows[k + 1], b = next !== undefined && d[next] - d[a] <= STRIDE ? next : a;
      const u = b === a ? 0 : (tick - d[a]) / (d[b] - d[a]);
      o.out.awake = k !== o.k || u !== o.u;
      o.k = k; o.u = u;
      if (o.out.awake) {
        const { pos, quat } = o.out;
        for (let j = 0; j < 3; j++) pos[j] = d[a + 2 + j] + (d[b + 2 + j] - d[a + 2 + j]) * u;
        let dot = 0, len = 0;
        for (let j = 0; j < 4; j++) dot += d[a + 5 + j] * d[b + 5 + j];
        for (let j = 0; j < 4; j++) { quat[j] = d[a + 5 + j] * (1 - u) + (dot < 0 ? -1 : 1) * d[b + 5 + j] * u; len += quat[j] * quat[j]; }
        for (let j = 0; j < 4; j++) quat[j] /= Math.sqrt(len) || 1;
      }
      list.push(o.out);
    }
    return list;
  }
}

export class ReplayTape {
  constructor(lapTicks, ticks, frames = null, world = null) {
    this.world = new WorldLog(world);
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
    this._currSample = 0;
    this._wheelContacts = { tireLoads: new Float32Array(4), partFlags: 0 };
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

  /** The car's state at the sample before `tick`. */
  stateAt(tick, target) {
    this._readSnapshot(Math.max(0, Math.min(Math.ceil(this.lapTicks / STRIDE), Math.floor(tick / STRIDE))), target);
    return target;
  }

  capture(sim, tick, status) {
    const sample = tick % STRIDE === 0 || tick === this.lapTicks;
    this.world.capture(sim, tick, sample);
    if (!sample) return;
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
    dv.setFloat32(infoOff + WING * 4, sim.drsOpen?.() ?? 0, true);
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
    this._currSample = right;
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

  // Unlike the nearest-sample dashboard, the camera measures compression
  // from curr. Read the same sample's loads and torn-off parts, even on seek.
  currentWheelContacts() {
    return this.wheelContactsAt(this._currSample * STRIDE, this._wheelContacts);
  }

  // A telemetry seek may rebuild many earlier samples. Keep its scratch
  // space separate from the camera and leave the playhead untouched.
  wheelContactsAt(tick, c) {
    const sample = tick >= this.lapTicks ? Math.ceil(this.lapTicks / STRIDE)
      : Math.max(0, Math.floor(tick / STRIDE));
    const base = sample * BYTES + SNAPSHOT + 10 * 4;
    for (let i = 0; i < 4; i++) c.tireLoads[i] = this._view.getFloat32(base + i * 4, true);
    c.partFlags = this.world.partFlagsAt(Math.min(sample * STRIDE, this.lapTicks));
    return c;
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
  drsOpen() { return this.info[WING]; }
  partFlags() { return this.world.partFlagsAt(Math.min(this._currSample * STRIDE, this.lapTicks)); }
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
    if (snap.wreckPosed || snap.wreck === 3) f |= 64; // in the hands of the crew, which the replay does not have, or taken away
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

  constructor(maxFrames = RACE_MAX_FRAMES) {
    this.maxFrames = Math.max(1, Math.min(maxFrames | 0, RACE_MAX_FRAMES));
    this.maxCars = RACE_MAX_CARS;
    this.stride = RACE_CAR_STRIDE;
    this._frameFloats = RACE_MAX_CARS * RACE_CAR_STRIDE;
    this._buf = new Float32Array(this.maxFrames * this._frameFloats);
    this._times = new Float64Array(this.maxFrames);
    this._counts = new Uint8Array(this.maxFrames);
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
    this._writeIdx = (slot + 1) % this.maxFrames;
    if (this._frameCount < this.maxFrames) this._frameCount++;
    this._lastSampleTime = simTimeSec;
    return true;
  }

  getFrameCount() {
    return this._frameCount;
  }

  getStartTime() {
    if (!this._frameCount) return 0;
    const oldest = this._frameCount < this.maxFrames ? 0 : this._writeIdx;
    return this._times[oldest];
  }

  getEndTime() {
    if (!this._frameCount) return 0;
    const newest = (this._writeIdx - 1 + this.maxFrames) % this.maxFrames;
    return this._times[newest];
  }

  getDuration() {
    if (this._frameCount < 2) return 0;
    return Math.max(0, this.getEndTime() - this.getStartTime());
  }

  spinAt(slot, index) {
    return this._buf[slot * this._frameFloats + index * RACE_CAR_STRIDE + 13];
  }

  compoundAt(slot, index) {
    return this._buf[slot * this._frameFloats + index * RACE_CAR_STRIDE + 14];
  }

  /** Keep a short, independent section of a recording. Preserve the original
   * race clock and packed car data, including across the ring's wrap. */
  copyWindow(source, start, end) {
    if (source === this) throw new Error("Cannot copy a race recording onto itself");
    this.reset();
    const size = source.maxFrames;
    // Walk back from the newest frame. A local incident normally ends at
    // that frame, so the work only scales with the length of the clip.
    let first = source._writeIdx;
    for (let i = 0; i < source._frameCount && this._frameCount < this.maxFrames; i++) {
      const slot = (source._writeIdx - 1 - i + size) % size;
      const t = source._times[slot];
      if (t < start) break;
      if (t > end) continue;
      first = slot;
      this._frameCount++;
    }
    const stride = this._frameFloats;
    let offset = 0;
    while (offset < this._frameCount) {
      const last = first + Math.min(size - first, this._frameCount - offset);
      this._times.set(source._times.subarray(first, last), offset);
      this._counts.set(source._counts.subarray(first, last), offset);
      this._buf.set(source._buf.subarray(first * stride, last * stride), offset * stride);
      this.copyMotion?.(source, first, last, offset);
      offset += last - first;
      first = 0;
    }
    this._writeIdx = this._frameCount % this.maxFrames;
    if (this._frameCount) this._lastSampleTime = this.getEndTime();
  }

  /**
   * Zero-alloc interpolated multi-car replay sampler at `timeSec`.
   * Performs linear position interpolation + shortest-hemisphere normalized quaternion nlerp.
   * Accepts either a pre-allocated array of car sample objects OR a flat Float32Array.
   * Returns number of cars written into `outCars`.
   */
  sampleAt(timeSec, outCars, interval = null) {
    const n = this._frameCount;
    if (!n || !outCars) return 0;
    const oldest = n < this.maxFrames ? 0 : this._writeIdx;
    const times = this._times;
    const tStart = times[oldest];
    const newest = (oldest + n - 1) % this.maxFrames;
    const tEnd = times[newest];
    const t = Number.isFinite(timeSec) ? Math.max(tStart, Math.min(tEnd, timeSec)) : tStart;

    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      const midSlot = (oldest + mid) % this.maxFrames;
      if (times[midSlot] <= t) lo = mid;
      else hi = mid;
    }

    const slotA = (oldest + lo) % this.maxFrames;
    const slotB = (oldest + hi) % this.maxFrames;
    const tA = times[slotA];
    const tB = times[slotB];
    const dt = tB - tA;
    const alpha = dt > 1e-6 ? Math.max(0, Math.min(1, (t - tA) / dt)) : 0;

    // The private race viewer has additional wheel samples in the same slots.
    if (interval) {
      interval.from = slotA;
      interval.to = slotB;
      interval.alpha = alpha;
    }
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

const PATH_STRIDE = 8, PATH_ROW = 20; // 50 samples a second: position as the kernel has it, attitude in 16 bits

/** Where a ghost was, without driving it again: enough to draw the car, a twentieth of the cost of a second kernel. */
export class GhostPath {
  static room(lapTicks) { return new ArrayBuffer((Math.ceil(lapTicks / PATH_STRIDE) + 1) * PATH_ROW); }

  static write(buffer, tick, state) {
    const last = buffer.byteLength / PATH_ROW - 1;
    if (tick % PATH_STRIDE && Math.ceil(tick / PATH_STRIDE) !== last) return;
    // Past the last whole sample every tick overwrites the last row, so that it ends as the finish
    const at = Math.ceil(tick / PATH_STRIDE) * PATH_ROW, view = new DataView(buffer);
    for (let k = 0; k < 3; k++) view.setFloat32(at + 4 * k, state.pos?.[k] ?? 0, true);
    for (let k = 0; k < 4; k++) view.setInt16(at + 12 + 2 * k, Math.round((state.quat?.[k] ?? (k === 3 ? 1 : 0)) * 32767), true);
  }

  constructor(buffer, lapTicks) {
    this.view = new DataView(buffer);
    this.lapTicks = lapTicks;
    this.last = buffer.byteLength / PATH_ROW - 1;
  }

  /** Fill `out` ({pos, quat, speed, tick}) with the place at this tick, fractions included. */
  at(tick, out) {
    const t = Math.max(0, Math.min(this.lapTicks, tick)), v = this.view;
    const i = Math.min(this.last - 1, Math.floor(t / PATH_STRIDE)), t0 = i * PATH_STRIDE;
    const span = Math.min(PATH_STRIDE, this.lapTicks - t0) || 1, u = Math.min(1, (t - t0) / span);
    const a = Math.max(0, i) * PATH_ROW, b = a + PATH_ROW;
    let far = 0, dot = 0, len = 0;
    for (let k = 0; k < 3; k++) {
      const p = v.getFloat32(a + 4 * k, true), d = v.getFloat32(b + 4 * k, true) - p;
      out.pos[k] = p + d * u;
      far += d * d;
    }
    for (let k = 0; k < 4; k++) dot += v.getInt16(a + 12 + 2 * k, true) * v.getInt16(b + 12 + 2 * k, true);
    for (let k = 0; k < 4; k++) {
      const q = v.getInt16(a + 12 + 2 * k, true) * (1 - u) + (dot < 0 ? -1 : 1) * v.getInt16(b + 12 + 2 * k, true) * u;
      out.quat[k] = q;
      len += q * q;
    }
    for (let k = 0; k < 4; k++) out.quat[k] /= Math.sqrt(len) || 1;
    out.speed = Math.sqrt(far) * TICK_RATE / span;
    out.tick = t;
    return out;
  }
}
