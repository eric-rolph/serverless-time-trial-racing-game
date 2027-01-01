import { describe, expect, it } from "vitest";
import { Gait } from "../public/js/gait.js";
import { RescueDirector } from "../public/js/rescue.js";
import { boardWay } from "../public/js/rescue-boarding.js";
import { Matrix4 } from "../public/vendor/three.module.js";

const road = { under: () => 0 };
const pose = [0.2, 0.4, 0.2, 0.4, 0.025, 0];
const pelvis = [1,0,0, 0,1,0, 0,0,1, 0,0.89,0];

function stance(fps) {
  const g = new Gait();
  const tick = () => {
    g.clock(0, 0, 0, 1, 1 / fps);
    g.home(pose, 0, 1, 2, 3, 4, 5);
    g.solve(0, 0.89, road);
    g.legs(pelvis, 0, pose, 0, 1, 2, 3, 4);
  };
  tick();
  g.held = g.free = true;
  g.contacts.set([g.X[0], 0, g.Z[0] + 0.18, 0.15, 1, g.X[1], 0, g.Z[1] + 0.08, -0.10, 1]);
  return { g, tick };
}

describe("the last step before climbing into a vehicle", () => {
  it.each([24, 30, 60, 120])("moves one boot at a time at %i fps", fps => {
    const { g, tick } = stance(fps);
    const targets = g.contacts.slice(), start = g.Z.slice(), lifts = [0, 0];
    tick();
    for (let i = 0; i < 2; i++) expect(g.Z[i]).toBeCloseTo(start[i], 12);
    for (let f = 1; f <= Math.ceil(0.5 * fps); f++) {
      const old = g.Z.slice();
      tick();
      expect(Math.min(...g.C)).toBeCloseTo(0, 8);
      for (let i = 0; i < 2; i++) {
        const distance = g.Z[i] - old[i];
        expect(distance).toBeGreaterThanOrEqual(-1e-8);
        expect(distance * fps).toBeLessThan(2);
        if (g.C[i] > 0.01) lifts[i]++;
      }
    }
    expect(Math.min(...lifts)).toBeGreaterThan(0);
    expect(g.Z[0]).toBeCloseTo(targets[2], 8);
    expect(g.Z[1]).toBeCloseTo(targets[7], 8);
    expect(g.contacts).toEqual(targets);
  });

  it.each([[0, 24], [1, 30], [0, 60], [1, 60], [1, 120]])("plants the leading boot at pickup door %i at %i fps", (door, fps) => {
    const { g, tick } = stance(fps);
    const w = boardWay("firePickup", door, false, true), yaw = door ? w.turn : -w.turn;
    // Align the end of the approach with the standing rig at the origin.
    const body = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeTranslation(door ? w.x : -w.x, 0, -w.z));
    const c = { veh: { kind: "firePickup", body, yaw }, door, phase: 5, scale: 1, P: new Float64Array(20), ofx: 0, ofy: 0, ofz: 0 };
    const rd = Object.create(RescueDirector.prototype);
    rd.ground = road.under;
    rd.cast = { castPlace(_h, _x, _y, _z, _yaw, _roll, feet) { g.contacts.set(feet); } };
    rd._sit(c, w.time);
    // Club 22. The leading boot has a long way to go. The opposite
    // ankle is a few mm off its walking mark when the door takes over.
    const x = g.contacts[door * 5], z = g.contacts[door * 5 + 2];
    g.X[door] = x; g.Z[door] = z - .29;
    const at = [g.X[0], 0, g.Z[0], g.X[1], 0, g.Z[1]];
    at[3 * (1 - door) + 2] += .007;
    c.feet = { on: true, far: true, first: door, at, turn: g.W.slice() };
    const lift = [0, 0];
    for (let i = 1; i <= Math.ceil(.45 * fps); i++) {
      c.ofT = Math.max(0, .45 - i / fps);
      rd._sit(c, w.time);
      tick();
      const support = i / fps > .225 ? door : 1 - door;
      expect(g.leg[31 + support]).toBe(1);
      expect(g.X[support]).toBeCloseTo(support === door ? x : at[3 * support], 8);
      expect(g.Z[support]).toBeCloseTo(support === door ? z : at[3 * support + 2], 8);
      expect(g.C[support]).toBe(0);
      for (let j = 0; j < 2; j++) {
        const height = g.Y[j] + g.C[j];
        lift[j] = Math.max(lift[j], height);
        if (g.contacts[5 * j + 4] >= .95) expect(height).toBeLessThan(.02);
      }
    }
    expect(Math.min(...lift)).toBeGreaterThan(.10);
  });

  it("finishes a step in progress before moving the supporting leg", () => {
    const { g, tick } = stance(60);
    g.U[1] = 0.65;
    g.C[1] = 0.031;
    const planted = g.Z[0];
    tick();
    expect(g.C[1]).toBeCloseTo(0.031, 8);
    for (let n = 0; n < 9; n++) tick();
    expect(g.Z[0]).toBeCloseTo(planted, 12);
    expect(g.Z[1]).toBeGreaterThan(g.contacts[7] - 0.04);
    g.contacts[9] = 0;
    tick();
    expect(g.leg[32]).toBe(0);
    g.contacts[9] = 1;
    tick();
    expect(g.Z[1]).toBe(g.contacts[7]);
  });

  it("uses the short turn across the heading seam", () => {
    const { g, tick } = stance(60);
    g.W[0] = Math.PI - 0.06;
    g.contacts[3] = -Math.PI + 0.07;
    for (let f = 0; f < 20; f++) {
      tick();
      expect(Math.cos(g.W[0])).toBeLessThan(-0.99);
    }
  });

  it("drops old footprints on a cut, a jump to a seat or a cast change", () => {
    const { g, tick } = stance(30);
    tick();
    g.cut = true;
    tick();
    expect(g.Z[0]).toBe(g.contacts[2]);
    expect(g.Z[1]).toBe(g.contacts[7]);
    g.reset();
    g.contacts.set([0.1, 0, -0.09, 0, 1, -0.1, 0, -0.04, 0, 1]);
    tick();
    expect(g.Z[0]).toBe(-0.09);
    expect(g.Z[1]).toBe(-0.04);
  });
});
