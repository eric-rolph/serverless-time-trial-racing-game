import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const layout = buildWorldLayout(track);
const DT = 1 / 400;

function start(wet = false) {
  const race = new AIRaceManager(track, { pitLane: layout.pitLane });
  const settings = { gridSize: 8, laps: 2, skillMode: "club", placementMode: "choose", chosenSlot: 8, seed: 21 };
  race.setWet(wet);
  race.setWorldColliders(layout.worldColliders);
  race.setupRace(buildLocalFallbackGrid({ ...settings, wet }), settings, { wet });
  race.goGreen();
  // Keep the player off the track while the seven rivals sort themselves out.
  const i = race.geom.S >> 1, [x, y, z] = track.center[i];
  const away = { pos: [x + race.geom.sideX[i] * 300, y, z + race.geom.sideZ[i] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
  race.playerHintIdx = i;
  return { race, car: race.cars.at(-1), step: () => race.stepPhysics(DT, null, away, false, 0) };
}

describe("racing room on corner entry", () => {
  it.each([false, true])("brakes alongside a rival without repeatedly stabbing the brake (wet %s)", (wet) => {
    const { race, car, step } = start(wet);
    let alongside = 0, braking = 0, reversals = 0, lastTick = -100, lastChange = 0;
    for (let tick = 0; tick < 18 * 400; tick++) {
      const prev = car.ax;
      step();
      if (car.s < 450 || car.s > 545) continue;
      if (car.brake > 0.1) braking++;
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
    car.spinTimer = 0.5;
    step();
    expect(car.cornerYieldAx).toBe(Infinity);
  });

  it("drops an earlier corner yield when the player pulls alongside", () => {
    const { race, car, step } = start();
    for (let i = 0; i < 800; i++) step();
    const { sideX, sideZ } = race.geom, i = race.idxAt(car.s);
    const [x, y, z] = car.pos, across = car.lat < 0 ? 3 : -3;
    race.playerHintIdx = i;
    car.cornerYieldAx = -6;
    race.stepPhysics(DT, null, {
      pos: [x + sideX[i] * across, y + 0.45, z + sideZ[i] * across],
      linVel: [...car.vel],
      quat: [0, Math.sin(car.yaw / 2), 0, Math.cos(car.yaw / 2)],
    }, false, 0);
    expect(race._ghostPlayer).toBe(false);
    expect(car.cornerYieldAx).toBe(Infinity);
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
