// What grows where round a circuit: the trees the layout gives, closed stands behind the fence, the plants of their
// floor and edges, single bushes, and the scrub of the desert. How it looks is nature-trees.js.
import { seeded } from "./nature-grow.js";

const step01 = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
export const TRUNK = { conifer: 0.145, broad: 0.195 }; // radius of a trunk per unit of layout scale: colliders were made for it
/** Metres of height of a layout tree. */
export const treeHeight = (scale, broad, dry) => (dry ? 2.7 + 2.1 * scale : broad ? 10.4 * Math.pow(scale, 0.72) : 12.8 * Math.pow(scale, 0.78));

/** Looks up whether a fence stands between the road and a place. */
export function fenceBetween(track, spans, cell = 24) {
  const cells = new Map(), n = track.S, key = (a, b) => a * 73856093 ^ b * 19349663, put = (map, x, z, v) => { const k = key(Math.floor(x / cell), Math.floor(z / cell)), l = map.get(k); if (l) l.push(v); else map.set(k, [v]); };
  for (const [a, b] of spans ?? []) { const l = Math.hypot(b[0] - a[0], b[2] - a[2]), m = Math.max(1, Math.ceil(l / (cell * 0.5))); let was = null; for (let i = 0; i <= m; i++) { const x = a[0] + (b[0] - a[0]) * i / m, z = a[2] + (b[2] - a[2]) * i / m, k = key(Math.floor(x / cell), Math.floor(z / cell)); if (k !== was) put(cells, x, z, [a[0], a[2], b[0], b[2]]); was = k; } }
  const road = new Map(); for (let i = 0; i < n; i += 2) put(road, track.center[i][0], track.center[i][2], i);
  /** Nearest station of the road within 110 m, or -1. */
  const nearest = (x, z) => { let best = -1, bd = 1e9; const a = Math.floor(x / cell), b = Math.floor(z / cell); for (let r = 0; r <= 5; r++) { for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) { if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue; const l = road.get(key(a + i, b + j)); if (l) for (const s of l) { const c = track.center[s], d = (c[0] - x) ** 2 + (c[2] - z) ** 2; if (d < bd) { bd = d; best = s; } } } if (best >= 0 && bd < ((r) * cell) ** 2) break; } return best; };
  const crossed = (x, z, s) => {
    const c = track.center[s], dx = x - c[0], dz = z - c[2], len = Math.hypot(dx, dz), m = Math.ceil(len / (cell * 0.45)); let was = null;
    for (let i = 0; i <= m; i++) { const k = key(Math.floor((c[0] + dx * i / m) / cell), Math.floor((c[2] + dz * i / m) / cell)); if (k === was) continue; was = k; for (const q of cells.get(k) ?? []) { const ex = q[2] - q[0], ez = q[3] - q[1], den = dx * ez - dz * ex; if (Math.abs(den) < 1e-9) continue; const u = ((q[0] - c[0]) * ez - (q[1] - c[2]) * ex) / den, v = ((q[0] - c[0]) * dz - (q[1] - c[2]) * dx) / den; if (u > 0.02 && u < 0.985 && v >= -0.01 && v <= 1.01) return u * len; } }
    return 0;
  };
  /** Metres to the nearest fence or rail and the direction it lies in, or null beyond `most`. */
  const apart = (x, z, most = 12) => {
    const a = Math.floor(x / cell), b = Math.floor(z / cell); let best = most * most, way = 0, found = false;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of cells.get(key(a + i, b + j)) ?? []) { const ex = q[2] - q[0], ez = q[3] - q[1], t = Math.min(1, Math.max(0, ((x - q[0]) * ex + (z - q[1]) * ez) / (ex * ex + ez * ez || 1))), dx = q[0] + ex * t - x, dz = q[1] + ez * t - z, d = dx * dx + dz * dz; if (d < best) { best = d; way = Math.atan2(dz, dx); found = true; } }
    return found ? [Math.sqrt(best), way] : null;
  };
  return { nearest, crossed, apart };
}

/**
 * Plants everything into `forest`. woods: { spruce, leafy } the trees beyond the reach of cars [{ x, y, z, scale, rot,
 * tint }]. solid: { at, byId } the trunks that can be hit. y(x, z) the ground as it is drawn. gap(x, z) metres to the
 * middle of the road. free(x, z) no path, tent or trodden ground. Returns how many of what, and the places of the
 * long grass behind the fence as meadow: [x, y, z, height, slope along x, slope along z].
 */
export function plantForest(forest, { track, layout, biome, seed, woods, scrub = [], solid = null, y, gap, free = () => true }) {
  const { land, clearOfTrack, clearOfProps, clearOfBuildings } = layout, dry = biome === "moab" || layout.ridge, r = seeded((seed ^ 0x3c6ef372) >>> 0), made = { solid: 0, stand: 0, far: 0, bushes: 0, avenue: 0, floor: 0, meadow: [] };
  const jit = (k) => (r() - 0.5) * 2 * k, noise = (x, z, k) => land.noise(x, z, k);
  // A pure stand here, a mixed one there: kinds go by patches, not by dice
  const conifer = (x, z) => (dry ? (noise(x + 90, z, 70) + jit(0.25) > 0.52 ? "pinyon" : "juniper") : noise(x + 410, z - 130, 190) + jit(0.10) > (biome === "eifel" ? 0.60 : 0.68) ? "pine" : "spruce");
  const leafy = (x, z) => { if (dry) return r() < 0.78 ? "juniper" : "pinyon"; const v = noise(x - 220, z + 510, 160) + jit(0.16); return v > 0.60 ? "birch" : v > (biome === "eifel" ? 0.44 : 0.36) ? "beech" : "oak"; };
  const hue = (x, z) => 1.5 * (noise(x + 33, z + 71, 60) - 0.5) + jit(0.55), bright = () => 0.88 + 0.26 * r();

  // ---- everything that will stand, first as places, so that each tree knows how crowded it is
  const places = [], CELL = 6, near = new Map(), slot = (x, z) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);
  const put = (t) => { places.push(t); const k = slot(t.x, t.z), l = near.get(k); if (l) l.push(t); else near.set(k, [t]); return t; };
  const around = (x, z, d, visit) => { const a = Math.floor(x / CELL), b = Math.floor(z / CELL), m = Math.ceil(d / CELL); for (let i = -m; i <= m; i++) for (let j = -m; j <= m; j++) { const l = near.get((a + i) * 100003 + b + j); if (l) for (const t of l) { const dx = t.x - x, dz = t.z - z, q = dx * dx + dz * dz; if (q < d * d && q > 1e-6) visit(t, dx, dz, q); } } };
  // The desert has water in its washes and at the foot of the rocks, and there alone it is green; between them lies bare ground
  const rocks = (layout.formations ?? []).map((f) => [f.x, f.z, Math.max(f.hx ?? 0, f.hz ?? 0)]);
  const moist = (x, z) => { const wash = step01(0.075, 0.015, Math.abs(noise(x + 500, z - 210, 95) - 0.5)); let foot = 0; if (wash < 0.9) for (const [fx, fz, fr] of rocks) { const d = Math.hypot(x - fx, z - fz) - fr; if (d < 26 && d > -fr * 0.5) foot = Math.max(foot, 0.8 * step01(26, 6, d)); } return Math.max(wash, foot, 0.7 * step01(0.60, 0.74, noise(x - 40, z + 660, 42))); };
  const bent = (t, height) => (dry ? height * (0.62 + 0.70 * r() * (0.5 + 0.5 * moist(t.x, t.z))) : height);
  const given = (list, broad) => { for (const t of list) { const x = t.p.x, z = t.p.z, id = solid?.at.get(`${x.toFixed(2)},${z.toFixed(2)}`), seen = dry ? y(x, z) : t.p.y; put({ x, y: Math.abs(seen - t.p.y) > 0.25 ? seen - 0.12 : t.p.y, z, // the canyon floor is drawn with dunes the layout does not know
      scale: t.scale, height: bent(t.p, treeHeight(t.scale, broad, dry) * (0.6 + 0.4 * (t.stretchY ?? 1))), broad, rot: t.rot, id, leanX: -(t.leanZ ?? 0), leanZ: t.leanX ?? 0 }); made.solid++; } };
  given(layout.solidTrees.conifers, false); given(layout.solidTrees.woodland, false); given(layout.solidTrees.broads, true); given(layout.solidTrees.woodlandBroad, true);
  for (const [list, broad] of [[woods.spruce, false], [woods.leafy, true]]) for (const t of list) {
    if (!dry) { put({ x: t.x, y: t.y, z: t.z, scale: t.scale, height: treeHeight(t.scale, broad, dry), broad, rot: t.rot }); made.far++; continue; }
    // Many small ones, few old ones, close together where there is water
    const m = moist(t.x, t.z); if (r() > 0.10 + 0.95 * m) continue; made.far++;
    put({ x: t.x, y: t.y, z: t.z, scale: t.scale, height: 0.9 + 4.3 * Math.pow(r(), 1.5) * (0.5 + 0.5 * m), broad, rot: t.rot });
    for (let k = Math.floor(r() * 3.4 * m); k > 0; k--) { const a = r() * 6.283, d = 2.2 + 6.5 * r(), x = t.x + Math.cos(a) * d, z = t.z + Math.sin(a) * d; if (gap(x, z) < 60) continue; put({ x, y: y(x, z) - 0.05, z, scale: 0.3, height: 0.5 + 1.5 * r() * r() + 0.5 * r(), broad, rot: r() * 6.283 }); made.far++; }
  }

  const fence = fenceBetween(track, layout.perimeterLayout?.railSpans), n = track.S, edges = [];
  // Closed stands: behind the fence no car arrives, so trees may stand as close as they do in a real wood
  if (!dry && track.ext?.terrain !== undefined) {
    // Where one can look into it, the rim stands twice as close
    const step = 4.7; for (const rim of [false, true]) { const seen = new Set(); for (let i = 0; i < n; i += 3) {
      const c = track.center[i]; for (let u = -86; u <= 86; u += step) for (let v = -86; v <= 86; v += step) {
        const a = Math.floor((c[0] + u) / step), b = Math.floor((c[2] + v) / step), k = a * 100003 + b; if (seen.has(k)) continue; seen.add(k);
        const x = (a + (rim ? 1 : 0.5)) * step + jit(step * 0.40), z = (b + (rim ? 1 : 0.5)) * step + jit(step * 0.40), roll = r(), d = gap(x, z); if (d < 14 || d > (rim ? 46 : 88)) continue;
        const w = land.woodShare(x, z, 0); if (w < 0.30) continue;
        // Holes and thin places, and wider rows where nobody looks
        const full = step01(0.30, 0.52, w) * (0.62 + 0.38 * step01(0.24, 0.40, noise(x - 75, z + 15, 38))) * (d > 52 ? 0.62 : 1); if (roll > full) continue;
        if (!clearOfTrack(x, z, 9.5) || !clearOfProps(x, z, 2.8) || !clearOfBuildings(x, z, 3.2) || land.inSight(x, z, 1.8) || land.nearPath(x, z, 4.2) || !free(x, z)) continue;
        const s = fence.nearest(x, z); if (s < 0) continue; const f = fence.crossed(x, z, s); if (!f || d - f < 1.5 || (rim && d - f > 25)) continue;
        let tight = false; around(x, z, rim ? 1.9 : 2.3, () => { tight = true; }); if (tight) continue;
        const broad = r() < land.broadShare(x, z, w), scale = 1.05 + 0.95 * r() * (0.5 + 0.5 * w) + 0.25 * w; put({ x, y: y(x, z) - 0.12, z, scale, height: treeHeight(scale, broad, false) * (0.68 + 0.62 * r()) * (rim && r() < 0.4 ? 0.62 : 1), broad, rot: r() * 6.283, fill: true, behind: d - f }); made.stand++;
      }
    } }
  }
  // Where cars come off fast the wood begins further out, like the solid trees
  const bare = layout.treesInTheWay?.(places.filter((t) => t.id === undefined && gap(t.x, t.z) < 48), (t) => [t.x, 0, t.z]);
  if (bare?.size) { places.splice(0, places.length, ...places.filter((t) => !bare.has(t))); for (const [k, l] of near) near.set(k, l.filter((t) => !bare.has(t))); }
  // Avenues along the access roads and hedges beside them, where the land is open
  const hedge = [];
  if (!dry) for (const line of layout.paths ?? []) {
    const kind = r() < 0.55 ? "oak" : r() < 0.5 ? "birch" : "town", both = r() < 0.6, tall = 0.95 + 0.35 * r(); let next = 4, bush = 0, on = false, walked = 0;
    for (let i = 1; i < line.length; i++) {
      const [ax, az, half] = line[i - 1], [bx, bz] = line[i], dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
      const beside = (u, s, off) => { const x = ax + dx * u + (dz / l) * s * off, z = az + dz * u - (dx / l) * s * off, d = gap(x, z); if (d < 17 || land.woodShare(x, z, 0) > 0.42 || land.nearPath(x, z, half + 0.9) || land.inSight(x, z, 2.2) || !clearOfProps(x, z, 2.4) || !clearOfBuildings(x, z, 3.4) || !free(x, z)) return null; if (d < 95) { const q = fence.nearest(x, z), f = q < 0 ? 0 : fence.crossed(x, z, q); if (!f || d - f < 2.4) return null; } return [x, z]; };
      for (; next < walked + l; next += 10.5 + 1.2 * jit(1)) { const u = (next - walked) / l; if (noise(ax + 300, az - 40, 120) < 0.42) continue; for (const s of both ? [-1, 1] : [1]) { const p = beside(u, s, half + 2.6 + 0.3 * jit(1)); if (!p || r() < 0.08) continue; let tight = false; around(p[0], p[1], 4.5, () => { tight = true; }); if (tight) continue; put({ x: p[0], y: y(p[0], p[1]) - 0.12, z: p[1], scale: tall, height: 9.5 * tall * (0.9 + 0.2 * r()), broad: true, kind, rot: r() * 6.283 }); made.avenue++; } }
      for (; bush < walked + l; bush += 1.25) { if (Math.floor(bush / 1.25) % 16 === 0) on = noise(ax - 120, az + 90, 45) > 0.52 && r() < 0.7; if (!on || r() < 0.06) continue; const p = beside((bush - walked) / l, -1, half + 1.9 + 0.35 * jit(1)); if (p) hedge.push(p); }
      walked += l;
    }
  }
  // ---- plant them
  for (const t of places) {
    let crowd = 0, lit = 0; const s = fence.nearest(t.x, t.z), c = s >= 0 ? track.center[s] : null, dx = c ? c[0] - t.x : 0, dz = c ? c[2] - t.z : 0, l = Math.hypot(dx, dz) || 1;
    around(t.x, t.z, 10, (q, ax, az, d2) => { const w = (q.height > t.height * 0.55 ? 1 : 0.4) / (1 + d2 * 0.02); crowd += w; if ((ax * dx + az * dz) / l > 0.55 * Math.sqrt(d2)) lit += w; });
    const deep = step01(1.2, 5.0, crowd), front = lit < 0.7; t.crowd = deep;
    const kind = t.kind ?? (t.broad ? (t.height < 5 && !dry ? "bush" : leafy(t.x, t.z)) : conifer(t.x, t.z)), young = !dry && t.height < 9 && kind !== "bush";
    // At the rim some keep their branches down to the ground, others were cut free
    const use = young ? "young" : deep > 0.35 && !(front && r() < 0.8) ? "stand" : "edge";
    const leanX = (t.leanX ?? 0) + jit(0.012), leanZ = (t.leanZ ?? 0) + jit(0.012);
    const id = forest.plant({ kind, use, r: r(), x: t.x, y: t.y, z: t.z, height: Math.max(kind === "bush" ? 1.4 : dry ? 0.5 : 2, t.height), yaw: t.rot ?? r() * 6.283, radius: TRUNK[t.broad ? "broad" : "conifer"] * t.scale, tint: hue(t.x, t.z), light: bright(), crowd: front ? deep * 0.45 : deep, leanX, leanZ, wire: fence.apart(t.x, t.z), must: t.id !== undefined }); if (id < 0) { made.cut = (made.cut ?? 0) + 1; continue; }
    if (t.id !== undefined && solid) { const q = forest.record(id), k = t.scale; solid.byId.set(t.id, { tree: id, x: t.x, y: t.y, z: t.z, scale: k, broad: t.broad, kind, trunkR: TRUNK[t.broad ? "broad" : "conifer"] * k, crownR: q.crown, crownLo: q.height * 0.3, crownHi: q.height * 0.85, baseX: leanX, baseZ: leanZ, leanX: 0, leanZ: 0, nowX: 0, nowZ: 0, swX: 0, swZ: 0, time: 0, dirty: false }); }
    if (front && !dry && t.height > 9 && c && gap(t.x, t.z) < 120) edges.push([t, dx / l, dz / l]);
  }
  // Nothing with a trunk that a car could drive through
  const past = (x, z) => { const q = fence.nearest(x, z); if (q < 0) return 99; const f = fence.crossed(x, z, q); return f > 0 ? gap(x, z) - f : 0; }, behind = (x, z) => past(x, z) > 0; // m behind the fence
  const open = (x, z, d = 8.6) => clearOfTrack(x, z, d) && clearOfProps(x, z, 1.3) && clearOfBuildings(x, z, 1.6) && !land.nearPath(x, z, 2.6) && free(x, z);
  const small = (kind, x, z, height, more = {}) => { const wire = fence.apart(x, z, 5); return forest.plant({ wire,  kind, r: r(), x, y: y(x, z) - 0.05, z, height, yaw: r() * 6.283, tint: hue(x, z), light: bright(), crowd: 0, ...more }); };
  if (!dry) {
    for (const [x, z] of hedge) { small(r() < 0.93 ? "bush" : "beech", x, z, 1.3 + 0.9 * r(), r() < 0.5 ? { use: "edge" } : {}); made.bushes++; }
    // The rim of a wood: bushes, young trees, ferns and tall grass in front of the trunks
    for (const [t, ux, uz] of edges) for (let k = 0, m = 5 + Math.floor(r() * 5); k < m; k++) {
      const out = 0.6 + r() * 4.4, side = jit(4.2), x = t.x + ux * out - uz * side, z = t.z + uz * out + ux * side; if (!open(x, z, 9.4)) continue; const q = past(x, z) > 1.1 ? r() : 0.24 + 0.76 * r();
      if (q < 0.10) { small("bush", x, z, 1.3 + 2.0 * r()); made.bushes++; } else if (q < 0.22) { small(r() < 0.4 ? "beech" : "spruce", x, z, 1.2 + 4.2 * r() * r() + r(), { use: "young" }); made.bushes++; } else if (q < 0.26) { small("brush", x, z, 0, { size: 0.7 + 0.5 * r() }); made.floor++; } else { small(q < 0.46 ? "fern" : q < 0.66 ? "bramble" : q < 0.86 ? "herbs" : "meadow", x, z, 0.4 + 0.6 * r()); made.floor++; }
    }
    // Ferns and brambles inside, where the eye can still follow
    for (const t of places) { if (!(t.crowd > 0.3) || gap(t.x, t.z) > 62) continue; for (let k = 0, m = Math.floor(r() * 3.2); k < m; k++) { const a = r() * 6.283, d = 0.8 + r() * 2.4, x = t.x + Math.cos(a) * d, z = t.z + Math.sin(a) * d; if (noise(x, z, 22) < 0.42 || !open(x, z, 9.4)) continue; small(r() < 0.8 ? "fern" : "bramble", x, z, 0.4 + 0.4 * r(), { crowd: 0.9 }); made.floor++; } }
  }
  // Old wood on the floor, where it lies level
  if (!dry) for (const t of places) {
    if (!(t.crowd > 0.35) || gap(t.x, t.z) > 60 || r() > 0.14) continue; const a = r() * 6.283, x = t.x + Math.cos(a) * 1.9, z = t.z + Math.sin(a) * 1.9, h = y(x, z); if (!open(x, z, 9.8) || !behind(x, z)) continue;
    let level = true; for (const [u, v] of [[1.3, 0], [-1.3, 0], [0, 1.3], [0, -1.3]]) if (Math.abs(y(x + u, z + v) - h) > 0.16) level = false; if (level) { small("brush", x, z, 0, { size: 0.8 + 0.5 * r(), crowd: 0.4 }); made.floor++; }
  }
  // Behind the fence the grass is not mown: tall herbs in drifts, a bush here and there. In the desert sage, rabbitbrush and bunchgrass
  const at = (x, z, f = 0) => { const wild = noise(x + 7, z - 3, 26) * 0.7 + noise(x, z, 9) * 0.3; if (dry) return; if (f > 1.0 && land.woodShare(x, z, 0) < 0.5 && wild > 0.44) { small(wild > 0.62 || r() < 0.3 ? "herbs" : "meadow", x, z, 0.4 + 0.45 * r() * (0.6 + wild)); made.floor++; if (r() < 0.006 && f > 3) { small("bush", x + jit(1), z + jit(1), 1.3 + 1.7 * r()); made.bushes++; } } };
  if (!dry) for (let i = 0; i < n; i += 2) { const c = track.center[i], g = track.tangent[i]; for (const s of [-1, 1]) for (let k = 0; k < 7; k++) { const d = 14 + r() * r() * 34, along = jit(3), x = c[0] + g[2] * s * d + g[0] * along, z = c[2] - g[0] * s * d + g[2] * along; if (gap(x, z) < 13.5 || !open(x, z, 9.4)) continue; const q = fence.nearest(x, z); if (q < 0) continue; const f = fence.crossed(x, z, q); if (f) at(x, z, gap(x, z) - f); } }
  // Desert floor: sage in drifts with bare sand between, rabbitbrush where it is lighter, dry bunchgrass everywhere
  if (dry) for (let i = 0; i < n; i += 2) { const c = track.center[i], g = track.tangent[i]; for (const s of [-1, 1]) for (let k = 0; k < 13; k++) {
    const d = 13.5 + r() * r() * 58, along = jit(3), x = c[0] + g[2] * s * d + g[0] * along, z = c[2] - g[0] * s * d + g[2] * along, m = moist(x, z), v = noise(x + 7, z - 3, 24) * 0.55 + noise(x, z, 7) * 0.30 + 0.24 * m + jit(0.08) - (m < 0.4 ? 0.22 * step01(0.52, 0.36, noise(x - 300, z + 90, 75)) : 0); if (v < 0.42 || gap(x, z) < 13 || !open(x, z, 9.4)) continue;
    const grass = v < 0.47 || r() < 0.25; if (m > 0.55 && r() < 0.05) small("juniper", x, z, 0.5 + 1.3 * r() * r(), { tint: jit(0.5) }); else small(grass ? "dryGrass" : "sage", x, z, grass ? 0.3 + 0.22 * r() : 0.26 + 0.5 * r() * r() + 0.5 * Math.max(0, v - 0.5), { tint: jit(0.7) }); made.floor++;
  } }
  // Long grass from the fence outwards: nobody mows it. Thin under trees
  if (!dry) {
    const taken = new Map(), GAP = 1.2;
    for (let i = 0; i < n; i++) for (const s of [-1, 1]) {
      const c = track.center[i], g = track.tangent[i], nx = g[2] * s, nz = -g[0] * s, f = fence.crossed(c[0] + nx * 46, c[2] + nz * 46, i); if (!f) continue;
      const q = track.center[(i + 1) % n], long = Math.hypot(q[0] - c[0], q[2] - c[2]);
      const wide = f + 15 + 17 * noise(c[0] - 20 * s, c[2] + 55, 30); for (let d = f + 0.8; d < wide; d += GAP) for (let u = 0; u < long; u += GAP) {
        const x = c[0] + nx * d + g[0] * u + jit(0.4), z = c[2] + nz * d + g[2] * u + jit(0.4), k = Math.floor(x / GAP) * 100003 + Math.floor(z / GAP); if (taken.has(k)) continue; taken.set(k, 0);
        const wood = land.woodShare(x, z, 0), tall = noise(x + 7, z - 3, 26) * 0.7 + noise(x, z, 9) * 0.3; if (r() < (wood > 0.45 ? 0.85 : 0.12 + 0.5 * step01(0.42, 0.30, tall)) || gap(x, z) < d - 1.5 || !open(x, z, 8.6)) continue;
        const h = y(x, z), sx = y(x + 0.5, z) - h, sz = y(x, z + 0.5) - h; if (Math.abs(sx) > 0.5 || Math.abs(sz) > 0.5) continue; taken.set(k, 1); made.meadow.push([x, h, z, 0.45 + 1.55 * step01(0.28, 0.72, tall) * (0.7 + 0.6 * r()), sx * 2, sz * 2]);
      }
    }
    // No meadow ends like a carpet: towards every border it gets thinner and lower
    for (const p of made.meadow) { const a = Math.floor(p[0] / GAP), b = Math.floor(p[2] / GAP); let all = 0, has = 0; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const w = i * i + j * j < 3 ? 2 : 1; all += w; has += w * (taken.get((a + i) * 100003 + b + j) ?? 0); } const full = step01(0.16, 0.86, has / all + jit(0.08)); p[3] *= 0.5 + 0.5 * full; p.push(0.22 + 0.78 * full); }
  }
  for (const p of scrub) { const size = 0.45 + r() * r() * 0.65; small(r() < 0.72 ? "sage" : "dryGrass", p.x, p.z, size, { y: p.y - 0.05 }); made.floor++; }
  for (const b of layout.solidTrees.sage ?? []) { small(r() < 0.8 ? "sage" : "dryGrass", b.p.x, b.p.z, 0.5 + 0.5 * r()); made.floor++; }
  // A fallen trunk or a stump among the trees, rocks in the open desert: only where a fence keeps cars away
  made.props = []; const lay = (kind, x, z, size, sink, room) => {
    if (gap(x, z) < 15 || past(x, z) < room || !open(x, z, 9.8 + room * 0.5) || !clearOfProps(x, z, room + 0.6)) return false; let tight = false; around(x, z, room, () => { tight = true; }); if (tight) return false;
    const h = y(x, z), sx = (y(x + 1, z) - y(x - 1, z)) / 2, sz = (y(x, z + 1) - y(x, z - 1)) / 2; if (Math.abs(sx) > 0.35 || Math.abs(sz) > 0.35 || Math.abs(y(x + 1, z) + y(x - 1, z) - 2 * h) > 0.3 || Math.abs(y(x, z + 1) + y(x, z - 1) - 2 * h) > 0.3) return false;
    made.props.push([kind, x, h, z, size, r() * 6.283, sx, sz, sink * size]); return true;
  };
  if (!dry) for (const t of places) { if (!(t.crowd > 0.25) || gap(t.x, t.z) > 60) continue; const q = r(); if (q > 0.13) continue; const a = r() * 6.283, d = 1.6 + 1.4 * r(); if (q < 0.06) lay("log", t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, 1.1 + 0.9 * r(), 0.05, 1.5); else lay("stump", t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, 0.34 + 0.24 * r(), 0.10, 1.1); }
  else for (let i = 0; i < n; i += 4) { const c = track.center[i], g = track.tangent[i]; for (const s of [-1, 1]) { const d = 17 + r() * 48, x = c[0] + g[2] * s * d, z = c[2] - g[0] * s * d; if (r() > 0.10 + 0.5 * moist(x, z)) continue; const big = 0.3 + 1.1 * r() * r(); if (lay("rocks", x, z, big, 0.10, 1.2)) for (let k = Math.floor(r() * 4); k > 0; k--) lay("rocks", x + jit(3.6), z + jit(3.6), big * (0.2 + 0.4 * r()), 0.12, 0.6); } }
  // What lies under the plants of the desert
  made.litter = []; if (dry) for (const [, x, h, z, size, , sx, sz] of made.props) if (gap(x, z) < 100) made.litter.push([x, h, z, size * 1.25, sx, sz]);
  if (dry) for (const t of forest.planted) { if (t.H < 0.4 || gap(t.x, t.z) > 100) continue; const h = y(t.x, t.z), sx = (y(t.x + 0.7, t.z) - h) / 0.7, sz = (y(t.x, t.z + 0.7) - h) / 0.7; if (Math.abs(sx) < 0.5 && Math.abs(sz) < 0.5) made.litter.push([t.x, h, t.z, t.R * 1.2, sx, sz]); }
  return made;
}

/**
 * The trees of a town: takes the places from the simple ones the town brings along ("Town trees", "Town trees further
 * out", "Woods beyond the town") and plants real ones there. Trunks stay where cars hit them. Returns how many.
 */
export function adoptTown(forest, town, { biome, seed = 1 }) {
  const r = seeded((seed ^ 0x51ed270b) >>> 0), dry = biome === "moab", old = []; let made = 0;
  town.traverse((o) => { if (o.isInstancedMesh && /^(Town trees|Woods beyond the town)/.test(o.name)) old.push(o); });
  for (const mesh of old) {
    const m = mesh.instanceMatrix.array, woods = mesh.name.startsWith("Woods"), out = mesh.name.endsWith("further out");
    for (let i = 0; i < mesh.count; i++) {
      const o = i * 16, size = Math.hypot(m[o], m[o + 1], m[o + 2]), pick = r();
      const kind = woods ? (pick < 0.45 ? "spruce" : pick < 0.8 ? "beech" : "birch") : dry ? (out && size < 0.95 ? "juniper" : pick < 0.6 ? "town" : "pinyon") : out && pick < 0.4 ? (pick < 0.2 ? "birch" : "oak") : "town";
      const height = woods ? 13 + 7 * size * r() : kind === "juniper" || kind === "pinyon" ? 3.2 + 1.6 * size : (kind === "town" ? 7.2 : 8.6) * size * (0.92 + 0.3 * r());
      forest.plant({ kind, use: woods ? "stand" : null, r: r(), x: m[o + 12], y: m[o + 13], z: m[o + 14], height, yaw: r() * 6.283, tint: (r() - 0.5) * 1.1, light: 0.9 + 0.22 * r(), crowd: woods ? 0.35 : 0 }); made++;
    }
    mesh.removeFromParent(); mesh.geometry.dispose(); mesh.dispose();
  }
  return made;
}
