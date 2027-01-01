// Track the sole the game draws, including the cap and heel at toe-off.
// A smooth root can still hide a foot swinging back through half a turn.
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond } from "../../tools/gait_check.mjs";

const ground = () => 0;
describe("braking and pushing off around a tight corner", () => {
  for (const [role, seed, hz, degrees, pace, jitter, length = 4] of [
    [0, 33, 20, 152, 2.94],
    [1, 33, 20, -179, 2.94],
    [3, 1031, 21, 179, 3.2],
    [6, 35, 90, -172, 2.94, [11, 8, 9, 16, 12, 11, 16, 34, 17]],
    [0, 35, 90, -172, 2.94, [11, 8, 9, 16, 12, 11, 16, 34, 17], 1.25],
  ]) {
    it(`keeps role ${role} stepping through ${degrees} degrees with ${jitter ? "uneven" : hz + " Hz"} updates`, () => {
      const cl = new CrowdLife({
        scene: new THREE.Scene(), THREE, seed, applyWorldAtmosphere: null,
        ambience: { userData: { sampleGroundHeight: ground } }, layout: null, track: null,
      });
      cl.externalCamps = true;
      cl._dirTimer = cl._pitCd = 1e9;
      cl._figWait = 99;
      const ctx = {
        carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0,
        camPos: new THREE.Vector3(0, 1.6, 10), camFwd: new THREE.Vector3(0, 0, -1),
        caution: false, flagMode: 0, paused: false, rivals: null,
      };
      const a = cl._actors[cl._spawn(role, 0, 0, -length, 0, null)], feet = new Feet();
      a.faceMode = 0; a.busy = true;
      for (let i = 0; i < hz / 2; i++) cl.update(1 / hz, ctx);
      const angle = degrees * Math.PI / 180, x = length * Math.sin(angle), z = length * Math.cos(angle);
      cl._moveTo(a, 0, 0, 0, pace);
      cl._queue(a, x, 0, z);
      let steps = 0, slide = 0, gap = 0, sink = 0, distance = 0, speed = 0, bad = 0;
      let cruise = 0, contact = 0, duty = 0, arrival = 0;
      const plant = e => {
        if (e && e.time > .06) { steps++; slide = Math.max(slide, e.slide); }
      };
      for (let i = 0, t = 0; t < 2 * length / pace + 3; i++) {
        const dt = jitter ? jitter[(i + seed) % jitter.length] / 1000 : 1 / hz;
        const px = a.x, pz = a.z, g = a.tread;
        cl.update(dt, ctx); t += dt;
        if (!arrival && !a.moving) arrival = t;
        if (beyond(a.fin)) bad++;
        feet.look(F, a, ground, dt, plant);
        sink = Math.min(sink, feet.low);
        if (g.run < .35) gap = Math.max(gap, feet.low);
        if (i) for (const k of [0, 12]) {
          // Feet.look swaps the buffers. Each boot holds four xyz points.
          const delta = j => feet.was[j] - feet.now[j];
          const span = j => Math.hypot(delta(j), delta(j + 1), delta(j + 2));
          distance = Math.max(distance, span(k), span(k + 9));
          const both = j => delta(j) + delta(j + 9);
          speed = Math.max(speed, Math.hypot(both(k), both(k + 1), both(k + 2)) / (2 * dt));
        }
        if (Math.hypot(a.x - px, a.z - pz) > .93 * pace * dt && Math.abs(g.w) < .6 && g.walk > .75) {
          cruise += dt; duty += dt * g.DUTY[0];
          contact += dt * ((feet.left < .01) + (feet.right < .01)) / 2;
        }
      }
      feet.on.forEach(plant);
      cl.dispose();
      expect(arrival).toBeGreaterThan(2 * length / pace);
      expect(arrival).toBeLessThan(2 * length / pace + 1);
      expect(Math.hypot(a.x - x, a.z - z)).toBeLessThan(.001);
      expect(steps).toBeGreaterThan(8);
      // The short reversal has only a few frames at cruise speed.
      expect(cruise).toBeGreaterThan(length < 2 ? .05 : 1);
      expect(Math.abs(contact - duty) / cruise).toBeLessThan(.075);
      expect(bad).toBe(0);
      expect(sink).toBeGreaterThan(-.002);
      expect(slide).toBeLessThan(.015);
      expect(gap).toBeLessThan(length < 2 ? .020 : .012);
      expect(distance).toBeLessThan(.5);
      expect(speed).toBeLessThan(10);
    });
  }
});
