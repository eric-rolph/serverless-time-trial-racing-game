// Track the sole the game draws, including the cap and heel at toe-off.
// A smooth root can still hide a foot swinging back through half a turn.
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { Gait } from "../public/js/gait.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond, soles } from "../../tools/gait_check.mjs";

const level = () => 0;
function lip(height, center, halfWidth, skew = 0) {
  return (x, z) => {
    const t = Math.max(0, Math.min(1, (z - center + skew * x + halfWidth) / (2 * halfWidth)));
    return height * t * t * (3 - 2 * t);
  };
}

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

function startRoute(role, seed, hz, degrees, pace, length, ground) {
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
  const a = cl._actors[cl._spawn(role, 0, ground(0, -length), -length, 0, null)], feet = new Feet();
  a.faceMode = 0; a.busy = true;
  for (let i = 0; i < hz / 2; i++) cl.update(1 / hz, ctx);
  const angle = degrees * Math.PI / 180, x = length * Math.sin(angle), z = length * Math.cos(angle);
  cl._moveTo(a, 0, ground(0, 0), 0, pace);
  cl._queue(a, x, ground(x, z), z);
  return { cl, ctx, a, feet, x, z };
}

describe("braking and pushing off around a tight corner", () => {
  for (const [name, role, seed, degrees, pace, clearance] of [
    ["child", 1, 39, 180, 1.55, .022],
    ["security", 3, 39, 180, 2.20, .040],
    ["engineer", 8, 17, 0, 1.55, .032],
  ]) {
    it(`keeps the last ${name} recovery step below walking height`, () => {
      const hz = 60, dt = 1 / hz;
      const { cl, ctx, a, feet } = startRoute(role, seed, hz, degrees, pace, 4, level);
      const recovering = [false, false], pitch = [0, 0];
      let peak = 0, knee = 0, grounded = 0, heel = 0, slide = 0, moving = false;
      const plant = e => {
        if (e && e.time > .06) slide = Math.max(slide, e.slide);
      };
      try {
        for (let i = 0; i < (8/pace + 3) * hz; i++) {
          cl.update(dt, ctx);
          const g = a.tread;
          feet.look(F, a, level, dt, plant);
          moving ||= a.moving;
          if (!moving || a.moving || g.going) continue;
          // A foot already airborne at the stop still has to finish
          // its stride. Measure only steps begun after the root rests.
          for (let side = 0; side < 2; ++side) {
            if (g.U[side] === 0 && g.settle > 0) recovering[side] = true;
            if (g.U[side] < 0) recovering[side] = false;
            if (!recovering[side]) continue;
            peak = Math.max(peak, side ? feet.right : feet.left);
            knee = Math.max(knee, g.leg[6*side + 3]);
            heel = Math.max(heel, g.P[side]);
            pitch[side] = Math.max(pitch[side], g.P[side]);
            grounded = Math.max(grounded, feet.low);
          }
        }
        expect(peak).toBeGreaterThan(.008);
        expect(peak).toBeLessThan(clearance);
        // The engineer draws the trailing boot forward. The heel
        // should roll up, even though the toe hardly leaves the ground.
        if (role === 8) {
          expect(heel).toBeGreaterThan(.26);
          expect(heel).toBeLessThan(.35);
          // Both shoes move. A flat second step looks like a slide.
          expect(Math.min(...pitch)).toBeGreaterThan(.12);
        } else {
          expect(heel).toBeGreaterThan(.14);
          expect(heel).toBeLessThan(.25);
        }
        feet.on.forEach(plant);
        expect(slide).toBeLessThan(.010);
        expect(knee).toBeLessThan(.90);
        expect(grounded).toBeLessThan(.008);
      } finally { cl.dispose(); }
    });
  }

  it("unlocks smoothly when the trailing leg is straight at a stop", () => {
    const dt = 1 / 120;
    const { cl, ctx, a } = startRoute(2, 145319, 120, -120, 2.94, 4, level);
    let closing = false, peak = 0;
    try {
      for (let i = 0; i < 600; i++) {
        const g = a.tread;
        const previous = g.leg[9];
        cl.update(dt, ctx);
        if (a.moving || g.going || g.settle <= 0) continue;
        if (g.U[1] === 0) closing = true;
        if (closing) peak = Math.max(peak, Math.abs(g.leg[9] - previous) / dt);
        if (closing && g.U[1] < 0) break;
      }
      // The extended knee used to lock, then gain nearly a tenth
      // of a radian in one frame of the short closing step.
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThan(8);
    } finally { cl.dispose(); }
  });

  it("samples the toe only when committing a route step on curved ground", () => {
    const g = new Gait(), edge = lip(.057, .1, .16);
    g.clock(0, 0, 0, 1, 1 / 60);
    g.walkRoute = true;
    function samples(ground) {
      let count = 0;
      g.YT[0] = ground(0, 0);
      g._slope(0, { under(x, z) { count++; return ground(x, z); } });
      return count;
    }
    g.U[0] = .8; g.SET[0] = 1;
    expect(samples(edge)).toBe(4);
    g.U[0] = .95; g.SET[0] = 2;
    expect(samples(level)).toBe(4);
    expect(samples((x, z) => .15 * z + .05 * x)).toBe(4);
    expect(samples((x, z) => z > 0 ? .045 : 0)).toBe(4);
    expect(samples(edge)).toBe(5);
    g.held = true;
    expect(samples(edge)).toBe(4);
    g.held = false; g.walkRoute = false;
    expect(samples(edge)).toBe(4);
    // An idle boot on curved ground only needs its extra sample
    // once a route starts. It should not repeat it every frame.
    g.U[0] = -1;
    expect(samples(edge)).toBe(4);
    let toes = 0;
    const ground = { under(x, z) { if (z > .17) toes++; return edge(x, z); } };
    g.walkRoute = true;
    g._feet(0, ground, 1 / 60);
    expect(toes).toBe(1);
    g._feet(0, ground, 1 / 60);
    expect(toes).toBe(1);
  });

  for (const [role, seed, hz, degrees, pace, jitter, length = 4, ground = level] of [
    [0, 33, 20, 152, 2.94],
    [1, 33, 20, -179, 2.94],
    [3, 1031, 21, 179, 3.2],
    // At the pause between strides a newly loaded foot used to lift
    // a second time. Check both directions out of the turn.
    [0, 1031, 120, 179, 3.2],
    [0, 1031, 60, -176, 3.2],
    // At walking speed the outside toe can block a turn for long
    // enough that trying to step beyond it forces a straight knee.
    [0, 43, 21, -176, 1.53, null, 2.25],
    [0, 212, 25, -179, 1.39],
    [0, 93, 25, -179, .95],
    // The supporting leg can reach maximum extension right at the
    // fastest part of its partner's swing on the way out of a turn.
    [6, 106372, 20, -179, 2.2, null, 3.25],
    // Begin with both feet planted on the curved edge before the
    // spectator has a route. The trailing toe still has to roll over it.
    [8, 109423, 48, 179, .9, null, 1.25, lip(.057, -.94, .16)],
    // A long frame on toe-off and an ordinary bend on a short stride.
    [1, 93, 20, 112, 1.89],
    [0, 39, 24, 72, 1.55],
    [0, 35, 60, 168, 2.94, [16, 20, 43, 17, 25, 67, 12], 1.25],
    [6, 35, 90, -172, 2.94, [11, 8, 9, 16, 12, 11, 16, 34, 17]],
    [0, 35, 90, -172, 2.94, [11, 8, 9, 16, 12, 11, 16, 34, 17], 1.25],
    // Walk onto the lip, turn back and roll off it. The heel and
    // ball can still be on the slope after the toe reaches level ground.
    [0, 43, 21, -176, 1.53, null, 4, lip(.057, -.94, .16)],
    [6, 2487, 90, -163, 1.63, null, 4, lip(.045, -.86, .125, .27)],
    [3, 6981, 30, 168, 1.63, [16, 20, 43, 17, 25, 67, 12], 4, lip(.045, -.86, .125, .27)],
    [2, 603, 144, 168, 1.15, [11, 8, 9, 16, 12, 11, 16, 34, 17], 4.15, lip(.06, -.48, .165)],
  ]) {
    it(`keeps role ${role} stepping through ${degrees} degrees${ground === level ? "" : " over a lip"} with ${jitter ? "uneven" : hz + " Hz"} updates`, () => {
      const { cl, ctx, a, feet, x, z } = startRoute(role, seed, hz, degrees, pace, length, ground);
      const frames = new Float64Array(31 * 12), points = new Float64Array(24);
      const hip = 14 * 12 + 9, ankle = 17 * 12 + 9, other = 13 * 12;
      let shins = Infinity, boots = Infinity, stance = Infinity, knee = 0;
      let width = 0, reach = 0;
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
        // Measure across the hips so a long stride forward still fits.
        // A wide swing can be useful, but a nearly straight supporting
        // leg should not be stranded far to one side as the hips turn.
        if (Math.abs(g.w) > 2.1) {
          const dx = frames[hip] - frames[hip + other], dz = frames[hip + 2] - frames[hip + other + 2];
          const scale = Math.hypot(dx, dz) * a.scale;
          const across = (i, j) => ((frames[i] - frames[j]) * dx + (frames[i + 2] - frames[j + 2]) * dz) / scale;
          width = Math.max(width, across(ankle, ankle + other));
          if (g.U[0] < 0 && g.leg[3] < .4) reach = Math.max(reach, across(ankle, hip));
          if (g.U[1] < 0 && g.leg[9] < .4) reach = Math.max(reach, across(hip + other, ankle + other));
        }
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
      expect(sink).toBeGreaterThan(ground === level ? -.002 : -.0085);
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
      expect(width).toBeLessThan(.67);
      expect(reach).toBeLessThan(.36);
    });
  }

  // A long frame on the way down can move a heel over the lip
  // after it has started dragging across the higher ground.
  for (const [role, seed, degrees, pace, length, ground] of [
    [0, 96710, -172, 1.8, 1.5, lip(.057, -.94, .16)],
    [3, 99359, 172, 2.2, 4, lip(.045, -.86, .125, .27)],
  ]) {
    it(`keeps the heel clear on a descent at ${pace} m/s with uneven frames`, () => {
      const { cl, ctx, a, feet } = startRoute(role, seed, 120, degrees, pace, length, ground);
      const ms = [16, 20, 43, 17, 25, 67, 12];
      let slide = 0, gap = 0, sink = 0, steps = 0;
      const plant = e => {
        if (e && e.time > .06) { steps++; slide = Math.max(slide, e.slide); }
      };
      for (let i = 0, t = 0; t < 2 * length / pace + 3; i++) {
        const dt = ms[(i + seed) % ms.length] / 1000;
        cl.update(dt, ctx); t += dt;
        feet.look(F, a, ground, dt, plant);
        if (a.tread.run < .35) gap = Math.max(gap, feet.low);
        sink = Math.min(sink, feet.low);
      }
      feet.on.forEach(plant);
      cl.dispose();
      expect(steps).toBeGreaterThan(8);
      expect(slide).toBeLessThan(.015);
      expect(gap).toBeLessThan(.012);
      expect(sink).toBeGreaterThan(-.0085);
    });
  }
});
