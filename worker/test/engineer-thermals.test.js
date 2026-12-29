import { describe, expect, it } from "vitest";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";

const normal = {
  speed: 38, inRace: true, canRepair: true, raceElapsedSec: 34, tireWear: .08,
  tireTempFL: 82, tireTempFR: 84, tireTempRL: 94, tireTempRR: 96,
};
const engineer = () => new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
function feed(d, frame, { start = 0, hz = 50, seconds = 3 } = {}) {
  const calls = [];
  for (let i = 0; i < hz * seconds; ++i) {
    const tel = typeof frame === "function" ? frame(i) : frame;
    const ev = d.update(start + i / hz, { ...normal, ...tel });
    if (ev) calls.push({ ...ev });
  }
  return calls;
}

describe("live tyre coaching", () => {
  it("keeps one heat warning audible after praise and a tactical call", () => {
    for (const reverse of [false, true]) {
      const d = engineer();
      const pace = time => d.notifySector(0, 3, time);
      const traffic = time => d.emit("defend_behind", "Car closing", 2, time);
      const [first, second] = reverse ? [traffic, pace] : [pace, traffic];
      expect(first(22.62)).toBeTruthy();
      expect(second(43.36)).toBeTruthy();
      expect(d.emit("tires_hot", "Too soon", 1, 48)).toBeNull();
      expect(d.emit("ers_full", "Battery", 1, 55)).toBeNull();
      const calls = feed(d, { tireTempRR: 110 }, { start: 59 });
      expect(calls.map(ev => ev.category)).toEqual(["tires_hot"]);
      expect(d.emit("tires_hot", "Repeat", 1, 72)).toBeNull();
      expect(d.emit("ers_full", "Battery", 1, 73)).toBeNull();
      expect(d.emit("car_left", "Car left", 5, 74)).toBeTruthy();
    }
  });

  it("shares one routine slot between the fastest sector and reassurance in clean air", () => {
    const clear = { playerPos: 1, gapBehindSec: 4 };
    const d = engineer();
    expect(d.notifySector(0, 3, 22.6)?.category).toBe("purple_sector");
    expect(feed(d, clear, { start: 23, seconds: 36 })).toEqual([]);
    const calls = feed(d, { ...clear, tireTempRR: 110 }, { start: 59 });
    expect(calls.map(ev => ev.category)).toEqual(["tires_hot"]);
    expect(calls[0].words).toEqual(["v_tyre_engineer_rr_hot"]);

    const fresh = engineer();
    const call = feed(fresh, clear, { start: 23, seconds: 5 });
    expect(call.map(ev => ev.category)).toEqual(["clean_air"]);
    expect(fresh.notifySector(1, 3, 40)).toBeNull();
    expect(fresh.notifySector(2, 3, 73)?.category).toBe("purple_sector");
  });

  it("keeps a fast sector from blocking the next heat warning", () => {
    const d = engineer();
    const hot = { tireTempRL: 116 };
    expect(feed(d, hot, { start: 20, seconds: 1.5 })).toEqual([]);
    expect(d.notifySector(0, 3, 21.5)).toBeNull();
    const calls = feed(d, hot, { start: 21.5, seconds: 1 });
    expect(calls.map(ev => ev.category)).toEqual(["tires_hot"]);
    expect(calls[0].words).toEqual(["v_tyre_engineer_rl_hot"]);
    expect(calls[0].timeSec).toBeLessThan(22);
    feed(d, {}, { start: 22.5, seconds: 8 });
    expect(d.notifySector(1, 3, 30.5)?.category).toBe("purple_sector");
  });

  it("still celebrates a fast sector after a brief temperature spike", () => {
    const d = engineer();
    feed(d, { tireTempFL: 118 }, { start: 20, seconds: .24 });
    expect(d.notifySector(0, 3, 20.24)?.category).toBe("purple_sector");
  });

  it("keeps the start briefing separate from the two moving calls and retains radio spacing", () => {
    const d = engineer();
    expect(d.emitExternal("You start first.", "engineer", 2, 0, { category: "grid_briefing" })).toBeTruthy();
    expect(d.emit("clean_air", "Too soon", 1, 3)).toBeNull();
    expect(d.emit("defend_behind", "Car closing", 2, 16)).toBeTruthy();
    const calls = feed(d, { tireTempRL: 119, tireTempRR: 101 }, { start: 24, hz: 50 });
    expect(calls.map(ev => ev.category)).toEqual(["tires_hot"]);
    expect(calls[0].message).toMatch(/left rear/i);
    expect(d.emit("clean_air", "Still busy", 1, 44)).toBeNull();
    expect(d.emit("clean_air", "Room again", 1, 61)).toBeTruthy();
  });

  it("keeps in-race strategy messages in the ordinary 45 second budget", () => {
    const d = engineer();
    expect(d.emitExternal("Watch the gap.", "engineer", 2, 0)).toBeTruthy();
    expect(d.emit("defend_behind", "Car closing", 2, 16)).toBeTruthy();
    expect(feed(d, { tireTempRL: 119 }, { start: 24 })).toEqual([]);
    expect(d.emit("car_right", "Car right", 5, 27)).toBeTruthy();
  });

  it("names only the sustained hot tyre, even when the axle average looks normal", () => {
    for (const [field, name, id] of [
      ["tireTempFL", "left front", "fl"], ["tireTempFR", "right front", "fr"],
      ["tireTempRL", "left rear", "rl"], ["tireTempRR", "right rear", "rr"],
    ]) for (const wet of [false, true]) for (const hz of [24, 60, 120]) {
      const set = { tireTempFL: 82, tireTempFR: 82, tireTempRL: 82, tireTempRR: 82, wet, [field]: wet ? 97 : 115 };
      const calls = feed(engineer(), set, { hz });
      expect(calls).toHaveLength(1);
      expect(calls[0].timeSec).toBeGreaterThanOrEqual(1.77);
      expect(calls[0].category).toBe("tires_hot");
      expect(calls[0].message.toLowerCase()).toContain(name);
      expect(calls[0].words).toEqual(["v_tyre_engineer_" + id + "_hot"]);
      expect(engineer().query("tires", { ...normal, ...set }, 3).message.toLowerCase()).toContain(name);
    }
  });

  it("does not pool alternating spikes or announce a marginal tyre that is cooling", () => {
    expect(feed(engineer(), i => i % 2 ? { tireTempFL: 148 } : { tireTempFR: 149 })).toEqual([]);
    expect(feed(engineer(), i => ({ tireTempRR: 109.4 - i * .014 }))).toEqual([]);
    for (const hz of [24, 60, 120]) {
      const jitter = i => i % 2 === 0 ? .05 : -.05;
      expect(feed(engineer(), i => ({ tireTempRR: 109.4 - .7 * i / hz + jitter(i) }), { hz })).toEqual([]);
      expect(feed(engineer(), i => ({ tireTempRR: 123 - i / hz + jitter(i) }), { hz })).toHaveLength(1);
    }
    expect(feed(engineer(), { tireTempFL: 141, tireTempFR: NaN })).toEqual([]);
    expect(feed(engineer(), { tireTempRL: 140 }, { seconds: 1.6 })).toEqual([]);
  });

  it("does not count a frozen timestamp or join short bursts across interruptions", () => {
    const hot = { ...normal, tireTempFL: 133, tireTempFR: 128 };
    const d = engineer();
    for (let n = 0; n < 160; ++n) expect(d.update(8, hot)).toBeNull();
    for (const reason of ["stall", "pit", "pause", "disabled"]) {
      d.reset();
      expect(feed(d, hot, { seconds: 1.5 })).toEqual([]);
      if (reason === "pit") d.update(1.51, { ...hot, inPit: true });
      if (reason === "pause") { d.setStill(true); d.setStill(false); }
      if (reason === "disabled") { d.setEnabled(false); d.setEnabled(true); }
      expect(feed(d, hot, { start: reason === "stall" ? 3 : 1.52, seconds: 1 })).toEqual([]);
    }
  });

  it("leaves the slot for a measured front lock or caution stop, never diagnosing a lock from heat alone", () => {
    const d = engineer();
    const hot = { ...normal, tireTempFL: 121, tireTempFR: 122 };
    for (let i = 0; i < 90; ++i) expect(d.update(i / 50, hot)).toBeNull();
    expect(d.update(1.8, { ...hot, frontLockEvent: true }).code).toBe("player_lockup");
    expect(feed(d, normal, { start: 2, seconds: 10 })).toEqual([]);
    d.reset();
    const all = { ...hot, tireTempRL: 122, tireTempRR: 116 };
    expect(feed(d, all).map(c => c.words)).toEqual([["v_tyre_engineer_all_hot"]]);
    d.reset();
    expect(feed(d, { ...all, neutral: true, scActive: true, totalLaps: 10,
      lapsRemaining: 5, tireWear: .6, pitWindowSec: 5 }).map(c => c.code)).toEqual(["pit_window"]);
  });

  it("recognises both hot tyres on the same axle and prefers the worst sustained corner on a diagonal", () => {
    for (const [frame, line] of [
      [{ tireTempFL: 119, tireTempFR: 120 }, "front_hot"],
      [{ tireTempRL: 119, tireTempRR: 120 }, "rear_hot"],
    ]) expect(feed(engineer(), frame).map(c => c.line)).toEqual([line]);
    const dual = feed(engineer(), { tireTempFL: 117, tireTempRR: 125 });
    expect(dual.map(c => c.words)).toEqual([["v_tyre_engineer_rr_hot"]]);
  });

  it("does not turn cooling from an overheat into a push instruction", () => {
    const d = engineer();
    d.update(0, { ...normal, tireTempFL: 62 });
    const calls = feed(d, { tireTempFL: 88, tireTempFR: 73, tireTempRL: 119.56, tireTempRR: 101.72 }, { start: 1 });
    expect(calls.map(c => c.words)).toEqual([["v_tyre_engineer_rl_hot"]]);
    expect(feed(d, { tireTempRL: 107.96, tireTempRR: 102.11 }, { start: 16 })).toEqual([]);
    d.notifyPitComplete({ compound: "M" }, 30);
    expect(feed(d, {}, { start: 45 }).map(c => c.code)).toEqual(["tires_ready"]);
  });

  it("does not recommend pushing on spent or unknown tyres, or at an incident", () => {
    for (const state of [
      { tireWear: .92 }, { tireWear: .516 }, { tireWear: NaN }, { tireTempRR: NaN }, { tireTempFR: null },
      { frontWingDamage: .4 }, { rearWingDamage: .2 },
      { damage: .55 }, { partFlags: 1 << 10 }, { finishUnsafe: true }, { neutral: true },
    ]) {
      const d = engineer();
      d.update(0, { ...normal, tireTempRL: 55 });
      expect(feed(d, state, { start: 1 }).map(c => c.code)).toEqual(state.damage ? ["damage_box"] : []);
    }
    const d = engineer();
    d.update(0, { speed: 30, frontTireTemp: 55, rearTireTemp: 61 });
    expect(d.update(20, { speed: 30 })).toBeNull();
  });

  it("gives traffic, flags, damage and the pit lane priority over temperatures", () => {
    for (const state of [
      { neutral: true }, { vscActive: true }, { scActive: true }, { inPit: true },
      { finishUnsafe: true }, { damage: .71 }, { partFlags: 1 << 10 }, { speed: 7 },
    ]) expect(feed(engineer(), { tireTempFL: 121, tireTempFR: 119, ...state })).toEqual([]);
    const d = engineer();
    d.checkTraffic({ carLeft: true });
    expect(feed(d, { tireTempFL: 121, tireTempFR: 119 })).toEqual([]);
    d.checkTraffic({});
    expect(feed(d, { tireTempFL: 82, tireTempFR: 84 })).toEqual([]);
  });

  it("limits repeat alerts per tyre and clears the old set's peak after a stop", () => {
    const d = engineer();
    const pair = { tireTempFL: 120, tireTempFR: 122 };
    expect(feed(d, pair)).toHaveLength(1);
    expect(feed(d, { tireTempFL: 129, tireTempFR: 127 }, { start: 50 })).toEqual([]);
    expect(feed(d, { tireTempFL: 123, tireTempFR: 125 }, { start: 100 })).toEqual([]);
    d.notifyPitComplete({ compound: "H" }, 104);
    expect(feed(d, pair, { start: 120 }).map(c => c.line)).toEqual(["front_hot"]);
  });
});
