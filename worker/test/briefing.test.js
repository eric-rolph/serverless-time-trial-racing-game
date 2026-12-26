import { describe, expect, it } from "vitest";
import { fitting, ladder, nextStep, snapshot, turnOfTheDay, visitNews } from "../public/js/briefing.js";
import { Career } from "../public/js/career.js";
import { aroundYou } from "../public/js/next-goal.js";
import { lossAlong, lossLevels, stretches } from "../public/js/lap-review.js";

const board = [["anna", 80000], ["ben", 81000], ["cleo", 82500], ["dan", 90000]].map(([name, ms]) => ({ name, ms, pubkey: name }));
const house = { author: 78000 };

describe("what the start screen says", () => {
  it("puts the times to beat and your own in one ladder", () => {
    const rows = ladder(board, house, 82000);
    expect(rows.map((r) => r.kind)).toEqual(["leader", "you", "gold", "silver", "bronze"]);
    expect(rows.find((r) => r.kind === "you").rank).toBeNull();
    expect(ladder(board, house, 82500, "cleo").find(r => r.kind === "you").rank).toBe(3);
    expect(rows.find((r) => r.kind === "gold").name).toBe("Gold medal"); // not the house lap of the same name
    expect(rows.filter((r) => r.won).map((r) => r.kind)).toEqual(["gold", "silver", "bronze"]);
    expect(ladder([], null, null)).toEqual([]);
    expect(ladder(board, house, 80000, "anna").map((r) => r.kind)).not.toContain("leader"); // you are the leader yourself
  });
  it("drops the medals that matter least when there is no room", () => {
    const kinds = (ms) => fitting(ladder(board, house, ms)).map((r) => r.kind);
    expect(kinds(82000)).toEqual(["leader", "you", "gold", "silver"]); // all won: the easiest goes
    expect(fitting(ladder(board, { author: 60000 }, 95000)).map((r) => r.kind)).toEqual(["silver", "bronze", "leader", "you"]); // none won: the hardest goes
    expect(kinds(null)).toHaveLength(4);
  });
  it("names the nearest thing worth driving for", () => {
    expect(nextStep({ entries: board, house })).toBe("Set your first clean lap.");
    expect(nextStep({ entries: [], house })).toMatch(/first clean lap/);
    expect(nextStep({ entries: [], offline: true })).toMatch(/No connection/);
    expect(nextStep({ entries: board, house, bestMs: 83000 })).toBe("0.32 s to gold.");
    expect(nextStep({ entries: board, house, bestMs: 81200 })).toBe("0.20 s to ben in P2.");
    expect(nextStep({ entries: board, house: { author: 90000 }, bestMs: 79000 })).toMatch(/fastest time shown/);
  });
  it("tells what happened since the last visit, and only when something did", () => {
    const hours = 3600e3, before = snapshot(board, 82500, "cleo", 0);
    expect(before).toMatchObject({ count: 4, place: 3, ms: 82500 });
    const now = [{ name: "eve", ms: 79000, pubkey: "eve" }, ...board];
    expect(visitNews(before, snapshot(now, 82500, "cleo", 9 * hours), now)).toBe("One driver went past you since your last visit: P3 to P4.");
    expect(visitNews(before, snapshot(board, 82500, "cleo", 9 * hours), board)).toBe("");
    expect(visitNews(before, snapshot(now, 82500, "cleo", 60e3), now)).toBe(""); // a reload is no visit
    const slower = [...board, { name: "eve", ms: 95000, pubkey: "eve" }];
    expect(visitNews(before, snapshot(slower, 82500, "cleo", 9 * hours), slower)).toBe("1 driver more since your last visit, and you are still P3.");
    expect(visitNews(null, snapshot(board, null, null))).toBe("");
  });
  it("has another turn on each day of a circuit, the same for everybody", () => {
    const day = 86400e3, days = [0, 1, 2].map((d) => turnOfTheDay("5cfd08055b56a1e8", 16, d * day));
    expect(new Set(days).size).toBe(3);
    for (const i of days) expect(i >= 0 && i < 16).toBe(true);
    expect(turnOfTheDay("5cfd08055b56a1e8", 16, day + 5)).toBe(days[1]);
    expect(turnOfTheDay("", 0)).toBe(-1);
  });
});

describe("the standings around a lap", () => {
  it("shows who is just ahead and just behind", () => {
    const rows = aroundYou(board, null, 81500, { size: 3 });
    expect(rows.map((r) => [r.rank, r.name, r.gapMs])).toEqual([[2, "ben", -500], [3, "You", 0], [4, "cleo", 1000]]);
  });
  it("counts an older entry of the same driver only once and shows house laps without a place", () => {
    const rows = aroundYou(board, { gold: 81800 }, 81900, { ownKey: "cleo" });
    expect(rows.map((r) => r.rank)).toEqual([1, 2, null, 3, 4]);
    expect(rows.find((r) => r.you).rank).toBe(3);
  });
  it("still has something to show on an empty board", () => {
    expect(aroundYou([], { bronze: 90000, gold: 80000 }, 85000).map((r) => r.name)).toEqual(["Gold", "You", "Bronze"]);
    expect(aroundYou([], null, null)).toEqual([]);
  });
});

describe("the map of a lap", () => {
  const trace = (slow) => { const tick = [0]; for (let i = 1; i <= 100; i++) tick.push(tick[i - 1] + 40 + (slow(i) ?? 0)); return { tick }; };
  it("adds up to the difference between the two laps", () => {
    const loss = lossAlong(trace((i) => (i > 40 && i <= 50 ? 20 : 0)), trace(() => 0), 20);
    expect(loss.reduce((a, b) => a + b, 0)).toBeCloseTo(0.5, 5);
    expect(loss[9]).toBeGreaterThan(0.2);
    expect(loss[2]).toBeCloseTo(0, 6);
  });
  it("colours the worst place strongest and a gain differently", () => {
    const levels = lossLevels(lossAlong(trace((i) => (i > 40 && i <= 50 ? 20 : i > 70 && i <= 80 ? -8 : 0)), trace(() => 0), 20));
    expect(levels[9]).toBe("lost3"); expect(levels[15]).toBe("won"); expect(levels[2]).toBe("even");
    const parts = stretches(levels, 1000);
    expect(parts[0].from).toBe(0); expect(parts.at(-1).to).toBe(1000);
    for (let i = 1; i < parts.length; i++) expect(parts[i].from).toBe(parts[i - 1].to);
  });
});

describe("the racing licence", () => {
  const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), get length() { return m.size; }, key: (i) => [...m.keys()][i] }; };
  const lap = (c, i, ms, medal) => c.lap({ circuit: { id: String(i).padStart(16, "0"), name: "C" + i, lengthM: 3000, authorMs: 90000 }, ms, medal });
  it("follows from the medals and says what the next one takes", () => {
    const c = new Career(memory(), () => 20000 * 86400e3);
    expect(c.licence()).toMatchObject({ id: "none", need: 1, have: 0, nextName: "Rookie" });
    lap(c, 1, 130000, null); expect(c.licence()).toMatchObject({ id: "rookie", nextName: "Bronze" });
    lap(c, 1, 100000, "silver"); expect(c.licence()).toMatchObject({ id: "bronze", have: 1, need: 2 });
    lap(c, 2, 94000, "gold"); expect(c.licence()).toMatchObject({ id: "silver", have: 1, need: 3 });
    for (const i of [3, 4]) lap(c, i, 89000, "gold");
    expect(c.licence()).toMatchObject({ id: "gold", have: 2, need: 3 });
    lap(c, 5, 89000, "gold"); expect(c.licence()).toMatchObject({ id: "apex", next: "" });
  });
  it("names three open achievements, the nearest first", () => {
    const c = new Career(memory(), () => 20000 * 86400e3);
    expect(c.nearest().map((a) => a.id)).toEqual(["first", "bronze", "silver"]);
    for (let k = 0; k < 7; k++) lap(c, 1, 130000 - k, null);
    expect(c.nearest()[0]).toMatchObject({ id: "ten", have: 7, need: 10 });
  });
});
