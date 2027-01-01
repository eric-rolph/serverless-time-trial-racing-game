/**
 * fleet-body.js: car and van bodies as pressed sheet metal. The lower body runs in one skin from the middle of the nose round the corner, along the side
 * and round the tail; the bonnet rolls into it; wheel arches are cut out of it, lamps and grilles are pockets in it. The upper body is a stack of rings.
 * Doors are cut out of both and carry their own shoulder, window frame, mirror, hinges and lock.
 */
import { C, CODE, TAU, both, clamp, mix, paint, tinted } from "./fleet-kit.js";
import { SUIT, paneSeal, rider, wiper } from "./fleet-parts.js";

const PI2 = Math.PI / 2, DEG = Math.PI / 180;
Object.assign(C, {
  cover: paint(0x07090b, 0.04, 0, { code: CODE.GLASS, dirt: 0, ao: 0.12 }), coverRed: paint(0x7a0608, 0.05, 0, { code: CODE.GLASS, dirt: 0, ao: 0.45 }), bucket: paint(0x17191c, 0.35, 0.2, { dirt: 0, ao: 0.55 }), bowl: paint(0xdfe4e8, 0.10, 1, { dirt: 0, ao: 0.9 }),
  drl: paint(0xf2f5f7, 0.2, 0, { lamp: 1, dirt: 0 }), bulb: paint(0xf4f4ee, 0.05, 0.1, { lamp: 1, dirt: 0 }), bar: paint(0xc01014, 0.2, 0, { lamp: 2, dirt: 0 }), amberIn: paint(0xd87a0c, 0.2, 0, { lamp: 3, dirt: 0 }), reverse: paint(0xdfe4e6, 0.15, 0.2, { dirt: 0 }),
  slot: paint(0x050607, 0.95, 0, { dirt: 0, ao: 0.18 }), slats: paint(0x15181b, 0.35, 0, { dirt: 0.6 }), carpet: paint(0x17181a, 0.98, 0, { dirt: 0, ao: 0.55 }), scuff: paint(0x8d9498, 0.42, 0.9, { dirt: 0.15 }), dashTop: paint(0x1a1c1f, 0.82, 0, { dirt: 0, ao: 0.8 }), dashLow: paint(0x121416, 0.85, 0, { dirt: 0, ao: 0.4 }),
  jambSeal: paint(0x0d0e0f, 0.85, 0, { dirt: 0, ao: 0.7 }), glassIn: paint(0x05080b, 0.04, 0, { code: CODE.GLASS, dirt: 0 }), dish: paint(0x050607, 0.55, 0, { dirt: 0.3, ao: 0.5 }), seatIn: paint(0x2b2e31, 0.95, 0, { dirt: 0, ao: 0.7 }), belt: paint(0x7a3b10, 0.8, 0, { dirt: 0 }),
});

/** Smooth curve through [x, y] pairs, x ascending, that never swings past them. */
export function spline(q) {
  const n = q.length, h = [], d = [], m = new Array(n).fill(0);
  for (let i = 0; i + 1 < n; i++) { h.push(q[i + 1][0] - q[i][0]); d.push((q[i + 1][1] - q[i][1]) / h[i]); }
  for (let i = 1; i + 1 < n; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i]);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  return (x) => {
    if (x <= q[0][0]) return q[0][1]; if (x >= q[n - 1][0]) return q[n - 1][1];
    let i = 0; while (x > q[i + 1][0]) i++;
    const u = (x - q[i][0]) / h[i], u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * q[i][1] + (u3 - 2 * u2 + u) * h[i] * m[i] + (3 * u2 - 2 * u3) * q[i + 1][1] + (u3 - u2) * h[i] * m[i + 1];
  };
}
const flipX = (v) => [-v[0], v[1], v[2]];
/** Quad on both halves of the car. The corners go against the clock as seen from outside on the left half. */
function pair(M, a, b, c, d, pt) { M.quad(a, b, c, d, pt); M.quad(flipX(a), flipX(d), flipX(c), flipX(b), pt); }

// ---------------------------------------------------------------- lower body
/**
 * o: hw(y, z) half width; z: stations along the side; rows(z): heights from the sill to where the shoulder begins to roll in; rx, ry: size of that roll;
 * rollF: how much of the quarter circle the roll goes at the nose, so that the bonnet rises out of it without a step;
 * nose, tail: { c: z where the corner begins, z: the end of the car, flat: share of the width that is flat, bow, prof(y): how far each height stands out,
 *   ts: stations, 0..1 round the corner and 1..2 on to the middle, rows: for each row its height half way round the corner, at its end and in the middle };
 * arches [{ z, y, r }]; doors [{ front, rear, row, left, right }]; paint(i, j, q) of one cell, null for a hole, q = { u, z, y }.
 */
export function shell(M, o) {
  const F = o.nose, T = o.tail, K = M.far ? [0, 90] : o.arc || [0, 24, 50, 74, 90], first = o.z[0], last = o.z[o.z.length - 1], zf = F ? F.c : first, zr = T ? T.c : last, base = o.rows(zf).length;
  const table = (N) => N && Array.from({ length: base }, (_, j) => { const r = N.rows[j]; return spline([[0, o.rows(N.c)[j]], [0.5, r[0]], [1, r[1]], [2, r[2]], [3, r[1]]]); }), tf = table(F), tr = table(T);
  const heights = (u) => (F && u > zf ? tf.map((f) => f(u - zf)) : T && u < zr ? tr.map((f) => f(zr - u)) : o.rows(u));
  const end = (N, dir, t, y) => {
    const X = o.hw(y, N.c), xf = X * N.flat, ze = N.z + dir * N.prof(y), k = N.k ?? 0.86;
    if (t <= 1) { const a = t * PI2; return [xf + (X - xf) * Math.cos(a) ** k, N.c + (ze - dir * N.bow - N.c) * Math.sin(a) ** k]; }
    return [xf * (2 - t), ze - dir * N.bow * (2 - t) ** 2];
  };
  const pos = (u, y) => (F && u > zf ? end(F, 1, Math.min(2, u - zf), y) : T && u < zr ? end(T, -1, Math.min(2, zr - u), y) : [o.hw(y, u), u]);
  /** Half width at a place of the side, round the corners too. */
  const xAt = (y, z) => { for (const [N, dir] of [[F, 1], [T, -1]]) if (N && (z - N.c) * dir > 0) { const X = o.hw(y, N.c), xf = X * N.flat, s = clamp((z - N.c) / (N.z + dir * N.prof(y) - dir * N.bow - N.c), 0, 1) ** (1 / (N.k ?? 0.86)); return xf + (X - xf) * Math.sqrt(Math.max(0, 1 - s * s)) ** (N.k ?? 0.86); } return o.hw(y, z); };
  const uOf = (z, y = 0.6) => { for (const [N, dir, z0] of [[F, 1, zf], [T, -1, zr]]) if (N && (z - z0) * dir > 0) { const s = clamp((z - z0) / (N.z + dir * N.prof(y) - dir * N.bow - z0), 0, 1) ** (1 / (N.k ?? 0.86)); return z0 + dir * Math.asin(s) / PI2; } return z; };
  const set = new Set(o.z); if (F) for (const t of M.far ? [0, 0.4, 1, 2] : F.ts) set.add(zf + t); if (T) for (const t of M.far ? [0, 0.4, 1, 2] : T.ts) set.add(zr - t); for (const d of o.doors || []) { set.add(d.front); set.add(d.rear); }
  const edge = (o.arches || []).map((a) => { const m = a.m ?? 0.03, e = [uOf(a.z + a.r + (a.mf ?? m)), uOf(a.z - a.r - (a.mr ?? m))]; for (const u of e) { let near = null; for (const v of set) if (Math.abs(v - u) < 0.012) near = v; if (near === null) set.add(u); else e[e.indexOf(u)] = near; } return e; });
  const U = [...set].sort((a, b) => b - a), nrm = [], cols = U.map((u) => {
    const Y = heights(u), ys = Y[base - 1], e = 1e-3, a = pos(u - e, ys), b = pos(u + e, ys), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; let n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
    if (F && u > zf + 1.999) n = [0, -1]; if (T && u < zr - 1.999) n = [0, 1]; nrm.push(n);
    const out = Y.map((y) => { const p = pos(u, y); return [p[0], y, p[1]]; }), rx = typeof o.rx === "function" ? o.rx(u) : o.rx, ry = typeof o.ry === "function" ? o.ry(u) : o.ry, q = out[base - 1];
    const end1 = F && o.rollF && u > zf ? mix(1, o.rollF, clamp(u - zf, 0, 1)) : 1; for (const k1 of K.slice(1)) { const k = k1 * end1; out.push([Math.max(0, q[0] + n[0] * rx * (1 - Math.cos(k * DEG))), q[1] + ry * Math.sin(k * DEG), q[2] + n[1] * rx * (1 - Math.cos(k * DEG))]); }
    return out;
  });
  const sh = { U, cols, nrm, J: base, N: cols[0].length, xAt, pos, zf, zr, arcs: [], holes: [] };
  /** Index of the station nearest to u (z along the side, nose.c + t round the front). */
  sh.i = (u) => { let k = 0; U.forEach((v, i) => { if (Math.abs(v - u) < Math.abs(U[k] - u)) k = i; }); return k; };
  /** A place inside the cells i0..i1, j0..j1: a, b 0..1 across and up, d deep behind the skin. */
  sh.loc = (r, a, b, d = 0) => {
    const [i0, i1, j0, j1] = r, fi = mix(i0, i1, a), i = Math.min(i1 - 1, Math.floor(fi)), s = fi - i, fj = mix(j0, j1, b), j = Math.min(j1 - 1, Math.floor(fj)), t = fj - j, n = [mix(nrm[i][0], nrm[i + 1][0], s), mix(nrm[i][1], nrm[i + 1][1], s)], l = Math.hypot(n[0], n[1]);
    const P = [0, 1, 2].map((k) => mix(mix(cols[i][j][k], cols[i + 1][j][k], s), mix(cols[i][j + 1][k], cols[i + 1][j + 1][k], s), t)); return { p: [P[0] + (n[0] / l) * d, P[1], P[2] + (n[1] / l) * d], n: [-n[0] / l, 0, -n[1] / l] };
  };
  // arches: the cells round a wheel make way for a strip that follows the arc
  const gone = new Set(), idx = (i, j) => i * 64 + j;
  M.smooth(); sh.group = M.group;
  (o.arches || []).forEach((a, k) => {
    const iA = U.indexOf(edge[k][0]), iB = U.indexOf(edge[k][1]); let jT = 1; for (let i = iA; i <= iB; i++) while (jT < base - 1 && cols[i][jT][1] < a.y + a.r + 0.012) jT++;
    const B = []; for (let j = 0; j <= jT; j++) B.push(cols[iA][j]); for (let i = iA + 1; i < iB; i++) B.push(cols[i][jT]); for (let j = jT; j >= 0; j--) B.push(cols[iB][j]);
    for (let i = iA; i < iB; i++) for (let j = 0; j < jT; j++) gone.add(idx(i, j));
    const n = M.far ? 6 : a.n ?? 26, s0 = Math.asin(clamp((cols[iA][0][1] - a.y) / a.r, -0.2, 0.95)), s1 = Math.PI - Math.asin(clamp((cols[iB][0][1] - a.y) / a.r, -0.2, 0.95)), A = [], on = (t, r) => { const y = a.y + Math.sin(t) * r, z = a.z + Math.cos(t) * r; return [xAt(y, z), y, z]; }; for (let i = 0; i <= n; i++) A.push(on(mix(s0, s1, i / n), a.r));
    sh.arcs.push({ a, s0, s1, n, on });
    const ang = (v) => Math.atan2(v[1] - a.y, v[2] - a.z), pt = (v) => o.paint(iA, 1, { u: v[2], z: v[2], y: v[1], arch: true });
    let i = 0, j = 0; while (i < A.length - 1 || j < B.length - 1) { const next = j >= B.length - 1 || (i < A.length - 1 && ang(A[i + 1]) <= ang(B[j + 1])), t = next ? [A[i], B[j], A[i + 1]] : [A[i], B[j], B[j + 1]]; if (next) i++; else j++; const c = pt(t[1]); const [p, q, r] = t, ny = (q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]); if (Math.abs(ny) < 1e-9) continue; if (ny > 0) { M.tri(p, q, r, c); M.tri(flipX(p), flipX(r), flipX(q), c); } else { M.tri(p, r, q, c); M.tri(flipX(p), flipX(q), flipX(r), c); } }
  });
  // the rest of the skin
  const doorAt = (i, j) => { if (i < 0 || j < 0 || i + 1 >= U.length || j + 1 >= sh.N || gone.has(idx(i, j))) return null; const z = (U[i] + U[i + 1]) / 2; for (const d of o.doors || []) if (z < d.front && z > d.rear && j >= d.row) return d; return null; };
  const cell = (i, j) => { if (gone.has(idx(i, j))) return null; const a = cols[i][j], c = cols[i + 1][j + 1]; return o.paint(i, j, { u: (U[i] + U[i + 1]) / 2, z: (a[2] + c[2]) / 2, y: (a[1] + c[1]) / 2 }); }; cell.frame = o.frame;
  M.loft(cols, (i, j) => (doorAt(i, j) ? null : cell(i, j)), { flip: true, mirror: true });
  if (!M.far) for (const d of o.doors || []) leaf(M, cols, (i, j) => doorAt(i, j) === d, cell, d, sh.group); else M.loft(cols, (i, j) => (doorAt(i, j) ? cell(i, j) : null), { flip: true, mirror: true });
  M.flat();
  // closed underneath in front of and behind the wheels
  const under = (o.arches || []).map((a) => [a.z + a.r, a.z - a.r]), hi = Math.max(...under.map((a) => a[0]), -9), lo = Math.min(...under.map((a) => a[1]), 9);
  for (let i = 0; i + 1 < U.length; i++) { const a = cols[i][0], b = cols[i + 1][0], z = (a[2] + b[2]) / 2; if (z < hi && z > lo) continue; if (Math.abs(a[2] - b[2]) < 1e-3) continue; M.quad([-a[0], a[1] + 0.012, a[2]], [-b[0], b[1] + 0.012, b[2]], [b[0], b[1] + 0.012, b[2]], [a[0], a[1] + 0.012, a[2]], C.well); }
  return sh;
}
/** Leaf of a door in the lower body, on its own bone, and the frame it leaves behind. The leaf is 85 mm deep at its edges, with hinges and a lock. */
function leaf(M, rows, isDoor, cell, d, group, thick = 0.085, jamb = 0.12) {
  const n = rows[0].length, cells = []; for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < n; j++) if (isDoor(i, j)) cells.push([i, j]);
  let my = 0, mz = 0; for (const [i, j] of cells) { my += rows[i][j][1] + rows[i + 1][j + 1][1]; mz += rows[i][j][2] + rows[i + 1][j + 1][2]; } my /= cells.length * 2; mz /= cells.length * 2;
  const wall = (s, a, b, x0, x1, away, pt) => { const P = (v, dx) => [s * (v[0] + dx), v[1], v[2]], A = P(a, x0), B = P(b, x0), D = P(b, x1), E = P(a, x1), u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [E[0] - A[0], E[1] - A[1], E[2] - A[2]], o = (u[2] * v[0] - u[0] * v[2]) * ((a[1] + b[1]) / 2 - my) + (u[0] * v[1] - u[1] * v[0]) * ((a[2] + b[2]) / 2 - mz); if (o > 0 === away) M.quad(A, B, D, E, pt); else M.quad(A, E, D, B, pt); };
  const edges = (fn) => { for (const [i, j] of cells) { const a = rows[i][j], b = rows[i][j + 1], q = rows[i + 1][j + 1], e = rows[i + 1][j]; if (!isDoor(i - 1, j)) fn(a, b, 1); if (!isDoor(i + 1, j)) fn(e, q, 2); if (!isDoor(i, j - 1)) fn(a, e, 3); if (!isDoor(i, j + 1)) fn(b, q, 4); } };
  for (const s of [1, -1]) {
    M.on_(s > 0 ? d.left : d.right, () => {
      M.group = group; for (const [i, j] of cells) { const q = [rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]].map((v) => [s * v[0], v[1], v[2]]); if (s < 0) q.reverse(); M.quad(...q, cell(i, j)); }
      M.flat(); const foot = (i) => Math.min(...cells.filter((c) => c[0] === i).map((c) => c[1])), j1 = Math.max(...cells.map(([, j]) => j)) + 1, end = Math.max(...cells.map(([i]) => i)) + 1; // the inside is a flat lining
      for (let i0 = Math.min(...cells.map(([i]) => i)), i1; i0 < end; i0 = i1) { const j0 = foot(i0); i1 = i0 + 1; while (i1 < end && foot(i1) === j0) i1++; const js = [j0, Math.round((j0 + j1) / 2), j1]; for (let k = 0; k < 2; k++) { const q = [rows[i0][js[k]], rows[i1][js[k]], rows[i1][js[k + 1]], rows[i0][js[k + 1]]].map((v) => [s * (v[0] - thick), v[1], v[2]]); if (s > 0) q.reverse(); M.quad(...q, C.trim); } }
      const body = tinted(cell.frame, { dirt: 0.35, ao: 0.75 }); edges((a, b) => wall(s, a, b, 0, -thick, true, body));
    });
    M.flat(); const body = tinted(cell.frame, { dirt: 0.2, ao: 0.6 }); edges((a, b, side) => { if (side === 4) return; wall(s, a, b, -0.004, -jamb * 0.62, false, body); wall(s, a, b, -jamb * 0.62, -jamb, false, C.jambSeal); });
  }
}
/** Hinges, check strap and lock of a door. x: outside of the door there. */
export function doorIron(M, d, x, ys, latch) {
  if (M.far) return; M.flat();
  both((s) => { M.on_(s > 0 ? d.left : d.right, () => { for (const y of ys) M.box(s * (x - 0.060), y, d.front - 0.004, 0.050, 0.075, 0.020, C.aluDull, { skip: "Z" }); M.box(s * (x - 0.055), latch, d.rear + 0.0, 0.036, 0.085, 0.014, C.steel); }); M.box(s * (x - 0.085), latch, d.rear - 0.010, 0.030, 0.060, 0.022, C.steel); });
}

/** Bonnet or boot lid between the rolled shoulders: from station u0 to the nose (dir 1) or the tail (dir -1). mid(z): height along the middle. */
export function lid(M, sh, u0, mid, pt, { dir = 1, crest = 0.010 } = {}) {
  const { U, cols, N, zf, zr } = sh, E = dir > 0 ? zf : zr, top = N - 1, flat = [], rows = [];
  U.forEach((u, i) => { if ((u - E) * dir > 1 + 1e-6) flat.push(cols[i][top]); }); const last = sh.i(E + dir), b = cols[last][top], fr = [1, ...(dir > 0 ? flat.slice().reverse() : flat).map((v) => v[0] / b[0])];
  U.forEach((u, i) => { if ((u - u0) * dir < -1e-6 || (u - E) * dir > 1 - 1e-6) return; const p = cols[i][top]; rows.push(fr.map((f, k) => (k ? [p[0] * f, mix(p[1], mid(p[2]), 1 - f * f) + (f > 0.05 && f < 0.95 ? crest : 0), p[2]] : p))); });
  const front = [b, ...(dir > 0 ? flat.slice().reverse() : flat)]; if (dir > 0) rows.unshift(front); else rows.push(front);
  M.group = sh.group; M.loft(rows, pt, { flip: true, mirror: true }); M.flat();
}

/** Turned-out lip or plastic flare round a wheel arch, and the dark house behind it. */
export function arch(M, sh, k, { w = 0.05, out = 0.014, pt, depth = 0.42 }) {
  const { a, s0, s1, n, on } = sh.arcs[k], add = (v, dx) => [v[0] + dx, v[1], v[2]], xi = a.xi ?? 0.45;
  if (!M.far) { M.smooth(); const rows = []; for (let i = 0; i <= n; i++) { const t = mix(s0, s1, i / n), p = on(t, a.r - 0.004); rows.push([add(p, -0.055), add(p, out - 0.004), add(on(t, a.r + w * 0.45), out), add(on(t, a.r + w), 0.0004)]); } M.loft(rows, pt, { mirror: true }); }
  M.flat(); const m = M.far ? 5 : 12, R = a.r + 0.016; for (let i = 0; i < m; i++) { const p = on(mix(s0 - 0.1, s1 + 0.1, i / m), R), q = on(mix(s0 - 0.1, s1 + 0.1, (i + 1) / m), R), A = add(p, -0.02), B = add(q, -0.02); pair(M, A, [xi, p[1], p[2]], [xi, q[1], q[2]], B, C.well); const O = [xi, 0.24, a.z]; M.tri([xi, p[1], p[2]], O, [xi, q[1], q[2]], C.well); M.tri([-xi, p[1], p[2]], [-xi, q[1], q[2]], [-xi, 0.24, a.z], C.well); }
}

// ---------------------------------------------------------------- pockets: lamps and grilles
/** Cells i0..i1, j0..j1 sunk `depth` into the body. Leaves the hole to the paint function of the shell. */
export function pocket(M, sh, r, depth, wall, back, { shrink = 0.92, open = false } = {}) {
  const [i0, i1, j0, j1] = r, { cols, nrm } = sh, loop = [];
  for (let i = i0; i <= i1; i++) loop.push([i, j0]); for (let j = j0 + 1; j <= j1; j++) loop.push([i1, j]); for (let i = i1 - 1; i >= i0; i--) loop.push([i, j1]); if (!open) for (let j = j1 - 1; j > j0; j--) loop.push([i0, j]);
  let c = [0, 0, 0]; for (const [i, j] of loop) for (let k = 0; k < 3; k++) c[k] += cols[i][j][k] / loop.length; const deep = ([i, j]) => { const p = cols[i][j]; return [open ? p[0] * shrink : mix(c[0], p[0], shrink) + nrm[i][0] * depth, mix(c[1], p[1], shrink), mix(c[2], p[2], open ? 1 : shrink) + nrm[i][1] * depth]; };
  M.flat(); const m = loop.length; for (let k = 0; k < (open ? m - 1 : m); k++) { const a = loop[k], b = loop[(k + 1) % m]; pair(M, cols[a[0]][a[1]], deep(a), deep(b), cols[b[0]][b[1]], wall); }
  for (let i = i0; i < i1; i++) { const a = deep([i, j0]), b = deep([i, j1]), d = deep([i + 1, j1]), e = deep([i + 1, j0]); pair(M, a, e, d, b, back); }
}
/** Work in the local axes of a place on the skin: z out of the body, y up. */
function at(M, { p, n }, fn) { const was = M.moved, x = [n[2], 0, -n[0]]; for (const s of [1, -1]) { M.moved = (v) => { const q = [p[0] + x[0] * v[0] + n[0] * v[2], p[1] + v[1], p[2] + x[2] * v[0] + n[2] * v[2]]; return [s * q[0], q[1], q[2]]; }; M.mirrored = s < 0; fn(s); } M.moved = was; M.mirrored = false; }
/** Reflector bowl with a clear bulb or lens in it. */
function bowl(M, place, r, deep, { lens = 0.42, n = r < 0.035 ? 8 : 12, pt = C.bulb } = {}) {
  at(M, place, () => { M.smooth(); M.lathe(0, 0, 0, "z", [[r * 1.08, 0.002], [r, 0], [r * 0.86, -deep * 0.55], [r * 0.5, -deep], [0, -deep]], n, C.bowl, { cup: true }); M.lathe(0, 0, -deep * 0.72, "z", [[r * lens, 0], [r * lens * 0.80, r * lens * 0.52], [0, r * lens * 0.80]], 9, pt); M.flat(); });
}
/** A strip of light inside a lamp, from (a0, b0) to (a1, b1), h high. */
function strip(M, sh, r, q, h, d, pt, n = 4) {
  M.flat(); let prev = null; for (let k = 0; k <= n; k++) { const a = mix(q[0], q[2], k / n), b = mix(q[1], q[3], k / n), lo = sh.loc(r, a, b, d).p, t = h / 2; const cur = [[lo[0], lo[1] - t, lo[2]], [lo[0], lo[1] + t, lo[2]]]; if (prev) pair(M, prev[0], cur[0], cur[1], prev[1], pt); prev = cur; }
}
/**
 * Head lamp in the cells r of the nose: a dark bucket, separate bowls, a strip of daylight, an amber block, a clear cover flush with the wing.
 * bowls: [a, b, radius, lens], strips: [a0, b0, a1, b1, height, paint].
 */
export function headLamp(M, sh, r, { bowls = [], strips = [], depth = 0.055, trim = true } = {}) {
  if (M.far) return; pocket(M, sh, r, depth, C.bucket, C.bucket);
  for (const [a, b, rad, lens] of bowls) bowl(M, sh.loc(r, a, b, depth * 0.45), rad, Math.min(rad * 0.8, depth * 0.5), { lens });
  for (const [a0, b0, a1, b1, h, pt, d = 0.010] of strips) strip(M, sh, r, [a0, b0, a1, b1], h, d, pt);
  if (trim) for (const b of [0.36, 0.68]) strip(M, sh, r, [0.02, b, 0.98, b], 0.005, depth * 0.62, C.chrome, 3);
  cover(M, sh, r, C.cover);
}
function cover(M, sh, r, pt) { const [i0, i1, j0, j1] = r; M.group = sh.group; for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) { const { cols } = sh; pair(M, cols[i][j], cols[i + 1][j], cols[i + 1][j + 1], cols[i][j + 1], pt); } M.flat(); }
/** Tail lamp: bars of light behind a red cover. */
export function tailLamp(M, sh, r, { bars = [], depth = 0.045 } = {}) {
  if (M.far) return; pocket(M, sh, r, depth, tinted(C.bucket, { r: 0.05, g: 0.004, b: 0.004 }), tinted(C.bar, { r: 0.10, g: 0.004, b: 0.005, lamp: 0 }));
  for (const [a0, b0, a1, b1, h, pt, d = 0.014] of bars) strip(M, sh, r, [a0, b0, a1, b1], h, d, pt); cover(M, sh, r, C.coverRed);
}
/** Grille in the cells r (from the middle of the nose outwards): a dark hole with slats standing in it. */
export function grille(M, sh, r, { n = 5, depth = 0.07, h = 0.016, pt = C.slats, frame = C.blackGloss, fw = 0.016, back = 0.012, posts = 0 } = {}) {
  if (M.far) return; pocket(M, sh, r, depth, C.slot, C.slot, { open: true, shrink: 1 });
  const [i0, i1, j0, j1] = r, line = (b, d) => { const P = []; for (let i = i1; i >= i0; i--) P.push(sh.loc(r, (i - i0) / (i1 - i0), b, d).p); return [...P, ...P.slice(0, -1).reverse().map(flipX)]; }; // from the left end to the right
  M.smooth(); for (let k = 0; k < n; k++) { const b = (k + 0.5) / n, f = line(b, back), g = line(b, back + 0.034), up = (p, y) => [p[0], p[1] + y, p[2]], rows = f.map((p, i) => [up(g[i], h * 0.9), up(p, h * 0.5), up(p, -h * 0.5), up(g[i], -h * 0.2)]); M.loft(rows, pt, { flip: true }); }
  M.flat(); for (let k = 0; k < posts; k++) { const a = (k + 0.5) / posts, q = sh.loc(r, a, 0.5, back + 0.02).p, y0 = sh.loc(r, a, 0, 0).p[1], y1 = sh.loc(r, a, 1, 0).p[1]; both((s) => M.box(s * q[0], (y0 + y1) / 2, q[2], 0.010, y1 - y0, 0.02, pt)); }
  if (fw) { const L = [...line(0, 0), ...line(1, 0).reverse()]; ringBar(M, L, fw, 0.010, frame); }
}
/** Rounded bar round a closed loop of points on the nose. */
function ringBar(M, L, w, h, pt) {
  const n = L.length, c = [0, 0, 0]; for (const p of L) for (let k = 0; k < 3; k++) c[k] += p[k] / n; const sg = c[2] < 0 ? -1 : 1, rows = [];
  for (let i = 0; i <= n; i++) { const p = L[i % n], a = L[(i + n - 1) % n], b = L[(i + 1) % n], e0 = unit(p[0] - a[0], p[1] - a[1]), e1 = unit(b[0] - p[0], b[1] - p[1]), t = unit(e0[0] + e1[0], e0[1] + e1[1]), m = Math.min(1.7, 1 / Math.max(0.45, t[0] * e0[0] + t[1] * e0[1])) * w; const o = [t[1] * m, -t[0] * m], q = (f, l) => [p[0] + o[0] * f, p[1] + o[1] * f, p[2] + sg * l]; rows.push([q(-0.5, -0.004), q(-0.35, h), q(0.35, h), q(0.5, -0.004)]); }
  let area = 0; for (let i = 0; i < n; i++) { const a = L[i], b = L[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; } M.smooth(); M.loft(rows, pt, { flip: (area > 0) === (sg > 0) }); M.flat();
}
const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

// ---------------------------------------------------------------- upper body
/**
 * Glasshouse or cab from the waist up, as rings. levels: [{ y, zF, zR, w }] from the waist to where the roof begins to roll; glass: [first, last] level of the
 * panes; roof: { r, crown } the roll and the bow; front, rear: { x, z } size of the pillar corner in plan; posts: z of the door posts (front to rear),
 * each `post` wide; panes: for every gap between them "door", "glass" or a paint; doors matched by `pane`; screen, back: is there glass.
 */
export function upper(M, o) {
  const A = o.front ?? { x: 0.15, z: 0.20 }, B = o.rear ?? { x: 0.13, z: 0.18 }, pw = (o.post ?? 0.08) / 2, bow = o.bow ?? 0.05, arc = (n) => Array.from({ length: n - 1 }, (_, k) => ((k + 1) / n) * PI2);
  const na = M.far ? 2 : 4, nb = M.far ? 1 : 3, L = o.levels.slice(), t = L[L.length - 1], R = o.roof, up = M.far ? [90] : [30, 62, 90];
  for (const a of up) { const i = R.r * (1 - Math.cos(a * DEG)); L.push({ y: t.y + R.r * 0.62 * Math.sin(a * DEG), w: t.w - i, zF: t.zF - i * (R.f ?? 1.5), zR: t.zR + i * (R.b ?? 1.2), roof: true }); }
  const e = L[L.length - 1], ring = (l) => {
    const w = l.w, x1 = w - A.x, z1 = l.zF - bow, x2 = w - B.x, z2 = l.zR + (o.bowR ?? 0.03), out = [[0, l.y, l.zF], [x1 * 0.55, l.y, l.zF - bow * 0.3], [x1, l.y, z1]];
    for (const a of arc(na)) out.push([x1 + A.x * Math.sin(a), l.y, z1 - A.z * (1 - Math.cos(a))]); out.push([w, l.y, z1 - A.z]);
    for (const p of o.posts) out.push([w, l.y, p + pw], [w, l.y, p - pw]);
    out.push([w, l.y, z2 + B.z]); for (const a of arc(nb)) out.push([x2 + B.x * Math.cos(a), l.y, z2 + B.z * (1 - Math.sin(a))]); out.push([x2, l.y, z2], [0, l.y, l.zR]); return out;
  };
  const rows = L.map(ring), cr = R.crown ?? 0.025;
  for (const f of [0.72, 0.36, 0]) { const y = e.y + cr * (1 - f * f), k = 1 - f; rows.push(rows[L.length - 1].map((v) => [v[0] * f, y, mix(v[2], clamp(v[2], e.zR + 0.35, e.zF - 0.35), k)])); }
  const jp = 2 + na, np = o.posts.length, last = rows[0].length - 2, [g0, g1] = o.glass, gs = o.screenTop ?? g1, isG = (i) => i >= g0 && i < g1, gap = (j) => (j >= jp && j <= jp + np * 2 && (j - jp) % 2 === 0 ? (j - jp) / 2 : -1);
  const doorOf = (i, j) => { const p = gap(j); return p < 0 || i >= g1 ? null : (o.doors || []).find((d) => d.pane === p) || null; };
  const cell = (i, j) => { const p = gap(j); if (j < 2 && i >= g0 && i < gs && o.screen !== false) return M.far ? C.shade : C.glass; if (isG(i)) { if (j === last && o.back !== false) return M.far ? C.shade : o.rearGlass ?? C.glass; if (p >= 0) { const q = o.panes[p]; return q === "glass" ? (M.far ? C.shade : o.rearGlass ?? C.glass) : q === "door" ? C.shade : q ?? o.frame; } if (o.pillar && (j - jp) % 2 && j > jp && j < jp + np * 2) return o.pillar; } return o.paint(i, j, { y: (rows[i][j][1] + rows[i + 1][j][1]) / 2, z: (rows[i][j][2] + rows[i][j + 1][2]) / 2, roof: i >= o.levels.length - 1, tail: j === last && i < L.length - 1 }); };
  M.smooth(); const g = M.group; M.loft(rows, (i, j) => (doorOf(i, j) && !M.far ? null : cell(i, j)), { mirror: true }); const up2 = { rows, L, group: g, pane: {}, last };
  // door windows: a closed frame on the leaf, the glass set back in it, the hole in the body with its rubber
  const wAt = (y) => { let i = 0; while (i + 2 < L.length && y > L[i + 1].y) i++; return mix(L[i].w, L[i + 1].w, clamp((y - L[i].y) / (L[i + 1].y - L[i].y), 0, 1)); };
  up2.wAt = wAt; for (const d of o.doors || []) { const j = jp + d.pane * 2, P = [], from = d.low ?? 0; for (let i = from; i <= g1; i++) P.push(rows[i][j]); for (let i = g1; i >= from; i--) P.push(rows[i][j + 1]); up2.pane[d.pane] = P; if (M.far) continue; if (d.foot !== undefined) { const c = (a, b) => cell(b, a); c.frame = o.frame; leaf(M, rows[0].map((_, a) => rows.map((q) => q[a])), (a, b) => a === j && b >= d.foot && b < from, c, d, g); } windowFrame(M, d, P, wAt, o); }
  if (!M.far) { M.smooth(); const inn = rows.slice(0, L.length + 2).map((r) => r.map((v) => [Math.max(0, v[0] - 0.032), v[1] - 0.026, v[2] + (v[2] > (e.zF + e.zR) / 2 ? -0.03 : 0.03)])); M.loft(inn, (i, j) => { const p = gap(j); if (i < g0 - 1 || doorOf(i, j) || j >= (o.innerTo ?? 99) || (j < 2 && i >= g0 && i < gs && o.screen !== false)) return null; if (isG(i) && (false || (j === last && o.back !== false) || (p >= 0 && o.panes[p] === "glass"))) return null; return isG(i) ? C.pillarIn : C.liner; }, { flip: true, mirror: true }); }
  M.flat(); return up2;
}
C.pillarIn = paint(0x2b2d30, 0.85, 0, { dirt: 0, ao: 0.6 });
/** P: outline of the opening on the left side, front edge upwards, then rear edge downwards. */
function windowFrame(M, d, P, wAt, o) {
  const n = P.length, fw = o.frameW ?? 0.030, deep = 0.030, inset = (q) => { // the same outline, q further in
    const Q = P.map((v) => [v[2], v[1]]); return Q.map((v, i) => { const a = Q[(i + n - 1) % n], b = Q[(i + 1) % n], e0 = unit(v[0] - a[0], v[1] - a[1]), e1 = unit(b[0] - v[0], b[1] - v[1]), t = unit(e0[0] + e1[0], e0[1] + e1[1]), m = Math.min(2.2, 1 / Math.max(0.3, t[0] * e0[0] + t[1] * e0[1])) * q; const z = v[0] + t[1] * m * d.turn, y = v[1] - t[0] * m * d.turn; return [wAt(y), y, z]; }); };
  let area = 0; for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; area += a[2] * b[1] - b[2] * a[1]; } d.turn = area > 0 ? -1 : 1;
  const I = inset(fw), G = inset(fw + 0.008), pt = o.framePaint || C.blackGloss, body = tinted(o.frame, { dirt: 0.1, ao: 0.6 });
  for (const s of [1, -1]) {
    const X = (v, dx) => [s * (v[0] + dx), v[1], v[2]], ring = (A, xa, B, xb, c, flip) => { for (let i = 0; i < n; i++) { const k = (i + 1) % n, q = [X(A[i], xa), X(A[k], xa), X(B[k], xb), X(B[i], xb)]; if ((s > 0) !== flip) q.reverse(); M.quad(...q, c); } };
    M.on_(s > 0 ? d.left : d.right, () => {
      M.flat(); ring(P, 0, I, 0, pt, false); ring(I, 0, G, -0.011, C.rubber, false); ring(P, -deep, I, -deep, C.pillarIn, true); ring(P, 0, P, -deep, pt, true); ring(I, -0.011, I, -deep, C.pillarIn, false);
      const half = n / 2; for (const [x, f] of [[-0.011, false], [-0.016, true]]) for (let i = 0; i + 1 < half; i++) { const q = [X(G[i], x), X(G[i + 1], x), X(G[n - 2 - i], x), X(G[n - 1 - i], x)]; if ((s > 0) !== f) q.reverse(); M.quad(...q, C.glass); }
    });
    // what the leaf leaves behind: painted edge, then rubber; the foot of the opening belongs to the leaf below
    M.flat(); for (let i = 0; i < n - 1; i++) { const a = P[i], b = P[i + 1]; for (const [x0, x1, c] of [[-0.002, -0.040, body], [-0.040, -0.075, C.jambSeal]]) { const q = [X(a, x0), X(b, x0), X(b, x1), X(a, x1)]; if (s > 0) q.reverse(); M.quad(...q, c); } }
  }
}

// ---------------------------------------------------------------- fittings of a door
/** Moulded mirror on a short foot, on the leaf of the front door. x: the skin of the door there. */
export function mirrorPod(M, d, x, y, z, { w = 0.20, h = 0.15, deep = 0.13, pt = C.plastic, foot = 0.05, arm = 0.06, drop = 0.035, n = 12 } = {}) {
  both((s) => M.on_(s > 0 ? d.left : d.right, () => {
    const cx = x + arm + w / 2, put = (f, z0, e = 4, cut = 0) => { const m = M.far ? 6 : n, q = []; e = Math.min(e, 3.3); for (let k = 0; k <= m; k++) { const a = (k / m) * TAU, c = Math.cos(a), t = Math.sin(a), r = (Math.abs(c) ** e + Math.abs(t) ** e) ** (-1 / e); q.push([s * (cx + c * r * f * w / 2 + (1 - f) * -0.03), y + t * r * f * h / 2 * (c < 0 ? 1 : 0.94) + cut, z + z0]); } return q; };
    M.smooth(); const rows = M.far ? [put(1, -deep * 0.4), put(0.9, deep * 0.35), put(0.3, deep * 0.55)] : [put(0.90, -deep * 0.40), put(0.985, -deep * 0.42), put(1, -deep * 0.10), put(0.90, deep * 0.28), put(0.64, deep * 0.47), put(0.001, deep * 0.565, 2)];
    M.loft(rows, pt, { flip: s < 0 }); M.flat();
    const g = put(0.90, -deep * 0.40), b = put(0.87, -deep * 0.30); for (let k = 0; k + 1 < g.length; k++) { const q = [g[k], g[k + 1], b[k + 1], b[k]]; if (s < 0) q.reverse(); if (!M.far) M.quad(...q, C.ink); const c = [s * cx, y, b[0][2]]; if (s > 0) M.tri(c, b[k + 1], b[k], C.mirror); else M.tri(c, b[k], b[k + 1], C.mirror); }
    if (M.far) return; M.smooth(); M.tube([[s * (x - 0.03), y - h * 0.30 - drop, z - 0.005], [s * (x + arm * 0.45), y - h * 0.30 - drop * 0.6, z], [s * (x + arm + w * 0.22), y - h * 0.30, z]], 0.021, C.plastic, 7);
    // the indicator follows the front of the housing
    const e = [0.46, 0.66, 0.84, 0.965]; M.flat(); for (let k = 0; k + 1 < e.length; k++) { const P = (f, t) => { const u = f * 0.985, v = deep * (0.40 - 0.42 * f ** 3.2) + 0.004; return [s * (cx + u * w / 2 + 0.002), y + h * 0.10 + t * 0.008, z + v]; }, q = [P(e[k], -1), P(e[k + 1], -1), P(e[k + 1], 1), P(e[k], 1)]; if (s < 0) q.reverse(); M.quad(...q, C.lensTurn); }
  }));
}
/** Pull handle: a dark dish in the skin and one smooth grip across it. */
export function grip(M, face, u, v, w = 0.21, pt = C.plastic) {
  if (M.far) return; const n = 10, E = (r, k) => [u + Math.cos((k / n) * TAU) * (w * 0.42) * r, v + Math.sin((k / n) * TAU) * 0.038 * r], P = (q, l) => M.at(face, q[0], q[1], l, 1);
  M.decals(2, () => { for (let k = 0; k < n; k++) { const a = P(E(1, k), 0.002), b = P(E(1, k + 1), 0.002), c = P([u, v], 0.002); M._swing(face, [a, b, c], () => M.tri(c, a, b, C.dish)); } });
  const st = [[-0.5, 0.45, 0.004], [-0.44, 0.9, 0.018], [-0.26, 1, 0.031], [0.26, 1, 0.031], [0.44, 0.9, 0.018], [0.5, 0.45, 0.004]], h = 0.0165, rows = st.map(([a, f, l]) => [[-1, -0.006], [-0.86, l * 0.78], [-0.3, l], [0.5, l], [0.95, l * 0.72], [1, -0.006]].map(([t, q]) => P([u + a * w, v + 0.004 + t * h * f], q)));
  M.smooth(); for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < 5; j++) { const q = [rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]]; M._swing(face, q.slice(), () => M.quad(...q, pt)); } M.flat();
}
/** Closes the seam between the rolled shoulder and the glasshouse from station u1 back to u0, except where a door is. */
export function apron(M, sh, u0, u1, pt, doors = [], w = 0.08) {
  const { U, cols, nrm, N } = sh; M.flat(); for (let i = 0; i + 1 < U.length; i++) { const u = (U[i] + U[i + 1]) / 2; if (u < u0 || u > u1 || doors.some((d) => u < d.front && u > d.rear)) continue; const a = cols[i][N - 1], b = cols[i + 1][N - 1], f = (p, n) => [Math.max(0, p[0] + n[0] * w), p[1] + 0.004, p[2] + n[1] * w]; pair(M, a, b, f(b, nrm[i + 1]), f(a, nrm[i]), pt); }
}
/** Cladding under the doors with the sill the crew steps over, from arch to arch. */
export function rocker(M, sh, z1, z0, { y0, y1, out = 0.012, pt = C.plastic, under = 0.10 } = {}) {
  const n = M.far ? 1 : 3, rows = []; for (let k = 0; k <= n; k++) { const z = mix(z1, z0, k / n), x = sh.xAt(y1, z); rows.push([[x - under, y0, z], [x - 0.018, y0 + 0.006, z], [x + out, y0 + 0.045, z], [x + out, y1 - 0.022, z], [x + out * 0.3, y1 - 0.004, z], [x - 0.05, y1 - 0.004, z]]); }
  M.smooth(); M.loft(rows, pt, { flip: true, mirror: true }); M.flat(); for (const [r, f] of [[rows[0], true], [rows[n], false]]) for (let j = 1; j + 1 < r.length; j++) { const t = [r[0], r[j], r[j + 1]]; if (!f) t.reverse(); M.tri(...t, pt); M.tri(...t.map(flipX).reverse(), pt); }
}

// ---------------------------------------------------------------- inside
/** Upholstery: an outline in [z, y] drawn out across the seat, its ends rounded off. */
function pad(M, x, w, prof, pt, soft = 0.035) {
  const n = prof.length; let cz = 0, cy = 0, area = 0; for (let i = 0; i < n; i++) { const a = prof[i], b = prof[(i + 1) % n]; cz += a[0] / n; cy += a[1] / n; area += a[0] * b[1] - b[0] * a[1]; }
  const q = area > 0 ? prof : prof.slice().reverse(), row = (px, k) => [...q, q[0]].map(([z, y]) => [px, mix(cy, y, k), mix(cz, z, k)]), h = w / 2, a = row(x + h, 0.80), b = row(x - h, 0.80);
  M.round(); M.loft([a, row(x + h - soft, 1), row(x - h + soft, 1), b], pt); M.flat(); for (let i = 1; i + 1 < n; i++) { M.tri(a[0], a[i + 1], a[i], pt); M.tri(b[0], b[i], b[i + 1], pt); }
}
/** Seat for somebody whose pelvis is at hip: the cushion carries at height `cushion`, the back rest leans back by `lean`. */
function chair(M, x, hip, cushion, lean, w, { head = true, low = 0.30, tall = 0.60 } = {}) {
  const z = hip[2], c = Math.cos(lean), s = Math.sin(lean), B = (u, v) => [z - 0.115 - s * v - c * u, cushion + 0.02 + c * v - s * u]; // u behind the front of the rest, v up along it
  pad(M, x, w, [[z - 0.12, cushion - 0.13], [z + 0.25, cushion - 0.13], [z + 0.315, cushion - 0.06], [z + 0.305, cushion + 0.012], [z + 0.26, cushion + 0.034], [z - 0.02, cushion - 0.002], [z - 0.12, cushion - 0.002]], C.seatSide);
  M.box(x, (cushion - 0.13 + low) / 2, z - 0.03, w * 0.72, cushion - 0.13 - low, 0.26, C.dashLow, { skip: "yY" });
  pad(M, x, w * 0.96, [B(0, -0.06), B(-0.02, 0.10), B(-0.012, 0.30), B(0.004, tall - 0.05), B(0.035, tall), B(0.085, tall - 0.01), B(0.13, tall * 0.55), B(0.14, -0.06)], C.seatSide);
  M.decals(1, () => { const up = [0, c, -s], o = B(-0.020, tall * 0.46); M.sheet([x, o[1], o[0]], [1, 0, 0], up, w * 0.66, tall * 0.80, C.seatCloth, "seat", { crop: [0.12, 0.26, 0.88, 0.98] }); M.sheet([x, cushion + 0.024, z + 0.12], [1, 0, 0], [0, 0.10, -1], w * 0.66, 0.28, C.seatIn, "cloth"); });
  if (!head) return; pad(M, x, 0.25, [B(0.012, tall + 0.045), B(0.0, tall + 0.12), B(0.02, tall + 0.20), B(0.07, tall + 0.205), B(0.09, tall + 0.12), B(0.08, tall + 0.045)], C.seatSide, 0.03); for (const e of [0.05, -0.05]) M.tube([[x + e, B(0.05, 0)[1] + c * (tall - 0.02), B(0.05, tall - 0.02)[0]], [x + e, B(0.05, tall + 0.06)[1], B(0.05, tall + 0.06)[0]]], 0.006, C.chrome, 4);
}
/**
 * Closed cabin round the seats of S.entry: floor, sills, toe board, bulkhead, side walls, dashboard as deep as the foot of the screen, console, seats.
 * w: half width of the dashboard, fire: z of the bulkhead, dash: { z, y, h } its near edge, foot: [z, y] of the screen's foot, back: z behind the seats,
 * wall: height of the wall there (0: none), roof walls and ceiling belong to upper().
 */
export function cabin(M, S, o) {
  if (M.far) return; const D = S.entry.doors, f = D[0], r = D[1], fl = f.floor.y, xs = f.sill ? f.sill.x : [o.w, o.w], ys = f.sill ? f.sill.y : fl + 0.04, zd = f.doorway ? f.doorway.z[1] : o.fire - 0.1, ze = r ? r.doorway.z[0] : f.doorway ? f.doorway.z[0] : o.back, { dash: d, fire, back } = o, hump = o.hump ?? 0.13, lowEnd = fl + 0.24;
  const wide = (z0, y0, z1, y1, x, pt) => M.quad([-x, y0, z0], [-x, y1, z1], [x, y1, z1], [x, y0, z0], pt); // seen from behind and above
  M.flat(); wide(back, fl, fire - 0.14, fl, xs[0], C.carpet); wide(fire - 0.14, fl, fire, lowEnd, xs[0], C.carpet); wide(fire, lowEnd, fire, d.y - 0.02, o.w, C.dashLow);
  if (o.wall) { M.quad([-xs[0], fl, back], [xs[0], fl, back], [o.wallW ?? xs[0], o.wall, back], [-(o.wallW ?? xs[0]), o.wall, back], C.cabin); }
  both((s) => {
    const V = (a, b, c, e, pt) => (s > 0 ? M.quad(a, b, c, e, pt) : M.quad(e, c, b, a, pt)), X = s * xs[0], X1 = s * xs[1];
    V([X, fl, zd], [X, fl, fire], [s * o.w, d.y, fire], [s * o.w, d.y, zd], C.dashLow); // beside the feet, ahead of the door
    V([s * o.w, d.y, zd - 0.004], [s * o.w, fl, zd - 0.004], [X1, fl, zd - 0.004], [X1, d.y, zd - 0.004], C.cabin);
    if (f.sill) { if (ys > fl) V([X, fl, ze], [X, fl, zd], [X, ys, zd], [X, ys, ze], C.dashLow); else V([X, ys, zd], [X, ys, ze], [X, fl, ze], [X, fl, zd], C.dashLow); V([X, ys, ze], [X, ys, zd], [X1, ys, zd], [X1, ys, ze], C.cabin); for (const q of D) M.box(s * mix(xs[0], xs[1], 0.5), ys + 0.003, (q.sill.z[0] + q.sill.z[1]) / 2, (xs[1] - xs[0]) * 0.62, 0.006, (q.sill.z[1] - q.sill.z[0]) * 0.72, C.scuff, { skip: "y" }); }
    if (o.frontArc) { // the wheel house rises round the wheel beside the feet
      const { z: a, y: ya, r: ra, x: xw } = o.frontArc, t0 = Math.asin(clamp((ys - ya) / ra, 0, 1)), Q = [0, 1, 2, 3, 4].map((k) => { const t = mix(t0, PI2, k / 4); return [a - Math.cos(t) * ra, ya + Math.sin(t) * ra]; }); Q.push([fire, ya + ra]);
      for (let k = 0; k + 1 < Q.length; k++) { const [za, y0] = Q[k], [zb, y1] = Q[k + 1], x = za < zd ? X1 : s * (o.w - 0.06); V([s * xw, fl, za], [s * xw, fl, zb], [s * xw, y1, zb], [s * xw, y0, za], C.cabin); V([s * xw, y0, za], [s * xw, y1, zb], [x, y1, zb], [x, y0, za], C.cabin); }
    }
    if (o.wheelBox) { const [zw, yw, xw] = o.wheelBox; V([s * xw, fl, zw], [X1, fl, zw], [X1, yw, zw], [s * xw, yw, zw], C.cabin); V([s * xw, fl, back], [s * xw, fl, zw], [s * xw, yw, zw], [s * xw, yw, back], C.cabin); V([s * xw, yw, back], [s * xw, yw, zw], [X1, yw, zw], [X1, yw, back], C.cabin); }
    if (r) { const z = r.doorway.z[1]; M.box(s * (xs[1] - 0.050), (ys + o.belt) / 2, z, 0.085, o.belt - ys, o.pillar ?? 0.075, o.frame, { ch: 0.012, skip: "yY" }); for (const e of [1, -1]) M.box(s * (xs[1] - 0.060), (ys + o.belt) / 2, z + e * 0.044, 0.022, o.belt - ys, 0.018, C.jambSeal, { skip: "yY" }); M.box(s * (xs[1] - 0.006), 1.02, z + 0.012, 0.014, 0.05, 0.035, C.steel); }
  });
  // dashboard: one section from the foot of the screen over the brow and down to the knees
  const [zf, yf] = o.foot, sec = [[zf + 0.03, yf], [mix(d.z, zf, 0.55), d.y + 0.012], [d.z + 0.05, d.y + 0.006], [d.z + 0.012, d.y - 0.008], [d.z, d.y - 0.035], [d.z + 0.030, d.y - 0.11], [d.z + 0.045, d.y - d.h], [d.z + 0.12, d.y - d.h - 0.035], [fire, d.y - d.h + 0.03]], wx = (z) => mix(o.w, o.wf ?? o.w, clamp((z - d.z) / (zf - d.z), 0, 1));
  M.smooth(); M.loft([1, -1].map((s) => sec.map(([z, y]) => [s * wx(z), y, z])), (i, j) => (j < 4 ? C.dashTop : C.dashLow), { flip: true }); M.flat(); both((s) => { for (let i = 1; i + 1 < sec.length; i++) { const t = [sec[0], sec[i], sec[i + 1]].map(([z, y]) => [s * wx(z), y, z]); if (s > 0) t.reverse(); M.tri(...t, C.dashLow); } });
  const face = [sec[4], sec[6]], fy = (face[0][1] + face[1][1]) / 2, fz = (face[0][0] + face[1][0]) / 2, fh = Math.hypot(face[0][0] - face[1][0], face[0][1] - face[1][1]); M.decals(1, () => M.sheet([0, fy, fz - 0.010], [-1, 0, 0], [0, face[0][1] - face[1][1], face[0][0] - face[1][0]], o.w * 2 - 0.06, fh, C.photoIn, "dash", { crop: [0, 0.10, 1, 0.92] }));
  const hx = o.drive * f.hip[0]; pad(M, hx, 0.36, [[d.z - 0.02, d.y - 0.01], [d.z - 0.035, d.y + 0.035], [d.z + 0.02, d.y + 0.058], [d.z + 0.12, d.y + 0.045], [d.z + 0.20, d.y]], C.dashTop); M.box(-o.drive * 0.02, d.y + 0.045, d.z + 0.03, 0.25, 0.12, 0.02, C.blackGloss, { rx: -0.15, ch: 0.004 });
  // console with gear lever, pedals, steering wheel
  const zc = (d.z + f.hip[2] - 0.25) / 2; if (hump) { pad(M, 0, 0.23, [[f.hip[2] - 0.30, fl - 0.01], [d.z + 0.10, fl - 0.01], [d.z + 0.12, d.y - d.h + 0.02], [d.z + 0.03, d.y - d.h + 0.03], [d.z - 0.10, fl + 0.30], [f.hip[2] - 0.02, fl + 0.27], [f.hip[2] - 0.10, fl + 0.34], [f.hip[2] - 0.30, fl + 0.33]], C.dashLow, 0.02); M.smooth().tube([[0, fl + 0.29, zc + 0.08], [0, fl + 0.40, zc + 0.05]], 0.012, C.chrome, 5); M.cyl(0, fl + 0.42, zc + 0.045, 0.024, 0.05, "y", C.ink, 8, { ch: 0.01 }); M.flat(); }
  for (const e of [-0.10, 0.0, 0.10]) M.box(hx + e, fl + 0.12, fire - 0.16, 0.06, 0.07, 0.014, C.steel, { rx: -0.6 });
  const wy = f.hip[1] + (o.reachY ?? 0.36), wz = f.hip[2] + (o.reach ?? 0.41), tilt = o.tilt ?? 0.45, R = o.wheelR ?? 0.185, ring = [], ca = Math.cos(tilt), sa = Math.sin(tilt); for (let k = 0; k <= 18; k++) { const a = (k / 18) * TAU; ring.push([hx + Math.cos(a) * R, wy + Math.sin(a) * R * ca, wz + Math.sin(a) * R * sa]); }
  M.smooth().tube(ring, 0.0145, C.ink, 5); M.tube([[hx, wy - 0.01, wz + 0.02], [hx, wy - sa * 0.30, wz + ca * 0.26]], 0.034, C.dashLow, 7); M.lathe(hx, wy, wz + 0.004, "z", [[0.062, 0.02], [0.060, -0.012], [0, -0.022]].reverse(), 10, C.dashTop); for (const a of [0.10, Math.PI - 0.10, -PI2]) M.tube([[hx, wy, wz + 0.01], [hx + Math.cos(a) * R, wy + Math.sin(a) * R * ca, wz + Math.sin(a) * R * sa]], 0.013, C.dashTop, 4); M.flat();
  both((s) => chair(M, s * f.hip[0], f.hip, f.cushion, f.lean, o.seatW ?? 0.50, { low: fl })); if (S.entry.middle) chair(M, 0, [0, f.hip[1], f.hip[2]], f.cushion, f.lean, 0.36, { low: fl, tall: 0.50, head: false });
  if (o.crew) for (const k of [1, -1]) rider(M, k * f.hip[0], f.hip[1] - 0.06, f.hip[2] - 0.03, SUIT[o.crew], o.cap, k === o.drive, (o.reach ?? 0.41) + 0.02, (o.reachY ?? 0.36) + 0.05);
  if (r) { chair(M, 0, r.hip, r.cushion, r.lean, xs[0] * 1.72, { low: fl, head: false, tall: o.benchTall ?? 0.52 }); }
}
/** Doors from inside: arm rest, pocket, handle, window switch. */
export function lining(M, d, x, y0, y1, z0, z1) {
  if (M.far) return; both((s) => M.on_(s > 0 ? d.left : d.right, () => { M.flat(); M.decals(1, () => M.sheet([s * x, (y0 + y1) / 2, (z0 + z1) / 2], [0, 0, s], [0, 1, 0], z1 - z0, y1 - y0, C.photoIn, "card", { flip: s < 0 })); const y = mix(y0, y1, 0.60); M.box(s * (x - 0.028), y, mix(z0, z1, 0.40), 0.055, 0.045, (z1 - z0) * 0.52, C.dashTop, { skip: s > 0 ? "X" : "x", tx: 0.8 }); M.box(s * (x - 0.012), y1 - 0.02, (z0 + z1) / 2, 0.03, 0.04, z1 - z0, C.dashTop, { skip: "y" }); }));
}
/** Rubber and black print round the panes that do not open, and the wipers. up: what upper() returned. */
export function glazing(M, up, o, { wipers = [], len = 0.55, w = 0.036, missF = 1, missB = 1, cowl = null } = {}) {
  if (M.far) return; const { rows } = up, [g0, g1] = o.glass, jp = 6, last = rows[0].length - 2, half = (j, k, top = g1) => { const L = []; for (let i = g0; i <= top; i++) L.push([rows[i][j][k], rows[i][j][1]]); return L; };
  if (o.screen !== false) { const a = half(2, 0, o.screenTop); if (cowl) a[0] = [a[0][0], a[0][1] + 0.030]; paneSeal(M, "F", [...a, ...a.slice().reverse().map(([x, y]) => [-x, y])], w, { miss: missF }); }
  // the plastic trough between bonnet and screen
  if (cowl) { const f = rows[g0].slice(0, 6), [y0, dz] = cowl; M.flat(); for (let k = 0; k < 5; k++) { const A = f[k], B = f[k + 1], q = (p) => [p[0] * 1.004, y0(p[2] + dz) + 0.004, p[2] + dz], u = (p) => [p[0], p[1] + 0.026, p[2] - 0.006]; pair(M, q(A), q(B), u(B), u(A), C.plastic); } }
  if (o.back !== false) { const a = half(last, 0); paneSeal(M, "B", [...a, ...a.slice().reverse().map(([x, y]) => [-x, y])], w, { miss: missB }); }
  o.panes.forEach((p, k) => { if (p !== "glass") return; const a = half(jp + k * 2, 2), b = half(jp + k * 2 + 1, 2).reverse(); for (const [f, d] of [["L", -1], ["R", 1]]) paneSeal(M, f, [...a, ...b].map(([z, y]) => [d * z, y]), w * 0.9); });
  for (const [a, b, t] of wipers) wiper(M, a, b, len, missF, t);
}
/** Stack of lenses in a black housing for the tail of a van or lorry, looking back. */
export function tailStack(M, x, y, z, w, h, parts = [[C.bar, 0.36], [C.amberIn, 0.24], [C.bar, 0.18], [C.reverse, 0.22]]) {
  both((s) => { M.flat().box(s * x, y, z, w, h, 0.05, C.blackGloss, { ch: 0.010, skip: "Z" }); let t = y + h / 2 - 0.014; const H = h - 0.028; if (M.far) { M.box(s * x, y, z - 0.03, w - 0.02, H, 0.014, C.bar, { skip: "Z" }); return; } for (const [pt, k] of parts) { M.box(s * x, t - (H * k) / 2, z - 0.029, w - 0.024, H * k - 0.010, 0.024, tinted(pt, { rough: 0.08 }), { ch: 0.007, skip: "Z" }); t -= H * k; } });
}
/** Lamp of a lorry in its own housing: bowls at [x, y, radius, lens] from the middle of it, a strip of daylight below, a clear cover. */
export function lampBox(M, x, y, z, w, h, bowls, amber = 0.09) {
  both((s) => { M.flat().box(s * x, y, z - 0.035, w, h, 0.07, C.blackGloss, { ch: 0.014 }); if (M.far) { M.box(s * x, y, z, w * 0.8, h * 0.7, 0.01, C.drl); return; } M.box(s * (x + w / 2 - amber / 2 - 0.02), y + h * 0.10, z + 0.004, amber, h * 0.50, 0.012, C.amberIn, { skip: "z" }); M.box(s * x, y - h * 0.36, z + 0.004, w * 0.86, 0.018, 0.012, C.drl, { skip: "z" }); });
  if (M.far) return; for (const [bx, by, r, lens] of bowls) bowl(M, { p: [x + bx, y + by, z + 0.012], n: [0, 0, 1] }, r, 0.010, { lens });
  both((s) => M.sheet([s * x, y, z + 0.030], [1, 0, 0], [0, 1, 0], w * 0.95, h * 0.90, C.cover)); both((s) => { for (const e of [1, -1]) M.box(s * x, y + e * h * 0.47, z + 0.014, w * 0.97, 0.012, 0.034, C.blackGloss, { skip: "z" }); for (const e of [1, -1]) M.box(s * (x + e * w * 0.485), y, z + 0.014, 0.012, h * 0.93, 0.034, C.blackGloss, { skip: "z" }); });
}
