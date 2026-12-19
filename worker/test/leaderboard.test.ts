import { beforeEach, describe, expect, it } from "vitest";
import { recordLap, resetLeaderboardCache, topEntries, type LeaderboardEntry } from "../src/leaderboard";

interface MockKVWithStats {
  kv: KVNamespace;
  store: Map<string, { value: string; metadata?: unknown }>;
  stats: { get: number; put: number; delete: number; list: number };
}

/** Minimal in-memory KVNamespace: lexicographically sorted list() + KV metadata + op counters. */
function mockKVWithStats(): MockKVWithStats {
  const store = new Map<string, { value: string; metadata?: unknown }>();
  const stats = { get: 0, put: 0, delete: 0, list: 0 };
  const kv = {
    get: async (key: string, type?: string) => {
      stats.get++;
      const rec = store.get(key);
      if (!rec) return null;
      return type === "json" ? JSON.parse(rec.value) : rec.value;
    },
    put: async (key: string, value: string, opts?: { metadata?: unknown }) => {
      stats.put++;
      store.set(key, { value, metadata: opts?.metadata });
    },
    delete: async (key: string) => {
      stats.delete++;
      store.delete(key);
    },
    list: async ({ prefix = "", limit = 1000, cursor }: { prefix?: string; limit?: number; cursor?: string } = {}) => {
      stats.list++;
      const all = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const offset = cursor ? parseInt(cursor, 10) : 0;
      const pageSize = Math.min(1000, Math.max(1, limit));
      const slice = all.slice(offset, offset + pageSize);
      const nextOffset = offset + slice.length;
      const list_complete = nextOffset >= all.length;
      return {
        keys: slice.map(([name, rec]) => (rec.metadata !== undefined ? { name, metadata: rec.metadata } : { name })),
        list_complete,
        ...(list_complete ? {} : { cursor: String(nextOffset) }),
        cacheStatus: null,
      };
    },
  } as unknown as KVNamespace;
  return { kv, store, stats };
}

function mockKV(): KVNamespace {
  return mockKVWithStats().kv;
}

const entry = (pubkey: string, ticks: number): LeaderboardEntry => ({
  pubkey,
  name: pubkey.slice(0, 4),
  ticks,
  ms: Math.round((ticks * 1000) / 400),
  submittedAt: "2026-07-05T00:00:00Z",
  flags: [],
});

const TRACK = "3fbe91d5a2ca5851";

describe("leaderboard", () => {
  beforeEach(() => {
    resetLeaderboardCache();
  });

  it("orders entries by lap time via key sorting", async () => {
    const kv = mockKV();
    await recordLap(kv, TRACK, entry("aa".repeat(32), 34000));
    await recordLap(kv, TRACK, entry("bb".repeat(32), 32000));
    await recordLap(kv, TRACK, entry("cc".repeat(32), 33000));
    const top = await topEntries(kv, TRACK);
    expect(top.map((e) => e.ticks)).toEqual([32000, 33000, 34000]);
  });

  it("keeps only a player's personal best", async () => {
    const kv = mockKV();
    const player = "aa".repeat(32);
    await recordLap(kv, TRACK, entry(player, 34000));
    const improved = await recordLap(kv, TRACK, entry(player, 33000));
    expect(improved.improved).toBe(true);
    const worse = await recordLap(kv, TRACK, entry(player, 35000));
    expect(worse.improved).toBe(false);
    const top = await topEntries(kv, TRACK);
    expect(top).toHaveLength(1);
    expect(top[0].ticks).toBe(33000);
  });

  it("keeps the same player's rank and best time separate across physics revisions", async () => {
    const kv = mockKV();
    const player = "aa".repeat(32);
    const previous = TRACK + "-1111111111111111", current = TRACK + "-2222222222222222";
    await recordLap(kv, TRACK, entry(player, 24000));
    await recordLap(kv, previous, entry(player, 26000));
    await recordLap(kv, current, entry("bb".repeat(32), 28000));
    const revision = await recordLap(kv, current, entry(player, 31000));
    expect(revision).toEqual({ improved: true, rank: 2 });
    expect((await topEntries(kv, current)).map(row => row.ticks)).toEqual([28000, 31000]);
    expect((await topEntries(kv, previous)).map(row => row.ticks)).toEqual([26000]);
    expect((await topEntries(kv, TRACK)).map(row => row.ticks)).toEqual([24000]);
  });

  it("computes rank among existing entries", async () => {
    const kv = mockKV();
    await recordLap(kv, TRACK, entry("aa".repeat(32), 30000));
    await recordLap(kv, TRACK, entry("bb".repeat(32), 31000));
    const third = await recordLap(kv, TRACK, entry("cc".repeat(32), 32000));
    expect(third.rank).toBe(3);
    const first = await recordLap(kv, TRACK, entry("dd".repeat(32), 29000));
    expect(first.rank).toBe(1);
  });

  it("recovers cleanly when best: contains corrupted 'NaN' or 'bad' values", async () => {
    const { kv, store } = mockKVWithStats();
    const p1 = "11".repeat(32);
    const p2 = "22".repeat(32);
    const p3 = "33".repeat(32);
    store.set(`best:${TRACK}:${p1}`, { value: "NaN" });
    store.set(`best:${TRACK}:${p2}`, { value: "bad" });
    store.set(`best:${TRACK}:${p3}`, { value: "0" });

    const r1 = await recordLap(kv, TRACK, entry(p1, 31000));
    expect(r1).toEqual({ improved: true, rank: 1 });
    expect(store.get(`best:${TRACK}:${p1}`)?.value).toBe("31000");

    const r2 = await recordLap(kv, TRACK, entry(p2, 30500));
    expect(r2).toEqual({ improved: true, rank: 1 });
    expect(store.get(`best:${TRACK}:${p2}`)?.value).toBe("30500");

    const r3 = await recordLap(kv, TRACK, entry(p3, 32000));
    expect(r3).toEqual({ improved: true, rank: 3 });

    const top = await topEntries(kv, TRACK);
    expect(top.map((e) => e.ticks)).toEqual([30500, 31000, 32000]);
  });

  it("uses KV metadata fast path (1 list, 0 gets for 100 entries) and invalidates 15s cache on PB improvement", async () => {
    const { kv, stats } = mockKVWithStats();
    const event = `${TRACK}-metadatafastpath`;

    for (let i = 0; i < 100; i++) {
      const pk = i.toString(16).padStart(64, "0");
      const ticks = 30000 + i * 10;
      const e = entry(pk, ticks);
      await kv.put(`lb:${event}:${String(ticks).padStart(8, "0")}:${pk.slice(0, 16)}`, JSON.stringify(e), {
        metadata: e,
      });
      await kv.put(`best:${event}:${pk}`, String(ticks));
    }

    resetLeaderboardCache();
    stats.list = 0;
    stats.get = 0;

    // First read: 1 kv.list, 0 kv.get across all 100 entries!
    const top1 = await topEntries(kv, event, 100);
    expect(top1).toHaveLength(100);
    expect(top1[0].ticks).toBe(30000);
    expect(top1[99].ticks).toBe(30990);
    expect(stats.list).toBe(1);
    expect(stats.get).toBe(0);

    // Second read within 15s TTL: served straight from isolate cache (0 additional KV ops)
    const top2 = await topEntries(kv, event, 100);
    expect(top2).toHaveLength(100);
    expect(stats.list).toBe(1);
    expect(stats.get).toBe(0);

    // PB improvement invalidates the 15s isolate cache immediately
    const leaderPk = (0).toString(16).padStart(64, "0");
    const improved = await recordLap(kv, event, entry(leaderPk, 29500));
    expect(improved).toEqual({ improved: true, rank: 1 });

    stats.list = 0;
    stats.get = 0;
    const top3 = await topEntries(kv, event, 100);
    expect(stats.list).toBe(1);
    expect(stats.get).toBe(0);
    expect(top3).toHaveLength(100);
    expect(top3[0].ticks).toBe(29500);
  });

  it("keeps isolate topCache bounded to <= 32 eventKeys across 64 distinct events", async () => {
    const { kv, stats } = mockKVWithStats();
    for (let i = 0; i < 64; i++) {
      const ev = `${TRACK}-ev${String(i).padStart(2, "0")}`;
      const pk = i.toString(16).padStart(64, "0");
      const e = entry(pk, 30000 + i);
      await kv.put(`lb:${ev}:${String(e.ticks).padStart(8, "0")}:${pk.slice(0, 16)}`, JSON.stringify(e), {
        metadata: e,
      });
    }

    resetLeaderboardCache();
    stats.list = 0;

    // Populate 64 distinct eventKeys -> oldest 32 must be evicted so cache holds <= 32
    for (let i = 0; i < 64; i++) {
      const ev = `${TRACK}-ev${String(i).padStart(2, "0")}`;
      const rows = await topEntries(kv, ev, 100);
      expect(rows).toHaveLength(1);
    }
    expect(stats.list).toBe(64);

    // The 32 most recent events (32..63) stay warm in cache -> 0 KV list calls
    stats.list = 0;
    for (let i = 32; i < 64; i++) {
      const ev = `${TRACK}-ev${String(i).padStart(2, "0")}`;
      const rows = await topEntries(kv, ev, 100);
      expect(rows).toHaveLength(1);
    }
    expect(stats.list).toBe(0);

    // An older event (00) was evicted and requires a fresh KV list
    const evicted = await topEntries(kv, `${TRACK}-ev00`, 100);
    expect(evicted).toHaveLength(1);
    expect(stats.list).toBe(1);
  });

  it("skips corrupt non-JSON and invalid legacy lb:* rows cleanly without throwing", async () => {
    const { kv, store } = mockKVWithStats();
    const ev = `${TRACK}-corruptlegacy`;
    const p1 = "11".repeat(32);
    const p2 = "22".repeat(32);
    const e1 = entry(p1, 31000);
    const e2 = entry(p2, 32000);

    // Valid legacy row without metadata
    store.set(`lb:${ev}:00031000:${p1.slice(0, 16)}`, { value: JSON.stringify(e1) });
    // Corrupt non-JSON legacy row without metadata
    store.set(`lb:${ev}:00031500:deadbeefdeadbeef`, { value: "{corrupt-json!!" });
    // Valid JSON but wrong schema without metadata
    store.set(`lb:${ev}:00031600:badschemabadsche`, { value: JSON.stringify({ not: "an-entry" }) });
    // Modern row with metadata
    store.set(`lb:${ev}:00032000:${p2.slice(0, 16)}`, { value: JSON.stringify(e2), metadata: e2 });

    const top = await topEntries(kv, ev, 100);
    expect(top.map((r) => r.ticks)).toEqual([31000, 32000]);
    // Valid legacy row lazily backfilled its metadata; corrupt rows left untouched
    expect(store.get(`lb:${ev}:00031000:${p1.slice(0, 16)}`)?.metadata).toEqual(e1);
    expect(store.get(`lb:${ev}:00031500:deadbeefdeadbeef`)?.metadata).toBeUndefined();
  });

  it("self-heals >20 metadata-less legacy rows across reads without caching truncated results", async () => {
    const { kv, store, stats } = mockKVWithStats();
    const ev = `${TRACK}-legacyheal`;

    for (let i = 0; i < 35; i++) {
      const pk = i.toString(16).padStart(64, "0");
      const ticks = 30000 + i * 10;
      const e = entry(pk, ticks);
      // Insert without metadata to simulate pre-metadata legacy KV rows
      store.set(`lb:${ev}:${String(ticks).padStart(8, "0")}:${pk.slice(0, 16)}`, {
        value: JSON.stringify(e),
      });
    }

    resetLeaderboardCache();
    stats.list = 0;
    stats.get = 0;
    stats.put = 0;

    // Read 1: fetches & backfills first 20 legacy rows, skips caching truncated result
    const r1 = await topEntries(kv, ev, 100);
    expect(r1).toHaveLength(20);
    expect(stats.list).toBe(1);
    expect(stats.get).toBe(20);
    expect(stats.put).toBe(20);

    // Read 2 (immediately, within 15s TTL): NOT served from truncated cache; first 20 use metadata (0 gets),
    // remaining 15 are fetched & backfilled, returning all 35 entries and caching the complete board!
    stats.list = 0;
    stats.get = 0;
    stats.put = 0;
    const r2 = await topEntries(kv, ev, 100);
    expect(r2).toHaveLength(35);
    expect(r2[0].ticks).toBe(30000);
    expect(r2[34].ticks).toBe(30340);
    expect(stats.list).toBe(1);
    expect(stats.get).toBe(15);
    expect(stats.put).toBe(15);

    // Read 3: full board is now cached -> 0 KV ops
    stats.list = 0;
    stats.get = 0;
    stats.put = 0;
    const r3 = await topEntries(kv, ev, 100);
    expect(r3).toHaveLength(35);
    expect(stats.list).toBe(0);
    expect(stats.get).toBe(0);
    expect(stats.put).toBe(0);

    // Read 4 (cold cache): all 35 rows healed onto 0-get metadata fast path
    resetLeaderboardCache();
    const r4 = await topEntries(kv, ev, 100);
    expect(r4).toHaveLength(35);
    expect(stats.list).toBe(1);
    expect(stats.get).toBe(0);
    expect(stats.put).toBe(0);
  });

  it("paginates rankOf and topEntries past 1,000 KV keys and cleans up stale duplicate lb rows on read", async () => {
    const { kv, store, stats } = mockKVWithStats();
    const ev = `${TRACK}-paginated1250`;

    // Populate 1,250 unique entries (spanning 2 KV list pages) plus 2 stale slower duplicate rows
    const makePk = (n: number) => n.toString(16).padStart(16, "0").repeat(4);
    for (let i = 0; i < 1250; i++) {
      const pk = makePk(i + 1);
      const ticks = 30000 + i;
      const e = entry(pk, ticks);
      await kv.put(`lb:${ev}:${String(ticks).padStart(8, "0")}:${pk.slice(0, 16)}`, JSON.stringify(e), {
        metadata: e,
      });
      await kv.put(`best:${ev}:${pk}`, String(ticks));
    }
    // Insert stale duplicate rows for player 0 (page 1) and player 1100 (page 2)
    const dup0Pk = makePk(1);
    const dup0Key = `lb:${ev}:00030500:${dup0Pk.slice(0, 16)}`;
    const dup0Entry = entry(dup0Pk, 30500);
    store.set(dup0Key, { value: JSON.stringify(dup0Entry), metadata: dup0Entry });

    const dup1100Pk = makePk(1101);
    const dup1100Key = `lb:${ev}:00032000:${dup1100Pk.slice(0, 16)}`;
    const dup1100Entry = entry(dup1100Pk, 32000);
    store.set(dup1100Key, { value: JSON.stringify(dup1100Entry), metadata: dup1100Entry });

    // Record a 1,251st entry slower than all 1,250 unique players -> must rank #1251 (not truncated at #1001, and not inflated by duplicates!)
    const tailPk = "ff".repeat(32);
    stats.list = 0;
    const res = await recordLap(kv, ev, entry(tailPk, 35000));
    expect(res).toEqual({ improved: true, rank: 1251 });
    expect(stats.list).toBeGreaterThanOrEqual(2);

    // topEntries(1251) paginates across both pages, returns 1251 unique entries, and deletes both stale duplicate keys
    resetLeaderboardCache();
    const top = await topEntries(kv, ev, 1251);
    expect(top).toHaveLength(1251);
    expect(top[0].ticks).toBe(30000);
    expect(top[1250].ticks).toBe(35000);
    expect(store.has(dup0Key)).toBe(false);
    expect(store.has(dup1100Key)).toBe(false);
  });

  it("prevents a slower concurrent recordLap from clobbering a faster PB written mid-flight", async () => {
    const { kv, store } = mockKVWithStats();
    const ev = `${TRACK}-concurrentpb`;
    const pk = "ab".repeat(32);

    // Seed initial PB = 34000
    await recordLap(kv, ev, entry(pk, 34000));

    // Intercept kv.put on lb: so that right after slower submission writes its lb: key, a faster PB lands first
    const origPut = kv.put.bind(kv);
    let injected = false;
    (kv as unknown as { put: typeof kv.put }).put = async (key: string, value: string, opts?: { metadata?: unknown }) => {
      await origPut(key, value, opts);
      if (!injected && key.startsWith(`lb:${ev}:00033000:`)) {
        injected = true;
        const fastEntry = entry(pk, 31000);
        await origPut(`lb:${ev}:00031000:${pk.slice(0, 16)}`, JSON.stringify(fastEntry), { metadata: fastEntry });
        await origPut(`best:${ev}:${pk}`, "31000");
      }
    };

    const slowerRes = await recordLap(kv, ev, entry(pk, 33000));
    expect(slowerRes).toEqual({ improved: false, rank: 1 });
    expect(store.get(`best:${ev}:${pk}`)?.value).toBe("31000");
    expect(store.has(`lb:${ev}:00033000:${pk.slice(0, 16)}`)).toBe(false);
    expect(store.has(`lb:${ev}:00031000:${pk.slice(0, 16)}`)).toBe(true);
  });
});
