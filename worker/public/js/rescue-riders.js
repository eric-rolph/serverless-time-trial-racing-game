/**
 * rescue-riders.js: the crew on the front seats while a rescue vehicle is on its way. The same photographed people who then get out:
 * their row in crew-figures.js goes over to the rescuer who boards, and comes back when he has sat down again.
 *
 *   const riders = new RescueRiders(crowdLife, count)             count: how many vehicles there are
 *   riders.update(v, inside, parked, role, seed, camPos, time, dt)  every frame, after v.body is known. true: they are drawn, so hide the stand-ins
 *   riders.give(v, door, h)  riders.take(v, door, h)              h: handle of castClaim()
 *
 * Far away, and until the bodies have been loaded, the simple figures of the vehicle's own mesh stand in for them.
 */
import { HANDS, crewLook } from "./crew-figures.js";
import { boardAt, boardWay } from "./rescue-boarding.js";

/** Pose angles of driver and mate, fitted to seat, floor and steering wheel (rescue.test.js measures them): a cab that changes needs new ones. */
export const SEATED = {
  firePickup: [
    [-0.18, 0, 0, 0.155, 0, 0.571, 0.033, 1.178, 0.574, 0.061, 1.178, 1.789, 0.943, 1.603, 0.442, 0, 0, 0.12, 0.067, 0.105],
    [-0.18, 0, 0, 0.155, 0, 0.05, 0.025, 1.026, 0.22, 0.02, 0.815, 1.902, 1.238, 1.808, 0.996, 0, 0, 0.1, 0.344, 0.401],
  ],
  medicalCar: [
    [-0.202, 0, 0, 0.174, 0, 0.584, 0.02, 1.126, 0.588, 0.07, 1.126, 1.78, 1.017, 1.635, 0.593, 0, 0, 0.12, 0.051, 0.125],
    [-0.202, 0, 0, 0.174, 0, 0.061, 0.023, 0.993, 0.238, 0.02, 0.769, 1.848, 1.207, 1.755, 0.961, 0, 0, 0.1, 0.349, 0.422],
  ],
  ambulance: [
    [-0.108, 0, 0, 0.093, 0, 0.653, 0.069, 1.143, 0.651, 0.02, 1.143, 1.677, 1.446, 1.669, 1.233, 0, 0, 0.12, 0.085, 0.015],
    [-0.108, 0, 0, 0.093, 0, 0.025, 0.062, 1.134, 0.168, 0.021, 0.955, 1.545, 0.956, 1.435, 0.654, 0, 0, 0.1, 0.379, 0.356],
  ],
  rescueTruck: [
    [-0.086, 0, 0, 0.074, 0, 0.638, 0.02, 1.196, 0.663, 0.199, 1.196, 1.664, 1.377, 1.645, 1.15, 0, 0, 0.12, 0.013, 0.264],
    [-0.086, 0, 0, 0.074, 0, 0.004, 0.034, 1.165, 0.154, 0.02, 0.995, 1.545, 0.956, 1.435, 0.653, 0, 0, 0.1, 0.329, 0.343],
  ],
  craneFlatbed: [
    [-0.086, 0, 0, 0.074, 0, 0.768, 0.054, 0.975, 0.769, 0.021, 0.975, 1.457, 0.791, 1.265, 0.239, 0, 0, 0.12, 0.002, -0.056],
    [-0.086, 0, 0, 0.074, 0, 0, 0.022, 1.165, 0.158, 0.031, 0.995, 1.493, 0.9, 1.374, 0.576, 0, 0, 0.1, 0.311, 0.363],
  ],
};
const NEAR = 44, FAR = 52; // metres from the camera
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, LR = 5, RR = 8;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), mix = (a, b, t) => a + (b - a) * t;

export class RescueRiders {
  constructor(cast, count) {
    this.cast = cast; this.rows = new Int16Array(count * 2).fill(-1);
    this.ease = new Float32Array(count); this.lean = new Float32Array(count); this.nod = new Float32Array(count);
    this._f = new Float64Array(24); this._p = new Float64Array(20); this._q = new Float64Array(20); this._o = new Float64Array(5);
    this._y = 0; this._flat = () => this._y; // the ground is where the vehicle stands
  }

  update(v, inside, parked, role, seed, camPos, time, dt) {
    const F = this.cast?.figures, i = v.index, T = SEATED[v.kind], j = i * 2;
    if (!F || !T) return false;
    const has = this.rows[j] >= 0 || this.rows[j + 1] >= 0, dx = camPos.x - v.x, dz = camPos.z - v.z;
    if (!F.ready || !inside || !v.mesh.visible || v.fade > 0.4 || dx * dx + dz * dz > (has ? FAR * FAR : NEAR * NEAR)) { if (has) this.leave(v); this.ease[i] = parked ? 1 : 0; return false; }
    for (let s = 0; s < 2; s++) if (this.rows[j + s] < 0) {
      this.rows[j + s] = F.wear(crewLook(role, seed + s * 0.618, -1, F.rows));
      if (this.rows[j + s] < 0) { this.leave(v); return false; } // everybody is taken
    }
    // hands off the wheel once it stands, so that whoever gets out goes on from here
    this._y = v.body.elements[13]; const k0 = this.ease[i] = clamp(this.ease[i] + (parked ? dt : -dt) / 0.55, 0, 1), k = k0 * k0 * (3 - 2 * k0), e = v.body.elements, f = this._f, P = this._p, Q = this._q, soft = Math.min(1, dt * 4);
    this.lean[i] += (clamp(v.v * v.yawRate * 0.016, -0.10, 0.10) - this.lean[i]) * soft; this.nod[i] += (clamp(-v.a * 0.013, -0.05, 0.08) - this.nod[i]) * soft;
    for (let s = 0; s < 2; s++) {
      const R = T[s], hip = v.spec.entry.doors[0].hip, g = s ? -1 : 1, t = time + seed * 7 + s * 11.3;
      let x = g * hip[0], y = hip[1], z = hip[2];
      for (let n = 0; n < 20; n++) P[n] = R[n];
      P[SR] += this.lean[i]; P[SB] += this.nod[i] + 0.006 * Math.sin(t * 1.5); P[HP] -= this.nod[i] * 0.8;
      P[HY] = (s ? 0.30 * Math.sin(t * 0.31) * Math.sin(t * 0.13) : 0.10 * Math.sin(t * 0.43)) + clamp(v.steer * 0.5, -0.35, 0.35);
      if (!s) { const a = clamp(v.steer * 0.35, -0.22, 0.22); P[LR] += a; P[RR] -= a; }
      if (k > 0) {
        const w = boardWay(v.kind, s);
        if (w) { boardAt(w, v.body, v.yaw, s, 0, 1, this._flat, Q, this._o); for (let n = 0; n < 20; n++) P[n] = mix(P[n], n === SY ? 0 : Q[n], k); x = mix(x, g * w.V[0], k); y = mix(y, w.V[1], k); z = mix(z, w.V[2], k); }
      }
      for (let n = 0; n < 3; n++) {
        f[n] = e[n]; f[3 + n] = f[15 + n] = e[4 + n]; f[6 + n] = e[8 + n];
        f[9 + n] = e[n] * x + e[4 + n] * y + e[8 + n] * z + e[12 + n]; f[21 + n] = e[4 + n] * v.spec.entry.doors[0].floor.y + e[12 + n];
      }
      const hands = s || k > 0.35 ? HANDS.LOOSE : HANDS.GRIP;
      F.pose(this.rows[j + s], f, 0, 12, P, hands, hands, s ? 0.3 * Math.sin(t * 0.31) : 0, 0, dt);
    }
    F.boneTex.needsUpdate = F.mesh.visible = true; // the crowd has finished with them for this frame already
    return true;
  }

  /** Somebody beside whoever is taken along, on the rear seat behind this door (2 left, 3 right). v null: nobody any more. */
  guest(v, door = 2, role = "MEDIC", seed = 0.4) {
    const g = this.extra ??= { v: null, door: 2, look: null, row: -1 };
    if (g.v === v && g.door === door) return;
    if (g.row >= 0) this.cast?.figures?.drop(g.row, false);
    g.row = -1; g.v = v; g.door = door; g.role = role; g.seed = seed;
  }
  back(v, camPos, dt) {
    const g = this.extra, F = this.cast?.figures; if (!g || g.v !== v || !F?.ready) return;
    const dx = camPos.x - v.x, dz = camPos.z - v.z;
    if (!v.state || v.fade > 0.4 || dx * dx + dz * dz > FAR * FAR) { if (g.row >= 0) F.drop(g.row, false); g.row = -1; return; }
    if (g.row < 0) g.row = F.wear(crewLook(g.role, g.seed, -1, F.rows));
    const w = boardWay(v.kind, g.door), hip = v.spec.entry.doors[1]?.hip; if (g.row < 0 || !w || !hip) return;
    this._y = v.body.elements[13]; const e = v.body.elements, f = this._f, P = this._p, s = g.door & 1 ? -1 : 1, x = s * w.V[0], y = w.V[1], z = w.V[2], fl = v.spec.entry.doors[1].floor.y;
    boardAt(w, v.body, v.yaw, g.door, 0, 1, this._flat, P, this._o); P[HY] = -s * (0.45 + 0.2 * Math.sin((this.t = (this.t || 0) + dt) * 0.4)); P[SR] += clamp(v.v * v.yawRate * 0.016, -0.10, 0.10); // he looks at the one beside him
    for (let n = 0; n < 3; n++) { f[n] = e[n]; f[3 + n] = f[15 + n] = e[4 + n]; f[6 + n] = e[8 + n]; f[9 + n] = e[n] * x + e[4 + n] * y + e[8 + n] * z + e[12 + n]; f[21 + n] = e[4 + n] * fl + e[12 + n]; }
    F.pose(g.row, f, 0, 12, P, HANDS.LOOSE, HANDS.LOOSE, 0, 0, dt); F.boneTex.needsUpdate = F.mesh.visible = true;
  }

  leave(v) { for (let s = 0; s < 2; s++) this._drop(v.index * 2 + s); }
  clear() { this.guest(null); for (let i = 0; i < this.rows.length; i++) this._drop(i); this.ease.fill(0); }
  _drop(i) { if (this.rows[i] >= 0) this.cast?.figures?.drop(this.rows[i], false); this.rows[i] = -1; }

  /** Whoever gets out by this door is the one who sat beside it. */
  give(v, door, h) {
    const a = this.cast?._castOf?.(h), i = v.index * 2 + door;
    if (door > 1 || !a || a.fig >= 0 || !(this.rows[i] >= 0)) return;
    a.fig = this.rows[i]; a.figT = this.cast._time ?? 0; a.simple = false; this.rows[i] = -1;
    this.cast._simple?.(a, false);
  }
  take(v, door, h) {
    const a = this.cast?._castOf?.(h), i = v.index * 2 + door;
    if (door > 1 || !a || !(a.fig >= 0) || this.rows[i] >= 0) return;
    this.rows[i] = a.fig; a.fig = -1;
  }
}
