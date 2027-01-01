// Low bits 0..4 belong to the car. Bit 5 alone means retire, bits 6 and 7
// delegate pedal pressure, and revisions 5 and 6 add a steering mode.
import { FLAG, TICK_RATE } from "./sim.js";
import { PedalGuard, cornerUse, rearHeat } from "./pedal-guard.js";
import { fnv1a64 } from "./world-colliders.js";
import { OnlineSteering } from "./stick-steering.js";
import { RACE_REVISION, hasPedalAids, hasSteeringAids } from "./online-format.js";

export { RACE_REVISION };
export const RETIRE = 32, ABS = 64, TC = 128;
export const STEER_SOFT = 0x100, STEER_FULL = 0x200;
const KERNEL_FLAGS = 31;

export function validFlags(flags, steer, throttle, brake, revision) {
  if (!Number.isInteger(flags) || flags < 0 || flags > (STEER_FULL | 255)) return false;
  if (flags & RETIRE) return flags === RETIRE && !(steer || throttle || brake);
  if (flags > 255 && (!hasSteeringAids(revision) || (flags & FLAG.HANDBRAKE))) return false;
  return flags <= KERNEL_FLAGS || hasPedalAids(revision);
}

const dt = 1 / TICK_RATE;
const pedal = value => Math.round(65535 * value);

export class OnlinePedals {
  constructor(revision = RACE_REVISION) {
    this.steering = hasSteeringAids(revision) ? new OnlineSteering() : null;
    this.guard = new PedalGuard(true);
    this.tel = {};
  }

  // Both peers and the review reader call this just before the same car
  // step. Never edit the committed input or sample the peer's devices.
  apply(sim, state, q, out) {
    const g = this.guard;
    const gas = q.throttle / 65535, brake = q.brake / 65535;
    const tc = (q.flags & TC) && !(q.flags & FLAG.HANDBRAKE);
    const abs = (q.flags & ABS) && state.speed > 2.5;
    out.flags = q.flags & KERNEL_FLAGS;
    let use = 0;
    const mode = q.flags & (STEER_SOFT | STEER_FULL);
    if (tc || abs || mode) {
      g.read(sim, state, this.tel);
      use = cornerUse(this.tel, sim.wet);
    }
    if (mode) {
      out.steer = this.steering.apply(q.steer, this.tel, dt, sim.wet, mode === STEER_SOFT);
    } else {
      if (this.steering?.padSteerActive) this.steering.reset();
      out.steer = q.steer;
    }
    if (tc) out.throttle = pedal(g.limitGas(gas, this.tel, sim.wet, dt, use, rearHeat(sim)));
    else {
      g.gas = gas;
      g.rear = 0;
      g.gasShare = 1;
      out.throttle = q.throttle;
    }
    if (abs) out.brake = pedal(g.limitBrake(brake, this.tel, sim.wet, dt, use));
    else {
      g.feedback.off();
      g.brake = brake;
      g.front = 0;
      g.brakeShare = 1;
      out.brake = q.brake;
    }
  }
}

// Include all feedback memory that can affect a future tick. Only called
// at checkpoints. Explicit byte order keeps the two hosts comparable.
export function pedalStamp(controllers) {
  // Keep the exact v3/v4 checkpoint bytes when reading old reviews.
  const stride = controllers[0]?.steering ? 88 : 32;
  const view = new DataView(new ArrayBuffer(stride * controllers.length));
  let offset = 0;
  for (const {guard: g, steering} of controllers) {
    for (const value of [g.brake, g.front, g.gas, g.rear]) {
      view.setFloat64(offset, value, true);
      offset += 8;
    }
    if (steering) {
      const s = steering.stability;
      for (const value of [steering.padSteer, +steering.padSteerActive, s.counter, s.front, s.yaw, s.lastYaw, s.yawAcc]) {
        view.setFloat64(offset, value, true);
        offset += 8;
      }
    }
  }
  return fnv1a64(new Uint8Array(view.buffer)).toString(36);
}
