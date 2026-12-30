/**
 * Boards beside the road: distance before a corner, corner numbers, sector marks. Each is a light panel bolted to a
 * galvanised frame with struts behind it and a sandbag on every foot, as they are put out for a race weekend.
 */
import * as THREE from "../vendor/three.module.js";
import { WORLD_ATMO, applyWorldAtmosphere } from "./lighting.js";
import { tracksideTexture } from "./trackside-tex.js";

const TILE_W = 384, TILE_H = 192;
const PAINTS = { meters: ["#e6e4dc", "#15171a"], sector: ["#1f6548", "#eceae2"], corner: ["#e9b92e", "#17191b"] };
const kindOf = (p) => (p.meters ? "meters" : p.sector ? "sector" : "corner");

/** Sheet metal is never flat: shallow dents that the light picks out. For upright boards, after applyWorldAtmosphere. */
export function boardDents(shader) {
  shader.uniforms.uBoardDent = { value: tracksideTexture("zinc") };
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\nuniform sampler2D uBoardDent;")
    .replace("#include <normal_fragment_maps>", /* glsl */ `#include <normal_fragment_maps>
{
  vec3 bN = normalize(cross(dFdx(vAtmoWorldPos), dFdy(vAtmoWorldPos))), bT = normalize(vec3(bN.z, 0.0, -bN.x) + vec3(1e-4, 0.0, 0.0));
  vec2 bAt = vec2(dot(vAtmoWorldPos, bT), vAtmoWorldPos.y) * 0.13;
  float bH = texture2D(uBoardDent, bAt).g, bX = texture2D(uBoardDent, bAt + vec2(0.012, 0.0)).g, bY = texture2D(uBoardDent, bAt + vec2(0.0, 0.012)).g;
  float bNear = 1.0 - smoothstep(20.0, 70.0, length(vViewPosition));
  normal = normalize(normal + (viewMatrix * vec4((bT * (bH - bX) + vec3(0.0, bH - bY, 0.0)) * 0.9 * bNear, 0.0)).xyz);
}`);
}

/** Flat faces with a colour and a finish each: alpha 1 = bare zinc, 0 = paint. */
function maker() {
  const pos = [], nor = [], uv = [], col = [], idx = [], c = new THREE.Color();
  const face = (a, b, d, e, hex, zinc, shade = 1) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [e[0] - a[0], e[1] - a[1], e[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1, at = pos.length / 3;
    c.set(hex);
    for (const p of [a, b, d, e]) { pos.push(...p); nor.push(n[0] / l, n[1] / l, n[2] / l); uv.push(p[0], p[1]); col.push(c.r * shade, c.g * shade, c.b * shade, zinc); }
    idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  /** Box given by its corners; lean moves its foot backwards, for the struts. */
  const box = (x0, x1, y0, y1, z0, z1, hex, zinc, { lean = 0, skip = "", foot = 1, back = hex } = {}) => {
    const p = (x, y, z) => [x, y, z - (y === y0 ? lean : 0)];
    const A = p(x0, y0, z1), B = p(x1, y0, z1), C = p(x1, y1, z1), D = p(x0, y1, z1), E = p(x0, y0, z0), F = p(x1, y0, z0), G = p(x1, y1, z0), H = p(x0, y1, z0);
    face(A, B, C, D, hex, zinc);
    face(F, E, H, G, back, zinc, foot);
    face(E, A, D, H, hex, zinc, foot);
    face(B, F, G, C, hex, zinc, foot);
    if (!skip.includes("t")) face(D, C, G, H, hex, zinc);
    if (!skip.includes("b")) face(E, F, B, A, hex, zinc, 0.7);
  };
  /** Corners with a normal of their own, for round things; returns their number for tri(). */
  const corner = (p, n, hex, shade = 1) => {
    const l = Math.hypot(...n) || 1;
    c.set(hex);
    pos.push(...p); nor.push(n[0] / l, n[1] / l, n[2] / l); uv.push(p[0], p[1]); col.push(c.r * shade, c.g * shade, c.b * shade, 0);
    return pos.length / 3 - 1;
  };
  const tri = (...at) => idx.push(...at);
  const done = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
    g.setIndex(idx);
    return g;
  };
  return { face, box, corner, tri, done };
}

/** Frame and panel of one board, made for a board one unit wide and high that is scaled to its size. */
export function signHardware() {
  const { box, corner, tri, done } = maker();
  // The back is primed dark grey, with a folded edge all round and the maker's plate: nobody takes it for a blank sign
  box(-0.5, 0.5, 1.0, 2.24, 0.014, 0.05, 0xd2d1ca, 0, { back: 0x4f5456 });
  for (const [x0, x1, y0, y1] of [[-0.5, 0.5, 2.215, 2.24], [-0.5, 0.5, 1.0, 1.025], [-0.5, -0.488, 1.025, 2.215], [0.488, 0.5, 1.025, 2.215]]) box(x0, x1, y0, y1, 0.002, 0.014, 0xffffff, 1, { skip: "tb" });
  box(0.36, 0.45, 1.07, 1.13, 0.009, 0.014, 0xe4e2d8, 0, { skip: "tb" });
  for (const y of [1.2, 1.98]) box(-0.485, 0.485, y, y + 0.045, -0.026, 0.014, 0xffffff, 1);
  for (const s of [-0.33, 0.33]) {
    box(s - 0.011, s + 0.011, -0.85, 2.16, -0.078, -0.026, 0xffffff, 1, { skip: "b" });
    box(s - 0.009, s + 0.009, -0.22, 1.72, -0.114, -0.078, 0xffffff, 1, { skip: "b", lean: 0.86 });
    box(s - 0.012, s + 0.012, 0.03, 0.065, -0.84, -0.05, 0xffffff, 1);
    // A sandbag of woven plastic lies across the bar, clear of the strut: it sags to both sides and into the ground,
    // fullest just above it, and no two lie alike. A board is scaled to more than twice this width
    const z = -0.50, lie = s * 4, N = 10, rings = [[-0.10, 0.94], [0.03, 1], [0.082, 0.84], [0.108, 0.48]];
    const at = rings.map(([y, k], l) => Array.from({ length: N }, (_, i) => {
      const a = (i / N) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), own = 1 + 0.06 * Math.sin(a * 3 + lie) + 0.04 * Math.sin(a * 5 - lie);
      const dx = 0.115 * k * own * Math.sign(ca) * Math.abs(ca) ** 0.7, dz = 0.16 * k * own * Math.sign(sa) * Math.abs(sa) ** 0.7;
      const sag = l > 1 ? 0.02 * (dx / 0.115) ** 2 + 0.005 * Math.sin(a * 4 + lie) : 0;
      return corner([s + dx, y - sag, z + dz], [dx / 0.0132, l ? (y - 0.03) / 0.0081 : 0, dz / 0.0256], [0x7f7a6b, 0xa29d8c, 0xb1ac9c, 0xb7b2a2][l], [0.8, 0.92, 1, 1][l]);
    }));
    const top = corner([s, 0.116, z], [0, 1, 0], 0xb7b2a2);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      for (let l = 0; l < rings.length - 1; l++) tri(at[l][i], at[l + 1][i], at[l + 1][j], at[l][i], at[l + 1][j], at[l][j]);
      tri(at[rings.length - 1][i], top, at[rings.length - 1][j]);
    }
  }
  return done();
}

/** What a light panel of the marshals hangs on: post, bracket, black case with a hood, its battery at the foot. Faces -z. */
export function panelPost() {
  const { face, box, done } = maker(), black = 0x24272a, rubber = 0x17191b;
  const ring = (r, y) => Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4) * r, y, Math.sin((i * Math.PI) / 4) * r + 0.15]);
  const pipe = (r0, y0, r1, y1, hex, zinc) => { const a = ring(r0, y0), b = ring(r1, y1); for (let i = 0; i < 8; i++) { const j = (i + 1) % 8; face(a[j], a[i], b[i], b[j], hex, zinc); } };
  pipe(0.045, -1.03, 0.040, 2.62, 0xffffff, 1);
  pipe(0.085, -0.30, 0.080, 0.16, 0xffffff, 1);
  box(-0.13, 0.13, 0.14, 0.165, 0.02, 0.28, 0xffffff, 1);
  // Case, frame round the lamps, hood
  box(-0.45, 0.45, 1.83, 2.73, -0.08, 0.08, black, 0);
  box(-0.36, 0.36, 1.92, 2.64, 0.08, 0.105, rubber, 0, { skip: "" });
  for (let k = 0; k < 6; k++) box(-0.30, 0.30, 2.00 + k * 0.10, 2.03 + k * 0.10, 0.105, 0.125, black, 0, { skip: "b" });
  box(-0.48, 0.48, 2.735, 2.75, -0.24, 0.06, black, 0);
  for (const s of [-1, 1]) {
    face(...(s < 0 ? [[-0.475, 1.95, -0.08], [-0.475, 2.735, -0.08], [-0.475, 2.735, -0.24], [-0.475, 2.60, -0.17]] : [[0.475, 1.95, -0.08], [0.475, 2.60, -0.17], [0.475, 2.735, -0.24], [0.475, 2.735, -0.08]]), black, 0);
    face(...(s < 0 ? [[-0.47, 1.95, -0.08], [-0.47, 2.60, -0.17], [-0.47, 2.735, -0.24], [-0.47, 2.735, -0.08]] : [[0.47, 1.95, -0.08], [0.47, 2.735, -0.08], [0.47, 2.735, -0.24], [0.47, 2.60, -0.17]]), rubber, 0);
    // Carrying handles and the clamps on the post
    box(s * 0.50 - 0.012, s * 0.50 + 0.012, 2.10, 2.40, -0.02, 0.01, 0xffffff, 1);
  }
  for (const y of [2.06, 2.46]) { box(-0.16, 0.16, y, y + 0.05, 0.10, 0.125, 0xffffff, 1); box(-0.065, 0.065, y - 0.01, y + 0.06, 0.10, 0.215, 0xffffff, 1); }
  // Battery box with a lid, and the cable up the post
  box(0.12, 0.56, -0.12, 0.27, 0.02, 0.34, 0x2c3134, 0);
  box(0.10, 0.58, 0.27, 0.31, 0.00, 0.36, 0xc7a02b, 0, { skip: "" });
  box(0.038, 0.060, 0.20, 1.95, 0.115, 0.135, rubber, 0, { skip: "tb" });
  return done();
}

/** Paints one face: lettering first, then what a season of racing leaves on it. */
function paint(g, sign, seed) {
  const [ground, ink] = PAINTS[kindOf(sign)], { label, meters, sector, direction } = sign;
  let r = (seed * 7919 + 17) % 233280;
  const rnd = () => (r = (r * 9301 + 49297) % 233280) / 233280;
  const W = TILE_W, H = TILE_H, k = W / 320;
  g.fillStyle = ground;
  g.fillRect(0, 0, W, H);
  g.fillStyle = ink;
  if (meters) {
    g.font = `900 ${Math.round(150 * k)}px Arial, sans-serif`;
    g.fillText(label, W / 2, 76 * k, 272 * k);
    // The bars count down with the numerals: one full stripe on the last board
    const bars = meters / 50, span = 296 / bars;
    g.fillStyle = "#c2281f";
    for (let b = 0; b < bars; b++) g.fillRect((17 + b * span) * k, 130 * k, (span - 10) * k, 17 * k);
  } else if (sector) {
    g.font = `900 ${Math.round(124 * k)}px Arial, sans-serif`;
    g.fillText(label, 186 * k, 86 * k, 190 * k);
    for (let j = 0; j < 12; j++) if ((j + (j >> 1)) % 2) g.fillRect((j % 2 ? 40 : 14) * k, (3 + 26 * (j >> 1)) * k, 26 * k, 26 * k);
  } else {
    g.save();
    if (sign.name) {
      // A corner with a name: number and arrows move up, the name stands below on a dark strip
      g.fillRect(8 * k, 104 * k, W - 16 * k, 48 * k);
      g.fillStyle = ground;
      g.font = `bold ${Math.round(38 * k)}px Arial, sans-serif`;
      g.fillText(sign.name, W / 2, 129.5 * k, W - 30 * k);
      g.fillStyle = ink;
      g.translate(W * 0.17, 4 * k);
      g.scale(0.66, 0.62);
    }
    g.font = `bold ${Math.round(116 * k)}px Arial, sans-serif`;
    g.fillText(label, (direction > 0 ? 87 : 233) * k, 86 * k, 143 * k);
    if (direction < 0) { g.translate(W, 0); g.scale(-1, 1); }
    for (const x of [167, 233]) {
      g.beginPath();
      [[0, 17], [35, 17], [73, 80], [35, 143], [0, 143], [38, 80]].forEach(([u, v], i) => (i ? g.lineTo : g.moveTo).call(g, (x + u) * k, v * k));
      g.fill();
    }
    g.restore();
  }
  const dirt = g.createLinearGradient(0, H * 0.45, 0, H);
  dirt.addColorStop(0, "rgba(96,84,66,0)");
  dirt.addColorStop(1, "rgba(84,73,56,0.34)");
  g.fillStyle = dirt;
  g.fillRect(0, 0, W, H);
  // Runs below the bolts, stone chips, flecks of rubber
  for (let i = 0; i < 9; i++) { g.fillStyle = `rgba(70,62,50,${0.05 + rnd() * 0.10})`; g.fillRect(rnd() * W, rnd() * H * 0.5, 1 + rnd() * 2, H * (0.2 + rnd() * 0.5)); }
  for (let i = 0; i < 70; i++) { const y = H * Math.sqrt(rnd()), s = 0.6 + rnd() * rnd() * 3.2; g.fillStyle = rnd() < 0.7 ? `rgba(26,25,24,${0.3 + rnd() * 0.5})` : `rgba(150,148,142,${0.4 + rnd() * 0.4})`; g.fillRect(rnd() * W, y, s * (1 + rnd() * 1.6), s); }
  if (rnd() < 0.55) { g.fillStyle = "rgba(38,36,35,0.30)"; for (let i = 0; i < 5; i++) g.fillRect(W * (0.1 + rnd() * 0.5), H * (0.55 + rnd() * 0.35), W * (0.08 + rnd() * 0.25), 1 + rnd() * 2.5); }
  for (const x of [0.17, 0.5, 0.83]) for (const y of [0.17, 0.80]) {
    g.fillStyle = "rgba(30,29,27,0.55)"; g.beginPath(); g.arc(x * W + 0.8, y * H + 1.2, 3.4 * k, 0, 7); g.fill();
    g.fillStyle = "#a9adad"; g.beginPath(); g.arc(x * W, y * H, 2.7 * k, 0, 7); g.fill();
  }
  g.fillStyle = "rgba(60,56,50,0.35)";
  g.fillRect(0, 0, W, 1.5); g.fillRect(0, H - 2, W, 2); g.fillRect(0, 0, 1.5, H); g.fillRect(W - 1.5, 0, 1.5, H);
}

/**
 * A fast sweeper can hide a hairpin. The free-standing boards stop at the first bend.
 * On an otherwise unmarked approach, look for a complete countdown on the outside
 * catch fence. Leave chicanes, the grid and the physical layout alone.
 */
export function fenceCountdowns(track, layout, posts, lamps) {
  const meta = posts?.userData.perimPostMeta, result = [];
  if (!meta?.length || ![50, 100, 150].every((m) => layout.signPlacements.some((p) => p.meters === m))) return result;
  const { distance, turns, boards } = layout.guide, { kappa, signPlacements } = layout;
  const at = posts.instanceMatrix.array, lights = lamps?.instanceMatrix.array;
  const occupied = (x, z) => {
    for (let i = 0; i < lamps?.count; i++) if (Math.hypot(lights[i * 16 + 12] - x, lights[i * 16 + 14] - z) < 2) return true;
    return layout.mastSites?.some(({ p }) => Math.hypot(p[0] - x, p[2] - z) < 2);
  };
  turns.forEach(({ start, peak, direction }, t) => {
    const entry = distance[start], turn = t + 1;
    if (peak < 0.026 || entry < 150 || boards.some((b) => b.start === start)) return;
    if (!signPlacements.some((p) => p.label === "T" + turn)) return;
    const set = [];
    for (let i = start - 1, meters = 50; i >= 0 && meters <= 150; i--) {
      // The guide treats curvature at 0.01 / m or more as another braking corner.
      if (Math.abs(kappa[i]) >= 0.01) return;
      const station = entry - meters;
      if (distance[i] > station || distance[i + 1] === distance[i]) continue;
      const f = (station - distance[i]) / (distance[i + 1] - distance[i]);
      const sample = (a) => new THREE.Vector3(...a[i]).lerp(new THREE.Vector3(...a[i + 1]), f);
      const c = sample(track.center), tangent = sample(track.tangent).setY(0).normalize();
      const half = track.width[i] * 0.5;
      let post = -1, best = 1.5; // metres along the road from the exact distance plane
      for (let j = 0; j < posts.count; j++) {
        if (meta[j].height < 3.99) continue;
        const x = at[16 * j + 12], z = at[16 * j + 14], dx = x - c.x, dz = z - c.z;
        const side = direction * (dx * tangent.z - dz * tangent.x), error = Math.abs(dx * tangent.x + dz * tangent.z);
        if (side < half + 3 || side > half + 14 || error >= best || occupied(x, z)) continue;
        post = j;
        best = error;
      }
      if (post < 0) return;
      const normal = new THREE.Vector3(-tangent.x - 0.24 * direction * tangent.z, 0, -tangent.z + 0.24 * direction * tangent.x).normalize();
      const foot = new THREE.Vector3(at[16 * post + 12], meta[post].groundY, at[16 * post + 14]);
      set.push({ turn, meters, post, foot, normal, mount: meta[post] });
      meters += 50;
    }
    if (set.length === 3) result.push(...set.reverse());
  });
  return result;
}

const COUNT_BACK = -0.045; // metres: the tray of a countdown board closes behind its post
/** All faces in one mesh and one picture; eighteen numbers a board, which the breakage counts on. */
export function circuitSigns(placements, countdowns = []) {
  // One tile more than there are labels: the primed back of the boards that stand on the fence
  const labels = [...new Set(placements.map((p) => p.label))], tiles = labels.length + 1, cols = Math.ceil(Math.sqrt(tiles / 2)), rows = Math.ceil(tiles / cols);
  const canvas = document.createElement("canvas");
  canvas.width = cols * TILE_W;
  canvas.height = rows * TILE_H;
  const g = canvas.getContext("2d");
  g.textAlign = "center";
  g.textBaseline = "middle";
  labels.forEach((label, i) => {
    g.save();
    g.translate((i % cols) * TILE_W, Math.floor(i / cols) * TILE_H);
    g.beginPath(); g.rect(0, 0, TILE_W, TILE_H); g.clip();
    paint(g, placements.find((p) => p.label === label), i + 1);
    g.restore();
  });
  {
    const x = (labels.length % cols) * TILE_W, y = Math.floor(labels.length / cols) * TILE_H;
    g.fillStyle = "#4f5456"; g.fillRect(x, y, TILE_W, TILE_H);
    g.fillStyle = "#9da1a2"; // folded edge, the two rails it is clamped to, the maker's plate
    for (const [a, b, w, h] of [[0, 0, TILE_W, 8], [0, TILE_H - 8, TILE_W, 8], [0, 0, 9, TILE_H], [TILE_W - 9, 0, 9, TILE_H], [9, 44, TILE_W - 18, 9], [9, 136, TILE_W - 18, 9]]) g.fillRect(x + a, y + b, w, h);
    g.fillStyle = "#dedcd2"; g.fillRect(x + TILE_W - 70, y + TILE_H - 30, 46, 14);
  }
  const pos = [], nor = [], uv = [], v = new THREE.Vector3();
  for (const { xf, label, normal } of placements) {
    const i = labels.indexOf(label);
    for (const [x, y] of [[0, 1], [0, 0], [1, 1], [0, 0], [1, 0], [1, 1]]) {
      v.set((x - 0.5) * 0.984, 1.62 + (y - 0.5) * 1.216, 0.064).applyMatrix4(xf);
      pos.push(v.x, v.y, v.z);
      nor.push(normal.x, normal.y, normal.z);
      // The inset stops neighbours bleeding into the small mip levels
      uv.push(((i % cols) + 0.014 + 0.972 * x) / cols, 1 - (Math.floor(i / cols) + 0.027 + 0.946 * (1 - y)) / rows);
    }
  }
  // Keep the first six vertices per breakable board untouched. The fence signs
  // reuse the numerals and turn arrows already on the sheet, including at night.
  for (const { turn, meters, foot, normal, mount } of countdowns) {
    const start = pos.length, bottom = mount.midLocalY + mount.height / 2 - 0.08;
    const face = (label, lo, hi, back = false) => {
      const i = back ? labels.length : labels.indexOf(label), named = placements.find((p) => p.label === label)?.name;
      for (const [x, y] of [[0, 1], [0, 0], [1, 1], [0, 0], [1, 0], [1, 1]]) {
        const dx = (x - 0.5) * (back ? -3.2 : 3.2), dz = back ? COUNT_BACK : 0.06, sign = back ? -1 : 1;
        pos.push(foot.x + normal.z * dx + normal.x * dz, foot.y + bottom + lo + (hi - lo) * y, foot.z - normal.x * dx + normal.z * dz);
        nor.push(sign * normal.x, 0, sign * normal.z);
        // Crop the name strip from the short header. The back has its own tile.
        const u = named && !back ? 0.17 + 0.66 * x : 0.014 + 0.972 * x;
        const w = named && !back ? 0.027 + 0.61 * (1 - y) : 0.027 + 0.946 * (1 - y);
        uv.push(((i % cols) + u) / cols, 1 - (Math.floor(i / cols) + w) / rows);
      }
    };
    face(String(meters), 0, 1.72);
    face("T" + turn, 1.72, 2.82);
    face(null, 0, 2.82, true);
    const end = pos.length;
    // Fence impacts and reset move the plates about the very same ground pivot.
    mount.leanSign = (q, bx = 0, bz = 0) => {
      const { position, normal } = geo.attributes;
      for (const [from, to] of [[start, end], mount.tray]) for (let i = from; i < to; i += 3) {
        v.fromArray(pos, i);
        if (q) v.sub(foot).applyQuaternion(q).add(foot);
        position.setXYZ(i / 3, v.x + bx, v.y, v.z + bz);
        v.fromArray(nor, i);
        if (q) v.applyQuaternion(q);
        normal.setXYZ(i / 3, v.x, v.y, v.z);
      }
      position.needsUpdate = normal.needsUpdate = true;
    };
  }
  // After all the faces, which the breakage finds by their number: the folded edge of every tray, in the bare metal
  // of the frame on its back. A board has a thickness
  for (const { foot, normal, mount } of countdowns) {
    const bottom = mount.midLocalY + mount.height / 2 - 0.08, from = pos.length;
    const io = labels.length, eu = ((io % cols) + 0.5) / cols, ev = 1 - (Math.floor(io / cols) + 0.02) / rows;
    for (const [ax, ay, bx, by, nx, ny] of [[-1.6, 0, -1.6, 2.82, -1, 0], [1.6, 2.82, 1.6, 0, 1, 0], [-1.6, 2.82, 1.6, 2.82, 0, 1], [1.6, 0, -1.6, 0, 0, -1]]) {
      for (const [t, d] of [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]]) {
        const dx = ax + (bx - ax) * t, dz = d ? COUNT_BACK : 0.06;
        pos.push(foot.x + normal.z * dx + normal.x * dz, foot.y + bottom + ay + (by - ay) * t, foot.z - normal.x * dx + normal.z * dz);
        nor.push(normal.z * nx, ny, -normal.x * nx);
        uv.push(eu, ev);
      }
    }
    mount.tray = [from, pos.length];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const mat = new THREE.MeshStandardMaterial({
    map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.005, roughness: 0.5, metalness: 0, envMapIntensity: 0.7,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  mat.customProgramCacheKey = () => "TracksideSign_1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uZinc = { value: tracksideTexture("zinc") };
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 });
    shader.uniforms.uNightLampStrength ??= WORLD_ATMO.uNightLampStrength;
    if (!/uniform float uNightLampStrength/.test(shader.fragmentShader)) shader.fragmentShader = "uniform float uNightLampStrength;\n" + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uZinc;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        diffuseColor.rgb *= 1.0 + 0.55 * ( texture2D( uZinc, vec2( vAtmoWorldPos.x + vAtmoWorldPos.z, vAtmoWorldPos.y ) * 0.31 ).g - 0.38 );`)
      // A thin sheet on six bolts is never flat
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
        {
          vec3 dp = vAtmoWorldPos;
          vec2 dent = vec2( sin( dp.y * 6.1 + dp.x * 2.3 ) + 0.6 * sin( dp.z * 5.3 - dp.y * 3.1 ), sin( dp.y * 7.9 + dp.z * 3.7 ) + 0.6 * sin( dp.x * 4.7 + dp.y * 2.3 ) );
          normal = normalize( normal + mat3( viewMatrix ) * vec3( dent.x, dent.y, -dent.x ) * 0.011 );
        }`)
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
        // By day plain paint. At night it throws the lamps back, held short of a lit screen: a driver has to read it
        float retroFacing = pow( clamp( abs( dot( normalize( vViewPosition ), normal ) ), 0.0, 1.0 ), 2.0 );
        vec3 retro = reflectedLight.directDiffuse / ( 1.0 + reflectedLight.directDiffuse * 2.2 ) * ( 1.0 + 0.14 * retroFacing );
        reflectedLight.directDiffuse = mix( reflectedLight.directDiffuse, min( retro, vec3( 0.34 ) ), uNightLampStrength ) + diffuseColor.rgb * ( 0.26 * uNightLampStrength );
        reflectedLight.directSpecular *= mix( 0.6, 0.04, uNightLampStrength );`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Circuit signs";
  mesh.userData.countdowns = countdowns.map(({ turn, meters, post }) => ({ turn, meters, post }));
  mesh.receiveShadow = true;
  return mesh;
}

// ---- Advertising boards on the debris fence
const CLOTH_LONG = 3.75; // metres: one board
/**
 * Boards stand before the rails, on a dark sill that reaches into the ground: no light shows below them. Where a guard
 * rail before the fence would hide them, a row stands on the top course of the rails instead. [foot, height, metres before the posts]
 */
const BOARD_ROWS = [[-0.05, 1.15, 0.13], [1.21, 0.92, 0.045]];
/**
 * [name, board, letters, second colour, lettering, px between letters, partner]: the sponsors of the circuit. One holds
 * a whole corner and sublets a few lengths of it to its partner, a house in the same colours.
 */
const CLOTHS = [
  ["BRENNMARK", "#9c2b25", "#efe9dc", "#6d1c19", "400 86px Impact, 'Arial Narrow', sans-serif", 5, 4],
  ["Gripstone", "#2b2d2f", "#dfb02c", "#dfb02c", "italic 700 78px Arial, sans-serif", 0, 5],
  ["amperline", "#e6e4dc", "#14626c", "#c8552a", "400 72px Verdana, sans-serif", -2, 6],
  ["Fizzwick", "#3a7a50", "#f0eedf", "#d9c24a", "700 80px 'Trebuchet MS', sans-serif", 0, 7],
  ["TORQWELL", "#cb5c20", "#f2efe6", "#26282a", "900 58px 'Arial Black', Arial, sans-serif", 3, 0],
  ["LUMENFOX", "#d9ab26", "#222426", "#222426", "900 italic 72px Arial, sans-serif", 2, 1],
  ["Hallowave", "#2f6a9e", "#eef0ee", "#9cc4dc", "italic 700 80px Georgia, serif", 0, 2],
  ["MILLERFEN", "#dedacb", "#2d4a36", "#a03a2c", "700 68px 'Times New Roman', serif", 6, 3],
];
const PRINT_ROWS = CLOTHS.length + 1, SILL = 12 / 128; // below the sponsors the boards of the race series; share of a print that is the sill
/** How many rows of prints the picture has, and which row a sponsor sublets to. */
export const boardPrints = { rows: PRINT_ROWS, partner: (row) => CLOTHS[row][6] };
/** The sign of each house, drawn left of its name in the second colour; true = the name moves aside for it. */
const MARKS = [
  (g, y, W) => { g.fillRect(0, y + 94, W, 8); g.fillRect(0, y + 15, W, 4); },
  (g, y) => { g.beginPath(); g.moveTo(26, y + 88); g.lineTo(52, y + 30); g.lineTo(66, y + 30); g.lineTo(40, y + 88); g.fill(); return true; },
  (g, y, W, ground) => { g.beginPath(); g.arc(46, y + 58, 21, 0, 7); g.fill(); g.fillStyle = ground; g.beginPath(); g.arc(54, y + 51, 15, 0, 7); g.fill(); return true; },
  (g, y) => { for (const [x, v, r] of [[38, 72, 16], [66, 48, 10], [82, 28, 6]]) { g.beginPath(); g.arc(x, y + v, r, 0, 7); g.fill(); } return true; },
  (g, y, W) => { g.fillRect(0, y, 14, 116); g.fillRect(W - 14, y, 14, 116); },
  (g, y) => { for (const x of [24, 52]) { g.beginPath(); g.moveTo(x, y + 88); g.lineTo(x + 22, y + 28); g.lineTo(x + 32, y + 88); g.fill(); } return true; },
  (g, y) => { g.lineWidth = 7; for (const k of [0, 15, 30]) { g.beginPath(); g.moveTo(20, y + 44 + k); g.quadraticCurveTo(36, y + 30 + k, 52, y + 44 + k); g.quadraticCurveTo(68, y + 58 + k, 84, y + 44 + k); g.stroke(); } return true; },
  (g, y) => { g.lineWidth = 6; g.beginPath(); g.arc(50, y + 58, 23, 0, 7); g.stroke(); g.fillRect(47, y + 26, 6, 64); return true; },
];
let printed = null;
/** All boards below each other, two to a row side by side: a sponsor in its usual colours and the same turned round. */
function clothPrints() {
  if (printed) return printed;
  const W = 512, H = 128, h = H - 12, c = document.createElement("canvas"), g = (c.width = W * 2, c.height = H * PRINT_ROWS, c.getContext("2d"));
  const board = (col, row, ground, draw) => {
    const y = row * H;
    g.save(); g.beginPath(); g.rect(col * W, y, W, H); g.clip(); g.translate(col * W, 0);
    g.fillStyle = ground; g.fillRect(0, y, W, H);
    g.textAlign = "center"; g.textBaseline = "middle";
    draw(y);
    // A stiff sheet in an aluminium frame: rails above and below, a dark joint to the next board, four clamps
    g.fillStyle = "#a9adae"; g.fillRect(0, y, W, 5); g.fillRect(0, y + h - 6, W, 6);
    g.fillStyle = "rgba(0,0,0,0.30)"; g.fillRect(0, y + 5, W, 1.5); g.fillRect(0, y + h - 7.5, W, 1.5);
    g.fillStyle = "#1b1c1e"; g.fillRect(0, y, 3, h); g.fillRect(W - 3, y, 3, h);
    g.fillStyle = "#6f7374";
    for (const x of [64, 192, 320, 448]) { g.fillRect(x - 4, y, 8, 8); g.fillRect(x - 4, y + h - 9, 8, 9); }
    // dust that rain has washed to the lower edge
    const dust = g.createLinearGradient(0, y + h * 0.6, 0, y + h);
    dust.addColorStop(0, "rgba(120,106,84,0)"); dust.addColorStop(1, "rgba(120,106,84,0.24)");
    g.fillStyle = dust; g.fillRect(0, y + h * 0.6, W, h * 0.4);
    // the sill the frame stands on, in its own shade
    g.fillStyle = "#17181a"; g.fillRect(0, y + h, W, 12);
    g.fillStyle = "#2c2e30"; g.fillRect(0, y + h, W, 2);
    g.restore();
  };
  CLOTHS.forEach(([name, cloth, ink, second, font, apart], i) => [0, 1].forEach((turned) => {
    const ground = turned ? ink : cloth;
    board(turned, i, ground, (y) => {
      g.fillStyle = g.strokeStyle = turned && second === ink ? cloth : second;
      const aside = MARKS[i](g, y, W, ground) ? 30 : 0;
      g.fillStyle = turned ? cloth : ink; g.font = font; g.letterSpacing = apart + "px";
      g.fillText(name, W / 2 + aside, y + 60, 388 - aside);
      g.letterSpacing = "0px";
    });
  }));
  // The series: its name between chequers, and the race
  const squares = (y, x0) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 8; b++) if ((a + b) % 2) g.fillRect(x0 + a * 15, y + 3 + b * 14, 15, 14); };
  board(0, CLOTHS.length, "#e9e7df", (y) => { g.fillStyle = "#15181d"; squares(y, 10); squares(y, W - 55); g.font = "900 italic 88px Arial, sans-serif"; g.fillText("APEX", W / 2, y + 60, 300); });
  board(1, CLOTHS.length, "#15181d", (y) => { g.fillStyle = "#c2281f"; g.fillRect(40, y + 92, W - 80, 6); g.fillStyle = "#e9e7df"; g.font = "700 60px Arial, sans-serif"; g.letterSpacing = "6px"; g.fillText("GRAND PRIX", W / 2, y + 54, 420); g.letterSpacing = "0px"; });
  printed = new THREE.CanvasTexture(c);
  printed.colorSpace = THREE.SRGBColorSpace;
  printed.anisotropy = 8;
  return printed;
}

/**
 * Which corner a place beside the road belongs to: one sponsor holds a whole corner, as at a real circuit.
 * inside = on the inner side of a bend: boards face the cameras from the outside, and the view through a bend stays open;
 * railed = a guard rail stands before the fence there; near = a braking board, corner sign, marshal light or tyre wall stands there, and nothing colourful goes behind those;
 * right = on the right of the road: the two sides of a corner are let to different sponsors.
 */
export function boardZones(track, layout) {
  const rails = new Set(), cell = (x, z) => Math.round(x / 6) * 4096 + Math.round(z / 6);
  for (const { p } of layout.guardrailLayout?.sections ?? []) rails.add(cell(p[0], p[2]));
  const C = track.center, T = track.tangent, n = C.length, { turns = [], distance } = layout.guide ?? {};
  const lap = distance?.[n] ?? n, along = (i) => distance?.[i] ?? i, apart = (a, b) => { const d = Math.abs(a - b) % lap; return Math.min(d, lap - d); };
  /** Metres from station i to a corner, 0 within it */
  const reach = (i, t) => (t.start <= t.end ? i >= t.start && i <= t.end : i >= t.start || i <= t.end) ? 0 : Math.min(apart(along(i), along(t.start)), apart(along(i), along(t.end % n)));
  const zone = new Int16Array(n), bend = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    turns.forEach((t, k) => {
      const d = reach(i, t);
      if (d < best) { best = d; zone[i] = k; bend[i] = d < 30 && t.peak >= 0.008 ? t.direction : 0; }
    });
  }
  const kept = [...(layout.signPlacements ?? []), ...(layout.marshalSites ?? [])].map((s) => s.p);
  // [x, z, metres round it]: a block of tyres with a name of its own on it
  const walls = [...(track.props ?? []), ...(layout.tyreRows ?? [])].filter((p) => p.type === 0).map((p) => [p.pos[0], p.pos[2], Math.max(p.half[0], p.half[2]) + 12]);
  return (x, z) => {
    let at = 0, best = Infinity;
    for (let i = 0; i < n; i += 4) { const d = (C[i][0] - x) ** 2 + (C[i][2] - z) ** 2; if (d < best) { best = d; at = i; } }
    for (let k = at - 3; k <= at + 3; k++) { const i = (k + n) % n, d = (C[i][0] - x) ** 2 + (C[i][2] - z) ** 2; if (d < best) { best = d; at = i; } }
    const dx = x - C[at][0], dz = z - C[at][2], t = T[at], tl = Math.hypot(t[0], t[2]) || 1, cross = dx * t[2] - dz * t[0];
    return {
      id: zone[at],
      inside: bend[at] * cross < 0,
      right: cross < 0,
      // a guard rail runs within a few metres, and that is before the fence: nobody builds one behind it
      railed: [-6, 0, 6].some((a) => [-6, 0, 6].some((b) => rails.has(cell(x + a, z + b)))),
      // within 5 m along the road and at most 16 m behind it, seen from the road
      near: kept.some((p) => { const ax = ((x - p[0]) * t[0] + (z - p[2]) * t[2]) / tl; return Math.abs(ax) < 5 && Math.hypot(x - p[0], z - p[2]) < 16; }) || walls.some((w) => Math.hypot(x - w[0], z - w[1]) < w[2]),
    };
  };
}

/**
 * Collects the stretches of fence that carry boards. share = how many of the corners have them; free(x, z) = nobody
 * behind the fence looks through there, so a banner may hang; zone = boardZones(). Without zone every 22 m decide for themselves.
 * add() takes the stations of one run of fence, build() returns one mesh that bends with the fence. A station with
 * post === false lies between two posts: no row begins or ends there. ends = where a row stops, for its end plate;
 * shelves = the lines of the angle iron under the raised rows; shade() = the shadow at the foot of the standing ones.
 */
export function fenceCloth({ share = 0.2, free = () => true, seed = 1, zone = null } = {}) {
  const pos = [], uv = [], idx = [], localH = [], ends = [], shelves = [], dark = [], darkIdx = [], hash = (a, b) => { const v = Math.sin(a * 12.9898 + b * 78.233 + seed) * 43758.5453; return v - Math.floor(v); };
  let run = 0;
  const add = (stations, dirs, side, fullHeight) => {
    run++;
    const places = stations.map(({ pt, dist, extraH }) => {
      const z = zone?.(pt.x, pt.z), id = z ? z.id : run * 977 + Math.floor(dist / (CLOTH_LONG * 6));
      return { z, id, full: extraH >= fullHeight - 0.02, open: free(pt.x, pt.z) };
    });
    BOARD_ROWS.forEach(([foot, high, before], tier) => {
      // Which sponsor a station shows, -1 for none. People look over the boards, but not through a banner
      const row = places.map(({ z, id, full, open }) => {
        if (!full || z?.inside || hash(id, 3) > share) return -1;
        if (z && Boolean(tier) !== z.railed) return -1;
        if (tier && (!open || z?.near)) return -1;
        return z ? (id * 3 + (z.right ? 1 : 0) + Math.floor(hash(1, 2) * CLOTHS.length)) % CLOTHS.length : Math.floor(hash(id, 11) * CLOTHS.length);
      });
      // Of every twelve boards the last four are sublet to the partner
      if (zone) stations.forEach(({ dist }, i) => { if (row[i] >= 0 && Math.floor(dist / CLOTH_LONG) % 12 >= 8) row[i] = CLOTHS[row[i]][6]; });
      // A row begins, ends and changes hands at a post, which carries its last frame
      for (let i = 1; i <= row.length; i++) {
        const next = row[i] ?? -1, between = stations[i]?.post === false;
        if (next === row[i - 1]) continue;
        if (next < 0) for (let j = i - 1; j > 0 && stations[j].post === false; j--) row[j] = -1;
        else if (between) row[i] = row[i - 1];
      }
      // Nothing shorter than two boards, and no banner shorter than five: such a length goes to the neighbour, or stays bare
      for (let a = 0, i = 1; i <= row.length; i++) {
        if (i < row.length && row[i] === row[a]) continue;
        const next = row[i] ?? -1, to = next >= 0 ? i : i - 1;
        if (row[a] >= 0 && stations[to].dist - stations[a].dist < CLOTH_LONG * (tier ? 4.6 : 1.6)) row.fill(a && row[a - 1] >= 0 ? row[a - 1] : next, a, i);
        a = i;
      }
      const end = (i) => ends.push({ pt: stations[i].pt, dir: dirs[i], side, foot, high, before });
      const strip = (a, b) => {
        // No name is cut off where the boards end: a whole number of them, stretched or squeezed a little
        const from = stations[a].dist, length = stations[b].dist - from, prints = Math.max(1, Math.round(length / CLOTH_LONG)), first = pos.length / 3;
        // A raised row has no sill: it stands on an angle iron bolted to the posts
        const v0 = 1 - (row[a] + 0.985 - (tier ? SILL : 0)) / PRINT_ROWS, v1 = 1 - (row[a] + 0.015) / PRINT_ROWS;
        if (tier) shelves.push({ line: stations.slice(a, b + 1).map(({ pt }, k) => ({ pt, dir: dirs[a + k] })), side, foot, before });
        for (let i = a; i <= b; i++) {
          const { pt, dist } = stations[i], out = before * side;
          for (const e of [0, 1]) {
            const h = foot + e * high;
            pos.push(pt.x - dirs[i].z * out, pt.y + h, pt.z + dirs[i].x * out);
            uv.push(((dist - from) / length) * prints * side, e ? v1 : v0); // reads from the road
            localH.push(h);
          }
          // Under a cloudy sky too the ground is darker at the foot of a wall: [x, y, z, how dark] at the board and 0.6 m before it
          if (!tier) for (const e of [0, 1]) dark.push(pt.x - dirs[i].z * (out + e * 0.6 * side), pt.y + 0.03, pt.z + dirs[i].x * (out + e * 0.6 * side), e ? 0 : 0.42);
          if (i === a) continue;
          const q = first + (i - a) * 2, p = q - 2;
          if (side > 0) idx.push(p, q, q + 1, p, q + 1, p + 1); else idx.push(p, q + 1, q, p, p + 1, q + 1);
          if (!tier) { const d = dark.length / 4 - 2, o = d - 2; if (side > 0) darkIdx.push(o, o + 1, d + 1, o, d + 1, d); else darkIdx.push(o, d + 1, o + 1, o, d, d + 1); }
        }
      };
      // Where the sponsor changes the next row starts at the very post the last one ends at
      for (let a = 0, i = 1; i <= stations.length; i++) {
        if (i < stations.length && row[i] === row[a]) continue;
        if (row[a] >= 0) {
          const on = i < stations.length && row[i] >= 0;
          if (!a || row[a - 1] < 0) end(a);
          if (!on) end(i - 1);
          strip(a, on ? i : i - 1);
        }
        a = i;
      }
    });
  };
  const build = ({ bend = null, tear = null } = {}) => {
    if (!idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({ map: typeof document === "undefined" ? null : clothPrints(), roughness: 0.58, metalness: 0, envMapIntensity: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    mat.customProgramCacheKey = () => "TracksideCloth_4";
    mat.onBeforeCompile = (shader) => {
      bend?.(shader);
      shader.uniforms.uClothTear = tear?.at ?? { value: [0, 1, 2].map(() => new THREE.Vector4(0, -9999, 0, 0)) };
      applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 });
      boardDents(shader);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec4 uClothTear[ 3 ];")
        .replace("#include <map_fragment>", `
        #ifdef USE_MAP
        {
          // One board in six is printed in the colours turned round, in no rhythm, and every seventh to tenth belongs
          // to the race series. No two have had the same season: one is bleached, one dusty to the knee
          #define CH( a, b ) fract( sin( dot( vec2( a, b ), vec2( 127.1, 311.7 ) ) ) * 43758.5453 )
          float cRow = floor( vMapUv.y * ${PRINT_ROWS}.0 ), cNo = floor( vMapUv.x ), cx = fract( vMapUv.x ), cy = fract( vMapUv.y * ${PRINT_ROWS}.0 );
          float every = 7.0 + floor( CH( cRow, 2.0 ) * 4.0 ), series = 1.0 - step( 0.5, mod( cNo + floor( every * 0.5 ), every ) );
          float turned = mix( step( 0.83, CH( cNo + 3.0, cRow ) ), mod( floor( cNo / every ), 2.0 ), series );
          vec2 cAt = vec2( ( cx + turned ) * 0.5, ( mix( cRow, 0.0, series ) + cy ) / ${PRINT_ROWS}.0 );
          vec4 print = textureGrad( map, cAt, dFdx( vMapUv ) * vec2( 0.5, 1.0 ), dFdy( vMapUv ) * vec2( 0.5, 1.0 ) );
          vec3 own = vec3( CH( cNo, cRow + 11.0 ), CH( cNo, cRow + 23.0 ), CH( cNo, cRow + 37.0 ) );
          print.rgb = mix( print.rgb, vec3( dot( print.rgb, vec3( 0.36 ) ) ), 0.20 * own.x ) * ( 0.88 + 0.12 * own.y );
          float sill = step( cy, ${SILL.toFixed(4)} ), knee = 0.16 + 0.30 * own.z * ( 0.6 + 0.4 * sin( cx * 9.0 + own.x * 20.0 ) );
          print.rgb = mix( print.rgb, vec3( 0.36, 0.31, 0.24 ), ( 1.0 - sill ) * 0.42 * own.z * smoothstep( knee, 0.09, cy ) );
          // One in six carries the rubber of a car that slid along it: low down, below the name, smeared and broken
          if ( own.y > 0.83 ) {
            float mid = 0.2 + 0.6 * own.x, wide = 0.12 + 0.26 * own.z, u = ( cx - mid ) / wide, at = 0.14 + 0.09 * own.z + 0.03 * u + 0.010 * sin( cx * 41.0 + own.x * 50.0 );
            float thick = ( 0.008 + 0.020 * own.x ) * max( 0.0, 1.0 - u * u ), soft = max( fwidth( cy ), thick * 0.7 );
            float broken = smoothstep( 0.36, 0.46, texture2D( uBoardDent, vec2( cx * 3.1 + own.x * 7.0, cy * 5.0 + own.z ) ).g );
            print.rgb = mix( print.rgb, vec3( 0.03 ), 0.55 * broken * ( 1.0 - sill ) * smoothstep( thick + soft, max( 0.0, thick - soft ), abs( cy - at ) ) * step( abs( u ), 1.0 ) );
          }
          #undef CH
          diffuseColor *= print;
        }
        #endif
        // Where the fence is torn open the boards are gone too
        for ( int i = 0; i < 3; i ++ ) {
          vec3 ct = vAtmoWorldPos - uClothTear[ i ].xyz;
          if ( uClothTear[ i ].w > 0.03 && length( ct ) < uClothTear[ i ].w * ( 0.95 + 0.12 * sin( atan( ct.y, ct.x + ct.z ) * 7.0 ) ) ) discard;
        }
        #ifdef USE_MAP
        if ( ! gl_FrontFacing ) {
          // The back is the bare sheet in its frame, with a batten down the middle and the cable ties to the wire
          vec2 bq = vec2( fract( vMapUv.x ), fract( vMapUv.y * ${PRINT_ROWS}.0 ) * ${(128 / 116).toFixed(4)} - ${(12 / 116).toFixed(4)} ), bw = fwidth( vMapUv ) * vec2( 1.0, ${PRINT_ROWS}.0 ) + 1e-5;
          float frame = max( max( smoothstep( 0.014 + bw.x, 0.014, bq.x ), smoothstep( 0.986 - bw.x, 0.986, bq.x ) ), max( smoothstep( 0.07 + bw.y, 0.07, bq.y ), smoothstep( 0.93 - bw.y, 0.93, bq.y ) ) );
          frame = max( frame, smoothstep( 0.009 + bw.x, 0.009, abs( bq.x - 0.5 ) ) );
          diffuseColor.rgb = mix( vec3( 0.47, 0.48, 0.47 ) * ( 0.94 + 0.06 * dot( diffuseColor.rgb, vec3( 0.333 ) ) ), vec3( 0.30, 0.31, 0.32 ), frame );
        }
        #endif`);
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = "Fence cloth";
    mesh.receiveShadow = true;
    mesh.userData.skipShadowCast = true;
    mesh.userData.skipProbe = true;
    mesh.userData.perimDeform = { localH: new Float32Array(localH), isRail: false };
    return mesh;
  };
  /** One flat mesh on the ground before the standing boards, darkest at their foot. Null without boards. */
  const shade = () => {
    if (!darkIdx.length) return null;
    const g = new THREE.BufferGeometry(), at = new Float32Array((dark.length / 4) * 3), col = new Float32Array(dark.length);
    for (let i = 0; i < dark.length / 4; i++) { at.set(dark.slice(i * 4, i * 4 + 3), i * 3); col[i * 4 + 3] = dark[i * 4 + 3]; }
    g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 4));
    g.setIndex(darkIdx);
    g.computeBoundingSphere();
    const mat = new THREE.MeshBasicMaterial({ color: 0x000000, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = "Board shade";
    mesh.userData.skipShadowCast = true;
    mesh.userData.skipProbe = true;
    return mesh;
  };
  return { add, build, shade, ends, shelves };
}

/** Nobody hangs cloth where people stand and look: false in front of rail crowds, banks and stands. */
export function openView(layout) {
  const areas = [...(layout.railCrowds ?? []), ...(layout.banks ?? []), ...(layout.standDefs ?? [])].map((d) => {
    const l = Math.hypot(d.sh[0], d.sh[2]) || 1, f = [(d.sh[0] * d.out) / l, (d.sh[2] * d.out) / l];
    return { x: d.base[0], z: d.base[2], f, half: d.L * 0.5 + 4 };
  });
  return (x, z) => !areas.some((a) => { const dx = x - a.x, dz = z - a.z, back = dx * a.f[0] + dz * a.f[1]; return back > -16 && back < 4 && Math.abs(dx * a.f[1] - dz * a.f[0]) < a.half; });
}

// ---- The clock on the main stand
/** The hour a clock may show without contradicting the light: the real one if it fits, else one that does. */
export function clockHour(real, sunHeight, night) {
  const dark = night > 0.5, low = sunHeight < 0.36;
  if (dark) return real >= 20 || real < 5 ? real : 21 + (real % 1);
  if (low) return (real >= 6 && real < 9) || (real >= 16 && real < 20) ? real : 18 + (real % 1);
  return real >= 9 && real < 17 ? real : 14 + (real % 1);
}

/** Round clocks with two faces, 1.5 m across. spots: matrices, the faces look along +x and -x. One mesh, one draw. */
export function circuitClock(spots) {
  const parts = [1, -1].map((s) => new THREE.CircleGeometry(0.75, 28).rotateY((s * Math.PI) / 2).translate(s * 0.135, 0, 0)), pos = [], nor = [], uv = [], idx = [];
  for (const g of parts) {
    const o = pos.length / 3;
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); uv.push(...g.attributes.uv.array);
    for (const i of g.index.array) idx.push(o + i);
  }
  const geo = new THREE.BufferGeometry(), turns = { value: new THREE.Vector3(0.2, 0.4, 0) };
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mat = new THREE.MeshStandardMaterial({ color: 0xf1efe7, roughness: 0.22, metalness: 0, envMapIntensity: 0.9 });
  mat.defines = { USE_UV: "" };
  mat.customProgramCacheKey = () => "TracksideClock_1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uClockTurns = turns;
    applyWorldAtmosphere(shader, { cloudShadows: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 });
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform vec3 uClockTurns; // hour, minute and second hand, in turns
        float clockBar( vec2 p, float turn, float from, float to, float wide, float soft ) {
          float a = turn * 6.2831853;
          vec2 d = vec2( sin( a ), cos( a ) );
          float along = dot( p, d ), off = abs( dot( p, vec2( d.y, -d.x ) ) );
          return ( 1.0 - smoothstep( wide - soft, wide + soft, off ) ) * smoothstep( from - soft, from + soft, along ) * ( 1.0 - smoothstep( to - soft, to + soft, along ) );
        }`)
      .replace("#include <map_fragment>", `
        vec2 cp = ( vUv - 0.5 ) * 2.0;
        float cs = max( fwidth( cp.x ) + fwidth( cp.y ), 0.004 ) * 0.6, cr = length( cp ), ct = atan( cp.x, cp.y ) / 6.2831853;
        float hourOff = abs( fract( ct * 12.0 + 0.5 ) - 0.5 ) / 12.0 * 6.2831853 * cr, minOff = abs( fract( ct * 60.0 + 0.5 ) - 0.5 ) / 60.0 * 6.2831853 * cr;
        float ink = ( 1.0 - smoothstep( 0.032 - cs, 0.032 + cs, hourOff ) ) * smoothstep( 0.68 - cs, 0.68 + cs, cr );
        ink = max( ink, ( 1.0 - smoothstep( 0.011 - cs, 0.011 + cs, minOff ) ) * smoothstep( 0.82 - cs, 0.82 + cs, cr ) * 0.8 ) * ( 1.0 - smoothstep( 0.92 - cs, 0.92 + cs, cr ) );
        ink = max( ink, max( clockBar( cp, uClockTurns.x, -0.14, 0.52, 0.042, cs ), clockBar( cp, uClockTurns.y, -0.16, 0.82, 0.030, cs ) ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.012, 0.013, 0.015 ), ink );
        float red = max( clockBar( cp, uClockTurns.z, -0.22, 0.86, 0.010, cs ), 1.0 - smoothstep( 0.05 - cs, 0.05 + cs, cr ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.55, 0.03, 0.02 ), red );
        diffuseColor.rgb *= mix( 0.16, 1.0, 1.0 - smoothstep( 0.955 - cs, 0.955 + cs, cr ) );`)
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n  totalEmissiveRadiance += diffuseColor.rgb * 0.55 * uNightLampStrength;");
  };
  const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
  spots.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.computeBoundingSphere();
  mesh.name = "Circuit clock";
  mesh.userData.skipShadowCast = true;
  let read = -Infinity;
  mesh.onBeforeRender = () => {
    const t = performance.now();
    if (t - read < 1000) return;
    read = t;
    const d = new Date(), h = clockHour(d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600, WORLD_ATMO.uSunDir.value.y, WORLD_ATMO.uNightLampStrength.value);
    turns.value.set((h / 12) % 1, h % 1, d.getSeconds() / 60);
  };
  return mesh;
}
