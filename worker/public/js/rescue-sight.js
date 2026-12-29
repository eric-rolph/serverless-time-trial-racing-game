// A cheap foreground model for a set of shots from the same instant.
// The lens can see over a kneeling medic, while somebody leaning over
// the cockpit can cover the driver's face well away from their feet.
import { bodyCapsules } from "./crew-space.js";

export class IncidentSight {
  constructor() {
    this.points = [];
    this.count = 0;
    this.body = new Float64Array(16 * 7);
  }
  _add(x, y, z, r, dx = 0, dz = 0) {
    const a = this.points[this.count++] ??= {};
    a.x = x; a.y = y; a.z = z; a.r = r; a.dx = dx; a.dz = dz;
  }

  // Sample once per visibility check, never once per candidate ray.
  sample(S, x, z, rivals = null, player = null) {
    this.count = 0;
    const A = S.at, R = S.rescue, C = this.body;
    for (const p of S.people) if (p.actor && p.used && p.shown && !p.behind) {
      bodyCapsules(p.P, p.x, p.y, p.z, p.yaw, p.scale, C, p.balance);
      let dx = 0, dz = 0;
      if (S.shot?.end && p.wayN > p.wayI) {
        const X = (p.way[2 * p.wayN - 2] - p.x) * A.side, Z = p.way[2 * p.wayN - 1] - p.z;
        dx = A.c * X + A.s * Z; dz = -A.s * X + A.c * Z;
      }
      for (let i = 0; i < 10; i++) {
        const o = i * 7, X = (C[o] + C[o + 3]) * .5 * A.side, Z = (C[o + 2] + C[o + 5]) * .5;
        const r = i === 0 ? .155 : i < 4 ? .205 : i === 6 || i === 9 ? .052 : .093;
        const px = A.ox + A.c * X + A.s * Z, py = A.oy + (C[o + 1] + C[o + 4]) * .5;
        const pz = A.oz - A.s * X + A.c * Z;
        this._add(px, py, pz, r * p.scale, dx, dz);
        if (i === (A.side > 0 ? 9 : 6)) {
          // The bag and extinguisher hang below the right hand, even
          // when the team works from the mirrored side of the car.
          if (p.holds === "BAG") this._add(px, py - .27, pz, .19, dx, dz);
          if (p.holds === "EXTINGUISHER") {
            this._add(px, py - .18, pz, .11, dx, dz);
            this._add(px, py - .39, pz, .11, dx, dz);
          }
        }
      }
    }
    for (const c of R.crew) if (c.phase >= 2 && c.phase <= 4) this._person(c.px, c.py, c.pz);
    for (const a of S.crowd._actors) {
      if (!a.active || a.taken || a.cast || a.ghost || !a.shown || (a.x - x) ** 2 + (a.z - z) ** 2 > 36 * 36) continue;
      this._person(a.x, a.y, a.z, a.scale);
    }
    // Live rescue gets world vectors. TV also has replay cars available
    // as meshes, including the player when a rival is the subject.
    if (player?.visible) this._car(player.position, x, z);
    const cars = rivals ?? R._rivals;
    if (cars) for (const car of cars) {
      if (!car || car.out || car.mesh?.visible === false) continue;
      this._car(car.mesh?.position ?? car.pos, x, z);
    }
  }
  // Only front views of a stationary subject need the whole approach.
  // A marshal can cross the driver's face and stop clear of it, even
  // when both ends of the route look safe. Follow turns around the nose.
  approaches(S) {
    for (const p of S.people) if (p.actor && p.used && p.shown && !p.behind) {
      let x = p.x, z = p.z;
      for (let k = p.wayI; k < p.wayN; k++) {
        const X = p.way[k * 2], Z = p.way[k * 2 + 1];
        const n = Math.min(16, Math.ceil(Math.hypot(X - x, Z - z) / .24));
        for (let i = 1; i <= n; i++) {
          const a = x + (X - x) * i / n, b = z + (Z - z) * i / n;
          const v = S.world(a, S.ground(a, b), b);
          this._person(v[0], v[1], v[2], p.scale);
        }
        x = X; z = Z;
      }
    }
  }

  _car(p, x, z) {
    if (!p) return;
    const X = p.x ?? p[0], Y = p.y ?? p[1], Z = p.z ?? p[2];
    const d = (X - x) ** 2 + (Z - z) ** 2;
    if (d > 2.5 && d < 36 * 36) this._add(X, Y + .25, Z, .9);
  }

  _person(x, y, z, s = 1) {
    this._add(x, y + 1.6 * s, z, .18 * s);
    this._add(x, y + 1.3 * s, z, .27 * s);
    this._add(x, y + .91 * s, z, .235 * s);
  }

  // Project the radius of the subject back onto each foreground object.
  // Tangencies cost a little. Covering the entire target costs one.
  cover(ax, ay, az, bx, by, bz, radius = .14, progress = 0) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, l = dx * dx + dy * dy + dz * dz || 1;
    let worst = 0;
    for (let i = 0; i < this.count; i++) {
      const p = this.points[i], x = p.x + p.dx * progress - ax, y = p.y - ay, z = p.z + p.dz * progress - az;
      const t = (x * dx + y * dy + z * dz) / l;
      if (t < 0 || t > .995) continue;
      const r = radius * t + .01, w = p.r + r, d = (x - dx * t) ** 2 + (y - dy * t) ** 2 + (z - dz * t) ** 2;
      if (d >= w * w) continue;
      worst = Math.max(worst, (w - Math.sqrt(d)) / (2 * r));
      if (worst >= 1) return 1;
    }
    return worst;
  }
}
