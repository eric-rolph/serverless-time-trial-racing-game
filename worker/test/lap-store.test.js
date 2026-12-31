import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { buildLapLog, driverKey, LapInputs, myPubkeyHex, whyUnranked } from "../public/js/lap.js";
import { forgetDatabase, KEEP_CIRCUITS, lapStore, packLog, surplus, toBase64, unpackLog } from "../public/js/lap-store.js";
import { Outbox } from "../public/js/outbox.js";
import { CONTROL, STOCK3, controlFlag } from "../public/js/car-setup.js";
import { buildTrace } from "../public/js/replay-job.js";
import { PaceBook } from "../public/js/pace.js";
import { GhostPath } from "../public/js/replay.js";
import { Sim } from "../public/js/sim.js";
import { fnv1a64 } from "../public/js/track.js";
import { buildWorldColliders } from "../public/js/world-colliders.js";
import { guideLap } from "../public/js/guide-lap.js";
import { parseTrack } from "../public/js/track.js";
import { fakeIndexedDB, fakeLocalStorage } from "./fake-idb.js";

const track = Uint8Array.of(1, 2, 3);
/** A lap with steering that wanders, held pedals and shifts, different for every seed. */
function someLap(seed, ticks = 4000) {
  let r = seed * 7919 + 1;
  const rnd = () => (r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const q = new LapInputs(ticks);
  let steer = 0, throttle = 65535, brake = 0;
  for (let i = 0; i < ticks; i++) {
    steer = Math.max(-32767, Math.min(32767, Math.round(steer + (rnd() - 0.5) * 600)));
    if (rnd() < 0.002) { throttle = Math.floor(rnd() * 65536); brake = Math.floor(rnd() * 65536); }
    q.push({ steer, throttle, brake, flags: rnd() < 0.01 ? 2 : 0 });
  }
  return buildLapLog(track, q, BigInt(seed) << 40n | 0xffn, ticks);
}
const key = (i, build = "sim-w1") => `sttr-best-${String(i).padStart(16, "0")}-${build}`;
const same = (a, b) => Buffer.compare(a, b) === 0;

let idb;
beforeEach(() => {
  forgetDatabase();
  idb = fakeIndexedDB();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("localStorage", fakeLocalStorage());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("packed laps", () => {
  it("come back bit for bit, extremes included, at a fraction of the size", async () => {
    const wild = new LapInputs(5);
    for (const [steer, throttle, brake, flags] of [[-32768, 0, 65535, 0], [32767, 65535, 0, 31], [-1, 1, 65534, 2], [0, 0, 0, 0], [-32768, 65535, 1, 16]]) wild.push({ steer, throttle, brake, flags });
    for (const log of [buildLapLog(track, wild, 0xffffffffffffffffn, 5), buildLapLog(track, new LapInputs(0), 0n, 0), someLap(1), someLap(2, 4001)]) {
      expect(same(await unpackLog(await packLog(log)), log)).toBe(true);
    }
    const lap = someLap(3, 40_000);
    expect((await packLog(lap)).length).toBeLessThan(lap.length / 4);
  });

  it("come back bit for bit in every version of the lap log, and no other version is taken", async () => {
    const two = { wing: 1, bias: -2, gearing: 3 }, three = { ...STOCK3, wing: -1, bias: 2, migration: 2, diffEntry: -1, diffMid: 3, diffExit: -3, recovery: 1, deploy: -2 };
    for (const n of [0, 1, 7, 4000]) {
      const q = new LapInputs(n);
      for (let i = 0; i < n; i++) q.push({ steer: i * 37 % 4001 - 2000, throttle: i * 131 % 65536, brake: i % 9 ? 0 : 65535, flags: i % 50 ? i % 4 : controlFlag(1 + i % 7, i % 3 === 0) });
      const sizes = [null, two, three].map(setup => buildLapLog(track, q, 0x1122334455667788n, n, setup)).map(log => log.length - 8 * n);
      expect(sizes).toEqual([32, 36, 44]);
      for (const setup of [null, two, three]) {
        const log = buildLapLog(track, q, 0x1122334455667788n, n, setup);
        expect(same(await unpackLog(await packLog(log)), log), `version ${log[4]}, ${n} ticks`).toBe(true);
      }
    }
    const lap = buildLapLog(track, new LapInputs(0), 0n, 0, three);
    for (const version of [0, 4, 258]) {
      const strange = lap.slice();
      strange[4] = version; strange[5] = version >> 8;
      await expect(packLog(strange)).rejects.toThrow(/complete/);
      const pack = Uint8Array.of(0, ...strange); // stored raw
      await expect(unpackLog(pack)).rejects.toThrow(/damaged/);
    }
    // Version 2 is told by both bytes of the field: 0x0102 is not version 2.
    await expect(packLog(Uint8Array.from({ length: 36 }, (_, i) => (i === 4 ? 2 : i === 5 ? 1 : 0)))).rejects.toThrow();
  });

  it("are refused when damaged", async () => {
    await expect(packLog(new Uint8Array(33))).rejects.toThrow();
    const pack = await packLog(someLap(1));
    await expect(unpackLog(pack.slice(0, 50))).rejects.toThrow();
  });
});

describe("the lap store", () => {
  it("keeps 100 laps, all bit for bit, where text storage held ten", async () => {
    for (let i = 0; i < 100; i++) expect(await lapStore.put(key(i), { lapTicks: 4000, log: someLap(i) }, { medal: "gold", savedAt: i })).toBe("saved");
    forgetDatabase(); // as after a reload
    for (let i = 0; i < 100; i++) expect(same((await lapStore.get(key(i))).log, someLap(i)), `lap ${i}`).toBe(true);
    expect((await lapStore.list()).map((l) => l.key)).toEqual(Array.from({ length: 100 }, (_, i) => key(99 - i)));
  });

  it("keeps the newest circuits and every medal", async () => {
    const laps = Array.from({ length: KEEP_CIRCUITS + 10 }, (_, i) => ({ key: key(i), savedAt: i, medal: i === 3 ? "bronze" : undefined }));
    laps.push({ key: key(69) + "-wet", savedAt: 5 }); // the same circuit in the wet costs no place
    expect(surplus(laps).sort()).toEqual([0, 1, 2, 4, 5, 6, 7, 8, 9].map((i) => key(i)));
    localStorage.setItem("sttr-sectors-" + key(0).slice(10), "[1]");
    for (let i = 0; i < KEEP_CIRCUITS + 1; i++) await lapStore.put(key(i), { lapTicks: 40, log: someLap(i, 40) }, { savedAt: i });
    await vi.waitFor(async () => expect((await lapStore.list()).length).toBe(KEEP_CIRCUITS));
    expect(await lapStore.get(key(0))).toBe(null);
    expect(localStorage.kept.size).toBe(0);
  });

  it("does not let a slower lap in, however two tabs write at once", async () => {
    const fast = { lapTicks: 40, log: someLap(1, 40) }, slow = { lapTicks: 44, log: someLap(2, 44) };
    const done = await Promise.all([lapStore.put(key(1), slow), lapStore.put(key(1), fast), lapStore.put(key(1), slow)]);
    expect(done[1]).toBe("saved"); // packing takes a different time for each, so a slow one may get in before it, never after it
    expect(same((await lapStore.get(key(1))).log, fast.log)).toBe(true);
    expect(await lapStore.put(key(1), slow)).toBe("slower");
    expect(same((await lapStore.get(key(1))).log, fast.log)).toBe(true);
  });

  it("remembers notes and drops a trace that belongs to another lap", async () => {
    await lapStore.put(key(1), { lapTicks: 40, log: someLap(1, 40) });
    await lapStore.note(key(1), { medal: "silver", name: "Summit Crest" });
    await lapStore.addTrace(key(1), 39, { v: 1 });
    expect(await lapStore.get(key(1))).toMatchObject({ medal: "silver", name: "Summit Crest", trace: null });
    await lapStore.put(key(1), { lapTicks: 39, log: someLap(2, 39) });
    expect(await lapStore.get(key(1))).toMatchObject({ lapTicks: 39, medal: "silver" });
  });

  it("makes room on a full disk by giving up old laps without a medal", async () => {
    for (let i = 0; i < 8; i++) await lapStore.put(key(i), { lapTicks: 4000, log: someLap(i) }, { savedAt: i, ...(i === 0 ? { medal: "gold" } : {}) });
    idb.room = idb.used() + 100;
    expect(await lapStore.put(key(9), { lapTicks: 4000, log: someLap(9) })).toBe("saved");
    const left = (await lapStore.list()).map((l) => l.key);
    expect(left).toContain(key(9));
    expect(left).toContain(key(0));
    expect(left).not.toContain(key(1));
  });

  it("falls back to packed text without a database, and reads it again", async () => {
    vi.stubGlobal("indexedDB", undefined);
    forgetDatabase();
    const lap = someLap(5);
    expect(await lapStore.put(key(5), { lapTicks: 4000, log: lap })).toBe("saved");
    expect(localStorage.getItem(key(5)).length).toBeLessThan(lap.length);
    expect(same((await lapStore.get(key(5))).log, lap)).toBe(true);
    expect(await lapStore.put(key(5), { lapTicks: 4001, log: someLap(6, 4001) })).toBe("slower");
    expect((await lapStore.list()).map((l) => l.key)).toEqual([key(5)]);
  });
});

describe("a profile from before", () => {
  const old = (i) => JSON.stringify({ lapTicks: 4000, logB64: toBase64(someLap(i)) });

  it("keeps ten of ten laps, and every other setting", async () => {
    vi.stubGlobal("localStorage", fakeLocalStorage([...Array.from({ length: 10 }, (_, i) => [key(i), old(i)]), ["sttr-name", "Ann"], [`sttr-sectors-${key(1).slice(10)}`, "[1,2]"]]));
    expect(await lapStore.migrate()).toBe(10);
    expect([...localStorage.kept.keys()].sort()).toEqual(["sttr-name", `sttr-sectors-${key(1).slice(10)}`]);
    for (let i = 0; i < 10; i++) expect(same((await lapStore.get(key(i))).log, someLap(i))).toBe(true);
  });

  it("loses nothing when the database is full, missing or damaged on the way", async () => {
    const entries = Array.from({ length: 5 }, (_, i) => [key(i), old(i)]);
    vi.stubGlobal("localStorage", fakeLocalStorage(entries));
    idb.room = 20_000; // room for one or two
    await lapStore.migrate();
    for (let i = 0; i < 5; i++) expect(same((await lapStore.get(key(i))).log, someLap(i)), `lap ${i}`).toBe(true);
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("localStorage", fakeLocalStorage(entries));
    forgetDatabase();
    expect(await lapStore.migrate()).toBe(0);
    expect(localStorage.kept.size).toBe(5);
  });

  it("leaves damaged entries alone and keeps the faster of two laps", async () => {
    vi.stubGlobal("localStorage", fakeLocalStorage([[key(1), "{"], [key(2), old(2)]]));
    await lapStore.put(key(2), { lapTicks: 3999, log: someLap(8, 3999) });
    await lapStore.migrate();
    expect(localStorage.getItem(key(1))).toBe("{");
    expect((await lapStore.get(key(2))).lapTicks).toBe(3999);
  });
});

describe("a best lap on the real kernel", () => {
  const bytes = (path) => Uint8Array.from(readFileSync(new URL(path, import.meta.url)));
  it("starts the next visit without driving, and its ghost is where the kernel had the car", async () => {
    const circuit = bytes("../../assets/tracks/club/track.bin"), hash = fnv1a64(circuit);
    const module = new WebAssembly.Module(bytes("../../assets/practice/ar01.wasm"));
    const run = Sim.instantiate.bind(Sim);
    const started = vi.spyOn(Sim, "instantiate").mockImplementation(() => run(module));
    const parsed = parseTrack(circuit.buffer), colliders = buildWorldColliders(circuit);
    const log = await guideLap(await run(module), parsed, { background: true, colliders });
    const first = new PaceBook(key(1), circuit.buffer);
    expect(await first.save(log, hash)).toBe(true);

    started.mockClear();
    const next = new PaceBook(key(1), circuit.buffer);
    await next.restore(hash);
    expect(started).not.toHaveBeenCalled();
    expect(next.bestMs).toBe(first.bestMs);
    expect(next.best.progress).toEqual(first.best.progress);
    expect(next.best.graph).toEqual(first.best.graph);
    expect(next.best.finalHash).toBe(first.best.finalHash);

    const sim = await run(module), path = new GhostPath(next.best.path, next.best.lapTicks), place = { pos: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
    sim.loadTrack(circuit);
    sim.registerColliders(colliders);
    let off = 0, between = 0, turned = 0;
    for (let i = 1; i <= next.best.lapTicks; i++) {
      const at = 8 * (i - 1), t = next.best.ticks;
      sim.step(t.getInt16(at, true), t.getUint16(at + 2, true), t.getUint16(at + 4, true), t.getUint16(at + 6, true));
      const s = sim.state();
      path.at(i, place);
      const d = Math.hypot(...s.pos.map((p, k) => p - place.pos[k]));
      if (i % 8 === 0 || i === next.best.lapTicks) off = Math.max(off, d); else between = Math.max(between, d);
      turned = Math.max(turned, 1 - Math.abs(s.quat.reduce((n, q, k) => n + q * place.quat[k], 0)));
    }
    expect(off).toBe(0); // equal at every stored tick
    expect(between).toBeLessThan(0.02);
    expect(turned).toBeLessThan(1e-4);
  });

  it("keeps a lap with a version 3 setup as the best lap and brings it back with its setup", async () => {
    const circuit = bytes("../../assets/tracks/club/track.bin"), hash = fnv1a64(circuit);
    const module = new WebAssembly.Module(bytes("../../assets/practice/ar01.wasm"));
    const run = Sim.instantiate.bind(Sim);
    const started = vi.spyOn(Sim, "instantiate").mockImplementation(() => run(module));
    const setup = { ...STOCK3, wing: -1, bias: 1, gearing: 1 }; // a version 2 circuit takes no control, so none is set
    const log = await guideLap(await run(module), parseTrack(circuit.buffer), { setup, background: true, colliders: buildWorldColliders(circuit) });
    expect([log[4], log[5]]).toEqual([3, 0]);

    // What the worker does for a stored lap: the reference and the pack in one go.
    const { reference, pack } = await buildTrace({ module, trackBuffer: circuit.buffer, log });
    expect(same(await unpackLog(pack), log)).toBe(true);
    expect(reference.setup).toEqual(setup);

    const first = new PaceBook(key(3), circuit.buffer);
    expect(await first.save(log, hash)).toBe(true);
    started.mockClear();
    const next = new PaceBook(key(3), circuit.buffer);
    await next.restore(hash);
    expect(started).not.toHaveBeenCalled();
    expect(next.best.lapTicks).toBe(first.best.lapTicks);
    expect(next.best.finalHash).toBe(first.best.finalHash);
    expect(next.best.setup).toEqual(setup);
    expect(same((await lapStore.get(key(3))).log, log)).toBe(true);
  });

  it("says once that there is no room, and keeps the lap for this visit", async () => {
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() { throw new Error("QuotaExceededError"); } });
    const ticks = [{ steer: 1, throttle: 2, brake: 0, flags: 0 }], module = {};
    vi.spyOn(Sim, "instantiate").mockImplementation(async () => ({
      module, loadTrack() {}, step: () => 2, state: () => ({ lapProgress: 0 }), lapTimeTicks: () => 1, stateHash: () => 5n,
    }));
    const book = new PaceBook(key(1), track.buffer), said = [];
    book.onStoreFailure = (text) => said.push(text);
    for (let i = 0; i < 3; i++) { book.best = null; expect(await book.save(buildLapLog(track, ticks, 5n, 1), fnv1a64(track))).toBe(false); }
    expect(book.bestMs).toBe(3);
    expect(said).toHaveLength(1);
  });

  it("does not blame the disk for a lap that cannot be driven again", async () => {
    vi.spyOn(Sim, "instantiate").mockImplementation(async () => ({
      module: {}, loadTrack() {}, step: () => 2, state: () => ({ lapProgress: 0 }), lapTimeTicks: () => 1, stateHash: () => 5n,
    }));
    const book = new PaceBook(key(1), track.buffer), said = [], older = { lapTicks: 9000 };
    book.onStoreFailure = (text) => said.push(text);
    book.best = older;
    expect(await book.save(buildLapLog(track, [{ steer: 1, throttle: 2, brake: 0, flags: 0 }], 6n, 1), fnv1a64(track))).toBe(false);
    expect(book.best).toBe(older);
    expect(said).toEqual([]);
  });
});

describe("the outbox", () => {
  const log = someLap(1, 400), circuit = fnv1a64(track).toString(16).padStart(16, "0");
  /** An outbox whose waits are run by hand and whose referee is a list of answers. */
  function box(answers) {
    const sent = [], waits = [], online = [];
    const out = new Outbox({
      sign: async (_, name, proof, { claimMode }) => ({ sig: "s".repeat(88), name, claimMode, sessionToken: proof?.sessionToken }),
      post: async (header, bytes, stage) => {
        sent.push({ header, bytes });
        const a = answers.shift();
        stage?.("received");
        if (a instanceof Error) throw a;
        return a;
      },
      wait: (ms, run) => { const w = { ms, run }; waits.push(w); return w; },
      cancel: (w) => { waits.splice(waits.indexOf(w), 1); },
      events: { addEventListener: (_, f) => online.push(f) },
    });
    return { out, sent, waits, online, next: async () => { await until(() => waits.length); const w = waits.shift(); w.run(); return w.ms; } };
  }
  const until = async (ready) => { while (!ready()) await new Promise((r) => setTimeout(r, 2)); }; // the test itself has a time limit
  const accepted = { type: "result", status: "accepted", rank: 1 }, cut = new Error("connection closed");

  it("tries again after 2, 5, 15 and 60 seconds with the very same signature and session", async () => {
    const b = box([cut, cut, cut, cut, accepted]), heard = [];
    b.out.on("waiting", (e) => heard.push(e.seconds));
    const done = b.out.send({ log, name: "Ann", proof: { sessionToken: "t" } });
    for (let i = 0; i < 4; i++) await b.next();
    expect(await done).toEqual(accepted);
    expect(heard).toEqual([2, 5, 15, 60]);
    expect(b.sent).toHaveLength(5);
    expect(new Set(b.sent.map((s) => s.header)).size).toBe(1);
    expect(b.sent.every((s) => same(s.bytes, log))).toBe(true);
    expect(idb.data.get("outbox").size).toBe(0);
  });

  it.each([cut, { status: "checking" }])("parks a stalled submission with no more timers (%s)", async failure => {
    const b = box([...Array(6).fill(failure), accepted]);
    const done = b.out.send({ log, proof: { sessionToken: "original" } });
    for (let i = 0; i < 5; i++) await b.next();
    expect(await done).toEqual({ status: "deferred", kept: true });
    b.out.hurry();
    expect(b.waits).toHaveLength(0);
    expect(b.sent).toHaveLength(6);
    expect(idb.data.get("outbox").size).toBe(1);
    expect(await b.out.resume(circuit)).toBe(1);
    await until(() => !idb.data.get("outbox").size);
    expect(b.sent[6].header).toEqual(b.sent[0].header);
    expect(same(b.sent[6].bytes, log)).toBe(true);
  });

  it("goes at once when the network returns", async () => {
    const b = box([cut, accepted]), done = b.out.send({ log });
    await until(() => b.waits.length);
    b.online.forEach((f) => f());
    expect(await done).toEqual(accepted);
    expect(b.waits).toHaveLength(0);
  });

  it("waits for a check that is still running and for a busy referee, but takes a refusal as final", async () => {
    const no = { type: "result", status: "rejected", reason: "track_limits" };
    const b = box([{ status: "checking", retryAfterMs: 3000 }, { status: "rejected", reason: "rate_limited" }, no]), done = b.out.send({ log });
    expect(await b.next()).toBe(3000);
    expect(await b.next()).toBe(2000);
    expect(await done).toEqual(no);
    expect(idb.data.get("outbox").size).toBe(0);
  });

  it("is written before the first byte is sent, and goes out at the next visit", async () => {
    let kept = -1;
    const first = box([cut]);
    first.out._post = async () => { kept = idb.data.get("outbox").size; throw cut; };
    void first.out.send({ log, name: "Ann", proof: { sessionToken: "t" } });
    await until(() => first.waits.length);
    expect(kept).toBe(1);

    forgetDatabase();
    const second = box([accepted]), results = [];
    second.out.on("result", (e) => results.push(e));
    expect(await second.out.resume(circuit)).toBe(1);
    await until(() => results.length);
    expect(second.sent[0].header).toMatchObject({ name: "Ann", sessionToken: "t" });
    expect(same(second.sent[0].bytes, log)).toBe(true);
    expect(results[0]).toMatchObject({ result: accepted, lap: { earlier: true } });
    expect(idb.data.get("outbox").size).toBe(0);
  });

  it("keeps a lap with settings changed from the wheel until the next visit", async () => {
    const q = new LapInputs(400);
    for (let i = 0; i < 400; i++) q.push({ steer: i, throttle: 65535, brake: 0, flags: i === 100 ? controlFlag(CONTROL.DIFF_EXIT) : i === 300 ? controlFlag(CONTROL.BRAKE_BALANCE, true) : 0 });
    const worked = buildLapLog(track, q, 77n, 400, { ...STOCK3, deploy: 1 });
    const first = box([cut]);
    void first.out.send({ log: worked });
    await until(() => first.waits.length);
    expect(idb.data.get("outbox").size).toBe(1);
    forgetDatabase();
    const second = box([accepted]), results = [];
    second.out.on("result", (e) => results.push(e));
    expect(await second.out.resume(circuit)).toBe(1);
    await until(() => results.length);
    expect(same(second.sent[0].bytes, worked)).toBe(true);
  });

  it("does not bother the referee with laps of a circuit that has ended", async () => {
    const first = box([cut]);
    void first.out.send({ log });
    await until(() => first.waits.length);
    const second = box([]), over = [];
    second.out.on("over", (e) => over.push(e.lap.track));
    expect(await second.out.resume("f".repeat(16))).toBe(0);
    expect(over).toEqual([circuit]);
    expect(second.sent).toHaveLength(0);
    expect(idb.data.get("outbox").size).toBe(0);
  });

  it("still sends without a database", async () => {
    vi.stubGlobal("indexedDB", undefined);
    forgetDatabase();
    const b = box([cut, accepted]), done = b.out.send({ log });
    await b.next();
    expect(await done).toEqual(accepted);
  });

  it("never sends practice of any kind", async () => {
    const kinds = ["localTools", "archive", "wet", "corner", "guide", "free", "race", "circuitChanged", "limits", "rescue", "tainted"];
    expect(whyUnranked({})).toBe(null);
    for (const kind of kinds) {
      const why = whyUnranked({ [kind]: true }), b = box([accepted]);
      expect(why, kind).toBeTruthy();
      await expect(b.out.send({ log, unranked: why })).rejects.toThrow(why);
      expect(b.sent, kind).toHaveLength(0);
      expect(idb.data.get("outbox")?.size ?? 0, kind).toBe(0);
    }
  });
});

describe("the driver's key", () => {
  it("makes another browser the same driver, as a code and as a file", async () => {
    const { code, file, publicKey, fileName } = await driverKey.export();
    expect(publicKey).toBe(await myPubkeyHex());
    expect(fileName).not.toContain(code);
    for (const text of [code, file, ` ${code.toLowerCase().replaceAll("-", " ")} `, code.replaceAll("0", "O").replaceAll("1", "l")]) {
      vi.stubGlobal("localStorage", fakeLocalStorage([["sttr-ed25519-seed", "ab".repeat(32)]]));
      expect(await driverKey.import(text)).toEqual({ publicKey, changed: true });
      expect(await myPubkeyHex()).toBe(publicKey);
    }
  });

  it("keeps the old key and can go back to it", async () => {
    const mine = await myPubkeyHex(), { code } = await driverKey.export();
    vi.stubGlobal("localStorage", fakeLocalStorage([["sttr-ed25519-seed", "cd".repeat(32)]]));
    const other = await myPubkeyHex();
    await driverKey.import(code);
    expect(await myPubkeyHex()).toBe(mine);
    expect(driverKey.hasPrevious).toBe(true);
    expect((await driverKey.usePrevious()).publicKey).toBe(other);
    expect((await driverKey.usePrevious()).publicKey).toBe(mine);
  });

  it("catches typing errors and changes nothing then", async () => {
    const mine = await myPubkeyHex(), { code } = await driverKey.export();
    const wrong = code.slice(0, -1) + (code.at(-1) === "2" ? "4" : "2");
    const swapped = code.slice(0, 8) + code[9] + code[8] + code.slice(10);
    for (const text of ["", "hello", "{}", "{", code.slice(0, 30), code + "AAAA", wrong, ...(code[8] !== code[9] ? [swapped] : [])]) {
      await expect(driverKey.import(text), text).rejects.toThrow(/key/);
    }
    expect(await myPubkeyHex()).toBe(mine);
  });
});
