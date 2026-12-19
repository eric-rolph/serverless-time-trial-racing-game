// Stage 5 of the referee: global leaderboard in Cloudflare KV (CONTRACTS §7).
// Zero-padded tick counts in keys make KV's lexicographic list() return
// ascending lap times without any secondary index.

export interface LeaderboardEntry {
  pubkey: string; // hex, 64 chars
  name: string;
  ticks: number;
  ms: number;
  submittedAt: string;
  flags: string[];
  /** Compact 128-byte base64 behavioral fingerprint for replay-clone checks (ADR-009). */
  fp?: string;
  /** Verification tier: live session + signed behavior ("verified"), legacy ("legacy"), or flagged. */
  trust?: "verified" | "legacy" | "flagged";
}

const pad8 = (ticks: number) => ticks.toString(10).padStart(8, "0");

const CACHE_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 32;
const MAX_FALLBACK_GETS = 20;

const topCache = new Map<string, { expiresAt: number; limit: number; entries: LeaderboardEntry[] }>();

/** Clear isolate-local leaderboard TTL cache (used in unit tests). */
export function resetLeaderboardCache(): void {
  topCache.clear();
}

function isLeaderboardEntry(v: unknown): v is LeaderboardEntry {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as LeaderboardEntry).pubkey === "string" &&
    typeof (v as LeaderboardEntry).ticks === "number"
  );
}

export async function recordLap(
  kv: KVNamespace,
  eventKey: string,
  entry: LeaderboardEntry,
): Promise<{ improved: boolean; rank: number }> {
  if (!Number.isFinite(entry.ticks) || entry.ticks <= 0) {
    throw new Error("invalid lap ticks");
  }
  const bestKey = `best:${eventKey}:${entry.pubkey}`;
  const prevBest = await kv.get(bestKey);
  const parsed = prevBest === null ? Infinity : parseInt(prevBest, 10);
  const prevTicks = Number.isFinite(parsed) && parsed > 0 ? parsed : Infinity;

  if (entry.ticks < prevTicks) {
    const pubPrefix = entry.pubkey.slice(0, 16);
    const lbKey = `lb:${eventKey}:${pad8(entry.ticks)}:${pubPrefix}`;
    await kv.put(lbKey, JSON.stringify(entry), { metadata: entry });

    // Re-read bestKey before updating it so a concurrent faster PB is never clobbered.
    const latestRaw = await kv.get(bestKey);
    const latestParsed = latestRaw === null ? Infinity : parseInt(latestRaw, 10);
    const latestTicks = Number.isFinite(latestParsed) && latestParsed > 0 ? latestParsed : Infinity;
    if (latestTicks < entry.ticks) {
      await kv.delete(lbKey).catch(() => {});
      topCache.delete(eventKey);
      return { improved: false, rank: await rankOf(kv, eventKey, latestTicks) };
    }

    await kv.put(bestKey, String(entry.ticks));
    if (Number.isFinite(prevTicks) && prevTicks !== entry.ticks) {
      await kv.delete(`lb:${eventKey}:${pad8(prevTicks)}:${pubPrefix}`);
    }
    if (Number.isFinite(latestTicks) && latestTicks !== prevTicks && latestTicks !== entry.ticks) {
      await kv.delete(`lb:${eventKey}:${pad8(latestTicks)}:${pubPrefix}`).catch(() => {});
    }
    topCache.delete(eventKey);
    return { improved: true, rank: await rankOf(kv, eventKey, entry.ticks) };
  }
  return { improved: false, rank: await rankOf(kv, eventKey, prevTicks) };
}

async function rankOf(kv: KVNamespace, eventKey: string, ticks: number): Promise<number> {
  const seenPubkeys = new Set<string>();
  const seenPrefixes = new Set<string>();
  let rank = 1;
  let cursor: string | undefined;
  while (true) {
    const page = await kv.list<LeaderboardEntry>({ prefix: `lb:${eventKey}:`, limit: 1000, cursor });
    let reachedTarget = false;
    for (const key of page.keys) {
      const parts = key.name.split(":");
      const keyTicks = parseInt(parts[2], 10);
      if (!Number.isFinite(keyTicks)) continue;
      if (keyTicks >= ticks) {
        reachedTarget = true;
        break;
      }
      if (isLeaderboardEntry(key.metadata)) {
        if (seenPubkeys.has(key.metadata.pubkey)) continue;
        seenPubkeys.add(key.metadata.pubkey);
        seenPrefixes.add(key.metadata.pubkey.slice(0, 16));
      } else {
        const prefix = parts[3] ?? key.name;
        if (seenPrefixes.has(prefix)) continue;
        seenPrefixes.add(prefix);
      }
      rank++;
    }
    if (reachedTarget || page.list_complete || page.keys.length === 0) break;
    const nextCursor = page.cursor;
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }
  return rank;
}

export async function topEntries(
  kv: KVNamespace,
  eventKey: string,
  limit = 100,
): Promise<LeaderboardEntry[]> {
  if (limit <= 0) return [];
  const now = Date.now();
  const cached = topCache.get(eventKey);
  if (cached && cached.expiresAt > now && cached.limit >= limit) {
    return cached.entries.slice(0, limit);
  }

  const entriesByPubkey = new Map<string, { keyName: string; entry: LeaderboardEntry }>();
  const staleKeys: string[] = [];
  let fallbackGets = 0;
  let truncatedLegacy = false;
  let cursor: string | undefined;

  while (entriesByPubkey.size < limit && !truncatedLegacy) {
    const pageLimit = Math.min(1000, Math.max(1, limit - entriesByPubkey.size));
    const page = await kv.list<LeaderboardEntry>({ prefix: `lb:${eventKey}:`, limit: pageLimit, cursor });
    const resolved = await Promise.all(
      page.keys.map((k) => {
        if (isLeaderboardEntry(k.metadata)) {
          return Promise.resolve<{ keyName: string; entry: LeaderboardEntry | null }>({
            keyName: k.name,
            entry: k.metadata,
          });
        }
        if (fallbackGets < MAX_FALLBACK_GETS) {
          fallbackGets++;
          return kv
            .get<LeaderboardEntry>(k.name, "json")
            .then(async (v) => {
              if (!isLeaderboardEntry(v)) return { keyName: k.name, entry: null };
              await kv.put(k.name, JSON.stringify(v), { metadata: v }).catch(() => {});
              return { keyName: k.name, entry: v };
            })
            .catch(() => ({ keyName: k.name, entry: null }));
        }
        truncatedLegacy = true;
        return Promise.resolve<{ keyName: string; entry: LeaderboardEntry | null }>({
          keyName: k.name,
          entry: null,
        });
      }),
    );

    for (const item of resolved) {
      if (!item.entry) continue;
      const existing = entriesByPubkey.get(item.entry.pubkey);
      if (!existing) {
        entriesByPubkey.set(item.entry.pubkey, { keyName: item.keyName, entry: item.entry });
      } else if (item.entry.ticks < existing.entry.ticks) {
        staleKeys.push(existing.keyName);
        entriesByPubkey.set(item.entry.pubkey, { keyName: item.keyName, entry: item.entry });
      } else {
        staleKeys.push(item.keyName);
      }
    }

    if (truncatedLegacy || page.list_complete || page.keys.length === 0) break;
    const nextCursor = page.cursor;
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  if (staleKeys.length > 0) {
    await Promise.all(staleKeys.map((sk) => kv.delete(sk).catch(() => {})));
  }

  const entries = [...entriesByPubkey.values()]
    .map((v) => v.entry)
    .sort((a, b) => a.ticks - b.ticks);
  if (!truncatedLegacy && (!cached || cached.expiresAt <= now || limit >= cached.limit)) {
    if (topCache.has(eventKey)) topCache.delete(eventKey);
    if (topCache.size >= MAX_CACHE_ENTRIES) {
      for (const [key, rec] of topCache) {
        if (rec.expiresAt <= now) topCache.delete(key);
      }
      while (topCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = topCache.keys().next().value;
        if (oldest === undefined) break;
        topCache.delete(oldest);
      }
    }
    topCache.set(eventKey, { expiresAt: now + CACHE_TTL_MS, limit, entries });
  }
  return entries.slice(0, limit);
}
