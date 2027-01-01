// Take one read from the previously deployed referee. This is display data
// only. Publish a new immutable file on a matching deploy, never a mixed grid.
import { computeLeaderboardDigest } from "./src/integrity.ts";
import { WORLD_LAYOUT_VERSION } from "./public/js/world-colliders.js";

export async function publishedBoard(site, { track, sim }, get = fetch, now = Date.now) {
  const url = new URL("/api/leaderboard", site);
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1") return null;
  url.searchParams.set("track", track);
  const response = await get(url, { redirect: "error", signal: AbortSignal.timeout(4000) });
  if (!response.ok) return null;
  const data = await response.json(), event = `${track}-${sim}-w${WORLD_LAYOUT_VERSION}`;
  const { entries, digest } = data;
  // Older Workers omit generatedAtMs. Use the origin's Date, never a new
  // timestamp that could make an old result look current.
  const generatedAtMs = data.generatedAtMs ?? Date.parse(response.headers.get("date"));
  if (data.event !== event || data.live?.track !== track || data.live?.sim !== sim ||
      data.stale || !Number.isSafeInteger(generatedAtMs) || Math.abs(now() - generatedAtMs) > 120_000 ||
      !Array.isArray(entries) || entries.length > 100 ||
      response.headers.get("x-leaderboard-root") !== digest ||
      await computeLeaderboardDigest(event, entries) !== digest) return null;
  // Do not replicate fingerprints, seals, flags or replay hashes on the CDN.
  return { event, generatedAtMs, ...(Number.isSafeInteger(data.total) ? { total: data.total } : {}), entries: entries.map(({ name, pubkey, ticks, ms, trust }) =>
    ({ name, pubkey, ticks, ms, trust })) };
}
