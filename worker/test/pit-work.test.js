import { describe, it, expect, vi } from "vitest";
import { computePitLossAndRejoin, pitRepairs, PitLaneManager } from "../public/js/pit-lane.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { playerPitRejoin } from "../public/js/pit-strategy.js";
import { WheelWork, wheelImpulse } from "../public/js/pit-work-timing.js";

describe("the crew and the four service clocks", () => {
  it.each([15, 24, 30, 48, 60, 90, 144])("reports each tool on the first matching %i Hz frame", rate => {
    for (const damage of [0, .99]) for (const error of [0, 1.1, 2.06]) {
      const { pit, step } = stop({ damage, error });
      const work = new WheelWork();
      pit.pitVisits = 2;
      const s = step(0), calls = [[], [], [], []];
      let tick = 0, now = 0;
      function record(k, name, p) {
        const expected = pit._cornerStart[k] + p * pit.cornerSeconds(k);
        expect(now - expected).toBeGreaterThanOrEqual(-1e-6);
        expect(now - expected).toBeLessThan(1 / rate + 1 / 400 + 1e-6);
        calls[k].push(name);
      }
      const audio = {
        playCornerWheelGun(k, { isNutOn, duration }) {
          expect(duration).toBeGreaterThan(.05);
          if (isNutOn) record(k, "lock", .745);
          else record(k, "open", .17);
        },
        playWheelHub(k, fitted) {
          if (fitted) record(k, "seat", .70);
          else record(k, "pull", .30);
        },
      };
      let pulses = 0;
      for (let frame = 1; frame <= Math.ceil((s.serviceDuration + 1) * rate); frame++) {
        now = frame / rate;
        while (tick < Math.floor(now * 400)) {
          step(1 / 400, now < s.serviceDuration + .6);
          tick++;
        }
        for (let k = 0; k < 4; ++k)
          if (work.step(k, s.cornerProg[k], pit.cornerSeconds(k), audio, true)) pulses++;
      }
      expect(pulses).toBe(8);
      expect(s.state).toBe("released");
      for (const corner of calls) expect(corner).toEqual(["open", "pull", "seat", "lock"]);
    }
  });

  it("avoids late bursts on seeks or repeat triggers on rollback", () => {
    const work = new WheelWork();
    const audio = { playCornerWheelGun: vi.fn(), playWheelHub: vi.fn() };
    for (const p of [.13, .6, .16, .24, .29, .301, .76, .52, .74, .76, .97])
      work.step(0, p, 2, audio, false);
    expect(audio.playWheelHub).not.toHaveBeenCalled();
    expect(audio.playCornerWheelGun).toHaveBeenCalledExactlyOnceWith(0,
      expect.objectContaining({ cockpit: false, isNutOn: true }));
    work.reset();
    expect(work.step(0, .2, 1.68, audio, true)).toBe(true);
    expect(audio.playCornerWheelGun).toHaveBeenLastCalledWith(0, expect.objectContaining({ isNutOn: false, cockpit: true }));
    expect(work.step(3, .88, 1.68, audio, true)).toBe(false);
  });

  it("rocks the car only while the socket is working on its side", () => {
    for (const p of [0, .015, .158, .44, .701, .994, 1]) expect(wheelImpulse(p, 1.8, 0)).toBe(0);
    for (const p of [.20, .77]) {
      expect(wheelImpulse(p, 1.8, 0)).toBeLessThan(0);
      expect(wheelImpulse(p, 1.8, 0)).toBe(-wheelImpulse(p, 1.8, 1));
    }
  });
});

function stop({ damage = 0, flags = 0, zones = [], error = 0, enabled = true, repairWing } = {}) {
  const sim = {
    damage: () => Math.fround(damage), partFlags: () => flags,
    zoneDamage: i => Math.fround(zones[i] || 0),
    pitRepair: vi.fn(() => { damage = flags = 0; zones = []; }),
  };
  const lane = { playerBox: { along: 0, zOff: -4 }, limitInAlong: -42,
    limitOutAlong: 40, speedLimitMps: 22.22 };
  const pit = new PitLaneManager(lane, { serviceEnabled: enabled, repairWing });
  const car = { pos: [error, 0, -4], speed: 0 };
  pit.project = () => ({ along: error, zOff: -4, inPitZone: true, onPitAsphalt: true });
  return { sim, pit, step: (dt, blocked) => pit.step(dt, car, sim, blocked) };
}

describe("Work promised and performed by the player's crew", () => {
  it.each([false, true])("charges the same actual left wing change with obsolete repairWing=%s", repairWing => {
    const { sim, step } = stop({ zones: [0, .20], repairWing });
    const work = pitRepairs({}, sim);
    expect(work).toMatchObject({ repairSec: 2.4, wingSwapActive: true });
    const radio = new RaceEngineerDirector({ enabled: true });
    const answer = radio.query("box", { ...work, nextCompound: "H", box: true }, 8);
    expect(answer.message).toContain("Front wing change required. That adds 2.4 seconds.");
    expect(step(0)).toMatchObject({ ...work, state: "servicing", serviceDuration: 4.6 });
    expect(step(4.6, true).unsafeReleaseHold).toBe(true);
    expect(sim.pitRepair).not.toHaveBeenCalled();
    expect(step(.3, false).state).toBe("released");
    expect(sim.pitRepair).toHaveBeenCalledOnce();
    expect(pitRepairs(work, sim)).toMatchObject({ repairSec: 0, wingSwapActive: false });
    expect(radio.query("box", { ...work, box: true }, 15).message).not.toMatch(/required|adds/);
  });

  it.each([
    ["clean", {}, 0, false],
    ["cosmetic", { zones: [.1199], damage: .0799 }, 0, false],
    ["front centre", { zones: [.12] }, 2.4, true],
    ["front right", { zones: [0, 0, .12] }, 2.4, true],
    ["chassis", { damage: .08 }, 2.4, false],
    ["nose gone", { flags: 4 }, 2.56, true],
    ["rear wing gone", { flags: 8 }, 2.56, false],
    ["chassis only", { damage: .25 }, 2.52, false],
    ["severe", { damage: .99, flags: 7 }, 2.85, true],
  ])("agrees at simulation precision for %s", (_, condition, repairSec, wingSwapActive) => {
    const { sim, step } = stop({ ...condition, error: 2 });
    const work = pitRepairs({}, sim);
    expect(work).toMatchObject({ repairSec, wingSwapActive });
    const snap = step(0);
    expect(snap).toMatchObject({ repairSec, wingSwapActive, stopPrecisionGrade: "long" });
    expect(snap.serviceDuration).toBeCloseTo(2.75 + repairSec, 8);
    const advisor = new RaceEngineerDirector().strategy;
    const answer = advisor.formatBoxQuery(true, work);
    if (repairSec) {
      expect(answer).toContain(wingSwapActive ? "Front wing change" : "Bodywork repair");
      expect(answer).toContain("adds " + repairSec + " seconds");
    } else expect(answer).not.toMatch(/required|adds/);
    expect(advisor.formatBoxQuery(false, work)).toMatch(/stay out/i);
  });

  it("keeps service disabled in a timed run", () => {
    const { step, sim } = stop({ flags: 1, enabled: false });
    expect(step(0).state).not.toBe("servicing");
    expect(step(10).repairSec).toBe(0);
    expect(sim.pitRepair).not.toHaveBeenCalled();
  });
});

describe("Pit exit position and nearby cars", () => {
  const project = rivals => computePitLossAndRejoin(8700, 3000, 50, rivals);
  const exit = project([]).rejoinTotalDist;
  const car = (code, offset, fields = {}) => ({ profile: { code }, totalDist: exit + offset, ...fields });

  it("sees lapped traffic instead of a retired driver ahead of the exit", () => {
    const out = project([car("OUT", 20, { retired: true }), car("LAP", -2990)]);
    expect(out.rejoinPos).toBe(1);
    expect(out.aheadRival).toEqual({ code: "LAP", gapSec: .2 });
    expect(out.behindRival).toBeNull();
  });

  it("keeps finishers and cars in the pits in the order but away from the exit", () => {
    const out = project([car("PIT", 4, { pitPhase: "pitting" }), car("BOX", 2, { inPit: true }),
      car("FIN", -100, { finished: true, lapsDone: 3 }), car("END", 3, { finished: true, lapsDone: 2 }),
      car("ME", 1, { isPlayer: true }), car("OUT", 7, { retired: true }), car("BAD", NaN)]);
    expect(out.rejoinPos).toBe(4);
    expect(out.aheadRival).toBeNull();
    expect(out.behindRival).toBeNull();
  });

  it("warns about the closest car on either side without promising an undercut", () => {
    const p = project([car("LAP", -2990), car("LED", 2995)]);
    expect(p.rejoinPos).toBe(2);
    expect(p.behindRival.code).toBe("LED");
    expect(p.behindRival.gapSec).toBeCloseTo(.1, 8);
    const advisor = new RaceEngineerDirector().strategy;
    const ctx = { totalLaps: 15, lapsRemaining: 10, pitLossSec: p.pitLossSec, rejoinPos: p.rejoinPos,
      rejoinAheadCode: p.aheadRival.code, rejoinAheadGapSec: p.aheadRival.gapSec,
      rejoinBehindCode: p.behindRival.code, rejoinBehindGapSec: p.behindRival.gapSec };
    expect(advisor.formatPitQuery(ctx)).toMatch(/P2.*0.1 seconds ahead of LED.*traffic/i);
    expect(advisor.projectPitRejoin(ctx).undercut).toBe(false);
    expect(advisor.formatPitQuery({ ...ctx, rejoinAheadGapSec: 0 })).toMatch(/0.0 seconds behind LAP.*traffic/i);
    expect(advisor.formatPitQuery({ ...ctx, totalLaps: 0 })).toMatch(/no race/i);
    expect(advisor.formatPitQuery({ ...ctx, pitLossSec: 0 })).not.toContain("P2");
    expect(project([]).aheadRival).toBeNull();
    expect(project([]).behindRival).toBeNull();
  });
});

describe("One plan across the driver, radio, tyre fitters and pit forecast", () => {
  it("takes the latest order with a quick second press and locks it on the jacks", () => {
    const { pit, sim } = stop({ zones: [0, .20] });
    sim.tireWear = () => 0;
    sim.setCompound = vi.fn();
    const radio = new RaceEngineerDirector({ enabled: true,
      onBoxToggle: value => pit.setBoxRequested(value) });
    const ask = (compound, t) => radio.query("box", {
      ...pitRepairs({}, sim), box: true, nextCompound: pit.setNextCompound(compound),
    }, t);
    expect(ask("M", 2).message).toMatch(/mediums.*2.4 seconds/i);
    expect(ask("H", 2.1).message).toMatch(/hards.*2.4 seconds/i);
    expect(pit.boxRequested).toBe(true);
    const car = { pos: [0, 0, -4], speed: 0 };
    pit.step(0, car, sim, false, pit.nextCompound);
    expect(pit.setNextCompound("S")).toBe("H");
    expect(pit.setBoxRequested(false)).toBe(true);
    expect(pit.step(5, car, sim, false, "S").nextCompound).toBe("H");
    expect(sim.setCompound).toHaveBeenCalledExactlyOnceWith(2);
  });
  it.each([{ canRepair: false }, { inPit: true }])("does not book an unavailable stop %j", ctx => {
    const toggle = vi.fn();
    const radio = new RaceEngineerDirector({ enabled: true, onBoxToggle: toggle });
    const ev = radio.query("box", { ...ctx, box: true, repairSec: 2.4 }, 8);
    expect(ev.message).not.toMatch(/required|come in|\bready\b/i);
    expect(ev.boxConfirmed).toBe(false);
    expect(toggle).not.toHaveBeenCalled();
  });
  it("does not contradict a final-lap warning for worn tyres or close traffic", () => {
    const c = { totalLaps: 10, lapsRemaining: 1, pitLossSec: 14, tireWear: .60,
      rejoinAheadCode: "LAP", rejoinAheadGapSec: .1, rejoinPos: 2 };
    const a = new RaceEngineerDirector().strategy;
    expect(a.formatPitQuery(c)).toMatch(/traffic.*final lap/i);
    expect(a.formatTiresQuery(c)).toMatch(/40% left.*final lap/i);
    expect(a.formatTiresQuery({ ...c, tireWear: .9 })).not.toMatch(/won't last|would pay/i);
    expect(a.formatPitQuery({ ...c, inPit: true })).not.toMatch(/P2|stop costs/i);
  });
  it("prices the slow field only for the part of the stop before green", () => {
    const lane = { waypoints: [[0, 0, 0], [300, 0, 0]], entryTrackIdx: 0, speedLimitMps: 80 / 3.6 };
    const pit = new PitLaneManager(lane);
    const race = { geom: { totalLen: 3000, S: 2, baseDrySpeeds: [50, 50] },
      playerTotalDist: 5990, _pitPath: { len: 300, sIn: 21 }, cars: [],
      vsc: { active: true, remainingSec: 35 }, _vscSpeedAt: () => 31 };
    const loss = (seconds, repair = 0) => {
      race.vsc.remainingSec = seconds;
      return playerPitRejoin(pit, race, 50, repair, 50).pitLossSec;
    };
    const green = loss(.8), partial = loss(9), slow = loss(35);
    expect(green).toBeCloseTo(computePitLossAndRejoin(0, 3000, 50, [], 2.45, lane).pitLossSec);
    expect(slow).toBeCloseTo(computePitLossAndRejoin(0, 3000, 31, [], 2.45, lane).pitLossSec);
    expect(loss(35, 2.4) - slow).toBeCloseTo(2.4);
    expect(partial).toBeGreaterThan(slow);
    expect(partial).toBeLessThan(green);
    race.vsc.ending = true;
    expect(loss(30)).toBe(green);
    race.playerInPits = true;
    expect(playerPitRejoin(pit, race, 50, 0, 50)).toBeNull();
    race.playerInPits = false;
    pit.state = "servicing";
    expect(playerPitRejoin(pit, race, 50, 0, 0)).toBeNull();
  });
});

describe("Pit radio playback eligibility", () => {
  it("replaces an obsolete order without interrupting a safety call", () => {
    const spoken = [], duck = vi.fn();
    const radio = new RaceEngineerDirector({
      enabled: true, voiceEnabled: true, ttsEndpoint: "", onRadioDuck: duck,
      voiceClips: { select: ev => ({ id: ev.line || ev.code, buffer: {}, offset: 0, duration: 1 }) },
      audio: { playRadioVoiceBuffer: (_, opts) => { spoken.push(opts); return true; }, stopRadioVoice: vi.fn() },
    });
    try {
      const request = nextCompound => ({ box: true, nextCompound, repairSec: 0 });
      radio.query("box", request("M"), 2);
      expect(spoken[0].recording).toBe("box_medium");
      radio.query("box", request("H"), 2.1);
      expect(spoken.at(-1).recording).toBe("box_hard");
      expect(spoken).toHaveLength(2);
      spoken[0].onEnded();
      expect(duck).toHaveBeenLastCalledWith(true);
      radio.query("box", { box: false }, 2.2);
      expect(spoken.at(-1).recording).toBe("stay_out");
      radio.speakCue("Red flag. Stop.", 5, { code: "red_flag" });
      radio.query("box", request("S"), 2.3);
      expect(spoken.at(-1).recording).toBe("red_flag");
      spoken.at(-1).onEnded();
      expect(duck).toHaveBeenLastCalledWith(false);
    } finally {
      radio.cancelSpeech();
    }
  });

  it.each([{ canRepair: false }, { inPit: true }])("reports damage but never offers unavailable work %j", ctx => {
    const radio = new RaceEngineerDirector({ enabled: true });
    const answer = radio.query("tires", { ...ctx, frontWingDamage: .4 }, 5).message;
    expect(answer).toMatch(/front wing.*damaged/i);
    expect(answer).not.toMatch(/come in|box this lap/i);
  });
});
