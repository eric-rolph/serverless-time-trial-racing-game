import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { CROWD_LIFE_LIMITS, CrowdLife } from "../public/js/crowd-life.js";
import { BODIES, readPeople } from "../public/js/people-near.js";
import { beyond } from "../../tools/gait_check.mjs";

const { HIGHFIVE, CHEER, IDLE } = CROWD_LIFE_LIMITS.acts;
const V = THREE.Vector3;
function friends(seed, hz, site, grade = 0) {
  const sampleGroundHeight = x => grade * x, layout = { sampleGroundHeight, worldColliders: [] };
  const userData = { sampleGroundHeight, layout };
  if (site === "bank") {
    userData.banks = [{ id: 0, idx: 0, side: 1, base: [0, 0, -3], th: [1, 0, 0], sh: [0, 0, -1],
      out: 1, L: 40, depth: 12, rise: 4, rows: 9 }];
  } else {
    userData.crowdStands = [{ base: [0, 0, 0], right: [1, 0, 0], fwdOut: [0, 0, 1], L: 54, tiers: 9,
      aisleXs: [0], isMain: true, emptySeats: [{ frontX: 0, frontHalf: 3.5 }] }];
  }
  const cl = new CrowdLife({ THREE, scene: new THREE.Scene(), ambience: { userData }, layout, effects: {}, seed });
  cl.externalCamps = cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = cl._figWait = 1e6;
  if (site === "aisle") cl._anchors = cl._anchors.filter(a => a.kind === 1);
  expect(cl.triggerVignette("celebrate", new V(0, 0, site === "bank" ? -16.8 : 0))).toBe(true);
  const scene = cl._vigs.find(v => v.active);
  expect(scene.k).toBe(2);
  const pair = [cl._actors[scene.a[0]], cl._actors[scene.a[1]]], a = pair[0];
  const ctx = { carPos: new V(), carSpeed: 0, rivals: null, caution: false, paused: false, flagMode: 0,
    camPos: new V(a.x, a.y + 2.1, a.z + 6), camFwd: new V(0, -.15, -1).normalize() };
  const tick = i => {
    ctx.carPos.set(scene.x, scene.y, scene.z + (i >= hz && i < 1.57 * hz ? 28 : 400));
    cl.update(1 / hz, ctx);
  };
  return { pair, cl, scene, tick };
}

function point(a, o, x, y, z) {
  const v = k => new V().fromArray(a.fr, o + k);
  return v(9).addScaledVector(v(0), x).addScaledVector(v(3), y).addScaledVector(v(6), z);
}

// Read the final frames and both wrist channels, after cup and pane constraints.
function palm(a) {
  const [, , roll, bend] = a.cupWrist;
  const v = k => new V().fromArray(a.fr, 60 + k);
  const x = v(0).multiplyScalar(Math.cos(roll)).addScaledVector(v(6), -Math.sin(roll));
  const n = x.clone().multiplyScalar(Math.cos(bend)).addScaledVector(v(3), Math.sin(bend));
  const y = v(3).multiplyScalar(Math.cos(bend)).addScaledVector(x, -Math.sin(bend));
  const p = v(9).addScaledVector(v(3), .05).addScaledVector(y, -.05).addScaledVector(n, .035 + .01342 * a.skinGirth);
  return { p, n: n.normalize(), roll };
}

describe("friends celebrating in the crowd", () => {
  it.each([[14, 60, "bank", 0], [7, 24, "bank", .10], [5, 120, "front", 0], [10, 60, "aisle", 0]])(
    "meets once then recoils and lowers the arms, seed %i at %i Hz on %s", (seed, hz, site, grade) => {
      const { cl, pair, tick } = friends(seed, hz, site, grade);
      const cups = pair.map(a => a.propL), states = [];
      let prev, closest = Infinity, count = 0, duration = 0, active = false, speed = 0, roll = 0, bad = 0;
      for (let i = 0; i < 5.48 * hz; i++) {
        tick(i);
        const [a, b] = pair, now = pair.map(palm), [l, r] = now;
        if (a.act !== states.at(-1)) states.push(a.act);
        if (a.act !== b.act || !a.posed || !b.posed || beyond(a.fin) || beyond(b.fin)) bad++;
        if (prev) for (let k = 0; k < 2; k++) {
          speed = Math.max(speed, now[k].p.distanceTo(prev[k].p) * hz);
          roll = Math.max(roll, Math.abs(now[k].roll - prev[k].roll) * hz);
        }
        prev = now;
        const d = l.p.distanceTo(r.p);
        if (a.act === HIGHFIVE) closest = Math.min(closest, d);
        const touch = d < .008 && l.n.dot(r.n) < -.98;
        if (touch && !active) {
          count++;
          expect(i / hz).toBeGreaterThan(1.60);
          expect(i / hz).toBeLessThan(1.83);
          for (const actor of pair) {
            const j = actor.mi * 8 + 4;
            expect(cl._palm.array[j + 1]).toBeCloseTo(-actor.cupWrist[3], 5);
            expect(cl._palm.array[j + 2]).toBeCloseTo(-3, 4);
          }
        }
        if (touch) duration += 1 / hz;
        active = touch;
      }
      expect(closest).toBeLessThan(.002);
      expect(count).toBe(1);
      expect(duration).toBeGreaterThan(.055);
      expect(duration).toBeLessThan(.17);
      expect(speed).toBeLessThan(5);
      expect(roll).toBeLessThan(17);
      expect(bad).toBe(0);
      expect(states).toEqual([IDLE, HIGHFIVE, CHEER, IDLE]);
      expect(pair.map(a => a.propL)).toEqual(cups);
      expect(pair.every(a => !a.cupWrist[5])).toBe(true);
      cl.dispose();
    });

  it.each([[76, 30], [55, 30], [9, 120]])("clears the next step and handholds, seed %i at %i Hz", (seed, hz) => {
    const { cl, pair, tick, scene } = friends(seed, hz, "aisle");
    const z = scene.row * 1.06;
    let margin = Infinity, rail = Infinity, shoes = Infinity;
    for (let i = 0; i < 5.5 * hz; i++) {
      tick(i);
      for (const o of [72, 84]) for (const b of [72, 84]) {
        const p = point(pair[0], o, 0, -.08, .17), q = point(pair[1], b, 0, -.08, .17);
        shoes = Math.min(shoes, p.distanceTo(q));
      }
      for (const a of pair) {
        for (const o of [72, 84]) for (const x of [-.044, .044]) for (const toe of [-.052, .186]) {
          const p = point(a, o, x, -.079, toe);
          margin = Math.min(margin, p.z - z, z + .72 - p.z);
        }
        // Top of the front post in standStairs, which a lowering hand can strike.
        const post = new V(Math.sign(a.x) * .55, a.y + .93, z);
        for (const o of [48, 60]) {
          // Keep the finger pad clear as well as the wrist on the return.
          const tip = point(a, o, o === 60 ? .019 : 0, -.12, 0);
          rail = Math.min(rail, point(a, o, 0, 0, 0).distanceTo(post), tip.distanceTo(post));
        }
      }
    }
    expect(margin).toBeGreaterThan(.01);
    expect(shoes).toBeGreaterThan(.12);
    expect(rail).toBeGreaterThan(.075);
    cl.dispose();
  });

  it("withdraws a solved wrist when the partner leaves at contact", () => {
    const { cl, pair: [a, b], tick } = friends(14, 60, "bank");
    for (let i = 0; i <= 106; i++) tick(i);
    expect(a.cupWrist[5]).toBeCloseTo(1, 5);
    cl._freeActor(b);
    let prior = palm(a).p, step = 0;
    for (let i = 107; i <= 125; i++) {
      tick(i);
      const p = palm(a).p;
      step = Math.max(step, p.distanceTo(prior));
      prior = p;
    }
    expect(a.active).toBe(true);
    expect(a.cupWrist[5]).toBe(0);
    expect(step).toBeLessThan(.11);
    cl.dispose();
  });

  it("has valid open-hand offsets on each adult spectator mesh at each detail level", () => {
    const bin = gunzipSync(readFileSync(new URL("../public/models/people.bin", import.meta.url)));
    const mesh = readPeople(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length));
    for (const [body, name] of BODIES.entries()) if (name !== "child") for (let level = 0; level < 3; level++) {
      const { start, count } = mesh.ranges[3 * body + level];
      let min = Infinity, max = -Infinity;
      for (const i of mesh.idx.subarray(start, start + count)) {
        const j = 4 * i;
        if (mesh.bone[j] !== 6 || mesh.ex[j + 1] <= 152) continue;
        const x = (mesh.uv[j + 3] - 32768) * .000002;
        min = Math.min(min, x); max = Math.max(max, x);
      }
      expect(min).toBeGreaterThan(-.060);
      expect(max).toBeGreaterThan(.001);
    }
  });
});
