import { expect, it } from "vitest";
import { RaceReport } from "../public/js/race-report.js";

function fixture() {
  const log = new RaceReport();
  log.reset();
  const wear = [.12, .27, .46, .31];
  const state = { quat: [0, 0, 0, 1], wheels: [-1, 1, -1, 1].map(x => ({ pos: [x, 0, 0] })) };
  const sim = { tireWear: i => wear[i], energy: () => .6472 };
  const decisions = [{ who: "player", lap: 2, reason: "pit_speed", timeSec: 78.5, seconds: 5, text: "private" }];
  const rows = [
    { isPlayer: true, id: "private", name: "private", pos: 2, gridSlot: 4, lapsDone: 3, bestLapMs: 64350,
      pitStops: 2, penaltySec: 5, finishTimeMs: 214600, retired: false, compound: "H" },
    { id: "brenner", name: "private", pos: 1, gridSlot: 1, lapsDone: 3, pitStops: 1 },
  ];
  const race = { raceElapsedMs: 64350, playerLap: 1, wet: false, totalLaps: 3, tyreWearRate: 1,
    playerCompound: "S", stewards: { list: () => decisions } };
  return { log, sim, race, state, wear, rows, decisions };
}

it("preserves driver-side tyre order, two changes, time held in the box and the final flag", () => {
  const { log, sim, race, state, wear, rows, decisions } = fixture();
  log.lap(race, sim, state, 1, 64350);
  log.lap(race, sim, state, 1, 64350);
  for (const [lap, time, code] of [[2, 76000, "M"], [3, 165000, "H"]]) {
    race.raceElapsedMs = time;
    race.playerLap = lap;
    log.box(race, sim, state);
    race.playerCompound = code;
    race.raceElapsedMs += 2870;
    wear.fill(0);
    log.release(race, sim, state, { serviceDuration: 2.42, stoppedSeconds: 2.87 });
    log.release(race, sim, state, { serviceDuration: 2.42, stoppedSeconds: 2.87 });
    race.raceElapsedMs = lap === 2 ? 142000 : 214600;
    log.lap(race, sim, state, lap, lap === 2 ? 77650 : 72600, lap === 3);
  }
  log.box(race, sim, state);
  log.lap(race, sim, state, 4, 60000);
  const result = log.finish(race, rows, "track-sim-w5", false,
    { view: {season: 4, place: 3}, round: 2, points: 25, counted: false, triesLeft: 0 });
  log.reset();
  rows[0].pos = 8;
  decisions[0].seconds = 0;
  expect(result.laps.map(r => r.lapMs)).toEqual([64350, 77650, 72600]);
  expect(result.laps[0].tyreLifePct).toEqual({ FL: 73, FR: 88, RL: 69, RR: 54 });
  expect(result.laps[2].tyreLifePct).toEqual({ FL: 100, FR: 100, RL: 100, RR: 100 });
  expect(result.services.map(r => [r.before.compound, r.after.compound])).toEqual([["S","M"],["M","H"]]);
  expect(result.services[0]).toMatchObject({ lap: 2, workMs: 2420, holdMs: 450, before: { batteryPct: 64.72 } });
  expect(result.interruptedService).toBeNull();
  expect(result.stoppedAtMs).toBeNull();
  expect(result.classification[0]).toMatchObject({ driver: "player", position: 2, grid: 5, stops: 2, penaltySec: 5 });
  expect(result.decisions[0]).toEqual({ driver: "player", seconds: 5, lap: 2, reason: "pit_speed", atMs: 78500 });
  expect(result.season).toMatchObject({ number: 4, round: 2, counted: false, bestRoundPoints: 25, position: 3, triesLeft: 0 });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(log.finish(race, rows, "new", false).laps).toHaveLength(0);
});

it("keeps a red flag during a wet stop separate from completed services", () => {
  const { log, sim, race, state, rows, decisions } = fixture();
  race.wet = true;
  race.tyreWearRate = 0;
  log.box(race, sim, state);
  log.lap(race, sim, state, 1, 0);
  log.redFlag(race);
  decisions.push({ who: "player", seconds: 5, reason: "pit_speed" });
  race.raceElapsedMs += 3000;
  log.redFlag(race);
  log.release(race, sim, state, { stoppedSeconds: 4, serviceDuration: 3 });
  log.lap(race, sim, state, 1, 64200);
  const r = log.finish(race, rows, "rain", true);
  expect(r.laps).toHaveLength(0);
  expect(r.services).toHaveLength(0);
  expect(r.interruptedService.before).toMatchObject({ compound: "W", tyreLifePct: { FL: null, FR: null, RL: null, RR: null } });
  expect(r.redFlag).toBe(true);
  expect(r.stoppedAtMs).toBe(64350);
  expect(r.classification.every(row => row.classifiedTimeMs === null)).toBe(true);
  expect(r.decisions).toHaveLength(1);
  log.reset();
  expect(log.finish(race, rows, "reset", false).decisions).toHaveLength(2);
  expect(r.season).toBeNull();
});

it("keeps the crossing clock separate from adjusted times for both drivers", () => {
  const { log, race, rows } = fixture();
  Object.assign(rows[1], { finishTimeMs: 217000, penaltySec: 2 });
  const report = log.finish(race, rows, "dry", false);
  expect(report.classification).toMatchObject([
    { finishTimeMs: 214600, classifiedTimeMs: 219600, penaltySec: 5, position: 2 },
    { finishTimeMs: 217000, classifiedTimeMs: 219000, penaltySec: 2, position: 1 },
  ]);
  expect(rows[0].finishTimeMs).toBe(214600);
});

it("leaves untimed and retired cars out of the classified clock", () => {
  const { log, race, rows } = fixture();
  rows[0].retired = true;
  expect(log.finish(race, rows, "dry", false).classification.map(r => r.classifiedTimeMs)).toEqual([null, null]);
  Object.assign(rows[1], { finishTimeMs: 180775 });
  expect(log.finish(race, rows, "dry", false).classification[1].classifiedTimeMs).toBe(180775);
});
