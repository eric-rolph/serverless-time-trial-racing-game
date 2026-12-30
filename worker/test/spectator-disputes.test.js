import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { handPoints, skinHand } from "../../tools/cup-contact.mjs";
import { HANDS } from "../public/js/crew-figures.js";
import { readPeople } from "../public/js/people-near.js";
import { afterEach, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";
import { splashHit, shirtDepth } from "../public/js/spill-contacts.js";

const fixtures = [];
afterEach(() => { for (const life of fixtures.splice(0)) life.dispose(); });

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function fixture(seed = 1, hz = 60, stairs = false) {
  const yaw = 0.31, s = Math.sin(yaw), c = Math.cos(yaw);
  const base = [0, 0, 0], right = [c, 0, -s];
  const crowdStands = stairs ? [{ base, right, fwdOut: [s, 0, c], tiers: 12, aisleXs: [0], L: 20 }] : [];
  const fanZones = stairs ? [] : [{ pos: base, right, fwdOut: [-s, 0, -c] }];
  const world = { concessions: [] };
  const ambience = { userData: { crowdStands, raceDayWorld: world, raceDaySites: { fanZones },
    sampleGroundHeight: (x, z) => 0.045 * (x * c - z * s) } };
  const life = new CrowdLife({ THREE, ambience, seed, layout: {}, scene: new THREE.Scene() });
  fixtures.push(life);
  life._camPos.set(0, 1.8, -2.6);
  life._camFwd.set(s, 0, c);
  const start = (name = "spill") => {
    expect(life.triggerVignette(name, new THREE.Vector3())).toBe(true);
    const v = life._vigs.find(scene => scene.active);
    const [a, b, guard] = [0, 1, 2].map(i => life._A(v, i));
    const dt = 1 / hz;
    function run(stop = () => false) {
      for (let i = 0; i < 32 * hz && v.active; ++i) {
        ++life._frame;
        life._time += dt;
        life._stepVignettes(dt);
        life._stepActors(dt);
        life._stepProps(dt);
        if (stop()) return;
      }
      expect(v.active).toBe(false);
    }
    return { v, a, b, guard, r: v.response, run };
  };
  return { life, world, start };
}

describe("spectator disputes", () => {
  it.each([24, 60, 120])("waits for a hit and separates the pair before entry at %i Hz", hz => {
    const { life, start } = fixture(1, hz);
    const { v, a, b, guard, r, run } = start();
    expect(r.guard).toBeTruthy();
    expect(life.triggerVignette("security_run")).toBe(false);
    expect(life.triggerVignette("scuffle")).toBe(false);
    expect(life.stats.securityDispatches).toBe(0);
    let gap = Infinity, opening = Infinity, early = false;
    run(() => {
      gap = Math.min(gap, distance(a, guard), distance(b, guard));
      if (v.phase === 4 && distance(guard, v) < 0.68) opening = Math.min(opening, distance(a, b));
      if (r.called && !r.hit) early = true;
    });
    expect(early).toBe(false);
    expect(r.hit).toBe(true);
    expect(r.touch).toBeGreaterThan(0);
    expect(opening).toBeGreaterThan(1.62);
    expect(opening).toBeLessThan(1.85);
    expect(gap).toBeGreaterThan(0.72);
    expect(life.stats.securityDispatches).toBe(1);
    expect(life.stats.fightsResolved).toBe(1);
    expect(distance(b, r.guard.start)).toBeLessThan(0.15);
    expect(distance(guard, r.guard.hold)).toBeLessThan(0.15);
  });

  it("does not replay a missed splash when the other person comes back into view", () => {
    const { life, start } = fixture();
    const { r, b, run } = start();
    run(() => r.spray?.t > 0.21);
    const spray = r.spray;
    expect(spray).toBeTruthy();
    spray.vx += 12;
    run();
    expect(r.hit).toBe(false);
    expect(life.stats.securityDispatches).toBe(0);
    expect(life.stats.fightsResolved).toBe(0);
    const f = b.fr, depth = shirtDepth(b);
    const [x, y, z] = [0, 1, 2].map(i => f[33 + i] + 0.26 * f[27 + i] + depth * f[30 + i]);
    const late = { active: true, sim: 4, x, y, z, vx: 0, vy: 0, vz: 0, t: 0.25 };
    expect(splashHit(late, b, 1 / 60)).toBe(false);
  });

  it("declines blocked sites and visible arrivals without allocating people", () => {
    const { life, world } = fixture();
    world.solids = { free: () => false };
    expect(life.triggerVignette("scuffle")).toBe(false);
    expect(life.triggerVignette("spill")).toBe(false);
    world.solids = null;
    life._inView = () => true;
    expect(life._startAmbient(CROWD_LIFE_LIMITS.vignettes.indexOf("scuffle"), false)).toBe(-1);
    expect(life._actors.some(a => a.active)).toBe(false);
    expect(life._anchors.some(a => a.busy || a.occupied)).toBe(false);
  });

  it("leaves a lane clear for a passing spectator", () => {
    const { world, start } = fixture();
    const q = { pos: [-20, 0, -1.6], path: { dx: 40, dz: 0 } };
    world.crowds = [{ center: new THREE.Vector3(), r: 14, batch: { list: [q] } }];
    const { a, b } = start();
    for (const actor of [a, b]) expect(Math.abs(actor.z + 1.6)).toBeGreaterThanOrEqual(0.76);
  });

  it.each(["wreck", "interloper", "missing guard"])("cancels without claiming a resolution on %s", reason => {
    const { life, start } = fixture();
    const { v, guard, r, run } = start("scuffle");
    run(() => r.called && guard.moving);
    expect(guard.moving).toBe(true);
    const running = guard.act;
    if (reason === "wreck") life._wreck.active = true;
    if (reason === "interloper") Object.assign(life._actors.at(-1), {
      active: true, vig: -1, x: guard.x, y: guard.y, z: guard.z + 0.3,
    });
    if (reason === "missing guard") life._freeActor(guard);
    life._stepVignettes(1 / 60);
    expect(v.active).toBe(false);
    expect(guard.active && guard.moving).toBe(false);
    if (guard.active) expect(guard.act).not.toBe(running);
    expect(life.stats.fightsResolved).toBe(0);
  });

  it.each(["traffic", "panic"])("releases an undispatched guard on %s", reason => {
    const { life, start } = fixture();
    const { v, guard, r } = start();
    expect(r.guard).toBeTruthy();
    if (reason === "panic") guard.panicStage = 3;
    else Object.assign(life._cars[0], { on: true, x: guard.x, y: guard.y, z: guard.z });
    life._stepVignettes(1 / 60);
    expect(v.active).toBe(false);
    expect(guard.vig).toBe(-1);
    expect(life.stats.securityDispatches).toBe(0);
    expect(life.stats.fightsResolved).toBe(0);
  });

  it("keeps stair interventions verbal and uses one aisle in single file", () => {
    const { life, start } = fixture(8, 36, true);
    const { a, b, guard, r, run } = start("scuffle");
    const st = life._stands[0];
    let cross = 0, gap = Infinity;
    run(() => {
      for (const p of [a, b, guard]) cross = Math.max(cross, Math.abs(p.x * st.rx + p.z * st.rz));
      gap = Math.min(gap, distance(guard, a), distance(a, b));
    });
    expect(r.touch).toBeUndefined();
    expect(r.raised).toBeUndefined();
    expect(cross).toBeLessThan(0.02);
    expect(gap).toBeGreaterThan(0.8);
    expect(life.stats.fightsResolved).toBe(1);
  });

  it("does not put a guard on an occupied stair landing", () => {
    const { life } = fixture(8, 36, true);
    const st = life._stands[0], pos = life._standPt(0, 0, st.tiers * st.stepH, (st.tiers - 1) * st.stepD + 0.22, new THREE.Vector3());
    Object.assign(life._actors[0], pos, { active: true, vig: -1 });
    expect(life.triggerVignette("scuffle")).toBe(false);
    expect(life._actors.filter(a => a.active)).toHaveLength(1);
  });
});

describe("spectator hand contact", () => {
  const bytes = gunzipSync(readFileSync(new URL("../public/models/people.bin", import.meta.url)));
  const mesh = readPeople(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));

  it.each([0, 1, 3, 4, 5, 6])("folds the tips back as the guards meet on adult body %i", body => {
    const { a, b, r, run } = fixture().start();
    a.skinBody = b.skinBody = body;
    run(() => r.touch);
    expect(r.touch).toBeGreaterThan(0);
    const forearm = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
    for (const [actor, right] of [[a, false], [b, true]]) {
      const hand = handPoints(mesh, body, right);
      const tip = Math.min(...hand.pts.map(p => p.y)) + 0.012;
      const tipsAt = angle => {
        let sum = 0, count = 0;
        skinHand(hand, { forearm, elbow: 0, base: [0, 0, 0], curl: Math.sin(angle) }, (_, y, z, bind) => {
          if (bind.y < tip) { sum += y; ++count; }
        });
        return sum / count;
      };
      const closed = tipsAt((right ? actor.rightHand : actor.leftHand)[2]);
      // A grip leaves space for a prop. A fist folds the tips back past
      // the first knuckle without reaching through the wrist at 241 mm.
      expect(closed - tipsAt(HANDS.GRIP[2])).toBeGreaterThan(0.06);
      expect(closed).toBeLessThan(-0.241);
    }
  });

  // Measure the closest skinned finger against the actual oriented box,
  // independently of the knuckle used to solve the arm.
  function gap(life, p, a, right) {
    const mat = life._propArr[p.kind].subarray(p.idx * 16);
    const hand = handPoints(mesh, a.skinBody, right);
    let nearest = Infinity;
    skinHand(hand, {
      forearm: a.fr.subarray(right ? 60 : 48), fromElbow: 0.29, elbow: a.fin[right ? 10 : 7],
      base: [p.x, p.y, p.z], curl: Math.sin((right ? a.rightHand : a.leftHand)[2]),
    }, (x, y, z, bind) => {
      if (bind.y > -0.29) return;
      const dot = i => x * mat[i] + y * mat[i + 1] + z * mat[i + 2];
      nearest = Math.min(nearest, Math.max(Math.abs(dot(0)) - 0.004,
        Math.abs(dot(4) + 0.043) - 0.047, Math.abs(dot(8)) - 0.0765));
    });
    return nearest;
  }

  it.each([0, 1, 3, 4, 5, 6])("keeps the transfer and shirt contact on adult body %i", body => {
    const { life, start } = fixture(3);
    const { v, a, b, r, run } = start();
    a.skinBody = b.skinBody = body;
    const p = r.paper;
    expect(p?.owner).toBe(a.i);
    let previous;
    run(() => {
      if (p.owner === b.i) return true;
      previous = new THREE.Vector3(p.x, p.y, p.z);
    });
    expect(v.phase).toBe(7);
    expect(a.propL).toBe(-1);
    expect(b.propR).toBe(p.gi);
    expect(previous.distanceTo(p)).toBeLessThan(0.004);
    expect(gap(life, p, a, false)).toBeLessThan(0.006);
    expect(gap(life, p, b, true)).toBeLessThan(0.006);
    run(() => r.dab === 1);
    expect(r.take).toBe(1);
    const f = b.fr;
    const depth = ((p.x - f[33]) * f[30] + (p.y - f[34]) * f[31] + (p.z - f[35]) * f[32]) / b.scale ** 2;
    expect(depth - shirtDepth(b)).toBeGreaterThan(0.004);
    expect(depth - shirtDepth(b)).toBeLessThan(0.012);
    expect(gap(life, p, b, true)).toBeLessThan(0.006);
    run();
    expect(life.stats.securityDispatches).toBe(0);
  });

  it("leaves the paper with the giver if the hands cannot meet", () => {
    const { start } = fixture(3);
    const { v, a, b, r, run } = start();
    run(() => v.phase === 3);
    b.x += 2 * r.dx; b.z += 2 * r.dz;
    run();
    expect(r.paper.owner).toBe(a.i);
    expect(b.propR).toBe(-1);
    expect(r.dab).toBeUndefined();
  });
});
