/**
 * fleet-kit.js: the workshop the service vehicles are built in. Shapes are collected as triangles with a paint, a bone,
 * a smoothing group and a place in the shared atlas (textures/fleet.webp), then welded into one indexed geometry.
 *
 * One vehicle is one mesh and one draw call. Triangles are drawn in the order solid, decal, glass, so that shut lines, lettering
 * and panes can blend over what lies under them.
 */
import * as THREE from "../vendor/three.module.js";

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** What a corner is, in aFleet.y: a pane, a person who only rides along, a slat of a roller shutter, a letter cut from a distance field. */
export const CODE = Object.freeze({ SOLID: 0, GLASS: 1, RIDER: 2, SHUTTER: 3, LETTER: 4 });
/** Shutters roll up to this height. */
export const SHUTTER_TOP = 2.36;
/** Lamp codes in aSurf.z: 1 headlamp, 2 tail lamp, 3 indicator, 4 work light, 10.. beacon modules (even left, odd right). */
export const LAMP = Object.freeze({ HEAD: 1, TAIL: 2, TURN: 3, WORK: 4, BEACON: 10 });

/** dirt: how readily road dirt shows, 0 inside. ao: how much sky it sees, for a pane how much it dims. coat: clear lacquer over the paint. */
export function paint(hex, rough = 0.42, metal = 0, o = {}) {
  return { r: lin((hex >> 16) / 255), g: lin(((hex >> 8) & 255) / 255), b: lin((hex & 255) / 255), rough, metal, lamp: 0, retro: 0, coat: 0, code: 0, ao: 1, dirt: 1, ...o };
}
const gloss = 0.40, lacquer = { coat: 1 }, inside = { dirt: 0, ao: 0.62 };
export const C = {
  white: paint(0xe6e9ea, gloss, 0, lacquer), orange: paint(0xf04a0a, gloss, 0, lacquer), red: paint(0xb01218, gloss, 0, lacquer), deepRed: paint(0x86100f, 0.3), yellow: paint(0xe9cf08, gloss, 0, lacquer),
  plantYellow: paint(0xe8a30a, 0.42, 0, lacquer), green: paint(0x0b7a40, 0.28, 0, { retro: 1 }), ink: paint(0x131619, 0.45), blackGloss: paint(0x0a0c0e, 0.22),
  letterRed: paint(0xb8141a, 0.35, 0, { retro: 1 }), letterWhite: paint(0xf2f4f4, 0.35, 0, { retro: 1 }), letterGreen: paint(0x0b7a40, 0.35, 0, { retro: 1 }), letterInk: paint(0x14171a, 0.4),
  reflYellow: paint(0xdfe21c, 0.32, 0, { retro: 1 }), reflOrange: paint(0xf2520f, 0.32, 0, { retro: 1 }), reflRed: paint(0xb8141a, 0.32, 0, { retro: 1 }), reflWhite: paint(0xe8ecee, 0.32, 0, { retro: 1 }),
  plastic: paint(0x1b1e21, 0.62), black: paint(0x070809, 0.85), well: paint(0x08090a, 0.95, 0, { ao: 0.3 }), chassis: paint(0x111417, 0.62), trim: paint(0x24282c, 0.6), rubber: paint(0x101112, 0.9),
  chrome: paint(0xc3c9ce, 0.10, 1), alu: paint(0xb4babf, 0.36, 0.9), aluDull: paint(0x969da2, 0.5, 0.75), steel: paint(0x7b8288, 0.40, 0.9), galv: paint(0x9ba2a7, 0.55, 0.6),
  rim: paint(0xb0b6bb, 0.26, 0.85), rimDark: paint(0x23272b, 0.32, 0.6), rimWhite: paint(0xd2d5d6, 0.32, 0.1), rimYellow: paint(0xe29a08, 0.3), brass: paint(0xb58a3a, 0.35, 0.9),
  mirror: paint(0xd8dde0, 0.03, 1, { dirt: 0 }), glass: paint(0x05080b, 0.04, 0, { code: CODE.GLASS, dirt: 0 }), shade: paint(0x05080b, 0.05, 0.2, { dirt: 0.2 }),
  liner: paint(0x4a4d50, 0.9, 0, inside), floor: paint(0x1c1e20, 0.9, 0, inside), cabin: paint(0x15171a, 0.8, 0, inside), photoIn: paint(0xffffff, 0.6, 0, { dirt: 0, ao: 0.75 }),
  hose: paint(0xd2a010, 0.55, 0, { dirt: 0.4 }), hoseRed: paint(0xa8161a, 0.5, 0, { dirt: 0.4 }), cable: paint(0x0c0d0f, 0.5), strap: paint(0xd0550f, 0.7), deck: paint(0x5c6367, 0.5, 0.6),
  wood: paint(0x9a6f3c, 0.8), white2: paint(0xffffff, 0.4), photo: paint(0xffffff, 0.12, 0, { dirt: 0.35 }), grey: paint(0xbfc4c7, 0.5), mudCol: paint(0xffffff, 0.95, 0, { dirt: 0 }),
  gap: paint(0xffffff, 0.8, 0, { dirt: 0 }), seal: paint(0xb0b0b0, 0.6, 0, { dirt: 0.5 }), lensClear: paint(0xc8d0d4, 0.08, 0.05, { lamp: LAMP.HEAD, dirt: 0.3 }), lensRed: paint(0x8a0a0c, 0.12, 0, { lamp: LAMP.TAIL }), lensTurn: paint(0xb35c08, 0.14, 0, { lamp: LAMP.TURN }),
  head: paint(0xffffff, 0.06, 0, { lamp: LAMP.HEAD, dirt: 0.3 }), tail: paint(0xffffff, 0.1, 0, { lamp: LAMP.TAIL, dirt: 0.4 }), work: paint(0xffffff, 0.15, 0, { lamp: LAMP.WORK, dirt: 0.2 }),
  skin: paint(0xb98767, 0.6, 0, { dirt: 0, ao: 0.8 }), hair: paint(0x2b1d15, 0.8, 0, { dirt: 0 }),
};
export const BLUE = 0x1c55d8, AMBER = 0xe08a10, CLEAR = 0xd6dde2, GREEN = 0x18b858;
export const beacon = (hex, n) => paint(hex, 0.10, 0, { lamp: LAMP.BEACON + n, dirt: 0.15 });
export const tinted = (p, o) => ({ ...p, ...o });

// ---------------------------------------------------------------- the atlas
/** Places in the 1024 x 1024 atlas: x, y, width, height. Those 1024 wide repeat along u; the last number is how many metres one round is. */
export const CELL = {
  gap: [0, 2, 1024, 20, 1.02], seal: [0, 26, 1024, 20, 1.02], rib: [0, 74, 1024, 24, 1.6], strap: [0, 102, 1024, 16, 1.6], slat: [0, 122, 1024, 28, 1.1], mesh: [0, 154, 1024, 40, 0.9],
  checker: [0, 198, 1024, 48, 2.0], diag: [0, 250, 1024, 28, 5], tread: [0, 282, 1024, 72, 1], side: [0, 358, 1024, 48, 1], louvre: [0, 410, 1024, 24, 1.6],
  screw: [6, 50, 20, 20], lockA: [2, 546, 128, 192], lockB: [134, 546, 128, 192], cabin: [266, 546, 180, 192], dash: [450, 546, 280, 187], seat: [734, 546, 112, 168], tailV: [850, 546, 88, 132], beacon: [942, 546, 80, 54],
  headA: [2, 742, 200, 124], headB: [206, 742, 194, 124], tailH: [404, 742, 200, 80], work: [608, 742, 152, 98], card: [764, 742, 170, 113],
  noStep: [2, 870, 90, 52], extinguisher: [96, 870, 90, 52], bar: [190, 870, 90, 52], tow: [284, 870, 90, 52], aid: [2, 926, 90, 52], ears: [96, 926, 90, 52], keepClear: [190, 926, 90, 52], diesel: [284, 926, 90, 52],
  mud: [382, 870, 256, 120], disc: [642, 870, 124, 124], plate: [770, 870, 150, 34], roundAmber: [770, 910, 60, 60], roundClear: [834, 910, 60, 60], roundRed: [898, 910, 60, 60], cloth: [770, 974, 100, 46],
};
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-/+&";
const ADV = [25.25, 25.5, 23, 26.75, 23.25, 22.25, 25.75, 28.25, 11.75, 12.75, 24.75, 19.75, 35.75, 28.75, 27.25, 24.75, 27.25, 26, 22.75, 22, 27.25, 25.25, 39, 24, 23.25, 22.5, ...Array(10).fill(23.5), 10.5, 17, 19.5, 23.25, 29.5];
const CAP = 28.5, BASE = 39.3; // capital height and base line in atlas pixels
const cellOf = (c) => (typeof c === "string" ? CELL[c] : c);

export const TAU = Math.PI * 2;
export const mix = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const both = (fn) => { fn(1); fn(-1); };
/** Piecewise-linear lookup through [x, y] pairs, x ascending. */
export function curve(table) {
  return (x) => {
    if (x <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) if (x <= table[i][0]) return mix(table[i - 1][1], table[i][1], (x - table[i - 1][0]) / (table[i][0] - table[i - 1][0]));
    return table[table.length - 1][1];
  };
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const unit2 = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
const CREASE = Math.cos((38 * Math.PI) / 180), BIN = 0.14;

/** Spray reaches the sills first; the tail collects what the wake sucks in, a roof only settled dust. */
function roadDirt(y, nz, ny) { const h = clamp((1.25 - y) / 0.95, 0, 1), tail = nz < -20000 ? 0.16 * clamp((2.4 - y) / 1.6, 0, 1) : 0, flat = ny > 26000 ? 0.05 : 0; return Math.min(1, 0.06 + 0.80 * h * h + tail + flat); }

export class Kit {
  /** far: the cheap shape seen from a distance. Small things leave themselves out. */
  constructor({ far = false } = {}) {
    this.far = far;
    this.p = []; this.t = []; this.k = []; this.b = []; this.g = []; this.l = []; this.d = []; this.s = [];
    this.bone = 0; this.group = 0; this._groups = 0; this.layer = 0; this._depth = 0;
    this.clean = 1; this.zones = null; this.back = null; this.plane = null; this._bins = null; this.moved = null; this.mirrored = false; this.loose = 0; this.small = 0;
  }
  get tris() { return this.k.length; }
  smooth() { this.group = (this._groups++ % 190) + 1; return this; }
  /** As smooth, for shapes with few corners: heads, helmets. */
  round() { this.group = 191 + (this._groups++ % 60); return this; }
  flat() { this.group = 0; return this; }
  /** Build something on a bone. */
  on_(bone, fn) { const b = this.bone; this.bone = bone; fn(); this.bone = b; return this; }

  tri(a, b, c, pt, ua, ub, uc) {
    const m = this.moved; if (m) { a = m(a); b = m(b); c = m(c); if (this.mirrored) { [b, c] = [c, b]; [ub, uc] = [uc, ub]; } }
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    if (ua) this.t.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]); else this.t.push(0, 0, 0, 0, 0, 0);
    this.k.push(pt); this.b.push(this.bone); this.g.push(this.group); this.l.push(pt.code === CODE.GLASS && this.layer < 2 ? 2 : this.layer); this.d.push(this.layer & 1 ? this._depth || 1 : 0); this.s.push(this.small);
  }
  quad(a, b, c, d, pt, ua, ub, uc, ud) {
    const same = (u, v) => Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]) + Math.abs(u[2] - v[2]) < 1e-6;
    if (!same(a, b) && !same(b, c) && !same(a, c)) this.tri(a, b, c, pt, ua, ub, uc);
    if (!same(a, c) && !same(c, d) && !same(a, d)) this.tri(a, c, d, pt, ua, uc, ud);
  }
  /** What nobody misses from 40 m away: it is left out of the index a vehicle is drawn with from there. */
  fine(fn) { const s = this.small; this.small = 1; fn(); this.small = s; return this; }
  /** Everything since triangle `from`, if all of it together is no bigger than a fist. */
  _tiny(from) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = from * 9; i < this.p.length; i++) { const v = this.p[i], k = i % 3; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    if (Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) < 0.14) this.s.fill(1, from); return this;
  }
  /** Something laid on what is already there. n: how far up in the pile. */
  decals(n, fn) { const l = this.layer, d = this._depth; this.layer = n > 4 ? 3 : 1; this._depth = n; fn(); this.layer = l; this._depth = d; return this; }

  /** Skin between neighbouring rows of points. paintAt(i, j) returns the paint of one cell, null for a hole; uvAt(i, j) its place in the atlas. */
  loft(rows, paintAt, { flip = false, mirror = false, uvAt = null } = {}) {
    const at = typeof paintAt === "function" ? paintAt : () => paintAt, n = rows[0].length, M = (v) => [-v[0], v[1], v[2]];
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < n - 1; j++) {
      const pt = at(i, j); if (!pt) continue;
      const a = rows[i][j], b = rows[i][j + 1], c = rows[i + 1][j + 1], d = rows[i + 1][j];
      const ua = uvAt && uvAt(i, j), ub = uvAt && uvAt(i, j + 1), uc = uvAt && uvAt(i + 1, j + 1), ud = uvAt && uvAt(i + 1, j);
      if (flip) this.quad(a, d, c, b, pt, ua, ud, uc, ub); else this.quad(a, b, c, d, pt, ua, ub, uc, ud);
      if (mirror) { if (flip) this.quad(M(a), M(b), M(c), M(d), pt, ua, ub, uc, ud); else this.quad(M(a), M(d), M(c), M(b), pt, ua, ud, uc, ub); }
    }
  }

  /** Box with optional chamfered edges and a tapered top. skip: faces nobody sees, of "x", "X", "y", "Y", "z", "Z" (capital: the positive side). */
  box(x, y, z, sx, sy, sz, pt, { ch = 0, tx = 1, tz = 1, dz = 0, ry = 0, rx = 0, rz = 0, skip = "" } = {}) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2, cy = Math.cos(ry), wy = Math.sin(ry), cx = Math.cos(rx), wx = Math.sin(rx), cz = Math.cos(rz), wz = Math.sin(rz);
    const put = (px, py, pz) => {
      const t = (py + hy) / (sy || 1); let qx = px * mix(1, tx, t), qy = py, qz = pz * mix(1, tz, t) + dz * t;
      if (rz) { const a = qx * cz - qy * wz; qy = qx * wz + qy * cz; qx = a; }
      if (rx) { const a = qy * cx - qz * wx; qz = qy * wx + qz * cx; qy = a; }
      if (ry) { const a = qx * cy + qz * wy; qz = -qx * wy + qz * cy; qx = a; }
      return [x + qx, y + qy, z + qz];
    };
    const c = this.far ? 0 : Math.min(ch, hx * 0.9, hy * 0.9, hz * 0.9), mid = put(0, 0, 0), from = this.tris;
    const face = (...q) => {
      const n = cross([q[1][0] - q[0][0], q[1][1] - q[0][1], q[1][2] - q[0][2]], [q[2][0] - q[0][0], q[2][1] - q[0][1], q[2][2] - q[0][2]]);
      if (n[0] * (q[0][0] - mid[0]) + n[1] * (q[0][1] - mid[1]) + n[2] * (q[0][2] - mid[2]) < 0) q.reverse();
      if (q.length === 3) this.tri(q[0], q[1], q[2], pt); else this.quad(q[0], q[1], q[2], q[3], pt);
    };
    const corner = (s, ax) => { const v = [s[0] * hx, s[1] * hy, s[2] * hz]; for (let k = 0; k < 3; k++) if (k !== ax) v[k] -= s[k] * c; return put(v[0], v[1], v[2]); };
    for (let ax = 0; ax < 3; ax++) for (const sg of [1, -1]) {
      if (skip.includes(sg > 0 ? "XYZ"[ax] : "xyz"[ax])) continue;
      const u = (ax + 1) % 3, v = (ax + 2) % 3;
      face(...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => { const s = [0, 0, 0]; s[ax] = sg; s[u] = a; s[v] = b; return corner(s, ax); }));
    }
    if (c > 0) {
      for (let ax = 0; ax < 3; ax++) {
        const u = (ax + 1) % 3, v = (ax + 2) % 3;
        for (const [a, b] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
          if (skip.includes((a > 0 ? "XYZ" : "xyz")[u]) || skip.includes((b > 0 ? "XYZ" : "xyz")[v])) continue;
          const s0 = [0, 0, 0], s1 = [0, 0, 0]; s0[ax] = -1; s1[ax] = 1; s0[u] = s1[u] = a; s0[v] = s1[v] = b;
          face(corner(s0, u), corner(s1, u), corner(s1, v), corner(s0, v));
        }
      }
      if (c > 0.008) for (const a of [1, -1]) for (const b of [1, -1]) for (const e of [1, -1]) { const s = [a, b, e]; face(corner(s, 0), corner(s, 1), corner(s, 2)); }
    }
    return this._tiny(from);
  }

  /** Solid of revolution about an axis through (x, y, z). prof = [radius, offset along the axis] pairs, low to high offset. */
  lathe(x, y, z, axis, prof, n, paintAt, { from = 0, to = TAU, uvAt = null } = {}) {
    if (this.far) { if (Math.max(...prof.map((q) => q[0])) < 0.07) return this; n = Math.min(n, 6); } const start = this.tris;
    const rows = prof.map(([r, o]) => {
      const row = [];
      for (let k = 0; k <= n; k++) {
        const a = k === n && to - from > 6.28 ? from : from + ((to - from) * k) / n, c = Math.cos(a) * r, s = Math.sin(a) * r;
        row.push(axis === "x" ? [x + o, y + c, z + s] : axis === "y" ? [x + s, y + o, z + c] : [x + c, y + s, z + o]);
      }
      return row;
    });
    this.loft(rows, paintAt, { uvAt: uvAt && ((i, k) => uvAt(i, k / n)) });
    return this._tiny(start);
  }
  cyl(x, y, z, r, len, axis, pt, n = 12, { r2 = r, cap = pt, ch = 0, open = false } = {}) {
    const h = len / 2, P = ch ? [[0, -h], [r - ch, -h], [r, -h + ch], [r2, h - ch], [r2 - ch, h], [0, h]] : [[0, -h], [r, -h], [r2, h], [0, h]], q = open ? P.slice(1, -1) : P;
    return this.lathe(x, y, z, axis, q, n, (i) => (!open && (i === 0 || i === q.length - 2) ? cap : pt));
  }
  /** Round bar, hose or cable through a list of points. cell: a pattern that repeats along it. */
  tube(pts, r, pt, n = 6, cell = null) {
    if (this.far) { if (r < 0.02) return this; n = 3; }
    let side = null, len = 0; const L = [];
    const rows = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], t = norm3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      if (!side) side = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : norm3([t[2], 0, -t[0]]);
      const u = norm3(cross(cross(t, side), t)), v = cross(t, u), row = []; side = u;
      if (i) len += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], p[2] - pts[i - 1][2]); L.push(len);
      for (let k = 0; k <= n; k++) { const w = (k === n ? 0 : k / n) * TAU, c = Math.cos(w) * r, s = Math.sin(w) * r; row.push([p[0] + u[0] * c + v[0] * s, p[1] + u[1] * c + v[1] * s, p[2] + u[2] * c + v[2] * s]); }
      return row;
    });
    const K = cell && cellOf(cell);
    this.loft(rows, pt, { uvAt: K ? (i, k) => [L[i] / K[4], (K[1] + 1 + (K[3] - 2) * (k / n)) / 1024] : null });
    return this;
  }
  /** Extruded outline: pts = [a, b] in the plane across `axis`. */
  plate(axis, pts, lo, hi, pt, { rim = pt } = {}) {
    const P = (a, b, t) => (axis === "x" ? [t, b, a] : axis === "y" ? [a, t, b] : [a, b, t]); let area = 0;
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
    const q = (axis === "z" ? 1 : -1) * Math.sign(area) > 0 ? pts : pts.slice().reverse();
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(q.map((v) => new THREE.Vector2(v[0], v[1])), [])) { this.tri(P(...q[a], hi), P(...q[b], hi), P(...q[c], hi), pt); this.tri(P(...q[a], lo), P(...q[c], lo), P(...q[b], lo), pt); }
    for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; this.quad(P(...a, lo), P(...b, lo), P(...b, hi), P(...a, hi), rim); }
    return this;
  }
  /** A flat picture anywhere: middle, direction to the right and up as its reader sees them, size. */
  sheet(o, right, up, w, h, pt, cell = null, { flip = false, crop = null } = {}) {
    const r = norm3(right), u = norm3(up), P = (a, b) => [o[0] + r[0] * w * a + u[0] * h * b, o[1] + r[1] * w * a + u[1] * h * b, o[2] + r[2] * w * a + u[2] * h * b];
    const U = cell ? (s, t) => this.uv(cell, flip ? 1 - s : s, t, crop) : () => null;
    this.quad(P(-0.5, -0.5), P(0.5, -0.5), P(0.5, 0.5), P(-0.5, 0.5), pt, U(0, 1), U(1, 1), U(1, 0), U(0, 0));
    return this;
  }
  /** Same, with a strip of the atlas stacked upwards as often as it needs to be: checker plate, mesh, shutter slats. */
  tiled(o, right, up, w, h, pt, cell, each) {
    const K = cellOf(cell), r = norm3(right), u = norm3(up), n = this.far ? 1 : Math.max(1, Math.round(h / each)), P = (a, b) => [o[0] + r[0] * w * a + u[0] * h * b, o[1] + r[1] * w * a + u[1] * h * b, o[2] + r[2] * w * a + u[2] * h * b];
    for (let k = 0; k < n; k++) { const a = -0.5 + k / n, b = -0.5 + (k + 1) / n, v0 = (K[1] + K[3] - 0.7) / 1024, v1 = (K[1] + 0.7) / 1024, u0 = 0.13, u1 = u0 + w / K[4]; this.quad(P(-0.5, a), P(0.5, a), P(0.5, b), P(-0.5, b), pt, [u0, v0], [u1, v0], [u1, v1], [u0, v1]); }
    return this;
  }
  /** Place in the atlas: s to the right, t down, both 0..1 within the cell or a part of it. */
  uv(cell, s, t, crop = null) {
    const K = cellOf(cell); if (crop) { s = mix(crop[0], crop[2], s); t = mix(crop[1], crop[3], t); }
    return [(K[0] + 0.8 + (K[2] - 1.6) * s) / 1024, (K[1] + 0.8 + (K[3] - 1.6) * t) / 1024];
  }

  // -------------------------------------------------------------- things laid on a shell
  /** Everything built since `from` becomes the surface that decals are projected onto. */
  shell(from = 0) {
    const B = (this._bins = [new Map(), new Map(), new Map()]), p = this.p;
    for (let t = from; t < this.tris; t++) {
      if (this.l[t] === 1 || this.l[t] === 3) continue;
      const o = t * 9;
      for (let ax = 0; ax < 3; ax++) {
        const u = ax === 0 ? 1 : 0, v = ax === 1 ? 2 : ax === 0 ? 2 : 1;
        const u0 = Math.floor(Math.min(p[o + u], p[o + 3 + u], p[o + 6 + u]) / BIN), u1 = Math.floor(Math.max(p[o + u], p[o + 3 + u], p[o + 6 + u]) / BIN), v0 = Math.floor(Math.min(p[o + v], p[o + 3 + v], p[o + 6 + v]) / BIN), v1 = Math.floor(Math.max(p[o + v], p[o + 3 + v], p[o + 6 + v]) / BIN);
        for (let a = u0; a <= u1; a++) for (let b = v0; b <= v1; b++) { const k = a * 1000 + b, l = B[ax].get(k); if (l) l.push(t); else B[ax].set(k, [t]); }
      }
    }
    return this;
  }
  /** Outermost surface along one axis. ax 0 reads x at (y, z); ax 2 reads z at (x, y); ax 1 reads y at (x, z). */
  surf(ax, sg, a, b) {
    const l = this._bins[ax].get(Math.floor(a / BIN) * 1000 + Math.floor(b / BIN)); if (!l) return -Infinity;
    const p = this.p, u = ax === 0 ? 1 : 0, v = ax === 1 ? 2 : ax === 0 ? 2 : 1; let best = -Infinity;
    for (const t of l) {
      const o = t * 9, au = p[o + u], av = p[o + v], bu = p[o + 3 + u], bv = p[o + 3 + v], cu = p[o + 6 + u], cv = p[o + 6 + v], d = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (Math.abs(d) < 1e-10) continue;
      const s = ((a - au) * (cv - av) - (cu - au) * (b - av)) / d, w = ((bu - au) * (b - av) - (a - au) * (bv - av)) / d;
      if (s < -1e-4 || w < -1e-4 || s + w > 1.0002) continue;
      const h = (p[o + ax] + s * (p[o + 3 + ax] - p[o + ax]) + w * (p[o + 6 + ax] - p[o + ax])) * sg; if (h > best) best = h;
    }
    return best;
  }
  /** A point on a face, in reading coordinates: u to the reader's right, v up. L left, R right, F front, B back, H bonnet read from the front, T roof read from behind. */
  at(face, u, v, lift, miss) {
    if (this.plane !== null) { const s = face === "F" ? 1 : -1; return [s * u, v, s * (this.plane + lift)]; }
    if (face === "L" || face === "R") { const s = face === "L" ? 1 : -1, z = -s * u, h = this.surf(0, s, v, z); return [s * ((h > -9 ? h : miss) + lift), v, z]; }
    if (face === "H") { const h = this.surf(1, 1, u, -v); return [u, (h > -9 ? h : miss) + lift, -v]; }
    if (face === "T") { const h = this.surf(1, 1, -u, v); return [-u, (h > -9 ? h : miss) + lift, v]; }
    const s = face === "F" ? 1 : -1, x = s * u, h = this.surf(2, s, x, v); return [x, v, s * ((h > -9 ? h : miss) + lift)];
  }
  /** Lay things on a flat front or tail plane at distance z instead of on the shell. */
  onPlane(z, fn) { this.plane = z; fn(); this.plane = null; return this; }
  _swing(face, v, fn) { // what lies on a door swings with it
    const bone = this.bone; let on = null;
    if (!bone && this.back && face === "B") { let x = 0, y = 0; for (const q of v) { x += q[0] / v.length; y += q[1] / v.length; } if (Math.abs(x) > 0.012 && Math.abs(x) < this.back.x && y > this.back.y && y < this.back.top) this.bone = x > 0 ? 7 : 8; }
    if (!bone && this.zones && (face === "L" || face === "R")) { let z = 0, y = 0; for (const q of v) { z += q[2] / v.length; y += q[1] / v.length; } for (const d of this.zones) if (z < d.front - 0.012 && z > d.rear + 0.012 && y > d.y + 0.012) { this.bone = face === "L" ? d.left : d.right; on = d; } }
    if (!on) { fn(); this.bone = bone; return; }
    // and ends where the door ends: people walk past it by its size
    const was = v.map((q) => [q[1], q[2]]); for (const q of v) { q[1] = Math.max(on.y, Math.min(on.top ?? 9, q[1])); q[2] = Math.max(on.rear, Math.min(on.front, q[2])); }
    fn(); this.bone = bone; v.forEach((q, i) => { q[1] = was[i][0]; q[2] = was[i][1]; });
  }
  /** Cut a patch until no edge of it dives below the skin. */
  _follow(face, q, cut, cutV, miss) {
    const ax = face === "L" || face === "R" ? 0 : face === "H" || face === "T" ? 1 : 2, sg = face === "R" || face === "B" ? -1 : 1, tol = this.loose || (this._depth === 1 ? 0.002 : 0.005), out = (s, t) => this.at(face, mix(mix(q[0][0], q[1][0], s), mix(q[3][0], q[2][0], s), t), mix(mix(q[0][1], q[1][1], s), mix(q[3][1], q[2][1], s), t), 0, miss)[ax] * sg;
    let eu = 0, ev = 0;
    for (let turn = 0; turn < 6; turn++) {
      eu = ev = 0; for (const t of [0.04, 0.5, 0.96]) for (let i = 0; i < cut; i++) { const a = out(i / cut, t), b = out((i + 1) / cut, t); for (const k of [0.25, 0.5, 0.75]) eu = Math.max(eu, out((i + k) / cut, t) - mix(a, b, k)); }
      for (const s of [0.04, 0.5, 0.96]) for (let j = 0; j < cutV; j++) { const a = out(s, j / cutV), b = out(s, (j + 1) / cutV); for (const k of [0.25, 0.5, 0.75]) ev = Math.max(ev, out(s, (j + k) / cutV) - mix(a, b, k)); }
      if (eu > tol && eu < 0.2 && cut < 12) cut = Math.min(12, cut * 2); else if (ev > tol && ev < 0.2 && cutV < 8) cutV *= 2; else break;
    }
    return [cut, cutV, Math.min(0.006, Math.max(eu, ev))];
  }
  /** Four-cornered patch on a face, corners from bottom left against the clock. cut, cutV: pieces across and up, to follow a curve. */
  patch(face, q, pt, { cell = null, lift = 0.0015, miss = 1, cut = 1, cutV = 1, flip = false, crop = null, uv = null, stay = 0, skip = 0 } = {}) {
    if (this.far) { cut = Math.min(cut, 2); cutV = 1; } else if (this.plane === null) { let dive; [cut, cutV, dive] = this._follow(face, q, cut, cutV, miss); lift = Math.max(lift, 0.0006 + 0.0012 * (this.layer & 1 ? this._depth : 0)) + dive; }
    let area = 0; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; area += a[0] * b[1] - b[0] * a[1]; }
    const P = [], T = [], rev = area < 0;
    for (let j = 0; j <= cutV; j++) for (let i = 0; i <= cut; i++) {
      const s = i / cut, t = j / cutV, u = mix(mix(q[0][0], q[1][0], s), mix(q[3][0], q[2][0], s), t), v = mix(mix(q[0][1], q[1][1], s), mix(q[3][1], q[2][1], s), t);
      P.push(this.at(face, u, v, lift, miss)); T.push(uv ? [mix(mix(uv[0][0], uv[1][0], s), mix(uv[3][0], uv[2][0], s), t), mix(mix(uv[0][1], uv[1][1], s), mix(uv[3][1], uv[2][1], s), t)] : cell ? this.uv(cell, flip ? 1 - s : s, 1 - t, crop) : null);
    }
    if (stay) { const k = face === "L" || face === "R" ? 0 : 2, m = Math.max(...P.map((v) => Math.abs(v[k]))); for (const v of P) if (Math.abs(v[k]) < m - stay) v[k] = Math.sign(v[k]) * (m - 0.012); } // not into the wheel house
    const w = cut + 1;
    for (let j = 0; j < cutV; j++) for (let i = 0; i < cut; i++) { const a = j * w + i, b = a + 1, c = b + w, d = a + w; if (skip) { const h = [a, b, c, d].map((k) => Math.abs(P[k][0])); if (Math.max(...h) - Math.min(...h) > skip) continue; } this._swing(face, [P[a], P[b], P[c], P[d]], () => (rev ? this.quad(P[a], P[d], P[c], P[b], pt, T[a], T[d], T[c], T[b]) : this.quad(P[a], P[b], P[c], P[d], pt, T[a], T[b], T[c], T[d]))); }
    return this;
  }
  rect(face, u, v, w, h, pt, o) { return this.patch(face, [[u - w / 2, v - h / 2], [u + w / 2, v - h / 2], [u + w / 2, v + h / 2], [u - w / 2, v + h / 2]], pt, o); }
  /** Strip of the atlas along [u, v] points with mitred corners: shut lines, window rubbers, trim. */
  line(face, pts, width, pt, cell = "gap", { closed = false, lift = 0.0012, miss = 1, step = 0.5 } = {}) {
    if (this.far) return this;
    const Q = [], n0 = pts.length, K = cell && cellOf(cell);
    for (let i = 0; i < n0 - (closed ? 0 : 1); i++) { const a = pts[i], b = pts[(i + 1) % n0], c = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); for (let k = 0; k < c; k++) Q.push([mix(a[0], b[0], k / c), mix(a[1], b[1], k / c)]); }
    if (!closed) Q.push(pts[n0 - 1]);
    const n = Q.length, L = [], R = [], D = []; let len = 0;
    for (let i = 0; i < n; i++) {
      const pr = i ? Q[i - 1] : closed ? Q[n - 1] : null, nx = i < n - 1 ? Q[i + 1] : closed ? Q[0] : null, q = Q[i], d0 = pr ? unit2(q[0] - pr[0], q[1] - pr[1]) : unit2(nx[0] - q[0], nx[1] - q[1]), d1 = nx ? unit2(nx[0] - q[0], nx[1] - q[1]) : d0, t = unit2(d0[0] + d1[0], d0[1] + d1[1]);
      const m = Math.min(1.8, 1 / Math.max(0.4, t[0] * d0[0] + t[1] * d0[1])) * width * 0.5;
      if (i) len += Math.hypot(q[0] - Q[i - 1][0], q[1] - Q[i - 1][1]); D.push(len); L.push([q[0] - t[1] * m, q[1] + t[0] * m]); R.push([q[0] + t[1] * m, q[1] - t[0] * m]);
    }
    const V = K && [(K[1] + 0.6) / 1024, (K[1] + K[3] - 0.6) / 1024], U = K && (K[4] || 1);
    for (let i = 0; i < n - (closed ? 0 : 1); i++) { const j = (i + 1) % n, u0 = 0.05 + D[i] / (U || 1), u1 = 0.05 + (j ? D[j] : len + Math.hypot(Q[0][0] - Q[i][0], Q[0][1] - Q[i][1])) / (U || 1); this.patch(face, [R[i], R[j], L[j], L[i]], pt, { lift, miss, skip: face === "L" || face === "R" ? 0.1 : 0, uv: K && [[u0, V[1]], [u1, V[1]], [u1, V[0]], [u0, V[0]]] }); }
    return this;
  }
  /** Block capitals, centred on u, standing on v, h high. fit: no wider than this, smaller if need be. */
  text(face, str, u, v, h, pt, { gap = 0, lift = 0.0018, miss = 1, wide = 1, slant = 0, cut = 1, cutV = 1, fit = 0 } = {}) {
    if (this.far || !str) return this;
    let s = h / CAP; const p = { ...pt, code: CODE.LETTER }, wOf = (ch) => (ch === " " ? 11 : ADV[GLYPHS.indexOf(ch)]) * wide + gap; let w = 0; for (const ch of str) w += wOf(ch); if (fit && w * s > fit) { v += (CAP * (s - fit / w)) / 2; s = fit / w; }
    let x = u - (w * s) / 2; const y0 = v - (50 - BASE) * s, y1 = v + BASE * s;
    for (const ch of str) {
      const i = GLYPHS.indexOf(ch), a = wOf(ch);
      if (i >= 0) { const K = [2 + (i % 26) * 39, 438 + Math.floor(i / 26) * 52, 38, 50], m = x + ((a - gap) * s) / 2, hw = 19 * s * wide, k0 = (y0 - v) * slant, k1 = (y1 - v) * slant; this.patch(face, [[m - hw + k0, y0], [m + hw + k0, y0], [m + hw + k1, y1], [m - hw + k1, y1]], p, { cell: K, lift, miss, cut, cutV }); }
      x += a * s;
    }
    return this;
  }
  /** The same letters on a free plane. */
  words(o, right, up, str, h, pt, fit = 0) {
    if (this.far || !str) return this;
    let s = h / CAP; const p = { ...pt, code: CODE.LETTER }, r = norm3(right), q = norm3(up); let w = 0; for (const ch of str) w += ch === " " ? 11 : ADV[GLYPHS.indexOf(ch)]; if (fit && w * s > fit) s = fit / w;
    let x = (-w * s) / 2; for (const ch of str) { const i = GLYPHS.indexOf(ch), a = ch === " " ? 11 : ADV[i]; if (i >= 0) { const m = x + (a * s) / 2, y = (BASE - 25) * s; this.sheet([0, 1, 2].map((k) => o[k] + r[k] * m + q[k] * y), r, q, 38 * s, 50 * s, p, [2 + (i % 26) * 39, 438 + Math.floor(i / 26) * 52, 38, 50]); } x += a * s; }
    return this;
  }
  /** Raised frame along a closed line on a face: lamp bezels, grille surrounds, window frames. open: a bar along the line instead. */
  frame(face, pts, width, height, pt, { miss = 1, step = 0.4, base = 0, open = false } = {}) {
    if (this.far) return this;
    const Q = []; for (let i = 0; i < pts.length - (open ? 1 : 0); i++) { const a = pts[i], b = pts[(i + 1) % pts.length], c = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); for (let k = 0; k < c; k++) Q.push([mix(a[0], b[0], k / c), mix(a[1], b[1], k / c)]); }
    let area = 0; if (open) Q.push(pts[pts.length - 1]); else for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; area += a[0] * b[1] - b[0] * a[1]; } if (area < 0) Q.reverse();
    const n = Q.length - (open ? 1 : 0), N = Q.length, rows = [];
    for (let i = 0; i <= n; i++) {
      const q = Q[i % N], pr = open && !i ? null : Q[(i + N - 1) % N], nx = open && i === n ? null : Q[(i + 1) % N], e0 = pr && unit2(q[0] - pr[0], q[1] - pr[1]), e1 = nx && unit2(nx[0] - q[0], nx[1] - q[1]), d0 = e0 || e1, d1 = e1 || e0, t = unit2(d0[0] + d1[0], d0[1] + d1[1]), m = Math.min(1.8, 1 / Math.max(0.4, t[0] * d0[0] + t[1] * d0[1]));
      const P = (o, l) => this.at(face, q[0] + t[1] * m * o, q[1] - t[0] * m * o, l, miss);
      rows.push([P(0, base - 0.002), P(0, base + height * 0.75), P(width * 0.25, base + height), P(width * 0.75, base + height), P(width, base - 0.002)]);
    }
    if (open) { this.flat(); const [a, b, c, d, e] = rows[0]; this._swing(face, [a, c], () => { this.quad(a, e, d, b, pt); this.tri(b, d, c, pt); }); const [p, q, r, s, t] = rows[n]; this._swing(face, [p, r], () => { this.quad(p, q, s, t, pt); this.tri(q, r, s, pt); }); }
    this.smooth(); for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) { const a = rows[i][j], b = rows[i][j + 1], c = rows[i + 1][j + 1], d = rows[i + 1][j]; this._swing(face, [a, b, c, d], () => this.quad(a, b, c, d, pt)); }
    return this.flat();
  }

  // -------------------------------------------------------------- output
  /** Without the atlas only decals that are plain paint can stay. */
  _plain(t) { return this.d[t] < 1 || this.t[t * 6 + 1] < 0.0012 || this.k[t].lamp > 0; }
  /** Paint as it looks on average where the atlas would lie over it. */
  _flat(t) {
    const p = this.k[t]; if (p.code === CODE.GLASS) return C.shade; if (this.t[t * 6 + 1] < 0.0012) return p;
    const q = p.lamp === LAMP.TAIL ? [0.30, 0.01, 0.01] : p.lamp ? [0.45, 0.45, 0.45] : [0.42, 0.42, 0.42]; return { ...p, r: p.r * q[0], g: p.g * q[1], b: p.b * q[2] };
  }
  /** without: bones to leave out (tools that are only there at work). skip: a code to leave out (nobody sits in a parked car). */
  geometry({ skinned = false, without = null, skip = 0, plain = false } = {}) {
    let keep = []; const p = this.p; for (let l = 0; l < 4; l++) for (let t = 0; t < this.tris; t++) if (this.l[t] === l && !without?.includes(this.b[t]) && (!skip || this.k[t].code !== skip) && (!plain || this._plain(t))) keep.push(t);
    const T = this.tris, fn = new Float32Array(T * 3), fa = new Float32Array(T);
    for (const t of keep) { const o = t * 9, ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2], bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2], x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = Math.hypot(x, y, z) || 1; fn[t * 3] = x / l; fn[t * 3 + 1] = y / l; fn[t * 3 + 2] = z / l; fa[t] = l; }
    keep = keep.filter((t) => fn[t * 3] || fn[t * 3 + 1] || fn[t * 3 + 2]); // slivers without an area
    const nc = keep.length * 3, head = new Map(), next = new Int32Array(T * 3).fill(-1), key = new Float64Array(T * 3);
    for (const t of keep) { const g = this.g[t]; if (!g) continue; for (let c = 0; c < 3; c++) { const i = t * 3 + c, k = (((Math.round(p[i * 3] * 2000) + 16384) * 32768 + Math.round(p[i * 3 + 1] * 2000) + 4096) * 65536 + Math.round(p[i * 3 + 2] * 2000) + 32768) * 128 + (g & 127), h = head.get(k); key[i] = k; if (h !== undefined) next[i] = h; head.set(k, i); } }
    // corners that agree in everything are shared
    const pos = new Float32Array(nc * 3), nrm = new Int16Array(nc * 3), col = new Uint16Array(nc * 3), surf = new Uint8Array(nc * 4), uv = new Uint16Array(nc * 2), kind = new Uint8Array(nc * 4), bones = skinned ? new Uint8Array(nc * 4) : null, ix = new Uint32Array(nc);
    const size = 1 << Math.ceil(Math.log2(nc * 2 + 2)), table = new Int32Array(size).fill(-1); let nv = 0, w = 0;
    for (const t of keep) {
      const pt = plain ? this._flat(t) : this.k[t], cr = Math.round(pt.r * 65535), cg = Math.round(pt.g * 65535), cb = Math.round(pt.b * 65535), bone = this.b[t], depth = this.d[t];
      for (let c = 0; c < 3; c++) {
        const i = t * 3 + c; let x = fn[t * 3], y = fn[t * 3 + 1], z = fn[t * 3 + 2];
        if (this.g[t]) { const crease = this.g[t] > 190 ? 0.3 : CREASE, fx = x, fy = y, fz = z; x = y = z = 0; for (let j = head.get(key[i]); j >= 0; j = next[j]) { const u = (j / 3) | 0, a = fn[u * 3], b = fn[u * 3 + 1], d = fn[u * 3 + 2]; if (a * fx + b * fy + d * fz < crease) continue; x += a * fa[u]; y += b * fa[u]; z += d * fa[u]; } const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l; }
        const X = p[i * 3], Y = p[i * 3 + 1], Z = p[i * 3 + 2], nx = Math.round(x * 32767), ny = Math.round(y * 32767), nz = Math.round(z * 32767), u = plain ? 0 : Math.round(this.t[i * 2] * 4096), v = plain ? 0 : Math.round(this.t[i * 2 + 1] * 4096);
        let h = Math.imul(Math.round(X * 4000) + 7919, 73856093) ^ Math.imul(Math.round(Y * 4000), 19349663) ^ Math.imul(Math.round(Z * 4000), 83492791) ^ Math.imul(nx * 31 + ny * 17 + nz, 2654435761) ^ Math.imul(u * 4099 + v, 40503) ^ (cr + bone * 977); h = (h ^ (h >>> 15)) & (size - 1);
        let f = -1;
        for (; table[h] >= 0; h = (h + 1) & (size - 1)) { const q = table[h]; if (pos[q * 3] === Math.fround(X) && pos[q * 3 + 1] === Math.fround(Y) && pos[q * 3 + 2] === Math.fround(Z) && nrm[q * 3] === nx && nrm[q * 3 + 1] === ny && nrm[q * 3 + 2] === nz && uv[q * 2] === u && uv[q * 2 + 1] === v && col[q * 3] === cr && col[q * 3 + 1] === cg && col[q * 3 + 2] === cb && surf[q * 4] === Math.round(pt.rough * 255) && surf[q * 4 + 2] === pt.lamp && surf[q * 4 + 3] === (pt.retro ? 255 : pt.coat ? 128 : 0) && kind[q * 4] === depth && kind[q * 4 + 1] === pt.code && (!skinned || bones[q * 4] === bone)) { f = q; break; } }
        if (f < 0) {
          f = nv++; table[h] = f; pos[f * 3] = X; pos[f * 3 + 1] = Y; pos[f * 3 + 2] = Z; nrm[f * 3] = nx; nrm[f * 3 + 1] = ny; nrm[f * 3 + 2] = nz; uv[f * 2] = u; uv[f * 2 + 1] = v; col[f * 3] = cr; col[f * 3 + 1] = cg; col[f * 3 + 2] = cb;
          surf[f * 4] = Math.round(pt.rough * 255); surf[f * 4 + 1] = Math.round(pt.metal * 255); surf[f * 4 + 2] = pt.lamp; surf[f * 4 + 3] = pt.retro ? 255 : pt.coat ? 128 : 0;
          kind[f * 4] = depth; kind[f * 4 + 1] = pt.code; kind[f * 4 + 2] = Math.round(pt.ao * 255); kind[f * 4 + 3] = Math.round(pt.dirt * this.clean * roadDirt(Y, nz, ny) * 255); if (skinned) bones[f * 4] = bone;
        }
        ix[w++] = f;
      }
    }
    const geo = new THREE.BufferGeometry(), put = (n, a, s, z) => geo.setAttribute(n, new THREE.BufferAttribute(a.slice(0, nv * s), s, z));
    put("position", pos, 3, false); put("normal", nrm, 3, true); put("color", col, 3, true); put("aSurf", surf, 4, true); if (!plain) { put("uv", uv, 2, false); put("aFleet", kind, 4, false); }
    if (skinned) { put("skinIndex", bones, 4, false); const ws = new Uint8Array(nv * 4); for (let i = 0; i < nv; i++) ws[i * 4] = 255; geo.setAttribute("skinWeight", new THREE.BufferAttribute(ws, 4, true)); }
    const index = (list) => new THREE.BufferAttribute(nv < 65536 ? Uint16Array.from(list) : Uint32Array.from(list), 1);
    geo.setIndex(index(ix)); geo.computeBoundingBox(); geo.computeBoundingSphere();
    if (skinned) { // the same corners with fewer triangles, for the distance
      const less = new THREE.BufferGeometry(), few = []; for (const k in geo.attributes) less.setAttribute(k, geo.attributes[k]);
      keep.forEach((t, i) => { if (!this.s[t]) few.push(ix[i * 3], ix[i * 3 + 1], ix[i * 3 + 2]); }); less.setIndex(index(few)); less.boundingBox = geo.boundingBox; less.boundingSphere = geo.boundingSphere; geo.userData.less = less;
      // what throws a shadow: no letters or lines, no panes, nobody and nothing inside the cab, no small things
      const dark = []; keep.forEach((t, i) => { const p = this.k[t]; if (!this.s[t] && this.d[t] < 1 && p.code !== CODE.GLASS && p.code !== CODE.RIDER && (p.dirt > 0 || p.lamp > 0)) dark.push(ix[i * 3], ix[i * 3 + 1], ix[i * 3 + 2]); }); geo.userData.shade = less.userData.shade = index(dark);
    }
    return geo;
  }
}
