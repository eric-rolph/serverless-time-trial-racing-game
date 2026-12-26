// Contact between the player's car and the vehicles that work on a scene (fire pickup, ambulance, crane truck).
// They are not colliders in the simulation, because the lap referee does not know about them, so the push comes
// from here through the same call the AI rivals use. Any run this touches must not be submitted as a lap.

import { CAR_HALF_L, CAR_HALF_W, CAR_MASS } from "./ai-race.js";

const CAR_YAW_INERTIA = CAR_MASS * 1.55; // kg m2, about 1.25 m radius of gyration
const RESTITUTION = 0.12;     // sheet metal folds, it does not bounce
const SLOP = 0.03;            // m of overlap left alone so resting contact does not jitter
const PUSH_RATE = 7;          // 1/s at which deeper overlap is pushed apart
const PUSH_MAX = 2.2;         // m/s
const REARM = 0.3;            // s apart before the next touch counts as a new hit
const RUB_V = 4.5;            // m/s: the simulation does no damage below 4.6
const MAX_HEIGHT = 2.6;       // m: a car this far above the vehicle's ground flies over it
const NEAR2 = 9 * 9;

const _iv = [0, 0];
function interval(cx, cz, fx, fz, rx, rz, hl, hw, tx, tz) {
  const c = cx * tx + cz * tz;
  const e = Math.abs(fx * tx + fz * tz) * hl + Math.abs(rx * tx + rz * tz) * hw;
  _iv[0] = c - e; _iv[1] = c + e;
}

export class VehicleContacts {
  constructor(max = 8) {
    this._apart = new Float32Array(max).fill(REARM);
    /** The latest new hit, reused: index, position, normal (towards the car), approach speed, impulse. */
    this.last = { index: -1, x: 0, y: 0, z: 0, nx: 0, nz: 0, approach: 0, impulse: 0 };
  }

  reset() { this._apart.fill(REARM); this.last.index = -1; }

  /**
   * One physics tick. `list` = [{ active, x, z, yaw, halfL, halfW, mass, y?, vx?, vz? }] with +Z of the vehicle
   * forward at yaw 0; `state` = sim.state(). Pushes the car out through `sim.applyCarContact` and calls
   * `onHit(last)` once per new hit. Returns true if anything touched.
   */
  step(dt, list, state, sim, onHit) {
    let touched = false;
    const px = state.pos[0], pz = state.pos[2];
    const n = Math.min(list?.length ?? 0, this._apart.length);
    for (let i = 0; i < n; i++) {
      const o = list[i];
      this._apart[i] = Math.min(REARM, this._apart[i] + dt);
      if (!o?.active) continue;
      const dx = px - o.x, dz = pz - o.z;
      if (dx * dx + dz * dz > NEAR2) continue;
      if (Number.isFinite(o.y) && state.pos[1] - o.y > MAX_HEIGHT) continue;

      const q = state.quat;
      let fx = 2 * (q[0] * q[2] + q[3] * q[1]), fz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
      const fl = Math.hypot(fx, fz);
      if (fl < 1e-3) continue; // standing on its nose
      fx /= fl; fz /= fl;
      const rx = fz, rz = -fx;
      const ox = Math.sin(o.yaw), oz = Math.cos(o.yaw);
      const sx = oz, sz = -ox;

      // Separating axes: the two directions of each box. The shallowest overlap is the contact normal.
      let pen = Infinity, nx = 0, nz = 0, enter = 0, leave = Math.min(dt, 1 / 400);
      for (let a = 0; a < 4; a++) {
        const ax = a === 0 ? fx : a === 1 ? rx : a === 2 ? ox : sx;
        const az = a === 0 ? fz : a === 1 ? rz : a === 2 ? oz : sz;
        const d = dx * ax + dz * az;
        const reach = Math.abs(fx * ax + fz * az) * CAR_HALF_L + Math.abs(rx * ax + rz * az) * CAR_HALF_W
          + Math.abs(ox * ax + oz * az) * o.halfL + Math.abs(sx * ax + sz * az) * o.halfW;
        // Include the closing distance of the next fixed step. The kernel
        // spreads impact force over several ticks, so waiting until the
        // first overlapping sample adds up to 24 cm at racing speed.
        const relative = (state.linVel[0] - (o.vx || 0)) * ax + (state.linVel[2] - (o.vz || 0)) * az;
        const p = reach - Math.abs(d);
        if (Math.abs(relative) < 1e-6) {
          if (p <= 0) { leave = -1; break; }
        } else {
          const t0 = (-reach - d) / relative, t1 = (reach - d) / relative;
          enter = Math.max(enter, Math.min(t0, t1));
          leave = Math.min(leave, Math.max(t0, t1));
          if (enter > leave) break;
        }
        if (p < pen) { pen = p; const s = d >= 0 ? 1 : -1; nx = ax * s; nz = az * s; }
      }
      if (enter > leave) continue;
      touched = true;

      // Middle of the shared stretch along the contact face, on the car's near side
      const tx = nz, tz = -nx;
      interval(px, pz, fx, fz, rx, rz, CAR_HALF_L, CAR_HALF_W, tx, tz);
      const a0 = _iv[0], a1 = _iv[1];
      interval(o.x, o.z, ox, oz, sx, sz, o.halfL, o.halfW, tx, tz);
      const t = 0.5 * (Math.max(a0, _iv[0]) + Math.min(a1, _iv[1]));
      const near = px * nx + pz * nz - (Math.abs(fx * nx + fz * nz) * CAR_HALF_L + Math.abs(rx * nx + rz * nz) * CAR_HALF_W);
      const cx = tx * t + nx * near, cz = tz * t + nz * near;
      const lx = cx - px, lz = cz - pz;

      const w = state.angVel?.[1] ?? 0;
      const vx = state.linVel[0] + w * lz - (o.vx || 0);
      const vz = state.linVel[2] - w * lx - (o.vz || 0);
      const closing = -(vx * nx + vz * nz);
      const push = Math.min(PUSH_MAX, Math.max(0, pen - SLOP) * PUSH_RATE);
      const isNew = this._apart[i] >= REARM;
      this._apart[i] = 0;
      const want = closing > 0 ? closing * (1 + RESTITUTION) + push : push + closing;
      if (want <= 0.02) continue;
      const arm = lz * nx - lx * nz;
      const j = want / (1 / CAR_MASS + (arm * arm) / CAR_YAW_INERTIA + 1 / Math.max(500, o.mass || 3000));
      const hit = isNew && closing > 0.8;
      sim.applyCarContact?.(cx, state.pos[1], cz, nx, 0, nz, hit ? closing : Math.min(RUB_V, Math.max(0, closing)), j, 900 + i);
      if (hit) {
        const l = this.last;
        l.index = i; l.x = cx; l.y = state.pos[1]; l.z = cz; l.nx = nx; l.nz = nz; l.approach = closing; l.impulse = j;
        onHit?.(l);
      }
    }
    return touched;
  }
}
