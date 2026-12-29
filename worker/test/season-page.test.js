// What the driver page says about a season.
import { describe, expect, it } from "vitest";
import { seasonWords } from "../public/js/driver-page.js";
import { Season, SEASON_KEY, fastestFinisher } from "../public/js/season.js";
import { careerRaceResult, raceResultRows } from "../public/js/career.js";
import { RaceReport } from "../public/js/race-report.js";

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const race = (season, place) => {
  const ids = season.field().slice();
  ids.splice(place - 1, 0, "me");
  return season.record({ rows: ids.map((id, i) => ({ id, isPlayer: id === "me", pos: i + 1, gridSlot: i })) });
};

describe("the season on the driver page", () => {
  it("says nothing before the first race", () => {
    const s = new Season({ storage: memory() });
    expect(seasonWords(undefined)).toBeNull();
    expect(seasonWords(s.open({ period: 40, circuit: "One" }))).toBeNull();
  });

  it("tells the place, the tries that are left and every circuit in plain words", () => {
    const s = new Season({ storage: memory() });
    s.open({ period: 40, circuit: "One" });
    race(s, 1);
    let words = seasonWords(s.view());
    expect(words.text).toBe("Season 1, round 1 of 6. You are P1 of 8. 2 more races can improve this round.");
    expect(words.rounds.map((r) => r.text)).toEqual(["P1, 25 points", "To come", "To come", "To come", "To come", "To come"]);
    race(s, 2); race(s, 2);
    expect(seasonWords(s.view()).text).toContain("No tries left on this circuit.");
    words = seasonWords(s.open({ period: 42, circuit: "Three" }));
    expect(words.text).toContain("round 3 of 6");
    expect(words.text).toContain("You have not raced here yet.");
    expect(words.rounds.slice(0, 3).map((r) => [r.title, r.text])).toEqual([["One", "P1, 25 points"], ["Round 2", "Missed"], ["Three", "Now"]]);
  });

  it("names the champion when the six circuits are over", () => {
    const s = new Season({ storage: memory() });
    s.open({ period: 40, circuit: "One" });
    race(s, 1);
    expect(seasonWords(s.open({ period: 46, circuit: "Seven" })).text).toMatch(/^Season 1 is over\. Champion: \S.*\. You finished P\d of 8\.$/);
  });

  it("labels a saved retirement separately from a missed race without rewriting it", () => {
    const storage = memory(), s = new Season({ storage });
    s.record({ period: 20, rows: [{ id: "brenner", pos: 1 }, { isPlayer: true, pos: 2, retired: true }] });
    s.open({ period: 22 });
    const saved = storage.getItem(SEASON_KEY);
    const view = new Season({ storage }).open({ period: 22 });
    expect(seasonWords(view).rounds.slice(0, 2).map(r => r.text)).toEqual(["Retired, 0 points", "Missed"]);
    expect(storage.getItem(SEASON_KEY)).toBe(saved);
  });
});

describe("championship scoring when the red flag freezes the order", () => {
  const leader = Object.freeze({ id: "player", isPlayer: true, pos: 1, gridSlot: 2, lapsDone: 1,
    finished: true, retired: false, finishTimeMs: null, bestLapMs: 64655 });
  const rival = Object.freeze({ id: "brenner", pos: 2, finished: true, retired: false, bestLapMs: 68100 });

  it("protects the final crossing from a later withdrawal, even for a lapped finisher", () => {
    const crossed = { ...leader, finishTimeMs: 203165, lapsDone: 2, lapsDown: 1 };
    expect(careerRaceResult(crossed, 3, true)).toMatchObject({ finished: true, laps: 2 });
    for (const finishTimeMs of [null, 0, Infinity, NaN]) {
      expect(careerRaceResult({ ...leader, finishTimeMs }, 3, true).finished).toBe(false);
    }
    expect(careerRaceResult({ ...crossed, retired: true }, 3, true).finished).toBe(false);
    expect(careerRaceResult({ ...crossed, finished: false }, 3, true).finished).toBe(false);
  });

  it("keeps the earlier win when a withdrawn retry led at the red flag", () => {
    const storage = memory(), first = new Season({ storage });
    first.record({ period: 42, rows: [leader, rival] });
    const retry = new Season({ storage });
    retry.setGoal({ type: "clean" });
    const result = retry.record({ period: 42, rows: raceResultRows([leader, rival], true) });
    expect(result).toMatchObject({ counted: true, improved: false, points: 26, triesLeft: 1, goal: { done: false } });
    const saved = new Season({ storage });
    expect(saved.data.rounds[0]).toMatchObject({ fast: "player", tries: 2 });
    expect(seasonWords(saved.view()).rounds[0].text).toBe("P1, 26 points");
  });

  it("counts the driver's own crossing even behind a leader, excluding a car that rolled home empty", () => {
    const lapped = { ...leader, pos: 2, lapsDone: 2, lapsDown: 1, finishTimeMs: 204000 };
    const field = [{ ...rival, pos: 1, finishTimeMs: 203165 }, lapped];
    for (const leftAtPlayerFlag of [true, false]) {
      const rows = raceResultRows(field, true, leftAtPlayerFlag);
      const result = new Season({ storage: memory() }).record({ period: 42, rows });
      expect(rows[1].finishTimeMs).toBe(204000);
      expect(result.points).toBe(leftAtPlayerFlag ? 0 : 19);
      expect(careerRaceResult(rows[1], 3).finished).toBe(!leftAtPlayerFlag);
    }
  });

  it("leaves the bonus empty without an eligible lap and breaks ties in classification order", () => {
    const withdrawn = raceResultRows([leader], true)[0];
    const noLap = { ...rival, bestLapMs: null };
    expect(fastestFinisher([withdrawn, noLap])).toBeNull();
    expect(fastestFinisher([withdrawn, rival, { ...rival, id: "sato" }])).toBe(rival);
  });

  it.each([
    [true, null, 0, "brenner", "Retired, 0 points"],
    [false, null, 26, "player", "P1, 26 points"],
    [true, 203165, 26, "player", "P1, 26 points"],
  ])("agrees across results, report and reload with withdrawal=%s and crossing=%s", (left, crossing, points, fast, label) => {
    const storage = memory(), s = new Season({ storage });
    const original = Object.freeze({ ...leader, finishTimeMs: crossing });
    const rows = raceResultRows([original, rival], left);
    expect(rows.map(r => r.id)).toEqual(["player", "brenner"]);
    expect(rows[0]).not.toBe(original);
    expect(rows[0]).toMatchObject({ pos: 1, retired: !points, finished: !!points, finishTimeMs: crossing });
    expect(careerRaceResult(rows[0], 3, left).finished).toBe(!!points);
    s.setGoal({ type: "beat", rival: rival.id });
    const result = s.record({ period: 42, rows });
    expect(result).toMatchObject({ points, counted: true, triesLeft: 2, goal: { done: !!points } });
    const log = new RaceReport(), race = { raceElapsedMs: 217000, stewards: { list: () => [] } };
    log.redFlag(race);
    const report = log.finish(race, rows, "club", true, result);
    expect(report.classification[0]).toMatchObject({ retired: !points, position: 1, finishTimeMs: crossing });
    expect(report.season.bestRoundPoints).toBe(points);
    const resumed = new Season({ storage }), view = resumed.open({ period: 42 });
    expect(resumed.data.rounds[0].fast).toBe(fast);
    expect(view.table.find(r => r.isPlayer)).toMatchObject({ points, wins: points ? 1 : 0 });
    expect(view.table.find(r => r.id === rival.id).points).toBe(points ? 18 : 19);
    expect(view.rounds[0].winner).toBe(points ? "You" : "");
    expect(seasonWords(view).rounds[0].text).toBe(label);
  });
});
