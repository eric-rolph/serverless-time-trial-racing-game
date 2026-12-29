/**
 * drawn-solids.js — what stands beside the road without being solid for a car: trunks and bushes behind the fence, the smooth front of
 * a tyre wall that spans the gaps between its stacks, the feet of the marker boards, crowd barriers. A car never touches them on their own, but whoever walks to a wreck goes round them.
 *
 *   const d = new DrawnSolids(ambience)
 *   d.near(x, z)        once before people are sent to a place: brings in everything round it
 *   d.hit(x, z, m)      is something within m of the place? 0 or 1
 */
const CELL = 4, TILE = 48, MOST = 0.7; // m; nobody asks for more room than the last one
const WOOD = 8, MAX_BUSH = 1.4;
const woods = new WeakMap(); // one index per planted forest, released with its circuit

/** How thick a drawn plant is where people walk: its trunk, or the closed part of a bush. 0: low enough to walk through. */
export function thick(t) {
  if (!(t.H > 0.9)) return 0;
  return t.H > 3.2 ? Math.min(0.6, Math.max(0.14, 0.021 * t.H * (t.girth || 1))) : Math.min(MAX_BUSH, 0.55 * t.R);
}

export class DrawnSolids {
  constructor(ambience) {
    this.ud = ambience?.userData ?? {}; this.cells = new Map(); this.tiles = new Set(); this.count = 0;
    for (const s of this.ud.layout?.signPlacements ?? []) this._add(s.p[0], s.p[2], s.right[0], -s.right[2], s.width / 2 + 0.05, 0.42); // the feet of a board stand out behind it
    for (const b of this.ud.layout?.railCrowds ?? []) { // crowd barriers in front of a place to watch from (trackside-stands.js)
      const l = Math.hypot(b.sh[0], b.sh[2]) || 1, fx = b.sh[0] * b.out / l, fz = b.sh[2] * b.out / l;
      this._add(b.base[0] - fx * 0.05, b.base[2] - fz * 0.05, fz, fx, b.L / 2, 0.12);
    }
    // The stand wall can move 1.5 m under the first two treads before
    // hitting the plinth. Keep this crush space closed to ground routes,
    // even when the front panel has already been driven back.
    for (const b of this.ud.layout?.standDefs ?? []) {
      if (!b.sh || !b.base || !(b.L > 0)) continue;
      const l = Math.hypot(b.sh[0], b.sh[2]) || 1;
      const fx = b.sh[0] * b.out / l, fz = b.sh[2] * b.out / l;
      this._add(b.base[0] + fx * 0.75, b.base[2] + fz * 0.75, fz, fx, b.L / 2 + 0.4, 0.75);
    }
    // Fronts are narrow panels. A linked tyre belt has depth as well,
    // so people can't use hollows between stacks as standing positions.
    this._segments(this.ud.drawnFronts, 4);
    this._segments(this.ud.tyreBelts, 5);
  }
  _segments(F, stride) {
    if (!F) return;
    for (let k = 0; k + stride <= F.length; k += stride) {
      const dx = F[k + 2] - F[k], dz = F[k + 3] - F[k + 1], l = Math.hypot(dx, dz);
      if (!(l > 1e-3)) continue;
      const half = stride === 4 ? 0.04 : F[k + 4];
      this._add((F[k] + F[k + 2]) / 2, (F[k + 1] + F[k + 3]) / 2, dx / l, -dz / l, l / 2, half);
    }
  }
  /** Box round (x, z), long along (c, -s). */
  _add(x, z, c, s, hx, hz) {
    const b = [x, z, c, s, hx, hz], rx = Math.abs(c) * hx + Math.abs(s) * hz + MOST, rz = Math.abs(s) * hx + Math.abs(c) * hz + MOST;
    for (let i = Math.floor((x - rx) / CELL); i <= Math.floor((x + rx) / CELL); i++) for (let k = Math.floor((z - rz) / CELL); k <= Math.floor((z + rz) / CELL); k++) {
      const key = i * 65536 + k, L = this.cells.get(key); if (L) L.push(b); else this.cells.set(key, [b]);
    }
    this.count++;
  }
  /** Spectators may need all corners of the venue. Build the walking
   * index once, without growing a cache on each new fire. Each tree goes
   * in one bucket by its centre. Zero ends a chain of one-based indices. */
  indexForest() {
    const all = this.ud.forest?.planted;
    if (this.wood || !all?.length) return;
    let wood = woods.get(all);
    if (!wood) {
      const heads = new Map(), next = new Uint32Array(all.length), radius = new Float32Array(all.length);
      for (let i = 0; i < all.length; i++) {
        const t = all[i], r = thick(t);
        if (!r) continue;
        const key = Math.floor(t.x / WOOD) * 65536 + Math.floor(t.z / WOOD);
        radius[i] = r;
        next[i] = heads.get(key) || 0;
        heads.set(key, i + 1);
      }
      wood = { all, heads, next, radius };
      woods.set(all, wood);
    }
    this.wood = wood;
  }
  near(x, z) {
    if (this.wood) return;
    const all = this.ud.forest?.planted; if (!all?.length) return; // the wood grows a while after the start
    if (woods.has(all)) { this.wood = woods.get(all); return; }
    const want = [], a = Math.floor(x / TILE), b = Math.floor(z / TILE);
    for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) { const key = (a + i) * 65536 + b + k; if (!this.tiles.has(key)) { this.tiles.add(key); want.push(key); } }
    if (!want.length) return;
    for (const t of all) { const r = want.includes(Math.floor(t.x / TILE) * 65536 + Math.floor(t.z / TILE)) ? thick(t) : 0; if (r) this._add(t.x, t.z, 1, 0, r, r); }
  }
  hit(x, z, m = 0) {
    const L = this.cells.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
    if (L) for (let k = 0; k < L.length; k++) { const b = L[k], dx = x - b[0], dz = z - b[1]; if (Math.abs(dx * b[2] - dz * b[3]) <= b[4] + m && Math.abs(dx * b[3] + dz * b[2]) <= b[5] + m) return 1; }
    if (this.wood) {
      const { heads, all, next, radius } = this.wood, d = MAX_BUSH + m;
      for (let i = Math.floor((x - d) / WOOD); i <= Math.floor((x + d) / WOOD); i++) {
        for (let j = Math.floor((z - d) / WOOD); j <= Math.floor((z + d) / WOOD); j++) {
          for (let k = heads.get(i * 65536 + j); k; k = next[k - 1]) {
            const t = all[k - 1], r = radius[k - 1] + m;
            if (Math.abs(x - t.x) <= r && Math.abs(z - t.z) <= r) return 1;
          }
        }
      }
    }
    return 0;
  }
}
