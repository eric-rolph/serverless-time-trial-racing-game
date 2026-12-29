import { describe, it, expect } from "vitest";
import { SWAYS, down, knees, sway } from "../public/js/crew-motion.js";
import { LOOPS } from "../public/js/crew-motion-data.js";
import { POSES } from "../public/js/medical-people.js";
import { DrawnSolids, thick } from "../public/js/drawn-solids.js";
import { RescueDirector, RescuePlanner } from "../public/js/rescue.js";

const SB = 0, HL = 11, KL = 12, HR = 13, KR = 14;

describe("captured movements of the crews", () => {
  it("never carry a body far from its pose, never jump, and never move the legs", () => {
    for (const kind of SWAYS) for (const seed of [0.02, 0.37, 0.81]) {
      let last = null;
      for (let t = 0; t < 45; t += 1 / 30) {
        const P = new Float32Array(20); sway(P, kind, t, seed);
        for (let k = 0; k < 20; k++) { expect(Math.abs(P[k])).toBeLessThan(0.45); if (last) expect(Math.abs(P[k] - last[k])).toBeLessThan(0.16); }
        expect(P[HL] || P[KL] || P[HR] || P[KR] || P[15] || P[16] || P[17]).toBe(0);
        last = P;
      }
    }
  });
  it("close without a seam, wherever two looks meet", () => {
    for (const kind in LOOPS) for (const c of LOOPS[kind]) {
      const d = Int8Array.from(atob(c.d), (x) => x.charCodeAt(0) << 24 >> 24); expect(d.length).toBe(c.n * c.ch.length);
      let most = 0; for (let i = 1; i < c.n; i++) for (let k = 0; k < c.ch.length; k++) most = Math.max(most, Math.abs(d[i * c.ch.length + k] - d[(i - 1) * c.ch.length + k]));
      for (let k = 0; k < c.ch.length; k++) expect(Math.abs(d[k] - d[(c.n - 1) * c.ch.length + k])).toBeLessThanOrEqual(most * 1.25);
    }
  });
  it("differ from one person to the next, leave the arms alone when told so, and do nothing for an unknown kind", () => {
    const A = new Float32Array(20), B = new Float32Array(20), C = new Float32Array(20);
    sway(A, "kneel", 3, 0.1); sway(B, "kneel", 3, 0.7); expect([...A]).not.toEqual([...B]);
    sway(C, "kneel", 3, 0.1, 1, 0); expect(C[5]).toBe(0); expect(C[8]).toBe(0); expect(C[SB]).toBeCloseTo(A[SB], 6);
    C.fill(0); sway(C, "dancing", 3, 0.1); expect([...C].every((v) => v === 0)).toBe(true);
  });
  it("take somebody down onto a knee with the back first, and end exactly in the pose", () => {
    const a = POSES.STAND, b = POSES.KNEE, at = (u) => { const P = Float32Array.from(a, (v, k) => v + (b[k] - v) * u * u * (3 - 2 * u)); down(P, a, b, u); return P; };
    expect(knees(a, b)).toBe(1); expect(knees(b, a)).toBe(-1); expect(knees(a, POSES.LEAN)).toBe(0); expect(knees(b, POSES.KNEES)).toBe(0);
    const early = at(0.35), mid = at(0.5); expect(early[SB]).toBeGreaterThan(0.3); expect(early[KL]).toBeLessThan(0.45); expect(mid[KL]).toBeGreaterThan(0.4);
    for (const [u, p] of [[0, a], [1, b]]) { const P = at(u); for (let k = 0; k < 20; k++) expect(P[k]).toBeCloseTo(p[k], 2); }
  });
});

describe("what is drawn beside the road without being solid for a car", () => {
  const forest = { planted: [{ x: 10, z: 0, H: 14, R: 3, girth: 1 }, { x: 0, z: 10, H: 2, R: 1.2 }, { x: -5, z: 0, H: 0.5, R: 0.6 }, { x: 300, z: 0, H: 14, R: 3 }] };
  const layout = { signPlacements: [{ p: [0, 0, -20], right: [0, 0, 1], width: 2 }], railCrowds: [{ base: [50, 0, 50], sh: [0, 0, 1], out: 1, L: 10 }] };
  const make = () => new DrawnSolids({ userData: { forest, layout, drawnFronts: [20, 20, 24, 20] } });
  it("holds trunks, bushes, boards and the front of tyre walls, but no low plants", () => {
    const d = make(); expect(d.hit(10, 0, 0.1)).toBe(0); d.near(0, 0);
    expect(d.hit(10.2, 0, 0.1)).toBe(1); expect(d.hit(11, 0, 0.3)).toBe(0); expect(d.hit(0.5, 10, 0)).toBe(1); expect(d.hit(-5, 0, 0.1)).toBe(0);
    expect(d.hit(22, 20.2, 0.2)).toBe(1); expect(d.hit(22, 20.5, 0.2)).toBe(0); expect(d.hit(0.3, -20.9, 0)).toBe(1); expect(d.hit(1, -20, 0.2)).toBe(0);
    expect(d.hit(54, 50, 0.1)).toBe(1); expect(d.hit(56, 50, 0.1)).toBe(0); expect(d.hit(50, 51, 0.3)).toBe(0);
    expect(d.hit(300, 0, 0.1)).toBe(0); d.near(300, 0); expect(d.hit(300, 0, 0.1)).toBe(1);
    const n = d.count; d.near(0, 0); d.near(300, 0); expect(d.count).toBe(n); expect(thick({ H: 0.6, R: 1 })).toBe(0);
  });
  it("keeps walkers out of the space under the first rows on either side of the circuit", () => {
    // GP first stand. The free concrete panels have 1.5 m of travel
    // before the backstop. The first two treads still cover that void.
    const stand = { base: [0, -0.73, -16.5], sh: [0, 0, -1], out: 1, L: 64 };
    const diagonal = { base: [100, 0, 10], sh: [0.48, 0.6, -0.64], out: -1, L: 24 };
    const d = new DrawnSolids({ userData: { layout: { standDefs: [stand, diagonal] } } });
    expect(d.hit(-29.2732, -17.5173, 0)).toBe(1);
    expect(d.hit(-32.2956, -17.2872, 0.22)).toBe(1);
    expect(d.hit(-33, -17.1, 0.35)).toBe(0);
    expect(d.hit(-29, -15.55, 0.35)).toBe(0);
    for (const side of [-11.9, 0, 11.9]) {
      const at = (depth) => d.hit(100 + side * 0.8 - depth * 0.6, 10 + side * 0.6 + depth * 0.8, 0.01);
      expect(at(0.01)).toBe(1);
      expect(at(1.499)).toBe(1);
      expect(at(-0.6)).toBe(0);
    }
  });
  it("reserves the depth of a tyre belt while leaving gaps between runs open", () => {
    const d = new DrawnSolids({ userData: {
      drawnFronts: [0, 1.2, 3.7, 1.2, 8, 1.2, 11.7, 1.2],
      tyreBelts: [0, 0, 3.7, 0, 1.1, 8, 0, 11.7, 0, 1.1, -2, -2, -5, -5, 0.9],
    } });
    expect(d.hit(1.85, 0, 0.35)).toBe(1);
    expect(d.hit(1.85, -1.29, 0.35)).toBe(1);
    expect(d.hit(1.85, -1.55, 0.35)).toBe(0);
    expect(d.hit(-4, -3, 0.3)).toBe(1);
    expect(d.hit(-4.5, -2.5, 0.3)).toBe(0);
    for (let z = -2; z < 2; z += 0.1) expect(d.hit(5.85, z, 0.45)).toBe(0);
  });
  it("retries interrupted looks and lets go of the old target on departure", () => {
    const director = Object.create(RescueDirector.prototype);
    const c = { h: 9, lookK: -1, act: "IDLE", px: 2, pz: 3, yaw: 0 };
    const modes = [];
    director.cast = { castLook(h, mode) { modes.push(mode); return modes.length > 1; } };
    director._look(c, 1, 2, 1.2, 4);
    director._look(c, 1, 2, 1.2, 4);
    director._look(c, 1, 2, 1.21, 4);
    director._go(c, 2, 0, Math.PI, 1.6);
    expect(modes).toEqual([1, 1, 0]);
    expect(c.lookK).toBe(0);
  });
  it("turns people away, not the vehicles", () => {
    const S = 240, a = (k) => k / S * 2 * Math.PI, plan = new RescuePlanner({ S, center: Array.from({ length: S }, (_, k) => [100 * Math.cos(a(k)), 0, 100 * Math.sin(a(k))]), tangent: Array.from({ length: S }, (_, k) => [-Math.sin(a(k)), 0, Math.cos(a(k))]), up: Array(S).fill([0, 1, 0]), width: Array(S).fill(12), props: [] }, { worldColliders: [] }, () => 0).prepare();
    const before = [...plan.lanes[0][0]]; expect(plan.hit(110, 0, 0.3)).toBe(0);
    plan.drawn = new DrawnSolids({ userData: { forest: { planted: [{ x: 110, z: 0, H: 10, R: 2 }] } } }); plan.drawn.near(110, 0);
    expect(plan.hit(110, 0, 0.3)).toBeTruthy(); expect(plan.boxHits(110, 0, 0, 2, 1)).toBe(false); expect([...plan.lanes[0][0]]).toEqual(before);
  });
});
