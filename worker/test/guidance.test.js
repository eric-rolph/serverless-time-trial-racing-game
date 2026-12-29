import { guidePace, speedPlan } from "../public/js/guide-lap.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardRows, ghostPlan, goalLine, medalOf, medalTimes, nextGoal, nextMedal, placeOf, standingLine } from "../public/js/next-goal.js";
import { adviceFor, matchedGearReference, plannedReference, QUIET_SEC, turnTimes, turnWindows } from "../public/js/lap-advice.js";
import { Career, CAREER_KEY, careerRaceResult, outlinePath, packOutline } from "../public/js/career.js";
import { guardNameBox, nameProblem, refereeState } from "../public/js/result-view.js";
import { firstSteps, hintFor, HINTS, keyLine } from "../public/js/first-steps.js";
import { challengeCard, challengeLink, challengeText, readChallenge } from "../public/js/challenge.js";

afterEach(() => vi.unstubAllGlobals());

const people = (n, first = 100000, step = 500) => Array.from({ length: n }, (_, i) => ({ name: "d" + i, ms: first + i * step, pubkey: "k" + i }));
const HOUSE = { author: 100000, gold: 106000, silver: 115000, bronze: 130000 };

describe("next target", () => {
  it("has nothing to say about an empty board without house laps", () => {
    expect(nextGoal([], null, 100000)).toBeNull();
    expect(nextGoal(null, null, null)).toBeNull();
    expect(ghostPlan("next", [], null, 100000)).toEqual({ kind: "best" });
  });
  it("names the slowest faster lap, with 1, 3 and 100 entries", () => {
    expect(nextGoal(people(1), null, 100400)).toMatchObject({ name: "d0", rank: 1, gapMs: 400 });
    expect(nextGoal(people(3), null, 100700)).toMatchObject({ name: "d1", rank: 2, gapMs: 200 });
    expect(nextGoal(people(100), null, 125100)).toMatchObject({ name: "d50", rank: 51, gapMs: 100 });
  });
  it("never sets a target more than 6 % away, and never yourself", () => {
    expect(nextGoal(people(1), null, 107000)).toBeNull();
    expect(nextGoal(people(1), null, 106300)).toMatchObject({ name: "d0" });
    expect(nextGoal(people(3), null, 100700, { ownKey: "k1" })).toMatchObject({ name: "d0" });
    expect(nextGoal(people(3), null, 100000)).toBeNull(); // already first
  });
  it("puts house laps between the people, without a rank", () => {
    const rows = boardRows(people(3, 104000, 4000), HOUSE);
    expect(rows.map((r) => r.house ? r.level : r.rank)).toEqual(["author", 1, "gold", 2, 3, "silver", "bronze"]);
    expect(nextGoal(people(3, 104000, 4000), HOUSE, 116000)).toMatchObject({ house: true, level: "silver", gapMs: 1000 });
  });
  it("starts a driver without a lap against the slowest lap there is", () => {
    expect(nextGoal([], HOUSE, null)).toMatchObject({ level: "bronze", gapMs: null });
  });
  it("follows the ghost setting", () => {
    const list = people(3);
    expect(ghostPlan("off", list, HOUSE, 100700)).toEqual({ kind: "off" });
    expect(ghostPlan("best", list, HOUSE, 100700)).toEqual({ kind: "best" });
    expect(ghostPlan("first", list, HOUSE, 100700)).toMatchObject({ kind: "entry", rank: 1 });
    expect(ghostPlan("first", list, HOUSE, 100000, "k0")).toEqual({ kind: "best" });
    expect(ghostPlan("next", list, null, 100700)).toMatchObject({ kind: "entry", rank: 2 });
    expect(ghostPlan("next", [], HOUSE, 107000)).toMatchObject({ kind: "house", level: "gold" });
  });
  it("writes the lines a player reads", () => {
    const goal = nextGoal([{ name: "tess_k", ms: 109100, pubkey: "t" }], null, 109510);
    expect(goalLine(goal)).toBe("Next \u00b7 tess_k 1:49.1 (\u22120.4)");
    expect(standingLine(4, goal)).toBe("P4 \u00b7 0.41 s to tess_k");
    expect(standingLine(1, null)).toBe("P1 \u00b7 Fastest lap of this circuit");
    expect(placeOf(people(5), 101200)).toBe(4);
  });
  it("measures medals from the author's lap, and from the leader only without one", () => {
    const fixed = medalTimes({ author: 100000 }, 90000);
    expect(fixed).toMatchObject({ gold: 106000, silver: 115000, bronze: 130000, fixed: true });
    expect(medalTimes(null, 100000)).toMatchObject({ gold: 102000, silver: 108000, bronze: 120000, fixed: false });
    expect(medalTimes(null, null)).toBeNull();
    expect([105000, 114000, 129000, 140000].map((ms) => medalOf(ms, fixed))).toEqual(["gold", "silver", "bronze", null]);
    expect(nextMedal(115840, fixed)).toMatchObject({ level: "silver", gapMs: 840 });
    expect(nextMedal(105000, fixed)).toBeNull();
  });
});

// A 2 km circuit of four turns. A lap is a speed profile over distance; time follows from it.
const BINS = 640, S = 800, LENGTH = 2000;
const guide = { length: LENGTH, distance: Float64Array.from({ length: S + 1 }, (_, i) => i * LENGTH / S),
  turns: [100, 300, 500, 700].map((peakIdx, i) => ({ start: peakIdx - 16, end: peakIdx + 16, peakIdx, direction: i % 2 ? -1 : 1 })) };
const bin = (m) => Math.round(m / LENGTH * BINS);
function drive(change = {}) {
  const g = { speed: new Float32Array(BINS + 1), brake: new Float32Array(BINS + 1), throttle: new Float32Array(BINS + 1).fill(1), tick: new Uint32Array(BINS + 1), x: new Float32Array(BINS + 1), z: new Float32Array(BINS + 1) };
  const c = { brakeAt: [60, 60, 60, 60], apex: [20, 20, 20, 20], gasLate: [0, 0, 0, 0], top: [50, 50, 50, 50], wide: [0, 0, 0, 0], ...change };
  let time = 0;
  for (let b = 0; b <= BINS; b++) {
    const m = b * LENGTH / BINS;
    let v = 50;
    guide.turns.forEach((t, i) => {
      const a = t.peakIdx * LENGTH / S, d = m - a, half = 40;
      if (d < 0 && d > -c.brakeAt[i] - half) { v = Math.min(v, d > -half ? c.apex[i] : c.apex[i] + (50 - c.apex[i]) * (-d - half) / c.brakeAt[i]); if (d <= -half + 2) g.brake[b] = 0.8; g.throttle[b] = 0; }
      if (d >= 0 && d < 250) { const gone = Math.max(0, d - c.gasLate[i]); v = Math.min(v, Math.min(c.top[i], Math.sqrt(c.apex[i] ** 2 + 2 * 9 * gone))); if (d < c.gasLate[i]) g.throttle[b] = 0; }
      if (d >= 0 && d < 60) g.z[b] = (t.direction > 0 ? -1 : 1) * c.wide[i] * Math.sin(Math.PI * d / 60);
    });
    g.speed[b] = v;
    g.x[b] = m;
    if (b) time += LENGTH / BINS / ((g.speed[b] + g.speed[b - 1]) / 2);
    g.tick[b] = Math.round(time * 400);
  }
  return g;
}
const at = (i, value, rest) => [0, 1, 2, 3].map((k) => (k === i ? value : rest));

describe("one sentence of advice", () => {
  const reference = drive();
  it("splits the lap between the turns without a gap", () => {
    const w = turnWindows(guide, BINS);
    expect(w[0].from).toBe(0);
    expect(w[3].to).toBe(BINS);
    for (let i = 1; i < 4; i++) expect(w[i].from).toBe(w[i - 1].to);
  });
  it("finds the planted mistake in six laps: right turn, right reason", () => {
    const laps = [
      [{ lap: drive({ brakeAt: at(1, 95, 60) }) }, 2, "brakedEarly"],
      [{ lap: drive({ brakeAt: at(2, 45, 60), apex: at(2, 16, 20), wide: at(2, 2.5, 0) }) }, 3, "lateAndWide"],
      [{ lap: drive({ apex: at(0, 15, 20) }) }, 1, "slowApex"],
      [{ lap: drive({ gasLate: at(3, 16, 0) }) }, 4, "lateThrottle"],
      [{ lap: drive({ top: at(1, 38, 50) }) }, 2, "straight"],
      [{ lap: drive({ apex: at(2, 14, 20) }), offTrack: [0.63] }, 3, "offTrack"],
    ];
    const found = laps.map(([o]) => { const a = adviceFor({ reference, guide, ...o }); return [a.turn, a.rule]; });
    expect(found).toEqual(laps.map(([, turn, rule]) => [turn, rule]));
  });
  it("says it with numbers", () => {
    const a = adviceFor({ lap: drive({ brakeAt: at(1, 95, 60) }), reference, guide });
    expect(a.text).toMatch(/^T2 cost you \d\.\d\d s\. You braked 3\d m early\.$/);
    expect(a.worst[0]).toMatchObject({ index: 1 });
    expect(adviceFor({ lap: drive({ apex: at(0, 15, 20) }), reference, guide, unit: "mph" }).text).toContain("11 mph slower");
  });
  it("keeps the other expensive turns ready, dearest first", () => {
    const a = adviceFor({ lap: drive({ brakeAt: at(1, 95, 60), apex: at(0, 14, 20), gasLate: at(3, 16, 0) }), reference, guide });
    expect(a.worst).toHaveLength(3);
    expect(a.worst[0]).toMatchObject({ turn: a.turn, rule: a.rule, text: a.text });
    expect(new Set(a.worst.map((w) => w.turn))).toEqual(new Set([1, 2, 4]));
    for (let i = 1; i < 3; i++) expect(a.worst[i].lossSec).toBeLessThanOrEqual(a.worst[i - 1].lossSec);
    for (const w of a.worst) { expect(w.text).toMatch(/^T\d+ cost you \d/); expect(w.tip.length).toBeGreaterThan(10); }
  });
  it("reports the measured exit loss without prescribing full throttle on a matched pedal trace", () => {
    const lap = drive({ top: at(1, 38, 50) });
    const reference = drive();
    lap.throttle.set(reference.throttle);
    const advice = adviceFor({ lap, reference, guide, compareGears: false });
    expect(advice.rule).toBe("straight");
    expect(advice.text).toMatch(/after the exit/);
    expect(advice.tip).toMatch(/exit speed/i);
    expect(advice.tip).not.toMatch(/full throttle/i);
  });

  it("sees a car that rolls into the turn on neither pedal", () => {
    const lap = drive({ apex: at(1, 19, 20) }), w = turnWindows(guide, BINS)[1];
    for (let b = w.apex - bin(70); b < w.apex; b++) { lap.brake[b] = 0; lap.throttle[b] = 0; }
    const held = drive(); for (let b = w.apex - bin(70); b < w.apex; b++) held.brake[b] = Math.max(held.brake[b], 0.3);
    expect(adviceFor({ lap, reference: held, guide })).toMatchObject({ turn: 2, rule: "coasted" });
  });
  it("notices a turn that is different every lap", () => {
    const lap = drive({ apex: at(2, 18.6, 20) });
    const history = [0, 0.4, 0.1].map((d) => turnTimes(lap, guide).map((t, i) => (i === 2 ? t + d : t)));
    expect(adviceFor({ lap, reference, guide, history })).toMatchObject({ turn: 3, rule: "inconsistent" });
  });
  it("keeps quiet below 0.08 s", () => {
    const a = adviceFor({ lap: drive({ apex: at(1, 19.7, 20) }), reference, guide });
    expect(a).toMatchObject({ turn: null, rule: "clean", worst: [] });
    expect(a.text).not.toMatch(/T\d+ cost/);
    expect(QUIET_SEC).toBe(0.08);
    expect(adviceFor({ lap: drive(), reference: null, guide })).toBeNull();
  });
  it("has a reference for the first lap on a circuit nobody has driven", () => {
    const n = 720, r = 150, straight = 260;
    const center = Array.from({ length: n }, (_, i) => { // two straights and two half circles
      const p = i / n * (2 * straight + 2 * Math.PI * r); let s = p;
      if (s < straight) return [s, 0, 0]; s -= straight;
      if (s < Math.PI * r) return [straight + r * Math.sin(s / r), 0, r - r * Math.cos(s / r)]; s -= Math.PI * r;
      if (s < straight) return [straight - s, 0, 2 * r]; s -= straight;
      return [-r * Math.sin(s / r), 0, r + r * Math.cos(s / r)];
    });
    const distance = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) distance[i + 1] = distance[i] + Math.hypot(center[(i + 1) % n][0] - center[i][0], center[(i + 1) % n][2] - center[i][2]);
    const own = { distance, length: distance[n], turns: [{ start: 170, end: 350, peakIdx: 260, direction: 1 }, { start: 530, end: 710, peakIdx: 620, direction: 1 }] };
    const plan = plannedReference({ S: n, center, tangent: center, up: center }, own);
    // At a sustained bend the standing-start profile has reached its
    // corner limit. Match the speed envelope used by a real wet guide.
    const tangent = center.map(([x, , z], i) => {
      const [nx, , nz] = center[(i + 1) % n];
      const ds = Math.hypot(nx - x, nz - z);
      return [(nx - x) / ds, 0, (nz - z) / ds];
    });
    const course = { S: n, center, tangent };
    const wet = plannedReference(course, own, true, n);
    const { lateral, braking } = guidePace(true);
    const speeds = speedPlan(course, lateral, braking, true);
    for (const i of [260, 620]) expect(wet.speed[i]).toBeCloseTo(speeds[i], 3);
    for (let b = 1; b <= BINS; b++) expect(plan.tick[b]).toBeGreaterThanOrEqual(plan.tick[b - 1]);
    expect(plan.speed[0]).toBe(0);
    const slow = { ...plan, planned: false, tick: plan.tick.map((t, b) => t + (b > 400 ? 300 : 0)) };
    expect(adviceFor({ lap: slow, reference: plan, guide: own }).text).toMatch(/^T2 cost you 0\.7\d s\./);
  });
});

const memory = (seed = {}) => { const m = new Map(Object.entries(seed)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), key: (i) => [...m.keys()][i], get length() { return m.size; }, m }; };
const DAY = 86_400_000;
const circuit = (i) => ({ id: (0x1000 + i).toString(16).padStart(16, "0"), name: "Orchard Yards City Circuit " + i, authorMs: 100000, lengthM: 2673,
  outline: packOutline(Array.from({ length: 90 }, (_, k) => [Math.cos(k / 14.3 + i) * 300, 0, Math.sin(k / 14.3) * 200])) });

describe("career", () => {
  it("credits completed laps at the flag, including a lapped finish and a shortened race", () => {
    const store = memory(), track = { ...circuit(1), lengthM: 2000 };
    const career = new Career(store);
    career.drive(80_000);
    const lapped = { pos: 4, finished: true, lapsDone: 8, lapsDown: 2 };
    const first = career.race({ circuit: track, ...careerRaceResult(lapped, 8) });
    expect(first).toContain("charge");
    expect(first).not.toContain("km100");
    const next = new Career(store);
    expect(next.totals()).toMatchObject({ km: 96, races: 1, podiums: 0 });
    const red = { pos: 2, finished: true, lap: 3, lapsDone: 2, lapsDown: 0 };
    expect(next.race({ circuit: track, ...careerRaceResult(red, 3) })).toContain("km100");
    next.race({ circuit: track, ...careerRaceResult({ pos: 1, finished: true, lapsDone: 10 }, 1) });
    expect(new Career(store).totals()).toMatchObject({ km: 120, races: 3, wins: 1, podiums: 2 });
  });

  it("preserves retirement and rescue exclusions even in a frozen order", () => {
    const career = new Career(null), track = circuit(2);
    for (const retired of [true, false]) {
      const row = { pos: 1, retired, finished: !retired, lapsDone: 5 };
      const result = careerRaceResult(row, 5, !retired);
      expect(result).toMatchObject({ finished: false, laps: 0 });
      expect(career.race({ circuit: track, ...result })).toEqual([]);
    }
    expect(career.totals()).toMatchObject({ km: 0, races: 2, wins: 0, podiums: 0 });
  });

  it("remembers three circuits and two races", () => {
    let now = 20000 * DAY; const store = memory(), career = new Career(store, () => now);
    for (const [i, ms, medal] of [[0, 129000, "bronze"], [1, 114000, "silver"], [2, 105000, "gold"]]) {
      career.lap({ circuit: circuit(i), ms, medal, rank: 12 - i });
      career.lap({ circuit: circuit(i), ms: ms + 900, medal: null });
      now += 3 * DAY;
    }
    career.race({ circuit: circuit(2), position: 1, grid: 6, laps: 3 });
    career.race({ circuit: circuit(2), position: 3, grid: 4, laps: 3 });
    const t = new Career(store, () => now).totals();
    expect(t).toMatchObject({ circuits: 3, gold: 1, silver: 1, bronze: 1, laps: 6, races: 2, wins: 1, podiums: 2, streak: 3 });
    expect(t.km).toBeCloseTo(12 * 2.673, 3);
    expect(career.circuits()[0]).toMatchObject({ ms: 105000, medal: "gold", rank: 10, laps: 2 });
    expect(career.circuits()[0].pace).toBeCloseTo(1.05);
    const got = career.achievements().filter((a) => a.day).map((a) => a.id);
    expect(got).toEqual(expect.arrayContaining(["first", "bronze", "silver", "gold", "race", "win", "charge", "top10"]));
    expect(career.achievements()).toHaveLength(20);
  });
  it("keeps 200 circuits under 40 KB, and drops the oldest after that", () => {
    const store = memory(); let now = 20000 * DAY; const career = new Career(store, () => now);
    career.sim = "0123456789abcdef";
    for (let i = 0; i < 210; i++) { now += 3 * DAY; career.lap({ circuit: circuit(i), ms: 95000 + i * 13, medal: "silver", rank: 57 }); }
    expect(career.circuits()).toHaveLength(200);
    expect(new TextEncoder().encode(store.m.get(CAREER_KEY)).length).toBeLessThan(40 * 1024);
    expect(career.streak()).toBeGreaterThanOrEqual(199);
  });
  it("keeps the prior car's PB, medal, rank and house lap together without counting the circuit twice", () => {
    const store = memory(), old = new Career(store), track = circuit(1);
    for (let i = 0; i < 9; i++) old.lap({ circuit: track, ms: 101000, medal: "gold", rank: 1 });
    const next = new Career(store);
    next.sim = "0123456789abcdef";
    const revised = { ...track, authorMs: 105000 };
    const achievements = next.lap({ circuit: revised, ms: 118000, medal: "silver" });
    expect(achievements).toContain("ten");
    expect(achievements).not.toContain("apex"); // old PB is faster than the new author
    expect(next.circuits().find((c) => c.sim === next.sim)).toMatchObject({
      ms: 118000, rank: null, authorMs: 105000, medal: "silver", laps: 1, name: track.name,
    });
    next.rank(revised, 27);
    const again = new Career(store);
    again.sim = next.sim;
    expect(again.circuits().find((c) => c.sim === "")).toMatchObject({
      ms: 101000, rank: 1, authorMs: 100000, medal: "gold", name: expect.stringContaining("Earlier car"),
    });
    expect(again.circuits().find((c) => c.sim === next.sim).rank).toBe(27);
    expect(again.totals()).toMatchObject({ circuits: 1, laps: 10, gold: 1, silver: 0, km: 26.73 });
    expect(again.licence()).toMatchObject({ id: "bronze", have: 1 });
    again.sim = "fedcba9876543210";
    again.lap({ circuit: { ...track, authorMs: null }, ms: 125000 });
    expect(again.circuits().find((c) => c.sim === again.sim)).toMatchObject({ ms: 125000, rank: null, authorMs: null, medal: null });
  });
  it("adopts dry laps by build without promoting an old lap on today's circuit", () => {
    const track = circuit(1), sim = "0123456789abcdef", previous = "fedcba9876543210";
    const store = memory({
      [`sttr-best-${track.id}-${previous}-w5`]: '{"lapTicks":40000}',
      [`sttr-best-${track.id}-${previous}-w5-wet`]: '{"lapTicks":38000}',
      [`sttr-best-${track.id}-${sim}-w5`]: '{"lapTicks":42000}',
    });
    const career = new Career(store);
    career.sim = sim;
    career.adopt(track, 105000, "silver");
    expect(career.totals()).toMatchObject({ circuits: 1, laps: 2, silver: 1 });
    expect(career.circuits().find((c) => c.sim === previous)).toMatchObject({ ms: 100000, medal: null });
    expect(career.circuits().find((c) => c.sim === sim)).toMatchObject({ ms: 105000, medal: "silver" });
  });
  it("starts from the best laps a player already has, once", () => {
    const store = memory({ ["sttr-best-" + circuit(7).id + "-abc-w5"]: '{"lapTicks":42000,"logB64":"AAAA"}', ["sttr-best-" + circuit(1).id + "-abc-w5"]: '{"lapTicks":41000,"logB64":"AAAA"}', ["sttr-best-" + circuit(8).id + "-abc-w5-wet"]: '{"lapTicks":50000}' });
    const career = new Career(store);
    expect(career.adopt(circuit(1), 102500, "gold")).toBe(true);
    expect(career.adopt(circuit(1), 102500, "gold")).toBe(false);
    expect(career.totals()).toMatchObject({ circuits: 2, laps: 2, gold: 1 });
    expect(career.circuits().find((c) => c.name === "Earlier circuit").ms).toBe(105000);
  });
  it("survives damaged storage and no storage at all", () => {
    expect(new Career(memory({ [CAREER_KEY]: "{oops" })).totals().laps).toBe(0);
    expect(new Career(memory({ [CAREER_KEY]: '{"v":1,"c":[1,["a"]],"t":"x"}' })).circuits()).toHaveLength(1);
    const broken = new Career({ getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } });
    expect(broken.lap({ circuit: circuit(0), ms: 90000 })).toContain("first");
  });
  it("draws an outline from its packed points", () => {
    expect(outlinePath(circuit(0).outline)).toMatch(/^M[\d. ]+Q.*Z$/);
    expect(outlinePath("")).toBe("");
  });
});

describe("the result page", () => {
  it("turns the referee's words into one state", () => {
    expect(refereeState("Referee \u00b7 replaying your lap")).toMatchObject({ state: "checking" });
    expect(refereeState("Accepted \u00b7 World rank #6 \u00b7 Silver \u00b7 Verified")).toEqual({ state: "accepted", rank: 6, text: "World rank #6 \u00b7 Verified" });
    expect(refereeState("Submission failed (network)")).toMatchObject({ state: "failed", text: expect.stringContaining("kept") });
    expect(refereeState("Something new")).toEqual({ state: "other", text: "Something new" });
  });
  it("refuses a name that is a held key", () => {
    expect(nameProblem("wwwwwwwwwwwwwwwwwwww")).not.toBe("");
    expect(nameProblem("   ")).not.toBe("");
    for (const name of ["Ann", "W", "tess_k", "\u5c71\u7530"]) expect(nameProblem(name)).toBe("");
  });
  it("keeps the box empty while W is held, and lets N open it afterwards", () => {
    const el = () => Object.assign(new EventTarget(), { value: "", textContent: "", hidden: false, contains: () => false, getClientRects: () => [1], focus() {} });
    const target = new EventTarget(), box = el(), input = el(), hint = el();
    const real = vi.fn();
    vi.stubGlobal("HTMLElement", { prototype: { focus: real } });
    vi.stubGlobal("document", { activeElement: null, getElementById: () => null });
    let time = 0;
    const key = (type, code, repeat = false) => Object.assign(new Event(type, { cancelable: true }), { code, repeat, key: code.replace("Key", "").toLowerCase() });
    const guard = guardNameBox({ box, input, button: el(), hint, target, now: () => time });
    target.dispatchEvent(key("keydown", "KeyW"));
    guard.opened();
    input.focus();                                  // the page may ask, only the player gets it
    expect(real).not.toHaveBeenCalled();
    const stray = key("keydown", "KeyW", true);
    input.dispatchEvent(stray);
    expect(stray.defaultPrevented).toBe(true);
    target.dispatchEvent(key("keydown", "KeyN"));
    expect(real).not.toHaveBeenCalled();
    target.dispatchEvent(key("keyup", "KeyN"));
    time = 1000; target.dispatchEvent(key("keyup", "KeyW"));
    time = 1200; target.dispatchEvent(key("keydown", "KeyN"));
    expect(real).not.toHaveBeenCalled();            // 200 ms after the last driving key
    target.dispatchEvent(key("keyup", "KeyN"));
    time = 1301; target.dispatchEvent(key("keydown", "KeyN"));
    expect(real).toHaveBeenCalledOnce();
    const letter = key("keydown", "KeyW");
    input.dispatchEvent(letter);
    expect(letter.defaultPrevented).toBe(false);
  });
});

describe("the first laps", () => {
  it.each([["thumb", "Slide to steer"], ["buttons", "Tap arrows to steer"], ["tilt", "Tilt to steer"]])(
    "names %s and only the available pedals on the loading screen, grid and track", (steer, phrase) => {
      const pad = { classList: { contains: () => false } };
      vi.stubGlobal("document", {
        getElementById: () => pad,
        createElement: () => ({ textContent: "", append(text) { this.textContent += text; } }),
      });
      const guide = () => keyLine("touch").map((node) => node.textContent);
      for (const autoGas of [false, true]) {
        pad.classList.contains = () => false;
        vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ steer, autoGas }) });
        expect(guide()).toEqual([phrase, autoGas ? "Auto gas · hold Brake to slow" : "Gas and Brake on the right"]);
        // Changing setup without reloading must win over the loading screen's values.
        pad.classList.contains = (name) => name === steer || (name === "auto" && !autoGas);
        expect(guide()[1]).toBe(autoGas ? "Gas and Brake on the right" : "Auto gas · hold Brake to slow");
        expect(firstSteps.lineBox("touch").textContent).toBe(phrase);
      }
    });
  const calm = { speed: 30, progress: 0.3, offTrack: false, spin: false, toTurnM: null, sector: 0, ghostNear: false, line: true };
  it("speaks when it matters, once each", () => {
    const said = new Set();
    expect(hintFor(calm, said)).toBeNull();
    expect(hintFor({ ...calm, toTurnM: 200 }, said)).toBe("brake");
    said.add("brake");
    expect(hintFor({ ...calm, toTurnM: 200 }, said)).toBeNull();
    expect(hintFor({ ...calm, toTurnM: 200, line: false }, said)).toBeNull(); // the same advice in other words
    expect(hintFor({ ...calm, ghostNear: true }, said)).toBe("ghost");
    expect(hintFor({ ...calm, ghostNear: true }, new Set())).toBeNull(); // braking comes first
    expect(hintFor({ ...calm, progress: 0.97, sector: 0 }, said)).toBeNull(); // on the grid, behind the line
    expect(hintFor({ ...calm, progress: 0.97, sector: 3, race: true }, said)).toBeNull();
    expect(hintFor({ ...calm, offTrack: true, spin: true }, said)).toBe("spin");
    expect(hintFor({ ...calm, offTrack: true }, said)).toBe("grass");
    expect(hintFor({ ...calm, progress: 0.9, sector: 3 }, said)).toBe("sector");
    said.add("sector");
    expect(hintFor({ ...calm, progress: 0.9, sector: 3 }, said)).toBe("finish");
  });
  it("is quiet after six, and every hint fits one short line or two", () => {
    expect(hintFor({ ...calm, spin: true }, new Set(["a", "b", "c", "d", "e", "f"]))).toBeNull();
    for (const text of Object.values(HINTS)) expect(text.length).toBeLessThan(80);
  });
});

describe("a challenge", () => {
  const track = "0123456789abcdef", key = "a17f3c9e21d4b806";
  it("reads its own links and nothing else", () => {
    const link = new URL(challengeLink("https://example.test", track, key.repeat(4)));
    expect(readChallenge(link)).toEqual({ track, vs: key });
    expect(readChallenge(new URL(challengeLink("https://example.test", track)))).toEqual({ track, vs: null });
    for (const bad of ["", "?t=1234", "?t=<script>", "?vs=" + key, "?t=" + track + "0"]) expect(readChallenge({ search: bad })).toBeNull();
    expect(readChallenge({ search: "?t=" + track + "&vs=../../x" })).toEqual({ track, vs: null });
  });
  it("offers the lap, or says plainly that it is over", () => {
    const entries = [{ name: "tess_k", ms: 109120, pubkey: "b".repeat(64) }, { name: "Vela", ms: 110000, pubkey: key.repeat(4) }];
    expect(challengeCard({ track, vs: key }, { hash: track, entries })).toMatchObject({ go: "Accept", rank: 2, text: expect.stringMatching(/^Vela drove 1:50\.000/) });
    expect(challengeCard({ track, vs: "f".repeat(16) }, { hash: track, entries })).toMatchObject({ go: "Drive", text: expect.stringContaining("no longer") });
    expect(challengeCard({ track, vs: key }, { hash: "f".repeat(16), entries })).toMatchObject({ old: true, text: expect.stringContaining("over") });
    expect(challengeCard({ track, vs: key }, { hash: "f".repeat(16), archived: true })).toMatchObject({ go: "Open it" });
    expect(challengeCard(null)).toBeNull();
    expect(challengeText({ ms: 109120, circuit: "Orchard Yards" })).toBe("I drove 1:49.120 on Orchard Yards. Can you beat it?");
  });
});

describe("extended lap coaching rules", () => {
  it("leaves automatic, mixed-mode, unclean or different setups out of gear coaching", () => {
    const car = { gearing: 0, wing: 0, bias: 0 };
    const ref = { graph: drive(), wet: false };
    expect(matchedGearReference(true, car, false, ref)).toBe(true);
    expect(matchedGearReference(false, car, false, ref)).toBe(false);
    expect(matchedGearReference(true, car, true, ref)).toBe(false);
    expect(matchedGearReference(true, car, false, { ...ref, limits: true })).toBe(false);
    for (const key of Object.keys(car)) {
      const setup = { ...car, [key]: 1 };
      expect(matchedGearReference(true, setup, false, ref)).toBe(false);
      expect(matchedGearReference(true, setup, false, { ...ref, setup })).toBe(true);
    }
  });

  it("compares a stable apex choice on matched manual laps, never an automatic or planned one", () => {
    const reference = drive();
    const lap = drive({ apex: [19, 20, 20, 20], top: [46, 50, 50, 50] });
    reference.gear = new Uint8Array(BINS + 1).fill(3);
    lap.gear = new Uint8Array(BINS + 1).fill(4);
    const read = () => adviceFor({ lap, reference, guide });
    expect(read()).toMatchObject({ rule: "wrongGear", text: expect.stringMatching(/4.*3/) });
    expect(adviceFor({ lap, reference, guide, compareGears: false }).rule).not.toBe("wrongGear");
    reference.planned = true;
    expect(read().rule).not.toBe("wrongGear");
    reference.planned = false;
    lap.gear[bin(250) + 1] = 3;
    expect(read().rule).not.toBe("wrongGear");
    lap.gear.fill(2);
    expect(read()).toMatchObject({ rule: "wrongGear", text: expect.stringMatching(/2.*3/),
      tip: expect.stringMatching(/higher/) });
    reference.gear.fill(4);
    expect(read().rule).not.toBe("wrongGear");
    reference.gear.fill(0);
    expect(read().rule).not.toBe("wrongGear");
  });

  it("diagnoses front lockups and wrong apex gear when optional trace channels are present", () => {
    const ref = drive();
    const locked = drive({ apex: [14, 20, 20, 20] });
    locked.lockupMask = new Uint8Array(BINS + 1);
    for (let b = bin(160); b <= bin(240); b++) locked.lockupMask[b] = 1;
    const advLock = adviceFor({ lap: locked, reference: ref, guide });
    expect(advLock.rule).toBe("lockedBrakes");

    const highGear = drive({ apex: [19, 20, 20, 20], top: [46, 50, 50, 50] });
    ref.gear = new Uint8Array(BINS + 1).fill(3);
    highGear.gear = new Uint8Array(BINS + 1).fill(3);
    for (let b = bin(210); b <= bin(290); b++) highGear.gear[b] = 4;
    const advGear = adviceFor({ lap: highGear, reference: ref, guide });
    expect(advGear.rule).toBe("wrongGear");
  });
});
