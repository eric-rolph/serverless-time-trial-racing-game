import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { createCrowdSystem } from "../public/js/crowd-mesh.js";
import { DrawnSolids } from "../public/js/drawn-solids.js";

const dt = 1 / 30;
function audience({ seed = 137, effects = {}, worldColliders = [], mesh = null } = {}) {
  const ground = () => 0, scene = new THREE.Scene();
  const layout = { sampleGroundHeight: ground, worldColliders };
  const ambience = { userData: { layout, sampleGroundHeight: ground, setCrowdReaction: mesh?.setReaction } };
  const cl = new CrowdLife({ scene, ambience, layout, THREE, effects, seed });
  cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = 1e8;
  const ctx = { carPos: new THREE.Vector3(0, 0, 16), carSpeed: 0, camPos: new THREE.Vector3(0, 3, -17), camFwd: new THREE.Vector3(0, 0, 1), paused: false };
  const add = (x, z) => cl._actors[cl._spawn(0, x, 0, z, 0, null)];
  const fans = () => Array.from({ length: 36 }, (_, i) => add((i % 12 - 6) * 0.75, Math.floor(i / 12) * 1.6));
  function run(sec, during) {
    for (let i = 0; i < Math.round(sec / dt); i++) {
      cl.update(dt, ctx);
      during?.(dt * (i + 1));
    }
  }
  return { cl, ctx, add, fans, run };
}

// Forward vector and translation of the head as drawn, not the requested gaze.
function facing(a, at) {
  const f = a.fr, x = at.x - f[45], z = at.z - f[47];
  return (x * f[42] + z * f[44]) / (Math.hypot(x, z) * Math.hypot(f[42], f[44]));
}

describe("seeing an event together", () => {
  it("staggers actual first gestures, intensity, pose choices and recovery, repeatably", () => {
    function sample() {
      const r = audience(), fans = r.fans();
      r.run(0.4);
      const event = () => r.cl.notify("overtake", { gained: 2 });
      event();
      const starts = new Map(), stops = new Map(), kinds = new Set();
      r.run(7, t => {
        for (const a of fans) {
          if (a.react && !starts.has(a)) { starts.set(a, t); kinds.add(a.react); }
          if (!a.react && starts.has(a) && !stops.has(a)) stops.set(a, t);
        }
      });
      const times = [...starts.values()], ends = [...stops.values()];
      expect(times.length).toBeGreaterThan(20);
      expect(times.length).toBeLessThan(36);
      expect(ends.length).toEqual(times.length);
      expect(kinds.size).toBeGreaterThanOrEqual(4);
      expect(new Set(times).size).toBeGreaterThanOrEqual(9);
      expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan(0.55);
      expect(Math.max(...ends) - Math.min(...ends)).toBeGreaterThan(1.8);
      event();
      expect(fans.some(a => a.reply && !starts.has(a))).toBe(true);
      return [times, ends, [...kinds]];
    }
    expect(sample()).toEqual(sample());
  });

  it("lets nearby friends lead each other, with room for individual timing", () => {
    const { cl, fans, run } = audience(), row = fans();
    run(0.5);
    let close = 0, apart = 0, count = 0;
    for (let e = 0; e < 30; e++) {
      if (e) run(1.5);
      cl.notify("crash", { level: 1, pos: { x: -20, y: 0, z: 40 } });
      for (let i = 0; i < 10; i += 4) {
        close += Math.abs(row[i].gazeWait - row[i+1].gazeWait);
        apart += Math.abs(row[i].gazeWait - row[i+2].gazeWait);
        count++;
      }
    }
    expect(close / count).toBeGreaterThan(0.03);
    expect(apart / count).toBeGreaterThan(close / count * 1.1);
  });

  it("recognises a succession of contacts along the same rail as the same impact", () => {
    const { cl, run, fans } = audience(), row = fans();
    run(0.3);
    const pos = new THREE.Vector3(-82, 0, 72);
    cl.notify("crash", { level: 1, pos });
    const seed = cl._cue.seed;
    run(1.32, t => {
      cl.notify("crash", { level: 1, pos: { x: pos.x + t * 5, y: 0, z: pos.z } });
    });
    expect(cl._cue.seed).toBe(seed);
    expect(cl._cue.age).toBeGreaterThan(1.3);
    expect(row.every(a => a.gazeWait <= 0 && a.gazeT > 0)).toBe(true);
    cl.notify("crash", { level: 2, pos });
    expect(cl._cue.seed).not.toBe(seed);
  });

  it("continues to face an impact across the circuit as another car goes by, then releases it", () => {
    const { cl, ctx, run, fans } = audience(), row = fans();
    const pos = new THREE.Vector3(-135, 1, 95);
    ctx.rivals = [{ pos: new THREE.Vector3(104, 0, 13), speed: 38 }];
    run(0.5);
    cl.notify("crash", { level: 1, pos });
    expect(row.every(a => a.gazeWait > 0.5)).toBe(true);
    run(1.1, () => { ctx.rivals[0].pos.x -= 38 * dt; });
    cl.notify("near_miss", { pos: ctx.rivals[0].pos });
    cl.notify("overtake", { gained: 1 });
    run(1.5, () => { ctx.rivals[0].pos.x -= 38 * dt; });
    expect(row.filter(a => facing(a, pos) > 0.94).length).toBeGreaterThan(30);
    expect(row.every(a => a.gazeCar === null && a.gazeX === pos.x && a.gazeT > 0)).toBe(true);
    expect(row.every(a => !a.panicStage)).toBe(true);
    run(5);
    expect(row.every(a => a.gazeCar || a.gazeT <= 0)).toBe(true);
  });

  it("does not let paused, cancelled or solemn scenes leak queued celebrations", () => {
    const { cl, ctx, fans, run } = audience(), row = fans();
    run(0.2);
    cl.notify("checkered", { win: true });
    const pending = row.filter(a => a.reply);
    expect(pending.length).toBeGreaterThan(15);
    const waits = pending.map(a => a.replyWait);
    ctx.paused = true;
    run(1.5);
    expect(pending.map(a => a.replyWait)).toEqual(waits);
    expect(cl._cue.age).toBe(0);
    ctx.paused = false;
    cl.notify("caution", { on: true });
    expect(pending.every(a => !a.reply)).toBe(true);
    expect(cl._cue.radius).toBe(0);
    cl.notify("caution", { on: false });
    cl.notify("overtake", { gained: 1 });
    cl.keepQuiet(true, 0, 10);
    run(1.5);
    expect(row.every(a => !a.reply && !a.react)).toBe(true);
  });
});

describe("surprise hazards", () => {
  it("shares one forest index and checks both sides of a bucket boundary", () => {
    const planted = [
      { x: 7.9, z: -8.1, H: 12 }, { x: 7.8, z: -12, H: 2, R: 2.6 },
      { x: -76, z: 805, H: 2, R: 1.7 }, { x: -11, z: 0, H: 0.2, R: 4 },
    ];
    const world = { userData: { forest: { planted } } };
    const brief = new DrawnSolids(world), walking = new DrawnSolids(world);
    brief.near(0, 0); brief.near(-76, 805);
    walking.indexForest();
    const another = new DrawnSolids(world);
    another.near(-76, 805);
    expect(another.wood).toBe(walking.wood);
    const cells = walking.wood.heads.size;
    for (const { x, z } of planted) {
      walking.near(x, z);
      for (let i = -18; i <= 18; i++) for (let k = -18; k <= 18; k++) {
        const p = [x + i * 0.101, z + k * 0.101, 0.26];
        expect(walking.hit(...p)).toBe(brief.hit(...p));
      }
    }
    expect(walking.wood.heads.size).toBe(cells);
    expect(walking.tiles.size).toBe(0);
  });

  it("keeps hold of a child's hand when a fire starts during the evacuation", () => {
    const { cl, run } = audience();
    const child = cl._castOf(cl.castClaim("KID", 3, 0, 0));
    const adult = cl._castOf(cl.castClaim("GUEST", 3.6, 0, 0));
    run(0.5);
    cl.notify("crash", { level: 3, pos: { x: 0, y: 0, z: 0 } });
    for (let i = 0; i < 210 && child.panicStage !== 8; i++) run(dt);
    expect(child.panicStage).toBe(8);
    run(0.4);
    const pos = { x: child.x - 0.7, y: 0, z: child.z };
    cl.notify("fire", { id: 51, pos, radius: 2.3, durationSec: 30 });
    let held = 0;
    run(6, () => {
      if (Math.hypot(child.x - pos.x, child.z - pos.z) > 4.2) return;
      expect(child.pair).toBe(adult.i);
      expect(Math.hypot(child.x - adult.x, child.z - adult.z)).toBeLessThan(0.7);
      held += dt;
    });
    expect(held).toBeGreaterThan(1);
    for (const a of [child, adult]) expect(Math.hypot(a.x - pos.x, a.z - pos.z)).toBeGreaterThan(5);
  });

  it("gives a fallen spectator time to get up when flames follow a crash", () => {
    const { cl, run, add } = audience();
    const fan = add(2, 0);
    fan.seed = 0.21;
    const pos = { x: 0, y: 0, z: 0 };
    cl.notify("crash", { level: 3, pos });
    for (let i = 0; i < 48 && fan.panicStage !== 2; i++) run(dt);
    expect(fan.panicStage).toBe(2);
    cl.notify("fire", { id: 52, pos, radius: 2.2, durationSec: 20 });
    run(0.1);
    expect(fan.panicStage).toBe(2);
    let up = 0;
    run(7, () => { if (fan.panicStage === 3) up += dt; });
    expect(up).toBeGreaterThan(0.8);
    expect(Math.hypot(fan.x, fan.z)).toBeGreaterThan(5);
  });

  it("moves people even from the precise impact point and avoids fences between samples", () => {
    const wall = { pos: [2.1, 0.8, 0], half: [0.075, 0.8, 2.4], yaw: 0 };
    const { cl, run, add } = audience({ worldColliders: [wall] });
    const at = add(0, 0), side = add(0.85, 0);
    cl.notify("wreck", { level: 2, pos: { x: 0, y: 0, z: 0 } });
    let crossed = false;
    run(5, () => {
      for (const a of [at, side]) if (cl.casualties.solids.hit(a.x, a.z, 0.16)) crossed = true;
    });
    expect(crossed).toBe(false);
    expect(Math.hypot(at.x, at.z)).toBeGreaterThan(4);
    expect(Math.hypot(side.x, side.z)).toBeGreaterThan(4);
  });

  it("changes course when a second fire cuts off an escape", () => {
    const { cl, run, add } = audience(), fan = add(1, 0);
    cl.notify("fire", { id: 1, pos: { x: 0, y: 0, z: 0 }, radius: 2.5 });
    for (let i = 0; i < 90 && fan.x < 3.3; i++) run(dt);
    expect(fan.panicStage).toBe(4);
    const pos = { x: fan.x + 1.7, y: 0, z: fan.z };
    cl.notify("fire", { id: 2, pos, radius: 2.5 });
    let closest = Infinity;
    run(6, () => {
      closest = Math.min(closest, Math.hypot(fan.x - pos.x, fan.z - pos.z));
    });
    expect(closest).toBeGreaterThan(1.5);
    expect(Math.hypot(fan.x, fan.z)).toBeGreaterThan(4.4);
    expect(Math.hypot(fan.x - pos.x, fan.z - pos.z)).toBeGreaterThan(4.4);
  });

  it("catches a delayed engine fire, releases a seated guest and preserves rescue, deck and casualty ownership", () => {
    let burning = false;
    const effects = { getEngineFirePos: out => burning ? out.set(0, 0.6, 16) : null };
    const { cl, run } = audience({ effects });
    const guest = cl.castClaim("GUEST", 0, 0, 16);
    cl.castPlace(guest, 0.4, 0, 16, 1, 0.2);
    const medic = cl.castClaim("MEDIC", 1, 0, 16), upper = cl.castClaim("GUEST", 1, 4, 16);
    const aid = cl._castOf(cl.castClaim("GUEST", -0.4, 0, 16));
    aid.taken = 1;
    run(2);
    expect(cl.castScared(guest)).toBe(false);
    burning = true;
    run(0.1);
    expect(cl.castScared(guest)).toBe(true);
    expect(cl._castOf(guest).set).toBe(false);
    expect(cl.castPlace(guest, 0.4, 0, 16, 1)).toBe(false);
    expect([medic, upper].every(h => !cl.castScared(h))).toBe(true);
    expect(aid.panicStage).toBe(0);
    const late = cl.castClaim("HELPER", 1.5, 0, 16);
    run(5);
    for (const h of [guest, late]) {
      const a = cl._castOf(h);
      expect(Math.hypot(a.x, a.z - 16)).toBeGreaterThan(5);
      expect(cl.castScared(h)).toBe(false);
    }
    burning = false;
    run(0.1);
    expect(cl.stats.fires).toBe(0);
  });

  it("holds independent clearances for live fires and two occupied car slots, easing out and resetting", () => {
    const mesh = createCrowdSystem(), shader = { uniforms: {} };
    mesh.bind(shader);
    const u = shader.uniforms, fire = { id: 7, active: true };
    const { cl, run } = audience({ mesh, effects: { getWorldFires: () => [fire] } });
    for (let i = 0; i < 2; i++) mesh.setClear(50 * i, 0, 20, 3, 1, i);
    const pos = new THREE.Vector3(12, 0.5, -1);
    cl.notify("fire", { id: 7, pos, radius: 3, durationSec: 90 });
    cl.notify("fire", { id: 8, pos: new THREE.Vector3(80, 0, 0), radius: 3, durationSec: 20 });
    run(0.5);
    expect(u.uCrowdLook.value.x).toBe(80);
    expect(u.uCrowdHeatN.value).toBe(2);
    const h = u.uCrowdHeat.value[0];
    expect(h.w).toBeGreaterThan(0.1);
    expect(h.w).toBeLessThan(0.5);
    run(4);
    expect(h.w).toBe(1);
    expect(h.z).toBeGreaterThan(4);
    cl.notify("driver_ok", { pos, unhurt: 1 });
    cl.notify("scene_clear", { pos });
    run(0.25);
    expect(cl.joy).toBe(0);
    expect(cl.applause).toBe(0);
    expect(mesh.uniforms.clear.value.map(s => s.w)).toEqual([1, 1]);
    fire.active = false;
    run(1);
    expect(h.w).toBeGreaterThan(0.5);
    expect(h.w).toBeLessThan(1);
    run(6);
    expect(u.uCrowdHeatN.value).toBe(1);
    cl.reset();
    expect(u.uCrowdHeatN.value).toBe(0);
    expect(u.uCrowdLook.value.w).toBe(0);
    mesh.dispose();
  });
});
