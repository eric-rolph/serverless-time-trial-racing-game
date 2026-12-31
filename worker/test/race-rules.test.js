// The rules of a race against the rivals: levels, how it ends, stewards, pit lane, season and radio.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { RaceReport } from "../public/js/race-report.js";
import { RaceEngineerDirector, URGENT_LINES, clipIdFor } from "../public/js/race-engineer.js";
import * as spoken from "../public/js/ai-race.js";
import { ADAPT_STEP, LEVELS, adaptPace, authorMs, boostAccel, engineAccel, levelAfterRace, levelFactor, levelFromSettings, seeded } from "../public/js/rival-pace.js";
import { HYBRID, boostAccelAt, accelAt } from "../public/js/car-data.js";
import { POINTS, ROUND_MS, SEASON_KEY, Season, periodOf } from "../public/js/season.js";

let DT = 1 / 400;
const bytes = readFileSync(new URL("../../assets/tracks/dev4/track.bin", import.meta.url));
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const track = parseTrack(buffer);
const layout = buildWorldLayout(new Uint8Array(buffer));

/** A race with a player who is a point on the road: `drive(p)` sets his speed `v` and his place `lat` across the road. */
function race({ laps = 2, cars = 4, level = 45, slot = cars, seed = 3, pits = false, on = {}, ...settings } = {}) {
  const random = Math.random;
  Math.random = seeded(seed);
  const M = new AIRaceManager(track, { pitLane: pits ? layout.pitLane : null, ...on });
  const set = { laps, gridSize: cars, skillMode: "club", level, placementMode: "choose", chosenSlot: slot, seed, ...settings };
  const { playerPose } = M.setupRace(buildLocalFallbackGrid(set), set);
  Math.random = random;
  const g = M.geom, p = { s: playerPose.s, lat: playerPose.lat, v: 0, dist: 0, off: false, plan: M.cars[0].plan };
  const state = { pos: [0, 0, 0], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
  p.pose = () => {
    let i = M.idxAt(p.s);
    const f = p.s - g.cumS[i], c = track.center[i], t = track.tangent[i];
    state.pos[0] = c[0] + t[0] * f + g.sideX[i] * p.lat;
    state.pos[1] = c[1] + 0.9;
    state.pos[2] = c[2] + t[2] * f + g.sideZ[i] * p.lat;
    state.linVel[0] = t[0] * p.v;
    state.linVel[2] = t[2] * p.v;
    const yaw = Math.atan2(t[0], t[2]);
    state.quat[1] = Math.sin(yaw / 2);
    state.quat[3] = Math.cos(yaw / 2);
    state.speed = p.v;
    p.i = i;
  };
  const tick = (drive, sim = null) => {
    drive?.(p, M);
    p.s = (p.s + p.v * DT + g.totalLen) % g.totalLen;
    p.pose();
    M.stepPhysics(DT, sim, state, p.off, 0);
  };
  const run = (sec, drive, until = null) => { const n = Math.round(sec / DT); for (let k = 0; k < n; k++) { tick(drive); if (until?.()) return (k + 1) * DT; } return sec; };
  p.pose();
  for (let k = 0; k < 40; k++) M.stepPhysics(DT, null, state, false, 5);
  M.goGreen();
  return { M, p, run, tick, state, geom: g };
}
/** Drives the speeds of the rivals, times `share`, beside their line where he is in nobody's way. */
const steady = (share = 1) => (p, M) => {
  const want = p.plan[(M.idxAt(p.s) + 3) % M.geom.S] * share;
  p.v = Math.max(0, p.v + Math.max(-14, Math.min(engineAccel(p.v), (want - p.v) * 8)) * DT);
};

describe("how fast the rivals are", () => {
  it("keeps the four old settings as marks of one scale", () => {
    expect(LEVELS.map((l) => levelFactor(l.at))).toEqual([1.18, 1.1, 1.03, 0.97]);
    for (const l of LEVELS) expect(levelFromSettings({ skillMode: l.id })).toBe(l.at);
    expect(levelFromSettings({ skillMode: "club", level: 60 })).toBe(60);
    expect(levelFromSettings({ skillMode: "adaptive", level: 60 })).toBeNull();
    for (let i = 1; i <= 100; i++) expect(levelFactor(i)).toBeLessThan(levelFactor(i - 1));
  });

  it("follows the player by lap times only, three percent at a time", () => {
    const author = 100_000;
    let pace = 0.847;
    expect(adaptPace(pace, 101_000, author)).toBeCloseTo(pace * (1 + ADAPT_STEP), 6);
    for (let i = 0; i < 20; i++) pace = adaptPace(pace, 101_000, author);
    expect(pace).toBeCloseTo(100 / 101, 4);
    for (let i = 0; i < 40; i++) pace = adaptPace(pace, 400_000, author);
    expect(pace).toBeCloseTo(0.68, 4);
    expect(adaptPace(0.9, NaN, author)).toBe(0.9);
  });

  it("offers another level after a race that was no match", () => {
    expect(levelAfterRace(45, 1, 6, 20, 90)).toBeGreaterThan(45);
    expect(levelAfterRace(45, 6, 6, 20, 90)).toBeLessThan(45);
    expect(levelAfterRace(45, 3, 6, 2, 90)).toBeNull();
    expect(levelAfterRace(45, 1, 6, 0.4, 90)).toBeNull();
  });

  it("gives every rival the same engine: a slow one is not slower on the straight", () => {
    const straight = (level) => {
      const { M } = race({ level, cars: 4, slot: 4 });
      const c = M.cars[0];
      M.cars = [c];
      // Flat out from 28 m/s, wherever that is on the lap
      c.plan = c.plan.map(() => 90);
      c.v = 28;
      c.boostOn = false; c.energy = 0;
      const st = { pos: [0, 0, 0], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
      let sec = 0;
      while (c.v < 45 && sec < 30) { c.energy = 0; c.lat = c.line.off[M.idxAt(c.s)]; c.launchBite = 1; c.plan.fill(90); c.tireTempC = 88; M._ghostPlayer = true; M.stepPhysics(DT, null, st, false, 0); sec += DT; }
      return sec;
    };
    const slow = straight(5), fast = straight(98);
    expect(slow).toBeLessThan(30);
    expect(Math.abs(slow - fast)).toBeLessThan(0.4);
  });

  it("gives them the battery of the player's car, which pushes less the faster it goes", () => {
    for (const v of [50, 55, 60, 65, 70, 75]) expect(Math.abs(boostAccel(v) - (boostAccelAt(v) - accelAt(v)))).toBeLessThan(0.55);
    expect(boostAccel(HYBRID.minSpeed)).toBe(0);
    expect(boostAccel(50)).toBeGreaterThan(0);
  });

  it("allows straight mode with a clear road, closing both wings in rain and under caution", () => {
    const { M } = race({ cars: 4, slot: 1 });
    const zone = M.drsZones[0];
    const at = zone.startS + 0.5 * zone.length;
    M.cars.length = 0;
    expect(M.getPlayerAeroContext(at, 60)).toMatchObject({ drsEligible: true, aheadGapSec: Infinity });
    M.vsc.active = true;
    expect(M.getPlayerAeroContext(at, 60).drsEligible).toBe(false);
    M.vsc.active = false;
    M.setWet(true);
    expect(M.getPlayerAeroContext(at, 60).drsEligible).toBe(false);
  });

  it("draws a rival between two steps, as the player's car is, whatever the picture rate", () => {
    for (const hz of [30, 60, 144, 500]) {
      const { M, tick, state } = race({ level: 95, cars: 2 });
      for (let k = 0; k < 400 * 8; k++) tick(steady(1));
      const c = M.cars[0], was = [0, 0], error = [];
      const told = [];
      c.mesh = new THREE.Group();
      c.mesh.userData.setWheelPose = (steer, spin) => told.push(steer, spin);
      c.mesh.userData.updateTelemetry = (tel) => told.push(tel.brake, tel.speed);
      let acc = 0;
      for (let f = 0; f < hz * 6; f++) {
        const dt = (1 + 0.05 * Math.sin(f * 1.7)) / hz;
        for (acc += dt; acc >= DT; acc -= DT) { was[0] = c.pos[0]; was[1] = c.pos[2]; tick(steady(1)); }
        M.syncVisuals(dt, state.pos, state.quat, state.linVel, f / hz);
        const a = acc / DT; // the player's car is drawn this far from the last step but one to the last
        expect(c.mesh.position.toArray()).toEqual([c.shown[0], c.shown[1] + 0.30, c.shown[2]]);
        if (f > hz) error.push(Math.hypot(c.shown[0] - was[0] - (c.pos[0] - was[0]) * a, c.shown[2] - was[1] - (c.pos[2] - was[1]) * a));
      }
      expect(Math.max(...error)).toBeLessThan(0.01);
      expect(told.length).toBeGreaterThan(0);
      expect(told.every(Number.isFinite)).toBe(true);
      expect(c.mesh.quaternion.toArray().every(Number.isFinite)).toBe(true);
    }
  });

  it("brakes with a foot and not with a switch: no light flickers", () => {
    const { M, run } = race({ laps: 3, cars: 6, level: 60 });
    const on = M.cars.map(() => 0), short = [], total = [];
    run(60, steady(0.8), () => {
      for (const [i, c] of M.cars.entries()) {
        const lit = c.lightSec > 0;
        if (lit) on[i] += DT;
        else if (on[i]) { total.push(on[i]); if (on[i] < 0.14) short.push(on[i]); on[i] = 0; }
      }
      return false;
    });
    expect(total.length).toBeGreaterThan(10);
    expect(short).toEqual([]);
  });

  it("keeps to the lap time asked for: nobody is on worn-out tyres after two laps", () => {
    DT = 1 / 100;
    for (let k = 0; k < 3; k++) {
      const { M, run } = race({ laps: 3, cars: 4, level: 72 }), c = M.cars[k];
      M.cars = [c]; // alone: in a race the others are in his way
      c.idx = c.slipNext = 0;
      DT = 1 / 100;
      run(420, (p) => { p.v = 0; p.lat = 60; }, () => c.lap > 2);
      DT = 1 / 400;
      expect(c.lap, c.profile.code).toBeGreaterThan(2);
      expect(c.tireWear).toBeLessThan(0.15);
      expect(Math.abs(c.bestLapMs / c.paceMs - 1), c.profile.code).toBeLessThan(0.02);
    }
  });

  it("wears tyres so that a middle race can be done on one set and a long one cannot, for the player as well", () => {
    const sets = (laps) => { const { M } = race({ laps, cars: 8 }); return { M, stops: M.cars.filter((c) => c.plannedPitLap).length, hard: M.cars.filter((c) => c.compound === "H").length }; };
    expect(sets(3).M.tyreWearRate).toBe(1);
    expect(sets(3).stops).toBe(0);
    const five = sets(5), ten = sets(10);
    expect(five.stops).toBe(0);
    expect(ten.stops).toBe(7 - ten.hard);
    expect(five.M.tyreWearRate / ten.M.tyreWearRate).toBeCloseTo((0.65 * 10) / (1.3 * 5), 1);
    // Rivals start to wear faster only when the player's tyres do
    const wear = (worn) => {
      const { M, tick } = race({ laps: 10, cars: 4 }), sim = { tireWear: () => worn, setDraftFactor() {}, setDirtyAir() {}, applyCarContact() {} };
      for (let k = 0; k < 4800; k++) tick((p) => { p.v = 0; p.lat = 60; }, sim);
      return Math.max(...M.cars.map((c) => c.tireWear));
    };
    expect(wear(0.01) / wear(0)).toBeGreaterThan(3);
  });
});

describe("the end of a race", () => {
  function slidingRival() {
    const classified = [];
    const r = race({ laps: 10, on: { onPlayerFlag() {}, onClassified: (row) => classified.push(row.id) } });
    const { M, p, geom } = r, c = M.cars[0];
    M.cars = [c];
    M._failCar = -1;
    p.s = geom.totalLen * .45;
    Object.assign(c, { lap: 10, lapsDone: 9, lapStartMs: 540_000, sectorStartMs: 580_000,
      sectorCheckIdx: 2, passedHalf: true, launchElapsed: 2, v: 40, vLat: 0, yawRate: 3 });
    M._rivalHit(c, 0, 5, 1, 0);
    expect(c.spinTimer).toBeGreaterThan(0);
    function cross(s, ms) {
      c.s = s - .05;
      c.totalDist = (c.lap - 1) * geom.totalLen + c.s;
      M.raceElapsedMs = ms - DT * 1000;
      r.tick();
    }
    return { M, c, cross, classified, L: geom.totalLen };
  }

  it("times a rival sliding across the flag before the player and freezes the result", () => {
    const { M, c, cross, classified, L } = slidingRival();
    cross(L, 600_000);
    expect(c.s).toBeLessThan(1);
    expect(c).toMatchObject({ finished: true, finishTimeMs: 600_000, lapsDone: 10, lastLapMs: 60_000 });
    M.playerLap = M._playerLapsDone = 10;
    M.playerTotalDist = 10 * L;
    M.raceElapsedMs += 100;
    M._playerFlag(10, 60_100);
    expect(M.getStandings().map(r => [r.id, r.gapSec])).toEqual([[c.profile.id, 0], ["player", .1]]);
    c.passedHalf = true;
    cross(L, 615_000);
    expect(c).toMatchObject({ finishTimeMs: 600_000, lapsDone: 10, lastLapMs: 60_000 });
    expect(classified).toEqual([c.profile.id, "player"]);
  });

  it("records both sectors, the halfway gate and one lap during slides", () => {
    const { M, c, cross, L } = slidingRival();
    Object.assign(c, { lap: 9, lapsDone: 8, lapStartMs: 480_000, sectorStartMs: 480_000, sectorCheckIdx: 0, passedHalf: false });
    cross(M._sectorS0, 500_000);
    cross(M._sectorS1, 520_000);
    cross(L, 540_000);
    expect([...c.lastSectors]).toEqual([20_000, 20_000, 20_000]);
    expect(c).toMatchObject({ lap: 10, lapsDone: 9, passedHalf: false, finished: false });
    cross(L, 540_100);
    expect(c.finished).toBe(false);
  });

  it("classifies a sliding backmarker at its first crossing after the player wins", () => {
    const { M, c, cross, classified, L } = slidingRival();
    c.lap = 9;
    c.lapsDone = 8;
    M.playerLap = M._playerLapsDone = 10;
    M.playerTotalDist = 10 * L;
    M.raceElapsedMs = 600_000;
    M._playerFlag(10, 60_000);
    cross(L, 600_100);
    expect(M.getStandings()[1]).toMatchObject({ finished: true, lapsDone: 9, lapsDown: 1 });
    expect(classified).toEqual(["player", c.profile.id]);
  });

  it("does not count the start, a retired car rolling over the line or a stopped race", () => {
    for (const reason of ["start", "retired", "red"]) {
      const { M, c, cross, classified, L } = slidingRival();
      if (reason === "start") c.passedHalf = false;
      if (reason === "retired") c.retired = true;
      if (reason === "red") M.redFlag({ holdSec: 10 });
      cross(L, 600_000);
      expect(c).toMatchObject({ finished: false, lapsDone: 9 });
      expect(classified).toEqual([]);
    }
  });

  it("gives the winner a skippable lap without revising the result or recording another lap", () => {
    const flags = [], recorded = [];
    const { M, run } = race({ laps: 1, cars: 8, level: 15, slot: 1, failures: false, on: {
      onPlayerFlag: row => flags.push(row),
      onClassified: row => recorded.push(row.isPlayer ? "player" : row.id),
    } });
    expect(M.startVictoryLap()).toBe(false);
    run(150, steady(1.15), () => M.phase === "cooldown");
    expect(flags).toHaveLength(1);
    expect(flags[0].place).toBe(1);
    const ms = M.playerFinishTimeMs, best = M.playerBestLapMs;
    expect(M.startVictoryLap()).toBe(true);
    const line = M.playerTotalDist;
    expect(M.startVictoryLap()).toBe(false);
    run(23, steady(.62));
    expect(M.phase).toBe("cooldown");
    expect(M.victoryLap).toBe(true);
    run(240, steady(.62), () => M.phase === "finished");
    expect(M.phase).toBe("finished");
    expect(M.victoryLap).toBe(false);
    expect(M.playerTotalDist - line).toBeCloseTo(M.geom.totalLen, 0);
    expect(flags).toHaveLength(1);
    expect(recorded).toHaveLength(8);
    expect(new Set(recorded).size).toBe(8);
    expect(M.getStandings()[0]).toMatchObject({ isPlayer: true, finishTimeMs: ms, bestLapMs: best, lapsDone: 1 });
  });

  it("keeps provisional, neutralised and non-winning flags separate from a victory lap", () => {
    for (const block of ["penalty", "second", "vsc", "red", "skip"]) {
      const { M } = race({ laps: 1, on: { onPlayerFlag() {} } });
      M.raceElapsedMs = 62_000;
      M._playerLapsDone = 1;
      if (block === "penalty") M.stewards.player.seconds = 5;
      if (block === "second") Object.assign(M.cars[0], { finished: true, lapsDone: 1, finishTimeMs: 61_000 });
      if (block === "vsc") M.vsc.active = true;
      M._playerFlag(1, 62_000);
      const eligible = block === "skip" || block === "red";
      expect(M.startVictoryLap(), block).toBe(eligible);
      if (block === "red") {
        expect(M.redFlag({ reason: "crash" })).toBe(true);
        expect(M.victoryLap).toBe(false);
      }
      M.endCooldown();
      expect(M.phase).toBe("finished");
      expect(M.victoryLap).toBe(false);
      expect(M.startVictoryLap()).toBe(false);
    }
  });

  it("lets the rivals drive on after the player's flag and times everybody at the line", () => {
    const flags = [], classed = [];
    const { M, run } = race({ laps: 2, on: { onPlayerFlag: (e) => flags.push(e), onClassified: (r) => classed.push({ id: r.isPlayer ? "you" : r.id, ms: r.finishTimeMs }) } });
    run(200, steady(0.97), () => flags.length > 0);
    expect(M.phase).toBe("cooldown");
    expect(flags).toHaveLength(1);
    const before = M.cars.map((c) => c.totalDist);
    run(3, steady(0.5));
    for (const [i, c] of M.cars.entries()) expect(c.totalDist - before[i]).toBeGreaterThan(20);
    run(30, steady(0.5), () => M.phase === "finished");
    expect(M.phase).toBe("finished");
    const rows = M.getStandings();
    for (const r of rows) if (!r.retired) expect(r.finishTimeMs).toBeGreaterThan(20_000);
    expect(new Set(classed.map((c) => c.id)).size).toBe(rows.filter((r) => !r.retired).length);
    // Nobody is timed by the gap on the road: two laps at his own speed
    for (const c of M.cars) if (!c.retired) expect(c.finishTimeMs / (2 * c.paceMs)).toBeGreaterThan(0.95);
  });

  it("keeps the gaps right while the others come home, wherever the winner stops his car", () => {
    const { M, run } = race({ laps: 1, level: 15, on: { onPlayerFlag: () => {} } });
    run(120, steady(1.15), () => M.phase === "cooldown");
    expect(M.getStandings()[0].isPlayer).toBe(true);
    const seen = new Map();
    run(30, (p) => { p.v = 0; }, () => {
      if (M.phase === "cooldown") for (const r of M.getStandings()) if (!r.isPlayer && !r.finished) seen.set(r.id, [...(seen.get(r.id) ?? []), r.gapSec]);
      return M.phase === "finished";
    });
    expect(seen.size).toBeGreaterThan(1);
    for (const r of M.getStandings()) for (const gap of seen.get(r.id) ?? []) expect(Math.abs(gap - r.gapSec)).toBeLessThan(1.5);
  });

  it("flags a lapped player at his next crossing and lists him a lap down", () => {
    const flags = [];
    const { M, run } = race({ laps: 3, level: 95, on: { onPlayerFlag: (e) => flags.push(e) } });
    let home = 0, clock = 0;
    run(400, (p, m) => { clock += DT; if (!home && m.cars.some((c) => c.finished)) home = clock; steady(0.55)(p, m); }, () => flags.length > 0);
    expect(home).toBeGreaterThan(0);
    expect(clock - home).toBeLessThan(1.05 * (M.playerBestLapMs / 1000));
    const me = M.getStandings().find((r) => r.isPlayer);
    expect(me.lapsDown).toBeGreaterThan(0);
    expect(me.gapLabel).toMatch(/^\+\d laps?$/);
    expect(me.pos).toBe(M.cars.length + 1);
  });

  it("ends at the flag as before when nobody asked for the laps after it", () => {
    const done = [];
    const { M, run } = race({ laps: 1, on: { onLapProgress: (e) => done.push(e.type) } });
    run(120, steady(1), () => M.phase === "finished");
    expect(done).toContain("race_finished");
  });

  it("freezes service and steward history with the classification at a red flag", () => {
    const log = new RaceReport();
    log.reset();
    const { M, run } = race({ laps: 5, pits: true, on: { onRedFlag: () => log.redFlag(M) } });
    const state = { quat: [0, 0, 0, 1], wheels: [-1, 1, -1, 1].map(x => ({ pos: [x, 0, 0] })) };
    const sim = { tireWear: () => .3, energy: () => .6 };
    run(2, steady(.95));
    M.stewards.add(M, { reason: "pit_speed", seconds: 5 });
    log.box(M, sim, state);
    expect(M.redFlag({ holdSec: 20 })).toBe(true);
    M.stewards.add(M, { reason: "late", seconds: 2 });
    log.release(M, sim, state, { stoppedSeconds: 5, serviceDuration: 2 });
    M.endCooldown();
    const report = log.finish(M, M.getStandings(), "stopped", true);
    expect(report.classification.find(r => r.driver === "player")).toMatchObject({ stops: 0, penaltySec: 5 });
    expect(report.decisions.map(d => d.reason)).toEqual(["pit_speed"]);
    expect(report.services).toHaveLength(0);
    expect(report.interruptedService.before.batteryPct).toBe(60);
  });

  it("stops a race with a red flag: everybody slows down and the order stands", () => {
    const seen = [];
    const { M, run } = race({ laps: 5, pits: true, on: { onRedFlag: (e) => seen.push(e) } });
    run(40, steady(0.95));
    const order = M.getStandings().map((r) => r.code);
    M.redFlag({ reason: "crash", holdSec: 40 });
    expect(M.phase).toBe("red");
    expect(seen).toEqual([expect.objectContaining({ reason: "crash" })]);
    run(8, (p) => { p.v = Math.max(8, p.v - 6 * DT); });
    for (const c of M.cars) expect(c.v).toBeLessThan(27);
    run(60, (p) => { p.v = 15; }, () => M.phase === "finished");
    expect(M.phase).toBe("finished");
    expect(M.getStandings().map((r) => r.code)).toEqual(order);
  });

  it("sends the same seven rivals whatever is set, and the levels are as far apart in the rain", () => {
    const sets = [], pace = { dry: {}, wet: {} };
    for (const skillMode of ["rookie", "club", "pro", "alien", "adaptive"]) for (const wet of [false, true]) for (const aggressionPreset of ["clean", "aggressive"]) {
      const { rivals } = buildLocalFallbackGrid({ gridSize: 8, skillMode, wet, aggressionPreset });
      sets.push(rivals.map((r) => r.id).sort().join());
      expect(rivals.every((r) => r.name && r.code && r.team)).toBe(true);
      pace[wet ? "wet" : "dry"][skillMode] = rivals.reduce((sum, r) => sum + (wet ? r.wetSkill : r.skill), 0) / rivals.length;
    }
    expect(sets).toHaveLength(20);
    expect(new Set(sets).size).toBe(1);
    const apart = (p) => p.alien / p.rookie;
    expect(apart(pace.dry)).toBeGreaterThan(1.2);
    expect(Math.abs(apart(pace.wet) / apart(pace.dry) - 1)).toBeLessThan(0.02);
  });

  it("sends a stand-in for a rival who was hurt", () => {
    const { M } = race({ cars: 8 });
    const hurt = M.cars[2].profile, names = M.cars.map((c) => c.profile.id);
    M.markHurt(2, { level: 2 });
    expect(M.getStandings().find((r) => r.id === hurt.id).hurt).toBe(2);
    const next = buildLocalFallbackGrid({ gridSize: 8, skillMode: "club", out: [hurt.id] }).rivals.map((r) => r.id);
    expect(next).not.toContain(hurt.id);
    expect(next.filter((id) => names.includes(id))).toHaveLength(6);
  });

  it("knows where the player is after his car was put back somewhere else", () => {
    const { M, p, run, geom } = race({ laps: 3 });
    run(20, steady(0.9));
    p.s = geom.totalLen * 0.7;
    run(0.5, (q) => { q.v = 12; });
    expect(Math.abs(M.playerTotalDist - (M.playerLap - 1) * geom.totalLen - p.s)).toBeLessThan(5);
  });
});

describe("lapping traffic", () => {
  function pair(leader) {
    const r = race({ laps: 10, seed: 67, failures: false });
    const { M, p, geom } = r;
    M.cars.length = 1;
    const c = M.cars[0], ahead = leader === "player";
    M.raceElapsedMs = 50_000;
    M.playerLap = ahead ? 3 : 2;
    p.s = geom.totalLen * .18;
    p.lat = -2;
    M.playerHintIdx = M.idxAt(p.s);
    M.playerTotalDist = (M.playerLap - 1) * geom.totalLen + p.s;
    M.playerPrevProgress = .18;
    c.lap = ahead ? 2 : 3;
    c.s = p.s + (ahead ? 12 : -12);
    c.totalDist = (c.lap - 1) * geom.totalLen + c.s;
    c.lat = c.targetLat = 2;
    p.v = c.v = M._vscSpeedAt(M.playerHintIdx) * .96;
    c.launchElapsed = 6;
    return { ...r, c };
  }

  it.each(["player", "rival"])("holds the order when the %s is catching a backmarker under caution", leader => {
    for (const flag of ["VSC", "SC", "local"]) {
      const { M, p, run, c } = pair(leader);
      if (flag === "SC") expect(M.callSafetyCar()).toBe(true);
      else if (flag === "VSC") expect(M.triggerVsc(12)).toBe(true);
      else M.setRescueCaution({ level: 1, s: p.s + 40 });
      run(.16);
      expect(M.isYellowAt(c.s), flag).toBe(true);
      expect(M.pollSpotterEvent()?.code ?? "", flag).not.toMatch(/^blue_flag/);
      expect(M.spotterState, flag).toMatchObject({ blueFlagFor: "", blueFlagAhead: false });
      expect(c.blueFlagTimer, flag).toBe(0);
    }
  });

  it.each(["player", "rival"])("withdraws an existing blue for the %s and calls it on green", leader => {
    const { M, c, tick, run } = pair(leader);
    run(.13);
    const active = () => M.spotterState.blueFlagAhead || Boolean(M.spotterState.blueFlagFor);
    expect(active()).toBe(true);
    M.triggerVsc(12);
    expect(active()).toBe(false); // before the next physics sample
    tick();
    expect(active()).toBe(false);
    expect(c.blueFlagTimer).toBe(0);
    M.vsc.remainingSec = DT;
    run(.16);
    expect(M.vsc.active).toBe(false);
    expect(M.pollSpotterEvent()?.code).toBe(leader === "player" ? "blue_flag" : "blue_flag_player");
  });

  it.each(["player", "rival"])("waits for the %s to leave the yellow zone before yielding", leader => {
    const { M, p, c, tick } = pair(leader);
    // The front car has cleared the scene. Only the car behind is still under yellow.
    M.setRescueCaution({ level: 1, s: p.s - (leader === "player" ? 11 : 20) });
    tick();
    expect(M.isYellowAt(c.s)).toBe(leader === "rival");
    expect(M.isYellowAt(p.s)).toBe(leader === "player");
    expect(c.blueFlagTimer).toBe(0);
    expect(M.spotterState).toMatchObject({ blueFlagFor: "", blueFlagAhead: false });
    M.setRescueCaution({ level: 1, s: p.s + 240 });
    tick();
    expect(M.spotterState.blueFlagAhead || Boolean(M.spotterState.blueFlagFor)).toBe(true);
  });
});

describe("stewards", () => {
  const judged = (opts = {}) => {
    const list = [];
    const r = race({ laps: 5, cars: 4, stewards: "full", on: { onSteward: (d) => list.push(d) }, ...opts });
    return { ...r, list, mine: () => list.filter((d) => d.who === "player"), sec: () => r.M.stewards.secondsFor("player") };
  };

  it("warns twice, warns for the last time, and then adds five seconds for leaving the road", () => {
    const { run, p, mine, sec, M } = judged();
    run(6, steady(0.8));
    for (let i = 0; i < 4; i++) { p.off = true; run(0.6, steady(0.8)); p.off = false; run(1.5, steady(0.8)); }
    expect(mine().map((d) => d.seconds)).toEqual([0, 0, 0, 5]);
    expect(mine()[2].text).toMatch(/last warning/);
    expect(sec()).toBe(5);
    expect(M.getStandings().find((r) => r.isPlayer).penaltySec).toBe(5);
  });

  it("uses the count of the car itself when there is one", () => {
    const { tick, mine, run, p } = judged();
    run(4, steady(0.8));
    const sim = { count: 0, limits() { return { count: this.count, longestMs: 0 }; } };
    tick(null, sim);
    p.off = true; // the road says off, the car does not
    for (let k = 0; k < 400; k++) tick(null, sim);
    expect(mine()).toHaveLength(0);
    sim.count = 1;
    tick(null, sim);
    expect(mine()).toHaveLength(1);
  });

  it("adds five seconds for driving too fast under the safety car, once", () => {
    const { M, run, mine, sec } = judged({ slot: 1 });
    run(10, steady(0.9));
    M.triggerVsc(14);
    run(10, (p, m) => { p.v = m._vscSpeedAt(p.i) * 1.35; });
    expect(mine().filter((d) => d.seconds > 0).map((d) => d.reason)).toEqual(["delta"]);
    expect(sec()).toBe(5);
  });

  it("asks for a place won under yellow and fines whoever keeps it", () => {
    for (const giveBack of [true, false]) {
      const { M, run, mine, p, geom } = judged({ cars: 4, slot: 4 });
      run(12, steady(0.95));
      // One rival with nobody close to him, so that this pass is the only thing that happens
      const free = () => M.cars.find((q) => M.cars.every((o) => o === q || Math.abs(o.totalDist - q.totalDist) > 25));
      run(60, steady(0.95), free);
      const c = free();
      // Establish the order in green. Dropping behind under yellow would
      // make this an AI infringement and our subsequent pass a legal return.
      p.s = (c.s - 5 + geom.totalLen) % geom.totalLen;
      run(0.1, (q) => { q.v = c.v; q.lat = c.lat > 0 ? -3 : 3; });
      M.triggerVsc(20);
      run(3.5, (q, m) => { q.s = (c.s - 5 + geom.totalLen) % geom.totalLen; q.v = m._vscSpeedAt(q.i) * 0.98; });
      p.s = (c.s + 6) % geom.totalLen;
      run(1, (q, m) => { q.v = m._vscSpeedAt(q.i); });
      expect(mine().at(-1).text).toMatch(/Give the place back/);
      if (giveBack) run(6, (q) => { q.v = 5; });
      else run(16, (q, m) => { q.v = m.vsc.active ? m._vscSpeedAt(q.i) : 20; q.s = (c.s + 8) % geom.totalLen; });
      expect(mine().some((d) => d.reason === "yellow" && d.seconds === 5)).toBe(!giveBack);
    }
  });

  // Distances relative to the player. Put both cars on the last straight,
  // far enough into the race for normal stewardship to apply.
  const caution = ({ mode = "full", pits = false, on = {} } = {}) => {
    const r = race({ laps: 1, stewards: mode, pits, on: { onPlayerFlag() {}, ...on } });
    const { M, geom } = r;
    M.raceElapsedMs = 50_000;
    M.playerTotalDist = geom.totalLen - 40;
    M.playerPrevSpeed = 36;
    M.triggerVsc(20);
    const gaps = (...ahead) => {
      M.raceElapsedMs += DT * 1000;
      for (const [i, c] of M.cars.entries()) {
        c.totalDist = c.s = M.playerTotalDist + (ahead[i] ?? -100 - i * 20);
        c.v = 36;
      }
      M.stewards.step({ race: M, dt: DT });
    };
    return { ...r, gaps, decisions: M.stewards.list() };
  };

  it("lets the player take back a place from a yielding rival without owing it straight back", () => {
    const { M, gaps, decisions } = caution();
    gaps(-7);
    gaps(7);
    expect(M.cars[0].yieldTo).toBeGreaterThan(0);
    gaps(-3.2);
    expect(M.cars[0].yieldTo).toBe(0);
    expect(M.stewards.owes(0)).toBe(false);
    expect(decisions).toEqual([]);
    // A new overtake after the green flag is legal in either direction.
    M.vsc.active = false;
    gaps(8);
    gaps(-8);
    expect(M.cars[0].yieldTo).toBe(0);
    expect(decisions).toEqual([]);
  });

  it("gives the place back on either side without making the player break the virtual safety car limit", () => {
    for (const lat of [-3, 3]) for (const share of [0.9, 0.95]) for (let n = 1; n < 24; n++) {
      const { M, run, p, tick, geom, list } = judged({ laps: 3, level: 55 });
      M.cars.length = 1;
      const c = M.cars[0], s = geom.totalLen * n / 24;
      M.raceElapsedMs = 50_000;
      c.s = c.totalDist = s;
      c.v = M._vscSpeedAt(M.idxAt(s));
      c.lat = c.targetLat = lat > 0 ? -2.5 : 2.5;
      c.launchElapsed = 6;
      c.launchBite = 1;
      p.lat = lat;
      M.playerTotalDist = p.s = s + 7;
      M.playerHintIdx = M.idxAt(p.s);
      const legal = (q) => { q.v = share * M._vscSpeedAt(M.idxAt(q.s)); };
      tick(legal);
      M.triggerVsc(20);
      p.s = c.s - 6; // Simulate the change of order. Let the AI drive the return.
      tick(legal);
      expect(c.yieldTo).toBeGreaterThan(0);
      run(8, legal, () => !c.yieldTo);
      const where = `point ${n}/24, lane ${lat}, pace ${share}`;
      expect(M.playerTotalDist - c.totalDist, where).toBeGreaterThan(3);
      expect(c.yieldTo, where).toBe(0);
      expect(c.giveBackTimer, where).toBe(.5);
      expect(c.blueFlagTimer, where).toBe(0);
      expect(M.totalContacts, where).toBe(0);
      expect(list, where).toEqual([]);
    }
  });

  it("settles two passes separately when one place is returned and the other rival pits", () => {
    const { M, gaps, decisions } = caution();
    gaps(6, 14);
    gaps(-12, -5);
    expect([M.stewards.owes(0), M.stewards.owes(1)]).toEqual([true, true]);
    gaps(-7, 3.2);
    expect([M.stewards.owes(0), M.stewards.owes(1)]).toEqual([true, false]);
    M.cars[0].pitPhase = "entering";
    gaps(-9, 9);
    expect(M.stewards.owes(0)).toBe(false);
    M.vsc.active = false;
    gaps(-16, -4);
    expect(decisions.filter((d) => d.seconds)).toEqual([]);
    expect(decisions.filter((d) => /Give the place back/.test(d.text))).toHaveLength(2);
    expect(decisions.filter((d) => /Place given back/.test(d.text))).toHaveLength(1);
  });

  it("allows a fresh pass in green after a place was handed back in green", () => {
    const { M, gaps, decisions } = caution();
    gaps(7);
    gaps(-7);
    M.vsc.active = false;
    gaps(3.2);
    gaps(-6);
    M._playerFlag(1, M.raceElapsedMs);
    expect(decisions.map((d) => d.seconds)).toEqual([0, 0]);
    expect(decisions.at(-1).text).toMatch(/Place given back/);
  });

  it("lets a rival stop waiting for a player who pits, without penalizing pit lane passes", () => {
    const { M, gaps, decisions } = caution({ pits: true });
    gaps(-7);
    gaps(7);
    expect(M.cars[0].yieldTo).toBeGreaterThan(0);
    M._pitPath.playerAt = 10;
    gaps(8);
    expect(M.cars[0].yieldTo).toBe(0);
    gaps(-7);
    M._pitPath.playerAt = NaN;
    gaps(-9);
    expect(decisions).toEqual([]);
  });

  it("sets the safety car pace to the next car beyond the one giving the place back", () => {
    const { M, gaps } = caution();
    Object.assign(M.sc, { on: true, clock: 8, s: 100, v: 30 });
    gaps(-6, 25);
    gaps(6, 25);
    const [yielding, next] = M.cars;
    yielding.v = 15;
    next.v = 12;
    expect(yielding.yieldTo).toBeGreaterThan(0);
    const pace = () => M.sc.paceFor(null, M.playerTotalDist, M.playerPrevSpeed, M.idxAt(M.playerTotalDist));
    const target = pace();
    yielding.pitPhase = "entering";
    expect(pace()).toBe(target);
    next.pitPhase = "entering";
    expect(pace()).toBeGreaterThan(target);
  });

  it("settles an outstanding yellow before either driver is classified, including a close return at the line", () => {
    for (const playerPassed of [true, false]) for (const returned of [false, true]) {
      const classified = [];
      const { M, gaps, decisions } = caution({ on: { onClassified: (r) => classified.push([r.id, r.penaltySec]) } });
      const c = M.cars[0];
      gaps(playerPassed ? 6 : -6);
      gaps(playerPassed ? -6 : 6);
      const playerFirst = playerPassed !== returned;
      M.raceElapsedMs = 51_000;
      const playerFlag = () => {
        M._playerLapsDone = M.playerLap;
        M.playerTotalDist = M.geom.totalLen;
        M._playerFlag(M.playerLap, M.raceElapsedMs);
      };
      const carFlag = () => {
        c.totalDist = M.geom.totalLen;
        M._completeCarLap(c, M.raceElapsedMs);
      };
      M.playerTotalDist = c.totalDist = M.geom.totalLen - (returned ? 0.5 : 6);
      (playerFirst ? playerFlag : carFlag)();
      expect(classified[0]).toEqual([playerFirst ? "player" : c.id, returned ? 0 : 5]);
      expect(M.stewards.owes(0)).toBe(false);
      expect(c.yieldTo).toBe(0);
      M.raceElapsedMs += 200;
      (playerFirst ? carFlag : playerFlag)();
      expect(decisions.filter((d) => d.seconds)).toHaveLength(returned ? 0 : 1);
      expect(M.getStandings()[0].id).toBe(playerPassed ? c.id : "player");
    }
  });

  it("keeps warnings and disabled stewards non-punitive at the flag", () => {
    for (const mode of ["warnings", "off"]) {
      const { M, gaps, decisions } = caution({ mode });
      gaps(6);
      gaps(-6);
      M._playerFlag(1, M.raceElapsedMs);
      expect(M.stewards.owes(0)).toBe(false);
      expect(M.stewards.secondsFor("player")).toBe(0);
      if (mode === "off") expect(decisions).toEqual([]);
      else expect(decisions.at(-1).text).toMatch(/warning/);
    }
  });

  it("fines a hard hit from behind that cost the other one more than a second, not a touch and not a victim", () => {
    const { M, run, mine, sec } = judged();
    run(8, steady(0.7));
    M.stewards.contact({ front: 0, back: -1, approach: 3 });
    M.cars[0].spinTimer = 1.5;
    run(7, steady(0.7));
    expect(sec()).toBe(0);
    M.stewards.contact({ front: 0, back: -1, approach: 6 });
    M.cars[0].spinTimer = 2; M.cars[0].v = 5;
    run(7, steady(0.7));
    expect(mine().at(-1)).toMatchObject({ reason: "contact", seconds: 5 });
    // Pushed off the road: that does not count against him
    const n = mine().length;
    M.stewards.contact({ front: -1, back: 1, approach: 3 });
    run(1, (p) => { p.off = true; });
    expect(mine()).toHaveLength(n);
  });

  it("does not take the slow lap home for time lost through a hit", () => {
    const { M, run, list } = judged();
    run(8, steady(0.7));
    M.stewards.contact({ front: 0, back: 1, approach: 6 }); // just before the flag
    M.cars[0].finished = M.cars[1].finished = true;
    run(7, steady(0.7));
    M.stewards.contact({ front: 0, back: 1, approach: 6 }); // and on the way home
    run(7, steady(0.7));
    expect(list.filter((d) => d.reason === "contact")).toEqual([]);
  });

  it("finds nothing in ten clean laps, and treats the rivals by the same rules", () => {
    DT = 1 / 100; // ten laps are long
    const { M, run, mine, list } = judged({ laps: 12, cars: 4 });
    run(900, steady(0.93), () => M.playerLap > 10);
    DT = 1 / 400;
    expect(M.playerLap).toBeGreaterThan(10);
    expect(mine()).toEqual([]);
    expect(list.filter((d) => d.seconds > 0)).toEqual([]);
    M.stewards._watchEdge(0, M.stewards.rivals[0], true, 30, 0.3, M.raceElapsedMs / 1000);
    expect(list.at(-1)).toMatchObject({ who: M.cars[0].id, reason: "limits" });
  });

  it("only warns where it was asked to, and is silent when it is off", () => {
    const soft = judged({ stewards: "warnings" }), off = judged({ stewards: "off" });
    for (const r of [soft, off]) {
      r.run(4, steady(0.8));
      for (let i = 0; i < 5; i++) { r.p.off = true; r.run(0.6, steady(0.8)); r.p.off = false; r.run(1.5, steady(0.8)); }
      expect(r.sec()).toBe(0);
    }
    expect(soft.mine().length).toBeGreaterThan(2);
    expect(off.list).toHaveLength(0);
    expect(race({ level: 10, on: { onSteward() {} } }).M.stewards.mode).toBe("warnings");
    expect(race({ level: 60, on: { onSteward() {} } }).M.stewards.mode).toBe("full");
    expect(race({ level: 60 }).M.stewards.mode).toBe("off");
  });
});

describe("the pit lane", () => {
  const at = (along, z = layout.pitLane.boxZ) => {
    const { base, th0, fwdOut } = layout.pitLane;
    return [base[0] + th0[0] * along + fwdOut[0] * z, base[1], base[2] + th0[2] * along + fwdOut[2] * z];
  };

  it("keeps the player's box free and never lets a rival drive through him", () => {
    const box = layout.pitLane.playerBox;
    const beyond = layout.pitLane.boxes.at(-1);
    const sIn = race({ laps: 6, cars: 8, pits: true }).M.geom.cumS[layout.pitLane.entryTrackIdx];
    const yaw = Math.atan2(layout.pitLane.th0[0], layout.pitLane.th0[2]);
    const runWithPlayerAt = (z) => {
      const { M, state } = race({ laps: 6, cars: 8, pits: true });
      for (const c of M.cars) expect(c.pitBox.isPlayer).toBe(false);
      const c = M.cars[0];
      M.cars = [c];
      c.pitBox = beyond; c.pitBoxAlong = beyond.along;
      c.plannedPitLap = 1;
      c.s = sIn - 120; c.totalDist = c.s; c.v = 40; c.passedHalf = true;
      Object.assign(state, { pos: at(box.along, z), linVel: [0, 0, 0], speed: 0 });
      state.quat = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
      let nearest = Infinity, nearestBeside = Infinity, waited = 0, passed = false;
      for (let k = 0; k < 400 * 60 && !passed; k++) {
        M.stepPhysics(DT, null, state, false, 0);
        if (c.pitPhase === "track") { if (c.pitStops) passed = true; continue; }
        const dx = c.pos[0] - state.pos[0], dz = c.pos[2] - state.pos[2], { th0 } = layout.pitLane;
        const along = Math.abs(dx * th0[0] + dz * th0[2]), side = Math.abs(dx * th0[2] - dz * th0[0]);
        if (along < 4.2) nearest = Math.min(nearest, side);
        if (along < 2.2) nearestBeside = Math.min(nearestBeside, side);
        if (c.pitPhase === "entering" && c.v < 0.2) waited += DT;
      }
      return { nearest, nearestBeside, waited, passed };
    };
    // Player standing in Box #27 -> rival passes cleanly via the parallel fast lane
    // (pull-in toward the next box on short dev4 begins once past the player's nose)
    const inBox = runWithPlayerAt(layout.pitLane.boxZ);
    expect(inBox.passed).toBe(true);
    expect(inBox.waited).toBeLessThan(0.25);
    expect(inBox.nearestBeside).toBeGreaterThan(3.4);
    // Player parked in the fast lane -> rival waits, then steers safely around
    const inLane = runWithPlayerAt(layout.pitLane.laneZ);
    expect(inLane.passed).toBe(true);
    expect(inLane.waited).toBeGreaterThan(5);
    expect(inLane.nearest).toBeGreaterThan(1.75);
  });

  it("keeps the player's limiter off the car that stops ahead of him", () => {
    const pit = new PitLaneManager(layout.pitLane, { serviceEnabled: true });
    pit.step(DT, { pos: at(layout.pitLane.limitInAlong + 6), speed: 22 });
    const raw = () => pit.filterInputs({ steer: 0, throttle: 1, brake: 0 }, 22);
    expect(raw().brake).toBeLessThan(0.1);
    pit.setCarAhead({ gapM: 12, speed: 0 });
    expect(raw()).toMatchObject({ throttle: 0 });
    expect(raw().brake).toBeGreaterThan(0.9);
    pit.setCarAhead(null);
    expect(raw().brake).toBeLessThan(0.1);
  });

  it("a car out of the pits keeps to its side, and the one at full speed goes past it", () => {
    const { M, p, tick, geom } = race({ laps: 5, cars: 3, pits: true });
    M.cars = M.cars.slice(0, 2);
    const [slow, fast] = M.cars, out = layout.pitLane.sideOut;
    let top = 0; // the fastest place of the circuit
    for (let i = 0; i < geom.S; i++) if (fast.plan[i] > fast.plan[top]) top = i;
    const exit = (geom.cumS[top] - 25 + geom.totalLen) % geom.totalLen, back = (exit - 60 + geom.totalLen) % geom.totalLen;
    let least = Infinity, past = false;
    p.s = (exit + geom.totalLen / 2) % geom.totalLen;
    for (const c of M.cars) c.lap = 2;
    Object.assign(slow, { s: exit, lat: out * 4.5, targetLat: out * 4.5, v: 22, rejoin: 400, pitPhase: "track" });
    Object.assign(fast, { s: back, lat: 0, targetLat: 0, v: fast.plan[M.idxAt(back)] });
    const gap = () => { let d = fast.s - slow.s; if (d > geom.totalLen / 2) d -= geom.totalLen; if (d < -geom.totalLen / 2) d += geom.totalLen; return d; };
    for (let k = 0; k < 6 / DT && !past; k++) {
      tick(() => { p.v = 0; });
      slow.v = Math.min(slow.v, 24); // tyres still cold
      if (Math.abs(gap()) < 4.6) least = Math.min(least, Math.abs(fast.lat - slow.lat));
      past = gap() > 8;
    }
    expect(past).toBe(true);
    expect(slow.lat * out).toBeGreaterThan(3); // he stayed on his side
    expect(least).toBeGreaterThan(2);
    expect([slow.damage, fast.damage]).toEqual([0, 0]);
  });
});

describe("the season", () => {
  const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), size: () => (m.get(SEASON_KEY) ?? "").length }; };
  const result = (order, { grid = 5, retired = [], fast = null } = {}) => order.map((id, i) => ({
    id: id === "me" ? "__player__" : id, isPlayer: id === "me", pos: i + 1, gridSlot: id === "me" ? grid - 1 : i, retired: retired.includes(id), bestLapMs: id === fast ? 80_000 : 90_000 + i,
  }));

  it("adds up like a table worked out by hand, and is still there after a reload", () => {
    const storage = memory(), s = new Season({ storage });
    const [a, b, c, d, e, f, g] = s.field();
    expect(s.field()).toHaveLength(7);
    s.open({ period: 100, circuit: "One" });
    s.setGoal({ type: "beat", rival: a });
    const first = s.record({ rows: result([b, "me", a, c, d, e, f, g], { fast: "me" }) });
    expect(first).toMatchObject({ round: 1, place: 2, points: 19, counted: true, triesLeft: 2 });
    expect(first.goal.done).toBe(true);
    s.open({ period: 101, circuit: "Two" });
    s.record({ rows: result(["me", a, b, c, d, e, g, f], { fast: a, retired: [f] }) });

    const again = new Season({ storage }), view = again.open({ period: 101, circuit: "Two" });
    const points = Object.fromEntries(view.table.map((r) => [r.isPlayer ? "me" : r.id, r.points]));
    expect(points).toEqual({ me: 18 + 1 + 25, [b]: 25 + 15, [a]: 15 + 18 + 1, [c]: 12 + 12, [d]: 10 + 10, [e]: 8 + 8, [f]: 6 + 0, [g]: 4 + 6 });
    expect(view.table.map((r) => r.pos)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(view).toMatchObject({ round: 2, place: 1, goalsDone: 1, triesLeft: 2 });
    expect(view.table.find((r) => r.id === a)).toMatchObject({ aheadOf: 2, behind: 0 });
    expect(view.table.find((r) => r.id === b)).toMatchObject({ aheadOf: 1, behind: 1 });
    expect(storage.size()).toBeLessThan(4000);
  });

  it("counts the best of three tries and works out missed rounds, the same every time", () => {
    const storage = memory(), s = new Season({ storage }), field = s.field();
    const at = (place) => { const o = field.slice(); o.splice(place - 1, 0, "me"); return result(o); };
    s.open({ period: 7 });
    expect(s.record({ rows: at(4) })).toMatchObject({ points: 12, improved: true, triesLeft: 2 });
    expect(s.record({ rows: at(6) })).toMatchObject({ points: 12, improved: false, triesLeft: 1 });
    expect(s.record({ rows: at(2) })).toMatchObject({ points: 18, improved: true, triesLeft: 0 });
    expect(s.record({ rows: at(1) })).toMatchObject({ points: 18, counted: false });
    const v = s.open({ period: 10 });
    expect(v.rounds.map((r) => r.state)).toEqual(["done", "missed", "missed", "open", "ahead", "ahead"]);
    const other = new Season({ storage: memory() });
    other.open({ period: 7 });
    other.record({ rows: at(2) });
    expect(other.open({ period: 10 }).table).toEqual(v.table.map((r) => ({ ...r, ...pick(other.view().table.find((q) => q.id === r.id)) })));
    const perRound = POINTS.slice(0, 7).reduce((x, y) => x + y, 0) + 1;
    const scored = v.table.reduce((x, r) => x + r.points, 0);
    expect(scored).toBeLessThanOrEqual(POINTS.reduce((x, y) => x + y, 0) + 1 + 2 * perRound);
    // Six rounds are over: the old season is remembered and a new one starts
    const next = s.record({ period: 14, rows: at(3) });
    expect(next.view).toMatchObject({ season: 2, round: 1 });
    expect(next.view.old).toHaveLength(1);
  });
  const pick = (r) => ({ aheadOf: r.aheadOf, behind: r.behind });

  it("survives broken data and a browser that keeps nothing", () => {
    expect(new Season({ storage: { getItem: () => "{nonsense", setItem() {} } }).view().table).toHaveLength(8);
    const s = new Season({ storage: { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } } });
    s.open({ period: 3 });
    expect(s.record({ rows: result([...s.field(), "me"]) }).place).toBe(8);
    expect(periodOf({ nextRotationMs: 4 * ROUND_MS })).toBe(periodOf({ nowMs: 3.5 * ROUND_MS }));
  });
});

describe("the radio", () => {
  it("has one sound clip for every urgent line, and those lines are the ones that are spoken", () => {
    const said = [...spoken.CAR_LEFT_LINES, ...spoken.CAR_RIGHT_LINES, ...spoken.CLEAR_LEFT_LINES, ...spoken.CLEAR_RIGHT_LINES, spoken.THREE_WIDE_LINES[0], spoken.YELLOW_LINES[0], spoken.FINAL_LAP_LINES[0]];
    expect(Object.keys(URGENT_LINES)).toHaveLength(24);
    for (const text of said) expect(clipIdFor(text)).not.toBe("");
    expect(new Set(Object.values(URGENT_LINES).map(([text]) => text)).size).toBe(24);
    const played = [], fetched = [];
    const dir = new RaceEngineerDirector({ enabled: true, voiceEnabled: true, fetchImpl: (...a) => { fetched.push(a); return new Promise(() => {}); }, voiceClips: { play: (id, side) => { played.push([id, side]); return true; } } });
    dir.submitSpotterEvent({ code: "car_left", message: "Car left." }, 10);
    expect(played).toEqual([["car_left_1", -1]]);
    expect(fetched).toHaveLength(0);
  });

  it("gives advice once, and again only when it has got worse", () => {
    const heard = [];
    const dir = new RaceEngineerDirector({ enabled: true, onRadio: (m) => heard.push(m) });
    const drive = (from, to, temp) => { for (let t = from; t < to; t += 0.1) dir.update(t, { speed: 40, inRace: true, tireTempRL: temp, tireTempRR: temp, tireTempFL: 90, tireTempFR: 90, raceElapsedSec: t }); };
    drive(20, 300, 112);
    expect(heard.filter((m) => /rear/i.test(m))).toHaveLength(1);
    drive(300, 420, 119);
    const rear = heard.filter((m) => /rear/i.test(m));
    expect(rear).toHaveLength(2);
    expect(rear[0]).not.toBe(rear[1]);
  });

  it("says nothing about tyres it does not know and nothing about stops in a short race", () => {
    const dir = new RaceEngineerDirector({ enabled: true });
    expect(dir.query("tires", { tireTempFL: 90, tireTempFR: 90, tireTempRL: 92, tireTempRR: 92 }, 1).message).not.toMatch(/%/);
    expect(dir.query("tires", { tireWear: 0.6, totalLaps: 3 }, 3).message).not.toMatch(/stop/);
    // Race length alone cannot say how much time remains to recover a stop.
    const worn = dir.query("tires", { tireWear: 0.6, totalLaps: 10 }, 5).message;
    expect(worn).toMatch(/40% left/);
    expect(worn).not.toMatch(/stop would pay/);
    expect(dir.query("tires", { tireWear: 0.6, totalLaps: 10, lapsRemaining: 6, pitLossSec: 20 }, 6).message).toMatch(/4\.0 seconds per lap/);
    expect(dir.query("pit", { pitLossSec: 18, totalLaps: 3 }, 7).message).toMatch(/this short/);
  });

  it("never tells the player that the field is adapting to him", () => {
    const text = readFileSync(new URL("../public/js/ai-race.js", import.meta.url), "utf8").match(/onRadio\?\.\([^;]*/g).join(" ");
    expect(text).not.toMatch(/difficult|adapt|pace of the field|matching your/i);
  });

  it("tells the player on each lap how he stands, with different words each time", () => {
    const heard = [];
    const { run, M } = race({ laps: 6, on: { onRadio: (m, src) => { if (src === "engineer") heard.push(m); } } });
    run(300, steady(0.9), () => M.playerLap > 5);
    expect(heard.length).toBeGreaterThanOrEqual(3);
    expect(new Set(heard.map((m) => m.replace(/\d+(\.\d+)?/g, "#"))).size).toBe(heard.length);
  });

  it("knows the author's time of a circuit well enough", () => {
    expect(authorMs(track, race().geom) / 1000).toBeGreaterThan(20);
  });
});
