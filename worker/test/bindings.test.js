import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ACTIONS, Bindings, keyName, STORAGE_KEY } from "../public/js/bindings.js";
import { BUTTONS } from "../public/js/gamepad-profiles.js";
import { Input, quantize } from "../public/js/input.js";

const memory = (start = {}) => {
  const db = new Map(Object.entries(start));
  return { db, get: (k) => db.get(k) ?? null, set: (k, v) => db.set(k, v) };
};
const every = (b, kind) => ACTIONS.flatMap((a) => b[kind][a.id]).filter(Boolean);

describe("Keys and buttons", () => {
  it("shows the real controller buttons on the page of all keys before a controller is there", () => {
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    expect(/id="padLegend"[^>]*>([^<]*)</.exec(html)[1]).toBe(new Bindings(memory()).padLegend());
  });
  it("gives every driving action a key and a button, and no two actions the same one", () => {
    const b = new Bindings(memory());
    for (const kind of ["keys", "pad"]) expect(new Set(every(b, kind)).size).toBe(every(b, kind).length);
    for (const id of ["steerLeft", "steerRight", "gas", "brake", "shiftUp", "shiftDown", "drs", "boost", "handbrake"]) {
      expect(b.label(id)).not.toBe("");
      expect(b.label(id, { device: "pad" })).not.toBe("");
    }
    expect(b.actionFor({ code: "KeyF" })).toBe("drs");
    expect(b.actionFor({ code: "KeyX" })).toBe("boost");
    expect(b.actionFor({ code: "KeyJ" })).toBe("markPoint");
    expect(b.actionFor({ code: "KeyZ" })).toBe("runPoint");
    expect(b.actionFor({ code: "KeyL" })).toBeNull();
  });

  it("changes both slots of every action on keyboard and controller, and keeps them after a reload", () => {
    const keys = Array.from({ length: 10 }, (_, i) => `Digit${i}`).concat(Array.from({ length: 12 }, (_, i) => `Numpad${i}`), ["Home", "End", "Insert", "PageUp", "PageDown", "Comma", "Period", "Slash", "Minus", "Equal", "Semicolon", "BracketLeft", "BracketRight", "Quote", "Backslash", "Backquote"]);
    const store = memory(), b = new Bindings(store);
    ACTIONS.forEach((a, i) => {
      expect(b.set("keys", a.id, 0, keys[2 * i])).toBe(true);
      expect(b.set("keys", a.id, 1, keys[2 * i + 1])).toBe(true);
    });
    const names = Object.keys(BUTTONS);
    ACTIONS.slice(0, 9).forEach((a, i) => expect(b.set("pad", a.id, 0, names[names.length - 1 - i])).toBe(true));
    const again = new Bindings(store);
    expect(again.keys).toEqual(b.keys);
    expect(again.pad).toEqual(b.pad);
    ACTIONS.forEach((a, i) => expect(again.actionFor({ code: keys[2 * i + 1] })).toBe(a.id));
    expect(again.pressed(new Set([keys[0]]), "steerLeft")).toBe(true);
    expect(again.pressed(new Set(["KeyA"]), "steerLeft")).toBe(false);
  });

  it("keeps custom v1 bindings ahead of new stop defaults and preserves an explicit empty request", () => {
    const store = memory({ [STORAGE_KEY]: JSON.stringify({
      v: 1, keys: { boost: ["KeyY", null] }, pad: { camera: ["ry-", null], limiter: ["dpadRight", null] },
    }) });
    const b = new Bindings(store);
    expect(b.actionFor({ code: "KeyY" })).toBe("boost");
    expect(b.keys.pitRequest).toEqual([null, null]);
    expect(b.pad.pitRequest).toEqual([null, null]);
    expect(b.pad.camera[0]).toBe("ry-");
    expect(b.pad.limiter[0]).toBe("dpadRight");
    expect(b.actionFor({ code: "KeyP" })).toBeNull();
    expect(b.actionFor({ code: "KeyP", shiftKey: true })).toBe("pitRequest");
    b.set("keys", "limiter", 1, "KeyP");
    expect(b.actionFor({ code: "KeyP", shiftKey: true })).toBe("limiter");
    b.set("pad", "camera", 0, "north");
    const loaded = new Bindings(store);
    expect(loaded.pad.pitRequest).toEqual([null, null]);
    expect(loaded.pad.limiter).toEqual(b.pad.limiter);
  });
  it("lets two actions change places when a key is taken already", () => {
    const b = new Bindings(memory());
    expect(b.owner("keys", "KeyQ", { id: "drs", slot: 0 })).toEqual({ id: "shiftDown", name: "Gear down", slot: 0 });
    b.set("keys", "drs", 0, "KeyQ");
    expect(b.keys.drs[0]).toBe("KeyQ");
    expect(b.keys.shiftDown[0]).toBe("KeyF");
    b.set("pad", "boost", 0, "ls");
    expect(b.pad.handbrake[0]).toBe("south");
    expect(b.changed).toBe(true);
    b.reset();
    expect(b.changed).toBe(false);
    expect(b.keys.drs[0]).toBe("KeyF");
  });

  it("refuses keys that a player cannot do without, and tells what else a key did", () => {
    const b = new Bindings(memory());
    for (const code of ["Escape", "Enter", "Tab", "F11", "", "Key A"]) expect(b.set("keys", "gas", 0, code)).toBe(false);
    expect(b.keys.gas[0]).toBe("KeyW");
    expect(b.replaces("KeyM")).toBe("Sound");
    expect(b.replaces("Digit8")).toBe("Drone");
    expect(b.replaces("KeyW")).toBeNull();
  });

  it("survives damaged data and data that names one key twice", () => {
    for (const text of ["", "{", "null", "7", "[]", '{"keys":5}', '{"keys":{"gas":"KeyW"},"pad":{"gas":[1,{}]}}', '{"keys":{"gas":["<b>",null]}}']) {
      const b = new Bindings(memory({ [STORAGE_KEY]: text }));
      expect(b.keys.steerLeft).toEqual(["KeyA", "ArrowLeft"]);
      expect(b.pad.brake[0]).toBe("lt");
    }
    const twice = new Bindings(memory({ [STORAGE_KEY]: JSON.stringify({ v: 1, keys: { gas: ["KeyA", "KeyA"], old: ["KeyZ", null] }, pad: {} }) }));
    expect(twice.keys.gas).toEqual(["KeyA", null]);
    expect(twice.keys.steerLeft).toEqual([null, "ArrowLeft"]);
  });

  it("shows the letters that are printed on this keyboard and on this controller", () => {
    const french = new Map([["KeyW", "z"], ["KeyA", "q"], ["BracketLeft", "^"]]);
    expect(keyName("KeyW", french)).toBe("Z");
    expect(keyName("KeyA")).toBe("A");
    expect(keyName("BracketLeft", french)).toBe("^");
    expect(keyName("ArrowLeft", french)).toBe("←");
    const b = new Bindings(memory()), named = vi.fn(), changed = vi.fn();
    b.onNames = named;
    b.onChange = changed;
    const xbox = b.label("shiftUp", { device: "pad" });
    b.useFamily("ps5");
    expect(b.label("shiftUp", { device: "pad" })).not.toBe(xbox);
    // New names must not let go of the pedals, a new key must
    expect(named).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    b.set("keys", "gas", 0, "KeyZ");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("writes current names into the page's hints", () => {
    const b = new Bindings(memory());
    const hint = { dataset: { action: "drs" }, textContent: "?", hidden: true }, none = { dataset: { action: "fine", device: "pad" }, textContent: "?", hidden: false };
    b.set("keys", "drs", 0, "KeyZ");
    b.fillHints({ querySelectorAll: () => [hint, none] });
    expect(hint).toMatchObject({ textContent: "Z", hidden: false });
    expect(none).toMatchObject({ textContent: "", hidden: true });
  });
});

describe("The bindings in the car", () => {
  let handlers, nowMs, pads;
  beforeEach(() => {
    handlers = {};
    nowMs = 0;
    pads = [];
    const { db } = memory();
    vi.stubGlobal("localStorage", { getItem: (k) => db.get(k) ?? null, setItem: (k, v) => db.set(k, v), removeItem: (k) => db.delete(k) });
    vi.stubGlobal("addEventListener", (type, fn) => { (handlers[type] ??= []).push(fn); });
    vi.stubGlobal("navigator", { getGamepads: () => pads });
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const key = (code, down) => ({ code, timeStamp: nowMs, isTrusted: true, repeat: false, target: {}, down });
  const state = (tick) => {
    const slip = 0.03 * Math.sin(tick / 90);
    return {
      tick, speed: 20 + 25 * Math.min(1, tick / 2000), lapProgress: tick / 1e5, angVel: [0, 0.2 * Math.sin(tick / 300), 0],
      wheels: [0, 1, 2, 3].map((i) => ({ steer: 0, compression: 0.05, slipAngle: slip, slipRatio: i < 2 ? -0.02 : 0.03 })),
    };
  };

  it("gives a player who changed nothing the same inputs as fixed keys, tick by tick", () => {
    // The keys as they were when they could not be changed
    const FIXED = {
      steerLeft: ["KeyA", "ArrowLeft"], steerRight: ["KeyD", "ArrowRight"], gas: ["KeyW", "ArrowUp"], brake: ["KeyS", "ArrowDown"],
      shiftUp: ["KeyE"], shiftDown: ["KeyQ"], handbrake: ["Space"], fine: ["ShiftLeft", "ShiftRight"],
    };
    const now = new Input(), before = new Input();
    before.bindings.pressed = (set, id) => (FIXED[id] ?? []).some((code) => set.has(code));
    // Key by key: time in ticks, code, down
    const script = [[10, "KeyW", 1], [300, "ArrowLeft", 1], [420, "ArrowLeft", 0], [500, "ShiftLeft", 1], [520, "KeyD", 1], [800, "KeyD", 0], [810, "ShiftLeft", 0],
      [900, "KeyE", 1], [930, "KeyE", 0], [1200, "KeyW", 0], [1201, "KeyS", 1], [1300, "KeyA", 1], [1330, "ArrowLeft", 1], [1500, "KeyA", 0], [1600, "KeyQ", 1], [1650, "KeyQ", 0],
      [1700, "ArrowLeft", 0], [1800, "KeyS", 0], [1802, "ArrowUp", 1], [2000, "Space", 1], [2040, "Space", 0], [2100, "KeyZ", 1], [2150, "KeyZ", 0], [2300, "ArrowRight", 1], [2700, "ArrowRight", 0]];
    let next = 0, moved = 0;
    for (const input of [now, before]) input.setLevel("normal", { device: "keyboard" });
    for (let tick = 1; tick <= 3000; ++tick) {
      nowMs = tick * 2.5;
      while (next < script.length && script[next][0] === tick) {
        const [, code, down] = script[next++];
        for (const fn of handlers[down ? "keydown" : "keyup"]) fn(key(code, down));
      }
      const a = { ...quantize(now.sample(1 / 400, state(tick), nowMs)) }, b = { ...quantize(before.sample(1 / 400, state(tick), nowMs)) };
      expect(a).toEqual(b);
      if (a.steer || a.throttle || a.brake) ++moved;
    }
    expect(next).toBe(script.length);
    expect(moved).toBeGreaterThan(2000);
  });

  it("drives with the new keys, lets go of the old ones and reports actions instead of keys", () => {
    const input = new Input(), told = [];
    input.onBehaviorKey = (name) => told.push(name);
    const press = (code, down = true) => { for (const fn of handlers[down ? "keydown" : "keyup"]) fn(key(code, down)); };
    const drive = (n = 80) => { let out; for (let i = 0; i < n; ++i) { nowMs += 2.5; out = input.sample(1 / 400, state(1000 + i), nowMs); } return out; };
    press("KeyW");
    expect(drive().throttle).toBeGreaterThan(0.2);
    input.bindings.set("keys", "gas", 0, "KeyJ");
    // The key that was held when the player changed it no longer counts
    expect(drive(200).throttle).toBe(0);
    press("KeyW");
    expect(drive().throttle).toBe(0);
    press("KeyJ");
    expect(drive().throttle).toBeGreaterThan(0.2);
    press("ArrowUp");
    expect(told).toEqual(["gas", "gas", "gas.2"]);
  });

  it("keeps driving keys away from the rest of the page, but only on the track", () => {
    const input = new Input();
    const press = (code) => { const e = { ...key(code, true), stopImmediatePropagation: vi.fn() }; for (const fn of handlers.keydown) fn(e); return e.stopImmediatePropagation.mock.calls.length; };
    expect(press("KeyF")).toBe(0); // still on the grid
    input.sample(1 / 400, state(10), nowMs);
    expect(press("KeyF")).toBe(1);
    expect(press("KeyC")).toBe(0); // the page changes the camera
    expect(press("KeyB")).toBe(0); // and looks back
    input.bindings.set("keys", "boost", 0, "KeyM");
    expect(press("KeyM")).toBe(0); // the change let go of the car
    input.sample(1 / 400, state(11), nowMs);
    expect(press("KeyM")).toBe(1);
    input.releaseControls();
    expect(press("KeyM")).toBe(0);
  });

  it("lets the page's own controller buttons follow the player's choice while driving", () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), press = (i, on) => { buttons[i] = { pressed: on, value: on ? 1 : 0 }; };
    pads = [{ id: "Xbox Wireless Controller", index: 0, connected: true, mapping: "standard", timestamp: 1, axes: [0, 0, 0, 0], buttons }];
    const input = new Input();
    press(1, true); press(2, true); press(3, true); press(13, true); // B, X, Y, D-pad down
    expect(input.readHandheldUI()).toMatchObject({ east: true, west: true, north: true, dpadDown: true });
    input.sample(1 / 400, state(10), nowMs);
    // B and X shift now, so the page must not hear them; the d-pad is the pit limiter
    expect(input.readHandheldUI()).toMatchObject({ east: false, west: true, north: true, dpadDown: false });
    press(13, false);
    expect(input.readHandheldUI()).toMatchObject({ east: false, west: false, north: true });
    input.bindings.set("pad", "camera", 0, "dpadUp");
    input.sample(1 / 400, state(11), nowMs);
    expect(input.readHandheldUI().north).toBe(false);
    press(12, true);
    expect(input.readHandheldUI()).toMatchObject({ north: true, dpadUp: false });
    expect(input.readPadRaw()).toMatchObject({ dpadUp: true, east: true });
    input.releaseControls();
    expect(input.readHandheldUI()).toMatchObject({ dpadUp: true, east: true });
  });

  it("keeps existing choices ahead of the new defaults and only saves on a fresh press", () => {
    const custom = new Bindings(memory({ [STORAGE_KEY]: JSON.stringify({ keys: { camera: ["KeyJ", "KeyZ"] } }) }));
    expect(custom.keys.markPoint).toEqual([null, null]);
    expect(custom.keys.runPoint).toEqual([null, null]);
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    pads = [{ id: "Xbox Wireless Controller", index: 0, connected: true, mapping: "standard", timestamp: 1, axes: [0,0,0,0], buttons }];
    const input = new Input();
    input.bindings.set("pad", "markPoint", 0, "dpadUp");
    input.bindings.set("pad", "runPoint", 0, "dpadRight");
    const read = () => input.readHandheldUI().practiceAction;
    buttons[12].pressed = true;
    expect(read()).toBeNull();
    input.sample(1 / 400, state(10), nowMs);
    expect(read()).toBeNull();
    buttons[12].pressed = false;
    expect(read()).toBeNull();
    buttons[12].pressed = true;
    expect(read()).toBe("markPoint");
    expect(read()).toBeNull();
    buttons[12].pressed = false;
    buttons[15].pressed = true;
    expect(read()).toBe("runPoint");
    expect(read()).toBeNull();
  });

  it("separates limiter, box request and glance edges even across menus, holds and rebinding", () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    const axes = [0, 0, 0, 0];
    pads = [{ id: "Xbox Wireless Controller", index: 0, connected: true, mapping: "standard", timestamp: 1, axes, buttons }];
    const input = new Input();
    const read = () => input.readHandheldUI().pitAction;
    const drive = () => input.sample(1 / 400, state(10), nowMs);
    buttons[13].pressed = true; // A held menu direction carries over into driving.
    expect(read()).toBeNull();
    drive();
    expect(read()).toBeNull();
    buttons[13].pressed = false;
    expect(read()).toBeNull();
    buttons[13].pressed = true;
    expect(read()).toBe("limiter");
    expect(read()).toBeNull();
    buttons[13].pressed = false;
    axes[2] = .65; axes[3] = -.7;
    expect(read()).toBeNull();
    axes[2] = 0; axes[3] = -1;
    expect(read()).toBeNull(); // rolling off the glance is not a new request
    axes[3] = 0;
    expect(read()).toBeNull();
    axes[3] = -1;
    expect(read()).toBe("pitRequest");
    for (const y of [-1, -.5, -.65, -.3, -.9, 0]) {
      axes[3] = y;
      expect(read()).toBeNull();
    }
    axes[3] = -1;
    expect(read()).toBe("pitRequest");
    axes[3] = 0;
    input.releaseControls();
    expect(read()).toBeNull();
    input.bindings.set("pad", "pitRequest", 0, "dpadDown"); // swap with limiter
    input.bindings.set("pad", "pitRequest", 1, "dpadRight");
    drive();
    buttons[13].pressed = true;
    expect(read()).toBe("pitRequest");
    buttons[15].pressed = true;
    expect(input.readHandheldUI()).toMatchObject({ pitAction: null, dpadRight: false });
    buttons[13].pressed = false;
    expect(read()).toBeNull();
    buttons[15].pressed = false;
    axes[3] = -1;
    expect(read()).toBe("limiter");
    input.releaseControls();
    buttons[13].pressed = true;
    expect(input.readHandheldUI()).toMatchObject({ pitAction: null, dpadDown: true });
  });

  it("opens the wing with one press until the brake, and pushes while the battery key is held", () => {
    const input = new Input();
    input.setLevel("pro", { device: "keyboard" });
    const press = (code, down) => { for (const fn of handlers[down ? "keydown" : "keyup"]) fn(key(code, down)); };
    const drive = (n = 60) => { let out; for (let i = 0; i < n; ++i) { nowMs += 2.5; out = quantize(input.sample(1 / 400, state(2000 + i), nowMs)); } return out.flags; };
    press("KeyW", true);
    drive(200);
    press("KeyF", true);
    expect(drive() & 8).toBe(8);
    press("KeyF", false);
    expect(drive() & 8).toBe(8);
    press("KeyX", true);
    expect(drive() & 16).toBe(16);
    press("KeyX", false);
    expect(drive() & 16).toBe(0);
    press("KeyW", false);
    press("KeyS", true);
    expect(drive() & 8).toBe(0);
    press("KeyS", false);
    press("KeyW", true);
    expect(drive(200) & 8).toBe(0);
  });
});
