import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flatOval } from "../../tools/car_table.mjs";
import { straightOval } from "../../tools/straight-oval.mjs";
import { launch } from "../../tools/handling-check.mjs";
import { brakeTarget, brakeReference, brakePedalForTorque, QueuedKeyBrake } from "../public/js/brake-reference.js";
import { brakePedalAt } from "../public/js/car-data.js";
import { STOCK } from "../public/js/car-setup.js";
import { Input, quantize, quantizeOnline } from "../public/js/input.js";
import { ABS, TC, OnlinePedals } from "../public/js/online-pedals.js";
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
  it("inverts the measured line pressure across both halves of pedal travel", async () => {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(oval, false);
    let last = -1;
    for (let n = 0; n <= 256; n++) {
      const b = n / 256, target = brakeTarget(b);
      expect(target).toBeGreaterThan(last);
      expect(brakePedalForTorque(target)).toBeCloseTo(b, 10);
      if (b >= .5) expect(target).toBe(b * (.68 + .32 * b));
      if (n % 16 === 0) {
        const cmd = Math.round(b * 65535);
        for (let step = 0; step < 100; step++) sim.step(0, 0, cmd, 0);
        expect(sim.brakePressure()).toBeCloseTo(brakeTarget(cmd / 65535), 5);
      }
      last = target;
    }
    expect(brakeTarget(.25)).toBeCloseTo(.184625, 8);
  });

  it("tracks axle load, wet speed loss and front torque without chasing the inside wheel", () => {
    const source = loads(3500, 3500), nominal = brakeReference(30, false, 0, source);
    expect(nominal).toBeCloseTo(brakePedalForTorque(.33 * 1.30 * 3500 / 2250), 8);
    expect(brakeReference(30, false, 0, loads(1500, 5500))).toBe(nominal);
    expect(brakeReference(30, false, 0, loads(2200, 2200))).toBeLessThan(nominal);
    expect(brakeReference(30, true, 0, source)).toBeLessThan(nominal);
    expect(brakeReference(55, true, 0, source)).toBeLessThan(brakeReference(30, true, 0, source));
    expect(brakeReference(70, false, -4, loads(9000, 9000))).toBe(1);
    for (let bias = -4; bias <= 4; ++bias) {
      expect(brakeTarget(brakeReference(30, false, bias, source)) * (2250 + 38.8 * bias)).toBeCloseTo(brakeTarget(nominal) * 2250, 8);
    }
    for (const absent of [null, {}, loads(0, 0), loads(null, 80), loads(20, NaN), loads(-1, 50)]) {
      expect(brakeReference(30, true, 0, absent)).toBe(brakePedalAt(30, true));
    }
  });

  it("knows the tyre of track version 3: 1.33 times the friction on a dry road, its own load law, nothing more when wet", () => {
    const tyre = (right, left, features = 13) => ({ ...loads(right, left), features: () => features });
    expect(brakeReference(30, false, 0, tyre(1500, 1500))).toBeCloseTo(brakePedalForTorque(.33 * 1.30 * 1.33 * (1 - .183 * (1500 / 3500 - 1)) * 1500 / 2250), 8);
    expect(brakeReference(30, false, 0, tyre(1500, 1500))).toBeGreaterThan(brakeReference(30, false, 0, loads(1500, 1500)));
    // At the reference load the load law is 1 on both tyres, and the wet road holds both alike.
    expect(brakeReference(30, true, 0, tyre(3500, 3500))).toBe(brakeReference(30, true, 0, loads(3500, 3500)));
    // The car bit alone, or the controls, change nothing.
    expect(brakeReference(30, false, 0, tyre(1500, 1500, 7))).toBe(brakeReference(30, false, 0, loads(1500, 1500)));
    // The load law reaches further down: 0.60 from 11,150 N on, not 0.70.
    expect(brakeReference(80, false, 0, tyre(12000, 12000), 9000)).toBeCloseTo(brakePedalForTorque(.33 * 1.30 * 1.33 * .60 * 12000 / 9000), 8);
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

function onlineInput(sim, baseline, level = "pro", setup = STOCK) {
  const input = new Input();
  input.attachSim(sim);
  input.setLevel(level, { device: "keyboard" });
  input.setCarSetup(setup);
  input.setOnlineDriving(true);
  // Keep the complete speed table and both pedal ramps for the control run.
  if (baseline) input.queuedBrake.limit = () => 1;
  return input;
}

describe("queued Pro key presses", () => {
  // Sample several commands from the same state, then settle at the chosen
  // queue depth. Supply exactly the same telemetry to both controllers here.
  function trace(baseline, { level, setup, wet = false, key, lead = 120, speed = 55, slip = 0, tap = 24, auto } = {}) {
    const input = onlineInput({ wet }, baseline, level, setup);
    if (auto) input.setGearMode(true);
    const wheels = Array.from({ length: 4 }, () => ({ slipRatio: slip, slipAngle: 0 }));
    const result = [];
    input.beginFrame();
    for (let i = 0; i < 56; ++i) {
      const k = i - 24;
      if (k === 0) {
        input.keys.add("KeyS");
        if (key) input.keys.add(key);
      }
      if (k === 12) input.keys.add("KeyA");
      if (k === tap) input.keys.delete("KeyS");
      const state = { tick: Math.max(0, i * 10 - lead), speed: speed - Math.max(0, k) * .65, wheels };
      const raw = input.sampleOnline(.025, state, 25 * i, true);
      if (k >= 0) result.push(quantizeOnline(raw));
    }
    input.endFrame();
    return result;
  }

  it.each([
    [60, 200 / 3.6], [79, 60], [80, 50], [120, 55],
  ])("only backs off sustained key pressure without slip feedback at %i ticks and %f m/s", (lead, speed) => {
    const options = { lead, speed };
    const old = trace(true, options), q = trace(false, options);
    expect(q).toEqual(trace(false, { ...options, slip: -.99 }));
    const unchanged = lead < 80 ? 20 : 3;
    expect(q.slice(0, unchanged)).toEqual(old.slice(0, unchanged));
    expect(q.some((c, i) => c.brake < old[i].brake)).toBe(true);
    for (let i = 0; i < q.length; i++) {
      expect(q[i]).toEqual({ ...old[i], brake: q[i].brake });
      expect(q[i].flags & (ABS | TC)).toBe(0);
      expect(q[i].brake).toBeLessThanOrEqual(old[i].brake);
      if (i >= 24) expect(q[i].brake).toBeLessThanOrEqual(q[i - 1].brake);
    }
    expect(q.at(-1).brake).toBe(0);
  });

  it("leaves shorter queues, taps, fine control, handbrake and other setups alone", () => {
    for (const options of [
      { lead: 0 }, { lead: 10 }, { lead: 59, speed: 70 }, { lead: 79 },
      { lead: 60, speed: 199.99 / 3.6 }, { lead: 80, speed: 179.99 / 3.6 },
      { tap: 3 }, { lead: 60, speed: 60, tap: 3 }, { speed: 49 },
      { key: "ShiftLeft" }, { key: "Space" }, { wet: true }, { auto: true },
      { level: "normal" }, { level: "easy" }, { setup: { ...STOCK, bias: 4 } },
      { setup: { ...STOCK, bias: -4 } }, { setup: { ...STOCK, wing: 1 } },
    ]) expect(trace(false, options)).toEqual(trace(true, options));
  });

  it("cancels a medium queue on acceleration or early drain and resets on release", () => {
    const q = new QueuedKeyBrake();
    for (let i = 0; i < 6; i++) q.limit(.025, { tick: 0, speed: 60 }, false);
    const sample = (speed, lead = 60, pressed = true) =>
      q.limit(.025, { tick: q.next - lead, speed }, pressed);

    // Press with six groups pending. The first correction could be command 21.
    for (const cancel of ["acceleration", "drain", "none"]) {
      expect(sample(58)).toBe(1);
      expect(sample(cancel === "acceleration" ? 59 : 58)).toBe(1);
      for (let i = 2; i < 20; i++) expect(sample(54)).toBe(1);
      if (cancel === "none") {
        expect(sample(52.1)).toBe(1);
        expect(sample(52)).toBeLessThan(.98 * brakePedalAt(52));
        expect(sample(45, 0)).toBeCloseTo(.98 * brakePedalAt(45));
      } else {
        expect(sample(52, cancel === "drain" ? 59 : 60)).toBe(1);
        expect(sample(51)).toBe(1);
      }
      expect(sample(45, cancel === "none" ? 0 : 60, false)).toBe(1);
    }
  });

  it("leaves a calibrated physical pedal in charge even with a brake key held", () => {
    const pedal = { id: "pedal", index: 0, connected: true, axes: [.87], buttons: [] };
    vi.stubGlobal("navigator", { getGamepads: () => [pedal] });
    const input = onlineInput({ wet: false });
    input.setLevel("pro", { device: "wheel" });
    input.cal = { brake: { id: pedal.id, axis: 0, rest: 0, ext: 1 } };
    input.beginFrame();
    for (let i = 0; i < 40; i++) {
      if (i === 12) input.keys.add("KeyS");
      const state = { speed: i < 18 ? 55 : 30, tick: Math.max(0, i * 10 - 120) };
      const raw = input.sampleOnline(.025, state, Infinity, true);
      expect(raw.source).toBe("analog");
      expect(quantizeOnline(raw).brake).toBe(Math.round(.87 * 65535));
    }
    input.endFrame();
  });

  it("clears pressure on blur, keeps the deadline and forgets old lead on rematch", () => {
    const input = onlineInput({ wet: false });
    input.beginFrame();
    for (let i = 0; i < 25; i++) {
      if (i === 12) input.keys.add("KeyS");
      input.sampleOnline(.025, { tick: Math.max(0, i * 10 - 120), speed: 52 }, Infinity, true);
    }
    input.releaseControls();
    expect(input.sampleOnline(.025, { tick: 130, speed: 52 }, Infinity, true).brake).toBe(0);
    expect(input.queuedBrake.next).toBe(260);
    input.setOnlineDriving(false);
    input.setOnlineDriving(true);
    expect(input.sampleOnline(.025, { tick: 0, speed: 0 }, Infinity, true).brake).toBe(0);
    expect(input.queuedBrake.next).toBe(10);
    input.endFrame();
  });
});

// Stream timed 40 Hz inputs through the production online pedal interpreter.
// The car is stepped 400 times a second, even during bursts of input collection.
async function queuedStop(track, kmh, lag, gas, turn, baseline, release = 18) {
  const sim = await Sim.instantiate(module);
  let { s } = launch(sim, track, false, kmh);
  const input = onlineInput(sim, baseline), pedals = new OnlinePedals();
  const commands = [], applied = {}, start = 28;
  let distance = 0, locked = 0, yaw = 0, status = 0, ticks = 0, entry, off;
  while (turn ? ticks < 10 * (start + release + 30) : s.speed * 3.6 > 10) {
    if (ticks > 12 * HZ) throw Error("Car did not stop");
    const lead = lag === "varying" ? (ticks < 410 ? 120 : ticks < 600 ? 200 : 93) : lag;
    const due = ticks + lead;
    if (commands.length * 10 <= due) {
      input.beginFrame();
      while (commands.length * 10 <= due) {
        const k = commands.length - start;
        input.keys.clear();
        if (k < 0 && gas) input.keys.add("KeyW");
        if (k >= 0 && (!turn || k < release)) input.keys.add("KeyS");
        if (turn && k >= release - 6 && k < release + 8) input.keys.add(turn > 0 ? "KeyA" : "KeyD");
        const raw = input.sampleOnline(.025, s, commands.length * 25, commands.length * 10 + 10 > due);
        const c = quantizeOnline(raw);
        if (turn && k >= release && !c.brake) off ??= 25 * (k - release);
        commands.push(c);
      }
      input.endFrame();
    }
    const q = commands[Math.floor(ticks / 10)];
    if (ticks === 10 * start) entry = sim.stateHash();
    pedals.apply(sim, s, q, applied);
    const [x, , z] = s.pos;
    status |= sim.step(q.steer, applied.throttle, applied.brake, applied.flags);
    s = sim.state();
    if (ticks >= 10 * start) {
      distance += Math.hypot(s.pos[0] - x, s.pos[2] - z);
      if (s.wheels.some(w => w.slipRatio <= -.99)) locked++;
      yaw += turn * s.angVel[1] / HZ;
    }
    ticks++;
  }
  expect(status).toBe(STATUS.RUNNING);
  expect(commands.every(q => !q.flags)).toBe(true);
  const final = sim.stateHash();
  launch(sim, track, false, kmh);
  for (let i = 0; i < ticks; i++) {
    const q = commands[Math.floor(i / 10)];
    sim.step(q.steer, q.throttle, q.brake, q.flags);
  }
  expect(sim.stateHash()).toBe(final);
  return { entry, distance, locked, off, yaw, commands };
}

it.each([
  ["oval", 210, 60, false], ["oval", 210, 70, false], ["gp", 216, 79, false],
  ["oval", 210, 80, false], ["oval", 250, 200, true],
  ["gp", 193, 112, false], ["rot-916936", 207, "varying", true],
  ["rot-916937", 182, 91, true],
])("reduces dry stop distance and lock time on %s from a %i km/h launch at %s ticks of lead", async (name, kmh, lag, gas) => {
  const track = name === "oval" ? oval : asset("tracks/" + name + "/track.bin");
  const old = await queuedStop(track, kmh, lag, gas, 0, true);
  const current = await queuedStop(track, kmh, lag, gas, 0, false);
  expect(current.entry).toBe(old.entry);
  expect(current.distance).toBeLessThan(old.distance - 2);
  expect(current.locked).toBe(0);
  expect(old.locked).toBeGreaterThan(0);
});

it("preserves a throttle-to-brake stop when the queued car is still gaining speed", async () => {
  const old = await queuedStop(oval, 243, 75, true, 0, true);
  const current = await queuedStop(oval, 243, 75, true, 0, false);
  expect(current).toEqual(old);
});

it.each([
  [-1, 210, 60, 29], [1, 210, 60, 29], [-1, 200, "varying", 18], [1, 200, "varying", 18],
])("keeps steering and releases to coast while trailing into turn %i from %i km/h at lead %s", async (dir, kmh, lag, release) => {
  const old = await queuedStop(oval, kmh, lag, false, dir, true, release);
  const current = await queuedStop(oval, kmh, lag, false, dir, false, release);
  expect(current.entry).toBe(old.entry);
  expect(current.commands.some((q, i) => q.brake < old.commands[i].brake)).toBe(true);
  expect(current.commands.some(q => dir * q.steer > 2500)).toBe(true);
  expect(current.yaw).toBeGreaterThan(.1);
  expect(current.off).toBeLessThanOrEqual(old.off);
  expect(current.off).toBeLessThanOrEqual(125);
  expect(current.locked).toBe(0);
  expect(current.commands.at(-1)).toEqual({ steer: 0, throttle: 0, brake: 0, flags: 0 });
});

// Track version 3 with the car bit (docs/DRIVING-NEXT.md §11): the brake
// split is the kernel's map, so the digital brake must ask the kernel what a
// front brake gives. With the fixed 2,250 N·m of the car table the key locked
// the front wheels for most of every dry stop.
describe("digital brake on a circuit with the car of track version 3", () => {
  const v2 = new Uint8Array(straightOval());
  const v3 = new Uint8Array(v2.length + 16);
  v3.set(v2);
  const view = new DataView(v3.buffer);
  view.setUint16(4, 3, true);
  view.setUint32(v2.length, 0x31465253, true); // SRF1
  view.setUint32(v2.length + 4, 8, true);
  view.setUint32(v2.length + 8, 1, true);
  view.setUint32(v2.length + 12, 5, true); // live controls and the car

  async function stop(track, level, from) {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(track, false);
    const input = new Input();
    input.attachSim(sim);
    input.setLevel(level);
    input.setLevel(level, { device: "keyboard" });
    let s = sim.state();
    for (let i = 0; i < 16000 && s.speed * 3.6 < from; i++) {
      input.keys = new Set(["KeyW"]);
      const q = quantize(input.sample(1 / HZ, s));
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      s = sim.state();
    }
    let metres = 0, front = 0, rear = 0, ticks = 0;
    for (; ticks < 4000 && s.speed * 3.6 > 20; ticks++) {
      input.keys = new Set(["KeyS"]);
      const q = quantize(input.sample(1 / HZ, s));
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      s = sim.state();
      metres += s.speed / HZ;
      front += Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio) < -.2;
      rear += Math.min(s.wheels[2].slipRatio, s.wheels[3].slipRatio) < -.2;
    }
    return { metres, front: front / ticks, rear: rear / ticks, mapped: sim.brakeFront() };
  }

  it("says what a front brake gives only where the map is in force", async () => {
    const old = await stop(v2, "pro", 70), car = await stop(v3, "pro", 70);
    expect(old.mapped).toBe(0);
    // 69 % of the two axles' 3,880 N·m near 40 km/h, against 2,250 in the car table.
    expect(car.mapped).toBeGreaterThan(2500);
    expect(car.mapped).toBeLessThan(2800);
  });

  // The key at this level leaves the gears to the driver: first gear ends near 108 km/h.
  it.each([70, 100])("holds S from %i km/h without locking a wheel, and stops no later than version 2", async from => {
    const old = await stop(v2, "pro", from), car = await stop(v3, "pro", from), best = await stop(v3, "normal", from);
    expect(old.front).toBe(0);
    expect(car.front).toBe(0);
    expect(car.rear).toBe(0);
    expect(car.metres).toBeLessThan(old.metres);
    // The key has no feedback; the same key with ABS is the best this car does.
    expect(best.front + best.rear).toBe(0);
    expect(car.metres).toBeLessThan(1.35 * best.metres);
    expect(car.metres).toBeGreaterThan(best.metres);
  });

  // The tyre of track version 3 (bit 3) beside the car: the pedal reference
  // knows how wet the session is as a share. The second check of package 3
  // found a damp road (0.15) stopping longer than a soaked one, because any
  // water was taken for standing water.
  describe("with the tyre of track version 3", () => {
    const tyre3 = new Uint8Array(v3);
    new DataView(tyre3.buffer).setUint32(v2.length + 12, 13, true); // live controls, the car, the tyre
    async function wetStop(wetness, from) {
      const sim = await Sim.instantiate(module);
      sim.loadTrack(tyre3, wetness);
      const input = new Input();
      input.attachSim(sim);
      input.setLevel("pro");
      input.setLevel("pro", { device: "keyboard" });
      let s = sim.state();
      for (let i = 0; i < 16000 && s.speed * 3.6 < from; i++) {
        input.keys = new Set(["KeyW"]);
        const q = quantize(input.sample(1 / HZ, s));
        sim.step(q.steer, q.throttle, q.brake, q.flags);
        s = sim.state();
      }
      let metres = 0, locked = 0, ticks = 0;
      for (; ticks < 6000 && s.speed * 3.6 > 20; ticks++) {
        input.keys = new Set(["KeyS"]);
        const q = quantize(input.sample(1 / HZ, s));
        sim.step(q.steer, q.throttle, q.brake, q.flags);
        s = sim.state();
        metres += s.speed / HZ;
        locked += Math.min(...s.wheels.map(w => w.slipRatio)) < -.2;
      }
      return { metres, locked: locked / ticks, wetness: sim.wetness };
    }

    it("blends the surface from dry to soaked with the wetness of the session", () => {
      const at = (share, wet = share > 0) => brakeReference(30, wet, 0, { ...loads(3500, 3500), features: () => 13, wetness: share });
      const soaked = .73 - .12 * 900 / 3025;
      expect(at(0)).toBeCloseTo(brakePedalForTorque(.33 * 1.30 * 1.33 * 3500 / 2250), 8);
      expect(at(1)).toBeCloseTo(brakePedalForTorque(.33 * 1.30 * soaked * 3500 / 2250), 8);
      expect(at(.15)).toBeCloseTo(brakePedalForTorque(.33 * 1.30 * (1 + .33 * .85) * (1 - .15 * (1 - soaked)) * 3500 / 2250), 8);
      // Steadily less pedal as the road gets wetter, and never a step.
      let last = at(0);
      for (let k = 1; k <= 20; k++) {
        const now = at(k / 20);
        expect(now).toBeLessThan(last);
        expect(last - now).toBeLessThan(.05);
        last = now;
      }
      // A source that does not say how wet it is: wet means soaked, as before.
      expect(brakeReference(30, true, 0, { ...loads(3500, 3500), features: () => 13 })).toBe(at(1));
      // Without the tyre bit nothing changes, whatever the share.
      expect(brakeReference(30, true, 0, { ...loads(3500, 3500), wetness: .15 })).toBe(brakeReference(30, true, 0, loads(3500, 3500)));
    });

    it("stops a damp road shorter than a soaked one, with no wheel locked", async () => {
      const dry = await wetStop(false, 100), damp = await wetStop(.15, 100), soaked = await wetStop(true, 100);
      expect([dry.wetness, damp.wetness, soaked.wetness]).toEqual([0, .15, 1]);
      expect(dry.locked + damp.locked + soaked.locked).toBe(0);
      expect(damp.metres).toBeGreaterThan(dry.metres);
      expect(damp.metres).toBeLessThan(dry.metres + .45 * (soaked.metres - dry.metres));
    });
  });

  it("scales the queued key brake to the mapped front torque", () => {
    const state = { tick: 0, speed: 40 };
    const plain = new QueuedKeyBrake(), mapped = new QueuedKeyBrake();
    let a = 1, b = 1;
    for (let k = 0; k < 12; k++) {
      // Seven commands queued ahead, as online play holds them.
      const s = { tick: 10 * k - 70 < 0 ? 0 : 10 * k - 70, speed: state.speed };
      a = plain.limit(1 / 40, s, true);
      b = mapped.limit(1 / 40, s, true, 2650);
    }
    if (a < 1) {
      expect(b).toBeLessThan(a);
      expect(brakeTarget(b / .98) * 2650).toBeCloseTo(brakeTarget(a / .98) * 2250, 6);
    }
    expect(brakeReference(30, false, 0, null, 2650)).toBeLessThan(brakePedalAt(30, false));
    expect(brakeTarget(brakeReference(30, false, 0, null, 2650)) * 2650).toBeCloseTo(brakeTarget(brakePedalAt(30, false)) * 2250, 6);
  });
});
