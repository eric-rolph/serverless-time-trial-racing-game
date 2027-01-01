// A red flag in a long race and the new start, and the limited number of tyre sets.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { storedTwin } from "../../tools/v3-twin.mjs";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { ClubDriver } from "../public/js/club-driver.js";
import { guidePace, speedPlan } from "../public/js/guide-lap.js";
import { KIND, pitRule } from "../public/js/pit-rules.js";
import { order } from "../public/js/race-penalties.js";
import { fromShelf } from "../public/js/race-pits-view.js";
import { RaceReport } from "../public/js/race-report.js";
import { endHere, lineUp, placeCar } from "../public/js/race-restart.js";
import { restartTyres } from "../public/js/race-restart-view.js";
import { canKeep, gridOf, keepRace, resumeRace } from "../public/js/race-save.js";
import { LIFE_TYRES } from "../public/js/rival-pace.js";
import { StintPlan } from "../public/js/rival-strategy.js";
import { Sim } from "../public/js/sim.js";
import { hasKind, leftKind, newSets, newShelf, RACE_SETS, readSet, shelfWords, swapSets, writeSet } from "../public/js/tyre-sets.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldColliders, buildWorldLayout } from "../public/js/world-colliders.js";

const wasm = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const bytes = storedTwin("gp", 1 | 2 | 4 | 8 | 64), track = { ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes };
const { pitLane } = buildWorldLayout(track), colliders = buildWorldColliders(track), DT = 1 / 400, i0 = track.S >> 1;

function race({ wet = false, on = {}, ...settings } = {}) {
  const log = [], r = new AIRaceManager(track, { pitLane, onSteward: () => {}, onLapProgress: (e) => log.push(e), ...on });
  const set = { laps: "quarter", gridSize: 6, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 6, seed: 4, failures: false, stewards: "full", ...settings };
  r.setupRace(buildLocalFallbackGrid({ ...set, wet }), set, { wet, tyreLife: true });
  return { r, log };
}
const away = (r) => ({ pos: [track.center[i0][0] + r.geom.sideX[i0] * 300, track.center[i0][1], track.center[i0][2] + r.geom.sideZ[i0] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] });
function run(r, until) {
  const you = away(r);
  if (r.phase === "grid_lights") { r.playerHintIdx = i0; r.goGreen(); r._playerWears = r.tyreWearRate > 1; }
  for (let k = 0; k < 400 * 3600 && ["racing", "red"].includes(r.phase) && !until(r); k++) r.stepPhysics(DT, null, you, false, 0);
}
const ids = (r) => r.getStandings().filter((x) => !x.retired).map((x) => x.id);

describe("the sets for the race", () => {
  it("are what a weekend leaves, and one of them is on the car", () => {
    expect(newSets(newShelf("S"))).toEqual({ S: 0, M: 2, H: 2, W: 5 });
    expect(newShelf("M")).toHaveLength(9);
    for (const k of ["S", "M", "H"]) expect(RACE_SETS[k]).toBeLessThanOrEqual({ S: 8, M: 3, H: 2 }[k]);
  });
  it("go back on the shelf with their wear and can be used again", () => {
    const shelf = newShelf("S");
    expect(swapSets(shelf, "M", { kind: "S", wear: 0.4 })).toEqual({ kind: "M", wear: 0 });
    expect([shelfWords(shelf, "S"), shelfWords(shelf, "M"), shelfWords(shelf, "H")]).toEqual(["60 % left", "1 new", "2 new"]);
    expect(swapSets(shelf, "S", { kind: "M", wear: 0.2 })).toEqual({ kind: "S", wear: 0.4 });
    expect(hasKind(shelf, "S")).toBe(false);
    expect(leftKind(shelf, false)).toMatch(/[MH]/);
    expect(fromShelf({ playerShelf: shelf }, "S")).not.toBe("S");
    expect(fromShelf({ playerShelf: null }, "S")).toBe("S");
  });
  it("never leave anybody without tyres, whatever he asks for", () => {
    for (const wet of [false, true]) {
      const shelf = newShelf(wet ? "W" : "S");
      let on = { kind: wet ? "W" : "S", wear: 0 };
      for (let i = 0; i < 40; i++) {
        on = swapSets(shelf, wet ? "W" : ["S", "M", "H"][i % 3], { ...on, wear: Math.min(1, on.wear + 0.35) });
        expect(on.wear).toBeLessThan(0.97);
        expect(on.kind === "W").toBe(wet);
      }
    }
  });
  it("count under the Grand Prix rules of long races only", () => {
    expect(race().r.playerShelf).toHaveLength(9);
    for (const s of [{ laps: 5 }, { laps: "sprint" }, { pitRules: "2" }, { laps: 10, pitRules: "gp" }]) expect(race(s).r.playerShelf).toBe(null);
  });
  it("are kept to by the plans of the rivals", () => {
    const rule = pitRule("gp", "full", 74), base = { laps: 74, load: 0.028, tyres: LIFE_TYRES, lapSec: 80, sens: -0.7, lossSec: 20, rule };
    const free = new StintPlan(base), limited = new StintPlan({ ...base, sets: RACE_SETS });
    for (const first of ["S", "M", "H"]) {
      const out = limited.outline(first), n = { S: 0, M: 0, H: 0 };
      for (const s of out) n[s.kind]++;
      for (const k of ["S", "M", "H"]) expect(n[k], `${first}: ${out.map((s) => s.kind + s.laps)}`).toBeLessThanOrEqual(RACE_SETS[k]);
      expect(out.reduce((a, s) => a + s.laps, 0)).toBe(74);
    }
    expect(limited.next(74, 0, 0, RACE_SETS).sec).toBeGreaterThanOrEqual(free.next(74, 0).sec - 1e-9);
    expect(limited.next(20, KIND.S | KIND.M | KIND.H, 0, { S: 0, M: 0, H: 0 }).kind).toBe("");
  });
  it("keep the wear of the player's tyres in the simulation", async () => {
    const sim = await Sim.instantiate(wasm);
    sim.loadTrack(bytes, colliders, false);
    sim.setCompound(0);
    sim.reset();
    sim.setWear(6);
    const bot = new ClubDriver(track, 2), pace = guidePace(false), world = { sims: [null, null, sim], states: [null, null, null], out: [true, true, false] };
    bot.plan = speedPlan(track, pace.lateral, pace.braking, false);
    const go = (sec) => { for (let k = 0; k < 400 * sec; k++) { world.states[2] = sim.state(); if (k % 10 === 0) bot.decide(world); sim.step(bot.steer, bot.throttle, bot.brake, k % 10 ? 0 : bot.flags & 6); } };
    go(70);
    const wear = [0, 1, 2, 3].map((i) => sim.tireWear(i)), life = [0, 1, 2, 3].map((i) => sim.tireLife(i, 1)), old = readSet(sim, "S");
    expect(old.wear).toBeGreaterThan(0.02);
    expect([old.state.life.length, old.state.wear]).toEqual([48, wear]);
    sim.pitRepair();
    expect(readSet(sim, "M").wear).toBe(0);
    expect(writeSet(sim, old)).toBe(true);
    expect([0, 1, 2, 3].map((i) => sim.tireLife(i, 1))).toEqual(life);
    expect([0, 1, 2, 3].map((i) => sim.tireWear(i))).toEqual(wear); // the displays know it at once
    go(2);
    for (let i = 0; i < 4; i++) { expect(sim.tireWear(i)).toBeGreaterThanOrEqual(wear[i] - 1e-6); expect(sim.tireWear(i)).toBeLessThan(wear[i] + 0.05); }
    sim.pitRepair();
    expect(writeSet(sim, { kind: "H", wear: 0.5, state: null })).toBe(true);
    expect(sim.tireLife(2, 0)).toBeCloseTo(0.5, 5);
  }, 120_000);
});

describe("after a red flag", () => {
  it("a long race goes on from the grid: same order, no gaps, one lap back for the lapped", () => {
    const { r, log } = race({ failures: false });
    run(r, (m) => m.cars[0].lap >= 4);
    const gone = r.cars[2];
    r.markHurt(2);
    order(r.stewards.rivals[1], "through", false);
    const kinds = r.cars.map((c) => c.pitStops), limit = r.limitMs;
    expect(r.redFlag()).toBe(true);
    const order0 = r._halt.order, lap = r._halt.lap, down = r._halt.down;
    expect(order0).not.toContain(gone.id);
    expect(down.at(-1)).toBeGreaterThan(0); // the player has stood beside the road all the time
    run(r, () => false);
    expect(r.phase).toBe("suspended");
    expect(log.at(-1)).toMatchObject({ type: "race_suspended", lap: lap + 1, place: order0.length });
    const at = r.raceElapsedMs;
    r.stepPhysics(DT, null, away(r), false, 0);
    expect(r.raceElapsedMs).toBe(at); // the clock stands still
    const { pose, lap: mine, slot } = lineUp(r);
    expect([slot, pose.slot]).toEqual([order0.length, order0.length - 1]);
    expect(mine).toBe(lap + 1 - (down.at(-1) - 1));
    expect(ids(r)).toEqual(order0);
    expect(r.limitMs - limit).toBeCloseTo(at - (at - 12_000), -2);
    const cars = r.cars.filter((c) => !c.retired);
    for (const c of cars) expect([c.lap, c.v, c.damage, c.pitPhase]).toEqual([lap + 1, 0, 0, "track"]);
    expect(gone.retired).toBe(true);
    expect(r.cars.map((c) => c.pitStops)).toEqual(kinds); // new tyres are no stop
    expect(Math.max(...cars.map((c) => c.totalDist)) - Math.min(...cars.map((c) => c.totalDist))).toBeLessThan(70);
    expect(r.stewards.rivals[1].orders).toHaveLength(1);
    expect(r.getStandings().some((x) => x.finished)).toBe(false);
    run(r, (m) => m.cars.every((c) => c.finished || c.retired));
    for (const c of cars) expect([c.finished, c.lapsDone]).toEqual([true, r.totalLaps]);
    expect(r.stewards.rivals[1]).toMatchObject({ orders: [], served: 20 });
    for (const row of r.getStandings()) if (!row.isPlayer && !row.retired) expect(row.ruling).toBe("");
  }, 180_000);
  it("a short race, one with too little left and one without the player end as before", () => {
    for (const [settings, act] of [[{ laps: 5 }, null], [{}, (r) => { r.cars[0].lap = r.totalLaps - 2; }], [{}, (r) => { r.playerCarLeft = true; }]]) {
      const { r, log } = race(settings);
      run(r, (m) => m.raceElapsedMs > 20_000);
      act?.(r);
      r.redFlag({ holdSec: 1 });
      expect(r._halt).toBe(null);
      run(r, () => false);
      expect(r.phase).toBe("finished");
      expect(log.at(-1)).toMatchObject({ type: "race_finished", red: true });
    }
  });
  it("ends there when the player gives up while the cars slow down, or does not want to go on", () => {
    for (const giveUp of [true, false]) {
      const { r, log } = race();
      run(r, (m) => m.raceElapsedMs > 30_000);
      r.redFlag();
      if (giveUp) r.playerCarLeft = true;
      run(r, () => false);
      if (!giveUp) { expect(r.phase).toBe("suspended"); endHere(r); }
      expect([r.phase, log.at(-1).red]).toEqual(["finished", true]);
    }
  });
  it("starts behind the safety car in the wet", () => {
    const { r } = race({ wet: true, pitRules: "free" });
    run(r, (m) => m.cars[0].lap >= 3);
    r.redFlag();
    run(r, () => false);
    lineUp(r);
    const order0 = r.cars.map((c) => c.id).sort((a, b) => r._carById.get(b).totalDist - r._carById.get(a).totalDist), from = r.cars.map((c) => c.lap)[0];
    run(r, () => true);
    r.stepPhysics(DT, null, away(r), false, 0);
    expect([r.sc.on, r.vsc.active]).toEqual([true, true]);
    run(r, (m) => !m.sc.on);
    expect(r.cars.every((c) => c.lap <= from + 2)).toBe(true);
    expect([...r.cars].sort((a, b) => b.totalDist - a.totalDist).map((c) => c.id)).toEqual(order0);
  }, 120_000);
  it("is saved and driven on, with tyres, sets and what is still open", async () => {
    const page = async () => { const sim = await Sim.instantiate(wasm), report = new RaceReport(); sim.loadTrack(bytes, colliders, false); report.reset(); return { sim, report, ...race() }; };
    const a = await page(), b = await page();
    run(a.r, (m) => m.cars[0].lap >= 3);
    a.r.redFlag();
    expect(canKeep(a.r)).toBe(false);
    run(a.r, () => false);
    expect(restartTyres(a.r, 0.3).map((t) => `${t.name}, ${t.note}`)).toEqual(["Keep these, Soft, 70 % left", "Medium, 2 new", "Hard, 2 new"]);
    a.report.redFlag(a.r);
    const at = lineUp(a.r);
    expect(placeCar(a.r, a.sim, at, "H")).toBe("H");
    a.report.resume(at.lap);
    expect([a.r.playerPitStops, a.r.playerKinds, a.r.playerShelf.length]).toEqual([0, KIND.S | KIND.H, 9]);
    run(a.r, (m) => m.raceElapsedMs > m.cars[0].lapStartMs + 30_000);
    a.r.stewards.add(a.r, { reason: "x", what: "X", seconds: 5 });
    a.r.playerPosInit = true;
    a.r._ghostPlayer = false;
    expect(canKeep(a.r)).toBe(true);
    const kept = structuredClone(keepRace(a.r, a.sim, a.report));
    b.r.setupRace({ rivals: kept.grid.rivals }, kept.settings, { grid: gridOf(kept), tyreLife: true });
    resumeRace(kept, b.r, b.sim, b.report);
    expect(ids(b.r)).toEqual(ids(a.r));
    expect(b.r.playerShelf).toEqual(a.r.playerShelf);
    expect(b.r.cars.map((c) => c.shelf)).toEqual(a.r.cars.map((c) => c.shelf));
    expect(b.r.stewards.player).toEqual(a.r.stewards.player);
    expect([b.r.gridLap, b.r.resumed, b.report.suspensions]).toEqual([a.r.gridLap, false, a.report.suspensions]);
    // The rivals throw their dice anew from the next lap on
    const until = a.r.raceElapsedMs + 5000;
    for (const x of [a.r, b.r]) run(x, (m) => m.raceElapsedMs > until);
    b.r.cars.forEach((c, i) => expect(Math.abs(c.totalDist - a.r.cars[i].totalDist)).toBeLessThan(0.01));
    run(b.r, (m) => m.cars.every((c) => c.finished || c.retired));
    for (const row of b.r.getStandings()) if (!row.isPlayer) expect([row.finished, row.ruling]).toEqual([true, ""]);
  }, 120_000);
});
