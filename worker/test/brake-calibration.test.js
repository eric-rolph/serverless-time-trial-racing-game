import { afterEach, describe, expect, it, vi } from "vitest";
import { brakeDemand, Input } from "../public/js/input.js";
import { setupBrakePreview } from "../public/js/brake-preview.js";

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

  it("keeps travel available for setup even inside the trimmed dead zone", () => {
    const input = controls(device, .15);
    input.setSteerSettings({ brakeStart: .2, brakeEnd: .8, brakeCurve: 1.6 });
    const command = input.sample(.025, null);
    expect(command.brake).toBe(0);
    expect(input.setupBrake.travel).toBeCloseTo(.15);
    expect(command).not.toHaveProperty("setupBrake");
    expect(input.setupBrake.binding !== null).toBe(device === "wheel");
  });

  it("trims before shaping the pedal once", () => {
    const input = controls(device, .3);
    input.setSteerSettings({ brakeStart: .1, brakeEnd: .9, brakeCurve: 2 });
    let command;
    for (let i = 0; i < 20; ++i) command = input.sample(.025, moving);
    expect(command.brake).toBeCloseTo(.25 ** 2, 5);
  });
});

describe("pedal preview", () => {
  it("follows a reversed pedal and binding overrides, then forgets the disconnected axis", () => {
    const input = controls("wheel", .7);
    input.cal.brake = { ...input.cal.brake, rest: 1, ext: 0, min: .1, max: .9 };
    input.setSteerSettings({ brakeStart: 0, brakeEnd: .6, brakeCurve: 2 });
    expect(input.sample(.025, null).brake).toBeCloseTo(.0625);
    expect(input.setupBrake.travel).toBeCloseTo(.3);
    expect(brakeDemand(input.setupBrake.travel, input.steerSettings, input.setupBrake.binding)).toBeCloseTo(.0625);
    vi.stubGlobal("navigator", { getGamepads: () => [] });
    input.sample(.025, null);
    expect(input.setupBrake).toEqual({ travel: 0, binding: null });
  });

  it("preserves the original transfer over the full travel for pads and calibrated axes", () => {
    let maxError = 0;
    for (const brakeCurve of [1, 1.1, 1.6, 2, 2.4]) {
      for (const [brakeStart, brakeEnd] of [[0, 1], [.1, .9], [.2, .5]]) {
        for (const binding of [null, {}, { min: .04, max: .8 }, { min: -.2, max: .2 }]) {
          const settings = { brakeStart, brakeEnd, brakeCurve };
          for (let j = 0; j <= 400; j++) {
            const n = j / 400;
            const lo = binding?.min === .04 ? .04 : brakeStart;
            const hi = binding?.max === .8 ? .8 : brakeEnd;
            const v = !binding && n < .01 ? 0 : Math.min(1, Math.max(0, (n - lo) / (hi - lo)));
            maxError = Math.max(maxError, Math.abs(brakeDemand(n, settings, binding) - v ** brakeCurve));
          }
        }
      }
    }
    expect(maxError).toBe(0);
  });

  it("allows a dry run, follows physical input and never changes saved settings", () => {
    const input = controls("pad", .3);
    input.setSteerSettings({ brakeStart: .1, brakeEnd: .9, brakeCurve: 2 });
    const state = Object.freeze({ ...input.steerSettings });
    const dot = { style: {} }, line = { setAttribute: vi.fn() };
    const result = {}, title = {}, guide = { setAttribute() {} };
    const slider = { valueAsNumber: 50, matches: () => false, setAttribute: vi.fn() };
    const nodes = { i: dot, "#brakeTrace": line, "#brakeResult": result, "#brakeMode": title,
      "#brakeTry": slider, "#brakeGuide": guide };
    const panel = { hidden: false, open: true };
    const render = setupBrakePreview({ querySelector: selector => nodes[selector], closest: () => panel });
    const idle = { travel: 0, binding: null };
    render(state, idle);
    expect(title.textContent).toBe("Brake preview");
    expect(dot.style).toEqual({ left: "50%", bottom: "25%" });
    expect(slider.setAttribute).toHaveBeenCalledWith("aria-valuetext", "50% in, 25% brake");
    const applied = input.sample(.025, null).brake;
    render(state, input.setupBrake);
    expect(title.textContent).toBe("Brake input");
    expect(dot.style.bottom).toBe(Math.round(applied * 100) + "%");
    render(state, idle);
    expect(dot.style.bottom).toBe("25%");
    expect(line.setAttribute).toHaveBeenCalledTimes(1);
    render(state, { travel: .3, binding: { min: 0, max: .6 } });
    expect(dot.style.bottom).toBe("25%");
    expect(line.setAttribute).toHaveBeenCalledTimes(2);
    panel.open = false;
    render(state, idle);
    expect(line.setAttribute).toHaveBeenCalledTimes(2);
  });
});
