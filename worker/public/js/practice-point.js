// One private attempt, reconstructed by replaying a prefix, never a ranked
// lap, multiplayer input, sector record or shareable ghost.
import { TICK_RATE } from "./sim.js";
import { turnTarget } from "./corner-practice.js";
import { forwardVelocity } from "./onboard-motion.js";

export function canPractiseHere(ctx) {
  return ctx.free && ctx.started && !ctx.ranked && !ctx.online && !ctx.race &&
    !ctx.qualifying && !ctx.setupTest && !ctx.replay && !ctx.otherDrill;
}

// The first timing gate must still be ahead on this lap. A target at the
// finish line is allowed. Never wrap into the next lap or count a partial turn.
export function markApproach(guide, track, sim, ticks, setup, state) {
  const count = guide.distance.length - 1;
  const start = ticks.length;
  if (start <= 0 || start * 8 > ticks.view.byteLength || state.tick !== start)
    throw new Error("Start a fresh practice lap to save a point.");
  if (sim.gear() === 0 || state.speed < 5)
    throw new Error("Drive forward at 18 km/h (11.2 mph) or more before saving a point.");
  const turnIndex = guide.turns.findIndex(t => t.start / count > state.lapProgress);
  if (turnIndex === -1) throw new Error("No more turns on this lap. Save before a turn on the next lap.");
  const i = Math.floor(state.lapProgress * track.tangent.length);
  const t = track.tangent[i], v = state.linVel;
  if (!t || !(v[0]*t[0] + v[1]*t[1] + v[2]*t[2] > 0 && forwardVelocity(v, state.quat) > 0))
    throw new Error("Face up the track and drive in the direction of the circuit.");
  const turn = guide.turns[turnIndex];
  const copy = new DataView(ticks.bytes.slice().buffer);
  const pos = (start - 1) * 8;
  return {
    mark: {
      track: track.bytes, hash: sim.stateHash(), speed: state.speed,
      steer: copy.getInt16(pos, true) / 32767,
    },
    recording: { ticks: copy, wet: !!sim.wet, setup: { ...setup } },
    start, number: turnIndex + 1, target: turnTarget(guide, turnIndex), best: null, attempts: 0,
    gates: [turn.start, turn.peakIdx, turn.end].map(i => ({ fraction: i / count, speed: null, actual: null })),
  };
}

export function verifyApproach(exercise, sim, track, state) {
  if (!exercise.mark) return;
  if (exercise.mark.track !== track.bytes || !!sim.wet !== exercise.recording.wet ||
      (state ?? sim.state()).tick !== exercise.start || sim.stateHash() !== exercise.mark.hash)
    throw new Error("This approach has changed. Drive a fresh lap and save a new point.");
}

// A short ramp avoids a step from the recorded steering to a centred
// controller. Braking always takes priority. Never reapply old throttle.
export function easeSteering(mark, raw, tick) {
  if (tick >= TICK_RATE * .15 || raw.source === "analog") return;
  const t = (tick + 1) / (TICK_RATE * .15);
  raw.steer = mark.steer + (raw.steer - mark.steer) * t;
}
