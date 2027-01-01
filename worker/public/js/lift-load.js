/**
 * lift-load.js: a racing car on one strap. The hook hangs from the tip of the boom, the strap goes from the hook through the slot of the roll
 * hoop and back up, the car is a stiff body with weight and inertia under it: it comes up at one end first, as its centre of mass wants, it
 * turns, swings and is set down on four wheels. People pull at it by ropes or hold it, with no more force than people have.
 *
 * Pure arithmetic in metres, kilograms and seconds with a step of its own (1/240 s), whatever the picture rate. Nothing is allocated after
 * construction and nothing reaches the driving kernel. Axes of the car: +x its left, +y up, +z ahead; its origin 0.31 m over the road.
 *
 *   const L = new LiftedLoad()
 *   L.begin(x, y, z, qx, qy, qz, qw, flags, tx, ty, tz)    the car's origin as it lies, the parts it has lost, the tip of the boom
 *   L.floor = (x, z) => height                             asked once a frame for every wheel and corner
 *   L.hold(k, on, ax, ay, az, rope)                        helper k has a rope (rope true: he can only pull) or his hands at this point of the car
 *   L.step(dt, tx, ty, tz)                                 the tip has moved there
 *   L.sling(points, height)                                three straps instead of the one through the hoop: points of the car, the hook so far over its centre of mass
 *   L.p, L.q the origin and the attitude; L.hook; L.tension [N]; L.weightOnWheels 0..1; L.help[k].f what helper k pulls [N]
 */
export const STEP = 1 / 240, G = 9.81;
export const MASS = 690;                                   // kg: 770 with a driver in it, less him
export const COM = [0, 0.02, -0.30];                       // centre of mass of the empty car
export const SLOT = [0.135, 0.69, -0.46];                  // where the strap leaves the hoop, on its left; mirrored on its right
export const STRAP = 2.6, LINE = 0.36;                     // length of the strap from eye to eye, and of the ropes above the hook [m]
export const PULL = 250;                                   // N: what one of them can pull or push for more than a moment
const HUB = [0.84, 0.03, 1.30], RADIUS = 0.34, K_STRAP = 9e4, C_STRAP = 1100, K_LINE = 1.1e5, C_LINE = 900, HOOK = 30;
const K_WHEEL = 5.5e4, C_WHEEL = 3200, K_BODY = 9e4, C_BODY = 2600, GRIP = 0.65, KP = 700, KD = 900, BIAS = 110;
export const TWIST = 70;                                   // Nm for a radian: how much the ropes above the hook turn the car back
const RADII = [1.12, 1.15, 0.50];                          // of gyration: about the axis across it, the upright one, the one along it [m]
/** What the parts weigh that a crash takes away, by the bit of destruction.js: [kg, x, y, z]. */
const PARTS = { 0: [3, 0.5, -0.05, 2.1], 1: [3, -0.5, -0.05, 2.1], 2: [11, 0, 0.05, 1.9], 3: [13, 0, 0.4, -1.8], 4: [16, 0.55, 0.1, 0.1], 5: [16, -0.55, 0.1, 0.1], 8: [9, 0, 0.45, -0.8], 9: [7, 0, -0.08, -1.5], 10: [21, -0.84, 0.03, 1.3], 11: [21, 0.84, 0.03, 1.3], 12: [26, -0.84, 0.03, -1.3], 13: [26, 0.84, 0.03, -1.3] };
const WHEEL_BIT = [11, 10, 13, 12];                        // left and right in front, left and right behind
const CORNERS = [[0, -0.10, 2.34], [0.80, -0.13, 2.10], [-0.80, -0.13, 2.10], [0.42, -0.175, 0.90], [-0.42, -0.175, 0.90], [0.55, -0.175, -0.92], [-0.55, -0.175, -0.92], [0, -0.12, -1.75]];
const CORNER_BIT = [2, 0, 1, -1, -1, -1, -1, 9], NP = 4 + CORNERS.length;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class LiftedLoad {
  constructor() {
    this.p = new Float64Array(3); this.q = new Float64Array([0, 0, 0, 1]); this.c = new Float64Array(3); this.v = new Float64Array(3); this.w = new Float64Array(3); // origin, attitude, centre of mass, its speed, turning in the car's own axes
    this.hook = new Float64Array(3); this.hv = new Float64Array(3); this.tip = new Float64Array(3); this.tv = new Float64Array(3); this.com = new Float64Array(3);
    this.R = new Float64Array(9); this.F = new Float64Array(3); this.M = new Float64Array(3); this.a = new Float64Array(3); this.b = new Float64Array(3);
    this.high = new Float64Array(NP); this.rest = new Float64Array(NP); this.share = new Float64Array(NP); this.on = new Uint8Array(NP); this.load = new Float64Array(4);
    this.help = Array.from({ length: 4 }, () => ({ on: false, rope: true, ax: 0, ay: 0, az: 0, hx: 0, hy: 0, hz: 0, tx: 0, ty: 0, tz: 0, max: PULL, f: 0 }));
    this.floor = () => 0; this.trim = 0; /* m: fuel left in the tank and ballast move the centre of mass: some cars hang nose down, some level, some tail down */ this.strap = STRAP; this.mass = MASS; this.t = 0; this.left = 0; this.live = false; this.tension = 0; this.weightOnWheels = 1; this.most = 0; this.air = 0; this.turnTo = NaN; this.twist = 0; this.stiff = TWIST; this.legs = 0; this.leg = new Float64Array(12);
  }
  /** Points: x, y, z of every one, in the car. The straps are as long as it takes for the car to hang level. */
  sling(points, height) {
    const m = this.com, l = this.leg; this.legs = points.length / 3; for (let i = 0; i < this.legs; i++) { const x = l[i * 4] = points[i * 3], y = l[i * 4 + 1] = points[i * 3 + 1], z = l[i * 4 + 2] = points[i * 3 + 2]; l[i * 4 + 3] = Math.sqrt((x - m[0]) ** 2 + (y - height) ** 2 + (z - m[2]) ** 2); }
  }
  _turn() { const [x, y, z, w] = this.q, R = this.R; R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - w * z); R[2] = 2 * (x * z + w * y); R[3] = 2 * (x * y + w * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - w * x); R[6] = 2 * (x * z - w * y); R[7] = 2 * (y * z + w * x); R[8] = 1 - 2 * (x * x + y * y); }
  /** A point of the car in the world: into `o`. */
  world(x, y, z, o) { const R = this.R, c = this.c, m = this.com; x -= m[0]; y -= m[1]; z -= m[2]; o[0] = c[0] + R[0] * x + R[1] * y + R[2] * z; o[1] = c[1] + R[3] * x + R[4] * y + R[5] * z; o[2] = c[2] + R[6] * x + R[7] * y + R[8] * z; return o; }
  _origin() { const R = this.R, m = this.com, c = this.c, p = this.p; for (let i = 0; i < 3; i++) p[i] = c[i] - R[i * 3] * m[0] - R[i * 3 + 1] * m[1] - R[i * 3 + 2] * m[2]; }

  begin(x, y, z, qx, qy, qz, qw, flags, tx, ty, tz) {
    let m = MASS, mx = COM[0] * m, my = COM[1] * m, mz = (COM[2] + this.trim) * m;
    for (const k in PARTS) if (flags & 1 << k) { const [n, a, b, c] = PARTS[k]; m -= n; mx -= n * a; my -= n * b; mz -= n * c; }
    this.mass = m; this.com[0] = mx / m; this.com[1] = my / m; this.com[2] = mz / m; this.flags = flags;
    this.q[0] = qx; this.q[1] = qy; this.q[2] = qz; this.q[3] = qw; this._turn();
    const R = this.R, C = this.com, c = this.c; c[0] = x + R[0] * C[0] + R[1] * C[1] + R[2] * C[2]; c[1] = y + R[3] * C[0] + R[4] * C[1] + R[5] * C[2]; c[2] = z + R[6] * C[0] + R[7] * C[1] + R[8] * C[2];
    this.v.fill(0); this.w.fill(0); this.hv.fill(0); this.tv.fill(0); this.tip[0] = tx; this.tip[1] = ty; this.tip[2] = tz; this.hook[0] = tx; this.hook[1] = ty - LINE; this.hook[2] = tz;
    for (const h of this.help) { h.on = false; h.f = 0; }
    this.t = this.left = this.tension = this.most = this.air = this.twist = 0; this.stiff = TWIST; this.turnTo = NaN; this.legs = 0; this.live = true; this._floors();
    // it lies as it lies: whatever touches the ground now carries its share, and gives way from there
    let n = 0; for (let i = 0; i < NP; i++) { this.on[i] = this._has(i) ? 1 : 0; const d = this._depth(i); this.share[i] = this.on[i] && d > -0.03 ? 1 : 0; this.rest[i] = this.share[i] ? d : 0; if (i < 4) n += this.share[i]; }
    if (n > 2) for (let i = 4; i < NP; i++) { this.share[i] = 0; this.rest[i] = Math.max(0, this.rest[i]); } else for (let i = 4; i < NP; i++) n += this.share[i];
    for (let i = 0; i < NP; i++) this.share[i] = this.share[i] && n ? m * G / n : 0;
    this._origin(); return this;
  }
  _has(i) { const b = i < 4 ? WHEEL_BIT[i] : CORNER_BIT[i - 4]; return b < 0 || !(this.flags & 1 << b); }
  _at(i, o) { if (i > 3) return this.world(CORNERS[i - 4][0], CORNERS[i - 4][1], CORNERS[i - 4][2], o); this.world(i & 1 ? -HUB[0] : HUB[0], HUB[1], i < 2 ? HUB[2] : -HUB[2], o); o[1] -= RADIUS; return o; }
  _depth(i) { return this.high[i] - this._at(i, this.a)[1]; }
  _floors() { for (let i = 0; i < NP; i++) { const o = this._at(i, this.a), h = this.floor(o[0], o[2]); this.high[i] = h === h ? h : -1e3; } }
  /** Off the ground the wheels hang free: where it comes down next they carry as wheels do. */
  _fresh() { for (let i = 0; i < NP; i++) { this.rest[i] = 0; this.share[i] = i < 4 ? this.mass * G / 4 : 0; } }

  hold(k, on, ax = 0, ay = 0, az = 0, rope = true, max = PULL) { const h = this.help[k]; h.on = on; h.rope = rope; h.ax = ax; h.ay = ay; h.az = az; h.max = max; if (!on) h.f = 0; return h; }

  step(dt, tx, ty, tz) {
    if (!this.live) return;
    this.left = Math.min(0.1, this.left + dt); const n = Math.floor(this.left / STEP + 1e-6); if (!n) return;
    this.left -= n * STEP; this._floors(); const T = this.tip, vx = (tx - T[0]) / (n * STEP), vy = (ty - T[1]) / (n * STEP), vz = (tz - T[2]) / (n * STEP);
    if (vx * vx + vy * vy + vz * vz > 100) { for (let i = 0; i < 3; i++) { const d = (i === 0 ? tx : i === 1 ? ty : tz) - T[i]; T[i] += d; this.hook[i] += d; this.c[i] += d; } this.tv.fill(0); } // the picture was cut: everything has moved with it
    else { this.tv[0] = vx; this.tv[1] = vy; this.tv[2] = vz; }
    this.most = 0; { const d = this.turnTo - this.yaw; this.twist = d === d ? clamp(this.stiff * Math.atan2(Math.sin(d), Math.cos(d)), -0.7 * this.stiff, 0.7 * this.stiff) : 0; } // two ropes side by side from the tip to the hook: they want to hang untwisted, but not by much
    for (let i = 0; i < n; i++) { T[0] += this.tv[0] * STEP; T[1] += this.tv[1] * STEP; T[2] += this.tv[2] * STEP; this._sub(STEP); }
    this._origin();
  }
  /** A force at a point of the world. */
  _push(px, py, pz, fx, fy, fz) { const F = this.F, M = this.M, c = this.c; px -= c[0]; py -= c[1]; pz -= c[2]; F[0] += fx; F[1] += fy; F[2] += fz; M[0] += py * fz - pz * fy; M[1] += pz * fx - px * fz; M[2] += px * fy - py * fx; }
  /** Speed of that point: into b. */
  _speed(px, py, pz) { const R = this.R, w = this.w, v = this.v, c = this.c, b = this.b, wx = R[0] * w[0] + R[1] * w[1] + R[2] * w[2], wy = R[3] * w[0] + R[4] * w[1] + R[5] * w[2], wz = R[6] * w[0] + R[7] * w[1] + R[8] * w[2]; px -= c[0]; py -= c[1]; pz -= c[2]; b[0] = v[0] + wy * pz - wz * py; b[1] = v[1] + wz * px - wx * pz; b[2] = v[2] + wx * py - wy * px; return b; }

  _sub(h) {
    const F = this.F, M = this.M, H = this.hook, hv = this.hv, a = this.a, m = this.mass; F[0] = F[2] = 0; F[1] = -m * G; M.fill(0);
    let hx = 0, hy = -HOOK * G, hz = 0;
    { // the ropes above the hook
      const dx = this.tip[0] - H[0], dy = this.tip[1] - H[1], dz = this.tip[2] - H[2], l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6, r = ((this.tv[0] - hv[0]) * dx + (this.tv[1] - hv[1]) * dy + (this.tv[2] - hv[2]) * dz) / l;
      const f = l > LINE ? Math.max(0, K_LINE * (l - LINE) + C_LINE * r) : 0; hx += f * dx / l; hy += f * dy / l; hz += f * dz / l;
      const k = 14; hx -= k * (hv[0] - this.tv[0]); hy -= k * (hv[1] - this.tv[1]); hz -= k * (hv[2] - this.tv[2]); // a hook with nothing on it comes to rest as well
    }
    if (this.legs) { // every strap for itself
      this.tension = 0; const l = this.leg; for (let i = 0; i < this.legs * 4; i += 4) {
        this.world(l[i], l[i + 1], l[i + 2], a); const px = a[0], py = a[1], pz = a[2]; let dx = H[0] - px, dy = H[1] - py, dz = H[2] - pz; const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6, out = d - l[i + 3]; if (out <= 0) continue; dx /= d; dy /= d; dz /= d;
        const q = this._speed(px, py, pz), T = Math.max(0, K_STRAP * out + C_STRAP * ((hv[0] - q[0]) * dx + (hv[1] - q[1]) * dy + (hv[2] - q[2]) * dz)); if (T > this.tension) this.tension = T; if (T > this.most) this.most = T;
        this._push(px, py, pz, T * dx, T * dy, T * dz); hx -= T * dx; hy -= T * dy; hz -= T * dz;
      }
    } else { // the strap runs through the slot: the same pull in both halves
      this.world(SLOT[0], SLOT[1], SLOT[2], a); const lx = a[0], ly = a[1], lz = a[2]; this.world(-SLOT[0], SLOT[1], SLOT[2], a); const rx = a[0], ry = a[1], rz = a[2];
      let ax = H[0] - lx, ay = H[1] - ly, az = H[2] - lz, bx = H[0] - rx, by = H[1] - ry, bz = H[2] - rz; const l1 = Math.sqrt(ax * ax + ay * ay + az * az) || 1e-6, l2 = Math.sqrt(bx * bx + by * by + bz * bz) || 1e-6, out = l1 + l2 + 2 * SLOT[0] - this.strap;
      this.tension = 0;
      if (out > 0) {
        ax /= l1; ay /= l1; az /= l1; bx /= l2; by /= l2; bz /= l2;
        let q = this._speed(lx, ly, lz), rate = (hv[0] - q[0]) * ax + (hv[1] - q[1]) * ay + (hv[2] - q[2]) * az; q = this._speed(rx, ry, rz); rate += (hv[0] - q[0]) * bx + (hv[1] - q[1]) * by + (hv[2] - q[2]) * bz;
        const T = this.tension = Math.max(0, K_STRAP * out + C_STRAP * rate); if (T > this.most) this.most = T;
        // woven cloth grips the edge of the slot: the half on the side it leans to carries a little more
        const e = clamp((l1 - l2) * 3, -0.25, 0.25), t1 = T * (1 + e), t2 = T * (1 - e);
        this._push(lx, ly, lz, t1 * ax, t1 * ay, t1 * az); this._push(rx, ry, rz, t2 * bx, t2 * by, t2 * bz); hx -= t1 * ax + t2 * bx; hy -= t1 * ay + t2 * by; hz -= t1 * az + t2 * bz;
      }
    }
    let on = 0;
    for (let i = 0; i < NP; i++) { // the ground, or the deck
      if (!this.on[i]) continue;
      const o = this._at(i, a), d = this.high[i] - o[1] - this.rest[i], wheel = i < 4, s = this.share[i]; let f = 0;
      if (this.high[i] - o[1] > -0.12 - Math.max(0, -this.rest[i])) { const px = o[0], py = o[1], pz = o[2], q = this._speed(px, py, pz); f = Math.max(0, s + (wheel ? K_WHEEL : K_BODY) * d - (wheel ? C_WHEEL : C_BODY) * q[1] * (s + d * K_WHEEL > 0 ? 1 : 0)); if (f > 0) { const v = Math.sqrt(q[0] * q[0] + q[2] * q[2]), g = Math.min(GRIP * f / Math.max(v, 0.02), 5000); this._push(px, py, pz, -q[0] * g, f, -q[2] * g); } }
      if (wheel) this.load[i] = f; on += f;
    }
    this.weightOnWheels = Math.min(1, on / (m * G)); if (on <= 0) { if ((this.air += h) > 0.15 && this.air - h <= 0.15) this._fresh(); } else if (this.air < 0.15) this.air = 0;
    for (let k = 0; k < 4; k++) { // people
      const o = this.help[k]; if (!o.on) continue;
      this.world(o.ax, o.ay, o.az, a); const px = a[0], py = a[1], pz = a[2], q = this._speed(px, py, pz); let fx, fy, fz; q[0] -= this.tv[0]; q[1] -= this.tv[1]; q[2] -= this.tv[2]; // they walk with the boom: what they hold back is only what the car does beyond that
      if (o.rope) { let ux = o.hx - px, uy = o.hy - py, uz = o.hz - pz; const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1; ux /= l; uy /= l; uz /= l; const f = clamp((this.help[0].on && this.help[1].on ? BIAS : 15) /* one alone who hangs on his rope would only turn it round */ + KP * ((o.tx - px) * ux + (o.ty - py) * uy * 0.3 + (o.tz - pz) * uz) - KD * (q[0] * ux + q[1] * uy + q[2] * uz), 0, o.max); fx = f * ux; fy = f * uy; fz = f * uz; }
      else { fx = KP * (o.tx - px) - KD * q[0]; fy = o.ty === o.ty ? 0.5 * KP * (o.ty - py) - 0.5 * KD * q[1] : -40 * q[1]; fz = KP * (o.tz - pz) - KD * q[2]; const l = Math.sqrt(fx * fx + fy * fy + fz * fz); if (l > o.max) { const s = o.max / l; fx *= s; fy *= s; fz *= s; } }
      this._push(px, py, pz, fx, fy, fz); const f = Math.sqrt(fx * fx + fy * fy + fz * fz); o.f += (f - o.f) * Math.min(1, h * 12);
    }
    // on it goes
    const R = this.R, w = this.w, v = this.v, c = this.c, q = this.q, I0 = m * RADII[0] ** 2, I1 = m * RADII[1] ** 2, I2 = m * RADII[2] ** 2, dr = 1 - 0.04 * h;
    const t0 = R[0] * M[0] + R[3] * M[1] + R[6] * M[2], t1 = R[1] * M[0] + R[4] * M[1] + R[7] * M[2] + this.twist - (this.turnTo === this.turnTo ? 0.8 * this.stiff + 20 : 30) * w[1], t2 = R[2] * M[0] + R[5] * M[1] + R[8] * M[2] - 25 * w[2]; // the swivel of the hook and the cloth in the slot rub a little
    for (let i = 0; i < 3; i++) { v[i] = v[i] * dr + F[i] / m * h; c[i] += v[i] * h; }
    const w0 = w[0] + (t0 - 20 * w[0] - (I2 - I1) * w[1] * w[2]) / I0 * h, w1 = w[1] + (t1 - (I0 - I2) * w[2] * w[0]) / I1 * h, w2 = w[2] + (t2 - (I1 - I0) * w[0] * w[1]) / I2 * h; w[0] = w0; w[1] = w1; w[2] = w2;
    const x = q[0], y = q[1], z = q[2], s = q[3], k = h / 2; q[0] = x + k * (s * w0 + y * w2 - z * w1); q[1] = y + k * (s * w1 + z * w0 - x * w2); q[2] = z + k * (s * w2 + x * w1 - y * w0); q[3] = s - k * (x * w0 + y * w1 + z * w2);
    const l = 1 / Math.sqrt(q[0] ** 2 + q[1] ** 2 + q[2] ** 2 + q[3] ** 2); q[0] *= l; q[1] *= l; q[2] *= l; q[3] *= l; this._turn();
    hv[0] += hx / HOOK * h; hv[1] += hy / HOOK * h; hv[2] += hz / HOOK * h; H[0] += hv[0] * h; H[1] += hv[1] * h; H[2] += hv[2] * h; this.t += h;
  }

  /** Which way the nose points, and how far it hangs down (+) or up [rad]. */
  get yaw() { return Math.atan2(this.R[2], this.R[8]); }
  get dip() { return -Math.asin(clamp(this.R[5], -1, 1)); }
  /** The lowest part of it over the floor below. */
  get clear() { let d = 9; for (let i = 0; i < NP; i++) if (this.on[i]) d = Math.min(d, -this._depth(i)); return d; }
  get speed() { return Math.sqrt(this.v[0] ** 2 + this.v[1] ** 2 + this.v[2] ** 2); }
}
