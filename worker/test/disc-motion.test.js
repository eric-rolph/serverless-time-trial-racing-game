import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";

const V = THREE.Vector3;
function bank(seed, grade, hz) {
  const site = { id: 0, idx: 0, side: 1, base: [0, 0, -3], th: [1, 0, 0], sh: [0, 0, -1],
    out: 1, L: 40, depth: 12, rise: 4, rows: 9 };
  const ambience = { userData: { banks: [site], sampleGroundHeight: x => grade * x } };
  const cl = new CrowdLife({ THREE, seed, scene: new THREE.Scene(), ambience });
  cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = cl._figWait = 1e6;
  const ctx = { carPos: new V(0, 0, 400), carSpeed: 0, rivals: null, flagMode: 0, caution: false, paused: false,
    camPos: new V(0, 3, -4.8), camFwd: new V(0, -.15, -1).normalize() };
  expect(cl.triggerVignette("frisbee", new V(0, 0, -16.8))).toBe(true);
  const v = cl._vigs.find(v => v.active), disc = cl._props[v.f[1]];
  const tick = () => cl.update(1 / hz, ctx);
  return { cl, v, disc, tick, ctx };
}

const forward = a => new V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
const origin = a => new V(a.x, a.y, a.z);
const joint = (a, offset) => new V().fromArray(a.fr, offset + 9);

describe("Frisbee on a spectator bank", () => {
  it.each([[5, 0, 60], [81, .105, 24], [137, -.105, 120]])(
    "passes a level rim through both hands with a planted step and recovery, seed %i grade %f at %i Hz", (seed, grade, hz) => {
      const { cl, v, disc, tick } = bank(seed, grade, hz);
      const events = [], m = new THREE.Matrix4(), p = new V(), up = new V();
      let phase = 0, releases = 0, catches = 0, tilt = 0, recovery = 0;
      try {
        for (let i = 0; i < 9 * hz && catches < 2; ++i) {
          tick();
          const a = cl._actors[v.a[v.k]], dir = forward(a);
          m.fromArray(cl._propArr[disc.kind], 16 * disc.idx);
          p.setFromMatrixPosition(m);
          up.set(0, 1, 0).transformDirection(m);
          tilt = Math.max(tilt, up.angleTo(new V(0, 1, 0)));
          if (v.phase === 2 && v.t > .75 && v.t < .95)
            recovery = Math.max(recovery, joint(a, 60).sub(origin(a)).dot(dir) / a.scale);
          if (phase === v.phase) continue;
          phase = v.phase;
          events.push(i);
          if (phase === 1) continue;
          expect(up.y).toBeGreaterThan(.9999);
          if (phase === 2) {
            expect(disc.owner).toBe(-1);
            expect(joint(a, 84).sub(joint(a, 72)).dot(dir)).toBeGreaterThan(.1 * a.scale);
            expect(p.clone().sub(origin(a)).dot(dir)).toBeGreaterThan(.49 * a.scale);
            releases++;
          } else {
            expect(disc.owner).toBe(a.i);
            // Compare to the endpoint of the parabola, independent of
            // which fraction of the last flight tick landed at impact.
            const endpoint = origin(a).addScaledVector(dir, .42);
            endpoint.y += 1.05 * a.scale;
            expect(p.distanceTo(endpoint)).toBeLessThan(.006);
            const across = new V(dir.z, 0, -dir.x);
            expect(joint(a, 48).sub(p).dot(across)).toBeGreaterThan(.09);
            expect(joint(a, 60).sub(p).dot(across)).toBeLessThan(-.09);
            expect(a.cupWrist[4]).toBe(3);
            catches++;
          }
        }
        expect([releases, catches]).toEqual([2, 2]);
        expect(tilt).toBeGreaterThan(.15);
        expect(tilt).toBeLessThan(.19);
        expect(recovery).toBeGreaterThan(.1);
        expect(recovery).toBeLessThan(.33);
        if (seed === 5) expect(events).toEqual([115, 141, 207, 307, 333, 399]);
      } finally { cl.dispose(); }
    });

  it.each([135, 166, 208])("lets go on an emergency dodge at frame %i", frame => {
    const { cl, v, disc, tick } = bank(5, 0, 60);
    try {
      for (let i = 0; i < frame; i++) tick();
      const a = cl._actors[v.a[v.k]];
      const up = () => new V().fromArray(cl._propArr[disc.kind], 16 * disc.idx + 4).normalize();
      const before = up(), height = disc.y;
      cl._jumpClear(a, { x: a.x - .25, z: a.z - 6, vx: 0, vz: 26, speed: 26, turn: 0 }, .22);
      tick();
      expect(v.active).toBe(false);
      expect(disc.owner).toBe(-1);
      expect(a.cupWrist[4]).toBe(0);
      expect(disc.sim).toBe(2);
      expect(before.angleTo(up())).toBeLessThan(.03);
      for (let i = 0; i < 60; ++i) tick();
      expect(disc.y).toBeLessThan(height - .15);
      expect(disc.y).toBeCloseTo(.02, 2);
      for (let i = 0; i < 4 * 60; ++i) tick();
      expect(disc.active).toBe(false);
    } finally { cl.dispose(); }
  });
});
