import { Sim, STATUS, TICK_RATE } from "./sim.js";
import { guidePace, speedPlan } from "./guide-lap.js";
import { buildWorldColliders } from "./world-colliders.js";

function arrival(progress, target) {
  let lo = 0, hi = progress.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (progress[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(progress.length, lo + 1);
}

// Use the same entry and exit gates on every attempt. Each attempt includes
// 2.5 seconds of the reference approach and 60 m beyond the bend.
export function cornerPractice(guide, recording, index) {
  const turn = guide.turns[index];
  const count = guide.distance.length - 1;
  const start = Math.max(0, arrival(recording.progress, turn.start / count) - 2.5 * TICK_RATE);
  let exit = Math.min(count, turn.end);
  while (exit < count && guide.distance[exit] - guide.distance[turn.end] < 60) ++exit;
  const target = exit / count;
  const finish = arrival(recording.progress, target);
  const gates = [turn.start, turn.peakIdx, turn.end].map(station => {
    const fraction = station / count;
    const tick = arrival(recording.progress, fraction);
    return { fraction, tick, speed: recording.tape?.speedAt(tick) ?? null, actual:null };
  });
  return { start, finish, target, recording, gates, number:index+1, best:null, attempts:0 };
}

const _cornerCache = new WeakMap();
const CORNER_CACHE_MAX = 24;

function getCornerCache(recording) {
  let map = _cornerCache.get(recording);
  if (!map) {
    map = new Map();
    _cornerCache.set(recording, map);
  }
  return map;
}

// Fast-forward a *fresh* instance through verified controls, caching the WASM
// linear-memory snapshot so retries restore bit-identically in <5 ms.
export async function prepareCorner(track, exercise, signal, progress, worldColliders = null) {
  const { recording, start } = exercise;
  for (const gate of exercise.gates) gate.actual = null;
  const cache = recording ? getCornerCache(recording) : null;
  const cacheKey = `${start}:${track.bytes.byteLength}:${worldColliders?.length ?? -1}`;
  const cached = cache?.get(cacheKey);
  if (cached) {
    signal.throwIfAborted();
    const sim = await Sim.instantiate();
    sim.wet = !!recording.wet;
    const needed = cached.bytes.byteLength - sim.e.memory.buffer.byteLength;
    if (needed > 0) sim.e.memory.grow(Math.ceil(needed / 65536));
    new Uint8Array(sim.e.memory.buffer, 0, cached.bytes.byteLength).set(cached.bytes);
    sim._trackPtr = cached.trackPtr;
    sim._trackCap = cached.trackCap;
    sim._colliderPtr = cached.colliderPtr;
    sim._colliderCap = cached.colliderCap;
    sim._view = null;
    progress(1);
    return sim;
  }
  const sim = await Sim.instantiate();
  sim.loadTrack(track.bytes, recording.wet);
  const colliders = Array.isArray(worldColliders) ? worldColliders : buildWorldColliders(track);
  if (colliders.length) sim.registerColliders?.(colliders);
  if (recording.setup) sim.setSetup(recording.setup);
  const ticks = recording.ticks;
  let slice = performance.now();
  for (let i = 0; i < start; ++i) {
    const o = i * 8;
    const status = sim.step(ticks.getInt16(o,true), ticks.getUint16(o+2,true),
      ticks.getUint16(o+4,true), ticks.getUint16(o+6,true));
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.LAP_COMPLETE)) throw new Error("Cannot restore this corner");
    if ((i & 511) === 511 && performance.now() - slice > 10) {
      signal.throwIfAborted();
      progress(i / start);
      await new Promise(resolve => setTimeout(resolve, 0));
      slice = performance.now();
    }
  }
  signal.throwIfAborted();
  if (cache && start > 0) {
    if (cache.size >= CORNER_CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, {
      bytes: new Uint8Array(sim.e.memory.buffer).slice(),
      trackPtr: sim._trackPtr,
      trackCap: sim._trackCap,
      colliderPtr: sim._colliderPtr,
      colliderCap: sim._colliderCap,
    });
  }
  return sim;
}

export function checkAttempt(exercise, state, tick, status) {
  if (status & (STATUS.LIMITS | STATUS.LAP_INVALID | STATUS.ERROR)) return "Outside track limits";
  const finished = status & STATUS.LAP_COMPLETE;
  if (!finished && state.lapProgress > exercise.previous + .1) return "Wrong direction";
  for (const gate of exercise.gates ?? []) {
    if (gate.actual === null && (finished || state.lapProgress >= gate.fraction)) gate.actual = state.speed;
  }
  if (finished) return "Complete";
  exercise.previous = state.lapProgress;
  if (state.lapProgress >= exercise.target) return "Complete";
  if (tick >= 60 * TICK_RATE) return "Time limit";
  return null;
}

// A distance in metres at a fractional track station. The physical spacing
// between samples varies, especially on graded or tightly curved segments.
export function stationMetres(guide, progress) {
  const d = guide.distance, count = d.length - 1;
  const pos = Math.max(0, Math.min(1, progress)) * count;
  const i = Math.min(count - 1, Math.floor(pos));
  return d[i] + (d[i + 1] - d[i]) * (pos - i);
}

// Use the demonstration driver's braking and lateral acceleration budgets.
// This is an optional readout. It never supplies controls to the live car.
export function cornerPlan(track, guide, wet) {
  const { lateral, braking } = guidePace(wet);
  const speeds = speedPlan(track, lateral, braking);
  const turns = guide.turns.map((turn, i) => ({
    number: i + 1, right: turn.direction > 0, apex: guide.distance[turn.peakIdx],
    target: speeds[turn.peakIdx],
  }));
  return (state, exercise) => {
    const at = stationMetres(guide, state.lapProgress);
    const turn = exercise ? turns[exercise.number - 1] : turns.find(t => t.apex >= at);
    if (!turn || turn.apex < at) return null;
    const distance = turn.apex - at;
    const speed = state.speed;
    const target = exercise?.gates[1].speed ?? turn.target;
    const stopping = Math.max(0, speed * speed - target * target) / (2 * braking);
    // Allow a short reaction margin. Keep the approach visible on fast
    // straights even if a driver is arriving far above guide speed.
    if (!exercise && distance > Math.max(150, speed * 5, stopping + speed * 1.5)) return null;
    const brake = speed > target + 1.5 && distance <= stopping + speed * 0.32;
    return { number: turn.number, right: turn.right, target, distance, brake };
  };
}

// Only guide-based attempts share a start state. Keep other references
// session-local even when they happen to have the same turn number.
export class TurnRecords {
  constructor(eventKey, count) {
    this.key = "sttr-turns-v1-" + eventKey;
    this.best = Array(count).fill(null);
    try {
      const saved = JSON.parse(localStorage.getItem(this.key));
      if (Array.isArray(saved) && saved.length === count) {
        this.best = saved.map(t => Number.isInteger(t) && t > 0 && t <= TICK_RATE * 60 ? t : null);
      }
    } catch { /* Private browsing or a malformed entry. */ }
  }

  record(index, ticks) {
    if (!Number.isInteger(index) || index < 0 || index >= this.best.length ||
        !Number.isInteger(ticks) || ticks < 1 || ticks > 60 * TICK_RATE ||
        (this.best[index] && ticks >= this.best[index])) return false;
    this.best[index] = ticks;
    try { localStorage.setItem(this.key, JSON.stringify(this.best)); }
    catch { /* Best remains available to the current session. */ }
    return true;
  }
}
