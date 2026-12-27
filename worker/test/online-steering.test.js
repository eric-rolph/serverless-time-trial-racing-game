import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Input, quantize, quantizeOnline } from "../public/js/input.js";
import { OnlinePedals, STEER_SOFT, STEER_FULL, pedalStamp } from "../public/js/online-pedals.js";

const car = (tick, rear = 0) => ({
  tick, speed: 200 / 3.6, angVel: [0, 0, 0],
  wheels: [0, 0, rear, rear].map(slipAngle => ({ slipRatio: 0, slipAngle })),
});
let pad;
beforeEach(() => {
  pad = { id: "pad", index: 0, connected: true, mapping: "standard", axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false })) };
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("navigator", { getGamepads: () => [pad] });
  vi.spyOn(performance, "now").mockReturnValue(5000);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([["pad", "normal", STEER_SOFT], ["touch", "easy", STEER_FULL]])(
  "reproduces %s %s steering on the car's actual tick regardless of stale slip", (device, level, mode) => {
    const solo = new Input(), online = new Input();
    for (const driver of [solo, online]) driver.setLevel(level, { device });
    online.setOnlineDriving(true);
    const pedals = new OnlinePedals(), applied = {};
    let tick = 0, worst = 0;
    for (const value of [0, -.93, -.93, -.93, .84, .84, .84, -.4, .5, 0, 0]) {
      const at = pad.timestamp = 500 + tick * 2.5;
      if (device === "pad") pad.axes[0] = value;
      else for (const driver of [solo, online]) driver.setTouch({ steer: value, autoGas: false, at });
      online.beginFrame();
      const stale = car(Math.max(0, tick - 70), -.25);
      const q = Object.freeze(quantizeOnline(online.sampleOnline(.025, stale, at, true)));
      online.endFrame();
      expect(q.flags & (STEER_FULL | STEER_SOFT)).toBe(mode);
      solo.beginFrame();
      for (let i = 0; i < 10; i++, tick++) {
        const state = car(tick, tick > 30 && tick < 65 ? .115 : 0);
        pedals.apply({ wet: false }, state, q, applied);
        const ref = quantize(solo.sample(.0025, state));
        expect(applied.flags & (STEER_FULL | STEER_SOFT)).toBe(0);
        worst = Math.max(worst, Math.abs(applied.steer - ref.steer));
      }
      solo.endFrame();
    }
    expect(worst).toBeLessThanOrEqual(2);
    const stamped = pedalStamp([pedals]);
    pedals.steering.stability.lastYaw += .1;
    expect(pedalStamp([pedals])).not.toEqual(stamped);
    const direct = { steer: -118, throttle: 0, brake: 0, flags: 0 };
    pedals.apply({ wet: false }, car(tick), direct, applied);
    expect(applied).toEqual(direct);
    expect(pedals.steering.padSteerActive).toBe(false);
    expect(pedals.steering.stability.lastYaw).toBe(0);
  });

it.each(["keyboard", "buttons", "pad", "touch"])("uses the mean 400 Hz travel for direct %s direction changes", device => {
  const solo = new Input(), online = new Input();
  if (device !== "pad") navigator.getGamepads = () => [];
  for (const input of [solo, online]) input.setLevel("pro", { device: device === "buttons" ? "touch" : device });
  online.setOnlineDriving(true);
  let tick = 0;
  for (const dir of [0, ...Array(20).fill(1), ...Array(9).fill(-1), 1, -1, 0, 0]) {
    const at = pad.timestamp = 1000 + tick * 2.5;
    for (const input of [solo, online]) {
      if (device === "pad") pad.axes[0] = -dir;
      if (device === "keyboard") {
        input.keys.clear();
        if (dir) input.keys.add(dir > 0 ? "KeyA" : "KeyD");
      }
      if (device === "buttons") input.touchKeys(dir === 1 ? "steerLeft" : dir ? "steerRight" : "", false, false, false, at);
      if (device === "touch") input.setTouch({ steer: -dir, at });
      input.beginFrame();
    }
    const q = quantizeOnline(online.sampleOnline(.025, car(tick), at, true));
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += solo.sample(.0025, car(tick++)).steer;
    expect(Math.abs(q.steer - Math.round(sum / 10 * 32767))).toBeLessThanOrEqual(1);
    expect(q.flags & (STEER_SOFT | STEER_FULL)).toBe(0);
    for (const input of [solo, online]) input.endFrame();
  }
});
