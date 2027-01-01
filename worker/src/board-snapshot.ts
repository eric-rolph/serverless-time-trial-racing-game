// Only the public read path uses these snapshots. The referee always checks current
// standings for claims, duplicate laps, integrity audits and ranking decisions.
import { computeLeaderboardDigest, currentRotationInfo } from "./integrity";
import type { LeaderboardEntry } from "./leaderboard";

export const BOARD_FRESH_MS = 60_000;
const MAX_AGE_MS = 300_000;
export const BOARD_RETRY_S = 15;

/** `total`: how many drivers have posted a lap, also those who are not among the entries. */
type Standings = { entries: LeaderboardEntry[]; total: number; chainHead: string | null };
type Snapshot = Standings & {
  generatedAtMs: number;
  event: string;
  track: string;
  sim: string;
  live: { track: string; sim: string };
  rotation: ReturnType<typeof currentRotationInfo>;
  digest: string;
  stale: boolean;
};

// Named Cache API storage stays separate from fetch and the site's static files.
// A cache miss or a Cache API outage must not invalidate a verified result.
async function cacheStore() {
  try { return await caches.open("apex-standings-v1"); }
  catch { return null; }
}

const shared = new Map<string, Promise<unknown>>();
/** Something everybody may see, worked out once in `seconds` at each location. Throws what `load` throws. */
export async function sharedJson<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const running = shared.get(key);
  if (running) return running as Promise<T>;
  const job = (async () => {
    const cache = await cacheStore();
    try {
      const body = await (await cache?.match(key))?.json<{ at: number; value: T }>();
      if (body && Math.abs(Date.now() - body.at) < seconds * 1000) return body.value;
    } catch { /* work it out again */ }
    const value = await load();
    try {
      await cache?.put(key, Response.json({ at: Date.now(), value }, { headers: { "cache-control": `public, max-age=${seconds}` } }));
    } catch { /* it can still be served */ }
    return value;
  })().finally(() => { shared.delete(key); });
  shared.set(key, job);
  return job;
}

export class BoardSnapshots {
  // Share plain data only, never a stream tied to a different request.
  private readonly pending = new Map<string, Promise<Snapshot | null>>();
  private readonly retry = new Map<string, number>();
  private generation = 0;

  constructor(private readonly live: Snapshot["live"]) {}

  private key(origin: string, event: string, epoch: number, page = 1) {
    return `${origin}/_apex/standings/${epoch}/${this.live.track}/${event}${page > 1 ? `-p${page}` : ""}.json`;
  }

  /** Invalidate here immediately on publication. Other locations have the short TTL. */
  async invalidate(origin: string, event: string) {
    const key = this.key(origin, event, currentRotationInfo().epoch);
    this.generation++;
    this.pending.delete(key);
    this.retry.delete(key);
    try { await (await cacheStore())?.delete(key); }
    catch { /* publication must still succeed when the cache is unavailable */ }
  }

  read(origin: string, track: string, event: string, load: () => Promise<Standings>, page = 1) {
    const rotation = currentRotationInfo();
    const key = this.key(origin, event, rotation.epoch, page);
    const found = this.pending.get(key);
    if (found) return found;
    // A stream of unrelated historical track IDs must not grow the map indefinitely.
    if (this.pending.size >= 32 && (track !== this.live.track || page > 1)) return Promise.resolve(null);
    const job = this.get(key, track, event, rotation, load).finally(() => {
      if (this.pending.get(key) === job) this.pending.delete(key);
    });
    this.pending.set(key, job);
    return job;
  }

  private async get(key: string, track: string, event: string, rotation: Snapshot["rotation"],
                    load: () => Promise<Standings>): Promise<Snapshot | null> {
    const generation = this.generation;
    const cache = await cacheStore();
    let previous: Snapshot | undefined;
    try {
      // Construct the key ourselves. No player headers, range requests, cookies
      // or cache-busting query parameters can influence the stored response.
      const hit = await cache?.match(key);
      const body = await hit?.json<Snapshot>();
      if (body && body.event === event && body.track === track && body.sim === this.live.sim
          && body.live.track === this.live.track && body.rotation.epoch === rotation.epoch
          && body.generatedAtMs <= Date.now() && Array.isArray(body.entries) && !body.stale) {
        const age = Date.now() - body.generatedAtMs;
        if (age < BOARD_FRESH_MS) return body;
        if (age < MAX_AGE_MS) previous = body;
      }
    } catch { /* unavailable or unreadable cache, try the verified source */ }

    if ((this.retry.get(key) ?? 0) <= Date.now()) {
      try {
        const { entries, total, chainHead } = await load();
        const digest = await computeLeaderboardDigest(event, entries);
        const snapshot = {
          event, track, sim: this.live.sim, live: this.live, rotation, entries, total, chainHead,
          generatedAtMs: Date.now(), digest, stale: false,
        };
        this.retry.delete(key);
        if (cache && generation === this.generation) {
          try {
            const stored = Response.json(snapshot, { headers: { "cache-control": `public, max-age=${MAX_AGE_MS / 1000}` } });
            await cache.put(key, stored);
          } catch { /* the newly verified standings can still be served */ }
        }
        return snapshot;
      } catch {
        if (this.retry.size >= 32) this.retry.delete(this.retry.keys().next().value!);
        this.retry.set(key, Date.now() + BOARD_RETRY_S * 1000);
      }
    }
    // Never save a failed refresh or extend the original timestamp.
    return previous && Date.now() - previous.generatedAtMs < MAX_AGE_MS
      && Date.now() < rotation.nextRotationMs ? { ...previous, stale: true } : null;
  }
}
