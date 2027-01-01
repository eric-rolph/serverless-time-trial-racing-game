// The place among all drivers, and the pages after the first hundred, on the real ledger in SQLite.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRefereeHandler, type Env } from "../src/index";
import { createLedgerClient } from "../src/ledger";
import { sealLeaderboardEntry } from "../src/integrity";
import { resetLeaderboardCache } from "../src/leaderboard";
import { fnv1a64, hex64 } from "../src/protocol";
// @ts-expect-error browser ES module without .d.ts
import { pageOf } from "../public/js/next-goal.js";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";
import { sqliteLedger } from "./ledger-in-sqlite";

vi.mock("../assets/sim.wasm", () => ({ default: {} }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

const simBytes = new Uint8Array([19]), trackBytes = new Uint8Array([33]), secret = "test-secret-for-standings-only";
const event = `${hex64(fnv1a64(trackBytes))}-${hex64(fnv1a64(simBytes))}-w${WORLD_LAYOUT_VERSION}`;
const key = (i: number) => (i * 2654435761 % 4294967296).toString(16).padStart(8, "0").repeat(8);

beforeEach(() => { resetLeaderboardCache(); });
afterEach(() => { vi.unstubAllGlobals(); });

async function board(drivers: number, ticksOf = (i: number) => 30_000 + i) {
  const ledger = sqliteLedger(), client = createLedgerClient(ledger.binding)!;
  const post = async (i: number, ticks = ticksOf(i)) => client.recordLap(event, await sealLeaderboardEntry(new TextEncoder().encode(secret), event, {
    name: `Driver ${i}`, pubkey: key(i), ticks, ms: Math.round(ticks * 2.5), submittedAt: "2027-01-01T10:00:00.000Z", flags: [], trust: "verified",
  }));
  // In an order that has nothing to do with the times
  for (let k = 0; k < drivers; k++) await post((k * 97 + 13) % drivers);
  const stored = new Map<string, string>();
  vi.stubGlobal("caches", { open: async () => ({
    put: async (k: string, r: Response) => { stored.set(k, await r.text()); },
    match: async (k: string) => (stored.has(k) ? new Response(stored.get(k)) : undefined), delete: async (k: string) => stored.delete(k),
  }) });
  const env = { SESSION_SECRET: secret, LEADERBOARD: { list: async () => ({ keys: [], list_complete: true }) }, REFEREE_LEDGER: ledger.binding } as unknown as Env;
  const app = createRefereeHandler({ simModule: {} as WebAssembly.Module, simBytes, trackBytes });
  const get = async (path: string, init: RequestInit = {}) => {
    const r = await app.fetch!(new Request(`https://example.test${path}`, init) as Request<unknown, IncomingRequestCfProperties>, env, {} as ExecutionContext);
    return { status: r.status, body: await r.json() as any };
  };
  return { ledger, client, post, get };
}

it("serves every driver exactly once over the pages, also among equal times", async () => {
  const { get, ledger } = await board(251, (i) => 30_000 + (i >= 90 && i < 110 ? 90 : i)); // twenty share a time across the border
  const pages = [];
  for (const p of ["", "?page=2", "?page=3", "?page=4"]) pages.push((await get(`/api/leaderboard${p}`)).body);
  expect(pages.map((p) => p.entries.length)).toEqual([100, 100, 51, 0]);
  expect(pages.every((p) => p.total === 251 && p.event === event)).toBe(true);
  const all = pages.flatMap((p) => p.entries);
  expect(new Set(all.map((e) => e.pubkey)).size).toBe(251);
  expect(all.every((e, i) => !i || e.ms >= all[i - 1].ms)).toBe(true);
  // Each page is shared: reading it again asks the ledger for nothing
  const asked = ledger.calls.filter((c) => c === "/top").length;
  await get("/api/leaderboard?page=2"); await get("/api/leaderboard");
  expect(ledger.calls.filter((c) => c === "/top").length).toBe(asked);
  for (const bad of ["0", "-1", "1.5", "x", "51", "1e9"]) expect((await get(`/api/leaderboard?page=${bad}`)).status, bad).toBe(400);
});

it("tells a driver the exact place, and one without a lap only how many there are", async () => {
  const { get, post } = await board(251);
  expect((await get(`/api/place?player=${key(180).slice(0, 16)}`)).body).toEqual({ event, total: 251, place: { rank: 181, total: 251, slower: 70, ms: 75_450, position: 181 } });
  expect((await get(`/api/place?player=${"f".repeat(16)}`)).body).toEqual({ event, total: 251, place: null });
  for (const bad of ["", "abc", key(1), "%25", "' OR 1=1 --     "]) expect((await get(`/api/place?player=${encodeURIComponent(bad)}`)).status).toBe(400);
  expect((await get(`/api/place?player=${"f".repeat(16)}`, { method: "POST" })).status).toBe(405);
  // the referee's answer to a lap carries the same numbers
  expect(await post(180, 30_010)).toMatchObject({ improved: true, rank: 11, total: 251, slower: 239 });
  expect(await post(180, 31_000)).toMatchObject({ improved: false, rank: 11, total: 251, slower: 239 });
  expect(await post(900, 29_000)).toMatchObject({ rank: 1, total: 252, slower: 251 });
});

it("finds the page of every driver in a tie that reaches over the border", async () => {
  const { get } = await board(251, (i) => 30_000 + (i >= 90 && i < 110 ? 90 : i));
  const pages: any[] = [];
  for (const p of [1, 2, 3]) pages.push((await get(`/api/leaderboard?page=${p}`)).body.entries);
  const seen = new Set<number>();
  for (let i = 88; i < 112; i++) {
    const { place } = (await get(`/api/place?player=${key(i).slice(0, 16)}`)).body, page = pageOf(place);
    expect(pages[page - 1][place.position - 1 - 100 * (page - 1)].pubkey, `driver ${i}`).toBe(key(i));
    if (i >= 90 && i < 110) { expect(place).toMatchObject({ rank: 91, slower: 141 }); seen.add(page); }
  }
  expect([...seen].sort()).toEqual([1, 2]); // the shared rank alone would have said page 1 for all
});

it("is right on an empty board", async () => {
  const { get } = await board(0);
  expect((await get("/api/leaderboard")).body).toMatchObject({ entries: [], total: 0 });
  expect((await get(`/api/place?player=${"f".repeat(16)}`)).body).toEqual({ event, total: 0, place: null });
});
