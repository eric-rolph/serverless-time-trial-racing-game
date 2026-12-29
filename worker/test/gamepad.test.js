import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input } from "../public/js/input.js";
import { GamepadHaptics } from "../public/js/haptics.js";
import {
  decodeHatAxis,
  detectPadFamily,
  findHandheldPad,
  isHandheldPad,
  isWheelLikePad,
  padGlyphs,
  readNormalizedPad,
  resetPadTrackers,
} from "../public/js/gamepad-profiles.js";

let db;
let pads;
let nowMs;

const btns = (n, overrides = {}) =>
  Array.from({ length: n }, (_, i) => ({
    pressed: Boolean(overrides[i]?.pressed ?? (typeof overrides[i] === "boolean" ? overrides[i] : overrides[i] > 0.5)),
    value: typeof overrides[i] === "number" ? overrides[i] : overrides[i]?.value ?? (overrides[i] ? 1 : 0),
  }));

beforeEach(() => {
  db = new Map();
  pads = [];
  nowMs = 1000;
  resetPadTrackers();
  vi.stubGlobal("localStorage", {
    getItem: (k) => (db.has(k) ? db.get(k) : null),
    setItem: (k, v) => db.set(k, String(v)),
    removeItem: (k) => db.delete(k),
  });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Universal handheld controller profiles (PS5, Xbox, Switch, Generic DirectInput)", () => {
  it("detects controller families and brand glyphs while excluding dedicated sim wheels/pedals", () => {
    const ps5 = { id: "DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)", mapping: "standard", connected: true, axes: [0, 0, 0, 0], buttons: btns(17) };
    const xbox = { id: "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)", mapping: "standard", connected: true, axes: [0, 0, 0, 0], buttons: btns(17) };
    const swPro = { id: "Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)", mapping: "standard", connected: true, axes: [0, 0, 0, 0], buttons: btns(17) };
    const generic = { id: "Generic USB Gamepad (Vendor: 0079 Product: 0006)", mapping: "", connected: true, axes: [0, 0, 0, 0], buttons: btns(12) };
    const fanatec = { id: "Fanatec CSL DD Wheel Base", mapping: "", connected: true, axes: [0, 0, 0], buttons: btns(16) };
    const g29 = { id: "Logitech G29 Driving Force Racing Wheel", mapping: "", connected: true, axes: [0, 0, 0, 0], buttons: btns(24) };
    const pedals = { id: "Heusinkveld Sprint Pedals", mapping: "", connected: true, axes: [1, -1, -1], buttons: [] };
    const webhid = { id: "WebHID Fanatec DD", mapping: "", connected: true, axes: [0, 0], buttons: [] };

    expect(detectPadFamily(ps5)).toBe("playstation");
    expect(padGlyphs(ps5)).toMatchObject({ gas: "R2", brake: "L2", handbrake: "L3", boost: "×", drs: "R3", camera: "△", pause: "Options" });
    expect(detectPadFamily(xbox)).toBe("xbox");
    expect(padGlyphs(xbox)).toMatchObject({ gas: "RT", brake: "LT", handbrake: "LS", boost: "A", drs: "RS", camera: "Y", pause: "Menu" });
    expect(detectPadFamily(swPro)).toBe("nintendo");
    expect(padGlyphs(swPro)).toMatchObject({ gas: "ZR", brake: "ZL", shiftUp: "R", shiftDown: "L" });
    expect(detectPadFamily(generic)).toBe("generic");

    expect(isHandheldPad(ps5)).toBe(true);
    expect(isHandheldPad(xbox)).toBe(true);
    expect(isHandheldPad(swPro)).toBe(true);
    expect(isHandheldPad(generic)).toBe(true);

    expect(isWheelLikePad(fanatec)).toBe(true);
    expect(isWheelLikePad(g29)).toBe(true);
    expect(isWheelLikePad(pedals)).toBe(true);
    expect(isWheelLikePad(webhid)).toBe(true);
    expect(findHandheldPad([fanatec, g29, pedals, webhid])).toBeNull();
    expect(findHandheldPad([fanatec, generic])).toBe(generic);
    expect(findHandheldPad([generic, ps5])).toBe(ps5); // prefers standard over raw fallback
  });

  it("never reads a raw Sony brake release as a box order when the right stick Y axis is missing", () => {
    const raw = { id: "054c-0ce6-DualSense Wireless Controller", index: 0, connected: true,
      mapping: "", axes: [0, 0, 0, 0, 0], buttons: btns(14) };
    pads.push(raw);
    const input = new Input();
    input.drivenAt = nowMs;
    for (const brake of [0, -1, 1, -1]) {
      raw.axes[3] = brake;
      expect(input.readHandheldUI()).toMatchObject({ rightY: 0, pitAction: null });
    }
  });

  it("normalizes raw Windows DirectInput PS5 DualSense (mapping='') without phantom 50% untouched throttle", () => {
    const rawPs5 = {
      id: "054c-0ce6-DualSense Wireless Controller",
      index: 0,
      connected: true,
      mapping: "",
      timestamp: 100,
      // Initially untouched triggers at 0.0 must NOT read 0.5 throttle/brake!
      axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 3.2857],
      buttons: btns(14),
    };
    pads.push(rawPs5);

    const input = new Input();
    const idle = input.sample(1 / 400, null);
    expect(idle.source).toBe("gamepad");
    expect(idle.throttle).toBe(0);
    expect(idle.brake).toBe(0);

    // Once driver reports real resting -1.0 on axes[3]/axes[4], analog triggers unlock cleanly
    rawPs5.axes[3] = -1.0; // L2 released
    rawPs5.axes[4] = -1.0; // R2 released
    expect(input.sample(1 / 400, null).throttle).toBe(0);

    // Half R2 (0.0 -> 0.5), 75% L2 (+0.5 -> 0.75), steering left (-0.5), Cross (btn 1) boost, left stick click (btn 10) handbrake, R1 (btn 5) shift up
    rawPs5.axes[0] = -0.5;
    rawPs5.axes[3] = 0.5;
    rawPs5.axes[4] = 0.0;
    rawPs5.buttons = btns(14, { 1: true, 5: true, 3: true, 9: true, 10: true });
    rawPs5.axes[9] = -0.42857; // POV Hat East (D-Pad Right)

    const sample = input.sample(1 / 400, null);
    expect(sample.source).toBe("gamepad");
    expect(sample.steer).toBeGreaterThan(0.35);
    expect(sample.throttle).toBeCloseTo(0.5, 4);
    expect(sample.brake).toBeCloseTo(0.75, 4);
    expect(sample.handbrake).toBe(true);
    expect(sample.boost).toBe(true);
    expect(sample.shiftUp).toBe(true);

    const ui = input.readHandheldUI();
    expect(ui.family).toBe("playstation");
    expect(ui.south).toBe(true);
    expect(ui.north).toBe(true);
    expect(ui.menu).toBe(true);
    expect(ui.dpadRight).toBe(true);
    expect(ui.dpadLeft).toBe(false);
    expect(input.describeDevice()).toContain("PlayStation");
  });

  it.each([
    ["DirectInput", 6, 14, 3, 4, "KeyW"],
    ["evdev", 8, 13, 2, 5, "ArrowUp"],
  ])("relearns %s trigger rest only after an actual disconnect", (_, axes, buttons, left, right, gas) => {
    const pad = { id: "054c-0ce6-DualSense", index: 0, connected: true, mapping: "",
      axes: Array(axes).fill(0), buttons: btns(buttons) };
    pads.push(pad);
    const input = new Input(), state = { speed: 0 };
    input.attachSim({ gear: () => 1 });
    input.setLevel("pro", { device: "keyboard" });
    input.setKbAssist({ proPedals: true });
    pad.axes[left] = pad.axes[right] = -1;
    input.sample(1/400, state);
    // A pause, focus loss or new snapshot object for the same connected
    // pad must preserve a genuine half press, even with no button edge.
    input.releaseControls();
    pad.axes[left] = pad.axes[right] = 0;
    pads[0] = { ...pad };
    expect(input.readPadRaw()).toMatchObject({ throttle: .5, brake: .5 });
    // The slot disappears during pause, then returns with untouched zeros.
    input.releaseControls();
    pads[0] = null;
    input.beginFrame();
    input.endFrame();
    pads[0] = pad;
    input.keys.add(gas);
    expect(input.sample(1/400, state)).toMatchObject({ source: "keyboard", brake: 0 });
    expect(input.readPadRaw()).toMatchObject({ throttle: 0, brake: 0 });
    input.releaseControls();
    input.keys.add(input.bindings.keys.shiftDown[0]);
    expect(input.sample(1/400, state)).toMatchObject({ throttle: 0, brake: 0, shiftDown: true });
    pad.axes[right] = -1;
    input.readHandheldUI();
    pad.axes[right] = 0;
    expect(input.readPadRaw()).toMatchObject({ throttle: .5, brake: 0 });
  });

  it("keeps the other slot's real pressure, but never carries a held pedal into its replacement", () => {
    const pad = { id: "Generic USB Gamepad", index: 0, connected: true, mapping: "",
      axes: [0, 0, -1, 0, 0, -1], buttons: btns(12) };
    pads.push(pad, { ...pad, index: 1 });
    const input = new Input(), state = { speed: 30 };
    input.setLevel("pro", { device: "pad" }); // isolate pedal travel from TC
    input.sample(1/400, state);
    pad.axes[5] = 0;
    pads.pop();
    expect(input.readPadRaw().throttle).toBe(.5);
    expect(input.sample(1/400, state).throttle).toBe(.5);
    pad.axes[5] = 1;
    expect(input.sample(1/400, state).throttle).toBe(1);
    pads.length = 0;
    input.beginFrame();
    input.endFrame();
    pads.push({ ...pad, axes: [0, 0, 0, 0, 0, 0] });
    expect(input.sample(1/400, state)).toMatchObject({ source: "gamepad", throttle: 0, brake: 0 });
  });

  it("normalizes raw Linux evdev DualSense, legacy 5-axis Xbox DInput, and Logitech F310 D-mode pads", () => {
    // 1. Linux evdev DualSense (8 axes: 2=L2, 5=R2, 6/7=D-Pad; 13 buttons)
    const linuxPs5 = {
      id: "Sony Interactive Entertainment DualSense Wireless Controller",
      index: 0,
      connected: true,
      mapping: "",
      timestamp: 200,
      axes: [-0.6, 0, -1, 0.4, -0.3, -1, -1, 0],
      buttons: btns(13, { 0: true, 4: true, 11: true }),
    };
    readNormalizedPad(linuxPs5); // prime -1.0 trigger rest
    linuxPs5.axes[5] = 0.6; // R2 80%
    linuxPs5.axes[2] = -0.2; // L2 40%
    const lp = readNormalizedPad(linuxPs5);
    expect(lp.throttle).toBeCloseTo(0.8, 4);
    expect(lp.brake).toBeCloseTo(0.4, 4);
    expect(lp.south).toBe(true);
    expect(lp.lb).toBe(true);
    expect(lp.ls).toBe(true);
    expect(lp.rs).toBe(false);
    expect(lp.dpadLeft).toBe(true);
    expect(lp.rightX).toBeCloseTo(0.4, 4);

    // 2. Legacy 5-axis DirectInput Xbox 360 (combined Z axis[2]: - = RT, + = LT; Back=6, Start=7)
    const dinputXbox = {
      id: "Controller (Xbox 360 For Windows)",
      index: 1,
      connected: true,
      mapping: "",
      timestamp: 300,
      axes: [0.5, 0, -0.8, 0, 0],
      buttons: btns(10, { 7: true }),
    };
    const dx = readNormalizedPad(dinputXbox);
    expect(dx.family).toBe("xbox");
    expect(dx.throttle).toBeCloseTo(0.8, 4);
    expect(dx.brake).toBe(0);
    expect(dx.menu).toBe(true);

    // 3. Logitech F310 in DirectInput mode (046d:c216)
    const f310 = {
      id: "Logitech Dual Action (Vendor: 046d Product: c216)",
      index: 2,
      connected: true,
      mapping: "",
      timestamp: 400,
      axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, -1.0],
      buttons: btns(12, { 1: true, 7: true, 9: true }),
    };
    const lf = readNormalizedPad(f310);
    expect(lf.south).toBe(true);
    expect(lf.throttle).toBe(1);
    expect(lf.menu).toBe(true);
    expect(lf.dpadUp).toBe(true);
    expect(lf.digitalTriggers).toBe(true);
  });

  it("smooths digital-only Switch Pro triggers while driving and suppresses worn <1% trigger rest drift", () => {
    // Worn Xbox pad resting at 0.007 brake -> suppressed to 0 while 0.5 stays exact 0.5
    const xbox = {
      id: "Xbox Series X Controller",
      index: 0,
      connected: true,
      mapping: "standard",
      timestamp: 100,
      axes: [0, 0, 0, 0],
      buttons: btns(16, { 6: 0.007, 7: 0.006 }),
    };
    pads.push(xbox);
    const input = new Input();
    expect(input.sample(1 / 60).brake).toBe(0);
    expect(input.sample(1 / 60).throttle).toBe(0);

    xbox.buttons[6].value = 0.5;
    expect(input.sample(1 / 60).brake).toBeCloseTo(0.5, 5);
    input.setSteerSettings({ brakeStart: 0.1, brakeEnd: 0.9 });
    expect(input.sample(1 / 60).brake).toBeCloseTo(0.5, 5);
    xbox.buttons[6].value = 0.09;
    expect(input.sample(1 / 60).brake).toBe(0);

    // Switch Pro digital triggers ramp smoothly while driving instead of snap-locking in 1 tick
    pads.length = 0;
    const sw = {
      id: "Nintendo Switch Pro Controller (Vendor: 057e Product: 2009)",
      index: 0,
      connected: true,
      mapping: "standard",
      timestamp: 200,
      axes: [0, 0, 0, 0],
      buttons: btns(16, { 6: 1, 7: 0 }),
    };
    pads.push(sw);
    const swInput = new Input();
    const state = { speed: 40, wheels: Array.from({ length: 4 }, () => ({ steer: 0, slipAngle: 0, slipRatio: 0, compression: 0.05 })) };
    const firstTick = swInput.sample(1 / 60, state).brake;
    expect(firstTick).toBeGreaterThan(0.05);
    expect(firstTick).toBeLessThan(0.3);
    // Setup calibration meter (simState === null) still reports raw 1.0 immediately
    expect(swInput.sample(1 / 60, null).brake).toBe(1);
  });

  it("never lets an offline saved wheel rig block a connected PS5/Xbox controller, and yields when an attached wheel is idle", () => {
    const ps5 = {
      id: "DualSense Wireless Controller (Vendor: 054c Product: 0ce6)",
      index: 0,
      connected: true,
      mapping: "standard",
      timestamp: 500,
      axes: [-0.5, 0, 0, 0],
      buttons: btns(17, { 7: 0.8 }),
    };
    pads.push(ps5);

    const input = new Input();
    // Saved bindings from a previously used Fanatec wheel that is now unplugged
    input.cal = {
      steer: { id: "Fanatec CSL DD", axis: 0, rest: 0, ext: -1 },
      throttle: { id: "Fanatec Pedals", axis: 1, rest: -1, ext: 1 },
    };

    const s1 = input.sample(1 / 60, null);
    expect(s1.source).toBe("gamepad");
    expect(s1.throttle).toBeCloseTo(0.8, 4);
    expect(s1.steer).toBeGreaterThan(0.35);
    expect(input.describeDevice()).toContain("PlayStation");

    // Even if the wheel IS plugged in but resting idle at center, active PS5 input wins seamlessly
    pads.push({ id: "Fanatec CSL DD", index: 1, connected: true, mapping: "", timestamp: 100, axes: [0], buttons: [] });
    const s2 = input.sample(1 / 60, null);
    expect(s2.source).toBe("gamepad");
    expect(s2.throttle).toBeCloseTo(0.8, 4);
  });

  it("decodes all 8 Windows DirectInput POV hat directions and neutral cleanly", () => {
    const out = { dpadUp: false, dpadDown: false, dpadLeft: false, dpadRight: false };
    decodeHatAxis(-1.0, out);
    expect(out).toEqual({ dpadUp: true, dpadDown: false, dpadLeft: false, dpadRight: false });
    decodeHatAxis(0.14285, out);
    expect(out).toEqual({ dpadUp: false, dpadDown: true, dpadLeft: false, dpadRight: false });
    decodeHatAxis(0.71428, out);
    expect(out).toEqual({ dpadUp: false, dpadDown: false, dpadLeft: true, dpadRight: false });
    decodeHatAxis(3.2857, out);
    expect(out).toEqual({ dpadUp: false, dpadDown: false, dpadLeft: false, dpadRight: false });
  });

  it("drives rumble on non-standard DirectInput DualSense and legacy Firefox hapticActuators[].pulse", () => {
    const state = {
      speed: 45,
      wheels: [
        { compression: 0.085, slipAngle: 0, slipRatio: -0.6 },
        { compression: 0.045, slipAngle: 0, slipRatio: -0.6 },
        { compression: 0.045, slipAngle: 0, slipRatio: 0 },
        { compression: 0.045, slipAngle: 0, slipRatio: 0 },
      ],
    };

    // Non-standard DirectInput DualSense with vibrationActuator
    const h1 = new GamepadHaptics();
    const playEffect = vi.fn(() => Promise.resolve());
    const reset = vi.fn();
    const rawPad = { id: "054c-0ce6-DualSense", connected: true, mapping: "", vibrationActuator: { playEffect, reset } };
    h1.update({ pads: [rawPad], state, gear: 3, brake: 0.8, dtSec: 1 / 60, nowMs: 100 });
    expect(playEffect).toHaveBeenCalledOnce();
    h1.stop();
    expect(reset).toHaveBeenCalledOnce();

    // Legacy Firefox hapticActuators[].pulse fallback
    const h2 = new GamepadHaptics();
    const pulse = vi.fn(() => Promise.resolve());
    const ffPad = { id: "054c-0ce6-DualSense", connected: true, mapping: "", hapticActuators: [{ pulse }] };
    h2.update({ pads: [ffPad], state, gear: 3, brake: 0.8, dtSec: 1 / 60, nowMs: 200 });
    expect(pulse).toHaveBeenCalledOnce();
    expect(pulse.mock.calls[0][0]).toBeGreaterThan(0.15);
    h2.stop();
    expect(pulse).toHaveBeenLastCalledWith(0, 1);
  });
});
