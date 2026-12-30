// The ground beside the road: short turf with worn edges, straw, clover and bare earth, the needles under a wood, and
// what stands up from it close by: mown grass, the strip nobody mows under the rail, loose stones, torn turf where cars
// went wide. Colour and wear come from one piece of GLSL for the ground and for the blades, so no edge is seen where
// the blades end.
import * as THREE from "../vendor/three.module.js";
import { SKYFILL, seeded } from "./nature-grow.js";
import { layersOf } from "./nature-trees.js";
import { PROP_NAMES, propGeometry } from "./nature-props.js";

const step01 = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const SHOULDER = 8, FAR_LANE = 60; // m: width of the strip beside the asphalt (track file), and what counts as far from it
export const GROUND_REACH = { turf: 27, rough: 46, stones: 20, litter: 75, props: 95 };

/** Linear colours: grass, its deep and its straw tone, earth, stones, needles. Measured against photographs of circuits. */
export const TONES = {
  alpine: { grass: [0.054, 0.063, 0.026], deep: [0.035, 0.046, 0.020], straw: [0.124, 0.107, 0.055], earth: [0.092, 0.068, 0.043], stone: [0.200, 0.186, 0.162], litter: [0.050, 0.034, 0.020], strawy: 0.25 },
  eifel: { grass: [0.047, 0.061, 0.025], deep: [0.031, 0.043, 0.019], straw: [0.112, 0.100, 0.051], earth: [0.078, 0.058, 0.037], stone: [0.170, 0.162, 0.145], litter: [0.044, 0.030, 0.018], strawy: -0.35 },
  moab: { grass: [0.365, 0.232, 0.148], deep: [0.265, 0.146, 0.088], straw: [0.470, 0.350, 0.245], earth: [0.300, 0.176, 0.108], stone: [0.390, 0.285, 0.210], litter: [0.150, 0.105, 0.070], strawy: 0.0 },
};
const TURF_MEAN = [0.0578, 0.0793, 0.0263], LITTER_MEAN = [0.062, 0.046, 0.032], SAND_MEAN = [0.300, 0.215, 0.150], STONE_MEAN = 0.588;

/**
 * The blue sky fills the shade, but what it falls on lies among sunlit ground and throws that light on. When the sun is low
 * the open sky is nearly cyan: without this, sand in the shade turns green.
 */
export const GROUND_SKY = { warm: [1.10, 1.0, 0.84], share: 0.74, low: [0.36, 0.66] };
/** The same sum as in the shader, for tests: light [r, g, b] from above, sine of the sun's height, how clear its disc is. */
export function skyOnGround(light, sunHigh, sunDisc) {
  const ease = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); }, k = GROUND_SKY.share * (1 - ease(...GROUND_SKY.low, sunHigh)) * ease(-0.02, 0.08, sunHigh) * sunDisc, grey = 0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2];
  return light.map((v, i) => (v + (grey * GROUND_SKY.warm[i] - v) * k) * SKYFILL);
}
const SKY_ON_GROUND = /* glsl */ `
  vec3 groundSky(vec3 light, float sunHigh, float sunDisc) {
    float k = ${GROUND_SKY.share} * (1.0 - smoothstep(${GROUND_SKY.low[0]}, ${GROUND_SKY.low[1]}, sunHigh)) * smoothstep(-0.02, 0.08, sunHigh) * sunDisc;
    return mix(light, dot(light, vec3(0.2126, 0.7152, 0.0722)) * vec3(${GROUND_SKY.warm.map((v) => v.toFixed(2)).join(", ")}), k) * ${SKYFILL.toFixed(2)};
  }`;
const SHARED = /* glsl */ `
  uniform vec3 uGrassTone, uGrassDeep, uGrassStraw;
  uniform float uStrawy;
  // The noise picture holds soft grey-green spots; here they become numbers about zero with a spread of one
  vec2 spots(vec3 s) { return vec2((s.g - 0.708) * 12.5, (s.r * 1.783 - s.b * 2.141) * 9.0); }
  vec3 grassTone(vec2 broad, vec2 macro, vec2 detail, out float straw) {
    straw = smoothstep(-0.2, 2.1, broad.x * 0.55 + macro.y * 0.45 + detail.x * 0.55 + uStrawy);
    vec3 c = mix(uGrassTone, uGrassDeep, smoothstep(-0.6, 1.8, macro.x * 0.8 - broad.y * 0.5));
    return mix(c, uGrassStraw, straw * 0.62) * (1.0 + 0.07 * detail.y + 0.05 * macro.x);
  }
  // Mown up and down along the road: every other stripe, two metres wide, leans towards the eye and is the darker one
  float mownStripe(float edge, float soft) {
    float row = edge * 0.25, s = max(0.05, soft * 0.4);
    return (smoothstep(-s, s, 0.25 - abs(fract(row) - 0.5)) * 2.0 - 1.0) * (1.0 - smoothstep(0.15, 0.4, s)) * (1.0 - smoothstep(30.0, 42.0, edge));
  }
  // How bare the ground is, before the single blades decide: edge = m from the asphalt, torn = 0..1 along the road
  float bareGround(float edge, float torn, vec2 broad, vec2 macro, vec2 detail, vec2 fine) {
    float rim = 1.0 * exp(-max(edge, 0.0) / max(0.12, 0.46 + 0.16 * detail.x + 0.55 * torn));
    float patches = smoothstep(1.25, 2.6, macro.x * 0.55 + detail.x * 0.75 - broad.x * 0.35) * 0.55;
    float wide = torn * smoothstep(-0.7, 1.4, detail.x * 0.8 + fine.x * 0.45 + 1.1 - edge * 0.55);
    return rim + patches + wide * 0.95 + 0.10 * fine.x;
  }`;

/** Walls, tyre stacks and bollards: is a point within `room` m of one? barriers: circles and turned boxes, bollards: circles. */
export function exclusions({ barriers = [], bollards = [] } = {}, cell = 12) {
  const cells = new Map(), key = (a, b) => a * 100003 + b, most = 0.6;
  const put = (x, z, reach, o) => { for (let a = Math.floor((x - reach) / cell); a <= Math.floor((x + reach) / cell); a++) for (let b = Math.floor((z - reach) / cell); b <= Math.floor((z + reach) / cell); b++) { const k = key(a, b), l = cells.get(k); if (l) l.push(o); else cells.set(k, [o]); } };
  for (const b of barriers) put(b.cx, b.cz, b.boundR + most, b); for (const b of bollards) put(b.x, b.z, b.r + most, { isCircle: true, cx: b.x, cz: b.z, r: b.r });
  return (x, z, room = 0) => { for (const b of cells.get(key(Math.floor(x / cell), Math.floor(z / cell))) ?? []) { const dx = x - b.cx, dz = z - b.cz; if (b.isCircle ? dx * dx + dz * dz < (b.r + room) ** 2 : Math.abs(dx * b.cosY - dz * b.sinY) < b.hx + room && Math.abs(dx * b.sinY + dz * b.cosY) < b.hz + room) return true; } return false; };
}

/** textures: { turf, strip } from assets.js; noise: the grass noise every turf material carries as its map. */
export function createGround({ track, kappa, kerbKappa, biome = "alpine", seed = 1, textures = null, noise = null, atmosphere = null, wind = { value: 0 }, car = { value: new THREE.Vector3() }, wet = { value: 0 } }) {
  const n = track.S, tone = TONES[biome] ?? TONES.alpine, dry = biome === "moab", r = seeded((seed ^ 0x51f15e37) >>> 0);
  const vec = (a) => ({ value: new THREE.Vector3(...a) });
  const uniforms = {
    uGrassTone: vec(tone.grass), uGrassDeep: vec(tone.deep), uGrassStraw: vec(tone.straw), uStrawy: { value: tone.strawy }, uEarth: vec(tone.earth), uStone: vec(tone.stone), uLitter: vec(tone.litter),
    uTurfTile: { value: dry ? layersOf(textures?.sand?.image, 1, { srgb: true, name: "Sand" }) : layersOf(textures?.turf?.image, 3, { srgb: true, relief: true, name: "Turf and litter" }) }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunDisc: { value: 1 }, uFloorMap: { value: null }, uFloorBox: { value: new THREE.Vector3(0, 0, 1) },
  };
  const group = new THREE.Group(); group.name = "Ground cover";

  // ---- what every stretch of verge is like: where the grass begins, and how torn it is
  const V = (i, q) => { const k = (4 * (((i % n) + n) % n) + q) * 3; return [track.verts[k], track.verts[k + 1], track.verts[k + 2]]; };
  const dist = new Float64Array(n + 1); for (let i = 0; i < n; i++) { const a = track.center[i], b = track.center[(i + 1) % n]; dist[i + 1] = dist[i] + Math.hypot(b[0] - a[0], b[2] - a[2]); }
  const lane = [new Float32Array(n), new Float32Array(n)], torn = [new Float32Array(n), new Float32Array(n)], exits = [];
  // side 0 lies at the vertices 1 to 0, side 1 at 2 to 3; +1 where it is the inside of a bend with positive curvature
  const inner = (() => { const c = track.center[0], g = track.tangent[0], e = V(0, 1); return (e[0] - c[0]) * g[2] - (e[2] - c[2]) * g[0] > 0 ? [-1, 1] : [1, -1]; })();
  {
    const kerbed = new Uint8Array(n); for (let i = 0; i < n; i++) for (let d = -3; d <= 3; d++) if (Math.abs(kappa[(i + d + n) % n]) > kerbKappa) kerbed[i] = 1;
    const at = (i) => ((i % n) + n) % n, add = (side, i, from, to, much) => { for (let d = from; d <= to; d++) { const t = (d - from) / Math.max(1, to - from), k = at(i + d); torn[side][k] = Math.min(1, torn[side][k] + much * Math.sin(Math.PI * t) ** 0.7); } };
    let i = 0; while (i < n) {
      if (Math.abs(kappa[i]) < 0.009) { i++; continue; }
      let e = i, top = i; while (e < n && Math.abs(kappa[e]) >= 0.009 && Math.sign(kappa[e]) === Math.sign(kappa[i])) { if (Math.abs(kappa[e]) > Math.abs(kappa[top])) top = e; e++; }
      const long = dist[Math.min(n, e)] - dist[i], sharp = Math.min(1, Math.abs(kappa[top]) / 0.03), inside = inner[0] * Math.sign(kappa[top]) > 0 ? 0 : 1;
      if (long > 14) { const m = Math.round(n * 26 / dist[n]); add(inside, top, -Math.round(m * 0.45), Math.round(m * 0.55), (0.30 + 0.35 * r()) * sharp); if (r() < 0.8) { const much = (0.45 + 0.5 * r()) * (0.4 + 0.6 * sharp), from = Math.round(m * (0.1 + 0.4 * r())), to = from + Math.round(m * (0.8 + 0.9 * r())); add(1 - inside, e, from, to, much); exits.push({ side: 1 - inside, i: at(e + from), long: (to - from) * dist[n] / n, much }); } }
      i = e + 1;
    }
    // Here and there somebody has been off for no reason
    for (let k = 0, m = Math.round(dist[n] / 420); k < m; k++) { const a = Math.floor(r() * n), side = r() < 0.5 ? 0 : 1, l = 4 + Math.floor(r() * 9); add(side, a, 0, l, 0.35 + 0.4 * r()); if (r() < 0.6) exits.push({ side, i: a, long: 12 + 14 * r(), much: 0.5 }); }
    // Nothing grows on the green mats: neither behind the raised kerbs nor behind the painted ones (left and right of the road)
    const mat = (k, side) => { for (let d = -1; d <= 1; d++) if (track.painted?.[at(k + d) * 2 + 1 - side]) return true; return false; };
    for (let k = 0; k < n; k++) for (const side of [0, 1]) lane[side][k] = kerbed[k] || mat(k, side) ? 2.0 : 0;
    for (const a of lane) for (let pass = 0; pass < 2; pass++) { const c = a.slice(); for (let k = 0; k < n; k++) a[k] = (c[at(k - 1)] + 2 * c[k] + c[at(k + 1)]) / 4; }
  }

  /** Gives the land of the circuit its distance from the asphalt, corner by corner. */
  const measure = (geometry) => {
    const count = geometry.attributes.position.count; if (geometry.attributes.aLane || count < n * 4) return;
    const out = new Float32Array(count * 2); for (let v = 0; v < count; v++) out[v * 2] = FAR_LANE;
    for (let i = 0; i < n; i++) for (const side of [0, 1]) {
      const edge = 4 * i + 1 + side, far = 4 * i + side * 3, off = lane[side][i], w = torn[side][i];
      out[edge * 2] = -off; out[edge * 2 + 1] = w; out[far * 2] = SHOULDER - off; out[far * 2 + 1] = w;
      if (count >= n * 12 + 4) for (let row = 0; row < 4; row++) { const k = 4 * n + 8 * i + side * 4 + row, e = edge * 3, p = k * 3, a = track.verts; out[k * 2] = Math.min(FAR_LANE, Math.hypot(a[p] - a[e], a[p + 2] - a[e + 2]) - off); out[k * 2 + 1] = w; } // as torn as the strip: the two cross, and no edge may show there
    }
    geometry.setAttribute("aLane", new THREE.BufferAttribute(out, 2));
  };

  // ---------------------------------------------------------------- colour of the ground
  const BASE = "* microGrain * wetDark;", NIGHT = "diffuseColor.rgb *= mix(vec3(1.0), vec3(0.56, 0.62, 0.74)";
  /** Goes over a turf material after everything else has been hung on it: its colour replaces the plain turf under the fields. */
  const paint = (mat, { apron = false } = {}) => {
    if (!mat || mat.userData.ground || !(dry ? textures?.sand : textures?.turf)) return; mat.userData.ground = true;
    const compile = mat.onBeforeCompile, key = mat.customProgramCacheKey;
    mat.customProgramCacheKey = function () { return `${key?.call(this) ?? ""}_ground5`; };
    mat.onBeforeCompile = function (shader, renderer) {
      compile?.call(this, shader, renderer); const { uSunDir, uSunDisc, ...own } = uniforms; Object.assign(shader.uniforms, own);
      if (apron) shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aLane;\nvarying vec2 vLane;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvLane = aLane;");
      let f = shader.fragmentShader; if (!f.includes(BASE)) return;
      f = f.replace("uniform vec3 uTurfLush;", `uniform vec3 uTurfLush;\nuniform highp sampler2DArray uTurfTile;\nuniform sampler2D uFloorMap;\nuniform vec3 uEarth, uStone, uLitter, uFloorBox;\n${apron ? "varying vec2 vLane;" : ""}\n${SHARED}\n${SKY_ON_GROUND}`);
      f = f.replace(BASE, `${BASE}
      vec2 gBroad = spots(fieldBroad), gMacro = spots(fieldMacro), gDetail = spots(fieldDetail), gFine = spots(fieldFine), gAt = vTurfWorld.xz;
      vec2 gLane = ${apron ? "vLane" : `vec2(${FAR_LANE}.0, 0.0)`};
      // One tile laid twice, turned and scaled, so that nothing in it is met again
      vec4 gTile = mix(texture(uTurfTile, vec3(mat2(${dry ? "0.372, 0.086, -0.086, 0.372" : "0.608, 0.141, -0.141, 0.608"}) * gAt, 0.0)), texture(uTurfTile, vec3(mat2(-0.262, 0.343, -0.343, -0.262) * gAt + 0.37, 0.0)), smoothstep(-0.5, 0.5, gDetail.x + gFine.y * 0.4));
      float gStones = gTile.a * ${(1 / STONE_MEAN).toFixed(4)}, gStraw;
      vec3 gTone = grassTone(gBroad, gMacro, gDetail, gStraw), gBlade = gTile.rgb * vec3(${(dry ? SAND_MEAN : TURF_MEAN).map((v) => (1 / v).toFixed(3)).join(", ")});
      ${dry ? `
      // Dry country: sand and small stones, a dark crust in places, paler where water ran
      // Seen from afar the grains are gone and only the washes are left
      vec3 gGround = gTone * gBlade * (0.80 + 0.20 * gStones) * (1.0 + 0.06 * gBroad.y);
      gGround = mix(gGround, uStone * gBlade, 0.45 * smoothstep(0.2, 1.8, gMacro.y + 0.6 * gFine.x));
      // Over hundreds of metres: pale flats and darker crust, dry washes winding between them, fields of pebbles, old tracks of a truck
      vec2 gWide = spots(texture2D(map, mat2(0.0026, 0.0015, -0.0015, 0.0026) * gAt + vec2(0.31, 0.77)).rgb);
      float gOut = smoothstep(5.0, 15.0, gLane.x);
      gGround *= mix(vec3(1.0), mix(vec3(0.80, 0.765, 0.73), vec3(1.13, 1.12, 1.10), smoothstep(-1.4, 1.4, gWide.x + 0.45 * gBroad.x + 0.2 * gMacro.x)), 0.35 + 0.65 * gOut);
      float gWay = dot(gAt, vec2(-0.42, 0.91)) + 34.0 * sin(dot(gAt, vec2(0.0171, 0.0079))) + 13.0 * sin(dot(gAt, vec2(0.041, 0.022)) + 1.3) + 1.6 * gMacro.x;
      float gSide = mod(gWay, 170.0) - 85.0, gBed = abs(gSide) / clamp(5.0 + 1.8 * gBroad.x, 2.6, 8.5), gRan = smoothstep(-1.6, -0.7, gWide.y) * gOut;
      float gCut = smoothstep(0.70, 1.02, gBed + 0.10 * gDetail.x + 0.07 * gFine.x), gCobble = texture(uTurfTile, vec3(mat2(0.085, 0.031, -0.031, 0.085) * gAt, 0.0)).a * ${(1 / STONE_MEAN).toFixed(4)};
      // A pale bed of sand with bars of cobbles, its bank cut steeper and darker where the sun does not reach, damp crust beyond
      vec3 gSand = mix(gGround * 1.32, uStone * (0.35 + 0.75 * gCobble), 0.55 * smoothstep(0.1, 0.9, gMacro.y + 0.5 * gBroad.x + 0.8 * (gCobble - 1.0)));
      gGround = mix(gGround, mix(gSand, gGround * (gSide > 0.0 ? 0.52 : 0.74), gCut), gRan * (1.0 - smoothstep(1.12, gSide > 0.0 ? 1.7 : 2.1, gBed)));
      float gGravel = smoothstep(0.1, 1.35, 0.40 * gBroad.y - gWide.y + 0.50 * gMacro.x + 0.34 * gDetail.x + 0.30 * gFine.y) * gOut;
      gGround = mix(gGround, uStone * (0.20 + 0.36 * gStones + 0.40 * gCobble), 0.66 * gGravel);
      float gRun = dot(gAt, vec2(0.83, 0.56)) + 9.0 * sin(dot(gAt, vec2(-0.0073, 0.0108))), gRut = abs(abs(mod(gRun, 130.0) - 65.0) - 0.84);
      gGround *= 1.0 - 0.42 * (1.0 - smoothstep(0.12, 0.30, gRut)) * gOut * (0.55 + 0.45 * smoothstep(-0.6, 0.4, gDetail.x)) * (1.0 - smoothstep(0.12, 0.7, fwidth(gRun)));
      gGround = mix(gGround, uEarth * gStones, 0.65 * clamp(1.1 * exp(-max(gLane.x, 0.0) / 0.5) + gLane.y * (1.0 - smoothstep(0.0, 4.0, gLane.x)), 0.0, 1.0));
      ${apron ? "" : "#ifdef USE_COLOR\n      gGround *= vColor;\n      #endif"}
      ` : `
      float gHigh = dot(gBlade, vec3(0.33));
      vec3 gGround = gTone * gBlade * (1.0 + mownStripe(gLane.x + 0.08 * gDetail.x, fwidth(gLane.x)) * vec3(0.27, 0.23, 0.25));
      float gBare = bareGround(gLane.x, gLane.y, gBroad, gMacro, gDetail, gFine);
      gBare = smoothstep(0.24, 0.72, gBare + 0.10 * gFine.y - (gHigh - 1.0) * 0.42);
      vec3 gSoil = mix(uEarth * (0.80 + 0.10 * gFine.y), uStone, clamp(smoothstep(1.10, 1.32, gStones) + (0.75 * gLane.y * (1.0 - smoothstep(0.2, 3.2, gLane.x)) + 0.35 * (1.0 - smoothstep(-0.2, 0.5, gLane.x))) * smoothstep(-1.3, 0.9, gFine.x + 0.6 * gDetail.y), 0.0, 1.0)) * mix(1.0, gStones, 0.9);
      gGround = mix(gGround, gSoil, gBare);
      `}
      diffuseColor.rgb = gGround * wetDark;`);
      // Under the crowns: needles, old leaves and little light. Laid last, over fields and paths
      f = f.replace(NIGHT, `{
        vec3 gFloor = texture2D(uFloorMap, (gAt - uFloorBox.xy) / uFloorBox.z).rgb;
        float gWood = smoothstep(0.18, 0.62, gFloor.r + 0.13 * gDetail.x + 0.06 * gFine.x);
        ${dry ? "vec3 gNeedles = uLitter * (0.65 + 0.35 * gStones) * gBlade;" : `// Leaves, needles and twigs; moss and thin grass grow over them where a little light comes
        vec4 gLitter = mix(texture(uTurfTile, vec3(mat2(0.52, -0.21, 0.21, 0.52) * gAt, 1.0)), texture(uTurfTile, vec3(mat2(-0.33, 0.41, -0.41, -0.33) * gAt + 0.21, 1.0)), smoothstep(-0.4, 0.4, gDetail.y - gFine.x * 0.5));
        vec3 gNeedles = gLitter.rgb * vec3(${LITTER_MEAN.map((v) => (1 / v).toFixed(3)).join(", ")}) * mix(uLitter * 1.35, uEarth * 0.72, smoothstep(-0.5, 1.6, gMacro.x * 0.7 + gFine.y * 0.4));
        float gMoss = smoothstep(0.45, 0.95, 0.42 + 0.34 * gMacro.y + 0.30 * gDetail.y + 0.55 * (gLitter.a - 0.55) + 0.10 * gFine.x);
        gNeedles = mix(gNeedles, uGrassDeep * mix(vec3(0.95, 1.12, 0.62), gBlade, 0.55) * (0.75 + 0.45 * gLitter.a), gMoss * 0.80);`}
        diffuseColor.rgb = mix(diffuseColor.rgb, gNeedles * wetDark, gWood * ${dry ? "0.70" : "0.97"}) * (1.0 - 0.34 * gFloor.g);
      }
      ${NIGHT}`);
      // Turf has no gloss, wet or dry: light sinks in between the blades, a rainy sky only puts a faint sheen on their tips
      f = f.replace("#include <lights_physical_fragment>", `${dry ? "// Low light would draw every grain of the sand as a dark stripe\nnormal = normalize(mix(nonPerturbedNormal, normal, 0.30 + 0.45 * smoothstep(0.25, 0.75, uSunDir.y)));\n" : ""}#include <lights_physical_fragment>\nfloat gGloss = mix(0.10, 0.12, clamp(uTurfWetness, 0.0, 1.0)); material.specularColor *= gGloss; material.specularF90 = gGloss;`)
        .replace("(0.055 + 0.56 *", "(0.010 + 0.015 *")
        // The same sky light as the blades, or they stand on it like pieces of another picture
        .replace("#include <lights_fragment_end>", `irradiance = groundSky(irradiance, uSunDir.y, uSunDisc); iblIrradiance = vec3(0.0); radiance *= gGloss;\n#include <lights_fragment_end>`);
      shader.fragmentShader = f;
    };
    mat.needsUpdate = true;
  };

  // ---------------------------------------------------------------- crowns seen from above
  const SIZE = 1024; let floorData = null; const box = uniforms.uFloorBox.value;
  /** crowns: [x, z, radius, how closed 0..1]. */
  const shade = (crowns) => {
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const [x, z] of crowns.length ? crowns : track.center.map((c) => [c[0], c[2]])) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const wide = Math.max(x1 - x0, z1 - z0) + 40, cell = wide / SIZE; box.set((x0 + x1 - wide) / 2, (z0 + z1 - wide) / 2, wide); floorData = new Uint8Array(SIZE * SIZE * 2);
    const stamp = (x, z, reach, much, layer) => { const a0 = Math.max(1, Math.floor((x - reach - box.x) / cell)), a1 = Math.min(SIZE - 2, Math.ceil((x + reach - box.x) / cell)), b0 = Math.max(1, Math.floor((z - reach - box.y) / cell)), b1 = Math.min(SIZE - 2, Math.ceil((z + reach - box.y) / cell)); for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) { const d = Math.hypot(box.x + (a + 0.5) * cell - x, box.y + (b + 0.5) * cell - z) / reach; if (d >= 1) continue; const k = (b * SIZE + a) * 2 + layer, v = floorData[k] / 255, w = much * (1 - d * d); floorData[k] = 255 * (1 - (1 - v) * (1 - w)); } };
    for (const [x, z, reach, much] of crowns) { stamp(x, z, reach, much, 0); stamp(x, z, Math.max(1.6, reach * 0.55), 0.30 + 0.35 * much, 1); }
    const t = new THREE.DataTexture(floorData, SIZE, SIZE, THREE.RGFormat); t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true; t.name = "Floor of the woods"; uniforms.uFloorMap.value = t;
  };

  // ---------------------------------------------------------------- what stands up from the ground
  const REC = 12, GRID = 16, uEye = { value: new THREE.Vector3() }, uReach = { value: 1 }, planes = new THREE.Frustum(), matrix = new THREE.Matrix4(), eye = new THREE.Vector3(), ball = new THREE.Sphere(); let main = null;
  const fields = [];
  /** Many patches of one kind: x y z seed | yaw, slope along x and z, height | edge, torn, tone, spare. Only those near the camera go to the graphics card. */
  const field = (name, geometry, material, range, cap, radius) => {
    const list = [], buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(cap * REC), REC); buffer.setUsage(THREE.DynamicDrawUsage); const window = { start: 0, count: 0 };
    ["iA", "iB", "iC"].forEach((k, i) => geometry.setAttribute(k, new THREE.InterleavedBufferAttribute(buffer, 4, i * 4))); geometry.instanceCount = 0; geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5); geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-1e5, -1e5, -1e5), new THREE.Vector3(1e5, 1e5, 1e5));
    const mesh = new THREE.Mesh(geometry, material); mesh.name = name; mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.skipShadowCast = true; mesh.userData.skipProbe = true; group.add(mesh);
    let data = null, cells = null, nx = 0, nz = 0, bx = 0, bz = 0; const f = { list, mesh, seen: 0, range, count: 0, /** x y z seed | yaw, slopes, height | edge, torn, tone of patch i */ at: (i) => data.subarray(i * REC, i * REC + REC) };
    mesh.onBeforeRender = (_r, _s, cam) => { geometry.instanceCount = cam === main ? f.seen : 0; if (cam === main) uEye.value.copy(eye); };
    f.close = () => {
      data = new Float32Array(list.length * REC); let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; list.forEach((p, i) => { data.set(p, i * REC); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); });
      if (!list.length) return; bx = Math.floor(x0 / GRID); bz = Math.floor(z0 / GRID); nx = Math.floor(x1 / GRID) - bx + 1; nz = Math.floor(z1 / GRID) - bz + 1; const raw = new Map(); list.forEach((p, i) => { const k = (Math.floor(p[2] / GRID) - bz) * nx + Math.floor(p[0] / GRID) - bx, l = raw.get(k); if (l) l.push(i); else raw.set(k, [i]); }); cells = new Array(nx * nz).fill(null); for (const [k, l] of raw) cells[k] = Int32Array.from(l); f.count = list.length; list.length = 0;
    };
    f.focus = () => {
      f.seen = 0; if (!cells) return; const far = range * uReach.value, a0 = Math.max(0, Math.floor((eye.x - far) / GRID) - bx), a1 = Math.min(nx - 1, Math.floor((eye.x + far) / GRID) - bx), b0 = Math.max(0, Math.floor((eye.z - far) / GRID) - bz), b1 = Math.min(nz - 1, Math.floor((eye.z + far) / GRID) - bz), out = buffer.array;
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) { const l = cells[b * nx + a]; if (!l) continue; for (let q = 0; q < l.length && f.seen < cap; q++) { const o = l[q] * REC, dx = data[o] - eye.x, dy = data[o + 1] - eye.y, dz = data[o + 2] - eye.z; if (dx * dx + dy * dy + dz * dz > (far + radius) * (far + radius)) continue; ball.center.set(data[o], data[o + 1], data[o + 2]); ball.radius = radius; if (!planes.intersectsSphere(ball)) continue; const w = f.seen++ * REC; for (let k = 0; k < REC; k++) out[w + k] = data[o + k]; } }
      if (f.seen) { window.count = f.seen * REC; buffer.updateRanges.length = 0; buffer.updateRanges.push(window); buffer.needsUpdate = true; }
    };
    fields.push(f); return f;
  };
  /**
   * Upright cards strewn over a square metre. rows: [piece, width m, height m, how often]; piece 0 and 1 are two rows of mown
   * turf, of which every card shows its own stretch, 2 to 5 are tufts. pairs: two cards cross in every foot.
   */
  const cardPatch = (cards, half, rows, s, pairs = 1) => {
    const q = seeded(s), a = new Float32Array(cards * 16), b = new Float32Array(cards * 16), c4 = new Float32Array(cards * 16), index = new Uint16Array(cards * 6), all = rows.flatMap((w) => new Array(w[3]).fill(w)), feet = Math.ceil(cards / pairs), side = Math.ceil(Math.sqrt(feet)); let foot = null;
    // Feet of a loose grid, in mixed order: the first few of them already lie all over the patch
    const spots = Array.from({ length: side * side }, (_, i) => i); for (let i = spots.length - 1; i > 0; i--) { const k = Math.floor(q() * (i + 1)); [spots[i], spots[k]] = [spots[k], spots[i]]; }
    for (let c = 0; c < cards; c++) {
      if (c % pairs === 0) { const k = spots[(c / pairs) % spots.length]; foot = [((k % side + q()) / side * 2 - 1) * half, ((Math.floor(k / side) + q()) / side * 2 - 1) * half, q() * 6.283, Math.floor(c / pairs) / feet, 0.72 + 0.56 * q(), all[Math.floor(q() * all.length)]]; }
      const [piece, wide, high] = foot[5], turn = foot[2] + (c % pairs) * (3.1416 / pairs) + (q() - 0.5) * 0.5, w = wide * (0.8 + 0.4 * q());
      const u0 = piece < 2 ? q() * (1 - w / 1.25) : (piece - 2) * 0.25 + 0.004, u1 = piece < 2 ? u0 + w / 1.25 : u0 + 0.242, v1 = piece === 0 ? 1 : piece === 1 ? 0.75 : 0.5, v0 = v1 - (piece < 2 ? 0.25 : 0.5), flip = q() < 0.5;
      for (let v = 0; v < 4; v++) { a.set([foot[0], foot[1], turn, w], (c * 4 + v) * 4); b.set([(v & 1) * 2 - 1, v >> 1, high * foot[4], foot[3]], (c * 4 + v) * 4); c4.set([(v & 1) === (flip ? 0 : 1) ? u1 : u0, v >> 1 ? v1 - 0.003 : v0 + 0.004], (c * 4 + v) * 2); }
      index.set([0, 1, 2, 1, 3, 2].map((i) => c * 4 + i), c * 6);
    }
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3)); g.setAttribute("aAt", new THREE.BufferAttribute(a, 4)); g.setAttribute("aUp", new THREE.BufferAttribute(b, 4)); g.setAttribute("aPiece", new THREE.BufferAttribute(c4.subarray(0, cards * 8), 2)); g.setIndex(new THREE.BufferAttribute(index, 1)); return g;
  };
  /** A handful of pebbles, each a low bump with six sides */
  const stonePatch = (stones, half, s) => {
    const q = seeded(s), pos = [], nor = [], index = []; for (let c = 0; c < stones; c++) { const x = (q() * 2 - 1) * half, z = (q() * 2 - 1) * half, R = 0.008 + 0.022 * q() ** 3, sx = 0.7 + 0.6 * q(), o = pos.length / 3; pos.push(x, R * 0.95, z); nor.push(0, 1, 0); for (let k = 0; k < 6; k++) { const t = k / 6 * 6.283 + q() * 0.5, w = R * (0.8 + 0.4 * q()); pos.push(x + Math.cos(t) * w * sx, -0.004, z + Math.sin(t) * w); nor.push(Math.cos(t) * 0.8, 0.45, Math.sin(t) * 0.8); index.push(o, o + 1 + (k + 1) % 6, o + 1 + k); } }
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3)); g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nor), 3)); g.setIndex(index); return g;
  };
  const SKY = "#include <lights_fragment_end>\nreflectedLight.indirectDiffuse = groundSky(reflectedLight.indirectDiffuse / max(material.diffuseColor, vec3(1e-3)), uSunDir.y, uSunDisc) * material.diffuseColor;";
  const LIGHT = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.65, farFadeStart: 145, farFadeEnd: 215 };
  const noiseAt = (name, m) => `vec2 ${name} = spots(textureLod(uGroundNoise, ${m} , 1.0).rgb);`;
  const FIELDS = `${noiseAt("gBroad", "mat2(0.0102, -0.0064, 0.0064, 0.0102) * gXz + vec2(0.13, 0.59)")} ${noiseAt("gMacro", "mat2(0.036, 0.021, -0.021, 0.036) * gXz + vec2(0.47, 0.23)")} ${noiseAt("gDetail", "mat2(0.118, 0.079, -0.079, 0.118) * gXz + vec2(0.71, 0.19)")} ${noiseAt("gFine", "mat2(-0.34, 0.29, -0.29, -0.34) * gXz + vec2(0.31, 0.77)")}`;
  const INSTANCE = "uniform highp sampler2D uGroundNoise; uniform vec3 uEye, uCarPos; uniform float uReach, uGrassWind; attribute vec4 iA, iB, iC;";
  const cardMaterial = (range, tall = false) => {
    const bunch = tall && dry;
    const m = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, alphaToCoverage: true });
    m.customProgramCacheKey = () => `ApexGrassCards_v5|${range}|${bunch ? 1 : 0}`;
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, { uStrip: { value: textures?.strip ?? null }, uGroundNoise: { value: noise }, uEye, uCarPos: car, uReach, uGrassWind: wind, uGrassWet: wet });
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${INSTANCE}\nattribute vec4 aAt, aUp;\nattribute vec2 aPiece;\nvarying vec2 vGrassUv;\nvarying vec3 vGrassTone;\nvarying vec3 vGrassUp;\n${SHARED}`)
        .replace("#include <beginnormal_vertex>", `
          // No two patches alike: every tuft has moved, turned and grown a little otherwise in each
          vec3 gOwn = fract(sin(vec3(dot(aAt.xy, vec2(12.99, 78.23)), dot(aAt.xy, vec2(39.35, 11.14)), dot(aAt.xy, vec2(73.16, 52.24))) + iA.w * vec3(91.7, 57.3, 33.9)) * 43758.5453);
          float gC = cos(iB.x), gS = sin(iB.x), gRank = fract(aUp.w * 0.999 + iA.w), gTall = aUp.z * iB.w * (0.62 + 0.76 * gOwn.z), gTurn = aAt.z + gOwn.x * 6.283;
          vec2 gFoot = aAt.xy + (gOwn.xy - 0.5) * ${tall ? "0.55" : "0.36"}, gMid = vec2(gFoot.x * gC + gFoot.y * gS, gFoot.y * gC - gFoot.x * gS), gDir = vec2(cos(gTurn), sin(gTurn)), gXz = iA.xz + gMid;
          ${FIELDS}
          float gFar = distance(uEye, vec3(gXz.x, iA.y, gXz.y)) / (${range.toFixed(1)} * uReach), gStraw;
          ${tall ? "" : "vec2 gPiece = aPiece;"}
          vGrassTone = ${bunch ? "mix(vec3(0.330, 0.268, 0.160), vec3(0.205, 0.185, 0.112), smoothstep(-0.9, 1.3, gDetail.y))" : "grassTone(gBroad, gMacro, gDetail, gStraw)"} * iC.z;
          ${tall ? "" : "vGrassTone *= 1.0 + 0.24 * mownStripe(iC.x + gFoot.y, 0.1);"}
          float gBare = bareGround((iC.x + dot(gFoot, vec2(0.0, 1.0))) * 0.7, iC.y, gBroad, gMacro, gDetail, gFine);
          // Each card sinks away at a distance of its own
          float gKeep = 1.0 - smoothstep(0.50 + 0.36 * gRank, 0.64 + 0.36 * gRank, gFar), gWide = aAt.w;
          ${tall ? "gKeep *= 1.0 - 0.9 * smoothstep(0.35, 0.60, gBare);" : `// Worn ground carries no mown rows, whose straight feet look like joints between slabs, but small tufts: the barer, the fewer
          if (aPiece.y > 0.5 && gOwn.y < smoothstep(0.04, 0.15, gBare)) { gPiece = vec2(floor(fract(gOwn.x * 7.3) * 4.0) * 0.25 + 0.004 + (aUp.x * 0.5 + 0.5) * 0.242, aUp.y > 0.5 ? 0.497 : 0.004); gWide *= 0.38 + 0.36 * fract(gOwn.z * 5.7); gTall *= 1.25; }
          gKeep *= step(fract(gOwn.z * 3.1 + gOwn.x), 1.0 - 0.95 * smoothstep(0.14, 0.80, gBare)) * (1.0 - 0.35 * smoothstep(0.3, 0.9, gBare));`}
          gKeep *= smoothstep(0.22, 0.40, iC.x + gFoot.y); // no blade hangs over the painted line
          gKeep *= step(fract(gRank * 7.31 + gOwn.y), iC.w); // thin towards the edge of a meadow: fewer tufts, not cut ones
          vec2 gCar = gXz - uCarPos.xz; float carCrush = step(0.0001, dot(uCarPos, uCarPos)) * (1.0 - smoothstep(1.7, 2.5, length(gCar))) * (1.0 - smoothstep(1.2, 2.2, abs(iA.y - uCarPos.y)));
          gKeep *= 1.0 - 0.85 * carCrush;
          // From above a card is a dark stroke; there the ground alone is the better grass
          gKeep *= 1.0 - smoothstep(${range > 30 ? "0.42, 0.72" : "0.62, 0.88"}, abs(uEye.y - iA.y) / max(distance(uEye, iA.xyz), 0.5));
          vec2 gEnd = gXz + gDir * aUp.x * gWide * 0.5 * smoothstep(0.02, 0.45, gKeep); vec3 objectNormal = normalize(vec3(-iB.y, 1.0, -iB.z) + 0.25 * vec3(gDir.y, 0.0, -gDir.x));`)
        .replace("#include <begin_vertex>", `
          float gRise = aUp.y * gTall * gKeep, gGust = 0.55 + 0.45 * sin(gXz.x * 0.042 + gXz.y * 0.031 - uGrassWind * 1.55);
          vec2 gWave = vec2(sin(uGrassWind * 2.15 + gXz.x * 0.9 + gXz.y * 0.4), sin(uGrassWind * 1.7 + gXz.y * 0.8)) * (0.10 * gGust * gRise * smoothstep(0.03, 0.2, gTall)), gLean = vec2(gDir.y, -gDir.x) * (gOwn.y - 0.5) * 0.6 * gRise;
          vec3 transformed = vec3(gEnd.x + gWave.x + gLean.x, iA.y - 0.012 + iB.y * (gEnd.x - iA.x) + iB.z * (gEnd.y - iA.z) + gRise, gEnd.y + gWave.y + gLean.y);
          if (gKeep < 0.10) transformed = iA.xyz - vec3(0.0, 0.3, 0.0);
          // What has nearly sunk away takes the tone of the turf, or it lies there as a dark dash
          vGrassUv = ${tall ? "aPiece" : "gPiece"}; vGrassUp = vec3(aUp.y, max(smoothstep(0.35, 0.95, gFar), 1.6 - 1.6 * smoothstep(0.15, 0.60, gKeep)), aUp.x);`);
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform sampler2D uStrip;\nuniform float uGrassWet;\nvarying vec2 vGrassUv;\nvarying vec3 vGrassTone;\nvarying vec3 vGrassUp;\n${SKY_ON_GROUND}`)
        .replace("#include <map_fragment>", `
          vec4 gTex = texture2D(uStrip, vGrassUv, -0.75); vec2 gDx = dFdx(vGrassUv) * vec2(1024.0, 512.0), gDy = dFdy(vGrassUv) * vec2(1024.0, 512.0);
          float gA = gTex.a * (1.0 + 0.30 * max(0.0, 0.5 * log2(max(dot(gDx, gDx), dot(gDy, gDy))))); gA = clamp((gA - 0.46) / max(fwidth(gA) * 0.7, 0.05) + 0.5, 0.0, 1.0); if (gA < 0.03) discard;
          vec3 gGrass = gTex.rgb * vGrassTone * vec3(10.2, 8.0, 21.0);
          // The foot has the colour of the ground it grows from
          diffuseColor = vec4(mix(gGrass, vGrassTone * (0.80 + 0.42 * vGrassUp.x), min(1.0, 0.10 + 0.55 * vGrassUp.y + 0.55 * (1.0 - smoothstep(0.02, 0.38, vGrassUp.x)))) * mix(vec3(1.0), vec3(0.72, 0.76, 0.74), clamp(uGrassWet, 0.0, 1.0)), gA);`)
        .replace("#include <alphatest_fragment>", "")
        .replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;")
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          reflectedLight.indirectDiffuse = groundSky(reflectedLight.indirectDiffuse / max(material.diffuseColor, vec3(1e-3)), uSunDir.y, uSunDisc) * material.diffuseColor;
          { // low sun shines through the upper part of the blades
            vec3 gSun = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz); float gBack = pow(clamp(dot(normalize(vViewPosition), -gSun), 0.0, 1.0), 3.4);
            reflectedLight.directDiffuse += material.diffuseColor * vec3(1.2, 1.25, 0.5) * uSunGlowColor * (gBack * vGrassUp.x * 0.30 * smoothstep(-0.02, 0.16, uSunDir.y) * (0.2 + 0.8 * uSunDisc));
          }`);
      atmosphere?.(shader, LIGHT);
    };
    return m;
  };
  const stoneMaterial = () => {
    const m = new THREE.MeshLambertMaterial({ color: 0xffffff }); m.customProgramCacheKey = () => "ApexLooseStones_v1";
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, { uEye, uReach });
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform vec3 uEye; uniform float uReach; attribute vec4 iA, iB, iC; varying float vStone;")
        .replace("#include <beginnormal_vertex>", "float gC = cos(iB.x), gS = sin(iB.x); vec3 objectNormal = vec3(normal.x * gC + normal.z * gS, normal.y, normal.z * gC - normal.x * gS);")
        .replace("#include <begin_vertex>", `vec2 gMid = vec2(position.x * gC + position.z * gS, position.z * gC - position.x * gS); float gKeep = 1.0 - smoothstep(0.70, 0.97, distance(uEye, iA.xyz) / (${GROUND_REACH.stones.toFixed(1)} * uReach)); vStone = 0.75 + 0.5 * fract(sin(floor(float(gl_VertexID) / 7.0) * 12.9898 + iA.w * 78.0) * 437.58);
          vec3 transformed = vec3(iA.x + gMid.x, iA.y + iB.y * gMid.x + iB.z * gMid.y + position.y * iB.w * gKeep - 0.02 * (1.0 - gKeep), iA.z + gMid.y);`);
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform vec3 uStone; varying float vStone;\n${SKY_ON_GROUND}`).replace("#include <map_fragment>", "diffuseColor.rgb = uStone * vStone;").replace("#include <lights_fragment_end>", SKY);
      atmosphere?.(shader, LIGHT);
    };
    return m;
  };

  /** Fallen needles and shade under what grows alone in the desert: without them it stands on the sand like a toy. */
  const litterMaterial = () => {
    const m = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); m.customProgramCacheKey = () => "ApexDesertLitter_v1";
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, { uEye, uReach, uGroundNoise: { value: noise } });
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform vec3 uEye; uniform float uReach; attribute vec4 iA, iB, iC; varying vec4 vLitter;")
        .replace("#include <beginnormal_vertex>", "vec3 objectNormal = normalize(vec3(-iB.y, 1.0, -iB.z));")
        .replace("#include <begin_vertex>", `vec2 gAt = position.xz * iB.w; vec3 transformed = iA.xyz + vec3(gAt.x, iB.y * gAt.x + iB.z * gAt.y + 0.015, gAt.y);
          vLitter = vec4(position.xz, iA.w, 1.0 - smoothstep(0.70, 0.98, distance(uEye, iA.xyz) / (${GROUND_REACH.litter.toFixed(1)} * uReach)));`);
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform sampler2D uGroundNoise; uniform vec3 uLitter; varying vec4 vLitter;\n${SKY_ON_GROUND}`)
        .replace("#include <map_fragment>", `float gRim = length(vLitter.xy), gRag = texture2D(uGroundNoise, vLitter.xy * 0.22 + vLitter.z * 7.0).g, gFine = texture2D(uGroundNoise, vLitter.xy * 1.3 - vLitter.z * 3.0).g;
          diffuseColor = vec4(uLitter * (0.45 + 0.35 * gFine), (1.0 - smoothstep(0.10, 0.95, gRim + (gRag - 0.5) * 1.1 + (gFine - 0.5) * 0.5)) * 0.72 * vLitter.w * (1.0 - smoothstep(0.85, 1.0, gRim)));`).replace("#include <lights_fragment_end>", SKY);
      atmosphere?.(shader, LIGHT);
    };
    return m;
  };

  /** Old wood and rocks that no car reaches. One set of pictures for all, one program. */
  const propPictures = { value: null };
  const propMaterial = (layer) => {
    const m = new THREE.MeshLambertMaterial({ color: 0xffffff }); m.customProgramCacheKey = () => "ApexGroundProps_v1";
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms, { uProps: propPictures, uPropLayer: { value: layer }, uEye, uReach });
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform vec3 uEye; uniform float uReach; attribute vec4 iA, iB, iC; varying vec3 vProp; varying vec2 vPropUv;")
        .replace("#include <beginnormal_vertex>", "float gC = cos(iB.x), gS = sin(iB.x); vec3 objectNormal = vec3(normal.x * gC + normal.z * gS, normal.y, normal.z * gC - normal.x * gS);")
        .replace("#include <begin_vertex>", `vec2 gMid = vec2(position.x * gC + position.z * gS, position.z * gC - position.x * gS) * iB.w; float gKeep = 1.0 - smoothstep(0.86, 0.99, distance(uEye, iA.xyz) / (${GROUND_REACH.props.toFixed(1)} * uReach));
          vec3 transformed = iA.xyz + vec3(gMid.x, (position.y * iB.w + iB.y * gMid.x + iB.z * gMid.y - iC.x) * gKeep - 0.4 * (1.0 - gKeep), gMid.y); vProp = vec3(position.y * iB.w, iA.w, iC.z); vPropUv = uv;`);
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform highp sampler2DArray uProps; uniform float uPropLayer; uniform vec3 uGrassDeep; varying vec3 vProp; varying vec2 vPropUv;\n${SKY_ON_GROUND}`)
        .replace("#include <map_fragment>", `vec3 gSkin = texture(uProps, vec3(vPropUv, uPropLayer)).rgb;
          diffuseColor.rgb = gSkin * vProp.z * (0.45 + 0.55 * smoothstep(0.0, 0.16, vProp.x)); // dark where it lies on the ground`)
        .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
          { float gH = dot(gSkin, vec3(0.33)); vec3 gX = dFdx(vViewPosition), gY = dFdy(vViewPosition), gR1 = cross(gY, normal), gR2 = cross(normal, gX); float gD = dot(gX, gR1); normal = normalize(abs(gD) * normal + 0.10 * sign(gD) * (dFdx(gH) * gR1 + dFdy(gH) * gR2) * (1.0 - smoothstep(12.0, 40.0, length(vViewPosition)))); }`)
        .replace("#include <lights_fragment_end>", SKY);
      atmosphere?.(shader, LIGHT);
    };
    return m;
  };

  /** So many metres on from a station: the station there and the share of the way to the next */
  const walk = (i, m) => { while (m > dist[i + 1] - dist[i]) { m -= dist[i + 1] - dist[i]; i = (i + 1) % n; } return [i, m / Math.max(0.01, dist[i + 1] - dist[i])]; };
  /** Torn turf: two ruts that leave the asphalt and come back. */
  const ruts = (blocked, gravel) => {
    const pos = [], uv = [], fade = [], index = []; let made = 0;
    for (const x of exits) {
      const out = 1.2 + 3.6 * r() * x.much, long = Math.min(34, Math.max(9, x.long)), m = Math.ceil(long / 0.8), at = lane[x.side][x.i];
      for (const wheel of [0, 1.62]) {
        let was = -1; for (let k = 0; k <= m; k++) {
          const t = k / m, s = dist[x.i] + long * t, across = at - 0.25 + (out + wheel * 0.9) * Math.sin(Math.PI * Math.min(1, t * 1.08)) ** 0.8 - (1.62 - wheel) * 0.35 * (1 - t), [i, u] = walk(x.i, long * t), P = spot(i, x.side, u, across), Q = spot(i, x.side, u, across + 0.30 + 0.08 * Math.sin(s * 1.7));
          if (across < at - 0.05 || across > SHOULDER - 0.6 || blocked(P[0], P[2]) || gravel.has(i * 2 + x.side)) { was = -1; continue; }
          const o = pos.length / 3; pos.push(P[0], P[1] + 0.012, P[2], Q[0], Q[1] + 0.012, Q[2]); uv.push(0, s, 1, s); const f = Math.min(1, 6 * t, 6 * (1 - t)) * (0.6 + 0.4 * x.much); fade.push(f, f);
          // Faces look up on both sides of the road: from below they would be lit like the underside of a floor, black
          if (was >= 0) { const e = was * 3, up = (Q[2] - P[2]) * (pos[e] - P[0]) - (Q[0] - P[0]) * (pos[e + 2] - P[2]) > 0; if (up) index.push(o, o + 1, was, was, o + 1, was + 1); else index.push(o, was, o + 1, was, was + 1, o + 1); } was = o;
        }
      } made++;
    }
    if (!index.length) return 0;
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("aRut", new THREE.Float32BufferAttribute(uv.flatMap((v, i) => (i % 2 ? [v, fade[(i - 1) / 2]] : [v])), 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3)); g.setIndex(index);
    const m = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); m.customProgramCacheKey = () => "ApexTornTurf_v3";
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms); shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 aRut; varying vec3 vRut; varying vec2 vRutAt;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvRut = aRut; vRutAt = position.xz;");
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform highp sampler2DArray uTurfTile; uniform vec3 uEarth, uGrassDeep; varying vec3 vRut; varying vec2 vRutAt;\n${SKY_ON_GROUND}`).replace("#include <map_fragment>", `
        vec4 gTile = texture(uTurfTile, vec3(mat2(0.608, 0.141, -0.141, 0.608) * vRutAt, 0.0)); float gStones = gTile.a * 1.70, gRim = 1.0 - abs(vRut.x * 2.0 - 1.0);
        diffuseColor = vec4(mix(uEarth, uGrassDeep, 0.45) * 0.8 * mix(1.0, gStones, 0.7), clamp((gRim * 1.7 - 0.25 + (gStones - 1.0) * 1.3 - (gTile.g / ${TURF_MEAN[1]} - 1.0) * 0.55 + 0.35 * sin(vRut.y * 2.1) * sin(vRut.y * 0.77)) * 1.5, 0.0, 0.70) * vRut.z * (1.0 - smoothstep(0.35, 1.1, fwidth(vRut.x)))); // thinner than a pixel it would be a dashed line`).replace("#include <lights_fragment_end>", SKY);
      atmosphere?.(shader, LIGHT);
    };
    const mesh = new THREE.Mesh(g, m); mesh.name = "Torn turf"; mesh.receiveShadow = true; mesh.userData.skipShadowCast = true; mesh.userData.skipProbe = true; mesh.renderOrder = 3; g.computeBoundingSphere(); mesh.frustumCulled = false; group.add(mesh); return made;
  };

  /** A place on the strip beside the road: side, share of the way to the next station, metres from the asphalt; with the slope there. */
  const spot = (i, side, u, across) => {
    const j = (i + 1) % n, a = V(i, 1 + side), b = V(i, side * 3), c = V(j, 1 + side), d = V(j, side * 3), w = across / SHOULDER; a[1] -= 0.04; c[1] -= 0.04;
    // The four corners make two flat faces, cut from the inner corner to the far outer one on the left, the other way on the right
    const [o, p, q, s, t] = side === 0 ? (w > u ? [b, a, d, 1 - w, u] : [c, a, d, 1 - u, w]) : u + w < 1 ? [a, c, b, u, w] : [d, b, c, 1 - u, 1 - w];
    const e = [p[0] - o[0], p[1] - o[1], p[2] - o[2]], f = [q[0] - o[0], q[1] - o[1], q[2] - o[2]], det = e[0] * f[2] - e[2] * f[0], flat = Math.abs(det) < 1e-6;
    return [o[0] + e[0] * s + f[0] * t, o[1] + e[1] * s + f[1] * t, o[2] + e[2] * s + f[2] * t, flat ? 0 : (e[1] * f[2] - e[2] * f[1]) / det, flat ? 0 : (e[0] * f[1] - e[1] * f[0]) / det];
  };

  /**
   * blocked(x, z, room): something stands there. rails: [[a, b]] spans of the perimeter fence. y, clear: height of the
   * land beyond the strip, and whether tall grass may grow there.
   */
  const plant = ({ gravel = new Set(), blocked = () => false, rails = [], meadow = [], litter = [], props = [], y = null, clear = () => true } = {}) => {
    const turf = dry ? null : field("Grass verge", cardPatch(58, 0.54, [[0, 0.30, 0.085, 5], [1, 0.30, 0.085, 5], [2, 0.24, 0.10, 1], [3, 0.24, 0.12, 1]], 11), cardMaterial(GROUND_REACH.turf), GROUND_REACH.turf, 1500, 0.95);
    const rough = field("Rough grass", dry ? cardPatch(12, 0.8, [[5, 0.62, 0.34, 1]], 23, 3) : cardPatch(18, 0.62, [[2, 0.62, 0.30, 4], [3, 0.66, 0.36, 3], [4, 0.70, 0.36, 2], [5, 0.55, 0.36, 1]], 23, 2), cardMaterial(GROUND_REACH.rough, true), GROUND_REACH.rough, 3000, 1.0), stones = field("Loose stones", stonePatch(18, 0.6, 5), stoneMaterial(), GROUND_REACH.stones, 260, 0.9), made = { turf: 0, rough: 0, stones: 0, ruts: 0 };
    for (let i = 0; i < n; i++) for (const side of [0, 1]) {
      if (gravel.has(i * 2 + side) || gravel.has(((i + 1) % n) * 2 + side)) continue;
      const a = V(i, 1 + side), c = V((i + 1) % n, 1 + side), b = V(i, side * 3), d = V((i + 1) % n, side * 3), off = lane[side][i], w = torn[side][i], inner2 = Math.hypot(c[0] - a[0], c[2] - a[2]), outer2 = Math.hypot(d[0] - b[0], d[2] - b[2]);
      // The local z axis of a patch points away from the road, so that wear can be reckoned card by card
      const flip = Math.atan2(b[0] - a[0], b[2] - a[2]);
      for (let row = 0; row < SHOULDER; row++) {
        const across = off + 0.55 + row; if (across > SHOULDER) break; const long = inner2 + (outer2 - inner2) * across / SHOULDER, m = Math.floor(long + r()); for (let k = 0; k < m; k++) {
          const p = spot(i, side, (k + 0.3 + 0.4 * r()) / m, across + 0.25 * (r() - 0.5)); if (blocked(p[0], p[2], 1.2)) continue;
          // Where the land lies higher than the strip, the land is what is seen (the strip itself is drawn up to 4 cm lower)
          const h = y?.(p[0], p[2]) ?? -Infinity; if (h > p[1] + 0.04 * (1 - across / SHOULDER) + 0.006) { p[1] = h; p[3] = (y(p[0] + 0.4, p[2]) ?? h) - (y(p[0] - 0.4, p[2]) ?? h); p[4] = (y(p[0], p[2] + 0.4) ?? h) - (y(p[0], p[2] - 0.4) ?? h); if (Math.abs(p[3]) > 0.8 || Math.abs(p[4]) > 0.8) continue; }
          if (turf) { turf.list.push([p[0], p[1], p[2], r(), flip, p[3], p[4], (0.72 + 0.5 * r()) * (row ? 1 : 1.6), row + 0.55, w, // what grows against the kerb stones no mower reaches
            0.94 + 0.12 * r(), 1]); made.turf++; }
          // The first metre is swept clean of stones
          if (row < 4 && (w > 0.3 || dry) && r() < (dry ? 0.16 : w * (1 - row * 0.22)) && row) { stones.list.push([p[0], p[1], p[2], r(), r() * 6.283, p[3], p[4], 0.7 + 0.7 * r(), 0, 0, 1, 0]); made.stones++; }
          // A bush reaches out more than a metre from its middle: none in the first two rows
          if (dry && r() < 0.02 + 0.07 * (row / SHOULDER) && row > 1) { rough.list.push([p[0], p[1], p[2], r(), flip, p[3], p[4], 0.5 + 0.6 * r(), 9, 0, 0.8 + 0.3 * r(), 0.3 + 0.7 * r()]); made.rough++; }
        }
      }
    }
    // Under the rail and round the posts the mower does not reach
    if (y) for (const [a, b] of rails) { const l = Math.hypot(b[0] - a[0], b[2] - a[2]), m = Math.max(1, Math.round(l / (dry ? 4.5 : 0.95))); for (let k = 0; k < m; k++) { const t = (k + r()) / m, x = a[0] + (b[0] - a[0]) * t + 0.45 * (r() - 0.5), z = a[2] + (b[2] - a[2]) * t + 0.45 * (r() - 0.5), h = y(x, z); if (h == null || !clear(x, z)) continue; const sx = (y(x + 0.5, z) ?? h) - (y(x - 0.5, z) ?? h), sz = (y(x, z + 0.5) ?? h) - (y(x, z - 0.5) ?? h); if (Math.abs(sx) > 0.8 || Math.abs(sz) > 0.8) continue; rough.list.push([x, h, z, r(), r() * 6.283, sx, sz, (dry ? 0.8 : 0.45) + 0.65 * r() * r() + 0.15 * r(), 9, 0, dry ? 0.8 + 0.3 * r() : 0.90 + 0.14 * r(), 0.25 + 0.6 * r()]); made.rough++; } }
    for (const [x, h, z, tall, sx, sz, full = 1] of meadow) { rough.list.push([x, h, z, r(), r() * 6.283, sx, sz, tall, 9, 0, 0.88 + 0.2 * r(), full]); made.rough++; }
    if (props.length && textures?.props) {
      propPictures.value = layersOf(textures.props.image, PROP_NAMES.length, { name: "Old wood and rocks" });
      for (const [layer, name] of PROP_NAMES.entries()) { const list = props.filter((p) => p[0] === name); if (!list.length) continue; const f = field(`Ground ${name}`, new THREE.InstancedBufferGeometry().copy(propGeometry(name)), propMaterial(layer), GROUND_REACH.props, 24, 3); for (const [, x, h, z, size, yaw, sx, sz, sunk] of list) f.list.push([x, h, z, r(), yaw, sx, sz, size, sunk, 0, 0.85 + 0.3 * r(), 0]); }
    }
    if (dry && litter.length) {
      const g = new THREE.InstancedBufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, -1, -1, 0, 1, 1, 0, 1, 1, 0, -1], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); const under = field("Litter under plants", g, litterMaterial(), GROUND_REACH.litter, 700, 3); under.mesh.renderOrder = 3;
      for (const [x, h, z, wide, sx, sz] of litter) under.list.push([x, h, z, r(), 0, sx, sz, wide, 0, 0, 1, 1]);
    }
    made.ruts = dry ? 0 : ruts((x, z) => blocked(x, z, 0.5), gravel); for (const f of fields) f.close();
    return made;
  };

  const focus = (camera) => {
    if (!camera?.matrixWorld || !camera.projectionMatrix) return; main = camera; camera.updateMatrixWorld?.(); eye.setFromMatrixPosition(camera.matrixWorld); uEye.value.copy(eye); planes.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const f of fields) f.focus();
  };
  const setDetail = (step) => { uReach.value = { low: 0.45, medium: 0.75, high: 1 }[step] ?? 1; };
  return { group, uniforms, paint, measure, shade, plant, focus, setDetail, lane, torn, exits, fields, dry };
}
