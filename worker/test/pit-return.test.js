import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { PitCrew } from "../public/js/pit-crew.js";
import { standingFrames, unfold } from "../public/js/pit-figures.js";

// Evaluate the weighted shoe vertices in world space. A requested foot
// position can be on the ground even when the leg cannot reach it.
const kit = unfold(Uint8Array.from(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const bind = standingFrames();
const soles = [0, 3].map(part => {
  const { start, count } = kit.parts[part];
  const points = [];
  for (const i of new Set(kit.index.subarray(start, start + count))) {
    const p = 4 * i, x = kit.position[p] / 4096, y = kit.position[p + 1] / 4096, z = kit.position[p + 2] / 4096;
    if (y >= 0.14) continue;
    const bones = [];
    for (let k = p; k < p + 4; k++) if (kit.weight[k]) {
      const j = kit.skin[k] * 12;
      const local = a => (x - bind[j + 9]) * bind[j + a] + (y - bind[j + 10]) * bind[j + a + 1] + (z - bind[j + 11]) * bind[j + a + 2];
      bones.push({ j, w: kit.weight[k] / 255, x: local(0), y: local(3), z: local(6) });
    }
    points.push(bones);
  }
  return points;
});
function lowBoot(crew, actor) {
  const f = crew.people[actor].f;
  let low = Infinity;
  for (const bones of soles[crew.kinds[actor]]) {
    let h = 0;
    for (const { j, w, x, y, z } of bones) h += w * (f[j + 10] + x * f[j + 1] + y * f[j + 4] + z * f[j + 7]);
    low = Math.min(low, h);
  }
  return low;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const handle = f => [0, 1, 2].map(i => f[i + 9] + 0.985 * f[i + 3] - 0.686 * f[i + 6]);

// A stationary camera sees both visits. Move the car away but keep the
// crew visible. The four corners and both jacks belong to the same actors.
function secondVisit(side, hz, firstWing, nextWing, speedIn = 22.2, checkStride = false) {
  const crew = new PitCrew(1, side, true);
  const car = { x: 0, y: 0.3, z: 0, v: 0, yaw: 0, far: 0, near: true, unseen: false, lift: 0,
    coming: true, serving: true, released: false, prog: 0, corner: [0, 0, 0, 0], wingSwap: firstWing };
  const dt = 1 / hz;
  const service = (wing, sample) => {
    Object.assign(car, { z: 0, v: 0, near: true, far: 0, serving: true, released: false, coming: true,
      serviceDuration: wing ? 5 : 2.45, wingSwap: wing, hurry: false });
    for (let n = 0; n < hz * car.serviceDuration; n++) {
      car.prog = n / (hz * car.serviceDuration);
      car.corner.fill(Math.min(1, n / (1.9 * hz)));
      crew.update(dt, car);
      sample?.();
    }
  };
  service(firstWing);
  Object.assign(car, { coming: false, serving: false, released: true, wingSwap: undefined, prog: 1, v: 20 });
  for (let i = 0; i <= hz * 5; i++) {
    car.far = car.z = 20 * i * dt;
    car.near = car.z < 16;
    car.released = car.z <= 30;
    crew.update(dt, car);
  }
  expect(crew.mode).toBe("go");
  const front = crew.people[12], rear = crew.people[13];
  const pose = () => [front.at.slice(), rear.at.slice(), ...crew.jack.map(handle), ...crew.people.map(b => b.at.slice())];
  let last = pose(), body = 0, speed = 0, grip = 0, hip = 0, changes = 0, hidden = 0, early = 0;
  const check = () => {
    const p = pose();
    hip = Math.max(hip, dist(p[0], last[0]) * hz, dist(p[1], last[1]) * hz);
    for (let k = 4; k < p.length; k++) body = Math.max(body, dist(p[k], last[k]) * hz);
    speed = Math.max(speed, dist(p[2], last[2]) * hz, dist(p[3], last[3]) * hz);
    for (const b of [front, rear]) for (const hand of b.hands) grip = Math.max(grip, hand.miss);
    if (crew.wing.on && crew.wing.w > 0.05 && crew.wing.w < 0.95 && car.serving) changes++;
    if (car.coming && crew.people[14].hands[side > 0 ? 0 : 1].key !== "halt") hidden++;
    if (!car.serving && crew.corners.some(q => q.fire)) early++;
    last = p;
  };
  // The slow arrival gets the lane cue but never the hurry cue.
  for (let i = 6 * hz; i > 0; i--) {
    const t = i * dt;
    car.v = Math.min(speedIn, t * 8);
    car.z = -(car.v ** 2) / 16 - speedIn * Math.max(0, t - speedIn / 8);
    car.far = -car.z;
    car.near = car.far < 16;
    car.hurry = car.far < 53 && car.v > 4;
    car.hurt = nextWing && car.far < 60;
    car.coming = car.far < 29;
    crew.update(dt, car);
    check();
  }
  if (checkStride) {
    // The car has lost its left end plate. Both carriers start walking
    // on the approach, then cross different distances to reach the part.
    crew.wing.pivot = [0.536, 0.00118, 2.14726];
    crew.wing.half = [0.30, 0.936];
    let peak = -Infinity;
    service(nextWing, () => {
      check();
      if (crew.wing.w > 0.25) return;
      peak = Math.max(peak, lowBoot(crew, 17), lowBoot(crew, 18));
    });
    expect(peak).toBeGreaterThan(-0.020);
    expect(peak).toBeLessThan(0.004);
  } else service(nextWing, check);
  expect(crew.mode).toBe("serve");
  expect(crew.wing.side).toBe(nextWing);
  expect(crew.wing.w).toBe(nextWing ? 1 : 0);
  expect(changes > hz).toBe(nextWing);
  expect(hidden + early).toBe(0);
  expect(body).toBeLessThan(4.6);
  expect(hip).toBeLessThan(4.3);
  expect(speed).toBeLessThan(5.5);
  expect(grip).toBeLessThan(0.004);
}

describe("a second visit in sight of the same camera", () => {
  for (const side of [-1, 1]) for (const hz of [30, 60, 120]) {
    it(`keeps both operators with their jacks at ${hz} Hz on side ${side}`, () => {
      for (const first of [false, true]) for (const next of [false, true]) secondVisit(side, hz, first, next);
    });
  }

  it("prepares even when the player approaches at walking pace", () => {
    secondVisit(-1, 30, true, true, 3.8);
    secondVisit(1, 60, false, false, 3.8);
  });
  it("keeps the carriers grounded through the approach to a torn wing", () => {
    for (const hz of [30, 60, 120]) for (const side of [1, -1]) secondVisit(side, hz, false, true, 22.2, true);
  });
});
