/**
 * crew-space.js — who and what takes up which room at a rescue, so that nobody walks, stands, kneels or reaches
 * through anybody or anything. Pure arithmetic: no three.js, no DOM, and nothing is allocated after construction.
 *
 *   const space = new CrewSpace({ hit, ground })     hit(x, z, m): is a solid of the circuit within m? · ground(x, z)
 *   people:   body(id, x, z, r, kind, yaw) · holding(id, front, right) · drop(id) · rank(id, n) the lower one gives way
 *             reserve(id, x, z, r) -> bool · release(id) · place(id, x, z, r, reach, out) -> bool   the nearest free spot, booked
 *   steps:    steer(id, vx, vz, dt, out) the best speed near a wished one · safe(id, vx, vz, dt) may they take this step?
 *             turns(id, yaw) may they turn? · mates(id, vx, vz, dt) is this step clear of the others, whatever it does to things?
 *             burden(x, z, yaw, front) -> metres free round what they carry
 *   things:   wreck(slot, pos, quat, partFlags) · unwreck(slot) · box(id, x, z, yaw, halfL, halfW, y0, y1) · unbox(id)
 *             keep(id, x0, z0, x1, z1, half) · unkeep(id)        room that must stay free of standing people
 *   asking:   clear(x, z, r, ignoreId) · free(id, x, z, yaw, kind, right, all) for a pose · room(x, z, ignoreId) · kept(x, z, r)
 *             thing(x, z, max) -> metres to the nearest thing · beyond(slot, x, z) -> metres to one wreck
 *             field(k, x, z) · unfield(k) the map of one scene · mapped(x, z) · straight(x0, z0, x1, z1, r)
 *             path(x0, z0, x1, z1, r, ignoreId, out) -> points
 *   hands:    surface(slot, x, y, z, out) -> distance            out: x y z of the nearest point, nx ny nz, distance
 *             palm(...) how far a hand is from the car · press(...) lays it on · toWorld, toCar for a point of a wreck
 *             fits(slot, pose, x, y, z, yaw, scale) -> metres    how close a whole body comes to a wreck (< 0: inside)
 *             stands(quat) how high the car's origin is when it lies like this · reaches(quat, dx, dz) how far it sticks out
 *
 * World space is x, z on the ground and y up; a yaw of 0 looks along +z, and the left hand is on the +x side.
 * Lists of points are flat: x0, z0, x1, z1 ...
 */
import { HUB_R } from "./car-size.js";

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const TAU = Math.PI * 2;

// ================================================================ the car
const BOX = 0, WHEEL = 1; // a wheel is a cylinder lying along x: half = [half width, radius]
/** The model's origin above the road when the car stands on its wheels [m]. */
export const CAR_RIDE = 0.30;
/**
 * The racing car as convex pieces in its own axes (+x its left, +y up, +z forward), a little rounder than the
 * drawn body. `bit` is the part flag (destruction.js) that takes the piece away; `tilt` turns a box about x.
 * This is the only place with sizes of the car; crew-space.test.js compares it with the model.
 */
export const CAR_PIECES = Object.freeze([
  { name: "nose", bit: 2, c: [0, 0.060, 1.97], h: [0.175, 0.10, 0.48], tilt: 0.204 },
  { name: "front wing left", bit: 0, c: [0.455, -0.045, 2.16], h: [0.445, 0.12, 0.33] },
  { name: "front wing right", bit: 1, c: [-0.455, -0.045, 2.16], h: [0.445, 0.12, 0.33] },
  { name: "nose bulkhead", bit: -1, c: [0, 0.15, 1.22], h: [0.25, 0.17, 0.36], tilt: 0.08 },
  { name: "front axle", bit: -1, c: [0, 0.05, 1.32], h: [0.66, 0.16, 0.22] },
  { name: "tub", bit: -1, c: [0, 0.16, 0.235], h: [0.385, 0.32, 0.785] },
  { name: "halo", bit: -1, c: [0, 0.70, 0.05], h: [0.335, 0.07, 0.42] },
  { name: "halo front", bit: -1, c: [0, 0.74, 0.55], h: [0.22, 0.055, 0.13] },
  { name: "halo post", bit: -1, c: [0, 0.56, 0.69], h: [0.035, 0.21, 0.23], tilt: 0.55 },
  { name: "halo leg left", bit: -1, c: [0.28, 0.585, -0.285], h: [0.035, 0.06, 0.09] },
  { name: "halo leg right", bit: -1, c: [-0.28, 0.585, -0.285], h: [0.035, 0.06, 0.09] },
  { name: "helmet", bit: -1, c: [0, 0.55, -0.13], h: [0.145, 0.165, 0.20] },
  { name: "sidepod left", bit: 4, c: [0.5475, 0.1, 0.315], h: [0.1975, 0.17, 0.365] },
  { name: "sidepod right", bit: 5, c: [-0.5475, 0.1, 0.315], h: [0.1975, 0.17, 0.365] },
  { name: "sidepod waist left", bit: 4, c: [0.5425, 0.07, -0.235], h: [0.195, 0.21, 0.19] },
  { name: "sidepod waist right", bit: 5, c: [-0.5425, 0.07, -0.235], h: [0.195, 0.21, 0.19] },
  { name: "sidepod tail left", bit: 4, c: [0.4775, 0.04, -0.57], h: [0.17, 0.19, 0.155] },
  { name: "sidepod tail right", bit: 5, c: [-0.4775, 0.04, -0.57], h: [0.17, 0.19, 0.155] },
  { name: "shoulder left", bit: 4, c: [0.5275, 0.30, 0.29], h: [0.1775, 0.05, 0.34] },
  { name: "shoulder right", bit: 5, c: [-0.5275, 0.30, 0.29], h: [0.1775, 0.05, 0.34] },
  { name: "shoulder tail left", bit: 4, c: [0.4875, 0.265, -0.26], h: [0.1775, 0.045, 0.22] },
  { name: "shoulder tail right", bit: 5, c: [-0.4875, 0.265, -0.26], h: [0.1775, 0.045, 0.22] },
  { name: "mirror left", bit: 6, c: [0.56, 0.5, 0.615], h: [0.115, 0.06, 0.11] },
  { name: "mirror right", bit: 7, c: [-0.56, 0.5, 0.615], h: [0.115, 0.06, 0.11] },
  { name: "board left", bit: 4, c: [0.81, 0.035, 0.708], h: [0.065, 0.195, 0.108] },
  { name: "board middle left", bit: 4, c: [0.79, 0.005, 0.49], h: [0.05, 0.16, 0.12] },
  { name: "board tail left", bit: 4, c: [0.777, -0.04, 0.265], h: [0.027, 0.10, 0.12] },
  { name: "board right", bit: 5, c: [-0.81, 0.035, 0.708], h: [0.065, 0.195, 0.108] },
  { name: "board middle right", bit: 5, c: [-0.79, 0.005, 0.49], h: [0.05, 0.16, 0.12] },
  { name: "board tail right", bit: 5, c: [-0.777, -0.04, 0.265], h: [0.027, 0.10, 0.12] },
  { name: "floor", bit: -1, c: [0, -0.13, -0.02], h: [0.78, 0.045, 0.94] },
  { name: "airbox", bit: 8, c: [0, 0.64, -0.50], h: [0.14, 0.24, 0.17] },
  { name: "headrest", bit: -1, c: [0, 0.36, -0.28], h: [0.35, 0.25, 0.35] }, // with the surround that stands beside the helmet
  { name: "engine cover", bit: 8, c: [0, 0.35, -0.82], h: [0.27, 0.09, 0.38], tilt: -0.21 },
  { name: "fin", bit: 8, c: [0, 0.58, -0.92], h: [0.07, 0.17, 0.32], tilt: -0.15 },
  { name: "engine", bit: -1, c: [0, 0.08, -0.77], h: [0.50, 0.23, 0.20] },
  { name: "engine tail", bit: -1, c: [0, 0.09, -1.12], h: [0.33, 0.24, 0.17] },
  { name: "gearbox", bit: -1, c: [0, 0.09, HUB_R + 0.03], h: [0.155, 0.21, 0.28] },
  { name: "tail", bit: -1, c: [0, 0.125, HUB_R - 0.50], h: [0.115, 0.10, 0.255] },
  { name: "tailpipe", bit: -1, c: [0, 0.272, HUB_R - 0.18], h: [0.060, 0.060, 0.22] },
  { name: "rear axle", bit: -1, c: [0, 0.05, -1.26], h: [0.66, 0.16, 0.22] },
  { name: "diffuser", bit: 9, c: [0, -0.075, HUB_R - 0.14], h: [0.38, 0.095, 0.285] },
  { name: "rear wing", bit: 3, c: [0, 0.395, HUB_R - 0.46], h: [0.585, 0.315, 0.305] },
  { name: "wheel front right", bit: 10, kind: WHEEL, c: [-0.84, 0.03, 1.30], h: [0.155, 0.34, 0] },
  { name: "wheel front left", bit: 11, kind: WHEEL, c: [0.84, 0.03, 1.30], h: [0.155, 0.34, 0] },
  { name: "wheel rear right", bit: 12, kind: WHEEL, c: [-0.84, 0.03, -1.30], h: [0.195, 0.34, 0] },
  { name: "wheel rear left", bit: 13, kind: WHEEL, c: [0.84, 0.03, -1.30], h: [0.195, 0.34, 0] },
]);
const NPIECE = CAR_PIECES.length;
// flat copy: centre, half size, sin and cos of the tilt
/**
 * The same car for whoever works right at it: where the boxes above are generous, the shape as it is drawn (measured in
 * ar01_body.glb, half width by height and length). The cockpit is open; the halo is a hoop, see nearCar().
 */
export const CLOSE_PIECES = Object.freeze([...CAR_PIECES.map((p) => (/^(tub|halo|halo front|halo leg.*|helmet|headrest|airbox|engine|shoulder.*)$/.test(p.name) ? { ...p, coarse: true } : p)),
  { name: "tub", bit: -1, c: [0, 0.125, 0.20], h: [0.385, 0.285, 0.50] },
  { name: "cockpit rim", bit: -1, c: [0, 0.41, 0.35], h: [0.365, 0.025, 0.27] },
  { name: "cockpit rim behind", bit: -1, c: [0, 0.45, -0.11], h: [0.36, 0.045, 0.19] },
  { name: "tub front", bit: -1, c: [0, 0.12, 0.84], h: [0.34, 0.27, 0.14] },
  { name: "headrest", bit: -1, c: [0, 0.26, -0.37], h: [0.345, 0.16, 0.28] },
  { name: "headrest top", bit: -1, c: [0, 0.47, -0.42], h: [0.30, 0.05, 0.13] },
  { name: "airbox", bit: 8, c: [0, 0.60, -0.50], h: [0.128, 0.12, 0.135] },
  { name: "airbox top", bit: 8, c: [0, 0.755, -0.50], h: [0.11, 0.05, 0.135] },
  { name: "camera", bit: 8, c: [0, 0.85, -0.48], h: [0.088, 0.03, 0.05] },
  { name: "engine", bit: -1, c: [0, 0.06, -0.72], h: [0.56, 0.18, 0.18] },
  { name: "shoulder left", bit: 4, c: [0.54, 0.285, 0.29], h: [0.2, 0.062, 0.3] },
  { name: "shoulder right", bit: 5, c: [-0.54, 0.285, 0.29], h: [0.2, 0.062, 0.3] },
  { name: "shoulder tail left", bit: 4, c: [0.49, 0.25, -0.26], h: [0.205, 0.055, 0.25] },
  { name: "shoulder tail right", bit: 5, c: [-0.49, 0.25, -0.26], h: [0.205, 0.055, 0.25] },
]);
const NCLOSE = CLOSE_PIECES.length;
const PC = new Float64Array(NCLOSE * 8), PK = new Uint8Array(NCLOSE), PB = new Int8Array(NCLOSE);
CLOSE_PIECES.forEach((p, i) => { PC.set([...p.c, ...p.h, Math.sin(p.tilt || 0), Math.cos(p.tilt || 0)], i * 8); PK[i] = p.kind || BOX; PB[i] = p.bit; });

// Losing the nose takes the wings with it, losing a sidepod its mirror
const withChildren = (f) => f | (f & 4 ? 3 : 0) | (f & 16 ? 64 : 0) | (f & 32 ? 128 : 0);

const S = new Float64Array(8); // the last piece asked: nearest point x y z, normal x y z, distance
/** Signed distance from a point in the car's axes to piece i; the nearest point and the normal go to S. */
function pieceDistance(i, x, y, z) {
  const o = i * 8, cx = PC[o], cy = PC[o + 1], cz = PC[o + 2], hx = PC[o + 3], hy = PC[o + 4], hz = PC[o + 5], st = PC[o + 6], ct = PC[o + 7];
  let px = x - cx, py = y - cy, pz = z - cz;
  if (PK[i] === WHEEL) {
    const r = Math.sqrt(py * py + pz * pz), a = Math.abs(px) - hx, b = r - hy, uy = r > 1e-6 ? py / r : 1, uz = r > 1e-6 ? pz / r : 0, sx = px < 0 ? -1 : 1;
    if (a > 0 && b > 0) { const d = Math.sqrt(a * a + b * b); S[0] = cx + sx * hx; S[1] = cy + uy * hy; S[2] = cz + uz * hy; S[3] = sx * a / d; S[4] = uy * b / d; S[5] = uz * b / d; return (S[6] = d); }
    if (a > b) { S[0] = cx + sx * hx; S[1] = y; S[2] = z; S[3] = sx; S[4] = S[5] = 0; return (S[6] = a); }
    S[0] = x; S[1] = cy + uy * hy; S[2] = cz + uz * hy; S[3] = 0; S[4] = uy; S[5] = uz; return (S[6] = b);
  }
  if (st) { const q = ct * py + st * pz; pz = -st * py + ct * pz; py = q; } // into the tilted box
  const ax = Math.abs(px) - hx, ay = Math.abs(py) - hy, az = Math.abs(pz) - hz;
  let qx = px, qy = py, qz = pz, nx = 0, ny = 0, nz = 0, d = 0;
  if (ax > 0 || ay > 0 || az > 0) {
    qx = clamp(px, -hx, hx); qy = clamp(py, -hy, hy); qz = clamp(pz, -hz, hz);
    nx = px - qx; ny = py - qy; nz = pz - qz;
    d = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1e-9; nx /= d; ny /= d; nz /= d;
  } else if (ax >= ay && ax >= az) { d = ax; nx = px < 0 ? -1 : 1; qx = nx * hx; }
  else if (ay >= az) { d = ay; ny = py < 0 ? -1 : 1; qy = ny * hy; }
  else { d = az; nz = pz < 0 ? -1 : 1; qz = nz * hz; }
  if (st) { let q = ct * qy - st * qz; qz = st * qy + ct * qz; qy = q; q = ct * ny - st * nz; nz = st * ny + ct * nz; ny = q; }
  S[0] = cx + qx; S[1] = cy + qy; S[2] = cz + qz; S[3] = nx; S[4] = ny; S[5] = nz;
  return (S[6] = d);
}

/** Distance from a point in the car's axes to the nearest piece that is still on the car (flags: parts lost). */
export function carDistance(x, y, z, flags = 0, out = null) {
  const f = withChildren(flags);
  let best = Infinity, bi = -1;
  for (let i = 0; i < NPIECE; i++) {
    if (PB[i] >= 0 && f >> PB[i] & 1) continue;
    const d = pieceDistance(i, x, y, z);
    if (d < best) { best = d; bi = i; if (out) for (let k = 0; k < 7; k++) out[k] = S[k]; }
  }
  if (out) out[7] = bi;
  return best;
}

// The halo as it is drawn (car.js: heroHaloPts, half of it): a slim hoop. The two boxes above are what somebody on foot
// keeps off; whoever reaches into the cockpit needs the hoop itself and the air above and below it.
const HOOP = [[0, 0.716, 0.650], [0.062, 0.717, 0.634], [0.148, 0.721, 0.562], [0.268, 0.729, 0.345], [0.316, 0.733, 0.085], [0.300, 0.712, -0.092], [0.279, 0.632, -0.248], [0.268, 0.545, -0.340], [0.264, 0.478, -0.386]];
const HOOP_R = 0.028, HALO0 = CAR_PIECES.findIndex((p) => p.name === "halo"), COARSE = CLOSE_PIECES.map((p) => !!p.coarse);
/** Is an arm here inside the open cockpit, where it may be? Axes of the car. */
export function inCockpit(x, y, z) { return Math.abs(x) < 0.29 && y > 0.10 && y < 0.62 && z > -0.30 && z < 0.60; }
/** The pieces of the car within r of a point, for nearCar(). Returns how many. */
export function carPieces(x, y, z, r, flags, list) {
  const f = withChildren(flags); let n = 0;
  for (let i = 0; i < NCLOSE; i++) if (!COARSE[i] && !(PB[i] >= 0 && f >> PB[i] & 1) && pieceDistance(i, x, y, z) < r) list[n++] = i;
  return n;
}
/** carDistance() with the halo as a hoop and without the helmet box, for people who reach into the cockpit. out: nearest point, normal, distance, piece. */
export function nearCar(x, y, z, flags, out = null, list = null, n = 0) {
  let best = Infinity, bi = -1;
  if (list) for (let k = 0; k < n; k++) { const d = pieceDistance(list[k], x, y, z); if (d < best) { best = d; bi = list[k]; if (out) for (let q = 0; q < 7; q++) out[q] = S[q]; } }
  else { const f = withChildren(flags); for (let i = 0; i < NCLOSE; i++) { if (COARSE[i] || PB[i] >= 0 && f >> PB[i] & 1) continue; const d = pieceDistance(i, x, y, z); if (d < best) { best = d; bi = i; if (out) for (let q = 0; q < 7; q++) out[q] = S[q]; } } }
  if (y > 0.3 && y < 1.1) {
    const g = x < 0 ? -1 : 1, X = x * g; let m = Infinity, hx = 0, hy = 0, hz = 0;
    for (let k = 0; k < HOOP.length - 1; k++) {
      const a = HOOP[k], b = HOOP[k + 1], ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], t = clamp(((X - a[0]) * ux + (y - a[1]) * uy + (z - a[2]) * uz) / (ux * ux + uy * uy + uz * uz), 0, 1);
      const px = X - a[0] - ux * t, py = y - a[1] - uy * t, pz = z - a[2] - uz * t, d = px * px + py * py + pz * pz;
      if (d < m) { m = d; hx = px; hy = py; hz = pz; }
    }
    m = Math.sqrt(m) || 1e-6;
    if (m - HOOP_R < best) { best = m - HOOP_R; bi = HALO0; if (out) { out[3] = hx / m * g; out[4] = hy / m; out[5] = hz / m; out[0] = x - out[3] * best; out[1] = y - out[4] * best; out[2] = z - out[5] * best; out[6] = best; } }
  }
  if (out) out[7] = bi;
  return best;
}

class Wreck {
  constructor() {
    this.on = false; this.version = 0;
    this.x = this.y = this.z = NaN; this.qx = this.qy = this.qz = 0; this.qw = 1; this.flags = 0;
    this.R = new Float64Array(9); // columns: left, up, forward
    this.polys = Array.from({ length: NPIECE }, () => new Poly(16));
  }
}

// ================================================================ flat outlines
/** A convex outline seen from above, corners anticlockwise in (x, z) as z against x. */
class Poly {
  constructor(max) { this.x = new Float64Array(max); this.z = new Float64Array(max); this.ux = new Float64Array(max); this.uz = new Float64Array(max); this.l = new Float64Array(max); this.n = 0; this.on = false; this.id = -1; this.cx = this.cz = 0; this.r = 0; this.y0 = 0; this.y1 = 9; this.key = -1; }
  /** Bounding circle and edges (direction, length) after the corners have changed. */
  bound() {
    let x = 0, z = 0; const n = this.n;
    for (let k = 0; k < n; k++) { x += this.x[k]; z += this.z[k]; }
    x /= n; z /= n; let r = 0;
    for (let k = 0; k < n; k++) r = Math.max(r, (this.x[k] - x) ** 2 + (this.z[k] - z) ** 2);
    this.cx = x; this.cz = z; this.r = Math.sqrt(r);
    for (let k = 0; k < n; k++) { const j = k + 1 === n ? 0 : k + 1, ex = this.x[j] - this.x[k], ez = this.z[j] - this.z[k], l = Math.sqrt(ex * ex + ez * ez) || 1; this.ux[k] = ex / l; this.uz[k] = ez / l; this.l[k] = l; }
  }
}
const HX = new Float64Array(24), HZ = new Float64Array(24), HI = new Int32Array(24), HS = new Int32Array(48);
/** Convex hull of the first n points of HX, HZ into p (Andrew's monotone chain, no allocation). */
function hullInto(p, n) {
  for (let i = 0; i < n; i++) { let j = i - 1; while (j >= 0 && (HX[HI[j]] > HX[i] || (HX[HI[j]] === HX[i] && HZ[HI[j]] > HZ[i]))) { HI[j + 1] = HI[j]; j--; } HI[j + 1] = i; }
  let m = 0;
  const turn = (a, b, c) => (HX[b] - HX[a]) * (HZ[c] - HZ[a]) - (HZ[b] - HZ[a]) * (HX[c] - HX[a]);
  for (let k = 0; k < n; k++) { while (m >= 2 && turn(HS[m - 2], HS[m - 1], HI[k]) <= 1e-9) m--; HS[m++] = HI[k]; }
  for (let k = n - 2, lo = m + 1; k >= 0; k--) { while (m >= lo && turn(HS[m - 2], HS[m - 1], HI[k]) <= 1e-9) m--; HS[m++] = HI[k]; }
  p.n = Math.min(p.x.length, m - 1);
  for (let k = 0; k < p.n; k++) { p.x[k] = HX[HS[k]]; p.z[k] = HZ[HS[k]]; }
  p.bound();
}

let _nx = 0, _nz = 1; // direction away from the outline asked last
/** Signed distance from (x, z) to a convex outline, negative inside. Sets _nx, _nz. It stops early where it cannot come below `lim`. */
function polyDistance(p, x, z, lim = Infinity) {
  const { x: X, z: Z, ux: U, uz: V, n } = p; let best = -Infinity, bi = 0;
  for (let k = 0; k < n; k++) { // behind which edge?
    const d = (x - X[k]) * V[k] - (z - Z[k]) * U[k];
    if (d > best) { best = d; bi = k; }
  }
  if (best <= 0) { _nx = V[bi]; _nz = -U[bi]; return best; }
  if (best >= lim) return best;
  let d2 = Infinity;
  for (let k = 0; k < n; k++) { // the nearest point is on an edge that can be seen from there
    const px = x - X[k], pz = z - Z[k];
    if (px * V[k] - pz * U[k] <= 0) continue;
    const t = clamp(px * U[k] + pz * V[k], 0, p.l[k]), dx = px - U[k] * t, dz = pz - V[k] * t, d = dx * dx + dz * dz;
    if (d < d2) { d2 = d; _nx = dx; _nz = dz; }
  }
  const d = Math.sqrt(d2) || 1e-9; _nx /= d; _nz /= d;
  return d;
}

// ================================================================ people
/** How far somebody reaches ahead, behind, to the left and to the right of the spot they stand on [m], tools included. */
const FORMS = Object.freeze({
  stand: [0.27, 0.22, 0.30, 0.30], push: [0.30, 0.52, 0.51, 0.51], hips: [0.27, 0.24, 0.45, 0.45], talk: [0.74, 0.24, 0.32, 0.38], point: [0.96, 0.24, 0.34, 0.44], walk: [0.50, 0.44, 0.33, 0.33], run: [0.62, 0.70, 0.42, 0.42],
  kneel: [0.80, 0.60, 0.36, 0.36], reach: [0.84, 0.36, 0.36, 0.46], cut: [1.12, 0.36, 0.42, 0.42], carry: [0.50, 0.44, 0.48, 0.48], screen: [0.66, 0.34, 0.96, 0.96],
  sweep: [1.0, 0.44, 0.40, 0.92], flag: [1.0, 0.30, 1.05, 1.52], sit: [0.62, 0.25, 0.32, 0.32], down: [0.92, 0.32, 0.36, 0.38], lie: [0.95, 0.95, 0.35, 0.35],
});
const CORNERS = { screen: true, sweep: true }; // a screen and a broom that swings have corners, people do not
export const BODY_KINDS = Object.freeze(Object.keys(FORMS));

class Body {
  constructor() { this.on = false; this.id = -1; this.x = this.z = 0; this.r = 0.3; this.yaw = NaN; this.f = this.b = this.w = this.v = 0.3; this.vx = this.vz = 0; this.still = true; this.rank = 0;
    this.held = false; this.hr = 0.3; this.side = 0; this.slow = 0; this.ox = this.oz = 0; this.wide = false; this.load = 0; this.at = NaN; this.sin = 0; this.cos = 1;
    this.to = { x: 0, z: 0, yaw: NaN, at: NaN, sin: 0, cos: 1, f: 0.3, b: 0.3, w: 0.3, v: 0.3, r: 0.3, wide: false }; } // the place they have booked, and how they will stand there
}
/** How far a person reaches from their spot toward the unit direction (dx, dz). */
function extent(b, dx, dz) {
  if (b.yaw !== b.yaw) return b.r;
  if (b.at !== b.yaw) { b.at = b.yaw; b.sin = Math.sin(b.yaw); b.cos = Math.cos(b.yaw); }
  const s = b.sin, c = b.cos, f = dx * s + dz * c, l = dx * c - dz * s, a = (f > 0 ? b.f : b.b) * f, w = (l > 0 ? b.w : b.v) * l;
  return b.wide ? Math.abs(a) + Math.abs(w) : Math.sqrt(a * a + w * w);
}

// ================================================================ the space
const CELL = 0.25, N = 320, HALF = N / 2, NCELL = N * N; // one map of 80 x 80 m per scene
const MAX_BODY = 72, MAX_BOX = 96, MAX_KEEP = 40, MAX_WRECK = 10, /* two scenes and all that wait, see the queue in rescue.js */ MAX_MAP = 2, ABOUT = 2.4;
const FAR = 250; // clearance is kept in centimetres, up to this
const HEAD = 2.0; // whatever hangs higher is walked under

class Field {
  constructor() {
    this.on = false; this.x0 = this.z0 = 0;
    this.solid = new Uint8Array(NCELL);  // clearance from the circuit's own solids, 0 = not asked yet
    this.thing = new Uint8Array(NCELL);  // clearance from wrecks, vehicles and other things
    this.version = -1;
  }
}

export class CrewSpace {
  constructor({ hit = null, ground = null } = {}) {
    this.hit = hit || (() => 0);
    this.ground = ground || (() => 0);
    this.version = 0; // counts every change of a thing, not of a person
    this.bodies = Array.from({ length: MAX_BODY }, () => new Body());
    this.wrecks = Array.from({ length: MAX_WRECK }, () => new Wreck());
    this.boxes = Array.from({ length: MAX_BOX }, () => new Poly(4));
    this.keeps = Array.from({ length: MAX_KEEP }, () => new Poly(4));
    this._boxAt = new Int16Array(1000).fill(-1); this._keepAt = new Int16Array(1000).fill(-1); // where to find an id; they run from 0 to 999
    this._near = new Array(MAX_BODY).fill(null); this._nNear = 0;
    this.fields = Array.from({ length: MAX_MAP }, () => new Field());
    this._things = []; // every outline that is on, rebuilt when something changes
    this._thingsAt = -1;
    this._things.length = MAX_BOX + MAX_WRECK * NPIECE; this._things.fill(null); this._nThings = 0;
    // A*
    this._g = new Float32Array(NCELL); this._stamp = new Uint32Array(NCELL); this._shut = new Uint32Array(NCELL); this._from = new Int32Array(NCELL); this._run = 0;
    this._heapC = new Int32Array(NCELL); this._heapF = new Float32Array(NCELL); this._heapN = 0;
    this._line = new Int32Array(1024);
    this._probe = new Body(); this._s = new Float64Array(8); this._n = new Float64Array(3);
    this.caps = new Float64Array(CAPS * 7); this.armGap = 0; this.wayX = this.wayZ = 0;
    this._about = new Array(MAX_BOX + MAX_WRECK * NPIECE).fill(null); this._nAbout = 0; this._aboutAt = -1; this._ax = this._az = this._here = NaN; // the things round whoever is on
    this.stats = { paths: 0, cells: 0, blocked: 0 };
  }

  reset() {
    for (const b of this.bodies) { b.on = false; b.held = false; b.id = -1; }
    for (const w of this.wrecks) { w.on = false; w.x = NaN; }
    for (const b of this.boxes) b.on = false;
    for (const k of this.keeps) k.on = false;
    for (const f of this.fields) f.on = false;
    this.version++;
  }

  // ---------------------------------------------------------------- people
  _body(id) { for (const b of this.bodies) if (b.on && b.id === id) return b; return null; }

  /** Add or move a person. With a yaw they take up the room of their pose (`kind`), without one a circle. */
  body(id, x, z, r = 0.3, kind = "stand", yaw = NaN) {
    let b = this._body(id);
    if (!b) {
      for (const q of this.bodies) if (!q.on) { b = q; break; }
      if (!b) return false;
      b.on = true; b.id = id; b.vx = b.vz = 0; b.held = false; b.rank = 0; b.side = 0; b.slow = 0; b.ox = x; b.oz = z;
    }
    const f = FORMS[kind] || FORMS.stand;
    b.x = x; b.z = z; b.r = r; b.yaw = yaw; b.f = f[0]; b.b = f[1]; b.w = Math.max(f[2], r); b.v = Math.max(f[3], r);
    b.wide = CORNERS[kind] === true; b.load = 0;
    b.still = kind !== "walk" && kind !== "run" && kind !== "carry";
    if (b.still) b.vx = b.vz = 0;
    return true;
  }
  /** They hold something: at least this much room ahead and to the right. */
  holding(id, front, right) { const b = this._body(id); if (b) { b.f = Math.max(b.f, front); b.v = Math.max(b.v, right); b.load = front > 0.4 ? 1 : 2; } }
  /** Metres free round a bag or an extinguisher if they stood here: at the right side, or in both hands before them. -1: in something solid; more than 0.04 is not counted. */
  burden(x, z, yaw, front) {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    let d = 0.04;
    for (let k = 0; k < 2; k++) {
      const r = front ? k ? 0.12 : -0.12 : k ? 0.40 : 0.20, a = front ? 0.42 : 0.06, X = x - c * r + s * a, Z = z + s * r + c * a;
      if (this.hit(X, Z, 0.10)) return -1;
      d = Math.min(d, this.thing(X, Z, 0.15) - 0.11);
    }
    return d;
  }
  /** Who gives way to whom: the lower rank does. The driver and a stretcher come first. */
  rank(id, n) { const b = this._body(id); if (b) b.rank = n; }
  drop(id) { const b = this._body(id); if (b) { b.on = false; b.held = false; b.id = -1; } }

  /** Metres between two people as they stand now, less the room each takes up in that direction. */
  gap(a, b, ax = a.x, az = a.z, bx = b.x, bz = b.z) {
    const dx = bx - ax, dz = bz - az, d = Math.sqrt(dx * dx + dz * dz) || 1e-6;
    return d - extent(a, dx / d, dz / d) - extent(b, -dx / d, -dz / d);
  }

  /** Book a spot, for a pose if it is known. It fails if it is taken, or if something stands there; asking again moves the booking. */
  reserve(id, x, z, r = 0.3, rt = r, kind = "", yaw = NaN, right = 0) {
    if (!this.clear(x, z, r, id, rt)) return false;
    let b = this._body(id);
    if (!b) { this.body(id, x, z, r); b = this._body(id); if (!b) return false; }
    const f = FORMS[kind], t = b.to;
    b.held = true; b.hr = r;
    t.x = x; t.z = z; t.r = r; t.yaw = f ? yaw : NaN; t.wide = CORNERS[kind] === true;
    if (f) { t.f = f[0]; t.b = f[1]; t.w = f[2]; t.v = Math.max(f[3], right); }
    return true;
  }
  /** Would they have the room to take up a pose here, with something that reaches `right`? Whoever walks past counts only if `all`. */
  free(id, x, z, yaw, kind = "stand", right = 0, all = false) {
    const f = FORMS[kind] || FORMS.stand, t = this._probe, sx = Math.sin(yaw), cz = Math.cos(yaw);
    t.x = x; t.z = z; t.yaw = yaw; t.f = f[0]; t.b = f[1]; t.w = f[2]; t.v = Math.max(f[3], right); t.wide = CORNERS[kind] === true;
    for (const b of this.bodies) if (b.on && b.id !== id) {
      if ((b.still || all) && (b.x - x) ** 2 + (b.z - z) ** 2 < 7 && this.gap(t, b) < 0.04) return false;
      if (b.held && (b.to.x - x) ** 2 + (b.to.z - z) ** 2 < 7 && this.gap(t, b.to) < 0.04) return false;
    }
    for (let q = -1; q <= 1; q++) {
      const a = q < 0 ? -f[1] + 0.12 : q ? f[0] - 0.12 : 0, m = q ? 0.14 : Math.min(0.3, f[2]);
      if (this.thing(x + sx * a, z + cz * a, m + 0.01) < m || this.hit(x + sx * a, z + cz * a, m)) return false;
    }
    if (right > 0.4 && this.burden(x, z, yaw, false) < 0.02) return false;
    if (right > 0.4 && kind === "kneel") for (let q = 0; q < 2; q++) { const r = 0.18 + q * 0.27, a = 0.21; if (this.thing(x - cz * r + sx * a, z + sx * r + cz * a, 0.17) < 0.16) return false; } // on one knee it hangs lower and further forward
    if (f[3] > 1.2) for (let q = -1; q <= 3; q++) { // the flag, everywhere it can be: a post is thin
      const a = yaw - Math.PI / 2 + q * 0.35, s = Math.sin(a), c = Math.cos(a), e = extent(t, s, c) + 0.04;
      for (let r = 0.6; r < e; r += 0.26) if (this.thing(x + s * r, z + c * r, 0.17) < 0.16 || this.hit(x + s * r, z + c * r, 0.16)) return false;
    }
    if (f[3] > 0.6) for (let q = 0; q < 8; q++) { // all round, with the tool
      const s = Math.sin(yaw + q * 0.7854), c = Math.cos(yaw + q * 0.7854), a = extent(t, s, c) - 0.12;
      if (a > 0.3 && (this.thing(x + s * a, z + c * a, 0.17) < 0.16 || this.hit(x + s * a, z + c * a, 0.16))) return false;
    }
    return true;
  }
  /** May they turn to this yaw where they stand, with what they hold, or does it come too close to somebody? */
  turns(id, yaw) {
    const me = this._body(id); if (!me) return true;
    const t = this._probe; t.x = me.x; t.z = me.z; t.yaw = yaw; t.f = me.f; t.b = me.b; t.w = me.w; t.v = me.v; t.wide = me.wide;
    for (const b of this.bodies) if (b.on && b !== me && (b.x - me.x) ** 2 + (b.z - me.z) ** 2 < 4) { const d = this.gap(t, b); if (d < 0.03 && d < this.gap(me, b) - 1e-4) return false; }
    return true;
  }
  release(id) { const b = this._body(id); if (b) b.held = false; }

  // ---------------------------------------------------------------- things
  wreck(slot, pos, quat, flags = 0) {
    const w = this.wrecks[slot];
    if (!w || !Number.isFinite(pos.x + pos.y + pos.z)) return;
    const f = withChildren(flags), q = quat;
    if (w.on && f === w.flags && Math.abs(pos.x - w.x) + Math.abs(pos.y - w.y) + Math.abs(pos.z - w.z) < 0.004
      && Math.abs(q.x * w.qx + q.y * w.qy + q.z * w.qz + q.w * w.qw) > 0.999995) return;
    w.on = true; w.flags = f; w.x = pos.x; w.y = pos.y; w.z = pos.z; w.qx = q.x; w.qy = q.y; w.qz = q.z; w.qw = q.w;
    const { x, y, z, w: s } = q, R = w.R;
    R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y + s * z); R[2] = 2 * (x * z - s * y);
    R[3] = 2 * (x * y - s * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z + s * x);
    R[6] = 2 * (x * z + s * y); R[7] = 2 * (y * z - s * x); R[8] = 1 - 2 * (x * x + y * y);
    const g = this.ground(pos.x, pos.z), floor = Number.isFinite(g) ? g : pos.y;
    for (let i = 0; i < NPIECE; i++) this._flatten(w, i, floor);
    w.version = ++this.version;
  }
  /** How high the car's origin must be for the lowest point that is still on it to touch the ground, whatever way up it lies. */
  stands(q, flags = 0) {
    const { x, y, z, w } = q, a = 2 * (x * y + w * z), b = 1 - 2 * (x * x + z * z), c = 2 * (y * z - w * x); // the world's up in the car's axes
    const f = withChildren(flags); let lo = 0;
    for (let i = 0; i < NPIECE; i++) {
      if (PB[i] >= 0 && f >> PB[i] & 1) continue;
      const o = i * 8, st = PC[o + 6], ct = PC[o + 7], h = PK[i] === WHEEL ? Math.abs(a) * PC[o + 3] + Math.sqrt(b * b + c * c) * PC[o + 4] : Math.abs(a) * PC[o + 3] + Math.abs(b * ct + c * st) * PC[o + 4] + Math.abs(-b * st + c * ct) * PC[o + 5];
      lo = Math.min(lo, a * PC[o] + b * PC[o + 1] + c * PC[o + 2] - h);
    }
    return -lo;
  }
  /** How far the car reaches from its origin toward (dx, dz) when it lies like this. */
  reaches(q, dx, dz) {
    const { x, y, z, w } = q, a = (1 - 2 * (y * y + z * z)) * dx + 2 * (x * z - w * y) * dz, b = 2 * (x * y - w * z) * dx + 2 * (y * z + w * x) * dz, c = 2 * (x * z + w * y) * dx + (1 - 2 * (x * x + y * y)) * dz;
    let far = 0;
    for (let i = 0; i < NPIECE; i++) {
      const o = i * 8, st = PC[o + 6], ct = PC[o + 7], h = PK[i] === WHEEL ? Math.abs(a) * PC[o + 3] + Math.sqrt(b * b + c * c) * PC[o + 4] : Math.abs(a) * PC[o + 3] + Math.abs(b * ct + c * st) * PC[o + 4] + Math.abs(-b * st + c * ct) * PC[o + 5];
      far = Math.max(far, a * PC[o] + b * PC[o + 1] + c * PC[o + 2] + h);
    }
    return far;
  }
  /** Metres from (x, z) to the outline of one wreck. */
  beyond(slot, x, z) {
    let best = 9; const w = this.wrecks[slot];
    if (w && w.on) for (const p of w.polys) if (p.on) { const dx = x - p.cx, dz = z - p.cz, far = best + p.r; if (far > 0 && dx * dx + dz * dz < far * far) best = Math.min(best, polyDistance(p, x, z)); }
    return best;
  }
  unwreck(slot) { const w = this.wrecks[slot]; if (w && w.on) { w.on = false; w.x = NaN; this.version++; } }

  /** Outline of one piece as it lies in the world. */
  _flatten(w, i, floor) {
    const p = w.polys[i], R = w.R, o = i * 8;
    p.on = false;
    if (PB[i] >= 0 && w.flags >> PB[i] & 1) return;
    const st = PC[o + 6], ct = PC[o + 7], wheel = PK[i] === WHEEL, hx = PC[o + 3], hy = PC[o + 4], hz = PC[o + 5];
    let n = 0, lo = Infinity, hi = -Infinity;
    for (let k = 0; k < (wheel ? 16 : 8); k++) {
      const x = PC[o] + (k & 1 ? hx : -hx);
      let y, z;
      if (wheel) { const a = (k >> 1) * TAU / 8; y = PC[o + 1] + Math.sin(a) * hy * 1.04; z = PC[o + 2] + Math.cos(a) * hy * 1.04; }
      else { const u = k & 2 ? hy : -hy, v = k & 4 ? hz : -hz; y = PC[o + 1] + ct * u - st * v; z = PC[o + 2] + st * u + ct * v; }
      const wy = w.y + R[1] * x + R[4] * y + R[7] * z;
      HX[n] = w.x + R[0] * x + R[3] * y + R[6] * z; HZ[n] = w.z + R[2] * x + R[5] * y + R[8] * z; n++;
      lo = Math.min(lo, wy); hi = Math.max(hi, wy);
    }
    if (lo > floor + HEAD) return; // on the hook, well overhead
    hullInto(p, n); p.on = true; p.y0 = lo - floor; p.y1 = hi - floor;
  }

  /** An upright box on the ground: a vehicle, an open door, a crane leg, a screen, a loose wheel. */
  box(id, x, z, yaw, halfL, halfW, y0 = 0, y1 = HEAD) {
    let p = this._find(this.boxes, this._boxAt, id);
    const key = x * 7.31 + z * 3.17 + yaw * 1.93 + halfL * 11.7 + halfW * 5.3;
    if (p && Math.abs(p.key - key) < 1e-5) return true;
    if (!p) { p = this._spare(this.boxes, this._boxAt, id); if (!p) return false; }
    const c = Math.cos(yaw), s = Math.sin(yaw);
    p.on = true; p.id = id; p.n = 4; p.key = key; p.y0 = y0; p.y1 = y1;
    for (let k = 0; k < 4; k++) { // anticlockwise
      const a = k === 0 || k === 3 ? -halfW : halfW, b = k < 2 ? -halfL : halfL;
      p.x[k] = x + c * a + s * b; p.z[k] = z - s * a + c * b;
    }
    p.bound(); this.version++;
    return true;
  }
  unbox(id) { const p = this._find(this.boxes, this._boxAt, id); if (p) { p.on = false; this.version++; } }
  _find(L, at, id) { const k = at[id], p = k >= 0 ? L[k] : null; return p && p.on && p.id === id ? p : null; }
  _spare(L, at, id) { for (let k = 0; k < L.length; k++) if (!L[k].on) { at[id] = k; return L[k]; } return null; }

  /** A strip nobody may stand in, though people may walk through it: the driver's way out, a swinging load. */
  keep(id, x0, z0, x1, z1, half) {
    const old = this._find(this.keeps, this._keepAt, id), key = x0 * 7.31 + z0 * 3.17 + x1 * 1.93 + z1 * 5.3 + half * 11.7;
    if (old && Math.abs(old.key - key) < 1e-5) return;
    const p = old || this._spare(this.keeps, this._keepAt, id);
    if (!p) return;
    const dx = x1 - x0, dz = z1 - z0, l = Math.sqrt(dx * dx + dz * dz), ux = l > 1e-3 ? dx / l * half : 0, uz = l > 1e-3 ? dz / l * half : half;
    HX[0] = x0 - ux - uz; HZ[0] = z0 - uz + ux; HX[1] = x0 - ux + uz; HZ[1] = z0 - uz - ux; HX[2] = x1 + ux + uz; HZ[2] = z1 + uz - ux; HX[3] = x1 + ux - uz; HZ[3] = z1 + uz + ux;
    p.on = true; p.id = id; p.key = key; hullInto(p, 4);
  }
  unkeep(id) { const p = this._find(this.keeps, this._keepAt, id); if (p) p.on = false; }

  _collect() {
    if (this._thingsAt === this.version) return;
    this._thingsAt = this.version;
    let n = 0;
    for (const p of this.boxes) if (p.on && p.y0 < HEAD) this._things[n++] = p;
    for (const w of this.wrecks) if (w.on) for (const p of w.polys) if (p.on) this._things[n++] = p;
    this._nThings = n;
  }
  /** The next questions are about this neighbourhood: only what stands there is looked at. NaN for no place in particular. */
  about(x, z) { this._ax = x; this._az = z; this._aboutAt = -1; }
  _choose() {
    this._aboutAt = this.version; let n = 0;
    for (let k = 0; k < this._nThings; k++) { const p = this._things[k], dx = this._ax - p.cx, dz = this._az - p.cz, far = ABOUT + p.r; if (dx * dx + dz * dz < far * far) this._about[n++] = p; }
    this._nAbout = n;
  }

  /** Metres from (x, z) to the nearest thing (not people, not the circuit); within `max`. Sets nx, nz: the way out. */
  thing(x, z, max = 3) {
    this._collect();
    let best = max, L = this._things, n = this._nThings; this.nx = 0; this.nz = 0;
    const ax = x - this._ax, az = z - this._az, q = ABOUT - max;
    if (q > 0 && ax * ax + az * az < q * q) { if (this._aboutAt !== this.version) this._choose(); L = this._about; n = this._nAbout; }
    for (let k = 0; k < n; k++) {
      const p = L[k], dx = x - p.cx, dz = z - p.cz, far = best + p.r;
      if (far <= 0 || dx * dx + dz * dz > far * far) continue;
      const d = polyDistance(p, x, z, best);
      if (d < best) { best = d; this.nx = _nx; this.nz = _nz; }
    }
    return best;
  }

  // ---------------------------------------------------------------- asking
  /** Is a circle free of the circuit, of things (within rt), of people and of the places they have booked? */
  clear(x, z, r = 0.3, ignore = -1, rt = r) {
    if (this.thing(x, z, rt + 0.01) < rt) return false;
    if (this.hit(x, z, Math.min(0.7, r))) return false;
    for (const b of this.bodies) {
      if (!b.on || b.id === ignore) continue;
      if (b.held) { const dx = x - b.to.x, dz = z - b.to.z, m = Math.max(0.55, r + b.hr); if (dx * dx + dz * dz < m * m) return false; if (!b.still) continue; }
      if (!b.still) continue;
      const dx = x - b.x, dz = z - b.z, d = Math.sqrt(dx * dx + dz * dz) || 1e-6;
      if (d < 0.55 || d < r + Math.max(b.r, extent(b, dx / d, dz / d))) return false;
    }
    return true;
  }
  /** Free metres round a spot, up to 1.5: things, people and their places. */
  room(x, z, ignore = -1) {
    let d = this.thing(x, z, 1.5);
    for (const b of this.bodies) if (b.on && b.id !== ignore) {
      const px = b.held ? b.to.x : b.x, pz = b.held ? b.to.z : b.z;
      d = Math.min(d, Math.sqrt((x - px) ** 2 + (z - pz) ** 2) - b.r);
    }
    return d;
  }
  within(p, x, z, r = 0) { return polyDistance(p, x, z) < r; }
  /** Is this spot in a strip that has to stay free? */
  kept(x, z, r = 0) { for (const p of this.keeps) if (p.on && polyDistance(p, x, z) < r) return true; return false; }

  /** The free spot nearest to a wished one, within `reach`, reserved for `id`. */
  place(id, x, z, r, reach, out) {
    for (let e = 0; e <= reach + 1e-6; e += 0.22) {
      const n = e < 0.1 ? 1 : Math.ceil(TAU * e / 0.35);
      let best = Infinity, bx = 0, bz = 0;
      for (let k = 0; k < n; k++) {
        const a = (k + (typeof id === "number" ? id * 0.37 : 0)) * TAU / n, px = x + Math.sin(a) * e, pz = z + Math.cos(a) * e;
        if (this.kept(px, pz, r) || !this.clear(px, pz, r, id)) continue;
        const cost = -Math.min(0.5, this.room(px, pz, id));
        if (cost < best) { best = cost; bx = px; bz = pz; }
      }
      if (best < Infinity && this.reserve(id, bx, bz, r)) { out[0] = bx; out[1] = bz; return true; }
    }
    return false;
  }

  /** Nearest point of a wreck's surface. out: x y z, normal x y z, signed distance, piece. */
  surface(slot, x, y, z, out) {
    const w = this.wrecks[slot], o = out || this._s;
    if (!w || !w.on) { o[6] = Infinity; return Infinity; }
    const R = w.R, dx = x - w.x, dy = y - w.y, dz = z - w.z;
    const d = carDistance(R[0] * dx + R[1] * dy + R[2] * dz, R[3] * dx + R[4] * dy + R[5] * dz, R[6] * dx + R[7] * dy + R[8] * dz, w.flags, o);
    const px = o[0], py = o[1], pz = o[2], nx = o[3], ny = o[4], nz = o[5];
    o[0] = w.x + R[0] * px + R[3] * py + R[6] * pz; o[1] = w.y + R[1] * px + R[4] * py + R[7] * pz; o[2] = w.z + R[2] * px + R[5] * py + R[8] * pz;
    o[3] = R[0] * nx + R[3] * ny + R[6] * nz; o[4] = R[1] * nx + R[4] * ny + R[7] * nz; o[5] = R[2] * nx + R[5] * ny + R[8] * nz;
    return d;
  }
  /** A point given in the car's own axes, in the world. */
  toWorld(slot, x, y, z, out) {
    const w = this.wrecks[slot], R = w.R;
    out[0] = w.x + R[0] * x + R[3] * y + R[6] * z; out[1] = w.y + R[1] * x + R[4] * y + R[7] * z; out[2] = w.z + R[2] * x + R[5] * y + R[8] * z;
    return out;
  }

  /** The other way round: a point in the world, in the car's own axes. */
  toCar(slot, x, y, z, out) {
    const w = this.wrecks[slot], R = w.R, dx = x - w.x, dy = y - w.y, dz = z - w.z;
    out[0] = R[0] * dx + R[1] * dy + R[2] * dz; out[1] = R[3] * dx + R[4] * dy + R[5] * dz; out[2] = R[6] * dx + R[7] * dy + R[8] * dz;
    return out;
  }

  /** How close one hand of this pose comes to a wreck [m], < 0: inside. */
  palm(slot, P, side, x, y, z, yaw, s = 1) {
    const w = this.wrecks[slot];
    if (!w || !w.on) return Infinity;
    const o = side > 0 ? 5 : 8, C = this.caps;
    hips(P, x, y, z, yaw, s); chest(P); copy(F2, F1); move(F2, side * SH_X, SH_Y, 0); rotX(F2, -P[o]); rotZ(F2, side * P[o + 1]); rotY(F2, -side * P[side > 0 ? 18 : 19]); move(F2, 0, -UARM, 0); rotX(F2, -P[o + 2]);
    _cap = 0; cap(C, F2, 0, -0.26, 0.002, 0, -0.355, 0.018, 0.021 * s);
    let best = Infinity; const S = this._s, N = this._n;
    for (let q = 0; q < 4; q++) { const t = q / 3, d = this.surface(slot, C[0] + (C[3] - C[0]) * t, C[1] + (C[4] - C[1]) * t, C[2] + (C[5] - C[2]) * t, S); if (d < best) { best = d; N[0] = S[3]; N[1] = S[4]; N[2] = S[5]; } }
    return best - C[6]; // and in _n the way out
  }
  /** Put a palm on a point of the surface, a little off it where a finger or the heel of the hand would go in. Returns how far the arm is too short. */
  press(slot, P, side, x, y, z, yaw, s, px, py, pz, nx, ny, nz) {
    let miss = touch(P, side, x, y, z, yaw, s, px, py, pz, nx, ny, nz);
    for (let q = 0; q < 3; q++) {
      const d = this.palm(slot, P, side, x, y, z, yaw, s);
      if (d > -0.006) break;
      if (q === 2) { miss = Math.max(miss, -d); break; } // something else is in the way of it: no hold
      const N = this._n; px -= N[0] * d; py -= N[1] * d; pz -= N[2] * d; miss = touch(P, side, x, y, z, yaw, s, px, py, pz, nx, ny, nz);
    }
    return miss;
  }
  /** The least gap between a body in a pose (20 channels, see bodyCapsules) and a wreck. Without `hands` that of the arms goes to armGap instead. */
  fits(slot, pose, x, y, z, yaw, scale = 1, hands = true) {
    const w = this.wrecks[slot];
    this.armGap = Infinity;
    if (!w || !w.on) return Infinity;
    const n = bodyCapsules(pose, x, y, z, yaw, scale, this.caps), C = this.caps;
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      const arm = !hands && k > 3 && k < 10;
      const o = k * 7, l = Math.sqrt((C[o + 3] - C[o]) ** 2 + (C[o + 4] - C[o + 1]) ** 2 + (C[o + 5] - C[o + 2]) ** 2), m = Math.max(1, Math.ceil(l / 0.09));
      for (let q = 0; q <= m; q++) {
        const t = q / m, d = this.surface(slot, C[o] + (C[o + 3] - C[o]) * t, C[o + 1] + (C[o + 4] - C[o + 1]) * t, C[o + 2] + (C[o + 5] - C[o + 2]) * t, null) - C[o + 6];
        if (arm) { if (d < this.armGap) this.armGap = d; } else if (d < best) best = d;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- ways
  /** Lay a map over a scene; ways are found inside it. */
  field(k, x, z) {
    const f = this.fields[k];
    if (f.on && Math.abs(f.x0 + HALF * CELL - x) < 4 && Math.abs(f.z0 + HALF * CELL - z) < 4) return;
    f.on = true; f.x0 = x - HALF * CELL; f.z0 = z - HALF * CELL; f.solid.fill(0); f.version = -1;
  }
  unfield(k) { this.fields[k].on = false; }
  _fieldAt(x, z, m = 1) { for (const f of this.fields) if (f.on && x > f.x0 + m && z > f.z0 + m && x < f.x0 + N * CELL - m && z < f.z0 + N * CELL - m) return f; return null; }

  _paint(f) {
    if (f.version === this.version) return;
    f.version = this.version; this._collect(); f.thing.fill(FAR);
    const reach = 0.9;
    for (let k = 0; k < this._nThings; k++) {
      const p = this._things[k], m = p.r + reach;
      const a0 = Math.max(0, Math.floor((p.cx - m - f.x0) / CELL)), a1 = Math.min(N - 1, Math.floor((p.cx + m - f.x0) / CELL));
      const b0 = Math.max(0, Math.floor((p.cz - m - f.z0) / CELL)), b1 = Math.min(N - 1, Math.floor((p.cz + m - f.z0) / CELL));
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
        const c = b * N + a, x = f.x0 + (a + 0.5) * CELL, z = f.z0 + (b + 0.5) * CELL, dx = x - p.cx, dz = z - p.cz, near = p.r + f.thing[c] / 100;
        if (dx * dx + dz * dz > near * near) continue;
        const d = polyDistance(p, x, z) * 100;
        if (d < f.thing[c]) f.thing[c] = d < 0 ? 0 : d;
      }
    }
  }
  /** Clearance of a cell from everything that does not walk [cm]. */
  _free(f, c) {
    let s = f.solid[c];
    if (!s) {
      const x = f.x0 + (c % N + 0.5) * CELL, z = f.z0 + (Math.floor(c / N) + 0.5) * CELL;
      s = f.solid[c] = this.hit(x, z, 0.2) ? 1 : this.hit(x, z, 0.32) ? 21 : this.hit(x, z, 0.45) ? 33 : this.hit(x, z, 0.7) ? 46 : FAR;
    }
    return Math.min(s, f.thing[c]);
  }

  /** Can somebody of radius r go straight from a to b? */
  straight(x0, z0, x1, z1, r = 0.3) {
    const f = this._fieldAt(x0, z0, 0.3), d = Math.sqrt((x1 - x0) ** 2 + (z1 - z0) ** 2), n = Math.ceil(d / 0.2);
    if (f) this._paint(f);
    for (let k = 1; k < n; k++) {
      const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n;
      if (f && x > f.x0 && z > f.z0 && x < f.x0 + N * CELL && z < f.z0 + N * CELL) {
        const c = Math.floor((z - f.z0) / CELL) * N + Math.floor((x - f.x0) / CELL);
        if (this._free(f, c) >= r * 100 + 12) continue;
      }
      const m = Math.min(r, 0.12 + 0.8 * Math.min(k, n - k) * d / n); // close to either end the end counts, not the way
      if (this.thing(x, z, m + 0.01) < m || this.hit(x, z, Math.min(m, 0.7))) return false;
    }
    return true;
  }

  /**
   * A way round everything that stands still. Fills `out` with corner points and the goal, returns how many;
   * 0 if there is no way. Outside the maps it is the straight line.
   */
  path(x0, z0, x1, z1, r, ignore, out) {
    const max = out.length >> 1, one = () => { out[0] = x1; out[1] = z1; return 1; };
    this.stats.paths++;
    const f = this._fieldAt(x0, z0, 0.3);
    if (!f || f !== this._fieldAt(x1, z1, 0.3)) return one();
    this._paint(f);
    if (this._lineOfSight(f, x0, z0, x1, z1, r, ignore)) return one();
    const cell = (x, z) => Math.floor((z - f.z0) / CELL) * N + Math.floor((x - f.x0) / CELL);
    const from = cell(x0, z0), to = cell(x1, z1), run = ++this._run, need = r * 100 - 4, tx = to % N, tz = (to / N) | 0;
    let near = 0;
    for (const b of this.bodies) if (b.on && b.id !== ignore && b.still && Math.abs(b.x - x0) + Math.abs(b.z - z0) < 60) this._near[near++] = b;
    this._nNear = near;
    const g = this._g, stamp = this._stamp, shut = this._shut, prev = this._from;
    this._heapN = 0; g[from] = 0; stamp[from] = run; prev[from] = -1; this._push(from, 0);
    let found = false, cells = 0;
    const a0 = this._free(f, from) - 10, a1 = this._free(f, to) - 10; // who starts beside a wall does not get out along it
    while (this._heapN) {
      const c = this._pop();
      if (c === to) { found = true; break; }
      if (shut[c] === run) continue;
      shut[c] = run;
      if (++cells > 5000) break;
      const cx = c % N, cz = (c / N) | 0;
      for (let k = 0; k < 8; k++) {
        const dx = DX[k], dz = DZ[k], nx = cx + dx, nz = cz + dz;
        if (nx < 1 || nz < 1 || nx > N - 2 || nz > N - 2) continue;
        const q = nz * N + nx;
        if (shut[q] === run) continue;
        const free = this._free(f, q);
        let step = k < 4 ? 1 : 1.4142;
        if (free < need) { // squeezed in: only on the first and the last bit of the way
          const wx = f.x0 + (nx + 0.5) * CELL, wz = f.z0 + (nz + 0.5) * CELL;
          const d0 = (wx - x0) ** 2 + (wz - z0) ** 2, d1 = (wx - x1) ** 2 + (wz - z1) ** 2;
          if (free < 1 || !(d0 <= 0.8 && free >= a0 || d1 <= 0.8 && free >= a1)) continue;
          step *= 4 + (need - free) * 0.15;
        } else if (free < need + 25) step *= 1.5;
        if (near) step += this._crowd(f, nx, nz, r);
        const v = g[c] + step;
        if (stamp[q] === run && g[q] <= v) continue;
        g[q] = v; stamp[q] = run; prev[q] = c;
        const ax = Math.abs(nx - tx), az = Math.abs(nz - tz);
        this._push(q, v + 1.2 * (Math.max(ax, az) + 0.4142 * Math.min(ax, az)));
      }
    }
    this.stats.cells += cells;
    if (!found) { this.stats.blocked++; return 0; }
    // back along the way, then keep only the corners that are needed
    const L = this._line; let n = 0;
    for (let c = to; c >= 0 && n < L.length; c = prev[c]) L[n++] = c;
    let px = x0, pz = z0, m = 0, i = n - 1; // L[n-1] is the start
    while (m < max - 1) {
      if (this._lineOfSight(f, px, pz, x1, z1, r, ignore)) break;
      let lo = i - 1, far = -1;
      for (let step = 1; lo > 0; lo -= step) { // walk on along the way while it can be seen
        const x = f.x0 + (L[lo] % N + 0.5) * CELL, z = f.z0 + (((L[lo] / N) | 0) + 0.5) * CELL;
        if (this._lineOfSight(f, px, pz, x, z, r, ignore)) far = lo; else if (far >= 0) break;
        if (far < 0 && i - lo > 4) break;
      }
      if (far < 0) far = Math.max(0, i - 1);
      if (far <= 0) break;
      px = f.x0 + (L[far] % N + 0.5) * CELL; pz = f.z0 + (((L[far] / N) | 0) + 0.5) * CELL;
      out[m * 2] = px; out[m * 2 + 1] = pz; m++; i = far;
    }
    out[m * 2] = x1; out[m * 2 + 1] = z1;
    return m + 1;
  }
  _lineOfSight(f, x0, z0, x1, z1, r, ignore) {
    const d = Math.sqrt((x1 - x0) ** 2 + (z1 - z0) ** 2), n = Math.ceil(d / 0.16), need = r * 100;
    for (let k = 1; k < n; k++) {
      const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n, a = Math.floor((x - f.x0) / CELL), b = Math.floor((z - f.z0) / CELL);
      if (a < 0 || b < 0 || a >= N || b >= N) return false;
      if (this._free(f, b * N + a) >= need + 18) continue;
      const m = Math.min(r, 0.10 + 0.8 * Math.min(k, n - k) * d / n);
      if (this.thing(x, z, m + 0.01) < m || this.hit(x, z, Math.min(0.7, m))) return false;
    }
    for (const b of this.bodies) {
      if (!b.on || b.id === ignore || !b.still) continue;
      const t = clamp(((b.x - x0) * (x1 - x0) + (b.z - z0) * (z1 - z0)) / (d * d || 1), 0, 1);
      if (t <= 0.001 || t >= 0.999) continue;
      const dx = b.x - x0 - (x1 - x0) * t, dz = b.z - z0 - (z1 - z0) * t;
      if (dx * dx + dz * dz < (b.w + r) ** 2) return false;
    }
    return true;
  }
  /** Going past people costs a little, going through where they stand costs a lot. */
  _crowd(f, cx, cz, r) {
    const x = f.x0 + (cx + 0.5) * CELL, z = f.z0 + (cz + 0.5) * CELL;
    let s = 0;
    for (let k = 0; k < this._nNear; k++) {
      const b = this._near[k], dx = x - b.x, dz = z - b.z, m = Math.max(b.w, (b.f + b.b) / 2) + r, d2 = dx * dx + dz * dz;
      if (d2 < m * m) s += 14; else if (d2 < (m + 0.35) ** 2) s += 0.7;
    }
    return s;
  }
  _push(c, f) {
    const C = this._heapC, F = this._heapF;
    if (this._heapN >= C.length) return;
    let i = this._heapN++;
    while (i > 0) { const p = (i - 1) >> 1; if (F[p] <= f) break; C[i] = C[p]; F[i] = F[p]; i = p; }
    C[i] = c; F[i] = f;
  }
  _pop() {
    const C = this._heapC, F = this._heapF, top = C[0], n = --this._heapN, c = C[n], f = F[n];
    let i = 0;
    for (;;) { let k = i * 2 + 1; if (k >= n) break; if (k + 1 < n && F[k + 1] < F[k]) k++; if (F[k] >= f) break; C[i] = C[k]; F[i] = F[k]; i = k; }
    C[i] = c; F[i] = f;
    return top;
  }

  // ---------------------------------------------------------------- walking among others
  /**
   * The velocity to walk with, given the one they would like. People look a second and a half ahead, pass on the
   * right if there is no better reason, slow down for a gap that is about to open, and stop rather than touch.
   */
  steer(id, wx, wz, dt, out) {
    const me = this._body(id);
    this.wayX = wx; this.wayZ = wz;
    if (!me) { out[0] = wx; out[1] = wz; return false; }
    const want = Math.sqrt(wx * wx + wz * wz);
    this.beside = 0.75; // how far whoever asked last is from the nearest thing, if that is less
    if (want < 1e-3) { me.vx = me.vz = 0; out[0] = out[1] = 0; return true; }
    let ux = wx / want, uz = wz / want, near = false;
    const by = this._least(me) + 0.05;
    if (this.hit(me.x, me.z, by)) { // beside a solid of the circuit: along it and round its corner, not against it
      let nx = 0, nz = 0;
      for (let q = 0; q < 8; q++) if (!this.hit(me.x + Math.sin(q * 0.7854) * 0.12, me.z + Math.cos(q * 0.7854) * 0.12, by)) { nx += Math.sin(q * 0.7854); nz += Math.cos(q * 0.7854); }
      const l = Math.sqrt(nx * nx + nz * nz), into = l > 0.5 ? (ux * nx + uz * nz) / l : 1;
      if (into < 0.25) { const tx = ux + (0.25 - into) * nx / l, tz = uz + (0.25 - into) * nz / l, t = Math.sqrt(tx * tx + tz * tz); if (t > 0.15) { ux = tx / t; uz = tz / t; wx = ux * want; wz = uz * want; } }
    }
    this.wayX = ux; this.wayZ = uz;
    for (const b of this.bodies) if (b.on && b !== me && (b.x - me.x) ** 2 + (b.z - me.z) ** 2 < (1.6 + want * 1.6) ** 2) { near = true; break; }
    let bx = wx, bz = wz, best = Infinity; this._here = NaN;
    const idle = Math.min(6, me.slow * 0.9); // standing about gets dearer the longer it lasts
    const beside = this.thing(me.x, me.z, 0.75), tight = beside < 0.75 || this.hit(me.x, me.z, 0.7) !== 0;
    this.beside = beside;
    if (near || tight) {
      for (let q = 0; q < NTRY; q++) {
        const c = TC[q], s = TS[q], v = want * TV[q], vx = (ux * c + uz * s) * v, vz = (uz * c - ux * s) * v;
        let cost = TW[q] + (v < 0.35 * want ? idle : 0) + (q && Math.abs(vx - me.vx) + Math.abs(vz - me.vz) > 0.4 ? 0.06 : 0);
        const t = v > 0.05 ? this._until(me, vx, vz, dt) : this._until(me, 0, 0, dt);
        if (t < 1.6) cost += t < 0.12 ? 40 : (1.6 - t) * 1.6 / (0.3 + t);
        if (cost >= best) continue;
        if (v > 0.05 && (!this._go(me, vx, vz) || tight && me.load && !this._free1(me, me.x + vx * 0.05, me.z + vz * 0.05, vx, vz, 0.05))) cost += 6;
        if (cost < best) { best = cost; bx = vx; bz = vz; }
      }
    }
    // Whatever was chosen: never closer to anybody than the two of them have room, never into a thing
    const h = Math.max(dt, 1 / 60) * 1.4 + 0.02;
    let k = 1;
    const edge = this._least(me), at = this.thing(me.x, me.z, edge + 0.08);
    if (at < edge + 0.03) { const into = bx * this.nx + bz * this.nz; if (into < 0) { bx -= into * this.nx; bz -= into * this.nz; } } // along it, not against it
    for (let tries = 0; tries < 4; tries++) {
      if (this._free1(me, me.x + bx * h * k, me.z + bz * h * k, bx * k, bz * k, h * k)) break;
      k = tries === 2 ? 0 : k * 0.4;
    }
    bx *= k; bz *= k;
    const went = (me.x - me.ox) ** 2 + (me.z - me.oz) ** 2; me.ox = me.x; me.oz = me.z; // what counts is whether they get on, not what they want
    me.slow = !(went > want * want * 0.12 * dt * dt) ? me.slow + dt : Math.max(0, me.slow - dt * 3);
    me.vx = bx; me.vz = bz; out[0] = bx; out[1] = bz;
    return k > 0;
  }
  /** How close the middle of somebody on foot may come to a thing: more with a load, and more at a run. */
  _least(me) { return me.w > 0.45 ? 0.46 : me.w > 0.4 ? 0.38 : me.w > 0.32 ? 0.32 : 0.30; }
  /** Metres to spare beyond that. */
  _spareRoom(me, x, z) {
    const m = this._least(me);
    return this.thing(x, z, m + 0.04) - m;
  }
  /** Seconds until this velocity brings me too close to somebody. */
  _until(me, vx, vz, dt) {
    let best = 9;
    for (const b of this.bodies) {
      if (!b.on || b === me) continue;
      const dx = b.x - me.x, dz = b.z - me.z, d2 = dx * dx + dz * dz;
      if (d2 > 36) continue;
      const share = b.still ? 0 : b.rank < me.rank ? 0.5 : 1, rx = vx - b.vx * share, rz = vz - b.vz * share, d = Math.sqrt(d2) || 1e-6;
      const m = extent(me, dx / d, dz / d) + extent(b, -dx / d, -dz / d) + 0.05, c = d2 - m * m, k = dx * rx + dz * rz;
      if (c <= 0) { if (k > 0) best = Math.min(best, 0.02); continue; } // too close already: only the ways apart are free
      if (k <= 0) continue;
      const a = rx * rx + rz * rz, disc = k * k - a * c;
      if (disc <= 0 || a < 1e-6) continue;
      best = Math.min(best, (k - Math.sqrt(disc)) / a);
    }
    return best;
  }
  /** Is the ground free for the next steps at this velocity? */
  _go(me, vx, vz) {
    const r = this._least(me) + 0.01, here = this._here === this._here ? this._here : (this._here = this.thing(me.x, me.z, 1)), v = Math.sqrt(vx * vx + vz * vz), f = 0.42 / v;
    for (let k = 1; k <= 2; k++) {
      const x = me.x + vx * 0.2 * k, z = me.z + vz * 0.2 * k, d = this.thing(x, z, r + 0.01);
      if (d < r && d < here - 0.01) return false;
      if (this.hit(x, z, r) && !this.hit(me.x, me.z, r)) return false;
    }
    return here < 0.02 || this.thing(me.x + vx * f, me.z + vz * f, 0.1) > 0.07 && !this.hit(me.x + vx * f, me.z + vz * f, 0.05); // and for the foot that swings ahead
  }
  _free1(me, x, z, vx, vz, h, narrow = false) {
    const room = !narrow && vx * vx + vz * vz > 0.1 ? me.room ?? 0.08 : 0.02; // whoever walks swings his arms and legs: a hand's breadth more than for a careful step
    for (const b of this.bodies) {
      if (!b.on || b === me) continue;
      const bx = b.x + b.vx * h * 0.5, bz = b.z + b.vz * h * 0.5, dx = bx - x, dz = bz - z;
      if (dx * dx + dz * dz > 4) continue;
      const now = this.gap(me, b), then = this.gap(me, b, x, z, bx, bz);
      if (then < room && then < now - 1e-4 && dx * dx + dz * dz < (b.x - me.x) ** 2 + (b.z - me.z) ** 2) return false;
    }
    const d = this._spareRoom(me, x, z);
    if (d < 0 && d < this._spareRoom(me, me.x, me.z) - 1e-3) return false;
    for (let m = this._least(me); m > 0 && this.hit(x, z, m); m = Math.ceil(m * 25 - 1.001) / 25) if (!this.hit(me.x, me.z, m)) return false; // never nearer to a solid than before
    const v = Math.sqrt(vx * vx + vz * vz);
    if (me.load) { // what they hold, before them or at their right side, must not go into anything either
      const d = this.burden(x, z, me.yaw, me.load === 1);
      if (d < 0.02 && d < this.burden(me.x, me.z, me.yaw, me.load === 1) - 1e-4) return false;
    }
    if (v > 0 && me.yaw === me.yaw && !(me.held && (me.to.x - x) ** 2 + (me.to.z - z) ** 2 < 0.36)) { // a stride reaches 40 cm before them, however slow it is
      const s = Math.sin(me.yaw) * 0.40, c = Math.cos(me.yaw) * 0.40;
      for (let q = -0.22; q < 0.3; q += 0.44) if (this.hit(x + s + c * q, z + c - s * q, 0.06) && !this.hit(me.x + s + c * q, me.z + c - s * q, 0.06)) return false;
    }
    if (v > 0.3) { // and slowly where the foot that swings ahead would go into something
      const f = (0.2 + Math.min(0.32, v * 0.17)) / v;
      if (this.thing(me.x, me.z, 0.05) > 0.04 && (this.thing(x + vx * f, z + vz * f, 0.06) < 0.05 || this.hit(x + vx * f, z + vz * f, 0.17) && !this.hit(me.x, me.z, 0.17))) return false;
    }
    return true;
  }
  /** How far off they keep from others while they walk: more for whoever only strolls about. */
  berth(id, m) { const b = this._body(id); if (b) b.room = m; }
  /** A way out of a standstill must pass the other people, not just end
   * beyond them. Check the closest point of the proposed short walk. */
  canPass(id, dx, dz) {
    const me = this._body(id), length2 = dx * dx + dz * dz;
    if (!me || !length2) return true;
    for (const b of this.bodies) {
      if (!b.on || b === me) continue;
      const x = b.x - me.x, z = b.z - me.z;
      const u = Math.min(1, (x * dx + z * dz) / length2);
      if (u <= 0) continue; // stepping away
      if ((x - u * dx) ** 2 + (z - u * dz) ** 2 < (me.r + b.r) ** 2) return false;
      const room = this.gap(me, b, me.x + u * dx, me.z + u * dz);
      if (room < 0.04 && room < this.gap(me, b)) return false;
    }
    return true;
  }
  /** Is there room for this step among the people alone? For whoever climbs out of a vehicle. */
  mates(id, vx, vz, dt) {
    const me = this._body(id), h = dt * 1.4 + 0.02;
    if (!me) return true;
    me.vx = vx; me.vz = vz;
    for (const b of this.bodies) {
      if (!b.on || b === me) continue;
      const now = this.gap(me, b);
      if (now < 1 && this.gap(me, b, me.x + vx * h, me.z + vz * h) < 0.04 && this.gap(me, b, me.x + vx * h, me.z + vz * h) < now - 1e-4) { me.vx = me.vz = 0; return false; }
    }
    return true;
  }
  /** Is this place on one of the maps? */
  mapped(x, z) { return this._fieldAt(x, z, 1) !== null; }
  /** May they take this step? Whoever walks tells the others with it how fast they are going. */
  safe(id, vx, vz, dt) { return this.stepFits(id, vx, vz, dt, false); }
  /** When the normal berth is impossible, keep the physical checks. */
  stepFits(id, vx, vz, dt, narrow) {
    const me = this._body(id), h = Math.max(dt, 1 / 60) * 1.4 + 0.02;
    if (!me) return true;
    const ok = this._free1(me, me.x + vx * h, me.z + vz * h, vx, vz, h, narrow);
    me.vx = ok ? vx : 0; me.vz = ok ? vz : 0;
    return ok;
  }
}
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1];
// Velocities to weigh: angle to the wished one (+ is to the right), share of the speed, and what it costs
const TRY = [[0, 1, 0], [0.26, 1, 0.10], [-0.26, 1, 0.16], [0.52, 1, 0.24], [-0.52, 1, 0.34], [0.87, 0.9, 0.5], [-0.87, 0.9, 0.62], [1.3, 0.75, 0.95], [-1.3, 0.75, 1.1],
  [0, 0.6, 0.3], [0.4, 0.6, 0.42], [-0.4, 0.6, 0.5], [0, 0.3, 0.6], [0.9, 0.4, 0.8], [-0.9, 0.4, 0.9], [1.9, 0.5, 1.7], [-1.9, 0.5, 1.85], [2.7, 0.4, 2.3], [0, 0, 1.0]];
const NTRY = TRY.length, TC = TRY.map((t) => Math.cos(t[0])), TS = TRY.map((t) => -Math.sin(t[0])), TV = TRY.map((t) => t[1]), TW = TRY.map((t) => t[2]);

// ================================================================ the body
// Sizes of the figures of crowd-life.js, and its 20 pose channels in their order
const HIP_H = 0.05, HIP_X = 0.09, THIGH = 0.40, SHIN = 0.45, WAIST = 0.06, NECK = 0.48, SH_X = 0.19, SH_Y = 0.42, UARM = 0.28, FARM = 0.29;
export const CH = Object.freeze({ SB: 0, SR: 1, SY: 2, HP: 3, HY: 4, LR: 5, LA: 6, LE: 7, RR: 8, RA: 9, RE: 10, HL: 11, KL: 12, HR: 13, KR: 14, BOB: 15, RP: 16, HA: 17, LT: 18, RT: 19 });
export const BODY = Object.freeze({ HIP_H, HIP_X, THIGH, SHIN, WAIST, NECK, SH_X, SH_Y, UARM, FARM });

// The folding privacy screen is placed at a scaled stride, but the
// handles and poles are life size. The vertical grips face the bearer.
export const SCREEN = Object.freeze({
  stride: 0.56, inset: 0.122, span: 0.30, radius: 0.0095, low: 0.96, high: 1.61,
  wristOut: 0.042, wristBack: 0.023, twist: 0.27,
  levels: [[1.38, 1.15], [1.21, 1.34], [1.43, 1.22], [1.20, 1.41]],
});
/** Order of the capsules bodyCapsules() writes, 7 numbers each: from x y z, to x y z, radius. */
export const CAP_NAMES = Object.freeze(["head", "chest", "belly", "hips", "left arm", "left forearm", "left hand", "right arm", "right forearm", "right hand",
  "left thigh", "left shin", "left foot", "right thigh", "right shin", "right foot"]);
const CAPS = CAP_NAMES.length;

// A frame is 12 numbers: x axis, y axis, z axis, origin
const F0 = new Float64Array(12), F1 = new Float64Array(12), F2 = new Float64Array(12);
const copy = (d, s) => { for (let k = 0; k < 12; k++) d[k] = s[k]; };
function move(f, x, y, z) { for (let k = 0; k < 3; k++) f[9 + k] += f[k] * x + f[3 + k] * y + f[6 + k] * z; }
function rotX(f, a) { const c = Math.cos(a), s = Math.sin(a); for (let k = 0; k < 3; k++) { const y = f[3 + k], z = f[6 + k]; f[3 + k] = c * y + s * z; f[6 + k] = -s * y + c * z; } }
function rotY(f, a) { const c = Math.cos(a), s = Math.sin(a); for (let k = 0; k < 3; k++) { const x = f[k], z = f[6 + k]; f[k] = c * x - s * z; f[6 + k] = s * x + c * z; } }
function rotZ(f, a) { const c = Math.cos(a), s = Math.sin(a); for (let k = 0; k < 3; k++) { const x = f[k], y = f[3 + k]; f[k] = c * x + s * y; f[3 + k] = -s * x + c * y; } }
let _cap = 0;
function cap(out, f, x0, y0, z0, x1, y1, z1, r) {
  const o = _cap++ * 7;
  for (let k = 0; k < 3; k++) { out[o + k] = f[9 + k] + f[k] * x0 + f[3 + k] * y0 + f[6 + k] * z0; out[o + 3 + k] = f[9 + k] + f[k] * x1 + f[3 + k] * y1 + f[6 + k] * z1; }
  out[o + 6] = r;
}
/** Hips of somebody standing at (x, y, z): the lower foot is on the ground. */
function hips(P, x, y, z, yaw, s, roll = 0) {
  F0.fill(0); F0[0] = F0[4] = F0[8] = s; F0[9] = x; F0[10] = y; F0[11] = z;
  rotY(F0, yaw); if (P[16]) rotX(F0, P[16]); if (roll) rotZ(F0, roll);
  const ca = Math.cos(P[17]), l = (THIGH * Math.cos(P[11]) + SHIN * Math.cos(P[11] - P[12])) * ca, r = (THIGH * Math.cos(P[13]) + SHIN * Math.cos(P[13] - P[14])) * ca;
  move(F0, 0, HIP_H + Math.max(l, r, 0.06) + P[15], 0);
}
function chest(P) { copy(F1, F0); move(F1, 0, WAIST, 0); rotY(F1, P[2]); rotX(F1, P[0]); rotZ(F1, P[1]); }

/** Bearing of a point from the neck, in the frame of the posed shoulders. */
export function neckAim(P, x, y, z, yaw, s, point, out) {
  hips(P, x, y, z, yaw, s); chest(P); move(F1, 0, NECK, 0);
  const dx = point[0] - F1[9], dy = point[1] - F1[10], dz = point[2] - F1[11];
  const right = dx * F1[0] + dy * F1[1] + dz * F1[2];
  const up = dx * F1[3] + dy * F1[4] + dz * F1[5];
  const ahead = dx * F1[6] + dy * F1[7] + dz * F1[8];
  const range = Math.hypot(right, ahead);
  // The eye line is 15 cm above the pivot. Some of the turn belongs to
  // the eyes themselves. Avoid a full neck twist to see straight down.
  const eye = Math.asin(Math.min(0.6, 0.15 * s * s / Math.max(1e-6, Math.hypot(range, up))));
  const yawToPoint = Math.atan2(right, ahead);
  const turn = yawToPoint * Math.min(0.9, range / (0.24 * s * s));
  const pitch = 0.9 * (Math.atan2(-up, range) + eye);
  const limit = Math.max(1, Math.hypot(turn / 1.14, pitch / 0.76));
  out[0] = turn / limit;
  out[1] = pitch / limit;
  out[2] = yawToPoint;
}

// Turning about a bent spine also tips the ear toward the shoulder.
// Counter part of that roll about the gaze axis. Fade the correction
// near vertical sightlines, where a horizon no longer defines a roll.
export function headBalance(f, o) {
  const x = f[o + 1], y = f[o + 4];
  if (y <= 0 || !x) return 0;
  const scale = Math.hypot(f[o], x, f[o + 2]) || 1;
  const t = clamp((y / scale - 0.12) / (0.58 - 0.12), 0, 1);
  return -clamp(Math.atan2(x, y) * 0.73, -0.315, 0.315) * (t * t * (3 - 2 * t));
}

/** The whole body as capsules in the world. Match the roll of a head with a gaze target. */
export function bodyCapsules(P, x, y, z, yaw, s, out, balance = false) {
  _cap = 0;
  hips(P, x, y, z, yaw, s); chest(P);
  copy(F2, F1); move(F2, 0, NECK, 0); rotY(F2, P[4]); rotX(F2, P[3]);
  if (balance) rotZ(F2, headBalance(F2, 0));
  cap(out, F2, 0, 0.17, 0, 0, 0.21, 0, 0.135 * s);
  cap(out, F1, -0.08, 0.35, 0, 0.08, 0.35, 0, 0.108 * s);
  cap(out, F1, -0.05, 0.13, 0, 0.05, 0.13, 0, 0.108 * s);
  cap(out, F0, -0.05, -0.02, 0, 0.05, -0.02, 0, 0.108 * s);
  for (let k = 0; k < 2; k++) {
    const g = k ? -1 : 1, o = k ? 8 : 5;
    copy(F2, F1); move(F2, g * SH_X, SH_Y, 0); rotX(F2, -P[o]); rotZ(F2, g * P[o + 1]); rotY(F2, -g * P[18 + k]);
    cap(out, F2, 0, 0, 0, 0, -UARM, 0, 0.052 * s);
    move(F2, 0, -UARM, 0); rotX(F2, -P[o + 2]);
    cap(out, F2, 0, 0, 0, 0, -0.23, 0, 0.038 * s);
    cap(out, F2, 0, -0.26, 0.002, 0, -0.355, 0.018, 0.021 * s);
  }
  for (let k = 0; k < 2; k++) {
    const g = k ? -1 : 1, o = k ? 13 : 11;
    copy(F2, F0); move(F2, g * HIP_X, -HIP_H, 0); rotZ(F2, g * P[17]); rotX(F2, -P[o]);
    cap(out, F2, 0, 0, 0, 0, -THIGH, 0, 0.068 * s);
    move(F2, 0, -THIGH, 0); rotX(F2, P[o + 1]);
    cap(out, F2, 0, 0, 0, 0, -0.35, 0, 0.052 * s);
    cap(out, F2, 0, -0.405, -0.03, 0, -0.405, 0.135, 0.046 * s);
  }
  return CAPS;
}

function forearm(P, side, x, y, z, yaw, s, out) {
  const o = side > 0 ? 5 : 8;
  shoulderAt(P, side, x, y, z, yaw, s, out);
  rotX(F1, -P[o]); rotZ(F1, side * P[o + 1]); rotY(F1, -side * P[side > 0 ? 18 : 19]);
  move(F1, 0, -UARM, 0);
  rotX(F1, -P[o + 2]);
}

// Apply wrist roll and flex after the elbow, in the same order as the skin.
export function wristFrame(p, P, side, grip, out) {
  forearm(P, side, p.x, p.y, p.z, p.yaw, p.scale, out);
  move(F1, 0, -0.235, 0);
  rotY(F1, -side * grip[0]); rotZ(F1, side * grip[1]);
  copy(out, F1);
}

// Contact points follow the joints of the detailed glove in crew-figures.
function fingerPoint(out, at, x, y) {
  for (let k = 0; k < 3; k++) out[at + k] = F1[9 + k] + x * F1[k] + y * F1[3 + k];
}
export function gloveContacts(p, P, side, grip, out) {
  forearm(P, side, p.x, p.y, p.z, p.yaw, p.scale, out);
  move(F1, 0, -0.235, 0);
  rotY(F1, -side * grip[0]); rotZ(F1, side * grip[1]);
  fingerPoint(out, 0, -side * 0.019, -0.055);
  move(F1, 0, -0.088, 0); rotZ(F1, -side * grip[2]);
  fingerPoint(out, 3, -side * 0.015, -0.017);
  move(F1, 0, -0.038, 0); rotZ(F1, -side * grip[3]);
  fingerPoint(out, 6, -side * 0.010, -0.025);
}

/** Point in the frame of the forearm, measured from the elbow before wrist roll. */
export function inForearm(P, side, x, y, z, yaw, s, point, out) {
  forearm(P, side, x, y, z, yaw, s, out);
  const dx = point[0] - F1[9], dy = point[1] - F1[10], dz = point[2] - F1[11], k = 1 / (s * s);
  for (let j = 0; j < 3; ++j) {
    const a = j * 3;
    out[j] = (dx * F1[a] + dy * F1[a + 1] + dz * F1[a + 2]) * k;
  }
  return out;
}

/** Where a shoulder is in the world. */
export function shoulderAt(P, side, x, y, z, yaw, s, out) {
  hips(P, x, y, z, yaw, s); chest(P); move(F1, side * SH_X, SH_Y, 0);
  out[0] = F1[9]; out[1] = F1[10]; out[2] = F1[11];
  return out;
}

/**
 * Bend one arm (side +1 left, -1 right) of a pose so that its wrist comes to a point in the world. `twist` swings
 * the elbow out (0 straight down). Returns how much is missing if the point is out of reach [m].
 */
export function armTo(P, side, x, y, z, yaw, s, tx, ty, tz, twist = 0.35, palm = false, roll = 0) {
  hips(P, x, y, z, yaw, s, roll); chest(P); move(F1, side * SH_X, SH_Y, 0);
  const i2 = 1 / (s * s), dx = tx - F1[9], dy = ty - F1[10], dz = tz - F1[11];
  let ax = (F1[0] * dx + F1[1] * dy + F1[2] * dz) * i2, ay = (F1[3] * dx + F1[4] * dy + F1[5] * dz) * i2, az = (F1[6] * dx + F1[7] * dy + F1[8] * dz) * i2;
  const d = Math.sqrt(ax * ax + ay * ay + az * az) || 1e-6, reach = UARM + FARM - 0.004, u = clamp(d, 0.16, reach);
  ax *= u / d; ay *= u / d; az *= u / d;
  const elbow = Math.acos(clamp((u * u - UARM * UARM - FARM * FARM) / (2 * UARM * FARM), -1, 1));
  const hy = -(UARM + FARM * Math.cos(elbow)), hz = FARM * Math.sin(elbow), o = side > 0 ? 5 : 8;
  // The hand after the twist about the upper arm, then the arm out to the side, then up. Far to one side the forearm has to swing that way
  if (palm && hz > .001) {
    // As the wreck rolls, a palm moving across the chest can pull
    // the elbow past the ribs. Use the remaining swivel about the
    // upper arm first. Solve for the same wrist point at 0.78 rad
    // of adduction, with some freedom left for the shoulder.
    const need = (-side * ax + Math.sin(.78) * hy) / (Math.cos(.78) * hz);
    if (need > Math.sin(twist)) twist = Math.asin(Math.min(.993, need));
  }
  let t = -side * twist;
  if (Math.abs(ax) > Math.sqrt((Math.sin(t) * hz) ** 2 + hy * hy) * 0.999) t = (ax < 0 ? -1 : 1) * Math.asin(Math.min(1, 1.02 * Math.sqrt(Math.max(0, ax * ax - hy * hy)) / Math.max(1e-6, hz) + 0.01));
  const x1 = Math.sin(t) * hz, z1 = Math.cos(t) * hz, rho = Math.sqrt(x1 * x1 + hy * hy), a = Math.atan2(-hy, x1), b = Math.acos(clamp(ax / rho, -1, 1));
  const q = Math.abs(a - b) <= Math.abs(a + b) ? a - b : a + b, y2 = Math.sin(q) * x1 + Math.cos(q) * hy;
  P[o] = wrap(Math.atan2(z1, y2) - Math.atan2(az, ay)); P[o + 1] = side * q; P[o + 2] = elbow; P[side > 0 ? 18 : 19] = -side * t;
  return Math.max(0, d - reach) * s;
}
/** The angles of one arm (side +1 left, -1 right) whose elbow and wrist are at these places of the world: armTo() backwards. */
export function armFrom(P, side, x, y, z, yaw, s, ex, ey, ez, hx, hy, hz) {
  hips(P, x, y, z, yaw, s); chest(P); move(F1, side * SH_X, SH_Y, 0);
  fitArm(P, side, s, ex, ey, ez, hx, hy, hz);
}

/** Reach from a seated pose. Project the elbow guide onto the circle
 * of possible elbows, keeping a bent arm below the wheel as we lean. */
export function braceArm(P, side, root, s, hx, hy, hz, guide) {
  hips(P, root[0], root[1], root[2], root[3], s, root[4]); chest(P); move(F1, side * SH_X, SH_Y, 0);
  const x = F1[9], y = F1[10], z = F1[11];
  const len = Math.hypot(hx - x, hy - y, hz - z) || 1e-6;
  const a = (hx - x) / len, b = (hy - y) / len, c = (hz - z) / len;
  const u = guide[0] - x, v = guide[1] - y, w = guide[2] - z;
  const dot = a * u + b * v + c * w;
  const dx = u - dot * a, dy = v - dot * b, dz = w - dot * c;
  const d = clamp(len / s, .16, UARM + FARM - .004);
  const along = (UARM * UARM - FARM * FARM + d * d) / (2 * d);
  const r = s * Math.sqrt(Math.max(0, UARM * UARM - along * along)) / (Math.hypot(dx, dy, dz) || 1e-6);
  fitArm(P, side, s, x + s * along * a + r * dx, y + s * along * b + r * dy, z + s * along * c + r * dz,
    x + s * d * a, y + s * d * b, z + s * d * c);
}

function fitArm(P, side, s, ex, ey, ez, hx, hy, hz) {
  const o = side > 0 ? 5 : 8, t = side > 0 ? 18 : 19, dx = ex - F1[9], dy = ey - F1[10], dz = ez - F1[11], l = (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6) * s;
  const ax = (F1[0] * dx + F1[1] * dy + F1[2] * dz) / l, ay = (F1[3] * dx + F1[4] * dy + F1[5] * dz) / l, az = (F1[6] * dx + F1[7] * dy + F1[8] * dz) / l;
  P[o] = Math.atan2(az, -ay); P[o + 1] = Math.asin(clamp(side * ax, -1, 1));
  copy(F2, F1); rotX(F2, -P[o]); rotZ(F2, side * P[o + 1]);
  const fx = hx - ex, fy = hy - ey, fz = hz - ez, m = (Math.sqrt(fx * fx + fy * fy + fz * fz) || 1e-6) * s;
  const bx = (F2[0] * fx + F2[1] * fy + F2[2] * fz) / m, by = (F2[3] * fx + F2[4] * fy + F2[5] * fz) / m, bz = (F2[6] * fx + F2[7] * fy + F2[8] * fz) / m;
  P[o + 2] = Math.acos(clamp(-by, -1, 1)); if (P[o + 2] > 0.06) P[t] = Math.atan2(-side * bx, bz);
}
const T3 = new Float64Array(3);
/**
 * Lay one palm on a surface: point (px, py, pz) with the normal (nx, ny, nz). The wrist stays off it by as much as
 * the hand needs at the angle it comes in. Returns how much is missing if the point is out of reach [m].
 */
export function touch(P, side, x, y, z, yaw, s, px, py, pz, nx, ny, nz, twist = 0.35) {
  shoulderAt(P, side, x, y, z, yaw, s, T3);
  let fx = px - T3[0], fy = py - T3[1], fz = pz - T3[2], miss = 0;
  for (let k = 0; k < 4; k++) {
    const l = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1; fx /= l; fy /= l; fz /= l;
    const n = fx * nx + fy * ny + fz * nz, off = (0.034 - Math.min(0.065 * n, -0.03 * n)) * s, a = 0.045 * s;
    const tx = px - (fx - nx * n) * a + nx * off, ty = py - (fy - ny * n) * a + ny * off, tz = pz - (fz - nz * n) * a + nz * off;
    miss = armTo(P, side, x, y, z, yaw, s, tx, ty, tz, twist, true);
    copy(F2, F1); // F1 is the chest moved to this shoulder; from there to the forearm
    const o = side > 0 ? 5 : 8;
    rotX(F2, -P[o]); rotZ(F2, side * P[o + 1]); rotY(F2, -side * P[side > 0 ? 18 : 19]); rotX(F2, -P[o + 2]);
    fx = -F2[3]; fy = -F2[4]; fz = -F2[5];
  }
  return miss;
}
const wrap = (a) => { a = (a + Math.PI) % TAU; return a < 0 ? a + Math.PI : a - Math.PI; };

/** The outline on the ground of a box that lies anywhere, turned any way: what people have to walk round. q: x y z w. */
export function groundOutline(o, x, y, z, q, hx, hy, hz) {
  const [X, Y, Z, W] = Array.isArray(q) ? q : [q.x, q.y, q.z, q.w];
  // the three edges of the box in the world, one after the other
  const ax = 1 - 2 * (Y * Y + Z * Z), ay = 2 * (X * Y + W * Z), az = 2 * (X * Z - W * Y), bx = 2 * (X * Y - W * Z), by = 1 - 2 * (X * X + Z * Z), bz = 2 * (Y * Z + W * X), cx = 2 * (X * Z + W * Y), cy = 2 * (Y * Z - W * X), cz = 1 - 2 * (X * X + Y * Y);
  o.yaw = Math.abs(cy) > 0.8 ? Math.atan2(ax, az) : Math.atan2(cx, cz); // it stands on end
  const s = Math.sin(o.yaw), c = Math.cos(o.yaw), up = hx * Math.abs(ay) + hy * Math.abs(by) + hz * Math.abs(cy);
  o.x = x; o.z = z; o.y = y - up; o.height = 2 * up;
  o.halfL = hx * Math.abs(ax * s + az * c) + hy * Math.abs(bx * s + bz * c) + hz * Math.abs(cx * s + cz * c);
  o.halfW = hx * Math.abs(ax * c - az * s) + hy * Math.abs(bx * c - bz * s) + hz * Math.abs(cx * c - cz * s);
  return o;
}

export const _test = { pieceDistance, polyDistance, Poly, hullInto, HX, HZ, extent, NPIECE, CELL, N, FORMS };
