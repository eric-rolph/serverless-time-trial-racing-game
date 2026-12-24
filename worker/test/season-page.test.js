// What the driver page says about a season.
import { describe, expect, it } from "vitest";
import { seasonWords } from "../public/js/driver-page.js";
import { Season } from "../public/js/season.js";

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
});
