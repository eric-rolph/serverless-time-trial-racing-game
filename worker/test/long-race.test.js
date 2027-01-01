// Long races: how many laps, what the pit rules ask for, and that the rivals keep to them.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { raceResultRows } from "../public/js/career.js";
import { KIND, PitDuty, dutyWords, kindsDone, mostStops, pitRule, ruleWords, stopsDue, usualRule, verdict, wanted } from "../public/js/pit-rules.js";
import { aboutTime, estimateMs, lapsOf, lengthWords, limitOf, longTime } from "../public/js/race-length.js";
import { RaceReport } from "../public/js/race-report.js";
import { LIFE_TYRES } from "../public/js/rival-pace.js";
import { StintPlan } from "../public/js/rival-strategy.js";
import { TelemetryHUD } from "../public/js/telemetry.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const { S, M, H, W } = KIND, gp = pitRule("gp", "full", 74), DT = 1 / 400;
const file = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const track = parseTrack(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const { pitLane } = buildWorldLayout(track);

function race({ wet = false, on = {}, ...settings } = {}) {
  const r = new AIRaceManager(track, { pitLane, ...on }), set = { gridSize: 6, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 6, seed: 4, failures: false, ...settings };
  r.setupRace(buildLocalFallbackGrid({ ...set, wet }), set, { wet, tyreLife: true });
  return r;
}
/** The player's car stands beside the road. */
const i0 = track.S >> 1;
const away = (r) => ({ pos: [track.center[i0][0] + r.geom.sideX[i0] * 300, track.center[i0][1], track.center[i0][2] + r.geom.sideZ[i0] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] });
function drive(r, each = null) {
  const you = away(r);
  r.playerHintIdx = i0;
  r.goGreen();
  r._playerWears = r.tyreWearRate > 1;
  for (let k = 0; k < 400 * 3600 && r.phase === "racing" && !r.cars.every((c) => c.finished || c.retired); k++) {
    r.stepPhysics(DT, null, you, false, 0);
    if (each?.(r) === false) break;
  }
  return r;
}

describe("the length of a race", () => {
  it("takes the least whole laps past the distance", () => {
    for (const lap of [828.5, 1876, 3105, 4158, 5807]) for (const [length, metres] of [["sprint", 100_000], ["quarter", 76_250], ["half", 152_500], ["full", 305_000]]) {
      const n = lapsOf(length, lap);
      expect(n * lap).toBeGreaterThan(metres);
      expect((n - 1) * lap).toBeLessThanOrEqual(metres);
    }
    expect(lapsOf("full", 5000)).toBe(62); // 61 laps are 305 km, and have to be exceeded
  });
  it("leaves the short races and online rooms as they are", () => {
    for (const n of [1, 3, 5, 10]) { expect(lapsOf(n, 4158)).toBe(n); expect(limitOf(n)).toBe(Infinity); }
    expect(lapsOf("nonsense", 4158)).toBe(3);
    expect(race({ laps: 3 })).toMatchObject({ totalLaps: 3, planned: false, rule: { kind: "free" } });
  });
  it("says honestly how long it takes", () => {
    expect(aboutTime(95 * 60_000)).toBe("about 1 h 35 min");
    expect(aboutTime(60 * 60_000)).toBe("about 1 h");
    expect(aboutTime(4.6 * 60_000)).toBe("about 5 min");
    expect(lengthWords("full", 74, 4158, estimateMs("full", 74, 77_000, 2))).toBe("Grand Prix: 74 laps, 308 km, about 1 h 40 min");
    const slow = estimateMs("full", 91, 90_000, 2);
    expect(slow).toEqual({ ms: 7_200_000 + 135_000, cut: true });
    expect(lengthWords("full", 91, 3372, slow)).toContain("after two hours");
    expect(longTime(98 * 60_000 + 31_082)).toBe("1:38:31.1");
    expect(longTime(1_471_082)).toBe("24:31.082");
  });
});

describe("the pit rules", () => {
  it("start with the usual rule of the length", () => {
    expect(["full", "half", "quarter"].map(usualRule)).toEqual(["gp", "gp", "gp"]);
    expect(["sprint", 3, 5, 10].map(usualRule)).toEqual(["free", "free", "free", "free"]);
    expect(pitRule(null, "full", 74).kind).toBe("gp");
    expect(pitRule("free", "full", 74).kind).toBe("free");
    expect(pitRule("gp", 3, 3).kind).toBe("free"); // no choice of tyres in three laps
    expect([3, 5, 10, 74].map(mostStops)).toEqual([0, 1, 3, 3]);
    expect(pitRule("3", 5, 5)).toMatchObject({ kind: "stops", stops: 1 });
  });
  it("asks for two kinds of dry tyre, one of them named", () => {
    for (const [used, ok] of [[S, false], [H, false], [S | M, true], [S | H, true], [M | H, true], [S | M | H, true]]) expect(kindsDone(gp, used), used).toBe(ok);
    const hard = { ...gp, named: ["H"] }; // a race may name one kind only
    expect(kindsDone(hard, S | M)).toBe(false);
    expect(wanted(hard, S | M)).toEqual(["H"]);
    expect(wanted(hard, S)).toEqual(["H"]);
    expect(wanted(hard, H)).toEqual(["S", "M"]);
    expect(wanted(gp, S)).toEqual(["M", "H"]);
  });
  it("frees whoever has driven on wet tyres", () => {
    for (const used of [W, W | S]) { expect(stopsDue(gp, used, 0)).toBe(0); expect(verdict(gp, used, 0)).toBeNull(); }
    expect(ruleWords(gp, true)).toContain("not asked");
    expect(dutyWords(gp, W, 0, 74)).toContain("not asked");
  });
  it("disqualifies at the flag and adds 30 seconds when the race was stopped", () => {
    expect(verdict(gp, S, 2)).toMatchObject({ disqualified: true, seconds: 0, reason: expect.stringContaining("only soft") });
    expect(verdict(gp, S, 2, true)).toMatchObject({ disqualified: false, seconds: 30 });
    expect(verdict(gp, S | H, 1, true)).toBeNull();
  });
  it("adds 30 seconds for each required stop that is missing, but not when the race is stopped", () => {
    const two = pitRule("2", "full", 74);
    expect(verdict(two, S, 0)).toMatchObject({ disqualified: false, seconds: 60 });
    expect(verdict(two, S, 1)).toMatchObject({ seconds: 30, reason: "1 required stop missing: 30 seconds added." });
    expect(verdict(two, S, 2)).toBeNull();
    expect(verdict(two, S, 0, true)).toBeNull();
    expect(ruleWords(two)).toMatch(/own rule.*twice.*30 s/);
  });
  it("tells the player what is missing and by when", () => {
    expect(dutyWords(gp, S, 0, 74, "S")).toBe("Still needed: medium or hard tyres, by the end of lap 73. Soft does not count");
    expect(dutyWords(gp, S | H, 1, 74, "S")).toBe("Pit rules: done");
    expect(dutyWords(pitRule("2", "full", 74), S, 0, 74)).toBe("Still needed: 2 stops, the next by the end of lap 72");
    expect(dutyWords(pitRule("free", "full", 74), S, 0, 74)).toBe("");
  });
  it("reminds him three times at most, and not once he has done it", () => {
    const duty = new PitDuty(), heard = [];
    for (let lap = 1; lap <= 74; lap++) { const t = duty.say(gp, S, 1, lap, 74); if (t) heard.push([lap, t]); }
    expect(heard.map(([lap]) => lap)).toEqual([37, 68, 73]);
    expect(heard[2][1]).toMatch(/^Last chance.*disqualified/);
    expect(duty.say(gp, S | M, 2, 74, 74)).toBe("That covers the tyre rule.");
    duty.reset();
    expect(duty.say(gp, S, 0, 2, 74)).toBe("");
    expect(duty.say(gp, S | M, 1, 20, 74)).toBe("That covers the tyre rule.");
    expect(duty.say(gp, S | M, 1, 60, 74)).toBe("");
  });
});

describe("classification", () => {
  const home = (r, kinds) => { r.goGreen(); r.playerFinishTimeMs = 5e6; r._playerLapsDone = r.totalLaps; r.playerKinds = kinds; r._leaderHome = true;
    for (const [i, c] of r.cars.entries()) Object.assign(c, { finished: true, finishTimeMs: 5.01e6 + 1.5e4 * i, lapsDone: r.totalLaps, kinds: S | H, pitStops: 2 });
    r._standingsDirty = true; return r.getStandings(); };
  it("puts a disqualified winner last, without a place on the podium", () => {
    const rows = home(race({ laps: "full" }), S), me = rows.at(-1);
    expect(me).toMatchObject({ isPlayer: true, disqualified: true, pos: rows.length });
    expect(raceResultRows(rows, false).at(-1)).toMatchObject({ retired: true, finished: false, disqualified: true });
    expect(home(race({ laps: "full" }), S | M)[0]).toMatchObject({ isPlayer: true, disqualified: false, ruling: "" });
  });
  it("adds the time of missing stops to the result", () => {
    const r = race({ laps: "full", pitRules: "1" }), rows = home(r, S);
    expect(rows.find((q) => q.isPlayer)).toMatchObject({ penaltySec: 30, pos: 3, disqualified: false });
  });
  it("does not judge somebody who is out", () => {
    const r = race({ laps: "full" });
    home(r, S | H);
    Object.assign(r.cars[0], { finished: false, retired: true, kinds: S });
    r._standingsDirty = true;
    expect(r.getStandings().find((q) => q.id === r.cars[0].id)).toMatchObject({ retired: true, disqualified: false, ruling: "" });
  });
  it("adds 30 seconds at a red flag to whoever still owes a kind of tyre", () => {
    const r = race({ laps: "full" }), L = r.geom.totalLen;
    r.goGreen();
    r.playerTotalDist = 20 * L;
    for (const [i, c] of r.cars.entries()) Object.assign(c, { totalDist: 20 * L - 200 * (i + 1), kinds: i ? S | M : S });
    r._standingsDirty = true;
    r.redFlag();
    const rows = r.getStandings(), owing = rows.filter((q) => q.ruling);
    expect(owing.map((q) => q.penaltySec)).toEqual([30, 30]);
    expect(rows.slice(-2).map((q) => q.id).sort()).toEqual(owing.map((q) => q.id).sort());
    expect(rows[0].gapSec).toBe(0);
    expect(rows.every((q) => !q.disqualified)).toBe(true);
    // A set fitted while the race is stopped counts as a kind, not as a stop
    r.recordPlayerPitStop("H");
    expect(r.playerPitStops).toBe(0);
    expect(r.playerKinds).toBe(S | H);
    const log = new RaceReport();
    log.reset();
    expect(log.finish(r, rows, "x", true, null).classification.find((q) => q.ruling)).toMatchObject({ penaltySec: 30, disqualified: false });
  });
});

describe("the rivals", () => {
  const plan = (rule, extra = {}) => new StintPlan({ laps: 74, load: 0.0467, tyres: LIFE_TYRES, lapSec: 78, sens: -0.6, lossSec: 22, rule, ...extra });
  it("plan a whole race that keeps the rule and no set beyond its life", () => {
    for (const first of ["S", "M", "H"]) {
      const stints = plan(gp).outline(first);
      expect(stints.reduce((n, s) => n + s.laps, 0)).toBe(74);
      expect(kindsDone(gp, stints.reduce((m, s) => m | KIND[s.kind], 0))).toBe(true);
      for (const s of stints) expect(s.laps * 0.0467 * LIFE_TYRES[s.kind].wear).toBeLessThan(0.95);
    }
    expect(plan(pitRule("3", "full", 74)).outline("S").length).toBeGreaterThanOrEqual(4);
  });
  it("come in for the rule at the last chance, and early behind a safety car", () => {
    const p = plan(gp), at = { kind: "H", wear: 0.1, used: H, due: 0 };
    expect(p.saving({ ...at, left: 1, nowSec: 22 })).toBeGreaterThan(0);
    expect(p.saving({ ...at, used: H | S, left: 1, nowSec: 22 })).toBeLessThan(0);
    const mid = { kind: "S", wear: 0.62, used: S | M, due: 0, left: 24 };
    expect(p.saving({ ...mid, nowSec: 14 })).toBeGreaterThan(0);
    expect(p.saving({ ...mid, nowSec: 22 })).toBeLessThan(p.saving({ ...mid, nowSec: 14 }));
  });
  it("finish a quarter Grand Prix on two kinds of tyre with different plans", () => {
    const r = drive(race({ laps: "quarter" })), home = r.cars.filter((c) => c.finished);
    expect(home.length).toBeGreaterThanOrEqual(4);
    for (const c of home) expect(verdict(r.rule, c.kinds, c.pitStops), c.code).toBeNull();
    expect(new Set(home.map((c) => c.sets.map((s) => s.kind + s.lap).join())).size).toBeGreaterThan(2);
  }, 120_000);
  it("make three stops in ten laps when three are asked for", () => {
    const r = drive(race({ laps: 10, pitRules: "3" }));
    for (const c of r.cars) if (c.finished) expect(c.pitStops, c.code).toBeGreaterThanOrEqual(3);
  }, 120_000);
  it("keep the rule when the safety car comes out at the end, and need none in the rain", () => {
    let out = false;
    const r = drive(race({ laps: 10, pitRules: "gp" }), (m) => { if (!out && m.cars.some((c) => c.lap === 8)) out = m.callSafetyCar(); });
    expect(out).toBe(true);
    for (const c of r.cars) if (c.finished) expect(verdict(r.rule, c.kinds, c.pitStops), c.code).toBeNull();
    const rain = drive(race({ laps: 5, pitRules: "gp", wet: true }));
    for (const c of rain.cars) if (c.finished) { expect(c.kinds).toBe(W); expect(verdict(rain.rule, c.kinds, c.pitStops)).toBeNull(); }
  }, 240_000);
  it("get the flag one lap after the one in which the time runs out", () => {
    const said = [], r = race({ laps: "quarter", on: { onRadio: (t) => said.push(t) } });
    r.limitMs = 300_000;
    let lap = 0;
    drive(r, (m) => { if (!lap && m.raceElapsedMs >= 300_000) lap = Math.max(...m.cars.map((c) => c.lap)); });
    expect(r.scheduledLaps).toBe(19);
    expect(r.totalLaps).toBe(lap + 1);
    expect(Math.max(...r.cars.map((c) => c.lapsDone))).toBe(lap + 1);
    expect(said.filter((t) => /time is up/.test(t))).toHaveLength(1);
    for (const c of r.cars) if (c.finished) expect(verdict(r.rule, c.kinds, c.pitStops), c.code).toBeNull();
  }, 120_000);
});

describe("the recording for the CSV file", () => {
  it("keeps the latest 34 minutes of a long race in the same memory", () => {
    const hud = Object.create(TelemetryHUD.prototype), stride = 77, max = 16 * 2560;
    Object.assign(hud, { _lapBuf: new Float64Array(max * stride), _lapCap: max, _lapCount: max, _lapFirst: 3 });
    for (let i = 0; i < max; i++) hud._lapBuf[i * stride] = i < 3 ? max + i : i; // three rows gone round
    const rows = hud._ordered();
    expect(rows[0]).toBe(3);
    expect(rows[(max - 1) * stride]).toBe(max + 2);
    for (let i = 1; i < max; i += 997) expect(rows[i * stride]).toBe(rows[(i - 1) * stride] + 1);
  });
});

it("does not disqualify a rival who changes his tyres on the way to the flag, after the player has finished", () => {
  const r = race({ laps: "full", pitRules: "gp" }), c = r.cars[0];
  r.goGreen();
  for (const other of r.cars.slice(1)) other.retired = true;
  c.kinds = S;
  // His stop and his last metres, which are driven in the background
  r.stepPhysics = () => { c.kinds = S | M; c.compound = "M"; c.pitStops = 1; c.finished = true; c.finishTimeMs = 5_900_000; r.raceElapsedMs += 20; };
  r._driveHome();
  expect(c.kinds).toBe(S); // the car on the screen stays as it was
  const row = r.getStandings().find((x) => x.id === c.profile.id);
  expect([row.pitStops, row.compound, row.ruling || ""]).toEqual([1, "M", ""]);
});
