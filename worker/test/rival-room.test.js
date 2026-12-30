import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { seeded } from "../public/js/rival-pace.js";

const bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const layout = buildWorldLayout(track);
const DT = 1 / 400;

function start(wet = false, course = track, seed = 21, skillMode = "club") {
  const world = course === track ? layout : buildWorldLayout(course);
  const race = new AIRaceManager(course, { pitLane: world.pitLane });
  const settings = { gridSize: 8, laps: 2, skillMode, placementMode: "choose", chosenSlot: 8, seed };
  race.setWet(wet);
  race.setWorldColliders(world.worldColliders);
  race.setupRace(buildLocalFallbackGrid({ ...settings, wet }), settings, { wet });
  race.goGreen();
  // Keep the player off the track while the seven rivals sort themselves out.
  const i = race.geom.S >> 1, [x, y, z] = course.center[i];
  const away = { pos: [x + race.geom.sideX[i] * 300, y, z + race.geom.sideZ[i] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  race.playerHintIdx = i;
  return { race, car: race.cars.at(-1), step: () => race.stepPhysics(DT, null, away, false, 0) };
}

describe("racing room on corner entry", () => {
  it("holds a wet braking lane when a third car blocks the return from an abandoned pass", () => {
    const seed = 7484;
    const random = vi.spyOn(Math, "random").mockImplementation(seeded(seed * 104729 + 11));
    try {
      const { race, step } = start(true, track, seed, "alien");
      const driver = code => race.cars.find(c => c.profile.code === code);
      const car = driver("LIN"), ahead = driver("FRA"), beside = driver("BEL");
      let abandoned = false, alongside = 0, space = Infinity, following = Infinity;
      for (let tick = 0; tick < 34 * 400; tick++) {
        const attacking = car.atkOn && car.atkIdx === ahead.idx && car.brakeZoneLocked;
        step();
        const gap = beside.totalDist - car.totalDist;
        if (attacking && !car.atkOn && gap > 0 && gap < ahead.totalDist - car.totalDist) abandoned = true;
        if (!abandoned || Math.abs(gap) >= 4.9) continue;
        alongside++;
        space = Math.min(space, car.lat - beside.lat);
        following = Math.min(following, ahead.totalDist - car.totalDist);
      }
      expect(alongside).toBeGreaterThan(300);
      expect(space).toBeGreaterThan(2.1);
      expect(following).toBeGreaterThan(4.9);
      expect(race.rivalContacts).toBe(0);
      expect(race.rivalBarrierHits).toBe(0);
    } finally {
      random.mockRestore();
    }
  });

  it("keeps a wet defender from repeatedly releasing the brake as the line steps past a reserved lane", () => {
    const seed = 24330;
    const random = vi.spyOn(Math, "random").mockImplementation(seeded(seed * 104729 + 11));
    try {
      const data = readFileSync(new URL("../../assets/tracks/week-902650/track.bin", import.meta.url));
      const { race, step } = start(true, parseTrack(Uint8Array.from(data).buffer), seed, "pro");
      const defender = race.cars[1];
      // Count abrupt changes and total variation so a train of smaller
      // brake pulses cannot pass simply by slipping below 6 m/s² per tick.
      let defending = 0, changes = 0, variation = 0;
      for (let tick = 0; tick < 150 * 400; tick++) {
        const before = defender.ax;
        step();
        if (defender.lap < 2 || defender.s < 1275) continue;
        if (defender.s > 1300) break;
        if (defender.late > 0 && defender.v > 10) defending++;
        const delta = Math.abs(defender.ax - before);
        variation += delta;
        if (delta >= 6) changes++;
      }
      expect(defender.s).toBeGreaterThan(1300);
      expect(defending).toBeGreaterThan(300);
      expect(changes).toBeLessThan(3);
      expect(variation).toBeLessThan(60);
      expect(race.rivalContacts).toBe(0);
      expect(race.rivalBarrierHits).toBe(0);
    } finally {
      random.mockRestore();
    }
  });

  it.each([["club", 14], ["week-902651", 16]])("holds a wet following gap through the first bend on %s", (name, seconds) => {
    const seed = 22;
    const random = vi.spyOn(Math, "random").mockImplementation(seeded(seed * 104729 + 11));
    try {
      const data = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
      const { race, step } = start(true, parseTrack(Uint8Array.from(data).buffer), seed, "pro");
      const leader = race.cars[3], follower = race.cars[4];
      let nearby = 0, reversals = 0, last = -100, change = 0;
      for (let tick = 0; tick < seconds * 400; tick++) {
        const before = follower.ax;
        step();
        const gap = leader.totalDist - follower.totalDist;
        if (follower.v <= 10 || gap < 4.9 || gap > 5.6 || Math.abs(leader.lat - follower.lat) > 2.2) continue;
        nearby++;
        const delta = follower.ax - before;
        if (Math.abs(delta) < 6) continue;
        if (tick - last < 40 && delta * change < 0) reversals++;
        last = tick;
        change = delta;
      }
      expect(nearby).toBeGreaterThan(100);
      expect(reversals).toBeLessThan(3);
      expect(race.rivalContacts).toBe(0);
    } finally {
      random.mockRestore();
    }
  });

  it("eases the speed cap between moving rivals while preserving immediate hazard and player limits", () => {
    const { race, car } = start(true);
    Object.assign(car, { s: 400, totalDist: 400, lat: 0, v: 17.3, vLat: 0 });
    const env = { idx: 0, maxLat: 5.5, turn: 1, kappa: 0.05, cornerNear: true, gapLat: 2.6, caution: 0.6, lap1: true };
    function cap(ds, id = 1, speed = 18, stuck = false, lateral = 1.9) {
      Object.assign(race._obsScratch, { speedCap: Infinity, evadeDs: Infinity, localYellow: false });
      race._see(car, env, id, 400 + ds, lateral, speed, 0, 0, stuck, 400 + ds);
      return race._obsScratch.speedCap;
    }
    expect(cap(5.19999)).toBe(16.5);
    expect(cap(5.20001)).toBeCloseTo(16.5, 3);
    const middle = 5.2375;
    expect(cap(middle)).toBeCloseTo(17.25);
    expect(cap(5.27499)).toBeCloseTo(18, 3);
    expect(cap(5.27501)).toBe(18);
    // The player's larger safety margin takes priority even before the close-follow threshold.
    const room = 6.4 + 2.2 * env.caution + 2.6 + 1.8;
    for (const ds of [5.1, middle]) expect(cap(ds, -1)).toBeCloseTo(18 - (room - ds) * 1.4);
    expect(cap(middle, -2, 0, true)).toBe(0);
    expect(cap(middle, 2, 4, true)).toBe(4);
    expect(cap(middle, 2, 18, true)).toBe(18);
    expect(race._obsScratch.localYellow).toBe(true);
    expect(cap(middle, 2, 12)).toBe(12);
    // A large speed deficit and neutralized traffic keep the original rules.
    car.v = 31;
    expect(cap(middle)).toBe(18);
    expect(cap(5.1)).toBe(16.5);
    car.v = 17.3;
    race.vsc.active = true;
    expect(cap(middle)).toBe(18);
    race.vsc.active = false;
    race.sc.on = true;
    expect(cap(middle)).toBe(18);
    race.sc.on = false;
    env.cornerNear = false;
    expect(cap(middle)).toBe(18);
    env.cornerNear = true;
    expect(cap(middle, 2, 18, false, 3.5)).toBe(Infinity);
    expect(cap(middle, 2, 18, false, -1.9)).toBe(18);
    env.kappa *= -1;
    expect(cap(middle, 2, 18, false, -1.9)).toBeCloseTo(17.25);
    race.setWet(false);
    expect(cap(middle, 2, 18, false, -1.9)).toBe(18);
  });

  it("keeps the rear lane clear without switching wet braking on and off at its edge", () => {
    const { race, car } = start(true);
    Object.assign(car, { s: 400, totalDist: 400, lat: 0, v: 30, vLat: 0, spare: 0.25, nerve: 0.6 });
    const env = { idx: 0, maxLat: 5.5, turn: 1, kappa: 0.02, cornerNear: true, gapLat: 2.6, caution: 0.6, lap1: false };
    const initial = { ...race._obsScratch };
    function defend(gap, id = 1, side = 1, alongside = false) {
      const obs = Object.assign(race._obsScratch, initial);
      if (alongside) race._see(car, env, 2, 400, -3 * side, 30, 0, 0, false, 400);
      race._see(car, env, id, 400 - gap, 2 * side, 30, 0, 0, false, 400 - gap);
      race._attack(car, env, false, DT);
      return { late: car.late, blocked: side > 0 ? obs.sideBlockedL : obs.sideBlockedR };
    }
    const full = defend(4).late;
    expect(full).toBeGreaterThan(0);
    expect(defend(6.7003)).toEqual({ late: 0, blocked: false });
    for (const side of [-1, 1]) {
      const edge = defend(6.6998, 1, side);
      expect(edge.blocked).toBe(true);
      expect(edge.late).toBeCloseTo(full * 0.001, 7);
      expect(defend(6.6, 1, side).late).toBeCloseTo(full / 2, 7);
      expect(defend(6.49, 1, side).late).toBe(full);
      expect(defend(6.6998, 1, side, true).late).toBe(full);
    }
    expect(defend(6.6998, -1)).toEqual(defend(6.4, -1));
    expect(defend(6.6998, -1).late).toBeGreaterThan(0);
    race.setWet(false);
    expect(defend(6.6998)).toEqual(defend(4));
  });

  it.each([false, true])("brakes alongside a rival without repeatedly stabbing the brake (wet %s)", (wet) => {
    const { race, car, step } = start(wet);
    let alongside = 0, braking = 0, reversals = 0, lastTick = -100, lastChange = 0;
    for (let tick = 0; tick < 18 * 400; tick++) {
      const prev = car.ax;
      step();
      if (car.s < 450 || car.s > 545) continue;
      if (car.braking > 0.1) braking++;
      if (race.cars.some(o => o !== car && Math.abs(o.totalDist - car.totalDist) < 4.9 && Math.abs(o.lat - car.lat) > 1.9)) alongside++;
      // An abrupt change of at least 6 m/s² reversed within a tenth of a second.
      const change = car.ax - prev;
      if (Math.abs(change) < 6) continue;
      if (tick - lastTick < 40 && change * lastChange < 0) reversals++;
      lastChange = change;
      lastTick = tick;
    }
    expect(car.s).toBeGreaterThan(520);
    expect(alongside).toBeGreaterThan(400);
    expect(braking).toBeGreaterThan(800);
    expect(race.rivalContacts).toBe(0);
    expect(reversals).toBe(0);
  });

  it("releases the lift promptly in clear air and drops it immediately during a spin", () => {
    const { car, step } = start();
    for (let i = 0; i < 800; i++) step();
    car.cornerYieldAx = -6;
    step();
    expect(car.cornerYieldAx).toBeGreaterThan(-6);
    expect(car.cornerYieldAx).toBeLessThan(0);
    for (let i = 0; i < 40; i++) step();
    expect(car.cornerYieldAx).toBe(Infinity);
    car.cornerYieldAx = -6;
    car.laneBrakeLimited = true;
    car.spinTimer = 0.5;
    step();
    expect(car.cornerYieldAx).toBe(Infinity);
    expect(car.laneBrakeLimited).toBe(false);
  });

  it.each([false, true])("drops earlier corner limits when the player pulls alongside (wet %s)", wet => {
    const { race, car, step } = start(wet);
    for (let i = 0; i < 800; i++) step();
    const { sideX, sideZ } = race.geom, i = race.idxAt(car.s);
    const [x, y, z] = car.pos, across = car.lat < 0 ? 3 : -3;
    race.playerHintIdx = i;
    car.cornerYieldAx = -6;
    car.laneBrakeLimited = true;
    race.stepPhysics(DT, null, {
      pos: [x + sideX[i] * across, y + 0.45, z + sideZ[i] * across],
      linVel: [...car.vel],
      quat: [0, Math.sin(car.yaw / 2), 0, Math.cos(car.yaw / 2)],
    }, false, 0);
    expect(race._ghostPlayer).toBe(false);
    expect(car.cornerYieldAx).toBe(Infinity);
    expect(car.laneBrakeLimited).toBe(false);
  });

  it("keeps the player's right of way and urgent following limits immediate", () => {
    const { race, car } = start();
    Object.assign(car, { s: 400, totalDist: 400, lat: 0, v: 30, vLat: 0, brake: 0, late: 0 });
    const env = { idx: 0, maxLat: 5.5, turn: 1, cornerNear: true, gapLat: 2.6, caution: 0.6, lap1: true };
    const obs = race._obsScratch;
    race._see(car, env, 1, 404, 3.3, 27, 0, 0, false, 404);
    expect(obs.speedCap).toBe(Infinity);
    expect(obs.cornerCap).toBeCloseTo(27 * 0.955);
    race._see(car, env, -1, 404, -3.3, 26, 0, 0, false, 404);
    expect(obs.speedCap).toBeCloseTo(26 * 0.97 - 0.6);
    race._see(car, env, 2, 404, 0, 23, 0, 0, false, 404);
    expect(obs.speedCap).toBe(21.5);
    race._see(car, env, -2, 410, 0, 0, 0, 0, true, 410);
    expect(obs.speedCap).toBe(0);
  });
});
