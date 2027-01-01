import { describe, expect, it } from "vitest";
import { Gait } from "../public/js/gait.js";
import { RescueDirector } from "../public/js/rescue.js";
import { boardAt, boardWay } from "../public/js/rescue-boarding.js";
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

function pickup(door, fps) {
  const { g, tick } = stance(fps);
  const w = boardWay("firePickup", door, false, true), right = door & 1, yaw = right ? w.turn : -w.turn;
  // Align the end of the approach with the standing rig at the origin.
  const body = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeTranslation(right ? w.x : -w.x, 0, -w.z));
  const c = { veh: { kind: "firePickup", body, yaw }, door, phase: 5, scale: 1, P: new Float64Array(20), ofx: 0, ofy: 0, ofz: 0 };
  const rd = Object.create(RescueDirector.prototype);
  rd.ground = road.under;
  rd.cast = { castPlace(_h, _x, _y, _z, _yaw, _roll, feet) { g.contacts.set(feet); } };
  rd._sit(c, w.time);
  function advance(t) {
    c.ofT = Math.max(0, .45 - t);
    rd._sit(c, w.time);
    tick();
  }
  return { g, c, advance };
}

describe("turning the boots across the sill", () => {
  // GP 3, both medical doors. The free toe used to swing 43 degrees
  // in a single frame. Higher cabs asked for more than 80 degrees.
  it.each([24, 30, 60, 120])("turns during the swing and stays still under load at %i fps", fps => {
    const body = new Matrix4().makeRotationY(.72), pose = new Float64Array(20);
    const root = new Float64Array(5), feet = new Float64Array(10), last = new Float64Array(10);
    let peak = 0, drift = 0;
    for (const kind of ["medicalCar", "firePickup", "craneFlatbed", "ambulance", "rescueTruck"]) {
      const high = kind !== "medicalCar" && kind !== "firePickup";
      for (const door of [0, 1, 2, 3]) {
        const w = boardWay(kind, high ? door & 1 : door, high && door >= 2, true);
        for (let i = 0; i <= Math.ceil(fps * w.time); i++) {
          boardAt(w, body, .72, door, i / fps, 1, road.under, pose, root, feet);
          for (const j of [0, 5]) {
            const offset = .72 + (j ? -.1 : .1);
            if (!i) expect(feet[j + 3]).toBeCloseTo(offset, 6);
            else {
              const angle = Math.abs(feet[j + 3] - last[j + 3]);
              peak = Math.max(peak, angle * fps);
              if (feet[j + 4] >= .95 && last[j + 4] >= .95) drift = Math.max(drift, angle);
            }
            if (i >= fps * w.time) expect(feet[j + 3]).toBeCloseTo(offset + (door & 1 ? -1 : 1) * w.turn, 6);
          }
          last.set(feet);
        }
      }
    }
    expect(peak).toBeLessThan(8);
    expect(drift).toBeLessThan(1e-6);
  });
});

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
    const { g, c, advance } = pickup(door, fps);
    // Club 22. The leading boot has a long way to go. The opposite
    // ankle is a few mm off its walking mark when the door takes over.
    const x = g.contacts[door * 5], z = g.contacts[door * 5 + 2];
    g.X[door] = x; g.Z[door] = z - .29;
    const at = [g.X[0], 0, g.Z[0], g.X[1], 0, g.Z[1]];
    at[3 * (1 - door) + 2] += .007;
    c.feet = { on: true, far: true, first: door, at, turn: g.W.slice() };
    const lift = [0, 0];
    for (let i = 1; i <= Math.ceil(.45 * fps); i++) {
      advance(i / fps);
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

  it.each([24, 30, 60, 120])("keeps a small correction low when the other boot needs a long step at %i fps", fps => {
    // GP 25. The right foot has just landed 22 mm short of its mark.
    const { g, c, advance } = pickup(3, fps);
    const [x, , z, yaw, , rx, , rz, ryaw] = g.contacts;
    const at = [x, 0, z - .296, rx, 0, rz - .022];
    c.feet = { on: true, far: true, first: 1, at, turn: [yaw, ryaw] };
    let short = 0, long = 0;
    for (let i = 1; i <= Math.ceil(.45 * fps); i++) {
      advance(i / fps);
      short = Math.max(short, g.Y[1] + g.C[1]);
      long = Math.max(long, g.Y[0] + g.C[0]);
      if (i / fps > .225) expect(g.Z[1]).toBeCloseTo(rz, 8);
    }
    expect(short).toBeGreaterThan(.015);
    expect(short).toBeLessThan(.025);
    expect(long).toBeGreaterThan(.10);
    expect(g.Z[0]).toBeCloseTo(z, 8);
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
