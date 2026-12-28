// Bit-exact WASM rollback & zero-delay local prediction for live online races.
// Keeps the authoritative confirmed OnlineWorld untouched (commit-reveal, checks,
// replays and results), while running a separate predicted display OnlineWorld
// that steps local inputs immediately and smoothly hides rare mispredictions.
import { FLAG } from "./sim.js";
import { RETIRE } from "./online-pedals.js";

const STEP = 2.5;
const GROUP = 10;
const PAGE_BYTES = 65536;
const GUARD_BYTES = 65536;
const TAIL_PAD_BYTES = 262144;
const SHIFT_BITS = FLAG.SHIFT_UP | FLAG.SHIFT_DOWN;
const NEUTRAL = Object.freeze({ steer: 0, throttle: 0, brake: 0, flags: 0 });

const clamp01 = x => (x > 0 ? (x < 1 ? x : 1) : 0);
const sameInput = (a, b) =>
  a.steer === b.steer && a.throttle === b.throttle && a.brake === b.brake && a.flags === b.flags;

function sanitizeOwn(q) {
  return q.flags === RETIRE ? NEUTRAL : q;
}

function sanitizePredictedOther(q) {
  const flags = q.flags & ~(RETIRE | SHIFT_BITS);
  return flags === q.flags ? q : { steer: q.steer, throttle: q.throttle, brake: q.brake, flags };
}

function scanHighWater(buf) {
  const u64 = new BigUint64Array(buf);
  for (let i = u64.length - 1; i >= 0; --i) {
    if (u64[i] !== 0n) {
      const byteEnd = (i + 1) * 8;
      return Math.min(buf.byteLength, Math.max(PAGE_BYTES, ((byteEnd + TAIL_PAD_BYTES) & ~(PAGE_BYTES - 1))));
    }
  }
  return PAGE_BYTES;
}

function ensureHighWater(mem, tracker) {
  const buf = mem.buffer;
  let info = tracker.get(mem);
  if (!info || info.byteLength !== buf.byteLength) {
    info = { byteLength: buf.byteLength, highWater: scanHighWater(buf) };
    tracker.set(mem, info);
    return info.highWater;
  }
  if (info.highWater < buf.byteLength) {
    const start = Math.max(0, info.highWater - GUARD_BYTES);
    const guard = new BigUint64Array(buf, start, (info.highWater - start) / 8);
    for (let i = 0; i < guard.length; ++i) {
      if (guard[i] !== 0n) {
        info.highWater = scanHighWater(buf);
        break;
      }
    }
  }
  return info.highWater;
}

export function copySimMemory(srcSim, dstSim, tracker = new WeakMap()) {
  const srcMem = srcSim.e.memory;
  const dstMem = dstSim.e.memory;
  const srcLen = srcMem.buffer.byteLength;
  const dstLen = dstMem.buffer.byteLength;
  if (dstLen < srcLen) {
    dstMem.grow((srcLen - dstLen) / PAGE_BYTES);
  }
  const srcHigh = ensureHighWater(srcMem, tracker);
  const dstHigh = ensureHighWater(dstMem, tracker);
  const copyLen = Math.min(srcLen, dstMem.buffer.byteLength, Math.max(srcHigh, dstHigh));
  new Uint8Array(dstMem.buffer, 0, copyLen).set(new Uint8Array(srcMem.buffer, 0, copyLen));
  const dstInfo = tracker.get(dstMem);
  if (dstInfo && dstInfo.highWater < copyLen) dstInfo.highWater = copyLen;
}

export function syncCarState(src, dst, i, tracker = new WeakMap()) {
  copySimMemory(src.sims[i], dst.sims[i], tracker);
  dst.status[i] = src.status[i];
  dst.out[i] = src.out[i];
  dst.offAfter[i] = src.offAfter[i];
  dst.tow[i] = src.tow[i];
  if (src.ghosted && dst.ghosted) dst.ghosted[i] = src.ghosted[i];
  const si = src.inputs[i], di = dst.inputs[i];
  di.steer = si.steer; di.throttle = si.throttle; di.brake = si.brake; di.flags = si.flags;
  if (src.pits) dst.pits[i].copyVisit(src.pits[i]);
  dst.completedLaps[i] = src.completedLaps[i];
  dst.lastLapTick[i] = src.lastLapTick[i];
  dst.states[i] = dst.sims[i].state();
  if (src.pedals?.[i] && dst.pedals?.[i]) {
    const sg = src.pedals[i].guard, dg = dst.pedals[i].guard;
    dg.gas = sg.gas; dg.brake = sg.brake; dg.rear = sg.rear; dg.front = sg.front;
    dg.gasShare = sg.gasShare; dg.brakeShare = sg.brakeShare;
    const sf = sg.feedback, df = dg.feedback;
    if (sf && df) {
      df.stroke = sf.stroke; df.enabled = sf.enabled; df.active = sf.active;
      df.releasing = sf.releasing; df.depth = sf.depth; df.kick = sf.kick;
      df.rate = sf.rate; df.axle = sf.axle; df.drop = sf.drop; df.peak = sf.peak;
      df.elapsed = sf.elapsed; df.applied = sf.applied; df.demand = sf.demand;
    }
    const ss = src.pedals[i].steering, ds = dst.pedals[i].steering;
    if (ss && ds) {
      ds.padSteer = ss.padSteer; ds.padSteerActive = ss.padSteerActive;
      const sb = ss.stability, db = ds.stability;
      db.counter = sb.counter; db.front = sb.front; db.yaw = sb.yaw;
      db.lastYaw = sb.lastYaw; db.yawAcc = sb.yawAcc;
    }
  }
}

export function syncWorldState(src, dst, tracker = new WeakMap()) {
  const n = src.sims.length;
  for (let i = 0; i < n; ++i) {
    copySimMemory(src.sims[i], dst.sims[i], tracker);
  }
  dst.tick = src.tick;
  dst.result = src.result ? { ...src.result } : null;
  dst.completedLaps.set(src.completedLaps);
  dst.lastLapTick.set(src.lastLapTick);
  dst.damageAfter.set(src.damageAfter);
  dst.contactAfter.set(src.contactAfter);
  dst.offAfter.set(src.offAfter);
  dst.tow.set(src.tow);
  if (src.ghosted && dst.ghosted) dst.ghosted.set(src.ghosted);
  dst.incidents.length = 0;
  for (let i = 0; i < n; ++i) {
    if (src.pits) dst.pits[i].copyVisit(src.pits[i]);
    dst.status[i] = src.status[i];
    dst.out[i] = src.out[i];
    const si = src.inputs[i], di = dst.inputs[i];
    di.steer = si.steer;
    di.throttle = si.throttle;
    di.brake = si.brake;
    di.flags = si.flags;
    dst.states[i] = dst.sims[i].state();
  }
  if (src.pedals && dst.pedals) {
    for (let k = 0; k < src.pedals.length; ++k) {
      const sg = src.pedals[k].guard, dg = dst.pedals[k].guard;
      dg.gas = sg.gas;
      dg.brake = sg.brake;
      dg.rear = sg.rear;
      dg.front = sg.front;
      dg.gasShare = sg.gasShare;
      dg.brakeShare = sg.brakeShare;
      const sf = sg.feedback, df = dg.feedback;
      if (sf && df) {
        df.stroke = sf.stroke;
        df.enabled = sf.enabled;
        df.active = sf.active;
        df.releasing = sf.releasing;
        df.depth = sf.depth;
        df.kick = sf.kick;
        df.rate = sf.rate;
        df.axle = sf.axle;
        df.drop = sf.drop;
        df.peak = sf.peak;
        df.elapsed = sf.elapsed;
        df.applied = sf.applied;
        df.demand = sf.demand;
      }
      const ss = src.pedals[k].steering, ds = dst.pedals[k].steering;
      if (ss && ds) {
        ds.padSteer = ss.padSteer;
        ds.padSteerActive = ss.padSteerActive;
        const sb = ss.stability, db = ds.stability;
        db.counter = sb.counter;
        db.front = sb.front;
        db.yaw = sb.yaw;
        db.lastYaw = sb.lastYaw;
        db.yawAcc = sb.yawAcc;
      }
    }
  }
  for (let k = 0; k < src.bots.length; ++k) {
    const sb = src.bots[k], db = dst.bots[k];
    db.lane = sb.lane;
    db.cooldown = sb.cooldown;
    db.steer = sb.steer;
    db.throttle = sb.throttle;
    db.brake = sb.brake;
    db.flags = sb.flags;
  }
}

export function blankSimState() {
  return {
    tick: 0,
    pos: [0, 0, 0],
    quat: [0, 0, 0, 1],
    linVel: [0, 0, 0],
    angVel: [0, 0, 0],
    wheels: Array.from({ length: 4 }, () => ({
      pos: [0, 0, 0],
      spin: 0,
      steer: 0,
      compression: 0,
      slipRatio: 0,
      slipAngle: 0,
    })),
    speed: 0,
    lapProgress: 0,
    checkpoints: 0,
    lapTimeTicks: 0,
  };
}

export function cloneSimState(src, out = blankSimState()) {
  out.tick = src.tick;
  out.pos[0] = src.pos[0]; out.pos[1] = src.pos[1]; out.pos[2] = src.pos[2];
  out.quat[0] = src.quat[0]; out.quat[1] = src.quat[1]; out.quat[2] = src.quat[2]; out.quat[3] = src.quat[3];
  out.linVel[0] = src.linVel[0]; out.linVel[1] = src.linVel[1]; out.linVel[2] = src.linVel[2];
  out.angVel[0] = src.angVel[0]; out.angVel[1] = src.angVel[1]; out.angVel[2] = src.angVel[2];
  for (let i = 0; i < 4; ++i) {
    const sw = src.wheels[i], dw = out.wheels[i];
    dw.pos[0] = sw.pos[0]; dw.pos[1] = sw.pos[1]; dw.pos[2] = sw.pos[2];
    dw.spin = sw.spin;
    dw.steer = sw.steer;
    dw.compression = sw.compression;
    dw.slipRatio = sw.slipRatio;
    dw.slipAngle = sw.slipAngle;
  }
  out.speed = src.speed;
  out.lapProgress = src.lapProgress;
  out.checkpoints = src.checkpoints;
  out.lapTimeTicks = src.lapTimeTicks;
  return out;
}

function slerpQuat(a, b, t, out) {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  if (dot > 0.9995) {
    const x = a[0] + (bx - a[0]) * t;
    const y = a[1] + (by - a[1]) * t;
    const z = a[2] + (bz - a[2]) * t;
    const w = a[3] + (bw - a[3]) * t;
    const inv = 1 / (Math.hypot(x, y, z, w) || 1);
    out[0] = x * inv; out[1] = y * inv; out[2] = z * inv; out[3] = w * inv;
    return out;
  }
  const theta = Math.acos(Math.min(1, dot));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  out[0] = a[0] * wa + bx * wb;
  out[1] = a[1] * wa + by * wb;
  out[2] = a[2] * wa + bz * wb;
  out[3] = a[3] * wa + bw * wb;
  return out;
}

// out = a * b
function quatMul(a, b, out) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

// out = a * conj(b), shortest hemisphere, normalized
function quatDelta(a, b, out) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = -b[0], by = -b[1], bz = -b[2], bw = b[3];
  let x = aw * bx + ax * bw + ay * bz - az * by;
  let y = aw * by - ax * bz + ay * bw + az * bx;
  let z = aw * bz + ax * by - ay * bx + az * bw;
  let w = aw * bw - ax * bx - ay * by - az * bz;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const inv = 1 / (Math.hypot(x, y, z, w) || 1);
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv; out[3] = w * inv;
  return out;
}

function interpPose(prevS, currS, alpha, posOut, quatOut) {
  posOut[0] = prevS.pos[0] + (currS.pos[0] - prevS.pos[0]) * alpha;
  posOut[1] = prevS.pos[1] + (currS.pos[1] - prevS.pos[1]) * alpha;
  posOut[2] = prevS.pos[2] + (currS.pos[2] - prevS.pos[2]) * alpha;
  slerpQuat(prevS.quat, currS.quat, alpha, quatOut);
}

export class OnlineRollback {
  constructor(confirmedWorld, predictWorld, seat, opts = {}) {
    this.confirmed = confirmedWorld;
    this.world = predictWorld;
    this.seat = seat;
    this.maxPredictTicks = opts.maxPredictTicks ?? 160;
    this.smoothMs = opts.smoothMs ?? 85;
    this.minSmoothDist = opts.minSmoothDist ?? 0.001;
    this.maxSmoothDist = opts.maxSmoothDist ?? 12;
    this.tracker = new WeakMap();
    const n = confirmedWorld.sims.length;
    this.prevStates = Array.from({ length: n }, blankSimState);
    this.currStates = Array.from({ length: n }, blankSimState);
    this.offsetPos = Array.from({ length: n }, () => [0, 0, 0]);
    this.offsetQuat = Array.from({ length: n }, () => [0, 0, 0, 1]);
    this._visPos = Array.from({ length: n }, () => [0, 0, 0]);
    this._visQuat = Array.from({ length: n }, () => [0, 0, 0, 1]);
    this._newPos = [0, 0, 0];
    this._newQuat = [0, 0, 0, 1];
    this._tmpQuat = [0, 0, 0, 1];
    this._deltaQuat = [0, 0, 0, 1];
    this.predictedOther = new Map();
    this.rollbacks = 0;
    this.predictionHits = 0;
    this.maxRollbackTicks = 0;
    this.lastRollbackMs = 0;
    this.reset();
  }

  reset() {
    syncWorldState(this.confirmed, this.world, this.tracker);
    const n = this.world.sims.length;
    for (let i = 0; i < n; ++i) {
      cloneSimState(this.world.states[i], this.prevStates[i]);
      cloneSimState(this.world.states[i], this.currStates[i]);
      this.offsetPos[i][0] = this.offsetPos[i][1] = this.offsetPos[i][2] = 0;
      this.offsetQuat[i][0] = this.offsetQuat[i][1] = this.offsetQuat[i][2] = 0;
      this.offsetQuat[i][3] = 1;
    }
    this.predictedOther.clear();
    this.lastEffectsTick = this.confirmed.tick;
    this.alpha = 0;
    this.viewTick = this.confirmed.tick;
  }

  _otherAtGroup(race, g, fallback) {
    const verified = race.verifiedOther?.get(g) ?? race.frames?.get(g)?.other;
    if (verified) return { q: verified.flags === RETIRE ? NEUTRAL : verified, predicted: false, verified };
    return { q: sanitizePredictedOther(fallback), predicted: true, verified: null };
  }

  _seedLastOther(race, startGroup) {
    const confirmedGroup = Math.floor(this.confirmed.tick / GROUP);
    let seed = race.lastConfirmedOther ?? NEUTRAL;
    if (race.verifiedOther && startGroup > confirmedGroup) {
      for (let g = startGroup - 1; g >= confirmedGroup; --g) {
        const v = race.verifiedOther.get(g);
        if (v) {
          seed = v.flags === RETIRE ? NEUTRAL : v;
          break;
        }
      }
    } else if (startGroup === confirmedGroup && race.verifiedOther) {
      const prev = race.verifiedOther.get(confirmedGroup - 1);
      if (prev) seed = prev.flags === RETIRE ? NEUTRAL : prev;
    }
    return seed;
  }

  _pairForGroup(race, g, lastOther) {
    const f = race.frames?.get(g);
    const rawOwn = f?.own ?? race.latest ?? NEUTRAL;
    const own = sanitizeOwn(rawOwn);
    const { q: other, predicted, verified } = this._otherAtGroup(race, g, lastOther);
    const pair = this.seat ? [other, own] : [own, other];
    const nextLast = verified && verified.flags !== RETIRE ? verified : lastOther;
    return { pair, other, predicted, nextLast };
  }

  _capturePrev() {
    for (let i = 0; i < this.world.sims.length; ++i) {
      cloneSimState(this.world.states[i], this.prevStates[i]);
    }
  }

  _captureCurr() {
    for (let i = 0; i < this.world.sims.length; ++i) {
      cloneSimState(this.world.states[i], this.currStates[i]);
    }
  }

  syncAndPredict(race, now, onForwardTick) {
    const confirmed = this.confirmed;
    const pw = this.world;
    const n = pw.sims.length;
    const confirmedTick = confirmed.tick;
    const confirmedGroup = Math.floor(confirmedTick / GROUP);
    const elapsedMs = Math.max(0, now - race.zero);
    const sampledLimit = race.next * GROUP;
    const clockTick = Math.floor(elapsedMs / STEP);
    const capTick = Math.min(confirmed.endTick, confirmedTick + this.maxPredictTicks, sampledLimit);
    const targetTick = Math.max(confirmedTick, Math.min(capTick, clockTick));

    let needRollback = pw.tick < confirmedTick;
    for (const [g, pred] of this.predictedOther) {
      const verified = race.verifiedOther?.get(g) ?? race.frames?.get(g)?.other;
      if (verified) {
        const cmp = verified.flags === RETIRE ? NEUTRAL : verified;
        if (sameInput(cmp, pred)) {
          this.predictionHits++;
          this.predictedOther.delete(g);
        } else {
          needRollback = true;
        }
      } else if (g < confirmedGroup) {
        needRollback = true;
      }
    }

    if (needRollback) {
      for (let i = 0; i < n; ++i) {
        interpPose(this.prevStates[i], this.currStates[i], this.alpha, this._visPos[i], this._visQuat[i]);
        this._visPos[i][0] += this.offsetPos[i][0];
        this._visPos[i][1] += this.offsetPos[i][1];
        this._visPos[i][2] += this.offsetPos[i][2];
        if (this.offsetQuat[i][3] < 1 - 1e-6) {
          quatMul(this.offsetQuat[i], this._visQuat[i], this._tmpQuat);
          this._visQuat[i][0] = this._tmpQuat[0];
          this._visQuat[i][1] = this._tmpQuat[1];
          this._visQuat[i][2] = this._tmpQuat[2];
          this._visQuat[i][3] = this._tmpQuat[3];
        }
      }
      const t0 = typeof performance !== "undefined" ? performance.now() : 0;
      const oldTick = pw.tick;
      syncWorldState(confirmed, pw, this.tracker);
      this.predictedOther.clear();
      if (targetTick === confirmedTick) {
        if (confirmedTick === 0 || oldTick !== confirmedTick) this._capturePrev();
        this._captureCurr();
      } else {
        let lastOther = this._seedLastOther(race, confirmedGroup);
        let activeGroup = -1;
        let activePair = null;
        while (pw.tick < targetTick && !pw.result) {
          const g = Math.floor(pw.tick / GROUP);
          if (g !== activeGroup) {
            activeGroup = g;
            const res = this._pairForGroup(race, g, lastOther);
            activePair = res.pair;
            lastOther = res.nextLast;
            if (res.predicted) this.predictedOther.set(g, res.other);
          }
          this._capturePrev();
          pw.step(activePair);
          if (pw.tick > this.lastEffectsTick) {
            this.lastEffectsTick = pw.tick;
            onForwardTick?.(pw, activePair);
          }
        }
        this._captureCurr();
      }
      this.alpha = pw.result || pw.tick < targetTick || clockTick > capTick
        ? 1 : clamp01((elapsedMs - pw.tick * STEP) / STEP);
      this.viewTick = pw.tick;

      for (let i = 0; i < n; ++i) {
        interpPose(this.prevStates[i], this.currStates[i], this.alpha, this._newPos, this._newQuat);
        const dx = this._visPos[i][0] - this._newPos[0];
        const dy = this._visPos[i][1] - this._newPos[1];
        const dz = this._visPos[i][2] - this._newPos[2];
        const dist = Math.hypot(dx, dy, dz);
        quatDelta(this._visQuat[i], this._newQuat, this._deltaQuat);
        if (dist > this.maxSmoothDist) {
          this.offsetPos[i][0] = this.offsetPos[i][1] = this.offsetPos[i][2] = 0;
          this.offsetQuat[i][0] = this.offsetQuat[i][1] = this.offsetQuat[i][2] = 0;
          this.offsetQuat[i][3] = 1;
        } else if (dist >= this.minSmoothDist || Math.abs(1 - this._deltaQuat[3]) > 1e-5) {
          this.offsetPos[i][0] = dx;
          this.offsetPos[i][1] = dy;
          this.offsetPos[i][2] = dz;
          this.offsetQuat[i][0] = this._deltaQuat[0];
          this.offsetQuat[i][1] = this._deltaQuat[1];
          this.offsetQuat[i][2] = this._deltaQuat[2];
          this.offsetQuat[i][3] = this._deltaQuat[3];
        } else {
          this.offsetPos[i][0] = this.offsetPos[i][1] = this.offsetPos[i][2] = 0;
          this.offsetQuat[i][0] = this.offsetQuat[i][1] = this.offsetQuat[i][2] = 0;
          this.offsetQuat[i][3] = 1;
        }
      }
      this.rollbacks++;
      this.maxRollbackTicks = Math.max(this.maxRollbackTicks, Math.max(0, oldTick - confirmedTick));
      this.lastRollbackMs = (typeof performance !== "undefined" ? performance.now() : 0) - t0;
    } else {
      if (targetTick > pw.tick && !pw.result) {
        let lastOther = this._seedLastOther(race, Math.floor(pw.tick / GROUP));
        let activeGroup = -1;
        let activePair = null;
        while (pw.tick < targetTick && !pw.result) {
          const g = Math.floor(pw.tick / GROUP);
          if (g !== activeGroup) {
            activeGroup = g;
            const res = this._pairForGroup(race, g, lastOther);
            activePair = res.pair;
            lastOther = res.nextLast;
            if (res.predicted) this.predictedOther.set(g, res.other);
          }
          this._capturePrev();
          pw.step(activePair);
          if (pw.tick > this.lastEffectsTick) {
            this.lastEffectsTick = pw.tick;
            onForwardTick?.(pw, activePair);
          }
        }
        this._captureCurr();
      }
      const raw = pw.result || pw.tick < targetTick || clockTick > capTick
        ? 1 : clamp01((elapsedMs - pw.tick * STEP) / STEP);
      this.alpha = pw.tick === this.viewTick ? Math.max(this.alpha, raw) : raw;
      this.viewTick = pw.tick;
    }

    if (race.verifiedOther && pw.tick >= confirmedTick) {
      for (const k of race.verifiedOther.keys()) {
        if (k < confirmedGroup) race.verifiedOther.delete(k);
      }
    }
  }

  reconcileFinal() {
    syncWorldState(this.confirmed, this.world, this.tracker);
    this.predictedOther.clear();
    const n = this.world.sims.length;
    for (let i = 0; i < n; ++i) {
      cloneSimState(this.world.states[i], this.prevStates[i]);
      cloneSimState(this.world.states[i], this.currStates[i]);
      this.offsetPos[i][0] = this.offsetPos[i][1] = this.offsetPos[i][2] = 0;
      this.offsetQuat[i][0] = this.offsetQuat[i][1] = this.offsetQuat[i][2] = 0;
      this.offsetQuat[i][3] = 1;
    }
    this.alpha = 1;
    this.viewTick = this.world.tick;
  }

  decayOffsets(dtMs) {
    const k = Math.exp(-Math.max(0, dtMs) / this.smoothMs);
    for (let i = 0; i < this.offsetPos.length; ++i) {
      const p = this.offsetPos[i];
      p[0] *= k; p[1] *= k; p[2] *= k;
      if (Math.hypot(p[0], p[1], p[2]) < 0.0005) {
        p[0] = p[1] = p[2] = 0;
      }
      const q = this.offsetQuat[i];
      if (q[3] < 1 - 1e-6) {
        const x = q[0] * k;
        const y = q[1] * k;
        const z = q[2] * k;
        const w = q[3] * k + (1 - k);
        const inv = 1 / (Math.hypot(x, y, z, w) || 1);
        q[0] = x * inv; q[1] = y * inv; q[2] = z * inv; q[3] = w * inv;
        if (q[3] >= 1 - 1e-6) {
          q[0] = q[1] = q[2] = 0;
          q[3] = 1;
        }
      }
    }
  }

  applyOffset(mesh, seat) {
    const p = this.offsetPos[seat];
    if (p && (p[0] || p[1] || p[2])) {
      mesh.position.x += p[0];
      mesh.position.y += p[1];
      mesh.position.z += p[2];
    }
    const q = this.offsetQuat[seat];
    if (q && q[3] < 1 - 1e-6) {
      const mq = mesh.quaternion;
      const ax = q[0], ay = q[1], az = q[2], aw = q[3];
      const bx = mq.x, by = mq.y, bz = mq.z, bw = mq.w;
      const x = aw * bx + ax * bw + ay * bz - az * by;
      const y = aw * by - ax * bz + ay * bw + az * bx;
      const z = aw * bz + ax * by - ay * bx + az * bw;
      const w = aw * bw - ax * bx - ay * by - az * bz;
      const inv = 1 / (Math.hypot(x, y, z, w) || 1);
      mq.set(x * inv, y * inv, z * inv, w * inv);
    }
  }
}

// Multi-driver (2–8 human) rollback engine paired with OnlineMultiRace.
// Compares every hub-sealed canonical group against per-seat predicted inputs
// and staleMask. When all remote seats match their held prediction (common on
// straights and steady corners), zero rollback occurs. When any seat differs,
// replays cleanly from the authoritative confirmedWorld while damping visual
// offsets per car so healthy, non-colliding cars see zero jitter.
export class OnlineMultiRollback extends OnlineRollback {
  constructor(confirmedWorld, predictWorld, seat, opts = {}) {
    super(confirmedWorld, predictWorld, seat, {
      maxPredictTicks: opts.maxPredictTicks ?? 120,
      smoothMs: opts.smoothMs ?? 85,
      minSmoothDist: opts.minSmoothDist ?? 0.001,
      maxSmoothDist: opts.maxSmoothDist ?? 12,
    });
    this.predictedGroups = new Map(); // group -> { inputs: Input[], staleMask: number }
    this.selectiveRollbacks = 0;
    this.fullRollbacks = 0;
    this.disableSelective = !!opts.disableSelective;
  }

  reset() {
    super.reset();
    this.predictedGroups?.clear();
    this.selectiveRollbacks = 0;
    this.fullRollbacks = 0;
  }

  // Exact safety test for selective-car rollback: returns true iff no dirty car
  // can possibly interact (within 56 m XZ / 6 m Y) with any clean car during
  // [confirmedTick, targetTick].
  _canSelectivelyRollback(dirtyMask, confirmed, pw, targetTick) {
    if (this.disableSelective) return false;
    const n = pw.sims.length;
    const fullMask = (1 << n) - 1;
    if (!dirtyMask || dirtyMask === fullMask) return false;
    if (pw.tick !== targetTick || pw.result || confirmed.result) return false;
    if (confirmed.bots?.length) return false;
    // Independent per-car replay cannot resolve contact between dirty
    // cars, or service release decisions made against another seat.
    if (dirtyMask & (dirtyMask - 1)) return false;
    if (confirmed.pits?.some(p => p.onPitAsphalt) || pw.pits?.some(p => p.onPitAsphalt)) return false;
    const dtSec = Math.max(0, targetTick - confirmed.tick) * 0.0025;
    if (dtSec <= 0) return false;
    for (let i = 0; i < n; ++i) {
      if (!(dirtyMask & (1 << i))) continue;
      if (confirmed.out[i] || pw.out[i] || confirmed.ghosted?.[i] || pw.ghosted?.[i]) return false;
      const ca = confirmed.states[i], pa = pw.states[i];
      for (let j = 0; j < n; ++j) {
        if (dirtyMask & (1 << j)) continue;
        if (confirmed.out[j] || pw.out[j]) continue;
        const cb = confirmed.states[j], pb = pw.states[j];
        const marginXZ = 60 + (Math.max(ca.speed, pa.speed) + Math.max(cb.speed, pb.speed) + 40) * dtSec;
        const marginY = 8 + 10 * dtSec;
        const cdx = ca.pos[0] - cb.pos[0], cdz = ca.pos[2] - cb.pos[2], cdy = Math.abs(ca.pos[1] - cb.pos[1]);
        const pdx = pa.pos[0] - pb.pos[0], pdz = pa.pos[2] - pb.pos[2], pdy = Math.abs(pa.pos[1] - pb.pos[1]);
        if ((cdx * cdx + cdz * cdz <= marginXZ * marginXZ && cdy <= marginY) ||
            (pdx * pdx + pdz * pdz <= marginXZ * marginXZ && pdy <= marginY)) {
          return false;
        }
      }
    }
    return true;
  }

  _buildGroup(race, g, lastInputs, lastStaleMask) {
    const sealed = race.sealed?.get(g);
    const n = this.world.sims.length;
    if (sealed) {
      const inputs = new Array(n);
      for (let i = 0; i < n; ++i) {
        inputs[i] = sealed.inputs[i];
        lastInputs[i] = sealed.inputs[i].flags === RETIRE ? NEUTRAL : sealed.inputs[i];
      }
      return {
        inputs,
        staleMask: sealed.staleMask,
        predicted: false,
        nextStaleMask: sealed.staleMask,
      };
    }
    const inputs = new Array(n);
    const localOwn = race.ownInputs?.get(g) ?? race.latest ?? NEUTRAL;
    for (let i = 0; i < n; ++i) {
      if (i === this.seat) inputs[i] = sanitizeOwn(localOwn);
      else inputs[i] = sanitizePredictedOther(lastInputs[i] ?? NEUTRAL);
    }
    return {
      inputs,
      staleMask: lastStaleMask,
      predicted: true,
      nextStaleMask: lastStaleMask,
    };
  }

  syncAndPredict(race, now, onForwardTick) {
    const confirmed = this.confirmed;
    const pw = this.world;
    const n = pw.sims.length;
    const confirmedTick = confirmed.tick;
    const confirmedGroup = Math.floor(confirmedTick / GROUP);
    const elapsedMs = Math.max(0, now - race.zero);
    const clockTick = Math.floor(elapsedMs / STEP);
    const sampledLimit = race.next * GROUP;
    const capTick = Math.min(confirmed.endTick, confirmedTick + this.maxPredictTicks, sampledLimit);
    const targetTick = Math.max(confirmedTick, Math.min(capTick, clockTick));

    let needRollback = pw.tick < confirmedTick;
    let dirtyMask = 0;
    let forceFull = pw.tick < confirmedTick;
    for (const [g, pred] of this.predictedGroups) {
      const sealed = race.sealed?.get(g);
      if (sealed) {
        let groupDirty = 0;
        if (pred.staleMask !== sealed.staleMask) {
          forceFull = true;
          groupDirty = (1 << n) - 1;
        }
        for (let i = 0; i < n; ++i) {
          if (!sameInput(pred.inputs[i], sealed.inputs[i])) {
            groupDirty |= (1 << i);
            if (sealed.inputs[i].flags === RETIRE || pred.inputs[i].flags === RETIRE) forceFull = true;
          }
        }
        if (groupDirty === 0) {
          this.predictionHits++;
          this.predictedGroups.delete(g);
        } else {
          needRollback = true;
          dirtyMask |= groupDirty;
        }
      } else if (g < confirmedGroup) {
        needRollback = true;
        forceFull = true;
      }
    }

    if (needRollback) {
      for (let i = 0; i < n; ++i) {
        interpPose(this.prevStates[i], this.currStates[i], this.alpha, this._visPos[i], this._visQuat[i]);
        this._visPos[i][0] += this.offsetPos[i][0];
        this._visPos[i][1] += this.offsetPos[i][1];
        this._visPos[i][2] += this.offsetPos[i][2];
        if (this.offsetQuat[i][3] < 1 - 1e-6) {
          quatMul(this.offsetQuat[i], this._visQuat[i], this._tmpQuat);
          this._visQuat[i][0] = this._tmpQuat[0];
          this._visQuat[i][1] = this._tmpQuat[1];
          this._visQuat[i][2] = this._tmpQuat[2];
          this._visQuat[i][3] = this._tmpQuat[3];
        }
      }
      const t0 = typeof performance !== "undefined" ? performance.now() : 0;
      const oldTick = pw.tick;
      let didSelective = false;

      if (!forceFull && this._canSelectivelyRollback(dirtyMask, confirmed, pw, targetTick)) {
        // Selective fast path: re-simulate ONLY isolated dirty car(s).
        let ok = true;
        const selLast = Array.from({ length: n }, (_, i) => race.lastConfirmedInputs?.[i] ?? NEUTRAL);
        const selPredGroups = new Map();
        for (let i = 0; i < n; ++i) {
          if (dirtyMask & (1 << i)) syncCarState(confirmed, pw, i, this.tracker);
        }
        let t = confirmedTick;
        let lastStaleMask = race.lastConfirmedStaleMask ?? 0;
        let activeGroup = -1;
        let activeFrame = null;
        while (t < targetTick && ok) {
          const g = Math.floor(t / GROUP);
          if (g !== activeGroup) {
            activeGroup = g;
            activeFrame = this._buildGroup(race, g, selLast, lastStaleMask);
            lastStaleMask = activeFrame.nextStaleMask;
            if (activeFrame.predicted) {
              selPredGroups.set(g, { inputs: activeFrame.inputs, staleMask: activeFrame.staleMask });
            }
          }
          if (t === targetTick - 1) {
            for (let i = 0; i < n; ++i) {
              if (dirtyMask & (1 << i)) cloneSimState(pw.states[i], this.prevStates[i]);
            }
          }
          for (let i = 0; i < n; ++i) {
            if (dirtyMask & (1 << i)) {
              if (!pw.stepIsolatedCar(i, activeFrame.inputs[i])) { ok = false; break; }
            }
          }
          // Safety check: confirm dirty car did not enter 56 m of any clean car on this tick.
          if (ok) {
            for (let i = 0; i < n && ok; ++i) {
              if (!(dirtyMask & (1 << i))) continue;
              const a = pw.states[i];
              for (let j = 0; j < n; ++j) {
                if ((dirtyMask & (1 << j)) || pw.out[j]) continue;
                const b = pw.states[j];
                const dx = a.pos[0] - b.pos[0], dz = a.pos[2] - b.pos[2];
                if (dx * dx + dz * dz <= 56 * 56 && Math.abs(a.pos[1] - b.pos[1]) <= 6) {
                  ok = false; break;
                }
              }
            }
          }
          t++;
        }
        if (ok) {
          didSelective = true;
          this.selectiveRollbacks++;
          this.predictedGroups = selPredGroups;
          for (let i = 0; i < n; ++i) {
            if (dirtyMask & (1 << i)) cloneSimState(pw.states[i], this.currStates[i]);
          }
        }
      }

      if (!didSelective) {
        this.fullRollbacks++;
        syncWorldState(confirmed, pw, this.tracker);
        this.predictedGroups.clear();

        if (targetTick === confirmedTick) {
          if (confirmedTick === 0 || oldTick !== confirmedTick) this._capturePrev();
          this._captureCurr();
        } else {
          const lastInputs = Array.from({ length: n }, (_, i) => race.lastConfirmedInputs?.[i] ?? NEUTRAL);
          let lastStaleMask = race.lastConfirmedStaleMask ?? 0;
          let activeGroup = -1;
          let activeFrame = null;
          while (pw.tick < targetTick && !pw.result) {
            const g = Math.floor(pw.tick / GROUP);
            if (g !== activeGroup) {
              activeGroup = g;
              activeFrame = this._buildGroup(race, g, lastInputs, lastStaleMask);
              lastStaleMask = activeFrame.nextStaleMask;
              if (activeFrame.predicted) {
                this.predictedGroups.set(g, { inputs: activeFrame.inputs, staleMask: activeFrame.staleMask });
              }
            }
            this._capturePrev();
            pw.step(activeFrame.inputs, undefined, undefined, activeFrame.staleMask);
            if (pw.tick > this.lastEffectsTick) {
              this.lastEffectsTick = pw.tick;
              onForwardTick?.(pw, activeFrame.inputs);
            }
          }
          this._captureCurr();
        }
      }

      this.alpha = pw.result || pw.tick < targetTick || clockTick > capTick
        ? 1 : clamp01((elapsedMs - pw.tick * STEP) / STEP);
      this.viewTick = pw.tick;

      for (let i = 0; i < n; ++i) {
        interpPose(this.prevStates[i], this.currStates[i], this.alpha, this._newPos, this._newQuat);
        const dx = this._visPos[i][0] - this._newPos[0];
        const dy = this._visPos[i][1] - this._newPos[1];
        const dz = this._visPos[i][2] - this._newPos[2];
        const dist = Math.hypot(dx, dy, dz);
        quatDelta(this._visQuat[i], this._newQuat, this._deltaQuat);
        if (dist > this.maxSmoothDist || (dist < this.minSmoothDist && Math.abs(1 - this._deltaQuat[3]) <= 1e-5)) {
          this.offsetPos[i][0] = this.offsetPos[i][1] = this.offsetPos[i][2] = 0;
          this.offsetQuat[i][0] = this.offsetQuat[i][1] = this.offsetQuat[i][2] = 0;
          this.offsetQuat[i][3] = 1;
        } else {
          this.offsetPos[i][0] = dx;
          this.offsetPos[i][1] = dy;
          this.offsetPos[i][2] = dz;
          this.offsetQuat[i][0] = this._deltaQuat[0];
          this.offsetQuat[i][1] = this._deltaQuat[1];
          this.offsetQuat[i][2] = this._deltaQuat[2];
          this.offsetQuat[i][3] = this._deltaQuat[3];
        }
      }
      this.rollbacks++;
      this.maxRollbackTicks = Math.max(this.maxRollbackTicks, Math.max(0, oldTick - confirmedTick));
      this.lastRollbackMs = (typeof performance !== "undefined" ? performance.now() : 0) - t0;
    } else {
      if (targetTick > pw.tick && !pw.result) {
        const lastInputs = Array.from({ length: n }, (_, i) => race.lastConfirmedInputs?.[i] ?? NEUTRAL);
        let lastStaleMask = race.lastConfirmedStaleMask ?? 0;
        // Advance seed through any sealed groups already past confirmedGroup.
        const startGroup = Math.floor(pw.tick / GROUP);
        if (race.sealed && startGroup > confirmedGroup) {
          for (let g = confirmedGroup; g < startGroup; ++g) {
            const s = race.sealed.get(g);
            if (!s) continue;
            for (let i = 0; i < n; ++i) lastInputs[i] = s.inputs[i].flags === RETIRE ? NEUTRAL : s.inputs[i];
            lastStaleMask = s.staleMask;
          }
        }
        let activeGroup = -1;
        let activeFrame = null;
        while (pw.tick < targetTick && !pw.result) {
          const g = Math.floor(pw.tick / GROUP);
          if (g !== activeGroup) {
            activeGroup = g;
            activeFrame = this._buildGroup(race, g, lastInputs, lastStaleMask);
            lastStaleMask = activeFrame.nextStaleMask;
            if (activeFrame.predicted) {
              this.predictedGroups.set(g, { inputs: activeFrame.inputs, staleMask: activeFrame.staleMask });
            }
          }
          this._capturePrev();
          pw.step(activeFrame.inputs, undefined, undefined, activeFrame.staleMask);
          if (pw.tick > this.lastEffectsTick) {
            this.lastEffectsTick = pw.tick;
            onForwardTick?.(pw, activeFrame.inputs);
          }
        }
        this._captureCurr();
      }
      const raw = pw.result || pw.tick < targetTick || clockTick > capTick
        ? 1 : clamp01((elapsedMs - pw.tick * STEP) / STEP);
      this.alpha = pw.tick === this.viewTick ? Math.max(this.alpha, raw) : raw;
      this.viewTick = pw.tick;
    }

    if (race.sealed && pw.tick >= confirmedTick) {
      for (const k of race.sealed.keys()) {
        if (k < confirmedGroup) race.sealed.delete(k);
      }
    }
  }

  reconcileFinal() {
    super.reconcileFinal();
    this.predictedGroups.clear();
  }
}
