import { Sim, STATUS, TICK_RATE } from "./sim.js";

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
  return { start, finish, target, recording, number:index+1, best:null, attempts:0 };
}

// Fast-forward a *fresh* instance through verified controls. A pose alone
// cannot restore contact patches, wheel spin, temperatures or gear changes.
export async function prepareCorner(track, exercise, signal, progress) {
  const sim = await Sim.instantiate();
  sim.loadTrack(track.bytes, exercise.recording.wet);
  const { recording, start } = exercise;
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
  return sim;
}

export function checkAttempt(exercise, state, tick, status) {
  if (status & (STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.ERROR)) return "Outside track limits";
  if (status & STATUS.LAP_COMPLETE) return "Complete";
  // Crossing the start line backwards must not count as reaching the exit.
  if (state.lapProgress > exercise.previous + .1) return "Wrong direction";
  exercise.previous = state.lapProgress;
  if (state.lapProgress >= exercise.target) return "Complete";
  if (tick >= 60 * TICK_RATE) return "Time limit";
  return null;
}
