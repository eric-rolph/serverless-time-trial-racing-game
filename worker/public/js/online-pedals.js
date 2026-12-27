// Race revision 3. The controls still take seven bytes. Bits 0..4 belong
// to the car, bit 5 by itself means retire, bits 6 and 7 delegate pressure
// control to the shared physics tick. No player can send a computed force.
import { FLAG, TICK_RATE } from "./sim.js";
import { PedalGuard, cornerUse, rearHeat } from "./pedal-guard.js";
import { fnv1a64 } from "./world-colliders.js";
import { hasPedalAids } from "./online-format.js";

export { RACE_REVISION } from "./online-format.js";
export const RETIRE = 32, ABS = 64, TC = 128;
const KERNEL_FLAGS = 31;

export function validFlags(flags, steer, throttle, brake, revision) {
  if (!Number.isInteger(flags) || flags < 0 || flags > 255) return false;
  if (flags & RETIRE) return flags === RETIRE && !(steer || throttle || brake);
  return flags <= KERNEL_FLAGS || hasPedalAids(revision);
}

const dt = 1 / TICK_RATE;
const pedal = value => Math.round(65535 * value);

export class OnlinePedals {
  constructor() {
    this.guard = new PedalGuard();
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
    if (tc || abs) {
      g.read(sim, state, this.tel);
      use = cornerUse(this.tel, sim.wet);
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
  const view = new DataView(new ArrayBuffer(32 * controllers.length));
  let offset = 0;
  for (const {guard: g} of controllers) {
    for (const value of [g.brake, g.front, g.gas, g.rear]) {
      view.setFloat64(offset, value, true);
      offset += 8;
    }
  }
  return fnv1a64(new Uint8Array(view.buffer)).toString(36);
}
