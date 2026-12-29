import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { TestDriver, flatOval } from "../../tools/car_table.mjs";
import { FLAG, Sim } from "../public/js/sim.js";
import { rolloverWait } from "../public/js/incidents.js";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
// Run the real app routing without constructing a WebGL scene. Override only
// the triggering pose. The whole stint and the rejoin use the shipped kernel.
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const recovery = app.match(/function recoverRaceCar\(\) \{[^]*?\n\}/)[0];
function controls(sim, { fall = false, helped = false, abandoned = false, ticks = 0, race, obstacles } = {}) {
  const state = sim.state();
  const curr = { ...state, speed: 0, pos: state.pos ? [...state.pos] : [1, 1, 3], quat: [1, 0, 0, 0] };
  if (fall) curr.pos[1] = -30;
  const ctx = {
    aiRace: race ?? { playerHintIdx: 0, rejoinClear: () => true }, rescue: { obstacles },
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
    controls(sim, { abandoned: true, fall: true }).check();
    expect(sim.e.sim_rejoin).not.toHaveBeenCalled();
    const refused = controls(sim, { ticks: 800 });
    refused.check();
    expect(sim.e.sim_rejoin).toHaveBeenCalledOnce();
    expect(refused.setStatus).not.toHaveBeenCalled();
    expect(refused.endPlayerWreck).not.toHaveBeenCalled();
  });

  it("holds both edges for traffic then lifts beside a passing car without crossing the line", async () => {
    const bytes = flatOval(500, 80, 12);
    const sim = await Sim.instantiate(kernel);
    sim.loadTrack(bytes);
    const track = parseTrack(bytes.buffer);
    const settings = { laps: 3, gridSize: 3, skillMode: "club", level: 45, seed: 3, failures: false };
    const race = new AIRaceManager(track);
    race.setupRace(buildLocalFallbackGrid(settings), settings);
    race.goGreen();
    const L = race.geom.totalLen;
    // Last tenth of a metre with the lap armed. A nearest-sample snap to
    // sample zero used to award a stationary car the lap on the next tick.
    sim.setGridPose(1, .86, -250.1, 0);
    sim.step(0, 0, 65535, 0);
    Object.assign(race, { playerHintIdx: 0, playerPrevProgress: 1 - .1 / L,
      playerPassedHalf: true, playerTotalDist: L - .1, raceElapsedMs: 45000, playerLapStartMs: 0 });
    const [near, far] = [false, true].map(b => [...sim.rejoinPose(b)]);
    expect(near[0]).toBeCloseTo(4.4);
    expect(near[2]).toBeCloseTo(-250.1, 3);
    expect(far[0]).toBeCloseTo(-4.4);
    const c = race.cars[0];
    c.pos[0] = near[0]; c.pos[1] = 0; c.pos[2] = near[2] - 4;
    c.vel[2] = 40;
    Object.assign(c, { s: L - 4.1, lat: near[0], v: 40, yaw: 0 });
    const truck = { active: true, x: far[0], z: far[2], y: 0, yaw: 0, halfL: 3, halfW: 1.2 };
    const ui = controls(sim, { race, obstacles: [truck], ticks: 800 });
    const before = sim.state();
    ui.check();
    expect(sim.state()).toEqual(before);
    expect(ui.endPlayerWreck).not.toHaveBeenCalled();
    // Crossing from the side and a curved approach from across lap zero.
    expect(race.rejoinClear(far, [{ ...truck, x: far[0] - 9, vx: 8 }])).toBe(false);
    expect(race.rejoinClear(far, [{ ...truck, x: far[0] - 9, vx: -8 }])).toBe(true);
    c.pos[0] = 18; c.pos[2] = near[2] - 40;
    c.s = L - 40;
    expect(race.rejoinClear(near)).toBe(false);
    // On its last lap the safety car can move several metres laterally
    // towards the pit entrance while accelerating through the approach.
    for (const side of [1, -1]) {
      Object.assign(race.sc, { on: true, phase: "last", shown: 1, v: 18, s: L - 24, lat: side * .9 });
      expect(race.rejoinClear(far)).toBe(false);
      race.sc.s = L - 35;
      expect(race.rejoinClear(far)).toBe(false);
      race.sc.phase = "gone";
      expect(race.rejoinClear(far)).toBe(true);
    }
    race.sc.on = false;
    // Far side now clear. The same crew returns the car without waiting
    // for the near lane to clear. The next tick must neither hit nor finish.
    truck.active = false;
    const { curr } = ui.check();
    expect(curr.pos).toEqual(far.slice(0, 3));
    expect(curr.tick).toBe(before.tick);
    expect(curr.checkpoints).toBe(before.checkpoints);
    expect(ui.endPlayerWreck).toHaveBeenCalledOnce();
    sim.step(0, 0, 65535, 0);
    race.stepPhysics(1 / 400, sim, sim.state());
    expect(race.playerPassedHalf).toBe(true);
    expect(race.playerLap).toBe(1);
    expect(race.playerPrevProgress).toBeGreaterThan(.99);
    expect(race.totalContacts).toBe(0);
    expect(race.raceElapsedMs).toBe(45002.5);
  });

  it.each([-.05, .05])("respects the signed station of a real fall at %s grade", async grade => {
    const bytes = flatOval(500, 80, 12);
    const dv = new DataView(bytes.buffer);
    const n = dv.getUint32(16, true);
    // Rotate the local centreline, up and tangent about X at the line.
    const cos = 1 / Math.hypot(1, grade), sin = grade * cos;
    for (let i = 0; i < n; i++) {
      const at = 28 + 40 * i, z = dv.getFloat32(at + 8, true) + 250;
      if (Math.abs(z) > 40) continue;
      const tz = dv.getFloat32(at + 32, true);
      dv.setFloat32(at + 4, sin * z, true);
      dv.setFloat32(at + 8, cos * z - 250, true);
      dv.setFloat32(at + 16, cos, true);
      dv.setFloat32(at + 20, -sin, true);
      dv.setFloat32(at + 28, sin * tz, true);
      dv.setFloat32(at + 32, cos * tz, true);
    }
    const sim = await Sim.instantiate(kernel);
    sim.loadTrack(bytes);
    for (const distance of [-.1, .1]) {
      sim.setGridPose(1, -30, -250 + distance, 0);
      sim.step(0, 0, 65535, 0);
      const start = structuredClone(sim.state());
      expect(start.pos[1]).toBeLessThan(-25);
      for (const edge of [false, true]) expect(sim.rejoinPose(edge)[2]).toBeCloseTo(-250 + distance, 3);
      expect(sim.rejoin(false)).toBe(true);
      sim.step(0, 0, 65535, 0);
      const landed = sim.state();
      expect(landed.pos[2]).toBeCloseTo(-250 + distance, 3);
      expect(landed.tick).toBe(start.tick + 1);
      expect(landed.checkpoints).toBe(start.checkpoints);
    }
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
