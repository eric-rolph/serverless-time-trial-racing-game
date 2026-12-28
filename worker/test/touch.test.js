import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeTelemetry } from "../src/heuristics.js";
import { LevelStore, nearestLevel, SpinWatch } from "../public/js/assist-levels.js";
import { RuntimeBehaviorCollector } from "../public/js/behavior.js";
import { CarSignals, GamepadHaptics, receivers, signal } from "../public/js/haptics.js";
import { Input, quantize } from "../public/js/input.js";
import { leanOf, LOCK_PX, pedalValue, thumbSteer } from "../public/js/touch-controls.js";

let db, nowMs, pads;
beforeEach(() => {
  db = new Map();
  pads = [];
  nowMs = 0;
  vi.stubGlobal("localStorage", { getItem: (k) => db.get(k) ?? null, setItem: (k, v) => db.set(k, String(v)), removeItem: (k) => db.delete(k) });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  receivers.pad = receivers.wheel = receivers.phone = null;
});

const state = (tick, more = {}) => ({
  tick, speed: 40, lapProgress: tick / 1e5, angVel: [0, 0, 0],
  wheels: [0, 1, 2, 3].map(() => ({ steer: 0, compression: 0.05, slipAngle: 0, slipRatio: 0 })), ...more,
});
const drive = (input, n = 80, from = 1000, more) => {
  let out;
  for (let i = 0; i < n; ++i) { nowMs += 2.5; out = input.sample(1 / 400, state(from + i, more), nowMs); }
  return out;
};

describe("Thumbs on the screen", () => {
  it("marks the manual upshift unavailable until the car is ready for first", () => {
    const input = new Input(), pad = input.touch;
    const button = () => ({
      classList: { toggle: vi.fn() },
      setAttribute(name, value) { this[name] = value; },
    });
    pad.root = {};
    pad.downEl = button(); pad.upEl = button();
    pad.direction(true, false);
    expect(pad.upEl.textContent).toBe("+");
    expect(pad.upEl["aria-disabled"]).toBe("true");
    pad.direction(true, true);
    expect(pad.upEl.textContent).toBe("1");
    expect(pad.upEl["aria-disabled"]).toBe("false");
    expect(pad.downEl.textContent).toBe("−");
    pad.direction(false, true);
    expect(pad.downEl.textContent).toBe("R");
    expect(pad.upEl.textContent).toBe("+");
  });

  it.each([false, true])("keeps a short shift tap for one tick and disables automatic gas in reverse, buttons %s", buttons => {
    const input = new Input();
    const gear = vi.spyOn(input, "simGear").mockReturnValue(1);
    const pedal = (gas, brake) => buttons ? input.touchKeys(null, gas, brake, true, nowMs)
      : input.setTouch({ throttle: +gas, brake: +brake, autoGas: true });
    pedal(false, true);
    drive(input, 50, 0, { speed: 0 });
    input.touchButtons(false, true, false, false);
    input.touchButtons(false, false, false, false);
    expect(drive(input, 1, 50, { speed: 0 }).shiftDown).toBe(true);
    expect(drive(input, 1, 51, { speed: 0 }).shiftDown).toBe(false);
    gear.mockReturnValue(0);
    pedal(false, false);
    expect(drive(input, 80, 52, { speed: 0 }).throttle).toBe(0);
    pedal(true, false);
    expect(drive(input, 100, 132, { speed: 0 }).throttle).toBeGreaterThan(.2);
    input.touchButtons(true, false, false, false);
    expect(drive(input, 1, 232, { speed: 3 }).shiftUp).toBe(false);
    pedal(false, true);
    expect(drive(input, 100, 233, { speed: .15 }).shiftUp).toBe(false);
    input.touchButtons(false, false, false, false);
    drive(input, 1, 333, { speed: .15 });
    input.touchButtons(true, false, false, false);
    expect(drive(input, 1, 334, { speed: .15 }).shiftUp).toBe(true);
    input.releaseControls();
    expect(drive(input, 1, 335, { speed: 0 }).shiftUp).toBe(false);
  });

  it("sets the help of the touch controls on a phone before the first touch", () => {
    const input = new Input();
    expect(input.device).toBe("keyboard");
    input.touch.root = { classList: { contains: (c) => c === "on" } };
    expect(input.device).toBe("touch");
    const keys = input.levelOf("keyboard");
    input.setLevel("pro");
    expect(input.levelOf("touch")).toBe("pro");
    expect(input.levelOf("keyboard")).toBe(keys);
  });
  it("steers from where the thumb landed: still in the middle, full lock after 90 pixels", () => {
    expect(thumbSteer(0)).toBe(0);
    expect(thumbSteer(3)).toBe(0);
    expect(thumbSteer(LOCK_PX)).toBe(1);
    expect(thumbSteer(-300)).toBe(-1);
    expect(thumbSteer(45)).toBeCloseTo(0.479, 2);
    // A thumb that lands 50 px from the edge still reaches the end
    expect(thumbSteer(-50, 50)).toBe(-1);
    for (let x = -90; x < 90; ++x) expect(thumbSteer(x + 1)).toBeGreaterThanOrEqual(thumbSteer(x));
  });

  it("presses a pedal harder the higher the thumb is", () => {
    expect(pedalValue(500, 500, 120)).toBe(1);
    expect(pedalValue(400, 500, 120)).toBe(1);
    expect(pedalValue(620, 500, 120)).toBeCloseTo(0.4, 5);
    expect(pedalValue(580, 500, 120)).toBeLessThan(pedalValue(560, 500, 120));
  });

  it("reads the lean of a phone in both ways of holding it", () => {
    // Upright: turning it like a wheel; on its side: the same movement, other axes
    expect(leanOf(60, 0, 0)).toBeCloseTo(0, 6);
    expect(leanOf(0, 20, 0)).toBeCloseTo(20, 6);
    expect(leanOf(20, 0, 90)).toBeCloseTo(20, 6);
    expect(leanOf(-20, 0, 270)).toBeCloseTo(20, 6);
    expect(leanOf(20, 0, 270)).toBeCloseTo(-20, 6);
  });

  it("drives as mode touch, with left on the left, and lets go when told", () => {
    const input = new Input();
    input.setTouch({ steer: -0.5, throttle: 0.8, brake: 0 });
    let out = drive(input, 200);
    expect(out.source).toBe("touch");
    expect(out.steer).toBeGreaterThan(0.02);
    expect(out.throttle).toBeGreaterThan(0.6);
    input.setTouch({ steer: 0, throttle: 0, brake: 1 });
    out = drive(input, 200);
    expect(out.throttle).toBe(0);
    expect(out.brake).toBeGreaterThan(0.5);
    input.releaseControls();
    out = drive(input, 200);
    expect([out.steer, out.throttle, out.brake]).toEqual([0, 0, 0]);
  });

  it("gives gas by itself after the start, and none under the brake", () => {
    const input = new Input();
    input.setTouch({ autoGas: true, steer: 0, brake: 0 });
    // Not while the lights are on: that would be a false start
    expect(drive(input, 60, 0, { tick: 0, speed: 0 }).throttle).toBe(0);
    expect(drive(input, 200).throttle).toBeGreaterThan(0.9);
    input.setTouch({ brake: 0.7 });
    const out = drive(input, 100);
    expect(out.throttle).toBe(0);
    expect(out.brake).toBeGreaterThan(0.4);
  });

  it("hands over to a real key, and a player on a new phone starts on Normal", () => {
    const input = new Input();
    expect(input.touchAssist).toMatchObject({ traction: true, abs: true, stability: true, deploy: false });
    input.setTouch({ steer: 0.4, throttle: 1 });
    drive(input);
    expect(input.level).toBe("normal");
    const down = addEventListener.mock.calls.find(([type]) => type === "keydown")[1];
    down({ code: "KeyW", timeStamp: nowMs, isTrusted: true, target: {} });
    expect(drive(input).source).toBe("keyboard");
  });

  it("looks like a hand to the referee: hundreds of steering values, no flag", () => {
    const input = new Input(), n = 400 * 40;
    const steer = new Int16Array(n), throttle = new Uint16Array(n), brake = new Uint16Array(n), flags = new Uint8Array(n);
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let thumb = 0;
    for (let i = 0; i < n; ++i) {
      nowMs += 2.5;
      if (i % 7 === 0) {
        // A screen reports about 60 times a second, and a thumb never rests
        const t = i / 400, want = 70 * Math.sin(t * 0.9) * Math.sin(t * 0.23), gas = Math.sin(t * 0.7) > -0.5;
        thumb += (want + 25 * (random() - 0.5) - thumb) * 0.5;
        input.setTouch({ steer: thumbSteer(thumb), throttle: gas ? 1 : 0, brake: gas ? 0 : 0.8, at: nowMs });
      }
      const q = quantize(input.sample(1 / 400, state(i + 1, { speed: 25 + 15 * Math.sin(i / 3000) }), nowMs));
      steer[i] = q.steer; throttle[i] = q.throttle; brake[i] = q.brake; flags[i] = q.flags;
    }
    expect(new Set(steer).size).toBeGreaterThan(200);
    expect(analyzeTelemetry(steer, throttle, brake, flags, { inputMode: "touch" }).flags).toEqual([]);
  });

  it("is recorded as touch, with the name of the help level and nothing else about it", () => {
    const behavior = new RuntimeBehaviorCollector();
    behavior.setAssist("easy");
    behavior.beginLap("lap", 0);
    for (let i = 0; i < 400; ++i) behavior.recordTick("touch", i, i * 10);
    const data = behavior.finalize(new Uint8Array(8), 400, 1000);
    expect(data.inputMode).toBe("touch");
    expect(data.assist).toBe("easy");
  });
});

describe("Easy, Normal, Pro", () => {
  it("starts every device in Normal and keeps existing choices", () => {
    const fresh = new Input();
    for (const device of ["keyboard", "pad", "touch", "wheel"]) {
      expect(fresh.levelOf(device)).toBe("normal");
      expect(fresh.aidsFor(device)).toMatchObject({ soft: true, brakes: false, deploy: false, abs: true, traction: true });
    }
    expect(fresh.gearAuto).toBe(true);
    db.set("sttr-pad-assist", JSON.stringify({ traction: true, abs: false, stability: false }));
    const old = new Input();
    expect(old.padAssist).toMatchObject({ traction: true, abs: false, stability: false });
    expect(old.levelOf("pad")).toBe("normal");
    old.setLevel("pro", { device: "pad" });
    expect(old.padAssist).toMatchObject({ traction: false, abs: false, stability: false });
    expect(new Input().levelOf("pad")).toBe("pro");
    expect(new Input().levelOf("touch")).toBe("normal");
    old.setLevel("easy", { device: "touch" });
    expect(new Input().levelOf("touch")).toBe("easy");
  });

  it("does not mistake unrelated settings for a custom driving style", () => {
    db.set("sttr-kb-assist", JSON.stringify({ response: 1.2, keyboardOnly: true }));
    db.set("sttr-pad-assist", "{}");
    const input = new Input();
    expect(input.level).toBe("normal");
    expect(input.kbAssist).toMatchObject({ response: 1.2, keyboardOnly: true, brakes: false });
    expect(input.levelOf("pad")).toBe("normal");
  });

  it("resets hidden assists to Normal and lets Undo bring back each profile", () => {
    const input = new Input();
    input.setLevel("easy", { device: "wheel" });
    input.setLevel("pro", { device: "touch" });
    input.setLevel("easy", { device: "keyboard" });
    input.setPadAssist({ abs: false });
    const undo = input.resetDrivingHelp();
    for (const device of ["keyboard", "pad", "wheel", "touch"]) {
      expect(input.aidsFor(device)).toMatchObject({ soft: true, brakes: false, deploy: false, abs: true });
    }
    undo();
    const next = new Input();
    expect(next.kbAssist.deploy).toBe(true);
    expect(next.wheelAssist.brakes).toBe(true);
    expect(next.levelOf("touch")).toBe("pro");
    expect(next.padAssist.abs).toBe(false);
    expect(next.levels.get("pad")).toBeNull();
  });

  it("names the nearest step and survives damaged data", () => {
    expect(nearestLevel({ traction: true, abs: true, stability: true, brakes: true })).toBe("easy");
    expect(nearestLevel({ traction: true, abs: true, stability: true })).toBe("normal"); // Easy brakes for you too
    expect(nearestLevel({ traction: true })).toBe("normal");
    expect(nearestLevel({})).toBe("pro");
    for (const text of ["{", "null", '{"pad":"hard"}', "[1]"]) expect(new LevelStore({ get: () => text, set() {} }).get("pad")).toBeNull();
  });

  it("notices the second spin of a lap once, and starts to count again with the next lap", () => {
    const watch = new SpinWatch(), dt = 1 / 400;
    let tick = 0;
    const phase = (slip, sec, progress = 0.3) => { let hit = 0; for (let i = 0; i < sec * 400; ++i) hit += watch.update(slip, 30, progress, ++tick, dt); return hit; };
    expect(phase(0.3, 1) + phase(1.4, 1)).toBe(0); // a slide, then the first spin
    expect(phase(0.05, 1)).toBe(0);
    expect(phase(1.4, 1)).toBe(1);
    expect(phase(0.05, 1) + phase(1.4, 1)).toBe(0); // the third says nothing
    phase(0.05, 1, 0.98);
    phase(0.05, 1, 0.01);
    expect(phase(1.4, 1, 0.1)).toBe(0);
  });

  it("suggests Easy once and keeps Normal unless the player chooses it", () => {
    const input = new Input(), offers = [];
    input.onOffer = (level) => offers.push(level);
    const spin = () => { drive(input, 200, input._t = (input._t ?? 1000) + 400, { wheels: state(0).wheels.map((w) => ({ ...w, slipAngle: 1.4 })) }); drive(input, 400, input._t += 400); };
    spin();
    expect(offers).toEqual([]);
    spin();
    expect(offers).toEqual(["easy"]);
    expect(input.level).toBe("normal");
    input.spins.reset();
    spin(); spin();
    const next = new Input();
    next.onOffer = input.onOffer;
    next._offerHelp();
    expect(offers).toEqual(["easy"]);
  });

  it("waits for a solo Normal drive and remembers the offer even without storage", () => {
    const input = new Input();
    input.onOffer = vi.fn();
    for (const level of ["pro", "easy"]) {
      input.setLevel(level);
      input._offerHelp();
    }
    input.setLevel("normal");
    input.setKbAssist({ brakes: true });
    input._offerHelp();
    input.setKbAssist({ brakes: false });
    input.canOfferHelp = () => false;
    input._offerHelp();
    expect(input.onOffer).not.toHaveBeenCalled();
    input.canOfferHelp = () => true;
    input.onOffer.mockReturnValueOnce(null);
    input._offerHelp(); // could not display
    expect(input.levels.offered).toBe(false);
    localStorage.setItem = () => { throw new Error("storage disabled"); };
    input._offerHelp();
    input._offerHelp();
    expect(input.onOffer).toHaveBeenCalledTimes(2);
    expect(input.level).toBe("normal");
  });
});

describe("Short signals", () => {
  const pad = () => ({ connected: true, id: "pad", mapping: "standard", vibrationActuator: { playEffect: vi.fn(async () => "complete"), reset: vi.fn(async () => {}) } });

  it("tells wing, empty battery and a locked wheel once each", () => {
    const heard = [];
    receivers.pad = { signal: (name) => heard.push(name) };
    const cars = new CarSignals(), sim = { drsOpen: () => open, energy: () => energy };
    let open = 0, energy = 0.5, tick = 5000, slip = 0;
    const run = (n, brake = 0) => { for (let i = 0; i < n; ++i) { nowMs += 2.5; const s = state(++tick); s.wheels[0].slipRatio = slip; cars.step(s, sim, brake, nowMs); } };
    run(10);
    open = 1; run(200);
    energy = 0.01; run(400);
    energy = 0.05; run(40);
    energy = 0.01; run(40); // not charged in between: no second message
    open = 0; slip = -0.5; run(40);
    expect(heard).toEqual(["wing", "empty"]); // a spin without the brake is no lock-up
    run(200, 0.8);
    expect(heard).toEqual(["wing", "empty", "lock"]);
    // After a restart the car's state is learnt in silence
    open = 1; tick = 0; run(100);
    expect(heard).toHaveLength(3);
  });

  it("plays them on the pad in their own rhythm and is silent afterwards", () => {
    const motors = new GamepadHaptics(), p = pad(), seen = [];
    nowMs = 1e6;
    expect(signal("limit", nowMs)).toBe(true);
    expect(signal("limit", nowMs + 100)).toBe(false);
    for (let i = 0; i < 40; ++i) {
      nowMs += 16;
      motors.update({ pads: [p], state: state(9000 + i), gear: 3, dtSec: 0.016, rpm: 0, nowMs });
      seen.push(motors.activeStrong > 0.3 ? 1 : 0);
    }
    expect(seen.join("").replace(/0+/g, "0").replace(/1+/g, "1")).toBe("1010");
    expect(motors.activeStrong).toBe(0);
    // Nothing waits for a driver who has put the pad away
    motors.signal("limit");
    motors.update({ pads: [p], state: state(9100), disabled: true, nowMs: nowMs += 16 });
    motors.update({ pads: [p], state: state(9101), gear: 3, dtSec: 0.016, nowMs: nowMs += 16 });
    expect(motors.activeStrong).toBe(0);
  });

  it("keeps a phone and pad quiet during wheel lift, then reports a loaded lock", () => {
    const buzz = vi.fn(), heard = [];
    receivers.phone = { buzz };
    receivers.pad = { signal: name => heard.push(name) };
    const cars = new CarSignals(), loads = [0, 1800, 2000, 2000];
    const sim = { tireLoad: i => loads[i], partFlags: () => 1 << 11 };
    const a = state(21), b = state(22), c = state(23);
    cars.step(a, sim, .8, 2e6);
    for (const wheel of b.wheels.slice(0,2)) {
      wheel.compression = 0;
      wheel.slipRatio = -.93;
    }
    cars.step(b, sim, .8, 2e6 + 2.5);
    expect(heard).toEqual([]);
    expect(buzz).not.toHaveBeenCalled();
    loads[0] = 1750;
    c.wheels[0].slipRatio = -.81;
    cars.step(c, sim, .8, 2e6 + 5);
    expect(heard).toEqual(["lock"]);
    expect(buzz).toHaveBeenCalledWith(14, 2e6 + 5);
  });

  it("gives a phone a tick for a kerb and for a crash", () => {
    const buzz = vi.fn();
    receivers.phone = { buzz };
    const cars = new CarSignals();
    const a = state(100), b = state(101), c = state(102);
    b.wheels[1].compression = 0.0505;
    c.wheels[1].compression = 0.054;
    cars.step(a, null, 0, 0);
    cars.step(b, null, 0, 2);
    expect(buzz).not.toHaveBeenCalled();
    cars.step(c, null, 0, 5);
    expect(buzz).toHaveBeenCalledTimes(1);
    new GamepadHaptics().impact(0.8);
    expect(buzz).toHaveBeenLastCalledWith(60);
  });
});
