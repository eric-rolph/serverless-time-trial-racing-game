// Rating, divisions and the cup, from laps on the real ledger in SQLite, also from a database of before they existed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRefereeHandler, type Env } from "../src/index";
import { ROTATION_PERIOD_MS, sealLeaderboardEntry } from "../src/integrity";
import { createLedgerClient } from "../src/ledger";
import { resetLeaderboardCache } from "../src/leaderboard";
import { fnv1a64, hex64 } from "../src/protocol";
import { DIVISIONS, RATED_FROM, ratingOf } from "../public/js/driver-rating.js";
// @ts-expect-error browser ES module without .d.ts
import { cupOf, cupTable, cupView } from "../public/js/cup.js";
// @ts-expect-error browser ES module without .d.ts
import { POINTS, ROUND_MS, SEASON_ROUNDS } from "../public/js/season.js";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";
import { sqliteLedger } from "./ledger-in-sqlite";

vi.mock("../assets/sim.wasm", () => ({ default: {} }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

const simBytes = new Uint8Array([19]), trackBytes = new Uint8Array([33]), secret = "test-secret-for-standings-only";
const track = hex64(fnv1a64(trackBytes)), sim = hex64(fnv1a64(simBytes)), event = `${track}-${sim}-w${WORLD_LAYOUT_VERSION}`;
const other = (i: number) => `${i.toString(16).padStart(16, "0")}-${sim}-w6`;
const key = (c: string) => c.repeat(64), START = 1157 * 6; // the first period of a cup
const entry = (ev: string, who: string, ms: number, period: number, more = {}) => sealLeaderboardEntry(new TextEncoder().encode(secret), ev, {
  name: `Driver ${who}`, pubkey: key(who), ticks: ms * 0.4, ms, submittedAt: new Date(period * ROTATION_PERIOD_MS + 5000).toISOString(), flags: [], trust: "verified", ...more,
});
let now = 0;
beforeEach(() => { vi.spyOn(Date, "now").mockImplementation(() => now); resetLeaderboardCache(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function referee(ledger = sqliteLedger(), referenceMs: number | null = 80_000) {
  const stored = new Map<string, string>();
  vi.stubGlobal("caches", { open: async () => ({
    put: async (k: string, r: Response) => { stored.set(k, await r.text()); },
    match: async (k: string) => (stored.has(k) ? new Response(stored.get(k)) : undefined), delete: async (k: string) => stored.delete(k),
  }) });
  const env = {
    SESSION_SECRET: secret, LEADERBOARD: { list: async () => ({ keys: [], list_complete: true }) }, REFEREE_LEDGER: ledger.binding,
    ASSETS: { fetch: async () => (referenceMs ? Response.json({ referenceMs, guard: [{ sha256: "x", fp: "y" }] }) : new Response(null, { status: 404 })) },
  } as unknown as Env;
  const app = createRefereeHandler({ simModule: {} as WebAssembly.Module, simBytes, trackBytes });
  const get = async (path: string) => {
    const r = await app.fetch!(new Request(`https://example.test${path}`) as Request<unknown, IncomingRequestCfProperties>, env, {} as ExecutionContext);
    return { status: r.status, body: await r.json() as any };
  };
  const client = createLedgerClient(ledger.binding)!;
  const post = async (ev: string, who: string, ms: number, period: number, reference: number | null = 80_000, more = {}) =>
    client.recordLap(ev, await entry(ev, who, ms, period, more) as never, period * ROTATION_PERIOD_MS + 5000, reference);
  return { ledger, client, get, post, stored };
}

describe("the rating", () => {
  const on = (...ms: number[]) => ms.map((m, i) => ({ period: 10 + i, ms: m, reference: 80_000 }));
  it("starts with the third circuit and compares with the house lap only", () => {
    expect(ratingOf([])).toEqual({ rating: null, division: null, circuits: 0 });
    expect(ratingOf(on(80_000, 80_000))).toEqual({ rating: null, division: null, circuits: 2 });
    expect(ratingOf(on(80_000, 80_000, 80_000))).toEqual({ rating: 1000, division: 1, circuits: 3 });
    // two events of one circuit are one circuit, the better lap counts
    expect(ratingOf([...on(80_000, 80_000), { period: 11, ms: 100_000, reference: 80_000 }]).circuits).toBe(2);
    // laps without a known house lap, or with nonsense, do not count
    expect(ratingOf([...on(80_000, 80_000), { period: 20, ms: 90_000, reference: null }, { period: 21, ms: 0, reference: 80_000 }]).rating).toBeNull();
  });
  it("gives the divisions of the medals", () => {
    const flat = (factor: number) => ratingOf(on(...Array(4).fill(Math.round(80_000 * factor)))).division;
    expect([1, 1.06, 1.07, 1.15, 1.16, 1.30, 1.31, 3].map(flat)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(DIVISIONS).toHaveLength(3);
  });
  it("takes the best four of the newest six", () => {
    expect(ratingOf(on(80_000, 80_000, 160_000, 160_000, 100_000, 100_000, 100_000, 100_000)).rating).toBe(800); // the first two are too old
    expect(ratingOf(on(100_000, 160_000, 160_000, 100_000, 100_000, 100_000)).rating).toBe(800);
  });
});

describe("the cup", () => {
  const top = (...list: [string, number][]) => list.map(([player, ms]) => ({ player, name: player.toUpperCase(), ms }));
  it("scores like the season, with its tie-break", () => {
    expect([SEASON_ROUNDS, ROUND_MS]).toEqual([6, ROTATION_PERIOD_MS]); // the referee has its own copies
    const rows = cupTable([
      { period: 6, track: "a", top: top(["a", 1], ["b", 2], ["c", 3]) },
      { period: 7, track: "b", top: top(["c", 1], ["b", 2], ["a", 3]) },
      { period: 8, track: "c", top: top(["b", 1]) },
    ]);
    expect(rows.map((r: any) => [r.pos, r.player, r.points, r.wins])).toEqual([[1, "b", 61, 1], [2, "a", 40, 1], [2, "c", 40, 1]]);
  });
  it("lets equal times share a place and counts a split round once", () => {
    const rows = cupTable([{ period: 6, track: "a", top: top(["a", 5], ["b", 5], ["c", 6]) }, { period: 6, track: "a", top: top(["c", 1], ["a", 9]) }]);
    expect(rows.map((r: any) => [r.player, r.points])).toEqual([["a", 25], ["b", 25], ["c", 25]]);
  });
  it("says plainly that nobody has driven yet", () => {
    const view = cupView({ cup: 1157, period: START + 2, rounds: [], last: [], divisions: {} }, { player: "a", nameOf: () => "" });
    expect(view.table).toEqual([]);
    expect(view.last).toBeNull();
    expect(view.rounds.map((r: any) => r.text)).toEqual(["No laps", "No laps", "Now, no laps yet", "To come", "To come", "To come"]);
    expect(view.to - view.from).toBe(6 * ROTATION_PERIOD_MS);
  });
  it("comes from the ledger with verified laps only, shared, and with last cup's winner", async () => {
    now = (START + 2) * ROTATION_PERIOD_MS + 60_000;
    const { get, post, ledger } = referee();
    await post(other(1), "a", 90_000, START - 1);
    for (const [who, ms] of [["a", 81_000], ["b", 82_000]] as const) await post(other(2), who, ms, START);
    await post(other(3), "a", 84_000, START + 1);
    await post(other(3), "c", 70_000, START + 1, 80_000, { trust: "flagged" });
    for (let i = 0; i < 10; i++) await post(event, i.toString(16), 83_000 + i, START + 2);
    await ledger.db.exec(`UPDATE leaderboard_entries SET ms = 1000, ticks = 400 WHERE event_key = '${event}' AND pubkey = '${key("9")}'`); // not what was sealed
    const { body, status } = await get("/api/cup");
    expect(status).toBe(200);
    expect(body).toMatchObject({ cup: 1157, period: START + 2 });
    expect(JSON.stringify(body)).not.toMatch(/"(mac|fp|flags|logSha256|stateHash|pubkey)"/);
    const view = cupView(body, { player: key("a").slice(0, 16), nameOf: (id: string) => (id === track ? "Here" : "") });
    expect(view.round).toBe(3);
    expect(view.rounds.slice(0, 3).map((r: any) => [r.title, r.text])).toEqual([["Round 1", "P1, 25 points"], ["Round 2", "P1, 25 points"], ["Here", "Now, Driver 0 leads"]]);
    expect(view.table[0]).toEqual({ pos: 1, name: "Driver a", wins: 2, points: 50, division: 1, you: true });
    expect(view.table.some((r: any) => r.name === "Driver c" || r.name === "Driver 9")).toBe(false);
    expect(view.last).toEqual({ names: ["Driver a"], points: 25 });
    const asked = ledger.calls.length;
    await get("/api/cup");
    expect(ledger.calls.length).toBe(asked);
    now += 301_000;
    await get("/api/cup");
    expect(ledger.calls.length).toBeGreaterThan(asked);
  });
  it("lets everybody score who shares the eighth time, and reads a bounded number of laps", async () => {
    now = START * ROTATION_PERIOD_MS + 60_000;
    const { client, get, post, ledger } = referee();
    const ms = [80_000, 80_100, 80_200, 80_300, 80_400, 80_500, 80_600, 81_000, 81_000, 81_000, 82_000];
    for (const [i, t] of ms.entries()) await post(event, i.toString(16), t, START);
    const { table } = cupView((await get("/api/cup")).body);
    expect(table.map((r: any) => r.points)).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 4, 4]);
    expect(table.slice(7).map((r: any) => [r.pos, r.name])).toEqual([[8, "Driver 7"], [8, "Driver 8"], [8, "Driver 9"]]);
    const copy = ledger.db.prepare("INSERT INTO leaderboard_entries SELECT event_key, ?, ticks, ms, name, state_hash, log_sha256, trust, flags_json, fp, submitted_at, mac FROM leaderboard_entries WHERE pubkey = ?");
    for (let i = 0; i < 100; i++) copy.run(i.toString(16).padStart(64, "e"), key("8"));
    expect((await client.cupEvents(START, START)).events[0].top).toHaveLength(32);
  });
  it("answers on an empty ledger", async () => {
    now = START * ROTATION_PERIOD_MS + 1000;
    const { get } = referee();
    expect((await get("/api/cup")).body).toEqual({ cup: 1157, period: START, rounds: [], last: [], divisions: {} });
    expect((await get(`/api/driver?player=${"a".repeat(16)}`)).body).toEqual({ results: [] });
    for (const bad of ["", "zz", key("a")]) expect((await get(`/api/driver?player=${bad}`)).status).toBe(400);
  });
  it("gives a driver the laps of the rating, and learns the house lap of today later", async () => {
    now = (START + 2) * ROTATION_PERIOD_MS + 60_000;
    const { get, post } = referee(undefined, 80_000);
    await post(other(1), "a", 88_000, START);
    await post(other(2), "a", 88_000, START + 1);
    await post(event, "a", 88_000, START + 2, null); // the file of the house laps did not answer
    const { body } = await get(`/api/driver?player=${key("a").slice(0, 16)}`);
    expect(body.results).toHaveLength(RATED_FROM);
    expect(body.results[0]).toEqual({ track, period: START + 2, ms: 88_000, reference: 80_000 });
    expect(ratingOf(body.results)).toEqual({ rating: 909, division: 2, circuits: 3 });
    expect((await get("/api/cup")).body.divisions).toEqual({ [key("a").slice(0, 16)]: 2 });
  });
});

describe("a ledger from before the cup", () => {
  it("keeps every lap and finds the events of the laps it has, once", async () => {
    now = (START + 2) * ROTATION_PERIOD_MS + 60_000;
    const ledger = sqliteLedger();
    // as production has it today
    ledger.db.exec(`
      CREATE TABLE leaderboard_entries (event_key TEXT NOT NULL, pubkey TEXT NOT NULL, ticks INTEGER NOT NULL, ms INTEGER NOT NULL,
        name TEXT NOT NULL, state_hash TEXT NOT NULL, log_sha256 TEXT NOT NULL, trust TEXT NOT NULL, flags_json TEXT NOT NULL, fp TEXT,
        submitted_at TEXT NOT NULL, mac TEXT NOT NULL, PRIMARY KEY (event_key, pubkey));
      CREATE INDEX idx_lb_event_ticks ON leaderboard_entries(event_key, ticks ASC);
      CREATE TABLE audit_chain (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT NOT NULL, action TEXT NOT NULL, pubkey TEXT NOT NULL,
        ticks INTEGER NOT NULL, entry_mac TEXT NOT NULL, prev_hash TEXT NOT NULL, chain_hash TEXT NOT NULL, ts INTEGER NOT NULL);
    `);
    const old: [string, string, number, number][] = [[other(1), "a", 84_000, START], [other(1), "b", 85_000, START], [event, "b", 86_000, START + 2]];
    const put = ledger.db.prepare("INSERT INTO leaderboard_entries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const [ev, who, ms, period] of old) {
      const e = await entry(ev, who, ms, period);
      put.run(ev, e.pubkey, e.ticks, e.ms, e.name, "", "", "verified", "[]", null, e.submittedAt, e.mac!);
    }
    put.run("broken", key("f"), 1, 1, "x", "", "", "verified", "[]", null, "not a date", "x"); // must not stop the others
    const before = ledger.db.prepare("SELECT * FROM leaderboard_entries ORDER BY event_key, pubkey").all();

    const { get, post } = referee(ledger);
    expect((await get("/api/leaderboard")).body).toMatchObject({ total: 1, entries: [{ name: "Driver b", ms: 86_000 }] });
    expect(ledger.db.prepare("SELECT * FROM leaderboard_entries ORDER BY event_key, pubkey").all()).toEqual(before);
    const events = () => ledger.db.prepare("SELECT event_key, period FROM events ORDER BY period").all().map((r) => ({ ...r }));
    expect(events()).toEqual([{ event_key: other(1), period: START }, { event_key: event, period: START + 2 }]);
    const view = cupView((await get("/api/cup")).body, {});
    expect(view.table.map((r: any) => [r.name, r.points])).toEqual([["Driver b", 43], ["Driver a", 25]]);

    // A new start of the object changes nothing, and laps go on being added
    ledger.restart();
    expect(await post(event, "a", 85_500, START + 2)).toMatchObject({ improved: true, rank: 1, total: 2 });
    expect(events()).toHaveLength(2);
    expect(cupOf(START + 5)).toBe(1157);
    expect(POINTS).toHaveLength(8);
  });
});
