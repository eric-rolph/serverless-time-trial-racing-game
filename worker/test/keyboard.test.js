import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flatOval } from "../../tools/car_table.mjs";
import { straightOval } from "../../tools/straight-oval.mjs";
import { parseTrack } from "../public/js/track.js";
import { brakePedalAt } from "../public/js/car-data.js";
import { signedSpeed } from "../public/js/onboard-motion.js";
import { Input, quantize, quantizeOnline } from "../public/js/input.js";
import { ABS, TC } from "../public/js/online-pedals.js";
import { registerHidDevice } from "../public/js/hid-input.js";
import { Sim, STATUS, TICK_RATE } from "../public/js/sim.js";

const dt = 1 / TICK_RATE;
let driver, pads;
beforeEach(() => {
  const db = new Map();
  vi.stubGlobal("localStorage", { getItem: k => db.get(k) ?? null, setItem: (k,v) => db.set(k,v) });
  vi.stubGlobal("addEventListener", vi.fn());
  pads = [];
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  driver = new Input();
});
afterEach(() => vi.unstubAllGlobals());

function hold(keys, ms, state = { speed: 100 / 3.6 }) {
  driver.keys = new Set(keys);
  let out;
  for (let i = 0; i < Math.round(ms * TICK_RATE / 1000); i++) out = driver.sample(dt, state);
  return out;
}

describe("digital steering and pedals", () => {
  it("retains short taps between renders and discards queued input on pause", () => {
    const tap = (code, timeStamp, down) => driver.queueKey({code, timeStamp}, down);
    tap("KeyA", 10, true);
    tap("KeyA", 30, false);
    const ticks = Array.from({length: 20}, (_, i) =>
      driver.sample(dt, {speed: 30}, (i + 1) * 2.5).steer);
    expect(ticks[2]).toBe(0);
    expect(ticks[3]).toBeGreaterThan(0);
    expect(ticks[10]).toBe(Math.max(...ticks));
    expect(ticks[11]).toBeLessThan(ticks[10]);
    expect(ticks[19]).toBe(0);
    tap("KeyS", 60, true);
    driver.releaseControls();
    expect(driver.sample(dt, null, 65).brake).toBe(0);
  });
  it("distinguishes a tap from a sustained corner and reverses through center", () => {
    const tap = hold(["KeyA"], 100).steer * 30;
    expect(tap).toBeGreaterThan(0.8);
    expect(tap).toBeLessThan(1.4);
    const turn = hold(["ArrowLeft"], 400).steer * 30;
    expect(turn).toBeGreaterThan(5);
    expect(turn).toBeLessThan(8);
    expect(hold(["KeyD"], 125).steer).toBeLessThan(0);
    expect(hold(["ArrowRight"], 400).steer * 30).toBeCloseTo(-turn);
    expect(hold(["KeyA", "KeyD"], 220).steer).toBe(0);
    expect(hold(["KeyA"], 500, { speed: 5 }).steer).toBe(1);
    expect(hold([], 220).steer).toBe(0);
  });

  it.each(["ShiftLeft", "ShiftRight"])("uses %s for fine steering and partial pedals", shift => {
    const throttle = hold([shift, "KeyW", "KeyA"], 500);
    expect(driver.kFine).toBe(true);
    expect(throttle.throttle).toBe(.5);
    expect(throttle.steer / driver.speedSteerCap(100 / 3.6)).toBeCloseTo(.355);
    expect(hold([shift, "ArrowDown", "KeyW"], 250)).toMatchObject({ brake: .5, throttle: 0 });
    expect(hold(["ArrowUp"], 300)).toMatchObject({ brake: 0, throttle: 1 });
    expect(driver.kFine).toBe(false);
    expect(hold([], 100)).toMatchObject({ brake: 0, throttle: 0 });
  });

  it("stores a separate keyboard response and rejects malformed settings", () => {
    localStorage.setItem("sttr-kb-assist", JSON.stringify({response: 0, enabled: "false", keyboardOnly: 1}));
    driver = new Input();
    expect(driver.kbAssist).toMatchObject({response: 1, enabled: true, keyboardOnly: false});
    driver.setSteerSettings({invert: true, sensitivity: 2.6});
    driver.setKbAssist({response: .6});
    const slow = hold(["KeyA"], 100).steer;
    expect(slow).toBeGreaterThan(0);
    driver.setKbAssist({response: 1.5});
    driver = new Input();
    expect(hold(["KeyA"], 100).steer).toBeGreaterThan(2 * slow);
  });

  it("catches a sliding tail but allows deliberate handbrake turns and unassisted lock", () => {
    const wheels = [0,0,.15,.15].map((slipAngle,i) => ({ slipAngle, slipRatio: i < 2 ? -.6 : .5 }));
    const state = { speed: 30, wheels };
    const normal = hold([], 150, state).steer;
    expect(normal).toBeLessThan(-.10);
    driver = new Input();
    driver.setLevel("easy");
    const easy = hold([], 150, state).steer;
    expect(easy).toBeLessThan(-.15);
    expect(normal / easy).toBeCloseTo(.55, 2);
    expect(hold(["Space"], 5, state)).toMatchObject({ handbrake: true, steer: 0 });
    driver.setKbAssist({enabled: false});
    expect(hold(["KeyA", "KeyW"], 400, state)).toMatchObject({ steer: 1, throttle: 1 });
    const stop = hold(["KeyS"], 500, state);
    expect(stop).toMatchObject({ steer: 0, throttle: 0 });
    expect(stop.brake).toBeCloseTo(.98 * brakePedalAt(30));
  });

  it("releases TC and ABS monotonically even if a wheel remains locked or spinning", () => {
    const wheels = [0,1,2,3].map(() => ({ slipAngle: 0, slipRatio: 0 }));
    const state = { speed: 20, wheels };
    for (const [key, pedal, tire, slip] of [["KeyW","throttle",3,.45],["KeyS","brake",1,-.8]]) {
      expect(hold([key], 400, state)[pedal]).toBe(1);
      wheels[tire].slipRatio = slip;
      let prior = hold([key], 40, state)[pedal];
      expect(prior).toBeLessThan(.65);
      for (let i = 0; i < 40; ++i) {
        const value = hold([], 2.5, state)[pedal];
        expect(value).toBeLessThanOrEqual(prior);
        prior = value;
      }
      expect(prior).toBe(0);
      wheels[tire].slipRatio = 0;
    }
  });

  it("does not latch a control after invalid telemetry or a reset", () => {
    const wheels = Array.from({length:4}, () => ({slipRatio:NaN, slipAngle:Infinity, steer:NaN}));
    hold(["KeyA","KeyW","ShiftLeft"], 400, { speed: 25, wheels });
    driver.releaseControls();
    expect(driver.kFine).toBe(false);
    expect(quantize(driver.sample(NaN, {speed:NaN, wheels}))).toEqual({steer:0, throttle:0, brake:0, flags:0});
    expect(hold(["KeyW"], 300).throttle).toBe(1);
  });
});

describe("Direct keyboard pedals", () => {
  it("keeps the profile opt-in, preserves manual choices and restores it only on Pro", () => {
    driver.setLevel("pro");
    expect(driver.gearAuto).toBe(false);
    expect(hold(["KeyW", "ShiftLeft"], 300).throttle).toBe(.5);
    driver.setGearMode(true);
    driver.setKbAssist({ proPedals: true, fineGas: .7, fineBrake: .55 });
    driver = new Input();
    expect(driver.gearAuto).toBe(true);
    expect(driver.level).toBe("pro");
    expect(hold(["ArrowUp", "ShiftRight"], 300).throttle).toBe(.7);
    driver.setLevel("normal");
    expect(hold(["KeyW", "ShiftLeft"], 300).throttle).toBe(.5);
    driver.setLevel("pro");
    expect(hold(["KeyS", "ShiftRight"], 300).brake).toBe(.55);
    driver.setKbAssist({ abs: true });
    expect(hold(["KeyS", "ShiftRight"], 300).brake).toBe(.5);
    driver.setKbAssist({ proPedals: "true", fineGas: 0, fineBrake: 5 });
    expect(driver.kbAssist).toMatchObject({ proPedals: false, fineGas: .75, fineBrake: .5 });
  });

  it("supports partial holds, taps and full pressure through remapped keys", () => {
    driver.setLevel("pro");
    driver.setKbAssist({ proPedals: true });
    driver.bindings.set("keys", "fine", 0, "Comma");
    const state = { speed: 30, wheels: Array.from({length: 4}, () => ({ slipAngle: .2, slipRatio: .4 })) };
    expect(hold(["KeyW"], 50, state).throttle).toBeCloseTo(.21);
    expect(hold(["KeyW", "Comma"], 300, state).throttle).toBe(.75);
    expect(hold(["ArrowUp", "KeyD"], 100, state).throttle).toBe(1);
    expect(hold(["ArrowDown", "ArrowUp", "Comma"], 150, state)).toMatchObject({ brake: .5, throttle: 0 });
    expect(hold(["KeyS"], 100, state)).toMatchObject({ brake: 1, handbrake: false, onlineAids: 0 });
    expect(hold(["Space"], 100, state)).toMatchObject({ brake: 0, handbrake: true });
    driver.releaseControls();
    expect(hold([], 5, state)).toMatchObject({ brake: 0, throttle: 0, handbrake: false });
  });

  it.each(["normal", "pro"])("leaves %s online commands and assist masks untouched", level => {
    function tape(proPedals) {
      const d = new Input();
      d.setLevel(level);
      d.setKbAssist({ proPedals, fineGas: .85, fineBrake: .3 });
      d.setOnlineDriving(true);
      d.beginFrame();
      const commands = Array.from({ length: 48 }, (_, i) => {
        d.keys = new Set([i < 24 ? "KeyW" : "KeyS", "KeyD"]);
        if (i % 24 < 12) d.keys.add("ShiftRight");
        return quantizeOnline(d.sampleOnline(.025, { speed: 36, tick: i * 10 }, Infinity, true));
      });
      d.endFrame();
      return commands;
    }
    const before = tape(false);
    expect(tape(true)).toEqual(before);
    expect(new Set(before.map(q => q.flags & (ABS | TC)))).toEqual(new Set([level === "pro" ? 0 : ABS | TC]));
  });

  it("leaves touch buttons and keyboard pedals shared with a steering wheel alone", () => {
    driver.setLevel("pro", { device: "touch" });
    driver.setLevel("pro", { device: "keyboard" });
    driver.setKbAssist({ proPedals: true, fineGas: .85 });
    driver.touchKeys(null, true, false, false);
    expect(hold(["ShiftLeft"], 300)).toMatchObject({ source: "touch", throttle: .5 });
    driver.releaseControls();
    pads.push({ id: "wheel", connected: true, axes: [.6], buttons: [], timestamp: 1 });
    driver.cal = { steer: { id: "wheel", axis: 0, rest: 0, ext: -1 } };
    expect(hold(["ShiftLeft", "KeyW"], 300)).toMatchObject({ source: "analog", throttle: .5 });
  });

  it("can sustain and catch power oversteer with keys, then replay the same commands", async () => {
    const sim = await Sim.instantiate(await WebAssembly.compile(asset("practice/ar01.wasm")));
    sim.loadTrack(straightOval(), false);
    driver.attachSim(sim);
    driver.setLevel("pro");
    driver.setKbAssist({ proPedals: true });
    function corner(power, correct) {
      driver.releaseControls();
      sim.reset();
      let s = sim.state(), status = 0, turn = null;
      const commands = [];
      // Same approach in first. Turn left at 40 km/h, feed in power after
      // 250 ms, then either stay on the gas or lift and countersteer.
      for (let i = 0; i < 1600; i++) {
        if (turn === null && s.speed * 3.6 >= 40) turn = i;
        const t = turn === null ? -1 : i - turn;
        const keys = driver.keys;
        keys.clear();
        if (t < 0) { keys.add("KeyW"); keys.add("ShiftLeft"); }
        else if (correct && t >= 280) { if (t <= 360) keys.add("KeyD"); }
        else {
          if (t < 280) keys.add("KeyA");
          if (power && t >= 100) keys.add("KeyW");
        }
        const q = quantize(driver.sample(dt, s));
        commands.push([q.steer, q.throttle, q.brake, q.flags]);
        status |= sim.step(...commands.at(-1));
        s = sim.state();
        if (t === 440) break;
      }
      expect(turn).not.toBeNull();
      expect(commands.length).toBe(turn + 441);
      expect(status).toBe(STATUS.RUNNING);
      const rear = s.wheels.slice(2);
      const angle = Math.max(...rear.map(w => Math.abs(w.slipAngle)));
      const spin = Math.min(...rear.map(w => w.slipRatio));
      const hash = sim.stateHash();
      sim.reset();
      for (const q of commands) sim.step(...q);
      expect(sim.stateHash()).toBe(hash);
      return { angle, spin };
    }
    expect(corner(false, false).angle).toBeLessThan(.05);
    const slide = corner(true, false);
    expect(slide.angle).toBeGreaterThan(.15);
    expect(slide.spin).toBeGreaterThan(.2);
    expect(corner(true, true).angle).toBeLessThan(.05);
  });
});

describe("keyboard source selection", () => {
  it("turns the page of the display with a button of a real wheel, once per press and only while driving", async () => {
    let emit;
    const hid = { opened: true, productName: "page-test", collections: [], addEventListener: (_, cb) => { emit = cb; } };
    await registerHidDevice(hid);
    const press = on => emit({ reportId: 2, data: new DataView(Uint8Array.of(0, on ? 8 : 0).buffer) });
    press(true);
    expect(driver.wheelPagePressed()).toBe(false); // no button chosen yet
    driver.cal = { page: { id: "WebHID page-test", reportId: 2, byte: 1, bit: 3 } };
    driver.drivenAt = -Infinity;
    expect(driver.wheelPagePressed()).toBe(false); // in a menu
    driver.drivenAt = performance.now();
    expect(driver.wheelPagePressed()).toBe(false); // still the same press
    press(false);
    expect(driver.wheelPagePressed()).toBe(false);
    press(true);
    expect(driver.wheelPagePressed()).toBe(true);
    expect(driver.wheelPagePressed()).toBe(false);
    hid.opened = false;
  });

  it("ignores a connected pad and held paddle without forgetting calibration", async () => {
    pads.push({id:"pad",connected:true,mapping:"standard",axes:[1,1],
      buttons:Array.from({length:8}, (_,i) => ({pressed:i===4,value:i===6?1:0}))});
    driver.setLevel("pro", { device: "pad" }); // the stick as it comes, without help
    let emit;
    const hid = {opened:true,productName:"key-test",collections:[], addEventListener: (_, cb) => { emit=cb; }};
    await registerHidDevice(hid);
    emit({reportId:4, data:new DataView(Uint8Array.of(1).buffer)});
    driver.cal = { shiftUp:{id:"WebHID key-test", reportId:4, byte:0, bit:0} };
    const both = { steer:-1, throttle:0, brake:1, shiftUp:true, shiftDown:true };
    expect(hold(["ShiftLeft","KeyA","KeyW"], 200)).toMatchObject(both);
    expect(driver.kFine).toBe(false);
    driver.cal.steer = {id:"pad",axis:0,rest:0,ext:-1};
    driver.cal.brake = {id:"pad",axis:1,rest:0,ext:1};
    driver.setKbAssist({ keyboardOnly:true, enabled:false });
    expect(driver.keys.size).toBe(0);
    expect(hold(["KeyW","KeyA"], 400)).toMatchObject({
      steer:1, throttle:1, brake:0, shiftUp:false, shiftDown:false, device:"keyboard",
    });
    expect(hold(["KeyE"], 5).shiftUp).toBe(true);
    expect(new Input().kbAssist.keyboardOnly).toBe(true);
    driver.setKbAssist({ keyboardOnly:false });
    expect(driver.sample()).toMatchObject(both);
    expect(driver.keys.size).toBe(0);
    hid.opened = false;
  });

  it("allows keyboard driving when a connected standard pad or calibrated rig is idle, and yields immediately when moved", () => {
    const pad = {
      id: "idle-pad",
      connected: true,
      mapping: "standard",
      timestamp: 42,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })),
    };
    pads.push(pad);

    // No keys held -> idle pad remains reported as default source
    expect(driver.sample(dt)).toMatchObject({ source: "gamepad", steer: 0, throttle: 0, brake: 0 });

    // Driving with WASD works seamlessly despite idle connected gamepad
    const accel = hold(["KeyW", "KeyA"], 200);
    expect(accel).toMatchObject({ source: "keyboard", device: "keyboard" });
    expect(accel.throttle).toBeGreaterThan(0.5);
    expect(accel.steer).toBeGreaterThan(0.05);

    const brake = hold(["KeyS", "KeyD"], 200);
    expect(brake).toMatchObject({ source: "keyboard", device: "keyboard" });
    expect(brake.brake).toBeGreaterThan(0.8);
    expect(brake.steer).toBeLessThan(-0.05);

    // Actively deflecting the pad immediately reclaims control and clears keyboard accumulators
    pad.axes[0] = -0.8;
    pad.buttons[6].value = 0.7;
    const reclaimed = driver.sample(dt);
    expect(reclaimed).toMatchObject({ source: "gamepad", device: "gamepad", brake: 0.7 });
    expect(reclaimed.steer).toBeGreaterThan(0.5);
    expect(driver.kBrake).toBe(0);
    expect(driver.kSteer).toBe(0);

    // Idle calibrated rig also yields to keyboard without losing calibration, then reclaims on input
    pad.axes[0] = 0;
    pad.axes[1] = 0;
    pad.buttons[6].value = 0;
    driver.cal = {
      steer: { id: "idle-pad", axis: 0, rest: 0, ext: -1 },
      brake: { id: "idle-pad", axis: 1, rest: 0, ext: 1 },
    };
    const kbOverRig = hold(["KeyS", "KeyA"], 200);
    expect(kbOverRig).toMatchObject({ source: "keyboard", device: "keyboard" });
    expect(kbOverRig.brake).toBeGreaterThan(0.8);
    expect(driver.cal).not.toBeNull();

    pad.axes[1] = 0.6;
    const rigReclaimed = driver.sample(dt);
    expect(rigReclaimed).toMatchObject({ source: "analog", device: "rig", brake: 0.6 });
  });

  it("persists keyboard ownership while coasting >200 ms with an idle gamepad connected, and yields on deflection", () => {
    const pad = {
      id: "desk-pad",
      connected: true,
      mapping: "standard",
      timestamp: 99,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })),
    };
    pads.push(pad);

    // Untouched pad reports gamepad initially
    expect(driver.sample(dt).source).toBe("gamepad");

    // Accelerate on keyboard -> kbOwned latches true
    const accel = hold(["KeyW"], 150);
    expect(accel).toMatchObject({ source: "keyboard", device: "keyboard" });
    expect(driver.kbOwned).toBe(true);

    // Lift off KeyW and coast for 200 ms (well past the ~83 ms throttle decay):
    // EVERY tick must remain keyboard with zero gamepad leak
    driver.keys = new Set();
    let decayedToZero = false;
    for (let i = 0; i < Math.round(200 * TICK_RATE / 1000); i++) {
      const sample = driver.sample(dt, { speed: 40 });
      expect(sample.source).toBe("keyboard");
      expect(sample.device).toBe("keyboard");
      if (sample.throttle === 0) decayedToZero = true;
    }
    expect(decayedToZero).toBe(true);

    // Deflecting the pad immediately reclaims control and clears kbOwned
    pad.axes[0] = -0.6;
    const reclaimed = driver.sample(dt, { speed: 40 });
    expect(reclaimed).toMatchObject({ source: "gamepad", device: "gamepad" });
    expect(driver.kbOwned).toBe(false);

    // Returning pad to center stays on gamepad; releaseControls also resets kbOwned
    pad.axes[0] = 0;
    expect(driver.sample(dt, { speed: 40 }).source).toBe("gamepad");
    hold(["KeyW"], 40);
    expect(driver.kbOwned).toBe(true);
    driver.releaseControls();
    expect(driver.kbOwned).toBe(false);
    expect(driver.sample(dt, { speed: 40 }).source).toBe("gamepad");
  });

  it("modulates ABS OFF keyboard braking with a two-stage progressive pedal curve on dry and wet", () => {
    const state = { speed: 35, wheels: Array.from({ length: 4 }, () => ({ slipAngle: 0, slipRatio: 0, compression: 0.05 })) };
    driver.setKbAssist({ abs: false });

    // Quick up to 85 % of what the tyres can take at this speed, then slowly to the
    // point where they brake best. A key alone never locks the wheels on a straight.
    for (const wet of [false, true]) {
      driver.releaseControls();
      driver.attachSim({ wet, rpm: () => null, gear: () => null });
      const best = brakePedalAt(35, wet);
      const bite = hold(["KeyS"], wet ? 35 : 50, state).brake;
      expect(bite).toBeGreaterThan(.65 * best);
      expect(bite).toBeLessThan(.93 * best);
      const full = hold(["KeyS"], 250, state).brake;
      expect(full).toBeGreaterThan(bite);
      expect(full).toBeCloseTo(.98 * best);
    }
    // Slower, with less downforce, the same key asks for less.
    expect(hold(["KeyS"], 250, { ...state, speed: 15 }).brake).toBeLessThan(.95 * brakePedalAt(35, true));
    expect(driver.kAbsEnv).toBe(1);
  });
});

// The Copper Ridge start straight has enough room to validate both surfaces
// against the packaged car, including replaying every quantized keyboard tick.
const asset = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url)));
describe("Reverse at a stop", () => {
  it.each([true, false])("backs up, steers, brakes and drives away with automatic gears %s", async auto => {
    const sim = await Sim.instantiate(await WebAssembly.compile(asset("practice/ar01.wasm")));
    sim.loadTrack(asset("tracks/week-902651/track.bin"));
    driver.attachSim(sim);
    driver.setGearMode(auto);
    const commands = [];
    let slip = 0;
    function run(keys, seconds) {
      driver.keys = new Set(keys);
      for (let i = 0; i < seconds * TICK_RATE; i++) {
        const q = quantize(driver.sample(dt, sim.state()));
        const row = [q.steer, q.throttle, q.brake, q.flags];
        commands.push(row);
        sim.step(...row);
        if (sim.gear() === 0 && q.throttle) slip = Math.max(slip, Math.abs(sim.state().wheels[2].slipRatio));
      }
      return sim.state();
    }
    const start = run(["KeyS"], 1).pos.slice();
    expect(sim.gear()).toBe(1);
    run(["KeyS", "KeyQ"], .05);
    run(["KeyS"], .2);
    expect(sim.gear()).toBe(0);
    const moving = run(["KeyW", "KeyA"], 2);
    expect(moving.pos[0]).toBeLessThan(start[0] - 3);
    expect(Math.abs(moving.pos[2] - start[2])).toBeGreaterThan(.2);
    expect(signedSpeed(moving.speed, sim.gear(), moving.linVel, moving.quat)).toBeLessThan(-3);
    expect(moving.speed).toBeLessThan(6);
    expect(slip).toBeLessThan(.16);
    run(["KeyW", "KeyE"], .15);
    expect(run(["KeyS", "KeyE"], 1.5).speed).toBeLessThan(.05);
    expect(sim.gear()).toBe(0);
    run(["KeyS"], .05);
    run(["KeyS", "KeyE"], .05);
    run(["KeyS"], .2);
    expect(sim.gear()).toBe(1);
    const leaving = run(["KeyW"], 1);
    expect(signedSpeed(leaving.speed, sim.gear(), leaving.linVel, leaving.quat)).toBeGreaterThan(2);
    const hash = sim.stateHash();
    sim.reset();
    for (const row of commands) sim.step(...row);
    expect(sim.stateHash()).toBe(hash);
  });

  it.each(["stock", "remapped", "wheel"])("never engages a refused %s paddle on resume", async mode => {
    const sim = await Sim.instantiate(await WebAssembly.compile(asset("practice/ar01.wasm")));
    sim.loadTrack(asset("tracks/week-902651/track.bin"));
    driver.attachSim(sim);
    const buttons = Array.from({ length: 17 }, () => ({ value: 0, pressed: false }));
    const pad = { id: "Pad", index: 0, connected: true, mapping: "standard", axes: [0,0,0,0], buttons };
    let emit;
    const hid = { opened: true, productName: "pause-test", collections: [], addEventListener: (_, cb) => { emit = cb; } };
    if (mode === "wheel") {
      await registerHidDevice(hid, { allowMock: true });
      const binding = bit => ({ id: "WebHID pause-test", reportId: 5, byte: 0, bit });
      driver.cal = { shiftDown: binding(0), shiftUp: binding(1) };
    } else {
      pads.push(pad);
      if (mode === "remapped") {
        driver.bindings.set("pad", "shiftDown", 0, "north");
        driver.bindings.set("pad", "shiftUp", 0, "south");
      }
    }
    const commands = [];
    function drive(ticks) {
      for (let i = 0; i < ticks; i++) {
        const q = quantize(driver.sample(dt, sim.state()));
        const row = [q.steer, q.throttle, q.brake, q.flags];
        commands.push(row);
        sim.step(...row);
      }
      return sim.gear();
    }
    drive(100);
    for (const [gear, stock, remapped, mask] of [[1, 4, 3, 1], [0, 5, 0, 2]]) {
      const press = down => {
        if (emit) emit({ reportId: 5, data: new DataView(Uint8Array.of(down ? mask : 0).buffer) });
        else buttons[mode === "remapped" ? remapped : stock] = { pressed: down, value: +down };
      };
      driver.keys.add("KeyW");
      drive(5);
      press(true);
      drive(1);
      expect(commands.at(-1)[1]).toBeGreaterThan(66);
      expect(commands.at(-1)[3] & 6).toBe(0);
      driver.releaseControls(); // blur, then pause and resume
      driver.releaseControls();
      driver.resetSmoothing();
      expect(drive(80)).toBe(gear);
      // Disappearance, an empty report table and a report for another
      // control are all different from releasing the actual paddle.
      pad.connected = hid.opened = false;
      drive(1);
      pad.connected = hid.opened = true;
      if (emit) {
        await registerHidDevice(hid, { allowMock: true });
        emit({ reportId: 6, data: new DataView(Uint8Array.of(0).buffer) });
        drive(1);
        press(true);
      }
      expect(drive(80)).toBe(gear);
      press(false);
      if (gear === 1) drive(1);
      else {
        driver.releaseControls();
        driver.beginFrame(); // just one neutral reading on the pause page
        driver.endFrame();
        driver.resetSmoothing();
      }
      press(true);
      expect(drive(80)).toBe(1 - gear);
      press(false);
      drive(80);
    }
    hid.opened = false;
    const hash = sim.stateHash();
    sim.reset();
    for (const row of commands) sim.step(...row);
    expect(sim.stateHash()).toBe(hash);
  });

  it("requires a fresh shift off the gas, even when a wheel paddle was held through a stop", () => {
    const gear = vi.spyOn(driver, "simGear").mockReturnValue(2);
    const paddle = vi.spyOn(driver, "hidShifts").mockReturnValue(4);
    expect(hold([], 20, { speed: 4 }).shiftDown).toBe(true);
    gear.mockReturnValue(1);
    expect(hold([], 20, { speed: .1 }).shiftDown).toBe(false);
    paddle.mockReturnValue(0);
    hold([], 5, { speed: 0 });
    paddle.mockReturnValue(4);
    expect(hold([], 5, { speed: 1 }).shiftDown).toBe(false);
    expect(hold([], 5, { speed: 0 }).shiftDown).toBe(false);
    paddle.mockReturnValue(0);
    hold([], 5, { speed: 0 });
    expect(hold(["KeyW", "KeyQ"], 5, { speed: 0 }).shiftDown).toBe(false);
    expect(hold(["KeyQ"], 500, { speed: 0 }).shiftDown).toBe(false);
    hold([], 5, { speed: 0 });
    paddle.mockReturnValue(4);
    expect(hold([], 5, { speed: 0 }).shiftDown).toBe(true);
    gear.mockReturnValue(0);
    paddle.mockReturnValue(2);
    expect(hold([], 5, { speed: 0 }).shiftUp).toBe(true);
  });

  it.each([true, false])("requires a fresh upshift after stopping and lifting in reverse, automatic %s", auto => {
    vi.spyOn(driver, "simGear").mockReturnValue(0);
    driver.setGearMode(auto);
    expect(hold(["KeyE"], 10, { speed: 1 }).shiftUp).toBe(false);
    expect(hold(["KeyE"], 100, { speed: .1 }).shiftUp).toBe(false);
    hold([], 5, { speed: 0 });
    expect(hold(["KeyW", "KeyE"], 100, { speed: 0 }).shiftUp).toBe(false);
    expect(hold(["KeyE"], 500, { speed: 0 }).shiftUp).toBe(false);
    hold([], 5, { speed: .15 });
    expect(hold(["KeyE"], 10, { speed: .15 }).shiftUp).toBe(true);
    hold([], 5, { speed: 0 });
    const paddle = vi.spyOn(driver, "hidShifts").mockReturnValue(2);
    expect(hold([], 5, { speed: 2 }).shiftUp).toBe(false);
    expect(hold([], 5, { speed: 0 }).shiftUp).toBe(false);
    paddle.mockReturnValue(0);
    hold([], 5, { speed: 0 });
    paddle.mockReturnValue(2);
    expect(hold([], 5, { speed: .35 }).shiftUp).toBe(true);
  });

  it("uses the pad shoulders and preserves the full trigger range", () => {
    const gear = vi.spyOn(driver, "simGear").mockReturnValue(1);
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    pads.push({ id: "pad", connected: true, mapping: "standard", axes: [0, 0, 0, 0], buttons });
    buttons[4] = { pressed: true, value: 1 };
    expect(hold([], 5, { speed: 0 }).shiftDown).toBe(true);
    gear.mockReturnValue(0);
    buttons[4] = { pressed: false, value: 0 };
    buttons[7] = { pressed: true, value: 1 };
    expect(hold([], 500, { speed: 0 }).throttle).toBe(1);
    buttons[5] = { pressed: true, value: 1 };
    expect(hold([], 5, { speed: 0 }).shiftUp).toBe(false);
    buttons[7] = { pressed: false, value: 0 };
    expect(hold([], 5, { speed: 0 }).shiftUp).toBe(false);
    buttons[5] = { pressed: false, value: 0 };
    hold([], 5, { speed: .25 });
    buttons[5] = { pressed: true, value: 1 };
    expect(hold([], 5, { speed: .25 }).shiftUp).toBe(true);
  });

  it("keeps a remapped shift tap across a frame and drops the tap after sampling", () => {
    vi.spyOn(driver, "simGear").mockReturnValue(1);
    driver.bindings.set("keys", "shiftDown", 0, "KeyZ");
    expect(hold(["KeyQ"], 10, { speed: 0 }).shiftDown).toBe(false);
    driver.queueKey({code:"KeyZ"}, true);
    driver.queueKey({code:"KeyZ"}, false);
    expect(driver.sample(dt, { speed: 0 }).shiftDown).toBe(true);
    expect(driver.sample(dt, { speed: 0 }).shiftDown).toBe(false);
    expect(signedSpeed(.4, 0, [0, 0, .4], [0, 0, 0, 1])).toBe(.4);
    expect(signedSpeed(0, 0)).toBe(0);
    expect(signedSpeed(4, 0)).toBe(-4);
  });
});


it("lets an Easy driver use eighth and both wings without braking on an empty straight", async () => {
  const sim = await Sim.instantiate(await WebAssembly.compile(asset("practice/ar01.wasm")));
  const track = parseTrack(flatOval().buffer);
  sim.loadTrack(track.bytes);
  driver.setLevel("easy", { device: "keyboard" });
  driver.attachSim(sim);
  driver.brakeHelp.load(track);
  driver.keys = new Set(["KeyS"]);
  let at200 = null, peak = 0, brake = 0;
  for (let i = -TICK_RATE; i < 16 * TICK_RATE; i++) {
    if (!i) driver.keys = new Set(["KeyW"]);
    const q = quantize(driver.sample(dt, sim.state()));
    sim.step(q.steer, q.throttle, q.brake, q.flags);
    const speed = sim.state().speed * 3.6;
    if (speed >= 200) at200 ??= (i + 1) * dt;
    if (speed >= 280) brake = Math.max(brake, q.brake);
    peak = Math.max(peak, speed);
  }
  expect(at200).toBeGreaterThan(4.5);
  expect(at200).toBeLessThan(5.6);
  expect(peak).toBeGreaterThan(330);
  expect(peak).toBeLessThan(355);
  expect(brake).toBe(0);
  expect(sim.gear()).toBe(8);
  expect(sim.drsOpen()).toBe(1);
});

async function launch(wet) {
  const sim = await Sim.instantiate(await WebAssembly.compile(asset("practice/ar01.wasm")));
  sim.loadTrack(asset("tracks/gp/track.bin"), wet);
  driver.attachSim(sim);
  let state = sim.state(), peakSpin = 0, status = 0;
  const commands = [];
  function step() {
    const q = quantize(driver.sample(dt, state));
    const row = [q.steer, q.throttle, q.brake, q.flags];
    commands.push(row);
    status |= sim.step(...row);
    state = sim.state();
    return state;
  }
  driver.keys.add("KeyS");
  for (let i = 0; i < TICK_RATE; i++) step();
  driver.keys = new Set(["KeyW"]);
  while (state.speed * 3.6 < 100 && state.tick < TICK_RATE * 10) {
    step();
    if (state.speed * 3.6 >= 10) peakSpin = Math.max(peakSpin, state.wheels[2].slipRatio, state.wheels[3].slipRatio);
  }
  expect(state.speed * 3.6).toBeGreaterThanOrEqual(100);
  expect(sim.gear()).toBeGreaterThan(1);
  expect(peakSpin).toBeLessThan(.16);
  const start = state.pos[0];
  return { start, step, verify() {
    expect(status).toBe(STATUS.RUNNING);
    const hash = sim.stateHash();
    sim.reset();
    for (const command of commands) sim.step(...command);
    expect(sim.stateHash()).toBe(hash);
  } };
}

it.each([false,true])("launches, shifts and brakes at 400 Hz, wet %s", async wet => {
  const { start, step, verify } = await launch(wet);
  let state, peakLock = 0;
  driver.keys = new Set(["KeyS"]);
  do {
    state = step();
    if (state.speed * 3.6 >= 10) peakLock = Math.max(peakLock, -state.wheels[0].slipRatio, -state.wheels[1].slipRatio);
  } while (state.speed * 3.6 > 1 && state.tick < TICK_RATE * 17);
  expect(state.speed * 3.6).toBeLessThanOrEqual(1);
  expect(peakLock).toBeLessThan(.18);
  expect(state.pos[0] - start).toBeLessThan(wet ? 60 : 43);
  expect(Math.abs(state.pos[2])).toBeLessThan(.5);
  verify();
});

it.each([[false,"KeyA",1],[true,"KeyD",-1]])("turns from 100 km/h without a snap slide, wet %s", async (wet, key, sign) => {
  const { step, verify } = await launch(wet);
  driver.keys = new Set([key]);
  let state, peakAngle = 0;
  for (let i = 0; i < .8 * TICK_RATE; ++i) {
    if (i === .65 * TICK_RATE) driver.keys.clear();
    state = step();
    for (const w of state.wheels) peakAngle = Math.max(peakAngle, Math.abs(w.slipAngle));
  }
  // The start straight runs along +X, so the driver's left points along −Z.
  expect(-sign * state.pos[2]).toBeGreaterThan(1);
  expect(peakAngle * 180 / Math.PI).toBeLessThan(10);
  expect(driver.readLiveTelemetry()).toEqual(driver.readLiveTelemetry(state));
  verify();
});

it.each([
  ["week-902651", 130, "easy"],
  ["gp", 115, "easy"],
  ["week-902651", 130, "normal"],
  ["gp", 115, "normal"],
])("trail-brakes at 400 Hz on %s from %i km/h in %s without ABS collapse or spin", async (track, entryKmh, level) => {
  if (level === "easy") driver.setLevel(level);
  expect(driver.level).toBe(level);
  const sim = await Sim.instantiate(await WebAssembly.compile(asset("practice/ar01.wasm")));
  sim.loadTrack(asset(`tracks/${track}/track.bin`), false);
  driver.attachSim(sim);
  let state = sim.state(), status = 0;
  const commands = [];
  function step() {
    const raw = driver.sample(dt, state);
    const q = quantize(raw);
    const row = [q.steer, q.throttle, q.brake, q.flags];
    commands.push(row);
    status |= sim.step(...row);
    state = sim.state();
    return raw;
  }
  driver.keys = new Set(["KeyS"]);
  for (let i = 0; i < TICK_RATE; i++) step();
  driver.keys = new Set(["KeyW"]);
  while (state.speed * 3.6 < entryKmh && state.tick < TICK_RATE * 12) step();
  expect(state.speed * 3.6).toBeGreaterThanOrEqual(entryKmh);

  const vEntry = state.speed * 3.6;
  driver.keys = new Set(["KeyS", "KeyA"]);
  // The car turns in hard enough to reach the edge of the road after this.
  const ticks = Math.round(0.9 * TICK_RATE);
  let sumBrake = 0, minBrake = 1, zeroDropouts = 0, peakHeavyLock = 0, peakRearSlip = 0;
  for (let i = 0; i < ticks; i++) {
    const raw = step();
    sumBrake += raw.brake;
    if (i >= 40) {
      if (raw.brake < minBrake) minBrake = raw.brake;
      if (raw.brake < 0.01) zeroDropouts++;
    }
    const w = state.wheels;
    const heavyLock = w[0].compression >= w[1].compression ? -w[0].slipRatio : -w[1].slipRatio;
    peakHeavyLock = Math.max(peakHeavyLock, heavyLock);
    peakRearSlip = Math.max(peakRearSlip, Math.abs(w[2].slipAngle), Math.abs(w[3].slipAngle));
  }

  // The pedal is stronger than its number: the car still has to lose 26 km/h below.
  const best = brakePedalAt(vEntry / 3.6);
  // Normal permits more steering lock, so ABS trims the pedal a little more.
  expect(sumBrake / ticks).toBeGreaterThan((level === "easy" ? 0.38 : 0.37) * best);
  expect(minBrake).toBeGreaterThan(0.14);
  expect(zeroDropouts).toBe(0);
  expect(vEntry - state.speed * 3.6).toBeGreaterThan(26);
  expect(-state.pos[2]).toBeGreaterThan(3.2);
  expect(peakHeavyLock).toBeLessThan(0.18);
  expect(peakRearSlip * 180 / Math.PI).toBeLessThan(10);
  expect(driver.readLiveTelemetry(null, {})).toEqual(driver.readLiveTelemetry(state, {}));
  expect(status).toBe(STATUS.RUNNING);
  const hash = sim.stateHash();
  sim.reset();
  for (const command of commands) sim.step(...command);
  expect(sim.stateHash()).toBe(hash);
});

// Flat wide proving-ground oval (TRK1 v1, 6 km straight along +X) for
// repeatable 400 Hz high-speed hairpin (240->50 km/h) and 190 km/h aero sweeper proofs.
function buildProvingGroundOval(straightM = 6000) {
  const pts = [];
  const R = 320, step = 10;
  for (let x = 0; x < straightM; x += step) pts.push([x, 0, 0]);
  const nArc = Math.round(Math.PI * R / step);
  for (let i = 0; i < nArc; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / nArc;
    pts.push([straightM + R * Math.cos(a), 0, -R - R * Math.sin(a)]);
  }
  for (let x = straightM; x > 0; x -= step) pts.push([x, 0, -2 * R]);
  for (let i = 0; i < nArc; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / nArc;
    pts.push([R * Math.cos(a), 0, -R - R * Math.sin(a)]);
  }
  const S = pts.length, hw = 45, V = S * 2, T = S * 2, cpCount = 2;
  const buf = new ArrayBuffer(28 + 40 * S + 4 * cpCount + 12 * V + 12 * T + 12);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x4b525453, true);
  dv.setUint16(4, 1, true);
  dv.setUint16(6, cpCount, true);
  dv.setUint32(16, S, true);
  dv.setUint32(20, V, true);
  dv.setUint32(24, T, true);
  const tangents = [];
  for (let i = 0; i < S; i++) {
    const p0 = pts[(i - 1 + S) % S], p1 = pts[(i + 1) % S];
    const dx = p1[0] - p0[0], dz = p1[2] - p0[2], len = Math.hypot(dx, dz);
    const tx = dx / len, tz = dz / len;
    tangents.push([tx, 0, tz]);
    const o = 28 + 40 * i;
    dv.setFloat32(o, pts[i][0], true); dv.setFloat32(o + 4, 0, true); dv.setFloat32(o + 8, pts[i][2], true);
    dv.setFloat32(o + 12, 0, true); dv.setFloat32(o + 16, 1, true); dv.setFloat32(o + 20, 0, true);
    dv.setFloat32(o + 24, tx, true); dv.setFloat32(o + 28, 0, true); dv.setFloat32(o + 32, tz, true);
    dv.setFloat32(o + 36, hw, true);
  }
  let o = 28 + 40 * S;
  dv.setUint32(o, Math.floor(S / 3), true);
  dv.setUint32(o + 4, Math.floor((2 * S) / 3), true);
  o += 8;
  for (let i = 0; i < S; i++) {
    const [tx, , tz] = tangents[i];
    const lx = tz, lz = -tx;
    for (const s of [-1, 1]) {
      dv.setFloat32(o, pts[i][0] + s * hw * lx, true);
      dv.setFloat32(o + 4, 0, true);
      dv.setFloat32(o + 8, pts[i][2] + s * hw * lz, true);
      o += 12;
    }
  }
  for (let i = 0; i < S; i++) {
    const n = (i + 1) % S;
    const a = 2 * i, b = 2 * i + 1, c = 2 * n, d = 2 * n + 1;
    dv.setUint32(o, a, true); dv.setUint32(o + 4, d, true); dv.setUint32(o + 8, b, true); o += 12;
    dv.setUint32(o, a, true); dv.setUint32(o + 4, c, true); dv.setUint32(o + 8, d, true); o += 12;
  }
  dv.setUint32(o, 10, true);
  dv.setFloat32(o + 4, Math.PI / 2, true);
  return new Uint8Array(buf);
}

it("brakes cleanly from 240 to 50 km/h at 400 Hz with rapid auto-downshifts on keyboard and gamepad (zeroT = 0)", async () => {
  const mod = await WebAssembly.compile(asset("practice/ar01.wasm"));
  const oval = buildProvingGroundOval();

  async function accelerateTo(sim, inp, targetKmh) {
    let state = sim.state();
    const step = () => {
      const raw = inp.sample(dt, state);
      const q = quantize(raw);
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      state = sim.state();
      return raw;
    };
    inp.keys = new Set(["KeyS"]);
    for (let i = 0; i < TICK_RATE; i++) step();
    let shiftHold = 0;
    for (let i = 0; i < TICK_RATE * 35 && state.speed * 3.6 < targetKmh; i++) {
      if (shiftHold > 0) { shiftHold--; inp.keys = new Set(["KeyW", "KeyE"]); }
      else if (sim.gear() < 8 && sim.rpm() >= 6850) { shiftHold = 8; inp.keys = new Set(["KeyW", "KeyE"]); }
      else inp.keys = new Set(["KeyW"]);
      step();
    }
    return { state, step };
  }

  // 1. Keyboard 240 -> 50 km/h hairpin braking
  const simKb = await Sim.instantiate(mod);
  simKb.loadTrack(oval, false);
  driver.attachSim(simKb);
  let { state, step } = await accelerateTo(simKb, driver, 240);
  expect(state.speed * 3.6).toBeGreaterThanOrEqual(240);
  expect(simKb.gear()).toBe(6);

  driver.keys = new Set(["KeyS"]);
  let zeroT = 0, minB = 1, sumB = 0, n = 0, downshifts = 0, prevG = simKb.gear(), maxRpm = 0;
  while (state.speed * 3.6 > 50 && n < TICK_RATE * 10) {
    const raw = step();
    state = simKb.state();
    n++;
    const g = simKb.gear();
    if (g < prevG) downshifts++;
    prevG = g;
    sumB += raw.brake;
    if (n >= 40) {
      if (raw.brake < minB) minB = raw.brake;
      if (raw.brake < 0.01) zeroT++;
    }
    maxRpm = Math.max(maxRpm, simKb.rpm());
  }
  expect(state.speed * 3.6).toBeLessThanOrEqual(50.5);
  expect(zeroT).toBe(0);
  expect(minB).toBeGreaterThan(0.35);
  expect(sumB / n).toBeGreaterThan(0.60);
  expect(downshifts).toBe(5);
  expect(simKb.gear()).toBe(1);
  expect(maxRpm).toBeLessThan(7400);

  // 2. Gamepad 240 -> 50 km/h braking also receives identical rapid auto-downshifts
  const simPad = await Sim.instantiate(mod);
  simPad.loadTrack(oval, false);
  driver.releaseControls();
  driver.attachSim(simPad);
  ({ state, step } = await accelerateTo(simPad, driver, 240));
  driver.keys = new Set();
  pads.push({
    id: "hairpin-pad",
    connected: true,
    mapping: "standard",
    timestamp: 100,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 8 }, (_, i) => ({ pressed: false, value: i === 6 ? 0.65 : 0 })),
  });
  let padDs = 0, padPrevG = simPad.gear(), padN = 0;
  while (state.speed * 3.6 > 50 && padN < TICK_RATE * 10) {
    const raw = step();
    expect(raw.source).toBe("gamepad");
    state = simPad.state();
    padN++;
    const g = simPad.gear();
    if (g < padPrevG) padDs++;
    padPrevG = g;
  }
  expect(padDs).toBe(5);
  expect(simPad.gear()).toBe(1);
});

it("corners a 190 km/h high-speed aero sweeper above 1.30 g at 400 Hz without snap slide", async () => {
  const mod = await WebAssembly.compile(asset("practice/ar01.wasm"));
  const sim = await Sim.instantiate(mod);
  sim.loadTrack(buildProvingGroundOval(), false);
  driver.attachSim(sim);
  let state = sim.state(), status = 0;
  const step = () => {
    const q = quantize(driver.sample(dt, state));
    status |= sim.step(q.steer, q.throttle, q.brake, q.flags);
    state = sim.state();
  };
  driver.keys = new Set(["KeyS"]);
  for (let i = 0; i < TICK_RATE; i++) step();
  let shiftHold = 0;
  for (let i = 0; i < TICK_RATE * 25 && state.speed * 3.6 < 190; i++) {
    if (shiftHold > 0) { shiftHold--; driver.keys = new Set(["KeyW", "KeyE"]); }
    else if (sim.gear() < 8 && sim.rpm() >= 6850) { shiftHold = 8; driver.keys = new Set(["KeyW", "KeyE"]); }
    else driver.keys = new Set(["KeyW"]);
    step();
  }
  expect(state.speed * 3.6).toBeGreaterThanOrEqual(190);

  driver.keys = new Set(["KeyW", "KeyA"]);
  let peakLatG = 0, peakFrontDeg = 0, peakRearDeg = 0;
  for (let i = 0; i < Math.round(0.9 * TICK_RATE); i++) {
    const pv0 = state.linVel[0], pv1 = state.linVel[1], pv2 = state.linVel[2];
    step();
    const ax = (state.linVel[0] - pv0) / dt;
    const ay = (state.linVel[1] - pv1) / dt;
    const az = (state.linVel[2] - pv2) / dt;
    const q = state.quat;
    const ix = -q[0], iy = -q[1], iz = -q[2], iw = q[3];
    const tx = 2 * (iy * az - iz * ay);
    const ty = 2 * (iz * ax - ix * az);
    const tz = 2 * (ix * ay - iy * ax);
    const lx = ax + iw * tx + (iy * tz - iz * ty);
    if (i >= 80) peakLatG = Math.max(peakLatG, Math.abs(lx) / 9.81);
    peakFrontDeg = Math.max(peakFrontDeg, Math.abs(state.wheels[0].slipAngle) * 180 / Math.PI, Math.abs(state.wheels[1].slipAngle) * 180 / Math.PI);
    peakRearDeg = Math.max(peakRearDeg, Math.abs(state.wheels[2].slipAngle) * 180 / Math.PI, Math.abs(state.wheels[3].slipAngle) * 180 / Math.PI);
  }
  expect(peakLatG).toBeGreaterThan(1.30);
  expect(peakFrontDeg).toBeLessThan(10);
  expect(peakRearDeg).toBeLessThan(11);
  expect(status).toBe(STATUS.RUNNING);
});
