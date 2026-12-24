/**
 * camp-kit.js: the builder of race-day-world.js with better shapes. Boxes get rounded edges, tubes and wheels more sides, cloth its weave,
 * wood its boards; photo() lays a picture of the sheet on whatever comes next. Everything keeps its parts, so whoever breaks a camp breaks these.
 */
import { CELLS, SHEET } from "./camp-atlas.js";
import { CLOSE, CUT, FIRE, PHOTO, WORN } from "./camp-look.js";

const TAU = Math.PI * 2;
export const mix = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const noise = (n) => { const s = Math.sin(n * 91.7 + 47.3) * 24634.6345; return s - Math.floor(s); };
const fold = (v) => Math.abs((((v % 2) + 2) % 2) - 1); // there and back again: the sheet has no repeating cells
// Boards of the wood picture, top and bottom
const BOARDS = [[0.012, 0.172], [0.190, 0.366], [0.384, 0.552], [0.570, 0.742], [0.765, 0.985]];
const FACES = [[4, 7, 6, 5], [3, 2, 6, 7], [1, 0, 4, 5], [2, 1, 5, 6], [0, 3, 7, 4], [0, 1, 2, 3]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const flat = (a, b, c) => unit(cross(sub(b, a), sub(c, a)));
const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

export function kitOf(VenueKit, THREE, { K_SOLID = 0, K_CLOTH = 1 } = {}) {
  const q0 = new THREE.Quaternion(), e0 = new THREE.Euler(), v0 = new THREE.Vector3();
  return class CampKit extends VenueKit {
    constructor() { super(); this.seed = 1; this._skinV = [0, 0, 0]; }
    /** From here on the placement of now is the ground on which at() stands and to which home() returns. */
    ground() { this._root ??= this._m; return this; }
    at(...a) { super.at(...a); if (this._root) this._m.premultiply(this._root); return this; }
    home() { this._m = this._root || null; return this; }
    rnd() { this.seed = (this.seed * 16807 + 11) % 2147483647; return this.seed / 2147483647; }
    // ------------------------------------------------------------ surfaces
    paint(hex, rough = 0.7, metal = 0, o = {}) {
      super.paint(hex, rough, metal, o);
      this._cell = null; this._map = null; this._fit = null; this._board = false; this._mpc = 0;
      if (this._surf[3] === K_CLOTH && rough > 0.6) { // canvas
        this._surf[0] = 1; this._surf[3] = K_CLOTH | PHOTO | WORN; this._cell = CELLS.canvas; this._gain(1.12);
        this._map = (a) => [fold((a[0] + a[2] * 0.35) / 2.1), fold((a[2] * 0.9 - a[1] * 1.1) / 1.4)];
      } else if (this._surf[3] === K_SOLID && o.tint && rough >= 0.8) this.photo("canvas", { hex, tint: o.tint, worn: true, gain: 1.12, map: (a) => [fold((a[0] + a[2] * 0.35) / 1.1), fold((a[2] * 0.9 - a[1] * 1.1) / 0.75)] });
      else if (this._surf[3] === K_SOLID) this._surf[3] = WORN;
      return this;
    }
    _gain(g) { this._col = this._col.map((c) => c * g); }
    /** The same paint in shadow. */
    shade(f) { this._gain(f); return this; }
    /** Lines thinner than a pixel from afar: drawn close by only, or they crawl. */
    near() { this._surf[3] |= CLOSE; return this; }
    /** No dust on the next things: food, glass, what was put there a minute ago. */
    clean() { this._surf[3] &= ~WORN; return this; }
    /**
     * Next surfaces show a cell of the sheet. fit [s0, t0, s1, t1]: part of the cell; map(point, normal) -> [s, t]; metres: how much the
     * width of the cell stands for, so that big faces show more of it than small ones.
     */
    photo(name, { hex = 0xffffff, rough = 1, metal = 0, tint = 0, kind = K_SOLID, glow = 0, cut = false, worn = false, fire = false, fit = null, map = null, metres = 0, gain = 1 } = {}) {
      super.paint(hex, rough, metal, { tint, kind, glow });
      this._surf[3] = kind | PHOTO | (cut ? CUT : 0) | (worn ? WORN : 0) | (fire ? FIRE : 0);
      this._cell = CELLS[name]; this._map = map; this._fit = fit; this._mpc = metres; this._board = false;
      if (!this._cell) throw new Error("no picture " + name);
      if (gain !== 1) this._gain(gain);
      return this;
    }
    wood(hex = 0x9a7146, o = {}) { this.photo("wood", { hex, worn: true, gain: 2.1, ...o }); this._board = true; return this; }
    steel(hex = 0xd2d6da, o = {}) { return this.paint(hex, 0.34, 0.82, { tint: 0 }); }
    canvas(o = {}) { return this.photo("canvas", { metres: 1.6, gain: 1.1, map: (a) => [fold((a[0] + a[2] * 0.35) / 1.1), fold((a[2] * 0.9 - a[1] * 1.1) / 0.75)], ...o }); }
    /** Dirty black enamel, seen all round a barrel or a box of about a metre. */
    enamel(o = {}) { return this.photo("enamel", { metal: 0.15, map: (a) => [fold((a[0] + a[2] * 0.6 + 0.7) / 1.25), clamp(0.98 - (a[1] - (o.y0 ?? 0.55)) / (o.high ?? 0.6), 0.02, 0.98)], ...o }); }
    _uvAt([s, t]) { const [x, y, w, h] = this._cell; return [(x + 0.75 + clamp(s, 0, 1) * (w - 1.5)) / SHEET, (y + 0.75 + clamp(t, 0, 1) * (h - 1.5)) / SHEET]; }
    vert(a, n, u, v, loose = null) {
      if (this._cell && u === undefined) { [u, v] = this._uvAt(this._map ? this._map(a, n) : [0.5, 0.5]); }
      return super.vert(a, n, u, v, loose);
    }
    /** Places on the picture for the corners a (lower left) b c d of one face. */
    _corners(a, b, c, d) {
      const lu = len(sub(b, a)), lv = len(sub(d, a));
      if (this._fit) { const [s0, t0, s1, t1] = this._fit; return [[s0, t1], [s1, t1], [s1, t0], [s0, t0]]; }
      if (this._board) {
        const along = lu >= lv, l = along ? lu : lv, w = along ? lv : lu, m = Math.max(1, Math.min(5, Math.round(w / 0.16))), r = Math.floor(this.rnd() * (6 - m)), du = Math.min(1, l / 1.9), s0 = this.rnd() * (1 - du), s1 = s0 + du, t0 = BOARDS[r][0], t1 = BOARDS[r + m - 1][1];
        return along ? [[s0, t1], [s1, t1], [s1, t0], [s0, t0]] : [[s0, t0], [s0, t1], [s1, t1], [s1, t0]];
      }
      if (this._mpc) { const [, , w, h] = this._cell, du = Math.min(1, lu / this._mpc), dv = Math.min(1, lv / (this._mpc * h / w)), s0 = this.rnd() * (1 - du), t0 = this.rnd() * (1 - dv); return [[s0, t0 + dv], [s0 + du, t0 + dv], [s0 + du, t0], [s0, t0]]; }
      return [[0, 1], [1, 1], [1, 0], [0, 0]];
    }
    quad(a, b, c, d, cell = null, loose = null) {
      if (!this._cell || cell || this._map) { // signs live on the other sheet
        if (cell && this._cell) { const keep = this._cell, code = this._surf[3]; this._cell = null; this._surf[3] = code & ~(PHOTO | CUT | FIRE); super.quad(a, b, c, d, cell, loose); this._cell = keep; this._surf[3] = code; return; }
        super.quad(a, b, c, d, cell, loose); return;
      }
      const n = flat(a, b, c), P = [a, b, c, d], I = this._corners(a, b, c, d).map((q, i) => { const [u, v] = this._uvAt(q); return this.vert(P[i], n, u, v, loose ? loose[i] : null); });
      this.face(I[0], I[1], I[2]); this.face(I[0], I[2], I[3]);
    }
    loft(rows, o = {}) {
      if (o.cell && this._cell) { const keep = this._cell, code = this._surf[3]; this._cell = null; this._surf[3] = (code & 7) | WORN; const r = super.loft(rows, o); this._cell = keep; this._surf[3] = code; return r; }
      return o.cell || o.paintAt || o.mirror ? super.loft(rows, o) : this._skin(rows, o);
    }
    /** loft() for one paint: neighbours share their corners, so it is quick to build. uv(i, j) gives places on the picture. */
    _skin(rows, { flip = false, closed = false, loose = null, uv = null } = {}) {
      const R = rows.length - 1, w = rows[0].length, C = closed ? w : w - 1, sg = flip ? -1 : 1, F = new Float64Array(R * C * 4), at = (i, j) => rows[i][j === w ? 0 : j];
      for (let i = 0, k = 0; i < R; i++) for (let j = 0; j < C; j++, k += 4) {
        const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j + 1), d = at(i + 1, j), ex = c[0] - a[0], ey = c[1] - a[1], ez = c[2] - a[2], fx = d[0] - b[0], fy = d[1] - b[1], fz = d[2] - b[2];
        const x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx, l = Math.sqrt(x * x + y * y + z * z);
        if (l > 1e-12) { F[k] = x / l; F[k + 1] = y / l; F[k + 2] = z / l; F[k + 3] = l; }
      }
      const V = this._skinV, put = (i, j, x, y, z) => { const l = Math.sqrt(x * x + y * y + z * z) || 1, q = uv && this._cell ? this._uvAt(uv(i, j)) : null; V[0] = (x / l) * sg; V[1] = (y / l) * sg; V[2] = (z / l) * sg; return this.vert(at(i, j), V, q ? q[0] : undefined, q ? q[1] : undefined, loose ? loose(i, j) : null); };
      const own = new Int32Array(R * C * 4).fill(-1); // corner of a cell -> vertex
      const cells = [0, 0, 0, 0], slot = [0, 0, 0, 0];
      for (let i = 0; i <= R; i++) for (let j = 0; j <= (closed ? w - 1 : C); j++) {
        let n = 0; // the up to four cells round this point
        for (let di = -1; di <= 0; di++) for (let dj = -1; dj <= 0; dj++) { const a = i + di; let b = j + dj; if (closed) b = (b + C) % C; if (a < 0 || b < 0 || a >= R || b >= C) continue; const k = a * C + b; if (F[k * 4 + 3] === 0) continue; cells[n] = k; slot[n++] = k * 4 + (di === 0 ? (dj === 0 ? 0 : 1) : dj === 0 ? 3 : 2); }
        const seam = closed && uv !== null && j === 0; // the picture starts anew here
        let left = n;
        while (left > 0) { // groups that agree to about 35 degrees share one corner
          let first = 0; while (own[slot[first]] >= 0) first++;
          const f = cells[first] * 4; let x = 0, y = 0, z = 0; const mine = [];
          for (let q = 0; q < n; q++) { const g = cells[q] * 4; if (F[f] * F[g] + F[f + 1] * F[g + 1] + F[f + 2] * F[g + 2] < 0.82) continue; x += F[g] * F[g + 3]; y += F[g + 1] * F[g + 3]; z += F[g + 2] * F[g + 3]; if (own[slot[q]] < 0) mine.push(q); }
          const v = put(i, j, x, y, z), last = seam && mine.some((q) => cells[q] % C === C - 1) ? put(i, w, x, y, z) : -1;
          for (const q of mine) { own[slot[q]] = last >= 0 && cells[q] % C === C - 1 ? last : v; left--; }
        }
      }
      for (let k = 0; k < R * C; k++) {
        if (F[k * 4 + 3] === 0) continue;
        const a = own[k * 4], b = own[k * 4 + 1], c = own[k * 4 + 2], d = own[k * 4 + 3];
        if (flip) { this.face(a, c, b); this.face(a, d, c); } else { this.face(a, b, c); this.face(a, c, d); }
      }
      return this;
    }
    // ------------------------------------------------------------ shapes
    /** A box as things are made: with rounded edges that catch the light. sharp keeps the plain one. */
    box(x, y, z, sx, sy, sz, o = {}) {
      const { ry = 0, rx = 0, rz = 0, tx = 1, tz = 1, dz = 0, bottom = true, sharp = false, r = null } = o, m = Math.min(sx, sy, sz);
      if (sharp || m < 0.022) return super.box(x, y, z, sx, sy, sz, o);
      const e = r ?? Math.min(0.012, m * 0.26), a = sx / 2, b = sy / 2, c = sz / 2, ta = a * tx, tc = c * tz;
      let v = [[-a, -b, -c], [a, -b, -c], [a, -b, c], [-a, -b, c], [-ta, b, -tc + dz], [ta, b, -tc + dz], [ta, b, tc + dz], [-ta, b, tc + dz]];
      if (ry || rx || rz) { q0.setFromEuler(e0.set(rx, ry, rz, "YXZ")); v = v.map((p) => { v0.set(p[0], p[1], p[2]).applyQuaternion(q0); return [v0.x, v0.y, v0.z]; }); }
      v = v.map((p) => [p[0] + x, p[1] + y, p[2] + z]);
      return this._round(v, e, bottom ? 6 : 5);
    }
    _round(v, e, faces) {
      const F = FACES.slice(0, faces), at = new Map(), N = F.map((f) => flat(v[f[0]], v[f[1]], v[f[2]]));
      F.forEach((f, i) => {
        const P = f.map((c, k) => { const p = v[c], g = unit(sub(v[f[(k + 1) % 4]], p)), h = unit(sub(v[f[(k + 3) % 4]], p)); return [0, 1, 2].map((j) => p[j] + (g[j] + h[j]) * e); });
        const uv = this._cell && !this._map ? this._corners(P[0], P[1], P[2], P[3]).map((q) => this._uvAt(q)) : null;
        const I = P.map((p, k) => { const t = uv ? uv[k] : []; at.set(f[k] * 8 + i, { p, uv: t }); return this.vert(p, N[i], t[0], t[1]); });
        this.face(I[0], I[1], I[2]); this.face(I[0], I[2], I[3]);
      });
      for (let i = 0; i < F.length; i++) for (let k = 0; k < 4; k++) {
        const c1 = F[i][k], c2 = F[i][(k + 1) % 4], j = F.findIndex((f, q) => q > i && f.includes(c1) && f.includes(c2));
        if (j < 0) continue;
        const A1 = at.get(c1 * 8 + i), A2 = at.get(c2 * 8 + i), B1 = at.get(c1 * 8 + j), B2 = at.get(c2 * 8 + j);
        const I = [[A2, N[i], A2], [A1, N[i], A1], [B1, N[j], A1], [B2, N[j], A2]].map(([p, n, t]) => this.vert(p.p, n, t.uv[0], t.uv[1]));
        this.face(I[0], I[1], I[2]); this.face(I[0], I[2], I[3]);
      }
      for (let c = 0; c < 8; c++) {
        const L = F.map((f, i) => i).filter((i) => F[i].includes(c)); if (L.length < 3) continue;
        const [i, j, l] = L, P = [i, j, l].map((q) => at.get(c * 8 + q)), n = flat(P[0].p, P[1].p, P[2].p), out = N[i][0] * n[0] + N[i][1] * n[1] + N[i][2] * n[2] + N[j][0] * n[0] + N[j][1] * n[1] + N[j][2] * n[2] > 0;
        const I = [i, j, l].map((q, k) => this.vert(P[k].p, N[q], P[0].uv[0], P[0].uv[1])); out ? this.face(I[0], I[1], I[2]) : this.face(I[0], I[2], I[1]);
      }
      return this;
    }
    rod(a, b, r0, r1 = r0, n = 7, o = {}) { if (this.coarse) return super.rod(a, b, r0, r1, n, o); const r = Math.max(r0, r1); return super.rod(a, b, r0, r1, o.exact ? n : Math.max(n, r < 0.008 ? 5 : r < 0.022 ? 7 : r < 0.06 ? 10 : r < 0.2 ? 16 : 24), o); }
    dome(x, y, z, r, o = {}) { if (this.coarse) return super.dome(x, y, z, r, o); const big = Math.max(r * (o.sx || 1), r * (o.sz || 1)); return super.dome(x, y, z, r, { ...o, n: Math.max(big < 0.036 ? 7 : o.n || 10, big < 0.036 ? 7 : big < 0.05 ? 9 : big < 0.2 ? 16 : 26), m: Math.max(big < 0.036 ? 4 : o.m || 5, big < 0.036 ? 4 : big < 0.05 ? 5 : big < 0.2 ? 7 : 9) }); }
    trough(x, y, z, r, l, a0, a1, n = 9, ends = true) { return super.trough(x, y, z, r, l, a0, a1, Math.max(n, 18), ends); }
    /** Turned shape round a vertical axis: profile [[radius, height], ...] from the bottom up. */
    lathe(x, y, z, profile, n = 16, { sx = 1, sz = 1 } = {}) {
      const big = Math.max(...profile.map((q) => q[0])); n = Math.min(n, big < 0.02 ? 9 : big < 0.036 ? 12 : big < 0.08 ? 15 : big < 0.14 ? 20 : n);
      return this.loft(profile.map(([r, h]) => Array.from({ length: n }, (_, k) => { const a = (k / n) * TAU; return [x + Math.cos(a) * r * sx, y + h, z + Math.sin(a) * r * sz]; })), { closed: true, flip: true });
    }
    /** Bent tube through points; r may be a function of the way along, 0..1. squash flattens it. */
    tube(P, r, n = 8, { caps = true, squash = 1, map = null } = {}) {
      const R = typeof r === "function" ? r : () => r, T = P.map((p, i) => unit(sub(P[Math.min(P.length - 1, i + 1)], P[Math.max(0, i - 1)])));
      let u = Math.abs(T[0][1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]; const L = P.length - 1, rows = [];
      P.forEach((p, i) => {
        const t = T[i], d = u[0] * t[0] + u[1] * t[1] + u[2] * t[2]; u = unit([u[0] - t[0] * d, u[1] - t[1] * d, u[2] - t[2] * d]); const w = cross(t, u), q = R(i / L);
        rows.push(Array.from({ length: n }, (_, k) => { const a = (k / n) * TAU, c = Math.cos(a) * q * squash, s = Math.sin(a) * q; return [p[0] + u[0] * c + w[0] * s, p[1] + u[1] * c + w[1] * s, p[2] + u[2] * c + w[2] * s]; }));
      });
      const h = map ? (i, j) => map(i / L, Math.acos(clamp((rows[i][j % n][1] - P[i][1]) / (len(sub(rows[i][j % n], P[i])) || 1), -1, 1)) / Math.PI) : null; // along the tube 0..1, from its top round to its bottom 0..1
      this.loft(rows, { closed: true, flip: false, uv: h });
      if (caps) for (const [i, s] of [[0, -1], [L, 1]]) if (R(i / L) > 0.004) { const c = rows[i], n0 = T[i].map((v) => v * s), e = map ? this._uvAt(map(i / L, 0.5)) : [], m = this.vert(P[i], n0, e[0], e[1]), I = c.map((p) => this.vert(p, n0, e[0], e[1])); for (let k = 0; k < n; k++) { const a = I[k], b = I[(k + 1) % n], w = flat(P[i], c[k], c[(k + 1) % n]); w[0] * n0[0] + w[1] * n0[1] + w[2] * n0[2] > 0 ? this.face(m, a, b) : this.face(m, b, a); } }
      return this;
    }
    /** A picture as a thin leaf, both sides, cut to its outline. Bent when bend is given: metres the middle stands out. */
    leaf(a, b, c, d, bend = 0, m = 1) {
      const n = flat(a, b, c), P = (s, t) => { const p = lerp3(lerp3(a, b, s), lerp3(d, c, s), t), k = bend * Math.sin(s * Math.PI) * (1 - 0.4 * t); return [p[0] + n[0] * k, p[1] + n[1] * k, p[2] + n[2] * k]; }, N = Math.max(1, m * 2);
      for (const side of [1, -1]) {
        const id = []; for (let j = 0; j <= m; j++) for (let i = 0; i <= N; i++) { const [u, v] = this._uvAt([i / N, 1 - j / m]); id.push(this.vert(P(i / N, j / m), n.map((q) => q * side), u, v)); }
        for (let j = 0; j < m; j++) for (let i = 0; i < N; i++) { const k = j * (N + 1) + i, q = [id[k], id[k + 1], id[k + N + 2], id[k + N + 1]]; side > 0 ? (this.face(q[0], q[1], q[2]), this.face(q[0], q[2], q[3])) : (this.face(q[0], q[2], q[1]), this.face(q[0], q[3], q[2])); }
      }
      return this;
    }
    /** Round picture on a disc or a flat dome: seen from above it lies as photographed. */
    round(name, x, z, R, o = {}) { const c = Math.cos(o.turn || 0), s = Math.sin(o.turn || 0); return this.photo(name, { ...o, map: (a) => { const dx = (a[0] - x) / R / 2, dz = (a[2] - z) / R / 2; return [0.5 + (dx * c - dz * s) * (o.in || 0.94), 0.5 + (dx * s + dz * c) * (o.in || 0.94)]; } }); }
    /** Tyre with round shoulders and tread, a pressed or cast rim with its nuts, and a dark well behind it. */
    wheel(x, r, z, wd, s, { rim = 0x9aa1a8, dual = false, look = null } = {}) {
      const n = 20, cy = this._hub ?? r, ring = (q, t) => Array.from({ length: n }, (_, k) => { const a = (k / n) * TAU; return [x + s * wd * t, cy + Math.sin(a) * q, z + Math.cos(a) * q]; });
      const tyre = (off) => {
        const T = (q, t) => ring(q, t + off);
        this.paint(0x1a1b1d, 0.9); this.loft([[0.60, 0.40], [0.72, 0.495], [0.92, 0.47], [0.975, 0.38]].map(([q, t]) => T(q * r, t)), { closed: true, flip: s < 0 }); this.loft([[0.975, -0.38], [0.88, -0.49], [0.62, -0.46]].map(([q, t]) => T(q * r, t)), { closed: true, flip: s < 0 });
        this.photo("tread", { worn: true, map: (a) => [clamp((a[0] - x - s * off * wd) / wd / 0.8 + 0.5, 0.02, 0.98), Math.round((Math.atan2(a[1] - cy, a[2] - z) / TAU) * n + n) % 2 ? 0.75 : 0.25] });
        this.loft([[0.975, 0.38], [1, 0.2], [1, -0.2], [0.975, -0.38]].map(([q, t]) => T(q * r, t)), { closed: true, flip: s < 0 });
      };
      tyre(0); if (dual) tyre(-1.25);
      const bright = ((rim >> 16) & 255) > 210, cell = look || (bright ? "steelWheel" : ((rim >> 16) & 255) < 90 ? "alloyDark" : "alloy"), R = 0.635 * r;
      this.paint(0x0c0d0e, 0.9).clean(); this.loft([ring(R, 0.18), ring(0.001, 0.16)], { closed: true, flip: s > 0 }); this.loft([ring(R, 0.44), ring(R, 0.18)], { closed: true, flip: s > 0 }); this.loft([ring(0.62 * r, -0.44), ring(0.001, -0.42)], { closed: true, flip: s < 0 });
      this.photo(cell, { cut: true, rough: 0.9, metal: 0.55, gain: 1.15, worn: true, map: (a) => [0.5 + (s * (z - a[2])) / R / 2.06, 0.5 - (a[1] - cy) / R / 2.06] });
      this.loft([ring(R * 1.01, 0.46), ring(R * 0.92, 0.43), ring(R * 0.55, 0.34), ring(R * 0.30, 0.36), ring(0.001, 0.38)], { closed: true, flip: s > 0 });
      return this;
    }
  };
}
