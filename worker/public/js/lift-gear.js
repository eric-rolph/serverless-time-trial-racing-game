/**
 * lift-gear.js: straps and ropes of the recovery as they are drawn, all in one mesh that is written anew in every frame in which there are any:
 * woven strap with sewn edges and leather at the eyes, thin guide ropes, the straps over the wheels on the deck with their ratchets.
 *
 *   const g = new LiftGear(THREE)       g.mesh into the scene
 *   g.begin()
 *   g.strap(p, n, ax, ay, az, colour, wide)   n points of p (x, y, z ...), flat side turned along (ax, ay, az); eye: which ends are sewn eyes, bit 0 and 1
 *   g.rope(p, n, r, colour) · g.box(x, y, z, q, w, h, d, colour)
 *   g.end()
 */
const VERTS = 9000, TRIS = 16000, EDGE = 0.0035;
export const STRAP_WIDE = 0.060;
const GREEN = [0.045, 0.30, 0.115], DARK = [0.018, 0.115, 0.045], LEATHER = [0.20, 0.105, 0.045], STITCH = [0.62, 0.60, 0.50];
export const COLOURS = { green: { cloth: GREEN, dark: DARK, eye: LEATHER, stitch: STITCH }, orange: { cloth: [0.62, 0.17, 0.02], dark: [0.34, 0.09, 0.01], eye: [0.05, 0.05, 0.05], stitch: [0.05, 0.05, 0.05] } };
export const ROPE_COLOUR = [0.70, 0.64, 0.46], STEEL = [0.42, 0.44, 0.46], RED = [0.55, 0.03, 0.02];
const BOX = new Float64Array(9), COLS = [-1, -0.62, 0, 0.62, 1];

/** The surface of straps, ropes and wedges: coloured by its corners, in the shadow of the clouds by day and in the light of the masts by night. */
export function gearMaterial(T, atmosphere, roughness) {
  const m = new T.MeshStandardMaterial({ vertexColors: true, roughness });
  if (typeof atmosphere === "function") { m.userData.hasAtmo = true; m.customProgramCacheKey = () => "apex-recovery-gear-1"; m.onBeforeCompile = (shader) => atmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62 }); }
  return m;
}

export class LiftGear {
  constructor(T, atmosphere = null) {
    const g = this.geo = new T.BufferGeometry(), attr = (n) => { const a = new T.BufferAttribute(new Float32Array(VERTS * n), n); a.setUsage(T.DynamicDrawUsage); return a; };
    this.pos = attr(3); this.nor = attr(3); this.col = attr(3); this.idx = new T.BufferAttribute(new Uint16Array(TRIS * 3), 1); this.idx.setUsage(T.DynamicDrawUsage);
    g.setAttribute("position", this.pos); g.setAttribute("normal", this.nor); g.setAttribute("color", this.col); g.setIndex(this.idx); g.setDrawRange(0, 0);
    const m = this.mesh = new T.Mesh(g, gearMaterial(T, atmosphere, 0.84)); m.name = "Straps and ropes of the recovery"; m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true; m.visible = false;
    this.v = this.i = 0; this.a = new Float64Array(3); this.tg = new Float64Array(3);
  }
  begin() { this.v = this.i = 0; }
  _vert(x, y, z, nx, ny, nz, c) { const k = this.v * 3, P = this.pos.array, N = this.nor.array, C = this.col.array; P[k] = x; P[k + 1] = y; P[k + 2] = z; N[k] = nx; N[k + 1] = ny; N[k + 2] = nz; C[k] = c[0]; C[k + 1] = c[1]; C[k + 2] = c[2]; return this.v++; }
  _quad(a, b, c, d) { const I = this.idx.array; let k = this.i; I[k++] = a; I[k++] = b; I[k++] = c; I[k++] = a; I[k++] = c; I[k++] = d; this.i = k; }
  _tangent(p, n, i) { const a = Math.max(0, i - 1) * 3, b = Math.min(n - 1, i + 1) * 3, t = this.tg; t[0] = p[b] - p[a]; t[1] = p[b + 1] - p[a + 1]; t[2] = p[b + 2] - p[a + 2]; const l = Math.sqrt(t[0] ** 2 + t[1] ** 2 + t[2] ** 2) || 1; t[0] /= l; t[1] /= l; t[2] /= l; return t; }

  strap(p, n, ax, ay, az, colour = COLOURS.green, wide = STRAP_WIDE, eyes = 0) {
    if (this.v + n * 12 > VERTS || this.i + n * 72 > TRIS * 3) return;
    const W = this.a, m = COLS.length; let sx = ax, sy = ay, sz = az, last = -1;
    for (let i = 0; i < n; i++) {
      const k = i * 3, t = this._tangent(p, n, i), d = sx * t[0] + sy * t[1] + sz * t[2]; let x = sx - t[0] * d, y = sy - t[1] * d, z = sz - t[2] * d, l = Math.sqrt(x * x + y * y + z * z);
      if (l < 0.15) { x = W[0]; y = W[1]; z = W[2]; l = 1; } W[0] = x / l; W[1] = y / l; W[2] = z / l; // across the strap
      const nx = W[1] * t[2] - W[2] * t[1], ny = W[2] * t[0] - W[0] * t[2], nz = W[0] * t[1] - W[1] * t[0], u = i / (n - 1), eye = eyes & 1 && u < 0.17 || eyes & 2 && u > 0.83, seam = eyes & 1 && u >= 0.17 && u < 0.27 || eyes & 2 && u <= 0.83 && u > 0.73;
      const half = wide / 2 * (eye ? 0.62 : 1), thick = EDGE * (eye ? 2.6 : seam ? 1.9 : 1), first = this.v;
      for (let s = 1; s >= -1; s -= 2) for (let q = 0; q < m; q++) { const e = COLS[q] * half, c = eye ? colour.eye : seam && q === 2 && i & 1 ? colour.stitch : q === 0 || q === m - 1 ? colour.dark : q === 2 ? colour.cloth : i & 1 ? colour.cloth : colour.dark; this._vert(p[k] + W[0] * e + nx * thick * s, p[k + 1] + W[1] * e + ny * thick * s, p[k + 2] + W[2] * e + nz * thick * s, nx * s, ny * s, nz * s, c); }
      if (last >= 0) { for (let q = 0; q < m - 1; q++) { this._quad(last + q, first + q, first + q + 1, last + q + 1); this._quad(last + m + q + 1, first + m + q + 1, first + m + q, last + m + q); } this._quad(last + m, first + m, first, last); this._quad(last + m - 1, first + m - 1, first + 2 * m - 1, last + 2 * m - 1); }
      last = first;
    }
  }
  rope(p, n, r, c = ROPE_COLOUR, sides = 5) {
    if (this.v + n * sides > VERTS || this.i + n * sides * 6 > TRIS * 3) return;
    let ux = 0.3, uy = 0.2, uz = 0.93, last = -1;
    for (let i = 0; i < n; i++) {
      const k = i * 3, t = this._tangent(p, n, i); let d = ux * t[0] + uy * t[1] + uz * t[2]; ux -= t[0] * d; uy -= t[1] * d; uz -= t[2] * d; let l = Math.sqrt(ux * ux + uy * uy + uz * uz); if (l < 0.05) { ux = t[1]; uy = -t[0]; uz = 0.1; d = ux * t[0] + uy * t[1] + uz * t[2]; ux -= t[0] * d; uy -= t[1] * d; uz -= t[2] * d; l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1; } ux /= l; uy /= l; uz /= l;
      const wx = t[1] * uz - t[2] * uy, wy = t[2] * ux - t[0] * uz, wz = t[0] * uy - t[1] * ux, first = this.v;
      for (let q = 0; q < sides; q++) { const a = q / sides * 6.2832, s = Math.sin(a), e = Math.cos(a), nx = ux * e + wx * s, ny = uy * e + wy * s, nz = uz * e + wz * s; this._vert(p[k] + nx * r, p[k + 1] + ny * r, p[k + 2] + nz * r, nx, ny, nz, c); }
      if (last >= 0) for (let q = 0; q < sides; q++) { const b = (q + 1) % sides; this._quad(last + q, last + b, first + b, first + q); }
      last = first;
    }
  }
  /** q: x, y, z, w */
  box(x, y, z, q, w, h, d, c) {
    if (this.v + 24 > VERTS || this.i + 36 > TRIS * 3) return;
    const a = q.x, b = q.y, e = q.z, s = q.w, M = BOX; w /= 2; h /= 2; d /= 2;
    M[0] = 1 - 2 * (b * b + e * e); M[1] = 2 * (a * b + s * e); M[2] = 2 * (a * e - s * b); M[3] = 2 * (a * b - s * e); M[4] = 1 - 2 * (a * a + e * e); M[5] = 2 * (b * e + s * a); M[6] = 2 * (a * e + s * b); M[7] = 2 * (b * e - s * a); M[8] = 1 - 2 * (a * a + b * b);
    for (let n = 1; n > -2; n -= 2) { this._face(x, y, z, 0, 3, 6, w, h, d, n, c); this._face(x, y, z, 3, 6, 0, h, d, w, n, c); this._face(x, y, z, 6, 0, 3, d, w, h, n, c); }
  }
  /** One side of a box: N, U, V are where its three axes begin in BOX. */
  _face(x, y, z, N, U, V, n, u, v, s, c) {
    const M = BOX, f = this.v; n *= s;
    for (let k = 0; k < 4; k++) { const i = k === 0 || k === 3 ? -u : u, j = k < 2 ? -v : v; this._vert(x + M[N] * n + M[U] * i + M[V] * j, y + M[N + 1] * n + M[U + 1] * i + M[V + 1] * j, z + M[N + 2] * n + M[U + 2] * i + M[V + 2] * j, M[N] * s, M[N + 1] * s, M[N + 2] * s, c); }
    if (s > 0) this._quad(f, f + 1, f + 2, f + 3); else this._quad(f + 3, f + 2, f + 1, f);
  }
  end() {
    const on = this.i > 0; this.mesh.visible = on; this.geo.setDrawRange(0, this.i); if (!on) return;
    for (const a of [this.pos, this.nor, this.col]) { a.clearUpdateRanges?.(); a.addUpdateRange?.(0, this.v * 3); a.needsUpdate = true; }
    this.idx.clearUpdateRanges?.(); this.idx.addUpdateRange?.(0, this.i); this.idx.needsUpdate = true;
  }
  /** Something to compile the shader with, too small to be seen. */
  warm(x, y, z) { this.begin(); this.box(x, y, z, { x: 0, y: 0, z: 0, w: 1 }, 1e-3, 1e-3, 1e-3, STEEL); this.end(); }
  dispose() { this.geo.dispose(); this.mesh.material.dispose(); }
}
