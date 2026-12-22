// Personal and leaderboard references share the same 400 Hz input format.
// Replay in a separate WASM instance, never in the player's live simulation.
import { ReplayTape } from "./replay.js";
import { DistanceTrace } from "./trace.js";
import { Sim, STATUS, TICK_RATE } from "./sim.js";
import { buildWorldColliders } from "./world-colliders.js";

export const WEEKLY_TICKS = 180 * TICK_RATE;
export const PRACTICE_TICKS = 300 * TICK_RATE;
const RECORD_BYTES = 8;

function encode(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(raw);
}

function decode(s, limit) {
  if (typeof s !== "string" || s.length > 4 * Math.ceil((32 + RECORD_BYTES * limit) / 3)) {
    throw new Error("Invalid stored lap");
  }
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function trace(track, wet, ticks, lapTicks, limit, finalHash, review, worldColliders = null) {
  if (!Number.isInteger(lapTicks) || lapTicks < 1 || lapTicks > limit ||
      ticks.byteLength !== RECORD_BYTES * lapTicks) throw new Error("Invalid lap length");

  const sim = await Sim.instantiate(review?.module);
  sim.loadTrack(track, wet);
  const colliders = Array.isArray(worldColliders) ? worldColliders : buildWorldColliders(track);
  if (colliders.length) sim.registerColliders?.(colliders);
  const tape = review ? new ReplayTape(lapTicks, ticks) : null;
  tape?.capture(sim, 0, 0);
  const progress = new Float32Array(lapTicks);
  const graph = new DistanceTrace();
  let furthest = 0;
  let sliceStart = performance.now();
  for (let i = 0; i < lapTicks; i++) {
    const o = RECORD_BYTES * i;
    const flags = ticks.getUint16(o + 6, true);
    if (flags & ~7) throw new Error("Invalid replay controls");
    const status = sim.step(ticks.getInt16(o, true), ticks.getUint16(o + 2, true),
      ticks.getUint16(o + 4, true), flags);
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID)) throw new Error("Invalid replay lap");
    const finished = Boolean(status & STATUS.LAP_COMPLETE);
    if (finished !== (i === lapTicks - 1)) throw new Error("Replay finish does not match lap time");

    // The kernel wraps to zero on the finish tick. Keep first passage at each
    // distance, including when the reference spins and retraces some tarmac.
    const state = sim.state();
    tape?.capture(sim, i+1, status);
    graph.record(
      state,
      ticks.getUint16(o + 4, true) / 65535,
      finished,
      ticks.getUint16(o + 2, true) / 65535,
    );
    furthest = finished ? 1 : Math.max(furthest, state.lapProgress);
    progress[i] = furthest;
    if ((i & 511) === 511 && performance.now() - sliceStart >= 12) {
      review?.signal?.throwIfAborted();
      review?.progress?.(i / lapTicks);
      if (!review?.background) await new Promise((resolve) => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
  }
  if (sim.lapTimeTicks() !== lapTicks || (finalHash !== undefined && sim.stateHash() !== finalHash)) {
    throw new Error("Replay does not match the current simulation");
  }
  return { lapTicks, ticks, progress, graph, finalHash, tape, wet };
}

// A lap's key: the track's hash, then the build that can still drive the lap, then perhaps "-wet"
const LAPS = "sttr-best-";
const circuitOf = (key) => key.slice(LAPS.length).split("-", 1)[0];
const buildOf = (key) => key.slice(key.indexOf("-", LAPS.length)).replace(/-wet$/, "");

/**
 * A lap takes about half a megabyte and circuits change every few days. When storage is full, other laps make room:
 * those no build can drive any more, then those of other circuits, and only then this circuit's lap on the other
 * surface. When even that is not enough, they all stay.
 */
function store(key, text) {
  const gone = [];
  for (;;) {
    try {
      localStorage.setItem(key, text);
      return;
    } catch (full) {
      const others = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k.startsWith(LAPS) && k !== key) others.push(k);
      }
      if (!others.length) {
        for (const [k, v] of gone) try { localStorage.setItem(k, v); } catch { /* it was there a moment ago */ }
        throw full;
      }
      const old = others.find((k) => buildOf(k) !== buildOf(key)) ?? others.find((k) => circuitOf(k) !== circuitOf(key)) ?? others[0];
      for (const k of [old, old.replace(LAPS, "sttr-sectors-")]) {
        const v = localStorage.getItem(k);
        if (v !== null) gone.push([k, v]);
        localStorage.removeItem(k);
      }
    }
  }
}

export class PaceBook {
  constructor(key, trackBuffer, practice = false, wet = false) {
    this.wet = practice && wet;
    this.limit = practice ? PRACTICE_TICKS : WEEKLY_TICKS;
    this.key = key;
    this.track = new Uint8Array(trackBuffer);
    this._colliders = null;
    this._stored = null; // what was in storage when this page last looked
    this.best = null;
  }

  _worldColliders() {
    if (!this._colliders) this._colliders = buildWorldColliders(this.track);
    return this._colliders;
  }

  get bestMs() {
    return this.best ? Math.round(this.best.lapTicks * 1000 / TICK_RATE) : null;
  }

  async restore(trackHash) {
    try {
      this._stored = localStorage.getItem(this.key);
      const stored = JSON.parse(this._stored);
      if (!stored) return;
      // Older clients stored raw input records and a redundant progress array.
      // Rebuild that curve from the controls, ignoring the cached approximation.
      const ghost = stored.logB64 !== undefined
        ? await this.replay(decode(stored.logB64, this.limit), trackHash)
        : await trace(
            this.track,
            this.wet,
            new DataView(decode(stored.ticksB64, this.limit).buffer),
            stored.lapTicks,
            this.limit,
            undefined,
            undefined,
            this._worldColliders(),
          );
      if (!this.best || ghost.lapTicks < this.best.lapTicks) this.best = ghost;
    } catch { /* Storage unavailable, corrupt, or recorded with incompatible physics. */ }
  }

  /** Parse LAPLOG v1 from fetchReplay (ArrayBuffer) or buildLapLog (Uint8Array). */
  async review(ghost, options = {}) {
    return trace(
      this.track,
      this.wet,
      ghost.ticks,
      ghost.lapTicks,
      this.limit,
      ghost.finalHash,
      options,
      this._worldColliders(),
    );
  }

  async replay(log, trackHash, review) {
    const bytes = log instanceof Uint8Array ? log : new Uint8Array(log);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.byteLength < 32 || view.getUint32(0, true) !== 0x474c5453 ||
        view.getUint16(4, true) !== 1 || view.getUint16(6, true) !== TICK_RATE) {
      throw new Error("Unsupported replay format");
    }
    if (view.getBigUint64(8, true) !== trackHash) throw new Error("Replay is from a different circuit");
    const n = view.getUint32(16, true);
    const size = n * RECORD_BYTES;
    if (view.byteLength !== 32 + size || view.getUint32(28 + size, true) !== n) {
      throw new Error("Expected one complete standing-start lap");
    }
    const ticks = new DataView(bytes.buffer, bytes.byteOffset + 20, size);
    return trace(
      this.track,
      this.wet,
      ticks,
      n,
      this.limit,
      view.getBigUint64(20 + size, true),
      review,
      this._worldColliders(),
    );
  }

  /** The game may be open in a second tab, which has stored a lap of its own. */
  _changedElsewhere() {
    try { return localStorage.getItem(this.key) !== this._stored; } catch { return false; }
  }

  /** Keep the fastest valid reference in memory even when storage is full. */
  async save(log, trackHash) {
    try {
      const ghost = await this.replay(log, trackHash);
      if (this._changedElsewhere()) await this.restore(trackHash);
      if (this.best && this.best.lapTicks <= ghost.lapTicks) return false;
      this.best = ghost;
      const logB64 = encode(log instanceof Uint8Array ? log : new Uint8Array(log));
      const text = JSON.stringify({ lapTicks: ghost.lapTicks, logB64 });
      store(this.key, text);
      this._stored = text;
      return true;
    } catch {
      // Saving a local ghost must never abort submission to the referee.
      return false;
    }
  }
}

// Binary search also works when the *driver* reverses, unlike a forward-only
// cursor. Each progress sample is the position AFTER its input, so sample 0
// represents one elapsed tick. Interpolate from the preceding sample.
function elapsedAt({ progress, lapTicks }, distance, elapsedTicks = 0) {
  if (!(distance > 0)) return 0;
  if (distance >= 1) return lapTicks;
  let lo = 0, hi = lapTicks - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (progress[mid] < distance) lo = mid + 1;
    else hi = mid;
  }
  // Nearest-sample projections in the simulator can report the same distance
  // for several ticks. Use the closest point in that interval for timing:
  // otherwise a driver matching the reference exactly sees a sawtooth delta.
  if (progress[lo] === distance && elapsedTicks > lo + 1 && progress[lo + 1] === distance) {
    const first = lo + 1;
    hi = lapTicks - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (progress[mid] > distance) hi = mid - 1;
      else lo = mid;
    }
    return Math.max(first, Math.min(elapsedTicks, lo + 1));
  }
  const start = lo ? progress[lo - 1] : 0;
  return lo + (distance - start) / (progress[lo] - start);
}

export function deltaSeconds(ghost, lapProgress, elapsedTicks) {
  return (elapsedTicks - elapsedAt(ghost, lapProgress, elapsedTicks)) / TICK_RATE;
}

/** Return the actual input that crossed this distance, normalized like Input.sample(). */
export function referenceAt(ghost, lapProgress) {
  const tick = elapsedAt(ghost, lapProgress);
  const o = Math.max(0, Math.ceil(tick) - 1) * RECORD_BYTES;
  return {
    tick,
    throttle: ghost.ticks.getUint16(o + 2, true) / 65535,
    brake: ghost.ticks.getUint16(o + 4, true) / 65535,
  };
}
