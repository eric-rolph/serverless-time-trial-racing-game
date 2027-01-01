// "Faster than 83% of 412 drivers", and the pages of the standings.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawBoard, placeIn, placeLine, worldRank } from "../public/js/next-goal.js";
import { refereeState } from "../public/js/result-view.js";
import { BoardFeed } from "../public/js/board-feed.js";

describe("the place among all drivers", () => {
  it("is a share of many drivers and the plain place among few", () => {
    const at = (rank, total) => ({ rank, total, slower: total - rank });
    expect(placeLine(412, at(69, 412))).toBe("You are P69, faster than 83% of 412 drivers.");
    expect(worldRank(at(69, 412))).toBe("World rank #69 \u00b7 Faster than 83% of 412 drivers");
    expect(placeLine(7, at(3, 7))).toBe("You are P3 of 7 drivers.");
    expect(placeLine(19, at(2, 19))).toBe("You are P2 of 19 drivers.");
    expect(placeLine(20, at(2, 20))).toBe("You are P2, faster than 90% of 20 drivers.");
    expect(placeLine(1, at(1, 1))).toBe("Your lap is the only one so far.");
    expect(worldRank(at(1, 1))).toBe("World rank #1");
    for (const rank of [1, 410, 412]) expect(placeLine(412, at(rank, 412))).toBe(`You are P${rank} of 412 drivers.`); // never "faster than 0%"
    expect([placeLine(0), placeLine(1), placeLine(5)]).toEqual(["", "", "5 drivers have posted a lap."]);
    expect(worldRank({ rank: 4 })).toBe("World rank #4"); // a referee from before this update
  });
  it("never rounds up", () => {
    for (let total = 20; total < 300; total += 7) for (let rank = 2; rank <= total; rank++) {
      const said = /than (\d+)%/.exec(placeLine(total, { rank, total, slower: total - rank }));
      if (said) expect(Number(said[1])).toBeLessThanOrEqual(100 * (total - rank) / total);
    }
  });
  it("counts equal times as neither faster nor slower", () => {
    const entries = [1000, 2000, 2000, 3000].map((ms, i) => ({ ms, pubkey: `k${i}` }));
    expect(placeIn(entries, "k2")).toEqual({ rank: 2, total: 4, slower: 1 });
    expect(placeIn(entries, "k2", 50)).toEqual({ rank: 2, total: 50, slower: 47 });
    expect([placeIn(entries, "x"), placeIn(entries, null), placeIn([], "k1")].filter(Boolean)).toEqual([]);
  });
  it("leaves the place to the ledger when drivers on the next page may have the same time", () => {
    const entries = [1000, 2000, 3000, 3000].map((ms, i) => ({ ms, pubkey: `k${i}` }));
    for (const own of ["k2", "k3"]) {
      expect(placeIn(entries, own, 50)).toBeNull();
      expect(placeIn(entries, own, 4)).toEqual({ rank: 3, total: 4, slower: 0 }); // everybody is shown
    }
    expect(placeIn(entries, "k1", 50)).toEqual({ rank: 2, total: 50, slower: 48 });
  });
  it("reaches the result page with the referee's answer", () => {
    expect(refereeState("Accepted \u00b7 World rank #69 \u00b7 Faster than 83% of 412 drivers \u00b7 Gold \u00b7 Verified"))
      .toEqual({ state: "accepted", rank: 69, text: "World rank #69 \u00b7 Faster than 83% of 412 drivers \u00b7 Verified" });
    expect(refereeState("Posted to standings as Ann \u00b7 World rank #3 of 7 \u00b7 Verified")).toEqual({ state: "accepted", rank: 3, text: "World rank #3 of 7 as Ann \u00b7 Verified" });
  });
});

describe("the pages of the standings", () => {
  class Node {
    constructor() { this.children = []; this.dataset = {}; this.className = ""; this.textContent = ""; this.scrollTop = 0; }
    append(...n) { this.children.push(...n); }
    replaceChildren(...n) { this.children = n; }
    setAttribute() {}
  }
  beforeEach(() => vi.stubGlobal("document", { createElement: () => new Node() }));
  afterEach(() => vi.unstubAllGlobals());
  const house = { gold: 80_000, silver: 90_000, bronze: 120_000, author: 76_000 };
  const entries = (from, n) => Array.from({ length: n }, (_, i) => ({ pubkey: `k${from + i}`, name: `D${from + i}`, ms: 75_000 + 100 * (from + i) }));
  const draw = (options) => { const list = new Node(); drawBoard(list, { house, bestMs: null, ...options }); return list.children.map((li) => li.dataset.house ?? (li.className === "mine" ? "me" : li.children[0]?.textContent)); };
  it("goes on with the places, and has each house lap and your own on one page only", () => {
    const pages = [0, 100, 200].map((from) => draw({ entries: entries(from, from === 200 ? 50 : 100), from, total: 250, bestMs: 91_000 }));
    expect(pages.map((p) => p.filter((r) => /^\d+$/.test(r)))).toEqual([0, 100, 200].map((from) => entries(from, from === 200 ? 50 : 100).map((_, i) => String(from + i + 1))));
    const all = pages.flat();
    for (const one of ["author", "gold", "silver", "bronze", "me"]) expect(all.filter((r) => r === one), one).toHaveLength(1);
    expect(pages[1]).toContain("me");
    expect(pages[2].at(-1)).toBe("bronze");
  });
  it("is the same list as before when everybody fits", () => {
    expect(draw({ entries: entries(0, 3), total: 3 })).toEqual(["1", "2", "3", "author", "gold", "silver", "bronze"]);
    expect(draw({ entries: [], bestMs: 85_000 })).toEqual([undefined, "author", "gold", "me", "silver", "bronze"]);
  });
});

it("does not take the standings of another circuit for a page", () => {
  const feed = new BoardFeed("a", {});
  expect(feed.valid({ event: "a", entries: [{ name: "x", pubkey: "a".repeat(64), ms: 5 }], total: 412 })).toBe(true);
  expect(feed.valid({ event: "b", entries: [] })).toBe(false);
});
