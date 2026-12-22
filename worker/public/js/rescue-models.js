/**
 * rescue-models.js — the trackside service fleet: seven vehicles of our own design, the hand tools their
 * crews use, and the one shader they share.
 *
 * Every vehicle is one mesh and one draw call. Paint, glass, rubber and lamps live in vertex attributes;
 * wheels, doors, crane and outriggers are rigid bones. Origin on the ground under the centre, +Z forward,
 * +Y up, so +X is the vehicle's left. Metres throughout.
 *
 * For parked scenery (race-day-world.js):
 *   createParkedVehicle("fire_pickup" | "medical_car" | "ambulance" | "course_car" | "rescue_truck"
 *     | "crane_flatbed" | "telehandler", { applyWorldAtmosphere, lights: 0..1 }) -> THREE.Mesh
 *   vehicleSpec(kind) -> { L, W, H, wheelbase, mass, ... }
 */
import * as THREE from "../vendor/three.module.js";

// ---------------------------------------------------------------- paint
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** Lamp codes: 1 headlamp, 2 tail lamp, 3 indicator, 4 work light, 10.. beacon modules (even left, odd right). */
function paint(hex, rough = 0.42, metal = 0, lamp = 0, retro = 0) {
  return { r: lin((hex >> 16) / 255), g: lin(((hex >> 8) & 255) / 255), b: lin((hex & 255) / 255), rough, metal, lamp, retro };
}
const LAMP_HEAD = 1, LAMP_TAIL = 2, LAMP_TURN = 3, LAMP_WORK = 4, LAMP_BEACON = 10;

const C = {
  white: paint(0xe9edef, 0.30, 0.02), orange: paint(0xf2520f, 0.32, 0.02), red: paint(0xb8141a, 0.34, 0.02),
  deepRed: paint(0x8f1016, 0.42), yellow: paint(0xe8d413, 0.32, 0.02), plantYellow: paint(0xe9a90c, 0.36, 0.02),
  green: paint(0x0b7a40, 0.40, 0, 0, 1), ink: paint(0x16191d, 0.55), lime: paint(0xc9e21b, 0.36, 0.02),
  letterRed: paint(0xb8141a, 0.45, 0, 0, 1), letterWhite: paint(0xf2f4f4, 0.45, 0, 0, 1),
  reflYellow: paint(0xe6e018, 0.45, 0, 0, 1), reflOrange: paint(0xf2520f, 0.45, 0, 0, 1), reflRed: paint(0xb8141a, 0.45, 0, 0, 1),
  plastic: paint(0x1a1d20, 0.72), black: paint(0x07080a, 0.85), chassis: paint(0x101215, 0.8), trim: paint(0x24282c, 0.6),
  glass: paint(0x05080b, 0.06, 0.35), chrome: paint(0xb9c0c6, 0.22, 0.85), alu: paint(0xa9b0b6, 0.42, 0.65),
  aluDull: paint(0x8d949a, 0.58, 0.5), steel: paint(0x6d747a, 0.45, 0.7), rubber: paint(0x0e0f10, 0.92),
  rim: paint(0x9aa1a8, 0.34, 0.7), rimDark: paint(0x2a2e33, 0.42, 0.5), rimWhite: paint(0xc9cdd0, 0.5, 0.2),
  cabin: paint(0x0c0e10, 0.95), seat: paint(0x1d2126, 0.9), hose: paint(0xd9a511, 0.62), strap: paint(0xd0550f, 0.7),
  deck: paint(0x3d4348, 0.62, 0.3), lensClear: paint(0xa9b4bb, 0.12, 0.05, LAMP_HEAD), lensRed: paint(0x7d0a0c, 0.22, 0, LAMP_TAIL),
  lensTurn: paint(0xb35c08, 0.25, 0, LAMP_TURN), lensWork: paint(0xdfe6ea, 0.15, 0, LAMP_WORK), tyreMark: paint(0x3a3d40, 0.9),
  canvas: paint(0x4a5157, 0.95), wood: paint(0x9a6f3c, 0.8), screen: paint(0x1d5a8c, 0.85), skinPad: paint(0xb9aa86, 0.9),
  brick: paint(0x8d2a1c, 0.6),
};
const beacon = (hex, n) => paint(hex, 0.18, 0, LAMP_BEACON + n);
const BLUE = 0x1c55d8, AMBER = 0xe08a10, CLEAR = 0xd6dde2, GREEN = 0x18b858;

const TAU = Math.PI * 2;
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/** Piecewise-linear lookup through [x, y] pairs, x ascending. */
function curve(table) {
  return (x) => {
    if (x <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) {
      if (x <= table[i][0]) return mix(table[i - 1][1], table[i][1], (x - table[i - 1][0]) / (table[i][0] - table[i - 1][0]));
    }
    return table[table.length - 1][1];
  };
}

// ---------------------------------------------------------------- mesher
const CREASE = Math.cos((36 * Math.PI) / 180);

class Mesher {
  constructor() {
    this.p = [];       // positions
    this.k = [];       // paint per triangle
    this.b = [];       // bone per triangle
    this.g = [];       // smoothing group per triangle, 0 = flat
    this.bone = 0;
    this.group = 0;
    this._groups = 0;
    this.zones = null; // side doors: lettering on a door swings with it
    this._bins = null; // projected-decal index of the current shell
  }

  get tris() { return this.k.length; }
  /** Following triangles share smooth normals (up to the crease angle). */
  smooth() { this.group = (this._groups++ % 126) + 1; return this; }
  flat() { this.group = 0; return this; }

  tri(a, b, c, pt) {
    const p = this.p;
    p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.k.push(pt); this.b.push(this.bone); this.g.push(this.group);
  }
  quad(a, b, c, d, pt) {
    const same = (u, v) => Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]) + Math.abs(u[2] - v[2]) < 1e-6;
    if (!same(a, b) && !same(b, c) && !same(a, c)) this.tri(a, b, c, pt);
    if (!same(a, c) && !same(c, d) && !same(a, d)) this.tri(a, c, d, pt);
  }

  /**
   * Skin between neighbouring rows of points. paintAt(i, j) returns the paint of one cell, null for a hole.
   * flip chooses the outside; mirror also builds the other half of the vehicle.
   */
  loft(rows, paintAt, { flip = false, mirror = true, closed = false } = {}) {
    const at = typeof paintAt === "function" ? paintAt : () => paintAt;
    const n = rows[0].length;
    for (let i = 0; i + 1 < rows.length; i++) {
      for (let j = 0; j < (closed ? n : n - 1); j++) {
        const pt = at(i, j);
        if (!pt) continue;
        const jj = (j + 1) % n;
        const a = rows[i][j], b = rows[i][jj], c = rows[i + 1][jj], d = rows[i + 1][j];
        if (flip) this.quad(a, d, c, b, pt); else this.quad(a, b, c, d, pt);
        if (mirror) {
          const m = (v) => [-v[0], v[1], v[2]];
          if (flip) this.quad(m(a), m(b), m(c), m(d), pt); else this.quad(m(a), m(d), m(c), m(b), pt);
        }
      }
    }
  }

  /** Box with optional chamfered edges and a tapered top. */
  box(x, y, z, sx, sy, sz, pt, { ch = 0, tx = 1, tz = 1, dz = 0, ry = 0, rx = 0 } = {}) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const cy = Math.cos(ry), sy2 = Math.sin(ry), cx = Math.cos(rx), sx2 = Math.sin(rx);
    const put = (px, py, pz) => {
      const t = (py + hy) / (sy || 1);
      let qx = px * mix(1, tx, t), qy = py, qz = pz * mix(1, tz, t) + dz * t;
      if (rx) { const a = qy * cx - qz * sx2; qz = qy * sx2 + qz * cx; qy = a; }
      if (ry) { const a = qx * cy + qz * sy2; qz = -qx * sy2 + qz * cy; qx = a; }
      return [x + qx, y + qy, z + qz];
    };
    const c = Math.min(ch, hx * 0.9, hy * 0.9, hz * 0.9);
    const mid = [x, y, z];
    const face = (...q) => { // convex, so outside is simply away from the middle
      const n = cross([q[1][0] - q[0][0], q[1][1] - q[0][1], q[1][2] - q[0][2]], [q[2][0] - q[0][0], q[2][1] - q[0][1], q[2][2] - q[0][2]]);
      const out = n[0] * (q[0][0] - mid[0]) + n[1] * (q[0][1] - mid[1]) + n[2] * (q[0][2] - mid[2]) >= 0;
      if (!out) q.reverse();
      if (q.length === 3) this.tri(q[0], q[1], q[2], pt); else this.quad(q[0], q[1], q[2], q[3], pt);
    };
    const corner = (s, ax) => { // the corner with signs s as seen from the face on axis ax
      const v = [s[0] * hx, s[1] * hy, s[2] * hz];
      for (let k = 0; k < 3; k++) if (k !== ax) v[k] -= s[k] * c;
      return put(v[0], v[1], v[2]);
    };
    for (let ax = 0; ax < 3; ax++) for (const sg of [1, -1]) {
      const u = (ax + 1) % 3, v = (ax + 2) % 3;
      face(...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
        const s = [0, 0, 0]; s[ax] = sg; s[u] = a; s[v] = b; return corner(s, ax);
      }));
    }
    if (c > 0) {
      for (let ax = 0; ax < 3; ax++) { // edges along axis ax
        const u = (ax + 1) % 3, v = (ax + 2) % 3;
        for (const [a, b] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
          const s0 = [0, 0, 0], s1 = [0, 0, 0];
          s0[ax] = -1; s1[ax] = 1; s0[u] = s1[u] = a; s0[v] = s1[v] = b;
          face(corner(s0, u), corner(s1, u), corner(s1, v), corner(s0, v));
        }
      }
      for (const a of [1, -1]) for (const b of [1, -1]) for (const e of [1, -1]) {
        const s = [a, b, e];
        face(corner(s, 0), corner(s, 1), corner(s, 2));
      }
    }
  }

  /** Solid of revolution about an axis through (x, y, z). prof = [radius, offset along the axis] pairs, low to high offset. */
  lathe(x, y, z, axis, prof, n, paintAt, from = 0, to = TAU) {
    const at = typeof paintAt === "function" ? paintAt : () => paintAt;
    const rows = prof.map(([r, o]) => {
      const row = [];
      for (let k = 0; k <= n; k++) {
        const a = from + ((to - from) * k) / n, c = Math.cos(a) * r, s = Math.sin(a) * r;
        row.push(axis === "x" ? [x + o, y + c, z + s] : axis === "y" ? [x + s, y + o, z + c] : [x + c, y + s, z + o]);
      }
      return row;
    });
    this.loft(rows, (i, j) => at(i, j), { mirror: false });
  }
  cyl(x, y, z, r, len, axis, pt, n = 12, { r2 = r, cap = pt, ch = 0 } = {}) {
    const h = len / 2;
    const prof = ch
      ? [[0, -h], [r - ch, -h], [r, -h + ch], [r2, h - ch], [r2 - ch, h], [0, h]]
      : [[0, -h], [r, -h], [r2, h], [0, h]];
    this.lathe(x, y, z, axis, prof, n, (i) => (i === 0 || i === prof.length - 2 ? cap : pt));
  }

  /** Round bar through a list of points. */
  tube(pts, r, pt, n = 6) {
    let side = null;
    const rows = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const t = norm3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (!side) side = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : norm3(t[2], 0, -t[0]);
      const u = norm3(...cross(cross(t, side), t)), v = cross(t, u);
      side = u;
      const row = [];
      for (let k = 0; k <= n; k++) {
        const w = (k / n) * TAU, c = Math.cos(w) * r, s = Math.sin(w) * r;
        row.push([p[0] + u[0] * c + v[0] * s, p[1] + u[1] * c + v[1] * s, p[2] + u[2] * c + v[2] * s]);
      }
      return row;
    });
    this.loft(rows, pt, { mirror: false, flip: false });
  }

  // -------------------------------------------------------------- paint and lettering laid on a shell
  /** Everything built since `from` becomes the surface that decals are projected onto. */
  shell(from = 0) {
    this._bins = new Map();
    const p = this.p;
    for (let t = from; t < this.tris; t++) {
      const o = t * 9;
      const z0 = Math.min(p[o + 2], p[o + 5], p[o + 8]), z1 = Math.max(p[o + 2], p[o + 5], p[o + 8]);
      for (let b = Math.floor(z0 * 4); b <= Math.floor(z1 * 4); b++) {
        let l = this._bins.get(b);
        if (!l) this._bins.set(b, (l = []));
        l.push(t);
      }
    }
    return this;
  }
  /** Outermost surface along one axis. ax 0 reads x at (y, z); ax 2 reads z at (x, y); ax 1 reads y at (x, z). */
  _surf(ax, sg, a, b) {
    const p = this.p, u = ax === 0 ? 1 : 0, v = ax === 0 ? 2 : ax === 1 ? 2 : 1;
    let best = -Infinity;
    const scan = (list) => {
      for (const t of list) {
        const o = t * 9;
        const au = p[o + u], av = p[o + v], bu = p[o + 3 + u], bv = p[o + 3 + v], cu = p[o + 6 + u], cv = p[o + 6 + v];
        const d = (bu - au) * (cv - av) - (cu - au) * (bv - av);
        if (Math.abs(d) < 1e-10) continue;
        const s = ((a - au) * (cv - av) - (cu - au) * (b - av)) / d;
        const w = ((bu - au) * (b - av) - (a - au) * (bv - av)) / d;
        if (s < -1e-4 || w < -1e-4 || s + w > 1.0002) continue;
        const h = (p[o + ax] + s * (p[o + 3 + ax] - p[o + ax]) + w * (p[o + 6 + ax] - p[o + ax])) * sg;
        if (h > best) best = h;
      }
    };
    if (ax === 2) for (const l of this._bins.values()) scan(l);
    else scan(this._bins.get(Math.floor(b * 4)) || []);
    return best;
  }
  /**
   * A point on a face, in reading coordinates: u to the reader's right, v up.
   * Faces: L left, R right, F front, B back, H bonnet read from the front.
   */
  on(face, u, v, lift, miss) {
    if (face === "L" || face === "R") {
      const s = face === "L" ? 1 : -1, z = face === "L" ? -u : u;
      const h = this._surf(0, s, v, z);
      return [s * ((h > -Infinity ? h : miss) + lift), v, z];
    }
    if (face === "H") {
      const h = this._surf(1, 1, u, -v);
      return [u, (h > -Infinity ? h : miss) + lift, -v];
    }
    const s = face === "F" ? 1 : -1, x = face === "F" ? u : -u;
    const h = this._surf(2, s, x, v);
    return [x, v, s * ((h > -Infinity ? h : miss) + lift)];
  }
  /** Convex patch laid on a face; large patches are cut across (and up, `cutV`) so they follow the curve. */
  decal(face, pts, pt, { lift = 0.004, miss = 1, cut = 1, cutV = 1 } = {}) {
    if ((cut > 1 || cutV > 1) && pts.length === 4) {
      const at = (u, v) => [mix(mix(pts[0][0], pts[1][0], u), mix(pts[3][0], pts[2][0], u), v), mix(mix(pts[0][1], pts[1][1], u), mix(pts[3][1], pts[2][1], u), v)];
      for (let k = 0; k < cut; k++) for (let j = 0; j < cutV; j++) {
        const a = k / cut, b = (k + 1) / cut, c = j / cutV, d = (j + 1) / cutV;
        this.decal(face, [at(a, c), at(b, c), at(b, d), at(a, d)], pt, { lift, miss });
      }
      return;
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const v = (area < 0 ? pts.slice().reverse() : pts).map((q) => this.on(face, q[0], q[1], lift, miss));
    const bone = this.bone;
    if (!bone && this.zones && (face === "L" || face === "R")) {
      let z = 0, y = 0;
      for (const q of v) { z += q[2] / v.length; y += q[1] / v.length; }
      for (const d of this.zones) if (z < d.front - 0.015 && z > d.rear + 0.015 && y > d.y + 0.015) this.bone = face === "L" ? d.left : d.right;
    }
    for (let i = 1; i + 1 < v.length; i++) this.tri(v[0], v[i], v[i + 1], pt);
    this.bone = bone;
  }
  rect(face, u, v, w, h, pt, o) {
    this.decal(face, [[u - w / 2, v - h / 2], [u + w / 2, v - h / 2], [u + w / 2, v + h / 2], [u - w / 2, v + h / 2]], pt, o);
  }
  /** Thin line through [u, v] points: door gaps, trim. */
  line(face, pts, width, pt, o) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = (-(b[1] - a[1]) / d) * width * 0.5, ny = ((b[0] - a[0]) / d) * width * 0.5;
      this.decal(face, [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]], pt, o);
    }
  }
  /** Block capitals drawn as mitred strokes, centred on u, standing on v. */
  text(face, str, u, v, h, pt, { weight = 1.15, gap = 1.55, lift = 0.006, miss = 1, slant = 0, squash = 0.92 } = {}) {
    const s = h / 6;
    let w = 0;
    for (const ch of str) w += ((GLYPH[ch]?.w ?? 3) + gap) * squash;
    w = (w - gap * squash) * s;
    let x = u - w / 2;
    for (const ch of str) {
      const g = GLYPH[ch];
      if (g) for (const path of g.d) this._stroke(face, path, x, v, s, squash, weight * s, pt, lift, miss, slant);
      x += ((g?.w ?? 3) + gap) * squash * s;
    }
    return w;
  }
  _stroke(face, path, x, y, s, squash, w, pt, lift, miss, slant) {
    const n = path.length, closed = path[0][0] === path[n - 1][0] && path[0][1] === path[n - 1][1];
    // keep the full stroke width inside the letter box
    const P = path.map(([a, b]) => { const yy = b * s * (1 - w / (6 * s)) + w / 2; return [x + a * s * squash + yy * slant, y + yy]; });
    const L = [], R = [];
    for (let i = 0; i < n; i++) {
      const pr = i ? P[i - 1] : closed ? P[n - 2] : null, nx = i < n - 1 ? P[i + 1] : closed ? P[1] : null, q = P[i];
      const d0 = pr ? unit2(q[0] - pr[0], q[1] - pr[1]) : unit2(nx[0] - q[0], nx[1] - q[1]);
      const d1 = nx ? unit2(nx[0] - q[0], nx[1] - q[1]) : d0;
      const t = unit2(d0[0] + d1[0], d0[1] + d1[1]);
      const m = Math.min(1.9, 1 / Math.max(0.4, t[0] * d0[0] + t[1] * d0[1])) * w * 0.5;
      const e = pr && nx ? 0 : (pr ? 1 : -1) * w * 0.5; // square ends
      L.push([q[0] - t[1] * m + d0[0] * e, q[1] + t[0] * m + d0[1] * e]);
      R.push([q[0] + t[1] * m + d0[0] * e, q[1] - t[0] * m + d0[1] * e]);
    }
    for (let i = 0; i + 1 < n; i++) {
      const cut = Math.max(1, Math.ceil(Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]) / 0.07));
      this.decal(face, [R[i], R[i + 1], L[i + 1], L[i]], pt, { lift, miss, cut });
    }
  }

  // -------------------------------------------------------------- output
  _without(bones) {
    const m = new Mesher();
    for (let t = 0; t < this.tris; t++) {
      if (bones.includes(this.b[t])) continue;
      for (let c = 0; c < 9; c++) m.p.push(this.p[t * 9 + c]);
      m.k.push(this.k[t]); m.b.push(this.b[t]); m.g.push(this.g[t]);
    }
    return m;
  }
  geometry({ skinned = false, without = null } = {}) {
    if (without?.length) return this._without(without).geometry({ skinned });
    const T = this.tris, p = this.p, n = T * 3;
    const fn = new Float32Array(T * 3), fa = new Float32Array(T);
    for (let t = 0; t < T; t++) {
      const o = t * 9;
      const ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2];
      const bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2];
      const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = Math.hypot(x, y, z) || 1;
      fn[t * 3] = x / l; fn[t * 3 + 1] = y / l; fn[t * 3 + 2] = z / l; fa[t] = l;
    }
    // Smooth normals: average the faces that meet at a point within one group, unless the edge is a real crease.
    const head = new Map(), next = new Int32Array(n).fill(-1), key = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const g = this.g[(i / 3) | 0];
      if (!g) continue;
      const kx = Math.round(p[i * 3] * 2000) + 16384, ky = Math.round(p[i * 3 + 1] * 2000) + 4096, kz = Math.round(p[i * 3 + 2] * 2000) + 32768;
      const k = ((kx * 32768 + ky) * 65536 + kz) * 128 + g;
      key[i] = k;
      const h = head.get(k);
      if (h !== undefined) next[i] = h;
      head.set(k, i);
    }
    const nrm = new Int16Array(n * 3), col = new Uint16Array(n * 3), surf = new Uint8Array(n * 4);
    const pos = new Float32Array(n * 3);
    const bones = skinned ? new Uint8Array(n * 4) : null, weights = skinned ? new Uint8Array(n * 4) : null;
    for (let i = 0; i < n; i++) {
      const t = (i / 3) | 0, pt = this.k[t];
      let x = fn[t * 3], y = fn[t * 3 + 1], z = fn[t * 3 + 2];
      if (this.g[t]) {
        const fx = x, fy = y, fz = z;
        x = y = z = 0;
        for (let j = head.get(key[i]); j >= 0; j = next[j]) {
          const u = (j / 3) | 0, nx = fn[u * 3], ny = fn[u * 3 + 1], nz = fn[u * 3 + 2];
          if (nx * fx + ny * fy + nz * fz < CREASE) continue;
          x += nx * fa[u]; y += ny * fa[u]; z += nz * fa[u];
        }
        const l = Math.hypot(x, y, z) || 1;
        x /= l; y /= l; z /= l;
      }
      for (let c = 0; c < 3; c++) pos[i * 3 + c] = p[i * 3 + c];
      nrm[i * 3] = Math.round(x * 32767); nrm[i * 3 + 1] = Math.round(y * 32767); nrm[i * 3 + 2] = Math.round(z * 32767);
      col[i * 3] = Math.round(pt.r * 65535); col[i * 3 + 1] = Math.round(pt.g * 65535); col[i * 3 + 2] = Math.round(pt.b * 65535);
      surf[i * 4] = Math.round(pt.rough * 255); surf[i * 4 + 1] = Math.round(pt.metal * 255);
      surf[i * 4 + 2] = pt.lamp; surf[i * 4 + 3] = pt.retro ? 255 : 0;
      if (skinned) { bones[i * 4] = this.b[t]; weights[i * 4] = 255; }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3, true));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3, true));
    geo.setAttribute("aSurf", new THREE.BufferAttribute(surf, 4, true));
    if (skinned) {
      geo.setAttribute("skinIndex", new THREE.BufferAttribute(bones, 4));
      geo.setAttribute("skinWeight", new THREE.BufferAttribute(weights, 4, true));
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function norm3(x, y, z) { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; }
function unit2(x, y) { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; }

/** Stroke letters on a 4 x 6 grid. */
const GLYPH = {
  A: { w: 4, d: [[[0, 0], [0, 4.6], [1.2, 6], [2.8, 6], [4, 4.6], [4, 0]], [[0, 2.5], [4, 2.5]]] },
  B: { w: 4, d: [[[0, 0], [0, 6], [2.9, 6], [3.8, 5.2], [3.8, 3.9], [3, 3.1], [0, 3.1]], [[3, 3.1], [4, 2.2], [4, 0.9], [3, 0], [0, 0]]] },
  C: { w: 4, d: [[[4, 4.4], [4, 4.8], [2.9, 6], [1.1, 6], [0, 4.8], [0, 1.2], [1.1, 0], [2.9, 0], [4, 1.2], [4, 1.6]]] },
  D: { w: 4, d: [[[0, 0], [0, 6], [2.6, 6], [4, 4.6], [4, 1.4], [2.6, 0], [0, 0]]] },
  E: { w: 3.7, d: [[[3.7, 6], [0, 6], [0, 0], [3.7, 0]], [[0, 3.1], [3.2, 3.1]]] },
  F: { w: 3.6, d: [[[3.6, 6], [0, 6], [0, 0]], [[0, 3], [3, 3]]] },
  G: { w: 4, d: [[[4, 4.6], [4, 4.8], [2.9, 6], [1.1, 6], [0, 4.8], [0, 1.2], [1.1, 0], [2.9, 0], [4, 1.2], [4, 2.8], [2.3, 2.8]]] },
  I: { w: 0, d: [[[0, 0], [0, 6]]] },
  L: { w: 3.5, d: [[[0, 6], [0, 0], [3.5, 0]]] },
  M: { w: 5, d: [[[0, 0], [0, 6], [2.5, 2.4], [5, 6], [5, 0]]] },
  N: { w: 4.2, d: [[[0, 0], [0, 6], [4.2, 0], [4.2, 6]]] },
  O: { w: 4, d: [[[1.1, 0], [0, 1.2], [0, 4.8], [1.1, 6], [2.9, 6], [4, 4.8], [4, 1.2], [2.9, 0], [1.1, 0]]] },
  R: { w: 4, d: [[[0, 0], [0, 6], [2.9, 6], [4, 5], [4, 3.7], [2.9, 2.7], [0, 2.7]], [[2, 2.7], [4, 0]]] },
  S: { w: 3.9, d: [[[3.9, 4.7], [3.9, 4.9], [2.8, 6], [1.1, 6], [0, 5], [0, 4.1], [1, 3.2], [2.9, 2.8], [3.9, 1.9], [3.9, 1], [2.8, 0], [1.1, 0], [0, 1.1], [0, 1.3]]] },
  T: { w: 4, d: [[[0, 6], [4, 6]], [[2, 6], [2, 0]]] },
  U: { w: 4, d: [[[0, 6], [0, 1.2], [1.1, 0], [2.9, 0], [4, 1.2], [4, 6]]] },
  V: { w: 4.2, d: [[[0, 6], [2.1, 0], [4.2, 6]]] },
  Y: { w: 4, d: [[[0, 6], [2, 3], [4, 6]], [[2, 3], [2, 0]]] },
  1: { w: 1.6, d: [[[0, 4.7], [1.6, 6], [1.6, 0]]] },
  2: { w: 3.9, d: [[[0, 4.6], [0, 4.9], [1.1, 6], [2.8, 6], [3.9, 5], [3.9, 3.9], [0, 0], [3.9, 0]]] },
  3: { w: 3.9, d: [[[0, 6], [3.9, 6], [2, 3.5], [3.9, 2.3], [3.9, 1.1], [2.8, 0], [1.1, 0], [0, 1.1]]] },
  4: { w: 4, d: [[[3, 0], [3, 6], [0, 1.7], [4.1, 1.7]]] },
  " ": { w: 1.6, d: [] },
};

// ---------------------------------------------------------------- shared vehicle parts
const mirror = (fn) => { fn(1); fn(-1); };

/**
 * Lower body, skinned nose to tail. o: z stations (front to rear), hw(y, z) half width, top(z), sill, r edge radius,
 * crown, bands (heights where the paint may change), arches [{ z, y, r }], paint(y, z, part), door { front, rear, ... }.
 */
function lowerBody(M, o) {
  const low = (z) => {
    let y = typeof o.sill === "function" ? o.sill(z) : o.sill;
    for (const a of o.arches) {
      const d = Math.abs(z - a.z);
      if (d < a.r) y = Math.max(y, a.y + Math.sqrt(a.r * a.r - d * d));
    }
    return y;
  };
  const zs = new Set(o.z);
  for (const a of o.arches) for (let k = 0; k <= 12; k++) zs.add(a.z + Math.cos((k / 12) * Math.PI) * a.r * 0.9999);
  const Z = [...zs].sort((a, b) => b - a).filter((z, i, l) => !i || l[i - 1] - z > 0.004);
  const nb = o.bands.length + 1;
  const section = (z) => {
    const y0 = low(z), yT = o.top(z), r = Math.min(o.r, Math.max(0.01, (yT - y0) * 0.45)), out = [];
    out.push([o.hw(y0, z), y0, z]);
    for (const b of o.bands) { const y = clamp(b, y0, yT - r); out.push([o.hw(y, z), y, z]); }
    const cx = o.hw(yT - r, z) - r;
    for (const a of [0, 30, 60, 90]) out.push([cx + Math.cos((a * Math.PI) / 180) * r, yT - r + Math.sin((a * Math.PI) / 180) * r, z]);
    const cr = o.crown ?? 0.02;
    out.push([cx * 0.55, yT + cr * 0.75, z], [0, yT + cr, z]);
    return out;
  };
  const rows = Z.map(section);
  const inDoor = (i, j) => {
    if (j === 0 || j >= nb) return null;
    const zm = (Z[i] + Z[i + 1]) / 2, y0 = o.bands[j - 1];
    for (const d of o.doors || []) if (zm < d.front && zm > d.rear && y0 >= d.y - 1e-6) return d;
    return null;
  };
  const cell = (i, j) => o.paint(rows[i][j][1] * 0.5 + rows[i][Math.min(j + 1, rows[i].length - 1)][1] * 0.5, (Z[i] + Z[i + 1]) / 2, j, nb);
  M.smooth();
  M.loft(rows, (i, j) => (inDoor(i, j) ? C.cabin : cell(i, j)), { flip: true });
  // door skins ride on their own bones; the body behind them is the dark cabin
  for (const d of o.doors || []) {
    for (const s of [1, -1]) {
      M.bone = s > 0 ? d.left : d.right;
      for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < rows[0].length; j++) {
        if (inDoor(i, j) !== d) continue;
        const e = (v, k) => [s * (v[0] + k), v[1], v[2]];
        const a = rows[i][j], b = rows[i][j + 1], c = rows[i + 1][j + 1], f = rows[i + 1][j];
        const q = [a, f, c, b].map((v) => e(v, 0.004)), w = [a, b, c, f].map((v) => e(v, -0.05));
        const pt = cell(i, j);
        if (s > 0) { M.quad(q[0], q[1], q[2], q[3], pt); M.quad(w[0], w[1], w[2], w[3], C.trim); }
        else { M.quad(q[0], q[3], q[2], q[1], pt); M.quad(w[0], w[3], w[2], w[1], C.trim); }
      }
    }
    M.bone = 0;
  }
  // nose and tail
  for (const [row, front] of [[rows[0], true], [rows[rows.length - 1], false]]) {
    for (let j = 0; j + 1 < row.length; j++) {
      const a = row[j], b = row[j + 1], m = (v) => [-v[0], v[1], v[2]];
      const pt = o.paint((a[1] + b[1]) / 2, a[2], j, nb);
      if (front) M.quad(m(a), a, b, m(b), pt); else M.quad(a, m(a), m(b), b, pt);
    }
  }
  // wheel wells: a dark liner so nothing shows through
  M.flat();
  for (const a of o.arches) {
    const pts = rows.filter((r) => Math.abs(r[0][2] - a.z) <= a.r + 1e-3).map((r) => r[0]);
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i], q = pts[i + 1], xi = (o.hw(0.6, a.z)) - 0.42;
      for (const s of [1, -1]) {
        const A = [s * p[0], p[1], p[2]], B = [s * q[0], q[1], q[2]], D = [s * xi, q[1], q[2]], E = [s * xi, p[1], p[2]];
        const O = [s * xi, 0.30, a.z];
        if (s > 0) { M.quad(A, E, D, B, C.black); M.tri(E, O, D, C.black); } else { M.quad(A, B, D, E, C.black); M.tri(E, D, O, C.black); }
      }
    }
  }
  return { rows, Z, low };
}

/** Raised lip round a wheel arch. */
function archFlare(M, hw, a, w, out, pt, from = 0.02, to = 0.98) {
  M.smooth();
  const n = 14;
  for (const s of [1, -1]) {
    const rows = [];
    for (let k = 0; k <= n; k++) {
      const t = Math.PI * mix(from, to, k / n), c = Math.cos(t), d = Math.sin(t);
      const P = (r, x) => { const y = a.y + d * r, z = a.z + c * r; return [s * (hw(y, z) + x), y, z]; };
      rows.push([P(a.r - 0.012, -0.05), P(a.r - 0.012, out), P(a.r + w * 0.45, out), P(a.r + w, 0.002)]);
    }
    M.loft(rows, pt, { mirror: false, flip: s < 0 });
  }
}

/**
 * Glasshouse, skinned from the waist up. levels: [{ y, zF, zR, w }]; panes: which level gaps are glass;
 * pillars: z of the door pillars. doors as in lowerBody, matched to side panes by index.
 */
function glasshouse(M, o) {
  const { levels, pillars } = o;
  const rf = o.front ?? 0.16, rr = o.rear ?? 0.14, pw = o.pillarW ?? 0.035;
  const ring = (L) => {
    const w = L.w, out = [[0, L.y, L.zF], [w * 0.55, L.y, L.zF - 0.02], [w - rf, L.y, L.zF - 0.075], [w - rf * 0.55, L.y, L.zF - 0.11],
      [w - rf * 0.18, L.y, L.zF - 0.17], [w, L.y, L.zF - 0.26]];
    for (const p of pillars) out.push([w, L.y, p + pw], [w, L.y, p - pw]);
    out.push([w - 0.004, L.y, L.zR + 0.24], [w - rr * 0.2, L.y, L.zR + 0.12], [w - rr * 0.55, L.y, L.zR + 0.05], [w - rr, L.y, L.zR + 0.02], [0, L.y, L.zR]);
    return out;
  };
  const rows = levels.map(ring);
  const top = levels[levels.length - 1];
  rows.push(ring({ ...top, y: top.y + 0.028, w: top.w * 0.72, zF: top.zF - 0.10, zR: top.zR + 0.08 }));
  rows.push(rows[rows.length - 1].map((v) => [0, v[1] + 0.018, v[2]]));
  const np = pillars.length, last = rows[0].length - 2;
  const glassLevel = (i) => i >= o.glass[0] && i < o.glass[1];
  /** -1 screen, 0.. side pane index, -2 rear glass, null solid */
  const pane = (j) => {
    if (j < 2) return -1;
    if (j === last && !o.solidRear) return -2;
    if (j >= 5 && j <= 5 + np * 2 && (j - 5) % 2 === 0) { const k = (j - 5) / 2; return k < (o.sidePanes ?? np + 1) ? k : null; }
    return null;
  };
  const cell = (i, j) => {
    const p = pane(j);
    if (p !== null && glassLevel(i)) return C.glass;
    if (j >= 6 && j < 6 + np * 2 && (j - 6) % 2 === 0 && glassLevel(i)) return C.ink; // door pillars
    return typeof o.paint === "function" ? o.paint(i, j) : o.paint;
  };
  const doorOf = (i, j) => {
    const p = pane(j);
    if (p === null || p < 0 || i >= o.glass[1]) return null;
    return (o.doors || []).find((d) => d.pane === p) || null;
  };
  M.smooth();
  M.loft(rows, (i, j) => (doorOf(i, j) ? C.cabin : cell(i, j)), {});
  for (const d of o.doors || []) {
    for (const s of [1, -1]) {
      M.bone = s > 0 ? d.left : d.right;
      for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < rows[0].length; j++) {
        if (doorOf(i, j) !== d) continue;
        const e = (v, k) => [s * (v[0] + k), v[1], v[2]];
        const Q = [rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]];
        const q = Q.map((v) => e(v, 0.004)), w = Q.map((v) => e(v, -0.03)), pt = cell(i, j);
        if (s > 0) { M.quad(q[0], q[1], q[2], q[3], pt); M.quad(w[3], w[2], w[1], w[0], pt === C.glass ? C.glass : C.trim); }
        else { M.quad(q[3], q[2], q[1], q[0], pt); M.quad(w[0], w[1], w[2], w[3], pt === C.glass ? C.glass : C.trim); }
      }
    }
    M.bone = 0;
  }
  return rows;
}

/** Road wheel with its own bone. style: alloy, steel, plant. */
function wheel(M, bone, x, r, z, w, { rimR = r * 0.62, style = "alloy", rim = C.rim, dual = 0, lugs = 0 } = {}) {
  const s = Math.sign(x), n = 26, back = M.bone;
  M.bone = bone;
  const q = lugs ? r - 0.036 : r; // the lugs stand on the ground, not the casing
  const one = (cx) => {
    M.smooth();
    const P = [[rimR, -0.44], [q * 0.9, -0.5], [q * 0.972, -0.42], [q, -0.28], [q, 0.28], [q * 0.972, 0.42], [q * 0.9, 0.5], [rimR + 0.006, 0.45]]
      .map(([a, o]) => [a, s * o * w]);
    M.lathe(cx, r, z, "x", s > 0 ? P : P.reverse(), n, C.rubber);
    const lip = [[rimR + 0.006, 0.45], [rimR * 0.955, 0.42], [rimR * 0.90, style === "steel" ? 0.02 : 0.16], [rimR * 0.2, style === "steel" ? -0.02 : 0.10], [0, 0.10]]
      .map(([a, o]) => [a, s * o * w]);
    M.lathe(cx, r, z, "x", s > 0 ? lip : lip.reverse(), n, (i) => {
      const k = s > 0 ? i : 3 - i;
      return k < 1 ? rim : style === "alloy" ? (k === 1 ? C.rimDark : C.black) : rim;
    });
    M.flat();
    const back2 = [[0, -0.40], [rimR, -0.44]].map(([a, o]) => [a, s * o * w]);
    M.lathe(cx, r, z, "x", s > 0 ? back2 : back2.reverse(), 12, C.black);
  };
  one(x);
  if (dual) one(x - s * dual);
  const face = x + s * w * 0.30;
  if (style === "alloy") {
    const spokes = 6;
    M.flat();
    for (let k = 0; k < spokes; k++) for (const off of [-0.16, 0.16]) {
      const a = (k / spokes) * TAU + off, c = Math.cos(a), d = Math.sin(a);
      const P = (rr, o, xx) => [xx, r + c * rr - d * o, z + d * rr + c * o];
      const a0 = rimR * 0.16, b0 = rimR * 0.94, w0 = rimR * 0.075, w1 = rimR * 0.055, f0 = face, f1 = x + s * w * 0.40;
      const q = [P(a0, -w0, f0), P(b0, -w1, f1), P(b0, w1, f1), P(a0, w0, f0)];
      const g = q.map((v) => [v[0] - s * 0.03, v[1], v[2]]);
      if (s > 0) { M.quad(q[0], q[1], q[2], q[3], rim); M.quad(g[1], g[0], g[3], g[2], C.rimDark); M.quad(q[0], g[0], g[1], q[1], rim); M.quad(q[3], q[2], g[2], g[3], rim); }
      else { M.quad(q[3], q[2], q[1], q[0], rim); M.quad(g[2], g[3], g[0], g[1], C.rimDark); M.quad(q[1], g[1], g[0], q[0], rim); M.quad(g[3], g[2], q[2], q[3], rim); }
    }
    M.smooth().cyl(face, r, z, rimR * 0.2, 0.05, "x", rim, 10, { ch: 0.012 });
    M.flat().cyl(x - s * w * 0.02, r, z, rimR * 0.74, 0.02, "x", C.steel, 14);
  } else {
    M.smooth().cyl(x + s * w * 0.16, r, z, rimR * 0.34, w * 0.42, "x", style === "plant" ? C.chassis : C.rimWhite, 12, { ch: 0.02 });
    M.flat();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU;
      M.box(x + s * w * 0.07, r + Math.cos(a) * rimR * 0.52, z + Math.sin(a) * rimR * 0.52, 0.05, 0.032, 0.032, C.steel);
      if (style === "steel") M.cyl(x + s * w * 0.02, r + Math.cos(a + 0.39) * rimR * 0.7, z + Math.sin(a + 0.39) * rimR * 0.7, rimR * 0.1, 0.03, "x", C.black, 6);
    }
  }
  if (lugs) {
    M.flat();
    for (let k = 0; k < lugs; k++) for (const t of [-1, 1]) {
      const a = ((k + (t > 0 ? 0.5 : 0)) / lugs) * TAU, c = Math.cos(a), d = Math.sin(a);
      const P = (rr, o, xx) => [xx, r + c * rr - d * o, z + d * rr + c * o];
      const x0 = x + t * w * 0.04, x1 = x + t * w * 0.49, R0 = q * 0.96, R1 = r - 0.011;
      const a0 = P(R1, -0.03, x0), a1 = P(R1, 0.03, x0), b0 = P(R1, 0.05, x1), b1 = P(R1, 0.11, x1);
      const e0 = P(R0, -0.03, x0), e1 = P(R0, 0.03, x0), f0 = P(R0, 0.05, x1), f1 = P(R0, 0.11, x1);
      const fw = (p, q, g, h) => (t > 0 ? M.quad(p, q, g, h, C.rubber) : M.quad(h, g, q, p, C.rubber));
      fw(a0, a1, b1, b0); fw(a0, b0, f0, e0); fw(b1, a1, e1, f1); fw(b0, b1, f1, f0);
    }
  }
  M.bone = back;
}

/** Roof light bar: black base, clear caps, one lamp module per colour. Left modules flash against the right ones. */
function lightBar(M, y, z, w, cols, { d = 0.27, feet = 0.3 } = {}) {
  M.flat();
  mirror((s) => M.box(s * w * feet, y - 0.035, z, 0.10, 0.09, 0.14, C.black));
  M.box(0, y + 0.022, z, w, 0.036, d, C.black, { ch: 0.012 });
  const m = w / cols.length;
  cols.forEach((c, i) => {
    const x = w / 2 - m * (i + 0.5);
    const lampId = (x > 0.02 ? 0 : x < -0.02 ? 1 : 2) + 3 * (i % 2);
    M.box(x, y + 0.078, z, m * 0.94, 0.076, d * 0.94, beacon(c, lampId), { tz: 0.78, tx: 0.98 });
  });
  M.box(0, y + 0.123, z, w * 0.985, 0.014, d * 0.72, C.black);
}
/** Single round beacon. */
function beaconPot(M, x, y, z, hex, n, r = 0.065, h = 0.13) {
  M.smooth().cyl(x, y - 0.012, z, r * 1.15, 0.03, "y", C.black, 10);
  M.cyl(x, y + h / 2, z, r, h, "y", beacon(hex, n), 10, { r2: r * 0.86, ch: 0.014 });
}
/** Door mirror on a stalk. */
function doorMirror(M, x, y, z, k = 1, pt = C.plastic) {
  mirror((s) => {
    M.smooth().tube([[s * (x - 0.05), y - 0.05 * k, z - 0.02], [s * (x + 0.07 * k), y - 0.02 * k, z]], 0.018 * k, C.plastic, 5);
    M.flat().box(s * (x + 0.13 * k), y + 0.03 * k, z, 0.21 * k, 0.17 * k, 0.09 * k, pt, { ch: 0.03 * k, tx: 0.92 });
    M.box(s * (x + 0.13 * k), y + 0.03 * k, z - 0.047 * k, 0.17 * k, 0.13 * k, 0.006, C.chrome);
  });
}
/** Headlamp unit wrapped round the corner of the nose: dark bowl, two lenses, a running-light strip, amber indicator. */
function headlamp(M, s, a, b, c, d, miss) {
  const at = (u, v) => [s * mix(mix(a[0], b[0], u), mix(d[0], c[0], u), v), mix(mix(a[1], b[1], u), mix(d[1], c[1], u), v)];
  const patch = (u0, u1, v0, v1, pt, lift, cut, cutV) => M.decal("F", [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], pt, { lift, cut, cutV, miss });
  patch(0, 1, 0, 1, C.black, 0.007, 10, 4);
  patch(0.07, 0.30, 0.18, 0.66, C.lensClear, 0.014, 3, 2);
  patch(0.36, 0.59, 0.18, 0.66, C.lensClear, 0.014, 3, 2);
  patch(0.07, 0.94, 0.78, 0.90, C.lensClear, 0.014, 10, 1);
  patch(0.66, 0.94, 0.14, 0.68, C.lensTurn, 0.014, 4, 2);
}
function doorHandle(M, face, u, v, w = 0.17) {
  M.rect(face, u, v, w + 0.05, 0.055, C.black, { lift: 0.003 });
  M.rect(face, u, v + 0.004, w, 0.028, C.trim, { lift: 0.022 });
}
/** Red and yellow (or orange) reflective chevrons pointing up to the middle, on the tail. */
function chevrons(M, x0, x1, y0, y1, c1, c2, { n = 6, lift = 0.006, miss = 1, slope = 1 } = {}) {
  const X = x1 - x0, H = X * slope, step = (y1 - y0 + H) / n;
  for (const s of [1, -1]) for (let k = 0; k < n; k++) {
    // stripe between two parallel lines y = a + slope * (x1 - x), clipped to the panel
    const a0 = y0 - H + k * step, a1 = a0 + step, poly = [];
    const inside = [[x0, a0 + H], [x1, a0], [x1, a1], [x0, a1 + H]];
    const clip = (pts, keep, cut) => {
      const out = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        if (keep(p)) out.push(p);
        if (keep(p) !== keep(q)) { const t = (cut - p[1]) / (q[1] - p[1]); out.push([mix(p[0], q[0], t), cut]); }
      }
      return out;
    };
    const c = clip(clip(inside, (p) => p[1] >= y0, y0), (p) => p[1] <= y1, y1);
    for (const p of c) poly.push([s * p[0], p[1]]);
    if (poly.length > 2) M.decal("B", poly, k % 2 ? c1 : c2, { lift, miss });
  }
}
/** Two rows of alternating reflective blocks. */
function battenburg(M, face, u0, u1, v0, h, c1, c2, w = 0.30, o) {
  const n = Math.max(1, Math.round((u1 - u0) / w)), d = (u1 - u0) / n;
  for (let k = 0; k < n; k++) for (let r = 0; r < 2; r++) {
    M.rect(face, u0 + d * (k + 0.5), v0 + h * (r + 0.5), d, h, (k + r) % 2 ? c1 : c2, o);
  }
}
/** White cross on a green square: the standard first-aid sign. */
function firstAid(M, face, u, v, s, o) {
  M.rect(face, u, v, s, s, C.green, { lift: 0.006, ...o });
  M.rect(face, u, v, s * 0.62, s * 0.2, C.letterWhite, { lift: 0.010, ...o });
  M.rect(face, u, v, s * 0.2, s * 0.62, C.letterWhite, { lift: 0.010, ...o });
}
function numberPlate(M, face, u, v, str, o) {
  M.rect(face, u, v, 0.46, 0.115, C.letterWhite, { lift: 0.008, ...o });
  M.text(face, str, u, v - 0.036, 0.072, C.ink, { lift: 0.012, ...o });
}
function extinguisher(M, x, y, z, k = 1) {
  M.smooth().cyl(x, y + 0.25 * k, z, 0.085 * k, 0.46 * k, "y", C.red, 10, { ch: 0.03 * k });
  M.flat().box(x, y + 0.53 * k, z, 0.05 * k, 0.09 * k, 0.05 * k, C.black);
  M.box(x, y + 0.57 * k, z + 0.03 * k, 0.03 * k, 0.03 * k, 0.12 * k, C.black);
  M.cyl(x, y + 0.27 * k, z, 0.087 * k, 0.11 * k, "y", C.letterWhite, 10);
}
/** Dark hull that closes the floor out to the sills, leaving room for the wheels. */
function underbody(M, w, y0, y1, z0, z1, arches = [], hw = w / 2) {
  M.flat().box(0, (y0 + y1) / 2, (z0 + z1) / 2, w, y1 - y0, z1 - z0, C.black);
  const cuts = arches.map((a) => [a.z - a.r, a.z + a.r]).sort((a, b) => a[0] - b[0]);
  let z = z0;
  for (const c of [...cuts, [z1, z1]]) {
    if (c[0] - z > 0.05) M.box(0, y1 - 0.03, (z + c[0]) / 2, hw * 2 - 0.03, 0.05, c[0] - z, C.black);
    z = c[1];
  }
}
/** Extruded outline: pts = [a, b] in the plane across `axis`. */
function plate(M, axis, pts, lo, hi, pt) {
  M.flat();
  const P = (a, b, t) => (axis === "x" ? [t, b, a] : axis === "y" ? [a, t, b] : [a, b, t]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
  const s = (axis === "z" ? 1 : -1) * Math.sign(area);
  const q = s > 0 ? pts : pts.slice().reverse();
  for (let i = 1; i + 1 < q.length; i++) {
    M.tri(P(...q[0], hi), P(...q[i], hi), P(...q[i + 1], hi), pt);
    M.tri(P(...q[0], lo), P(...q[i + 1], lo), P(...q[i], lo), pt);
  }
  for (let i = 0; i < q.length; i++) {
    const a = q[i], b = q[(i + 1) % q.length];
    M.quad(P(...a, lo), P(...b, lo), P(...b, hi), P(...a, hi), pt);
  }
}
/** Bar with rounded ends in plan, wrapped round the nose (dir 1) or tail (dir -1). */
function bumper(M, zEnd, y0, y1, hw, depth, pt, dir = 1, r = 0.10) {
  M.smooth();
  const pl = [[0, 0], [hw - r * 2.2, -0.015], [hw - r, -0.05], [hw - r * 0.35, -0.11], [hw, -0.20], [hw, -depth]];
  const row = (y, ins) => pl.map(([x, z]) => [Math.max(0, x - (x > 0 ? ins : 0)), y, zEnd + dir * (z - ins)]);
  const h = (y1 - y0) * 0.22;
  const rows = [row(y0, 0.03), row(y0 + h, 0), row(y1 - h, 0), row(y1, 0.03), row(y1, 0.03).map((v) => [0, v[1], v[2]])];
  M.loft(rows, pt, { flip: dir < 0 });
}

const BONE_NAMES = ["body", "wheelFL", "wheelFR", "wheelRL", "wheelRR", "doorFL", "doorFR", "doorRL", "doorRR"];

// ---------------------------------------------------------------- 1. fire pickup
function buildFirePickup(M) {
  const S = SPECS.firePickup, r = S.wheelR;
  const base = curve([[0.40, 0.905], [0.62, 0.935], [0.86, 0.950], [1.05, 0.940], [1.24, 0.905]]);
  const plan = (z) => (z > 1.9 ? 1 - 0.19 * ((z - 1.9) / 0.78) ** 2.2 : z < -2.2 ? 1 - 0.035 * ((-2.2 - z) / 0.46) ** 2 : 1);
  const hw = (y, z) => base(y) * plan(z);
  const arches = [{ z: S.axF, y: 0.41, r: 0.485 }, { z: S.axR, y: 0.41, r: 0.485 }];
  const top = curve([[-2.67, 1.215], [-1.05, 1.225], [1.02, 1.205], [1.3, 1.20], [2.0, 1.165], [2.4, 1.10], [2.58, 1.02], [2.67, 0.93]]);
  const doors = [{ front: 0.98, rear: -0.04, y: 0.56, left: 5, right: 6, pane: 0 }, { front: -0.04, rear: -0.94, y: 0.56, left: 7, right: 8, pane: 1 }];
  M.zones = doors;
  lowerBody(M, {
    z: [2.67, 2.64, 2.58, 2.48, 2.34, 2.1, 1.9, 1.1, 0.98, 0.5, -0.04, -0.5, -0.94, -1.05, -2.1, -2.4, -2.6, -2.66],
    sill: (z) => (z > 2.2 ? 0.50 : z < -2.0 ? 0.52 : 0.47), top, hw, r: 0.055, crown: 0.022, arches, doors,
    bands: [0.56, 0.68, 0.705, 0.9, 1.06],
    paint: (y, z, j, nb) => {
      if (j === 0) return z < 1.1 && z > -0.95 ? C.plastic : C.orange;
      if (j === 1) return C.orange;
      if (j === 2) return C.reflYellow;
      return j >= nb + 3 && z < -1.06 && z > -2.58 ? C.black : C.white;
    },
  });
  archFlare(M, hw, arches[0], 0.075, 0.045, C.plastic);
  archFlare(M, hw, arches[1], 0.075, 0.045, C.plastic);
  underbody(M, 1.1, 0.34, 0.56, -2.55, 2.45, arches, 0.90);
  glasshouse(M, {
    levels: [{ y: 1.17, zF: 1.12, zR: -1.06, w: 0.885 }, { y: 1.235, zF: 1.055, zR: -1.045, w: 0.876 }, { y: 1.46, zF: 0.775, zR: -0.99, w: 0.815 },
      { y: 1.665, zF: 0.50, zR: -0.93, w: 0.752 }, { y: 1.735, zF: 0.385, zR: -0.89, w: 0.722 }, { y: 1.785, zF: 0.27, zR: -0.83, w: 0.665 }],
    glass: [1, 3], pillars: [-0.04], sidePanes: 2, doors, paint: C.white,
  });
  M.shell(0);
  M.flat();
  for (const f of ["L", "R"]) {
    const d = f === "L" ? -1 : 1;
    M.line(f, [[d * 0.98, 0.56], [d * 0.98, 1.16]], 0.012, C.black, { lift: 0.007 });
    M.line(f, [[d * -0.04, 0.56], [d * -0.04, 1.18]], 0.012, C.black, { lift: 0.007 });
    M.line(f, [[d * -0.94, 0.90], [d * -0.94, 1.17]], 0.012, C.black, { lift: 0.007 });
    M.line(f, [[d * -1.05, 0.90], [d * -1.05, 1.19]], 0.012, C.black);
    M.line(f, [[d * 0.98, 0.562], [d * -0.80, 0.562]], 0.012, C.black, { lift: 0.007 });
    doorHandle(M, f, d * 0.12, 1.075);
    doorHandle(M, f, d * -0.76, 1.075);
    M.text(f, "FIRE", d * 0.46, 0.75, 0.24, C.letterRed, { weight: 1.3 });
    M.text(f, "RESCUE", d * -0.40, 0.75, 0.125, C.letterRed, { weight: 1.2 });
    battenburg(M, f, d > 0 ? -2.56 : 1.92, d > 0 ? -1.92 : 2.56, 0.735, 0.135, C.reflOrange, C.reflYellow, 0.21);
  }
  M.text("H", "FIRE", 0, -1.86, 0.26, C.letterRed, { weight: 1.3, miss: 1.2 });
  // face: grille, lamps, winch bumper
  M.decal("F", [[-0.52, 0.72], [0.52, 0.72], [0.50, 0.95], [-0.50, 0.95]], C.black, { lift: 0.006, cut: 8, cutV: 3, miss: 2.6 });
  for (let k = 0; k < 4; k++) M.decal("F", [[-0.49, 0.745 + k * 0.052], [0.49, 0.745 + k * 0.052], [0.49, 0.765 + k * 0.052], [-0.49, 0.765 + k * 0.052]], C.aluDull, { lift: 0.020, cut: 4, miss: 2.6 });
  mirror((s) => {
    headlamp(M, s, [0.53, 0.795], [0.865, 0.845], [0.865, 0.99], [0.53, 0.95], 2.45);
    M.smooth().cyl(s * 0.66, 0.60, 2.70, 0.055, 0.03, "z", C.lensClear, 10);
    M.flat().box(s * 0.38, 0.985, 2.585, 0.17, 0.045, 0.05, beacon(BLUE, s > 0 ? 0 : 1));
    // tail lamps, side steps, mud flaps
    M.box(s * 0.845, 1.02, -2.665, 0.115, 0.30, 0.045, C.lensRed, { ch: 0.012 });
    M.box(s * 0.845, 0.90, -2.667, 0.112, 0.06, 0.045, C.lensTurn);
    M.smooth().tube([[s * 0.84, 0.44, 1.02], [s * 0.965, 0.40, 0.92], [s * 0.965, 0.40, -0.72], [s * 0.84, 0.44, -0.82]], 0.036, C.plastic, 7);
    M.flat().box(s * 0.80, 0.30, -1.965, 0.27, 0.32, 0.015, C.rubber, { rx: 0.08 });
    M.box(s * 0.80, 0.31, 1.13, 0.27, 0.28, 0.015, C.rubber, { rx: 0.08 });
  });
  bumper(M, 2.775, 0.47, 0.72, 0.925, 0.62, C.plastic);
  bumper(M, -2.76, 0.50, 0.68, 0.905, 0.36, C.plastic, -1);
  M.smooth().cyl(0, 0.60, 2.775, 0.062, 0.34, "x", C.steel, 10);
  M.flat().box(0, 0.60, 2.77, 0.50, 0.17, 0.06, C.chassis);
  M.box(0, 0.555, 2.805, 0.36, 0.045, 0.02, C.steel);
  mirror((s) => M.box(s * 0.44, 0.50, 2.79, 0.05, 0.06, 0.07, C.red));
  chevrons(M, 0, 0.76, 0.70, 1.19, C.reflOrange, C.reflYellow, { n: 6, miss: 2.66, slope: 0.62 });
  M.rect("B", 0, 1.10, 0.20, 0.06, C.black, { lift: 0.018, miss: 2.66 });
  M.flat().box(0, 0.40, -2.78, 0.09, 0.05, 0.16, C.steel);
  numberPlate(M, "B", 0, 0.60, "F1", { miss: 2.77 });
  // bed: rails, tank and pump skid, hose reel, extinguishers, roll frame
  mirror((s) => {
    M.box(s * 0.868, 1.232, -1.84, 0.075, 0.025, 1.54, C.plastic);
    M.box(s * 0.815, 1.05, -1.84, 0.03, 0.36, 1.50, C.chassis);
  });
  M.box(0, 0.93, -1.84, 1.62, 0.06, 1.50, C.chassis);
  M.box(0, 1.20, -1.50, 1.36, 0.50, 0.46, C.red, { ch: 0.05 });
  M.box(0, 1.455, -1.50, 0.18, 0.03, 0.18, C.black, { ch: 0.01 });
  M.box(-0.36, 1.12, -2.12, 0.60, 0.34, 0.56, C.aluDull, { ch: 0.015 });
  for (const y of [1.06, 1.18]) M.box(-0.36, y, -2.405, 0.52, 0.09, 0.012, C.chassis);
  M.smooth().cyl(-0.36, 1.36, -2.10, 0.12, 0.34, "x", C.red, 12, { ch: 0.02 });
  M.cyl(-0.60, 1.36, -2.10, 0.06, 0.16, "x", C.steel, 8);
  M.cyl(0.33, 1.60, -1.50, 0.235, 0.44, "x", C.hose, 16);
  for (let k = 0; k < 6; k++) M.lathe(0.33 - 0.185 + k * 0.074, 1.60, -1.50, "x", [[0.232, -0.036], [0.262, 0], [0.232, 0.036]], 16, C.hose);
  for (const x of [0.33 - 0.25, 0.33 + 0.25]) {
    M.lathe(x, 1.60, -1.50, "x", [[0.30, -0.014], [0.325, 0], [0.30, 0.014]], 18, C.alu);
    M.flat();
    for (let k = 0; k < 3; k++) M.box(x, 1.60, -1.50, 0.012, 0.60, 0.035, C.alu, { rx: (k * Math.PI) / 3 });
    M.smooth();
  }
  M.flat().box(0.33, 1.46, -1.50, 0.60, 0.05, 0.34, C.chassis);
  extinguisher(M, 0.20, 0.96, -2.38); extinguisher(M, 0.44, 0.96, -2.38); extinguisher(M, 0.68, 0.96, -2.38);
  M.smooth();
  mirror((s) => {
    M.tube([[s * 0.80, 1.22, -1.13], [s * 0.76, 1.80, -1.13], [s * 0.68, 1.86, -1.13], [0, 1.865, -1.13]], 0.030, C.black, 7);
    M.tube([[s * 0.77, 1.72, -1.13], [s * 0.83, 1.24, -1.80]], 0.024, C.black, 6);
    beaconPot(M, s * 0.62, 1.885, -1.13, BLUE, s > 0 ? 1 : 0, 0.055, 0.10);
  });
  M.flat().box(0, 1.93, -1.14, 0.40, 0.10, 0.07, C.black);
  M.box(0, 1.93, -1.178, 0.36, 0.07, 0.01, C.lensWork);
  M.tube([[0.52, 1.80, -0.72], [0.52, 2.18, -0.86]], 0.006, C.black, 4);
  lightBar(M, 1.835, -0.02, 1.24, [BLUE, BLUE, AMBER, CLEAR, AMBER, BLUE, BLUE]);
  doorMirror(M, 0.90, 1.27, 0.83, 1);
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, r, z, 0.265, { rimR: 0.232, rim: C.rimDark });
}

// ---------------------------------------------------------------- 2. medical car
function buildMedicalCar(M) {
  const S = SPECS.medicalCar;
  const base = curve([[0.30, 0.90], [0.55, 0.945], [0.80, 0.968], [0.98, 0.955], [1.12, 0.925]]);
  const plan = (z) => (z > 1.75 ? 1 - 0.20 * ((z - 1.75) / 0.66) ** 2.3 : z < -1.9 ? 1 - 0.10 * ((-1.9 - z) / 0.50) ** 2.2 : 1);
  const hw = (y, z) => base(y) * plan(z);
  const arches = [{ z: S.axF, y: 0.39, r: 0.455 }, { z: S.axR, y: 0.39, r: 0.455 }];
  const top = curve([[-2.40, 0.98], [-2.34, 1.07], [-2.2, 1.10], [1.10, 1.105], [1.6, 1.08], [2.1, 1.005], [2.3, 0.93], [2.40, 0.80]]);
  const doors = [{ front: 1.04, rear: -0.03, y: 0.50, left: 5, right: 6, pane: 0 }, { front: -0.03, rear: -0.92, y: 0.50, left: 7, right: 8, pane: 1 }];
  M.zones = doors;
  lowerBody(M, {
    z: [2.40, 2.37, 2.30, 2.18, 2.0, 1.75, 1.2, 1.04, 0.5, -0.03, -0.5, -0.92, -1.1, -1.9, -2.1, -2.28, -2.37, -2.40],
    sill: (z) => (z > 2.0 ? 0.34 : z < -1.85 ? 0.42 : 0.36), top, hw, r: 0.07, crown: 0.03, arches, doors,
    bands: [0.50, 0.66, 0.78, 0.92, 1.0],
    paint: (y, z, j) => {
      if (j === 0) return z < -1.8 ? C.white : C.plastic;
      if (j === 2) return C.green;
      return C.white;
    },
  });
  archFlare(M, hw, arches[0], 0.055, 0.022, C.plastic);
  archFlare(M, hw, arches[1], 0.055, 0.022, C.plastic);
  underbody(M, 1.1, 0.26, 0.46, -2.26, 2.18, arches, 0.86);
  glasshouse(M, {
    levels: [{ y: 1.07, zF: 1.20, zR: -2.36, w: 0.905 }, { y: 1.13, zF: 1.115, zR: -2.335, w: 0.890 }, { y: 1.36, zF: 0.80, zR: -2.255, w: 0.825 },
      { y: 1.585, zF: 0.475, zR: -2.15, w: 0.745 }, { y: 1.65, zF: 0.36, zR: -2.12, w: 0.705 }, { y: 1.70, zF: 0.22, zR: -2.04, w: 0.635 }],
    glass: [1, 3], pillars: [-0.03, -0.98], sidePanes: 3, doors, paint: C.white,
  });
  M.shell(0);
  M.flat();
  for (const f of ["L", "R"]) {
    const d = f === "L" ? -1 : 1;
    for (const [z, y0, y1] of [[1.04, 0.50, 1.07], [-0.03, 0.50, 1.09], [-0.92, 0.80, 1.09]]) M.line(f, [[d * z, y0], [d * z, y1]], 0.011, C.black, { lift: 0.007 });
    M.line(f, [[d * 1.04, 0.502], [d * -0.86, 0.502]], 0.011, C.black, { lift: 0.007 });
    doorHandle(M, f, d * 0.13, 0.995);
    doorHandle(M, f, d * -0.76, 0.995);
    M.text(f, "MEDICAL", d * 0.50, 0.812, 0.135, C.green, { weight: 1.25 });
    firstAid(M, f, d * -1.62 - d * 0.42, 0.92, 0.18);
    M.text(f, "DOCTOR", d * -0.46, 0.812, 0.105, C.green, { weight: 1.2 });
  }
  M.text("H", "MEDICAL", 0, -1.78, 0.17, C.green, { weight: 1.25, miss: 1.08 });
  // face
  M.decal("F", [[-0.44, 0.60], [0.44, 0.60], [0.50, 0.80], [-0.50, 0.80]], C.black, { lift: 0.006, cut: 6, miss: 2.38 });
  for (let k = 0; k < 3; k++) M.decal("F", [[-0.45, 0.63 + k * 0.055], [0.45, 0.63 + k * 0.055], [0.45, 0.645 + k * 0.055], [-0.45, 0.645 + k * 0.055]], C.chrome, { lift: 0.016, cut: 5, miss: 2.38 });
  mirror((s) => {
    headlamp(M, s, [0.52, 0.70], [0.865, 0.765], [0.88, 0.89], [0.52, 0.825], 2.3);
    M.flat().box(s * 0.36, 0.545, 2.405, 0.16, 0.04, 0.04, beacon(BLUE, s > 0 ? 0 : 1));
    M.decal("B", [[s * 0.50, 0.90], [s * 0.89, 0.88], [s * 0.89, 1.02], [s * 0.50, 1.01]], C.lensRed, { lift: 0.012, cut: 12, cutV: 4, miss: 2.3 });
    M.decal("B", [[s * 0.70, 0.905], [s * 0.86, 0.90], [s * 0.86, 0.94], [s * 0.70, 0.945]], C.lensTurn, { lift: 0.019, cut: 6, cutV: 2, miss: 2.3 });
    M.smooth().tube([[s * 0.66, 1.70, 0.10], [s * 0.675, 1.765, 0.0], [s * 0.665, 1.775, -0.9], [s * 0.65, 1.755, -1.72], [s * 0.63, 1.69, -1.84]], 0.018, C.black, 6);
  });
  bumper(M, 2.425, 0.32, 0.47, 0.885, 0.42, C.plastic);
  bumper(M, -2.435, 0.40, 0.60, 0.90, 0.36, C.plastic, -1);
  M.flat().box(0, 0.365, -2.42, 0.70, 0.07, 0.05, C.aluDull);
  chevrons(M, 0, 0.66, 0.62, 0.89, C.reflOrange, C.reflYellow, { n: 5, miss: 2.38, slope: 0.5 });
  numberPlate(M, "B", 0, 0.955, "M1", { miss: 2.38 });
  numberPlate(M, "F", 0, 0.395, "M1", { miss: 2.43 });
  M.flat().box(0, 1.695, -2.08, 1.16, 0.035, 0.22, C.black, { ch: 0.012 });
  M.box(0, 1.70, -2.195, 0.40, 0.022, 0.012, C.lensRed);
  M.smooth().tube([[0.30, 1.72, -1.62], [0.30, 1.86, -1.78]], 0.008, C.black, 4);
  lightBar(M, 1.765, -0.18, 1.18, [AMBER, BLUE, AMBER, GREEN, AMBER, BLUE, AMBER]);
  doorMirror(M, 0.93, 1.17, 0.86, 0.95, C.white);
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.262, { rimR: 0.256, rim: C.rim });
}

/** Cab and nose shared by the ambulance and the rescue truck: a bonneted van front, sliced off at `cut`. */
function vanNose(M, { zNose, cut, arches, rear, body, waist, doors, paintAt, hood = 1.20, roof = 2.60, screenFoot, screenHead, hwK = 1, zTail = null }) {
  const base = curve([[0.34, 0.93], [0.7, 0.985], [1.1, 1.0], [1.5, 0.985], [2.0, 0.945], [2.45, 0.885], [2.62, 0.85]]);
  const plan = (z) => (z > zNose - 0.95 ? 1 - 0.20 * ((z - (zNose - 0.95)) / 0.95) ** 2.2 : zTail !== null && z < zTail + 0.3 ? 1 - 0.02 * ((zTail + 0.3 - z) / 0.3) ** 2 : 1);
  const hw = (y, z) => base(y) * hwK * plan(z);
  const top = curve([...(rear || []), [screenHead - 0.42, roof], [screenHead - 0.12, roof - 0.045], [screenHead, roof - 0.13], [screenFoot, hood + 0.20], [screenFoot + 0.09, hood + 0.13],
    [zNose - 0.42, hood - 0.02], [zNose - 0.16, hood - 0.16], [zNose - 0.05, hood - 0.27], [zNose, hood - 0.40]]);
  const zs = [zNose, zNose - 0.02, zNose - 0.05, zNose - 0.10, zNose - 0.16, zNose - 0.28, zNose - 0.42, screenFoot + 0.09, screenFoot,
    mix(screenFoot, screenHead, 0.25), mix(screenFoot, screenHead, 0.5), mix(screenFoot, screenHead, 0.75), screenHead, screenHead - 0.12, screenHead - 0.42, ...waist, cut];
  const nb = 9;
  lowerBody(M, {
    z: zs, sill: (z) => (z > zNose - 0.5 ? 0.42 : 0.40), top, hw, r: 0.10, crown: 0.035, arches, doors,
    bands: [0.58, 0.82, 1.02, 1.22, 1.42, 1.80, 2.16, 2.32],
    paint: (y, z, j, n) => {
      if (j >= n + 1 && z < screenFoot && z > screenHead) return C.glass;
      return paintAt(y, z, j, n);
    },
  });
  void body; void nb;
  return { hw, top };
}

// ---------------------------------------------------------------- 3. ambulance
function buildAmbulance(M) {
  const S = SPECS.ambulance, zN = 2.95;
  const arches = [{ z: S.axF, y: 0.37, r: 0.43 }, { z: S.axR, y: 0.37, r: 0.43 }];
  const doors = [{ front: 2.02, rear: 0.98, y: 0.58, left: 5, right: 6, pane: -9 }];
  M.zones = doors;
  const { hw } = vanNose(M, {
    zNose: zN, cut: -2.96, arches, doors, screenFoot: 2.16, screenHead: 1.42, roof: 2.58, zTail: -2.96,
    rear: [[-2.96, 2.44], [-2.92, 2.53], [-2.80, 2.575]],
    waist: [2.02, 0.98, 0.2, -0.9, -2.3, -2.80, -2.92],
    paintAt: (y, z, j) => (j === 0 ? (z > 2.4 ? C.plastic : C.yellow) : C.yellow),
  });
  archFlare(M, hw, arches[0], 0.045, 0.018, C.plastic);
  archFlare(M, hw, arches[1], 0.045, 0.018, C.plastic);
  underbody(M, 1.2, 0.24, 0.46, -2.9, 2.7, arches, 0.93);
  M.shell(0);
  M.flat();
  for (const f of ["L", "R"]) {
    const d = f === "L" ? -1 : 1, s = f === "L" ? 1 : -1;
    // cab door glass rides on the door
    M.bone = s > 0 ? 5 : 6;
    M.decal(f, [[d * 1.93, 1.46], [d * 1.06, 1.42], [d * 1.06, 2.06], [d * 1.52, 2.06]], C.glass, { lift: 0.009, cut: 1 });
    doorHandle(M, f, d * 1.14, 1.22, 0.19);
    M.bone = 0;
    M.decal(f, [[d * 0.46, 1.52], [d * -0.62, 1.52], [d * -0.62, 2.04], [d * 0.46, 2.04]], C.glass, { lift: 0.005 });
    for (const z of [2.02, 0.98]) M.line(f, [[d * z, 0.60], [d * z, z > 1.5 ? 1.45 : 2.16]], 0.012, C.black, { lift: 0.007 });
    M.line(f, [[d * 2.02, 0.585], [d * 0.98, 0.585]], 0.012, C.black, { lift: 0.007 });
    M.line(f, [[d * 0.86, 0.56], [d * 0.86, 2.18], [d * -0.86, 2.18], [d * -0.86, 0.80]], 0.012, C.black, { lift: 0.007 });
    M.line(f, [[d * -0.86, 2.18], [d * -2.72, 2.18]], 0.016, C.black);
    doorHandle(M, f, d * 0.70, 1.20, 0.19);
    battenburg(M, f, d > 0 ? -2.78 : -1.62, d > 0 ? 1.62 : 2.78, 0.82, 0.18, C.green, C.reflYellow, 0.32, { lift: 0.004 });
    M.text(f, "AMBULANCE", d * -1.62, 1.30, 0.17, C.green, { weight: 1.3 });
    firstAid(M, f, d * -1.62, 1.82, 0.40);
  }
  M.text("H", "AMBULANCE", 0, -2.56, 0.125, C.green, { weight: 1.3, miss: 1.2 });
  M.decal("F", [[-0.50, 0.70], [0.50, 0.70], [0.55, 0.90], [-0.55, 0.90]], C.black, { lift: 0.006, cut: 6, miss: 2.93 });
  for (let k = 0; k < 3; k++) M.decal("F", [[-0.48, 0.73 + k * 0.055], [0.48, 0.73 + k * 0.055], [0.48, 0.745 + k * 0.055], [-0.48, 0.745 + k * 0.055]], C.aluDull, { lift: 0.016, cut: 4, miss: 2.93 });
  mirror((s) => {
    headlamp(M, s, [0.57, 0.79], [0.87, 0.835], [0.90, 1.06], [0.60, 0.96], 2.8);
    M.flat().box(s * 0.36, 0.635, 2.955, 0.16, 0.045, 0.04, beacon(BLUE, s > 0 ? 0 : 1));
    M.box(s * 0.915, 1.12, -2.968, 0.10, 0.44, 0.05, C.lensRed, { ch: 0.012 });
    M.box(s * 0.915, 0.86, -2.968, 0.10, 0.07, 0.05, C.lensTurn);
    M.box(s * 0.72, 2.46, -2.94, 0.20, 0.10, 0.08, beacon(BLUE, s > 0 ? 1 : 0));
    M.box(s * 0.80, 2.60, 1.02, 0.02, 0.02, 0.02, C.black);
  });
  bumper(M, 3.00, 0.40, 0.62, 0.955, 0.52, C.plastic);
  bumper(M, -3.02, 0.40, 0.56, 0.97, 0.30, C.plastic, -1);
  mirror((s) => {
    M.rect("B", s * 0.42, 1.72, 0.62, 0.52, C.glass, { lift: 0.006, miss: 2.96 });
    M.line("B", [[s * 0.82, 0.60], [s * 0.82, 2.30], [0, 2.30]], 0.010, C.black, { miss: 2.96 });
  });
  M.line("B", [[0, 0.60], [0, 2.30]], 0.014, C.black, { lift: 0.010, miss: 2.96 });
  chevrons(M, 0, 0.80, 0.62, 1.40, C.reflRed, C.reflYellow, { n: 7, miss: 2.96, slope: 0.62 });
  M.rect("B", -0.09, 1.30, 0.06, 0.20, C.black, { lift: 0.022, miss: 2.96 });
  M.text("B", "AMBULANCE", 0, 2.08, 0.13, C.green, { weight: 1.3, miss: 2.96, lift: 0.008 });
  numberPlate(M, "B", 0.45, 0.50, "A1", { miss: 3.03 });
  // side step, roof vent, aerial
  mirror((s) => M.flat().box(s * 0.94, 0.36, 0.0, 0.14, 0.05, 1.62, C.plastic, { ch: 0.015 }));
  M.box(0, 2.64, -1.2, 0.46, 0.09, 0.62, C.trim, { ch: 0.03, tx: 0.86, tz: 0.9 });
  M.smooth().tube([[0.45, 2.60, 0.2], [0.45, 2.95, 0.06]], 0.008, C.black, 4);
  lightBar(M, 2.625, 0.92, 1.52, [BLUE, BLUE, CLEAR, BLUE, BLUE], { d: 0.30 });
  doorMirror(M, 1.00, 1.60, 1.88, 1.32);
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.235, { rimR: 0.21, style: "steel", rim: C.rim });
}

// ---------------------------------------------------------------- 4. rescue truck
function buildRescueTruck(M) {
  const S = SPECS.rescueTruck, zN = 3.27;
  const arches = [{ z: S.axF, y: 0.39, r: 0.46 }];
  const doors = [{ front: 2.24, rear: 1.16, y: 0.58, left: 5, right: 6, pane: -9 }];
  M.zones = doors;
  const { hw } = vanNose(M, {
    zNose: zN, cut: 1.03, arches, doors, screenFoot: 2.44, screenHead: 1.74, roof: 2.32, hood: 1.22, hwK: 1.0,
    rear: [[1.0, 2.32]], waist: [2.24, 1.32, 1.16],
    paintAt: (y, z, j) => (j === 0 ? C.plastic : j === 2 ? C.reflYellow : C.orange),
  });
  archFlare(M, hw, arches[0], 0.05, 0.03, C.plastic);
  underbody(M, 1.2, 0.30, 0.52, 1.0, 3.0, arches, 0.93);
  M.shell(0);
  for (const f of ["L", "R"]) {
    const d = f === "L" ? -1 : 1, s = f === "L" ? 1 : -1;
    M.bone = s > 0 ? 5 : 6;
    M.flat().decal(f, [[d * 2.16, 1.46], [d * 1.24, 1.42], [d * 1.24, 2.00], [d * 1.80, 2.00]], C.glass, { lift: 0.009 });
    doorHandle(M, f, d * 1.31, 1.24, 0.19);
    M.bone = 0;
    for (const z of [2.24, 1.16]) M.line(f, [[d * z, 0.60], [d * z, z > 1.5 ? 1.45 : 2.12]], 0.012, C.black, { lift: 0.007 });
  }
  // locker body, its skirt cut away round the rear wheels
  const X = 1.10, z1 = 0.98, z0 = -3.28, yb = 0.62, ym = 1.02, yt = 2.74, aw = S.axR;
  M.flat().box(0, (ym + yt) / 2, (z0 + z1) / 2, X * 2 - 0.02, yt - ym, z1 - z0, C.orange, { ch: 0.045 });
  for (const [a, b] of [[aw + 0.56, z1], [z0, aw - 0.56]]) M.box(0, (yb + ym) / 2 + 0.03, (a + b) / 2, X * 2 - 0.02, ym - yb + 0.06, b - a, C.orange, { ch: 0.03 });
  M.box(0, 0.56, -0.9, 1.0, 0.24, 4.6, C.chassis);
  M.box(0, 0.98, aw, X * 2 - 0.10, 0.10, 1.2, C.black);
  mirror((s) => {
    const face = s > 0 ? "L" : "R", d = s > 0 ? -1 : 1, x = s * (X - 0.004);
    // aluminium frames and ribbed roller shutters; the bay over the wheel is the short one
    for (const [z, w, y0] of [[0.38, 0.98, 0.74], [-0.66, 0.90, 0.74], [aw, 1.02, 1.20], [-2.80, 0.80, 0.74]]) {
      const h = 2.36 - y0, yc = (2.36 + y0) / 2;
      M.flat().box(x, yc, z, 0.03, h + 0.08, w + 0.08, C.alu);
      M.box(x + s * 0.006, yc, z, 0.03, h, w, C.aluDull);
      for (let k = 1; k * 0.13 < h; k++) M.box(x + s * 0.021, y0 + k * 0.13, z, 0.010, 0.016, w, C.steel);
      M.box(x + s * 0.034, y0 + 0.05, z, 0.025, 0.045, 0.42, C.black);
    }
    M.shell(0);
    M.flat().rect(face, d * -1.15, 2.555, 4.10, 0.215, C.reflYellow, { lift: 0.004, miss: X });
    M.text(face, "RESCUE", d * -1.15, 2.485, 0.145, C.letterRed, { weight: 1.35, lift: 0.008, miss: X });
    // wheel opening: liner and a raised lip
    M.smooth();
    const lip = [], well = [];
    for (let k = 0; k <= 14; k++) {
      const t = (k / 14) * Math.PI, c = Math.cos(t), q = Math.max(0, Math.sin(t)), P = (r, xx) => [s * xx, Math.max(yb, 0.42 + q * r), aw + c * r];
      lip.push([P(0.52, X - 0.06), P(0.52, X + 0.035), P(0.575, X + 0.035), P(0.60, X - 0.02)]);
      well.push([P(0.55, X - 0.01), P(0.55, 0.50)]);
    }
    M.loft(lip, C.plastic, { mirror: false, flip: s < 0 });
    M.loft(well, C.black, { mirror: false, flip: s < 0 });
    M.flat();
    for (const z of [0.92, -1.17, -3.24]) M.box(s * (X + 0.005), 2.415, z, 0.02, 0.045, 0.10, C.lensTurn);
    M.box(s * 0.98, 2.80, 0.80, 0.18, 0.11, 0.24, beacon(BLUE, s > 0 ? 0 : 1), { ch: 0.02 });
    M.box(s * 0.98, 2.80, -3.12, 0.18, 0.11, 0.24, beacon(BLUE, s > 0 ? 1 : 0), { ch: 0.02 });
    // nose lamps
    headlamp(M, s, [0.57, 0.80], [0.87, 0.845], [0.90, 1.07], [0.60, 0.97], 3.1);
    M.box(s * 0.36, 0.635, 3.275, 0.16, 0.045, 0.04, beacon(BLUE, s > 0 ? 0 : 1));
    M.box(s * 1.0, 0.95, -3.29, 0.12, 0.34, 0.04, C.lensRed, { ch: 0.012 });
    M.box(s * 1.0, 0.73, -3.29, 0.12, 0.07, 0.04, C.lensTurn);
    M.box(s * 0.98, 0.42, 1.70, 0.16, 0.05, 0.62, C.plastic, { ch: 0.012 });
  });
  M.shell(0);
  M.flat();
  M.decal("F", [[-0.50, 0.70], [0.50, 0.70], [0.55, 0.92], [-0.55, 0.92]], C.black, { lift: 0.006, cut: 6, miss: 3.25 });
  for (let k = 0; k < 3; k++) M.decal("F", [[-0.48, 0.735 + k * 0.058], [0.48, 0.735 + k * 0.058], [0.48, 0.75 + k * 0.058], [-0.48, 0.75 + k * 0.058]], C.aluDull, { lift: 0.016, cut: 4, miss: 3.25 });
  M.text("H", "RESCUE", 0, -2.86, 0.15, C.letterWhite, { weight: 1.3, miss: 1.2 });
  bumper(M, 3.32, 0.40, 0.62, 0.965, 0.52, C.plastic);
  // tail: roller shutter between chevron panels
  M.flat().box(0, 1.66, -3.292, 1.34, 1.52, 0.03, C.aluDull);
  for (let k = 1; k < 11; k++) M.box(0, 0.92 + k * 0.136, -3.310, 1.34, 0.016, 0.012, C.steel);
  M.box(0, 0.965, -3.318, 0.46, 0.05, 0.026, C.black);
  const ck = [[0.70, 1.055]];
  for (const [a, b] of ck) {
    const n = 11, h = 2.68 - 1.16, st = h / n * 1.24;
    for (const s of [1, -1]) for (let k = -1; k < n; k++) {
      const y0 = 1.16 + k * st, q = [[a, y0 + 0.22], [b, y0], [b, y0 + st], [a, y0 + st + 0.22]].map(([x, y]) => [s * x, clamp(y, 1.16, 2.68)]);
      M.decal("B", q, k % 2 ? C.reflRed : C.reflYellow, { lift: 0.004, miss: 3.28 });
    }
  }
  M.text("B", "RESCUE", 0, 2.50, 0.14, C.letterWhite, { weight: 1.3, lift: 0.006, miss: 3.28 });
  M.box(0, 0.56, -3.36, 2.10, 0.12, 0.22, C.chassis, { ch: 0.015 });
  M.box(0, 0.625, -3.36, 1.9, 0.012, 0.18, C.aluDull);
  numberPlate(M, "B", 0.50, 0.78, "R1", { miss: 3.28 });
  // roof: rail, ladder, floodlight mast
  mirror((s) => {
    M.smooth().tube([[s * 1.0, 2.74, 0.5], [s * 1.0, 2.80, 0.45], [s * 1.0, 2.80, -2.75], [s * 1.0, 2.74, -2.8]], 0.016, C.alu, 5);
    M.flat().box(s * 0.22 - 0.40, 2.83, -1.2, 0.045, 0.07, 3.5, C.alu);
  });
  for (let k = 0; k < 9; k++) M.box(-0.40, 2.83, -2.75 + k * 0.40, 0.42, 0.03, 0.03, C.alu);
  M.box(0.42, 2.86, -1.55, 0.62, 0.22, 1.5, C.aluDull, { ch: 0.02 });
  M.smooth().cyl(0.62, 2.83, 0.40, 0.045, 0.20, "y", C.black, 8);
  M.flat().box(0.62, 2.96, 0.40, 0.66, 0.15, 0.14, C.chassis, { ch: 0.015 });
  mirror((s) => M.box(0.62 + s * 0.17, 2.96, 0.478, 0.26, 0.11, 0.012, C.lensWork));
  lightBar(M, 2.375, 1.36, 1.44, [BLUE, BLUE, AMBER, BLUE, BLUE], { d: 0.28 });
  doorMirror(M, 1.00, 1.60, 2.10, 1.32);
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.235, { rimR: 0.215, style: "steel", rim: C.rimWhite });
  for (const [b, x] of [[3, 1], [4, -1]]) wheel(M, b, x * (S.track / 2 + 0.06), S.wheelR, S.axR, 0.225, { rimR: 0.215, style: "steel", rim: C.rimWhite, dual: 0.26 });
}

// ---------------------------------------------------------------- 5. crane flatbed
function buildCraneFlatbed(M) {
  const S = SPECS.craneFlatbed;
  // forward-control cab, skinned bottom to top
  const y0 = 0.62, zF = 4.22, zR = 2.32, W = 1.12;
  const lev = [[y0, zF - 0.06, W - 0.02], [0.86, zF, W], [1.02, zF + 0.005, W], [1.30, zF + 0.005, W], [1.52, zF - 0.005, W], [1.62, zF - 0.02, W], [2.02, zF - 0.10, W - 0.02], [2.36, zF - 0.17, W - 0.05],
    [2.50, zF - 0.22, W - 0.07], [2.64, zF - 0.32, W - 0.11], [2.70, zF - 0.50, W - 0.20]];
  const ring = ([y, f, w], k = 1) => {
    const r = 0.18;
    return [[0, y, f], [w * 0.6, y, f - 0.01], [w - r, y, f - 0.04], [w - r * 0.42, y, f - 0.09], [w - r * 0.1, y, f - 0.17], [w, y, f - 0.28],
      [w, y, 3.62], [w, y, 2.92], [w, y, 2.84], [w, y, zR + 0.05], [w - 0.04, y, zR], [0, y, zR]].map((v) => [v[0] * k, v[1], v[2]]);
  };
  const arch = { z: S.axF, y: 0.42, r: 0.55 };
  const rows = lev.map((l) => ring(l));
  rows.push(ring([2.735, zF - 0.72, W - 0.36]), ring([2.75, zF - 0.72, W - 0.36], 0));
  const isDoor = (i, j) => i >= 1 && i < 8 && (j === 5 || j === 6);
  const isGlass = (i, j) => (i >= 4 && i < 7 && j < 2) || (i >= 5 && i < 7 && (j === 5 || j === 6));
  const livery = (i, j) => (i === 2 && j >= 4 ? C.reflYellow : j < 5 && i >= 7 && i < 8 ? C.ink : i === 0 ? C.plastic : C.orange);
  M.smooth().loft(rows, (i, j) => (isDoor(i, j) ? C.cabin : isGlass(i, j) ? C.glass : j < 4 && i >= 4 && i < 7 ? C.ink : livery(i, j)));
  for (const s of [1, -1]) {
    M.bone = s > 0 ? 5 : 6;
    for (let i = 1; i < 8; i++) for (const j of [5, 6]) {
      const Q = [rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]], pt = isGlass(i, j) ? C.glass : livery(i, j);
      const q = Q.map((v) => [s * (v[0] + 0.004), v[1], v[2]]), w = Q.map((v) => [s * (v[0] - 0.05), v[1], v[2]]);
      if (s > 0) { M.quad(q[0], q[1], q[2], q[3], pt); M.quad(w[3], w[2], w[1], w[0], C.trim); } else { M.quad(q[3], q[2], q[1], q[0], pt); M.quad(w[0], w[1], w[2], w[3], C.trim); }
    }
    M.bone = 0;
  }
  // floor and wheel wells
  M.flat().box(0, 0.70, 3.24, 2.10, 0.14, 1.80, C.black);
  M.box(0, 0.80, -0.3, 0.86, 0.24, 7.6, C.chassis);
  M.shell(0);
  M.zones = [{ front: 3.94, rear: 2.92, y: 0.88, left: 5, right: 6 }];
  for (const f of ["L", "R"]) {
    const d = f === "L" ? -1 : 1, s = f === "L" ? 1 : -1;
    const pts = [];
    for (let k = 0; k <= 16; k++) { const t = (k / 16) * Math.PI; pts.push([d * (arch.z + Math.cos(t) * 0.56), Math.max(0.63, arch.y + Math.sin(t) * 0.56)]); }
    M.flat().decal(f, pts, C.black, { lift: 0.007, miss: W });
    M.smooth();
    const rr = [];
    for (let k = 0; k <= 16; k++) {
      const t = Math.PI * mix(0.09, 0.91, k / 16), c = Math.cos(t), q = Math.sin(t), P = (r, x) => [s * x, arch.y + q * r, arch.z + c * r];
      rr.push([P(0.535, W - 0.05), P(0.535, W + 0.05), P(0.60, W + 0.05), P(0.63, W - 0.01)]);
    }
    M.loft(rr, C.plastic, { mirror: false, flip: s < 0 });
    M.flat();
    for (const z of [3.94, 2.92]) M.line(f, [[d * z, z > 3.5 ? 1.02 : 0.88], [d * z, 2.42]], 0.010, C.black, { miss: W });
    M.bone = s > 0 ? 5 : 6;
    doorHandle(M, f, d * 3.06, 1.44, 0.20);
    M.bone = 0;
    M.text(f, "RECOVERY", d * 3.42, 1.12, 0.12, C.letterWhite, { weight: 1.3, lift: 0.008, miss: W });
    M.box(s * 1.05, 0.52, 3.86, 0.22, 0.05, 0.34, C.aluDull);
  }
  // face
  M.decal("F", [[-0.84, 0.98], [0.84, 0.98], [0.84, 1.40], [-0.84, 1.40]], C.ink, { lift: 0.008, cut: 14, cutV: 3, miss: zF });
  for (let k = 0; k < 4; k++) M.decal("F", [[-0.78, 1.03 + k * 0.095], [0.78, 1.03 + k * 0.095], [0.78, 1.065 + k * 0.095], [-0.78, 1.065 + k * 0.095]], C.trim, { lift: 0.022, cut: 14, miss: zF });
  bumper(M, zF + 0.10, 0.46, 0.90, W + 0.01, 0.42, C.plastic);
  mirror((s) => {
    M.flat().box(s * 0.80, 0.72, zF + 0.075, 0.38, 0.18, 0.06, C.black, { ch: 0.012 });
    M.box(s * 0.74, 0.72, zF + 0.108, 0.16, 0.12, 0.02, C.lensClear);
    M.box(s * 0.91, 0.72, zF + 0.106, 0.10, 0.12, 0.02, C.lensTurn);
    M.box(s * 0.40, 1.455, zF + 0.02, 0.17, 0.045, 0.04, beacon(AMBER, s > 0 ? 0 : 1));
    M.smooth().tube([[s * (W - 0.02), 2.42, 3.98], [s * (W + 0.17), 2.36, 4.10], [s * (W + 0.17), 1.72, 4.10], [s * (W - 0.02), 1.60, 4.00]], 0.016, C.black, 5);
    M.flat().box(s * (W + 0.17), 2.10, 4.08, 0.22, 0.46, 0.10, C.plastic, { ch: 0.03 });
    M.box(s * (W + 0.17), 2.10, 4.028, 0.18, 0.40, 0.006, C.chrome);
  });
  M.flat().box(0, 2.505, zF - 0.10, 1.90, 0.10, 0.24, C.ink, { ch: 0.02, tz: 0.6 });
  // deck
  const D0 = 1.62, D1 = -4.24, dy = 1.02;
  M.box(0, dy, (D0 + D1) / 2, 2.30, 0.10, D0 - D1, C.deck);
  for (let k = 0; k < 15; k++) M.box(0, dy + 0.054, D0 - 0.25 - k * 0.385, 2.18, 0.010, 0.045, C.steel);
  M.box(0, 1.46, D0 + 0.03, 2.30, 0.84, 0.06, C.orange, { ch: 0.012 });
  for (let k = -3; k <= 3; k++) M.box(k * 0.33, 1.46, D0 + 0.075, 0.05, 0.80, 0.03, C.deepRed);
  mirror((s) => {
    const f = s > 0 ? "L" : "R";
    M.box(s * 1.17, dy, (D0 + D1) / 2, 0.055, 0.15, D0 - D1, C.orange, { ch: 0.01 });
    for (let k = 0; k < 10; k++) M.box(s * 1.2, dy, D0 - 0.32 - k * 0.585, 0.008, 0.075, 0.30, k % 2 ? C.letterWhite : C.reflRed);
    // underslung lockers, tank, wheel guards
    M.box(s * 0.92, 0.70, 0.62, 0.46, 0.46, 1.10, C.aluDull, { ch: 0.02 });
    M.shell(0);
    M.line(f, [[(s > 0 ? -1 : 1) * 0.62, 0.50], [(s > 0 ? -1 : 1) * 0.62, 0.90]], 0.010, C.black, { miss: 1.15 });
    M.box(s * 1.155, 0.80, 0.90, 0.02, 0.04, 0.12, C.black); M.box(s * 1.155, 0.80, 0.34, 0.02, 0.04, 0.12, C.black);
    M.box(s * 0.92, 0.72, -2.90, 0.46, 0.40, 0.96, C.aluDull, { ch: 0.02 });
    M.box(s * 1.155, 0.80, -2.90, 0.02, 0.04, 0.12, C.black);
    M.smooth();
    const rows2 = [];
    for (let k = 0; k <= 10; k++) {
      const t = mix(0.14, 0.86, k / 10) * Math.PI, c = Math.cos(t), q = Math.sin(t), P = (r, x) => [s * x, 0.42 + q * r, S.axR + c * r];
      rows2.push([P(0.47, 0.60), P(0.50, 0.60), P(0.50, 1.17), P(0.44, 1.19), P(0.47, 1.17), P(0.47, 0.60)]);
    }
    M.loft(rows2, C.plastic, { mirror: false, flip: s < 0 });
    M.flat().box(s * 0.92, 0.30, S.axR - 0.60, 0.46, 0.34, 0.015, C.rubber, { rx: 0.08 });
    M.box(s * 0.98, 0.84, D1 - 0.015, 0.26, 0.13, 0.05, C.lensRed);
    M.box(s * 0.76, 0.84, D1 - 0.015, 0.14, 0.13, 0.05, C.lensTurn);
    // folded ramps
    M.box(s * 0.62, 1.12, -3.78, 0.42, 0.055, 0.66, C.steel, { ch: 0.012 });
    for (let k = 0; k < 4; k++) M.box(s * 0.62, 1.155, -3.56 - k * 0.145, 0.40, 0.02, 0.03, C.aluDull);
  });
  M.smooth().cyl(-0.93, 0.70, -0.36, 0.23, 0.62, "z", C.alu, 14, { ch: 0.02 });
  M.flat().box(0, 0.88, D1 - 0.01, 2.26, 0.20, 0.06, C.chassis);
  M.shell(0);
  chevrons(M, 0, 0.66, 0.80, 0.97, C.reflRed, C.reflYellow, { n: 5, miss: 4.28, slope: 0.4 });
  M.box(0, 0.50, D1 + 0.06, 2.2, 0.12, 0.10, C.chassis);
  numberPlate(M, "B", 0, 0.50, "C1", { miss: 4.23 });
  // outriggers: the beam slides out, the leg comes down (bones 9 and 10)
  M.box(0, 0.80, 1.98, 1.90, 0.20, 0.30, C.chassis);
  mirror((s) => {
    M.bone = s > 0 ? 9 : 10;
    // the bone stretches 2.33 times downward from y 0.80 as the leg extends, so these are drawn squat
    M.box(s * 0.76, 0.80, 1.98, 0.78, 0.066, 0.17, C.steel);
    M.box(s * 1.10, 0.695, 1.98, 0.13, 0.33, 0.15, C.red, { ch: 0.008 });
    M.box(s * 1.10, 0.62, 1.98, 0.09, 0.27, 0.10, C.steel);
    M.box(s * 1.10, 0.482, 1.98, 0.27, 0.034, 0.27, C.black);
    M.bone = 0;
  });
  // crane: post, column, two booms, extension, hook. Authored folded along the deck, each part on its own bone.
  const P = S.crane;
  M.flat().box(0, 1.12, 1.98, 0.56, 0.44, 0.42, C.deepRed, { ch: 0.03 });
  M.smooth().cyl(0, 1.44, 1.98, 0.17, 0.26, "y", C.steel, 14);
  M.bone = 11;
  M.flat().box(0, 1.98, 1.98, 0.34, 0.92, 0.36, C.red, { ch: 0.03 });
  M.box(0.25, 1.86, 1.98, 0.16, 0.44, 0.26, C.black, { ch: 0.02 });
  M.smooth().tube([[-0.20, 1.60, 1.90], [-0.26, 2.0, 1.86], [-0.18, 2.42, 1.92]], 0.022, C.black, 5);
  M.cyl(0, P.shoulder[1], P.shoulder[2], 0.12, 0.48, "x", C.chassis, 12, { ch: 0.02 });
  M.bone = 12; // main boom lies back along the deck, -Z
  M.flat().box(0, P.shoulder[1] + 0.02, P.shoulder[2] - P.main / 2, 0.24, 0.32, P.main + 0.22, C.red, { ch: 0.03 });
  M.box(0, P.shoulder[1] + 0.02, P.shoulder[2] - P.main * 0.5, 0.246, 0.09, 0.9, C.letterWhite);
  M.smooth().cyl(0, P.shoulder[1] - 0.22, P.shoulder[2] - 0.86, 0.062, 1.24, "z", C.steel, 8);
  M.cyl(0, P.elbow[1], P.elbow[2], 0.11, 0.42, "x", C.chassis, 12, { ch: 0.02 });
  M.bone = 13;
  M.flat().box(0, P.elbow[1], P.elbow[2] - P.jib / 2, 0.20, 0.26, P.jib, C.red, { ch: 0.025 });
  M.smooth().tube([[0.12, P.elbow[1] + 0.12, P.elbow[2] - 0.1], [0.13, P.elbow[1] + 0.17, P.elbow[2] - 0.9], [0.12, P.elbow[1] + 0.12, P.elbow[2] - P.jib + 0.1]], 0.016, C.black, 4);
  M.bone = 14;
  M.flat().box(0, P.elbow[1], P.elbow[2] - P.jib / 2 - 0.06, 0.15, 0.19, P.jib, C.aluDull, { ch: 0.02 });
  M.bone = 15;
  M.flat().box(0, P.elbow[1], P.elbow[2] - P.jib / 2 - 0.12, 0.105, 0.135, P.jib, C.steel, { ch: 0.015 });
  M.smooth().cyl(0, P.tip[1], P.tip[2], 0.055, 0.20, "x", C.chassis, 8);
  M.bone = 16; // hook block and the four-leg sling, hanging from the tip
  const [, ty, tz] = P.tip;
  M.smooth().tube([[0, ty, tz], [0, ty - 0.16, tz]], 0.018, C.steel, 5);
  M.flat().box(0, ty - 0.20, tz, 0.10, 0.14, 0.07, C.plantYellow, { ch: 0.012 });
  M.smooth().tube([[0, ty - 0.26, tz], [0.05, ty - 0.32, tz], [0.03, ty - 0.39, tz], [-0.03, ty - 0.38, tz]], 0.014, C.steel, 5);
  M.bone = 17;
  for (const [x, z] of [[0.42, 0.62], [-0.42, 0.62], [0.42, -0.62], [-0.42, -0.62]]) M.tube([[0, ty - 0.36, tz], [x, ty - 0.36 - P.sling, tz + z]], 0.016, C.strap, 5);
  M.bone = 0;
  lightBar(M, 2.79, 3.30, 1.60, [AMBER, AMBER, CLEAR, AMBER, AMBER], { d: 0.28 });
  beaconPot(M, 0.0, 2.755, 2.46, AMBER, 2, 0.07, 0.14);
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.25, { rimR: 0.245, style: "steel", rim: C.rimWhite });
  for (const [b, x] of [[3, 1], [4, -1]]) wheel(M, b, x * (S.track / 2 + 0.03), S.wheelR, S.axR, 0.24, { rimR: 0.245, style: "steel", rim: C.rimWhite, dual: 0.28 });
}

// ---------------------------------------------------------------- 6. telehandler
function buildTelehandler(M) {
  const S = SPECS.telehandler, B = S.boom;
  // chassis spine with a dropped belly
  plate(M, "x", [[1.66, 0.50], [1.74, 0.70], [1.60, 0.92], [0.70, 0.86], [0.52, 1.02], [-1.40, 1.06], [-1.86, 0.98], [-1.96, 0.66], [-1.82, 0.48], [-0.6, 0.40], [0.7, 0.40]], -0.40, 0.40, C.plantYellow);
  M.box(0, 0.485, 1.22, 1.30, 0.16, 0.20, C.chassis); M.box(0, 0.485, -1.17, 1.30, 0.16, 0.20, C.chassis);
  // engine pod on the right
  M.box(-0.64, 0.88, -0.02, 0.50, 0.62, 1.30, C.plantYellow, { ch: 0.06, tz: 0.88, tx: 0.92 });
  for (let k = 0; k < 6; k++) M.box(-0.893, 0.80 + k * 0.055, 0.10, 0.012, 0.022, 0.72, C.black);
  M.smooth().tube([[-0.62, 1.15, -0.45], [-0.62, 1.52, -0.45], [-0.62, 1.60, -0.53]], 0.035, C.black, 7);
  // cab on the left
  const cz = 0.15, cx = 0.60, cw = 0.33;
  M.flat().box(cx, 0.82, cz, cw * 2, 0.62, 1.34, C.ink, { ch: 0.03 });
  const post = (x, z0, z1) => M.box(x, 1.45, (z0 + z1) / 2, 0.045, 0.72, 0.05, C.ink);
  for (const x of [cx - cw + 0.03, cx + cw - 0.03]) { post(x, cz + 0.60, cz + 0.60); post(x, cz - 0.62, cz - 0.62); post(x, cz - 0.02, cz - 0.02); }
  M.box(cx, 1.45, cz, cw * 2 - 0.05, 0.68, 1.22, C.glass);
  M.box(cx, 1.835, cz, cw * 2 + 0.05, 0.07, 1.42, C.plantYellow, { ch: 0.025 });
  M.box(cx + cw + 0.004, 0.86, cz + 0.28, 0.012, 0.46, 0.58, C.plantYellow);
  M.box(cx, 0.42, cz + 0.26, 0.60, 0.05, 0.40, C.chassis); // step
  mirror((s) => M.box(cx + s * 0.22, 1.83, cz + 0.735, 0.14, 0.08, 0.05, C.lensWork));
  // mudguards
  for (const z of [S.axF, S.axR]) for (const s of [1, -1]) {
    M.smooth();
    const rows = [];
    for (let k = 0; k <= 8; k++) {
      const t = mix(0.16, 0.86, k / 8) * Math.PI, c = Math.cos(t), q = Math.sin(t), P = (r, x) => [s * x, S.wheelR + q * r, z + c * r];
      rows.push([P(0.56, 0.58), P(0.59, 0.58), P(0.59, 0.94), P(0.53, 0.955), P(0.56, 0.93), P(0.56, 0.58)]);
    }
    M.loft(rows, C.ink, { mirror: false, flip: s < 0 });
  }
  M.flat();
  M.box(0, 0.80, -1.975, 0.86, 0.36, 0.06, C.plantYellow, { ch: 0.02 });
  M.shell(0);
  chevrons(M, 0, 0.40, 0.64, 0.96, C.reflRed, C.reflYellow, { n: 5, miss: 2.0, slope: 0.7 });
  for (const f of ["R"]) M.text(f, "RECOVERY", 0.05, 0.655, 0.085, C.ink, { weight: 1.3, miss: 0.89 });
  mirror((s) => {
    M.box(s * 0.62, 0.78, -1.90, 0.16, 0.10, 0.06, C.lensRed);
    M.box(s * 0.30, 0.80, 1.70, 0.14, 0.10, 0.06, C.lensClear);
    M.box(s * 0.30, 1.16, B.pivot[2], 0.09, 0.42, 0.30, C.plantYellow, { ch: 0.02 });
  });
  beaconPot(M, cx, 1.88, cz - 0.42, AMBER, 2, 0.065, 0.13);
  doorMirror(M, 0.90, 1.52, cz + 0.74, 0.9);
  // boom (bone 9), inner boom (10), carriage and forks (11), sling (12)
  const [, by, bz] = B.pivot;
  M.bone = 9;
  M.flat().box(0, by, bz + B.outer / 2 - 0.1, 0.28, 0.34, B.outer + 0.2, C.plantYellow, { ch: 0.03 });
  M.box(0, by, bz + 1.5, 0.288, 0.11, 1.1, C.ink);
  M.smooth().cyl(0, by, bz, 0.10, 0.74, "x", C.steel, 10);
  M.bone = 10;
  M.flat().box(0, by, bz + B.outer / 2 + 0.22, 0.21, 0.26, B.outer, C.aluDull, { ch: 0.02 });
  const hz = B.head[2];
  M.box(0, by - 0.20, hz - 0.06, 0.26, 0.62, 0.24, C.ink, { ch: 0.03 });
  M.bone = 11;
  M.box(0, by - 0.50, hz + 0.10, 0.98, 0.12, 0.09, C.ink); M.box(0, by - 0.12, hz + 0.10, 0.98, 0.08, 0.07, C.ink);
  mirror((s) => {
    for (const x of [0.46, 0.16]) M.box(s * x, by - 0.30, hz + 0.10, 0.05, 0.46, 0.06, C.ink);
    M.box(s * 0.30, by - 0.38, hz + 0.16, 0.11, 0.42, 0.05, C.steel);
    M.box(s * 0.30, by - 0.575, hz + 0.68, 0.11, 0.045, 1.08, C.steel, { tz: 0.96 });
  });
  M.bone = 12;
  M.smooth();
  for (const [x, z] of [[0.42, 0.5], [-0.42, 0.5], [0.42, -0.5], [-0.42, -0.5]]) M.tube([[0, by - 0.60, hz + 0.7], [x, by - 1.5, hz + 0.7 + z]], 0.016, C.strap, 5);
  M.bone = 0;
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.31, { rimR: 0.255, style: "plant", rim: C.plantYellow, lugs: 13 });
}

// ---------------------------------------------------------------- 7. course car
function buildCourseCar(M) {
  const S = SPECS.courseCar;
  const base = curve([[0.20, 0.87], [0.42, 0.925], [0.64, 0.945], [0.80, 0.935], [0.95, 0.90]]);
  const plan = (z) => (z > 1.6 ? 1 - 0.22 * ((z - 1.6) / 0.80) ** 2.1 : z < -1.75 ? 1 - 0.13 * ((-1.75 - z) / 0.63) ** 2 : 1);
  const hw = (y, z) => base(y) * plan(z) + 0.022 * Math.exp(-(((z - S.axR) / 0.5) ** 2)) * (y > 0.4 ? 1 : 0.5);
  const arches = [{ z: S.axF, y: 0.35, r: 0.395 }, { z: S.axR, y: 0.35, r: 0.40 }];
  const top = curve([[-2.38, 0.88], [-2.30, 0.965], [-2.0, 0.985], [-1.6, 0.985], [-1.0, 0.95], [1.0, 0.91], [1.5, 0.86], [2.0, 0.755], [2.25, 0.665], [2.36, 0.58], [2.40, 0.48]]);
  lowerBody(M, {
    z: [2.40, 2.38, 2.33, 2.25, 2.1, 1.85, 1.6, 1.1, 0.5, 0, -0.6, -1.0, -1.6, -1.9, -2.1, -2.28, -2.35, -2.38],
    sill: (z) => (z > 1.9 ? 0.20 : z < -1.8 ? 0.30 : 0.21), top, hw, r: 0.065, crown: 0.03, arches,
    bands: [0.27, 0.50, 0.60, 0.74, 0.82],
    paint: (y, z, j) => (j === 0 ? C.plastic : j === 2 ? C.reflOrange : C.white),
  });
  underbody(M, 1.1, 0.15, 0.34, -2.2, 2.15, arches, 0.84);
  glasshouse(M, {
    levels: [{ y: 0.885, zF: 1.18, zR: -1.98, w: 0.865 }, { y: 0.93, zF: 1.09, zR: -1.90, w: 0.850 }, { y: 1.12, zF: 0.75, zR: -1.60, w: 0.780 },
      { y: 1.295, zF: 0.40, zR: -1.24, w: 0.695 }, { y: 1.345, zF: 0.25, zR: -1.08, w: 0.655 }, { y: 1.385, zF: 0.08, zR: -0.88, w: 0.585 }],
    glass: [1, 3], pillars: [-0.18], sidePanes: 2, rear: 0.17, front: 0.17, paint: C.white,
  });
  M.shell(0);
  M.flat();
  for (const f of ["L", "R"]) {
    const d = f === "L" ? -1 : 1;
    for (const [z, y0, y1] of [[0.94, 0.30, 0.88], [-0.18, 0.30, 0.90], [-1.02, 0.62, 0.92]]) M.line(f, [[d * z, y0], [d * z, y1]], 0.011, C.black, { lift: 0.007 });
    M.line(f, [[d * 0.94, 0.302], [d * -0.94, 0.302]], 0.011, C.black, { lift: 0.007 });
    doorHandle(M, f, d * -0.04, 0.838, 0.15);
    doorHandle(M, f, d * -0.86, 0.845, 0.15);
    M.text(f, "SAFETY CAR", d * -0.02, 0.632, 0.115, C.ink, { weight: 1.3 });
  }
  M.text("H", "SAFETY", 0, -1.82, 0.19, C.ink, { weight: 1.3, miss: 0.85 });
  M.decal("F", [[-0.52, 0.30], [0.52, 0.30], [0.44, 0.46], [-0.44, 0.46]], C.black, { lift: 0.006, cut: 6, miss: 2.39 });
  M.decal("F", [[-0.30, 0.505], [0.30, 0.505], [0.28, 0.55], [-0.28, 0.55]], C.black, { lift: 0.006, cut: 4, miss: 2.36 });
  mirror((s) => {
    headlamp(M, s, [0.44, 0.535], [0.78, 0.585], [0.83, 0.70], [0.46, 0.62], 2.2);
    M.decal("F", [[s * 0.60, 0.31], [s * 0.78, 0.33], [s * 0.76, 0.44], [s * 0.64, 0.42]], C.black, { lift: 0.012, cut: 9, cutV: 4, miss: 2.2 });
    M.decal("B", [[s * 0.36, 0.75], [s * 0.82, 0.745], [s * 0.82, 0.825], [s * 0.36, 0.83]], C.lensRed, { lift: 0.010, cut: 12, cutV: 2, miss: 2.3 });
    M.flat().box(s * 0.34, 0.475, 2.405, 0.15, 0.035, 0.03, beacon(AMBER, s > 0 ? 0 : 1));
    // swan-neck wing mounts, tail pipes
    M.box(s * 0.52, 1.09, -2.16, 0.022, 0.24, 0.12, C.black, { tz: 0.8, dz: -0.06 });
    M.box(s * 0.80, 1.235, -2.24, 0.016, 0.13, 0.32, C.black);
    M.smooth().cyl(s * 0.44, 0.33, -2.40, 0.048, 0.10, "z", C.chrome, 10);
  });
  bumper(M, 2.47, 0.155, 0.205, 0.89, 0.62, C.black, 1, 0.14);
  M.flat().box(0, 0.30, -2.36, 1.16, 0.18, 0.10, C.black, { ch: 0.02 });
  for (let k = -2; k <= 2; k++) M.box(k * 0.17, 0.25, -2.40, 0.016, 0.15, 0.12, C.black);
  M.box(0, 1.235, -2.24, 1.60, 0.028, 0.28, C.black, { ch: 0.008, rx: -0.12 });
  numberPlate(M, "B", 0, 0.60, "S1", { miss: 2.38 });
  chevrons(M, 0.27, 0.80, 0.50, 0.70, C.reflOrange, C.reflYellow, { n: 5, miss: 2.36, slope: 0.4 });
  lightBar(M, 1.455, -0.30, 1.12, [AMBER, AMBER, GREEN, CLEAR, GREEN, AMBER, AMBER], { d: 0.24 });
  M.smooth().tube([[0.0, 1.41, -0.86], [0.0, 1.52, -0.98]], 0.008, C.black, 4);
  doorMirror(M, 0.88, 0.985, 0.72, 0.82, C.white);
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.265, { rimR: 0.248, rim: C.rimDark });
}

// ---------------------------------------------------------------- the fleet
const CRANE = { shoulder: [0, 2.44, 1.98], main: 2.30, jib: 2.30, elbow: [0, 2.44, -0.32], tip: [0, 2.44, -2.76], ext: 2.0, sling: 1.05 };
const BOOM = { pivot: [0, 1.30, -1.62], outer: 3.0, head: [0, 1.30, 1.84], ext: 1.7 };
/** Sizes in metres, mass in kg. axF and axR are axle positions along +Z. seats: where people sit, by door bone. */
const SPECS = {
  firePickup: { L: 5.53, W: 1.90, H: 1.96, wheelbase: 3.085, track: 1.57, wheelR: 0.39, axF: 1.67, axR: -1.415, mass: 2450, vmax: 32, accel: 3.6, brake: 6, ayMax: 6, spring: 1.55, build: buildFirePickup, bones: 9, roll: 1 },
  medicalCar: { L: 4.86, W: 1.94, H: 1.89, wheelbase: 2.915, track: 1.65, wheelR: 0.38, axF: 1.55, axR: -1.365, mass: 2250, vmax: 34, accel: 4.4, brake: 6.5, ayMax: 6.5, spring: 1.7, build: buildMedicalCar, bones: 9, roll: 0.9 },
  ambulance: { L: 6.02, W: 2.02, H: 2.75, wheelbase: 3.665, track: 1.72, wheelR: 0.355, axF: 1.95, axR: -1.715, mass: 3400, vmax: 24, accel: 2.2, brake: 5, ayMax: 4, spring: 1.25, build: buildAmbulance, bones: 9, roll: 1.3 },
  rescueTruck: { L: 6.80, W: 2.22, H: 3.03, wheelbase: 3.90, track: 1.75, wheelR: 0.375, axF: 2.15, axR: -1.75, mass: 6200, vmax: 22, accel: 1.8, brake: 4.4, ayMax: 3.6, spring: 1.15, build: buildRescueTruck, bones: 9, roll: 1.25 },
  craneFlatbed: { L: 8.60, W: 2.40, H: 2.95, wheelbase: 4.60, track: 1.95, wheelR: 0.40, axF: 3.05, axR: -1.55, mass: 9000, vmax: 20, accel: 1.5, brake: 4, ayMax: 3.2, spring: 1.05, build: buildCraneFlatbed, bones: 18, roll: 1.1, crane: CRANE, tools: [17] },
  telehandler: { L: 4.90, W: 1.86, H: 2.02, wheelbase: 2.39, track: 1.53, wheelR: 0.485, axF: 1.22, axR: -1.17, mass: 5400, vmax: 8, accel: 1.4, brake: 3, ayMax: 2.5, spring: 1.6, build: buildTelehandler, bones: 13, roll: 0.5, boom: BOOM, tools: [12] },
  courseCar: { L: 4.88, W: 1.90, H: 1.58, wheelbase: 2.85, track: 1.61, wheelR: 0.345, axF: 1.46, axR: -1.39, mass: 1850, vmax: 45, accel: 6, brake: 9, ayMax: 9, spring: 2.0, build: buildCourseCar, bones: 9, roll: 0.55 },
};
const TAGS = {
  fire_pickup: "firePickup", medical_car: "medicalCar", ambulance: "ambulance", rescue_truck: "rescueTruck",
  crane_flatbed: "craneFlatbed", telehandler: "telehandler", course_car: "courseCar",
};
export const VEHICLE_KINDS = Object.freeze(Object.keys(SPECS));
export const VEHICLE_TAGS = Object.freeze({ ...TAGS });

const kindOf = (kind) => (SPECS[kind] ? kind : TAGS[kind] ?? null);
/** Size and handling data of a vehicle, by kind ("firePickup") or layout tag ("fire_pickup"). */
export function vehicleSpec(kind) { return SPECS[kindOf(kind)] ?? null; }

const _meshers = new Map();
function mesherOf(kind) {
  let m = _meshers.get(kind);
  if (!m) { m = new Mesher(); SPECS[kind].build(m); _meshers.set(kind, m); }
  return m;
}
/** Drop the build buffers once every geometry has been made. */
export function releaseVehicleBuilders() { _meshers.clear(); }

/** Merged geometry of a whole vehicle at rest. skinned adds the bone attributes the rescue director uses. */
export function vehicleGeometry(kind, { skinned = false } = {}) {
  const k = kindOf(kind);
  return k ? mesherOf(k).geometry({ skinned, without: skinned ? null : SPECS[k].tools }) : null;
}

/** Rest pivot of each bone, in vehicle space. */
export function vehicleBones(kind) {
  const S = vehicleSpec(kind);
  if (!S) return null;
  const x = S.track / 2, r = S.wheelR, out = [[0, 0, 0], [x, r, S.axF], [-x, r, S.axF], [x, r, S.axR], [-x, r, S.axR]];
  const hinge = DOOR_HINGES[kindOf(kind)];
  if (hinge) for (const h of hinge) out.push([h[0], h[1], h[2]], [-h[0], h[1], h[2]]);
  while (out.length < 9) out.push([0, 1, 0]);
  if (S.crane) out.push([0, 0.8, 1.98], [0, 0.8, 1.98], [0, 1.52, 1.98], S.crane.shoulder, S.crane.elbow, S.crane.elbow, S.crane.elbow, S.crane.tip, [0, S.crane.tip[1] - 0.36, S.crane.tip[2]]);
  if (S.boom) out.push(S.boom.pivot, S.boom.pivot, S.boom.head, [0, S.boom.pivot[1] - 0.6, S.boom.head[2] + 0.7]);
  return out;
}
const DOOR_HINGES = {
  firePickup: [[0.93, 0.9, 0.98], [0.93, 0.9, -0.04]],
  medicalCar: [[0.95, 0.9, 1.04], [0.95, 0.9, -0.03]],
  ambulance: [[0.99, 1.2, 2.02]],
  rescueTruck: [[0.99, 1.2, 2.24]],
  craneFlatbed: [[1.12, 1.4, 3.94]],
};

// ---------------------------------------------------------------- the shared shader
/** Lamp clock shared by every vehicle in the world. */
export const LAMP_TIME = { value: 0 };
/** One double flash every 1.4 s, left against right: 1.43 flashes a second per lamp and under 3 for a whole bar. */
export const BEACON_CYCLE = 1.4;

const ATMO = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };

/**
 * Paint, glass, rubber and lamps in one material. Each vehicle owns one (so its lamps are its own) but all of
 * them compile to a single program. uLamps: x headlamps, y tail lamps, z indicators, w work lights.
 * uBeacon: x brightness, y 0 double flash .. 1 slow pulse, z phase offset.
 */
export function createVehicleMaterial(applyWorldAtmosphere = null, { lights = 0, key = "ApexRescueFleet2026_v2" } = {}) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 1, metalness: 1 });
  const uLamps = { value: new THREE.Vector4(0, 0, 0, 0) };
  const uBeacon = { value: new THREE.Vector4(lights, 0, 0, 0) };
  mat.name = "Rescue fleet";
  mat.userData.hasAtmo = true; // already wired: scene-wide atmosphere passes must leave it alone
  mat.userData.uLamps = uLamps;
  mat.userData.uBeacon = uBeacon;
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (shader) => {
    if (typeof applyWorldAtmosphere === "function") applyWorldAtmosphere(shader, ATMO);
    shader.uniforms.uLamps = uLamps;
    shader.uniforms.uBeacon = uBeacon;
    shader.uniforms.uLampTime = LAMP_TIME;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aSurf;\nvarying vec4 vSurf;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSurf = aSurf;")
      // the atmosphere reads the world position before skinning; give it the real one
      .replace("#include <skinning_vertex>", `#include <skinning_vertex>${shader.vertexShader.includes("vAtmoWorldPos") ? "\nvAtmoWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;" : ""}`);
    const night = shader.fragmentShader.includes("uniform float uNightLampStrength;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec4 vSurf;
uniform vec4 uLamps;
uniform vec4 uBeacon;
uniform float uLampTime;
float beaconAt( float n ) {
  float right = mod( n, 3.0 );
  float ph = fract( uLampTime / ${BEACON_CYCLE.toFixed(2)} + uBeacon.z + ( right > 0.5 && right < 1.5 ? 0.5 : 0.0 ) );
  float dbl = step( ph, 0.055 ) + step( 0.115, ph ) * step( ph, 0.17 );
  float slow = smoothstep( 0.0, 0.12, ph ) * ( 1.0 - smoothstep( 0.30, 0.55, ph ) ) * 0.6;
  return uBeacon.x * mix( dbl, slow, uBeacon.y );
}`)
      // uBeacon.w thins the vehicle out in a dot pattern: it can arrive or go in the far distance without popping
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
if ( uBeacon.w > 0.001 && fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) < uBeacon.w * 1.02 ) discard;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = roughness * vSurf.x;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = metalness * vSurf.y;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
float lampCode = floor( vSurf.z * 255.0 + 0.5 );
if ( lampCode > 0.5 ) {
  float lampOn = lampCode < 1.5 ? uLamps.x * 5.5 : lampCode < 2.5 ? uLamps.y * 4.0 : lampCode < 3.5 ? uLamps.z * 4.5 : lampCode < 4.5 ? uLamps.w * 6.0
    : beaconAt( lampCode - 10.0 ) * 9.0;
  totalEmissiveRadiance += ( diffuseColor.rgb * 1.15 + 0.03 ) * lampOn;
}${night ? "\ntotalEmissiveRadiance += diffuseColor.rgb * vSurf.w * 0.16 * uNightLampStrength;" : ""}`);
  };
  return mat;
}

const _parked = { geo: new Map(), mat: new Map() };
/**
 * A parked vehicle for scenery: one mesh, no bones, origin on the ground under its centre, +Z forward.
 * Geometry and material are shared by every parked copy of the same kind, so only dispose them with the scene.
 */
export function createParkedVehicle(kind, { applyWorldAtmosphere = null, lights = 0 } = {}) {
  const k = kindOf(kind);
  if (!k) return null;
  let geo = _parked.geo.get(k);
  if (!geo) _parked.geo.set(k, (geo = vehicleGeometry(k)));
  let mat = _parked.mat.get(lights);
  if (!mat) _parked.mat.set(lights, (mat = createVehicleMaterial(applyWorldAtmosphere, { lights })));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Parked " + k;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.vehicle = k;
  mesh.userData.spec = SPECS[k];
  return mesh;
}

export const _test = { Mesher, C, paint };
export { Mesher, C as PAINT, beacon as beaconPaint, AMBER as BEACON_AMBER, BONE_NAMES };
