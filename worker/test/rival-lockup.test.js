import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager } from "../public/js/ai-race.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { parseTrack } from "../public/js/track.js";

const bytes = readFileSync(new URL("../../assets/tracks/week-902651/track.bin", import.meta.url));
const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

function corner(wet = false, j = 660, kind = 1, previousReportMs = 10000, before = null) {
  const reports = [];
  const race = new AIRaceManager(track, { onRadio: (text, source) => reports.push({ text, source }) });
  race.setupRace(null, { gridSize: 3, seed: 10 }, { wet });
  race.goGreen();
  const { cumS, kappa, totalLen } = race.geom;
  const i = 652, h = track.tangent[i], halfYaw = Math.atan2(h[0], h[2]) / 2;
  const player = { pos: track.center[i], quat: [0, Math.sin(halfYaw), 0, Math.cos(halfYaw)], speed: 32 };
  race.playerPosInit = true;
  race.playerPrevSpeed = player.speed;
  race.playerTotalDist = totalLen + cumS[i];
  race._spotterLeftClearHold = race._spotterRightClearHold = 1;
  race.raceElapsedMs = 90000;
  race._slipToldMs = race.raceElapsedMs - previousReportMs;
  const car = race.cars[0];
  Object.assign(car, { s: cumS[j], totalDist: totalLen + cumS[j], pos: track.center[j], v: 23, slipNext: kind, slipAt: cumS[j] });
  before?.(race, car, player);
  // Use the race's actual wide / missed apex / spin producer. All three set the lock timer.
  race._stepMistake(car, 0, { idx: j, kappa: kappa[j] }, null, 6, 1 / 400);
  expect(car.lockupTimer).toBe(.45);
  return { race, player, car, reports };
}

describe("Immediate rival coaching", () => {
  it.each([
    ["creeping driver", r => r.playerPrevSpeed = 1],
    ["missing speed", r => r.playerPrevSpeed = NaN],
    ["missing projection", r => r.playerPosInit = false],
    ["missing rival distance", (_, c) => c.totalDist = null],
    ["missing route position", (_, c) => c.s = undefined],
    ["pit lane", r => r._pitPath = { playerAt: 2 }],
    ["app pit approach or stopped session", r => r.canCoachPass = () => false],
    ["rival on entry", (_, c) => c.pitComing = "tyres"],
    ["rival rejoining", (_, c) => c.rejoin = 50],
    ["local yellow", r => r._obsScratch.localYellow = true],
    ["yellow ahead", r => r.spotterState.yellowAhead = true],
    ["safety car", r => r.sc.on = true],
    ["overlap", (r, c) => c.totalDist = r.playerTotalDist + 4.9],
    ["pending spotter", r => r.spotterState.carRight = true],
    ["single missed sample", r => r._spotterLeftClearHold = .0025],
  ])("does not urge a pass during %s", (_, configure) => {
    const { reports, race } = corner(true, 660, 2, 30000, configure);
    expect(reports).toEqual([]);
    expect(race._slipToldMs).toBe(60000);
  });

  it("does not revive a missed call when the driver exits the pits", () => {
    const { race, car, player } = corner(false, 660, 1, 30000, r => r._pitPath = { playerAt: 8 });
    race._pitPath.playerAt = NaN;
    expect(car.lockupTimer).toBeGreaterThan(.08);
    expect(race.getRivalLockupAhead(player)).toBe("");
  });

  it("keeps an immediate spin warning even when pass advice is disabled", () => {
    const { car, reports } = corner(false, 679, 3, 30000, r => {
      r.playerPrevSpeed = 41;
      r.canCoachPass = () => false;
    });
    expect(car.spinTimer).toBeGreaterThan(0);
    expect(reports).toEqual([{ text: expect.stringContaining(car.code), source: "engineer" }]);
  });

  it("reserves traffic and flag priority in either arrival order", () => {
    const { reports, race } = corner(true, 660, 2, 30000);
    expect(reports).toHaveLength(1);
    for (const [code, priority] of [["car_left", 5], ["yellow_ahead", 4]]) {
      race._resetSpotter();
      race.spotterState[code === "car_left" ? "carLeft" : "yellowAhead"] = true;
      race._spotterLeftHold = race._spotterYellowHold = .16;
      const event = race.pollSpotterEvent(90);
      expect(event.code).toBe(code);
      for (const hazardFirst of [true, false]) {
        const history = [];
        const director = new RaceEngineerDirector({ enabled: true, voiceEnabled: false,
          onRadio: (_, source, e) => history.push([source, e.priority, e.code]) });
        const coach = () => director.emitExternal(reports[0].text, reports[0].source, null, 90);
        const hazard = () => director.submitSpotterEvent(event, 90);
        if (hazardFirst) { hazard(); coach(); } else { coach(); hazard(); }
        expect(history).toEqual([...(hazardFirst ? [] : [["engineer", 2, "engineer"]]), ["spotter", priority, code]]);
      }
    }
  });
});

describe("Rival lockup radio", () => {
  it("rejects the far side of a hairpin despite the original forward and radial checks passing", () => {
    const { race, player, car } = corner(false, 679);
    const h = track.tangent[652], dx = car.pos[0] - player.pos[0], dz = car.pos[2] - player.pos[2];
    expect(dx * h[0] + dz * h[2]).toBeCloseTo(4.51, 2);
    expect(Math.hypot(dx, dz)).toBeCloseTo(42.31, 2);
    expect(car.totalDist - race.playerTotalDist).toBeCloseTo(67.46, 2);
    expect(race.getRivalLockupAhead(player)).toBe("");
  });

  it.each([[false, 1], [true, 2]])("identifies a nearby rival once through the engineer (wet %s, slip %s)", (wet, kind) => {
    const { race, player, car, reports } = corner(wet, 660, kind);
    expect(reports).toHaveLength(0);
    const director = new RaceEngineerDirector({ enabled: true, voiceEnabled: false, ttsEndpoint: "" });
    function update(t) {
      const code = race.getRivalLockupAhead(player);
      return director.update(t, { inRace: true, wet, speed: player.speed, rivalLockupCode: code, rivalLockupAhead: !!code });
    }
    expect(update(90)).toMatchObject({ code: "rival_lockup", source: "engineer", message: expect.stringContaining(car.code) });
    expect(update(90.01)).toBeNull();
    car.lockupTimer = .08;
    expect(race.getRivalLockupAhead(player)).toBe("");
  });

  it("avoids duplicating the race's own report and respects its five-second guard", () => {
    const direct = corner(false, 660, 1, 30000);
    expect(direct.reports).toEqual([{ text: expect.stringContaining(direct.car.code), source: "engineer" }]);
    expect(direct.race.getRivalLockupAhead(direct.player)).toBe("");
    const { race, player, car } = corner(false, 660, 1, 5000);
    expect(race.getRivalLockupAhead(player)).toBe("");
    race.raceElapsedMs++;
    expect(race.getRivalLockupAhead(player)).toBe(car.code);
  });

  it("respects the spotter's overlap band and wraps the road distance across the line", () => {
    const { race, player, car } = corner();
    const { totalLen } = race.geom;
    race.playerTotalDist = totalLen * 3 - 2;
    const setGap = (d, forward = d) => {
      car.s = (totalLen - 2 + d) % totalLen;
      car.totalDist = car.s; // a different lap, still just up the road
      player.pos = [0, 0, 0];
      player.quat = [0, 0, 0, 1];
      car.pos = [2.4, 0, forward];
      return race.getRivalLockupAhead(player);
    };
    expect(setGap(4.9)).toBe("");
    expect(setGap(5.1)).toBe(car.code);
    expect(setGap(-8, 9)).toBe("");
    expect(setGap(47, 25)).toBe("");
    expect(setGap(25, -8)).toBe("");
    expect(setGap(25)).toBe(car.code);
    expect(setGap(44)).toBe("");
  });

  it("ignores a nearer spin and identifies only a rival still racing on the road", () => {
    const { race, player, car } = corner(false, 660, 3);
    expect(car.spinTimer).toBeGreaterThan(0);
    expect(race.getRivalLockupAhead(player)).toBe("");
    const other = race.cars[1];
    Object.assign(other, { s: race.geom.cumS[663], pos: track.center[663], v: 21, slipKind: 1, lockupTimer: .2 });
    for (const pitPhase of ["entering", "pitting", "exiting"]) {
      other.pitPhase = pitPhase;
      expect(race.getRivalLockupAhead(player)).toBe("");
    }
    other.pitPhase = "track";
    for (const field of ["retired", "finished"]) {
      other[field] = true;
      expect(race.getRivalLockupAhead(player)).toBe("");
      other[field] = false;
    }
    expect(race.getRivalLockupAhead(player)).toBe(other.code);
  });

  it("requires a current lock and valid motion readings from both cars", () => {
    const { race, player, car } = corner();
    for (const [obj, key, value] of [
      [player, "speed", 1], [player, "speed", NaN], [player, "quat", null], [player, "pos", undefined],
      [race, "playerPosInit", false], [race, "playerTotalDist", NaN], [race, "playerPrevSpeed", 0],
      [car, "v", .2], [car, "v", undefined], [car, "v", Infinity], [car, "s", NaN], [car, "pos", null], [car, "code", ""],
      [car, "spinTimer", .2], [car, "lockupTimer", undefined], [car, "lockupTimer", NaN],
    ]) {
      const old = obj[key];
      obj[key] = value;
      expect(race.getRivalLockupAhead(player), key).toBe("");
      obj[key] = old;
    }
    car.slipNext = 1;
    car.slipKind = 0;
    expect(race.getRivalLockupAhead(player)).toBe("");
  });

  it("suppresses tactical reports outside a live green run", () => {
    const { race, player } = corner();
    for (const [obj, key, value] of [
      [race, "phase", "grid_lights"], [race, "phase", "cooldown"], [race, "phase", "red"],
      [race, "_ghostPlayer", true], [race, "_pitPath", { playerAt: 0 }], [race, "active", false],
      [race.vsc, "active", true], [race.sc, "on", true], [race.spotterState, "yellowAhead", true],
    ]) {
      const old = obj[key];
      obj[key] = value;
      expect(race.getRivalLockupAhead(player), key).toBe("");
      obj[key] = old;
    }
  });
});
