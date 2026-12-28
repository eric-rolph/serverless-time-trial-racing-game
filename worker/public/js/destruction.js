// 6-DOF Detached Car Parts, World Debris Physics & Destruction Controller.
// Zero-hitch architecture:
//   • 100% of debris InstancedMesh pools, detached car-part wrappers, and 4
//     detached wheel assemblies are pre-allocated at boot (ZERO runtime mesh or
//     material creation, ZERO mid-drive WebGL compiles, ZERO material.needsUpdate);
//   • Analytical OBB & rolling-cylinder support collision against real 3D sloped
//     terrain via ambience.userData.sampleGroundHeight(x, z);
//   • Auto-sleeping rigid bodies cost 0 CPU once settled and reset cleanly in <0.5 ms.
//   • Debris meets the same boxes the physics kernel knows (barriers, walls, stands, vehicles, tables), read from a
//     grid; nothing here feeds back into the kernel, so lap replays never see it.
import * as THREE from "../vendor/three.module.js";
import { inferCircuitBiome } from "./world-colliders.js";
import { HUB_R } from "./car-size.js";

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
  MOVABLE: 10,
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
  { name: "front_wing_L", bit: 0, pivot: [0.53, 0.0, 2.16], half: [0.375, 0.125, 0.33], mass: 5.5, rest: 0.28, color: 0xed3b31, kick: [2.6, 2.8, 3.2] },
  { name: "front_wing_R", bit: 1, pivot: [-0.53, 0.0, 2.16], half: [0.375, 0.125, 0.33], mass: 5.5, rest: 0.28, color: 0xed3b31, kick: [-2.6, 2.8, 3.2] },
  { name: "nose_cone",    bit: 2, pivot: [0.0, 0.10, 1.98],  half: [0.18, 0.16, 0.49], mass: 8.5, rest: 0.25, color: 0xed3b31, kick: [0.0, 3.4, 3.6] },
  { name: "rear_wing",    bit: 3, pivot: [0.0, 0.40, HUB_R - 0.45], half: [0.58, 0.31, 0.30], mass: 9.5, rest: 0.26, color: 0x1b1f26, kick: [0.0, 4.2, -3.0] },
  { name: "sidepod_L",    bit: 4, pivot: [0.64, 0.10, -0.05], half: [0.24, 0.25, 0.86], mass: 11.0, rest: 0.24, color: 0xed3b31, kick: [3.8, 2.6, -0.4] },
  { name: "sidepod_R",    bit: 5, pivot: [-0.64, 0.10, -0.05], half: [0.24, 0.25, 0.86], mass: 11.0, rest: 0.24, color: 0xed3b31, kick: [-3.8, 2.6, -0.4] },
  { name: "mirror_L",     bit: 6, pivot: [0.47, 0.44, 0.59], half: [0.20, 0.11, 0.14], mass: 1.2, rest: 0.34, color: 0xed3b31, kick: [3.4, 3.6, 0.8] },
  { name: "mirror_R",     bit: 7, pivot: [-0.47, 0.44, 0.59], half: [0.20, 0.11, 0.14], mass: 1.2, rest: 0.34, color: 0xed3b31, kick: [-3.4, 3.6, 0.8] },
  { name: "engine_cover", bit: 8, pivot: [0.0, 0.63, -0.80], half: [0.32, 0.25, 0.45], mass: 10.5, rest: 0.24, color: 0xed3b31, kick: [0.0, 4.4, -1.8] },
  { name: "diffuser",     bit: 9, pivot: [0.0, -0.075, HUB_R - 0.285], half: [0.375, 0.09, 0.14], mass: 6.5, rest: 0.26, color: 0x1b1f26, kick: [0.0, 2.4, -3.8] },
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
const MAX_PANELS = 72;
const MAX_POLES = 56;
const MAX_BITS = 96;
const MAX_CLOTHS = 12;
const MAX_DENTS = 8;

// How a rigid body touches things: at 8 corners, or on the rims of a cylinder about its local X (wheel) or Y (tyre)
const SHAPE_BOX = 0;
const SHAPE_WHEEL = 1;
const SHAPE_TYRE = 2;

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
const CONCRETE_SHARD_PALETTE = [0x74736d, 0x5e5d58, 0x181c24, 0xb80d14, 0x8b8a84];
const WOOD_SHARD_PALETTE = [0x6e4b2c, 0x52361e, 0x8c643c, 0x5f4428, 0x1b1f26];
const TREE_CANOPY_PALETTE = [0x2c4a20, 0x3b5c2a, 0x4e4a26, 0x5a4630, 0x24401a, 0x48602e];
const MASONRY_CHUNK_PALETTE = [0x74736d, 0x8b8a84, 0x5e5d58, 0x9c9a93];
const ROCK_CHUNK_PALETTE = [0x7e3b24, 0x6a301c, 0x8e4a2e, 0x562616];
const ROCK_SHARD_PALETTE = [0x7e3b24, 0x6a301c, 0x8e4a2e, 0x562616, 0x1b1f26];
const RUBBER_SHARD_PALETTE = [0x181b20, 0x22262c, 0x121519, 0xb80d14];
const FOAM_SHARD_PALETTE = [0xf2f4f8, 0xdce0e6, 0xdc2e26, 0x1a1e24];
const PLASTIC_SHARD_PALETTE = [0xff6818, 0xf6f8fa, 0xe85010];
// Grandstand smash debris: moulded stadium seats, drink cups / food trays, railing tubes, sponsor boards
const MAX_WRECK = 40; // five hits
const BOARD_PALETTE = [0xc4c6c9, 0x2c4a7c, 0x98222e, 0xb08e2c];

// ---------------------------------------------------------------- What things are made of
// Loose bits: [colour, width, height, depth] in metres; one rounded shape serves cushions, boxes, tins and food.
const HOUSEHOLD_BITS = [
  [0x7d2f2b, 0.42, 0.13, 0.42], [0x35506b, 0.40, 0.12, 0.40], [0xb9a98c, 0.55, 0.05, 0.34], [0xd9d5cb, 0.24, 0.17, 0.16],
  [0x8c6b45, 0.34, 0.26, 0.26], [0xc7c9cc, 0.22, 0.11, 0.22], [0x3d3f42, 0.30, 0.05, 0.22], [0x9c3a2a, 0.11, 0.16, 0.11], [0xe4e2da, 0.13, 0.24, 0.13],
];
const FOOD_BITS = [
  [0x6b3a1c, 0.11, 0.05, 0.11], [0xb98046, 0.13, 0.07, 0.13], [0x8a2a18, 0.17, 0.035, 0.035], [0xc9a35a, 0.15, 0.05, 0.05],
  [0x47602a, 0.09, 0.035, 0.08], [0xb5281e, 0.07, 0.17, 0.07], [0xd8a92c, 0.06, 0.16, 0.06], [0xe9e7e0, 0.24, 0.02, 0.24], [0xeceae4, 0.24, 0.02, 0.24],
];
const DRINK_BITS = [[0xd8dadd, 0.07, 0.12, 0.07], [0xb3261e, 0.07, 0.12, 0.07], [0x2c5da0, 0.07, 0.12, 0.07], [0x2f5a35, 0.075, 0.24, 0.075]];
const COAL_BITS = [[0x17120f, 0.05, 0.035, 0.045], [0x2a1a12, 0.04, 0.03, 0.04], [0x0f0e0d, 0.055, 0.035, 0.045]];
const SOIL_BITS = [[0x3a2618, 0.07, 0.05, 0.06], [0x4a3220, 0.05, 0.04, 0.05], [0x4f7a34, 0.12, 0.05, 0.10], [0xc4483a, 0.05, 0.04, 0.05]]; // earth, leaves, a flower
const RUBBER_CHUNKS = [[0x15171a, 0.10, 0.035, 0.07], [0x1b1d20, 0.16, 0.03, 0.06], [0x111315, 0.07, 0.04, 0.05]];
const WOOD_SPLIT = [0xa07a4c, 0x7e5c37, 0xc09a68, 0x5f4428];
const GLASS_TINT = [0xbfd0cc, 0xd6e2df, 0x9fb4b0, 0xe6eeec];
const GRP_WHITE = [0xe3e1da, 0xd3d0c6, 0xc9c4b6, 0xb6b0a2]; // fibreglass skin and its yellowed inside
const ALLOY = [0xb4b9be, 0x969ca3, 0xc9cdd1, 0x7a8087];
const CONCRETE_CHIPS = [0x8b8a84, 0x74736d, 0x9c9a93, 0x5e5d58];
const CANVAS = [0xe9e6de, 0xb8322a, 0x2b4f86, 0x3f6b45, 0xd9a336];

/**
 * How each kind of thing comes apart. `whole`: the thing itself is gone from view after the hit, so the pieces have
 * to add up to it. Otherwise it stays (the physics shoves it along) and only sheds what the hit tore off.
 * panels: [count at severity 1, smallest side, largest side, thickness], split boards instead of sheets with
 * `planks`; poles: [count, length, diameter]. tint: how much of it carries the reported paint, for the things whose
 * paint really differs from one to the next.
 */
const VEHICLE = { mat: 1, tint: 0.7, panels: [5, 0.35, 1.1, 0.5], skin: ALLOY, poles: [1, 0.9, 0.04], glass: 22, chips: 14 };
const SMASH = {
  coach: { mat: 1, tint: 0.3, panels: [9, 0.4, 1.3, 0.8], skin: GRP_WHITE, poles: [2, 1.6, 0.04], glass: 30, chips: 20, bits: HOUSEHOLD_BITS, nBits: 7, cloth: 1, clothSkin: [0x7c6a54, 0x9a8f7e] },
  food_truck: { mat: 1, panels: [7, 0.4, 1.1, 0.7], skin: [0xd8d3c6, 0xb5442f, 0xc9ccd0], poles: [2, 1.4, 0.04], glass: 18, chips: 18, bits: FOOD_BITS, nBits: 12 },
  tv_truck: { mat: 1, panels: [7, 0.5, 1.5, 0.7], skin: [0xdfe2e5, 0x9aa0a6, 0x2d3238], poles: [2, 1.3, 0.05], glass: 14, chips: 18 },
  restroom: { mat: 6, panels: [4, 0.3, 0.8, 0.3], skin: [0x2f6fa8, 0x2c7a56, 0xe2e5e6], chips: 18 },
  pickup: VEHICLE, medical_car: VEHICLE, ambulance: VEHICLE, fire_pickup: VEHICLE, course_car: VEHICLE, parked_car: VEHICLE,
  jumbotron: { mat: 1, panels: [9, 0.5, 1.4, 0.7], skin: [0x23272c, 0x30353b, 0x15181b], poles: [4, 1.8, 0.07], glass: 26, chips: 22 },
  grill: { mat: 1, tint: 0.7, panels: [2, 0.3, 0.6, 0.5], skin: [0x2b2d30, 0x9da2a7], poles: [2, 0.6, 0.03], chips: 6, bits: COAL_BITS, nBits: 14, ash: true, food: 6 },
  prep_table: { planks: true, mat: 3, panels: [6, 0.5, 1.5, 0.35], skin: WOOD_SPLIT, poles: [3, 0.75, 0.035], chips: 16, bits: FOOD_BITS, nBits: 12 },
  serving_table: { planks: true, mat: 3, panels: [6, 0.5, 1.5, 0.35], skin: WOOD_SPLIT, poles: [3, 0.75, 0.035], chips: 16, bits: FOOD_BITS, nBits: 16 },
  table: { planks: true, mat: 3, panels: [7, 0.5, 1.6, 0.35], skin: WOOD_SPLIT, poles: [3, 0.75, 0.04], chips: 20, bits: FOOD_BITS, nBits: 8 },
  cooler: { mat: 6, panels: [2, 0.3, 0.6, 0.5], skin: [0x2f63a5, 0xe6e8ea], chips: 6, bits: DRINK_BITS, nBits: 12, whole: true },
  camp_chair: { mat: 6, tint: 1, poles: [5, 0.75, 0.024], cloth: 1, clothSize: 0.6, clothSkin: [0x27477a, 0x7a2b28, 0x2f5a3d], whole: true },
  bin: { mat: 6, panels: [4, 0.35, 0.8, 0.5], skin: [0x2e4a3a, 0x24392e], chips: 6, bits: DRINK_BITS, nBits: 10, whole: true },
  rope_post: { mat: 3, poles: [1, 1.1, 0.06], chips: 5, whole: true },
  camp_flagpole: { mat: 1, tint: 1, poles: [2, 2.6, 0.045], cloth: 1, clothSize: 1.3, whole: true },
  awning: { mat: 5, tint: 1, poles: [4, 2.2, 0.04], cloth: 2, clothSize: 2.6, whole: true },
  gazebo: { mat: 5, tint: 1, poles: [8, 2.2, 0.04], cloth: 2, clothSize: 2.6, whole: true },
  tent: { mat: 5, tint: 1, poles: [6, 2.0, 0.045], cloth: 2, clothSize: 1.7, whole: true },
  small_tent: { mat: 5, tint: 1, poles: [4, 1.7, 0.018], cloth: 1, clothSize: 1.4, whole: true },
  umbrella_table: { planks: true, mat: 5, tint: 1, panels: [4, 0.4, 1.0, 0.35], skin: WOOD_SPLIT, poles: [3, 1.5, 0.04], cloth: 1, clothSize: 1.3, bits: DRINK_BITS, nBits: 5, chips: 8, whole: true },
  booth: { mat: 3, panels: [5, 0.3, 0.9, 0.25], skin: [0xa07a4c, 0xd8d3c6, 0xb5442f], poles: [4, 1.6, 0.05], chips: 20, bits: DRINK_BITS, nBits: 10 },
  moped: { mat: 6, tint: 0.7, panels: [3, 0.18, 0.45, 0.4], skin: [0xe3e1da, 0x9aa0a6, 0x23272c], poles: [2, 0.5, 0.025], glass: 5, chips: 12 },
  bike: { mat: 1, poles: [3, 0.5, 0.022], chips: 5, skin: [0x23272c, 0x9aa0a6] },
  telly: { mat: 6, panels: [2, 0.25, 0.55, 0.3], skin: [0x15181b, 0x23272c], glass: 14, chips: 9 },
  planter: { planks: true, mat: 3, panels: [2, 0.3, 0.7, 0.3], skin: WOOD_SPLIT, chips: 8, bits: SOIL_BITS, nBits: 14 },
  tyres: { mat: 0, bits: RUBBER_CHUNKS, nBits: 5 },
  hammock: { mat: 1, poles: [2, 0.8, 0.035] },
  firebowl: { mat: 1, poles: [1, 0.4, 0.03], bits: COAL_BITS, nBits: 16, ash: true },
  log: { planks: true, mat: 3, panels: [1, 0.35, 0.7, 0.4], skin: WOOD_SPLIT, chips: 12 },
  paddling_pool: { mat: 5, tint: 1, cloth: 1, clothSize: 1.1, whole: true },
  stand_panel: { mat: 2, panels: [2, 0.5, 1.2, 0.6], skin: [0xd8dadd, 0x2b4f86, 0xb8322a], poles: [3, 1.3, 0.045], rubble: 26, chips: 6 },
};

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
  COLLIDER_MATERIAL.STEEL,    // 9 another car
  COLLIDER_MATERIAL.STEEL,    // 10 MOVABLE
];

const BREAK_SPEED_BY_KIND = [0, 0, 0, 0, 0, 2.0, 3.0, 7.0, 26.0];

/** Loose tyre (radius 0.42 m, height 0.34 m, scaled per piece): hollow carcass, round shoulders, two rain grooves. */
function buildLooseTireGeo() {
  const half = [
    [0.33, 0.115, 0.16], [0.222, 0.148, 0.42], [0.236, 0.166, 0.6], [0.30, 0.177, 0.74], [0.362, 0.170, 0.7],
    [0.398, 0.148, 0.8], [0.415, 0.116, 0.92], [0.42, 0.076, 0.96], [0.42, 0.060, 0.8], [0.399, 0.055, 0.3],
    [0.399, 0.037, 0.3], [0.42, 0.032, 0.86],
  ]; // radius, height, brightness
  const all = [...half.map(([r, y, v]) => [r, -y, v]), ...half.slice().reverse(), [half[0][0], -half[0][1], half[0][2]]];
  const geo = new THREE.LatheGeometry(all.map(([r, y]) => new THREE.Vector2(r, y)), 24);
  const count = geo.attributes.position.count;
  const col = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const v = all[i % all.length][2];
    col[i * 3] = v;
    col[i * 3 + 1] = v;
    col[i * 3 + 2] = v * 1.02;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Tapered orange/white striped apex bollard geometry (centered vertically in [-0.26, +0.26]). */
function buildBollardGeo() {
  const geo = new THREE.CylinderGeometry(0.046, 0.066, 0.52, 8, 4);
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    // Two crisp reflective white bands over hi-vis fluorescent orange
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

/** Cached procedural 128x128 speckled EPS polystyrene grain + torn red/black stripe DataTexture (boot-once). */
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

      // Torn printed crimson-red + charcoal-black stripe fragment along one angled corner
      const tearJitter = (bestShade - 0.96) * 0.55 + Math.sin(u * 19.0 + v * 11.0) * 0.025;
      const bandCoord = u * 0.72 + v * 0.69 + tearJitter;
      let r = 242 * grain;
      let g = 244 * grain;
      let b = 248 * grain;
      if (bandCoord < 0.34) {
        // Torn crimson brake-board stripe print over EPS bead relief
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

/** Sheet of bodywork, plywood or tin torn off something: 1 x 1 m, bent, with ragged edges and two faces. */
function buildPanelGeo() {
  const g = new THREE.BoxGeometry(1, 1, 0.024, 6, 5, 1).toNonIndexed();
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const hash = (a, b) => { const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return n - Math.floor(n); };
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = hash(Math.round(x * 6), Math.round(y * 5) + 7);
    const edge = Math.max(Math.abs(x), Math.abs(y)) > 0.49 ? 1 : 0;
    p.setX(i, x * (1 - edge * 0.24 * r));
    p.setY(i, y * (1 - edge * 0.28 * (1 - r)));
    // One hard crease across the sheet and small dents everywhere
    p.setZ(i, z + 0.16 * (Math.abs(x * 0.8 + y * 0.6) - 0.22) + (r - 0.5) * 0.045);
    const v = z < 0 ? 0.55 + 0.2 * r : edge ? 0.62 : 0.86 + 0.14 * r; // the back is the unpainted side
    col[i * 3] = v; col[i * 3 + 1] = v * (z < 0 ? 0.97 : 1); col[i * 3 + 2] = v * (z < 0 ? 0.9 : 1);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Tube, plank or tent pole, 1 m long and 1 m thick (scaled per piece), kinked where it gave way. */
function buildPoleGeo() {
  const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 7, 4);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    p.setX(i, p.getX(i) + Math.max(0, 0.62 - Math.abs(y) * 1.6) * 1.5);
  }
  g.computeVertexNormals();
  return g;
}

/** Rounded block for cushions, boxes, tins, buns; scaled per piece to its size in metres. */
function buildBitGeo() {
  const g = new THREE.BoxGeometry(1, 1, 1, 3, 3, 3);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const l = v.length();
    v.multiplyScalar(1 + (0.56 / l - 1) * 0.55); // half way between a box and a ball
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Torn canvas, 1 x 1 m in the XZ plane. The folds are made on the graphics card, see clothMaterial. */
function buildClothGeo() {
  const g = new THREE.PlaneGeometry(1, 1, 14, 12);
  g.rotateX(-Math.PI / 2);
  return g;
}

function clothMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
  mat.customProgramCacheKey = () => "ApexTornCloth2026_v1";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec4 aCloth; // seed, flutter 0..1, time, size in metres
        vec3 clothAt(vec2 p) {
          float s = aCloth.x * 41.0, fl = aCloth.y, t = aCloth.z, L = aCloth.w;
          vec2 q = p;
          // Torn outline, drawn together into folds
          q *= 1.0 - 0.16 * sin(atan(p.y, p.x) * 5.0 + s) * smoothstep(0.30, 0.5, length(p));
          q *= 0.80;
          vec2 w = p * L;
          float fold = sin(w.x * 5.1 + s + sin(w.y * 2.3 + s * 1.7) * 1.4) * 0.036 + sin(w.y * 6.3 - s + sin(w.x * 3.1 - s) * 1.2) * 0.026;
          float heap = 0.10 * exp(-dot(p - 0.18 * vec2(sin(s), cos(s * 1.3)), p - 0.18 * vec2(sin(s), cos(s * 1.3))) * 16.0);
          float wave = sin(w.x * 2.2 + t * 7.0 + s) * 0.16 + sin(w.y * 2.9 - t * 9.0 + s) * 0.10;
          float h = mix(abs(fold) + heap + 0.012, wave, fl);
          return vec3(q.x, h, q.y);
        }`)
      .replace("#include <beginnormal_vertex>", `
        vec3 cloth0 = clothAt(position.xz);
        vec3 clothX = clothAt(position.xz + vec2(0.03, 0.0)) - cloth0;
        vec3 clothZ = clothAt(position.xz + vec2(0.0, 0.03)) - cloth0;

        vec3 objectNormal = normalize(cross(clothZ, clothX));`)
      .replace("#include <begin_vertex>", "vec3 transformed = cloth0;");
  };
  return mat;
}

/** A cable or last fastener between a loose part (`own`, in its axes) and the car (`car`, in the car's axes). */
function makeTether() {
  return { car: new THREE.Vector3(), own: new THREE.Vector3(), last: new THREE.Vector3(), len: 0.5, hold: 18, left: 0, grind: 0, fresh: true, taut: false };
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
    prev: new THREE.Vector3(),
    hull: null,
    gx: NaN, gz: NaN, gy: 0, gsx: 0, gsz: 0, // ground last read, and its slope
    shape: SHAPE_BOX,
    reach: Math.max(hx, hy, hz),
    ix: 1, iy: 1, iz: 1, // inverse inertia per unit mass, set by shapeBody
    falls: false, // a tyre or wheel that has run out of roll and lies down now
    tether: null,
  };
}

/** Give a body its shape and size for the impulse solver. */
function shapeBody(b, shape, hx, hy, hz) {
  b.shape = shape;
  b.hx = hx; b.hy = hy; b.hz = hz;
  if (shape === SHAPE_BOX) {
    b.reach = Math.hypot(hx, hy, hz);
    b.ix = 3 / (hy * hy + hz * hz);
    b.iy = 3 / (hx * hx + hz * hz);
    b.iz = 3 / (hx * hx + hy * hy);
    // A very thin rod or sheet would spin up without limit about its thin axis
    const most = 6 / (b.reach * b.reach) * 6;
    b.ix = Math.min(b.ix, most); b.iy = Math.min(b.iy, most); b.iz = Math.min(b.iz, most);
  } else {
    const rad = shape === SHAPE_WHEEL ? hy : hx, half = shape === SHAPE_WHEEL ? hx : hy;
    b.reach = Math.hypot(rad, half);
    const about = 1 / (0.62 * rad * rad), across = 1 / (0.31 * rad * rad + (half * half) / 3);
    b.ix = shape === SHAPE_WHEEL ? about : across;
    b.iy = shape === SHAPE_WHEEL ? across : about;
    b.iz = across;
  }
  return b;
}

const HULL_MAX = 72;
/**
 * The outermost points of a drawn part, seen from its pivot: what it really stands on. A box round a wing or a side pod
 * leaves it a hand's breadth above the road.
 */
function hullOf(obj, pos, quat, scale, pivot) {
  const M = new THREE.Matrix4(), up = new THREE.Matrix4(), v = new THREE.Vector3(), all = [];
  const base = new THREE.Matrix4().compose(new THREE.Vector3().copy(pos).sub(pivot), quat, scale);
  (function walk(o, m) {
    const at = o.isMesh && o.geometry?.attributes?.position;
    if (at && !o.isInstancedMesh && !o.material?.transparent) for (let i = 0, step = Math.ceil(at.count / 1500); i < at.count; i += step) { v.fromBufferAttribute(at, i).applyMatrix4(m); if (Number.isFinite(v.x + v.y + v.z)) all.push(v.x, v.y, v.z); }
    for (const c of o.children) if (c.visible) { up.compose(c.position, c.quaternion, c.scale); walk(c, new THREE.Matrix4().multiplyMatrices(m, up)); }
  })(obj, M.copy(base));
  if (all.length < 12) return null;
  const best = new Set();
  for (let k = 0; k < 140; k++) { // evenly round the sphere
    const y = 1 - (2 * k + 1) / 140, r = Math.sqrt(1 - y * y), a = k * 2.399963, x = Math.cos(a) * r, z = Math.sin(a) * r;
    let top = -Infinity, at = 0;
    for (let i = 0; i < all.length; i += 3) { const d = all[i] * x + all[i + 1] * y + all[i + 2] * z; if (d > top) { top = d; at = i; } }
    best.add(at);
  }
  const out = [];
  for (const i of best) { // neighbours a centimetre apart are one point
    let near = out.length >= HULL_MAX * 3;
    for (let k = 0; k < out.length && !near; k += 3) near = Math.hypot(out[k] - all[i], out[k + 1] - all[i + 1], out[k + 2] - all[i + 2]) < 0.008;
    if (!near) out.push(all[i], all[i + 1], all[i + 2]);
  }
  return Float32Array.from(out);
}

const makeRigid = (shape, hx, hy, hz, restitution, friction, airDrag, angDrag, material, sparks = false) =>
  shapeBody(makeBodyState(hx, hy, hz, restitution, friction, airDrag, angDrag, material, shape === SHAPE_WHEEL, sparks), shape, hx, hy, hz);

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

const CELL = 6; // m, side of one square of the collider grid
const CELL_MARGIN = 1.5; // m, a body only looks into its own square, so boxes are entered this far around themselves
const FENCE_H = 2.24; // m, catch-fence standing on every perimeter guardrail
const cellKey = (x, z) => (Math.floor(x / CELL) + 2048) * 4096 + (Math.floor(z / CELL) + 2048);

/** Everything solid that debris can land against: a grid of boxes, plus the few that were knocked loose. */
class DebrisWorld {
  constructor() {
    this.cells = new Map();
    this.byId = new Map();
    this.moved = []; // boxes the car has shoved out of place; they carry a full rotation and a speed
    this.count = 0;
  }

  add(id, kind, material, tag, pos, yaw, half) {
    if (!pos || !half || this.byId.has(id)) return;
    const c = Math.cos(yaw || 0), s = Math.sin(yaw || 0);
    // Boulder boxes are drawn round their longest points and tree boxes round the bark: stay inside both
    const k = kind === 4 ? 0.8 : kind === 3 ? 0.8 : 1;
    const box = {
      id, kind, material, tag,
      on: true, loose: false,
      x: pos[0], y: pos[1], z: pos[2],
      hx: half[0] * k, hy: half[1], hz: half[2] * k,
      fence: kind === 1 && (id >>> 31) === 0 ? FENCE_H : 0,
      m: [c, 0, -s, 0, 1, 0, s, 0, c],
      vx: 0, vy: 0, vz: 0,
      radius: Math.hypot(half[0], half[1], half[2]),
      home: null,
    };
    this.byId.set(id, box);
    this.count++;
    const ex = Math.abs(c) * box.hx + Math.abs(s) * box.hz + CELL_MARGIN;
    const ez = Math.abs(s) * box.hx + Math.abs(c) * box.hz + CELL_MARGIN;
    const x1 = Math.floor((box.x + ex) / CELL), z1 = Math.floor((box.z + ez) / CELL);
    for (let ix = Math.floor((box.x - ex) / CELL); ix <= x1; ix++) {
      for (let iz = Math.floor((box.z - ez) / CELL); iz <= z1; iz++) {
        // A long guardrail at an angle crosses few of the squares its bounds cover
        const dx = (ix + 0.5) * CELL - box.x, dz = (iz + 0.5) * CELL - box.z, r = CELL * 0.7072 + CELL_MARGIN;
        if (Math.abs(dx * c - dz * s) > box.hx + r || Math.abs(dx * s + dz * c) > box.hz + r) continue;
        const key = (ix + 2048) * 4096 + (iz + 2048);
        const list = this.cells.get(key);
        if (list) list.push(box);
        else this.cells.set(key, [box]);
      }
    }
  }

  near(x, z) {
    return this.cells.get(cellKey(x, z)) ?? null;
  }

  /** Take a box out of the grid once: it broke, or it is somewhere else now. */
  loosen(id) {
    const box = this.byId.get(id >>> 0);
    if (!box || !box.on) return null;
    box.on = false;
    return box;
  }

  restore() {
    for (const box of this.byId.values()) {
      box.on = true;
      if (!box.loose) continue;
      box.loose = false;
      [box.x, box.y, box.z] = box.home;
      for (let k = 0; k < 9; k++) box.m[k] = box.home[3 + k];
      box.vx = box.vy = box.vz = 0;
    }
    this.moved.length = 0;
  }
}

/** Distance from the asphalt edge at (x, z), negative on the road, 99 far away. */
function makeRoadEdge(track) {
  const pts = track?.center, width = track?.width;
  if (!pts?.length || !width?.length) return null;
  const SIDE = 16, cells = new Map();
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const ix = Math.floor(pts[i][0] / SIDE), iz = Math.floor(pts[i][2] / SIDE);
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const key = (ix + a + 2048) * 4096 + (iz + b + 2048);
        const list = cells.get(key);
        if (list) list.push(i);
        else cells.set(key, [i]);
      }
    }
  }
  return (x, z) => {
    const list = cells.get((Math.floor(x / SIDE) + 2048) * 4096 + (Math.floor(z / SIDE) + 2048));
    if (!list) return 99;
    let best = Infinity, at = -1;
    for (let k = 0; k < list.length; k++) {
      const p = pts[list[k]], dx = x - p[0], dz = z - p[2], d = dx * dx + dz * dz;
      if (d < best) { best = d; at = list[k]; }
    }
    // Measured across the road, from the nearer of the two pieces that meet at this sample
    const p = pts[at], q = pts[(at + 1) % n], o = pts[(at + n - 1) % n];
    const dx = x - p[0], dz = z - p[2];
    const f = (q[0] - p[0]) * dx + (q[2] - p[2]) * dz > 0 ? q : o;
    const tx = f[0] - p[0], tz = f[2] - p[2], len = Math.hypot(tx, tz) || 1;
    return Math.abs(dx * tz - dz * tx) / len - (width[at] ?? 10) * 0.5;
  };
}

/**
 * Structural parent-child detachment cascade (render/debris-only; zero sim.wasm impact):
 *   • SIM_PART_NOSE_CONE (bit 2) -> front_wing_L (bit 0) & front_wing_R (bit 1)
 *   • SIM_PART_SIDEPOD_L (bit 4) -> mirror_L (bit 6)
 *   • SIM_PART_SIDEPOD_R (bit 5) -> mirror_R (bit 7)
 */
function withChildParts(partFlags) {
  let flags = (partFlags | 0) >>> 0;
  if (flags & (1 << 2)) flags |= (1 << 0) | (1 << 1);
  if (flags & (1 << 4)) flags |= 1 << 6;
  if (flags & (1 << 5)) flags |= 1 << 7;
  return flags >>> 0;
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

    // Solid things for debris to land against, and what the ground is made of
    this._world = new DebrisWorld();
    this._entries = null;
    this._items = null;
    this._roadEdge = makeRoadEdge(track);
    this._R = new Float64Array(9);
    this._T = new Float64Array(3);
    this._U = new Float64Array(3);
    this._P = new Float64Array(3 * HULL_MAX);
    this._hitSide = 0;
    this._hitPush = 0;
    this._knocks = 0;
    this._knockAudio = null;
    this._hasCarPose = false;
    this._carVel = new THREE.Vector3();
    this._carLast = new THREE.Vector3(NaN, 0, 0);
    this._blow = 0; // m/s of the last hard hit, fades within a second: decides what hangs on and what flies
    this._itemPos = new THREE.Vector3();
    this._itemVel = new THREE.Vector3();
    this._itemAt = new THREE.Vector3();
    this._itemHit = new THREE.Vector3();
    this._itemNrm = new THREE.Vector3();
    this._smashFoot = new THREE.Vector3();
    this._hurt = [];
    this._dentInv = new THREE.Matrix4();
    this._dentJobs = Array.from({ length: MAX_DENTS }, () => ({ rec: null, mesh: 0, radius: 1, depth: 0, at: new THREE.Vector3(), dir: new THREE.Vector3() }));
    this._dentCount = 0;
    effects?.setWorld?.({
      ground: ambience?.userData?.sampleGroundHeight ?? null,
      roadEdge: this._roadEdge,
      biome: track?.center ? inferCircuitBiome(track) : "alpine",
    });
    this.setColliders(ambience?.userData?.worldColliders ?? null, ambience?.userData?.layout ?? null);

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

      const body = makeRigid(SHAPE_BOX, half[0], half[1], half[2], def.rest, 0.55, 0.42, 0.55, COLLIDER_MATERIAL.STEEL, true);
      if (partObj) {
        const H = body.hull = hullOf(partObj, partObj.position, partObj.quaternion, partObj.scale, pivotVec), h = [0, 0, 0];
        if (H) {
          for (let i = 0; i < H.length; i++) h[i % 3] = Math.max(h[i % 3], Math.abs(H[i]));
          shapeBody(body, SHAPE_BOX, Math.max(0.02, h[0]), Math.max(0.02, h[1]), Math.max(0.02, h[2]));
        }
      }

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
        tether: makeTether(),
      };
    });

    // ---- 2. Detached Wheel Rigid Bodies (4 slots, bits 10..13)
    this._detachedWheels = [];
    for (let w = 0; w < 4; w++) {
      const wheelObj = typeof buildWheelFn === "function" ? buildWheelFn(1) : buildFallbackWheel();
      wheelObj.name = `Detached wheel_${w}`;
      wheelObj.userData.setSide?.(w % 2 ? 1 : -1);
      wheelObj.visible = false;
      this.root.add(wheelObj);
      const body = makeRigid(SHAPE_WHEEL, WHEEL_HALF_W, WHEEL_RADIUS, WHEEL_RADIUS, 0.52, 0.75, 0.10, 0.14, COLLIDER_MATERIAL.RUBBER);
      this._detachedWheels.push({ index: w, mesh: wheelObj, body, tether: makeTether() });
    }
    // Two more for wheels torn off other cars
    this._spareWheels = [];
    this._spareNext = 0;
    for (let w = 0; w < 2; w++) {
      const mesh = typeof buildWheelFn === "function" ? buildWheelFn(1) : buildFallbackWheel();
      mesh.name = `Spare detached wheel_${w}`;
      mesh.visible = false;
      this.root.add(mesh);
      this._spareWheels.push({
        mesh, body: makeRigid(SHAPE_WHEEL, WHEEL_HALF_W, WHEEL_RADIUS, WHEEL_RADIUS, 0.52, 0.75, 0.10, 0.14, COLLIDER_MATERIAL.RUBBER),
      });
    }
    // The cables that keep a broken wheel on the car
    this._cableMesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.011, 0.011, 1, 5), new THREE.MeshStandardMaterial({ color: 0x191a1c, roughness: 0.7 }), 8,
    );
    this._cableMesh.name = "Wheel tethers";
    this._cableMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._cableMesh.frustumCulled = false;
    this._cableMesh.castShadow = false;
    this._cableMesh.count = 0;
    this._cableMesh.visible = false;
    this.root.add(this._cableMesh);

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
      () => makeRigid(SHAPE_TYRE, 0.33, 0.15, 0.33, 0.55, 0.75, 0.12, 0.20, COLLIDER_MATERIAL.RUBBER),
    );

    // 3b. 12 Cartwheeling orange/white apex bollards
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
      () => makeRigid(SHAPE_BOX, 0.056, 0.26, 0.056, 0.42, 0.45, 0.35, 0.45, COLLIDER_MATERIAL.PLASTIC),
    );

    // 3c. 48 Exploding brake-board / chevron foam chunks (cached 128x128 EPS grain + stripe fragment)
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
      () => makeRigid(SHAPE_BOX, 0.18, 0.13, 0.036, 0.18, 0.42, 1.10, 0.90, COLLIDER_MATERIAL.FOAM),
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
      () => makeRigid(SHAPE_BOX, 0.42, 1.30, 0.12, 0.20, 0.60, 0.20, 0.35, COLLIDER_MATERIAL.STEEL, true),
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

    // 3g. Sheets of bodywork, plywood and cladding; 3h. tubes, planks and tent poles; 3i. household things and food
    this._panelPool = initPool(
      "Debris panels", buildPanelGeo(),
      new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.12, side: THREE.DoubleSide }),
      MAX_PANELS, true, () => makeRigid(SHAPE_BOX, 0.4, 0.3, 0.04, 0.2, 0.55, 0.3, 0.5, COLLIDER_MATERIAL.STEEL),
    );
    this._polePool = initPool(
      "Debris poles", buildPoleGeo(), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.25 }),
      MAX_POLES, true, () => makeRigid(SHAPE_BOX, 0.03, 0.6, 0.03, 0.25, 0.5, 0.12, 0.35, COLLIDER_MATERIAL.STEEL),
    );
    this._bitPool = initPool(
      "Debris household bits", buildBitGeo(), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0 }),
      MAX_BITS, true, () => makeRigid(SHAPE_BOX, 0.1, 0.1, 0.1, 0.24, 0.62, 0.35, 0.6, COLLIDER_MATERIAL.PLASTIC),
    );
    this._panelPool.mesh.castShadow = true;
    // 3j. Torn canvas
    const clothGeo = buildClothGeo();
    this._clothArr = new Float32Array(MAX_CLOTHS * 4);
    this._clothAttr = new THREE.InstancedBufferAttribute(this._clothArr, 4).setUsage(THREE.DynamicDrawUsage);
    clothGeo.setAttribute("aCloth", this._clothAttr);
    this._clothPool = initPool("Debris canvas", clothGeo, clothMaterial(), MAX_CLOTHS, true, () => {
      const b = makeRigid(SHAPE_BOX, 0.5, 0.05, 0.5, 0, 0.8, 1.5, 1.5, COLLIDER_MATERIAL.FOAM);
      b.flutter = 0;
      b.size = 1;
      return b;
    });
    this._rigidPools = new Set([this._tirePool, this._bollardPool, this._foamPool, this._postPool, this._panelPool, this._polePool, this._bitPool]);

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
    this._wreckFalls = Array.from({ length: MAX_WRECK }, () => ({ on: false, t: 0, time: 1, from: new THREE.Vector3(), to: new THREE.Vector3(), qFrom: new THREE.Quaternion(), qTo: new THREE.Quaternion(), size: new THREE.Vector3(), hop: 0 }));
    this._wreckFalling = 0;
    this._tierStand = null; // the stand hit last: loose seats settle on its steps, not under them
    this.root.add(this._wreckMesh);

    this._allPools = [
      this._tirePool,
      this._bollardPool,
      this._foamPool,
      this._postPool,
      this._shardPool,
      this._rockPool,
      this._panelPool,
      this._polePool,
      this._bitPool,
      this._clothPool,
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

  /**
   * What debris can land against: the kernel's world colliders and the track's own props. The constructor already
   * calls it with the ambience's list; call it again only when the world is rebuilt.
   */
  setColliders(worldColliders, layout = null) {
    const W = (this._world = new DebrisWorld());
    this._entries = worldColliders ?? null;
    this._items = layout?.items ?? null;
    if (worldColliders) {
      for (let i = 0; i < worldColliders.length; i++) {
        const c = worldColliders[i];
        W.add((c.id ?? i + 1) >>> 0, c.kind, c.material, c.tag ?? null, c.pos, c.yaw, c.half);
      }
    }
    const props = this.track?.props;
    if (props) {
      for (let i = 0; i < props.length; i++) {
        const p = props[i];
        W.add((0x80000000 | i) >>> 0, p.type, DEFAULT_MAT_BY_KIND[p.type] ?? 1, null, p.pos, p.yaw, p.half);
      }
    }
  }

  /**
   * Tell the debris where the physics has moved things: pass sim.movedObjects() (records {id, pos, quat, vel} with
   * a `.count`) every frame, or after every frame in which one is awake.
   */
  syncMoved(list) {
    const W = this._world;
    W.moved.length = 0;
    const n = list ? (list.count ?? list.length) : 0;
    for (let i = 0; i < n; i++) {
      const o = list[i], box = W.byId.get(o.id >>> 0);
      if (!box) continue;
      if (box.on) this._freeBox(box.id);
      if (!box.loose) {
        box.loose = true;
        box.home = [box.x, box.y, box.z, ...box.m];
      }
      readVec3(o.pos, this._itemAt, box.x, box.y, box.z);
      box.x = this._itemAt.x; box.y = this._itemAt.y; box.z = this._itemAt.z;
      readVec3(o.vel, this._itemAt, 0, 0, 0);
      box.vx = this._itemAt.x; box.vy = this._itemAt.y; box.vz = this._itemAt.z;
      this._readRotation(readQuat(o.quat, this._qTmp));
      const R = this._R, m = box.m;
      m[0] = R[0]; m[1] = R[3]; m[2] = R[6]; m[3] = R[1]; m[4] = R[4]; m[5] = R[7]; m[6] = R[2]; m[7] = R[5]; m[8] = R[8];
      W.moved.push(box);
    }
  }

  /** The thing is gone from its place: stop colliding with it there, and let what lay on or against it fall. */
  _freeBox(id) {
    const box = this._world.loosen(id);
    if (!box) return;
    const r = Math.hypot(box.hx, box.hy, box.hz) + 0.6;
    const wake = (b) => {
      if (!b.active || !b.sleeping) return;
      if ((b.pos.x - box.x) ** 2 + (b.pos.y - box.y) ** 2 + (b.pos.z - box.z) ** 2 < r * r) {
        b.sleeping = false;
        b.sleepTimer = 0;
      }
    };
    for (const pool of this._allPools) for (const b of pool.items) wake(b);
    for (const slot of this._carParts) wake(slot.body);
    for (const dw of this._detachedWheels) wake(dw.body);
    for (const dw of this._spareWheels) wake(dw.body);
  }

  /** The layout's record of a world collider (id = index + 1), or null for the track's own props. */
  _entryOf(id) {
    if (!this._entries || id <= 0 || id >= 0x80000000) return null;
    const e = this._entries[id - 1];
    return e && (e.id ?? id) >>> 0 === id ? e : null;
  }

  /** Tag of a world collider (contract B), or null. */
  _tagOf(id) {
    return id > 0 && id < 0x80000000 ? this._world.byId.get(id)?.tag ?? null : null;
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
    for (let i = 0; i < this._spareWheels.length; i++) if (this._spareWheels[i].body.active) total++;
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
    this._cableMesh.setMatrixAt(0, this._prewarmM4);
    this._cableMesh.instanceMatrix.needsUpdate = true;
    this._cableMesh.count = 1;
    this._cableMesh.visible = true;
    this._clothArr.set([0.3, 0.5, 0, 1]);
    this._clothAttr.needsUpdate = true;
    for (let w = 0; w < 6; w++) {
      const dw = this._detachedWheels[w] ?? this._spareWheels[w - 4];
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
    item.gx = NaN;
    item.falls = false;
    pool.dirty = true;
    return item;
  }

  /** Put a car part or wheel into the world at `pos`. */
  _startBody(body, pos) {
    body.active = true;
    body.sleeping = false;
    body.sleepTimer = 0;
    body.age = 0;
    body.gx = NaN;
    body.falls = false;
    body.tether = null;
    body.pos.copy(pos);
    body.prev.copy(pos);
  }

  // ------------------------------------------------------------------ Contact with the ground and with solid things

  /** Ground under a body as a plane, read again only when the body has moved on. */
  _readGround(b, flat) {
    const dx = b.pos.x - b.gx, dz = b.pos.z - b.gz;
    if (dx * dx + dz * dz < 0.06) return;
    const x = b.pos.x, z = b.pos.z;
    const raw = this._sampleGround(x, z);
    b.gx = x; b.gz = z;
    b.gy = Number.isFinite(raw) ? raw : this._fallbackGroundY;
    b.gsx = b.gsz = 0;
    if (!flat) {
      const e = 0.35;
      const sx = (this._sampleGround(x + e, z) - b.gy) / e, sz = (this._sampleGround(x, z + e) - b.gy) / e;
      if (Math.abs(sx) < 1.2) b.gsx = sx;
      if (Math.abs(sz) < 1.2) b.gsz = sz;
    }
    if (this._tierStand) {
      const step = this._tierHeight(x, z);
      if (step > b.gy && b.pos.y > step - 0.6) { b.gy = step; b.gsx = b.gsz = 0; }
    }
  }

  /**
   * Does a body that went from its old to its new place touch `box`? ex, ey, ez are its half sizes along the axes of
   * the box. Leaves the side it came in through (0..5: axis * 2 + (negative side)) in _hitSide and the way back out
   * in _hitPush, so fast parts cannot pass through a thin rail between two frames.
   */
  _touches(box, prev, pos, ex, ey, ez) {
    const m = box.m;
    const top = box.fence && ey > 0.09 ? box.fence : 0; // the wire stops panels and wheels, splinters fly through
    const cy = box.y + top * 0.5;
    const X = pos.x - box.x, Y = pos.y - cy, Z = pos.z - box.z;
    const PX = prev.x - box.x, PY = prev.y - cy, PZ = prev.z - box.z;
    let enter = -1, exit = 1, side = -1, push = Infinity, pushSide = -1, inside = true, was = Infinity, wasSide = -1;
    for (let a = 0; a < 3; a++) {
      const k = a * 3;
      const d = X * m[k] + Y * m[k + 1] + Z * m[k + 2];
      const p = PX * m[k] + PY * m[k + 1] + PZ * m[k + 2];
      const E = a === 0 ? box.hx + ex : a === 1 ? box.hy + top * 0.5 + ey : box.hz + ez;
      if (p >= E || p <= -E) {
        const sg = p > 0 ? 1 : -1;
        if (d * sg >= E) return false; // still outside this face
        const t = (p * sg - E) / Math.max(1e-9, (p - d) * sg);
        if (t > enter) { enter = t; side = a * 2 + (sg < 0 ? 1 : 0); }
      } else if (d >= E || d <= -E) {
        exit = Math.min(exit, (E - Math.abs(p)) / Math.max(1e-9, Math.abs(d - p)));
      }
      if (!(a === 1 && p < 0) && E - Math.abs(p) < was) { was = E - Math.abs(p); wasSide = a * 2 + (p < 0 ? 1 : 0); }
      if (d >= E || d <= -E) inside = false;
      else if (!(a === 1 && d < 0) && E - Math.abs(d) < push) { push = E - Math.abs(d); pushSide = a * 2 + (d < 0 ? 1 : 0); }
    }
    if (side < 0) {
      // Began inside. A tumbling piece that reached into the face from outside goes back to that side, even if it is
      // past the middle by now. Otherwise only shallow overlaps are pushed out: deep ones were drawn into each other.
      if (was < 0.3) side = wasSide;
      else if (inside && pushSide >= 0 && push <= 0.6) side = pushSide;
      else return false;
    } else if (enter > exit) return false;
    const a = side >> 1, sg = side & 1 ? -1 : 1, k = a * 3;
    const E = a === 0 ? box.hx + ex : a === 1 ? box.hy + top * 0.5 + ey : box.hz + ez;
    const d = X * m[k] + Y * m[k + 1] + Z * m[k + 2];
    this._hitSide = side;
    this._hitPush = sg * E - d;
    return true;
  }

  /** Half size of an oriented body along the world direction (x, y, z), from the rotation in _R. */
  _extent(b, x, y, z) {
    const R = this._R;
    const u = Math.abs(R[0] * x + R[3] * y + R[6] * z);
    const v = Math.abs(R[1] * x + R[4] * y + R[7] * z);
    const w = Math.abs(R[2] * x + R[5] * y + R[8] * z);
    if (b.shape === SHAPE_WHEEL) return u * b.hx + Math.sqrt(Math.max(0, 1 - u * u)) * b.hy;
    if (b.shape === SHAPE_TYRE) return v * b.hy + Math.sqrt(Math.max(0, 1 - v * v)) * b.hx;
    return u * b.hx + v * b.hy + w * b.hz;
  }

  _readRotation(q) {
    const R = this._R, { x, y, z, w } = q;
    R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - w * z); R[2] = 2 * (x * z + w * y);
    R[3] = 2 * (x * y + w * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - w * x);
    R[6] = 2 * (x * z - w * y); R[7] = 2 * (y * z + w * x); R[8] = 1 - 2 * (x * x + y * y);
  }

  /** out = (inverse inertia per unit mass) * v, in world axes. */
  _applyInvInertia(b, x, y, z, out) {
    const R = this._R;
    const u = (R[0] * x + R[3] * y + R[6] * z) * b.ix;
    const v = (R[1] * x + R[4] * y + R[7] * z) * b.iy;
    const w = (R[2] * x + R[5] * y + R[8] * z) * b.iz;
    out[0] = R[0] * u + R[1] * v + R[2] * w;
    out[1] = R[3] * u + R[4] * v + R[5] * w;
    out[2] = R[6] * u + R[7] * v + R[8] * w;
  }

  /** One contact: stop the point r of the body from moving into a surface with normal n, with rebound and grip. */
  _contact(b, rx, ry, rz, nx, ny, nz, bounce, grip, svx, svy, svz) {
    const v = b.vel, w = b.angVel, T = this._T, U = this._U;
    let px = v.x + w.y * rz - w.z * ry - svx;
    let py = v.y + w.z * rx - w.x * rz - svy;
    let pz = v.z + w.x * ry - w.y * rx - svz;
    const vn = px * nx + py * ny + pz * nz;
    if (vn >= 0) return 0;
    const ax = ry * nz - rz * ny, ay = rz * nx - rx * nz, az = rx * ny - ry * nx;
    this._applyInvInertia(b, ax, ay, az, T);
    const jn = (-(1 + (vn < -0.8 ? bounce : 0)) * vn) / (1 + ax * T[0] + ay * T[1] + az * T[2]);
    v.x += nx * jn; v.y += ny * jn; v.z += nz * jn;
    w.x += T[0] * jn; w.y += T[1] * jn; w.z += T[2] * jn;
    px = v.x + w.y * rz - w.z * ry - svx;
    py = v.y + w.z * rx - w.x * rz - svy;
    pz = v.z + w.x * ry - w.y * rx - svz;
    const k = px * nx + py * ny + pz * nz;
    px -= nx * k; py -= ny * k; pz -= nz * k;
    const slip = Math.hypot(px, py, pz);
    if (slip > 1e-4) {
      px /= -slip; py /= -slip; pz /= -slip;
      const bx = ry * pz - rz * py, by = rz * px - rx * pz, bz = rx * py - ry * px;
      this._applyInvInertia(b, bx, by, bz, U);
      const jt = Math.min(grip * jn, slip / (1 + bx * U[0] + by * U[1] + bz * U[2]));
      v.x += px * jt; v.y += py * jt; v.z += pz * jt;
      w.x += U[0] * jt; w.y += U[1] * jt; w.z += U[2] * jt;
    }
    return -vn;
  }

  /** Points of the body that can touch a plane with normal (nx, ny, nz), as offsets from its centre; returns how many. */
  _contactPoints(b, nx, ny, nz) {
    const R = this._R, P = this._P;
    let n = 0;
    if (b.hull) {
      const H = b.hull;
      for (; n < H.length; n += 3) {
        const u = H[n], v = H[n + 1], w = H[n + 2];
        P[n] = R[0] * u + R[1] * v + R[2] * w; P[n + 1] = R[3] * u + R[4] * v + R[5] * w; P[n + 2] = R[6] * u + R[7] * v + R[8] * w;
      }
      return n / 3;
    }
    if (b.shape === SHAPE_BOX) {
      for (let k = 0; k < 8; k++) {
        const u = k & 1 ? b.hx : -b.hx, v = k & 2 ? b.hy : -b.hy, w = k & 4 ? b.hz : -b.hz;
        P[n++] = R[0] * u + R[1] * v + R[2] * w;
        P[n++] = R[3] * u + R[4] * v + R[5] * w;
        P[n++] = R[6] * u + R[7] * v + R[8] * w;
      }
      return 8;
    }
    // Wheel or tyre: lowest point of either rim, and two more on the lower rim for when it lies on its side
    const c = b.shape === SHAPE_WHEEL ? 0 : 1, half = c === 0 ? b.hx : b.hy, rad = c === 0 ? b.hy : b.hx;
    const ax = R[c], ay = R[3 + c], az = R[6 + c];
    const along = ax * nx + ay * ny + az * nz;
    let dx = ax * along - nx, dy = ay * along - ny, dz = az * along - nz;
    let l = Math.hypot(dx, dy, dz);
    if (l < 0.04) { const q = c === 0 ? 2 : 0; dx = R[q]; dy = R[3 + q]; dz = R[6 + q]; l = 1; } // lies flat: any way across
    dx /= l; dy /= l; dz /= l;
    const low = along > 0 ? -1 : 1; // rim nearer the plane
    const sx = ay * dz - az * dy, sy = az * dx - ax * dz, sz = ax * dy - ay * dx;
    for (let k = 0; k < 5; k++) {
      const s = k === 1 ? -low : low;
      const f = k < 2 ? 1 : k === 4 ? -1 : -0.1, g = k === 2 ? 0.995 : k === 3 ? -0.995 : 0;
      P[n++] = ax * s * half + (dx * f + sx * g) * rad;
      P[n++] = ay * s * half + (dy * f + sy * g) * rad;
      P[n++] = az * s * half + (dz * f + sz * g) * rad;
    }
    return 5;
  }

  /** Push a body off one box; small ones (no rotation needed) and rigid ones alike. Returns 0, 1 (side) or 2 (lies on it). */
  _hitBox(b, box, rigid) {
    const m = box.m;
    let ex, ey, ez;
    if (rigid) {
      ex = this._extent(b, m[0], m[1], m[2]);
      ey = this._extent(b, m[3], m[4], m[5]);
      ez = this._extent(b, m[6], m[7], m[8]);
    } else ex = ey = ez = b.reach;
    if (!this._touches(box, b.prev, b.pos, ex, ey, ez)) return 0;
    const side = this._hitSide, k = (side >> 1) * 3, sg = side & 1 ? -1 : 1;
    const nx = m[k] * sg, ny = m[k + 1] * sg, nz = m[k + 2] * sg;
    if (ny > 0.6 && box.kind === 4) return 0; // a boulder's flat box top is not where its stone is
    b.pos.x += m[k] * this._hitPush;
    b.pos.y += m[k + 1] * this._hitPush;
    b.pos.z += m[k + 2] * this._hitPush;
    let hit;
    if (rigid) {
      // The part of the body nearest the face takes the blow; a side lying flat against it takes it in the middle
      const R = this._R;
      let rx = 0, ry = 0, rz = 0;
      if (b.shape === SHAPE_BOX) {
        for (let c = 0; c < 3; c++) {
          const d = R[c] * nx + R[3 + c] * ny + R[6 + c] * nz;
          const h = (c === 0 ? b.hx : c === 1 ? b.hy : b.hz) * Math.max(-1, Math.min(1, d * 6));
          rx -= R[c] * h; ry -= R[3 + c] * h; rz -= R[6 + c] * h;
        }
      } else {
        const c = b.shape === SHAPE_WHEEL ? 0 : 1, half = c === 0 ? b.hx : b.hy, rad = c === 0 ? b.hy : b.hx;
        const d = R[c] * nx + R[3 + c] * ny + R[6 + c] * nz, h = half * Math.max(-1, Math.min(1, d * 6));
        let ux = R[c] * d - nx, uy = R[3 + c] * d - ny, uz = R[6 + c] * d - nz;
        const l = Math.hypot(ux, uy, uz) || 1, q = rad * Math.min(1, l * 6);
        rx = (ux / l) * q - R[c] * h; ry = (uy / l) * q - R[3 + c] * h; rz = (uz / l) * q - R[6 + c] * h;
      }
      hit = this._contact(b, rx, ry, rz, nx, ny, nz, b.restitution, 0.45, box.vx, box.vy, box.vz);
    } else {
      const v = b.vel, vn = (v.x - box.vx) * nx + (v.y - box.vy) * ny + (v.z - box.vz) * nz;
      hit = vn < 0 ? -vn : 0;
      if (vn < 0) {
        const j = -vn * (1 + (vn < -0.8 ? b.restitution : 0));
        v.x = (v.x + nx * j) * (1 - 0.3 * Math.abs(1 - Math.abs(nx)));
        v.y += ny * j;
        v.z = (v.z + nz * j) * (1 - 0.3 * Math.abs(1 - Math.abs(nz)));
      }
    }
    if (hit > 1.6) this._onKnock(b, box.material, hit);
    if (ny < 0.6) return 1;
    // Nothing balances on top of a rail: it slips off to the side it leans to
    const thin = box.hx < 0.3 ? 0 : box.hz < 0.3 ? 6 : -1;
    if (thin >= 0) {
      const d = (b.pos.x - box.x) * m[thin] + (b.pos.z - box.z) * m[thin + 2];
      const s = (d >= 0 ? 1 : -1) * 0.12;
      b.vel.x += m[thin] * s;
      b.vel.z += m[thin + 2] * s;
      return 1;
    }
    return 2;
  }

  /** All boxes near a body. Returns the strongest answer of _hitBox. */
  _hitBoxes(b, rigid) {
    let on = 0;
    const near = this._world.near(b.pos.x, b.pos.z);
    if (near) {
      const reach = rigid ? b.reach + 0.1 : b.reach;
      for (let i = 0; i < near.length; i++) {
        const box = near[i];
        if (!box.on || b.pos.y - reach > box.y + box.hy + box.fence || b.pos.y + reach < box.y - box.hy) continue;
        on = Math.max(on, this._hitBox(b, box, rigid));
      }
    }
    const moved = this._world.moved;
    for (let i = 0; i < moved.length; i++) {
      const box = moved[i];
      const dx = b.pos.x - box.x, dz = b.pos.z - box.z, far = box.radius + b.reach;
      if (dx * dx + dz * dz < far * far) on = Math.max(on, this._hitBox(b, box, rigid));
    }
    return on;
  }

  _onKnock(b, material, speed) {
    if (this._knocks >= 6) return;
    this._knocks++;
    this._knockAudio?.onBounce?.(Math.min(1, speed / 14), b.material, this._computePan(b.pos, null, this._camera), b.wing);
    const hard = material === COLLIDER_MATERIAL.STEEL || material === COLLIDER_MATERIAL.CONCRETE || material === COLLIDER_MATERIAL.ROCK;
    if (speed > 6 && b.sparkOnBounce && hard) {
      this.effects?.emitImpactSparks?.(b.pos, Math.min(0.6, speed / 26));
    }
  }

  /**
   * One step for anything big enough to see tumbling: panels, wheels, tyres, posts, poles, foam slabs. A small
   * impulse solver works on the real corners or rims, so parts land on an edge, topple, roll, slide and lean.
   */
  _stepRigid(b, dt) {
    if (!b.active || b.sleeping) return;
    b.age += dt;
    b.prev.copy(b.pos);
    b.vel.y -= GRAVITY * dt;
    b.vel.multiplyScalar(Math.max(0, 1 - b.airDrag * dt));
    b.angVel.multiplyScalar(Math.max(0, 1 - b.angDrag * dt));
    const v2 = b.vel.lengthSq();
    if (v2 > 3600) b.vel.multiplyScalar(60 / Math.sqrt(v2));
    if (b.tether) this._pullTether(b, dt);
    b.pos.addScaledVector(b.vel, dt);
    const w = b.angVel.length();
    if (w > 1e-4) {
      if (w > 95) b.angVel.multiplyScalar(95 / w);
      this._qDelta.setFromAxisAngle(this._vAxis.copy(b.angVel).divideScalar(w), Math.min(1.5, Math.min(95, w) * dt));
      b.quat.premultiply(this._qDelta).normalize();
    }
    this._readRotation(b.quat);

    let touching = 0, stable = false;
    const lies = this._world.count || this._world.moved.length ? this._hitBoxes(b, true) : 0;
    if (lies === 2) { touching = 4; stable = true; }

    this._readGround(b, false);
    const l = 1 / Math.sqrt(1 + b.gsx * b.gsx + b.gsz * b.gsz);
    const nx = -b.gsx * l, ny = l, nz = -b.gsz * l;
    const h = (b.pos.y - (b.gy + b.gsx * (b.pos.x - b.gx) + b.gsz * (b.pos.z - b.gz))) * l;
    if (h < b.reach + 0.02) {
      const count = this._contactPoints(b, nx, ny, nz), P = this._P;
      let deep = 0, knock = 0, groundPoint = -1;
      for (let it = 0; it < 3; it++) {
        for (let k = 0; k < count; k++) {
          const o = k * 3;
          const d = h + P[o] * nx + P[o + 1] * ny + P[o + 2] * nz;
          if (d > 0.006) continue;
          if (it === 0) { touching++; groundPoint = o; if (d < deep) deep = d; }
          knock = Math.max(knock, this._contact(b, P[o], P[o + 1], P[o + 2], nx, ny, nz, it === 0 ? b.restitution : 0, b.friction, 0, 0, 0));
        }
      }
      if (deep < 0) {
        b.pos.x -= nx * deep; b.pos.y -= ny * deep; b.pos.z -= nz * deep;
      }
      if (knock > 1.8) this._onLand(b, knock, b.pos.y - h);
      // A dangling wing can pass close to the road without a single point
      // touching it. Accumulate only the time its fastener actually drags.
      if (groundPoint >= 0 && b.tether && b.sparkOnBounce) {
        const slide = Math.hypot(b.vel.x, b.vel.z);
        if (slide > 9 && (b.tether.grind += dt) >= 0.12) {
          b.tether.grind -= 0.12;
          this._vPos.set(b.pos.x + P[groundPoint], b.pos.y + P[groundPoint + 1] + 0.02, b.pos.z + P[groundPoint + 2]);
          if (!this._roadEdge || this._roadEdge(this._vPos.x, this._vPos.z) < 0.15) {
            this.effects?.emitImpactSparks?.(this._vPos, Math.min(0.4, slide / 65));
          }
        }
      }
    }

    // Would it stay like this? Not on an edge, not upright on a rim or a pole's end, unless something holds it
    const R = this._R;
    if (touching && !stable) {
      const X = Math.abs(R[3]), Y = Math.abs(R[4]), Z = Math.abs(R[5]);
      let tall, base, axis;
      if (b.shape === SHAPE_BOX) {
        axis = X > Y && X > Z ? 0 : Y > Z ? 1 : 2;
        tall = axis === 0 ? b.hx : axis === 1 ? b.hy : b.hz;
        base = axis === 0 ? Math.min(b.hy, b.hz) : axis === 1 ? Math.min(b.hx, b.hz) : Math.min(b.hx, b.hy);
        stable = touching > 2 && tall < base * 2.2;
      } else {
        const a = b.shape === SHAPE_WHEEL ? X : Y;
        stable = a > 0.93;
      }
      if (!stable && lies === 1 && touching > 1) stable = true; // leans against a wall
      if (!stable && b.vel.lengthSq() < 2.2 && !(b.hull && b.age > 5)) {
        // Tip it the way it already leans
        const c = b.shape === SHAPE_WHEEL ? 0 : b.shape === SHAPE_TYRE ? 1 : (axis === 0 ? (b.hy < b.hz ? 1 : 2) : axis === 1 ? (b.hx < b.hz ? 0 : 2) : (b.hx < b.hy ? 0 : 1));
        // (a tyre stands well on its wide tread: once it has run out of speed it takes a firm push to lay it down)
        const s = (R[3 + c] >= 0 ? 1 : -1) * (b.falls ? 62 : 4.5) * dt;
        b.angVel.x -= R[6 + c] * s;
        b.angVel.z += R[c] * s;
      }
    }
    if (touching) {
      const slow = b.vel.lengthSq() < 0.5 && b.angVel.lengthSq() < 3;
      b.angVel.multiplyScalar(Math.max(0, 1 - (slow && stable ? 9 : b.shape === SHAPE_BOX ? 1.4 : 0.5) * dt));
      if (slow && stable) b.vel.multiplyScalar(Math.max(0, 1 - 7 * dt));
      if (b.shape !== SHAPE_BOX && !stable && !b.tether) {
        // Tyres run out of roll, sooner on grass than on the road, and in the end also on a slope
        const soft = this._roadEdge ? this._roadEdge(b.pos.x, b.pos.z) > 0.15 : false;
        const a = ((soft ? 1.5 : 0.25) + Math.max(0, b.age - 7) * 0.3) * dt, v = b.vel.length();
        if (v < 0.35 && b.age > 1.5) b.falls = true;
        if (!b.falls) {
          const f = Math.max(0, 1 - a / v);
          b.vel.multiplyScalar(f);
          b.angVel.multiplyScalar(f);
        }
      }
      // A round pole never lies on a flat side, so stillness alone will do after a while
      if (stable) b.falls = false;
      const still = b.vel.lengthSq() < 0.05 && b.angVel.lengthSq() < 0.12 && !b.tether;
      if (still && (stable || (b.age > 3 && touching > 1) || (b.hull && b.age > 6))) {
        b.sleepTimer += stable ? dt : dt * 0.35;
        if (b.sleepTimer > 0.4) {
          b.sleeping = true;
          b.vel.set(0, 0, 0);
          b.angVel.set(0, 0, 0);
          if (b.hull && !lies) this._setDown(b);
        }
      } else b.sleepTimer = 0;
    } else b.sleepTimer = 0;

    if (!Number.isFinite(b.pos.x + b.pos.y + b.pos.z + b.quat.x + b.quat.w) || b.pos.y < this._fallbackGroundY - 250) {
      b.active = false;
      b.sleeping = true;
    }
  }

  /** The last centimetre: its lowest point touches the ground as it is there, not the plane the solver sees. */
  _setDown(b) {
    this._readRotation(b.quat);
    const n = this._contactPoints(b, 0, 1, 0), P = this._P; let gap = Infinity;
    for (let k = 0; k < n; k++) {
      const y = this._sampleGround(b.pos.x + P[k * 3], b.pos.z + P[k * 3 + 2]);
      if (Number.isFinite(y)) gap = Math.min(gap, b.pos.y + P[k * 3 + 1] - y);
    }
    if (Math.abs(gap) < 0.12) b.pos.y -= gap;
  }

  _onLand(b, speed, groundY) {
    this._vPos.set(b.pos.x, groundY + 0.03, b.pos.z);
    if (this._knocks < 6) {
      this._knocks++;
      this._knockAudio?.onBounce?.(Math.min(1, speed / 14), b.material, this._computePan(b.pos, null, this._camera), b.wing);
    }
    const soft = this._roadEdge ? this._roadEdge(b.pos.x, b.pos.z) > 0.15 : false;
    if (soft && b.reach > 0.3 && speed > 2.5) {
      this.effects?.emitTurfSpray?.(this._vPos, b.vel, Math.min(0.5, speed * 0.035));
      if (speed > 4) this.effects?.emitDustCloud?.(this._vPos, b.vel, Math.min(0.4, speed * 0.035));
    } else if (!soft && b.sparkOnBounce && speed > 3.2) {
      this.effects?.emitImpactSparks?.(this._vPos, Math.min(0.45, speed / 26));
    }
  }

  /**
   * A wheel on its safety cables, or a panel hanging on by its last fastener. The car end moves with the car; the
   * piece is pulled along when the cable is taut and tears loose when that takes too much force.
   */
  _pullTether(b, dt) {
    const t = b.tether;
    if (!this._hasCarPose) return;
    const A = this._vKick.copy(t.car).applyQuaternion(this._pushCarQ).add(this._pushCarPos);
    const vx = (A.x - t.last.x) / dt, vy = (A.y - t.last.y) / dt, vz = (A.z - t.last.z) / dt;
    const jumped = !t.fresh && Math.hypot(vx, vy, vz) > 110; // the car was put somewhere else
    t.last.copy(A);
    if (jumped) { b.tether = null; return; }
    if (t.fresh) { t.fresh = false; return; }
    this._readRotation(b.quat);
    const r = this._vR.copy(t.own).applyQuaternion(b.quat);
    let dx = b.pos.x + r.x - A.x, dy = b.pos.y + r.y - A.y, dz = b.pos.z + r.z - A.z;
    const d = Math.hypot(dx, dy, dz);
    t.taut = d >= t.len * 0.96;
    if (d <= t.len || d < 1e-5) return;
    dx /= d; dy /= d; dz /= d;
    const w = b.angVel, v = b.vel;
    const out = (v.x + w.y * r.z - w.z * r.y - vx) * dx + (v.y + w.z * r.x - w.x * r.z - vy) * dy + (v.z + w.x * r.y - w.y * r.x - vz) * dz;
    const need = Math.max(0, out) + (d - t.len) * Math.min(0.35 / dt, 14);
    const ax = r.y * dz - r.z * dy, ay = r.z * dx - r.x * dz, az = r.x * dy - r.y * dx;
    this._applyInvInertia(b, ax, ay, az, this._T);
    const T = this._T;
    const j = need / (1 + ax * T[0] + ay * T[1] + az * T[2]);
    if (out > t.hold || d > t.len + 1.6) { b.tether = null; return; }
    v.x -= dx * j; v.y -= dy * j; v.z -= dz * j;
    w.x -= T[0] * j; w.y -= T[1] * j; w.z -= T[2] * j;
    w.multiplyScalar(Math.max(0, 1 - 1.2 * dt));
  }

  /** Keep a wheel or a hanging panel out of the car's own body (its tub, not the wings and wheels around it). */
  _pushOffTub(b) {
    const dx = b.pos.x - this._pushCarPos.x, dy = b.pos.y - this._pushCarPos.y, dz = b.pos.z - this._pushCarPos.z;
    if (dx * dx + dy * dy + dz * dz > 9) return;
    const p = this._pushLocal.set(dx, dy, dz).applyQuaternion(this._pushCarInvQ);
    const hx = 0.40 + b.reach * 0.55, hz = 1.9 + b.reach * 0.4;
    if (Math.abs(p.x) >= hx || Math.abs(p.z + 0.1) >= hz || p.y < -0.4 || p.y > 0.95) return;
    const sg = p.x >= 0 ? 1 : -1, push = Math.min(0.06, hx - Math.abs(p.x));
    this._pushWorld.set(sg, 0, 0).applyQuaternion(this._pushCarQ);
    b.pos.addScaledVector(this._pushWorld, push);
    const vn = b.vel.dot(this._pushWorld) - this._carVel.dot(this._pushWorld);
    if (vn < 0) b.vel.addScaledVector(this._pushWorld, -vn * 1.1);
  }

  // ------------------------------------------------------------------ Pieces of whatever was hit

  _spin(item, rate) {
    item.quat.setFromAxisAngle(
      this._vAxis.set(this._rand() - 0.5, this._rand() - 0.5, this._rand() - 0.5).normalize(), this._rand() * Math.PI * 2,
    );
    item.angVel.set((this._rand() - 0.5) * rate, (this._rand() - 0.5) * rate, (this._rand() - 0.5) * rate);
  }

  _spawnPanel(pos, vel, w, h, bend, hex, material, spin = 9) {
    const item = this._allocPoolItem(this._panelPool);
    item.pos.copy(pos);
    item.vel.copy(vel);
    this._spin(item, spin);
    item.scale.set(w, h, bend);
    shapeBody(item, SHAPE_BOX, w * 0.45, h * 0.44, 0.012 + 0.055 * bend);
    item.airDrag = 0.32;
    item.friction = 0.55;
    item.restitution = 0.22;
    item.material = material;
    item.sparkOnBounce = material === COLLIDER_MATERIAL.STEEL;
    item.hex = hex;
    return item;
  }

  _spawnPole(pos, vel, length, thick, hex, material, spin = 8) {
    const item = this._allocPoolItem(this._polePool);
    item.pos.copy(pos);
    item.vel.copy(vel);
    this._spin(item, spin);
    item.scale.set(thick, length, thick);
    shapeBody(item, SHAPE_BOX, thick * 0.7, length * 0.5, thick * 0.55);
    item.airDrag = 0.12;
    item.friction = 0.5;
    item.restitution = 0.26;
    item.material = material;
    item.sparkOnBounce = material === COLLIDER_MATERIAL.STEEL;
    item.hex = hex;
    return item;
  }

  /** A split board: a pole pressed flat, so that it snaps across its thin side. */
  _spawnPlank(pos, vel, length, width, hex) {
    const item = this._spawnPole(pos, vel, length, 0.026, hex, COLLIDER_MATERIAL.WOOD);
    item.scale.z = width;
    shapeBody(item, SHAPE_BOX, 0.022, length * 0.5, width * 0.42);
    item.airDrag = 0.22;
    return item;
  }

  _spawnBit(pos, vel, def) {
    const item = this._allocPoolItem(this._bitPool);
    item.pos.copy(pos);
    item.vel.copy(vel);
    this._spin(item, 14);
    const k = 0.85 + this._rand() * 0.3;
    item.scale.set(def[1] * k, def[2] * k, def[3] * k);
    shapeBody(item, SHAPE_BOX, def[1] * k * 0.45, def[2] * k * 0.45, def[3] * k * 0.45);
    item.airDrag = 0.35;
    item.friction = 0.62;
    item.restitution = 0.24;
    item.material = COLLIDER_MATERIAL.PLASTIC;
    item.hex = def[0];
    return item;
  }

  /** Torn canvas thrown up by the hit: it flutters down on the wind and lies in folds. */
  _spawnCloth(pos, vel, size, hex) {
    const pool = this._clothPool;
    const item = this._allocPoolItem(pool);
    item.pos.copy(pos);
    item.vel.copy(vel).multiplyScalar(0.7);
    this._spin(item, 3);
    item.scale.set(size * (0.85 + this._rand() * 0.3), 1, size * (0.65 + this._rand() * 0.3));
    item.reach = size * 0.22;
    item.hex = hex;
    item.flutter = 1;
    item.size = size;
    return item;
  }

  _stepCloth(b, dt) {
    if (!b.active || b.sleeping) return;
    b.age += dt;
    b.prev.copy(b.pos);
    const wind = this.effects?.getWind?.() ?? null;
    b.vel.y -= GRAVITY * dt;
    // Cloth catches the air: it is soon carried by the wind and sinks at walking pace
    const drag = Math.min(1, dt * (1.6 + b.vel.length() * 0.42));
    b.vel.x += ((wind ? wind.x : 0) * 1.6 - b.vel.x) * drag;
    b.vel.z += ((wind ? wind.z : 0) * 1.6 - b.vel.z) * drag;
    b.vel.y -= b.vel.y * Math.min(1, drag * 1.9);
    b.pos.addScaledVector(b.vel, dt);
    if (this._world.count) this._hitBoxes(b, false);
    this._readGround(b, false);
    const floor = b.gy + b.gsx * (b.pos.x - b.gx) + b.gsz * (b.pos.z - b.gz) + 0.015;
    const down = b.pos.y <= floor;
    if (down) {
      b.pos.y = floor;
      b.vel.set(b.vel.x * Math.max(0, 1 - 9 * dt), 0, b.vel.z * Math.max(0, 1 - 9 * dt));
    }
    b.flutter += ((down ? 0 : Math.min(1, 0.45 + b.vel.length() * 0.06)) - b.flutter) * Math.min(1, dt * (down ? 5 : 3));
    // Levels out as it falls and ends up lying along the slope
    const l = 1 / Math.sqrt(1 + b.gsx * b.gsx + b.gsz * b.gsz);
    const near = Math.max(0, Math.min(1, 1.2 - (b.pos.y - floor)));
    this._vUpLocal.set(0, 1, 0).applyQuaternion(b.quat);
    this._vTanA.set(-b.gsx * l * near, 1, -b.gsz * l * near).normalize();
    this._qDelta.setFromUnitVectors(this._vUpLocal, this._vTanA);
    this._qTmp.identity().slerp(this._qDelta, Math.min(1, dt * (1.2 + 7 * near)));
    b.quat.premultiply(this._qTmp).normalize();
    if (down && b.flutter < 0.02) {
      b.flutter = 0;
      b.sleeping = true;
    }
  }

  /**
   * Break up a thing the car ran into. `pos` is the middle of its foot on the ground, `half` its half sizes, `vel`
   * the speed of the car, `severity` 0.2..2, `seed` makes the pieces repeatable. Things that vanish when they break
   * (tents, chairs, coolers) turn into all of their parts; heavy things that the physics shoves along (coaches,
   * trucks, tables) only shed what the hit tore off, near `at` when that is given. `color` is the paint or canvas of this very one.
   * `kept`: the scene goes on drawing its poles, walls and cloth, broken or not, so only scraps are added here.
   * Returns the number of pieces.
   */
  smashItem(tag, pos, yaw = 0, half = null, vel = null, severity = 1, seed = 0, at = null, color = null, kept = false) {
    const rec = SMASH[tag];
    if (!rec || !pos) return 0;
    const foot = readVec3(pos, this._itemPos, 0, NaN, 0);
    if (!Number.isFinite(foot.y)) return 0;
    if (seed) this._rngState = (Math.imul((seed >>> 0) || 1, 0x9e3779b1) ^ 0x517cc1b7) >>> 0;
    const v = readVec3(vel, this._itemVel, 0, 0, 0);
    const sev = THREE.MathUtils.clamp(Number.isFinite(severity) ? severity : 1, 0.2, 2);
    const speed = Math.min(34, v.length());
    const hx = Math.max(0.05, half?.[0] ?? 0.5), hy = Math.max(0.05, half?.[1] ?? 0.5), hz = Math.max(0.05, half?.[2] ?? 0.5);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const spot = at ? readVec3(at, this._itemAt, foot.x, foot.y + hy, foot.z) : null;
    const back = Math.max(1e-3, Math.hypot(v.x, v.z));
    const bx = -v.x / back, bz = -v.z / back; // towards the car, clear of the thing itself
    const p = this._vPos, w = this._vKick;
    const place = (spread) => {
      const a = this._rand() * 2 - 1, u = this._rand(), d = this._rand() * 2 - 1;
      if (whole || !spot) {
        p.set(foot.x + (a * hx * c + d * hz * s) * spread, foot.y + 0.1 + u * hy * 1.8 * spread, foot.z + (-a * hx * s + d * hz * c) * spread);
      } else {
        // Along the torn side, between the ground and shoulder height or so
        const side = a * Math.min(1.5, Math.max(hx, hz)) * spread;
        p.set(spot.x - bz * side + bx * (0.15 + 0.3 * u), foot.y + 0.25 + u * Math.min(2.2, hy * 1.6), spot.z + bx * side + bz * (0.15 + 0.3 * u));
      }
    };
    const fling = (carry, up) => {
      // Mostly on with the car, partly sprayed out to the sides and back along the torn edge
      const k = carry * (0.35 + 0.65 * this._rand()), side = (this._rand() - 0.5) * (2.5 + speed * 0.34);
      w.set(v.x * k - bz * side + (this._rand() - 0.5) * 2, 0.8 + this._rand() * (up + speed * 0.13), v.z * k + bx * side + (this._rand() - 0.5) * 2);
    };
    const whole = rec.whole && !kept;
    const carry = rec.whole ? 0.62 : 0.30;
    const amount = (0.35 + 0.65 * sev) * (kept ? 0.7 : 1);
    const pick = (list) => list[(this._rand() * list.length) | 0];
    const own = rec.tint && Number.isFinite(color) ? color : null; // the paint or canvas of this very one
    const skinOf = () => { const c = pick(rec.skin); return this._rand() < rec.tint && own !== null ? own : c; };
    const mat = rec.mat;
    let made = 0;
    if (rec.panels) {
      const [base, lo, hi, bend] = rec.panels;
      const n = Math.max(1, Math.round(base * amount)), big = Math.max(hx, hy, hz) * 1.9;
      for (let k = 0; k < n; k++) {
        place(0.9);
        fling(carry, 2.6);
        const size = Math.min(big, lo + (hi - lo) * this._rand() ** 1.6);
        if (rec.planks) {
          this._spawnPlank(p, w, Math.max(0.35, size), 0.09 + 0.09 * this._rand(), pick(rec.skin));
          made++;
          continue;
        }
        this._spawnPanel(p, w, size, Math.min(big, size * (0.35 + 0.55 * this._rand())), bend * (0.6 + 0.8 * this._rand()), skinOf(), mat === 2 ? 1 : mat);
        made++;
      }
    }
    if (rec.poles) {
      const [base, len, thick] = rec.poles;
      const n = whole ? base : Math.max(kept ? 0 : 1, Math.round(base * amount * (kept ? 0.35 : 1)));
      const wood = mat === 3;
      for (let k = 0; k < n; k++) {
        place(0.8);
        fling(carry, 2.2);
        this._spawnPole(p, w, len * (kept ? 0.45 : 1) * (0.6 + 0.45 * this._rand()), thick, wood ? pick(WOOD_SPLIT) : pick(ALLOY), wood ? 3 : 1);
        made++;
      }
    }
    if (rec.cloth) {
      const skin = rec.clothSkin ?? CANVAS;
      const any = skin[(this._rand() * skin.length) | 0], hex = own !== null && rec.tint === 1 ? own : any;
      const n = rec.whole && kept ? 1 : rec.cloth, size = (rec.clothSize ?? 1) * (rec.whole && kept ? 0.4 : 1);
      for (let k = 0; k < n; k++) {
        place(0.6);
        p.y = foot.y + hy * (1.2 + 0.6 * this._rand());
        fling(carry * 0.8, 3.4);
        this._spawnCloth(p, w, size * (0.8 + 0.35 * this._rand()), hex);
        made++;
      }
    }
    const loose = (list, n) => {
      for (let k = 0; k < n; k++) {
        place(0.7);
        fling(carry * 1.1, 3.2);
        this._spawnBit(p, w, pick(list));
        made++;
      }
    };
    if (rec.nBits) loose(rec.bits, Math.max(1, Math.round(rec.nBits * amount)));
    if (rec.food) loose(FOOD_BITS, Math.round(rec.food * amount));
    if (rec.glass) {
      const n = Math.round(rec.glass * amount);
      for (let k = 0; k < n; k++) {
        place(0.7);
        p.y = Math.max(p.y, foot.y + Math.min(hy * 1.1, 1.3)); // windows sit high
        fling(carry * 0.8, 2.0);
        const sc = 0.10 + 0.26 * this._rand() ** 2;
        this._spawnStandItem(p, w, GLASS_TINT, sc, 1.2, sc, 0.3, 0.5, COLLIDER_MATERIAL.PLASTIC);
        made++;
      }
    }
    if (rec.chips) {
      const n = Math.round(rec.chips * amount), wood = mat === 3;
      for (let k = 0; k < n; k++) {
        place(0.6);
        fling(carry, 3.0);
        const sc = 0.3 + 0.7 * this._rand();
        this._spawnStandItem(p, w, rec.skin ?? WOOD_SPLIT, wood ? sc * 2.2 : sc, 2, wood ? sc * 0.4 : sc, 0.25, 0.6, wood ? COLLIDER_MATERIAL.WOOD : COLLIDER_MATERIAL.PLASTIC);
        made++;
      }
    }
    if (rec.rubble) {
      this._vDir.set(bx * 0.6, 0.5, bz * 0.6);
      if (spot) p.copy(spot); else p.set(foot.x, foot.y + hy, foot.z);
      this._spawnRockChunks(p, this._vDir, v, Math.round(rec.rubble * amount), CONCRETE_CHIPS, COLLIDER_MATERIAL.CONCRETE, sev);
      made += Math.round(rec.rubble * amount);
    }
    if (rec.ash) {
      p.set(foot.x, foot.y + hy * 1.6, foot.z);
      this.effects?.emitGrillSmoke?.(p, 1.2, 1);
      this.effects?.emitEmbers?.(p, v, Math.round(18 * amount));
    }
    return made;
  }

  // ------------------------------------------------------------------ Damage on other cars

  /**
   * Dent a car that has no crumple model of its own (the rivals). `localPos` is where it was hit and `dir` the way
   * the blow went, both in the car's own axes (+X left, +Z forward); `severity` 0.2..2. The metal is moved once, a
   * mesh per frame, and stays until repairCar(car) or reset(). opts: { vel: car velocity for the pieces that fly off,
   * wheels: true to let a hard hit at a corner tear that wheel off }. Returns the slot of a lost wheel, or -1.
   */
  damageCar(car, severity = 0.6, localPos = null, dir = null, opts = null) {
    if (!car?.traverse) return -1;
    const sev = THREE.MathUtils.clamp(Number.isFinite(severity) ? severity : 0.6, 0.1, 2);
    const at = readVec3(localPos, this._itemAt, 0, 0.2, 2.2);
    const d = readVec3(dir, this._itemVel, -at.x, 0, -at.z);
    if (d.lengthSq() < 1e-6) d.set(0, 0, -1);
    d.normalize();
    const rec = this._hurtRecord(car);
    const job = this._dentJobs[this._dentCount < MAX_DENTS ? this._dentCount++ : MAX_DENTS - 1];
    job.rec = rec;
    job.mesh = 0;
    job.radius = 0.55 + 0.50 * sev;
    job.depth = Math.min(0.62, 0.08 + 0.30 * sev);
    job.at.copy(at);
    job.dir.copy(d);
    // Pieces of its bodywork, in its own colours
    const p = this._vPos.copy(at).applyMatrix4(car.matrixWorld);
    const v = readVec3(opts?.vel ?? null, this._smashVel, 0, 0, 0);
    const n = this._smashN.copy(d).negate().transformDirection(car.matrixWorld);
    const hex = car.userData?.teamLivery?.primaryHex ?? 0x8a1a1c;
    const w = this._vKick;
    if (sev > 0.35) {
      const plates = Math.round(1 + 3 * sev);
      for (let k = 0; k < plates; k++) {
        w.copy(v).multiplyScalar(0.45 + 0.4 * this._rand());
        w.x += n.x * (1 + 3 * this._rand()) + (this._rand() - 0.5) * 4;
        w.y += 1.2 + this._rand() * 3 * sev;
        w.z += n.z * (1 + 3 * this._rand()) + (this._rand() - 0.5) * 4;
        const size = 0.22 + 0.5 * this._rand();
        this._spawnPanel(p, w, size, size * (0.3 + 0.4 * this._rand()), 0.4, k % 3 === 0 ? hex : 0x1a1d22, COLLIDER_MATERIAL.PLASTIC);
      }
      this._spawnShardBurst(p, n, v, Math.round(8 + 16 * sev), this._carShardPalette, sev, 0.2, 0.6);
    }
    let lost = -1;
    if (opts?.wheels && sev > 0.9 && Math.abs(at.x) > 0.3 && Math.abs(Math.abs(at.z) - 1.3) < 0.9) {
      const slot = (at.z > 0 ? 0 : 2) + (at.x > 0 ? 1 : 0);
      if (!rec.wheels[slot]) {
        rec.wheels[slot] = true;
        lost = slot;
        this._showWheel(car, slot, false);
        const dw = this._spareWheels[this._spareNext];
        this._spareNext = (this._spareNext + 1) % this._spareWheels.length;
        const b = dw.body, h = WHEEL_LOCAL_DEFAULTS[slot], out = h[0] >= 0 ? 1 : -1;
        this._vR.set(h[0], h[1], h[2]).applyMatrix4(car.matrixWorld);
        this._startBody(b, this._vR);
        car.getWorldQuaternion(b.quat);
        this._vKick.set(out * (2 + 2.5 * this._rand()), 1.8 + 2 * this._rand(), 0).applyQuaternion(b.quat);
        b.vel.copy(v).multiplyScalar(0.85).add(this._vKick);
        b.angVel.set(Math.min(70, v.length() / WHEEL_RADIUS), 0, out * 3).applyQuaternion(b.quat);
        dw.mesh.visible = true;
        dw.mesh.scale.set(1, 1, 1);
      }
    }
    return lost;
  }

  /** Rivals carry their wheels on pivots of their own, next to the hub that setWheelDetached hides. */
  _showWheel(car, slot, on) {
    car.userData?.setWheelDetached?.(slot, !on);
    const pivot = car.userData?.attachedWheels?.[slot];
    if (pivot) pivot.visible = on;
  }

  /** Straighten a car dented by damageCar and give it its wheels back. */
  repairCar(car) {
    for (let i = 0; i < this._dentCount; i++) {
      if (this._dentJobs[i].rec?.car === car) this._dentJobs[i].rec = null;
    }
    const rec = this._hurt.find((r) => r.car === car);
    if (!rec) return;
    for (const part of rec.parts) {
      if (!part.bent) continue;
      part.bent = false;
      const pos = part.mesh.geometry.attributes.position, nrm = part.mesh.geometry.attributes.normal;
      pos.array.set(part.pos);
      pos.needsUpdate = true;
      if (nrm) { nrm.array.set(part.nrm); nrm.needsUpdate = true; }
    }
    for (let w = 0; w < 4; w++) {
      if (rec.wheels[w]) this._showWheel(car, w, true);
      rec.wheels[w] = false;
    }
  }

  _hurtRecord(car) {
    let rec = this._hurt.find((r) => r.car === car);
    if (rec) return rec;
    rec = { car, parts: [], wheels: [false, false, false, false] };
    const skip = new Set(car.userData?.attachedWheels ?? []);
    car.updateMatrixWorld(true);
    const walk = (node) => {
      if (skip.has(node) || node.visible === false || node.isInstancedMesh || node.isLight || node.isSprite) return;
      const name = node.name || "";
      if (/driver|helmet|seat|leg|flame|glow|beam|wheel/i.test(name)) return; // the survival cell and what is in it stay whole
      if (node.isMesh && node.geometry?.attributes?.position && !node.material?.transparent) {
        rec.parts.push({ mesh: node, pos: null, nrm: null, bent: false, toCar: new THREE.Matrix4() });
      }
      for (const kid of node.children) walk(kid);
    };
    walk(car);
    this._hurt.push(rec);
    return rec;
  }

  /** Bend the meshes of dented cars, about 40 000 points per frame. */
  _runDents() {
    let budget = 40000;
    while (this._dentCount > 0 && budget > 0) {
      const job = this._dentJobs[0];
      const part = job.rec?.parts[job.mesh++];
      if (!part) {
        // Done (or cancelled): move the rest of the queue up
        job.rec = null;
        for (let i = 1; i < this._dentCount; i++) this._dentJobs[i - 1] = this._dentJobs[i];
        this._dentJobs[--this._dentCount] = job;
        continue;
      }
      budget -= this._dent(job, part);
    }
  }

  _dent(job, part) {
    const mesh = part.mesh;
    let geo = mesh.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    this._m4.copy(job.rec.car.matrixWorld).invert().multiply(mesh.matrixWorld);
    this._qTmp.setFromRotationMatrix(this._m4);
    const at = this._vPos.copy(job.at), R = job.radius;
    // Work in the mesh's own axes; these parts are not scaled
    this._dentInv.copy(this._m4).invert();
    at.applyMatrix4(this._dentInv);
    const dir = this._vDir.copy(job.dir).applyQuaternion(this._qTmp.invert());
    if (geo.boundingSphere.center.distanceTo(at) > geo.boundingSphere.radius + R) return 200;
    if (!part.pos) {
      // First dent: its own copy of the metal, so that other cars built from the same mould stay straight
      if (!geo.userData.ownedBy && !/rival body batch/.test(mesh.name)) {
        geo = mesh.geometry = geo.clone();
        geo.userData = { ownedBy: mesh.uuid };
      }
      part.pos = Float32Array.from(geo.attributes.position.array);
      if (geo.attributes.normal) part.nrm = Float32Array.from(geo.attributes.normal.array);
    }
    const P = geo.attributes.position, N = geo.attributes.normal;
    if (P.isInterleavedBufferAttribute || P.itemSize !== 3) return 200;
    const a = P.array, nr = N?.array ?? null, M = this._m4.elements;
    let any = false;
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i] - at.x, y = a[i + 1] - at.y, z = a[i + 2] - at.z;
      const r2 = (x * x + y * y * 0.6 + z * z) / (R * R);
      if (r2 >= 1) continue;
      // The tub round the driver is far stiffer than wings, pods and crash structures
      const cx = M[0] * a[i] + M[4] * a[i + 1] + M[8] * a[i + 2] + M[12];
      const cz = M[2] * a[i] + M[6] * a[i + 1] + M[10] * a[i + 2] + M[14];
      const stiff = Math.abs(cx) < 0.40 && cz > -1.0 && cz < 1.0 ? 0.22 : 1;
      const f = (1 - r2) * (1 - r2) * job.depth * stiff;
      // Folds: the same place always buckles the same way, whatever mesh it belongs to
      const b1 = Math.sin(a[i] * 19.7 + a[i + 2] * 27.1), b2 = Math.sin(a[i + 1] * 31.3 - a[i + 2] * 15.7 + b1), b3 = Math.sin(a[i] * 23.9 + a[i + 1] * 17.3 + 1.7);
      const push = f * (0.82 + 0.34 * b1), kink = f * 0.30;
      a[i] += dir.x * push + b2 * kink;
      a[i + 1] += dir.y * push + b3 * kink * 0.8 - f * 0.10;
      a[i + 2] += dir.z * push + b1 * kink;
      if (nr) {
        const t = Math.min(1, f * 4.5);
        nr[i] += b2 * t * 0.8; nr[i + 1] += b3 * t * 0.8; nr[i + 2] += b1 * t * 0.8;
        const l = Math.hypot(nr[i], nr[i + 1], nr[i + 2]) || 1;
        nr[i] /= l; nr[i + 1] /= l; nr[i + 2] /= l;
      }
      any = true;
    }
    if (any) {
      part.bent = true;
      P.needsUpdate = true;
      if (N) N.needsUpdate = true;
    }
    return a.length / 3 + (any ? 12000 : 0); // sending the changed mesh to the graphics card costs time too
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
      item.reach = 0.05;
      item.restitution = 0.32;
      item.friction = 0.56;
      // Thin carbon splinters flutter naturally in the crash wake while larger aero plates fly ballistically
      item.airDrag = sc < 0.52 ? (1.5 + this._rand() * 0.9) : (0.65 + this._rand() * 0.35);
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
      shapeBody(item, SHAPE_BOX, 0.18 * item.scale.x, 0.13 * item.scale.y, 0.036 * item.scale.z);
      item.restitution = 0.18;
      item.friction = 0.42;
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
    shapeBody(item, SHAPE_BOX, 0.42 * item.scale.x, 1.30 * item.scale.y, 0.12 * item.scale.z);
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
    // The stack hands over its own outline; what comes out of it are car tyres
    const radScale = THREE.MathUtils.clamp(tireInfo.radius || 0.33, 0.30, 0.36) / 0.42;
    const hScale = THREE.MathUtils.clamp(tireInfo.height || 0.27, 0.20, 0.34) / 0.34;
    item.scale.set(radScale, hScale, radScale);
    shapeBody(item, SHAPE_TYRE, 0.42 * radScale, 0.17 * hScale, 0.42 * radScale);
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
    item.reach = 0.05;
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
    const fall = this._wreckFalls[i];
    fall.on = false;
    fall.to.set(x, y, z);
    fall.qTo.copy(this._qTmp);
    fall.size.set(sx, sy, sz);
    return i;
  }

  /** Let wreck piece `i` come down from (x, y, z), upright with heading `yaw`, to the place _addWreck gave it. */
  _dropWreck(i, x, y, z, yaw, time, hop) {
    const fall = this._wreckFalls[i];
    fall.on = true;
    fall.t = 0;
    fall.time = time;
    fall.hop = hop;
    fall.from.set(x, y, z);
    fall.qFrom.setFromAxisAngle(this._up, yaw);
    this._wreckFalling = 1;
    this._m4.compose(fall.from, fall.qFrom, fall.size);
    this._wreckMesh.setMatrixAt(i, this._m4);
  }

  _updateWreck(dt) {
    let left = 0;
    for (let i = 0; i < MAX_WRECK; i++) {
      const w = this._wreckFalls[i];
      if (!w.on) continue;
      w.t = Math.min(1, w.t + dt / w.time);
      const u = w.t;
      // Tips slowly at first and lands hard, with one small rebound
      const tip = u < 0.82 ? (u / 0.82) ** 2.4 : 1 - 0.05 * Math.sin(((u - 0.82) / 0.18) * Math.PI);
      this._vPos.lerpVectors(w.from, w.to, u);
      this._vPos.y = w.from.y + (w.to.y - w.from.y) * tip + w.hop * 4 * u * (1 - u);
      this._qTmp.slerpQuaternions(w.qFrom, w.qTo, tip);
      this._m4.compose(this._vPos, this._qTmp, w.size);
      this._wreckMesh.setMatrixAt(i, this._m4);
      if (u >= 1) w.on = false;
      else left = 1;
    }
    this._wreckMesh.instanceMatrix.needsUpdate = true;
    this._wreckFalling = left;
  }

  /** Broken front wall, torn-off boards and railing, and a scorch mark at the point of impact. Stays until reset. */
  _addStandWreck(pos, n, t, sev) {
    const raw = this._sampleGround(pos.x, pos.z);
    const g = Number.isFinite(raw) && Math.abs(raw - pos.y) < 2.5 ? raw : pos.y - 0.5;
    const yaw = Math.atan2(n.x, n.z);
    const R = () => this._rand() - 0.5;
    const w = 2.2 + 1.1 * sev;
    // Where the front wall is made of panels that give way, the physics has moved the wall itself
    let moved = false;
    const near = this._world.near(pos.x, pos.z);
    if (near) for (const box of near) if (box.tag === "stand_panel" && !box.on) moved = true;
    if (!moved) this._addWreck(pos.x + n.x * 0.12, g + 0.8, pos.z + n.z * 0.12, yaw + R() * 0.1, 0, w, 1.75, 1.2, 0x34312f);
    if (!moved) this._addWreck(pos.x + n.x * 0.24 + t.x * R(), g + 0.62, pos.z + n.z * 0.24 + t.z * R(), yaw + R() * 0.3, 0.2, w * 0.55, 1.2, 1.5, 0x161412);
    // Loose pieces follow the bank, which can climb steeply towards the track
    const at = (x, z) => { const h = this._sampleGround(x, z); return Number.isFinite(h) && Math.abs(h - g) < 1.5 ? h : g; };
    const bank = Math.atan2(at(pos.x + n.x * 1.95, pos.z + n.z * 1.95) - g, 1.95);
    // Scorched grass
    this._addWreck(pos.x + n.x * 0.95, at(pos.x + n.x * 0.95, pos.z + n.z * 0.95) + 0.035, pos.z + n.z * 0.95, yaw, -Math.PI / 2 - bank, w * 1.15, 1.7, 0.12, 0x1c1815);
    // Sponsor boards lying where they landed
    for (let k = 0; k < 3; k++) {
      const a = (k - 1) * (1.6 + this._rand() * 0.8) + R() * 0.5, d = 1.0 + this._rand() * 1.5;
      const x = pos.x + t.x * a + n.x * d, z = pos.z + t.z * a + n.z * d;
      const turn = yaw + R() * 1.6;
      const i = this._addWreck(x, at(x, z) + 0.08 + k * 0.012, z,
        turn, -Math.PI / 2 + R() * 0.24, 1.9, 0.82, 0.14, BOARD_PALETTE[(this._rand() * BOARD_PALETTE.length) | 0]);
      this._dropWreck(i, pos.x + t.x * (k - 1) * 1.9 + n.x * 0.28, g + 0.62, pos.z + t.z * (k - 1) * 1.9 + n.z * 0.28, yaw, 0.42 + 0.35 * this._rand(), 0.25 * sev * this._rand());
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
   * Process one SimImpactEvent from sim.wasm: deforms Armco/tire barriers, breaks what gives way, and throws the
   * pieces that belong to the thing hit (by its tag and material) and to the car.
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
    const tag = this._tagOf(colliderId);
    let broke = false, paint = null, kept = false;
    this._blow = Math.max(this._blow, impactSpeed);
    if (impactSpeed > 9) this._dropLoose(); // whatever was hanging on by a thread is off now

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
          kind === COLLIDER_KIND.FLOODLIGHT_MAST ||
          kind === COLLIDER_KIND.MOVABLE
        )
      ) {
        const thresh = kind === COLLIDER_KIND.MOVABLE ? (this._entryOf(colliderId)?.breakSpeed || 6) : BREAK_SPEED_BY_KIND[kind] || 2.0;
        const simBroken = typeof ev.flags === "number" ? ((ev.flags & 1) !== 0) : null;
        const shouldBreak = ev.broken === true || simBroken === true || (ev.broken !== false && simBroken !== false && impactSpeed >= thresh);
        if (shouldBreak) {
          const brokenInfo = dw.breakObject(colliderId, worldPos, this._vVel);
          if (brokenInfo) {
            broke = true;
            paint = brokenInfo.color ?? null;
            kept = Boolean(brokenInfo.half); // race-day things come apart in their own parts
            this._freeBox(colliderId);
            if (SMASH[brokenInfo.tag ?? brokenInfo.type ?? tag]) {
              // Pieces are thrown further down, also for things that shed parts without breaking
            } else if (brokenInfo.type === "foam_board") this._spawnFoamBurst(brokenInfo, this._vVel);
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

    // What the thing itself is made of. A heavy one that stayed put loses less.
    const rec = SMASH[tag] ?? null;
    if (rec && (broke || (!rec.whole && impactSpeed > 3.5))) {
      const entry = this._entryOf(colliderId);
      const item = entry && this._items && Number.isFinite(entry.item) ? this._items[entry.item] : null;
      if (entry) {
        this._smashFoot.set(entry.pos[0], entry.pos[1] - entry.half[1], entry.pos[2]);
        const again = this._world.byId.get(colliderId);
        if (again?.loose) this._smashFoot.set(again.x, again.y - again.hy, again.z);
        this._itemHit.copy(worldPos);
        this._itemNrm.copy(worldNormal);
        this.smashItem(tag, this._smashFoot, entry.yaw, entry.half, this._vVel, broke ? severity : severity * 0.4, item?.seed ?? colliderId, this._itemHit, paint, kept);
        worldPos.copy(this._itemHit); // smashItem works in the same scratch vectors
        worldNormal.copy(this._itemNrm);
      }
    }

    // Multi-scale shattered carbon-fiber & painted bodywork explosions on significant impacts
    // (a knock-on is not the car hitting anything, so it costs the car nothing)
    if ((impactSpeed >= 3.2 || severity >= 0.25) && !((ev.flags ?? 0) & 0x10)) {
      // Canvas, plastic and a wooden table hardly scratch the car
      const isSoftProp = material === COLLIDER_MATERIAL.FOAM || material === COLLIDER_MATERIAL.PLASTIC || (rec !== null && rec.mat === 3);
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
      } else if (material === COLLIDER_MATERIAL.STEEL) {
        // A rail loses a few flakes of zinc and paint; the splinters are the car's
        const fine = Math.min(64, Math.max(16, Math.round(severity * 42)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, Math.round(fine * 0.75), this._carShardPalette, severity, 0.18, 0.56);
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, Math.round(fine * 0.25), palette, severity, 0.10, 0.30);
        const plateCount = Math.min(14, Math.max(4, Math.round(severity * 9)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, plateCount, this._carShardPalette, severity * 0.90, 0.56, 0.98);
      } else {
        // 1. Dense swirling storm of medium & micro razor carbon-fiber / barrier splinters
        const fineCount = Math.min(64, Math.max(16, Math.round(severity * 42)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, fineCount, palette, severity, 0.20, 0.56);
        // 2. Large jagged torn painted bodywork / endplate / winglet composite plates
        const plateCount = Math.min(14, Math.max(4, Math.round(severity * 9)));
        this._spawnShardBurst(worldPos, worldNormal, this._vVel, plateCount, this._carShardPalette, severity * 0.90, 0.56, 0.98);
      }

      // World-obstacle specialized 3D debris physics
      if (kind === COLLIDER_KIND.TREE_TRUNK) {
        this._spawnTreeCanopyBurst(worldPos, worldNormal, this._vVel, severity);
        this.ambience?.userData?.destructibleWorld?.hitTree?.(ev.colliderId, worldPos, this._vVel, severity);
      } else if (kind === COLLIDER_KIND.TIRE_STACK) {
        // Chunks of tread and sidewall
        this._vTang.copy(worldNormal);
        const chunks = Math.min(16, Math.round(4 + severity * 8));
        for (let k = 0; k < chunks; k++) {
          this._vKick.set(
            this._vTang.x * (1 + this._rand() * 5 * severity) + (this._rand() - 0.5) * 6, 1.5 + this._rand() * 3.5 * severity,
            this._vTang.z * (1 + this._rand() * 5 * severity) + (this._rand() - 0.5) * 6,
          );
          this._itemHit.set(worldPos.x + (this._rand() - 0.5) * 0.8, worldPos.y + this._rand() * 0.4, worldPos.z + (this._rand() - 0.5) * 0.8);
          this._spawnBit(this._itemHit, this._vKick, RUBBER_CHUNKS[k % RUBBER_CHUNKS.length]);
        }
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

  /** The lasting part of handleImpact(), at once and in silence: for a replay that starts after the blow. */
  settleImpact(ev, carPos, carLinVel) {
    const dw = this.ambience?.userData?.destructibleWorld;
    if (!dw) return;
    readVec3(ev.worldPos, this._vPos, 0, 0, 0);
    readVec3(ev.worldNormal, this._vNrm, 0, 1, 0);
    readVec3(carPos, this._vCarPos, 0, 0, 0);
    readVec3(carLinVel, this._vVel, 0, 0, 0);
    const id = ev.colliderId >>> 0, prop = (id & 0x80000000) !== 0, severity = THREE.MathUtils.clamp(ev.approachSpeed / 18, 0.15, 2);
    if (ev.colliderKind === COLLIDER_KIND.ARMCO_RAIL) dw.deformArmco(this._vPos, this._vNrm, severity, this._vCarPos);
    else if (ev.colliderKind === COLLIDER_KIND.TIRE_STACK) {
      this._vDir.copy(this._vVel);
      if (this._vDir.lengthSq() > 0.25) this._vDir.normalize(); else this._vDir.copy(this._vNrm).negate().normalize();
      dw.hitTireStack(prop ? id & 0x7fffffff : -1, this._vPos, this._vDir, severity);
    } else if ((ev.flags & 1) !== 0 && id > 0 && !prop && dw.settleObject(id, this._vPos, this._vVel)) this._freeBox(id);
  }

  /** Car parts that came off a while ago: gone from the car, without debris. */
  settleCarParts(partFlags, crumple = null) {
    const flags = withChildParts(partFlags), gone = (flags & ~this._detachedMask) >>> 0;
    this._detachedMask = (this._detachedMask | gone) >>> 0;
    for (let b = 0; b < 10; b++) {
      if ((gone & (1 << b)) === 0) continue;
      const slot = this._carParts[b];
      if (slot.partObj) slot.partObj.visible = false;
      crumple?.detachPart?.(slot.name);
      if (b === 6 || b === 7) this.car?.userData?.setMirrorBroken?.(b === 6 ? "L" : "R", true);
    }
    for (let w = 0; w < 4; w++) {
      if ((gone & (1 << (10 + w))) === 0) continue;
      if (this.wheelMeshes?.[w]) this.wheelMeshes[w].visible = false;
      this.car?.userData?.setWheelDetached?.(w, true);
    }
  }

  /**
   * Detect newly-detached car parts & sheared wheels from sim partFlags bitmask (bits 0..13).
   * Zero-cost O(1) early exit when no new bit flipped!
   */
  syncCarParts(partFlags, carPos, carQuat, carLinVel, carAngVel, wheelMeshes = null, crumple = null, audioCb = null, camera = null) {
    const flags = withChildParts(partFlags);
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
      body.wing = slot.name.includes("wing");

      // Exact world-space COM pose matching attached pose (zero visual pop!)
      this._vR.copy(slot.pivot).applyQuaternion(this._qCar);
      this._startBody(body, this._vTang.copy(this._vCarPos).add(this._vR));
      body.quat.copy(this._qCar);
      // After a moderate hit a panel often stays on by one fastener, drags along and drops off later
      const hangs = this._blow < 27 && b !== 9 && this._rand() < 0.5;

      // Tangential velocity = v_car + omega_car × r_world + outward ejection kick
      this._vTang.crossVectors(this._vAng, this._vR);
      const kick = slot.def.kick;
      this._vKick.set(
        kick[0] + (this._rand() - 0.5) * 1.8,
        kick[1] + this._rand() * 1.6,
        kick[2] + (this._rand() - 0.5) * 1.8,
      ).applyQuaternion(this._qCar);
      body.vel.copy(this._vVel).add(this._vTang).add(this._vKick);
      if (hangs) {
        body.vel.copy(this._vVel).add(this._vTang).addScaledVector(this._vKick, 0.25);
        const t = slot.tether, inward = (v, h, k) => (Math.abs(v) < 0.05 ? 0 : -Math.sign(v) * Math.min(Math.abs(v), h) * k);
        t.own.set(inward(slot.pivot.x, body.hx, 0.92), body.hy * 0.4, inward(slot.pivot.z, body.hz, 0.85));
        t.car.copy(slot.pivot).add(t.own);
        t.len = 0.03;
        t.hold = 30;
        t.left = 1.2 + this._rand() * 4.5;
        t.grind = 0;
        t.fresh = true;
        body.tether = t;
      } else if (body.vel.y < 1.8) body.vel.y = 1.8 + this._rand() * 1.6;

      body.angVel.set(
        this._vAng.x + (this._rand() - 0.5) * 12,
        this._vAng.y + (this._rand() - 0.5) * 10,
        this._vAng.z + (this._rand() - 0.5) * 12,
      );
      if (hangs) body.angVel.multiplyScalar(0.3);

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
      this._startBody(body, this._vCarPos);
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
      // The cables hold about every second wheel, fewer after a very hard hit
      const held = this._rand() < (this._blow < 26 ? 0.5 : 0.12);
      const kick = held ? 0.45 : 1;
      this._vKick.set(outSign * (3.2 + this._rand() * 2.4) * kick, (2.4 + this._rand() * 2.0) * kick, (this._rand() - 0.5) * 2.0)
        .applyQuaternion(this._qCar);
      body.vel.copy(this._vVel).add(this._vTang).add(this._vKick);
      if (held) {
        const t = dw.tether;
        t.car.set(localDef[0] * 0.55, localDef[1] + 0.06, localDef[2]);
        t.own.set(-outSign * 0.13, 0, 0);
        t.len = 0.55 + this._rand() * 0.2;
        t.hold = 19;
        t.left = Infinity;
        t.fresh = true;
        body.tether = t;
      }

      // Rolling spin + camber wobble angular velocity
      const forwardSpd = Math.hypot(this._vVel.x, this._vVel.z);
      const wheelSpin = Math.min(85, forwardSpd / WHEEL_RADIUS);
      this._vAxis.set(wheelSpin, (this._rand() - 0.5) * 6.5, outSign * (2.5 + this._rand() * 4.5))
        .applyQuaternion(body.quat);
      body.angVel.copy(this._vAxis);

      dw.mesh.position.copy(body.pos);
      dw.mesh.quaternion.copy(body.quat);
      dw.mesh.scale.set(1, 1, 1);
      dw.mesh.visible = true;

      this.car?.userData?.setWheelDetached?.(w, true);
      this._vNrm.set(outSign, 0.5, 0).applyQuaternion(this._qCar).normalize();
      const rawGroundY = this.ambience?.userData?.sampleGroundHeight?.(body.pos.x, body.pos.z);
      const wheelGroundY = Number.isFinite(rawGroundY) ? rawGroundY : null;
      // The rotor burst accounts for this fracture. A barrier impact is a separate event.
      this.effects?.emitPartDetachBurst?.(body.pos, this._vNrm, 1.35, true, wheelGroundY);
      this._spawnShardBurst(body.pos, this._vNrm, this._vVel, 22, this._steelShardPalette, 1.05, 0.24, 0.65);
      const pan = this._computePan(body.pos, localDef[0], camera);
      audioCb?.onPartDetach?.(`wheel_${w}`, pan);
    }
  }

  /** Step one splinter or crumb over `subDt`: support height on the terrain, boxes as walls & auto-sleep. */
  _stepBody(body, subDt, audioCb, camera = null) {
    if (!body.active || body.sleeping) return false;
    body.age += subDt;
    body.prev.copy(body.pos);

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

    const halfSupportY = Math.abs(m10) * body.hx + Math.abs(m11) * body.hy + Math.abs(m12) * body.hz;
    const lies = this._world.count ? this._hitBoxes(body, false) : 0;
    this._readGround(body, true);
    // On top of a wall or a roof that is its ground
    const groundY = lies === 2 ? body.pos.y - halfSupportY : body.gy;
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
        {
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
          if (this._knocks++ < 6) audioCb?.onBounce?.(bounceInt, body.material, pan, body.wing);
          if (body.sparkOnBounce && impactSpd > 6 && (!this._roadEdge || this._roadEdge(body.pos.x, body.pos.z) < 0.15)) {
            this._vPos.set(body.pos.x, groundY + 0.03, body.pos.z);
            this.effects?.emitImpactSparks?.(this._vPos, Math.min(0.6, impactSpd / 26));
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
      const isFlatY = body.hy < body.hx * 0.48;
      const isFlatZ = !isFlatY && body.hz < Math.min(body.hx, body.hy) * 0.48;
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
      const ux = this._pushWorld.x / pushLen, uz = this._pushWorld.z / pushLen;
      // Struck by a moving car it flies off with the car's speed and hops; a resting car just moves it aside
      const closing = (this._carVel.x - body.vel.x) * ux + (this._carVel.z - body.vel.z) * uz;
      const v = 1.35 + Math.max(0, closing) * 1.1;
      body.vel.x += ux * v;
      body.vel.z += uz * v;
      if (closing > 3) {
        body.vel.y += Math.min(4, closing * 0.12) * this._rand();
        body.angVel.x += (this._rand() - 0.5) * closing;
        body.angVel.z += (this._rand() - 0.5) * closing;
      }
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
    this._knocks = 0;
    this._knockAudio = audioCb;
    this._blow = Math.max(0, this._blow - dt * 40);
    if (this._dentCount) this._runDents();
    if (this._wreckFalling) this._updateWreck(dt);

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
        this._carVel.copy(this._pushCarPos).sub(this._carLast).divideScalar(dt);
        if (!(this._carVel.lengthSq() < 12100)) this._carVel.set(0, 0, 0); // first frame, or the car was moved
        this._carLast.copy(this._pushCarPos);
      }
    }
    this._hasCarPose = hasCarPose;
    const carSpeed = this._carVel.length();

    const steps = dt > 0.036 ? 3 : dt > 0.0185 ? 2 : 1;
    const subDt = dt / steps;

    // 1. Detached car bodywork parts (10 slots)
    for (let i = 0; i < this._carParts.length; i++) {
      const slot = this._carParts[i];
      this._stir(slot.body, carSpeed);
      if (!slot.body.active || slot.body.sleeping) continue;
      const t = slot.body.tether;
      if (t && carSpeed > 3 && (t.left -= dt) <= 0) slot.body.tether = null;
      for (let s = 0; s < steps; s++) {
        // The car end of a cable moves a little every sub-step too
        if (t && steps > 1) this._pushCarPos.copy(this._carLast).addScaledVector(this._carVel, -(steps - 1 - s) * subDt);
        this._stepRigid(slot.body, subDt);
        if (hasCarPose && !slot.body.tether && slot.body.age < 1.5) this._pushOffTub(slot.body);
      }
      slot.wrapper.position.copy(slot.body.pos);
      slot.wrapper.quaternion.copy(slot.body.quat);
    }

    // 2. Detached wheels (4 slots)
    for (let w = 0; w < 4; w++) {
      const dw = this._detachedWheels[w];
      this._stir(dw.body, carSpeed);
      if (!dw.body.active || dw.body.sleeping) continue;
      for (let s = 0; s < steps; s++) {
        if (dw.body.tether && steps > 1) this._pushCarPos.copy(this._carLast).addScaledVector(this._carVel, -(steps - 1 - s) * subDt);
        this._stepRigid(dw.body, subDt);
        if (hasCarPose) this._pushOffTub(dw.body);
      }
      dw.mesh.position.copy(dw.body.pos);
      dw.mesh.quaternion.copy(dw.body.quat);
    }
    for (let w = 0; w < this._spareWheels.length; w++) {
      const dw = this._spareWheels[w];
      if (!dw.body.active || dw.body.sleeping) continue;
      for (let s = 0; s < steps; s++) this._stepRigid(dw.body, subDt);
      dw.mesh.position.copy(dw.body.pos);
      dw.mesh.quaternion.copy(dw.body.quat);
    }
    this._drawCables();

    // 3. Pooled world & carbon shard InstancedMeshes (upload GPU buffer ONLY when active/dirty!)
    for (let pi = 0; pi < this._allPools.length; pi++) {
      const pool = this._allPools[pi];
      const items = pool.items;
      const rigid = this._rigidPools.has(pool), cloth = pool === this._clothPool;
      let anyMoved = pool.dirty;

      for (let i = 0; i < items.length; i++) {
        const b = items[i];
        if (!b.active) continue;
        if (hasCarPose && this._pushOutOfCarChassis(b)) {
          anyMoved = true;
        }
        if (!b.sleeping) {
          if (cloth) this._stepCloth(b, dt);
          else if (rigid) for (let s = 0; s < steps; s++) this._stepRigid(b, subDt);
          else for (let s = 0; s < steps; s++) this._stepBody(b, subDt, audioCb, camera);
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
        if (cloth) {
          const o = outIdx * 4;
          this._clothArr[o] = ((i * 0.618) % 1) + 0.01;
          this._clothArr[o + 1] = b.flutter;
          this._clothArr[o + 2] = b.age;
          this._clothArr[o + 3] = b.size;
          this._clothAttr.needsUpdate = true;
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

  /** What leans on the car or lies on it falls when the car is moved away under it. */
  _stir(b, carSpeed) {
    if (b.active && b.sleeping && carSpeed > 0.03 && b.pos.distanceToSquared(this._pushCarPos) < 12) { b.sleeping = false; b.sleepTimer = 0; }
  }

  /** Let go of every panel that hangs on the car by one fastener. */
  _dropLoose() {
    for (let i = 0; i < this._carParts.length; i++) this._carParts[i].body.tether = null;
  }

  /** The crew has hold of the car: whatever hangs on it by a cable or its last fastener comes off. */
  letGo() {
    for (let i = 0; i < this._carParts.length; i++) this._release(this._carParts[i].body);
    for (let i = 0; i < this._detachedWheels.length; i++) this._release(this._detachedWheels[i].body);
  }

  _release(body) {
    body.tether = null;
    body.sleeping = false;
    body.sleepTimer = 0;
  }

  _drawCables() {
    let n = 0;
    for (let w = 0; w < 4 && this._hasCarPose; w++) {
      const dw = this._detachedWheels[w], t = dw.body.active ? dw.body.tether : null;
      if (!t) continue;
      const a = this._vTanA.copy(t.car).applyQuaternion(this._pushCarQ).add(this._pushCarPos);
      const b = this._vTanB.copy(t.own).applyQuaternion(dw.body.quat).add(dw.body.pos);
      const d = this._vDir.copy(b).sub(a), len = d.length();
      if (len < 0.02) continue;
      this._qTmp.setFromUnitVectors(this._up, d.divideScalar(len));
      for (let k = 0; k < 2; k++) {
        // Two cables, side by side, sagging a little when slack
        const off = (k - 0.5) * 0.05, sag = t.taut ? 0 : 0.05;
        this._vPos.copy(a).add(b).multiplyScalar(0.5);
        this._vPos.x += off; this._vPos.y -= sag; this._vPos.z -= off;
        this._m4.compose(this._vPos, this._qTmp, this._vR.set(1, len, 1));
        this._cableMesh.setMatrixAt(n++, this._m4);
      }
    }
    if (n || this._cableMesh.count) {
      this._cableMesh.count = n;
      this._cableMesh.visible = n > 0;
      this._cableMesh.instanceMatrix.needsUpdate = true;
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
      slot.body.tether = null;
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
      dw.body.tether = null;
      this.car?.userData?.setWheelDetached?.(w, false);
    }
    this._cableMesh.count = 0;
    this._cableMesh.visible = false;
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
    this._wreckFalling = 0;
    for (const fall of this._wreckFalls) fall.on = false;
    this._tierStand = null;
    for (const dw of this._spareWheels) {
      dw.body.active = false;
      dw.mesh.visible = false;
      dw.mesh.scale.set(1, 1, 1);
    }
    for (const rec of this._hurt) this.repairCar(rec.car);
    this._dentCount = 0;
    this._blow = 0;
    this._carLast.set(NaN, 0, 0);
    this._world.restore();

    // 4. Restore 100% of deformed Armco, tire walls, broken boards/bollards/posts
    this.ambience?.userData?.destructibleWorld?.resetDestructibles?.();
    this._detachedMask = 0;
  }
}
