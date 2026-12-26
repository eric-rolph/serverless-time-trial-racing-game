import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRefereeHandler, type Env } from "../src/index";
import { BoardSnapshots } from "../src/board-snapshot";
import { computeLeaderboardDigest, currentRotationInfo, sealLeaderboardEntry } from "../src/integrity";
import { resetLeaderboardCache } from "../src/leaderboard";
import { fnv1a64, hex64 } from "../src/protocol";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";

vi.mock("../assets/sim.wasm", () => ({ default: {} }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

const origin = "https://example.test";
const simBytes = new Uint8Array([19]), trackBytes = new Uint8Array([33]);
const sim = hex64(fnv1a64(simBytes)), track = hex64(fnv1a64(trackBytes));
const event = `${track}-${sim}-w${WORLD_LAYOUT_VERSION}`;
const secret = "test-secret-for-standings-only";
const handler = () => createRefereeHandler({ simModule: {} as WebAssembly.Module, simBytes, trackBytes });
let now: number;

function fixture() {
  const stored = new Map<string, string>();
  const cache = {
    put: vi.fn(async (key: string, response: Response) => { stored.set(key, await response.text()); }),
    match: vi.fn(async (key: string) => stored.has(key) ? new Response(stored.get(key)) : undefined),
    delete: vi.fn(async (key: string) => stored.delete(key)),
  };
  vi.stubGlobal("caches", { open: async () => cache });
  const list = vi.fn(async () => ({ keys: [], list_complete: true }));
  const top = vi.fn(async () => Response.json({ entries: [], chainHead: "first" }));
  const env = {
    SESSION_SECRET: secret, LEADERBOARD: { list },
    REFEREE_LEDGER: { idFromName: () => "ledger", get: () => ({ fetch: top }) },
  } as unknown as Env;
  const app = handler();
  const get = async (query = "", init: RequestInit = {}, worker = app) =>
    worker.fetch!(new Request(`${origin}/api/leaderboard${query}`, init) as Request<unknown, IncomingRequestCfProperties>, env, {} as ExecutionContext);
  return { get, stored, cache, top, list };
}

beforeEach(() => {
  now = 6700 * 3 * 86_400_000 + 10_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  resetLeaderboardCache();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("shared public standings", () => {
  it("coalesces a burst and shares one verified snapshot across isolates despite cache busters", async () => {
    const { get, top, cache, list, stored } = fixture();
    const lap = await sealLeaderboardEntry(new TextEncoder().encode(secret), event, {
      name: "Pilot", pubkey: "ab".repeat(32), ticks: 20000, ms: 50000,
      submittedAt: new Date(now).toISOString(), flags: [],
    });
    top.mockResolvedValue(Response.json({ entries: [lap, { ...lap, name: "forged", ticks: 1 }], chainHead: "ok" }));
    const replies = await Promise.all(Array.from({ length: 1000 }, (_, i) =>
      get(`?track=${track}&_=${i}`, { headers: { cookie: `local=${i}`, range: "bytes=0-5" } })));
    expect(replies.every(r => r.status === 200)).toBe(true);
    const first = await replies[0].json();
    expect(first).toMatchObject({ track, sim, event, live: { track, sim }, generatedAtMs: now, stale: false,
      entries: [lap], chainHead: "ok", digest: await computeLeaderboardDigest(event, [lap]) });
    expect(stored.size).toBe(1);
    expect([...stored.keys()][0]).not.toContain("?");
    expect(cache.put).toHaveBeenCalledTimes(1);
    resetLeaderboardCache();
    now += 50_000;
    expect(await (await get("", {}, handler())).json()).toEqual(first);
    const etag = replies[0].headers.get("etag")!;
    const conditional = await get("", { headers: { "if-none-match": etag } });
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("cache-control")).toContain("max-age=10");
    expect(await conditional.text()).toBe("");
    expect(list).toHaveBeenCalledTimes(1);
    expect(top).toHaveBeenCalledTimes(1);
  });

  it("keeps the original timestamp on outage and stops at five minutes", async () => {
    const { get, top, cache } = fixture();
    const first = await get();
    const stamp = now;
    expect(await first.json()).toMatchObject({ entries: [], generatedAtMs: stamp, stale: false });
    top.mockRejectedValue(new Error("offline"));
    now += 60_000;
    const stale = await get("", { headers: { "if-none-match": first.headers.get("etag")! } });
    expect(stale.headers.get("cache-control")).toBe("no-store");
    expect(await stale.json()).toMatchObject({ entries: [], generatedAtMs: stamp, stale: true });
    await get();
    expect(top).toHaveBeenCalledTimes(2); // no immediate retry storm
    now = stamp + 300_000;
    const down = await get();
    expect(down.status).toBe(503);
    expect(down.headers.get("retry-after")).toBe("15");
    expect(down.headers.get("cache-control")).toBe("no-store");
    expect(cache.put).toHaveBeenCalledTimes(1);
    now += 16_000;
    top.mockResolvedValue(Response.json({ entries: [], chainHead: "back" }));
    expect(await (await get()).json()).toMatchObject({ generatedAtMs: now, stale: false, chainHead: "back" });
  });

  it("isolates circuits and rotations, rejects invalid requests before reading", async () => {
    const { get, top, cache } = fixture();
    expect((await get("?track=oops")).status).toBe(400);
    expect((await get("", { method: "POST" })).status).toBe(405);
    expect(cache.match).not.toHaveBeenCalled();
    now = currentRotationInfo().nextRotationMs - 5000;
    await get();
    const other = "0123456789abcdef";
    const changed = await get("?track=" + other);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "track_mismatch", live: { track, sim } });
    expect(cache.match).toHaveBeenCalledTimes(1);
    now += 5100;
    expect(await (await get()).json()).toMatchObject({ generatedAtMs: now, rotation: currentRotationInfo() });
    expect(top).toHaveBeenCalledTimes(2);
  });

  it("invalidates after an improved lap and tolerates unavailable edge storage", async () => {
    const { get, top, cache } = fixture();
    await get();
    await new BoardSnapshots({ track, sim }).invalidate(origin, event);
    expect(cache.delete).toHaveBeenCalledOnce();
    cache.put.mockRejectedValue(new Error("cache unavailable"));
    now += 500;
    expect(await (await get()).json()).toMatchObject({ generatedAtMs: now, stale: false });
    cache.match.mockRejectedValue(new Error("cache unavailable"));
    expect((await get()).status).toBe(200);
    expect(top).toHaveBeenCalledTimes(3);
  });
});
