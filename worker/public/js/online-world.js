// Each driver steps both cars in seat order from the same controls. Never accept
// a transform, winning time or collision from the wire.
import { COMPOUND, STATUS, TICK_RATE } from "./sim.js";
import { STOCK } from "./car-setup.js";
import { gridState } from "./presentation.js";
import { carContact } from "./rival-dynamics.js";
import { CAR } from "./rival-pace.js";

const END = 180 * TICK_RATE;
const clamp = x => Math.max(0, Math.min(1, x));

function place(sim, track, seat) {
  if (sim.wet || !sim.e.sim_set_grid_pose || !sim.e.sim_apply_car_contact) {
    throw new Error("Online races require the current car on a dry track.");
  }
  const i = track.spawnIndex, p = track.center[i], u = track.up[i], t = track.tangent[i];
  // Move the standard grid pose sideways in the banked road plane. A stagger
  // behind the timing line would reset one driver's lap clock on launch.
  const x = u[1] * t[2] - u[2] * t[1], y = u[2] * t[0] - u[0] * t[2], z = u[0] * t[1] - u[1] * t[0];
  const side = (seat ? 1 : -1) * Math.min(2.3, track.width[i] * 0.23) / Math.sqrt(x*x + y*y + z*z);
  if (!Number.isFinite(side) || track.width[i] < 6) throw new Error("No two-car grid on this circuit.");
  // TRK1 stores the spawn index and exact f32 yaw after its triangle indices.
  const yaw = new DataView(track.tris.buffer, track.tris.byteOffset + track.tris.byteLength + 4, 4).getFloat32(0, true);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(0);
  sim.setGridPose(p[0] + .9*u[0] + x*side, p[1] + .9*u[1] + y*side, p[2] + .9*u[2] + z*side, yaw);
  sim.setSetup(STOCK);
  return gridState(sim);
}

function body(state, out, axes, offset) {
  out.pos = state.pos;
  out.vel = state.linVel;
  out.yawRate = state.angVel[1];
  const q = state.quat;
  const x = 2 * (q[0]*q[2] + q[3]*q[1]), z = 1 - 2 * (q[0]*q[0] + q[1]*q[1]);
  const span = Math.sqrt(x*x + z*z);
  if (span < .001) return false;
  axes[offset] = x / span;
  axes[offset + 1] = z / span;
  return true;
}

// The car following the leader gets less drag and less front load. Fade with
// distance, lateral separation, speed and relative heading, without prediction.
function wake(sim, leader, dx, dz, fx, fz, aligned) {
  const gap = dx * fx + dz * fz;
  const side = Math.abs(dx * fz - dz * fx);
  const tow = gap > 4 && gap < 55 && side < 3
    ? clamp((55-gap)/50) * (1 - side/3) * clamp((leader.speed-15)/30) * aligned : 0;
  sim.setDraftFactor(Math.max(.8, 1 - CAR.towDrag*tow), 1 - .16*tow);
}

export class OnlineWorld {
  constructor(sims, track) {
    if (sims.length !== 2 || sims[0] === sims[1]) throw new Error("Two distinct cars required.");
    this.sims = sims;
    this.states = sims.map((s, i) => place(s, track, i));
    this.status = [STATUS.RUNNING, STATUS.RUNNING];
    this.tick = 0;
    this.result = null;
    this.bodies = [{}, {}];
    this.axes = new Float64Array(4);
    this.hit = {};
    this.damageAfter = 0;
  }

  stamp() {
    const [a, b] = this.sims, r = this.result;
    return [this.tick, a.stateHash().toString(16), b.stateHash().toString(16), this.damageAfter,
      this.status[0], this.status[1], r ? r.winner : "", r?.reason ?? ""].join("/");
  }

  step(inputs) {
    if (this.result) return this.result;
    ++this.tick;
    for (let i = 0; i < 2; ++i) {
      const sim = this.sims[i], q = inputs[i];
      this.status[i] = sim.step(q.steer, q.throttle, q.brake, q.flags);
      this.states[i] = sim.state();
    }

    // Resolve the same tick as a pair. A kernel fault voids the race. A sole
    // missed gate or track-limits breach concedes it to the other car.
    const [a, b] = this.status;
    const invalid = STATUS.LAP_INVALID | STATUS.LIMITS;
    const fa = a & STATUS.LAP_COMPLETE, fb = b & STATUS.LAP_COMPLETE;
    // Reversing across the line resets the kernel's lap timer. A driver
    // cannot use that to claim a shorter lap or void their opponent's finish.
    const resetA = fa && this.sims[0].lapTimeTicks() !== this.tick;
    const resetB = fb && this.sims[1].lapTimeTicks() !== this.tick;
    const dqA = (a & invalid) || resetA, dqB = (b & invalid) || resetB;
    let winner = -1, reason;
    if ((a | b) & STATUS.ERROR || this.states[0].tick !== this.tick || this.states[1].tick !== this.tick) {
      reason = "Simulation error";
    } else if (dqA || dqB) {
      winner = !dqA ? 0 : !dqB ? 1 : -1;
      reason = resetA || resetB ? "Invalid lap clock" : (a | b) & STATUS.LIMITS ? "Track limits" : "Missed checkpoint";
    } else if (fa || fb) {
      winner = fa && fb ? -1 : fa ? 0 : 1;
      reason = winner < 0 ? "Dead heat" : "Finish";
    } else if (this.tick >= END) {
      reason = "Time limit";
    } else {
      this.interact();
      return null;
    }
    return this.result = { winner, reason, tick: this.tick };
  }

  interact() {
    const a = this.states[0], b = this.states[1], x = b.pos[0] - a.pos[0], z = b.pos[2] - a.pos[2];
    const u = this.bodies[0], v = this.bodies[1], f = this.axes;
    const first = this.sims[0], second = this.sims[1];
    if (x*x + z*z > 56*56 || Math.abs(a.pos[1] - b.pos[1]) > 6 || !body(a, u, f, 0) || !body(b, v, f, 2)) {
      first.setDraftFactor();
      second.setDraftFactor();
      return;
    }
    const aligned = clamp((f[0]*f[2] + f[1]*f[3] - .85) / .15);
    wake(first, b, x, z, f[2], f[3], aligned);
    wake(second, a, -x, -z, f[0], f[1], aligned);
    const h = this.hit;
    if (!carContact(u, v, h, f)) return;
    // One shared impulse, opposite signs. WASM subtracts any pending crush
    // impulse itself. Don't charge damage again for every tick of a scrape.
    const speed = Math.min(this.tick >= this.damageAfter ? 150 : 4.5, h.approach);
    if (speed >= 4.6) this.damageAfter = this.tick + 56;
    const nx = h.jx / h.impulse, nz = h.jz / h.impulse, y = (a.pos[1] + b.pos[1]) * .5;
    first.applyCarContact(h.x, y, h.z, nx, 0, nz, speed, h.impulse, 2);
    second.applyCarContact(h.x, y, h.z, -nx, 0, -nz, speed, h.impulse, 1);
  }
}
