// Race effects read the simulated car and lighting without changing physics.
// All geometry and particles are pooled across frames and replay seeks.
//   • Feathered procedural tire-tread skidmark ribbons (MAX_SKIDS = 1100):
//     vulcanized hot rubber on dry tarmac, translucent water-clearing wake on
//     wet asphalt, earthy dark ruts off-track;
//   • 128×128 multi-octave volumetric-look cloud puff billboards (MAX_SMOKE = 340)
//     with true per-instance linear alpha fading, continuous spin & turbulence
//     for tire smoke, golden-lit off-track gravel roost, and multi-tiered F1
//     wet-weather rooster-tail spray + diffuser vortex mist;
//   • HDR incandescent titanium spark showers (MAX_SPARKS = 160) with ground
//     bounce for chassis impacts, high-speed kerb hits, and floor-plank bottoming;
//   • Automatic gear-change / overrun exhaust backfire pops with dual-layer HDR
//     blue-orange plasma jet, glowing ember burst, rear flash PointLight, and
//     `effects.backfireGlow` (0..1) sync hook for car.js;
//   • 3D atmospheric diagonal rain streaks (MAX_RAIN = 360) wrapping seamlessly
//     around the camera when wetness > 0.45.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, WORLD_ATMO } from "./lighting.js";

const MAX_SKIDS = 1100;
const MAX_SMOKE = 960;
const MAX_SPARKS = 520;
const MAX_RAIN = 640;
const MAX_RAIN_SPLASH = 160;
const MAX_MOTES = 160;
const MAX_PEBBLES = 340;
const MAX_FIRE = 128;
const MAX_WALL_SCUFFS = 48;
const MAX_TURF_GOUGES = 96;
const MAX_VISOR_SHRAPNEL = 44;
const VORTEX_SEGS = 28;
const VORTEX_NODES = VORTEX_SEGS + 1;
const REFLECT_CAR_LAYER = 28;

const PEBBLE_COLORS = [0xd4c3a3, 0xb89f78, 0x8e795c, 0x5c5247, 0xcab998, 0x766855];
const RUBBER_CRUMB_COLORS = [0x1c1f24, 0x262a30, 0x14171c];
const CONCRETE_CHIP_COLORS = [0xb6b2a8, 0x9c9890, 0xcac6bc];
const ROCK_CHIP_COLORS = [0xb85636, 0x9e4226, 0xcc6e48];
const WOOD_SPLINTER_COLORS = [0x6e4b2c, 0x8a603a, 0x4e7438, 0x563920];
const CANOPY_LEAF_COLORS = [0x2c5220, 0x3f6b2c, 0x5c4026, 0x24421a, 0x6e4b2c];
const FOAM_FLECK_COLORS = [0xf6f8fc, 0xeef1f6, 0xe2e6ee, 0xd8dce4];
const PLASTIC_FLECK_COLORS = [0xff6818, 0xf6f8fa, 0xff8228];
const VISOR_SHRAPNEL_COLORS = [0x14171d, 0x1c2028, 0x242933, 0x333842, 0x454b56];

const MAT_RUBBER = 0;
const MAT_STEEL = 1;
const MAT_CONCRETE = 2;
const MAT_WOOD = 3;
const MAT_ROCK = 4;
const MAT_FOAM = 5;
const MAT_PLASTIC = 6;

const WHEEL_RADIUS = 0.33;
const SKID_HALF_W = 0.155;

const RAIN_SPAN_X = 22;
const RAIN_SPAN_Y = 12;
const RAIN_SPAN_Z = 22;

/** Deterministic fast LCG for procedural CanvasTextures. */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 128×128 feathered tire-tread contact-patch skidmark texture (soft lateral
 *  falloff + twin slick shoulder stress ribs + longitudinal rubber striation). */
function featheredSkidTexture() {
  const N = 128;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const rnd = makeRng(0x5a7f1337);

  // Subtle longitudinal striation profile across tread width
  const ribNoise = new Float32Array(N);
  for (let x = 0; x < N; x++) ribNoise[x] = 0.84 + rnd() * 0.28;

  for (let y = 0; y < N; y++) {
    const vWave = 0.92 + 0.08 * Math.sin((y / N) * Math.PI * 8);
    for (let x = 0; x < N; x++) {
      const u = x / (N - 1);
      // Soft feathered contact-patch edges (zero harsh geometric ribbon edges)
      const edgeL = Math.min(1, Math.max(0, u / 0.17));
      const edgeR = Math.min(1, Math.max(0, (1 - u) / 0.17));
      const feather = edgeL * edgeL * (3 - 2 * edgeL) * edgeR * edgeR * (3 - 2 * edgeR);

      // Twin shoulder stress bands + mild center-rib variation
      const shL = Math.exp(-Math.pow((u - 0.24) / 0.11, 2));
      const shR = Math.exp(-Math.pow((u - 0.76) / 0.11, 2));
      const center = Math.exp(-Math.pow((u - 0.5) / 0.22, 2));
      const striation = ribNoise[x] * (0.72 + 0.28 * (shL + shR) + 0.10 * center);
      const grain = 0.86 + rnd() * 0.22;

      const alpha = Math.min(1, feather * striation * vWave * grain);
      const shade = Math.min(255, Math.round(235 + (grain - 0.95) * 40));
      const o = (y * N + x) * 4;
      img.data[o] = shade;
      img.data[o + 1] = shade;
      img.data[o + 2] = shade;
      img.data[o + 3] = Math.round(alpha * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** 128×128 multi-octave volumetric-look cloud puff texture with sculpted
 *  billowy value noise + subtle top-lit shading gradient. */
function volumetricPuffTexture() {
  const N = 128;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const rnd = makeRng(0x9e3779b9);

  // Tileable value noise grid for 4-octave FBM
  const G = 16;
  const grid = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) grid[i] = rnd();
  const sampleGrid = (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const ux = xf * xf * (3 - 2 * xf);
    const uy = yf * yf * (3 - 2 * yf);
    const x0 = ((xi % G) + G) % G;
    const x1 = (x0 + 1) % G;
    const y0 = ((yi % G) + G) % G;
    const y1 = (y0 + 1) % G;
    const a = grid[y0 * G + x0];
    const b = grid[y0 * G + x1];
    const cc = grid[y1 * G + x0];
    const d = grid[y1 * G + x1];
    return (a + (b - a) * ux) * (1 - uy) + (cc + (d - cc) * ux) * uy;
  };
  const fbm = (x, y) => {
    let v = 0, amp = 0.5, freq = 2.6;
    for (let o = 0; o < 4; o++) {
      v += amp * sampleGrid(x * freq + o * 3.7, y * freq - o * 2.1);
      freq *= 2.04;
      amp *= 0.5;
    }
    return v;
  };

  for (let y = 0; y < N; y++) {
    const ny = (y / (N - 1)) * 2 - 1;
    for (let x = 0; x < N; x++) {
      const nx = (x / (N - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);
      const radial = Math.max(0, 1 - r);
      const env = Math.pow(radial, 2.2);
      const n = fbm(x / N, y / N);
      const tBreak = Math.min(1, Math.max(0, (n - 0.32) / (0.78 - 0.32)));
      const billow = tBreak * tBreak * (3 - 2 * tBreak);
      const alpha = Math.min(1, env * (0.14 + 0.86 * billow));

      // Subtle sculpted top-left volumetric shading
      const lit = Math.min(1, Math.max(0.62, 0.80 - nx * 0.14 - ny * 0.24 + (n - 0.5) * 0.26));
      const lum = Math.round(lit * 255);
      const o = (y * N + x) * 4;
      img.data[o] = lum;
      img.data[o + 1] = lum;
      img.data[o + 2] = Math.min(255, Math.round(lum * 1.02));
      img.data[o + 3] = Math.round(alpha * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 128×128 streaked black-rubber + scarlet clearcoat paint-transfer wall scuff texture. */
function wallScuffTexture() {
  const N = 128;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const rnd = makeRng(0x3c6ef372);

  // Per-row horizontal scrape bands: black vulcanized rubber, scarlet bodywork clearcoat, bare steel gouges
  const rowType = new Uint8Array(N);
  const rowGain = new Float32Array(N);
  const rowTilt = new Float32Array(N);
  for (let y = 0; y < N; y++) {
    const v = (y / (N - 1)) * 2 - 1;
    const band = Math.exp(-v * v * 2.1);
    const r = rnd();
    rowType[y] = r < 0.30 ? 1 : (r < 0.40 ? 2 : 0); // 0=rubber, 1=scarlet paint, 2=steel scratch
    rowGain[y] = band * (0.62 + 0.38 * rnd());
    rowTilt[y] = (rnd() - 0.5) * 0.14;
  }

  for (let y = 0; y < N; y++) {
    const ny = (y / (N - 1)) * 2 - 1;
    for (let x = 0; x < N; x++) {
      const nx = (x / (N - 1)) * 2 - 1;
      const sx = nx + rowTilt[y] * ny;
      const ell = Math.hypot(sx * 1.02, ny * 1.14);
      const env = Math.max(0, 1 - ell);
      const feather = env * env * (3 - 2 * env);

      // Horizontal streak breakup along impact scrape direction
      const waveA = 0.66 + 0.34 * Math.sin(nx * 5.2 + y * 0.31);
      const waveB = 0.70 + 0.30 * Math.cos(nx * 13.7 - y * 0.57);
      const grain = 0.82 + rnd() * 0.30;
      const streak = rowGain[y] * waveA * waveB * grain;
      const alpha = Math.min(0.98, feather * streak * 1.72);

      let cr = 18, cg = 19, cb = 22;
      const t = rowType[y];
      if (t === 1 && Math.abs(ny) < 0.64) {
        // AR-01 scarlet clearcoat paint transfer
        cr = 232; cg = 36; cb = 28;
      } else if (t === 2 && Math.abs(ny) < 0.45) {
        // Metallic galvanized scrape highlight
        cr = 166; cg = 174; cb = 184;
      } else {
        // Heavy vulcanized tire-rubber smear
        const d = Math.round(12 + rnd() * 14);
        cr = d; cg = d + 1; cb = d + 3;
      }

      const o = (y * N + x) * 4;
      img.data[o] = cr;
      img.data[o + 1] = cg;
      img.data[o + 2] = cb;
      img.data[o + 3] = Math.round(alpha * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** 128×128 organic torn damp brown loam + root-edge feathered turf gouge decal texture. */
function turfGougeTexture() {
  const N = 128;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const rnd = makeRng(0x85ebca6b);

  // Small periodic 16x16 value noise lattice for organic torn-sod edge breakup & loam clods
  const G = 16;
  const grid = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) grid[i] = rnd();
  const sampleN = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const ux = xf * xf * (3 - 2 * xf), uy = yf * yf * (3 - 2 * yf);
    const x0 = ((xi % G) + G) % G, x1 = (x0 + 1) % G;
    const y0 = ((yi % G) + G) % G, y1 = (y0 + 1) % G;
    const a = grid[y0 * G + x0], b = grid[y0 * G + x1];
    const cc = grid[y1 * G + x0], d = grid[y1 * G + x1];
    return (a + (b - a) * ux) * (1 - uy) + (cc + (d - cc) * ux) * uy;
  };
  const fbm = (u, v) =>
    sampleN(u * 4.0, v * 4.0) * 0.55 +
    sampleN(u * 9.0 + 3.1, v * 9.0 - 2.4) * 0.30 +
    sampleN(u * 18.0 - 1.7, v * 18.0 + 4.3) * 0.15;

  const ribNoise = new Float32Array(N);
  for (let x = 0; x < N; x++) ribNoise[x] = 0.80 + rnd() * 0.36;

  for (let y = 0; y < N; y++) {
    const v = y / (N - 1);
    const nv = v * 2 - 1;
    const churnWave = 0.84 + 0.16 * Math.sin(v * Math.PI * 9.0);

    for (let x = 0; x < N; x++) {
      const u = x / (N - 1);
      const nu = u * 2 - 1;
      const nMacro = fbm(u, v);
      const nFine = sampleN(u * 26.0 + 5.7, v * 26.0 + 1.9);

      // Organic torn-sod perimeter distortion (breaks rectangular quad silhouette completely)
      const edgeWarpLat = (nMacro - 0.5) * 0.38 + (nFine - 0.5) * 0.14;
      const edgeWarpLon = (nMacro - 0.5) * 0.30 + (nFine - 0.5) * 0.12;
      const effNu = nu + edgeWarpLat;
      const effNv = nv + edgeWarpLon;

      const lenFade = Math.max(0, 1 - effNv * effNv * 1.24);
      const lenEnv = lenFade * lenFade * (3 - 2 * lenFade);
      const latFade = Math.max(0, 1 - Math.abs(effNu) * 1.12);
      const latEnv = latFade * latFade * (3 - 2 * latFade);

      // Soft plowed loam core + torn outer root/soil berms + wispy root-edge fade
      const coreRut = Math.exp(-Math.pow(effNu / 0.50, 2));
      const bermL = Math.exp(-Math.pow((effNu + 0.58) / 0.22, 2));
      const bermR = Math.exp(-Math.pow((effNu - 0.58) / 0.22, 2));
      const clod = 0.72 + nFine * 0.42 + rnd() * 0.18;
      const rootEdge = Math.max(0, 1 - coreRut) * (0.45 + 0.55 * nFine);
      const mask = Math.min(1, (coreRut * 0.92 + (bermL + bermR) * 0.58) * ribNoise[x] * churnWave * clod);
      const alpha = Math.min(0.84, lenEnv * latEnv * mask * (0.92 + 0.40 * nMacro));

      // Natural earthy damp brown loam core, lighter clay-ochre upturned clods & olive-tan torn grass roots
      const edgeLift = Math.min(1, (bermL + bermR) * 0.62);
      const grassFringe = Math.min(1, rootEdge * Math.max(0, 1 - coreRut * 1.35));
      const grain = 0.86 + nFine * 0.22 + (rnd() - 0.5) * 0.10;
      const baseR = 88 + edgeLift * 44 + grassFringe * 12;
      const baseG = 64 + edgeLift * 36 + grassFringe * 24;
      const baseB = 40 + edgeLift * 24 + grassFringe * 8;
      const cr = Math.min(255, Math.round(baseR * grain));
      const cg = Math.min(255, Math.round(baseG * grain));
      const cb = Math.min(255, Math.round(baseB * grain));

      const o = (y * N + x) * 4;
      img.data[o] = cr;
      img.data[o + 1] = cg;
      img.data[o + 2] = cb;
      img.data[o + 3] = Math.round(alpha * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** 512×512 4×4 (16-variant) linear RGBA Volumetric Smoke Atlas:
 *   R,G = tangent-space sculpted billow normal (0..1 -> -1..+1)
 *   B   = internal volumetric cavity AO / optical thickness
 *   A   = turbulent multi-octave domain-warped wisps density
 *  Pure typed-array DataTexture (fast boot, zero Canvas dependency, linear normals). */
let _sharedSmokeAtlas = null;
function volumetricSmokeAtlas() {
  if (_sharedSmokeAtlas) return _sharedSmokeAtlas;
  const COLS = 4;
  const CELL = 128;
  const SIZE = COLS * CELL; // 512
  const data = new Uint8Array(SIZE * SIZE * 4);
  const rnd = makeRng(0x27d4eb2d);

  // Tileable 32x32 lattice for fast 4-octave curled FBM across all 16 tiles
  const G = 32;
  const grid = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) grid[i] = rnd();
  const sampleG = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const ux = xf * xf * (3 - 2 * xf), uy = yf * yf * (3 - 2 * yf);
    const x0 = ((xi % G) + G) % G, x1 = (x0 + 1) % G;
    const y0 = ((yi % G) + G) % G, y1 = (y0 + 1) % G;
    const a = grid[y0 * G + x0], b = grid[y0 * G + x1];
    const c = grid[y1 * G + x0], d = grid[y1 * G + x1];
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  };
  const fbm = (x, y, ox, oy) => {
    let v = 0, amp = 0.5, f = 2.6;
    for (let o = 0; o < 4; o++) {
      v += amp * sampleG(x * f + ox + o * 5.3, y * f + oy - o * 3.7);
      f *= 2.03;
      amp *= 0.5;
    }
    return v;
  };

  const hBuf = new Float32Array(CELL * CELL);
  const dBuf = new Float32Array(CELL * CELL);

  for (let tile = 0; tile < 16; tile++) {
    const tx = tile & 3;
    const ty = tile >> 2;
    const ox = (tile * 7.31) % G;
    const oy = (tile * 11.73) % G;
    // Asymmetric 3-lobe puff centers break up identical circular sticker silhouettes
    const l1x = (rnd() - 0.5) * 0.34, l1y = (rnd() - 0.5) * 0.34;
    const l2x = (rnd() - 0.5) * 0.42, l2y = (rnd() - 0.5) * 0.42;
    const l3x = (rnd() - 0.5) * 0.40, l3y = (rnd() - 0.5) * 0.40;

    for (let y = 0; y < CELL; y++) {
      const ny = (y / (CELL - 1)) * 2 - 1;
      const v = y / CELL;
      for (let x = 0; x < CELL; x++) {
        const nx = (x / (CELL - 1)) * 2 - 1;
        const u = x / CELL;
        // Domain-warped curl billows for organic wispy filaments
        const w1 = fbm(u, v, ox, oy) - 0.5;
        const w2 = fbm(u + 0.41, v - 0.27, ox + 9.1, oy + 4.3) - 0.5;
        const wx = u + w1 * 0.24;
        const wy = v + w2 * 0.24;
        const n = fbm(wx, wy, ox + 2.7, oy - 6.1);
        const fine = sampleG(wx * 14.5 + ox, wy * 14.5 + oy);

        // Multi-lobe organic envelope fading cleanly to 0 before tile border
        const r0 = Math.hypot(nx, ny);
        const r1 = Math.hypot((nx - l1x) * 1.15, (ny - l1y) * 1.15);
        const r2 = Math.hypot((nx - l2x) * 1.32, (ny - l2y) * 1.32);
        const r3 = Math.hypot((nx - l3x) * 1.28, (ny - l3y) * 1.28);
        const core = Math.max(0, 1 - r0 * 1.04);
        const lobes = Math.max(
          Math.max(0, 1 - r1) * 0.88,
          Math.max(0, 1 - r2) * 0.72,
          Math.max(0, 1 - r3) * 0.68,
        );
        const borderGuard = Math.min(1, Math.max(0, (0.97 - r0) / 0.24));
        const env = (0.42 * core + 0.58 * lobes) * borderGuard * borderGuard;

        const billow = Math.min(1, Math.max(0, (n * 0.82 + fine * 0.18 - 0.24) / 0.56));
        const smoothBillow = billow * billow * (3 - 2 * billow);
        const dens = Math.min(1, Math.pow(env, 1.35) * (0.22 + 0.92 * smoothBillow));
        dBuf[y * CELL + x] = dens;
        hBuf[y * CELL + x] = dens * (0.62 + 0.38 * n);
      }
    }

    for (let y = 0; y < CELL; y++) {
      const ny = (y / (CELL - 1)) * 2 - 1;
      const ym = Math.max(0, y - 1), yp = Math.min(CELL - 1, y + 1);
      for (let x = 0; x < CELL; x++) {
        const nx = (x / (CELL - 1)) * 2 - 1;
        const xm = Math.max(0, x - 1), xp = Math.min(CELL - 1, x + 1);
        const idx = y * CELL + x;
        const gx = (hBuf[y * CELL + xp] - hBuf[y * CELL + xm]) * 8.6;
        const gy = (hBuf[yp * CELL + x] - hBuf[ym * CELL + x]) * 8.6;
        // Blend macro sphere-puff normal with crisp turbulent billow relief
        let tnx = -gx + nx * 0.56;
        let tny = gy - ny * 0.56; // +Y up in screen/tangent space
        let tnz = 0.78;
        const invL = 1 / Math.hypot(tnx, tny, tnz);
        tnx *= invL; tny *= invL;

        const dens = dBuf[idx];
        // Sculpted cavity AO: billow crests bright, internal folds shadowed
        const cavity = Math.min(1, Math.max(0.18, 0.28 + hBuf[idx] * 0.82));

        const gxOut = tx * CELL + x;
        const gyOut = ty * CELL + y;
        const o = (gyOut * SIZE + gxOut) * 4;
        data[o] = Math.round((tnx * 0.5 + 0.5) * 255);
        data[o + 1] = Math.round((tny * 0.5 + 0.5) * 255);
        data[o + 2] = Math.round(cavity * 255);
        data[o + 3] = Math.round(dens * 255);
      }
    }
  }

  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  _sharedSmokeAtlas = tex;
  return tex;
}

/** Pre-baked 64×64 linear radial warm-orange glow DataTexture for underbody skid-block spark bounce decal. */
let _sharedSparkBounceTex = null;
function sparkBounceGlowTexture() {
  if (_sharedSparkBounceTex) return _sharedSparkBounceTex;
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const ny = (y / (N - 1)) * 2 - 1;
    for (let x = 0; x < N; x++) {
      const nx = (x / (N - 1)) * 2 - 1;
      // Elliptical glow concentrated beneath rear plank and stretching smoothly aft under diffuser
      const ax = nx * 1.15;
      const ay = ny < 0 ? ny * 0.86 : ny * 1.24;
      const r2 = ax * ax + ay * ay;
      const core = Math.exp(-r2 * 6.5);
      const halo = Math.exp(-r2 * 2.4) * Math.max(0, 1 - Math.sqrt(r2));
      const a = Math.min(1, core * 0.85 + halo * 0.55);
      const o = (y * N + x) * 4;
      data[o] = Math.round(Math.min(1, 0.95 + core * 0.05) * 255);
      data[o + 1] = Math.round(Math.min(1, 0.44 + core * 0.48) * 255);
      data[o + 2] = Math.round(Math.min(1, 0.08 + core * 0.34) * 255);
      data[o + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  _sharedSparkBounceTex = tex;
  return tex;
}

// Instanced Volumetric-Lit Smoke Shader:
//   - 4x4 16-variant normal + cavity AO + turbulent density atlas
//   - 3D world-space normal reconstruction -> sun half-Lambert + Henyey-Greenstein
//     backlit rim scattering + sky/ground hemisphere fill + cloud shadow modulation
//   - Age-driven wispy curl erosion dissolve & soft ground-contact feathering
const PUFF_VERT = /* glsl */ `
attribute vec4 aInstColor;
attribute vec4 aInstMeta; // x=tileIdx(0..15), y=lifeFrac(0..1), z=groundY, w=rotRad
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vWorldPos;
varying vec3 vCamRight;
varying vec3 vCamUp;
varying float vCamDist;
varying float vLife;
varying float vGroundY;
varying float vRot;
void main() {
  float tile = floor(clamp(aInstMeta.x, 0.0, 15.0) + 0.5);
  float tx = mod(tile, 4.0);
  float ty = floor(tile * 0.25);
  vUv = (vec2(tx, ty) + (0.025 + uv * 0.95)) * 0.25;
  vColor = aInstColor;
  vLife = aInstMeta.y;
  vGroundY = aInstMeta.z;
  vRot = aInstMeta.w;
  vec4 wp = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
  #endif
  wp = modelMatrix * wp;
  vWorldPos = wp.xyz;
  vCamRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vCamUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec4 mvPosition = viewMatrix * wp;
  vCamDist = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}`;

const PUFF_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform sampler2D uCloudShadowMap;
uniform float uCloudCover;
uniform float uCloudTime;
uniform vec3 uSunDir;
uniform float uSunDisc;
uniform vec3 uSunGlowColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyTopColor;
uniform vec3 uFogColor;
uniform vec3 uRainLightPos;
uniform float uRainLightInt;
uniform vec3 uHeadlightPos;
uniform vec3 uHeadlightDir;
uniform float uHeadlightInt;
uniform vec3 uNearestPolePos;
uniform vec3 uNearestPoleColor;
uniform float uNearestPoleInt;
varying vec2 vUv;
varying vec4 vColor;
varying vec3 vWorldPos;
varying vec3 vCamRight;
varying vec3 vCamUp;
varying float vCamDist;
varying float vLife;
varying float vGroundY;
varying float vRot;

void main() {
  float nearFade = smoothstep(0.75, 2.2, vCamDist);
  if (nearFade < 0.004) discard;
  vec4 tex = texture2D(uMap, vUv);

  // Age-driven organic wispy erosion dissolve (puffs shred into filaments instead of fading circles)
  float erode = smoothstep(0.16, 1.0, vLife) * 0.44;
  float dens = smoothstep(erode, erode + 0.52, tex.a);
  // Soft ground-contact feathering removes hard razor-line intersections with asphalt
  float groundFade = smoothstep(-0.14, 0.20, vWorldPos.y - vGroundY);
  float a = dens * vColor.a * nearFade * groundFade;
  if (a < 0.004) discard;

  // Reconstruct 3D world-space puff normal from rotated tangent normal (RG)
  vec2 tn = tex.rg * 2.0 - 1.0;
  float cs = cos(vRot), sn = sin(vRot);
  vec2 rn = vec2(tn.x * cs - tn.y * sn, tn.x * sn + tn.y * cs);
  float nz = sqrt(max(0.08, 1.0 - dot(rn, rn)));
  vec3 toCam = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vCamRight * rn.x + vCamUp * rn.y + toCam * nz);

  // Physically-lit sun diffuse + cloud shadow + Henyey-Greenstein backlit silver/gold rim + sky fill
  vec3 sDir = normalize(uSunDir);
  float ndl = dot(N, sDir) * 0.5 + 0.5;
  float cavity = tex.b;
  float cloudVis = 1.0;
  float cloudAct = smoothstep(0.06, 0.20, sDir.y) * smoothstep(0.05, 0.25, uSunDisc) * smoothstep(0.08, 0.36, uCloudCover);
  if (cloudAct > 0.001) {
    vec2 proj = vWorldPos.xz + sDir.xz * (320.0 / max(sDir.y, 0.24));
    vec2 drift = vec2(uCloudTime * 0.0042, -uCloudTime * 0.0016);
    float cd = texture2D(uCloudShadowMap, proj * 0.00294 + drift + vec2(0.16, 0.60)).r;
    float cov = clamp(0.16 + uCloudCover * 0.44, 0.12, 0.55);
    cloudVis = 1.0 - smoothstep(1.0 - cov - 0.065, 1.0 - cov + 0.065, cd) * 0.52 * cloudAct;
  }
  float sunVis = (0.18 + 0.82 * uSunDisc) * smoothstep(-0.04, 0.16, sDir.y) * cloudVis;
  float wrapSun = pow(ndl, 1.25) * (0.48 + 0.52 * cavity);
  vec3 sunCol = mix(vec3(0.95, 0.96, 1.0), uSunGlowColor, 0.58) * (1.28 * sunVis);

  // Backlit forward-scattering Mie rim glow when looking toward the sun through wispy edges
  float viewSun = max(dot(-toCam, sDir), 0.0);
  float hgRim = pow(viewSun, 4.5) * (0.35 + 0.65 * (1.0 - dens * 0.65)) * uSunDisc * cloudVis * 0.85;

  // Sky-to-ground ambient hemisphere fill (cool shaded undersides, airy silver overcast sky-lit tops, dark night adaptation)
  float skyUp = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
  float dayAmt = smoothstep(-0.02, 0.18, sDir.y) * (0.35 + 0.65 * uSunDisc);
  float overcastLift = smoothstep(-0.02, 0.18, sDir.y) * (1.0 - uSunDisc) * 0.34;
  vec3 skyFill = mix(uFogColor * 0.38, mix(uSkyHorizonColor, uSkyTopColor, 0.28), skyUp) * (0.44 + 0.44 * dayAmt + overcastLift);
  vec3 nightFloor = mix(uFogColor, uSkyHorizonColor, 0.4) * 0.26;

  // Tight localized FIA crimson rain-light glow strictly behind central crash-structure lamp (<2.1 m),
  // keeping rear tire spray & high rooster-tail mist clean silver-white/cool-grey (never pink cotton puffs!)
  vec3 localScatter = vec3(0.0);
  if (uRainLightInt > 0.004) {
    vec3 toRl = uRainLightPos - vWorldPos;
    float rlD2 = dot(toRl, toRl);
    float rlDist = sqrt(rlD2);
    float rlAtt = (1.0 - smoothstep(0.35, 2.15, rlDist)) / (1.0 + rlD2 * 2.65);
    float rlFwd = 0.45 + 0.55 * max(dot(-toCam, toRl / max(rlDist, 0.05)), 0.0);
    localScatter += vec3(1.12, 0.10, 0.05) * (uRainLightInt * 0.44 * rlAtt * rlFwd * (0.45 + 0.55 * (1.0 - dens * 0.45)));
  }
  if (uHeadlightInt > 0.004) {
    vec3 fromHl = vWorldPos - uHeadlightPos;
    float hlDist = length(fromHl);
    if (hlDist > 0.35 && hlDist < 48.0) {
      vec3 hlDir = fromHl / hlDist;
      float cone = smoothstep(0.76, 0.96, dot(hlDir, normalize(uHeadlightDir)));
      float hlAtt = (1.0 - smoothstep(12.0, 48.0, hlDist)) / (1.0 + hlDist * hlDist * 0.012);
      float hlFwd = 0.40 + 0.60 * pow(max(dot(toCam, -hlDir), 0.0), 2.0);
      localScatter += vec3(0.96, 0.98, 1.06) * (uHeadlightInt * cone * hlAtt * hlFwd * 1.15);
    }
  }
  if (uNearestPoleInt > 0.004) {
    vec3 toPole = uNearestPolePos - vWorldPos;
    float pD2 = dot(toPole, toPole);
    float pDist = sqrt(pD2);
    float pAtt = (1.0 - smoothstep(20.0, 68.0, pDist)) / (1.0 + pD2 * 0.0032);
    localScatter += uNearestPoleColor * (uNearestPoleInt * pAtt * 0.52);
  }

  vec3 litCol = vColor.rgb * (skyFill * (0.55 + 0.45 * cavity) + sunCol * wrapSun + nightFloor)
              + uSunGlowColor * (hgRim * (0.45 + 0.55 * vColor.rgb))
              + localScatter * (0.38 + 0.62 * vColor.rgb);

  // Blend cleanly with aerial perspective distance fog
  float fogT = clamp(1.0 - exp(-max(vCamDist - 35.0, 0.0) * 0.0022), 0.0, 0.88);
  vec3 outCol = mix(litCol, uFogColor, fogT);
  gl_FragColor = vec4(outCol, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// GPU-wrapped Environmental Atmospheric Sunbeam Dust Motes / Drifting Meadow Pollen (zero CPU loop!)
const MOTE_VERT = /* glsl */ `
attribute vec4 aMoteSeed; // xyz=base offset in 30x10x30 box, w=phase/size
uniform vec3 uCamPos;
uniform float uTime;
uniform float uMoteOpacity;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vWorldPos;
void main() {
  vUv = uv * 2.0 - 1.0;
  vec3 span = vec3(30.0, 10.0, 30.0);
  vec3 halfSpan = span * 0.5;
  float ph = aMoteSeed.w;
  vec3 drift = vec3(
    uTime * (0.42 + 0.25 * fract(ph * 7.3)) + sin(uTime * 0.65 + ph * 19.0) * 0.55,
    sin(uTime * 0.48 + ph * 31.0) * 0.38 + uTime * 0.05,
    uTime * (0.18 - 0.20 * fract(ph * 11.1)) + cos(uTime * 0.54 + ph * 23.0) * 0.52
  );
  vec3 origin = uCamPos - halfSpan;
  vec3 worldCenter = mod(aMoteSeed.xyz + drift - origin, span) + origin;
  worldCenter.y = max(worldCenter.y, uCamPos.y - 3.5);
  vWorldPos = worldCenter;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float sz = 0.022 + 0.024 * fract(ph * 17.7);
  vec3 wp = worldCenter + (camRight * position.x + camUp * position.y) * sz;
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  float dist = -mv.z;
  float twinkle = 0.58 + 0.42 * sin(uTime * (2.2 + 2.8 * fract(ph * 5.9)) + ph * 41.0);
  float nearF = smoothstep(1.2, 3.8, dist);
  float farF  = 1.0 - smoothstep(10.0, 16.5, dist);
  vAlpha = uMoteOpacity * twinkle * nearF * farF;
  gl_Position = projectionMatrix * mv;
}`;

const MOTE_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunGlowColor;
uniform vec3 uSkyHorizonColor;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vWorldPos;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0 || vAlpha < 0.004) discard;
  float bokeh = pow(1.0 - r2, 2.2);
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float sunAlign = max(dot(viewDir, normalize(uSunDir)), 0.0);
  float mieSpark = 0.55 + 1.45 * pow(sunAlign, 4.0);
  vec3 col = mix(uSkyHorizonColor, uSunGlowColor, 0.65) * mieSpark;
  gl_FragColor = vec4(col, bokeh * vAlpha * (0.45 + 0.55 * pow(sunAlign, 2.0)));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Instanced HDR additive titanium spark shader: camera-aligned velocity ribbons with >=1.5 px clip-space floor
const SPARK_VERT = /* glsl */ `
attribute vec4 aInstColor;
attribute float aInstGroundY;
uniform vec2 uInvViewport;
varying float vAlong;
varying float vAcross;
varying vec4 vColor;
varying float vPxAtten;
void main() {
  float posAlong = clamp(position.z / 0.12, -1.0, 1.0);
  float posSide = clamp(position.x / 0.00425, -1.0, 1.0);
  float posThick = clamp(position.y / 0.00425, -1.0, 1.0);
  vAlong = posAlong;
  vAcross = posSide;
  vColor = aInstColor;

  mat4 instM = modelMatrix;
  #ifdef USE_INSTANCING
    instM = modelMatrix * instanceMatrix;
  #endif
  vec3 ctr = (instM * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 axisZ = (instM * vec4(0.0, 0.0, 0.12, 0.0)).xyz;
  float halfLen = max(length(axisZ), 1e-4);
  vec3 velDir = axisZ / halfLen;
  float worldHalfW = max(length((instM * vec4(0.00425, 0.0, 0.0, 0.0)).xyz), 0.0015);

  vec3 toCam = normalize(cameraPosition - ctr);
  vec3 ribbonSide = cross(toCam, velDir);
  float sideLen2 = dot(ribbonSide, ribbonSide);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  ribbonSide = sideLen2 > 1e-6 ? ribbonSide * inversesqrt(sideLen2) : camRight;

  // Camera-aligned ribbon vertex position in world space
  vec3 wp = ctr + velDir * (posAlong * halfLen) + ribbonSide * (posSide * worldHalfW) + toCam * (posThick * worldHalfW * 0.20);
  vec4 clipCtr = projectionMatrix * viewMatrix * vec4(ctr, 1.0);
  vec4 clipTip = projectionMatrix * viewMatrix * vec4(ctr + velDir * halfLen, 1.0);
  vec4 clipEdge = projectionMatrix * viewMatrix * vec4(ctr + ribbonSide * worldHalfW, 1.0);
  vec4 clipPos = projectionMatrix * viewMatrix * vec4(wp, 1.0);

  vec2 invVp = max(uInvViewport, vec2(1e-5));
  vec2 ndcCtr = clipCtr.xy / max(abs(clipCtr.w), 1e-4);
  vec2 ndcTip = clipTip.xy / max(abs(clipTip.w), 1e-4);
  vec2 ndcEdge = clipEdge.xy / max(abs(clipEdge.w), 1e-4);
  vec2 pxDir = (ndcTip - ndcCtr) / (2.0 * invVp);
  float pxLen = length(pxDir);
  vec2 pxSide = pxLen > 1e-3 ? vec2(-pxDir.y, pxDir.x) / pxLen : vec2(1.0, 0.0);
  float curHalfPx = length((ndcEdge - ndcCtr) / (2.0 * invVp));
  float minHalfPx = 0.85; // guarantees >= 1.7 px ribbon width at all viewing distances (zero sub-pixel blink)
  float extraHalfPx = max(0.0, minHalfPx - curHalfPx);
  vPxAtten = mix(0.62, 1.0, clamp(curHalfPx / minHalfPx, 0.0, 1.0));
  if (clipPos.w > 0.01 && extraHalfPx > 0.001) {
    clipPos.xy += pxSide * (posSide * extraHalfPx * 2.0 * invVp * clipPos.w);
  }
  gl_Position = clipPos;
}`;

const SPARK_FRAG = /* glsl */ `
varying float vAlong;
varying float vAcross;
varying vec4 vColor;
varying float vPxAtten;
void main() {
  // White-hot leading head tapering cleanly along the streak tail + crisp Gaussian core across ribbon width
  float head = smoothstep(-1.0, 0.72, vAlong);
  float endSoft = 1.0 - smoothstep(0.76, 1.0, abs(vAlong));
  float across = exp(-vAcross * vAcross * 2.8);
  float core = (0.35 + 0.65 * head) * endSoft * across;
  if (core * vColor.a < 0.004) discard;
  vec3 hotHead = mix(vColor.rgb, vColor.rgb * vec3(1.22, 1.18, 1.32), head * across * 0.55);
  vec3 col = hotHead * (0.48 + 0.96 * core) * vColor.a * vPxAtten;
  gl_FragColor = vec4(col, vColor.a * core * vPxAtten);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// GPU-wrapped tarmac rain-splash micro-crowns (160 instances, crisp 120 ms cycle, zero CPU loop!)
const SPLASH_VERT = /* glsl */ `
attribute vec4 aSplashSeed; // x=offX, y=offZ, z=phase, w=scale
uniform float uSplashWrapMode;
uniform vec3 uSplashCenter;
uniform float uSplashGroundY;
uniform float uSplashTime;
varying vec2 vUv;
varying float vAge;
varying float vCamDist;
varying vec3 vWorldPos;
float splashHash(float n) {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
}
void main() {
  vUv = uv * 2.0 - 1.0;
  vec4 wp;
  if (uSplashWrapMode < 0.5) {
    vAge = 0.25;
    wp = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      wp = instanceMatrix * wp;
    #endif
    wp = modelMatrix * wp;
  } else {
    float cyclePos = uSplashTime * 8.3333333 + aSplashSeed.z; // 120 ms cycle
    float cycleId = floor(cyclePos);
    vAge = fract(cyclePos);
    float jx = (splashHash(cycleId + aSplashSeed.x * 13.7) - 0.5) * 18.0;
    float jz = (splashHash(cycleId * 1.37 + aSplashSeed.y * 19.3) - 0.5) * 18.0;
    vec2 span = vec2(24.0, 24.0);
    vec2 origin = uSplashCenter.xz - span * 0.5;
    vec2 cellXZ = mod(vec2(aSplashSeed.x + jx, aSplashSeed.y + jz) - origin, span) + origin;
    float sz = aSplashSeed.w * (0.28 + 0.62 * sqrt(vAge));
    vec3 worldV = vec3(cellXZ.x + position.x * sz, uSplashGroundY + 0.018 + position.y * sz, cellXZ.y + position.z * sz);
    wp = vec4(worldV, 1.0);
  }
  vWorldPos = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vCamDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const SPLASH_FRAG = /* glsl */ `
uniform float uOpacity;
uniform vec3 uSunDir;
uniform float uSunDisc;
uniform vec3 uSunGlowColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyTopColor;
uniform vec3 uFogColor;
uniform vec3 uHeadlightPos;
uniform vec3 uHeadlightDir;
uniform float uHeadlightInt;
uniform vec3 uNearestPolePos;
uniform vec3 uNearestPoleColor;
uniform float uNearestPoleInt;
varying vec2 vUv;
varying float vAge;
varying float vCamDist;
varying vec3 vWorldPos;
void main() {
  float r = length(vUv);
  if (r > 1.0 || uOpacity < 0.004) discard;
  float nearFade = smoothstep(1.2, 3.2, vCamDist);
  float farFade = 1.0 - smoothstep(11.0, 21.0, vCamDist);
  // Soft-feathered organic water-crown gradient (never stark sharp white wireframe rings!)
  float ringR = 0.14 + 0.58 * vAge;
  float ringW = 0.21 + 0.09 * vAge;
  float ring = exp(-pow((r - ringR) / ringW, 2.0));
  float crownBreak = 0.72 + 0.28 * sin(atan(vUv.y, vUv.x) * 5.0 + vAge * 6.0);
  float innerMist = exp(-r * r * (3.2 + 2.8 * vAge)) * 0.34;
  float pip = exp(-r * r * 18.0) * (1.0 - smoothstep(0.05, 0.34, vAge));
  float edgeGuard = 1.0 - smoothstep(0.64, 1.0, r);
  float lifeEnv = smoothstep(0.0, 0.14, vAge) * pow(max(0.0, 1.0 - vAge), 1.75);
  float shape = (ring * 0.44 * crownBreak + innerMist + pip * 0.46) * edgeGuard * lifeEnv * nearFade * farFade;
  if (shape * uOpacity < 0.003) discard;

  vec3 sDir = normalize(uSunDir);
  float dayAmt = smoothstep(-0.04, 0.18, sDir.y);
  vec3 skyAmb = mix(uFogColor, mix(uSkyHorizonColor, uSkyTopColor, 0.25), 0.55) * (0.18 + 0.58 * dayAmt);
  vec3 sunLit = uSunGlowColor * (0.14 * dayAmt * (0.35 + 0.65 * uSunDisc));
  float localBoost = 0.0;
  vec3 localLit = vec3(0.0);
  if (uHeadlightInt > 0.005) {
    vec3 fromHl = vWorldPos - uHeadlightPos;
    float hlDist = length(fromHl);
    if (hlDist > 0.5 && hlDist < 42.0) {
      float cone = smoothstep(0.80, 0.97, dot(fromHl / hlDist, normalize(uHeadlightDir)));
      float hlAtt = (1.0 - smoothstep(10.0, 42.0, hlDist)) / (1.0 + hlDist * hlDist * 0.018);
      float beam = cone * hlAtt * uHeadlightInt;
      localBoost += beam * 1.1;
      localLit += vec3(1.08, 1.12, 1.22) * (beam * 1.15);
    }
  }
  if (uNearestPoleInt > 0.005) {
    vec3 toPole = uNearestPolePos - vWorldPos;
    float pDist = length(toPole);
    float pGlow = (1.0 - smoothstep(16.0, 56.0, pDist)) / (1.0 + pDist * pDist * 0.0045) * uNearestPoleInt;
    localBoost += pGlow * 0.65;
    localLit += uNearestPoleColor * (pGlow * 0.78);
  }
  float alpha = shape * uOpacity * clamp(mix(0.26, 0.90, dayAmt) + localBoost, 0.14, 1.15);
  if (alpha < 0.004) discard;
  vec3 col = (skyAmb + sunLit + localLit) * vec3(0.88, 0.93, 1.00);
  gl_FragColor = vec4(col, min(alpha, 0.36));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Instanced camera-relative GPU-wrapped atmospheric 3D rain streak shader
// (zero CPU loop, zero per-frame matrix upload; physically lit by sky/sun + headlights + floodlights)
const RAIN_VERT = /* glsl */ `
attribute vec4 aRainSeed; // xyz=base offset, w=fallSpeed
attribute vec4 aRainMeta; // x=len, y=windX, z=windZ, w=phase
uniform float uRainWrapMode;
uniform vec3 uRainCenter;
uniform float uRainTime;
uniform vec3 uRainRake;
uniform float uRainStretch;
varying vec2 vUv;
varying float vCamDist;
varying vec3 vWorldPos;
varying float vPhase;
void main() {
  vUv = uv;
  vPhase = aRainMeta.w;
  vec4 wp;
  if (uRainWrapMode < 0.5) {
    wp = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      wp = instanceMatrix * wp;
    #endif
    wp = modelMatrix * wp;
  } else {
    vec3 span = vec3(22.0, 12.0, 22.0);
    vec3 origin = uRainCenter - span * 0.5;
    vec3 rawPos = vec3(
      aRainSeed.x + aRainMeta.y * uRainTime,
      aRainSeed.y - aRainSeed.w * uRainTime,
      aRainSeed.z + aRainMeta.z * uRainTime
    );
    vec3 center = mod(rawPos - origin, span) + origin;
    vec3 sDir = normalize(vec3(aRainMeta.y - uRainRake.x, -aRainSeed.w, aRainMeta.z - uRainRake.z));
    vec3 toCam = cameraPosition - center;
    vec3 side = cross(sDir, toCam);
    float sideLen2 = dot(side, side);
    side = sideLen2 > 1e-6 ? side * inversesqrt(sideLen2) : vec3(1.0, 0.0, 0.0);
    float len = aRainMeta.x * uRainStretch;
    vec3 worldV = center + side * position.x + sDir * (position.y * len);
    wp = vec4(worldV, 1.0);
  }
  vWorldPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  vCamDist = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}`;

const RAIN_FRAG = /* glsl */ `
uniform float uOpacity;
uniform vec3 uSunDir;
uniform float uSunDisc;
uniform vec3 uSunGlowColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyTopColor;
uniform vec3 uFogColor;
uniform vec3 uHeadlightPos;
uniform vec3 uHeadlightDir;
uniform float uHeadlightInt;
uniform vec3 uNearestPolePos;
uniform vec3 uNearestPoleColor;
uniform float uNearestPoleInt;
varying vec2 vUv;
varying float vCamDist;
varying vec3 vWorldPos;
varying float vPhase;
void main() {
  float nearFade = smoothstep(1.8, 4.2, vCamDist);
  float farFade = 1.0 - smoothstep(12.0, 22.0, vCamDist);
  float across = pow(max(0.0, 1.0 - abs(vUv.x * 2.0 - 1.0)), 1.5);
  float along = min(1.0, pow(clamp(vUv.y, 0.0, 1.0), 1.6) * (1.0 - clamp(vUv.y, 0.0, 1.0)) * 5.4);
  float baseShape = across * along * nearFade * farFade;
  if (baseShape * uOpacity < 0.002) discard;

  // Physical sun + sky ambient shading (eliminates glowing baby-blue night rain!)
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  vec3 sDir = normalize(uSunDir);
  float dayAmt = smoothstep(-0.04, 0.18, sDir.y);
  vec3 skyAmb = mix(uFogColor, mix(uSkyHorizonColor, uSkyTopColor, 0.35), 0.55) * (0.18 + 0.66 * dayAmt);
  float sunGlint = pow(max(dot(viewDir, sDir), 0.0), 3.0) * uSunDisc * dayAmt;
  vec3 sunLit = uSunGlowColor * (0.14 * dayAmt * (0.35 + 0.65 * uSunDisc) + 0.68 * sunGlint);

  // Analytic dual-beam car headlight cones: night rain streaks blaze dramatically inside headlight beams
  float hlBoost = 0.0;
  vec3 hlLit = vec3(0.0);
  if (uHeadlightInt > 0.005) {
    vec3 hlFwd = normalize(uHeadlightDir);
    vec3 hlRight = normalize(cross(vec3(0.0, 1.0, 0.0), hlFwd) + vec3(1e-5, 0.0, 0.0));
    vec3 dL = vWorldPos - (uHeadlightPos - hlRight * 0.58);
    vec3 dR = vWorldPos - (uHeadlightPos + hlRight * 0.58);
    float distL = length(dL);
    float distR = length(dR);
    float cL = smoothstep(0.84, 0.985, dot(dL / max(distL, 0.05), hlFwd))
             * smoothstep(0.6, 2.2, distL) * (1.0 - smoothstep(14.0, 44.0, distL))
             / (1.0 + distL * distL * 0.018);
    float cR = smoothstep(0.84, 0.985, dot(dR / max(distR, 0.05), hlFwd))
             * smoothstep(0.6, 2.2, distR) * (1.0 - smoothstep(14.0, 44.0, distR))
             / (1.0 + distR * distR * 0.018);
    float beam = clamp((cL + cR) * uHeadlightInt, 0.0, 2.2);
    hlBoost = beam;
    hlLit = vec3(1.16, 1.20, 1.30) * (beam * 1.50);
  }

  // Nearest trackside stadium floodlight scatter
  float poleBoost = 0.0;
  vec3 poleLit = vec3(0.0);
  if (uNearestPoleInt > 0.005) {
    vec3 toPole = uNearestPolePos - vWorldPos;
    float pDist = length(toPole);
    float pGlow = (1.0 - smoothstep(16.0, 56.0, pDist)) / (1.0 + pDist * pDist * 0.0045) * uNearestPoleInt;
    poleBoost = pGlow;
    poleLit = uNearestPoleColor * (pGlow * 0.95);
  }

  float nightFade = mix(0.24, 1.0, dayAmt);
  float alpha = baseShape * uOpacity * clamp(nightFade + hlBoost * 1.38 + poleBoost * 0.78, 0.12, 1.65);
  if (alpha < 0.004) discard;
  float shimmer = 0.86 + 0.24 * fract(sin(vPhase * 91.7 + vUv.y * 13.0) * 43758.5453);
  vec3 col = (skyAmb + sunLit + hlLit + poleLit) * shimmer;
  gl_FragColor = vec4(col, min(alpha, 0.92));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Dual-layer HDR Mach-diamond exhaust backfire plasma jet shader with soft Fresnel silhouette
// edge feathering (volumetric from every angle, zero rigid cone edges, blooms vividly in PostProcessPipeline)
const FLAME_VERT = /* glsl */ `
uniform float uLength;
varying float vNozzle;
varying float vAngle;
varying vec3 vNormalView;
varying vec3 vViewPos;
void main() {
  // Nozzle sits at local z = 0; flame tip extends to z = -uLength
  vNozzle = clamp(1.0 + position.z / max(uLength, 0.01), 0.0, 1.0);
  vAngle = atan(position.y, position.x);
  vNormalView = normalize(normalMatrix * normal);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;
  gl_Position = projectionMatrix * mvPos;
}`;

const FLAME_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uTime;
uniform float uMachCore;
varying float vNozzle;
varying float vAngle;
varying vec3 vNormalView;
varying vec3 vViewPos;
void main() {
  vec3 viewDir = normalize(vViewPos);
  // Volumetric Fresnel edge fade: eliminates hard cone silhouettes from side, rear & 3/4 angles
  float fresnelEdge = pow(clamp(abs(dot(normalize(vNormalView), viewDir)), 0.0, 1.0), 1.6);
  float tipFade = smoothstep(0.0, 0.72, vNozzle);
  float baseHot = smoothstep(0.32, 1.0, vNozzle);
  float along = 1.0 - vNozzle;
  float colBoost;
  float alphaMod;
  vec3 tint = uColor;
  if (uMachCore > 0.5) {
    // Crisp supersonic standing Mach shock-diamonds inside electric blue-violet core (never solid white)
    float diamondWave = 0.5 + 0.5 * cos(along * 28.0 - uTime * 42.0);
    float shock = pow(diamondWave, 4.2);
    float subShock = pow(0.5 + 0.5 * cos(along * 56.0 - uTime * 74.0 + 0.8), 3.0) * 0.35;
    float diamondEnv = smoothstep(0.06, 0.42, vNozzle) * (1.0 - smoothstep(0.86, 1.0, vNozzle) * 0.35);
    float machDiamonds = (shock + subShock) * diamondEnv;
    float throat = smoothstep(0.68, 0.98, vNozzle);
    tint = mix(uColor, vec3(3.8, 5.8, 10.8), clamp(machDiamonds * 0.65 + throat * 0.35, 0.0, 1.0));
    colBoost = 0.62 + 1.18 * machDiamonds + 0.38 * baseHot;
    alphaMod = (0.48 + 0.48 * machDiamonds) * (0.28 + 0.72 * fresnelEdge);
  } else {
    // Volumetric turbulent fiery amber-orange plasma sheath wrapping the Mach shock core
    float turb = 0.72 + 0.28 * sin(along * 18.0 - uTime * 52.0 + vAngle * 2.0)
               + 0.12 * cos(along * 31.0 - uTime * 68.0 - vAngle * 3.0);
    float sheathShock = pow(0.5 + 0.5 * cos(along * 26.0 - uTime * 40.0), 3.0) * 0.24 * smoothstep(0.15, 0.65, vNozzle);
    float safeTurb = max(turb, 0.45);
    tint = mix(uColor * vec3(1.0, 0.64, 0.30), uColor * vec3(1.12, 1.05, 0.95), clamp(baseHot + sheathShock, 0.0, 1.0));
    colBoost = (0.50 + 0.78 * baseHot + sheathShock) * safeTurb;
    alphaMod = (0.54 + 0.32 * safeTurb) * (0.42 + 0.58 * tipFade) * fresnelEdge;
  }
  float a = tipFade * alphaMod * uIntensity;
  if (a < 0.01) discard;
  vec3 col = tint * colBoost * uIntensity;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Rear-wing tip humid/wet condensation vortex ribbon shader (swirling translucent helix vapor)
const VORTEX_VERT = /* glsl */ `
attribute float aAlpha;
varying vec2 vUv;
varying float vAlpha;
varying float vCamDist;
void main() {
  vUv = uv;
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vCamDist = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}`;

const VORTEX_FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vUv;
varying float vAlpha;
varying float vCamDist;
void main() {
  float nearFade = smoothstep(0.85, 2.2, vCamDist);
  if (nearFade < 0.004 || vAlpha < 0.004) discard;
  float across = (vUv.y - 0.5) * 2.0;
  // Tight gossamer vapor core with helical shear displacement & turbulent wispy breakup
  float shear = sin(vUv.x * 19.0 - uTime * 34.0) * (0.14 + 0.36 * vUv.x);
  float cDist = across + shear;
  float core = exp(-cDist * cDist * 4.8);
  float helix = smoothstep(-0.35, 0.85, sin(vUv.x * 28.0 - uTime * 44.0 + across * 4.2));
  float wispA = 0.32 + 0.68 * (0.5 + 0.5 * cos(vUv.x * 47.0 - uTime * 62.0 - across * 5.8));
  float wispB = 0.38 + 0.62 * (0.5 + 0.5 * sin(vUv.x * 73.0 - uTime * 31.0 + across * 8.4));
  float breakup = mix(0.65 + 0.35 * helix, helix * wispA * wispB, smoothstep(0.05, 0.72, vUv.x));
  float headIn = smoothstep(0.0, 0.065, vUv.x);
  float tailOut = pow(max(0.0, 1.0 - vUv.x), 2.4);
  float a = core * breakup * headIn * tailOut * vAlpha * nearFade;
  if (a < 0.004) discard;
  vec3 col = mix(vec3(0.76, 0.84, 0.93), vec3(0.93, 0.96, 1.0), core * 0.65);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Instanced HDR additive engine-bay flame tongue shader (flickering golden-orange fire plumes)
const FIRE_VERT = /* glsl */ `
attribute vec4 aInstColor;
varying vec2 vUv;
varying vec4 vColor;
varying float vCamDist;
void main() {
  vUv = uv;
  vColor = aInstColor;
  vec4 mvPosition = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  mvPosition = modelViewMatrix * mvPosition;
  vCamDist = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}`;

const FIRE_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uTime;
varying vec2 vUv;
varying vec4 vColor;
varying float vCamDist;
void main() {
  float nearFade = smoothstep(0.65, 1.85, vCamDist);
  if (nearFade < 0.004) discard;
  float yNorm = clamp(vUv.y, 0.0, 1.0);
  float lick = sin(yNorm * 11.0 - uTime * 26.0 + vColor.a * 9.0) * 0.11 * yNorm;
  vec2 fUv = vec2(clamp((vUv.x - 0.5) * (1.0 + yNorm * 0.75) + 0.5 + lick, 0.0, 1.0), yNorm);
  vec4 tex = texture2D(uMap, fUv);
  float baseCore = smoothstep(0.0, 0.45, tex.a) * (1.0 - smoothstep(0.55, 1.0, yNorm));
  float tip = pow(tex.a, 1.15) * (1.0 - yNorm * 0.35);
  float a = tip * vColor.a * nearFade;
  if (a < 0.006) discard;
  vec3 hotCol = mix(vColor.rgb, vec3(5.6, 4.1, 1.45), clamp(baseCore * 0.72, 0.0, 1.0));
  gl_FragColor = vec4(hotCol * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class RaceEffects {
  constructor(scene) {
    this.scene = scene;
    this.backfireGlow = 0;
    this.exhaustFlamePulse = 0;
    this._exhaustHint = { u: 0.5, v: 0.5, depth: 6.0, viewDist: 6.0, heat: 0, visible: false };
    this._exhaustProj = new THREE.Vector3();
    this._carScreenHint = { u: 0.5, v: 0.34, depth: 6.0, visible: false };
    this._carProj = new THREE.Vector3();
    this._rainLightPos = new THREE.Vector3();
    this._lastCamPos = new THREE.Vector3();
    this._lastCarPos = new THREE.Vector3();
    this._hasLastPose = false;

    // --------------------------------------------------------- 1. Feathered lit skidmark ribbons
    this._skidPos = new Float32Array(MAX_SKIDS * 6 * 3);
    this._skidNrm = new Float32Array(MAX_SKIDS * 6 * 3);
    for (let i = 1; i < this._skidNrm.length; i += 3) this._skidNrm[i] = 1;
    this._skidUv = new Float32Array(MAX_SKIDS * 6 * 2);
    this._skidCol = new Float32Array(MAX_SKIDS * 6 * 4);
    this._skidHead = 0;

    this._skidGeo = new THREE.BufferGeometry();
    this._skidGeo.setAttribute("position", new THREE.BufferAttribute(this._skidPos, 3));
    this._skidGeo.setAttribute("normal", new THREE.BufferAttribute(this._skidNrm, 3));
    this._skidGeo.setAttribute("uv", new THREE.BufferAttribute(this._skidUv, 2));
    this._skidGeo.setAttribute("color", new THREE.BufferAttribute(this._skidCol, 4));
    this._skidGeo.attributes.position.setUsage(THREE.DynamicDrawUsage);
    this._skidGeo.attributes.uv.setUsage(THREE.DynamicDrawUsage);
    this._skidGeo.attributes.color.setUsage(THREE.DynamicDrawUsage);

    const skidMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: featheredSkidTexture(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      roughness: 0.78,
      metalness: 0.02,
      envMapIntensity: 0.22,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    skidMat.customProgramCacheKey = () => "ApexSkidLit2026_v2";
    skidMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSkidWetness = WORLD_ATMO.uWetness;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vSkidUv;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSkidUv = uv;");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform float uSkidWetness;\nvarying vec2 vSkidUv;",
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          {
            // Longitudinal tire-tread normal ripples (fwidth anti-aliased)
            float skidRibAA = 1.0 - smoothstep(0.08, 0.35, fwidth(vSkidUv.x * 6.0));
            if (skidRibAA > 0.01) {
              float ribSlope = cos(vSkidUv.x * 37.6991) * 0.14 + cos(vSkidUv.x * 75.3982) * 0.05;
              float chatterSlope = cos(vSkidUv.y * 26.0 + vSkidUv.x * 6.2831853) * 0.045;
              vec3 dPdx = dFdx(vViewPosition);
              vec3 dPdy = dFdy(vViewPosition);
              vec2 dUdx = dFdx(vSkidUv);
              vec2 dUdy = dFdy(vSkidUv);
              vec3 tDir = dPdx * dUdy.y - dPdy * dUdx.y;
              vec3 bDir = dPdy * dUdx.x - dPdx * dUdy.x;
              float tLen2 = dot(tDir, tDir);
              float bLen2 = dot(bDir, bDir);
              if (tLen2 > 1e-8 && bLen2 > 1e-8) {
                tDir *= inversesqrt(tLen2);
                bDir *= inversesqrt(bLen2);
                float wetDamp = mix(1.0, 0.55, clamp(uSkidWetness, 0.0, 1.0));
                normal = normalize(normal + (tDir * ribSlope + bDir * chatterSlope) * (skidRibAA * wetDamp));
              }
            }
          }`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.68, 0.20, clamp(uSkidWetness, 0.0, 1.0));`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          {
            vec3 skidV = normalize(vViewPosition);
            float skidFres = pow(1.0 - clamp(abs(dot(normal, skidV)), 0.0, 1.0), 3.6);
            float skidWet = clamp(uSkidWetness, 0.0, 1.0);
            float skidSheen = (0.024 + 0.115 * skidWet) * skidFres;
            reflectedLight.indirectSpecular += mix(vec3(0.32, 0.36, 0.42), uSkyHorizonColor, 0.42) * skidSheen;
          }`,
        );
      applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true });
    };

    this._skidMesh = new THREE.Mesh(this._skidGeo, skidMat);
    this._skidMesh.frustumCulled = false;
    this._skidMesh.castShadow = false;
    this._skidMesh.receiveShadow = true;
    this._skidMesh.userData.skipShadowCast = true;
    this._skidMesh.renderOrder = 5;
    scene.add(this._skidMesh);

    this._prevPatch = [
      new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
    ];
    this._hasPrevPatch = [false, false, false, false];
    this._prevRight = [
      new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
    ];
    this._skidV = [0, 0, 0, 0];

    // --------------------------------------------------------- 2. Volumetric-lit 16-variant smoke pool
    const puffTex = volumetricPuffTexture();
    const smokeAtlas = volumetricSmokeAtlas();
    const puffGeo = new THREE.PlaneGeometry(1, 1);
    this._smokeColArr = new Float32Array(MAX_SMOKE * 4);
    this._smokeColAttr = new THREE.InstancedBufferAttribute(this._smokeColArr, 4);
    this._smokeColAttr.setUsage(THREE.DynamicDrawUsage);
    puffGeo.setAttribute("aInstColor", this._smokeColAttr);
    this._smokeMetaArr = new Float32Array(MAX_SMOKE * 4);
    this._smokeMetaAttr = new THREE.InstancedBufferAttribute(this._smokeMetaArr, 4);
    this._smokeMetaAttr.setUsage(THREE.DynamicDrawUsage);
    puffGeo.setAttribute("aInstMeta", this._smokeMetaAttr);

    const puffMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: smokeAtlas },
        uCloudShadowMap: WORLD_ATMO.uCloudShadowMap,
        uCloudCover: WORLD_ATMO.uCloudCover,
        uCloudTime: WORLD_ATMO.uCloudTime,
        uSunDir: WORLD_ATMO.uSunDir,
        uSunDisc: WORLD_ATMO.uSunDisc,
        uSunGlowColor: WORLD_ATMO.uSunGlowColor,
        uSkyHorizonColor: WORLD_ATMO.uSkyHorizonColor,
        uSkyTopColor: WORLD_ATMO.uSkyTopColor,
        uFogColor: WORLD_ATMO.uFogColor,
        uRainLightPos: { value: new THREE.Vector3() },
        uRainLightInt: { value: 0.0 },
        uHeadlightPos: WORLD_ATMO.uHeadlightPos,
        uHeadlightDir: WORLD_ATMO.uHeadlightDir,
        uHeadlightInt: WORLD_ATMO.uHeadlightInt,
        uNearestPolePos: WORLD_ATMO.uNearestPolePos,
        uNearestPoleColor: WORLD_ATMO.uNearestPoleColor,
        uNearestPoleInt: WORLD_ATMO.uNearestPoleInt,
      },
      vertexShader: PUFF_VERT,
      fragmentShader: PUFF_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this._puffMat = puffMat;
    this._smokeMesh = new THREE.InstancedMesh(puffGeo, puffMat, MAX_SMOKE);
    this._smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._smokeMesh.frustumCulled = false;
    this._smokeMesh.renderOrder = 6;

    this._smokePool = Array.from({ length: MAX_SMOKE }, () => ({
      alive: false,
      age: 0,
      life: 1,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      size0: 0.3,
      size1: 1.5,
      aspect: 1.0,
      rot: 0,
      spin: 0,
      drag: 2.0,
      vyAccel: 0.3,
      peakAlpha: 0.55,
      r: 0.85,
      g: 0.88,
      b: 0.92,
      tile: 0,
      groundY: 0,
      curlPhase: 0,
    }));
    this._smokeCursor = 0;
    scene.add(this._smokeMesh);

    // --------------------------------------------------------- 2a2. GPU Sunbeam Atmospheric Dust Motes
    const moteGeo = new THREE.PlaneGeometry(1, 1);
    const moteSeedArr = new Float32Array(MAX_MOTES * 4);
    const moteRng = makeRng(0x6c8e9cf5);
    for (let i = 0; i < MAX_MOTES; i++) {
      moteSeedArr[i * 4] = moteRng() * 30.0;
      moteSeedArr[i * 4 + 1] = moteRng() * 10.0;
      moteSeedArr[i * 4 + 2] = moteRng() * 30.0;
      moteSeedArr[i * 4 + 3] = moteRng();
    }
    moteGeo.setAttribute("aMoteSeed", new THREE.InstancedBufferAttribute(moteSeedArr, 4));
    this._moteMat = new THREE.ShaderMaterial({
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uMoteOpacity: { value: 0 },
        uSunDir: WORLD_ATMO.uSunDir,
        uSunGlowColor: WORLD_ATMO.uSunGlowColor,
        uSkyHorizonColor: WORLD_ATMO.uSkyHorizonColor,
      },
      vertexShader: MOTE_VERT,
      fragmentShader: MOTE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this._moteMesh = new THREE.InstancedMesh(moteGeo, this._moteMat, MAX_MOTES);
    this._moteMesh.name = "Atmospheric dust motes";
    this._moteMesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 25);
    this._moteMesh.frustumCulled = false;
    this._moteMesh.castShadow = false;
    this._moteMesh.receiveShadow = false;
    this._moteMesh.userData.skipShadowCast = true;
    this._moteMesh.renderOrder = 7;
    this._moteMesh.visible = false;
    scene.add(this._moteMesh);
    this._moteTime = 0;

    // --------------------------------------------------------- 2b. HDR Engine-Bay Fire Tongue Pool
    const fireGeo = new THREE.PlaneGeometry(1, 1);
    this._fireColArr = new Float32Array(MAX_FIRE * 4);
    this._fireColAttr = new THREE.InstancedBufferAttribute(this._fireColArr, 4);
    this._fireColAttr.setUsage(THREE.DynamicDrawUsage);
    fireGeo.setAttribute("aInstColor", this._fireColAttr);

    this._fireMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: puffTex },
        uTime: { value: 0.0 },
      },
      vertexShader: FIRE_VERT,
      fragmentShader: FIRE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this._fireMesh = new THREE.InstancedMesh(fireGeo, this._fireMat, MAX_FIRE);
    this._fireMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._fireMesh.frustumCulled = false;
    this._fireMesh.renderOrder = 8;
    this._firePool = Array.from({ length: MAX_FIRE }, () => ({
      alive: false,
      age: 0,
      life: 0.28,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      size0: 0.16,
      size1: 0.52,
      aspect: 0.72,
      rot: 0,
      spin: 0,
      peakAlpha: 0.85,
      r: 4.8, g: 2.1, b: 0.25,
    }));
    this._fireCursor = 0;
    scene.add(this._fireMesh);

    // --------------------------------------------------------- 2c. Permanent Wall Impact Scuff Decal Pool
    const scuffGeo = new THREE.PlaneGeometry(1, 1);
    const scuffMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: wallScuffTexture(),
      roughness: 0.78,
      metalness: 0.08,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -4,
    });
    scuffMat.customProgramCacheKey = () => "ApexWallScuff2026_v1";
    scuffMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true });
    };
    this._wallScuffMesh = new THREE.InstancedMesh(scuffGeo, scuffMat, MAX_WALL_SCUFFS);
    this._wallScuffMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._wallScuffMesh.frustumCulled = false;
    this._wallScuffMesh.castShadow = false;
    this._wallScuffMesh.receiveShadow = true;
    this._wallScuffMesh.renderOrder = 5;
    this._wallScuffMesh.setColorAt(0, new THREE.Color(0xffffff));
    this._wallScuffMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this._wallScuffCursor = 0;
    this._wallScuffCount = 0;
    scene.add(this._wallScuffMesh);

    // --------------------------------------------------------- 2d. Off-Track Plowed Turf/Dirt Gouge Decal Pool
    const gougeGeo = new THREE.PlaneGeometry(1, 1);
    gougeGeo.rotateX(-Math.PI / 2);
    const gougeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: turfGougeTexture(),
      roughness: 0.94,
      metalness: 0.0,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -4,
    });
    gougeMat.customProgramCacheKey = () => "ApexTurfGouge2026_v1";
    gougeMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGougeWetness = WORLD_ATMO.uWetness;
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uGougeWetness;")
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          diffuseColor.rgb *= mix(1.0, 0.72, clamp(uGougeWetness, 0.0, 1.0));`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.56, clamp(uGougeWetness, 0.0, 1.0));`,
        );
      applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true });
    };
    this._turfGougeMesh = new THREE.InstancedMesh(gougeGeo, gougeMat, MAX_TURF_GOUGES);
    this._turfGougeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._turfGougeMesh.frustumCulled = false;
    this._turfGougeMesh.castShadow = false;
    this._turfGougeMesh.receiveShadow = true;
    this._turfGougeMesh.renderOrder = 4;
    this._turfGougeMesh.setColorAt(0, new THREE.Color(0xffffff));
    this._turfGougeMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this._turfGougeCursor = 0;
    this._turfGougeCount = 0;
    this._lastGougePos = [
      new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
    ];
    this._hasLastGouge = [false, false, false, false];
    scene.add(this._turfGougeMesh);

    // --------------------------------------------------------- 2e. Cockpit Visor Micro-Shrapnel Pool
    const visorGeo = new THREE.DodecahedronGeometry(0.0022, 0);
    visorGeo.scale(1.85, 0.28, 0.92);
    const visorMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this._visorShrapnelMesh = new THREE.InstancedMesh(visorGeo, visorMat, MAX_VISOR_SHRAPNEL);
    this._visorShrapnelMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._visorShrapnelMesh.frustumCulled = false;
    this._visorShrapnelMesh.renderOrder = 11;
    this._visorShrapnelMesh.setColorAt(0, new THREE.Color(VISOR_SHRAPNEL_COLORS[0]));
    this._visorShrapnelMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this._visorShrapnelPool = Array.from({ length: MAX_VISOR_SHRAPNEL }, () => ({
      alive: false,
      age: 0,
      life: 0.22,
      lx: 0, ly: 0, lz: -0.3,
      vx: 0, vy: 0, vz: 0,
      rx: 0, ry: 0, rz: 0,
      wx: 0, wy: 0, wz: 0,
      scale: 1.0,
      hex: VISOR_SHRAPNEL_COLORS[0],
    }));
    this._visorShrapnelCursor = 0;
    scene.add(this._visorShrapnelMesh);

    // --------------------------------------------------------- 3. HDR Titanium spark pool
    const sparkGeo = new THREE.BoxGeometry(0.0085, 0.0085, 0.24);
    this._sparkColArr = new Float32Array(MAX_SPARKS * 4);
    this._sparkColAttr = new THREE.InstancedBufferAttribute(this._sparkColArr, 4);
    this._sparkColAttr.setUsage(THREE.DynamicDrawUsage);
    sparkGeo.setAttribute("aInstColor", this._sparkColAttr);
    this._sparkGroundArr = new Float32Array(MAX_SPARKS);
    this._sparkGroundAttr = new THREE.InstancedBufferAttribute(this._sparkGroundArr, 1);
    this._sparkGroundAttr.setUsage(THREE.DynamicDrawUsage);
    sparkGeo.setAttribute("aInstGroundY", this._sparkGroundAttr);

    const sparkMat = new THREE.ShaderMaterial({
      uniforms: {
        uInvViewport: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
      },
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this._sparkMat = sparkMat;
    this._sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    this._sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._sparkMesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 60);
    this._sparkMesh.frustumCulled = false;
    this._sparkMesh.renderOrder = 8;
    this._sparkMesh.layers.enable(REFLECT_CAR_LAYER);

    this._sparkPool = Array.from({ length: MAX_SPARKS }, () => ({
      alive: false,
      age: 0,
      life: 0.4,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      groundY: -999,
      gravity: 15.5,
      r0: 4.5, g0: 2.6, b0: 0.8,
      r1: 2.8, g1: 0.5, b1: 0.05,
      bounced: false,
    }));
    this._sparkCursor = 0;
    scene.add(this._sparkMesh);

    // Pre-allocated ground-hugging additive underbody spark bounce decal beneath rear titanium plank (zero allocs)
    const sparkBounceGeo = new THREE.PlaneGeometry(1.85, 2.65);
    sparkBounceGeo.rotateX(-Math.PI / 2);
    const sparkBounceMat = new THREE.MeshBasicMaterial({
      map: sparkBounceGlowTexture(),
      color: 0xff8424,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    });
    this._sparkBounceMesh = new THREE.Mesh(sparkBounceGeo, sparkBounceMat);
    this._sparkBounceMesh.name = "Underbody spark bounce glow";
    this._sparkBounceMesh.castShadow = false;
    this._sparkBounceMesh.receiveShadow = false;
    this._sparkBounceMesh.userData.skipShadowCast = true;
    this._sparkBounceMesh.userData.skipProbe = true;
    this._sparkBounceMesh.renderOrder = 6;
    this._sparkBounceMesh.visible = false;
    this._sparkBounceMesh.layers.enable(REFLECT_CAR_LAYER);
    scene.add(this._sparkBounceMesh);
    this._plankSparkGlow = 0;
    this._plankSparkAcc = 0;
    this._plankPos = new THREE.Vector3();

    // --------------------------------------------------------- 4. Twin-Nozzle HDR Mach-Diamond Exhaust Backfire Plumes
    this._flameGroup = new THREE.Group();
    this._flameGroup.visible = false;
    this._flameGroup.renderOrder = 9;

    const outerConeGeo = new THREE.ConeGeometry(0.044, 0.38, 12, 6, true);
    outerConeGeo.rotateX(-Math.PI / 2); // base at z=0, tip pointing toward -Z
    outerConeGeo.translate(0, 0, -0.19);
    this._flameOuterMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Vector3(4.2, 1.35, 0.14) },
        uIntensity: { value: 0.0 },
        uLength: { value: 0.38 },
        uTime: { value: 0.0 },
        uMachCore: { value: 0.0 },
      },
      vertexShader: FLAME_VERT,
      fragmentShader: FLAME_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const innerConeGeo = new THREE.ConeGeometry(0.024, 0.28, 12, 8, true);
    innerConeGeo.rotateX(-Math.PI / 2);
    innerConeGeo.translate(0, 0, -0.14);
    this._flameInnerMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Vector3(1.6, 3.8, 7.8) },
        uIntensity: { value: 0.0 },
        uLength: { value: 0.28 },
        uTime: { value: 0.0 },
        uMachCore: { value: 1.0 },
      },
      vertexShader: FLAME_VERT,
      fragmentShader: FLAME_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this._flameNozzles = [-0.085, 0.085].map((nx) => {
      const nozzle = new THREE.Group();
      nozzle.position.set(nx, 0, 0);
      const outer = new THREE.Mesh(outerConeGeo, this._flameOuterMat);
      const inner = new THREE.Mesh(innerConeGeo, this._flameInnerMat);
      nozzle.add(outer, inner);
      this._flameGroup.add(nozzle);
      return nozzle;
    });
    this._flameOuter = this._flameNozzles[0].children[0];
    this._flameInner = this._flameNozzles[0].children[1];
    this._flameGroup.traverse((o) => o.layers.enable(REFLECT_CAR_LAYER));
    scene.add(this._flameGroup);

    // Subtle warm backfire flicker on rear diffuser & tarmac without washing out brake rotor glow
    this._flameLight = new THREE.PointLight(0xff8428, 0, 4.5, 1.5);
    this._flameLight.castShadow = false;
    scene.add(this._flameLight);

    // Permanent pre-allocated crash-spark flash & engine-bay fire PointLight
    // (always visible = true with intensity = 0 at idle -> invariant NUM_POINT_LIGHTS, ZERO shader recompiles!)
    this._crashLight = new THREE.PointLight(0xff8a24, 0, 14, 2);
    this._crashLight.castShadow = false;
    scene.add(this._crashLight);
    this._crashLightPos = new THREE.Vector3();
    this._crashLightIntensity = 0;
    this._crashLightTimer = 0;
    this._crashLightDuration = 0.24;
    this._engineFirePos = new THREE.Vector3();
    this._engineFireActive = false;
    this._engineFireLevel = 0;
    this._engineFireTtl = 0;

    // --------------------------------------------------------- 4b. Rear-Wing Tip Humid/Wet Condensation Vortices
    this._vortexPos = new Float32Array(2 * VORTEX_SEGS * 6 * 3);
    this._vortexUv = new Float32Array(2 * VORTEX_SEGS * 6 * 2);
    this._vortexAlpha = new Float32Array(2 * VORTEX_SEGS * 6);
    this._vortexGeo = new THREE.BufferGeometry();
    this._vortexGeo.setAttribute("position", new THREE.BufferAttribute(this._vortexPos, 3));
    this._vortexGeo.setAttribute("uv", new THREE.BufferAttribute(this._vortexUv, 2));
    this._vortexGeo.setAttribute("aAlpha", new THREE.BufferAttribute(this._vortexAlpha, 1));
    this._vortexGeo.attributes.position.setUsage(THREE.DynamicDrawUsage);
    this._vortexGeo.attributes.uv.setUsage(THREE.DynamicDrawUsage);
    this._vortexGeo.attributes.aAlpha.setUsage(THREE.DynamicDrawUsage);
    this._vortexMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0.0 } },
      vertexShader: VORTEX_VERT,
      fragmentShader: VORTEX_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this._vortexMesh = new THREE.Mesh(this._vortexGeo, this._vortexMat);
    this._vortexMesh.frustumCulled = false;
    this._vortexMesh.visible = false;
    this._vortexMesh.renderOrder = 7;
    scene.add(this._vortexMesh);

    this._vortexTrails = [0, 1].map(() =>
      Array.from({ length: VORTEX_NODES }, () => ({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        strength: 0,
      })),
    );
    this._vortexSampleAcc = 0;

    // --------------------------------------------------------- 4c. Flying 3D Gravel-Trap Pebbles Pool
    const pebbleGeo = new THREE.DodecahedronGeometry(0.015, 0);
    const pebbleMat = new THREE.MeshStandardMaterial({
      color: 0xb8a890,
      roughness: 0.90,
      metalness: 0.02,
    });
    pebbleMat.customProgramCacheKey = () => "ApexGravelPebble2026_v1";
    pebbleMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true });
    };
    this._pebbleMesh = new THREE.InstancedMesh(pebbleGeo, pebbleMat, MAX_PEBBLES);
    this._pebbleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._pebbleMesh.frustumCulled = false;
    this._pebbleMesh.castShadow = false;
    this._pebbleMesh.receiveShadow = true;
    this._pebbleMesh.renderOrder = 6;
    // Initialize instanceColor buffer before prewarmScene() so USE_INSTANCING_COLOR compiles at boot
    this._pebbleMesh.setColorAt(0, new THREE.Color(PEBBLE_COLORS[0]));
    this._pebbleMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this._pebblePool = Array.from({ length: MAX_PEBBLES }, () => ({
      alive: false,
      age: 0,
      life: 0.55,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      groundY: -999,
      rx: 0, ry: 0, rz: 0,
      wx: 0, wy: 0, wz: 0,
      sx: 1, sy: 1, sz: 1,
      hex: PEBBLE_COLORS[0],
    }));
    this._pebbleCursor = 0;
    scene.add(this._pebbleMesh);

    // --------------------------------------------------------- 5. GPU-Wrapped Physically Lit 3D Atmospheric Rain Streaks
    const rainGeo = new THREE.PlaneGeometry(0.014, 0.88);
    const rainRng = makeRng(0x2026cafe);
    const rainSeedArr = new Float32Array(MAX_RAIN * 4);
    const rainMetaArr = new Float32Array(MAX_RAIN * 4);
    for (let i = 0; i < MAX_RAIN; i++) {
      const o = i * 4;
      rainSeedArr[o] = (rainRng() - 0.5) * RAIN_SPAN_X;
      rainSeedArr[o + 1] = (rainRng() - 0.5) * RAIN_SPAN_Y;
      rainSeedArr[o + 2] = (rainRng() - 0.5) * RAIN_SPAN_Z;
      rainSeedArr[o + 3] = 19.5 + rainRng() * 8.5;
      rainMetaArr[o] = 0.75 + rainRng() * 0.55;
      rainMetaArr[o + 1] = 1.8 + (rainRng() - 0.5) * 0.8;
      rainMetaArr[o + 2] = 0.9 + (rainRng() - 0.5) * 0.8;
      rainMetaArr[o + 3] = rainRng();
    }
    rainGeo.setAttribute("aRainSeed", new THREE.InstancedBufferAttribute(rainSeedArr, 4));
    rainGeo.setAttribute("aRainMeta", new THREE.InstancedBufferAttribute(rainMetaArr, 4));
    rainGeo.computeBoundingSphere();

    this._rainMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uRainWrapMode: { value: 0.0 },
        uRainCenter: { value: new THREE.Vector3() },
        uRainTime: { value: 0.0 },
        uRainRake: { value: new THREE.Vector3() },
        uRainStretch: { value: 1.0 },
        uSunDir: WORLD_ATMO.uSunDir,
        uSunDisc: WORLD_ATMO.uSunDisc,
        uSunGlowColor: WORLD_ATMO.uSunGlowColor,
        uSkyHorizonColor: WORLD_ATMO.uSkyHorizonColor,
        uSkyTopColor: WORLD_ATMO.uSkyTopColor,
        uFogColor: WORLD_ATMO.uFogColor,
        uHeadlightPos: WORLD_ATMO.uHeadlightPos,
        uHeadlightDir: WORLD_ATMO.uHeadlightDir,
        uHeadlightInt: WORLD_ATMO.uHeadlightInt,
        uNearestPolePos: WORLD_ATMO.uNearestPolePos,
        uNearestPoleColor: WORLD_ATMO.uNearestPoleColor,
        uNearestPoleInt: WORLD_ATMO.uNearestPoleInt,
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this._rainMesh = new THREE.InstancedMesh(rainGeo, this._rainMat, MAX_RAIN);
    this._rainMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    this._rainMesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 24);
    this._rainMesh.frustumCulled = false;
    this._rainMesh.visible = false;
    this._rainMesh.renderOrder = 9;
    scene.add(this._rainMesh);

    // --------------------------------------------------------- 5b. GPU-Wrapped Tarmac Rain-Splash Micro-Crowns (160 instances, 120 ms cycle)
    const splashGeo = new THREE.PlaneGeometry(0.22, 0.22);
    splashGeo.rotateX(-Math.PI / 2);
    const splashRng = makeRng(0x501a5426);
    const splashSeedArr = new Float32Array(MAX_RAIN_SPLASH * 4);
    for (let i = 0; i < MAX_RAIN_SPLASH; i++) {
      const o = i * 4;
      splashSeedArr[o] = (splashRng() - 0.5) * 24.0;
      splashSeedArr[o + 1] = (splashRng() - 0.5) * 24.0;
      splashSeedArr[o + 2] = splashRng();
      splashSeedArr[o + 3] = 0.72 + splashRng() * 0.62;
    }
    splashGeo.setAttribute("aSplashSeed", new THREE.InstancedBufferAttribute(splashSeedArr, 4));
    splashGeo.computeBoundingSphere();

    this._rainSplashMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0.0 },
        uSplashWrapMode: { value: 0.0 },
        uSplashCenter: { value: new THREE.Vector3() },
        uSplashGroundY: { value: 0.0 },
        uSplashTime: { value: 0.0 },
        uSunDir: WORLD_ATMO.uSunDir,
        uSunDisc: WORLD_ATMO.uSunDisc,
        uSunGlowColor: WORLD_ATMO.uSunGlowColor,
        uSkyHorizonColor: WORLD_ATMO.uSkyHorizonColor,
        uSkyTopColor: WORLD_ATMO.uSkyTopColor,
        uFogColor: WORLD_ATMO.uFogColor,
        uHeadlightPos: WORLD_ATMO.uHeadlightPos,
        uHeadlightDir: WORLD_ATMO.uHeadlightDir,
        uHeadlightInt: WORLD_ATMO.uHeadlightInt,
        uNearestPolePos: WORLD_ATMO.uNearestPolePos,
        uNearestPoleColor: WORLD_ATMO.uNearestPoleColor,
        uNearestPoleInt: WORLD_ATMO.uNearestPoleInt,
      },
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    this._rainSplashMesh = new THREE.InstancedMesh(splashGeo, this._rainSplashMat, MAX_RAIN_SPLASH);
    this._rainSplashMesh.name = "Tarmac rain splashes";
    this._rainSplashMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    this._rainSplashMesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 24);
    this._rainSplashMesh.frustumCulled = false;
    this._rainSplashMesh.castShadow = false;
    this._rainSplashMesh.receiveShadow = false;
    this._rainSplashMesh.userData.skipShadowCast = true;
    this._rainSplashMesh.visible = false;
    this._rainSplashMesh.renderOrder = 6;
    scene.add(this._rainSplashMesh);

    // Pooled zero-GC AI rival VFX emitter slots (feeds up to 4 nearest AI rivals into existing pools)
    this._rivalSlots = Array.from({ length: 4 }, () => ({
      id: "",
      sprayAcc: 0,
      smokeAcc: 0,
      sparkCd: 0,
      prevGear: -1,
      popCd: 0,
    }));
    this._rivalTop = [
      { idx: -1, d2: Infinity },
      { idx: -1, d2: Infinity },
      { idx: -1, d2: Infinity },
      { idx: -1, d2: Infinity },
    ];
    this._rvPos = new THREE.Vector3();
    this._rvFwd = new THREE.Vector3();
    this._rvRight = new THREE.Vector3();
    this._rvVel = new THREE.Vector3();

    // --------------------------------------------------------- Scratch objects (ZERO GC in update)
    this._up = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._patch = new THREE.Vector3();
    this._segDir = new THREE.Vector3();
    this._segRight = new THREE.Vector3();
    this._spawnPos = new THREE.Vector3();
    this._spawnVel = new THREE.Vector3();
    this._exhaustPos = new THREE.Vector3();
    this._camFwd = new THREE.Vector3();
    this._rainBoxCenter = new THREE.Vector3();
    this._rainDir = new THREE.Vector3();
    this._rainSide = new THREE.Vector3();
    this._rainLook = new THREE.Vector3();
    this._rainPos = new THREE.Vector3();
    this._zAxis = new THREE.Vector3(0, 0, 1);
    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._qSpin = new THREE.Quaternion();
    this._s = new THREE.Vector3();
    this._cScratch = new THREE.Color();
    this._vortexTip = new THREE.Vector3();
    this._vortexToCam = new THREE.Vector3();
    this._vortexSideA = new THREE.Vector3();
    this._vortexSideB = new THREE.Vector3();
    this._pebbleEuler = new THREE.Euler();
    this._impPos = new THREE.Vector3();
    this._impNrm = new THREE.Vector3();
    this._impTanA = new THREE.Vector3();
    this._impTanB = new THREE.Vector3();
    this._dmgPos = new THREE.Vector3();
    this._dmgVel = new THREE.Vector3();
    this._dmgFwd = new THREE.Vector3();
    this._dmgUp = new THREE.Vector3();
    this._dmgRight = new THREE.Vector3();
    this._dmgQ = new THREE.Quaternion();
    this._scrapePos = new THREE.Vector3();
    this._scuffPos = new THREE.Vector3();
    this._scuffNrm = new THREE.Vector3();
    this._scuffTan = new THREE.Vector3();
    this._scuffBit = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._gougePos = new THREE.Vector3();
    this._gougeDir = new THREE.Vector3();
    this._gougeRight = new THREE.Vector3();
    this._visorLocalPos = new THREE.Vector3();
    this._prewarmM4 = new THREE.Matrix4().makeScale(0.025, 0.025, 0.025);
    this._prewarmM4.setPosition(4, 1.2, 0);

    this._emitAcc = [0, 0, 0, 0];
    this._pebbleAcc = [0, 0, 0, 0];
    this._brakeDustAcc = [0, 0];
    this._diffuserAcc = 0;
    this._vortexPuffAcc = 0;
    this._radSteamAcc = 0;
    this._radSteamAccL = 0;
    this._radSteamAccR = 0;
    this._engSmokeAcc = 0;
    this._engFireAcc = 0;
    this._scrapeSparkAcc = 0;
    this._radSideToggle = 0;
    this._brakeHeat = [0, 0, 0, 0];
    this._tireDirt = [0, 0, 0, 0];
    this._prevComp = [0, 0, 0, 0];
    this._kerbSparkCd = 0;
    this._prevGear = -1;
    this._prevThrottle = 0;
    this._popCooldown = 0;
    this._rainTime = 0;
    this._fxTime = 0;

    this.reset();
  }

  reset() {
    // Keep storage allocated. The draw range hides old laps until each
    // slot has been rewritten, even when seeking backwards in a replay.
    this._skidHead = 0;
    this._skidGeo.setDrawRange(0, 0);
    this._skidMesh.visible = false;
    for (const attr of Object.values(this._skidGeo.attributes)) attr.clearUpdateRanges();

    for (let i = 0; i < 4; i++) {
      this._hasPrevPatch[i] = false;
      this._hasLastGouge[i] = false;
      this._skidV[i] = 0;
      this._emitAcc[i] = 0;
      this._pebbleAcc[i] = 0;
      this._brakeHeat[i] = 0;
      this._tireDirt[i] = 0;
      this._prevComp[i] = 0;
    }
    this._brakeDustAcc[0] = this._brakeDustAcc[1] = 0;
    this._diffuserAcc = 0;
    this._vortexSampleAcc = 0;
    this._vortexPuffAcc = 0;
    this._radSteamAcc = 0;
    this._radSteamAccL = 0;
    this._radSteamAccR = 0;
    this._engSmokeAcc = 0;
    this._engFireAcc = 0;
    this._scrapeSparkAcc = 0;
    this._radSideToggle = 0;
    this._kerbSparkCd = 0;
    this._prevGear = -1;
    this._prevThrottle = 0;
    this._popCooldown = 0;
    this.backfireGlow = 0;
    this.exhaustFlamePulse = 0;
    this._exhaustHint.u = 0.5;
    this._exhaustHint.v = 0.5;
    this._exhaustHint.depth = 6.0;
    this._exhaustHint.viewDist = 6.0;
    this._exhaustHint.heat = 0;
    this._exhaustHint.visible = false;
    this._carScreenHint.u = 0.5;
    this._carScreenHint.v = 0.34;
    this._carScreenHint.depth = 6.0;
    this._carScreenHint.visible = false;
    if (this._puffMat) this._puffMat.uniforms.uRainLightInt.value = 0;
    if (this._rivalSlots) {
      for (let i = 0; i < this._rivalSlots.length; i++) {
        const rs = this._rivalSlots[i];
        rs.id = "";
        rs.sprayAcc = 0;
        rs.smokeAcc = 0;
        rs.sparkCd = 0;
        rs.prevGear = -1;
        rs.popCd = 0;
      }
    }
    this._flameOuterMat.uniforms.uIntensity.value = 0;
    this._flameInnerMat.uniforms.uIntensity.value = 0;
    this._flameGroup.visible = false;
    this._flameLight.intensity = 0;
    this._flameLight.color.setHex(0xff8428);
    this._plankSparkGlow = 0;
    this._plankSparkAcc = 0;
    if (this._sparkBounceMesh) {
      this._sparkBounceMesh.visible = false;
      this._sparkBounceMesh.material.opacity = 0;
    }
    this._crashLightIntensity = 0;
    this._crashLightTimer = 0;
    this._engineFireActive = false;
    this._engineFireLevel = 0;
    this._engineFireTtl = 0;
    this._crashLight.intensity = 0;
    this._crashLight.color.setHex(0xff8a24);

    for (let s = 0; s < 2; s++) {
      const trail = this._vortexTrails[s];
      for (let k = 0; k < VORTEX_NODES; k++) trail[k].active = false;
    }
    this._vortexGeo.setDrawRange(0, 0);
    this._vortexMesh.visible = false;

    for (const particle of this._smokePool) particle.alive = false;
    for (const particle of this._sparkPool) particle.alive = false;
    for (const pebble of this._pebblePool) pebble.alive = false;
    for (const flame of this._firePool) flame.alive = false;
    for (const shrap of this._visorShrapnelPool) shrap.alive = false;
    this._smokeCursor = this._sparkCursor = this._pebbleCursor = this._fireCursor = this._visorShrapnelCursor = 0;
    this._smokeMesh.count = this._sparkMesh.count = this._pebbleMesh.count = this._fireMesh.count = this._visorShrapnelMesh.count = 0;
    this._smokeMesh.visible = this._sparkMesh.visible = this._pebbleMesh.visible = this._fireMesh.visible = this._visorShrapnelMesh.visible = false;
    this._wallScuffCursor = this._wallScuffCount = 0;
    this._wallScuffMesh.count = 0;
    this._wallScuffMesh.visible = false;
    this._turfGougeCursor = this._turfGougeCount = 0;
    this._turfGougeMesh.count = 0;
    this._turfGougeMesh.visible = false;
    this._rainMat.uniforms.uOpacity.value = 0;
    this._rainMat.uniforms.uRainWrapMode.value = 0;
    this._rainMesh.count = 0;
    this._rainMesh.visible = false;
    this._rainSplashMat.uniforms.uOpacity.value = 0;
    this._rainSplashMat.uniforms.uSplashWrapMode.value = 0;
    this._rainSplashMesh.count = 0;
    this._rainSplashMesh.visible = false;
    this._moteMat.uniforms.uMoteOpacity.value = 0;
    this._moteMesh.visible = false;
    this._smokeMesh.instanceMatrix.clearUpdateRanges();
    this._smokeColAttr.clearUpdateRanges();
    this._smokeMetaAttr.clearUpdateRanges();
    this._fireMesh.instanceMatrix.clearUpdateRanges();
    this._fireColAttr.clearUpdateRanges();
    this._sparkMesh.instanceMatrix.clearUpdateRanges();
    this._sparkColAttr.clearUpdateRanges();
    this._sparkGroundAttr.clearUpdateRanges();
    this._pebbleMesh.instanceMatrix.clearUpdateRanges();
    this._pebbleMesh.instanceColor?.clearUpdateRanges();
    this._visorShrapnelMesh.instanceMatrix.clearUpdateRanges();
    this._visorShrapnelMesh.instanceColor?.clearUpdateRanges();
  }

  /**
   * Temporarily arm every initially-hidden VFX mesh with a tiny in-frustum,
   * non-degenerate primitive at `anchorPos` so startup `renderer.compileAsync()`
   * and warm-up render actually rasterize fragment shaders, blend states, and
   * dynamic `bufferSubData` uploads BEFORE the green flag (zero first-corner stutter!).
   */
  setPrewarm(active, anchorPos = null) {
    if (active) {
      let ax = 4, ay = 1.2, az = 0;
      if (anchorPos) {
        if (typeof anchorPos.x === "number" && Number.isFinite(anchorPos.x) && Number.isFinite(anchorPos.y) && Number.isFinite(anchorPos.z)) {
          ax = anchorPos.x; ay = anchorPos.y; az = anchorPos.z;
        } else if (Array.isArray(anchorPos) && Number.isFinite(anchorPos[0]) && Number.isFinite(anchorPos[1]) && Number.isFinite(anchorPos[2])) {
          ax = anchorPos[0]; ay = anchorPos[1]; az = anchorPos[2];
        }
      }
      const m = this._prewarmM4;
      m.makeScale(0.025, 0.025, 0.025);
      m.setPosition(ax, ay, az);

      // 1 tiny real non-degenerate triangle for skid ribbon
      const sp = this._skidPos;
      sp[0] = ax;        sp[1] = ay;        sp[2] = az;
      sp[3] = ax + 0.03; sp[4] = ay;        sp[5] = az;
      sp[6] = ax;        sp[7] = ay + 0.03; sp[8] = az + 0.03;
      const suv = this._skidUv;
      suv[0] = 0.45; suv[1] = 0.45; suv[2] = 0.55; suv[3] = 0.45; suv[4] = 0.45; suv[5] = 0.55;
      const sc = this._skidCol;
      for (let k = 0; k < 3; k++) {
        sc[k * 4] = 0.04; sc[k * 4 + 1] = 0.04; sc[k * 4 + 2] = 0.04; sc[k * 4 + 3] = 0.04;
      }
      this._skidGeo.attributes.position.needsUpdate = true;
      this._skidGeo.attributes.uv.needsUpdate = true;
      this._skidGeo.attributes.color.needsUpdate = true;
      this._skidGeo.setDrawRange(0, 3);
      this._skidMesh.visible = true;

      // Smoke / spray billboard instance 0
      this._smokeMesh.setMatrixAt(0, m);
      this._smokeMesh.instanceMatrix.needsUpdate = true;
      this._smokeColArr[0] = 0.85; this._smokeColArr[1] = 0.88; this._smokeColArr[2] = 0.92; this._smokeColArr[3] = 0.05;
      this._smokeColAttr.needsUpdate = true;
      this._smokeMetaArr[0] = 0; this._smokeMetaArr[1] = 0.2; this._smokeMetaArr[2] = ay - 0.5; this._smokeMetaArr[3] = 0;
      this._smokeMetaAttr.needsUpdate = true;
      this._smokeMesh.count = 1;
      this._smokeMesh.visible = true;

      // Atmospheric sunbeam dust motes prewarm
      this._moteMat.uniforms.uCamPos.value.set(ax, ay, az);
      this._moteMat.uniforms.uMoteOpacity.value = 0.02;
      this._moteMesh.visible = true;

      // Titanium spark instance 0
      this._sparkMesh.setMatrixAt(0, m);
      this._sparkMesh.instanceMatrix.needsUpdate = true;
      this._sparkColArr[0] = 1.0; this._sparkColArr[1] = 0.6; this._sparkColArr[2] = 0.2; this._sparkColArr[3] = 0.05;
      this._sparkColAttr.needsUpdate = true;
      this._sparkGroundArr[0] = ay - 0.15;
      this._sparkGroundAttr.needsUpdate = true;
      this._sparkMesh.count = 1;
      this._sparkMesh.visible = true;

      // Exhaust backfire plumes at anchorPos with tiny non-zero intensity
      this._flameGroup.position.set(ax, ay, az);
      this._flameOuterMat.uniforms.uIntensity.value = 0.01;
      this._flameInnerMat.uniforms.uIntensity.value = 0.01;
      this._flameGroup.visible = true;

      // Underbody spark bounce glow decal prewarm
      if (this._sparkBounceMesh) {
        this._sparkBounceMesh.position.set(ax, ay, az);
        this._sparkBounceMesh.material.opacity = 0.01;
        this._sparkBounceMesh.visible = true;
      }

      // 1 tiny real non-degenerate triangle for wingtip vortex ribbon
      const vp = this._vortexPos;
      vp[0] = ax;        vp[1] = ay;        vp[2] = az;
      vp[3] = ax + 0.03; vp[4] = ay;        vp[5] = az;
      vp[6] = ax;        vp[7] = ay + 0.03; vp[8] = az + 0.03;
      const vuv = this._vortexUv;
      vuv[0] = 0.25; vuv[1] = 0.45; vuv[2] = 0.35; vuv[3] = 0.50; vuv[4] = 0.25; vuv[5] = 0.55;
      const va = this._vortexAlpha;
      va[0] = 0.06; va[1] = 0.06; va[2] = 0.06;
      this._vortexGeo.attributes.position.needsUpdate = true;
      this._vortexGeo.attributes.uv.needsUpdate = true;
      this._vortexGeo.attributes.aAlpha.needsUpdate = true;
      this._vortexGeo.setDrawRange(0, 3);
      this._vortexMesh.visible = true;

      // Flying gravel pebble instance 0
      this._pebbleMesh.setMatrixAt(0, m);
      this._pebbleMesh.instanceMatrix.needsUpdate = true;
      if (this._pebbleMesh.instanceColor) this._pebbleMesh.instanceColor.needsUpdate = true;
      this._pebbleMesh.count = 1;
      this._pebbleMesh.visible = true;

      // 3D falling rain streak instance 0 (use instanceMatrix prewarm mode so matrix 0 renders at anchor)
      this._rainMesh.setMatrixAt(0, m);
      this._rainMesh.instanceMatrix.clearUpdateRanges();
      this._rainMesh.instanceMatrix.needsUpdate = true;
      this._rainMat.uniforms.uRainWrapMode.value = 0.0;
      this._rainMat.uniforms.uOpacity.value = 0.04;
      this._rainMesh.count = 1;
      this._rainMesh.visible = true;

      // Tarmac rain-splash micro-crown instance 0
      this._rainSplashMesh.setMatrixAt(0, m);
      this._rainSplashMesh.instanceMatrix.clearUpdateRanges();
      this._rainSplashMesh.instanceMatrix.needsUpdate = true;
      this._rainSplashMat.uniforms.uSplashWrapMode.value = 0.0;
      this._rainSplashMat.uniforms.uOpacity.value = 0.04;
      this._rainSplashMesh.count = 1;
      this._rainSplashMesh.visible = true;

      // Engine-bay HDR fire tongue instance 0
      this._fireMesh.setMatrixAt(0, m);
      this._fireMesh.instanceMatrix.needsUpdate = true;
      this._fireColArr[0] = 4.2; this._fireColArr[1] = 1.8; this._fireColArr[2] = 0.25; this._fireColArr[3] = 0.05;
      this._fireColAttr.needsUpdate = true;
      this._fireMesh.count = 1;
      this._fireMesh.visible = true;

      // Wall impact scuff decal instance 0
      this._wallScuffMesh.setMatrixAt(0, m);
      this._wallScuffMesh.instanceMatrix.needsUpdate = true;
      if (this._wallScuffMesh.instanceColor) this._wallScuffMesh.instanceColor.needsUpdate = true;
      this._wallScuffMesh.count = 1;
      this._wallScuffMesh.visible = true;

      // Off-track plowed turf/dirt gouge decal instance 0
      this._turfGougeMesh.setMatrixAt(0, m);
      this._turfGougeMesh.instanceMatrix.needsUpdate = true;
      if (this._turfGougeMesh.instanceColor) this._turfGougeMesh.instanceColor.needsUpdate = true;
      this._turfGougeMesh.count = 1;
      this._turfGougeMesh.visible = true;

      // Cockpit visor micro-shrapnel instance 0
      this._visorShrapnelMesh.setMatrixAt(0, m);
      this._visorShrapnelMesh.instanceMatrix.needsUpdate = true;
      if (this._visorShrapnelMesh.instanceColor) this._visorShrapnelMesh.instanceColor.needsUpdate = true;
      this._visorShrapnelMesh.count = 1;
      this._visorShrapnelMesh.visible = true;
    } else {
      this.reset();
    }
  }

  _writeSkidQuad(p0, r0, p1, r1, v0, v1, r, g, b, alpha) {
    const seg = this._skidHead;
    this._skidHead = (seg + 1) % MAX_SKIDS;

    const po = seg * 18;
    const uo = seg * 12;
    const co = seg * 24;

    const ax = p0.x - r0.x, ay = p0.y - r0.y, az = p0.z - r0.z;
    const bx = p0.x + r0.x, by = p0.y + r0.y, bz = p0.z + r0.z;
    const cx = p1.x - r1.x, cy = p1.y - r1.y, cz = p1.z - r1.z;
    const dx = p1.x + r1.x, dy = p1.y + r1.y, dz = p1.z + r1.z;

    const P = this._skidPos;
    P[po] = ax; P[po + 1] = ay; P[po + 2] = az;
    P[po + 3] = bx; P[po + 4] = by; P[po + 5] = bz;
    P[po + 6] = cx; P[po + 7] = cy; P[po + 8] = cz;
    P[po + 9] = bx; P[po + 10] = by; P[po + 11] = bz;
    P[po + 12] = dx; P[po + 13] = dy; P[po + 14] = dz;
    P[po + 15] = cx; P[po + 16] = cy; P[po + 17] = cz;

    const UV = this._skidUv;
    UV[uo] = 0; UV[uo + 1] = v0;
    UV[uo + 2] = 1; UV[uo + 3] = v0;
    UV[uo + 4] = 0; UV[uo + 5] = v1;
    UV[uo + 6] = 1; UV[uo + 7] = v0;
    UV[uo + 8] = 1; UV[uo + 9] = v1;
    UV[uo + 10] = 0; UV[uo + 11] = v1;

    const C = this._skidCol;
    for (let k = 0; k < 6; k++) {
      C[co + k * 4] = r;
      C[co + k * 4 + 1] = g;
      C[co + k * 4 + 2] = b;
      C[co + k * 4 + 3] = alpha;
    }
    // Each wheel appends one contiguous quad. Three merges adjacent
    // updates, including the separate ranges on either side of a wrap.
    const {position,uv,color} = this._skidGeo.attributes;
    position.addUpdateRange(po,18);
    uv.addUpdateRange(uo,12);
    color.addUpdateRange(co,24);
    position.needsUpdate = uv.needsUpdate = color.needsUpdate = true;
    this._skidGeo.drawRange.count = Math.max(this._skidGeo.drawRange.count, (seg + 1) * 6);
    this._skidMesh.visible = true;
  }

  _spawnSmoke(pos, vel, size0, size1, life, hexColor, peakAlpha = 0.52, drag = 2.0, vyAccel = 0.35, aspect = 1.0) {
    const p = this._smokePool[this._smokeCursor];
    this._smokeCursor = (this._smokeCursor + 1) % MAX_SMOKE;
    p.alive = true;
    p.age = 0;
    p.life = life;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.size0 = size0;
    p.size1 = size1;
    p.aspect = aspect;
    // Directional wet spray streaks (aspect > 1.2) align strictly to velocity — never spin randomly!
    if (aspect > 1.2) {
      p.rot = 0;
      p.spin = 0;
    } else {
      p.rot = Math.random() * Math.PI * 2;
      p.spin = (Math.random() - 0.5) * 3.4;
    }
    p.drag = drag;
    p.vyAccel = vyAccel;
    p.peakAlpha = peakAlpha;
    p.tile = (this._smokeCursor * 5 + Math.floor(Math.random() * 16)) & 15;
    p.groundY = pos.y - Math.max(0.08, size0 * 0.42);
    p.curlPhase = Math.random() * Math.PI * 2;
    this._cScratch.setHex(hexColor);
    p.r = this._cScratch.r;
    p.g = this._cScratch.g;
    p.b = this._cScratch.b;
  }

  _spawnSpark(pos, vel, life, groundY, r0, g0, b0, r1, g1, b1, gravity = 19.5, bounced = false) {
    const p = this._sparkPool[this._sparkCursor];
    this._sparkCursor = (this._sparkCursor + 1) % MAX_SPARKS;
    p.alive = true;
    p.age = 0;
    p.life = life;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.groundY = groundY;
    p.gravity = gravity;
    p.r0 = r0; p.g0 = g0; p.b0 = b0;
    p.r1 = r1; p.g1 = g1; p.b1 = b1;
    p.bounced = bounced;
  }

  _spawnFire(pos, vel, size0, size1, life, peakAlpha = 0.85, r = 5.0, g = 2.1, b = 0.25) {
    const f = this._firePool[this._fireCursor];
    this._fireCursor = (this._fireCursor + 1) % MAX_FIRE;
    f.alive = true;
    f.age = 0;
    f.life = life;
    f.pos.copy(pos);
    f.vel.copy(vel);
    f.size0 = size0;
    f.size1 = size1;
    f.aspect = 0.62 + Math.random() * 0.28;
    f.rot = (Math.random() - 0.5) * 0.55;
    f.spin = (Math.random() - 0.5) * 2.2;
    f.peakAlpha = peakAlpha;
    f.r = r;
    f.g = g;
    f.b = b;
  }

  /** Trigger a hot decaying PointLight flash at an impact site (zero light add/remove). */
  _triggerCrashLight(x, y, z, severity = 1.0, hotColor = 0xffb85c) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const sev = Math.max(0.2, Math.min(2.0, Number(severity) || 0.7));
    const peak = Math.min(9.0, Math.max(3.5, 4.0 + sev * 4.2));
    const dur = Math.min(0.32, Math.max(0.18, 0.18 + sev * 0.085));
    const curFrac = this._crashLightDuration > 1e-4 ? this._crashLightTimer / this._crashLightDuration : 0;
    const curVal = this._crashLightIntensity * curFrac * curFrac;
    if (peak >= curVal * 0.85 || this._crashLightTimer <= 0.02) {
      this._crashLightPos.set(x, y, z);
      this._crashLightIntensity = peak;
      this._crashLightDuration = dur;
      this._crashLightTimer = dur;
      this._crashLight.position.copy(this._crashLightPos);
      this._crashLight.color.setHex(hotColor);
      this._crashLight.intensity = peak;
    }
  }

  _spawnPebble(pos, vel, groundY, hexOverride = -1, scaleMul = 1.0) {
    const p = this._pebblePool[this._pebbleCursor];
    this._pebbleCursor = (this._pebbleCursor + 1) % MAX_PEBBLES;
    p.alive = true;
    p.age = 0;
    p.life = 0.42 + Math.random() * 0.44;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.groundY = groundY;
    p.rx = Math.random() * 6.283;
    p.ry = Math.random() * 6.283;
    p.rz = Math.random() * 6.283;
    p.wx = (Math.random() - 0.5) * 24;
    p.wy = (Math.random() - 0.5) * 24;
    p.wz = (Math.random() - 0.5) * 24;
    const base = (0.65 + Math.random() * 0.95) * scaleMul;
    p.sx = base * (0.85 + Math.random() * 0.45);
    p.sy = base * (0.65 + Math.random() * 0.40);
    p.sz = base * (0.85 + Math.random() * 0.45);
    p.hex = hexOverride >= 0 ? hexOverride : PEBBLE_COLORS[(Math.random() * PEBBLE_COLORS.length) | 0];
  }

  /** Burst fiery HDR titanium sparks at a world-space crash site. */
  emitImpactSparks(worldPos, severity = 1.0) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    const sev = Math.max(0.25, Math.min(2.0, severity));
    const count = Math.min(86, Math.max(28, Math.round(sev * 54)));
    const groundY = py - 0.25;
    this._triggerCrashLight(px, py + 0.24, pz, sev * 1.15, 0xffcc78);
    for (let k = 0; k < count; k++) {
      const ang = Math.random() * Math.PI * 2;
      const fast = (k % 3) === 0;
      const spd = fast
        ? (8.5 + Math.random() * (15.5 * sev + 6.5))
        : (4.2 + Math.random() * (10.5 * sev + 4.5));
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.44,
        py + 0.12 + Math.random() * 0.38,
        pz + (Math.random() - 0.5) * 0.44,
      );
      this._spawnVel.set(
        Math.cos(ang) * spd,
        2.4 + Math.random() * (7.6 * sev),
        Math.sin(ang) * spd,
      );
      const hot = fast || Math.random() > 0.35;
      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        fast ? (0.34 + Math.random() * 0.46) : (0.48 + Math.random() * 0.62),
        groundY,
        hot ? 7.6 : 5.4, hot ? 6.0 : 2.6, hot ? 3.4 : 0.42,
        3.8, 0.72, 0.08,
      );
    }
  }

  /**
   * Stamp a permanent streaked rubber + scarlet clearcoat paint-transfer impact scuff
   * decal onto Armco rails, concrete walls, or rock faces (pooled InstancedMesh, zero allocs).
   * barrierKind: 0=generic/rock, 1=3-course perimeter Armco, 2=single-course guardrail, 3=concrete wall.
   */
  addWallScuff(worldPos, worldNormal, severity = 1.0, material = MAT_STEEL, groundY = null, barrierKind = 0) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    let py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;

    if (worldNormal) {
      const nx = Array.isArray(worldNormal) ? worldNormal[0] : worldNormal.x;
      const ny = Array.isArray(worldNormal) ? worldNormal[1] : worldNormal.y;
      const nz = Array.isArray(worldNormal) ? worldNormal[2] : worldNormal.z;
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        // Keep Armco & concrete wall scuffs strictly vertical on the barrier face
        const flatN = (material === MAT_STEEL || material === MAT_CONCRETE) && Math.abs(ny) < 0.72;
        this._scuffNrm.set(nx, flatN ? 0 : ny, nz);
      } else {
        this._scuffNrm.set(0, 0, 1);
      }
    } else {
      this._scuffNrm.set(0, 0, 1);
    }
    if (this._scuffNrm.lengthSq() < 1e-6) this._scuffNrm.set(0, 0, 1);
    else this._scuffNrm.normalize();

    // Orthonormal tangent basis on the struck barrier plane
    if (Math.abs(this._scuffNrm.y) < 0.92) {
      this._scuffTan.crossVectors(this._worldUp, this._scuffNrm).normalize();
    } else {
      this._scuffTan.set(1, 0, 0);
    }
    this._scuffBit.crossVectors(this._scuffNrm, this._scuffTan).normalize();

    const sev = Math.max(0.2, Math.min(2.0, Number(severity) || 0.7));
    const width = 1.05 + Math.min(0.85, sev * 0.55) + (Math.random() - 0.5) * 0.16;
    // Clamp Armco scuff height strictly inside steel W-beam rails (never floating onto wire catch-fence!)
    const isArmco = material === MAT_STEEL || barrierKind === 1 || barrierKind === 2;
    const isPerimeterArmco = barrierKind === 1;
    const isConcrete = material === MAT_CONCRETE || barrierKind === 3;
    const height = isPerimeterArmco
      ? (0.26 + Math.min(0.14, sev * 0.10))
      : isArmco
        ? (0.24 + Math.min(0.11, sev * 0.08))
        : isConcrete
          ? (0.34 + Math.min(0.22, sev * 0.15))
          : (0.36 + Math.min(0.28, sev * 0.18));

    if (Number.isFinite(groundY)) {
      if (isPerimeterArmco) {
        // 3-course perimeter Armco spans ~0.11..1.09 m: center strictly inside W-beam steel (0.36..0.82 m)
        py = Math.max(groundY + 0.36, Math.min(groundY + 0.82, py));
      } else if (isArmco) {
        // Single-course guardrail W-beam sits ~0.34..0.72 m above ground: center strictly on beam face
        py = Math.max(groundY + 0.42, Math.min(groundY + 0.54, py));
      } else if (isConcrete) {
        py = Math.max(groundY + 0.34, Math.min(groundY + 0.72, py));
      }
    } else if (isArmco && !isPerimeterArmco) {
      py -= 0.16;
    }

    // Subtle scrape angle roll around wall normal (tight on horizontal Armco rails)
    const tilt = (Math.random() - 0.5) * (isArmco ? 0.08 : 0.18);
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    this._impTanA.set(
      this._scuffTan.x * ct + this._scuffBit.x * st,
      this._scuffTan.y * ct + this._scuffBit.y * st,
      this._scuffTan.z * ct + this._scuffBit.z * st,
    );
    this._impTanB.set(
      this._scuffBit.x * ct - this._scuffTan.x * st,
      this._scuffBit.y * ct - this._scuffTan.y * st,
      this._scuffBit.z * ct - this._scuffTan.z * st,
    );

    const slot = this._wallScuffCursor;
    this._wallScuffCursor = (slot + 1) % MAX_WALL_SCUFFS;
    this._wallScuffCount = Math.min(MAX_WALL_SCUFFS, this._wallScuffCount + 1);

    // Offset tightly flush (+0.028 m + tiny per-slot stagger) on verified barrier face: zero z-fighting, zero float
    const proud = 0.028 + (slot & 7) * 0.0012;
    this._scuffPos.set(
      px + this._scuffNrm.x * proud,
      py + this._scuffNrm.y * proud,
      pz + this._scuffNrm.z * proud,
    );
    this._m4.makeBasis(this._impTanA, this._impTanB, this._scuffNrm);
    this._m4.scale(this._s.set(width, height, 1));
    this._m4.setPosition(this._scuffPos);
    this._wallScuffMesh.setMatrixAt(slot, this._m4);

    // Material-tailored tint multiplier over black-rubber + scarlet-paint scuff texture
    const tintHex = material === MAT_CONCRETE ? 0xdcdad4
      : material === MAT_ROCK ? 0xd8b8a4
        : material === MAT_WOOD ? 0xc8b49c
          : 0xf4f6fa;
    this._wallScuffMesh.setColorAt(slot, this._cScratch.setHex(tintHex));
    this._wallScuffMesh.count = this._wallScuffCount;
    this._wallScuffMesh.visible = true;
    this._wallScuffMesh.instanceMatrix.needsUpdate = true;
    if (this._wallScuffMesh.instanceColor) this._wallScuffMesh.instanceColor.needsUpdate = true;
  }

  /**
   * Stamp a dark churned earth/mud plowed tire trench decal when sliding off-track
   * (pooled InstancedMesh, zero allocations).
   */
  addTurfGouge(worldPos, travelDir = null, surfaceNormal = null, width = 0.56, length = 1.38, wetness = 0) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;

    if (surfaceNormal) {
      const nx = Array.isArray(surfaceNormal) ? surfaceNormal[0] : surfaceNormal.x;
      const ny = Array.isArray(surfaceNormal) ? surfaceNormal[1] : surfaceNormal.y;
      const nz = Array.isArray(surfaceNormal) ? surfaceNormal[2] : surfaceNormal.z;
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        this._scuffNrm.set(nx, ny, nz);
      } else {
        this._scuffNrm.set(0, 1, 0);
      }
    } else {
      this._scuffNrm.set(0, 1, 0);
    }
    if (this._scuffNrm.lengthSq() < 1e-6) this._scuffNrm.set(0, 1, 0);
    else this._scuffNrm.normalize();

    if (travelDir) {
      const dx = Array.isArray(travelDir) ? travelDir[0] : travelDir.x;
      const dy = Array.isArray(travelDir) ? travelDir[1] : travelDir.y;
      const dz = Array.isArray(travelDir) ? travelDir[2] : travelDir.z;
      if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)) {
        this._gougeDir.set(dx, dy, dz);
      } else {
        this._gougeDir.set(0, 0, 1);
      }
    } else {
      this._gougeDir.set(0, 0, 1);
    }
    // Project travel direction onto ground plane perpendicular to surface normal
    const dotN = this._gougeDir.dot(this._scuffNrm);
    this._gougeDir.addScaledVector(this._scuffNrm, -dotN);
    if (this._gougeDir.lengthSq() < 1e-5) this._gougeDir.set(0, 0, 1);
    else this._gougeDir.normalize();

    this._gougeRight.crossVectors(this._scuffNrm, this._gougeDir);
    if (this._gougeRight.lengthSq() < 1e-5) this._gougeRight.set(1, 0, 0);
    else this._gougeRight.normalize();
    this._gougeDir.crossVectors(this._gougeRight, this._scuffNrm).normalize();

    const slot = this._turfGougeCursor;
    this._turfGougeCursor = (slot + 1) % MAX_TURF_GOUGES;
    this._turfGougeCount = Math.min(MAX_TURF_GOUGES, this._turfGougeCount + 1);

    const proud = 0.020 + (slot & 7) * 0.0009;
    this._gougePos.set(
      px + this._scuffNrm.x * proud,
      py + this._scuffNrm.y * proud,
      pz + this._scuffNrm.z * proud,
    );
    this._m4.makeBasis(this._gougeRight, this._scuffNrm, this._gougeDir);
    this._m4.scale(this._s.set(width, 1, length));
    this._m4.setPosition(this._gougePos);
    this._turfGougeMesh.setMatrixAt(slot, this._m4);

    // Natural earthy damp brown loam tint when wet, dusty brown soil when dry
    const wetDark = Math.min(1, Math.max(0, wetness || 0));
    const shade = 0.98 - wetDark * 0.28;
    this._cScratch.setRGB(shade, shade * 0.94, shade * 0.86);
    this._turfGougeMesh.setColorAt(slot, this._cScratch);
    this._turfGougeMesh.count = this._turfGougeCount;
    this._turfGougeMesh.visible = true;
    this._turfGougeMesh.instanceMatrix.needsUpdate = true;
    if (this._turfGougeMesh.instanceColor) this._turfGougeMesh.instanceColor.needsUpdate = true;
  }

  /** Explosive tire-blowout smoke cloud, shredded rubber chunks & rim-scrape sparks. */
  emitTireBlowout(worldPos, groundY = null) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;

    const gy = Number.isFinite(groundY) ? groundY : (py - 0.30);
    // Dense expanding radial pressurized tire blowout smoke + shredded black rubber cloud
    for (let k = 0; k < 14; k++) {
      const ang = (k / 14) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const spd = 2.4 + Math.random() * 5.2;
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.28,
        py + (Math.random() - 0.3) * 0.26,
        pz + (Math.random() - 0.5) * 0.28,
      );
      this._spawnVel.set(
        Math.cos(ang) * spd,
        1.1 + Math.random() * 2.8,
        Math.sin(ang) * spd,
      );
      const hex = (k % 3 === 0) ? 0xd8dfe8 : (k % 2 === 0 ? 0x262a32 : 0x525864);
      this._spawnSmoke(
        this._spawnPos,
        this._spawnVel,
        0.24 + Math.random() * 0.14,
        1.65 + Math.random() * 0.85,
        0.85 + Math.random() * 0.55,
        hex,
        0.58 + Math.random() * 0.14,
        1.75,
        0.48,
        1.0,
      );
    }
    // Flying dark shredded rubber sidewall chunks
    for (let k = 0; k < 16; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 4.2 + Math.random() * 8.5;
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.25,
        py + 0.05 + Math.random() * 0.22,
        pz + (Math.random() - 0.5) * 0.25,
      );
      this._spawnVel.set(
        Math.cos(ang) * spd,
        2.5 + Math.random() * 5.0,
        Math.sin(ang) * spd,
      );
      const hex = RUBBER_CRUMB_COLORS[(Math.random() * RUBBER_CRUMB_COLORS.length) | 0];
      this._spawnPebble(this._spawnPos, this._spawnVel, gy, hex, 1.55);
    }
    // Brief bright magnesium rim-spark flash
    for (let k = 0; k < 8; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 4.0 + Math.random() * 7.0;
      this._spawnPos.set(px, py + 0.04, pz);
      this._spawnVel.set(Math.cos(ang) * spd, 1.8 + Math.random() * 3.8, Math.sin(ang) * spd);
      this._spawnSpark(this._spawnPos, this._spawnVel, 0.20 + Math.random() * 0.22, gy, 5.6, 3.8, 1.6, 2.8, 0.55, 0.06);
    }
  }

  /** Lightweight dusty puff emitted when heavy rock/masonry debris chunks bounce or roll. */
  emitBounceDust(worldPos, material = MAT_CONCRETE, intensity = 0.6) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    const inten = Math.max(0.2, Math.min(1.0, intensity));
    const hex = material === MAT_ROCK ? 0xc27048
      : material === MAT_WOOD ? 0x6c5236
        : 0xc4c0b6;
    const puffs = inten > 0.65 ? 2 : 1;
    for (let k = 0; k < puffs; k++) {
      this._spawnPos.set(px + (Math.random() - 0.5) * 0.16, py + 0.06, pz + (Math.random() - 0.5) * 0.16);
      this._spawnVel.set((Math.random() - 0.5) * 1.4, 0.55 + Math.random() * 0.9, (Math.random() - 0.5) * 1.4);
      this._spawnSmoke(
        this._spawnPos,
        this._spawnVel,
        0.16,
        0.72 + inten * 0.48,
        0.48 + Math.random() * 0.28,
        hex,
        0.26 + inten * 0.18,
        2.1,
        -0.45,
        1.0,
      );
    }
  }

  /**
   * Backward-compatible thin alias for unified single-dispatch emitMaterialImpact()
   * (note legacy argument order: material before severity).
   */
  emitMaterialCrashBurst(worldPos, worldNormal, material = MAT_STEEL, severity = 1.0, groundY = null) {
    return this.emitMaterialImpact(worldPos, worldNormal, severity, material, groundY);
  }

  /**
   * Subtle fast dark carbon specks whipping briefly across the near-camera cockpit visor
   * on severe non-frangible impacts (pre-allocated pool, zero alloc, cleared on reset).
   */
  emitCockpitShrapnel(severity = 1.0) {
    const sev = Math.max(0.25, Math.min(2.0, Number(severity) || 0.7));
    const count = Math.min(MAX_VISOR_SHRAPNEL, Math.max(12, Math.round(sev * 24)));
    for (let k = 0; k < count; k++) {
      const s = this._visorShrapnelPool[this._visorShrapnelCursor];
      this._visorShrapnelCursor = (this._visorShrapnelCursor + 1) % MAX_VISOR_SHRAPNEL;
      const side = (k & 1) === 0 ? -1 : 1;
      s.alive = true;
      s.age = 0;
      s.life = 0.14 + Math.random() * 0.14;
      // Spawn strictly in upper/outer visor periphery ahead of the cockpit rim (never over steering wheel/lap!)
      s.lx = side * (0.14 + Math.random() * 0.24);
      s.ly = 0.02 + Math.random() * 0.20;
      s.lz = -0.44 - Math.random() * 0.36;
      s.vx = -side * (0.55 + Math.random() * 1.25 * sev) + (Math.random() - 0.5) * 0.5;
      s.vy = -0.22 - Math.random() * 0.75 * sev + (Math.random() - 0.35) * 0.35;
      s.vz = 0.45 + Math.random() * 0.85;
      s.rx = Math.random() * 6.283;
      s.ry = Math.random() * 6.283;
      s.rz = Math.random() * 6.283;
      s.wx = (Math.random() - 0.5) * 32;
      s.wy = (Math.random() - 0.5) * 32;
      s.wz = (Math.random() - 0.5) * 32;
      s.scale = 0.42 + Math.random() * 0.56;
      s.hex = VISOR_SHRAPNEL_COLORS[(Math.random() * VISOR_SHRAPNEL_COLORS.length) | 0];
    }
  }

  /**
   * Authoritative single-dispatch material-tailored destruction & impact burst reusing
   * prewarmed spark, puff, crash-light, and 3D fragment pools (ZERO runtime shader compiles,
   * ZERO allocations, true sampled terrain groundY for bounce!).
   * material: 0=RUBBER, 1=STEEL, 2=CONCRETE, 3=WOOD, 4=ROCK, 5=FOAM, 6=PLASTIC.
   */
  emitMaterialImpact(worldPos, worldNormal = null, severity = 1.0, material = MAT_STEEL, groundY = null) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    this._impPos.set(px, py, pz);

    if (worldNormal) {
      const nx = Array.isArray(worldNormal) ? worldNormal[0] : worldNormal.x;
      const ny = Array.isArray(worldNormal) ? worldNormal[1] : worldNormal.y;
      const nz = Array.isArray(worldNormal) ? worldNormal[2] : worldNormal.z;
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        this._impNrm.set(nx, ny, nz);
      } else {
        this._impNrm.set(0, 1, 0);
      }
    } else {
      this._impNrm.set(0, 1, 0);
    }
    if (this._impNrm.lengthSq() < 1e-6) this._impNrm.set(0, 1, 0);
    else this._impNrm.normalize();

    if (Math.abs(this._impNrm.y) < 0.92) {
      this._impTanA.set(-this._impNrm.z, 0, this._impNrm.x).normalize();
    } else {
      this._impTanA.set(1, 0, 0);
    }
    this._impTanB.crossVectors(this._impNrm, this._impTanA).normalize();

    const sev = Math.max(0.15, Math.min(2.0, Number(severity) || 0.7));
    const gy = Number.isFinite(groundY) ? groundY : (py - 0.28);

    // 1. Directional Two-Tier HDR Tungsten & Magnesium Spark Fountains + Ignition Flash + Crash PointLight
    let sparkCount = 0;
    const isSteel = material === MAT_STEEL;
    const isSolidMasonry = material === MAT_CONCRETE || material === MAT_ROCK;
    if (isSteel) {
      sparkCount = Math.min(112, Math.max(32, Math.round(sev * 72)));
      this._triggerCrashLight(px + this._impNrm.x * 0.25, py + 0.24, pz + this._impNrm.z * 0.25, sev * 1.35, 0xffd896);
    } else if (isSolidMasonry) {
      sparkCount = Math.min(72, Math.max(20, Math.round(sev * 46)));
      if (sev >= 0.35) {
        this._triggerCrashLight(px + this._impNrm.x * 0.25, py + 0.24, pz + this._impNrm.z * 0.25, sev * 1.05, 0xffae4a);
      }
    } else if (material === MAT_RUBBER && sev > 0.45) {
      sparkCount = Math.min(22, Math.max(8, Math.round(sev * 14)));
      if (sev >= 0.75) {
        this._triggerCrashLight(px + this._impNrm.x * 0.22, py + 0.20, pz + this._impNrm.z * 0.22, sev * 0.65, 0xff9a38);
      }
    }

    for (let k = 0; k < sparkCount; k++) {
      const ang = Math.random() * Math.PI * 2;
      const needle = (k % 3) === 0;
      const fan = isSteel ? (needle ? 0.42 + Math.random() * 0.95 : 0.60 + Math.random() * 1.35)
        : (0.40 + Math.random() * 1.25);
      const spd = isSteel
        ? (needle ? (6.8 + Math.random() * (10.5 * sev + 4.5)) : (3.6 + Math.random() * (8.2 * sev + 3.2)))
        : (needle ? (5.4 + Math.random() * (9.0 * sev + 3.6)) : (3.0 + Math.random() * (6.8 * sev + 2.8)));
      const ca = Math.cos(ang) * fan;
      const sa = Math.sin(ang) * fan;
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.38,
        py + 0.06 + Math.random() * 0.30,
        pz + (Math.random() - 0.5) * 0.38,
      );
      // Realistic grounded parabolic F1 spark arcs (skip off tarmac instead of shooting into the sky!)
      this._spawnVel.set(
        (this._impNrm.x * 0.72 + this._impTanA.x * ca + this._impTanB.x * sa) * spd,
        Math.max(0.85, (this._impNrm.y * 0.35 + 0.24 + Math.random() * 0.56) * spd * (needle ? 0.42 : 0.48)),
        (this._impNrm.z * 0.72 + this._impTanA.z * ca + this._impTanB.z * sa) * spd,
      );
      const tungsten = needle && Math.random() > 0.35;
      const life = needle ? (0.30 + Math.random() * 0.40) : (0.46 + Math.random() * 0.56);
      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        life,
        gy,
        isSteel ? (tungsten ? 6.4 : 5.4) : (tungsten ? 5.6 : 4.4),
        isSteel ? (tungsten ? 4.8 : 2.3) : (tungsten ? 3.8 : 1.7),
        isSteel ? (tungsten ? 2.2 : 0.28) : (tungsten ? 1.15 : 0.20),
        isSteel ? 2.8 : 2.4,
        isSteel ? 0.52 : 0.38,
        isSteel ? 0.05 : 0.03,
      );
    }

    // Brief incandescent magnesium/titanium spark-ignition plasma flash on violent solid impacts
    if ((isSteel || isSolidMasonry) && sev >= 0.72) {
      const flashCount = Math.min(7, Math.max(3, Math.round(sev * 4)));
      for (let k = 0; k < flashCount; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 1.2 + Math.random() * (3.2 * sev);
        this._spawnPos.set(
          px + this._impNrm.x * 0.14 + (Math.random() - 0.5) * 0.34,
          py + 0.12 + Math.random() * 0.28,
          pz + this._impNrm.z * 0.14 + (Math.random() - 0.5) * 0.34,
        );
        this._spawnVel.set(
          this._impNrm.x * (1.8 + Math.random() * 2.2) + Math.cos(ang) * spd * 0.5,
          1.2 + Math.random() * 2.4,
          this._impNrm.z * (1.8 + Math.random() * 2.2) + Math.sin(ang) * spd * 0.5,
        );
        this._spawnFire(
          this._spawnPos,
          this._spawnVel,
          0.18 + Math.random() * 0.16,
          0.62 + sev * 0.34 + Math.random() * 0.22,
          0.12 + Math.random() * 0.10,
          Math.min(0.92, 0.56 + sev * 0.24),
          isSteel ? 7.4 : 6.2,
          isSteel ? 4.4 : 2.8,
          isSteel ? 1.45 : 0.55,
        );
      }
    }

    // 2. Material-tailored Shockwave Ring + Towering Volumetric Dust, Carbon-Powder, Rubber, Masonry, or Canopy Plumes
    if (material === MAT_WOOD) {
      // Tree-smash canopy pine-needle / leaf / bark cloud spawning from both trunk & upper crown
      const leafPuffs = Math.min(26, Math.max(12, Math.round(sev * 18)));
      for (let k = 0; k < leafPuffs; k++) {
        const fromCanopy = k >= 6;
        const ang = Math.random() * Math.PI * 2;
        const spd = (fromCanopy ? 2.0 : 2.8) + Math.random() * (4.8 * sev + 1.8);
        this._spawnPos.set(
          px + (Math.random() - 0.5) * (fromCanopy ? 1.85 : 0.72),
          py + (fromCanopy ? (1.05 + Math.random() * 2.15) : (0.15 + Math.random() * 0.58)),
          pz + (Math.random() - 0.5) * (fromCanopy ? 1.85 : 0.72),
        );
        this._spawnVel.set(
          Math.cos(ang) * spd + this._impNrm.x * 1.5,
          fromCanopy ? (0.4 + Math.random() * 2.0) : (1.6 + Math.random() * 2.9 * sev),
          Math.sin(ang) * spd + this._impNrm.z * 1.5,
        );
        const foliageHex = fromCanopy
          ? (Math.random() > 0.35 ? 0x2f5a24 : 0x416e2e)
          : (Math.random() > 0.45 ? 0x6b4b2e : 0x3b6329);
        this._spawnSmoke(
          this._spawnPos,
          this._spawnVel,
          fromCanopy ? 0.32 : 0.24,
          fromCanopy ? (1.85 + Math.random() * 0.65) : 1.65,
          1.15 + Math.random() * 0.65,
          foliageHex,
          0.48 + Math.min(0.20, sev * 0.14),
          1.40,
          -1.05,
          1.0,
        );
      }
      // Twigs, bark splinters & canopy leaves bouncing off true terrain groundY
      const twigCount = Math.min(32, Math.max(14, Math.round(sev * 22)));
      for (let k = 0; k < twigCount; k++) {
        const fromCanopy = (k & 1) === 0;
        const ang = Math.random() * Math.PI * 2;
        const spd = 2.6 + Math.random() * (6.8 * sev + 2.6);
        this._spawnPos.set(
          px + (Math.random() - 0.5) * (fromCanopy ? 1.5 : 0.55),
          py + (fromCanopy ? (1.1 + Math.random() * 1.9) : (0.2 + Math.random() * 0.5)),
          pz + (Math.random() - 0.5) * (fromCanopy ? 1.5 : 0.55),
        );
        this._spawnVel.set(
          Math.cos(ang) * spd + this._impNrm.x * 2.2,
          (fromCanopy ? 0.8 : 2.8) + Math.random() * (4.6 * sev),
          Math.sin(ang) * spd + this._impNrm.z * 2.2,
        );
        const palette = fromCanopy ? CANOPY_LEAF_COLORS : WOOD_SPLINTER_COLORS;
        const hex = palette[(Math.random() * palette.length) | 0];
        this._spawnPebble(this._spawnPos, this._spawnVel, gy, hex, fromCanopy ? 1.40 : 1.85);
      }
      return;
    }

    // Pressurized radial ground-skimming shockwave ring of carbon-powder & tarmac dust on solid impacts
    if ((isSteel || isSolidMasonry || material === MAT_RUBBER) && sev >= 0.30) {
      const ringCount = Math.min(18, Math.max(8, Math.round(sev * 11)));
      const ringHexA = material === MAT_ROCK ? 0xc8784e
        : material === MAT_CONCRETE ? 0xc8c4ba
          : material === MAT_RUBBER ? 0x262a32
            : 0x3e444e;
      const ringHexB = material === MAT_ROCK ? 0x9c5636
        : material === MAT_CONCRETE ? 0x9e9a92
          : 0x626872;
      for (let k = 0; k < ringCount; k++) {
        const ang = (k / ringCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
        const spd = 5.5 + Math.random() * (6.5 * sev + 2.8);
        this._spawnPos.set(
          px + Math.cos(ang) * 0.24,
          gy + 0.14 + Math.random() * 0.16,
          pz + Math.sin(ang) * 0.24,
        );
        this._spawnVel.set(
          Math.cos(ang) * spd + this._impNrm.x * (2.2 * sev),
          0.35 + Math.random() * 0.85,
          Math.sin(ang) * spd + this._impNrm.z * (2.2 * sev),
        );
        this._spawnSmoke(
          this._spawnPos,
          this._spawnVel,
          0.26 + Math.random() * 0.14,
          1.75 + sev * 0.65 + Math.random() * 0.55,
          0.75 + Math.random() * 0.55,
          (k & 1) ? ringHexB : ringHexA,
          0.42 + Math.min(0.22, sev * 0.15),
          2.65,
          0.18,
          1.35, // fast radially elongated shock blast wisp!
        );
      }
    }

    let puffCount = 0;
    let puffHexA = 0xbcb8ae, puffHexB = 0xa6a298, puffHexC = 0x484e58;
    let puffAlpha = 0.48, puffSize0 = 0.28, puffSize1 = 1.85, puffLife = 1.05, puffVyAcc = 0.28, puffDrag = 1.65;

    if (isSteel) {
      // Pulverized dark carbon-fiber powder + warm dusty tarmac & metallic crash vapor
      puffCount = Math.min(28, Math.max(10, Math.round(sev * 18)));
      puffHexA = 0x3a404a; puffHexB = 0x6c727c; puffHexC = 0x9a968c;
      puffAlpha = 0.46; puffSize0 = 0.28; puffSize1 = 2.15 + sev * 0.72; puffLife = 1.28; puffVyAcc = 0.48; puffDrag = 1.62;
    } else if (material === MAT_CONCRETE) {
      puffCount = Math.min(38, Math.max(14, Math.round(sev * 25)));
      puffHexA = 0xd6d2c8; puffHexB = 0xb4b0a6; puffHexC = 0x52565e;
      puffAlpha = 0.56; puffSize0 = 0.36; puffSize1 = 2.65 + sev * 0.88; puffLife = 1.55; puffVyAcc = -0.28; puffDrag = 1.42;
    } else if (material === MAT_ROCK) {
      puffCount = Math.min(38, Math.max(14, Math.round(sev * 25)));
      puffHexA = 0xd68054; puffHexB = 0xb25f3a; puffHexC = 0x8c4a2c;
      puffAlpha = 0.56; puffSize0 = 0.36; puffSize1 = 2.65 + sev * 0.88; puffLife = 1.55; puffVyAcc = -0.28; puffDrag = 1.42;
    } else if (material === MAT_RUBBER) {
      puffCount = Math.min(32, Math.max(12, Math.round(sev * 20)));
      puffHexA = 0x1b1e24; puffHexB = 0x32363f; puffHexC = 0x525864;
      puffAlpha = 0.56; puffSize0 = 0.28; puffSize1 = 2.05 + sev * 0.65; puffLife = 1.32; puffVyAcc = 0.24; puffDrag = 1.58;
    } else if (material === MAT_FOAM) {
      puffCount = Math.min(20, Math.max(8, Math.round(sev * 13)));
      puffHexA = 0xf4f6fa; puffHexB = 0xdce2ea; puffHexC = 0xe8edf4;
      puffAlpha = 0.52; puffSize0 = 0.24; puffSize1 = 1.50; puffLife = 0.86; puffVyAcc = -0.15; puffDrag = 1.90;
    } else if (material === MAT_PLASTIC) {
      puffCount = Math.min(14, Math.max(6, Math.round(sev * 9)));
      puffHexA = 0xff6818; puffHexB = 0xf4f6f8; puffHexC = 0xe8d0c0;
      puffAlpha = 0.46; puffSize0 = 0.20; puffSize1 = 1.18; puffLife = 0.68; puffVyAcc = -0.22; puffDrag = 1.90;
    }

    for (let k = 0; k < puffCount; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.8 + Math.random() * (5.2 * sev + 2.0);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.72,
        py + 0.10 + Math.random() * 0.58,
        pz + (Math.random() - 0.5) * 0.72,
      );
      this._spawnVel.set(
        (this._impNrm.x * 0.62 + this._impTanA.x * ca * 0.88 + this._impTanB.x * sa * 0.88) * spd,
        1.25 + Math.random() * (3.45 * sev + 0.9),
        (this._impNrm.z * 0.62 + this._impTanA.z * ca * 0.88 + this._impTanB.z * sa * 0.88) * spd,
      );
      const hex = (k % 3 === 0) ? puffHexC : ((k & 1) ? puffHexB : puffHexA);
      this._spawnSmoke(
        this._spawnPos,
        this._spawnVel,
        puffSize0 * (0.85 + Math.random() * 0.38),
        puffSize1 * (0.82 + Math.random() * 0.42),
        puffLife * (0.78 + Math.random() * 0.52),
        hex,
        puffAlpha * Math.min(1.18, 0.74 + sev * 0.32),
        puffDrag,
        puffVyAcc,
        1.0,
      );
    }

    // 3. Tumbling 3D Material Crumbs / Stone Chips / Rubber & Carbon Chunks via prewarmed pebble pool
    let chipPalette = null;
    let chipCount = 0;
    let chipScale = 1.15;
    if (material === MAT_RUBBER) { chipPalette = RUBBER_CRUMB_COLORS; chipCount = Math.min(30, Math.max(10, Math.round(sev * 18))); chipScale = 1.42; }
    else if (material === MAT_STEEL) { chipPalette = RUBBER_CRUMB_COLORS; chipCount = Math.min(20, Math.max(8, Math.round(sev * 13))); chipScale = 1.10; }
    else if (material === MAT_CONCRETE) { chipPalette = CONCRETE_CHIP_COLORS; chipCount = Math.min(34, Math.max(12, Math.round(sev * 20))); chipScale = 1.72; }
    else if (material === MAT_ROCK) { chipPalette = ROCK_CHIP_COLORS; chipCount = Math.min(34, Math.max(12, Math.round(sev * 20))); chipScale = 1.78; }
    else if (material === MAT_FOAM) { chipPalette = FOAM_FLECK_COLORS; chipCount = Math.min(24, Math.max(9, Math.round(sev * 15))); chipScale = 0.82; }
    else if (material === MAT_PLASTIC) { chipPalette = PLASTIC_FLECK_COLORS; chipCount = Math.min(16, Math.max(6, Math.round(sev * 10))); chipScale = 0.64; }

    if (chipPalette && chipCount > 0) {
      for (let k = 0; k < chipCount; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 3.0 + Math.random() * (7.0 * sev + 2.8);
        const ca = Math.cos(ang), sa = Math.sin(ang);
        this._spawnPos.set(
          px + (Math.random() - 0.5) * 0.45,
          py + 0.12 + Math.random() * 0.42,
          pz + (Math.random() - 0.5) * 0.45,
        );
        this._spawnVel.set(
          (this._impNrm.x * 0.58 + this._impTanA.x * ca + this._impTanB.x * sa) * spd,
          2.3 + Math.random() * (4.7 * sev + 1.4),
          (this._impNrm.z * 0.58 + this._impTanA.z * ca + this._impTanB.z * sa) * spd,
        );
        const hex = chipPalette[(Math.random() * chipPalette.length) | 0];
        this._spawnPebble(this._spawnPos, this._spawnVel, gy, hex, chipScale);
      }
    }
  }

  /**
   * Localized structural-seam fracture burst when a wing, nose, sidepod, or wheel shears off
   * (zero allocations, uses prewarmed smoke & spark pools).
   */
  emitPartDetachBurst(worldPos, normal = null, severity = 1.0, isWheel = false, groundY = null) {
    if (!worldPos) return;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    const sev = Math.max(0.35, Math.min(2.0, Number(severity) || 1.0));
    const gy = Number.isFinite(groundY) ? groundY : (py - 0.30);
    const nx = normal ? (Array.isArray(normal) ? normal[0] : normal.x) : 0;
    const ny = normal ? (Array.isArray(normal) ? normal[1] : normal.y) : 1;
    const nz = normal ? (Array.isArray(normal) ? normal[2] : normal.z) : 0;

    // 1. Carbon-fiber delamination dust / wheel-shear rubber smoke puff at fracture seam
    const puffs = isWheel ? 16 : 10;
    for (let k = 0; k < puffs; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.8 + Math.random() * (4.6 * sev);
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.36,
        py + (Math.random() - 0.3) * 0.28,
        pz + (Math.random() - 0.5) * 0.36,
      );
      this._spawnVel.set(
        nx * 2.0 + Math.cos(ang) * spd,
        1.1 + ny * 1.4 + Math.random() * 2.4,
        nz * 2.0 + Math.sin(ang) * spd,
      );
      const hex = isWheel
        ? ((k % 3 === 0) ? 0x1b1f26 : (k & 1) ? 0x343a44 : 0x58606c)
        : ((k & 1) ? 0x262b34 : 0x484f5c);
      this._spawnSmoke(
        this._spawnPos,
        this._spawnVel,
        0.22 + Math.random() * 0.14,
        isWheel ? (1.85 + Math.random() * 0.75) : (1.35 + Math.random() * 0.55),
        isWheel ? (1.05 + Math.random() * 0.65) : (0.78 + Math.random() * 0.48),
        hex,
        isWheel ? 0.54 : 0.44,
        1.75,
        0.32,
        1.0,
      );
    }

    // 2. Incandescent brake-rotor embers (wheel shear) or titanium fastener snap sparks (aero detach)
    const sparks = isWheel ? 36 : 12;
    if (isWheel) this._triggerCrashLight(px, py + 0.18, pz, sev * 1.10, 0xffaa42);
    for (let k = 0; k < sparks; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (isWheel ? 3.8 : 3.2) + Math.random() * (7.5 * sev);
      this._spawnPos.set(
        px + (Math.random() - 0.5) * 0.24,
        py + (Math.random() - 0.2) * 0.22,
        pz + (Math.random() - 0.5) * 0.24,
      );
      this._spawnVel.set(
        nx * 2.2 + Math.cos(ang) * spd,
        1.1 + Math.random() * (3.2 * sev),
        nz * 2.2 + Math.sin(ang) * spd,
      );
      const hot = isWheel ? (k % 3 === 0) : (k % 2 === 0);
      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        isWheel ? (0.38 + Math.random() * 0.52) : (0.22 + Math.random() * 0.32),
        gy,
        hot ? 6.2 : 5.0,
        hot ? 4.2 : 1.9,
        hot ? 1.5 : 0.18,
        2.6, 0.42, 0.04,
      );
    }
  }

  /** Zero-alloc pressurized white radiator steam emitter at left (+1) or right (-1) sidepod core. */
  _emitRadiatorSteam(sideSign, dmg, carSpd) {
    const t = Math.min(1, Math.max(0, (dmg - 0.30) / 0.70));
    this._spawnPos.set(
      sideSign * 0.48 + (Math.random() - 0.5) * 0.04,
      0.24 + Math.random() * 0.05,
      -0.10 + (Math.random() - 0.5) * 0.14,
    ).applyQuaternion(this._dmgQ).add(this._dmgPos);

    const slipBack = 1.2 + Math.min(8.5, carSpd * 0.14);
    const jetOut = sideSign * (1.15 + t * 1.15) + (Math.random() - 0.5) * 0.55;
    this._spawnVel.set(
      this._dmgVel.x * 0.25 - this._dmgFwd.x * slipBack + this._dmgRight.x * jetOut,
      1.65 + t * 1.55 + Math.random() * 0.70,
      this._dmgVel.z * 0.25 - this._dmgFwd.z * slipBack + this._dmgRight.z * jetOut,
    );
    this._spawnSmoke(
      this._spawnPos,
      this._spawnVel,
      0.20 + t * 0.09,
      1.05 + t * 0.60,
      0.56 + Math.random() * 0.36,
      Math.random() > 0.40 ? 0xf4f8fc : 0xe4edf6,
      0.42 + t * 0.34,
      1.65,
      1.95, // pressurized hot rising steam buoyancy
      1.0,
    );
  }

  /**
   * Continuous crash-damage plumes: directional radiator coolant steam from exposed sidepod cores,
   * dark blue-grey engine oil smoke from rear cover, and continuous metallic tarmac
   * scrape sparks when dragging a damaged floor or missing wheel corner (zero allocs).
   */
  updateDamagePlumes(dtSec, carPos, carQuat, carLinVel, dmg = null) {
    const dt = Math.min(Math.max(dtSec || 0, 0), 0.05);
    if (dt <= 0 || !carPos) return;
    const radiatorDmg = Number(dmg?.radiatorDmg) || 0;
    const radDmgL = Number(dmg?.radDmgL) || 0;
    const radDmgR = Number(dmg?.radDmgR) || 0;
    const engineDmg = Number(dmg?.engineDmg) || 0;
    const overallDmg = Math.max(0, Math.min(1, Number(dmg?.overallDmg) || 0));
    const scrapeIntensity = Number(dmg?.scrapeIntensity) || 0;
    const scrapeWorldPos = dmg?.scrapeWorldPos ?? null;

    const cpx = Array.isArray(carPos) ? carPos[0] : carPos.x;
    const cpy = Array.isArray(carPos) ? carPos[1] : carPos.y;
    const cpz = Array.isArray(carPos) ? carPos[2] : carPos.z;
    if (!Number.isFinite(cpx) || !Number.isFinite(cpy) || !Number.isFinite(cpz)) return;
    this._dmgPos.set(cpx, cpy, cpz);

    if (carQuat) {
      const qx = Array.isArray(carQuat) ? carQuat[0] : carQuat.x;
      const qy = Array.isArray(carQuat) ? carQuat[1] : carQuat.y;
      const qz = Array.isArray(carQuat) ? carQuat[2] : carQuat.z;
      const qw = Array.isArray(carQuat) ? carQuat[3] : carQuat.w;
      if (Number.isFinite(qx) && Number.isFinite(qy) && Number.isFinite(qz) && Number.isFinite(qw)) {
        this._dmgQ.set(qx, qy, qz, qw).normalize();
      } else {
        this._dmgQ.identity();
      }
    } else {
      this._dmgQ.identity();
    }

    if (carLinVel) {
      const vx = Array.isArray(carLinVel) ? carLinVel[0] : carLinVel.x;
      const vy = Array.isArray(carLinVel) ? carLinVel[1] : carLinVel.y;
      const vz = Array.isArray(carLinVel) ? carLinVel[2] : carLinVel.z;
      this._dmgVel.set(Number.isFinite(vx) ? vx : 0, Number.isFinite(vy) ? vy : 0, Number.isFinite(vz) ? vz : 0);
    } else {
      this._dmgVel.set(0, 0, 0);
    }

    this._dmgFwd.set(0, 0, 1).applyQuaternion(this._dmgQ).normalize();
    this._dmgUp.set(0, 1, 0).applyQuaternion(this._dmgQ).normalize();
    this._dmgRight.set(1, 0, 0).applyQuaternion(this._dmgQ).normalize();
    const carSpd = this._dmgVel.length();

    // 1. Directional Pressurized Radiator Coolant Steam (sidepod radiator core at ±0.48, +0.24, -0.10)
    if (radDmgL > 0.30 || radDmgR > 0.30) {
      if (radDmgL > 0.30) {
        const tL = Math.min(1, (radDmgL - 0.30) / 0.70);
        const intervalL = 0.042 - tL * 0.028; // 0.042s -> 0.014s
        this._radSteamAccL += dt;
        if (this._radSteamAccL >= intervalL) {
          this._radSteamAccL = 0;
          this._emitRadiatorSteam(1, radDmgL, carSpd);
        }
      }
      if (radDmgR > 0.30) {
        const tR = Math.min(1, (radDmgR - 0.30) / 0.70);
        const intervalR = 0.042 - tR * 0.028; // 0.042s -> 0.014s
        this._radSteamAccR += dt;
        if (this._radSteamAccR >= intervalR) {
          this._radSteamAccR = 0;
          this._emitRadiatorSteam(-1, radDmgR, carSpd);
        }
      }
    } else if (radiatorDmg > 0.30) {
      const t = Math.min(1, (radiatorDmg - 0.30) / 0.70);
      const interval = 0.042 - t * 0.028; // 0.042s -> 0.014s
      this._radSteamAcc += dt;
      if (this._radSteamAcc >= interval) {
        this._radSteamAcc = 0;
        this._radSideToggle ^= 1;
        this._emitRadiatorSteam(this._radSideToggle ? 1 : -1, radiatorDmg, carSpd);
      }
    }

    // 2. Engine Oil Smoke (rear engine cover / exhaust outlet at 0, +0.34, -1.92)
    //    + Catastrophic Engine-Bay Fire Tongues, Rising Burning Embers & Flickering PointLight
    //    when engineDmg >= 0.54 OR totaled wreck (overallDmg >= 0.90 && engineDmg >= 0.45)
    if (engineDmg >= 0.45) {
      const t = Math.min(1, (engineDmg - 0.45) / 0.55);
      const onFire = engineDmg >= 0.54 || (overallDmg >= 0.90 && engineDmg >= 0.45);
      const fireT = onFire ? Math.min(1, Math.max(0.32, (Math.max(engineDmg, overallDmg * 0.72) - 0.48) / 0.48)) : 0;
      const interval = onFire ? (0.028 - fireT * 0.014) : (0.072 - t * 0.052);
      this._engSmokeAcc += dt;
      if (this._engSmokeAcc >= interval) {
        this._engSmokeAcc = 0;
        this._spawnPos.set(
          (Math.random() - 0.5) * (onFire ? 0.44 : 0.28),
          0.38 + Math.random() * (onFire ? 0.20 : 0.14),
          -1.46 - Math.random() * 0.48,
        ).applyQuaternion(this._dmgQ).add(this._dmgPos);

        const slipBack = (onFire ? 0.55 : 1.2) + Math.min(10.5, carSpd * 0.18);
        this._spawnVel.set(
          this._dmgVel.x * 0.24 - this._dmgFwd.x * slipBack + (Math.random() - 0.5) * 1.35,
          1.15 + t * 1.05 + fireT * 0.90 + Math.random() * 0.60,
          this._dmgVel.z * 0.24 - this._dmgFwd.z * slipBack + (Math.random() - 0.5) * 1.35,
        );
        const oilHex = onFire
          ? (Math.random() > 0.35 ? 0x12141a : 0x20242c)
          : (Math.random() > 0.5 ? 0x3e4856 : (Math.random() > 0.5 ? 0x4c5868 : 0x2c3440));
        this._spawnSmoke(
          this._spawnPos,
          this._spawnVel,
          0.30 + t * 0.14 + fireT * 0.14,
          1.60 + t * 0.85 + fireT * 0.92,
          0.90 + fireT * 0.42 + Math.random() * 0.45,
          oilHex,
          Math.min(0.88, 0.38 + t * 0.30 + fireT * 0.24),
          1.35,
          1.35 + fireT * 0.70,
          1.0,
        );
      }

      if (onFire) {
        this._engineFirePos.set(0, 0.52, -1.48).applyQuaternion(this._dmgQ).add(this._dmgPos);
        this._engineFireActive = true;
        this._engineFireLevel = fireT;
        this._engineFireTtl = 0.25;
        // Immediate live flickering orange engine-bay fire light (2.0..4.4) even if called before update()
        const flkNow = 0.5 + 0.35 * Math.sin(this._fxTime * 27.3) + 0.15 * Math.random();
        const fireIntNow = (2.05 + 1.25 * fireT) + flkNow * (0.75 + 0.35 * fireT);
        if (this._crashLightTimer <= 0.01) {
          this._crashLight.position.copy(this._engineFirePos);
          this._crashLight.color.setHex(0xff7218);
          this._crashLight.intensity = Math.min(4.4, Math.max(2.0, fireIntNow));
        }

        const fireInterval = 0.022 - fireT * 0.010;
        this._engFireAcc += dt;
        if (this._engFireAcc >= fireInterval) {
          this._engFireAcc = 0;
          const tongues = fireT > 0.30 ? 2 : 1;
          for (let f = 0; f < tongues; f++) {
            this._spawnPos.set(
              (Math.random() - 0.5) * 0.44,
              0.38 + Math.random() * 0.22,
              -1.22 - Math.random() * 0.66,
            ).applyQuaternion(this._dmgQ).add(this._dmgPos);
            const slipBack = Math.min(8.5, carSpd * 0.16);
            this._spawnVel.set(
              this._dmgVel.x * 0.30 - this._dmgFwd.x * slipBack + (Math.random() - 0.5) * 0.92,
              1.85 + fireT * 1.45 + Math.random() * 0.95,
              this._dmgVel.z * 0.30 - this._dmgFwd.z * slipBack + (Math.random() - 0.5) * 0.92,
            );
            const golden = Math.random() > 0.35;
            this._spawnFire(
              this._spawnPos,
              this._spawnVel,
              0.24 + fireT * 0.14,
              0.68 + fireT * 0.48 + Math.random() * 0.24,
              0.24 + fireT * 0.10 + Math.random() * 0.18,
              Math.min(1.0, 0.88 + fireT * 0.12),
              golden ? 6.2 : 5.2,
              golden ? 3.1 : 1.55,
              golden ? 0.52 : 0.16,
            );
          }
          // Bright rising burning embers carried up & back through the oil smoke wake
          const emberCount = fireT > 0.30 ? 2 : 1;
          const groundY = this._dmgPos.y - 0.38;
          for (let e = 0; e < emberCount; e++) {
            this._spawnPos.set(
              (Math.random() - 0.5) * 0.42,
              0.44 + Math.random() * 0.22,
              -1.28 - Math.random() * 0.60,
            ).applyQuaternion(this._dmgQ).add(this._dmgPos);
            const emberBack = 0.6 + Math.min(10.5, carSpd * 0.20) + Math.random() * 2.2;
            this._spawnVel.set(
              this._dmgVel.x * 0.20 - this._dmgFwd.x * emberBack + (Math.random() - 0.5) * 2.6,
              2.2 + fireT * 1.9 + Math.random() * 2.0,
              this._dmgVel.z * 0.20 - this._dmgFwd.z * emberBack + (Math.random() - 0.5) * 2.6,
            );
            this._spawnSpark(
              this._spawnPos,
              this._spawnVel,
              0.42 + Math.random() * 0.48,
              groundY,
              6.4, 3.5, 0.64,
              3.5, 0.60, 0.05,
              -2.2, // buoyant rising burning embers!
            );
          }
        }
      } else {
        this._engineFireActive = false;
        this._engineFireLevel = 0;
        this._engineFireTtl = 0;
      }
    } else {
      this._engineFireActive = false;
      this._engineFireLevel = 0;
      this._engineFireTtl = 0;
    }

    // 3. Continuous Metallic Tarmac Scrape Sparks (dragged floor / wing / sheared wheel hub)
    if (scrapeIntensity > 0.05) {
      const s = Math.min(1.5, scrapeIntensity);
      const interval = Math.max(0.008, 0.036 - s * 0.022);
      this._scrapeSparkAcc += dt;
      if (this._scrapeSparkAcc >= interval) {
        this._scrapeSparkAcc = 0;
        if (scrapeWorldPos) {
          const sx = Array.isArray(scrapeWorldPos) ? scrapeWorldPos[0] : scrapeWorldPos.x;
          const sy = Array.isArray(scrapeWorldPos) ? scrapeWorldPos[1] : scrapeWorldPos.y;
          const sz = Array.isArray(scrapeWorldPos) ? scrapeWorldPos[2] : scrapeWorldPos.z;
          if (Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz)) {
            this._scrapePos.set(sx, sy, sz);
          } else {
            this._scrapePos.set(0, -0.14, 0.2).applyQuaternion(this._dmgQ).add(this._dmgPos);
          }
        } else {
          this._scrapePos.set(0, -0.14, 0.2).applyQuaternion(this._dmgQ).add(this._dmgPos);
        }

        // Spray direction opposite car travel velocity (or car -forward)
        const dirX = carSpd > 1.0 ? -this._dmgVel.x / carSpd : -this._dmgFwd.x;
        const dirZ = carSpd > 1.0 ? -this._dmgVel.z / carSpd : -this._dmgFwd.z;
        const burst = s > 0.65 ? 5 : (s > 0.25 ? 3 : 2);
        const groundY = this._scrapePos.y - 0.02;

        for (let k = 0; k < burst; k++) {
          const backSpd = 6.2 + carSpd * 0.40 + Math.random() * (5.5 * s + 3.4);
          const latFan = (Math.random() - 0.5) * (3.0 + s * 2.6);
          this._spawnPos.set(
            this._scrapePos.x + (Math.random() - 0.5) * 0.18,
            this._scrapePos.y + 0.03 + Math.random() * 0.09,
            this._scrapePos.z + (Math.random() - 0.5) * 0.18,
          );
          this._spawnVel.set(
            dirX * backSpd + this._dmgRight.x * latFan,
            1.35 + Math.random() * (3.2 * s + 1.4),
            dirZ * backSpd + this._dmgRight.z * latFan,
          );
          const bright = Math.random() > 0.25;
          this._spawnSpark(
            this._spawnPos,
            this._spawnVel,
            0.22 + Math.random() * 0.38,
            groundY,
            bright ? 7.2 : 5.4, bright ? 4.8 : 2.6, bright ? 1.85 : 0.36,
            3.4, 0.62, 0.06,
          );
        }
      }
    }
  }

  /** Trigger a brief incandescent blue-orange exhaust backfire pop & ember burst. */
  emitExhaustPop(carGroup, intensity = 1.0) {
    if (!carGroup) return;
    const inten = Math.max(0.2, Math.min(1.25, intensity));
    this.backfireGlow = Math.max(this.backfireGlow, Math.min(1.0, inten));

    this._fwd.set(0, 0, 1).applyQuaternion(carGroup.quaternion).normalize();
    this._up.set(0, 1, 0).applyQuaternion(carGroup.quaternion).normalize();
    this._right.set(1, 0, 0).applyQuaternion(carGroup.quaternion).normalize();

    this._exhaustPos.set(0, 0.22, -2.18)
      .applyQuaternion(carGroup.quaternion)
      .add(carGroup.position);

    const groundY = carGroup.position.y - 0.35;
    const count = Math.max(8, Math.min(18, Math.round(12 * inten)));
    for (let k = 0; k < count; k++) {
      const pipeX = (k & 1) ? 0.085 : -0.085;
      const backSpd = 9.0 + Math.random() * (11.0 * inten);
      const spreadX = (Math.random() - 0.5) * 2.4;
      const spreadY = (Math.random() - 0.35) * 2.0;
      this._spawnPos.copy(this._exhaustPos)
        .addScaledVector(this._fwd, -Math.random() * 0.18)
        .addScaledVector(this._right, pipeX + (Math.random() - 0.5) * 0.035)
        .addScaledVector(this._up, (Math.random() - 0.5) * 0.045);
      this._spawnVel.set(0, 0, 0)
        .addScaledVector(this._fwd, -backSpd)
        .addScaledVector(this._right, spreadX)
        .addScaledVector(this._up, spreadY);

      const blueCore = k < 4;
      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        0.09 + Math.random() * 0.16,
        groundY,
        blueCore ? 3.2 : 5.8, blueCore ? 5.4 : 2.6, blueCore ? 10.2 : 0.45,
        2.6, 0.52, 0.05,
      );
    }
  }

  /** Emit high-density fiery titanium floor-plank / kerb bottoming spark showers underneath the car. */
  _emitKerbSparks(carGroup, sideSign, speed, intensity) {
    const count = Math.max(10, Math.min(26, Math.round(10 + intensity * 14)));
    const groundY = carGroup.position.y - 0.34;
    this._plankSparkGlow = Math.min(1.0, Math.max(this._plankSparkGlow, 0.58 + intensity * 0.42));
    for (let k = 0; k < count; k++) {
      const hot = (k % 3) === 0;
      const centerPlank = (k & 1) === 0;
      const latOff = centerPlank
        ? (Math.random() - 0.5) * 0.38
        : sideSign * (0.14 + Math.random() * 0.34);
      this._spawnPos.set(
        latOff,
        -0.15,
        -0.62 - Math.random() * 0.96,
      ).applyQuaternion(carGroup.quaternion).add(carGroup.position);

      const backSpd = 7.5 + speed * 0.28 + Math.random() * 8.5;
      const latSpd = (centerPlank ? (Math.random() - 0.5) * 3.4 : sideSign * (1.2 + Math.random() * 2.8)) + (Math.random() - 0.5) * 1.4;
      this._spawnVel.set(0, 0, 0)
        .addScaledVector(this._fwd, -backSpd)
        .addScaledVector(this._right, latSpd)
        .addScaledVector(this._up, 0.9 + Math.random() * (hot ? 3.2 : 2.3));

      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        0.22 + Math.random() * 0.34,
        groundY,
        hot ? 7.2 : 5.8, hot ? 5.6 : 3.4, hot ? 2.6 : 1.15,
        3.4, 0.62, 0.06,
        19.5,
        false,
      );
    }
  }

  /** Return zero-allocation screen-space UV + viewDist + thermal intensity hint for exhaust/diffuser heat-haze. */
  getExhaustScreenHint() {
    return this._exhaustHint;
  }

  /** Return live 4-wheel normalized brake thermal glow array [FL, FR, RL, RR] (0..1, zero alloc). */
  getBrakeHeat() {
    return this._brakeHeat;
  }

  /**
   * Feed up to 4 nearest AI rival snapshots into the existing pooled InstancedMesh
   * smoke/spray & spark emitters (ZERO new draw calls, ZERO per-frame allocations):
   *   • Towering backlit wet rooster-tail spray + crimson FIA rain-light mist
   *   • Heavy dry lockup & spin tire smoke plumes
   *   • High-speed floor-plank / kerb titanium sparks
   *   • Downshift / overrun exhaust backfire ember bursts
   * Optional camPos (THREE.Vector3 | THREE.Camera | [x,y,z]) eliminates 1-frame stale distance culling on TV cuts.
   */
  updateRivals(dtSec, rivalSnapshots, wet = 0, timeSec = 0, camPos = null) {
    if (!Array.isArray(rivalSnapshots) || rivalSnapshots.length === 0) return;
    const dt = Math.min(Math.max(dtSec || 0, 0), 0.05);
    if (dt <= 0) return;

    let refX, refY, refZ;
    if (camPos) {
      const cp = camPos.isCamera ? camPos.position : camPos;
      const cx = Array.isArray(cp) ? cp[0] : cp.x;
      const cy = Array.isArray(cp) ? cp[1] : cp.y;
      const cz = Array.isArray(cp) ? cp[2] : cp.z;
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
        refX = cx;
        refY = cy;
        refZ = cz;
      }
    }
    if (refX === undefined) {
      const ref = this._hasLastPose ? this._lastCamPos : this._lastCarPos;
      refX = ref.x;
      refY = ref.y;
      refZ = ref.z;
    }
    const maxD2 = 120 * 120;
    const top = this._rivalTop;
    let topCount = 0;
    for (let i = 0; i < 4; i++) {
      top[i].idx = -1;
      top[i].d2 = Infinity;
    }

    for (let i = 0; i < rivalSnapshots.length; i++) {
      const r = rivalSnapshots[i];
      if (!r || !r.pos) continue;
      const px = Array.isArray(r.pos) ? r.pos[0] : r.pos.x;
      const py = Array.isArray(r.pos) ? r.pos[1] : r.pos.y;
      const pz = Array.isArray(r.pos) ? r.pos[2] : r.pos.z;
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
      const dx = px - refX;
      const dy = py - refY;
      const dz = pz - refZ;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxD2) continue;

      if (topCount < 4) {
        let ins = topCount++;
        while (ins > 0 && d2 < top[ins - 1].d2) {
          top[ins].idx = top[ins - 1].idx;
          top[ins].d2 = top[ins - 1].d2;
          ins--;
        }
        top[ins].idx = i;
        top[ins].d2 = d2;
      } else if (d2 < top[3].d2) {
        let ins = 3;
        while (ins > 0 && d2 < top[ins - 1].d2) {
          top[ins].idx = top[ins - 1].idx;
          top[ins].d2 = top[ins - 1].d2;
          ins--;
        }
        top[ins].idx = i;
        top[ins].d2 = d2;
      }
    }

    const tNow = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : this._fxTime;
    const globalWet = Math.max(0, Math.min(1, Number(wet) || 0));

    for (let k = 0; k < topCount; k++) {
      const r = rivalSnapshots[top[k].idx];
      const slot = this._rivalSlots[k];
      const rid = r.id || "";
      if (slot.id !== rid) {
        slot.id = rid;
        slot.sprayAcc = 0;
        slot.smokeAcc = 0;
        slot.sparkCd = 0;
        slot.prevGear = typeof r.gear === "number" ? r.gear : -1;
        slot.popCd = 0;
      }
      if (slot.sparkCd > 0) slot.sparkCd -= dt;
      if (slot.popCd > 0) slot.popCd -= dt;

      const px = Array.isArray(r.pos) ? r.pos[0] : r.pos.x;
      const py = Array.isArray(r.pos) ? r.pos[1] : r.pos.y;
      const pz = Array.isArray(r.pos) ? r.pos[2] : r.pos.z;
      this._rvPos.set(px, py, pz);

      if (r.quat) {
        this._rvFwd.set(0, 0, 1).applyQuaternion(r.quat).normalize();
        this._rvRight.set(1, 0, 0).applyQuaternion(r.quat).normalize();
      } else {
        const yaw = Number(r.yaw) || 0;
        const sy = Math.sin(yaw);
        const cy = Math.cos(yaw);
        this._rvFwd.set(sy, 0, cy);
        this._rvRight.set(cy, 0, -sy);
      }

      const spd = Number.isFinite(r.v) ? r.v : (Number.isFinite(r.speed) ? r.speed : 0);
      const brakeVal = Math.max(0, Math.min(1, Number(r.brake) || 0));
      const spinVal = Number(r.spinTimer) || 0;
      const w = Math.max(globalWet, r.wet ? 0.85 : 0);
      const distAtt = Math.max(0.24, 1.0 - Math.sqrt(top[k].d2) / 120.0);

      // 1) High-speed translucent silver-white / cool-grey aerodynamic wet rooster-tail spray behind AI cars
      if (w > 0.22 && spd > 8.5) {
        const spdN = Math.min(1.0, (spd - 8.5) / 44.0);
        const rate = (22.0 + 40.0 * spdN) * w * Math.max(0.46, distAtt);
        slot.sprayAcc = Math.min(slot.sprayAcc + rate * dt, 5.0);
        const rainFlash = (Math.sin(tNow * 25.1327 + k * 1.9) > 0.10) || brakeVal > 0.45;
        while (slot.sprayAcc >= 1.0) {
          slot.sprayAcc -= 1.0;
          const rnd = Math.random();
          const isCenter = rnd < 0.40;
          const sideSign = isCenter ? 0 : (rnd < 0.70 ? -1 : 1);
          const lat = isCenter ? (Math.random() - 0.5) * 0.52 : sideSign * (0.68 + (Math.random() - 0.5) * 0.20);
          const aft = isCenter ? (2.10 + Math.random() * 0.42) : (1.55 + Math.random() * 0.58);
          const hgt = isCenter ? (0.48 + Math.random() * 0.56) : (0.28 + Math.random() * 0.44);
          this._spawnPos.copy(this._rvPos)
            .addScaledVector(this._rvFwd, -aft)
            .addScaledVector(this._rvRight, lat);
          this._spawnPos.y += hgt;

          const backSpd = Math.min(15.0, 3.6 + spd * 0.19);
          this._spawnVel.copy(this._rvFwd).multiplyScalar(-backSpd);
          this._spawnVel.addScaledVector(this._rvRight, sideSign * (0.45 + spdN * 1.15) + (Math.random() - 0.5) * 1.30);
          this._spawnVel.y = (isCenter ? 2.45 : 1.75) + spdN * 2.25 + Math.random() * 0.90;

          // Subtle localized central crash-structure rain-lamp tint only; outer/high plumes stay silver-white!
          const lampCore = isCenter && rainFlash && Math.abs(lat) < 0.18 && aft < 2.28 && Math.random() < 0.18;
          const colHex = lampCore
            ? 0xe8ced2
            : (Math.random() < 0.45 ? 0xeaf2fa : (Math.random() < 0.5 ? 0xdbe6f2 : 0xcfdbe8));
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            (isCenter ? 0.36 : 0.28) + Math.random() * 0.16,
            (isCenter ? 2.10 : 1.65) + spdN * 1.30,
            0.52 + Math.random() * 0.34,
            colHex,
            (lampCore ? 0.18 : 0.14 + 0.08 * spdN) * w * (0.72 + 0.28 * distAtt),
            2.15,
            isCenter ? 0.72 : 0.46,
            isCenter ? (1.28 + Math.random() * 0.26) : (1.42 + Math.random() * 0.38),
          );
        }
      }

      // 2) AI heavy brake lockup & spin tire smoke plumes (including explicit locked front wheel telemetry)
      const explicitLock = Math.max(0, Math.min(1, Number(r.lockupIntensity) || 0));
      const hasExplicitLock = explicitLock > 0.1;
      const lockup = hasExplicitLock || (w < 0.45 && ((brakeVal > 0.72 && spd > 18.0) || (spinVal > 0.05 && spd > 5.0)));
      if (lockup) {
        const smokeRate = hasExplicitLock
          ? (18.0 + 26.0 * explicitLock) * distAtt
          : (spinVal > 0.05 ? 24.0 : 14.0) * distAtt;
        slot.smokeAcc = Math.min(slot.smokeAcc + smokeRate * dt, 3.0);
        while (slot.smokeAcc >= 1.0) {
          slot.smokeAcc -= 1.0;
          const sideSign = hasExplicitLock
            ? (r.lockupSide || 1)
            : (Math.random() < 0.5 ? -1 : 1);
          const wheelZ = hasExplicitLock ? 1.38 : (spinVal > 0.05 ? -1.35 : 1.38);
          this._spawnPos.copy(this._rvPos)
            .addScaledVector(this._rvFwd, wheelZ)
            .addScaledVector(this._rvRight, sideSign * 0.78);
          this._spawnPos.y += 0.14;
          this._spawnVel.copy(this._rvFwd).multiplyScalar(hasExplicitLock ? (spd * 0.12 - 1.2) : (-1.5 - Math.random() * 2.0));
          this._spawnVel.addScaledVector(this._rvRight, sideSign * (0.45 + Math.random() * 0.95));
          this._spawnVel.y = (hasExplicitLock ? 0.85 : 0.75) + Math.random() * 0.85;
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            (hasExplicitLock ? 0.25 : 0.22) + Math.random() * 0.10,
            (hasExplicitLock ? (1.35 + explicitLock * 0.75) : 1.15) + Math.random() * 0.65,
            (hasExplicitLock ? 0.75 : 0.65) + Math.random() * 0.45,
            hasExplicitLock ? (Math.random() > 0.4 ? 0xf4f2ec : 0xe6e4de) : 0xd4dae2,
            (hasExplicitLock ? (0.44 + 0.26 * explicitLock) * (1.0 - w * 0.45) : 0.34) * distAtt,
            hasExplicitLock ? 2.2 : 1.8,
            0.68,
            1.0,
          );
        }
      }

      // 3) AI high-speed floor-plank / kerb titanium sparks
      const trackPhase = !r.pitPhase || r.pitPhase === "track";
      if (trackPhase && spd > 42.0 && slot.sparkCd <= 0) {
        const sparkChance = (spd > 52.0 || brakeVal > 0.45) ? 0.34 : 0.14;
        if (Math.random() < sparkChance) {
          const groundY = py + 0.02;
          const count = 2 + ((Math.random() * 3) | 0);
          for (let j = 0; j < count; j++) {
            this._spawnPos.copy(this._rvPos)
              .addScaledVector(this._rvFwd, -0.75 - Math.random() * 0.75)
              .addScaledVector(this._rvRight, (Math.random() - 0.5) * 0.52);
            this._spawnPos.y += 0.10;
            const backSpd = 6.5 + spd * 0.20 + Math.random() * 4.5;
            this._spawnVel.copy(this._rvFwd).multiplyScalar(-backSpd);
            this._spawnVel.addScaledVector(this._rvRight, (Math.random() - 0.5) * 2.2);
            this._spawnVel.y = 1.2 + Math.random() * 2.4;
            this._spawnSpark(
              this._spawnPos,
              this._spawnVel,
              0.16 + Math.random() * 0.24,
              groundY,
              5.4, 3.5, 1.35,
              3.0, 0.58, 0.06,
            );
          }
          slot.sparkCd = 0.22 + Math.random() * 0.35;
        } else {
          slot.sparkCd = 0.14;
        }
      }

      // 4) AI downshift / overrun exhaust backfire ember bursts
      const gearVal = typeof r.gear === "number" ? r.gear : -1;
      const downshiftPop = slot.prevGear > 0 && gearVal > 0 && gearVal < slot.prevGear && spd > 14.0;
      const overrunPop = (Number(r.overrunPop) || 0) > 0.15;
      if ((downshiftPop || overrunPop) && slot.popCd <= 0) {
        const groundY = py + 0.02;
        const count = 6;
        for (let j = 0; j < count; j++) {
          const pipeX = (j & 1) ? 0.085 : -0.085;
          this._spawnPos.copy(this._rvPos)
            .addScaledVector(this._rvFwd, -2.18)
            .addScaledVector(this._rvRight, pipeX);
          this._spawnPos.y += 0.52;
          const backSpd = 8.5 + Math.random() * 8.5;
          this._spawnVel.copy(this._rvFwd).multiplyScalar(-backSpd);
          this._spawnVel.addScaledVector(this._rvRight, (Math.random() - 0.5) * 1.8);
          this._spawnVel.y = (Math.random() - 0.3) * 1.4;
          const blueCore = j < 2;
          this._spawnSpark(
            this._spawnPos,
            this._spawnVel,
            0.08 + Math.random() * 0.13,
            groundY,
            blueCore ? 3.2 : 5.6, blueCore ? 5.2 : 2.5, blueCore ? 9.8 : 0.42,
            2.5, 0.50, 0.05,
          );
        }
        slot.popCd = 0.20;
      }
      if (gearVal > 0) slot.prevGear = gearVal;
    }
  }

  /**
   * Per-frame VFX update: skidmarks, volumetric smoke/gravel/spray,
   * brake-disc thermal glow, kerb/bottoming titanium sparks, exhaust backfire pops,
   * and 3D atmospheric rain streaks.
   */
  update({
    state,
    carGroup,
    wheelMeshes,
    camera,
    dtSec,
    brake = 0,
    throttle = 0,
    gear = 1,
    offTrack = false,
    wetness = 0,
    sim = null,
    frozen = false,
  }) {
    // Pause heat and particles with the replay, including in photo mode.
    // The live pre-start scene still has falling rain.
    const frame = Math.min(Math.max(dtSec || 0, 0), 0.05);
    const dt = frozen ? 0 : frame * (sim?.rate ?? 1);
    this._fxTime += dt;
    this._flameOuterMat.uniforms.uTime.value = this._fxTime;
    this._flameInnerMat.uniforms.uTime.value = this._fxTime;
    this._vortexMat.uniforms.uTime.value = this._fxTime;
    this._fireMat.uniforms.uTime.value = this._fxTime;
    this._up.set(0, 1, 0).applyQuaternion(carGroup.quaternion).normalize();
    this._fwd.set(0, 0, 1).applyQuaternion(carGroup.quaternion).normalize();
    this._right.set(1, 0, 0).applyQuaternion(carGroup.quaternion).normalize();
    this._lastCarPos.copy(carGroup.position);
    if (camera) {
      this._lastCamPos.copy(camera.position);
      this._hasLastPose = true;
    }

    // Keep spark ribbon inverse viewport updated cleanly (zero allocations)
    if (this._sparkMat && typeof window !== "undefined" && window.innerWidth > 0 && window.innerHeight > 0) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this._sparkMat.uniforms.uInvViewport.value.set(1 / (window.innerWidth * dpr), 1 / (window.innerHeight * dpr));
    }

    // Sync rear FIA crimson rain-light scatter point (tight localized central crash-structure glow only;
    // keeps surrounding rear tire spray & rooster-tail mist authentic silver-white/cool-grey!)
    this._rainLightPos.set(0, 0.52, -2.14)
      .applyQuaternion(carGroup.quaternion)
      .add(carGroup.position);
    this._puffMat.uniforms.uRainLightPos.value.copy(this._rainLightPos);
    const wetStrobe = wetness > 0.12
      ? Math.min(1, (wetness - 0.12) / 0.35) * (Math.sin(this._fxTime * 25.1327) > 0 ? 0.85 : 0.32)
      : 0;
    const darkFactor = 1.0 - Math.max(0, Math.min(1, WORLD_ATMO.uSunDisc.value));
    const brakeGlowInt = Math.max(0, Math.min(1, brake)) * Math.max(0.05, wetness * 0.42, darkFactor * 0.52);
    this._puffMat.uniforms.uRainLightInt.value = Math.max(wetStrobe, brakeGlowInt);

    const speed = state.speed;
    const liveGear = (typeof gear === "number" && gear >= 0) ? gear : (sim?.gear?.() ?? 1);
    const liveRpm = sim?.rpm?.() ?? (1100 + speed * 115);

    // ---- Automatic downshift / high-RPM upshift / overrun exhaust backfire detection
    if (this._popCooldown > 0) this._popCooldown -= dt;
    if (!frozen && this._prevGear > 0 && liveGear > 0) {
      if (liveGear < this._prevGear && speed > 10 && this._popCooldown <= 0) {
        // Aggressive downshift rev-match bang
        this.emitExhaustPop(carGroup, 0.92 + Math.random() * 0.28);
        this._popCooldown = 0.14;
      } else if (liveGear > this._prevGear && liveRpm > 5100 && speed > 16 && this._popCooldown <= 0) {
        // High-RPM flat-shift ignition cut pop
        this.emitExhaustPop(carGroup, 0.78 + Math.random() * 0.22);
        this._popCooldown = 0.16;
      } else if (
        this._prevThrottle - throttle > 0.42 &&
        liveRpm > 4900 &&
        speed > 18 &&
        this._popCooldown <= 0
      ) {
        // Sharp throttle lift overrun crackle
        this.emitExhaustPop(carGroup, 0.70 + Math.random() * 0.26);
        this._popCooldown = 0.22;
      }
    }
    this._prevGear = liveGear;
    this._prevThrottle = throttle;

    // ---- Update HDR 3D exhaust backfire flame jet + rear flash PointLight + heat-haze screen hint
    this._exhaustPos.set(0, 0.22, -2.18)
      .applyQuaternion(carGroup.quaternion)
      .add(carGroup.position);
    this.backfireGlow *= Math.exp(-17.5 * dt);
    this._plankSparkGlow *= Math.exp(-14.0 * dt);
    if (this._plankSparkGlow < 0.01) this._plankSparkGlow = 0;
    if (this.backfireGlow < 0.012) {
      this.backfireGlow = 0;
      this._flameGroup.visible = false;
      if (this._plankSparkGlow < 0.02) {
        this._flameLight.intensity = 0;
      }
    } else if (!frozen) {
      this._flameGroup.visible = true;
      this._flameGroup.position.copy(this._exhaustPos);
      this._flameGroup.quaternion.copy(carGroup.quaternion);

      const flicker = 0.84 + 0.32 * Math.random();
      const gScale = this.backfireGlow * flicker;
      // Scale each twin tailpipe nozzle locally around its ±0.085 m pipe centerline
      for (let ni = 0; ni < 2; ni++) {
        const pipeFlicker = 0.90 + 0.20 * Math.random();
        const rad = (0.62 + 0.30 * gScale) * pipeFlicker;
        const len = (0.55 + 0.65 * gScale) * pipeFlicker;
        this._flameNozzles[ni].scale.set(rad, rad, len);
      }
      this._flameOuterMat.uniforms.uIntensity.value = Math.min(1.12, gScale * 0.98);
      this._flameInnerMat.uniforms.uIntensity.value = Math.min(1.18, gScale * 1.04);

      this._flameLight.color.setHex(0xff8428);
      this._flameLight.position.copy(this._exhaustPos).addScaledVector(this._fwd, -0.45);
      this._flameLight.intensity = 4.2 * this.backfireGlow * flicker;
    }
    this.exhaustFlamePulse = Math.max(0, Math.min(1, this.backfireGlow));
    {
      const rpmNorm = Math.max(0, Math.min(1, (liveRpm - 1800) / 6800));
      const maxBrakeH = Math.max(this._brakeHeat[0], this._brakeHeat[1], this._brakeHeat[2], this._brakeHeat[3]);
      const rawHeat = Math.min(
        1.0,
        (0.16 + 0.40 * rpmNorm + 0.28 * Math.max(0, throttle) + 0.65 * this.backfireGlow + 0.24 * maxBrakeH)
          * (1.0 - Math.min(0.65, wetness * 0.65)),
      );
      let exVis = false;
      if (camera) {
        this._exhaustProj.copy(this._exhaustPos).project(camera);
        const exDist = this._exhaustPos.distanceTo(camera.position);
        const exU = this._exhaustProj.x * 0.5 + 0.5;
        const exV = this._exhaustProj.y * 0.5 + 0.5;
        if (
          Number.isFinite(exU) && Number.isFinite(exV) &&
          this._exhaustProj.z >= -1 && this._exhaustProj.z <= 1 &&
          exDist > 1.35 && exDist < 42.0 &&
          exU > 0.04 && exU < 0.96 && exV > 0.04 && exV < 0.96
        ) {
          this._exhaustHint.u = exU;
          this._exhaustHint.v = exV;
          this._exhaustHint.depth = exDist;
          this._exhaustHint.viewDist = exDist;
          this._exhaustHint.heat = rawHeat * (1.0 - Math.max(0, (exDist - 14.0) / 28.0));
          exVis = this._exhaustHint.heat > 0.04;
        }
        // Publish live screen-space car chassis projection for dynamic TV/chase motion-blur protection
        this._carProj.copy(carGroup.position).addScaledVector(this._up, 0.45);
        const carDist = this._carProj.distanceTo(camera.position);
        this._carProj.project(camera);
        const carU = this._carProj.x * 0.5 + 0.5;
        const carV = this._carProj.y * 0.5 + 0.5;
        if (
          Number.isFinite(carU) && Number.isFinite(carV) &&
          this._carProj.z >= -1 && this._carProj.z <= 1 &&
          carDist > 0.5
        ) {
          this._carScreenHint.u = carU;
          this._carScreenHint.v = carV;
          this._carScreenHint.depth = carDist;
          this._carScreenHint.visible = true;
        } else {
          this._carScreenHint.visible = false;
        }
      } else {
        this._carScreenHint.visible = false;
      }
      this._exhaustHint.visible = exVis;
      if (!exVis) this._exhaustHint.heat = 0;
      if (this.scene?.userData) {
        this.scene.userData.apexExhaustHint = this._exhaustHint;
        this.scene.userData.apexCarScreenHint = this._carScreenHint;
      }
    }

    // ---- Update permanent crash-spark flash & flickering engine-bay fire PointLight
    {
      let flashVal = 0;
      if (!frozen && this._crashLightTimer > 0) {
        this._crashLightTimer = Math.max(0, this._crashLightTimer - dt);
        const frac = this._crashLightDuration > 1e-4 ? this._crashLightTimer / this._crashLightDuration : 0;
        const sparkJitter = 0.86 + 0.28 * Math.random();
        flashVal = this._crashLightIntensity * frac * frac * sparkJitter;
      } else if (frozen && this._crashLightTimer > 0) {
        const frac = this._crashLightDuration > 1e-4 ? this._crashLightTimer / this._crashLightDuration : 0;
        flashVal = this._crashLightIntensity * frac * frac;
      }
      if (!frozen && this._engineFireTtl > 0) {
        this._engineFireTtl = Math.max(0, this._engineFireTtl - dt);
        if (this._engineFireTtl <= 0) {
          this._engineFireActive = false;
          this._engineFireLevel = 0;
        }
      }
      if (flashVal > 0.04) {
        this._crashLight.position.copy(this._crashLightPos);
        this._crashLight.intensity = flashVal;
      } else if (this._engineFireActive) {
        const flk = 0.5
          + 0.24 * Math.sin(this._fxTime * 27.3)
          + 0.16 * Math.sin(this._fxTime * 43.7 + 1.3)
          + 0.10 * Math.random();
        const fireInt = (2.05 + 1.25 * this._engineFireLevel) + flk * (0.75 + 0.35 * this._engineFireLevel);
        this._crashLight.position.copy(this._engineFirePos);
        this._crashLight.color.setHex(0xff7218);
        this._crashLight.intensity = Math.min(4.4, Math.max(2.0, fireInt));
      } else {
        this._crashLight.intensity = 0;
      }
    }

    // ---- Per-wheel brake thermal glow, feathered skidmarks, kerb sparks & volumetric plumes
    if (this._kerbSparkCd > 0) this._kerbSparkCd -= dt;
    let maxKerbImpulse = 0;
    let kerbSide = 0;
    let maxAeroBottom = 0;
    let maxLatSlip = 0;

    for (let i = 0; i < 4; i++) {
      const w = state.wheels[i];

      // Physically grounded kinetic-energy brake disc thermal model:
      // Negligible visible incandescence below ~12 m/s (43 km/h); hard high-speed braking (36-67 m/s)
      // rapidly drives front rotors to cherry-orange (0.72-0.98) while brisk aero cooling returns
      // dark metallic grey within ~2.5-4.5 s after brake release (front bias hotter than rear).
      const frontBias = i < 2 ? 1.55 : 0.92;
      const speedPos = speed > 0 ? speed : 0;
      const speedEnergy = Math.max(0, Math.min(1, (speedPos - 11) / 38));
      const brakeIn = brake > 0 ? (brake < 1 ? brake : 1) : 0;
      const heatGain = brakeIn * Math.pow(speedEnergy, 1.65) * frontBias * 4.2;
      const cool = (0.34 + speedPos * 0.015) * this._brakeHeat[i];
      this._brakeHeat[i] = Math.max(0, Math.min(1, this._brakeHeat[i] + (heatGain - cool) * dt));
      wheelMeshes[i]?.userData?.setBrakeGlow?.(this._brakeHeat[i]);
      carGroup?.userData?.setCaliperGlow?.(i, this._brakeHeat[i]);

      const loaded = w.compression > 0.005;
      // Per-wheel off-track ochre/grass tire grime accumulation & ~2.5s tarmac scrub-off
      if (!frozen && dt > 0) {
        if (offTrack && loaded && speed > 2) {
          const dirtGain = (1.35 + 0.95 * Math.min(1, speed / 18)) * dt;
          this._tireDirt[i] = Math.min(1, this._tireDirt[i] + dirtGain);
        } else if (!offTrack && loaded && speed > 4) {
          const slipScrub = Math.hypot(Math.abs(w.slipAngle) * 1.15, Math.abs(w.slipRatio));
          const spdFactor = 0.55 + 0.45 * Math.min(1, (speed - 4) / 26);
          const scrubRate = (0.40 * spdFactor + Math.min(0.25, slipScrub * 0.45)) * (1 + wetness * 0.35);
          this._tireDirt[i] = Math.max(0, this._tireDirt[i] - scrubRate * dt);
        }
      }
      wheelMeshes[i]?.userData?.setTireDirt?.(this._tireDirt[i]);

      if (frozen) {
        this._hasPrevPatch[i] = false;
        this._prevComp[i] = w.compression;
        continue;
      }

      const slipLat = Math.abs(w.slipAngle);
      if (slipLat > maxLatSlip) maxLatSlip = slipLat;
      const slipLon = Math.abs(w.slipRatio);
      const slipMag = Math.hypot(slipLat * 1.15, slipLon);
      const temp = sim?.tireTemp?.(i) ?? 78;

      // Detect sudden suspension compression spikes (kerb strikes) & continuous high-speed aero-load plank bottoming
      if (dt > 0.0005 && loaded && !offTrack && speed > 26) {
        const dComp = (w.compression - this._prevComp[i]) / dt;
        const kerbHit = dComp > 0.72 && w.compression > 0.035;
        const bottomOut = speed > 44 && w.compression > 0.125 && dComp > 0.22;
        if (kerbHit || bottomOut) {
          const imp = Math.min(1.2, Math.max(dComp * 0.65, (w.compression - 0.09) * 8.0));
          if (imp > maxKerbImpulse) {
            maxKerbImpulse = imp;
            kerbSide = (i % 2 === 0) ? -1 : 1;
          }
        }
        if (speed > 56 && w.compression > 0.085) {
          const aeroLoad = Math.min(1.0, ((speed - 56) / 28) * 0.55 + ((w.compression - 0.085) / 0.06) * 0.75);
          if (aeroLoad > maxAeroBottom) maxAeroBottom = aeroLoad;
        }
      }
      this._prevComp[i] = w.compression;

      // Ground contact patch just above asphalt
      this._patch.set(w.pos[0], w.pos[1], w.pos[2]).addScaledVector(this._up, -(WHEEL_RADIUS - 0.016));

      // ---- Feathered skidmark / wet hydroplane wake / deep gravel-trap furrow rut
      const wetWake = wetness > 0.40 && !offTrack && loaded && speed > 14;
      const gravelFurrow = offTrack && loaded && speed > 4.0;
      const slipSkid = loaded && speed > 3.2 ? Math.max(0, (slipMag - 0.13) / 0.34) : 0;
      const furrowStrength = gravelFurrow ? Math.min(1.0, 0.56 + (speed - 4.0) / 26.0 + slipMag * 0.45) : 0;
      const skidIntensity = gravelFurrow
        ? Math.max(slipSkid, furrowStrength)
        : wetWake
          ? Math.max(slipSkid * 0.65, Math.min(0.42, (speed - 12) / 65) * wetness)
          : slipSkid;

      if (skidIntensity > 0.025) {
        const halfW = gravelFurrow ? SKID_HALF_W * 1.32 : SKID_HALF_W;
        if (this._hasPrevPatch[i]) {
          this._segDir.copy(this._patch).sub(this._prevPatch[i]);
          const segLen = this._segDir.length();
          if (segLen > 0.22 && segLen < 4.5) {
            this._segDir.divideScalar(segLen);
            this._segRight.crossVectors(this._up, this._segDir).normalize().multiplyScalar(halfW);
            if (this._segRight.dot(this._prevRight[i]) < 0) this._segRight.negate();

            const v0 = this._skidV[i];
            const v1 = v0 + segLen * 1.65;
            this._skidV[i] = v1;

            let r, g, b, alpha;
            if (offTrack) {
              // Deep dark-ochre rutted gravel furrow track
              r = 0.052; g = 0.036; b = 0.020;
              alpha = Math.min(0.86, skidIntensity * 0.84);
            } else if (wetness > 0.40 && slipSkid < 0.35) {
              // Subtle dark water-displaced basalt groove (never chalky grey stripes on wet mirror tarmac)
              r = 0.035; g = 0.042; b = 0.052;
              alpha = Math.min(0.08, skidIntensity * 0.14);
            } else {
              // Hot vulcanized rubber on dry/damp asphalt
              const hotDark = Math.min(1, Math.max(0, (temp - 55) / 55));
              r = 0.012 * (1 - 0.35 * hotDark);
              g = 0.013 * (1 - 0.35 * hotDark);
              b = 0.016 * (1 - 0.35 * hotDark);
              alpha = Math.min(0.84, skidIntensity * (0.76 + 0.14 * hotDark) * (1 - wetness * 0.42));
            }
            this._writeSkidQuad(
              this._prevPatch[i], this._prevRight[i],
              this._patch, this._segRight,
              v0, v1, r, g, b, alpha,
            );
            this._prevPatch[i].copy(this._patch);
            this._prevRight[i].copy(this._segRight);
          } else if (segLen >= 4.5) {
            this._prevPatch[i].copy(this._patch);
            this._prevRight[i].copy(this._right).multiplyScalar(halfW);
          }
        } else {
          this._prevPatch[i].copy(this._patch);
          this._prevRight[i].copy(this._right).multiplyScalar(halfW);
          this._hasPrevPatch[i] = true;
        }
      } else {
        this._hasPrevPatch[i] = false;
      }

      // ---- Flying 3D gravel pebbles kicked up off tires when off-track (heavy on rear slicks)
      if (gravelFurrow) {
        this._pebbleAcc[i] += dt;
        const isRear = i >= 2;
        const interval = isRear ? (0.018 / (0.65 + Math.min(1.5, speed / 22))) : 0.055;
        if (this._pebbleAcc[i] >= interval) {
          this._pebbleAcc[i] = 0;
          const outSign = (i % 2 === 0) ? -1 : 1;
          const burst = isRear ? (speed > 14 ? 3 : 2) : 1;
          const groundY = this._patch.y + 0.012;
          for (let b = 0; b < burst; b++) {
            this._spawnPos.copy(this._patch)
              .addScaledVector(this._fwd, -0.14 - Math.random() * 0.24)
              .addScaledVector(this._right, (Math.random() - 0.5) * 0.26)
              .addScaledVector(this._up, 0.04 + Math.random() * 0.10);
            const kickBack = (isRear ? 3.8 : 1.8) + speed * (isRear ? 0.34 : 0.18) + Math.random() * 3.5;
            const kickUp = (isRear ? 2.2 : 1.1) + Math.min(4.6, speed * 0.11) + Math.random() * 2.4;
            const kickLat = outSign * (0.45 + Math.random() * 1.9) + (Math.random() - 0.5) * 2.4;
            this._spawnVel.set(0, 0, 0)
              .addScaledVector(this._fwd, -kickBack)
              .addScaledVector(this._right, kickLat)
              .addScaledVector(this._up, kickUp);
            this._spawnPebble(this._spawnPos, this._spawnVel, groundY);
          }
        }
      }

      // ---- Off-track plowed turf/dirt gouge decal stamping when sliding heavily off-track
      if (gravelFurrow && (slipMag > 0.12 || speed > 5.5)) {
        if (!this._hasLastGouge[i] || this._patch.distanceToSquared(this._lastGougePos[i]) >= 0.62) {
          if (this._hasLastGouge[i]) {
            this._gougeDir.copy(this._patch).sub(this._lastGougePos[i]);
            if (this._gougeDir.lengthSq() > 1e-4 && this._gougeDir.lengthSq() < 25) {
              this._gougeDir.normalize();
            } else {
              this._gougeDir.copy(this._fwd);
            }
          } else {
            this._gougeDir.copy(this._fwd);
          }
          const gWidth = 0.48 + Math.min(0.38, slipLat * 0.52 + slipLon * 0.18);
          const gLen = 1.18 + Math.min(0.68, speed * 0.022);
          this.addTurfGouge(this._patch, this._gougeDir, this._up, gWidth, gLen, wetness);
          this._lastGougePos[i].copy(this._patch);
          this._hasLastGouge[i] = true;
        }
      } else {
        this._hasLastGouge[i] = false;
      }

      // ---- Front wheel carbon brake-dust puffs under heavy braking
      if (i < 2 && loaded && !offTrack && brake > 0.65 && speed > 18) {
        this._brakeDustAcc[i] += dt;
        const dustIntv = 0.032 - Math.min(0.014, (brake - 0.65) * 0.036);
        if (this._brakeDustAcc[i] >= dustIntv) {
          this._brakeDustAcc[i] = 0;
          const outSign = (i % 2 === 0) ? -1 : 1;
          this._spawnPos.set(w.pos[0], w.pos[1], w.pos[2])
            .addScaledVector(this._right, outSign * (0.14 + Math.random() * 0.06))
            .addScaledVector(this._up, 0.02 + Math.random() * 0.06)
            .addScaledVector(this._fwd, -0.06 - Math.random() * 0.08);
          const slipBack = 2.4 + speed * 0.065;
          const driftOut = outSign * (1.2 + Math.random() * 1.1);
          this._spawnVel.set(
            this._right.x * driftOut - this._fwd.x * slipBack + (Math.random() - 0.5) * 0.6,
            0.35 + Math.random() * 0.65,
            this._right.z * driftOut - this._fwd.z * slipBack + (Math.random() - 0.5) * 0.6,
          );
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            0.13 + Math.random() * 0.04,
            0.52 + Math.random() * 0.20,
            0.28 + Math.random() * 0.18,
            Math.random() > 0.45 ? 0x1d2025 : 0x2b2f36,
            0.22 + (brake - 0.65) * 0.34,
            3.1,
            0.22,
            1.0,
          );
        }
      }

      // ---- Per-wheel volumetric particle emission (smoke, gravel roost, wet spray)
      this._emitAcc[i] += dt;
      const frontBrakeLock = i < 2 && brake > 0.25 && speed > 10 && (w.slipRatio < -0.20 || slipMag > 0.30);
      const heavyLock = w.slipRatio < -0.20 || slipMag > 0.45 || frontBrakeLock;
      const smokeInterval = heavyLock ? 0.015 : 0.028;
      if (loaded && !offTrack && wetness < 0.42 && (slipMag > 0.22 || frontBrakeLock) && speed > 4.5 && this._emitAcc[i] > smokeInterval) {
        // 1. Vivid volumetric billowing pale-warm vulcanized tire smoke (curling directly off locked front tire patch)
        this._emitAcc[i] = 0;
        const hot = Math.min(1, Math.max(0, (temp - 50) / 55));
        const slipBoost = Math.min(1, Math.max(0, (slipMag - 0.22) / 0.42));
        const brakeLockDrive = frontBrakeLock
          ? Math.min(1, ((brake - 0.25) / 0.55) * Math.min(1, (speed - 10) / 24))
          : 0;
        const lockBoost = heavyLock
          ? Math.min(1, Math.max(
              (Math.abs(w.slipRatio) - 0.16) / 0.42,
              (slipMag - 0.42) / 0.40,
              brakeLockDrive * 0.85,
            ))
          : 0;
        const isFrontLock = i < 2 && (frontBrakeLock || heavyLock);
        const lv = state.linVel;
        const fwdSpd = (lv && Number.isFinite(lv[0]) && Number.isFinite(lv[2]))
          ? Math.max(0, lv[0] * this._fwd.x + lv[2] * this._fwd.z)
          : Math.max(0, speed);
        const fwdCarry = isFrontLock ? (0.35 * fwdSpd) : -(1.5 + speed * 0.038);
        const burst = (heavyLock && lockBoost > 0.25) ? 2 : 1;
        const outSign = (i % 2 === 0) ? -1 : 1;
        for (let b = 0; b < burst; b++) {
          this._spawnPos.copy(this._patch)
            .addScaledVector(this._fwd, isFrontLock ? (0.06 - b * 0.14) : (-b * 0.16))
            .addScaledVector(this._right, isFrontLock ? outSign * (0.06 + b * 0.08) : 0)
            .addScaledVector(this._up, 0.05 + b * 0.08 + (heavyLock ? 0.04 : 0));
          const latCurl = isFrontLock ? outSign * (0.50 + lockBoost * 0.90) : 0;
          this._spawnVel.set(
            this._right.x * latCurl + (Math.random() - 0.5) * (1.45 + lockBoost * 0.95) + this._fwd.x * fwdCarry,
            0.78 + Math.random() * 0.86 + hot * 0.38 + lockBoost * 0.68,
            this._right.z * latCurl + (Math.random() - 0.5) * (1.45 + lockBoost * 0.95) + this._fwd.z * fwdCarry,
          );
          const rTone = Math.random();
          const tireSmokeHex = heavyLock
            ? (rTone > 0.52 ? 0xf4f0e8 : (rTone > 0.20 ? 0xe8e2d8 : 0xdad4ca))
            : 0xebe6de;
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            0.28 + lockBoost * 0.14,
            1.65 + hot * 0.82 + slipBoost * 0.46 + lockBoost * 1.05,
            0.78 + lockBoost * 0.62 + Math.random() * 0.42,
            tireSmokeHex,
            Math.min(0.84, 0.44 + 0.24 * slipBoost + 0.10 * hot + 0.24 * lockBoost),
            isFrontLock ? 2.95 : (heavyLock ? 1.28 : 1.75),
            heavyLock ? 0.82 : 0.55,
          );
        }
      } else if (loaded && offTrack && speed > 4.0 && this._emitAcc[i] > 0.024) {
        // 2. Golden-lit off-track gravel / dirt roost
        this._emitAcc[i] = 0;
        const spdF = Math.min(1, speed / 35);
        this._spawnVel.set(
          (Math.random() - 0.5) * 2.2 - this._fwd.x * (2.6 + speed * 0.12),
          1.35 + Math.random() * (1.8 + spdF * 1.2),
          (Math.random() - 0.5) * 2.2 - this._fwd.z * (2.6 + speed * 0.12),
        );
        const warmDust = Math.random() > 0.35 ? 0xb59a6e : 0x8a7352;
        this._spawnSmoke(
          this._patch,
          this._spawnVel,
          0.22,
          1.25 + spdF * 0.65,
          0.50 + Math.random() * 0.32,
          warmDust,
          0.42 + 0.18 * spdF,
          1.6,
          -2.4, // ballistic dust fall
        );
      } else if (loaded && wetness > 0.32 && speed > 6.0 && this._emitAcc[i] > (i >= 2 ? 0.006 : 0.016)) {
        // 3. Fine, airy, translucent silver-white / cool-grey aerodynamic wet rooster-tail mist plumes
        this._emitAcc[i] = 0;
        const sprayV = Math.min(1, (speed - 6.0) / 36);
        const isRear = i >= 2;
        const outSign = (i % 2 === 0) ? -1 : 1;
        const burst = isRear ? (speed > 14 ? 3 : 2) : 1;
        for (let b = 0; b < burst; b++) {
          const isDiffuserCore = isRear && b >= 2;
          const isMist = isRear && (b >= 1 || Math.random() < 0.65);
          if (isDiffuserCore) {
            this._spawnPos.copy(carGroup.position)
              .addScaledVector(this._fwd, -(2.08 + Math.random() * 0.56))
              .addScaledVector(this._right, (Math.random() - 0.5) * 0.44)
              .addScaledVector(this._up, 0.22 + Math.random() * 0.66);
          } else {
            const latSpread = outSign * (0.04 + Math.random() * (isRear ? 0.18 : 0.12))
              + (Math.random() - 0.5) * (isRear ? 0.26 : 0.18);
            this._spawnPos.copy(this._patch)
              .addScaledVector(this._fwd, -(0.20 + Math.random() * 0.54))
              .addScaledVector(this._right, latSpread)
              .addScaledVector(this._up, 0.14 + Math.random() * (isRear ? 0.54 : 0.22));
          }
          const jetBack = (isRear ? 3.8 : 2.8) + speed * (isMist ? 0.13 : 0.18) + (Math.random() - 0.5) * 1.4;
          const jetLat = isDiffuserCore
            ? (Math.random() - 0.5) * (1.35 + sprayV * 0.90)
            : outSign * ((isRear ? 0.30 : 0.24) + sprayV * 0.52) + (Math.random() - 0.5) * (isRear ? 1.45 : 0.85);
          const jetUp = isDiffuserCore
            ? (1.95 + sprayV * 2.55) + Math.random() * 0.90
            : (isRear ? (1.55 + sprayV * 2.25) : (0.65 + sprayV * 0.85)) + Math.random() * 0.78;
          this._spawnVel.set(
            this._right.x * jetLat - this._fwd.x * jetBack,
            jetUp,
            this._right.z * jetLat - this._fwd.z * jetBack,
          );
          const dropletTint = Math.random() > 0.45 ? 0xeaf2fa : (Math.random() > 0.45 ? 0xdbe6f2 : 0xcfdbe8);
          const sprayAlpha = (isRear ? (0.085 + 0.055 * sprayV) : (0.065 + 0.040 * sprayV)) * wetness;
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            isRear ? (0.26 + Math.random() * 0.12) : (0.18 + Math.random() * 0.08),
            isRear ? (1.42 + sprayV * 0.66) : (0.68 + sprayV * 0.36),
            (isRear ? 0.44 : 0.32) + Math.random() * 0.22,
            dropletTint,
            sprayAlpha,
            isMist ? 2.20 : 1.95,
            isDiffuserCore ? 0.52 : (isMist ? 0.36 : -0.55),
            isMist ? (1.36 + Math.random() * 0.42) : (1.55 + Math.random() * 0.40),
          );
        }
      }
    }

    // Trigger kerb / floor-plank bottoming titanium spark burst & continuous high-speed aero-load shower
    if (!frozen && maxKerbImpulse > 0.15 && this._kerbSparkCd <= 0) {
      this._emitKerbSparks(carGroup, kerbSide, speed, maxKerbImpulse);
      this._kerbSparkCd = 0.048;
    }
    if (!frozen && maxAeroBottom > 0.05) {
      this._plankSparkAcc += dt;
      const plankIntv = 0.028 - maxAeroBottom * 0.012;
      if (this._plankSparkAcc >= plankIntv) {
        this._plankSparkAcc = 0;
        const groundY = carGroup.position.y - 0.34;
        const streamCnt = Math.max(4, Math.min(9, Math.round(4 + maxAeroBottom * 5)));
        this._plankSparkGlow = Math.min(1.0, Math.max(this._plankSparkGlow, 0.42 + maxAeroBottom * 0.54));
        for (let k = 0; k < streamCnt; k++) {
          const hot = (k % 3) === 0;
          this._spawnPos.set(
            (Math.random() - 0.5) * 0.34,
            -0.15,
            -0.75 - Math.random() * 0.90,
          ).applyQuaternion(carGroup.quaternion).add(carGroup.position);
          const backSpd = 8.5 + speed * 0.30 + Math.random() * 7.5;
          this._spawnVel.set(0, 0, 0)
            .addScaledVector(this._fwd, -backSpd)
            .addScaledVector(this._right, (Math.random() - 0.5) * 2.8)
            .addScaledVector(this._up, 0.75 + Math.random() * (hot ? 2.6 : 1.9));
          this._spawnSpark(
            this._spawnPos,
            this._spawnVel,
            0.20 + Math.random() * 0.30,
            groundY,
            hot ? 7.0 : 5.6, hot ? 5.4 : 3.2, hot ? 2.4 : 1.05,
            3.3, 0.58, 0.05,
            19.5,
            false,
          );
        }
      }
    }

    // Update pre-allocated underbody spark bounce decal + opportunistic warm-orange _flameLight (0 extra lights!)
    if (this._sparkBounceMesh) {
      if (this._plankSparkGlow > 0.02) {
        const sparkFlicker = frozen ? 1.0 : (0.76 + 0.46 * Math.random());
        const glowAmt = Math.min(1.0, this._plankSparkGlow * sparkFlicker);
        this._plankPos.set(0, -0.31, -1.30).applyQuaternion(carGroup.quaternion).add(carGroup.position);
        this._sparkBounceMesh.position.copy(this._plankPos);
        this._sparkBounceMesh.quaternion.copy(carGroup.quaternion);
        this._sparkBounceMesh.material.opacity = Math.min(0.85, glowAmt * (0.48 + 0.28 * wetness));
        this._sparkBounceMesh.visible = true;
        if (this.backfireGlow < 0.05) {
          this._flameLight.color.setRGB(1.0, 0.46, 0.12);
          this._flameLight.position.set(0, -0.04, -1.45).applyQuaternion(carGroup.quaternion).add(carGroup.position);
          this._flameLight.intensity = 3.2 * glowAmt;
        }
      } else {
        this._sparkBounceMesh.visible = false;
        this._sparkBounceMesh.material.opacity = 0;
        if (this.backfireGlow < 0.012) {
          this._flameLight.intensity = 0;
        }
      }
    }

    // ---- Rear-wing tip gossamer humid/wet condensation vortices (both endplates ±0.82, +0.92, -2.02)
    {
      const speedNorm = Math.min(1, Math.max(0, (speed - 22) / 34));
      const wetDrive = wetness > 0.25 ? Math.min(1, (wetness - 0.25) / 0.45) * 1.0 : 0;
      const slipDrive = maxLatSlip > 0.35 ? Math.min(1, (maxLatSlip - 0.35) / 0.42) * 0.78 : 0;
      const rawStrength = speed > 22 && (wetness > 0.25 || maxLatSlip > 0.35)
        ? Math.min(0.28, Math.max(wetDrive, slipDrive) * (0.12 + 0.16 * speedNorm))
        : 0;
      const emitStrength = !frozen ? rawStrength : 0;

      // Advance existing vortex trail nodes & shift new tip sample every ~5 ms for smooth helical curl
      let shiftNodes = false;
      if (!frozen && dt > 0) {
        this._vortexSampleAcc += dt;
        if (this._vortexSampleAcc >= 0.005) {
          this._vortexSampleAcc = 0;
          shiftNodes = true;
        }
      }

      // Terminate vortex cleanly ~3.0-3.2 m behind rear wingtips (always well ahead of 6.38 m chase cam!)
      const maxLife = Math.min(0.14, 3.2 / Math.max(12, speed));
      if (rawStrength > 0.03 && !offTrack && !this._vortexTrails[0][0].active && !this._vortexTrails[1][0].active) {
        const trailStep = 3.1 / VORTEX_SEGS;
        for (let side = 0; side < 2; side++) {
          const sign = side === 0 ? -1 : 1;
          const trail = this._vortexTrails[side];
          this._vortexTip.set(sign * 0.82, 0.92, -2.02)
            .applyQuaternion(carGroup.quaternion)
            .add(carGroup.position);
          for (let k = 0; k < VORTEX_NODES; k++) {
            const frac = k / VORTEX_SEGS;
            const node = trail[k];
            node.active = true;
            node.age = frac * maxLife * 0.92;
            node.strength = rawStrength;
            const swirl = frac * 13.8 + side * Math.PI; // ~2.2 full helical turns over 3.1 m
            const rad = 0.03 + frac * 0.14;
            node.pos.copy(this._vortexTip)
              .addScaledVector(this._fwd, -k * trailStep)
              .addScaledVector(this._right, sign * frac * 0.36 + Math.cos(swirl) * rad)
              .addScaledVector(this._up, frac * 0.22 + Math.sin(swirl) * rad);
            node.vel.set(0, 0, 0)
              .addScaledVector(this._right, sign * (1.25 + 0.55 * speedNorm))
              .addScaledVector(this._up, 0.45)
              .addScaledVector(this._fwd, -1.2);
          }
        }
      }

      let vortexQuadCount = 0;
      const VP = this._vortexPos;
      const VUV = this._vortexUv;
      const VA = this._vortexAlpha;

      for (let side = 0; side < 2; side++) {
        const sign = side === 0 ? -1 : 1;
        const trail = this._vortexTrails[side];

        this._vortexTip.set(sign * 0.82, 0.92, -2.02)
          .applyQuaternion(carGroup.quaternion)
          .add(carGroup.position);

        if (!frozen && dt > 0) {
          if (shiftNodes) {
            for (let k = VORTEX_NODES - 1; k >= 1; k--) {
              const dst = trail[k];
              const src = trail[k - 1];
              dst.active = src.active;
              dst.pos.copy(src.pos);
              dst.vel.copy(src.vel);
              dst.age = src.age;
              dst.strength = src.strength;
            }
            const head = trail[0];
            if (emitStrength > 0.01) {
              // Break ribbon cleanly if car teleported on replay seek
              if (trail[1].active && trail[1].pos.distanceToSquared(this._vortexTip) > 25) {
                for (let k = 1; k < VORTEX_NODES; k++) trail[k].active = false;
              }
              head.active = true;
              head.pos.copy(this._vortexTip);
              // Outward helical vortex curl + trailing downwash wake velocity
              head.vel.set(0, 0, 0)
                .addScaledVector(this._right, sign * (0.85 + 0.45 * speedNorm))
                .addScaledVector(this._up, 0.30)
                .addScaledVector(this._fwd, -1.8);
              head.age = 0;
              head.strength = emitStrength;
            } else {
              head.active = false;
              head.strength = 0;
            }
          } else if (emitStrength > 0.01 && trail[0].active) {
            // Pin head smoothly to exact moving wingtip every frame
            trail[0].pos.copy(this._vortexTip);
            trail[0].strength = emitStrength;
          }

          // Advect & corkscrew trailing gossamer condensation nodes with turbulent outward expansion
          for (let k = 1; k < VORTEX_NODES; k++) {
            const node = trail[k];
            if (!node.active) continue;
            node.age += dt;
            if (node.age >= maxLife) {
              node.active = false;
              continue;
            }
            const ageFrac = node.age / maxLife;
            const swirlPhase = node.age * 78.0 + side * Math.PI + k * 0.52;
            const swirlRad = 3.2 * dt * (0.35 + 1.35 * ageFrac);
            const expand = 1.45 * dt;
            node.pos.addScaledVector(node.vel, dt);
            node.pos.x += (Math.cos(swirlPhase) * swirlRad + sign * expand) * this._right.x + Math.sin(swirlPhase) * swirlRad * this._up.x;
            node.pos.y += Math.sin(swirlPhase) * swirlRad * this._up.y + 0.55 * dt;
            node.pos.z += (Math.cos(swirlPhase) * swirlRad + sign * expand) * this._right.z + Math.sin(swirlPhase) * swirlRad * this._up.z;
            node.vel.multiplyScalar(Math.max(0, 1 - 2.4 * dt));
          }
        }

        // Build camera-facing billboarded ribbon quads for this wingtip trail
        for (let k = 0; k < VORTEX_SEGS; k++) {
          const n0 = trail[k];
          const n1 = trail[k + 1];
          if (!n0.active || !n1.active) continue;
          this._segDir.copy(n1.pos).sub(n0.pos);
          const dSq = this._segDir.lengthSq();
          if (dSq < 1e-6 || dSq > 25) continue;
          this._segDir.divideScalar(Math.sqrt(dSq));

          this._vortexToCam.copy(camera.position).sub(n0.pos);
          this._vortexSideA.crossVectors(this._segDir, this._vortexToCam);
          if (this._vortexSideA.lengthSq() < 1e-6) this._vortexSideA.copy(this._up);
          else this._vortexSideA.normalize();

          const u0 = k / VORTEX_SEGS;
          const u1 = (k + 1) / VORTEX_SEGS;
          const w0 = 0.024 + u0 * 0.12;
          const w1 = 0.024 + u1 * 0.12;
          this._vortexSideB.copy(this._vortexSideA).multiplyScalar(w1);
          this._vortexSideA.multiplyScalar(w0);

          const a0 = n0.strength * Math.max(0, 1 - n0.age / maxLife);
          const a1 = n1.strength * Math.max(0, 1 - n1.age / maxLife);

          const po = vortexQuadCount * 18;
          const uo = vortexQuadCount * 12;
          const ao = vortexQuadCount * 6;
          vortexQuadCount++;

          const ax = n0.pos.x - this._vortexSideA.x, ay = n0.pos.y - this._vortexSideA.y, az = n0.pos.z - this._vortexSideA.z;
          const bx = n0.pos.x + this._vortexSideA.x, by = n0.pos.y + this._vortexSideA.y, bz = n0.pos.z + this._vortexSideA.z;
          const cx = n1.pos.x - this._vortexSideB.x, cy = n1.pos.y - this._vortexSideB.y, cz = n1.pos.z - this._vortexSideB.z;
          const dx = n1.pos.x + this._vortexSideB.x, dy = n1.pos.y + this._vortexSideB.y, dz = n1.pos.z + this._vortexSideB.z;

          VP[po] = ax; VP[po + 1] = ay; VP[po + 2] = az;
          VP[po + 3] = bx; VP[po + 4] = by; VP[po + 5] = bz;
          VP[po + 6] = cx; VP[po + 7] = cy; VP[po + 8] = cz;
          VP[po + 9] = bx; VP[po + 10] = by; VP[po + 11] = bz;
          VP[po + 12] = dx; VP[po + 13] = dy; VP[po + 14] = dz;
          VP[po + 15] = cx; VP[po + 16] = cy; VP[po + 17] = cz;

          VUV[uo] = u0; VUV[uo + 1] = 0;
          VUV[uo + 2] = u0; VUV[uo + 3] = 1;
          VUV[uo + 4] = u1; VUV[uo + 5] = 0;
          VUV[uo + 6] = u0; VUV[uo + 7] = 1;
          VUV[uo + 8] = u1; VUV[uo + 9] = 1;
          VUV[uo + 10] = u1; VUV[uo + 11] = 0;

          VA[ao] = a0; VA[ao + 1] = a0; VA[ao + 2] = a1;
          VA[ao + 3] = a0; VA[ao + 4] = a1; VA[ao + 5] = a1;
        }
      }

      // Subtle trailing condensation micro-puffs off both wingtips to enrich the gossamer helical ribbons
      if (emitStrength > 0.03 && !frozen) {
        this._vortexPuffAcc += dt;
        if (this._vortexPuffAcc >= 0.034) {
          this._vortexPuffAcc = 0;
          for (let s = 0; s < 2; s++) {
            const sign = s === 0 ? -1 : 1;
            this._spawnPos.set(sign * 0.82 + (Math.random() - 0.5) * 0.14, 0.92 + (Math.random() - 0.5) * 0.10, -2.14)
              .applyQuaternion(carGroup.quaternion)
              .add(carGroup.position);
            this._spawnVel.set(0, 0, 0)
              .addScaledVector(this._fwd, -(2.0 + speed * 0.05))
              .addScaledVector(this._right, sign * 0.75 + (Math.random() - 0.5) * 0.65)
              .addScaledVector(this._up, 0.25 + (Math.random() - 0.5) * 0.35);
            this._spawnSmoke(
              this._spawnPos,
              this._spawnVel,
              0.08,
              0.36,
              0.20 + Math.random() * 0.08,
              0xeaf4ff,
              emitStrength * 0.26,
              3.0,
              0.16,
              1.10,
            );
          }
        }
      }

      this._vortexGeo.setDrawRange(0, vortexQuadCount * 6);
      this._vortexMesh.visible = vortexQuadCount > 0;
      if (vortexQuadCount > 0) {
        this._vortexGeo.attributes.position.needsUpdate = true;
        this._vortexGeo.attributes.uv.needsUpdate = true;
        this._vortexGeo.attributes.aAlpha.needsUpdate = true;
      }
    }

    // ---- Tier-2 airy high-speed translucent silver-white central diffuser + rear-wing rooster-tail mist plume
    if (!frozen && wetness > 0.35 && !offTrack && speed > 8.0) {
      this._diffuserAcc += dt;
      if (this._diffuserAcc > 0.011) {
        this._diffuserAcc = 0;
        const sprayV = Math.min(1, (speed - 8.0) / 38);
        for (let s = 0; s < 2; s++) {
          const vSign = s === 0 ? -1 : 1;
          const baseLat = vSign * (0.14 + Math.random() * 0.26); // ±0.40 m core diffuser channel
          const turbLat = (Math.random() - 0.5) * 1.15;
          const spawnY = 0.18 + Math.random() * 0.96; // lofted high behind diffuser & rear wing
          this._spawnPos.set(baseLat + turbLat * 0.42, spawnY, -2.22 - Math.random() * 0.80)
            .applyQuaternion(carGroup.quaternion)
            .add(carGroup.position);
          const jetBack = 3.6 + speed * (0.13 + Math.random() * 0.09);
          const jetLat = vSign * (0.32 + sprayV * 0.58) + turbLat * 1.75;
          const jetUp = 1.45 + sprayV * 2.25 + Math.random() * 1.05;
          this._spawnVel.set(
            this._right.x * jetLat - this._fwd.x * jetBack,
            jetUp,
            this._right.z * jetLat - this._fwd.z * jetBack,
          );
          const mistTint = Math.random() > 0.45 ? 0xeaf2fa : (Math.random() > 0.5 ? 0xdbe6f2 : 0xd0dce8);
          const isEjecta = spawnY < 0.34 && Math.random() < 0.35;
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            0.28 + Math.random() * 0.14,
            1.38 + sprayV * 0.68 * (0.78 + Math.random() * 0.35),
            0.52 + Math.random() * 0.28,
            mistTint,
            (0.11 + 0.075 * sprayV) * wetness, // airy translucent silver mist (never opaque cotton puffs!)
            2.15,
            isEjecta ? -0.35 : 0.46,
            isEjecta ? (1.55 + Math.random() * 0.40) : (1.30 + Math.random() * 0.35),
          );
        }
      }
    }

    // ---- One-shot airy translucent silver-white F1 rooster-tail mist pre-seed
    if (wetness > 0.45 && speed > 7 && !offTrack && this._smokeMesh.count === 0) {
      let hasLive = false;
      for (let i = 0; i < MAX_SMOKE; i++) {
        if (this._smokePool[i].alive) { hasLive = true; break; }
      }
      if (!hasLive) {
        const sprayV = Math.min(1, (speed - 6.0) / 36);
        const wakeLen = Math.min(8.6, Math.max(4.0, 2.4 + speed * 0.17));
        // 4 wheel turbulent spray + fine aerodynamic mist veil
        for (let wi = 0; wi < 4; wi++) {
          const w = state.wheels[wi];
          const isRear = wi >= 2;
          const outSign = (wi % 2 === 0) ? -1 : 1;
          const steps = isRear ? 16 : 6;
          for (let s = 0; s < steps; s++) {
            const frac = (s + 0.18) / steps;
            const h1 = Math.sin(s * 12.9898 + wi * 78.233) * 43758.5453;
            const r1 = h1 - Math.floor(h1);
            const h2 = Math.sin(s * 39.346 + wi * 11.135) * 24634.6345;
            const r2 = h2 - Math.floor(h2);
            const back = 0.24 + frac * wakeLen * (isRear ? 0.96 : 0.48) + (r1 - 0.5) * 0.45;
            const lift = Math.max(0.12, (isRear ? (0.68 + sprayV * 1.65) : (0.24 + sprayV * 0.55)) * Math.pow(frac, 0.72) + (r2 - 0.35) * 0.36);
            const spread = outSign * (0.06 + frac * (isRear ? 0.72 : 0.32)) + (r1 - 0.5) * (isRear ? 0.95 : 0.42);
            this._spawnPos.set(w.pos[0], w.pos[1], w.pos[2])
              .addScaledVector(this._up, -(WHEEL_RADIUS - 0.06) + lift)
              .addScaledVector(this._fwd, -back)
              .addScaledVector(this._right, spread);
            const jetBack = (isRear ? 4.0 : 3.0) + speed * 0.14;
            this._spawnVel.set(
              this._right.x * (outSign * (0.48 + sprayV * 0.58) + (r2 - 0.5) * 1.8) - this._fwd.x * jetBack,
              (isRear ? 1.65 : 0.70) * (1.0 - frac * 0.30),
              this._right.z * (outSign * (0.48 + sprayV * 0.58) + (r2 - 0.5) * 1.8) - this._fwd.z * jetBack,
            );
            const life = isRear ? 0.52 : 0.34;
            const isMist = isRear && (s % 3 !== 0);
            const idx = this._smokeCursor;
            this._spawnSmoke(
              this._spawnPos,
              this._spawnVel,
              isMist ? (0.24 + r1 * 0.14) : (isRear ? 0.20 : 0.15),
              isMist ? (1.28 + sprayV * 0.58) : (isRear ? (0.88 + sprayV * 0.42) : (0.52 + sprayV * 0.26)),
              life,
              (s & 1) ? 0xeaf2fa : 0xdbe6f2,
              (isRear ? (0.095 + 0.055 * sprayV) : (0.075 + 0.040 * sprayV)) * wetness,
              2.15,
              isMist ? 0.38 : -0.60,
              isMist ? (1.36 + r2 * 0.34) : (1.52 + r2 * 0.38),
            );
            this._smokePool[idx].age = frac * life * 0.65;
          }
        }
        // Central high-streaming translucent F1 diffuser + rear-wing rooster-tail mist veil
        const diffSteps = 32;
        for (let s = 0; s < diffSteps; s++) {
          const frac = (s + 0.10) / diffSteps;
          const h1 = Math.sin(s * 27.183 + 1.7) * 43758.5453;
          const r1 = h1 - Math.floor(h1);
          const h2 = Math.sin(s * 61.719 + 4.3) * 24634.6345;
          const r2 = h2 - Math.floor(h2);
          const vSign = (s & 1) === 0 ? -1 : 1;
          const back = 0.28 + frac * wakeLen + (r1 - 0.5) * 0.55;
          const lift = 0.16 + 1.25 * Math.pow(frac, 0.68) * (0.75 + 0.52 * r2) + sprayV * 0.72 * frac;
          const lat = vSign * (0.08 + 0.28 * r1) + (r2 - 0.5) * (0.72 + frac * 0.96);
          this._spawnPos.set(lat, lift, -2.22 - back)
            .applyQuaternion(carGroup.quaternion)
            .add(carGroup.position);
          const jetBack = 3.8 + speed * 0.14;
          this._spawnVel.set(
            this._right.x * (vSign * (0.30 + sprayV * 0.48) + (r1 - 0.5) * 1.9) - this._fwd.x * jetBack,
            1.55 * (1.0 - frac * 0.28) + (r2 - 0.3) * 0.65,
            this._right.z * (vSign * (0.30 + sprayV * 0.48) + (r1 - 0.5) * 1.9) - this._fwd.z * jetBack,
          );
          const life = 0.56;
          const idx = this._smokeCursor;
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            0.26 + r1 * 0.14,
            1.32 + sprayV * 0.62 * (0.78 + r2 * 0.35),
            life,
            (s % 3 === 0) ? 0xeef5fc : ((s & 1) ? 0xe4eef8 : 0xd6e2ee),
            (0.105 + 0.065 * sprayV) * wetness,
            2.18,
            0.44,
            1.32 + r2 * 0.36,
          );
          this._smokePool[idx].age = frac * life * 0.64;
        }
      }
    }

    // ---- Advance volumetric smoke / gravel / billowing wet rooster-tail spray (zero GC, true alpha fade)
    // Keep the simulation ring but submit a dense prefix of live instances.
    // Expired particles never reach the renderer and empty pools cost no draws.
    let smokeCount = 0;
    const SCOL = this._smokeColArr;
    const SMETA = this._smokeMetaArr;
    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this._smokePool[i];
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      const u = p.age / p.life;
      // Gentle aerodynamic wake curl turbulence breaks up symmetric twin-blob look
      const curlT = p.curlPhase + p.age * 3.4;
      const wakeAmp = p.aspect > 1.2 ? 0.12 : 0.42 * (1.0 - 0.55 * u);
      p.vel.x += Math.cos(curlT) * wakeAmp * dt;
      p.vel.z += Math.sin(curlT * 1.17) * wakeAmp * dt;
      p.vel.y += p.vyAccel * dt;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vel.multiplyScalar(damp);
      p.pos.addScaledVector(p.vel, dt);

      // Soft non-linear expansion + smooth fade-in (0..0.12) and wispy ease-out (0.12..1)
      const grow = Math.pow(u, 0.58);
      const sz = p.size0 + (p.size1 - p.size0) * grow;
      if (p.aspect > 1.2) {
        // Modestly elongated directional ejecta billboard (capped 1.25..1.65, relaxing toward 1.0 as mist billows)
        const vSq = p.vel.lengthSq();
        if (vSq > 1e-4) {
          this._segDir.copy(p.vel).divideScalar(Math.sqrt(vSq));
        } else {
          this._segDir.copy(this._fwd).negate();
        }
        this._vortexToCam.copy(camera.position).sub(p.pos);
        this._vortexSideA.crossVectors(this._vortexToCam, this._segDir);
        const sideSq = this._vortexSideA.lengthSq();
        if (sideSq < 1e-5) {
          this._vortexSideA.crossVectors(this._up, this._segDir);
          if (this._vortexSideA.lengthSq() < 1e-5) this._vortexSideA.copy(this._right);
          else this._vortexSideA.normalize();
        } else {
          this._vortexSideA.divideScalar(Math.sqrt(sideSq));
        }
        this._vortexSideB.crossVectors(this._segDir, this._vortexSideA).normalize();
        const cappedAspect = Math.min(2.15, p.aspect);
        const streakAspect = 1.0 + (cappedAspect - 1.0) * (1.0 - 0.45 * u);
        this._m4.makeBasis(this._segDir, this._vortexSideA, this._vortexSideB);
        this._m4.scale(this._s.set(sz * streakAspect, sz, 1));
        this._m4.setPosition(p.pos);
      } else {
        p.rot += p.spin * dt;
        this._qSpin.setFromAxisAngle(this._zAxis, p.rot);
        this._q.multiplyQuaternions(camera.quaternion, this._qSpin);
        this._m4.compose(p.pos, this._q, this._s.set(sz * p.aspect, sz, 1));
      }
      this._smokeMesh.setMatrixAt(smokeCount, this._m4);

      const fadeIn = Math.min(1, u / 0.12);
      const fadeOut = Math.pow(1 - u, 1.28);
      const o = smokeCount++ * 4;
      SCOL[o] = p.r;
      SCOL[o + 1] = p.g;
      SCOL[o + 2] = p.b;
      SCOL[o + 3] = p.peakAlpha * fadeIn * fadeOut;
      SMETA[o] = p.tile;
      SMETA[o + 1] = u;
      SMETA[o + 2] = p.groundY;
      SMETA[o + 3] = p.rot;
    }
    this._smokeMesh.count = smokeCount;
    this._smokeMesh.visible = smokeCount > 0;
    if (smokeCount) {
      this._smokeMesh.instanceMatrix.clearUpdateRanges();
      this._smokeMesh.instanceMatrix.addUpdateRange(0, smokeCount * 16);
      this._smokeMesh.instanceMatrix.needsUpdate = true;
      this._smokeColAttr.clearUpdateRanges();
      this._smokeColAttr.addUpdateRange(0, smokeCount * 4);
      this._smokeColAttr.needsUpdate = true;
      this._smokeMetaAttr.clearUpdateRanges();
      this._smokeMetaAttr.addUpdateRange(0, smokeCount * 4);
      this._smokeMetaAttr.needsUpdate = true;
    }

    // ---- Advance HDR engine-bay fire tongues (zero GC, additive glow)
    let fireCount = 0;
    const FCOL = this._fireColArr;
    for (let i = 0; i < MAX_FIRE; i++) {
      const f = this._firePool[i];
      if (!f.alive) continue;
      f.age += dt;
      if (f.age >= f.life) {
        f.alive = false;
        continue;
      }
      const u = f.age / f.life;
      f.vel.y += 3.2 * dt;
      const damp = Math.max(0, 1 - 2.6 * dt);
      f.vel.multiplyScalar(damp);
      f.pos.addScaledVector(f.vel, dt);

      const sz = f.size0 + (f.size1 - f.size0) * Math.sqrt(u);
      f.rot += f.spin * dt;
      this._qSpin.setFromAxisAngle(this._zAxis, f.rot);
      this._q.multiplyQuaternions(camera.quaternion, this._qSpin);
      this._m4.compose(f.pos, this._q, this._s.set(sz * f.aspect, sz * (1.15 + 0.35 * u), 1));
      this._fireMesh.setMatrixAt(fireCount, this._m4);

      const fadeIn = Math.min(1, u / 0.16);
      const fadeOut = Math.pow(1 - u, 1.45);
      const o = fireCount++ * 4;
      // Cool slightly from bright golden-orange base toward deep crimson flame tip
      FCOL[o] = f.r * (1.0 - 0.18 * u);
      FCOL[o + 1] = f.g * (1.0 - 0.58 * u);
      FCOL[o + 2] = f.b * (1.0 - 0.78 * u);
      FCOL[o + 3] = f.peakAlpha * fadeIn * fadeOut;
    }
    this._fireMesh.count = fireCount;
    this._fireMesh.visible = fireCount > 0;
    if (fireCount) {
      this._fireMesh.instanceMatrix.clearUpdateRanges();
      this._fireMesh.instanceMatrix.addUpdateRange(0, fireCount * 16);
      this._fireMesh.instanceMatrix.needsUpdate = true;
      this._fireColAttr.clearUpdateRanges();
      this._fireColAttr.addUpdateRange(0, fireCount * 4);
      this._fireColAttr.needsUpdate = true;
    }

    // ---- Advance ballistic HDR titanium sparks & rising burning embers (with ground bounce & thermal cooling)
    let sparkCount = 0;
    const KCOL = this._sparkColArr;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const p = this._sparkPool[i];
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      p.vel.y -= p.gravity * dt;
      const sparkDrag = Math.max(0, 1 - 1.35 * dt);
      p.vel.x *= sparkDrag;
      p.vel.z *= sparkDrag;
      p.pos.addScaledVector(p.vel, dt);
      // Elastic tarmac bounce with spark scatter friction + 1-2 secondary ember micro-sparks on first bounce
      if (p.pos.y < p.groundY && p.vel.y < 0) {
        p.pos.y = p.groundY;
        p.vel.y = -p.vel.y * 0.48;
        p.vel.x *= 0.80;
        p.vel.z *= 0.80;
        if (!p.bounced) {
          p.bounced = true;
          const subCnt = p.vel.lengthSq() > 36 ? 2 : 1;
          for (let sb = 0; sb < subCnt; sb++) {
            this._spawnVel.set(
              p.vel.x * (0.60 + Math.random() * 0.34) + (Math.random() - 0.5) * 4.2,
              1.1 + Math.random() * 2.5,
              p.vel.z * (0.60 + Math.random() * 0.34) + (Math.random() - 0.5) * 4.2,
            );
            this._spawnSpark(
              p.pos,
              this._spawnVel,
              0.12 + Math.random() * 0.16,
              p.groundY,
              5.4, 2.5, 0.42,
              2.4, 0.34, 0.03,
              18.5,
              true, // secondary bounce ember — never recursively re-spawns
            );
          }
        }
      }
      const u = p.age / p.life;
      const vLen = p.vel.length();
      if (vLen > 0.01) {
        this._segDir.copy(p.vel).divideScalar(vLen);
        this._q.setFromUnitVectors(this._zAxis, this._segDir);
      } else {
        this._q.identity();
      }
      // Smoothly attenuate sparks passing near the lens so they stay razor-fine needles (never thick glowing poles!)
      let camFade = 1.0;
      if (camera) {
        const dCam = p.pos.distanceTo(camera.position);
        if (dCam < 4.5) camFade = Math.min(1, Math.max(0, (dCam - 1.45) / 3.05));
      }
      const thick = (0.52 - u * 0.36) * (0.25 + 0.75 * camFade);
      const stretch = thick * (0.95 + Math.min(2.45, vLen * 0.088));
      this._m4.compose(p.pos, this._q, this._s.set(thick, thick, stretch));
      this._sparkMesh.setMatrixAt(sparkCount, this._m4);
      this._sparkGroundArr[sparkCount] = p.groundY;

      const o = sparkCount++ * 4;
      KCOL[o] = p.r0 + (p.r1 - p.r0) * u;
      KCOL[o + 1] = p.g0 + (p.g1 - p.g0) * u;
      KCOL[o + 2] = p.b0 + (p.b1 - p.b0) * u;
      KCOL[o + 3] = (1 - u) * (1 - 0.35 * u) * camFade;
    }
    this._sparkMesh.count = sparkCount;
    this._sparkMesh.visible = sparkCount > 0;
    if (sparkCount) {
      this._sparkMesh.instanceMatrix.clearUpdateRanges();
      this._sparkMesh.instanceMatrix.addUpdateRange(0, sparkCount * 16);
      this._sparkMesh.instanceMatrix.needsUpdate = true;
      this._sparkColAttr.clearUpdateRanges();
      this._sparkColAttr.addUpdateRange(0, sparkCount * 4);
      this._sparkColAttr.needsUpdate = true;
      this._sparkGroundAttr.clearUpdateRanges();
      this._sparkGroundAttr.addUpdateRange(0, sparkCount);
      this._sparkGroundAttr.needsUpdate = true;
    }

    // ---- Advance tumbling 3D gravel pebbles (ballistic arc + ground bounce, zero GC)
    let pebbleCount = 0;
    for (let i = 0; i < MAX_PEBBLES; i++) {
      const p = this._pebblePool[i];
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      p.vel.y -= 14.8 * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.rx += p.wx * dt;
      p.ry += p.wy * dt;
      p.rz += p.wz * dt;
      if (p.pos.y < p.groundY && p.vel.y < 0) {
        p.pos.y = p.groundY;
        p.vel.y = -p.vel.y * 0.36;
        p.vel.x *= 0.68;
        p.vel.z *= 0.68;
        p.wx *= 0.72;
        p.wy *= 0.72;
        p.wz *= 0.72;
      }
      const fade = 1.0 - Math.max(0, (p.age / p.life - 0.72) / 0.28);
      this._pebbleEuler.set(p.rx, p.ry, p.rz);
      this._q.setFromEuler(this._pebbleEuler);
      this._m4.compose(p.pos, this._q, this._s.set(p.sx * fade, p.sy * fade, p.sz * fade));
      this._pebbleMesh.setMatrixAt(pebbleCount, this._m4);
      this._pebbleMesh.setColorAt(pebbleCount, this._cScratch.setHex(p.hex));
      pebbleCount++;
    }
    this._pebbleMesh.count = pebbleCount;
    this._pebbleMesh.visible = pebbleCount > 0;
    if (pebbleCount) {
      this._pebbleMesh.instanceMatrix.clearUpdateRanges();
      this._pebbleMesh.instanceMatrix.addUpdateRange(0, pebbleCount * 16);
      this._pebbleMesh.instanceMatrix.needsUpdate = true;
      if (this._pebbleMesh.instanceColor) {
        this._pebbleMesh.instanceColor.clearUpdateRanges();
        this._pebbleMesh.instanceColor.addUpdateRange(0, pebbleCount * 3);
        this._pebbleMesh.instanceColor.needsUpdate = true;
      }
    }

    // ---- Advance cockpit visor micro-shrapnel specks (camera-space whip across near-plane, zero GC)
    let visorCount = 0;
    if (camera) {
      for (let i = 0; i < MAX_VISOR_SHRAPNEL; i++) {
        const s = this._visorShrapnelPool[i];
        if (!s.alive) continue;
        s.age += dt;
        if (s.age >= s.life) {
          s.alive = false;
          continue;
        }
        s.lx += s.vx * dt;
        s.ly += s.vy * dt;
        s.lz += s.vz * dt;
        s.vy -= 2.4 * dt;
        s.rx += s.wx * dt;
        s.ry += s.wy * dt;
        s.rz += s.wz * dt;

        const fade = 1.0 - Math.max(0, (s.age / s.life - 0.55) / 0.45);
        this._visorLocalPos.set(s.lx, s.ly, s.lz).applyQuaternion(camera.quaternion).add(camera.position);
        this._pebbleEuler.set(s.rx, s.ry, s.rz);
        this._qSpin.setFromEuler(this._pebbleEuler);
        this._q.multiplyQuaternions(camera.quaternion, this._qSpin);
        this._m4.compose(this._visorLocalPos, this._q, this._s.setScalar(s.scale * fade));
        this._visorShrapnelMesh.setMatrixAt(visorCount, this._m4);
        this._visorShrapnelMesh.setColorAt(visorCount, this._cScratch.setHex(s.hex));
        visorCount++;
      }
    }
    this._visorShrapnelMesh.count = visorCount;
    this._visorShrapnelMesh.visible = visorCount > 0;
    if (visorCount) {
      this._visorShrapnelMesh.instanceMatrix.clearUpdateRanges();
      this._visorShrapnelMesh.instanceMatrix.addUpdateRange(0, visorCount * 16);
      this._visorShrapnelMesh.instanceMatrix.needsUpdate = true;
      if (this._visorShrapnelMesh.instanceColor) {
        this._visorShrapnelMesh.instanceColor.clearUpdateRanges();
        this._visorShrapnelMesh.instanceColor.addUpdateRange(0, visorCount * 3);
        this._visorShrapnelMesh.instanceColor.needsUpdate = true;
      }
    }

    // ---- 3D Atmospheric Rain Streaks (GPU camera-relative wrap: zero CPU loop, zero 40 KB/frame upload!)
    const rainActive = wetness > 0.45 && Boolean(camera);
    this._rainMesh.visible = rainActive;
    if (rainActive) {
      const rainVis = Math.min(1, Math.max(0, (wetness - 0.45) / 0.50));
      this._rainTime += frozen && !state.tick && sim?.playing == null ? frame : dt;

      // Center rain box slightly ahead of camera so visible density is maximized
      camera.getWorldDirection(this._camFwd);
      this._rainBoxCenter.copy(camera.position).addScaledVector(this._camFwd, 5.2);

      const vx = state.linVel ? state.linVel[0] : this._fwd.x * speed;
      const vz = state.linVel ? state.linVel[2] : this._fwd.z * speed;
      const rakeStretch = 1.0 + Math.min(2.1, speed * 0.036);

      const rU = this._rainMat.uniforms;
      rU.uOpacity.value = rainVis * 0.44;
      rU.uRainWrapMode.value = 1.0;
      rU.uRainCenter.value.copy(this._rainBoxCenter);
      rU.uRainTime.value = this._rainTime;
      rU.uRainRake.value.set(vx * 0.78, 0, vz * 0.78);
      rU.uRainStretch.value = rakeStretch;
      this._rainMesh.count = MAX_RAIN;

      // GPU-wrapped tarmac rain-splash micro-crowns (160 instances, crisp 120 ms cycle, zero CPU loop!)
      let splashGroundY = carGroup.position.y - 0.32;
      if (state.wheels && state.wheels.length >= 4) {
        let sumY = 0;
        let cntY = 0;
        for (let wi = 0; wi < 4; wi++) {
          const wy = state.wheels[wi]?.pos?.[1];
          if (Number.isFinite(wy)) { sumY += wy - WHEEL_RADIUS; cntY++; }
        }
        if (cntY > 0) splashGroundY = sumY / cntY;
      }
      const spU = this._rainSplashMat.uniforms;
      spU.uOpacity.value = rainVis * 0.28;
      spU.uSplashWrapMode.value = 1.0;
      spU.uSplashCenter.value.copy(this._rainBoxCenter);
      spU.uSplashGroundY.value = splashGroundY;
      spU.uSplashTime.value = this._rainTime;
      this._rainSplashMesh.count = MAX_RAIN_SPLASH;
      this._rainSplashMesh.visible = true;
    } else {
      this._rainMat.uniforms.uOpacity.value = 0;
      this._rainMesh.count = 0;
      this._rainSplashMat.uniforms.uOpacity.value = 0;
      this._rainSplashMesh.count = 0;
      this._rainSplashMesh.visible = false;
    }

    // ---- GPU-Wrapped Sunbeam Atmospheric Dust Motes / Pollen (Golden / Hazy / Midday dry air)
    const sunDisc = WORLD_ATMO.uSunDisc?.value ?? 0;
    const hazeBoost = WORLD_ATMO.uHazeBoost?.value ?? 0;
    const moteOp = (!rainActive && sunDisc > 0.25 && camera)
      ? Math.min(0.42, sunDisc * (0.14 + 0.24 * hazeBoost))
      : 0;
    this._moteMesh.visible = moteOp > 0.01;
    if (this._moteMesh.visible) {
      this._moteTime += frozen && !state.tick && sim?.playing == null ? frame : dt;
      this._moteMat.uniforms.uCamPos.value.copy(camera.position);
      this._moteMat.uniforms.uTime.value = this._moteTime;
      this._moteMat.uniforms.uMoteOpacity.value = moteOp;
    }
  }
}
