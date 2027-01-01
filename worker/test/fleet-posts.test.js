import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { RescueDirector, _test } from "../public/js/rescue.js";
import { planThings } from "../public/js/trackside-things.js";
import { vehicleSpec } from "../public/js/rescue-models.js";

vi.setConfig({ testTimeout: 120_000 });
const { V_IN, V_PARKED, boxesTouch } = _test;
function director(name) {
  const track = parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer), layout = buildWorldLayout(track), scene = new THREE.Scene();
  const rd = new RescueDirector({ THREE, scene, layout, track, ambience: { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction() {} } }, effects: null, crowdLife: null, seed: 5, drivers: null }); rd.prepare();
  return { rd, layout, track, ctx: { timeSec: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, 1), camFovDeg: 60, carPos: new THREE.Vector3(1e4, 0, 1e4), carVel: new THREE.Vector3(), carQuat: new THREE.Quaternion(), carUpY: 1, isRace: true, fires: [], rivals: null } };
}

describe("the marshals' buggies", () => {
  it.each(["gp", "club", "rot-916937", "rot-916939"])("%s: they stand behind the barrier, in nobody's way, on the ground", (name) => {
    const { rd, layout, track } = director(name), built = planThings(track, layout), P = rd.plan, S = vehicleSpec("marshalBuggy"), all = rd.posted.meshes; expect(all.length).toBeLessThanOrEqual(8);
    if (layout.marshalSites.length > 5) expect(all.length).toBeGreaterThan(0);
    for (const m of all) {
      const { x, z } = m.position, yaw = m.rotation.y; P.locate(x, z);
      expect(P.boxHits(x, z, yaw, S.L / 2, S.W / 2)).toBe(false); expect(Math.abs(m.position.y - rd.ground(x, z))).toBeLessThan(0.15);
      // further out than the first solid thing beside the road: a car would have to go through it
      const g = P.lat > 0 ? 1 : 0; for (const e of [-1.4, 0, 1.4]) expect(Math.abs(P.lat) - S.W / 2, `${name} at ${P.s.toFixed(0)}`).toBeGreaterThan(P.read(P.room[g], P.s + e) - 0.05);
      for (const v of rd.vehicles) { P.at(P.s, (g ? 1 : -1) * P.read(P.lanes[g][v.lane], P.s)); expect(boxesTouch(x, z, Math.cos(yaw), Math.sin(yaw), S.W / 2, S.L / 2, P.x, P.z, Math.cos(Math.atan2(P.fx, P.fz)), Math.sin(Math.atan2(P.fx, P.fz)), v.spec.W / 2, v.spec.L / 2)).toBe(false); P.locate(x, z); }
      for (const b of built) expect(Math.hypot(b.at.x - x, b.at.z - z), b.kind).toBeGreaterThan(1.4 + S.W / 2); // not under a platform
      expect(P.hit(x, z, 0)).not.toBe(0); // but people know it is there
    }
  });

  it("is drawn only where it can be seen, and its lamp turns while somebody is at work", () => {
    const { rd, ctx } = director("gp"), all = rd.posted.meshes; ctx.camPos.set(all[0].position.x + 20, all[0].position.y + 3, all[0].position.z); for (let k = 0; k < 20; k++) rd.update(1 / 30, ctx);
    expect(all[0].visible).toBe(true); expect(all.some((m) => !m.visible)).toBe(true); expect(all[0].material.userData.uBeacon.value.x).toBe(0);
    for (const m of all) expect(m.material).toBe(all[0].material);
  });
});

describe("vehicles on their springs", () => {
  const still = (v, sec) => { for (let k = 0; k < sec * 60; k++) v.update(1 / 60); };
  const parked = (rd, kind) => { const v = rd.vehicles.find((q) => q.kind === kind), P = rd.plan; P.at(200, 0); v.state = V_PARKED; v.n = 4; v.x = P.x; v.z = P.z; v.yaw = Math.atan2(P.fx, P.fz); v.sA = v.s = 200; v.sB = 203; v.crewOut = 0; v._ground(); return v; };

  it("a car on the deck presses the tail down, and only a little", () => {
    const { rd } = director("gp"), v = parked(rd, "craneFlatbed"); still(v, 3); const p = [v.pitch, v.heave];
    v.burden = 1; still(v, 8); expect(v.pitch).toBeLessThan(p[0] - 0.003); expect(v.heave).toBeLessThan(p[1] - 0.01); expect(v.heave).toBeGreaterThan(-0.05); expect(v.pitch).toBeGreaterThan(-0.02);
    v.clear(); expect([v.burden, v.load]).toEqual([0, 0]);
  });

  it("rocks when its crew gets out, and comes to rest again", () => {
    const { rd } = director("gp"), v = parked(rd, "medicalCar"); still(v, 3); const h = v.heave; v.crewOut = 1; let most = 0; for (let k = 0; k < 30; k++) { v.update(1 / 60); most = Math.max(most, v.heave - h); }
    expect(most).toBeGreaterThan(0.002); expect(most).toBeLessThan(0.03); still(v, 4); expect(Math.abs(v.vh)).toBeLessThan(1e-3);
  });

  it("the front wheels stay turned a little where it has stopped, each vehicle its own way", () => {
    const { rd } = director("gp"), turns = rd.vehicles.slice(0, 5).map((v) => v.turned); expect(new Set(turns.map((t) => t.toFixed(2))).size).toBeGreaterThan(3); for (const t of turns) expect(Math.abs(t)).toBeLessThanOrEqual(0.25);
    expect(V_IN).toBeDefined();
  });

  it("swaps to the light version far away and back again, with some room between", () => {
    const { rd, ctx } = director("gp"), v = parked(rd, "firePickup"), see = (d) => { ctx.camPos.set(v.x + d, v.y + 2, v.z); ctx.camFwd.set(-1, 0, 0); rd.update(1 / 60, ctx); return v.mesh.geometry === v.less; };
    expect(see(8)).toBe(false); expect(see(80)).toBe(true); const mid = [see(40)]; see(8); mid.push(see(40)); expect(mid[0]).not.toBe(mid[1]); expect(see(6)).toBe(false);
  });
});
