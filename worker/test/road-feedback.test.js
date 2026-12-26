import { describe, expect, it } from "vitest";
import { GamepadHaptics } from "../public/js/haptics.js";
import { rackWeight } from "../public/js/ffb.js";

function padRig() {
  const h = new GamepadHaptics();
  const actuator = { playEffect() {}, reset() {} };
  const pads = [{ id: "mock", connected: true, mapping: "standard", vibrationActuator: actuator }];
  const wheels = Array.from({ length: 4 }, () => ({ compression: .045, slipRatio: 0, slipAngle: 0 }));
  const state = { speed: 30, wheels };
  let nowMs = 0;
  function frame(dtSec, gear, extra = {}) {
    nowMs += dtSec * 1000;
    h.update({ pads, state, gear, dtSec, nowMs, ...extra });
    return { low: h.activeStrong, high: h.activeWeak, right: h.activeRightTrigger };
  }
  return { h, actuator, state, frame };
}

describe("road feedback", () => {
  it("keeps the fast-corner rack below the default output knee and preserves load changes", () => {
    let prior = 0;
    for (let nm = 1; nm <= 31; ++nm) {
      const demand = rackWeight(nm) * .8 / 18;
      expect(demand).toBeGreaterThan(prior);
      expect(demand).toBeLessThan(.85);
      expect(rackWeight(-nm)).toBe(-rackWeight(nm));
      prior = demand;
    }
    expect(rackWeight(8.8)).toBeGreaterThan(9.5);
  });

  it.each([30, 50, 60, 90, 120, 165, 240])("keeps a fresh shift intact at %i Hz and then decays in real time", hz => {
    const { h, frame } = padRig();
    frame(1/hz, 2);
    h.accumulateSubtick(0,0,0,1,0);
    expect(frame(1/hz, 3).low).toBeCloseTo(.23);
    expect(frame(.045, 3).low).toBeCloseTo(.23/Math.E);
    h.setIntensity(0);
    expect(frame(1/hz, 4).low).toBe(0);
  });

  it("keeps a launch cue on a loaded driven tyre and respects trigger routing", () => {
    const { h, actuator, state, frame } = padRig();
    const loaded = [1600,1600,2500,2500];
    const drive = { throttle: .6, tireLoads: loaded };
    state.speed = 6.3;
    state.wheels[2].slipRatio = .48;
    const spin = frame(.02, 1, drive);
    expect(spin.high).toBeGreaterThan(.59);
    expect(spin.high).toBeLessThan(.72);
    expect(spin.right).toBe(0);
    const wheelUp = frame(.02, 1, { ...drive, tireLoads: [1600,1600,0,2500] });
    expect(wheelUp.high).toBe(0);
    const half = frame(.02, 1, { ...drive, intensity: .5 });
    expect(half.high).toBeCloseTo(spin.high/2);
    actuator.effects = ["trigger-rumble"];
    const trigger = frame(.02, 1, drive);
    expect(trigger.high).toBeLessThan(spin.high / 2);
    expect(trigger.right).toBeGreaterThan(.4);
    h.stop();
    expect(h.activeWeak + h.activeStrong + h.activeRightTrigger).toBe(0);
  });
});
