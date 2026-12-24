import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PitBoard } from "../public/js/pit-board.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { PitStaff } from "../public/js/pit-staff.js";
import { BONE, standingFrames, unfold } from "../public/js/pit-figures.js";

const DT = 1 / 60, STOP = 2.45, START = [0.18, 0.3, 0.22, 0.34];

const kit = unfold(new Uint8Array(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const JACK = [...new Set(kit.index.subarray(kit.parts[15].start, kit.parts[15].start + kit.parts[15].count))].map((v) => [0, 1, 2].map((k) => kit.position[v * 4 + k] / 4096).concat(kit.skin[v * 4])).filter((p) => p[1] < 0.15);

/** A whole stop: the car rolls in, stands `at` metres past the mark, is served and leaves. */
function stop({ side = 1, at = 0.1, out = 0, yaw = 0, last = STOP, hurt = false, dec = 9, each }) {
  const crew = new PitCrew(1, side, hurt), c = Math.cos(yaw), s = Math.sin(yaw);
  const car = { near: false, x: out, z: hurt ? -75 : -50, y: 0.3, yaw, v: 20, lift: 0, hurt, coming: false, serving: false, released: false, unseen: false, prog: 0, corner: [0, 0, 0, 0], wheels: [0, 1, 2, 3].map(() => [0, 0, 0]) };
  let t = 0, served = -1, gone = -1;
  for (let n = 0; n < 60 * (hurt ? 13 : 9); n++, t += DT) {
    car.coming = t > 0.5 && gone < 0;
    if (served < 0 && gone < 0) { car.v = Math.min(20, Math.sqrt(Math.max(0, 2 * dec * (at - car.z))) + 0.05); car.z += car.v * DT; if (car.v < 1.35) served = 0; }
    else if (gone < 0) {
      served += DT; car.v = Math.max(0, car.v - dec * DT); car.z += car.v * DT; car.serving = served < last; car.prog = Math.min(1, served / last); car.lift = served > 0.15 && served < last - 0.2 ? 0.095 : 0;
      for (let k = 0; k < 4; k++) car.corner[k] = Math.min(1, Math.max(0, (served - START[k]) / 1.75));
      if (served >= last) { gone = 0; car.released = true; }
    } else { gone += DT; car.v += 9 * DT; car.z += car.v * DT; }
    car.near = Math.abs(car.z) < 16;
    car.wheels.forEach((w, k) => { const g = k % 2 ? -1 : 1, e = k < 2 ? 1 : -1; w[0] = car.x + c * g * 0.84 + s * e * 1.3; w[1] = 0.335 + car.lift; w[2] = car.z - s * g * 0.84 + c * e * 1.3; });
    crew.update(DT, car); for (const b of crew.people) if (!b.f.every(Number.isFinite)) throw new Error("a body without a place");
    each(crew, car, t, served);
  }
}

const wrist = (body, k) => { const o = (BONE.ARM + k * BONE.SIDE + 4) * 12; return [body.f[o + 9], body.f[o + 10], body.f[o + 11]]; };
const held = (h) => [0, 1, 2].map((i) => h.now[i] - h.now[6 + i] * 0.078 - h.now[3 + i] * 0.030);
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("a pit stop", () => {
  for (const [name, how] of Object.entries({ "on the mark": {}, "garages on the right": { side: -1, at: -0.4 }, "two metres long and crooked": { at: 2.0, out: 0.3, yaw: -0.08 } })) {
    it(`${name}: hands stay on wheels and guns while the car is served`, () => {
      let most = 0, frames = 0;
      stop({ ...how, each: (crew, car, t, served) => {
        if (served < 0.25 || !car.serving) return; frames++;
        for (let i = 0; i < 12; i++) for (let k = 0; k < 2; k++) { const b = crew.people[i], h = b.hands[k]; if (!h.free && (h.key === "wheel" || h.key === "gun")) most = Math.max(most, far(wrist(b, k), held(h))); }
      } });
      expect(frames).toBeGreaterThan(100); expect(most).toBeLessThan(0.02);
    });
  }

  // nobody knows where and how hard he will stop: whatever he does, people and tools walk, they do not jump
  for (const side of [1, -1]) for (const [name, how] of Object.entries({ "a normal stop": {}, "a soft one": { dec: 4 }, "a hard one": { dec: 13 }, "one too short": { at: -1.5 }, "one too long and crooked": { at: 2.0, out: 0.3, yaw: -0.08 } })) for (const hurt of [false, true]) {
    it(`${name}${hurt ? " with a bent nose" : ""}, garages on the ${side > 0 ? "left" : "right"}: nothing moves more than 4 cm in a tick while the car comes to a stop`, () => {
      let was = null, most = 0, what = "", ticks = 0;
      stop({ side, hurt, last: hurt ? 4.7 : STOP, ...how, each: (crew, car, t, served) => {
        const now = [], add = (n, f, x, y, z) => now.push([n, f[9] + f[0] * x + f[3] * y + f[6] * z, f[10] + f[1] * x + f[4] * y + f[7] * z, f[11] + f[2] * x + f[5] * y + f[8] * z]);
        crew.people.forEach((b, i) => { for (const [n, o] of [["hip", BONE.PELVIS], ["chest", BONE.TORSO], ["head", BONE.HEAD], ["left hand", BONE.ARM + 4], ["right hand", BONE.ARM + BONE.SIDE + 4]]) add(`${n} of ${i}`, b.f.subarray(o * 12, o * 12 + 12), 0, 0, 0); });
        crew.corners.forEach((q, k) => { add(`gun ${k}`, q.gun, 0, 0, 0); now.push([`new wheel ${k}`, q.fresh.x, q.fresh.y, q.fresh.z]); }); crew.jack.forEach((f, k) => { add(`jack ${k}`, f, 0, 0, 0); add(`handle ${k}`, f, 0, 0.985, -0.686); });
        if (hurt) now.push(["new nose", crew.wing.neu.x, crew.wing.neu.y, crew.wing.neu.z]);
        if (was && car.near && car.v < 3 && served < 0.5) { ticks++; now.forEach((p, i) => { const d = far(p.slice(1), was[i].slice(1)); if (!(d <= most)) { most = d; what = `${p[0]} at ${served.toFixed(2)}`; } }); }
        was = now;
      } });
      expect(ticks).toBeGreaterThan(30); expect(most, what).toBeLessThan(0.0405);
    });
  }

  it("the jacks stay above the ground, and their handles in front of those who pull them", () => {
    for (const side of [1, -1]) for (const hurt of [false, true]) {
      let low = 9, bar = 9;
      stop({ side, hurt, last: hurt ? 4.7 : STOP, each: (crew, car) => {
        if (!car.near) return;
        crew.jack.forEach((f, k) => {
          for (const [x, y, z, arm] of JACK) { const m = arm ? crew.pads[k] : f; low = Math.min(low, m[10] + m[1] * x + m[4] * y + m[7] * z); }
          const h = crew.people[12 + k].f; bar = Math.min(bar, (f[9] + f[3] * 0.985 - f[6] * 0.686 - h[9]) * Math.sin(crew.people[12 + k].yaw) + (f[11] + f[5] * 0.985 - f[8] * 0.686 - h[11]) * Math.cos(crew.people[12 + k].yaw));
        });
      } });
      expect(low).toBeGreaterThan(-0.002); expect(bar).toBeGreaterThan(0.18);
    }
  });

  it("a foot on the ground does not slide", () => {
    let was = null, most = 0;
    stop({ each: (crew) => {
      const now = crew.people.flatMap((b) => b.feet.map((f) => [f.x, f.z, f.t < 1]));
      if (was) now.forEach((f, i) => { if (!f[2] && !was[i][2]) most = Math.max(most, Math.hypot(f[0] - was[i][0], f[1] - was[i][1])); });
      was = now;
    } });
    expect(most).toBeLessThan(1e-9);
  });

  it("wheels do not pass through each other, the car or the guns, and the new ones end on their hubs", () => {
    let last = null;
    stop({ each: (crew, car) => {
      if (!car.serving) return; last = crew;
      for (const q of crew.corners) {
        const apart = Math.hypot(q.old.x - q.fresh.x, q.old.z - q.fresh.z);
        if (q.p > 0.3 && !q.fresh.on) expect(apart).toBeGreaterThan(0.40);
        if (q.old.away > 0.5) expect((q.old.x - q.x) * q.g).toBeGreaterThan(0.33);
        const tip = Math.abs(q.gun[9] - q.x) - 0.118; // how far the gun is from the nut
        if (q.p > 0.42 && q.p < 0.6) expect(tip).toBeGreaterThan(0.35);
        if ((q.p > 0.12 && q.p < 0.28) || (q.p > 0.75 && q.p < 0.89)) expect(tip).toBeLessThan(0.02);
      }
    } });
    for (const q of last.corners) { expect(q.fresh.on).toBe(true); expect(Math.hypot(q.fresh.x - q.x, q.fresh.y - q.y, q.fresh.z - q.z)).toBeLessThan(1e-6); }
  });

  it("nobody stands in the way of the car when it is let go, and nobody inside a colleague", () => {
    let close = 9, road = 9;
    stop({ each: (crew, car, t) => {
      const at = crew.people.map((b) => [b.f[24 + 9] + b.f[24 + 3] * 0.2, b.f[24 + 10] + b.f[24 + 4] * 0.2, b.f[24 + 11] + b.f[24 + 5] * 0.2]);
      if (t > 1) for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) close = Math.min(close, far(at[i], at[j]));
      if (car.released) for (const p of at) if (p[2] > car.z - 2 && p[2] < car.z + 2.6) road = Math.min(road, Math.abs(p[0] - car.x));
    } });
    expect(close).toBeGreaterThan(0.34); expect(road).toBeGreaterThan(1.05);
  });
});

describe("a stop with a bent nose", () => {
  const ends = (U, half) => [1, -1].map((g) => [U.x + Math.cos(U.yaw) * g * half, U.y, U.z - Math.sin(U.yaw) * g * half]);
  for (const side of [1, -1]) it(`garages on the ${side > 0 ? "left" : "right"}: the old one goes, the new one comes, and both are in somebody's hands all the time`, () => {
    let miss = 0, close = 9, noses = 9, home = 9, road = 9, moved = 0;
    stop({ side, last: 4.7, hurt: true, each: (crew, car, t, served) => {
      const W = crew.wing, at = crew.people.map((b) => [b.f[24 + 9] + b.f[24 + 3] * 0.2, b.f[24 + 10] + b.f[24 + 4] * 0.2, b.f[24 + 11] + b.f[24 + 5] * 0.2]);
      if (served > 0) for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) close = Math.min(close, far(at[i], at[j]));
      if (car.released) { for (const p of at) if (p[2] > car.z - 2 && p[2] < car.z + 2.6) road = Math.min(road, Math.abs(p[0] - car.x)); return; }
      if (!car.serving || !W.on) return;
      const carried = [...(W.w > 0.27 ? [[crew.people[17], W.old], [crew.people[18], W.old]] : []), ...(W.w > 0.42 && W.w < 0.88 ? [[crew.people[15], W.neu], [crew.people[16], W.neu]] : [])];
      for (const [b] of carried) for (let k = 0; k < 2; k++) { expect(b.hands[k].key).toBe("wing"); miss = Math.max(miss, far(wrist(b, k), held(b.hands[k]))); }
      if (W.w > 0.2) { moved = Math.max(moved, Math.abs(W.old.x)); for (const a of ends(W.old, 0.95)) for (const b of ends(W.neu, 0.95)) noses = Math.min(noses, far(a, b)); }
      if (W.w > 0.88) home = Math.hypot(W.neu.x - car.x - Math.sin(car.yaw) * W.pivot[2], W.neu.z - car.z - Math.cos(car.yaw) * W.pivot[2]);
    } });
    expect(miss).toBeLessThan(0.05); expect(moved).toBeGreaterThan(1.5); expect(home).toBeLessThan(1e-3);
    expect(noses).toBeGreaterThan(0.5); expect(close).toBeGreaterThan(0.3); expect(road).toBeGreaterThan(1.05);
  });

  it("without a bent nose the two beside the spare one stay where they are", () => {
    let most = 0, from = null;
    stop({ hurt: false, each: (crew) => { expect(crew.people).toHaveLength(15); most = Math.max(most, crew.wing.w); from ??= crew; } });
    expect(most).toBe(0);
  });
});

describe("the board at the wall", () => {
  beforeAll(() => vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {}, measureText: () => ({ width: 100 }) }) }) }));
  afterAll(() => vi.unstubAllGlobals());
  for (const side of [1, -1]) it(`garages on the ${side > 0 ? "left" : "right"}: it goes out over the wall and back without leaving his hands`, () => {
    const at = { x: -side * 3.3, y: 0.6, z: -16, wall: 1.8 }, board = new PitBoard({ THREE, sideX: side, at }), staff = new PitStaff([{ ...at, yaw: -side * Math.PI / 2, board: 1.8 }]), man = staff.people[0];
    staff.give(board); man.row = 0; let miss = 0, out = 0, low = 9;
    for (let n = 0; n < 480; n++) {
      board.update(DT, n > 90 && n < 300 ? [at.x - side * 12, at.z - 60] : null); staff.update(DT, { body() {} }, [at.x, at.z + 5], null);
      if (n > 40) for (let k = 0; k < 2; k++) miss = Math.max(miss, far(wrist(man.body, k), held(man.body.hands[k])));
      const over = (board.mesh.position.x - at.x) * -side; out = Math.max(out, over); if (over > 0.6) low = Math.min(low, board.mesh.position.y - 0.46);
    }
    expect(miss).toBeLessThan(0.03); expect(out).toBeGreaterThan(1.1); expect(low).toBeGreaterThan(1.8); expect(board.out).toBe(0);
  });
});

describe("the file of the bodies", () => {
  it("holds six kinds in three steps, each smaller than the one before", () => {
    expect(kit.parts).toHaveLength(18);
    for (let k = 0; k < 6; k++) { const n = kit.parts.slice(k * 3, k * 3 + 3).map((p) => p.count / 3); expect(n[0]).toBeGreaterThan(n[1] * 2); expect(n[1]).toBeGreaterThan(n[2] * 2); }
    expect(kit.index.reduce((a, b) => Math.max(a, b), 0)).toBeLessThan(kit.position.length / 4);
  });
  it("gives every vertex its whole weight on bones that exist", () => {
    let bad = 0; for (let i = 0; i < kit.weight.length; i += 4) { if (kit.weight[i] + kit.weight[i + 1] + kit.weight[i + 2] + kit.weight[i + 3] !== 255) bad++; for (let k = 0; k < 4; k++) if (kit.skin[i + k] > 30) bad++; }
    expect(bad).toBe(0); expect(standingFrames()).toHaveLength(31 * 12);
  });
});
