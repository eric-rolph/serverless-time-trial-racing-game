import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { playerStopWindow, pitLoss, replacementTyres, stopSavings } from "../public/js/pit-strategy.js";
import { CAR, tyreCondition } from "../public/js/rival-pace.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const { pitLane } = buildWorldLayout(new Uint8Array(bytes));
const soft = { compound: "S", paceMs: 120000, paceSens: -0.8, tireWear: 0.55 };

function race() {
  const settings = { laps: 10, gridSize: 4, skillMode: "club", level: 45, seed: 3, failures: false };
  const race = new AIRaceManager(track, { pitLane });
  race.setupRace(buildLocalFallbackGrid(settings), settings);
  race.goGreen();
  const [car, other] = race.cars;
  const s = race._pitPath.sIn - 200;
  Object.assign(car, soft, { lap: 4, s, totalDist: 3 * race.geom.totalLen + s, v: 40, plannedPitLap: 4, launchElapsed: 5 });
  race._playerWears = true;
  race.tyreWearRate = 0.15 / race._pitPath.lapLoad;
  return { race, car, other };
}

describe("driver tyre window", () => {
  const event = { playerLap: 1, totalLaps: 10, playerTotalDist: -12, tyreWearRate: 2,
    _pitPath: { sIn: 950, lapLoad: .05 }, geom: { totalLen: 1000 } };
  it("predicts degradation from the current set and accounts for the replacement", () => {
    expect(playerStopWindow(event, 0, "M", "M")).toEqual({ start: 7, end: 9, another: false });
    expect(playerStopWindow(event, .71, "M", "S")).toEqual({ start: 1, end: 1, another: true });
    expect(playerStopWindow(event, 0, "W", "W")).toEqual({ finish: true });
    expect(playerStopWindow({ ...event, _pitPath: null }, .91, "S", "M")).toBeNull();
  });
  it("counts a partial lap, skips missed entries and closes before the flag", () => {
    const now = { ...event, playerLap: 4, playerTotalDist: 3900 };
    expect(playerStopWindow(now, .86, "M", "H").start).toBe(4);
    expect(playerStopWindow({ ...now, playerTotalDist: 3980 }, .86, "M", "H").start).toBe(5);
    expect(playerStopWindow({ ...now, playerTotalDist: 8980, playerLap: 9 }, .86, "M", "H")).toEqual({ closed: true });
  });
});

describe("the engineer behind the same car for two laps", () => {
  const earlyStop = /stop first|early stop/i;
  const attack = /brake late|fresher/i;
  function advice(wear, { rival = .30, stopped = false, rate = 2, before, configure } = {}) {
    const { race: r, car } = race();
    r.playerPosInit = true;
    r.playerPrevSpeed = 40;
    r.playerTotalDist = 3 * r.geom.totalLen;
    r._spotterLeftClearHold = r._spotterRightClearHold = 1;
    car.s = 44;
    car.totalDist = r.playerTotalDist + car.s;
    r.tyreWearRate = rate;
    car.tireWear = rival;
    r.playerPitStops = Number(stopped);
    r.getStandings = () => [
      { id: car.profile.id, code: car.profile.code, gapSec: 0 },
      { isPlayer: true, gapSec: 1.1 },
    ];
    const calls = [];
    r.onRadio = message => calls.push(message);
    before?.(r);
    r._afterPlayerLap(2, 120000, { tireWear: () => .1 });
    const sim = { tireWear: i => wear[i] };
    configure?.(r, car, sim);
    const lastCall = r._stuckToldMs;
    r._afterPlayerLap(3, 120000, sim);
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toMatch(/stop|brake late|fresher/i);
    if (configure || before) expect(r._stuckToldMs).toBe(lastCall);
    return calls[1];
  }
  it.each([0, 1, 2, 3])("considers a worn tyre at wheel %i for the undercut", i => {
    const wear = [.08, .08, .08, .08];
    wear[i] = .80;
    expect(advice(wear)).toMatch(earlyStop);
  });
  it("does not recommend braking late on worn fronts or repeat a spent stop opportunity", () => {
    const wear = [.80, .75, .08, .25];
    expect(advice(wear)).toMatch(earlyStop);
    expect(advice(wear, { stopped: true, rival: .99 })).not.toMatch(/stop|brake late|fresher/i);
    expect(advice([.24, .12, .08, .10])).not.toMatch(attack);
  });
  it("uses the current set at normal wear rate and declines incomplete or disabled data", () => {
    expect(advice([.08, .13, .08, .10], { rate: 1 })).toMatch(attack);
    expect(advice([.08, .13, .08, .10], { rate: 0 })).not.toMatch(attack);
    for (const unavailable of [undefined, NaN, -1, 2]) {
      expect(advice([.08, unavailable, .08, .10])).not.toMatch(/stop|brake late|fresher/i);
      expect(advice([.08, .13, .08, .10], { configure: (_, c) => c.tireWear = unavailable })).not.toMatch(attack);
    }
  });
  it.each([
    ["local yellow", r => r.spotterState.yellowAhead = true],
    ["rescue just beyond the rival", r => { r._rescueLevel = 1; r._rescueS = 180; }],
    ["safety car", r => r.sc.on = true],
    ["VSC active", r => r.vsc.active = true],
    ["VSC ended on this lap", r => r._lapHadVsc = true],
    ["spotter busy", r => r.spotterState.carRight = true],
    ["overlap before a spotter update", (r, c) => c.totalDist = r.playerTotalDist + 4],
    ["app veto", r => r.canCoachPass = () => false],
    ["player in pit lane", r => r._pitPath.playerAt = 0],
    ["rival committed to stop", (_, c) => c.pitComing = "strategy"],
    ["rival entering pits", (_, c) => c.pitPhase = "entering"],
    ["rival rejoining", (_, c) => c.rejoin = 20],
    ["lost front wheel", (_, c, sim) => sim.partFlags = () => 1024],
    ["repair required", (_, c, sim) => sim.damage = () => .5],
  ])("withholds attack and undercut calls during %s", (_, configure) => {
    for (const front of [.13, .80]) {
      expect(advice([front, .10, .08, .10], { rate: 1, configure })).not.toMatch(/stop first|early stop|brake late|fresher/i);
    }
  });
  it("does not count a neutralized previous lap as another lap stuck behind a rival", () => {
    expect(advice([.8, .1, .1, .1], { before: r => r._lapHadVsc = true })).not.toMatch(earlyStop);
  });
  it("does not recommend a stop without a usable pit route", () => {
    expect(advice([.8, .1, .1, .1], { configure: r => r._pitPath = null })).not.toMatch(earlyStop);
  });
});

describe("rival pit calls", () => {
  it("prices all later windows against an independent sum of both stints", () => {
    const laps = 6, load = 0.15, green = 12, now = 9;
    const stint = (compound, start, count) => {
      let sec = 0;
      const tyre = CAR.compounds[compound];
      for (let i = 0; i < count; i++) {
        const wear = Math.min(1, start + (i + 0.5) * load * tyre.wear);
        sec += soft.paceMs / 1000 * Math.sqrt(tyre.grip * tyreCondition(wear)) ** soft.paceSens;
      }
      return sec;
    };
    const stop = i => stint("S", soft.tireWear, i) + (i ? green : now) + stint("M", 0, laps - i);
    const gain = stopSavings(soft, laps, load, green, now);
    expect(gain.stay).toBeCloseTo(stint("S", soft.tireWear, laps) - stop(0), 9);
    expect(gain.delay).toBeCloseTo(Math.min(...[1, 2, 3, 4, 5].map(stop)) - stop(0), 9);
    expect(gain.delay).toBeGreaterThan(0);
    expect(stopSavings(soft, laps, load, green, green).delay).toBeLessThan(0);
    expect(stopSavings(soft, laps, load, green, now + 4).delay).toBeLessThan(0);
    expect(stopSavings({ ...soft, tireWear: 1 }, 1, load, green, green).stay).toBeLessThan(0);
  });

  it("discounts only the time still under caution after reaching the entry", () => {
    const cost = seconds => pitLoss(pitLane, 5000, 100, 140, 0.62, seconds);
    const full = cost(30), partial = cost(3), ending = cost(-1);
    expect(full.green).toBe(ending.green);
    expect(full.now).toBeLessThan(partial.now);
    expect(partial.now).toBeLessThan(ending.now);
    expect(ending.now).toBe(ending.green);
  });

  it("keeps fresh tyres instead of copying a repair, but covers when a change pays", () => {
    const { race: r, car } = race();
    r.playerPitStops = 1;
    Object.assign(car, { reactiveCoverLap: 4, tireWear: 0 });
    expect(r._pitReason(car, 200)).toBe("");
    expect(car.pitChecked).toBe(4);
    car.tireWear = 0.98;
    expect(r._pitReason(car, 190)).toBe(""); // same approach
    car.lap = 5;
    expect(r._pitReason(car, 200)).toBe("cover");
    car.lap = 9;
    expect(r._pitReason(car, 200)).toBe("");
    r.totalLaps = 5;
    car.lap = 4;
    car.plannedPitLap = 0;
    expect(r._pitReason(car, 200)).toBe("");
  });

  it("reconsiders a green approach once under caution while there is room to turn in", () => {
    const { race: r, car } = race();
    expect(r._pitReason(car, 220)).toBe("");
    expect(r.triggerVsc(20)).toBe(true);
    expect(r._pitReason(car, 200)).toBe("vsc");
    expect(car.pitChecked).toBe(-4);
    car.pitChecked = 4;
    expect(r._pitReason(car, 30)).toBe("");
    r.vsc.ending = true;
    expect(r._pitReason(car, 200)).toBe("");
    car.damage = 0.4;
    expect(r._pitReason(car, 30)).toBe("damage");
    car.damage = 0;
    r.wet = true;
    expect(r._pitReason(car, 30)).toBe("weather");
    car.compound = "W";
    expect(r._pitReason(car, 30)).toBe("");
    r.wet = false;
    expect(r._pitReason(car, 30)).toBe("weather");
    r._leaderHome = true;
    expect(r._pitReason(car, 30)).toBe("");
    r.phase = "red";
    expect(r._pitReason(car, 30)).toBe("red");
    expect(["S", "M", "H", "W"].map(c => replacementTyres(c, false))).toEqual(["M", "S", "S", "M"]);
    expect(replacementTyres("S", true)).toBe("W");
  });

  it("ignores a VSC that will expire on the approach and a safety car already restarting", () => {
    const { race: short, car: far } = race();
    expect(short.triggerVsc(5)).toBe(true);
    expect(short._pitReason(far, 220)).toBe("");

    const { race: r, car } = race();
    r.cars = [car];
    r._ghostPlayer = true;
    r.raceElapsedMs = 180000;
    expect(r.callSafetyCar()).toBe(true);
    // At the requested gap, paceFor returns the safety car's actual speed.
    r.sc.s = car.s + 15 + 0.45 * car.v;
    r.sc.v = 18;
    expect(r._pitReason(car, 200)).toBe("vsc");
    car.pitChecked = 0;
    r.sc.going = true;
    expect(r._pitReason(car, 200)).toBe("");
  });

  it("lets an earlier box clear before a later one, and forgets cars already gone", () => {
    const { race: r, car, other } = race();
    car.tireWear = 0.95;
    // Earlier box does NOT delay a car passing in the parallel FIA fast lane
    Object.assign(other, { pitComing: "strategy", pitBoxAlong: car.pitBoxAlong - 10, s: car.s + 8, v: 40 });
    expect(r._pitDelay(car, 5)).toBe(0);
    // Sharing the same box DOES defer the stop until it clears
    other.pitBoxAlong = car.pitBoxAlong;
    expect(r._pitDelay(car, 5)).toBeGreaterThan(4);
    expect(r._pitReason(car, 200)).toBe("");
    car.pitChecked = 0;
    other.pitComing = "";
    expect(r._pitDelay(car, 5)).toBe(0);
    expect(r._pitReason(car, 200)).toBe("strategy");
    Object.assign(other, { pitPhase: "pitting", pitAt: 40, pitTimer: 3 });
    expect(r._pitDelay(car, 1)).toBeGreaterThan(0);
    expect(r._pitDelay(car, 6)).toBe(0);
    other.pitBoxAlong = car.pitBoxAlong + 12;
    expect(r._pitDelay(car, 1)).toBe(0);
  });

  it("uses the laps this driver can finish before the leader takes the flag", () => {
    const { race: r, car, other } = race();
    car.tireWear = 1;
    car.lap = 8;
    car.totalDist = 7 * r.geom.totalLen + car.s;
    other.totalDist = car.totalDist + r.geom.totalLen + 10;
    expect(r._pitReason(car, 200)).toBe(""); // only one more lap
    other.totalDist = car.totalDist - 10;
    car.pitChecked = 0;
    expect(r._pitReason(car, 200)).toBe("strategy"); // two more laps
  });

  it.each(["parked", "approaching"])("brakes behind a car %s at the first box and follows it out", (phase) => {
    const { race: r, car: leader, other: follower } = race();
    r.cars = [leader];
    r._alone = true;
    const { boxes, entryPts, mouthInAlong, waypoints } = pitLane;
    const path = r._pitPath;
    const mouth = entryPts.length - 1;
    const along = boxes[0].along - 0.6;
    const at = path.cum[mouth] + along - mouthInAlong;
    const prog = mouth + (at - path.cum[mouth]) / (path.cum[mouth + 1] - path.cum[mouth]);
    const state = { pos: [...track.center[0]], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
    Object.assign(leader, { pitBox: boxes[0], pitBoxAlong: boxes[0].along });
    if (phase === "parked") {
      Object.assign(leader, { pitPhase: "pitting", pitTimer: 3, pitAt: at, pitProg: prog, pitPrevAlong: along, v: 0 });
    } else {
      Object.assign(leader, { pitComing: "strategy", pos: [...waypoints[0]], s: path.sIn - 0.2, v: 31 });
      for (let k = 0; k < 290; k++) r.stepPhysics(1 / 400, null, state, false, 0);
    }
    r.cars.push(follower);
    Object.assign(follower, { pitComing: "strategy", pitBox: boxes[0], pitBoxAlong: boxes[0].along,
      pos: [...waypoints[0]], s: path.sIn - 0.2, v: 31, lap: 4, launchElapsed: 5 });
    let closest = Infinity, serviceSpeed = null, worstSpeed = 0, serviced = 0, drift = 0;
    const seen = new Map();
    // Two services plus queue and launch time, and the measured route. The
    // double stack now travels two long approaches instead of two 44 m ones.
    const deadline = 13 + path.len / pitLane.speedLimitMps;
    for (let k = 0; k < 400 * deadline; k++) {
      r.stepPhysics(1 / 400, null, state, false, 0);
      if (leader.pitPhase === "track" && follower.pitPhase === "track") break;
      if (leader.pitPhase === "pitting") serviceSpeed ??= leader.v;
      for (const c of r.cars) if (c.pitPhase === "pitting") {
        serviced++;
        worstSpeed = Math.max(worstSpeed, c.v, c.throttle, Math.hypot(...c.vel));
        if (!seen.has(c)) seen.set(c, [...c.pos, c.yaw, c.spinRad]);
        const a = seen.get(c);
        drift = Math.max(drift, ...[...c.pos, c.yaw, c.spinRad].map((v, i) => Math.abs(v - a[i])));
      }
      if (leader.pitPhase !== "track" && follower.pitPhase !== "track") {
        closest = Math.min(closest, leader.pitAt - follower.pitAt);
      }
    }
    expect(closest).toBeLessThan(9);
    expect(closest).toBeGreaterThan(6);
    expect(serviceSpeed).toBe(0);
    expect(worstSpeed).toBe(0);
    expect(seen.size).toBe(2);
    expect(serviced).toBeGreaterThanOrEqual(2 * 400 * 3 - 2);
    expect(drift).toBeLessThan(1e-6);
    for (const c of r.cars) {
      expect(c.pitPhase).toBe("track");
      expect(c.pitStops).toBe(1);
    }
  });

  it("keeps the same pit service in the result when a rival finishes during a skipped cooldown", () => {
    function finish(skip) {
      const { race: r, car } = race();
      r.cars = [car];
      const { boxes, entryPts, mouthInAlong } = pitLane, path = r._pitPath;
      const box = boxes.find(b => b.along < -5 && b.along > -60);
      expect(box).toBeDefined();
      const mouth = entryPts.length - 1;
      const along = box.along - .6, at = path.cum[mouth] + along - mouthInAlong;
      const seg = path.cum.findIndex(d => d >= at) - 1;
      const prog = seg + (at - path.cum[seg]) / (path.cum[seg + 1] - path.cum[seg]);
      Object.assign(car, { pitBox: box, pitBoxAlong: box.along, passedHalf: true,
        pitPhase: "pitting", pitTimer: 1, pitAt: at, pitProg: prog, pitPrevAlong: along, v: 0 });
      r.raceElapsedMs = 370000;
      r.playerFinishTimeMs = r.raceElapsedMs;
      r._leaderHome = true;
      r.phase = "cooldown";
      r._holdSec = 25;
      if (!skip) {
        const state = { pos: [...track.center[0]], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
        for (let i = 0; i < 400 * 19 && !car.finished; i++) r.stepPhysics(1 / 400, null, state, false, 0);
        expect(car.finished).toBe(true);
      }
      r.endCooldown();
      const row = r.getStandings().find(x => !x.isPlayer);
      expect(row.finished).toBe(true);
      if (skip) expect(car.pitPhase).toBe("pitting");
      return [row.pitStops, row.compound, row.lapsDone];
    }
    const realTime = finish(false);
    expect(realTime).toEqual([1, "M", 4]);
    expect(finish(true)).toEqual(realTime);
  });

  it("lets a rival headed to a later box pass a parked car via the parallel fast lane", () => {
    const { race: r, car: leader, other: follower } = race();
    r.cars = [leader, follower];
    r._alone = true;
    const { boxes, entryPts, mouthInAlong, waypoints } = pitLane;
    const path = r._pitPath;
    const mouth = entryPts.length - 1;
    const along = boxes[0].along - 0.6;
    const at = path.cum[mouth] + along - mouthInAlong;
    const prog = mouth + (at - path.cum[mouth]) / (path.cum[mouth + 1] - path.cum[mouth]);
    const state = { pos: [...track.center[0]], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
    Object.assign(leader, { pitBox: boxes[0], pitBoxAlong: boxes[0].along,
      pitPhase: "pitting", pitTimer: 5, pitAt: at, pitProg: prog, pitPrevAlong: along, v: 0 });
    Object.assign(follower, { pitComing: "strategy", pitBox: boxes[2], pitBoxAlong: boxes[2].along,
      pos: [...waypoints[0]], s: path.sIn - 0.2, v: 31, lap: 4, launchElapsed: 5 });
    let minDist = Infinity;
    for (let k = 0; k < 400 * 20; k++) {
      r.stepPhysics(1 / 400, null, state, false, 0);
      if (leader.pitPhase === "pitting" && follower.pitPhase === "entering") {
        minDist = Math.min(minDist, Math.hypot(follower.pos[0] - leader.pos[0], follower.pos[2] - leader.pos[2]));
      }
      if (leader.pitPhase === "track" && follower.pitPhase === "track") break;
    }
    expect(minDist).toBeGreaterThanOrEqual(3.5);
    for (const c of r.cars) {
      expect(c.pitPhase).toBe("track");
      expect(c.pitStops).toBe(1);
    }
  });

  it("holds a completed service for moving traffic even after four seconds, then releases", () => {
    const { race: r, car } = race();
    const { base, th0, fwdOut, laneZ } = pitLane;
    const at = d => [base[0] + th0[0] * d + fwdOut[0] * laneZ, base[1], base[2] + th0[2] * d + fwdOut[2] * laneZ];
    r.cars = [car];
    r._findPlayerInPits(at(0), 0);
    const path = r._pitPath;
    const segment = path.cum.findIndex(d => d >= path.playerAt) - 1;
    const pitProg = segment + (path.playerAt - path.cum[segment]) / (path.cum[segment + 1] - path.cum[segment]);
    Object.assign(car, { pitPhase: "pitting", pitTimer: -4.1, pitPrevAlong: 0, pitAt: path.playerAt, pitProg, pitBoxAlong: 0, v: 0 });
    const step = d => r.stepPhysics(1 / 400, null, {
      pos: at(d), linVel: [th0[0] * 15, 0, th0[2] * 15], speed: 15, quat: [0, 0, 0, 1],
    }, false, 0);
    step(-10);
    expect(car.pitPhase).toBe("pitting");
    expect(car.pitStops).toBe(0);
    step(6);
    expect(car.pitPhase).toBe("pitting");
    r.phase = "red";
    r._holdSec = 10;
    step(10);
    expect(car.pitPhase).toBe("pitting");
    r.phase = "racing";
    step(10);
    expect(car.pitPhase).toBe("exiting");
    expect(car.pitStops).toBe(1);
    expect(car.compound).toBe("M");
    expect(car.tireWear).toBe(0);
  });
});
