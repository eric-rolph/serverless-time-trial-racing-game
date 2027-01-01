// Sky radiance and its filtered reflection probe share a single cloud field.
// The directional light is stabilized to the shadow texel grid. Lighting
// presets and clock interpolation have no effect on car physics.
import * as THREE from "../vendor/three.module.js";
import { AIR, AIR_GLSL, CLOUD_VIEW, CloudLayer, patchFogChunk, setAir } from "./nature-sky.js";
import { LOW_PICTURES } from "./loader.js";
import { batchPanelShadows } from "./panel-shadows.js";
import { PRESETS, lightningAt } from "./weather-state.js";

const smoothstep = (u) => u * u * (3 - 2 * u);
const DEG = Math.PI / 180;
patchFogChunk();

// Per-condition physical lighting, atmosphere, cloud & HDR post-process targets: the tuned rows of weather-state.js,
// the circuit's own light and the look of the session's weather beside them.
const COND = { ...PRESETS };

const AUTO = [
  [0.0, "night", -90],
  [4.5, "night", -20],
  [6.5, "golden", 18],
  [9.5, "midday", 55],
  [15.0, "midday", 115],
  [18.0, "golden", 160],
  [20.5, "night", 205],
  [24.0, "night", 270],
];

const ORDER = [null, "golden", "midday", "hazy", "overcast", "wet", "night"];
const LABELS = {
  golden: "golden hour",
  midday: "midday",
  hazy: "hazy",
  overcast: "overcast",
  wet: "wet",
  night: "night",
};
// The circuit's own light (track-moods.js) is one more preset once setMood() has been called
const MOOD = "today", MOOD_AT = ORDER.push(MOOD) - 1;
// And so is the weather of weather-state.js once setWeather() has been called. Its light may change while it is shown
const WEATHER = "weather", WEATHER_ENV = 5000;
// A sun that moves with the session turns a hair every picture: the far shadows are drawn again after a tenth of a degree
const FAR_TURN = Math.cos(0.1 * Math.PI / 180);
ORDER.push(WEATHER);

// Metres a lamp reaches, and its light on the ground in front of it, for the big masts and the lamps on the fence
const MAST_REACH = 44, MAST_POWER = 4.4, FENCE_REACH = 33, FENCE_POWER = 2.8, STRIP_REACH = 14, STRIP_POWER = 2.0, STAND_REACH = 17, STAND_POWER = 1.0;
// The sum of all lamps preserves floodlight pool contrast: from LAMP_GAIN in the gaps to LAMP_FULL in the pools
const LAMP_GAIN = 1.9, LAMP_FULL = 8.4;
// What the lamps of a real circuit give beside the road, as shares of the light on it (FIA floodlighting guide): nearly all
// of it two metres out, RUNOFF_LIGHT from BESIDE_TO metres on, and LAMP_SPILL once FENCE_TO metres behind the first barrier.
// A road without a barrier is taken to have one NO_FENCE metres from its edge. SHADE_TO: metres the grid looks out.
const BESIDE_FROM = 1.5, BESIDE_TO = 4.5, RUNOFF_LIGHT = 0.66, FENCE_TO = 4.5, NO_FENCE = 14, SHADE_TO = 36, LAMP_SPILL = 0.15, BACK_NEAR = 2.2, BACK_FAR = 2.4;
const GLOWS = 4; // places with a light of their own colour that a circuit may have, beside its stands
const GROUND_BOUNCE = 0.07; // share of the sunlight that comes back up from the ground
const DOME_R = 1400;
const SHADOW_HALF = 24;
const SHADOW_HALF_COCKPIT = 11;
const SHADOW_HALF_PARKED = 7;
const SHADOW_RES = 2048;
const SHADOW_FAR_HALF = 125;
const SHADOW_FAR_RES = 2048;
const SHADOW_HERO_HALF = 3.6;
const SHADOW_HERO_RES = 1024;
export const HERO_SHADOW_LAYER = 27;

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #ifndef BAKE_ENV
  gl_Position.z = gl_Position.w;
  #endif
}`;

// A repeating 64³ two-channel RG Perlin-Worley volumetric cloud field shared by
// all weather moods. Channel R carries sculpted Perlin-Worley cumulus macro mass
// (cauliflower domes with crisp billow silhouettes); channel G carries multi-scale
// periodic inverted Worley cellular detail for volumetric edge erosion.
function cloudField() {
  const n = 64;
  const perlin = new Float32Array(n ** 3);
  let seed = 0x4083;
  const nextRand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (const cells of [4, 8, 16, 32]) {
    const lattice = new Float32Array(cells ** 3);
    for (let i = 0; i < lattice.length; ++i) lattice[i] = nextRand();
    const lo = new Int32Array(n), hi = new Int32Array(n), blend = new Float32Array(n);
    for (let i = 0; i < n; ++i) {
      const at = cells * i / n;
      lo[i] = Math.floor(at);
      hi[i] = (lo[i] + 1) % cells;
      blend[i] = smoothstep(at - lo[i]);
    }
    const weight = Math.pow(4 / cells, 0.88);
    let k = 0;
    for (let z = 0; z < n; ++z) for (let y = 0; y < n; ++y) {
      const a = (lo[z] * cells + lo[y]) * cells;
      const b = (lo[z] * cells + hi[y]) * cells;
      const c = (hi[z] * cells + lo[y]) * cells;
      const d = (hi[z] * cells + hi[y]) * cells;
      const v = blend[y], w = blend[z];
      for (let x = 0; x < n; ++x) {
        const u = blend[x], l = lo[x], r = hi[x];
        const z0 = (lattice[a + l] * (1 - u) + lattice[a + r] * u) * (1 - v)
          + (lattice[b + l] * (1 - u) + lattice[b + r] * u) * v;
        const z1 = (lattice[c + l] * (1 - u) + lattice[c + r] * u) * (1 - v)
          + (lattice[d + l] * (1 - u) + lattice[d + r] * u) * v;
        perlin[k++] += weight * (z0 * (1 - w) + z1 * w);
      }
    }
  }

  // Periodic 3D inverted Worley cellular field computed at 32³ (sub-10ms boot)
  // and trilinearly upsampled cleanly into the 64³ hardware-filtered volume.
  const nw = 32;
  const makeWorley32 = (cells) => {
    const c2 = cells * cells;
    const pts = new Float32Array(cells * c2 * 3);
    for (let i = 0; i < pts.length; ++i) pts[i] = nextRand();
    const out = new Float32Array(nw ** 3);
    const invNw = cells / nw;
    let idx = 0;
    for (let z = 0; z < nw; ++z) {
      const pz = z * invNw;
      const cz = Math.floor(pz);
      for (let y = 0; y < nw; ++y) {
        const py = y * invNw;
        const cy = Math.floor(py);
        for (let x = 0; x < nw; ++x) {
          const px = x * invNw;
          const cx = Math.floor(px);
          let minD2 = 1e9;
          for (let dz = -1; dz <= 1; ++dz) {
            const nz = ((cz + dz) % cells + cells) % cells;
            const oz = cz + dz;
            const zBase = nz * c2;
            for (let dy = -1; dy <= 1; ++dy) {
              const ny = ((cy + dy) % cells + cells) % cells;
              const oy = cy + dy;
              const yBase = (zBase + ny * cells) * 3;
              for (let dx = -1; dx <= 1; ++dx) {
                const nx = ((cx + dx) % cells + cells) % cells;
                const p3 = yBase + nx * 3;
                const ddx = (cx + dx + pts[p3]) - px;
                const ddy = (oy + pts[p3 + 1]) - py;
                const ddz = (oz + pts[p3 + 2]) - pz;
                const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
                if (d2 < minD2) minD2 = d2;
              }
            }
          }
          // Inverted Worley dome: 1.0 at puffed cell core, 0.0 at cellular cusp
          const d = Math.min(1.0, Math.sqrt(minD2) * 0.92);
          out[idx++] = 1.0 - d * d;
        }
      }
    }
    return out;
  };

  const w4 = makeWorley32(4);
  const w8 = makeWorley32(8);
  const w12 = makeWorley32(12);
  const sample32 = (arr, x, y, z) => {
    const fx = x * 0.5, fy = y * 0.5, fz = z * 0.5;
    const x0 = Math.floor(fx) & 31, x1 = (x0 + 1) & 31;
    const y0 = Math.floor(fy) & 31, y1 = (y0 + 1) & 31;
    const z0 = Math.floor(fz) & 31, z1 = (z0 + 1) & 31;
    const ux = fx - Math.floor(fx), uy = fy - Math.floor(fy), uz = fz - Math.floor(fz);
    const a = (z0 * nw + y0) * nw, b = (z0 * nw + y1) * nw;
    const c = (z1 * nw + y0) * nw, d = (z1 * nw + y1) * nw;
    const v0 = (arr[a + x0] * (1 - ux) + arr[a + x1] * ux) * (1 - uy)
      + (arr[b + x0] * (1 - ux) + arr[b + x1] * ux) * uy;
    const v1 = (arr[c + x0] * (1 - ux) + arr[c + x1] * ux) * (1 - uy)
      + (arr[d + x0] * (1 - ux) + arr[d + x1] * ux) * uy;
    return v0 * (1 - uz) + v1 * uz;
  };

  const rawR = new Float32Array(n ** 3);
  const rawG = new Float32Array(n ** 3);
  let sumR = 0, sumR2 = 0, sumG = 0, sumG2 = 0;
  let k = 0;
  for (let z = 0; z < n; ++z) for (let y = 0; y < n; ++y) for (let x = 0; x < n; ++x) {
    // Normalize Perlin sum (~0.0..2.0) into [0..1]
    const pNorm = Math.min(1, Math.max(0, perlin[k] * 0.50));
    const macroW = sample32(w4, x, y, z) * 0.64 + sample32(w8, x, y, z) * 0.36;
    const detailW = sample32(w8, x, y, z) * 0.48 + sample32(w12, x, y, z) * 0.52;
    // Schneider Perlin-Worley cumulus blend: puffs Perlin clouds into domed lobes
    const rVal = pNorm * 0.62 + macroW * 0.38;
    rawR[k] = rVal;
    rawG[k] = detailW;
    sumR += rVal; sumR2 += rVal * rVal;
    sumG += detailW; sumG2 += detailW * detailW;
    k++;
  }
  const invN = 1 / k;
  const meanR = sumR * invN;
  const stdR = Math.max(1e-4, Math.sqrt(Math.max(0, sumR2 * invN - meanR * meanR)));
  const meanG = sumG * invN;
  const stdG = Math.max(1e-4, Math.sqrt(Math.max(0, sumG2 * invN - meanG * meanG)));

  const rg = new Uint8Array(k * 2);
  for (let i = 0; i < k; ++i) {
    // Calibrated mean=0.50, std=0.165 on R so every weather preset's cloudCover matches physically
    const rCal = Math.min(1, Math.max(0, 0.50 + ((rawR[i] - meanR) / stdR) * 0.165));
    // Full-contrast [0..1] Worley billow detail on G for sculptural edge erosion
    const gCal = Math.min(1, Math.max(0, 0.50 + ((rawG[i] - meanG) / stdG) * 0.24));
    rg[i * 2] = Math.round(rCal * 255);
    rg[i * 2 + 1] = Math.round(gCal * 255);
  }

  const texture = new THREE.Data3DTexture(rg, n, n, n);
  texture.format = THREE.RGFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

let _sharedCloudNoise = null;
function getSharedCloudNoise() {
  if (!_sharedCloudNoise) _sharedCloudNoise = cloudField();
  return _sharedCloudNoise;
}

let _fallbackCircuitLightMap = null;
function getFallbackCircuitLightMap() {
  if (!_fallbackCircuitLightMap) {
    const data = new Uint8Array([0, 0, 0, 255]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    _fallbackCircuitLightMap = tex;
  }
  return _fallbackCircuitLightMap;
}

const ROW_FAR = 150; // m round the place ahead of the car
const ROW_PIECES = 12, ROW_STEP = 4, ROW_BEND = 1.6; // pieces of the truss that surfaces mirror, and lamps to a piece

/** The row as straight pieces of ROW_STEP lamps, fewer at the end of a run and in a tight bend: { a, b (the lamps at both ends), n (steps from one to the other), last (the run ends with b), x, z (its middle) }. */
export function rowPieces(lamps, ends) {
  const out = [];
  for (let i = 0; i + 1 < lamps.length;) {
    let n = 0;
    while (n < ROW_STEP && i + n + 1 < lamps.length && !ends[i + n]) {
      if (n > 1) {
        // a piece whose lamps hang more than ROW_BEND beside the straight line between its ends is none
        const a = lamps[i].pos, b = lamps[i + n + 1].pos, l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        let off = 0;
        for (let k = 1; k <= n; k++) { const p = lamps[i + k].pos; off = Math.max(off, Math.abs((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)) / l); }
        if (off > ROW_BEND) break;
      }
      n++;
    }
    if (n) out.push({ a: lamps[i], b: lamps[i + n], n, last: i + n + 1 >= lamps.length || Boolean(ends[i + n]), x: (lamps[i].pos.x + lamps[i + n].pos.x) / 2, z: (lamps[i].pos.z + lamps[i + n].pos.z) / 2, d: 0 });
    i += Math.max(n, 1);
  }
  return out;
}

/**
 * Which lamp of the truss stands in the direction `to` over the ground as seen from `from` (both in plan): xyz = its
 * place, w = strength, 0 where the row does not lie that way. `beside`: how far it stands beside that direction and
 * half the way to the next lamp, both as the sine of an angle.
 */
export const LAMP_ROW_GLSL = /* glsl */ `
uniform vec4 uLampRow[${ROW_PIECES * 2}];
vec4 lampOfRow(vec2 from, vec2 to, out vec2 beside) {
  vec4 best = vec4(0.0);
  float near = 1e6;
  beside = vec2(1.0);
  for (int i = 0; i < ${ROW_PIECES}; i++) {
    vec4 a = uLampRow[2 * i], b = uLampRow[2 * i + 1];
    if (a.w < 0.004) continue;
    vec2 e = b.xz - a.xz, o = a.xz - from;
    float d = to.x * e.y - to.y * e.x + 1e-6, u = (o.x * to.y - o.y * to.x) / d, s = (o.x * e.y - o.y * e.x) / d;
    float n = floor(b.w), k = u * n; // half a step beyond the last lamp of a piece the look still belongs to it
    if (s < 0.5 || s > near || k < -0.5 || k > n + 0.5) continue;
    near = s;
    best = vec4(mix(a.xyz, b.xyz, clamp(floor(k + 0.5), 0.0, n) / n), a.w);
    vec2 way = best.xz - from;
    float far = max(length(way), 0.5);
    beside = vec2((to.x * way.y - to.y * way.x) / far, 0.5 * abs(d) / (n * far));
  }
  return best;
}
`;

/**
 * Needs LAMP_ROW_GLSL. What a wet ground shows of the string of lamps: under each lamp an upright column of light. The rough
 * film widens it the nearer it comes to whoever looks, no two lamps are equally bright or white, and far down the row the
 * columns run together into one soft band. at = the place on the ground, lean = how far the uneven film turns the look aside,
 * rough = how far the film scatters it up and down. Every piece of the row adds its own, so nothing ends on a ruled line.
 * A long lens brings the lamps nearer to each other than the film spreads their light, and would show one white sheet: the
 * columns are as narrow in its picture as in any other (uLampLens).
 */
export const LAMP_WET_GLSL = /* glsl */ `
uniform float uLampLens;
vec2 rowDice(vec2 lamp) { vec3 q = fract(vec3(lamp.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
vec3 lampRowOnWet(vec3 at, float lean, float rough) {
  vec2 from = cameraPosition.xz, to = at.xz - from;
  float eye = max(length(to), 0.5);
  to /= eye;
  vec3 V = normalize(cameraPosition - at), sum = vec3(0.0);
  float lens = mix(uLampLens, sqrt(uLampLens), 0.35);
  to = normalize(to + vec2(-to.y, to.x) * (lean * lens));
  float wide = (0.0052 + 0.036 * V.y) * lens;
  for (int i = 0; i < ${ROW_PIECES}; i++) {
    vec4 a = uLampRow[2 * i], b = uLampRow[2 * i + 1];
    if (a.w < 0.004) continue;
    vec2 toA = a.xz - from, toB = b.xz - from, e = toB - toA;
    if (dot(toA, to) < 0.5 && dot(toB, to) < 0.5) continue;
    // how far each end of the piece lies beside the look, in widths of a column
    float endA = to.x * toA.y - to.y * toA.x, endB = to.x * toB.y - to.y * toB.x, aside = 81.0 * wide * wide;
    if (endA * endB > 0.0 && endA * endA > aside * dot(toA, toA) && endB * endB > aside * dot(toB, toB)) continue;
    endA /= max(length(toA), 0.5) * wide; endB /= max(length(toB), 0.5) * wide;
    // A piece that ends where the next begins leaves that lamp to it (its number of lamps comes with a half added)
    float whole = floor(b.w), most = b.w - whole > 0.25 ? whole : whole - 1.0, d = to.x * e.y - to.y * e.x;
    float k = endA * endB < 0.0 ? clamp((toA.x * to.y - toA.y * to.x) / (abs(d) < 1e-4 ? 1e-4 : d), 0.0, 1.0) * whole : abs(endA) < abs(endB) ? 0.0 : whole;
    float k0 = clamp(floor(k + 0.5), 0.0, most), k1 = clamp(k < k0 ? k0 - 1.0 : k0 + 1.0, 0.0, most);
    vec3 A = mix(a.xyz, b.xyz, k0 / whole), B = mix(a.xyz, b.xyz, k1 / whole), P = mix(a.xyz, b.xyz, k / whole), L = P - at;
    float far = length(L);
    // Everything but the columns themselves goes by the place on the truss that is looked at, so nothing steps from lamp to lamp
    // A lamp this side of the place on the road does not lie in it
    float beyond = smoothstep(0.0, 3.0, dot(L.xz, to));
    if (beyond <= 0.0) continue;
    L /= far;
    vec3 H = normalize(L + V);
    float tilt = sqrt(max(1.0 - H.y * H.y, 0.0)) / rough, tall = 1.0 / (1.0 + tilt * tilt);
    vec2 wayA = A.xz - from, wayB = B.xz - from, way = P.xz - from;
    vec2 beside = vec2(to.x * wayA.y - to.y * wayA.x, to.x * wayB.y - to.y * wayB.x) / vec2(max(length(wayA), 0.5), max(length(wayB), 0.5)) / wide;
    float gap = abs(e.x * way.y - e.y * way.x) / (whole * max(dot(way, way), 0.25) * wide); // from one column to the next, in widths
    vec2 line = exp(-beside * beside), dA = rowDice(floor(A.xz * 3.0)), dB = rowDice(floor(B.xz * 3.0));
    if (k1 == k0) line.y = 0.0;
    vec3 one = (line.x * (0.55 + 0.9 * dA.x)) * mix(vec3(0.90, 1.0, 0.965), vec3(1.0, 0.94, 0.85), dA.y) + (line.y * (0.55 + 0.9 * dB.x)) * mix(vec3(0.90, 1.0, 0.965), vec3(1.0, 0.94, 0.85), dB.y);
    // Closer together than a column is wide: the piece is one stretch of light with soft ends, however it bends away
    float dense = 1.77 * whole / max(abs(endA - endB), 1e-3) * 0.5 * abs(endA / sqrt(9.0 + endA * endA) - endB / sqrt(9.0 + endB * endB));
    one = mix(vec3(0.955, 0.97, 0.91) * (0.34 * dense / (1.0 + dense)), one, smoothstep(1.8, 2.8, gap));
    float mirror = 0.045 + 0.955 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
    // the light of a lamp far down the row is spread over more road, and that of a wide column too
    sum += one * (a.w * tall * tall * mirror * beyond / (1.0 + far * far * uLampLens / 3000.0) * min(1.0, 0.0085 * lens / wide + 0.25));
  }
  return sum;
}
`;

/** What a wet ground shows of the lamps, all of them together, added to the light "on" it: near white, never a burnt sheet. */
export const LAMP_SHEEN_GLSL = /* glsl */ `
vec3 lampSheen(vec3 on, vec3 lamps, float most) {
  float room = max(most - max(on.g, 0.0), 0.12 * most);
  return on + lamps * (room / (room + max(lamps.g, max(lamps.r, lamps.b))));
}
`;

/** Needs uLampLens. The lamps of the masts and fences near by as light on the ground: each lies on the line to whoever looks, as broad as the ground is rough; wet: a narrower column (tight = 1). */
export const LAMP_GLINT_GLSL = /* glsl */ `
uniform vec4 uLampGlint[6];
uniform vec4 uLampGlintLook[6];
vec3 lampGlints(vec3 at, vec3 n, float rough, float tight) {
  vec3 V = normalize(cameraPosition - at), sum = vec3(0.0), aside = normalize(vec3(V.z, 0.0, 1e-5 - V.x));
  float narrow = mix(1.0, 1.5 / uLampLens, tight) - 1.0;
  for (int k = 0; k < 6; k++) {
    vec3 to = uLampGlint[k].xyz - at;
    float far = length(to);
    vec3 H = normalize(to / far + V);
    H = normalize(H + aside * (dot(H - n, aside) * narrow));
    float nh = dot(n, H), a = rough * rough + 0.8 * uLampGlintLook[k].a / (far * far); // the lamp has a size of its own
    float d = a / (nh * nh * (a - 1.0) + 1.0);
    sum += uLampGlintLook[k].rgb * (uLampGlint[k].w * d * d * (0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0)));
  }
  return sum;
}
`;

/**
 * The same light on paving, kerbs and painted lines beside the road, which are as wet as the road but rougher: put before
 * opaque_fragment. wet = 0..1 in the shader. The road's own shader does this with more care (track.js).
 */
export const LAMP_WET_PARS = `#ifndef LAMP_WET
#define LAMP_WET
uniform float uLampSharp; // 1 on the high step, the only one that pays for this beside the road
${LAMP_ROW_GLSL}${LAMP_WET_GLSL}${LAMP_GLINT_GLSL}${LAMP_SHEEN_GLSL}
#endif
`;
export const lampsOnWetPaving = (wet, share = "0.5") => /* glsl */ `
if (uLampSharp > 0.5 && ${wet} > 0.02 && uNightLampStrength > 0.01) {
  vec3 lwN = normalize(mix(vec3(0.0, 1.0, 0.0), inverseTransformDirection(normal, viewMatrix), 0.35));
  vec2 lwAt = vAtmoWorldPos.xz;
  float lwLean = (0.006 * sin(lwAt.x * 2.7 + 1.9 * sin(lwAt.y * 1.3)) + 0.004 * sin(lwAt.y * 5.1 + lwAt.x * 3.3)) * min(1.0, 2.5 * max(cameraPosition.y - vAtmoWorldPos.y, 0.0) / max(distance(cameraPosition.xz, lwAt), 0.5));
  float lwFlat = smoothstep(0.05, 0.3, (cameraPosition.y - vAtmoWorldPos.y) / max(distance(cameraPosition, vAtmoWorldPos), 0.5)); // seen flat, patches of the film would lie across a column as bars
  float lwFilm = 0.55 + 0.45 * lwFlat * sin(lwAt.x * 1.9 + 1.7 * sin(lwAt.y * 1.1 + 0.6)) * sin(lwAt.y * 2.3 + 1.3 * sin(lwAt.x * 0.8));
  vec3 lwRow = lampRowOnWet(vAtmoWorldPos, lwLean, 0.15) * (5.4 * lwFilm);
  vec3 lwAll = (lwRow + lampGlints(vAtmoWorldPos, lwN, 0.13, 1.0) * (3.0 * smoothstep(0.1, 0.7, uNightDarken))) * (${share} * ${wet});
  outgoingLight = lampSheen(outgoingLight, lwAll, 0.42); // its stones stand up out of the film: a sheen, never a mirror
}
`;

// Shared world-space atmosphere, cloud shadow & directional aerial perspective
// uniforms. Initialized immediately at module load so samplers are never null.
export const WORLD_ATMO = {
  uCloudNoise: { value: getSharedCloudNoise() },
  uCloudShadowMap: { value: getFallbackCircuitLightMap() }, // red: share of the sunlight the clouds keep back
  uCloudRun: { value: new THREE.Vector4(0, 0, 0, 0) },
  ...AIR,
  uCircuitLightMap: { value: getFallbackCircuitLightMap() },
  uCircuitBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
  uNightLampStrength: { value: 0.0 },
  uNightDarken: { value: 0.0 },
  uLampAim: { value: 0.0 }, // 0..1: the lamps light from where they stand (Medium and High), not from the moon's side
  // For the shadows cars draw themselves (presentation.js), not for shaders: the way the near shadows come from and how far
  // they are the lamps' (w), the middle of the ground they cover and half its width (w), and 1 on the high step (this one also for wet paving)
  uLampCast: { value: new THREE.Vector4(0, 1, 0, 0) },
  uLampCastAt: { value: new THREE.Vector4(0, 0, 0, 1) },
  uLampSharp: { value: 0 },
  uLampLens: { value: 1 }, // how much a long lens narrows the picture: 1 for the camera behind the car, 0.2 for a television camera far away
  uCloudCover: { value: 0.43 },
  uCloudTime: { value: 0.0 },
  uSunDir: { value: new THREE.Vector3(0.95, 0.25, 0.20).normalize() },
  uSunDisc: { value: 1.0 },
  uSunGlowColor: { value: new THREE.Color(0xffbe6c) },
  uFogColor: { value: new THREE.Color(0xdfb28a) },
  uSkyHorizonColor: { value: new THREE.Color(0xffb878) },
  uSkyTopColor: { value: new THREE.Color(0x113d7d) },
  uAtmoGroundY: { value: 0.0 },
  uHazeBoost: { value: 0.36 },
  uWetness: { value: 0.0 },
  uMist: { value: 0.0 }, // banks of mist on the hills, 0..1
  uGradeLift: { value: new THREE.Vector3() },
  uGradeGain: { value: new THREE.Vector3(1.055, 1.005, 0.945) },
  uGradeSat: { value: 1.06 },
  uHeadlightPos: { value: new THREE.Vector3(0, -999, 0) },
  uHeadlightDir: { value: new THREE.Vector3(0, 0, 1) },
  uHeadlightInt: { value: 0.0 },
  uNearestPolePos: { value: new THREE.Vector3(0, -999, 0) },
  uNearestPoleColor: { value: new THREE.Color(0xf4eee4) },
  uNearestPoleInt: { value: 0.0 },
  uLampGlint: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, -999, 0, 0)) }, // the lamps whose sheen lies on the road, as streaks when it is wet: place and strength, the strongest first
  // The truss of a street circuit near by, as straight pieces between two of its lamps: place of the one and its strength,
  // place of the other and how many lamps further along the row that is, with a half added where the row ends there. For what mirrors the string of lamps (LAMP_ROW_GLSL)
  uLampRow: { value: Array.from({ length: ROW_PIECES * 2 }, () => new THREE.Vector4(0, -999, 0, 0)) },
  uLampRowShare: { value: 0.0 }, // share of the light ahead of the car that comes from such a row: it throws no one shadow
  // Light that is neither the race lamps' nor the stands': the cold glow of a big screen. Place and metres it reaches,
  // and its colour times its strength. Fixed for a circuit, so nothing comes or goes as the camera moves. A structure and
  // not two arrays: three.js sends an array to the graphics card again for every material, a structure only when it changes
  uGlow: { value: Array.from({ length: GLOWS }, () => ({ at: new THREE.Vector4(0, -999, 0, 1), tint: new THREE.Vector3() })) },
  uLampGlintLook: { value: Array.from({ length: 6 }, () => new THREE.Vector4(1, 1, 1, 1)) }, // and for each its colour and how large it is against the head of a mast (a = that squared)
  uPoleGlow: { value: [new THREE.Vector4(0, -999, 0, 0), new THREE.Vector4(0, -999, 0, 0)] }, // place and strength of the two lamps that light the haze
  uHeroShadowWeight: { value: 1.0 },
  uLocalShade: { value: 0.0 },
  uFastShadow: { value: 0.0 },
};

// Colours of light as a camera balanced for the 5,700 K of the race lamps sees them: floodlights of 3,000 K on the stands,
// the mixed white of a big screen
const STAND_GLOW = [1.0, 0.85, 0.68], SCREEN_GLOW = [0.55, 0.72, 1.0];
// The lamps' light in the dusk, where the sky still helps, and what the full night changes. Photographs of night races show the
// lit road darker than a middle grey: what comes near white is paint, lamps and what they mirror in
const LAMP_DUSK = 1.02, LAMP_NIGHT = -0.10;
/** How much of the one drawn shadow is gone under a row of lamps. */
export const ROW_SOFT = 0.85;
const LAMP_KEY = 0.55; // share of the lamp light that comes from one side and casts shadows

const DIR_SHADOW_RE =
  /[ \t]*#if\s+defined\(\s*USE_SHADOWMAP\s*\)\s*&&\s*\(\s*UNROLLED_LOOP_INDEX\s*<\s*NUM_DIR_LIGHT_SHADOWS\s*\)[\s\S]*?directionalShadowMap\s*\[\s*i\s*\][\s\S]*?#endif/;
const SPOT_INFO_RE =
  /getSpotLightInfo\(\s*spotLight\s*,\s*geometryPosition\s*,\s*directLight\s*\)\s*;/;

/**
 * Deterministic program cache key for materials whose `onBeforeCompile` ONLY calls
 * `applyWorldAtmosphere(shader, opts)` — prevents duplicate FXC shader compilations
 * across scene builders that share identical atmosphere GLSL.
 */
export function atmoCacheKey({
  cloudShadows = true,
  dualCascade = true,
  aerialPerspective = false,
  circuitLight = true,
  circuitLightScale = 1.0,
  cloudStrength = 0.76,
  farFadeStart = 145.0,
  farFadeEnd = 215.0,
  wetSurface = false,
  wetDarken = 0.42,
  wetRoughMin = 0.20,
  wetSplashH = 1.4,
} = {}) {
  return `ApexAtmo2026_${cloudShadows ? 1 : 0}${dualCascade ? 1 : 0}${aerialPerspective ? 1 : 0}${circuitLight ? 1 : 0}${wetSurface ? 1 : 0}_${Number(cloudStrength).toFixed(3)}_${Number(farFadeStart).toFixed(1)}_${Number(farFadeEnd).toFixed(1)}_${Number(circuitLightScale).toFixed(3)}_${wetSurface ? `${Number(wetDarken).toFixed(2)}_${Number(wetRoughMin).toFixed(2)}_${Number(wetSplashH).toFixed(2)}` : "0"}`;
}

/**
 * Inject shared world-space dynamic cloud shadows, dual-cascade 180m directional
 * shadow blending, boot-baked world-XZ circuit floodlight irradiance, and optional
 * height-aware directional Mie aerial perspective into any Three.js lit shader
 * inside onBeforeCompile.
 */
const clampScale = (v) => Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 1).toFixed(3);

export function applyWorldAtmosphere(shader, {
  cloudShadows = true,
  dualCascade = true,
  aerialPerspective = false,
  circuitLight = true,
  circuitLightScale = 1.0,
  cloudStrength = 0.76,
  farFadeStart = 145.0,
  farFadeEnd = 215.0,
  wetSurface = false,
  wetDarken = 0.42,
  wetRoughMin = 0.20,
  wetSplashH = 1.4,
  lampPoints = true,
} = {}) {
  if (!shader) return;
  shader.uniforms = shader.uniforms || {};
  Object.assign(shader.uniforms, WORLD_ATMO);

  const needWorldPos = cloudShadows || aerialPerspective || circuitLight || wetSurface;
  if (needWorldPos && typeof shader.vertexShader === "string") {
    if (!shader.vertexShader.includes("varying vec3 vAtmoWorldPos;")) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vAtmoWorldPos;\n",
      );
    }
    if (!shader.vertexShader.includes("vAtmoWorldPos =")) {
      const wpAssign = `
#ifdef USE_INSTANCING
  vAtmoWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
`;
      if (shader.vertexShader.includes("#include <begin_vertex>")) {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>${wpAssign}`,
        );
      } else if (shader.vertexShader.includes("#include <project_vertex>")) {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <project_vertex>",
          `${wpAssign}#include <project_vertex>`,
        );
      }
    }
  }

  if (wetSurface && typeof shader.vertexShader === "string") {
    if (!shader.vertexShader.includes("varying vec3 vAtmoWorldNormal;")) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vAtmoWorldNormal;\nvarying float vAtmoSplashY;\n",
      );
    }
    if (!shader.vertexShader.includes("vAtmoWorldNormal =")) {
      const wnAssign = `
#ifdef USE_INSTANCING
  vAtmoWorldNormal = normalize( mat3( modelMatrix ) * mat3( instanceMatrix ) * objectNormal );
  vAtmoSplashY = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).y - ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).y;
#else
  vAtmoWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
  vAtmoSplashY = -999.0;
#endif
`;
      if (shader.vertexShader.includes("#include <begin_vertex>")) {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>${wnAssign}`,
        );
      } else if (shader.vertexShader.includes("#include <project_vertex>")) {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <project_vertex>",
          `${wnAssign}#include <project_vertex>`,
        );
      }
    }
  }

  if (typeof shader.fragmentShader !== "string") return;

  if (!shader.fragmentShader.includes("uniform sampler2D uCloudShadowMap;")) {
    const fragHeader = `#include <common>
${needWorldPos && !shader.fragmentShader.includes("varying vec3 vAtmoWorldPos;") ? "varying vec3 vAtmoWorldPos;\n" : ""}uniform sampler2D uCloudShadowMap;
uniform sampler2D uCircuitLightMap;
uniform vec4 uCircuitBounds;
uniform float uNightLampStrength;
uniform float uNightDarken;
uniform float uLampAim;
uniform vec4 uLampCast;
float atmoBlockAway = 0.0; // metres from this place to what shades it in the near shadows, toward their light
float atmoKeyShade = 1.0; // what the drawn shadows leave of the light that comes from the lamps' side
uniform float uCloudCover;
uniform float uCloudTime;
uniform vec3 uSunDir;
uniform float uSunDisc;
uniform vec3 uSunGlowColor;
uniform vec3 uFogColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyTopColor;
uniform float uAtmoGroundY;
uniform float uHazeBoost;
uniform float uHeroShadowWeight;
uniform float uFastShadow;
uniform vec4 uCloudRun;
${needWorldPos && circuitLight ? `// The lamps round the circuit at this place: r = their light on level ground, gba = where it comes from (x, z, y).
// The longer that arrow, the more of the light comes from one side. It points down where the light is not the race
// lamps' but the stands' own, which is warmer
vec4 atmoLampTexel(vec3 wp) {
  if (uNightLampStrength < 0.004 || uCircuitBounds.z <= 0.0) return vec4(0.0);
  vec2 at = (wp.xz - uCircuitBounds.xy) * uCircuitBounds.zw;
  if (at.x < 0.002 || at.x > 0.998 || at.y < 0.002 || at.y > 0.998) return vec4(0.0);
  return textureLod(uCircuitLightMap, at, 0.0);
}
${lampPoints ? `#if defined( USE_CLEARCOAT ) && !defined( LAMP_POINTS )
#define LAMP_POINTS
${LAMP_ROW_GLSL}uniform vec4 uLampGlint[6];
uniform vec4 uLampGlintLook[6];
#endif
` : ""}struct Glow { vec4 at; vec3 tint; };
uniform Glow uGlow[${GLOWS}];
vec4 atmoLampHere = vec4(0.0); // what atmoLamps last read, for the light that comes from one side
vec3 atmoLamps(vec3 wp) {
  if (uNightLampStrength < 0.004) return vec3(0.0);
  vec4 lamps = atmoLampHere = atmoLampTexel(wp);
  float race = lamps.r * 8.0;
  // Stands and screens light what is near them in their own colour, where the race lamps are aimed away
  vec3 glow = vec3(0.0);
  if (race < 2.4) for (int i = 0; i < ${GLOWS}; i++) {
    vec3 d = wp - uGlow[i].at.xyz;
    float q = 1.0 - dot(d, d) / (uGlow[i].at.w * uGlow[i].at.w);
    if (q > 0.0) glow += uGlow[i].tint * (q * q);
  }
  // Once it is dark the cameras open up for the lit road: it is the brightest thing in the picture, not a grey band.
  // Under the race lamps their white is all the eye and the camera see: the other colours show where those are aimed away
  vec3 white = mix(vec3(0.985, 0.985, 0.975), vec3(${STAND_GLOW.map((v) => v.toFixed(2)).join(", ")}), 1.0 - smoothstep(-0.6, -0.05, lamps.a));
  return (white * (race * (${LAMP_DUSK.toFixed(2)} + ${LAMP_NIGHT.toFixed(2)} * smoothstep(0.4, 1.0, uNightDarken))) + glow * (1.0 - smoothstep(0.4, 2.4, race))) * (uNightLampStrength * ${clampScale(circuitLightScale)});
}
` : ""}float atmoCloudVis(vec3 wp, float strength) {
  float cloudAct = smoothstep(0.06, 0.20, uSunDir.y) * smoothstep(0.05, 0.25, uSunDisc) * smoothstep(0.08, 0.36, uCloudCover);
  if (cloudAct <= 0.001) return 1.0;
  // The clouds of the sky themselves: down along the sun to the level the picture was made for
  vec2 at = (wp.xz - uSunDir.xz * ((wp.y - uAtmoGroundY) / max(uSunDir.y, 0.12))) * uCloudRun.z + uCloudRun.xy;
  float sh = textureLod(uCloudShadowMap, at, 0.0).r;
  return 1.0 - sh * strength * cloudAct;
}
`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", fragHeader);
  }

  if (wetSurface) {
    if (!shader.fragmentShader.includes("varying vec3 vAtmoWorldNormal;")) {
      const extraWetUniform = !shader.fragmentShader.includes("uniform float uWetness;") ? "uniform float uWetness;\n" : "";
      const extraHlUniform = !shader.fragmentShader.includes("uniform vec3 uHeadlightPos;") ? "uniform vec3 uHeadlightPos;\n" : "";
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <common>",
        `#include <common>\n${extraWetUniform}${extraHlUniform}varying vec3 vAtmoWorldNormal;\nvarying float vAtmoSplashY;\n`,
      );
    }
    const darkenLit = Math.max(0, Math.min(0.85, Number(wetDarken) || 0.42)).toFixed(3);
    const roughMinLit = Math.max(0.05, Math.min(0.95, Number(wetRoughMin) || 0.20)).toFixed(3);
    const splashLit = Math.max(0.30, Number(wetSplashH) || 1.4).toFixed(3);
    if (shader.fragmentShader.includes("#include <color_fragment>") && !shader.fragmentShader.includes("atmoWetMask")) {
      const wetColorBlock = `#include <color_fragment>
float atmoWetMask = 0.0;
if ( uWetness > 0.005 ) {
  float atmoWetW = clamp( uWetness, 0.0, 1.0 );
  vec3 atmoWN = normalize( vAtmoWorldNormal );
  float atmoUpRain = smoothstep( 0.15, 0.78, atmoWN.y );
  float atmoWallMask = 1.0 - abs( atmoWN.y );
  float atmoStreakCoord = ( vAtmoWorldPos.x + vAtmoWorldPos.z ) * 3.8 + sin( vAtmoWorldPos.x * 1.1 - vAtmoWorldPos.z * 0.9 ) * 1.6;
  float atmoStreak = smoothstep( 0.25, 0.85, 0.5 + 0.5 * sin( atmoStreakCoord ) * cos( atmoStreakCoord * 0.57 + vAtmoWorldPos.y * 0.22 ) );
  float atmoRunoff = atmoWallMask * ( 0.32 + 0.58 * atmoStreak );
  float atmoLocalH = vAtmoSplashY > -500.0 ? vAtmoSplashY : ( vAtmoWorldPos.y - uAtmoGroundY );
  float atmoInstSplash = smoothstep( -0.25, 0.05, atmoLocalH ) * ( 1.0 - smoothstep( 0.15, ${splashLit}, atmoLocalH ) );
  float atmoCarSplash = 0.0;
  if ( uHeadlightPos.y > -500.0 ) {
    float atmoCarDist = length( vAtmoWorldPos.xz - uHeadlightPos.xz );
    float atmoRoadH = vAtmoWorldPos.y - ( uHeadlightPos.y - 0.50 );
    atmoCarSplash = smoothstep( -0.35, 0.05, atmoRoadH )
      * ( 1.0 - smoothstep( 0.15, ${splashLit}, atmoRoadH ) )
      * ( 1.0 - smoothstep( 65.0, 130.0, atmoCarDist ) );
  }
  float atmoSplashZone = max( atmoInstSplash, atmoCarSplash ) * atmoWallMask;
  atmoWetMask = clamp( max( atmoUpRain * 0.95, max( atmoRunoff * 0.72, atmoSplashZone * 0.92 ) ), 0.0, 1.0 ) * atmoWetW;
  diffuseColor.rgb *= ( 1.0 - atmoWetMask * ${darkenLit} );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.93, 0.96, 1.02 ), atmoWetMask * 0.35 );
}`;
      shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", wetColorBlock);
    }
    if (shader.fragmentShader.includes("#include <roughnessmap_fragment>") && !shader.fragmentShader.includes("atmoWetRough")) {
      const wetRoughBlock = `#include <roughnessmap_fragment>
if ( atmoWetMask > 0.002 ) {
  float atmoWetRough = min( roughnessFactor, mix( roughnessFactor, ${roughMinLit}, atmoWetMask ) );
  roughnessFactor = atmoWetRough;
}`;
      shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", wetRoughBlock);
    }
  }

  if (!shader.fragmentShader.includes("atmoVogelShadow") && shader.fragmentShader.includes("#include <shadowmap_pars_fragment>")) {
    const vogelHelper = `#include <shadowmap_pars_fragment>
#ifdef USE_SHADOWMAP
float atmoVogelShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
  vec3 sc = shadowCoord.xyz / max( shadowCoord.w, 1e-6 );
  float slopeBias = clamp( max( abs( dFdx( sc.z ) ), abs( dFdy( sc.z ) ) ) * 0.35, 0.0, 0.00028 );
  sc.z += shadowBias - slopeBias;
  if ( sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0 ) return 1.0;
  vec2 texel = vec2( 1.0 ) / shadowMapSize;
  if ( uFastShadow > 0.5 ) {
    float s0 = step( sc.z, unpackRGBAToDepth( textureLod( shadowMap, clamp( sc.xy, texel, vec2( 1.0 ) - texel ), 0.0 ) ) );
    return mix( 1.0, s0, shadowIntensity );
  }
  float rot = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;
  float blockerSum = 0.0;
  float blockerCnt = 0.0;
  float searchR = max( 1.35, shadowRadius * 2.1 );
  for ( int b = 0; b < 4; b++ ) {
    float fb = ( float( b ) + 0.5 ) * 0.25;
    float ang = float( b ) * 2.39996323 + rot;
    vec2 ofs = vec2( cos( ang ), sin( ang ) ) * ( sqrt( fb ) * searchR ) * texel;
    float d = unpackRGBAToDepth( textureLod( shadowMap, clamp( sc.xy + ofs, texel, vec2( 1.0 ) - texel ), 0.0 ) );
    if ( d < sc.z ) {
      blockerSum += d;
      blockerCnt += 1.0;
    }
  }
  // Four samples may all miss the edge of a thin shadow: filter then as well, or it breaks up into dots
  float avgBlocker = blockerCnt < 0.5 ? sc.z : blockerSum / blockerCnt;
  float dz = max( 0.0, sc.z - avgBlocker );
  atmoBlockAway = dz * 350.0; // the depth of the near shadows runs over 350 m
  // The sun is half a degree wide. A radius above 2 stands for a clouded sky: its shadows run out softly
  float penumbra = clamp( 0.80 + dz * ( 82.0 * shadowRadius + 2600.0 * max( shadowRadius - 2.0, 0.0 ) ), 0.80, 3.4 * shadowRadius );
  float sum = 0.0;
  for ( int k = 0; k < 8; k++ ) {
    float fk = ( float( k ) + 0.5 ) * 0.125;
    float ang = float( k ) * 2.39996323 + rot + 0.39;
    vec2 ofs = vec2( cos( ang ), sin( ang ) ) * ( sqrt( fk ) * penumbra ) * texel;
    sum += step( sc.z, unpackRGBAToDepth( textureLod( shadowMap, clamp( sc.xy + ofs, texel, vec2( 1.0 ) - texel ), 0.0 ) ) );
  }
  return mix( 1.0, sum * 0.125, shadowIntensity );
}
float atmoVogelShadowFar( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
  vec3 sc = shadowCoord.xyz / max( shadowCoord.w, 1e-6 );
  float slopeBias = clamp( max( abs( dFdx( sc.z ) ), abs( dFdy( sc.z ) ) ) * 0.35, 0.0, 0.00038 );
  sc.z += shadowBias - slopeBias;
  if ( sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0 ) return 1.0;
  vec2 texel = vec2( 1.0 ) / shadowMapSize;
  if ( uFastShadow > 0.5 ) {
    float s0 = step( sc.z, unpackRGBAToDepth( textureLod( shadowMap, clamp( sc.xy, texel, vec2( 1.0 ) - texel ), 0.0 ) ) );
    return mix( 1.0, s0, shadowIntensity );
  }
  float rot = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;
  float rad = max( 0.95, shadowRadius * 1.35 );
  float sum = 0.0;
  for ( int k = 0; k < 4; k++ ) {
    float fk = ( float( k ) + 0.5 ) * 0.25;
    float ang = float( k ) * 2.39996323 + rot;
    vec2 ofs = vec2( cos( ang ), sin( ang ) ) * ( sqrt( fk ) * rad ) * texel;
    sum += step( sc.z, unpackRGBAToDepth( textureLod( shadowMap, clamp( sc.xy + ofs, texel, vec2( 1.0 ) - texel ), 0.0 ) ) );
  }
  return mix( 1.0, sum * 0.25, shadowIntensity );
}
#endif
`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <shadowmap_pars_fragment>", vogelHelper);
  }

  if ((dualCascade || cloudShadows) && !shader.fragmentShader.includes("atmoC0Edge") && !shader.fragmentShader.includes("/*atmoDirLit*/")) {
    const fade0 = Number(farFadeStart).toFixed(1);
    const fade1 = Number(farFadeEnd).toFixed(1);
    const cStr = Number(cloudStrength).toFixed(3);
    const nearShadowFn = shader.fragmentShader.includes("atmoVogelShadow") ? "atmoVogelShadow" : "getShadow";
    const farShadowFn = shader.fragmentShader.includes("atmoVogelShadowFar") ? "atmoVogelShadowFar" : "getShadow";

    const cascade0Shadow = dualCascade
      ? `\t\t\t#if defined( USE_SHADOWMAP ) && ( 0 < NUM_DIR_LIGHT_SHADOWS )
\t\t\t\tif ( directLight.visible && receiveShadow ) {
\t\t\t\t\tdirectionalLightShadow = directionalLightShadows[ 0 ];
\t\t\t\t\tvec3 atmoSc0 = vDirectionalShadowCoord[ 0 ].xyz / max( vDirectionalShadowCoord[ 0 ].w, 1e-6 );
\t\t\t\t\tfloat atmoC0Edge = max( max( abs( atmoSc0.x - 0.5 ), abs( atmoSc0.y - 0.5 ) ) * 2.0, ( atmoSc0.z < 0.0 || atmoSc0.z > 1.0 ) ? 1.0 : 0.0 );
\t\t\t\t\tfloat atmoC0Blend = smoothstep( 0.68, 0.98, atmoC0Edge );
\t\t\t\t\tfloat atmoHeroBlend = 0.0;
\t\t\t\t\tfloat atmoSHero = 1.0;
\t\t\t\t\t#if NUM_DIR_LIGHT_SHADOWS > 2
\t\t\t\t\t\tif ( uHeroShadowWeight > 0.005 ) {
\t\t\t\t\t\t\tDirectionalLightShadow atmoHeroSh = directionalLightShadows[ 2 ];
\t\t\t\t\t\t\tvec3 atmoScH = vDirectionalShadowCoord[ 2 ].xyz / max( vDirectionalShadowCoord[ 2 ].w, 1e-6 );
\t\t\t\t\t\t\tfloat atmoCHEdge = max( max( abs( atmoScH.x - 0.5 ), abs( atmoScH.y - 0.5 ) ) * 2.0, ( atmoScH.z < 0.0 || atmoScH.z > 1.0 ) ? 1.0 : 0.0 );
\t\t\t\t\t\t\tatmoHeroBlend = ( 1.0 - smoothstep( 0.72, 0.96, atmoCHEdge ) ) * uHeroShadowWeight;
\t\t\t\t\t\t\tif ( atmoHeroBlend > 0.001 ) {
\t\t\t\t\t\t\t\tatmoSHero = ${nearShadowFn}( directionalShadowMap[ 2 ], atmoHeroSh.shadowMapSize, atmoHeroSh.shadowIntensity, atmoHeroSh.shadowBias, atmoHeroSh.shadowRadius, vDirectionalShadowCoord[ 2 ] );
\t\t\t\t\t\t\t}
\t\t\t\t\t\t}
\t\t\t\t\t#endif
\t\t\t\t\tfloat atmoSNear = ( atmoC0Blend < 0.999 && atmoHeroBlend < 0.999 )
\t\t\t\t\t\t? ${nearShadowFn}( directionalShadowMap[ 0 ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ 0 ] )
\t\t\t\t\t\t: 1.0;
\t\t\t\t\tif ( atmoHeroBlend > 0.001 ) {
\t\t\t\t\t\tatmoSNear = mix( atmoSNear, atmoSHero, atmoHeroBlend );
\t\t\t\t\t}
\t\t\t\t\tfloat atmoCShadow = mix( atmoSNear, 1.0, atmoC0Blend );
\t\t\t\t\t#if NUM_DIR_LIGHT_SHADOWS > 1
\t\t\t\t\t\tif ( atmoC0Blend > 0.001 ) {
\t\t\t\t\t\t\tDirectionalLightShadow atmoFarSh = directionalLightShadows[ 1 ];
\t\t\t\t\t\t\tvec3 atmoSc1 = vDirectionalShadowCoord[ 1 ].xyz / max( vDirectionalShadowCoord[ 1 ].w, 1e-6 );
\t\t\t\t\t\t\tfloat atmoC1Edge = max( max( abs( atmoSc1.x - 0.5 ), abs( atmoSc1.y - 0.5 ) ) * 2.0, ( atmoSc1.z < 0.0 || atmoSc1.z > 1.0 ) ? 1.0 : 0.0 );
\t\t\t\t\t\t\tfloat atmoC1Blend = smoothstep( 0.84, 0.99, atmoC1Edge );
\t\t\t\t\t\t\tfloat atmoSFar = atmoC1Blend < 0.999
\t\t\t\t\t\t\t\t? ${farShadowFn}( directionalShadowMap[ 1 ], atmoFarSh.shadowMapSize, atmoFarSh.shadowIntensity, atmoFarSh.shadowBias, atmoFarSh.shadowRadius, vDirectionalShadowCoord[ 1 ] )
\t\t\t\t\t\t\t\t: 1.0;
\t\t\t\t\t\t\tatmoSFar = mix( atmoSFar, 1.0, atmoC1Blend );
\t\t\t\t\t\t\tatmoCShadow = mix( atmoSNear, atmoSFar, atmoC0Blend );
\t\t\t\t\t\t}
\t\t\t\t\t#endif
\t\t\t\t\tfloat atmoDistFade = 1.0 - smoothstep( ${fade0}, ${fade1}, length( vViewPosition ) );
\t\t\t\t\t// the far shadows fall from the moon's side: under the lamps they would lie across the road until the near ones took over
\t\t\t\t\tatmoKeyShade = mix( 1.0, mix( atmoCShadow, mix( atmoSNear, 1.0, atmoC0Blend ), uLampCast.w ), atmoDistFade );
\t\t\t\t\tdirectLight.color *= mix( 1.0, atmoCShadow, atmoDistFade * ( 1.0 - 0.22 * uNightLampStrength ) ); // no lamp is alone
\t\t\t\t}
\t\t\t#endif`
      : `\t\t\t#if defined( USE_SHADOWMAP ) && ( 0 < NUM_DIR_LIGHT_SHADOWS )
\t\t\t\tdirectionalLightShadow = directionalLightShadows[ 0 ];
\t\t\t\tatmoKeyShade = ( directLight.visible && receiveShadow ) ? ${nearShadowFn}( directionalShadowMap[ 0 ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ 0 ] ) : 1.0;
\t\t\t\tdirectLight.color *= atmoKeyShade;
\t\t\t#endif`;

    const cloudLine = cloudShadows
      ? `\n\t\t\tdirectLight.color *= atmoCloudVis( vAtmoWorldPos, ${cStr} );`
      : "";

    // Two thirds of the lamp light come from one side, with the shadows of the moon: a floodlit car needs form
    const lampKey = needWorldPos && circuitLight && shader.fragmentShader.includes("vec3 atmoLamps(")
      ? `\n\t\t\tif ( uLampAim < 0.999 ) directLight.color += atmoLamps( vAtmoWorldPos ) * ( ${LAMP_KEY.toFixed(3)} * ( 1.0 - uLampAim ) / max( uSunDir.y, 0.5 ) );` : "";
    const patchedDirBlock = `\t\t/*atmoDirLit*/
\t\t#if UNROLLED_LOOP_INDEX == 0
\t\t\tdirectLight.color *= mix( 1.0, 0.36, uNightDarken );${lampKey}
${cascade0Shadow}${cloudLine}
\t\t#elif UNROLLED_LOOP_INDEX == 1
\t\t\tdirectLight.color = vec3( 0.0 );
\t\t#elif UNROLLED_LOOP_INDEX == 2
\t\t\tdirectLight.color = vec3( 0.0 );
\t\t#else
\t\t\t#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
\t\t\t\tif ( any( greaterThan( directLight.color, vec3( 0.0 ) ) ) && directLight.visible && receiveShadow ) {
\t\t\t\t\tdirectionalLightShadow = directionalLightShadows[ i ];
\t\t\t\t\tdirectLight.color *= getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );
\t\t\t\t}
\t\t\t#endif
\t\t#endif`;

    const patchedSpotInfo = `getSpotLightInfo( spotLight, geometryPosition, directLight );
\t\tif ( uNightDarken > 0.001 && directLight.visible ) {
\t\t\tfloat atmoSpotCos = dot( directLight.direction, spotLight.direction );
\t\t\tfloat atmoSpotEdge = max( spotLight.coneCos + 1e-4, mix( spotLight.coneCos, 1.0, 0.55 ) );
\t\t\tfloat atmoSpotSharp = smoothstep( spotLight.coneCos, atmoSpotEdge, atmoSpotCos );
\t\t\tfloat atmoSpotFocus = mix( 1.0, 0.35 + 0.85 * atmoSpotSharp, uNightDarken );
\t\t\tdirectLight.color *= mix( 1.0, 2.75, uNightDarken ) * atmoSpotFocus;
\t\t\t// Somebody standing a few metres in front of the lamps is lit hard but keeps their colours
\t\t\tfloat atmoSpotE = max( directLight.color.r, directLight.color.g ) * max( dot( geometryNormal, directLight.direction ), 0.0 );
\t\t\tfloat atmoSpotKnee = 1.6 / max( atmoSpotE, 1.6 );
\t\t\tdirectLight.color *= mix( 1.0, atmoSpotKnee * ( 2.0 - atmoSpotKnee ), uNightDarken );
\t\t}`;

    if (shader.fragmentShader.includes("#include <lights_fragment_begin>")) {
      const expanded = THREE.ShaderChunk.lights_fragment_begin
        .replace(SPOT_INFO_RE, () => patchedSpotInfo)
        .replace(DIR_SHADOW_RE, () => patchedDirBlock);
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_fragment_begin>",
        () => expanded,
      );
    } else if (DIR_SHADOW_RE.test(shader.fragmentShader)) {
      if (SPOT_INFO_RE.test(shader.fragmentShader) && !shader.fragmentShader.includes("atmoSpotFocus")) {
        shader.fragmentShader = shader.fragmentShader.replace(
          SPOT_INFO_RE,
          () => patchedSpotInfo,
        );
      }
      shader.fragmentShader = shader.fragmentShader.replace(
        DIR_SHADOW_RE,
        () => patchedDirBlock,
      );
    }
  }

  if (shader.fragmentShader.includes("#include <lights_fragment_end>") && !shader.fragmentShader.includes("atmoNightInd")) {
    const nightIndirectBlock = `#include <lights_fragment_end>
/*atmoNightInd*/
if ( uNightDarken > 0.001 ) {
  reflectedLight.indirectDiffuse *= mix( 1.0, 0.30, uNightDarken );
  reflectedLight.indirectSpecular *= mix( 1.0, 0.42, uNightDarken );
}`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", nightIndirectBlock);
  }

  if (circuitLight && shader.fragmentShader.includes("#include <lights_fragment_end>") && !shader.fragmentShader.includes("atmoClIrr") && shader.fragmentShader.includes("vec3 atmoLamps(")) {
    // The rest comes from all the other lamps, mostly from above
    // The tyres of car.js know themselves by their state: how far out a place lies towards the shoulder, on the tread and on the wall
    if (shader.fragmentShader.includes("uniform float uTireTemp")) shader.fragmentShader = "#define LAMP_RUBBER smoothstep( 0.80, 0.93, abs( vMapUv.y - 0.5 ) * 2.0 )\n" + shader.fragmentShader;
    else if (shader.fragmentShader.includes("uniform float uSweep")) shader.fragmentShader = "#define LAMP_RUBBER smoothstep( 0.90, 0.98, length( vMapUv - 0.5 ) * 2.0 )\n" + shader.fragmentShader;
    const circuitLightBlock = `#include <lights_fragment_end>
if ( uNightLampStrength > 0.004 ) {
  vec3 atmoClIrr = atmoLamps( vAtmoWorldPos );
  float atmoClLit = smoothstep( 0.25, 2.2, atmoClIrr.g ); // 1 where lamps light this place, 0 out in the night
  // White paint and kerbs come near white and keep their shape. Pale sand beside a dark road would draw the eye off it: the
  // lamps are aimed so that it does not, and under their white it is beige and no longer red. It is known by its colour,
  // between the grey of stone and the full red or yellow of paint
  float atmoClTop = max( material.diffuseColor.r, 1e-3 ), atmoClTone = ( atmoClTop - material.diffuseColor.b ) / atmoClTop;
  float atmoClSand = smoothstep( 0.12, 0.26, atmoClTone ) * ( 1.0 - smoothstep( 0.62, 0.80, atmoClTone ) ) * smoothstep( 0.10, 0.24, atmoClTop )
    * smoothstep( 0.0, 0.08, ( atmoClTop - material.diffuseColor.g ) / atmoClTop ); // grass is greener than red
  #ifdef LAMP_PAINT
    atmoClSand *= 1.0 - LAMP_PAINT; // the white line says where it is, however much dust lies on it
  #endif
  atmoClIrr *= 1.0 - uNightDarken * max( 0.16 * smoothstep( 0.35, 0.75, dot( material.diffuseColor, vec3( 0.333 ) ) ), 0.76 * atmoClSand * smoothstep( 0.15, 0.55, atmoClTop ) );
  material.diffuseColor = mix( material.diffuseColor, vec3( 1.05, 1.0, 0.88 ) * dot( material.diffuseColor, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.60 * atmoClSand * uNightDarken );

  vec3 atmoViewUp = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  float atmoClUp = mix( 0.40, 0.18, uNightDarken ) + mix( 0.60, 0.82, uNightDarken ) * clamp( dot( geometryNormal, atmoViewUp ) * 0.5 + 0.5, 0.0, 1.0 ); // a dark road throws little back up
  float atmoClNdv = clamp( abs( dot( geometryNormal, geometryViewDir ) ), 0.0, 1.0 );
  float atmoClFres = 0.025 + 0.095 * pow( 1.0 - atmoClNdv, 3.2 );
  #ifdef STANDARD
    float atmoClSmooth = clamp( 1.12 - material.roughness, 0.08, 1.05 );
  #else
    float atmoClSmooth = 0.25;
  #endif
  #ifdef USE_CLEARCOAT
    atmoClSmooth *= 1.0 - 0.7 * uNightDarken; // lacquer shows the lamps themselves (below), not a veil of them
  #endif
  // A key that stands low reaches the road only in part: what it loses stays with the others, or the road would
  // brighten and dim again while the key climbs over the top in the dusk
  float atmoClRest = 1.0 - ${LAMP_KEY.toFixed(3)} * min( 1.0, uSunDir.y * 2.0 );
  float atmoClRim = 0.0;
  if ( uLampAim > 0.01 ) {
    // The lamps stand where they stand: the light of the strongest ones comes from their side, with the drawn
    // shadows, and what the others give comes along the row, from ahead and from behind
    vec4 atmoWay = atmoLampHere;
    // Between two lamps that pull alike one of them still leads: the side the drawn shadows fall from
    vec3 atmoWayW = vec3( atmoWay.g, abs( atmoWay.a ), atmoWay.b ); // below zero: the stands' own light, from above like the rest
    atmoWayW += uLampCast.xyz * ( uLampCast.w * max( 0.0, 0.6 - length( atmoWayW ) ) * step( 0.004, atmoWay.r ) );
    float atmoWayK = length( atmoWayW );
    if ( atmoWayK > 0.02 ) {
      atmoWayW /= atmoWayK;
      float atmoWayShare = min( mix( 0.62, 0.52, uNightDarken ), atmoWayK * mix( 0.95, 0.75, uNightDarken ) ) * uLampAim; // the road and everything pale throw a part of it back from all sides
      // A drawn shadow belongs to the lamps it was cast from. Where the light comes from another side it is not there:
      // a tree behind the next mast does not lay a bar across the road that swings as the car goes by
      // Nor does a lamp on its mast by the road throw the shadow of a wood that stands twenty metres behind it
      atmoKeyShade = mix( 1.0, atmoKeyShade, smoothstep( 0.3, 0.72, dot( atmoWayW, uLampCast.xyz ) ) * ( 1.0 - smoothstep( 10.0, 18.0, atmoBlockAway ) ) );
      IncidentLight atmoLamp;
      atmoLamp.direction = normalize( ( viewMatrix * vec4( atmoWayW, 0.0 ) ).xyz );
      atmoLamp.color = atmoClIrr * ( atmoWayShare * atmoKeyShade / max( atmoWayW.y, 0.3 ) );
      atmoLamp.visible = true;
      vec3 atmoGloss = reflectedLight.directSpecular;
      RE_Direct( atmoLamp, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
      // One way stands for a row of lamps: on water or lacquer its mirror picture would be one white band with a ruled edge
      vec3 atmoGlossNew = max( reflectedLight.directSpecular - atmoGloss, vec3( 0.0 ) );
      // The smoother the face, the less of that band: standing water shows each lamp as a streak of its own (track.js)
      #ifdef STANDARD
        float atmoGlossSoft = 1.6 + 12.0 * ( 1.0 - smoothstep( 0.1, 0.35, material.roughness ) );
      #else
        float atmoGlossSoft = 1.6;
      #endif
      reflectedLight.directSpecular = atmoGloss + atmoGlossNew / ( 1.0 + atmoGlossSoft * max( atmoGlossNew.r, max( atmoGlossNew.g, atmoGlossNew.b ) ) );
      #ifdef STANDARD
        // Bare steel catches the nearest lamps as a thin bright line down its lamp side: posts, rails, wire, a roll hoop
        vec3 atmoHalf = normalize( atmoLamp.direction + geometryViewDir );
        float atmoEdge = pow( max( dot( geometryNormal, atmoHalf ), 0.0 ), 64.0 ) * step( 0.0, dot( geometryNormal, atmoLamp.direction ) );
        reflectedLight.directSpecular += atmoLamp.color * material.specularColor * ( 1.6 * atmoEdge * smoothstep( 0.08, 0.3, max( material.specularColor.r, material.specularColor.g ) ) );
      #endif

      #ifdef LAMP_RUBBER
        // A tyre is black but for one crisp line of light along its shoulder, where the rubber turns over from the tread to
        // the wall, and a broad weak sheen on the tread from the lamps ahead and behind
        #ifdef USE_MAP
          float atmoOut = LAMP_RUBBER;
        #else
          float atmoOut = 0.0;
        #endif
        vec3 atmoAlong = normalize( ( viewMatrix * vec4( - atmoWayW.z, 0.45, atmoWayW.x, 0.0 ) ).xyz );
        if ( dot( atmoAlong, geometryViewDir ) > 0.0 ) atmoAlong = normalize( ( viewMatrix * vec4( atmoWayW.z, 0.45, - atmoWayW.x, 0.0 ) ).xyz );
        float atmoLine = pow( max( dot( nonPerturbedNormal, atmoHalf ), 0.0 ), 36.0 ) + 0.55 * pow( 1.0 - atmoClNdv, 3.0 ) * max( dot( nonPerturbedNormal, atmoLamp.direction ) + 0.25, 0.0 );
        float atmoSheen = pow( max( dot( nonPerturbedNormal, normalize( atmoAlong + geometryViewDir ) ), 0.0 ), 14.0 );
        reflectedLight.directSpecular += ( RECIPROCAL_PI * ( 0.42 * atmoLine * atmoOut + 0.028 * atmoSheen * ( 1.0 - atmoOut ) ) ) * atmoClIrr;
      #endif

      vec3 atmoWN = inverseTransformDirection( geometryNormal, viewMatrix );
      vec2 atmoRow = normalize( vec2( -atmoWayW.z, atmoWayW.x ) + vec2( 1e-4 ) ) * 0.84;
      float atmoRowLit = abs( atmoWN.x * atmoRow.x + atmoWN.z * atmoRow.y );
      float atmoRowUp = max( atmoWN.y * 0.54 + atmoRowLit, 0.0 ) + max( atmoWN.y * 0.54 - atmoRowLit, 0.0 );
      atmoClUp = mix( atmoClUp, 0.60 * atmoClUp + 0.40 * atmoRowUp / 1.08, uLampAim );
      atmoClRest = mix( atmoClRest, 1.0 - atmoWayShare, uLampAim );
      atmoClRim = atmoRowLit * uLampAim;
    }
  }
  reflectedLight.directDiffuse += atmoClIrr * ( atmoClRest * atmoClUp ) * material.diffuseColor * RECIPROCAL_PI;
  // A lit circuit glows into the air above it, and a little of that comes back to everything round it: the land behind
  // the fences is dark, not a black hole
  reflectedLight.indirectDiffuse += material.diffuseColor * ( 0.13 * uNightLampStrength * uNightDarken * ( 0.3 + 0.7 * clamp( dot( geometryNormal, atmoViewUp ) * 0.5 + 0.5, 0.0, 1.0 ) ) );
  #ifdef USE_CLEARCOAT
    // One light stands for many lamps here. Lacquer would show all of them as one spark that glows like a lamp of its own
    reflectedLight.directSpecular /= 1.0 + 0.8 * uNightLampStrength * reflectedLight.directSpecular;
    clearcoatSpecularDirect /= 1.0 + 0.8 * uNightLampStrength * clearcoatSpecularDirect;
    #ifdef LAMP_POINTS
    if ( uLampAim > 0.01 ) {
      // Lacquer mirrors the lamps one by one: a line of hard white points under a truss, a small patch for the head of a
      // mast. They run over the car as it passes below
      vec3 atmoTo = inverseTransformDirection( reflect( - geometryViewDir, geometryClearcoatNormal ), viewMatrix ), atmoFrom = vAtmoWorldPos;
      float atmoPx = length( fwidth( atmoTo ) ), atmoDots = 0.0;
      vec2 atmoBeside;
      vec4 atmoRowLamp = lampOfRow( atmoFrom.xz, normalize( atmoTo.xz + vec2( 1e-5 ) ), atmoBeside );
      if ( atmoRowLamp.w > 0.004 ) {
        vec3 atmoL = normalize( atmoRowLamp.xyz - atmoFrom );
        float atmoWide = max( 0.030, 0.8 * atmoPx );
        atmoDots += atmoRowLamp.w * exp( - 2.0 * ( 1.0 - dot( atmoL, atmoTo ) ) / ( atmoWide * atmoWide ) ) * min( 1.0, 0.0014 / ( atmoWide * atmoWide ) );
      }
      for ( int k = 0; k < 6; k ++ ) {
        if ( uLampGlint[ k ].w * uLampGlintLook[ k ].a < 0.3 ) continue; // the small ones are the row's
        vec3 atmoL = uLampGlint[ k ].xyz - atmoFrom;
        float atmoFar = length( atmoL ), atmoWide = max( 1.6 / max( atmoFar, 8.0 ), 0.8 * atmoPx );
        atmoDots += 1.3 * min( uLampGlint[ k ].w, 1.0 ) * exp( - 2.0 * ( 1.0 - dot( atmoL / atmoFar, atmoTo ) ) / ( atmoWide * atmoWide ) ) * min( 1.0, 0.0036 / ( atmoWide * atmoWide ) );
      }
      clearcoatSpecularDirect += vec3( 0.97, 0.985, 1.0 ) * atmoDots * smoothstep( 0.3, 1.4, atmoClIrr.g ) * ( 3.0 + 34.0 * pow( 1.0 - clamp( dot( geometryClearcoatNormal, geometryViewDir ), 0.0, 1.0 ), 4.0 ) );
    }
    #endif
  #endif
  // lamps ahead and behind draw a bright edge on what stands across their light: on its outline only, a face seen
  // straight on would turn milky
  reflectedLight.directSpecular += atmoClIrr * ( ( atmoClFres + 0.21 * pow( 1.0 - atmoClNdv, 3.2 ) * atmoClRim * atmoClRest ) * atmoClSmooth * RECIPROCAL_PI );
  // Away from the lamps a camera set for the lit road sees little light and hardly any colour: woods and land are dark
  // shapes behind the fence, not green ones
  float atmoClNight = smoothstep( 0.75, 1.0, uNightDarken ) * ( 1.0 - atmoClLit ); // the dusk keeps its colours
  reflectedLight.directDiffuse = mix( reflectedLight.directDiffuse, vec3( dot( reflectedLight.directDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) ) ) * vec3( 0.94, 0.98, 1.06 ), 0.6 * atmoClNight ) * ( 1.0 - 0.15 * atmoClNight );
  reflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, vec3( dot( reflectedLight.indirectDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) ) ) * vec3( 0.94, 0.98, 1.06 ), 0.6 * atmoClNight ) * ( 1.0 - 0.15 * atmoClNight );
}`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", circuitLightBlock);
  }

  // Light from the whole sky is mixed on its way: less blue than the sky itself, or grey concrete turns navy in the shade
  shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>
#if defined( RE_IndirectDiffuse )
  iblIrradiance = mix( vec3( dot( iblIrradiance, vec3( 0.2126, 0.7152, 0.0722 ) ) ), iblIrradiance, 0.7 );
#endif`);

  if (aerialPerspective && shader.fragmentShader.includes("#include <fog_fragment>") && !shader.fragmentShader.includes("atmoHazeCol")) {
    const aerialFog = `#ifdef USE_FOG
  vec3 atmoToFrag = vAtmoWorldPos - cameraPosition;
  float atmoDist = length( atmoToFrag );
  vec3 atmoHazeCol = airToward( atmoToFrag / max( atmoDist, 1e-4 ), uSunDir, uSunDisc, uSunGlowColor );
  vec3 atmoClear = airThrough( atmoDist, cameraPosition.y - uAtmoGroundY, atmoToFrag.y );
  float fogFactor = 1.0 - atmoClear.g;
  gl_FragColor.rgb = gl_FragColor.rgb * atmoClear + atmoHazeCol * ( 1.0 - atmoClear );
#endif`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <fog_fragment>", aerialFog).replace("#include <common>", `#include <common>\n${AIR_GLSL}`);
  }
}

// Traverse the lower cloud layer in world space. Curvature bounds the
// path near the horizon. Direct light attenuates through two points towards
// the sun while diffuse light cools the lower, optically thick portions.
const DOME_FRAG = /* glsl */ `
uniform highp sampler3D cloudNoise;
uniform vec2 uSkyOriginXZ;
uniform float uSkyEyeY;
uniform float uProbeEnvBoost;
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 bottomColor;
uniform vec3 fogColor;
uniform vec3 glowColor;
uniform vec3 cloudTint;
uniform vec3 cloudShadow;
uniform float glowAmount;
uniform float discVis;
uniform float cloudCover;
uniform float cirrusCover;
uniform float starVis;
uniform float uTime;
uniform float poleVis;
uniform float hazeBoost;
uniform float uFastSky;
uniform vec3 sunDir;
uniform vec4 uMoon; // where the moon stands, and how much of it shows
uniform float uBeams;
uniform vec4 uBolt; // over the ground toward the bolt, how bright it is now, how high the cloud stands it comes out of
uniform vec4 uCircuitBounds;
varying vec3 vDir;

${AIR_GLSL}
float field(vec3 p) {
  return textureLod(cloudNoise, p, 0.).r;
}
vec2 fieldRG(vec3 p) {
  return textureLod(cloudNoise, p, 0.).rg;
}
#ifdef BAKE_ENV
// The filtered reflections are baked from a coarse layer of their own, marched on the spot
float cloudDensity(vec3 p, float h, float threshold, vec3 wind) {
  // Cumulus vertical profile: smooth condensation floor, full billowing belly, softly rounded tops
  float baseShape = smoothstep(0.0, 0.16, h);
  float topShape = 1.0 - smoothstep(0.52, 1.0, h);
  float heightProfile = baseShape * topShape;
  if (heightProfile <= 0.001) return 0.0;
  // Subtle upper-troposphere wind shear leans tall cumulus tops naturally downwind
  vec3 sp = p + vec3(0.032, 0.0, -0.012) * (h * h);
  vec2 baseRG = fieldRG(sp);
  if (baseRG.r < threshold - 0.19) return 0.0;
  // Multi-scale Worley billow detail erodes cloud tops & edges into sculptural cauliflower puffs
  float detail = fieldRG(sp * 3.15 + vec3(0.21, 0.62, 0.05) + wind * 0.45).g;
  float edgeCurl = uFastSky > 0.5 ? 0.5 : fieldRG(sp * 7.80 + vec3(0.61, 0.31, 0.17) - wind * 0.30).g;
  float erodeWeight = mix(0.15, 0.28, smoothstep(0.18, 0.88, h));
  float v = baseRG.r - (1.0 - detail) * erodeWeight + (edgeCurl - 0.5) * 0.088;
  return smoothstep(threshold - 0.025, threshold + 0.215, v - 0.145 * (1.0 - heightProfile)) * heightProfile;
}

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.05);
  return (1.0 - g2) / (12.5663706 * denom * sqrt(denom));
}

vec3 throughClouds(vec3 d, vec3 source, float sunCos, float solar) {
  const float radius = 84.0;
  const float base = 1.0;
  const float thickness = .335;
  float b = radius * max(d.y, 0.0);
  float begin = sqrt(b*b + base*(2.0*radius + base)) - b;
  float top = base + thickness;
  float end = sqrt(b*b + top*(2.0*radius + top)) - b;
  float threshold = .638 - cloudCover * .375;
  // Lock volumetric cloud wind drift direction (+X, -Z) 1:1 with ground uCloudShadowMap drift
  vec3 wind = vec3(uTime * .00072 + .407, .711, -uTime * .00028 + .121);
  vec3 scale = vec3(.208,.268,.208);
  vec3 towardLight = sunDir * scale;
  float forward = pow(sunCos, 9.0);
  float s2 = sunCos * sunCos;
  float s4 = s2 * s2;
  float s8 = s4 * s4;
  float silverPeak = s8 * s8 * s8;
  // Dual-lobe Henyey-Greenstein phase: luminous forward silver-lining + crisp sunlit opposite puffs
  float dualPhase = mix(hgPhase(sunCos, 0.64), hgPhase(sunCos, -0.22), 0.28);
  float phaseLift = clamp(dualPhase * 2.4, 0.18, 2.8);
  float haze = 1.0 - smoothstep(.018, .255 + 0.07 * hazeBoost, d.y);
  // Never obscure the luminous disk without also reducing direct lighting.
  threshold += .17 * solar * smoothstep(.955,.999,sunCos);
  int maxSteps = (uFastSky > 0.5) ? min(STEPS, 7) : STEPS;
  float delta = (end - begin) / float(maxSteps);
  // Full-period IGN blue-noise ray-start jitter removes golden-hour volumetric layer stepping
  float first = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float localThreshold = clamp(threshold, 0.18, 0.84);

  float transmittance = 1.0;
  vec3 scatter = vec3(0.0);
  float t = begin + first * delta;
  float stepMul = 1.0;
  bool inCloud = false;
  for (int i = 0; i < STEPS; i++) {
    if (i >= maxSteps || t > end) break;
    float height = (t * (d.y + t * .5 / radius) - base) / thickness;
    vec3 p = t * d * scale + wind;
    float density = cloudDensity(p, height, localThreshold, wind);
    if (density < .001) {
      // Gentle adaptive empty-space stride avoids edge slicing while keeping clear sky fast
      inCloud = false;
      t += delta * (uFastSky > 0.5 ? 1.25 : 1.45);
      continue;
    }
    if (!inCloud && i > 0 && uFastSky < 0.5) {
      // Step back smoothly on first cloud entry so backlit golden-hour cumulus edges never stair-step
      t -= delta * 0.65;
      height = (t * (d.y + t * .5 / radius) - base) / thickness;
      p = t * d * scale + wind;
      density = cloudDensity(p, height, localThreshold, wind);
      inCloud = true;
      if (density < .001) { t += delta; continue; }
    }
    inCloud = true;
    // 3-sample directional light cone in main view; fast 2-sample cone in reflections/PaintProbe
    float sNear = field(p + towardLight * .068);
    float sMid  = field(p + towardLight * .195);
    float sFar  = uFastSky > 0.5 ? sMid : field(p + towardLight * .410);
    float optical = max(.0, sNear - localThreshold) * 4.4 + max(.0, sMid - localThreshold) * 3.1 + max(.0, sFar - localThreshold) * 1.85;
    // Multi-scattering Beer-Lambert + Schneider powder effect (bright edges, soft volumetric undersides)
    float primaryLit = exp(-optical * (1.42 - .88 * clamp(height, 0.0, 1.0)));
    float multiLit = exp(-optical * 0.34) * 0.38;
    float lit = max(primaryLit, multiLit);
    float powder = 0.44 + 0.56 * (1.0 - exp(-density * 4.8));
    // Cool sky-bounce shadow underneath vs creamy warm sunlit cauliflower tops
    vec3 shadowCol = mix(cloudShadow * 0.76, mix(cloudShadow, topColor * 0.65 + horizonColor * 0.35, 0.30), clamp(height, 0.0, 1.0));
    vec3 indirect = shadowCol * (0.44 + 0.78 * clamp(height, 0.0, 1.0));
    vec3 sunlit = cloudTint * lit * powder * (0.54 + 0.68 * solar * phaseLift + 0.76 * forward * solar);
    float edgeBand = smoothstep(0.02, 0.32, density) * (1.0 - smoothstep(0.32, 0.88, density));
    vec3 rimCol = mix(glowColor, vec3(1.0, 0.95, 0.86), 0.38 * silverPeak);
    vec3 rim = rimCol * solar * (0.38 * (1.0 - density) + edgeBand * 0.86) * (.52 + 2.25 * forward + 3.1 * silverPeak) * lit;
    float softFeather = smoothstep(0.0, 0.045, density) * smoothstep(0.0, 0.09, height) * (1.0 - smoothstep(0.84, 1.0, height));
    float absorb = (1.0 - exp(-density * delta * 10.8 * stepMul)) * (0.35 + 0.65 * softFeather);
    scatter += (indirect + sunlit + rim) * transmittance * absorb;
    transmittance *= 1.0 - absorb;
    if (transmittance < .012) break;
    t += delta;
  }
  vec3 col = source * transmittance + scatter;
  return mix(col, source, clamp(haze * (.76 + .16 * hazeBoost) + .06, 0.0, 0.96));
}

#else
${CLOUD_VIEW}
#endif

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
// A line of straight pieces between chance corners, -0.5..0.5
float zig(float k, float s) { float i = floor(k); return mix(hash21(vec2(i, s)), hash21(vec2(i + 1.0, s)), k - i) - 0.5; }

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm4(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.03 + vec2(13.7, 7.1);
    a *= 0.5;
  }
  return v;
}

// Widen subpixel stars as render scale falls, conserving their energy.
float starPoint(float r, float pixel) {
  const float core2 = 0.055 * 0.055;
  float radius2 = core2 + 0.64 * pixel * pixel;
  return (1.0 - smoothstep(0.01, min(0.24, sqrt(radius2)), r)) * (core2 / radius2);
}

void main() {
  vec3 d = normalize(vDir);
  vec3 sDir = normalize(sunDir);
  float elev = clamp(d.y, 0.0, 1.0);
  float cosTheta = dot(d, sDir);
  float cosPos = max(cosTheta, .0);
  float sunAngular = 1.0 - cosTheta;
  #ifndef BAKE_ENV
  vec3 skyCol = openSky(d, sDir, cosTheta);
  #else
  float twilight = discVis * (1.0 - smoothstep(.25, .75, sDir.y));
  vec3 antiSolar = mix(horizonColor, vec3(.54,.59,.83), twilight * (1.0 - cosPos));
  // Analytic Kasten-Young optical airmass Rayleigh + Chappuis Ozone + Mie scattering
  float clearSkyVis = smoothstep(0.02, 0.35, discVis) * (1.0 - smoothstep(0.62, 0.94, cloudCover) * 0.72);
  float elevDeg = asin(elev) * 57.2957795;
  float airmass = clamp(1.0 / (elev + 0.50572 * pow(max(elevDeg + 6.07995, 0.5), -1.6364)), 1.0, 18.0);
  float sunElev = clamp(sDir.y, 0.0, 1.0);
  float sunDeg = asin(sunElev) * 57.2957795;
  float sunAirmass = clamp(1.0 / (sunElev + 0.50572 * pow(max(sunDeg + 6.07995, 0.5), -1.6364)), 1.0, 16.0);
  vec3 rayleighTau = vec3(0.058, 0.135, 0.331) * (airmass * 0.42);
  vec3 ozoneTau = vec3(0.026, 0.028, 0.003) * (airmass * 0.55);
  vec3 mieTau = vec3(0.022) * (airmass * (0.45 + 0.65 * hazeBoost));
  vec3 viewTrans = exp(-(rayleighTau + ozoneTau + mieTau));
  vec3 sunTrans = exp(-(vec3(0.058, 0.135, 0.331) * 0.34 + vec3(0.026, 0.028, 0.003) * 0.42) * sunAirmass);
  float rayleighPhase = 0.75 * (1.0 + cosTheta * cosTheta);
  float zenithDepth = smoothstep(0.04, 0.78, elev);
  vec3 physCobalt = topColor * mix(vec3(1.0), vec3(0.76, 0.90, 1.18), zenithDepth * clearSkyVis);
  vec3 physHorizon = mix(antiSolar, mix(horizonColor, sunTrans * vec3(1.38, 1.04, 0.72), 0.36 * twilight), clearSkyVis);
  float ramp = (1.0 - exp(-elev * (3.9 + 1.2 * sunElev))) * .97;
  vec3 skyCol = mix(physHorizon, physCobalt, ramp);
  skyCol += (vec3(1.0) - viewTrans) * sunTrans * vec3(0.55, 0.72, 1.15) * (0.14 * rayleighPhase * clearSkyVis * (1.0 - zenithDepth * 0.55));
  // Rayleigh horizon optical airmass + anti-solar Belt of Venus + Henyey-Greenstein Mie scatter
  float horizBand = exp(-elev * 9.0);
  vec3 solarHorizon = mix(glowColor, vec3(1.0, 0.62, 0.28), 0.30 * twilight);
  skyCol += antiSolar * (.24 * exp(-elev*12.0));
  skyCol += solarHorizon * (horizBand * twilight * (0.12 + 0.34 * cosPos * cosPos * sqrt(cosPos)));
  float venusDelta = (elev - 0.085) * 10.5;
  float antiCos = max(1.0 - cosPos, 0.0);
  skyCol += vec3(0.68, 0.46, 0.62) * (exp(-venusDelta * venusDelta) * twilight * antiCos * sqrt(antiCos) * 0.22);
  float gMie = 0.76;
  float mieDenom = max(1.0 + gMie * gMie - 2.0 * gMie * cosTheta, 0.04);
  float miePhase = (1.0 - gMie * gMie) / (12.5663706 * mieDenom * sqrt(mieDenom));
  skyCol += glowColor * glowAmount * (pow(cosPos, 4.0) * .42 + pow(cosPos, 18.0) * .64
    + pow(cosPos, 110.0) * .88 + min(miePhase, 3.0) * (0.11 + 0.16 * twilight) * (0.35 + 0.65 * discVis));
  #endif
  if (discVis > 0.0) {
    float discMask = 1.0 - smoothstep(.000026, .000061, sunAngular);
    float corona = exp(-sunAngular * 680.0) * 1.6 + exp(-sunAngular * 115.0) * .6;
    skyCol += mix(glowColor, vec3(1,.91,.76), .42) * ((12.0 * discMask + corona) * discVis);
  }

  // Project stars stereographically so points stay round near the horizon.
  // Estimate the pixel footprint before branching on a star's location.
  vec2 starUv = d.xz / (1.0 + elev);
  float starPx = starVis > 0.01 ? length(dFdx(starUv)) : 0.0;
  if (starVis > 0.01 && d.y > 0.01) {
    float skyFade = smoothstep(0.01, 0.22, d.y);

    if (uFastSky < 0.5) {
      // Subtle Milky Way galactic band tilted across the sky
      vec3 mwAxis = normalize(vec3(0.42, 0.72, -0.55));
      float mwLat = abs(dot(d, mwAxis));
      float mwBand = exp(-mwLat * mwLat * 18.0);
      vec2 mwUv = d.xz / (d.y + 0.45) * 2.4;
      float mwDust = fbm4(mwUv + vec2(3.1, -1.7));
      float mwRift = smoothstep(0.32, 0.68, fbm4(mwUv * 2.1 + vec2(-2.4, 5.2)));
      skyCol += vec3(0.11, 0.16, 0.28) * (mwBand * mwDust * (0.45 + 0.55 * mwRift) * starVis * skyFade * 0.55);

      // Primary bright stars
      vec2 sp1 = starUv * 220.0;
      vec2 c1 = floor(sp1);
      vec2 f1 = fract(sp1) - 0.5;
      float h1 = hash21(c1);
      if (h1 > 0.978) {
        vec2 jit = vec2(hash21(c1 + 17.3) - 0.5, hash21(c1 + 41.9) - 0.5) * 0.42;
        float dist = length(f1 - jit);
        float mag = pow(max((h1 - 0.978) / 0.022, 1e-5), 2.4);
        float star = starPoint(dist, 220.0 * starPx) * (0.20 + 1.65 * mag);
        float tw = 0.74 + 0.26 * sin(uTime * (2.0 + h1 * 4.5) + h1 * 91.0);
        vec3 sCol = mix(vec3(0.72, 0.85, 1.0), vec3(1.0, 0.90, 0.74), fract(h1 * 137.3));
        skyCol += sCol * (star * tw * starVis * skyFade * (1.45 - 0.95 * poleVis)); // eyes used to floodlights see few stars
      }

      // Secondary fainter pinpoint stars
      vec2 sp2 = starUv * 380.0 + vec2(31.4, -19.2);
      vec2 c2 = floor(sp2);
      vec2 f2 = fract(sp2) - 0.5;
      float h2 = hash21(c2);
      if (h2 > 0.972) {
        vec2 jit = vec2(hash21(c2 + 9.7) - 0.5, hash21(c2 + 53.1) - 0.5) * 0.42;
        float star2 = starPoint(length(f2-jit), 380.0 * starPx);
        float tw2 = 0.80 + 0.20 * sin(uTime * 1.8 + h2 * 73.0);
        skyCol += vec3(0.78, 0.86, 1.0) * (star2 * tw2 * starVis * skyFade * (0.34 - 0.28 * poleVis));
      }
    }

    // Crisp HDR Moon disc & lunar aureole at night
    // The moon has its own place and rises and sets there, wherever the lamp of the night stands
    float moonAngular = 1.0 - dot(d, uMoon.xyz);
    float moonMask = (1.0 - smoothstep(0.000009,0.000014,moonAngular)) * (0.62 + 0.7 * textureLod(cloudNoise, (d - uMoon.xyz) * 55.0 + 0.4, 0.0).r); // half a degree wide, with its seas
    float moonHalo = (exp(-moonAngular * 220.0) * 0.65 + exp(-moonAngular * 24.0) * 0.14) * (1.0 - 0.94 * poleVis);
    skyCol += vec3(0.80, 0.89, 1.0) * ((moonMask * 2.6 + moonHalo) * uMoon.w * skyFade);
  }

  #ifdef BAKE_ENV
  // Sheared, high-altitude cloud wisps above the thicker lower layer.
  if (d.y > .01) {
    vec3 uv = vec3(d.xz, .5) / (d.y + .16) * vec3(.21,.12,.04);
    uv.x += uTime * .00071;
    uv.y += .055 * field(uv * 2.8);
    float wisps = smoothstep(.54,.76, field(uv) + .18 * (field(uv * 4.3) - .5));
    skyCol += cloudTint * (wisps * cirrusCover * smoothstep(.025,.26,d.y) * (.48 + .44 * cosPos));
    skyCol = throughClouds(d, skyCol, cosPos, discVis);
  }
  float cosPos2 = cosPos * cosPos;
  vec3 horizonFog = mix(fogColor, glowColor, clamp(cosPos2 * cosPos2 * discVis * (0.16 + 0.22 * twilight + 0.16 * hazeBoost), 0.0, 0.50));
  skyCol = mix(horizonFog, skyCol, smoothstep(-.02, .15 + .12 * hazeBoost, d.y));
  #else
  // Above a floodlit circuit the eye loses the clouds: a black, calm sky, only a hint of them round the moon
  if (d.y > 0.0) skyCol = mix(skyCol, seeClouds(d, skyCol, cosTheta), 1.0 - 0.72 * poleVis * starVis);
  // The sun behind broken cloud: shafts of lit air fan out from it, brightest below it where they cross the haze
  if (uBeams > 0.01 && sDir.y > 0.03) {
    vec3 side = normalize(cross(sDir, vec3(0.0, 1.0, 0.0))), over = cross(side, sDir);
    float turn = atan(dot(d, side), dot(d, over)) * 0.159154943, from = acos(clamp(cosTheta, -1.0, 1.0));
    float shafts = textureLod(cloudNoise, vec3(turn * 3.0, 0.37, 0.61), 0.0).r * 0.7 + textureLod(cloudNoise, vec3(turn * 8.0, 0.83, 0.19), 0.0).r * 0.3;
    shafts = smoothstep(0.44, 0.74, shafts) * smoothstep(0.14, 0.40, from) * (1.0 - smoothstep(0.60, 1.20, from));
    shafts *= (0.25 + 0.75 * (1.0 - smoothstep(-0.75, 0.25, dot(d, over) / max(sin(from), 0.05)))) * smoothstep(-0.01, 0.05, d.y);
    skyCol += glowColor * (shafts * uBeams * 0.17);
  }
  // The same air as over the land: whatever is far enough away ends in the colour of the horizon
  float up = max(d.y, 0.0), bent = up + 0.055 * exp(-up * 14.0);
  skyCol = mix(airToward(d, sDir, discVis, glowColor), skyCol, airThrough(7.2 / (bent * uAir.y), uSkyEyeY, 20.0 / uAir.y));
  // Lightning: a channel of straight pieces with corners of every size from the cloud to the ground, thick and thin
  // along its way, two branches that leave it and run out in the air, and the cloud lit from inside where it starts
  if (uBolt.z > 0.003) {
    vec2 toward = normalize(d.xz + 1e-5);
    if (dot(toward, uBolt.xy) > 0.5) {
      float beside = toward.x * uBolt.y - toward.y * uBolt.x, high = d.y / max(length(d.xz), 1e-3) / uBolt.w, s = uBolt.x * 37.0;
      float way = beside - (zig(high * 2.6, s) * 0.11 + zig(high * 9.0, s + 1.0) * 0.04 + zig(high * 31.0, s + 2.0) * 0.012) * (0.25 + high);
      float thick = max(0.0003, fwidth(beside) * 1.3) * (0.55 + 1.3 * (zig(high * 6.0, s + 3.0) + 0.5));
      float channel = (1.0 - smoothstep(0.0, thick, abs(way))) * (1.0 - smoothstep(0.95, 1.2, high));
      for (float k = 0.0; k < 2.0; k++) {
        float under = 0.42 + 0.3 * k + 0.2 * hash21(vec2(s, k)) - high, lean = (k - 0.5) * (0.5 + 0.5 * hash21(vec2(k, s)));
        float off = way - under * lean - zig(high * 14.0, s + 5.0 + k) * 0.05 * min(1.0, under * 8.0);
        channel += 0.45 * (1.0 - smoothstep(0.0, thick * 0.6, abs(off))) * step(0.0, under) * (1.0 - smoothstep(0.08, 0.3, under));
      }
      float lit = exp(-(beside * beside * 9.0 + (high - 1.2) * (high - 1.2) * 2.2)) * smoothstep(0.55, 1.0, high);
      skyCol += vec3(0.86, 0.90, 1.0) * (uBolt.z * step(0.0, high) * (channel * 7.0 + 0.12 * exp(-abs(way) * 90.0) + 1.3 * lit));
    }
  }
  // A floodlit circuit stands under a dome of its own light: dust in the beams, brightest low and towards the track. A
  // town far away leaves a warm one. The land stays dark in front of them, and so the night has a distance.
  float lampDome = poleVis * starVis;
  if (lampDome > 0.01) {
    vec2 side = normalize(d.xz + vec2(1e-5)), hub = uCircuitBounds.xy + 0.5 / max(uCircuitBounds.zw, vec2(1e-5)) - cameraPosition.xz;
    float reach = length(hub), facing = dot(side, hub / max(reach, 1.0)) * min(reach / 450.0, 1.0);
    skyCol += vec3(0.046, 0.047, 0.049) * ((exp(-up * 5.5) + 0.8 * exp(-up * 22.0)) * (0.66 + 0.34 * facing) * lampDome);
    // and a closed sky hangs low enough to take their light on its underside, widest over the circuit
    skyCol += vec3(0.075, 0.069, 0.062) * (smoothstep(0.3, 0.9, cloudCover) * exp(-up * 3.0) * (0.35 + 0.65 * facing) * lampDome);
    skyCol += vec3(0.105, 0.058, 0.026) * (pow(max(dot(side, vec2(-0.56, 0.83)), 0.0), 9.0) * exp(-up * 15.0) * lampDome);
  }
  #endif

  #ifdef BAKE_ENV
  // At paint and puddle level the lower hemisphere is road and the
  // horizon is broken up by crisp alpine treeline silhouettes and bright sky reflection bands.
  float az = atan(d.z,d.x + .000001);
  float line = .018 + .18 * field(d * 1.28) + .082 * (field(d * 6.4) - .5);
  float nightLampVis = poleVis * starVis;
  vec3 ground = mix(bottomColor * (.48 + .20 * nightLampVis), fogColor * .18, smoothstep(-.22,.04,d.y));
  skyCol = mix(ground, skyCol, smoothstep(line - .012,line + .012,d.y));
  // Crisp solar specular highlight lobe for automotive clearcoat & visor glint.
  skyCol += glowColor * discVis * pow(cosPos, 520.0) * 42.0;
  if (nightLampVis > 0.01) {
    float lamps = pow(max(.5 + .5 * cos(az * 7.0), 0.0), 64.0);
    float ring = (d.y - .30) * 20.0;
    vec3 lampColor = mix(vec3(.98,.92,.84), vec3(.84,.92,1.), .5 + .5 * cos(az * 3.0));
    skyCol += lampColor * (lamps * exp(-ring*ring) * nightLampVis * 19.0);
    // Subtle overhead 5000K stadium canopy fill (preserves dramatic night shadow contrast)
    float domeWash = smoothstep(0.02, 0.70, d.y);
    skyCol += vec3(0.62, 0.63, 0.66) * (domeWash * nightLampVis * 0.13);
    // Crisp grazing floodlight rim fill band along the horizon for rear-wing & diffuser silhouette separation
    skyCol += vec3(0.46, 0.47, 0.49) * (exp(-ring * ring * 0.14) * nightLampVis * 0.13);
  }
  #else
  if (uProbeEnvBoost > 0.01) {
    // Live PaintProbe specular energy: matches BAKE_ENV solar specular punch & night stadium canopy wash
    // without replacing the live rendered trackside horizon.
    float probeW = clamp(uProbeEnvBoost, 0.0, 1.0);
    skyCol += glowColor * discVis * pow(cosPos, 520.0) * (42.0 * probeW);
    float nightLampVis = poleVis * starVis;
    if (nightLampVis > 0.01) {
      float az = atan(d.z, d.x + .000001);
      float lamps = pow(max(.5 + .5 * cos(az * 7.0), 0.0), 64.0);
      float ring = (d.y - .30) * 20.0;
      vec3 lampColor = mix(vec3(.98,.92,.84), vec3(.84,.92,1.), .5 + .5 * cos(az * 3.0));
      skyCol += lampColor * (lamps * exp(-ring*ring) * nightLampVis * 19.0 * probeW);
      float domeWash = smoothstep(0.02, 0.70, d.y);
      skyCol += vec3(0.62, 0.63, 0.66) * (domeWash * nightLampVis * 0.13 * probeW);
      skyCol += vec3(0.46, 0.47, 0.49) * (exp(-ring * ring * 0.14) * nightLampVis * 0.13 * probeW);
    }
  }
  #endif
  gl_FragColor = vec4(max(skyCol,vec3(0.0)),1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// The sky probe works all around the circuit. A stationary showroom or
// photo captures a high-res 256² local probe of paddock, trees and track.
// While driving, a 256² half-float cubemap (matching PMREMGenerator's 256²
// ping-pong targets so targets are reused in-place with zero reallocation)
// renders 1 face per frame (~10 Hz full refresh) so live trackside scenery
// slides across clearcoat paint.
// The capture layer excludes cars, wheels, particles and the ghost, avoiding
// both self-reflections and sampling the texture being written.
// Micro-detail trackside meshes excluded from 256² blurred PaintProbe clearcoat
// reflections (sub-pixel noise in PMREM, saving ~80%+ probe tris & draw calls).
const PROBE_EXCLUDED_PREFIXES = [
  "Grass ",
  "Undergrowth",
  "Wildflower",
  "Crowd ",
  "Walking fans",
  "Perimeter rails",
  "Perimeter top rails",
  "Perimeter catch-fence",
  "Perimeter uprights",
  "Stand front panels",
  "Stand front glass",
  "Terrace stair",
  "Tire wall far",
  "Circuit floodlight masts",
  "Fence floodlight poles",
  "Circuit marker supports",
  "Catch fence",
  "Valley trunks",
  "RV BBQ smoke",
  "RV ",
  "Fan zone ",
  "Trackside LED",
  "Medical",
  "Pit lane",
  "Pit box 27 crew",
  "Pit entry bollard",
  "Trackside picnic",
  "Portable restrooms",
];
function isProbeExcluded(obj) {
  if (obj.userData?.skipProbe) return true;
  const n = obj.name;
  if (!n) return false;
  for (let i = 0; i < PROBE_EXCLUDED_PREFIXES.length; i++) {
    if (n.startsWith(PROBE_EXCLUDED_PREFIXES[i])) return true;
  }
  return false;
}

// three.js writes the size of the reflection map into the shader, so the parked and the driving reflection each needed
// their own programs. Here the shader asks the map, and every map gives the same height to three.js.
const ONE_HEIGHT = 1024, REFLECTED = LOW_PICTURES ? 128 : 256;
const oneHeight = (map) => { map.texture.image.height = ONE_HEIGHT; return map; };
THREE.ShaderChunk.cube_uv_reflection_fragment = THREE.ShaderChunk.cube_uv_reflection_fragment
  .replace("uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );", "vec2 mapSize = vec2( textureSize( envMap, 0 ) );\n\t\tuv.y += mapSize.y - 4.0 * faceSize;")
  .replace("uv.x *= CUBEUV_TEXEL_WIDTH;", "uv /= mapSize;").replace("uv.y *= CUBEUV_TEXEL_HEIGHT;", "")
  .replace("cubeUV_m0, CUBEUV_MAX_MIP )", "cubeUV_m0, floor( log2( float( textureSize( envMap, 0 ).y ) ) - 1.5 ) )");
const PROBE_LAYER = 29;
const REFLECT_CAR_LAYER = 28;
// The mirrors and the wet road need the rails and similar long runs, the 128 px paint cube does not
const PROBE_HEAVY = 40000;
const drawnFaces = (o) => {
  const g = o.geometry;
  return !g ? 0 : (g.userData.faces ?? (g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3) * (o.isInstancedMesh ? o.count : 1);
};
function enableProbeSubtree(object) {
  if (isProbeExcluded(object)) return;
  object.layers.enable(PROBE_LAYER);
  const kids = object.children;
  for (let i = 0; i < kids.length; i++) enableProbeSubtree(kids[i]);
}
function isProbeReceiverMat(m) {
  if (!m) return false;
  if (m.isMeshPhysicalMaterial) {
    return m.clearcoat > 0 || m.metalness >= 0.35 || m.roughness <= 0.45;
  }
  if (m.isMeshStandardMaterial) {
    return m.metalness >= 0.45 || Boolean(m.userData?.carbonAero);
  }
  return false;
}
class PaintProbe {
  constructor(scene, car, dome) {
    this.scene = scene;
    this.car = car;
    this.dome = dome;
    this.origin = new THREE.Vector3();
    this.liveOrigin = new THREE.Vector3();
    this.savedDome = new THREE.Vector3();
    this.cube = new THREE.WebGLCubeRenderTarget(REFLECTED, { type: THREE.HalfFloatType });
    this.camera = new THREE.CubeCamera(.1, 2200, this.cube);
    this.camera.layers.set(PROBE_LAYER);
    this.liveCube = null;
    this.liveCamera = null;
    this.livePmrem = null;
    this._ownsLivePmrem = false;
    this.liveFiltered = null;
    this._liveFace = 0;
    this._liveReady = false;
    this._liveEnvId = -1;
    this._lastLiveFaceT = -Infinity;
    this._probeSkipNext = false;
    this._filterDeferredAt = null;
    this._pmremWasLive = false;
    this._appliedTex = null;
    this._lastSceneChildCount = -1;
    this._scannedRoots = new WeakSet();
    this._selfWheels = [];
    this._selfWheelVis = [];
    this._hiddenCarChildren = [];
    this._tooFine = [];
    this._tooFineVis = [];
    dome.layers.enable(PROBE_LAYER);
    for (const child of scene.children) {
      if (child.userData.updateSurface || child.userData.updateAmbience) enableProbeSubtree(child);
    }
    scene.traverse(object => { if (object.isLight) object.layers.enable(PROBE_LAYER); });
    scene.userData.probeLayerReady = true;
    scene.traverse((o) => {
      if (o.isMesh && o.layers.isEnabled(REFLECT_CAR_LAYER) && !o.layers.isEnabled(PROBE_LAYER) && isProbeExcluded(o) && drawnFaces(o) > PROBE_HEAVY) this._tooFine.push(o);
    });
    this.coats = new Set();
    this.collectReceivers(car);
    this._scanSceneReceivers(scene);
  }

  collectReceivers(root) {
    if (!root || this._scannedRoots.has(root)) return;
    this._scannedRoots.add(root);
    root.traverse((object) => {
      const mat = object.material;
      if (!mat) return;
      if (Array.isArray(mat)) {
        for (let i = 0; i < mat.length; i++) {
          const m = mat[i];
          if (isProbeReceiverMat(m) && (!m.envMap || m.envMap === this._appliedTex)) {
            this.coats.add(m);
            if (this._appliedTex) m.envMap = this._appliedTex;
          }
        }
      } else if (isProbeReceiverMat(mat) && (!mat.envMap || mat.envMap === this._appliedTex)) {
        this.coats.add(mat);
        if (this._appliedTex) mat.envMap = this._appliedTex;
      }
    });
  }

  _scanSceneReceivers(scene) {
    if (!scene) return;
    const kids = scene.children;
    if (kids.length === this._lastSceneChildCount) return;
    this._lastSceneChildCount = kids.length;
    this._selfWheels.length = 0;
    for (let i = 0; i < kids.length; i++) {
      const ch = kids[i];
      if (!ch || ch === this.car || ch === this.dome || ch.isLight || ch.isSprite) continue;
      const ud = ch.userData;
      if (!ud || ud.updateSurface || ud.updateAmbience || ud.skipProbe) continue;
      if (ud.flex && !ud.isAICar) this._selfWheels.push(ch);
      if (ud.bodyMeshes || ud.updateTelemetry || ud.setHeadlights || ud.setBrakeGlow || ud.flex || ud.isAICar || ud.carParts) {
        this.collectReceivers(ch);
      }
    }
  }

  applyTexture(tex) {
    if (this._appliedTex === tex) return;
    this._appliedTex = tex;
    // Both textures have the same filtered cube-UV layout. Changing the
    // map does not change the material shader or recompile the car.
    for (const m of this.coats) m.envMap = tex;
  }

  apply(local) {
    this.applyTexture(local ? (this.filtered?.texture ?? null) : null);
  }

  resetLive() {
    this._liveFace = 0;
    this._liveReady = false;
    this._lastLiveFaceT = -Infinity;
    if (!this.liveFiltered) {
      this.applyTexture(null);
    }
  }

  capture(renderer, scene, sun, sunFar, pmrem, position, envId) {
    this._scanSceneReceivers(scene);
    if (this.envId === envId && this.origin.distanceToSquared(position) < .01) return;
    this.camera.position.copy(position);
    this.camera.position.y += 1.45;
    this.savedDome.copy(this.dome.position);
    const target = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled, shadows = renderer.shadowMap;
    const auto = shadows.autoUpdate, pending = shadows.needsUpdate;
    const prevToneMapping = renderer.toneMapping;
    const fastSkyU = this.dome.material?.uniforms?.uFastSky;
    const prevFastSky = fastSkyU ? fastSkyU.value : 0;
    const probeBoostU = this.dome.material?.uniforms?.uProbeEnvBoost;
    const prevProbeBoost = probeBoostU ? probeBoostU.value : 0;
    const prevFastShadow = WORLD_ATMO.uFastShadow.value;
    try {
      // Reuse Cascade-0's existing shadow map (zero extra shadow passes) so glossy
      // paint reflects live tree, gantry & building shadow bands across bodywork.
      shadows.autoUpdate = shadows.needsUpdate = false;
      WORLD_ATMO.uFastShadow.value = 1.0;
      if (fastSkyU) fastSkyU.value = 1.0;
      if (probeBoostU) probeBoostU.value = 1.0;
      if ("toneMapping" in renderer) renderer.toneMapping = THREE.NoToneMapping;
      this.dome.position.copy(this.camera.position);
      this.camera.update(renderer, scene);
      this.filtered = oneHeight(pmrem.fromCubemap(this.cube.texture, this.filtered));
      this._pmremWasLive = false;
      this.origin.copy(position);
      this.envId = envId;
    } finally {
      WORLD_ATMO.uFastShadow.value = prevFastShadow;
      this.dome.position.copy(this.savedDome);
      if (fastSkyU) fastSkyU.value = prevFastSky;
      if (probeBoostU) probeBoostU.value = prevProbeBoost;
      shadows.autoUpdate = auto;
      shadows.needsUpdate = pending;
      if ("toneMapping" in renderer) renderer.toneMapping = prevToneMapping;
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(target, face, mip);
    }
  }

  /**
   * The driving cube and a filter of its own. A generator keeps its scratch picture at the size of the last cube it
   * allocated for, so one shared with the 256 px pictures leaves this one unfiltered. `warm` builds its programs.
   */
  _makeLive(renderer, warm = false) {
    this.liveCube ??= new THREE.WebGLCubeRenderTarget(128, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    if (!this.liveCamera) {
      this.liveCamera = new THREE.CubeCamera(0.1, 2000, this.liveCube);
      this.liveCamera.layers.set(PROBE_LAYER);
      this.liveCamera.layers.enable(REFLECT_CAR_LAYER);
    }
    if (!this.livePmrem) {
      this.livePmrem = new THREE.PMREMGenerator(renderer);
      this._ownsLivePmrem = true;
    }
    if (warm && !this.liveFiltered) {
      const tone = renderer.toneMapping;
      try {
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.initRenderTarget?.(this.liveCube);
        this.livePmrem.fromCubemap(this.liveCube.texture).dispose();
      } finally { renderer.toneMapping = tone; }
    }
  }

  stepLive(renderer, scene, sun, sunFar, pmrem, position, envId, idle, timeSec = Infinity, deferFilter = false, paceInterval = 0.028) {
    if (!renderer || typeof renderer.render !== "function" || !pmrem) {
      return false;
    }
    this._scanSceneReceivers(scene);
    if (this._liveEnvId !== envId) {
      this._liveEnvId = envId;
      this._liveFace = 0;
      this._liveReady = false;
      this._lastLiveFaceT = -Infinity;
      // Double-buffered swap: keep previous filtered PaintProbe envMap bound while updating
      // faces 0..5 into liveCube so AUTO clock ticks & weather switches never flash black/sky!
      if (this.liveFiltered) {
        this.applyTexture(this.liveFiltered.texture);
      } else {
        this.applyTexture(null);
      }
    }
    if (idle && this._liveReady && this.liveOrigin.distanceToSquared(position) < 0.04) {
      this.applyTexture(this.liveFiltered?.texture ?? null);
      return true;
    }
    // Leave the frame after each warm capture for mirrors and wet reflections.
    if (this._liveReady && this._probeSkipNext && Number.isFinite(timeSec) && Math.abs(timeSec - this._lastLiveFaceT) < 0.25) {
      this._probeSkipNext = false;
      this.applyTexture(this.liveFiltered?.texture ?? null);
      return true;
    }
    // Refresh-rate-independent face pacing (default ~36 Hz, scaled by quality tier): prevents
    // 144/165 Hz displays from baking 27 cubemaps/sec while keeping clearcoat motion silky.
    if (this._liveReady && Number.isFinite(timeSec) && Math.abs(timeSec - this._lastLiveFaceT) < paceInterval) {
      this.applyTexture(this.liveFiltered?.texture ?? null);
      return true;
    }
    // Move the filtered face off a busy shadow frame once. Repeated
    // camera cuts can invalidate the far shadow every frame, so finish
    // the cube on the next eligible frame even if that one is busy too.
    if (this._liveReady && this._liveFace === 5 &&
        ((deferFilter && this._filterDeferredAt === null) ||
         (Number.isFinite(timeSec) && this._filterDeferredAt === timeSec))) {
      this._filterDeferredAt = timeSec ?? Infinity;
      this.applyTexture(this.liveFiltered?.texture ?? null);
      return true;
    }
    this._filterDeferredAt = null;
    this._probeSkipNext = true;
    if (Number.isFinite(timeSec)) this._lastLiveFaceT = timeSec;
    if (!this.liveFiltered) this._makeLive(renderer);
    if (this._liveFace === 0) {
      this.liveOrigin.copy(position);
      this.liveCamera.position.copy(position);
      this.liveCamera.position.y += 0.4;
    }
    this.savedDome.copy(this.dome.position);
    const target = renderer.getRenderTarget();
    const prevFace = renderer.getActiveCubeFace(), prevMip = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled, prevAutoClear = renderer.autoClear;
    const prevToneMapping = renderer.toneMapping;
    const shadows = renderer.shadowMap;
    const auto = shadows.autoUpdate, pending = shadows.needsUpdate;
    const fastSkyU = this.dome.material?.uniforms?.uFastSky;
    const prevFastSky = fastSkyU ? fastSkyU.value : 0;
    const probeBoostU = this.dome.material?.uniforms?.uProbeEnvBoost;
    const prevProbeBoost = probeBoostU ? probeBoostU.value : 0;
    const prevCarVis = this.car ? this.car.visible : false;
    const wheelCount = this._selfWheels.length;
    for (let wi = 0; wi < wheelCount; wi++) this._selfWheelVis[wi] = this._selfWheels[wi].visible;
    this._hiddenCarChildren.length = 0;
    let carHasAttachedLights = false;
    if (this.car && this.car.children) {
      const ck = this.car.children;
      for (let ci = 0; ci < ck.length; ci++) {
        if (ck[ci].isLight || ck[ci].userData?.isLightTarget) {
          carHasAttachedLights = true;
          break;
        }
      }
    }
    const prevFastShadow = WORLD_ATMO.uFastShadow.value;
    const fine = this._tooFine, fineVis = this._tooFineVis;
    for (let fi = 0; fi < fine.length; fi++) { fineVis[fi] = fine[fi].visible; fine[fi].visible = false; }
    try {
      // Keep Cascade-0 shadows live during PaintProbe (reuses existing shadow map, zero extra shadow pass)
      // Enable REFLECT_CAR_LAYER (28) while hiding player car/wheels so close AI rivals cast live
      // livery & brake-light reflections onto the player's glossy sidepods with zero self-reflection.
      // CRITICAL: when headlight SpotLights are attached to this.car, hide ONLY non-light visual children
      // so NUM_SPOT_LIGHTS stays invariant across Main Scene & PaintProbe (eliminates ~150+ duplicate shader compiles!).
      shadows.autoUpdate = shadows.needsUpdate = false;
      WORLD_ATMO.uFastShadow.value = 1.0;
      if (fastSkyU) fastSkyU.value = 1.0;
      if (probeBoostU) probeBoostU.value = 1.0;
      if (this.car) {
        if (carHasAttachedLights) {
          const ck = this.car.children;
          for (let ci = 0; ci < ck.length; ci++) {
            const ch = ck[ci];
            if (ch.visible && !ch.isLight && !ch.userData?.isLightTarget) {
              ch.visible = false;
              this._hiddenCarChildren.push(ch);
            }
          }
        } else {
          this.car.visible = false;
        }
      }
      for (let wi = 0; wi < wheelCount; wi++) this._selfWheels[wi].visible = false;
      this.liveCamera.layers.enable(REFLECT_CAR_LAYER);
      if ("toneMapping" in renderer) renderer.toneMapping = THREE.NoToneMapping;
      renderer.xr.enabled = false;
      renderer.autoClear = true;
      if (this.liveCamera.coordinateSystem !== renderer.coordinateSystem) {
        this.liveCamera.coordinateSystem = renderer.coordinateSystem;
        this.liveCamera.updateCoordinateSystem();
      }
      if (this.liveCamera.parent === null) this.liveCamera.updateMatrixWorld();
      this.dome.position.copy(this.liveCamera.position);
      const faceCam = this.liveCamera.children[this._liveFace];
      renderer.setRenderTarget(this.liveCube, this._liveFace, 0);
      renderer.render(scene, faceCam);
      if (scene.userData) {
        if (Number.isFinite(timeSec)) scene.userData._probeSteppedAt = timeSec;
        scene.userData.paintProbeStep = this._liveFace === 5 ? 2 : 1;
      }
      this._liveFace++;
      if (this._liveFace >= 6) {
        this._liveFace = 0;
        this.liveCube.texture.needsPMREMUpdate = true;
        this.liveFiltered = oneHeight(this.livePmrem.fromCubemap(this.liveCube.texture, this.liveFiltered));
        this._pmremWasLive = true;
        this._liveReady = true;
      }
    } finally {
      for (let fi = 0; fi < fine.length; fi++) fine[fi].visible = fineVis[fi];
      WORLD_ATMO.uFastShadow.value = prevFastShadow;
      this.dome.position.copy(this.savedDome);
      if (carHasAttachedLights) {
        for (let ci = 0; ci < this._hiddenCarChildren.length; ci++) {
          this._hiddenCarChildren[ci].visible = true;
        }
        this._hiddenCarChildren.length = 0;
      } else if (this.car) {
        this.car.visible = prevCarVis;
      }
      for (let wi = 0; wi < wheelCount; wi++) this._selfWheels[wi].visible = this._selfWheelVis[wi];
      if (fastSkyU) fastSkyU.value = prevFastSky;
      if (probeBoostU) probeBoostU.value = prevProbeBoost;
      shadows.autoUpdate = auto;
      shadows.needsUpdate = pending;
      if ("toneMapping" in renderer) renderer.toneMapping = prevToneMapping;
      renderer.autoClear = prevAutoClear;
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(target, prevFace, prevMip);
    }
    if (this._liveReady || this.liveFiltered) {
      this.applyTexture(this.liveFiltered?.texture ?? null);
    } else {
      this.applyTexture(null);
    }
    return this._liveReady;
  }

  dispose() {
    this.applyTexture(null);
    this.filtered?.dispose();
    this.cube.dispose();
    this.liveFiltered?.dispose();
    this.liveCube?.dispose();
    if (this._ownsLivePmrem) this.livePmrem?.dispose();
    this._ownsLivePmrem = false;
    this.filtered = this.liveFiltered = this.liveCube = this.liveCamera = this.livePmrem = null;
  }
}

let _lamps = null; // what _buildPoles found, for lampsNear()
let _lampCells = new Map(); // and which of them reach a square of LAMP_CELL metres: a street has a thousand, and every car asks for its own in every picture
const LAMP_CELL = 32, NO_LAMPS = [], lampCell = (x, z) => (Math.floor(x / LAMP_CELL) + 4096) * 8192 + Math.floor(z / LAMP_CELL) + 4096;
function knowLamps(lamps) {
  _lamps = lamps;
  _lampCells = new Map();
  for (const s of lamps ?? []) {
    for (let x = Math.floor((s.pos.x - s.reach) / LAMP_CELL); x <= (s.pos.x + s.reach) / LAMP_CELL; x++) for (let z = Math.floor((s.pos.z - s.reach) / LAMP_CELL); z <= (s.pos.z + s.reach) / LAMP_CELL; z++) {
      const key = lampCell(x * LAMP_CELL, z * LAMP_CELL), list = _lampCells.get(key);
      if (list) list.push(s); else _lampCells.set(key, [s]);
    }
  }
}
const _most = new Float64Array(8), _whose = new Array(8).fill(null);

/**
 * The lamps that count most at a place on the road, as many as `out` has places (seven at most), for the soft shadows under a car: x, z = metres the shadow
 * runs for each metre of height, y = 1 for the lamps of a row, w = how much of the light there goes with the lamp. A lamp comes and goes with a share of 0.
 */
export function lampsNear(x, y, z, out) {
  for (const o of out) o.set(0, 0, 0, 0);
  const strength = WORLD_ATMO.uNightLampStrength.value;
  if (!_lamps || strength < 0.01) return out;
  const n = out.length;
  let sum = 0, own = 0;
  _most.fill(0); _whose.fill(null);
  const near = _lampCells.get(lampCell(x, z)) ?? NO_LAMPS;
  for (let i = 0; i < near.length; i++) {
    const s = near[i], ox = x - s.pos.x, oz = z - s.pos.z, h2 = ox * ox + oz * oz, r2 = s.reach * s.reach;
    if (h2 >= r2 || s.level <= 0) continue;
    let e = lampOnGround(s, ox, oz, h2, r2);
    sum += e;
    // A lamp overhead only darkens the ground below the car. Those further up and down the road draw the outlines one can read
    if (!s.row) e *= 0.35 + Math.min(1.6, Math.sqrt(h2) / Math.max(2, s.pos.y - y));
    let k = n + 1;
    while (k > 0 && e > _most[k - 1]) k--;
    if (k > n) continue;
    for (let j = n; j > k; j--) { _most[j] = _most[j - 1]; _whose[j] = _whose[j - 1]; }
    _most[k] = e; _whose[k] = s;
  }
  const next = _most[n];
  for (let k = 0; k < n; k++) own += Math.max(0, _most[k] - next);
  // Under a row of many small lamps no single one has a share worth a shadow: the nearest few stand for all of them, and
  // the car throws a fan of soft shadows that begins at its tyres
  const all = Math.max(own, sum * 0.35), top = Math.max(_most[0] - next, 1e-6);
  for (let k = 0; k < n; k++) {
    const s = _whose[k], e = _most[k];
    if (!s) break;
    const ox = x - s.pos.x, oz = z - s.pos.z, far = Math.hypot(ox, oz), run = Math.min(1.9, far / Math.max(2, s.pos.y - y)) / Math.max(far, 0.01);
    // Photographs show two to four faint outlines under masts, the second hardly weaker than the first. The lamps of a row
    // are one long lamp: what it throws is faint and has no edge (y: how soft)
    const share = Math.max(0, e - next) / (s.row ? all : top);
    out[k].set(ox * run, s.row ? 1 : 0, oz * run, strength * (s.row ? 0.55 * share : 0.40 * Math.min(1, sum / 1.2) * Math.pow(share, 0.6)));
  }
  return out;
}

/** What a high mast and a lamp on the fence give: metres they reach and their light on the ground in front of them. */
export const mastKit = (height) => ({ reach: MAST_REACH * Math.sqrt(Math.max(1, height / 16.5)), power: MAST_POWER }), FENCE_KIT = Object.freeze({ reach: FENCE_REACH, power: FENCE_POWER });
/** Light on the road where the lamps together give `sum`, before any shade cuts it. */
export const litRoad = (sum) => LAMP_FULL * (1 - Math.exp(-LAMP_GAIN * sum / LAMP_FULL));

/** Light of one lamp on the ground beside it, ox and oz metres away. */
export function lampOnGround(s, ox, oz, h2, r2) {
  const flat = Math.hypot(s.normal.x, s.normal.z) || 1, fall = 1 - h2 / r2;
  return s.level * s.power * THREE.MathUtils.smoothstep((ox * s.normal.x + oz * s.normal.z) / flat / Math.sqrt(h2 + 6), -1.1, 0.45) * fall * fall;
}

const _haloTint = new THREE.Color();
const LAMP_MAP = 1024, LAMP_SCALE = 1 / 8;
const half = THREE.DataUtils.toHalfFloat;
const STAND_LIGHT = new THREE.Color(0xfff1dc), NO_SIDE = new THREE.Vector3(0, -1, 0);

/** Metres a lamp hangs over the road next to it. */
function lampRise(src, track) {
  const center = track?.center;
  if (!center?.length) return 10;
  let best = Infinity, y = src.pos.y - 10;
  for (let i = 0; i < center.length; i += 2) {
    const d = (center[i][0] - src.pos.x) ** 2 + (center[i][2] - src.pos.z) ** 2;
    if (d < best) { best = d; y = center[i][1]; }
  }
  return Math.max(3, src.pos.y - y);
}

/**
 * Where the light of the lamps comes from at a place on the road, for the drawn shadows: the strongest lamp counts
 * most, so a shadow stays with its lamp and swings over to the next one between them. Returns their light there.
 */
export function lampWayAt(x, z, out) {
  out.set(0, 0, 0);
  if (!_lamps) return 0;
  let sum = 0, row = 0;
  const near = _lampCells.get(lampCell(x, z)) ?? NO_LAMPS;
  for (let i = 0; i < near.length; i++) {
    const s = near[i], ox = x - s.pos.x, oz = z - s.pos.z, h2 = ox * ox + oz * oz, r2 = s.reach * s.reach;
    if (h2 >= r2 || s.level <= 0) continue;
    const e = lampOnGround(s, ox, oz, h2, r2), w = e * e / Math.sqrt(h2 + s.rise * s.rise);
    sum += e;
    if (s.row) row += e;
    out.x -= ox * w; out.y += s.rise * w; out.z -= oz * w;
  }
  if (sum > 0) { out.normalize(); WORLD_ATMO.uLampRowShare.value = row / sum; }
  return sum;
}

/**
 * How much of the lamp light the shades let through, by the distance from the road: a coarse grid over the same ground
 * as the light map. The lamps are aimed at the track: the run-off gets two thirds of its light, and a few metres behind
 * the first barrier (`fence.wall`, from lamp-truss.js) the night begins.
 */
function lampShades(track, minX, minZ, spanX, spanZ, fence = null, G = 512) {
  // far: metres from the edge of the road, over: metres behind the first barrier of that side
  const far = new Float32Array(G * G).fill(SHADE_TO), over = new Float32Array(G * G).fill(SHADE_TO - NO_FENCE), { center, width, tangent } = track, dx = spanX / G, dz = spanZ / G;
  for (let i = 0; i < center.length; i++) {
    const half = (width?.[i] ?? 12) / 2, r = half + SHADE_TO, x = center[i][0] - minX, z = center[i][2] - minZ;
    const x0 = Math.max(0, Math.floor((x - r) / dx)), x1 = Math.min(G - 1, Math.ceil((x + r) / dx)), z1 = Math.min(G - 1, Math.ceil((z + r) / dz));
    const tx = tangent?.[i][0] ?? 0, tz = tangent?.[i][2] ?? 0, walls = [fence?.wall[0][i] ?? 1e9, fence?.wall[1][i] ?? 1e9];
    for (let iz = Math.max(0, Math.floor((z - r) / dz)); iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const ox = (ix + 0.5) * dx - x, oz = (iz + 0.5) * dz - z, out = Math.hypot(ox, oz), d = out - half, o = iz * G + ix;
      if (d >= far[o]) continue;
      const wall = walls[oz * tx - ox * tz > 0 ? 1 : 0]; // the sides as barrierReach counts them
      far[o] = d;
      over[o] = wall < 1e8 ? out - wall : d - NO_FENCE;
    }
  }
  const read = (f, o, a, b) => (f[o] * (1 - a) + f[o + 1] * a) * (1 - b) + (f[o + G] * (1 - a) + f[o + G + 1] * a) * b;
  return (x, z, out) => {
    const u = Math.max(0, Math.min(G - 1.001, (x - minX) / dx - 0.5)), v = Math.max(0, Math.min(G - 1.001, (z - minZ) / dz - 0.5)), i = Math.floor(u), k = Math.floor(v), a = u - i, b = v - k, o = k * G + i;
    const beside = 1 - (1 - RUNOFF_LIGHT) * THREE.MathUtils.smoothstep(read(far, o, a, b), BESIDE_FROM, BESIDE_TO);
    const past = read(over, o, a, b);
    out.cut = beside + (Math.min(beside, LAMP_SPILL) - beside) * THREE.MathUtils.smoothstep(past, -1, FENCE_TO);
    // The lit road and the walls along it throw light back on what stands behind the fence: boards on it most, the first rows of people a little
    out.back = THREE.MathUtils.smoothstep(past, -0.6, 0.4) * THREE.MathUtils.smoothstep(read(far, o, a, b), SHADE_TO, SHADE_TO / 2) * (BACK_NEAR * Math.exp(-Math.max(past, 0) / 1.8) + BACK_FAR * Math.exp(-Math.max(past, 0) / 5));
  };
}

/**
 * Light of all lamps on the ground, seen from above and baked while loading: one map for the road, the kerbs, the
 * fences, the stands and the cars, and no light object for any of it. A lamp throws a wide pool ahead of its panel
 * and hardly any behind it. `relight(i)` works out again what lies under a lamp whose level changed.
 */
function bakeCircuitLightMap(sources, track = null, fence = null) {
  if (!sources || !sources.length) {
    return { tex: getFallbackCircuitLightMap(), minX: 0, minZ: 0, invSpanX: 0, invSpanZ: 0, owned: false };
  }
  const N = LAMP_MAP, pad = 50;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { pos } of sources) {
    minX = Math.min(minX, pos.x); maxX = Math.max(maxX, pos.x);
    minZ = Math.min(minZ, pos.z); maxZ = Math.max(maxZ, pos.z);
  }
  minX -= pad; maxX += pad;
  minZ -= pad; maxZ += pad;
  const dx = (maxX - minX) / N, dz = (maxZ - minZ) / N;
  const cell = (v, from, d) => Math.max(0, Math.min(N - 1, Math.floor((v - from) / d)));
  const boxes = sources.map(({ pos, reach }) => [cell(pos.x - reach, minX, dx), cell(pos.x + reach, minX, dx), cell(pos.z - reach, minZ, dz), cell(pos.z + reach, minZ, dz)]);
  const texels = new Uint16Array(N * N * 4), shade = track?.center?.length ? lampShades(track, minX, minZ, maxX - minX, maxZ - minZ, fence) : (_x, _z, out) => { out.cut = 1; out.back = 0; };
  const at = { cut: 1, back: 0 }, FULL = LAMP_FULL * LAMP_SCALE;
  for (const src of sources) src.rise ??= lampRise(src, track);
  const fill = (x0, x1, z0, z1) => {
    const W = x1 - x0 + 1, sum = new Float32Array(W * (z1 - z0 + 1) * 5); // light of the race lamps, three for where it comes from, light of the stands
    sources.forEach((src, s) => {
      if (src.level <= 0) return;
      const [a, b, c, d] = boxes[s], flat = Math.hypot(src.normal.x, src.normal.z) || 1, nx = src.normal.x / flat, nz = src.normal.z / flat;
      const r2 = src.reach * src.reach, power = src.level * src.power * LAMP_SCALE * (src.color.r + src.color.g + src.color.b) / 3, up2 = src.rise * src.rise;
      for (let iz = Math.max(c, z0); iz <= Math.min(d, z1); iz++) {
        const oz = minZ + (iz + 0.5) * dz - src.pos.z;
        for (let ix = Math.max(a, x0); ix <= Math.min(b, x1); ix++) {
          const ox = minX + (ix + 0.5) * dx - src.pos.x, h2 = ox * ox + oz * oz;
          if (h2 >= r2) continue;
          const ahead = THREE.MathUtils.smoothstep((ox * nx + oz * nz) / Math.sqrt(h2 + 6), -1.1, 0.45), fall = 1 - h2 / r2;
          const e = power * ahead * fall * fall, o = ((iz - z0) * W + ix - x0) * 5, to = e / Math.sqrt(h2 + up2);
          if (src.own) sum[o + 4] += e;
          else { sum[o] += e; sum[o + 1] -= ox * to; sum[o + 2] -= oz * to; sum[o + 3] += src.rise * to; }
        }
      }
    });
    for (let iz = z0, o = 0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++, o += 5) {
      const top = sum[o], own = sum[o + 4], t = (iz * N + ix) * 4;
      shade(minX + (ix + 0.5) * dx, minZ + (iz + 0.5) * dz, at);
      if (top + own + at.back <= 0) { texels[t] = texels[t + 1] = texels[t + 2] = texels[t + 3] = 0; continue; }
      // The shades cut the race lamps off behind the barriers, not what a stand has under its own roof. Where that is
      // the light, the arrow points down: the shader knows it by that, and gives it its warmer colour
      const cut = at.cut, back = at.back * LAMP_SCALE / LAMP_GAIN, all = top * cut + own + back;
      const even = FULL * (1 - Math.exp(-LAMP_GAIN * top / FULL)) * cut + FULL * (1 - Math.exp(-LAMP_GAIN * own / FULL)) + back * LAMP_GAIN;
      texels[t] = half(even); texels[t + 1] = half(sum[o + 1] * cut / all); texels[t + 2] = half(sum[o + 2] * cut / all); texels[t + 3] = half((sum[o + 3] * cut - own) / all);
    }
  };
  fill(0, N - 1, 0, N - 1);
  // Half floats: fine steps in the dark, no ceiling a pool could hit, and room for the side the light comes from
  const tex = new THREE.DataTexture(texels, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.name = "Lamp light";
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  const relight = (sIdx) => {
    fill(...boxes[sIdx]);
    tex.needsUpdate = true;
  };
  return { tex, minX, minZ, invSpanX: 1 / (maxX - minX), invSpanZ: 1 / (maxZ - minZ), owned: true, relight };
}

/** near, far: pixels of the shadow maps; caster: metres, the smallest part of a car that throws a shadow; probePace: s between two sides of the reflection. */
const LIGHT_STEPS = {
  high: { tier: 0, near: SHADOW_RES, far: SHADOW_FAR_RES, caster: 0, carCaster: 0, probePace: 0 },
  medium: { tier: 1, near: SHADOW_RES, far: 1024, caster: 0.4, carCaster: 0.16, probePace: 0.06 },
  low: { tier: 2, near: 1024, far: 1024, caster: 0.9, carCaster: 0.3, probePace: 0.16 },
};

// Rails, posts and boards that run round the whole lap: on the low step their thin shadows are not worth drawing all of them twice
const THIN_CASTERS = /^(Valley timber|Perimeter |Armco|Stand front|Fence floodlight|Circuit (marker|flagpoles)|Tire barrier|Pit box)/;

const LAMP_MASTS = ["Circuit floodlight masts", "Circuit floodlights", "Fence floodlight poles", "Fence floodlights"];

const _whole = new WeakMap(); // picture data before it was halved, by texture source
function halved(image) {
  const w = image.width >> 1, h = image.height >> 1;
  if (!image.data) {
    const small = document.createElement("canvas"), g = small.getContext("2d");
    small.width = w; small.height = h;
    g.imageSmoothingQuality = "high";
    g.drawImage(image, 0, 0, w, h);
    return small;
  }
  const src = image.data, row = image.width * 4, data = new Uint8Array(w * h * 4);
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++, o++) {
    const i = y * 2 * row + x * 8 + c;
    data[o] = (src[i] + src[i + 4] + src[i + row] + src[i + row + 4] + 2) >> 2;
  }
  return { data, width: w, height: h };
}
/** Generated pictures of 512 and more at half their size, and back again. Screens that are repainted (userData.live) stay whole. */
export function halfTextures(root, on) {
  const seen = new Set();
  let bytes = 0;
  root.traverse((o) => {
    for (const mat of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) for (const t of Object.values(mat)) {
      if (!t?.isTexture || seen.has(t)) continue;
      seen.add(t);
      const whole = _whole.get(t.source), image = whole ?? t.image;
      if (Boolean(whole) !== Boolean(on)) {
        if (on && (!t.generateMipmaps || t.userData.live || t.type !== THREE.UnsignedByteType || t.format !== THREE.RGBAFormat || t.isDataArrayTexture
          || !(image?.width >= 512 && image.height >= 512) || image.width % 2 || image.height % 2 || !(image.data || image.getContext))) continue;
        t.source.data = on ? halved(image) : whole;
        if (on) _whole.set(t.source, image); else _whole.delete(t.source);
        bytes += image.width * image.height * 4;
      } else if (!seen.has(t.source)) continue;
      seen.add(t.source);
      t.dispose();
      t.needsUpdate = true;
    }
  });
  return bytes;
}

/** The sky as the reflections see it. */
const skyMapMaterial = (uniforms) => new THREE.ShaderMaterial({
  uniforms, defines: { BAKE_ENV: 1, STEPS: 7 }, vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, side: THREE.BackSide, depthWrite: false,
});
let skyMapAsked = null; // kept, or the program would go with it
/** The very first picture waits for this program. Asked for before all others it is there in time. */
export function askForSkyMap(renderer, target) {
  if (!target) return;
  const was = renderer.getRenderTarget(), tone = renderer.toneMapping;
  skyMapAsked = new THREE.Mesh(new THREE.BufferGeometry(), skyMapMaterial({}));
  try {
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setRenderTarget(target);
    renderer.compile(skyMapAsked, new THREE.PerspectiveCamera(), new THREE.Scene());
  } catch { /* then the first picture asks for it */
  } finally {
    renderer.setRenderTarget(was);
    renderer.toneMapping = tone;
  }
}

export class Lighting {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.Object3D} car player car group — headlights are parented to it.
   * @param {THREE.Material[]} glowMaterials materials whose emissiveIntensity tracks condition.
   * @param {THREE.WebGLRenderer|null} renderer optional — drives exposure, shadowMap & PMREM IBL.
   * @param {object|null} track optional track, enables the circuit floodlights.
   * @param {object|null} trackMats optional { asphaltMat, grassMat, kerbMat, updateSurface }.
   */
  constructor(scene, car, glowMaterials = [], renderer = null, track = null, trackMats = {}) {
    this.scene = scene;
    this.car = car;
    this.glow = glowMaterials || [];
    this.renderer = renderer;
    this.trackMats = trackMats || {};
    this.surfaceHooks = this.trackMats; // backwards-compat alias

    this.override = null; // null = auto (local clock)
    this.wetness = 0;
    this.headlights = 0; // the cars carry none: the circuit is floodlit
    this.darkness = 0; // 0 by day .. 1 at night
    this.mood = null;
    delete COND[MOOD];
    delete COND[WEATHER];
    this.weather = null;
    this.weatherNext = null;
    this.weatherShare = 0; // how far the weather is on its way from `weather` to `weatherNext`
    this.skyTime = null; // seconds of the session while its weather runs: clouds and lightning go by them, not by the page's clock
    this._weatherStamp = 0;
    this.rain = 0; // 0 none .. 1 cloudburst: how hard it falls, where `wetness` says that the road is wet
    this.rainSun = 0;
    this.wind = { x: 0, z: 0 }; // m/s over the ground
    this.flash = 0; // lightning, 0..1
    this._bolt = {};
    this.storm = null; // the last bolt and its thunder while there is lightning (weather-sound.js), by the seconds of stormTime
    this.stormTime = 0;
    this.conditionKey = "golden"; // the preset, also while the circuit's own light is shown
    this.currentExposure = COND.golden.exposure;
    this.bloomStrength = COND.golden.bloomStrength;
    this.bloomThreshold = COND.golden.bloomThreshold;
    this.gradeLift = new THREE.Vector3(...COND.golden.gradeLift);
    this.gradeGain = new THREE.Vector3(...COND.golden.gradeGain);
    this.gradeSat = COND.golden.gradeSat;

    this._t0 = performance.now();
    this._envCache = new Map();
    this._activeEnvId = -1;
    this._poleLampPos = [];
    this._rowPieces = [];
    knowLamps(null);
    this._poleLights = [];
    this._circuitLightMap = null;
    WORLD_ATMO.uCircuitLightMap.value = getFallbackCircuitLightMap();
    WORLD_ATMO.uCircuitBounds.value.set(0, 0, 0, 0);
    WORLD_ATMO.uNightLampStrength.value = 0.0;
    for (const { tint } of WORLD_ATMO.uGlow.value) tint.set(0, 0, 0);
    this._A = COND.golden;
    this._B = COND.golden;
    this._u = 0;

    if (renderer && renderer.shadowMap) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    // Base elevation for height-aware aerial perspective
    let groundY = 0;
    if (track && Array.isArray(track.center) && track.center.length > 0) {
      let minY = Infinity;
      for (let i = 0; i < track.center.length; i++) {
        const y = track.center[i]?.[1];
        if (Number.isFinite(y) && y < minY) minY = y;
      }
      if (Number.isFinite(minY)) groundY = minY;
    }
    this._groundY = groundY;
    const first = track?.center?.[0];
    this._skyLight = { cover: 0, ice: 0, sun: null, seed: first ? Math.round(first[0] * 7 + first[2] * 13 + track.center.length) : 1 };

    // ---- Dual-cascade key light + light-space texel-snapped shadow rig
    // Cascade 0 (Near ±28m driving / ±7m parked): 2048² universally (avoids 4096² HiDPI/mobile trap)
    this._shadowRes = SHADOW_RES;
    this._shadowHalf = SHADOW_HALF;
    this.hemi = new THREE.HemisphereLight(0xffd0a6, 0x3b312b, 0.66);
    this.sun = new THREE.DirectionalLight(0xffb168, 3.15);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(this._shadowRes, this._shadowRes);
    const sc = this.sun.shadow.camera;
    sc.left = -SHADOW_HALF;
    sc.right = SHADOW_HALF;
    sc.top = SHADOW_HALF;
    sc.bottom = -SHADOW_HALF;
    sc.near = 10;
    sc.far = 360;
    sc.updateProjectionMatrix();
    this.sun.shadow.bias = -0.00007;
    this.sun.shadow.normalBias = 0.015;
    this.sun.shadow.radius = this._softness = 1.6;

    // Cascade 1 (Amortized Far ±125m): tiny non-zero intensity prevents Three.js culling,
    // while patched lights_fragment_begin zeroes directLight.color at UNROLLED_LOOP_INDEX == 1.
    this.sunFar = new THREE.DirectionalLight(0xffffff, 0.001);
    this.sunFar.castShadow = true;
    this.sunFar.shadow.mapSize.set(SHADOW_FAR_RES, SHADOW_FAR_RES);
    const fsc = this.sunFar.shadow.camera;
    fsc.left = -SHADOW_FAR_HALF;
    fsc.right = SHADOW_FAR_HALF;
    fsc.top = SHADOW_FAR_HALF;
    fsc.bottom = -SHADOW_FAR_HALF;
    fsc.near = 10;
    fsc.far = 480;
    fsc.updateProjectionMatrix();
    this.sunFar.shadow.bias = -0.00018;
    this.sunFar.shadow.normalBias = 0.024;
    this.sunFar.shadow.radius = 0.85;
    this.sunFar.shadow.autoUpdate = false;
    this.sunFar.shadow.needsUpdate = true;

    // Keep NUM_DIR_LIGHT_SHADOWS === 2 (zero 3rd-cascade HLSL bloat across ~90 PBR shaders at boot!):
    // Hero cockpit/parked precision is delivered by dynamically tightening Cascade 0 (2048² = 0.68..1.07 cm/texel)
    // while Cascade 1 (sunFar ±125m) seamlessly covers mid-to-far range.
    this.sunHero = null;

    scene.add(
      this.hemi,
      this.sun, this.sun.target,
      this.sunFar, this.sunFar.target,
    );

    // The only spot light: the floodlight the rescue crew brings. Always in the scene, or the programs would be built again
    const work = this.workLamp = new THREE.SpotLight(0xfff5e4, 0, 160, 1.05, 1.0, 1.70);
    work.position.set(0, 8, 0);
    work.target.userData.isLightTarget = true;
    scene.add(work, work.target);
    this._workOn = false;
    this._workT = 0; // seconds since it was switched on
    this._workLast = 0;

    // Tag hero car subtree onto HERO_SHADOW_LAYER (27) without altering default layer 0
    car.traverse((o) => { o.layers.enable(HERO_SHADOW_LAYER); });

    // Scratch math objects (zero per-frame allocations)
    this._c1 = new THREE.Color();
    this._c2 = new THREE.Color();
    this._cFog = new THREE.Color();
    this._dir = new THREE.Vector3(0, 1, 0);
    this._wUp = new THREE.Vector3(0, 1, 0);
    this._lRight = new THREE.Vector3();
    this._lUp = new THREE.Vector3();
    this._snapPos = new THREE.Vector3();
    // Under the lamps the near shadows fall away from them, while the light itself keeps the moon's place for the land
    this._castDir = new THREE.Vector3(0, 1, 0);
    this._lampWay = new THREE.Vector3();
    this._lampFlat = new THREE.Vector2();
    this._lampFlatT = -1;
    this._lampFlatAt = new THREE.Vector3();
    this._caster = { matrixWorld: new THREE.Matrix4(), target: { matrixWorld: new THREE.Matrix4() } };
    const place = this.sun.shadow.updateMatrices.bind(this.sun.shadow);
    this.sun.shadow.updateMatrices = (light) => place(WORLD_ATMO.uLampAim.value > 0 ? this._caster : light);
    this._focus = new THREE.Vector3();
    this._farFocus = new THREE.Vector3();
    this._farSnapPos = new THREE.Vector3();
    this._farEye = new THREE.Vector3(); // the camera of the last picture
    this._lastFarSnap = new THREE.Vector3(Infinity, Infinity, Infinity);
    this._farShadowDir = new THREE.Vector3();
    this._lastFarParked = null;
    this._lastFarCond = null;
    this._lastFarUpdateT = -Infinity;
    this._farInitialized = false;
    this._heroSnapPos = new THREE.Vector3();
    this._heroShadowDir = new THREE.Vector3();
    this._heroInitialized = false;
    this._localShade = 0.0;
    this._lastShadeT = NaN;
    this.localShade = 0.0;
    this._qualityTier = 0;
    this._tierFloor = 0;
    this._probePace = 0;
    this.quality = "high";
    this._farRes = SHADOW_FAR_RES;
    this._externalFastSky = false;
    this._inCtor = true;
    this._wasParked = false;
    this._shadowDir = new THREE.Vector3();
    this._shadowCar = new THREE.Vector3();
    this._shadowPose = new THREE.Quaternion();
    this._shadowView = new THREE.Vector3();
    this._headPos = new THREE.Vector3();
    this._headDir = new THREE.Vector3();
    this._casterGroups = [];
    car.traverse(group => {
      if (group.isGroup) this._casterGroups.push({group, visible:group.visible});
    });

    this._buildSky();
    if (track) this._buildPoles(track);
    this._applyShadowFlags();
    this._drawOnce();
    this._tagProbeLayer();
    batchPanelShadows(renderer, car);

    if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color();
    this.update();
    this._inCtor = false;
    // Bake only the first requested sky, after the saved preset is applied.
    this._initPMREM();
  }

  /** False while the shaders are being prepared: the live reflections would draw with programs that do not exist yet. */
  get paintProbeEnabled() { return !this.holdProbe; }
  set paintProbeEnabled(on) { this.holdProbe = !on; }

  /**
   * Optional FrameBudget quality tier selector (zero shader recompiles, zero allocations):
   *   0 = ultra (full 22-step clouds, 36 Hz PaintProbe, 8m Cascade-1)
   *   1 = high/fastSky (7-step clouds, ~22 Hz PaintProbe, 12m Cascade-1)
   *   2 = performance (7-step clouds, ~12 Hz PaintProbe, 16m Cascade-1, tighter shadow radius)
   */
  setQualityTier(tier = 0) {
    this._askedTier = tier;
    const t = Math.max(tier >= 2 ? 2 : tier >= 1 ? 1 : 0, this._tierFloor);
    this._qualityTier = t;
    if (this.domeUniforms?.uFastSky) {
      this.domeUniforms.uFastSky.value = (this._externalFastSky || t >= 1) ? 1.0 : 0.0;
    }
    if (this.sun?.shadow) {
      this._softness = t >= 2 ? 1.2 : 1.6;
    }
    return t;
  }

  get qualityTier() {
    return this._qualityTier;
  }

  /**
   * The player's choice: 'low' | 'medium' | 'high'. Size of the shadow maps, which small parts throw a shadow, how often the
   * far shadow and the reflections are drawn again. Builds no programs. The frame budget may go lower, never higher.
   */
  setQuality(level) {
    const step = LIGHT_STEPS[level];
    if (!step) return;
    this.quality = level;
    this.clouds.setQuality(level);
    this._tierFloor = step.tier;
    this._probePace = step.probePace;
    for (const [light, size] of [[this.sun, step.near], [this.sunFar, step.far]]) {
      if (light.shadow.mapSize.x === size) continue;
      light.shadow.mapSize.set(size, size);
      light.shadow.map?.dispose();
      light.shadow.map = null;
      light.shadow.needsUpdate = true;
    }
    this._shadowRes = step.near;
    this._farRes = step.far;
    this._farInitialized = false;
    this._casts(this.scene);
    for (const o of this.scene.children) if (o.userData.generated) halfTextures(o, level === "low");
    this.setQualityTier(this._askedTier ?? 0);
  }

  /** Small parts stop throwing shadows on the lower steps. What they did before is kept for the way back. */
  _casts(root) {
    if (root === this.scene) { for (const o of root.children) this._casts(o); return; }
    // The wings, wheels and side pods of a car are small as well, but the eye follows its shadow all the time
    const step = LIGHT_STEPS[this.quality], least = root.userData.generated ? step.caster : step.carCaster;
    root.traverse((o) => {
      if (!o.isMesh || !(o.castShadow || o.userData.castsWhenFine)) return;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      const small = !o.isInstancedMesh && o.geometry.boundingSphere?.radius < least || least > 0.5 && THIN_CASTERS.test(o.name);
      if (small) { o.userData.castsWhenFine = true; o.castShadow = false; }
      else if (o.userData.castsWhenFine) { o.userData.castsWhenFine = false; o.castShadow = true; }
    });
  }

  /** Enable PROBE_LAYER (29) on sky, lights, track & macro ambience so wet reflections and PaintProbe share one fast layer. */
  _tagProbeLayer() {
    if (this.dome) this.dome.layers.enable(PROBE_LAYER);
    for (const child of this.scene.children) {
      if (child.userData?.updateSurface || child.userData?.updateAmbience) enableProbeSubtree(child);
    }
    this.scene.traverse((object) => { if (object.isLight) object.layers.enable(PROBE_LAYER); });
    this.scene.userData.probeLayerReady = true;
  }

  /** Register additional reflective car/wheel/AI-rival groups to receive live PaintProbe IBL. */
  registerProbeReceivers(root) {
    if (!root) return;
    this._drawOnce(root);
    if (this.quality !== "high") this._casts(root);
    this._probe?.collectReceivers(root);
  }

  _initPMREM() {
    if (!this.renderer || typeof THREE.PMREMGenerator !== "function") return;
    if (this.renderer.extensions && !this.renderer.extensions.has("EXT_color_buffer_float") &&
        !this.renderer.extensions.has("EXT_color_buffer_half_float")) return;
    try {
      this._pmrem = new THREE.PMREMGenerator(this.renderer);
      const size = this._pmrem._setSize; // of the sky three.js makes 256 whatever is asked
      this._pmrem._setSize = function (n) { size.call(this, Math.min(n, REFLECTED)); };
      this._envScene = new THREE.Scene();
      const envSphere = new THREE.Mesh(
        new THREE.SphereGeometry(20, 32, 18),
        skyMapMaterial(this.domeUniforms),
      );
      this._envScene.add(envSphere);
      this._pmremBgKeep = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({
          name: "PMREM.Background",
          side: THREE.BackSide,
          depthWrite: false,
          depthTest: false,
        }),
      );
    } catch {
      this._pmrem = null;
    }
  }

  // Context restoration recreates buffers from CPU data, but offscreen
  // textures have lost their pixels. Re-bake them on the next real frame.
  restoreContext() {
    batchPanelShadows(this.renderer, this.car);
    this._probe?.dispose();
    this._probe = null;
    this._probeFailed = false;
    this.scene.environment = null;
    for (const target of this._envCache.values()) target.dispose();
    this._envCache.clear();
    this._autoEnvRT?.dispose();
    this._autoEnvRT = null;
    this._activeEnvId = -1;
    if (this._envScene) {
      this._envScene.traverse((obj) => {
        obj.geometry?.dispose?.();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m?.dispose?.());
        else obj.material?.dispose?.();
      });
      this._envScene = null;
    }
    if (this._pmremBgKeep) {
      this._pmremBgKeep.geometry?.dispose?.();
      this._pmremBgKeep.material?.dispose?.();
      this._pmremBgKeep = null;
    }
    this._pmrem?.dispose();
    this._pmrem = null;
    this._initPMREM();
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    this.sun.shadow.needsUpdate = true;
    this.sunFar.shadow.map?.dispose();
    this.sunFar.shadow.map = null;
    this._farInitialized = false;
    this.sunFar.shadow.needsUpdate = true;
    if (this.sunHero?.shadow) {
      this.sunHero.shadow.map?.dispose();
      this.sunHero.shadow.map = null;
      this._heroInitialized = false;
      this.sunHero.shadow.needsUpdate = true;
    }
    if (WORLD_ATMO.uCloudNoise.value) WORLD_ATMO.uCloudNoise.value.needsUpdate = true;
    this.clouds.dispose();
    if (this._circuitLightMap) this._circuitLightMap.needsUpdate = true;
  }

  /** 6 MB each: the light in use and that of the circuit stay, any other is baked again when somebody wants it. */
  _dropEnvMaps(envId) {
    for (const [id, target] of this._envCache) {
      if (id === envId || id === MOOD_AT || target.texture === this.scene.environment) continue;
      target.dispose();
      this._envCache.delete(id);
    }
  }

  /** Bake (or fetch cached) high-contrast PMREM IBL cubemap for PBR paint, metal & puddles. */
  _syncEnvMap(envId, isAuto) {
    if (!this._pmrem) return;
    if (envId === this._activeEnvId) return;
    this._activeEnvId = envId;
    if (!isAuto && this._envCache.has(envId)) {
      this.scene.environment = this._envCache.get(envId).texture;
      return;
    }
    let rt;
    try {
      rt = oneHeight(this._pmrem.fromScene(this._envScene, 0.013));
    } catch {
      // The sky, key light and hemispheric fill still work if HDR filtering
      // is unavailable. Avoid retrying the expensive probe every frame.
      this._pmrem.dispose();
      this._pmrem = null;
      return;
    }
    if (isAuto) {
      const prevAuto = this._autoEnvRT;
      this._autoEnvRT = rt;
      this.scene.environment = rt.texture;
      prevAuto?.dispose();
    } else {
      this._envCache.set(envId, rt);
      this.scene.environment = rt.texture;
    }
  }

  /**
   * Ask the driver for every program the scene needs without drawing, so that it builds them side by
   * side. Yields after every few new ones: the driver reads them on the thread that also shows the
   * page, which would stand still for seconds otherwise.
   * The casters in the shadow maps have programs of their own.
   * `toScreen`: the scene goes straight to the screen, without post effects, which takes a set of its own.
   * `part`: "first" only what can be seen now, with the car parked; "rest" everything else. Without it everything.
   */
  *queuePrograms(cam, roots = [this.scene], toScreen = false, part = "", batch = 6) {
    const r = this.renderer, scene = this.scene, target = this._envCache?.values().next().value ?? this._autoEnvRT;
    if (!r?.compile || !this._pmrem || !target) return;
    const probe = (this._probe ??= new PaintProbe(scene, this.car, this.dome)), lights = [], pairs = new Map();
    scene.traverseVisible((o) => { if (o.isLight) lights.push(o); });
    const pair = (o, m) => { // what the engine tells two programs of one material apart by
      const g = o.geometry, a = g?.attributes ?? {};
      return [m.uuid, m.side, !!m.map, m.alphaTest, !!o.isInstancedMesh, !!o.instanceColor, !!o.isBatchedMesh, !!o.isSkinnedMesh, !!a.tangent, a.color?.itemSize, a.uv1 ? 1 : 0, g?.morphAttributes?.position?.length].join();
    };
    const collect = (o) => {
      if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite) || !o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        const key = pair(o, m);
        if (pairs.has(key)) continue;
        pairs.set(key, [o, m]);
      }
    };
    if (part === "first") { // in view, or in the picture that the paint reflects
      const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)), layer = new THREE.Layers();
      layer.set(PROBE_LAYER);
      const seen = (o) => o.isMesh && !o.isInstancedMesh && !o.isBatchedMesh && o.frustumCulled && !o.layers.test(layer) && o.geometry && !view.intersectsObject(o) ? null : collect(o);
      for (const root of roots) {
        root.traverseVisible(seen);
        root.traverse((o) => { if (o.material?.userData?.atOnce) collect(o); });
      }
    } else for (const root of roots) root.traverse(collect);
    const ask = (object, material, view, blending = material.blending) => {
      const { material: own, children } = object, blend = material.blending;
      object.material = material; object.children = []; material.blending = blending;
      try { r.compile(object, view, scene); } finally { object.material = own; object.children = children; material.blending = blend; }
    };
    const quietly = (work, onScreen = false) => {
      const tone = r.toneMapping, was = r.getRenderTarget(), worn = probe._appliedTex, fog = scene.fog;
      scene.traverseVisible = (visit) => lights.forEach(visit); // the engine looks for the lights again for every single object
      try {
        r.toneMapping = onScreen ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
        r.setRenderTarget(onScreen ? null : target);
        work();
      } finally {
        delete scene.traverseVisible;
        scene.fog = fog;
        probe.applyTexture(worn);
        r.setRenderTarget(was);
        r.toneMapping = tone;
      }
    };
    // A pass over the casters that asks instead of drawing: only the engine knows which depth material each of them gets
    const casters = () => {
      const shadows = r.shadowMap, draw = r.renderBufferDirect, auto = shadows.autoUpdate, pending = shadows.needsUpdate;
      const suns = [this.sun, this.sunFar].filter(Boolean), asked = new Set(), culled = [], hidden = [];
      quietly(() => {
        try {
          scene.fog = null;
          scene.traverse((o) => { // also what is hidden or outside the light's box at this moment
            if (o.isLight) return;
            if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
            if (!o.visible && part !== "first") { hidden.push(o); o.visible = true; }
          });
          r.renderBufferDirect = (view, _, geometry, material, object) => {
            const key = pair(object, material);
            if (!asked.has(key)) { asked.add(key); ask(object, material, view); }
          };
          shadows.autoUpdate = shadows.needsUpdate = true;
          for (const s of suns) s.shadow.needsUpdate = true;
          shadows.render(suns, scene, cam);
        } catch {
          // Nothing is lost: what was not asked for here is built when it is first drawn
        } finally {
          for (const o of culled) o.frustumCulled = true;
          for (const o of hidden) o.visible = false;
          r.renderBufferDirect = draw;
          shadows.autoUpdate = auto; shadows.needsUpdate = pending;
          for (const s of suns) s.shadow.needsUpdate = true;
        }
      });
    };
    if (part !== "first") probe._makeLive(r, true);
    yield;
    if (part === "rest") { casters(); yield; } // first: whoever arrives while the others are built casts a shadow at once
    for (const onScreen of toScreen ? [false, true] : [false]) {
      const map = Object.assign(new THREE.Texture({ width: 768, height: ONE_HEIGHT }), { mapping: THREE.CubeUVReflectionMapping }), todo = [...pairs.values()];
      for (let k = 0; k < todo.length;) {
        quietly(() => {
          probe.applyTexture(map);
          for (const enough = r.info.programs.length + batch; k < todo.length && r.info.programs.length < enough; k++) ask(todo[k][0], todo[k][1], cam, todo[k][2]);
        }, onScreen);
        yield;
      }
    }
    if (part === "rest") return;
    casters();
    yield;
  }

  /** Keeps the program alive with which three.js paints the background of a reflection map. It would be built and thrown away with each of them. */
  pinBackground() {
    const r = this.renderer, map = this._envCache.values().next().value;
    if (!r?.compile || !this._pmremBgKeep || !map) return;
    const tone = r.toneMapping, was = r.getRenderTarget(), face = r.getActiveCubeFace(), mip = r.getActiveMipmapLevel();
    try {
      r.toneMapping = THREE.NoToneMapping;
      r.setRenderTarget(map);
      r.compile(this._pmremBgKeep, new THREE.PerspectiveCamera(90, 1, 0.1, 100));
    } finally {
      r.toneMapping = tone;
      r.setRenderTarget(was, face, mip);
    }
  }

  _buildSky() {
    this.clouds = new CloudLayer(this.renderer, WORLD_ATMO.uCloudNoise.value);
    this.domeUniforms = {
      cloudNoise: { value: WORLD_ATMO.uCloudNoise.value },
      ...AIR,
      ...this.clouds.uniforms,
      uSkyEyeY: { value: 0 }, uCircuitBounds: WORLD_ATMO.uCircuitBounds,
      uSkyOriginXZ: { value: new THREE.Vector2(0, 0) },
      uProbeEnvBoost: { value: 0.0 },
      poleVis: { value: 0 },
      topColor: { value: new THREE.Color(0x1d428a) },
      horizonColor: { value: new THREE.Color(0xffa65c) },
      bottomColor: { value: new THREE.Color(0x262220) },
      fogColor: { value: new THREE.Color(0xdca06e) },
      glowColor: { value: new THREE.Color(0xffc478) },
      cloudTint: { value: new THREE.Color(0xffcfa0) },
      cloudShadow: { value: new THREE.Color(0x523c4e) },
      glowAmount: { value: 1.05 },
      discVis: { value: 1.0 },
      cloudCover: { value: 0.46 },
      cirrusCover: { value: 0.58 },
      starVis: { value: 0.0 },
      hazeBoost: { value: 0.36 },
      uFastSky: { value: 0.0 },
      uTime: { value: 0.0 },
      sunDir: { value: new THREE.Vector3(0, 0.25, 0.97) },
      uMoon: { value: new THREE.Vector4(0, 1, 0, 0) },
      uBeams: { value: 0.0 },
      uBolt: { value: new THREE.Vector4(1, 0, 0, 1) },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.domeUniforms,
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_R, 48, 24), mat);
    // First of all: the land beyond the circuit is drawn over it before the near world begins (nature-hills.js)
    this.dome.renderOrder = -1002;
    this.dome.frustumCulled = false;
    this.scene.add(this.dome);
    this.scene.userData.apexSky = this.dome;
    this.clouds.prepare();
    this.scene.userData.setFastSky = (fast) => {
      this._externalFastSky = Boolean(fast);
      this.domeUniforms.uFastSky.value = (this._externalFastSky || this._qualityTier >= 1) ? 1.0 : 0.0;
    };

  }

  // Reuse the terrain-checked masts from buildAmbience. Each panel supplies
  // a surface light and a camera-facing halo. Only the two nearest panels
  // need dynamic lights, and all halos share one instanced draw.
  _buildPoles(track) {
    const faces = this.scene.getObjectByName("Circuit floodlights");
    if (!faces?.isInstancedMesh || !faces.count) return;
    this.poleHeadMat = faces.material;
    const small = this.scene.getObjectByName("Fence floodlights");
    const all = faces.count + (small?.count ?? 0);
    faces.geometry.computeBoundingSphere();
    const center = faces.geometry.boundingSphere.center;
    const panelNormal = new THREE.Vector3().fromBufferAttribute(faces.geometry.getAttribute("normal"), 0);
    const m = new THREE.Matrix4();
    faces.updateWorldMatrix(true, false);
    const mat = new THREE.ShaderMaterial({
      uniforms: { strength: { value:0 }, moist: { value:0 }, mirrored: { value:0 }, sharp: WORLD_ATMO.uLampSharp, every: { value: small?.userData.lampKit?.every ?? 30 }, panelNormal: { value:panelNormal } },
      vertexShader: /* glsl */ `
        uniform vec3 panelNormal;
        uniform float moist;
        uniform float mirrored; // 1 in the picture the wet road mirrors
        uniform float sharp; // 1 on the high step
        uniform float every; // metres from one small lamp to the next
        varying vec2 vUV;
        varying vec3 vLamp;
        varying vec2 vRoom; // how much of its halo and of its bead a lamp has room for beside its neighbours
        varying vec4 vShine; // glare of the panel itself, light in the air round it, how much larger than life it is drawn, and its star
        varying float vBead;
        varying float vHaze; // damp air round a small lamp
        void main() {
          vec4 p = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);
          vUV = uv * 2.0 - 1.0;
          // The billboard faces the eye but the fixture does not. Dim
          // across the side and hide the glare behind its steel housing.
          vec3 normalEye = normalize(mat3(modelViewMatrix * instanceMatrix) * panelNormal);
          float facing = dot(normalEye, normalize(-p.xyz));
          vLamp = instanceColor * (1.0 - smoothstep(180., 600., -p.z));
          // Whoever looks into the lamp is dazzled, whoever sees it from the side only sees the air shine
          float look = max(facing, 0.0);
          // A lens draws its star as large for a far lamp as for a near one: far away the sheet grows with the distance
          // (as large for this lens: a long one brings the lamp nearer and its star with it)
          float size = length(instanceMatrix[0].xyz), wide = max(1.0, -p.z * 0.0056 / (sqrt(size) * projectionMatrix[1][1]));
          // a lamp that looks down at the road still shows a lens its face from far along it
          vShine = vec4(look * look * look * 1.15, smoothstep(-.12, .55, facing) * (.30 + .70 * look), wide, smoothstep(.04, .5, facing));
          // The small open lamps of a truss or a fence burn white from every side but straight behind: a string of beads.
          // The bead is drawn just in front of its housing
          float small = 1.0 - smoothstep(.3, .7, size);
          // Each is aimed at its own piece of road: a degree or two apart, so that neighbours shine nearly alike
          vec3 aim = normalize(mat3(modelViewMatrix) * (normalize(mat3(instanceMatrix) * panelNormal) + instanceMatrix[0].xyz / size * (fract(dot(instanceMatrix[3].xz, vec2(.618, .414))) - .5) * .08));
          float into = max(dot(aim, normalize(-p.xyz)), 0.);
          vBead = small * smoothstep(-.3, .06, facing) * (.36 + 1.8 * into * into);
          // One lamp keeps its light to itself: where a long lens or a look along the row brings them close, each halo and
          // each bead takes the half way to the next one at most, or the string becomes a glowing tube
          vec4 q = modelViewMatrix * (instanceMatrix * vec4(0.,0.,0.,1.) + vec4(instanceMatrix[0].xyz * (every / size), 0.));
          float room = q.z < -1. ? length(q.xy / q.z - p.xy / p.z) * -p.z * .5 / (8. * size * wide) : 1.;
          vRoom = mix(vec2(1.), clamp(vec2(room / .42, room / .13), vec2(.06, .15), vec2(1.)), small);
          vShine.w = mix(vShine.w, 1.5 * smoothstep(.55, .9, into) * sqrt(vRoom.x), small);
          vShine.y = max(vShine.y, .10); // from behind only the air round the housing shines
          // In the rain and under low cloud the air glows wide and dim round every small lamp: a string of them is a band of light
          vBead *= vRoom.y;
          // where the row runs away from a long lens its lamps stand before each other
          vHaze = small * moist;
          float spread = 1. + 1.6 * vHaze * sharp * smoothstep(8., 30., -p.z);
          vShine.z *= spread;
          p.xyz *= 1.0 - small * min(.6 / max(-p.z, 1.), .3);
          p.xy += position.xy * (size * wide * spread);
          gl_Position = small * mirrored > .5 ? vec4(2., 2., 2., 1.) : projectionMatrix * p; // the wet road draws the small lamps itself: in its mirror picture each would be one more loose spot
        }`,
      fragmentShader: /* glsl */ `
        uniform float strength;
        uniform float moist;
        varying vec2 vUV;
        varying vec3 vLamp;
        varying vec4 vShine;
        varying vec2 vRoom;
        varying float vBead;
        varying float vHaze;
        // as thin as a ray is, but never thinner than a pixel can show without flicker
        float ray(vec2 q, float thin) { return exp(-abs(q.y) / thin) * exp(-abs(q.x) * 4.2) * (.006 / thin); }
        void main() {
          vec2 real = vUV * vShine.z; // in the lamp's own size
          // The lit air hangs below the lamp, where its light goes: wide and soft in damp air, next to nothing in clear air
          vec2 hang = real * mix(vec2(1.0, real.y > 0. ? 1.45 : 1.02), vec2(1.02), step(.01, vBead)) / vRoom.x;
          // and damp air shines round a lamp whichever way that looks
          float far = max(0., 1. - length(hang)), air = far * far * far * (.35 + .65 * far) * .15 * (vShine.y + .5 * moist) * (.45 + 1.9 * moist) * mix(vRoom.x, 1., .12 * moist);
          // The lamp itself: small and hard when the air is clear
          float core = exp(-dot(real,real) * mix(130., 52., moist)) * .8 * vShine.x;
          // A bead is as large as the lamp is, or as small as a picture can hold without flicker, and has an edge
          float bead = dot(vUV, vUV) / pow(max(min(.075, .09 * vRoom.y) / vShine.z, 1.3 * fwidth(vUV.x)), 2.); // never wider than its place beside the next one
          core += (exp(-bead * bead) * 9. + exp(-bead * .16) * .22) * vBead;
          float damp = max(0., 1. - length(vUV));
          air += damp * damp * damp * .055 * vHaze * mix(.15, 1., vRoom.x);
          // The star a lens makes of a lamp it looks into: four long rays and four short ones, lost in haze. Below the
          // lamp of a far mast they are cut short, where the road and its braking points are
          vec2 turned = vec2(vUV.x * .966 - vUV.y * .259, vUV.x * .259 + vUV.y * .966), cross = vec2(turned.x + turned.y, turned.x - turned.y) * 1.3;
          float thin = max(.006, 1.4 * fwidth(vUV.x));
          float star = ray(turned, thin) + ray(turned.yx, thin) + .35 * (ray(cross, thin) + ray(cross.yx, thin));
          star *= .3 * vShine.w * (1. - .75 * moist) * (1. - smoothstep(.55, 1., length(vUV)));
          star *= 1. - (1. - 1. / vShine.z) * (1. - smoothstep(-.45, -.08, vUV.y));
          gl_FragColor = vec4(vLamp * strength * (air + core + star),1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      fog:false, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
    });
    const halos = new THREE.InstancedMesh(new THREE.PlaneGeometry(16,16), mat, all);
    halos.name = "Floodlight glow";
    halos.layers.enable(REFLECT_CAR_LAYER);
    halos.onBeforeRender = (_renderer, scene) => {
      const now = scene?.userData?.apexWaterPass ? 1 : 0;
      if (mat.uniforms.mirrored.value !== now) { mat.uniforms.mirrored.value = now; mat.uniformsNeedUpdate = true; }
    };

    // Single InstancedMesh of downward Gaussian volumetric stadium floodlight beams with
    // soft atmospheric scatter. Permanently visible = true so boot prewarm compiles once
    // and night/day transitions modulate opacity only.
    const coneGeo = new THREE.CylinderGeometry(0.35, 7.2, 22.0, 20, 1, true);
    coneGeo.translate(0, -11.0, 0);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      fog: false,
    });
    coneMat.customProgramCacheKey = () => "ApexFloodlightCone2026_v1";
    coneMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
          varying vec3 vConeN;
          varying vec3 vConeV;
          varying float vConeH;
          varying float vConeDist;`)
        .replace("#include <project_vertex>", `#include <project_vertex>
          vec3 coneObjN = normal;
          #ifdef USE_INSTANCING
            coneObjN = mat3(instanceMatrix) * coneObjN;
          #endif
          vConeN = normalize(mat3(modelViewMatrix) * coneObjN);
          vConeV = -mvPosition.xyz;
          vConeH = uv.y;
          vConeDist = -mvPosition.z;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec3 vConeN;
          varying vec3 vConeV;
          varying float vConeH;
          varying float vConeDist;`)
        .replace("#include <opaque_fragment>", `
          float coneNdv = abs(dot(normalize(vConeN), normalize(vConeV)));
          float coneEdge = pow(max(0.0, coneNdv), 3.6);
          float coneFall = (1.0 - vConeH) * 7.0; // light thins out with the square of the way
          float coneLen = pow(clamp(vConeH, 0.0, 1.0), 2.5) * (1.0 - smoothstep(0.93, 1.0, vConeH)) / (1.0 + coneFall * coneFall);
          float coneFar = 1.0 - smoothstep(180.0, 560.0, vConeDist);
          diffuseColor.a *= coneEdge * coneLen * coneFar;
          #include <opaque_fragment>`);
    };
    const floodCones = new THREE.InstancedMesh(coneGeo, coneMat, faces.count);
    floodCones.name = "Floodlight cones";
    floodCones.visible = true;

    const coneDown = new THREE.Vector3(0, -1, 0);
    const beamDir = new THREE.Vector3();
    const coneQuat = new THREE.Quaternion();
    const coneScale = new THREE.Vector3(1, 1, 1);
    const coneM = new THREE.Matrix4();

    for (let i = 0; i < faces.count; ++i) {
      faces.getMatrixAt(i,m);
      m.premultiply(faces.matrixWorld);
      const pos = center.clone().applyMatrix4(m), high = Math.max(1, (pos.y - m.elements[13]) / 16.5); // the beam of a high mast is as much longer
      const color = new THREE.Color(i % 2 ? 0xf5f8ff : 0xfffaf2); // one white, with the small differences of age
      // Set the source just in front of the panel, clear of its housing.
      const normal = panelNormal.clone().transformDirection(m);
      pos.addScaledVector(normal, .38);
      this._poleLampPos.push({pos, color, normal, distance:Infinity, level:1, down:false, lamp:1, ...mastKit(high * 16.5), near:1, slot:i, set:0, shine:1, wetShine:2.4, size:1}); // from higher up a lamp reaches further
      const own = 0.72 + 0.56 * ((i * 0.618034) % 1); // no two lamps are equally clean
      halos.setMatrixAt(i, m.setPosition(pos));
      halos.setColorAt(i, _haloTint.copy(color).multiplyScalar(own));

      beamDir.copy(normal).addScaledVector(coneDown, 0.85).normalize();
      coneQuat.setFromUnitVectors(coneDown, beamDir);
      coneM.compose(pos, coneQuat, coneScale.setScalar(high));
      floodCones.setMatrixAt(i, coneM);
      floodCones.setColorAt(i, color);
    }
    // The small lamps on the fence between the masts, and light for the few places where no post was free for one
    if (small) {
      small.updateWorldMatrix(true, false);
      small.geometry.computeBoundingSphere();
      const face = new THREE.Vector3().fromBufferAttribute(small.geometry.getAttribute("normal"), 0), color = new THREE.Color(0xfbfcff);
      // The lamps of a truss hang close together and are each a small part of the light (lamp-truss.js)
      const kit = small.userData.lampKit ?? { ...FENCE_KIT, near: 0.32, glow: 0.46, shine: 0.55, size: 0.12 };
      for (let i = 0; i < small.count; i++) {
        small.getMatrixAt(i, m);
        m.premultiply(small.matrixWorld);
        const pos = small.geometry.boundingSphere.center.clone().applyMatrix4(m), normal = face.clone().transformDirection(m);
        pos.addScaledVector(normal, 0.1);
        const lone = small.userData.lone?.[i]; // on a pole of its own, where the row leaves a dark place: a lamp like those on a fence
        this._poleLampPos.push({ pos, color, normal, distance: Infinity, level: 1, down: false, lamp: 1, reach: small.userData.reach?.[i] ?? kit.reach, power: small.userData.power?.[i] ?? kit.power, near: lone ? 0.32 : kit.near, slot: i, set: 1, shine: lone ? 0.55 : kit.shine, size: lone ? 0.12 : kit.size, wetShine: lone ? 0.55 : kit.wetShine ?? kit.shine, shineTo: lone ? 0 : kit.shineTo ?? 0, row: Boolean(small.userData.ends) && !lone });
        halos.setMatrixAt(faces.count + i, m.scale(coneScale.setScalar(kit.glow)).setPosition(pos));
        halos.setColorAt(faces.count + i, _haloTint.copy(color).multiplyScalar(0.6 + 0.5 * ((i * 0.618034) % 1)));
      }
      if (small.userData.ends) this._rowPieces = rowPieces(this._poleLampPos.slice(-small.count), small.userData.ends);
      for (const g of small.userData.gaps ?? []) {
        this._poleLampPos.push({ pos: new THREE.Vector3(g.x, g.y + 9, g.z), color, normal: new THREE.Vector3(g.tx, -0.5, g.tz).normalize(), distance: Infinity, level: 1, down: false, lamp: 1, ...FENCE_KIT, near: 0, slot: -1, set: -1 });
      }
    }
    halos.instanceMatrix.needsUpdate = true;
    if (halos.instanceColor) halos.instanceColor.needsUpdate = true;
    halos.computeBoundingSphere();
    floodCones.instanceMatrix.needsUpdate = true;
    if (floodCones.instanceColor) floodCones.instanceColor.needsUpdate = true;
    floodCones.computeBoundingSphere();

    // The strips under the roof of the pits shine on the lane, the crews and the shutters. Nothing knocks them down: they only stand in the map
    const strips = [], roof = this.scene.getObjectByName("Pit overhead LED diffusers");
    if (roof?.userData.strips) {
      roof.updateWorldMatrix(true, false);
      const color = new THREE.Color(0xf4f8ff), normal = new THREE.Vector3(0, 0, -1).transformDirection(roof.matrixWorld);
      for (const at of roof.userData.strips) strips.push({ pos: new THREE.Vector3(...at).applyMatrix4(roof.matrixWorld), color, normal, level: 1, reach: STRIP_REACH, power: STRIP_POWER });
    }
    // The stands and banks have lamps of their own, soft and all round: a night race is watched by people who can be seen.
    // Theirs is an older, warmer light than the race lamps', and the shades of those do not cut it off (`own`)
    const glows = [];
    for (const j of (this.scene.children.find((o) => o.userData.layout)?.userData.layout.raceDaySites?.jumbotrons ?? []).slice(0, GLOWS)) {
      glows.push({ x: j.pos[0], y: j.pos[1] + 5, z: j.pos[2], reach: 32, tint: SCREEN_GLOW, power: 2.6 });
    }
    for (const venue of this.scene.getObjectByName("Spectators")?.children ?? []) {
      const a = venue.userData.records, cells = new Map();
      if (!a?.length || /^Rail/.test(venue.name)) continue;
      for (let o = 0; o < a.length; o += 20) {
        const key = `${Math.round(a[o] / 13)},${Math.round(a[o + 2] / 13)}`, c = cells.get(key) ?? { x: 0, y: 0, z: 0, n: 0 };
        c.x += a[o]; c.y += a[o + 1]; c.z += a[o + 2]; c.n++;
        cells.set(key, c);
      }
      for (const { x, y, z, n } of cells.values()) if (n >= 12) strips.push({ pos: new THREE.Vector3(x / n, y / n + 7, z / n), color: STAND_LIGHT, normal: NO_SIDE, level: 1, reach: STAND_REACH, power: STAND_POWER, own: true });
    }
    // The street lamps of a town light the people who stand below them (ground and walls have a map of their own for it, street-city.js)
    for (const l of this.scene.children.find((o) => o.userData.layout)?.userData.layout.city?.lamps ?? []) {
      if (!track?.center?.some((c) => Math.abs(c[0] - l.x) < 26 && Math.abs(c[2] - l.z) < 26)) continue; // those by the circuit
      strips.push({ pos: new THREE.Vector3(l.x + l.nx * 0.7, 0, l.z + l.nz * 0.7), color: STAND_LIGHT, normal: NO_SIDE, level: 1, reach: 12, power: 0.5, own: true });
    }
    WORLD_ATMO.uGlow.value.forEach(({ at, tint }, i) => {
      const g = glows[i];
      at.set(g?.x ?? 0, g?.y ?? -999, g?.z ?? 0, g?.reach ?? 1);
      tint.fromArray(g ? g.tint : [0, 0, 0]).multiplyScalar(g?.power ?? 0);
    });
    knowLamps(this._poleLampPos);
    const bakedMap = bakeCircuitLightMap(this._poleLampPos.concat(strips), track, faces.userData.fence);
    this._relightMap = bakedMap.relight ?? null;
    // Every lamp has its own brightness (1 lit, 0 dead) on the panels: a falling mast flickers and dies there
    this._lampSets = [faces, small].map((mesh) => {
      const attr = mesh?.geometry.getAttribute("aLamp");
      return attr ? { attr, version: attr.version } : null;
    });
    if (this._circuitLightMap && this._circuitLightMap !== bakedMap.tex) this._circuitLightMap.dispose();
    this._circuitLightMap = bakedMap.owned ? bakedMap.tex : null;
    WORLD_ATMO.uCircuitLightMap.value = bakedMap.tex;
    WORLD_ATMO.uCircuitBounds.value.set(bakedMap.minX, bakedMap.minZ, bakedMap.invSpanX, bakedMap.invSpanZ);
    this.halos = halos;
    this.floodCones = floodCones;
    this.scene.add(halos, floodCones);
    for (let k = 0; k < Math.min(2, faces.count); k++) {
      const lamp = new THREE.PointLight(0xffffff, 0, 34, 2.05);
      this.scene.add(lamp);
      this._poleLights.push(lamp);
    }
  }

  /**
   * Switch the light of one floodlight mast off (down) or on again: its pool on the road, the grass and everything
   * beside it, and its share of the two moving lamps. `index` = the mast's place in "Circuit floodlights", which is
   * `variant` of its "floodlight" item and `site` in what breakObject returns. No light and no material is added or
   * taken away. Masts whose lamp dies on the panel itself (aLamp) are followed without a call.
   */
  setMastDown(index, down = true) {
    const source = this._poleLampPos[index];
    if (!source || source.down === !!down) return false;
    source.down = !!down;
    this._setLampLevel(index);
    return true;
  }

  _setLampLevel(index) {
    const source = this._poleLampPos[index], level = source.down ? 0 : source.lamp;
    if (level === source.level) return;
    source.level = level;
    this._relightMap?.(index);
  }

  _followLamps() {
    for (let k = 0; k < 2; k++) {
      const set = this._lampSets?.[k];
      if (!set || set.attr.version === set.version) continue;
      set.version = set.attr.version;
      for (let i = 0; i < this._poleLampPos.length; i++) {
        const source = this._poleLampPos[i];
        if (source.set !== k) continue;
        const v = THREE.MathUtils.clamp(Math.round(set.attr.getX(source.slot) * 8) / 8, 0, 1);
        if (v === source.lamp) continue;
        source.lamp = v;
        this._setLampLevel(i);
      }
    }
  }

  /**
   * The six lamps that lie on the road as a sheen, and as streaks when it is wet, round the place a little beyond the car as the camera sees it. Each
   * comes and goes with a strength of nothing: the seventh is taken off all of them.
   */
  _lampGlints(p, cam, brightness) {
    const out = WORLD_ATMO.uLampGlint.value, top = this._glintTop ??= new Float32Array(7), who = this._glintWho ??= new Array(7).fill(null);
    top.fill(0); who.fill(null);
    const row = WORLD_ATMO.uLampRow.value;
    for (let k = 0; k < ROW_PIECES; k++) row[2 * k].w = 0;
    if (cam) WORLD_ATMO.uLampLens.value = THREE.MathUtils.clamp(2 / cam.projectionMatrix.elements[5], 0.12, 1);
    // A lamp that burns by day in the rain is no more than a speck beside the grey sky: water and lacquer show the sky then
    const dark = brightness * THREE.MathUtils.smoothstep(WORLD_ATMO.uNightDarken.value, 0.1, 0.7);
    if (brightness > 0.02 && this._qualityTier < 2) {
      let fx = p.x, fz = p.z, rx = fx, rz = fz; // the place for single lamps, and the one for the row
      if (cam) {
        let x = p.x - cam.position.x, z = p.z - cam.position.z, far = Math.hypot(x, z);
        const e = cam.matrixWorld.elements, ahead = Math.hypot(e[8], e[10]) || 1;
        // A camera that watches somebody else: the road it looks at, not the one round the player's car
        if (far > 45 && -(x * e[8] + z * e[10]) < 0.9 * far * ahead) { fx = cam.position.x; fz = cam.position.z; far = 0; }
        if (far < 3) { x = -e[8]; z = -e[10]; far = ahead; }
        fx += x / far * 22; fz += z / far * 22;
        // What lies on the road between a far camera and the car comes from the lamps between them
        const on = Math.min(far + 22, 80);
        rx = cam.position.x + x / far * on; rz = cam.position.z + z / far * on;
      }
      const pieces = this._rowPieces ?? [];
      if (pieces.length) {
        // the nearest pieces, each with a strength that has run out before another takes its place
        const nearest = this._rowNear ??= [];
        nearest.length = 0;
        // The road shows a lamp straight below where the camera sees it, so those in its view come first, and a long lens sees them further away
        const e = cam?.matrixWorld.elements, fl = e ? Math.hypot(e[8], e[10]) || 1 : 1, ax = e ? -e[8] / fl : 0, az = e ? -e[10] / fl : 0;
        const wide = cam ? Math.atan(1 / cam.projectionMatrix.elements[0]) : Math.PI, reach = ROW_FAR / Math.sqrt(cam ? WORLD_ATMO.uLampLens.value : 1);
        for (const q of pieces) {
          q.d = Math.hypot(q.x - rx, q.z - rz);
          if (q.d > reach) continue;
          if (cam) {
            const x = q.x - cam.position.x, z = q.z - cam.position.z, off = Math.acos(THREE.MathUtils.clamp((x * ax + z * az) / (Math.hypot(x, z) || 1), -1, 1)) - wide;
            q.d *= 1 + 1.4 * THREE.MathUtils.smoothstep(off, 0.1, 0.7);
            if (q.d > reach) continue;
          }
          let k = nearest.length;
          while (k > 0 && nearest[k - 1].d > q.d) k--;
          if (k > ROW_PIECES) continue;
          nearest.splice(k, 0, q);
          if (nearest.length > ROW_PIECES + 1) nearest.length = ROW_PIECES + 1;
        }
        const last = nearest[ROW_PIECES]?.d ?? reach;
        for (let k = 0; k < Math.min(ROW_PIECES, nearest.length); k++) {
          const q = nearest[k], lit = (q.a.level + q.b.level) / 2;
          row[2 * k].set(q.a.pos.x, q.a.pos.y, q.a.pos.z, dark * lit * (1 - THREE.MathUtils.smoothstep(q.d, last * 0.72, last)));
          row[2 * k + 1].set(q.b.pos.x, q.b.pos.y, q.b.pos.z, q.n + (q.last ? 0.5 : 0));
        }
      }
      for (const s of this._poleLampPos) {
        if (s.level <= 0 || s.set < 0) continue;
        const d = Math.hypot(s.pos.x - fx, s.pos.z - fz);
        if (d > 150) continue;
        // the lamps of a truss hang so close that only the nearest few can lie on the road as streaks of their own
        const w = s.level * (s.wetShine !== undefined ? s.shine + (s.wetShine - s.shine) * this.wetness * (s.wetShine > s.shine ? dark : 1) : s.shine) * (1 - THREE.MathUtils.smoothstep(d, s.set === 1 && s.shineTo ? 2 : 55, s.set === 1 && s.shineTo ? s.shineTo : 150));
        let k = 7;
        while (k > 0 && w > top[k - 1]) k--;
        if (k > 6) continue;
        for (let j = 6; j > k; j--) { top[j] = top[j - 1]; who[j] = who[j - 1]; }
        top[k] = w; who[k] = s;
      }
    }
    for (let k = 0; k < 6; k++) {
      if (who[k]) WORLD_ATMO.uLampGlintLook.value[k].set(who[k].color.r, who[k].color.g, who[k].color.b, who[k].size);
      if (who[k]) out[k].set(who[k].pos.x, who[k].pos.y, who[k].pos.z, brightness * (top[k] - top[6]));
      else out[k].w = 0;
    }
  }

  _lightPoles(p, brightness, cam = null) {
    if (!this.halos) return;
    this._lampGlints(p, cam, brightness);
    this._followLamps();
    this.poleHeadMat.emissiveIntensity = brightness * 12; // burns out wherever the camera sees into it
    this.halos.material.uniforms.strength.value = brightness;
    // Damp air: rain, or the haze of a warm night
    this.halos.material.uniforms.moist.value = THREE.MathUtils.clamp(0.8 * this.wetness + 1.5 * Math.max(0, WORLD_ATMO.uHazeBoost.value - 0.3), 0, 1);
    this.halos.visible = brightness > .02;
    if (this.floodCones) this.floodCones.material.opacity = brightness * (0.02 + 0.135 * this.wetness); // clear air shows next to no beam, and never one that ends halfway down
    // Keep all pooled PointLights permanently visible (constant NUM_POINT_LIGHTS
    // prevents WebGL shader recompiles when cycling conditions); modulate intensity only.
    if (!this.halos.visible) {
      for (const lamp of this._poleLights) lamp.intensity = 0;
      WORLD_ATMO.uNearestPoleInt.value = 0;
      for (const glow of WORLD_ATMO.uPoleGlow.value) glow.w = 0;
      return;
    }

    let first, second, third;
    for (const source of this._poleLampPos) {
      if (source.level <= 0 || source.near <= 0) continue;
      source.distance = source.pos.distanceTo(p);
      if (!first || source.distance < first.distance) {
        third = second; second = first; first = source;
      } else if (!second || source.distance < second.distance) {
        third = second; second = source;
      } else if (!third || source.distance < third.distance) {
        third = source;
      }
    }
    if (first) {
      WORLD_ATMO.uNearestPolePos.value.copy(first.pos);
      WORLD_ATMO.uNearestPoleColor.value.copy(first.color);
      WORLD_ATMO.uNearestPoleInt.value = brightness * first.level * (0.45 + 0.55 * first.near) * (1.0 - THREE.MathUtils.smoothstep(first.distance, 18, 48));

    } else {
      WORLD_ATMO.uNearestPoleInt.value = 0;
    }
    // Fade before swapping a light slot between adjacent roads at hairpins.
    for (let i = 0; i < this._poleLights.length; ++i) {
      const lamp = this._poleLights[i], source = i === 0 ? first : second;
      const glow = WORLD_ATMO.uPoleGlow.value[i];
      if (!source) { lamp.intensity = 0; glow.w = 0; continue; }
      lamp.position.copy(source.pos);
      lamp.color.copy(source.color);
      const d = source.distance;
      const range = 1 - THREE.MathUtils.smoothstep(d, 14, 30);
      const swap = third ? THREE.MathUtils.smoothstep(third.distance - d, 0, 12) : 1;
      // The third lamp takes the place of the second only where both give nothing: the haze never jumps
      glow.set(source.pos.x, source.pos.y, source.pos.z, brightness * source.level * (0.45 + 0.55 * source.near) * (1 - THREE.MathUtils.smoothstep(d, 18, 48)) * swap);
      lamp.intensity = 175 * source.near * source.level * brightness * (1.0 - 0.35 * this.wetness) * range * swap;
    }
  }

  /**
   * three.js draws every see-through two-sided mesh twice, back faces first, and looks its program up again both times.
   * Painted lines, verges, fences, shadows on the ground and panes gain nothing from that.
   */
  _drawOnce(root = this.scene) {
    root.traverse((o) => {
      for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
        if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
      }
    });
  }

  _applyShadowFlags() {
    const lit = (m) => m && (m.isMeshLambertMaterial || m.isMeshStandardMaterial ||
      m.isMeshPhongMaterial || m.isMeshPhysicalMaterial);
    this.scene.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!lit(m) || m.transparent) return;
      o.receiveShadow = true;
      // Instanced mesh bounds describe a stand or a whole fence, while
      // geometry bounds describe just one tree or one post. Honour the
      // deliberate opt-out for scenery outside the shadow receiver area.
      if (o.userData.skipShadowCast) {
        o.castShadow = false;
        return;
      }
      const g = o.geometry;
      if (g) {
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (g.boundingSphere && g.boundingSphere.radius < 55) o.castShadow = true;
      }
    });
  }

  // A still scene can reuse the same depth map as the sky drifts, the
  // dash refreshes and the exposure changes. Compare the unsnapped car
  // pose too: a short replay seek can stay inside one light-space texel.
  _scheduleShadows(idle, view) {
    const shadow = this.sun.shadow;
    if (!idle) {
      shadow.autoUpdate = true;
      return;
    }
    // Steering and camera options can hide the helmet or virtual wheel.
    // While dents settle Crumple re-skins all panels together.
    let changed = false;
    for (const entry of this._casterGroups) {
      if (entry.group.visible !== entry.visible) {
        changed = true;
        entry.visible = entry.group.visible;
      }
    }
    const version = this.car.userData.bodyMeshes?.[0]?.geometry.attributes.position.version;
    if (changed || version !== this._shadowVersion || shadow.autoUpdate || !shadow.map ||
        this._shadowHalf !== this._lastShadowHalf ||
        // By night the lamps' side still settles for a moment after the car has stopped
        this._shadowDir.distanceToSquared(this._castDir) > 1e-9 || !this._shadowView.equals(view) ||
        !this._shadowCar.equals(this.car.position) || !this._shadowPose.equals(this.car.quaternion)) {
      shadow.needsUpdate = true;
      this._shadowVersion = version;
      this._lastShadowHalf = this._shadowHalf;
      this._shadowDir.copy(this._castDir);
      this._shadowView.copy(view);
      this._shadowCar.copy(this.car.position);
      this._shadowPose.copy(this.car.quaternion);
    }
    shadow.autoUpdate = false;
  }

  _syncPaintProbe(parked, envId, idle = false, timeSec = Infinity, deferFilter = false) {
    if (this.holdProbe) return;
    if (!this._pmrem || this._probeFailed) {
      this._probe?.apply(false);
      return;
    }
    try {
      if (parked) {
        this._wasParked = true;
        this._probe ??= new PaintProbe(this.scene, this.car, this.dome);
        this._probe.capture(this.renderer, this.scene, this.sun, this.sunFar, this._pmrem, this.car.position, envId);
        this._probe.apply(true);
        return;
      }
      if (this._wasParked) {
        this._wasParked = false;
        this._probe?.resetLive();
        if (!this._probe?.liveFiltered) this._probe?.apply(false);
      }
      if (!this.renderer || typeof this.renderer.render !== "function") {
        this._probe?.apply(false);
        return;
      }
      this._probe ??= new PaintProbe(this.scene, this.car, this.dome);
      const paceInterval = Math.max(this._probePace, this._qualityTier >= 2 ? 0.083 : (this._qualityTier === 1 ? 0.045 : 0.028));
      this._probe.stepLive(this.renderer, this.scene, this.sun, this.sunFar, this._pmrem, this.car.position, envId, idle, timeSec, deferFilter, paceInterval);
    } catch {
      // Keep the sky IBL if the GPU cannot allocate a half-float cubemap.
      this._probe?.dispose();
      this._probe = null;
      this._probeFailed = true;
    }
  }

  /**
   * Take the light of this circuit, what moodFor() returns, as the preset "today": lighting.override = "today" shows
   * it. Call it before the loading screen prepares the skies, or the first look at it costs a few pictures.
   */
  setMood(mood) {
    const base = COND[mood?.base];
    if (!base) return;
    const same = this.mood?.key === mood.key && this.mood.az === mood.az && this.mood.el === mood.el;
    this.mood = mood;
    COND[MOOD] = { ...base, ...mood.light, el: mood.el, az: mood.az };
    LABELS[MOOD] = mood.name.toLowerCase();
    if (same) return;
    this._envCache.get(MOOD_AT)?.dispose?.();
    this._envCache.delete(MOOD_AT);
    if (this._activeEnvId === MOOD_AT) this._activeEnvId = -1;
  }

  /**
   * The look of the session's weather (lookOf() of weather-state.js) becomes the light "weather"; show it with
   * override = "weather". While the weather runs, call it on a slow beat with the look of the beat's begin and, as
   * `next`, that of its end; weatherShare (0..1) says every frame how far the beat is gone. `bake` draws the map of
   * reflections again: it costs a frame's worth, so not on every beat. Nothing takes the weather away.
   */
  setWeather(look, name = "", next = null, bake = true) {
    this.weather = look;
    this.weatherNext = next;
    this.weatherShare = 0;
    if (!look) { delete COND[WEATHER]; return; }
    COND[WEATHER] = look;
    LABELS[WEATHER] = name.toLowerCase();
    if (bake) this._weatherStamp++;
  }

  /** L key: one light after the other, the local clock and the circuit's own among them. */
  cycle() {
    do this.override = ORDER[(ORDER.indexOf(this.override) + 1) % ORDER.length];
    while (this.override && !COND[this.override]);
    this.update();
    return this.override ? LABELS[this.override] : "auto (local clock)";
  }

  hour() {
    const now = performance.now();
    if (this._hourVal !== undefined && now - this._hourMs < 1000) return this._hourVal;
    const d = new Date();
    this._hourMs = now;
    this._hourVal = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
    return this._hourVal;
  }

  _f(k) {
    return this._A[k] + (this._B[k] - this._A[k]) * this._u;
  }

  /** Like _f, for a value that only some lights have. */
  _some(k) {
    const a = this._A[k] ?? 0;
    return a + ((this._B[k] ?? 0) - a) * this._u;
  }

  _mix(k) {
    return this._c1.set(this._A[k]).lerp(this._c2.set(this._B[k]), this._u);
  }

  /**
   * A wreck with a crew around it: a floodlight at `from` shines on `at` (world). Call it with nothing to switch it
   * off. The light is never hidden, because another number of lights recompiles every material in the game.
   */
  setWorkLight(from = null, at = null) {
    const on = !!(from && at);
    if (!on && !this._workOn) return;
    if (on) {
      this.workLamp.position.copy(from);
      this.workLamp.target.position.copy(at);
      this.workLamp.updateMatrixWorld();
      this.workLamp.target.updateMatrixWorld();
    }
    if (on && !this._workOn) this._workT = 0;
    this._workOn = on;
  }

  /**
   * Per-frame zero-allocation lighting, atmosphere, PMREM IBL, texel-snapped
   * shadow frustum, headlight, stadium floodlight & surface wetness update.
   */
  update(timeSec, cam = null, idle = false, parked = false) {
    const t = (typeof timeSec === "number" && Number.isFinite(timeSec))
      ? timeSec
      : (performance.now() - this._t0) * 0.001;

    let A, B, u, az, envId, isAuto, domKey;
    if (this.override && COND[this.override]) {
      A = B = COND[this.override];
      u = 0;
      az = A.az;
      envId = ORDER.indexOf(this.override);
      isAuto = false;
      domKey = this.mood && this.override === MOOD ? this.mood.base : this.override;
      if (this.override === WEATHER) { // one map that follows the weather, as the local clock has one
        if (this.weatherNext) {
          B = this.weatherNext;
          u = Math.max(0, Math.min(1, this.weatherShare));
          az = A.az + (((B.az - A.az) % 360 + 540) % 360 - 180) * u; // the short way round
        }
        envId = WEATHER_ENV + this._weatherStamp;
        isAuto = true;
        domKey = A.stars > 0.5 ? "night" : A.wetness > 0.5 ? "wet" : A.cloudCover > 0.8 ? "overcast" : A.atmoHaze > 0.7 ? "hazy" : A.el < 20 ? "golden" : "midday";
      }
    } else {
      const h = this.hour();
      A = B = COND.night;
      u = 0;
      az = AUTO[0][2];
      domKey = "night";
      for (let i = 0; i + 1 < AUTO.length; i++) {
        if (h >= AUTO[i][0] && h < AUTO[i + 1][0]) {
          u = smoothstep((h - AUTO[i][0]) / (AUTO[i + 1][0] - AUTO[i][0]));
          A = COND[AUTO[i][1]];
          B = COND[AUTO[i + 1][1]];
          az = AUTO[i][2] + (AUTO[i + 1][2] - AUTO[i][2]) * u;
          domKey = u < 0.5 ? AUTO[i][1] : AUTO[i + 1][1];
          break;
        }
      }
      // Refresh auto PMREM at most once per ~20 seconds (numeric key = zero string GC)
      envId = 1000 + Math.floor(h * 180);
      isAuto = true;
    }

    this._A = A;
    this._B = B;
    this._u = u;

    this.conditionKey = domKey;
    this.wetness = this._f("wetness");
    this.rain = this._some("rain");
    this.rainSun = this._some("rainSun");
    this.wind.x = this._some("windX");
    this.wind.z = this._some("windZ");
    const bolts = this._some("lightning"), running = this.override === WEATHER && this.skyTime !== null;
    const skyT = running ? this.skyTime : t;
    this.flash = bolts > 0 ? lightningAt(bolts, skyT, this._skyLight.seed, this._bolt).flash : 0;
    this.storm = bolts > 0 ? this._bolt : null;
    this.stormTime = skyT;
    this.currentExposure = this._f("exposure");
    this.bloomStrength = this._f("bloomStrength");
    this.bloomThreshold = this._f("bloomThreshold");

    // Atmosphere: fog + background lock
    // A closed sky is brighter than any colour written as a hex value can say
    const lift = 1 + this._some("skyGain");
    this._cFog.copy(this._mix("fog")).multiplyScalar(lift);
    this.scene.background.copy(this._cFog);
    if (this.scene.fog) {
      this.scene.fog.color.copy(this._cFog);
      this.scene.fog.near = this._f("fogNear");
      this.scene.fog.far = this._f("fogFar");
    }

    this.hemi.color.copy(this._mix("hemiSky"));
    // Sunlit ground lights what faces it: a warm lift from below, more the higher the sun stands
    const fill = this._f("hemiInt"), bounce = this._f("sunInt") * this._f("disc") * Math.max(0, Math.sin(this._f("el") * DEG)) * GROUND_BOUNCE / Math.max(fill, 0.1);
    this.hemi.groundColor.copy(this._mix("hemiGround"));
    this.hemi.groundColor.r += bounce;
    this.hemi.groundColor.g += bounce * 0.86;
    this.hemi.groundColor.b += bounce * 0.68;
    // Lightning lights the whole deck from inside. By day that is a flicker; only the night turns white
    const flash = 0.35 * this.flash * this._f("dark") ** 2;
    this.hemi.intensity = fill + 2.6 * flash;
    this.sun.color.copy(this._mix("sunColor"));
    this.sun.intensity = this._f("sunInt");
    this.sun.shadow.radius = this._softness * (1 + 1.5 * this._some("soft")); // a lamp as wide as the sky throws no edge
    // Between the sun and the night the lamp changes sides, and throws no shadow while it does
    const cast = A.shadows === undefined ? 1 : A.shadows + ((B.shadows ?? 1) - A.shadows) * u;
    this.sunFar.shadow.intensity = cast;
    // The lamps throw shadows whatever the sky does. A row of them throws as many as it has lamps: the drawn one is one of those
    this.sun.shadow.intensity = (cast + (1 - cast) * WORLD_ATMO.uLampAim.value) * (1 - ROW_SOFT * WORLD_ATMO.uLampRowShare.value * WORLD_ATMO.uLampAim.value);
    if (this.sunHero?.shadow) this.sunHero.shadow.intensity = cast;
    if (this.renderer) this.renderer.toneMappingExposure = this.currentExposure;
    if ("environmentIntensity" in this.scene) this.scene.environmentIntensity = this._f("envInt");

    // Sun / moon direction vector
    // Under a closed deck the light comes from above, wherever the sun stands behind it
    const el = Math.max(this._f("el"), this._some("overhead")) * DEG;
    const azr = az * DEG;
    this._dir.set(
      Math.cos(azr) * Math.cos(el),
      Math.sin(el),
      Math.sin(azr) * Math.cos(el),
    ).normalize();

    // Where the near shadows fall from: the lamps that light the place ahead of the car, once they are the light
    const p = this.car.position;
    const aim = this._qualityTier < 2 && _lamps ? THREE.MathUtils.smoothstep(this._f("pole"), 0.3, 0.7) : 0;
    this._castDir.copy(this._dir);
    let lampAim = 0;
    if (aim <= 0) WORLD_ATMO.uLampRowShare.value = 0;
    if (aim > 0) {
      this._focus.set(0, 0, parked ? 0 : 6).applyQuaternion(this.car.quaternion).add(p);
      const lit = lampWayAt(this._focus.x, this._focus.z, this._lampWay);
      lampAim = aim * Math.min(1, lit / 0.4);
      if (lampAim > 0) {
        // The side follows the car over a third of a second, or over twelve metres at speed: a shadow swings from one
        // lamp to the next and does not jump. A new place (a cut, a restart) takes its side at once
        const flat = this._lampFlat, dt = t - this._lampFlatT, moved = this._lampFlatAt.distanceTo(this._focus);
        const k = !(dt >= 0 && dt < 0.5) || moved > 20 ? 1 : 1 - Math.exp(-dt / 0.3 - moved / 12);
        flat.x += (this._lampWay.x - flat.x) * k;
        flat.y += (this._lampWay.z - flat.y) * k;
        this._lampFlatT = t;
        this._lampFlatAt.copy(this._focus);
        // Between two lamps the last one keeps the shadow, and it never falls straight under the car
        const far = Math.hypot(flat.x, flat.y), out = far > 1e-4 ? Math.max(far, 0.5) / far : 0;
        this._lampWay.set(flat.x * out, Math.max(this._lampWay.y, 0.55), flat.y * out); // a lamp far down the road would draw shadows without end
        this._castDir.lerp(this._lampWay.normalize(), lampAim).normalize();
      }
    }
    WORLD_ATMO.uLampAim.value = aim;
    WORLD_ATMO.uLampCast.value.set(this._castDir.x, this._castDir.y, this._castDir.z, lampAim);
    WORLD_ATMO.uLampSharp.value = this._qualityTier === 0 ? 1 : 0;

    // Scale Cascade-0, Cascade-1 & Cascade-2 (Hero) normalBias smoothly with sun elevation so grazing sunset shadows stay crisp without Peter-Panning.
    const sunElSin = Math.max(0.32, this._castDir.y);
    const isCockpitView = Boolean(this.scene?.userData?.apexCockpit) ||
      (cam ? cam.position.distanceToSquared(this.car.position) < 6.25 : false);
    this.sun.shadow.normalBias = Math.min(0.038, (0.011 / sunElSin) * (parked ? 0.58 : (isCockpitView ? 0.45 : 0.85)));
    if (!this._inCtor) {
      this.sunFar.shadow.normalBias = Math.min(0.06, 0.020 / Math.max(0.25, this._dir.y));
    }
    if (this.sunHero?.shadow) {
      this.sunHero.shadow.normalBias = isCockpitView
        ? 0.0025
        : Math.min(0.006, 0.0025 / Math.max(0.45, this._dir.y));
    }

    // ---- Stabilize the shadow map in light space.
    if (Math.abs(this._castDir.y) > 0.99) this._wUp.set(0, 0, 1);
    else this._wUp.set(0, 1, 0);
    this._lRight.crossVectors(this._wUp, this._castDir).normalize();
    this._lUp.crossVectors(this._castDir, this._lRight).normalize();

    // Tighten Cascade 0 dynamically for razor-sharp Showroom (0.68 cm/texel) & Cockpit/Helmet (1.07 cm/texel) shadows!
    const targetHalf = parked ? SHADOW_HALF_PARKED : (isCockpitView ? SHADOW_HALF_COCKPIT : SHADOW_HALF);
    if (targetHalf !== this._shadowHalf) {
      this._shadowHalf = targetHalf;
      const sc = this.sun.shadow.camera;
      sc.left = -targetHalf;
      sc.right = targetHalf;
      sc.top = targetHalf;
      sc.bottom = -targetHalf;
      sc.updateProjectionMatrix();
    }
    const shadowTexel = (this._shadowHalf * 2) / this._shadowRes;

    // Prioritize the upcoming braking zone while driving; center tightly on the car when parked or in cockpit/helmet.
    if (parked) this._focus.copy(p);
    else this._focus.set(0, 0, isCockpitView ? 5 : 13).applyQuaternion(this.car.quaternion).add(p);
    const projX = this._focus.dot(this._lRight);
    const projY = this._focus.dot(this._lUp);
    const projZ = this._focus.dot(this._castDir);
    const snapX = Math.round(projX / shadowTexel) * shadowTexel;
    const snapY = Math.round(projY / shadowTexel) * shadowTexel;

    this._snapPos
      .copy(this._lRight).multiplyScalar(snapX)
      .addScaledVector(this._lUp, snapY)
      .addScaledVector(this._castDir, projZ);

    this.sun.target.position.copy(this._snapPos);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(this._snapPos).addScaledVector(this._dir, 165);
    this._caster.target.matrixWorld.setPosition(this._snapPos);
    WORLD_ATMO.uLampCastAt.value.set(this._snapPos.x, this._snapPos.y, this._snapPos.z, this._shadowHalf);
    this._caster.matrixWorld.setPosition(this._snapPos.x + this._castDir.x * 165, this._snapPos.y + this._castDir.y * 165, this._snapPos.z + this._castDir.z * 165);
    if (Math.abs(this._dir.y) > 0.99) this._wUp.set(0, 0, 1);
    else this._wUp.set(0, 1, 0);
    this._lRight.crossVectors(this._wUp, this._dir).normalize();
    this._lUp.crossVectors(this._dir, this._lRight).normalize();

    // ---- Amortized Cascade 1 (Far ±125m): texel-snapped, updated only on >= 8m shift or state change
    if (parked) this._farFocus.copy(p);
    else this._farFocus.set(0, 0, 68).applyQuaternion(this.car.quaternion).add(p);
    const farTexel = (SHADOW_FAR_HALF * 2) / this._farRes;
    const fProjX = this._farFocus.dot(this._lRight);
    const fProjY = this._farFocus.dot(this._lUp);
    const fProjZ = this._farFocus.dot(this._dir);
    const fSnapX = Math.round(fProjX / farTexel) * farTexel;
    const fSnapY = Math.round(fProjY / farTexel) * farTexel;
    this._farSnapPos
      .copy(this._lRight).multiplyScalar(fSnapX)
      .addScaledVector(this._lUp, fSnapY)
      .addScaledVector(this._dir, fProjZ);

    const farShadow = this.sunFar.shadow;
    farShadow.autoUpdate = false;
    const discNow = this._f("disc");
    const farShiftSq = this._farSnapPos.distanceToSquared(this._lastFarSnap);
    // Weather-aware shadow gating: when directional sun disc is invisible (overcast/wet/night),
    // throttle Cascade 1 (sunFar) cadence cleanly to 32m / <= 4 Hz to save GPU ms with zero visual loss.
    const farDistThreshSq = discNow < 0.02
      ? 1024.0
      : (this._qualityTier >= 2 ? 256.0 : (this._qualityTier === 1 ? 144.0 : 64.0));
    const farTimeReady = discNow >= 0.02 || !Number.isFinite(this._lastFarUpdateT) ||
      t < this._lastFarUpdateT || (t - this._lastFarUpdateT) >= 0.25;
    const farStateChanged = !farShadow.map || !this._farInitialized ||
      this._farShadowDir.dot(this._dir) < FAR_TURN ||
      parked !== this._lastFarParked ||
      envId !== this._lastFarCond;
    // After a cut to another camera the trees near it need their own shadows in the same picture
    const eye = cam ? cam.position : p, cut = this._farEye.distanceToSquared(eye) > 144;
    this._farEye.copy(eye);
    const farDirty = farStateChanged || cut || (farShiftSq >= farDistThreshSq && farTimeReady);
    if (farDirty) {
      this.sunFar.target.position.copy(this._farSnapPos);
      this.sunFar.target.updateMatrixWorld();
      this.sunFar.position.copy(this._farSnapPos).addScaledVector(this._dir, 235);
      this.sunFar.updateMatrixWorld();
      this._lastFarSnap.copy(this._farSnapPos);
      this._farShadowDir.copy(this._dir);
      this._lastFarParked = parked;
      this._lastFarCond = envId;
      this._lastFarUpdateT = t;
      this._farInitialized = true;
      farShadow.needsUpdate = true;
    }

    // ---- Cascade 2 (Hero Micro-Cascade ±3.6m, 0.70 cm/texel): texel-snapped directly to car.position
    const heroActive = this.sun.intensity > 0.25 && (isCockpitView || this._qualityTier < 2);
    WORLD_ATMO.uHeroShadowWeight.value = heroActive ? 1.0 : 0.0;
    if (this.sunHero?.shadow) {
      const heroTexel = (SHADOW_HERO_HALF * 2) / SHADOW_HERO_RES;
      const hProjX = p.dot(this._lRight);
      const hProjY = p.dot(this._lUp);
      const hProjZ = p.dot(this._dir);
      const hSnapX = Math.round(hProjX / heroTexel) * heroTexel;
      const hSnapY = Math.round(hProjY / heroTexel) * heroTexel;
      this._heroSnapPos
        .copy(this._lRight).multiplyScalar(hSnapX)
        .addScaledVector(this._lUp, hSnapY)
        .addScaledVector(this._dir, hProjZ);
      this.sunHero.target.position.copy(this._heroSnapPos);
      this.sunHero.target.updateMatrixWorld();
      this.sunHero.position.copy(this._heroSnapPos).addScaledVector(this._dir, 95);
      this.sunHero.updateMatrixWorld();
    }

    // ---- Sky dome, cloud layers, stars and solar or lunar disc
    // Anchor sky dome to active camera (falls back to car) so far TV tripods never clip it
    const skyOrigin = cam ? cam.position : p;
    this.dome.position.copy(skyOrigin);
    const U = this.domeUniforms;
    U.uSkyOriginXZ.value.set(skyOrigin.x, skyOrigin.z);
    U.topColor.value.copy(this._mix("skyTop")).multiplyScalar(lift);
    U.horizonColor.value.copy(this._mix("skyHorizon")).multiplyScalar(lift);
    U.bottomColor.value.copy(this._mix("skyBottom"));
    U.fogColor.value.copy(this._cFog);
    U.glowColor.value.copy(this._mix("glowC"));
    U.cloudTint.value.copy(this._mix("cloudTint")).multiplyScalar(lift);
    U.cloudShadow.value.copy(this._mix("cloudShadow")).multiplyScalar(lift);
    if (this.flash > 0) { // a closed deck is drawn from the colours of the sky: lightning lights those as well
      U.cloudTint.value.addScalar(1.5 * flash);
      U.cloudShadow.value.addScalar(0.7 * flash);
      U.horizonColor.value.addScalar(0.6 * flash);
      U.topColor.value.addScalar(0.45 * flash);
    }
    U.glowAmount.value = this._f("haze");
    U.discVis.value = this._f("disc");
    U.cloudCover.value = this._f("cloudCover");
    U.cirrusCover.value = this._f("cirrusCover");
    U.starVis.value = this._f("stars");
    U.uTime.value = t;
    U.sunDir.value.copy(this._dir);
    if (A.moonVis === undefined) U.uMoon.value.set(this._dir.x, this._dir.y, this._dir.z, U.starVis.value * smoothstep(Math.max(0, Math.min(1, (U.starVis.value - 0.75) / 0.2))));
    else {
      const mEl = this._some("moonEl") * DEG, mAz = (A.moonAz + (((B.moonAz - A.moonAz) % 360 + 540) % 360 - 180) * u) * DEG;
      U.uMoon.value.set(Math.cos(mAz) * Math.cos(mEl), Math.sin(mEl), Math.sin(mAz) * Math.cos(mEl), this._some("moonVis"));
    }
    U.uBeams.value = this._some("beams");
    if (this.flash > 0) U.uBolt.value.set(Math.cos(this._bolt.bearing * DEG), Math.sin(this._bolt.bearing * DEG), this.flash, Math.min(1.4, AIR.uAir.value.w / this._bolt.reach));
    else U.uBolt.value.z = 0;

    // ---- Sky lighting for paint, polished metal and surface reflections
    const pf = this._f("pole");
    const disc = this._f("disc");
    const hazeBoostVal = this._f("atmoHaze");
    U.poleVis.value = pf;
    U.hazeBoost.value = hazeBoostVal;

    // Sync shared world-space atmosphere, mood CDL color grading & cloud shadow hub (zero allocations)
    const night = U.starVis.value, sky = this._skyLight;
    sky.cover = U.cloudCover.value;
    sky.ice = U.cirrusCover.value;
    sky.tower = this._some("tower");
    sky.ahead = this._some("ahead");
    sky.behind = this._some("behind");
    sky.sun = this._dir;
    sky.wind = this.wind;
    sky.fixed = running; // the same clouds over the same second of a session, whenever they are drawn
    U.uSkyEyeY.value = skyOrigin.y - (this._groundY ?? 0);
    setAir({ far: this._f("fogFar"), haze: hazeBoostVal, disc, night, cover: sky.cover, wet: this.wetness, fog: this._cFog, top: U.topColor.value });
    if (cam && !this._inCtor) {
      this.clouds.update(skyT, sky, skyOrigin, p);
      WORLD_ATMO.uCloudShadowMap.value = this.clouds.shade.value;
      WORLD_ATMO.uCloudRun.value.copy(this.clouds.run.value);
    }
    WORLD_ATMO.uCloudCover.value = U.cloudCover.value;
    WORLD_ATMO.uCloudTime.value = t;
    WORLD_ATMO.uSunDir.value.copy(this._dir);
    WORLD_ATMO.uSunDisc.value = disc;
    WORLD_ATMO.uSunGlowColor.value.copy(U.glowColor.value);
    WORLD_ATMO.uFogColor.value.copy(this._cFog);
    WORLD_ATMO.uSkyHorizonColor.value.copy(U.horizonColor.value);
    WORLD_ATMO.uSkyTopColor.value.copy(U.topColor.value);
    WORLD_ATMO.uAtmoGroundY.value = this._groundY ?? 0;
    WORLD_ATMO.uHazeBoost.value = hazeBoostVal;
    // Ground that is still damp after a shower: only a look. `wetness` alone means rain, spray and wet tyres
    this.damp = this._some("damp");
    WORLD_ATMO.uWetness.value = Math.max(this.wetness, this.damp * 0.8);
    WORLD_ATMO.uMist.value = this._some("mist");
    WORLD_ATMO.uNightLampStrength.value = pf;
    WORLD_ATMO.uNightDarken.value = Math.max(0, Math.min(1, U.starVis.value));
    const aLift = A.gradeLift, bLift = B.gradeLift;
    const aGain = A.gradeGain, bGain = B.gradeGain;
    this.gradeLift.set(
      aLift[0] + (bLift[0] - aLift[0]) * u,
      aLift[1] + (bLift[1] - aLift[1]) * u,
      aLift[2] + (bLift[2] - aLift[2]) * u,
    );
    this.gradeGain.set(
      aGain[0] + (bGain[0] - aGain[0]) * u,
      aGain[1] + (bGain[1] - aGain[1]) * u,
      aGain[2] + (bGain[2] - aGain[2]) * u,
    );
    this.gradeSat = this._f("gradeSat");
    WORLD_ATMO.uGradeLift.value.copy(this.gradeLift);
    WORLD_ATMO.uGradeGain.value.copy(this.gradeGain);
    WORLD_ATMO.uGradeSat.value = this.gradeSat;

    this._syncEnvMap(envId, isAuto);
    if (this._envCache.size > 2) this._dropEnvMaps(envId);

    // ---- Track surface dynamic wetness (prefer track.js custom updateSurface hook)
    if (typeof this.trackMats?.updateSurface === "function") {
      if (this.damp) this.trackMats.updateSurface(this.wetness, t, this.damp);
      else this.trackMats.updateSurface(this.wetness, t);
    } else if (this.trackMats?.asphaltMat) {
      const am = this.trackMats.asphaltMat;
      const w = this.wetness;
      am.roughness = 0.86 - 0.64 * w;
      am.metalness = 0.04 + 0.16 * w;
      am.envMapIntensity = 0.62 + 1.65 * w;
      am.color.setRGB(1.0 - 0.30 * w, 1.0 - 0.27 * w, 1.0 - 0.22 * w);
      if (this.trackMats.kerbMat) {
        this.trackMats.kerbMat.roughness = 0.65 - 0.42 * w;
        this.trackMats.kerbMat.envMapIntensity = 0.55 + 1.15 * w;
      }
      if (this.trackMats.grassMat) {
        this.trackMats.grassMat.roughness = 0.94 - 0.26 * w;
      }
    }

    // Smooth zero-alloc overhead shade / cloud-shadow darkness at car.position (0..1)
    // for cockpit-aware dynamic eye-adaptation in postprocess.js.
    {
      const cloudCovCar = U.cloudCover.value;
      const cloudActCar =
        THREE.MathUtils.smoothstep(this._dir.y, 0.06, 0.20) *
        THREE.MathUtils.smoothstep(disc, 0.05, 0.25) *
        THREE.MathUtils.smoothstep(cloudCovCar, 0.08, 0.36);
      let rawShade = 0.0;
      if (cloudActCar > 0.001) rawShade = this.clouds.shadeAt(p.x, p.z, skyT) * cloudActCar * 0.78;
      const canopyShade = Number(this.scene?.userData?.apexCanopyShade) || 0;
      const targetShade = Math.max(0, Math.min(1, Math.max(rawShade, canopyShade)));
      const shadeDt = Number.isFinite(this._lastShadeT) ? (t - this._lastShadeT) : NaN;
      this._lastShadeT = t;
      if (Number.isFinite(shadeDt) && shadeDt > 0 && shadeDt < 0.5) {
        this._localShade += (targetShade - this._localShade) * (1.0 - Math.exp(-shadeDt * 6.0));
      } else {
        this._localShade = targetShade;
      }
      this.localShade = this._localShade;
      WORLD_ATMO.uLocalShade.value = this._localShade;
    }

    // ---- The rescue crew's floodlight, and how dark it is
    const headLevel = this._f("head"), dark = this._f("dark");
    this.headlights = headLevel;
    this.darkness = dark;
    // By night the light that throws the shadows stands for the lamps: their own heads must not lie on the road as a stain
    const lampsLit = dark > 0.5;
    if (lampsLit !== this._lampsLit) {
      this._lampsLit = lampsLit;
      for (const name of LAMP_MASTS) {
        const o = this.scene.getObjectByName(name);
        if (!o) continue;
        o.castShadow = !lampsLit;
        if (!lampsLit) this._casts(o); // small parts stay out of the shadows of the low step
      }
    }
    this._workT += Math.min(0.1, Math.max(0, t - this._workLast));
    this._workLast = t;
    this.car?.userData?.setHeadlights?.(headLevel);
    // It takes a moment to warm up
    this.workLamp.intensity = this._workOn ? dark * 68 * Math.min(1, Math.max(0, (this._workT - 0.5) / 0.9)) : 0;
    // Publish analytic headlight beam origin & forward axis for physically lit rain & spray scatter
    this._headDir.set(0, -0.032, 1).applyQuaternion(this.car.quaternion).normalize();
    this._headPos.set(0, 0.50, 1.82).applyQuaternion(this.car.quaternion).add(p);
    WORLD_ATMO.uHeadlightPos.value.copy(this._headPos);
    WORLD_ATMO.uHeadlightDir.value.copy(this._headDir);
    WORLD_ATMO.uHeadlightInt.value = headLevel;

    // ---- Emissive gantry / trackside glow materials (preserve per-material baseEmissive hierarchy)
    const glowVal = this._f("glow");
    for (let i = 0; i < this.glow.length; i++) {
      const m = this.glow[i];
      const base = m.userData?.baseEmissive ?? 1.0;
      const dayFloor = m.userData?.dayEmissiveFloor ?? 0.35;
      m.emissiveIntensity = base * Math.max(dayFloor, glowVal);
    }

    this._lightPoles(p, pf, cam);
    // The showroom and photo camera orbit a fixed subject. Neither moves
    // its shadow projection or changes the visible driver.
    this._scheduleShadows(idle, parked ? p : skyOrigin);

    // Schedule Cascade-2 (sunHero) shadow updates (0 ms daytime / idle cost)
    const heroShadow = this.sunHero?.shadow;
    if (heroShadow) {
      heroShadow.autoUpdate = false;
      if (!heroShadow.map || !this._heroInitialized) {
        heroShadow.needsUpdate = true;
        this._heroShadowDir.copy(this._dir);
        this._heroInitialized = true;
      } else if (heroActive) {
        if (!idle || isCockpitView || this.sun.shadow.needsUpdate || !this._heroShadowDir.equals(this._dir)) {
          heroShadow.needsUpdate = true;
          this._heroShadowDir.copy(this._dir);
        }
      }
    }
    this._syncPaintProbe(idle && parked, envId, idle, t, farDirty);
  }
}
