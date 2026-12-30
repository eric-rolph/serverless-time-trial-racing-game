// Trees, bushes and herbs of a circuit. One data texture holds every individual as cards of leaves and rings of wood
// (nature-grow.js). The near ones are drawn with all of them, the middle ones with some cards grown larger, the far ones
// as pictures taken from eight sides. What is near is chosen anew for every picture, without allocating.
//
//   const forest = createForest({ textures, atmosphere, wind, wet });
//   forest.plant({ kind: "spruce", use: "stand", x, y, z, height: 22 })   -> number of the tree, for pose() and record()
//   forest.finish();                  once, after the last tree
//   scene.add(forest.group);          forest.focus(camera) before every picture
//   forest.pictures(list)             a mesh of far pictures alone, for hills: [{ kind, use, x, y, z, height, tint }]
import * as THREE from "../vendor/three.module.js";
import { BARKS, CARD, CELLS, CELL_NAMES, HERBS, KINDS, LOW_CARDS, MID_CARDS, MID_RINGS, NEAR_CARDS, RING, RINGS, SKYFILL, grow, seeded } from "./nature-grow.js";
import { FAR_SHEETS } from "./nature-far.js";

export const TREE_KINDS = Object.keys(KINDS), HERB_KINDS = Object.keys(HERBS);
const REC = 12; // numbers per planted thing: x y z size | yaw row hue light | lean x, lean z, crowd, girth
export { MID_CARDS };
export const BUSH_CARDS = 320;
/** Rings of wood in the middle distance, near by as tubes: how many round and how many less so; the rest turns to the eye. */
const ROUND = [[14, 14], [52, 7]];
const PLAIN = [0, 1];
/** Between the tip of a low bough and a fence (m): the wind moves it. */
export const WIRE_ROOM = 0.5;
/** How much wider the cards get when only this share of them is drawn (the shader does the same). */
export const grownBy = (share) => 1 + 0.85 * (1 / Math.sqrt(Math.max(share - 0.03, 0.1)) - 1);
const ROWS = [...Object.entries(KINDS), ...Object.entries(HERBS)].flatMap(([kind, k]) => k.list.map((spec, at) => ({ kind, at, spec, table: k, herb: kind in HERBS })));
export const rowOf = (kind, at = 0) => ROWS.findIndex((r) => r.kind === kind && r.at === at);
const grown = new Array(ROWS.length).fill(null);
const individual = (row) => (grown[row] ??= grow(ROWS[row].spec, ROWS[row].table));
/** Individuals of a kind, for a purpose if there are any. */
const choices = new Map();
function choose(kind, use, r) {
  const key = `${kind}|${use}`;
  let list = choices.get(key);
  if (!list) { list = ROWS.map((q, i) => (q.kind === kind && (!use || q.spec.use === use) ? i : -1)).filter((i) => i >= 0); if (!list.length) list = ROWS.map((q, i) => (q.kind === kind ? i : -1)).filter((i) => i >= 0); choices.set(key, list); }
  // Broken, bare and dead ones are rarer than the others
  let all = 0; for (const i of list) all += ROWS[i].spec.odds ?? 4; let at = r * all;
  for (const i of list) if ((at -= ROWS[i].spec.odds ?? 4) < 0) return i;
  return list[list.length - 1];
}
/** Boughs lower than this (m) can reach into a rail or through the wire of a fence. */
export const WIRE_HIGH = 3.7;
const sides = new Map();
/** How far the boughs below WIRE_HIGH of an individual of size k reach towards 16 directions (m). */
function lowReach(row, k) {
  const g = individual(row), step = Math.min(16, Math.ceil((WIRE_HIGH / k / g.H) * 16)), key = row * 20 + step; let out = sides.get(key);
  if (!out) {
    out = new Float32Array(16); const top = (step / 16) * g.H, d = g.data, put = (x, z, r) => { for (let i = 0; i < 16; i++) out[i] = Math.max(out[i], x * Math.cos(i * Math.PI / 8) + z * Math.sin(i * Math.PI / 8) + r); };
    for (let c = 0; c < g.n; c++) { const o = c * 16; for (const u of [0, 0.5, 1]) if (d[o + 1] + d[o + 5] * u - d[o + 7] * u * u < top) { put(d[o] + d[o + 4] * u + d[o + 8], d[o + 2] + d[o + 6] * u + d[o + 10], 0); put(d[o] + d[o + 4] * u - d[o + 8], d[o + 2] + d[o + 6] * u - d[o + 10], 0); } }
    for (let c = 0; c < g.rings.n; c++) { const o = c * 16, q = g.rings.data; if (q[o + 1] < top) put(q[o], q[o + 2], q[o + 3]); }
    sides.set(key, out);
  }
  return out;
}
/** Reach towards the direction `way` (radians, from x to z) of a tree that is turned by yaw. */
export const reachTo = (row, k, yaw, way) => { const s = lowReach(row, k), a = ((way + yaw) / (Math.PI / 8) % 16 + 16) % 16; return Math.max(s[Math.floor(a)], s[Math.ceil(a) % 16]) * k; };
const FAR = ROWS.map((r) => { for (const [sheet, s] of Object.entries(FAR_SHEETS)) { const q = s.list.find((e) => e[0] === r.kind && e[1] === r.at); if (q) return { sheet, x: q[2], y: q[3], w: q[4], h: q[5], k: q[6], size: s.size }; } return null; });

/** Distance (m, for a 60 degree lens) at which a tree of height H hands over to its picture. A desert has few and low trees, which stand free against sand and sky: they keep their shape longer. */
export const OWN_FROM = { wood: 34, dry: 66 };
export const handOver = (H, from = OWN_FROM.wood) => from + 1.65 * H;
const FADE = 9; // m before it the picture comes, m after it the tree goes: never both half there, or the sky shows through
const GRAIN_WIDE = 2.6; // metres that one tile of single leaves covers
const NEAR_SHARE = 0.5; // up to this share of it the tree has all its cards
const SHADOW_NEAR = 42, SHADOW_TREES = 40;
/** Light that reaches the deepest shade of a crown or a wood by day, as a share of the open sky's. */
const DEEP = 0.34;
/** How many trees keep their own shape, near and middle, for a wide lens and for a long one. Those beyond show their picture. */
export const OWN_SHAPE = { wide: [150, 620], long: [46, 120] };

const VERTEX_SHARED = /* glsl */ `
  uniform highp sampler2D uGrow;
  uniform vec4 uRow[ROWS];
  uniform vec4 uFrom[ROWS]; // texel of the first card, of the first ring, number of rings
  uniform vec3 uEye;
  uniform float uLens, uReach, uOwn, uOwnFrom, uTreeWind;
  attribute vec4 aCard;
  attribute vec4 iA, iB, iC;
  varying vec4 vTreeUv;
  varying vec4 vTree;
  varying vec3 vTreeA, vTreeB;
  varying vec4 vTreeTint;
  vec3 tPos, tNor, tA, tB; float tFar, tOwnShadow = 0.0;
  vec4 treeData(int at) { return texelFetch(uGrow, ivec2(at & 4095, at >> 12), 0); }
  float treeHand(float H) { return min((uOwnFrom + 1.65 * H) * uReach, uOwn); }
  // Cards and shadows are thinned out over the same metres on every land and detail step, whatever the distance to the
  // picture: a tree beside the road never shows leaves that have grown for the distance
  float treeThin(float H) { return min(${OWN_FROM.wood.toFixed(1)} + 1.65 * H, uOwn); }
  // Gusts are waves of different length, speed and direction that run over the wood
  float treeGust(vec2 at) { return 0.42 + 0.27 * sin(at.x * 0.042 + at.y * 0.031 - uTreeWind * 1.55) + 0.19 * sin(at.y * 0.057 - at.x * 0.023 - uTreeWind * 1.02 + 1.3) + 0.12 * sin(at.x * 0.117 - at.y * 0.071 - uTreeWind * 2.6 + 4.0); }
  vec2 treeSway(float gust, float high, float up) { return (iC.xy + vec2(0.0062, 0.0036) * (gust * (0.8 + sin(uTreeWind * 1.1 + iA.x * 0.13 + iA.z * 0.17)))) * max(high, 0.0) * mix(up, 1.0, step(0.02, dot(iC.xy, iC.xy))); }
  float treeLess(float sunView) { return max(smoothstep(0.24, NEARSHARE, tFar), sunView); }
  vec3 treeTurn(vec3 v, float cy, float sy) { return vec3(v.x * cy + v.z * sy, v.y, v.z * cy - v.x * sy); }`;
const VERTEX_DATA = /* glsl */ `${VERTEX_SHARED}
  uniform vec4 uCell[CELLS];
  varying vec2 vTreeHalf;
  void treeVertex(vec3 eye, float sunView) {
    int row = int(iB.y + 0.5), at = int(uFrom[row].x) + int(aCard.x) * 4;
    vec4 kind = uRow[row];
    float cy = cos(iB.x), sy = sin(iB.x), size = iA.w, u = floor(aCard.y * 0.5) / STEPS, e = mod(aCard.y, 2.0) * 2.0 - 1.0;
    float dist = distance(uEye, iA.xyz + vec3(0.0, min(kind.y * size * 0.4, 6.0), 0.0)) * uLens, hand = treeHand(kind.y * size);
    tFar = dist / treeThin(kind.y * size);
    // Some cards shrink away with the distance while the others grow, down to the number the middle trees have
    float rank = (aCard.x + 0.5) / kind.x, share = mix(1.0, min(1.0, MID / kind.x), treeLess(sunView));
    float keep = aCard.x < kind.w ? 1.0 : (share > 0.999 ? 1.0 : 1.0 - smoothstep(share - 0.07, share, rank));
    float bigger = 1.0 + 0.85 * (inversesqrt(max(share - 0.03, 0.1)) - 1.0);
    #ifdef HERB
      keep = 1.0 - smoothstep(0.72, 1.0, dist / uReach / HERBFAR); bigger = keep;
    #endif
    tA = vec3(1.0, 0.0, 0.0); tB = vec3(0.0, 1.0, 0.0); tNor = vec3(0.0, 0.0, 1.0); tPos = iA.xyz; vTreeUv = vec4(0.0); vTreeHalf = vec2(0.1); vTree = vec4(0.0, 0.0, 1.0, 0.0); vTreeTint = vec4(1.0);
    if (aCard.x > kind.x - 0.5 || keep < 0.004) return;
    vec4 d0 = treeData(at), d1 = treeData(at + 1), d2 = treeData(at + 2), d3 = treeData(at + 3);
    vec3 p = d0.xyz, a = d1.xyz, b = d2.xyz;
    vec2 open = vec2(floor(d3.w) / 255.0, fract(d3.w) / 0.99);
    float gust = treeGust(iA.xz), ph = aCard.x * 2.399 + iB.x * 7.0;
    float swing = sin(uTreeWind * (1.3 + 1.1 * fract(ph * 0.37)) + ph) * gust, flutter = sin(uTreeWind * (5.2 + 3.0 * fract(ph * 0.73)) + ph * 3.0) * gust;
    tA = normalize(treeTurn(a, cy, sy)); tB = normalize(treeTurn(b, cy, sy));
    float uu = 0.5 + (u - 0.5) * mix(1.0, min(bigger, 1.35), 0.4), grow = keep * bigger, edge = 1.0;
    #ifndef HERB
      // A bough seen from its edge is a hard line that no tree has: it closes to its twig
      vec3 to = mix(eye - iA.xyz - size * treeTurn(p, cy, sy), eye, sunView);
      if (d0.w > 11.5) edge = smoothstep(0.08, 0.30, abs(dot(normalize(cross(tA, tB)), normalize(to))));
      if (edge < 0.02) return; grow *= edge; edge = 1.0;
    #endif
    vec3 q = p + a * uu + b * e * grow; q.y -= d1.w * uu * uu;
    float out2 = uu * uu * d2.w * length(a);
    q.y += out2 * (0.085 * swing + 0.022 * flutter); q.xz += normalize(vec2(a.z, -a.x) + 1e-4) * out2 * (0.07 * swing + 0.018 * flutter);
    q += b * e * grow * 0.10 * d2.w * flutter * uu; // the leaves turn about their twig
    tPos = treeTurn(q, cy, sy);
    tNor = treeTurn(d3.xyz, cy, sy);
    vec4 cell = uCell[int(d0.w + 0.5)];
    vTreeUv = vec4(cell.xy + cell.zw * vec2(u, e * 0.5 + 0.5), cell.xy + cell.zw * 0.5);
    // y: 0.25 a spray of broad leaves, 0.05 bare twigs. x: from the middle distance on the picture is laid twice each way,
    // so that no leaf looks larger than it is
    vTree = vec4(0.0, (d0.w > 13.5 && d0.w < 18.5) || d0.w > 21.5 ? 0.25 : abs(d0.w - 4.0) < 0.5 ? 0.05 : 0.0, mix(open.x, open.y, u), 1.0);
    #ifndef HERB
      if (d0.w > 11.5) vTree.x = smoothstep(0.40, 0.62, tFar);
    #endif
    vTreeHalf = abs(cell.zw) * 0.5;
    float high = tPos.y * size, up = clamp(tPos.y / max(kind.y, 0.5), 0.0, 1.0);
    tPos = tPos * size;
    tPos.xz += treeSway(gust, high, up);
    tPos += iA.xyz;
    #ifndef HERB
      edge *= smoothstep(0.7, 2.2, distance(eye, tPos)); vTree.w = edge * (1.0 - smoothstep(hand, hand + FADEBY, dist)); if (edge < 0.02) tPos = iA.xyz;
    #endif
    // Deep in a stand little light reaches the lower half
    vTree.z *= mix(1.0, 0.22 + 0.78 * smoothstep(0.08, 0.85, up), iC.z);
    vTreeTint = vec4(vec3(1.0 + 0.13 * iB.z, 1.0 + 0.045 * iB.z, 1.0 - 0.15 * iB.z) * iB.w, smoothstep(0.32, 0.55, tFar));
    #ifdef HERB
      vTreeTint.a = 0.5; // herbs cast no shadow at any distance
      vTree.z *= 1.0 - 0.55 * iC.z;
    #endif
  }`;
/** Trunks and boughs. aCard: ring, 0 or 1 = this end or the next ring, turn round the tube (0..1) or side (-1, 1), 1 = tube. */
const WOOD_VERTEX = /* glsl */ `${VERTEX_SHARED}
  varying vec4 vWood; // layer of the thick bark, of the thin one, how far from one to the other, moss
  void treeVertex(vec3 eye, float sunView) {
    int row = int(iB.y + 0.5), at = int(uFrom[row].y) + int(aCard.x) * 4;
    vec4 kind = uRow[row];
    float cy = cos(iB.x), sy = sin(iB.x), size = iA.w, dist = distance(uEye, iA.xyz + vec3(0.0, min(kind.y * size * 0.4, 6.0), 0.0)) * uLens, hand = treeHand(kind.y * size);
    tFar = dist / treeThin(kind.y * size);
    tA = vec3(1.0, 0.0, 0.0); tB = vec3(0.0, 1.0, 0.0); tNor = vec3(0.0, 0.0, 1.0); tPos = iA.xyz; vTreeUv = vec4(0.0); vTree = vec4(0.0, 1.0, 1.0, 0.0); vTreeTint = vec4(1.0); vWood = vec4(0.0);
    float rings = uFrom[row].z; if (aCard.x > rings - 1.5) return;
    vec4 mark = treeData(at + 2); if (mark.w > 2047.5) return; // a chain ends here: nothing leads to the next one
    float less = treeLess(sunView), share = mix(1.0, min(1.0, MIDRINGS / rings), less * less), keep = share > 0.999 ? 1.0 : 1.0 - smoothstep(share - 0.10, share, (aCard.x + 0.5) / rings); if (keep < 0.004) return;
    at += int(aCard.y) * 4; vec4 d0 = treeData(at), d1 = treeData(at + 1), d2 = treeData(at + 2), d3 = treeData(at + 3);
    vec3 axis = normalize(treeTurn(d1.xyz, cy, sy)), p = treeTurn(d0.xyz, cy, sy) * size;
    float gust = treeGust(iA.xz), up = clamp(d0.y / max(kind.y, 0.5), 0.0, 1.0), rad = d0.w * iC.w * size * keep, pack = mod(mark.w, 2048.0), wide = floor(pack / 256.0);
    // A twig never gets thinner than a pixel: leaves without wood between them and the bough seem to float
    rad = max(rad, min(dist, 90.0) * 0.00058 * smoothstep(0.0, 0.3, keep) * (1.0 - sunView));
    p.xz += treeSway(gust, p.y, up); p += iA.xyz;
    vec3 side, front; float across, around;
    if (aCard.w > 0.5) {
      side = treeTurn(d2.xyz, cy, sy); side = normalize(side - axis * dot(side, axis)); front = cross(axis, side);
      // The roots spread in a few uneven ridges; higher up the trunk is only a little out of round
      float t = aCard.z * 6.2831853, h = iB.x * 3.0 + iA.x, l1 = sin(t * 3.0 + h), l2 = sin(t * 5.0 + h * 1.7 + 1.0), ridge = max(0.0, 0.55 * l1 + 0.65 * l2 + 0.1), slope = ridge > 0.0 ? 0.55 * 3.0 * cos(t * 3.0 + h) + 0.65 * 5.0 * cos(t * 5.0 + h * 1.7 + 1.0) : 0.0;
      float bend = d3.w * 0.85, wave = 0.035 * (1.0 - d3.y); rad *= 1.0 + bend * ridge + wave * sin(t * 3.0 + d0.y * 1.3 + h); slope = (bend * slope + wave * 3.0 * cos(t * 3.0 + d0.y * 1.3 + h)) / (1.0 + bend * ridge);
      vec3 out1 = side * cos(t) + front * sin(t), round1 = front * cos(t) - side * sin(t);
      tNor = normalize(out1 - round1 * slope + axis * bend * ridge * 1.3); tPos = p + out1 * rad; across = 0.0; around = aCard.z;
    } else {
      side = normalize(cross(axis, mix(normalize(eye - p), eye, sunView))); front = cross(side, axis); rad *= 1.0 + 0.3 * d3.w;
      tNor = front; tPos = p + side * rad * aCard.z; across = aCard.z; around = aCard.z * 0.25;
    }
    tA = side; tB = axis; tOwnShadow = rad * 2.3 + 0.03;
    vTreeUv = vec4(around * wide, iB.x - d1.w * size, aCard.w > 0.5 ? 0.0 : wide, 0.0);
    vTree = vec4(across, 1.0, d3.x, 1.0 - smoothstep(hand, hand + FADEBY, dist));
    // Moss sits low, on the side away from the sun, on wood that stands in the shade of others
    float damp = (1.0 - smoothstep(0.1, 1.5 + 1.2 * iC.z, p.y - iA.y)) * smoothstep(-0.5, 0.9, dot(aCard.w > 0.5 ? tNor : front, vec3(-0.45, 0.35, -0.82))) * (0.35 + 0.65 * iC.z);
    vWood = vec4(mod(pack, 16.0), mod(floor(pack / 16.0), 16.0), d3.z, step(0.5, abs(mod(pack, 16.0) - 5.0)) * damp);
    vTree.z *= mix(1.0, 0.22 + 0.78 * smoothstep(0.08, 0.85, up), iC.z);
    vTreeTint = vec4(vec3(1.0 + 0.045 * iB.z), smoothstep(0.32, 0.55, tFar));
  }`;

const FAR_VERTEX = /* glsl */ `
  uniform vec4 uRow[ROWS];
  uniform vec4 uFarAt[ROWS];
  uniform float uFarK[ROWS];
  uniform vec3 uEye;
  uniform float uLens, uReach, uOwn, uOwnFrom, uAll, uTreeWind;
  uniform vec2 uFarSize;
  varying vec3 vGrain; // metres on the picture, which leaves
  attribute vec4 aCard;
  attribute vec4 iA, iB, iC;
  varying vec4 vTreeUv;
  varying vec4 vTree;
  varying vec3 vTreeA, vTreeB;
  varying vec4 vTreeTint; // colour, share of the self-shade that no shadow map gives
  vec3 tPos, tNor, tA, tB; float tFar, tOwnShadow = 0.0;
  void treeVertex(vec3 eye, float sunView) {
    int row = int(iB.y + 0.5);
    vec4 kind = uRow[row], at = uFarAt[row];
    float size = iA.w, k = abs(uFarK[row]), dist = distance(uEye, iA.xyz + vec3(0.0, min(kind.y * size * 0.4, 6.0), 0.0)) * uLens, hand = min((uOwnFrom + 1.65 * kind.y * size) * uReach, uOwn);
    vec2 to = mix(eye.xz - iA.xz, eye.xz, sunView); float l = length(to); to = l < 1e-3 ? vec2(0.0, 1.0) : to / l;
    float turn = (atan(to.x, to.y) - iB.x) * 1.2732395, v0 = floor(turn), w = turn - v0;
    vec2 c = vec2(mod(aCard.y, 2.0), floor(aCard.y * 0.5));
    tNor = vec3(to.x, 0.0, to.y); tA = vec3(to.y, 0.0, -to.x); tB = vec3(0.0, 1.0, 0.0);
    float drawn = uAll > 0.5 ? 1.0 : smoothstep(hand - FADEBY, hand, dist), high = (c.y * at.w - 3.0) / k * size;
    tFar = 2.0;
    tPos = iA.xyz + (drawn > 0.0 ? 1.0 : 0.0) * (tA * (c.x - 0.5) * at.z / k * size + vec3(0.0, high, 0.0));
    // The tops of the pictures bend in the same gusts as the trees
    float gust = 0.42 + 0.27 * sin(iA.x * 0.042 + iA.z * 0.031 - uTreeWind * 1.55) + 0.19 * sin(iA.z * 0.057 - iA.x * 0.023 - uTreeWind * 1.02 + 1.3) + 0.12 * sin(iA.x * 0.117 - iA.z * 0.071 - uTreeWind * 2.6 + 4.0);
    tPos.xz += (iC.xy + vec2(0.0062, 0.0036) * (gust * (0.8 + sin(uTreeWind * 1.1 + iA.x * 0.13 + iA.z * 0.17)))) * max(high, 0.0) * mix(clamp(high / (kind.y * size), 0.0, 1.0), 1.0, step(0.02, dot(iC.xy, iC.xy)));
    vec2 px = vec2(0.5) + c * (at.zw - 1.0);
    vTreeUv = vec4(at.x + mod(v0, 8.0) * at.z + px.x, at.y + at.w - px.y, at.x + mod(v0 + 1.0, 8.0) * at.z + px.x, at.y + at.w - px.y) / uFarSize.xyxy;
    vTreeUv.yw = 1.0 - vTreeUv.yw;
    vTree = vec4(smoothstep(0.32, 0.68, w), clamp(high / (kind.y * size), 0.0, 1.0), iC.z, drawn);
    vTreeTint = vec4(vec3(1.0 + 0.13 * iB.z, 1.0 + 0.045 * iB.z, 1.0 - 0.15 * iB.z) * iB.w, 1.0);
    vGrain = vec3((c.x - 0.5) * at.z / k * size + iB.x * 5.0, high, uFarK[row] < 0.0 ? 1.0 : 0.0);
  }`;

const FRAGMENT_HEAD = /* glsl */ `
  uniform sampler2D uLeaf, uLeafN;
  uniform float uCut, uLeafWet, uTreeWind;
  varying vec4 vTreeUv;
  varying vec4 vTree;
  varying vec3 vTreeA, vTreeB;
  varying vec4 vTreeTint; // colour, share of the self-shade that no shadow map gives
  // At the rim of a card a pixel's middle lies outside the triangle, and what is read there can be far off every corner:
  // without limits a single leaf shines like neon for one picture
  #define TREE_OPEN clamp(vTree.z, 0.0, 1.0)
  #define TREE_TINT clamp(vTreeTint.rgb, 0.0, 2.0)
  float tOpen, tLeaf;
  float treeNoise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
  float treeLod(vec2 uv, vec2 size) { vec2 x = dFdx(uv) * size, y = dFdy(uv) * size; return max(0.0, 0.5 * log2(max(dot(x, x), dot(y, y)))); }
  // Seen from afar the edge of a cluster is made of single leaves: the finer the picture is shrunk, the softer it ends
  float treeEdge(float a, float lod) { float s = max(fwidth(a), 0.06 + 0.11 * min(lod, 4.0)); a = clamp((a - 0.5) / s + 0.5, 0.0, 1.0); if (a < uCut) discard; return a; }
  // Coverage does the fading, the noise only fills the steps between its samples; without samples the noise does it all
  float treeFade(float a, float w) {
    if (w > 0.999) return a;
    float n = treeNoise(gl_FragCoord.xy); a = uCut > 0.4 ? (n < w ? a : 0.0) : a * clamp(w + (n - 0.5) * 0.25, 0.0, 1.0);
    if (a < 0.03) discard; return a;
  }`;
const CARD_COLOUR = /* glsl */ `
  float tLod = treeLod(vTreeUv.xy, vec2(2048.0));
  // Single leaves shiver: the picture slides a little over itself, inwards from its rim
  vec2 tShiver = vTree.y > 0.1 && tLod < 2.5 ? 0.0011 * vec2(sin(uTreeWind * 7.3 + vTreeUv.y * 190.0), sin(uTreeWind * 6.1 + vTreeUv.x * 230.0)) : vec2(0.0);
  float tFold = clamp(vTree.x, 0.0, 1.0), tTwice = step(0.99, tFold);
  vec2 tIn = clamp((vTreeUv.xy - vTreeUv.zw) / vTreeHalf, -1.0, 1.0), tSmall = vTreeUv.zw + (2.0 * tIn - vec2(tIn.x < 0.0 ? -1.0 : 1.0, tIn.y < 0.0 ? -1.0 : 1.0)) * vTreeHalf;
  vec2 tUv = (tTwice > 0.5 ? tSmall : vTreeUv.xy) + tShiver, tDx = dFdx(vTreeUv.xy) * (1.0 + tTwice), tDy = dFdy(vTreeUv.xy) * (1.0 + tTwice);
  vec4 treeTex = textureGrad(uLeaf, tUv, tDx * 0.66, tDy * 0.66);
  vec3 treeN = textureGrad(uLeafN, tUv, tDx, tDy).xyz;
  if (tFold > 0.01 && tTwice < 0.5) { treeTex = mix(treeTex, textureGrad(uLeaf, tSmall, tDx * 1.32, tDy * 1.32), tFold); treeN = mix(treeN, textureGrad(uLeafN, tSmall, tDx * 2.0, tDy * 2.0).xyz, tFold); }
  tLod += tFold; tLeaf = 1.0;
  // bare twigs are thin: without more they break into dots. Needles would close to a solid paddle with as much as leaves
  float tThick = vTree.y > 0.1 ? 0.24 : vTree.y > 0.02 ? 1.1 : mix(0.24, 0.10, tFold), tFine = tFold * smoothstep(1.0, 2.4, tLod);
  vec4 tGrain = vec4(0.5); vec2 tGrainAt = vTreeUv.xy * 2.0; if (tFine > 0.01) tGrain = mix(tGrain, textureGrad(uGrain, vec3(tGrainAt, vTree.y > 0.1 ? 0.0 : 1.0), dFdx(tGrainAt), dFdy(tGrainAt)), tFine);
  diffuseColor = vec4(treeTex.rgb * TREE_TINT * (0.58 + 0.84 * tGrain.g), treeFade(treeEdge(treeTex.a * (1.0 + tThick * max(tLod - 0.6, 0.0)) + 0.62 * (tGrain.r - 0.5), tLod), vTree.w));
  treeN.xy += (tGrain.ba - 0.5) * 0.6;
  tOpen = TREE_OPEN * (0.62 + 0.55 * treeN.z) * (0.62 + 0.76 * tGrain.r);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.70, 0.75, 0.72), clamp(uLeafWet, 0.0, 1.0));`;
const CARD_NORMAL = /* glsl */ `
  vec3 tFace = normalize(cross(vTreeA, vTreeB)); if (dot(tFace, vViewPosition) < 0.0) tFace = -tFace;
  vec2 tXy = treeN.xy * 2.0 - 1.0;
  vec3 normal = normalize(normalize(vNormal) + (vTreeA * tXy.x - vTreeB * tXy.y + tFace * sqrt(max(0.05, 1.0 - dot(tXy, tXy)))) * (vTree.y > 0.1 ? 0.55 : 0.75));
  vec3 nonPerturbedNormal = normal;`;
const WOOD_HEAD = /* glsl */ `
  uniform highp sampler2DArray uBark;
  varying vec4 vWood;
  float tHigh = 0.0; vec2 tSlope = vec2(0.0);
  const vec3 T_GREY = vec3(0.2126, 0.7152, 0.0722);`;
const WOOD_COLOUR = /* glsl */ `
  vec2 bUv = vec2(vTreeUv.z < 0.5 ? vTreeUv.x : asin(clamp(vTree.x, -1.0, 1.0)) * 0.15915494 * vTreeUv.z, vTreeUv.y);
  float bA = floor(vWood.x + 0.5), bB = floor(vWood.y + 0.5), bLod = treeLod(bUv, vec2(256.0, 512.0));
  vec3 barkA = texture(uBark, vec3(bUv, bA)).rgb, barkB = bA == bB ? barkA : texture(uBark, vec3(bUv, bB)).rgb;
  float gA = dot(barkA, T_GREY), bMix = bA == bB ? 0.0 : smoothstep(0.32, 0.68, vWood.z + (gA / (gA + 0.12) - 0.5) * 0.55 * (1.0 - abs(2.0 * vWood.z - 1.0)));
  vec3 bark = mix(barkA, barkB, bMix); float bLayer = bMix > 0.5 ? bB : bA;
  if (bLod < 2.0) { // relief out of the picture itself: cracks are dark
    float g0 = dot(bark, T_GREY), gx = dot(texture(uBark, vec3(bUv + vec2(1.5 / 256.0, 0.0), bLayer)).rgb, T_GREY), gy = dot(texture(uBark, vec3(bUv + vec2(0.0, 1.5 / 512.0), bLayer)).rgb, T_GREY);
    tSlope = vec2(gx - g0, gy - g0) / (g0 + 0.03) * 0.8 * (1.0 - 0.5 * bLod);
  }
  float moss = smoothstep(0.34, 0.80, vWood.w * (0.55 + 0.9 * gA / (gA + 0.10)));
  bark = mix(bark, vec3(0.036, 0.045, 0.014) * (0.5 + 1.9 * gA / (gA + 0.12)), 0.85 * moss);
  tLeaf = 0.0; tOpen = TREE_OPEN;
  diffuseColor = vec4(bark * TREE_TINT * mix(1.0, 0.62, clamp(uLeafWet, 0.0, 1.0)), treeFade(1.0, vTree.w));`;
const WOOD_NORMAL = /* glsl */ `
  vec3 normal = normalize(vTreeA * vTree.x + vNormal * sqrt(max(0.0, 1.0 - vTree.x * vTree.x)));
  normal = normalize(normal - normalize(cross(vTreeB, normal)) * tSlope.x + vTreeB * tSlope.y);
  vec3 nonPerturbedNormal = normal;`;
const FAR_COLOUR = /* glsl */ `
  float tLod = min(treeLod(vTreeUv.xy, vec2(2048.0, uFarHigh)), 4.0);
  vec4 treeTex = mix(textureLod(uLeaf, vTreeUv.xy, tLod), textureLod(uLeaf, vTreeUv.zw, tLod), vTree.x);
  vec3 treeN = mix(textureLod(uLeafN, vTreeUv.xy, max(tLod - 1.0, 0.0)).xyz, textureLod(uLeafN, vTreeUv.zw, max(tLod - 1.0, 0.0)).xyz, vTree.x);
  // A picture has ten centimetres a pixel. What lies in between, single leaves and the gaps between their bunches, comes from
  // a tile of leaves: where the crown thins out, the hindmost of them go first. Wood is left as it is.
  float tCover = treeTex.a; vec4 tGrain = vec4(0.5); vec2 tGrainAt = vGrain.xy * ${(1 / GRAIN_WIDE).toFixed(4)};
  float tFine = smoothstep(0.05, 0.22, (treeTex.g - treeTex.r) / max(treeTex.g, 0.004)) * (1.0 - smoothstep(2.6, 4.6, treeLod(tGrainAt, vec2(256.0))));
  if (tFine > 0.01) {
    float tSoft = min(tLod + 1.6, 5.0);
    tCover = mix(tCover, mix(textureLod(uLeaf, vTreeUv.xy, tSoft).a, textureLod(uLeaf, vTreeUv.zw, tSoft).a, vTree.x), 0.62 * tFine);
    tGrain = mix(tGrain, textureGrad(uGrain, vec3(tGrainAt, floor(vGrain.z + 0.5)), dFdx(tGrainAt), dFdy(tGrainAt)), tFine);
  }
  tCover = tCover * (1.0 + 0.16 * tLod) + 0.70 * (tGrain.r - 0.5);
  diffuseColor = vec4(treeTex.rgb * TREE_TINT * (0.58 + 0.84 * tGrain.g), treeFade(treeEdge(tCover, 0.7 * tLod), vTree.w));
  treeN.xy += (tGrain.ba - 0.5) * 0.75;
  tLeaf = 1.0; tOpen = treeN.z * (0.62 + 0.76 * tGrain.r) * mix(1.0, 0.22 + 0.78 * smoothstep(0.08, 0.85, vTree.y), TREE_OPEN);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.70, 0.75, 0.72), clamp(uLeafWet, 0.0, 1.0));`;
const FAR_NORMAL = /* glsl */ `
  vec2 tXy = treeN.xy * 2.0 - 1.0;
  vec3 normal = normalize(vTreeA * tXy.x + vTreeB * tXy.y + vNormal * sqrt(max(0.03, 1.0 - dot(tXy, tXy))));
  vec3 nonPerturbedNormal = normal;`;
const RE_DIRECT = "RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );";
/** Under a closed sky no leaf stands against the sun: none glows, less light finds its way into the crown, and the green is that of a dull day. */
const DULL = /* glsl */ `#include <lights_lambert_fragment>
  float tDull = (1.0 - clamp(uSunDisc, 0.0, 1.0)) * (1.0 - clamp(uNightDarken, 0.0, 1.0));
  material.diffuseColor = mix(material.diffuseColor, vec3(dot(material.diffuseColor, vec3(0.30, 0.59, 0.11))) * vec3(0.98, 1.0, 0.94), 0.30 * tLeaf * tDull);`;
/** Sun through and between the leaves. Shadow and clouds are in directLight.color already. */
const THROUGH = /* glsl */ `
  {
    directLight.color *= 0.30 + 0.70 * min(1.0, tOpen * 1.7);
    // Boughs shade each other. Near by the shadow map does it, farther off a tree's shadow leaves it out (see uTreeSun)
    directLight.color *= mix(1.0, 0.36 + 0.64 * smoothstep(0.16, 0.60, tOpen), clamp(vTreeTint.a, 0.0, 1.0));
    directLight.color *= mix(1.0, 0.55 + 0.30 * tOpen, tLeaf * tDull);
    ${RE_DIRECT}
    float tNdl = dot( geometryNormal, directLight.direction ), tHalf = clamp( tNdl * 0.5 + 0.5, 0.0, 1.0 );
    float tBack = pow( clamp( dot( geometryViewDir, -directLight.direction ), 0.0, 1.0 ), 4.0 );
    vec3 tGlow = material.diffuseColor * vec3( 1.25, 1.30, 0.42 ) * ( 1.0 - 0.8 * tDull );
    reflectedLight.directDiffuse += tLeaf * directLight.color * RECIPROCAL_PI * ( material.diffuseColor * max( 0.0, tHalf * tHalf - max( tNdl, 0.0 ) ) * 0.30 + tGlow * ( 0.05 + 0.20 * max( 0.0, -tNdl ) + 0.75 * tBack * ( 0.3 + 0.7 * tOpen ) ) );
    float tWet = clamp( uLeafWet, 0.0, 1.0 );
    if ( tWet > 0.01 ) reflectedLight.directDiffuse += directLight.color * RECIPROCAL_PI * 0.4 * tWet * tOpen * pow( max( dot( geometryNormal, normalize( directLight.direction + geometryViewDir ) ), 0.0 ), 40.0 );
  }`;

/**
 * A strip of pictures, one below the other, as layers of one texture: each repeats both ways without its neighbours showing.
 * relief: the last picture is not a layer; its channels become the alpha of the layers before it.
 */
export function layersOf(image, n, { srgb = true, relief = false, name = "", anisotropy = 4 } = {}) {
  const w = image?.width || 1, h = image ? Math.floor(image.height / n) : 1; let px = null;
  if (image && typeof document !== "undefined") { const c = document.createElement("canvas"); c.width = w; c.height = h * n; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(image, 0, 0); px = g.getImageData(0, 0, w, h * n).data; }
  // getImageData already returned a private copy. Keep its exact byte range
  // as the upload buffer. Only the strip with a relief layer needs cropping.
  let all = px?.BYTES_PER_ELEMENT === 1 ? new Uint8Array(px.buffer, px.byteOffset, px.byteLength)
    : new Uint8Array(px ?? new Array(4 * n).fill(96)), layers = n;
  if (relief) {
    layers = n - 1;
    const size = all.length / n, last = size * layers, source = all;
    all = source.slice(0, last);
    for (let l = 0; l < Math.min(3, layers); l++) for (let i = 0; i < size; i += 4) all[l * size + i + 3] = source[last + i + l];
  }
  const t = new THREE.DataArrayTexture(all, px ? w : 1, px ? h : 1, layers);
  t.name = name; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = anisotropy; t.needsUpdate = true;
  return t;
}
const NEEDLES = new Set(["spruce", "pine", "juniper", "pinyon"]);
let grainTexture = null;
/**
 * A tile of leaves and one of needles, for the pictures of the far trees. Red: how far in front a leaf lies, every value
 * equally often, so that a share of the crown keeps that share of its leaves; green: its brightness; blue, alpha: its tilt.
 */
function leafGrain() {
  if (grainTexture) return grainTexture;
  const N = 256, all = new Uint8Array(N * N * 8), high = new Float32Array(N * N), r = seeded(4711), bell = () => r() + r() - 1;
  for (const needles of [0, 1]) {
    const bunches = [], leaves = []; for (let i = 0; i < (needles ? 190 : 120); i++) bunches.push([r() * N, r() * N, r(), bell(), bell()]);
    for (const [x, y, front, tx, ty] of bunches) for (let k = 0, m = needles ? 22 : 25; k < m; k++) {
      const turn = r() * 6.283, out = needles ? 5 : 17 * Math.sqrt(r()), long = needles ? 5.5 + 2 * r() : 4 + 2 * r();
      leaves.push([x + Math.cos(turn) * out, y + Math.sin(turn) * out, needles ? turn : r() * 6.283, long, needles ? 0.75 : long * 0.55, 0.58 * front + 0.42 * r(), 0.5 + 0.42 * bell(), 0.5 * tx + 0.6 * bell(), 0.5 * ty + 0.6 * bell()]);
    }
    leaves.sort((a, b) => a[5] - b[5]); const o = needles * N * N * 4; for (let i = 0; i < N * N; i++) { high[i] = 0.02 * r(); all.set([0, 60, 128, 128], o + i * 4); }
    for (const [x, y, turn, long, wide, front, light, tx, ty] of leaves) {
      const c = Math.cos(turn), s = Math.sin(turn), e = Math.ceil(long) + 1;
      for (let v = -e; v <= e; v++) for (let u = -e; u <= e; u++) {
        const px = Math.floor(x) + u, py = Math.floor(y) + v, dx = px + 0.5 - x, dy = py + 0.5 - y, a = (dx * c + dy * s) / long, b = (dy * c - dx * s) / wide; if (a * a + b * b > 1) continue;
        const i = ((py & 255) << 8) | (px & 255); high[i] = front; all[o + i * 4 + 1] = 255 * light; all[o + i * 4 + 2] = 127.5 + 127 * tx * 0.9; all[o + i * 4 + 3] = 127.5 + 127 * ty * 0.9;
      }
    }
    const order = Array.from({ length: N * N }, (_, i) => i).sort((a, b) => high[a] - high[b]); order.forEach((i, k) => { all[o + i * 4] = (255 * k) / (N * N - 1); });
  }
  const t = new THREE.DataArrayTexture(all, N, N, 2); t.name = "Single leaves"; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return (grainTexture = t);
}
const define = (text, set) => Object.entries(set).reduce((t, [k, v]) => t.replace(new RegExp(`\\b${k}\\b`, "g"), v), text);
const fixed = (n) => Number(n).toFixed(4);

/**
 * textures: { leaf, leafN, bark, wood, woodN, dry, dryN } (assets.js); any may be missing, then nothing is seen but
 * everything else works (tests).
 */
export function createForest({ textures = null, atmosphere = null, wind = { value: 0 }, wet = { value: 0 } } = {}) {
  const group = new THREE.Group(); group.name = "Trees and undergrowth";
  const planted = []; let done = false, camera = null, main = null, step = "high";
  const uniforms = { uGrow: { value: null }, uRow: { value: ROWS.map(() => new THREE.Vector4()) }, uFrom: { value: ROWS.map(() => new THREE.Vector4()) }, uOwn: { value: 1e4 }, uOwnFrom: { value: OWN_FROM.wood }, uCell: { value: CELL_NAMES.map((n) => { const [x, y, w, h] = CELLS[n].at; return new THREE.Vector4(x / 8, 1 - y / 8, w / 8, -h / 8); }) }, uEye: { value: new THREE.Vector3() }, uLens: { value: 1 }, uReach: { value: 1 }, uTreeWind: wind, uCut: { value: 0.03 }, uLeafWet: wet };
  const texture = (t) => ({ value: t ?? null });
  const wire = (mat, { head, colour, normal, uniforms: own, steps, extra = "", part = "", key }) => {
    const set = { ROWS: ROWS.length, CELLS: CELL_NAMES.length, STEPS: fixed(steps), MID: fixed(MID_CARDS), MIDRINGS: fixed(MID_RINGS), NEARSHARE: fixed(NEAR_SHARE), FADEBY: fixed(FADE), HERBFAR: fixed(HERB_FAR) };
    mat.customProgramCacheKey = () => key;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, own);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${extra}\nuniform vec3 uTreeSun;\n${define(head, set)}`)
        .replace("#include <beginnormal_vertex>", "treeVertex(uEye, 0.0);\nvec3 objectNormal = tNor;")
        .replace("#include <begin_vertex>", "vec3 transformed = tPos;\nvTreeA = (viewMatrix * vec4(tA, 0.0)).xyz; vTreeB = (viewMatrix * vec4(tB, 0.0)).xyz;")
        // From some way off a tree's shadow is that of its picture: it must not fall on the tree itself, nor a trunk's on the trunk
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\n#if defined( USE_SHADOWMAP )\nworldPosition.xyz += uTreeSun * (tOwnShadow + uRow[int(iB.y + 0.5)].z * iA.w * 1.25 * smoothstep(0.32, 0.55, tFar));\n#endif");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${extra}\n${FRAGMENT_HEAD}${part}`)
        .replace("#include <map_fragment>", colour).replace("#include <alphatest_fragment>", "").replace("#include <normal_fragment_begin>", normal)
        .replace("#include <lights_lambert_fragment>", DULL)
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>\nreflectedLight.indirectDiffuse *= ${fixed(SKYFILL)} * (${fixed(DEEP)} + ${fixed(1 - DEEP)} * tOpen * (0.45 + 0.55 * tOpen)) * mix(vec3(1.0), vec3(1.0, 1.06, 0.86), tLeaf * (1.0 - tOpen));`);
      atmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.65, farFadeStart: 145.0, farFadeEnd: 215.0 });
      shader.uniforms.uTreeSun = shader.uniforms.uSunDir ?? { value: new THREE.Vector3(0, 1, 0) };
      let f = shader.fragmentShader.replace("#include <lights_fragment_begin>", THREE.ShaderChunk.lights_fragment_begin);
      const from = f.indexOf("NUM_DIR_LIGHTS"), hit = from < 0 ? -1 : f.indexOf(RE_DIRECT, from);
      if (hit >= 0) f = f.slice(0, hit) + THROUGH + f.slice(hit + RE_DIRECT.length);
      shader.fragmentShader = f;
    };
    return mat;
  };
  const leafUniforms = { uLeaf: texture(textures?.leaf), uLeafN: texture(textures?.leafN), uGrain: { value: leafGrain() } }, barkUniforms = { uBark: { value: layersOf(textures?.bark?.image, BARKS.length, { name: "Bark" }) } };
  const lambert = () => new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, alphaToCoverage: true });
  const cardMat = (steps, herb) => wire(lambert(), { head: (herb ? "#define HERB\n" : "") + VERTEX_DATA, colour: CARD_COLOUR, normal: CARD_NORMAL, uniforms: leafUniforms, steps, part: "\nvarying vec2 vTreeHalf;\nuniform highp sampler2DArray uGrain;", key: `ApexTree_v4|${steps}|${herb ? 1 : 0}` });
  const woodMat = () => wire(lambert(), { head: WOOD_VERTEX, colour: WOOD_COLOUR, normal: WOOD_NORMAL, uniforms: barkUniforms, steps: 1, part: WOOD_HEAD, key: "ApexTreeWood_v3" });
  const farUniforms = Object.fromEntries(Object.entries(FAR_SHEETS).map(([name, s]) => [name, { uFarAt: { value: FAR.map((f) => (f?.sheet === name ? new THREE.Vector4(f.x, f.y, f.w, f.h) : new THREE.Vector4(0, 0, 1, 1))) }, uFarK: { value: FAR.map((f, row) => (f?.sheet === name ? (NEEDLES.has(ROWS[row].kind) ? -f.k : f.k) : 1e6)) }, uFarSize: { value: new THREE.Vector2(...s.size) }, uFarHigh: { value: s.size[1] }, uLeaf: texture(textures?.[name]), uLeafN: texture(textures?.[`${name}N`]), uGrain: { value: leafGrain() }, uAll: { value: 0 } }]));
  const farMat = (sheet, own = farUniforms[sheet]) => wire(lambert(), { head: FAR_VERTEX, colour: FAR_COLOUR, normal: FAR_NORMAL, uniforms: own, steps: 1, extra: "uniform float uFarHigh;\nuniform highp sampler2DArray uGrain;", part: "\nvarying vec3 vGrain;", key: "ApexTreeFar_v4" });
  /** The picture the sun sees. */
  const depthMat = (head, own, far, steps, wood = false) => {
    const set = { ROWS: ROWS.length, CELLS: CELL_NAMES.length, STEPS: fixed(steps), MID: fixed(MID_CARDS), MIDRINGS: fixed(MID_RINGS), NEARSHARE: fixed(NEAR_SHARE), FADEBY: "0.01", HERBFAR: fixed(HERB_FAR) }, sun = { value: new THREE.Vector3(0, 1, 0) };
    const m = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, ...own, uDepthSun: sun, uShadowFrom: { value: SHADOW_NEAR } }, side: THREE.DoubleSide,
      vertexShader: `uniform vec3 uDepthSun; uniform float uShadowFrom;\n${define(head, set)}\nvoid main() { treeVertex(uDepthSun, 1.0); ${far ? "if (distance(uEye, iA.xyz) < uShadowFrom) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }" : ""} gl_Position = projectionMatrix * viewMatrix * vec4(tPos, 1.0); }`,
      fragmentShader: `#include <packing>\nuniform sampler2D uLeaf;\nvarying vec4 vTreeUv, vTree;\nvoid main() { ${wood ? "" : `float a = ${far ? "mix(texture2D(uLeaf, vTreeUv.xy).a, texture2D(uLeaf, vTreeUv.zw).a, vTree.x)" : "texture2D(uLeaf, vTreeUv.xy).a"}; if (a < 0.42) discard;`} gl_FragColor = packDepthToRGBA(gl_FragCoord.z); }`,
    });
    m.userData.sun = sun;
    return m;
  };

  // ---------------------------------------------------------------- meshes
  const cardGeometry = (cards, steps, buffer) => {
    const per = (steps + 1) * 2, at = new Uint16Array(cards * per * 4), index = new (cards * per > 65535 ? Uint32Array : Uint16Array)(cards * steps * 6); let k = 0;
    for (let c = 0; c < cards; c++) { for (let v = 0; v < per; v++) { at[(c * per + v) * 4] = c; at[(c * per + v) * 4 + 1] = v; } for (let s = 0; s < steps; s++) { const o = c * per + s * 2; index.set([o, o + 1, o + 2, o + 1, o + 3, o + 2], k); k += 6; } }
    return dress(new THREE.InstancedBufferGeometry(), at, index, buffer);
  };
  /** One piece from every ring to the next: tubes for the thickest, then strips that turn to the eye. */
  const woodGeometry = (rings, round, buffer) => {
    const at = [], index = []; let ring = 0;
    const piece = (sides) => { const o = at.length / 4; if (sides) { for (let e = 0; e < 2; e++) for (let i = 0; i <= sides; i++) at.push(ring, e, i / sides, 1); for (let i = 0; i < sides; i++) index.push(o + i, o + i + 1, o + sides + 1 + i, o + i + 1, o + sides + 2 + i, o + sides + 1 + i); } else { at.push(ring, 0, -1, 0, ring, 0, 1, 0, ring, 1, -1, 0, ring, 1, 1, 0); index.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); } ring++; };
    for (const [count, sides] of round) for (let i = 0; i < count && ring < rings; i++) piece(sides); while (ring < rings) piece(0);
    return dress(new THREE.InstancedBufferGeometry(), new Float32Array(at), new (at.length / 4 > 65535 ? Uint32Array : Uint16Array)(index), buffer);
  };
  const dress = (g, at, index, buffer) => {
    g.setAttribute("aCard", new THREE.BufferAttribute(at, 4)); g.setIndex(new THREE.BufferAttribute(index, 1)); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
    for (let i = 0; i < 3; i++) g.setAttribute(["iA", "iB", "iC"][i], new THREE.InterleavedBufferAttribute(buffer, 4, i * 4));
    g.instanceCount = 0; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5); g.boundingBox = new THREE.Box3(new THREE.Vector3(-1e5, -1e5, -1e5), new THREE.Vector3(1e5, 1e5, 1e5));
    return g;
  };
  const records = (n) => { const b = new THREE.InstancedInterleavedBuffer(new Float32Array(Math.max(1, n) * REC), REC); b.setUsage(THREE.DynamicDrawUsage); b.userData = { range: { start: 0, count: 0 } }; return b; };
  const mesh = (name, geometry, material) => { const m = new THREE.Mesh(geometry, material); m.name = name; m.frustumCulled = false; m.matrixAutoUpdate = false; m.castShadow = false; m.receiveShadow = true; m.userData.skipShadowCast = true; m.userData.skipProbe = true; group.add(m); return m; };
  const send = (buffer, n) => { const r = buffer.userData.range; r.start = 0; r.count = n * REC; buffer.updateRanges.length = 0; buffer.updateRanges.push(r); buffer.needsUpdate = true; };

  /**
   * Plants one thing. kind from TREE_KINDS or HERB_KINDS; use "stand", "edge" or "young" picks among its individuals, r
   * (0..1) which one; height in metres; radius that of the trunk at breast height, if it has to match a collider.
   * tint: yellower (+1) or bluer (-1); light: brightness; crowd: 0 free, 1 deep in a stand. wire: [m, direction] to the
   * nearest fence: turned, exchanged and in the end made smaller until no bough reaches it; if nothing fits it is left out
   * and -1 returned, unless it must stand there.
   */
  const fit = (row, k, yaw, [room, way], use, must) => {
    const H = k * individual(row).H, kind = ROWS[row].kind, list = ROWS.map((_, i) => i).filter((i) => ROWS[i].kind === kind).sort((a, b) => (b === row) - (a === row) || (ROWS[b].spec.use === use) - (ROWS[a].spec.use === use)); let best = null, least = 1e9;
    for (const part of [1, 0.86, 0.74, 0.62, 0.5]) for (const i of list) { const size = H * part / individual(i).H; for (let t = 0; t < 8; t++) { const turn = yaw + t * Math.PI / 4, m = reachTo(i, size, turn, way); if (m + WIRE_ROOM <= room) return [i, size, turn]; if (part > 0.6 && m < least) { least = m; best = [i, size, turn]; } } }
    return must ? best : null;
  };
  const toneOf = (row) => ROWS[row].table.tone ?? PLAIN;
  const plant = ({ kind, use = null, r = 0.5, at = null, x, y, z, height = 0, size = 0, yaw = 0, radius = 0, tint = 0, light = 1, crowd = 0, leanX = 0, leanZ = 0, wire = null, must = false }) => {
    if (done) throw new Error("plant before finish");
    let row = at == null ? choose(kind, use, r) : rowOf(kind, at), k = size || (height ? height / individual(row).H : 1);
    if (wire && reachTo(row, k, yaw, wire[1]) + WIRE_ROOM > wire[0]) { const q = fit(row, k, yaw, wire, use, must); if (!q) return -1; [row, k, yaw] = q; }
    const g = individual(row);
    planted.push({ row, x, y, z, k, yaw, tint: tint + toneOf(row)[0], light: light * toneOf(row)[1], crowd, leanX, leanZ, girth: radius ? Math.min(1.9, Math.max(0.6, radius / (g.r0 * 1.05 * k))) : 1, H: g.H * k, R: g.R * k });
    return planted.length - 1;
  };
  let trees = [], herbs = [], data = null, cells = null, near, mid, bush, herb, shade, nearWood, midWood, bushWood, shadeWood; const far = [], farShade = [], place = [];
  const CAP = { near: OWN_SHAPE.wide[0], mid: OWN_SHAPE.wide[1], bush: 500, herb: 3200, shade: SHADOW_TREES }, GRID = 40;
  let cand = null, candD = null, candN = 0, low = new Int32Array(CAP.herb), lowN = 0; const last = new THREE.Vector3(), from = new THREE.Vector3(1e9, 0, 0); let lastLens = 0, beforeLens = 1, stale = true;
  const write = (o, t) => { data[o] = t.x; data[o + 1] = t.y; data[o + 2] = t.z; data[o + 3] = t.k; data[o + 4] = t.yaw; data[o + 5] = t.row; data[o + 6] = t.tint; data[o + 7] = t.light; data[o + 8] = t.leanX; data[o + 9] = t.leanZ; data[o + 10] = t.crowd; data[o + 11] = t.girth; };
  const copy = (buffer, n, i) => { const a = buffer.array, o = n * REC, f = i * REC; for (let k = 0; k < REC; k++) a[o + k] = data[f + k]; };
  const isBush = (row) => ROWS[row].kind === "bush";

  /** Mesh of far pictures of the given records. */
  const farMesh = (name, list, sheet, own) => {
    const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(Math.max(1, list.length) * REC), REC); list.forEach((i, n) => { for (let k = 0; k < REC; k++) buffer.array[n * REC + k] = data[i * REC + k]; });
    const g = dress(new THREE.InstancedBufferGeometry(), new Uint16Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0]), new Uint16Array([0, 1, 2, 1, 3, 2]), buffer); g.instanceCount = list.length; g.userData.faces = list.length * 2;
    const m = mesh(name, g, farMat(sheet, own)); m.userData.skipProbe = false; m.userData.sheet = sheet;
    // Mirrors, reflections and any other camera get pictures only, turned to them
    m.onBeforeRender = (_r, _s, cam) => { const other = cam !== main; own.uAll.value = other ? 1 : 0; if (other) { cam.getWorldPosition(uniforms.uEye.value); } else uniforms.uEye.value.copy(last); };
    return m;
  };

  function finish() {
    uniforms.uOwnFrom.value = planted.length && planted.every((t) => ROWS[t.row].herb || /^(juniper|pinyon|bush)$/.test(ROWS[t.row].kind)) ? OWN_FROM.dry : OWN_FROM.wood;
    if (done) return forest; done = true;
    const used = new Set(planted.map((t) => t.row)); data = new Float32Array(planted.length * REC); planted.forEach((t, i) => write(i * REC, t));
    // Rows that nobody planted stay empty
    let texels = 0; const most = { cards: 1, rings: 1, bushCards: 1, bushRings: 1 };
    for (const row of used) { const g = individual(row), bushes = isBush(row); uniforms.uRow.value[row].set(g.n, g.H, g.R, g.lead); uniforms.uFrom.value[row].set(texels, texels + g.n * 4, g.rings.n, 0); texels += (g.n + g.rings.n) * 4; if (!g.herb) { const a = bushes ? "bushCards" : "cards", b = bushes ? "bushRings" : "rings"; most[a] = Math.max(most[a], g.n); most[b] = Math.max(most[b], g.rings.n); } }
    const high = Math.max(1, Math.ceil(texels / 4096)), tex = new Float32Array(high * 4096 * 4);
    for (const row of used) { const g = individual(row), f = uniforms.uFrom.value[row]; tex.set(g.data, f.x * 4); tex.set(g.rings.data, f.y * 4); }
    const grid = new THREE.DataTexture(tex, 4096, high, THREE.RGBAFormat, THREE.FloatType); grid.needsUpdate = true; grid.name = "Cards of the trees"; uniforms.uGrow.value = grid;
    trees = []; herbs = []; planted.forEach((t, i) => (ROWS[t.row].herb ? herbs : trees).push(i)); cand = new Int32Array(trees.length); candD = new Float32Array(trees.length); seenD = new Float32Array(trees.length);
    cells = new Map(); planted.forEach((t, i) => { const k = `${Math.floor(t.x / GRID)},${Math.floor(t.z / GRID)}`, c = cells.get(k); if (c) c.push(i); else cells.set(k, [i]); });
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const t of planted) { x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); z0 = Math.min(z0, t.z); z1 = Math.max(z1, t.z); }
    // a plain array of cells: no strings while driving
    const nx = planted.length ? Math.floor(x1 / GRID) - Math.floor(x0 / GRID) + 1 : 0, nz = planted.length ? Math.floor(z1 / GRID) - Math.floor(z0 / GRID) + 1 : 0, bx = Math.floor(x0 / GRID), bz = Math.floor(z0 / GRID), table = new Array(nx * nz).fill(null);
    for (const [k, c] of cells) { const [a, b] = k.split(",").map(Number); table[(b - bz) * nx + a - bx] = Int32Array.from(c); } cells = { nx, nz, bx, bz, table };
    const nearB = records(CAP.near), midB = records(CAP.mid), bushB = records(CAP.bush), herbB = records(CAP.herb), shadeB = records(CAP.shade), one = cardMat(1, false), two = cardMat(2, false);
    // As many cards and rings as the largest individual of this circuit has
    const nCards = Math.min(NEAR_CARDS, most.cards), nRings = Math.min(RINGS, most.rings), bark = woodMat();
    near = mesh("Trees near", cardGeometry(nCards, 2, nearB), two); mid = mesh("Trees middle", cardGeometry(Math.min(MID_CARDS, nCards), 1, midB), one); bush = mesh("Bushes", cardGeometry(Math.min(BUSH_CARDS, most.bushCards), 2, bushB), two); herb = mesh("Forest floor plants", cardGeometry(LOW_CARDS, 2, herbB), cardMat(2, true));
    Object.assign(near.userData, { buffer: nearB }); Object.assign(mid.userData, { buffer: midB }); Object.assign(bush.userData, { buffer: bushB }); Object.assign(herb.userData, { buffer: herbB });
    nearWood = mesh("Trunks near", woodGeometry(nRings, ROUND, nearB), bark); midWood = mesh("Trunks middle", woodGeometry(Math.min(MID_RINGS, nRings), [], midB), bark); bushWood = mesh("Stems of bushes", woodGeometry(Math.min(MID_RINGS, most.bushRings), [], bushB), bark);
    for (const [m, of] of [[near, near], [mid, mid], [bush, bush], [herb, herb], [nearWood, near], [midWood, mid], [bushWood, bush]]) m.onBeforeRender = (_r, _s, cam) => { m.geometry.instanceCount = cam === main ? of.userData.seen ?? 0 : 0; if (cam === main) uniforms.uEye.value.copy(last); };
    // Shadows: the nearest trees with their cards, all others as pictures turned to the sun
    const shadeMat = depthMat(VERTEX_DATA, leafUniforms, false, 1), hide = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }); // the shadow pass takes its side from here
    const caster = (name, geometry, depth, count) => { const m = mesh(name, geometry, hide); m.castShadow = true; m.receiveShadow = false; m.userData.skipShadowCast = false; m.customDepthMaterial = depth; m.onBeforeRender = () => { geometry.instanceCount = 0; }; m.onBeforeShadow = (_r, _o, _c, light) => { const e = light.matrixWorld.elements; depth.userData.sun.value.set(e[8], e[9], e[10]).normalize(); geometry.instanceCount = count(); uniforms.uEye.value.copy(last); }; return m; };
    shade = caster("Tree shadows near", cardGeometry(Math.min(MID_CARDS, Math.max(nCards, most.bushCards)), 1, shadeB), shadeMat, () => shade.userData.seen ?? 0); shade.userData.buffer = shadeB;
    shadeWood = caster("Trunk shadows near", woodGeometry(Math.min(MID_RINGS, Math.max(nRings, most.bushRings)), [], shadeB), depthMat(WOOD_VERTEX, {}, false, 1, true), () => shade.userData.seen ?? 0);
    for (const sheet of Object.keys(FAR_SHEETS)) {
      const list = trees.filter((i) => FAR[planted[i].row]?.sheet === sheet); if (!list.length) continue;
      const m = farMesh(`Trees far ${sheet}`, list, sheet, farUniforms[sheet]); far.push(m); list.forEach((i, n) => { place[i] = [m, n]; });
      const g = m.geometry.clone(); g.boundingSphere = m.geometry.boundingSphere; for (const k of ["iA", "iB", "iC", "aCard", "position"]) g.setAttribute(k, m.geometry.attributes[k]); g.setIndex(m.geometry.index); const depth = depthMat(FAR_VERTEX, { ...farUniforms[sheet], uAll: { value: 1 } }, true, 1);
      farShade.push(caster(`Tree shadows ${sheet}`, g, depth, () => list.length));
    }
    setDetail(step);
    return forest;
  }

  // ---------------------------------------------------------------- every picture
  const planes = new THREE.Frustum(), matrix = new THREE.Matrix4(), eye = new THREE.Vector3(), HERB_RANGE = () => HERB_FAR * uniforms.uReach.value;
  const gather = (lens) => {
    from.copy(eye); lastLens = lens; stale = false; candN = lowN = 0; const reach = uniforms.uReach.value, wide = Math.min(900, (handOver(30, uniforms.uOwnFrom.value) * reach + FADE) / lens + 6), herbR = Math.min(HERB_RANGE() / lens, 160) + 5, c = cells, ax = Math.max(0, Math.floor((eye.x - wide) / GRID) - c.bx), bx = Math.min(c.nx - 1, Math.floor((eye.x + wide) / GRID) - c.bx), az = Math.max(0, Math.floor((eye.z - wide) / GRID) - c.bz), bz = Math.min(c.nz - 1, Math.floor((eye.z + wide) / GRID) - c.bz);
    for (let k = az; k <= bz; k++) for (let j = ax; j <= bx; j++) { const list = c.table[k * c.nx + j]; if (!list) continue; for (let n = 0; n < list.length; n++) { const i = list[n], o = i * REC, dx = data[o] - eye.x, dz = data[o + 2] - eye.z, d = Math.sqrt(dx * dx + dz * dz), row = data[o + 5]; if (ROWS[row].herb) { if (d < herbR && lowN < low.length) low[lowN++] = i; } else if (d < (handOver(planted[i].H, uniforms.uOwnFrom.value) * reach + FADE) / lens + 6) { cand[candN] = i; candD[candN++] = d; } } }
    // near ones first: they hide what is behind them. Shell sort, nothing to allocate
    for (let gap = candN >> 1; gap > 0; gap >>= 1) for (let i = gap; i < candN; i++) { const v = cand[i], d = candD[i]; let j = i; for (; j >= gap && candD[j - gap] > d; j -= gap) { cand[j] = cand[j - gap]; candD[j] = candD[j - gap]; } cand[j] = v; candD[j] = d; }
    let n = 0; const b = shade.userData.buffer; for (let i = 0; i < candN && n < CAP.shade && candD[i] < SHADOW_NEAR; i++) copy(b, n++, cand[i]); shade.userData.seen = n; send(b, n);
  };
  const ball = new THREE.Sphere(); let seenD = null;
  const farOf = (i, lens) => { const o = i * REC, dx = data[o] - eye.x, dz = data[o + 2] - eye.z, dy = data[o + 1] + Math.min(planted[i].H * 0.4, 6) - eye.y; return Math.sqrt(dx * dx + dz * dz + dy * dy) * lens; };
  const inView = (i) => { const o = i * REC, t = planted[i]; ball.center.set(data[o], data[o + 1] + t.H * 0.5, data[o + 2]); ball.radius = t.H * 0.55 + t.R * 0.5 + 1.5; return planes.intersectsSphere(ball); };
  function focus(cam) {
    if (!done || !cam?.matrixWorld || !cam.projectionMatrix || !planted.length) return; main = cam; cam.updateMatrixWorld?.(); eye.setFromMatrixPosition(cam.matrixWorld);
    const lens = cam.isPerspectiveCamera ? Math.min(1.25, Math.tan((cam.fov * Math.PI) / 360) / (cam.zoom || 1) / 0.577) : 1; uniforms.uLens.value = lens;
    if (stale || from.distanceToSquared(eye) > 9 || Math.abs(lens - lastLens) > 0.04 * lastLens) gather(lens); const moved = last.distanceToSquared(eye); last.copy(eye);
    uniforms.uEye.value.copy(eye); matrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); planes.setFromProjectionMatrix(matrix);
    let nNear = 0, nMid = 0, nBush = 0, nHerb = 0; const reach = uniforms.uReach.value, A = near.userData.buffer, B = mid.userData.buffer, C = bush.userData.buffer, D = herb.userData.buffer;
    // A long lens has whole woods in view. Only so many keep their own shape, the nearest; the shaders learn where that ends,
    // so that every other tree shows its picture. The limit comes in at once and goes out slowly.
    const t0 = Math.min(1, Math.max(0, (lens - 0.22) / 0.55)), full = t0 * t0 * (3 - 2 * t0), most = Math.round(OWN_SHAPE.long[1] + (OWN_SHAPE.wide[1] - OWN_SHAPE.long[1]) * full), first = Math.round(OWN_SHAPE.long[0] + (OWN_SHAPE.wide[0] - OWN_SHAPE.long[0]) * full), jump = moved > 64 || Math.abs(lens - beforeLens) > 0.04 * beforeLens; beforeLens = lens;
    let end = 1e4, m = 0, b = 0, stop = candN;
    for (let q = 0; q < candN; q++) { const i = cand[q], d = farOf(i, lens); if (d > handOver(planted[i].H, uniforms.uOwnFrom.value) * reach + FADE || !inView(i)) { seenD[q] = -1; continue; } seenD[q] = d; if (isBush(planted[i].row) ? ++b > CAP.bush : ++m > most) { end = Math.max(1, (candD[q] - 3) * lens - FADE); stop = q; break; } }
    if (!jump) end = Math.min(end, uniforms.uOwn.value > 400 ? 1e4 : uniforms.uOwn.value * 1.01); uniforms.uOwn.value = end;
    for (let q = 0; q < stop; q++) {
      const d = seenD[q]; if (d < 0) continue; const i = cand[q], t = planted[i], hand = Math.min(handOver(t.H, uniforms.uOwnFrom.value) * reach, end); if (d > hand + FADE) continue;
      if (isBush(t.row)) { if (nBush < CAP.bush) copy(C, nBush++, i); } else if (d < Math.min(handOver(t.H), end) * NEAR_SHARE && nNear < first) copy(A, nNear++, i); else if (nMid < CAP.mid) copy(B, nMid++, i);
    }
    for (let q = 0; q < lowN; q++) { const i = low[q], o = i * REC; ball.center.set(data[o], data[o + 1] + 0.4, data[o + 2]); ball.radius = 1.4; if (planes.intersectsSphere(ball)) copy(D, nHerb++, i); }
    near.userData.seen = nNear; mid.userData.seen = nMid; bush.userData.seen = nBush; herb.userData.seen = nHerb;
    if (nNear) send(A, nNear); if (nMid) send(B, nMid); if (nBush) send(C, nBush); if (nHerb) send(D, nHerb);
  }
  /** Leans a tree: x and z are metres sideways per metre of height. */
  const pose = (i, leanX, leanZ) => { const o = i * REC, t = planted[i]; t.leanX = data[o + 8] = leanX; t.leanZ = data[o + 9] = leanZ; const [m, n] = place[i] ?? []; if (m) { const b = m.geometry.attributes.iA.data; b.array[n * REC + 8] = leanX; b.array[n * REC + 9] = leanZ; b.updateRanges.length = 0; b.needsUpdate = true; } stale = true; };
  const record = (i) => { const t = planted[i]; return { x: t.x, y: t.y, z: t.z, height: t.H, crown: t.R, kind: ROWS[t.row].kind, row: t.row, yaw: t.yaw }; };
  /** Detail step: how far the trees keep their own shape. */
  function setDetail(to) { step = to; uniforms.uReach.value = { low: 0.55, medium: 0.8, high: 1 }[to] ?? 1; uniforms.uCut.value = to === "low" ? 0.5 : 0.03; stale = true; }

  /** Far pictures alone, for woods on hills. They turn to the camera and never become trees. */
  function pictures(list, name = "Far woods") {
    const by = new Map(); for (const t of list) { const row = t.at == null ? choose(t.kind, t.use ?? null, t.r ?? 0.5) : rowOf(t.kind, t.at), sheet = FAR[row]?.sheet; if (!sheet) continue; const g = individual(row); uniforms.uRow.value[row].set(g.n, g.H, g.R, g.lead); (by.get(sheet) ?? by.set(sheet, []).get(sheet)).push([t, row, g]); }
    const out = new THREE.Group(); out.name = name;
    for (const [sheet, items] of by) {
      const b = new THREE.InstancedInterleavedBuffer(new Float32Array(items.length * REC), REC); items.forEach(([t, row, g], n) => b.array.set([t.x, t.y, t.z, (t.height ?? g.H) / g.H, t.yaw ?? 0, row, (t.tint ?? 0) + toneOf(row)[0], (t.light ?? 1) * toneOf(row)[1], 0, 0, t.crowd ?? 0.6, 1], n * REC));
      const g = dress(new THREE.InstancedBufferGeometry(), new Uint16Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0]), new Uint16Array([0, 1, 2, 1, 3, 2]), b), own = { ...farUniforms[sheet], uAll: { value: 1 } }; g.instanceCount = items.length; g.userData.faces = items.length * 2;
      g.boundingBox = new THREE.Box3(); for (const [t] of items) g.boundingBox.expandByPoint(new THREE.Vector3(t.x, t.y, t.z)); g.boundingBox.expandByScalar(16); g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      const m = new THREE.Mesh(g, farMat(sheet, own)); m.name = `${name} ${sheet}`; m.userData.skipShadowCast = true; m.receiveShadow = false; m.matrixAutoUpdate = false; m.onBeforeRender = (_r, _s, cam) => { cam.getWorldPosition(uniforms.uEye.value); }; out.add(m);
    }
    return out;
  }
  /** What the trees within `reach` m of the road do to the ground: [x, z, radius, how closed]. */
  const crowns = (reach, gap) => planted.filter((t) => !ROWS[t.row].herb && gap(t.x, t.z) < reach).map((t) => [t.x, t.z, Math.max(1.5, isBush(t.row) ? t.R : Math.min(7, t.R * (1.25 + 0.75 * t.crowd))), 0.25 + 0.55 * t.crowd]);
  /** Metres from the trunk of thing i to the tip of its lowest boughs in the direction `way` (radians, x to z). */
  const reach = (i, way) => { const t = planted[i]; return reachTo(t.row, t.k, t.yaw, way); };
  const forest = { group, reach, crowns, plant, finish, focus, pose, record, setDetail, pictures, uniforms, get count() { return planted.length; }, get planted() { return planted; }, seen: () => ({ near: near?.userData.seen ?? 0, mid: mid?.userData.seen ?? 0, bush: bush?.userData.seen ?? 0, herb: herb?.userData.seen ?? 0, shade: shade?.userData.seen ?? 0 }) };
  return forest;
}
/** Herbs and ferns end here (m). */
export const HERB_FAR = 62;
export { seeded };
