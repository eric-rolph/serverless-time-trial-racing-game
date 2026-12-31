// Two circuits end one after the other: what the rotation keeps of them, and what the game reads from it.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { archiveCircuit, KEEP_DRIVABLE, outlineOf, periodOf } from "../../tools/archive_circuit.mjs";
import { archive } from "../public/js/archive.js";
import { buildLapLog } from "../public/js/lap.js";
import { packLog } from "../public/js/lap-store.js";
import { fnv1a64, parseTrack } from "../public/js/track.js";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";

const circuit = (name) => Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url)));
const idOf = (bytes) => fnv1a64(bytes).toString(16).padStart(16, "0"), SIM = "00000000000000aa";
const lap = (track, ms) => {
  const n = Math.round(ms / 2.5), input = { steer: 0, throttle: 0, brake: 0, flags: 0 };
  return buildLapLog(track, Array(n).fill(input), 0n, n);
};
const DRIVERS = [
  { ms: 101_500, name: "Winner One", pubkey: "a1".repeat(32) }, { ms: 99_000, name: "Winner Two", pubkey: "b2".repeat(32) },
  { ms: 121_000, name: "Third", pubkey: "c3".repeat(32) }, { ms: 140_000, name: "Fourth", pubkey: "d4".repeat(32) },
];

describe("the archive", () => {
  let server, site, out, live;
  const asked = [], broken = new Set();
  beforeAll(async () => {
    server = createServer(async (q, r) => {
      const url = new URL(q.url, "http://x"), base = `/house/${live.id}-${SIM}`;
      asked.push(`${q.method} ${url.pathname}`);
      const answer = (body, status = 200) => { r.writeHead(status); r.end(body); };
      if (broken.has(url.pathname)) return answer("no", 500);
      const event = `${live.id}-${SIM}-w${live.layout}`;
      if (url.pathname === "/api/track/current") {
        r.setHeader("x-event-hash", event);
        return answer(live.bytes);
      }
      if (url.pathname === "/api/leaderboard") return answer(JSON.stringify({ track: live.id, sim: SIM, event: live.boardEvent ?? event, entries: live.entries }));
      if (url.pathname === "/api/replay") {
        live.requested = url.searchParams.get("event");
        if (!live.oldApi) r.setHeader("x-event-hash", live.replayEvent ?? event);
        if (live.rotate) live.layout++;
        const player = url.searchParams.get("player");
        const entry = live.entries.find((e) => e.pubkey.slice(0, 16) === player);
        return answer(lap(live.bytes, entry.pubkey === live.improved ? entry.ms - 2 : entry.ms));
      }
      if (url.pathname === `${base}.json` && live.noHouse) return answer("", 404);
      if (url.pathname === `${base}.json`) return answer(JSON.stringify({ v: 1, track: live.id, sim: SIM, layout: live.houseLayout, referenceMs: 100_000, gold: 106_000, silver: 115_000, bronze: 130_000, laps: [{ medal: "author", name: "A", ms: 100_000, corners: [] }], guard: [] }));
      if (url.pathname === `${base}-author.lap`) return answer(await packLog(lap(live.bytes, 100_000)));
      return answer("not here", 404);
    });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    site = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((done) => server.close(done)));
  beforeEach(() => { out = mkdtempSync(join(tmpdir(), "apex-archive-")); asked.length = 0; broken.clear(); archive.forget(); return () => rmSync(out, { recursive: true, force: true }); });
  const goLive = (name, entries) => { const bytes = circuit(name); live = { bytes, id: idOf(bytes), entries, layout: WORLD_LAYOUT_VERSION }; return live.id; };
  /** As the edge serves it: static files only. */
  const get = async (url) => {
    const path = join(out, url.replace(/^\/archive\//, ""));
    return existsSync(path) ? new Response(url.endsWith("track.bin") ? gzipSync(readFileSync(path)) : readFileSync(path)) : new Response("", { status: 404 });
  };
  const at = (day) => Date.parse("2027-01-01T00:00:00Z") + day * 86_400_000;

  it("holds two circuits after two rotations, each with its own winner, and nobody's name", async () => {
    const first = goLive("club", DRIVERS.slice(0, 1).concat(DRIVERS.slice(2)));
    expect(await archiveCircuit({ site, out, next: circuit("gp"), now: at(3) })).toMatchObject({ id: first, bestMs: 101_500, laps: 3 });
    const second = goLive("gp", DRIVERS);
    expect(await archiveCircuit({ site, out, next: circuit("rot-916936"), now: at(6) })).toMatchObject({ id: second, bestMs: 99_000, laps: 4 });
    expect(asked.every((a) => a.startsWith("GET "))).toBe(true);

    const read = [], list = await archive.index({ get: (u) => (read.push(u), get(u)) });
    expect(list.map((c) => [c.id, c.bestMs, c.drivable])).toEqual([[second, 99_000, true], [first, 101_500, true]]);
    for (const c of list) {
      expect(c.name).toBeTruthy(); expect(c.turns).toBeGreaterThan(3); expect(c.lengthM).toBeGreaterThan(1000);
      const past = await archive.open(c.id, { sim: SIM, get: (u) => (read.push(u), get(u)) });
      expect(idOf(new Uint8Array(past.trackBuffer))).toBe(c.id);
      expect(parseTrack(past.trackBuffer).S).toBeGreaterThan(100);
      expect(past.standings[0]).toEqual({ rank: 1, ms: c.bestMs, medal: "gold" });
      expect(past.standings.map((s) => s.ms)).toEqual([...past.standings.map((s) => s.ms)].sort((a, b) => a - b));
      expect(past.ghosts).toHaveLength(3);
      expect((await past.ghosts[0].log()).buffer).toEqual(lap(new Uint8Array(past.trackBuffer), c.bestMs).buffer);
      expect(past.house.gold).toBe(106_000);
    }
    expect(read.filter((u) => u.startsWith("/api"))).toEqual([]);

    const everything = readdirSync(out, { recursive: true }).filter((f) => /\.json$/.test(f)).map((f) => readFileSync(join(out, f), "utf8")).join();
    for (const d of DRIVERS) { expect(everything).not.toContain(d.name); expect(everything).not.toContain(d.pubkey.slice(0, 16)); }
  });

  it("does nothing while the circuit stays", async () => {
    goLive("club", DRIVERS);
    expect(await archiveCircuit({ site, out, next: circuit("club"), now: at(1) })).toBeNull();
    expect(readdirSync(out)).toEqual([]);
  });

  it("archives the departing layout without a house file or replay header and preserves its folder on re-use", async () => {
    const id = goLive("club", DRIVERS);
    live.layout--;
    live.noHouse = live.oldApi = true;
    await archiveCircuit({ site, out, now: at(3) });
    expect(live.requested).toBe(`${id}-${SIM}-w${live.layout}`);
    const past = await archive.open(id, { sim: SIM, get });
    expect(past).toMatchObject({ ghosts: [], house: null, bestMs: 99_000 });
    expect((await archive.open(id, { sim: SIM, get, layout: live.layout })).ghosts).toHaveLength(3);
    const file = join(out, id, "meta.json"), saved = readFileSync(file, "utf8");
    live.layout++;
    await expect(archiveCircuit({ site, out, now: at(6) })).rejects.toThrow(/different event/);
    expect(readFileSync(file, "utf8")).toBe(saved);
  });

  it("rejects a deployment change during the board or legacy replay download", async () => {
    const id = goLive("club", DRIVERS.slice(0, 1));
    live.boardEvent = `${id}-${SIM}-w${live.layout - 1}`;
    await expect(archiveCircuit({ site, out })).rejects.toThrow(/event/);
    delete live.boardEvent;
    live.oldApi = live.rotate = true;
    await expect(archiveCircuit({ site, out })).rejects.toThrow(/event/);
    expect(readdirSync(out)).toEqual([]);
  });

  it("does not relabel the departing board when a cached house file is stale", async () => {
    const id = goLive("club", DRIVERS);
    live.houseLayout = live.layout - 1;
    await archiveCircuit({ site, out });
    const past = await archive.open(id, { sim: SIM, get });
    expect(past).toMatchObject({ bestMs: 99_000, house: null });
    expect(past.ghosts).toHaveLength(3);
  });

  it("keeps standings without attaching a replay served by another event", async () => {
    const id = goLive("club", DRIVERS);
    live.replayEvent = `${id}-${SIM}-w${live.layout - 1}`;
    await archiveCircuit({ site, out });
    expect(await archive.open(id, { sim: SIM, get })).toMatchObject({ ghosts: [], bestMs: 99_000 });
  });

  it.each([false, true])("omits only the ghost that improved after the board was read (legacy API %s)", async (oldApi) => {
    const id = goLive("club", DRIVERS);
    live.oldApi = oldApi;
    live.improved = DRIVERS[1].pubkey;
    const messages = [];
    await archiveCircuit({ site, out, say: (message) => messages.push(message) });
    const past = await archive.open(id, { sim: SIM, get });
    expect(past.standings.map((e) => e.ms)).toEqual([99_000, 101_500, 121_000, 140_000]);
    expect(past.ghosts.map((g) => g.rank)).toEqual([2, 3]);
    expect(existsSync(join(out, id, "p1.lap"))).toBe(false);
    expect(messages).toEqual([expect.stringMatching(/Replay 1.*time/)]);
  });

  it("leaves the archive as it was when the site fails half way", async () => {
    goLive("club", DRIVERS);
    await archiveCircuit({ site, out, now: at(3) });
    const before = readFileSync(join(out, "index.json"), "utf8"), second = goLive("gp", DRIVERS);
    broken.add(`/house/${second}-${SIM}-author.lap`);
    await expect(archiveCircuit({ site, out, now: at(6) })).rejects.toThrow("answered 500");
    expect(readFileSync(join(out, "index.json"), "utf8")).toBe(before);
    expect(existsSync(join(out, second))).toBe(false);
  });

  it("refuses the standings of another circuit", async () => {
    goLive("club", DRIVERS);
    live.id = "f".repeat(16);
    await expect(archiveCircuit({ site, out, now: at(3) })).rejects.toThrow("not those of this circuit");
  });

  it("keeps the times but not the circuit itself of the oldest ones", async () => {
    const id = goLive("club", DRIVERS), old = Array.from({ length: KEEP_DRIVABLE }, (_, i) => ({ id: i.toString(16).padStart(16, "0"), endsAt: new Date(at(-i)).toISOString(), drivable: i === 0 }));
    await archiveCircuit({ site, out, now: at(-KEEP_DRIVABLE) }); // the oldest of all
    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
    writeFileSync(join(out, "index.json"), JSON.stringify({ v: 1, circuits: [...old, ...index.circuits] }));
    const next = goLive("gp", DRIVERS);
    await archiveCircuit({ site, out, now: at(3) });
    const list = await archive.index({ get });
    expect(list[0].id).toBe(next);
    expect(list.at(-1)).toMatchObject({ id, drivable: false, bestMs: 99_000 });
    expect(readdirSync(join(out, id))).toEqual(["meta.json"]);
    expect((await archive.open(id, { sim: SIM, get })).trackBuffer).toBeNull();
  });

  it("gives an earlier car's times without ghosts, and an empty list when there is no archive", async () => {
    const id = goLive("club", DRIVERS);
    await archiveCircuit({ site, out, now: at(3) });
    const past = await archive.open(id, { sim: "0".repeat(16), get });
    expect(past).toMatchObject({ sameCar: false, ghosts: [], house: null });
    expect(past.note).toMatch(/earlier car/);
    await expect(archive.open("../../secret", { get })).rejects.toThrow("No such circuit");
    archive.forget();
    expect(await archive.index({ get: async () => new Response("", { status: 404 }) })).toEqual([]);
  });

  it("keeps the replays only as long as the barriers stand where they stood", async () => {
    const id = goLive("club", DRIVERS);
    await archiveCircuit({ site, out, now: at(3) });
    const file = join(out, id, "meta.json"), meta = JSON.parse(readFileSync(file, "utf8"));
    expect(meta.layout).toBe(WORLD_LAYOUT_VERSION);
    expect(await archive.open(id, { sim: SIM, get })).toMatchObject({ note: "", ghosts: [{ rank: 1 }, { rank: 2 }, { rank: 3 }] });
    delete meta.layout; // as it was before the first archive wrote it down
    writeFileSync(file, JSON.stringify(meta));
    const past = await archive.open(id, { sim: SIM, get });
    expect(past).toMatchObject({ sameCar: true, ghosts: [], house: { gold: 106_000 } });
    expect(past.note).toMatch(/before the barriers were moved/);
  });

  it("dates a guest circuit by the period it stood in for", () => {
    expect(periodOf(970009, "916939 970009\n")).toBe(916939);
    expect(periodOf(916940, "916939 970009\n")).toBe(916940);
    const file = readFileSync(new URL("../../assets/guest-circuits.txt", import.meta.url), "utf8"); // read by the rotation too
    for (const line of file.trim().split("\n")) expect(line.trim()).toMatch(/^9\d{5} 9\d{5}$/);
  });

  it("draws every circuit inside its small map", () => {
    for (const name of ["club", "gp", "rot-916936"]) {
      const points = outlineOf(parseTrack(circuit(name).buffer));
      expect(points.length).toBeGreaterThan(60); expect(points.length).toBeLessThan(90);
      expect(points.flat().every((v) => v >= 0 && v <= 100)).toBe(true);
    }
  });
});

