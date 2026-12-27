import { describe, it, expect, vi } from "vitest";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { AIRaceManager } from "../public/js/ai-race.js";

function stopped(damage = false) {
  const lane = { base: [0, 0, 0], th0: [1, 0, 0], playerBox: { along: 0, zOff: -4 },
    limitInAlong: -42, limitOutAlong: 40, speedLimitMps: 22.22 };
  const radio = vi.fn(), complete = vi.fn(), start = vi.fn(), repair = vi.fn();
  const engineer = new RaceEngineerDirector({ enabled: true, onRadio: radio });
  const pit = new PitLaneManager(lane, { serviceEnabled: true, onServiceStart: start,
    onServiceComplete: snap => {
      complete({ ...snap });
      engineer.notifyPitComplete(snap, 40);
    } });
  const car = { pos: [damage ? 2.06 : 0, 0, -4], speed: 0, damage: damage ? .99 : 0 };
  pit.project = () => ({ along: car.pos[0], zOff: -4, inPitZone: true, onPitAsphalt: true });
  const sim = { pitRepair: repair };
  const advance = (dt, signal = false) => pit.step(dt, car, sim, signal);
  const snap = advance(0);
  expect(snap.state).toBe("servicing");
  return { pit, advance, car, lane, complete, start, radio, repair, duration: snap.serviceDuration };
}

describe("Player pit release", () => {
  it.each([false, true])("waits for clearance for longer than the old timeout, wing repair %s", damage => {
    const { pit, advance, start, complete, repair, radio, duration } = stopped(damage);
    expect(duration).toBeCloseTo(damage ? 5.6 : 2.2);
    const s = advance(duration - .3 + 3, { fastLaneBlocked: true });
    expect(s.unsafeReleaseHold).toBe(true);
    expect(s.serviceRemaining).toBeCloseTo(.3, 8);
    expect(s.serviceElapsed).toBeCloseTo(duration - .3, 8);
    expect(s.stoppedSeconds).toBeCloseTo(duration + 2.7, 8);
    expect(s.unsafeHoldText).toContain("TRAFFIC");
    expect(s.pitVisits).toBe(0);
    expect(pit.filterInputs({ throttle: 1, brake: 0 }, 0)).toMatchObject({ throttle: 0, brake: 1 });
    for (const event of [complete, repair, radio]) expect(event).not.toHaveBeenCalled();
    const clear = advance(.30, { fastLaneBlocked: false });
    expect(clear.state).toBe("released");
    expect(clear.pitVisits).toBe(1);
    expect(clear.stoppedSeconds).toBeCloseTo(duration + 3, 7);
    expect(clear.serviceElapsed).toBeCloseTo(duration, 7);
    expect(radio.mock.calls[0][0]).toContain((duration + 3).toFixed(1) + " seconds");
    advance(.2, true);
    expect(pit.snapshot().unsafeReleaseHold).toBe(false);
    for (const event of [start, complete, repair, radio]) expect(event).toHaveBeenCalledTimes(1);
  });

  it("uses the real fast-lane detector for a car approaching from 21 m back at 10 m/s", () => {
    const { advance, lane, duration, radio, complete } = stopped();
    const car = { pitPhase: "exiting", pos: [-21, 0, -1], v: 10 };
    const race = { active: true, pitLane: lane, cars: [car] };
    advance(duration - .30);
    let wait = 0;
    for (let n = 0; n < 1400; n++) {
      car.pos[0] = -21 + n * car.v / 400;
      const occupied = AIRaceManager.prototype.isPitFastLaneBlocked.call(race, 0);
      const s = advance(1 / 400, occupied);
      if (occupied) {
        wait++;
        expect(s.state).toBe("servicing");
        expect(s.unsafeReleaseHold).toBe(true);
        expect(s.serviceRemaining).toBeCloseTo(.30, 7);
        expect(radio).not.toHaveBeenCalled();
      }
    }
    expect(wait / 400).toBeCloseTo(2.85, 2);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].stoppedSeconds).toBeCloseTo(duration + wait / 400, 6);
    expect(radio).toHaveBeenCalledTimes(1);
  });

  it("re-checks clearance when a second car reaches the lane during release", () => {
    const { pit, advance, duration, complete } = stopped();
    advance(duration + .10, true);
    advance(.21);
    const held = advance(4, true);
    expect(held.unsafeReleaseHold).toBe(true);
    expect(held.serviceRemaining).toBeCloseTo(.09, 8);
    expect(held.stoppedSeconds).toBeCloseTo(duration + 4.31, 8);
    expect(complete).not.toHaveBeenCalled();
    advance(.09);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(pit.snapshot().stoppedSeconds).toBeCloseTo(duration + 4.4, 8);
    pit.reset();
    expect(pit.snapshot().stoppedSeconds).toBe(0);
    expect(pit.snapshot().unsafeReleaseHold).toBe(false);
  });

  it("completes unimpeded service on the original tick", () => {
    const { advance, duration, complete } = stopped();
    for (let i = 1; i < Math.round(400 * duration); ++i) advance(1 / 400);
    expect(complete).not.toHaveBeenCalled();
    const done = advance(1 / 400);
    expect(done.state).toBe("released");
    expect(done.stoppedSeconds).toBeCloseTo(duration, 7);
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
