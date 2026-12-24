// Circuits of the past, to look at and to drive. Everything is a static file, so browsing asks the referee for nothing.
// Times and medals are kept, names of players are not.
import { houseLaps } from "./house-laps.js";
import { unpackLog } from "./lap-store.js";
import { unpacked } from "./packed.js";

const FOLDER = "/archive/";
let list = null;

async function json(url, get) {
  const r = await get(url);
  if (!r.ok) throw new Error(`The archive did not answer (${r.status})`);
  return r.json();
}
const unzip = async (response) => (await unpacked(new Uint8Array(await response.arrayBuffer()))).buffer;

export const archive = {
  /**
   * Newest first: { id, name, venue, startsAt, endsAt, lengthM, turns, outline: [[x, z], ...] in 0..100, bestMs, laps,
   * drivable }. An empty list when there is no archive yet.
   */
  async index({ get = (url) => fetch(url) } = {}) {
    list ??= json(`${FOLDER}index.json`, get).then((a) => (Array.isArray(a?.circuits) ? a.circuits : []));
    try { return await list; } catch { list = null; return []; }
  },

  /**
   * One circuit: { ...its line in the index, standings: [{ rank, ms, medal }], times, trackBuffer, ghosts, sameCar }.
   * `sim` is the kernel this page runs. With another one the old inputs drive elsewhere: no ghosts then, and the times
   * belong to an earlier car. Nothing driven here is ranked: pass { archive: true } to whyUnranked().
   */
  async open(id, { sim = "", get = (url) => fetch(url) } = {}) {
    if (!/^[0-9a-f]{16}$/.test(id)) throw new Error("No such circuit");
    const line = (await this.index({ get })).find((c) => c.id === id), base = `${FOLDER}${id}/`;
    if (!line) throw new Error("This circuit is not in the archive");
    const meta = await json(`${base}meta.json`, get), sameCar = meta.sim === sim;
    let trackBuffer = null;
    if (line.drivable) {
      const r = await get(`${base}track.bin`);
      if (!r.ok) throw new Error("The circuit could not be loaded");
      trackBuffer = await unzip(r);
    }
    const ghosts = !sameCar ? [] : meta.replays.map((g) => ({
      ...g,
      log: async () => {
        const r = await get(`${base}${g.file}`);
        if (!r.ok) throw new Error("The replay could not be loaded");
        return unpackLog(new Uint8Array(await r.arrayBuffer()));
      },
    }));
    return {
      ...line, standings: meta.standings, times: meta.times, trackBuffer, ghosts, sameCar,
      house: sameCar ? await houseLaps.load(id, sim, { folder: base, get }) : null,
      note: sameCar ? "" : "These times were set with an earlier car.",
    };
  },

  /** For tests. */
  forget() { list = null; },
};
