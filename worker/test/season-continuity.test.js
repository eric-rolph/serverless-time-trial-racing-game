import { describe, expect, it } from "vitest";
import { SEASON_COPY_KEY, SEASON_KEY, Season } from "../public/js/season.js";
import { seasonGap } from "../public/js/driver-page.js";
import { pickCast } from "../public/js/rival-pace.js";

function storage() {
  const map = new Map();
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map };
}

function finish(s, period, place = 1, fast = false) {
  const ids = [...s.field()];
  ids.splice(place - 1, 0, "player");
  const rows = ids.map((id, i) => ({ id, isPlayer: id === "player", pos: i + 1,
    gridSlot: i, bestLapMs: fast && id === "player" ? 80120 : 0 }));
  return s.record({ period, circuit: "Circuit " + period, rows });
}

function startWithInjury(s, injured, hurt) {
  s.record({ period: 60, rows: ["player", ...s.field()].map((id, i) => ({
    id, pos: i + 1, isPlayer: !i, retired: id === injured, hurt: id === injured ? hurt : 0,
  })) });
}

describe("goals for the next race", () => {
  const grid = (s, size) => pickCast(size - 1, s.playerTeamId, s.absent()).map(p => p.id);
  const rows = ids => ids.map((id, i) => ({ id, pos: i + 1, isPlayer: id === "player", gridSlot: i }));
  const second = s => s.record({ period: 60, rows: rows(["alvarez", "player", ...s.field().filter(id => id !== "alvarez")]) });

  it.each([[4, "brenner"], [6, "brenner"], [8, "alvarez"]])("offers an entrant on a %i-car grid after reload", (size, rival) => {
    const disk = storage();
    second(new Season({ storage: disk }));
    const s = new Season({ storage: disk }), entrants = grid(s, size);
    const goal = s.setGoal(s.goals(null, entrants)[0]);
    expect(goal.rival).toBe(rival);
    expect(entrants).toContain(rival);
    expect(s.record({ period: 61, rows: rows(["player", ...entrants]) }).goal.done).toBe(true);
    expect(new Season({ storage: disk }).view().goalsDone).toBe(1);
  });

  it("keeps a selected rival through qualifying until the rival leaves the grid", () => {
    const s = new Season({ storage: storage() });
    second(s);
    const selected = s.setGoal(s.goals(null, grid(s, 4))[0]);
    expect(s.checkGoal(grid(s, 8))).toBe("");
    expect(s.goals(2, grid(s, 8))[0]).toEqual(selected);
    s.playerTeamId = "kronos";
    expect(s.checkGoal(grid(s, 8))).toContain("Brenner");
    expect(s.goal).toBeNull();
    expect(s.goals()[0].rival).not.toBe(selected.rival);
    expect(s.goals(null, []).map(g => g.type)).toEqual(["clean", "gain"]);
  });

  it("distinguishes an absent regular from a rival who actually beat the player", () => {
    const s = new Season({ storage: storage() });
    second(s);
    const goal = s.setGoal(s.goals()[0]);
    const win = s.record({ period: 61, rows: rows(["player", ...grid(s, 4)]) });
    expect(s.data.rounds[1].out).toContain("alvarez");
    expect(win.goal).toBeNull();
    expect(win.goalNotice).toContain("Alvarez");
    s.setGoal(goal);
    expect(s.record({ period: 62, rows: rows(["alvarez", "player"]) }).goal.done).toBe(false);
  });

  it("uses actual starters for goals, excluding injury absences and unfilled seats", () => {
    const s = new Season({ storage: storage() });
    startWithInjury(s, "brenner", 3);
    expect(s.goals()[0].rival).not.toBe("brenner");
    const selected = s.setGoal(s.goals(null, ["wilczur"])[0]);
    s.open({ period: 62 });
    expect(s.data.rounds[1].ids).toContain("wilczur");
    expect(s.goal).toEqual(selected);
    const result = s.record({ period: 62, rows: rows(["player", "alvarez", "fraser", "sato"]) });
    expect(result.goal).toBeNull();
    expect(result.goalNotice).toContain("Wilczur");
    expect(result.view.goalsDone).toBe(0);
    expect(s.goal).toBeNull();
  });

  it.each(["clean", "gain"])("keeps the %s goal through a grid change", type => {
    const s = new Season({ storage: storage() });
    s.setGoal(s.goals(4).find(g => g.type === type));
    expect(s.checkGoal(grid(s, 4))).toBe("");
    const order = rows(["player", ...grid(s, 4)]);
    [order[0].gridSlot, order[3].gridSlot] = [3, 0];
    expect(s.record({ period: 61, rows: order }).goal).toMatchObject({ type, done: true });
  });
});

describe("a season across sessions", () => {
  it("scores the grid in progress before closing it and leaves the next circuit all three tries", () => {
    const disk = storage(), s = new Season({ storage: disk });
    const rows = ["player", ...s.field()].map((id, i) => ({ id, pos: i + 1, isPlayer: !i }));
    s.open({ period: 60, circuit: "Club" });
    s.checkRotation(60);
    const result = s.record({ rows, livePeriod: 61 });
    expect(result).toMatchObject({ counted: true, triesLeft: 0, points: 25, round: 1 });
    expect(result.view.notice).toContain("round has closed");
    const saved = disk.getItem(SEASON_KEY);
    expect(s.record({ rows })).toBeNull();
    const parked = new Season({ storage: disk });
    parked.open({ period: 60, circuit: "Club" });
    parked.checkRotation(61);
    expect(parked.record({ rows, livePeriod: 61 })).toBeNull();
    expect(disk.getItem(SEASON_KEY)).toBe(saved);
    expect(disk.getItem(SEASON_COPY_KEY)).toBe(saved);
    const next = new Season({ storage: disk }).open({ period: 61, circuit: "Grand Prix" });
    expect(next).toMatchObject({ notice: "", round: 2, triesLeft: 3 });
    expect(next.rounds[0]).toMatchObject({ circuit: "Club", tries: 1, points: 25 });
    expect(next.rounds[1]).toMatchObject({ circuit: "Grand Prix", state: "open" });
  });

  it("warns before reload when a crossing finish could only be kept in memory", () => {
    const disk = storage(), s = new Season({ storage: disk });
    finish(s, 60, 3);
    const before = disk.getItem(SEASON_KEY);
    disk.setItem = () => { throw Error("quota"); };
    const rows = ["player", ...s.field()].map((id, i) => ({ id, pos: i + 1, isPlayer: !i }));
    const race = s.record({ rows, livePeriod: 61 });
    expect(race.view.notice).toMatch(/Reloading will lose unsaved results.*only in this tab/);
    expect(race.points).toBe(25);
    expect(s.record({ rows })).toBeNull();
    expect(disk.getItem(SEASON_KEY)).toBe(before);
    expect(disk.getItem(SEASON_COPY_KEY)).toBe(before);
    expect(new Season({ storage: disk }).view().rounds[0].points).toBe(15);
  });

  it.each([59, 60, 61])("keeps a later classification and injury intact on a stale return to period %i", period => {
    const disk = storage(), active = new Season({ storage: disk });
    finish(active, 60, 3);
    active.record({ period: 62, circuit: "Grand Prix", rows: ["player", ...active.field()].map((id, i) => ({
      id, pos: i + 1, isPlayer: !i, retired: id === "brenner", hurt: id === "brenner" ? 3 : 0,
    })) });
    const saved = disk.getItem(SEASON_KEY), s = new Season({ storage: disk });
    const view = s.open({ period, circuit: "Stale" });
    expect(view).toMatchObject({ snapshot: true, round: 3, triesLeft: 0 });
    expect(view.notice).toContain("round has closed");
    expect(view.table).toEqual(active.view().table);
    s.setGoal({ type: "clean" });
    expect(finish(s, period, 1, true)).toBeNull();
    expect(s.data).toEqual(active.data);
    expect(s.data.hurt.brenner).toBe(3);
    expect(disk.getItem(SEASON_KEY)).toBe(saved);
    expect(disk.getItem(SEASON_COPY_KEY)).toBe(saved);
    expect(s.open({ period: 62, circuit: "Grand Prix" })).toMatchObject({ notice: "", snapshot: false, triesLeft: 2 });
    expect(finish(s, 62)).toMatchObject({ counted: true, triesLeft: 1 });
  });

  it("cannot replay the last simulated absence after recovery from a damaged save", () => {
    const disk = storage(), s = new Season({ storage: disk });
    startWithInjury(s, "brenner", 3);
    s.open({ period: 62 });
    const backup = disk.getItem(SEASON_COPY_KEY);
    disk.setItem(SEASON_KEY, "damaged");
    const restored = new Season({ storage: disk });
    const stale = restored.open({ period: 61, circuit: "Earlier circuit" });
    expect(stale.notice).toMatch(/round has closed.*backup/);
    expect(stale.rounds[1]).toMatchObject({ circuit: "", state: "missed" });
    expect(finish(restored, 61)).toBeNull();
    expect(disk.getItem(SEASON_COPY_KEY)).toBe(backup);
    expect(disk.getItem(SEASON_KEY)).toBe("damaged");
    expect(restored.open({ period: 62 }).notice).toMatch(/^Recovered/);
    expect(finish(restored, 62)).toMatchObject({ counted: true, round: 3, triesLeft: 2 });
  });

  it("uses the team on the starting grid when the paint selected in the menus differs", () => {
    const disk = storage(), s = new Season({ storage: disk, playerTeamId: "valenza" });
    const grid = pickCast(7, "kronos").map(p => p.id);
    s.record({ period: 10, playerTeamId: "kronos", rows: ["player", ...grid].map((id, i) =>
      ({ id, pos: i + 1, isPlayer: !i })) });
    expect(s.field()).toEqual(grid);
    const reload = new Season({ storage: disk, playerTeamId: "valenza" });
    reload.open({ period: 12 });
    expect(reload.field()).toEqual(grid);
    expect([...reload.data.rounds[1].ids].sort()).toEqual(["player", ...grid].sort());
  });

  it("keeps the original reserve and standings after switching from Valenza to Kronos", () => {
    const disk = storage(), original = new Season({ storage: disk, playerTeamId: "valenza" });
    startWithInjury(original, "brenner", 3);
    const swapped = storage(), load = () => new Season({ storage: swapped, playerTeamId: "kronos" });
    swapped.setItem(SEASON_KEY, disk.getItem(SEASON_KEY));
    const standings = v => v.table.map(({ id, pos, points, wins }) => ({ id, pos, points, wins }));
    const expected = original.open({ period: 62 }), changed = load().open({ period: 62 });
    expect(standings(changed)).toEqual(standings(expected));
    const restored = load();
    expect(restored.data.rounds[1].ids).toContain("wilczur");
    expect(restored.data.rounds[1].fast).toBe("alvarez");
    expect(restored.data).toEqual(original.data);
    expect(restored.absent()).toEqual(["brenner"]);
    expect(restored.open({ period: 62 })).toEqual(changed);
  });

  it("keeps unknown regulars in legacy saves without guessing a reserve", () => {
    const disk = storage(), load = () => new Season({ storage: disk });
    startWithInjury(load(), "brenner", 3);
    disk.setItem(SEASON_KEY, disk.getItem(SEASON_KEY).replaceAll("bellandi", "old-driver"));
    const s = load();
    s.open({ period: 62 });
    expect(new Set(s.data.rounds[1].ids)).toEqual(new Set(["player", ...s.field()]));
    expect(s.data.rounds[1].out).toContain("brenner");
    expect(load().notice).toBe("");
    expect(load().data).toEqual(s.data);
  });

  it.each([3, 4])("uses eligible stand-ins and advances hurt %i once per missed race", hurt => {
    const disk = storage(), s = new Season({ storage: disk });
    const [injured] = s.field();
    startWithInjury(s, injured, hurt);
    const original = disk.getItem(SEASON_KEY);
    const reserve = pickCast(7, s.playerTeamId, [injured]).find(r => r.reserve).id;
    const steps = storage(), resume = () => new Season({ storage: steps });
    steps.setItem(SEASON_KEY, original);
    for (let period = 61; period <= 66; period++) {
      const season = resume(), view = season.open({ period });
      expect(season.absent()).toEqual(period < (hurt === 3 ? 64 : 66) ? [injured] : []);
      expect(resume().open({ period })).toEqual(view);
      if (period === 64) {
        expect(view.table.find(r => r.id === injured)).toMatchObject({ points: 0, wins: 0 });
        expect(view.table.find(r => r.id === reserve).points).toBeGreaterThan(0);
      }
    }
    const jump = storage();
    jump.setItem(SEASON_KEY, original);
    const skipped = new Season({ storage: jump });
    const final = skipped.open({ period: 66 });
    expect(skipped.data).toEqual(resume().data);
    expect(skipped.data.rounds[0]).toEqual(JSON.parse(original).rounds[0]);
    for (const r of skipped.data.rounds.slice(1)) {
      if (hurt === 4 || r.n <= 3) {
        expect(r.ids).toContain(reserve);
        expect(r.out).toContain(injured);
        expect(r.fast).not.toBe(injured);
      } else {
        expect(r.ids).not.toContain(reserve);
        expect(r.out).not.toContain(injured);
      }
    }
    const next = finish(s, 66);
    expect(next.view.old[0]).toMatchObject({ champion: final.champion.name, place: final.place });
    expect(new Season({ storage: disk }).view().old).toEqual(next.view.old);
    expect(s.absent()).toEqual([]);
  });

  it("resumes a complete schedule after every round including a retry, missed race and rollover", () => {
    const disk = storage(), resume = () => new Season({ storage: disk });
    const first = finish(resume(), 60, 3);
    expect(first.points).toBe(15);
    expect(seasonGap(first.view)).toContain("10 points behind");
    const retry = finish(resume(), 60, 1, true);
    expect(retry).toMatchObject({ triesLeft: 1, points: 26, improved: true });
    expect(seasonGap(retry.view)).toContain("8 points ahead");
    expect(finish(resume(), 60, 2)).toMatchObject({ triesLeft: 0, points: 26, improved: false });
    expect(finish(resume(), 60, 1)).toMatchObject({ counted: false, points: 26 });
    const second = finish(resume(), 61, 2);
    expect(seasonGap(second.view)).toContain("1 point ahead");
    const third = finish(resume(), 62, 2);
    expect(resume().view()).toMatchObject({ round: 3, triesLeft: 2, snapshot: true });
    expect(third.view.table.find(r => r.isPlayer).points).toBe(62);
    const fourth = resume().open({ period: 64 });
    expect(fourth.rounds[3].state).toBe("missed");
    expect(resume().open({ period: 64 })).toEqual(fourth);
    finish(resume(), 64);
    finish(resume(), 65);
    const final = resume().open({ period: 66 });
    expect(final.over).toBe(true);
    expect(seasonGap(final)).toBe("");
    const next = finish(resume(), 66);
    expect(next.view.season).toBe(2);
    expect(resume().view().old).toEqual([{ n: 1, place: final.place, points: 112,
      champion: final.champion.isPlayer ? "You" : final.champion.name }]);
  });

  it("keeps the latest twelve completed seasons across 121 simulated finishes and reloads", () => {
    const disk = storage();
    for (let period = 0; period <= 120; period++) {
      const race = finish(new Season({ storage: disk }), period, 1);
      expect(race.view.season).toBe(1 + Math.floor(period / 6));
      expect(race.view.round).toBe(period % 6 + 1);
      expect(race.view.table[0].points).toBe((period % 6 + 1) * 25);
    }
    const view = new Season({ storage: disk }).view();
    expect(view.old.map(s => s.n)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(view.old.every(s => s.place === 1 && s.points === 150 && s.champion === "You")).toBe(true);
    expect(disk.map.size).toBe(2);
  });

  it("explains tied points without a false lead", () => {
    const s = new Season({ storage: storage() });
    finish(s, 1);
    const v = finish(s, 2, 2).view;
    expect(v.table[0].points).toBe(v.table[1].points);
    expect(seasonGap(v)).toContain("Level on points");
  });

  it.each(["{", '{"v":1,"rounds":[]}', '{"v":1,"n":1,"field":["a"],"start":1,"rounds":[null]}',
    '{"v":1,"n":1,"field":["a"],"start":1,"rounds":[{"n":0,"ids":["player"]}]}'])(
    "leaves the damaged save intact and continues separately for %s", raw => {
      const disk = storage();
      disk.setItem(SEASON_KEY, raw);
      const s = new Season({ storage: disk });
      expect(s.open({ period: 3 }).notice).toContain("separately");
      expect(s.goals()).toHaveLength(3);
      finish(s, 3, 2);
      expect(disk.getItem(SEASON_KEY)).toBe(raw);
      const again = new Season({ storage: disk });
      expect(again.open({ period: 3 }).rounds[0]).toMatchObject({ place: 2, points: 18 });
      expect(finish(again, 4).view.notice).toContain("backup");
      expect(disk.getItem(SEASON_KEY)).toBe(raw);
    });

  it("recovers the latest full classification, keeps both damaged saves and respects an intentional reset", () => {
    const disk = storage(), s = new Season({ storage: disk });
    finish(s, 43, 5);
    const expected = finish(s, 43, 2).view;
    disk.setItem(SEASON_KEY, "unreadable");
    const restored = new Season({ storage: disk }).open({ period: 43 });
    expect(restored.table).toEqual(expected.table);
    expect(restored.triesLeft).toBe(1);
    expect(restored.notice).toContain("backup");
    disk.setItem(SEASON_COPY_KEY, "partial");
    const broken = new Season({ storage: disk });
    expect(finish(broken, 44).view.notice).toContain("unchanged");
    expect(disk.getItem(SEASON_COPY_KEY)).toBe("partial");
    expect(disk.getItem(SEASON_KEY)).toBe("unreadable");
    disk.map.delete(SEASON_KEY);
    expect(new Season({ storage: disk }).view().rounds.every(r => !r.points)).toBe(true);
  });

  it("does not replace a newer classification from another tab", () => {
    const disk = storage(), a = new Season({ storage: disk }), b = new Season({ storage: disk });
    finish(a, 100, 1);
    const newer = disk.getItem(SEASON_KEY);
    expect(finish(b, 100, 4).view.notice).toContain("another tab");
    expect(finish(b, 101, 2).view.notice).toContain("another tab");
    expect(disk.getItem(SEASON_KEY)).toBe(newer);
    expect(disk.getItem(SEASON_COPY_KEY)).toBe(newer);
  });

  it.each(["empty", "gap", "no player", "missing regular", "missed with points", "duplicate", "bad attempt"])(
    "recovers a complete backup when the primary has %s", fault => {
      const disk = storage(), s = new Season({ storage: disk });
      finish(s, 43, 2);
      finish(s, 44, 1);
      const partial = JSON.parse(disk.getItem(SEASON_KEY));
      const [r] = partial.rounds;
      if (fault === "empty") partial.rounds = [];
      if (fault === "gap") partial.rounds.shift();
      if (fault === "no player") r.ids = r.ids.filter(id => id !== "player");
      if (fault === "missing regular") r.ids.pop();
      if (fault === "missed with points") { r.missed = true; r.tries = 0; }
      if (fault === "duplicate") partial.rounds.push(r);
      if (fault === "bad attempt") r.tries = 7;
      const damaged = JSON.stringify(partial);
      disk.setItem(SEASON_KEY, damaged);
      const recovered = new Season({ storage: disk });
      const view = recovered.open({ period: 46 });
      expect(view.notice).toContain("backup");
      expect(view.rounds.map(r => r.state)).toEqual(["done", "done", "missed", "open", "ahead", "ahead"]);
      expect(view.table.find(r => r.isPlayer).points).toBe(43);
      expect(disk.getItem(SEASON_KEY)).toBe(damaged);
      expect(new Season({ storage: disk }).view().table).toEqual(view.table);
    });

  it.each(["missing", "null", "retired"])("protects a fastest-lap point when its driver is %s", fault => {
    const disk = storage();
    finish(new Season({ storage: disk }), 73, 1, true);
    const data = JSON.parse(disk.getItem(SEASON_KEY)), r = data.rounds[0];
    if (fault === "missing") delete r.fast;
    if (fault === "null") r.fast = null;
    if (fault === "retired") { r.fast = r.ids.at(-1); r.out.push(r.fast); }
    const damaged = JSON.stringify(data);
    disk.setItem(SEASON_KEY, damaged);
    const recovered = new Season({ storage: disk });
    expect(recovered.open({ period: 75 }).rounds[0].points).toBe(26);
    expect(disk.getItem(SEASON_KEY)).toBe(damaged);
    expect(new Season({ storage: disk }).view().rounds[0].points).toBe(26);
  });

  it("clears a temporary warning after a good write to the recovery copy", () => {
    const disk = storage(), write = disk.setItem;
    finish(new Season({ storage: disk }), 43, 2);
    write(SEASON_KEY, "damaged");
    const restored = new Season({ storage: disk });
    disk.setItem = () => { throw Error("quota"); };
    expect(finish(restored, 44).view.notice).toContain("only in this tab");
    disk.setItem = write;
    expect(finish(restored, 45).view.notice).toContain("backup");
    expect(disk.getItem(SEASON_KEY)).toBe("damaged");
    expect(new Season({ storage: disk }).view().table.find(r => r.isPlayer).points).toBe(68);
  });

  it("keeps points if optional older rivalry data is incomplete", () => {
    const disk = storage(), s = new Season({ storage: disk });
    finish(s, 42, 4);
    const raw = JSON.parse(disk.getItem(SEASON_KEY));
    raw.duels = { brenner: {} };
    raw.heat = { brenner: 9 };
    delete raw.hurt;
    raw.old = [null];
    disk.setItem(SEASON_KEY, JSON.stringify(raw));
    const restored = new Season({ storage: disk });
    expect(restored.view().rounds[0].points).toBe(12);
    expect(restored.rival()).toMatchObject({ ahead: 0, behind: 0 });
    expect(restored.view().old).toHaveLength(0);
    expect(finish(restored, 43).view.notice).toBe("");
  });

  it("distinguishes a failed backup from a failed primary write", () => {
    const disk = storage(), write = disk.setItem;
    disk.setItem = (key, text) => {
      if (key === SEASON_COPY_KEY) throw Error("quota");
      write(key, text);
    };
    const s = new Season({ storage: disk });
    expect(finish(s, 80).view.notice).toContain("Season saved");
    const before = disk.getItem(SEASON_KEY);
    disk.setItem = () => { throw Error("quota"); };
    expect(finish(s, 81).view.notice).toContain("only in this tab");
    expect(disk.getItem(SEASON_KEY)).toBe(before);
    disk.setItem = write;
    expect(finish(s, 82).view.notice).toBe("");
    expect(new Season({ storage: disk }).view().table[0].points).toBe(75);
  });
});
