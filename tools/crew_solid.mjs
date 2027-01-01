// Solids made of drawn triangles, for the checks that boxes and capsules are too coarse for: a rescuer on a step, in a doorway or on a seat.
//
// A solid is a grid of small cells. Whatever cannot be reached from outside belongs to it, and every cell knows its distance to the open air.
import { Quaternion, Vector3 } from "../worker/public/vendor/three.module.js";

const FAR = 1e9, RIDER = 2;

/** Squared distances along one line of the grid (Felzenszwalb and Huttenlocher, Distance Transforms of Sampled Functions). */
function line(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -FAR; z[1] = FAR;
  for (let q = 1; q < n; q++) {
    let s;
    do { const r = v[k]; s = (f[q] + q * q - f[r] - r * r) / (2 * q - 2 * r); } while (s <= z[k] && --k > -1);
    k++; v[k] = q; z[k] = s; z[k + 1] = FAR;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const r = v[k]; d[q] = (q - r) * (q - r) + f[r]; }
}

export class Solid {
  /** tris: nine numbers for each triangle; h: size of a cell [m]. */
  constructor(tris, h = 0.03, panel = false) {
    const lo = [FAR, FAR, FAR], hi = [-FAR, -FAR, -FAR];
    for (let i = 0; i < tris.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], tris[i]); hi[k] = Math.max(hi[k], tris[i]); }
    for (let k = 0; k < 3; k++) lo[k] -= 2.5 * h;
    const [nx, ny, nz] = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / h) + 4), N = nx * ny * nz, g = new Uint8Array(N);
    Object.assign(this, { h, lo, hi, nx, ny, nz });
    const cell = (v, k) => Math.floor((v - lo[k]) / h);
    for (let t = 0; t < tris.length; t += 9) { // every triangle strewn with points closer than a cell
      const a = [tris[t], tris[t + 1], tris[t + 2]], u = [0, 1, 2].map((k) => tris[t + 3 + k] - a[k]), v = [0, 1, 2].map((k) => tris[t + 6 + k] - a[k]);
      const m = Math.max(1, Math.ceil(Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2])) / (h * 0.45)));
      for (let i = 0; i <= m; i++) for (let j = 0; j <= m - i; j++) { const p = i / m, q = j / m; g[(cell(a[0] + u[0] * p + v[0] * q, 0) * ny + cell(a[1] + u[1] * p + v[1] * q, 1)) * nz + cell(a[2] + u[2] * p + v[2] * q, 2)] = 1; }
    }
    if (panel) {
      // A door has separate inner and outer skins with seams open at
      // the edges. Keep the space between them solid even at a seam.
      const side = nx <= nz, width = side ? nx : nz, stride = side ? ny * nz : 1;
      for (let j = 0; j < ny; ++j) for (let k = 0; k < (side ? nz : nx); ++k) {
        const row = side ? j * nz + k : (k * ny + j) * nz;
        let left = 0, right = width - 1;
        while (left < width && !g[row + left * stride]) ++left;
        while (right > left && !g[row + right * stride]) --right;
        for (let i = left + 1; i < right; ++i) g[row + i * stride] = 1;
      }
    }
    const todo = new Int32Array(N); let n = 0;
    const push = (i) => { if (!g[i]) { g[i] = 2; todo[n++] = i; } };
    push(0);
    while (n) { // the open air
      const i = todo[--n], z = i % nz, y = ((i / nz) | 0) % ny, x = (i / (ny * nz)) | 0;
      if (x) push(i - ny * nz); if (x < nx - 1) push(i + ny * nz); if (y) push(i - nz); if (y < ny - 1) push(i + nz); if (z) push(i - 1); if (z < nz - 1) push(i + 1);
    }
    const f = new Float32Array(N); for (let i = 0; i < N; i++) f[i] = g[i] === 2 ? 0 : 1e6;
    const M = Math.max(nx, ny, nz) + 2, a = new Float64Array(M), d = new Float64Array(M), v = new Int32Array(M), z = new Float64Array(M);
    const along = (len, at) => { for (let k = 0; k < len; k++) a[k] = f[at(k)]; line(a, len, d, v, z); for (let k = 0; k < len; k++) f[at(k)] = d[k]; };
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) along(nz, (k) => (x * ny + y) * nz + k);
    for (let x = 0; x < nx; x++) for (let k = 0; k < nz; k++) along(ny, (y) => (x * ny + y) * nz + k);
    for (let y = 0; y < ny; y++) for (let k = 0; k < nz; k++) along(nx, (x) => (x * ny + y) * nz + k);
    for (let i = 0; i < N; i++) f[i] = f[i] > 0 ? Math.max(0, Math.sqrt(f[i]) - 0.5) * h : 0;
    this.d = f;
  }
  /** Sphere penetration into the filled cells, zero outside.
   * Only needed after the bounding box overlaps. */
  overlap(x, y, z, r) {
    const inside = this.depth(x, y, z);
    if (inside) return r + inside;
    const { h, lo, nx, ny, nz } = this;
    const a = (x - lo[0]) / h, b = (y - lo[1]) / h, c = (z - lo[2]) / h, radius = r / h;
    let nearest = radius * radius;
    for (let i = Math.max(0, Math.floor(a - radius)); i < nx && i <= a + radius; ++i) {
      const u = Math.max(0, i - a, a - i - 1);
      if (u * u >= nearest) continue;
      for (let j = Math.max(0, Math.floor(b - radius)); j < ny && j <= b + radius; ++j) {
        const v = Math.max(0, j - b, b - j - 1), d = u * u + v * v;
        if (d >= nearest) continue;
        for (let k = Math.max(0, Math.floor(c - radius)); k < nz && k <= c + radius; ++k) {
          if (!this.d[(i * ny + j) * nz + k]) continue;
          const w = Math.max(0, k - c, c - k - 1);
          nearest = Math.min(nearest, d + w * w);
        }
      }
    }
    return Math.max(0, r - h * Math.sqrt(nearest));
  }
  /** How deep a point is inside [m], 0 outside. Right to about half a cell. */
  depth(x, y, z) {
    const { h, lo, nx, ny, nz } = this, i = Math.floor((x - lo[0]) / h), j = Math.floor((y - lo[1]) / h), k = Math.floor((z - lo[2]) / h);
    return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? 0 : this.d[(i * ny + j) * nz + k];
  }
}

const vehicles = new Map();
/** The body of a vehicle (0) and its door leaves (5 to 8), each a solid in the axes of the vehicle with the doors shut. The seated stand-ins do not count: they are not drawn
 * while anybody gets in or out. Roofs are thin sheets, so whatever is above the headlining counts as solid. */
export function vehicleSolids(models, kind) {
  let S = vehicles.get(kind);
  if (S) return S;
  const g = models.vehicleGeometry(kind, { skinned: true }), p = g.attributes.position, bone = g.attributes.skinIndex, code = g.attributes.aFleet, ix = g.index?.array, n = ix ? ix.length : p.count, by = new Map();
  for (let t = 0; t < n; t += 3) {
    const q = [0, 1, 2].map((k) => (ix ? ix[t + k] : t + k)), b = bone.getX(q[0]), k = b < 5 ? 0 : b;
    if (k > 8 || code && code.getY(q[0]) === RIDER) continue;
    if (!by.has(k)) by.set(k, []);
    for (const i of q) by.get(k).push(p.getX(i), p.getY(i), p.getZ(i));
  }
  const E = models.vehicleSpec(kind).entry;
  if (E?.ceiling) {
    const D = E.doors, y = E.ceiling, x = 0.78, a = D[D.length - 1].hip[2] - 0.32, b = D[0].hip[2] + 0.30, c = [[-x, y, a], [x, y, a], [x, y, b], [-x, y, b]], up = c.map((q) => [q[0], y + 0.5, q[2]]);
    for (const [p0, p1, p2, p3] of [c, up, ...[0, 1, 2, 3].map((k) => [c[k], c[(k + 1) % 4], up[(k + 1) % 4], up[k]])]) by.get(0).push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
  }
  S = new Map(); for (const [k, t] of by) S.set(k, new Solid(Float32Array.from(t)));
  vehicles.set(kind, S);
  return S;
}

const PART = ["hips", "trunk", "head", "hair", "upper arm", "forearm and hand", "thigh", "shin and foot"], shapes = new Map();
/** Points spread evenly over a drawn part of the body; trim: with the pieces only some of them wear. */
function pointsOf(g, trim, some = 48) {
  const key = trim ? 1 : 0, known = shapes.get(g) || [null, null];
  if (known[key]) return known[key];
  const p = g.attributes.position, worn = g.attributes.aAux, n = p.count, D = new Float32Array(n).fill(FAR), out = [];
  if (!trim && worn) for (let j = 0; j < n; j++) if (worn.getX(j) >= 1.5) D[j] = -2;
  for (let k = 0, i = Math.max(0, D.indexOf(FAR)); k < Math.min(n, some); k++) {
    out.push(p.getX(i), p.getY(i), p.getZ(i));
    let far = -1; const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    for (let j = 0; j < n; j++) { if (D[j] < 0) continue; D[j] = Math.min(D[j], (p.getX(j) - x) ** 2 + (p.getY(j) - y) ** 2 + (p.getZ(j) - z) ** 2); if (D[j] > far) { far = D[j]; i = j; } }
  }
  known[key] = Float32Array.from(out); shapes.set(g, known);
  return known[key];
}
/** The same for a person given as capsules (from, to, radius): the skin of each, in steps of 7 cm. */
export function capsulesInVehicle(models, C, n, v, name = String) {
  const S = vehicleSolids(models, v.kind), best = { deep: 0, what: "" }, sky = (models.vehicleSpec(v.kind).entry?.ceiling ?? 9) + 0.015; // a hand may lie on the roof: its top is 3.5 cm above the headlining
  for (const [k, solid] of S) {
    const e = (k ? v.bones[k].matrixWorld : v.body).elements;
    for (let c = 0; c < n; c++) {
      const o = c * 7, ax = C[o + 3] - C[o], ay = C[o + 4] - C[o + 1], az = C[o + 5] - C[o + 2], l = Math.hypot(ax, ay, az), r = C[o + 6], steps = Math.max(1, Math.ceil(l / 0.07));
      const d = l > 1e-4 ? [ax / l, ay / l, az / l] : [0, 1, 0], p = Math.abs(d[1]) < 0.8 ? [0, 1, 0] : [1, 0, 0], u = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]], h = Math.hypot(...u); u[0] /= h; u[1] /= h; u[2] /= h;
      const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      for (let q = 0; q <= steps; q++) for (let a = 0; a < 8; a++) {
        const t = q / steps, s = Math.sin(a * Math.PI / 4) * r, g = Math.cos(a * Math.PI / 4) * r;
        const X = C[o] + ax * t + u[0] * g + w[0] * s - e[12], Y = C[o + 1] + ay * t + u[1] * g + w[1] * s - e[13], Z = C[o + 2] + az * t + u[2] * g + w[2] * s - e[14];
        const y = e[4] * X + e[5] * Y + e[6] * Z; if (!k && y > sky) continue;
        const deep = solid.depth(e[0] * X + e[1] * Y + e[2] * Z, y, e[8] * X + e[9] * Y + e[10] * Z);
        if (deep > best.deep) { best.deep = deep; best.what = `${name(c)} in ${k ? "the door" : "the body"} of ${v.kind}`; }
      }
    }
  }
  return best;
}
/** Render the shin and every shoe vertex with the same ankle pivot as posePalm.
 * Testing the unrotated shoe sweeps it through the sill when the shin leans. */
function posedShin(g, turn, n) {
  const { position, aAux } = g.attributes, p = new Vector3();
  const rotation = new Quaternion().fromArray(turn, n * 4);
  const out = new Float32Array(position.count * 3);
  for (let j = 0; j < position.count; j++) {
    p.fromBufferAttribute(position, j);
    if (aAux.getY(j) > 2.5) {
      p.y += .36;
      p.applyQuaternion(rotation);
      p.y -= .36;
    }
    p.toArray(out, j * 3);
  }
  return out;
}

/** Deepest point of a drawn person of crowd-life.js in the drawn body of a vehicle or in one of its doors, however far they stand open. */
export function depthInVehicle(models, cl, a, v) {
  const S = vehicleSolids(models, v.kind), best = { deep: 0, what: "" };
  for (const [k, solid] of S) {
    const e = (k ? v.bones[k].matrixWorld : v.body).elements;
    for (let m = 0; m < 8; m++) {
      const two = cl._bodyMult[m] === 2, T = cl._trim[m]?.array ?? cl._trim[m];
      for (let s = 0; s < (two ? 2 : 1); s++) {
        const M = cl._bodyArr[m], n = two ? a.mi * 2 + s : a.mi, o = n * 16;
        if (Math.abs(M[o]) + Math.abs(M[o + 1]) + Math.abs(M[o + 2]) < 1e-6) continue;
        const g = cl._body[m].geometry;
        const P = m === 7 && cl._ankle ? posedShin(g, cl._ankle.array, n) : pointsOf(g, T ? T[n * 4 + 3] >= 0.5 : false);
        for (let i = 0; i < P.length; i += 3) {
          const X = M[o] * P[i] + M[o + 4] * P[i + 1] + M[o + 8] * P[i + 2] + M[o + 12] - e[12], Y = M[o + 1] * P[i] + M[o + 5] * P[i + 1] + M[o + 9] * P[i + 2] + M[o + 13] - e[13], Z = M[o + 2] * P[i] + M[o + 6] * P[i + 1] + M[o + 10] * P[i + 2] + M[o + 14] - e[14];
          const d = solid.depth(e[0] * X + e[1] * Y + e[2] * Z, e[4] * X + e[5] * Y + e[6] * Z, e[8] * X + e[9] * Y + e[10] * Z);
          if (d > best.deep) { best.deep = d; best.what = `${PART[m]}${two ? (s ? " R" : " L") : ""} in ${k ? "the door" : "the body"} of ${v.kind}`; }
        }
      }
    }
  }
  return best;
}
