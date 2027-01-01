/**
 * lift-rope.js: a strap or a rope as a chain of points with length, weight, stiffness and damping. Both ends can be held, by a hand, a hook or
 * the slot of a roll hoop; what is between them hangs, lies on the ground, or is pulled straight. Pure arithmetic, a step of its own (1/240 s).
 *
 *   const r = new Rope(points, stiff)      stiff 0..1: how much it resists a sharp bend (woven strap 0.35, thin rope 0.08). r.round 0..1: no corner is
 *                                          sharper than this (two pieces in line: 1), r.drag: how soon it hangs still, r.quick: nothing of it is faster [m/s]
 *   Rope.smooth(p, n, k, out)              the same way with k pieces for every one, round where the points make a corner: for drawing
 *   r.lay(x0, y0, z0, x1, y1, z1, length)  a new start, hanging between the two
 *   r.pin(0 | 1, on, x, y, z)              the first and the last point
 *   r.length = metres                      may change while it runs through a slot or a hand
 *   r.under(k, nx, ny, nz, d)              what point k must stay on the outer side of: asked once a frame by whoever knows the things round it
 *   r.step(dt)                             r.p: x, y, z of every point
 */
const STEP = 1 / 240, G = 9.81, PASSES = 7;

export class Rope {
  constructor(n, stiff = 0.2) {
    this.n = n; this.stiff = stiff; this.p = new Float64Array(n * 3); this.o = new Float64Array(n * 3); this.plane = new Float64Array(n * 4);
    this.ends = new Float64Array(6); this.from = new Float64Array(6); this.held = [false, false]; this.length = 1; this.left = 0; this.drag = 1.6; this.round = 0; this.quick = 6; this.slack = true;
  }
  lay(x0, y0, z0, x1, y1, z1, length = this.length) {
    const p = this.p, n = this.n, d = Math.hypot(x1 - x0, y1 - y0, z1 - z0), sag = Math.sqrt(Math.max(0, length * length - d * d)) * 0.45; this.length = length; this.left = 0;
    for (let i = 0; i < n; i++) { const t = i / (n - 1), k = i * 3; p[k] = x0 + (x1 - x0) * t; p[k + 1] = y0 + (y1 - y0) * t - sag * 4 * t * (1 - t); p[k + 2] = z0 + (z1 - z0) * t; }
    this.o.set(p); this.pin(0, true, x0, y0, z0); this.pin(1, true, x1, y1, z1); this.from.set(this.ends); this.free(); return this;
  }
  free() { this.plane.fill(0); for (let i = 0; i < this.n; i++) this.plane[i * 4 + 3] = -1e6; }
  under(k, nx, ny, nz, d) { const o = k * 4, q = this.plane; q[o] = nx; q[o + 1] = ny; q[o + 2] = nz; q[o + 3] = d; }
  pin(end, on, x = 0, y = 0, z = 0) { const e = end * 3; if (on && !this.held[end]) { const k = end ? (this.n - 1) * 3 : 0; this.from[e] = this.p[k]; this.from[e + 1] = this.p[k + 1]; this.from[e + 2] = this.p[k + 2]; } this.held[end] = on; if (on) { this.ends[e] = x; this.ends[e + 1] = y; this.ends[e + 2] = z; } }

  step(dt) {
    this.left = Math.min(0.1, this.left + dt); const m = Math.floor(this.left / STEP + 1e-6); if (!m) return this; this.left -= m * STEP;
    for (let s = 1; s <= m; s++) this._sub(s / m); this.from.set(this.ends); return this;
  }
  _sub(u) {
    const p = this.p, o = this.o, n = this.n, E = this.ends, A = this.from, q = this.plane, seg = this.length / (n - 1), keep = 1 - this.drag * STEP, fall = G * STEP * STEP, last = (n - 1) * 3, h0 = this.held[0], h1 = this.held[1];
    for (let k = 0; k < p.length; k += 3) { const x = p[k], y = p[k + 1], z = p[k + 2]; p[k] += (x - o[k]) * keep; p[k + 1] += (y - o[k + 1]) * keep - fall; p[k + 2] += (z - o[k + 2]) * keep; o[k] = x; o[k + 1] = y; o[k + 2] = z; }
    const hold = () => { if (h0) for (let j = 0; j < 3; j++) p[j] = A[j] + (E[j] - A[j]) * u; if (h1) for (let j = 0; j < 3; j++) p[last + j] = A[3 + j] + (E[3 + j] - A[3 + j]) * u; };
    hold();
    for (let pass = 0; pass < PASSES; pass++) {
      const back = pass & 1;
      for (let j = 0; j < n - 1; j++) { // no longer than it is; a strap can be shorter, it folds
        const i = back ? n - 2 - j : j, a = i * 3, b = a + 3, dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9; if (l < seg * 0.96) continue;
        const wa = i === 0 && h0 ? 0 : 1, wb = i === n - 2 && h1 ? 0 : 1, w = wa + wb; if (!w) continue; const f = (l - seg) / l / w; if (f <= 0 && l > seg * 0.999) continue;
        p[a] += dx * f * wa; p[a + 1] += dy * f * wa; p[a + 2] += dz * f * wa; p[b] -= dx * f * wb; p[b + 1] -= dy * f * wb; p[b + 2] -= dz * f * wb;
      }
      if (this.round && pass < PASSES - 1) { const far = 2 * seg * this.round; for (let i = 1; i < n - 1; i++) { // the two neighbours of a point stay apart: a sling does not fold like paper
        const a = i * 3 - 3, b = a + 6, dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz); if (l >= far) continue;
        const wa = i === 1 && h0 ? 0 : 1, wb = i === n - 2 && h1 ? 0 : 1, w = wa + wb; if (!w) continue; const f = (far - l) / w * 0.5; let ux = dx / l, uy = dy / l, uz = dz / l; if (!(l > 1e-4)) { ux = 1; uy = uz = 0; }
        p[a] -= ux * f * wa; p[a + 1] -= uy * f * wa; p[a + 2] -= uz * f * wa; p[b] += ux * f * wb; p[b + 1] += uy * f * wb; p[b + 2] += uz * f * wb;
      } }
      if (this.stiff && pass === 1) for (let i = 1; i < n - 1; i++) { const a = i * 3 - 3, c = i * 3, b = c + 3, k = this.stiff * 0.12; for (let j = 0; j < 3; j++) { const d = (p[a + j] + p[b + j]) / 2 - p[c + j]; p[c + j] += d * k; if (i > 1 || !h0) p[a + j] -= d * k * 0.5; if (i < n - 2 || !h1) p[b + j] -= d * k * 0.5; } }
      if (pass > 2) for (let i = 0; i < n; i++) { // out of the ground, the car, the one who holds it; and what rubs there stays where it is
        const a = i * 4, k = i * 3, d = q[a] * p[k] + q[a + 1] * p[k + 1] + q[a + 2] * p[k + 2] - q[a + 3]; if (d >= 0) continue;
        p[k] -= q[a] * d; p[k + 1] -= q[a + 1] * d; p[k + 2] -= q[a + 2] * d; if (pass === PASSES - 1) { const r = 0.10; for (let j = 0; j < 3; j++) o[k + j] += (p[k + j] - o[k + j]) * r; }
      }
      hold();
    }
    const top = this.quick * STEP; for (let k = 0; k < p.length; k++) { const d = p[k] - o[k]; if (d > top) o[k] = p[k] - top; else if (d < -top) o[k] = p[k] + top; } // nothing of it is quicker than a hand
  }
  static smooth(p, n, k, out) {
    let w = 0;
    for (let i = 0; i < n - 1; i++) {
      const a = Math.max(0, i - 1) * 3, b = i * 3, c = b + 3, d = Math.min(n - 1, i + 2) * 3;
      for (let m = 0; m < k; m++) { const t = m / k, t2 = t * t, t3 = t2 * t, A = (-t3 + 2 * t2 - t) / 2, B = (3 * t3 - 5 * t2 + 2) / 2, C = (-3 * t3 + 4 * t2 + t) / 2, D = (t3 - t2) / 2; for (let j = 0; j < 3; j++) out[w++] = A * p[a + j] + B * p[b + j] + C * p[c + j] + D * p[d + j]; }
    }
    for (let j = 0; j < 3; j++) out[w++] = p[(n - 1) * 3 + j];
    return (n - 1) * k + 1;
  }
  /** Metres between the ends: as long as the rope when it is taut. */
  get span() { const p = this.p, k = (this.n - 1) * 3; return Math.hypot(p[k] - p[0], p[k + 1] - p[1], p[k + 2] - p[2]); }
  /** How much longer it is drawn than it is: 1 when nothing is stretched. */
  get stretch() { let l = 0; const p = this.p; for (let k = 3; k < p.length; k += 3) l += Math.hypot(p[k] - p[k - 3], p[k + 1] - p[k - 2], p[k + 2] - p[k - 1]); return l / this.length; }
}
