// 6-DOF Detached Car Parts, World Debris Physics & Destruction Controller.
// Zero-hitch architecture:
//   • 100% of debris InstancedMesh pools, detached car-part wrappers, and 4
//     detached wheel assemblies are pre-allocated at boot (ZERO runtime mesh or
//     material creation, ZERO mid-drive WebGL compiles, ZERO material.needsUpdate);
//   • Analytical OBB & rolling-cylinder support collision against real 3D sloped
//     terrain via ambience.userData.sampleGroundHeight(x, z);
//   • Auto-sleeping rigid bodies cost 0 CPU once settled and reset cleanly in <0.5 ms.
import * as THREE from "../vendor/three.module.js";

// Pre-allocated stereo-pan scratch vectors (ZERO allocations in hot loops)
const _panDelta = new THREE.Vector3();
const _panCamRight = new THREE.Vector3();

// Frozen ABI collider & material enums shared with sim.wasm and ambience.js
export const COLLIDER_KIND = Object.freeze({
  TIRE_STACK: 0,
  ARMCO_RAIL: 1,
  CONCRETE_WALL: 2,
  TREE_TRUNK: 3,
  BOULDER: 4,
  FOAM_BOARD: 5,
  FLEX_BOLLARD: 6,
  BREAKABLE_POST: 7,
  FLOODLIGHT_MAST: 8,
});

export const COLLIDER_MATERIAL = Object.freeze({
  RUBBER: 0,
  STEEL: 1,
  CONCRETE: 2,
  WOOD: 3,
  ROCK: 4,
  FOAM: 5,
  PLASTIC: 6,
});

// Frozen detachable car part bitmask order (bits 0..13)
export const DETACHABLE_PARTS = Object.freeze([
  "front_wing_L", // bit 0
  "front_wing_R", // bit 1
  "nose_cone",    // bit 2
  "rear_wing",    // bit 3
  "sidepod_L",    // bit 4
  "sidepod_R",    // bit 5
  "mirror_L",     // bit 6
  "mirror_R",     // bit 7
  "engine_cover", // bit 8
  "diffuser",     // bit 9
  "wheel_0",      // bit 10 (FR)
  "wheel_1",      // bit 11 (FL)
  "wheel_2",      // bit 12 (RR)
  "wheel_3",      // bit 13 (RL)
]);

const CAR_PART_DEFS = [
  { name: "front_wing_L", bit: 0, pivot: [0.55, 0.14, 2.25], half: [0.42, 0.14, 0.34], mass: 5.5, rest: 0.28, color: 0xed3b31, kick: [2.6, 2.8, 3.2] },
  { name: "front_wing_R", bit: 1, pivot: [-0.55, 0.14, 2.25], half: [0.42, 0.14, 0.34], mass: 5.5, rest: 0.28, color: 0xed3b31, kick: [-2.6, 2.8, 3.2] },
  { name: "nose_cone",    bit: 2, pivot: [0.0, 0.24, 1.92],  half: [0.24, 0.18, 0.56], mass: 8.5, rest: 0.25, color: 0xed3b31, kick: [0.0, 3.4, 3.6] },
  { name: "rear_wing",    bit: 3, pivot: [0.0, 0.86, -2.02], half: [0.84, 0.28, 0.34], mass: 9.5, rest: 0.26, color: 0x1b1f26, kick: [0.0, 4.2, -3.0] },
  { name: "sidepod_L",    bit: 4, pivot: [0.62, 0.24, -0.15], half: [0.26, 0.24, 0.92], mass: 11.0, rest: 0.24, color: 0xed3b31, kick: [3.8, 2.6, -0.4] },
  { name: "sidepod_R",    bit: 5, pivot: [-0.62, 0.24, -0.15], half: [0.26, 0.24, 0.92], mass: 11.0, rest: 0.24, color: 0xed3b31, kick: [-3.8, 2.6, -0.4] },
  { name: "mirror_L",     bit: 6, pivot: [0.54, 0.45, 0.63], half: [0.12, 0.06, 0.12], mass: 1.2, rest: 0.34, color: 0xed3b31, kick: [3.4, 3.6, 0.8] },
  { name: "mirror_R",     bit: 7, pivot: [-0.54, 0.45, 0.63], half: [0.12, 0.06, 0.12], mass: 1.2, rest: 0.34, color: 0xed3b31, kick: [-3.4, 3.6, 0.8] },
  { name: "engine_cover", bit: 8, pivot: [0.0, 0.56, -0.95], half: [0.32, 0.26, 0.82], mass: 10.5, rest: 0.24, color: 0xed3b31, kick: [0.0, 4.4, -1.8] },
  { name: "diffuser",     bit: 9, pivot: [0.0, 0.12, -1.96], half: [0.58, 0.14, 0.38], mass: 6.5, rest: 0.26, color: 0x1b1f26, kick: [0.0, 2.4, -3.8] },
];

// Default wheel hubs in AR-01 local space: 0=FR (-X,+Z), 1=FL (+X,+Z), 2=RR (-X,-Z), 3=RL (+X,-Z)
const WHEEL_LOCAL_DEFAULTS = [
  [-0.84, 0.03, 1.30],
  [0.84, 0.03, 1.30],
  [-0.84, 0.04, -1.30],
  [0.84, 0.04, -1.30],
];

const MAX_LOOSE_TIRES = 24;
const MAX_BOLLARDS = 12;
const MAX_FOAM_CHUNKS = 48;
const MAX_POSTS = 8;
const MAX_SHARDS = 480;
const MAX_ROCK_CHUNKS = 84;

const GRAVITY = 9.81;
const WHEEL_RADIUS = 0.33;
const WHEEL_HALF_W = 0.155;

// Authentic AR-01 bodywork splinter palette: deep 2x2 carbon weave charcoal, team crimson clearcoat & satin titanium gunmetal (zero neon/yellow!)
const CAR_SHARD_PALETTE = [
  0x14181f, 0x1d232c, 0x11151b, 0x222832,
  0x171b22, 0x262d38, 0xa80c12, 0xc2181c,
  0x9a0b10, 0x860a0e, 0x464e5a, 0x626c7a,
];
const STEEL_SHARD_PALETTE = [0x5c6674, 0x3e4652, 0xa80c12, 0x181c24, 0x76808e];
const CONCRETE_SHARD_PALETTE = [0x4c5056, 0x383c42, 0x181c24, 0xb80d14, 0x262a30];
const WOOD_SHARD_PALETTE = [0x6e4b2c, 0x52361e, 0x8c643c, 0x486e32, 0x1b1f26];
const TREE_CANOPY_PALETTE = [0x2e5422, 0x3f6b2c, 0x5c3e24, 0x6e4b2c, 0x24421a, 0x4b7434];
const MASONRY_CHUNK_PALETTE = [0x3a3d42, 0x4b4f56, 0x2d3036, 0x585c62];
const ROCK_CHUNK_PALETTE = [0x7e3b24, 0x6a301c, 0x8e4a2e, 0x562616];
const ROCK_SHARD_PALETTE = [0x7e3b24, 0x6a301c, 0x8e4a2e, 0x562616, 0x1b1f26];
const RUBBER_SHARD_PALETTE = [0x181b20, 0x22262c, 0x121519, 0xb80d14];
const FOAM_SHARD_PALETTE = [0xf2f4f8, 0xdce0e6, 0xdc2e26, 0x1a1e24];
const PLASTIC_SHARD_PALETTE = [0xff6818, 0xf6f8fa, 0xe85010];
// Grandstand smash debris: moulded stadium seats, drink cups / food trays, railing tubes, sponsor boards
const MAX_WRECK = 24; // three hits
const BOARD_PALETTE = [0xe8eaee, 0x1e4fa8, 0xc8102e, 0xf2c200];

/** A 1 x 1 m sheet buckled about its middle, ragged at the edges, facing +Z. */
function buildWreckPanelGeo() {
  const g = new THREE.PlaneGeometry(1, 1, 5, 3).toNonIndexed(); // hard facets: broken board, not cloth
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    const n = Math.sin(Math.round(x * 5) * 12.9898 + Math.round(y * 6) * 78.233) * 43758.5453;
    const r = n - Math.floor(n);
    const edge = Math.max(Math.abs(x), Math.abs(y)) > 0.49 ? 1 : 0;
    p.setX(i, x * (1 - edge * 0.16 * r));
    p.setY(i, y * (1 - edge * 0.2 * (1 - r)));
    p.setZ(i, (r - 0.5) * 0.2);
    const v = 0.5 + 0.5 * r;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const SEAT_PALETTE = [0xc8102e, 0x1e4fa8, 0xf2c200, 0xe8eaee, 0x2a2e36, 0x0f7a3a];
const CUP_PALETTE = [0xf6f7f9, 0xd8282e, 0xf4c21c, 0x2a64c8, 0xe8e2d4];
const RAIL_PALETTE = [0xb8bec6, 0x9aa1aa, 0xd2d6dc, 0x6c737c];

function darkenHex(hex, factor = 0.78) {
  const h = (hex >>> 0) & 0xffffff;
  const r = Math.min(255, Math.max(0, Math.round(((h >> 16) & 0xff) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((h >> 8) & 0xff) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((h & 0xff) * factor)));
  return (r << 16) | (g << 8) | b;
}

const DEFAULT_MAT_BY_KIND = [
  COLLIDER_MATERIAL.RUBBER,   // 0 TIRE_STACK
  COLLIDER_MATERIAL.STEEL,    // 1 ARMCO_RAIL
  COLLIDER_MATERIAL.CONCRETE, // 2 CONCRETE_WALL
  COLLIDER_MATERIAL.WOOD,     // 3 TREE_TRUNK
  COLLIDER_MATERIAL.ROCK,     // 4 BOULDER
  COLLIDER_MATERIAL.FOAM,     // 5 FOAM_BOARD
  COLLIDER_MATERIAL.PLASTIC,  // 6 FLEX_BOLLARD
  COLLIDER_MATERIAL.STEEL,    // 7 BREAKABLE_POST
  COLLIDER_MATERIAL.STEEL,    // 8 FLOODLIGHT_MAST
];

const BREAK_SPEED_BY_KIND = [0, 0, 0, 0, 0, 2.0, 3.0, 7.0, 26.0];

/** Compact ribbed racing tire geometry for loose bouncing tire pool (radius 0.42 m, height 0.34 m). */
function buildLooseTireGeo() {
  const pts = [
    new THREE.Vector2(0.21, -0.16),
    new THREE.Vector2(0.24, -0.17),
    new THREE.Vector2(0.36, -0.17),
    new THREE.Vector2(0.41, -0.14),
    new THREE.Vector2(0.42, -0.06),
    new THREE.Vector2(0.405, 0.0),
    new THREE.Vector2(0.42, 0.06),
    new THREE.Vector2(0.41, 0.14),
    new THREE.Vector2(0.36, 0.17),
    new THREE.Vector2(0.24, 0.17),
    new THREE.Vector2(0.21, 0.16),
    new THREE.Vector2(0.21, -0.16),
  ];
  const geo = new THREE.LatheGeometry(pts, 14);
  const count = geo.attributes.position.count;
  const col = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const r = Math.hypot(geo.attributes.position.getX(i), geo.attributes.position.getZ(i));
    const v = r < 0.28 ? 0.35 : r < 0.40 ? 0.68 : 0.90;
    col[i * 3] = v;
    col[i * 3 + 1] = v;
    col[i * 3 + 2] = v * 1.02;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Tapered orange/white striped FIA apex bollard geometry (centered vertically in [-0.26, +0.26]). */
function buildBollardGeo() {
  const geo = new THREE.CylinderGeometry(0.046, 0.066, 0.52, 8, 4);
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    // Two crisp reflective white bands over hi-vis FIA fluorescent orange
    const whiteBand = (y > 0.08 && y < 0.18) || (y > -0.12 && y < -0.02);
    if (whiteBand) {
      col[i * 3] = 0.96; col[i * 3 + 1] = 0.97; col[i * 3 + 2] = 0.99;
    } else if (y < -0.21) {
      col[i * 3] = 0.14; col[i * 3 + 1] = 0.15; col[i * 3 + 2] = 0.17;
    } else {
      col[i * 3] = 1.0; col[i * 3 + 1] = 0.36; col[i * 3 + 2] = 0.04;
    }
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Cached procedural 128x128 speckled EPS polystyrene grain + torn red/black FIA stripe DataTexture (boot-once). */
let _foamTexCache = null;
function foamPolystyreneTexture() {
  if (_foamTexCache) return _foamTexCache;
  const N = 128;
  const G = 16;
  const data = new Uint8Array(N * N * 4);
  let s = 0x7f4a7c15;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const cellX = new Float32Array(G * G);
  const cellY = new Float32Array(G * G);
  const cellShade = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) {
    cellX[i] = 0.16 + rnd() * 0.68;
    cellY[i] = 0.16 + rnd() * 0.68;
    cellShade[i] = 0.92 + rnd() * 0.08;
  }
  const cellSize = N / G;
  for (let y = 0; y < N; y++) {
    const gy = Math.floor(y / cellSize);
    const fy = y / cellSize - gy;
    const v = y / (N - 1);
    for (let x = 0; x < N; x++) {
      const gx = Math.floor(x / cellSize);
      const fx = x / cellSize - gx;
      const u = x / (N - 1);
      let d1 = 99, d2 = 99, bestShade = 0.96;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = (gy + oy + G) % G;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = (gx + ox + G) % G;
          const idx = cy * G + cx;
          const dx = (ox + cellX[idx]) - fx;
          const dy = (oy + cellY[idx]) - fy;
          const d = dx * dx + dy * dy;
          if (d < d1) {
            d2 = d1;
            d1 = d;
            bestShade = cellShade[idx];
          } else if (d < d2) {
            d2 = d;
          }
        }
      }
      const edgeDist = Math.sqrt(d2) - Math.sqrt(d1);
      const seam = edgeDist < 0.14 ? (0.78 + (edgeDist / 0.14) * 0.22) : 1.0;
      const pore = 0.91 + rnd() * 0.11;
      const grain = Math.min(1.0, bestShade * seam * pore);

      // Torn FIA printed crimson-red + charcoal-black stripe fragment along one angled corner
      const tearJitter = (bestShade - 0.96) * 0.55 + Math.sin(u * 19.0 + v * 11.0) * 0.025;
      const bandCoord = u * 0.72 + v * 0.69 + tearJitter;
      let r = 242 * grain;
      let g = 244 * grain;
      let b = 248 * grain;
      if (bandCoord < 0.34) {
        // Torn crimson FIA brake-board stripe print over EPS bead relief
        r = 218 * (0.86 + 0.14 * grain);
        g = 44 * (0.84 + 0.16 * grain);
        b = 38 * (0.84 + 0.16 * grain);
      } else if (bandCoord < 0.42) {
        // Crisp black border/numeral fragment along stripe edge
        r = 32 * (0.80 + 0.20 * grain);
        g = 36 * (0.80 + 0.20 * grain);
        b = 44 * (0.80 + 0.20 * grain);
      }
      const o = (y * N + x) * 4;
      data[o] = Math.min(255, Math.max(0, Math.round(r)));
      data[o + 1] = Math.min(255, Math.max(0, Math.round(g)));
      data[o + 2] = Math.min(255, Math.max(0, Math.round(b)));
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  _foamTexCache = tex;
  return tex;
}

/** Angular fractured polystyrene foam slab prism for shattered brake boards & chevrons. */
function buildFoamChunkGeo() {
  const geo = new THREE.BoxGeometry(0.36, 0.26, 0.068);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    // Slight jagged diagonal fracture bevel
    pos.setXYZ(i, x * (y > 0 ? 0.84 : 1.06) + (z > 0 ? 0.02 : -0.01), y * (x > 0 ? 0.92 : 1.05), z);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Composite steel post + square marshal panel geometry (centered around COM). */
function buildPostPanelGeo() {
  const post = new THREE.CylinderGeometry(0.048, 0.062, 2.5, 6);
  const box = new THREE.BoxGeometry(0.84, 0.84, 0.16);
  box.translate(0, 0.92, 0);
  const pExp = post.toNonIndexed();
  const bExp = box.toNonIndexed();
  const c1 = pExp.attributes.position.count;
  const c2 = bExp.attributes.position.count;
  const pos = new Float32Array((c1 + c2) * 3);
  const nrm = new Float32Array((c1 + c2) * 3);
  pos.set(pExp.attributes.position.array, 0);
  pos.set(bExp.attributes.position.array, c1 * 3);
  nrm.set(pExp.attributes.normal.array, 0);
  nrm.set(bExp.attributes.normal.array, c1 * 3);
  post.dispose(); box.dispose(); pExp.dispose(); bExp.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  return out;
}

/** Cached procedural 64x64 2x2 twill carbon-fiber weave DataTexture for bodywork splinters (boot-once). */
let _carbonShardTexCache = null;
function carbonSplinterTexture() {
  if (_carbonShardTexCache) return _carbonShardTexCache;
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      // 2x2 diagonal twill weave pattern (4-cell repeat of 4 px per tow)
      const tx = (x >> 2) & 3;
      const ty = (y >> 2) & 3;
      const diag = (tx + ty) & 3;
      const isWarp = diag < 2;
      const u = (x & 3) / 3;
      const v = (y & 3) / 3;
      const crown = isWarp ? Math.sin(u * Math.PI) : Math.sin(v * Math.PI);
      const base = isWarp ? 210 + crown * 42 : 166 + crown * 34;
      const val = Math.min(255, Math.max(140, Math.round(base)));
      const o = (y * N + x) * 4;
      data[o] = val;
      data[o + 1] = val;
      data[o + 2] = Math.min(255, val + 3);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  _carbonShardTexCache = tex;
  return tex;
}

/** Compact angular fractured asphalt/rubber/concrete rubble geometry for barrier & boulder impacts. */
function buildRockChunkGeo() {
  const geo = new THREE.DodecahedronGeometry(0.048, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const h = Math.sin(x * 73.1 + y * 97.3 + z * 53.9) * 43758.5453;
    const jitter = 0.68 + (h - Math.floor(h)) * 0.52;
    pos.setXYZ(i, x * jitter * 1.18, y * jitter * 0.58, z * jitter * 0.96);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Razor-thin jagged aerodynamic 2x2 carbon/livery composite splinter prism with weave UVs. */
function buildShardGeo() {
  const t = 0.0038;
  const verts = new Float32Array([
    // Top face (razor-angled jagged composite shard split into 2 tris)
    -0.088,  t,       -0.036,   0.098,  t,       -0.012,   0.032,  t * 1.15,  0.056,
    -0.088,  t,       -0.036,   0.032,  t * 1.15,  0.056, -0.054,  t * 0.9,   0.032,
    // Bottom face
    -0.088, -t,       -0.036,   0.032, -t,         0.056,  0.098, -t,        -0.012,
    -0.088, -t,       -0.036,  -0.054, -t * 0.9,   0.032,  0.032, -t,         0.056,
    // Side laminate edges
    -0.088, -t,       -0.036,   0.098, -t,        -0.012,  0.098,  t,        -0.012,
    -0.088, -t,       -0.036,   0.098,  t,        -0.012, -0.088,  t,        -0.036,
     0.098, -t,       -0.012,   0.032, -t,         0.056,  0.032,  t * 1.15,  0.056,
     0.098, -t,       -0.012,   0.032,  t * 1.15,  0.056,  0.098,  t,        -0.012,
     0.032, -t,        0.056,  -0.054, -t * 0.9,   0.032, -0.054,  t * 0.9,   0.032,
     0.032, -t,        0.056,  -0.054,  t * 0.9,   0.032,  0.032,  t * 1.15,  0.056,
    -0.054, -t * 0.9,  0.032,  -0.088, -t,        -0.036, -0.088,  t,        -0.036,
    -0.054, -t * 0.9,  0.032,  -0.088,  t,        -0.036, -0.054,  t * 0.9,   0.032,
  ]);
  const vCount = verts.length / 3;
  const uvs = new Float32Array(vCount * 2);
  for (let i = 0; i < vCount; i++) {
    uvs[i * 2] = (verts[i * 3] + 0.09) * 14.0;
    uvs[i * 2 + 1] = (verts[i * 3 + 2] + 0.06) * 14.0;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/** Lightweight procedural wheel fallback if buildWheelFn is not supplied (e.g. unit tests). */
function buildFallbackWheel() {
  const g = new THREE.Group();
  const tireGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, WHEEL_HALF_W * 2, 16);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(
    tireGeo,
    new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.86, metalness: 0.05 }),
  );
  const rimGeo = new THREE.CylinderGeometry(0.19, 0.19, WHEEL_HALF_W * 2.04, 12);
  rimGeo.rotateZ(Math.PI / 2);
  const rim = new THREE.Mesh(
    rimGeo,
    new THREE.MeshStandardMaterial({ color: 0x8a94a2, roughness: 0.32, metalness: 0.78 }),
  );
  g.add(tire, rim);
  return g;
}

function makeBodyState(hx, hy, hz, restitution, friction, airDrag, angDrag, material, isWheel = false, sparkOnBounce = false, dustOnBounce = false) {
  return {
    active: false,
    sleeping: false,
    sleepTimer: 0,
    age: 0,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    angVel: new THREE.Vector3(),
    scale: new THREE.Vector3(1, 1, 1),
    hx,
    hy,
    hz,
    restitution,
    friction,
    airDrag,
    angDrag,
    material,
    isWheel,
    sparkOnBounce,
    dustOnBounce,
    hex: 0xffffff,
  };
}

function readVec3(src, out, fx = 0, fy = 0, fz = 0) {
  if (!src) return out.set(fx, fy, fz);
  const x = Array.isArray(src) ? src[0] : src.x;
  const y = Array.isArray(src) ? src[1] : src.y;
  const z = Array.isArray(src) ? src[2] : src.z;
  return out.set(Number.isFinite(x) ? x : fx, Number.isFinite(y) ? y : fy, Number.isFinite(z) ? z : fz);
}

function readQuat(src, out) {
  if (!src) return out.identity();
  const x = Array.isArray(src) ? src[0] : src.x;
  const y = Array.isArray(src) ? src[1] : src.y;
  const z = Array.isArray(src) ? src[2] : src.z;
  const w = Array.isArray(src) ? src[3] : src.w;
  if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(w)) {
    return out.set(x, y, z, w).normalize();
  }
  return out.identity();
}

export class DestructionManager {
  constructor(scene, car, wheelMeshes, ambience, track, effects, buildWheelFn = null) {
    this.scene = scene;
    this.car = car ?? null;
    this.wheelMeshes = wheelMeshes ?? [];
    this.ambience = ambience ?? null;
    this.track = track ?? null;
    this.effects = effects ?? null;

    this._detachedMask = 0;
    this._rngState = 0x517cc1b7;

    // Ground height sampler: prefer ambience.js zero-alloc 3D terrain sampler
    let fallbackGroundY = -1.35;
    if (track?.center?.length) {
      let minY = Infinity;
      for (let i = 0; i < track.center.length; i++) {
        if (track.center[i][1] < minY) minY = track.center[i][1];
      }
      if (Number.isFinite(minY)) fallbackGroundY = minY - 1.35;
    }
    this._fallbackGroundY = fallbackGroundY;
    this._sampleGround = ambience?.userData?.sampleGroundHeight ?? (() => this._fallbackGroundY);

    this.root = new THREE.Group();
    this.root.name = "Destruction debris";
    if (scene) scene.add(this.root);

    // ---- 1. Detached Car Part Wrappers (10 slots, bits 0..9)
    const fallbackBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    const fallbackRedMat = new THREE.MeshStandardMaterial({ color: 0xb80d14, roughness: 0.28, metalness: 0.22 });
    const fallbackCarbonMat = new THREE.MeshStandardMaterial({ color: 0x1b1f26, roughness: 0.42, metalness: 0.28 });
    this._fallbackRedMat = fallbackRedMat;

    // Pre-allocated mutable team-livery debris shard palettes (updated in-place via setTeamPalette with zero GC!)
    this._carShardPalette = CAR_SHARD_PALETTE.slice();
    this._steelShardPalette = STEEL_SHARD_PALETTE.slice();
    this._concreteShardPalette = CONCRETE_SHARD_PALETTE.slice();
    this._rubberShardPalette = RUBBER_SHARD_PALETTE.slice();
    const initLivery = car?.userData?.teamLivery;
    if (initLivery && Number.isFinite(initLivery.primaryHex)) {
      this.setTeamPalette(initLivery.primaryHex, initLivery.accentHex ?? initLivery.primaryHex);
    }

    const detPartsMap = car?.userData?.detachableParts ?? null;
    const tmpBox = new THREE.Box3();
    const tmpCenter = new THREE.Vector3();

    this._carParts = CAR_PART_DEFS.map((def) => {
      let entry = null;
      if (detPartsMap instanceof Map) entry = detPartsMap.get(def.name) ?? null;
      else if (detPartsMap && typeof detPartsMap === "object") entry = detPartsMap[def.name] ?? null;

      let partObj = null;
      let pivotVec = new THREE.Vector3(def.pivot[0], def.pivot[1], def.pivot[2]);
      let half = def.half;
      if (entry) {
        partObj = entry.isObject3D ? entry : (entry.group ?? entry.object ?? null);
        if (entry.pivot) {
          readVec3(entry.pivot, pivotVec, def.pivot[0], def.pivot[1], def.pivot[2]);
        } else if (partObj?.userData?.pivot) {
          readVec3(partObj.userData.pivot, pivotVec, def.pivot[0], def.pivot[1], def.pivot[2]);
        } else if (partObj) {
          partObj.updateMatrixWorld?.(true);
          tmpBox.setFromObject(partObj);
          if (!tmpBox.isEmpty()) {
            tmpBox.getCenter(tmpCenter);
            if (car && partObj.parent === car) {
              car.updateMatrixWorld?.(true);
              car.worldToLocal(tmpCenter);
            }
            if (Number.isFinite(tmpCenter.x)) pivotVec.copy(tmpCenter);
          }
        }
        if (Array.isArray(entry.half) && entry.half.length === 3) half = entry.half;
      } else if (car?.getObjectByName) {
        partObj = car.getObjectByName(def.name) ?? null;
      }

      const wrapper = new THREE.Group();
      wrapper.name = `Detached ${def.name}`;
      wrapper.visible = false;
      this.root.add(wrapper);

      // Preallocated fallback panel mesh (used ONLY if car build lacks a dedicated partObj)
      const fallbackMesh = new THREE.Mesh(
        fallbackBoxGeo,
        def.color === 0x1b1f26 ? fallbackCarbonMat : fallbackRedMat,
      );
      fallbackMesh.scale.set(half[0] * 2, half[1] * 2, half[2] * 2);
      fallbackMesh.castShadow = true;
      fallbackMesh.receiveShadow = true;
      fallbackMesh.visible = false;
      wrapper.add(fallbackMesh);

      const body = makeBodyState(
        half[0], half[1], half[2],
        def.rest, 0.55, 0.55, 0.70,
        COLLIDER_MATERIAL.STEEL,
        false,
        true,
      );

      return {
        name: def.name,
        bit: def.bit,
        def,
        wrapper,
        fallbackMesh,
        partObj,
        origParent: partObj ? partObj.parent : null,
        origPos: partObj ? partObj.position.clone() : new THREE.Vector3(),
        origQuat: partObj ? partObj.quaternion.clone() : new THREE.Quaternion(),
        origScale: partObj ? partObj.scale.clone() : new THREE.Vector3(1, 1, 1),
        origMatrixAutoUpdate: partObj ? partObj.matrixAutoUpdate : true,
        origVisible: partObj ? partObj.visible : true,
        pivot: pivotVec,
        body,
      };
    });

    // ---- 2. Detached Wheel Rigid Bodies (4 slots, bits 10..13)
    this._detachedWheels = [];
    for (let w = 0; w < 4; w++) {
      const wheelObj = typeof buildWheelFn === "function" ? buildWheelFn(1) : buildFallbackWheel();
      wheelObj.name = `Detached wheel_${w}`;
      wheelObj.visible = false;
      this.root.add(wheelObj);
      const body = makeBodyState(
        WHEEL_HALF_W, WHEEL_RADIUS, WHEEL_RADIUS,
        0.58, 0.30, 0.14, 0.18,
        COLLIDER_MATERIAL.RUBBER,
        true,
        false,
      );
      this._detachedWheels.push({ index: w, mesh: wheelObj, body });
    }

    // ---- 3. Pooled World & Impact Debris InstancedMeshes (ZERO runtime mesh creation!)
    const initMat = new THREE.Matrix4();
    const initCol = new THREE.Color(0xffffff);
    const initPool = (name, geo, mat, maxCount, hasInstanceColor, makeStateFn) => {
      const mesh = new THREE.InstancedMesh(geo, mat, maxCount);
      mesh.name = name;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = maxCount <= 48;
      mesh.receiveShadow = true;
      for (let i = 0; i < maxCount; i++) {
        mesh.setMatrixAt(i, initMat);
        if (hasInstanceColor) mesh.setColorAt(i, initCol);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (hasInstanceColor && mesh.instanceColor) {
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor.needsUpdate = true;
      }
      mesh.count = 0;
      mesh.visible = false;
      this.root.add(mesh);
      const items = Array.from({ length: maxCount }, makeStateFn);
      return { mesh, items, maxCount, cursor: 0, hasInstanceColor, dirty: false };
    };

    // 3a. 24 Loose bouncing rubber tires (dark vulcanized barrier rubber matching tire walls seamlessly)
    const looseTireMat = new THREE.MeshStandardMaterial({
      color: 0x22262e,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.03,
    });
    this._tirePool = initPool(
      "Debris loose tires",
      buildLooseTireGeo(),
      looseTireMat,
      MAX_LOOSE_TIRES,
      true,
      () => makeBodyState(0.42, 0.17, 0.42, 0.56, 0.34, 0.18, 0.25, COLLIDER_MATERIAL.RUBBER, false, false),
    );

    // 3b. 12 Cartwheeling FIA orange/white apex bollards
    const bollardMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.40,
      metalness: 0.06,
      emissive: 0x261004,
      emissiveIntensity: 0.30,
    });
    this._bollardPool = initPool(
      "Debris apex bollards",
      buildBollardGeo(),
      bollardMat,
      MAX_BOLLARDS,
      false,
      () => makeBodyState(0.066, 0.26, 0.066, 0.46, 0.42, 0.40, 0.45, COLLIDER_MATERIAL.PLASTIC, false, false),
    );

    // 3c. 48 Exploding brake-board / chevron foam chunks (cached 128x128 EPS grain + FIA stripe fragment)
    const foamMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: foamPolystyreneTexture(),
      roughness: 0.90,
      metalness: 0.02,
    });
    this._foamPool = initPool(
      "Debris foam chunks",
      buildFoamChunkGeo(),
      foamMat,
      MAX_FOAM_CHUNKS,
      true,
      () => makeBodyState(0.18, 0.13, 0.036, 0.18, 0.68, 1.35, 1.15, COLLIDER_MATERIAL.FOAM, false, false),
    );

    // 3d. 8 Toppling marshal panels / steel flag posts
    const postMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.68,
    });
    this._postPool = initPool(
      "Debris marshal posts",
      buildPostPanelGeo(),
      postMat,
      MAX_POSTS,
      true,
      () => makeBodyState(0.42, 1.30, 0.12, 0.24, 0.62, 0.28, 0.42, COLLIDER_MATERIAL.STEEL, false, true),
    );

    // 3e. 240 Shattered 2x2 carbon-fiber weave & team-livery bodywork splinters
    const shardMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: carbonSplinterTexture(),
      roughness: 0.34,
      metalness: 0.22,
    });
    this._shardPool = initPool(
      "Debris bodywork shards",
      buildShardGeo(),
      shardMat,
      MAX_SHARDS,
      true,
      () => makeBodyState(0.088, 0.005, 0.054, 0.30, 0.58, 0.72, 0.80, COLLIDER_MATERIAL.STEEL, false, false),
    );

    // 3f. 48 Compact low-restitution dark asphalt/rubber/concrete & sandstone rubble chunks
    const rockChunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.03,
    });
    this._rockPool = initPool(
      "Debris masonry rock chunks",
      buildRockChunkGeo(),
      rockChunkMat,
      MAX_ROCK_CHUNKS,
      true,
      () => makeBodyState(0.052, 0.032, 0.052, 0.16, 0.80, 0.22, 0.48, COLLIDER_MATERIAL.CONCRETE, false, false, true),
    );

    this._wreckMesh = new THREE.InstancedMesh(buildWreckPanelGeo(), new THREE.MeshStandardMaterial({
      color: 0xffffff, vertexColors: true, roughness: 0.86, metalness: 0.12, side: THREE.DoubleSide,
    }), MAX_WRECK);
    this._wreckMesh.name = "Stand wreckage";
    this._wreckMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._wreckMesh.frustumCulled = false;
    this._wreckMesh.castShadow = false;
    this._wreckMesh.receiveShadow = true;
    for (let i = 0; i < MAX_WRECK; i++) {
      this._wreckMesh.setMatrixAt(i, initMat);
      this._wreckMesh.setColorAt(i, initCol);
    }
    this._wreckMesh.count = 0;
    this._wreckMesh.visible = false;
    this._wreckN = 0;
    this._tierStand = null; // the stand hit last: loose seats settle on its steps, not under them
    this.root.add(this._wreckMesh);

    this._allPools = [
      this._tirePool,
      this._bollardPool,
      this._foamPool,
      this._postPool,
      this._shardPool,
      this._rockPool,
    ];

    // ---- 4. Scratch math objects (ZERO GC in hot loops!)
    this._vPos = new THREE.Vector3();
    this._vNrm = new THREE.Vector3();
    this._vVel = new THREE.Vector3();
    this._vAng = new THREE.Vector3();
    this._vCarPos = new THREE.Vector3();
    this._qCar = new THREE.Quaternion();
    this._vKick = new THREE.Vector3();
    this._vR = new THREE.Vector3();
    this._vTang = new THREE.Vector3();
    this._vDir = new THREE.Vector3();
    this._vTanA = new THREE.Vector3();
    this._vTanB = new THREE.Vector3();
    this._vAxis = new THREE.Vector3();
    this._vUpLocal = new THREE.Vector3();
    this._pushCarPos = new THREE.Vector3();
    this._pushCarQ = new THREE.Quaternion();
    this._pushCarInvQ = new THREE.Quaternion();
    this._pushLocal = new THREE.Vector3();
    this._pushWorld = new THREE.Vector3();
    this._qDelta = new THREE.Quaternion();
    this._qTmp = new THREE.Quaternion();
    this._m4 = new THREE.Matrix4();
    this._cScratch = new THREE.Color();
    this._up = new THREE.Vector3(0, 1, 0);
    this._prewarmM4 = new THREE.Matrix4().makeScale(0.025, 0.025, 0.025);
    this._camera = null;
    this._smashN = new THREE.Vector3();
    this._smashT = new THREE.Vector3();
    this._smashPos = new THREE.Vector3();
    this._smashVel = new THREE.Vector3();
    this._standBoardInfo = { type: "foam_board", pos: [0, 0, 0], size: [2.38, 1.0], yaw: 0 };
  }

  /** Update painted bodywork debris shard palettes live to match the active team livery (zero allocations, zero material.needsUpdate). */
  setTeamPalette(primaryHex, accentHex = null) {
    if (!Number.isFinite(primaryHex)) return;
    const pri = (primaryHex >>> 0) & 0xffffff;
    const priDark = darkenHex(pri, 0.76);
    const acc = Number.isFinite(accentHex) ? ((accentHex >>> 0) & 0xffffff) : pri;
    // 6 dark 2x2 carbon charcoal/obsidian + 4 team primary clearcoat + 1 team accent + 1 titanium silver
    this._carShardPalette[0] = 0x151920;
    this._carShardPalette[1] = 0x1e242d;
    this._carShardPalette[2] = 0x12161c;
    this._carShardPalette[3] = 0x222832;
    this._carShardPalette[4] = 0x171b22;
    this._carShardPalette[5] = 0x252b35;
    this._carShardPalette[6] = pri;
    this._carShardPalette[7] = pri;
    this._carShardPalette[8] = priDark;
    this._carShardPalette[9] = priDark;
    this._carShardPalette[10] = acc;
    this._carShardPalette[11] = 0x9aa6b4;

    this._steelShardPalette[2] = pri;
    this._steelShardPalette[4] = acc;
    this._concreteShardPalette[3] = pri;
    this._rubberShardPalette[3] = pri;

    if (this._fallbackRedMat) this._fallbackRedMat.color.setHex(pri);
  }

  /** Zero-allocation stereo pan in [-0.85, 0.85] from camera right vector (or car-local lateral X fallback). */
  _computePan(worldPos, fallbackLocalX = 0, camera = null) {
    const cam = camera || this._camera;
    if (cam && cam.position && cam.quaternion && worldPos) {
      _panCamRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
      _panDelta.copy(worldPos).sub(cam.position);
      const dist = _panDelta.length();
      const raw = _panDelta.dot(_panCamRight) / Math.max(2.0, dist);
      return Math.max(-0.85, Math.min(0.85, Number.isFinite(raw) ? raw : 0));
    }
    if (worldPos && this.car?.position && this.car?.quaternion && fallbackLocalX === null) {
      _panCamRight.set(-1, 0, 0).applyQuaternion(this.car.quaternion);
      _panDelta.copy(worldPos).sub(this.car.position);
      const dist = _panDelta.length();
      const raw = _panDelta.dot(_panCamRight) / Math.max(2.0, dist);
      return Math.max(-0.85, Math.min(0.85, Number.isFinite(raw) ? raw : 0));
    }
    const rawFallback = -(Number.isFinite(fallbackLocalX) ? fallbackLocalX : 0);
    return Math.max(-0.85, Math.min(0.85, rawFallback));
  }

  /** Fast deterministic PRNG (zero allocations, avoids Math.random bursts if desired). */
  _rand() {
    this._rngState = (Math.imul(this._rngState, 1664525) + 1013904223) >>> 0;
    return this._rngState / 4294967296;
  }

  /** Number of currently active (non-idle) 6-DOF debris bodies & detached parts. */
  get activeCount() {
    let total = 0;
    for (let i = 0; i < this._carParts.length; i++) if (this._carParts[i].body.active) total++;
    for (let i = 0; i < this._detachedWheels.length; i++) if (this._detachedWheels[i].body.active) total++;
    for (let pi = 0; pi < this._allPools.length; pi++) {
      const items = this._allPools[pi].items;
      for (let i = 0; i < items.length; i++) if (items[i].active) total++;
    }
    return total;
  }

  /**
   * Temporarily arm every initially-hidden debris pool, all 4 detached wheel
   * clones, and all 10 car-part fallback meshes at `anchorPos` so boot
   * `renderer.compileAsync()` + warm-up render compiles every shader variant
   * (including USE_INSTANCING_COLOR) and uploads buffers BEFORE green flag!
   */
  setPrewarm(active, anchorPos = null) {
    if (!active) {
      this.reset();
      return;
    }
    let ax = 4, ay = 1.2, az = 0;
    if (anchorPos) {
      readVec3(anchorPos, this._vPos, 4, 1.2, 0);
      ax = this._vPos.x; ay = this._vPos.y; az = this._vPos.z;
    }
    this._prewarmM4.makeScale(0.025, 0.025, 0.025);
    this._prewarmM4.setPosition(ax, ay, az);
    for (let pi = 0; pi < this._allPools.length; pi++) {
      const pool = this._allPools[pi];
      pool.mesh.setMatrixAt(0, this._prewarmM4);
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.hasInstanceColor && pool.mesh.instanceColor) {
        pool.mesh.setColorAt(0, this._cScratch.setHex(0xdc2820));
        pool.mesh.instanceColor.needsUpdate = true;
      }
      pool.mesh.count = 1;
      pool.mesh.visible = true;
    }
    this._wreckMesh.setMatrixAt(0, this._prewarmM4);
    this._wreckMesh.instanceMatrix.needsUpdate = true;
    this._wreckMesh.count = 1;
    this._wreckMesh.visible = true;
    for (let w = 0; w < 4; w++) {
      const dw = this._detachedWheels[w];
      dw.mesh.position.set(ax, ay, az);
      dw.mesh.quaternion.identity();
      dw.mesh.scale.setScalar(0.025);
      dw.mesh.visible = true;
    }
    for (let i = 0; i < this._carParts.length; i++) {
      const slot = this._carParts[i];
      slot.wrapper.position.set(ax, ay, az);
      slot.wrapper.quaternion.identity();
      slot.wrapper.scale.setScalar(0.025);
      slot.wrapper.visible = true;
      slot.fallbackMesh.visible = true;
    }
  }

  _allocPoolItem(pool) {
    const item = pool.items[pool.cursor];
    pool.cursor = (pool.cursor + 1) % pool.maxCount;
    item.active = true;
    item.sleeping = false;
    item.sleepTimer = 0;
    item.age = 0;
    pool.dirty = true;
    return item;
  }

  _spawnShardBurst(worldPos, normal, baseVel, count, palette, severity, scaleMin = 0.22, scaleMax = 0.52) {
    const n = this._vNrm.copy(normal);
    if (n.lengthSq() < 1e-6) n.set(0, 1, 0);
    else n.normalize();
    if (Math.abs(n.y) < 0.92) this._vTanA.set(-n.z, 0, n.x).normalize();
    else this._vTanA.set(1, 0, 0);
    this._vTanB.crossVectors(n, this._vTanA).normalize();

    const sev = Math.max(0.25, Math.min(2.0, severity));
    const scSpan = Math.max(0.02, scaleMax - scaleMin);
    for (let k = 0; k < count; k++) {
      const item = this._allocPoolItem(this._shardPool);
      const ang = this._rand() * Math.PI * 2;
      const spread = 0.25 + this._rand() * 0.95;
      const spd = 3.0 + this._rand() * (9.0 * sev + 3.5);
      const ca = Math.cos(ang) * spread;
      const sa = Math.sin(ang) * spread;
      item.pos.set(
        worldPos.x + (this._rand() - 0.5) * 0.45,
        worldPos.y + 0.08 + this._rand() * 0.35,
        worldPos.z + (this._rand() - 0.5) * 0.45,
      );
      item.vel.set(
        baseVel.x * 0.35 + (n.x + this._vTanA.x * ca + this._vTanB.x * sa) * spd,
        Math.max(1.8, baseVel.y * 0.25 + (n.y * 0.6 + 0.55 + this._rand() * 0.85) * spd * 0.65),
        baseVel.z * 0.35 + (n.z + this._vTanA.z * ca + this._vTanB.z * sa) * spd,
      );
      item.quat.setFromAxisAngle(
        this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
        this._rand() * Math.PI * 2,
      );
      item.angVel.set(
        (this._rand() - 0.5) * 26,
        (this._rand() - 0.5) * 26,
        (this._rand() - 0.5) * 26,
      );
      const sc = scaleMin + this._rand() * scSpan;
      item.scale.set(sc * (0.75 + this._rand() * 0.58), sc * (0.70 + this._rand() * 0.30), sc * (0.65 + this._rand() * 0.55));
      item.hx = 0.088 * item.scale.x;
      item.hy = 0.005 * item.scale.y;
      item.hz = 0.054 * item.scale.z;
      item.restitution = 0.32;
      item.friction = 0.56;
      // Thin carbon splinters flutter naturally in the crash wake while larger aero plates fly ballistically
      item.airDrag = sc < 0.52 ? (0.88 + this._rand() * 0.42) : (0.50 + this._rand() * 0.22);
      item.angDrag = 0.72;
      item.material = COLLIDER_MATERIAL.STEEL;
      item.dustOnBounce = false;
      item.hex = palette[(this._rand() * palette.length) | 0];
    }
  }

  /** Spawn extra bark/branch wood splinters at impact height + fluttering canopy chunks from upper tree crown. */
  _spawnTreeCanopyBurst(worldPos, normal, baseVel, severity) {
    const n = this._vNrm.copy(normal);
    if (n.lengthSq() < 1e-6) n.set(0, 1, 0);
    else n.normalize();
    if (Math.abs(n.y) < 0.92) this._vTanA.set(-n.z, 0, n.x).normalize();
    else this._vTanA.set(1, 0, 0);
    this._vTanB.crossVectors(n, this._vTanA).normalize();

    const sev = Math.max(0.25, Math.min(2.0, severity));
    // 1. Elongated bark & torn branch splinters bursting from trunk
    const barkCount = Math.min(14, Math.max(6, Math.round(sev * 10)));
    for (let k = 0; k < barkCount; k++) {
      const item = this._allocPoolItem(this._shardPool);
      const ang = this._rand() * Math.PI * 2;
      const spd = 3.2 + this._rand() * (7.5 * sev + 3.0);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      item.pos.set(
        worldPos.x + (this._rand() - 0.5) * 0.55,
        worldPos.y + 0.14 + this._rand() * 0.75,
        worldPos.z + (this._rand() - 0.5) * 0.55,
      );
      item.vel.set(
        baseVel.x * 0.25 + (n.x * 0.7 + this._vTanA.x * ca + this._vTanB.x * sa) * spd,
        2.2 + this._rand() * (5.2 * sev + 1.6),
        baseVel.z * 0.25 + (n.z * 0.7 + this._vTanA.z * ca + this._vTanB.z * sa) * spd,
      );
      item.quat.setFromAxisAngle(
        this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
        this._rand() * Math.PI * 2,
      );
      item.angVel.set((this._rand() - 0.5) * 24, (this._rand() - 0.5) * 24, (this._rand() - 0.5) * 24);
      const lenSc = 1.15 + this._rand() * 1.05;
      const wSc = 0.35 + this._rand() * 0.35;
      item.scale.set(lenSc, 0.75 + this._rand() * 0.5, wSc);
      item.hx = 0.09 * item.scale.x;
      item.hy = 0.012 * item.scale.y;
      item.hz = 0.065 * item.scale.z;
      item.restitution = 0.22;
      item.friction = 0.68;
      item.airDrag = 0.72;
      item.angDrag = 0.85;
      item.material = COLLIDER_MATERIAL.WOOD;
      item.dustOnBounce = false;
      item.hex = WOOD_SHARD_PALETTE[(this._rand() * 3) | 0];
    }

    // 2. Fluttering pine-bough / leaf canopy debris chunks shaken loose from upper crown
    const canopyCount = Math.min(16, Math.max(8, Math.round(sev * 11)));
    for (let k = 0; k < canopyCount; k++) {
      const item = this._allocPoolItem(this._shardPool);
      const ang = this._rand() * Math.PI * 2;
      const r = 0.35 + this._rand() * 1.45;
      const spd = 1.4 + this._rand() * (3.6 * sev + 1.4);
      item.pos.set(
        worldPos.x + Math.cos(ang) * r,
        worldPos.y + 1.5 + this._rand() * 2.4,
        worldPos.z + Math.sin(ang) * r,
      );
      item.vel.set(
        Math.cos(ang) * spd + n.x * 1.2,
        0.5 + this._rand() * (2.4 * sev),
        Math.sin(ang) * spd + n.z * 1.2,
      );
      item.quat.setFromAxisAngle(
        this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
        this._rand() * Math.PI * 2,
      );
      item.angVel.set((this._rand() - 0.5) * 14, (this._rand() - 0.5) * 14, (this._rand() - 0.5) * 14);
      const sc = 0.65 + this._rand() * 0.85;
      item.scale.set(sc * 1.2, sc * 0.45, sc * 0.9);
      item.hx = 0.09 * item.scale.x;
      item.hy = 0.012 * item.scale.y;
      item.hz = 0.065 * item.scale.z;
      item.restitution = 0.14;
      item.friction = 0.78;
      item.airDrag = 1.45; // fluttering canopy twigs/leaves descend gently
      item.angDrag = 1.20;
      item.material = COLLIDER_MATERIAL.WOOD;
      item.dustOnBounce = false;
      item.hex = TREE_CANOPY_PALETTE[(this._rand() * TREE_CANOPY_PALETTE.length) | 0];
    }
  }

  /** Spawn heavy low-restitution broken concrete masonry or boulder rock chunks with rolling dust. */
  _spawnRockChunks(worldPos, normal, baseVel, count, palette, material, severity) {
    const n = this._vNrm.copy(normal);
    if (n.lengthSq() < 1e-6) n.set(0, 1, 0);
    else n.normalize();
    if (Math.abs(n.y) < 0.92) this._vTanA.set(-n.z, 0, n.x).normalize();
    else this._vTanA.set(1, 0, 0);
    this._vTanB.crossVectors(n, this._vTanA).normalize();

    const sev = Math.max(0.25, Math.min(2.0, severity));
    for (let k = 0; k < count; k++) {
      const item = this._allocPoolItem(this._rockPool);
      const ang = this._rand() * Math.PI * 2;
      const spread = 0.30 + this._rand() * 0.95;
      const spd = 2.4 + this._rand() * (6.2 * sev + 2.4);
      const ca = Math.cos(ang) * spread;
      const sa = Math.sin(ang) * spread;
      item.pos.set(
        worldPos.x + (this._rand() - 0.5) * 0.55,
        worldPos.y + 0.14 + this._rand() * 0.52,
        worldPos.z + (this._rand() - 0.5) * 0.55,
      );
      item.vel.set(
        baseVel.x * 0.22 + (n.x * 0.68 + this._vTanA.x * ca + this._vTanB.x * sa) * spd,
        1.1 + this._rand() * (2.4 * sev + 0.8),
        baseVel.z * 0.22 + (n.z * 0.68 + this._vTanA.z * ca + this._vTanB.z * sa) * spd,
      );
      item.quat.setFromAxisAngle(
        this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
        this._rand() * Math.PI * 2,
      );
      item.angVel.set((this._rand() - 0.5) * 18, (this._rand() - 0.5) * 18, (this._rand() - 0.5) * 18);
      const sc = 0.52 + this._rand() * (0.48 + sev * 0.18);
      item.scale.set(sc * (0.82 + this._rand() * 0.36), sc * (0.68 + this._rand() * 0.30), sc * (0.82 + this._rand() * 0.36));
      item.hx = 0.052 * item.scale.x;
      item.hy = 0.032 * item.scale.y;
      item.hz = 0.052 * item.scale.z;
      item.restitution = 0.14 + this._rand() * 0.05; // heavy masonry/stone barely bounces
      item.friction = 0.78;
      item.airDrag = 0.18;
      item.angDrag = 0.44;
      item.material = material;
      item.dustOnBounce = true;
      item.hex = palette[(this._rand() * palette.length) | 0];
    }
  }

  _spawnFoamBurst(info, impactVel) {
    const bx = info.pos[0], by = info.pos[1], bz = info.pos[2];
    const bw = info.size?.[0] ?? 2.38;
    const bh = info.size?.[1] ?? 1.20;
    const cosY = Math.cos(info.yaw || 0), sinY = Math.sin(info.yaw || 0);
    const vLen = impactVel.length();
    const kickSpd = Math.min(26, Math.max(5.5, vLen * 0.72));
    const dx = vLen > 0.2 ? impactVel.x / vLen : sinY;
    const dz = vLen > 0.2 ? impactVel.z / vLen : cosY;
    const chunkCount = 14;

    for (let k = 0; k < chunkCount; k++) {
      const item = this._allocPoolItem(this._foamPool);
      const u = ((k % 7) / 6 - 0.5) * bw * 0.85;
      const v = (Math.floor(k / 7) - 0.5) * bh * 0.55;
      item.pos.set(
        bx + u * cosY + (this._rand() - 0.5) * 0.14,
        by + v + (this._rand() - 0.5) * 0.14,
        bz - u * sinY + (this._rand() - 0.5) * 0.14,
      );
      const spd = kickSpd * (0.55 + this._rand() * 0.75);
      item.vel.set(
        dx * spd + (this._rand() - 0.5) * 7.5,
        3.2 + this._rand() * (4.8 + kickSpd * 0.22),
        dz * spd + (this._rand() - 0.5) * 7.5,
      );
      item.quat.setFromAxisAngle(
        this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
        this._rand() * Math.PI * 2,
      );
      item.angVel.set(
        (this._rand() - 0.5) * 22,
        (this._rand() - 0.5) * 22,
        (this._rand() - 0.5) * 22,
      );
      const sc = 0.75 + this._rand() * 0.70;
      item.scale.set(sc, sc * (0.75 + this._rand() * 0.5), sc);
      item.hx = 0.18 * item.scale.x;
      item.hy = 0.13 * item.scale.y;
      item.hz = 0.036 * item.scale.z;
      item.restitution = 0.18;
      item.friction = 0.68;
      item.hex = k % 3 === 0 ? 0xffffff : (k % 2 === 0 ? 0xf2f4f8 : 0xe4e8ee);
    }
  }

  _spawnBollardLaunch(info, impactVel) {
    const item = this._allocPoolItem(this._bollardPool);
    const vLen = impactVel.length();
    const spd = Math.min(24, Math.max(6.0, vLen * 0.85));
    const dx = vLen > 0.2 ? impactVel.x / vLen : 0;
    const dz = vLen > 0.2 ? impactVel.z / vLen : 1;
    item.pos.set(info.pos[0], info.pos[1] + 0.12, info.pos[2]);
    item.vel.set(
      dx * spd + (this._rand() - 0.5) * 4.2,
      4.5 + Math.min(6.5, spd * 0.34) + this._rand() * 2.2,
      dz * spd + (this._rand() - 0.5) * 4.2,
    );
    item.quat.identity();
    item.angVel.set(
      (this._rand() > 0.5 ? 1 : -1) * (14 + this._rand() * 14),
      (this._rand() - 0.5) * 10,
      (this._rand() > 0.5 ? 1 : -1) * (14 + this._rand() * 14),
    );
    item.scale.set(1, 1, 1);
  }

  _spawnPostTopple(info, impactVel) {
    const item = this._allocPoolItem(this._postPool);
    const vLen = impactVel.length();
    const spd = Math.min(18, Math.max(4.5, vLen * 0.55));
    const dx = vLen > 0.2 ? impactVel.x / vLen : 0;
    const dz = vLen > 0.2 ? impactVel.z / vLen : 1;
    item.pos.set(info.pos[0], info.pos[1] + 0.25, info.pos[2]);
    item.vel.set(
      dx * spd + (this._rand() - 0.5) * 3.0,
      2.6 + Math.min(4.8, spd * 0.28) + this._rand() * 1.4,
      dz * spd + (this._rand() - 0.5) * 3.0,
    );
    item.quat.setFromAxisAngle(this._up, info.yaw || 0);
    // Spin away from impact direction like a snapped sign/marshal post
    item.angVel.set(
      dz * (5.5 + this._rand() * 4.5),
      (this._rand() - 0.5) * 5.0,
      -dx * (5.5 + this._rand() * 4.5),
    );
    const isPole = info.type === "flag_pole" || info.type === "windsock";
    item.scale.set(isPole ? 0.35 : 1.0, isPole ? 1.35 : 1.0, isPole ? 0.35 : 1.0);
    item.hx = 0.42 * item.scale.x;
    item.hy = 1.30 * item.scale.y;
    item.hz = 0.12 * item.scale.z;
    item.hex = info.color ?? 0x262e3a;
  }

  _spawnLooseTire(tireInfo, impactDir, severity) {
    const item = this._allocPoolItem(this._tirePool);
    const sev = Math.max(0.3, Math.min(2.0, severity));
    const spd = 4.0 + sev * 5.5 + this._rand() * 4.5;
    item.pos.set(tireInfo.pos[0], tireInfo.pos[1] + 0.08, tireInfo.pos[2]);
    item.vel.set(
      impactDir.x * spd + (this._rand() - 0.5) * 5.5,
      3.4 + sev * 2.6 + this._rand() * 2.8,
      impactDir.z * spd + (this._rand() - 0.5) * 5.5,
    );
    item.quat.setFromAxisAngle(
      this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
      this._rand() * Math.PI * 2,
    );
    item.angVel.set(
      (this._rand() - 0.5) * 14,
      (this._rand() - 0.5) * 12,
      (this._rand() - 0.5) * 14,
    );
    const radScale = (tireInfo.radius || 0.42) / 0.42;
    const hScale = (tireInfo.height || 0.34) / 0.34;
    item.scale.set(radScale, hScale, radScale);
    item.hx = 0.42 * radScale;
    item.hy = 0.17 * hScale;
    item.hz = 0.42 * radScale;
    // Clamp instance tint multiplier into dark rubber band (0x8c9098..0xd0d4dc) over dark charcoal looseTireMat
    const rawHex = Number.isFinite(tireInfo.color) ? (tireInfo.color >>> 0) : 0xb8bcc4;
    const rr = THREE.MathUtils.clamp((rawHex >> 16) & 0xff, 0x8c, 0xd0);
    const rg = THREE.MathUtils.clamp((rawHex >> 8) & 0xff, 0x90, 0xd4);
    const rb = THREE.MathUtils.clamp(rawHex & 0xff, 0x98, 0xdc);
    item.hex = (rr << 16) | (rg << 8) | rb;
  }

  /** One flying spectator-area debris item from the shard pool (seat, cup, railing tube). */
  _spawnStandItem(pos, vel, palette, sx, sy, sz, restitution, airDrag, material) {
    const item = this._allocPoolItem(this._shardPool);
    item.pos.copy(pos);
    item.vel.copy(vel);
    item.quat.setFromAxisAngle(
      this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(),
      this._rand() * Math.PI * 2,
    );
    item.angVel.set((this._rand() - 0.5) * 18, (this._rand() - 0.5) * 18, (this._rand() - 0.5) * 18);
    item.scale.set(sx, sy, sz);
    item.hx = 0.088 * sx;
    item.hy = Math.max(0.006, 0.005 * sy);
    item.hz = 0.054 * sz;
    item.restitution = restitution;
    item.friction = 0.6;
    item.airDrag = airDrag;
    item.angDrag = 0.7;
    item.material = material;
    item.dustOnBounce = false;
    item.hex = palette[(this._rand() * palette.length) | 0];
  }

  /**
   * Presentation-only smash of a spectator area (grandstand front, terrace or fan zone) after a crash
   * at `worldPos`. `worldNormal` points from the barrier back toward the track (the stand lies along
   * -normal). Throws moulded seats, cups/food trays, railing tubes and a burst sponsor board; never
   * touches physics colliders. opts: { seats=true, board=true, rail=true, stand=null }; `stand` (a crowd-react.js
   * zone) also leaves lasting wreckage on its front. Returns items spawned.
   */
  smashSpectatorArea(worldPos, worldNormal, impactVel = null, severity = 1.0, opts = null) {
    if (!worldPos) return 0;
    const pos = readVec3(worldPos, this._smashPos, 0, 0, 0);
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return 0;
    const n = readVec3(worldNormal ?? null, this._smashN, 0, 0, 1);
    n.y = 0;
    if (n.lengthSq() < 1e-6) n.set(0, 0, 1);
    n.normalize();
    const t = this._smashT.set(-n.z, 0, n.x);
    const sev = THREE.MathUtils.clamp(Number.isFinite(severity) ? severity : 0.8, 0.3, 1.6);
    readVec3(impactVel ?? null, this._vVel, 0, 0, 0);
    const carAlong = this._vVel.x * t.x + this._vVel.z * t.z;
    const vel = this._smashVel;
    const p = this._vPos;
    let spawned = 0;

    // 1. Moulded plastic seats ripped from the front rows (spray up and out over the barrier)
    if (opts?.seats !== false) {
      const seats = Math.min(22, Math.round(6 + 11 * sev));
      for (let k = 0; k < seats; k++) {
        const along = (this._rand() - 0.5) * 5.0;
        const back = 0.6 + this._rand() * 2.4;
        p.set(
          pos.x + t.x * along - n.x * back,
          pos.y + 0.6 + this._rand() * 1.6,
          pos.z + t.z * along - n.z * back,
        );
        const out = 1.5 + this._rand() * (3.5 + 4 * sev);
        vel.set(
          n.x * out + t.x * (carAlong * 0.18 + (this._rand() - 0.5) * 4.5),
          3.0 + this._rand() * (3.5 + 3.0 * sev),
          n.z * out + t.z * (carAlong * 0.18 + (this._rand() - 0.5) * 4.5),
        );
        const sc = 1.9 + this._rand() * 0.7;
        this._spawnStandItem(p, vel, SEAT_PALETTE, sc, 4.5 + this._rand() * 2.5, sc * 1.05, 0.34, 0.55, COLLIDER_MATERIAL.PLASTIC);
        spawned++;
      }
    }

    // 2. Drink cups, food trays and programmes thrown in the panic (light, flutter down)
    const cups = Math.min(18, Math.round(6 + 8 * sev));
    for (let k = 0; k < cups; k++) {
      const along = (this._rand() - 0.5) * 6.0;
      const back = 0.8 + this._rand() * 3.2;
      p.set(pos.x + t.x * along - n.x * back, pos.y + 0.9 + this._rand() * 1.8, pos.z + t.z * along - n.z * back);
      vel.set(
        n.x * (1 + this._rand() * 3) + (this._rand() - 0.5) * 3.5,
        2.0 + this._rand() * 3.5,
        n.z * (1 + this._rand() * 3) + (this._rand() - 0.5) * 3.5,
      );
      const sc = 0.45 + this._rand() * 0.5;
      this._spawnStandItem(p, vel, CUP_PALETTE, sc, 2.0 + this._rand() * 3, sc, 0.42, 1.35, COLLIDER_MATERIAL.PLASTIC);
      spawned++;
    }

    // 3. Bent front-row railing / catch-fence tube sections
    if (opts?.rail !== false) {
      const rails = Math.min(8, Math.round(2 + 4 * sev));
      for (let k = 0; k < rails; k++) {
        const along = (this._rand() - 0.5) * 3.5;
        p.set(pos.x + t.x * along - n.x * 0.3, pos.y + 0.7 + this._rand() * 0.6, pos.z + t.z * along - n.z * 0.3);
        vel.set(
          n.x * (2 + this._rand() * 4 * sev) + t.x * carAlong * 0.25,
          2.2 + this._rand() * 3.0 * sev,
          n.z * (2 + this._rand() * 4 * sev) + t.z * carAlong * 0.25,
        );
        this._spawnStandItem(p, vel, RAIL_PALETTE, 6.5 + this._rand() * 5, 6, 0.45, 0.26, 0.3, COLLIDER_MATERIAL.STEEL);
        spawned++;
      }
    }

    // 4. Front-row advertising board knocked flat and burst into foam-core chunks
    if (opts?.board !== false && this._foamPool) {
      const info = this._standBoardInfo;
      info.pos[0] = pos.x + n.x * 0.25;
      info.pos[1] = pos.y + 0.55;
      info.pos[2] = pos.z + n.z * 0.25;
      info.yaw = Math.atan2(n.x, n.z);
      // The chunks come back off the wall and slide on along it with the car
      const off = 4 + 3 * sev;
      vel.set(n.x * off + t.x * carAlong * 0.3, 0, n.z * off + t.z * carAlong * 0.3);
      this._spawnFoamBurst(info, vel);
      spawned += 14;
    }
    if (opts?.stand) {
      this._tierStand = opts.stand;
      this._addStandWreck(pos, n, t, sev);
    }
    return spawned;
  }

  /** Height of the seating step under (x, z), or -Infinity outside the stand that was hit. */
  _tierHeight(x, z) {
    const st = this._tierStand;
    if (!st) return -Infinity;
    const dx = x - st.x, dz = z - st.z;
    const back = dx * st.fx + dz * st.fz;
    if (back < 0 || back > st.depth || Math.abs(dx * st.rx + dz * st.rz) > st.halfL) return -Infinity;
    return st.y + Math.min(st.tiers, Math.floor(back / st.stepD) + 1) * st.stepH;
  }

  _addWreck(x, y, z, yaw, tiltX, sx, sy, sz, hex) {
    const i = this._wreckN % MAX_WRECK;
    this._wreckN++;
    this._qTmp.setFromAxisAngle(this._up, yaw);
    this._qDelta.setFromAxisAngle(this._vAxis.set(1, 0, 0), tiltX);
    this._qTmp.multiply(this._qDelta);
    this._m4.compose(this._vPos.set(x, y, z), this._qTmp, this._vR.set(sx, sy, sz));
    this._wreckMesh.setMatrixAt(i, this._m4);
    this._wreckMesh.setColorAt(i, this._cScratch.setHex(hex));
    this._wreckMesh.count = Math.min(MAX_WRECK, this._wreckN);
  }

  /** Broken front wall, torn-off boards and railing, and a scorch mark at the point of impact. Stays until reset. */
  _addStandWreck(pos, n, t, sev) {
    const raw = this._sampleGround(pos.x, pos.z);
    const g = Number.isFinite(raw) && Math.abs(raw - pos.y) < 2.5 ? raw : pos.y - 0.5;
    const yaw = Math.atan2(n.x, n.z);
    const R = () => this._rand() - 0.5;
    const w = 2.2 + 1.1 * sev;
    this._addWreck(pos.x + n.x * 0.12, g + 0.8, pos.z + n.z * 0.12, yaw + R() * 0.1, 0, w, 1.75, 1.2, 0x34312f);
    this._addWreck(pos.x + n.x * 0.24 + t.x * R(), g + 0.62, pos.z + n.z * 0.24 + t.z * R(), yaw + R() * 0.3, 0.2, w * 0.55, 1.2, 1.5, 0x161412);
    // Loose pieces follow the bank, which can climb steeply towards the track
    const at = (x, z) => { const h = this._sampleGround(x, z); return Number.isFinite(h) && Math.abs(h - g) < 1.5 ? h : g; };
    const bank = Math.atan2(at(pos.x + n.x * 1.95, pos.z + n.z * 1.95) - g, 1.95);
    // Scorched grass
    this._addWreck(pos.x + n.x * 0.95, at(pos.x + n.x * 0.95, pos.z + n.z * 0.95) + 0.035, pos.z + n.z * 0.95, yaw, -Math.PI / 2 - bank, w * 1.15, 1.7, 0.12, 0x1c1815);
    // Sponsor boards lying where they landed
    for (let k = 0; k < 3; k++) {
      const a = (k - 1) * (1.6 + this._rand() * 0.8) + R() * 0.5, d = 1.0 + this._rand() * 1.5;
      this._addWreck(pos.x + t.x * a + n.x * d, at(pos.x + t.x * a + n.x * d, pos.z + t.z * a + n.z * d) + 0.08 + k * 0.012, pos.z + t.z * a + n.z * d,
        this._rand() * Math.PI * 2, -Math.PI / 2 + R() * 0.24, 1.9, 0.82, 0.14, BOARD_PALETTE[(this._rand() * BOARD_PALETTE.length) | 0]);
    }
    // Handrail torn loose and leaning out over the track side
    for (let k = 0; k < 2; k++) {
      const a = (k ? 0.45 : -0.45) * w;
      this._addWreck(pos.x + t.x * a + n.x * 0.42, g + 1.2, pos.z + t.z * a + n.z * 0.42,
        yaw + (k ? 0.45 : -0.45) + R() * 0.3, 0.5 + this._rand() * 0.4, 0.1, 1.5, 0.6, 0xa9b0b8);
    }
    this._wreckMesh.visible = true;
    this._wreckMesh.instanceMatrix.needsUpdate = true;
    this._wreckMesh.instanceColor.needsUpdate = true;
  }

  /**
   * Process one SimImpactEvent from sim.wasm: deforms Armco/tire barriers,
   * shatters frangible boards/bollards/posts, emits material-tailored shards & VFX.
   */
  handleImpact(ev, carPos, carQuat, carLinVel, carAngVel, audioCb = null) {
    if (!ev) return null;
    readVec3(carPos, this._vCarPos, 0, 0, 0);
    readVec3(carLinVel, this._vVel, 0, 0, 0);

    // Flexible event field extraction (supports both sim.js ABI 1.6 & legacy test shapes)
    const worldPos = this._vPos;
    const rawPos = ev.worldPos ?? ev.world_pos ?? ev.pos;
    if (rawPos) readVec3(rawPos, worldPos, this._vCarPos.x, this._vCarPos.y, this._vCarPos.z);
    else if (Number.isFinite(ev.px)) worldPos.set(ev.px, ev.py ?? this._vCarPos.y, ev.pz ?? this._vCarPos.z);
    else worldPos.copy(this._vCarPos);

    const worldNormal = this._vNrm;
    const rawNrm = ev.worldNormal ?? ev.world_normal ?? ev.normal;
    if (rawNrm) readVec3(rawNrm, worldNormal, 0, 1, 0);
    else if (Number.isFinite(ev.nx)) worldNormal.set(ev.nx, ev.ny ?? 0, ev.nz ?? 1);
    else {
      worldNormal.copy(this._vVel).negate();
      if (worldNormal.lengthSq() > 1e-4) worldNormal.normalize();
      else worldNormal.set(0, 1, 0);
    }

    const colliderId = (ev.colliderId ?? ev.collider_id ?? ev.id ?? 0) >>> 0;
    const kind = ev.kind ?? ev.colliderKind ?? ev.collider_kind ?? -1;
    const material = ev.material ?? ev.mat ?? (kind >= 0 && kind < DEFAULT_MAT_BY_KIND.length ? DEFAULT_MAT_BY_KIND[kind] : COLLIDER_MATERIAL.STEEL);
    const impactSpeed = Number.isFinite(ev.approachSpeed)
      ? Math.abs(ev.approachSpeed)
      : Number.isFinite(ev.speed)
        ? Math.abs(ev.speed)
        : Number.isFinite(ev.impactSpeed)
          ? Math.abs(ev.impactSpeed)
          : Number.isFinite(ev.impulse)
            ? Math.abs(ev.impulse)
            : this._vVel.length();
    const severity = THREE.MathUtils.clamp(
      Number.isFinite(ev.severity) ? ev.severity : impactSpeed / 18.0,
      0.15,
      2.0,
    );

    // Impact travel direction (into the struck obstacle)
    const impactDir = this._vDir.copy(this._vVel);
    if (impactDir.lengthSq() > 0.25) impactDir.normalize();
    else impactDir.copy(worldNormal).negate().normalize();

    const dw = this.ambience?.userData?.destructibleWorld ?? null;
    const isTrkProp = (colliderId & 0x80000000) !== 0;
    const propIdx = isTrkProp ? (colliderId & 0x7fffffff) : -1;
    let broke = false;

    if (dw) {
      if (kind === COLLIDER_KIND.TIRE_STACK) {
        const ejected = dw.hitTireStack(propIdx, worldPos, impactDir, severity);
        if (ejected && ejected.length) {
          for (let i = 0; i < ejected.length; i++) {
            this._spawnLooseTire(ejected[i], impactDir, severity);
          }
        }
      } else if (kind === COLLIDER_KIND.ARMCO_RAIL) {
        dw.deformArmco(worldPos, worldNormal, severity, this._vCarPos);
        this.ambience?.userData?.triggerFenceRipple?.(worldPos, severity);
      } else if (
        colliderId > 0 && !isTrkProp && (
          kind === COLLIDER_KIND.FOAM_BOARD ||
          kind === COLLIDER_KIND.FLEX_BOLLARD ||
          kind === COLLIDER_KIND.BREAKABLE_POST ||
          kind === COLLIDER_KIND.FLOODLIGHT_MAST
        )
      ) {
        const thresh = BREAK_SPEED_BY_KIND[kind] || 2.0;
        const simBroken = typeof ev.flags === "number" ? ((ev.flags & 1) !== 0) : null;
        const shouldBreak = ev.broken === true || simBroken === true || (ev.broken !== false && simBroken !== false && impactSpeed >= thresh);
        if (shouldBreak) {
          const brokenInfo = dw.breakObject(colliderId, worldPos, this._vVel);
          if (brokenInfo) {
            broke = true;
            if (brokenInfo.type === "foam_board") this._spawnFoamBurst(brokenInfo, this._vVel);
            else if (brokenInfo.type === "flex_bollard") this._spawnBollardLaunch(brokenInfo, this._vVel);
            else if (
              brokenInfo.type === "marshal_post" ||
              brokenInfo.type === "flag_pole" ||
              brokenInfo.type === "windsock"
            ) {
              this._spawnPostTopple(brokenInfo, this._vVel);
            } else if (brokenInfo.type === "floodlight") {
              this._spawnShardBurst(worldPos, worldNormal, this._vVel, 26, this._steelShardPalette, Math.max(1.2, severity));
            }
          }
        }
      }
    }

    // Multi-scale shattered carbon-fiber & painted bodywork explosions on significant impacts
    if (impactSpeed >= 3.2 || severity >= 0.25) {
      const isSoftProp = material === COLLIDER_MATERIAL.FOAM || material === COLLIDER_MATERIAL.PLASTIC;
      let palette = this._carShardPalette;
      if (material === COLLIDER_MATERIAL.WOOD) palette = WOOD_SHARD_PALETTE;
      else if (material === COLLIDER_MATERIAL.ROCK) palette = ROCK_SHARD_PALETTE;
      else if (material === COLLIDER_MATERIAL.CONCRETE) palette = this._concreteShardPalette;
      else if (material === COLLIDER_MATERIAL.RUBBER) palette = this._rubberShardPalette;
      else if (material === COLLIDER_MATERIAL.STEEL) palette = this._steelShardPalette;
      else if (material === COLLIDER_MATERIAL.FOAM) palette = FOAM_SHARD_PALETTE;
      else if (material === COLLIDER_MATERIAL.PLASTIC) palette = PLASTIC_SHARD_PALETTE;
      if (isSoftProp) {
        const shardCount = Math.min(6, Math.max(4, Math.round(severity * 4)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, shardCount, palette, severity, 0.22, 0.48);
      } else {
        // 1. Dense swirling storm of medium & micro razor carbon-fiber / barrier splinters
        const fineCount = Math.min(64, Math.max(16, Math.round(severity * 42)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, fineCount, palette, severity, 0.20, 0.56);
        // 2. Large jagged torn painted F1 bodywork / endplate / winglet composite plates
        const plateCount = Math.min(14, Math.max(4, Math.round(severity * 9)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, plateCount, this._carShardPalette, severity * 0.90, 0.56, 0.98);
      }

      // World-obstacle specialized 3D debris physics
      if (kind === COLLIDER_KIND.TREE_TRUNK) {
        this._spawnTreeCanopyBurst(worldPos, worldNormal, this._vVel, severity);
      } else if (kind === COLLIDER_KIND.CONCRETE_WALL || kind === COLLIDER_KIND.BOULDER) {
        const isRock = kind === COLLIDER_KIND.BOULDER || material === COLLIDER_MATERIAL.ROCK;
        const chunkCount = Math.min(24, Math.max(8, Math.round(severity * 15)));
        this._spawnRockChunks(
          worldPos,
          worldNormal,
          this._vVel,
          chunkCount,
          isRock ? ROCK_CHUNK_PALETTE : MASONRY_CHUNK_PALETTE,
          isRock ? COLLIDER_MATERIAL.ROCK : COLLIDER_MATERIAL.CONCRETE,
          severity,
        );
      }
    }

    // Authoritative single-dispatch material-tailored destruction VFX burst with real terrain groundY
    const rawGroundY = this.ambience?.userData?.sampleGroundHeight?.(worldPos.x, worldPos.z);
    const impactGroundY = Number.isFinite(rawGroundY) ? rawGroundY : null;
    this.effects?.emitMaterialImpact?.(worldPos, worldNormal, severity, material, impactGroundY);
    audioCb?.onImpact?.(severity, material, kind);

    return { colliderId, kind, material, severity, broke };
  }

  /**
   * Detect newly-detached car parts & sheared wheels from sim partFlags bitmask (bits 0..13).
   * Zero-cost O(1) early exit when no new bit flipped!
   */
  syncCarParts(partFlags, carPos, carQuat, carLinVel, carAngVel, wheelMeshes = null, crumple = null, audioCb = null, camera = null) {
    let flags = (partFlags | 0) >>> 0;
    // Structural parent-child detachment cascade (render/debris-only; zero sim.wasm impact):
    //   • SIM_PART_NOSE_CONE (bit 2) -> front_wing_L (bit 0) & front_wing_R (bit 1)
    //   • SIM_PART_SIDEPOD_L (bit 4) -> mirror_L (bit 6)
    //   • SIM_PART_SIDEPOD_R (bit 5) -> mirror_R (bit 7)
    if (flags & (1 << 2)) flags = (flags | (1 << 0) | (1 << 1)) >>> 0;
    if (flags & (1 << 4)) flags = (flags | (1 << 6)) >>> 0;
    if (flags & (1 << 5)) flags = (flags | (1 << 7)) >>> 0;
    const newBits = (flags & ~this._detachedMask) >>> 0;
    if (newBits === 0) return;
    this._detachedMask = (this._detachedMask | newBits) >>> 0;

    readVec3(carPos, this._vCarPos, 0, 0, 0);
    readQuat(carQuat, this._qCar);
    readVec3(carLinVel, this._vVel, 0, 0, 0);
    readVec3(carAngVel, this._vAng, 0, 0, 0);
    const wheels = wheelMeshes || this.wheelMeshes;

    // Bits 0..9: Detachable aero & bodywork assemblies
    for (let b = 0; b < 10; b++) {
      if ((newBits & (1 << b)) === 0) continue;
      const slot = this._carParts[b];
      const body = slot.body;

      // Exact world-space COM pose matching attached pose (zero visual pop!)
      this._vR.copy(slot.pivot).applyQuaternion(this._qCar);
      body.pos.copy(this._vCarPos).add(this._vR);
      body.quat.copy(this._qCar);

      // Tangential velocity = v_car + omega_car × r_world + outward ejection kick
      this._vTang.crossVectors(this._vAng, this._vR);
      const kick = slot.def.kick;
      this._vKick.set(
        kick[0] + (this._rand() - 0.5) * 1.8,
        kick[1] + this._rand() * 1.6,
        kick[2] + (this._rand() - 0.5) * 1.8,
      ).applyQuaternion(this._qCar);
      body.vel.copy(this._vVel).add(this._vTang).add(this._vKick);
      if (body.vel.y < 1.8) body.vel.y = 1.8 + this._rand() * 1.6;

      body.angVel.set(
        this._vAng.x + (this._rand() - 0.5) * 12,
        this._vAng.y + (this._rand() - 0.5) * 10,
        this._vAng.z + (this._rand() - 0.5) * 12,
      );
      body.active = true;
      body.sleeping = false;
      body.sleepTimer = 0;
      body.age = 0;

      // Reparent exact deformed car part group into preallocated COM wrapper (zero new Group!)
      slot.wrapper.position.copy(body.pos);
      slot.wrapper.quaternion.copy(body.quat);
      slot.wrapper.scale.set(1, 1, 1);
      slot.wrapper.visible = true;
      if (slot.partObj) {
        slot.partObj.position.copy(slot.origPos).sub(slot.pivot);
        slot.partObj.quaternion.copy(slot.origQuat);
        slot.partObj.scale.copy(slot.origScale);
        slot.partObj.matrixAutoUpdate = true;
        slot.partObj.visible = true;
        slot.wrapper.add(slot.partObj);
        slot.partObj.updateMatrix();
        slot.fallbackMesh.visible = false;
      } else {
        slot.fallbackMesh.visible = true;
      }

      crumple?.detachPart?.(slot.name);
      if (b === 6) this.car?.userData?.setMirrorBroken?.("L", true);
      if (b === 7) this.car?.userData?.setMirrorBroken?.("R", true);

      // Burst multi-scale shattered 2x2 carbon-fiber plates, splinters & seam dust right at the sheared joint
      this._vNrm.copy(this._vKick).normalize();
      this._spawnShardBurst(body.pos, this._vNrm, this._vVel, 18, this._carShardPalette, 0.95, 0.22, 0.52);
      this._spawnShardBurst(body.pos, this._vNrm, this._vVel, 6, this._carShardPalette, 0.85, 0.58, 0.95);
      const seamGroundY = this.ambience?.userData?.sampleGroundHeight?.(body.pos.x, body.pos.z);
      this.effects?.emitPartDetachBurst?.(body.pos, this._vNrm, 1.0, false, Number.isFinite(seamGroundY) ? seamGroundY : null);
      const pan = this._computePan(body.pos, slot.pivot.x, camera);
      audioCb?.onPartDetach?.(slot.name, pan);
    }

    // Bits 10..13: Sheared racing wheels (0=FR, 1=FL, 2=RR, 3=RL)
    for (let w = 0; w < 4; w++) {
      if ((newBits & (1 << (10 + w))) === 0) continue;
      const dw = this._detachedWheels[w];
      const body = dw.body;
      const wm = wheels?.[w] ?? null;
      const localDef = WHEEL_LOCAL_DEFAULTS[w];
      const outSign = localDef[0] >= 0 ? 1 : -1;

      if (wm) {
        wm.updateMatrixWorld?.(true);
        wm.getWorldPosition(body.pos);
        wm.getWorldQuaternion(body.quat);
        wm.visible = false;
      } else {
        this._vR.set(localDef[0], localDef[1], localDef[2]).applyQuaternion(this._qCar);
        body.pos.copy(this._vCarPos).add(this._vR);
        body.quat.copy(this._qCar);
      }

      this._vR.copy(body.pos).sub(this._vCarPos);
      this._vTang.crossVectors(this._vAng, this._vR);
      this._vKick.set(outSign * (3.2 + this._rand() * 2.4), 2.4 + this._rand() * 2.0, (this._rand() - 0.5) * 2.0)
        .applyQuaternion(this._qCar);
      body.vel.copy(this._vVel).add(this._vTang).add(this._vKick);

      // Rolling spin + camber wobble angular velocity
      const forwardSpd = Math.hypot(this._vVel.x, this._vVel.z);
      const wheelSpin = Math.min(85, forwardSpd / WHEEL_RADIUS);
      this._vAxis.set(wheelSpin, (this._rand() - 0.5) * 6.5, outSign * (2.5 + this._rand() * 4.5))
        .applyQuaternion(body.quat);
      body.angVel.copy(this._vAxis);

      body.active = true;
      body.sleeping = false;
      body.sleepTimer = 0;
      body.age = 0;

      dw.mesh.position.copy(body.pos);
      dw.mesh.quaternion.copy(body.quat);
      dw.mesh.scale.set(1, 1, 1);
      dw.mesh.visible = true;

      this.car?.userData?.setWheelDetached?.(w, true);
      this._vNrm.set(outSign, 0.5, 0).applyQuaternion(this._qCar).normalize();
      const rawGroundY = this.ambience?.userData?.sampleGroundHeight?.(body.pos.x, body.pos.z);
      const wheelGroundY = Number.isFinite(rawGroundY) ? rawGroundY : null;
      this.effects?.emitMaterialImpact?.(body.pos, this._vNrm, 1.15, COLLIDER_MATERIAL.STEEL, wheelGroundY);
      this.effects?.emitPartDetachBurst?.(body.pos, this._vNrm, 1.35, true, wheelGroundY);
      this._spawnShardBurst(body.pos, this._vNrm, this._vVel, 22, this._steelShardPalette, 1.05, 0.24, 0.65);
      const pan = this._computePan(body.pos, localDef[0], camera);
      audioCb?.onPartDetach?.(`wheel_${w}`, pan);
    }
  }

  /** Step one 6-DOF rigid body over `subDt` with exact analytical terrain support & auto-sleep. */
  _stepBody(body, subDt, audioCb, camera = null) {
    if (!body.active || body.sleeping) return false;
    body.age += subDt;

    // 1. Gravity & aerodynamic drag
    body.vel.y -= GRAVITY * subDt;
    const linDamp = Math.max(0, 1 - body.airDrag * subDt);
    body.vel.multiplyScalar(linDamp);
    const angDamp = Math.max(0, 1 - body.angDrag * subDt);
    body.angVel.multiplyScalar(angDamp);

    // 2. Integrate linear position & orientation quaternion (zero allocs)
    body.pos.addScaledVector(body.vel, subDt);
    const wSq = body.angVel.lengthSq();
    if (wSq > 1e-8) {
      const wLen = Math.sqrt(wSq);
      this._vAxis.copy(body.angVel).divideScalar(wLen);
      this._qDelta.setFromAxisAngle(this._vAxis, Math.min(1.2, wLen * subDt));
      body.quat.premultiply(this._qDelta).normalize();
    }

    // 3. Analytical vertical support half-height onto world +Y for OBB or wheel cylinder
    const qx = body.quat.x, qy = body.quat.y, qz = body.quat.z, qw = body.quat.w;
    const m10 = 2 * (qx * qy + qw * qz);
    const m11 = 1 - 2 * (qx * qx + qz * qz);
    const m12 = 2 * (qy * qz - qw * qx);

    let halfSupportY;
    if (body.isWheel) {
      const absAxY = Math.abs(m10);
      const radialSin = Math.sqrt(Math.max(0, 1 - absAxY * absAxY));
      halfSupportY = absAxY * WHEEL_HALF_W + radialSin * WHEEL_RADIUS;
    } else {
      halfSupportY = Math.abs(m10) * body.hx + Math.abs(m11) * body.hy + Math.abs(m12) * body.hz;
    }

    const rawG = this._sampleGround(body.pos.x, body.pos.z);
    let groundY = Number.isFinite(rawG) ? rawG : this._fallbackGroundY;
    if (this._tierStand) {
      const step = this._tierHeight(body.pos.x, body.pos.z);
      if (step > groundY && body.pos.y > step - 0.6) groundY = step;
    }
    const minY = groundY + halfSupportY;

    if (body.pos.y <= minY) {
      body.pos.y = minY;
      if (body.vel.y < 0) {
        const impactSpd = -body.vel.y;
        body.vel.y = impactSpd > 0.55 ? impactSpd * body.restitution : 0;

        // Tarmac sliding friction + rolling drag
        const hFric = Math.max(0, 1 - body.friction * (0.24 + Math.min(0.65, impactSpd * 0.08)));
        body.vel.x *= hFric;
        body.vel.z *= hFric;

        // Asymmetric ground-contact spin kick (makes corners catch tarmac and tumble realistically!)
        if (body.isWheel) {
          // Gyroscopic wheel bounce: preserve rolling momentum & impart camber wobble
          const horizSpd = Math.hypot(body.vel.x, body.vel.z);
          if (horizSpd > 0.8 && Math.abs(m10) < 0.72) {
            body.angVel.x = body.vel.z / WHEEL_RADIUS * 0.65 + body.angVel.x * 0.35;
            body.angVel.z = -body.vel.x / WHEEL_RADIUS * 0.65 + body.angVel.z * 0.35;
          } else {
            body.angVel.multiplyScalar(0.76);
            // Gently lay slowing wheel down flat onto its sidewall
            if (horizSpd < 1.5 && Math.abs(m10) < 0.85) {
              body.angVel.z += (m10 >= 0 ? 1 : -1) * 1.4 * subDt;
            }
          }
        } else {
          const isFoam = body.material === COLLIDER_MATERIAL.FOAM;
          const isFlatBody = body.hy < body.hx * 0.48 || body.hz < Math.min(body.hx, body.hy) * 0.48;
          const kickScale = (isFlatBody ? Math.max(0, Math.min(1, (impactSpd - 0.85) / 1.15)) : 1.0) * (isFoam ? 0.42 : 1.0);
          const spinKick = Math.min(8.5, impactSpd * 0.95) * kickScale;
          body.angVel.x = body.angVel.x * (isFoam ? 0.62 : 0.78) + (body.vel.z * 0.45 * kickScale + (m12 >= 0 ? 1 : -1) * spinKick * 0.25);
          body.angVel.z = body.angVel.z * (isFoam ? 0.62 : 0.78) + (-body.vel.x * 0.45 * kickScale + (m10 >= 0 ? -1 : 1) * spinKick * 0.25);
          body.angVel.y *= 0.80;
        }

        if (impactSpd > 1.8) {
          const bounceInt = Math.min(1.0, impactSpd / 14.0);
          const pan = this._computePan(body.pos, null, camera);
          audioCb?.onBounce?.(bounceInt, body.material, pan);
          if (body.sparkOnBounce && impactSpd > 3.2) {
            this._vPos.set(body.pos.x, groundY + 0.03, body.pos.z);
            this.effects?.emitMaterialImpact?.(this._vPos, this._up, Math.min(0.75, impactSpd / 18.0), body.material, groundY);
          }
        }
        if (body.dustOnBounce && impactSpd > 1.35) {
          this._vPos.set(body.pos.x, groundY + 0.04, body.pos.z);
          this.effects?.emitBounceDust?.(this._vPos, body.material, Math.min(1.0, impactSpd / 10.0));
        }
      } else {
        // Continuous ground slide damping while skittering along asphalt
        if (body.dustOnBounce && (body.vel.x * body.vel.x + body.vel.z * body.vel.z) > 4.0 && this._rand() < 0.14) {
          this._vPos.set(body.pos.x, groundY + 0.04, body.pos.z);
          this.effects?.emitBounceDust?.(this._vPos, body.material, 0.38);
        }
        const slideDamp = Math.max(0, 1 - body.friction * 4.2 * subDt);
        body.vel.x *= slideDamp;
        body.vel.z *= slideDamp;
        body.angVel.multiplyScalar(Math.max(0, 1 - 5.5 * subDt));
      }

      // Lay-flat ground settling torque: prevent flat shards, foam chunks, loose tires & wings
      // from freezing balanced vertically on sharp corners or thin edges!
      const isFoam = body.material === COLLIDER_MATERIAL.FOAM;
      const isFlatY = !body.isWheel && body.hy < body.hx * 0.48;
      const isFlatZ = !body.isWheel && !isFlatY && body.hz < Math.min(body.hx, body.hy) * 0.48;
      let flatAligned = true;
      const flatVelThresh = isFoam ? 2.8 : 1.8;
      if ((isFlatY || isFlatZ) && Math.abs(body.vel.y) < flatVelThresh) {
        this._vUpLocal.set(0, isFlatY ? 1 : 0, isFlatZ ? 1 : 0).applyQuaternion(body.quat);
        const dotY = this._vUpLocal.y;
        const absDotY = Math.abs(dotY);
        if (absDotY < 0.9998) {
          if (dotY < 0) this._vUpLocal.negate();
          const axLen = Math.hypot(this._vUpLocal.x, this._vUpLocal.z);
          if (axLen > 1e-5) {
            const tilt = Math.acos(Math.min(1, Math.max(-1, this._vUpLocal.y)));
            const alignStep = Math.min(1.0, (isFoam ? 18.0 : 11.0) * subDt);
            this._vAxis.set(-this._vUpLocal.z / axLen, 0, this._vUpLocal.x / axLen);
            this._qDelta.setFromAxisAngle(this._vAxis, tilt * alignStep);
            body.quat.premultiply(this._qDelta).normalize();
          }
          // Damp upright tilt angular velocity while preserving natural flat yaw spin
          const tiltDamp = Math.max(0, 1 - (isFoam ? 18.0 : 12.0) * subDt);
          body.angVel.x *= tiltDamp;
          body.angVel.z *= tiltDamp;

          // Re-seat flush on terrain after orientation alignment
          const nqx = body.quat.x, nqy = body.quat.y, nqz = body.quat.z, nqw = body.quat.w;
          const nm10 = 2 * (nqx * nqy + nqw * nqz);
          const nm11 = 1 - 2 * (nqx * nqx + nqz * nqz);
          const nm12 = 2 * (nqy * nqz - nqw * nqx);
          const newSupportY = Math.abs(nm10) * body.hx + Math.abs(nm11) * body.hy + Math.abs(nm12) * body.hz;
          body.pos.y = groundY + newSupportY;
          this._vUpLocal.set(0, isFlatY ? 1 : 0, isFlatZ ? 1 : 0).applyQuaternion(body.quat);
        }
        flatAligned = Math.abs(this._vUpLocal.y) >= (isFoam ? 0.985 : 0.96);
      }

      // Auto-sleep once settled at rest (0 CPU on idle frames!)
      if (flatAligned && body.vel.lengthSq() < 0.04 && body.angVel.lengthSq() < 0.09) {
        body.sleepTimer += subDt;
        if (body.sleepTimer >= 0.45) {
          body.sleeping = true;
          body.vel.set(0, 0, 0);
          body.angVel.set(0, 0, 0);
        }
      } else {
        body.sleepTimer = 0;
      }
    } else {
      body.sleepTimer = 0;
    }

    // NaN / runaway safety guard
    if (
      !Number.isFinite(body.pos.x) || !Number.isFinite(body.pos.y) || !Number.isFinite(body.pos.z) ||
      !Number.isFinite(body.quat.x) || !Number.isFinite(body.quat.w) ||
      body.pos.y < this._fallbackGroundY - 250
    ) {
      body.active = false;
      body.sleeping = true;
      return true;
    }
    return true;
  }

  /**
   * Zero-alloc car-local AABB push-out so active foam planks & debris chunks NEVER rest
   * clipped inside the front wishbones, front wing, sidepods, or wheels.
   */
  _pushOutOfCarChassis(body) {
    const dx = body.pos.x - this._pushCarPos.x;
    const dy = body.pos.y - this._pushCarPos.y;
    const dz = body.pos.z - this._pushCarPos.z;
    if (dx * dx + dy * dy + dz * dz > 11.5) return false;

    this._pushLocal.set(dx, dy, dz).applyQuaternion(this._pushCarInvQ);
    const pad = Math.max(body.hx, body.hz) * 0.65;
    const halfX = 1.06 + pad;
    const minY = -0.32 - body.hy;
    const maxY = 0.95 + body.hy;
    const minZ = -2.40 - pad;
    const maxZ = 2.62 + pad;
    const lx = this._pushLocal.x;
    const ly = this._pushLocal.y;
    const lz = this._pushLocal.z;
    if (lx <= -halfX || lx >= halfX || ly <= minY || ly >= maxY || lz <= minZ || lz >= maxZ) {
      return false;
    }

    const penX = halfX - Math.abs(lx);
    const penZPos = maxZ - lz;
    const penZNeg = lz - minZ;
    const penZ = penZPos < penZNeg ? penZPos : penZNeg;
    if (penX <= penZ) {
      const sgn = lx >= 0 ? 1 : -1;
      this._pushWorld.set(sgn * (penX + 0.04), 0, 0).applyQuaternion(this._pushCarQ);
    } else {
      const sgn = penZPos <= penZNeg ? 1 : -1;
      this._pushWorld.set(0, 0, sgn * (penZ + 0.04)).applyQuaternion(this._pushCarQ);
    }
    body.pos.x += this._pushWorld.x;
    body.pos.z += this._pushWorld.z;
    const pushLen = Math.hypot(this._pushWorld.x, this._pushWorld.z);
    if (pushLen > 1e-4) {
      const inv = 1.35 / pushLen;
      body.vel.x += this._pushWorld.x * inv;
      body.vel.z += this._pushWorld.z * inv;
    }
    body.sleeping = false;
    body.sleepTimer = 0;
    return true;
  }

  /** Step all active 6-DOF debris bodies & sync InstancedMesh buffers (zero allocations). */
  update(dtSec, audioCb = null, camera = null, carPos = null, carQuat = null) {
    this._camera = camera;
    const dt = Math.min(Math.max(dtSec || 0, 0), 0.05);
    if (dt <= 0) return;

    const srcCarPos = carPos || this.car?.position || null;
    const srcCarQuat = carQuat || this.car?.quaternion || null;
    let hasCarPose = false;
    if (srcCarPos && srcCarQuat) {
      const cx = Array.isArray(srcCarPos) ? srcCarPos[0] : srcCarPos.x;
      const cy = Array.isArray(srcCarPos) ? srcCarPos[1] : srcCarPos.y;
      const cz = Array.isArray(srcCarPos) ? srcCarPos[2] : srcCarPos.z;
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
        this._pushCarPos.set(cx, cy, cz);
        readQuat(srcCarQuat, this._pushCarQ);
        this._pushCarInvQ.copy(this._pushCarQ).invert();
        hasCarPose = true;
      }
    }

    const steps = dt > 0.025 ? 2 : 1;
    const subDt = dt / steps;

    // 1. Detached car bodywork parts (10 slots)
    for (let i = 0; i < this._carParts.length; i++) {
      const slot = this._carParts[i];
      if (!slot.body.active || slot.body.sleeping) continue;
      for (let s = 0; s < steps; s++) this._stepBody(slot.body, subDt, audioCb, camera);
      slot.wrapper.position.copy(slot.body.pos);
      slot.wrapper.quaternion.copy(slot.body.quat);
    }

    // 2. Detached wheels (4 slots)
    for (let w = 0; w < 4; w++) {
      const dw = this._detachedWheels[w];
      if (!dw.body.active || dw.body.sleeping) continue;
      for (let s = 0; s < steps; s++) this._stepBody(dw.body, subDt, audioCb, camera);
      dw.mesh.position.copy(dw.body.pos);
      dw.mesh.quaternion.copy(dw.body.quat);
    }

    // 3. Pooled world & carbon shard InstancedMeshes (upload GPU buffer ONLY when active/dirty!)
    for (let pi = 0; pi < this._allPools.length; pi++) {
      const pool = this._allPools[pi];
      const items = pool.items;
      let anyMoved = pool.dirty;

      for (let i = 0; i < items.length; i++) {
        const b = items[i];
        if (!b.active) continue;
        if (hasCarPose && this._pushOutOfCarChassis(b)) {
          anyMoved = true;
        }
        if (!b.sleeping) {
          for (let s = 0; s < steps; s++) this._stepBody(b, subDt, audioCb, camera);
          if (hasCarPose && this._pushOutOfCarChassis(b)) {
            anyMoved = true;
          }
          anyMoved = true;
        }
        if (!b.active) anyMoved = true;
      }

      if (!anyMoved) continue;

      let outIdx = 0;
      for (let i = 0; i < items.length; i++) {
        const b = items[i];
        if (!b.active) continue;
        this._m4.compose(b.pos, b.quat, b.scale);
        pool.mesh.setMatrixAt(outIdx, this._m4);
        if (pool.hasInstanceColor) {
          pool.mesh.setColorAt(outIdx, this._cScratch.setHex(b.hex));
        }
        outIdx++;
      }
      pool.mesh.count = outIdx;
      pool.mesh.visible = outIdx > 0;
      if (outIdx > 0) {
        pool.mesh.instanceMatrix.needsUpdate = true;
        if (pool.hasInstanceColor && pool.mesh.instanceColor) {
          pool.mesh.instanceColor.needsUpdate = true;
        }
      }
      pool.dirty = false;
    }
  }

  /**
   * Re-attach all detached car parts & wheels back onto the player chassis (used by Box #27 pit repairs)
   * while leaving trackside battle damage (deformed Armco, scattered barriers) intact!
   */
  repairCarParts() {
    for (let i = 0; i < this._carParts.length; i++) {
      const slot = this._carParts[i];
      if (slot.partObj && slot.origParent && slot.partObj.parent !== slot.origParent) {
        slot.origParent.add(slot.partObj);
      }
      if (slot.partObj) {
        slot.partObj.position.copy(slot.origPos);
        slot.partObj.quaternion.copy(slot.origQuat);
        slot.partObj.scale.copy(slot.origScale);
        slot.partObj.visible = slot.origVisible;
        slot.partObj.updateMatrix();
        slot.partObj.matrixAutoUpdate = slot.origMatrixAutoUpdate;
      }
      slot.fallbackMesh.visible = false;
      slot.wrapper.position.set(0, 0, 0);
      slot.wrapper.quaternion.identity();
      slot.wrapper.scale.set(1, 1, 1);
      slot.wrapper.visible = false;
      slot.body.active = false;
      slot.body.sleeping = false;
      slot.body.sleepTimer = 0;
    }
    this.car?.userData?.setMirrorBroken?.("L", false);
    this.car?.userData?.setMirrorBroken?.("R", false);

    for (let w = 0; w < 4; w++) {
      if (this.wheelMeshes?.[w]) this.wheelMeshes[w].visible = true;
      const dw = this._detachedWheels[w];
      dw.mesh.visible = false;
      dw.mesh.position.set(0, 0, 0);
      dw.mesh.quaternion.identity();
      dw.mesh.scale.set(1, 1, 1);
      dw.body.active = false;
      dw.body.sleeping = false;
      dw.body.sleepTimer = 0;
      this.car?.userData?.setWheelDetached?.(w, false);
    }
    this._detachedMask = 0;
  }

  /**
   * Instantly re-attach all detached car parts & wheels at exact pristine transforms,
   * clear all debris pools, and reset every deformed/broken trackside object.
   */
  reset() {
    this.repairCarParts();

    // 3. Clear & hide all pooled debris InstancedMeshes
    for (let pi = 0; pi < this._allPools.length; pi++) {
      const pool = this._allPools[pi];
      for (let i = 0; i < pool.items.length; i++) {
        pool.items[i].active = false;
        pool.items[i].sleeping = false;
        pool.items[i].sleepTimer = 0;
      }
      pool.cursor = 0;
      pool.dirty = false;
      pool.mesh.count = 0;
      pool.mesh.visible = false;
    }
    this._wreckMesh.count = 0;
    this._wreckMesh.visible = false;
    this._wreckN = 0;
    this._tierStand = null;

    // 4. Restore 100% of deformed Armco, tire walls, broken boards/bollards/posts
    this.ambience?.userData?.destructibleWorld?.resetDestructibles?.();
    this._detachedMask = 0;
  }
}
