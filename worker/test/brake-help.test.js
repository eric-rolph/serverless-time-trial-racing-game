import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrakeHelp } from "../public/js/brake-help.js";
import { brakePedalAt } from "../public/js/car-data.js";
import { guideLap } from "../public/js/guide-lap.js";
import { Input, computeAxleLock, quantize } from "../public/js/input.js";
import { Sim, STATUS, TICK_RATE } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";

const file = path => { const b = readFileSync(new URL("../../assets/" + path, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const kernel = await WebAssembly.compile(file("practice/ar01.wasm"));
const circuit = name => parseTrack(file(`tracks/${name}/track.bin`));

beforeEach(() => {
  const kept = new Map();
  vi.stubGlobal("localStorage", { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("navigator", { getGamepads: () => [], hid: { getDevices: async () => [] } });
});
afterEach(() => vi.unstubAllGlobals());

/** Somebody who has never driven here: holds the gas key all the way round and steers
 *  towards the middle of the road, with keys that are down or up for 80 ms at least. */
async function gasOnly(name, wet, help) {
  const track = circuit(name), sim = await Sim.instantiate(kernel), input = new Input();
  input.setLevel("easy", { device: "keyboard" });
  if (!help) input.setKbAssist({ brakes: false });
  input.attachSim(sim);
  sim.loadTrack(track.bytes, wet);
  input.brakeHelp.load(track, wet);
  let s = sim.state(), status = 0, tick = 0, off = 0, braked = 0;
  for (; tick < 200 * TICK_RATE && !(status & STATUS.LAP_COMPLETE) && !off; tick++) {
    if (tick % 32 === 0) {
      const v = Math.max(6, s.speed), S = track.S, at = Math.floor(s.lapProgress * S) + Math.round((6 + .4 * v) / 2.5);
      const [ax, , az] = track.center[((at % S) + S) % S], dx = ax - s.pos[0], dz = az - s.pos[2], [x, y, z, w] = s.quat, h = Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y));
      const side = dx * Math.cos(h) - dz * Math.sin(h), want = 2 * side / (dx * dx + dz * dz) * v, turn = s.angVel[1];
      input.keys = new Set(["KeyW"]);
      if (want - turn > .05) input.keys.add("KeyA"); else if (want - turn < -.05) input.keys.add("KeyD");
    }
    const q = quantize(input.sample(1 / TICK_RATE, s));
    status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    s = sim.state();
    braked += q.brake > 0;
    off = status & (STATUS.OFF_TRACK | STATUS.LAP_INVALID) ? s.lapProgress : 0;
  }
  return { done: !!(status & STATUS.LAP_COMPLETE), off, seconds: tick / TICK_RATE, braked: braked / TICK_RATE };
}

describe("braking help", () => {
  it("brings somebody round who holds the gas and only steers", async () => {
    const alone = await gasOnly("gp", false, false);
    expect(alone.done).toBe(false);
    expect(alone.off).toBeLessThan(.2); // the first corner that needs the brake
    const helped = await gasOnly("gp", false, true);
    expect(helped).toMatchObject({ done: true, off: 0 });
    expect(helped.seconds).toBeLessThan(115);
    expect(helped.braked).toBeGreaterThan(5);
  });

  it("does the same in the rain", async () => {
    expect(await gasOnly("gp", true, true)).toMatchObject({ done: true, off: 0 });
  });

  it("belongs to Easy only and keeps switches that were saved earlier", () => {
    const input = new Input();
    expect(input.kbAssist.brakes).toBe(false); // Normal leaves braking to the driver
    for (const device of ["keyboard", "pad", "touch", "wheel"]) {
      for (const level of ["easy", "normal", "pro"]) {
        input.setLevel(level, { device });
        expect(input.aidsFor(device).brakes).toBe(level === "easy");
      }
    }
    localStorage.setItem("sttr-kb-assist", JSON.stringify({ enabled: true, traction: false }));
    localStorage.removeItem("sttr-assist-levels-v1");
    expect(new Input().kbAssist).toMatchObject({ traction: false, brakes: false });
  });

  it("leaves a driver alone who brakes in time, and a car that stands across the road", async () => {
    const track = circuit("gp"), help = new BrakeHelp();
    help.step({ speed: 80, lapProgress: .1, linVel: [0, 0, 80] }, 0);
    expect(help).toMatchObject({ brake: 0, gas: 1 }); // no circuit yet
    help.load(track);
    const speeds = [...help.speeds], slow = speeds.indexOf(Math.min(...speeds)), at = (i, v, back = 1) => {
      const t = track.tangent[i];
      return { speed: v, lapProgress: (i + .5) / track.S, linVel: [back * t[0] * v, 0, back * t[2] * v] };
    };
    const before = slow - 12;
    help.step(at(before, .7 * speeds[before]), 0);
    expect(help).toMatchObject({ brake: 0, took: false });
    help.step(at(before, 1.2 * speeds[before]), 0);
    expect(help.brake).toBeGreaterThan(.5);
    expect(help).toMatchObject({ gas: 0, active: true });
    help.step(at(before, 1.2 * speeds[before]), 1); // both on the brake: nothing to tell
    expect(help.active).toBe(false);
    help.step(at(before, 1.2 * speeds[before], -1), 0);
    expect(help).toMatchObject({ brake: 0, gas: 1 });

    // The guide lap brakes for itself: the help has next to nothing to add.
    const sim = await Sim.instantiate(kernel), log = await guideLap(sim, track, { background: true });
    expect(log.length).toBeGreaterThan(100);
    let asked = 0, ticks = 0;
    help.reset();
    const pedal = sim.step.bind(sim);
    sim.step = (steer, gas, brake, flags) => {
      const s = sim.state();
      help.step(s, brake / 65535);
      asked += help.brake > brake / 65535 + .1;
      ticks++;
      return pedal(steer, gas, brake, flags);
    };
    await guideLap(sim, track, { background: true });
    expect(asked / ticks).toBeLessThan(.03); // one fast corner before it knows the driver
  });
});

describe("anti-lock brakes in a corner", () => {
  it("lets go before the inner wheel stands still", async () => {
    // Outer wheel at 5 %, inner one locked: 450 kg and 90 kg on them
    expect(computeAxleLock(-.05, -1, 4500, 900)).toBeGreaterThan(.15);
    expect(computeAxleLock(-.05, -.12, 4500, 900)).toBeLessThan(.1);
    const sim = await Sim.instantiate(kernel), input = new Input(), track = circuit("gp");
    input.setLevel("normal", { device: "keyboard" });
    input.attachSim(sim);
    sim.loadTrack(track.bytes, false);
    let s = sim.state();
    const go = keys => {
      input.keys = new Set(keys);
      const q = quantize(input.sample(1 / TICK_RATE, s));
      sim.step(q.steer, q.throttle, q.brake, q.flags);
      s = sim.state();
    };
    while (s.speed < 33 && s.tick < 12 * TICK_RATE) go(s.tick < TICK_RATE ? ["KeyS"] : ["KeyW"]);
    let standing = 0;
    for (let i = 0; i < 1.2 * TICK_RATE && s.speed > 8; i++) {
      go(["KeyS", "KeyA"]);
      standing += Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio) < -.7;
    }
    expect(standing / TICK_RATE).toBeLessThan(.2);
  });
});

it("knows how much pedal the tyres take", () => {
  // With downforce the whole pedal, slowly about two-thirds on the progressive
  // load-cell curve with light-pedal compliance, less in the rain
  expect(brakePedalAt(70)).toBe(1);
  expect(brakePedalAt(12)).toBeLessThan(.72);
  for (const v of [10, 25, 40, 60]) expect(brakePedalAt(v, true)).toBeLessThan(brakePedalAt(v));
});
