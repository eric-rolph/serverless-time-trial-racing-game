// An optional driving demonstration for local practice. This controller
// runs in a separate simulator and never touches live input or submissions.
import { circuitGuide, smoothedCurvature } from "./track.js";
import { FLAG, STATUS, TICK_RATE } from "./sim.js";
import { CAR, brakePedalAt, brakingAt, lateralAt } from "./car-data.js";
import { buildLapLog, LapInputs } from "./lap.js";
import { buildWorldColliders } from "./world-colliders.js";

const clamp = (v, max = 1) => Math.max(0, Math.min(max, v));

// Cornering and braking at low speed in m/s². Both grow with the downforce the
// way the car's own limits do, so one number describes a pace at any speed.
// They stand for shares of the car of the older circuits; the car of 2026 is driven at the same shares of what it can do.
const OLD = { dry: [12.17, 14.26], wet: [10.96, 9.98] };
export function guidePace(wet) {
  const [side, stop] = wet ? OLD.wet : OLD.dry, [lateral, braking] = wet ? [6.4, 4.9] : [8.2, 8.6];
  return { lateral: lateral * (lateralAt(0, wet) / side), braking: braking * (brakingAt(0, wet) / stop) };
}

// Back-propagate a braking envelope from each bend, using actual sample
// distances. Two passes account for approaches across the timing line.
export function speedPlan(track, lateral = 8.2, braking = 8.6, wet = false, top = CAR.topSpeed - 2) {
  const grip = lateral / lateralAt(0, wet), stop = braking / brakingAt(0, wet);
  const kappa = smoothedCurvature(track, 7).map(k => Math.max(.0001, Math.abs(k)));
  const speeds = kappa.map(k => {
    let lo = 0, hi = top;
    if (grip * lateralAt(top, wet) >= k * top * top) return top;
    for (let i = 0; i < 14; i++) {
      const v = (lo + hi) / 2;
      if (grip * lateralAt(v, wet) >= k * v * v) lo = v; else hi = v;
    }
    return lo;
  });
  for (let i = track.S * 2 - 1; i >= 0; --i) {
    const j = i % track.S, next = (j + 1) % track.S;
    const a = track.center[j], b = track.center[next], v = speeds[next];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // Tyres that corner have less left for braking.
    const used = Math.min(.95, kappa[j] * v * v / (grip * lateralAt(v, wet)));
    const slow = stop * brakingAt(v, wet) * Math.sqrt(1 - used * used);
    speeds[j] = Math.min(speeds[j], Math.sqrt(v * v + 2 * slow * d));
  }
  return speeds;
}

/** Flag bits for the wing and the battery that a sensible driver would hold now.
 *  `state` = { speed (m/s), throttle, brake (0..1), steer (-1..1), energy (0..1),
 *  slip (the larger slip ratio of the two rear tyres) }.
 *  The kernel ignores the wing outside its zones, so this only has to know when
 *  the car can do without the downforce. The battery waits while a rear tyre
 *  spins: its push would turn the car of a player who keeps the throttle down. */
export function autoDeploy({ speed, throttle, brake, steer = 0, energy = 1, slip = 0, car2 = false }) {
  if (brake > .02 || throttle < .8 || speed < 50 / 3.6) return 0;
  const turn = Math.abs(steer) * speed;
  // `car2`: the track has the car of track version 3 (docs/DRIVING-NEXT.md section 11). There the kernel spends the
  // battery by its own map under the same two conditions, and the button is left to the driver: held all the time
  // it would empty the store in eleven seconds.
  return (turn < 4 ? FLAG.DRS : 0) | (!car2 && energy > .02 && turn < 6 && slip < .1 ? FLAG.BOOST : 0);
}

/** Feature bit of a track file: the car of track version 3 (physics/include/sim/sim.h, SIM_FEATURE_CAR2). */
export const FEATURE_CAR2 = 4;

export async function guideLap(sim, track, { signal, progress, wet = false, lateral, braking, background = false, colliders = null, setup = null } = {}) {
  sim.loadTrack(track.bytes, wet); // first: it says which car this is
  // A wet run starts braking earlier and uses less of the polished line.
  const pace = guidePace(wet);
  const speeds = speedPlan(track, lateral ?? pace.lateral, braking ?? pace.braking, wet);
  // Set up outside a corner and unwind from the apex. Leave generous
  // space on both sides so a player can use the line as a reference.
  const { lineOff } = circuitGuide(track);
  const route = track.center.map(([x, , z], i) => {
    const [tx, , tz] = track.tangent[i];
    const offset = (wet ? .28 : .55) * lineOff[i];
    return [x + tz * offset, z - tx * offset];
  });
  const ticks = new LapInputs(TICK_RATE * 300);
  const q = {}, drive = { speed: 0, throttle: 0, brake: 0, steer: 0, energy: 1 };
  if (setup) sim.setSetup(setup);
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
    // The pedal takes a moment to bite, the longer the faster the car.
    const v = speeds[(station + 2 + Math.round(.02 * s.speed)) % track.S];
    const error = v - s.speed;
    const floor = Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio);
    const spin = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    const gas = clamp(.13 + .28 * error, spin > .11 ? .38 : 1);
    // As much as the tyres take at this speed, and less for a wheel that starts to lock
    const best = brakePedalAt(s.speed, wet), pressure = clamp(-.24 * error, floor < -.13 ? .4 * best : .92 * best);
    throttle += (gas - throttle) * .04;
    brake += (pressure - brake) * .055;
    let flags = 0;
    if (--cooldown <= 0) {
      if (sim.rpm() > CAR.shiftUpRpm && sim.gear() < CAR.gears.length) flags = 2;
      else if (sim.rpm() < CAR.shiftDownRpm && sim.gear() > 1) flags = 4;
      if (flags) cooldown = 150;
    }
    q.steer = Math.round(Math.max(-1, Math.min(1, steer)) * 32767);
    q.throttle = Math.round(throttle * 65535);
    q.brake = Math.round(brake * 65535);
    drive.speed = s.speed; drive.throttle = throttle; drive.brake = brake; drive.steer = steer;
    drive.energy = sim.energy?.() ?? 0;
    drive.car2 = ((sim.features?.() ?? 0) & FEATURE_CAR2) !== 0;
    flags |= autoDeploy(drive);
    q.flags = flags;
    const status = sim.step(q.steer, q.throttle, q.brake, flags);
    ticks.push(q);
    s = sim.state();
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.OFF_TRACK | STATUS.LIMITS)) break;
    if (status & STATUS.LAP_COMPLETE) {
      if (sim.lapTimeTicks() !== ticks.length) break;
      return buildLapLog(track.bytes, ticks, sim.stateHash(), ticks.length, setup);
    }
  }
  throw new Error(`Guide lap unavailable at ${Math.round(100 * s.lapProgress)}% of this circuit`);
}
