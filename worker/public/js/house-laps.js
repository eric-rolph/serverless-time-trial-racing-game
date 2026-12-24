// The laps the game brings along for every circuit: a ghost, a target and medals from the first visit on.
// tools/house_laps.mjs drives them before a circuit goes live, and they stay the same until it ends.
import { unpackLog } from "./lap-store.js";

export const MEDALS = ["gold", "silver", "bronze"];
const FACTOR = { gold: 1.06, silver: 1.15, bronze: 1.3 };

/** Medal times from the author's, rounded up to a tenth so that they are easy to remember. */
export function medalTimes(authorMs) {
  return Object.fromEntries(MEDALS.map((m) => [m, Math.ceil(Math.round(authorMs * FACTOR[m]) / 100) * 100]));
}

/** The best medal a time earns, or null. `times` is anything with gold, silver and bronze in milliseconds. */
export const medalFor = (ms, times) => (times && MEDALS.find((m) => ms <= times[m])) ?? null;

/** What to aim for next: { medal, ms, missingMs }. Without a time yet that is bronze, and past gold it is the author. */
export function nextTarget(ms, times) {
  const steps = ["bronze", "silver", "gold", "author"], at = steps.find((m) => ms === null || ms > (times[m] ?? 0));
  return at ? { medal: at, ms: times[at], missingMs: ms === null ? null : ms - times[at] } : null;
}

const whole = (n) => Number.isInteger(n) && n > 0;
function valid(h) {
  return h?.v === 1 && whole(h.referenceMs) && MEDALS.every((m) => whole(h[m])) && Array.isArray(h.laps) && h.laps.length > 0;
}

export const houseLaps = {
  /**
   * { author, gold, silver, bronze, corners, laps } with times in milliseconds, or null: then there are none for this
   * circuit and kernel, and medals come from the leader as before. laps[i].log() fetches the inputs, packed, once.
   */
  async load(trackHash, simHash, { folder = "/house/", get = (url) => fetch(url) } = {}) {
    const base = `${folder}${trackHash}-${simHash}`;
    try {
      const response = await get(`${base}.json`);
      if (!response.ok) return null;
      const h = await response.json();
      if (!valid(h) || h.track !== trackHash || h.sim !== simHash) return null;
      const laps = h.laps.map((lap) => {
        let log = null;
        return {
          ...lap,
          log: () => log ??= get(`${base}-${lap.medal}.lap`).then(async (r) => {
            if (!r.ok) throw new Error("The house lap could not be loaded");
            return unpackLog(new Uint8Array(await r.arrayBuffer()));
          }).catch((error) => { log = null; throw error; }),
        };
      });
      return {
        author: h.referenceMs, referenceMs: h.referenceMs, gold: h.gold, silver: h.silver, bronze: h.bronze,
        corners: h.laps.find((l) => l.medal === "author")?.corners ?? [], laps,
      };
    } catch { return null; }
  },

  /** The ghost to start with: the slowest house lap that is still faster than the driver, or the bronze one. */
  ghostFor(house, bestMs = null) {
    if (!house) return null;
    const slowToFast = [...house.laps].sort((a, b) => b.ms - a.ms);
    return bestMs === null ? slowToFast[0] : slowToFast.find((l) => l.ms < bestMs) ?? null;
  },
};
