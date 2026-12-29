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

export function turnTarget(guide, index) {
  const turn = guide.turns[index], count = guide.distance.length - 1;
  let exit = Math.min(count, turn.end);
  while (exit < count && guide.distance[exit] - guide.distance[turn.end] < 60) ++exit;
  return exit / count;
}

// Use the same entry and exit gates on every attempt. Each attempt includes
// 2.5 seconds of the reference approach and 60 m beyond the bend.
export function cornerPractice(guide, recording, index) {
  const turn = guide.turns[index];
  const count = guide.distance.length - 1;
  const start = Math.max(0, arrival(recording.progress, turn.start / count) - 2.5 * TICK_RATE);
  const target = turnTarget(guide, index);
  const finish = arrival(recording.progress, target);
  const gates = [turn.start, turn.peakIdx, turn.end].map(station => {
    const fraction = station / count;
    const tick = arrival(recording.progress, fraction);
    return { fraction, tick, speed: recording.tape?.speedAt(tick) ?? null, actual:null };
  });
  return { start, finish, target, recording, gates, number:index+1, best:null, attempts:0 };
}

// The recording, track bytes and collider list are immutable session assets.
// A replacement asset of the same length is still a different race.
const cornerCaches = new WeakMap();
const MAX_RETRIES = 24;
const CACHE_BYTES = 48 * 1024 * 1024;
const BLOCK = 16384;

function cacheFor(recording, bytes, colliders) {
  const { wet, setup, ticks } = recording;
  const key = [Sim.module, bytes, colliders, wet, ticks, setup?.wing, setup?.bias, setup?.gearing];
  let cache = cornerCaches.get(recording);
  if (!cache || key.some((v, i) => v !== cache.key[i])) {
    cache = { key, bytes: 0, entries: new Map(), initialized: null };
    cornerCaches.set(recording, cache);
  }
  return cache;
}

// A fresh instance already has zero-filled space, apart from initialized
// data. Copy blocks containing either initial OR final data. This includes
// a block initialized by WASM and later cleared in its entirety.
function usedBlocks(buffer) {
  const words = new Uint32Array(buffer);
  const used = new Uint8Array(buffer.byteLength / BLOCK);
  for (let i = 0; i < used.length; ++i) {
    const end = (i + 1) * (BLOCK / 4);
    for (let j = i * (BLOCK / 4); j < end; ++j) {
      if (words[j]) { used[i] = 1; break; }
    }
  }
  return used;
}

function remember(cache, start, sim) {
  const buffer = sim.e.memory.buffer;
  const used = usedBlocks(buffer);
  const blocks = [];
  for (let i = 0; i < used.length; i++) {
    if (used[i] || cache.initialized[i]) {
      const at = i * BLOCK;
      blocks.push({ at, data: new Uint8Array(buffer, at, BLOCK).slice() });
    }
  }
  const size = blocks.length * BLOCK;
  if (size > CACHE_BYTES || cache.entries.has(start)) return;
  while (cache.entries.size >= MAX_RETRIES || cache.bytes + size > CACHE_BYTES) {
    const oldest = cache.entries.keys().next().value;
    cache.bytes -= cache.entries.get(oldest).size;
    cache.entries.delete(oldest);
  }
  cache.bytes += size;
  cache.entries.set(start, {
    blocks, size, length: buffer.byteLength,
    trackPtr: sim._trackPtr, trackCap: sim._trackCap,
    colliderPtr: sim._colliderPtr, colliderCap: sim._colliderCap,
  });
}

// Prepare at most one blank instance while the results menu is open.
// No recording, track or mutable state is loaded until the user retries.
// A failed speculative allocation leaves the regular path available.
const spares = new WeakMap();
export function primeCornerRetry(exercise) {
  if (!spares.has(exercise)) {
    spares.set(exercise, { module: Sim.module, pending: Sim.instantiate().catch(() => null) });
  }
  return spares.get(exercise).pending.then(() => {});
}

// Warm retries always get a fresh instance. Never reuse a driver's mutable
// memory or step the source replay tape.
export async function prepareCorner(track, exercise, signal, progress, worldColliders = null) {
  const { recording, start } = exercise;
  for (const gate of exercise.gates) gate.actual = null;
  exercise.brakes = new TurnBrakes();
  signal.throwIfAborted();
  const cache = cacheFor(recording, track.bytes, worldColliders);
  const cached = cache.entries.get(start);
  const spare = spares.get(exercise);
  spares.delete(exercise);
  const blank = spare && spare.module === Sim.module ? await spare.pending : null;
  const sim = blank ?? await Sim.instantiate();
  signal.throwIfAborted();
  if (cached) {
    sim.wet = !!recording.wet;
    const needed = cached.length - sim.e.memory.buffer.byteLength;
    if (needed > 0) sim.e.memory.grow(Math.ceil(needed / 65536));
    const dst = new Uint8Array(sim.e.memory.buffer);
    for (const { at, data } of cached.blocks) dst.set(data, at);
    sim._trackPtr = cached.trackPtr;
    sim._trackCap = cached.trackCap;
    sim._colliderPtr = cached.colliderPtr;
    sim._colliderCap = cached.colliderCap;
    sim._view = null;
    progress(1);
    return sim;
  }
  if (start > 0) cache.initialized ??= usedBlocks(sim.e.memory.buffer);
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
  if (start > 0) remember(cache, start, sim);
  return sim;
}

// This is the delivered command (after assists), not a pedal sensor.
// The first command covers [0, 2.5 ms). Count shared lock time once and
// keep the wheel totals separately, in the kernel order FR, FL, RR, RL.
export class TurnBrakes {
  first = null;
  peak = 0;
  locked = 0;
  wheels = [0, 0, 0, 0];

  sample(tick, brake, mask) {
    if (brake > this.peak) this.peak = brake;
    if (this.first == null && brake >= .1 * 65535) this.first = tick - 1;
    if (!mask) return;
    this.locked++;
    for (let i = 0; i < 4; i++) if (mask & (1 << i)) this.wheels[i]++;
  }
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
