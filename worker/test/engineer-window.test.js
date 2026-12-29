import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { AIRaceManager } from "../public/js/ai-race.js";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { playerPitRejoin, playerPitWindowSec } from "../public/js/pit-strategy.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const tracks = new Map();
function session(layout = "club", wet = false, laps = 10, physical = false) {
  if (!tracks.has(layout)) {
    const bytes = readFileSync(new URL("../../assets/tracks/" + layout + "/track.bin", import.meta.url));
    const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    tracks.set(layout, { track, pitLane: buildWorldLayout(new Uint8Array(bytes)).pitLane });
  }
  const { track, pitLane } = tracks.get(layout);
  const control = [], pit = new PitLaneManager(pitLane);
  const race = new AIRaceManager(track, { pitLane, onRadio: (text, source, code) => {
    if (source === "race-control") control.push({ text, code });
  } });
  race.setupRace(null, { gridSize: 4, laps, failures: false, seed: 9 }, { wet });
  race.goGreen();
  race.raceElapsedMs = 108000;
  race.playerLap = 2;
  const length = race.geom.totalLen, entry = race._pitPath.sIn;
  race.playerTotalDist = length + entry - 300;
  expect(physical ? race.callSafetyCar() : race.triggerVsc(16.5)).toBe(true);
  if (!physical) race.vsc.remainingSec = 8.5; // the flag call has had eight seconds of priority
  const cap = race._vscSpeedAt(pitLane.entryTrackIdx % race.geom.S);
  const speed = cap, avg = Math.max(25, length / (wet ? race.geom.refWetSec : race.geom.refDrySec));
  const engineer = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
  const flag = control.at(-1);
  expect(engineer.raceControl(flag.code, race, flag.text, 10)?.code).toBe(physical ? "safety_car" : "vsc");
  const place = seconds => { race.playerTotalDist = length + entry - seconds * cap; };
  const pitLoss = () => playerPitRejoin(pit, race, avg, 0, speed).pitLossSec;
  const saved = () => {
    const now = pitLoss();
    race.vsc.active = false;
    const green = pitLoss();
    race.vsc.active = true;
    return green - now;
  };
  const update = (t = 18, override) => engineer.update(t, {
    speed, wet, inRace: true, neutral: true, canRepair: true, tireWear: .63, totalLaps: laps,
    lapsRemaining: laps - 1, vscActive: !race.vsc.ending, scActive: race.sc.on && !race.sc.going,
    pitWindowSec: playerPitWindowSec(pit, race, speed), ...override,
  });
  place(5);
  return { flag, race, pit, engineer, update, place, saved };
}

describe("pit advice during a caution", () => {
  it.each(["club", "gp"])("does not promise savings before checking the %s approach", layout => {
    for (const physical of [true, false]) for (const laps of [5, 10]) {
      const { flag } = session(layout, false, laps, physical);
      expect(flag.text).toContain(physical ? "no passing" : "hold your place");
      expect(flag.text).not.toContain("costs less");
    }
  });

  it.each([["club", false], ["club", true], ["gp", false], ["gp", true]])(
    "agrees with the %s pit display in the wet=%s and leaves time to decide", (layout, wet) => {
      const { update, place, saved } = session(layout, wet);
      place(22);
      expect(saved()).toBe(0);
      expect(update()).toBeNull();
      place(7.5);
      expect(saved()).toBeGreaterThan(0);
      expect(update()).toBeNull(); // only one second of estimated cover
      place(2);
      expect(update()).toBeNull(); // too late for a new instruction
      place(5);
      expect(saved()).toBeGreaterThan(0);
      expect(update(18.1)?.code).toBe("pit_window");
    });

  it.each([3, 5])("respects damage-only stop advice on a %i-lap sprint", laps => {
    const { update, saved } = session("gp", true, laps);
    expect(saved()).toBeGreaterThan(0);
    expect(update()).toBeNull();
  });

  it("requires an open stop, a useful lap and reliable timing, even behind a safety car", () => {
    const { race, pit, update, place, saved } = session("gp", false, 10, true);
    expect(saved()).toBeGreaterThan(0);
    expect(update(18, { canRepair: false })).toBeNull();
    expect(update(18, { pitWindowSec: NaN })).toBeNull();
    race._leaderHome = true;
    expect(update()).toBeNull();
    race._leaderHome = false;
    pit.setBoxRequested(true);
    expect(update()).toBeNull();
    pit.setBoxRequested(false);
    place(-1);
    expect(update()).toBeNull();
    place(25.0025);
    expect(update()).toBeNull();
    race.vsc.ending = true;
    place(10);
    expect(update()).toBeNull();
    race.vsc.ending = false;
    place(5);
    expect(update()?.code).toBe("pit_window");
  });

  it.each(["week-902651", "rot-916937"])("respects both boundaries within one physics tick on %s", layout => {
    for (const wet of [true, false]) {
      const { race, update, place } = session(layout, wet);
      place(4 - 1 / 400);
      expect(update()).toBeNull();
      place(4);
      race.vsc.remainingSec = 4 + 2.45 - 1 / 400;
      expect(update()).toBeNull();
      race.vsc.remainingSec = 4 + 2.45;
      expect(update()?.code).toBe("pit_window");
    }
  });

  it.each([24, 60, 144])("waits for race control and calls once at %i Hz", hz => {
    const { race, place, update } = session("gp");
    const calls = [];
    for (let frame = 0; frame <= 13 * hz; frame++) {
      const elapsed = frame / hz;
      race.vsc.remainingSec = 16.5 - elapsed;
      race.vsc.ending = race.vsc.remainingSec <= 3.5;
      place(13 - elapsed);
      if (update(10 + elapsed)?.code === "pit_window") calls.push(elapsed);
    }
    expect(calls).toEqual([8]);
  });

  it("does not cut an active message at the start threshold but cancels it if the forecast disappears", () => {
    const { race, engineer, place, update } = session();
    expect(update()?.code).toBe("pit_window");
    engineer._speaking = true;
    engineer._speakingCode = "pit_window";
    const stop = vi.spyOn(engineer, "cancelSpeech");
    place(3.8);
    update(19.2);
    expect(stop).not.toHaveBeenCalled();
    race.vsc.remainingSec = 4;
    update(19.3);
    expect(stop).toHaveBeenCalledOnce();
  });
});
