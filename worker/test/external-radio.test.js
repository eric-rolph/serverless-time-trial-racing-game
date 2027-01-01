import { describe, expect, it } from "vitest";
import { ENGINEER_PRIORITY, RaceEngineerDirector } from "../public/js/race-engineer.js";
import { RadioRecordings } from "../public/js/radio-recordings.js";
import { Stewards } from "../public/js/stewards.js";

function rig() {
  const events = [], library = new RadioRecordings();
  library.banks = { clip: id => ({ id }) };
  const engineer = new RaceEngineerDirector({
    enabled: true, voiceEnabled: false,
    onRadio: (message, source, ev) => {
      events.push({ ...ev, message, source, full: library.select(ev, "full"),
        spotter: library.select(ev, "spotter"), text: library.select(ev, "text") });
      return true;
    },
  });
  const stewards = new Stewards({ onDecision: d => engineer.notifySteward(d, 10) });
  return { engineer, stewards, events, library };
}

describe("external radio sources", () => {
  const race = { raceElapsedMs: 10000, playerLap: 1 };

  it("keeps the speed and limit when the pit callback precedes the penalty", () => {
    const { engineer, stewards, events } = rig();
    engineer.notifyPitSpeeding(94, 10, 80);
    stewards.add(race, { reason: "pit_speed", text: "Too fast in the pit lane: 5 seconds added.", seconds: 5 });
    expect(stewards.secondsFor("player")).toBe(5);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ code: "pit_speeding", message: "Too fast into the pit lane, 94. The limit is 80.",
      priority: ENGINEER_PRIORITY.CRITICAL, full: null, spotter: false, text: false });
  });

  it("does not block the launch call when the steward decision comes first", () => {
    const { engineer, stewards, events } = rig();
    stewards.add(race, { reason: "jump_start", text: "Jump start: 5 seconds added.", seconds: 5 });
    const line = "Jump start, mate. Five seconds added at the flag. Plenty of race left, just drive.";
    engineer.emit("jump_start", line, ENGINEER_PRIORITY.CRITICAL, 10);
    expect(stewards.secondsFor("player")).toBe(5);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ code: "jump_start", message: line, priority: ENGINEER_PRIORITY.CRITICAL,
      full: null, spotter: false, text: false });
  });

  it("keeps the player's investigation dynamic and ignores a rival's penalty", () => {
    const { engineer, events } = rig();
    const text = "Incident under investigation.";
    engineer.notifySteward({ who: "rival", reason: "contact", text }, 9);
    engineer.notifySteward({ who: "player", reason: "contact", text }, 10);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ message: text, source: "race-control", priority: ENGINEER_PRIORITY.FLAG,
      full: null, spotter: false, text: false });
  });

  it("does not infer a local flag from a retirement, even if it mentions yellow flags", () => {
    const { engineer, events, library } = rig();
    const message = "ALO is out. Yellow flags, watch for the car beside the road.";
    engineer.emitExternal(message, "race-control", null, 10);
    expect(events[0]).toMatchObject({ message, source: "race-control", priority: ENGINEER_PRIORITY.FLAG,
      full: null, spotter: false, text: false });
    const yellow = engineer.submitSpotterEvent({ code: "yellow_ahead", message: "Yellow ahead!" }, 10.1);
    expect(events[1]).toMatchObject({ source: "spotter", priority: ENGINEER_PRIORITY.FLAG,
      full: { id: "v_rapid_yellow" }, spotter: { id: "v_rapid_yellow" }, text: { tone: "yellow_ahead" } });
    library.banks = null;
    expect(library.select(events[0], "full")).toBeNull();
    expect(library.select(yellow, "spotter")).toEqual({ tone: "yellow_ahead" });
  });
});
