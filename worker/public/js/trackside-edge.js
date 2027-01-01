// The last half metre of road and the first metre beside it, and what lies on the road:
// worn line, crumbling margin or concrete edging, skid marks, repairs, tar, drains.
// The physics gives full grip to 1.35 m beyond the edge, so everything that looks paved ends well inside that.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere } from "./lighting.js";
import { tracksideTexture } from "./trackside-tex.js";

const hash = (a, b = 0) => { const x = Math.sin(a * 127.1 + b * 311.7 + 5.1) * 43758.5453; return x - Math.floor(x); };
/** Where the rows of the edge run, m from the edge of the road (negative = on the road). The picture is 2 m across. */
export const EDGE_ROWS = [-0.46, -0.02, 0.18, 0.55, 1.0, 1.54];
const EDGE_LONG = 16; // m of road one picture covers

/** Material of the edge ribbon. wetMarking = the shared rain puddles of painted road markings; town: cobbles follow behind the edging, no soil. */
export function edgeMaterial(biome, wetMarking, town = false) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: tracksideTexture("edge"), roughness: 0.80, metalness: 0, envMapIntensity: 0.5,
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  mat.customProgramCacheKey = () => `TracksideEdge_10_${biome === "moab" ? "d" : "m"}${town ? "t" : ""}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEdgeNoise = { value: tracksideTexture("zinc") };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aRim;\nvarying vec3 vEdge;\nvarying vec3 vBow;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvEdge = vec3(uv, aRim.x);\nvBow = aRim.yzw;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform sampler2D uEdgeNoise;
varying vec3 vEdge;
varying vec3 vBow; // station, bow of the curve between two stations (m x 4), kerb on this side
        // Soft spots without corners, for the soil
        float eHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float eSpots(vec2 p) { vec2 i = floor(p), f = fract(p); f *= f * (3.0 - 2.0 * f); return mix(mix(eHash(i), eHash(i + vec2(1.0, 0.0)), f.x), mix(eHash(i + vec2(0.0, 1.0)), eHash(i + vec2(1.0)), f.x), f.y) * 2.0 - 1.0; }`)
      .replace("#include <map_fragment>", /* glsl */ `
        // The road is built of straight pieces 2.5 m long; what is painted along it follows the curve through their ends
        float eTurn = fract(vBow.x), eAcross = vEdge.y - 0.5 * vBow.y * eTurn * (1.0 - eTurn);
        float eRim = step(0.5, vEdge.z), eOut = eAcross * 2.0 - 0.46;
        vec2 eUv = vec2(vEdge.x, (clamp(eAcross, 0.004, 0.996) + 1.0 - eRim) * 0.5), eStep = vec2(vEdge.x, vEdge.y * 0.5);
        vec4 eTex = textureGrad(map, eUv, dFdx(eStep), dFdy(eStep));
        diffuseColor *= eTex;`)
      .replace("#include <color_fragment>", /* glsl */ `#include <color_fragment>
        vec4 eBig = texture2D(uEdgeNoise, vAtmoWorldPos.xz * 0.017), eMid = texture2D(uEdgeNoise, vAtmoWorldPos.zx * 0.083);
        float eShift = (eBig.g + eMid.g) - 0.76, eSoil = smoothstep(0.30, 0.62, eOut);
        // No two stretches alike: the line is fresher here and thinner there, the grass comes closer or stays away
        // The line is painted over for every race, but the wear of the last one shows through: cracks, chips and grey tyre strokes
        float eLine = smoothstep(-0.345, -0.330, eOut) * (1.0 - smoothstep(-0.150, -0.135, eOut)), eRubbed = 0.30 + 0.55 * smoothstep(0.30, 0.66, eBig.b * 0.75 + eMid.b * 0.25);
        // Paint with a film of dust has the colour of pale sand: the lamps of lighting.js would take its light away in rags
        #define LAMP_PAINT eLine
        diffuseColor = mix(diffuseColor, vec4(mix(vec3(0.80, 0.80, 0.78), vec3(0.34), 0.36 * eRubbed) * (0.92 + 0.08 * eTex.g), 0.96), eLine * (0.62 - 0.50 * eRubbed));
        // The soil thins out in patches of two metres, half a metre and a hand, and is gone before the ribbon ends
        vec2 eAt = vAtmoWorldPos.xz; float eWide = eSpots(eAt * 0.53 + 7.3), eHand = eSpots(eAt * 11.0) * (1.0 - smoothstep(0.35, 1.0, max(fwidth(eAt.x), fwidth(eAt.y)) * 11.0)), eRag = 0.46 * eWide + 0.36 * eSpots(eAt * 2.3) + 0.24 * eHand;
        diffuseColor.a = mix(diffuseColor.a, smoothstep(0.0, 0.55, diffuseColor.a * 0.6 + 0.44 - 0.86 * eOut + 0.62 * eRag) * (1.0 - smoothstep(1.18, 1.46, eOut)), eSoil);
        diffuseColor.rgb *= 1.0 + mix(eShift * 0.55, 0.30 * eRag + 0.22 * eHand - 0.10, eSoil);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.70, 0.61, 0.49), eSoil * smoothstep(-0.35, 0.55, eSpots(eAt * 1.7 + 3.1) + 0.5 * eHand));
        // Behind the line a kerb takes the place of margin and soil
        diffuseColor.a *= 1.0 - clamp(vBow.z * 2.0, 0.0, 1.0) * smoothstep(0.02, 0.10, eOut);
        ${town ? "diffuseColor.a *= 1.0 - smoothstep(0.402, 0.402 + max(fwidth(eOut), 0.006), eOut);" : ""}
        ${biome === "moab" ? `diffuseColor.rgb *= mix(vec3(1.0), vec3(1.62, 1.38, 1.22), clamp(eSoil + 0.30 * step(0.0, eOut), 0.0, 1.0));
        // The wind blows sand across the line in thin tongues, grain by grain
        float eSand = (1.0 - eSoil) * smoothstep(-0.46, -0.34, eOut) * smoothstep(-0.10, 0.70, 0.50 * eWide + 0.42 * eSpots(vec2(vEdge.x * 13.0 + eOut * 2.0, eOut * 7.0)) + 0.30 * eHand);
        diffuseColor = mix(diffuseColor, vec4(0.42, 0.325, 0.22, 0.94), 0.72 * eSand);` : ""}`)
      .replace("#include <roughnessmap_fragment>", /* glsl */ `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, max(roughnessFactor, 0.72), eSoil);`);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true, dualCascade: true, aerialPerspective: true,
      cloudStrength: 0.62, farFadeStart: 150.0, farFadeEnd: 220.0,
    });
    wetMarking(shader, { edge: true }); // Fade the pool where paving gives way to soil.
  };
  mat.userData.wet = (w) => {
    mat.roughness = 0.80 - 0.60 * w;
    mat.envMapIntensity = 0.5 + 0.9 * w;
    mat.color.setScalar(1 - 0.46 * w);
  };
  return mat;
}

/**
 * Edge ribbon on both sides of a closed road. at(station, side, out) returns { x, z, roadY, terrY } beside the road,
 * on(station, lat) a point of the road surface, kerb(station, side) whether one lies there. Stations follow each other so that the ribbon can be culled in spans.
 */
export function edgeGeometry({ n, distance, half, at, on, rim, kerb = () => false }) {
  const M = EDGE_ROWS.length, row = M * 2, pos = new Float32Array((n + 1) * row * 3), uv = new Float32Array((n + 1) * row * 2), kind = new Float32Array((n + 1) * row * 4), idx = [];
  const lateral = new Float32Array((n + 1) * row);
  const whole = Math.max(1, Math.round(distance[n] / EDGE_LONG)) / distance[n];
  for (let i = 0; i <= n; i++) {
    const s = i % n;
    for (let k = 0; k < 2; k++) {
      const side = k ? 1 : -1, rimHere = rim(s, side) ? 1 : 0, kerbHere = kerb(s, side) ? 1 : 0;
      // How far the curve through the stations bows out of the straight edge: half the second difference, at its fullest a quarter of it
      const e = (j) => on((s + j + n) % n, side * half((s + j + n) % n), 0), a = e(-1), b = e(0), c = e(1), d = on(s, side * (half(s) - 1), 0);
      const bow = -0.5 * [0, 1, 2].reduce((sum, q) => sum + (a[q] + c[q] - 2 * b[q]) * (b[q] - d[q]), 0);
      for (let m = 0; m < M; m++) {
        const out = EDGE_ROWS[m], v = i * row + k * M + m;
        let x, y, z;
        if (m === 0) [x, y, z] = on(s, side * (half(s) + out), 0.011);
        else {
          const p = at(s, side, out);
          x = p.x; z = p.z;
          y = m === 1 ? p.roadY + 0.003 : m === 2 ? Math.max(p.terrY + 0.010, p.roadY * 0.65 + p.terrY * 0.35) : p.terrY + (m === M - 1 ? 0.004 : 0.008);
        }
        pos.set([x, y, z], v * 3);
        uv.set([distance[i] * whole + k * 0.37, (out - EDGE_ROWS[0]) / 2], v * 2);
        kind.set([rimHere, i, bow, kerbHere], v * 4);
        lateral[v] = side * (1 + out / half(s));
      }
    }
    if (i === n) continue;
    for (let k = 0; k < 2; k++) for (let m = 0; m < M - 1; m++) {
      const a = i * row + k * M + m, b = a + row;
      if (k) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setAttribute("aRim", new THREE.BufferAttribute(kind, 4));
  g.setAttribute("aRoadFraction", new THREE.BufferAttribute(lateral, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
export const EDGE_FACES = (EDGE_ROWS.length - 1) * 4; // per station

/** Pictures in the marks atlas, 2048 x 1024: [u0, v0, u1, v1], u along the road. */
const cell = (x0, y0, x1, y1) => [x0 / 2048, 1 - y1 / 1024, x1 / 2048, 1 - y0 / 1024];
// The fourth strip of the picture, a tyre that stutters, looked like a dashed line from afar
const SKIDS = [0, 1, 2].map((k) => cell(1, k * 64 + 1, 2047, k * 64 + 63));
const JOINT = cell(0, 257, 2048, 319), SEALED = cell(0, 321, 2048, 383);
const REPAIR = [cell(1, 385, 205, 895), cell(205, 385, 820, 895), cell(820, 385, 1023, 895)]; // 1 m with the first cut, 3 m of surface, 1 m with the last cut
const LID = cell(1025, 385, 1279, 639), GRATE = cell(1281, 385, 1791, 639), SPILL = cell(1793, 385, 2047, 639), CRACK = cell(1025, 641, 2047, 895), CROSS = cell(1, 897, 2047, 1023);

/** A starting place, 2.55 m wide and 3.1 m long: paint worn off the tops of the stones, dulled where every car drives through it. */
export function gridBoxTexture() {
  const N = 384, c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d"), img = g.createImageData(N, N), d = img.data;
  const at = (x, y, k) => { const v = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); };
  const noise = (x, y, k) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    return (at(i, j, k) * (1 - u) + at(i + 1, j, k) * u) * (1 - v) + (at(i, j + 1, k) * (1 - u) + at(i + 1, j + 1, k) * u) * v;
  };
  const soft = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
    const x = (px / N - 0.5) * 2.55, y = (py / N) * 3.1, wob = (noise(px / 23, py / 23, 1) - 0.5) * 0.012;
    const bar = Math.min(y - 0.20, 0.36 - y, 1.13 - Math.abs(x)), arm = Math.min(y - 0.20, 1.42 - y, Math.abs(x) - 0.99, 1.13 - Math.abs(x)), tick = Math.min(y - 0.52, 0.60 - y, 0.22 - Math.abs(x));
    const white = Math.max(bar, arm), inside = soft(-0.006, 0.006, Math.max(white, tick) + wob);
    if (inside <= 0) continue;
    const track = Math.exp(-(((Math.abs(x) - 0.80) / 0.17) ** 2)) * (0.55 + 0.45 * noise(px / 7, py / 60, 2)), old = noise(px / 46, py / 46, 3), stone = noise(px / 2.1, py / 2.1, 4) * 0.62 + noise(px / 5.3, py / 5.3, 5) * 0.38;
    const gone = soft(0.60, 0.86, stone + 0.16 * (old - 0.5) + 0.12 * track), dull = Math.min(1, 0.10 + 0.22 * old + 0.80 * track), k = (py * N + px) * 4;
    const rgb = tick > white ? [206, 168, 44] : [226, 225, 218];
    for (let i = 0; i < 3; i++) d[k + i] = rgb[i] + ([58, 57, 56][i] - rgb[i]) * dull;
    d[k + 3] = 255 * inside * (0.94 - 0.80 * gone);
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Everything flat on the road as one mesh, sorted along it. Returns null for a road without any. */
export function marksGeometry({ n, distance, half, on, turns = [], grid = [], lineOff = null, city = false, rim, kerb = () => false, joints = true, seed = 1 }) {
  const strips = [], step = distance[n] / n, wrap = (s) => ((s % n) + n) % n;
  /** A strip along the road from station s, `long` metres, at lat (m from the middle, may drift) */
  const along = (s, long, lat0, lat1, wide, uv, lift = 0.008, show = 1) => strips.push({ s: wrap(Math.floor(s)), from: s, long, lat0, lat1, wide, uv, lift, show });
  turns.forEach((turn, t) => {
    if (turn.peak < 0.006) return;
    const hard = Math.min(1, turn.peak / 0.03), count = Math.round(2 + 4 * hard), reach = 34 + 66 * hard;
    // One wheel locked here for good; the others are long pale strokes that later cars have half covered
    for (let k = 0; k < count; k++) {
      const s = turn.start - (reach * (0.15 + 0.85 * hash(t, k))) / step, long = 16 + 30 * hash(k, t) * (0.4 + 0.6 * hard), show = k ? 0.35 + 0.35 * hash(t + 6, k) : 1;
      const mid = (lineOff ? lineOff[wrap(Math.round(s + long / step))] : 0) + (hash(t + 3, k) - 0.5) * half(wrap(Math.round(s))) * 0.7, drift = (hash(k, t + 9) - 0.5) * 0.9, u = SKIDS[Math.floor(hash(k + 5, t) * 3)];
      if (Math.abs(mid) > half(wrap(Math.round(s))) - 1.6) continue;
      along(s, long, mid - 0.80, mid - 0.80 + drift, 0.32, u, 0.008, show);
      if (hash(k, t + 4) < 0.62) along(s + 0.4 * hash(k), long * (0.7 + 0.3 * hash(t, k + 2)), mid + 0.80, mid + 0.80 + drift, 0.32, SKIDS[Math.floor(hash(k + 8, t) * 3)], 0.008, show * 0.8);
    }
    // Out of the corner on the throttle: long thin marks that leave the line and run out towards the outside, each on its own way
    if (turn.peakIdx == null) return;
    for (let k = 0, m = Math.round(4 + 8 * hard); k < m; k++) {
      const s = turn.peakIdx + (-12 + 70 * hash(k, t + 21)) / step, long = 26 + 44 * hash(t + 22, k), end = wrap(Math.round(s + long / step)), room = half(end) - 1.0;
      const from = (lineOff ? lineOff[wrap(Math.round(s))] : 0) + (hash(k + 23, t) - 0.5) * 2.6, to = Math.max(-room, Math.min(room, turn.direction * room * (0.25 + 0.75 * hash(t, k + 24)))), show = 0.28 + 0.40 * hash(k, t + 25);
      if (Math.abs(from) > half(wrap(Math.round(s))) - 1.6) continue;
      along(s, long, from - 0.80, Math.max(-room - 0.4, to - 0.80), 0.32, SKIDS[k % 3], 0.008, show);
      if (hash(k, t + 26) < 0.7) along(s, long, from + 0.80, Math.min(room + 0.4, to + 0.80), 0.32, SKIDS[(k + 1) % 3], 0.008, show * 0.8);
    }
  });
  // Every start leaves its rubber: from the rear wheels of each place on the grid, blackest where the car stood
  grid.forEach(({ s, lat }, k) => {
    for (const side of [-0.80, 0.80]) for (let pass = 0; pass < 2; pass++) {
      const off = (hash(k + side, pass) - 0.5) * 0.24;
      along(s - (3.1 - 0.4 * pass) / step, 9 + 13 * hash(pass, k + side + 3), lat + side + off, lat + side + off + (hash(k, pass + 5) - 0.5) * 0.7, 0.36, SKIDS[(k + pass) % 3], 0.0075);
    }
  });
  // Joint between two lanes of the paver: straight, nearly closed, sealed again here and there
  for (let s = 0, k = 0; s < n; k++) {
    const long = 8 * (3 + Math.floor(hash(seed, k) * 6)), lat = (hash(k, 3) < 0.5 ? -1 : 1) * half(wrap(s)) / 3, open = hash(k, seed);
    if (open < 0.62) for (let m = 0; m < long; m += 8) along(s + m / step, 8, lat, (s + (m + 8) / step >= n ? lat : Math.sign(lat) * half(wrap(Math.round(s + (m + 8) / step))) / 3), 0.5, open < 0.14 ? SEALED : JOINT, 0.007, 0.35 + 0.3 * hash(k, 4));
    s += Math.round((long + 14 + 50 * hash(k, 6)) / step);
  }
  // Damage is rare and never two kinds in one place: a cut-out filled again, a crack that branches, a stain
  for (let s = 9 + Math.round((60 * hash(seed, 20)) / step), k = 0; s < n; k++) {
    const h = half(wrap(s)), kind = hash(k, 21 + seed), side = hash(k, 23) < 0.5 ? -1 : 1;
    let long = 5;
    if (kind < 0.42 && !joints) long = 0; // a living road's patches and joints are felt, so they come from its file
    else if (kind < 0.42) {
      // As wide as the lane the paver laid and as long as the money lasted, or a small one round a pipe
      const lane = hash(k, 22) < 0.55, wide = lane ? h * 0.63 : 1.1 + 0.9 * hash(k, 24), middle = lane ? side * h * 0.655 : side * h * (0.12 + 0.62 * hash(k, 26));
      long = 2 + 3 * (lane ? 3 + Math.floor(9 * hash(k, 27)) : hash(k, 28) < 0.5 ? 0 : 1);
      along(s, 1, middle, middle, wide, REPAIR[0], 0.006);
      for (let m = 1; m < long - 1; m += 3) along(s + m / step, 3, middle, middle, wide, REPAIR[1], 0.006);
      along(s + (long - 1) / step, 1, middle, middle, wide, REPAIR[2], 0.006);
    } else if (kind < 0.68) along(s, long = 5.5 + 3 * hash(k, 29), side * h * (0.40 + 0.30 * hash(k, 30)), null, 1.4, CRACK, 0.006, 0.6);
    else if (kind < 0.80) { if (joints) strips.push({ s: wrap(s), from: s, across: true, wide: 0.62, uv: CROSS, lift: 0.007 }); }
    else along(s, long = 0.9, (hash(k, 32) - 0.5) * h * 1.3, null, 0.9, SPILL, 0.006);
    s += Math.round((long + (city ? 46 : 105) * (0.5 + hash(k, 25))) / step);
  }
  // Drains stand in the concrete edging, on the lower side of the road; lids are a thing of streets
  for (let s = 4, k = 0; s < n; s += Math.round((city ? 24 : 34) / step), k++) {
    const side = on(wrap(s), -half(wrap(s)), 0)[1] < on(wrap(s), half(wrap(s)), 0)[1] ? -1 : 1;
    if (rim(wrap(s), side) && !kerb(wrap(s), side)) strips.push({ s: wrap(s), from: s, long: 0.9, lat0: side * (half(wrap(s)) + 0.20), wide: 0.34, uv: GRATE, lift: 0.014, flat: true });
    if (city && k % 2) strips.push({ s: wrap(s), from: s + 0.5, long: 0.9, lat0: (hash(k, 31) - 0.5) * half(wrap(s)) * 1.2, wide: 0.9, uv: LID, lift: 0.007, flat: true });
  }
  if (!strips.length) return null;
  strips.sort((a, b) => a.s - b.s);
  const pos = [], uvs = [], lateral = [], tint = [], idx = [], p = [0, 0, 0];
  let show = 1;
  const point = (f, lat, lift) => { // between two stations
    const a = wrap(Math.floor(f)), t = f - Math.floor(f), A = on(a, lat, lift), B = on((a + 1) % n, lat, lift);
    lateral.push(lat / (half(a) * (1 - t) + half((a + 1) % n) * t));
    tint.push(1, 1, 1, show);
    for (let i = 0; i < 3; i++) p[i] = A[i] + (B[i] - A[i]) * t;
    return p;
  };
  for (const q of strips) {
    const first = pos.length / 3, [u0, v0, u1, v1] = q.uv;
    show = q.show ?? 1;
    if (q.across) {
      const h = half(q.s) - 0.5, m = 8;
      for (let i = 0; i <= m; i++) for (const e of [0, 1]) { pos.push(...point(q.from + ((e - 0.5) * q.wide) / step, -h + (2 * h * i) / m, q.lift)); uvs.push(u0 + ((u1 - u0) * i) / m, v0 + (v1 - v0) * e); }
      for (let i = 0; i < m; i++) { const a = first + i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      continue;
    }
    const m = Math.max(1, Math.ceil(q.long / step)), lat1 = q.lat1 ?? q.lat0;
    for (let i = 0; i <= m; i++) for (const e of [0, 1]) {
      const t = i / m, lat = q.lat0 + (lat1 - q.lat0) * t * t;
      pos.push(...point(q.from + (q.long * t) / step, lat + (e - 0.5) * q.wide, q.lift));
      uvs.push(u0 + (u1 - u0) * t, v0 + (v1 - v0) * e);
    }
    for (let i = 0; i < m; i++) { const a = first + i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uvs), 2));
  g.setAttribute("aRoadFraction", new THREE.Float32BufferAttribute(lateral, 1));
  g.setAttribute("color", new THREE.Float32BufferAttribute(tint, 4)); // how much of a mark is left
  g.setIndex(pos.length / 3 > 65535 ? new THREE.BufferAttribute(new Uint32Array(idx), 1) : idx);
  g.computeVertexNormals();
  return g;
}

const TRAM_ROWS = [2.9, 3.5, 4.1, 4.7, 5.3]; // m from the edge of the road, behind the wall of a street circuit
export const TRAM_FACES = (TRAM_ROWS.length - 1) * 2; // per station
/** The tram line that shares the street, wherever the road runs straight enough for one. Null when it never does. */
export function tramGeometry({ n, distance, kappa, at }) {
  const step = distance[n] / n, runs = [], pos = [], uv = [], idx = [], M = TRAM_ROWS.length;
  let first = 0;
  while (first < n && Math.abs(kappa[first]) < 0.02) first++;
  for (let k = 1, from = -1; k <= n; k++) {
    const calm = k < n && Math.abs(kappa[(first + k) % n]) < 0.02;
    if (calm && from < 0) from = k;
    if (!calm && from >= 0) { if ((k - from) * step > 90) runs.push([first + from, k - from]); from = -1; }
  }
  runs.sort((a, b) => b[1] - a[1]).slice(0, 3).forEach(([s, long], r) => {
    const side = r % 2 ? -1 : 1;
    for (let i = 0; i <= long; i++) {
      const v = pos.length / 3;
      for (let m = 0; m < M; m++) {
        const p = at((s + i) % n, side, TRAM_ROWS[m]);
        pos.push(p.x, p.terrY + 0.012, p.z);
        uv.push((i * step) / 3.2, m / (M - 1));
        if (i === long || m === M - 1) continue;
        const a = v + m, b = a + M;
        if (side > 0) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  });
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uv), 2));
  // Trams share the marking material. Their whole bed lies beyond the edge.
  g.setAttribute("aRoadFraction", new THREE.BufferAttribute(new Float32Array(pos.length / 3).fill(1), 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Cross-section of a flat painted kerb: m from the edge of the road, height above the ground, place in the kerb picture. */
export const PAINT_ROWS = [[-0.03, 0.004, 0.05], [0.07, 0.024, 0.16], [0.58, 0.032, 0.50], [1.06, 0.027, 0.83], [1.14, -0.08, 0.98]];
/** The same on a living road, as its kernel has the slab (surface_relief.c): it lies on the shoulder, falls by 13.7 % where the
 *  shoulder falls by 14.7, and goes back to the ground over its last 30 cm. The height is the one above the shoulder. */
const slabHigh = (d) => { const t = Math.max(0, Math.min(1, d / 0.12)); return 0.008 * t * t * (3 - 2 * t) + (SHOULDER_FALL - 0.137) * Math.max(0, d); };
export const SHOULDER_FALL = 1.175 / 8;
export const SLAB_ROWS = [0.80, 0.875, 0.95, 1.025, 1.10].reduce((rows, d) => {
  const t = (1.10 - d) / 0.30;
  return [...rows, [d, slabHigh(d), 0.70 + (d - 0.80) * 0.92, t * t * (3 - 2 * t)]];
}, [[-0.03, 0.004, 0.05, 1], [0.06, slabHigh(0.06), 0.11, 1], [0.12, slabHigh(0.12), 0.18, 1], [0.58, slabHigh(0.58), 0.50, 1]]);
/**
 * Flat painted kerbs of the faster corners, as on a Grand Prix circuit: inside at the apex, outside at the turn-in and on the way out.
 * Paint only: the physics knows the raised ones (raised(s)), and beside those and in the pit area (clear(s)) none is painted.
 * Returns runs { start, len, sign }, sign as in edgeGeometry's side (+1 = left of the road).
 */
export function paintedKerbs({ n, distance, kappa, turns, raised, clear = () => false }) {
  const step = distance[n] / n, st = (m) => Math.round(m / step), on = [new Uint8Array(n), new Uint8Array(n)], runs = [];
  for (const { start, peak, peakIdx, direction } of turns) {
    const inside = direction > 0 ? 0 : 1, top = (peakIdx - start + n) % n, bend = (j) => direction * kappa[(start + j + n) % n];
    let len = top + 1; // counted here: a turn over the finish line is cut off in the list
    while (len < n / 2 && bend(len) > 0.006) len++;
    const mark = (k, a, b) => { for (let j = a; j <= b; j++) on[k][(start + j + 2 * n) % n] = 1; };
    let a = top, b = top;
    while (a > 0 && top - a < st(45) && bend(a - 1) > 0.62 * peak) a--;
    while (b < len - 1 && b - top < st(45) && bend(b + 1) > 0.62 * peak) b++;
    mark(inside, Math.min(a, top - st(8)), Math.max(b, top + st(8)));
    if (peak < 0.009) continue; // flat out: the car never needs the outside
    mark(1 - inside, Math.max(b, len - st(22)), Math.max(b, len - st(22)) + st(52));
    if (peak > 0.012) mark(1 - inside, -st(20), st(6));
  }
  const away = st(14);
  for (let s = 0; s < n; s++) {
    if (clear(s)) on[0][s] = on[1][s] = 0;
    if (raised(s)) for (let j = -away; j <= away; j++) on[0][(s + j + n) % n] = on[1][(s + j + n) % n] = 0;
  }
  for (const k of [0, 1]) {
    let first = 0;
    while (first < n && on[k][first]) first++;
    if (first === n) continue;
    for (let i = 1, from = -1; i <= n; i++) {
      const here = i < n && on[k][(first + i) % n];
      if (here && from < 0) from = i;
      else if (!here && from >= 0) { if (i - from >= st(12)) runs.push({ start: (first + from) % n, len: i - from, sign: k ? 1 : -1 }); from = -1; }
    }
  }
  return runs.sort((p, q) => p.start - q.start);
}

/** Where the edging is concrete: in towns, along the start straight and beside kerbs, elsewhere now and then. */
export function rimRule({ n, distance, city, kerbAt }) {
  const beside = [new Uint8Array(n), new Uint8Array(n)], step = distance[n] / n, pad = Math.ceil(9 / step), start = Math.ceil(120 / step);
  for (let s = 0; s < n; s++) for (const k of [0, 1]) {
    if (city || s < start * 0.6 || s > n - start) beside[k][s] = 1;
    if (kerbAt(s, k ? 1 : -1)) for (let j = -pad; j <= pad; j++) beside[k][(s + j + n) % n] = 1;
  }
  return (s, side) => beside[side > 0 ? 1 : 0][s] === 1;
}
