// Stage 5 of the referee: global leaderboard in Cloudflare KV (CONTRACTS §7)
// with cryptographic HMAC-SHA256 entry sealing & deferred claim staging.
// Zero-padded tick counts in keys make KV's lexicographic list() return
// ascending lap times without any secondary index.

import { sealLeaderboardEntry, verifyLeaderboardEntry } from "./integrity";
import type { StagedUnclaimedRecord } from "./ledger";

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
  /** Final 64-bit WASM physics state hash (16-hex) verified by referee replay. */
  stateHash?: string;
  /** SHA-256 hex digest of the exact LAPLOG bytes verified by referee replay. */
  logSha256?: string;
  /** Server-computed domain-separated HMAC-SHA256 attestation sealing every field above. */
  mac?: string;
  /** What the lap was driven with, and with which aids. For information, never for rank. */
  input?: string;
  assist?: string;
}

export interface TopEntriesOptions {
  secret?: Uint8Array;
  allowUnsealedLegacy?: boolean;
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

export function invalidateLeaderboardEventCache(eventKey: string): void {
  topCache.delete(eventKey);
  topCache.delete(`${eventKey}|v:compat`);
  topCache.delete(`${eventKey}|v:strict`);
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
  secret?: Uint8Array,
): Promise<{ improved: boolean; rank: number }> {
  if (!Number.isFinite(entry.ticks) || entry.ticks <= 0) {
    throw new Error("invalid lap ticks");
  }
  const toStore: LeaderboardEntry =
    secret && !entry.mac ? await sealLeaderboardEntry(secret, eventKey, entry) : entry;
  const bestKey = `best:${eventKey}:${toStore.pubkey}`;
  const prevBest = await kv.get(bestKey);
  const parsed = prevBest === null ? Infinity : parseInt(prevBest, 10);
  const prevTicks = Number.isFinite(parsed) && parsed > 0 ? parsed : Infinity;

  if (toStore.ticks < prevTicks) {
    const pubPrefix = toStore.pubkey.slice(0, 16);
    const lbKey = `lb:${eventKey}:${pad8(toStore.ticks)}:${pubPrefix}`;
    await kv.put(lbKey, JSON.stringify(toStore), { metadata: toStore });

    // Re-read bestKey before updating it so a concurrent faster PB is never clobbered.
    const latestRaw = await kv.get(bestKey);
    const latestParsed = latestRaw === null ? Infinity : parseInt(latestRaw, 10);
    const latestTicks = Number.isFinite(latestParsed) && latestParsed > 0 ? latestParsed : Infinity;
    if (latestTicks < toStore.ticks) {
      await kv.delete(lbKey).catch(() => {});
      invalidateLeaderboardEventCache(eventKey);
      return { improved: false, rank: await rankOf(kv, eventKey, latestTicks) };
    }

    await kv.put(bestKey, String(toStore.ticks));
    if (Number.isFinite(prevTicks) && prevTicks !== toStore.ticks) {
      await kv.delete(`lb:${eventKey}:${pad8(prevTicks)}:${pubPrefix}`);
    }
    if (Number.isFinite(latestTicks) && latestTicks !== prevTicks && latestTicks !== toStore.ticks) {
      await kv.delete(`lb:${eventKey}:${pad8(latestTicks)}:${pubPrefix}`).catch(() => {});
    }
    invalidateLeaderboardEventCache(eventKey);
    return { improved: true, rank: await rankOf(kv, eventKey, toStore.ticks) };
  }
  return { improved: false, rank: await rankOf(kv, eventKey, prevTicks) };
}

/** Public helper for projected rank queries without mutating standings. */
export async function projectedRankOf(kv: KVNamespace, eventKey: string, ticks: number): Promise<number> {
  return rankOf(kv, eventKey, ticks);
}

/** KV fallback: stage a verified unnamed lap for deferred cryptographic claim (7-day TTL). */
export async function stageUnclaimedKV(
  kv: KVNamespace,
  record: StagedUnclaimedRecord,
  nowMs = Date.now(),
): Promise<{ staged: boolean; projectedRank: number; qualifies: boolean; active: StagedUnclaimedRecord }> {
  const bestKey = `best:${record.eventKey}:${record.pubkey}`;
  const prevRaw = await kv.get(bestKey);
  const parsedPrev = prevRaw === null ? Infinity : parseInt(prevRaw, 10);
  const publishedTicks = Number.isFinite(parsedPrev) && parsedPrev > 0 ? parsedPrev : Infinity;

  const unclaimedKey = `unclaimed:${record.eventKey}:${record.pubkey}`;
  const existing = await kv.get<StagedUnclaimedRecord>(unclaimedKey, "json").catch(() => null);
  const validExisting = existing && existing.expiresAt > nowMs ? existing : null;
  const bestKnown = Math.min(publishedTicks, validExisting ? validExisting.ticks : Infinity);

  let active = record;
  let staged = false;
  if (record.ticks < bestKnown) {
    const ttlS = Math.max(60, Math.ceil((record.expiresAt - nowMs) / 1000));
    await kv.put(unclaimedKey, JSON.stringify(record), { expirationTtl: ttlS });
    staged = true;
  } else if (validExisting) {
    active = validExisting;
  }
  const projectedRank = await rankOf(kv, record.eventKey, active.ticks);
  const qualifies = active.ticks < publishedTicks;
  return { staged, projectedRank, qualifies, active };
}

export async function getUnclaimedKV(
  kv: KVNamespace,
  eventKey: string,
  pubkey: string,
  nowMs = Date.now(),
): Promise<StagedUnclaimedRecord | null> {
  const rec = await kv.get<StagedUnclaimedRecord>(`unclaimed:${eventKey}:${pubkey}`, "json").catch(() => null);
  if (!rec || typeof rec.ticks !== "number" || rec.expiresAt <= nowMs) return null;
  return rec;
}

export async function deleteUnclaimedKV(kv: KVNamespace, eventKey: string, pubkey: string): Promise<void> {
  await kv.delete(`unclaimed:${eventKey}:${pubkey}`);
}

export async function checkAndRecordLogHashKV(
  kv: KVNamespace,
  eventKey: string,
  logSha256: string,
  pubkey: string,
): Promise<{ duplicateOfOther: boolean; ownerPubkey?: string }> {
  const key = `logsha:${eventKey}:${logSha256}`;
  const existing = await kv.get(key);
  if (existing && existing !== pubkey) {
    return { duplicateOfOther: true, ownerPubkey: existing };
  }
  if (!existing) {
    await kv.put(key, pubkey, { expirationTtl: 30 * 24 * 3600 });
  }
  return { duplicateOfOther: false };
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
  opts?: TopEntriesOptions,
): Promise<LeaderboardEntry[]> {
  if (limit <= 0) return [];
  const now = Date.now();
  const useVerify = !!opts?.secret;
  const cacheKey = useVerify ? `${eventKey}|v:${opts?.allowUnsealedLegacy === false ? "strict" : "compat"}` : eventKey;
  const cached = topCache.get(cacheKey);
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
      if (opts?.secret) {
        const check = await verifyLeaderboardEntry(opts.secret, eventKey, item.entry, {
          allowUnsealedLegacy: opts.allowUnsealedLegacy ?? true,
        });
        if (!check.valid) continue;
      }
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
    if (topCache.has(cacheKey)) topCache.delete(cacheKey);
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
    topCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, limit, entries });
  }
  return entries.slice(0, limit);
}
