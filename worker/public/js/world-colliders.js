// Pure-JS deterministic world-layout and collider generator seeded from TRK1 bytes.
// Zero Three.js, DOM, or WebGL dependencies — runs identically in the browser,
// Web Workers (replay-worker.js), Cloudflare Workers (replay.ts), and Node (validate_pending.mjs).

import { planCity } from "./city-layout.js";
import { PIT_APPROACHES, planPitApproach } from "./pit-route.js";
import { FEATURE, kerbKinds, parseSurfaceMap } from "./surface-map.js";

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
  CAR: 9,
  MOVABLE: 10,
  TERRAIN: 0xFFFF,
});

export const COLLIDER_MAT = Object.freeze({
  RUBBER: 0,
  STEEL: 1,
  CONCRETE: 2,
  WOOD: 3,
  ROCK: 4,
  FOAM: 5,
  PLASTIC: 6,
});

export const MAX_WORLD_COLLIDERS = 3900; // cleanly below SIM_MAX_WORLD_COLLIDERS (4096)
const TOWN_LEAVES = 80; // places a town leaves to trees and rock round it
export const WORLD_COLLIDER_STRIDE = 48;
/**
 * Raise this whenever a change here moves, adds or removes a collider on any circuit. It is part of the event
 * key, so a page with the old layout is told to reload instead of driving a lap the referee cannot reproduce.
 */
export const WORLD_LAYOUT_VERSION = 6;

// What a car does to each thing it can reach beside the road: kind, material, kg, the impact
// speed (m/s) that moves or breaks it, and metres of crush. Light things are plastic or foam, so
// they scatter instead of taking a wheel off.
const ITEM_SOLID = Object.freeze({
  stand_panel: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.CONCRETE, 4000, 19, 0.12],
  coach: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 5500, 6, 0.45],
  pickup: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 2100, 4.5, 0.4],
  fire_pickup: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 2700, 4.5, 0.4],
  course_car: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 1600, 4, 0.4],
  parked_car: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 1450, 4, 0.4],
  medical_car: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 1700, 4, 0.4],
  ambulance: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 3200, 5, 0.45],
  food_truck: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 3000, 5, 0.45],
  tv_truck: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 5500, 6, 0.45],
  booth: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.WOOD, 700, 4.5, 0.35],
  jumbotron: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.STEEL, 9000, 22, 0.5],
  restroom: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 110, 2.5, 0.3],
  table: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 60, 1.5, 0.1],
  grill: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 55, 1.5, 0.1],
  prep_table: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 22, 1, 0.1],
  serving_table: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 26, 1, 0.1],
  cooler: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 20, 1, 0.08],
  camp_chair: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 5, 0.8, 0.05],
  bin: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 15, 1, 0.1],
  awning: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 25, 1.5, 0],
  gazebo: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 30, 1.5, 0],
  tent: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 30, 1.5, 0],
  small_tent: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 8, 1, 0],
  paddling_pool: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 12, 1, 0],
  moped: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 95, 1.5, 0.12],
  bike: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 12, 0.8, 0.08],
  telly: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 20, 1, 0.08],
  planter: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 14, 1, 0.05],
  tyres: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.RUBBER, 27, 1.2, 0.12],
  hammock: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 20, 1, 0.1],
  firebowl: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.PLASTIC, 20, 1.2, 0.06],
  log: [COLLIDER_KIND.MOVABLE, COLLIDER_MAT.WOOD, 25, 1.5, 0.05],
  umbrella_table: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 25, 1.5, 0],
  rope_post: [COLLIDER_KIND.FLEX_BOLLARD, COLLIDER_MAT.PLASTIC, 3, 1, 0],
  pit_bollard: [COLLIDER_KIND.FLEX_BOLLARD, COLLIDER_MAT.PLASTIC, 8, 3, 0],
  camp_flagpole: [COLLIDER_KIND.BREAKABLE_POST, COLLIDER_MAT.STEEL, 45, 7, 0],
  marshal_post: [COLLIDER_KIND.BREAKABLE_POST, COLLIDER_MAT.STEEL, 65, 9, 0],
  flag_pole: [COLLIDER_KIND.BREAKABLE_POST, COLLIDER_MAT.STEEL, 45, 7, 0],
  windsock: [COLLIDER_KIND.BREAKABLE_POST, COLLIDER_MAT.STEEL, 45, 7, 0],
  floodlight: [COLLIDER_KIND.FLOODLIGHT_MAST, COLLIDER_MAT.STEEL, 420, 26, 0],
  foam_board: [COLLIDER_KIND.FOAM_BOARD, COLLIDER_MAT.FOAM, 4, 2, 0],
  flex_bollard: [COLLIDER_KIND.FLEX_BOLLARD, COLLIDER_MAT.PLASTIC, 8, 3, 0],
});

const TIER_H = 0.49, TIER_D = 1.06; // one row of a grandstand
const VENUE_MARGIN = 9.9; // m from the road edge to anything built: leaves the armco (at 8.85) its line
const CAMP_MARGIN = 9.5;

// Ground plans of the camps, in metres to the right of the middle and towards the road. coaches: [o, z, turn, long];
// kitchen: the middle of the cook line; bin: near the tables, since everybody walks there with a plate; chairs: the
// first of three; decks: how many roofs people stand on.
// Every second camp is built the other way round, so no two of the eight a circuit can have are laid out alike.
const CAMP_PLANS = Object.freeze([
  { // a row, the last one set back
    coaches: [[-11.0, 1.2, 0.10, 1], [-2.4, 3.0, -0.05, 0], [6.6, 2.4, 0.06, 1], [15.0, -0.8, -0.14, 0]], decks: 2,
    kitchen: 1.9, tables: [[-4.6, 8.4], [-7.6, 8.1]], bin: -2.9, chairs: 7.2, kids: [[10.6, 8.4], [13.2, 8.6]], dog: 9.6,
    pool: [12.5, 6.1], tents: [[-13.0, 7.4, 0.2], [16.2, 6.4, -0.3]],
  },
  { // a horseshoe: the first one stands across the end of the camp
    coaches: [[-13.1, 2.2, -1.25, 0], [-3.2, 1.3, 0.05, 1], [6.1, 2.6, -0.06, 1], [14.5, 0.4, 0.12, 0]], decks: 1,
    kitchen: -2.3, tables: [[3.9, 8.3], [6.9, 8.0]], bin: 2.45, chairs: 9.2, kids: [[12.3, 8.4], [14.9, 8.5]], dog: 11.2,
    pool: [-9.6, 7.4], tents: [[-13.4, 8.0, 0.1], [17.3, 5.6, -0.4]],
  },
  { // a yard: the middle two stand back
    coaches: [[-11.3, 2.7, 0.06, 1], [-3.2, -0.6, -0.10, 0], [4.7, -0.8, 0.08, 1], [14.1, 2.6, -0.08, 0]], decks: 2,
    kitchen: 8.3, tables: [[0.4, 8.3], [-2.7, 8.0]], bin: 3.5, chairs: -7.2, kids: [[-9.4, 8.4], [-12.0, 8.6]], dog: -8.4,
    pool: [1.4, 5.0], tents: [[-14.5, 8.3, 0.1], [17.5, 7.9, -0.1]],
  },
  { // a fan, each one turned a little further
    coaches: [[-12.0, -0.7, 0.26, 0], [-4.3, 1.5, 0.17, 1], [5.0, 2.9, 0.03, 1], [13.4, 0.9, -0.28, 0]], decks: 2,
    kitchen: 4.3, tables: [[-10.6, 8.1], [-7.5, 8.4]], bin: -5.85, chairs: -4.9, kids: [[10.6, 8.4], [13.2, 8.5]], dog: 9.5,
    pool: [15.4, 6.6], tents: [[-13.9, 5.2, 0.3], [-14.5, 8.0, -0.15]],
  },
]);

const KERB_KAPPA = 0.022;
const KERB_SMOOTH = 15;
const APRON_COS = Math.cos((20 * Math.PI) / 180);
const BOULDER_COS = Math.cos((25 * Math.PI) / 180);

const LAND_CELL = 16; // m between the nodes of the coarse grid that woods, service roads and rock are planned on
const ROAD_ROOM = 3.4; // m from the middle of a service road to anything built
const RAIL_KAPPA = 0.013; // 1/m: up to here a rail stands beside the road on both sides
const MIN_RAIL_M = 9; // m: a shorter piece of armco on its own is left out
/** Height (m) of the advertising boards in front of the grass banks. */
export const BANK_BOARD_H = 0.88;
const TREE_REACH = 85; // m from the centre line: trees and rocks nearer than this are solid
const WOOD_COVER = Object.freeze({ alpine: 0.506, eifel: 0.478, moab: 0.56 }); // lower: more of the land is wooded
// Where people sit, camp or work: the land is kept open around them.
const PEOPLE_KINDS = new Set(["stand", "bank", "camp", "rail", "fan", "pit", "medical", "parking", "farm"]);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep01 = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function groveRandom(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

export function fnv1a64(bytes) {
  let lo = 0x84222325;
  let hi = 0xcbf29ce4;
  for (let i = 0; i < bytes.length; i++) {
    lo ^= bytes[i];
    const p0 = (lo & 0xffff) * 0x1b3;
    const p1 = ((lo >>> 16) * 0x1b3) + (p0 >>> 16);
    hi = (Math.imul(hi, 0x1b3) + (lo << 8) + (p1 >>> 16)) >>> 0;
    lo = ((p0 & 0xffff) | (p1 << 16)) >>> 0;
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

const BIOMES = ["alpine", "eifel", "moab"];
const TRX1_MAGIC = 0x31585254;

/**
 * Optional trailing chunk of a generated circuit: what the generator knows about its own track
 * (name, character, biome, corners, terrain grid size, spectator banks, camp pads). The kernel
 * ignores these bytes. Returns null for tracks without one and for anything malformed.
 */
/**
 * Where a chunk of a version 3 track begins, or -1: chunks { magic u32, length u32, bytes } follow each other from
 * `offset` to the end of the file, each length a multiple of four. The kernel refuses a file whose list is broken.
 */
export function trackChunk(bytes, offset, magic) {
  if (!bytes) return -1;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = offset, seen = 0; o + 8 <= bytes.byteLength && seen < 64; seen++) {
    const length = dv.getUint32(o + 4, true);
    if (length % 4 !== 0 || o + 8 + length > bytes.byteLength) return -1;
    if (dv.getUint32(o, true) === magic) return o;
    o += 8 + length;
  }
  return -1;
}

export function parseTrackExt(bytes, offset) {
  if (!bytes || offset < 0 || offset + 8 > bytes.byteLength) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(offset, true) !== TRX1_MAGIC) return null;
  const length = dv.getUint32(offset + 4, true);
  if (length < 2 || length > 262144 || offset + 8 + length > bytes.byteLength) return null;
  try {
    const ext = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + length)));
    return ext && typeof ext === "object" && ext.v === 1 ? ext : null;
  } catch {
    return null;
  }
}

/** How many mesh vertices, just before the four ground-quad corners, are open terrain. */
export function terrainVertexCount(track) {
  const count = track?.ext?.terrain?.verts | 0;
  const total = (track?.verts?.length ?? 0) / 3;
  return count > 0 && count <= total - 4 - 12 * (track?.S ?? 0) ? count : 0;
}

export function inferCircuitBiome(track, hash = null) {
  if (BIOMES.includes(track?.ext?.biome)) return track.ext.biome;
  const h = hash ?? (track?.bytes ? fnv1a64(track.bytes) : 0n);
  if (h === 0x1af3d34e95b4c727n) return "eifel";
  if (h === 0xa536a86bb2ea2e20n) return "moab";
  if (h === 0x5cfd08055b56a1e8n) return "alpine";
  // Rotate newly generated 3-day procedural circuits across all 3 GIS mountain biomes
  // deterministically by track hash while keeping synthetic test tracks (< 600 samples) alpine.
  if (h !== 0n && (track?.S ?? 0) >= 600) {
    return BIOMES[Number((h >> 16n) % 3n)];
  }
  return "alpine";
}

/** Parse TRK1 v1/v2 binary without Three.js. Returns null if not a valid TRK1 blob. */
export function parseTrackBytes(bufOrView) {
  if (!bufOrView) return null;
  let bytes;
  let buf;
  let byteOffset = 0;
  if (bufOrView instanceof ArrayBuffer) {
    buf = bufOrView;
    bytes = new Uint8Array(buf);
  } else if (ArrayBuffer.isView(bufOrView)) {
    bytes = new Uint8Array(bufOrView.buffer, bufOrView.byteOffset, bufOrView.byteLength);
    if ((bufOrView.byteOffset & 3) === 0) {
      buf = bufOrView.buffer;
      byteOffset = bufOrView.byteOffset;
    } else {
      buf = bytes.slice().buffer;
      byteOffset = 0;
    }
  } else {
    return null;
  }
  if (bytes.byteLength < 28) return null;
  const dv = new DataView(buf, byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x4b525453) return null;
  const version = dv.getUint16(4, true);
  if (version < 1 || version > 3) return null;
  const checkpointCount = dv.getUint16(6, true);
  const S = dv.getUint32(16, true);
  const V = dv.getUint32(20, true);
  const T = dv.getUint32(24, true);
  if (
    S < 8 || S > 1_000_000 ||
    V < 3 || V > 4_000_000 ||
    T < 1 || T > 8_000_000 ||
    checkpointCount < 1 || checkpointCount > 32
  ) {
    return null;
  }
  let need = 28 + 40 * S + 4 * checkpointCount + 12 * V + 12 * T + 12;
  let propCount = 0;
  if (version >= 2) {
    if (bytes.byteLength < need + 4) return null;
    propCount = dv.getUint32(need, true);
    if (propCount > 4096) return null;
    need += 4 + 36 * propCount;
  }
  if (bytes.byteLength < need) return null;

  const center = new Array(S);
  const up = new Array(S);
  const tangent = new Array(S);
  const width = new Array(S);
  for (let i = 0; i < S; i++) {
    const o = 28 + 40 * i;
    center[i] = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)];
    up[i] = [dv.getFloat32(o + 12, true), dv.getFloat32(o + 16, true), dv.getFloat32(o + 20, true)];
    tangent[i] = [dv.getFloat32(o + 24, true), dv.getFloat32(o + 28, true), dv.getFloat32(o + 32, true)];
    width[i] = dv.getFloat32(o + 36, true);
  }
  let o = 28 + 40 * S;
  const checkpoints = new Array(checkpointCount);
  for (let c = 0; c < checkpointCount; c++) {
    checkpoints[c] = dv.getUint32(o + 4 * c, true);
    if (checkpoints[c] >= S) return null;
  }
  o += 4 * checkpointCount;
  const verts = new Float32Array(buf, byteOffset + o, V * 3);
  o += 12 * V;
  const tris = new Uint32Array(buf, byteOffset + o, T * 3);
  o += 12 * T;
  const spawnIndex = dv.getUint32(o, true);
  if (spawnIndex >= S) return null;
  o += 12;

  const props = [];
  if (version >= 2) {
    o += 4;
    for (let p = 0; p < propCount; p++) {
      props.push({
        type: dv.getUint16(o, true),
        pos: [dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true), dv.getFloat32(o + 12, true)],
        yaw: dv.getFloat32(o + 16, true),
        half: [dv.getFloat32(o + 20, true), dv.getFloat32(o + 24, true), dv.getFloat32(o + 28, true)],
      });
      o += 36;
    }
  }

  // Version 3 is version 2 with a list of chunks behind the props (CONTRACTS §8): the layout of the
  // world needs none of them but TRX1, so a version 3 circuit gets the same objects as its version 2 twin.
  const ext = version === 2 ? parseTrackExt(bytes, o) : version === 3 ? parseTrackExt(bytes, trackChunk(bytes, o, TRX1_MAGIC)) : null;
  return { bytes, center, up, tangent, width, checkpoints, verts, tris, spawnIndex, S, props, ext, version, chunks: version === 3 ? o : -1 };
}

function smoothedCurvatureRaw(track, smooth = KERB_SMOOTH) {
  const n = track.S;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = track.tangent[i];
    const t2 = track.tangent[(i + 1) % n];
    const a = track.center[i], b = track.center[(i + 1) % n];
    const spacing = Math.max(0.001, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    raw[i] = (t[0] * t2[2] - t[2] * t2[0]) / spacing;
  }
  const kappa = new Float32Array(n);
  const half = (smooth / 2) | 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -half; k <= half; k++) sum += raw[(i + k + n) % n];
    kappa[i] = sum / smooth;
  }
  return kappa;
}

function circuitGuideRaw(track, kappa = smoothedCurvatureRaw(track)) {
  const n = track.S;
  const distance = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n];
    distance[i + 1] = distance[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const length = distance[n];
  const turns = [], boards = [];
  const brake = new Float32Array(n);
  const lineOff = new Float32Array(n);
  const side = Float32Array.from(kappa, (k) => -Math.max(-1, Math.min(1, k / 0.02)));
  const bend = (k) => (Math.abs(k) >= 0.006 ? Math.sign(k) : 0);
  for (let start = 0; start < n; start++) {
    const direction = bend(kappa[start]);
    if (!direction || bend(kappa[(start + n - 1) % n]) === direction) continue;
    let angle = 0, peak = 0, peakIdx = start, count = 0;
    while (count < n) {
      const i = (start + count) % n;
      if (bend(kappa[i]) !== direction) break;
      const curvature = Math.abs(kappa[i]);
      if (curvature > peak) { peak = curvature; peakIdx = i; }
      angle += curvature * (distance[i + 1] - distance[i]);
      count++;
    }
    if (peak < 0.007 || angle < 0.30) continue;
    turns.push({ start, end: Math.min(n, start + count), peak, peakIdx, direction });
    if (peak < 0.01) continue;
    const severity = Math.min(1, peak / 0.026);
    const approach = 52 + 88 * severity;
    let back = 0, nextBoard = 50;
    for (let step = 1; step < n && back < 150; step++) {
      const i = (start - step + n) % n;
      if (bend(kappa[i])) break;
      const ds = distance[i + 1] - distance[i];
      back += ds;
      if (back >= nextBoard && ds > 0) {
        boards.push({ start, direction, index: i, fraction: (back - nextBoard) / ds, meters: nextBoard });
        nextBoard += 50;
      }
      if (back > approach) continue;
      const phase = back / approach;
      side[i] += direction * severity * 0.82 * Math.sin(Math.PI * phase);
      const bCurve = severity * Math.sin(Math.PI * (0.22 + phase * 0.78)) ** 2;
      if (bCurve > brake[i]) brake[i] = bCurve;
    }
    const toPeak = (peakIdx - start + n) % n;
    for (let j = 0; j < toPeak; j++) {
      brake[(start + j) % n] = severity * 0.5 * (1 - j / toPeak);
    }
    for (let j = 0; j < 24; j++) {
      const i = (start + count + j) % n;
      if (bend(kappa[i])) break;
      side[i] += direction * severity * 0.45 * Math.sin((Math.PI * j) / 24);
    }
  }
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = -8; j <= 8; j++) sum += (9 - Math.abs(j)) * side[(i + j + n) % n];
    lineOff[i] = Math.max(-1, Math.min(1, sum / 81)) * Math.max(0, track.width[i] / 2 - 1.55);
  }
  return { length, distance, turns, boards, brake, lineOff };
}

/** Town walls carry their catch fence this far (m) past the road edge at the nearest; a TV camera stands in front of it. */
export const TOWN_WALL_AT = 1.5;

/**
 * Where the TV cameras of a lap stand: the same shots and places as broadcastPlan in presentation.js, without
 * three.js, so that no board is put between a camera and the road. A test keeps the two alike.
 */
export function broadcastCameras(track, { heliHeight = 14.5, wallAt = Infinity } = {}) {
  const { center, tangent, width, up, S } = track;
  const shots = [];
  for (let first = 0; first < S;) {
    let end = first, length = 0, bend = 0, signed = 0;
    do {
      const j = (end + 1) % S, t = tangent[end], next = tangent[j];
      const change = t[0] * next[2] - t[2] * next[0];
      signed += change;
      bend += Math.abs(change);
      const a = center[end], b = center[j];
      length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      end++;
    } while (end < S && (length < 34 || (length < 84 && bend < 0.78)));
    if (S - end < 7) end = S;
    const shot = shots.length;
    let archetype;
    if (shot === 0 && bend < 0.48) archetype = "pitwall";
    else if (shot === 1 && bend < 0.48) archetype = "telephoto";
    else if (bend < 0.42 && length >= 56) {
      if (shot >= 5 && shot % 7 === 0 && bend >= 0.12) archetype = "helicopter";
      else if (shot >= 4 && shot % 5 === 4 && bend >= 0.10) archetype = "crane";
      else archetype = "telephoto";
    } else if (bend >= 0.44 && (shot % 3 === 0 || (bend >= 0.72 && shot % 3 !== 2))) archetype = "kerbside";
    else if (shot % 3 === 1 || bend >= 0.26) archetype = "telephoto";
    else if (bend < 0.36 && shot >= 4 && shot % 4 === 2) archetype = "crane";
    else archetype = shot % 2 === 0 ? "kerbside" : "telephoto";
    const [fraction, beside, height] = {
      telephoto: [0.86, 2.2, shot % 2 ? 1.45 : 1.85],
      pitwall: [0.78, 1.45, 1.15],
      kerbside: [0.62, 1.18, 0.45],
      helicopter: [0.50, 18.5, heliHeight],
      crane: [0.46, 2.15, bend < 0.22 ? 8.2 : 6.4],
    }[archetype];
    const anchor = Math.min(end - 1, Math.floor(first + (end - first) * fraction));
    const lane = Math.abs(signed) < 0.06 ? (shot % 2 ? -1 : 1) : Math.sign(signed);
    const nx = up[anchor][0], ny = up[anchor][1], nz = up[anchor][2];
    const tx = tangent[anchor][0], ty = tangent[anchor][1], tz = tangent[anchor][2];
    let sx = ty * nz - tz * ny;
    let sy = tz * nx - tx * nz;
    let sz = tx * ny - ty * nx;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    sx /= sLen; sy /= sLen; sz /= sLen;
    const lat = lane * (width[anchor] / 2 + (archetype === "helicopter" ? beside : Math.min(beside, wallAt - 0.4)));
    const pos = [
      center[anchor][0] + sx * lat + nx * height,
      center[anchor][1] + sy * lat + ny * height,
      center[anchor][2] + sz * lat + nz * height,
    ];
    for (const edge of [first, end - 1]) {
      const span = Math.abs(edge - anchor);
      for (let j = 1; j < span; ++j) {
        const i = anchor + Math.sign(edge - anchor) * j, u = j / span;
        const ry = pos[1] + (center[edge][1] - pos[1]) * u;
        const clearance = ry + 0.48 * u - center[i][1];
        if (clearance < 0.26) pos[1] += (0.26 - clearance) / (1 - u);
      }
    }
    shots.push({ pos, first, end, archetype });
    first = end;
  }
  return shots;
}

// Pure-JS exact replica of Three.js r170 Box3.intersectsTriangle SAT
function satForAxes(axes, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez) {
  for (let s = 0, a = axes.length - 3; s <= a; s += 3) {
    const ax = axes[s], ay = axes[s + 1], az = axes[s + 2];
    const r = ex * Math.abs(ax) + ey * Math.abs(ay) + ez * Math.abs(az);
    const p0 = v0x * ax + v0y * ay + v0z * az;
    const p1 = v1x * ax + v1y * ay + v1z * az;
    const p2 = v2x * ax + v2y * ay + v2z * az;
    if (Math.max(-Math.max(p0, p1, p2), Math.min(p0, p1, p2)) > r) return false;
  }
  return true;
}

function boxIntersectsTriangle(bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ, tri) {
  const cx = (bMinX + bMaxX) * 0.5;
  const cy = (bMinY + bMaxY) * 0.5;
  const cz = (bMinZ + bMaxZ) * 0.5;
  const ex = bMaxX - cx;
  const ey = bMaxY - cy;
  const ez = bMaxZ - cz;

  const v0x = tri[0] - cx, v0y = tri[1] - cy, v0z = tri[2] - cz;
  const v1x = tri[3] - cx, v1y = tri[4] - cy, v1z = tri[5] - cz;
  const v2x = tri[6] - cx, v2y = tri[7] - cy, v2z = tri[8] - cz;

  const f0x = v1x - v0x, f0y = v1y - v0y, f0z = v1z - v0z;
  const f1x = v2x - v1x, f1y = v2y - v1y, f1z = v2z - v1z;
  const f2x = v0x - v2x, f2y = v0y - v2y, f2z = v0z - v2z;

  const edgeAxes = [
    0, -f0z, f0y, 0, -f1z, f1y, 0, -f2z, f2y,
    f0z, 0, -f0x, f1z, 0, -f1x, f2z, 0, -f2x,
    -f0y, f0x, 0, -f1y, f1x, 0, -f2y, f2x, 0,
  ];
  if (!satForAxes(edgeAxes, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez)) return false;
  const boxAxes = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (!satForAxes(boxAxes, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez)) return false;
  const triN = [
    f0y * f1z - f0z * f1y,
    f0z * f1x - f0x * f1z,
    f0x * f1y - f0y * f1x,
  ];
  return satForAxes(triN, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ex, ey, ez);
}

function broadcastClearanceRaw(track, options) {
  // The helicopter flies along above the car and looks over every board
  const views = broadcastCameras(track, options).filter((shot) => shot.archetype !== "helicopter").map(({ pos, first, end }) => {
    const spans = [];
    let minX = pos[0], minY = pos[1], minZ = pos[2];
    let maxX = pos[0], maxY = pos[1], maxZ = pos[2];
    for (let i = first; i <= end; i++) {
      const base = 12 * (i % track.S);
      const lx = track.verts[base + 3], ly = track.verts[base + 4] + 0.4, lz = track.verts[base + 5];
      const rx = track.verts[base + 6], ry = track.verts[base + 7] + 0.4, rz = track.verts[base + 8];
      if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly; if (ly > maxY) maxY = ly;
      if (lz < minZ) minZ = lz; if (lz > maxZ) maxZ = lz;
      if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
      if (rz < minZ) minZ = rz; if (rz > maxZ) maxZ = rz;
      spans.push([pos[0], pos[1], pos[2], lx, ly, lz, rx, ry, rz]);
    }
    return { spans, minX, minY, minZ, maxX, maxY, maxZ };
  });
  return (p, width, height) => {
    const radius = width / 2 + 0.2;
    const bMinX = p[0] - radius, bMinY = p[1] - 0.15, bMinZ = p[2] - radius;
    const bMaxX = p[0] + radius, bMaxY = p[1] + height * 2.24 + 0.15, bMaxZ = p[2] + radius;
    for (let vi = 0; vi < views.length; vi++) {
      const view = views[vi];
      if (
        view.maxX < bMinX || view.minX > bMaxX ||
        view.maxY < bMinY || view.minY > bMaxY ||
        view.maxZ < bMinZ || view.minZ > bMaxZ
      ) continue;
      const spans = view.spans;
      for (let si = 0; si < spans.length; si++) {
        if (boxIntersectsTriangle(bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ, spans[si])) {
          return false;
        }
      }
    }
    return true;
  };
}

// ------------------------------------------- Rectangles on the ground
// A venue footprint is a rectangle { cx, cz, rx, rz, hx, hz }: centre, unit direction of its long
// side, half sizes. The other side runs along (-rz, rx), which is a building's fwdOut.
function makeRect(cx, cz, rx, rz, hx, hz, kind, owner) {
  return { cx, cz, rx, rz, hx, hz, rad: Math.hypot(hx, hz), kind, owner };
}

/** Free distance between two rectangles along the best separating axis (negative: they overlap). */
function rectGap(a, b) {
  const dx = b.cx - a.cx, dz = b.cz - a.cz;
  const c = Math.abs(a.rx * b.rx + a.rz * b.rz), s = Math.abs(a.rx * b.rz - a.rz * b.rx);
  return Math.max(
    Math.abs(dx * a.rx + dz * a.rz) - a.hx - b.hx * c - b.hz * s,
    Math.abs(dz * a.rx - dx * a.rz) - a.hz - b.hx * s - b.hz * c,
    Math.abs(dx * b.rx + dz * b.rz) - b.hx - a.hx * c - a.hz * s,
    Math.abs(dz * b.rx - dx * b.rz) - b.hz - a.hx * s - a.hz * c,
  );
}

/** Distance from a point to a rectangle, 0 inside. */
function rectDistance(q, x, z) {
  const dx = x - q.cx, dz = z - q.cz;
  const u = Math.max(0, Math.abs(dx * q.rx + dz * q.rz) - q.hx);
  const v = Math.max(0, Math.abs(dz * q.rx - dx * q.rz) - q.hz);
  return u && v ? Math.hypot(u, v) : u + v;
}

/** Does the line a-b cross the rectangle grown by pad? */
function lineHitsRect(q, ax, az, bx, bz, pad) {
  const dx = bx - ax, dz = bz - az, ox = ax - q.cx, oz = az - q.cz;
  const reach = q.rad + pad, len2 = dx * dx + dz * dz || 1;
  const t = clamp(-(ox * dx + oz * dz) / len2, 0, 1);
  const nx = ox + dx * t, nz = oz + dz * t;
  if (nx * nx + nz * nz > reach * reach) return false;
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 2; k++) {
    const o = k ? oz * q.rx - ox * q.rz : ox * q.rx + oz * q.rz, d = k ? dz * q.rx - dx * q.rz : dx * q.rx + dz * q.rz, h = (k ? q.hz : q.hx) + pad;
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(o) > h) return false;
      continue;
    }
    const a = (-h - o) / d, b = (h - o) / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
    if (t0 > t1) return false;
  }
  return true;
}

/** Is the point inside the triangle [x, z, x, z, x, z], or closer than pad to it? */
function nearTriangle(t, x, z, pad) {
  const turn = (t[2] - t[0]) * (t[5] - t[1]) - (t[3] - t[1]) * (t[4] - t[0]) < 0 ? -1 : 1;
  for (let k = 0; k < 6; k += 2) {
    const ax = t[k], az = t[k + 1], dx = t[(k + 2) % 6] - ax, dz = t[(k + 3) % 6] - az;
    if (((dx * (z - az) - dz * (x - ax)) * turn) / (Math.hypot(dx, dz) || 1) < -pad) return false;
  }
  return true;
}

/** Smooth random heights 0..1 over the land, from whole-number hashes only. */
function landNoise(seed) {
  const node = (ix, iz) => {
    let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ seed;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  return (x, z, size) => {
    const u = x / size, v = z / size, iu = Math.floor(u), iv = Math.floor(v);
    let a = u - iu, b = v - iv;
    a = a * a * (3 - 2 * a);
    b = b * b * (3 - 2 * b);
    const p = node(iu, iv), q = node(iu + 1, iv), r = node(iu, iv + 1), s = node(iu + 1, iv + 1);
    return p + (q - p) * a + (r - p) * b + (p - q - r + s) * a * b;
  };
}

/**
 * A formation is several bodies grown into each other, in its own frame: u along its long axis, w across.
 * from / to = share of its height. ambience.js draws these very bodies and rockBoxes() makes them solid.
 */
function rockBodies(f) {
  const { hx, hz } = f, rand = groveRandom(f.seed), out = [];
  const body = (shape, u, w, halfU, halfW, from, to) => out.push({ shape, u, w, hx: halfU, hz: halfW, from, to, slip: 0, jolt: 0 });
  if (f.kind === "fin") {
    let u = -hx;
    while (u < hx - 3) {
      const len = Math.min(hx - u, 7 + rand() * 13), mid = u + len / 2, off = Math.abs(mid) / hx, ends = 1 - 0.45 * off * off * (0.6 + 0.4 * off);
      body("finger", mid, (rand() - 0.5) * hz * 0.22, len / 2 + 1.5, hz * (0.80 + rand() * 0.2), 0, ends * (0.72 + rand() * 0.32));
      u += len;
    }
  } else if (f.kind === "butte") {
    const lean = rand() < 0.5 ? -1 : 1, slim = 0.50 + rand() * 0.10, main = hx * slim;
    body("talus", 0, 0, hx, hz, 0, 0.36);
    body("cliff", lean * hx * 0.14, 0, main, hz * (slim + 0.06), 0, 1);
    body("cliff", -lean * (hx * 0.86 - main * 0.62), (rand() - 0.5) * hz * 0.3, main * 0.62, hz * 0.40, 0, 0.52 + rand() * 0.24);
    const side = rand() < 0.5 ? -1 : 1;
    if (rand() < 0.6 && hx > 17) body("cliff", lean * hx * 0.40, side * hz * 0.42, hx * (0.24 + rand() * 0.10), hz * 0.34, 0, 0.30 + rand() * 0.16);
  } else if (f.kind === "ledge") {
    body("bench", 0, 0, hx, hz, 0, 0.40);
    body("bench", (rand() - 0.5) * hx * 0.28, (rand() - 0.5) * hz * 0.30, hx * 0.76, hz * (0.64 + rand() * 0.12), 0.2, 0.72);
    body("bench", (rand() - 0.5) * hx * 0.70, (rand() - 0.5) * hz * 0.44, hx * (0.30 + rand() * 0.22), hz * (0.38 + rand() * 0.16), 0.5, 1);
  } else {
    body("whale", -hx * 0.18, (rand() - 0.5) * hz * 0.2, hx * 0.82, hz * 0.88, 0, 1);
    body("whale", hx * 0.46, (rand() - 0.5) * hz * 0.6, hx * 0.54, hz * 0.62, 0, 0.56 + rand() * 0.2);
  }
  for (const b of out) { b.slip = rand() * 900; b.jolt = rand(); }
  return out;
}

/** The outline of one body seen from above: points round it with their outward direction, how far they bulge and where a crack parts the wall. */
export function rockRing(f, body, noise) {
  const { shape, hx, hz, slip } = body, least = Math.min(hx, hz);
  const R = least * (shape === "talus" || shape === "whale" ? 0.98 : 0.5);
  const sx = hx - R, sz = hz - R, arc = (Math.PI / 2) * R, around = 4 * (sx + sz) + 4 * arc;
  const count = clamp(Math.round(around / (f.gap < 130 ? 1.9 : 3.0)), 12, 54), upright = shape === "cliff" || shape === "finger" || shape === "bench";
  const swell = Math.min(6.5, least * 0.62) * (shape === "finger" ? 0.55 : 1), ring = [];
  for (let j = 0; j < count; j++) {
    // Walk the outline: straight sides and round corners
    let d = (j / count) * around, x = sx, z = -sz, nx = 1, nz = 0;
    for (let k = 0; k < 4; k++) {
      const ax = [1, 0, -1, 0][k], az = [0, 1, 0, -1][k], len = 2 * (k % 2 ? sx : sz);
      const x0 = [sx, sx, -sx, -sx][k], z0 = [-sz, sz, sz, -sz][k];
      if (d <= len) { x = x0 - az * d; z = z0 + ax * d; nx = ax; nz = az; break; }
      d -= len;
      if (d <= arc) { const a = d / R; nx = ax * Math.cos(a) - az * Math.sin(a); nz = az * Math.cos(a) + ax * Math.sin(a); x = x0 - az * len; z = z0 + ax * len; break; }
      d -= arc;
    }
    // Broad bays and noses for the whole height, and upright cracks that part the wall into columns.
    // Noses are kept short: the ground beside the rock may carry a road.
    const bay = noise(f.x + (x + nx * R) + slip, f.z + (z + nz * R), 12) - 0.5;
    const c = noise(f.x + (x + nx * R) * 1.6 + slip, f.z + (z + nz * R) * 1.6 - 300, 5.2);
    const crack = upright ? Math.max(0, 1 - Math.abs(c - 0.5) * 7.5) : 0;
    ring.push({ x, z, nx, nz, crack, push: bay * swell * (bay > 0 ? 0.3 : 1) - crack * Math.min(1.5, least * 0.24) });
  }
  return { ring, R, sx, sz, around, least };
}

// How much of its half width a body has lost at the height of a car
const ROCK_TOE = Object.freeze({ cliff: 0.02, finger: 0.03, talus: 0.05, bench: 0.02, whale: 0.05 });
/** Boxes side by side along a formation that together fill what is drawn of it at the height of a car: [u, w, half u, half w]. */
function rockBoxes(f, noise) {
  const edges = [];
  let u0 = Infinity, u1 = -Infinity;
  for (const b of f.bodies) {
    if (b.from > 0) continue;
    const { ring, R, sx, sz } = rockRing(f, b, noise), keep = 1 - ROCK_TOE[b.shape], end = sx > 0 ? 1 - ((1 - keep) * R) / b.hx : 1, side = sz > 0 ? keep : 1;
    const pts = ring.map((o) => {
      const lat = keep * (R + o.push);
      return [b.u + o.x * end + o.nx * lat, b.w + o.z * side + o.nz * lat];
    });
    pts.forEach((p, j) => {
      const q = pts[(j + 1) % pts.length];
      if (p[0] < u0) u0 = p[0];
      if (p[0] > u1) u1 = p[0];
      if (p[0] !== q[0]) edges.push(p[0], p[1], q[0], q[1]);
    });
  }
  const n = Math.max(3, Math.ceil((u1 - u0) / 2.4)), wide = (u1 - u0) / n, lo = [], hi = [];
  for (let c = 0; c < n; c++) {
    const u = u0 + (c + 0.5) * wide;
    let a = Infinity, b = -Infinity;
    for (let e = 0; e < edges.length; e += 4) {
      const p = edges[e], q = edges[e + 2];
      if ((p - u) * (q - u) > 0) continue;
      const w = edges[e + 1] + ((edges[e + 3] - edges[e + 1]) * (u - p)) / (q - p);
      if (w < a) a = w;
      if (w > b) b = w;
    }
    lo.push(a);
    hi.push(b);
  }
  // Notches too narrow for a car are filled
  const near = (list, c, pick) => pick(list[Math.max(0, c - 1)], list[c]);
  const top = hi.map((_, c) => Math.min(near(hi, c, Math.max), near(hi, Math.min(n - 1, c + 1), Math.max)));
  const low = lo.map((_, c) => Math.max(near(lo, c, Math.min), near(lo, Math.min(n - 1, c + 1), Math.min)));
  const out = [];
  for (let c = 0; c < n;) {
    let a0 = low[c], a1 = low[c], b0 = top[c], b1 = top[c], e = c + 1;
    for (; e < n; e++) {
      const p = Math.min(a0, low[e]), q = Math.max(a1, low[e]), r = Math.min(b0, top[e]), s = Math.max(b1, top[e]);
      if (q - p > 1.2 || s - r > 1.2) break;
      a0 = p; a1 = q; b0 = r; b1 = s;
    }
    const a = (a0 + a1) / 2, b = (b0 + b1) / 2;
    if (b - a > 0.3) out.push([u0 + ((c + e) / 2) * wide, (a + b) / 2, ((e - c) / 2) * wide, (b - a) / 2]);
    c = e;
  }
  return out;
}

/** How fast a racing car can be at every station, m/s: grip in the bend, braking before it, power behind it. */
export function roadSpeeds(track, kappa = smoothedCurvatureRaw(track)) {
  const n = track.S, step = new Float64Array(n), v = Float64Array.from(kappa, (k) => (Math.abs(k) > 0.0085 ? Math.sqrt(16 / (Math.abs(k) - 0.0066)) : 92));
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n], dx = b[0] - a[0], dz = b[2] - a[2];
    step[i] = Math.sqrt(dx * dx + dz * dz);
    if (v[i] > 92) v[i] = 92;
  }
  for (let k = 2 * n - 1; k >= 0; k--) { const i = k % n, j = (i + 1) % n; v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 76 * step[i])); }
  for (let k = 0; k < 2 * n; k++) { const i = k % n, j = (i + 1) % n; v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * Math.max(1, 13 - 0.0014 * v[i] * v[i]) * step[i])); }
  return v;
}
/** Metres beside the road that a car needs to slow down when it leaves it at v m/s: no bare rock may stand in them. */
export const runOffRoom = (v) => Math.min(46, Math.max(9, 9 + 0.5 * (v - 18)));

/**
 * How far out from the middle of the road the first barrier stands, at every station: wall[0] on the side of the road's own
 * side vector, wall[1] on the other. barriers = [[ax, az, bx, bz]] on the ground, FAR where none stands.
 */
export function barrierReach(track, barriers, FAR = 1e9) {
  const n = track.S, cx = Float64Array.from({ length: n }, (_, i) => track.center[i][0]), cz = Float64Array.from({ length: n }, (_, i) => track.center[i][2]), road = pointBuckets(cx, cz, 12);
  const dir = Float64Array.from({ length: n * 2 }, (_, k) => { const s = track.tangent[k >> 1], l = Math.sqrt(s[0] * s[0] + s[2] * s[2]) || 1; return (k & 1 ? s[2] : s[0]) / l; });
  const wall = [new Float64Array(n).fill(FAR), new Float64Array(n).fill(FAR)];
  for (const [ax, az, bx, bz] of barriers) {
    const l = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az)), m = Math.max(1, Math.ceil(l / 2.4));
    for (let q = 0; q <= m; q++) {
      const x = ax + ((bx - ax) * q) / m, z = az + ((bz - az) * q) / m;
      road(x, z, 26, (i) => {
        const dx = x - cx[i], dz = z - cz[i], u = dx * dir[i * 2] + dz * dir[i * 2 + 1], w = dz * dir[i * 2] - dx * dir[i * 2 + 1], s = w > 0 ? 1 : 0;
        if (Math.abs(u) < 2 && Math.abs(w) < wall[s][i]) wall[s][i] = Math.abs(w);
      });
    }
  }
  return { wall, road, cx, cz, dir };
}

/**
 * Rocks that a car could slide into: on the road's side of a rail or tyre wall, or with none in front and nearer than the speed there allows.
 * rocks = [{ p, sx, sz }], barriers = [[ax, az, bx, bz]] on the ground. behind: the part of that room which must be free behind
 * a barrier too, for a car that goes over it. Returns the ones that may not stay.
 */
export function rocksInTheWay(track, rocks, barriers, speeds = roadSpeeds(track), behind = 0) {
  const n = track.S, out = new Set(), REACH = 48, ahead = 24, FAR = 1e9;
  if (!rocks.length) return out;
  const { wall, road, cx, cz, dir } = barrierReach(track, barriers, FAR);
  for (const b of rocks) {
    const x = b.p[0], z = b.p[2], r = Math.max(b.sx, b.sz) * 0.84;
    if (road(x, z, REACH + r + 14, (i) => {
      const dx = x - cx[i], dz = z - cz[i], u = dx * dir[i * 2] + dz * dir[i * 2 + 1], w = dz * dir[i * 2] - dx * dir[i * 2 + 1], s = w > 0 ? 1 : 0, off = Math.abs(w) - r, gap = off - track.width[i] * 0.5;
      if (Math.abs(u) > 2.5 + 0.08 * Math.abs(w) || gap > 46) return false; // outside a bend the stations fan out
      if (wall[s][i] < FAR && wall[s][i] > off) return true; // on the road's side of the rail, however slow the place
      // The car left the road further back, and faster: as far back as it takes to drift out here
      const from = Math.max(6, Math.min(36, Math.ceil(gap)));
      let v = 0, open = 0;
      for (let k = -from; k <= ahead / 6; k++) {
        const j = (((i + k) % n) + n) % n;
        if (speeds[j] > v) v = speeds[j];
        if (wall[s][j] > off - 1) open++;
      }
      return gap < runOffRoom(v) * (open > 2 ? 1 : behind); // a joint between two rails is no way through
    })) out.add(b);
  }
  return out;
}

/** Points sorted into square buckets, so "what is within r of here" looks only around the point. */
function pointBuckets(xs, zs, cell) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const count = xs.length;
  for (let k = 0; k < count; k++) {
    if (xs[k] < x0) x0 = xs[k];
    if (xs[k] > x1) x1 = xs[k];
    if (zs[k] < z0) z0 = zs[k];
    if (zs[k] > z1) z1 = zs[k];
  }
  const nx = count ? Math.floor((x1 - x0) / cell) + 1 : 0, nz = count ? Math.floor((z1 - z0) / cell) + 1 : 0;
  const start = new Int32Array(nx * nz + 1), item = new Int32Array(count), at = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    at[k] = Math.floor((zs[k] - z0) / cell) * nx + Math.floor((xs[k] - x0) / cell);
    start[at[k] + 1]++;
  }
  for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c];
  const fill = start.slice();
  for (let k = 0; k < count; k++) item[fill[at[k]]++] = k;
  /** Calls visit(k) for every point that can be within r (and some that are not); stops at true. */
  const near = (x, z, r, visit) => {
    const cx0 = Math.max(0, Math.floor((x - r - x0) / cell)), cx1 = Math.min(nx - 1, Math.floor((x + r - x0) / cell));
    const cz0 = Math.max(0, Math.floor((z - r - z0) / cell)), cz1 = Math.min(nz - 1, Math.floor((z + r - z0) / cell));
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let j = start[cz * nx + cx0], end = start[cz * nx + cx1 + 1]; cx0 <= cx1 && j < end; j++) {
        if (visit(item[j])) return true;
      }
    }
    return false;
  };
  return near;
}

export const MESH_BASE_Y = 1.08;
export const MESH_FULL_H = 2.24;
const MESH_RISE = 9.6;

export function perimeterSubdivisions(a, b) {
  return Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 1.5));
}

export function perimeterMeshHeight(room) {
  if (room <= 0.05) return 0;
  if (room >= MESH_RISE) return MESH_FULL_H;
  const t = room / MESH_RISE;
  return MESH_FULL_H * (t * t * (3 - 2 * t));
}

// Level the string of posts over small bumps. Keep the end posts fixed where the rail dives into the ground.
// Rendering and collision use the same levels, including on banks and at transitions to bare Armco.
function perimeterRailLevels(run, at) {
  const y = run.map(([a]) => a[1]);
  y.push(run[run.length - 1][1][1]);
  const reach = 11;
  return y.map((v, i) => {
    let sum = 0, all = 0;
    for (let d = -1; d <= 1; d += 2) {
      for (let j = d < 0 ? i : i + 1; j >= 0 && j < y.length && Math.abs(at[j] - at[i]) < reach; j += d) {
        const f = Math.abs(at[j] - at[i]) / reach, w = (1 - f * f) ** 2;
        sum += y[j] * w;
        all += w;
      }
    }
    const end = Math.min(1, Math.min(at[i], at[y.length - 1] - at[i]) / 8);
    return v + Math.max(-0.05, Math.min(0.17, sum / all - v)) * end;
  });
}

// Cover the steel and its catch mesh with a single contact surface. Stacking another set of
// barriers on the old rail doubles impacts at the seam and consumes the scenery budget.
// Bound both the chord error on bends and the height step over banks and mesh cut-outs.
function addPerimeterBarriers(layout, add) {
  for (let ri = 0; ri < layout.runs.length; ri++) {
    const run = layout.runs[ri], room = layout.meshRoom[ri], levels = layout.railLevels[ri];
    let start = null, end = null, bottom, minTop, top, bare;
    let shiftX = 0, shiftZ = 0;
    const joints = [];
    const flush = () => {
      if (!end) return;
      const dx = end.x - start.x, dz = end.z - start.z;
      add({
        kind: COLLIDER_KIND.ARMCO_RAIL, material: COLLIDER_MAT.STEEL,
        pos: [(start.x + end.x) * 0.5 + shiftX, (bottom + top) * 0.5, (start.z + end.z) * 0.5 + shiftZ],
        yaw: Math.atan2(-dz, dx),
        half: [Math.hypot(dx, dz) * 0.5 + 0.08, (top - bottom) * 0.5, 0.20],
        deformMax: 0.80,
      });
      shiftX = shiftZ = 0;
      joints.length = 0;
      start = end;
      end = null;
    };
    const append = (p) => {
      if (!start) { start = p; return; }
      if (end) {
        const dx = p.x - start.x, dz = p.z - start.z, length = Math.hypot(dx, dz);
        // Centre the chord across the bend. All intervening posts must lie inside the
        // lateral thickness with room for the top rail and wire on the road side.
        let lo = 0, hi = 0;
        for (const q of joints) {
          const offset = dx * (q.z - start.z) - dz * (q.x - start.x);
          lo = Math.min(lo, offset);
          hi = Math.max(hi, offset);
        }
        const lowPost = bare || p.bare;
        if (length > 36 || hi - lo > 0.28 * length ||
            Math.max(top, p.top) - Math.min(minTop, p.top) > (lowPost ? 0.16 : 0.52)) {
          flush();
        } else if (length > 0) {
          const scale = (lo + hi) / (2 * length * length);
          shiftX = -dz * scale;
          shiftZ = dx * scale;
        }
      }
      bare = (end ? bare : start.bare) || p.bare;
      bottom = Math.min(end ? bottom : start.y, p.y);
      minTop = Math.min(end ? minTop : start.top, p.top);
      top = Math.max(end ? top : start.top, p.top);
      joints.push(p);
      end = p;
    };
    for (let k = 0; k < run.length; k++) {
      const [a, b] = run[k];
      const steps = perimeterSubdivisions(a, b);
      for (let j = k ? 1 : 0; j <= steps; j++) {
        const t = j / steps;
        const y = levels[k] + t * (levels[k + 1] - levels[k]);
        const h = perimeterMeshHeight(room[k] + t * (room[k + 1] - room[k]));
        append({
          x: a[0] + t * (b[0] - a[0]), z: a[2] + t * (b[2] - a[2]),
          y: Math.min(y, a[1] + t * (b[1] - a[1])), top: y + Math.max(1.24, MESH_BASE_Y + h), bare: h <= 0.16,
        });
      }
    }
    flush();
  }
}

/**
 * low(x, z): true where the armco keeps no mesh on top, so people behind it can look over it.
 * clear(x, z): false where something already stands. The sloping end of a rail is shortened to stop before it.
 */
export function computePerimeterFencingLayout(spans, groundHit = null, low = null, clear = null) {
  if (!spans.length) {
    return { runs: [], meshRoom: [], railLevels: [], railSpans: [], taperBays: [], terminals: [], fullCount: 0, postCount: 0 };
  }
  const runs = [];
  let curRun = [];
  for (let idx = 0; idx < spans.length; idx++) {
    const sp = spans[idx];
    if (curRun.length && curRun[curRun.length - 1][1] !== sp[0]) {
      runs.push(curRun);
      curRun = [];
    }
    curRun.push(sp);
  }
  if (curRun.length) runs.push(curRun);
  // A few metres of rail on their own protect nothing: the leftover of a run that something else interrupts
  for (let r = runs.length - 1; r >= 0; r--) {
    const metres = runs[r].reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[2] - a[2]), 0);
    if (metres < MIN_RAIL_M) runs.splice(r, 1);
  }

  const railLevels = [];
  const posts = [];
  const railSpans = [];
  const taperBays = [];
  const rawTerminals = [];
  const fullFlags = [];
  const meshRoom = [];
  let fullCount = 0;

  for (const run of runs) {
    const m = run.length;
    const cumLen = new Float32Array(m + 1);
    for (let k = 0; k < m; k++) {
      const a = run[k][0], b = run[k][1];
      cumLen[k + 1] = cumLen[k] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const totalLen = cumLen[m];
    // Metres along the run from each post to the nearest place without mesh: an end or a view.
    const room = new Float32Array(m + 1);
    for (let k = 0; k <= m; k++) {
      const p = k < m ? run[k][0] : run[m - 1][1];
      room[k] = low && low(p[0], p[2]) ? 0 : Math.min(cumLen[k], totalLen - cumLen[k]);
    }
    for (let k = 1; k <= m; k++) room[k] = Math.min(room[k], room[k - 1] + cumLen[k] - cumLen[k - 1]);
    for (let k = m - 1; k >= 0; k--) room[k] = Math.min(room[k], room[k + 1] + cumLen[k + 1] - cumLen[k]);
    meshRoom.push(room);
    railLevels.push(perimeterRailLevels(run, cumLen));
    for (let k = 0; k < m; k++) {
      const [a, b] = run[k];
      const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
      // edge x up (0,1,0) = (-ez, 0, ex)
      let nx = -ez, nz = ex;
      const nLen = Math.hypot(nx, nz) || 1;
      nx /= nLen; nz /= nLen;
      const normal = [nx, 0, nz];
      railSpans.push([a, b]);

      const hA = perimeterMeshHeight(room[k]);
      const hB = perimeterMeshHeight(room[k + 1]);
      posts.push({ pt: a, extraH: hA });
      if (k === m - 1) posts.push({ pt: b, extraH: hB });

      const isFull = hA >= MESH_FULL_H - 0.01 && hB >= MESH_FULL_H - 0.01;
      fullFlags.push(isFull);
      if (isFull) fullCount++;
      else if (hA > 0.01 || hB > 0.01) {
        taperBays.push({ a, b, hA, hB, normal });
      }
      if (k === 0) {
        const dx = a[0] - b[0], dz = a[2] - b[2];
        const dLen = Math.hypot(dx, dz) || 1;
        rawTerminals.push({ anchor: a, dir: [dx / dLen, 0, dz / dLen] });
      }
      if (k === m - 1) {
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const dLen = Math.hypot(dx, dz) || 1;
        rawTerminals.push({ anchor: b, dir: [dx / dLen, 0, dz / dLen] });
      }
    }
  }

  const terminals = [];
  if (rawTerminals.length) {
    const termH = 0.44, termW = 0.105, tipHScale = 0.46;
    for (const { anchor, dir } of rawTerminals) {
      let termLen = 0;
      while (termLen < 3.2 && (!clear || clear(anchor[0] + dir[0] * (termLen + 0.4), anchor[2] + dir[2] * (termLen + 0.4)))) termLen += 0.4;
      termLen = Math.max(0.4, termLen);
      const anchorCenter = [anchor[0], anchor[1] + 0.60, anchor[2]];
      const tipX = anchor[0] + dir[0] * termLen;
      const tipZ = anchor[2] + dir[2] * termLen;
      let minTipTerrY = Infinity;
      if (groundHit) {
        const nx = -dir[2] * termW * 0.65;
        const nz = dir[0] * termW * 0.65;
        for (const sOff of [0, -1, 1]) {
          const h = groundHit(tipX + nx * sOff, tipZ + nz * sOff);
          if (h && h.point.y < minTipTerrY) minTipTerrY = h.point.y;
        }
      }
      const tipY = Math.min(
        anchorCenter[1] - 0.72,
        minTipTerrY < Infinity ? minTipTerrY - termH * tipHScale - 0.12 : anchorCenter[1] - 0.72,
      );
      const drop = anchorCenter[1] - tipY;
      const mid = [
        anchor[0] + dir[0] * (termLen * 0.52),
        anchorCenter[1] - drop * 0.36,
        anchor[2] + dir[2] * (termLen * 0.52),
      ];
      const tip = [tipX, tipY, tipZ];
      terminals.push({ anchor: anchorCenter, mid, tip, dir, len: termLen, h: termH, w: termW });
    }
  }

  return { runs, meshRoom, railLevels, posts, railSpans, fullFlags, fullCount, taperBays, terminals, postCount: posts.length };
}

export function computeGuardrailLayout(props, groundHit = null) {
  const sections = props.map(({ pos, yaw, half }) => {
    const alongZ = half[2] > half[0];
    const angle = yaw - (alongZ ? Math.PI / 2 : 0);
    const dir = [Math.cos(angle), 0, -Math.sin(angle)];
    const length = Math.max(half[0], half[2]);
    const p = [pos[0], pos[1], pos[2]];
    return {
      p,
      dir,
      angle,
      h: half[1],
      w: Math.min(half[0], half[2]),
      a: [p[0] - dir[0] * length, p[1], p[2] - dir[2] * length],
      b: [p[0] + dir[0] * length, p[1], p[2] + dir[2] * length],
    };
  });
  const connected = (a, b) =>
    a && b &&
    (a.dir[0] * b.dir[0] + a.dir[2] * b.dir[2]) > 0.94 &&
    Math.hypot(a.b[0] - b.a[0], a.b[2] - b.a[2]) < 0.45 &&
    Math.abs(a.b[1] - b.a[1]) < 0.8;

  const terminalPts = (anchor, section, dirSign) => {
    const termLen = 2.2;
    const tipX = anchor[0] + section.dir[0] * dirSign * termLen;
    const tipZ = anchor[2] + section.dir[2] * dirSign * termLen;
    const tipHit = groundHit ? groundHit(tipX, tipZ) : null;
    let minTipTerrY = tipHit ? tipHit.point.y : Infinity;
    if (groundHit && tipHit) {
      const nx = -section.dir[2] * section.w * 0.65;
      const nz = section.dir[0] * section.w * 0.65;
      const hL = groundHit(tipX + nx, tipZ + nz);
      const hR = groundHit(tipX - nx, tipZ - nz);
      if (hL && hL.point.y < minTipTerrY) minTipTerrY = hL.point.y;
      if (hR && hR.point.y < minTipTerrY) minTipTerrY = hR.point.y;
    }
    const tipY = Math.min(
      anchor[1] - 0.68,
      minTipTerrY < Infinity ? minTipTerrY - section.h * 0.55 - 0.08 : anchor[1] - 0.68,
    );
    const drop = anchor[1] - tipY;
    const mid = [
      anchor[0] + section.dir[0] * dirSign * (termLen * 0.5),
      anchor[1] - drop * 0.32,
      anchor[2] + section.dir[2] * dirSign * (termLen * 0.5),
    ];
    return { mid, tip: [tipX, tipY, tipZ] };
  };

  const smoothDirs = sections.map((section, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const hasPrev = connected(prev, section);
    const hasNext = connected(section, next);
    let dx = 0, dz = 0;
    if (hasPrev && hasNext) {
      dx = next.p[0] - prev.p[0];
      dz = next.p[2] - prev.p[2];
    } else if (hasNext) {
      const vx = next.p[0] - section.p[0], vz = next.p[2] - section.p[2];
      const vLen = Math.hypot(vx, vz) || 1;
      dx = vx / vLen + section.dir[0];
      dz = vz / vLen + section.dir[2];
    } else if (hasPrev) {
      const vx = section.p[0] - prev.p[0], vz = section.p[2] - prev.p[2];
      const vLen = Math.hypot(vx, vz) || 1;
      dx = vx / vLen + section.dir[0];
      dz = vz / vLen + section.dir[2];
    } else {
      return [section.dir[0], 0, section.dir[2]];
    }
    const lenSq = dx * dx + dz * dz;
    if (lenSq > 1e-6) {
      const inv = 1 / Math.sqrt(lenSq);
      return [dx * inv, 0, dz * inv];
    }
    return [section.dir[0], 0, section.dir[2]];
  });

  const terminals = [];
  sections.forEach((section, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const hasPrev = connected(prev, section);
    const hasNext = connected(section, next);
    section.hasPrev = hasPrev;
    section.hasNext = hasNext;
    const { p, a, b } = section;
    if (!hasPrev) {
      if (hasNext) {
        const dPA = Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
        const dPN = Math.hypot(p[0] - next.p[0], p[1] - next.p[1], p[2] - next.p[2]);
        a[1] += ((p[1] - next.p[1]) * dPA) / dPN;
      }
      const { mid, tip } = terminalPts(a, section, -1);
      const term = {
        anchor: [a[0], a[1], a[2]],
        mid,
        tip,
        dir: [-section.dir[0], 0, -section.dir[2]],
        w: section.w,
        h: section.h,
        len: 2.2,
      };
      section.startTerm = term;
      terminals.push(term);
    }
    if (!hasNext) {
      if (hasPrev) {
        const dPB = Math.hypot(p[0] - b[0], p[1] - b[1], p[2] - b[2]);
        const dPP = Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1], p[2] - prev.p[2]);
        b[1] += ((p[1] - prev.p[1]) * dPB) / dPP;
      }
      const { mid, tip } = terminalPts(b, section, 1);
      const term = {
        anchor: [b[0], b[1], b[2]],
        mid,
        tip,
        dir: [section.dir[0], 0, section.dir[2]],
        w: section.w,
        h: section.h,
        len: 2.2,
      };
      section.endTerm = term;
      terminals.push(term);
    }
  });

  return { sections, smoothDirs, terminals };
}

/** Build the complete deterministic world layout & 48-byte-compatible collider list from a TRK1 track or bytes. */
export function buildWorldLayout(trackOrBytes, hash = null) {
  return planWorld(trackOrBytes, hash, 0);
}

/**
 * Offline design survey only. Site the main stand opposite the requested
 * pits (+1 left, -1 right), then run all the usual placement and fallback
 * checks. Optional entry and exit names replace only the profile bits.
 * Check the fitted side and profiles before counting a candidate.
 * Never use a preview for a lap, replay or room with this track's identity.
 */
export function previewPitSide(trackOrBytes, sideOut, profiles) {
  if (sideOut !== 1 && sideOut !== -1) throw new RangeError("Expected pit side +1 or -1");
  if (profiles === undefined) return planWorld(trackOrBytes, null, -sideOut);
  const entry = PIT_APPROACHES.findIndex(p => p.name === profiles?.entry);
  const exit = PIT_APPROACHES.findIndex(p => p.name === profiles?.exit);
  if (entry < 0 || exit < 0) throw new RangeError("Expected named pit entry and exit profiles");
  const world = planWorld(trackOrBytes, null, -sideOut, entry | (exit << 2));
  if (world) world.pitPreview = { entry: PIT_APPROACHES[entry].name, exit: PIT_APPROACHES[exit].name };
  return world;
}

function planWorld(trackOrBytes, hash, standFirst, previewVariants) {
  const track = (
    trackOrBytes instanceof ArrayBuffer || ArrayBuffer.isView(trackOrBytes)
  ) ? parseTrackBytes(trackOrBytes) : trackOrBytes;

  if (!track || !track.S || track.S < 8 || !track.center || !track.verts || !track.tris) {
    return null;
  }

  // The main stand goes to the left and the pits to the right, unless a circuit drawn by hand asks for it the other way round.
  standFirst ||= track.ext?.pits === 1 ? -1 : 1;
  const n = track.S;
  const props = track.props && track.props.length ? track.props : null;

  const CK_TIRE = COLLIDER_KIND.TIRE_STACK;
  const CK_ARMCO = COLLIDER_KIND.ARMCO_RAIL;
  const CK_CONCRETE = COLLIDER_KIND.CONCRETE_WALL;
  const CK_TREE = COLLIDER_KIND.TREE_TRUNK;
  const CK_BOULDER = COLLIDER_KIND.BOULDER;

  const CM_RUBBER = COLLIDER_MAT.RUBBER;
  const CM_STEEL = COLLIDER_MAT.STEEL;
  const CM_CONCRETE = COLLIDER_MAT.CONCRETE;
  const CM_WOOD = COLLIDER_MAT.WOOD;
  const CM_ROCK = COLLIDER_MAT.ROCK;

  const worldColliders = [];
  const addWorldCollider = ({ kind, material, pos, yaw = 0, half, mass = 0, breakSpeed = 0, deformMax = 0, tag = null, owner = null, item = -1 }) => {
    if (worldColliders.length >= MAX_WORLD_COLLIDERS) return 0;
    const px = Number(pos[0]), py = Number(pos[1]), pz = Number(pos[2]);
    const hx = Math.max(0.05, Math.abs(Number(half[0])));
    const hy = Math.max(0.05, Math.abs(Number(half[1])));
    const hz = Math.max(0.05, Math.abs(Number(half[2])));
    const yw = Number.isFinite(yaw) ? yaw : 0;
    if (
      !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) ||
      !Number.isFinite(hx) || !Number.isFinite(hy) || !Number.isFinite(hz)
    ) {
      return 0;
    }
    const id = worldColliders.length + 1;
    const wc = {
      id,
      kind,
      material,
      pos: [px, py, pz],
      yaw: yw,
      half: [hx, hy, hz],
      mass,
      breakSpeed,
      deformMax,
    };
    // For the browser only: what this is and whose it is. Never packed for the kernel.
    if (tag) wc.tag = tag;
    if (owner) wc.owner = owner;
    if (item >= 0) wc.item = item;
    worldColliders.push(wc);
    return id;
  };

  const circuit = hash ?? (track.bytes ? fnv1a64(track.bytes) : 0n);
  const club = circuit === 0x1af3d34e95b4c727n;
  const ridge = circuit === 0xa536a86bb2ea2e20n;
  const biome = inferCircuitBiome(track, circuit);
  let seed = (Number(circuit & 0xffffffffn) >>> 0) || 1;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

  const norm3 = (x, y, z) => {
    const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    return [x * inv, y * inv, z * inv];
  };

  const frame = (i) => {
    const c = track.center[i];
    const u0 = track.up[i], t0 = track.tangent[i];
    const [ux, uy, uz] = norm3(u0[0], u0[1], u0[2]);
    const [tx, ty, tz] = norm3(t0[0], t0[1], t0[2]);
    const [sx, sy, sz] = norm3(uy * tz - uz * ty, uz * tx - ux * tz, ux * ty - uy * tx);
    return {
      c: [c[0], c[1], c[2]],
      u: [ux, uy, uz],
      t: [tx, ty, tz],
      side: [sx, sy, sz],
    };
  };

  const insideSign = (i) => {
    const f = frame(i);
    const t2 = track.tangent[(i + 1) % n];
    const dx = t2[0] - f.t[0], dy = t2[1] - f.t[1], dz = t2[2] - f.t[2];
    return Math.sign(dx * f.side[0] + dy * f.side[1] + dz * f.side[2]) || 1;
  };

  const buildingBasis = (th, sh, out) => {
    const fx = sh[0] * out, fy = sh[1] * out, fz = sh[2] * out;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    const fwdOut = [fx / fLen, fy / fLen, fz / fLen];
    // upY (0,1,0) x fwdOut = (fwdOut.z, 0, -fwdOut.x)
    const rx = fwdOut[2], rz = -fwdOut[0];
    const rLen = Math.hypot(rx, rz) || 1;
    const rightAlong = [rx / rLen, 0, rz / rLen];
    return { rightAlong, fwdOut };
  };

  const localToWorldBasis = (rightAlong, fwdOut, base, lx, ly, lz) => [
    base[0] + rightAlong[0] * lx + fwdOut[0] * lz,
    base[1] + ly,
    base[2] + rightAlong[2] * lx + fwdOut[2] * lz,
  ];

  let minY = Infinity, maxCY = -Infinity, cx = 0, cz = 0, maxR = 0;
  for (let i = 0; i < n; i++) {
    const c = track.center[i];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxCY) maxCY = c[1];
    cx += c[0] / n;
    cz += c[2] / n;
  }
  for (let i = 0; i < n; i++) {
    const c = track.center[i];
    maxR = Math.max(maxR, Math.hypot(c[0] - cx, c[2] - cz));
  }
  const groundY = minY - 1.35;

  const trackHalfN = Math.ceil(n / 2);
  const trackFlatX = new Float32Array(trackHalfN);
  const trackFlatZ = new Float32Array(trackHalfN);
  const trackFlatHW = new Float32Array(trackHalfN);
  for (let k = 0; k < trackHalfN; k++) {
    const i = k * 2;
    const c = track.center[i];
    trackFlatX[k] = c[0];
    trackFlatZ[k] = c[2];
    trackFlatHW[k] = track.width[i] * 0.5;
  }
  const distToTrackXZ = (px, pz) => {
    let bestD2 = Infinity;
    for (let k = 0; k < trackHalfN; k += 2) {
      const dx = px - trackFlatX[k], dz = pz - trackFlatZ[k];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) bestD2 = d2;
    }
    return Math.sqrt(bestD2);
  };

  // Fixed per-biome inner edge of the land beyond the circuit,
  // so Moab canyon benches/mesas never drift between headless referee and browser.
  const gisRInOffset = biome === "moab" || club ? 155 : 165;
  const moabFoothillStart = maxR + Math.max(36, gisRInOffset - 90);
  const moabFoothillEnd = maxR + gisRInOffset + 45;
  const terrain = terrainVertexCount(track) ? track.ext.terrain : null;
  /** 1 on the circuit's own land and a little way past its edge, then fading to 0: the valley floor never comes up through it. */
  const terrainCover = (wx, wz) => (
    terrain ? 1 - smoothstep01(terrain.r1 + 25, terrain.r1 + 95, Math.hypot(wx - cx, wz - cz)) : 0
  );
  const moabValleySample = (wx, wz) => {
    const dTrack = distToTrackXZ(wx, wz);
    const corridorFade = smoothstep01(16, 46, dTrack) * (1 - terrainCover(wx, wz));
    if (corridorFade <= 0.0001) {
      return { yOff: 0, washMask: 1, corridorFade: 0, terraced: 0, foothillT: 0, dTrack };
    }
    const rFromC = Math.hypot(wx - cx, wz - cz);
    const outerTaper = 1 - smoothstep01(moabFoothillEnd + 95, moabFoothillEnd + 215, rFromC);
    const foothillT = smoothstep01(moabFoothillStart, moabFoothillEnd, rFromC) * outerTaper;
    const nx = wx * 0.0068, nz = wz * 0.0068;
    const arroyo = Math.abs(Math.sin(nx * 1.45 + Math.cos(nz * 1.15) * 1.65 + 0.4));
    const washMask = smoothstep01(0.14, 0.58, arroyo);
    const swell1 = 0.5 + 0.5 * Math.sin(nx * 2.1 - nz * 1.3 + 0.8) * Math.cos(nz * 1.7 + nx * 0.9);
    const swell2 = 0.5 + 0.5 * Math.sin(wx * 0.017 + wz * 0.013 + 1.4) * Math.cos(wx * 0.011 - wz * 0.019);
    const floorRipple = 0.16 + 0.34 * swell2 + 0.18 * (0.5 + 0.5 * Math.sin(wx * 0.041 - wz * 0.037 + 0.6));
    const rawH = (swell1 * 5.8 + swell2 * 2.6) * (washMask * (1 - foothillT * 0.45) + foothillT * 0.45);
    const stepSize = 2.15;
    const st = rawH / stepSize;
    const stFloor = Math.floor(st);
    const terraced = (stFloor + smoothstep01(0.28, 0.72, st - stFloor)) * stepSize;
    const foothillRise = foothillT * (2.4 + swell1 * 4.8 + swell2 * 2.4);
    const yOff = ((terraced + floorRipple) * outerTaper + foothillRise) * corridorFade;
    return { yOff, washMask, corridorFade, terraced, foothillT, dTrack };
  };
  const moabValleySurfaceY = (wx, wz) => groundY - 0.02 + moabValleySample(wx, wz).yOff;

  // Match ambience.js's 8 landscapeSeed RNG draws so tree PRNG sequence stays clean
  const landscapeSeeds = Array.from({ length: 8 }, () => Math.floor(rand() * 4294967296));
  const baseSeed = seed;

  const { groundHit, sampleGroundHeight } = (() => {
    const verts = track.verts, tris = track.tris;
    const hasMesh = Boolean(verts && verts.length >= 9 && tris && tris.length >= 3);
    if (!hasMesh) {
      return {
        groundHit: () => null,
        sampleGroundHeight: (x, z) => (
          biome === "moab" && Number.isFinite(x) && Number.isFinite(z) ? moabValleySurfaceY(x, z) : groundY
        ),
      };
    }
    const triCount = tris.length / 3;
    const vcount = verts.length / 3;
    const hasApron = vcount >= n * 12 + 4;
    const physKerbStart = hasApron ? n * 12 : n * 4;
    const physKerbEnd = hasApron ? vcount - 4 - terrainVertexCount(track) : vcount;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < verts.length; i += 3) {
      const vx = verts[i], vz = verts[i + 2];
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    const GRID = 192;
    const invSpanX = GRID / Math.max(1e-3, maxX - minX);
    const invSpanZ = GRID / Math.max(1e-3, maxZ - minZ);
    // Which triangles touch each cell, as one flat list with a start offset per cell.
    const cellStart = new Int32Array(GRID * GRID + 1);
    let cellTris = null;
    const cellOf = (v, lo, inv) => Math.max(0, Math.min(GRID - 1, Math.floor((v - lo) * inv)));
    for (let pass = 0; pass < 2; pass++) {
      for (let t = 0; t < triCount; t++) {
        const v0 = tris[t * 3], v1 = tris[t * 3 + 1], v2 = tris[t * 3 + 2];
        if (
          (v0 >= physKerbStart && v0 < physKerbEnd) ||
          (v1 >= physKerbStart && v1 < physKerbEnd) ||
          (v2 >= physKerbStart && v2 < physKerbEnd)
        ) continue;
        const ax = verts[v0 * 3], az = verts[v0 * 3 + 2];
        const bx = verts[v1 * 3], bz = verts[v1 * 3 + 2];
        const cx2 = verts[v2 * 3], cz2 = verts[v2 * 3 + 2];
        const x0 = cellOf(Math.min(ax, bx, cx2), minX, invSpanX), x1 = cellOf(Math.max(ax, bx, cx2), minX, invSpanX);
        const z0 = cellOf(Math.min(az, bz, cz2), minZ, invSpanZ), z1 = cellOf(Math.max(az, bz, cz2), minZ, invSpanZ);
        for (let gz = z0; gz <= z1; gz++) {
          for (let gx = x0; gx <= x1; gx++) {
            const cell = gz * GRID + gx;
            if (pass) cellTris[--cellStart[cell + 1]] = t;
            else cellStart[cell + 1]++;
          }
        }
      }
      if (!pass) {
        for (let c = 0; c < GRID * GRID; c++) cellStart[c + 1] += cellStart[c];
        cellTris = new Int32Array(cellStart[GRID * GRID]);
      }
    }
    // The second pass walked every end back to its start: shift so cell c is [start[c], start[c + 1]).
    cellStart.copyWithin(0, 1);
    cellStart[GRID * GRID] = cellTris.length;
    const sampleYOnly = (x, z) => {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return groundY;
      const gx = Math.floor((x - minX) * invSpanX);
      const gz = Math.floor((z - minZ) * invSpanZ);
      if (gx >= 0 && gx < GRID && gz >= 0 && gz < GRID) {
        const cell = gz * GRID + gx;
        let bestY = -Infinity;
        for (let k = cellStart[cell], end = cellStart[cell + 1]; k < end; k++) {
          const t = cellTris[k];
          const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
          const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
          const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
          const cx2 = verts[i2], cy2 = verts[i2 + 1], cz2 = verts[i2 + 2];
          const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
          const e2x = cx2 - ax, e2y = cy2 - ay, e2z = cz2 - az;
          const det = e1x * e2z - e1z * e2x;
          if (Math.abs(det) < 1e-9) continue;
          const dx = x - ax, dz = z - az;
          const u = (dx * e2z - dz * e2x) / det;
          if (u < -1e-6 || u > 1 + 1e-6) continue;
          const v = (e1x * dz - e1z * dx) / det;
          if (v < -1e-6 || u + v > 1 + 1e-6) continue;
          const y = ay + u * e1y + v * e2y;
          if (y > bestY) bestY = y;
        }
        if (bestY > -Infinity) return bestY;
      }
      return biome === "moab" ? moabValleySurfaceY(x, z) : groundY;
    };
    const hitFn = !props
      ? () => null
      : (x, z) => {
          const gx = Math.floor((x - minX) * invSpanX);
          const gz = Math.floor((z - minZ) * invSpanZ);
          if (gx < 0 || gx >= GRID || gz < 0 || gz >= GRID) return null;
          const cell = gz * GRID + gx;
          let bestY = -Infinity, bestNy = 1, slopeX = 0, slopeZ = 0;
          for (let k = cellStart[cell], end = cellStart[cell + 1]; k < end; k++) {
            const t = cellTris[k];
            const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
            const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
            const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
            const cx2 = verts[i2], cy2 = verts[i2 + 1], cz2 = verts[i2 + 2];
            const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            const e2x = cx2 - ax, e2y = cy2 - ay, e2z = cz2 - az;
            const det = e1x * e2z - e1z * e2x;
            if (Math.abs(det) < 1e-9) continue;
            const dx = x - ax, dz = z - az;
            const u = (dx * e2z - dz * e2x) / det;
            if (u < -1e-6 || u > 1 + 1e-6) continue;
            const v = (e1x * dz - e1z * dx) / det;
            if (v < -1e-6 || u + v > 1 + 1e-6) continue;
            const y = ay + u * e1y + v * e2y;
            if (y > bestY) {
              bestY = y;
              const nx = e1y * e2z - e1z * e2y;
              const ny = e1z * e2x - e1x * e2z;
              const nz = e1x * e2y - e1y * e2x;
              bestNy = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
              slopeX = -nx / ny;
              slopeZ = -nz / ny;
            }
          }
          return bestY > -Infinity ? { point: { y: bestY }, face: { normal: { y: bestNy } }, slopeX, slopeZ } : null;
        };
    return { groundHit: hitFn, sampleGroundHeight: sampleYOnly };
  })();

  const kappa = smoothedCurvatureRaw(track);
  const guide = circuitGuideRaw(track, kappa);
  const zones = (() => {
    let a = 0;
    while (a < n && Math.abs(kappa[a]) > KERB_KAPPA) a++;
    if (a >= n) return [];
    const out = [];
    let runStart = -1;
    for (let s = 1; s <= n; s++) {
      const inz = s < n && Math.abs(kappa[(a + s) % n]) > KERB_KAPPA;
      if (inz && runStart < 0) runStart = s;
      else if (!inz && runStart >= 0) {
        let peak = 0, peakIdx = (a + runStart) % n;
        for (let k = runStart; k < s; k++) {
          const ii = (a + k) % n;
          if (Math.abs(kappa[ii]) > peak) { peak = Math.abs(kappa[ii]); peakIdx = ii; }
        }
        out.push({ start: (a + runStart) % n, len: s - runStart, peak, peakIdx });
        runStart = -1;
      }
    }
    out.sort((p, q) => q.peak - p.peak);
    return out;
  })();

  // ------------------------------------------- Ground rules for everything built beside the road
  const claims = []; // rectangles that something already stands on
  const guardedMore = []; // [station, side, metres]: things that cannot stand behind a barrier and get a rail of their own
  const views = []; // sight lines kept open: no trees, rocks or masts
  const nearRoad = pointBuckets(trackFlatX, trackFlatZ, 24);
  let maxHW = 0;
  for (let k = 0; k < trackHalfN; k++) if (trackFlatHW[k] > maxHW) maxHW = trackFlatHW[k];
  const clearOfTrack = (px, pz, extraMargin = 7.0) => !nearRoad(px, pz, maxHW + extraMargin, (k) => {
    const dx = px - trackFlatX[k], dz = pz - trackFlatZ[k];
    const r = trackFlatHW[k] + extraMargin;
    return dx * dx + dz * dz < r * r;
  });

  const propCount = props ? props.length : 0;
  const propRects = [];
  for (let i = 0; i < propCount; i++) {
    const pr = props[i];
    propRects.push(makeRect(pr.pos[0], pr.pos[2], Math.cos(pr.yaw), -Math.sin(pr.yaw), pr.half[0], pr.half[2], "prop", ""));
  }
  let maxPropRad = 0;
  for (const q of propRects) if (q.rad > maxPropRad) maxPropRad = q.rad;
  const nearProps = pointBuckets(propRects.map((q) => q.cx), propRects.map((q) => q.cz), 16);
  const clearOfProps = (px, pz, margin = 2.0) => !nearProps(px, pz, maxPropRad + margin, (i) => {
    const q = propRects[i];
    const dx = px - q.cx, dz = pz - q.cz;
    const r = q.rad + margin;
    return dx * dx + dz * dz < r * r;
  });

  const clearOfRects = (list, px, pz, margin, pitRail = false) => {
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      // Town vegetation exclusions are broad rectangles. The buildings
      // and street furniture already respected the reserved pit corridor.
      if (pitRail && (q.kind === "throat" || q.kind === "town")) continue;
      const dx = px - q.cx, dz = pz - q.cz, rr = q.rad + margin;
      if (dx * dx + dz * dz < rr * rr && rectDistance(q, px, pz) < Math.max(margin, 1e-3)) return false;
    }
    return true;
  };
  // The same answer as looking at every claim, from the few that lie near the point
  const claimCells = new Map(), CLAIM_CELL = 32, CLAIM_REACH = 8;
  let claimsFiled = 0; // claims are only ever added
  const clearOfClaims = (px, pz, margin = 0, pitRail = false) => {
    if (margin > CLAIM_REACH) return clearOfRects(claims, px, pz, margin, pitRail);
    for (; claimsFiled < claims.length; claimsFiled++) {
      const q = claims[claimsFiled], r = q.rad + CLAIM_REACH;
      for (let gx = Math.floor((q.cx - r) / CLAIM_CELL); gx <= Math.floor((q.cx + r) / CLAIM_CELL); gx++) {
        for (let gz = Math.floor((q.cz - r) / CLAIM_CELL); gz <= Math.floor((q.cz + r) / CLAIM_CELL); gz++) {
          const key = gx * 65536 + gz, cell = claimCells.get(key);
          if (cell) cell.push(q); else claimCells.set(key, [q]);
        }
      }
    }
    const near = claimCells.get(Math.floor(px / CLAIM_CELL) * 65536 + Math.floor(pz / CLAIM_CELL));
    return !near || clearOfRects(near, px, pz, margin, pitRail);
  };
  const clearOfBuildings = (px, pz, margin = 0) => clearOfClaims(px, pz, margin) && clearOfRects(views, px, pz, margin);

  const rectClearOfRoad = (q, margin) => !nearRoad(q.cx, q.cz, q.rad + maxHW + margin, (k) => (
    rectDistance(q, trackFlatX[k], trackFlatZ[k]) < trackFlatHW[k] + margin
  ));
  const rectClearOf = (list, q, gap) => {
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const dx = q.cx - o.cx, dz = q.cz - o.cz, rr = q.rad + o.rad + gap;
      if (dx * dx + dz * dz < rr * rr && rectGap(q, o) < gap) return false;
    }
    return true;
  };
  const rectClearOfProps = (q, gap) => !nearProps(q.cx, q.cz, q.rad + maxPropRad + gap, (i) => rectGap(q, propRects[i]) < gap);
  /** May something be built on this rectangle? */
  const siteFree = (q, margin = VENUE_MARGIN, gap = 3) => (
    rectClearOf(claims, q, gap) && rectClearOfRoad(q, margin) && rectClearOfProps(q, 1.4)
  );

  /** Level directions at a sample: th along the road, sh to its side, fwdOut away from it. */
  const sideFrame = (i, out) => {
    const t = track.tangent[i], l = Math.hypot(t[0], t[2]) || 1;
    const th = [t[0] / l, 0, t[2] / l], sh = [th[2], 0, -th[0]];
    return { th, sh, ...buildingBasis(th, sh, out) };
  };
  /** Point beside sample i: `lat` m beyond the road edge, `along` m to the right (seen from the road). */
  const besideRoad = (i, fr, lat, along = 0) => {
    const c = track.center[i], d = track.width[i] * 0.5 + lat;
    return [c[0] + fr.fwdOut[0] * d + fr.rightAlong[0] * along, c[2] + fr.fwdOut[2] * d + fr.rightAlong[2] * along];
  };
  /** Rectangle beside sample i whose near edge is `front` m from the road edge. */
  const siteRect = (i, fr, front, len, depth, kind, owner, along = 0) => {
    const p = besideRoad(i, fr, front + depth * 0.5, along);
    return makeRect(p[0], p[1], fr.rightAlong[0], fr.rightAlong[2], len * 0.5, depth * 0.5, kind, owner);
  };
  const rectPoint = (q, u, v) => [q.cx + q.rx * u - q.rz * v, q.cz + q.rz * u + q.rx * v];
  /** Lowest and highest ground under a rectangle. */
  const reliefOf = (q, step = 4) => {
    const nu = Math.max(1, Math.ceil(2 * q.hx / step)), nv = Math.max(1, Math.ceil(2 * q.hz / step));
    let lo = Infinity, hi = -Infinity;
    for (let a = 0; a <= nu; a++) {
      for (let b = 0; b <= nv; b++) {
        const p = rectPoint(q, q.hx * (2 * a / nu - 1), q.hz * (2 * b / nv - 1));
        const h = sampleGroundHeight(p[0], p[1]);
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }
    }
    return { lo, hi, span: hi - lo };
  };

  const at = (i) => ((i % n) + n) % n;
  /** Can an eye at (x, y, z) see a car on the road at sample i, over the land in between? */
  const seesRoad = (x, y, z, i) => {
    const c = track.center[i], ty = c[1] + 0.6;
    const dx = c[0] - x, dz = c[2] - z, D = Math.hypot(dx, dz);
    const end = 1 - (track.width[i] * 0.5) / Math.max(D, 1);
    for (let u = 2 / Math.max(D, 2); u < end; u += 2.5 / D) {
      if (sampleGroundHeight(x + dx * u, z + dz * u) > y + (ty - y) * u) return false;
    }
    return true;
  };
  /** Share of nine sight lines, from three places along a front to three points of the road, that are open. */
  const sightShare = (i, fr, lat, len, eyeUp) => {
    let open = 0;
    for (const u of [-0.4, 0, 0.4]) {
      const p = besideRoad(i, fr, lat, u * len);
      const y = sampleGroundHeight(p[0], p[1]) + eyeUp;
      for (const k of [-10, 0, 10]) if (seesRoad(p[0], y, p[1], at(i + k))) open++;
    }
    return open / 9;
  };

  // How far each fourth sample of the lap is from the nearest spectators.
  const GAP_STEP = 4;
  const crowdGap = new Float64Array(Math.ceil(n / GAP_STEP)).fill(1e6);
  const claim = (q, spectators = false) => {
    claims.push(q);
    if (spectators) {
      for (let k = 0; k < crowdGap.length; k++) {
        const c = track.center[k * GAP_STEP];
        crowdGap[k] = Math.min(crowdGap[k], rectDistance(q, c[0], c[2]));
      }
    }
    return q;
  };
  /** Walks the lap's emptiest places, emptiest first; place(i) returns true when it filled one. */
  const fillGaps = (minGap, most, place) => {
    const tried = new Uint8Array(crowdGap.length);
    let placed = 0;
    while (placed < most) {
      let best = -1, bestGap = minGap;
      for (let k = 0; k < crowdGap.length; k++) {
        if (!tried[k] && crowdGap[k] > bestGap) { bestGap = crowdGap[k]; best = k; }
      }
      if (best < 0) break;
      tried[best] = 1;
      if (place(best * GAP_STEP)) placed++;
      else {
        tried[(best + 1) % tried.length] = 1;
        tried[(best + tried.length - 1) % tried.length] = 1;
      }
    }
    return placed;
  };

  // Every single thing that is drawn on its own and that a car can hit. Colliders follow later, in
  // one fixed order, so the numbering never depends on the order of planning.
  const items = [];
  const itemBoxes = [], itemMass = [];
  const solidRects = [];
  const itemRect = (x, z, yaw, half, owner = "") => makeRect(x, z, Math.cos(yaw), -Math.sin(yaw), half[0], half[2], "solid", owner);
  /** box: the part a car can hit when it is not the whole thing, { dx, dz, half } in the thing's own frame. */
  const addItem = (tag, owner, x, z, yaw, half, { seed: s = 0, variant = 0, y = null, box = null, mass = null } = {}) => {
    const item = {
      index: items.length, tag, owner, colliderId: 0,
      pos: [x, y ?? sampleGroundHeight(x, z), z], yaw, half, seed: s, variant,
    };
    items.push(item);
    itemBoxes.push(box);
    itemMass.push(mass);
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    solidRects.push(box
      ? itemRect(x + cosY * box.dx + sinY * box.dz, z - sinY * box.dx + cosY * box.dz, yaw, box.half, owner)
      : itemRect(x, z, yaw, half, owner));
    return item;
  };
  /** Does the thing touch nothing solid there and stand level enough? */
  const itemFits = (owner, x, z, yaw, half, opts = {}) => {
    const b = opts.box, cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const q = b
      ? itemRect(x + cosY * b.dx + sinY * b.dz, z - sinY * b.dx + cosY * b.dz, yaw, b.half, owner)
      : itemRect(x, z, yaw, half, owner);
    return rectClearOf(solidRects, q, opts.gap ?? 0.12) && rectClearOfRoad(q, opts.road ?? CAMP_MARGIN - 0.3)
      && rectClearOfProps(q, 1.2) && reliefOf(q, 2.5).span <= (opts.relief ?? 0.6);
  };
  const tryItem = (tag, owner, x, z, yaw, half, opts = {}) => (
    itemFits(owner, x, z, yaw, half, opts) ? addItem(tag, owner, x, z, yaw, half, opts) : null
  );
  const registerItem = (item) => {
    const [kind, material, kg, breakSpeed, deformMax] = ITEM_SOLID[item.tag];
    const box = itemBoxes[item.index], [hx, height, hz] = box ? box.half : item.half;
    const cosY = Math.cos(item.yaw), sinY = Math.sin(item.yaw);
    const x = item.pos[0] + cosY * (box ? box.dx : 0) + sinY * (box ? box.dz : 0);
    const z = item.pos[2] - sinY * (box ? box.dx : 0) + cosY * (box ? box.dz : 0);
    const top = item.pos[1] + height * 2;
    let foot = item.pos[1];
    if (kind === COLLIDER_KIND.MOVABLE) {
      // A loose body must not start inside a slope: its box begins above the highest ground under it.
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]]) {
        foot = Math.max(foot, sampleGroundHeight(x + cosY * hx * u + sinY * hz * v, z - sinY * hx * u + cosY * hz * v));
      }
      foot = Math.min(foot + 0.02, item.pos[1] + height * 0.8);
    }
    item.colliderId = addWorldCollider({
      kind, material, mass: itemMass[item.index] ?? kg, breakSpeed, deformMax,
      pos: [x, (top + foot) * 0.5, z], yaw: item.yaw, half: [hx, (top - foot) * 0.5, hz],
      tag: item.tag, owner: item.owner, item: item.index,
    });
    return item.colliderId;
  };
  const registerItems = (wanted) => {
    for (const item of items) if (!item.colliderId && ITEM_SOLID[item.tag] && wanted(item)) registerItem(item);
  };

  const flagSites = [];
  const FLAG_PALETTE = [
    0xdc2824, 0xf2f5f8, 0x1e58b8, 0xf4a81e, 0x16a85a, 0xe85a1c, 0x18a4b8, 0xd42244,
  ];
  let mainStandOut = standFirst;
  let mainStraightLen = 40;
  const standDefs = [];

  // ------------------------------------------- 1. Grandstands
  /** Plans a stand beside sample i, or returns null when the place does not suit one. */
  const planStand = (i, out, front, L, tiers, kind, gap = 4) => {
    const fr = sideFrame(i, out);
    const depth = tiers * TIER_D, isMain = kind === "main";
    const q = siteRect(i, fr, front - 0.5, L + 2, depth + (isMain ? 6.3 : 2.9), "stand", "stand:" + standDefs.length);
    if (!siteFree(q, VENUE_MARGIN, gap)) return null;
    let top = -Infinity, foot = Infinity;
    for (const u of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const p = besideRoad(i, fr, front, u * L);
      const h = sampleGroundHeight(p[0], p[1]);
      if (h > top) top = h;
      if (h < foot) foot = h;
    }
    if (top - foot > 2.4) return null;
    if (isMain) top = Math.max(top, track.center[i][1] - 0.73);
    // The land must not come up through the seats, nor drop so far that the back becomes a tower.
    for (const u of [-0.5, 0, 0.5]) {
      for (let d = 2; d < depth + 2; d += 3) {
        const p = besideRoad(i, fr, front + d, u * L);
        const h = sampleGroundHeight(p[0], p[1]);
        if (h > top + 0.2 + d * 0.44) return null;
        if (h < foot) foot = h;
      }
    }
    if (top - foot > 11) return null;
    if (!isMain && sightShare(i, fr, front + 1, L, top - foot > 3 ? 1.7 : 1.3) < 0.6) return null;
    const p = besideRoad(i, fr, front);
    const sd = {
      base: [p[0], top, p[1]], th: fr.th, sh: fr.sh, out, L, tiers, isMain,
      id: standDefs.length, kind, idx: i, front,
      roof: kind !== "terrace" || tiers >= 9, panelIds: [], blockId: 0, skirtDepth: 0,
    };
    standDefs.push(sd);
    claim(q, true);
    if (front > 13) views.push(siteRect(i, fr, 9, L, front - 9, "view", q.owner));
    return sd;
  };
  {
    let run = 1;
    while (run < 16 && Math.abs(kappa[run % n]) < 0.008 && Math.abs(kappa[(n - run) % n]) < 0.008) run++;
    mainStraightLen = Math.max(32, Math.min(72, run * 2 * 2.5 * 0.8));
    // As long as the straight allows, then as deep as the land allows.
    let main = null;
    for (const L of [mainStraightLen, 60, 48, 32]) {
      if (main || L > mainStraightLen) continue;
      for (const out of [standFirst, -standFirst]) for (const tiers of [16, 14, 12, 10, 8]) main ??= planStand(0, out, 11.5, L, tiers, "main");
    }
    if (main) mainStandOut = main.out;
  }

  // ------------------------------------------- 2. Pit complex & timing tower
  let pitPlacement = null;
  let pitWindsockSite = null;
  {
    const pitOut = -mainStandOut;
    const f0 = frame(0);
    const tLen0 = Math.hypot(f0.t[0], f0.t[2]) || 1;
    const th0 = [f0.t[0] / tLen0, 0, f0.t[2] / tLen0];
    const sLen0 = Math.hypot(th0[2], -th0[0]) || 1;
    const sh0 = [th0[2] / sLen0, 0, -th0[0] / sLen0];
    const pitL = Math.max(30, Math.min(62, mainStraightLen * 0.92));
    const pitDepth = 12.5;

    const tryPit = (sideOut, extra) => {
      const pitDist = track.width[0] * 0.5 + 12.2 + extra;
      const base = [
        f0.c[0] + sh0[0] * sideOut * pitDist,
        groundY,
        f0.c[2] + sh0[2] * sideOut * pitDist,
      ];
      for (const [dl, dd] of [
        [0, -extra], [-pitL / 2, -extra], [pitL / 2, -extra],
        [0, 0], [-pitL / 2, 0], [pitL / 2, 0],
        [-pitL / 2, pitDepth], [pitL / 2, pitDepth], [0, pitDepth],
      ]) {
        const px = base[0] + th0[0] * dl + sh0[0] * sideOut * dd;
        const pz = base[2] + th0[2] * dl + sh0[2] * sideOut * dd;
        if (!clearOfTrack(px, pz, 7.2) || !clearOfBuildings(px, pz, 2.0)) return null;
      }
      const hit = groundHit(base[0], base[2]);
      if (hit) {
        if (Math.abs(hit.face.normal.y) < APRON_COS) return null;
        base[1] = hit.point.y;
      }
      base[1] = Math.max(base[1], f0.c[1] - 0.38);
      return { base, sideOut, extra, wallShift: -extra };
    };

    let placed = null;
    for (const side of [pitOut, -pitOut]) {
      for (const extra of [3.6, 2.4, 0]) {
        placed = tryPit(side, extra);
        if (placed) break;
      }
      if (placed) break;
    }
    if (placed) {
      const { base, sideOut, wallShift } = placed;
      const { rightAlong, fwdOut } = buildingBasis(th0, sh0, sideOut);
      // From the pit wall (z -6.4 + wallShift) to the garage backs
      claim(makeRect(
        base[0] + fwdOut[0] * (3.3 + wallShift * 0.5), base[2] + fwdOut[2] * (3.3 + wallShift * 0.5), rightAlong[0], rightAlong[2],
        pitL * 0.5 + 1.8, 9.9 - wallShift * 0.5, "pit", "pit",
      ));

      const garageH = 4.2, hospH = 3.6, totalH = garageH + hospH;
      const canopyY = totalH + 0.82;
      const roofFlags = Math.max(5, Math.min(9, Math.round(pitL / 7.5)));
      for (let fIdx = 0; fIdx < roofFlags; fIdx++) {
        const rx = -pitL * 0.45 + (fIdx / Math.max(1, roofFlags - 1)) * pitL * 0.90;
        flagSites.push({
          p: [
            base[0] + rightAlong[0] * rx + fwdOut[0] * (-3.1),
            base[1] + canopyY + 0.14,
            base[2] + rightAlong[2] * rx + fwdOut[2] * (-3.1),
          ],
          poleH: 2.55,
          scale: 0.98,
          colorHex: FLAG_PALETTE[(fIdx + 1) % FLAG_PALETTE.length],
          isGround: false,
        });
      }
      let towerX = pitL * 0.5 + 3.0;
      let towerZ = 1.6;
      const twAx = base[0] + rightAlong[0] * towerX + fwdOut[0] * towerZ;
      const twAz = base[2] + rightAlong[2] * towerX + fwdOut[2] * towerZ;
      if (!clearOfTrack(twAx, twAz, 7.2)) {
        const altX = -pitL * 0.5 - 3.0;
        const twBx = base[0] + rightAlong[0] * altX + fwdOut[0] * towerZ;
        const twBz = base[2] + rightAlong[2] * altX + fwdOut[2] * towerZ;
        if (clearOfTrack(twBx, twBz, 7.2)) {
          towerX = altX;
        } else {
          towerX = pitL * 0.32;
          towerZ = pitDepth + 2.1;
        }
      }
      claim(makeRect(
        base[0] + rightAlong[0] * towerX + fwdOut[0] * towerZ,
        base[2] + rightAlong[2] * towerX + fwdOut[2] * towerZ,
        rightAlong[0], rightAlong[2], 2.2, 2.0, "pit", "pit",
      ));

      for (const [ex, wsLat] of [[1, 1.8], [1, 4.2], [-1, 1.8], [-1, 4.2], [1, 6.4]]) {
        const along = ex * (pitL * 0.5 + 3.2);
        const wx = base[0] + th0[0] * along + sh0[0] * sideOut * wsLat;
        const wz = base[2] + th0[2] * along + sh0[2] * sideOut * wsLat;
        if (!clearOfTrack(wx, wz, 5.2) || !clearOfClaims(wx, wz, 0.4)) continue;
        pitWindsockSite = { p: [wx, sampleGroundHeight(wx, wz), wz], yaw: Math.atan2(th0[0], th0[2]), colliderId: 0 };
        claim(makeRect(wx, wz, 1, 0, 0.5, 0.5, "mast", "pit"));
        break;
      }

      const towerH = 16.4;
      const pitYaw = Math.atan2(fwdOut[0], fwdOut[2]);
      // The apron falls away from the crown. Extend foundations down to the
      // lowest edge so a car cannot drive underneath a wall on the downhill end.
      const pitSolid = (material, x, y, z, hx, hy, hz) => {
        const p = localToWorldBasis(rightAlong, fwdOut, base, x, y, z);
        const top = p[1] + hy;
        let bottom = p[1] - hy;
        for (const u of [-hx, 0, hx]) for (const v of [-hz, 0, hz]) {
          const a = localToWorldBasis(rightAlong, fwdOut, p, u, 0, v);
          bottom = Math.min(bottom, sampleGroundHeight(a[0], a[2]) - .08);
        }
        p[1] = (top + bottom) * .5;
        addWorldCollider({ kind: CK_CONCRETE, material, pos: p, yaw: pitYaw, half: [hx, (top - bottom) * .5, hz] });
      };
      pitSolid(CM_CONCRETE, 0, .58, -6.10 + wallShift, (pitL + 1.6) * .5, .65, .28);
      for (const ex of [pitL * .31, -pitL * .185]) {
        pitSolid(CM_STEEL, ex, 1.25, -5.34 + wallShift, 2.40, 1.28, .88);
      }
      pitSolid(CM_CONCRETE, 0, totalH * .5, pitDepth * .5, pitL * .5 + .35, totalH * .5 + .4, pitDepth * .5);
      pitSolid(CM_CONCRETE, towerX, towerH * .5 + .2, towerZ, 1.65, towerH * .5 + .5, 1.45);

      pitPlacement = {
        base, sideOut, th0, sh0, pitL, pitDepth, towerX, towerZ, towerH, totalH, canopyY, rightAlong, fwdOut, wallShift,
      };
    }
  }

  // Compute driveable simulator-style Pit Lane geometry (entry spline, speed-limit zone, Box #27, exit spline)
  // and claim the entry and exit throats so nothing is ever built across them.
  let pitLane = null;
  // Separate bits leave each direction free to shorten its route independently.
  const variants = previewVariants ?? Number((circuit >> 8n) & 15n);
  const approach = (dir, choice) => pitPlacement &&
    planPitApproach(track, frame, kappa, pitPlacement, sampleGroundHeight, dir, choice);
  const entry = approach(-1, variants & 3), exit = approach(1, variants >> 2);
  if (entry && exit) {
    const { base, sideOut, th0, pitL, fwdOut } = pitPlacement;
    const ws = pitPlacement.wallShift ?? 0;
    const laneZ = -2.65 + ws; // Dedicated parallel fast-lane center (clear of engineer stands at z=-4.46+ws)
    const boxZ = -2.15;       // Pit-box stop pocket alongside garages (generous 1.21 m wall clearance)
    const limitInAlong = -pitL * 0.5 + 0.5;
    const limitOutAlong = pitL * 0.5 - 0.5;
    const mouthInAlong = -pitL * 0.5 - 4.2;
    const mouthOutAlong = pitL * 0.5 + 4.2;

    const toWorldPit = (along, zOff) => {
      const wx = base[0] + th0[0] * along + fwdOut[0] * zOff;
      const wz = base[2] + th0[2] * along + fwdOut[2] * zOff;
      return [wx, sampleGroundHeight(wx, wz), wz];
    };

    const { trackIdx: entryTrackIdx, points: entryPts } = entry;
    const { trackIdx: exitTrackIdx, points: exitPts } = exit;
    const straightPts = [];
    const STRAIGHT_STEPS = 12;
    for (let k = 1; k < STRAIGHT_STEPS; k++) {
      const u = k / STRAIGHT_STEPS;
      straightPts.push(toWorldPit(mouthInAlong + (mouthOutAlong - mouthInAlong) * u, laneZ));
    }

    // Reserve the full paved width and the barrier corridor before placing
    // masts, camps or stands. Only the pit rail itself can use this strip.
    for (const { sections } of [entry, exit]) {
      for (let k = 1; k < sections.length; k++) {
        const a = sections[k - 1], b = sections[k];
        const lo = Math.min(a.inner, b.inner), hi = Math.max(a.rail, b.rail) + .4;
        const mid = toWorldPit((a.along + b.along) * .5, (lo + hi) * .5);
        claim(makeRect(mid[0], mid[2], th0[0], th0[2], (b.along - a.along) * .5, (hi - lo) * .5, "throat", "pit"));
      }
    }

    // Team pit boxes spaced cleanly along garages (center box is Player Box #27 APEX)
    const boxCount = Math.max(4, Math.min(8, Math.floor((pitL - 6.0) / 7.2)));
    const playerBoxIdx = Math.floor(boxCount * 0.5);
    const pitBoxes = [];
    const boxSpan = Math.max(8, pitL - 10.0);
    for (let b = 0; b < boxCount; b++) {
      const frac = boxCount > 1 ? b / (boxCount - 1) - 0.5 : 0;
      const along = frac * boxSpan;
      const isPlayer = b === playerBoxIdx;
      pitBoxes.push({
        index: b,
        number: isPlayer ? 27 : [4, 7, 11, 14, 22, 33, 44, 55][b % 8],
        isPlayer,
        along,
        zOff: boxZ,
        pos: toWorldPit(along, boxZ),
      });
    }
    const playerBox = pitBoxes[playerBoxIdx];

    pitLane = {
      base: [base[0], base[1], base[2]],
      th0: [th0[0], 0, th0[2]],
      fwdOut: [fwdOut[0], 0, fwdOut[2]],
      sideOut,
      wallShift: ws,
      pitL,
      laneZ,
      boxZ,
      laneHalfWidth: 2.35 + Math.abs(ws) * 0.5,
      limitInAlong,
      limitOutAlong,
      mouthInAlong,
      mouthOutAlong,
      entryTrackIdx,
      exitTrackIdx,
      entry, exit,
      speedLimitKmh: 80,
      speedLimitMps: 80 / 3.6,
      playerBox,
      boxes: pitBoxes,
      entryPts,
      exitPts,
      waypoints: [...entryPts, ...straightPts, ...exitPts],
      yaw: Math.atan2(th0[0], th0[2]),
    };
  }

  // ------------------------------------------- 3. Race-day venues beside the road
  // Planned before masts and forest, with their own random stream, biggest needs first: fan zones,
  // screens and rescue bay by the pits, then the land the circuit shaped for people (banks, camp
  // pads), then stands along the straight and at the corners, then camps and people for the gaps.
  const raceDaySites = {
    fanZones: [],
    rvCamps: [],
    jumbotrons: [],
    medicalBay: null,
  };
  const banks = [];
  let railCrowds = [];
  const extBanks = track.ext?.banks ?? [], extPads = track.ext?.pads ?? [];
  {
    const rdRand = groveRandom((baseSeed ^ 0x51a7c0de) >>> 0);
    const rdSeed = () => Math.floor(rdRand() * 1e9);
    const mainStand = standDefs[0] ?? null;

    // (a) Fan zone plazas: beside the main stand, else at the first level place by the road.
    const addFanZone = (i, fr, front, along, relief) => {
      const q = siteRect(i, fr, front, 23.4, 16.4, "fan", "fan:" + raceDaySites.fanZones.length, along);
      if (!siteFree(q, VENUE_MARGIN, 2.5) || reliefOf(q).span > relief) return false;
      const k = raceDaySites.fanZones.length, owner = "fan:" + k, primary = k === 0;
      const p = rectPoint(q, 0, 0);
      const yaw = Math.atan2(fr.fwdOut[0], fr.fwdOut[2]);
      const zone = {
        pos: [p[0], sampleGroundHeight(p[0], p[1]), p[1]],
        right: [fr.rightAlong[0], 0, fr.rightAlong[2]],
        fwdOut: [fr.fwdOut[0], 0, fr.fwdOut[2]],
        yaw,
        kind: primary ? "primary" : "secondary",
        hasBroadcastTruck: primary,
        seed: rdSeed(),
        idx: i, front,
      };
      raceDaySites.fanZones.push(zone);
      claim(q, true);
      const put = (tag, dx, dz, turn, half, variant = 0) => {
        const w = rectPoint(q, dx, dz);
        return tryItem(tag, owner, w[0], w[1], yaw + turn, half, { variant, seed: rdSeed(), relief: 1.2, gap: 0.06 });
      };
      const booths = primary ? [[-7.2, 3.4], [-2.4, 3.8], [2.4, 3.8], [7.2, 3.4]] : [[-3.4, 3.4], [3.4, 3.8]];
      booths.forEach(([dx, dz], b) => put("booth", dx, dz, 0, [2.0, 1.8, 1.25], b));
      put("food_truck", -9.3, -1.9, 0.45, [1.15, 1.23, 2.8]);
      if (primary) put("tv_truck", 9.3, -2.2, -0.32, [1.28, 1.48, 3.9]);
      for (const [dx, dz] of [[-4.2, -1.4], [0, -1.6], [4.2, -1.4], [-2.1, -4.1], [2.1, -4.1]]) put("umbrella_table", dx, dz, 0, [0.6, 1.2, 0.6]);
      put("tent", -5.6, -6.3, 0, [1.55, 1.2, 1.55]);
      put("tent", 5.0, -6.3, 0, [1.55, 1.2, 1.55], 1);
      for (let r = 0; r < 4; r++) put("restroom", -2.4 + 1.45 * r, 7.4, 0, [0.56, 1.1, 0.575], r);
      put("bin", 0, 1.4, 0, [0.28, 0.45, 0.28]);
      return true;
    };
    if (mainStand) {
      const fr = sideFrame(0, mainStand.out);
      for (const relief of [0.7, 1.6]) {
        for (const reach of [16, 20, 26]) {
          for (const s of [1, -1]) {
            if (raceDaySites.fanZones.length < 2) addFanZone(0, fr, 12, s * (mainStand.L * 0.5 + reach), relief);
          }
        }
      }
    }
    for (let k = 0; k < 24 && raceDaySites.fanZones.length === 0; k++) {
      const i = Math.floor(n * (0.04 + k * 0.04)) % n;
      const out = -insideSign(i) * (k % 2 ? -1 : 1);
      addFanZone(i, sideFrame(i, out), 12, 0, k < 12 ? 1.2 : 3);
    }

    // (b) Rescue bay beside the pit exit, clear of the blend lane.
    if (pitPlacement) {
      const { base, th0, fwdOut, pitL } = pitPlacement;
      const yaw = Math.atan2(th0[0], th0[2]);
      for (const [halfLen, relief] of [[8.6, 0.8], [5.2, 1.6], [5.2, 3.5]]) {
        for (const alongOff of [pitL * 0.5 + 15.5, -(pitL * 0.5 + 15.5), pitL * 0.5 + 24, -(pitL * 0.5 + 24)]) {
          for (const zOff of [4.8, 7.2, 10, 14]) {
            if (raceDaySites.medicalBay) continue;
            const mx = base[0] + th0[0] * alongOff + fwdOut[0] * zOff;
            const mz = base[2] + th0[2] * alongOff + fwdOut[2] * zOff;
            const q = makeRect(mx, mz, Math.cos(yaw), -Math.sin(yaw), 4.1, halfLen, "medical", "medical");
            if (!siteFree(q, VENUE_MARGIN, 1) || reliefOf(q).span > relief) continue;
            raceDaySites.medicalBay = {
              pos: [mx, sampleGroundHeight(mx, mz), mz],
              th0: [th0[0], 0, th0[2]],
              fwdOut: [fwdOut[0], 0, fwdOut[2]],
              yaw,
            };
            claim(q);
            const park = (tag, dx, dz, half, variant = 0) => {
              const w = rectPoint(q, dx, dz);
              tryItem(tag, "medical", w[0], w[1], yaw, half, { seed: rdSeed(), variant, relief: 1.2 });
            };
            park("medical_car", -1.6, 1.4, [0.95, 0.70, 2.28]);
            park("ambulance", 1.75, -0.8, [1.07, 1.25, 2.70]);
            if (halfLen > 6) {
              park("course_car", -1.6, -5.4, [0.95, 0.72, 2.28]);
              park("fire_pickup", 1.75, 5.8, [0.99, 0.95, 2.65]);
            }
          }
        }
      }
    }

    // (c) Two giant screens: one the main stand looks at, one inside a corner with stands around it.
    const addScreen = (x, z, faceX, faceZ, relief) => {
      const fLen = Math.hypot(faceX, faceZ) || 1;
      const fx = faceX / fLen, fz = faceZ / fLen, yaw = Math.atan2(fx, fz);
      const owner = "jumbotron:" + raceDaySites.jumbotrons.length;
      const q = makeRect(x - fx * 0.7, z - fz * 0.7, fz, -fx, 6.7, 2.4, "jumbotron", owner);
      if (!siteFree(q, VENUE_MARGIN, 2) || reliefOf(q, 2.4).span > relief) return false;
      const s = rdSeed();
      raceDaySites.jumbotrons.push({ pos: [x, sampleGroundHeight(x, z), z], yaw, seed: s });
      claim(q);
      views.push(makeRect(x + fx * 13, z + fz * 13, fz, -fx, 9, 13, "view", owner));
      // The ladder tower stands on a footing of its own, to one side and further back
      addItem("jumbotron", owner, x, z, yaw, [5.9, 5.6, 1.3], { seed: s, box: { dx: 1, dz: -0.5, half: [5.6, 2.4, 1.8] } });
      return true;
    };
    if (pitPlacement) {
      const { base, th0, fwdOut, pitL } = pitPlacement;
      let done = false;
      for (const relief of [0.45, 0.9, 1.6]) for (const along of [33, 40, 48, -36, -46]) {
        for (const lat of [9.6, 5.8, 14]) {
          if (done) continue;
          const a = Math.sign(along) * (pitL * 0.5 + Math.abs(along));
          const x = base[0] + th0[0] * a + fwdOut[0] * lat, z = base[2] + th0[2] * a + fwdOut[2] * lat;
          const aimX = mainStand ? mainStand.base[0] - x : -fwdOut[0], aimZ = mainStand ? mainStand.base[2] - z : -fwdOut[2];
          const aim = Math.hypot(aimX, aimZ) || 1;
          done = addScreen(x, z, aimX / aim - fwdOut[0] * 0.9, aimZ / aim - fwdOut[2] * 0.9, relief);
        }
      }
    }
    for (const relief of [0.45, 0.9, 1.6]) for (const z of zones.slice(0, 8)) {
      if (raceDaySites.jumbotrons.length >= 2) break;
      const out = insideSign(z.peakIdx), fr = sideFrame(z.peakIdx, out);
      for (const lat of [14.5, 18, 23]) {
        const p = besideRoad(z.peakIdx, fr, lat);
        if (raceDaySites.jumbotrons.length < 2 && addScreen(p[0], p[1], -fr.fwdOut[0], -fr.fwdOut[2], relief)) {
          guardedMore.push([z.peakIdx, out, 13]);
          break;
        }
      }
    }

    // (d) Grass banks. One long bank follows the road, so it becomes straight pieces with aisles.
    const addBank = (group, i, out, toe, len, depth, rise, sight) => {
      const fr = sideFrame(i, out);
      const q = siteRect(i, fr, toe - 0.6, len, depth + 4.6, "bank", "bank:" + banks.length);
      if (!rectClearOf(claims.filter((o) => o.group !== group), q, 1) || !rectClearOfRoad(q, VENUE_MARGIN)) return false;
      const foot = besideRoad(i, fr, toe), crown = besideRoad(i, fr, toe + depth);
      const y = sampleGroundHeight(foot[0], foot[1]), built = sampleGroundHeight(crown[0], crown[1]) - y;
      if (built < rise * 0.5 || sightShare(i, fr, toe + depth * 0.5, len, 1.6) < sight) return false;
      banks.push({
        id: banks.length, idx: i, side: out, base: [foot[0], y, foot[1]], th: fr.th, sh: fr.sh, out,
        L: len, depth, rise: built, rows: Math.max(2, Math.floor(depth / 1.35)), group,
      });
      q.group = group;
      claim(q, true);
      // Advertising boards on the foot of the bank, single and double in turn, each one level and set into the ground
      for (let x = -len * 0.5 + 1, k = 0; x < len * 0.5 - 4; k++) {
        const w = k % 2 ? 8.3 : 4.1;
        if (x + w > len * 0.5) break;
        const [a, mid, b] = [0, 0.5, 1].map((u) => {
          const p = localToWorldBasis(fr.rightAlong, fr.fwdOut, [foot[0], y, foot[1]], x + w * u, 0, -0.95);
          return [p[0], sampleGroundHeight(p[0], p[2]), p[2]];
        });
        const stands = Math.min(a[1], mid[1], b[1]) + BANK_BOARD_H - mid[1];
        const yaw = Math.atan2(fr.fwdOut[0], fr.fwdOut[2]), half = [w * 0.5, stands * 0.5, 0.06];
        // Not where the ground hides most of it, nor across the next bank's board on the inside of a bend
        if (stands > 0.3 && rectClearOf(solidRects, itemRect(mid[0], mid[2], yaw, half), 0.1)) {
          addItem("foam_board", q.owner, mid[0], mid[2], yaw, half, { y: mid[1], variant: k % 2, mass: Math.round(w * 2.2) });
        }
        x += w + 0.3;
      }
      if (toe > 13) views.push(siteRect(i, fr, 9, len, toe - 9, "view", q.owner));
      return true;
    };
    const splitBank = (group, i, out, toe, len, depth, rise, sight) => {
      let bend = 1e-4;
      const reach = Math.round(len / 5);
      for (let k = -reach; k <= reach; k++) bend = Math.max(bend, Math.abs(kappa[at(i + k)]));
      const pieces = Math.max(1, Math.ceil(len / Math.min(30, Math.sqrt(7.2 / bend))));
      for (let k = 0; k < pieces; k++) {
        const j = at(i + Math.round(((k + 0.5) / pieces - 0.5) * len / 2.5));
        // The same angle covers more ground outside a corner and less inside it.
        const away = -insideSign(j) * out * Math.abs(kappa[j]) * (track.width[j] * 0.5 + toe + (insideSign(j) === out ? depth : 0));
        const pieceLen = Math.max(5, (len / pieces) * Math.max(0.3, 1 + away) - 1.1);
        addBank(group, j, out, toe, pieceLen, depth, rise, sight);
      }
    };
    extBanks.forEach((b, k) => splitBank(k, at(b.i), b.side, b.toe, b.len, b.depth, b.rise, 0.3));

    // (e) Camps: motorhomes, a working cook line, tables and a rope to watch from.
    const CAMP_L = 34.4, CAMP_D = 16.2;
    const campSight = (i, fr, front, step) => {
      const p = besideRoad(i, fr, front + 0.5);
      const y = sampleGroundHeight(p[0], p[1]) + 1.6;
      const seen = [];
      for (let k = -48; k <= 44; k += step) seen.push(seesRoad(p[0], y, p[1], at(i + k)) ? 1 : 0);
      return seen;
    };
    /**
     * The heavy things a camp brings along. They are solid, so each needs a place inside the camp's own ground
     * (service roads keep outside it) where nobody stands, plays, cooks or walks, clear of cloth and curtains.
     */
    const bringProps = (camp, ground, plan, spot, cloths) => {
      const { yaw, mirror, stations: st } = camp, owner = "camp:" + camp.id;
      const rand = groveRandom((baseSeed ^ Math.imul(camp.id + 1, 0x2545f491)) >>> 0);
      rand();
      // Old tracks fill every collider slot with trees: there a camp makes do with less
      const roomy = extPads.length > 0;
      const kept = [[st.dog.pos[0], st.dog.pos[2], 0.9], [st.bin[0], st.bin[2], 0.5]];
      const keep = (p, r) => kept.push([p[0], p[2], r]);
      for (const p of [st.cook, st.helper, st.server, st.host, ...st.queue, ...st.chairs]) keep(p.pos, 0.6);
      for (const t of st.tables) for (const p of t.seats) keep(p.pos, 0.6);
      for (let u = 0; u <= 4; u++) keep(st.kids[0].map((v, j) => v + (st.kids[1][j] - v) * (u / 4)), 0.55);
      /** Puts a set of things down together, or none of them. each: [tag, x, z, yaw, half, options] */
      const bring = (set, cloth = 0.15) => {
        for (const [, x, z, yw, half, opts] of set) {
          const q = itemRect(x, z, yw, half, owner);
          for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            if (rectDistance(ground, ...rectPoint(q, u * q.hx, v * q.hz)) > 0) return false;
          }
          if (kept.some(([px, pz, r]) => rectDistance(q, px, pz) < r)) return false;
          if (cloth && cloths.some((c) => rectGap(q, c) < cloth)) return false;
          if (!itemFits(owner, x, z, yw, half, { relief: 0.5, ...opts })) return false;
        }
        for (const [tag, x, z, yw, half, opts] of set) addItem(tag, owner, x, z, yw, half, { seed: Math.floor(rand() * 1e9), variant: Math.floor(rand() * 60), ...opts });
        return true;
      };

      // One thing to every motorhome, under its awning or past the end of it
      const turn = (baseSeed + camp.id * 2) % 5;
      camp.coaches.forEach((co, j) => {
        const cosY = Math.cos(co.yaw), sinY = Math.sin(co.yaw), long = co.isClassA;
        const by = (lx, lz) => [co.pos[0] + cosY * lx * mirror + sinY * lz, co.pos[2] - sinY * lx * mirror + cosY * lz];
        const ends = long ? [[1, 3], [-1, 2.6]] : [[1, 2.45], [-1, 2.05]]; // where the curtains hang
        if (rand() < 0.5) ends.reverse();
        const kind = (turn + j * 3) % 5; // the fifth has something soft, which has no collider: see race-day-world.js
        for (const [s, end] of ends) {
          if (kind === 0) {
            const [x, z] = by(0.2 + s * 0.9, 1.74);
            if (bring([["telly", x, z, co.yaw, [0.5, 0.65, 0.26], { box: { dx: 0, dz: 0, half: [0.5, 0.36, 0.26] } }]], 0)) return;
          } else if (kind === 1) {
            const set = [];
            for (const q of roomy ? [0, 0.42] : [0]) {
              const [x, z] = by(s * (end + 0.88), 1.62 + q);
              set.push(["bike", x, z, co.yaw + (q ? 0.05 : 0), [0.85, 0.48, 0.16], {}]);
            }
            if (bring(set, 0)) return;
          } else if (kind === 2) {
            // a pot at either end: the second is a matter of room
            const [x, z] = by(s * (end + 0.45), 1.74), gnome = rand() < 0.5;
            const done = bring([["planter", x, z, co.yaw, [gnome ? 0.36 : 0.24, 0.3, 0.24], { variant: Math.floor(rand() * 30) * 2 + (gnome ? 1 : 0) }]], 0);
            if (done && !roomy) return;
          } else if (kind === 3) {
            const [x, z] = by(s * (end + 0.95), 2.05);
            if (bring([["moped", x, z, co.yaw + s * mirror * (Math.PI / 2 + 0.3), [0.35, 0.5, 0.85], {}]], 0)) return;
          }
        }
      });

      const at = (o, z) => { const p = spot(o, z); return [p[0], p[2]]; };
      const big = ["tyres", "firebowl", "hammock"], first = (baseSeed + camp.id) % 3;
      if (!items.some((it) => it.tag === "moped" && it.owner === owner)) big.push("moped");
      const sets = {
        tyres: (x, z, yw) => [[0, 0, 0.40, 27, 0], [-0.86, 0.15, 0.29, 18, 1], [0.84, 0.25, 0.29, 18, 1]].map(([u, v, hy, mass, seat]) => (
          ["tyres", x + Math.cos(yw) * u + Math.sin(yw) * v, z - Math.sin(yw) * u + Math.cos(yw) * v, yw + u, [0.34, hy, 0.34], { mass, variant: camp.id * 2 + seat }])),
        firebowl: (x, z, yw) => [["firebowl", x, z, yw, [0.36, 0.27, 0.36], {}]].concat([[0.5, 1.1, 2.1], [2.5, 1.12, 4.2], [4.6, 1.08, 6.3]].map(([a, r, lie]) => (
          ["log", x + Math.cos(yw + a) * r, z - Math.sin(yw + a) * r, yw + lie, [0.46, 0.17, 0.17], {}]))),
        hammock: (x, z, yw) => [["hammock", x, z, yw, [1.5, 0.55, 0.5], {}]],
        moped: (x, z, yw) => [["moped", x, z, yw + 1.2, [0.35, 0.5, 0.85], {}]],
      };
      for (let b = 0, most = !roomy ? 1 : rand() < 0.5 ? 2 : 3; b < most; b++) {
        const tag = big[(first + b) % big.length], r = { tyres: 1.25, firebowl: 1.55, hammock: 1.5, moped: 0.9 }[tag];
        for (let tries = 0; tries < 40; tries++) {
          const o = -14.5 + rand() * 31.5, z = tries % 3 ? 4.2 + rand() * (4.8 - r * 0.6) : -4.6 + rand() * 3.8;
          // The cooks need the ground round their line, with a way round behind it
          if (z + r > 6.3 && Math.abs(o - plan.kitchen) < 5.2 + r) continue;
          const [x, zz] = at(o, z);
          if (bring(sets[tag](x, zz, yaw + (rand() - 0.5) * 0.9), tag === "firebowl" ? 1.1 : 0.2)) break;
        }
      }
    };

    const addCamp = (i, out, front, relief, needSight) => {
      const k = raceDaySites.rvCamps.length, owner = "camp:" + k;
      const c = (k + baseSeed) % 8, plan = CAMP_PLANS[c % 4], mirror = (c + (c >> 2)) % 2 ? -1 : 1;
      const fr = sideFrame(i, out);
      const q = siteRect(i, fr, front - 0.15, CAMP_L, CAMP_D, "camp", owner, 1.5 * mirror);
      if (!siteFree(q, CAMP_MARGIN, 2.5) || reliefOf(q).span > relief) return false;
      let open = 0;
      for (const s of campSight(i, fr, front, 12)) open += s;
      if (open < Math.max(2, needSight / 4)) return false;
      const sight = campSight(i, fr, front, 4);
      if (sight.reduce((a, s) => a + s, 0) < needSight) return false;

      const toTrack = [-fr.fwdOut[0], 0, -fr.fwdOut[2]];
      const right = [-toTrack[2], 0, toTrack[0]];
      const yaw = Math.atan2(toTrack[0], toTrack[2]), away = yaw + Math.PI;
      const o0 = besideRoad(i, fr, front + 10.7);
      const spot = (along, z) => {
        const o = along * mirror, x = o0[0] + right[0] * o + toTrack[0] * z, zz = o0[1] + right[2] * o + toTrack[2] * z;
        return [x, sampleGroundHeight(x, zz), zz];
      };
      const stand = (o, z, face = yaw) => ({ pos: spot(o, z), yaw: face });
      claim(q, true);
      if (front > 11) views.push(siteRect(i, fr, 9, CAMP_L, front - 9, "view", owner));
      const put = (tag, o, z, half, turn = 0, opts = {}) => {
        const p = spot(o, z);
        return tryItem(tag, owner, p[0], p[2], yaw + turn * mirror, half, { seed: rdSeed(), relief: 1.2, gap: 0.05, ...opts });
      };

      const coaches = [], roofs = [], cloths = [];
      plan.coaches.forEach(([o, z, turn, long], slot) => {
        const isClassA = long === 1;
        const half = isClassA ? [4.1, 1.65, 1.25] : [3.2, 1.45, 1.25];
        const paletteIdx = Math.floor(rdRand() * 6), jitter = (rdRand() - 0.5) * 0.06, truck = rdRand() < 0.6;
        const body = put("coach", o, z, half, turn + jitter, { variant: slot, gap: 0.3, mass: isClassA ? 5500 : 2600 });
        if (!body) return;
        const cosY = Math.cos(body.yaw), sinY = Math.sin(body.yaw);
        // x along the coach, z out of its door side toward the road
        const beside = (x, zz) => [body.pos[0] + cosY * x * mirror + sinY * zz, body.pos[2] - sinY * x * mirror + cosY * zz];
        const hasRoofDeck = isClassA && roofs.length < plan.decks * 3;
        const extra = { seed: body.seed, relief: 1.2, gap: 0.05 };
        let p = beside(0.2, 2.40);
        const len = isClassA ? 2.6 : 2.05;
        cloths.push(itemRect(p[0], p[1], body.yaw, [len, 1.32, 1.23], owner));
        // Only the outer pole line is solid: the cloth hangs over people's heads.
        tryItem("awning", owner, p[0], p[1], body.yaw, [len, 1.32, 1.23], {
          ...extra, variant: paletteIdx, box: { dx: 0, dz: 1.12, half: [len, 1.25, 0.06] },
        });
        p = beside(-2.55, 3.85);
        tryItem("camp_flagpole", owner, p[0], p[1], body.yaw, [0.05, 3.1, 0.05], extra);
        let hasTruck = false;
        if (truck) {
          p = beside(-0.6, -3.1);
          hasTruck = Boolean(tryItem("pickup", owner, p[0], p[1], body.yaw + mirror * (0.1 - Math.PI / 2), [0.98, 0.9, 2.57], { ...extra, variant: paletteIdx }));
        }
        coaches.push({
          pos: [body.pos[0], body.pos[1], body.pos[2]], yaw: body.yaw, isClassA, hasRoofDeck, hasTruck,
          paletteIdx, seed: body.seed, item: body.index,
        });
        if (hasRoofDeck) {
          for (const x of [1.25, 0.1, -1.1]) {
            p = beside(x, 0.6);
            roofs.push({ pos: [p[0], body.pos[1] + 3.2, p[1]], yaw: body.yaw });
          }
        }
      });

      // Barrel, kettle or gas griddle: neighbouring camps never cook on the same kind
      // The cook line moves with the plan but is never mirrored: the cook keeps the raw meat on the same hand
      const line = (o) => plan.kitchen + mirror * o;
      const grill = put("grill", line(-3.1), 8.25, [0.55, 0.55, 0.35], 0, { variant: (k + track.S) % 3 });
      put("prep_table", line(-1.15), 8.1, [0.9, 0.45, 0.375]);
      put("serving_table", line(1.1), 8.1, [0.9, 0.45, 0.375]);
      put("cooler", line(3.1), 8.0, [0.37, 0.32, 0.21]);
      // The canopy covers the cook line; what a car meets first is its front row of poles.
      put("gazebo", line(1.05), 8.35, [2.3, 1.45, 1.6], 0, { box: { dx: 0, dz: 1.55, half: [2.3, 1.08, 0.05] } });
      const tables = [];
      for (const [o, z] of plan.tables) {
        const t = put("table", o, z, [0.95, 0.38, 0.75]);
        if (!t) continue;
        const seats = [];
        for (const so of [-0.5, 0.5]) seats.push(stand(o + so, z - 0.68), stand(o + so, z + 0.68, away));
        tables.push({ item: t.index, seats });
      }
      const chairs = [];
      for (let j = 0; j < 3; j++) {
        const o = plan.chairs + j * 0.9;
        if (put("camp_chair", o, 9.6, [0.28, 0.43, 0.28])) chairs.push(stand(o, 9.6));
      }
      put("bin", plan.bin, 9.6, [0.28, 0.45, 0.28]);
      for (let r = 0; r < 12; r++) put("rope_post", -13.2 + r * 2.4, 10.7, [0.05, 0.5, 0.05]);
      {
        const p = spot(...plan.pool);
        tryItem("paddling_pool", owner, p[0], p[2], yaw, [0.95, 0.19, 0.95], { seed: k * 7919 + track.S, variant: k % 3, relief: 0.5, gap: 0.15 });
      }
      plan.tents.forEach(([o, z, turn], j) => {
        const t = put("small_tent", o, z, [1.1, 0.65, 1.1], turn, { variant: j });
        if (t) cloths.push(itemRect(t.pos[0], t.pos[2], t.yaw, t.half, owner));
      });

      const camp = {
        pos: spot(0, 0), yaw, toTrack, right, coaches, seed: rdSeed(),
        id: k, idx: i, side: out, front, sight, plan: c % 4, mirror,
        stations: {
          cook: stand(line(-3.1), 7.58), helper: stand(line(-1.45), 7.45), server: stand(line(0.85), 7.45), host: stand(line(3.1), 7.45),
          grill: grill ? grill.index : -1,
          queue: [stand(line(2.3), 9.1, away), stand(line(1.5), 9.05, away), stand(line(0.8), 9.0, away), stand(line(0), 8.95, away)],
          tables, chairs,
          kids: plan.kids.map(([o, z]) => spot(o, z)),
          dog: { pos: spot(plan.dog, 8.3), r: 1.5 },
          bin: spot(plan.bin, 9.6),
          rope: { a: spot(-13.2, 10.7), b: spot(13.2, 10.7) },
          lane: { a: spot(-13.2, 9.7), b: spot(13.2, 9.7) },
          roofs,
        },
      };
      raceDaySites.rvCamps.push(camp);
      bringProps(camp, q, plan, spot, cloths);
      return true;
    };
    const MAX_CAMPS = 8;
    for (const pad of extPads) {
      if (raceDaySites.rvCamps.length < MAX_CAMPS) addCamp(at(pad.i), pad.side, pad.front + 0.4, 1.0, 6);
    }

    // (f) Stands down both sides of the start straight.
    for (const s of [mainStandOut, -mainStandOut]) {
      let wings = 0;
      for (const dir of [1, -1]) {
        const most = dir > 0 ? 2 : 4;
        for (let off = 14; off < 150 && Math.abs(kappa[at(dir * off)]) < 0.006 && wings < most; off += 2) {
          for (const [tiers, L] of [[10, 44], [8, 30]]) {
            if (planStand(at(dir * off), s, 11.5, L, tiers, "wing", 3)) {
              wings++;
              off += 16;
              break;
            }
          }
        }
      }
    }

    // Old tracks shaped no pads. Their land mostly falls away from the road, so take the levelest
    // places, at least 150 m of lap apart, before the corners fill up.
    const levelCamps = (most, maxSlope, needSight, apart) => {
      const sites = [];
      for (let i = 0; i < n; i += 4) {
        for (const side of [1, -1]) {
          const fr = sideFrame(i, side);
          for (const front of [9.7, 13, 18]) {
            let lo = Infinity, hi = -Infinity;
            for (const o of [-14, 1.5, 17]) {
              for (const lat of [0, 7, 14]) {
                const p = besideRoad(i, fr, front + lat, o);
                const h = sampleGroundHeight(p[0], p[1]);
                if (h < lo) lo = h;
                if (h > hi) hi = h;
              }
            }
            if (hi - lo <= maxSlope) sites.push({ i, side, front, bump: Math.floor((hi - lo) * 2) });
          }
        }
      }
      sites.sort((a, b) => a.bump - b.bump || a.front - b.front || a.i - b.i || a.side - b.side);
      for (const { i, side, front } of sites) {
        if (raceDaySites.rvCamps.length >= most) return;
        if (raceDaySites.rvCamps.some((c) => {
          const d = Math.abs(c.idx - i);
          return Math.min(d, n - d) * 2.5 < apart;
        })) continue;
        addCamp(i, side, front, maxSlope + 0.4, needSight);
      }
    };
    if (!extPads.length) levelCamps(6, 2.6, 10, 150);

    // (g) Terraces at the corners, sharpest first: outside where cars brake and turn in, then inside.
    const turns = guide.turns.slice().sort((a, b) => b.peak - a.peak);
    const lapLength = n * 2.5;
    const maxTerraces = Math.max(8, Math.min(14, Math.round(lapLength / 260)));
    let terraces = 0;
    const terraceAt = (places, side) => {
      for (const [tiers, L] of [[9, 38], [8, 28], [6, 18]]) {
        for (const i of places) {
          for (const front of [12, 15.5, 20]) if (planStand(at(i), side, front, L, tiers, "terrace")) return true;
        }
      }
      return false;
    };
    for (const inside of [false, true]) {
      for (const T of turns) {
        if (terraces >= maxTerraces) break;
        const side = insideSign(T.peakIdx) * (inside ? 1 : -1);
        if (terraceAt(inside ? [T.start - 12, T.end + 10, T.peakIdx] : [T.start - 6, T.peakIdx, T.start - 14, T.end + 4, T.end + 12], side)) terraces++;
      }
    }

    // (h) A second look for tracks with too few camps
    if (raceDaySites.rvCamps.length < 5) levelCamps(5, 2.6, 6, 110);
    if (raceDaySites.rvCamps.length < 3) levelCamps(3, 4.5, 3, 60);

    // (i) Old tracks carry no shaped banks, but the land may still rise beside the road.
    if (!extBanks.length) {
      fillGaps(40, 8, (i) => {
        for (const out of [1, -1]) {
          const fr = sideFrame(i, out);
          for (const toe of [11.5, 15, 20]) {
            const a = besideRoad(i, fr, toe), b = besideRoad(i, fr, toe + 9);
            const rise = sampleGroundHeight(b[0], b[1]) - sampleGroundHeight(a[0], a[1]);
            const count = banks.length;
            if (rise > 1.4 && rise < 4.5) splitBank(100 + i, i, out, toe, 26, 9, rise, 0.6);
            if (banks.length > count) return true;
          }
        }
        return false;
      });
    }

    // (j) Cars parked behind the stands, where the land is level enough.
    let parked = 0;
    for (const sd of standDefs) {
      if (sd.isMain || parked >= 24) continue;
      const fr = sideFrame(sd.idx, sd.out), cars = Math.min(6, Math.floor(sd.L / 3));
      const q = siteRect(sd.idx, fr, sd.front + sd.tiers * TIER_D + 6.5, cars * 2.7, 5.2, "parking", "parking:" + sd.id);
      if (!siteFree(q, 14, 1) || reliefOf(q).span > 1) continue;
      claim(q);
      for (let c = 0; c < cars; c++) {
        const p = rectPoint(q, (c - (cars - 1) / 2) * 2.7, 0);
        const s = rdSeed();
        if (s % 7 === 0) continue; // a free space here and there
        if (tryItem("parked_car", q.owner, p[0], p[1], Math.atan2(fr.fwdOut[0], fr.fwdOut[2]) + (s % 2 ? Math.PI : 0), [0.92, 0.72, 2.25], { seed: s, variant: s % 6 })) parked++;
      }
    }
  }

  // ------------------------------------------- 4. What the stands are made of
  for (const sd of standDefs) {
    const { base, th, sh, out, L, tiers, isMain } = sd;
    const { rightAlong: stRight, fwdOut: stOut } = buildingBasis(th, sh, out);
    const owner = "stand:" + sd.id;
    const depth = tiers * TIER_D;
    const topTierY = tiers * TIER_H;
    const bays = Math.max(2, Math.round(L / 10));
    const flagY = sd.roof ? topTierY + 3.55 + 3.4 - 0.15 : topTierY + 1.1;
    const mastZ = depth + 0.95;

    let minFootY = base[1];
    for (const dl of [-0.5, 0, 0.5]) {
      for (const dd of [0, depth + 1.0]) {
        const p = localToWorldBasis(stRight, stOut, base, dl * L, 0, dd);
        minFootY = Math.min(minFootY, sampleGroundHeight(p[0], p[2]));
      }
    }
    const skirtDepth = Math.min(14.0, Math.max(3.6, base[1] - minFootY + 1.5));
    sd.skirtDepth = skirtDepth;

    const flagStep = isMain ? 1 : Math.max(1, Math.floor(bays / 2));
    for (let b = 0; b <= bays; b += flagStep) {
      flagSites.push({
        p: localToWorldBasis(stRight, stOut, base, -L * 0.5 + (b / bays) * L, flagY, mastZ),
        poleH: 2.85,
        scale: isMain ? 1.12 : 0.92,
        colorHex: FLAG_PALETTE[(flagSites.length + (isMain ? 0 : 2)) % FLAG_PALETTE.length],
        isGround: false,
      });
    }

    // The front wall is a row of loose concrete panels: a hard enough hit pushes one in, and the
    // rigid steps behind them start 1.5 m further back.
    const standYaw = Math.atan2(stOut[0], stOut[2]);
    const panelCount = Math.max(2, Math.round((L + 0.3) / 6));
    const panelL = (L + 0.3) / panelCount;
    for (let k = 0; k < panelCount; k++) {
      const lx = -L * 0.5 - 0.15 + panelL * (k + 0.5);
      let foot = base[1] + 0.04;
      for (const u of [-0.5, 0, 0.5]) {
        const p = localToWorldBasis(stRight, stOut, base, lx + u * panelL, 0, -0.19);
        foot = Math.min(foot, sampleGroundHeight(p[0], p[2]));
      }
      const p = localToWorldBasis(stRight, stOut, base, lx, 0, -0.19);
      const item = addItem("stand_panel", owner, p[0], p[2], standYaw, [panelL * 0.5 - 0.02, (base[1] + 1.75 - foot) * 0.5, 0.19], {
        y: foot, variant: k, mass: Math.round(clamp(4000 * panelL / 6, 3500, 4500)),
      });
      sd.panelIds.push(registerItem(item));
    }
    const plinthBotY = 0.04 - skirtDepth;
    const standTopY = Math.max(5.2, topTierY + 2.2);
    const standHy = (standTopY - plinthBotY) * 0.5;
    const blockHz = (depth + 1.05 - 1.5) * 0.5;
    sd.blockId = addWorldCollider({
      kind: CK_CONCRETE,
      material: CM_CONCRETE,
      pos: localToWorldBasis(stRight, stOut, base, 0, (standTopY + plinthBotY) * 0.5, 1.5 + blockHz),
      yaw: standYaw,
      half: [L * 0.5 + 0.40, standHy, blockHz],
      owner,
    });
  }

  // From a bank, a camp or a corner stand to the apex they came to see: no mast, board, tree or rock in between.
  const wedges = [];
  {
    const apexOf = (i) => {
      let best = i, bestGap = 46;
      for (const T of guide.turns) {
        const d = Math.abs(T.peakIdx - i), gap = Math.min(d, n - d);
        if (gap < bestGap) { bestGap = gap; best = T.peakIdx; }
      }
      return best;
    };
    const wedge = (x, z, rx, rz, half, idx) => {
      const apex = track.center[apexOf(idx)];
      wedges.push([x - rx * half, z - rz * half, x + rx * half, z + rz * half, apex[0], apex[2]]);
    };
    for (const b of banks) wedge(b.base[0], b.base[2], b.th[0], b.th[2], b.L * 0.5, b.idx);
    for (const c of raceDaySites.rvCamps) {
      const { a, b } = c.stations.rope, len = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      wedge((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, (b[0] - a[0]) / len, (b[2] - a[2]) / len, len * 0.36, c.idx);
    }
    for (const sd of standDefs) if (sd.kind === "terrace") wedge(sd.base[0], sd.base[2], sd.th[0], sd.th[2], sd.L * 0.4, sd.idx);
  }
  const inSight = (x, z, pad) => {
    for (let k = 0; k < wedges.length; k++) if (nearTriangle(wedges[k], x, z, pad)) return true;
    return false;
  };

  // ------------------------------------------- 4a. Where the guard rails will run
  // Needed twice: masts, panels and flags stand behind them, and section 8 builds them round everything that stands by then.
  const lapStart = (() => { let k = 0; for (let i = 1; i < n; i++) if (Math.abs(kappa[i]) > Math.abs(kappa[k])) k = i; return k; })(); // in the tightest bend no rail is cut
  const planRails = () => {
    const spans = [];
    // Samples with spectators right behind the armco line: they get a rail through corners too.
    const guarded = { [-1]: new Uint8Array(n), 1: new Uint8Array(n) };
    const guard = (i, out, len) => {
      const reach = Math.ceil((len * 0.5 + 15) / 2.5);
      for (let k = -reach; k <= reach; k++) guarded[out][at(i + k)] = 1;
    };
    for (const sd of standDefs) guard(sd.idx, sd.out, sd.L);
    for (const b of banks) guard(b.idx, b.out, b.L);
    for (const c of raceDaySites.rvCamps) guard(c.idx, c.side, 34);
    for (const [i, out, len] of guardedMore) guard(i, out, len);
    for (const sign of [-1, 1]) {
      let run = [];
      let people = false;
      const flush = () => {
        const shortest = people ? 2 : 18;
        if (run.length) {
          const firstPt = run[0], lastPt = run[run.length - 1];
          const d = Math.hypot(firstPt[0] - lastPt[0], firstPt[1] - lastPt[1], firstPt[2] - lastPt[2]);
          // A panel or two squeezed in beside a tyre wall guards nothing the tyres do not
          const stray = d < 8 && run.every((pt) => !clearOfProps(pt[0], pt[2], 2.2));
          if (d >= shortest && !stray) {
            for (let pass = 0; pass < 2; pass++) {
              const nextPts = run.map((pt) => [pt[0], pt[1], pt[2]]);
              for (let j = 1; j < run.length - 1; j++) {
                const sx = 0.25 * run[j - 1][0] + 0.50 * run[j][0] + 0.25 * run[j + 1][0];
                const sz = 0.25 * run[j - 1][2] + 0.50 * run[j][2] + 0.25 * run[j + 1][2];
                const hit = groundHit(sx, sz);
                if (
                  hit && hit.face.normal.y >= APRON_COS &&
                  clearOfTrack(sx, sz, 7.9) && clearOfProps(sx, sz, people ? 0.35 : 2.0) && clearOfClaims(sx, sz, 0.5)
                ) {
                  nextPts[j] = [sx, hit.point.y, sz];
                }
              }
              run = nextPts;
            }
            for (let j = 1; j < run.length; j++) spans.push([run[j - 1], run[j]]);
          }
        }
        run = [];
        people = false;
      };
      const push = (px, pz, room, wanted, pitRail = false) => {
        const hit = groundHit(px, pz);
        if (!hit || hit.face.normal.y < APRON_COS || !clearOfTrack(px, pz, 8.1) || !clearOfProps(px, pz, room) || !clearOfClaims(px, pz, 0.6, pitRail)) return flush();
        const p = [px, hit.point.y, pz];
        const prev = run.length ? run[run.length - 1] : null;
        if (prev) {
          const mx = prev[0] + (p[0] - prev[0]) * 0.5;
          const my = prev[1] + (p[1] - prev[1]) * 0.5;
          const mz = prev[2] + (p[2] - prev[2]) * 0.5;
          const ground = groundHit(mx, mz);
          if (
            !ground || Math.abs(ground.point.y - my) > 0.14 ||
            Math.abs(p[1] - prev[1]) > 0.85 || !clearOfTrack(mx, mz, 8.1)
          ) {
            flush();
          }
        }
        run.push(p);
        if (wanted) people = true;
      };
      const pits = pitLane && sign === pitPlacement.sideOut;
      for (let k = 0, i = lapStart; k < n; i = at(lapStart + (k += (Math.abs(kappa[i]) > 0.002 ? 1 : 2)))) {
        const bend = Math.abs(kappa[i]), outside = sign !== insideSign(i);
        const f = frame(i);
        const dist = sign * (track.width[i] / 2 + 8.85);
        const px = f.c[0] + f.side[0] * dist;
        const pz = f.c[2] + f.side[2] * dist;
        // Beside the pits the rail follows the far side of their lane
        const lane = pits && (i <= pitLane.exitTrackIdx || i >= pitLane.entryTrackIdx);
        // The outside of a bend is closed wherever the track has no tyres; the inside stays open where cars are slow
        const closed = guarded[sign][i] || (outside && bend > RAIL_KAPPA);
        if (lane || bend > (closed ? 0.06 : 0.022)) {
          flush();
          continue;
        }
        push(px, pz, closed ? 0.35 : 2.2, closed);
      }
      flush();
      if (pits) for (const route of [pitLane.exit, pitLane.entry]) {
        const { base, th0, fwdOut } = pitPlacement;
        for (const { along, rail } of route.sections) {
          const x = base[0] + th0[0] * along + fwdOut[0] * rail;
          const z = base[2] + th0[2] * along + fwdOut[2] * rail;
          push(x, z, .35, true, true);
        }
        flush();
      }
    }
    // Where one run begins a few steps past the end of another, as beside the lane into the pits, they are one rail
    const lines = [];
    for (const sp of spans) if (lines.length && lines[lines.length - 1][lines[lines.length - 1].length - 1][1] === sp[0]) lines[lines.length - 1].push(sp); else lines.push([sp]);
    const toward = (p, q) => { const x = q[0] - p[0], z = q[2] - p[2], l = Math.sqrt(x * x + z * z) || 1; return [x / l, z / l, l]; };
    for (let a = 0; a < lines.length; a++) for (let b = 0; b < lines.length; b++) {
      if (a === b || !lines[a].length || !lines[b].length) continue;
      const last = lines[a][lines[a].length - 1], first = lines[b][0], p = last[1], q = first[0], way = toward(p, q), u = toward(...last), v = toward(...first);
      if (way[2] > 6.5 || way[0] * u[0] + way[1] * u[1] < 0.8 || way[0] * v[0] + way[1] * v[1] < 0.8) continue;
      const mx = (p[0] + q[0]) * 0.5, mz = (p[2] + q[2]) * 0.5, ground = groundHit(mx, mz);
      if (!ground || Math.abs(ground.point.y - (p[1] + q[1]) * 0.5) > 0.14 || !clearOfTrack(mx, mz, 8.1) || !clearOfProps(mx, mz, 0.35) || !clearOfClaims(mx, mz, 0.6)) continue;
      lines[a].push([p, q], ...lines[b]);
      lines[b] = [];
      b = -1; // and what follows on that
    }
    return lines.flat();
  };

  const plannedWalls = barrierReach(track, props ? planRails().map(([a, b]) => [a[0], a[2], b[0], b[2]])
    .concat(propRects.map((q) => { const [a, b] = [rectPoint(q, -q.hx, 0), rectPoint(q, q.hx, 0)]; return [a[0], a[1], b[0], b[1]]; })) : []).wall;
  /** Metres from the edge of the road to the barrier at station i, 0 where a car could get past it on its way along the lap. */
  const barrierAt = (i, sign) => {
    let far = 0, holes = 0;
    for (let k = -6; k <= 2; k++) {
      const j = at(i + k), d = plannedWalls[sign > 0 ? 0 : 1][j] - track.width[j] * 0.5;
      if (d > 20) { if (k > -3 || ++holes > 1) return 0; } else far = Math.max(far, d);
    }
    return far;
  };

  // ------------------------------------------- 4b. Floodlight masts
  const mastSites = [];
  {
    const mastCount = Math.max(16, Math.round(n / 24));
    // Every mast stands behind a rail, a tyre wall or a wall, a little up or down the road or on the other side if need be.
    const mastPlaces = [];
    for (const shift of [0, 3, -3, 6, -6, 9, -9]) mastPlaces.push([shift, true]);
    for (const shift of [0, 3, -3, 6, -6]) mastPlaces.push([shift, false]); // nowhere behind one: it gets a rail of its own
    const put = (idx, sgn, extra, room) => {
      const f = frame(idx), dist = track.width[idx] * 0.5 + extra;
      const px = f.c[0] + f.side[0] * sgn * dist;
      let py = groundY;
      const pz = f.c[2] + f.side[2] * sgn * dist;
      if (!clearOfTrack(px, pz, 9.9) || !clearOfBuildings(px, pz, 1.4) || !clearOfProps(px, pz, room) || inSight(px, pz, 1.6)) return null;
      const hit = groundHit(px, pz);
      if (hit) {
        if (Math.abs(hit.face.normal.y) < APRON_COS) return null;
        py = hit.point.y;
      }
      const ttx = f.c[0] - px, ttz = f.c[2] - pz;
      const ttLen = Math.hypot(ttx, ttz) || 1;
      const toTrack = [ttx / ttLen, 0, ttz / ttLen];
      return { p: [px, py, pz], toTrack, yaw: Math.atan2(toTrack[0], toTrack[2]), colliderId: 0 };
    };
    for (let k = 0; k < mastCount; k++) {
      const idx0 = Math.floor((n * (k + 0.25)) / mastCount) % n;
      const prefSide = k % 2 === 0 ? -insideSign(idx0) : insideSign(idx0);
      let placed = null;
      for (const [shift, covered] of mastPlaces) {
        const idx = at(idx0 + shift);
        for (const sgn of [prefSide, -prefSide]) {
          const front = covered ? barrierAt(idx, sgn) : 0;
          if (covered && !front) continue;
          for (const extra of covered ? [2.2, 3.6, 5.2, 7.6] : [12.5, 16.5, 11.1]) {
            if (!placed && front + extra < 24) placed = put(idx, sgn, front + extra, covered ? 1.4 : 4.4);
          }
          if (!placed) continue;
          if (!covered) guardedMore.push([idx, sgn, 6]);
          break;
        }
        if (placed) break;
      }
      if (placed) {
        mastSites.push(placed);
        claim(makeRect(placed.p[0], placed.p[2], 1, 0, 0.9, 0.9, "mast", ""));
      }
    }
    for (let k = 0; k < mastSites.length; k++) {
      const st = mastSites[k];
      st.colliderId = registerItem(addItem("floodlight", "", st.p[0], st.p[2], st.yaw, [0.62, 4.5, 0.62], { y: st.p[1], variant: k }));
    }
  }

  // ------------------------------------------- 4c. Marshal posts, ground flagpoles & windsock
  const marshalSites = [];
  {
    const panelIndices = [];
    for (const z of zones) {
      if (panelIndices.length >= 6) break;
      const idx = (z.start - 5 + n) % n;
      const far = panelIndices.every((pi) => {
        const d = Math.abs(idx - pi);
        return Math.min(d, n - d) > 36;
      });
      if (far) panelIndices.push(idx);
    }
    for (const fallback of [Math.floor(n * 0.12), Math.floor(n * 0.52), Math.floor(n * 0.78)]) {
      if (panelIndices.length >= 8) break;
      if (panelIndices.every((pi) => Math.min(Math.abs(fallback - pi), n - Math.abs(fallback - pi)) > 36)) {
        panelIndices.push(fallback);
      }
    }

    let count = 0;
    for (let pi = 0; pi < panelIndices.length; pi++) {
      // Light panel, marshal and flag stand behind the barrier. Where there is none within reach, they get a rail.
      const idx0 = panelIndices[pi], out = -insideSign(idx0);
      /** A free place behind the barrier near station i: [x, y, z, station]. */
      const behind = (i, shifts, extras, room, near) => {
        for (const open of [false, true]) for (const shift of shifts) {
          const j = at(i + shift), front = !props ? near : open ? 8.85 : barrierAt(j, out); // the oldest circuits have no barriers here
          if (!front) continue;
          const f = frame(j);
          for (const extra of extras) {
            const d = (track.width[j] * 0.5 + front + extra) * out, x = f.c[0] + f.side[0] * d, z = f.c[2] + f.side[2] * d, hit = groundHit(x, z);
            if (props && (!hit || Math.abs(hit.face.normal.y) < APRON_COS)) continue;
            if (!clearOfTrack(x, z, Math.min(front, 8)) || !clearOfClaims(x, z, room) || !rectClearOfProps(makeRect(x, z, 1, 0, 0.3, 0.3, "", ""), 0.35)) continue;
            if (open) guardedMore.push([j, out, 6]);
            return [x, hit ? hit.point.y : f.c[1] + f.side[1] * d, z, j];
          }
        }
        return null;
      };
      const spot = behind(idx0, [0, -2, 2, -4, 4, -6, 6, -8, 8, -11, 11, -14, 14], [0.95, 1.7, 2.4], 0.8, 2.25);
      if (!spot) continue;
      const [px, py, pz, idx] = spot, f = frame(idx);

      const tLenH = Math.hypot(f.t[0], f.t[2]) || 1;
      const tx0 = f.t[0] / tLenH, tz0 = f.t[2] / tLenH;
      const ang = out * 0.18;
      const cosA = Math.cos(ang), sinA = Math.sin(ang);
      // applyAxisAngle(upY, ang): x' = x*cos + z*sin, z' = -x*sin + z*cos
      const ax = tx0 * cosA + tz0 * sinA;
      const az = -tx0 * sinA + tz0 * cosA;
      const ahead = [ax, 0, az];
      const across = [az, 0, -ax];
      const mYaw = Math.atan2(ax, az);
      const mCid = registerItem(addItem("marshal_post", "", px, pz, mYaw, [0.52, 1.45, 0.22], { y: py, variant: count }));
      const away = across[0] * f.side[0] * out + across[2] * f.side[2] * out > 0 ? 1 : -1;
      marshalSites.push({
        index: count,
        p: [px, py, pz],
        ahead,
        across,
        away, // which way of "across" leads away from the road
        yaw: mYaw,
        colliderId: mCid,
      });
      count++;
      // With room for the marshal beside it, and none taken from the rail in front
      claim(makeRect(px + ax * 0.8 + across[0] * away * 0.75, pz + az * 0.8 + across[2] * away * 0.75, ax, az, 1.5, 0.8, "post", ""));

      const flag = behind(at(idx - 2), [0, -1, 5, -2, 6, -3, 7], [1.2, 2.0, 2.8], 0.6, 3.6);
      if (flag) {
        const [fpx, fpy, fpz] = flag;
        claim(makeRect(fpx, fpz, 1, 0, 0.3, 0.3, "post", ""));
        flagSites.push({
          p: [fpx, fpy, fpz],
          poleH: 4.35,
          scale: 0.95,
          colorHex: FLAG_PALETTE[(count + 3) % FLAG_PALETTE.length],
          isGround: true,
          colliderId: 0,
        });
      }
    }
  }

  // Ground flagpole colliders (matching ambience.js order right after marshal posts)
  const windYaw = 0.62;
  for (let i = 0; i < flagSites.length; i++) {
    const site = flagSites[i];
    if (site.isGround) {
      site.colliderId = registerItem(addItem("flag_pole", "", site.p[0], site.p[2], windYaw, [0.16, site.poleH * 0.45, 0.16], { y: site.p[1], variant: i }));
    }
  }

  if (pitWindsockSite) {
    const [wx, wy, wz] = pitWindsockSite.p;
    pitWindsockSite.colliderId = registerItem(addItem("windsock", "pit", wx, wz, windYaw, [0.18, 2.8, 0.18], { y: wy }));
  }

  // Vehicles, booths, tables and the rest that can be shoved around
  registerItems((item) => ITEM_SOLID[item.tag][0] === COLLIDER_KIND.MOVABLE);

  // ------------------------------------------- 5b. People along the armco
  // Two or three rows on foot, wherever the lap is still empty and a barrier stands in front.
  {
    const fenced = (i) => {
      const s = Math.min(i, n - i);
      return Math.abs(kappa[i]) <= 0.0125 && s >= 11;
    };
    fillGaps(22, 48, (i) => {
      const inSide = insideSign(i);
      for (const L of [30, 20, 12]) {
        const reach = Math.ceil(L / 5);
        let ok = true;
        for (let k = -reach; k <= reach; k++) ok &&= fenced(at(i + k));
        if (!ok) continue;
        for (const out of [-inSide, inSide]) {
          for (const rows of [3, 2, 1]) {
            const fr = sideFrame(i, out);
            const q = siteRect(i, fr, 10.15, L, rows * 0.8 + 0.5, "rail", "rail:" + railCrowds.length);
            if (!siteFree(q, 9.95, 0.8)) continue;
            let level = true;
            for (const u of [-0.5, 0, 0.5]) {
              const a = besideRoad(i, fr, 10.4, u * L), b = besideRoad(i, fr, 10.4 + rows * 0.8, u * L);
              if (Math.abs(sampleGroundHeight(a[0], a[1]) - sampleGroundHeight(b[0], b[1])) > 0.22 * rows) level = false;
            }
            if (!level || sightShare(i, fr, 10.4, L, 1.6) < 0.5) continue;
            const p = besideRoad(i, fr, 10.4);
            railCrowds.push({
              id: railCrowds.length, idx: i, side: out, base: [p[0], sampleGroundHeight(p[0], p[1]), p[1]],
              th: fr.th, sh: fr.sh, out, L, rows,
            });
            claim(q, true);
            return true;
          }
        }
      }
      return false;
    });
  }

  // ------------------------------------------- 5c. The town around a street circuit
  const city = track.ext?.character === "street"
    ? planCity({
        track, n, seed, biome, kappa, claims, views, items, standDefs, banks, railCrowds, raceDaySites,
        makeRect, rectGap, rectDistance, rectPoint, rectClearOf, rectClearOfProps, rectClearOfRoad, siteFree, claim,
        sideFrame, besideRoad, siteRect, reliefOf, seesRoad, at, insideSign, distToTrackXZ,
        groundHit, sampleGroundHeight, solidRects, KIND: COLLIDER_KIND, MAT: COLLIDER_MAT,
      })
    : null;

  // ------------------------------------------- 5. Trees, rock and service roads
  const conifers = [], broads = [], woodland = [], woodlandBroad = [];
  const moabValleySage = [];
  const tryTree = (px, pz, scaleMin, scaleSpan, distant = false, broadShare = null) => {
    let py = groundY;
    if (!clearOfTrack(px, pz, distant ? 20 : 11.8)) return;
    if (!clearOfBuildings(px, pz, 3.4)) return; // room for the crown
    if (!clearOfProps(px, pz, 2.2) || inSight(px, pz, 1.5)) return;
    const hit = groundHit(px, pz);
    if (hit) {
      if (Math.abs(hit.face.normal.y) < APRON_COS) return;
      py = hit.point.y;
    }
    const baseScale = scaleMin + rand() * scaleSpan;
    const isDesert = biome === "moab" || ridge;
    const entry = isDesert
      ? {
          p: [px, py, pz],
          slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
          scale: baseScale * (0.46 + rand() * 0.32),
          stretchY: 0.52 + rand() * 0.20,
          rot: rand() * Math.PI * 2,
          leanX: (rand() - 0.5) * 0.18,
          leanZ: (rand() - 0.5) * 0.18,
        }
      : {
          p: [px, py, pz],
          slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
          scale: baseScale,
          stretchY: 0.92 + rand() * 0.28,
          rot: rand() * Math.PI * 2,
          leanX: (rand() - 0.5) * 0.08,
          leanZ: (rand() - 0.5) * 0.08,
        };
    if (isDesert) {
      const isJuniper = rand() < 0.85;
      if (distant) (isJuniper ? woodlandBroad : woodland).push(entry);
      else (isJuniper ? broads : conifers).push(entry);
    } else if (broadShare !== null) {
      const isBroad = rand() < broadShare;
      (distant ? (isBroad ? woodlandBroad : woodland) : (isBroad ? broads : conifers)).push(entry);
    } else if (distant) {
      woodland.push(entry);
    } else {
      (rand() < (club ? 0.46 : 0.74) ? conifers : broads).push(entry);
    }
  };

  // The land out to its edge
  const street = track.ext?.character === "street";
  const dry = biome === "moab" || ridge;
  const noise = landNoise((baseSeed ^ 0x2f6e2b1) >>> 0);
  const gathered = claims.filter((q) => PEOPLE_KINDS.has(q.kind));
  /** 0 beside people and buildings, 1 well away from them: woods keep off the ground they use and look over. */
  const openShare = (x, z) => {
    let share = 1;
    for (let k = 0; k < gathered.length; k++) {
      const q = gathered[k], dx = x - q.cx, dz = z - q.cz, reach = q.rad + 32;
      if (dx * dx + dz * dz > reach * reach) continue;
      const d = rectDistance(q, x, z);
      if (d < 32) share = Math.min(share, smoothstep01(4, 32, d));
    }
    return share;
  };
  /** How much of the ground stands under trees, 0..1. steep = rise over run: slopes carry more wood. */
  const woodShare = (x, z, steep = 0) => {
    const v = noise(x, z, 210) * 0.46 + noise(x + 517, z - 233, 84) * 0.34 + noise(x - 91, z + 611, 33) * 0.20;
    const edge = WOOD_COVER[biome] + (street ? 0.05 : 0) - Math.min(0.15, steep * 0.6);
    return smoothstep01(edge - 0.045, edge + 0.045, v);
  };
  /** Share of broadleaf trees: whole groves of them, and more at the edge of a wood than inside it. */
  const broadShare = (x, z, wood) => {
    const grove = noise(x + 1300, z - 700, 76), least = street ? 0.40 : biome === "eifel" ? 0.50 : 0.60;
    return 0.06 + 0.90 * smoothstep01(least, least + 0.10, grove + (1 - wood) * 0.07);
  };
  const formations = [], farms = [], paths = [], yards = [];
  const landRocks = [];
  let nearPath = () => false;
  let gapAt = null; // m from a place to the road edge, coarse, large when far
  if (terrain) {
    const landRand = groveRandom((baseSeed ^ 0x6d2b79f5) >>> 0);
    const R = maxR + gisRInOffset + 14, side = Math.ceil((2 * R) / LAND_CELL) + 1, count = side * side;
    const x0 = cx - R, z0 = cz - R;
    const nodeAt = (x, z) => (
      clamp(Math.round((z - z0) / LAND_CELL), 0, side - 1) * side + clamp(Math.round((x - x0) / LAND_CELL), 0, side - 1)
    );
    const colX = new Float64Array(count), rowZ = new Float64Array(count);
    for (let b = 0, k = 0; b < side; b++) for (let a = 0; a < side; a++, k++) { colX[k] = x0 + a * LAND_CELL; rowZ[k] = z0 + b * LAND_CELL; }
    const nodeX = (k) => colX[k], nodeZ = (k) => rowZ[k];
    const FAR = 1000;
    const gap = new Float32Array(count).fill(FAR);
    const span = Math.ceil((TREE_REACH + 22) / LAND_CELL);
    for (let k = 0; k < trackHalfN; k += 2) {
      const tx = trackFlatX[k], tz = trackFlatZ[k], hw = trackFlatHW[k];
      const ix = Math.round((tx - x0) / LAND_CELL), iz = Math.round((tz - z0) / LAND_CELL);
      for (let b = Math.max(0, iz - span); b <= Math.min(side - 1, iz + span); b++) {
        const dz = z0 + b * LAND_CELL - tz;
        for (let a = Math.max(0, ix - span); a <= Math.min(side - 1, ix + span); a++) {
          const dx = x0 + a * LAND_CELL - tx, d = Math.sqrt(dx * dx + dz * dz) - hw;
          if (d < gap[b * side + a]) gap[b * side + a] = d;
        }
      }
    }
    gapAt = (x, z) => gap[nodeAt(x, z)];
    const land = new Float32Array(count), steep = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const x = nodeX(k), z = nodeZ(k), r2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
      land[k] = r2 < terrain.r1 * terrain.r1 ? sampleGroundHeight(x, z) : groundY;
    }
    for (let b = 1; b < side - 1; b++) {
      for (let a = 1; a < side - 1; a++) {
        const k = b * side + a, u = land[k + 1] - land[k - 1], v = land[k + side] - land[k - side];
        steep[k] = Math.sqrt(u * u + v * v) / (2 * LAND_CELL);
      }
    }
    const inLand = (x, z, r) => (x - cx) * (x - cx) + (z - cz) * (z - cz) < r * r;

    // (a) Sandstone: fins in parallel groups, buttes, ledges and bald domes. None may stand where a car
    // that misses its braking point goes, nor between people and the stretch of road they watch.
    const straightOn = [];
    for (const T of guide.turns) {
      for (const i of [at(T.start - 1), at(Math.round((T.start + T.peakIdx) / 2))]) {
        const c = track.center[i], t = track.tangent[i], l = Math.hypot(t[0], t[2]) || 1;
        straightOn.push(makeRect(c[0] + (t[0] / l) * 56, c[2] + (t[2] / l) * 56, t[0] / l, t[2] / l, 58, 15, "runoff", ""));
      }
    }
    const runsOff = (x, z, pad) => straightOn.some((q) => {
      const dx = x - q.cx, dz = z - q.cz, rr = q.rad + pad;
      return dx * dx + dz * dz < rr * rr && rectDistance(q, x, z) < pad;
    });
    if (dry) {
      const eyes = [];
      const watch = (x, z, idx) => {
        for (let k = -48; k <= 48; k += 12) {
          const c = track.center[at(idx + k)];
          eyes.push([x, z, c[0], c[2]]);
        }
      };
      for (const sd of standDefs) watch(sd.base[0], sd.base[2], sd.idx);
      for (const b of banks) watch(b.base[0], b.base[2], b.idx);
      for (const c of raceDaySites.rvCamps) watch(c.pos[0], c.pos[2], c.idx);
      const place = (kind, x, z, yaw, hx, hz, h) => {
        const q = makeRect(x, z, Math.cos(yaw), -Math.sin(yaw), hx, hz, "rock", "");
        const free = gapAt(x, z);
        const near = free < q.rad + 40;
        if (near && !rectClearOfRoad(q, kind === "fin" || kind === "butte" ? 34 : 24)) return false;
        if (!inLand(x, z, maxR + gisRInOffset + 26)) return false;
        if (!rectClearOf(claims, q, 7) || !rectClearOf(straightOn, q, 2) || !rectClearOfProps(q, 4)) return false;
        for (const e of eyes) if (lineHitsRect(q, e[0], e[1], e[2], e[3], 3)) return false;
        let lo = Infinity, hi = -Infinity;
        for (const [u, v] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
          const p = rectPoint(q, u * hx, v * hz), y = inLand(p[0], p[1], terrain.r1) ? sampleGroundHeight(p[0], p[1]) : groundY;
          if (y < lo) lo = y;
          if (y > hi) hi = y;
        }
        if (hi - lo > h * 0.75) return false;
        const f = { kind, x, z, yaw, hx, hz, h, lo, hi, gap: near ? 0 : free, seed: Math.floor(landRand() * 1e9), bodies: null };
        f.bodies = rockBodies(f);
        formations.push(f);
        claims.push(q);
        return true;
      };
      const STEP = 86;
      for (let gz = cz - R; gz < cz + R; gz += STEP) {
        for (let gx = cx - R; gx < cx + R; gx += STEP) {
          const x = gx + landRand() * STEP * 0.8, z = gz + landRand() * STEP * 0.8;
          const pick = landRand(), a = landRand(), b = landRand(), c = landRand();
          if (!inLand(x, z, R)) continue;
          const wild = noise(x + 900, z + 77, 190), free = gapAt(x, z);
          if (free < 34 || pick > 0.10 + 1.1 * smoothstep01(0.42, 0.66, wild)) continue;
          const tall = clamp((free - 20) / 60, 0.3, 1), wide = free > 90 ? 1.35 : 1;
          const strike = noise(x - 400, z + 1200, 620) * Math.PI * 1.6;
          const sort = noise(x + 60, z - 1500, 240) + (a - 0.5) * 0.34;
          if (sort > 0.54) {
            const hx = (17 + b * 24) * wide, h = (12 + c * 17) * tall;
            const across = [Math.sin(strike), Math.cos(strike)], along = [Math.cos(strike), -Math.sin(strike)];
            let lane = 0;
            for (let j = 0; j < 4; j++) {
              const hz = 3.4 + landRand() * 3.4, l = hx * (0.6 + landRand() * 0.5), slide = (landRand() - 0.5) * 22;
              place("fin", x + across[0] * (lane + hz) + along[0] * slide, z + across[1] * (lane + hz) + along[1] * slide,
                strike + (landRand() - 0.5) * 0.07, l, hz, h * (0.7 + landRand() * 0.45));
              lane += hz * 2 + 8.5 + landRand() * 7;
              if (landRand() < 0.3) break;
            }
          } else if (sort > 0.42) {
            const hx = (11 + b * 15) * (0.6 + 0.4 * tall) * wide;
            place("butte", x, z, a * Math.PI, hx, hx * (0.7 + c * 0.28), (17 + c * 30) * tall * wide);
          } else if (sort > 0.27) {
            place("ledge", x, z, strike + (a - 0.5) * 0.5, 11 + b * 20, 7 + c * 9, 2.8 + a * 4.4);
          } else {
            const hx = (12 + b * 17) * wide;
            place("dome", x, z, a * Math.PI, hx, hx * (0.6 + c * 0.3), 3.6 + c * 5);
          }
        }
      }
    }

    // (b) A farm or two out in the fields (a windpump in the desert), as far from the road as cars never get.
    for (let tries = 0; tries < 260 && farms.length < (dry ? 1 : 3); tries++) {
      const ang = landRand() * Math.PI * 2, r = Math.sqrt(landRand()) * (terrain.r1 - 34);
      const x = cx + Math.cos(ang) * r, z = cz + Math.sin(ang) * r, k = nodeAt(x, z);
      if (gap[k] < 94 || steep[k] > 0.12) continue;
      if (woodShare(x, z, steep[k]) > 0.35 || farms.some((f) => Math.hypot(f.x - x, f.z - z) < 230)) continue;
      const yaw = noise(x, z, 400) * Math.PI * 2;
      const q = makeRect(x, z, Math.cos(yaw), -Math.sin(yaw), 15, 12, "farm", "");
      const ground = reliefOf(q, 6);
      if (ground.span > 2.2 || !rectClearOf(claims, q, 8)) continue;
      farms.push({ x, z, yaw, lo: ground.lo, hi: ground.hi, seed: Math.floor(landRand() * 1e9) });
      claims.push(q);
      gathered.push(q);
    }

    // (c) Service roads: every stand, camp and farm is tied to one gate at the edge of the land, along
    // the ground that costs least to build on. What the lap closes in gets a road net of its own.
    {
      const cost = new Uint8Array(count);
      for (let k = 0; k < count; k++) {
        if (gap[k] < 13.5 || steep[k] > 0.5 || !inLand(nodeX(k), nodeZ(k), R)) continue;
        const wander = noise(nodeX(k), nodeZ(k), 70);
        const rim = inLand(nodeX(k), nodeZ(k), terrain.r1 - 10) ? 0 : 9;
        cost[k] = Math.min(88, 9 + steep[k] * 70 + wander * 9 + (gap[k] < 24 ? 5 : 0) + rim);
      }
      const steps = [[1, 10], [-1, 10], [side, 10], [-side, 10], [side + 1, 14], [-side - 1, 14], [side - 1, 14], [1 - side, 14]];
      const shut = new Uint8Array(count); // one bit per step that would cut through something built
      for (const q of claims) {
        const reach = Math.ceil((q.rad + ROAD_ROOM) / LAND_CELL) + 1, c = nodeAt(q.cx, q.cz), a0 = c % side, b0 = Math.floor(c / side);
        for (let b = Math.max(1, b0 - reach); b <= Math.min(side - 2, b0 + reach); b++) {
          for (let a = Math.max(1, a0 - reach); a <= Math.min(side - 2, a0 + reach); a++) {
            const k = b * side + a;
            if (!cost[k]) continue;
            if (rectDistance(q, nodeX(k), nodeZ(k)) < ROAD_ROOM) cost[k] = 0;
            else for (let j = 0; j < 8; j += 2) {
              const m = k + steps[j][0]; // steps go in pairs, there and back
              if (!(shut[k] & (1 << j)) && lineHitsRect(q, nodeX(k), nodeZ(k), nodeX(m), nodeZ(m), ROAD_ROOM)) {
                shut[k] |= 1 << j;
                shut[m] |= 2 << j;
              }
            }
          }
        }
      }
      const nearClaims = pointBuckets(claims.map((q) => q.cx), claims.map((q) => q.cz), 32);
      const maxClaim = claims.reduce((most, q) => Math.max(most, q.rad), 0);
      /** Would a road from a to b cut through something built, or come close to the circuit? */
      const blocked = (ax, az, bx, bz) => {
        const l = Math.hypot(bx - ax, bz - az);
        if (nearClaims((ax + bx) / 2, (az + bz) / 2, l / 2 + maxClaim + ROAD_ROOM, (i) => lineHitsRect(claims[i], ax, az, bx, bz, ROAD_ROOM))) return true;
        for (let u = 0, m = Math.max(1, Math.ceil(l / 7)); u <= m; u++) {
          const x = ax + ((bx - ax) * u) / m, z = az + ((bz - az) * u) / m;
          if (gapAt(x, z) < 26 && !clearOfTrack(x, z, 12)) return true;
        }
        return false;
      };
      const roomAt = (x, z) => {
        let room = 9;
        nearClaims(x, z, maxClaim + room, (i) => { room = Math.min(room, rectDistance(claims[i], x, z)); return false; });
        return room;
      };
      // Where the roads lead: the first of the given places that a free node can be reached from in a straight line
      const ends = [], goals = [];
      const goTo = (...places) => {
        let best = -1, bestD = 1e9, spot = null;
        for (const [x, z] of places) {
          const c = nodeAt(x, z), free = clearOfTrack(x, z, 12) && roomAt(x, z) >= ROAD_ROOM;
          for (let b = -3; b <= 3; b++) {
            for (let a = -3; a <= 3; a++) {
              const k = c + b * side + a;
              if (k < 0 || k >= count || !cost[k]) continue;
              const kx = nodeX(k), kz = nodeZ(k), d = Math.hypot(kx - x, kz - z);
              if (d >= bestD && (spot || !free)) continue; // a place that can be reached beats a nearer node
              const open = free && !blocked(x, z, kx, kz);
              if (open || (!spot && d < bestD)) { bestD = d; best = k; spot = open ? [x, z] : null; }
            }
          }
          if (spot) break;
        }
        if (best >= 0) { ends.push(best); goals.push(spot); }
      };
      if (pitPlacement) {
        const { base, fwdOut, pitDepth } = pitPlacement;
        goTo(...[9, 14, 20].map((d) => [base[0] + fwdOut[0] * (pitDepth + d), base[2] + fwdOut[2] * (pitDepth + d)]));
      }
      for (const sd of standDefs) {
        // Behind the stand, or behind the cars parked there
        goTo(...[[9, 0], [16.5, 0], [9, 0.3], [9, -0.3], [16.5, 0.4], [16.5, -0.4]].map(([back, along]) => {
          const d = (sd.tiers * TIER_D + back) * sd.out, l = sd.L * along;
          return [sd.base[0] + sd.sh[0] * d + sd.th[0] * l, sd.base[2] + sd.sh[2] * d + sd.th[2] * l];
        }));
      }
      for (const c of raceDaySites.rvCamps) goTo(...[13, 17].map((d) => [c.pos[0] - c.toTrack[0] * d, c.pos[2] - c.toTrack[2] * d]));
      for (const f of raceDaySites.fanZones) goTo(...[14, 19].map((d) => [f.pos[0] + f.fwdOut[0] * d, f.pos[2] + f.fwdOut[2] * d]));
      for (const b of banks) {
        if (b.id > 0 && banks[b.id - 1].group === b.group && banks[b.id + 1]?.group === b.group) continue; // both ends of a long bank
        goTo(...[7, 12].map((back) => {
          const d = (b.depth + back) * b.out;
          return [b.base[0] + b.sh[0] * d, b.base[2] + b.sh[2] * d];
        }));
      }
      for (const f of farms) goTo([f.x + Math.sin(f.yaw) * 17, f.z + Math.cos(f.yaw) * 17]);

      // Past the grid nodes: one point for every place served, and one where the way in comes over the hills
      const total = count + ends.length + 1, outside = total - 1;
      const dist = new Int32Array(count).fill(1 << 30), from = new Int32Array(total).fill(-1);
      const flood = (start) => {
        const queue = Array.from({ length: 128 }, () => []);
        let waiting = 1;
        dist[start] = 0;
        queue[0].push(start);
        for (let d = 0; waiting > 0; d++) {
          const now = queue[d & 127];
          for (let j = 0; j < now.length; j++) {
            const k = now[j];
            waiting--;
            if (dist[k] !== d) continue;
            for (let j = 0; j < 8; j++) {
              const [s, w] = steps[j], m = k + s;
              if (m < 0 || m >= count || !cost[m] || shut[k] & (1 << j)) continue;
              const dm = d + Math.floor((cost[m] * w) / 10);
              if (dm < dist[m]) {
                dist[m] = dm;
                from[m] = k;
                queue[dm & 127].push(m);
                waiting++;
              }
            }
          }
          now.length = 0;
        }
      };
      // The gate: the free node on the rim nearest to the main stand
      const home = standDefs[0]?.base ?? track.center[0];
      let gate = -1, gateD = Infinity;
      for (let k = 0; k < 360; k += 5) {
        const a = (k * Math.PI) / 180, x = cx + Math.cos(a) * (R - 16), z = cz + Math.sin(a) * (R - 16), m = nodeAt(x, z);
        const d = Math.hypot(x - home[0], z - home[2]);
        if (cost[m] && d < gateD) { gateD = d; gate = m; }
      }
      const px = new Float64Array(total), pz = new Float64Array(total);
      for (let k = 0; k < count; k++) { px[k] = nodeX(k); pz[k] = nodeZ(k); }
      goals.forEach((g, j) => { if (g) [px[count + j], pz[count + j]] = g; });
      if (gate >= 0) {
        flood(gate);
        const far = (R + 60) / Math.hypot(px[gate] - cx, pz[gate] - cz);
        px[outside] = cx + (px[gate] - cx) * far;
        pz[outside] = cz + (pz[gate] - cz) * far;
        if (!blocked(px[gate], pz[gate], px[outside], pz[outside])) from[gate] = outside;
      }
      for (const e of ends) if (from[e] < 0 && dist[e] > 0) flood(e);

      // Nearest places first; the next lane joins the first road it comes close to instead of running beside it.
      const next = new Int32Array(total).fill(-1), traffic = new Int32Array(total), used = [], lines = [];
      const joins = [];
      for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) if ((a || b) && a * a + b * b <= 10) joins.push([a, b, a * a + b * b]);
      joins.sort((p, q) => p[2] - q[2] || p[1] - q[1] || p[0] - q[0]);
      const openWay = (k, a, b) => {
        for (let j = 1, m = Math.max(Math.abs(a), Math.abs(b)); j < m; j++) if (!cost[k + Math.round((b * j) / m) * side + Math.round((a * j) / m)]) return false;
        const m = k + b * side + a;
        return !blocked(px[k], pz[k], px[m], pz[m]);
      };
      const order = ends.map((_, j) => j).sort((p, q) => dist[ends[p]] - dist[ends[q]] || ends[p] - ends[q] || p - q);
      for (const j of order) {
        const line = [];
        if (goals[j]) {
          line.push(count + j);
          used.push(count + j);
          next[count + j] = ends[j];
          traffic[count + j] = 1;
        }
        for (let k = ends[j]; k >= 0;) {
          line.push(k);
          if (traffic[k]) break;
          traffic[k] = 1;
          used.push(k);
          let to = from[k];
          for (const [a, b] of k === outside ? [] : joins) {
            const m = k + b * side + a;
            if (m < 0 || m >= count || !traffic[m] || line.includes(m) || !openWay(k, a, b)) continue;
            to = m;
            break;
          }
          next[k] = to;
          k = to;
        }
        if (line.length > 1) lines.push(line);
        for (let k = next[line[line.length - 1]]; k >= 0; k = next[k]) traffic[k]++;
      }
      // A few metres of road that lead nowhere are left out
      const root = (k) => { while (next[k] >= 0) k = next[k]; return k; };
      const metres = new Map(), worth = (k) => metres.get(root(k)) > 60;
      for (const k of used) if (next[k] >= 0) metres.set(root(k), (metres.get(root(k)) ?? 0) + Math.hypot(px[k] - px[next[k]], pz[k] - pz[next[k]]));
      const sx = new Float64Array(total), sz = new Float64Array(total), kids = new Int32Array(total), into = new Map();
      for (const k of used) if (next[k] >= 0) { const m = next[k]; if (into.has(m)) into.get(m).push(k); else into.set(m, [k]); }
      for (let pass = 0; pass < 7; pass++) {
        for (const k of used) { sx[k] = sz[k] = 0; kids[k] = 0; }
        for (const k of used) if (next[k] >= 0) { const m = next[k]; sx[m] += px[k]; sz[m] += pz[k]; kids[m]++; }
        const nx = used.map((k) => (next[k] < 0 || !kids[k] ? px[k] : px[k] * 0.4 + px[next[k]] * 0.3 + (sx[k] / kids[k]) * 0.3));
        const nz = used.map((k) => (next[k] < 0 || !kids[k] ? pz[k] : pz[k] * 0.4 + pz[next[k]] * 0.3 + (sz[k] / kids[k]) * 0.3));
        used.forEach((k, j) => {
          if (px[k] === nx[j] && pz[k] === nz[j]) return;
          // A curve may not be drawn tighter than what stands there allows
          if (next[k] >= 0 && blocked(nx[j], nz[j], px[next[k]], pz[next[k]])) return;
          for (const m of into.get(k) ?? []) if (blocked(nx[j], nz[j], px[m], pz[m])) return;
          px[k] = nx[j];
          pz[k] = nz[j];
        });
      }
      for (const line of lines) if (worth(line[0])) paths.push(line.map((k) => [px[k], pz[k], traffic[k] > 2 ? 2.2 : 1.5]));
      const wx = [], wz = [];
      for (const line of paths) {
        for (let j = 1; j < line.length; j++) {
          const dx = line[j][0] - line[j - 1][0], dz = line[j][1] - line[j - 1][1], m = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 4));
          for (let u = 0; u <= m; u++) {
            wx.push(line[j - 1][0] + (dx * u) / m);
            wz.push(line[j - 1][1] + (dz * u) / m);
          }
        }
      }
      // A turning place where a road ends
      for (const k of used) {
        if (kids[k] || k === outside || !worth(k)) continue;
        const r = Math.min(5, roomAt(px[k], pz[k]) - 0.8);
        if (r < 2.4 || yards.some((y) => Math.hypot(y[0] - px[k], y[1] - pz[k]) < 14)) continue;
        yards.push([px[k], pz[k], r]);
        for (let j = 0; j < 6; j++) {
          wx.push(px[k] + [1, 0.5, -0.5, -1, -0.5, 0.5][j] * (r - 1.5));
          wz.push(pz[k] + [0, 0.866, 0.866, 0, -0.866, -0.866][j] * (r - 1.5));
        }
      }
      if (wx.length) {
        const near = pointBuckets(wx, wz, 14);
        nearPath = (x, z, r) => near(x, z, r, (k) => (wx[k] - x) * (wx[k] - x) + (wz[k] - z) * (wz[k] - z) < r * r);
      }
    }

    // (d) Boulders: fallen blocks at the foot of the rock, and outcrops in clusters of their own.
    if (dry) {
      const rockAt = (x, z, size, squat) => {
        const sx = size * (0.82 + landRand() * 0.36), sz = size * (0.82 + landRand() * 0.36), sy = size * (squat + landRand() * 0.45);
        const rot = landRand() * Math.PI * 2, hue = landRand(), r = Math.max(sx, sz);
        const free = gapAt(x, z);
        if (free > 105 || !clearOfTrack(x, z, 11.4 + r) || !clearOfBuildings(x, z, 1.2 + r) || !clearOfProps(x, z, 2.2 + r)) return null;
        if (size > 0.9 && runsOff(x, z, r)) return null;
        if (inSight(x, z, r) || nearPath(x, z, 2.6 + r)) return null;
        for (const o of landRocks) {
          const dx = o.p[0] - x, dz = o.p[2] - z, room = (Math.max(o.sx, o.sz) + r) * 0.86;
          if (dx * dx + dz * dz < room * room) return null;
        }
        const hit = groundHit(x, z);
        if (!hit || Math.abs(hit.face.normal.y) < BOULDER_COS) return null;
        let lo = hit.point.y;
        for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const h = groundHit(x + u * r * 0.85, z + v * r * 0.85);
          if (!h) return null;
          if (h.point.y < lo) lo = h.point.y;
        }
        if (hit.point.y - lo > sy * 0.42) return null;
        const rock = {
          p: [x, Math.min(hit.point.y - sy * 0.03, lo + sy * 0.10), z], rot,
          tiltX: clamp(-hit.slopeZ * 0.4, -0.16, 0.16) + (landRand() - 0.5) * 0.12,
          tiltZ: clamp(hit.slopeX * 0.4, -0.16, 0.16) + (landRand() - 0.5) * 0.12,
          sx, sy, sz, hue,
        };
        landRocks.push(rock);
        return rock;
      };
      for (const f of formations) {
        if (f.gap > 90) continue;
        const q = makeRect(f.x, f.z, Math.cos(f.yaw), -Math.sin(f.yaw), f.hx, f.hz, "rock", "");
        const blocks = Math.min(16, Math.round((f.hx + f.hz) / (f.kind === "dome" ? 9 : 3.6)));
        for (let j = 0; j < blocks; j++) {
          const a = landRand() * Math.PI * 2, size = 0.6 + landRand() * landRand() * 2.6;
          const u = Math.cos(a), v = Math.sin(a), reach = 1 / Math.max(Math.abs(u) / (f.hx + 2), Math.abs(v) / (f.hz + 2));
          const out = reach + size + landRand() * landRand() * 9;
          const p = rectPoint(q, u * out, v * out);
          rockAt(p[0], p[1], size, 0.95);
        }
      }
      for (let k = 0; k < count; k++) {
        const roll = landRand(), jx = landRand(), jz = landRand(), big = landRand();
        if (gap[k] < 8 || gap[k] > 96 || (k % side) % 2 || Math.floor(k / side) % 2) continue;
        const x = nodeX(k) + (jx - 0.5) * 20, z = nodeZ(k) + (jz - 0.5) * 20;
        if (roll > 0.10 + 0.72 * smoothstep01(0.46, 0.70, noise(x - 700, z + 350, 88))) continue;
        const size = 0.8 + big * big * 2.7;
        if (!rockAt(x, z, size, 0.85 + (big < 0.3 ? 0.35 : 0))) continue;
        for (let j = 0, m = 2 + Math.floor(landRand() * 4); j < m; j++) {
          const a = landRand() * Math.PI * 2, s = size * (0.24 + landRand() * 0.42), d = (size + s) * (1.0 + landRand() * 0.9);
          rockAt(x + Math.cos(a) * d, z + Math.sin(a) * d, s, 0.85);
        }
      }
    }

    // (e) Woods, groves and single trees as far as a car can get; the browser carries them on to the hills.
    const rockNear = landRocks.length ? pointBuckets(landRocks.map((r) => r.p[0]), landRocks.map((r) => r.p[2]), 12) : () => false;
    const plant = (x, z, scaleMin, scaleSpan, far, broadShare) => {
      if (nearPath(x, z, 4.6)) return;
      if (rockNear(x, z, 5, (k) => {
        const r = landRocks[k], reach = Math.max(r.sx, r.sz) + 0.9;
        return (r.p[0] - x) * (r.p[0] - x) + (r.p[2] - z) * (r.p[2] - z) < reach * reach;
      })) return;
      tryTree(x, z, scaleMin, scaleSpan, far, broadShare);
    };
    {
      if (street) {
        // Avenues: evenly spaced broadleaf trees along the straights
        for (const s of [-1, 1]) {
          for (let i = 0; i < n; i += 4) {
            const f = frame(i);
            if (Math.abs(kappa[i]) > 0.004 || noise(f.c[0] + s * 300, f.c[2], 130) < 0.42) continue;
            const lat = track.width[i] * 0.5 + 14.6;
            plant(f.c[0] + f.side[0] * s * lat, f.c[2] + f.side[2] * s * lat, 1.12, 0.12, false, 1);
          }
        }
      }
      const share = new Float32Array(count);
      let wanted = 0;
      for (let k = 0; k < count; k++) {
        if (gap[k] > TREE_REACH - 4 || gap[k] < 8) continue;
        const x = nodeX(k), z = nodeZ(k), open = openShare(x, z);
        let p = dry
          ? 0.34 * smoothstep01(0.36, 0.64, noise(x + 260, z - 90, 95)) + 0.05
          : woodShare(x, z, steep[k]);
        if (street) p *= gap[k] < 48 ? 0.4 : 0.8;
        p = 0.02 + 0.98 * p * open;
        share[k] = p;
        wanted += p * 5;
      }
      const most = dry ? 760 : 2400, thin = Math.min(1, most / Math.max(1, wanted));
      for (let k = 0; k < count; k++) {
        if (!share[k]) continue;
        for (let j = 0; j < 5; j++) {
          const roll = landRand(), x = nodeX(k) + (landRand() - 0.5) * LAND_CELL, z = nodeZ(k) + (landRand() - 0.5) * LAND_CELL;
          if (roll > share[k] * thin) continue;
          const deep = share[k]; // small at the edge of a wood, tall inside it
          if (dry) plant(x, z, 0.9, 1.1, gap[k] >= 34, null);
          else plant(x, z, 0.72 + deep * 0.42, 0.7 + deep * 0.75, gap[k] >= 28, broadShare(x, z, deep));
        }
      }
    }
  }

  // Tracks without land of their own: trees and rock follow the road
  const nearStepMax = club ? 2 : 3;
  const nearStepBase = club ? 1 : 2;
  for (let i = 0; !terrain && i < n; i += nearStepBase + ((rand() * nearStepMax) | 0)) {
    for (const s of [-1, 1]) {
      if (rand() < (club ? 0.06 : 0.12)) continue;
      if ((biome === "moab" || ridge) && rand() < 0.50) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + 11.5 + rand() * 19;
      const along = (rand() - 0.5) * 5.0;
      tryTree(
        f.c[0] + f.side[0] * s * lat + f.t[0] * along,
        f.c[2] + f.side[2] * s * lat + f.t[2] * along,
        0.84,
        0.97,
      );
    }
  }
  const deepStep = club ? 2 : 3;
  const deepClump = club ? 8 : 4;
  for (let i = 0; !terrain && i < n; i += deepStep) {
    for (const s of [-1, 1]) {
      if (rand() < (club ? 0.05 : 0.14)) continue;
      if ((biome === "moab" || ridge) && rand() < 0.50) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + (club ? 22 + rand() * 68 : 32 + rand() * 32);
      for (let k = 0; k < deepClump; k++) {
        if ((biome === "moab" || ridge) && rand() < 0.50) continue;
        const along = (rand() - 0.5) * 24;
        tryTree(
          f.c[0] + f.side[0] * s * (lat + k * 4.8) + f.t[0] * along,
          f.c[2] + f.side[2] * s * (lat + k * 4.8) + f.t[2] * along,
          1.08,
          1.65,
          true,
        );
      }
    }
  }
  const forestSeed = seed;

  let desertBouldersAll = [];
  let desertMesasAll = [];
  const boulders = landRocks;
  const outerCorridorRocks = [];
  let mesas = [];
  let talusBoulders = [];
  if (terrain) desertBouldersAll = boulders;
  else if (dry) {
    const rockRand = groveRandom((seed ^ 0x9e3779b9) >>> 0);
    const tryBoulder = (px, pz, minClear, scaleMin, scaleSpan, yAspect) => {
      const scXZ = scaleMin + rockRand() * scaleSpan;
      const scY = scXZ * (yAspect + rockRand() * 0.26);
      const sx = scXZ * (0.85 + rockRand() * 0.35);
      const sz = scXZ * (0.85 + rockRand() * 0.35);
      const rMax = Math.max(sx, sz);
      if (!clearOfTrack(px, pz, minClear + rMax)) return;
      if (!clearOfBuildings(px, pz, 3.0 + rMax)) return;
      if (!clearOfProps(px, pz, 2.2 + rMax)) return;
      const hit = groundHit(px, pz);
      if (!hit) {
        if (outerCorridorRocks.length < 120) {
          const cY = moabValleySurfaceY(px, pz);
          const minPerimY = Math.min(
            cY,
            moabValleySurfaceY(px + sx * 0.85, pz),
            moabValleySurfaceY(px - sx * 0.85, pz),
            moabValleySurfaceY(px, pz + sz * 0.85),
            moabValleySurfaceY(px, pz - sz * 0.85),
          );
          const py = Math.min(cY - scY * 0.26, minPerimY - scY * 0.12);
          outerCorridorRocks.push({
            p: [px, py, pz],
            rot: rockRand() * Math.PI * 2,
            tiltX: (rockRand() - 0.5) * 0.10,
            tiltZ: (rockRand() - 0.5) * 0.10,
            sx,
            sy: scY,
            sz,
            hue: rockRand(),
          });
        }
        return;
      }
      if (Math.abs(hit.face.normal.y) < BOULDER_COS) return;
      const centerY = hit.point.y;
      let minTerrY = centerY;
      const probes = [
        [px + sx * 0.85, pz],
        [px - sx * 0.85, pz],
        [px, pz + sz * 0.85],
        [px, pz - sz * 0.85],
        [px + rMax * 0.65, pz + rMax * 0.65],
        [px - rMax * 0.65, pz + rMax * 0.65],
        [px + rMax * 0.65, pz - rMax * 0.65],
        [px - rMax * 0.65, pz - rMax * 0.65],
      ];
      for (let pi = 0; pi < probes.length; pi++) {
        const ph = groundHit(probes[pi][0], probes[pi][1]);
        if (!ph) return;
        if (ph.point.y < minTerrY) minTerrY = ph.point.y;
      }
      if (centerY - minTerrY > scY * 0.28) return;
      const py = Math.min(centerY - scY * 0.04, minTerrY - scY * 0.01 - 0.02);
      boulders.push({
        p: [px, py, pz],
        rot: rockRand() * Math.PI * 2,
        tiltX: clamp(-hit.slopeZ * 0.38, -0.16, 0.16) + (rockRand() - 0.5) * 0.05,
        tiltZ: clamp(hit.slopeX * 0.38, -0.16, 0.16) + (rockRand() - 0.5) * 0.05,
        sx,
        sy: scY,
        sz,
        hue: rockRand(),
      });
    };
    for (let i = 0; i < n; i += 2) {
      for (const s of [-1, 1]) {
        if (rockRand() < 0.38) continue;
        const f = frame(i);
        const lat = track.width[i] * 0.5 + 10.2 + rockRand() * 44;
        const along = (rockRand() - 0.5) * 9.0;
        const bx = f.c[0] + f.side[0] * s * lat + f.t[0] * along;
        const bz = f.c[2] + f.side[2] * s * lat + f.t[2] * along;
        tryBoulder(bx, bz, 9.6, 0.95, 2.05, 0.92);
        const companions = 1 + ((rockRand() * 2) | 0);
        for (let c = 0; c < companions; c++) {
          const ang = rockRand() * Math.PI * 2;
          const dist = 1.4 + rockRand() * 3.8;
          tryBoulder(bx + Math.cos(ang) * dist, bz + Math.sin(ang) * dist, 9.4, 0.55, 1.15, 0.88);
        }
        if (rockRand() < 0.28) {
          const hLat = track.width[i] * 0.5 + 24 + rockRand() * 54;
          const hAlong = (rockRand() - 0.5) * 16.0;
          tryBoulder(
            f.c[0] + f.side[0] * s * hLat + f.t[0] * hAlong,
            f.c[2] + f.side[2] * s * hLat + f.t[2] * hAlong,
            14.5, 2.4, 3.0, 0.72,
          );
        }
      }
    }

    {
      const vergeStations = [
        22, 42, 64, 88, 114, 138, 162, 184, 206, 232, 258,
        340, 460, 580, 700, 820, 940, 1060, 1180, 1300, 1420, 1520, 1590, 1635,
      ];
      let placedClusters = 0;
      for (let vi = 0; vi < vergeStations.length && placedClusters < 25; vi++) {
        const stIdx = vergeStations[vi] % n;
        const f = frame(stIdx);
        const prefSide = vi % 2 === 0 ? -1 : 1;
        let clusterPlaced = false;
        for (const sgn of [prefSide, -prefSide]) {
          for (const extraLat of [5.4, 7.2, 10.6]) {
            const beforeCount = boulders.length;
            const lat = track.width[stIdx] * 0.5 + extraLat + rockRand() * 1.4;
            const along = (rockRand() - 0.5) * 4.5;
            const bpx = f.c[0] + f.side[0] * sgn * lat + f.t[0] * along;
            const bpz = f.c[2] + f.side[2] * sgn * lat + f.t[2] * along;
            tryBoulder(bpx, bpz, 3.8, 0.78, 0.72, 0.86);
            if (boulders.length > beforeCount) {
              const compCount = 2 + (vi % 2);
              for (let c = 0; c < compCount; c++) {
                const ang = (c / compCount) * Math.PI * 2 + rockRand() * 1.1;
                const dist = 0.85 + rockRand() * 1.35;
                tryBoulder(
                  bpx + Math.cos(ang) * dist,
                  bpz + Math.sin(ang) * dist,
                  3.5, 0.38, 0.46, 0.84,
                );
              }
              placedClusters++;
              clusterPlaced = true;
              break;
            }
          }
          if (clusterPlaced) break;
        }
      }
    }

    const valleyRand = groveRandom((seed ^ 0x7f4a7c15) >>> 0);
    const sampleMoabGround = (px, pz) => {
      const h = groundHit(px, pz);
      return h ? h.point.y : moabValleySurfaceY(px, pz);
    };
    const mesaMinR = 44, mesaMaxR = Math.max(380, maxR + gisRInOffset + 25);
    mesas = [];
    for (let attempt = 0; attempt < 1350 && mesas.length < 78; attempt++) {
      const ang = valleyRand() * Math.PI * 2;
      const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
      const px = cx + Math.cos(ang) * rad;
      const pz = cz + Math.sin(ang) * rad;
      const scXZ = 6.0 + valleyRand() * 11.5;
      const scY = 3.5 + valleyRand() * 8.2;
      const sx = scXZ * (0.82 + valleyRand() * 0.36);
      const sz = scXZ * (0.82 + valleyRand() * 0.36);
      const rMax = Math.max(sx, sz);
      if (!clearOfTrack(px, pz, 20 + rMax)) continue;
      if (!clearOfBuildings(px, pz, 6 + rMax)) continue;
      if (!clearOfProps(px, pz, 4 + rMax)) continue;
      let overlap = false;
      for (let mi = 0; mi < mesas.length; mi++) {
        const om = mesas[mi];
        const minSep = (rMax + om.rMax) * 0.85;
        const dx = px - om.p[0], dz = pz - om.p[2];
        if (dx * dx + dz * dz < minSep * minSep) { overlap = true; break; }
      }
      if (overlap) continue;
      const cY = sampleMoabGround(px, pz);
      const minPerimY = Math.min(
        cY,
        sampleMoabGround(px + sx * 0.85, pz),
        sampleMoabGround(px - sx * 0.85, pz),
        sampleMoabGround(px, pz + sz * 0.85),
        sampleMoabGround(px, pz - sz * 0.85),
      );
      const py = Math.min(cY - scY * 0.20, minPerimY - scY * 0.10);
      mesas.push({
        p: [px, py, pz],
        rMax,
        rot: valleyRand() * Math.PI * 2,
        tiltX: (valleyRand() - 0.5) * 0.05,
        tiltZ: (valleyRand() - 0.5) * 0.05,
        sx,
        sy: scY,
        sz,
        hue: valleyRand(),
      });
    }

    talusBoulders = outerCorridorRocks;
    for (let attempt = 0; attempt < 1100 && talusBoulders.length < 280; attempt++) {
      let px, pz;
      if (mesas.length && valleyRand() < 0.66) {
        const host = mesas[Math.floor(valleyRand() * mesas.length)];
        const ang = valleyRand() * Math.PI * 2;
        const dist = host.rMax * (0.95 + valleyRand() * 1.35) + 1.5;
        px = host.p[0] + Math.cos(ang) * dist;
        pz = host.p[2] + Math.sin(ang) * dist;
      } else {
        const ang = valleyRand() * Math.PI * 2;
        const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
        px = cx + Math.cos(ang) * rad;
        pz = cz + Math.sin(ang) * rad;
      }
      const scXZ = 1.4 + valleyRand() * 3.4;
      const scY = 0.85 + valleyRand() * 1.95;
      const sx = scXZ * (0.82 + valleyRand() * 0.36);
      const sz = scXZ * (0.82 + valleyRand() * 0.36);
      const rMax = Math.max(sx, sz);
      if (!clearOfTrack(px, pz, 16 + rMax)) continue;
      if (!clearOfBuildings(px, pz, 4 + rMax)) continue;
      if (!clearOfProps(px, pz, 3 + rMax)) continue;
      const cY = sampleMoabGround(px, pz);
      const minPerimY = Math.min(
        cY,
        sampleMoabGround(px + sx * 0.85, pz),
        sampleMoabGround(px - sx * 0.85, pz),
        sampleMoabGround(px, pz + sz * 0.85),
        sampleMoabGround(px, pz - sz * 0.85),
      );
      const py = Math.min(cY - scY * 0.26, minPerimY - scY * 0.12);
      talusBoulders.push({
        p: [px, py, pz],
        rot: valleyRand() * Math.PI * 2,
        tiltX: (valleyRand() - 0.5) * 0.10,
        tiltZ: (valleyRand() - 0.5) * 0.10,
        sx,
        sy: scY,
        sz,
        hue: valleyRand(),
        isTalus: true,
      });
    }

    desertMesasAll = mesas;
    desertBouldersAll = boulders.concat(talusBoulders);

    for (let attempt = 0; attempt < 720 && moabValleySage.length < 240; attempt++) {
      let px, pz;
      if (mesas.length && valleyRand() < 0.62) {
        const host = mesas[Math.floor(valleyRand() * mesas.length)];
        const ang = valleyRand() * Math.PI * 2;
        const dist = host.rMax * (1.02 + valleyRand() * 1.55) + 1.8;
        px = host.p[0] + Math.cos(ang) * dist;
        pz = host.p[2] + Math.sin(ang) * dist;
      } else {
        const ang = valleyRand() * Math.PI * 2;
        const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
        px = cx + Math.cos(ang) * rad;
        pz = cz + Math.sin(ang) * rad;
      }
      if (!clearOfTrack(px, pz, 18) || !clearOfBuildings(px, pz, 4) || !clearOfProps(px, pz, 3)) continue;
      const hSurf = groundHit(px, pz);
      const surfY = hSurf ? Math.max(hSurf.point.y, moabValleySurfaceY(px, pz)) : moabValleySurfaceY(px, pz);
      if (valleyRand() < 0.44) {
        woodlandBroad.push({
          p: [px, surfY - 0.18, pz],
          slopeX: 0,
          slopeZ: 0,
          scale: 0.58 + valleyRand() * 0.52,
          stretchY: 0.52 + valleyRand() * 0.24,
          rot: valleyRand() * Math.PI * 2,
          leanX: (valleyRand() - 0.5) * 0.16,
          leanZ: (valleyRand() - 0.5) * 0.16,
        });
      } else {
        moabValleySage.push({
          p: [px, surfY - 0.12, pz],
          rot: valleyRand() * Math.PI * 2,
          scaleXZ: 1.05 + valleyRand() * 1.35,
          scaleY: 0.72 + valleyRand() * 0.95,
          tiltX: (valleyRand() - 0.5) * 0.10,
          tiltZ: (valleyRand() - 0.5) * 0.10,
          tintSeed: valleyRand(),
        });
      }
    }
  }

  // ------------------------------------------- 6. v1 Tire wall fallback (!props)
  const v1TireStacks = [];
  if (!props) {
    for (let i = 0; i < n; i += 2) {
      if (Math.abs(kappa[i]) <= KERB_KAPPA) continue;
      const f = frame(i);
      const extra = 2.4 + rand() * 0.8;
      const lat = track.width[i] * 0.5 + extra;
      const sgn = -insideSign(i);
      const along = (rand() - 0.5) * 1.2;
      const px = f.c[0] + f.side[0] * sgn * lat + f.t[0] * along;
      let py = f.c[1] + f.side[1] * sgn * lat + f.t[1] * along;
      const pz = f.c[2] + f.side[2] * sgn * lat + f.t[2] * along;
      py -= (1.2 * extra) / 8;
      v1TireStacks.push({ p: [px, py, pz], u: f.u });
    }
    for (let k = 0; k < v1TireStacks.length; k++) {
      const st = v1TireStacks[k];
      addWorldCollider({
        kind: CK_TIRE,
        material: CM_RUBBER,
        pos: [
          st.p[0] + st.u[0] * 0.56,
          st.p[1] + st.u[1] * 0.56,
          st.p[2] + st.u[2] * 0.56,
        ],
        yaw: 0,
        half: [0.60, 0.56, 0.60],
        deformMax: 0.35,
      });
    }
  }

  // ------------------------------------------- 7. Apex bollards placement (registered at step 11)
  const apexBollardPos = [];
  // A living road may have a sausage on the back of its kerb: the bollards stand clear of it there, on the turf behind
  let sausages = null;
  try {
    const map = parseSurfaceMap(track.bytes);
    if (map?.stations && map.features & FEATURE.relief) sausages = kerbKinds(map);
  } catch { sausages = null; }
  for (const z of zones) {
    if (z.len < 3) continue;
    const sampleIdxs = z.peak > 0.032 && z.len >= 6
      ? [(z.peakIdx - 2 + n) % n, z.peakIdx, (z.peakIdx + 2) % n]
      : [z.peakIdx];
    for (const idx of sampleIdxs) {
      const f = frame(idx);
      const inSgn = insideSign(idx);
      const kinds = sausages?.[inSgn > 0 ? 0 : 1];
      const lat = inSgn * (track.width[idx] * 0.5 + (kinds && [-1, 0, 1].some((k) => kinds[(idx + k + n) % n] === 3) ? 1.62 : 1.24));
      const bx = f.c[0] + f.side[0] * lat;
      let by = f.c[1] + f.side[1] * lat;
      const bz = f.c[2] + f.side[2] * lat;
      if (!clearOfTrack(bx, bz, 0.85) || !clearOfProps(bx, bz, 0.55)) continue;
      const hit = groundHit(bx, bz);
      if (props && (!hit || Math.abs(hit.face.normal.y) < APRON_COS)) continue;
      const surfaceY = hit ? hit.point.y : by;
      by = surfaceY - 0.04;
      apexBollardPos.push([bx, by, bz]);
    }
  }

  // ------------------------------------------- 8. Barriers, Perimeter Armco & Catch-Fences
  let perimeterLayout = null;
  let guardrailLayout = null;
  const v1ArmcoUse = [];
  if (props) {
    const spans = planRails();

    // A camp looks over the bare armco, not through the mesh. The same for a marshal: drivers must see the light panel and the flag.
    perimeterLayout = computePerimeterFencingLayout(spans, groundHit, (x, z) => marshalSites.some((m) => Math.hypot(x - m.p[0], z - m.p[2]) < 3.4) || raceDaySites.rvCamps.some((c) => {
      const dx = x - c.pos[0], dz = z - c.pos[2];
      const o = dx * c.right[0] + dz * c.right[2], ahead = dx * c.toTrack[0] + dz * c.toTrack[2];
      return Math.abs(o) < 11 && ahead > 9 && ahead < 26;
    }), (x, z) => clearOfProps(x, z, 0.15));
    // Nobody stands at the road without a barrier: keep the rail crowds that really got one.
    railCrowds = railCrowds.filter((rc) => {
      const right = buildingBasis(rc.th, rc.sh, rc.out).rightAlong;
      for (const u of [-0.45, -0.15, 0.15, 0.45]) {
        const x = rc.base[0] + right[0] * u * rc.L, z = rc.base[2] + right[2] * u * rc.L;
        if (!perimeterLayout.railSpans.some(([a, b]) => {
          if (Math.abs(x - a[0]) > 16 || Math.abs(z - a[2]) > 16) return false; // a span is some 5 m long
          const dx = b[0] - a[0], dz = b[2] - a[2];
          const t = clamp(((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
          return Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) < 3.2;
        })) return false;
      }
      return true;
    });
    railCrowds.forEach((rc, k) => { rc.id = k; });
    if (perimeterLayout.railSpans.length) {
      addPerimeterBarriers(perimeterLayout, addWorldCollider);
      for (let ti = 0; ti < perimeterLayout.terminals.length; ti++) {
        const tm = perimeterLayout.terminals[ti];
        const topY = tm.mid[1] + tm.h * 0.85;
        const botY = Math.min(tm.tip[1], tm.mid[1] - 0.35);
        addWorldCollider({
          kind: CK_ARMCO,
          material: CM_STEEL,
          pos: [
            (tm.anchor[0] + tm.tip[0]) * 0.5,
            (topY + botY) * 0.5,
            (tm.anchor[2] + tm.tip[2]) * 0.5,
          ],
          yaw: Math.atan2(-tm.dir[2], tm.dir[0]),
          half: [tm.len * 0.5, Math.max(0.24, (topY - botY) * 0.5), 0.18],
          deformMax: 0.30,
        });
      }
    }

    const armco = props.filter((p) => p.type === 1);
    if (armco.length) {
      guardrailLayout = computeGuardrailLayout(armco, groundHit);
      for (let ti = 0; ti < guardrailLayout.terminals.length; ti++) {
        const tm = guardrailLayout.terminals[ti];
        const topY = tm.mid[1] + tm.h * 0.85;
        const botY = Math.min(tm.tip[1], tm.mid[1] - 0.35);
        addWorldCollider({
          kind: CK_ARMCO,
          material: CM_STEEL,
          pos: [
            (tm.anchor[0] + tm.tip[0]) * 0.5,
            (topY + botY) * 0.5,
            (tm.anchor[2] + tm.tip[2]) * 0.5,
          ],
          yaw: Math.atan2(-tm.dir[2], tm.dir[0]),
          half: [tm.len * 0.5, Math.max(0.22, (topY - botY) * 0.5), Math.max(0.16, tm.w)],
          deformMax: 0.30,
        });
      }
    }

    const walls = props.filter((p) => p.type === 2);
    if (walls.length) {
      const CATCH_FENCE_H = 2.55;
      const CATCH_FENCE_HALF_THIN = 0.08;
      let cfStartX = 0, cfStartY = 0, cfStartZ = 0;
      let cfEndX = 0, cfEndY = 0, cfEndZ = 0;
      let cfDirX = 0, cfDirZ = 0, cfLen = 0, cfActive = false;
      const flushCatchFenceCollider = () => {
        if (!cfActive) return;
        const dx = cfEndX - cfStartX, dy = cfEndY - cfStartY, dz = cfEndZ - cfStartZ;
        const lenXZ = Math.hypot(dx, dz);
        if (lenXZ >= 0.25) {
          addWorldCollider({
            kind: CK_ARMCO,
            material: CM_STEEL,
            pos: [
              (cfStartX + cfEndX) * 0.5,
              (cfStartY + cfEndY) * 0.5 + CATCH_FENCE_H * 0.5,
              (cfStartZ + cfEndZ) * 0.5,
            ],
            yaw: Math.atan2(-dz / lenXZ, dx / lenXZ),
            half: [lenXZ * 0.5 + 0.06, CATCH_FENCE_H * 0.5 + Math.abs(dy) * 0.35, CATCH_FENCE_HALF_THIN],
          });
        }
        cfActive = false;
        cfLen = 0;
      };
      for (let k = 0; k < walls.length; k++) {
        const pr = walls[k];
        const alongX = pr.half[0] >= pr.half[2];
        const halfLen = alongX ? pr.half[0] : pr.half[2];
        const topY = pr.pos[1] + pr.half[1];
        const cy = Math.cos(pr.yaw), sy = Math.sin(pr.yaw);
        const bx0 = alongX ? 1 : 0, bz0 = alongX ? 0 : 1;
        const dwx = bx0 * cy + bz0 * sy;
        const dwz = -bx0 * sy + bz0 * cy;
        const segLen = halfLen * 2;
        if (segLen >= 0.25) {
          let ax = pr.pos[0] - dwx * halfLen;
          let az = pr.pos[2] - dwz * halfLen;
          let bx = pr.pos[0] + dwx * halfLen;
          let bz = pr.pos[2] + dwz * halfLen;
          if (cfActive) {
            const dA = Math.hypot(ax - cfEndX, az - cfEndZ);
            const dB = Math.hypot(bx - cfEndX, bz - cfEndZ);
            const gap = Math.min(dA, dB);
            if (gap > 0.35) {
              flushCatchFenceCollider();
            } else {
              if (dB < dA) {
                const tx = ax, tz = az;
                ax = bx; az = bz;
                bx = tx; bz = tz;
              }
              const ux = (bx - ax) / segLen;
              const uz = (bz - az) / segLen;
              const dot = ux * cfDirX + uz * cfDirZ;
              const dY = Math.abs(topY - cfStartY);
              if (dot < 0.994 || cfLen + segLen > 20.0 || dY > 0.45) {
                flushCatchFenceCollider();
              }
            }
          }
          if (!cfActive) {
            cfStartX = ax; cfStartY = topY; cfStartZ = az;
            cfEndX = bx; cfEndY = topY; cfEndZ = bz;
            cfDirX = (bx - ax) / segLen;
            cfDirZ = (bz - az) / segLen;
            cfLen = segLen;
            cfActive = true;
          } else {
            cfEndX = bx; cfEndY = topY; cfEndZ = bz;
            cfLen += segLen;
          }
        }
      }
      flushCatchFenceCollider();
    }
  } else {
    const MED_LO = 0.011;
    const med = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const ak = Math.abs(kappa[i]);
      med[i] = ak > MED_LO && ak <= KERB_KAPPA ? 1 : 0;
    }
    const clearOfOtherLoop = (px, pz, i) => {
      for (let k = 0; k < n; k += 2) {
        const raw = Math.abs(k - i);
        if (Math.min(raw, n - raw) <= 14) continue;
        const c = track.center[k];
        const dx = px - c[0], dz = pz - c[2];
        const r = track.width[k] * 0.5 + 5;
        if (dx * dx + dz * dz < r * r) return false;
      }
      return true;
    };
    const rails = [];
    for (let i = 0; i < n; i++) {
      if (!med[i]) continue;
      let runLen = 1;
      for (let d = 1; d < 6 && med[(i + d) % n]; d++) runLen++;
      for (let d = 1; d < 6 && med[(i - d + n) % n]; d++) runLen++;
      if (runLen < 5) continue;
      const out = -insideSign(i);
      const half = track.width[i] * 0.5;
      const d = Math.min(14, Math.max(10, half + 4.5));
      const f = frame(i);
      const px = f.c[0] + f.side[0] * out * d;
      let py = f.c[1] + f.side[1] * out * d;
      const pz = f.c[2] + f.side[2] * out * d;
      py -= 1.2 * Math.min(1, Math.max(0, (d - half) / 8));
      if (!clearOfOtherLoop(px, pz, i)) continue;
      rails.push({ p: [px, py, pz], t: f.t, u: f.u, out });
    }
    if (rails.length) {
      const stride = Math.max(1, Math.ceil(rails.length / 380));
      const use = stride > 1 ? rails.filter((_, k) => k % stride === 0) : rails;
      for (let k = 0; k < use.length; k++) {
        v1ArmcoUse.push(use[k]);
        const st = use[k];
        const tx = -st.out * st.t[0], tz = -st.out * st.t[2];
        const tLen = Math.hypot(tx, tz) || 1;
        addWorldCollider({
          kind: CK_ARMCO,
          material: CM_STEEL,
          pos: [st.p[0], st.p[1] + 0.65, st.p[2]],
          yaw: Math.atan2(-tz / tLen, tx / tLen),
          half: [1.3, 0.65, 0.16],
          deformMax: 0.42,
        });
      }
    }
  }

  // ------------------------------------------- 9. Start gantry concrete plinth columns
  {
    const f = frame(0);
    const postX = track.width[0] * 0.5 + 1.85;
    const colBotY = -2.475;
    const colTopY = 7.20;
    const colCy = (colTopY + colBotY) * 0.5;
    const colHy = (colTopY - colBotY) * 0.5;
    const yaw = Math.atan2(f.t[0], f.t[2]);
    for (const s of [-1, 1]) {
      const cxP = s * postX;
      // Gantry basis: X = f.side, Y = f.u, Z = f.t
      const colWorld = [
        f.c[0] + f.side[0] * cxP + f.u[0] * colCy,
        f.c[1] + f.side[1] * cxP + f.u[1] * colCy,
        f.c[2] + f.side[2] * cxP + f.u[2] * colCy,
      ];
      addWorldCollider({
        kind: CK_CONCRETE,
        material: CM_CONCRETE,
        pos: colWorld,
        yaw,
        half: [0.68, colHy, 0.70],
      });
    }
  }

  // ------------------------------------------- 9b. Tyres behind a belt in front of whatever a car would meet bare or head-on
  // Bolted blocks, two or three tyres deep: as thick as the kernel lets a tyre wall give way. type and half as a tyre
  // prop of the track file, face: the way its belt looks.
  const tyreRows = [], tyreRects = [];
  let pitNose = 0; // m of tyres before the pit wall
  if (props) {
    const THICK = 0.94, HIGH = 0.55;
    const road0 = frame(0), l0 = Math.sqrt(road0.t[0] * road0.t[0] + road0.t[2] * road0.t[2]) || 1;
    const along0 = [road0.t[0] / l0, road0.t[2] / l0], solids = worldColliders.concat(city?.colliders ?? []).filter((c) => c.kind !== COLLIDER_KIND.FLEX_BOLLARD && c.kind !== COLLIDER_KIND.FOAM_BOARD)
      .map((c) => ({ c, q: makeRect(c.pos[0], c.pos[2], Math.cos(c.yaw), -Math.sin(c.yaw), c.half[0], c.half[2], "", "") }));
    // A rail behind tyres is one straight box for several bent panels: they may touch it
    const solidNear = solids.filter(({ c }) => c.kind !== CK_ARMCO).map(({ q }) => q), railNear = solids.filter(({ c }) => c.kind === CK_ARMCO).map(({ q }) => q);
    /** A block with its front against cars that come along `way`: hx half its depth, hz half its width, room: m to the road's edge. */
    const guard = (x, z, hx, hz, way = along0, why = "start", room = 0.5) => {
      const q = makeRect(x, z, way[0], way[1], hx, hz, "tyres", "");
      const hit = groundHit(x, z);
      if (!hit || hit.face.normal.y < APRON_COS || !rectClearOfRoad(q, room) || !rectClearOfProps(q, 0.05)) return false;
      // The lane into the pits stays as wide as it was (on two-lane pits, clear the 2.35 m fast-lane half-width)
      const pitClear = pitLane?.wallShift ? Math.min(pitLane.laneHalfWidth, 2.35) : pitLane?.laneHalfWidth;
      if (pitLane?.waypoints.some((p) => rectDistance(q, p[0], p[2]) < pitClear)) return false;
      if (!rectClearOf(solidNear, q, -0.02) || !rectClearOf(railNear, q, why === "rail" ? -0.45 : -0.02) || (why !== "start" && !rectClearOf(tyreRects, q, -0.3))) return false;
      const pos = [x, hit.point.y + HIGH - 0.1, z], yaw = Math.atan2(-way[1], way[0]), half = [hx, HIGH, hz];
      addWorldCollider({ kind: CK_TIRE, material: CM_RUBBER, pos, yaw, half, deformMax: 0.35 });
      tyreRows.push({ type: 0, pos, yaw, half, face: [-way[0], -way[1]], why }); tyreRects.push(q);
      return true;
    };
    /** The same before something solid: x, z = its middle, reach = metres from there to its near end. */
    const before = (x, z, reach, hx, hz) => guard(x - along0[0] * (reach + 0.08 + hx), z - along0[1] * (reach + 0.08 + hx), hx, hz);
    // The feet of the start gantry
    const postX = track.width[0] * 0.5 + 1.85;
    for (const side of [-1, 1]) before(road0.c[0] + road0.side[0] * side * postX, road0.c[2] + road0.side[2] * side * postX, 0.70, THICK * 1.5, THICK);
    if (pitPlacement) {
      const { base, th0, fwdOut, pitL, pitDepth } = pitPlacement, put = (along, out, hx, hz) => before(base[0] + th0[0] * along + fwdOut[0] * out, base[2] + th0[2] * along + fwdOut[2] * out, 0, hx, hz);
      if (put(-(pitL + 1.6) * 0.5, -6.45 + (pitPlacement.wallShift ?? 0), THICK * 1.5, THICK)) pitNose = THICK * 3 + 0.6; // the end of the pit wall
      // and of the garages, as wide as the ground allows
      for (const [from, to] of [[0.3, pitDepth], [2.4, pitDepth], [4.6, pitDepth]]) if (put(-(pitL * 0.5 + 0.35), (from + to) * 0.5, THICK, (to - from) * 0.5)) break;
      // The first stand after the way out of the pits turns its end wall to the cars
      const ends = worldColliders.filter((c) => c.kind === CK_CONCRETE && c.owner?.startsWith("stand:")).map((c) => {
        const dx = c.pos[0] - base[0], dz = c.pos[2] - base[2];
        return { near: dx * th0[0] + dz * th0[2] - c.half[0] - 0.25, out: dx * fwdOut[0] + dz * fwdOut[2], deep: c.half[2] };
      }).filter((e) => e.near > pitL * 0.5 && e.near < pitL * 0.5 + Math.max(70, (pitLane?.exit.span ?? 0) + 60) && e.out > 0 && e.out < 20).sort((a, b) => a.near - b.near)[0];
      if (ends) for (const less of [0, 2, 4]) if (put(ends.near, ends.out + less * 0.5, THICK, ends.deep - less * 0.5)) break;
    }

    // --- The rest of the lap
    const speeds = roadSpeeds(track, kappa), propLines = props.map((p, k) => {
      const q = propRects[k], long = q.hx >= q.hz;
      const a = rectPoint(q, long ? -q.hx : 0, long ? 0 : -q.hz), b = rectPoint(q, long ? q.hx : 0, long ? 0 : q.hz);
      return { type: p.type, a, b, thin: Math.min(q.hx, q.hz) };
    });
    const { wall, road, cx: roadX, cz: roadZ, dir } = barrierReach(track, perimeterLayout.railSpans.map(([a, b]) => [a[0], a[2], b[0], b[2]]).concat(propLines.map(({ a, b }) => [...a, ...b])));
    /** The nearest station: [i, metres from the road's edge, side as in barrierReach]. */
    const beside = (x, z, reach = 34) => {
      let best = 1e9, i = -1;
      road(x, z, reach, (k) => { const d = (x - roadX[k]) * (x - roadX[k]) + (z - roadZ[k]) * (z - roadZ[k]); if (d < best) { best = d; i = k; } });
      if (i < 0) return null;
      const w = (z - roadZ[i]) * dir[i * 2] - (x - roadX[i]) * dir[i * 2 + 1];
      return [i, Math.sqrt(best) - track.width[i] * 0.5, w > 0 ? 1 : 0];
    };
    // (a) Ends of rails that point at the traffic
    for (const tm of perimeterLayout.terminals.concat(guardrailLayout?.terminals ?? [])) {
      const at0 = beside(tm.anchor[0], tm.anchor[2]);
      if (!at0 || tm.dir[0] * dir[at0[0] * 2] + tm.dir[2] * dir[at0[0] * 2 + 1] > -0.4 || speeds[at0[0]] < 18) continue;
      const way = [-tm.dir[0], -tm.dir[2]];
      for (const [hx, hz] of [[THICK * 1.5, THICK * 1.25], [THICK, THICK], [THICK * 0.7, THICK * 0.7]]) {
        const far = tm.len + 0.1 + hx;
        if (guard(tm.anchor[0] + tm.dir[0] * far, tm.anchor[2] + tm.dir[2] * far, hx, hz, way, "end", 1)) break;
      }
    }
    // and of the walls and rails of the track file, where the next piece does not stand right before them
    for (let k = 0; k < propLines.length; k++) {
      const { type, a, b, thin } = propLines[k];
      if (type === 0) continue;
      for (const [near, far] of [[a, b], [b, a]]) {
        const l = Math.hypot(far[0] - near[0], far[1] - near[1]) || 1, way = [(far[0] - near[0]) / l, (far[1] - near[1]) / l], at0 = beside(near[0], near[1]);
        if (!at0 || way[0] * dir[at0[0] * 2] + way[1] * dir[at0[0] * 2 + 1] < 0.4 || speeds[at0[0]] < 18) continue;
        const x = near[0] - way[0] * 0.5, z = near[1] - way[1] * 0.5;
        if (propRects.some((q, j) => j !== k && rectDistance(q, x, z) < 0.3)) continue;
        for (const [hx, hz] of [[THICK * 1.5, THICK * 1.25], [THICK, THICK], [THICK * 0.7, THICK * 0.7]]) {
          const off = 0.1 + hx;
          if (guard(near[0] - way[0] * off, near[1] - way[1] * off, hx, Math.max(hz, thin), way, "end", 1)) break;
        }
      }
    }
    // (b) Rails and walls that a car meets steeply and fast: how a car that slides straight on from further back gets there
    const cameras = broadcastCameras(track, city ? { wallAt: TOWN_WALL_AT } : undefined);
    const metHard = (a, b, steep, fast) => {
      const x = (a[0] + b[0]) * 0.5, z = (a[1] + b[1]) * 0.5, l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (b[1] - a[1]) / l, nz = -(b[0] - a[0]) / l, here = beside(x, z);
      if (!here || here[1] > 24 || wall[here[2]][here[0]] < here[1] + track.width[here[0]] * 0.5 - 1.2) return null;
      for (let k = 0; k <= 30; k++) {
        const j = at(here[0] - k), half = track.width[j] * 0.5, s = here[2] ? 1 : -1; // side vector of the slide: (-dir z, dir x) * s
        const ex = roadX[j] - dir[j * 2 + 1] * half * s, ez = roadZ[j] + dir[j * 2] * half * s, dx = x - ex, dz = z - ez, d = Math.sqrt(dx * dx + dz * dz) || 1;
        const v2 = speeds[j] * speeds[j] - 10 * d, out = (dz * dir[j * 2] - dx * dir[j * 2 + 1]) * s / d;
        if (v2 < fast * fast || out < 0 || (dx * dir[j * 2] + dz * dir[j * 2 + 1]) <= 0 || out * out > Math.min(0.5, (56 * half) / (speeds[j] * speeds[j]))) continue; // as far across as grip lets a car turn
        if (Math.abs(dx * nx + dz * nz) / d < steep) continue;
        if (!clearOfTrack(ex + dx * 0.5, ez + dz * 0.5, 0) || !clearOfTrack(ex + dx * 0.75, ez + dz * 0.75, 0)) continue;
        // across the wall, away from the road
        return dx * nx + dz * nz > 0 ? [nx, nz] : [-nx, -nz];
      }
      return null;
    };
    const line = (lines, thin, steep, fast, room, why) => {
      const need = lines.map(([a, b]) => metHard(a, b, steep, fast));
      const joined = (k) => k > 0 && Math.hypot(lines[k][0][0] - lines[k - 1][1][0], lines[k][0][1] - lines[k - 1][1][1]) < 0.4;
      // One more piece on both sides of what is met, so that nobody comes past the end of the tyres
      const wide = need.map((w, k) => w || (joined(k) && need[k - 1]) || (k + 1 < lines.length && joined(k + 1) && need[k + 1]) || null);
      for (let k = 0; k < lines.length; k++) {
        if (!wide[k]) continue;
        let e = k;
        const from = lines[k][0], angle = (q) => Math.atan2(lines[q][1][1] - lines[q][0][1], lines[q][1][0] - lines[q][0][0]);
        while (e + 1 < lines.length && wide[e + 1] && joined(e + 1) && Math.hypot(lines[e + 1][1][0] - from[0], lines[e + 1][1][1] - from[1]) < 6.2 && Math.abs(Math.sin(angle(e + 1) - angle(k))) < 0.12) e++;
        const to = lines[e][1], l = Math.hypot(to[0] - from[0], to[1] - from[1]), way = [(to[1] - from[1]) / l, -(to[0] - from[0]) / l];
        if (way[0] * wide[k][0] + way[1] * wide[k][1] < 0) { way[0] = -way[0]; way[1] = -way[1]; }
        const mx = (from[0] + to[0]) * 0.5, mz = (from[1] + to[1]) * 0.5;
        if (l > 1.4) for (const hx of [THICK, 0.7, 0.36]) {
          const off = thin + 0.1 + hx, x = mx - way[0] * off, z = mz - way[1] * off;
          if (cameras.some((c) => Math.hypot(c.pos[0] - x, c.pos[2] - z) < l * 0.5 + 1.4)) break;
          if (guard(x, z, hx, l * 0.5 - 0.06, way, why, room)) break;
        }
        k = e;
      }
    };
    line(perimeterLayout.railSpans.map(([a, b]) => [[a[0], a[2]], [b[0], b[2]]]), 0.2, 0.55, 33, 2.4, "rail");
    line(propLines.filter((p) => p.type === 2).map(({ a, b }) => [a, b]), 0.22, 0.42, 25, 1, "wall");
    // (c) Whatever hard thing still stands open to the road
    const reach = barrierReach(track, perimeterLayout.railSpans.map(([a, b]) => [a[0], a[2], b[0], b[2]]).concat(propLines.map(({ a, b }) => [...a, ...b]))).wall;
    for (const c of worldColliders.concat(city?.colliders ?? [])) {
      if (c.kind !== COLLIDER_KIND.FLOODLIGHT_MAST && c.kind !== COLLIDER_KIND.BREAKABLE_POST && (c.kind !== COLLIDER_KIND.MOVABLE || c.mass < 300)) continue;
      const here = beside(c.pos[0], c.pos[2], 32);
      if (!here || here[1] > 20 || pitLane?.waypoints.some((p) => Math.hypot(p[0] - c.pos[0], p[2] - c.pos[2]) < 14)) continue;
      const [i, off, s] = here;
      let open = 0;
      for (let k = -6; k <= 2; k++) { const j = at(i + k); if (reach[s][j] > off + track.width[j] * 0.5) open++; }
      if (open < 2) continue;
      // Two blocks: one against cars that come across, one against cars that come along
      const r = Math.max(c.half[0], c.half[2]), out = s ? 1 : -1, ox = -dir[i * 2 + 1] * out, oz = dir[i * 2] * out;
      for (const a of r > 1.5 ? [0.35] : [0.45, 1.2]) {
        const way = [ox * Math.cos(a) + dir[i * 2] * Math.sin(a), oz * Math.cos(a) + dir[i * 2 + 1] * Math.sin(a)], far = r > 1.5 ? Math.min(c.half[0], c.half[2]) + 0.9 : r + 0.5;
        for (const [hx, hz] of [[THICK, Math.max(THICK * 1.5, Math.min(r, 3))], [THICK, THICK], [0.7, 0.7]]) if (guard(c.pos[0] - way[0] * (far + hx), c.pos[2] - way[1] * (far + hx), hx, hz, way, "thing", 2)) break;
      }
    }
  }

  // ------------------------------------------- 10. Circuit marker foam boards
  const signPlacements = [];
  // No circuit leaves a rock bare where a car comes off fast: what no rail or tyre wall covers has been cleared away
  const topSpeeds = roadSpeeds(track, kappa), barrierLines = (perimeterLayout?.railSpans ?? []).map(([a, b]) => [a[0], a[2], b[0], b[2]])
    .concat(propRects.map((q) => { const [a, b] = [rectPoint(q, -q.hx, 0), rectPoint(q, q.hx, 0)]; return [a[0], a[1], b[0], b[1]]; }));
  const cleared = rocksInTheWay(track, desertBouldersAll.concat(desertMesasAll), barrierLines, topSpeeds);
  // Nor a tree: the wood begins behind the run-off, or half that far out where a rail stands in between, because cars go over it
  const treesInTheWay = (trees, at = (t) => t.p) => new Set([...rocksInTheWay(track, trees.map((t) => ({ t, p: at(t), sx: 0.8, sz: 0.8 })), barrierLines, topSpeeds, 0.5)].map((q) => q.t));
  if (props) for (const t of treesInTheWay([conifers, broads, woodland, woodlandBroad].flat().filter((t) => distToTrackXZ(t.p[0], t.p[2]) < 60))) cleared.add(t);
  if (cleared.size) {
    desertBouldersAll = desertBouldersAll.filter((b) => !cleared.has(b));
    desertMesasAll = desertMesasAll.filter((b) => !cleared.has(b));
  }
  const rockRects = desertBouldersAll.concat(desertMesasAll).map((b) => itemRect(b.p[0], b.p[2], b.rot, [b.sx, 1, b.sz]));
  for (const f of formations) rockRects.push(itemRect(f.x, f.z, f.yaw, [f.hx, 1, f.hz]));
  rockRects.push(...tyreRects);
  {
    const clearOfCameras = broadcastClearanceRaw(track, city ? { wallAt: TOWN_WALL_AT } : undefined);
    const place = (index, fraction, direction, label, meters = 0, sector = false, hides = false) => {
      const f = frame(index), next = (index + 1) % n;
      const nc = track.center[next], nt = track.tangent[next], nu = track.up[next];
      const c = [
        f.c[0] + (nc[0] - f.c[0]) * fraction,
        f.c[1] + (nc[1] - f.c[1]) * fraction,
        f.c[2] + (nc[2] - f.c[2]) * fraction,
      ];
      let tx = f.t[0] + (nt[0] - f.t[0]) * fraction;
      let ty = f.t[1] + (nt[1] - f.t[1]) * fraction;
      let tz = f.t[2] + (nt[2] - f.t[2]) * fraction;
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen; ty /= tLen; tz /= tLen;

      let ux = f.u[0] + (nu[0] - f.u[0]) * fraction;
      let uy = f.u[1] + (nu[1] - f.u[1]) * fraction;
      let uz = f.u[2] + (nu[2] - f.u[2]) * fraction;
      const uLen = Math.hypot(ux, uy, uz) || 1;
      ux /= uLen; uy /= uLen; uz /= uLen;

      let sx = uy * tz - uz * ty;
      let sy = uz * tx - ux * tz;
      let sz = ux * ty - uy * tx;
      const sLen = Math.hypot(sx, sy, sz) || 1;
      sx /= sLen; sy /= sLen; sz /= sLen;

      const half = (track.width[index] + (track.width[next] - track.width[index]) * fraction) / 2;
      const width = meters ? 2.38 : sector ? 1.96 : 2.91;
      const height = meters ? 1.23 : sector ? 1.02 : 1.19;
      const offsets = meters ? [2.9, 4.2, 5.5, 6.5] : sector ? [3.5, 5.5, 6.5] : [4.1, 5.5, 6.5];

      for (const extra of offsets) {
        const px = c[0] + sx * direction * (half + extra);
        let py = c[1] + sy * direction * (half + extra);
        const pz = c[2] + sz * direction * (half + extra);
        if (!clearOfTrack(px, pz, 1.6) || !clearOfProps(px, pz, width / 2)) continue;
        if (sector && signPlacements.some((other) => {
          const dx = px - other.p[0], dy = py - other.p[1], dz = pz - other.p[2];
          return dx * dx + dy * dy + dz * dz < 16;
        })) continue;
        const hit = groundHit(px, pz);
        if (props && (!hit || hit.face.normal.y < APRON_COS)) continue;
        py = hit ? hit.point.y : py - (extra * 1.2) / 8;
        const p = [px, py, pz];
        if (!clearOfCameras(p, width, height)) continue;
        if (!hides && inSight(px, pz, width * 0.5)) continue;

        const tiltScale = -direction * (meters || sector ? 0.19 : 0.71);
        let nx = -tx + sx * tiltScale;
        let nz = -tz + sz * tiltScale;
        const nLen = Math.hypot(nx, nz) || 1;
        nx /= nLen; nz /= nLen;
        const normal = [nx, 0, nz];
        // upY (0,1,0) x normal = (nz, 0, -nx)
        const right = [nz, 0, -nx];
        // boardCenter = local (0, 1.35, 0) * scale(width, height, 1) + p
        const boardCenter = [p[0], p[1] + 1.35 * height, p[2]];
        const yaw = Math.atan2(normal[0], normal[2]);
        const rect = itemRect(p[0], p[2], yaw, [width * 0.5, 1, 0.16]);
        if (!rectClearOf(solidRects, rect, 0.1) || !rectClearOf(rockRects, rect, 0.1)) continue;
        if (pitLane?.waypoints.some(pt => rectDistance(rect, pt[0], pt[2]) < 3.15)) continue;
        const bCid = registerItem(addItem("foam_board", "", p[0], p[2], yaw, [width * 0.5, height * 0.95, 0.16], { y: p[1], variant: signPlacements.length }));
        signPlacements.push({
          p,
          right,
          normal,
          label,
          direction,
          meters,
          sector,
          width,
          height,
          boardCenter,
          yaw,
          colliderId: bCid,
        });
        return true;
      }
      return false;
    };

    // A board may move or change sides to leave the view from the banks open, but drivers always get it.
    for (const b of guide.boards) {
      const set = (side, hides) => place(b.index, b.fraction, side, String(b.meters), b.meters, false, hides);
      set(b.direction, false) || set(-b.direction, false) || set(b.direction, true);
    }
    guide.turns.forEach((turn, i) => {
      for (const shift of [0, -5, -9, 5, -14, -20, 10, -27]) if (place(at(turn.peakIdx + shift), 0, turn.direction, "T" + (i + 1))) return;
      place(turn.peakIdx, 0, turn.direction, "T" + (i + 1), 0, false, true);
    });
    track.checkpoints.forEach((cp, i) => {
      const label = "S" + (i + 2);
      for (const hides of [false, true]) for (const side of [1, -1]) if (place(cp, 0, side, label, 0, true, hides)) return;
    });
  }

  // ------------------------------------------- 11. Flexible apex bollards
  const apexBollardSites = [];
  for (let i = 0; i < apexBollardPos.length; i++) {
    const bp = apexBollardPos[i];
    if (pitLane?.waypoints.some(pt => Math.hypot(pt[0] - bp[0], pt[2] - bp[2]) < 2.5)) continue;
    const blCid = registerItem(addItem("flex_bollard", "", bp[0], bp[2], 0, [0.12, 0.28, 0.12], { y: bp[1], variant: i }));
    apexBollardSites.push({ p: bp, index: i, colliderId: blCid });
  }
  // Canvas, poles and rope posts: things that give way at once
  if (pitPlacement) {
    const { base, th0, fwdOut, pitL } = pitPlacement;
    const wallZ = -6.1 + (pitPlacement.wallShift ?? 0);
    const along = -pitL * 0.5 - 1.35 - pitNose;
    addItem("pit_bollard", "pit", base[0] + th0[0] * along + fwdOut[0] * wallZ, base[2] + th0[2] * along + fwdOut[2] * wallZ, 0, [0.18, 0.6, 0.18]);
  }
  registerItems(() => true);
  if (city) {
    // Every wall must stand. Where the circuit itself needs much, the town's last things go (trees in gardens, then what
    // stands on the pavement); its props and the first of its colliders are in the same order. Trees beyond the town keep a few.
    const over = worldColliders.length + city.colliders.length - (MAX_WORLD_COLLIDERS - TOWN_LEAVES);
    if (over > 0) { city.props.splice(-over); city.colliders.splice(city.props.length, over); }
    for (const c of city.colliders) c.id = addWorldCollider(c);
  }

  // ------------------------------------------- 12. Rock formations, trees and boulders a car can reach
  for (const f of formations) {
    if (f.gap > 120) continue;
    const foot = f.lo - 1, top = f.hi + f.h, c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    for (const [u, w, hu, hw] of rockBoxes(f, noise)) {
      addWorldCollider({
        kind: CK_BOULDER, material: CM_ROCK, pos: [f.x + c * u + s * w, (foot + top) * 0.5, f.z - s * u + c * w], yaw: f.yaw,
        half: [hu, (top - foot) * 0.5, hw], tag: "rock_wall",
      });
    }
  }
  const loose = new Set(cleared); // within reach but beyond the last collider slot, inside a rock, or cleared away: not drawn either
  {
    const treeCands = [];
    // Nothing grows out of a boulder: a trunk that would stand inside one is neither solid nor drawn.
    const rocks = desertBouldersAll.map((b) => itemRect(b.p[0], b.p[2], b.rot, [b.sx * 0.78, 1, b.sz * 0.78]))
      .concat(desertMesasAll.map((b) => itemRect(b.p[0], b.p[2], b.rot, [b.sx * 0.84, 1, b.sz * 0.84])));
    const inRock = (x, z) => rocks.some((q) => Math.abs(x - q.cx) < q.rad + 0.5 && Math.abs(z - q.cz) < q.rad + 0.5 && rectDistance(q, x, z) < 0.5);
    const pushTreeCands = (arr, isBroad) => {
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        const d = distToTrackXZ(t.p[0], t.p[2]);
        if (d <= TREE_REACH && (loose.has(t) || inRock(t.p[0], t.p[2]))) {
          loose.add(t);
          continue;
        }
        // Beyond the first rows the ones that find no slot are spread out, not all at the back.
        const spread = (Math.imul(treeCands.length + 1, 0x9e3779b1) >>> 0) / 4294967296;
        if (d <= TREE_REACH) treeCands.push({ t, isBroad, d: d < 42 ? d : 42 + spread * 43 });
      }
    };
    pushTreeCands(conifers, false);
    pushTreeCands(broads, true);
    pushTreeCands(woodland, false);
    pushTreeCands(woodlandBroad, true);
    treeCands.sort((a, b) => a.d - b.d);

    const boulderCands = [];
    let priorityBoulderCount = 0;
    for (let i = 0; i < desertBouldersAll.length; i++) {
      const b = desertBouldersAll[i];
      const d = distToTrackXZ(b.p[0], b.p[2]);
      if (terrain && d > 110) continue;
      const tier = b.isTalus || d <= 40.0 ? 1 : 2;
      if (tier <= 1) priorityBoulderCount++;
      const sortKey = tier === 2 ? d - Math.max(b.sx, b.sz) * 3.0 : d;
      boulderCands.push({ b, d, tier, sortKey, isMesa: false });
    }
    for (let i = 0; i < desertMesasAll.length; i++) {
      const b = desertMesasAll[i];
      const d = distToTrackXZ(b.p[0], b.p[2]);
      priorityBoulderCount++;
      boulderCands.push({ b, d, tier: 0, sortKey: d, isMesa: true });
    }
    boulderCands.sort((a, b) => (a.tier - b.tier) || (a.sortKey - b.sortKey));

    const availSlots = Math.max(0, MAX_WORLD_COLLIDERS - worldColliders.length);
    const reserveBoulders = Math.min(
      availSlots,
      Math.max(Math.min(boulderCands.length, 1400), Math.min(priorityBoulderCount, Math.floor(availSlots * 0.60))),
    );
    const maxTrees = Math.max(0, MAX_WORLD_COLLIDERS - worldColliders.length - reserveBoulders);
    for (let i = 0; i < treeCands.length && i < maxTrees; i++) {
      const { t, isBroad } = treeCands[i];
      const trunkR = clamp((isBroad ? 0.52 : 0.45) * t.scale, 0.40, 0.82);
      addWorldCollider({
        kind: CK_TREE,
        material: CM_WOOD,
        pos: [t.p[0], t.p[1] + 4.0, t.p[2]],
        yaw: t.rot,
        half: [trunkR, 4.0, trunkR],
      });
    }
    for (let i = maxTrees; i < treeCands.length; i++) loose.add(treeCands[i].t);
    const maxBoulders = Math.max(0, MAX_WORLD_COLLIDERS - worldColliders.length);
    for (let i = maxBoulders; i < boulderCands.length; i++) if (boulderCands[i].d <= TREE_REACH + 12) loose.add(boulderCands[i].b);
    for (let i = 0; i < boulderCands.length && i < maxBoulders; i++) {
      const { b, isMesa } = boulderCands[i];
      const scaleXZ = isMesa ? 0.84 : 0.78;
      const scaleY = isMesa ? 0.56 : 0.50;
      addWorldCollider({
        kind: CK_BOULDER,
        material: CM_ROCK,
        pos: [b.p[0], b.p[1] + b.sy * (isMesa ? 0.20 : 0.06), b.p[2]],
        yaw: b.rot,
        half: [Math.max(0.28, b.sx * scaleXZ), Math.max(0.35, b.sy * scaleY), Math.max(0.28, b.sz * scaleXZ)],
      });
    }
  }

  const drawn = (list) => (loose.size ? list.filter((o) => !loose.has(o)) : list);

  return {
    circuit,
    club,
    ridge,
    biome,
    seed,
    baseSeed,
    forestSeed,
    gisRInOffset,
    minY,
    maxCY,
    cx,
    cz,
    maxR,
    groundY,
    ext: track.ext ?? null,
    terrainCover,
    landscapeSeeds,
    moabFoothillStart,
    moabFoothillEnd,
    moabValleySample,
    moabValleySurfaceY,
    groundHit,
    sampleGroundHeight,
    kappa,
    guide,
    zones,
    distToTrackXZ,
    clearOfTrack,
    clearOfProps,
    clearOfBuildings,
    buildingFootprints: claims.map((q) => ({ x: q.cx, z: q.cz, r: q.rad, rect: q })),
    mainStandOut,
    mainStraightLen,
    standDefs,
    pitPlacement,
    pitLane,
    raceDaySites,
    items,
    banks,
    railCrowds,
    city,
    pitWindsockSite,
    mastSites,
    marshalSites,
    flagSites,
    conifers: drawn(conifers),
    broads: drawn(broads),
    woodland: drawn(woodland),
    woodlandBroad: drawn(woodlandBroad),
    moabValleySage,
    boulders: drawn(boulders),
    mesas: drawn(mesas),
    talusBoulders: drawn(talusBoulders),
    land: { noise, woodShare, openShare, broadShare, inSight, nearPath, street, reach: TREE_REACH },
    formations,
    farms,
    paths,
    yards,
    v1TireStacks,
    tyreRows,
    treesInTheWay,
    v1ArmcoUse,
    perimeterLayout,
    guardrailLayout,
    signPlacements,
    apexBollardPos,
    apexBollardSites,
    worldColliders,
  };
}

/** Build only the deterministic worldColliders array (returns [] for non-TRK1 / invalid tracks). */
export function buildWorldColliders(trackOrBytes, hash = null) {
  const layout = buildWorldLayout(trackOrBytes, hash);
  return layout ? layout.worldColliders : [];
}

/** Pack worldColliders into 48-byte little-endian SimWorldCollider records (CONTRACTS / ABI 1.6). */
export function packWorldColliders(list) {
  if (!list || list.length === 0) return new Uint8Array(0);
  const count = Math.min(list.length, 4096);
  const buf = new Uint8Array(count * WORLD_COLLIDER_STRIDE);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < count; i++) {
    const c = list[i];
    const o = i * WORLD_COLLIDER_STRIDE;
    const pos = c.pos;
    const half = c.half;
    dv.setUint32(o + 0, (c.id ?? i) >>> 0, true);
    dv.setUint16(o + 4, (c.kind ?? 0) & 0xFFFF, true);
    dv.setUint16(o + 6, (c.material ?? 0) & 0xFFFF, true);
    dv.setFloat32(o + 8, pos[0], true);
    dv.setFloat32(o + 12, pos[1], true);
    dv.setFloat32(o + 16, pos[2], true);
    dv.setFloat32(o + 20, c.yaw ?? 0, true);
    dv.setFloat32(o + 24, half[0], true);
    dv.setFloat32(o + 28, half[1], true);
    dv.setFloat32(o + 32, half[2], true);
    dv.setFloat32(o + 36, c.mass ?? 0, true);
    dv.setFloat32(o + 40, c.break_speed ?? c.breakSpeed ?? 0, true);
    dv.setFloat32(o + 44, c.deform_max ?? c.deformMax ?? 0, true);
  }
  return buf;
}
