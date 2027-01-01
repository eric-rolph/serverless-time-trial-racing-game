import { describe, expect, it } from "vitest";
import { CockpitFeel } from "../public/js/cockpit-feel.js";
import { ReplayTape } from "../public/js/replay.js";

function frame(hz = 60) {
  return {
    dtSec: 1 / hz, speed: 32, rpm: 5500, gear: 3, headMotion: .65, brake: .55,
    wheels: Array.from({ length: 4 }, () => ({ compression: .045, slipAngle: 0, slipRatio: 0 })),
    tireLoads: [1600, 1600, 1600, 1600],
    subtickShock: { maxVel: 0, asymVel: 0, bumpstop: 0 },
  };
}

describe("wheel contact in cockpit and chase views", () => {
  it.each([30, 60, 120, 165, 240])("follows airborne travel silently, then reacts on landing at %i Hz", hz => {
    for (let i = 0; i < 4; i++) {
      const camera = new CockpitFeel(), steady = new CockpitFeel(), p = frame(hz), ref = frame(hz);
      camera.step(p);
      steady.step(ref);
      p.tireLoads[i] = 0;
      p.wheels[i].compression -= 1 / 60;
      expect(camera.step(p)).toEqual(steady.step(ref));
      expect(camera.kerbBuzzEnv).toBe(0);
      p.tireLoads[i] = 1600;
      p.wheels[i].compression = .045;
      camera.step(p);
      expect(camera.kerbBuzzEnv).toBeGreaterThan(.25);
      expect(camera.kerbBuzzSide).toBe(i % 2 ? 1 : -1);
    }
  });

  it.each(["load", "wheel", "contact", "detached"])("rejects false slip, lock and damage with %s evidence", mode => {
    for (let i = 0; i < 4; i++) {
      const camera = new CockpitFeel(), steady = new CockpitFeel(), p = frame(), ref = frame();
      p.steer = ref.steer = -.5;
      p.rackNm = ref.rackNm = 1;
      camera.step(p);
      steady.step(ref);
      p.rackNm = ref.rackNm = 0;
      const w = p.wheels[i];
      if (mode === "load") p.tireLoads[i] = 0;
      if (mode === "wheel") { p.tireLoads[i] = NaN; w.load = 0; }
      if (mode === "contact") w.contact = false;
      if (mode === "detached") p.partFlags = 1 << (10 + i);
      w.slipAngle = .56;
      w.slipRatio = -.99;
      w.compression = .026;
      p.wheelDamage = [0, 0, 0, 0];
      p.flatSpotSev = [0, 0, 0, 0];
      p.wheelDamage[i] = p.flatSpotSev[i] = .9;
      for (let k = 0; k < 6; k++) expect(camera.step(p)).toEqual(steady.step(ref));
    }
  });

  it("keeps each supported lock and the loaded rear's slip when its opposite wheel lifts", () => {
    for (let i = 0; i < 4; i++) {
      const camera = new CockpitFeel(), p = frame();
      const mate = i ^ 1;
      p.tireLoads[mate] = 0;
      p.wheels[mate].slipAngle = -.4;
      p.wheels[mate].slipRatio = -.9;
      p.wheels[i].slipAngle = .4;
      p.wheels[i].slipRatio = -.4;
      const out = camera.step(p);
      expect(out.rearSlipAvg).toBe(i >= 2 ? .2 : 0);
      expect(out.lockBuzzEnv).toBe(0);
      p.wet = true;
      expect(camera.step(p).lockBuzzEnv).toBe(1);
      p.wet = false;
      p.wheels[i].slipRatio = -.55;
      expect(camera.step(p).lockBuzzEnv).toBe(1);
      p.brake = 0;
      expect(camera.step(p).lockBuzzEnv).toBe(0);
      p.brake = .55;
      p.wheels[i].compression = .003;
      expect(camera.step(p).lockBuzzEnv).toBe(1);
      p.tireLoads = null; // legacy recording with only compression
      p.wheels[mate].contact = false;
      expect(camera.step(p).lockBuzzEnv).toBe(0);
    }
  });

  it("keeps a supported 400 Hz strike before lift, shifts and body impacts", () => {
    const camera = new CockpitFeel(), p = frame();
    camera.step(p);
    p.tireLoads.fill(0);
    p.subtickShock = { maxVel: 1.6, asymVel: -.8, bumpstop: .1 };
    camera.step(p);
    expect(camera.kerbBuzzEnv).toBeGreaterThan(.5);
    expect(camera.kerbBuzzSide).toBe(-1);
    p.subtickShock = 0;
    p.gear++;
    expect(camera.step(p).shiftFovKick).toBeGreaterThan(0);
    camera.reset();
    camera.step(p);
    camera.triggerImpact(-.2, .3, 1, .7);
    expect(Math.abs(camera.step(p).rackKick)).toBeGreaterThan(.001);
  });
});

it("knocks the driver's seat for kerbs, gears and a blow of the springs, not for springs that lie on their stops", () => {
  const camera = new CockpitFeel(), p = frame();
  camera.step(p);
  p.subtickShock = { maxVel: .1, asymVel: 0, bumpstop: .8 };
  camera.step(p);
  expect(camera.body.floor.size).toBeGreaterThan(.5);
  let blows = 0;
  for (let k = 0; k < 240; k++) { camera.step(p); if (k > 60 && camera.body.floor.age < .02) blows++; }
  expect(blows).toBe(0);
  p.subtickShock = { maxVel: 1.4, asymVel: 1.2, bumpstop: .8 }; // a bump, but no kerb under any wheel
  p.kerbs = [0, 0, 0, 0];
  camera.step(p);
  expect(camera.body.kerbs.side).toBe(0);
  p.kerbs = [0, 2, 0, 0];
  camera.step(p);
  expect(camera.body.kerbs.side).toBe(1);
  p.gear++;
  camera.step(p);
  expect(camera.body.gears.size).toBe(-1);
  p.gear = 0; // reverse is no gear change on the move
  camera.step(p);
  expect(camera.body.gears.size).toBe(-1);
});

it("knocks from the side whose wheels are on the kerb, as often at any number of pictures a second", () => {
  const counts = [];
  for (const hz of [30, 60, 144]) for (const left of [true, false]) {
    const camera = new CockpitFeel(), p = { ...frame(hz), speed: 45, subtickShock: 0, kerbs: [0, 0, 0, 0] }, knocks = [];
    let was = 9;
    for (let k = 0; k < 3 * hz; k++) {
      // Climb onto a kerb with teeth, over them for a second, and drop off again: the springs work both ways
      const t = k / hz - 1, on = t >= 0 && t < 1, high = on ? .015 + .006 * Math.sin(2 * Math.PI * 9 * t) : 0;
      for (let i = 0; i < 4; i++) { const here = (i % 2 === 1) === left; p.wheels[i].compression = .045 + (here ? high : 0); p.kerbs[i] = here && on ? 2 : 0; }
      camera.step(p);
      const now = camera.body.kerbs;
      if (now.age < was && now.size) knocks.push(now.side);
      was = now.age;
    }
    expect(knocks.every((side) => side === (left ? 1 : -1))).toBe(true);
    counts.push(knocks.length);
  }
  expect(Math.min(...counts)).toBeGreaterThan(6);
  expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
});

it("turns the view gently when the tail swings", () => {
  const camera = new CockpitFeel(), p = { ...frame(), speed: 35, latG: 1.8, gazeCurv: .012 }, turn = [];
  for (let k = 0; k < 360; k++) {
    const s = Math.sin(2 * Math.PI * .8 * k / 60);
    p.velSlip = -.25 * s; p.steer = -.4 * s;
    p.wheels[2].slipAngle = p.wheels[3].slipAngle = .25 * s;
    turn.push(camera.step(p).eyeYaw * 57.3);
  }
  const late = turn.slice(120);
  expect(Math.max(...late) - Math.min(...late)).toBeLessThan(1.2); // deg
  expect(Math.max(...late.slice(1).map((v, i) => Math.abs(v - late[i]) * 60))).toBeLessThan(3); // deg/s
});

it("keeps half of the look into a slow bend while the tail is out, and brings the rest back slowly", () => {
  const camera = new CockpitFeel(), p = { ...frame(), speed: 20.5, latG: 1.8, gazeCurv: .02 }, turn = [];
  for (let k = 0; k < 420; k++) {
    const out = Math.max(0, Math.sin(Math.PI * (k - 180) / 75)) * (k < 255); // out and caught within one and a quarter seconds
    p.velSlip = -.37 * out; p.wheels[2].slipAngle = p.wheels[3].slipAngle = .37 * out;
    turn.push(camera.step(p).eyeYaw * 57.3);
  }
  const held = turn[179], after = turn.slice(180);
  expect(held).toBeGreaterThan(1.5); // deg
  expect(Math.min(...after)).toBeGreaterThan(held * .4);
  expect(Math.max(...after)).toBeLessThan(held + .2);
  expect(Math.max(...after.slice(1).map((v, i) => Math.abs(v - after[i]) * 60))).toBeLessThan(3.01); // deg/s
});

it("lets the view go some of the way with a car that is thrown about, and never with one that only corners", () => {
  const camera = new CockpitFeel(), roll = a => ({ x: 0, y: 0, z: Math.sin(a / 2), w: Math.cos(a / 2) });
  const steady = at => camera.step({ ...frame(), quat: roll(at), horizonLock: 1 }).eyeSteady;
  let least = 1;
  for (let k = 0; k < 240; k++) least = Math.min(least, steady(.06 * Math.sin(2 * Math.PI * .65 * k / 60))); // a hard left-right: 14 degrees a second
  expect(least).toBe(1);
  for (let k = 0; k < 30; k++) least = Math.min(least, steady(k / 60 * 2)); // 115 degrees a second
  expect(least).toBeLessThan(.75);
  for (let k = 0; k < 240; k++) least = steady(1);
  expect(least).toBeGreaterThan(.99);
});

it("falls silent in the seat when the whole car goes light over a crest", () => {
  const camera = new CockpitFeel(), p = { ...frame(), speed: 75, dtSec: 1 / 60 };
  const hum = (load) => { p.tireLoads.fill(load); for (let k = 0; k < 60; k++) camera.step(p); return camera.body.hum.value; };
  const full = hum(7500);
  expect(full).toBeGreaterThan(.1);
  expect(hum(5200)).toBeLessThan(full * .7);
  expect(hum(3300)).toBeLessThan(full * .02);
});

it("matches recorded wheel loads and part flags to curr through seeks and a short last interval", () => {
  const ticks = new DataView(new ArrayBuffer(11 * 8)), tape = new ReplayTape(11, ticks);
  const state = new DataView(new ArrayBuffer(200)); // SimStateV1, capture three distinct wheel snapshots
  const car = {
    e: { memory: state, sim_state_ptr: () => 0 },
    gear: () => 3, rpm: () => 5500, tireTemp: () => 90, damage: () => 0, ffbTorque: () => 0,
    tireLoad: i => car.lift && i === 0 ? 0 : 1600,
    partFlags: () => car.lift ? 1 << 13 : 0, // RL detached even if a stale positive load remains
  };
  for (const tick of [4, 8, 11]) {
    car.lift = tick === 8;
    state.setUint32(0, tick, true);
    for (let i = 0; i < 4; i++) {
      const off = 56 + 32 * i, lifted = car.lift && (i === 0 || i === 3);
      state.setFloat32(off + 20, lifted ? .028 : .045, true);
      state.setFloat32(off + 24, lifted ? -.9 : 0, true);
      state.setFloat32(off + 28, lifted ? .6 : 0, true);
    }
    tape.capture(car, tick, 0);
  }
  const play = new ReplayTape(11, ticks, tape.data.slice(0), tape.world.saved);
  const camera = new CockpitFeel();
  function at(time) {
    play.seek(time);
    play.advance(0);
    return camera.step({ ...frame(), wheels: play.curr.wheels, ...play.currentWheelContacts() });
  }
  at(3);
  const lifted = at(4.1);
  expect(play.tireLoad(0)).toBe(1600); // nearest gauge still reads tick 4
  expect(play.currentWheelContacts().tireLoads[0]).toBe(0);
  expect(lifted.lockBuzzEnv).toBe(0);
  expect(lifted.rearSlipAvg).toBe(0);
  expect(camera.kerbBuzzEnv).toBe(0);
  at(8.1);
  expect(play.tireLoad(0)).toBe(0);
  expect(play.currentWheelContacts().partFlags).toBe(0);
  expect(camera.kerbBuzzEnv).toBeGreaterThan(.7);
  at(7);
  expect(play.currentWheelContacts().partFlags).toBe(1 << 13);
  expect(play.world.partFlagsAt(Infinity)).toBe(0);
  expect(play.currentWheelContacts().partFlags).toBe(1 << 13);
  at(3);
  expect(play.currentWheelContacts().partFlags).toBe(0);
  expect(new Uint8Array(play.data)).toEqual(new Uint8Array(tape.data));
});
