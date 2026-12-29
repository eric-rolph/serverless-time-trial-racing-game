import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lapStore } from "../public/js/lap-store.js";
import { buildLapLog } from "../public/js/lap.js";
import { PaceBook, deltaSeconds, referenceAt } from "../public/js/pace.js";
import { Sim, STATUS } from "../public/js/sim.js";
import { fnv1a64 } from "../public/js/track.js";

const track = Uint8Array.of(1, 2, 3);
const hash = fnv1a64(track);
const stateHash = 0xabcd1234fedcba98n;
const inputs = [
  { steer: -235, throttle: 65535, brake: 0, flags: 2 },
  { steer: 202, throttle: 32768, brake: 0, flags: 0 },
  { steer: 123, throttle: 0, brake: 65535, flags: 4 },
  { steer: -300, throttle: 20000, brake: 0, flags: 0 },
];
const lap = buildLapLog(track, inputs, stateHash, inputs.length);
const book = () => new PaceBook("best", track);

// Keep the browser's actual quantized log format and substitute only the
// WASM driver, so the tests also run in checkouts without staged binaries.
function simulation(progress, fault = 0) {
  let n = 0;
  return {
    loadTrack() {},
    step: vi.fn(() => {
      n++;
      if (n === 2 && fault) return fault;
      return n === progress.length ? STATUS.LAP_COMPLETE : STATUS.RUNNING;
    }),
    state: () => ({ lapProgress: progress[n - 1] }),
    lapTimeTicks: () => n,
    stateHash: () => stateHash,
  };
}

beforeEach(() => {
  const storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
  });
  vi.spyOn(Sim, "instantiate").mockImplementation(async () => simulation([0.25, 0.5, 0.75, 0]));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a full browser storage", () => {
  it("gives up laps of other circuits, those of other builds first, and keeps everything else", async () => {
    const kept = new Map([["sttr-settings", "x"], ["sttr-best-aaa-sim2-w1", "lap"], ["sttr-sectors-aaa-sim2-w1", "s"], ["sttr-best-bbb-sim1", "lap"], ["sttr-sectors-bbb-sim1", "s"]]);
    let room = 2; // laps that fit
    vi.stubGlobal("localStorage", {
      get length() { return kept.size; },
      key: (i) => [...kept.keys()][i] ?? null,
      getItem: (k) => kept.get(k) ?? null,
      removeItem: (k) => kept.delete(k),
      setItem: (k, v) => {
        if ([...kept.keys()].filter((x) => x.startsWith("sttr-best-") && x !== k).length >= room) throw new Error("QuotaExceededError");
        kept.set(k, v);
      },
    });
    expect(await new PaceBook("sttr-best-ccc-sim2-w1", track).save(lap, hash)).toBe(true);
    expect([...kept.keys()].sort()).toEqual(["sttr-best-aaa-sim2-w1", "sttr-best-ccc-sim2-w1", "sttr-sectors-aaa-sim2-w1", "sttr-settings"]);
    room = 1;
    expect(await new PaceBook("sttr-best-ddd-sim2-w1", track).save(lap, hash)).toBe(true);
    expect([...kept.keys()].sort()).toEqual(["sttr-best-ddd-sim2-w1", "sttr-settings"]);
  });

  /** Storage that holds `room` characters. */
  const storage = (room, entries) => {
    const kept = new Map(entries), used = () => [...kept].reduce((n, [k, v]) => n + k.length + v.length, 0);
    vi.stubGlobal("localStorage", {
      get length() { return kept.size; },
      key: (i) => [...kept.keys()].sort()[i] ?? null,
      getItem: (k) => kept.get(k) ?? null,
      removeItem: (k) => kept.delete(k),
      setItem: (k, v) => {
        const was = kept.get(k);
        kept.set(k, v);
        if (used() <= room) return;
        if (was === undefined) kept.delete(k); else kept.set(k, was);
        throw new Error("QuotaExceededError");
      },
    });
    return kept;
  };

  it("keeps the dry lap of this circuit when an outdated one can go, and the other way round", async () => {
    for (const [own, other] of [["", "-wet"], ["-wet", ""]]) {
      const kept = storage(300, [["sttr-best-0123-new-w2" + other, "x".repeat(70)], ["sttr-best-ffff-old-w1", "x".repeat(70)], ["sttr-best-eeee-new-w2", "x".repeat(70)]]);
      expect(await new PaceBook("sttr-best-0123-new-w2" + own, track).save(lap, hash)).toBe(true);
      expect([...kept.keys()]).toContain("sttr-best-0123-new-w2" + other);
      expect([...kept.keys()]).not.toContain("sttr-best-ffff-old-w1");
    }
  });

  it("gives nothing up for a lap that does not fit anyway", async () => {
    const before = [["sttr-big", "x".repeat(200)], ["sttr-best-a-old", "a"], ["sttr-best-b-new", "b"], ["sttr-sectors-b-new", "s"]];
    const kept = storage(290, before);
    expect(await new PaceBook("sttr-best-c-new", track).save(lap, hash)).toBe(false);
    expect([...kept].sort()).toEqual([...before].sort());
  });

  it("says so when nothing is left to give up", async () => {
    vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } });
    const b = new PaceBook("sttr-best-ccc-sim2-w1", track);
    expect(await b.save(lap, hash)).toBe(false);
    expect(b.best).not.toBe(null); // the lap still counts for this visit
  });
});

describe("distance-matched pace", () => {
  it("samples the engaged gear at each first passage, including the flag", async () => {
    const scratch = simulation([0.5, 0.25, 0.75, 0]);
    scratch.gear = () => [0, 4, 6, 3, 2][scratch.step.mock.calls.length];
    Sim.instantiate.mockResolvedValueOnce(scratch);
    const { graph } = await book().replay(lap.buffer, hash);
    expect([0, 1, 320, 321, 480, 481, 640].map(i => graph.gear[i])).toEqual([0, 4, 4, 3, 3, 2, 2]);
  });

  it("refreshes only the graph of an older save, then restores without stepping", async () => {
    const p = book(), scratch = simulation([0.25, 0.50, 0.75, 0]);
    scratch.gear = () => 3;
    Sim.instantiate.mockResolvedValueOnce(scratch);
    const first = await p.replay(lap, hash);
    const old = { v: 2, progress: first.progress, finalHash: first.finalHash,
      graph: { ...first.graph, gear: new Uint8Array(641) }, path: first.path };
    const stored = { log: lap, trace: old };
    vi.spyOn(lapStore, "get").mockResolvedValue(stored);
    const save = vi.spyOn(lapStore, "addTrace").mockImplementation(async (key, ticks, trace) => { stored.trace = trace; });
    const next = simulation([0.25, 0.50, 0.75, 0]);
    next.gear = () => 3;
    Sim.instantiate.mockResolvedValueOnce(next);
    await p.restore(hash);
    expect(save).toHaveBeenCalledTimes(1);
    expect(p.best.graph.gear[320]).toBe(3);
    expect(stored.log).toBe(lap);
    const calls = Sim.instantiate.mock.calls.length;
    const fresh = book();
    await fresh.restore(hash);
    expect(fresh.best.graph.gear).toEqual(p.best.graph.gear);
    expect(Sim.instantiate).toHaveBeenCalledTimes(calls);
  });

  it("replays the unmodified quantized inputs, including signed steer, shift flags and view offsets", async () => {
    const scratch = simulation([0.25, 0.5, 0.75, 0]);
    Sim.instantiate.mockResolvedValueOnce(scratch);
    const packet = new Uint8Array(lap.length + 8);
    packet.set(lap, 3);
    const g = await book().replay(packet.subarray(3, 3 + lap.length), hash);
    expect(scratch.step.mock.calls).toEqual(inputs.map((q) => [q.steer, q.throttle, q.brake, q.flags]));
    expect([...g.progress]).toEqual([0.25, 0.5, 0.75, 1]);
    expect(referenceAt(g, 0)).toEqual({ tick: 0, throttle: 1, brake: 0 });
    expect(referenceAt(g, 0.5)).toEqual({ tick: 2, throttle: 32768 / 65535, brake: 0 });
    expect(referenceAt(g, 0.625)).toEqual({ tick: 2.5, throttle: 0, brake: 1 });
    expect(referenceAt(g, 1).tick).toBe(4);
    expect(deltaSeconds(g, 0.75, 3)).toBe(0);
    expect(deltaSeconds(g, 0.25, 4)).toBe(3 / 400); // driver reversed
    expect(deltaSeconds(g, 0.625, 2)).toBe(-0.5 / 400);
  });

  it("uses first passage when the reference briefly loses ground", async () => {
    Sim.instantiate.mockResolvedValueOnce(simulation([0.25, 0.5, 0.4, 0]));
    const g = await book().replay(lap.buffer, hash);
    expect(referenceAt(g, 0.5).tick).toBe(2);
    expect(referenceAt(g, 0.75).tick).toBe(3.5);
  });

  it("does not show phantom losses when matching a repeated distance sample", async () => {
    Sim.instantiate.mockResolvedValueOnce(simulation([0.25, 0.5, 0.5, 0]));
    const g = await book().replay(lap, hash);
    expect(deltaSeconds(g, 0.5, 2)).toBe(0);
    expect(deltaSeconds(g, 0.5, 3)).toBe(0);
    expect(deltaSeconds(g, 0.5, 4)).toBe(1 / 400);
  });
});

describe("local personal best", () => {
  it("restores a valid clean lap and keeps it when the next lap is slower", async () => {
    expect(await book().save(lap, hash)).toBe(true);
    const previous = localStorage.getItem("best");
    const p = book();
    await p.restore(hash);
    expect(p.bestMs).toBe(10);
    expect(p.best.ticks.getInt16(0, true)).toBe(-235);
    const slower = buildLapLog(track, [...inputs, inputs[0]], stateHash, 5);
    Sim.instantiate.mockResolvedValueOnce(simulation([0.2, 0.4, 0.6, 0.8, 0]));
    expect(await p.save(slower, hash)).toBe(false);
    expect(localStorage.getItem("best")).toBe(previous);
    expect(p.bestMs).toBe(10);
  });

  it("does not write over a faster lap that a second tab has stored since", async () => {
    const slowTab = book(), fastTab = book();
    await slowTab.restore(hash);
    expect(await fastTab.save(lap, hash)).toBe(true);
    const stored = localStorage.getItem("best"), slower = buildLapLog(track, [...inputs, inputs[0]], stateHash, 5);
    Sim.instantiate.mockResolvedValueOnce(simulation([0.2, 0.4, 0.6, 0.8, 0]));
    expect(await slowTab.save(slower, hash)).toBe(false);
    expect(localStorage.getItem("best")).toBe(stored);
    expect(slowTab.bestMs).toBe(10);
  });

  it("rebuilds legacy references from inputs instead of trusting cached progress", async () => {
    const ticksB64 = btoa(String.fromCharCode(...lap.subarray(20, 52)));
    localStorage.setItem("best", JSON.stringify({ lapTicks: 4, ticksB64, progressB64: "invalid" }));
    const p = book();
    await p.restore(hash);
    expect([...p.best.progress]).toEqual([0.25, 0.5, 0.75, 1]);
  });

  it("survives malformed data and keeps a session ghost if quota is exhausted", async () => {
    const p = book();
    for (const invalid of ["{", '{"lapTicks":-9}', '{"lapTicks":4,"ticksB64":"AA=="}']) {
      localStorage.setItem("best", invalid);
      await p.restore(hash);
      expect(p.bestMs).toBeNull();
    }
    localStorage.setItem = () => { throw new Error("Quota exceeded"); };
    expect(await p.save(lap, hash)).toBe(false);
    expect(p.bestMs).toBe(10);
  });

  it("rejects corrupt, foreign, partial and state-mismatched logs", async () => {
    const p = book();
    await expect(p.replay(lap, hash + 1n)).rejects.toThrow(/circuit/);
    await expect(p.replay(lap.slice(0, -1), hash)).rejects.toThrow(/complete/);
    const mismatched = buildLapLog(track, inputs, stateHash + 1n, inputs.length);
    expect(await p.save(mismatched, hash)).toBe(false);
    expect(await p.save(buildLapLog(track, inputs, stateHash, 3), hash)).toBe(false);
    const badFlags = lap.slice();
    badFlags[26] = 0x20;
    expect(await p.save(badFlags, hash)).toBe(false);
    expect(p.best).toBeNull();
  });

  it.each([STATUS.ERROR, STATUS.LAP_INVALID, STATUS.LAP_COMPLETE])(
    "never replaces the PB on an error, invalid lap or early finish (%i)", async (fault) => {
      const p = book();
      Sim.instantiate.mockResolvedValueOnce(simulation([0.25, 0.5, 0.75, 0], fault));
      expect(await p.save(lap, hash)).toBe(false);
      expect(p.best).toBeNull();
      expect(localStorage.getItem("best")).toBeNull();
    },
  );
});
