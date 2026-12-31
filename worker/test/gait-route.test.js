// Exercise the real controller, pose springs and two-link feet together.
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond } from "../../tools/gait_check.mjs";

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
