// A long race that survives a closed tab. While the road is green the game keeps one copy of the race on this device:
// at the end of every lap and when the player pauses. The race setup then offers to drive on from there.
//
// What is kept: the whole memory of the simulation (the car to the last bit), and the plain values of the race, the
// rivals, the stewards and the report. What the page can make again from the circuit and the field is not kept: speed
// plans, pictures, sounds, replays and the CSV recording. The copy belongs to one circuit and one build of the simulation.
// When the three-day circuit has changed since, the race goes on where the old one is kept: among the past circuits.
import { StandingStart } from "./standing-start.js";

const VERSION = 2, LONGEST = 64; // arrays above that are made from the circuit
const plain = (v) => v == null || typeof v === "number" || typeof v === "string" || typeof v === "boolean";
const small = (v) => ArrayBuffer.isView(v) ? v.length <= LONGEST : Array.isArray(v) && v.length <= LONGEST && v.every(plain);

/** The plain values of an object, and copies of those named in `deep`. */
function take(from, deep = []) {
  const out = {};
  for (const key of Object.keys(from)) {
    const v = from[key];
    if (plain(v)) out[key] = v;
    else if (deep.includes(key)) out[key] = structuredClone(v);
    else if (small(v)) out[key] = v.slice();
  }
  return out;
}
/** Puts them back. Arrays keep their identity: others hold on to them. */
function put(into, saved) {
  for (const [key, v] of Object.entries(saved)) {
    const was = into[key];
    if (ArrayBuffer.isView(v) && ArrayBuffer.isView(was)) was.set(v);
    else if (Array.isArray(v) && Array.isArray(was)) was.splice(0, was.length, ...v);
    else into[key] = v;
  }
}

/** May a copy be made now? Not behind a safety car, in the pits, off the road or while somebody works on a wreck. */
export const canKeep = (race) => race.active && race.phase === "racing" && race.limitMs !== undefined && !race._leaderHome && !race.vsc.active && !race.sc.on &&
  race._rescueLevel === 0 && !race._ghostPlayer && !race.playerInPits && !race.playerOut && !race.playerCarLeft && !race.playerCarTaken;

let store = null; // one block, used again every lap: a fresh one each time would make the collector stop the picture
/** A copy of this moment. `page`: what the page wants back. The memory in it is only good until the next call. */
export function keepRace(race, sim, report, page = {}) {
  const live = new Uint8Array(sim.e.memory.buffer);
  if (store?.length !== live.length) store = new Uint8Array(live.length);
  store.set(live);
  const { stewards: st, story } = race;
  return {
    version: VERSION, at: Date.now(), page: structuredClone(page), memory: store, sim: take(sim),
    settings: structuredClone(race.settings), wet: race.wet, teamId: race.playerTeam.id, tyreLife: race.tyreLife, referenceMs: race.referenceMs,
    grid: { rivals: race.cars.map((c) => structuredClone(c.profile)), basePace: race.basePace, slot: race.playerGridSlot },
    race: take(race, ["playerSets", "playerShelf", "_gapNote", "rule"]), cars: race.cars.map((c) => take(c, ["sets", "shelf"])), sc: take(race.sc),
    stewards: { ...take(st, ["decisions", "player", "rivals"]), _cases: [], _hits: [] },
    story: Object.fromEntries(Object.entries(story).filter(([key]) => key !== "race").map(([key, v]) => [key, structuredClone(v)])),
    report: { ...take(report, ["laps", "services", "suspensions"]), start: take(report.start) },
  };
}

/**
 * Where a kept race can go on: { here: true } on this page, { go } at that address, or { why } it cannot, in words for the
 * player. `key` is the event of this page, `today` the circuit the plain address opens, `past` the index of the archive, `own` the circuits from files on
 * this device (own-circuits.js).
 */
export function wayOn(saved, { key, today = "", past = [], own = [] }) {
  if (saved.version !== VERSION) return { why: "It was saved by an earlier version of the game." };
  if (saved.page.key === key) return { here: true };
  const parts = (k) => /^([0-9a-f]{16})-(\w+)-w(\d+)(-wet)?$/.exec(k) ?? [], [, track, sim, layout] = parts(saved.page.key), now = parts(key);
  if (!track || sim !== now[2]) return { why: "The physics of the car have changed since." };
  if (layout !== now[3]) return { why: "The barriers have been moved since." };
  const query = new URLSearchParams(), mine = own.find((c) => c.id === track), line = mine ?? past.find((c) => c.id === track);
  if (track !== today) {
    if (!mine && !line?.drivable) return { why: "Its circuit is not among the past circuits." };
    query.set(mine ? "own" : "archive", track);
  }
  if (saved.wet) query.set("surface", "wet");
  return { go: query.size ? `?${query}` : "", circuit: saved.page.circuit || line?.name || "" };
}

/** What setupRace needs to line up the same field. */
export const gridOf = (saved) => ({ ...saved.grid });

/** Sets a race that has just been lined up with `gridOf` back to the saved moment. */
export function resumeRace(saved, race, sim, report) {
  const memory = sim.e.memory, missing = saved.memory.length - memory.buffer.byteLength;
  if (missing > 0) memory.grow(Math.ceil(missing / 65536));
  new Uint8Array(memory.buffer).set(saved.memory);
  put(sim, saved.sim);
  put(race, saved.race);
  race.cars.forEach((c, i) => { put(c, saved.cars[i]); if (c.retired) race.removeWreck(i); });
  put(race.sc, saved.sc);
  put(race.stewards, saved.stewards);
  race.stewards._race = race;
  Object.assign(race.story, saved.story);
  const { start, ...rest } = saved.report;
  Object.assign(report, rest, { start: Object.assign(new StandingStart(), start) });
  race._standingsDirty = true;
}

// ---------------------------------------------------------------- one place on this device
const DB = "apex-race", STORE = "race", KEY = "now";
const open = () => new Promise((done, fail) => {
  const ask = indexedDB.open(DB, 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore(STORE);
  ask.onsuccess = () => done(ask.result);
  ask.onerror = () => fail(ask.error);
});
async function work(mode, act) {
  const db = await open();
  try {
    return await new Promise((done, fail) => {
      const t = db.transaction([STORE], mode), ask = act(t.objectStore(STORE));
      t.oncomplete = () => done(ask?.result);
      t.onerror = t.onabort = () => fail(t.error);
    });
  } finally { db.close(); }
}
const PIECE = 1 << 20;
/** Packs the memory a megabyte at a time, so that no picture waits for it. */
async function pack(bytes) {
  const gz = new CompressionStream("gzip"), all = new Response(gz.readable).arrayBuffer(), to = gz.writable.getWriter();
  for (let i = 0; i < bytes.length; i += PIECE) {
    await to.write(bytes.slice(i, i + PIECE));
    await new Promise((next) => setTimeout(next, 0));
  }
  await to.close();
  return all;
}
const unpack = async (packed) => new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

export class RaceKeeper {
  constructor() { this.busy = null; this.turn = 0; }
  /** `take()` makes the copy; true once it is stored. Nothing happens while the last one is still being written. */
  save(take) {
    if (this.busy) return this.busy;
    const turn = this.turn, { memory, ...rest } = take();
    this.busy = pack(memory).then(async (packed) => turn === this.turn && (await work("readwrite", (s) => s.put({ ...rest, packed }, KEY)), true))
      .catch(() => false /* no room or no storage: the race goes on without a copy */).finally(() => { this.busy = null; });
    return this.busy;
  }
  /** The copy without its memory, also one from another circuit: ask wayOn(). */
  async look() {
    try { const s = await work("readonly", (st) => st.get(KEY)); return s?.page?.key && s.race ? s : null; } catch { return null; }
  }
  async open(saved) { return { ...saved, memory: await unpack(saved.packed) }; }
  async drop() { this.turn++; try { await this.busy; await work("readwrite", (s) => s.delete(KEY)); } catch { /* nothing there */ } }
}
