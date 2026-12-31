import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { houseLaps, medalFor, medalTimes, nextTarget } from "../public/js/house-laps.js";
import { packLog } from "../public/js/lap-store.js";
import { RotationWatch, rotationText } from "../public/js/rotation-watch.js";
import { isHouseLap, computeLapFingerprint } from "../src/fingerprint.ts";
import { driveHouseLaps } from "../../tools/house_laps.mjs";
import { isHouseLap as sweeperIsHouseLap } from "../../tools/validate_pending.mjs";

const TRACK = "a344126f3554b2a8", SIM = "7410d7c94999d90d";
const lap = (medal, ms) => ({ medal, name: "Kenji Sato", code: "SAT", team: "Kurokawa Racing", ms, ticks: ms / 2.5, corners: [1000, ms - 1000] });
const FILE = {
  v: 1, track: TRACK, sim: SIM, layout: 1, referenceMs: 100_000, gold: 106_000, silver: 115_000, bronze: 130_000,
  laps: [lap("author", 100_000), lap("gold", 105_800), lap("silver", 114_000), lap("bronze", 128_000)], guard: [],
};
const serve = (files) => vi.fn(async (url) => (url in files ? new Response(files[url]) : new Response("", { status: 404 })));

describe("medals", () => {
  it("come from the author's time and are rounded up to a tenth", () => {
    expect(medalTimes(100_000)).toEqual({ gold: 106_000, silver: 115_000, bronze: 130_000 });
    expect(medalTimes(93_185)).toEqual({ gold: 98_800, silver: 107_200, bronze: 121_200 });
    for (const a of [60_001, 93_185, 123_370, 179_999]) for (const ms of Object.values(medalTimes(a))) expect(ms % 100).toBe(0);
  });
  it("go to a time that is as fast or faster, the best one first", () => {
    const t = medalTimes(100_000);
    expect([99_000, 106_000, 106_001, 115_000, 130_000, 130_001].map((ms) => medalFor(ms, t))).toEqual(["gold", "gold", "silver", "silver", "bronze", null]);
    expect(medalFor(99_000, null)).toBeNull();
  });
  it("name the next one to aim for", () => {
    const t = { ...medalTimes(100_000), author: 100_000 };
    expect(nextTarget(null, t)).toEqual({ medal: "bronze", ms: 130_000, missingMs: null });
    expect(nextTarget(116_000, t)).toEqual({ medal: "silver", ms: 115_000, missingMs: 1000 });
    expect(nextTarget(105_000, t)).toEqual({ medal: "author", ms: 100_000, missingMs: 5000 });
    expect(nextTarget(99_000, t)).toBeNull();
  });
});

describe("house laps in the browser", () => {
  const base = `/house/${TRACK}-${SIM}`;
  it("give times at once and fetch a lap only when it is asked for", async () => {
    const log = Uint8Array.from({ length: 32 + 8 * 50 }, (_, i) => (i === 4 ? 1 : i === 5 ? 0 : i & 7)); // bytes 4 and 5: lap log version 1, the store refuses versions it does not know
    const get = serve({ [`${base}.json`]: JSON.stringify(FILE), [`${base}-bronze.lap`]: await packLog(log) });
    const house = await houseLaps.load(TRACK, SIM, { get });
    expect(house).toMatchObject({ author: 100_000, referenceMs: 100_000, gold: 106_000, silver: 115_000, bronze: 130_000, corners: [1000, 99_000] });
    expect(get).toHaveBeenCalledTimes(1);
    expect(await house.laps[3].log()).toEqual(log);
    await house.laps[3].log();
    expect(get).toHaveBeenCalledTimes(2);
    await expect(house.laps[0].log()).rejects.toThrow("could not be loaded");
  });
  it("are left out when the file is missing, damaged or belongs to something else", async () => {
    const files = { missing: {}, damaged: { [`${base}.json`]: "{" }, old: { [`${base}.json`]: JSON.stringify({ ...FILE, v: 0 }) },
      other: { [`${base}.json`]: JSON.stringify({ ...FILE, sim: "0".repeat(16) }) }, empty: { [`${base}.json`]: JSON.stringify({ ...FILE, laps: [] }) } };
    for (const [name, f] of Object.entries(files)) expect(await houseLaps.load(TRACK, SIM, { get: serve(f) }), name).toBeNull();
    expect(await houseLaps.load(TRACK, SIM, { get: async () => { throw new TypeError("offline"); } })).toBeNull();
  });
  it("start a new driver behind the slowest and everybody else behind the next faster one", () => {
    const house = { laps: FILE.laps };
    expect(houseLaps.ghostFor(house).medal).toBe("bronze");
    expect(houseLaps.ghostFor(house, 120_000).medal).toBe("silver");
    expect(houseLaps.ghostFor(house, 100_001).medal).toBe("author");
    expect(houseLaps.ghostFor(house, 99_000)).toBeNull();
    expect(houseLaps.ghostFor(null)).toBeNull();
  });
});

describe("the referee knows the house laps", () => {
  it("also with noise, other pedals and a pause, while a different lap passes", async () => {
    const made = await driveHouseLaps(readFileSync(new URL("../../assets/tracks/rot-916936/track.bin", import.meta.url)), readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)), () => {}, { quick: true });
    const { house, laps } = made;
    expect(house.referenceMs).toBeGreaterThan(60_000);
    expect(house.laps.map((l) => l.medal)).toEqual(["author", "gold", "silver", "bronze"]);
    expect(house.laps.every((l, i, all) => i === 0 || l.ms >= all[i - 1].ms)).toBe(true);
    for (const l of house.laps.slice(1)) expect(l.ms).toBeLessThanOrEqual(house[l.medal]);
    expect(new Set(house.laps.map((l) => l.name)).size).toBe(4);
    expect(laps.size).toBe(4);

    const fps = house.guard.map((g) => g.fp), { unpackLog } = await import("../public/js/lap-store.js");
    const read = (log) => {
      const v = new DataView(log.buffer, log.byteOffset), n = v.getUint32(16, true), out = [new Int16Array(n), new Uint16Array(n), new Uint16Array(n)];
      for (let i = 0; i < n; i++) { out[0][i] = v.getInt16(20 + 8 * i, true); out[1][i] = v.getUint16(22 + 8 * i, true); out[2][i] = v.getUint16(24 + 8 * i, true); }
      return out;
    };
    let seed = 3;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5;
    const limit = (x, low, high) => Math.max(low, Math.min(high, Math.round(x)));
    const changes = {
      nothing: (s, t, b) => [s, t, b],
      noise: (s, t, b) => [s.map((x) => limit(x + 1600 * random(), -32767, 32767)), t.map((x) => limit(x + 3000 * random(), 0, 65535)), b],
      "other pedals": (s, t, b) => [s, t.map((x) => limit(x * 0.97, 0, 65535)), b.map((x) => limit(x * 1.05, 0, 65535))],
      "started one second later": (s, t, b) => [s, t, b].map((c) => { const d = new c.constructor(c.length + 400); d.set(c, 400); return d; }),
    };
    for (const pack of laps.values()) {
      const inputs = read(await unpackLog(pack));
      for (const [name, change] of Object.entries(changes)) {
        const fp = computeLapFingerprint(...change(...inputs));
        expect(isHouseLap(fp, fps), name).toBe(true);
        expect(sweeperIsHouseLap(fp, fps), name).toBe(true);
      }
      const mirrored = computeLapFingerprint(inputs[0].map((x) => -x), inputs[1], inputs[2]);
      expect(isHouseLap(mirrored, fps)).toBe(false);
    }
  }, 600_000);
});

describe("the end of a circuit", () => {
  const T0 = 1_800_000_000_000, H = 3_600_000, board = (leftMs, live = { track: TRACK, sim: SIM }) => ({ live, rotation: { nextRotationMs: now + leftMs } });
  let now = T0;
  const watch = () => { const heard = [], w = new RotationWatch({ track: TRACK, sim: SIM, now: () => now }); for (const e of ["changed", "lastDay", "closing", "tooLate"]) w.on(e, (d) => heard.push([e, d.leftMs])); return { w, heard }; };
  afterEach(() => { now = T0; });

  it("is announced once per step, without asking again", () => {
    const { w, heard } = watch();
    w.see(board(25 * H));
    expect(heard).toEqual([]);
    for (const h of [1, 1, 20, 2]) { now += h * H; w.look(); w.look(); }
    now += H - 239_000; w.look();
    expect(heard.map(([e]) => e)).toEqual(["lastDay", "closing", "tooLate"]);
    expect(heard[2][1]).toBeLessThan(240_000);
  });
  it("tells who comes late only what matters now, also when they listen late", () => {
    const { w, heard } = watch();
    w.see(board(2 * H));
    expect(heard).toEqual([["closing", 2 * H]]);
    const late = [];
    w.on("closing", () => late.push(1));
    expect(late).toEqual([1]);
  });
  it("notices another circuit or another kernel, from the board and from the session", () => {
    for (const answer of [board(70 * H, { track: "b".repeat(16), sim: SIM }), board(70 * H, { track: TRACK, sim: "c".repeat(16) }),
      { token: "t", track: "b".repeat(16), sim: SIM, rotation: { nextRotationMs: T0 + 70 * H } }]) {
      const { w, heard } = watch();
      w.see(board(H)); w.see(answer); w.see(answer);
      expect(heard.map(([e]) => e)).toEqual(["closing", "changed"]);
      expect(w.changed).toBe(true);
    }
  });
  it("retires a ranked tab once on a layout-only update, from either session or board", () => {
    const event = `${TRACK}-${SIM}-w5`, next = `${TRACK}-${SIM}-w6`;
    for (const source of [board(H), { token: "t", track: TRACK, sim: SIM }]) {
      const w = new RotationWatch({ track: TRACK, sim: SIM, event, now: () => now });
      const changed = vi.fn();
      w.on("changed", changed);
      w.see(source);
      w.see({ ...source, event });
      expect(w.changed).toBe(false);
      w.see({ ...source, event: next });
      w.see({ ...source, event: next });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(w.changed).toBe(true);
    }
  });
  it("also learns it from a lap that comes back, and says it once", () => {
    const { w, heard } = watch();
    w.over(); w.over(); w.see(board(70 * H, { track: "b".repeat(16), sim: SIM }));
    expect(heard.map(([e]) => e)).toEqual(["changed"]);
  });
  it("is not confused by an old referee, an error page or a wrong clock", () => {
    const { w, heard } = watch();
    for (const answer of [null, {}, { error: "internal" }, { entries: [], track: "b".repeat(16) }, { token: "practice", track: "practice", sim: "x" }]) w.see(answer);
    expect(heard).toEqual([]);
    expect(w.leftMs).toBeNull();
    now = T0 - 5 * H; // this computer is five hours behind
    w.see({ token: "t", track: TRACK, sim: SIM, issuedAtMs: T0, rotation: { nextRotationMs: T0 + H } });
    expect(w.leftMs).toBe(H);
  });
  it("makes a page ask anew before a lap only when that is worth a request", () => {
    const { w } = watch();
    expect(w.due).toBe(true);
    w.see(board(60 * H));
    now += 60_000;
    expect(w.due).toBe(false);
    now += 300_000;
    expect(w.due).toBe(true);
    w.see(board(200_000));
    now += 21_000;
    expect(w.due).toBe(true);
  });
  it("is said in plain words", () => {
    expect(rotationText("closing", 2.5 * H)).toBe("Last chance on this circuit: it ends in 2 h 30 min.");
    expect(rotationText("lastDay", 40 * 60_000)).toBe("This circuit ends in 40 min.");
    expect(rotationText("changed")).toMatch(/Reload the page/);
  });
});
