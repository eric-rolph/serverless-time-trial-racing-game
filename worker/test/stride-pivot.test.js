// Track the sole the game draws, including the cap and heel at toe-off.
// A smooth root can still hide a foot swinging back through half a turn.
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond, soles } from "../../tools/gait_check.mjs";

const ground = () => 0;

// A side view can make boots look crossed when one is ahead of the
// other. Compare both shin and sole axes in three dimensions. The ray
// ends at the ankle (or toe) so a meeting beyond it doesn't count.
const ray = new THREE.Ray(), nearest = new THREE.Vector3();
const left = new THREE.Line3(), right = new THREE.Line3();
function separation(buffer, i, j, side) {
  const a = left.start.fromArray(buffer, i), b = left.end.fromArray(buffer, j);
  const c = right.start.fromArray(buffer, i + side), d = right.end.fromArray(buffer, j + side);
  ray.origin.copy(a);
  ray.direction.subVectors(b, a).normalize();
  const gap = ray.distanceSqToSegment(c, d, nearest);
  if (a.distanceToSquared(nearest) <= a.distanceToSquared(b)) return Math.sqrt(gap);
  right.closestPointToPoint(b, true, nearest);
  return b.distanceTo(nearest);
}

describe("braking and pushing off around a tight corner", () => {
  for (const [role, seed, hz, degrees, pace, jitter, length = 4] of [
    [0, 33, 20, 152, 2.94],
    [1, 33, 20, -179, 2.94],
    [3, 1031, 21, 179, 3.2],
    // At the pause between strides a newly loaded foot used to lift
    // a second time. Check both directions out of the turn.
    [0, 1031, 120, 179, 3.2],
    [0, 1031, 60, -176, 3.2],
    // A long frame on toe-off and an ordinary bend on a short stride.
    [1, 93, 20, 112, 1.89],
    [0, 39, 24, 72, 1.55],
    [0, 35, 60, 168, 2.94, [16, 20, 43, 17, 25, 67, 12], 1.25],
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
      const frames = new Float64Array(31 * 12), points = new Float64Array(24);
      let shins = Infinity, boots = Infinity, stance = Infinity, knee = 0;
      let steps = 0, slide = 0, gap = 0, sink = 0, distance = 0, speed = 0, bad = 0;
      let cruise = 0, contact = 0, duty = 0, arrival = 0;
      const plant = e => {
        if (e && e.time > .06) { steps++; slide = Math.max(slide, e.slide); }
      };
      for (let i = 0, t = 0; t < 2 * length / pace + 3; i++) {
        const dt = jitter ? jitter[(i + seed) % jitter.length] / 1000 : 1 / hz;
        const px = a.x, pz = a.z, g = a.tread;
        const leftKnee = g.leg[3], rightKnee = g.leg[9];
        cl.update(dt, ctx); t += dt;
        knee = Math.max(knee, Math.abs(g.leg[3] - leftKnee) / dt, Math.abs(g.leg[9] - rightKnee) / dt);
        if (!arrival && !a.moving) arrival = t;
        if (beyond(a.fin)) bad++;
        // AGE restarts at heel strike. Sampling only visible frames
        // would miss a release made in that same update.
        for (let side = 0; side < 2; side++) {
          if (g.U[side] === 0) stance = Math.min(stance, g.AGE[side]);
        }
        feet.look(F, a, ground, dt, plant);
        soles(F, a, points, frames);
        // Knee to ankle, then heel to toe. Measure in body lengths
        // so a child needs the same clearance relative to shoe size.
        shins = Math.min(shins, separation(frames, 16 * 12 + 9, 17 * 12 + 9, 13 * 12) / a.scale);
        boots = Math.min(boots, separation(points, 0, 9, 12) / a.scale);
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
      expect(Number.isFinite(stance)).toBe(true);
      expect(stance).toBeGreaterThan(.08);
      // With only a short approach the heel may already be high at
      // toe-off. Do not force a second, abrupt fold of the same knee.
      if (length < 2) expect(knee).toBeLessThan(20);
      expect(shins).toBeGreaterThan(.09);
      expect(boots).toBeGreaterThan(.09);
    });
  }
});
