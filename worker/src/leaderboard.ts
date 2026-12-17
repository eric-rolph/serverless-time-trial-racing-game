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
  const bestKey = `best:${eventKey}:${entry.pubkey}`;
  const prevBest = await kv.get(bestKey);
  const parsed = prevBest === null ? Infinity : parseInt(prevBest, 10);
  const prevTicks = Number.isFinite(parsed) && parsed > 0 ? parsed : Infinity;

  if (entry.ticks < prevTicks) {
    const lbKey = `lb:${eventKey}:${pad8(entry.ticks)}:${entry.pubkey.slice(0, 16)}`;
    await kv.put(lbKey, JSON.stringify(entry), { metadata: entry });
    await kv.put(bestKey, String(entry.ticks));
    if (Number.isFinite(prevTicks)) {
      await kv.delete(`lb:${eventKey}:${pad8(prevTicks)}:${entry.pubkey.slice(0, 16)}`);
    }
    topCache.delete(eventKey);
    return { improved: true, rank: await rankOf(kv, eventKey, entry.ticks) };
  }
  return { improved: false, rank: await rankOf(kv, eventKey, prevTicks) };
}

async function rankOf(kv: KVNamespace, eventKey: string, ticks: number): Promise<number> {
  const list = await kv.list({ prefix: `lb:${eventKey}:`, limit: 1000 });
  let rank = 1;
  for (const key of list.keys) {
    const keyTicks = parseInt(key.name.split(":")[2], 10);
    if (keyTicks < ticks) rank++;
  }
  return rank;
}

export async function topEntries(
  kv: KVNamespace,
  eventKey: string,
  limit = 100,
): Promise<LeaderboardEntry[]> {
  const now = Date.now();
  const cached = topCache.get(eventKey);
  if (cached && cached.expiresAt > now && cached.limit >= limit) {
    return cached.entries.slice(0, limit);
  }

  const list = await kv.list<LeaderboardEntry>({ prefix: `lb:${eventKey}:`, limit });
  let fallbackGets = 0;
  let truncatedLegacy = false;
  const resolved = await Promise.all(
    list.keys.map((k) => {
      if (isLeaderboardEntry(k.metadata)) {
        return Promise.resolve<LeaderboardEntry | null>(k.metadata);
      }
      if (fallbackGets < MAX_FALLBACK_GETS) {
        fallbackGets++;
        return kv
          .get<LeaderboardEntry>(k.name, "json")
          .then(async (v) => {
            if (!isLeaderboardEntry(v)) return null;
            await kv.put(k.name, JSON.stringify(v), { metadata: v }).catch(() => {});
            return v;
          })
          .catch(() => null);
      }
      truncatedLegacy = true;
      return Promise.resolve<LeaderboardEntry | null>(null);
    }),
  );
  const entries = resolved.filter((e): e is LeaderboardEntry => e !== null);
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
