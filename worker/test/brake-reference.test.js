import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flatOval } from "../../tools/car_table.mjs";
import { launch } from "../../tools/handling-check.mjs";
import { brakeReference } from "../public/js/brake-reference.js";
import { brakePedalAt } from "../public/js/car-data.js";
import { STOCK } from "../public/js/car-setup.js";
import { Input, quantize, quantizeOnline } from "../public/js/input.js";
import { ABS, TC } from "../public/js/online-pedals.js";
import { Sim, STATUS, TICK_RATE as HZ } from "../public/js/sim.js";

const asset = path => new Uint8Array(readFileSync(new URL("../../assets/" + path, import.meta.url)));
const module = new WebAssembly.Module(asset("practice/ar01.wasm"));
const oval = flatOval();
const loads = (right, left) => ({ tireLoad: i => [right, left][i] });
beforeEach(() => {
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("navigator", { getGamepads: () => [] });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("straight-line brake reference", () => {
  it("tracks axle load, wet speed loss and front torque without chasing the inside wheel", () => {
    const source = loads(3500, 3500), nominal = brakeReference(30, false, 0, source);
    expect(nominal).toBeCloseTo(.33 * 1.30 * 3500 / 2250, 8);
    expect(brakeReference(30, false, 0, loads(1500, 5500))).toBe(nominal);
    expect(brakeReference(30, false, 0, loads(2200, 2200))).toBeLessThan(nominal);
    expect(brakeReference(30, true, 0, source)).toBeLessThan(nominal);
    expect(brakeReference(55, true, 0, source)).toBeLessThan(brakeReference(30, true, 0, source));
    expect(brakeReference(70, false, -4, loads(9000, 9000))).toBe(1);
    for (let bias = -4; bias <= 4; ++bias) {
      expect(brakeReference(30, false, bias, source) * (2250 + 38.8 * bias)).toBeCloseTo(nominal * 2250, 8);
    }
    for (const absent of [null, {}, loads(0, 0), loads(null, 80), loads(20, NaN), loads(-1, 50)]) {
      expect(brakeReference(30, true, 0, absent)).toBe(brakePedalAt(30, true));
    }
  });

  it.each(["keyboard", "buttons"])("uses the marker for %s, with no slip feedback on Pro", device => {
    const input = new Input(), source = loads(2600, 2800);
    input.attachSim(source);
    input.setCarSetup({ ...STOCK, bias: 4, gearing: -2 });
    expect(input.finalDrive).toBe(.96);
    input.setLevel("pro", { device: device === "buttons" ? "touch" : device });
    if (device === "buttons") input.touchKeys(null, false, true, false);
    else input.keys.add("KeyS");
    for (const slipRatio of [0, -.99]) {
      const state = { speed: 30, wheels: Array.from({ length: 4 }, () => ({ slipRatio, slipAngle: 0 })) };
      let raw;
      for (let k = 0; k < HZ / 2; ++k) raw = input.sample(1 / HZ, state);
      expect(raw.brake).toBeCloseTo(.98 * brakeReference(30, false, 4, source), 8);
      expect(input.kAbsEnv).toBe(1);
      expect(quantize(raw).flags).toBe(0);
    }
  });

  it("preserves the online speed table and the three levels' committed assist bits", () => {
    for (const level of ["easy", "normal", "pro"]) {
      const input = new Input();
      input.attachSim(loads(1000, 1100));
      input.setCarSetup(STOCK);
      input.setLevel(level, { device: "keyboard" });
      input.keys.add("KeyS");
      input.setOnlineDriving(true);
      input.beginFrame();
      let raw;
      for (let k = 0; k < 20; ++k) raw = input.sampleOnline(.025, { speed: 30 }, Infinity, true);
      const q = quantizeOnline(raw);
      expect(q.flags & (ABS | TC)).toBe(level === "pro" ? 0 : ABS | TC);
      expect(q.brake).toBe(level === "pro" ? Math.round(.98 * brakePedalAt(30) * 65535) : 65535);
      input.endFrame();
    }
  });
});

// Each case starts with the same scripted launch. Replay just the quantized
// commands from that same entry, without the controller or any reference.
async function drive(track, wet, kmh, bias, direction = 0) {
  const sim = await Sim.instantiate(module);
  let { s } = launch(sim, track, wet, kmh, bias);
  const entry = sim.stateHash(), commands = [], input = new Input();
  input.attachSim(sim);
  input.setCarSetup({ ...STOCK, bias });
  input.setLevel("pro", { device: "keyboard" });
  input.keys.add("KeyS");
  let distance = 0, yaw = 0, peakSlip = 0, status = 0, peakSteer = 0, released = null;
  while (direction ? commands.length < 1.15 * HZ : s.speed * 3.6 > 10) {
    const k = commands.length;
    if (k >= 12 * HZ) throw new Error("Did not stop");
    if (direction) {
      if (k === .25 * HZ) input.keys.add(direction > 0 ? "KeyA" : "KeyD");
      if (k === .4 * HZ) input.keys.delete("KeyS");
      if (k === .7 * HZ) input.keys.clear();
    }
    const q = quantize(input.sample(1 / HZ, s));
    commands.push(q);
    peakSteer = Math.max(peakSteer, direction * q.steer / 32767);
    if (k >= .4 * HZ && !q.brake) released ??= k / HZ - .4;
    const [x, , z] = s.pos;
    status |= sim.step(q.steer, q.throttle, q.brake, q.flags);
    s = sim.state();
    distance += Math.hypot(s.pos[0] - x, s.pos[2] - z);
    yaw += direction * s.angVel[1] / HZ;
    for (const w of s.wheels) peakSlip = Math.max(peakSlip, -w.slipRatio);
  }
  expect(status).toBe(STATUS.RUNNING);
  expect(peakSlip).toBeLessThan(direction ? .35 : .2);
  if (direction) {
    expect(peakSteer).toBeGreaterThan(.1);
    expect(yaw).toBeGreaterThan(.2);
    expect(released).not.toBeNull();
    expect(released).toBeLessThan(.13);
    expect(commands.at(-1)).toEqual({ steer: 0, brake: 0, throttle: 0, flags: 0 });
  }
  const final = sim.stateHash();
  launch(sim, track, wet, kmh, bias);
  expect(sim.stateHash()).toBe(entry);
  for (const q of commands) sim.step(q.steer, q.throttle, q.brake, q.flags);
  expect(sim.stateHash()).toBe(final);
  return { distance, yaw };
}

describe.each([false, true])("Pro digital brake on the packaged car, wet %s", wet => {
  it("releases pressure with falling load and still stops promptly across the full bias range", async () => {
    for (const bias of [-4, 0, 4]) {
      for (const [kmh, dryM, wetM] of [[70, 16, 21], [100, 28, 38], [200, 74, 106], [250, 101, 147]]) {
        const r = await drive(oval, wet, kmh, bias);
        expect(r.distance).toBeLessThan(wet ? wetM : dryM);
      }
    }
  });

  it.each(["gp", "week-902651", "club"])("brakes, turns both ways and coasts after release on %s", async name => {
    const track = asset("tracks/" + name + "/track.bin");
    expect((await drive(track, wet, 100, 0)).distance).toBeLessThan(wet ? 38 : 28);
    const left = await drive(track, wet, 100, 0, 1), right = await drive(track, wet, 100, 0, -1);
    expect(Math.abs(left.yaw - right.yaw)).toBeLessThan(.015);
  });
});
