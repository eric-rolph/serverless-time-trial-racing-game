import { describe, expect, it, vi } from "vitest";
import { Career, CAREER_KEY, careerRaceResult } from "../public/js/career.js";
import { Season, ROUND_MS, SEASON_KEY, SEASON_COPY_KEY } from "../public/js/season.js";
import { pickCast } from "../public/js/rival-pace.js";
import { driverPage } from "../public/js/driver-page.js";

function memory() {
  const map = new Map();
  return {
    map, getItem: k => map.get(k) ?? null,
    setItem(k, v) {
      if (this.full && k === CAREER_KEY) throw new Error("Full");
      map.set(k, v);
    },
  };
}

const track = i => ({ id: (i + 1).toString(16).padStart(16, "0"), name: "Circuit " + i, lengthM: 2000 });
const win = circuit => ({ circuit, position: 1, grid: 6, laps: 3 });

describe("returning to a career", () => {
  it("keeps two championships when an older tab posts another result", () => {
    const disk = memory(), returning = new Career(disk);
    for (let i = 0; i < 13; i++) {
      const period = 6000 + i, circuit = track(i), size = [4, 6, 8][i % 3];
      const playerTeamId = i % 2 ? "kronos" : "valenza";
      const season = new Season({ storage: disk, playerTeamId });
      season.open({ period, circuit: circuit.name });
      const rivals = pickCast(size - 1, playerTeamId, season.absent());
      const rows = ["player", ...rivals.map(r => r.id)].map((id, j) => ({
        id, isPlayer: !j, pos: j + 1, gridSlot: (j + 1) % size, lapsDone: 3,
      }));
      season.record({ rows });
      new Career(disk, () => period * ROUND_MS).race({ circuit, ...careerRaceResult(rows[0], 2) });
    }
    const saved = [SEASON_KEY, SEASON_COPY_KEY].map(k => disk.getItem(k));
    returning.turn(track(0));
    const again = new Career(disk);
    expect(again.totals()).toMatchObject({ races: 13, wins: 13, podiums: 13, circuits: 13, km: 78 });
    expect(again.circuits().find(c => c.id === track(0).id).turns).toBe(1);
    expect(again.data.a).toMatchObject({ win: expect.any(Number), podiums: expect.any(Number), turn: expect.any(Number) });
    expect(new Season({ storage: disk }).view().old.map(r => r.points)).toEqual([150, 150]);
    expect([SEASON_KEY, SEASON_COPY_KEY].map(k => disk.getItem(k))).toEqual(saved);
  });

  it("retries an unsaved win once over another tab's newer results", () => {
    const disk = memory();
    let period = 6100;
    const a = new Career(disk, () => period * ROUND_MS), b = new Career(disk);
    disk.full = true;
    a.race(win(track(0)));
    const dayWon = a.data.a.win;
    expect(a.totals().wins).toBe(1);
    disk.full = false;
    b.race({ ...win(track(1)), position: 3 });
    disk.full = true;
    period++;
    a.turn(track(1));
    expect(a.totals()).toMatchObject({ races: 2, wins: 1, podiums: 2, km: 12 });
    expect(new Career(disk).totals().races).toBe(1);
    disk.full = false;
    a.refresh();
    a.refresh();
    b.drive(500);
    const latest = new Career(disk);
    expect(latest.totals()).toMatchObject({ races: 2, wins: 1, podiums: 2, km: 12.5 });
    expect(latest.data.a.win).toBe(dayWon);
    expect(latest.circuits().find(c => c.id === track(1).id).turns).toBe(1);
    expect(a.notice).toBe("");
  });

  it("keeps a faster PB when a delayed ranking arrives on an older build", () => {
    const disk = memory(), old = new Career(disk);
    old.lap({ circuit: track(0), ms: 91000, medal: "bronze" });
    const fresh = new Career(disk);
    fresh.sim = "1234567890abcdef";
    fresh.lap({ circuit: track(0), ms: 80500, medal: "gold", rank: 2 });
    old.rank(track(0), 21);
    const book = new Career(disk);
    expect(book.totals()).toMatchObject({ circuits: 1, laps: 2, gold: 1 });
    expect(book.circuits()).toEqual(expect.arrayContaining([
      expect.objectContaining({ ms: 91000, sim: "", rank: 21 }),
      expect.objectContaining({ ms: 80500, sim: fresh.sim, rank: 2 }),
    ]));
  });

  it("does not put the older lap's rank on a faster lap of the same car", () => {
    const disk = memory(), old = new Career(disk), fresh = new Career(disk);
    old.lap({ circuit: track(2), ms: 92000 });
    fresh.lap({ circuit: track(2), ms: 91000, rank: 4 });
    old.rank(track(2), 27);
    expect(new Career(disk).circuits()[0]).toMatchObject({ ms: 91000, rank: 4, laps: 2 });
  });

  it("keeps the original award day, car and circuit across a failed save and a later win", () => {
    const disk = memory(), first = new Career(disk, () => 6100 * ROUND_MS);
    const other = new Career(disk, () => 6101 * ROUND_MS);
    const car = "1122334455667788", circuit = track(0);
    first.sim = other.sim = car;
    disk.full = true;
    first.race(win(circuit));
    const won = first.data.a.win;
    first.sim = "ffeeddccbbaa9988";
    circuit.lengthM = 800;
    disk.full = false;
    other.race(win(track(0)));
    const last = other.circuits()[0].at;
    first.refresh();
    const result = new Career(disk);
    expect(result.circuits()).toEqual([expect.objectContaining({ sim: car, at: last, lengthM: 2000 })]);
    expect(result.totals()).toMatchObject({ wins: 2, km: 12 });
    expect(result.data.a.win).toBe(won);
    expect(result.data.c[0][11]).toBe(6100);
  });

  it("preserves both a legacy import and a blocked tab's new lap, counting each once", () => {
    const disk = memory(), a = new Career(disk), b = new Career(disk);
    disk.full = true;
    expect(a.adopt(track(0), 81000, "silver")).toBe(true);
    a.lap({ circuit: track(0), ms: 79000, medal: "gold" });
    disk.full = false;
    b.adopt(track(0), 81000, "silver");
    b.race(win(track(2)));
    a.refresh();
    a.refresh();
    const result = new Career(disk);
    expect(result.adopt(track(0), 81000, "silver")).toBe(false);
    expect(result.totals()).toMatchObject({ wins: 1, laps: 2, km: 10, gold: 1 });
    expect(result.circuits().find(c => c.id === track(0).id).ms).toBe(79000);
  });

  it.each(["{broken", '{"v":2,"c":[]}', '{"v":1,"c":{}}'])("protects an unreadable save until recovery (%s)", text => {
    const disk = memory();
    new Career(disk).race(win(track(2)));
    const valid = disk.getItem(CAREER_KEY);
    disk.map.set(CAREER_KEY, text);
    const tab = new Career(disk);
    tab.turn(track(1));
    expect(tab.notice).toContain("tab");
    expect(disk.getItem(CAREER_KEY)).toBe(text);
    disk.map.set(CAREER_KEY, valid);
    expect(tab.refresh()).toBe(true);
    expect(new Career(disk).totals()).toMatchObject({ circuits: 2, wins: 1 });
  });

  it("does not save over a record it cannot read, even if writes would work", () => {
    const disk = memory(), tab = new Career(disk);
    new Career(disk).race(win(track(0)));
    const getItem = disk.getItem;
    disk.getItem = () => { throw new Error("Read blocked"); };
    tab.turn(track(1));
    expect(tab.notice).toContain("tab");
    disk.getItem = getItem;
    expect(new Career(disk).totals()).toMatchObject({ wins: 1, circuits: 1 });
    tab.refresh();
    expect(new Career(disk).totals()).toMatchObject({ wins: 1, circuits: 2 });
  });

  it("keeps local changes through blocked storage access and multiple failed retries", () => {
    const disk = memory(), other = new Career(disk);
    const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("Denied"); } });
      const tab = new Career();
      tab.race(win(track(1)));
      tab.lap({ circuit: track(1), ms: 75000, medal: "gold" });
      expect(tab.totals()).toMatchObject({ wins: 1, km: 8, gold: 1 });
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: disk });
      for (let i = 2; i <= 4; i++) {
        disk.full = false;
        other.race(win(track(i)));
        disk.full = true;
        expect(tab.refresh()).toBe(false);
        expect(tab.totals()).toMatchObject({ wins: i, laps: 1, gold: 1, km: i * 6 + 2 });
      }
      disk.full = false;
      tab.turn(track(1));
      tab.refresh();
      expect(new Career(disk).totals()).toMatchObject({ races: 4, wins: 4, laps: 1, gold: 1, km: 26 });
    } finally {
      if (prior) Object.defineProperty(globalThis, "localStorage", prior);
      else delete globalThis.localStorage;
    }
  });

  it("does not restore a deliberately cleared save from an idle tab", () => {
    const disk = memory(), tab = new Career(disk);
    tab.race(win(track(0)));
    disk.map.delete(CAREER_KEY);
    tab.turn(track(1));
    expect(new Career(disk).totals()).toMatchObject({ circuits: 1, wins: 0, km: 0 });
  });

  it("shows an accessible warning and retries on opening Driver without crediting a second win", () => {
    const disk = memory(), tab = new Career(disk);
    const make = () => ({
      style: { setProperty() {} }, append() {}, addEventListener() {}, showModal() {},
      setAttribute(k, v) { this[k] = v; }, replaceChildren(...nodes) { this.nodes = nodes; },
    });
    const els = { driverTitle: make(), driverDialog: make(), driverBody: make() };
    vi.stubGlobal("document", { getElementById: id => els[id], createElement: make });
    try {
      driverPage.connect(tab, {});
      disk.full = true;
      tab.race(win(track(0)));
      driverPage.open();
      const warning = () => els.driverBody.nodes.find(n => n.role === "status");
      expect(warning().textContent).toContain("reopen Driver");
      disk.full = false;
      driverPage.open();
      expect(warning()).toBeUndefined();
      new Career(disk).race(win(track(1)));
      driverPage.open();
      expect(tab.totals().wins).toBe(2);
      expect(new Career(disk).totals().wins).toBe(2);
    } finally { vi.unstubAllGlobals(); }
  });
});
