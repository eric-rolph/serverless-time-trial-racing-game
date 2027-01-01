/**
 * fleet-parts.js: what every service vehicle needs: bodies with doors that really open, wheels, lamps, cabs with seats and a dashboard,
 * the people who ride along, light bars, mirrors, wipers, tools.
 */
import { C, CELL, CODE, TAU, beacon, both, clamp, mix, paint, tinted } from "./fleet-kit.js";

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- bodies
/** Leaf of a door on its own bone, and the frame it leaves behind. rows: the skin of one side, x > 0; isDoor(i, j): the cells that swing. */
export function doorLeaf(M, rows, isDoor, cell, d, { thick = 0.055, jamb = 0.11, turn = false } = {}) {
  const n = rows[0].length;
  for (const s of [1, -1]) {
    const P = (v, dx = 0) => [s * (v[0] + dx), v[1], v[2]], put = (a, b, c, e, pt, out) => { // outside faces away from the car when out, else into it
      const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]); if ((nx * s > 0) === out) M.quad(a, b, c, e, pt); else M.quad(a, e, c, b, pt); };
    const wall = (a, b, x0, x1, mid, away, pt) => { // strip across the thickness of the door along the edge a-b
      const A = P(a, x0), B = P(b, x0), D = P(b, x1), E = P(a, x1), u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [E[0] - A[0], E[1] - A[1], E[2] - A[2]], q = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const o = q[1] * ((a[1] + b[1]) / 2 - mid[1]) + q[2] * ((a[2] + b[2]) / 2 - mid[2]); if (o > 0 === away) M.quad(A, B, D, E, pt); else M.quad(A, E, D, B, pt); };
    let my = 0, mz = 0, c = 0; for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < n; j++) if (isDoor(i, j)) { my += rows[i][j][1] + rows[i + 1][j + 1][1]; mz += rows[i][j][2] + rows[i + 1][j + 1][2]; c += 2; } const mid = [0, my / c, mz / c];
    const g = M.group;
    M.on_(s > 0 ? d.left : d.right, () => {
      for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < n; j++) { if (!isDoor(i, j)) continue;
        const a = rows[i][j], b = rows[i][j + 1], q = rows[i + 1][j + 1], e = rows[i + 1][j], pt = cell(i, j); M.group = g; put(P(a), P(b), P(q), P(e), pt, true);
        if (M.far) continue; put(P(a, -thick), P(b, -thick), P(q, -thick), P(e, -thick), pt.code === CODE.GLASS ? pt : C.trim, false); M.group = 0;
        const edge = pt.code === CODE.GLASS ? C.rubber : tinted(pt, { dirt: 0.5, ao: 0.7 });
        if (!isDoor(i - 1, j)) wall(a, b, 0, -thick, mid, true, edge); if (!isDoor(i + 1, j)) wall(e, q, 0, -thick, mid, true, edge); if (!isDoor(i, j - 1)) wall(a, e, 0, -thick, mid, true, edge); if (!isDoor(i, j + 1)) wall(b, q, 0, -thick, mid, true, edge); }
    });
    if (M.far) continue;
    M.group = 0; const body = tinted(cell.frame || C.trim, { dirt: 0.2, ao: 0.6 });
    for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < n; j++) { if (!isDoor(i, j)) continue; const a = rows[i][j], b = rows[i][j + 1], q = rows[i + 1][j + 1], e = rows[i + 1][j], both2 = (u, v) => { wall(u, v, -0.004, -jamb * 0.45, mid, false, body); wall(u, v, -jamb * 0.45, -jamb, mid, false, C.rubber); };
      if (!isDoor(i - 1, j)) both2(a, b); if (!isDoor(i + 1, j)) both2(e, q); if (!isDoor(i, j - 1)) both2(a, e); if (!isDoor(i, j + 1)) both2(b, q); }
    M.group = g;
  }
}

/**
 * Body skinned nose to tail. o: z stations (front to rear), hw(y, z) half width, top(z), sill, r edge radius, crown, bands (heights where the paint may
 * change, numbers or functions of z), arches [{ z, y, r }], cell(y, z, q) -> paint or null, where q = { j, side, edge, top }; doors [{ front, rear, y, top, left, right }].
 */
export function hull(M, o) {
  const low = (z) => { let y = typeof o.sill === "function" ? o.sill(z) : o.sill; for (const a of o.arches) { const d = Math.abs(z - a.z); if (d < a.r) y = Math.max(y, a.y + Math.sqrt(a.r * a.r - d * d)); } return y; };
  const zs = new Set(o.z), na = M.far ? 3 : 10; for (const a of o.arches) for (let k = 0; k <= na; k++) zs.add(a.z + Math.cos((k / na) * Math.PI) * a.r * 0.9999); for (const d of o.doors || []) { zs.add(d.front); zs.add(d.rear); }
  const Z = [...zs].sort((a, b) => b - a).filter((z, i, l) => !i || l[i - 1] - z > 0.004), nb = o.bands.length, arcs = M.far ? [0, 90] : o.arcs || [0, 22, 45, 68, 90], na2 = arcs.length;
  const rows = Z.map((z) => {
    const y0 = low(z), yT = o.top(z), r = Math.min(typeof o.r === "function" ? o.r(z) : o.r, Math.max(0.01, (yT - y0) * 0.45)), out = [[o.hw(y0, z), y0, z]];
    for (const b of o.bands) { const y = clamp(typeof b === "function" ? b(z) : b, y0, yT - r); out.push([o.hw(y, z), y, z]); }
    const cx = o.hw(yT - r, z) - r; for (const a of arcs) out.push([cx + Math.cos(a * DEG) * r, yT - r + Math.sin(a * DEG) * r, z]);
    const cr = o.crown ?? 0.02; for (const f of M.far ? [] : [0.75, 0.4]) out.push([cx * f, yT + cr * (1 - f * f), z]); out.push([0, yT + cr, z]);
    return out;
  });
  const q = { j: 0, side: true, edge: false, top: false }, what = (j) => { q.j = j; q.side = j <= nb; q.edge = j > nb && j < nb + na2; q.top = j >= nb + na2; return q; };
  const doorAt = (i, j) => { if (i < 0 || j < 1 || i + 1 >= rows.length || j > nb) return null; const z = (Z[i] + Z[i + 1]) / 2, y = (rows[i][j][1] + rows[i + 1][j][1]) / 2, y1 = (rows[i][j + 1][1] + rows[i + 1][j + 1][1]) / 2; for (const d of o.doors || []) if (z < d.front && z > d.rear && y >= d.y - 1e-3 && y1 <= (d.top ?? 9) + 1e-3 && y1 - y > 0.002) return d; return null; };
  const cell = (i, j) => o.cell((rows[i][j][1] + rows[i][j + 1][1] + rows[i + 1][j][1] + rows[i + 1][j + 1][1]) / 4, (Z[i] + Z[i + 1]) / 2, what(j)); cell.frame = o.frame;
  M.smooth(); const g = M.group; M.loft(rows, (i, j) => (doorAt(i, j) ? null : cell(i, j)), { flip: true, mirror: true });
  for (const d of o.doors || []) { M.group = g; doorLeaf(M, rows, (i, j) => doorAt(i, j) === d, cell, d, o); }
  if (o.caps !== false) for (const [row, front] of [[rows[0], true], [rows[rows.length - 1], false]]) { if (!front && o.tail === false) continue; M.group = g; for (let j = 0; j + 1 < row.length; j++) { const a = row[j], b = row[j + 1], m = (v) => [-v[0], v[1], v[2]], pt = o.cell((a[1] + b[1]) / 2, a[2], what(j)); if (pt) { if (front) M.quad(m(a), a, b, m(b), pt); else M.quad(a, m(a), m(b), b, pt); } } }
  M.flat();
  // closed underneath in front of and behind the wheels: an open shell throws the shadow of its edges only
  if (!M.far) for (let i = 0; i + 1 < rows.length; i++) { const z = (Z[i] + Z[i + 1]) / 2; if (o.arches.some((a) => z < a.z + a.r) && o.arches.some((a) => z > a.z - a.r)) continue; const a = rows[i][0], b = rows[i + 1][0]; M.quad([-a[0], a[1] + 0.03, a[2]], [-b[0], b[1] + 0.03, b[2]], [b[0], b[1] + 0.03, b[2]], [a[0], a[1] + 0.03, a[2]], C.well); }
  for (const a of o.arches) wheelWell(M, rows.filter((r) => Math.abs(r[0][2] - a.z) <= a.r + 1e-3).map((r) => r[0]), a.z, o.wellX ?? 0.42);
  if (o.liner && !M.far) { const rin = rows.map((r) => r.map((v) => [Math.max(0, v[0] - 0.035), v[1] - (v[0] < o.hw(1.5, 0) * 0.9 ? 0.03 : 0.004), v[2]])); M.smooth(); M.loft(rin, (i, j) => { const z = (Z[i] + Z[i + 1]) / 2, y = (rows[i][j][1] + rows[i][j + 1][1]) / 2; if (doorAt(i, j) || !o.liner(y, z)) return null; const pt = cell(i, j); return pt && pt.code !== CODE.GLASS ? C.liner : null; }, { mirror: true }); M.flat(); }
  return { rows, Z, low };
}
/** Dark liner so that nothing shows through a wheel arch, and the turned-in lip of the wing. */
function wheelWell(M, pts, zc, depth) {
  for (const s of [1, -1]) for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i], q = pts[i + 1], xi = p[0] - depth, A = [s * p[0], p[1], p[2]], B = [s * q[0], q[1], q[2]], D = [s * xi, q[1], q[2]], E = [s * xi, p[1], p[2]], O = [s * xi, 0.30, zc];
    if (s > 0) { M.quad(A, E, D, B, C.well); M.tri(E, O, D, C.well); } else { M.quad(A, B, D, E, C.well); M.tri(E, D, O, C.well); }
  }
}
/** Raised lip round a wheel arch. */
export function archFlare(M, hw, a, w, out, pt, from = 0.02, to = 0.98) {
  if (M.far) return; const n = 11;
  for (const s of [1, -1]) {
    M.smooth(); const rows = [];
    for (let k = 0; k <= n; k++) { const t = Math.PI * mix(from, to, k / n), c = Math.cos(t), d = Math.sin(t), P = (r, x) => { const y = a.y + d * r, z = a.z + c * r; return [s * (hw(y, z) + x), y, z]; }; rows.push([P(a.r - 0.014, -0.06), P(a.r - 0.014, out - 0.006), P(a.r - 0.004, out), P(a.r + w * 0.55, out), P(a.r + w * 0.9, out * 0.45), P(a.r + w, 0.001)]); }
    M.loft(rows, pt, { flip: s < 0 });
  }
  M.flat();
}
/**
 * Glasshouse from the waist up. levels: [{ y, zF, zR, w }]; glass: [first, last) gap between levels that is glass; pillars: z of the door posts;
 * doors matched to side panes by `pane`.
 */
export function glasshouse(M, o) {
  const { levels, pillars } = o, rf = o.front ?? 0.16, rr = o.rear ?? 0.14, pw = o.pillarW ?? 0.035;
  const ring = (L) => {
    const w = L.w, out = [[0, L.y, L.zF], [w * 0.55, L.y, L.zF - 0.02], [w - rf, L.y, L.zF - 0.075], [w - rf * 0.55, L.y, L.zF - 0.11], [w - rf * 0.18, L.y, L.zF - 0.17], [w, L.y, L.zF - 0.26]];
    for (const p of pillars) out.push([w, L.y, p + pw], [w, L.y, p - pw]);
    out.push([w - 0.004, L.y, L.zR + 0.24], [w - rr * 0.2, L.y, L.zR + 0.12], [w - rr * 0.55, L.y, L.zR + 0.05], [w - rr, L.y, L.zR + 0.02], [0, L.y, L.zR]); return out;
  };
  const rows = levels.map(ring), top = levels[levels.length - 1];
  rows.push(ring({ ...top, y: top.y + 0.018, w: top.w * 0.86, zF: top.zF - 0.05, zR: top.zR + 0.04 })); rows.push(ring({ ...top, y: top.y + 0.032, w: top.w * 0.6, zF: top.zF - 0.14, zR: top.zR + 0.10 })); rows.push(rows[rows.length - 1].map((v) => [0, v[1] + 0.010, v[2]]));
  const np = pillars.length, last = rows[0].length - 2, isGlass = (i) => i >= o.glass[0] && i < o.glass[1];
  const pane = (j) => { if (j < 2) return -1; if (j === last && !o.solidRear) return -2; if (j >= 5 && j <= 5 + np * 2 && (j - 5) % 2 === 0) { const k = (j - 5) / 2; return k < (o.sidePanes ?? np + 1) ? k : null; } return null; };
  const cell = (i, j) => { const p = pane(j); if (p !== null && isGlass(i)) return M.far ? C.shade : C.glass; if (j >= 6 && j < 6 + np * 2 && (j - 6) % 2 === 0 && isGlass(i)) return C.blackGloss; return typeof o.paint === "function" ? o.paint(i, j) : o.paint; }; cell.frame = o.frame;
  const doorOf = (i, j) => { const p = pane(j); if (p === null || p < 0 || i < 0 || j < 0 || i >= o.glass[1]) return null; return (o.doors || []).find((d) => d.pane === p) || null; };
  M.smooth(); const g = M.group; M.loft(rows, (i, j) => (doorOf(i, j) ? null : cell(i, j)), { mirror: true });
  for (const d of o.doors || []) { M.group = g; doorLeaf(M, rows, (i, j) => doorOf(i, j) === d, cell, d, { thick: 0.035, jamb: 0.07 }); }
  if (!M.far) { M.smooth(); M.loft(rows.map((r) => r.map((v) => [Math.max(0, v[0] - 0.03), v[1] - 0.022, v[2] * 0.985])), (i, j) => (i >= o.glass[0] && !doorOf(i, j) && !(pane(j) !== null && isGlass(i)) ? C.liner : null), { flip: true, mirror: true }); }
  M.flat(); return rows;
}
/** Bar with rounded ends in plan, wrapped round the nose (dir 1) or tail (dir -1). */
export function bumper(M, zEnd, y0, y1, hw, depth, pt, dir = 1, r = 0.10) {
  M.smooth(); const pl = [[0, 0], [hw * 0.5, -0.004], [hw - r * 2.2, -0.015], [hw - r, -0.05], [hw - r * 0.35, -0.11], [hw, -0.20], [hw, -depth]], h = y1 - y0;
  const row = (y, ins) => pl.map(([x, z]) => [Math.max(0, x - (x > 0 ? ins : 0)), y, zEnd + dir * (z - ins)]), rows = [row(y0, 0.05), row(y0 + h * 0.10, 0.012), row(y0 + h * 0.22, 0), row(y1 - h * 0.18, 0), row(y1 - h * 0.05, 0.010), row(y1, 0.035), row(y1 + 0.004, 0.10)];
  if (M.far) { for (const r of rows) r.splice(1, 4); rows.splice(5, 1); rows.splice(1, 3); }
  M.loft(rows, pt, { flip: dir < 0, mirror: true }); M.flat(); if (M.far) return;
  // closed underneath, or the sun shines through it onto the road
  const f = [rows[0][1], rows[0][3], rows[0][6]]; for (let i = 0; i < 2; i++) { const [a, b] = dir > 0 ? [f[i], f[i + 1]] : [f[i + 1], f[i]]; M.quad([-a[0], a[1], a[2]], [-b[0], b[1], b[2]], [b[0], b[1], b[2]], [a[0], a[1], a[2]], C.well); }
}
/** Dark hull that closes the floor out to the sills, leaving room for the wheels. */
export function underbody(M, w, y0, y1, z0, z1, arches = [], hw = w / 2) {
  M.flat().box(0, (y0 + y1) / 2, (z0 + z1) / 2, w, y1 - y0, z1 - z0, C.well); let z = z0;
  for (const c of [...arches.map((a) => [a.z - a.r, a.z + a.r]).sort((a, b) => a[0] - b[0]), [z1, z1]]) { if (c[0] - z > 0.05) M.box(0, y1 - 0.03, (z + c[0]) / 2, hw * 2 - 0.03, 0.05, c[0] - z, C.well); z = c[1]; }
}

// ---------------------------------------------------------------- wheels
/** Road wheel on its own bone. style: alloy, steel (deep dish with hand holes), plant (dish with a black hub). */
export function wheel(M, bone, x, r, z, w, { rimR = r * 0.62, style = "alloy", rim = C.rim, dual = 0, lugs = 0, nuts = 6 } = {}) {
  const s = Math.sign(x), n = M.far ? 7 : lugs ? 24 : 32;
  M.on_(bone, () => {
    const q = lugs ? r - 0.036 : r, lx = (cx, prof, pt, uvAt, k = n) => { const rows = prof.map(([a, o]) => [a, s * o * w]); M.lathe(cx, r, z, "x", s > 0 ? rows : rows.reverse(), k, pt, { uvAt: uvAt && ((i, t) => uvAt(s > 0 ? i : rows.length - 1 - i, t)) }); };
    const strip = (cell, v) => (i, t) => { const K = CELL[cell]; return [t * 2, (K[1] + 0.7 + (K[3] - 1.4) * v[i]) / 1024]; };
    const one = (cx, inner) => {
      M.smooth(); const tyre = tinted(C.rubber, { r: 0.045, g: 0.046, b: 0.048, dirt: 0.5 });
      if (M.far) { lx(cx, [[q, -0.45], [q, 0.45], [rimR, 0.45]], C.rubber); if (!inner) lx(cx, [[rimR, 0.45], [0, 0.15]], rim); return; }
      if (inner) { lx(cx, [[rimR, -0.42], [q * 0.98, -0.45], [q, 0.30], [q * 0.965, 0.45]], tyre); return; }
      lx(cx, [[rimR, -0.42], [q * 0.985, -0.45]], tyre, null, 16); lx(cx, [[q * 0.985, -0.45], [q, 0.27], [q * 0.965, 0.45]], tyre, strip("tread", [0, 0.80, 1]));
      lx(cx, [[q * 0.965, 0.45], [mix(rimR, q, 0.55), 0.497], [rimR + 0.004, 0.44]], tyre, strip("side", [1, 0.53, 0]));
      M.smooth(); const dish = style === "alloy" ? [[rimR + 0.006, 0.45], [rimR * 0.955, 0.446], [rimR * 0.90, -0.25]] : [[rimR + 0.006, 0.45], [rimR * 0.955, 0.446], [rimR * 0.86, 0.04], [rimR * 0.76, 0.045], [rimR * 0.29, 0.17]];
      lx(cx, dish, rim);
      M.flat(); const back = cx - s * w * 0.2; // brake
      if (style === "alloy") { M.sheet([back, r, z], [0, 0, -s], [0, 1, 0], rimR * 1.86, rimR * 1.86, C.photoDisc, "disc"); M.box(back + s * 0.03, r + rimR * 0.10, z + rimR * 0.56, 0.07, rimR * 0.62, rimR * 0.30, C.chassis); }
    };
    one(x, false); if (dual) one(x - s * dual, true);
    if (M.far) return;
    const at = (rr, a, o) => [o, r + Math.cos(a) * rr, z + Math.sin(a) * rr], nut = (rr, a, o, k, pt) => { const c = at(rr, a, o), h = 5; M.lathe(c[0], c[1], c[2], "x", s > 0 ? [[k * 1.2, 0], [0, 0.020]] : [[0, -0.020], [k * 1.2, 0]], h, pt); };
      const boss = (o, rr, len, ch, pt, k) => M.lathe(o, r, z, "x", s > 0 ? [[rr, -len], [rr, -ch], [rr - ch, 0], [0, 0]] : [[0, 0], [rr - ch, 0], [rr, ch], [rr, len]], k, pt);
    if (style === "alloy") {
      const f0 = x + s * w * 0.26, f1 = x + s * w * 0.40, N = 5;
      for (let k = 0; k < N; k++) for (const off of [-0.17, 0.17]) {
        const a = (k / N) * TAU + off, c = Math.cos(a), d = Math.sin(a), P = (rr, o, xx) => [xx, r + c * rr - d * o, z + d * rr + c * o], S = [[rimR * 0.17, rimR * 0.085, f0], [rimR * 0.55, rimR * 0.052, mix(f0, f1, 0.42)], [rimR * 0.955, rimR * 0.075, f1]];
        for (let e = 0; e < 2; e++) { const [ra, wa, xa] = S[e], [rb, wb, xb] = S[e + 1], A = P(ra, -wa, xa), B = P(rb, -wb, xb), D = P(rb, wb, xb), E = P(ra, wa, xa), g = (v) => [v[0] - s * 0.045, v[1], v[2]], fw = (p, q1, u, v, pt) => (s > 0 ? M.quad(p, q1, u, v, pt) : M.quad(v, u, q1, p, pt)); fw(A, B, D, E, rim); fw(A, g(A), g(B), B, tinted(rim, { ao: 0.6 })); fw(E, D, g(D), g(E), tinted(rim, { ao: 0.6 })); }
      }
      M.smooth(); boss(f0 + s * 0.027, rimR * 0.27, 0.05, 0.012, rim, 10); boss(f0 + s * 0.034, rimR * 0.13, 0.012, 0.004, C.blackGloss, 6); M.flat();
      for (let k = 0; k < 5; k++) nut(rimR * 0.205, ((k + 0.5) / 5) * TAU, f0 + s * 0.022, 0.011, C.chrome);
    } else {
      const f = x + s * w * 0.14, hub = style === "plant" ? C.ink : rim;
      M.smooth(); boss(f + s * w * 0.27, rimR * 0.30, w * 0.30, 0.014, hub, 10); M.flat(); boss(f + s * w * 0.32, rimR * 0.15, 0.03, 0.006, style === "plant" ? C.ink : C.steel, 6);
      const N = style === "plant" ? 8 : nuts; for (let k = 0; k < N; k++) nut(rimR * (style === "plant" ? 0.42 : 0.47), (k / N) * TAU, x + s * w * 0.165, style === "plant" ? 0.021 : 0.017, style === "plant" ? C.ink : C.steel);
      if (style === "steel") for (let k = 0; k < 8; k++) { // hand holes on the slope of the dish
        const a = ((k + 0.5) / 8) * TAU, c = Math.cos(a), d = Math.sin(a), P = (rr, o, xx) => [xx, r + c * rr - d * o, z + d * rr + c * o], x0 = x + s * (w * 0.105 + 0.003), x1 = x + s * (w * 0.052 + 0.003), H = [P(rimR * 0.665, -rimR * 0.05, x0), P(rimR * 0.70, -rimR * 0.085, mix(x0, x1, 0.4)), P(rimR * 0.765, -rimR * 0.05, x1), P(rimR * 0.765, rimR * 0.05, x1), P(rimR * 0.70, rimR * 0.085, mix(x0, x1, 0.4)), P(rimR * 0.665, rimR * 0.05, x0)];
        if (s < 0) H.reverse(); for (let e = 1; e < 5; e++) M.tri(H[0], H[e], H[e + 1], C.well); }
    }
    for (let k = 0; k < lugs; k++) for (const t of [-1, 1]) { // tractor lugs, slanted, wider at the foot
      const a = ((k + (t > 0 ? 0.5 : 0)) / lugs) * TAU, c = Math.cos(a), d = Math.sin(a), P = (rr, o, xx) => [xx, r + c * rr - d * o, z + d * rr + c * o], x0 = x - t * w * 0.05, x1 = x + t * w * 0.50, R0 = q * 0.965, R1 = r - 0.008, R2 = r - 0.034;
      const T = [P(R1, -0.026, x0), P(R1, 0.026, x0), P(R2, 0.135, x1), P(R2, 0.075, x1)], F = [P(R0, -0.042, x0), P(R0, 0.042, x0), P(R0 * 0.955, 0.155, x1), P(R0 * 0.955, 0.055, x1)], tyre = tinted(C.rubber, { r: 0.022, g: 0.0225, b: 0.0235 }), fw = (p, q1, u, v) => (t > 0 ? M.quad(p, q1, u, v, tyre) : M.quad(v, u, q1, p, tyre));
      fw(T[0], T[1], T[2], T[3]); fw(T[0], T[3], F[3], F[0]); fw(T[2], T[1], F[1], F[2]); fw(T[3], T[2], F[2], F[3]); fw(T[1], T[0], F[0], F[1]);
    }
  });
}
C.photoDisc = paint(0xffffff, 0.35, 0.7, { dirt: 0.25, ao: 0.6 });
export function mudFlap(M, x, y, z, w, h) { M.flat().box(x, y, z, w, h, 0.014, C.rubber, { rx: 0.07 }); }

// ---------------------------------------------------------------- lamps
/** Lamp unit from the atlas on a curved nose or tail: [bottom outer.. ] corners as for patch, a raised rim round it. */
export function lampUnit(M, face, q, cell, pt, { miss, cut = 6, cutV = 3, flip = false, rim = 0.016, height = 0.012, crop = null, bezel = C.blackGloss } = {}) {
  if (M.far) { M.patch(face, q, tinted(pt, { r: 0.3, g: 0.3, b: 0.32 }), { cut: 2, lift: 0.012, miss }); return; }
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4, inn = q.map(([u, v]) => [u - Math.sign(u - cx) * rim, v - Math.sign(v - cy) * rim]);
  M.decals(3, () => M.patch(face, q, pt, { cell, cut, cutV, miss, flip, crop, lift: 0.004 })); M.frame(face, inn, rim, height, bezel, { miss, step: 0.16 });
}
/** Closed rings of points stacked upwards, outside to the outside. rows: [ring, ...] from below, a ring runs once round. */
function drum(M, rows, pt) {
  const [a, b] = rows[0], d = rows[1][0], c = [0, 0]; for (const q of rows[0]) { c[0] += q[0] / rows[0].length; c[1] += q[2] / rows[0].length; }
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]], out = (u[1] * v[2] - u[2] * v[1]) * ((a[0] + b[0]) / 2 - c[0]) + (u[0] * v[1] - u[1] * v[0]) * ((a[2] + b[2]) / 2 - c[1]);
  M.loft(rows.map((r) => [...r, r[0]]), pt, { flip: out < 0 });
}
/**
 * Roof light bar: a flat base on two feet, rows of diodes before a dark reflector on all four sides, one smoked shell round them and a dark lid. Off, it is
 * nearly black. Left modules flash against the right ones. y: 0.075 above it lies the middle of the lamps.
 */
export function lightBar(M, y, z, w, cols, { d = 0.27, feet = 0.3 } = {}) {
  const Y = y - 0.004, h = 0.062, hw = w / 2, hd = d / 2, e = Math.min(0.13, hd * 0.95), m = (w - 0.10) / cols.length, id = (x, i) => (x > 0.02 ? 0 : x < -0.02 ? 1 : 2) + 3 * (i % 2);
  M.flat(); both((s) => M.box(s * w * feet, Y - 0.028, z, 0.09, 0.076, 0.13, C.ink, { tx: 0.8 }));
  if (M.far) { M.box(0, Y + 0.02, z, w, 0.03, d, C.plastic); cols.forEach((c, i) => { const x = hw - 0.05 - m * (i + 0.5); M.box(x, Y + 0.06, z, m, 0.05, d * 0.9, beacon(c, id(x, i))); }); return; }
  const ring = (k, yy, corner = e) => { const X = hw - k, Z = hd - k, c = Math.min(Z * 0.96, Math.max(0.01, corner - k * 0.6)), q = []; for (const [sx, sz, t0] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]]) for (const f of [0, 0.33, 0.67, 1]) { const t = ((t0 + f) * Math.PI) / 2; q.push([sx * (X - c) + Math.cos(t) * c, yy, z + sz * (Z - c) + Math.sin(t) * c]); } return q; };
  M.smooth(); drum(M, [ring(0.05, Y + 0.004), ring(0.006, Y + 0.008), ring(0, Y + 0.014), ring(0, Y + 0.030), ring(0.007, Y + 0.034)], C.plastic); M.flat();
  const lo = Y + 0.034, hi = lo + h; drum(M, [ring(0.036, lo), ring(0.040, hi)], C.bucketDark);
  cols.forEach((c, i) => {
    const x = hw - 0.05 - m * (i + 0.5), pt = beacon(c, id(x, i)); M.decals(1, () => { for (const s of [1, -1]) if (Math.abs(x) + m / 2 < hw - e * 0.62) M.sheet([x, lo + h * 0.50, z + s * (hd - 0.034)], [s, 0, 0], [0, 1, 0], m - 0.014, h * 0.80, pt, "beacon", { crop: [0, 0, 1, 0.66] }); });
    if (i && i < cols.length - 1) return; // round the ends
    const s = Math.sign(x), P = (t) => [s * (hw - e + Math.cos(t) * (e - 0.030)), Math.sin(t) * (e - 0.030)]; M.decals(1, () => { for (const q of [1, -1]) for (const [t0, t1] of [[0.06, 0.74], [0.80, 1.48]]) { const a = P(t0), b = P(t1), n = [(b[1] - a[1]) * s, -(b[0] - a[0]) * s]; M.sheet([(a[0] + b[0]) / 2, lo + h * 0.50, z + q * ((a[1] + b[1]) / 2 + hd - e)], [-(n[1] * q) * 1, 0, n[0]], [0, 1, 0], Math.hypot(a[0] - b[0], a[1] - b[1]) - 0.006, h * 0.80, pt, "beacon", { crop: [0, 0, 0.6, 0.66] }); } });
  });
  M.smooth(); drum(M, [ring(0.008, lo), ring(0.006, lo + h * 0.55), ring(0.016, hi + 0.002), ring(0.030, hi + 0.008)], C.barShell); M.flat();
  M.smooth(); drum(M, [ring(0.026, hi + 0.005), ring(0.030, hi + 0.014), ring(0.060, hi + 0.018)], C.plastic); const top = ring(0.060, hi + 0.018); for (let i = 1; i + 1 < top.length; i++) M.tri([0, hi + 0.020, z], top[i + 1], top[i], C.lid); M.tri([0, hi + 0.020, z], top[1], top[0], C.lid); M.tri([0, hi + 0.020, z], top[0], top[top.length - 1], C.lid); M.flat();
  M.fine(() => { for (let k = 0; k < 5; k++) M.box((k - 2) * w * 0.18, hi + 0.021, z, 0.012, 0.006, d * 0.66, C.ink); M.smooth().tube([[w * feet * 0.6, Y - 0.05, z - hd * 0.4], [w * feet * 0.55, Y - 0.02, z - hd * 0.8], [w * feet * 0.4, Y + 0.012, z - hd * 0.7]], 0.006, C.cable, 4); M.flat(); });
}
/** Single round beacon: a clear coloured dome over a stack of diodes. */
export function beaconPot(M, x, y, z, hex, n, r = 0.065, h = 0.13) {
  M.smooth().lathe(x, y - 0.026, z, "y", [[r * 1.18, 0], [r * 1.18, 0.028], [r * 0.9, 0.032]], 12, C.plastic); const p = beacon(hex, n), dome = [[r, 0], [r * 0.97, h * 0.40], [r * 0.90, h * 0.80], [r * 0.62, h * 0.96], [0, h]];
  if (M.far) M.lathe(x, y, z, "y", dome, 10, p); else { M.lathe(x, y, z, "y", [[r * 0.56, 0.004], [r * 0.56, h * 0.66]], 10, p, { uvAt: (i, t) => M.uv("beacon", (t * 2) % 1, 0.64 - i * 0.62) }); M.lathe(x, y, z, "y", [[r * 0.60, h * 0.66], [0, h * 0.70]], 10, C.ink); M.lathe(x, y, z, "y", dome, 12, lens(hex)); } M.flat();
}
/** Low square lamp for a corner of the roof or tail: diodes all round under one coloured hood. face: 0 on top of something, -1 on the tail, looking back. */
export function cornerLamp(M, x, y, z, w, h, d, hex, n, face = 0) {
  const p = beacon(hex, n); M.flat(); if (M.far) { M.box(x, y, z, w, h, d, p); return; }
  M.box(x, y - (face ? 0 : h * 0.36), z + (face ? d * 0.36 : 0), w + 0.012, face ? h + 0.012 : h * 0.28, face ? d * 0.28 : d + 0.012, C.plastic, { ch: 0.006 }); M.box(x, y, z, w * 0.74, h * 0.62, d * 0.74, C.bucketDark);
  M.decals(1, () => { const e = 0.002; for (const s of [1, -1]) if (!face || s === face) M.sheet([x, y, z + s * (d * 0.37 + e)], [s, 0, 0], [0, 1, 0], w * 0.72, h * 0.58, p, "beacon", { crop: [0, 0, 1, 0.66] }); if (!face) for (const s of [1, -1]) M.sheet([x + s * (w * 0.37 + e), y, z], [0, 0, -s], [0, 1, 0], d * 0.72, h * 0.58, p, "beacon", { crop: [0, 0, 1, 0.66] }); });
  M.box(x, y, z, w, h, d, lens(hex, 0.36), { ch: Math.min(0.02, h * 0.3), skip: face ? "Z" : "y" });
}
/** Tinted clear plastic in the colour of a lamp. */
export const lens = (hex, cover = 0.42) => paint(hex, 0.06, 0, { code: CODE.GLASS, dirt: 0, ao: cover });
Object.assign(C, { lid: paint(0x202428, 0.5, 0, { dirt: 0.5 }), bucketDark: paint(0x0b0d0f, 0.35, 0.3, { dirt: 0, ao: 0.5 }), barShell: paint(0x090b0d, 0.05, 0, { code: CODE.GLASS, dirt: 0, ao: 0.20 }) });
/** Small flashing lamp set in a face. */
export function flasher(M, x, y, z, w, h, hex, n, dir = 1, d = 0.035) { M.flat().box(x, y, z, w + 0.024, h + 0.02, d * 0.6, C.blackGloss, { ch: 0.006 }); const p = beacon(hex, n); M.box(x, y, z + dir * d * 0.3, w, h, d * 0.7, M.far ? p : C.bucketDark, { ch: 0.006 }); if (!M.far) M.decals(2, () => M.sheet([x, y, z + dir * (d * 0.65 + 0.002)], [dir, 0, 0], [0, 1, 0], w - 0.012, h - 0.01, p, "beacon", { crop: [0, 0, 1, 0.34] })); }
export function marker(M, face, u, v, r, cell, pt, miss) { M.decals(3, () => M.rect(face, u, v, r * 2, r * 2, pt, { cell, miss, lift: 0.004 })); }
/** Work light on a bracket, looking along dir (+Z or -Z turned by ry). */
export function workLight(M, x, y, z, w, h, dir = 1) { M.flat().box(x, y, z, w, h, 0.075, C.ink); M.decals(1, () => M.sheet([x, y, z + dir * 0.0385], [dir, 0, 0], [0, 1, 0], w * 0.98, h * 0.98, C.work, "work")); M.box(x, y - h * 0.62, z - dir * 0.01, w * 0.3, h * 0.35, 0.03, C.ink); }

// ---------------------------------------------------------------- fittings
/** Door mirrors: two arms, a housing with rounded edges, glass that reflects, an indicator in its back. tall: the lorry kind with two panes. */
export function doorMirror(M, x, y, z, k = 1, pt = C.plastic, { tall = false, one = false } = {}) {
  both((s) => {
    if (one && s < 0) return;
    const w = 0.21 * k, h = (tall ? 0.36 : 0.17) * k, cx = s * (x + 0.13 * k), cy = y + (tall ? 0.09 : 0.03) * k;
    M.smooth().tube([[s * (x - 0.05), y - 0.05 * k, z - 0.02], [s * (x + 0.02 * k), y - 0.045 * k, z], [s * (x + 0.06 * k), y - 0.01 * k, z]], 0.017 * k, C.plastic, 6); if (tall) M.tube([[s * (x - 0.05), y + 0.24 * k, z - 0.02], [s * (x + 0.06 * k), y + 0.22 * k, z]], 0.014 * k, C.plastic, 6);
    M.flat().box(cx, cy, z, w, h, 0.10 * k, pt, { ch: 0.032 * k, tx: 0.94, tz: 0.86 }); if (M.far) return;
    M.box(cx, cy, z - 0.046 * k, w * 0.90, h * 0.88, 0.012 * k, C.ink, { ch: 0.004 }); const g = [cx, cy, z - 0.0535 * k];
    if (tall) { M.sheet([g[0], g[1] + h * 0.10, g[2]], [-1, 0, 0], [0, 1, 0.02], w * 0.82, h * 0.60, C.mirror); M.sheet([g[0], g[1] - h * 0.32, g[2]], [-1, 0, 0], [0, 1, 0.12], w * 0.82, h * 0.18, C.mirror); } else M.sheet(g, [-1, 0, 0], [0, 1, 0.02], w * 0.82, h * 0.78, C.mirror);
    M.box(s * (x + 0.19 * k), cy, z + 0.046 * k, 0.07 * k, 0.02 * k, 0.012 * k, C.lensTurn);
  });
}
/** Pull handle standing off a recessed plate with a lock. */
export function doorHandle(M, face, u, v, w = 0.17, pt = C.ink) {
  if (M.far) return; M.decals(1, () => M.rect(face, u, v, w + 0.05, 0.062, tinted(C.black, { rough: 0.5 }), { lift: 0.002 }));
  M.frame(face, [[u - w / 2 - 0.03, v - 0.034], [u + w / 2 + 0.03, v - 0.034], [u + w / 2 + 0.03, v + 0.034], [u - w / 2 - 0.03, v + 0.034]], 0.007, 0.013, pt, { step: 1 }); M.frame(face, [[u - w / 2, v + 0.004], [u + w / 2, v + 0.004]], 0.024, 0.030, pt, { open: true, step: 1 });
}
/** Wiper on the windscreen between two points of it, read from the front. */
export function wiper(M, a, b, len, miss, tilt = 0) {
  if (M.far) return; const P = (u, v, l) => M.at("F", u, v, l, miss), dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy), t = [dx / l, dy / l], e = (k) => [b[0] + (t[0] * Math.cos(tilt) - t[1] * Math.sin(tilt)) * k, Math.max(a[1] + 0.02, b[1] + (t[0] * Math.sin(tilt) + t[1] * Math.cos(tilt)) * k)]; // never below the foot of the glass
  M.smooth().cyl(...P(a[0], a[1], 0.012), 0.020, 0.03, "z", C.ink, 8, { ch: 0.005 }); M.tube([P(a[0], a[1], 0.026), P(mix(a[0], b[0], 0.5), mix(a[1], b[1], 0.5), 0.036), P(b[0], b[1], 0.022)], 0.0075, C.ink, 5);
  const n = 4, L = []; for (let k = 0; k <= n; k++) L.push(P(...e(mix(-len / 2, len / 2, k / n)), 0.010)); M.tube(L, 0.0065, C.ink, 4); M.flat();
}
export function aerial(M, x, y, z, h = 0.38, back = 0.12) { if (M.far) return; M.smooth().cyl(x, y, z, 0.018, 0.035, "y", C.ink, 8, { ch: 0.006 }); M.tube([[x, y, z], [x, y + h, z - back]], 0.0042, C.ink, 4); M.flat(); }
export function numberPlate(M, face, u, v, str, o = {}) {
  if (M.far) { M.rect(face, u, v, 0.46, 0.105, C.white2, { lift: 0.01, ...o }); return; }
  M.frame(face, [[u - 0.235, v - 0.056], [u + 0.235, v - 0.056], [u + 0.235, v + 0.056], [u - 0.235, v + 0.056]], 0.010, 0.010, C.ink, { step: 1, ...o }); M.decals(1, () => M.rect(face, u, v, 0.47, 0.112, tinted(C.white2, { retro: 1 }), { cell: "plate", lift: 0.004, ...o })); M.decals(2, () => M.text(face, str, u, v - 0.033, 0.066, C.letterInk, { lift: 0.005, gap: 1.5, ...o }));
}
export function sticker(M, face, u, v, w, name, o = {}) { if (!M.far) M.decals(3, () => M.rect(face, u, v, w, w * 0.578, tinted(C.photo, { rough: 0.35 }), { cell: name, ...o })); }
/** White cross on a green square: the standard first-aid sign. */
export function firstAid(M, face, u, v, s, o) { M.decals(2, () => { M.rect(face, u, v, s, s, C.green, o); }); if (!M.far) M.decals(3, () => { M.rect(face, u, v, s * 0.64, s * 0.21, C.letterWhite, o); M.rect(face, u, v, s * 0.21, s * 0.64, C.letterWhite, o); }); }
/** Reflective chevrons pointing up to the middle, on the tail. */
export function chevrons(M, x0, x1, y0, y1, c1, c2, { size = 0.15, miss = 1, lift = 0.0015, face = "B" } = {}) {
  for (const s of [1, -1]) {
    M.decals(1, () => M.rect(face, s * (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, c2, { miss, lift, cut: 2 })); if (M.far) continue;
    // the stripes lie at 45 degrees in the strip: one strip of height h covers as much of its length as it is wide
    const K = CELL.diag, m = size * 2 / 64 * 1024, n = Math.max(1, Math.round((y1 - y0) / (28 / 1024 * m))), h = (y1 - y0) / n;
    M.decals(2, () => { for (let k = 0; k < n; k++) { const a = y0 + h * k, b = a + h, o = -(k * 28) / 1024, U = (x) => 0.5 + (x - x0) / m + o, v0 = (K[1] + K[3] - 0.6) / 1024, v1 = (K[1] + 0.6) / 1024; M.patch(face, [[s * x0, a], [s * x1, a], [s * x1, b], [s * x0, b]], { ...c1, code: CODE.LETTER }, { miss, lift: lift + 0.0004, cut: 2, uv: [[U(x0), v0], [U(x1), v0], [U(x1), v1], [U(x0), v1]] }); } });
  }
}
/** Band of arrows that point along it, dark on reflecting cloth. dir 1: to the reader's right. cuts: where doors part it. */
export function arrows(M, face, u0, u1, v0, h, c1, c2, dir = 1, cuts = [], o = {}) {
  const at = [u0, ...cuts.filter((u) => u > u0 + 0.02 && u < u1 - 0.02).sort((a, b) => a - b), u1], K = CELL.diag, m = ((h / 2) * 1024) / 28, U = (u) => 0.03 + ((dir > 0 ? u - u0 : u1 - u) / m), lo = (K[1] + K[3] - 0.6) / 1024, hi = (K[1] + 0.6) / 1024;
  for (let k = 0; k + 1 < at.length; k++) { const a = at[k], b = at[k + 1]; M.decals(1, () => M.rect(face, (a + b) / 2, v0 + h / 2, b - a, h, c2, { cut: 2, ...o })); if (M.far) continue;
    M.decals(2, () => { for (const [y0, y1, p, q] of [[v0, v0 + h / 2, lo, hi], [v0 + h / 2, v0 + h, hi, lo]]) M.patch(face, [[a, y0], [b, y0], [b, y1], [a, y1]], { ...c1, code: CODE.LETTER }, { cut: 2, ...o, uv: [[U(a), p], [U(b), p], [U(b), q], [U(a), q]] }); }); }
}
/** Slanted bars, as on the corners of a vehicle that stands in the road. */
export function bars(M, face, u, v, w, h, c1, c2, size = 0.14, o = {}) {
  M.decals(1, () => M.rect(face, u, v, w, h, c2, o)); if (M.far) return; const K = CELL.diag, m = (size * 2) / 64 * 1024, n = Math.max(1, Math.round(h / (28 / 1024 * m))), d = h / n;
  M.decals(2, () => { for (let k = 0; k < n; k++) { const a = v - h / 2 + d * k, b = a + d + (k < n - 1 ? 0.0025 : 0), q = -(k * 28) / 1024, U = (x) => 0.5 + x / m + q; M.patch(face, [[u - w / 2, a], [u + w / 2, a], [u + w / 2, b], [u - w / 2, b]], { ...c1, code: CODE.LETTER }, { ...o, uv: [[U(0), (K[1] + K[3] - 0.6) / 1024], [U(w), (K[1] + K[3] - 0.6) / 1024], [U(w), (K[1] + 0.6) / 1024], [U(0), (K[1] + 0.6) / 1024]] }); } });
}
/** Two rows of alternating reflective blocks. */
export function battenburg(M, face, u0, u1, v0, h, c1, c2, w = 0.30, o) { const n = Math.max(1, Math.round((u1 - u0) / w)), d = (u1 - u0) / n; M.decals(1, () => { for (let k = 0; k < n * 2; k++) M.rect(face, u0 + d * ((k >> 1) + 0.5), v0 + h * ((k & 1) + 0.5), d, h, (k + (k >> 1)) & 1 ? c2 : c1, o); }); }
/** Spray of mud behind a wheel. dir: the way the car drives, in reading direction of the face. */
/** A splash where the wheels do not explain it: what they throw up is drawn by fleet-surface.js. */
export function mud(M, face, u, v, w, h, dir, o = {}) { if (!M.far && face !== "L" && face !== "R") M.decals(4, () => M.rect(face, u, v, w, h, C.mudCol, { cell: "mud", flip: dir > 0, cut: 3, cutV: 2, stay: 0.1, ...o })); }
export function extinguisher(M, x, y, z, k = 1, pt = C.red) {
  if (M.far) { M.flat().box(x, y + 0.25 * k, z, 0.15 * k, 0.5 * k, 0.15 * k, pt); return; }
  M.smooth().lathe(x, y, z, "y", [[0.082 * k, 0], [0.085 * k, 0.39 * k], [0.066 * k, 0.455 * k], [0.028 * k, 0.51 * k]], 10, pt); if (M.far) return;
  M.flat().box(x, y + 0.53 * k, z, 0.045 * k, 0.05 * k, 0.045 * k, C.brass); M.box(x, y + 0.565 * k, z + 0.045 * k, 0.022 * k, 0.016 * k, 0.13 * k, C.ink, { rx: -0.22 }); M.box(x, y + 0.545 * k, z + 0.045 * k, 0.022 * k, 0.012 * k, 0.12 * k, C.ink, { rx: 0.1 });
  M.smooth().tube([[x + 0.02 * k, y + 0.53 * k, z], [x + 0.075 * k, y + 0.50 * k, z], [x + 0.098 * k, y + 0.38 * k, z], [x + 0.095 * k, y + 0.14 * k, z]], 0.011 * k, C.cable, 4); M.cyl(x + 0.095 * k, y + 0.12 * k, z, 0.016 * k, 0.10 * k, "y", C.ink, 5, { r2: 0.011 * k }); M.flat();
}
export function strapOver(M, pts, w = 0.045, pt = C.strap) { if (M.far) return; const K = CELL.strap; let len = 0; for (let i = 0; i + 1 < pts.length; i++) { const a = pts[i], b = pts[i + 1], d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), u0 = len / K[4], u1 = (len += d) / K[4], v0 = (K[1] + 1) / 1024, v1 = (K[1] + 15) / 1024; for (const f of [1, -1]) { const q = [[a, -1, u0, v0], [b, -1, u1, v0], [b, 1, u1, v1], [a, 1, u0, v1]].map(([p, o, u, v]) => [[p[0], p[1], p[2] + (o * w) / 2], [0.1 + u, v]]); if (f > 0) M.quad(q[0][0], q[1][0], q[2][0], q[3][0], pt, q[0][1], q[1][1], q[2][1], q[3][1]); else M.quad(q[3][0], q[2][0], q[1][0], q[0][0], pt, q[3][1], q[2][1], q[1][1], q[0][1]); } } }
/** Traffic cones, one in the other: soft plastic gone dull and grubby on rubber feet, held by three uprights. */
const CONE = tinted(C.orange, { r: 0.40, g: 0.048, b: 0.012, rough: 0.72, coat: 0 }), FOOT = C.rubber;
export function cones(M, x, y, z, n = 3, k = 1) {
  M.flat().box(x, y + 0.015 * k, z, 0.30 * k, 0.03 * k, 0.30 * k, FOOT); for (let i = 1; i < n; i++) { M.box(x + (i & 1 ? 0.006 : -0.005) * k, y + (0.015 + i * 0.045) * k, z, 0.29 * k, 0.022 * k, 0.29 * k, FOOT); M.cyl(x, y + (0.015 + i * 0.045) * k, z, 0.118 * k, 0.034 * k, "y", CONE, 8); }
  const b = (0.03 + (n - 1) * 0.045) * k; M.smooth().lathe(x, y + b, z, "y", [[0.115 * k, 0], [0.083 * k, 0.17 * k], [0.060 * k, 0.29 * k], [0.026 * k, 0.45 * k], [0.018 * k, 0.455 * k], [0.018 * k, 0.40 * k]], 12, (i) => (i === 1 ? C.reflWhite : i > 3 ? C.well : CONE));
  if (!M.far) for (let i = 0; i < 3; i++) { const a = 0.4 + i * TAU / 3, c = Math.cos(a), s = Math.sin(a); M.tube([[x + c * 0.135 * k, y, z + s * 0.135 * k], [x + c * 0.130 * k, y + b + 0.10 * k, z + s * 0.130 * k], [x + c * 0.150 * k, y + b + 0.13 * k, z + s * 0.150 * k]], 0.006, C.steel, 4); }
  M.flat();
}

// ---------------------------------------------------------------- the cab
/** The same suits as the crew that gets out. */
export const SUIT = { medic: paint(0x163c28, 0.85), recovery: paint(0xe2a20c, 0.8), fire: paint(0x1a2030, 0.85) };
const RIDE = (p) => ({ ...p, code: CODE.RIDER, dirt: 0 });
/** Somebody who rides along: on the seat (x, y, z), hands on the wheel or in the lap. Only a stand-in for the distance: near by, rescue-riders.js seats the crew itself. */
export function rider(M, x, y, z, suit, cap, drives, reach = 0.50, up = 0.30) {
  if (M.far) return; const S = RIDE(suit), K = RIDE(C.skin);
  M.round().lathe(x, y - 0.02, z, "y", [[0.17, 0.05], [0.19, 0.42], [0.060, 0.55]], 6, S);
  M.lathe(x, y + 0.55, z + 0.02, "y", [[0.055, 0.0], [0.088, 0.17]], 5, K); M.lathe(x, y + 0.72, z + 0.01, "y", cap === "hair" ? [[0.096, 0.0], [0.074, 0.085], [0, 0.112]] : [[0.134, -0.02], [0.112, 0.105], [0, 0.165]], 5, cap === "hair" ? RIDE(C.hair) : RIDE(cap === "white" ? C.white : C.yellow));
  for (const s of [1, -1]) M.tube([[x + s * 0.18, y + 0.42, z], drives ? [x + s * 0.24, y + 0.22, z + 0.20] : [x + s * 0.23, y + 0.17, z + 0.06], drives ? [x + s * 0.15, y + up, z + reach] : [x + s * 0.08, y + 0.12, z + 0.28]], 0.050, S, 3);
  M.flat();
}
/** Inside of a cab. floor, dash { z, y, h }, seats { z, y, x }, back: z of the rear wall, w: half width, rows: 1 or 2 rows of seats, crew: suit paint. */
export function cab(M, o) {
  if (M.far) return; const { floor, dash, seat, back, w } = o, d = dash;
  M.flat().sheet([0, floor, (d.z + back) / 2], [-1, 0, 0], [0, 0, 1], w * 2, d.z - back, C.floor); M.sheet([0, (floor + o.wall) / 2, back], [1, 0, 0], [0, 1, 0], w * 2, o.wall - floor, C.cabin, null);
  // dashboard: the picture faces the seats, a slope runs from it to the screen
  M.sheet([0, d.y - d.h / 2, d.z], [-1, 0, 0], [0, 1, 0.16], w * 2 - 0.02, d.h, C.photoIn, "dash", { flip: false }); const t = d.y, zt = d.z + 0.08; M.quad([w, t, zt], [w, t - 0.02, d.front], [-w, t - 0.02, d.front], [-w, t, zt], C.cabin); M.box(o.drive * seat.x, t + 0.015, zt + 0.05, 0.34, 0.07, 0.16, C.cabin, { ch: 0.025, tz: 0.5 });
  M.box(0, floor + 0.10, seat.z + 0.32, 0.24, 0.24, 0.50, C.cabin, { ch: 0.03 });
  const wx = o.drive * seat.x, wy = seat.y + 0.33, wz = seat.z + (o.reach ?? 0.50) + 0.02, tilt = o.tilt ?? 0.42, R = o.wheelR ?? 0.185, ring = []; for (let k = 0; k <= 14; k++) { const a = (k / 14) * TAU; ring.push([wx + Math.cos(a) * R, wy + Math.sin(a) * R * Math.cos(tilt), wz + Math.sin(a) * R * Math.sin(tilt)]); }
  M.smooth().tube(ring, 0.0135, C.ink, 4); M.tube([[wx, wy, wz + 0.02], [wx, wy - 0.16, wz + 0.26]], 0.032, C.ink, 6); M.flat().box(wx, wy, wz + 0.01, 0.12, 0.09, 0.05, C.ink, { ch: 0.015, rx: -tilt }); for (const a of [0, Math.PI, -Math.PI / 2]) M.tube([[wx, wy, wz], [wx + Math.cos(a) * R, wy + Math.sin(a) * R * Math.cos(tilt), wz + Math.sin(a) * R * Math.sin(tilt)]], 0.012, C.ink, 4);
  const one = (x, z, bench) => { const y = seat.y, sw = bench ? w * 1.5 : 0.50; M.flat().box(x, y - 0.09, z + 0.06, sw, 0.16, 0.50, C.seatSide, { ch: 0.035 }); M.decals(1, () => M.sheet([x, y - 0.008, z + 0.07], [1, 0, 0], [0, 0, -1], sw * 0.74, 0.42, C.seatCloth, "cloth"));
    M.box(x, y + 0.27, z - 0.25, sw, 0.62, 0.13, C.seatSide, { ch: 0.04, rx: -0.14, tx: 0.90 }); if (bench) return; M.box(x, y + 0.68, z - 0.325, 0.24, 0.17, 0.09, C.seatSide, { ch: 0.03 }); M.decals(1, () => { M.sheet([x, y + 0.27, z - 0.182], [1, 0, 0], [0, 1, -0.14], 0.46, 0.60, C.seatCloth, "seat", { crop: [0, 0.24, 1, 1], flip: false }); }); };
  one(seat.x, seat.z, false); one(-seat.x, seat.z, false); if (o.rows === 2) one(0, seat.z - 0.92, true);
  if (o.crew) { rider(M, wx, seat.y, seat.z - 0.06, o.crew, o.cap, true, o.reach ?? 0.50); rider(M, -wx, seat.y, seat.z - 0.08, o.mate || o.crew, o.cap, false); }
}
C.seatSide = paint(0x1b1d20, 0.85, 0, { dirt: 0, ao: 0.65 }); C.seatCloth = paint(0xffffff, 0.9, 0, { dirt: 0, ao: 0.8 });
/** Lining of a door with its handle and pocket. */
export function doorCard(M, d, x, y0, y1, z0, z1) { if (!M.far) for (const s of [1, -1]) M.on_(s > 0 ? d.left : d.right, () => M.decals(1, () => M.sheet([s * x, (y0 + y1) / 2, (z0 + z1) / 2], [0, 0, s], [0, 1, 0], z1 - z0, y1 - y0, C.photoIn, "card", { flip: s < 0 }))); }
/** Rubber round a pane, over glass and paint alike. */
export function paneSeal(M, face, pts, w = 0.030, o = {}) { M.loose = 0.010; M.decals(5, () => M.line(face, pts, w, C.seal, "seal", { closed: true, ...o })); M.loose = 0; }
export function shut(M, face, pts, o = {}) { M.decals(2, () => M.line(face, pts, 0.025, C.gap, "gap", o)); }
export { paint, tinted };
