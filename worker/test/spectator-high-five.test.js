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
  if (site === "zone") {
    userData.raceDaySites = { fanZones: [{ pos: [0, 0, 0], right: [1, 0, 0], fwdOut: [0, 0, 1] }] };
  } else if (site === "bank") {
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
  if (site === "top") cl._anchors = cl._anchors.filter(a => a.kind === 4);
  expect(cl.triggerVignette("celebrate", new V(0, 0, site === "bank" ? -16.8 : 0))).toBe(true);
  const scene = cl._vigs.find(v => v.active);
  expect(scene.k).toBe(2);
  const pair = [cl._actors[scene.a[0]], cl._actors[scene.a[1]]], a = pair[0];
  const ctx = { carPos: new V(), carSpeed: 0, rivals: null, caution: false, paused: false, flagMode: 0,
    camPos: new V(a.x, a.y + 2.1, a.z + 6), camFwd: new V(0, -.15, -1).normalize() };
  const tick = (i, nearby = i >= hz && i < 1.57 * hz) => {
    ctx.carPos.set(scene.x, scene.y, scene.z + (nearby ? 28 : 400));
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
  const wrist = v(9).addScaledVector(v(3), .05);
  const p = wrist.clone().addScaledVector(y, -.05).addScaledVector(n, .035 + .01342 * a.skinGirth);
  const tip = wrist.clone().addScaledVector(y, -.17).addScaledVector(n, .019);
  return { p, n: n.normalize(), roll, wrist, tip };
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

  it.each([[1, 60, "zone"], [20, 120, "front"], [10, 24, "aisle"], [2, 30, "top"]])(
    "clears the shirt and drinks throughout the turn, seed %i at %i Hz on %s", (seed, hz, site) => {
      const { cl, pair, tick } = friends(seed, hz, site);
      const cups = pair.filter(a => a.propL >= 0).map(a => cl._props[a.propL]);
      if (site === "zone") expect(cups).toHaveLength(2);
      let torso = Infinity, drink = Infinity, speed = 0;
      const previous = [];
      for (let i = 0; i < 5.5 * hz; i++) {
        tick(i);
        for (const [id, a] of pair.entries()) {
          const elbow = point(a, 60, 0, .29, 0), { wrist, tip } = palm(a);
          if (previous[id]) speed = Math.max(speed, previous[id].distanceTo(elbow) * hz);
          previous[id] = elbow;
          // Transform the full forearm and hand into the turning rib cage.
          // The ellipse includes room for the sleeve around the bone.
          const origin = new V().fromArray(a.fr, 33);
          const axis = j => new V().fromArray(a.fr, j).divideScalar(a.scale * a.scale);
          const X = axis(24), Y = axis(27), Z = axis(30);
          for (const [u, v] of [[elbow, wrist], [wrist, tip]]) for (let k = 0; k <= 8; k++) {
            const p = u.clone().lerp(v, k / 8);
            for (const cup of cups) {
              const dy = Math.max(0, cup.y - p.y, p.y - cup.y - .14);
              drink = Math.min(drink, Math.hypot(p.x - cup.x, dy, p.z - cup.z));
            }
            p.sub(origin);
            if (p.dot(Y) >= -.07 && p.dot(Y) < .395)
              torso = Math.min(torso, Math.hypot(p.dot(X) / .24, (p.dot(Z) - .015) / .20));
          }
        }
      }
      expect(torso).toBeGreaterThan(1);
      if (cups.length) expect(drink).toBeGreaterThan(.085);
      expect(speed).toBeLessThan(5);
      cl.dispose();
    });

  it("moves through contact, yields on planted feet and relaxes the leading fingers first", () => {
    const { cl, pair: [a, b], tick } = friends(1, 60, "zone");
    const axis = new V(b.x - a.x, 0, b.z - a.z).normalize();
    const midpoint = () => palm(a).p.lerp(palm(b).p, .5).dot(axis);
    const soles = () => [72, 84].map(o => point(b, o, 0, -.08, 0));
    for (let i = 0; i <= 104; i++) tick(i);
    const start = midpoint(), feet = soles(), hip = b.fr[22];
    for (let i = 105; i <= 108; i++) {
      tick(i);
      expect(palm(a).p.distanceTo(palm(b).p)).toBeLessThan(.008);
    }
    expect(midpoint() - start).toBeGreaterThan(.005);
    for (let i = 109; i <= 118; i++) tick(i);
    expect(hip - b.fr[22]).toBeGreaterThan(.008);
    expect(b.cupWrist[5] - a.cupWrist[5]).toBeGreaterThan(.12);
    for (const [id, p] of soles().entries()) expect(p.distanceTo(feet[id])).toBeLessThan(.01);
    for (let i = 119; i <= 216; i++) tick(i);
    const reach = actor => (palm(actor).p.y - actor.y) / actor.scale;
    expect(reach(a) - reach(b)).toBeGreaterThan(.12);
    cl.dispose();
  });

  it.each([[14, 24], [7, 60], [14, 120]])("looks up in answer and turns back first, seed %i at %i Hz", (seed, hz) => {
    const { cl, pair, tick } = friends(seed, hz, "bank");
    const [a, b] = pair, axis = new V(b.x - a.x, 0, b.z - a.z).normalize();
    const marks = [{}, {}];
    for (let i = 0; i < 3 * hz; i++) {
      tick(i);
      if (i < hz) continue;
      for (const [k, actor] of pair.entries()) {
        // Read the actual head and chest axes halfway through each turn.
        const m = marks[k], t = i / hz, dir = k ? -1 : 1;
        const facing = o => dir * new V().fromArray(actor.fr, o).normalize().dot(axis) > .74;
        if (facing(42)) m.look ??= t;
        else if (t > 2) m.back ??= t;
        if (facing(30)) m.turn ??= t;
        else if (t > 2) m.return ??= t;
        if ((palm(actor).p.y - actor.y) / actor.scale > 1.10) m.offer ??= t;
        if ((actor.fr[58] - actor.y) / actor.scale > 1.36) m.cheer ??= t;
      }
    }
    const [lead, answer] = marks;
    expect(lead.look).toBeLessThan(lead.turn);
    expect(answer.look - lead.look).toBeGreaterThan(.07);
    expect(answer.turn - lead.turn).toBeGreaterThan(.04);
    expect(answer.offer - lead.offer).toBeGreaterThan(.02);
    expect(lead.back - answer.back).toBeGreaterThan(.13);
    expect(lead.return - answer.return).toBeGreaterThan(.13);
    if (a.propL < 0 && b.propL < 0) expect(lead.cheer - answer.cheer).toBeGreaterThan(.12);
    else expect(pair.every((actor, k) => actor.propL >= 0 && !marks[k].cheer)).toBe(true);
    cl.dispose();
  });

  it("absorbs the downhill return step without dropping the hips on heel strike", () => {
    const { cl, pair, tick } = friends(14, 120, "bank", -.12);
    const heights = [0, 0];
    let speed = 0;
    for (let i = 0; i < 4 * 120; i++) {
      tick(i);
      for (const [k, a] of pair.entries()) {
        if (i > 2 * 120) speed = Math.max(speed, Math.abs(a.fr[22] - heights[k]) * 120);
        heights[k] = a.fr[22];
      }
    }
    expect(speed).toBeLessThan(.75);
    cl.dispose();
  });

  it.each([[76, 30], [55, 30], [9, 120], [79, 60]])("clears the next step and handholds, seed %i at %i Hz", (seed, hz) => {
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

  it.each([106, 118])("withdraws without reopening when the partner leaves at tick %i", tickLeft => {
    const { cl, pair: [a, b], tick } = friends(14, 60, "bank");
    for (let i = 0; i <= tickLeft; i++) tick(i);
    let spread = a.cupWrist[5];
    if (tickLeft === 106) expect(spread).toBeCloseTo(1, 5);
    else expect(spread).toBeGreaterThan(.3);
    cl._freeActor(b);
    let prior = palm(a).p, step = 0;
    for (let i = tickLeft + 1; i <= tickLeft + 19; i++) {
      tick(i);
      const p = palm(a).p;
      step = Math.max(step, p.distanceTo(prior));
      prior = p;
      expect(a.cupWrist[5]).toBeLessThanOrEqual(spread);
      spread = a.cupWrist[5];
    }
    expect(a.active).toBe(true);
    expect(a.cupWrist[5]).toBe(0);
    expect(step).toBeLessThan(.11);
    cl.dispose();
  });

  it("waits for a new shared cue after one spectator briefly cheers during the lift", () => {
    const { cl, pair: [a, b], tick } = friends(14, 60, "bank");
    for (let i = 0; i < 84; i++) tick(i);
    const cue = a.f_hf;
    let spread = a.cupWrist[5], prior = palm(a).p, speed = 0, next = Infinity;
    expect(spread).toBeGreaterThan(.1);
    b.react = CHEER;
    b.reactT = .106;
    for (let i = 84; i < 430; i++) {
      tick(i);
      const p = palm(a).p;
      speed = Math.max(speed, 60 * p.distanceTo(prior));
      prior = p;
      if (a.f_hf === cue) {
        expect(a.cupWrist[5]).toBeLessThanOrEqual(spread);
        spread = a.cupWrist[5];
      } else if (a.f_hf === b.f_hf) next = Math.min(next, p.distanceTo(palm(b).p));
    }
    expect(speed).toBeLessThan(5);
    expect(spread).toBe(0);
    expect(next).toBeLessThan(.002);
    cl.dispose();
  });

  it.each([14, 7])("comes down to a repeat strike from the cheer, seed %i", seed => {
    const { cl, pair, tick } = friends(seed, 60, "bank");
    let previous, hits = 0, touching = false, speed = 0, low = Infinity;
    for (let i = 0; i < 430; i++) {
      tick(i, i >= 60 && i < 278);
      const now = pair.map(palm), [l, r] = now;
      const meet = l.p.distanceTo(r.p) < .008 && l.n.dot(r.n) < -.98;
      if (meet && !touching) hits++;
      touching = meet;
      if (previous) for (const [k, a] of pair.entries()) {
        speed = Math.max(speed, now[k].p.distanceTo(previous[k].p) * 60);
        if (a.f_hf > 2 && a.act === HIGHFIVE)
          low = Math.min(low, (now[k].p.y - a.y) / a.scale);
      }
      previous = now;
    }
    expect(hits).toBe(4);
    expect(low).toBeGreaterThan(1.3);
    expect(speed).toBeLessThan(5);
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
