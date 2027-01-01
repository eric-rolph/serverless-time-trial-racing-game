// Penalties served in the pits: the rules, the rivals in the lane and the player at his box.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { account, accountWords, atBox, byLap, hold, intoLane, order, overLine, owedWords, PenaltyRadio, stood, tooLate, wentThrough, wheelWords } from "../public/js/race-penalties.js";
import { PitStops } from "../public/js/pit-stops.js";
import { laneWords } from "../public/js/race-pits-view.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const file = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const track = parseTrack(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const { pitLane } = buildWorldLayout(track);
const DT = 1 / 400;

function race({ on = {}, ...settings } = {}) {
  const said = [], r = new AIRaceManager(track, { pitLane, onSteward: (d) => said.push(d), ...on });
  const set = { laps: "quarter", gridSize: 6, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 6, seed: 4, failures: false, stewards: "full", ...settings };
  r.setupRace(buildLocalFallbackGrid(set), set, { tyreLife: true });
  return { r, said };
}
const i0 = track.S >> 1;
function run(r, until, each = null) {
  const you = { pos: [track.center[i0][0] + r.geom.sideX[i0] * 300, track.center[i0][1], track.center[i0][2] + r.geom.sideZ[i0] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  if (r.phase === "grid_lights") { r.playerHintIdx = i0; r.goGreen(); r._playerWears = r.tyreWearRate > 1; }
  for (let k = 0; k < 400 * 3600 && r.phase === "racing" && !until(r); k++) { r.stepPhysics(DT, null, you, false, 0); each?.(r); }
}

describe("the account of a driver", () => {
  it("charges what he has not served, and takes it back when he has", () => {
    const f = account();
    hold(f, 5); hold(f, 5);
    expect([f.seconds, atBox(f)]).toEqual([10, { sec: 10, work: true }]);
    stood(f, { work: true });
    expect([f.seconds, f.held, f.served]).toEqual([0, 0, 10]);
    expect(accountWords(f)).toBe("Penalty served in the pits.");
  });
  it("serves 5 s behind the safety car, but no drive-through and no stop and go", () => {
    const f = account();
    hold(f, 5); order(f, "stopgo", false);
    intoLane(f, true);
    expect(atBox(f)).toEqual({ sec: 5, work: true });
    intoLane(f, false); // or he was in the lane before it came out
    expect(atBox(f)).toEqual({ sec: 15, work: false });
    stood(f, atBox(f));
    expect([f.seconds, f.orders.length, f.served]).toEqual([0, 0, 35]);
    order(f, "through", false);
    intoLane(f, true);
    expect(wentThrough(f)).toBe(false);
    intoLane(f, false);
    expect(wentThrough(f)).toBe(true);
    expect(f.seconds).toBe(0);
  });
  it("lets him cross the line twice, behind the safety car as often as he has to", () => {
    const f = account();
    order(f, "through", false);
    expect(byLap(f, 7)).toBe(9);
    expect(overLine(f, false)).toBe(null);
    expect(byLap(f, 8)).toBe(9);
    for (let i = 0; i < 4; i++) expect(overLine(f, true)).toBe(null);
    expect(byLap(f, 12)).toBe(13);
    expect(overLine(f, false)).toBe(null);
    expect([byLap(f, 13), f.seconds]).toEqual([13, 20]);
    expect(overLine(f, false)).toBe("through");
    expect([f.seconds, f.orders.length]).toEqual([40, 0]);
  });
  it("adds the time in the last three laps", () => {
    expect([17, 18, 19, 20].map((lap) => tooLate(lap, 20))).toEqual([false, true, true, true]);
    const f = account();
    expect(order(f, "stopgo", true)).toBe(false);
    expect([f.seconds, f.orders.length, atBox(f).sec]).toEqual([30, 0, 0]);
  });
  it("says what and by when", () => {
    const f = account();
    expect(owedWords(f, 3) + wheelWords(f, 3) + accountWords(f)).toBe("");
    hold(f, 5);
    expect(owedWords(f, 3)).toBe("Penalty: 5 s at your next stop, before the work on the car");
    expect(wheelWords(f, 3)).toBe("BOX +5 S");
    order(f, "through", false);
    expect(owedWords(f, 3)).toContain("without stopping, by the end of lap 5. And 5 s");
    expect(wheelWords(f, 3)).toBe("THRU L5");
    expect(wheelWords({ ...account(), orders: [{ kind: "stopgo", lines: 0 }] }, 70).length).toBeLessThanOrEqual(11);
  });
  it("is told once, reminded once and told that it is done", () => {
    const f = account(), radio = new PenaltyRadio(), all = [];
    const hear = (lap, how) => { const t = radio.say(f, lap, how); if (t) all.push(t); };
    hear(1); hold(f, 5); hear(2); hear(3); hear(4); hear(5, { boxing: true }); hear(5); stood(f, atBox(f)); hear(5); hear(6);
    expect(all).toHaveLength(3);
    all.length = 0;
    order(f, "through", false); hear(6, { told: true }); overLine(f, false); hear(7); overLine(f, false); hear(8); hear(8);
    intoLane(f, false); wentThrough(f); hear(8); hear(9);
    expect(all).toEqual(["Serve the drive-through now, this lap. 40 seconds if we do not.", "Penalty served."]);
  });
});

describe("the stewards", () => {
  it("add the time in a short race and have it served in a long one", () => {
    const short = race({ laps: 5 }), long = race();
    for (const { r } of [short, long]) { r.goGreen(); r.stewards.add(r, { reason: "pit_speed", what: "Too fast in the pit lane", seconds: 5 }); }
    expect(short.said[0].text).toBe("Too fast in the pit lane: 5 seconds added.");
    expect([short.r.stewards.player.seconds, short.r.stewards.player.held]).toEqual([5, 0]);
    expect(long.said[0].text).toBe("Too fast in the pit lane: 5 seconds, served at the next stop or added at the end.");
    expect([long.r.stewards.player.seconds, long.r.stewards.player.held]).toEqual([5, 5]);
    expect(long.r.getStandings().find((p) => p.isPlayer).penaltySec).toBe(5);
    long.r.playerLap = long.r.totalLaps;
    long.r.stewards.add(long.r, { reason: "x", what: "X", seconds: 5 });
    expect([long.r.stewards.player.seconds, long.r.stewards.player.held]).toEqual([10, 5]);
  });
  it("give a drive-through for knocking somebody out, then a stop and go; 5 s in a short race", () => {
    for (const laps of [5, "quarter"]) {
      const { r, said } = race({ laps });
      r.goGreen();
      r.raceElapsedMs = 60_000;
      for (const i of [0, 1]) {
        r.stewards._race = r;
        r.stewards._hits.push({ front: i, back: -1, at: 58, ref: 0 });
        r.cars[i].retired = true;
        r.stewards._lookAtHits(r, 60);
      }
      expect(said.map((d) => [d.serve, d.seconds])).toEqual(laps === 5 ? [["", 5], ["", 5]] : [["through", 20], ["stopgo", 30]]);
      if (laps !== 5) expect(said[0].text).toMatch(/^Put .+ out of the race: drive-through, by the end of lap 3\.$/);
    }
  });
});

describe("rivals with a penalty", () => {
  it("serve it in the lane in time, and the time is gone from the result", () => {
    const { r, said } = race(), log = [];
    run(r, (m) => m.cars[0].lap >= 3);
    const [a, b, c] = r.cars, st = r.stewards;
    for (const i of [0, 1, 2]) Object.assign(st.rivals[i], account(), { off: 0, on: 9 });
    st._charge(0, st.rivals[0], "limits", "Off the track too often", 5);
    order(st.rivals[1], "through", false);
    order(st.rivals[2], "stopgo", false);
    const from = [a, b, c].map((x) => ({ lap: x.lap, stops: x.pitStops, kind: x.compound, wear: x.tireWear }));
    const stand = new Map();
    run(r, (m) => m.cars.every((x) => x.finished), () => {
      for (const x of [a, b, c]) {
        const s = stand.get(x) ?? { in: 0, first: 0, done: false };
        stand.set(x, s);
        if (s.done) continue;
        if (x.pitPhase !== "track") { s.in = s.in || x.lap; if (x.pitPhase === "pitting") s.first += DT; } else if (s.in) { s.done = true; s.stops = x.pitStops; s.wear = x.tireWear; log.push(x.code); }
      }
    });
    const [sa, sb, sc] = [a, b, c].map((x) => stand.get(x));
    expect(sa.first).toBeGreaterThanOrEqual(8); // 5 s, then 3 s of work
    expect([sb.first, sb.stops]).toEqual([0, from[1].stops]);
    expect(sb.wear).toBeGreaterThan(from[1].wear); // still on his old tyres
    expect(sb.in).toBeLessThanOrEqual(from[1].lap + 2);
    expect(sc.first).toBeGreaterThanOrEqual(10);
    expect(sc.first).toBeLessThan(13);
    expect([sc.stops, sc.wear > from[2].wear]).toEqual([from[2].stops, true]);
    for (const i of [0, 1, 2]) expect([st.rivals[i].orders.length, st.rivals[i].served > 0]).toEqual([0, true]);
    expect(said.filter((d) => d.reason === "ignored")).toEqual([]);
    for (const row of r.getStandings()) if (!row.isPlayer) expect(row.ruling).toBe("");
  }, 120_000);
  it("wait with a drive-through until the safety car is gone", () => {
    const { r } = race();
    run(r, (m) => m.cars[0].lap >= 4);
    expect(r.callSafetyCar()).toBe(true);
    const f = r.stewards.rivals[1], c = r.cars[1];
    order(f, "through", false);
    let bad = 0;
    run(r, () => f.orders.length === 0, () => { if (r.vsc.active && c.pitPhase !== "track" && c.pitReason === "penalty") bad++; });
    expect([bad, f.served]).toEqual([0, 20]);
  }, 120_000);
});

describe("the player at his box", () => {
  const at = (along, z = pitLane.playerBox.zOff) => [0, 1, 2].map((k) => pitLane.base[k] + pitLane.th0[k] * along + pitLane.fwdOut[k] * z);
  function visit(stop, speedIn = 20) {
    const f = account(), log = [], pit = new PitLaneManager(pitLane, { serviceEnabled: true, onLaneEntry: () => intoLane(f, false), penaltyAtBox: () => atBox(f),
      onPenaltyServed: (s) => { stood(f, s); log.push("served"); }, onLanePassed: () => { if (wentThrough(f)) log.push("through"); },
      onServiceStart: () => log.push("work"), onServiceComplete: () => log.push("go") });
    const box = pitLane.playerBox.along, drive = (from, to) => { for (let x = from; x <= to; x += speedIn * DT) pit.step(DT, { pos: at(x, pitLane.laneZ), speed: speedIn }); };
    return { f, log, pit, go() {
      drive(pitLane.limitInAlong - 5, stop ? box - 5 : pitLane.limitOutAlong + 3);
      if (!stop) return 0;
      let t = 0;
      const touched = [];
      for (; t < 30 && pit.state !== "released"; t += DT) { pit.step(DT, { pos: at(box), speed: 0 }); if (pit.state === "penalty") touched.push(Math.max(...pit.cornerProg)); }
      expect(Math.max(0, ...touched)).toBe(0);
      drive(box + 1, pitLane.limitOutAlong + 3);
      return t;
    } };
  }
  it("stands for 5 s before the crew begins", () => {
    const v = visit(true);
    hold(v.f, 5);
    const t = v.go();
    expect(v.log).toEqual(["served", "work", "go"]);
    expect(t).toBeGreaterThan(7.1);
    expect(t).toBeLessThan(8.5);
    expect(v.f.seconds).toBe(0);
    expect(v.pit.filterInputs({ throttle: 1, brake: 0 }, 0).brake).toBe(0);
  });
  it("gets no work after a stop and go, and none of it is a drive-through", () => {
    const v = visit(true);
    order(v.f, "stopgo", false);
    expect(v.go()).toBeCloseTo(10, 1);
    expect([v.log, v.f.seconds]).toEqual([["served"], 0]);
  });
  it("drives through, and a stop is no drive-through", () => {
    const v = visit(false), w = visit(true);
    for (const x of [v, w]) { order(x.f, "through", false); x.go(); }
    expect([v.log, v.f.seconds]).toEqual([["through"], 0]);
    expect([w.log, w.f.seconds]).toEqual([["work", "go"], 20]);
  });
  it("holds the brake and says why", () => {
    const v = visit(true);
    hold(v.f, 5);
    v.pit.step(DT, { pos: at(pitLane.playerBox.along), speed: 0 });
    expect(v.pit.state).toBe("penalty");
    expect(v.pit.filterInputs({ throttle: 1, brake: 0 }, 0)).toEqual({ throttle: 0, brake: 1 });
    expect(laneWords(v.pit.snapshot(), v.f)).toEqual({ badge: "Penalty", limit: "5.0 s", msg: "Stand still, then the tyres" });
  });
});

describe("the crew of a rival", () => {
  /** What his crew is told about the car in one picture. */
  const told = (pit, at = {}) => {
    const car = { z: 0, v: 0, far: 10, yaw: 0, x: 0, corner: [0, 0, 0, 0], wheels: [[], [], [], []], ...at }, r = { visible: true, userData: { pitCar: { pitTimer: 1, pitHold: 0, ...pit } } };
    const crew = { update() { throw "told"; } }, place = [[0, 0, 0], [0, 0, 0]], F = { x: 0, z: 0, c: 1, s: 0 };
    try { PitStops.prototype._rivalStop.call({ crews: [null, crew], cars: [null, car], rival: r, rivals: [r], place, frame: F, eye: { x: 0, z: 0 }, out: [], _track() {} }, 0.02); } catch (e) { if (e !== "told") throw e; }
    return [car.coming, car.serving, car.released, car.unseen];
  };
  it("sees him come, works on him, lets him go, and leaves him alone while he serves a penalty", () => {
    expect(told({ pitPhase: "entering" }, { z: -40, v: 20 })).toEqual([true, false, false, false]);
    expect(told({ pitPhase: "pitting" })).toEqual([false, true, false, false]);
    expect(told({ pitPhase: "exiting" }, { z: 5, v: 8 })).toEqual([false, false, true, false]);
    expect(told({ pitPhase: "pitting", pitHold: 3 })).toEqual([true, false, false, false]);
    expect(told({ pitPhase: "pitting", pitWork: false })).toEqual([true, false, false, false]);
    expect(told({ pitPhase: "pitting" }, { far: 90 })[3]).toBe(true);
  });
});
