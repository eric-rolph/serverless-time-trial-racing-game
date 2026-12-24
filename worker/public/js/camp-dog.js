/**
 * camp-dog.js: the dog of the camps, in one piece. Its body is a distance field of round bones, turned into one skin once, in the worker;
 * every corner hangs on two joints at most. camp-life.js moves the joints, the shader of the carried things bends the skin (SKIN in camp-look.js).
 */
import { clamp, mix, noise } from "./camp-kit.js";

const TAU = Math.PI * 2;
/** Joints of the standing dog, metres from the middle of its chest, nose along +z: body, head, tail, then upper leg, lower leg and paw of
 *  front left, front right, hind left, hind right. */
export const DOG = { hip: [0.064, -0.045, 0.165, -0.212], upper: 0.178, lower: 0.188, sole: 0.030 };
const leg = (n) => [n & 1 ? DOG.hip[0] : -DOG.hip[0], DOG.hip[1], n < 2 ? DOG.hip[2] : DOG.hip[3]];
export const DOG_JOINTS = [[0, 0, 0], [0, 0.205, 0.330], [0, 0.055, -0.285],
  ...[0, 1, 2, 3].map(leg), ...[0, 1, 2, 3].map((n) => { const p = leg(n); return [p[0], p[1] - DOG.upper, p[2]]; }), ...[0, 1, 2, 3].map((n) => { const p = leg(n); return [p[0], p[1] - DOG.upper - DOG.lower, p[2]]; })];
const BODY = 0, HEAD = 1, TAIL = 2, UPPER = 3, LOWER = 7, PAW = 11;

// a cone with round ends
const cone = (p, a, b, ra, rb, sx = 1) => {
  const x = (p[0] - a[0]) * sx, y = p[1] - a[1], z = p[2] - a[2], bx = (b[0] - a[0]) * sx, by = b[1] - a[1], bz = b[2] - a[2], t = clamp((x * bx + y * by + z * bz) / (bx * bx + by * by + bz * bz), 0, 1);
  return (Math.hypot(x - bx * t, y - by * t, z - bz * t) - mix(ra, rb, t)) / sx;
};
const smin = (a, b, k) => { const h = Math.max(0, k - Math.abs(a - b)) / k; return Math.min(a, b) - h * h * k * 0.25; };
const all = (p, k, list) => { let d = 9; for (const [a, b, ra, rb, sx] of list) d = smin(d, cone(p, a, b, ra, rb, sx), k); return d; };

const TRUNK = [
  [[0, 0.000, 0.165], [0, 0.012, 0.03], 0.116, 0.108, 1.16], [[0, 0.012, 0.03], [0, 0.036, -0.13], 0.106, 0.080, 1.10], [[0, 0.036, -0.13], [0, 0.028, -0.235], 0.082, 0.080, 1.05],
  [[0, 0.045, 0.215], [0, 0.10, 0.262], 0.086, 0.070, 1.12], [[0, 0.10, 0.262], [0, 0.185, 0.318], 0.068, 0.054, 1.05], [[0, -0.045, 0.225], [0, -0.02, 0.10], 0.062, 0.075, 1.1],
];
const HEADS = [[[0, 0.238, 0.340], [0, 0.236, 0.378], 0.060, 0.054, 1.0], [[0, 0.216, 0.385], [0, 0.207, 0.485], 0.042, 0.029, 1.02], [[0, 0.200, 0.375], [0, 0.192, 0.470], 0.030, 0.020, 1.0], [[-0.030, 0.216, 0.362], [0.030, 0.216, 0.362], 0.032, 0.032, 1]];
const TAILS = [[[0, 0.050, -0.270], [0, 0.062, -0.360], 0.034, 0.027, 1], [[0, 0.062, -0.360], [0, 0.098, -0.480], 0.026, 0.020, 1], [[0, 0.098, -0.480], [0, 0.150, -0.575], 0.019, 0.007, 1]];
const legs = [0, 1, 2, 3].map((n) => {
  const [x, y, z] = leg(n), s = Math.sign(x), k = y - DOG.upper, f = k - DOG.lower;
  return n < 2 ? [
    [[x * 0.80, 0.030, z - 0.010], [x, y - 0.045, z + 0.002], 0.062, 0.042, 1], [[x, y - 0.045, z + 0.002], [x, k, z - 0.004], 0.041, 0.028, 1.05],
    [[x, k + 0.004, z - 0.006], [x, k - 0.075, z], 0.029, 0.0235, 1], [[x, k - 0.075, z], [x, f + 0.018, z + 0.004], 0.0225, 0.0185, 1],
    [[x - s * 0.002, f - 0.006, z + 0.010], [x, f - 0.012, z + 0.034], 0.0205, 0.0175, 0.92]] : [
    [[x * 0.72, 0.000, z + 0.005], [x * 0.98, y - 0.075, z + 0.020], 0.079, 0.058, 1.12], [[x * 0.98, y - 0.075, z + 0.020], [x, k, z + 0.004], 0.056, 0.035, 1.12],
    [[x, k, z + 0.004], [x, k - 0.085, z - 0.030], 0.034, 0.0215, 1], [[x, k - 0.085, z - 0.030], [x, f + 0.014, z - 0.004], 0.0200, 0.0175, 1],
    [[x, f - 0.007, z + 0.002], [x, f - 0.012, z + 0.032], 0.0200, 0.0175, 0.92]];
});
function field(p) {
  const trunk = smin(all(p, 0.045, TRUNK), all(p, 0.030, HEADS), 0.030), tail = all(p, 0.02, TAILS); let d = smin(trunk, tail, 0.030), near = 9, who = -1;
  const base = d;
  for (let n = 0; n < 4; n++) { if (p[0] * (n & 1 ? 1 : -1) < -0.05) continue; const l = all(p, 0.022, legs[n]); if (l < near) { near = l; who = n; } d = Math.min(d, smin(base, l, 0.040)); }
  return { d, trunk, tail, near, who };
}
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** The two joints a place of the standing dog hangs on, and the share of the second. */
export function dogBones(p) {
  const f = field(p), out = (a, b, w) => (w > 0.5 ? [b, a, 1 - w] : [a, b, w]);
  if (f.who >= 0) {
    const J = DOG_JOINTS[LOWER + f.who], A = DOG_JOINTS[PAW + f.who], on = smooth(-0.030, 0.045, Math.min(f.trunk, f.tail) - f.near) * smooth(0.05, -0.05, p[1]);
    if (p[1] < J[1] + 0.045) return p[1] < A[1] + 0.022 ? out(LOWER + f.who, PAW + f.who, smooth(0.022, -0.012, p[1] - A[1])) : out(UPPER + f.who, LOWER + f.who, smooth(0.045, -0.040, p[1] - J[1]));
    if (on > 0.001) return out(BODY, UPPER + f.who, on);
  }
  if (p[2] < -0.24) { const w = smooth(-0.255, -0.345, p[2]) * smooth(0.0, 0.05, p[1] + 0.02); return out(BODY, TAIL, w); }
  // along the neck
  const t = ((p[1] - 0.075) * 0.13 + (p[2] - 0.235) * 0.10) / (0.13 * 0.13 + 0.10 * 0.10);
  return p[1] > 0.02 && p[2] > 0.16 ? out(BODY, HEAD, smooth(0.10, 1.0, t)) : [BODY, HEAD, 0];
}

let made = null;
/** The skin as corners and faces: one corner to every cell of a grid the surface passes through. */
function skin(cell = 0.0205) {
  if (made) return made;
  const lo = [-0.152, -0.462, -0.61], hi = [0.152, 0.33, 0.545], n = lo.map((v, i) => Math.ceil((hi[i] - v) / cell) + 1), at = (i, j, k) => (i * n[1] + j) * n[2] + k, G = new Float32Array(n[0] * n[1] * n[2]);
  for (let i = 0; i < n[0]; i++) for (let j = 0; j < n[1]; j++) for (let k = 0; k < n[2]; k++) G[at(i, j, k)] = field([lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell]).d;
  const id = new Int32Array(G.length).fill(-1), P = [], N = [], F = [];
  const grad = (p) => { const e = 0.004, g = [0, 1, 2].map((q) => { const a = p.slice(), b = p.slice(); a[q] += e; b[q] -= e; return field(a).d - field(b).d; }), l = Math.hypot(...g) || 1; return g.map((v) => v / l); };
  for (let i = 0; i + 1 < n[0]; i++) for (let j = 0; j + 1 < n[1]; j++) for (let k = 0; k + 1 < n[2]; k++) {
    let c = 0, x = 0, y = 0, z = 0; const v = (a, b, d) => G[at(i + a, j + b, k + d)];
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      const e = [[v(0, a, b), v(1, a, b), 0], [v(a, 0, b), v(a, 1, b), 1], [v(a, b, 0), v(a, b, 1), 2]];
      for (const [p, q, ax] of e) if (p < 0 !== q < 0) { const t = p / (p - q); c++; x += ax === 0 ? t : a; y += ax === 1 ? t : ax === 0 ? a : b; z += ax === 2 ? t : b; }
    }
    if (!c) continue;
    let p = [lo[0] + (i + x / c) * cell, lo[1] + (j + y / c) * cell, lo[2] + (k + z / c) * cell], g = grad(p);
    for (let r = 0; r < 2; r++) { const d = clamp(field(p).d, -cell, cell); p = p.map((q, w) => q - g[w] * d); g = grad(p); }
    id[at(i, j, k)] = P.length; P.push(p); N.push(g);
  }
  for (let i = 1; i + 1 < n[0]; i++) for (let j = 1; j + 1 < n[1]; j++) for (let k = 1; k + 1 < n[2]; k++) {
    const v = G[at(i, j, k)] < 0;
    if (v !== G[at(i + 1, j, k)] < 0) { const q = [at(i, j - 1, k - 1), at(i, j, k - 1), at(i, j, k), at(i, j - 1, k)].map((e) => id[e]); F.push(v ? q : q.reverse()); }
    if (v !== G[at(i, j + 1, k)] < 0) { const q = [at(i - 1, j, k - 1), at(i - 1, j, k), at(i, j, k), at(i, j, k - 1)].map((e) => id[e]); F.push(v ? q : q.reverse()); }
    if (v !== G[at(i, j, k + 1)] < 0) { const q = [at(i - 1, j - 1, k), at(i, j - 1, k), at(i, j, k), at(i - 1, j, k)].map((e) => id[e]); F.push(v ? q : q.reverse()); }
  }
  return (made = { P, N, F });
}

/** Everything of the standing dog into a kit. */
export function drawDog(k) {
  const { P, N, F } = skin(), fold = (v) => Math.abs((((v % 2) + 2) % 2) - 1);
  k.photo("fur", { tint: 1, rough: 1, gain: 1, map: (a) => [fold(a[2] / 0.17 + 0.3), fold((a[1] - Math.abs(a[0]) * 0.9) / 0.17 + 0.2)] });
  const first = k.verts, V = P.map((p, i) => k.vert(p, N[i]));
  // pale throat, belly, muzzle and paws, a darker back; the picture brings the hairs
  P.forEach(([x, y, z], i) => {
    const v = V[i] ?? first + i, low = smooth(0.02, -0.10, y) * smooth(0.3, -0.7, N[i][1]) * 0.6, chest = smooth(0.18, 0.28, z) * smooth(0.12, 0.02, y) * 0.7, paw = smooth(-0.30, -0.40, y) * 0.8, face = smooth(0.42, 0.47, z) * 0.7;
    const pale = clamp(Math.max(low, chest, paw, face) + 0.06 * (noise(i * 1.3) - 0.5), 0, 1), back = smooth(0.35, 0.95, N[i][1]) * 0.22, c = [mix(0.80, 1.9, pale), mix(0.77, 1.9, pale), mix(0.74, 1.8, pale)];
    for (let q = 0; q < 3; q++) k.c[v * 3 + q] *= c[q] * (1 - back) * 0.62;
  });
  for (const [a, b, c, d] of F) { if (a < 0 || b < 0 || c < 0 || d < 0) continue; const s = (p, q) => (P[p][0] - P[q][0]) ** 2 + (P[p][1] - P[q][1]) ** 2 + (P[p][2] - P[q][2]) ** 2; if (s(a, c) < s(b, d)) { k.face(V[a], V[b], V[c]); k.face(V[a], V[c], V[d]); } else { k.face(V[a], V[b], V[d]); k.face(V[b], V[c], V[d]); } }
  // nose, mouth, eyes, ears
  k.paint(0x14100e, 0.22).clean().dome(0, 0.2215, 0.508, 0.0155, { sx: 1.2, sy: 0.85, sz: 0.75, n: 12, m: 6 }); k.paint(0x120c0a, 0.7).clean(); for (const s of [-1, 1]) k.dome(s * 0.0075, 0.2175, 0.5175, 0.0040);
  k.paint(0x2a1814, 0.7).clean().tube([[-0.0345, 0.196, 0.418], [-0.0290, 0.190, 0.462], [-0.016, 0.190, 0.500], [0, 0.199, 0.5135], [0.016, 0.190, 0.500], [0.0290, 0.190, 0.462], [0.0345, 0.196, 0.418]], 0.0021, 5);
  for (const s of [-1, 1]) {
    k.paint(0x0c0806, 0.05).clean().dome(s * 0.0345, 0.250, 0.4045, 0.0115, { n: 12, m: 6 }); k.paint(0x2a1a10, 0.8).clean().tube(Array.from({ length: 9 }, (_, i) => { const a = (i / 8) * TAU; return [s * (0.0362 + Math.cos(a) * 0.0105), 0.2503 + Math.sin(a) * 0.0100, 0.4095 - Math.cos(a) * 0.006]; }), 0.0026, 5, { caps: false });
    const from = k.verts; k.photo("fur", { tint: 1, map: (a) => [fold(a[2] / 0.12), fold(a[1] / 0.12)] });
    // hanging ears: a fold at the top, then a soft leaf lying against the cheek
    for (const flip of [false, true]) k.loft([[0.292, 0.020, 0.036, 0.0], [0.288, 0.031, 0.058, -0.003], [0.266, 0.036, 0.0695, -0.006], [0.236, 0.036, 0.0715, -0.004], [0.208, 0.028, 0.069, 0.002], [0.188, 0.014, 0.0655, 0.008], [0.182, 0.003, 0.064, 0.010]].map(([y, w, o, z]) => [-1, -0.5, 0, 0.5, 1].map((t) => [s * (o + 0.006 * (1 - t * t) - (flip ? 0.0055 * (1 - 0.6 * t * t) : 0)), y - 0.004 * t * t, 0.342 + z + t * w])), { flip: flip !== s > 0 });
    for (let v = from; v < k.verts; v++) for (let q = 0; q < 3; q++) k.c[v * 3 + q] *= 0.36;
    for (const n of s < 0 ? [0, 2] : [1, 3]) { const [x, y, z] = DOG_JOINTS[PAW + n]; k.paint(0x1a1512, 0.5).clean(); for (const e of [-1, 0, 1]) k.rod([x + e * 0.011, y - 0.018, z + 0.049 - Math.abs(e) * 0.006], [x + e * 0.012, y - 0.025, z + 0.056 - Math.abs(e) * 0.006], 0.0028, 0.0010, 5); }
  }
  // collar with its tag
  k.paint(0xb8281f, 0.55).clean(); const c = [0, 0.128, 0.280]; k.tube(Array.from({ length: 21 }, (_, i) => { const a = (i / 20) * TAU, u = Math.sin(a) * 0.0715; return [Math.cos(a) * 0.0675, c[1] + u * 0.56, c[2] - u * 0.83]; }), 0.0080, 6, { caps: false });
  k.paint(0xd2a63a, 0.3, 0.8).clean().rod([0, 0.071, 0.345], [0, 0.071, 0.349], 0.014, 0.014, 12);
}
