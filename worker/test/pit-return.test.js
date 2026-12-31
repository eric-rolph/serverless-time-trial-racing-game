import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { PitStops } from "../public/js/pit-stops.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { BONE, JACK, standingFrames, unfold } from "../public/js/pit-figures.js";

// Evaluate the weighted shoe vertices in world space. A requested foot
// position can be on the ground even when the leg cannot reach it.
const kit = unfold(Uint8Array.from(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const bind = standingFrames();
function skin(part, shoes = false) {
  const { start, count } = kit.parts[part];
  const points = [];
  for (const i of new Set(kit.index.subarray(start, start + count))) {
    const p = 4 * i, x = kit.position[p] / 4096, y = kit.position[p + 1] / 4096, z = kit.position[p + 2] / 4096;
    if (shoes && y >= 0.14) continue;
    const bones = [];
    for (let k = p; k < p + 4; k++) if (kit.weight[k]) {
      const j = kit.skin[k] * 12;
      const local = a => part === JACK * 3 ? [x, y, z][a / 3] : (x - bind[j + 9]) * bind[j + a] + (y - bind[j + 10]) * bind[j + a + 1] + (z - bind[j + 11]) * bind[j + a + 2];
      bones.push({ j, w: kit.weight[k] / 255, x: local(0), y: local(3), z: local(6) });
    }
    points.push(bones);
  }
  return points;
}
const soles = [0, 3].map(part => skin(part, true));
const bodies = [0, 3].map(part => skin(part));
const jackPoints = skin(JACK * 3);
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
function departed(side, hz, firstWing) {
  const crew = new PitCrew(1, side, true);
  const car = { x: 0, y: 0.3, z: 0, v: 0, yaw: 0, far: 0, near: true, unseen: false, lift: 0,
    coming: true, serving: true, released: false, prog: 0, corner: [0, 0, 0, 0], wingSwap: firstWing };
  const dt = 1 / hz;
  const service = (wing, sample, z = 0, lift = false) => {
    Object.assign(car, { z, v: 0, near: true, far: 0, serving: true, released: false, coming: true,
      serviceDuration: wing ? 5 : 2.45, wingSwap: wing, hurry: false });
    for (let n = 0; n < hz * car.serviceDuration; n++) {
      // Use the same rise and fall envelope as the rival pit stop.
      if (lift) {
        const t = n * dt;
        car.lift = .095 * Math.max(0, Math.min(1, (t - .05) / .2)) * Math.max(0, Math.min(1, (car.serviceDuration - t - .14) / .08));
      }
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
  return { crew, car, dt, service };
}

// Compare the solved palm centre to the steel tube. The IK reach
// diagnostic alone cannot detect a wrist that got too close to the shoulder.
function barGrip(crew, i, k) {
  const s = k ? -1 : 1, j = crew.jack[i], f = crew.people[12 + i].f;
  const w = 12 * (BONE.ARM + k * BONE.SIDE + 4);
  let squared = 0;
  for (let a = 0; a < 3; a++) {
    const grip = j[9 + a] + .155 * s * j[a] + 1.007 * j[3 + a] - .686 * j[6 + a];
    const palm = f[w + 9 + a] - .078 * f[w + 3 + a] - .030 * s * f[w + a];
    squared += (palm - grip) ** 2;
  }
  return Math.sqrt(squared);
}

function secondVisit(side, hz, firstWing, nextWing, speedIn = 22.2, checkStride = false) {
  const { crew, car, dt, service } = departed(side, hz, firstWing);
  const front = crew.people[12], rear = crew.people[13];
  const pose = () => [front.at.slice(), rear.at.slice(), ...crew.jack.map(handle), ...crew.people.map(b => b.at.slice())];
  let last = pose(), body = 0, speed = 0, rearSpeed = 0, grip = 0, hip = 0, changes = 0, hidden = 0, early = 0;
  const check = () => {
    const p = pose();
    hip = Math.max(hip, dist(p[0], last[0]) * hz, dist(p[1], last[1]) * hz);
    for (let k = 4; k < p.length; k++) body = Math.max(body, dist(p[k], last[k]) * hz);
    rearSpeed = Math.max(rearSpeed, dist(p[3], last[3]) * hz);
    speed = Math.max(speed, dist(p[2], last[2]) * hz, dist(p[3], last[3]) * hz);
    for (const b of [front, rear]) for (const hand of b.hands) grip = Math.max(grip, hand.miss);
    for (let i = 0; i < 2; i++) grip = Math.max(grip, barGrip(crew, i, 0), barGrip(crew, i, 1));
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
  // With ample warning and a centred car the rear jack can pivot
  // under the gearbox at walking pace, even while the nose comes off.
  expect(rearSpeed).toBeLessThan(2.1);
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

// Use the rendered, weighted vertices of the crew and both jacks.
// Keep a margin inside the rounded shoulder of each slick. This checks
// tyre intrusions at the sampled ticks, not collision with the bodywork.
function tyreHits(points, f, car) {
  let count = 0;
  for (const bones of points) {
    let X = 0, Y = 0, Z = 0;
    for (const { j, w, x, y, z } of bones) {
      X += w * (f[j + 9] + x * f[j] + y * f[j + 3] + z * f[j + 6]);
      Y += w * (f[j + 10] + x * f[j + 1] + y * f[j + 4] + z * f[j + 7]);
      Z += w * (f[j + 11] + x * f[j + 2] + y * f[j + 5] + z * f[j + 8]);
    }
    if (Y < 0 || Y > .66) continue;
    for (const axle of [1.3, -1.3]) {
      const r2 = (Y - .33) ** 2 + (Z - car.z - axle) ** 2;
      if (Math.abs(Math.abs(X - car.x) - .84) < (axle > 0 ? .10 : .133) && r2 > .22 ** 2 && r2 < .318 ** 2) count++;
    }
  }
  return count;
}

function approach(side, hz, firstWing, wing, speed, stop, offset = 0, entry = 25, sight = 170) {
  const { crew, car, dt, service } = departed(side, hz, firstWing);
  // Exercise the actual speed filter. It can lag a braking driver's
  // instantaneous speed by enough to change a jack operator's next step.
  const lane = Object.assign(Object.create(PitStops.prototype), {
    frame: { x: 0, y: 0, z: 0, yaw: 0, c: 1, s: 0 }, _p: { x: 0, z: 1 },
  });
  const model = { matrixWorld: {}, position: { x: side * offset, y: .3, z: 0 }, visible: true };
  const last = crew.jack.map(handle);
  const spent = crew.corners.map(q => ({ ...q.old }));
  let shifted = 0;
  let fast = 0, missed = 0, hits = 0, calls = 0, fired = 0, alignment = 0;
  const watch = () => {
    for (let i = 0; i < 2; i++) {
      const b = crew.people[12 + i], f = handle(crew.jack[i]);
      fast = Math.max(fast, dist(last[i], f) * hz);
      last[i] = f;
      missed = Math.max(missed, b.hands[0].miss, b.hands[1].miss, barGrip(crew, i, 0), barGrip(crew, i, 1));
      if (!car.serving && car.z > -6 && car.z < 9) {
        hits += tyreHits(jackPoints, [...crew.jack[i], ...crew.pads[i]], car);
      }
    }
    if (!car.serving && car.z > -6 && car.z < 9) {
      for (let i = 0; i < crew.people.length; i++) {
        const b = crew.people[i];
        if (Math.abs(b.at[2] - car.z) > 3 || Math.abs(b.at[0] - car.x) > 2.5) continue;
        hits += tyreHits(bodies[crew.kinds[i]], b.f, car);
      }
    }
    if (!car.serving) {
      if (crew.corners.some(q => q.fire)) fired++;
      for (let i = 0; i < 4; i++) {
        const a = spent[i], b = crew.corners[i].old;
        shifted = Math.max(shifted, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), Math.abs(a.yaw - b.yaw));
      }
    }
    if (crew.reentry) calls++;
    if (car.serving && crew.serve >= .25 && crew.serve <= .65) {
      alignment = Math.max(alignment, Math.hypot(crew.fx - car.x - (wing ? side * .80 : 0), crew.fz - car.z - (wing ? 0 : 2.29)),
        Math.hypot(crew.bx - car.x, crew.bz - car.z + 1.95));
    }
  };
  function move(z) {
    model.position.z = z;
    lane._track(car, model, dt, 0, 0);
    // The explicit order can overrule damage in either direction.
    const coming = stop !== "unannounced" && z > -entry && z < 6 && !(stop === "cancel" && z >= -15);
    Object.assign(car, { coming, hurry: z > -sight && z < 8 && car.v > 4,
      wingSwap: coming ? wing : undefined, hurt: !wing });
    crew.update(dt, car);
    watch();
  }
  if (typeof stop === "number") {
    for (let i = Math.ceil(hz * Math.max(8, 17 / speed)); i >= 0; i--) {
      const t = i * dt, v = Math.min(speed, t * 8);
      const z = stop - v * v / 16 - speed * Math.max(0, t - speed / 8);
      // PitLane accepts the first tick below 1.35 m/s in the pocket.
      // For a crawl, the car can be over four metres short of the sign.
      if (v < 1.35 && Math.abs(z) <= 4.2) {
        car.z = z;
        break;
      }
      move(z);
    }
    expect(crew.wing.side).toBe(wing);
    service(wing, watch, car.z, true);
    expect(crew.wing.on).toBe(wing);
    expect(alignment).toBeLessThan(.040);
  } else {
    let z = -80;
    for (let n = 0; n < hz * 32 && z < 90; n++) {
      // Brakes but never satisfies the service speed threshold.
      const v = stop === "roll" ? Math.max(1.48, Math.min(speed, Math.sqrt(16 * Math.max(0, 3 - z)))) : speed;
      move(z);
      z += v * dt;
      if (z > 12 && !crew.reentry) break;
    }
    expect(crew.reentry).toBeNull();
    expect(crew.mode).toBe("go");
  }
  expect(calls).toBeGreaterThan(hz);
  expect(shifted).toBeLessThan(1e-6);
  expect(hits).toBe(0);
  expect(fired).toBe(0);
  expect(fast).toBeLessThan(5.5);
  expect(missed).toBeLessThan(.004);
}

describe("visible returns with a change of plan", () => {
  for (const side of [-1, 1]) {
    it(`clears both wheel tracks on a missed stop on side ${side}`, () => {
      approach(side, 60, false, false, 20, "pass");
      approach(side, 30, true, true, 20, "pass", .5);
    });
    it(`walks clear of the rolling car before crossing on side ${side}`, () => {
      approach(side, 60, true, true, 7, "roll");
      approach(side, 24, false, true, 20, "cancel");
    });
    it(`brings the pads to the actual marks on side ${side}`, () => {
      approach(side, 60, true, false, 7, 3, .5);
      approach(side, 24, true, false, 3.8, -2);
    });
    it("covers an entry at walking pace and a late cancellation on side " + side, () => {
      approach(side, 30, false, false, 1, 0);
      approach(side, 60, true, false, 20, 0, 0, 17.83);
    });
    it(`aligns the side pad on a requested wing stop on side ${side}`, () => {
      approach(side, 30, false, true, 7, -2);
      approach(side, 60, false, true, 20, 0, 0, 17.83);
    });
    it("keeps the pad outside the tyre with a short warning on side " + side, () => {
      approach(side, 60, false, true, 22.2, 0, 0, 25, 47);
      approach(side, 24, false, false, 22.2, 3, .5);
    });
    it("clears the line even without a service call on side " + side, () => {
      approach(side, 30, false, true, 20, "unannounced", .5);
      approach(side, 60, true, false, 20, "cancel", .5);
    });
    it("turns the rear jack clear of the passing slick on side " + side, () => {
      approach(side, 24, false, true, 22.2, 0, .5);
      approach(side, 60, true, true, 7, 3, .5);
    });
    it("preserves both grips around the nose even on a slow call on side " + side, () => {
      approach(side, 60, false, true, 3.8, 0, 0, 17.83);
    });
  }
});
