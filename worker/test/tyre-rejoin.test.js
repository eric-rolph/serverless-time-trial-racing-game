import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { TestDriver } from "../../tools/car_table.mjs";
import { FLAG, Sim } from "../public/js/sim.js";
import { rolloverWait } from "../public/js/incidents.js";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
// Run the real app routing without constructing a WebGL scene. Override only
// the triggering pose. The whole stint and the rejoin use the shipped kernel.
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const recovery = app.match(/function recoverRaceCar\(\) \{[^]*?\n\}/)[0];
function controls(sim, { fall = false, helped = false, abandoned = false, ticks = 0 } = {}) {
  const state = sim.state();
  const curr = { ...state, speed: 0, pos: [0, fall ? -30 : 1, 0], quat: [1, 0, 0, 0] };
  const ctx = {
    sim, curr, rolloverTicks: ticks, rolloverWait, fellOffY: -25, rescueHoldsCar: () => helped,
    playerCarAbandoned: () => abandoned, endPlayerWreck: vi.fn(), setStatus: vi.fn(),
    roadSample: { reset: vi.fn() }, wheelContact: { reset: vi.fn() }, audioRotors: { reset: vi.fn() },
    _feelShock: {}, track: { S: 1, center: [[1, 0, 3]], tangent: [[0, 0, 1]] },
    runCar: { wing: 2, bias: -1, gearing: 1 }, gridState: s => s.state(),
  };
  const check = new Function(...Object.keys(ctx), `"use strict";
    let prev, lastOffTrack, prevSubGear, lastKerbDelta, lastRackNm, _lastSubBumpstop;
    ${recovery}
    return () => { recoverRaceCar(); return { prev, curr, rolloverTicks }; };
  `)(...Object.values(ctx));
  return { ...ctx, check };
}

const history = sim => ({
  charge: sim.energy(), harvest: sim.harvested(),
  wheels: [0, 1, 2, 3].map(i => ({
    wear: sim.tireWear(i), flat: sim.tireFlat(i), tread: sim.tireTemp(i), core: sim.tireCore(i), disc: sim.brakeTemp(i),
  })),
});

describe("AI race recovery", () => {
  it.each(["fall", "marshal lift"])("retains the stint on a %s", async reason => {
    const driver = await TestDriver.create(kernel, { compound: 0 });
    const { sim } = driver;
    sim.setWear(2);
    expect(driver.reach(28)).toBe(true);
    for (let i = 0; i < 400; i++) driver.step(0, .8, 0, FLAG.BOOST);
    for (let i = 0; i < 220; i++) driver.step(.16, 0, 1);
    for (let i = 0; i < 200; i++) driver.step(0, .8, 0, FLAG.BOOST);
    const { tick, lapProgress } = driver.s;
    const before = history(sim);
    expect(new Set(before.wheels.map(w => w.wear)).size).toBe(4);
    expect(before.wheels.some(w => w.flat > 0)).toBe(true);
    expect(before.charge).toBeLessThan(1);
    expect(before.harvest).toBeGreaterThan(0);

    const fall = reason === "fall";
    const ui = controls(sim, { fall, helped: true, ticks: fall ? 0 : 5999 });
    if (!fall) {
      expect(ui.check().rolloverTicks).toBe(6000);
      expect(ui.endPlayerWreck).not.toHaveBeenCalled();
    }
    const { prev, curr, rolloverTicks } = ui.check();
    expect(ui.endPlayerWreck).toHaveBeenCalledOnce();
    expect(ui.setStatus).toHaveBeenCalledWith(fall ? "You are back on the track" : "The marshals have you back on your wheels", "warn");
    expect(ui.audioRotors.reset).toHaveBeenCalledOnce();
    expect(ui.roadSample.reset).toHaveBeenCalledOnce();
    expect(rolloverTicks).toBe(0);
    expect(prev).toBe(curr);
    expect(curr).toMatchObject({ tick, speed: 0, linVel: [0, 0, 0], angVel: [0, 0, 0] });
    expect(Math.abs(curr.lapProgress - lapProgress)).toBeLessThan(.001);
    expect(history(sim)).toEqual(before);
    for (const [i, w] of curr.wheels.entries()) {
      expect(Math.hypot(...w.pos.map((v, axis) => v - curr.pos[axis]))).toBeLessThan(2);
      expect(sim.wheelContact(i) + sim.tireLoad(i) + Math.abs(sim.wheelOmega(i))).toBe(0);
    }
    expect(() => sim.setSetup(ui.runCar)).toThrow(/grid/);
    sim.pitRepair();
    for (const tyre of history(sim).wheels) expect(tyre).toEqual({ wear: 0, flat: 0, tread: 85, core: 82, disc: 250 });
    sim.reset();
    expect(sim.state().tick).toBe(0);
    expect(sim.energy()).toBe(1);
    expect(sim.harvested()).toBe(0);
  });

  it("does not move an abandoned car, or report a failed recovery as a success", () => {
    const sim = new Sim({ sim_rejoin: vi.fn(() => 0) });
    sim.state = () => ({});
    const left = controls(sim, { abandoned: true, ticks: 800 });
    left.check();
    expect(sim.e.sim_rejoin).not.toHaveBeenCalled();
    const refused = controls(sim, { ticks: 800 });
    refused.check();
    expect(sim.e.sim_rejoin).toHaveBeenCalledOnce();
    expect(refused.setStatus).not.toHaveBeenCalled();
    expect(refused.endPlayerWreck).not.toHaveBeenCalled();
  });

  it("uses the old grid operation only for a historical module lacking rejoin", () => {
    const sim = new Sim({ sim_set_grid_pose: vi.fn(), sim_set_setup: vi.fn(() => 1) });
    sim.state = () => ({ lapProgress: .4 });
    const ui = controls(sim, { ticks: 800 });
    ui.check();
    expect(sim.e.sim_set_grid_pose).toHaveBeenCalledWith(1, .86, 3, 0);
    expect(sim.e.sim_set_setup).toHaveBeenCalledWith(2, -1, 1);
    expect(ui.setStatus).toHaveBeenCalledWith("Back on your wheels", "warn");
  });
});
