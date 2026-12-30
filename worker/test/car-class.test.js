import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TestDriver, flatOval, standingStart, stopFrom } from "../../tools/car_table.mjs";
import { computeCircuitDrsZones } from "../public/js/ai-race.js";
import * as data from "../public/js/car-data.js";
import { autoDeploy, guideLap, speedPlan } from "../public/js/guide-lap.js";
import { FLAG, LapWatch, STATUS, Sim, TICK_RATE } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";
import { parseLapLog } from "../src/protocol";
import { replayLap } from "../src/replay";

const bytesOf = path => Uint8Array.from(readFileSync(new URL("../../" + path, import.meta.url)));
const kernel = bytesOf("assets/practice/ar01.wasm");
const module = new WebAssembly.Module(kernel);
const circuit = name => parseTrack(bytesOf(`assets/tracks/${name}/track.bin`).buffer);
const within = (value, wanted, share) => expect(Math.abs(value / wanted - 1), `${value} against ${wanted}`).toBeLessThan(share);

describe("kernel and car data", () => {
  it("ships one kernel in every place, and the table was measured in it", () => {
    // Only the practice copy is in Git. The others are there after a build of the kernel or of the Worker.
    const copies = ["physics/out/sim.wasm", "worker/assets/sim.wasm", "worker/assets/sim_wasm.bin"].filter(path => existsSync(new URL("../../" + path, import.meta.url)));
    const hashes = ["assets/practice/ar01.wasm", ...copies]
      .map(path => createHash("sha256").update(bytesOf(path)).digest("hex"));
    expect(new Set(hashes)).toEqual(new Set([data.KERNEL]));
  });

  it("describes the car the kernel drives", async () => {
    const run = await standingStart(module);
    within(run.times[100] / TICK_RATE, data.CAR.zeroTo100, .02);
    within(run.times[200] / TICK_RATE, data.CAR.zeroTo200, .02);
    within(run.topSpeed, data.CAR.topSpeed, .02);
    // Following the table from 60 to 240 km/h takes as long as driving it.
    let time = 0;
    for (let v = 60 / 3.6; v < 240 / 3.6; v += .1) time += .1 / data.accelAt(v + .05);
    const driver = await TestDriver.create(module);
    let from = 0, to = 0;
    while (!to) {
      const kmh = driver.step(0, 1, 0).speed * 3.6;
      if (!from && kmh >= 60) from = driver.ticks;
      if (kmh >= 240) to = driver.ticks;
    }
    within(time, (to - from) / TICK_RATE, .04);
    within((await stopFrom(module, 200 / 3.6)).metres, data.CAR.stop200, .02);
  });

  it("is a light, quick car that stops and corners hard", () => {
    expect(data.CAR.massKg).toBe(800);
    expect(data.CAR.gears).toHaveLength(8);
    expect(data.HYBRID).toMatchObject({ capacityJ: 4e6, powerW: 350e3 });
    expect(data.CAR.zeroTo200).toBeGreaterThan(6); // engine only
    expect(data.CAR.zeroTo200).toBeLessThan(6.6);
    expect(data.CAR.stop200).toBeLessThan(90);
    expect(data.lateralAt(250 / 3.6)).toBeGreaterThan(4 * 9.81);
    for (const wet of [false, true]) {
      for (let v = 5; v < 80; v += 5) {
        expect(data.steeringAt(v + 5, wet)).toBeLessThanOrEqual(data.steeringAt(v, wet));
        expect(data.lateralAt(v, true)).toBeLessThan(data.lateralAt(v, false));
      }
    }
  });
});

describe("wing and battery", () => {
  it.each(["gp", "club", "week-902651", "rot-916936", "circuit1"])("opens the wing where the race does on %s", async name => {
    const track = circuit(name), wanted = computeCircuitDrsZones(track);
    const sim = await Sim.instantiate(module);
    sim.loadTrack(track.bytes);
    const zones = sim.drsZones();
    expect(zones).toHaveLength(wanted.length);
    wanted.forEach((zone, i) => {
      for (const key of ["detectS", "startS", "endS"]) expect(Math.abs(zones[i][key] - zone[key])).toBeLessThan(.5);
    });
  });

  it("ignores the wing before a zone and an empty battery", async () => {
    // The first zone of this oval begins 20 m past the line.
    const oval = flatOval(3000, 120, 12), hashes = [];
    for (const flag of [0, FLAG.DRS]) {
      const sim = await Sim.instantiate(module);
      sim.loadTrack(oval);
      const station = sim.state().lapProgress;
      sim.setGridPose(240, .7, 1495, Math.PI);  // past the end of the other straight's zone
      for (let i = 0; i < 40; i++) { sim.step(0, 65535, 0, flag); expect(sim.drsOpen()).toBe(0); }
      hashes.push(sim.stateHash());
      expect(station).toBeLessThan(.01);
    }
    expect(hashes[0]).toBe(hashes[1]);

    const spent = [];
    for (const last of [0, FLAG.BOOST]) {
      const driver = await TestDriver.create(module);
      for (let i = 0; i < 60 * TICK_RATE && (driver.sim.energy() > 0 || i < TICK_RATE); i++) driver.step(0, 1, 0, FLAG.BOOST);
      expect(driver.sim.energy()).toBe(0);
      for (let i = 0; i < TICK_RATE; i++) driver.step(0, 1, 0, last);
      expect(driver.sim.boost()).toBe(0);
      spent.push(driver.sim.stateHash());
    }
    expect(spent[0]).toBe(spent[1]);
  });

  it("asks for both only on a straight at full throttle", () => {
    const state = { speed: 60, throttle: 1, brake: 0, steer: 0, energy: .5 };
    expect(autoDeploy(state)).toBe(FLAG.DRS | FLAG.BOOST);
    expect(autoDeploy({ ...state, energy: 0 })).toBe(FLAG.DRS);
    expect(autoDeploy({ ...state, brake: .1 })).toBe(0);
    expect(autoDeploy({ ...state, throttle: .4 })).toBe(0);
    expect(autoDeploy({ ...state, steer: .5 })).toBe(0);
    expect(autoDeploy({ ...state, speed: 10 })).toBe(0);
    expect(autoDeploy({ ...state, slip: .15 })).toBe(FLAG.DRS);
    // On a track with the car of version 3 the kernel spends the battery itself.
    expect(autoDeploy({ ...state, car2: true })).toBe(FLAG.DRS);
  });

  // This driver knows only full throttle, no throttle and the brake.
  it.each([["gp", 8.2, 7], ["rot-916936", 7.5, 6.2]])("does not spin a car that leaves the bends of %s flat out (%s m/s²)", async (name, lateral, braking) => {
    const track = circuit(name), plan = speedPlan(track, lateral, braking), sim = await Sim.instantiate(module);
    sim.loadTrack(track.bytes);
    let s = sim.state(), steer = 0, gearPause = 0, worst = 0, pushed = 0, status = 0;
    const N = track.S;
    for (let t = 0; t < 130 * TICK_RATE && !(status & STATUS.LAP_COMPLETE); t++) {
      const at = Math.floor(s.lapProgress * N) % N, v = s.speed, [x, y, z, w] = s.quat;
      const fx = 2 * (x * z + w * y), fz = 1 - 2 * (x * x + y * y), look = 5 + .32 * v;
      const aim = track.center[(at + Math.max(2, Math.round(look / 2.5))) % N], dx = aim[0] - s.pos[0], dz = aim[2] - s.pos[2];
      const goal = plan[(at + Math.round(v * .024)) % N], lock = v < 8 ? 1 : data.steeringAt(v);
      const throttle = v < goal - .5 ? 1 : v < goal + .3 ? .35 : 0, brake = v > goal + 1.2 ? Math.min(.8, .25 + (v - goal) * .1) : 0;
      let flags = 0;
      if (--gearPause <= 0) {
        if (sim.rpm() > data.CAR.shiftUpRpm && sim.gear() < data.CAR.gears.length) flags = 2;
        else if (sim.rpm() < 4300 && sim.gear() > 1 && v > 8) flags = 4;
        if (flags) gearPause = 90;
      }
      flags |= autoDeploy({ speed: v, throttle, brake, steer, energy: sim.energy(), slip: Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio) });
      const bend = Math.atan2(dx * fz - dz * fx, dx * fx + dz * fz);
      steer = Math.max(-lock, Math.min(lock, Math.atan(5.2 * Math.sin(bend) / look) / .5236));
      status = sim.step(Math.round(steer * 32767), Math.round(throttle * 65535), Math.round(brake * 65535), flags);
      s = sim.state();
      pushed += sim.boost() > .5;
      if (s.speed > 8) worst = Math.max(worst, Math.abs(Math.atan2(s.linVel[0] * fz - s.linVel[2] * fx, s.linVel[0] * fx + s.linVel[2] * fz)) * 57.3);
    }
    expect(status & STATUS.LAP_COMPLETE).toBeTruthy();
    expect(worst).toBeLessThan(12);
    expect(pushed / TICK_RATE).toBeGreaterThan(8);
  });
});

// Recorded in Node outside the test runner. See docs/STOCK-AR01.md for the
// preceding kernel, event boundary and independent replay checks.
const GOLDEN = {
  "gp": { ticks: 36018, hash: "73ef56f9109c385a" },
  "club": { ticks: 24858, hash: "e22e357c66115710" },
  "week-902651": { ticks: 34051, hash: "86436ee7afe41b53" },
  "rot-916936": { ticks: 39706, hash: "8642782d7d77a263" },
  "circuit1": { ticks: 33649, hash: "5252ae8921b5012d" },
};

describe("guide lap", () => {
  it.each(Object.entries(GOLDEN))("drives a clean lap of %s that the referee repeats bit for bit", async (name, golden) => {
    const track = circuit(name), sim = await Sim.instantiate(module);
    const log = await guideLap(sim, track, { background: true });
    const lap = parseLapLog(log);
    expect(lap.flags.reduce((all, flags) => all | flags, 0) & (FLAG.DRS | FLAG.BOOST)).toBe(FLAG.DRS | FLAG.BOOST);
    expect(sim.limits().count).toBe(0);
    const verdict = replayLap(module, track.bytes, lap, log);
    expect(verdict).toMatchObject({ ok: true, lapTicks: golden.ticks });
    expect(verdict.stateHash).toBe(sim.stateHash());
    expect(verdict.stateHash.toString(16).padStart(16, "0")).toBe(golden.hash);
  });
});

describe("track limits and tyres", () => {
  it("counts a long excursion and says so in the status", async () => {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(flatOval(3000, 120, 12));
    expect(sim.limits()).toEqual({ count: 0, longestMs: 0, currentMs: 0 });
    sim.setGridPose(12, .4, 0, 0);
    let status = 0, first = 0;
    for (let i = 1; i <= 2 * TICK_RATE; i++) {
      status |= sim.step(0, 0, 65535, 0);
      if (!first && status & STATUS.LIMITS) first = i;
    }
    expect(first).toBeGreaterThanOrEqual(TICK_RATE);
    expect(first).toBeLessThan(1.3 * TICK_RATE);
    expect(sim.limits().longestMs).toBeGreaterThan(1000);
    sim.reset();
    expect(sim.step(0, 0, 0, 0) & STATUS.LIMITS).toBe(0);
    expect(sim.limits().count).toBe(0);
  });

  it("wears tyres only in a session that asks for it", async () => {
    const worn = [];
    for (const wear of [0, 1]) {
      const driver = await TestDriver.create(module);
      driver.sim.setWear(wear);
      driver.reach(40);
      for (let i = 0; i < 20 * TICK_RATE; i++) driver.step(.2, driver.s.speed < 40 ? .8 : 0, 0);
      worn.push(driver.sim.tireWear(0));
    }
    expect(worn[0]).toBe(0);
    expect(worn[1]).toBeGreaterThan(0);
    expect(worn[1]).toBeLessThan(.2);
  });
});

describe("why a lap does not count", () => {
  const track = { S: 400, checkpoints: [100, 200, 300], tangent: Array(400).fill([0, 0, 1]) };
  const at = (station, checkpoints, speed = 40) => ({ lapProgress: station / 400, checkpoints, speed, linVel: [0, 0, speed] });
  const calm = { limits: out => Object.assign(out, { count: 0 }) };

  it("tells a missed line from one passed off the track", () => {
    const watch = new LapWatch(track);
    expect(watch.step(calm, STATUS.RUNNING, at(90, 0))).toBe(null);
    expect(watch.step(calm, STATUS.LAP_INVALID, at(100, 0))).toMatchObject({ cause: "gate", sector: 2 });
    expect(watch.step(calm, STATUS.LAP_INVALID, at(101, 0))).toBe(null);
    watch.reset();
    watch.step(calm, 0, at(100, 1));
    expect(watch.step(calm, STATUS.LAP_INVALID, at(300, 5)).text).toBe("Lap not counted: you missed the Sector 3 line.");
    // Over the line with two sectors missing: the kernel says so for one tick and starts anew.
    watch.reset();
    watch.step(calm, 0, at(399, 1));
    expect(watch.step(calm, STATUS.LAP_INVALID, at(0, 0))).toMatchObject({ cause: "order", sector: 3 });
    expect(watch.step(calm, STATUS.RUNNING, at(1, 0))).toBe(null);
    expect(watch.lost).toBe(null);
  });

  it("warns about track limits, being off and the wrong way", () => {
    const watch = new LapWatch(track), sim = { count: 0, limits(out) { out.count = this.count; return out; } };
    for (let i = 0; i < 120; i++) expect(watch.step(sim, STATUS.OFF_TRACK, at(50, 0))).toBe(null);
    expect(watch.offTrack).toBe(false);
    watch.step(sim, STATUS.OFF_TRACK, at(50, 0));
    expect(watch.offTrack).toBe(true);
    expect(watch.hint).toBe("Get back on the track before the Sector 2 line.");
    for (let i = 0; i < 200; i++) watch.step(sim, 0, at(60, 0));
    expect([watch.offTrack, watch.hint]).toEqual([false, ""]);
    sim.count = 1;
    expect(watch.step(sim, 0, at(60, 0)).text).toBe("All four wheels off the track: 1 of 2 allowed.");
    sim.count = 3;
    expect(watch.step(sim, STATUS.LIMITS, at(61, 0)).text).toBe("Lap not ranked: off the track three times.");
    expect(watch.lost.cause).toBe("limits");
    let said = 0;
    for (let i = 0; i < 600; i++) said += watch.step(sim, STATUS.LIMITS, { ...at(61, 0, 20), linVel: [0, 0, -20] })?.cause === "wrong_way";
    expect([said, watch.wrongWay]).toEqual([1, true]);
    for (let i = 0; i < 120; i++) watch.step(sim, STATUS.LIMITS, at(61, 0));
    expect(watch.wrongWay).toBe(false);
  });

  it("agrees with the kernel on a car that waits beside the road", async () => {
    const oval = flatOval(3000, 120, 12), sim = await Sim.instantiate(module);
    sim.loadTrack(oval);
    const watch = new LapWatch(parseTrack(oval.buffer)), said = [];
    sim.setGridPose(12, .4, 0, 0);
    for (let i = 0; i < 2 * TICK_RATE; i++) {
      const event = watch.step(sim, sim.step(0, 0, 65535, 0), sim.state());
      if (event) said.push(event.text);
    }
    expect(said).toEqual(["All four wheels off the track: 1 of 2 allowed.", "Lap not ranked: off the track for more than a second."]);
  });
});
