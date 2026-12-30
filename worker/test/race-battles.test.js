// Racing against each other: passes, mistakes under pressure, the safety car, what is told afterwards and who becomes a rival.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { PLAYER_ID, RaceStory } from "../public/js/race-story.js";
import { SAFETY_CAR_LAPS } from "../public/js/safety-car.js";
import { Season } from "../public/js/season.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const track = parseTrack(buffer), layout = buildWorldLayout(new Uint8Array(buffer));
const DT = 1 / 100;

/** Seven rivals among themselves; the player's car is far away from the road. */
function field({ laps = 6, seed = 1, on = {}, ...more } = {}) {
  const M = new AIRaceManager(track, { pitLane: layout.pitLane, ...on });
  const set = { laps, gridSize: 8, level: 72, skillMode: "club", placementMode: "choose", chosenSlot: 8, seed, ...more };
  M.setupRace(buildLocalFallbackGrid(set), set, {});
  M.goGreen();
  const c = track.center[0], away = { pos: [c[0], c[1] + 900, c[2] + 9000], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  const run = (sec, until) => { for (let k = 0; k < sec / DT; k++) { M.stepPhysics(DT, null, away, false, 0); if (until?.()) return true; } return false; };
  const order = () => M.cars.filter((q) => !q.retired).sort((a, b) => b.totalDist - a.totalDist);
  return { M, run, order, spread: () => { const o = order(); return o[0].totalDist - o.at(-1).totalDist; } };
}

describe("fights on the road", () => {
  it("has passes that last, and mistakes by drivers who are pressed", () => {
    let passes = 0, forced = 0, laps = 0;
    for (const seed of [1, 2]) {
      const { M, run } = field({ laps: 4, seed });
      run(700, () => M.cars.every((c) => c.finished || c.retired));
      const seen = M.story.events.filter((e) => e.type === "pass");
      passes += seen.length;
      forced += seen.filter((e) => e.forced).length;
      laps += 4;
      expect(M.story.report(M.getStandings("").filter((r) => !r.isPlayer)).length).toBeGreaterThan(1);
    }
    expect(passes / laps).toBeGreaterThan(0.6);
    expect(passes / laps).toBeLessThan(6);
    expect(forced).toBeLessThan(passes);
  });
});

describe("the safety car", () => {
  it("closes the field up, lets nobody pass and goes in before the restart", () => {
    const said = [], { M, run, order, spread } = field({ laps: 6, on: { onRadio: (m) => said.push(m) } });
    run(110);
    const before = spread();
    expect(M.callSafetyCar()).toBe(true);
    expect(M.vsc.active).toBe(true);
    run(3); // two cars that are side by side at the call sort themselves out
    const names = () => order().map((c) => c.profile.code).join(), was = names();
    expect(run(260, () => !M.sc.on)).toBe(true);
    expect(names()).toBe(was);
    expect(M.vsc.active).toBe(false);
    expect(spread()).toBeLessThan(Math.max(before, 7 * 50));
    const gaps = order().slice(1).map((c, i) => order()[i].totalDist - c.totalDist);
    expect(Math.max(...gaps)).toBeLessThan(75); // a train: at 60 m/s about one second from car to car
    expect(Math.min(...gaps)).toBeGreaterThan(5);
    expect(said.filter((s) => /Safety car/.test(s))).toHaveLength(2);
    expect(said.at(-1)).toMatch(/Green flag/);
    expect(M.stewards.list()).toEqual([]);
  });

  it("stays away from short races and from the last laps", () => {
    const short = field({ laps: SAFETY_CAR_LAPS - 1 });
    short.run(30);
    expect(short.M.callSafetyCar()).toBe(false);
    expect(short.M.triggerVsc(10)).toBe(true);
    const late = field({ laps: SAFETY_CAR_LAPS });
    late.run(20);
    for (const c of late.M.cars) c.totalDist += late.M.geom.totalLen * (SAFETY_CAR_LAPS - 1);
    expect(late.M.callSafetyCar()).toBe(false);
  });

  it("has rules for the player: a place won behind it is given back, and nobody drives past the car itself", () => {
    /** The player is a point on the road that drives as told. */
    const ride = (drive) => {
      const said = [], M = new AIRaceManager(track, { pitLane: layout.pitLane, onSteward: (d) => said.push(`${d.name === "YOU" || d.who === "player" ? "you" : "rival"}: ${d.text}`) }), g = M.geom;
      const set = { laps: 6, gridSize: 4, level: 60, skillMode: "club", placementMode: "choose", chosenSlot: 2, seed: 4, stewards: "full", failures: false };
      const p = { s: M.setupRace(buildLocalFallbackGrid(set), set, {}).playerPose.s, lat: 0, v: 0 }, st = { pos: [0, 0, 0], linVel: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0 };
      const sim = { hits: 0, applyCarContact() { this.hits++; }, setDraftFactor() {}, setDirtyAir() {}, tireWear: () => 0 };
      M.goGreen();
      for (let k = 0; k < 400 / DT; k++) {
        const i = M.idxAt(p.s), c = track.center[i], t = track.tangent[i], f = p.s - g.cumS[i];
        const ahead = Math.min(...M.cars.map((q) => (Math.abs(q.lat - p.lat) < 2.2 && (q.s - p.s + g.totalLen) % g.totalLen < 8 + 0.4 * p.v ? q.v - 1 : 99)));
        const want = drive(M, p, Math.min(ahead, g.baseDrySpeeds[(i + 3) % g.S] * 0.9));
        p.v = Math.max(0, p.v + Math.max(-14, Math.min(9, (want - p.v) * 6)) * DT);
        p.s = (p.s + p.v * DT) % g.totalLen;
        st.pos = [c[0] + t[0] * f + g.sideX[i] * p.lat, c[1] + 0.9, c[2] + t[2] * f + g.sideZ[i] * p.lat];
        st.linVel = [t[0] * p.v, 0, t[2] * p.v];
        st.quat = [0, Math.sin(Math.atan2(t[0], t[2]) / 2), 0, Math.cos(Math.atan2(t[0], t[2]) / 2)];
        M.stepPhysics(DT, sim, st, false, 0);
        if (!M.sc.calls && M.raceElapsedMs > 60_000) M.callSafetyCar();
        if (M.sc.calls && !M.sc.on) break;
      }
      expect(M.sc.calls).toBe(1);
      expect(M.sc.on).toBe(false);
      return { said, M };
    };
    const good = ride((M, p, v) => (M.sc.on ? Math.min(v, M.vsc.targetSpeedMps - 0.3) : v));
    expect(good.said).toEqual([]);
    // Past one car in the queue, then slowly until he is by again: no penalty for anybody
    let step = 0;
    const back = ride((M, p, v) => {
      if (!M.sc.on) return v;
      const slow = Math.min(v, M.vsc.targetSpeedMps - 0.3), last = M.cars.reduce((a, c) => (c.totalDist < a.totalDist ? c : a));
      p.lat = step && step < 3 ? 4.5 : 0;
      if (step === 0 && M.sc.clock > 5) { p.s = (last.s - 9 + M.geom.totalLen) % M.geom.totalLen; step = 1; }
      if (step === 1 && M.sc.clock > 7) { p.s = (last.s + 6) % M.geom.totalLen; step = 2; }
      if (step === 2 && M.sc.clock > 7.5) { if (M.stewards.owes(M.cars.indexOf(last)) || last.totalDist < M.playerTotalDist) return 0.6 * M.sc.v; step = 3; }
      return slow;
    });
    expect(step).toBe(3);
    expect(back.said.filter((t) => /Give the place back/.test(t)).length).toBeGreaterThan(0);
    expect(back.said.filter((t) => /Passed under the safety car: /.test(t))).toEqual([]);
    // Take the clear side and catch the safety car before it returns to the pits.
    const past = ride((M, p, v) => (M.sc.on ? (p.lat = -4.5, 80) : v));
    expect(past.said.at(-1)).toBe("you: Passed the safety car: 10 seconds added.");
  });

  it("comes out for a car that has to be fetched from the road, and waits until it is gone", () => {
    const { M, run } = field({ laps: 8 });
    run(60);
    M.setRescueCaution({ level: 2, s: 900 });
    expect(M.sc.on).toBe(true);
    run(35);
    expect(M.sc.phase).toBe("out");
    M.setRescueCaution({ level: 1, s: 900 }); // the truck is off the road, the car still stands there
    run(8);
    expect(M.sc.phase).toBe("out"); // for 50 seconds; after that a wreck beside the road does not hold up the race
    M.setRescueCaution({ level: 0, s: 900 });
    expect(run(240, () => !M.sc.on)).toBe(true);
    M.setRescueCaution({ level: 2, s: 900 }); // and it does not turn round at once
    expect(M.sc.on).toBe(false);
  });
});

describe("trouble during a race", () => {
  it("lets an engine give up now and then in a longer race, without a crash, and never in a short one", () => {
    const many = field().M, share = (laps) => {
      let n = 0;
      for (let seed = 1; seed <= 25; seed++) {
        const set = { laps, gridSize: 8, level: 72, skillMode: "club", placementMode: "choose", chosenSlot: 8, seed };
        many.setupRace(buildLocalFallbackGrid(set), set, {});
        n += many._failCar >= 0 ? 1 : 0;
      }
      return n / 25;
    };
    expect(share(3)).toBe(0);
    expect(share(5)).toBeGreaterThan(0.1);
    expect(share(5)).toBeLessThan(0.5);
    const heard = [], said = [], { M, run } = field({ laps: 6, on: { onIncident: (e) => heard.push(`${e.type} ${e.cause}`), onRadio: (m) => said.push(m) } });
    // A car with room behind it: an engine never fails right in front of somebody
    const alone = () => M.cars.findIndex((c) => c.totalDist > M.geom.totalLen * 0.3 && M.cars.every((o) => o === c || o.totalDist > c.totalDist || c.totalDist - o.totalDist > 45));
    expect(run(90, () => alone() >= 0)).toBe(true);
    M._failCar = alone();
    const car = M.cars[M._failCar];
    M._failAt = 0;
    expect(run(30, () => car.wreck === 2)).toBe(true);
    expect(heard).toEqual(["ai_retired engine", "ai_stopped "]);
    expect(said.some((s) => s.includes(car.profile.code))).toBe(true);
    expect(car.damage).toBeLessThan(0.3);
    expect(Math.abs(car.lat)).toBeGreaterThan(4);
    expect(car.smoking).toBe(true);
  });

  it("tells the player when the car right ahead makes a mistake, and is quiet when it is far away", () => {
    const said = [], { M, run } = field({ laps: 3, on: { onRadio: (m, who) => said.push(`${who}: ${m}`) } });
    run(40);
    const c = M.cars[1], slip = (gap) => {
      said.length = 0;
      M._ghostPlayer = false;
      M.playerPrevSpeed = 40;
      M.playerTotalDist = c.totalDist - gap;
      Object.assign(c, { slipKind: 0, slipNext: 1, slipAt: c.s, rolled: c.apex[5], v: 30, brake: 0, braking: 0 });
      M._obsScratch.sideBlockedL = M._obsScratch.sideBlockedR = false;
      M._obsScratch.hunterDs = gap;
      expect(M._stepMistake(c, 1, { ...M._env, idx: 5, kappa: 0.02, lap1: false }, null, 6, DT)).toBe(1);
      return said.join();
    };
    expect(slip(200)).toBe("");
    expect(slip(25)).toMatch(new RegExp(`^engineer: .*${c.profile.code}`));
    expect(slip(25)).toBe(""); // not again at once
  });
});

describe("the story of a race", () => {
  const car = (id, d) => ({ profile: { id, code: id.toUpperCase().slice(0, 3), name: `A ${id}` }, totalDist: d, v: 50, finished: false, retired: false, pitPhase: "track", slipKind: 0, spinTimer: 0 });
  it("keeps the classified driver on the chart through the pits and a skipped cooldown", () => {
    const race = { geom: { totalLen: 1000 }, totalLaps: 3, raceElapsedMs: 35000, playerTotalDist: 265,
      playerPrevSpeed: 20, playerInPits: true, _ghostPlayer: true, cars: [car("berg", 300), car("costa", 230)] };
    const story = new RaceStory(race);
    story.step(.3);
    expect(story.chart[0].ids).toEqual(["berg", PLAYER_ID, "costa"]);
    race.playerInPits = false;
    race._alone = true;
    race.playerFinishTimeMs = 120000;
    race.cars[0].totalDist = 2900;
    story.step(.3);
    expect(story.chart[1].ids).toEqual([PLAYER_ID, "berg", "costa"]);
    const svg = story.svg([{ isPlayer: true }, { id: "berg" }, { id: "costa" }], () => "#fff");
    expect(svg).toContain('class="line you"');
    expect(svg).toContain(">You</text>");
    expect(story.playerFights()).toEqual({});
    story.reset();
    race.playerOut = true;
    story.step(.3);
    expect(story.chart[0].ids).toEqual(["berg", "costa"]);
  });

  it("keeps the measured fight history when rivals finish after the player", () => {
    const race = { geom: { totalLen: 1000 }, totalLaps: 3, raceElapsedMs: 120000, playerTotalDist: 3000,
      playerPrevSpeed: 55, playerFinishTimeMs: 120000, _ghostPlayer: true, _alone: true,
      cars: [car("berg", 2020), car("costa", 2010)] };
    const story = new RaceStory(race);
    for (let i = 0; i < 50; i++) {
      race.raceElapsedMs += 300;
      for (const c of race.cars) c.totalDist += 15;
      story.step(.3);
    }
    expect(story.chart[0].ids[0]).toBe(PLAYER_ID);
    expect(story.fights()).toEqual([]);
    expect(story.events).toEqual([]);
  });

  it("counts a place only when it is held, and says how the race was won", () => {
    const race = { geom: { totalLen: 1000 }, totalLaps: 3, raceElapsedMs: 0, playerTotalDist: 0, playerPrevSpeed: 50, playerInPits: false, playerFinishTimeMs: null, cars: [car("berg", 20), car("costa", -60)] };
    const story = new RaceStory(race);
    let ahead = -20; // of the player over the first rival
    for (let k = 0; k < 600; k++) {
      race.raceElapsedMs += 100;
      const d = k * 5;
      if (k > 260 && k < 268) ahead = 4; else if (k > 400) ahead = 8; else ahead = -20;
      race.cars[0].totalDist = d; race.cars[1].totalDist = d - 200; race.playerTotalDist = d + ahead;
      story.step(0.1);
    }
    expect(story.events.map((e) => `${e.type} ${e.who} ${e.lap}`)).toEqual([`pass ${PLAYER_ID} 3`, `lead ${PLAYER_ID} 3`]);
    const rows = [{ isPlayer: true, pos: 1, code: "YOU" }, { id: "berg", pos: 2, code: "BER" }, { id: "costa", pos: 3, code: "COS" }];
    const told = story.report(rows).join(" ");
    expect(told).toMatch(/You took the lead on the last lap from berg and kept it\./);
    expect(told).toMatch(/You passed one car on the track and were passed by nobody\./);
    expect(told).toMatch(/Best fight: you and berg/);
    // A chart sample can still have the eventual runner-up ahead. It says
    // nothing about how the order changed after that sample.
    expect(story.report([rows[1], rows[0], rows[2]])[0]).toBe("Berg won.");
    const leader = { ...rows[1], finished: true, lapsDone: 3, finishTimeMs: 60500, penaltySec: 0 };
    const rawFirst = { ...rows[0], finished: true, lapsDone: 3, finishTimeMs: 60000, penaltySec: 2 };
    expect(story.report([leader, rawFirst, rows[2]])[0]).toBe("You crossed the line first, but with penalties the win goes to berg.");
    for (const change of [{ lapsDone: 2 }, { finished: false }, { retired: true }, { penaltySec: 0 }, { finishTimeMs: 61000 }]) {
      expect(story.report([leader, { ...rawFirst, ...change }])[0]).toBe("Berg won.");
    }
    expect(story.report([{ ...rawFirst, finishTimeMs: 61000, penaltySec: 0 }, { ...leader, penaltySec: 3 }])[0])
      .toBe("Berg crossed the line first, but with penalties the win goes to you.");
    const svg = story.svg(rows, () => "#fff");
    expect(svg.match(/class="line/g)).toHaveLength(3);
    expect(svg).not.toMatch(/NaN|undefined/);
    expect(story.playerFights().berg.swaps).toBe(1);
  });
});

describe("a rival of the season", () => {
  it("is whoever fought with the player, survives a reload and fades without new fights", () => {
    const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
    const s = new Season({ storage });
    s.open({ period: 10, circuit: "A" });
    const ids = s.field().map((p) => p.id ?? p), rows = [{ isPlayer: true, pos: 1, gridSlot: 3, bestLapMs: 80000 }, ...ids.map((id, i) => ({ id, pos: i + 2, gridSlot: i, bestLapMs: 81000 }))];
    expect(s.rival()).toBe(null);
    expect(s.rivalLine()).toBe("");
    const r = s.record({ period: 10, circuit: "A", rows, fights: { [ids[2]]: { sec: 60, swaps: 4 }, [ids[0]]: { sec: 5, swaps: 0 } } });
    expect(r.rival.id).toBe(ids[2]);
    const again = new Season({ storage });
    expect(again.rival()).toMatchObject({ id: ids[2], ahead: 1, behind: 0 });
    expect(again.rivalLine()).toMatch(/is your rival, 1 to 0 for you so far\./);
    expect(again.rivalLine([{ id: ids[1] }])).toBe("");
    for (let k = 0; k < 3; k++) again.record({ period: 10, circuit: "A", rows, fights: {} });
    expect(again.rival()).toBe(null);
  });
});
