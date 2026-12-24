// Trees, bushes and herbs without any three.js: wood as rings along trunks and boughs, leaves as cards cut from one
// picture sheet. Every card sits on a piece of wood, and every piece of wood leads back to the trunk. The same lists feed
// the near trees, their shadows and the pictures of the far ones, so all of them agree in shape.

/**
 * Light of the sky on leaves and grass, against the hemisphere light alone. Walls and road take the picture of the sky
 * as light as well; without this, plants in the shade stand black beside them.
 */
export const SKYFILL = 2.4;
export const CARD = 16; // numbers per card
export const RING = 16; // numbers per ring of wood
/**
 * The picture sheet: [x, y, w, h] in cells of 1/8 of its side, y down; axis = where the bough runs through the picture
 * (share of the height from the top).
 */
export const CELLS = {
  sprayA: { at: [0, 0, 2, 1], axis: 0.5 }, sprayB: { at: [2, 0, 2, 1], axis: 0.5 },
  curtainA: { at: [4, 0, 2, 1], axis: 0.10 }, curtainB: { at: [6, 0, 2, 1], axis: 0.10 },
  dead: { at: [0, 1, 2, 1], axis: 0.5 }, sage: { at: [2, 1, 2, 1], axis: 1 },
  rabbit: { at: [4, 1, 2, 1], axis: 1 }, dryGrass: { at: [6, 1, 2, 1], axis: 1 },
  fern: { at: [0, 2, 2, 1], axis: 0.5 }, bramble: { at: [2, 2, 2, 1], axis: 0.5 },
  herbs: { at: [4, 2, 2, 1], axis: 1 }, meadow: { at: [6, 2, 2, 1], axis: 1 },
  pineA: { at: [0, 3, 2, 2], axis: 0.5 }, pineB: { at: [2, 3, 2, 2], axis: 0.5 },
  beechA: { at: [4, 3, 2, 2], axis: 0.5 }, beechB: { at: [6, 3, 2, 2], axis: 0.5 },
  birch: { at: [0, 5, 2, 2], axis: 0.2 }, oak: { at: [2, 5, 2, 2], axis: 0.5 },
  hazel: { at: [4, 5, 2, 2], axis: 0.5 }, juniperA: { at: [6, 5, 2, 2], axis: 0.5 },
  juniperB: { at: [0, 7, 2, 1], axis: 0.5 }, pinyon: { at: [2, 7, 2, 1], axis: 0.5 },
  lime: { at: [4, 7, 2, 1], axis: 0.5 }, hedge: { at: [6, 7, 2, 1], axis: 0.5 },
};
export const CELL_NAMES = Object.keys(CELLS);
const CELL = Object.fromEntries(CELL_NAMES.map((n, i) => [n, i]));
/** Layers of the bark picture. */
export const BARKS = ["spruce", "pine", "beech", "birch", "oak", "juniper", "pineTop", "twig", "birchFoot"];
/** Metres of bark in one picture: round the trunk and along it. */
export const BARK_WIDE = 0.9, BARK_TALL = 1.8;

const TAU = Math.PI * 2, GOLD = 2.39996;
export const seeded = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const ease = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const unit = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Collects the cards and the wood of one tree. */
class Grower {
  constructor(seed) { this.r = seeded(seed); this.cards = []; this.chains = []; this.on = null; }
  jit(k) { return (this.r() - 0.5) * 2 * k; }
  /**
   * One card, on the piece of wood number `on` or else the newest: from p along the unit vector d for len metres, its picture's height along s (unit, across d).
   * droop = metres the far end hangs lower than a straight one, flex = how much the wind moves it, 0..1.
   */
  card(cell, p, d, s, len, { droop = 0, flex = 0.5, tall = 1, flip = false, keep = 0 } = {}) {
    const c = CELLS[cell], ratio = c.at[3] / c.at[2], half = 0.5 * len * ratio * tall * (flip ? -1 : 1), shift = (c.axis - 0.5) * 2;
    // the picture hangs off its axis: move the card so that the bough itself starts at p
    const q = [p[0] + s[0] * half * shift, p[1] + s[1] * half * shift, p[2] + s[2] * half * shift];
    this.cards.push({ cell: CELL[cell], p: q, foot: p, on: this.on ?? this.chains.length - 1, a: [d[0] * len, d[1] * len, d[2] * len], b: [-s[0] * half, -s[1] * half, -s[2] * half], droop, flex, keep, area: len * len * ratio * tall });
  }
  /**
   * A trunk or a bough through the points [x, y, z, r]. bark at its thick end, top at its thin one: they blend by radius
   * between the two numbers of change. flare = how far the roots spread; trunk = first of all, never left out; from =
   * number of the piece it leaves.
   */
  wood(bark, pts, { top = bark, change = [0.05, 0.02], flare = 0, trunk = false, from = 0 } = {}) { this.chains.push({ pts, bark: BARKS.indexOf(bark), top: BARKS.indexOf(top), change, flare, trunk, from }); }
}
/** A point on a line of [x, y, z, r] at height y. */
const onTrunk = (pts, y) => { for (let i = 0; i + 1 < pts.length; i++) if (y <= pts[i + 1][1] || i + 2 === pts.length) { const a = pts[i], b = pts[i + 1], t = clamp((y - a[1]) / (b[1] - a[1])); return [a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]; } return pts[0]; };
/** The trunk of a tree of height H that is r0 thick at the breast: gently bent, swollen where the roots begin. */
const bole = (G, H, r0, { bend = 0.012, top = 0.97, flare = 1.42, taper = 1 } = {}) => {
  const a = G.r() * TAU, k = H * bend * (0.5 + G.r()), f1 = 2.2 + 1.2 * G.r(), f2 = 1.8 + 1.4 * G.r(), x = (t) => Math.cos(a) * k * Math.sin(t * f1), z = (t) => Math.sin(a) * k * Math.sin(t * f2);
  return [[-0.6, flare * 1.12], [0, flare], [0.16, 1 + (flare - 1) * 0.55], [0.4, 1 + (flare - 1) * 0.24], [0.8, 1.05], [0.10 * H, 0.97], [0.18 * H, 0.90], [0.28 * H, 0.81], [0.38 * H, 0.72], [0.48 * H, 0.63], [0.58 * H, 0.53], [0.68 * H, 0.42], [0.78 * H, 0.31], [0.88 * H, 0.19], [top * H, 0.05]]
    .filter(([y], i) => i < 5 || y > 1).map(([y, r]) => { const t = Math.max(0, y / H); return [x(t), y, z(t), r0 * (y > 1 ? r ** taper : r)]; });
};

// ------------------------------------------------------------------ branching
/**
 * A crown grows towards light: points strewn where leaves shall be pull at the nearest wood, which grows a step towards
 * them, and every point that is reached goes. pts [[x, y, z]]; tree = { X, Y, Z, up: parent of every node, free: may it branch }.
 */
function reach(G, tree, pts, { step, kill, wander = 0.12, lift = 0.05, most = 1500 }) {
  const { X, Y, Z, up, free } = tree, n = pts.length, near = new Int32Array(n), nd = new Float32Array(n).fill(1e9), gone = new Uint8Array(n), sx = new Float32Array(most + 8), sy = new Float32Array(most + 8), sz = new Float32Array(most + 8), kids = new Map(), K = kill * kill;
  const meet = (from) => { for (let i = 0; i < n; i++) { if (gone[i]) continue; const [px, py, pz] = pts[i]; for (let k = from; k < X.length; k++) { if (!free[k]) continue; const dx = px - X[k], dy = py - Y[k], dz = pz - Z[k], d = dx * dx + dy * dy + dz * dz; if (d < nd[i]) { nd[i] = d; near[i] = k; } } if (nd[i] < K) gone[i] = 1; } };
  meet(0);
  for (let pass = 0; pass < 90 && X.length < most; pass++) {
    const from = X.length, pulled = new Set(); sx.fill(0); sy.fill(0); sz.fill(0);
    for (let i = 0; i < n; i++) { if (gone[i]) continue; const k = near[i], l = Math.sqrt(nd[i]) || 1; sx[k] += (pts[i][0] - X[k]) / l; sy[k] += (pts[i][1] - Y[k]) / l; sz[k] += (pts[i][2] - Z[k]) / l; pulled.add(k); }
    for (const k of pulled) {
      const l = Math.hypot(sx[k], sy[k], sz[k]) || 1, d = unit(sx[k] / l + G.jit(wander), sy[k] / l + G.jit(wander) + lift, sz[k] / l + G.jit(wander)), had = kids.get(k); if (had?.some((e) => e[0] * d[0] + e[1] * d[1] + e[2] * d[2] > 0.90) || (had?.length ?? 0) > 2) continue;
      if (had) had.push(d); else kids.set(k, [d]); X.push(X[k] + d[0] * step); Y.push(Y[k] + d[1] * step); Z.push(Z[k] + d[2] * step); up.push(k); free.push(1); if (X.length >= most) break;
    }
    if (X.length === from) break; meet(from);
  }
}
/** Points over an egg-shaped crown, gathered in clumps with gaps between them. */
function crownPoints(G, { H, R, y0, wide = 0.45, lumps = 26, blob = 0.36, rough = 0.2, per = 18, low = 0, side = 0, flat = 0.85, squash = 1 }) {
  const cy = y0 + (H - y0) * wide, up = H - cy, down = cy - y0, pts = [], lean = G.r() * TAU;
  for (let i = 0; i < lumps; i++) {
    const h = 1 - (2 * (i + 0.5)) / lumps, a = i * GOLD + G.jit(0.4), q = Math.sqrt(1 - h * h), k = (1 - blob * 0.55) * (1 + G.jit(rough)) * (1 + side * Math.cos(a - lean)); if (low && h < -0.35 && G.r() < low) continue;
    const deep = i % 4 === 3 ? 0.5 : 1, c = [Math.cos(a) * q * R * k * deep, cy + h * (h > 0 ? up * squash : down) * k * deep, Math.sin(a) * q * R * k * deep], br = blob * R * (0.72 + 0.5 * G.r());
    for (let j = 0; j < per; j++) { const v = 2 * G.r() - 1, w = G.r() * TAU, s = Math.sqrt(1 - v * v), l = br * Math.pow(0.12 + 0.88 * G.r(), 0.45), p = [c[0] + Math.cos(w) * s * l, c[1] + v * l * flat, c[2] + Math.sin(w) * s * l]; if (p[1] > y0 * 0.55 && p[1] < H * 1.03) pts.push(p); }
  }
  return pts;
}
/**
 * Wood and leaves from a grown tree of nodes. roots: per trunk { first, last: its nodes, pts: its line, bark, flare }.
 * leaf: { thin: radius below which wood carries leaves, cover: m of every bough's end that is always covered, gap: m between
 * sprays, put(G, p, along, outward, k, end) sets the cards of one spot }.
 */
function dress(G, tree, roots, { tip = 0.007, bark, top = "twig", change = [0.06, 0.02], leaf, H, R, soft = 4 }) {
  const { X, Y, Z, up } = tree, n = X.length, load = new Float32Array(n), kids = Array.from({ length: n }, () => []), rad = new Float32Array(n), fixed = new Uint8Array(n);
  for (const t of roots) for (let i = t.first; i <= t.last; i++) fixed[i] = 1;
  for (let i = n - 1; i >= 0; i--) { if (!kids[i].length) load[i] = 1; load[i] += 0.10; if (up[i] >= 0) { load[up[i]] += load[i]; kids[up[i]].push(i); } }
  // The rule of the pipes: what leaves a fork is as thick together as what goes in; the exponent is what makes the trunk fit
  for (const t of roots) { const need = t.pts.find((p) => p[1] >= Y[t.first])?.[3] ?? t.pts[0][3], e = clamp(Math.log(Math.max(1.5, load[t.first])) / Math.log(Math.max(1.6, need / tip)), 1.5, 3); t.e = e; const go = [t.first]; while (go.length) { const i = go.pop(); rad[i] = tip * Math.pow(load[i], 1 / e); for (const k of kids[i]) if (!fixed[k] || k <= t.last) go.push(k); } }
  for (let s = 0; s < soft; s++) for (let i = 0; i < n; i++) { if (fixed[i] || !kids[i].length || up[i] < 0) continue; const k = kids[i].reduce((a, b) => (load[b] > load[a] ? b : a)), u = up[i]; X[i] += ((X[u] + X[k]) / 2 - X[i]) * 0.5; Y[i] += ((Y[u] + Y[k]) / 2 - Y[i]) * 0.5; Z[i] += ((Z[u] + Z[k]) / 2 - Z[i]) * 0.5; }
  const at = (i) => [X[i], Y[i], Z[i]], starts = [];
  for (const t of roots) {
    // The trunk keeps its own line up to the first bough, then thins with what has left it
    const line = t.pts.filter((p) => p[1] < Y[t.first] - 0.15).map((p) => p.slice()); let i = t.first;
    for (;;) { line.push([X[i], Y[i], Z[i], Math.min(line.length ? line.at(-1)[3] : 9, Math.max(rad[i], tip))]); const go = kids[i]; if (!go.length) break; const next = go.find((k) => fixed[k] && k <= t.last) ?? go.reduce((a, b) => (load[b] > load[a] ? b : a)); for (const k of go) if (k !== next) starts.push([k, i, G.chains.length]); i = next; }
    G.wood(t.bark ?? bark, line, { top, change, flare: t.flare ?? 1, trunk: true }); leaves(line, null);
  }
  while (starts.length) {
    const [first, from, parent] = starts.pop(), p0 = at(from), r1 = Math.min(rad[first], rad[from] * 0.92), q = at(first), d = unit(q[0] - p0[0], q[1] - p0[1], q[2] - p0[2]), line = [[...p0, Math.min(rad[from] * 0.9, r1 * 1.5)]]; let i = first;
    // Where a bough leaves, the wood swells into a collar
    const out = rad[from] * 1.05, far = Math.hypot(q[0] - p0[0], q[1] - p0[1], q[2] - p0[2]); if (r1 > 0.02 && out < far * 0.7) line.push([p0[0] + d[0] * out, p0[1] + d[1] * out - r1 * 0.10, p0[2] + d[2] * out, r1 * 1.28]);
    for (;;) { line.push([X[i], Y[i], Z[i], Math.min(rad[i], line.at(-1)[3])]); const go = kids[i]; if (!go.length) break; const next = go.reduce((a, b) => (load[b] > load[a] ? b : a)); for (const k of go) if (k !== next) starts.push([k, i, G.chains.length]); i = next; }
    line.at(-1)[3] = Math.min(line.at(-1)[3], tip); G.wood(bark, line, { top, change, from: parent }); leaves(line, first);
  }
  function leaves(line, bough) {
    const long = [0]; for (let i = 1; i < line.length; i++) long.push(long[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1], line[i][2] - line[i - 1][2]));
    const all = long.at(-1), a0 = G.r() * TAU, spot = (s) => { let i = 0; while (i + 2 < line.length && long[i + 1] < s) i++; const t = clamp((s - long[i]) / (long[i + 1] - long[i] || 1)), a = line[i], b = line[i + 1]; return [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], unit(b[0] - a[0], b[1] - a[1], b[2] - a[2]), a[3] + (b[3] - a[3]) * t]; };
    let k = 0; for (let s = all; s > (bough == null ? all * 0.5 : 0.12); s -= leaf.gap * (0.75 + 0.5 * G.r())) { const [p, along, r] = spot(s); if (r > leaf.thin && all - s > leaf.cover) break; const o = unit(p[0], (p[1] - H * 0.45) * (R / H), p[2]); leaf.put(G, p, along, o, a0, k++, s === all); }
  }
}
/** A trunk's own nodes, from height a to height b, one every `step`; every few of them may branch. */
function trunkNodes(tree, pts, a, b, step, every = 1, G = null) {
  const first = tree.X.length, m = Math.max(1, Math.round((b - a) / step)); for (let i = 0; i <= m; i++) { const y = a + (b - a) * i / m, q = onTrunk(pts, y); tree.X.push(q[0]); tree.Y.push(y); tree.Z.push(q[2]); tree.up.push(i ? first + i - 1 : -1); tree.free.push(i % every === 0 || i === m ? 1 : 0); }
  return { first, last: tree.X.length - 1, pts };
}
/** The strong limbs: they leave the trunk at an angle, bend and rise. Each a line of nodes from which the rest grows. */
function limb(G, tree, from, a, rise, long, { step, crook = 0.1, curl = 0.05 }) {
  let k = from, d = unit(Math.cos(a) * Math.cos(rise), Math.sin(rise), Math.sin(a) * Math.cos(rise)); tree.free[from] = 0;
  for (let s = 0, m = Math.max(1, Math.round(long / step)); s < m; s++) { d = unit(d[0] + G.jit(crook), d[1] + G.jit(crook) + curl, d[2] + G.jit(crook)); tree.X.push(tree.X[k] + d[0] * step); tree.Y.push(tree.Y[k] + d[1] * step); tree.Z.push(tree.Z[k] + d[2] * step); tree.up.push(k); tree.free.push(s * step > long * 0.3 ? 1 : 0); k = tree.X.length - 1; }
}

// ------------------------------------------------------------------ the kinds
/** Narrow conifers. form: "broken" has lost its top, "twin" two of them, "bare" grew few boughs, "dead" has no needles left. */
function spruce(G, o) {
  const { H = 24, R = 2.3, from = 0.3, r0 = 0.27, thin = 0, step = 0.42, sag = 1, edge = 0, ragged = 0, form = "" } = o, cut = form === "broken" ? 0.80 : 1, full = bole(G, H, r0, { bend: form ? 0.012 : 0.006 }), pts = cut < 1 ? [...full.filter((p) => p[1] < H * cut), onTrunk(full, H * cut)] : full, dead = form === "dead";
  G.wood("spruce", pts, { flare: 1, trunk: true });
  const y0 = from * H, side = G.r() * TAU, twin = form === "twin" ? 0.72 : 9, second = [];
  if (twin < 1) { const a = G.r() * TAU, b = onTrunk(full, twin * H); second.push([b[0], b[1] - 0.4, b[2], b[3] * 0.8]); for (let i = 1; i <= 4; i++) { const t = i / 4, w = 0.75 * Math.pow(t, 0.45); second.push([b[0] + Math.cos(a) * w, b[1] + t * H * 0.24, b[2] + Math.sin(a) * w, b[3] * 0.8 * (1 - 0.93 * t)]); } G.wood("spruce", second, {}); }
  const whorls = (line, a0, a1, wide, low) => { for (let y = a0, k = 0; y < a1 - 0.7; k++) {
    const t = (y - low) / (H - low), top = 1 - t;
    // widest a fifth of the way up the crown, then a long taper with an uneven edge
    const env = Math.min(1, 0.66 + t * 2.2) * Math.pow(Math.max(0.02, top), 0.74) * (1 + 0.06 * Math.sin(y * 1.1 + side) + 0.05 * Math.sin(y * 2.9 + side * 3) + G.jit(0.07 + ragged)) + 0.05, n = t > 0.93 ? 4 : 5, gap = ragged && G.r() < ragged * 0.5;
    const turn = k * GOLD + G.jit(0.3), c = onTrunk(line, y);
    for (let j = 0; j < n; j++) {
      const a = turn + (j / n) * TAU + G.jit(0.28), light = 1 + edge * Math.cos(a - side); if (gap || G.r() < thin || (form === "side" && Math.cos(a - side) < -0.25 && G.r() < 0.75)) continue;
      const len = Math.max(0.36, R * wide * env * light * (0.66 + 0.50 * G.r())), out = [Math.cos(a), Math.sin(a)];
      // young branches rise, old ones hang and lift their tips
      const rise = 0.42 * ease(0.55, 1, t) - 0.30 * sag * ease(0.75, 0.05, t) + G.jit(0.10), d = unit(out[0], rise, out[1]), across = [-out[1], 0, out[0]], p = [c[0], y + G.jit(0.12), c[2]];
      const droop = len * (0.10 + 0.16 * sag * (1 - t)) * (0.7 + 0.6 * G.r()), hang = 0.9 + 0.35 * G.r(), flex = 0.25 + 0.75 * clamp(len / R);
      if (dead) { if (G.r() < 0.7) G.card("dead", p, d, unit(across[0], G.jit(0.8), across[2]), len * 0.8, { droop, flex: 0.1, flip: G.r() < 0.5 }); continue; }
      G.card(G.r() < 0.6 ? "sprayA" : "sprayB", p, d, across, len * 1.02, { droop, flex, tall: 1.0 + 0.25 * G.r(), flip: G.r() < 0.5 });
      if (len > 0.42) {
        const roll = 0.55 + G.jit(0.25), up = cross(across, d), s = (q) => unit(across[0] * Math.sin(q) + up[0] * Math.cos(q), across[1] * Math.sin(q) + up[1] * Math.cos(q), across[2] * Math.sin(q) + up[2] * Math.cos(q));
        G.card(G.r() < 0.5 ? "curtainA" : "curtainB", p, d, s(roll), len, { droop, flex, tall: hang });
        if (t < 0.8) G.card(G.r() < 0.5 ? "curtainA" : "curtainB", [p[0], p[1] - 0.05, p[2]], d, s(-roll), len * (0.86 + 0.14 * G.r()), { droop, flex, tall: hang });
      }
    }
    y += step * (H / 24) ** 0.5 * (0.62 + 0.55 * top) * (0.75 + 0.5 * G.r());
  } };
  G.on = 0; whorls(pts, y0, H * (cut < 1 ? cut + 0.02 : 1), 1, y0); if (second.length) { G.on = 1; whorls(second, twin * H + 0.8, twin * H + H * 0.24, 0.85, y0); }
  // The leader: the thin tip that stands against the sky
  if (cut === 1 && !dead) for (const line of second.length ? [pts, second] : [pts]) { const top = line.at(-1)[1], tip = onTrunk(line, top - 0.6), a = G.r() * TAU; G.on = line === pts ? 0 : 1; for (let i = 0; i < 3; i++) { const b = a + (i / 3) * Math.PI; G.card("sprayB", [tip[0], tip[1] - 0.05, tip[2]], unit(G.jit(0.03), 1, G.jit(0.03)), [Math.cos(b), 0, Math.sin(b)], 1.2, { flex: 0.5, tall: 0.46, keep: 1 }); } }
  // Dead lower branches of a tree that grew up among others
  G.on = 0;
  for (let y = 1.7; y < y0 + 0.6; y += 0.42 + 0.5 * G.r()) { const b = G.r() * TAU, c = onTrunk(pts, y), l = 0.5 + 1.1 * G.r() * (0.4 + 0.6 * y / Math.max(1, y0)); G.card("dead", [c[0], y, c[2]], unit(Math.cos(b), -0.10 - 0.3 * G.r(), Math.sin(b)), unit(-Math.sin(b), 0.6 * (G.r() - 0.5), Math.cos(b)), l, { droop: 0.1 * l, flex: 0.1, tall: 1 }); }
  return { H: H * (cut < 1 ? 0.86 : 1), R };
}

/** Pines: a long bare trunk, crooked limbs, needles in flat clouds at their ends. */
function pine(G, o) {
  const { H = 21, R = 3.0, from = 0.58, r0 = 0.24, limbs = 9, cell = ["pineA", "pineB"], size = 1.0, lumps = 22, per = 11, lean = 0.02, bark = "pine", top = "pineTop", wide = 0.62, gap = 0.28, stubs = 6, blob = 0.36 } = o, pts = bole(G, H, r0, { bend: 0.016 + lean, top: 0.95, flare: 1.22 }), y0 = from * H, tree = { X: [], Y: [], Z: [], up: [], free: [] };
  const t = { ...trunkNodes(tree, pts, y0 * 0.92, H * 0.93, 0.5, 3), flare: 0.35 }, a0 = G.r() * TAU;
  for (let i = 0; i < limbs; i++) { const u = (i + 0.4 * G.r()) / limbs, y = y0 * 0.94 + (H * 0.88 - y0) * u, k = t.first + Math.round(clamp((y - y0 * 0.92) / (H * 0.93 - y0 * 0.92)) * (t.last - t.first)); limb(G, tree, k, a0 + i * GOLD + G.jit(0.4), 0.05 + 0.75 * u + G.jit(0.2), R * (0.62 - 0.30 * u) * (0.7 + 0.5 * G.r()), { step: 0.42, crook: 0.26, curl: 0.07 }); }
  reach(G, tree, crownPoints(G, { H, R, y0, wide, lumps, per, blob, rough: 0.34, flat: 0.45, low: 0.4 }), { step: 0.42, kill: 0.55, wander: 0.28, lift: 0.06 });
  // Needles stand in brushes at the ends: two crossing pictures each, bent upwards
  const put = (g, p, along, out, a, k, end) => { const b = a + k * GOLD, d = end ? unit(along[0], along[1] + 0.35, along[2]) : unit(along[0] * 0.6 + Math.cos(b) * 0.75, along[1] * 0.5 + 0.38 + g.jit(0.2), along[2] * 0.6 + Math.sin(b) * 0.75), q = g.r() * Math.PI, s0 = unit(...cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), s1 = cross(s0, d), len = size * (end ? 1.05 : 0.7 + 0.35 * g.r()); for (const w of end ? [0.35, 1.9] : [q]) g.card(cell[Math.floor(g.r() * cell.length)], p, d, [s0[0] * Math.cos(w) + s1[0] * Math.sin(w), s0[1] * Math.cos(w) + s1[1] * Math.sin(w), s0[2] * Math.cos(w) + s1[2] * Math.sin(w)], len, { droop: 0.03, flex: 0.5 + 0.3 * g.r(), flip: g.r() < 0.5, keep: 0 }); };
  dress(G, tree, [t], { tip: 0.010, bark, top, change: [r0 * 0.86, r0 * 0.60], leaf: { thin: 0.019, cover: 0.55, gap, put }, H, R });
  G.on = 0;
  for (let i = 0; i < stubs; i++) { const y = y0 * (0.45 + 0.5 * G.r()), b = G.r() * TAU, c = onTrunk(pts, y), l = 0.4 + 0.9 * G.r(); G.card("dead", [c[0], y, c[2]], unit(Math.cos(b), 0.1, Math.sin(b)), unit(-Math.sin(b), G.jit(0.5), Math.cos(b)), l, { flex: 0.1 }); }
  return { H, R };
}

/**
 * Broad crowns: strong limbs leave the trunk, part again and again and carry leaves at their ends. manner of the leaves:
 * "plate" flat sprays that take the light (beech, hazel, lime), "tuft" to all sides (oak), "veil" hanging (birch),
 * "scale" stringy and dense (juniper).
 */
function broad(G, o) {
  const { H = 17, R = 4.4, from = 0.22, r0 = 0.27, limbs = 8, lumps = 26, per = 18, blob = 0.36, rough = 0.2, size = 1.2, gap = 0.30, cells = ["beechA", "beechB"], bark = "beech", top = "twig", change = [0.045, 0.018], wide = 0.45, bend = 0.018, stems = 1, low = 0, side = 0, manner = "plate", rise = 0.85, crook = 0.14, step = 0.42, kill = 0.62, leader = 0.92, thin = 0.017, cover = 1.3, tip = 0.007, flare = 1, foot = null, dead = 0, squash = 1, spread = 0.10, pair = 0.55 } = o;
  const y0 = from * H, tree = { X: [], Y: [], Z: [], up: [], free: [] }, roots = [], a0 = G.r() * TAU;
  for (let m = 0; m < stems; m++) {
    const b = a0 + (m / stems) * TAU + G.jit(0.5), k = stems > 1 ? 1 : 0, high = k ? 0.55 + 0.35 * G.r() : leader, pts = bole(G, H, r0 * (k ? 0.95 - 0.5 * (m / stems) : 1), { bend, top: 0.98, flare: k ? 1.25 : 1.42, taper: leader < 0.8 && !k ? 1.3 : 1 }).map(([x, y, z, r]) => { const w = k * (spread + 0.62 * R * Math.pow(Math.max(0, y) / H, 0.8)); return [x + Math.cos(b) * w, y, z + Math.sin(b) * w, r]; });
    const t = { ...trunkNodes(tree, pts, Math.max(0.25, y0 * 0.9), H * high, step, 2), bark: foot, flare: k ? 0.4 : flare }; roots.push(t);
    for (let i = 0, n = Math.max(1, Math.round(limbs / stems)); i < n; i++) { const u = (i + 0.5 * G.r()) / n, node = t.first + Math.round(clamp(u * 0.86) * (t.last - t.first)); limb(G, tree, node, b + i * GOLD + G.jit(0.4), rise * (0.55 + 0.62 * u) + G.jit(0.15), R * (0.70 - 0.38 * u) * (0.75 + 0.45 * G.r()), { step, crook, curl: 0.05 }); }
  }
  reach(G, tree, crownPoints(G, { H, R, y0, wide, lumps, per, blob, rough, low, side, squash }), { step, kill, wander: crook * 1.2, lift: manner === "veil" ? 0.12 : 0.04, most: 1300 });
  const put = (g, p, along, out, a, k, end) => {
    const len = size * (0.72 + 0.5 * g.r()) * (end ? 1.05 : 1), cell = cells[Math.floor(g.r() * cells.length)], b = a + k * (manner === "plate" ? Math.PI : GOLD) + g.jit(0.5);
    if (dead && g.r() < dead) { g.card("dead", p, unit(along[0] + g.jit(0.6), along[1] + g.jit(0.6), along[2] + g.jit(0.6)), unit(-along[2], g.jit(0.8), along[0]), len * 1.1, { flex: 0.1 }); return; }
    const s0 = unit(...cross(along, Math.abs(along[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0])), s1 = cross(s0, along), side2 = [s0[0] * Math.cos(b) + s1[0] * Math.sin(b), s0[1] * Math.cos(b) + s1[1] * Math.sin(b), s0[2] * Math.cos(b) + s1[2] * Math.sin(b)];
    if (manner === "veil") { const d = unit(along[0] * 0.5 + side2[0] * 0.7 + out[0] * 0.4, 0.10 + g.jit(0.15), along[2] * 0.5 + side2[2] * 0.7 + out[2] * 0.4); g.card(cell, p, d, unit(g.jit(0.25), 1, g.jit(0.25)), len, { droop: 0.10 * len, flex: 0.7 + 0.3 * g.r(), tall: 0.9 + 0.4 * g.r() }); return; }
    const d = end ? unit(along[0] + g.jit(0.2), along[1] + g.jit(0.2), along[2] + g.jit(0.2)) : unit(along[0] * 0.55 + side2[0] * 0.8 + out[0] * 0.25, along[1] * 0.55 + side2[1] * (manner === "plate" ? 0.35 : 0.8) + 0.08, along[2] * 0.55 + side2[2] * 0.8 + out[2] * 0.25);
    const face = manner === "plate" ? unit(out[0] * 0.75 + g.jit(0.5), 0.80 + g.jit(0.45), out[2] * 0.75 + g.jit(0.5)) : unit(out[0] + g.jit(0.9), out[1] + 0.35 + g.jit(0.9), out[2] + g.jit(0.9)), s = unit(...cross(face, d));
    g.card(cell, p, d, s, len, { droop: (0.10 + 0.10 * g.r()) * len, flex: 0.45 + 0.4 * g.r(), flip: g.r() < 0.5 });
    if (!end && g.r() < pair) { const e = unit(along[0] * 0.6 - side2[0] * 0.8 + out[0] * 0.3, along[1] * 0.6 - side2[1] * (manner === "plate" ? 0.35 : 0.8) + 0.12, along[2] * 0.6 - side2[2] * 0.8 + out[2] * 0.3), f = unit(face[0] + g.jit(0.5), face[1] + g.jit(0.5), face[2] + g.jit(0.5)); g.card(cells[Math.floor(g.r() * cells.length)], p, e, unit(...cross(f, e)), len * (0.75 + 0.3 * g.r()), { droop: 0.14 * len, flex: 0.45 + 0.4 * g.r(), flip: g.r() < 0.5 }); }
    if (end && manner !== "scale") { const e = cross(d, s); g.card(cells[Math.floor(g.r() * cells.length)], p, unit(d[0] + g.jit(0.3), d[1] + g.jit(0.3), d[2] + g.jit(0.3)), unit(e[0] * 0.8 + s[0] * 0.6, e[1] * 0.8 + s[1] * 0.6, e[2] * 0.8 + s[2] * 0.6), len * 0.9, { droop: 0.12 * len, flex: 0.6 }); }
  };
  dress(G, tree, roots, { tip, bark, top, change, leaf: { thin, cover, gap, put }, H, R });
  return { H, R };
}

/** Low plants: a handful of cards that stand or lean around one foot. */
function herb(G, { cells, n = 7, size = 1, lean = 0.35, spread = 0.2, flex = 0.6, arch = 0, H = 0.7 }) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * (arch ? 2 : 1) + G.jit(0.4), o = [Math.cos(a), Math.sin(a)], c = cells[i % cells.length], w = CELLS[c], len = size * (0.75 + 0.5 * G.r());
    if (arch) { const d = unit(o[0], arch + G.jit(0.2), o[1]); G.card(c, [o[0] * 0.05, 0, o[1] * 0.05], d, unit(-o[1], G.jit(0.3), o[0]), len, { droop: 0.34 * len * arch, flex }); } else { const x = G.jit(spread), z = G.jit(spread); G.card(c, [x - o[0] * len * 0.5, -0.04, z - o[1] * len * 0.5], [o[0], 0, o[1]], unit(-o[1] * lean * G.jit(1), 1, o[0] * lean * G.jit(1)), len, { flex, tall: (w.at[2] / w.at[3]) * (H / size) * (0.8 + 0.4 * G.r()) }); }
  }
  return { H, R: size * 0.6, herb: true };
}
/** A heap of brushwood on the floor of a wood. */
function brush(G, { n = 9, wide = 0.5 }) {
  for (let i = 0; i < n; i++) { const a = G.r() * TAU, x = G.jit(wide), z = G.jit(0.5), d = unit(Math.cos(a), 0.10 + 0.3 * G.r(), Math.sin(a)); G.card("dead", [x - d[0] * 0.5, 0.05, z - d[2] * 0.5], d, unit(-d[2], 0.35 + G.jit(0.5), d[0]), 0.9 + 0.8 * G.r(), { droop: 0.12, flex: 0.05 }); }
  return { H: 1, R: 0.8, herb: true };
}

/**
 * tone: [hue, brightness] of a whole kind against its pictures. A crown is darker and greener than the single leaf: the
 * numbers put sunlit crowns, measured against the asphalt, where they are in photographs.
 *
 * The individuals of every kind. H and R: metres of height and of crown radius as grown; use: for what the planting code may
 * pick it (stand = inside a wood, edge = at its rim or alone, young = under or beside others); odds: how often against 4.
 */
const JUNIPER = { cells: ["juniperA", "juniperB", "juniperA"], bark: "juniper", top: "juniper", change: [0.03, 0.01], manner: "scale", foot: null, step: 0.20, kill: 0.27, crook: 0.42, rise: 0.75, gap: 0.15, thin: 0.013, cover: 0.42, tip: 0.006, size: 0.58, flare: 0.8, squash: 0.9 };
const PINYON = { cells: ["pineA", "pineA", "pineB"], bark: "spruce", top: "twig", change: [0.03, 0.012], manner: "scale", step: 0.24, kill: 0.32, crook: 0.34, rise: 0.5, gap: 0.085, thin: 0.016, cover: 0.6, tip: 0.006, size: 0.40, flare: 0.5, pair: 0.95 };
export const KINDS = {
  spruce: { grow: spruce, tone: [-0.4, 0.95], list: [
    { seed: 101, use: "stand", H: 26, R: 2.9, from: 0.34, r0: 0.265 }, { seed: 211, use: "stand", H: 25, R: 2.5, from: 0.44, r0: 0.255, thin: 0.05, sag: 1.2 },
    { seed: 307, use: "stand", H: 27, R: 3.0, from: 0.28, r0: 0.27, ragged: 0.13 }, { seed: 317, use: "stand", H: 21, R: 2.3, from: 0.38, r0: 0.22, thin: 0.08, ragged: 0.18, form: "side" },
    { seed: 331, use: "stand", H: 25, R: 2.6, from: 0.38, r0: 0.26, thin: 0.06, form: "broken", odds: 1 }, { seed: 347, use: "stand", H: 23, R: 2.2, from: 0.34, r0: 0.24, thin: 0.42, ragged: 0.25, form: "bare", odds: 1 },
    { seed: 359, use: "stand", H: 20, R: 1.7, from: 0.22, r0: 0.21, thin: 0.25, form: "dead", odds: 0.5 },
    { seed: 401, use: "edge", H: 23, R: 3.5, from: 0.05, r0: 0.265, edge: 0.10, step: 0.47 }, { seed: 509, use: "edge", H: 24, R: 3.3, from: 0.08, r0: 0.27, edge: 0.22, step: 0.46, ragged: 0.08 },
    { seed: 521, use: "edge", H: 21, R: 3.0, from: 0.07, r0: 0.25, edge: 0.15, ragged: 0.13, form: "twin", odds: 2 }, { seed: 547, use: "edge", H: 25, R: 2.9, from: 0.12, r0: 0.27, thin: 0.05, form: "side", ragged: 0.11, odds: 3 },
    { seed: 613, use: "young", H: 8, R: 1.6, from: 0.03, r0: 0.09, sag: 0.4, step: 0.42 }, { seed: 631, use: "young", H: 5, R: 1.35, from: 0.02, r0: 0.06, sag: 0.3, step: 0.38, ragged: 0.12 }] },
  pine: { grow: pine, tone: [-1.2, 0.84], list: [{ seed: 701, use: "stand", H: 22, from: 0.64, R: 2.7, limbs: 7, lumps: 17 }, { seed: 809, use: "stand", H: 21, from: 0.56, R: 3.1, lean: 0.02, limbs: 9, lumps: 20 }, { seed: 907, use: "edge", H: 17, from: 0.34, R: 3.9, limbs: 11, lumps: 27, per: 11 }, { seed: 937, use: "stand", H: 19, from: 0.50, R: 2.6, lean: 0.035, limbs: 8, lumps: 18 }] },
  beech: { grow: broad, tone: [-0.9, 0.64], list: [
    { seed: 1103, use: "stand", H: 22, R: 3.6, from: 0.40, lumps: 24, per: 20, limbs: 8, size: 1.35, rise: 1.05 }, { seed: 1117, use: "stand", H: 20, R: 3.2, from: 0.34, lumps: 22, per: 20, limbs: 7, size: 1.3, rise: 1.0, rough: 0.3, bend: 0.03, leader: 0.75 },
    { seed: 1201, use: "edge", H: 18, R: 4.8, from: 0.14, lumps: 38, per: 20, r0: 0.28, limbs: 10, size: 1.46 }, { seed: 1301, use: "edge", H: 16, R: 4.4, from: 0.18, lumps: 29, per: 22, rough: 0.22, r0: 0.25, limbs: 9, size: 1.38, leader: 0.6, side: 0.12 },
    { seed: 1319, use: "edge", H: 20, R: 4.2, from: 0.22, lumps: 32, per: 20, rough: 0.22, r0: 0.28, limbs: 9, size: 1.4, leader: 0.8, wide: 0.52, blob: 0.40 }, { seed: 1409, use: "young", H: 7, R: 2.2, from: 0.06, lumps: 15, per: 14, r0: 0.075, size: 0.95, blob: 0.46, limbs: 7, step: 0.34, kill: 0.5, cover: 1.0 }] },
  birch: { grow: broad, tone: [-0.6, 0.70], list: [
    { seed: 1511, use: "edge", H: 17, R: 2.9, from: 0.22, lumps: 26, per: 13, cells: ["birch"], bark: "birch", foot: "birchFoot", top: "twig", change: [0.030, 0.012], manner: "veil", size: 1.3, r0: 0.17, wide: 0.40, limbs: 12, rise: 0.95, bend: 0.03, gap: 0.34, thin: 0.013, cover: 1.6 },
    { seed: 1523, use: "edge", H: 15, R: 3.2, from: 0.26, lumps: 24, per: 13, cells: ["birch"], bark: "birch", foot: "birchFoot", top: "twig", change: [0.030, 0.012], manner: "veil", size: 1.35, r0: 0.17, wide: 0.45, limbs: 10, rise: 0.8, bend: 0.045, gap: 0.34, thin: 0.013, cover: 1.6, side: 0.18, rough: 0.3 },
    { seed: 1607, use: "stand", H: 19, R: 2.3, from: 0.44, lumps: 21, per: 12, cells: ["birch"], bark: "birch", foot: "birchFoot", top: "twig", change: [0.030, 0.012], manner: "veil", size: 1.3, r0: 0.16, wide: 0.45, limbs: 9, rise: 0.95, bend: 0.03, gap: 0.34, thin: 0.013, cover: 1.6 }] },
  oak: { grow: broad, tone: [-0.7, 0.72], list: [
    { seed: 1709, use: "edge", H: 15, R: 5.6, from: 0.16, lumps: 30, per: 22, size: 1.42, cells: ["oak"], bark: "oak", r0: 0.33, rough: 0.24, limbs: 9, blob: 0.36, bend: 0.04, wide: 0.42, manner: "tuft", crook: 0.30, rise: 0.55, leader: 0.55 },
    { seed: 1723, use: "edge", H: 17, R: 4.9, from: 0.20, lumps: 28, per: 22, size: 1.4, cells: ["oak"], bark: "oak", r0: 0.32, rough: 0.28, limbs: 9, blob: 0.38, bend: 0.03, wide: 0.46, manner: "tuft", crook: 0.28, rise: 0.7, leader: 0.7, side: 0.12 },
    { seed: 1801, use: "stand", H: 19, R: 4.1, from: 0.38, lumps: 24, per: 20, size: 1.35, cells: ["oak"], bark: "oak", r0: 0.30, rough: 0.3, limbs: 8, blob: 0.38, bend: 0.03, manner: "tuft", crook: 0.26, rise: 0.85 }] },
  town: { grow: broad, tone: [-0.9, 0.66], list: [
    { seed: 1901, use: "edge", H: 11, R: 3.1, from: 0.27, lumps: 24, per: 18, cells: ["lime"], r0: 0.17, size: 1.35, rough: 0.12, blob: 0.42, bend: 0.008, limbs: 8, rise: 0.95, step: 0.36, kill: 0.5, gap: 0.26, flare: 0.5 },
    { seed: 1913, use: "edge", H: 10, R: 2.8, from: 0.28, lumps: 21, per: 18, cells: ["lime"], r0: 0.16, size: 1.3, rough: 0.2, blob: 0.42, bend: 0.014, limbs: 7, rise: 0.8, step: 0.36, kill: 0.5, gap: 0.26, flare: 0.5, side: 0.10 },
    { seed: 1997, use: "stand", H: 9.5, R: 2.4, from: 0.30, lumps: 19, per: 17, cells: ["lime"], r0: 0.15, size: 1.25, rough: 0.14, blob: 0.44, bend: 0.008, limbs: 7, rise: 1.0, step: 0.34, kill: 0.48, gap: 0.26, flare: 0.5 }] },
  bush: { grow: broad, tone: [-0.7, 0.62], list: [
    { seed: 2003, use: "edge", H: 3.4, R: 1.8, from: 0.04, lumps: 13, per: 9, cells: ["hazel"], bark: "twig", stems: 5, r0: 0.045, size: 0.84, pair: 0.9, blob: 0.5, rough: 0.32, wide: 0.5, step: 0.26, kill: 0.36, gap: 0.26, limbs: 5, flare: 0, cover: 0.9 },
    { seed: 2111, use: "stand", H: 2.4, R: 1.7, from: 0.04, lumps: 12, per: 9, cells: ["hedge", "hedge", "hazel"], bark: "twig", stems: 5, r0: 0.035, size: 0.8, pair: 1, blob: 0.5, rough: 0.35, wide: 0.5, step: 0.24, kill: 0.34, gap: 0.24, limbs: 5, flare: 0, cover: 0.9 },
    { seed: 2131, use: "edge", H: 2.9, R: 2.2, from: 0.04, lumps: 14, per: 9, cells: ["hedge"], bark: "twig", stems: 6, r0: 0.04, size: 0.86, pair: 1, blob: 0.46, rough: 0.4, wide: 0.44, step: 0.26, kill: 0.36, gap: 0.24, limbs: 6, flare: 0, cover: 0.9, side: 0.15 }] },
  juniper: { grow: broad, tone: [0, 0.95], list: [
    { ...JUNIPER, seed: 2203, use: "edge", H: 4.2, R: 2.2, from: 0.12, lumps: 19, per: 11, stems: 3, r0: 0.21, blob: 0.34, rough: 0.40, bend: 0.10, limbs: 9, wide: 0.45, spread: 0.16 },
    { ...JUNIPER, seed: 2309, use: "stand", H: 4.9, R: 1.7, from: 0.18, lumps: 18, per: 11, stems: 1, r0: 0.21, blob: 0.36, rough: 0.34, bend: 0.11, limbs: 8, wide: 0.42, leader: 0.7 },
    { ...JUNIPER, seed: 2411, use: "edge", H: 2.6, R: 2.4, from: 0.10, lumps: 17, per: 11, stems: 4, r0: 0.17, blob: 0.32, rough: 0.48, bend: 0.08, limbs: 9, wide: 0.5, spread: 0.22, side: 0.2 },
    { ...JUNIPER, seed: 2423, use: "edge", H: 4.4, R: 2.1, from: 0.24, lumps: 12, per: 9, stems: 2, r0: 0.22, blob: 0.33, rough: 0.55, bend: 0.14, limbs: 9, wide: 0.5, spread: 0.14, side: 0.3, dead: 0.34, odds: 2 },
    { ...JUNIPER, seed: 2437, use: "young", H: 2.0, R: 0.8, from: 0.04, lumps: 12, per: 8, stems: 1, r0: 0.06, blob: 0.44, rough: 0.2, bend: 0.03, limbs: 6, wide: 0.36, size: 0.44, step: 0.15, kill: 0.2, rise: 1.0, flare: 0 },
    { ...JUNIPER, seed: 2447, use: "stand", H: 3.6, R: 2.6, from: 0.20, lumps: 18, per: 10, stems: 1, r0: 0.24, blob: 0.33, rough: 0.5, bend: 0.20, limbs: 9, wide: 0.55, leader: 0.55, side: 0.28, dead: 0.10 }] },
  pinyon: { grow: broad, tone: [-0.2, 0.92], list: [
    { ...PINYON, seed: 2503, use: "edge", H: 5.2, R: 2.0, from: 0.14, lumps: 21, per: 9, r0: 0.17, blob: 0.38, rough: 0.28, bend: 0.05, wide: 0.36, limbs: 10 },
    { ...PINYON, seed: 2609, use: "stand", H: 6.0, R: 1.9, from: 0.24, lumps: 20, per: 9, r0: 0.16, blob: 0.38, rough: 0.34, bend: 0.07, wide: 0.42, limbs: 9, side: 0.15 }] },
};
export const HERBS = {
  fern: { grow: herb, tone: [-0.2, 0.50], list: [{ seed: 31, cells: ["fern"], n: 9, size: 0.95, arch: 1.0, H: 0.7 }] },
  bramble: { grow: herb, tone: [-0.6, 0.70], list: [{ seed: 37, cells: ["bramble"], n: 10, size: 1.15, arch: 0.75, H: 0.7 }] },
  herbs: { grow: herb, tone: [0, 0.78], list: [{ seed: 41, cells: ["herbs"], n: 4, size: 1.5, H: 0.85, spread: 0.3 }] },
  meadow: { grow: herb, list: [{ seed: 43, cells: ["meadow"], n: 4, size: 1.2, H: 0.62, spread: 0.25 }] },
  sage: { grow: herb, list: [{ seed: 47, cells: ["sage"], n: 5, size: 1.25, H: 0.75, spread: 0.12, flex: 0.3 }, { seed: 53, cells: ["rabbit"], n: 5, size: 1.2, H: 0.65, spread: 0.12, flex: 0.35 }] },
  brush: { grow: brush, list: [{ seed: 71, n: 9 }, { seed: 73, n: 6, wide: 0.9 }] },
  dryGrass: { grow: herb, list: [{ seed: 59, cells: ["dryGrass"], n: 4, size: 0.75, H: 0.42, spread: 0.12 }] },
};

// ------------------------------------------------------------------ light inside the crown
const DIRS = (() => { const l = []; for (let i = 0; i < 18; i++) { const h = 1 - (1.55 * (i + 0.5)) / 18, a = i * GOLD, q = Math.sqrt(1 - h * h); l.push([Math.cos(a) * q, h, Math.sin(a) * q, 0.55 + 0.45 * h]); } return l; })();
/** For every card end: the share of the sky it still sees through the others, and the direction most light comes from. */
function shade(cards, H, R) {
  const NX = 14, NY = 28, bx = R * 1.35, x0 = -bx, cw = (2 * bx) / NX, ch = (H + 1) / NY, vol = new Float32Array(NX * NX * NY), at = (x, y, z) => { const i = Math.floor((x - x0) / cw), j = Math.floor(y / ch), k = Math.floor((z - x0) / cw); return i < 0 || j < 0 || k < 0 || i >= NX || k >= NX || j >= NY ? -1 : (j * NX + k) * NX + i; };
  const point = (c, u) => [c.p[0] + c.a[0] * u, c.p[1] + c.a[1] * u - c.droop * u * u, c.p[2] + c.a[2] * u];
  for (const c of cards) for (const u of [0.25, 0.55, 0.85]) { const i = at(...point(c, u)); if (i >= 0) vol[i] += (c.area * 0.42) / 3 / (cw * cw * ch); }
  const step = Math.min(cw, ch) * 0.9, far = Math.ceil((R * 2.2) / step);
  return (p) => {
    let sum = 0, all = 0, nx = 0, ny = 0, nz = 0;
    for (const [dx, dy, dz, w] of DIRS) { let deep = 0; for (let s = 1; s <= far; s++) { const i = at(p[0] + dx * step * s, p[1] + dy * step * s, p[2] + dz * step * s); if (i < 0) break; deep += vol[i] * step; } const open = Math.exp(-0.62 * deep) * w; sum += open; all += w; nx += dx * open; ny += dy * open; nz += dz * open; }
    return { open: sum / all, n: unit(nx, ny + 0.12 * all / 18, nz) };
  };
}

export const NEAR_CARDS = 1280, LOW_CARDS = 16, RINGS = 640;
/** A tree in the middle distance: at most so many cards, and so many rings of wood that carry all of them. */
export const MID_CARDS = 560, MID_RINGS = 300;
const ROUNDS = 66; // so many rings can be tubes: they go to the thickest wood
/** The points of a line that the eye sees: bends, not every step. */
const plain = (c) => { const line = [c.pts[0]]; for (let i = 1; i + 1 < c.pts.length; i++) { const a = line.at(-1), b = c.pts[i], d = c.pts[i + 1], u = unit(b[0] - a[0], b[1] - a[1], b[2] - a[2]), v = unit(d[0] - b[0], d[1] - b[1], d[2] - b[2]), turn = 1 - (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]), long = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); if (turn * long > (c.trunk ? 0.006 : 0.016 + b[3] * 0.05) || long > (c.trunk ? 1.3 : 1.8) || (b[1] < 0.9 && c.trunk) || Math.abs(a[3] / Math.max(1e-3, b[3]) - 1) > 0.5) line.push(b); } line.push(c.pts.at(-1)); return line; };
/**
 * Which wood comes first: trunks, the thick limbs, then always the bough whose leaves are farthest from all leaves so far,
 * with everything that leads to it. So any share of the list is a whole tree with an even crown.
 */
function orderOf(G, lines) {
  const n = G.chains.length, order = [], taken = new Uint8Array(n), heart = G.chains.map(() => [0, 0, 0, 0]), far = new Float32Array(n).fill(1e9); let rings = 0;
  for (const c of G.cards) { const h = heart[c.on]; h[0] += c.foot[0] + c.a[0] * 0.5; h[1] += c.foot[1] + c.a[1] * 0.5 - c.droop * 0.25; h[2] += c.foot[2] + c.a[2] * 0.5; h[3]++; }
  for (const h of heart) if (h[3]) for (let k = 0; k < 3; k++) h[k] /= h[3];
  const take = (i) => { if (taken[i]) return; taken[i] = 1; if (!G.chains[i].trunk) take(G.chains[i].from); order.push(i); rings += lines[i].length; if (heart[i][3]) for (let k = 0; k < n; k++) far[k] = Math.min(far[k], Math.hypot(heart[k][0] - heart[i][0], heart[k][1] - heart[i][1], heart[k][2] - heart[i][2])); };
  G.chains.forEach((c, i) => { if (c.trunk) take(i); });
  for (const [i] of G.chains.map((c, i) => [i, c.pts[0][3]]).sort((a, b) => b[1] - a[1])) { if (rings > ROUNDS) break; take(i); }
  for (;;) { let best = -1, most = -1; for (let i = 0; i < n; i++) if (!taken[i]) { const v = heart[i][3] ? far[i] * heart[i][3] ** 0.3 : 0; if (v > most) { most = v; best = i; } } if (best < 0) break; take(best); }
  return order;
}
/** The wood as rings in that order. Returns the cards whose bough found room, each with its foot on the drawn wood and the number of the ring where that ends. */
function ringsOf(G, light) {
  if (!G.chains.length) return { data: new Float32Array(0), n: 0, cards: G.cards };
  const r = seeded(577), lines = G.chains.map(plain), order = orderOf(G, lines), out = [], ends = new Int32Array(G.chains.length);
  for (const at of order) {
    const c = G.chains[at], line = lines[at];
    if (out.length + line.length > RINGS) { if (!c.trunk) continue; line.length = Math.max(2, RINGS - out.length); }
    if (!c.trunk && !ends[c.from]) continue;
    const first = line[0], last = line.at(-1), axis = unit(last[0] - first[0], last[1] - first[1], last[2] - first[2]), side = unit(...cross(axis, Math.abs(axis[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0])), wide = Math.max(1, Math.min(6, Math.round((TAU * line[Math.min(line.length - 1, c.trunk ? 4 : 0)][3]) / BARK_WIDE))); let v = r();
    line.forEach((p, i) => {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], t = unit(b[0] - a[0], b[1] - a[1], b[2] - a[2]); if (i) v += Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]) / BARK_TALL;
      const turned = BARKS[c.bark] === "birchFoot" ? ease(0.15, 1.5, p[1]) : 1 - ease(c.change[1], c.change[0], p[3]);
      out.push([p[0], p[1], p[2], p[3], t[0], t[1], t[2], v, side[0], side[1], side[2], c.bark + 16 * (BARKS[c.bark] === "birchFoot" ? BARKS.indexOf("birch") : c.top) + 256 * wide + (i + 1 === line.length ? 2048 : 0), clamp(light([p[0], p[1], p[2]]).open, 0, 0.999), c.trunk ? 0 : 1, turned, c.flare * clamp(1 - p[1] / 0.85) ** 1.4]);
    });
    ends[at] = out.length;
  }
  const cards = []; for (const c of G.cards) { if (!ends[c.on]) continue; c.wood = ends[c.on]; toWood(c, lines[c.on]); cards.push(c); }
  return { data: Float32Array.from(out.flat()), n: out.length, cards };
}
/** Straightened wood lies a little beside the grown one: the foot of a spray goes with it. */
function toWood(c, line) {
  const f = c.foot; let best = 1e9, to = null, thick = 0;
  for (let i = 0; i + 1 < line.length; i++) { const a = line[i], b = line[i + 1], x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2], t = clamp((x * (f[0] - a[0]) + y * (f[1] - a[1]) + z * (f[2] - a[2])) / (x * x + y * y + z * z || 1)), q = [a[0] + x * t, a[1] + y * t, a[2] + z * t], d = Math.hypot(f[0] - q[0], f[1] - q[1], f[2] - q[2]); if (d < best) { best = d; to = q; thick = a[3] + (b[3] - a[3]) * t; } }
  const go = 1 - Math.min(1, thick / Math.max(best, 1e-6)); if (go <= 0) return;
  const m = [(to[0] - f[0]) * go, (to[1] - f[1]) * go, (to[2] - f[2]) * go]; c.foot = [f[0] + m[0], f[1] + m[1], f[2] + m[2]]; c.p = [c.p[0] + m[0], c.p[1] + m[1], c.p[2] + m[2]];
}
/** Even order: whatever share of the cards is drawn, it covers the whole crown, and no card stays longer than its wood. The tip first, then those on the wood that every tree in the middle distance has, mixed. */
function sorted(cards, max) {
  const r = seeded(977), tip = cards.filter((c) => c.keep), rest = cards.filter((c) => !c.keep);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  const late = (c) => Math.max(MID_RINGS, c.wood ?? 0); rest.sort((a, b) => late(a) - late(b));
  return [...tip, ...rest].slice(0, max);
}
/** One individual: { n, data: Float32Array(n * CARD), rings: { n, data: Float32Array(n * RING) }, H, R, lead, mid } lead = cards that never leave (the tip), mid = how many are left in the middle distance. */
export function grow(spec, kind) {
  const G = new Grower(spec.seed), size = kind.grow(G, spec), light = shade(G.cards, size.H, size.R), rings = ringsOf(G, light);
  const ends = (c) => { const end = (u) => [c.p[0] + c.a[0] * u, c.p[1] + c.a[1] * u - c.droop * u * u, c.p[2] + c.a[2] * u]; return [light(end(0.15)), light(end(0.8))]; };
  // Nothing keeps its leaves deep inside, where no light comes
  const lit = new Map(rings.cards.map((c) => [c, ends(c)])), list = sorted(size.herb ? rings.cards : rings.cards.filter((c) => c.keep || lit.get(c)[1].open > 0.045), size.herb ? LOW_CARDS : NEAR_CARDS), data = new Float32Array(list.length * CARD);
  let lead = 0; for (const c of list) if (c.keep) lead++;
  list.forEach((c, i) => {
    const o = i * CARD, [A, B] = lit.get(c), n = unit(A.n[0] + B.n[0] * 1.6, A.n[1] + B.n[1] * 1.6, A.n[2] + B.n[2] * 1.6);
    data.set([c.p[0], c.p[1], c.p[2], c.cell, c.a[0], c.a[1], c.a[2], c.droop, c.b[0], c.b[1], c.b[2], c.flex, n[0], n[1], n[2], Math.floor(clamp(A.open) * 255) + clamp(B.open) * 0.99], o);
  });
  return { n: list.length, mid: Math.min(MID_CARDS, list.filter((c) => !((c.wood ?? 0) > MID_RINGS)).length), all: G.cards.length, data, rings: { n: rings.n, data: rings.data }, H: size.H, R: size.R, lead, r0: spec.r0 ?? 0.24, use: spec.use, herb: Boolean(size.herb) };
}
/** Where the wood of a card begins, from its numbers. */
export const footOf = (data, i) => { const o = i * CARD, k = (CELLS[CELL_NAMES[data[o + 3]]].axis - 0.5) * 2; return [data[o] + data[o + 8] * k, data[o + 1] + data[o + 9] * k, data[o + 2] + data[o + 10] * k]; };
/** Everything that grows, in a fixed order: [{ kind, index, ...grow() }]. The order is the number a planted tree carries. */
export function growAll() {
  const out = [];
  for (const [set, table] of [["tree", KINDS], ["herb", HERBS]]) for (const [name, kind] of Object.entries(table)) kind.list.forEach((spec, i) => out.push({ kind: name, set, at: i, ...grow(spec, kind) }));
  return out;
}
