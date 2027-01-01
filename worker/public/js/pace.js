// Personal and leaderboard references share the same 400 Hz input format.
// Replay in a separate WASM instance, never in the player's live simulation.
import { flagsValid, isSetup3, readLogSetup, setupBytes } from "./car-setup.js";
import { lapStore, packLog } from "./lap-store.js";
import { GhostPath, ReplayTape } from "./replay.js";
import { traceInWorker } from "./replay-job.js";
import { DistanceTrace } from "./trace.js";
import { Sim, STATUS, TICK_RATE } from "./sim.js";
import { buildWorldColliders } from "./world-colliders.js";

export const WEEKLY_TICKS = 180 * TICK_RATE;
export const PRACTICE_TICKS = 300 * TICK_RATE;
const RECORD_BYTES = 8;
const TRACK_LIMITS = 0x10;
// v2 reference graphs encoded every gear as unavailable. Rebuild these
// from the retained commands once, without replacing the saved lap.
const TRACE_VERSION = 3;

async function trace(track, wet, ticks, lapTicks, limit, finalHash, review, worldColliders = null, setup = null) {
  if (!Number.isInteger(lapTicks) || lapTicks < 1 || lapTicks > limit ||
      ticks.byteLength !== RECORD_BYTES * lapTicks) throw new Error("Invalid lap length");

  // Only a version 3 log has a setup with the fields of the wheel, and only it may carry live controls
  const version = isSetup3(setup) ? 3 : 2;
  const sim = await Sim.instantiate(review?.module);
  sim.loadTrack(track, wet);
  if (setup) sim.setSetup(setup);
  const colliders = Array.isArray(worldColliders) ? worldColliders : buildWorldColliders(track);
  if (colliders.length) sim.registerColliders?.(colliders);
  const tape = review && review.tape !== false ? new ReplayTape(lapTicks, ticks) : null;
  tape?.capture(sim, 0, 0);
  const progress = new Float32Array(lapTicks), path = GhostPath.room(lapTicks);
  let limits = false;
  GhostPath.write(path, 0, sim.state());
  const graph = new DistanceTrace();
  const contact = { sim, wet };
  let furthest = 0;
  let sliceStart = performance.now();
  for (let i = 0; i < lapTicks; i++) {
    const o = RECORD_BYTES * i;
    const flags = ticks.getUint16(o + 6, true);
    if (!flagsValid(flags, version)) throw new Error("Invalid replay controls");
    const status = sim.step(ticks.getInt16(o, true), ticks.getUint16(o + 2, true),
      ticks.getUint16(o + 4, true), flags);
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID)) throw new Error("Invalid replay lap");
    const finished = Boolean(status & STATUS.LAP_COMPLETE);
    if (status & TRACK_LIMITS) limits = true;
    if (finished !== (i === lapTicks - 1)) throw new Error("Replay finish does not match lap time");

    // The kernel wraps to zero on the finish tick. Keep first passage at each
    // distance, including when the reference spins and retraces some tarmac.
    const state = sim.state();
    tape?.capture(sim, i+1, status);
    review?.each?.(sim, state, { steer: ticks.getInt16(o, true) / 32767, throttle: ticks.getUint16(o + 2, true) / 65535, brake: ticks.getUint16(o + 4, true) / 65535 }, i + 1);
    GhostPath.write(path, i + 1, state);
    graph.record(
      state,
      ticks.getUint16(o + 4, true) / 65535,
      finished,
      ticks.getUint16(o + 2, true) / 65535, contact,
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
  return { lapTicks, ticks, setup, progress, graph, finalHash: finalHash ?? sim.stateHash(), tape, wet, path, limits };
}

/** The derived part of a lap as it is stored: everything but the inputs. */
function packTrace({ progress, graph, path, finalHash, limits }) {
  return { v: TRACE_VERSION, progress, graph: { ...graph }, path, finalHash, limits };
}
function unpackTrace(stored, ticks, lapTicks, finalHash, wet) {
  if (stored?.v !== TRACE_VERSION || stored.finalHash !== finalHash || stored.progress?.length !== lapTicks) return null;
  const graph = new DistanceTrace();
  for (const key of Object.keys(graph)) {
    if (graph[key]?.length !== stored.graph?.[key]?.length) return null;
  }
  return { lapTicks, ticks, progress: stored.progress, graph: Object.assign(graph, stored.graph), finalHash, tape: null, wet, path: stored.path, limits: stored.limits };
}

export class PaceBook {
  constructor(key, trackBuffer, practice = false, wet = false) {
    this.wet = practice && wet;
    this.limit = practice ? PRACTICE_TICKS : WEEKLY_TICKS;
    this.key = key;
    this.track = new Uint8Array(trackBuffer);
    this._colliders = null;
    this.best = null;
    /** Called once, with a sentence for the player, when the browser has no room to keep a lap. */
    this.onStoreFailure = null;
  }

  _worldColliders() {
    if (!this._colliders) this._colliders = buildWorldColliders(this.track);
    return this._colliders;
  }

  get bestMs() {
    return this.best ? Math.round(this.best.lapTicks * 1000 / TICK_RATE) : null;
  }

  /** The stored lap of this circuit. With what was worked out last time it needs no driving at all. */
  async restore(trackHash) {
    try {
      const stored = await lapStore.get(this.key);
      if (stored) {
        const lap = readLog(stored.log, trackHash, stored.unchecked);
        const ghost = unpackTrace(stored.trace, lap.ticks, lap.lapTicks, lap.finalHash, this.wet) ?? await this._trace(stored.log, trackHash, stored);
        ghost.setup = lap.setup;
        if (!this.best || ghost.lapTicks < this.best.lapTicks) this.best = ghost;
      }
    } catch { /* Storage unavailable, corrupt, or recorded with incompatible physics. */ }
    void lapStore.migrate();
  }

  /** Drive a lap again, in a worker where there is one, and remember what came out. */
  async _trace(log, trackHash, stored = null) {
    const unchecked = Boolean(stored?.unchecked);
    const done = await traceInWorker({ trackBuffer: this.track, practice: this.limit === PRACTICE_TICKS, wet: this.wet, log, unchecked });
    const ghost = done?.reference ?? await this.replay(log, trackHash, undefined, unchecked);
    ghost.pack = done?.pack;
    if (stored && !unchecked) void lapStore.addTrace(this.key, ghost.lapTicks, packTrace(ghost)).catch(() => {});
    return ghost;
  }

  /** Somebody else's lap as a ghost to race against. Nothing is stored. */
  async ghostOf(log, trackHash) {
    const bytes = log instanceof Uint8Array ? log : new Uint8Array(log), ghost = await this._trace(bytes, trackHash);
    delete ghost.pack;
    return ghost;
  }

  /** Parse LAPLOG v1/v2 from fetchReplay (ArrayBuffer) or buildLapLog (Uint8Array). */
  async review(ghost, options = {}) {
    return trace(
      this.track,
      this.wet,
      ghost.ticks,
      ghost.lapTicks,
      this.limit,
      ghost.finalHash,
      options,
      this._worldColliders(), ghost.setup,
    );
  }

  async replay(log, trackHash, review, unchecked = false) {
    const { ticks, lapTicks, finalHash, setup } = readLog(log, trackHash, unchecked);
    return trace(this.track, this.wet, ticks, lapTicks, this.limit, finalHash, review, this._worldColliders(), setup);
  }

  /** Keep the fastest valid reference in memory even when storage is full. */
  async save(log, trackHash, facts = {}) {
    const bytes = log instanceof Uint8Array ? log : new Uint8Array(log);
    let ghost;
    try { ghost = await this._trace(bytes, trackHash); }
    catch { return false; } // it cannot be driven again, so it is no reference, and the lap before it stays
    if (ghost.limits || this.best && this.best.lapTicks <= ghost.lapTicks) return false;
    try {
      const before = this.best, pack = ghost.pack ?? await packLog(bytes);
      delete ghost.pack;
      this.best = ghost;
      const done = await lapStore.put(this.key, { lapTicks: ghost.lapTicks, pack, trace: packTrace(ghost) }, facts);
      if (done === "saved") return true;
      // A second tab has stored a faster lap since this page looked
      this.best = before;
      await this.restore(trackHash);
      return false;
    } catch {
      // Saving a local ghost must never abort submission to the referee.
      this.onStoreFailure?.("This browser has no room to keep your best lap. It counts for this visit only.");
      this.onStoreFailure = null;
      return false;
    }
  }
}

/** Parse LAPLOG v1 to v3: one complete lap from a standing start on this circuit. */
function readLog(log, trackHash, unchecked = false) {
  const bytes = log instanceof Uint8Array ? log : new Uint8Array(log);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 32 || view.getUint32(0, true) !== 0x474c5453 ||
      setupBytes(view.getUint16(4, true)) < 0 || view.getUint16(6, true) !== TICK_RATE) {
    throw new Error("Unsupported replay format");
  }
  if (!unchecked && view.getBigUint64(8, true) !== trackHash) throw new Error("Replay is from a different circuit");
  const lapTicks = view.getUint32(16, true), size = lapTicks * RECORD_BYTES;
  const version = view.getUint16(4, true), tail = 20 + size + setupBytes(version);
  if (view.byteLength !== tail + 12 || view.getUint32(tail + 8, true) !== lapTicks) {
    throw new Error("Expected one complete standing-start lap");
  }
  return {
    lapTicks,
    ticks: new DataView(bytes.buffer, bytes.byteOffset + 20, size),
    setup: readLogSetup(view, version, tail),
    finalHash: unchecked ? undefined : view.getBigUint64(tail, true),
  };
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
