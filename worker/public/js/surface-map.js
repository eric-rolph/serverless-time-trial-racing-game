// The surface map of a version 3 circuit (docs/CONTRACTS.md §8, docs/DRIVING-NEXT.md §5): what lies where.
// The generator writes it (trackgen/surface_map.py), the kernel drives on it (physics/src/surface.c), and picture,
// sound, dust and force feedback read the same bytes here, so that none of them can disagree with the grip.
//
// Nothing in this file draws. parseSurfaceMap() gives the map; surfaceAt() the material at a place across the road;
// materialOf() what the kernel reports under a tyre (sim_tire_material) as a row of the table with its picture and sound.

import { MATERIALS } from "./materials.js";

export const SRF1_MAGIC = 0x31465253;
export const FEATURE = { controls: 1, surface: 2, car2: 4, tyre2: 8, relief: 16, road: 32 };
/** The single things of a living road, by their number in the file (physics/src/surface_relief.c). */
export const THING_KINDS = ["", "joint", "patch", "trench", "hump", "cover", "slab-joint", "bump"];
export const KERB_KINDS = ["flat", "ramped", "rumble", "sausage"];

const TABLE = MATERIALS.materials;
export const MATERIAL_ID = Object.fromEntries(TABLE.map((m) => [m.name, m.id]));

/** Where the chunks of a TRK1 file begin, or -1 for a file that has none (versions 1 and 2) or is not a track. */
export function chunksOffset(bytes) {
  if (!bytes || bytes.byteLength < 28) return -1;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x4b525453 || dv.getUint16(4, true) !== 3) return -1;
  const c = dv.getUint16(6, true), s = dv.getUint32(16, true), v = dv.getUint32(20, true), t = dv.getUint32(24, true);
  let o = 28 + 40 * s + 4 * c + 12 * v + 12 * t + 12;
  if (o + 4 > bytes.byteLength) return -1;
  o += 4 + 36 * dv.getUint32(o, true);
  return o <= bytes.byteLength ? o : -1;
}

/** Where the chunk with that magic begins in a version 3 file (its 8-byte header), or -1. */
export function chunkOffset(bytes, magic) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = chunksOffset(bytes), seen = 0; o >= 0 && o + 8 <= bytes.byteLength && seen < 64; seen++) {
    const length = dv.getUint32(o + 4, true);
    if (length % 4 !== 0 || o + 8 + length > bytes.byteLength) return -1;
    if (dv.getUint32(o, true) === magic) return o;
    o += 8 + length;
  }
  return -1;
}

function findChunk(bytes, magic) {
  const o = chunkOffset(bytes, magic);
  return o < 0 ? null : bytes.subarray(o + 8, o + 8 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(o + 4, true));
}

/** Laps the circuit's medium lasts at real life, to three quarters of its tread, as its generator worked them out (the
 *  LIF1 chunk, CONTRACTS §8); 0 for a circuit that does not say. */
export function mediumLaps(bytes) {
  const body = bytes ? findChunk(bytes, 0x3146494c) : null;
  return body?.byteLength === 8 && body[0] === 1 && body[1] === 0 ? (body[2] + 256 * body[3]) / 100 : 0;
}

/**
 * The map of a track file, or null when it has none. Throws on a map this code cannot read: another format or another
 * edition of the materials must never be shown as if it were this one.
 * stations[i] = { left, limitLeft, limitRight, crown, edges: Float32Array, materials: Uint8Array, params: Uint8Array }:
 * band k lies between (k ? edges[k-1] : left) and edges[k], in metres from the centreline, positive to the left.
 */
export function parseSurfaceMap(bytes) {
  const body = bytes ? findChunk(bytes, SRF1_MAGIC) : null;
  if (!body || body.byteLength < 8) return null;
  const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const format = dv.getUint16(0, true), edition = dv.getUint16(2, true), features = dv.getUint32(4, true);
  if (format === 1) return { features, stations: null, grid: null, session: null };
  if (format !== MATERIALS.format || edition !== MATERIALS.edition) throw new Error(`surface map of format ${format}, edition ${edition}`);
  const session = { air: dv.getInt16(8, true) / 10, road: dv.getInt16(10, true) / 10, rubber: body[12] / 255, dust: body[13] / 255 };
  const count = dv.getUint32(16, true), things = dv.getUint32(20, true);
  const grid = { x0: dv.getFloat32(24, true), z0: dv.getFloat32(28, true), nx: dv.getUint16(32, true), nz: dv.getUint16(34, true), cell: dv.getUint16(36, true) / 100, cells: null };
  const stations = new Array(count);
  let o = 40;
  for (let i = 0; i < count; i++) {
    const k = body[o];
    if (k < 1 || k > MATERIALS.maxBands || o + 12 + 4 * k > body.byteLength) throw new Error("surface map cut short");
    const st = {
      left: dv.getInt16(o + 2, true) / 100, limitLeft: dv.getInt16(o + 4, true) / 100, limitRight: dv.getInt16(o + 6, true) / 100,
      crown: dv.getInt16(o + 8, true) / 10000, edges: new Float32Array(k), materials: new Uint8Array(k), params: new Uint8Array(k),
      // How rough this stretch lies against middle age, short waves and long (0 = the file says nothing: 1 is meant).
      fine: body[o + 10] / 64, wave: body[o + 11] / 64,
    };
    o += 12;
    for (let j = 0; j < k; j++, o += 4) {
      st.edges[j] = dv.getInt16(o, true) / 100;
      st.materials[j] = body[o + 2];
      st.params[j] = body[o + 3];
      if (st.materials[j] >= TABLE.length) throw new Error("surface map names an unknown material");
    }
    stations[i] = st;
  }
  if (o + grid.nx * grid.nz > body.byteLength) throw new Error("surface map cut short");
  grid.cells = body.subarray(o, o + grid.nx * grid.nz);
  // The single things of the road, as the kernel lays them: metres along the centreline from the first station and to
  // its left, length along and width across (null = the whole road), height (+ = proud), lean in metres per metre.
  o += (grid.nx * grid.nz + 3) & ~3;
  if (o + 16 * things > body.byteLength) throw new Error("surface map cut short");
  const single = [];
  for (let j = 0; j < things; j++, o += 16) {
    const wide = dv.getUint16(o + 12, true);
    single.push({
      kind: THING_KINDS[body[o]] ?? "", edge: (body[o + 1] || 40) / 100, height: dv.getInt16(o + 2, true) / 1e5, at: dv.getUint32(o + 4, true) / 100,
      lateral: dv.getInt16(o + 8, true) / 100, length: dv.getUint16(o + 10, true) / 100, width: wide === 0xffff ? null : wide / 100, skew: dv.getInt8(o + 14) / 100,
    });
  }
  return { features, session, stations, grid, things, single };
}

/** The kind of kerb at every station, left and right of the road: 0 flat, 1 teeth, 2 rumble, 3 sausage, -1 where there is none. */
export function kerbKinds(map) {
  const n = map.stations.length, sides = [new Int8Array(n).fill(-1), new Int8Array(n).fill(-1)];
  map.stations.forEach((st, i) => st.materials.forEach((m, k) => { if (m === MATERIAL_ID.kerb) sides[st.edges[k] >= 0 ? 0 : 1][i] = st.params[k]; }));
  return sides;
}

/** Whether a single thing lies under a point `s` metres along the centreline and `lateral` metres to its left. */
export function thingCovers(thing, s, lateral, half) {
  const wide = thing.width ?? 2 * half + 2;
  if (Math.abs(lateral - thing.lateral) > wide / 2) return false;
  return Math.abs(s - thing.at - thing.skew * (lateral - thing.lateral)) <= thing.length / 2;
}

/** The outer ground at a place of the world: a material number. */
export function groundAt(map, x, z) {
  const g = map.grid;
  const cx = Math.max(0, Math.min(g.nx - 1, Math.floor((x - g.x0) / g.cell)));
  const cz = Math.max(0, Math.min(g.nz - 1, Math.floor((z - g.z0) / g.cell)));
  return g.cells[cz * g.nx + cx];
}

/**
 * The band at `lateral` metres from the centreline of a station (positive to the left): { material, param, beyond },
 * beyond = how far the place lies outside the track limit (negative inside). Null where the bands have ended and the
 * outer ground takes over (groundAt).
 */
export function surfaceAt(map, station, lateral) {
  const st = map.stations[station];
  const beyond = lateral >= 0 ? lateral - st.limitLeft : -lateral - st.limitRight;
  if (lateral > st.left || lateral < st.edges[st.edges.length - 1]) return null;
  let k = 0;
  while (k < st.edges.length - 1 && lateral < st.edges[k]) k++;
  return { material: st.materials[k], param: st.params[k], beyond };
}

/**
 * What sim_tire_material() returned, as a row of the table: name, grip, texture and so on, the name of its picture in
 * surface-looks.js and of its sound in sound-detail.js (a kerb has one sound per kind), and whether either is a stand-in.
 */
export function materialOf(code) {
  const m = TABLE[code & 255] ?? TABLE[0], kind = (code >>> 8) & 255;
  return { ...m, kind: m.name === "kerb" ? KERB_KINDS[kind] ?? KERB_KINDS[0] : null, soundName: m.sound[Math.min(kind, m.sound.length - 1)] ?? m.sound[0] };
}

/** Area of each material inside the bands, in m2, by name. `distance` = metres along the road per station (n + 1 values). */
export function surfaceAreas(map, distance) {
  const out = {};
  map.stations.forEach((st, i) => {
    let left = st.left;
    for (let k = 0; k < st.edges.length; k++) {
      const name = TABLE[st.materials[k]].name;
      out[name] = (out[name] ?? 0) + (left - st.edges[k]) * (distance[i + 1] - distance[i]);
      left = st.edges[k];
    }
  });
  return out;
}
