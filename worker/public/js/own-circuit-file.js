// A circuit file that somebody made (docs/CIRCUIT-IMPORT.md) comes from a stranger. Before any other part of the game
// reads it, every length, count, index and number in it is checked here, and its size is capped. Nothing in this file
// trusts a value that it has not compared with the bytes that are there. The layout is docs/CONTRACTS.md §8.
import { FEATURE, MATERIAL_ID, parseSurfaceMap } from "./surface-map.js";
import { parseTrack } from "./track.js";

export const MAX_FILE = 6 * 1024 * 1024; // the largest circuit of the game has 2.3 MB
const MOST = { samples: 2600, verts: 90_000, tris: 170_000, props: 1800, text: 65_536, things: 4000, cells: 4_000_000 };
const TRX1 = 0x31585254, SRF1 = 0x31465253, TYR1 = 0x31525954, LIF1 = 0x3146494c;
const DAMAGED = "This circuit file is damaged", OTHER = "This circuit file was made for another version of the game. Build it again.";

const fail = (what) => { throw new Error(`${DAMAGED} (${what}).`); };
const within = (v, low, high, what) => { if (!(typeof v === "number" && v >= low && v <= high)) fail(what); return v; }; // false for NaN too
const whole = (v, low, high, what) => { if (!Number.isInteger(v)) fail(what); return within(v, low, high, what); };
/** Letters, digits and plain marks: nothing that is code in a page, and nothing that turns text round. */
const NAME = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’()!?+\-–]*$/u;
const title = (v, most, what) => { if (typeof v !== "string" || v.length > most || !NAME.test(v)) fail(what); };

/** An object with these fields and no others. A field is a check, or [check] when it may be missing. */
function shaped(o, fields, what) {
  if (!o || typeof o !== "object" || Array.isArray(o)) fail(what);
  for (const key of Object.keys(o)) if (!Object.hasOwn(fields, key)) fail(`${what}: unknown field`);
  for (const [key, rule] of Object.entries(fields)) {
    const own = Object.hasOwn(o, key);
    if (Array.isArray(rule)) { if (own) rule[0](o[key]); } else if (own) rule(o[key]); else fail(`${what}: ${key} is missing`);
  }
}
function list(v, most, what, check) {
  if (!Array.isArray(v) || v.length > most) fail(what);
  v.forEach(check);
}

/** The circuit's own description (TRX1). `S` samples, `room`: mesh vertices that can be open terrain. */
function checkWords(ext, S, room) {
  const at = (v) => whole(v, 0, S - 1, "a place on the lap"), num = (low, high, what) => (v) => within(v, low, high, what);
  const side = (v) => { if (v !== 1 && v !== -1) fail("a side"); }, one = (...of) => (v) => { if (!of.includes(v)) fail("an unknown word"); };
  const metres = num(0, 400, "a length"), percent = num(-100, 100, "a slope");
  shaped(ext, {
    v: one(1), seed: (v) => whole(v, 0, 2 ** 53 - 1, "the seed"), name: (v) => title(v, 26, "the name"),
    character: one("power", "technical", "flowing", "stadium", "mountain", "street"), biome: one("alpine", "eifel", "moab"),
    terrain: (t) => shaped(t, { verts: (v) => whole(v, 1, room, "the land"), cell: num(1, 50, "the land"), r0: num(1, 3000, "the land"), r1: num(1, 3000, "the land") }, "the land"),
    corners: (v) => list(v, 60, "the corners", (c) => shaped(c, {
      i0: at, apex: at, i1: at, dir: side, type: one("hairpin", "single", "tightening", "opening", "double", "chicane", "ess", "bend"), deg: num(0, 720, "a corner"),
      r: num(0, 1e5, "a corner"), vIn: num(0, 200, "a speed"), vApex: num(0, 200, "a speed"), name: [(n) => title(n, 32, "the name of a corner")],
    }, "a corner")),
    zones: (v) => list(v, 20, "the overtaking places", (z) => shaped(z, { i0: at, i1: at }, "an overtaking place")),
    features: [(v) => list(v, 10, "the sequences", (f) => shaped(f, {
      i0: at, apex: at, i1: at, dir: side, kind: (k) => { if (typeof k !== "string" || !/^[a-z _-]{1,40}$/i.test(k)) fail("a sequence"); }, entryM: metres, exitM: metres, approachPct: percent, gradeMinPct: percent,
      riseM: num(-200, 200, "a height"), bankMinDeg: percent, bankMaxDeg: percent, recoveryPct: percent,
    }, "a sequence"))],
    banks: (v) => list(v, 12, "the banks", (b) => shaped(b, { i: at, side, len: num(5, 120, "a bank"), toe: num(5, 60, "a bank"), depth: num(3, 60, "a bank"), rise: num(0, 15, "a bank") }, "a bank")),
    pads: (v) => list(v, 12, "the terraces", (p) => shaped(p, { i: at, side, len: num(5, 120, "a terrace"), front: num(5, 60, "a terrace"), depth: num(3, 60, "a terrace"), y: num(-500, 500, "a terrace") }, "a terrace")),
    gravel: [(v) => list(v, 24, "the gravel", (g) => shaped(g, { i0: at, n: (n) => whole(n, 1, S >> 2, "the gravel"), apex: at }, "the gravel"))],
    pits: [side],
  }, "the description");
}

/** The chunks behind the props: each known, none twice, and together exactly to the end of the file. */
function checkChunks(bytes, dv, from, S, room) {
  const found = new Map();
  for (let o = from; o < bytes.byteLength;) {
    if (o + 8 > bytes.byteLength) fail("it ends early");
    const magic = dv.getUint32(o, true), length = dv.getUint32(o + 4, true);
    if (length % 4 || o + 8 + length > bytes.byteLength) fail("it ends early");
    if (![TRX1, SRF1, TYR1, LIF1].includes(magic)) throw new Error(OTHER);
    if (found.has(magic)) fail("a part is there twice");
    found.set(magic, { at: o + 8, length });
    o += 8 + length;
  }
  const words = found.get(TRX1), map = found.get(SRF1);
  if (!words || !map) throw new Error(OTHER);
  if (words.length < 2 || words.length > MOST.text) fail("the description");
  let ext;
  try { ext = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(words.at, words.at + words.length))); } catch { fail("the description"); }
  checkWords(ext, S, room);

  if (map.length < 40) throw new Error(OTHER);
  const m = map.at, features = dv.getUint32(m + 4, true), things = dv.getUint32(m + 20, true), nx = dv.getUint16(m + 32, true), nz = dv.getUint16(m + 34, true);
  if (dv.getUint16(m, true) !== 2 || !(features & FEATURE.surface)) throw new Error(OTHER);
  if (dv.getUint32(m + 16, true) !== S) fail("the surface has another length");
  if (things > MOST.things || nx < 1 || nz < 1 || nx * nz > MOST.cells || nx * nz + 16 * things > map.length) fail("the surface");
  for (const o of [24, 28]) within(dv.getFloat32(m + o, true), -4000, 4000, "the surface");
  within(dv.getUint16(m + 36, true), 50, 2000, "the surface");
  let surface;
  try { surface = parseSurfaceMap(bytes); } catch (error) { if (/edition|unknown material/.test(error.message)) throw new Error(OTHER); fail("the surface"); } // its own message may quote the file
  const known = Object.keys(MATERIAL_ID).length;
  for (const cell of surface.grid.cells) if (cell >= known) fail("the surface");
  for (const st of surface.stations) {
    let left = st.left;
    for (let k = 0; k < st.edges.length; k++) {
      if (!(st.edges[k] < left) || (st.materials[k] === MATERIAL_ID.kerb && st.params[k] > 3)) fail("the surface");
      left = st.edges[k];
    }
    if (!(st.left <= 40 && left >= -40 && st.limitLeft > 0 && st.limitRight > 0)) fail("the surface");
  }
}

/**
 * Checks the bytes of a circuit file and returns parseTrack()'s answer. Throws an Error with a sentence for the player.
 * It takes about a tenth of a second and allocates nothing by a number from the file that was not compared with its size.
 */
export function readOwnCircuit(data) {
  if (data.byteLength > MAX_FILE) throw new Error("This file is too large for a circuit. The most is 6 MB.");
  const bytes = new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength).slice(), dv = new DataView(bytes.buffer);
  if (bytes.byteLength < 28 || dv.getUint32(0, true) !== 0x4b525453) {
    throw new Error(bytes[0] === 0x7b ? "This is the drawing of a circuit. Build it with circuit_import.py first and open the .bin file." : "This is not a circuit file.");
  }
  if (dv.getUint16(4, true) !== 3) throw new Error(OTHER);
  const gates = dv.getUint16(6, true), S = dv.getUint32(16, true), V = dv.getUint32(20, true), T = dv.getUint32(24, true);
  if (gates < 1 || gates > 32 || S < 600 || S > MOST.samples || V < 12 * S + 5 || V > MOST.verts || T < 22 * S || T > MOST.tris) fail("its size");
  const mesh = 28 + 40 * S + 4 * gates, end = mesh + 12 * V + 12 * T + 12;
  if (end + 4 > bytes.byteLength) fail("it ends early");
  const props = dv.getUint32(end, true), chunks = end + 4 + 36 * props;
  if (props > MOST.props || chunks > bytes.byteLength) fail("it ends early");
  checkChunks(bytes, dv, chunks, S, V - 4 - 12 * S);

  const track = parseTrack(bytes.buffer), { center, up, tangent, width, verts, tris } = track;
  const unit = (v) => v.every((x) => x >= -1.01 && x <= 1.01) && Math.abs(Math.hypot(...v) - 1) < 0.02;
  let length = 0;
  for (let i = 0; i < S; i++) {
    const p = center[i];
    if (!(Math.abs(p[0]) < 3000 && Math.abs(p[1]) < 500 && Math.abs(p[2]) < 3000)) fail("the road");
    if (!unit(up[i]) || !unit(tangent[i]) || up[i][1] < 0.9) fail("the road");
    within(width[i], 8, 17, "the width of the road");
  }
  for (let i = 0; i < S; i++) {
    const a = center[i], b = center[(i + 1) % S], t = tangent[i], u = tangent[(i + 1) % S];
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], step = Math.hypot(...d);
    if (!(step > 1.8 && step < 3.4) || Math.abs(d[1]) > 0.3 * step) fail("the road");
    if (d[0] * t[0] + d[1] * t[1] + d[2] * t[2] < 0.9 * step || t[0] * u[0] + t[1] * u[1] + t[2] * u[2] < 0.95) fail("the road");
    if (Math.abs(width[i] - width[(i + 1) % S]) > 0.5) fail("the width of the road");
    length += step;
  }
  within(length, 1900, 6500, "the length of the lap");
  track.checkpoints.forEach((c, k, all) => whole(c, k ? all[k - 1] + 1 : 1, S - 1, "the sectors"));
  within(track.spawnIndex, 0, S - 1, "the start");
  within(dv.getFloat32(mesh + 12 * V + 12 * T + 4, true), -7, 7, "the start");
  for (let i = 0; i < verts.length; i++) if (!(Math.abs(verts[i]) < 4000)) fail("the land");
  for (let i = 0; i < 12 * S; i++) { // the road ribbon lies first, four points for every sample (the land around it is anywhere)
    const c = center[i < 4 * S ? i >> 2 : (i - 4 * S) >> 3];
    if (Math.hypot(verts[3 * i] - c[0], verts[3 * i + 2] - c[2]) > 80) fail("the land");
  }
  for (let i = 0; i < tris.length; i++) if (tris[i] >= V) fail("the land");
  for (const p of track.props) {
    whole(p.type, 0, 2, "a barrier"); within(p.yaw, -7, 7, "a barrier");
    for (const v of p.pos) within(v, -3000, 3000, "a barrier");
    for (const v of p.half) within(v, 0.05, 10, "a barrier");
  }
  return track;
}
