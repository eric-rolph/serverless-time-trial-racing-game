// An optional driving demonstration for local practice. This controller
// runs in a separate simulator and never touches live input or submissions.
import { circuitGuide, smoothedCurvature } from "./track.js";
import { STATUS, TICK_RATE } from "./sim.js";
import { buildLapLog, LapInputs } from "./lap.js";
import { buildWorldColliders } from "./world-colliders.js";

const clamp = (v, max = 1) => Math.max(0, Math.min(max, v));

export const guidePace = wet => wet
  ? { lateral:5.15, braking:4.2 }
  : { lateral:7.5, braking:6.2 };

// Back-propagate a braking envelope from each bend, using actual sample
// distances. Two passes account for approaches across the timing line.
export function speedPlan(track, lateral = 7.5, braking = 6.2) {
  const speeds = smoothedCurvature(track, 7).map(k => Math.min(60, Math.sqrt(lateral / Math.max(.0001, Math.abs(k)))));
  for (let i = track.S * 2 - 1; i >= 0; --i) {
    const j = i % track.S, next = (j + 1) % track.S;
    const a = track.center[j], b = track.center[next];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    speeds[j] = Math.min(speeds[j], Math.sqrt(speeds[next] ** 2 + 2 * braking * d));
  }
  return speeds;
}

export async function guideLap(sim, track, { signal, progress, wet = false, lateral, braking, background = false, colliders = null } = {}) {
  // A wet run starts braking earlier and uses less of the polished line.
  const pace = guidePace(wet);
  const speeds = speedPlan(track, lateral ?? pace.lateral, braking ?? pace.braking);
  // Set up outside a corner and unwind from the apex. Leave generous
  // space on both sides so a player can use the line as a reference.
  const { lineOff } = circuitGuide(track);
  const route = track.center.map(([x, , z], i) => {
    const [tx, , tz] = track.tangent[i];
    const offset = (wet ? .28 : .55) * lineOff[i];
    return [x + tz * offset, z - tx * offset];
  });
  const ticks = new LapInputs(TICK_RATE * 300);
  const q = {};
  sim.loadTrack(track.bytes, wet);
  const worldColliders = Array.isArray(colliders) ? colliders : buildWorldColliders(track);
  if (worldColliders.length) sim.registerColliders?.(worldColliders);
  let s = sim.state(), throttle = 0, brake = 0, steer = 0, cooldown = 0;
  let slice = performance.now();
  for (let t = 0; t < TICK_RATE * 300; ++t) {
    if (t % 512 === 0) {
      signal?.throwIfAborted();
      if (performance.now() - slice > 10) {
        progress?.(s.lapProgress);
        if (!background) await new Promise(resolve => setTimeout(resolve, 0));
        slice = performance.now();
      }
    }
    const station = Math.round(s.lapProgress * track.S);
    const lookahead = Math.max(4, Math.round((5 + .45 * s.speed) / 2.5));
    const target = route[(station + lookahead) % track.S];
    const dx = target[0] - s.pos[0], dz = target[1] - s.pos[2];
    const [x, y, z, w] = s.quat;
    const side = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
    const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
    const aim = Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6);
    steer += Math.max(-.007, Math.min(.007, aim - steer));
    const v = speeds[(station + 2) % track.S];
    const error = v - s.speed;
    const floor = Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio);
    const spin = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    const gas = clamp(.13 + .28 * error, spin > .15 ? .38 : .96);
    const pressure = clamp(-.24 * error, floor < -.22 ? .25 : .59);
    throttle += (gas - throttle) * .04;
    brake += (pressure - brake) * .055;
    let flags = 0;
    if (--cooldown <= 0) {
      if (sim.rpm() > 7050 && sim.gear() < 6) flags = 2;
      else if (sim.rpm() < 4400 && sim.gear() > 1) flags = 4;
      if (flags) cooldown = 150;
    }
    q.steer = Math.round(Math.max(-1, Math.min(1, steer)) * 32767);
    q.throttle = Math.round(throttle * 65535);
    q.brake = Math.round(brake * 65535);
    q.flags = flags;
    const status = sim.step(q.steer, q.throttle, q.brake, flags);
    ticks.push(q);
    s = sim.state();
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.OFF_TRACK)) break;
    if (status & STATUS.LAP_COMPLETE) {
      if (sim.lapTimeTicks() !== ticks.length) break;
      return buildLapLog(track.bytes, ticks, sim.stateHash(), ticks.length);
    }
  }
  throw new Error(`Guide lap unavailable at ${Math.round(100 * s.lapProgress)}% of this circuit`);
}
