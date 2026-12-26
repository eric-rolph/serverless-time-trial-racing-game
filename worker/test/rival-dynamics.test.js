import { describe, expect, it } from "vitest";
import { CAR, HYBRID, accelAt, brakingAt, lateralAt } from "../public/js/car-data.js";
import { boostShare } from "../public/js/rival-pace.js";
import { barrierIndex, carContact, driveRival, rivalGear, strikeRival } from "../public/js/rival-dynamics.js";

const dt = 1 / 400;
const straight = { tx: 0, tz: 1, sx: 1, sz: 0, kappa: 0 };
const car = (x = 0, z = 0, v = 42) => ({
  pos: [x, 0, z], vel: [0, 0, v], v, vLat: 0, lat: x, yaw: 0, yawRate: 0, crab: 0,
  steerRad: 0, dirtyAirLevel: 0, draftLevel: 0, energy: 1, recovered: 0, wingOpen: 0,
  damage: 0, gear: 1, brake: 0, throttle: 0,
});

describe("two-axle rivals", () => {
  it("uses the measured car at full drive and under braking", () => {
    for (const v of [35, 45, 55, 65]) {
      const a = car(0, 0, v), b = car(0, 0, v);
      driveRival(a, dt, false, straight, 100, 0, 1, 1, 0);
      driveRival(b, dt, false, straight, -100, 0, 1, 1, 0);
      expect(a.ax).toBeCloseTo(accelAt(v), 5);
      expect(b.ax).toBeCloseTo(-brakingAt(v), 5);
    }
    const c = car(0, 0, 95);
    rivalGear(c);
    expect(c.gear).toBe(CAR.gears.length);
    expect(c.rpm).toBeLessThanOrEqual(CAR.redlineRpm);
  });

  it("runs wide on a bend that needs more grip than is available", () => {
    const dry = car(), wet = car();
    const bend = { kappa: -0.022 };
    for (let k = 0; k < 200; k++) {
      driveRival(dry, dt, false, bend, 0, 0, 1, 1, 0);
      driveRival(wet, dt, true, bend, 0, 0, 1, 1, 0);
    }
    expect(dry.lat).toBeLessThan(-1);
    expect(wet.lat).toBeLessThan(dry.lat);
    expect(dry.yawRate).toBeGreaterThan(0);
    expect(dry.ay).toBeLessThanOrEqual(lateralAt(42));
    const free = car(0, 0, dry.v);
    const frameRate = -bend.kappa * dry.v / (1 + bend.kappa * dry.lat);
    const correction = dry.vLat * frameRate;
    driveRival(free, dt, false, straight, -100, 0, 1, 1, 0);
    driveRival(dry, dt, false, bend, -100, 0, 1, 1, 0);
    expect(dry.ax - correction).toBeGreaterThan(free.ax);
  });

  it("spends even routine deployment, respects the taper and cannot regenerate without bound", () => {
    expect(boostShare(HYBRID.minSpeed)).toBe(0);
    expect(boostShare(290 / 3.6)).toBeCloseTo(1);
    expect(boostShare(330 / 3.6)).toBeCloseTo(150 / 350);
    expect(boostShare(345 / 3.6)).toBe(0);
    const c = car(0, 0, 50);
    driveRival(c, dt, false, straight, 100, 0, 1, 1, 0.25);
    expect(c.energy).toBeLessThan(1);
    expect((1 - c.energy) * HYBRID.capacityJ).toBeLessThanOrEqual(0.25 * HYBRID.powerW * dt + 1e-6);
    c.energy = 0;
    driveRival(c, dt, false, straight, 100, 0, 1, 1, 1);
    expect(c.energy).toBe(0);
    driveRival(c, dt, false, straight, -25, 0, 1, 1, 1);
    const after = c.energy;
    expect(after).toBeGreaterThan(0);
    c.recovered = 8.5e6;
    driveRival(c, dt, false, straight, -25, 0, 1, 1, 0);
    expect(c.energy).toBe(after);
  });
});

describe("car contacts", () => {
  const kinetic = c => c.v ** 2 + c.vLat ** 2 + 1.55 * c.yawRate ** 2;
  it("transfers momentum at the point of impact, dissipates energy and turns both cars", () => {
    const a = car(0, 0, 50), b = car(1, 4.39, 40), h = {};
    const before = kinetic(a) + kinetic(b);
    expect(carContact(a, b, h)).toBe(true);
    expect(h.approach).toBeCloseTo(10);
    strikeRival(a, straight, h.jx, h.jz, h.dwA);
    strikeRival(b, straight, -h.jx, -h.jz, h.dwB);
    expect(a.v + b.v).toBeCloseTo(90);
    expect(a.vLat + b.vLat).toBeCloseTo(0);
    expect(kinetic(a) + kinetic(b)).toBeLessThan(before);
    expect(Math.abs(a.yawRate)).toBeGreaterThan(0.1);
    expect(Math.abs(b.yawRate)).toBeGreaterThan(0.1);
    expect(a.pos).toEqual([0, 0, 0]);
  });

  it("checks both headings, vertical separation, and rotating contact velocity", () => {
    const a = car(), b = car(0, 3.5), h = {};
    b.yaw = Math.PI / 2;
    expect(carContact(a, b, h)).toBe(false);
    b.yaw = 0; b.pos[1] = 4;
    expect(carContact(a, b, h)).toBe(false);
    b.pos = [1.899, 0, 2];
    expect(carContact(a, b, h)).toBe(false);
    a.yawRate = 2;
    expect(carContact(a, b, h)).toBe(true);
    expect(h.approach).toBeCloseTo(2);
  });

  it("finds a fixed barrier across a cell boundary and pushes the car away", () => {
    const walls = barrierIndex([{ kind: 1, pos: [16.5, 0.5, 1], half: [0.3, 0.5, 8], yaw: 0 }]);
    const a = car(15.3, 0), h = {};
    a.vel[0] = 3;
    expect(carContact(a, walls(a.pos)[0], h)).toBe(true);
    expect(h.jx).toBeLessThan(0);
    expect(h.dwB).toBeCloseTo(0);
    expect(walls([50, 0, 50])).toBeUndefined();
  });
});
