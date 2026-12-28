import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { keepSolemn } from "../public/js/aftermath-audio.js";

function radio(options = {}) {
  const calls = [];
  const engineer = new RaceEngineerDirector({ enabled: true, ...options, onRadio: (_, __, event) => {
    calls.push({ ...event });
  } });
  const car = { speed: 46, inRace: true, playerPos: 2, raceElapsedSec: 50,
    damage: .26, frontWingDamage: .72, canRepair: true };
  let n = 0;
  const now = () => 60 + n / 60;
  const advance = seconds => {
    const end = n + Math.round(60 * seconds);
    for (; n < end; ++n) engineer.update(now(), car);
  };
  const warn = code => engineer.submitSpotterEvent({ code, message: code }, now());
  return { engineer, calls, car, now, advance, warn };
}

describe("repair advice after a higher-priority call", () => {
  it.each(["car_left", "yellow_ahead"])("keeps %s first and requests the current repair once", code => {
    const r = radio();
    r.advance(2.2);
    r.warn(code);
    r.advance(1);
    expect(r.calls.map(c => c.code)).toEqual([code]);
    r.car.frontWingDamage = 0;
    r.car.rearWingDamage = .8;
    r.advance(26);
    expect(r.calls.map(c => c.code)).toEqual([code, "damage_box"]);
    expect(r.calls[1]).toMatchObject({ priority: 3, source: "engineer", emotion: "urgent" });
    expect(r.calls[1].message).toContain("rear wing");
    expect(r.calls[1].timeSec - r.calls[0].timeSec).toBeGreaterThanOrEqual(2.4);
    expect(r.calls[1].timeSec - r.calls[0].timeSec).toBeLessThan(2.45);
  });

  it("waits for the live overlap and the clear call, without telling a damaged car to defend", () => {
    const r = radio();
    r.engineer.checkTraffic({ carRight: true });
    r.warn("car_right");
    Object.assign(r.car, { gapBehindSec: .31, behindCode: "MOR" });
    r.advance(10);
    expect(r.calls.map(c => c.code)).toEqual(["car_right"]);
    r.engineer.checkTraffic({});
    r.warn("clear_right");
    r.advance(18);
    expect(r.calls.map(c => c.code)).toEqual(["car_right", "clear_right", "damage_box"]);
  });

  it("leaves the gap between a missed contact reading and a confirmed clear for the spotter", () => {
    const r = radio();
    const bytes = readFileSync(new URL("../../assets/tracks/dev4/track.bin", import.meta.url));
    const race = new AIRaceManager(parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
    race.phase = "racing";
    race.active = true;
    const spot = race.spotterState;
    const poll = () => {
      r.engineer.checkTraffic(spot);
      r.engineer.submitSpotterEvent(race.pollSpotterEvent(r.now()), r.now());
    };
    spot.carLeft = true;
    race._spotterLeftHold = .13;
    poll();
    r.advance(4);
    spot.carLeft = false;
    race._spotterLeftClearHold = .05;
    poll();
    r.advance(.4);
    expect(r.calls.map(c => c.code)).toEqual(["car_left"]);
    race._spotterLeftClearHold = .46;
    poll();
    r.advance(.1);
    poll();
    r.advance(4);
    expect(r.calls.map(c => c.code)).toEqual(["car_left", "clear_left", "damage_box"]);
  });

  it("keeps the channel free until an actual flag transmission finishes", () => {
    let finish, spoken = 0;
    const r = radio({
      voiceEnabled: true, ttsEndpoint: "",
      voiceClips: { select: () => ({ buffer: {}, offset: 0, duration: 4 }) },
      audio: { playRadioVoiceBuffer: (_, opts) => { finish = opts.onEnded; ++spoken; return true; } },
    });
    try {
      r.warn("yellow_ahead");
      r.advance(3);
      expect(r.calls.map(c => c.code)).toEqual(["yellow_ahead"]);
      finish();
      r.advance(1);
      expect(r.calls.map(c => c.code)).toEqual(["yellow_ahead", "damage_box"]);
      expect(spoken).toBe(2);
    } finally {
      r.engineer.cancelSpeech();
    }
  });

  it.each([
    ["repaired", { damage: 0, frontWingDamage: 0 }],
    ["committed to the pits", { inPit: true }],
    ["out of service", { canRepair: false }],
    ["stopped", { speed: 0 }],
    ["retiring", { damage: .78 }],
    ["missing a wheel", { partFlags: 1 << 10 }],
  ])("drops blocked advice when the car is %s", (_, state) => {
    const r = radio();
    r.advance(2.2);
    r.warn("car_left");
    r.advance(.7);
    Object.assign(r.car, state);
    r.advance(10);
    expect(r.calls.map(c => c.code)).toEqual(["car_left"]);
  });

  it("never tells the driver to come in after service completes during contention", () => {
    const r = radio();
    r.advance(2.2);
    r.warn("car_left");
    r.advance(.7);
    Object.assign(r.car, { inPit: true, damage: 0, frontWingDamage: 0 });
    r.engineer.notifyPitComplete({ nextCompound: "M" }, r.now());
    r.advance(4);
    r.car.inPit = false;
    r.advance(20);
    expect(r.calls.some(c => c.code === "damage_box")).toBe(false);
  });

  it("starts the damage timer afresh after a reset", () => {
    const r = radio();
    r.advance(2.3);
    r.engineer.reset();
    r.advance(2.4);
    expect(r.calls).toEqual([]);
    r.advance(.2);
    expect(r.calls.map(c => c.code)).toEqual(["damage_box"]);
  });

  it.each(["pause", "disable"])("rechecks the car after a %s during contention", operation => {
    const r = radio();
    r.advance(2.2);
    r.warn("car_left");
    r.advance(.7);
    const hold = on => operation === "pause" ? r.engineer.setStill(on) : r.engineer.setEnabled(!on);
    hold(true);
    r.advance(5);
    hold(false);
    r.advance(2.4);
    expect(r.calls.map(c => c.code)).toEqual(["car_left"]);
    r.advance(.2);
    expect(r.calls.map(c => c.code)).toEqual(["car_left", "damage_box"]);
  });

  it("keeps safety calls even when a broken wheel rules out both defending and driving to the pits", () => {
    const r = radio();
    Object.assign(r.car, { damage: .06, frontWingDamage: 0, partFlags: 1 << 13,
      gapBehindSec: .2, behindCode: "MOR" });
    r.advance(4);
    r.warn("yellow_ahead");
    r.advance(6);
    r.warn("car_right");
    expect(r.calls.map(c => c.code)).toEqual(["yellow_ahead", "car_right"]);
  });

  it("keeps the cooldown between separate incidents without losing the second request", () => {
    const r = radio();
    r.advance(3);
    Object.assign(r.car, { damage: 0, frontWingDamage: 0 });
    r.advance(1);
    r.car.rearWingDamage = .7;
    r.advance(20);
    expect(r.calls.map(c => c.code)).toEqual(["damage_box", "damage_box"]);
    expect(r.calls[1].timeSec - r.calls[0].timeSec).toBeGreaterThanOrEqual(18);
  });

  it("waits for the crash assessment while preserving urgent hold instructions", () => {
    const r = radio();
    const after = { t: 60, out: { solemn: false, cut: false }, you: { rank: 0 }, recorder: { open: true } };
    keepSolemn(after, { engineer: r.engineer });
    r.advance(3);
    expect(r.calls).toEqual([]);
    after.recorder.open = false;
    after.t += .9;
    r.car.unsafeReleaseHold = true;
    r.advance(.1);
    expect(r.calls.map(c => c.code)).toEqual(["unsafe_hold"]);
    r.car.unsafeReleaseHold = false;
    r.advance(4);
    expect(r.calls.map(c => c.code)).toEqual(["unsafe_hold","damage_box"]);
  });
});
