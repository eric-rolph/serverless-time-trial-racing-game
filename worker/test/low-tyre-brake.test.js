// The brake help with a tyre that has lost its air (track version 3, feature
// bit 3). One pedal feeds both brakes of an axle. Following the low tyre gave
// up the sound one: a stop from 250 km/h took 217 m with the help and a flat
// front tyre, against 72 m on sound tyres. docs/DRIVING-NEXT.md §8 item 16.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { straightOval } from "../../tools/straight-oval.mjs";
import { Input, quantize } from "../public/js/input.js";
import { LOW_FROM, LOW_FULL, lowTyre, soundAxleLock } from "../public/js/pedal-guard.js";
import { Sim, TICK_RATE } from "../public/js/sim.js";

const kernel = await WebAssembly.compile(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const pad = { id: "Xbox Controller", index: 0, connected: true, mapping: "standard", timestamp: 1, axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
let pads = [];

beforeEach(() => {
  const kept = new Map();
  vi.stubGlobal("localStorage", { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("navigator", { getGamepads: () => pads, hid: { getDevices: async () => [] } });
});
afterEach(() => vi.unstubAllGlobals());

/** The straight oval as track version 3 with these feature bits (SRF1, the header alone). */
function oval(features) {
  const v2 = new Uint8Array(straightOval()), v3 = new Uint8Array(v2.length + 16), d = new DataView(v3.buffer);
  v3.set(v2);
  d.setUint16(4, 3, true);
  d.setUint32(v2.length, 0x31465253, true); d.setUint32(v2.length + 4, 8, true);
  d.setUint32(v2.length + 8, 1, true); d.setUint32(v2.length + 12, features, true);
  return v3;
}

const heading = s => { const [x, y, z, w] = s.quat; return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)); };

/** Runs up to `from` km/h, lets `wheel` (-1: none) down to `bar` on the way, then holds the brake to 20 km/h
 *  with no hand on the steering. Wheels: 0 front right, 1 front left, 2 rear right, 3 rear left. */
async function stop(device, level, wheel, bar, from, features = 13) {
  pads = device === "pad" ? [pad] : [];
  const sim = await Sim.instantiate(kernel), input = new Input();
  sim.loadTrack(oval(features), 0);
  input.attachSim(sim);
  input.setLevel(level, { device });
  const press = (gas, brake) => {
    if (device === "pad") { pad.timestamp++; pad.buttons[7] = { pressed: gas, value: +gas }; pad.buttons[6] = { pressed: brake, value: +brake }; }
    else input.keys = new Set(gas ? ["KeyW"] : brake ? ["KeyS"] : []);
  };
  const dt = 1 / TICK_RATE;
  let s = sim.state(), leaking = false;
  for (let i = 0; i < 80 * TICK_RATE && (s.speed * 3.6 < from || (wheel >= 0 && sim.tirePressure(wheel) > bar)); i++) {
    press(s.speed * 3.6 < from + 3, false);
    const q = quantize(input.sample(dt, s));
    sim.step(q.steer, q.throttle, q.brake, q.flags | (from >= 200 ? 16 : 0));
    s = sim.state();
    if (wheel < 0) continue;
    if (!leaking && s.speed * 3.6 > from - 45) { sim.tireLeak(wheel, .5); leaking = true; }
    if (leaking && sim.tirePressure(wheel) <= bar) sim.tireLeak(wheel, 0);
  }
  const entry = s.speed * 3.6, h0 = heading(s);
  let metres = 0, turned = 0, pedal = 0, ticks = 0;
  for (; ticks < 20 * TICK_RATE && s.speed * 3.6 > 20; ticks++) {
    press(false, true);
    const q = quantize(input.sample(dt, s));
    sim.step(q.steer, q.throttle, q.brake, q.flags);
    s = sim.state();
    metres += s.speed * dt;
    pedal += q.brake / 65535;
    const h = heading(s) - h0;
    turned = Math.max(turned, Math.abs(Math.atan2(Math.sin(h), Math.cos(h))));
  }
  return { entry, metres, degrees: turned * 180 / Math.PI, pedal: pedal / ticks, bar: wheel < 0 ? NaN : sim.tirePressure(wheel) };
}

describe("a low tyre and the axle's slip", () => {
  it("counts from a quarter below the reference pressure down to no pressure", () => {
    expect(lowTyre(1.72, 0)).toBe(0);
    expect(lowTyre(1.30, 1)).toBe(0);            // 0.756 of 1.72 bar
    expect(lowTyre(1.24, 2)).toBeCloseTo(0, 2);  // 0.75 of 1.65 bar
    expect(lowTyre(.86, 0)).toBeCloseTo(1 / 3, 2);
    expect(lowTyre(0, 3)).toBe(1);
    expect(lowTyre(NaN, 0)).toBe(0);
  });

  it("leaves two tyres alike as they are and follows the sounder of two unlike", () => {
    expect(soundAxleLock(.3, -.3, -.02, 0, 0)).toBe(.3);
    expect(soundAxleLock(.3, -.3, -.02, .8, .8)).toBe(.3);
    expect(soundAxleLock(.3, -.3, -.02, LOW_FROM, 0)).toBe(.3);
    expect(soundAxleLock(.3, -.3, -.02, LOW_FULL, 0)).toBeCloseTo(.02, 9);
    expect(soundAxleLock(.3, -.02, -.3, 0, 1)).toBeCloseTo(.02, 9);
    expect(soundAxleLock(.3, -.3, -.02, 0, 1)).toBeCloseTo(.3, 9); // the sound one is the one that slips
    const half = soundAxleLock(.3, -.3, -.02, .5 * (LOW_FROM + LOW_FULL), 0);
    expect(half).toBeCloseTo(.16, 9);
    expect(soundAxleLock(.3, -.3, .05, 1, 0)).toBe(0); // a driven wheel is not a locked one
  });
});

describe("stopping with the brake help and a flat tyre", () => {
  it("stops a pad's car with a flat front tyre about as a full pedal without help does", async () => {
    const sound = await stop("pad", "normal", -1, 0, 250);
    const flat = await stop("pad", "normal", 1, .02, 250);
    expect(sound.metres).toBeGreaterThan(68); expect(sound.metres).toBeLessThan(76);   // 71.8 m
    expect(flat.bar).toBeLessThan(.1);
    expect(flat.metres).toBeLessThan(100);  // 94.4 m; 216.6 m when the help followed the flat tyre
    expect(flat.pedal).toBeGreaterThan(.6); // 0.77; 0.26 before
    expect(flat.degrees).toBeLessThan(30);  // 21 degrees with no hand on the stick: the sound brake pulls
    const slow = await stop("pad", "normal", 1, .02, 100), bare = await stop("pad", "pro", 1, .02, 100);
    expect(bare.pedal).toBeGreaterThan(.99);
    // 24.8 m from 103 km/h with the help, 23.8 m with a full trigger and every wheel locked; 59.4 m before.
    expect(slow.metres).toBeLessThan(1.08 * bare.metres * (slow.entry / bare.entry) ** 2);
  });

  it("does the same for a keyboard", async () => {
    const flat = await stop("keyboard", "normal", 1, .02, 250);
    expect(flat.metres).toBeLessThan(102); // 95.6 m
    const slow = await stop("keyboard", "normal", 1, .02, 100);
    expect(slow.metres).toBeLessThan(28);  // 25.2 m; 54 m before
  });

  it("stops with a flat rear tyre", async () => {
    const flat = await stop("pad", "normal", 2, .02, 250);
    expect(flat.metres).toBeLessThan(120); // 112.8 m with no hand on the stick (88.7 m with the heading held); 121.6 m before
    expect(flat.degrees).toBeLessThan(32); // 24 degrees; 33 before
    const slow = await stop("pad", "normal", 2, .02, 100), bare = await stop("pad", "pro", 2, .02, 100);
    expect(slow.metres).toBeLessThan(1.02 * bare.metres * (slow.entry / bare.entry) ** 2); // 22.3 against 23.3 m
    expect(slow.degrees).toBeLessThan(bare.degrees); // 4 against 19 degrees
  });

  it("leaves a tyre alone that is only soft, and sound tyres as they were", async () => {
    const soft = await stop("pad", "normal", 1, 1.2, 250);
    expect(soft.metres).toBeLessThan(76);   // 73.6 m, as before
    const lower = await stop("pad", "normal", 1, 1.05, 250);
    expect(lower.metres).toBeLessThan(82);  // 79.6 m, as before: the help still follows this tyre
    const half = await stop("pad", "normal", 1, .8, 250);
    expect(half.metres).toBeLessThan(86);   // 82.9 m; 104.8 m before
  });
});

describe("the tyre bit without the car bit", () => {
  it("tells the pedal reference how strong the brakes are", async () => {
    const sim = await Sim.instantiate(kernel);
    sim.loadTrack(oval(9), 0);
    expect(sim.brakeFront()).toBeCloseTo(1.18 * 2250, 6);
    sim.loadTrack(oval(1), 0);
    expect(sim.brakeFront()).toBe(0);
    sim.loadTrack(new Uint8Array(straightOval()), 0);
    expect(sim.brakeFront()).toBe(0);
  });

  it("stops a pro keyboard without a locked front wheel", async () => {
    pads = [];
    const sim = await Sim.instantiate(kernel), input = new Input();
    sim.loadTrack(oval(9), 0);
    input.attachSim(sim);
    input.setLevel("pro", { device: "keyboard" });
    const dt = 1 / TICK_RATE;
    let s = sim.state(), metres = 0, locked = 0, ticks = 0;
    for (let i = 0; i < 60 * TICK_RATE && s.speed * 3.6 < 100; i++) {
      input.keys = new Set(["KeyW"]);
      const q = quantize(input.sample(dt, s));
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      s = sim.state();
    }
    expect(s.speed * 3.6).toBeGreaterThan(99);
    for (; ticks < 20 * TICK_RATE && s.speed * 3.6 > 20; ticks++) {
      input.keys = new Set(["KeyS"]);
      const q = quantize(input.sample(dt, s));
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      s = sim.state();
      metres += s.speed * dt;
      locked += Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio) < -.2;
    }
    expect(locked / ticks).toBeLessThan(.02); // 0; 81 % of the stop before
    expect(metres).toBeLessThan(22.5);        // 21.3 m; 23.5 m with the wheels locked
  });
});
