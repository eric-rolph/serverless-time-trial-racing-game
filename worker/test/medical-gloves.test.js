import { expect, it } from "vitest";
import { bones, HANDS } from "../public/js/crew-figures.js";
import { bodyCapsules, gloveContacts, inForearm, wristFrame } from "../public/js/crew-space.js";
import { glovePose } from "../public/js/medical-gloves.js";
import { Person } from "../public/js/medical-people.js";

it("finds the glove contact frame on either arm, including twist, body lean and scale", () => {
  const p = new Person(0), caps = new Float64Array(16 * 7), out = [0, 0, 0];
  const pose = [0.48, -0.12, 0.36, 0, 0, 0.83, 0.44, 1.25, -0.25, 0.41, 0.54];
  p.P.set(pose);
  p.P[18] = 0.61;
  p.P[19] = -0.88;
  for (const scale of [0.88, 1, 1.13]) {
    const origin = [1.14, 0.18, -1.65, -1.7, scale];
    bodyCapsules(p.P, ...origin, caps);
    for (const i of [0, 1]) {
      // end of the hand capsule in world coordinates
      const o = (6 + i * 3) * 7 + 3;
      const point = caps.subarray(o, o + 3);
      inForearm(p.P, 1 - i * 2, ...origin, point, out);
      expect(out[0]).toBeCloseTo(0, 5);
      expect(out[1]).toBeCloseTo(-0.355, 5);
      expect(out[2]).toBeCloseTo(0.018, 5);
    }
  }
});

it("locates the palm and both finger joints on the rendered glove at either side of the helmet", () => {
  const p = new Person(0), F = new Float64Array(36 * 12), out = new Float64Array(9);
  const wrist = new Float64Array(12);
  Object.assign(p, { x: -1.31, y: 0.25, z: 2.6, yaw: 2.18 });
  p.P.fill(0);
  p.P.set([0.34, -0.14, 0.61, 0, 0, 1.16, 0.36, 1.94, 0.97, 0.19, 1.53]);
  p.P[18] = 0.38;
  p.P[19] = -0.43;
  const grips = [[0.84, 0.38, 0.13, 0.18, 0.42], [-0.68, 0.96, -0.07, -0.11, 0.19]];
  for (const scale of [0.88, 1.15]) {
    p.scale = scale;
    const c = Math.cos(p.yaw) * scale, s = Math.sin(p.yaw) * scale;
    F.set([c, 0, -s, 0, scale, 0, s, 0, c, p.x, p.y + 0.90 * scale, p.z]);
    bones(F, p.P, grips[0], grips[1]);
    for (const i of [0, 1]) {
      const side = 1 - i * 2;
      wristFrame(p, p.P, side, grips[i], wrist);
      for (let j = 0; j < 12; ++j) expect(wrist[j]).toBeCloseTo(F[(9 + 13 * i) * 12 + j], 6);
      gloveContacts(p, p.P, side, grips[i], out);
      for (const [j, x, y] of [[0, 0.019, 0.055], [1, 0.015, 0.017], [2, 0.010, 0.025]]) {
        const b = (9 + 13 * i + j) * 12;
        for (let a = 0; a < 3; a++) {
          expect(out[3 * j + a]).toBeCloseTo(F[b + 9 + a] - x * side * F[b + a] - y * F[b + 3 + a], 6);
        }
      }
    }
  }
});

it("curls the knuckles then the tips around a handle and opens before pulling away", () => {
  const p = new Person(0), h = p.hands[0];
  p.dt = 1 / 60;
  const hold = t => { h.t = t; return [...glovePose(p, 0, h.shape)]; };
  hold(1);
  p.hand(0, () => [0, 1, 1], 1);
  h.on = true;
  const reach = Array.from({ length: 61 }, (_, i) => hold(i / 60));
  expect(reach[30][2]).toBeCloseTo(HANDS.LOOSE[2], 5);
  expect(reach[36][2]).toBeGreaterThan(HANDS.LOOSE[2]);
  expect(reach[36][3]).toBeCloseTo(HANDS.LOOSE[3], 5);
  for (let j = 0; j < 5; j++) expect(reach[60][j]).toBeCloseTo(HANDS.GRIP[j], 5);
  p.letGo(1);
  h.on = false;
  const release = Array.from({ length: 61 }, (_, i) => hold(i / 60));
  expect(release[0]).toEqual(reach[60]);
  expect(release[28][3]).toBeCloseTo(HANDS.LOOSE[3], 5);
  for (const phase of [reach, release]) {
    let peak = 0;
    for (let i = 1; i < phase.length; i++)
      for (let j = 0; j < 5; j++) peak = Math.max(peak, Math.abs(phase[i][j] - phase[i - 1][j]) / p.dt);
    expect(peak).toBeLessThan(9.501);
  }
});

it("allows a fresh pose after a cut, mirrors the helmet hold and keeps both hands independent", () => {
  const p = new Person(0), caps = new Float64Array(16 * 7);
  p.dt = 1 / 48;
  const grip = glovePose(p, 0, "GRIP");
  expect(grip[3]).toBeCloseTo(1.25);
  p.clear();
  bodyCapsules(p.P, 0, 0, 0, 0, 1, caps);
  const center = [0, caps[5 * 7 + 4] - 0.06, 0.012];
  const a = glovePose(p, 0, "FLAT", center);
  const b = glovePose(p, 1, "FLAT", center);
  expect(a).not.toBe(b);
  expect(a).toEqual(b);
  expect(a[3]).toBeLessThan(0.35);
  expect(Math.abs(a[1])).toBeLessThan(0.6);
  expect(a.every(Number.isFinite)).toBe(true);
  p.dt = 1 / 60;
  const prior = [...b];
  glovePose(p, 0, "FLAT");
  expect([...b]).toEqual(prior);
});

it("lets a free hand follow walking pace without changing a fixed tool grip", () => {
  const p = new Person(0);
  p.dt = 1 / 30;
  const loose = [...glovePose(p, 0, "LOOSE")];
  p.v = 1.8;
  p.P[5] = 0.55;
  const carry = glovePose(p, 0, "LOOSE");
  expect(carry[0]).toBeGreaterThan(loose[0]);
  expect(carry[2]).toBeGreaterThan(loose[2]);
  expect([...glovePose(p, 1, "GRIP")]).toEqual([...Float32Array.from(HANDS.GRIP)]);
});

it("starts mid-stride at a cut with the arms and feet on the same phase", () => {
  const floor = { ground: () => 0, out() {} };
  for (const speed of [1.02, 2.5]) {
    for (const phase of [.13, .32, .61, .85]) {
      const p = new Person(0);
      p.at(.5, 1).pose("STAND", 0).walk(speed, [[.5, 10]]).going();
      p.gait = phase;
      p.settle(floor);
      expect(p.z).toBe(1);
      expect(p.gait).toBeCloseTo(phase, 6);
      const start = p.P.slice();
      p.step(1 / 240, floor);
      for (const joint of [5, 7, 8, 10, 11, 12, 13, 14]) {
        expect(Math.abs(p.P[joint] - start[joint])).toBeLessThan(.08);
      }
    }
  }
});

it("opens the signal hand toward the approaching crew and keeps its roll as the head turns back", () => {
  const p = new Person(0);
  p.dt = 1 / 60;
  p.pose("CALL", 0);
  p.looking = true;
  p.sight.set([1.9, 1.6, 6]);
  const h = p.hands[1];
  h.posed = true;
  for (let k = 0; k < 52; ++k) {
    const last = h.glove[0];
    const glove = glovePose(p, 1, "LOOSE");
    expect(Math.abs(glove[0] - last)).toBeLessThan(5.51 * p.dt);
  }
  const roll = h.glove[0];
  expect(roll).toBeGreaterThan(0.65);
  expect(h.glove[2]).toBeLessThan(0);
  p.pose("STAND", 0.7);
  p.sight.set([-3, 0.8, -2]);
  expect(glovePose(p, 1, "LOOSE")[0]).toBeCloseTo(roll, 4);
  h.on = true;
  h.posed = false;
  expect(Array.from(glovePose(p, 1, "GRIP"))).toEqual(Array.from(Float32Array.from(HANDS.GRIP)));
});

it("braces over a rail from above and curls the fingers at the far edge", () => {
  const p = new Person(0);
  p.pose("LEAN_FAR", 0);
  p.dt = 1 / 60;
  const h = p.hands[0];
  h.on = true;
  h.at.set([0.24, 1.075, 0.42]);
  const glove = glovePose(p, 0, "RAIL");
  expect(glove[0]).toBeGreaterThan(0.3);
  expect(glove[1]).toBeLessThan(-0.2);
  expect(glove[2]).toBeGreaterThan(0.85);
  expect(glove[3]).toBeGreaterThan(1);
});
