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
import { applyWorldAtmosphere, atmoCacheKey, WORLD_ATMO } from "./lighting.js";
import { HUB_R, TAIL_LAMP, TAILPIPE, WING_TIP } from "./car-size.js";

// Visit a slice of the original ring so translucent effects keep their
// draw order. The end stays live during a pass: a bouncing spark can
// spawn children further down the same ring, or wrap behind the cursor.
class ParticleSpan {
  constructor(size) {
    this.size = size;
    this.reset();
  }
  reset() { this.first = this.size; this.end = 0; }
  add(index) {
    this.first = Math.min(this.first, index);
    this.end = Math.max(this.end, index + 1);
  }
  trim(pool) {
    while (this.first < this.end && !pool[this.first].alive) ++this.first;
    while (this.end > this.first && !pool[this.end - 1].alive) --this.end;
    if (this.first === this.end) this.reset();
  }
}

const MAX_SKIDS = 2000;
const MAX_SMOKE = 1280;
const TRAIL_STEP = 0.15, TRAIL_MAX = 12; // tyre smoke: metres between two puffs, puffs per wheel and picture
const PUFFS_WISHED = 480; // above this the trails grow thinner
const MAX_SPARKS = 1200;
const MAX_RAIN = 1408;
const MAX_RAIN_SPLASH = 240;
const MAX_MOTES = 160;
const MAX_PEBBLES = 520;
const MAX_FIRE = 256;
// World-space trackside fires (crash into a grandstand / burning wreck spreading to a stand)
const MAX_WORLD_FIRES = 3;
const IMPACT_CHIP_COLORS = [0x15181e, 0x1e232b, 0x2a2f38, 0x8a9099];
const MAX_WALL_SCUFFS = 48;
const MAX_TURF_GOUGES = 320;
const MAX_STAINS = 160;
const STAIN_SCORCH = 0;
const STAIN_FLUID = 1;
const STAIN_POWDER = 2;
const STAIN_SCRAPE = 3;
const MAX_VISOR_SHRAPNEL = 44;
const VORTEX_SEGS = 28;
const VORTEX_NODES = VORTEX_SEGS + 1;
const REFLECT_CAR_LAYER = 28;

const PEBBLE_COLORS = [0xd4c3a3, 0xb89f78, 0x8e795c, 0x5c5247, 0xcab998, 0x766855];
const RUBBER_CRUMB_COLORS = [0x141518, 0x1d1f24, 0x282a30];
const RUBBER_MARBLE_COLORS = [0x1b1d22, 0x282b32, 0x353942];
const CONCRETE_CHIP_COLORS = [0xb6b2a8, 0x9c9890, 0xcac6bc];
const ROCK_CHIP_COLORS = [0xb85636, 0x9e4226, 0xcc6e48];
const WOOD_SPLINTER_COLORS = [0x6e4b2c, 0x8a603a, 0x4a3320, 0x563920];
const CANOPY_LEAF_COLORS = [0x2c4a20, 0x3b5c2a, 0x4e4a26, 0x24401a, 0x5a5030];
// What the wheels throw up and what a stain sits on, by the biome names of world-colliders.js.
// dust: dry powder in the air; soil: torn ground and clods; grass: shredded turf.
const LAND = {
  alpine: { dust: [0xb8ab90, 0x9c8f74], soil: [0x4a3a28, 0x5d4a33, 0x39301f], grass: [0x4f6a2e, 0x64793a] },
  eifel: { dust: [0xaca087, 0x91856c], soil: [0x43372a, 0x54452f, 0x332a1e], grass: [0x46622b, 0x5b7436] },
  moab: { dust: [0xd9a880, 0xc08d66], soil: [0x6b4632, 0x543524, 0x5f3d2b], grass: [0x7d6c48, 0x665a3c] },
};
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
const SKID_HALF_W = 0.135;

const RAIN_SPAN_X = 20;
const RAIN_SPAN_Y = 11;
const RAIN_SPAN_Z = 20;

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

/** 128×128 tileable noise shared by flames and ground stains. R, G: two soft fields, B: ridges, A: fine grain. */
let _sharedFxNoise = null;
function fxNoiseTexture() {
  if (_sharedFxNoise) return _sharedFxNoise;
  const N = 128;
  const rnd = makeRng(0x51ed270b);
  const lattice = Array.from({ length: 4 }, () => Float32Array.from({ length: 64 * 64 }, rnd));
  const octave = (g, x, y, period) => {
    const fx = (x / N) * period, fy = (y / N) * period;
    const xi = Math.floor(fx), yi = Math.floor(fy);
    const u = fx - xi, v = fy - yi;
    const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
    const x1 = (xi + 1) % period, y1 = (yi + 1) % period;
    const a = g[yi * 64 + xi], b = g[yi * 64 + x1], c = g[y1 * 64 + xi], d = g[y1 * 64 + x1];
    return (a + (b - a) * su) * (1 - sv) + (c + (d - c) * su) * sv;
  };
  const data = new Uint8Array(N * N * 4);
  const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const field = (g) => octave(g, x, y, 4) * 0.5 + octave(g, x, y, 8) * 0.28 + octave(g, x, y, 16) * 0.15 + octave(g, x, y, 32) * 0.07;
      const spread = (v) => (v - 0.5) * 1.7 + 0.5; // averaged octaves crowd the middle: use the whole range
      const o = (y * N + x) * 4;
      data[o] = byte(spread(field(lattice[0])));
      data[o + 1] = byte(spread(field(lattice[1])));
      data[o + 2] = byte(1 - Math.abs(field(lattice[2]) * 2 - 1) * 1.6);
      data[o + 3] = byte(octave(lattice[3], x, y, 32) * 0.55 + octave(lattice[3], x, y, 64) * 0.45);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  _sharedFxNoise = tex;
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
      const core = Math.exp(-r2 * 7.2);
      const halo = Math.exp(-r2 * 2.2) * Math.max(0, 1 - Math.sqrt(r2));
      const a = Math.min(1, core * 0.94 + halo * 0.64);
      const o = (y * N + x) * 4;
      // Blinding white-gold center beneath titanium skid-block tapering to fiery orange rim
      data[o] = 255;
      data[o + 1] = Math.round(Math.min(1, 0.36 + core * 0.62) * 255);
      data[o + 2] = Math.round(Math.min(1, 0.04 + core * 0.56) * 255);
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
uniform vec4 uCloudRun;
uniform float uAtmoGroundY;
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
uniform vec3 uFirePos;
uniform float uFireInt;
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
  float erode = smoothstep(0.14, 1.0, vLife) * 0.48;
  float dens = pow(smoothstep(erode, erode + 0.58, tex.a), 1.18);
  // Fully gone where the road cuts the puff: what is left there would end in a straight line
  float groundFade = smoothstep(0.0, 0.22, vWorldPos.y - vGroundY);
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
    // The same cloud shadow as on the road below
    vec2 at = (vWorldPos.xz - uSunDir.xz * ((vWorldPos.y - uAtmoGroundY) / max(uSunDir.y, 0.12))) * uCloudRun.z + uCloudRun.xy;
    cloudVis = 1.0 - textureLod(uCloudShadowMap, at, 0.0).r * 0.52 * cloudAct;
  }
  float sunVis = (0.18 + 0.82 * uSunDisc) * smoothstep(-0.04, 0.16, sDir.y) * cloudVis;
  float wrapSun = pow(ndl, 1.25) * (0.48 + 0.52 * cavity);
  // Keep vulcanized blue-white / silver-pearl tire smoke crisp instead of muddying tan under low golden sun
  float neutralCool = smoothstep(0.55, 0.88, min(vColor.r, min(vColor.g, vColor.b)));
  float sunWarmMix = mix(0.52, 0.12, neutralCool);
  vec3 sunCol = mix(vec3(0.95, 0.97, 1.0), uSunGlowColor, sunWarmMix) * (1.18 * sunVis);

  // Backlit forward-scattering Mie rim glow when looking toward the sun through wispy edges
  float viewSun = max(dot(-toCam, sDir), 0.0);
  float hgRim = pow(viewSun, 4.5) * (0.35 + 0.65 * (1.0 - dens * 0.65)) * uSunDisc * cloudVis * mix(0.76, 0.46, neutralCool);

  // Sky-to-ground ambient hemisphere fill + sunlit/overcast sky forward scattering for translucent water mist curtains
  float skyUp = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
  float dayGate = smoothstep(-0.02, 0.18, sDir.y);
  float dayAmt = dayGate * (0.35 + 0.65 * uSunDisc);
  float overcastLift = dayGate * (1.0 - uSunDisc) * 0.34;
  float mistMask = neutralCool * (1.0 - smoothstep(0.18, 0.34, vColor.a));
  vec3 skyTopMix = mix(mix(uSkyHorizonColor, uSkyTopColor, 0.28), mix(uSkyHorizonColor, vec3(0.78, 0.86, 0.96), 0.46), neutralCool * 0.68);
  vec3 skyFill = mix(uFogColor * 0.38, skyTopMix, skyUp) * (0.44 + 0.46 * dayAmt + overcastLift);
  // Airy backlit/sky-scattered lift on fine translucent wet-spray droplets (strictly day-gated so night mist never glows)
  float mistFwdScatter = (0.34 + 0.66 * pow(viewSun, 2.6) * (0.28 + 0.72 * uSunDisc)) * (0.42 + 0.58 * (1.0 - dens * 0.55));
  skyFill = mix(vec3(dot(skyFill, vec3(0.36, 0.50, 0.14))) * vec3(1.03, 1.0, 0.95), skyFill, 0.35 + 0.65 * neutralCool);
  skyFill += mix(uSkyHorizonColor, vec3(0.86, 0.92, 0.99), 0.52) * (mistMask * dayGate * mistFwdScatter * 0.48);
  vec3 nightFloor = mix(uFogColor, uSkyHorizonColor, 0.4) * 0.26;

  // Vivid localized crimson rain-light scatter strictly inside the central rear mist veil (<2.6 m),
  // keeping outer tire spray & high rooster-tail mist clean silver-white/cool-grey
  vec3 localScatter = vec3(0.0);
  if (uRainLightInt > 0.004) {
    vec3 toRl = uRainLightPos - vWorldPos;
    float rlD2 = dot(toRl, toRl);
    float rlDist = sqrt(rlD2);
    float rlAtt = (1.0 - smoothstep(0.35, 2.60, rlDist)) / (1.0 + rlD2 * 1.45);
    float rlFwd = 0.45 + 0.55 * max(dot(-toCam, toRl / max(rlDist, 0.05)), 0.0);
    localScatter += vec3(1.22, 0.08, 0.04) * (uRainLightInt * 0.72 * rlAtt * rlFwd * (0.45 + 0.55 * (1.0 - dens * 0.45)));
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
  if (uFireInt > 0.004) {
    // The nearest fire lights the underside of its own smoke
    vec3 toFire = uFirePos - vWorldPos;
    float fD2 = dot(toFire, toFire);
    float fWrap = clamp(dot(N, toFire) / sqrt(max(fD2, 0.04)) * 0.62 + 0.38, 0.0, 1.0);
    localScatter += vec3(1.7, 0.42, 0.055) * (uFireInt * fWrap * (0.20 + 0.80 * cavity) / (1.0 + fD2 * 0.34));
  }

  vec3 rimTint = mix(uSunGlowColor, vec3(0.96, 0.98, 1.0), neutralCool * 0.55);
  vec3 litCol = vColor.rgb * (skyFill * (0.55 + 0.45 * cavity) + sunCol * wrapSun + nightFloor)
              + rimTint * (hgRim * (0.45 + 0.55 * vColor.rgb))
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

// Instanced HDR additive multi-temperature titanium spark shader:
//   - Tapered camera-aligned velocity ribbons (razor-bright leading point head -> gossamer tail)
//   - Physical 3000K white-gold -> 2000K fiery magnesium-orange -> 1100K cherry-crimson blackbody curve
//   - Exothermic burning-titanium micro-scintillation sparkle
const SPARK_VERT = /* glsl */ `
attribute vec4 aInstColor;
attribute float aInstGroundY;
attribute vec4 aInstSpark; // x=ageFrac(0..1), y=seed(0..1), z=isTitanium(0..1), w=widthScale
uniform vec2 uInvViewport;
varying float vAlong;
varying float vAcross;
varying vec4 vColor;
varying float vPxAtten;
varying float vAge;
varying float vSeed;
varying float vTitanium;
void main() {
  float posAlong = clamp(position.z / 0.12, -1.0, 1.0);
  float posSide = clamp(position.x / 0.00425, -1.0, 1.0);
  float posThick = clamp(position.y / 0.00425, -1.0, 1.0);
  vAlong = posAlong;
  vAcross = posSide;
  vColor = aInstColor;
  vAge = clamp(aInstSpark.x, 0.0, 1.0);
  vSeed = aInstSpark.y;
  vTitanium = aInstSpark.z;

  mat4 instM = modelMatrix;
  #ifdef USE_INSTANCING
    instM = modelMatrix * instanceMatrix;
  #endif
  vec3 ctr = (instM * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 axisZ = (instM * vec4(0.0, 0.0, 0.12, 0.0)).xyz;
  float halfLen = max(length(axisZ), 1e-4);
  vec3 velDir = axisZ / halfLen;
  float widthMul = max(0.35, aInstSpark.w);
  // Taper ribbon geometry cleanly from delicate gossamer tail (-1) to razor-hot leading bead (+1)
  float taper = mix(0.24, 1.04, smoothstep(-1.0, 0.68, posAlong));
  float worldHalfW = max(length((instM * vec4(0.00425, 0.0, 0.0, 0.0)).xyz), 0.0011) * taper * widthMul;

  vec3 toCam = normalize(cameraPosition - ctr);
  vec3 ribbonSide = cross(toCam, velDir);
  float sideLen2 = dot(ribbonSide, ribbonSide);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  ribbonSide = sideLen2 > 1e-6 ? ribbonSide * inversesqrt(sideLen2) : camRight;

  // Camera-aligned tapered ribbon vertex position in world space
  vec3 wp = ctr + velDir * (posAlong * halfLen) + ribbonSide * (posSide * worldHalfW) + toCam * (posThick * worldHalfW * 0.18);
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
  float minHalfPx = mix(1.0, 1.7, smoothstep(-1.0, 0.68, posAlong)); // any thinner and the line breaks into beads
  float extraHalfPx = max(0.0, minHalfPx - curHalfPx);
  vPxAtten = mix(0.5, 1.0, clamp(curHalfPx / minHalfPx, 0.0, 1.0));
  if (clipPos.w > 0.01 && extraHalfPx > 0.001) {
    clipPos.xy += pxSide * (posSide * extraHalfPx * 2.0 * invVp * clipPos.w);
  }
  gl_Position = clipPos;
}`;

const SPARK_FRAG = /* glsl */ `
uniform float uTime;
varying float vAlong;
varying float vAcross;
varying vec4 vColor;
varying float vPxAtten;
varying float vAge;
varying float vSeed;
varying float vTitanium;
void main() {
  // Razor-bright incandescent point head (>0.65) with long fiery orange-crimson shutter tail
  float headMask = smoothstep(0.36, 0.88, vAlong);
  float headBead = exp(-pow((vAlong - 0.78) / 0.22, 2.0));
  float tailAlong = pow(smoothstep(-1.0, 0.68, vAlong), 1.05) * (1.0 - smoothstep(0.86, 1.0, vAlong));
  float acrossExp = mix(5.8, 4.0, headMask);
  float across = exp(-vAcross * vAcross * acrossExp);
  float core = (tailAlong * 0.82 + headBead * 0.95) * across;
  if (core * vColor.a < 0.004) discard;

  // Exothermic burning-titanium micro-scintillation sparkle (rapid crackle especially mid-to-late burn)
  float scinA = sin(uTime * (68.0 + vSeed * 94.0) + vSeed * 41.0);
  float scinB = cos(uTime * (123.0 + vSeed * 71.0) - vSeed * 27.0);
  float sparkle = 1.0 + (scinA * scinB) * mix(0.16, 0.44, smoothstep(0.18, 0.84, vAge));

  vec3 baseCol = vColor.rgb;
  if (vTitanium > 0.5) {
    // True plank-to-tail titanium blackbody cooling curve (vAge carries fast thermal uCool = age / 0.16):
    //   0.00..0.28: blinding white-gold incandescent core strictly near the floor plank (0..1.4 m)
    //   0.28..0.66: vivid fiery magnesium-orange streak across mid-frame
    //   0.66..1.00: deep glowing crimson downstream embers
    vec3 colWhiteGold = vec3(6.5, 5.2, 2.4);
    vec3 colMagOrange = vec3(6.2, 1.55, 0.08);
    vec3 colCrimson   = vec3(3.6, 0.24, 0.02);
    float tMid = smoothstep(0.05, 0.30, vAge);
    float tEnd = smoothstep(0.46, 0.88, vAge);
    vec3 lifeCol = mix(colWhiteGold, colMagOrange, tMid);
    lifeCol = mix(lifeCol, colCrimson, tEnd);
    // Gate white-gold leading-head boost strictly to newborn plank sparks so downstream sparks never turn white
    float whiteGate = 1.0 - smoothstep(0.18, 0.48, vAge);
    float headGrad = smoothstep(0.18, 0.78, vAlong);
    float tailGrad = 1.0 - smoothstep(-0.75, 0.22, vAlong);
    vec3 tailCool = mix(lifeCol * 0.86, colCrimson, clamp(0.28 + 0.72 * max(tEnd, tailGrad * 0.75), 0.0, 1.0));
    vec3 hotTipTarget = mix(lifeCol * 1.14, colWhiteGold * 1.08, whiteGate);
    vec3 headHot = mix(lifeCol, hotTipTarget, clamp(headBead * 0.85 + headGrad * 0.30, 0.0, 1.0));
    baseCol = mix(tailCool, headHot, smoothstep(-0.35, 0.72, vAlong));
  } else {
    // Crisp fiery orange -> deep burning crimson exhaust carbon embers (zero ACES white-out!)
    vec3 emberTail = vec3(2.2, 0.22, 0.02);
    vec3 emberHead = mix(baseCol, baseCol * vec3(1.12, 1.06, 0.95), headBead);
    baseCol = mix(emberTail, emberHead, smoothstep(-0.40, 0.75, vAlong));
  }

  vec3 col = baseCol * (0.46 + 0.88 * core) * sparkle * vColor.a * vPxAtten;
  float cover = clamp(vColor.a * core * vPxAtten, 0.0, 1.0);
  gl_FragColor = vec4(col * cover, 8.0 * smoothstep(0.0, 0.05, cover)); // so much alpha tells the motion blur to leave it alone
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
  float ringR = 0.14 + 0.60 * vAge;
  float ringW = 0.20 + 0.09 * vAge;
  float ring = exp(-pow((r - ringR) / ringW, 2.0));
  float crownBreak = 0.70 + 0.30 * sin(atan(vUv.y, vUv.x) * 5.0 + vAge * 6.0);
  float innerMist = exp(-r * r * (3.0 + 2.6 * vAge)) * 0.42;
  float pip = exp(-r * r * 16.0) * (1.0 - smoothstep(0.05, 0.36, vAge));
  float edgeGuard = 1.0 - smoothstep(0.66, 1.0, r);
  float lifeEnv = smoothstep(0.0, 0.13, vAge) * pow(max(0.0, 1.0 - vAge), 1.60);
  float shape = (ring * 0.58 * crownBreak + innerMist + pip * 0.58) * edgeGuard * lifeEnv * nearFade * farFade;
  if (shape * uOpacity < 0.003) discard;

  vec3 sDir = normalize(uSunDir);
  float dayAmt = smoothstep(-0.04, 0.18, sDir.y);
  vec3 skyAmb = mix(uFogColor, mix(uSkyHorizonColor, uSkyTopColor, 0.25), 0.55) * (0.20 + 0.62 * dayAmt);
  vec3 sunLit = uSunGlowColor * (0.16 * dayAmt * (0.35 + 0.65 * uSunDisc));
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
  float alpha = shape * uOpacity * clamp(mix(0.30, 0.98, dayAmt) + localBoost, 0.16, 1.25);
  if (alpha < 0.004) discard;
  vec3 col = (skyAmb + sunLit + localLit) * vec3(0.88, 0.93, 1.00);
  gl_FragColor = vec4(col, min(alpha, 0.46));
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
uniform vec3 uRainRake; // the camera's own flight
uniform vec3 uRainTurn; // and how it turns
uniform float uRainStretch;
varying vec2 vUv;
varying float vCamDist;
varying vec3 vWorldPos;
varying float vPhase;
varying float vWidthAtten;
varying float vSoft;
void main() {
  vUv = uv;
  vPhase = aRainMeta.w;
  vSoft = 0.0;
  vWidthAtten = 1.0;
  vec4 wp;
  if (uRainWrapMode < 0.5) {
    wp = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      wp = instanceMatrix * wp;
    #endif
    wp = modelMatrix * wp;
  } else {
    vec3 span = vec3(20.0, 11.0, 20.0);
    vec3 origin = uRainCenter - span * 0.5;
    vec3 rawPos = vec3(
      aRainSeed.x + aRainMeta.y * uRainTime,
      aRainSeed.y - aRainSeed.w * uRainTime,
      aRainSeed.z + aRainMeta.z * uRainTime
    );
    vec3 center = mod(rawPos - origin, span) + origin;
    // A thread is the way a drop goes past the camera while the shutter is open: short and steep when the
    // camera rests, long and flat when it flies through them. Big drops are few, fall faster and draw thicker.
    vec3 past = vec3(aRainMeta.y, -aRainSeed.w, aRainMeta.z) - uRainRake - cross(uRainTurn, center - cameraPosition);
    float speed = length(past);
    vec3 sDir = past / max(speed, 1e-3);
    vec3 toCam = cameraPosition - center;
    vec3 side = cross(sDir, toCam);
    float sideLen2 = dot(side, side);
    side = sideLen2 > 1e-6 ? side * inversesqrt(sideLen2) : vec3(1.0, 0.0, 0.0);
    float len = min(speed * aRainMeta.x * uRainStretch, 1.7);
    float camD = length(toCam);
    float rawHalfW = abs(position.x) * mix(0.55, 1.75, fract(aRainMeta.w * 7.31));
    // Too close for the lens: wide and faint. Too far for a pixel: a pixel wide and fainter still.
    vSoft = 1.0 - smoothstep(1.4, 4.6, camD);
    float effHalfW = max(rawHalfW * (1.0 + 5.0 * vSoft), camD * 0.0016);
    vWidthAtten = clamp(rawHalfW / max(effHalfW, 1e-5), 0.10, 1.0);
    vec3 worldV = center + side * (sign(position.x) * effHalfW) + sDir * (sign(position.y) * 0.5 * len);
    wp = vec4(worldV, 1.0);
  }
  vWorldPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  vCamDist = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}`;

/** How fast the camera itself flies (m/s) and turns (rad/s): rain is drawn along the way it goes past the lens. */
export class CameraFlight {
  constructor(speed = new THREE.Vector3(), turn = new THREE.Vector3()) {
    this.speed = speed;
    this.turn = turn;
    this._at = new THREE.Vector3();
    this._look = new THREE.Quaternion();
    this._q = new THREE.Quaternion();
    this._known = false;
  }
  /** dt: seconds since the last picture. vx, vz: what to believe on the first picture and after a cut. */
  step(camera, dt, vx = 0, vz = 0) {
    const p = camera.position, at = this._at;
    if (dt > 1e-4) {
      const x = (p.x - at.x) / dt, y = (p.y - at.y) / dt, z = (p.z - at.z) / dt;
      if (!this._known || dt > 0.25 || x * x + y * y + z * z > 140 * 140) {
        this.speed.set(vx, 0, vz);
        this.turn.set(0, 0, 0);
      } else {
        const near = Math.min(1, dt * 30); // a shaking camera must not shake the rain
        this.speed.set(this.speed.x + (x - this.speed.x) * near, this.speed.y + (y - this.speed.y) * near, this.speed.z + (z - this.speed.z) * near);
        const q = this._q.copy(this._look).conjugate().premultiply(camera.quaternion), k = (q.w < 0 ? -2 : 2) / dt;
        this.turn.set(this.turn.x + (q.x * k - this.turn.x) * near, this.turn.y + (q.y * k - this.turn.y) * near, this.turn.z + (q.z * k - this.turn.z) * near);
      }
      this._known = true;
      at.copy(p);
      this._look.copy(camera.quaternion);
    }
    return this;
  }
}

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
varying float vWidthAtten;
varying float vSoft;
void main() {
  float nearFade = smoothstep(0.9, 2.2, vCamDist);
  float farFade = 1.0 - smoothstep(10.0, 21.0, vCamDist);
  float bright = fract(vPhase * 5.17);
  float layerAlpha = 0.35 + 1.15 * bright * bright;
  float across = pow(max(0.0, 1.0 - abs(vUv.x * 2.0 - 1.0)), mix(1.60, 1.05, vSoft));
  float along = smoothstep(0.0, 0.30, vUv.y) * (1.0 - smoothstep(0.62, 1.0, vUv.y));
  float baseShape = across * along * nearFade * farFade * layerAlpha * vWidthAtten;
  if (baseShape * uOpacity < 0.002) discard;

  // Physical sun + sky grazing Fresnel highlights (eliminates glowing baby-blue night rain while keeping daytime streaks crisp!)
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  vec3 sDir = normalize(uSunDir);
  float dayAmt = smoothstep(-0.04, 0.18, sDir.y);
  float skyGraze = pow(max(0.0, 1.0 - abs(viewDir.y)), 2.0);
  vec3 skyAmb = mix(uFogColor, mix(uSkyHorizonColor, uSkyTopColor, 0.35), 0.62) * (0.24 + 0.82 * dayAmt)
              + mix(uSkyHorizonColor, vec3(0.88, 0.94, 1.0), 0.52) * (0.36 * skyGraze * dayAmt);
  float sunGlint = pow(max(dot(viewDir, sDir), 0.0), 3.0) * (0.25 + 0.75 * uSunDisc) * dayAmt;
  vec3 sunLit = uSunGlowColor * (0.18 * dayAmt * (0.40 + 0.60 * uSunDisc) + 0.88 * sunGlint);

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

  // Nearest trackside stadium floodlight grazing scatter
  float poleBoost = 0.0;
  vec3 poleLit = vec3(0.0);
  if (uNearestPoleInt > 0.005) {
    vec3 toPole = uNearestPolePos - vWorldPos;
    float pDist = length(toPole);
    vec3 poleDir = toPole / max(pDist, 0.05);
    float poleGraze = 0.55 + 0.78 * pow(max(dot(viewDir, poleDir), 0.0), 2.5);
    float pGlow = (1.0 - smoothstep(18.0, 62.0, pDist)) / (1.0 + pDist * pDist * 0.0038) * uNearestPoleInt * poleGraze;
    poleBoost = pGlow;
    poleLit = uNearestPoleColor * (pGlow * 1.28);
  }

  float nightFade = mix(0.24, 1.0, dayAmt);
  float alpha = baseShape * uOpacity * 0.88 * clamp(nightFade + hlBoost * 1.45 + poleBoost * 0.92, 0.14, 1.75);
  if (alpha < 0.004) discard;
  float shimmer = 0.86 + 0.24 * fract(sin(vPhase * 91.7 + vUv.y * 13.0) * 43758.5453);
  vec3 col = (skyAmb + sunLit + hlLit + poleLit) * shimmer;
  gl_FragColor = vec4(col, min(alpha, 0.74));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Multi-layered volumetric turbulent exhaust afterfire plasma jet shader:
//   - Helical vertex flutter + aerodynamic wind-whip displacement (strictly zero at nozzle lip!)
//   - True blackbody combustion gradient: electric blue-violet/cyan-white throat ->
//     3 pulsing supersonic Mach shock-diamonds -> domain-warped fBm amber-gold/fiery orange ->
//     ragged crimson-orange licking wisps eroding organically at the trailing tip
const FLAME_VERT = /* glsl */ `
attribute float aSeed;
uniform float uLength;
uniform float uTime;
uniform float uMachCore;
varying float vNozzle;
varying float vAngle;
varying float vSeed;
varying vec3 vNormalView;
varying vec3 vViewPos;
void main() {
  // Exact normalized axial coordinate along plume (0 = nozzle lip, 1 = trailing flame tip)
  float along = clamp(uv.y + 0.0 * uLength, 0.0, 1.0);
  vNozzle = 1.0 - along;
  vAngle = atan(position.y, position.x);
  vSeed = aSeed;

  vec3 pos = position;
  float whipEnv = pow(along, 1.35);
  // Organic helical vortex flutter + aerodynamic slipstream wind-whip (pinned cleanly to pipe exit at along=0)
  float phaseA = along * 11.5 - uTime * 68.0 + aSeed * 3.1;
  float phaseB = along * 17.0 - uTime * 96.0 - aSeed * 2.4;
  float whipAmp = uMachCore > 0.5 ? 0.008 : 0.022;
  pos.x += (sin(phaseA) * 0.65 + cos(phaseB) * 0.35) * whipAmp * whipEnv;
  pos.y += (cos(phaseA * 0.88 + 1.1) * 0.60 + sin(phaseB * 0.78) * 0.40) * whipAmp * whipEnv
         + 0.012 * along * along; // subtle diffuser wake upwash curl

  // Standing supersonic Mach shock-cell radial pinch on inner core + turbulent tongue flutter on outer sheath
  float rScale = 1.0;
  if (uMachCore > 0.5) {
    float cellJitter = sin(uTime * 34.0 + aSeed * 2.1) * 0.24;
    float cellWave = 0.5 + 0.5 * cos((along - 0.20) * 22.4399 + cellJitter);
    rScale = 1.0 - 0.32 * pow(cellWave, 3.2) * sin(along * 3.14159265);
  } else {
    float tongue = 0.20 * sin(along * 15.0 - uTime * 74.0 + vAngle * 3.0 + aSeed * 2.2)
                 + 0.12 * cos(along * 27.0 - uTime * 108.0 - vAngle * 2.0 - aSeed * 1.7);
    rScale = 1.0 + tongue * smoothstep(0.08, 0.78, along);
  }
  pos.xy *= rScale;

  vNormalView = normalize(normalMatrix * normal);
  vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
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
varying float vSeed;
varying vec3 vNormalView;
varying vec3 vViewPos;

float flHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float flNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  float a = flHash(i);
  float b = flHash(i + vec2(1.0, 0.0));
  float c = flHash(i + vec2(0.0, 1.0));
  float d = flHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

float flFbm(vec2 p) {
  float v = flNoise(p) * 0.54;
  v += flNoise(p * 2.07 + vec2(4.3, 11.7)) * 0.30;
  v += flNoise(p * 4.19 + vec2(13.1, 7.9)) * 0.16;
  return v;
}

void main() {
  vec3 viewDir = normalize(vViewPos);
  float ndv = clamp(abs(dot(normalize(vNormalView), viewDir)), 0.0, 1.0);
  // Volumetric Fresnel feathering eliminates cone edges from side/3-4 angles while staying crisp from rear chase
  float fresnelEdge = pow(ndv, 1.45);
  float along = clamp(1.0 - vNozzle, 0.0, 1.0);
  float throatNear = smoothstep(0.72, 1.0, vNozzle);
  float volFres = mix(fresnelEdge, 0.45 + 0.55 * fresnelEdge, throatNear);

  // Seamless periodic cylindrical angle coordinates for domain-warped turbulent fBm plasma + axial velocity streaks
  vec2 cyl = vec2(cos(vAngle), sin(vAngle));
  vec2 warpUv = vec2(cyl.x * 1.45 + cyl.y * 0.85, along * 4.8 - uTime * 21.0 + vSeed * 3.7);
  float warp = flFbm(warpUv) - 0.5;
  vec2 flowUv = vec2(cyl.x * 2.1 - cyl.y * 1.3 + warp * 1.40, along * 6.4 - uTime * 29.0 + warp * 1.85 + vSeed * 5.3);
  float turbFbm = flFbm(flowUv);
  float axialStreak = flNoise(vec2(cyl.x * 5.0 + cyl.y * 4.2 + warp * 0.6, along * 2.2 - uTime * 34.0 + vSeed * 4.7));
  float fineLick = flNoise(vec2(cyl.x * 4.2 + cyl.y * 3.1, along * 11.5 - uTime * 44.0 + vSeed * 7.1));

  // Organic combustion pulse (60..110 Hz flicker, out-of-phase between left & right nozzles)
  float pulse = 0.88 + 0.12 * sin(uTime * 72.0 + vSeed * 4.1) * cos(uTime * 109.0 - vSeed * 2.9);

  if (uMachCore > 0.5) {
    // Inner supersonic Mach core (ACES-calibrated peak <= 5.2, zero marshmallow white-out!):
    //   - Deep electric cobalt-violet collar at along = 0..0.28
    //   - 3 razor-distinct pulsing Mach shock-diamond nodes pinched radially, peaking pale cyan-white ONLY at tight apexes
    //   - Troughs between diamonds drop to ~0.15 alpha so standing nodes read cleanly as separate glowing diamonds
    float throatBlue = 1.0 - smoothstep(0.02, 0.28, along);
    float dJitter = sin(uTime * 34.0 + vSeed * 2.1) * 0.24;
    float dWave = 0.5 + 0.5 * cos((along - 0.20) * 22.4399 + dJitter);
    float radialPinch = pow(ndv, 1.90);
    float diamondMask = smoothstep(0.08, 0.16, along) * (1.0 - smoothstep(0.76, 0.94, along));
    float diamondNodes = pow(dWave, 9.0) * diamondMask * radialPinch;
    float diamondHalo = pow(dWave, 3.6) * diamondMask * pow(ndv, 1.15);

    float coreErode = smoothstep(along * 0.82 - 0.08, along * 0.82 + 0.24, turbFbm * 0.72 + fineLick * 0.28 + 0.24);
    float coreTip = (1.0 - smoothstep(0.80, 1.0, along)) * coreErode;

    vec3 colCobalt = vec3(0.35, 0.95, 4.8);
    vec3 colCyanApex = vec3(2.4, 3.6, 5.2);
    vec3 colDownstream = vec3(0.42, 0.78, 3.4);
    vec3 col = mix(colDownstream, colCobalt, throatBlue);
    col = mix(col, colCyanApex, clamp(diamondNodes * 1.15, 0.0, 1.0));

    // Troughs between diamonds drop to 0.15 alpha so the 3 standing shock diamonds read sharply!
    float nodeProfile = clamp(max(throatBlue * 0.88, max(diamondNodes * 1.25, diamondHalo * 0.42)), 0.0, 1.0);
    float troughAlpha = mix(0.15, 0.92, nodeProfile);
    float a = coreTip * troughAlpha * (0.28 + 0.72 * volFres) * uIntensity;
    if (a < 0.008) discard;
    gl_FragColor = vec4(col * pulse, clamp(a, 0.0, 0.94));
  } else {
    // Outer turbulent combustion sheath (starts DOWNSTREAM so orange NEVER washes over electric cobalt-violet collar!):
    //   0.08..0.24: smooth downstream ignition behind cobalt throat
    //   0.18..0.56: amber-gold vec3(3.6, 1.7, 0.18) -> fiery orange vec3(3.2, 0.72, 0.04)
    //   0.54..1.00: deep crimson ragged licking tongues vec3(1.8, 0.14, 0.01)
    float sheathStart = smoothstep(0.08, 0.24, along);
    float midBand = smoothstep(0.18, 0.56, along);
    float tailBand = smoothstep(0.54, 0.94, along);

    vec3 colAmber   = vec3(3.6, 1.7, 0.18);
    vec3 colOrange  = vec3(3.2, 0.72, 0.04);
    vec3 colCrimson = vec3(1.8, 0.14, 0.01);

    vec3 col = mix(colAmber, colOrange, midBand);
    col = mix(col, colCrimson, tailBand);
    float flameRib = 0.74 + 0.34 * turbFbm + 0.22 * axialStreak;
    col *= flameRib * pulse;

    // Ragged licking flame tendrils at the trailing tip via domain-warped fBm + axial velocity streaks
    float noiseField = turbFbm * 0.56 + axialStreak * 0.22 + fineLick * 0.22;
    float tipThreshold = mix(-0.12, 0.70, pow(along, 1.12));
    float wispMask = smoothstep(tipThreshold, tipThreshold + 0.26, noiseField);
    float endCapFade = 1.0 - smoothstep(0.86, 1.0, along);
    float a = sheathStart * wispMask * endCapFade * (0.42 + 0.44 * turbFbm) * (0.22 + 0.78 * volFres) * uIntensity;
    if (a < 0.008) discard;
    gl_FragColor = vec4(col, clamp(a, 0.0, 0.88));
  }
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
  float nearFade = smoothstep(1.2, 2.8, vCamDist);
  if (nearFade < 0.004 || vAlpha < 0.004) discard;
  float across = (vUv.y - 0.5) * 2.0;
  // Gossamer luminous silver-white wingtip vapor core (additive: NEVER dark brown worms!)
  float shear = sin(vUv.x * 16.0 - uTime * 28.0) * (0.06 + 0.16 * vUv.x);
  float cDist = across + shear;
  float core = exp(-cDist * cDist * 6.0);
  float wisp = 0.68 + 0.32 * sin(vUv.x * 34.0 - uTime * 42.0 + across * 3.5);
  float headIn = smoothstep(0.0, 0.08, vUv.x);
  float tailOut = pow(max(0.0, 1.0 - vUv.x), 2.1);
  float a = clamp(core * wisp * headIn * tailOut * vAlpha * nearFade, 0.0, 0.16);
  if (a < 0.003) discard;
  // Luminous misty white-silver additive vapor filament
  vec3 col = vec3(0.45, 0.52, 0.62) * (0.85 + 0.30 * core);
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
uniform sampler2D uNoise;
uniform float uTime;
varying vec2 vUv;
varying vec4 vColor;
varying float vCamDist;
void main() {
  float nearFade = smoothstep(0.65, 1.85, vCamDist);
  if (nearFade < 0.004) discard;
  float yNorm = clamp(vUv.y, 0.0, 1.0);
  if (vColor.a > 1.5) {
    // Burning fuel: a sheet of flame torn into licks by noise that climbs it, solid and yellow at the root,
    // ragged and red at the tip, breaking up as it ages. aInstColor = (heat, seed, age 0..1, 2 + alpha).
    float seed = vColor.g * 17.0;
    float age = vColor.b;
    float t = uTime + seed;
    vec2 p = vec2((vUv.x - 0.5) * 2.0, yNorm);
    vec4 n0 = texture2D(uNoise, vec2(p.x * 0.16 + seed, p.y * 0.34 - t * 0.55));
    p.x += (n0.r - 0.5) * (0.22 + 1.25 * p.y);
    vec4 n1 = texture2D(uNoise, vec2(p.x * 0.30 + seed * 1.7, p.y * 0.66 - t * 1.00) + (n0.gb - 0.5) * 0.34);
    vec4 n2 = texture2D(uNoise, vec2(p.x * 0.70 - seed, p.y * 1.30 - t * 1.75) + (n1.rg - 0.5) * 0.34);
    float wide = mix(0.96, 0.50, p.y * p.y);
    float env = 1.0 - smoothstep(0.30, 1.0, abs(p.x) / wide);
    // Round and frayed below as well: over an engine the root of the flame hangs in the open
    float bx = (vUv.x - 0.5) * 2.0;
    env *= smoothstep(0.0, 0.16, p.y - 0.26 * bx * bx - (n1.r - 0.35) * 0.16);
    float tear = n1.g * 0.58 + n2.r * 0.42;
    float body = env * (1.30 - 0.95 * p.y) - (1.0 - tear) * mix(0.55, 1.25, p.y) - age * age * 0.55;
    float cov = smoothstep(0.0, 0.20, body) * (vColor.a - 2.0) * nearFade * smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
    if (cov < 0.008) discard;
    // Folds inside the flame: thin places are red and sooty, thick ones orange to yellow
    float fold = n2.g * 0.55 + n1.b * 0.45;
    float heat = clamp(body * 0.95 + (fold - 0.5) * 0.85 + (0.55 - p.y) * 0.34, 0.0, 1.0) * vColor.r;
    vec3 col = mix(vec3(0.16, 0.012, 0.002), vec3(1.05, 0.150, 0.008), smoothstep(0.02, 0.28, heat));
    col = mix(col, vec3(1.75, 0.43, 0.026), smoothstep(0.24, 0.58, heat));
    col = mix(col, vec3(2.5, 1.02, 0.13), smoothstep(0.58, 1.0, heat));
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    // Thin red edges mostly add light, the thick root hides what is behind it
    gl_FragColor = vec4(gl_FragColor.rgb * cov, cov * (0.30 + 0.52 * smoothstep(0.10, 0.70, heat)));
    return;
  }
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
  // Premultiplied blend state: zero coverage keeps engine-bay flames purely additive
  gl_FragColor = vec4(gl_FragColor.rgb * a, 0.0);
}`;

/** Build an open, sculpted nozzle-flare exhaust plume geometry (20 radial x 14 axial segments)
 *  with base seated at z = 0, expanding gently past the tailpipe lip and tapering toward z = -length,
 *  plus per-nozzle `aSeed` phase attribute so left/right flames flicker organically out of phase. */
function buildExhaustPlumeGeo(baseR, bulgeR, tipR, length, radialSegs, axialSegs, seedVal) {
  const cols = radialSegs + 1;
  const rows = axialSegs + 1;
  const vCount = cols * rows;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const seeds = new Float32Array(vCount);
  const radii = new Float32Array(rows);
  const zs = new Float32Array(rows);

  for (let iy = 0; iy < rows; iy++) {
    const along = iy / axialSegs; // 0 = nozzle throat, 1 = trailing flame tip
    // Smooth supersonic expansion bell (peaks around along=0.22) tapering cleanly into trailing plasma tip
    const flare = Math.sin(Math.min(1, along / 0.34) * Math.PI * 0.5) * Math.pow(Math.max(0, 1 - along), 0.72);
    const baseTaper = baseR * Math.pow(Math.max(0, 1 - along), 1.15) + tipR * along;
    radii[iy] = baseTaper + (bulgeR - baseR) * flare;
    zs[iy] = -along * length;
  }

  let vi = 0;
  for (let iy = 0; iy < rows; iy++) {
    const along = iy / axialSegs;
    const r = radii[iy];
    const z = zs[iy];
    const prevY = Math.max(0, iy - 1);
    const nextY = Math.min(axialSegs, iy + 1);
    const dr = radii[nextY] - radii[prevY];
    const dz = zs[nextY] - zs[prevY];
    // Outward normal tilt from tangent (dr, dz) -> radial = -dz, axial = dr
    const nRadRaw = -dz;
    const nZRaw = dr;
    const nLen = Math.hypot(nRadRaw, nZRaw) || 1;
    const nRad = nRadRaw / nLen;
    const nZ = nZRaw / nLen;

    for (let ix = 0; ix < cols; ix++) {
      const u = ix / radialSegs;
      const theta = u * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      positions[vi * 3] = r * ct;
      positions[vi * 3 + 1] = r * st;
      positions[vi * 3 + 2] = z;
      normals[vi * 3] = nRad * ct;
      normals[vi * 3 + 1] = nRad * st;
      normals[vi * 3 + 2] = nZ;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = along;
      seeds[vi] = seedVal;
      vi++;
    }
  }

  const indices = new Uint16Array(radialSegs * axialSegs * 6);
  let idx = 0;
  for (let iy = 0; iy < axialSegs; iy++) {
    for (let ix = 0; ix < radialSegs; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = (iy + 1) * cols + ix;
      const d = c + 1;
      indices[idx++] = a;
      indices[idx++] = c;
      indices[idx++] = b;
      indices[idx++] = b;
      indices[idx++] = c;
      indices[idx++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

const _roadSpot = new THREE.Vector3(), _roadTurn = new THREE.Quaternion();

export class RaceEffects {
  constructor(scene) {
    this.scene = scene;
    this.backfireGlow = 0;
    this.exhaustFlamePulse = 0;
    this._exhaustHint = { u: 0.5, v: 0.5, depth: 6.0, viewDist: 6.0, heat: 0, visible: false };
    this._exhaustProj = new THREE.Vector3();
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
              float ribSlope = cos(vSkidUv.x * 37.6991) * 0.22 + cos(vSkidUv.x * 75.3982) * 0.08;
              float chatterSlope = cos(vSkidUv.y * 26.0 + vSkidUv.x * 6.2831853) * 0.09;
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
                float wetDamp = mix(1.0, 0.45, clamp(uSkidWetness, 0.0, 1.0));
                normal = normalize(normal + (tDir * ribSlope + bDir * chatterSlope) * (skidRibAA * wetDamp));
              }
            }
          }`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.76, 0.58, clamp(uSkidWetness, 0.0, 1.0));`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          {
            vec3 skidV = normalize(vViewPosition);
            float skidFres = pow(1.0 - clamp(abs(dot(normal, skidV)), 0.0, 1.0), 3.6);
            float skidWet = clamp(uSkidWetness, 0.0, 1.0);
            float skidSheen = 0.018 * (1.0 - 0.88 * skidWet) * skidFres;
            reflectedLight.indirectSpecular += mix(vec3(0.22, 0.24, 0.28), uSkyHorizonColor, 0.25) * skidSheen;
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
    this._prevSmokePatch = [
      new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
    ];
    this._hasPrevSmokePatch = [false, false, false, false];
    this._smokeSegStart = new THREE.Vector3();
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
        uCloudRun: WORLD_ATMO.uCloudRun,
        uAtmoGroundY: WORLD_ATMO.uAtmoGroundY,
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
        uFirePos: { value: new THREE.Vector3(0, -999, 0) },
        uFireInt: { value: 0.0 },
      },
      vertexShader: PUFF_VERT,
      fragmentShader: PUFF_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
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
      wind: 1,
      rise: 0.12, // share of its life in which it appears
    }));
    this._trailLeft = new Float32Array(4); // way since the last puff of each wheel
    this._trailCount = new Uint32Array(4);
    this._brakeGlow = new Float32Array(4); // what the eye sees of the discs, slower than _brakeHeat
    this._smokeCursor = 0;
    this._smokeSpan = new ParticleSpan(MAX_SMOKE);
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
      forceSinglePass: true,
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
        uNoise: { value: fxNoiseTexture() },
        uTime: { value: 0.0 },
      },
      vertexShader: FIRE_VERT,
      fragmentShader: FIRE_FRAG,
      transparent: true,
      blending: THREE.CustomBlending, // premultiplied: additive glow plus optional coverage (world fires)
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    });
    this._fireMesh = new THREE.InstancedMesh(fireGeo, this._fireMat, MAX_FIRE);
    this._fireMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._fireMesh.frustumCulled = false;
    this._fireMesh.renderOrder = 5.9; // under the smoke, so the plume closes over the flame tips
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
      world: false,
      tall: 1,
      lean: 0,
    }));
    this._fireCursor = 0;
    this._fireSpan = new ParticleSpan(MAX_FIRE);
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
    const scuffAtmoOpts = { cloudShadows: true, dualCascade: true, aerialPerspective: true };
    const scuffAtmoKey = atmoCacheKey(scuffAtmoOpts);
    scuffMat.customProgramCacheKey = () => scuffAtmoKey;
    scuffMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere(shader, scuffAtmoOpts);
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
    this._gougeStrength = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TURF_GOUGES).fill(1), 1).setUsage(THREE.DynamicDrawUsage);
    gougeGeo.setAttribute("aStrength", this._gougeStrength);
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
    gougeMat.customProgramCacheKey = () => "ApexTurfGouge2026_v2";
    gougeMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGougeWetness = WORLD_ATMO.uWetness;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aStrength;\nvarying float vStrength;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvStrength = aStrength;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uGougeWetness;\nvarying float vStrength;")
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          diffuseColor.a *= vStrength;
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

    // --------------------------------------------------------- 2d2. Ground stains: scorch, spilt fluid, extinguisher powder, scratches
    const stainGeo = new THREE.PlaneGeometry(2, 2);
    stainGeo.rotateX(-Math.PI / 2);
    this._stainArr = new Float32Array(MAX_STAINS * 4); // kind, seed, spread 0..1, alpha
    this._stainAttr = new THREE.InstancedBufferAttribute(this._stainArr, 4).setUsage(THREE.DynamicDrawUsage);
    stainGeo.setAttribute("aStain", this._stainAttr);
    this._stainColArr = new Float32Array(MAX_STAINS * 4); // colour, gloss (fluid) or glow (scorch)
    this._stainColAttr = new THREE.InstancedBufferAttribute(this._stainColArr, 4).setUsage(THREE.DynamicDrawUsage);
    stainGeo.setAttribute("aStainCol", this._stainColAttr);
    const stainMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.95, metalness: 0.0, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -6,
    });
    stainMat.customProgramCacheKey = () => "ApexGroundStain2026_v3";
    stainMat.onBeforeCompile = (shader) => {
      shader.uniforms.uStainNoise = { value: fxNoiseTexture() };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec4 aStain;
          attribute vec4 aStainCol;
          varying vec2 vStainUv;
          varying vec4 vStain;
          varying vec4 vStainCol;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vStainUv = position.xz;
          vStain = aStain;
          vStainCol = aStainCol;`)
        .replace("#include <project_vertex>", `#include <project_vertex>
          {
            // The quad is flat and the ground is not: judge depth from a hand's breadth nearer to the camera
            float nearer = 0.05 + 0.05 * min(2.4, length(instanceMatrix[0].xyz));
            vec4 q = projectionMatrix * vec4(mvPosition.xyz * (1.0 - nearer / max(0.5, length(mvPosition.xyz))), 1.0);
            gl_Position.z = q.z / q.w * gl_Position.w;
          }`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          uniform sampler2D uStainNoise;
          varying vec2 vStainUv;
          varying vec4 vStain;
          varying vec4 vStainCol;
          float stainGloss = 0.0;
          vec3 stainGlow = vec3(0.0);`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          {
            vec2 sp = vStainUv;
            vec4 sA = texture2D(uStainNoise, sp * 0.23 + vStain.y * vec2(3.7, 7.1));
            vec4 sB = texture2D(uStainNoise, sp * 0.71 + vStain.y * vec2(9.3, 1.7));
            float sr = length(sp) / max(0.05, vStain.z);
            float cov = 0.0;
            vec3 sCol = vStainCol.rgb;
            if (vStain.x < 0.5) {
              // Burnt ground: soot fading out in tongues, grey ash where it burned hottest
              float e = sr + (sA.r - 0.5) * 0.52 + (sB.g - 0.5) * 0.28;
              cov = (1.0 - smoothstep(0.40, 0.98, e)) * (0.70 + 0.30 * sB.r);
              float ash = smoothstep(0.62, 0.90, sB.g) * (1.0 - smoothstep(0.05, 0.50, sr));
              sCol = mix(sCol, vec3(0.13, 0.125, 0.12), ash * 0.55);
              float coal = smoothstep(0.86, 0.99, sB.b * 0.6 + sA.b * 0.4) * (1.0 - smoothstep(0.15, 0.55, sr));
              stainGlow = vec3(1.5, 0.20, 0.012) * (coal * vStainCol.a);
            } else if (vStain.x < 1.5) {
              // Oil or coolant: one connected pool with lobes, a firm edge and a thin film at the rim
              float e = sr + (sA.r - 0.5) * 0.95 + (sA.g - 0.5) * 0.45;
              cov = 1.0 - smoothstep(0.60, 0.70, e);
              float deep = 1.0 - smoothstep(0.20, 0.62, e);
              cov *= 0.55 + 0.45 * deep;
              stainGloss = vStainCol.a * (0.45 + 0.55 * deep);
            } else if (vStain.x < 2.5) {
              // Settled extinguisher powder: patchy, thickest in the middle
              float e = sr + (sA.r - 0.5) * 0.85;
              cov = (1.0 - smoothstep(0.05, 0.95, e)) * (0.10 + 0.90 * smoothstep(0.34, 0.70, sB.r * 0.6 + sA.g * 0.4));
            } else {
              // Scratches along the direction of travel
              float s1 = texture2D(uStainNoise, vec2(sp.x * 0.42 + vStain.y * 5.3, sp.y * 0.035 + vStain.y)).a;
              float s2 = texture2D(uStainNoise, vec2(sp.x * 0.90 + vStain.y * 2.9, sp.y * 0.060 - vStain.y)).a;
              cov = smoothstep(0.52, 0.74, s1 * 0.6 + s2 * 0.4) * (1.0 - sp.x * sp.x * sp.x * sp.x) * (1.0 - smoothstep(0.62, 1.0, abs(sp.y)));
              cov *= 0.65 + 0.35 * sB.r;
            }
            diffuseColor.rgb = sCol;
            diffuseColor.a = cov * vStain.w;
            if (diffuseColor.a < 0.004) discard;
          }`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.10, stainGloss);`)
        // The sky map knows nothing of the car standing over the pool: full reflections would make it glow like water
        .replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>
          radiance *= mix(1.0, 0.42, min(1.0, stainGloss * 1.6));`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          totalEmissiveRadiance += stainGlow;`);
      applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true });
    };
    this._stainMesh = new THREE.InstancedMesh(stainGeo, stainMat, MAX_STAINS);
    this._stainMesh.name = "Ground stains";
    this._stainMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._stainMesh.frustumCulled = false;
    this._stainMesh.castShadow = false;
    this._stainMesh.receiveShadow = true;
    this._stainMesh.userData.skipShadowCast = true;
    this._stainMesh.renderOrder = 4.5;
    this._stainPool = Array.from({ length: MAX_STAINS }, () => ({
      active: false, moving: false, kind: 0, seed: 0,
      pos: new THREE.Vector3(), rx: 1, rz: 1, yaw: 0,
      spread: 1, spreadTo: 1, spreadRate: 0, alpha: 0, alphaTo: 1, alphaRate: 1, glow: 0, glowDecay: 0,
    }));
    this._stainCursor = 0;
    this._stainCount = 0;
    this._stainDirty = false;
    scene.add(this._stainMesh);

    // Set by the destruction manager once the circuit is known (setWorld)
    this._ground = null;
    this._roadEdge = null;
    this._land = LAND.alpine;
    // A steady breeze, the way the cloud shadows drift, with slow gusts
    this._wind = new THREE.Vector3(-1.5, 0, 0.57);
    this._windTime = 0;
    this._wetness = 0;
    this._powderAcc = 0;
    this._dripAcc = 0;
    this._engineFireAge = 0;
    this._fluidStain = [-1, -1]; // the last pool of oil and of coolant, fed while the car stands over it
    this._fluidPos = [new THREE.Vector3(), new THREE.Vector3()];
    this._poolAcc = 0;
    this._dripsLeft = 0;
    this._dripPos = new THREE.Vector3();
    this._scrapeMark = new THREE.Vector3();
    this._coolantLost = [0, 0]; // left, right: a holed radiator is empty after about 40 s
    this._engineKnock = 0; // 0..1 how far an extinguisher has knocked the engine fire down
    this._scorchPos = new THREE.Vector3(0, -999, 0);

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
    this._visorShrapnelSpan = new ParticleSpan(MAX_VISOR_SHRAPNEL);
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
    this._sparkMetaArr = new Float32Array(MAX_SPARKS * 4);
    this._sparkMetaAttr = new THREE.InstancedBufferAttribute(this._sparkMetaArr, 4);
    this._sparkMetaAttr.setUsage(THREE.DynamicDrawUsage);
    sparkGeo.setAttribute("aInstSpark", this._sparkMetaAttr);

    const sparkMat = new THREE.ShaderMaterial({
      uniforms: {
        uInvViewport: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
        uTime: { value: 0.0 },
      },
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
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
      r0: 8.5, g0: 6.8, b0: 3.4,
      r1: 3.4, g1: 0.45, b1: 0.05,
      bounced: false,
      isChild: false,
      isTitanium: 1.0,
      widthScale: 1.0,
      wakeScale: 1.0,
      seed: 0.0,
    }));
    this._sparkCursor = 0;
    this._sparkSpan = new ParticleSpan(MAX_SPARKS);
    scene.add(this._sparkMesh);

    // Pre-allocated ground-hugging additive underbody spark bounce decal beneath rear titanium plank (zero allocs)
    const sparkBounceGeo = new THREE.PlaneGeometry(1.95, 2.75);
    sparkBounceGeo.rotateX(-Math.PI / 2);
    const sparkBounceMat = new THREE.MeshBasicMaterial({
      map: sparkBounceGlowTexture(),
      color: 0xffffff,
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

    this._flameOuterMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Vector3(3.2, 0.72, 0.04) },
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
      side: THREE.FrontSide,
    });

    this._flameInnerMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Vector3(0.35, 0.95, 4.8) },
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
      side: THREE.FrontSide,
    });

    // One plume, for the one tailpipe on the middle line
    this._flameNozzles = [0].map((nx, idx) => {
      const seedVal = idx === 0 ? 0.0 : 2.37;
      const outerGeo = buildExhaustPlumeGeo(0.044, 0.053, 0.005, 0.64, 20, 18, seedVal);
      const innerGeo = buildExhaustPlumeGeo(0.030, 0.033, 0.004, 0.49, 20, 18, seedVal + 0.55);
      const nozzle = new THREE.Group();
      nozzle.position.set(nx, 0, 0);
      const outer = new THREE.Mesh(outerGeo, this._flameOuterMat);
      const inner = new THREE.Mesh(innerGeo, this._flameInnerMat);
      nozzle.add(outer, inner);
      this._flameGroup.add(nozzle);
      return nozzle;
    });
    this._nozzleLenBias = [1.0, 1.0];
    this._nozzleYaw = [0, 0];
    this._nozzlePitch = [0, 0];
    this._flameOuter = this._flameNozzles[0].children[0];
    this._flameInner = this._flameNozzles[0].children[1];
    this._flameGroup.traverse((o) => o.layers.enable(REFLECT_CAR_LAYER));
    scene.add(this._flameGroup);

    // Subtle warm backfire flicker on rear diffuser & tarmac without washing out brake rotor glow
    this._flameLight = new THREE.PointLight(0xff8428, 0, 2.3, 1.5);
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

    // Pooled world-space fires (flames + smoke column + embers) — max 3 concurrent, zero GC per frame
    this._worldFires = Array.from({ length: MAX_WORLD_FIRES }, () => ({
      id: 0,
      active: false,
      smoldering: false,
      pos: new THREE.Vector3(),
      intensity: 0,
      strength: 1,
      level: 0,
      radius: 0,
      age: 0,
      duration: 0,
      smolder: 0,
      flameAcc: 0,
      smokeAcc: 0,
      emberAcc: 0,
      stain: -1,
      driftX: 0,
      nx: 0,
      nz: 0,
      driftZ: 0,
    }));
    this._worldFireSeq = 0;
    this._worldFireLightPos = new THREE.Vector3();
    this._worldFireLightLevel = 0;
    this._wfPos = new THREE.Vector3();
    this._wfVel = new THREE.Vector3();
    this._sprayBudget = 24;
    this._sprayDir = new THREE.Vector3();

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
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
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
    const pebbleAtmoOpts = { cloudShadows: true, dualCascade: true, aerialPerspective: true };
    const pebbleAtmoKey = atmoCacheKey(pebbleAtmoOpts);
    pebbleMat.customProgramCacheKey = () => pebbleAtmoKey;
    pebbleMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere(shader, pebbleAtmoOpts);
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
    this._pebbleSpan = new ParticleSpan(MAX_PEBBLES);
    scene.add(this._pebbleMesh);

    // --------------------------------------------------------- 5. GPU-Wrapped Physically Lit 3D Atmospheric Rain Streaks
    const rainGeo = new THREE.PlaneGeometry(0.0095, 0.88);
    const rainRng = makeRng(0x2026cafe);
    const rainSeedArr = new Float32Array(MAX_RAIN * 4);
    const rainMetaArr = new Float32Array(MAX_RAIN * 4);
    for (let i = 0; i < MAX_RAIN; i++) {
      const o = i * 4;
      rainSeedArr[o] = (rainRng() - 0.5) * RAIN_SPAN_X;
      rainSeedArr[o + 1] = (rainRng() - 0.5) * RAIN_SPAN_Y;
      rainSeedArr[o + 2] = (rainRng() - 0.5) * RAIN_SPAN_Z;
      const drop = rainRng(); // size: many small ones, few big ones
      rainSeedArr[o + 3] = 7.0 + drop * drop * 5.5;
      rainMetaArr[o] = 0.55 + rainRng() * 0.95; // how long the shutter saw it
      rainMetaArr[o + 1] = 1.8 + (rainRng() - 0.5) * 2.2;
      rainMetaArr[o + 2] = 0.9 + (rainRng() - 0.5) * 2.2;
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
        uRainTurn: { value: new THREE.Vector3() },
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
      forceSinglePass: true,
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
      forceSinglePass: true,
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
    this._vortexP0 = new THREE.Vector3();
    this._vortexP1 = new THREE.Vector3();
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
    this._lastCarVel = new THREE.Vector3();
    this._scuffTan = new THREE.Vector3();
    this._scuffBit = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._gougePos = new THREE.Vector3();
    this._gougeDir = new THREE.Vector3();
    this._gougeRight = new THREE.Vector3();
    this._stainN = new THREE.Vector3();
    this._stainX = new THREE.Vector3();
    this._stainZ = new THREE.Vector3();
    this._fxPos = new THREE.Vector3();
    this._fxVel = new THREE.Vector3();
    this._visorLocalPos = new THREE.Vector3();
    this._prewarmM4 = new THREE.Matrix4().makeScale(0.025, 0.025, 0.025);
    this._prewarmM4.setPosition(4, 1.2, 0);

    this._emitAcc = [0, 0, 0, 0];
    this._pebbleAcc = [0, 0, 0, 0];
    this._marbleAcc = [0, 0, 0, 0];
    this._brakeDustAcc = [0, 0, 0, 0];
    this._prevBrake = 0;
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
    this._tireMarbles = [0, 0, 0, 0];
    this._prevComp = [0, 0, 0, 0];
    this._kerbSparkCd = 0;
    this._prevGear = -1;
    this._prevThrottle = 0;
    this._popCooldown = 0;
    this._rainTime = 0;
    this._flight = new CameraFlight(this._rainMat.uniforms.uRainRake.value, this._rainMat.uniforms.uRainTurn.value);
    this._fxTime = 0;
    this._prevCamPos = new THREE.Vector3();
    this._camVel = new THREE.Vector3();
    this._streakVel = new THREE.Vector3();
    this._hasPrevCam = false;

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
      this._hasPrevSmokePatch[i] = false;
      this._hasLastGouge[i] = false;
      this._skidV[i] = 0;
      this._emitAcc[i] = 0;
      this._pebbleAcc[i] = 0;
      this._marbleAcc[i] = 0;
      this._brakeHeat[i] = this._brakeGlow[i] = 0;
      this._trailLeft[i] = 0;
      this._tireDirt[i] = 0;
      this._tireMarbles[i] = 0;
      this._prevComp[i] = 0;
      this._brakeDustAcc[i] = 0;
    }
    this._prevBrake = 0;
    this._nozzleLenBias[0] = this._nozzleLenBias[1] = 1.0;
    this._nozzleYaw[0] = this._nozzleYaw[1] = 0;
    this._nozzlePitch[0] = this._nozzlePitch[1] = 0;
    this._diffuserAcc = 0;
    this._vortexSampleAcc = 0;
    this._vortexPuffAcc = 0;
    this._radSteamAcc = 0;
    this._radSteamAccL = 0;
    this._radSteamAccR = 0;
    this._engSmokeAcc = 0;
    this._engFireAcc = 0;
    this._hasPrevCam = false;
    this._camVel.set(0, 0, 0);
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
    if (this._worldFires) {
      for (let i = 0; i < this._worldFires.length; i++) {
        const wf = this._worldFires[i];
        wf.active = false;
        wf.smoldering = false;
        wf.level = 0;
        wf.id = 0;
        wf.stain = -1;
      }
      this._worldFireLightLevel = 0;
      this._sprayBudget = 24;
    }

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
    this._smokeSpan.reset();
    this._sparkSpan.reset();
    this._pebbleSpan.reset();
    this._fireSpan.reset();
    this._visorShrapnelSpan.reset();
    this._smokeCursor = this._sparkCursor = this._pebbleCursor = this._fireCursor = this._visorShrapnelCursor = 0;
    this._smokeMesh.count = this._sparkMesh.count = this._pebbleMesh.count = this._fireMesh.count = this._visorShrapnelMesh.count = 0;
    this._smokeMesh.visible = this._sparkMesh.visible = this._pebbleMesh.visible = this._fireMesh.visible = this._visorShrapnelMesh.visible = false;
    this._wallScuffCursor = this._wallScuffCount = 0;
    this._wallScuffMesh.count = 0;
    this._wallScuffMesh.visible = false;
    this._turfGougeCursor = this._turfGougeCount = 0;
    this._turfGougeMesh.count = 0;
    this._turfGougeMesh.visible = false;
    for (const stain of this._stainPool) stain.active = stain.moving = false;
    this._stainCursor = this._stainCount = 0;
    this._stainMesh.count = 0;
    this._stainMesh.visible = false;
    this._stainDirty = false;
    this._powderAcc = this._dripAcc = this._engineFireAge = 0;
    this._fluidStain[0] = this._fluidStain[1] = -1;
    this._coolantLost[0] = this._coolantLost[1] = 0;
    this._poolAcc = this._engineKnock = 0;
    this._dripsLeft = 60;
    this._scorchPos.set(0, -999, 0);
    this._puffMat.uniforms.uFireInt.value = 0;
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
    this._sparkMetaAttr.clearUpdateRanges();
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
      this._sparkColArr[0] = 8.5; this._sparkColArr[1] = 6.8; this._sparkColArr[2] = 3.4; this._sparkColArr[3] = 0.05;
      this._sparkColAttr.needsUpdate = true;
      this._sparkGroundArr[0] = ay - 0.15;
      this._sparkGroundAttr.needsUpdate = true;
      this._sparkMetaArr[0] = 0.15; this._sparkMetaArr[1] = 0.35; this._sparkMetaArr[2] = 1.0; this._sparkMetaArr[3] = 1.0;
      this._sparkMetaAttr.needsUpdate = true;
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

      // Ground stain instance 0
      this._stainMesh.setMatrixAt(0, m);
      this._stainMesh.instanceMatrix.needsUpdate = true;
      this._stainArr.set([STAIN_FLUID, 0.3, 1, 0.1]);
      this._stainColArr.set([0.02, 0.02, 0.02, 0.5]);
      this._stainAttr.needsUpdate = this._stainColAttr.needsUpdate = true;
      this._stainMesh.count = 1;
      this._stainMesh.visible = true;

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

  // Use the same bounded pools for confirmed rival contact and local VFX.
  rivalSkid(from, right, to, nextRight, u, v, alpha) {
    this._writeSkidQuad(from, right, to, nextRight, u, v, .006, .007, .009, alpha);
  }

  rivalSmoke(point, velocity, opacity) {
    this._spawnPos.copy(point);
    this._spawnPos.y += .09;
    this._spawnVel.fromArray(velocity).multiplyScalar(.10);
    this._spawnVel.y += 1.25;
    this._spawnSmoke(this._spawnPos, this._spawnVel, .16, 1.13, .64, 0xd8e0ea, .32 * opacity, 2.6, .48, 1.15);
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

  _spawnSmoke(pos, vel, size0, size1, life, hexColor, peakAlpha = 0.52, drag = 2.0, vyAccel = 0.35, aspect = 1.0, groundY = null) {
    const p = this._smokePool[this._smokeCursor];
    this._smokeSpan.add(this._smokeCursor);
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
    // Where the ground really is: the shader fades the puff out there
    p.groundY = groundY !== null && Number.isFinite(groundY) ? groundY : this._groundAt(pos.x, pos.z, pos.y - Math.max(0.08, size0 * 0.42));
    p.curlPhase = Math.random() * Math.PI * 2;
    p.rise = 0.12;
    p.wind = aspect > 1.2 ? 0 : 1; // spray streaks keep to the car's own wake
    this._cScratch.setHex(hexColor);
    p.r = this._cScratch.r;
    p.g = this._cScratch.g;
    p.b = this._cScratch.b;
    return p;
  }

  _spawnSpark(
    pos,
    vel,
    life,
    groundY,
    r0, g0, b0,
    r1, g1, b1,
    gravity = 19.5,
    bounced = false,
    isTitanium = 1.0,
    isChild = false,
    widthScale = 1.0,
    wakeScale = 1.0,
  ) {
    const p = this._sparkPool[this._sparkCursor];
    this._sparkSpan.add(this._sparkCursor);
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
    p.isChild = isChild;
    p.isTitanium = isTitanium;
    p.widthScale = widthScale;
    p.wakeScale = wakeScale;
    p.seed = Math.random();
  }

  _spawnFire(pos, vel, size0, size1, life, peakAlpha = 0.85, r = 5.0, g = 2.1, b = 0.25) {
    const f = this._firePool[this._fireCursor];
    this._fireSpan.add(this._fireCursor);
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
    f.world = false;
    return f;
  }

  /**
   * One sheet of flame standing on `pos` (see the vColor.a > 1.5 branch in FIRE_FRAG), `w` wide and `h` high,
   * growing to `h * grow` as it burns out.
   */
  _spawnFlame(pos, vel, w, h, grow, life, peakAlpha, heat) {
    const f = this._spawnFire(pos, vel, h, h * grow, life, peakAlpha, heat, Math.random(), 0);
    f.world = true;
    f.aspect = w / h;
    f.rot = (Math.random() - 0.5) * 0.22;
    f.spin = (Math.random() - 0.5) * 0.35;
  }

  /** Where the road runs in the car's own axes (height, slope to the left, slope to the front): the motion blur parts them there. */
  _feelRoad(car, wheels) {
    if (!(wheels?.length >= 4)) return;
    const road = (car.userData.roadUnder ??= new THREE.Vector3(-0.27, 0, -0.02)), back = _roadTurn.copy(car.quaternion).invert();
    let y = 0, xy = 0, xx = 0, zy = 0, zz = 0;
    for (let i = 0; i < 4; i++) {
      const p = wheels[i]?.pos;
      if (!p || !Number.isFinite(p[1])) return;
      const w = _roadSpot.set(p[0] - car.position.x, p[1] - car.position.y, p[2] - car.position.z).applyQuaternion(back);
      w.y -= i < 2 ? WHEEL_RADIUS : WHEEL_RADIUS - 0.055; // the rear tyres stand squashed on the road
      y += w.y * 0.25;
      xy += w.x * w.y; xx += w.x * w.x;
      zy += w.z * w.y; zz += w.z * w.z;
    }
    if (y < -0.6 || y > 0) return; // a wheel has gone
    road.set(y, xx > 0.5 ? THREE.MathUtils.clamp(xy / xx, -0.1, 0.1) : 0, zz > 1 ? THREE.MathUtils.clamp(zy / zz, -0.1, 0.1) : 0);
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

  /**
   * Tell the effects where they are: `ground(x, z)` is the terrain height, `roadEdge(x, z)` the distance outside
   * the asphalt (negative on it), `biome` sets the colour of dust and soil.
   */
  setWorld({ ground = null, roadEdge = null, biome = "alpine" } = {}) {
    this._ground = ground;
    this._roadEdge = roadEdge;
    this._land = LAND[biome] ?? LAND.alpine;
  }

  /** Current wind in m/s (live vector, do not change it). */
  getWind() {
    return this._wind;
  }

  _groundAt(x, z, fallback) {
    const y = this._ground ? this._ground(x, z) : NaN;
    return Number.isFinite(y) && Math.abs(y - fallback) < 6 ? y : fallback;
  }

  /** True where the ground is soil or grass rather than asphalt; `fallback` when the circuit is unknown. */
  _isSoft(x, z, fallback = false) {
    return this._roadEdge ? this._roadEdge(x, z) > 0.15 : fallback;
  }

  /**
   * Lay a mark on the ground. rx and rz are its half sizes across and along `yaw`; it appears over `inSec` and
   * grows from `spread0` to its full size over `growSec`. Returns the slot, or -1.
   */
  _addStain(kind, x, y, z, rx, rz, yaw, alpha, r, g, b, extra = 0, spread0 = 1, growSec = 0, inSec = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1;
    const i = this._stainCursor;
    this._stainCursor = (i + 1) % MAX_STAINS;
    this._stainCount = Math.min(MAX_STAINS, this._stainCount + 1);
    const s = this._stainPool[i];
    s.active = s.moving = true;
    s.kind = kind;
    s.seed = Math.random();
    s.pos.set(x, this._groundAt(x, z, y), z);
    s.rx = rx; s.rz = rz; s.yaw = yaw;
    s.spread = growSec > 0 ? spread0 : 1;
    s.spreadTo = 1;
    s.spreadRate = growSec > 0 ? (1 - spread0) / growSec : 0;
    s.alpha = inSec > 0 ? 0 : alpha;
    s.alphaTo = alpha;
    s.alphaRate = inSec > 0 ? alpha / inSec : 0;
    s.glow = extra;
    s.glowDecay = 0;
    const o = i * 4;
    this._stainColArr[o] = r;
    this._stainColArr[o + 1] = g;
    this._stainColArr[o + 2] = b;
    this._stainColArr[o + 3] = extra;
    this._stainColAttr.needsUpdate = true;
    this._writeStain(i);
    // Lay the quad on the slope under it
    const e = Math.max(0.25, Math.min(rx, rz) * 0.6);
    const n = this._stainN.set(
      this._groundAt(x - e, z, s.pos.y) - this._groundAt(x + e, z, s.pos.y), 2 * e,
      this._groundAt(x, z - e, s.pos.y) - this._groundAt(x, z + e, s.pos.y),
    ).normalize();
    const zA = this._stainZ.set(Math.sin(yaw), 0, Math.cos(yaw));
    zA.addScaledVector(n, -zA.dot(n)).normalize();
    this._stainX.crossVectors(n, zA);
    this._m4.makeBasis(this._stainX, n, zA);
    this._m4.scale(this._s.set(rx, 1, rz));
    const proud = 0.014 + (i & 7) * 0.0012 + kind * 0.003;
    this._m4.setPosition(this._fxPos.copy(s.pos).addScaledVector(n, proud));
    this._stainMesh.setMatrixAt(i, this._m4);
    this._stainMesh.instanceMatrix.needsUpdate = true;
    this._stainMesh.count = this._stainCount;
    this._stainMesh.visible = true;
    return i;
  }

  _writeStain(i) {
    const s = this._stainPool[i], o = i * 4;
    this._stainArr[o] = s.kind;
    this._stainArr[o + 1] = s.seed;
    this._stainArr[o + 2] = s.spread;
    this._stainArr[o + 3] = s.alpha;
    this._stainAttr.needsUpdate = true;
    if (this._stainColArr[o + 3] !== s.glow) {
      this._stainColArr[o + 3] = s.glow;
      this._stainColAttr.needsUpdate = true;
    }
  }

  _updateStains(dt) {
    if (!this._stainCount || dt <= 0) return;
    for (let i = 0; i < this._stainCount; i++) {
      const s = this._stainPool[i];
      if (!s.moving) continue;
      if (s.spread < s.spreadTo) s.spread = Math.min(s.spreadTo, s.spread + s.spreadRate * dt);
      if (s.alphaRate) s.alpha = Math.min(s.alphaTo, s.alpha + s.alphaRate * dt);
      if (s.glowDecay > 0) s.glow = Math.max(0, s.glow - s.glowDecay * dt);
      s.moving = s.spread < s.spreadTo || (s.alphaRate > 0 && s.alpha < s.alphaTo) || (s.glowDecay > 0 && s.glow > 0);
      this._writeStain(i);
    }
  }

  /**
   * Cooking smoke from a grill: a thin blue-grey wisp that drifts downwind. Call it at the rate the smoke should
   * have (4 to 8 times a second); `strength` 0..1 is how much is on the fire, `burst` > 0 adds a puff of fat smoke
   * (lid lifted, something turned over).
   */
  emitGrillSmoke(pos, strength = 0.5, burst = 0) {
    const p = this._readPos(pos, this._fxPos);
    if (!p) return 0;
    const s = Math.max(0.05, Math.min(1.5, Number.isFinite(strength) ? strength : 0.5));
    const n = 1 + Math.min(7, Math.round(Math.max(0, Number(burst) || 0) * 6));
    const gy = p.y - 1.0;
    for (let k = 0; k < n; k++) {
      this._spawnPos.set(p.x + (Math.random() - 0.5) * 0.34, p.y + Math.random() * 0.06, p.z + (Math.random() - 0.5) * 0.30);
      this._spawnVel.set((Math.random() - 0.5) * 0.35, 0.55 + Math.random() * 0.45 + (k ? 0.5 : 0), (Math.random() - 0.5) * 0.35);
      this._spawnSmoke(
        this._spawnPos, this._spawnVel,
        0.10 + Math.random() * 0.06, (0.9 + 0.8 * Math.random()) * (0.75 + 0.45 * s), 2.2 + Math.random() * 1.6,
        Math.random() > 0.5 ? 0xaab4c0 : 0xc2c8ce, (0.10 + 0.14 * s) * (k ? 1.5 : 1), 0.9, 0.22, 1.0, gy,
      );
    }
    return n;
  }

  /** A dead engine: the thick pale trail of burning oil behind a car that rolls out. `amount` 0..1; call it every 0.05 s or so. */
  emitEngineSmoke(pos, amount = 1) {
    const p = this._readPos(pos, this._fxPos);
    if (!p) return;
    const a = Math.max(0, Math.min(1, amount));
    this._spawnPos.set(p.x + (Math.random() - 0.5) * 0.3, p.y, p.z + (Math.random() - 0.5) * 0.3);
    this._spawnVel.set((Math.random() - 0.5) * 0.8, 0.5 + Math.random() * 0.6, (Math.random() - 0.5) * 0.8);
    this._spawnSmoke(this._spawnPos, this._spawnVel, 0.35 + 0.25 * a, 1.4 + (1.6 + Math.random()) * a, 1.6 + 1.4 * a + Math.random() * 0.6,
      Math.random() > 0.4 ? 0xd3d8de : 0xaeb5bd, 0.18 + 0.3 * a, 1.1, 0.3, 1.0, p.y - 0.6);
  }

  /** Glowing coals or embers knocked out of a fire: they arc with `vel`, cool and go out. */
  emitEmbers(pos, vel = null, count = 12) {
    const p = this._readPos(pos, this._fxPos);
    if (!p) return 0;
    const v = this._readPos(vel, this._fxVel) ?? this._fxVel.set(0, 0, 0);
    const gy = this._groundAt(p.x, p.z, p.y - 1);
    const n = Math.max(0, Math.min(40, Math.round(count)));
    for (let k = 0; k < n; k++) {
      this._spawnPos.set(p.x + (Math.random() - 0.5) * 0.3, p.y, p.z + (Math.random() - 0.5) * 0.3);
      const keep = 0.2 + Math.random() * 0.5;
      this._spawnVel.set(v.x * keep + (Math.random() - 0.5) * 5, 1 + Math.random() * 3.5, v.z * keep + (Math.random() - 0.5) * 5);
      this._spawnSpark(this._spawnPos, this._spawnVel, 0.6 + Math.random() * 1.2, gy, 5.6, 1.9, 0.24, 2.2, 0.3, 0.03, 9.5, false, 0.3, true, 0.7);
    }
    return n;
  }

  /**
   * Dry earth thrown up by something heavy sliding, landing or pulling away on soft ground. It keeps some of
   * `vel`, spreads, drifts with the wind and thins out. `amount` 0..2. Nothing rises from wet ground or asphalt.
   */
  emitDustCloud(pos, vel = null, amount = 0.6) {
    const p = this._readPos(pos, this._fxPos);
    if (!p) return 0;
    const a = Math.max(0, Math.min(2, Number.isFinite(amount) ? amount : 0.6)) * (1 - 0.82 * Math.min(1, this._wetness * 1.6));
    if (a < 0.04) return 0;
    const v = this._readPos(vel, this._fxVel) ?? this._fxVel.set(0, 0, 0);
    const spd = Math.hypot(v.x, v.z);
    const keep = Math.min(0.34, 5 / Math.max(5, spd));
    const gy = this._groundAt(p.x, p.z, p.y);
    const n = Math.max(1, Math.min(16, Math.round(2 + 8 * a)));
    const dust = this._land.dust;
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2, out = Math.random();
      this._spawnPos.set(
        p.x + Math.cos(ang) * out * (0.4 + 0.6 * a), gy + 0.10 + Math.random() * 0.30, p.z + Math.sin(ang) * out * (0.4 + 0.6 * a),
      );
      this._spawnVel.set(
        v.x * keep + Math.cos(ang) * (0.8 + 2.2 * a * Math.random()),
        0.5 + Math.random() * (0.8 + 1.1 * a),
        v.z * keep + Math.sin(ang) * (0.8 + 2.2 * a * Math.random()),
      );
      this._spawnSmoke(
        this._spawnPos, this._spawnVel,
        0.40 + 0.40 * a, 2.0 + 3.0 * a * (0.6 + 0.6 * Math.random()), 1.7 + Math.random() * (1.2 + 1.8 * a),
        dust[k & 1], 0.30 + 0.24 * Math.min(1, a), 1.55, -0.12, 1.0, gy,
      );
    }
    return n;
  }

  /**
   * Oil, fuel or coolant on the ground: a pool that spreads from where it drips. Calling again near the last
   * pool feeds it instead of laying a second one. `amount` 0..1.5 is its size (1 = about 2 m across when it has run out).
   */
  emitFluid(pos, amount = 0.6, coolant = false) {
    const p = this._readPos(pos, this._fxPos);
    if (!p) return -1;
    const a = Math.max(0.05, Math.min(1.5, Number.isFinite(amount) ? amount : 0.6));
    const k = coolant ? 1 : 0;
    const last = this._fluidStain[k] >= 0 ? this._stainPool[this._fluidStain[k]] : null;
    if (last?.active && last.kind === STAIN_FLUID && this._fluidPos[k].distanceToSquared(p) < 1.0) {
      last.spreadTo = Math.min(1, last.spreadTo + a * 0.045);
      last.moving = true;
      return this._fluidStain[k];
    }
    this._fluidPos[k].copy(p);
    const soft = this._isSoft(p.x, p.z);
    const r = 0.6 + 0.95 * a; // the noisy edge eats a third of it
    // On grass it soaks in: a dark patch with little shine
    const i = this._addStain(
      STAIN_FLUID, p.x, p.y, p.z, r * (0.85 + Math.random() * 0.3), r * (0.85 + Math.random() * 0.3), Math.random() * 6.283,
      soft ? 0.58 : 0.86, soft ? 0.035 : coolant ? 0.012 : 0.007, soft ? 0.022 : coolant ? 0.022 : 0.007, soft ? 0.014 : coolant ? 0.016 : 0.008,
      soft ? 0.30 : 1.0, 0.25, 3 + 3 * a, 0.4,
    );
    if (i >= 0) {
      const s = this._stainPool[i];
      s.spreadTo = 0.62;
      this._fluidStain[k] = i;
    }
    return i;
  }

  /** Clods, shredded grass and a low sheet of earth torn up at `pos` by something moving at `vel`. */
  emitTurfSpray(pos, vel = null, amount = 0.6) {
    const p = this._readPos(pos, this._gougePos);
    if (!p) return 0;
    const a = Math.max(0.05, Math.min(2, Number.isFinite(amount) ? amount : 0.6));
    const v = this._readPos(vel, this._gougeDir) ?? this._gougeDir.set(0, 0, 0);
    const gy = this._groundAt(p.x, p.z, p.y);
    const n = Math.max(2, Math.min(22, Math.round(3 + 11 * a)));
    const { soil, grass } = this._land;
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2, spd = 1 + Math.random() * (2.5 + 2.5 * a);
      const keep = 0.25 + Math.random() * 0.55;
      this._spawnPos.set(p.x + (Math.random() - 0.5) * 0.4, gy + 0.05 + Math.random() * 0.12, p.z + (Math.random() - 0.5) * 0.4);
      this._spawnVel.set(v.x * keep + Math.cos(ang) * spd, 1.6 + Math.random() * (2.2 + 2.4 * a), v.z * keep + Math.sin(ang) * spd);
      const hex = k % 3 === 0 ? grass[(Math.random() * grass.length) | 0] : soil[(Math.random() * soil.length) | 0];
      this._spawnPebble(this._spawnPos, this._spawnVel, gy, hex, k % 3 && k % 5 === 0 ? 2.2 + Math.random() * 1.4 * a : 0.9 + Math.random() * 0.9);
    }
    return n;
  }

  _readPos(src, out) {
    if (!src) return null;
    const x = Array.isArray(src) ? src[0] : src.x;
    const y = Array.isArray(src) ? src[1] : src.y;
    const z = Array.isArray(src) ? src[2] : src.z;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return out.set(x, y, z);
  }

  _spawnPebble(pos, vel, groundY, hexOverride = -1, scaleMul = 1.0) {
    const p = this._pebblePool[this._pebbleCursor];
    this._pebbleSpan.add(this._pebbleCursor);
    this._pebbleCursor = (this._pebbleCursor + 1) % MAX_PEBBLES;
    p.alive = true;
    p.age = 0;
    p.life = 1.1 + Math.random() * 1.3;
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
   * Car-to-car contact burst: titanium sparks, carbon/paint chips and a puff of rubber/carbon dust.
   * `count` scales the burst (1 = a normal wheel-to-wheel hit). Accepts Vector3 or [x,y,z]. Zero GC.
   */
  emitImpactBurst(worldPos, worldNormal = null, severity = 1.0, count = 1) {
    if (!worldPos) return 0;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return 0;
    const sev = Math.max(0.1, Math.min(1.6, Number.isFinite(severity) ? severity : 0.6));
    const mul = Math.max(0.25, Math.min(3, Number.isFinite(count) ? count : 1));
    let nx = 0, ny = 0, nz = 0;
    if (worldNormal) {
      nx = Array.isArray(worldNormal) ? worldNormal[0] : worldNormal.x;
      ny = Array.isArray(worldNormal) ? worldNormal[1] : worldNormal.y;
      nz = Array.isArray(worldNormal) ? worldNormal[2] : worldNormal.z;
    }
    const nLen = Math.hypot(nx || 0, ny || 0, nz || 0);
    if (!(nLen > 1e-4)) { nx = 0; ny = 1; nz = 0; } else { nx /= nLen; ny /= nLen; nz /= nLen; }
    // Tangent along the contact (cars slide past each other) so sparks streak sideways, not just outward
    const tx = -nz, tz = nx;
    const groundY = py - 0.42;
    if (sev > 0.45) this._triggerCrashLight(px, py + 0.2, pz, sev * 0.8, 0xffc070);

    const sparkCount = Math.min(90, Math.round((8 + 30 * sev) * mul));
    for (let k = 0; k < sparkCount; k++) {
      const along = (Math.random() - 0.5) * 2;
      const spd = 4 + Math.random() * (9 + 11 * sev);
      this._spawnPos.set(px + (Math.random() - 0.5) * 0.3, py + (Math.random() - 0.3) * 0.25, pz + (Math.random() - 0.5) * 0.3);
      this._spawnVel.set(
        (nx * 0.55 + tx * along) * spd + (Math.random() - 0.5) * 2.5,
        1.2 + Math.random() * (3.5 + 4 * sev),
        (nz * 0.55 + tz * along) * spd + (Math.random() - 0.5) * 2.5,
      );
      const hot = Math.random() > 0.4;
      this._spawnSpark(
        this._spawnPos, this._spawnVel, 0.22 + Math.random() * 0.4, groundY,
        hot ? 7.8 : 5.6, hot ? 6.2 : 2.8, hot ? 3.4 : 0.5,
        3.6, 0.7, 0.08,
      );
    }
    // Carbon / paint chips (pebble pool, team-neutral carbon greys + clearcoat silver)
    const chips = sev < 0.25 ? 0 : Math.min(16, Math.round((3 + 9 * sev) * mul));
    for (let k = 0; k < chips; k++) {
      const spd = 2.5 + Math.random() * (4 + 5 * sev);
      const along = (Math.random() - 0.5) * 1.6;
      this._spawnPos.set(px + (Math.random() - 0.5) * 0.25, py + Math.random() * 0.2, pz + (Math.random() - 0.5) * 0.25);
      this._spawnVel.set(
        (nx * 0.8 + tx * along) * spd,
        1.5 + Math.random() * (2.5 + 3 * sev),
        (nz * 0.8 + tz * along) * spd,
      );
      this._spawnPebble(this._spawnPos, this._spawnVel, groundY, IMPACT_CHIP_COLORS[(Math.random() * IMPACT_CHIP_COLORS.length) | 0], 1.6);
    }
    // Rubber / carbon dust puffs
    const puffs = Math.min(8, Math.round((1 + 3 * sev) * mul));
    for (let k = 0; k < puffs; k++) {
      this._spawnPos.set(px + (Math.random() - 0.5) * 0.4, py + Math.random() * 0.2, pz + (Math.random() - 0.5) * 0.4);
      this._spawnVel.set(nx * 1.2 + (Math.random() - 0.5) * 1.5, 0.5 + Math.random() * 0.8, nz * 1.2 + (Math.random() - 0.5) * 1.5);
      this._spawnSmoke(
        this._spawnPos, this._spawnVel,
        0.18 + 0.12 * sev, 0.9 + 0.9 * sev, 0.6 + Math.random() * 0.5,
        Math.random() > 0.5 ? 0x5a5e66 : 0x787c84, 0.30 + 0.18 * sev, 2.4, 0.25, 1.0,
      );
    }
    return sparkCount;
  }

  /**
   * Ignite a world-space trackside fire (e.g. a devastating crash into a grandstand). Pooled, max 3
   * concurrent (the weakest/oldest slot is recycled). Flames + a rising dark smoke column + embers,
   * ramping in, holding, then fading out over the last quarter of `durationSec`.
   * `wallNormal` (optional, horizontal, pointing away from the wall) keeps everything on that side of it.
   * @returns {number} fire id (> 0) or 0 when the position is invalid.
   */
  emitWorldFire(worldPos, intensity = 1.0, durationSec = 30, wallNormal = null) {
    if (!worldPos) return 0;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return 0;
    const fires = this._worldFires;
    let slot = null;
    for (let i = 0; i < fires.length; i++) {
      if (!fires[i].active && !fires[i].smoldering) { slot = fires[i]; break; }
    }
    if (!slot) {
      for (let i = 0; i < fires.length; i++) {
        if (!fires[i].active) { slot = fires[i]; break; }
      }
    }
    if (!slot) {
      // Recycle the weakest burning fire (lowest remaining level, then oldest)
      let best = Infinity;
      for (let i = 0; i < fires.length; i++) {
        const f = fires[i];
        const score = f.level * 10 - f.age * 0.01;
        if (score < best) { best = score; slot = f; }
      }
    }
    const inten = Math.max(0.2, Math.min(1.5, Number.isFinite(intensity) ? intensity : 1));
    const dur = Math.max(3, Math.min(180, Number.isFinite(durationSec) ? durationSec : 30));
    this._worldFireSeq = (this._worldFireSeq % 0x3fffffff) + 1;
    slot.id = this._worldFireSeq;
    slot.active = true;
    slot.smoldering = false;
    slot.pos.set(px, py, pz);
    slot.intensity = inten;
    slot.strength = 1;
    slot.level = 0;
    slot.radius = 1.4 + 2.2 * inten;
    slot.age = 0;
    slot.duration = dur;
    slot.smolder = 0;
    slot.flameAcc = 0;
    slot.smokeAcc = 0;
    slot.emberAcc = 0;
    slot.driftX = this._wind.x * 0.4;
    slot.driftZ = this._wind.z * 0.4;
    slot.nx = 0;
    slot.nz = 0;
    if (wallNormal) {
      const nx = Array.isArray(wallNormal) ? wallNormal[0] : wallNormal.x;
      const nz = Array.isArray(wallNormal) ? wallNormal[2] : wallNormal.z;
      const nl = Math.hypot(nx, nz);
      if (nl > 0.3 && Number.isFinite(nl)) {
        slot.nx = nx / nl;
        slot.nz = nz / nl;
        const along = slot.driftX * -slot.nz + slot.driftZ * slot.nx;
        slot.driftX = -slot.nz * along; // wind along the wall, not into it
        slot.driftZ = slot.nx * along;
      }
    }
    // Spilt fuel catches with a flash that is gone in half a second; the blaze itself grows from there
    this._triggerCrashLight(px, py + 1.0, pz, 1.1 * inten, 0xff9a3c);
    const burst = Math.round(4 + 4 * inten);
    for (let k = 0; k < burst; k++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * slot.radius * 0.35;
      this._wfPos.set(px + Math.cos(a) * r, py, pz + Math.sin(a) * r);
      this._keepOffWall(slot, this._wfPos);
      this._wfVel.set(Math.cos(a) * 0.8, 1.2 + Math.random() * 1.6, Math.sin(a) * 0.8);
      this._spawnFlame(this._wfPos, this._wfVel, 0.65 + 0.35 * inten, 0.7 + 0.5 * inten, 1.6, 0.35 + Math.random() * 0.3, 0.85, 0.95);
    }
    // The ground chars slowly outwards and glows in cracks while the fire lasts
    const wall = slot.nx !== 0 || slot.nz !== 0;
    const char = slot.radius * (wall ? 0.80 : 0.92);
    slot.stain = this._addStain(
      STAIN_SCORCH, px + slot.nx * 0.55, py, pz + slot.nz * 0.55, char, wall ? 1.15 + 0.35 * inten : char,
      wall ? Math.atan2(slot.nx, slot.nz) : Math.random() * 6.283, 0.93, 0.010, 0.009, 0.008, 0.9, 0.22, 16, 2.0,
    );
    return slot.id;
  }

  /**
   * Knock a world fire down (marshal extinguisher, rain). `amount` is subtracted from the fire's
   * 0..1 strength; at ~0 it goes out and smolders (white/grey smoke) for a few seconds.
   * @returns {number} remaining strength (0..1), or -1 when the id is not burning.
   */
  suppressWorldFire(id, amount = 0.1) {
    const fires = this._worldFires;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (!f.active || f.id !== id) continue;
      const a = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0));
      f.strength = Math.max(0, f.strength - a);
      if (f.strength <= 0.02) this._extinguishWorldFire(f);
      return f.strength;
    }
    return -1;
  }

  /** A fire against a wall burns as a shallow strip along its face, not as a disc through it. */
  _keepOffWall(f, p) {
    if (f.nx === 0 && f.nz === 0) return;
    const d = (p.x - f.pos.x) * f.nx + (p.z - f.pos.z) * f.nz;
    const k = 0.15 + Math.abs(d) * 0.25 - d;
    p.x += f.nx * k;
    p.z += f.nz * k;
  }

  _extinguishWorldFire(f) {
    const stain = f.stain >= 0 ? this._stainPool[f.stain] : null;
    if (stain?.active && stain.kind === STAIN_SCORCH) {
      stain.glowDecay = 0.16; // the embers go dark over the next few seconds
      stain.spreadTo = stain.spread;
      stain.moving = true;
    }
    f.stain = -1;
    f.active = false;
    f.smoldering = true;
    f.smolder = 4.0;
    f.level = 0;
    f.strength = 0;
  }

  /**
   * Live pooled world-fire slots (do NOT mutate). Each: { id, active, smoldering, pos, intensity,
   * strength, level, radius, age, duration }. Filter on `active` for burning fires. Zero GC.
   */
  getWorldFires() {
    return this._worldFires;
  }

  /** Whether the player car's engine bay is currently burning. */
  isEngineFireActive() {
    return Boolean(this._engineFireActive);
  }

  /** How much of the radiators' damage still steams: nothing once the coolant has run out. */
  steamLeft(left, right) {
    const lost = this._coolantLost;
    return Math.max(left * (1 - lost[0] * lost[0]), right * (1 - lost[1] * lost[1]));
  }

  /** Copy the current engine-bay fire world position into `out` (Vector3). Returns out or null. */
  getEngineFirePos(out) {
    if (!this._engineFireActive || !out) return null;
    return out.copy(this._engineFirePos);
  }

  /**
   * Fire-extinguisher powder cloud from a nozzle at `worldPos` along `dir` (Vector3 or [x,y,z]).
   * Rate-limited internally (token bucket, ~90 puffs/s) so calling it every frame is safe.
   * `groundY` is the terrain height below the nozzle (powder fades out where it meets it).
   * Purely visual: call suppressWorldFire(id, amount) to actually knock a fire down.
   */
  emitExtinguisherSpray(worldPos, dir, strength = 1.0, groundY = null) {
    if (!worldPos || !dir) return 0;
    const px = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const py = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const pz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return 0;
    const d = this._sprayDir.set(
      Array.isArray(dir) ? dir[0] : dir.x,
      Array.isArray(dir) ? dir[1] : dir.y,
      Array.isArray(dir) ? dir[2] : dir.z,
    );
    const dl = d.length();
    if (!(dl > 1e-5) || !Number.isFinite(dl)) return 0;
    d.divideScalar(dl);
    const s = Math.max(0.1, Math.min(1.5, Number.isFinite(strength) ? strength : 1));
    const want = Math.round(2 + 4 * s);
    const n = Math.min(want, Math.floor(this._sprayBudget));
    if (n <= 0) return 0;
    this._sprayBudget -= n;
    for (let k = 0; k < n; k++) {
      const spd = (5.5 + 6 * s) * (0.7 + Math.random() * 0.4);
      this._spawnPos.set(px + d.x * 0.15, py + d.y * 0.15, pz + d.z * 0.15);
      this._spawnVel.set(
        d.x * spd + (Math.random() - 0.5) * 1.4,
        d.y * spd + 0.35 + (Math.random() - 0.5) * 0.9,
        d.z * spd + (Math.random() - 0.5) * 1.4,
      );
      // Every third puff is the cloud that rolls on and hangs; the rest are the jet itself
      const cloud = k % 3 === 0;
      this._spawnSmoke(
        this._spawnPos, this._spawnVel,
        0.12 + Math.random() * 0.08, (cloud ? 2.2 : 1.1) + Math.random() * 1.0 * s, (cloud ? 1.9 : 0.7) + Math.random() * 0.7,
        Math.random() > 0.4 ? 0xf1f2f0 : 0xe2e4e2, (cloud ? 0.34 : 0.50) + 0.12 * Math.min(1, s), 2.7, -0.22, 1.0, groundY,
      );
    }
    // What does not drift away settles on the ground where the jet lands
    this._powderAcc += n;
    if (this._powderAcc >= 16) {
      this._powderAcc = 0;
      const gy = Number.isFinite(groundY) ? groundY : py - 1.0;
      const reach = Math.min(3.6, d.y < -0.05 ? Math.max(0.8, (py - gy) / -d.y) : 3.6) * (0.75 + Math.random() * 0.45);
      const sx = px + d.x * reach + (Math.random() - 0.5) * 1.1, sz = pz + d.z * reach + (Math.random() - 0.5) * 1.1;
      let near = null;
      for (let i = 0; i < this._stainCount && !near; i++) {
        const st = this._stainPool[i];
        if (st.active && st.kind === STAIN_POWDER && (st.pos.x - sx) ** 2 + (st.pos.z - sz) ** 2 < 0.36) near = st;
      }
      if (near) {
        near.alphaTo = Math.min(0.62, near.alphaTo + 0.06);
        near.alphaRate = 0.2;
        near.moving = true;
      } else {
        const r = 0.9 + Math.random() * 0.7;
        this._addStain(STAIN_POWDER, sx, gy, sz, r, r * (0.7 + Math.random() * 0.5), Math.random() * 6.283, 0.30, 0.52, 0.52, 0.49, 0, 1, 0, 1.6);
      }
    }
    return n;
  }

  /** Advance world fires: spawn flames/smoke/embers into the shared pools and pick the light target. */
  _updateWorldFires(dt) {
    this._sprayBudget = Math.min(24, this._sprayBudget + 90 * dt);
    let lightLevel = 0;
    const fires = this._worldFires;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (f.smoldering) {
        if (dt <= 0) continue;
        f.smolder -= dt;
        if (f.smolder <= 0) {
          f.smoldering = false;
          continue;
        }
        f.smokeAcc += dt * 5 * Math.min(1, f.smolder / 2);
        while (f.smokeAcc >= 1) {
          f.smokeAcc -= 1;
          const a = Math.random() * Math.PI * 2;
          const r = Math.random() * f.radius * 0.5;
          this._wfPos.set(f.pos.x + Math.cos(a) * r, f.pos.y + 0.2, f.pos.z + Math.sin(a) * r);
          this._keepOffWall(f, this._wfPos);
          this._wfVel.set(f.driftX + (Math.random() - 0.5) * 0.4, 1.0 + Math.random() * 0.6, f.driftZ + (Math.random() - 0.5) * 0.4);
          this._spawnSmoke(this._wfPos, this._wfVel, 0.8, 3.6 + Math.random() * 1.5, 2.6 + Math.random() * 1.2,
            Math.random() > 0.5 ? 0x9a9ea4 : 0xb6babf, 0.36, 0.6, 0.6, 1.0);
        }
        continue;
      }
      if (!f.active) continue;
      if (dt > 0) f.age += dt;
      // Catches in under a second, then takes some seconds to become a blaze
      const rampIn = Math.min(1, f.age / 0.8) * (0.46 + 0.54 * Math.min(1, f.age / 8));
      const remain = f.duration - f.age;
      const fadeOut = Math.max(0, Math.min(1, remain / (f.duration * 0.25)));
      f.level = f.intensity * f.strength * rampIn * fadeOut;
      if (remain <= 0 || (f.age > 1.0 && f.level < 0.015)) {
        this._extinguishWorldFire(f);
        continue;
      }
      const lv = Math.min(1.5, f.level);
      if (lv > lightLevel) {
        lightLevel = lv;
        this._worldFireLightPos.set(f.pos.x, f.pos.y + 1.1 + 0.6 * lv, f.pos.z);
      }
      if (dt <= 0) continue;
      const R = f.radius * (0.34 + 0.66 * Math.min(1, lv));
      const put = f.strength < 0.98; // being fought: paler smoke
      // 1. Flames: a low bed over the whole footprint and tall licks from its middle
      f.flameAcc += dt * (22 + 34 * lv);
      let guard = 0;
      while (f.flameAcc >= 1 && guard++ < 6) {
        f.flameAcc -= 1;
        const a = Math.random() * Math.PI * 2;
        const lick = Math.random() < 0.55;
        const q = Math.sqrt(Math.random()) * (lick ? 0.62 : 1);
        const r = q * R * 0.62;
        this._wfPos.set(f.pos.x + Math.cos(a) * r, f.pos.y, f.pos.z + Math.sin(a) * r);
        this._keepOffWall(f, this._wfPos);
        if (f.nx === 0 && f.nz === 0) this._wfPos.y = this._groundAt(this._wfPos.x, this._wfPos.z, f.pos.y);
        const size = 0.55 + 0.55 * lv;
        // Air is drawn in at the foot, so the flames bend towards the middle
        this._wfVel.set(
          f.driftX * 0.4 - Math.cos(a) * q * 0.45 + (Math.random() - 0.5) * 0.3,
          lick ? 0.5 + 0.7 * lv * Math.random() : 0.05,
          f.driftZ * 0.4 - Math.sin(a) * q * 0.45 + (Math.random() - 0.5) * 0.3,
        );
        if (lick) {
          const tall = 1.15 + Math.random() * 1.0;
          this._spawnFlame(this._wfPos, this._wfVel, size * (1.05 + 0.5 * Math.random()), size * tall, 1.55 + 0.35 * Math.random(),
            0.55 + Math.random() * 0.40, Math.min(1, 0.80 + 0.2 * lv), 0.80 + 0.20 * Math.random());
        } else {
          this._spawnFlame(this._wfPos, this._wfVel, size * (1.5 + 0.7 * Math.random()), size * (0.75 + 0.3 * Math.random()), 1.15,
            0.75 + Math.random() * 0.45, Math.min(1, 0.72 + 0.2 * lv), 0.90 + 0.10 * Math.random());
        }
      }
      if (f.flameAcc > 4) f.flameAcc = 0;
      // 2. Smoke: thick and black over a fierce fire, turning to grey steam as it is knocked down
      f.smokeAcc += dt * (8 + 17 * lv);
      guard = 0;
      while (f.smokeAcc >= 1 && guard++ < 4) {
        f.smokeAcc -= 1;
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * R * 0.42;
        this._wfPos.set(f.pos.x + Math.cos(a) * r, f.pos.y + 0.5 + 0.9 * lv + Math.random() * 0.8, f.pos.z + Math.sin(a) * r);
        this._keepOffWall(f, this._wfPos);
        this._wfVel.set(
          f.driftX + (Math.random() - 0.5) * 0.7,
          1.5 + 1.3 * lv + Math.random() * 0.8,
          f.driftZ + (Math.random() - 0.5) * 0.7,
        );
        const pale = put ? Math.max(0, Math.min(1, (0.95 - f.strength) * 1.3)) : 0;
        const hex = Math.random() < pale ? (Math.random() > 0.5 ? 0x8f949a : 0xb4b8bc) : (Math.random() > 0.4 ? 0x0f1012 : 0x1d1e21);
        this._spawnSmoke(
          this._wfPos, this._wfVel,
          1.2 + 1.1 * lv, 4.0 + 4.6 * lv + Math.random() * 1.8,
          4.6 + Math.random() * 2.8,
          hex, Math.min(0.96, 0.74 + 0.2 * lv), 0.55, 0.8 + 0.6 * lv, 1.0, f.pos.y,
        );
      }
      if (f.smokeAcc > 4) f.smokeAcc = 0;
      // 3. Buoyant embers
      f.emberAcc += dt * (8 + 18 * lv);
      guard = 0;
      while (f.emberAcc >= 1 && guard++ < 4) {
        f.emberAcc -= 1;
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * R * 0.5;
        this._wfPos.set(f.pos.x + Math.cos(a) * r, f.pos.y + 0.4 + Math.random() * (0.6 + lv), f.pos.z + Math.sin(a) * r);
        this._keepOffWall(f, this._wfPos);
        this._wfVel.set(f.driftX + (Math.random() - 0.5) * 2.4, 2.0 + Math.random() * (2.0 + 2.0 * lv), f.driftZ + (Math.random() - 0.5) * 2.4);
        this._spawnSpark(
          this._wfPos, this._wfVel, 0.9 + Math.random() * 0.9, f.pos.y - 0.2,
          6.4, 3.5, 0.64,
          3.5, 0.6, 0.05,
          -2.2, true, 0.0, true, 0.85,
        );
      }
      if (f.emberAcc > 4) f.emberAcc = 0;
    }
    this._worldFireLightLevel = lightLevel;
    // The stronger of the trackside fire and the engine fire lights the smoke from below
    const U = this._puffMat.uniforms;
    const eng = this._engineFireActive ? 0.35 + 0.65 * this._engineFireLevel : 0;
    const top = Math.max(lightLevel, eng);
    U.uFireInt.value = top > 0.02 ? Math.min(1.5, top) * (0.80 + 0.14 * Math.sin(this._fxTime * 17.3) + 0.09 * Math.sin(this._fxTime * 41.0)) : 0;
    if (top > 0.02) U.uFirePos.value.copy(lightLevel >= eng ? this._worldFireLightPos : this._engineFirePos);
  }

  /**
   * An extinguisher or hose on the burning engine bay. `amount` (0..1) is added to how far the fire is knocked
   * down; at 1 it is out until the car is reset. Returns what is left of the fire, 0..1.
   */
  suppressEngineFire(amount = 0.1) {
    this._engineKnock = Math.max(0, Math.min(1, this._engineKnock + (Number.isFinite(amount) ? amount : 0)));
    return 1 - this._engineKnock;
  }

  _updateWind(dt) {
    this._windTime += dt;
    const t = this._windTime;
    const gust = 1.55 + 0.45 * Math.sin(t * 0.31) + 0.30 * Math.sin(t * 0.83 + 1.3) + 0.55 * this._wetness;
    const a = 2.78 + 0.28 * Math.sin(t * 0.13) + 0.12 * Math.sin(t * 0.47 + 0.6); // direction of the cloud shadows
    this._wind.set(Math.cos(a) * gust, 0, Math.sin(a) * gust);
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
    // A car that slides along the wall draws the mark out ahead of the point it struck
    const slide = this._lastCarVel.dot(this._scuffTan);
    const drawn = Math.min(1.3, Math.max(0, Math.abs(slide) - 6) * 0.045);
    const width = 1.05 + Math.min(0.85, sev * 0.55) + drawn + (Math.random() - 0.5) * 0.16;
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
    ).addScaledVector(this._impTanA, Math.sign(slide) * drawn * 0.45);
    this._m4.makeBasis(this._impTanA, this._impTanB, this._scuffNrm);
    this._m4.scale(this._s.set(width, height * (1 - drawn * 0.16), 1));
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
  addTurfGouge(worldPos, travelDir = null, surfaceNormal = null, width = 0.56, length = 1.38, wetness = 0, strength = 1) {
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

    // The texture is brown loam: shift it to the soil of this circuit, darker when wet
    const wetDark = Math.min(1, Math.max(0, wetness || 0));
    this._cScratch.setHex(this._land.soil[1]);
    const shade = (0.98 - wetDark * 0.28) * 1.05;
    this._cScratch.setRGB(this._cScratch.r / 0.114 * shade, this._cScratch.g / 0.061 * shade, this._cScratch.b / 0.025 * shade);
    this._turfGougeMesh.setColorAt(slot, this._cScratch);
    this._gougeStrength.setX(slot, Math.max(0.1, Math.min(1, strength)));
    this._gougeStrength.needsUpdate = true;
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
   * Zero-alloc crisp white compressed-air N2 wheel-gun exhaust burst for Box #27
   * pit-stop nut-off and torque-lock events (reuses pooled _smokeMesh billboards).
   */
  emitPitAirPuff(worldPos, outDir = null) {
    if (!worldPos) return;
    const px = typeof worldPos.x === "number" ? worldPos.x : worldPos[0];
    const py = typeof worldPos.y === "number" ? worldPos.y : worldPos[1];
    const pz = typeof worldPos.z === "number" ? worldPos.z : worldPos[2];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;

    this._impPos.set(px, py, pz);
    let hasDir = false;
    if (outDir) {
      const dx = typeof outDir.x === "number" ? outDir.x : outDir[0];
      const dy = typeof outDir.y === "number" ? outDir.y : outDir[1];
      const dz = typeof outDir.z === "number" ? outDir.z : outDir[2];
      if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)) {
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-4) {
          this._impNrm.set(dx / len, dy / len, dz / len);
          hasDir = true;
        }
      }
    }
    if (!hasDir) this._impNrm.set(0, 1, 0);

    // Orthonormal tangent basis perpendicular to exhaust jet direction (zero alloc)
    if (Math.abs(this._impNrm.y) < 0.92) {
      this._impTanA.crossVectors(this._worldUp, this._impNrm).normalize();
    } else {
      this._impTanA.crossVectors(this._zAxis, this._impNrm).normalize();
    }
    this._impTanB.crossVectors(this._impNrm, this._impTanA).normalize();

    // 4 high-pressure directional cryogenic N2 jet puffs snapping out of wheel-gun exhaust port
    for (let k = 0; k < 4; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spread = 0.14 + Math.random() * 0.28;
      const cs = Math.cos(ang), sn = Math.sin(ang);
      const jetSpd = 3.6 + Math.random() * 2.8;
      this._spawnPos.copy(this._impPos)
        .addScaledVector(this._impNrm, 0.03 + Math.random() * 0.06)
        .addScaledVector(this._impTanA, cs * 0.04)
        .addScaledVector(this._impTanB, sn * 0.04);
      this._spawnVel.copy(this._impNrm).multiplyScalar(jetSpd)
        .addScaledVector(this._impTanA, cs * spread * jetSpd)
        .addScaledVector(this._impTanB, sn * spread * jetSpd);
      this._spawnSmoke(
        this._spawnPos,
        this._spawnVel,
        0.08 + Math.random() * 0.05,
        0.42 + Math.random() * 0.26,
        0.24 + Math.random() * 0.15,
        k & 1 ? 0xeef6ff : 0xf6faff,
        0.58 + Math.random() * 0.16,
        6.8,
        0.45,
        1.42,
      );
    }

    // 2 swirling radial adiabatic mist puffs billowing cleanly around the wheel nut hub
    for (let k = 0; k < 2; k++) {
      const ang = k * Math.PI + (Math.random() - 0.5) * 0.9;
      const cs = Math.cos(ang), sn = Math.sin(ang);
      const radSpd = 1.2 + Math.random() * 1.1;
      this._spawnPos.copy(this._impPos)
        .addScaledVector(this._impTanA, cs * 0.06)
        .addScaledVector(this._impTanB, sn * 0.06);
      this._spawnVel.copy(this._impNrm).multiplyScalar(0.9 + Math.random() * 0.8)
        .addScaledVector(this._impTanA, cs * radSpd)
        .addScaledVector(this._impTanB, sn * radSpd);
      this._spawnSmoke(
        this._spawnPos,
        this._spawnVel,
        0.12 + Math.random() * 0.04,
        0.58 + Math.random() * 0.24,
        0.34 + Math.random() * 0.16,
        0xeaf3fc,
        0.42 + Math.random() * 0.12,
        4.6,
        0.55,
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
      this._visorShrapnelSpan.add(this._visorShrapnelCursor);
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
      // Realistic grounded parabolic spark arcs (skip off tarmac instead of shooting into the sky!)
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
      // Dry bark dust at the trunk and a thin haze of pollen and grit shaken out of the crown
      const haze = Math.min(12, Math.max(5, Math.round(sev * 8)));
      for (let k = 0; k < haze; k++) {
        const crown = k >= 4;
        const ang = Math.random() * Math.PI * 2;
        const spd = 0.8 + Math.random() * (2.6 * sev);
        this._spawnPos.set(
          px + (Math.random() - 0.5) * (crown ? 2.2 : 0.6),
          py + (crown ? 1.4 + Math.random() * 2.2 : 0.1 + Math.random() * 0.5),
          pz + (Math.random() - 0.5) * (crown ? 2.2 : 0.6),
        );
        this._spawnVel.set(Math.cos(ang) * spd + this._impNrm.x, crown ? 0.1 : 0.8 + Math.random(), Math.sin(ang) * spd + this._impNrm.z);
        this._spawnSmoke(this._spawnPos, this._spawnVel, 0.25, crown ? 1.7 : 1.4, 1.0 + Math.random() * 0.9,
          crown ? 0x6f6c50 : 0x6a5540, crown ? 0.13 : 0.30, 1.6, -0.35, 1.0, gy);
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
        this._spawnPebble(this._spawnPos, this._spawnVel, gy, hex, fromCanopy ? 1.20 : 1.85);
      }
      return;
    }

    // Soft ground at the foot of the wall: the car ploughs earth into the air as it stops
    const softGround = this._isSoft(px + this._impNrm.x, pz + this._impNrm.z);
    if (softGround && sev >= 0.4) {
      this._gougePos.set(px + this._impNrm.x * 0.6, gy, pz + this._impNrm.z * 0.6);
      this._gougeDir.set(this._impNrm.x * 6 * sev, 0, this._impNrm.z * 6 * sev);
      this.emitTurfSpray(this._gougePos, this._gougeDir, 0.8 * sev);
      this.emitDustCloud(this._gougePos.set(px + this._impNrm.x * 0.8, gy, pz + this._impNrm.z * 0.8), this._gougeDir, 0.95 * sev);
    }

    // Pressurized radial ground-skimming shockwave ring of carbon-powder & tarmac dust on solid impacts
    if ((isSteel || isSolidMasonry || material === MAT_RUBBER) && sev >= 0.30) {
      const ringCount = Math.min(18, Math.max(8, Math.round(sev * 11)));
      const ringHexA = material === MAT_ROCK ? 0xc8784e
        : material === MAT_CONCRETE ? 0xc8c4ba
          : material === MAT_RUBBER ? 0x262a32
            : 0x45423e;
      const ringHexB = material === MAT_ROCK ? 0x9c5636
        : material === MAT_CONCRETE ? 0x9e9a92
          : 0x68645e;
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
          softGround ? this._land.dust[k & 1] : (k & 1) ? ringHexB : ringHexA,
          (0.42 + Math.min(0.22, sev * 0.15)) * (softGround ? 0.7 * (1 - 0.8 * Math.min(1, this._wetness * 1.6)) : 1),
          2.65,
          0.18,
          1.18,
          gy,
        );
      }
    }

    let puffCount = 0;
    let puffHexA = 0xbcb8ae, puffHexB = 0xa6a298, puffHexC = 0x484e58;
    let puffAlpha = 0.48, puffSize0 = 0.28, puffSize1 = 1.85, puffLife = 1.05, puffVyAcc = 0.28, puffDrag = 1.65;

    if (isSteel) {
      // Pulverized dark carbon-fiber powder + warm dusty tarmac & metallic crash vapor
      puffCount = Math.min(28, Math.max(10, Math.round(sev * 18)));
      puffHexA = 0x3c3936; puffHexB = 0x6d6963; puffHexC = 0x9a9184;
      puffAlpha = 0.44; puffSize0 = 0.30; puffSize1 = 2.3 + sev * 1.1; puffLife = 1.7; puffVyAcc = 0.20; puffDrag = 2.1;
    } else if (material === MAT_CONCRETE) {
      puffCount = Math.min(38, Math.max(14, Math.round(sev * 25)));
      puffHexA = 0xd6d2c8; puffHexB = 0xb4b0a6; puffHexC = 0x52565e;
      puffAlpha = 0.56; puffSize0 = 0.36; puffSize1 = 2.8 + sev * 1.3; puffLife = 2.2; puffVyAcc = -0.22; puffDrag = 1.9;
    } else if (material === MAT_ROCK) {
      puffCount = Math.min(38, Math.max(14, Math.round(sev * 25)));
      puffHexA = 0xc98f6a; puffHexB = 0xad7350; puffHexC = 0x8c5a3e;
      puffAlpha = 0.56; puffSize0 = 0.36; puffSize1 = 2.8 + sev * 1.3; puffLife = 2.2; puffVyAcc = -0.22; puffDrag = 1.9;
    } else if (material === MAT_RUBBER) {
      puffCount = Math.min(32, Math.max(12, Math.round(sev * 20)));
      puffHexA = 0x1f1e1e; puffHexB = 0x383634; puffHexC = 0x5d5953;
      puffAlpha = 0.56; puffSize0 = 0.28; puffSize1 = 2.05 + sev * 0.65; puffLife = 1.32; puffVyAcc = 0.24; puffDrag = 1.58;
    } else if (material === MAT_FOAM) {
      puffCount = Math.min(20, Math.max(8, Math.round(sev * 13)));
      puffHexA = 0xf4f6fa; puffHexB = 0xdce2ea; puffHexC = 0xe8edf4;
      puffAlpha = 0.52; puffSize0 = 0.24; puffSize1 = 1.50; puffLife = 0.86; puffVyAcc = -0.15; puffDrag = 1.90;
    } else if (material === MAT_PLASTIC) {
      puffCount = Math.min(14, Math.max(6, Math.round(sev * 9)));
      puffHexA = 0xb9b2a8; puffHexB = 0xd8d4ce; puffHexC = 0xa59a8c;
      puffAlpha = 0.30; puffSize0 = 0.20; puffSize1 = 1.18; puffLife = 0.68; puffVyAcc = -0.22; puffDrag = 1.90;
    }

    // On soft ground most of the cloud is the earth the car tore up, not what came off the car
    const dry = 1 - Math.min(1, this._wetness * 1.6);
    if (softGround && !isSolidMasonry && dry > 0.3) {
      puffHexB = this._land.dust[0];
      puffHexA = this._land.dust[1];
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
    //    A holed radiator blows hard at first and is empty after some 40 s
    const lost = this._coolantLost;
    const leakL = Math.max(radDmgL, radDmgR > 0.30 || radDmgL > 0.30 ? 0 : radiatorDmg);
    const leakR = Math.max(radDmgR, radDmgR > 0.30 || radDmgL > 0.30 ? 0 : radiatorDmg);
    if (leakL > 0.30) lost[0] = Math.min(1, lost[0] + dt * (0.012 + 0.018 * leakL)); else lost[0] = 0;
    if (leakR > 0.30) lost[1] = Math.min(1, lost[1] + dt * (0.012 + 0.018 * leakR)); else lost[1] = 0;
    if (radDmgL > 0.30 || radDmgR > 0.30) {
      if (radDmgL > 0.30 && lost[0] < 1) {
        const tL = Math.min(1, (radDmgL - 0.30) / 0.70);
        const intervalL = (0.042 - tL * 0.028) * (1 + 9 * lost[0] * lost[0]); // 0.042s -> 0.014s, then trailing off
        this._radSteamAccL += dt;
        if (this._radSteamAccL >= intervalL) {
          this._radSteamAccL = 0;
          this._emitRadiatorSteam(1, radDmgL, carSpd);
        }
      }
      if (radDmgR > 0.30 && lost[1] < 1) {
        const tR = Math.min(1, (radDmgR - 0.30) / 0.70);
        const intervalR = (0.042 - tR * 0.028) * (1 + 9 * lost[1] * lost[1]);
        this._radSteamAccR += dt;
        if (this._radSteamAccR >= intervalR) {
          this._radSteamAccR = 0;
          this._emitRadiatorSteam(-1, radDmgR, carSpd);
        }
      }
    } else if (radiatorDmg > 0.30 && lost[0] < 1) {
      const t = Math.min(1, (radiatorDmg - 0.30) / 0.70);
      const interval = (0.042 - t * 0.028) * (1 + 9 * lost[0] * lost[0]);
      this._radSteamAcc += dt;
      if (this._radSteamAcc >= interval) {
        this._radSteamAcc = 0;
        this._radSideToggle ^= 1;
        this._emitRadiatorSteam(this._radSideToggle ? 1 : -1, radiatorDmg, carSpd);
      }
    }

    // 2. Engine Oil Smoke (from the end of the engine cover, over the axle)
    //    + Catastrophic Engine-Bay Fire Tongues, Rising Burning Embers & Flickering PointLight
    //    when engineDmg >= 0.54 OR totaled wreck (overallDmg >= 0.90 && engineDmg >= 0.45)
    if (engineDmg >= 0.45) {
      const t = Math.min(1, (engineDmg - 0.45) / 0.55);
      const alight = engineDmg >= 0.54 || (overallDmg >= 0.90 && engineDmg >= 0.45);
      // Starts as a few flames at the exhaust, is a blaze after some seconds, and burns itself out in a minute and
      // a half unless an extinguisher is quicker (suppressEngineFire)
      if (alight) this._engineFireAge += dt;
      const left = (1 - this._engineKnock) * Math.min(1, Math.max(0, (95 - this._engineFireAge) / 20));
      const onFire = alight && left > 0.03;
      const grow = left * (0.22 + 0.78 * Math.min(1, this._engineFireAge / 7));
      const fireT = onFire ? Math.min(1, Math.max(0.32, (Math.max(engineDmg, overallDmg * 0.72) - 0.48) / 0.48)) * (0.35 + 0.65 * grow) : 0;
      const interval = onFire ? (0.028 - fireT * 0.014) : (0.072 - t * 0.052);
      this._engSmokeAcc += dt;
      if (this._engSmokeAcc >= interval) {
        this._engSmokeAcc = 0;
        this._spawnPos.set(
          (Math.random() - 0.5) * (onFire ? 0.44 : 0.28),
          0.38 + Math.random() * (onFire ? 0.20 : 0.14),
          HUB_R + 0.15 - Math.random() * 0.45,
        ).applyQuaternion(this._dmgQ).add(this._dmgPos);

        const slipBack = (onFire ? 0.55 : 1.2) + Math.min(10.5, carSpd * 0.18);
        this._spawnVel.set(
          this._dmgVel.x * 0.24 - this._dmgFwd.x * slipBack + (Math.random() - 0.5) * 1.35,
          1.15 + t * 1.05 + fireT * 0.90 + Math.random() * 0.60,
          this._dmgVel.z * 0.24 - this._dmgFwd.z * slipBack + (Math.random() - 0.5) * 1.35,
        );
        const oilHex = this._engineKnock > 0.25 && Math.random() < this._engineKnock
          ? 0x9ea2a6
          : onFire
          ? (Math.random() > 0.35 ? 0x101113 : 0x1c1d20)
          : (Math.random() > 0.5 ? 0x3e4856 : (Math.random() > 0.5 ? 0x4c5868 : 0x2c3440));
        this._spawnSmoke(
          this._spawnPos,
          this._spawnVel,
          0.30 + t * 0.14 + fireT * 0.14,
          1.60 + t * 0.85 + fireT * 2.6,
          0.90 + fireT * 2.2 + Math.random() * (0.45 + fireT),
          oilHex,
          Math.min(0.88, 0.38 + t * 0.30 + fireT * 0.24),
          1.35,
          1.35 + fireT * 0.70,
          1.0,
        );
      }

      if (onFire) {
        this._engineFirePos.set(0, 0.52, HUB_R - 0.05).applyQuaternion(this._dmgQ).add(this._dmgPos);
        if (carSpd < 1 && this._engineFireAge > 4 && this._scorchPos.distanceToSquared(this._engineFirePos) > 1.5) {
          this._scorchPos.copy(this._engineFirePos);
          this._addStain(STAIN_SCORCH, this._engineFirePos.x, this._dmgPos.y - 0.4, this._engineFirePos.z,
            1.5, 1.9, Math.atan2(this._dmgFwd.x, this._dmgFwd.z), 0.90, 0.010, 0.009, 0.008, 0.15, 0.25, 18, 3);
        }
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

        const fireInterval = 0.030 - grow * 0.012;
        this._engFireAcc += dt;
        if (this._engFireAcc >= fireInterval) {
          this._engFireAcc = 0;
          const slipBack = Math.min(8.5, carSpd * 0.16);
          this._spawnPos.set(
            (Math.random() - 0.5) * (0.30 + 0.50 * grow),
            0.18 + Math.random() * 0.26,
            HUB_R - 0.05 + (Math.random() - 0.5) * (0.40 + 1.10 * grow),
          ).applyQuaternion(this._dmgQ).add(this._dmgPos);
          this._spawnVel.set(
            this._dmgVel.x * 0.55 - this._dmgFwd.x * slipBack * 0.4 + (Math.random() - 0.5) * 0.4,
            0.35 + 0.9 * grow * Math.random(),
            this._dmgVel.z * 0.55 - this._dmgFwd.z * slipBack * 0.4 + (Math.random() - 0.5) * 0.4,
          );
          const tall = Math.random();
          this._spawnFlame(this._spawnPos, this._spawnVel,
            (0.30 + 0.55 * grow) * (0.85 + 0.5 * Math.random()), (0.32 + 0.95 * grow) * (0.75 + 0.75 * tall), 1.5,
            0.34 + 0.22 * grow + Math.random() * 0.26, 0.92, 0.85 + 0.15 * Math.random());
          // Bright rising burning embers carried up & back through the oil smoke wake
          const emberCount = Math.random() < 0.25 + 0.5 * grow ? 1 : 0;
          const groundY = this._dmgPos.y - 0.38;
          for (let e = 0; e < emberCount; e++) {
            this._spawnPos.set(
              (Math.random() - 0.5) * 0.42,
              0.44 + Math.random() * 0.22,
              HUB_R + 0.15 - Math.random() * 0.60,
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
              true,
              0.0, // carbon fire ember (not white-hot titanium)
              true,
              0.85,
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
      this._engineFireAge = this._engineKnock = 0;
    }
    this._leakFluids(dt, carSpd, Math.max(leakL, leakR) > 0.30 ? Math.max(leakL, leakR) : 0, engineDmg, leakL >= leakR ? 1 : -1);

    // On its roof the car slides on the halo and the roll hoop, not on the floor
    const inverted = this._dmgUp.y < -0.25;

    // 3. Continuous Metallic Tarmac Scrape Sparks (dragged floor / wing / sheared wheel hub)
    if (scrapeIntensity > 0.05 || (inverted && carSpd > 1.5)) {
      const s = Math.min(1.5, inverted ? Math.max(scrapeIntensity, Math.min(1, carSpd / 14)) : scrapeIntensity);
      const interval = Math.max(0.008, 0.036 - s * 0.022);
      this._scrapeSparkAcc += dt;
      if (this._scrapeSparkAcc >= interval) {
        this._scrapeSparkAcc = 0;
        if (inverted) {
          const hoop = Math.random() < 0.5;
          this._scrapePos.set((Math.random() - 0.5) * 0.3, hoop ? 0.86 : 0.70, hoop ? -0.45 : 0.55)
            .applyQuaternion(this._dmgQ).add(this._dmgPos);
        } else if (scrapeWorldPos) {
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
        const earth = this._isSoft(this._scrapePos.x, this._scrapePos.z);
        const floorY = this._groundAt(this._scrapePos.x, this._scrapePos.z, this._scrapePos.y - 0.02);
        const touching = this._scrapePos.y - floorY < 0.45;
        const burst = earth || !touching ? 0 : s > 0.65 ? 5 : (s > 0.25 ? 3 : 2);
        const groundY = floorY;
        if (touching && carSpd > 1.2 && this._scrapeMark.distanceToSquared(this._scrapePos) > 0.80) {
          // One mark for every metre dragged: ploughed soil, or bright scratches in the asphalt
          this._scrapeMark.copy(this._scrapePos);
          this._gougeDir.copy(this._dmgVel).setY(0).normalize();
          if (earth) {
            this._gougePos.set(this._scrapePos.x, floorY, this._scrapePos.z);
            this.addTurfGouge(this._gougePos, this._gougeDir, null, 0.55 + 0.5 * s, 1.9, this._wetness, 0.9);
            this._spawnVel.copy(this._dmgVel).multiplyScalar(0.6);
            this.emitTurfSpray(this._scrapePos, this._spawnVel, 0.22 + 0.4 * s);
            this.emitDustCloud(this._scrapePos, this._spawnVel, 0.10 + 0.22 * s);
          } else {
            const yaw = Math.atan2(this._dmgVel.x, this._dmgVel.z);
            this._addStain(STAIN_SCRAPE, this._scrapePos.x, floorY, this._scrapePos.z, 0.12 + 0.16 * s, 1.15, yaw, 0.62, 0.36, 0.35, 0.34);
          }
        }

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

  /** Coolant and oil: drops along the way while the car still rolls, pools under it once it stands. */
  _leakFluids(dt, carSpd, coolant, engineDmg, side = 1) {
    const oil = engineDmg > 0.35 ? engineDmg : 0;
    if (!coolant && !oil) return;
    const gy = this._groundAt(this._dmgPos.x, this._dmgPos.z, this._dmgPos.y - 0.35);
    if (this._dmgPos.y - gy > 0.75) return; // in the air
    if (carSpd > 1.5) {
      if (this._dripsLeft > 0 && this._dripPos.distanceToSquared(this._dmgPos) > 1.1 + carSpd * 0.12) {
        this._dripsLeft--;
        this._dripPos.copy(this._dmgPos);
        const r = 0.07 + 0.14 * Math.random();
        const x = this._dmgPos.x + this._dmgRight.x * side * 0.42, z = this._dmgPos.z + this._dmgRight.z * side * 0.42;
        const soft = this._isSoft(x, z);
        this._addStain(STAIN_FLUID, x, gy, z, r, r * (1 + Math.min(2.2, carSpd * 0.09)), Math.atan2(this._dmgVel.x, this._dmgVel.z),
          soft ? 0.36 : 0.66, soft ? 0.05 : 0.012, soft ? 0.03 : 0.014, soft ? 0.02 : 0.013, soft ? 0.2 : 0.7);
      }
      return;
    }
    this._poolAcc += dt;
    if (this._poolAcc < 0.6) return;
    this._poolAcc = 0;
    if (coolant) {
      this._fxVel.set(0, 0, -0.15).applyQuaternion(this._dmgQ).add(this._dmgPos);
      this._fxVel.x += this._dmgRight.x * side * 0.72; // runs out from under the holed sidepod
      this._fxVel.z += this._dmgRight.z * side * 0.72;
      this._fxVel.y = gy;
      this.emitFluid(this._fxVel, 0.5 + 0.6 * coolant, true);
    }
    if (oil) {
      this._fxVel.set(0, 0, -1.25).applyQuaternion(this._dmgQ).add(this._dmgPos);
      this._fxVel.y = gy;
      this.emitFluid(this._fxVel, 0.35 + 0.6 * oil, false);
    }
  }

  /** Trigger an incandescent exhaust backfire afterfire pop, detached flame wisps & collimated carbon embers. */
  emitExhaustPop(carGroup, intensity = 1.0) {
    if (!carGroup) return;
    const inten = Math.max(0.2, Math.min(1.25, intensity));
    this.backfireGlow = Math.max(this.backfireGlow, Math.min(1.0, inten));

    this._fwd.set(0, 0, 1).applyQuaternion(carGroup.quaternion).normalize();
    this._up.set(0, 1, 0).applyQuaternion(carGroup.quaternion).normalize();
    this._right.set(1, 0, 0).applyQuaternion(carGroup.quaternion).normalize();

    this._exhaustPos.set(TAILPIPE[0], TAILPIPE[1], TAILPIPE[2])
      .applyQuaternion(carGroup.quaternion)
      .add(carGroup.position);

    const groundY = carGroup.position.y - 0.35;

    // Independent left/right nozzle length asymmetry (0.72x..1.28x) + subtle yaw/pitch jitter (±0.05 rad)
    const asymDelta = (Math.random() < 0.5 ? 1 : -1) * (0.14 + Math.random() * 0.14);
    this._nozzleLenBias[0] = 1.0 + asymDelta;
    this._nozzleLenBias[1] = 1.0 - asymDelta;
    for (let ni = 0; ni < 2; ni++) {
      this._nozzleYaw[ni] = (Math.random() - 0.5) * 0.10;   // ±0.05 rad
      this._nozzlePitch[ni] = (Math.random() - 0.5) * 0.10; // ±0.05 rad
    }

    // 1. Launch 5-7 cohesive fiery wisps right at the licking tail (-0.28..-0.55 m) so they trail continuously off the flame tips!
    const wispCount = inten > 0.85 ? 7 : (inten > 0.52 ? 6 : 5);
    for (let w = 0; w < wispCount; w++) {
      const ejectSpd = 3.2 + Math.random() * (4.3 * Math.min(1.0, inten)); // 3.2..7.5 m/s
      this._spawnPos.copy(this._exhaustPos)
        .addScaledVector(this._fwd, -(0.28 + Math.random() * 0.27))
        .addScaledVector(this._right, (Math.random() - 0.5) * 0.07)
        .addScaledVector(this._up, (Math.random() - 0.35) * 0.04);
      this._spawnVel.set(0, 0, 0)
        .addScaledVector(this._fwd, -ejectSpd)
        .addScaledVector(this._right, (Math.random() - 0.5) * 0.65)
        .addScaledVector(this._up, 0.35 + Math.random() * 0.55);
      this._spawnFire(
        this._spawnPos,
        this._spawnVel,
        0.065 + Math.random() * 0.030,
        0.17 + Math.random() * 0.065 * Math.min(1.1, inten),
        0.095 + Math.random() * 0.065,
        0.78 + Math.random() * 0.14,
        3.8, 1.25, 0.09,
      );
    }

    // 2. Launch 36-54 crisp fiery orange->crimson carbon embers fanning organically off the exhaust jet
    const count = Math.max(36, Math.min(54, Math.round(38 + 14 * inten)));
    for (let k = 0; k < count; k++) {
      const backSpd = 3.5 + Math.random() * (10.0 * Math.min(1.0, inten)); // 3.5..13.5 m/s
      const spreadX = (Math.random() - 0.5) * 2.70; // ±1.35 m/s turbulent fan
      const spreadY = 0.15 + (Math.random() - 0.5) * 1.90; // ±0.95 m/s vertical fan
      this._spawnPos.copy(this._exhaustPos)
        .addScaledVector(this._fwd, -(0.08 + Math.random() * 0.47))
        .addScaledVector(this._right, (Math.random() - 0.5) * 0.08)
        .addScaledVector(this._up, (Math.random() - 0.5) * 0.04);
      this._spawnVel.set(0, 0, 0)
        .addScaledVector(this._fwd, -backSpd)
        .addScaledVector(this._right, spreadX)
        .addScaledVector(this._up, spreadY);

      const brightGold = (k % 3) === 0;
      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        0.18 + Math.random() * 0.16, // 0.18..0.34 s
        groundY,
        brightGold ? 4.8 : 4.5, brightGold ? 1.85 : 1.4, brightGold ? 0.18 : 0.12,
        2.2, 0.22, 0.02,
        6.2, // light incandescent carbon soot curls upward in diffuser wake before cooling
        true,
        0.0, // carbon ember blackbody (fiery orange -> deep crimson)
        true,
        0.45 + Math.random() * 0.40, // 0.45..0.85
        0.55,
      );
    }
  }

  /** Emit high-density blistering titanium floor-plank / kerb bottoming spark showers underneath the car. */
  _emitKerbSparks(carGroup, sideSign, speed, intensity) {
    const count = Math.max(36, Math.min(68, Math.round(36 + intensity * 26)));
    const groundY = carGroup.position.y - 0.34;
    this._plankSparkGlow = Math.min(1.0, Math.max(this._plankSparkGlow, 0.72 + intensity * 0.34));
    for (let k = 0; k < count; k++) {
      // Split into two physical populations:
      //   55% low grazing floor-slap sparks (slam into tarmac 0.4..2.8 m behind diffuser -> 3-child V-starbursts!)
      //   45% diffuser wake vortex sparks (wide lateral fan arcing upward & outward behind rear wing endplates)
      const isFloorSlap = (k % 20) < 11;
      const centerPlank = (k % 3) !== 0;
      const latOff = centerPlank
        ? (Math.random() - 0.5) * (isFloorSlap ? 0.40 : 0.56)
        : sideSign * (0.14 + Math.random() * 0.30);
      const spawnY = isFloorSlap
        ? (-0.25 - Math.random() * 0.06) // -0.25..-0.31 m grazing floor slap
        : (-0.18 - Math.random() * 0.06);
      const spawnZ = isFloorSlap
        ? (-0.85 - Math.random() * 0.95)
        : (-0.60 - Math.random() * 1.10);
      this._spawnPos.set(latOff, spawnY, spawnZ)
        .applyQuaternion(carGroup.quaternion)
        .add(carGroup.position);

      // Real-world titanium plank physics: sparks shear off the moving skid block carrying
      // ~56-64% of the car's forward world velocity, trailing aft at ~16-28 m/s relative to the car
      // so floor-slap bounce V-starbursts & diffuser wake curl unfold visibly across 1-7 m behind the diffuser!
      const worldFwdSpd = speed > 10
        ? (speed * (isFloorSlap ? 0.56 : 0.64) - (isFloorSlap ? (7.5 + Math.random() * 5.5) : (5.5 + Math.random() * 4.5)))
        : -(isFloorSlap ? (10.5 + Math.random() * 6.5) : (8.0 + Math.random() * 5.5));
      const outDir = Math.abs(latOff) > 0.04 ? (latOff >= 0 ? 1 : -1) : ((k & 1) ? 1 : -1);
      const latSpd = isFloorSlap
        ? ((centerPlank ? (Math.random() - 0.5) * 2.8 : sideSign * (0.6 + Math.random() * 1.8)) + (Math.random() - 0.5) * 1.1)
        : (outDir * (1.8 + Math.random() * 2.8)); // ±1.8..4.6 m/s outward fan
      const upSpd = isFloorSlap
        ? (-0.5 - Math.random() * 2.1) // -2.6..-0.5 m/s downward/grazing tarmac slap
        : (0.5 + Math.random() * 2.2); // 0.5..2.7 m/s diffuser loft
      this._spawnVel.set(0, 0, 0)
        .addScaledVector(this._fwd, worldFwdSpd)
        .addScaledVector(this._right, latSpd)
        .addScaledVector(this._up, upSpd);

      this._spawnSpark(
        this._spawnPos,
        this._spawnVel,
        isFloorSlap ? (0.18 + Math.random() * 0.16) : (0.20 + Math.random() * 0.16), // 0.18..0.36 s
        groundY,
        6.5, 5.2, 2.4,
        3.6, 0.24, 0.02,
        isFloorSlap ? 26.0 : 16.5,
        false,
        1.0, // full multi-temperature white-gold -> magnesium-orange -> deep crimson titanium blackbody
        false,
        isFloorSlap ? (0.74 + Math.random() * 0.28) : (0.78 + Math.random() * 0.34),
        isFloorSlap ? 0.15 : 1.0, // 0.15x upwash on floor-slap sparks guarantees real tarmac bounce starbursts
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
   *   • Towering backlit wet rooster-tail spray + crimson rain-light mist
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

      // 1) Tall velocity-sheared translucent aerodynamic rooster-tail mist curtain behind AI cars
      if (w > 0.22 && spd > 8.5) {
        const spdN = Math.min(1.0, (spd - 8.5) / 44.0);
        const rate = (30.0 + 54.0 * spdN) * w * Math.max(0.46, distAtt);
        slot.sprayAcc = Math.min(slot.sprayAcc + rate * dt, 6.0);
        const rainFlash = (Math.sin(tNow * 25.1327 + k * 1.9) > 0.10) || brakeVal > 0.45;
        while (slot.sprayAcc >= 1.0) {
          slot.sprayAcc -= 1.0;
          const rnd = Math.random();
          const isCenter = rnd < 0.46;
          const sideSign = isCenter ? 0 : (rnd < 0.73 ? -1 : 1);
          const lat = isCenter ? (Math.random() - 0.5) * 0.72 : sideSign * (0.68 + (Math.random() - 0.5) * 0.24);
          const aft = isCenter ? (2.02 + Math.random() * 0.68) : (1.50 + Math.random() * 0.70);
          const hgt = isCenter ? (0.14 + Math.random() * 1.48) : (0.10 + Math.random() * 1.05);
          this._spawnPos.copy(this._rvPos)
            .addScaledVector(this._rvFwd, -aft)
            .addScaledVector(this._rvRight, lat);
          this._spawnPos.y += hgt;

          const backSpd = Math.min(16.5, 4.4 + spd * 0.16);
          this._spawnVel.copy(this._rvFwd).multiplyScalar(-backSpd);
          this._spawnVel.addScaledVector(this._rvRight, sideSign * (0.40 + spdN * 0.95) + (Math.random() - 0.5) * 1.35);
          this._spawnVel.y = ((isCenter ? 2.85 : 2.25) + spdN * 3.15 + Math.random() * 1.15) * (0.08 + 1.04 * Math.random());

          const lampCore = isCenter && rainFlash && Math.abs(lat) < 0.18 && aft < 2.30 && hgt < 0.95 && Math.random() < 0.16;
          const colHex = lampCore
            ? 0xe8ced2
            : (Math.random() < 0.45 ? 0xf0f6fc : (Math.random() < 0.5 ? 0xe2ecf6 : 0xd6e2ee));
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            (isCenter ? 0.36 : 0.28) + Math.random() * 0.18,
            (isCenter ? 2.40 : 1.95) + spdN * 1.35,
            0.68 + Math.random() * 0.36,
            colHex,
            (lampCore ? 0.15 : 0.095 + 0.125 * spdN) * w * (0.74 + 0.26 * distAtt),
            1.36,
            isCenter ? 1.05 : 0.82,
            1.40 + Math.random() * 0.38,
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
            (hasExplicitLock ? 0.14 : 0.13) + Math.random() * 0.05,
            (hasExplicitLock ? (0.72 + explicitLock * 0.32) : 0.68) + Math.random() * 0.28,
            (hasExplicitLock ? 0.52 : 0.46) + Math.random() * 0.24,
            hasExplicitLock ? (Math.random() > 0.45 ? 0xe6edf5 : 0xd8e0ea) : 0xc8d2de,
            (hasExplicitLock ? (0.30 + 0.16 * explicitLock) * (1.0 - w * 0.45) : 0.28) * distAtt,
            hasExplicitLock ? 2.6 : 2.1,
            0.48,
            1.15,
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

      // 4) AI downshift / overrun exhaust backfire carbon ember bursts
      const gearVal = typeof r.gear === "number" ? r.gear : -1;
      const downshiftPop = slot.prevGear > 0 && gearVal > 0 && gearVal < slot.prevGear && spd > 14.0;
      const overrunPop = (Number(r.overrunPop) || 0) > 0.15;
      if ((downshiftPop || overrunPop) && slot.popCd <= 0) {
        const groundY = py + 0.02;
        const count = 10;
        for (let j = 0; j < count; j++) {
          this._spawnPos.copy(this._rvPos)
            .addScaledVector(this._rvFwd, TAILPIPE[2]);
          this._spawnPos.y += 0.30 + TAILPIPE[1];
          const backSpd = 12.0 + Math.random() * 10.0;
          this._spawnVel.copy(this._rvFwd).multiplyScalar(-backSpd);
          this._spawnVel.addScaledVector(this._rvRight, (Math.random() - 0.5) * 1.1);
          this._spawnVel.y = 0.2 + (Math.random() - 0.3) * 0.8;
          const brightGold = (j % 3) === 0;
          this._spawnSpark(
            this._spawnPos,
            this._spawnVel,
            0.10 + Math.random() * 0.15,
            groundY,
            brightGold ? 6.8 : 5.8, brightGold ? 3.8 : 2.1, brightGold ? 0.85 : 0.20,
            2.8, 0.32, 0.03,
            7.2,
            true,
            0.0,
            true,
            0.65,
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
    latOffset = 0,
    trackHalfWidth = 6.0,
    sim = null,
    frozen = false,
    worldDtSec = null,
    onPit = null,
  }) {
    // Pause heat and particles with the replay, including in photo mode.
    // The live pre-start scene still has falling rain.
    const frame = Math.min(Math.max(dtSec || 0, 0), 0.05);
    const dt = frozen ? 0 : frame * (sim?.rate ?? 1);
    // Fires, smoke and sparks already in the air carry on behind the results screen (worldDtSec, only while frozen)
    const poolDt = frozen && worldDtSec > 0 ? Math.min(worldDtSec, 0.05) * (sim?.rate ?? 1) : dt;
    this._fxTime += poolDt;
    this._flameOuterMat.uniforms.uTime.value = this._fxTime;
    this._flameInnerMat.uniforms.uTime.value = this._fxTime;
    this._vortexMat.uniforms.uTime.value = this._fxTime;
    this._fireMat.uniforms.uTime.value = this._fxTime;
    if (this._sparkMat) this._sparkMat.uniforms.uTime.value = this._fxTime;
    this._up.set(0, 1, 0).applyQuaternion(carGroup.quaternion).normalize();
    this._fwd.set(0, 0, 1).applyQuaternion(carGroup.quaternion).normalize();
    this._right.set(1, 0, 0).applyQuaternion(carGroup.quaternion).normalize();
    this._lastCarPos.copy(carGroup.position);
    if (state?.linVel && Number.isFinite(state.linVel[0])) this._lastCarVel.set(state.linVel[0], state.linVel[1], state.linVel[2]);
    if (camera) {
      this._lastCamPos.copy(camera.position);
      this._hasLastPose = true;
    }

    // Keep spark ribbon inverse viewport updated cleanly (zero allocations)
    if (this._sparkMat && typeof window !== "undefined" && window.innerWidth > 0 && window.innerHeight > 0) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this._sparkMat.uniforms.uInvViewport.value.set(1 / (window.innerWidth * dpr), 1 / (window.innerHeight * dpr));
    }

    // Sync rear crimson rain-light scatter point (tight localized central crash-structure glow only;
    // keeps surrounding rear tire spray & rooster-tail mist authentic silver-white/cool-grey!)
    this._rainLightPos.set(0, TAIL_LAMP[1] + 0.38, TAIL_LAMP[2])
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
    let glow = 0; // what the one small lamp at the back of the car should give
    this._exhaustPos.set(TAILPIPE[0], TAILPIPE[1], TAILPIPE[2])
      .applyQuaternion(carGroup.quaternion)
      .add(carGroup.position);
    this.backfireGlow *= Math.exp(-14.5 * dt);
    this._plankSparkGlow *= Math.exp(-14.0 * dt);
    if (this._plankSparkGlow < 0.01) this._plankSparkGlow = 0;
    if (this.backfireGlow < 0.012) {
      this.backfireGlow = 0;
      this._flameGroup.visible = false;
    } else if (!frozen) {
      this._flameGroup.visible = true;
      this._flameGroup.position.copy(this._exhaustPos);
      this._flameGroup.quaternion.copy(carGroup.quaternion);

      const flicker = 0.86 + 0.28 * Math.random();
      const gScale = this.backfireGlow * flicker;
      // The plume breathes about the middle of the pipe
      for (let ni = 0; ni < this._flameNozzles.length; ni++) {
        const pipeWave = 0.88 + 0.20 * Math.sin(this._fxTime * (72.0 + ni * 31.0) + ni * 2.75);
        const pipeFlicker = (0.86 + 0.26 * Math.random()) * pipeWave;
        const rad = (0.82 + 0.30 * gScale) * (0.90 + 0.14 * pipeWave);
        const len = Math.max(0.55, (0.76 + 0.64 * gScale) * this._nozzleLenBias[ni] * pipeFlicker);
        this._flameNozzles[ni].scale.set(rad, rad, len);
        this._flameNozzles[ni].rotation.set(
          this._nozzlePitch[ni] + (Math.random() - 0.5) * 0.02,
          this._nozzleYaw[ni] + (Math.random() - 0.5) * 0.02,
          0,
        );
      }
      this._flameOuterMat.uniforms.uIntensity.value = Math.min(0.88, gScale * 0.92);
      this._flameInnerMat.uniforms.uIntensity.value = Math.min(0.94, gScale * 0.98);

      this._flameLight.color.setHex(0xff7a1e);
      this._flameLight.position.copy(this._exhaustPos)
        .addScaledVector(this._fwd, -0.42)
        .addScaledVector(this._up, 0.08);
      glow = (4.6 + 1.0 * Math.min(1.0, gScale)) * this.backfireGlow * flicker;

      // Continuously bleed 5-8 fiery-orange/crimson pinpoint embers along the active flame body (-0.08..-0.55 m)
      // to seamlessly bridge the flame tips and trailing turbulent ember cloud (zero dark gap!)
      if (this.backfireGlow > 0.22 && dt > 0) {
        const bleedCount = 5 + Math.floor(Math.min(1.0, (this.backfireGlow - 0.22) / 0.78) * 3.99);
        const groundY = carGroup.position.y - 0.35;
        for (let eb = 0; eb < bleedCount; eb++) {
          const alongFlame = 0.08 + Math.random() * 0.47; // -0.08..-0.55 m
          const backSpd = 1.5 + Math.random() * 9.5; // 1.5..11.0 m/s
          const spreadX = (Math.random() - 0.5) * 2.90; // ±1.45 m/s
          const spreadY = 0.12 + (Math.random() - 0.5) * 1.90; // ±0.95 m/s
          this._spawnPos.copy(this._exhaustPos)
            .addScaledVector(this._fwd, -alongFlame)
            .addScaledVector(this._right, (Math.random() - 0.5) * 0.085)
            .addScaledVector(this._up, (Math.random() - 0.5) * 0.045);
          this._spawnVel.set(0, 0, 0)
            .addScaledVector(this._fwd, -backSpd)
            .addScaledVector(this._right, spreadX)
            .addScaledVector(this._up, spreadY);
          const hotAmber = (eb % 3) === 0;
          this._spawnSpark(
            this._spawnPos,
            this._spawnVel,
            0.14 + Math.random() * 0.16,
            groundY,
            hotAmber ? 4.8 : 4.2, hotAmber ? 1.75 : 1.15, hotAmber ? 0.14 : 0.08,
            2.2, 0.20, 0.02,
            5.8,
            true,
            0.0, // carbon ember blackbody (fiery orange -> deep crimson)
            true,
            0.40 + Math.random() * 0.35,
            0.55,
          );
        }
      }
    }
    this.exhaustFlamePulse = Math.max(0, Math.min(1, this.backfireGlow));
    {
      const rpmNorm = Math.max(0, Math.min(1, (liveRpm - 1800) / 6800));
      const maxBrakeH = Math.max(this._brakeHeat[0], this._brakeHeat[1], this._brakeHeat[2], this._brakeHeat[3]);
      const spdPos = speed > 0 ? speed : 0;
      const speedHeatAtten = Math.exp(-spdPos / 24.0) * 0.82 + 0.14;
      const rawHeat = Math.min(
        1.0,
        (0.16 + 0.40 * rpmNorm + 0.28 * Math.max(0, throttle) + 0.65 * this.backfireGlow + 0.24 * maxBrakeH)
          * (1.0 - Math.min(0.65, wetness * 0.65))
          * speedHeatAtten,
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
      }
      this._exhaustHint.visible = exVis;
      this._feelRoad(carGroup, state.wheels);
      if (!exVis) this._exhaustHint.heat = 0;
      if (this.scene?.userData) {
        this.scene.userData.apexExhaustHint = this._exhaustHint;
      }
    }

    // ---- Update permanent crash-spark flash & flickering engine-bay fire PointLight
    this._wetness = wetness;
    this._updateWind(poolDt);
    this._updateWorldFires(poolDt);
    this._updateStains(poolDt);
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
      } else if (this._worldFireLightLevel > 0.02 && (!camera || camera.position.distanceToSquared(this._worldFireLightPos) < 90 * 90)) {
        // Reuse the single scene crash light for the nearest/biggest trackside fire (no new PointLight)
        const lv = this._worldFireLightLevel;
        const flk = 0.5
          + 0.22 * Math.sin(this._fxTime * 19.1)
          + 0.16 * Math.sin(this._fxTime * 37.3 + 0.7)
          + 0.12 * Math.random();
        this._crashLight.position.copy(this._worldFireLightPos);
        this._crashLight.color.setHex(0xff6a1a);
        this._crashLight.intensity = Math.min(6.5, (2.4 + 2.6 * lv) * (0.75 + 0.5 * flk));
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
    const effLatOffset = Number.isFinite(latOffset) && latOffset !== 0
      ? latOffset
      : (Number.isFinite(state?.latOffset) ? state.latOffset : 0);
    const effTrackHalfW = Number.isFinite(trackHalfWidth) && trackHalfWidth > 1.0 ? trackHalfWidth : 6.0;
    const offLineDist = Math.abs(effLatOffset);
    // Require real racing speed (>95 km/h) & genuine off-groove lateral offset so P4 standing-start grid launches stay spotless
    const marblesThresh = Math.max(2.9, effTrackHalfW * 0.44);
    const onMarblesZone = !offTrack && wetness < 0.35 && speed > 26.5 && offLineDist > marblesThresh;
    const offLineFrac = onMarblesZone
      ? Math.min(1.0, (offLineDist - marblesThresh) / Math.max(0.8, effTrackHalfW - marblesThresh))
      : 0;

    const brakeStomp = !frozen && (brake - this._prevBrake) > 0.25 && speed > 6.5;
    for (let i = 0; i < 4; i++) {
      const w = state.wheels[i];

      // Physically grounded kinetic-energy brake disc thermal model:
      // Negligible incandescence at very low 25 km/h stops; heavy high-speed braking rapidly drives
      // front rotors to glowing orange while gentle slow-speed radiant cooling preserves glow down to
      // 35-45 km/h apex speed and high-speed ram-air duct flow cools briskly on straightaway exit!
      const frontBias = i < 2 ? 1.55 : 0.92;
      const speedPos = speed > 0 ? speed : 0;
      const speedEnergy = Math.max(0, Math.min(1, (speedPos - 5.5) / 30));
      const brakeIn = brake > 0 ? (brake < 1 ? brake : 1) : 0;
      const heatGain = brakeIn * Math.pow(speedEnergy, 1.75) * frontBias * 4.4;
      const aeroRamCool = Math.min(0.65, Math.max(0, speedPos - 13) * 0.036);
      const cool = (0.14 + speedPos * 0.007 + aeroRamCool) * this._brakeHeat[i];
      this._brakeHeat[i] = Math.max(0, Math.min(1, this._brakeHeat[i] + (heatGain - cool) * dt));
      // Discs glow late and only after a long stop; _brakeHeat stays the value for the dash and the sound
      const hot = Math.max(0, (this._brakeHeat[i] - 0.6) / 0.4), seen = this._brakeGlow[i];
      this._brakeGlow[i] = seen + (hot * hot * (3 - 2 * hot) - seen) * (1 - Math.exp(-(hot > seen ? 0.95 * Math.min(1, speedPos / 45) : 0.9) * dt));
      wheelMeshes[i]?.userData?.setBrakeGlow?.(this._brakeGlow[i]);
      carGroup?.userData?.setCaliperGlow?.(i, this._brakeGlow[i]);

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
        this._hasPrevSmokePatch[i] = false;
        this._prevComp[i] = w.compression;
        continue;
      }

      const slipLat = Math.abs(w.slipAngle);
      if (slipLat > maxLatSlip) maxLatSlip = slipLat;
      const slipLon = Math.abs(w.slipRatio);
      const slipMag = Math.hypot(slipLat * 1.15, slipLon);
      const temp = sim?.tireTemp?.(i) ?? 78;

      // Detect sudden suspension compression spikes (kerb/bump strikes) & continuous high-speed aero-load plank bottoming
      if (dt > 0.0005 && loaded && !offTrack && speed > 26) {
        const dComp = (w.compression - this._prevComp[i]) / dt;
        const kerbHit = dComp > 0.72 && w.compression > 0.035;
        const bumpStrike = speed > 38 && dComp > 0.44 && w.compression > 0.034;
        const bottomOut = speed > 42 && w.compression > 0.112 && dComp > 0.18;
        if (kerbHit || bumpStrike || bottomOut) {
          const imp = Math.min(1.25, Math.max(dComp * 0.72, (w.compression - 0.075) * 8.5));
          if (imp > maxKerbImpulse) {
            maxKerbImpulse = imp;
            kerbSide = (i % 2 === 0) ? -1 : 1;
          }
        }
        if (speed > 48 && w.compression > 0.072) {
          const aeroLoad = Math.min(1.0, ((speed - 48) / 26) * 0.58 + ((w.compression - 0.072) / 0.055) * 0.75);
          if (aeroLoad > maxAeroBottom) maxAeroBottom = aeroLoad;
        }
      }
      this._prevComp[i] = w.compression;

      // Ground contact patch just above asphalt
      this._patch.set(w.pos[0], w.pos[1], w.pos[2]).addScaledVector(this._up, -(WHEEL_RADIUS - 0.016));

      // What this wheel stands on: a car half off the road tears up soil with two wheels, not four. Outside the
      // road only counts as soil when the car is not on the pit apron, which is paved.
      const edge = this._roadEdge ? this._roadEdge(this._patch.x, this._patch.z) : null;
      const soft = edge === null ? offTrack : (offTrack || (onPit === false && edge < 4)) && edge > (offTrack ? 0.15 : 1.0);

      // ---- Feathered crisp deep-charcoal skidmarks / deep gravel-trap furrow rut
      // (Normal wet driving leaves ZERO chalky barcode ribbons; track.js apexWakeClear handles physical puddle clearing!)
      const gravelFurrow = soft && loaded && speed > 2.5;
      const slipSkid = loaded && speed > 3.2 ? Math.max(0, (slipMag - 0.13) / 0.34) : 0;
      const furrowStrength = gravelFurrow ? Math.min(1.0, 0.56 + (speed - 4.0) / 26.0 + slipMag * 0.45) : 0;
      const skidIntensity = gravelFurrow
        ? Math.max(slipSkid, furrowStrength)
        : (wetness > 0.35 && slipSkid < 0.35)
          ? 0
          : slipSkid;

      if (skidIntensity > 0.025) {
        const tireWidthScale = i >= 2 ? 1.18 : 0.94;
        const slipWiden = 1.0 + Math.min(0.22, slipLat * 0.45);
        const halfW = gravelFurrow
          ? SKID_HALF_W * 1.32 * tireWidthScale
          : SKID_HALF_W * tireWidthScale * slipWiden;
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
            if (soft) {
              // Pressed-down soil under the tyre: faint, the torn ground itself is drawn by addTurfGouge
              this._cScratch.setHex(this._land.soil[2]);
              r = this._cScratch.r; g = this._cScratch.g; b = this._cScratch.b;
              alpha = Math.min(0.34, 0.12 + skidIntensity * 0.20) * (1 + 0.3 * wetness);
            } else if (wetness > 0.35) {
              // Subtle matte dark wet basalt rubber mark only under heavy wet lockup (zero chalky sheen!)
              r = 0.008; g = 0.010; b = 0.013;
              alpha = Math.min(0.04, skidIntensity * 0.05);
            } else {
              // Crisp deep-charcoal vulcanized rubber on dry asphalt with lockup stick-slip chatter striations
              const hotDark = Math.min(1, Math.max(0, (temp - 55) / 55));
              const isBrakeLock = w.slipRatio < -0.14;
              const chatter = isBrakeLock ? (0.84 + 0.16 * Math.sin(v1 * 12.5 + i * 1.7)) : 1.0;
              const lockContrast = isBrakeLock ? 1.18 : 0.96;
              r = 0.006 * (1 - 0.22 * hotDark);
              g = 0.007 * (1 - 0.22 * hotDark);
              b = 0.009 * (1 - 0.22 * hotDark);
              const baseA = skidIntensity * (0.86 + 0.12 * hotDark) * lockContrast;
              alpha = Math.min(0.94, (isBrakeLock ? Math.max(baseA, Math.min(0.88, skidIntensity * 1.45)) : baseA) * chatter);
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

      // ---- Off-line dark vulcanized rubber marbles / clag kick-up & dynamic tread clag pickup (reuses _pebblePool, zero allocs!)
      if (onMarblesZone && loaded) {
        this._tireMarbles[i] = Math.min(1.0, this._tireMarbles[i] + (0.52 + 0.46 * offLineFrac) * dt);
        this._marbleAcc[i] += dt;
        const isRearM = i >= 2;
        const mIntv = isRearM ? 0.020 : (0.036 - 0.012 * offLineFrac);
        if (this._marbleAcc[i] >= mIntv) {
          this._marbleAcc[i] = 0;
          const outSign = (i % 2 === 0) ? -1 : 1;
          const mBurst = isRearM ? (3 + Math.min(2, Math.floor(offLineFrac * 2.6 + Math.random() * 0.6))) : (offLineFrac > 0.30 ? 2 : 1);
          const groundY = this._patch.y + 0.012;
          for (let mb = 0; mb < mBurst; mb++) {
            this._spawnPos.copy(this._patch)
              .addScaledVector(this._fwd, -0.14 - Math.random() * 0.24)
              .addScaledVector(this._right, (Math.random() - 0.5) * 0.28)
              .addScaledVector(this._up, 0.03 + Math.random() * 0.11);
            const kickBack = (isRearM ? 3.2 : 1.6) + speed * (isRearM ? 0.28 : 0.16) + Math.random() * 2.8;
            const kickUp = (isRearM ? 1.9 : 1.0) + Math.min(3.8, speed * 0.088) + Math.random() * 1.9;
            const kickLat = outSign * (0.45 + Math.random() * 1.6) + (Math.random() - 0.5) * 1.9;
            this._spawnVel.set(0, 0, 0)
              .addScaledVector(this._fwd, -kickBack)
              .addScaledVector(this._right, kickLat)
              .addScaledVector(this._up, kickUp);
            const clagHex = RUBBER_MARBLE_COLORS[(Math.random() * RUBBER_MARBLE_COLORS.length) | 0];
            this._spawnPebble(this._spawnPos, this._spawnVel, groundY, clagHex, 0.90 + Math.random() * 0.75);
          }
        }
      } else if (!frozen && dt > 0 && loaded && speed > 4) {
        const cleanRate = (0.26 + Math.min(0.32, slipMag * 0.55)) * (1.0 + wetness * 0.5);
        this._tireMarbles[i] = Math.max(0.0, this._tireMarbles[i] - cleanRate * dt);
      }
      wheelMeshes[i]?.userData?.setTireMarbles?.(this._tireMarbles[i]);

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
            const kickBack = (isRear ? 2.6 : 1.4) + speed * (isRear ? 0.26 : 0.14) + Math.random() * 3.0;
            const kickUp = (isRear ? 2.2 : 1.1) + Math.min(4.6, speed * 0.11) + Math.random() * 2.4;
            const kickLat = outSign * (0.45 + Math.random() * 1.9) + (Math.random() - 0.5) * 2.4;
            this._spawnVel.set(0, 0, 0)
              .addScaledVector(this._fwd, -kickBack)
              .addScaledVector(this._right, kickLat)
              .addScaledVector(this._up, kickUp);
            const land = this._land, grassy = Math.random() < 0.28;
            const tint = grassy ? land.grass[(Math.random() * land.grass.length) | 0] : land.soil[(Math.random() * land.soil.length) | 0];
            this._spawnPebble(this._spawnPos, this._spawnVel, groundY, tint, slipMag > 0.3 && Math.random() < 0.25 ? 2.4 : 1.15);
          }
        }
      }

      // ---- Off-track plowed turf/dirt gouge decal stamping when sliding heavily off-track
      // A rolling wheel only bruises the grass; a sliding or locked one ploughs it open
      const plough = Math.min(1, Math.max(0, (slipMag - 0.10) / 0.45));
      if (gravelFurrow && (plough > 0.02 || wetness > 0.4)) {
        if (!this._hasLastGouge[i] || this._patch.distanceToSquared(this._lastGougePos[i]) >= 0.72) {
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
          const gWidth = 0.40 + Math.min(0.46, slipLat * 0.60 + slipLon * 0.14) + Math.random() * 0.10;
          const gLen = 1.55 + Math.random() * 0.75;
          this.addTurfGouge(this._patch, this._gougeDir, this._up, gWidth, gLen, wetness, 0.42 + 0.58 * plough);
          this._lastGougePos[i].copy(this._patch);
          this._hasLastGouge[i] = true;
        }
      } else {
        this._hasLastGouge[i] = false;
      }

      // ---- Carbon-carbon dark graphite brake-dust bursts from brake-duct vents across all 4 wheels (2x front bias + stomp burst)
      // A locked disc does not turn and grinds nothing off its pads; the dust would only leave dark holes in the smoke
      if (loaded && !soft && brake > 0.45 && speed > 6.5 && w.slipRatio > -0.3) {
        const isFrontDust = i < 2;
        this._brakeDustAcc[i] += dt;
        const dustIntv = isFrontDust
          ? (0.022 - Math.min(0.010, (brake - 0.45) * 0.018))
          : (0.044 - Math.min(0.020, (brake - 0.45) * 0.036));
        const dustBurst = brakeStomp ? (isFrontDust ? 3 : 2) : (this._brakeDustAcc[i] >= dustIntv ? 1 : 0);
        if (dustBurst > 0) {
          this._brakeDustAcc[i] = 0;
          const outSign = (i % 2 === 0) ? -1 : 1;
          for (let db = 0; db < dustBurst; db++) {
            this._spawnPos.set(w.pos[0], w.pos[1], w.pos[2])
              .addScaledVector(this._right, outSign * (0.16 + Math.random() * 0.06))
              .addScaledVector(this._up, -0.02 + Math.random() * 0.08)
              .addScaledVector(this._fwd, -0.04 - Math.random() * 0.10);
            const slipBack = 2.6 + speed * 0.092;
            const driftOut = outSign * (2.2 + Math.random() * 1.4);
            this._spawnVel.set(
              this._right.x * driftOut - this._fwd.x * slipBack + (Math.random() - 0.5) * 0.55,
              0.22 + Math.random() * 0.52,
              this._right.z * driftOut - this._fwd.z * slipBack + (Math.random() - 0.5) * 0.55,
            );
            this._spawnSmoke(
              this._spawnPos,
              this._spawnVel,
              0.13 + Math.random() * 0.04,
              0.56 + Math.random() * 0.12,
              0.36 + Math.random() * 0.16,
              Math.random() > 0.45 ? 0x262932 : 0x343842,
              Math.min(0.76, (isFrontDust ? 0.58 : 0.48) + (brake - 0.45) * 0.34),
              3.05,
              0.14,
              1.12,
              this._patch.y,
            );
          }
        }
      }

      // ---- Per-wheel volumetric particle emission (continuous lockup smoke ribbon, gravel roost, wet spray)
      this._emitAcc[i] += dt;
      const frontBrakeLock = i < 2 && brake > 0.25 && speed > 5 && (w.slipRatio < -0.14 || slipMag > 0.22);
      const heavyLock = w.slipRatio < -0.14 || slipMag > 0.36 || frontBrakeLock;
      const smoking = loaded && !soft && wetness < 0.42 && (slipMag > 0.20 || frontBrakeLock) && speed > 4.5;
      const spraying = !smoking && loaded && !soft && wetness > 0.32 && speed > 6.0;
      // Smoke and spray are laid down by the metre, not by the picture: the trail has no gaps at 30 pictures a second
      let laid = 0, way = 0;
      if (smoking || spraying) {
        way = speed * dt;
        const crowd = 1 + Math.max(0, this._smokeMesh.count - PUFFS_WISHED) / 110;
        const gap = crowd * (smoking ? TRAIL_STEP * (i < 2 ? 1 : 1.6) : Math.max(0.16, speed / 190) * (i < 2 ? 3 : 1));
        // From where the wheel was in the last picture, unless the car has been put somewhere else
        const along = this._hasPrevSmokePatch[i] && this._patch.distanceToSquared(this._prevSmokePatch[i]) < 144;
        this._smokeSegStart.copy(along ? this._prevSmokePatch[i] : this._patch);
        const total = this._trailLeft[i] + way;
        laid = Math.min(TRAIL_MAX, Math.floor(total / gap));
        this._trailLeft[i] = total > gap * (TRAIL_MAX + 1) ? 0 : total - laid * gap;
        this._prevSmokePatch[i].copy(this._patch);
        this._hasPrevSmokePatch[i] = true;
      } else {
        this._hasPrevSmokePatch[i] = false;
        this._trailLeft[i] = 0;
      }
      if (smoking) {
        const hot = Math.min(1, Math.max(0, (temp - 50) / 55));
        const slip = Math.min(1, Math.max(0, (slipMag - 0.20) / 0.42));
        const lock = heavyLock
          ? Math.min(1, Math.max((Math.abs(w.slipRatio) - 0.12) / 0.40, (slipMag - 0.34) / 0.40, frontBrakeLock ? Math.min(1, (brake - 0.25) / 0.5) * 0.9 : 0))
          : 0;
        const strong = Math.max(lock, slip * 0.7), outSign = i % 2 === 0 ? -1 : 1, isFront = i < 2;
        for (let s = 0; s < laid; s++) {
          this._spawnPos.lerpVectors(this._smokeSegStart, this._patch, (s + Math.random() * 0.6 + 0.2) / laid)
            .addScaledVector(this._right, outSign * (isFront ? 0.10 : 0.02) + (Math.random() - 0.5) * 0.12)
            .addScaledVector(this._up, 0.14);
          // Some puffs stay and grow into the cloud that hangs over the road, the others only fill the first metres
          const stays = this._trailCount[i]++ % (isFront ? 2 : 4) === 0;
          const carry = (0.10 + 0.10 * lock) * speed, side = outSign * (isFront ? 0.5 + lock * 0.7 : 0.25);
          this._spawnVel.set(
            this._fwd.x * carry + this._right.x * side + (Math.random() - 0.5) * 0.4,
            0.48 + Math.random() * 0.22 + hot * 0.12 + lock * 0.18,
            this._fwd.z * carry + this._right.z * side + (Math.random() - 0.5) * 0.4,
          );
          const tone = Math.random();
          const p = this._spawnSmoke(
            this._spawnPos, this._spawnVel,
            0.56 + strong * 0.2,
            stays ? 3.2 + strong * 1.1 + Math.random() * 0.4 : 1.5 + strong * 0.4,
            stays ? 1.3 + strong * 1.1 + Math.random() * 0.2 : 0.34 + Math.random() * 0.08,
            tone > 0.5 ? 0xedebe8 : (tone > 0.2 ? 0xe3e1df : 0xd6d5d4),
            (stays ? 0.17 : 0.12) + 0.05 * strong,
            2.5, 0.16, 1.0, this._patch.y,
          );
          p.rise = 0.04 / p.life; // it is there at once, at the tyre
        }
      } else if (loaded && soft && speed > 4.0 && wetness < 0.5 && this._emitAcc[i] > 0.034) {
        // 2. Dust torn off dry ground: a low sheet that hangs behind the car and drifts off with the wind
        this._emitAcc[i] = 0;
        const spdF = Math.min(1, speed / 35);
        this._spawnVel.set(
          (Math.random() - 0.5) * 2.2 - this._fwd.x * (2.6 + speed * 0.12),
          1.35 + Math.random() * (1.8 + spdF * 1.2),
          (Math.random() - 0.5) * 2.2 - this._fwd.z * (2.6 + speed * 0.12),
        );
        this._spawnSmoke(
          this._patch,
          this._spawnVel,
          0.26,
          1.7 + spdF * 1.5 + plough * 0.8,
          0.95 + Math.random() * 0.9 + spdF * 0.7,
          this._land.dust[Math.random() > 0.4 ? 0 : 1],
          (0.20 + 0.16 * spdF + 0.10 * plough) * (1 - wetness * 1.6),
          1.7,
          -0.55,
          1.0,
          this._patch.y,
        );
      } else if (spraying && laid) {
        // 3. Water off the tyres: low sheets behind each wheel, and behind the rear wing a tall curtain that climbs
        const sprayV = Math.min(1, (speed - 6.0) / 36);
        const isRear = i >= 2;
        const outSign = (i % 2 === 0) ? -1 : 1;
        for (let b = 0; b < laid; b++) {
          const kind = this._trailCount[i]++ % 4;
          const isUpperCurtain = isRear && kind >= 2;
          const isMidWake = isRear && kind === 1;
          if (isUpperCurtain) {
            this._spawnPos.copy(carGroup.position)
              .addScaledVector(this._fwd, -(1.94 + Math.random() * 0.78))
              .addScaledVector(this._right, outSign * (0.10 + Math.random() * 0.68) + (Math.random() - 0.5) * 0.34)
              .addScaledVector(this._up, 0.34 + Math.random() * 1.31); // climbs cleanly through y = 0.34..1.65 m!
          } else {
            const latSpread = outSign * (0.04 + Math.random() * (isRear ? 0.22 : 0.14))
              + (Math.random() - 0.5) * (isRear ? 0.30 : 0.16);
            const aftOff = isRear ? (0.08 + (isMidWake ? 0.24 : 0.0) + Math.random() * 0.44) : (0.08 + Math.random() * 0.24);
            this._spawnPos.copy(this._patch)
              .addScaledVector(this._fwd, -aftOff)
              .addScaledVector(this._right, latSpread)
              .addScaledVector(this._up, 0.10 + Math.random() * (isMidWake ? 0.98 : (isRear ? 0.52 : 0.26)));
          }
          this._segDir.subVectors(this._patch, this._smokeSegStart);
          this._spawnPos.addScaledVector(this._segDir, -(1 - (b + Math.random()) / laid));
          const jetBack = (isRear ? 4.4 : 3.0) + speed * (isUpperCurtain ? 0.14 : 0.17) + (Math.random() - 0.5) * 1.6;
          const jetLat = isUpperCurtain
            ? outSign * (0.18 + sprayV * 0.45) + (Math.random() - 0.5) * (1.45 + sprayV * 0.95)
            : outSign * ((isRear ? 0.26 : 0.22) + sprayV * 0.48) + (Math.random() - 0.5) * (isRear ? 1.35 : 0.85);
          const jetUp = isUpperCurtain
            ? ((1.9 + sprayV * 2.2) + Math.random() * 1.2) * (0.25 + 0.85 * Math.random())
            : (isRear ? (0.8 + sprayV * 1.1) : (0.7 + sprayV * 0.8)) + Math.random() * 0.8;
          this._spawnVel.set(
            this._right.x * jetLat - this._fwd.x * jetBack,
            jetUp,
            this._right.z * jetLat - this._fwd.z * jetBack,
          );
          const dropletTint = Math.random() > 0.42 ? 0xf0f6fc : (Math.random() > 0.45 ? 0xe2ecf6 : 0xd6e2ee);
          const sprayAlpha = (isUpperCurtain
            ? (0.15 + 0.08 * sprayV)
            : (isRear ? (0.20 + 0.10 * sprayV) : (0.09 + 0.05 * sprayV))) * wetness;
          const drop = this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            isRear ? (0.52 + Math.random() * 0.2) : (0.18 + Math.random() * 0.08),
            isRear ? (2.1 + sprayV * 1.1) : (0.78 + sprayV * 0.42),
            isRear ? 0.8 + sprayV * 0.45 + Math.random() * 0.35 : 0.36 + Math.random() * 0.18,
            dropletTint,
            sprayAlpha,
            isRear ? 1.28 : 1.75,
            isUpperCurtain ? 1.15 : (isRear ? 0.88 : -0.35),
            isRear ? (1.42 + Math.random() * 0.42) : (1.28 + Math.random() * 0.22),
            this._patch.y,
          );
          drop.rise = 0.05 / drop.life;
        }
      }
    }
    this._prevBrake = brake;

    // Trigger kerb / floor-plank bottoming titanium spark burst & continuous high-speed aero-load shower
    if (!frozen && maxKerbImpulse > 0.15 && this._kerbSparkCd <= 0) {
      this._emitKerbSparks(carGroup, kerbSide, speed, maxKerbImpulse);
      this._kerbSparkCd = 0.048;
    }
    if (!frozen && maxAeroBottom > 0.05) {
      this._plankSparkAcc += dt;
      const plankIntv = 0.020 - maxAeroBottom * 0.010;
      if (this._plankSparkAcc >= plankIntv) {
        this._plankSparkAcc = 0;
        const groundY = carGroup.position.y - 0.34;
        const streamCnt = Math.max(12, Math.min(22, Math.round(12 + maxAeroBottom * 10)));
        this._plankSparkGlow = Math.min(1.0, Math.max(this._plankSparkGlow, 0.58 + maxAeroBottom * 0.42));
        for (let k = 0; k < streamCnt; k++) {
          // Two physical populations matching _emitKerbSparks: 55% floor-slap bounce sparks + 45% diffuser wake vortex sparks
          const isFloorSlap = (k % 20) < 11;
          const latOff = (Math.random() - 0.5) * (isFloorSlap ? 0.36 : 0.54);
          this._spawnPos.set(
            latOff,
            isFloorSlap ? (-0.25 - Math.random() * 0.06) : (-0.18 - Math.random() * 0.06),
            isFloorSlap ? (-0.85 - Math.random() * 0.95) : (-0.60 - Math.random() * 1.05),
          ).applyQuaternion(carGroup.quaternion).add(carGroup.position);
          const worldFwdSpd = speed > 10
            ? (speed * (isFloorSlap ? 0.56 : 0.64) - (isFloorSlap ? (7.5 + Math.random() * 5.5) : (5.5 + Math.random() * 4.5)))
            : -(isFloorSlap ? (10.5 + Math.random() * 6.5) : (8.0 + Math.random() * 5.5));
          const outDir = Math.abs(latOff) > 0.04 ? (latOff >= 0 ? 1 : -1) : ((k & 1) ? 1 : -1);
          const latSpd = isFloorSlap
            ? (Math.random() - 0.5) * 3.0
            : (outDir * (1.8 + Math.random() * 2.8));
          const upSpd = isFloorSlap
            ? (-0.5 - Math.random() * 2.1)
            : (0.5 + Math.random() * 2.2);
          this._spawnVel.set(0, 0, 0)
            .addScaledVector(this._fwd, worldFwdSpd)
            .addScaledVector(this._right, latSpd)
            .addScaledVector(this._up, upSpd);
          this._spawnSpark(
            this._spawnPos,
            this._spawnVel,
            isFloorSlap ? (0.18 + Math.random() * 0.16) : (0.20 + Math.random() * 0.16),
            groundY,
            6.5, 5.2, 2.4,
            3.6, 0.24, 0.02,
            isFloorSlap ? 26.0 : 16.5,
            false,
            1.0,
            false,
            isFloorSlap ? (0.74 + Math.random() * 0.28) : (0.78 + Math.random() * 0.34),
            isFloorSlap ? 0.15 : 1.0,
          );
        }
      }
    }

    // Update pre-allocated underbody spark bounce decal + opportunistic warm-orange _flameLight (0 extra lights!)
    if (this._sparkBounceMesh) {
      if (this._plankSparkGlow > 0.02) {
        const sparkFlicker = frozen ? 1.0 : (0.78 + 0.44 * Math.random());
        const glowAmt = Math.min(1.0, this._plankSparkGlow * sparkFlicker);
        this._plankPos.set(0, -0.31, -1.30).applyQuaternion(carGroup.quaternion).add(carGroup.position);
        this._sparkBounceMesh.position.copy(this._plankPos);
        this._sparkBounceMesh.quaternion.copy(carGroup.quaternion);
        this._sparkBounceMesh.material.opacity = Math.min(0.95, glowAmt * (0.72 + 0.23 * wetness));
        this._sparkBounceMesh.visible = true;
        if (this.backfireGlow < 0.05) {
          this._flameLight.color.setRGB(1.0, 0.52, 0.16);
          this._flameLight.position.set(0, -0.08, HUB_R - 0.45).applyQuaternion(carGroup.quaternion).add(carGroup.position);
          glow = 3.8 * glowAmt;
        }
      } else {
        this._sparkBounceMesh.visible = false;
        this._sparkBounceMesh.material.opacity = 0;
      }
      // By day the sun drowns it
      glow *= 0.16 + 0.84 * Math.max(WORLD_ATMO.uNightDarken.value, 0.3 * WORLD_ATMO.uNightLampStrength.value);
      const lamp = this._flameLight, next = lamp.intensity + (glow - lamp.intensity) * (1 - Math.exp(-24 * dt));
      if (!frozen) lamp.intensity = next < 0.004 ? 0 : next;
    }

    // ---- Rear-wing tip gossamer condensation vortices anchored strictly to real upper endplate tips (WING_TIP)
    {
      const speedNorm = Math.min(1, Math.max(0, (speed - 32) / 30));
      const wetDrive = wetness > 0.30 ? Math.min(1, (wetness - 0.30) / 0.45) * 1.0 : 0;
      const slipDrive = maxLatSlip > 0.40 ? Math.min(1, (maxLatSlip - 0.40) / 0.40) * 0.65 : 0;
      const rawStrength = speed > 32 && (wetness > 0.30 || maxLatSlip > 0.40)
        ? Math.min(0.16, Math.max(wetDrive, slipDrive) * (0.06 + 0.10 * speedNorm))
        : 0;
      const emitStrength = !frozen ? rawStrength : 0;

      // Advance existing vortex trail nodes & shift new tip sample every ~5 ms
      let shiftNodes = false;
      if (!frozen && dt > 0) {
        this._vortexSampleAcc += dt;
        if (this._vortexSampleAcc >= 0.005) {
          this._vortexSampleAcc = 0;
          shiftNodes = true;
        }
      }

      // Terminate vortex cleanly ~2.8-3.0 m straight aft along the car's wake (zero banana curl!)
      const maxLife = Math.min(0.12, 3.0 / Math.max(16, speed));
      if (rawStrength > 0.02 && !offTrack && !this._vortexTrails[0][0].active && !this._vortexTrails[1][0].active) {
        const trailStep = 2.8 / VORTEX_SEGS;
        for (let side = 0; side < 2; side++) {
          const sign = side === 0 ? -1 : 1;
          const trail = this._vortexTrails[side];
          this._vortexTip.set(sign * WING_TIP[0], WING_TIP[1], WING_TIP[2])
            .applyQuaternion(carGroup.quaternion)
            .add(carGroup.position);
          for (let k = 0; k < VORTEX_NODES; k++) {
            const frac = k / VORTEX_SEGS;
            const node = trail[k];
            node.active = true;
            node.age = frac * maxLife * 0.90;
            node.strength = rawStrength;
            node.pos.copy(this._vortexTip)
              .addScaledVector(this._fwd, -k * trailStep)
              .addScaledVector(this._up, frac * 0.025);
            node.vel.set(0, 0, 0)
              .addScaledVector(this._up, 0.08)
              .addScaledVector(this._fwd, -0.35);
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

        this._vortexTip.set(sign * WING_TIP[0], WING_TIP[1], WING_TIP[2])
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
              // Stream straight aft along wake with gentle +0.08 m/s upwash (zero cumulative lateral banana curve!)
              head.vel.set(0, 0, 0)
                .addScaledVector(this._up, 0.08)
                .addScaledVector(this._fwd, -0.35);
              head.age = 0;
              head.strength = emitStrength;
            } else {
              head.active = false;
              head.strength = 0;
            }
          } else if (emitStrength > 0.01 && trail[0].active) {
            // Pin head strictly to exact moving rear-wing endplate corner every frame
            trail[0].pos.copy(this._vortexTip);
            trail[0].strength = emitStrength;
          }

          // Advect nodes straight aft along wake with gentle +0.08 m/s upwash only
          for (let k = 1; k < VORTEX_NODES; k++) {
            const node = trail[k];
            if (!node.active) continue;
            node.age += dt;
            if (node.age >= maxLife) {
              node.active = false;
              continue;
            }
            node.pos.addScaledVector(node.vel, dt);
          }
        }

        // Build narrow camera-facing billboarded ribbon quads with subtle zero-drift helix (0.015->0.055 m)
        for (let k = 0; k < VORTEX_SEGS; k++) {
          const n0 = trail[k];
          const n1 = trail[k + 1];
          if (!n0.active || !n1.active) continue;
          const af0 = Math.min(1, n0.age / maxLife);
          const af1 = Math.min(1, n1.age / maxLife);
          const hr0 = k === 0 ? 0 : (0.015 + 0.040 * af0);
          const hr1 = 0.015 + 0.040 * af1;
          const ph0 = af0 * 14.0 - this._fxTime * 28.0 + side * Math.PI;
          const ph1 = af1 * 14.0 - this._fxTime * 28.0 + side * Math.PI;
          this._vortexP0.copy(n0.pos)
            .addScaledVector(this._right, Math.cos(ph0) * hr0 * sign)
            .addScaledVector(this._up, Math.sin(ph0) * hr0);
          this._vortexP1.copy(n1.pos)
            .addScaledVector(this._right, Math.cos(ph1) * hr1 * sign)
            .addScaledVector(this._up, Math.sin(ph1) * hr1);

          this._segDir.copy(this._vortexP1).sub(this._vortexP0);
          const dSq = this._segDir.lengthSq();
          if (dSq < 1e-6 || dSq > 25) continue;
          this._segDir.divideScalar(Math.sqrt(dSq));

          this._vortexToCam.copy(camera.position).sub(this._vortexP0);
          this._vortexSideA.crossVectors(this._segDir, this._vortexToCam);
          if (this._vortexSideA.lengthSq() < 1e-6) this._vortexSideA.copy(this._up);
          else this._vortexSideA.normalize();

          const u0 = k / VORTEX_SEGS;
          const u1 = (k + 1) / VORTEX_SEGS;
          const w0 = 0.012 + u0 * 0.030;
          const w1 = 0.012 + u1 * 0.030;
          this._vortexSideB.copy(this._vortexSideA).multiplyScalar(w1);
          this._vortexSideA.multiplyScalar(w0);

          const a0 = n0.strength * Math.max(0, 1 - af0);
          const a1 = n1.strength * Math.max(0, 1 - af1);

          const po = vortexQuadCount * 18;
          const uo = vortexQuadCount * 12;
          const ao = vortexQuadCount * 6;
          vortexQuadCount++;

          const ax = this._vortexP0.x - this._vortexSideA.x, ay = this._vortexP0.y - this._vortexSideA.y, az = this._vortexP0.z - this._vortexSideA.z;
          const bx = this._vortexP0.x + this._vortexSideA.x, by = this._vortexP0.y + this._vortexSideA.y, bz = this._vortexP0.z + this._vortexSideA.z;
          const cx = this._vortexP1.x - this._vortexSideB.x, cy = this._vortexP1.y - this._vortexSideB.y, cz = this._vortexP1.z - this._vortexSideB.z;
          const dx = this._vortexP1.x + this._vortexSideB.x, dy = this._vortexP1.y + this._vortexSideB.y, dz = this._vortexP1.z + this._vortexSideB.z;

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

      // Subtle trailing condensation micro-puffs off both real rear-wing endplate tips (WING_TIP)
      if (emitStrength > 0.03 && !frozen) {
        this._vortexPuffAcc += dt;
        if (this._vortexPuffAcc >= 0.044) {
          this._vortexPuffAcc = 0;
          for (let s = 0; s < 2; s++) {
            const sign = s === 0 ? -1 : 1;
            this._spawnPos.set(sign * WING_TIP[0] + (Math.random() - 0.5) * 0.06, WING_TIP[1] + (Math.random() - 0.5) * 0.05, WING_TIP[2] - 0.02)
              .applyQuaternion(carGroup.quaternion)
              .add(carGroup.position);
            this._spawnVel.set(0, 0, 0)
              .addScaledVector(this._fwd, -(1.8 + speed * 0.04))
              .addScaledVector(this._right, (Math.random() - 0.5) * 0.28)
              .addScaledVector(this._up, 0.12 + (Math.random() - 0.5) * 0.18);
            this._spawnSmoke(
              this._spawnPos,
              this._spawnVel,
              0.06,
              0.24,
              0.18 + Math.random() * 0.07,
              0xeaf4ff,
              emitStrength * 0.22,
              3.2,
              0.10,
              1.12,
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

    // ---- Tier-2 tall, velocity-sheared central diffuser + rear-wing aerodynamic mist curtain (y = 0.12..1.70 m climbing into rear-wing upwash, 10-16 m wake!)
    if (!frozen && wetness > 0.35 && !offTrack && speed > 8.0) {
      this._diffuserAcc += dt;
      if (this._diffuserAcc > 0.006) {
        this._diffuserAcc = 0;
        const sprayV = Math.min(1, (speed - 8.0) / 38);
        const hiSpdBoost = Math.max(0, Math.min(1, (speed - 24.0) / 14.9)); // full +22% opacity at 140+ km/h (38.9 m/s)
        const opacityMult = 1.0 + 0.22 * hiSpdBoost;
        // 4 overlapping velocity-sheared mist veil sheets/tick across x = ±0.76 m, y = 0.12..1.70 m
        for (let s = 0; s < 4; s++) {
          const vSign = s === 0 ? -1 : (s === 3 ? 1 : (s === 1 ? -0.35 : 0.35));
          const baseLat = vSign * (0.12 + Math.random() * 0.62) + (Math.random() - 0.5) * 0.22;
          const turbLat = (Math.random() - 0.5) * 1.05;
          const spawnY = 0.12 + Math.random() * 1.58; // anchors diffuser floor up past 1.45 m rear-wing upwash
          this._spawnPos.set(baseLat, spawnY, -1.98 - Math.random() * 0.85)
            .applyQuaternion(carGroup.quaternion)
            .add(carGroup.position);
          const jetBack = 4.6 + speed * (0.14 + Math.random() * 0.08);
          const jetLat = vSign * (0.24 + sprayV * 0.52) + turbLat * 1.35;
          const jetUp = (2.65 + sprayV * 3.75 + Math.random() * 1.25) * (0.06 + 1.34 * Math.random()); // a curtain that stands on the road, not a cloud above it
          this._spawnVel.set(
            this._right.x * jetLat - this._fwd.x * jetBack,
            jetUp,
            this._right.z * jetLat - this._fwd.z * jetBack,
          );
          const mistTint = Math.random() > 0.40 ? 0xf2f7fd : (Math.random() > 0.45 ? 0xe4eef8 : 0xd6e2ee);
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            0.34 + Math.random() * 0.16,
            2.35 + sprayV * 1.45 * (0.84 + Math.random() * 0.30),
            0.68 + Math.random() * 0.36,
            mistTint,
            (0.095 + 0.135 * sprayV) * opacityMult * wetness,
            1.28,
            1.35,
            1.44 + Math.random() * 0.40,
          );
        }
      }
    }

    // ---- One-shot tall velocity-sheared rooster-tail mist curtain pre-seed (10-16 m trailing wake!)
    if (!frozen && wetness > 0.45 && speed > 7 && !offTrack && this._smokeMesh.count === 0) {
      let hasLive = false;
      for (let i = this._smokeSpan.first; i < this._smokeSpan.end; i++) {
        if (this._smokePool[i].alive) { hasLive = true; break; }
      }
      if (!hasLive) {
        const sprayV = Math.min(1, (speed - 6.0) / 36);
        const wakeLen = Math.min(16.0, Math.max(10.0, 5.5 + speed * 0.24));
        // 4 wheel turbulent spray + tall velocity-sheared dual-rear-tire mist curtain
        for (let wi = 0; wi < 4; wi++) {
          const w = state.wheels[wi];
          const isRear = wi >= 2;
          const outSign = (wi % 2 === 0) ? -1 : 1;
          const steps = isRear ? 24 : 7;
          for (let s = 0; s < steps; s++) {
            const frac = (s + 0.08) / steps;
            const h1 = Math.sin(s * 12.9898 + wi * 78.233) * 43758.5453;
            const r1 = h1 - Math.floor(h1);
            const h2 = Math.sin(s * 39.346 + wi * 11.135) * 24634.6345;
            const r2 = h2 - Math.floor(h2);
            const back = (isRear ? 0.08 : 0.10) + frac * wakeLen * (isRear ? 0.98 : 0.42) + (r1 - 0.5) * 0.42;
            const lift = Math.max(0.10, (isRear ? (0.36 + (1.35 + sprayV * 1.65) * Math.pow(frac, 0.62)) : (0.18 + sprayV * 0.48 * frac)) + (r2 - 0.30) * 0.46);
            const spread = outSign * (0.06 + frac * (isRear ? 0.95 : 0.34)) + (r1 - 0.5) * (isRear ? (0.48 + frac * 1.05) : 0.38);
            this._spawnPos.set(w.pos[0], w.pos[1], w.pos[2])
              .addScaledVector(this._up, -(WHEEL_RADIUS - 0.06) + lift)
              .addScaledVector(this._fwd, -back)
              .addScaledVector(this._right, spread);
            const jetBack = (isRear ? 4.6 : 3.2) + speed * 0.15;
            this._spawnVel.set(
              this._right.x * (outSign * (0.42 + sprayV * 0.52) + (r2 - 0.5) * 1.6) - this._fwd.x * jetBack,
              (isRear ? (2.55 + sprayV * 2.40) : 0.85) * (1.0 - frac * 0.25),
              this._right.z * (outSign * (0.42 + sprayV * 0.52) + (r2 - 0.5) * 1.6) - this._fwd.z * jetBack,
            );
            const life = isRear ? 0.78 : 0.38;
            const idx = this._smokeCursor;
            this._spawnSmoke(
              this._spawnPos,
              this._spawnVel,
              isRear ? (0.32 + r1 * 0.14) : 0.18,
              isRear ? (1.90 + sprayV * 0.95) : (0.68 + sprayV * 0.34),
              life,
              (s & 1) ? 0xf0f6fc : 0xe0eaf5,
              (isRear ? (0.095 + 0.062 * sprayV) : (0.068 + 0.044 * sprayV)) * wetness,
              isRear ? 1.28 : 1.75,
              isRear ? 0.95 : -0.35,
              isRear ? (1.44 + r2 * 0.38) : (1.26 + r2 * 0.20),
            );
            this._smokePool[idx].age = frac * life * 0.68;
          }
        }
        // Central high-streaming velocity-sheared diffuser + rear-wing rooster-tail mist curtain (climbing past 1.45 m upwash, 10-16 m wake!)
        const hiSpdBoost = Math.max(0, Math.min(1, (speed - 24.0) / 14.9));
        const opacityMult = 1.0 + 0.22 * hiSpdBoost;
        const diffSteps = 54;
        for (let s = 0; s < diffSteps; s++) {
          const frac = (s + 0.06) / diffSteps;
          const h1 = Math.sin(s * 27.183 + 1.7) * 43758.5453;
          const r1 = h1 - Math.floor(h1);
          const h2 = Math.sin(s * 61.719 + 4.3) * 24634.6345;
          const r2 = h2 - Math.floor(h2);
          const vSign = (s % 3 === 0) ? -1 : ((s % 3 === 2) ? 1 : 0);
          const back = 0.08 + frac * wakeLen + (r1 - 0.5) * 0.50;
          const lift = 0.12 + (1.55 + sprayV * 1.35) * 1.25 * Math.pow(frac, 0.56) * (0.68 + 0.56 * r2);
          const lat = vSign * (0.14 + 0.56 * r1) + (r2 - 0.5) * (0.50 + frac * 1.30);
          this._spawnPos.set(lat, lift, -2.02 - back)
            .applyQuaternion(carGroup.quaternion)
            .add(carGroup.position);
          const jetBack = 4.6 + speed * 0.15;
          this._spawnVel.set(
            this._right.x * (vSign * (0.26 + sprayV * 0.46) + (r1 - 0.5) * 1.5) - this._fwd.x * jetBack,
            ((2.85 + sprayV * 2.55) * (1.0 - frac * 0.24) + (r2 - 0.3) * 0.75) * 1.25,
            this._right.z * (vSign * (0.26 + sprayV * 0.46) + (r1 - 0.5) * 1.5) - this._fwd.z * jetBack,
          );
          const life = 0.84;
          const idx = this._smokeCursor;
          this._spawnSmoke(
            this._spawnPos,
            this._spawnVel,
            0.34 + r1 * 0.14,
            2.20 + sprayV * 1.12 * (0.82 + r2 * 0.30),
            life,
            (s % 3 === 0) ? 0xf2f7fd : ((s & 1) ? 0xe6f0fa : 0xd8e4f0),
            (0.095 + 0.135 * sprayV) * opacityMult * wetness,
            1.28,
            1.31,
            1.44 + r2 * 0.38,
          );
          this._smokePool[idx].age = frac * life * 0.68;
        }
      }
    }

    // ---- Advance volumetric smoke / gravel / billowing wet rooster-tail spray (zero GC, true alpha fade)
    // Keep the simulation ring but submit a dense prefix of live instances.
    // Expired particles never reach the renderer and empty pools cost no draws.
    let smokeCount = 0;
    const wind = this._wind;
    const SCOL = this._smokeColArr;
    const SMETA = this._smokeMetaArr;
    for (let i = this._smokeSpan.first; i < this._smokeSpan.end; i++) {
      const p = this._smokePool[i];
      if (!p.alive) continue;
      p.age += poolDt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      const u = p.age / p.life;
      // Gentle aerodynamic wake curl turbulence breaks up symmetric twin-blob look
      const curlT = p.curlPhase + p.age * 3.4;
      const wakeAmp = p.aspect > 1.2 ? 0.12 : 0.42 * (1.0 - 0.55 * u);
      p.vel.x += Math.cos(curlT) * wakeAmp * poolDt;
      p.vel.z += Math.sin(curlT * 1.17) * wakeAmp * poolDt;
      p.vel.y += p.vyAccel * poolDt;
      const damp = Math.max(0, 1 - p.drag * poolDt);
      if (p.wind > 0) {
        // The air slows a puff to its own speed, which is higher clear of the ground
        const w = p.wind * Math.min(1.5, 0.35 + Math.max(0, p.pos.y - p.groundY) * 0.16);
        p.vel.x = wind.x * w + (p.vel.x - wind.x * w) * damp;
        p.vel.z = wind.z * w + (p.vel.z - wind.z * w) * damp;
        p.vel.y *= damp;
      } else {
        p.vel.multiplyScalar(damp);
      }
      p.pos.addScaledVector(p.vel, poolDt);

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
        p.rot += p.spin * poolDt;
        this._qSpin.setFromAxisAngle(this._zAxis, p.rot);
        this._q.multiplyQuaternions(camera.quaternion, this._qSpin);
        this._m4.compose(p.pos, this._q, this._s.set(sz * p.aspect, sz, 1));
      }
      this._smokeMesh.setMatrixAt(smokeCount, this._m4);

      const fadeIn = Math.min(1, u / p.rise);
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
    this._smokeSpan.trim(this._smokePool);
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
    for (let i = this._fireSpan.first; i < this._fireSpan.end; i++) {
      const f = this._firePool[i];
      if (!f.alive) continue;
      f.age += poolDt;
      if (f.age >= f.life) {
        f.alive = false;
        continue;
      }
      const u = f.age / f.life;
      f.vel.y += (f.world ? 1.4 : 3.2) * poolDt;
      const damp = Math.max(0, 1 - (f.world ? 1.6 : 2.6) * poolDt);
      f.vel.multiplyScalar(damp);
      f.pos.addScaledVector(f.vel, poolDt);

      const sz = f.size0 + (f.size1 - f.size0) * Math.sqrt(u);
      f.rot += f.spin * poolDt;
      if (f.world) {
        // A flame stands on its foot and turns to the viewer about the vertical, leaning with the wind
        const cx = camera.position.x - f.pos.x, cz = camera.position.z - f.pos.z;
        const yaw = Math.atan2(cx, cz);
        const lean = -(wind.x * Math.cos(yaw) - wind.z * Math.sin(yaw)) * 0.085;
        this._q.setFromAxisAngle(this._worldUp, yaw);
        this._qSpin.setFromAxisAngle(this._zAxis, f.rot + lean);
        this._q.multiply(this._qSpin);
        const w = sz * f.aspect * (0.80 + 0.35 * u);
        this._fxPos.set(0, sz * 0.44, 0).applyQuaternion(this._q).add(f.pos);
        this._m4.compose(this._fxPos, this._q, this._s.set(w, sz, 1));
        this._fireMesh.setMatrixAt(fireCount, this._m4);
        const o = fireCount++ * 4;
        FCOL[o] = f.r * (1 - 0.35 * u);
        FCOL[o + 1] = f.g;
        FCOL[o + 2] = u;
        FCOL[o + 3] = 2 + f.peakAlpha * Math.min(1, u / 0.18) * Math.min(1, (1 - u) / 0.22);
        continue;
      }
      this._qSpin.setFromAxisAngle(this._zAxis, f.rot);
      this._q.multiplyQuaternions(camera.quaternion, this._qSpin);
      this._m4.compose(f.pos, this._q, this._s.set(sz * f.aspect, sz * (1.15 + 0.35 * u), 1));
      this._fireMesh.setMatrixAt(fireCount, this._m4);

      const fadeIn = Math.min(1, u / 0.16);
      const o = fireCount++ * 4;
      const fadeOut = Math.pow(1 - u, 1.45);
      // Cool slightly from bright golden-orange base toward deep crimson flame tip
      FCOL[o] = f.r * (1.0 - 0.18 * u);
      FCOL[o + 1] = f.g * (1.0 - 0.58 * u);
      FCOL[o + 2] = f.b * (1.0 - 0.78 * u);
      FCOL[o + 3] = f.peakAlpha * fadeIn * fadeOut;
    }
    this._fireSpan.trim(this._firePool);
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

    // ---- Advance ballistic HDR titanium sparks & rising burning embers
    // (exothermic asphalt-bounce micro-shatter starbursts + diffuser wake vortex upwash curl + blackbody cooling)
    let sparkCount = 0;
    const KCOL = this._sparkColArr;
    const KMETA = this._sparkMetaArr;
    const carX = carGroup.position.x;
    const carY = carGroup.position.y;
    const carZ = carGroup.position.z;
    const wakeSpdScale = Math.min(1, Math.max(0, (speed - 12) / 30));
    if (camera && poolDt > 1e-4) {
      if (this._hasPrevCam) {
        const cdx = camera.position.x - this._prevCamPos.x;
        const cdy = camera.position.y - this._prevCamPos.y;
        const cdz = camera.position.z - this._prevCamPos.z;
        if (Math.hypot(cdx, cdy, cdz) < 12.0) {
          this._camVel.set(cdx / poolDt, cdy / poolDt, cdz / poolDt);
        } else {
          this._camVel.set(0, 0, 0);
        }
      } else {
        this._camVel.set(0, 0, 0);
      }
      this._prevCamPos.copy(camera.position);
      this._hasPrevCam = true;
    } else {
      this._camVel.set(0, 0, 0);
    }
    for (let i = this._sparkSpan.first; i < this._sparkSpan.end; i++) {
      const p = this._sparkPool[i];
      if (!p.alive) continue;
      p.age += poolDt;
      if (p.age >= p.life) {
        p.alive = false;
        continue;
      }
      p.vel.y -= p.gravity * poolDt;

      // Iconic diffuser wake vortex upwash & outward curl (modulated by per-spark wakeScale:
      // 0.15x on floor-slap sparks so they slam into tarmac; 1.0x + 2.2x outward curl on wake vortex sparks!)
      if (poolDt > 0 && wakeSpdScale > 0 && p.gravity > 0 && p.wakeScale > 0) {
        const rx = p.pos.x - carX;
        const ry = p.pos.y - carY;
        const rz = p.pos.z - carZ;
        const relFwd = rx * this._fwd.x + ry * this._fwd.y + rz * this._fwd.z;
        if (relFwd < -1.35 && relFwd > -14.5) {
          const relLat = rx * this._right.x + ry * this._right.y + rz * this._right.z;
          const absLat = Math.abs(relLat);
          if (absLat < 3.6) {
            const ws = p.wakeScale;
            const wakeEnv = (1.0 - Math.min(1.0, (-relFwd - 1.35) / 13.15)) * (1.0 - absLat / 3.6) * wakeSpdScale;
            const outDir = relLat >= 0 ? 1.0 : -1.0;
            const upwash = (9.8 + 11.2 * wakeEnv) * 1.45 * wakeEnv * ws * poolDt;
            const turbFlutter = Math.sin(this._fxTime * 23.0 + p.seed * 37.0) * 3.8 + Math.cos(this._fxTime * 39.0 - p.seed * 19.0) * 2.2;
            const curlLat = (outDir * (2.8 + 4.4 * wakeEnv) * 2.2 + turbFlutter) * 1.6 * wakeEnv * ws * poolDt;
            const upFlutter = ws > 0.5 ? Math.cos(this._fxTime * 27.0 + p.seed * 43.0) * 3.0 * wakeEnv * poolDt : 0;
            p.vel.y += upwash + upFlutter;
            p.vel.x += this._right.x * curlLat;
            p.vel.z += this._right.z * curlLat;
          }
        }
      }

      const sparkDrag = Math.max(0, 1 - 1.85 * poolDt);
      p.vel.x *= sparkDrag;
      p.vel.z *= sparkDrag;
      p.pos.addScaledVector(p.vel, poolDt);

      // Elastic tarmac bounce + exothermic asphalt-bounce micro-shatter (3 vivid fiery-orange V-starburst child needles!)
      if (p.pos.y < p.groundY && p.vel.y < 0) {
        const vSqPre = p.vel.lengthSq();
        const vyPre = -p.vel.y;
        p.pos.y = p.groundY + 0.004;
        p.vel.y = Math.max(1.8, vyPre * 0.52);
        p.vel.x *= 0.68;
        p.vel.z *= 0.68;
        if (!p.bounced && !p.isChild && p.age < p.life * 0.78 && (vSqPre > 16.0 || (speed > 14 && vyPre > 0.5))) {
          p.bounced = true;
          const baseFwd = p.vel.x * this._fwd.x + p.vel.z * this._fwd.z;
          for (let sb = 0; sb < 3; sb++) {
            const fanSide = sb === 0 ? -1.0 : (sb === 1 ? 1.0 : (Math.random() < 0.5 ? -1.0 : 1.0));
            const childFwd = baseFwd * (0.45 + Math.random() * 0.35) - (2.0 + Math.random() * 4.5);
            const childLat = fanSide * (3.2 + Math.random() * 4.8); // wide crisp lateral V-starburst across asphalt
            const childUp = 1.9 + Math.random() * 3.1; // 1.9..5.0 m/s ricochet arc
            this._spawnVel.set(0, 0, 0)
              .addScaledVector(this._fwd, childFwd)
              .addScaledVector(this._right, childLat)
              .addScaledVector(this._up, childUp);
            this._spawnSpark(
              p.pos,
              this._spawnVel,
              0.15 + Math.random() * 0.11, // 0.15..0.26 s
              p.groundY,
              6.2, 1.55, 0.08,
              3.6, 0.24, 0.02,
              19.0,
              true, // bounced
              p.isTitanium,
              true, // isChild — guarantees zero infinite recursion & zero allocations
              0.74 + Math.random() * 0.28, // 0.74..1.02
              0.25, // crisp ballistic V-starburst arcs
            );
          }
        }
      }
      const u = p.age / p.life;
      // The camera flies along with the car: what the shutter sees is the way of the spark past the car
      this._streakVel.copy(p.vel);
      if (state.linVel) { this._streakVel.x -= state.linVel[0]; this._streakVel.y -= state.linVel[1]; this._streakVel.z -= state.linVel[2]; }
      else this._streakVel.addScaledVector(this._fwd, -speed);
      const vLen = this._streakVel.length();
      if (vLen > 0.01) {
        this._segDir.copy(this._streakVel).divideScalar(vLen);
        this._q.setFromUnitVectors(this._zAxis, this._segDir);
      } else {
        this._q.identity();
      }
      // Smoothly attenuate sparks passing near the lens so they stay razor-fine needles (never thick glowing poles!)
      let camFade = 1.0;
      if (camera) {
        const dCam = p.pos.distanceTo(camera.position);
        if (dCam < 3.6) camFade = Math.min(1, Math.max(0, (dCam - 1.15) / 2.45));
      }
      const thick = (0.48 - u * 0.24) * (0.30 + 0.70 * camFade);
      // Open for 1/60 s, no spark longer than 1.3 m
      const rawStretch = Math.min(1.3, 0.12 + vLen * 0.016) / 0.24 * (1.0 - 0.35 * u) * (0.45 + 0.55 * camFade);
      const stretch = p.isTitanium > 0.5 ? rawStretch : rawStretch * 0.20;
      this._m4.compose(p.pos, this._q, this._s.set(thick, thick, stretch));
      this._sparkMesh.setMatrixAt(sparkCount, this._m4);
      this._sparkGroundArr[sparkCount] = p.groundY;

      const uCool = p.isTitanium > 0.5
        ? Math.min(1, (p.age + (p.isChild ? 0.055 : 0.0)) / 0.16)
        : u;
      const o = sparkCount++ * 4;
      KCOL[o] = p.r0 + (p.r1 - p.r0) * uCool;
      KCOL[o + 1] = p.g0 + (p.g1 - p.g0) * uCool;
      KCOL[o + 2] = p.b0 + (p.b1 - p.b0) * uCool;
      KCOL[o + 3] = Math.pow(Math.max(0, 1 - u), 0.72) * camFade;
      KMETA[o] = uCool;
      KMETA[o + 1] = p.seed;
      KMETA[o + 2] = p.isTitanium;
      KMETA[o + 3] = p.widthScale;
    }
    this._sparkSpan.trim(this._sparkPool);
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
      this._sparkMetaAttr.clearUpdateRanges();
      this._sparkMetaAttr.addUpdateRange(0, sparkCount * 4);
      this._sparkMetaAttr.needsUpdate = true;
    }

    // ---- Advance tumbling 3D gravel pebbles (ballistic arc + ground bounce, zero GC)
    let pebbleCount = 0;
    for (let i = this._pebbleSpan.first; i < this._pebbleSpan.end; i++) {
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
        // The throw is long enough to land on other ground than it left
        p.groundY = this._groundAt(p.pos.x, p.pos.z, p.groundY);
        p.pos.y = p.groundY;
        p.vel.y = p.vel.y < -0.8 ? -p.vel.y * 0.30 : 0;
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
    this._pebbleSpan.trim(this._pebblePool);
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
      for (let i = this._visorShrapnelSpan.first; i < this._visorShrapnelSpan.end; i++) {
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
    this._visorShrapnelSpan.trim(this._visorShrapnelPool);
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
      const fell = frozen && !state.tick && sim?.playing == null ? frame : dt;
      this._rainTime += fell;

      // Center rain box slightly ahead of camera so visible density is maximized
      camera.getWorldDirection(this._camFwd);
      this._rainBoxCenter.copy(camera.position).addScaledVector(this._camFwd, 5.2);

      const vx = state.linVel ? state.linVel[0] : this._fwd.x * speed;
      const vz = state.linVel ? state.linVel[2] : this._fwd.z * speed;
      const rides = camera.position.distanceToSquared(carGroup.position) < 200;
      this._flight.step(camera, fell, rides ? vx : 0, rides ? vz : 0);

      const rU = this._rainMat.uniforms;
      rU.uOpacity.value = rainVis * 0.52;
      rU.uRainWrapMode.value = 1.0;
      rU.uRainCenter.value.copy(this._rainBoxCenter);
      rU.uRainTime.value = this._rainTime;
      rU.uRainStretch.value = 0.024; // seconds the shutter is open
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
      spU.uOpacity.value = rainVis * 0.36;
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
