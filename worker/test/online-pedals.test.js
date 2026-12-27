import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Input, quantize, quantizeOnline } from "../public/js/input.js";
import { ABS, TC, RETIRE, STEER_SOFT, STEER_FULL, RACE_REVISION, validFlags } from "../public/js/online-pedals.js";
import { create, go, park } from "./online-club.js";

let pads;
beforeEach(() => {
  pads = [];
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("navigator", { getGamepads: () => pads });
});
afterEach(() => vi.unstubAllGlobals());

const car = { speed: 30, wheels: Array.from({ length: 4 }, () => ({ slipRatio: -.45, slipAngle: 0 })) };

function fixture(device, level) {
  const input = new Input();
  for (const kind of ["keyboard", "pad", "touch", "wheel"]) input.setLevel(level, {device: kind});
  const pad = {id: "test", index: 0, mapping: "standard", timestamp: 1, connected: true,
    axes: [0, 1, 0, 0], buttons: Array.from({length: 17}, (_, i) => ({pressed: i === 6, value: +(i === 6)}))};
  if (device === "keyboard") input.keys.add("KeyS");
  if (device === "buttons") input.touchKeys(null, false, true, false);
  if (device === "touch") input.setTouch({steer: 0, brake: 1, autoGas: false});
  if (device === "pad" || device === "wheel") pads.push(pad);
  if (device === "wheel") input.cal = {
    steer: {id: pad.id, axis: 0, rest: 0, ext: -1}, brake: {id: pad.id, axis: 1, rest: 0, ext: 1},
    throttle: {id: pad.id, axis: 2, rest: 0, ext: 1},
  };
  input.setOnlineDriving(true);
  input.beginFrame();
  return input;
}

it.each(["keyboard", "buttons", "touch", "pad", "wheel"])("commits %s demand once and keeps solo commands clean", device => {
  for (const level of ["normal", "pro"]) {
    pads.length = 0;
    const input = fixture(device, level);
    let raw;
    for (let i = 0; i < 12; i++) raw = input.sampleOnline(.025, car, Infinity, true);
    const q = quantizeOnline(raw);
    expect(q.flags & (ABS | TC)).toBe(level === "pro" ? 0 : ABS | TC);
    expect(quantize(raw).flags & (TC | ABS)).toBe(0);
    if (level === "normal") expect(q.brake).toBe(65535);
    input.endFrame();
    input.setOnlineDriving(false);
    expect(quantizeOnline(input.sample(.0025, car)).flags & (TC | ABS)).toBe(0);
  }
});

it("takes the aids for each pedal from the device supplying it", () => {
  const input = fixture("wheel", "pro");
  delete input.cal.throttle;
  input.setLevel("normal", {device: "keyboard"});
  const q = quantizeOnline(input.sampleOnline(.025, car, Infinity, true));
  expect(q.flags & (ABS | TC)).toBe(TC);
  expect(q.brake).toBe(65535);
});

it("keeps raw controls intact and detects diverging feedback before the next step", async () => {
  const world = await create();
  world.step([go, park]);
  expect(world.inputs).toEqual([go, park]);
  const stamp = world.stamp();
  world.pedals[1].guard.front += .01;
  expect(world.stamp()).not.toEqual(stamp);
});

it("reserves retirement and rejects unrecognized or oversized flags", () => {
  expect(validFlags(RETIRE, 0, 0, 0, RACE_REVISION)).toBe(true);
  expect(validFlags(RETIRE, 0, 0, 1, RACE_REVISION)).toBe(false);
  for (const flag of [RETIRE | ABS, RETIRE | TC, 768, 1024, -1, 1.5, "3"]) {
    expect(validFlags(flag, 0, 0, 0, RACE_REVISION)).toBe(false);
  }
  for (const flag of [STEER_SOFT, STEER_FULL]) {
    for (const version of [1, 2, 3, 4, 5, 6]) {
      expect(validFlags(flag | ABS | TC, 0, 0, 0, version)).toBe(version >= 5);
      expect(validFlags(flag | RETIRE, 0, 0, 0, version)).toBe(false);
      expect(validFlags(flag | 1, 0, 0, 0, version)).toBe(false);
    }
  }
  for (const v of [1, 2, 3]) {
    expect(validFlags(31, 0, 0, 0, v)).toBe(true);
    expect(validFlags(31 | TC | ABS, 0, 0, 0, v)).toBe(v === 3);
  }
});
