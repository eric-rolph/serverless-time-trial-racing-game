import { afterEach, describe, expect, it, vi } from "vitest";
import { Input } from "../public/js/input.js";

afterEach(() => vi.unstubAllGlobals());

function controls(device, demand) {
  const pad = {
    connected: true, id: "pedal", index: 0, timestamp: 1, mapping: "standard",
    axes: [0, demand, 0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 6 && demand >= .5, value: i === 6 ? demand : 0 })),
  };
  vi.stubGlobal("navigator", { getGamepads: () => device === "touch" ? [] : [pad] });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  const input = new Input();
  input.setLevel("pro", { device });
  if (device === "touch") input.setTouch({ steer: 0, brake: demand, autoGas: false });
  if (device === "wheel") {
    input.cal = {
      steer: { id: pad.id, axis: 0, rest: 0, ext: -1 },
      brake: { id: pad.id, axis: 1, rest: 0, ext: 1 },
    };
  }
  return input;
}

const moving = { speed: 30, wheels: Array.from({ length: 4 }, () => ({ slipRatio: 0, slipAngle: 0 })) };

describe.each([["pad", "gamepad"], ["touch", "touch"], ["wheel", "analog"]])("%s brake travel", (device, source) => {
  it("matches calibration while driving and softens progressively past 1.0", () => {
    const input = controls(device, .5);
    let previous = 1;
    for (const brakeCurve of [1, 1.1, 1.5, 2, 2.4]) {
      input.setSteerSettings({ brakeCurve });
      input.resetSmoothing();
      const preview = input.sample(.025, null).brake;
      expect(preview).toBeCloseTo(.5 ** brakeCurve, 5);
      input.resetSmoothing();
      let command;
      for (let i = 0; i < 20; ++i) command = input.sample(.025, moving);
      expect(command.source).toBe(source);
      expect(command.brake).toBeCloseTo(preview, 5);
      expect(command.brake).toBeLessThan(previous);
      previous = command.brake;
    }
  });

  it("trims before shaping the pedal once", () => {
    const input = controls(device, .3);
    input.setSteerSettings({ brakeStart: .1, brakeEnd: .9, brakeCurve: 2 });
    let command;
    for (let i = 0; i < 20; ++i) command = input.sample(.025, moving);
    expect(command.brake).toBeCloseTo(.25 ** 2, 5);
  });
});
