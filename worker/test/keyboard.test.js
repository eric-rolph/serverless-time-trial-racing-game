import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input, quantize } from "../public/js/input.js";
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
    expect(hold([], 150, state).steer).toBeLessThan(-.15);
    expect(hold(["Space"], 5, state)).toMatchObject({ handbrake: true, steer: 0 });
    driver.setKbAssist({enabled: false});
    expect(hold(["KeyA", "KeyW"], 400, state)).toMatchObject({ steer: 1, throttle: 1 });
    expect(hold(["KeyS"], 300, state)).toMatchObject({ steer: 0, throttle: 0, brake: 1 });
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

describe("keyboard source selection", () => {
  it("ignores a connected pad and held paddle without forgetting calibration", async () => {
    pads.push({id:"pad",connected:true,mapping:"standard",axes:[1,1],
      buttons:Array.from({length:8}, (_,i) => ({pressed:i===4,value:i===6?1:0}))});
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
});

// The Copper Ridge start straight has enough room to validate both surfaces
// against the packaged car, including replaying every quantized keyboard tick.
const asset = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url)));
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
