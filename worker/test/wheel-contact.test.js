import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TestDriver, flatOval } from "../../tools/car_table.mjs";
import { WheelContact, ContactAudio, contactPulse } from "../public/js/wheel-contact.js";
import { FanatecFFB } from "../public/js/ffb.js";
import { TiresRoadSynth } from "../public/js/tires-road.js";

const order = [1, 0, 3, 2]; // FR FL RR RL in the sim, left first in audio
function rolling() {
  const c = new WheelContact();
  const state = { speed: 55, tick: 0, wheels: Array.from({ length: 4 }, () => ({ spin: 0 })) };
  const sim = { tireFlat: i => i === 1 ? .7 : 0, tireLoad: () => 2800, partFlags: () => 0 };
  const step = a => {
    state.wheels[1].spin = Math.atan2(Math.sin(a), Math.cos(a));
    state.tick++;
    c.sample(state, sim);
  };
  step(0);
  return { c, step, state, sim };
}

it("reads the stock road, kerb and grass surfaces per corner without changing the car", async () => {
  const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
  const car = await TestDriver.create(kernel);
  // Run straight across the first bend. Inside fronts and rears reach
  // the kerb at different ticks, with at least one still carrying load.
  car.sim.loadTrack(flatOval(120, 45, 6), false);
  const mask = [0, 0, 0, 0];
  let loaded = 0, mixed = 0;
  for (let k = 0; k < 3000; k++) {
    car.step(k >= 2450 ? 0.02 : 0, .55, 0);
    if (k < 2450) continue;
    const hash = car.sim.stateHash();
    let active = 0;
    for (let i = 0; i < 4; i++) {
      const surface = car.sim.tireSurface(i);
      mask[i] |= 1 << surface;
      if (surface === 1) {
        active++;
        if (car.sim.tireLoad(i) > 100) loaded++;
      }
    }
    expect(car.sim.stateHash()).toBe(hash);
    if (active > 0 && active < 4) mixed++;
    if (mask.every(m => m === 7)) break;
  }
  expect(mask).toEqual([7, 7, 7, 7]);
  expect(loaded).toBeGreaterThan(0);
  expect(mixed).toBeGreaterThan(0);
});

describe("observed tire wear", () => {
  it.each([0, 1])("matches a real lock, coast and tire change, wear rate %i", async rate => {
    const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    const car = await TestDriver.create(kernel), other = await TestDriver.create(kernel);
    const contact = new WheelContact();
    for (const d of [car, other]) {
      d.sim.setWear(rate);
      expect(d.reach(55)).toBe(true);
    }
    let strongest = 0, worst = 0, locks = 0, mismatches = 0;
    for (let k = 0; k < 725; k++) {
      if (k === 720) for (const d of [car, other]) d.sim.pitRepair();
      const brake = k < 320 ? 1 : 0;
      const s = car.step(0, 0, brake);
      other.step(0, 0, brake);
      contact.sample(s, car.sim);
      if (car.sim.stateHash() !== other.sim.stateHash()) mismatches++;
      for (let i = 0; i < 4; i++) {
        strongest = Math.max(strongest, contact.flat[i]);
        worst = Math.max(worst, Math.abs(contact.flat[i] - car.sim.tireFlat(i)));
        if (s.wheels[i].slipRatio < -.98) locks++;
      }
    }
    expect(locks).toBeGreaterThan(20);
    expect(mismatches).toBe(0);
    expect(worst).toBeLessThan(1e-6);
    if (rate) expect(strongest).toBeGreaterThan(.02);
    else expect(strongest).toBe(0);
    expect([...contact.flat]).toEqual([0, 0, 0, 0]);
    expect([...contact.activeFlat]).toEqual([0, 0, 0, 0]);
  });

  it.each([-1, 1])("counts actual turns in direction %i, independent of chassis speed", dir => {
    const { c, state, step, sim } = rolling();
    const rim = new FanatecFFB({ collections: [] });
    let hits = 0, last = 0;
    function sample(a) {
      step(a);
      const before = rim._tactileImpulse;
      rim.sample(0, 1 / 400, { speedMps: state.speed, steer: 0, rawSteer: 0,
        flatSpotSev: c.flat, wheelContact: c });
      const nm = (rim._tactileImpulse - before) * 400;
      if (nm < -.4 && last >= -.4) hits++;
      last = nm;
      return nm;
    }
    for (let i = 1; i <= 403; i++) sample(dir * i * Math.PI * 2 / 50);
    expect([...c.turns]).toEqual([0, 8, 0, 0]);
    expect(hits).toBe(8);
    expect(sample(state.wheels[1].spin)).toBe(0);
    sim.tireLoad = () => 0;
    expect(sample(.4)).toBe(0);
    sim.tireLoad = () => 2400;
    sim.partFlags = () => 1 << 11;
    expect(sample(.5)).toBe(0);
    sim.partFlags = () => 0;
    state.tick += 20;
    expect(sample(.6)).toBe(0);
    expect(c.turns[1]).toBe(0);
    expect(c.flat[1]).toBeCloseTo(.7);
    expect(sample(.7)).not.toBe(0);
    state.speed = 0;
    sample(.8);
    expect(rim._tactileImpulse).toBe(0); // Standstill discards even earlier, unflushed samples.
    expect(c.activeFlat[1]).toBe(0);
    expect(c.flat[1]).toBeCloseTo(.7);
    c.reset();
    expect(c.flat[1]).toBe(0);
  });

  it("has no constant offset or second peak opposite the contact patch", () => {
    let sum = 0;
    for (let k = 0; k < 400; k++) sum += contactPulse(k * Math.PI / 200);
    expect(sum).toBeCloseTo(0, 8);
    expect(contactPulse(0)).toBe(1);
    expect(contactPulse(Math.PI)).toBeLessThan(0);
  });
});

function audioParams() {
  const map = new Map();
  for (const wheel of ["FL", "FR", "RL", "RR"]) for (const kind of ["strike", "flat"]) {
    map.set(kind + wheel, {
      events: [],
      setValueAtTime(v, t) { this.events.push([v, t]); },
      cancelScheduledValues(t) { this.events = this.events.filter(e => e[1] < t); },
    });
  }
  return map;
}

describe("corner audio scheduling", () => {
  it("preserves measured crossing times, cancels pending hits and rebases on remap", () => {
    const { c, step, sim } = rolling(), a = new ContactAudio(), p = audioParams();
    const strikes = p.get("strikeFL");
    a.update(p, c, order, 0);
    for (let i = 1; i <= 15; i++) step(i * Math.PI / 3);
    a.update(p, c, order, 1);
    expect(strikes.events.map(e => e[0])).toEqual([0, 1, 2]);
    expect(strikes.events[2][1] - strikes.events[1][1]).toBeCloseTo(6 / 400);
    expect(p.get("strikeFR").events).toEqual([[0, 0]]);
    a.update(p, c, order, 1.001);
    expect(strikes.events).toHaveLength(3);
    sim.tireFlat = () => 0;
    step(.2);
    a.update(p, c, order, 1.002);
    expect(strikes.events).toEqual([[0, 0], [0, 1.002]]);
    expect(p.get("flatFL").events.at(-1)[0]).toBe(0);
    a.update(p, c, null, 2);
    expect(p.get("strikeFR").events.at(-1)[0]).toBe(0);
  });

  it("keeps the unlock chirp without inventing wear and removes a serviced tire's thump", () => {
    const synth = new TiresRoadSynth(24000);
    const render = (n, p) => synth.render(...Array.from({ length: 4 }, () => new Float32Array(n)),
      { speed: [55], loadFL: [1], flatFL: [0], strikeFL: [0], ...p });
    render(12000, { lockFL: [1], slipFL: [2] });
    expect(synth.fl.flatSpot).toBe(0);
    let chirp = 0;
    for (let i = 0; i < 100; i++) {
      render(32, {});
      chirp = Math.max(chirp, synth.fl.unlockChirpEnv);
    }
    expect(chirp).toBeGreaterThan(.1);
    expect(synth.fl.flatThumpEnv).toBe(0);
    render(32, { flatFL: [.7], strikeFL: [1] });
    expect(synth.fl.flatThumpEnv).toBeGreaterThan(.1);
    expect(synth.fr.flatThumpEnv).toBe(0);
    render(32, { flatFL: [.7], strikeFL: [0] });
    expect(synth.fl.flatThumpEnv).toBe(0);
    render(32, { flatFL: [.7], strikeFL: [2] });
    expect(synth.fl.flatThumpEnv).toBeGreaterThan(.1);
    render(32, {});
    expect(synth.fl.flatSpot).toBe(0);
    expect(synth.fl.flatThumpEnv).toBe(0);
    expect(synth.fl.flatSpotF.ic1eq).toBe(0);
    expect(synth.fl.flatSpotF.ic2eq).toBe(0);
  });
});
