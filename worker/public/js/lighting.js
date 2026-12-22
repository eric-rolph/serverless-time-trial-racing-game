// Sky radiance and its filtered reflection probe share a single cloud field.
// The directional light is stabilized to the shadow texel grid. Lighting
// presets and clock interpolation have no effect on car physics.
import * as THREE from "../vendor/three.module.js";

const smoothstep = (u) => u * u * (3 - 2 * u);
const DEG = Math.PI / 180;

// Per-condition physical lighting, atmosphere, cloud & HDR post-process targets.
const COND = {
  golden: {
    el: 14.5, az: 18, sunColor: 0xffc380, sunInt: 5.05,
    hemiSky: 0x9ec0ff, hemiGround: 0x484054, hemiInt: 0.72,
    skyTop: 0x113d7d, skyHorizon: 0xffb878, skyBottom: 0x4a3d44,
    glowC: 0xffbe6c, haze: .78, disc: 1.0,
    cloudCover: .43, cirrusCover: .67, cloudTint: 0xffcc98, cloudShadow: 0x5c5870,
    stars: 0.0, wetness: 0.0, envInt: .96,
    fog: 0xdfb28a, fogNear: 145, fogFar: 1320,
    exposure: 1.05, bloomStrength: .34, bloomThreshold: 1.12,
    head: 0.0, glow: 0.68, pole: 0.0, atmoHaze: 0.36,
    gradeLift: [-0.004, -0.001, 0.012], gradeGain: [1.055, 1.005, 0.945], gradeSat: 1.06,
  },
  midday: {
    el: 48, az: 61, sunColor: 0xfff4dc, sunInt: 4.90,
    hemiSky: 0xc5dcff, hemiGround: 0x3d434f, hemiInt: .66,
    skyTop: 0x074896, skyHorizon: 0xadd4ff, skyBottom: 0x3d3f44,
    glowC: 0xfff8ec, haze: 0.34, disc: 1.0,
    cloudCover: .41, cirrusCover: .45, cloudTint: 0xffffff, cloudShadow: 0x7b8ea8,
    stars: 0.0, wetness: 0.0, envInt: .88,
    fog: 0x9ebfd8, fogNear: 120, fogFar: 1180,
    exposure: .94, bloomStrength: .24, bloomThreshold: 1.22,
    head: 0.0, glow: 0.22, pole: 0.0, atmoHaze: 0.0,
    gradeLift: [-0.004, -0.002, 0.004], gradeGain: [1.01, 1.005, 0.995], gradeSat: 1.03,
  },
  hazy: {
    el: 26.0, az: 34, sunColor: 0xffe4b8, sunInt: 4.10,
    hemiSky: 0xd9dfee, hemiGround: 0x4e4a44, hemiInt: 0.94,
    skyTop: 0x456b96, skyHorizon: 0xecdcc6, skyBottom: 0x5c574f,
    glowC: 0xffe2ad, haze: 1.48, disc: 0.86,
    cloudCover: 0.49, cirrusCover: 0.80, cloudTint: 0xfff1dd, cloudShadow: 0x868c9a,
    stars: 0.0, wetness: 0.0, envInt: 0.94,
    fog: 0xe2d4be, fogNear: 56, fogFar: 620,
    exposure: 1.03, bloomStrength: 0.44, bloomThreshold: 1.00,
    head: 0.0, glow: 0.45, pole: 0.0, atmoHaze: 1.0,
    gradeLift: [0.006, 0.004, 0.002], gradeGain: [1.045, 1.015, 0.955], gradeSat: 0.97,
  },
  overcast: {
    el: 50, az: 68, sunColor: 0xd8e1eb, sunInt: 0.72,
    hemiSky: 0xb4bec9, hemiGround: 0x30363e, hemiInt: 1.28,
    skyTop: 0x465260, skyHorizon: 0x929ea9, skyBottom: 0x2a2f36,
    glowC: 0xc8d0da, haze: 0.14, disc: 0.0,
    cloudCover: 0.86, cirrusCover: 0.25, cloudTint: 0xc9d0d8, cloudShadow: 0x4b5562,
    stars: 0.0, wetness: 0.0, envInt: 0.96,
    fog: 0x96a2ae, fogNear: 88, fogFar: 930,
    exposure: 1.02, bloomStrength: 0.26, bloomThreshold: 1.08,
    head: 0.14, glow: 0.52, pole: 0.0, atmoHaze: 0.42,
    gradeLift: [-0.006, -0.002, 0.008], gradeGain: [0.975, 0.995, 1.03], gradeSat: 0.94,
  },
  wet: {
    el: 44, az: 68, sunColor: 0xc6d5e6, sunInt: 0.42,
    hemiSky: 0x94acc5, hemiGround: 0x151b23, hemiInt: 1.40,
    skyTop: 0x263242, skyHorizon: 0x657688, skyBottom: 0x151a22,
    glowC: 0xb8c8da, haze: 0.22, disc: 0.0,
    cloudCover: 0.94, cirrusCover: 0.20, cloudTint: 0x93a3b4, cloudShadow: 0x283240,
    stars: 0.0, wetness: 1.0, envInt: 1.18,
    fog: 0x687b90, fogNear: 56, fogFar: 840,
    exposure: 1.05, bloomStrength: 0.50, bloomThreshold: 0.94,
    head: 0.25, glow: 1.22, pole: 0.42, atmoHaze: 0.62,
    gradeLift: [-0.010, -0.004, 0.014], gradeGain: [0.955, 0.99, 1.055], gradeSat: 0.98,
  },
  night: {
    el: 18, az: 245, sunColor: 0x8bb6ef, sunInt: 0.16,
    hemiSky: 0x16294a, hemiGround: 0x0b1220, hemiInt: 0.24,
    skyTop: 0x01040b, skyHorizon: 0x0a1428, skyBottom: 0x090e1a,
    glowC: 0x486ea8, haze: 0.14, disc: 0.0,
    cloudCover: 0.24, cirrusCover: 0.28, cloudTint: 0x223656, cloudShadow: 0x060c18,
    stars: 1.0, wetness: 0.0, envInt: 0.44,
    fog: 0x040812, fogNear: 78, fogFar: 620,
    exposure: 0.78, bloomStrength: 0.56, bloomThreshold: 0.90,
    head: 1.0, glow: 2.15, pole: 1.0, atmoHaze: 0.05,
    gradeLift: [-0.008, -0.006, -0.001], gradeGain: [1.04, 1.00, 0.98], gradeSat: 1.06,
  },
};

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

const DOME_R = 1400;
const SUN_DIST = 1320;
const SHADOW_HALF = 24;
const SHADOW_HALF_COCKPIT = 11;
const SHADOW_HALF_PARKED = 7;
const SHADOW_RES = 2048;
const SHADOW_FAR_HALF = 125;
const SHADOW_FAR_RES = 2048;
const SHADOW_HERO_HALF = 3.6;
const SHADOW_HERO_RES = 1024;
export const HERO_SHADOW_LAYER = 27;

/** Soft radial gradient canvas texture for volumetric lamp / solar halation. */
function radialTex(stops) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [t, col] of stops) grad.addColorStop(t, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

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

// Seamless 256×256 percentile-normalized 2D cumulus cloud shadow map.
// Rank-normalization maps values uniformly to [0..1] so thresholding at
// (1 - cov) guarantees exact ~34% shaded cloud islands / ~66% blazing sun.
function cloudShadowField() {
  const N = 256;
  const hash2P = (ix, iy, period, seed) => {
    const x = ((ix % period) + period) % period;
    const y = ((iy % period) + period) % period;
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const tvn = (u, v, period, seed) => {
    const fx = u * period, fy = v * period;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const sx = smoothstep(fx - ix), sy = smoothstep(fy - iy);
    const n00 = hash2P(ix, iy, period, seed);
    const n10 = hash2P(ix + 1, iy, period, seed);
    const n01 = hash2P(ix, iy + 1, period, seed);
    const n11 = hash2P(ix + 1, iy + 1, period, seed);
    return (n00 + (n10 - n00) * sx) + ((n01 + (n11 - n01) * sx) - (n00 + (n10 - n00) * sx)) * sy;
  };
  const raw = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const wx = (tvn(u, v, 2, 19) - 0.5) * 0.22;
      const wy = (tvn(u, v, 2, 73) - 0.5) * 0.22;
      const uu = u + wx, vv = v + wy;
      raw[y * N + x] =
        tvn(uu, vv, 3, 107) * 0.56 +
        tvn(uu, vv, 6, 229) * 0.28 +
        tvn(uu, vv, 12, 419) * 0.11 +
        tvn(uu, vv, 24, 701) * 0.05;
    }
  }
  const order = new Uint32Array(N * N);
  for (let i = 0; i < order.length; i++) order[i] = i;
  order.sort((a, b) => raw[a] - raw[b]);
  const rgba = new Uint8Array(N * N * 4);
  const invMax = 255 / (order.length - 1);
  for (let r = 0; r < order.length; r++) {
    const val = Math.round(r * invMax);
    const o = order[r] * 4;
    rgba[o] = rgba[o + 1] = rgba[o + 2] = val;
    rgba[o + 3] = 255;
  }
  const tex = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

let _sharedCloudNoise = null;
function getSharedCloudNoise() {
  if (!_sharedCloudNoise) _sharedCloudNoise = cloudField();
  return _sharedCloudNoise;
}

let _sharedCloudShadowMap = null;
function getSharedCloudShadowMap() {
  if (!_sharedCloudShadowMap) _sharedCloudShadowMap = cloudShadowField();
  return _sharedCloudShadowMap;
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

// Shared world-space atmosphere, cloud shadow & directional aerial perspective
// uniforms. Initialized immediately at module load so samplers are never null.
export const WORLD_ATMO = {
  uCloudNoise: { value: getSharedCloudNoise() },
  uCloudShadowMap: { value: getSharedCloudShadowMap() },
  uCircuitLightMap: { value: getFallbackCircuitLightMap() },
  uCircuitBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
  uNightLampStrength: { value: 0.0 },
  uNightDarken: { value: 0.0 },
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
  uGradeLift: { value: new THREE.Vector3(-0.008, -0.004, 0.012) },
  uGradeGain: { value: new THREE.Vector3(1.055, 1.005, 0.945) },
  uGradeSat: { value: 1.06 },
  uHeadlightPos: { value: new THREE.Vector3(0, -999, 0) },
  uHeadlightDir: { value: new THREE.Vector3(0, 0, 1) },
  uHeadlightInt: { value: 0.0 },
  uNearestPolePos: { value: new THREE.Vector3(0, -999, 0) },
  uNearestPoleColor: { value: new THREE.Color(0xf4eee4) },
  uNearestPoleInt: { value: 0.0 },
  uHeroShadowWeight: { value: 1.0 },
  uLocalShade: { value: 0.0 },
  uFastShadow: { value: 0.0 },
};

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
float atmoCloudVis(vec3 wp, float strength) {
  float cloudAct = smoothstep(0.06, 0.20, uSunDir.y) * smoothstep(0.05, 0.25, uSunDisc) * smoothstep(0.08, 0.36, uCloudCover);
  if (cloudAct <= 0.001) return 1.0;
  vec2 proj = wp.xz + uSunDir.xz * (320.0 / max(uSunDir.y, 0.24));
  vec2 drift = vec2(uCloudTime * 0.0042, -uCloudTime * 0.0016);
  vec2 uvNear = proj * 0.00294 + drift + vec2(0.16, 0.60);
  vec2 uvFar  = proj * 0.00112 + drift * 0.45 + vec2(0.53, 0.19);
  float cNear = texture2D(uCloudShadowMap, uvNear).r;
  float cFar  = texture2D(uCloudShadowMap, uvFar).r;
  float distBlend = smoothstep(210.0, 560.0, length(wp - cameraPosition));
  float d = mix(cNear, cFar, distBlend * 0.85);
  float cov = clamp(0.16 + uCloudCover * 0.44, 0.12, 0.55);
  float sh = smoothstep(1.0 - cov - 0.065, 1.0 - cov + 0.065, d);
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
  if ( blockerCnt < 0.5 ) return 1.0;
  float avgBlocker = blockerSum / blockerCnt;
  float dz = max( 0.0, sc.z - avgBlocker );
  float penumbra = clamp( 0.80 + dz * 82.0 * shadowRadius, 0.80, 3.4 * shadowRadius );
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
\t\t\t\t\tdirectLight.color *= mix( 1.0, atmoCShadow, atmoDistFade );
\t\t\t\t}
\t\t\t#endif`
      : `\t\t\t#if defined( USE_SHADOWMAP ) && ( 0 < NUM_DIR_LIGHT_SHADOWS )
\t\t\t\tdirectionalLightShadow = directionalLightShadows[ 0 ];
\t\t\t\tdirectLight.color *= ( directLight.visible && receiveShadow ) ? ${nearShadowFn}( directionalShadowMap[ 0 ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ 0 ] ) : 1.0;
\t\t\t#endif`;

    const cloudLine = cloudShadows
      ? `\n\t\t\tdirectLight.color *= atmoCloudVis( vAtmoWorldPos, ${cStr} );`
      : "";

    const patchedDirBlock = `\t\t/*atmoDirLit*/
\t\t#if UNROLLED_LOOP_INDEX == 0
${cascade0Shadow}${cloudLine}
\t\t\tdirectLight.color *= mix( 1.0, 0.36, uNightDarken );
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

  if (circuitLight && shader.fragmentShader.includes("#include <lights_fragment_end>") && !shader.fragmentShader.includes("atmoClIrr")) {
    const clScale = Math.max(0, Number.isFinite(Number(circuitLightScale)) ? Number(circuitLightScale) : 1.0);
    const clScaleExpr = clScale === 1 ? "" : ` * ${clScale.toFixed(3)}`;
    const circuitLightBlock = `#include <lights_fragment_end>
if ( uNightLampStrength > 0.004 && uCircuitBounds.z > 0.0 ) {
  vec2 atmoClUv = ( vAtmoWorldPos.xz - uCircuitBounds.xy ) * uCircuitBounds.zw;
  if ( atmoClUv.x > 0.002 && atmoClUv.x < 0.998 && atmoClUv.y > 0.002 && atmoClUv.y < 0.998 ) {
    vec3 atmoClIrr = texture2D( uCircuitLightMap, atmoClUv ).rgb * ( 8.0 * uNightLampStrength${clScaleExpr} );
    #ifdef APEX_HAS_POLE_VTX
      atmoClIrr *= 0.12;
    #else
      atmoClIrr *= 0.58;
    #endif
    vec3 atmoViewUp = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
    float atmoClUp = 0.32 + 0.68 * clamp( dot( geometryNormal, atmoViewUp ) * 0.5 + 0.5, 0.0, 1.0 );
    float atmoClNdv = clamp( abs( dot( geometryNormal, geometryViewDir ) ), 0.0, 1.0 );
    float atmoClFres = 0.025 + 0.095 * pow( 1.0 - atmoClNdv, 3.2 );
    #ifdef STANDARD
      float atmoClSmooth = clamp( 1.12 - material.roughness, 0.08, 1.05 );
    #else
      float atmoClSmooth = 0.25;
    #endif
    reflectedLight.directDiffuse += atmoClIrr * atmoClUp * material.diffuseColor * RECIPROCAL_PI;
    reflectedLight.directSpecular += atmoClIrr * ( atmoClFres * atmoClSmooth );
  }
}`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", circuitLightBlock);
  }

  if (aerialPerspective && shader.fragmentShader.includes("#include <fog_fragment>") && !shader.fragmentShader.includes("atmoHazeCol")) {
    const aerialFog = `#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    float atmoNearStart = 35.0;
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    float atmoNearStart = fogNear * 0.45;
  #endif
  vec3 atmoToFrag = vAtmoWorldPos - cameraPosition;
  float atmoDist = length( atmoToFrag );
  vec3 atmoViewDir = atmoToFrag / max( atmoDist, 1e-4 );
  float atmoRelY = max( vAtmoWorldPos.y - uAtmoGroundY, 0.0 );
  // Layered alpine valley mist (low trough pooling) + wide Rayleigh mountain ridge separation
  float atmoHazeMul = 1.0 + uHazeBoost * 1.35;
  float atmoHeightDecay = exp( -atmoRelY * ( 0.0072 - 0.0018 * uHazeBoost ) );
  float atmoValleyDecay = exp( -atmoRelY * ( 0.024 - 0.007 * uHazeBoost ) );
  float atmoRange = max( atmoDist - atmoNearStart, 0.0 );
  float atmoExpHaze = 1.0 - exp( -atmoRange * 0.00076 * atmoHazeMul * atmoHeightDecay );
  float atmoValleyHaze = ( 1.0 - exp( -max( atmoDist - atmoNearStart * 0.72, 0.0 ) * 0.00108 * ( 1.0 + uHazeBoost * 1.45 ) ) ) * atmoValleyDecay;
  float atmoFog = clamp( max( fogFactor, max( atmoExpHaze * ( 0.68 + 0.18 * uHazeBoost ), atmoValleyHaze * ( 0.46 + 0.28 * uHazeBoost ) ) ), 0.0, 1.0 );
  vec3 atmoSunN = normalize( uSunDir );
  float atmoSunAlign = max( dot( atmoViewDir, atmoSunN ), 0.0 );
  float atmoLowSun = uSunDisc * ( 1.0 - smoothstep( 0.16, 0.70, atmoSunN.y ) );
  // Cool Rayleigh alpine blue on distant anti-solar ridges, warm Mie golden scatter toward the sun
  float atmoA2 = atmoSunAlign * atmoSunAlign;
  float atmoA4 = atmoA2 * atmoA2;
  float atmoA16 = atmoA4 * atmoA4 * atmoA4 * atmoA4;
  float atmoMie = ( atmoA4 * sqrt( atmoSunAlign ) * 0.24 + atmoA16 * atmoA2 * 0.18 ) * uSunDisc * ( 0.75 + 0.55 * atmoLowSun ) * ( 1.0 + 0.65 * uHazeBoost );
  vec3 atmoRayleighCol = mix( fogColor, mix( uSkyHorizonColor, uSkyTopColor, 0.34 ), clamp( 0.24 * ( 1.0 - atmoSunAlign * 0.75 ) * ( 0.25 + 0.75 * uSunDisc ), 0.0, 0.32 ) );
  vec3 atmoValleyTint = mix( atmoRayleighCol, mix( fogColor, uSkyHorizonColor, 0.48 ), clamp( atmoValleyHaze * ( 0.65 + 0.25 * uHazeBoost ), 0.0, 0.70 ) );
  vec3 atmoHazeCol = mix( atmoValleyTint, uSunGlowColor, clamp( atmoMie * 1.55, 0.0, 0.66 ) );
  vec3 atmoOut = mix( gl_FragColor.rgb, atmoHazeCol, atmoFog );
  atmoOut += uSunGlowColor * ( atmoMie * atmoFog * ( 0.44 + 0.24 * atmoLowSun + 0.22 * uHazeBoost ) );
  gl_FragColor.rgb = atmoOut;
#endif`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <fog_fragment>", aerialFog);
  }
}

// Traverse the lower cloud layer in world space. Curvature bounds the
// path near the horizon. Direct light attenuates through two points towards
// the sun while diffuse light cools the lower, optically thick portions.
const DOME_FRAG = /* glsl */ `
uniform highp sampler3D cloudNoise;
uniform sampler2D uCloudShadowMap;
uniform vec2 uSkyOriginXZ;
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
varying vec3 vDir;

float field(vec3 p) {
  return textureLod(cloudNoise, p, 0.).r;
}
vec2 fieldRG(vec3 p) {
  return textureLod(cloudNoise, p, 0.).rg;
}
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
  vec2 mapDrift = vec2(uTime * 0.0042, -uTime * 0.0016);
  float macroGain = mix(0.22, 0.07, smoothstep(0.55, 0.92, cloudCover));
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
  // Sample 1:1 world-space uCloudShadowMap at mid-shell hit so overhead clouds lock directly to ground cloud shadows
  float tMid = 0.5 * (begin + end);
  vec2 midCloudXZ = uSkyOriginXZ + d.xz * (tMid * 320.0);
  float macroNear = textureLod(uCloudShadowMap, midCloudXZ * 0.00294 + mapDrift + vec2(0.16, 0.60), 0.0).r;
  float macroFar  = textureLod(uCloudShadowMap, midCloudXZ * 0.00112 + mapDrift * 0.45 + vec2(0.53, 0.19), 0.0).r;
  float macroCov  = mix(macroNear, macroFar, smoothstep(0.65, 2.15, tMid) * 0.72);
  float localThreshold = clamp(threshold - (macroCov - 0.5) * macroGain, 0.18, 0.84);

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

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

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
        skyCol += sCol * (star * tw * starVis * skyFade * 1.45);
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
        skyCol += vec3(0.78, 0.86, 1.0) * (star2 * tw2 * starVis * skyFade * 0.34);
      }
    }

    // Crisp HDR Moon disc & lunar aureole at night
    float moonMask = 1.0 - smoothstep(0.00007,0.00011,sunAngular);
    float moonHalo = exp(-sunAngular * 220.0) * 0.65 + exp(-sunAngular * 24.0) * 0.14;
    skyCol += vec3(0.80, 0.89, 1.0) * ((moonMask * 2.6 + moonHalo) * starVis * skyFade);
  }

  // Sheared, high-altitude cloud wisps above the thicker lower layer.
  if (d.y > .01) {
    vec3 uv = vec3(d.xz, .5) / (d.y + .16) * vec3(.21,.12,.04);
    uv.x += uTime * .00071;
    uv.y += .055 * field(uv * 2.8);
    float wisps = smoothstep(.54,.76, field(uv) + .18 * (field(uv * 4.3) - .5));
    skyCol += cloudTint * (wisps * cirrusCover * smoothstep(.025,.26,d.y) * (.48 + .44 * cosPos));
    skyCol = throughClouds(d, skyCol, cosPos, discVis);
  }
  // Under a low ceiling suspended droplets soften the base of the clouds.
  // Directional alpine valley mist warms toward the low sun so distant ridges blend seamlessly.
  float ceiling = 0.;
  #ifndef BAKE_ENV
  ceiling = smoothstep(.55,.94,cloudCover);
  #endif
  float cosPos2 = cosPos * cosPos;
  vec3 horizonFog = mix(fogColor, glowColor, clamp(cosPos2 * cosPos2 * discVis * (0.16 + 0.22 * twilight + 0.16 * hazeBoost), 0.0, 0.50));
  skyCol = mix(horizonFog, skyCol, smoothstep(-.02, .15 + .115 * ceiling + .12 * hazeBoost, d.y));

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
    skyCol += lampColor * (lamps * exp(-ring*ring) * nightLampVis * 13.5);
    // Subtle overhead 5000K FIA stadium canopy fill (preserves dramatic night shadow contrast)
    float domeWash = smoothstep(0.02, 0.70, d.y);
    skyCol += vec3(0.56, 0.60, 0.74) * (domeWash * nightLampVis * 0.22);
    // Crisp grazing floodlight rim fill band along the horizon for rear-wing & diffuser silhouette separation
    skyCol += vec3(0.42, 0.44, 0.56) * (exp(-ring * ring * 0.14) * nightLampVis * 0.22);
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
      skyCol += lampColor * (lamps * exp(-ring*ring) * nightLampVis * 13.5 * probeW);
      float domeWash = smoothstep(0.02, 0.70, d.y);
      skyCol += vec3(0.56, 0.60, 0.74) * (domeWash * nightLampVis * 0.22 * probeW);
      skyCol += vec3(0.42, 0.44, 0.56) * (exp(-ring * ring * 0.14) * nightLampVis * 0.22 * probeW);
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
  "Circuit marker supports",
  "Catch fence",
  "Valley trunks",
  "RV BBQ smoke",
  "RV ",
  "Fan zone ",
  "Trackside LED",
  "FIA Medical",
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
    this.cube = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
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
      if (ud.bodyMeshes || ud.updateTelemetry || ud.setHeadlights || ud.setBrakeGlow || ud.flex || ud.isAICar) {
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
      this.filtered = pmrem.fromCubemap(this.cube.texture, this.filtered);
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
    // Frame-phase stagger: avoid running PMREM convolution on the exact same frame as a Cascade-1 sunFar shadow update.
    if (deferFilter && this._liveReady && this._liveFace === 5) {
      this.applyTexture(this.liveFiltered?.texture ?? null);
      return true;
    }
    // Guarantee PaintProbe never renders on two consecutive live frames (< 250ms apart) once warm:
    // lets Wing Mirrors & Wet Planar Reflections take alternating frames with ZERO collisions & ZERO starvation!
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
    this._probeSkipNext = true;
    if (Number.isFinite(timeSec)) this._lastLiveFaceT = timeSec;
    if (!this.liveCube) {
      this.liveCube = new THREE.WebGLCubeRenderTarget(128, {
        type: THREE.HalfFloatType,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
      this.liveCamera = new THREE.CubeCamera(0.1, 2000, this.liveCube);
      this.liveCamera.layers.set(PROBE_LAYER);
      this.liveCamera.layers.enable(REFLECT_CAR_LAYER);
      this.livePmrem = pmrem;
      this._ownsLivePmrem = false;
    }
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
      if (scene.userData && Number.isFinite(timeSec)) scene.userData._probeSteppedAt = timeSec;
      this._liveFace++;
      if (this._liveFace >= 6) {
        this._liveFace = 0;
        this.liveCube.texture.needsPMREMUpdate = true;
        this.liveFiltered = this.livePmrem.fromCubemap(this.liveCube.texture, this.liveFiltered);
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

// Boot-baked 256×256 world-XZ circuit floodlight irradiance map (RGBA8, LinearFilter):
// eliminates vertex Mach banding and lights all walls, Armco, kerbs, grandstands,
// pit garages, skidmarks & cars at night with zero extra PointLights (0.00 ms daytime).
function bakeCircuitLightMap(sources) {
  if (!sources || !sources.length) {
    return { tex: getFallbackCircuitLightMap(), minX: 0, minZ: 0, invSpanX: 0, invSpanZ: 0, owned: false };
  }
  const N = 256;
  const pad = 42.0;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < sources.length; i++) {
    const p = sources[i].pos;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  minX -= pad; maxX += pad;
  minZ -= pad; maxZ += pad;
  const spanX = Math.max(1.0, maxX - minX);
  const spanZ = Math.max(1.0, maxZ - minZ);
  const invSpanX = 1.0 / spanX;
  const invSpanZ = 1.0 / spanZ;
  const accum = new Float32Array(N * N * 3);
  const rgba = new Uint8Array(N * N * 4);
  const maxR = 26.0;
  const maxR2 = maxR * maxR;
  const dy = -14.0;
  const dy2 = dy * dy;
  const horizMax = Math.sqrt(Math.max(1.0, maxR2 - dy2));
  const boxOf = (src) => [
    Math.max(0, Math.floor((src.pos.x - horizMax - minX) * invSpanX * N)),
    Math.min(N - 1, Math.ceil((src.pos.x + horizMax - minX) * invSpanX * N)),
    Math.max(0, Math.floor((src.pos.z - horizMax - minZ) * invSpanZ * N)),
    Math.min(N - 1, Math.ceil((src.pos.z + horizMax - minZ) * invSpanZ * N)),
  ];
  const boxes = sources.map(boxOf);
  /** Add one lamp to the texels ix0..ix1, iz0..iz1 that it reaches. */
  const splat = (sIdx, bx0, bx1, bz0, bz1) => {
    const src = sources[sIdx];
    const sx = src.pos.x, sz = src.pos.z;
    const nx = src.normal.x, ny = src.normal.y, nz = src.normal.z;
    const lv = src.level;
    const cr = src.color.r * lv, cg = src.color.g * lv, cb = src.color.b * lv;
    const box = boxes[sIdx];
    const ix0 = Math.max(bx0, box[0]), ix1 = Math.min(bx1, box[1]);
    const iz0 = Math.max(bz0, box[2]), iz1 = Math.min(bz1, box[3]);

    for (let iz = iz0; iz <= iz1; iz++) {
      const wz = minZ + ((iz + 0.5) / N) * spanZ;
      const dz = wz - sz;
      const dz2 = dz * dz;
      const row = iz * N;
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = minX + ((ix + 0.5) / N) * spanX;
        const dx = wx - sx;
        const h2 = dx * dx + dz2;
        const d2 = h2 + dy2;
        if (d2 >= maxR2) continue;
        const inv = 1.0 / Math.sqrt(d2);
        const ndot = (dx * nx + dy * ny + dz * nz) * inv;
        const beam = THREE.MathUtils.smoothstep(ndot, 0.56, 0.96) * 0.92 + 0.08 * Math.exp(-h2 / 85.0);
        const falloff = 1.0 - d2 / maxR2;
        const spill = beam * (-dy * inv) * falloff * falloff * 3050.0 / (95.0 + d2);
        const o = (row + ix) * 3;
        accum[o] += cr * spill;
        accum[o + 1] += cg * spill;
        accum[o + 2] += cb * spill;
      }
    }
  };
  const invEncode = 255.0 / 8.0;
  const fill = (x0, x1, z0, z1) => {
    for (let iz = z0; iz <= z1; iz++) accum.fill(0, (iz * N + x0) * 3, (iz * N + x1 + 1) * 3);
    for (let s = 0; s < sources.length; s++) if (sources[s].level > 0) splat(s, x0, x1, z0, z1);
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const o3 = (iz * N + ix) * 3;
      const o4 = (iz * N + ix) * 4;
      rgba[o4] = Math.min(255, Math.round(accum[o3] * invEncode));
      rgba[o4 + 1] = Math.min(255, Math.round(accum[o3 + 1] * invEncode));
      rgba[o4 + 2] = Math.min(255, Math.round(accum[o3 + 2] * invEncode));
      rgba[o4 + 3] = 255;
    }
  };
  fill(0, N - 1, 0, N - 1);
  const tex = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  /** Work out again what lies under one mast whose lamp changed. */
  const relight = (sIdx) => {
    fill(...boxes[sIdx]);
    tex.needsUpdate = true;
  };
  return { tex, minX, minZ, invSpanX, invSpanZ, owned: true, relight };
}

// Bake diffuse irradiance from the panel positions and normals into each
// road, verge and kerb vertex. Drivers can see the next lit bend before
// the two nearby dynamic lights begin lighting the car there.
function bakeCircuitLight(scene, trackMats, sources, strength) {
  const {asphaltMat, grassMat, kerbMat} = trackMats;
  const receivers = new Set([asphaltMat, grassMat, kerbMat].filter(m => m?.isMeshStandardMaterial));
  if (!receivers.size) return null;
  const point = new THREE.Vector3(), ray = new THREE.Vector3();
  const reach = sources.map(() => []); // per mast: the vertices it lights, one list per mesh
  scene.traverse(mesh => {
    if (!mesh.isMesh || !receivers.has(mesh.material)) return;
    const geometry = mesh.geometry;
    if (geometry.hasAttribute("apexPoleRGB")) return;
    mesh.updateWorldMatrix(true, false);
    const vertices = geometry.getAttribute("position");
    const rgb = new Uint8Array(vertices.count * 3);
    const lit = sources.map(() => []);
    const shade = (i, note) => {
      point.fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld);
      let r = 0, g = 0, b = 0;
      for (let s = 0; s < sources.length; s++) {
        const source = sources[s];
        ray.subVectors(point, source.pos);
        const d2 = ray.lengthSq();
        if (ray.y >= 0 || d2 >= 28*28) continue;
        if (note) lit[s].push(i);
        else if (source.level <= 0) continue;
        const inv = 1 / Math.sqrt(d2);
        const beam = THREE.MathUtils.smoothstep(ray.dot(source.normal)*inv, 0.56, 0.96);
        const falloff = 1 - d2/(28*28);
        const spill = source.level * beam * (-ray.y * inv) * falloff*falloff * 2850 / (100 + d2);
        r += source.color.r * spill;
        g += source.color.g * spill;
        b += source.color.b * spill;
      }
      rgb[i*3] = Math.min(255, Math.round(32*r));
      rgb[i*3+1] = Math.min(255, Math.round(32*g));
      rgb[i*3+2] = Math.min(255, Math.round(32*b));
    };
    for (let i = 0; i < vertices.count; ++i) shade(i, true);
    const attribute = new THREE.BufferAttribute(rgb, 3, true);
    geometry.setAttribute("apexPoleRGB", attribute);
    lit.forEach((list, s) => { if (list.length) reach[s].push({ list: Uint32Array.from(list), shade, attribute }); });
  });
  const relight = (s) => {
    for (const { list, shade, attribute } of reach[s]) {
      for (let k = 0; k < list.length; k++) shade(list[k], false);
      // the lap closes on itself: send the stretches on either side of a long gap by themselves
      let from = 0;
      for (let k = 1; k <= list.length; k++) if (k === list.length || list[k] - list[k - 1] > 4000) {
        attribute.addUpdateRange(list[from] * 3, (list[k - 1] - list[from] + 1) * 3);
        from = k;
      }
      attribute.needsUpdate = true;
    }
  };

  for (const mat of receivers) {
    const compile = mat.onBeforeCompile, key = mat.customProgramCacheKey();
    const diffScale = mat && mat === grassMat ? " * 0.11" : "";
    const specLift = mat === asphaltMat
      ? "\nfloat pNdv = clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0);\nreflectedLight.directSpecular += vApexPole * (0.025 + 0.075 * pow(1.0 - pNdv, 3.0)) * (1.15 - roughnessFactor) * (0.75 + 0.50 * clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0));"
      : "";
    mat.customProgramCacheKey = () => key + "/circuit-spill";
    mat.onBeforeCompile = function(shader, renderer) {
      compile.call(this, shader, renderer);
      shader.uniforms.apexLampStrength = strength;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec3 apexPoleRGB;
          varying vec3 vApexPole;
          uniform float apexLampStrength;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vApexPole = apexPoleRGB * (apexLampStrength * (255.0 / 32.0));`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\n#define APEX_HAS_POLE_VTX 1\nvarying vec3 vApexPole;")
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          reflectedLight.directDiffuse += vApexPole${diffScale} * material.diffuseColor * RECIPROCAL_PI;${specLift}`);
    };
  }
  return relight;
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
    this.headlights = 0;
    this.conditionKey = "golden";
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
    this._poleLights = [];
    this._circuitLightMap = null;
    WORLD_ATMO.uCircuitLightMap.value = getFallbackCircuitLightMap();
    WORLD_ATMO.uCircuitBounds.value.set(0, 0, 0, 0);
    WORLD_ATMO.uNightLampStrength.value = 0.0;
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
    this.sun.shadow.radius = 1.6;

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

    // ---- Upgraded dual wide + focused long-throw motorsport LED headlights
    this.heads = [];
    // Wide low-beam flood pair (shader-sharpened night LED beam cutoff via uNightDarken)
    for (const x of [-0.38, 0.38]) {
      const s = new THREE.SpotLight(0xfff5e4, 0, 160, 1.05, 1.0, 1.70);
      s.position.set(x, 0.46, 1.75);
      s.target.position.set(x * 4.2, -0.45, 42);
      car.add(s);
      s.target.userData.isLightTarget = true;
      car.add(s.target);
      this.heads.push(s);
    }
    // Focused long-throw high-beam center spot (cuts cleanly down long straights;
    // keep castShadow=false so NUM_SPOT_LIGHT_SHADOWS stays 0 across all ~90 PBR shaders for fast D3D11 boot & 120+ FPS!)
    const highBeam = new THREE.SpotLight(0xeef7ff, 0, 260, 0.52, 1.0, 1.50);
    highBeam.position.set(0, 0.52, 1.88);
    highBeam.target.position.set(0, -0.35, 84);
    highBeam.castShadow = false;
    highBeam.target.userData.isLightTarget = true;
    car.add(highBeam);
    car.add(highBeam.target);
    this.heads.push(highBeam);
    this._headHomes = this.heads.map((h) => ({ pos: h.position.clone(), target: h.target.position.clone() }));
    this._workOn = false;
    this._workT = 0; // seconds since the lamps were handed over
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
    this._focus = new THREE.Vector3();
    this._farFocus = new THREE.Vector3();
    this._farSnapPos = new THREE.Vector3();
    this._lastFarSnap = new THREE.Vector3(Infinity, Infinity, Infinity);
    this._farShadowDir = new THREE.Vector3();
    this._lastFarParked = null;
    this._lastFarCond = null;
    this._lastFarUpdateT = -Infinity;
    this._farInitialized = false;
    this._heroSnapPos = new THREE.Vector3();
    this._heroShadowDir = new THREE.Vector3();
    this._heroInitialized = false;
    this._headShadowActive = false;
    this._localShade = 0.0;
    this._lastShadeT = NaN;
    this.localShade = 0.0;
    this._qualityTier = 0;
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
    if (track) this._buildPoles();
    this._applyShadowFlags();
    this._drawOnce();
    this._tagProbeLayer();

    if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color();
    this.update();
    this._inCtor = false;
    // Bake only the first requested sky, after the saved preset is applied.
    this._initPMREM();
  }

  /**
   * Optional FrameBudget quality tier selector (zero shader recompiles, zero allocations):
   *   0 = ultra (full 22-step clouds, 36 Hz PaintProbe, 8m Cascade-1)
   *   1 = high/fastSky (7-step clouds, ~22 Hz PaintProbe, 12m Cascade-1)
   *   2 = performance (7-step clouds, ~12 Hz PaintProbe, 16m Cascade-1, tighter shadow radius)
   */
  setQualityTier(tier = 0) {
    const t = tier >= 2 ? 2 : tier >= 1 ? 1 : 0;
    this._qualityTier = t;
    if (this.domeUniforms?.uFastSky) {
      this.domeUniforms.uFastSky.value = (this._externalFastSky || t >= 1) ? 1.0 : 0.0;
    }
    if (this.sun?.shadow) {
      this.sun.shadow.radius = t >= 2 ? 1.2 : 1.6;
    }
    return t;
  }

  get qualityTier() {
    return this._qualityTier;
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
    this._probe?.collectReceivers(root);
  }

  _initPMREM() {
    if (!this.renderer || typeof THREE.PMREMGenerator !== "function") return;
    if (this.renderer.extensions && !this.renderer.extensions.has("EXT_color_buffer_float") &&
        !this.renderer.extensions.has("EXT_color_buffer_half_float")) return;
    try {
      this._pmrem = new THREE.PMREMGenerator(this.renderer);
      this._envScene = new THREE.Scene();
      const envSphere = new THREE.Mesh(
        new THREE.SphereGeometry(20, 32, 18),
        new THREE.ShaderMaterial({
          uniforms: this.domeUniforms,
          defines: { BAKE_ENV: 1, STEPS: 7 },
          vertexShader: DOME_VERT,
          fragmentShader: DOME_FRAG,
          side: THREE.BackSide,
          depthWrite: false,
        }),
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
    if (this.heads?.[2]?.shadow) {
      this.heads[2].shadow.map?.dispose();
      this.heads[2].shadow.map = null;
      this._headShadowActive = false;
      this.heads[2].shadow.needsUpdate = true;
    }
    if (WORLD_ATMO.uCloudNoise.value) WORLD_ATMO.uCloudNoise.value.needsUpdate = true;
    if (WORLD_ATMO.uCloudShadowMap.value) WORLD_ATMO.uCloudShadowMap.value.needsUpdate = true;
    if (this._circuitLightMap) this._circuitLightMap.needsUpdate = true;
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
      rt = this._pmrem.fromScene(this._envScene, 0.013);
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
   * The reflection map on the paint has two sizes (256 px parked, 128 px driving) and each has its
   * own programs. So have the casters in the shadow maps, and the mountains when clouds cover them.
   * `toScreen`: the scene goes straight to the screen, without post effects, which takes a set of its own.
   */
  *queuePrograms(cam, roots = [this.scene], toScreen = false, batch = 6) {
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
        if (o.userData.setCloudCover) pairs.set(key + "clouds", [o, m, m.blending === THREE.NormalBlending ? THREE.CustomBlending : THREE.NormalBlending]);
      }
    };
    for (const root of roots) root.traverse(collect);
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
    for (const [size, onScreen] of [[256, false], [128, false], [256, true], [128, true]]) {
      if (onScreen && !toScreen) continue;
      const map = Object.assign(new THREE.Texture({ width: size * 3, height: size * 4 }), { mapping: THREE.CubeUVReflectionMapping });
      const todo = [...pairs.values()].filter(([, m]) => size === 256 || probe.coats.has(m));
      for (let k = 0; k < todo.length;) {
        quietly(() => {
          probe.applyTexture(map);
          for (const enough = r.info.programs.length + batch; k < todo.length && r.info.programs.length < enough; k++) ask(todo[k][0], todo[k][1], cam, todo[k][2]);
        }, onScreen);
        yield;
      }
    }
    // A pass over the casters that asks instead of drawing: only the engine knows which depth material each of them gets
    const shadows = r.shadowMap, draw = r.renderBufferDirect, auto = shadows.autoUpdate, pending = shadows.needsUpdate;
    const suns = [this.sun, this.sunFar].filter(Boolean), asked = new Set(), culled = [], hidden = [];
    quietly(() => {
      try {
        scene.fog = null;
        scene.traverse((o) => { // also what is hidden or outside the light's box at this moment
          if (o.isLight) return;
          if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
          if (!o.visible) { hidden.push(o); o.visible = true; }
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
    yield;
  }

  /**
   * Pre-bake all discrete weather PMREM cubemaps, pin PMREMGenerator's internal
   * PMREM.Background shader so its refcount never drops to 0 (preventing runtime
   * linkProgram/deleteProgram churn & ANGLE D3D11 glGetProgramiv races), and
   * precompile PROBE_LAYER materials under NoToneMapping so live PaintProbe faces
   * never link a shader mid-drive or on weather toggle.
   */
  /**
   * Async variant of prewarmPresets() that compiles PROBE_LAYER materials in parallel
   * via WebGLRenderer.compileAsync (KHR_parallel_shader_compile) during boot.
   */
  async prewarmPresetsAsync(cam) {
    if (!this.renderer || typeof this.renderer.compile !== "function") return;
    const prevA = this._A, prevB = this._B, prevU = this._u;
    const prevActiveEnvId = this._activeEnvId;
    const prevEnv = this.scene.environment;
    const prevTone = this.renderer.toneMapping;
    const prevRT = this.renderer.getRenderTarget?.() ?? null;
    const prevFace = this.renderer.getActiveCubeFace?.() ?? 0;
    const prevMip = this.renderer.getActiveMipmapLevel?.() ?? 0;
    const prevTop = this.domeUniforms.topColor.value.clone();
    const prevHorizon = this.domeUniforms.horizonColor.value.clone();
    const prevBottom = this.domeUniforms.bottomColor.value.clone();
    const prevFog = this.domeUniforms.fogColor.value.clone();
    const prevGlow = this.domeUniforms.glowColor.value.clone();
    const prevCloudTint = this.domeUniforms.cloudTint.value.clone();
    const prevCloudShadow = this.domeUniforms.cloudShadow.value.clone();
    const prevGlowAmt = this.domeUniforms.glowAmount.value;
    const prevDisc = this.domeUniforms.discVis.value;
    const prevCloudCov = this.domeUniforms.cloudCover.value;
    const prevCirrus = this.domeUniforms.cirrusCover.value;
    const prevStars = this.domeUniforms.starVis.value;
    const prevPole = this.domeUniforms.poleVis.value;
    const prevHazeBoost = this.domeUniforms.hazeBoost.value;
    const prevSunDir = this.domeUniforms.sunDir.value.clone();

    const probeCam = new THREE.PerspectiveCamera(90, 1, 0.1, 2200);
    probeCam.layers.set(PROBE_LAYER);
    probeCam.layers.enable(REFLECT_CAR_LAYER);
    if (cam) probeCam.position.copy(cam.position);

    try {
      if (this._pmrem && this._envScene) {
        const pinBgKeeper = () => {
          const sampleRT = this._envCache.values().next().value ?? null;
          if (!this._pmremBgKeep || !sampleRT) return false;
          this.renderer.setRenderTarget(sampleRT);
          if ("toneMapping" in this.renderer) this.renderer.toneMapping = THREE.NoToneMapping;
          this.renderer.compile(this._pmremBgKeep, probeCam);
          return true;
        };
        let pinned = pinBgKeeper();
        const U = this.domeUniforms;
        for (let i = 0; i < ORDER.length; i++) {
          const key = ORDER[i];
          if (!key || !COND[key] || this._envCache.has(i)) continue;
          const C = COND[key];
          this._A = this._B = C;
          this._u = 0;
          const el = C.el * DEG, azr = C.az * DEG;
          U.topColor.value.set(C.skyTop);
          U.horizonColor.value.set(C.skyHorizon);
          U.bottomColor.value.set(C.skyBottom);
          U.fogColor.value.set(C.fog);
          U.glowColor.value.set(C.glowC);
          U.cloudTint.value.set(C.cloudTint);
          U.cloudShadow.value.set(C.cloudShadow);
          U.glowAmount.value = C.haze;
          U.discVis.value = C.disc;
          U.cloudCover.value = C.cloudCover;
          U.cirrusCover.value = C.cirrusCover;
          U.starVis.value = C.stars;
          U.poleVis.value = C.pole;
          U.hazeBoost.value = C.atmoHaze ?? 0;
          U.sunDir.value.set(
            Math.cos(azr) * Math.cos(el),
            Math.sin(el),
            Math.sin(azr) * Math.cos(el),
          ).normalize();
          this._syncEnvMap(i, false);
          if (!pinned) pinned = pinBgKeeper();
        }
      }

      const probeRT = this._probe?.liveCube ?? this._probe?.cube ?? this._envCache.values().next().value ?? null;
      if (probeRT) {
        this.renderer.setRenderTarget(probeRT, 0, 0);
        if ("toneMapping" in this.renderer) this.renderer.toneMapping = THREE.NoToneMapping;
        if (typeof this.renderer.compileAsync === "function") {
          await this.renderer.compileAsync(this.scene, probeCam);
        } else {
          this.renderer.compile(this.scene, probeCam);
        }
      }
    } catch {
      // Non-fatal: headless/mock renderers without full WebGL targets skip safely.
    } finally {
      this._A = prevA;
      this._B = prevB;
      this._u = prevU;
      this._activeEnvId = prevActiveEnvId;
      this.scene.environment = prevEnv;
      this.domeUniforms.topColor.value.copy(prevTop);
      this.domeUniforms.horizonColor.value.copy(prevHorizon);
      this.domeUniforms.bottomColor.value.copy(prevBottom);
      this.domeUniforms.fogColor.value.copy(prevFog);
      this.domeUniforms.glowColor.value.copy(prevGlow);
      this.domeUniforms.cloudTint.value.copy(prevCloudTint);
      this.domeUniforms.cloudShadow.value.copy(prevCloudShadow);
      this.domeUniforms.glowAmount.value = prevGlowAmt;
      this.domeUniforms.discVis.value = prevDisc;
      this.domeUniforms.cloudCover.value = prevCloudCov;
      this.domeUniforms.cirrusCover.value = prevCirrus;
      this.domeUniforms.starVis.value = prevStars;
      this.domeUniforms.poleVis.value = prevPole;
      this.domeUniforms.hazeBoost.value = prevHazeBoost;
      this.domeUniforms.sunDir.value.copy(prevSunDir);
      if ("toneMapping" in this.renderer) this.renderer.toneMapping = prevTone;
      this.renderer.setRenderTarget?.(prevRT, prevFace, prevMip);
    }
  }

  prewarmPresets(cam) {
    if (!this.renderer || typeof this.renderer.compile !== "function") return;
    const prevA = this._A, prevB = this._B, prevU = this._u;
    const prevActiveEnvId = this._activeEnvId;
    const prevEnv = this.scene.environment;
    const prevTone = this.renderer.toneMapping;
    const prevRT = this.renderer.getRenderTarget?.() ?? null;
    const prevFace = this.renderer.getActiveCubeFace?.() ?? 0;
    const prevMip = this.renderer.getActiveMipmapLevel?.() ?? 0;
    const prevTop = this.domeUniforms.topColor.value.clone();
    const prevHorizon = this.domeUniforms.horizonColor.value.clone();
    const prevBottom = this.domeUniforms.bottomColor.value.clone();
    const prevFog = this.domeUniforms.fogColor.value.clone();
    const prevGlow = this.domeUniforms.glowColor.value.clone();
    const prevCloudTint = this.domeUniforms.cloudTint.value.clone();
    const prevCloudShadow = this.domeUniforms.cloudShadow.value.clone();
    const prevGlowAmt = this.domeUniforms.glowAmount.value;
    const prevDisc = this.domeUniforms.discVis.value;
    const prevCloudCov = this.domeUniforms.cloudCover.value;
    const prevCirrus = this.domeUniforms.cirrusCover.value;
    const prevStars = this.domeUniforms.starVis.value;
    const prevPole = this.domeUniforms.poleVis.value;
    const prevHazeBoost = this.domeUniforms.hazeBoost.value;
    const prevSunDir = this.domeUniforms.sunDir.value.clone();

    const probeCam = new THREE.PerspectiveCamera(90, 1, 0.1, 2200);
    probeCam.layers.set(PROBE_LAYER);
    probeCam.layers.enable(REFLECT_CAR_LAYER);
    if (cam) probeCam.position.copy(cam.position);

    try {
      // 1. Pin PMREM.Background program & pre-bake all 5 static weather presets.
      if (this._pmrem && this._envScene) {
        const pinBgKeeper = () => {
          const sampleRT = this._envCache.values().next().value ?? null;
          if (!this._pmremBgKeep || !sampleRT) return false;
          this.renderer.setRenderTarget(sampleRT);
          if ("toneMapping" in this.renderer) this.renderer.toneMapping = THREE.NoToneMapping;
          this.renderer.compile(this._pmremBgKeep, probeCam);
          return true;
        };
        let pinned = pinBgKeeper();
        const U = this.domeUniforms;
        for (let i = 0; i < ORDER.length; i++) {
          const key = ORDER[i];
          if (!key || !COND[key] || this._envCache.has(i)) continue;
          const C = COND[key];
          this._A = this._B = C;
          this._u = 0;
          const el = C.el * DEG, azr = C.az * DEG;
          U.topColor.value.set(C.skyTop);
          U.horizonColor.value.set(C.skyHorizon);
          U.bottomColor.value.set(C.skyBottom);
          U.fogColor.value.set(C.fog);
          U.glowColor.value.set(C.glowC);
          U.cloudTint.value.set(C.cloudTint);
          U.cloudShadow.value.set(C.cloudShadow);
          U.glowAmount.value = C.haze;
          U.discVis.value = C.disc;
          U.cloudCover.value = C.cloudCover;
          U.cirrusCover.value = C.cirrusCover;
          U.starVis.value = C.stars;
          U.poleVis.value = C.pole;
          U.hazeBoost.value = C.atmoHaze ?? 0;
          U.sunDir.value.set(
            Math.cos(azr) * Math.cos(el),
            Math.sin(el),
            Math.sin(azr) * Math.cos(el),
          ).normalize();
          this._syncEnvMap(i, false);
          if (!pinned) pinned = pinBgKeeper();
        }
      }

      // 2. Precompile PROBE_LAYER materials under PaintProbe's NoToneMapping + Linear RT state.
      const probeRT = this._probe?.liveCube ?? this._probe?.cube ?? this._envCache.values().next().value ?? null;
      if (probeRT) {
        this.renderer.setRenderTarget(probeRT, 0, 0);
        if ("toneMapping" in this.renderer) this.renderer.toneMapping = THREE.NoToneMapping;
        this.renderer.compile(this.scene, probeCam);
      }
    } catch {
      // Non-fatal: headless/mock renderers without full WebGL targets skip safely.
    } finally {
      this._A = prevA;
      this._B = prevB;
      this._u = prevU;
      this._activeEnvId = prevActiveEnvId;
      this.scene.environment = prevEnv;
      this.domeUniforms.topColor.value.copy(prevTop);
      this.domeUniforms.horizonColor.value.copy(prevHorizon);
      this.domeUniforms.bottomColor.value.copy(prevBottom);
      this.domeUniforms.fogColor.value.copy(prevFog);
      this.domeUniforms.glowColor.value.copy(prevGlow);
      this.domeUniforms.cloudTint.value.copy(prevCloudTint);
      this.domeUniforms.cloudShadow.value.copy(prevCloudShadow);
      this.domeUniforms.glowAmount.value = prevGlowAmt;
      this.domeUniforms.discVis.value = prevDisc;
      this.domeUniforms.cloudCover.value = prevCloudCov;
      this.domeUniforms.cirrusCover.value = prevCirrus;
      this.domeUniforms.starVis.value = prevStars;
      this.domeUniforms.poleVis.value = prevPole;
      this.domeUniforms.hazeBoost.value = prevHazeBoost;
      this.domeUniforms.sunDir.value.copy(prevSunDir);
      if ("toneMapping" in this.renderer) this.renderer.toneMapping = prevTone;
      this.renderer.setRenderTarget?.(prevRT, prevFace, prevMip);
    }
  }

  _buildSky() {
    this.domeUniforms = {
      cloudNoise: { value: WORLD_ATMO.uCloudNoise.value },
      uCloudShadowMap: WORLD_ATMO.uCloudShadowMap,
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
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.domeUniforms,
      defines: { STEPS: 22 },
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_R, 48, 24), mat);
    // Solid scenery masks the sky. Under low cloud the distant ridges are
    // composited into the same sky samples immediately after the dome pass.
    this._ranges = [];
    this.scene.traverse(mesh => {
      if (mesh.userData.setCloudCover) this._ranges.push(mesh.userData.setCloudCover);
    });
    this.dome.renderOrder = 900;
    this.dome.frustumCulled = false;
    this.scene.add(this.dome);
    this.scene.userData.apexSky = this.dome;
    this.scene.userData.setFastSky = (fast) => {
      this._externalFastSky = Boolean(fast);
      this.domeUniforms.uFastSky.value = (this._externalFastSky || this._qualityTier >= 1) ? 1.0 : 0.0;
    };

    // Subtle soft atmospheric lens veil sprite (primary crisp HDR solar disc
    // lives inside DOME_FRAG so clouds naturally occlude it with silver lining).
    this._haloTex = radialTex([
      [0, "rgba(255,255,255,0.52)"],
      [0.24, "rgba(255,250,238,0.16)"],
      [0.62, "rgba(255,244,224,0.03)"],
      [1, "rgba(255,240,210,0)"],
    ]);
    const discTex = radialTex([
      [0, "rgba(255,255,255,0.55)"],
      [0.42, "rgba(255,250,238,0.22)"],
      [1, "rgba(255,245,220,0)"],
    ]);
    const sprite = (map, scale) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map, transparent: true, opacity: 1, blending: THREE.AdditiveBlending,
        depthWrite: false, fog: false, toneMapped: false,
      }));
      s.scale.set(scale, scale, 1);
      this.scene.add(s);
      return s;
    };
    this.sunDisc = sprite(discTex, 29);
    this.sunHalo = sprite(this._haloTex, 180);
  }

  // Reuse the terrain-checked masts from buildAmbience. Each panel supplies
  // a surface light and a camera-facing halo. Only the two nearest panels
  // need dynamic lights, and all halos share one instanced draw.
  _buildPoles() {
    const faces = this.scene.getObjectByName("Circuit floodlights");
    if (!faces?.isInstancedMesh || !faces.count) return;
    this.poleHeadMat = faces.material;
    faces.geometry.computeBoundingSphere();
    const center = faces.geometry.boundingSphere.center;
    const panelNormal = new THREE.Vector3().fromBufferAttribute(faces.geometry.getAttribute("normal"), 0);
    const m = new THREE.Matrix4();
    faces.updateWorldMatrix(true, false);
    const mat = new THREE.ShaderMaterial({
      uniforms: { strength: { value:0 }, panelNormal: { value:panelNormal } },
      vertexShader: /* glsl */ `
        uniform vec3 panelNormal;
        varying vec2 vUV;
        varying vec3 vLamp;
        void main() {
          vec4 p = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);
          vUV = uv * 2.0 - 1.0;
          // The billboard faces the eye but the fixture does not. Dim
          // across the side and hide the glare behind its steel housing.
          vec3 normalEye = normalize(mat3(modelViewMatrix * instanceMatrix) * panelNormal);
          float facing = dot(normalEye, normalize(-p.xyz));
          vLamp = instanceColor * (1.0 - smoothstep(180., 600., -p.z))
                * smoothstep(-.08, .60, facing);
          p.xy += position.xy;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        uniform float strength;
        varying vec2 vUV;
        varying vec3 vLamp;
        void main() {
          float r2 = dot(vUV,vUV);
          float falloff = exp(-r2 * 6.0) * .12 + exp(-r2 * 42.) * .43;
          gl_FragColor = vec4(vLamp * strength * falloff,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      fog:false, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
    });
    const halos = new THREE.InstancedMesh(new THREE.PlaneGeometry(16,16), mat, faces.count);
    halos.name = "Floodlight glow";
    halos.layers.enable(REFLECT_CAR_LAYER);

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
          float coneLen = pow(clamp(vConeH, 0.0, 1.0), 2.5) * (1.0 - smoothstep(0.93, 1.0, vConeH));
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
      const pos = center.clone().applyMatrix4(m);
      const color = new THREE.Color(i % 2 ? 0xdfedff : 0xf4eee4);
      // Set the source just in front of the panel, clear of its housing.
      const normal = panelNormal.clone().transformDirection(m);
      pos.addScaledVector(normal, .38);
      this._poleLampPos.push({pos, color, normal, distance:Infinity, level:1, down:false, lamp:1});
      halos.setMatrixAt(i, m.setPosition(pos));
      halos.setColorAt(i,color);

      beamDir.copy(normal).addScaledVector(coneDown, 0.85).normalize();
      coneQuat.setFromUnitVectors(coneDown, beamDir);
      coneM.compose(pos, coneQuat, coneScale);
      floodCones.setMatrixAt(i, coneM);
      floodCones.setColorAt(i, color);
    }
    halos.instanceMatrix.needsUpdate = true;
    if (halos.instanceColor) halos.instanceColor.needsUpdate = true;
    halos.computeBoundingSphere();
    floodCones.instanceMatrix.needsUpdate = true;
    if (floodCones.instanceColor) floodCones.instanceColor.needsUpdate = true;
    floodCones.computeBoundingSphere();

    this._relightRoad = bakeCircuitLight(this.scene, this.trackMats, this._poleLampPos, mat.uniforms.strength);
    const bakedMap = bakeCircuitLightMap(this._poleLampPos);
    this._relightMap = bakedMap.relight ?? null;
    // Every lamp has its own brightness (1 lit, 0 dead) on the panels: a falling mast flickers and dies there
    this._lampAttr = faces.geometry.getAttribute("aLamp") ?? null;
    this._lampVersion = this._lampAttr?.version ?? 0;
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
    this._relightRoad?.(index);
    this._relightMap?.(index);
  }

  _followLamps() {
    const lamps = this._lampAttr;
    if (!lamps || lamps.version === this._lampVersion) return;
    this._lampVersion = lamps.version;
    for (let i = 0; i < this._poleLampPos.length; i++) {
      const source = this._poleLampPos[i], v = THREE.MathUtils.clamp(Math.round(lamps.getX(i) * 8) / 8, 0, 1);
      if (v === source.lamp) continue;
      source.lamp = v;
      this._setLampLevel(i);
    }
  }

  _lightPoles(p, brightness) {
    if (!this.halos) return;
    this._followLamps();
    this.poleHeadMat.emissiveIntensity = brightness * 6.8;
    this.halos.material.uniforms.strength.value = brightness;
    this.halos.visible = brightness > .02;
    if (this.floodCones) this.floodCones.material.opacity = brightness * 0.055;
    // Keep all pooled PointLights permanently visible (constant NUM_POINT_LIGHTS
    // prevents WebGL shader recompiles when cycling conditions); modulate intensity only.
    if (!this.halos.visible) {
      for (const lamp of this._poleLights) lamp.intensity = 0;
      WORLD_ATMO.uNearestPoleInt.value = 0;
      return;
    }

    let first, second, third;
    for (const source of this._poleLampPos) {
      if (source.level <= 0) continue;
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
      WORLD_ATMO.uNearestPoleInt.value = brightness * first.level * (1.0 - THREE.MathUtils.smoothstep(first.distance, 18, 48));
    } else {
      WORLD_ATMO.uNearestPoleInt.value = 0;
    }
    // Fade before swapping a light slot between adjacent roads at hairpins.
    for (let i = 0; i < this._poleLights.length; ++i) {
      const lamp = this._poleLights[i], source = i === 0 ? first : second;
      if (!source) { lamp.intensity = 0; continue; }
      lamp.position.copy(source.pos);
      lamp.color.copy(source.color);
      const d = source.distance;
      const range = 1 - THREE.MathUtils.smoothstep(d, 14, 30);
      const swap = third ? THREE.MathUtils.smoothstep(third.distance - d, 0, 12) : 1;
      lamp.intensity = 175 * source.level * brightness * (1.0 - 0.35 * this.wetness) * range * swap;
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
        !this._shadowDir.equals(this._dir) || !this._shadowView.equals(view) ||
        !this._shadowCar.equals(this.car.position) || !this._shadowPose.equals(this.car.quaternion)) {
      shadow.needsUpdate = true;
      this._shadowVersion = version;
      this._lastShadowHalf = this._shadowHalf;
      this._shadowDir.copy(this._dir);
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
      const paceInterval = this._qualityTier >= 2 ? 0.083 : (this._qualityTier === 1 ? 0.045 : 0.028);
      this._probe.stepLive(this.renderer, this.scene, this.sun, this.sunFar, this._pmrem, this.car.position, envId, idle, timeSec, deferFilter, paceInterval);
    } catch {
      // Keep the sky IBL if the GPU cannot allocate a half-float cubemap.
      this._probe?.dispose();
      this._probe = null;
      this._probeFailed = true;
    }
  }

  /** L key: auto → golden hour → midday → overcast → wet → night → auto. */
  cycle() {
    this.override = ORDER[(ORDER.indexOf(this.override) + 1) % ORDER.length];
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

  _mix(k) {
    return this._c1.set(this._A[k]).lerp(this._c2.set(this._B[k]), this._u);
  }

  /**
   * A wreck with a crew around it: the car's own lamps go out and a floodlight on a mast takes over, two lamps at
   * `from` shining on `at` (world). Call it with nothing to give the car its lamps back. The three SpotLights are
   * moved and never hidden, because another number of lights recompiles every material in the game.
   */
  setWorkLight(from = null, at = null) {
    const on = !!(from && at);
    if (!on && !this._workOn) return;
    const parent = on ? this.scene : this.car;
    for (let i = 0; i < this.heads.length; i++) {
      const h = this.heads[i], home = this._headHomes[i];
      if (h.parent !== parent) { parent.add(h); parent.add(h.target); }
      h.position.copy(on ? from : home.pos);
      h.target.position.copy(on ? at : home.target);
      if (on && i < 2) h.position.x += i ? 0.5 : -0.5;
      h.updateMatrixWorld();
      h.target.updateMatrixWorld();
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
      domKey = this.override;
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
    this.currentExposure = this._f("exposure");
    this.bloomStrength = this._f("bloomStrength");
    this.bloomThreshold = this._f("bloomThreshold");

    // Atmosphere: fog + background lock
    this._cFog.copy(this._mix("fog"));
    this.scene.background.copy(this._cFog);
    if (this.scene.fog) {
      this.scene.fog.color.copy(this._cFog);
      this.scene.fog.near = this._f("fogNear");
      this.scene.fog.far = this._f("fogFar");
    }

    this.hemi.color.copy(this._mix("hemiSky"));
    this.hemi.groundColor.copy(this._mix("hemiGround"));
    this.hemi.intensity = this._f("hemiInt");
    this.sun.color.copy(this._mix("sunColor"));
    this.sun.intensity = this._f("sunInt");
    if (this.renderer) this.renderer.toneMappingExposure = this.currentExposure;
    if ("environmentIntensity" in this.scene) this.scene.environmentIntensity = this._f("envInt");

    // Sun / moon direction vector
    const el = this._f("el") * DEG;
    const azr = az * DEG;
    this._dir.set(
      Math.cos(azr) * Math.cos(el),
      Math.sin(el),
      Math.sin(azr) * Math.cos(el),
    ).normalize();

    // Scale Cascade-0, Cascade-1 & Cascade-2 (Hero) normalBias smoothly with sun elevation so grazing sunset shadows stay crisp without Peter-Panning.
    const sunElSin = Math.max(0.32, this._dir.y);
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
    const p = this.car.position;
    if (Math.abs(this._dir.y) > 0.99) this._wUp.set(0, 0, 1);
    else this._wUp.set(0, 1, 0);
    this._lRight.crossVectors(this._wUp, this._dir).normalize();
    this._lUp.crossVectors(this._dir, this._lRight).normalize();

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
    const projZ = this._focus.dot(this._dir);
    const snapX = Math.round(projX / shadowTexel) * shadowTexel;
    const snapY = Math.round(projY / shadowTexel) * shadowTexel;

    this._snapPos
      .copy(this._lRight).multiplyScalar(snapX)
      .addScaledVector(this._lUp, snapY)
      .addScaledVector(this._dir, projZ);

    this.sun.target.position.copy(this._snapPos);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(this._snapPos).addScaledVector(this._dir, 165);

    // ---- Amortized Cascade 1 (Far ±125m): texel-snapped, updated only on >= 8m shift or state change
    if (parked) this._farFocus.copy(p);
    else this._farFocus.set(0, 0, 68).applyQuaternion(this.car.quaternion).add(p);
    const farTexel = (SHADOW_FAR_HALF * 2) / SHADOW_FAR_RES;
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
      !this._farShadowDir.equals(this._dir) ||
      parked !== this._lastFarParked ||
      this.conditionKey !== this._lastFarCond;
    const farDirty = farStateChanged || (farShiftSq >= farDistThreshSq && farTimeReady);
    if (farDirty) {
      this.sunFar.target.position.copy(this._farSnapPos);
      this.sunFar.target.updateMatrixWorld();
      this.sunFar.position.copy(this._farSnapPos).addScaledVector(this._dir, 235);
      this.sunFar.updateMatrixWorld();
      this._lastFarSnap.copy(this._farSnapPos);
      this._farShadowDir.copy(this._dir);
      this._lastFarParked = parked;
      this._lastFarCond = this.conditionKey;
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
    U.topColor.value.copy(this._mix("skyTop"));
    U.horizonColor.value.copy(this._mix("skyHorizon"));
    U.bottomColor.value.copy(this._mix("skyBottom"));
    U.fogColor.value.copy(this._cFog);
    U.glowColor.value.copy(this._mix("glowC"));
    U.cloudTint.value.copy(this._mix("cloudTint"));
    U.cloudShadow.value.copy(this._mix("cloudShadow"));
    U.glowAmount.value = this._f("haze");
    U.discVis.value = this._f("disc");
    U.cloudCover.value = this._f("cloudCover");
    for (const setCover of this._ranges) setCover(U.cloudCover.value, this.dome.renderOrder);
    U.cirrusCover.value = this._f("cirrusCover");
    U.starVis.value = this._f("stars");
    U.uTime.value = t;
    U.sunDir.value.copy(this._dir);

    // ---- Sky lighting for paint, polished metal and surface reflections
    const pf = this._f("pole");
    const disc = this._f("disc");
    const hazeBoostVal = this._f("atmoHaze");
    U.poleVis.value = pf;
    U.hazeBoost.value = hazeBoostVal;

    // Sync shared world-space atmosphere, mood CDL color grading & cloud shadow hub (zero allocations)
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
    WORLD_ATMO.uWetness.value = this.wetness;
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

    // ---- Track surface dynamic wetness (prefer track.js custom updateSurface hook)
    if (typeof this.trackMats?.updateSurface === "function") {
      this.trackMats.updateSurface(this.wetness, t);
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

    // ---- Subtle additive atmospheric sun halo veil (primary HDR disc is in DOME_FRAG)
    // Attenuate gently when dense cumulus/overcast clouds pass across the sun direction so
    // additive solar sprites never burn artificially through thick storm clouds.
    this.sunDisc.visible = this.sunHalo.visible = disc > 0.01;
    if (this.sunDisc.visible) {
      this.sunDisc.position.copy(skyOrigin).addScaledVector(this._dir, SUN_DIST);
      this.sunHalo.position.copy(this.sunDisc.position);
      const cloudCov = U.cloudCover.value;
      let cloudOcc = THREE.MathUtils.smoothstep(cloudCov, 0.48, 0.88) * 0.72;
      const cImg = WORLD_ATMO.uCloudShadowMap?.value?.image;
      if (cImg?.data && cImg.width > 0 && cImg.height > 0 && cloudCov > 0.12) {
        const sunProjScale = 320.0 / Math.max(this._dir.y, 0.24);
        const px = skyOrigin.x + this._dir.x * sunProjScale;
        const pz = skyOrigin.z + this._dir.z * sunProjScale;
        const uRaw = px * 0.00294 + t * 0.0042 + 0.16;
        const vRaw = pz * 0.00294 - t * 0.0016 + 0.60;
        const uFrac = uRaw - Math.floor(uRaw);
        const vFrac = vRaw - Math.floor(vRaw);
        const ix = Math.min(cImg.width - 1, Math.floor(uFrac * cImg.width));
        const iy = Math.min(cImg.height - 1, Math.floor(vFrac * cImg.height));
        const cSample = cImg.data[(iy * cImg.width + ix) * 4] / 255.0;
        const covThresh = Math.min(0.55, Math.max(0.12, 0.16 + cloudCov * 0.44));
        const localShade = THREE.MathUtils.smoothstep(cSample, 1.0 - covThresh - 0.065, 1.0 - covThresh + 0.065);
        cloudOcc = Math.max(cloudOcc, localShade * THREE.MathUtils.smoothstep(cloudCov, 0.18, 0.55) * 0.62);
      }
      const sunCloudVis = Math.max(0.14, 1.0 - cloudOcc);
      this.sunDisc.material.opacity = disc * 0.22 * sunCloudVis;
      this.sunHalo.material.opacity = disc * 0.48 * sunCloudVis;
      this.sunDisc.material.color.copy(this._mix("glowC")).lerp(this._c2.set(0xffffff), 0.55);
      this.sunHalo.material.color.copy(this.sunDisc.material.color);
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
      const cImgCar = WORLD_ATMO.uCloudShadowMap?.value?.image;
      if (cImgCar?.data && cImgCar.width > 0 && cImgCar.height > 0 && cloudActCar > 0.001) {
        const cw = cImgCar.width;
        const ch = cImgCar.height;
        const sunProjCar = 320.0 / Math.max(this._dir.y, 0.24);
        const pxCar = p.x + this._dir.x * sunProjCar;
        const pzCar = p.z + this._dir.z * sunProjCar;
        const uRawCar = pxCar * 0.00294 + t * 0.0042 + 0.16;
        const vRawCar = pzCar * 0.00294 - t * 0.0016 + 0.60;
        const uF = (uRawCar - Math.floor(uRawCar)) * cw - 0.5;
        const vF = (vRawCar - Math.floor(vRawCar)) * ch - 0.5;
        const ix0 = ((Math.floor(uF) % cw) + cw) % cw;
        const iy0 = ((Math.floor(vF) % ch) + ch) % ch;
        const ix1 = (ix0 + 1) % cw;
        const iy1 = (iy0 + 1) % ch;
        const fx = uF - Math.floor(uF);
        const fy = vF - Math.floor(vF);
        const d00 = cImgCar.data[(iy0 * cw + ix0) * 4];
        const d10 = cImgCar.data[(iy0 * cw + ix1) * 4];
        const d01 = cImgCar.data[(iy1 * cw + ix0) * 4];
        const d11 = cImgCar.data[(iy1 * cw + ix1) * 4];
        const cBi = ((d00 + (d10 - d00) * fx) * (1 - fy) + (d01 + (d11 - d01) * fx) * fy) * (1 / 255);
        const covThreshCar = Math.min(0.55, Math.max(0.12, 0.16 + cloudCovCar * 0.44));
        rawShade = THREE.MathUtils.smoothstep(cBi, 1.0 - covThreshCar - 0.065, 1.0 - covThreshCar + 0.065) * cloudActCar * 0.78;
      }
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

    // ---- Car headlights (dual wide + focused high-beam) & car.js headlight hook
    // Keep all 3 SpotLights permanently visible (constant NUM_SPOT_LIGHTS = zero
    // shader recompiles when toggling night/wet/day); modulate intensity only.
    const headLevel = this._f("head");
    this.headlights = headLevel;
    this._workT += Math.min(0.1, Math.max(0, t - this._workLast));
    this._workLast = t;
    this.car?.userData?.setHeadlights?.(this._workOn ? 0 : headLevel);
    if (this._workOn) {
      const flood = headLevel * 34 * Math.min(1, Math.max(0, (this._workT - 0.5) / 0.9)); // the lamps take a moment to warm up
      this.heads[0].intensity = this.heads[1].intensity = flood;
      this.heads[2].intensity = 0;
    } else if (this.heads.length >= 3) {
      this.heads[0].intensity = headLevel * 95; // wide left low-beam (boosted & sharpened in shader at night)
      this.heads[1].intensity = headLevel * 95; // wide right low-beam (boosted & sharpened in shader at night)
      this.heads[2].intensity = headLevel * 195; // focused shadow-casting center high-beam
    } else {
      for (let i = 0; i < this.heads.length; i++) this.heads[i].intensity = headLevel * 95;
    }
    // Publish analytic headlight beam origin & forward axis for physically lit rain & spray scatter
    this._headDir.set(0, -0.032, 1).applyQuaternion(this.car.quaternion).normalize();
    this._headPos.set(0, 0.50, 1.82).applyQuaternion(this.car.quaternion).add(p);
    WORLD_ATMO.uHeadlightPos.value.copy(this._headPos);
    WORLD_ATMO.uHeadlightDir.value.copy(this._headDir);
    WORLD_ATMO.uHeadlightInt.value = this._workOn ? 0 : headLevel;

    // ---- Emissive gantry / trackside glow materials (preserve per-material baseEmissive hierarchy)
    const glowVal = this._f("glow");
    for (let i = 0; i < this.glow.length; i++) {
      const m = this.glow[i];
      const base = m.userData?.baseEmissive ?? 1.0;
      const dayFloor = m.userData?.dayEmissiveFloor ?? 0.35;
      m.emissiveIntensity = base * Math.max(dayFloor, glowVal);
    }

    this._lightPoles(p, pf);
    // The showroom and photo camera orbit a fixed subject. Neither moves
    // its shadow projection or changes the visible driver.
    this._scheduleShadows(idle, parked ? p : skyOrigin);

    // Schedule Cascade-2 (sunHero) & center high-beam SpotLight shadow updates (0 ms daytime / idle cost)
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
    const hbShadow = this.heads[2]?.shadow;
    if (hbShadow) {
      hbShadow.autoUpdate = false;
      if (!hbShadow.map) {
        hbShadow.needsUpdate = true;
        this._headShadowActive = headLevel > 0.15;
      } else if (headLevel > 0.15) {
        if (!idle || this.sun.shadow.needsUpdate || !this._headShadowActive) {
          hbShadow.needsUpdate = true;
        }
        this._headShadowActive = true;
      } else {
        this._headShadowActive = false;
      }
      if (hbShadow.needsUpdate) {
        this.heads[2].updateMatrixWorld();
        this.heads[2].target.updateMatrixWorld();
      }
    }

    this._syncPaintProbe(idle && parked, envId, idle, t, farDirty);
  }
}
