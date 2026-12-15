import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("distance-matched pace", () => {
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
    badFlags[26] = 8;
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
