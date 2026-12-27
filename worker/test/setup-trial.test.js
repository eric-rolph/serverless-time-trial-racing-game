import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flatOval } from "../../tools/car_table.mjs";
import { Sim, FLAG } from "../public/js/sim.js";
import { STOCK } from "../public/js/car-setup.js";
import { TelemetryHUD } from "../public/js/telemetry.js";
import { applyTestBalance, balanceName, keepTest, loadTestCar, recordTestLap, testSetup, testSuffix } from "../public/js/setup-trial.js";

const bytes = path => readFileSync(new URL(path, import.meta.url));
const ordinary = new WebAssembly.Module(bytes("../../assets/practice/ar01.wasm"));
const balance = bytes("../public/setup-test/balance.wasm");
const extra = new WebAssembly.Module(balance);
const oval = flatOval();
const custom = { wing: 2, bias: -1, gearing: 1 };
const stock = testSetup(custom, 0, 0);

afterEach(() => vi.unstubAllGlobals());

describe("an isolated test drive", () => {
  it("uses only explicit whole detents and never adds a field to the saved setup", () => {
    const source = { ...custom, spare: 1 };
    const choice = testSetup(source, -1, 1);
    expect(choice.car).toEqual(custom);
    source.bias = 2;
    expect(choice.car.bias).toBe(-1);
    expect(Object.isFrozen(choice.car)).toBe(true);
    expect(balanceName(choice)).toBe("32/22 bars · 32% coast");
    expect(balanceName(stock)).toBe("36/18 bars · 22% coast");
    expect(testSuffix(choice, true)).toBe("-wet-w2-b-1-g1-test-32-22-coast32");
    expect(testSuffix(stock, false)).toBe("-dry-w2-b-1-g1-test-36-18-coast22");
    expect(balanceName(testSetup(STOCK, 1, -1))).toBe("40/14 bars · 12% coast");
    expect(() => testSetup({ ...custom, wing: 4 }, 0, 0)).toThrow();
    for (const value of [-2, 2, 0.1, NaN, undefined, true, "1"]) {
      expect(() => testSetup(custom, value, 0)).toThrow();
      expect(() => testSetup(custom, 0, value)).toThrow();
    }
  });

  it("keeps comparisons between clean runs of the same setup in memory", () => {
    const trial = { best: null, sectors: [], minis: [] };
    const minis = new Uint32Array([310, 111, 110, 202]);
    recordTestLap(trial, 44000, [1200, 3100], minis);
    minis.set([320, 101, 112, 211]);
    recordTestLap(trial, 45000, [1100, 3400], minis);
    expect(trial).toEqual({ best: 44000, sectors: [1100, 3100], minis: [310, 101, 110, 202] });
  });

  it("keeps the completed telemetry through a normal reset and clears it for a new test", () => {
    const hud = new TelemetryHUD();
    const state = { speed: 21, linVel: [0, 0, 21], quat: [0, 0, 0, 1], lapProgress: .1,
      wheels: Array.from({ length: 4 }, () => ({ pos: [0, 0, 0], slipRatio: 0, compression: .04, slipAngle: 0 })) };
    const sim = { rpm: () => 5600, gear: () => 3, tireTemp: () => 82, ffbTorque: () => 3.2 };
    hud.resetLap(state);
    hud.record(state, 20, { steer: 0, throttle: 0, brake: 0 }, sim, null, true);
    hud.finishLap();
    hud.resetLap(state);
    expect(hud.lastCompletedRows).toHaveLength(1);
    hud.resetLap(state, true);
    expect(hud.completedRowCount).toBe(0);
    expect(hud.lastCompletedRows).toHaveLength(0);
    expect(hud.lapRowCount).toBe(0);
  });

  it("needs its own current owner for a restart and stops on any incompatible transition", () => {
    const owner = { setup: stock };
    expect(keepTest(owner, owner, {})).toBe(true);
    for (const key of ["grid", "race", "drill", "online", "qualifying"]) {
      expect(keepTest(owner, owner, { [key]: true })).toBe(false);
    }
    expect(keepTest(null, null, {})).toBe(false);
    expect(keepTest(owner, null, {})).toBe(false);
    expect(keepTest(owner, { setup: stock }, {})).toBe(false);
  });

  it("does not retain a failed download or change the normal module after a late cancel", async () => {
    const initial = Sim.module, build = Sim.build;
    const request = vi.fn().mockImplementationOnce(async () => new Response(bytes("../../assets/practice/ar01.wasm")))
      .mockImplementation(async () => new Response(balance));
    vi.stubGlobal("fetch", request);
    await expect(loadTestCar(oval, false, [], () => true)).rejects.toThrow(/incompatible/);
    expect(await loadTestCar(oval, false, [], () => false)).toBeNull();
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    expect(await loadTestCar(oval, false, [], current)).toBeNull();
    const a = await loadTestCar(oval, false, [], () => true);
    const b = await loadTestCar(oval, true, [], () => true);
    expect(a.e.memory).not.toBe(b.e.memory);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([url]) => url === "/setup-test/balance.wasm")).toBe(true);
    expect(Sim.module).toBe(initial);
    expect(Sim.build).toBe(build);
    const blocked = vi.spyOn(Sim.prototype, "registerColliders").mockReturnValueOnce(-1);
    try {
      await expect(loadTestCar(oval, false, [{}], () => true)).rejects.toThrow(/barriers/);
    } finally {
      blocked.mockRestore();
    }
  });

  it("rejects an absent or bad selector, an unloaded car, and changes after the first tick", async () => {
    const base = await Sim.instantiate(ordinary);
    expect(base.e.sim_set_practice_balance).toBeUndefined();
    expect(() => applyTestBalance(base, stock)).toThrow();
    const a = await Sim.instantiate(extra);
    expect(() => applyTestBalance(a, stock)).toThrow();
    a.loadTrack(oval);
    const choice = testSetup(STOCK, 1, -1);
    applyTestBalance(a, choice);
    expect(a.e.sim_set_practice_balance(-2, 1)).toBe(0);
    expect(a.e.sim_set_practice_balance(0, 2)).toBe(0);
    a.step(0, 65535, 0, 0);
    expect(() => applyTestBalance(a, stock)).toThrow();
  });

  it("matches the original at neutral, varies on turn-in and lift, and resets cleanly", async () => {
    const [base, test] = await Promise.all([Sim.instantiate(ordinary), Sim.instantiate(extra)]);
    for (const car of [base, test]) car.loadTrack(oval);
    const drive = (car, choice) => {
      car.reset();
      car.setSetup(custom);
      if (choice) applyTestBalance(car, choice);
      for (let i = 0; i < 1550; i++) {
        const steer = Math.min(1900, Math.max(0, i - 990) * 18);
        car.step(steer, i < 1300 ? 65535 : 0, 0, i === 750 ? FLAG.SHIFT_UP : 0);
      }
      return car.stateHash();
    };
    const expected = drive(base);
    expect(drive(test, stock)).toBe(expected);
    const hashes = new Set();
    for (const roll of [-1, 0, 1]) for (const coast of [-1, 0, 1]) {
      hashes.add(drive(test, testSetup(custom, roll, coast)));
    }
    expect(hashes.size).toBe(9);
    expect(drive(test)).toBe(expected);
    expect(base.stateHash()).toBe(expected);
  }, 30_000);
});
