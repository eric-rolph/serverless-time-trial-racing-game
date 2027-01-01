// Exercise the real controller, pose springs and two-link feet together.
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond, soles } from "../../tools/gait_check.mjs";

const ground = () => 0;
function walk(role, seed) {
  const cl = new CrowdLife({
    scene: new THREE.Scene(), THREE, applyWorldAtmosphere: null, seed,
    ambience: { userData: { sampleGroundHeight: ground } }, layout: null, track: null,
  });
  cl._dirTimer = cl._pitCd = 1e9;
  cl.externalCamps = true;
  cl._figWait = 99;
  const ctx = {
    carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0,
    camPos: new THREE.Vector3(0, 1.6, 10), camFwd: new THREE.Vector3(0, 0, -1),
    caution: false, flagMode: 0, paused: false, rivals: null,
  };
  const a = cl._actors[cl._spawn(role, 0, 0, -4, 0, null)];
  a.faceMode = 0; a.busy = true;
  return { cl, a, ctx };
}

describe("walking a ground route", () => {
  for (const [role, seed] of [[5, 17], [1, 17], [6, 281]]) {
    it.each([24, 60, 120])(`starts role ${role} with the opposite arm at %i Hz`, hz => {
      const { cl, a, ctx } = walk(role, seed);
      const frames = new Float64Array(31 * 12), feet = new Float64Array(24);
      const dt = 1 / hz;
      for (let i = 0; i < hz / 2; i++) cl.update(dt, ctx);
      cl._moveTo(a, 0, 0, 0, 1.96);
      let span = 0, reach = 0, phase = 0, time = 0;
      for (let i = 0; i < hz && time < .52; i++) {
        cl.update(dt, ctx);
        const g = a.tread;
        if (!g.going) continue;
        time += dt;
        phase = Math.max(phase, Math.abs(g.advance));
        // Compare the two wrists with the heel-to-toe midpoints on the
        // first straight stride. Positive z points in the travel direction.
        soles(F, a, feet, frames);
        const stride = (feet[2] + feet[11] - feet[14] - feet[23]) / (2 * a.scale);
        if (Math.abs(stride) <= span) continue;
        span = Math.abs(stride);
        reach = Math.sign(stride) * (frames[22 * 12 + 11] - frames[9 * 12 + 11]) / a.scale;
      }
      expect(phase).toBeLessThan(.15);
      expect(span).toBeGreaterThan(.30);
      expect(reach).toBeGreaterThan(.08);
      cl.dispose();
    });
  }

  for (const [role, seed, angle, speed] of [[0, 5, 90, 1.55], [1, 39, -165, 1.55],
    [1, 116, 180, 2.2], [3, 39, 45, 1.05]]) {
    it.each([24, 30, 60, 120])(`walks a ${angle} degree turn at %i Hz`, hz => {
      const { cl, a, ctx } = walk(role, seed), feet = new Feet();
      const dt = 1 / hz, dir = angle * Math.PI / 180;
      const x = 4 * Math.sin(dir), z = 4 * Math.cos(dir);
      for (let i = 0; i < hz / 2; i++) cl.update(dt, ctx);
      cl._moveTo(a, 0, 0, 0, speed);
      cl._queue(a, 0, 0, 0); // survey routes can repeat points
      cl._queue(a, x, 0, z);
      let vx = 0, vz = 0, peak = 0, slide = 0, eyes = 0, inset = 0, step = 0;
      let bad = 0, headRate = 0;
      for (let i = 0; i < (8 / speed + 2) * hz; i++) {
        const px = a.x, pz = a.z, prev = a.yaw + a.fin[2] + a.fin[4];
        cl.update(dt, ctx);
        const u = (a.x - px) * hz, v = (a.z - pz) * hz;
        peak = Math.max(peak, Math.hypot(u - vx, v - vz) * hz);
        vx = u; vz = v;
        const d = a.yaw + a.fin[2] + a.fin[4] - prev;
        headRate = Math.max(headRate, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * hz);
        if (!a.pathI && a.moving) {
          eyes = Math.max(eyes, Math.sign(angle) * a.fin[4]);
          inset = Math.max(inset, Math.abs(a.x));
        }
        feet.look(F, a, ground, dt, e => {
          if (e.time > .06) { slide = Math.max(slide, e.slide); step++; }
        });
        if (beyond(a.fin)) bad++;
      }
      expect(a.moving).toBe(false);
      expect(a.x).toBeCloseTo(x, 5);
      expect(a.z).toBeCloseTo(z, 5);
      expect(step).toBeGreaterThan(6);
      expect(peak).toBeLessThan(10);
      expect(inset).toBeLessThan(.031);
      expect(eyes).toBeGreaterThan(.12);
      expect(headRate).toBeLessThan(8);
      expect(slide).toBeLessThan(.03);
      expect(bad).toBe(0);
    });
  }

  // Use the joint and the skinned sole together. A speed limit on the
  // knee alone can hide a jump by leaving the planted shoe behind.
  for (const [who, role, seed, angle, pace, hz] of [
    ["spectator", 0, 5, 135, 2.2, 120],
    ["child", 1, 116, 0, 1.55, 60],
    ["child", 1, 39, 135, 1.55, 24],
    ["child", 1, 5, 180, 2.2, 120],
    ["parent", 2, 17, -90, 1.47, 60],
    ["guard", 3, 39, 180, 2.2, 60],
    ["vendor", 5, 17, 72, 1.96, 60],
    ["photographer", 6, 17, 30, 1.47, 60],
    ["mechanic", 7, 44, -127, 2.48, 60],
    ["engineer", 8, 17, 0, 1.55, 60],
    ["spectator", 0, 39, 180, 1.55, 24],
    ["spectator", 0, 5, 135, 1.55, 120],
  ]) {
    it(`moves the ${who} through a ${angle} degree turn at ${pace} m/s and ${hz} Hz`, () => {
      const { cl, a, ctx } = walk(role, seed);
      const feet = new Feet(), dt = 1 / hz, dir = angle * Math.PI / 180;
      const x = 4 * Math.sin(dir), z = 4 * Math.cos(dir);
      for (let i = 0; i < hz / 2; i++) cl.update(dt, ctx);
      cl._moveTo(a, 0, 0, 0, pace);
      cl._queue(a, x, 0, z);
      let knee = 0, rise = 0, slide = 0, low = Infinity, gap = 0, steps = 0;
      const plant = e => {
        if (e && e.time > .06) { steps++; slide = Math.max(slide, e.slide); }
      };
      for (let i = 0; i < (8 / pace + 2.8) * hz; i++) {
        const g = a.tread;
        const left = g.leg[3], right = g.leg[9], level = g.high;
        cl.update(dt, ctx);
        knee = Math.max(knee, hz * Math.abs(g.leg[3] - left), hz * Math.abs(g.leg[9] - right));
        rise = Math.max(rise, hz * Math.abs(g.high - level));
        feet.look(F, a, ground, dt, plant);
        low = Math.min(low, feet.low);
        if (g.run < .35) gap = Math.max(gap, feet.low);
      }
      feet.on.forEach(plant);
      expect(a.moving).toBe(false);
      expect(Math.hypot(a.x - x, a.z - z)).toBeLessThan(.001);
      expect(steps).toBeGreaterThan(5);
      expect(slide).toBeLessThan(.015);
      expect(low).toBeGreaterThan(-.002);
      expect(gap).toBeLessThan(.012);
      expect(rise).toBeLessThan(1);
      expect(knee).toBeLessThan(role === 1 && pace > 2 ? 23 : hz === 24 ? 21.5 : 20);
      cl.dispose();
    });
  }


  // One long frame just as the hips cross over a trailing, loaded boot.
  // Prevent a second push from reversing the knee at the next short tick.
  for (const [seed, pace, degrees, ms] of [
    [39, 1.29, -151, [16, 20, 43, 17, 25, 67, 12]],
    [14, 2.15, 180, [16, 20, 43, 17, 25, 67, 12]],
    [515, 2.34, 112, [1000 / 48]],
    [515, 2.34, 152, [1000 / 48]],
    // Almost stopped, with the old support knee behind a pivoting hip.
    [93, 2.34, -179, [1000 / 165]],
  ]) {
    it(`pushes off without dragging a boot at ${degrees} degrees`, () => {
      const { cl, a, ctx } = walk(0, seed), feet = new Feet();
      const dir = degrees * Math.PI / 180, x = 4 * Math.sin(dir), z = 4 * Math.cos(dir);
      const hz = ms.length > 1 ? 60 : Math.round(1000 / ms[0]);
      for (let i = 0; i < hz / 2; i++) cl.update(1 / hz, ctx);
      cl._moveTo(a, 0, 0, 0, pace);
      cl._queue(a, x, 0, z);
      let slide = 0, snap = 0, steps = 0;
      const plant = e => {
        if (e && e.time > .06) { slide = Math.max(slide, e.slide); steps++; }
      };
      for (let i = 0, t = 0; t < 8 / pace + 3; i++) {
        const dt = ms[(i + seed) % ms.length] * .001;
        const g = a.tread, l = g.leg[3], r = g.leg[9];
        cl.update(dt, ctx);
        feet.look(F, a, ground, dt, plant);
        if (g.walkRoute && g.going) {
          if (g.U[0] < 0 && g.P[0] > .18) snap = Math.max(snap, (l - g.leg[3]) / dt);
          if (g.U[1] < 0 && g.P[1] > .18) snap = Math.max(snap, (r - g.leg[9]) / dt);
        }
        t += dt;
      }
      feet.on.forEach(plant);
      expect(steps).toBeGreaterThan(5);
      expect(Math.hypot(a.x - x, a.z - z)).toBeLessThan(.001);
      expect(slide).toBeLessThan(.015);
      expect(snap).toBeLessThan(20);
      cl.dispose();
    });
  }

  it.each([[0, 5, 120], [2, 44, 144]])("keeps the gaze steady when a resting walker unfolds, role %i", (role, seed, hz) => {
    const { cl, a, ctx } = walk(role, seed);
    const dt = 1 / hz, look = () => a.yaw + a.fin[2] + a.fin[4];
    for (let i = 0; i < hz / 2; i++) cl.update(dt, ctx);
    let previous = look(), peak = 0;
    cl._moveTo(a, 0, 0, 0, 2.2);
    cl._queue(a, 0, 0, -4);
    for (let i = 0; i < hz / 4; i++) {
      cl.update(dt, ctx);
      peak = Math.max(peak, hz * Math.abs(look() - previous));
      previous = look();
    }
    expect(peak).toBeLessThan(3);
    cl.dispose();
  });

  it("keeps speed through a straight waypoint and yields to a dodge on the same tick", () => {
    const { cl, a } = walk(0, 3);
    cl._moveTo(a, 0, 0, -2, 1.5);
    cl._queue(a, 0, 0, 1);
    for (let i = 0; i < 100; i++) {
      const before = a.z;
      cl._move(a, 1 / 60);
      if (before > -2.2) expect(a.z - before).toBeCloseTo(.025, 6);
    }
    expect(a.z).toBeGreaterThan(-2);
    a.dodge = 1;
    cl._moveTo(a, 1, 0, a.z, 6);
    cl._move(a, 1 / 60);
    expect(a.x).toBeCloseTo(.1, 6);
    expect(a.turnAhead).toBe(0);
  });
});
