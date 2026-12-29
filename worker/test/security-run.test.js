import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";
import { nearStage } from "../public/js/people-near.js";
import { freeConcourse, securityWindow } from "../public/js/security-run.js";

const event = "security_run", type = CROWD_LIFE_LIMITS.vignettes.indexOf(event);
const fixtures = [];
afterEach(() => { for (const life of fixtures.splice(0)) life.dispose(); });

function fixture(name = "gp", seed = 6) {
  const bytes = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
  const track = parseTrack(Uint8Array.from(bytes).buffer);
  const layout = buildWorldLayout(track);
  const crowdStands = layout.standDefs.map(s => ({ ...s, right: s.th, fwdOut: s.sh.map(q => q * s.out), depth: s.tiers * 1.06 }));
  const ambience = { userData: { ...layout, crowdStands, layout } };
  const life = new CrowdLife({ track, ambience, layout, THREE, scene: new THREE.Scene(), seed });
  fixtures.push(life);
  life._dirTimer = life._pitCd = Infinity;
  const anchor = life._anchors.find(a => a.kind === 512 && freeConcourse(life, a, {}));
  expect(anchor).toBeTruthy();
  const ctx = {
    camPos: new THREE.Vector3(anchor.x + 6, anchor.y + 3, anchor.z + 4),
    camFwd: new THREE.Vector3(-6, -2, -4).normalize(),
  };
  const start = () => {
    expect(life.triggerVignette(event, anchor)).toBe(true);
    const v = life._vigs.find(v => v.active && v.type === type);
    return { v, cast: [0, 1, 2].map(i => life._A(v, i)) };
  };
  return { life, ctx, anchor, layout, start };
}

describe("spectator-side security", () => {
  it("admits a rare, reproducible window independent of frame rate and crowd RNG", () => {
    let eligible = 0, first;
    for (let seed = 1; seed <= 100000; seed++) {
      const t = securityWindow(seed);
      if (!Number.isFinite(t)) continue;
      eligible++;
      first ??= seed;
      expect(t).toBe(securityWindow(seed));
      expect(t).toBeGreaterThanOrEqual(26);
      expect(t).toBeLessThan(84);
    }
    expect(eligible).toBeGreaterThan(400);
    expect(eligible).toBeLessThan(600);
    const { life, ctx, anchor } = fixture("gp", first);
    life._anchors = [anchor];
    // The admission goes through the normal director as a car passes, off camera.
    const i = life._trackIdx(anchor.x, anchor.z);
    ctx.carPos = new THREE.Vector3(life._tx[i], anchor.y, life._tz[i]);
    ctx.carSpeed = 10;
    ctx.camPos.set(anchor.x + 65, anchor.y, anchor.z);
    life._time = life._runAt;
    life._dirTimer = 0;
    life.update(1 / 60, ctx);
    expect(life._vCount[type]).toBe(1);
    expect(life._runAt).toBe(Infinity);
    expect(life.stats.securityDispatches).toBe(1);
    expect(life.triggerVignette(event, anchor)).toBe(false);
    expect(life.triggerVignette("scuffle", anchor)).toBe(false);
    life.reset();
    expect(life._vCount[type]).toBe(0);
    expect(anchor.occupied + anchor.busy).toBe(0);
    expect(life._runAt).toBe(securityWindow(life._rs));
  });

  it("refuses unguarded, occupied, steep and obstructed routes before allocating anyone", () => {
    const { life, anchor: a, layout } = fixture();
    const solids = layout.worldColliders;
    layout.worldColliders = [];
    expect(life.triggerVignette(event, a)).toBe(false);
    layout.worldColliders = solids.concat({
      pos: [a.x - 4.25 * a.fx, a.y, a.z - 4.25 * a.fz], yaw: a.yaw + 0.38, half: [0.04, 1, 1.5],
    });
    expect(life.triggerVignette(event, a)).toBe(false);
    layout.worldColliders = solids;
    const ground = life._ground;
    life._ground = (x, z) => (x * a.rx + z * a.rz) * 0.35;
    expect(life.triggerVignette(event, a)).toBe(false);
    life._ground = ground;
    const bystander = life._actors[0];
    bystander.active = true;
    bystander.x = a.x - a.fx * 4.25;
    bystander.z = a.z - a.fz * 4.25;
    expect(life.triggerVignette(event, a)).toBe(false);
    bystander.active = false;
    expect(a.busy + a.occupied + life._vCount[type]).toBe(0);
    expect(life.stats.securityDispatches).toBe(0);
    expect(life._actors.some(a => a.active)).toBe(false);
  });

  it.each([["gp", 6, 60, 1], ["club", 7, 24, 0], ["week-902651", 12, 120, 1]])(
    "keeps both escorts on the safe side with the guiding palm on the sleeve on %s", (track, seed, hz, kneel) => {
      const { life, ctx, start } = fixture(track, seed);
      life.setDetail("low");
      const { v, cast: [fan, guide, helper] } = start();
      expect(v.k).toBe(kneel);
      const actors = [fan, guide, helper];
      expect(actors.map(a => a.role)).toEqual([0, 3, 3]);
      const mesh = life._bodyArr, sleeve = fan.mi * 32, forearm = guide.mi * 32 + 16;
      let hold = 0, separation = Infinity, pace = 0, clearance = Infinity;
      let knee = Infinity, otherKnee = Infinity, peakGap = 0;
      for (let i = 0; i < hz * 12 && v.active; i++) {
        const x = guide.x, z = guide.z;
        if (i === hz * 5) ctx.camPos.addScaledVector(ctx.camFwd, -75);
        life.update(1 / hz, ctx);
        pace = Math.max(pace, Math.hypot(guide.x - x, guide.z - z) * hz);
        for (const a of actors) {
          clearance = Math.min(clearance, life._verge(a.x, a.z));
          if (life._inPitLane(a.x, a.z)) throw Error("entered the pits");
          for (const b of actors) if (a.i < b.i) separation = Math.min(separation, Math.hypot(a.x - b.x, a.z - b.z));
        }
        knee = Math.min(knee, mesh[7][sleeve + 16 + 13] - fan.y);
        otherKnee = Math.min(otherKnee, mesh[7][forearm + 13] - guide.y);
        if (v.f[0] !== 1) continue;
        hold += 1 / hz;
        // Independent of the IK target. Bend and roll the palm surface at
        // the cuff exactly as the fallback forearm shader does.
        const m = mesh[5], u = mesh[4], h = guide.mi * 8 + 4, p = life._palm.array;
        const roll = p[h], bend = p[h + 1];
        const across = 0.020 * Math.cos(bend) - 0.054 * Math.sin(bend);
        const up = -0.236 - 0.020 * Math.sin(bend) - 0.054 * Math.cos(bend);
        let dx = 0, dy = 0, dz = 0;
        for (let j = 0; j < 3; j++) {
          const a = forearm + j;
          const d = m[a + 12] + across * (m[a] * Math.cos(roll) - m[a + 8] * Math.sin(roll)) +
            up * m[a + 4] - u[sleeve + 12 + j];
          dx += d * u[sleeve + j]; dy += d * u[sleeve + j + 4]; dz += d * u[sleeve + j + 8];
        }
        const scale2 = fan.scale * fan.scale;
        peakGap = Math.max(peakGap, Math.abs(Math.hypot(dx, dz) / scale2 - 0.054));
        if (dy / scale2 < -0.19 || dy > 0) throw Error("hand left the sleeve");
      }
      expect(v.active).toBe(false);
      expect(hold).toBeGreaterThan(6.8);
      expect(peakGap).toBeLessThan(0.011);
      expect(knee).toBeGreaterThan(0.035);
      expect(knee < 0.08).toBe(!!kneel);
      expect(otherKnee).toBeGreaterThan(0.12);
      expect(separation).toBeGreaterThan(0.69);
      expect(clearance).toBeGreaterThan(8);
      expect(pace).toBeGreaterThan(4);
      expect(pace).toBeLessThan(4.65);
      expect(life.stats.vignettesCompleted).toBe(1);
      expect(v.anchor.busy).toBe(0);
      ctx.camPos.set(9000, 0, 0);
      life.update(1 / hz, ctx);
      expect(v.anchor.occupied).toBe(0);
    });

  it("yields the route to a crossing visitor without commandeering them", () => {
    const { life, ctx, start } = fixture();
    const { v, cast } = start();
    for (let i = 0; i < 24; i++) life.update(1 / 30, ctx);
    const dx = Math.cos(v.yaw), dz = -Math.sin(v.yaw);
    const person = life._actors[life._spawn(0, v.x + 4 * dx, v.y, v.z + 4 * dz, v.yaw, null)];
    life._moveTo(person, v.x - 4 * dx, v.y, v.z - 4 * dz, 1.25);
    for (let i = 0; i < 8; i++) life.update(1 / 30, ctx);
    expect(v.active).toBe(false);
    expect(cast.every(a => !a.moving)).toBe(true);
    expect(person.active && person.moving && !person.leaving).toBe(true);
    expect(person.vig).toBe(-1);
    expect(life.stats.vignettesCompleted).toBe(0);
  });

  it("fits different close sleeves while preserving bone lengths across detail changes", () => {
    const { life, ctx, start } = fixture();
    const { v, cast: [fan, guard] } = start();
    const saved = nearStage.current;
    let shirt, hand;
    try {
      nearStage.current = {
        adopt: () => null,
        closeBody: slot => slot === fan.mi ? shirt : hand,
      };
      const sleeve = life._bodyArr[4], fore = life._bodyArr[5], o = guard.mi * 32 + 16;
      const point = (array, index, y) => new THREE.Vector3(...[0, 1, 2].map(k =>
        array[index + 12 + k] + y * array[index + 4 + k]));
      const reach = [];
      for (const pair of [["woman", "man"], ["heavy", "woman"], ["man", "heavy"], ["elder", "woman"], [null, null]]) {
        [shirt, hand] = pair;
        for (let i = 0; i < 15 || v.total < 2.5; i++) life.update(1 / 60, ctx);
        const elbow = point(fore, o, 0), wrist = point(fore, o, -0.236);
        expect(elbow.distanceTo(point(sleeve, o, 0))).toBeCloseTo(0.28 * guard.scale, 3);
        expect(wrist.distanceTo(elbow)).toBeCloseTo(0.236 * guard.scale, 3);
        expect(guard.cupWrist[4] & 2).toBe(2);
        expect(Math.abs(guard.cupWrist[3])).toBeLessThan(1.2);
        const center = point(sleeve, fan.mi * 32, -0.09);
        reach.push(wrist.distanceTo(center));
      }
      expect(reach[1]).toBeGreaterThan(reach[0]);
      expect(reach[0]).toBeGreaterThan(reach[4]);
    } finally {
      nearStage.current = saved;
    }
  });

  it("releases from the last visible contact pose when a caution interrupts the catch", () => {
    const { life, ctx, start } = fixture();
    const { cast: [, guard] } = start();
    for (let i = 0; i < 156; i++) life.update(1 / 60, ctx);
    const oldHand = new THREE.Vector3().fromArray(guard.fr, 69);
    life.notify("caution", { on: true });
    life.update(1 / 60, ctx);
    expect(oldHand.distanceTo(new THREE.Vector3().fromArray(guard.fr, 69))).toBeLessThan(0.13);
    expect(guard.vig).toBe(-1);
  });

  it("arcs the palm outside the sleeve during both approach and normal release", () => {
    const { life, ctx, start } = fixture("gp", 7);
    const { v, cast: [fan, guide] } = start();
    const saved = nearStage.current;
    try {
      nearStage.current = { adopt: () => null, closeBody: i => i === fan.mi ? "man" : "woman" };
      const m = life._bodyArr[5], u = life._bodyArr[4], o = guide.mi * 32 + 16, h = fan.mi * 32;
      const frames = [0, 0];
      let last, turn = 0, clearance = Infinity;
      for (let i = 0; i < 660 && v.active; i++) {
        life.update(1 / 60, ctx);
        if (v.f[0] === 0 || v.f[0] === 1) { last = undefined; continue; }
        frames[v.phase === 2 ? 1 : 0]++;
        const roll = guide.cupWrist[2], bend = -guide.cupWrist[3];
        if (last != null) turn = Math.max(turn, Math.abs(roll - last));
        last = roll;
        // A point 40 mm into the palm measured against the upper arm axis.
        const across = -0.04 * Math.sin(bend), up = -0.236 - 0.04 * Math.cos(bend);
        const delta = [0, 1, 2].map(j => m[o + 12 + j] + up * m[o + 4 + j] - u[h + 12 + j] +
          across * (m[o + j] * Math.cos(roll) - m[o + 8 + j] * Math.sin(roll)));
        const [x, y, z] = [0, 4, 8].map(r =>
          delta.reduce((sum, d, j) => sum + d * u[h + r + j], 0) / (fan.scale * fan.scale));
        clearance = Math.min(clearance, Math.hypot(x, z, Math.max(y, -0.28 - y, 0)));
      }
      expect(Math.min(...frames)).toBeGreaterThan(24);
      expect(turn).toBeLessThan(0.22);
      expect(clearance).toBeGreaterThan(0.09);
    } finally {
      nearStage.current = saved;
    }
  });

  it.each([["crash", 0.9], ["crash", 3.4], ["fire", 6.2], ["caution", 7.1]])(
    "pauses and gives way to %s at %f seconds", (kind, t) => {
      const { life, ctx, anchor, start } = fixture();
      const { v, cast } = start();
      for (let i = 0; i < 30 * t; i++) life.update(1 / 30, ctx);
      const before = cast.map(a => [a.x, a.y, a.z, a.vig]);
      life.update(1 / 20, { ...ctx, paused: true });
      expect(cast.map(a => [a.x, a.y, a.z, a.vig])).toEqual(before);
      expect(v.active).toBe(true);
      const pos = new THREE.Vector3(cast[0].x + 2, cast[0].y, cast[0].z);
      life.notify(kind, { pos, level: 3, severity: 1.1, on: true, radius: 3 });
      life.update(1 / 30, ctx);
      expect(life._vCount[type]).toBe(0);
      expect(anchor.busy).toBe(0);
      expect(life.triggerVignette(event, anchor)).toBe(false);
      expect(life.stats.vignettesCompleted).toBe(0);
      if (kind === "crash") expect(cast.some(a => a.panicStage || a.dodge)).toBe(true);
      expect(cast.every(a => !a.active || !a.moving || a.panicStage || a.dodge || a.taken)).toBe(true);
    });
});
