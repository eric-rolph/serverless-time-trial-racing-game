import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { AIRaceManager } from "../public/js/ai-race.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { RescueDirector, RESCUE_LIMITS, triage, _test } from "../public/js/rescue.js";
import * as models from "../public/js/rescue-models.js";
import * as space from "../public/js/crew-space.js";
import * as rescue from "../public/js/rescue.js";
import { makeRig, measure, table } from "../../tools/crew_clip.mjs";
import { VEHICLE_KINDS, BEACON_CYCLE, createParkedVehicle, vehicleBones, vehicleGeometry, vehicleSpec } from "../public/js/rescue-models.js";

// Fire, medical and recovery crews: the vehicles, the routes on every stored circuit, and whole incidents from the
// first marshal to the last vehicle driving off.

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 }); // hours of simulated rescue work, on whatever machine

const { V_IDLE, V_IN, V_PARKED, V_OUT, boxesTouch } = _test;
const TRACK_DIR = new URL("../../assets/tracks/", import.meta.url);
const DEV = /^dev/; // engine test loops, never raced: hairpins tighter than a truck can follow along the verge
const worlds = new Map();

function world(name) {
  let w = worlds.get(name);
  if (!w) {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL(`${name}/track.bin`, TRACK_DIR))).buffer);
    worlds.set(name, (w = { name, track, layout: buildWorldLayout(track) }));
  }
  return w;
}
/** Every stored circuit once, however many weeks it was used for. */
function circuits() {
  const seen = new Set(), out = [];
  for (const name of readdirSync(TRACK_DIR)) {
    if (DEV.test(name)) continue;
    let bytes;
    try { bytes = readFileSync(new URL(`${name}/track.bin`, TRACK_DIR)); } catch { continue; }
    const h = createHash("sha1").update(bytes).digest("hex");
    if (!seen.has(h)) { seen.add(h); out.push(name); }
  }
  return out;
}

function fakeEffects() {
  return {
    fires: [], sprays: 0,
    getWorldFires() { return this.fires; },
    emitExtinguisherSpray() { this.sprays++; },
    emitBounceDust() {},
    suppressWorldFire(id, amount) {
      for (const f of this.fires) if (f.id === id) { f.strength = Math.max(0, f.strength - amount); if (f.strength < 0.02) f.active = false; }
    },
  };
}

function rig(name = "gp", { people = false, seed = 5, drivers = undefined } = {}) {
  const { track, layout } = world(name), scene = new THREE.Scene(), effects = fakeEffects();
  const ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction() {} } };
  const crowdLife = people ? new CrowdLife({ scene, ambience, THREE, seed, effects, layout, track }) : null;
  const heard = [];
  if (crowdLife) { const n = crowdLife.notify.bind(crowdLife); crowdLife.notify = (k, d) => { heard.push(k); return n(k, d); }; }
  const rd = new RescueDirector({ THREE, scene, ambience, layout, track, effects, crowdLife, seed, drivers });
  rd.prepare();
  const ctx = {
    timeSec: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, 1), camFovDeg: 60,
    carPos: new THREE.Vector3(1e4, 0, 1e4), carVel: new THREE.Vector3(), carQuat: new THREE.Quaternion(), carUpY: 1,
    racing: true, runOver: false, paused: false, isRace: true, fires: effects.fires, rivals: null,
  };
  const crowdCtx = { timeSec: 0, carPos: ctx.carPos, carSpeed: 0, camPos: ctx.camPos, camFwd: ctx.camFwd, caution: false, flagMode: 0, paused: false, rivals: null };
  const step = (dt) => { ctx.timeSec += dt; crowdCtx.timeSec = ctx.timeSec; crowdLife?.update(dt, crowdCtx); rd.update(dt, ctx); };
  const run = (sec, each = null, dt = 1 / 30) => { for (let k = 0; k * dt < sec; k++) { step(dt); if (each && each(k * dt) === false) return k * dt; } return sec; };
  return { rd, ctx, step, run, scene, layout, track, effects, crowdLife, heard, P: rd.plan };
}

/** A car off the road at distance s, on the given side, with a chase or trackside camera on it. */
function crash(r, s, side, { view = 0, turn = 0.4, ...data } = {}) {
  const { P, rd, ctx } = r, hw = P.read(P.half, s), room = P.read(P.room[side > 0 ? 1 : 0], s);
  P.at(s, side * Math.min(hw + 1.3, room - 1.15));
  const pos = new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z), yaw = Math.atan2(P.fx, P.fz) + turn;
  P.at(s + [-7, -16, 25][view], side * (hw + [-1.5, -1.5, 3][view]));
  ctx.camPos.set(P.x, rd.ground(P.x, P.z) + 2.2, P.z);
  ctx.camFwd.set(pos.x - P.x, pos.y - ctx.camPos.y, pos.z - P.z).normalize();
  rd.notify("wreck", { pos, normal: null, severity: 1, level: 2, fire: false, overturned: false, byPlayer: false, carIndex: 1, yaw, ...data });
  return { pos, yaw };
}
/** What the picture shows, a little narrower than the real one so that the edge cannot decide a test. */
function inPicture(ctx, x, y, z) {
  const c = new THREE.PerspectiveCamera(ctx.camFovDeg, 16 / 9, 0.1, 4000);
  c.position.copy(ctx.camPos); c.lookAt(ctx.camPos.clone().add(ctx.camFwd)); c.updateMatrixWorld();
  const v = new THREE.Vector3(x, y, z).applyMatrix4(c.matrixWorldInverse);
  if (v.z > -1) return false;
  v.applyMatrix4(c.projectionMatrix);
  return Math.abs(v.x) < 0.98 && Math.abs(v.y) < 0.98;
}
const on = (list) => list.filter((e) => e.active).length;
function expectQuiet(r) {
  const { rd } = r;
  expect(rd.active).toBe(false);
  expect(rd.vehicles.every((v) => v.state === V_IDLE && !v.mesh.visible)).toBe(true);
  expect(rd.crew.every((c) => c.phase === _test.C_FREE)).toBe(true);
  expect(on(rd.obstacles) + on(rd.emitters)).toBe(0);
  expect(rd.caution.level).toBe(0);
  expect(rd.holdRespawn).toBe(false);
  expect(rd.blobs.visible || rd.glows.visible).toBe(false);
  if (r.crowdLife) expect(r.crowdLife.castCount(1) + r.crowdLife.castCount(2)).toBe(0);
}

// ================================================================
/**
 * Most triangles of a whole vehicle seen from close by: a sixth more than before they got their kit, light bars with single diodes and names (the brief of
 * 31 December allows up to twice as many near by). From afar the small things are left out, and then nobody may cost more than he did before.
 */
const TRIANGLES = { firePickup: 17800, medicalCar: 14400, ambulance: 16200, rescueTruck: 18600, craneFlatbed: 19800, telehandler: 8755, courseCar: 12600, marshalBuggy: 9000 };
const AFAR = { firePickup: 15334, medicalCar: 12409, ambulance: 14688, rescueTruck: 17468, craneFlatbed: 15950, telehandler: 8755, courseCar: 10921, marshalBuggy: 8000 };
describe("vehicles", () => {
  it("leaves the ambulance doorway clear when the rear doors swing open", () => {
    const g = vehicleGeometry("ambulance", { skinned: true });
    const { position, skinIndex } = g.attributes;
    // In the middle of the opening all triangles must go with the doors.
    // Include the thin horizontal return just behind the bodywork.
    const bones = new Set();
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
      if (Math.abs(x) < .75 && y > .7 && y < 2.2 && z < -2.8) bones.add(skinIndex.getX(i));
    }
    expect([...bones].sort()).toEqual([7, 8]);
    g.dispose();
  });

  it.each(VEHICLE_KINDS)("%s stands on its wheels, the size it says it is", (kind) => {
    const S = vehicleSpec(kind), g = vehicleGeometry(kind), p = g.attributes.position.array;
    let bad = 0; const lo = [9, 9, 9], hi = [-9, -9, -9];
    for (let i = 0; i < p.length; i++) { if (!Number.isFinite(p[i])) bad++; lo[i % 3] = Math.min(lo[i % 3], p[i]); hi[i % 3] = Math.max(hi[i % 3], p[i]); }
    expect(bad).toBe(0);
    expect(Math.abs(lo[1])).toBeLessThan(0.03);
    expect(Math.abs(hi[2] - lo[2] - S.L)).toBeLessThan(0.7);
    expect(hi[0] - lo[0]).toBeGreaterThan(S.W - 0.05);
    expect(hi[0] - lo[0]).toBeLessThan(S.W + 0.75); // mirrors
    expect(g.index.count / 3).toBeLessThan(TRIANGLES[kind]);
    expect(vehicleBones(kind).length).toBeGreaterThanOrEqual(9);
  });

  it.each(VEHICLE_KINDS)("%s: every version has sound numbers, and the moving one stays in its budget", (kind) => {
    for (const o of [{ skinned: true }, {}, { plain: true }, { far: true }]) {
      const g = vehicleGeometry(kind, o), n = g.attributes.position.count, ix = g.index.array, N = g.attributes.normal;
      let top = 0; for (let i = 0; i < ix.length; i++) top = Math.max(top, ix[i]);
      expect(top).toBeLessThan(n);
      let bad = 0; for (let i = 0; i < n; i++) if (!(Math.abs(Math.hypot(N.getX(i), N.getY(i), N.getZ(i)) - 1) < 0.02)) bad++;
      expect(bad).toBe(0);
      for (const k in g.attributes) expect(g.attributes[k].count).toBe(n);
      expect(ix.length / 3).toBeLessThan(o.far ? 2600 : TRIANGLES[kind]);
    }
  });

  it.each(VEHICLE_KINDS)("%s: from afar it is the same vehicle without its small things", (kind) => {
    const g = vehicleGeometry(kind, { skinned: true }), l = g.userData.less, n = l.index.count / 3;
    expect(n).toBeLessThan(g.index.count / 3); expect(n).toBeLessThan(AFAR[kind]); for (const k in g.attributes) expect(l.attributes[k]).toBe(g.attributes[k]); // no second copy on the graphics card
  });

  it("who passes somebody close by takes the shoulder and the arm on that side out of the way", () => {
    const { rd } = rig("gp"), [c, o] = rd.crew, keep = [c, o].map((q) => [q.h, q.px, q.pz, q.yaw]);
    c.h = o.h = 1; c.px = c.pz = c.yaw = 0; c.tuckT = 0; o.pz = 0.5;
    for (const side of [1, -1]) { c.tuckT = 0; o.px = 0.45 * side; expect(rd._passing(c, 1 / 60)).toBe(true); expect(c.tuck).toBe(side); }
    o.px = 0.45; o.pz = -0.7; expect(rd._passing(c, 1 / 60)).toBe(false); // behind them: past already
    expect(c.tuckT).toBeGreaterThan(0.2); // and only then does the arm come back
    for (let k = 0; k < 30; k++) rd._passing(c, 1 / 60);
    expect(c.tuckT).toBe(0);
    [c, o].forEach((q, i) => { [q.h, q.px, q.pz, q.yaw] = keep[i]; });
  });

  it("the version for other materials holds no glass, no pictures and nobody inside", () => {
    for (const kind of VEHICLE_KINDS) {
      const g = vehicleGeometry(kind, { plain: true });
      expect(Object.keys(g.attributes).sort()).toEqual(["aSurf", "color", "normal", "position"]);
    }
  });

  it("nothing laid on a side door reaches past the leaf", () => {
    // left front door: x, y, z from, then to. Whoever walks past an open door relies on it. The mirror has its own box, published with the seats.
    const LEAF = { firePickup: [0.70, 0.55, -0.05, 0.98, 1.69, 0.99], medicalCar: [0.70, 0.49, -0.04, 0.99, 1.61, 1.05], ambulance: [0.82, 0.57, 0.97, 1.04, 2.49, 2.03], rescueTruck: [0.86, 0.57, 1.15, 1.04, 2.23, 2.25], craneFlatbed: [0.99, 0.85, 2.91, 1.16, 2.51, 3.95] };
    for (const [kind, box] of Object.entries(LEAF)) {
      const g = vehicleGeometry(kind, { skinned: true }), P = g.attributes.position, b = g.attributes.skinIndex; let past = 0;
      for (let i = 0; i < P.count; i++) if (b.getX(i) === 5) {
        const p = [P.getX(i), P.getY(i), P.getZ(i)], m = vehicleSpec(kind).entry.doors[0].mirror;
        if (m && p[0] >= m.x[0] && p[0] <= m.x[1] && p[1] >= m.y[0] && p[1] <= m.y[1] && p[2] >= m.z[0] && p[2] <= m.z[1]) continue;
        p.forEach((v, k) => { if (v < box[k] || v > box[k + 3]) past++; });
      }
      expect(past, kind).toBe(0);
    }
  });

  /** Every triangle of a vehicle at rest as nine numbers, with its first bone. */
  function solid(kind) {
    const g = vehicleGeometry(kind, { skinned: true }), P = g.attributes.position, B = g.attributes.skinIndex, F = g.attributes.aFleet, ix = g.index.array, T = [];
    for (let i = 0; i < ix.length; i += 3) T.push({ bone: B.getX(ix[i]), glass: F.getY(ix[i]) === 1, p: [0, 1, 2].flatMap((k) => [P.getX(ix[i + k]), P.getY(ix[i + k]), P.getZ(ix[i + k])]) });
    return T;
  }
  /** Where the ray o + t d meets the triangles, nearest first: only faces that look at it, as they are drawn. */
  function meets(T, o, d) {
    const hit = [];
    for (const { bone, glass, p } of T) {
      const u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], v = [p[6] - p[0], p[7] - p[1], p[8] - p[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const q = -(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]); if (q < 1e-9) continue;
      const w = [o[0] - p[0], o[1] - p[1], o[2] - p[2]], t = (w[0] * n[0] + w[1] * n[1] + w[2] * n[2]) / q; if (t < 1e-4) continue;
      const e = [w[1] * d[2] - w[2] * d[1], w[2] * d[0] - w[0] * d[2], w[0] * d[1] - w[1] * d[0]], a = (v[0] * e[0] + v[1] * e[1] + v[2] * e[2]) / q, b = -(u[0] * e[0] + u[1] * e[1] + u[2] * e[2]) / q;
      if (a >= -1e-6 && b >= -1e-6 && a + b <= 1 + 1e-6) hit.push({ t, bone, glass, y: o[1] + d[1] * t });
    }
    return hit.sort((a, b) => a.t - b.t);
  }
  const DOORED = ["firePickup", "medicalCar", "ambulance", "rescueTruck", "craneFlatbed"];
  it.each(DOORED)("%s: floors, seats, sills and steps lie where the specification says", (kind) => {
    const T = solid(kind).filter((t) => t.bone === 0), mid = ([a, b]) => (a + b) / 2, down = (x, y, z) => meets(T, [x, y, z], [0, -1, 0]).filter((h) => !h.glass)[0]?.y ?? -9;
    for (const D of vehicleSpec(kind).entry.doors) for (const s of [1, -1]) {
      const at = (x, y, z) => down(s * x, y + 0.12, z) - y;
      for (const z of [D.floor.z[1] - 0.16, D.floor.z[1] - 0.24]) expect(Math.abs(at(0.60, D.floor.y, z)), `floor ${z}`).toBeLessThan(0.02);
      expect(Math.abs(at(D.hip[0] - 0.12, D.cushion, D.hip[2] + 0.05)), "cushion").toBeLessThan(0.04);
      for (const f of [0.15, 0.5, 0.85]) expect(Math.abs(at(mid(D.sill.x), D.sill.y, D.sill.z[0] + (D.sill.z[1] - D.sill.z[0]) * f)), `sill ${f}`).toBeLessThan(0.02);
      if (D.step) for (const f of [0.2, 0.8]) expect(Math.abs(at(mid(D.step.x), D.step.y, D.step.z[0] + (D.step.z[1] - D.step.z[0]) * f)), `step ${f}`).toBeLessThan(0.02);
    }
  });

  it.each(DOORED)("%s: nothing spans an open doorway, and no wheel, road or underside shows through it", (kind) => {
    const all = solid(kind), S = vehicleSpec(kind), body = all.filter((t) => t.bone < 5 || t.bone > 8);
    for (const D of S.entry.doors) {
      const [y0, y1] = D.doorway.y, [z0, z1] = D.doorway.z, open = (y, z) => y > D.sill.y + 0.05 && z > z0 + 0.06 && (D.bone !== 5 || z < z1 - 0.10) && z < z1 - 0.06;
      let across = 0, road = 0, wheel = 0, looks = 0;
      // from beside the car straight in: the first thing met lies inside the cab, not in the door frame
      for (let z = D.sill.z[0] + 0.08; z < D.sill.z[1] - 0.05; z += 0.06) for (let y = D.sill.y + 0.05; y < Math.min(y1, D.hip[1] + 0.35); y += 0.05) if (open(y, z)) { const h = meets(body, [2, y, z], [-1, 0, 0]).filter((q) => !q.glass)[0]; if (h && 2 - h.t > D.sill.x[1] - 0.02) across++; }
      // eyes beside the open door, looking down and across at everything in the opening
      for (const eye of [[2.2, 1.6, (z0 + z1) / 2], [1.9, 1.3, z0 + 0.2], [1.9, 1.3, z1 - 0.2]]) for (let z = D.sill.z[0] + 0.10; z < D.sill.z[1] - 0.05; z += 0.08) for (let y = D.sill.y + 0.06; y < y0 + 0.62; y += 0.06) {
        const x = D.sill.x[1], d = [x - eye[0], y - eye[1], z - eye[2]], hs = meets(body, eye, d).filter((q) => !q.glass && q.t > 0.98); looks++;
        const h = hs[0]; if (h && h.bone > 0 && h.bone < 5) wheel++; const gy = h ? h.y : -1; if (gy < Math.min(D.floor.y, D.sill.y) - 0.03 && eye[0] + d[0] * (h ? h.t : 9) > -D.sill.x[0]) road++;
      }
      expect(looks).toBeGreaterThan(30); expect(across, `${kind} ${D.bone} across`).toBe(0); expect(wheel, `${kind} ${D.bone} wheel`).toBe(0); expect(road, `${kind} ${D.bone} road`).toBe(0);
    }
  });

  it("the back doors of the ambulance swing about their outer edge", () => {
    const g = vehicleGeometry("ambulance", { skinned: true }), P = g.attributes.position, b = g.attributes.skinIndex, at = vehicleBones("ambulance");
    for (const [bone, s] of [[7, 1], [8, -1]]) {
      let n = 0, far = 0;
      for (let i = 0; i < P.count; i++) if (b.getX(i) === bone) { n++; if (P.getZ(i) > -2.8 || P.getX(i) * s < -0.05 || P.getX(i) * s > 1) far++; }
      expect(n).toBeGreaterThan(100);
      expect(far).toBe(0);
      expect(at[bone][0] * s).toBeGreaterThan(0.8);
    }
  });

  it("parked copies share geometry and material", () => {
    const a = createParkedVehicle("ambulance"), b = createParkedVehicle("ambulance");
    expect(a.geometry).toBe(b.geometry);
    expect(a.material).toBe(b.material);
    expect(createParkedVehicle("spaceship")).toBe(null);
  });

  it("light bars flash slower than three times a second", () => {
    expect(4 / BEACON_CYCLE).toBeLessThan(3); // two double flashes a cycle, left and right
  });

  it("lettering on a door belongs to the door", () => {
    const g = vehicleGeometry("firePickup", { skinned: true }), p = g.attributes.position, b = g.attributes.skinIndex, c = g.attributes.color;
    let stray = 0;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i), y = p.getY(i), x = Math.abs(p.getX(i));
      const red = c.getX(i) > 0.3 && c.getY(i) < 0.08 && c.getZ(i) < 0.08;
      if (red && x > 0.8 && y > 0.72 && y < 1.0 && z > 0.05 && z < 0.9 && b.getX(i) < 5) stray++;
    }
    expect(stray).toBe(0);
  });
});

// ================================================================
describe("routes on every circuit", () => {
  const list = circuits();

  it("knows the stored circuits", () => { expect(list).toContain("gp"); expect(list.length).toBeGreaterThan(3); });

  it.each(list)("%s: both verges have a clear lane", (name) => {
    const { P } = rig(name);
    let n = 0, hit = 0;
    for (let g = 0; g < 2; g++) for (let c = 0; c < 2; c++) for (let s = 0; s < P.len; s += 2) {
      P.at(s, (g ? 1 : -1) * P.read(P.lanes[g][c], s));
      n++;
      if (P.boxHits(P.x, P.z, Math.atan2(P.fx, P.fz), _test.LANE_L[c] / 2, _test.LANE_W[c] / 2)) hit++;
    }
    expect(hit / n).toBeLessThan(0.01);
  });

  it.each(list)("%s: help arrives, parks, leaves room to pass and goes home", (name) => {
    const r = rig(name), { rd, P, ctx } = r;
    let frames = 0, solid = 0, touching = 0, seen = 0;
    for (let q = 0; q < 4; q++) {
      const s = ((q + 0.37) / 4) * P.len, side = q & 1 ? 1 : -1, known = new Set(), parked = new Map();
      rd.reset();
      crash(r, s, side, { level: 3, view: q % 3, turn: q * 0.5 - 1.2 });
      const end = r.run(230, (t) => {
        for (const v of rd.vehicles) {
          if (v.state === V_IDLE) { known.delete(v); continue; }
          if (!known.has(v)) { known.add(v); if (v.fade < 0.5 && inPicture(ctx, v.x, v.y + 1, v.z) && !rd.unseen(v.x, v.z, v.spec.L / 2)) seen++; }
          frames++;
          if (P.boxHits(v.x, v.z, v.yaw, v.spec.L / 2, v.spec.W / 2)) solid++;
          for (const u of rd.vehicles) if (u.index < v.index && u.state !== V_IDLE
            && boxesTouch(v.x, v.z, Math.cos(v.yaw), Math.sin(v.yaw), v.spec.W / 2, v.spec.L / 2, u.x, u.z, Math.cos(u.yaw), Math.sin(u.yaw), u.spec.W / 2, u.spec.L / 2)) touching++;
          if (v.state === V_PARKED && !parked.has(v.kind)) {
            parked.set(v.kind, t);
            expect(rd._roadLeft(v.x, v.z, v.yaw, v.spec)).toBeGreaterThan(3); // never across the whole road
          }
        }
        return !(t > 2 && !rd.active);
      }, 1 / 15);
      expect(parked.has("firePickup"), `pickup at ${s | 0}`).toBe(true);
      expect(parked.get("firePickup")).toBeLessThan(2.6 + 25);
      expect(parked.has("medicalCar") && parked.has("ambulance") && parked.has("rescueTruck")).toBe(true);
      expect(end).toBeLessThan(230);
      expect(rd.stats.stuck).toBe(0);
      expectQuiet(r);
    }
    expect(solid / frames).toBeLessThan(0.01);
    expect(touching / frames).toBeLessThan(0.01);
    expect(seen).toBe(0);
  });

  it("never touches the world layout", () => {
    const { layout, track } = world("gp");
    const print = () => createHash("sha1").update(JSON.stringify([layout.worldColliders, layout.items ?? null, track.props])).digest("hex");
    const before = print(), r = rig("gp");
    crash(r, 700, 1, { level: 3 });
    r.run(140, null, 1 / 15);
    expect(print()).toBe(before);
  });
});

// ================================================================
describe("a whole incident with people", () => {
  it("fire out, driver up, wreck lifted, road swept, everybody home", () => {
    const r = rig("gp", { people: true }), { rd, effects, heard } = r;
    const { pos } = crash(r, 300, 1, { level: 3 });
    effects.fires.push({ id: 9, active: true, smoldering: false, pos: pos.clone(), strength: 0.8, kind: "car" });
    const first = {}, mark = (k, t) => { first[k] ??= t; };
    let draws = 0, crew = 0, cau = 0;
    const kinds = new Set();
    const end = r.run(260, (t) => {
      const sc = rd.scenes[0];
      if (rd._at(sc, 0)) mark("marshal", t);
      if (effects.sprays) mark("spray", t);
      if (t > 0.1 && !effects.fires[0].active) mark("out", t);
      if (sc.driver === 2) mark("wave", t);
      if (sc.lift === 4) mark("lift", t);
      if (rd.wreckPose[0].active) mark("held", t);
      if (rd.wreckPose[0].removed) mark("removed", t);
      for (const e of rd.emitters) if (e.active) kinds.add(e.kind);
      draws = Math.max(draws, rd.stats.drawCalls); crew = Math.max(crew, rd.stats.crew); cau = Math.max(cau, rd.caution.level);
      return !(t > 2 && !rd.active);
    });
    expect(first.marshal).toBeLessThan(12);
    expect(first.spray).toBeLessThan(first.out);
    expect(first.out).toBeLessThan(35);
    expect(first.wave).toBeLessThan(first.out); // the driver does not wait in a burning car
    expect(first.lift).toBeGreaterThan(first.out);
    expect(first.lift).toBeGreaterThan(first.wave);
    expect(first.removed).toBeGreaterThan(first.lift);
    expect(end).toBeLessThan(230);
    expect(crew).toBeGreaterThanOrEqual(10);
    expect(crew).toBeLessThanOrEqual(RESCUE_LIMITS.crew);
    expect(draws).toBeLessThanOrEqual(20);
    expect(cau).toBe(2);
    for (const k of ["siren", "diesel", "fire", "extinguisher", "crane", "beeper", "applause_driver", "broom"]) expect(kinds.has(k), k).toBe(true);
    for (const k of ["wreck", "rescue_arrived", "driver_ok", "scene_clear"]) expect(heard).toContain(k);
    expectQuiet(r);
  });

  it("puts out the engine of the player's car", () => {
    const r = rig("gp", { people: true }), { rd, ctx, effects } = r;
    let knock = 0, told = null;
    effects.isEngineFireActive = () => knock < 1;
    effects.suppressEngineFire = (a) => { knock = Math.min(1, knock + a); };
    rd.onCarFireOut = (k) => { told = k; };
    const { pos } = crash(r, 300, 1, { byPlayer: true, carIndex: -1, level: 3, fire: true });
    ctx.carPos.copy(pos);
    const half = r.run(60, () => knock < 0.5), out = half + r.run(60, () => knock < 1);
    expect(effects.sprays).toBeGreaterThan(20);
    expect(half).toBeGreaterThan(6); // somebody has to get there first
    expect(out).toBeLessThan(40);
    r.run(1);
    expect(told).toBe(-1);
    expect(rd.scenes[0].burning).toBe(false);
  });

  it("a car that catches fire while they work on the driver: everybody back, the fire first, then the driver", () => {
    const r = rig("gp", { people: true }), { rd, ctx, effects } = r;
    let knock = 0, lit = false, near = 0, closest = 9, out = -1;
    effects.isEngineFireActive = () => lit && knock < 1;
    effects.suppressEngineFire = (a) => { if (lit) knock = Math.min(1, knock + a); };
    const { pos } = crash(r, 300, 1, { byPlayer: true, carIndex: -1, level: 3, fire: false, condition: "trapped" });
    ctx.carPos.copy(pos);
    const fights = (c) => c.carry === "EXTINGUISHER" || c.prop === "EXTINGUISHER";
    r.run(120, (t) => {
      if (t > 24 && !lit) { lit = true; near = rd.crew.filter((c) => c.scene && c.there && Math.hypot(c.px - pos.x, c.pz - pos.z) < 3.4).length; }
      const burns = lit && knock < 1;
      if (burns && t > 30) for (const c of rd.crew) if (c.scene === rd.scenes[0] && c.phase === 2 && !fights(c)) closest = Math.min(closest, Math.hypot(c.px - pos.x, c.pz - pos.z));
      if (lit && !burns && out < 0) out = t;
    });
    expect(rd.scenes[0].on).toBe(true);
    expect(near).toBeGreaterThan(0); // they were at the car when it went up
    expect(out).toBeGreaterThan(30); expect(out).toBeLessThan(65);
    expect(closest).toBeGreaterThan(3.2);
  });

  it("the wreck hangs from the crane by one strap through the roll hoop, and swings like a load", () => {
    const r = rig("gp", { people: true }), { rd } = r, sc = rd.scenes[0], M = rd.gear.mesh, G = sc.rig, slot = new THREE.Vector3(), hook = [0, 0, 0], last = new THREE.Vector3();
    crash(r, 300, 1);
    let seen = 0, worst = 0, wide = 0, jump = 0, loose = 0, was = 0;
    r.run(260, () => {
      if (sc.on && sc.loaded === 1) {
        seen++; const v = sc.vehicles[4]; wide = Math.max(wide, Math.hypot(sc.P.x - v.crane.tipX, sc.P.z - v.crane.tipZ)); G.hook(v, hook); // the hoop lies half a metre behind the middle
        for (const [q, s] of [[G.a, 1], [G.b, -1]]) { // both halves: from the hook to the slot
          slot.set(s * G.side * 0.135, 0.69, -0.46).applyQuaternion(sc.Q).add(sc.P); slot.y += 0.30; const e = q.p.length - 3, k = q === G.a ? e : 0, h = e - k; worst = Math.max(worst, Math.hypot(q.p[k] - slot.x, q.p[k + 1] - slot.y, q.p[k + 2] - slot.z), Math.hypot(q.p[h] - hook[0], q.p[h + 1] - hook[1], q.p[h + 2] - hook[2]));
        }
      }
      if (sc.loaded && was && sc.lift < 9) jump = Math.max(jump, last.distanceTo(sc.P));
      last.copy(sc.P); was = sc.loaded;
      if (!sc.on && M.visible) loose++;
    });
    expect(seen).toBeGreaterThan(200);
    expect(worst).toBeLessThan(0.05);
    expect(wide).toBeGreaterThan(0.4); expect(wide).toBeLessThan(1.1);
    expect(jump).toBeLessThan(0.12);
    expect(loose).toBe(0);
  });

  it("a restart while the crane is lifting leaves no ropes in the air", () => {
    const r = rig("gp", { people: true }), { rd } = r, M = rd.gear.mesh;
    crash(r, 300, 1);
    for (let t = 0; t < 260 && !M.visible; t++) r.run(1);
    expect(M.visible).toBe(true); expect(M.geometry.drawRange.count).toBeGreaterThan(0);
    rd.reset();
    expect(M.visible).toBe(false); expect(rd.scenes[0].rig.state).toBe(0);
  });

  it("people keep out of the vehicles' way and out of each other's boxes", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, 900, -1, { level: 3 });
    let n = 0, under = 0;
    r.run(200, (t) => {
      for (const c of rd.crew) {
        if (c.phase !== 3) continue;
        n++;
        for (const v of rd.vehicles) {
          if (v.state === V_IDLE || v.v < 0.5) continue;
          const dx = c.px - v.x, dz = c.pz - v.z, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw);
          if (Math.abs(dx * cy - dz * sy) < v.spec.W / 2 && Math.abs(dx * sy + dz * cy) < v.spec.L / 2) under++;
        }
      }
      return !(t > 2 && !rd.active);
    });
    expect(n).toBeGreaterThan(1000);
    expect(under).toBe(0);
  });

  it("turns an upside-down car back onto its wheels, and only holds the respawn until then", () => {
    const r = rig("gp", { people: true }), { rd, ctx } = r;
    ctx.carQuat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
    ctx.carUpY = -1;
    const { pos } = crash(r, 500, 1, { byPlayer: true, carIndex: -1, overturned: true, quat: ctx.carQuat });
    ctx.carPos.copy(pos).setY(pos.y + 0.7);
    r.step(1 / 30);
    expect(rd.holdRespawn).toBe(true);
    const t = r.run(60, () => rd.holdRespawn);
    expect(t).toBeLessThan(45);
    const car = new THREE.Object3D(), wheel = new THREE.Object3D();
    car.position.copy(ctx.carPos); car.quaternion.copy(ctx.carQuat);
    wheel.position.set(0.8, 0, 1.6).applyQuaternion(car.quaternion).add(car.position); wheel.quaternion.copy(car.quaternion);
    expect(rd.applyWreckPose(car)).toBe(true);
    rd.applyWreckPose(wheel);
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(car.quaternion).y).toBeGreaterThan(0.9);
    expect(wheel.position.distanceTo(car.position)).toBeCloseTo(Math.hypot(0.8, 1.6), 3); // still bolted on
    expect(Math.abs(wheel.position.y - car.position.y)).toBeLessThan(0.5);
  });

  it("lets go of the car when the game puts it back on the road in the middle of the work", () => {
    const r = rig("gp", { people: true }), { rd, ctx } = r;
    ctx.carQuat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
    ctx.carUpY = -1;
    const { pos } = crash(r, 500, 1, { byPlayer: true, carIndex: -1, overturned: true, quat: ctx.carQuat });
    ctx.carPos.copy(pos).setY(pos.y + 0.7);
    r.run(60, () => !rd.wreckPose.some((w) => w.active));
    expect(rd.wreckPose.some((w) => w.active && w.byPlayer)).toBe(true); // they are turning it over
    ctx.carQuat.identity(); ctx.carUpY = 1;
    rd.notify("carMoved");
    const car = new THREE.Object3D();
    r.run(20, () => {
      car.position.copy(ctx.carPos); car.quaternion.copy(ctx.carQuat);
      expect(rd.applyWreckPose(car)).toBeFalsy();
      expect(car.position.distanceTo(ctx.carPos)).toBe(0);
      expect(rd.wreckPose.some((w) => w.byPlayer && (w.active || w.removed || w.driverOut))).toBe(false);
    });
  });

  it("calls for a safety car only while vehicles move on the road, not while they stand at the wreck", () => {
    const r = rig("gp"), { rd } = r;
    crash(r, 300, 1, { level: 3 });
    let moving = 0, parked = 0;
    r.run(170, () => {
      const busy = rd.vehicles.some((v) => v.state !== V_IDLE && v.state !== V_PARKED);
      if (rd.caution.level === 2) moving++;
      if (!busy && rd.vehicles.some((v) => v.state === V_PARKED)) { parked++; expect(rd.caution.level).toBeLessThan(2); }
      return rd.active;
    });
    expect(moving).toBeGreaterThan(60);
    expect(parked).toBeGreaterThan(300);
  });

  it("does not hold the car for ever", () => {
    const r = rig("gp"), { rd, ctx } = r; // nobody to push
    ctx.carUpY = -1;
    crash(r, 500, 1, { byPlayer: true, carIndex: -1, overturned: true });
    expect(rd.holdRespawn).toBe(true);
    r.run(61, null, 1 / 15);
    expect(rd.holdRespawn).toBe(false);
  });

  it("stands down when the player drives on, and lifts nothing before the run is over", () => {
    const r = rig("gp", { people: true }), { rd, ctx } = r;
    const { pos } = crash(r, 1200, 1, { byPlayer: true, carIndex: -1 });
    ctx.carPos.copy(pos);
    r.run(22);
    expect(rd.active).toBe(true);
    expect(rd.scenes[0].driver).toBe(0);
    ctx.carPos.x += 400;
    const sent = rd.stats.dispatched;
    rd.notify("carMoved");
    const t = r.run(150, () => rd.active);
    expect(t).toBeLessThan(75);
    expect(rd.stats.dispatched).toBe(sent);
    expectQuiet(r);
  });

  it("the player's wreck goes onto the flatbed once the run is over", () => {
    const r = rig("gp", { people: true }), { rd, ctx } = r;
    const { pos } = crash(r, 300, 1, { byPlayer: true, carIndex: -1 });
    ctx.carPos.copy(pos);
    r.run(45);
    expect(rd.vehicles.some((v) => v.kind === "craneFlatbed" && v.state !== V_IDLE)).toBe(false);
    ctx.runOver = true;
    const t = r.run(200, () => rd.scenes[0].lift !== _test.L_DONE); // strap, ropes, wedges and four straps on the deck take their time
    expect(t).toBeLessThan(175);
    const car = new THREE.Object3D(); car.position.copy(pos); car.quaternion.copy(ctx.carQuat);
    expect(rd.applyWreckPose(car)).toBe(true);
    expect(car.position.y - pos.y).toBeGreaterThan(0.7); // on the deck
    const left = r.run(120, () => !rd.wreckPose.some((w) => w.byPlayer && w.removed));
    expect(left).toBeLessThan(90); // the truck drives off with it, and the game stops drawing the car
    r.run(60);
    expect(rd.wreckPose.some((w) => w.byPlayer && w.removed)).toBe(true); // it does not come back by itself
    rd.reset();
    expectQuiet(r);
    expect(rd.applyWreckPose(car)).toBe(false);
  });

  it.each([["on its wheels", 0, 0, 0], ["nose up", -0.4, 0, 0.35], ["upside down", 0, Math.PI, 0.45]])("a rival's wreck that lay %s stands on the deck, not above it", (_, pitch, roll, up) => {
    const r = rig("gp"), { rd } = r, P = rd.plan;
    P.at(300, 0); const yaw = Math.atan2(P.fx, P.fz) + 0.4;
    const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, 0, roll)));
    const { pos } = crash(r, 300, 1, { quat, overturned: roll > 0 }), w = rd.wreckPose[0]; rd.scenes[0].pos.y = pos.y + up; rd.scenes[0].P0.y = pos.y + up; rd.scenes[0].rest = up;
    expect(r.run(260, () => rd.scenes[0].loaded !== 2)).toBeLessThan(260);
    const v = rd.vehicles.find((q) => q.kind === "craneFlatbed" && q.state === _test.V_PARKED), deck = v.toWorld(new THREE.Vector3(), 0, 1.13, -1.62);
    expect(w.pos.y + 0.30 - rd.space.stands({ x: 0, y: 0, z: 0, w: 1 }) - (deck.y ?? deck)).toBeCloseTo(0, 1);
  });
});

// ================================================================
describe("nobody passes through anybody or anything", () => {
  it("keeps the wheel path clear as the wreck comes over and lets responders back out", () => {
    const director = Object.create(RescueDirector.prototype);
    director.space = { beyond: (_slot, x) => Math.abs(x) - 1 };
    const scene = { righting: 0.92, index: 0, yaw: 0, pos: { x: 0, z: 0 }, push: 1 };
    const responder = { scene, task: 0, px: 1.94, pz: 0 };
    expect(director._toLoad(responder, -1, 0)).toBe(true);
    expect(director._toLoad(responder, 1, 0)).toBe(false);
    expect(director._toLoad(responder, 0, 1)).toBe(false);
    // More space on the landing side. A responder already inside can step back.
    responder.px = -2.6;
    expect(director._toLoad(responder, 0.7, 0)).toBe(true);
    expect(director._toLoad(responder, -0.7, 0)).toBe(false);
    responder.px = 1.94;
    expect(director._toLoad({ ...responder, task: _test.T_PUSH }, -1, 0)).toBe(false);
    scene.righting = 1;
    expect(director._toLoad(responder, -1, 0)).toBe(false);
  });
  // The short form of tools/crew_clip.mjs: whole bodies in the poses that are drawn, against each other, the wreck, the
  // vehicles and the circuit. The tool itself goes over hundreds of crashes.
  const kit = { THREE, CrowdLife, models, space, rescue, parseTrack, buildWorldLayout };
  it.each([["gp", 0, "small, he climbs out himself"], ["gp", 4, "on its side, pushed back up"], ["gp", 9, "upside down"], ["club", 3, "against a rail, on fire"], ["club", 50, "two wrecks"], ["gp", 53, "the driver cannot get out by himself"]])("%s, crash %i: %s", (name, n) => {
    const { track, layout } = world(name), r = measure(makeRig(kit, { track, layout, seed: 5 }), n);
    r.track = name;
    const crews = r.faults.filter((f) => f.group !== "driver alone");
    expect(crews.length, `${table([r])}\n${crews.map((f) => `${f.from.toFixed(1)} s, ${(f.deep * 100).toFixed(0)} cm: ${f.group}, ${f.what} (${f.who})`).join("\n")}`).toBe(0);
    expect(r.hung).toBe(false);
    expect(r.people).toBeGreaterThan(1);
    expect(r.arrived).toBeLessThan(5);
  });

  it("sees an overlap when there is one", () => {
    // the measurement has to fail when somebody is put into the wreck
    const { track, layout } = world("gp"), R = makeRig(kit, { track, layout, seed: 5 }), step = R.rd.update.bind(R.rd);
    R.rd.update = (dt, c) => { step(dt, c); const m = R.rd.crew.find((q) => q.phase === _test.C_WORK), sc = R.rd.scenes[0]; if (m && sc.t > 12) { const a = R.cl._actors[m.h & 255]; a.x = sc.pos.x; a.z = sc.pos.z; } };
    const bad = measure(R, 2, { seconds: 30 });
    expect(bad.faults.some((f) => /in the car/.test(f.group) && f.deep > 0.1)).toBe(true);
  });

  it("keeps clear of the player's car when it has stopped beside the crash", () => {
    const r = rig("gp", { people: true }), { rd, ctx, P } = r, s = P.len * 0.3;
    crash(r, s, 1, { level: 3, turn: 0.7 });
    P.at(s - 6, 0); ctx.carPos.set(P.x, rd.ground(P.x, P.z) + 0.3, P.z);
    const yaw = Math.atan2(P.fx, P.fz) + 0.3; ctx.carQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    let near = 9, worked = 0;
    const end = r.run(260, () => {
      for (const c of rd.crew) if (c.phase >= _test.C_OUT) { worked++; const dx = c.px - ctx.carPos.x, dz = c.pz - ctx.carPos.z; near = Math.min(near, Math.max(Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw)) - 1.0, Math.abs(dx * Math.sin(yaw) + dz * Math.cos(yaw)) - 2.35)); }
      return rd.active;
    });
    expect(end).toBeLessThan(260); expect(worked).toBeGreaterThan(1000);
    expect(near).toBeGreaterThan(0.2);
    expectQuiet(r);
  });

  it("walks round the pieces that lie about", () => {
    const r = rig("gp", { people: true }), { rd, ctx } = r;
    const { pos, yaw } = crash(r, rd.plan.len * 0.3, 1, { level: 3, turn: 0.7 }), sy = Math.sin(yaw), cy = Math.cos(yaw);
    // a wing in front, a wheel on either side, a panel behind: right where people want to stand
    ctx.loose = [[0.3, 3.4, 0.45, 0.8, 0.4], [-2.1, 0.9, 0.34, 0.2, 0.68], [2.0, -0.6, 0.34, 0.2, 0.68], [0.6, -3.6, 0.5, 0.4, 0.3]].map(([l, f, halfL, halfW, height]) => ({ on: true, x: pos.x + cy * l + sy * f, z: pos.z - sy * l + cy * f, yaw, halfL, halfW, height }));
    let near = 9, worked = 0;
    const end = r.run(260, () => {
      for (const c of rd.crew) if (c.phase === _test.C_WORK) for (const o of ctx.loose) { worked++; const dx = c.px - o.x, dz = c.pz - o.z; near = Math.min(near, Math.max(Math.abs(dx * cy - dz * sy) - o.halfW, Math.abs(dx * sy + dz * cy) - o.halfL)); }
      return rd.active;
    });
    expect(end).toBeLessThan(260); expect(r.heard).toContain("scene_clear"); expect(worked).toBeGreaterThan(1000);
    expect(near).toBeGreaterThan(0.1);
    expectQuiet(r);
  });

  it("works without a driver to look after, too", () => {
    const r = rig("gp", { people: true, drivers: null }), { rd } = r;
    expect(rd.drivers).toBe(null);
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    const end = r.run(310, () => rd.active); // the lift with strap, ropes and lashing takes 40 s longer than the one with four pins
    expect(end).toBeLessThan(300); expect(r.heard).toContain("scene_clear");
    expectQuiet(r);
  });

  it("nobody swings the car at people: the crane waits until they are through", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    const sc = rd.scenes[0];
    expect(r.run(200, () => sc.lift < _test.L_SWING || sc.liftT < 0.5)).toBeLessThan(200);
    const v = sc.vehicles[_test.VEH_KIND.indexOf("craneFlatbed")], c = rd.crew.find((q) => q.phase === _test.C_WORK), x0 = c.px, z0 = c.pz, all = rd.crew;
    const g = v.toWorld(new THREE.Vector3(), 0, 0, -1.2).sub(sc.P).setY(0).normalize(), swing = rd._inTheSwing.bind(rd);
    c.px = sc.P.x + g.x * 1.6; c.pz = sc.P.z + g.z * 1.6;
    rd.crew = [c];
    expect(swing(sc, v)).toBe(true);
    c.px = sc.P.x - g.x * 1.6; c.pz = sc.P.z - g.z * 1.6; // behind it nobody is in danger
    expect(swing(sc, v)).toBe(false);
    c.px = x0; c.pz = z0; rd.crew = all;
    let stop = true; rd._inTheSwing = () => stop;
    r.run(1); const t = sc.liftT; r.run(2);
    expect(sc.lift).toBe(_test.L_SWING); expect(sc.liftT - t).toBeLessThan(0.02);
    stop = false; r.run(12); expect(sc.lift).toBeGreaterThan(_test.L_SWING);
  });

  it("a door does not swing open against a hand that somebody holds out", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    expect(r.run(120, () => !rd.vehicles.some((v) => v.state === V_PARKED && v.kind === "rescueTruck"))).toBeLessThan(120);
    const v = rd.vehicles.find((q) => q.state === V_PARKED && q.kind === "rescueTruck"), q = v.pivots[5], cy = Math.cos(v.yaw), sy = Math.sin(v.yaw);
    for (const b of rd.space.bodies) b.on = false;
    v.doors[0] = 0; v.doorT[0] = 1;
    const x = Math.abs(q[0]) + 0.9, z = q[2] - 1.75, X = v.x + cy * x + sy * z, Z = v.z - sy * x + cy * z;
    rd.space.body(950, X, Z, 0.3, "point", v.yaw); expect(rd._inDoor(v, 0)).toBe(true);
    rd.space.body(950, X, Z, 0.3, "point", v.yaw + Math.PI); expect(rd._inDoor(v, 0)).toBe(false);
  });

  it("whoever points has room for the arm, all the time", () => {
    let points = 0, bad = 0;
    for (const f of [0.12, 0.3, 0.45, 0.62, 0.7, 0.8]) { // fewer of them stand about and point now that the lift needs their hands
      const r = rig("gp", { people: true, seed: 3 + f * 10 }), { rd } = r;
      crash(r, rd.plan.len * f, 1, { level: 3 });
      r.run(150, () => { for (const c of rd.crew) if (c.act === "POINT") { points++; if (!rd.space.free(c.id, c.px, c.pz, c.yaw, "point")) bad++; } return rd.active; });
    }
    expect(points).toBeGreaterThan(30); expect(bad).toBeLessThan(points * 0.06);
  });

  it("knows where the driver is who crawls out from under his car", () => {
    const r = rig("gp", { people: true }), { rd } = r, sc = rd.scenes[0], C = new Float64Array(140);
    crash(r, rd.plan.len * 0.62, -1, { level: 3, overturned: true, quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI - 0.05) });
    let seen = 0, far = 0;
    r.run(60, () => {
      if (sc.drv?.phase !== "crawls out" || sc.drv.out || !rd.drivers.capsules(0, C) || Math.hypot(C[0] - sc.pos.x, C[2] - sc.pos.z) < 1.2) return true;
      seen++; far = Math.max(far, Math.min(...[900, 910].map((id) => { const b = rd.space._body(id); return Math.hypot(b.x - C[0], b.z - C[2]); })));
      return true;
    });
    expect(seen).toBeGreaterThan(5); expect(far).toBeLessThan(0.5);
  });

  it("they push the car over together, and only when the driver has left the place", () => {
    const { track, layout } = world("gp"), R = makeRig(kit, { track, layout, seed: 5 }), { rd } = R, sc = rd.scenes[0];
    let sat = 0, early = 0, hands = 0, stance = 0;
    measure(R, 4, { seconds: 75, each: () => {
      const push = rd.crew.filter((c) => c.scene === sc && c.task === _test.T_PUSH);
      if (sc.sits) { sat++; if (push.some((c) => c.t > 0.3)) early++; }
      if (sc.righting > 0 && !hands) { hands = push.filter((c) => c.there && c.hold === 1).length; stance = push.filter((c) => c.grip === 3).length; }
    } });
    expect(sat).toBeGreaterThan(20); expect(early).toBe(0);
    expect(hands).toBeGreaterThan(1); /* the side boards leave room for two or three */ expect(stance).toBeGreaterThan(0);
  });

  it("whoever pushes has one foot flat in front and the toes of the other on the ground far behind", () => {
    const { rd } = rig("gp", { people: true }), P = new Float64Array(20), C = new Float64Array(140);
    for (const id of [0, 1]) {
      P.fill(0); rd._stance(P, id, { push: true }); space.bodyCapsules(P, 0, 0, 0, 0, 1, C);
      const foot = (k) => { const o = space.CAP_NAMES.indexOf(k ? "right foot" : "left foot") * 7; return { back: C[o + 2], front: C[o + 5], heel: C[o + 1] - C[o + 6], toe: C[o + 4] - C[o + 6] }; };
      const [a, b] = id ? [foot(1), foot(0)] : [foot(0), foot(1)];
      for (const y of [a.heel, a.toe, b.toe]) expect(Math.abs(y)).toBeLessThan(0.015);
      expect(b.heel).toBeGreaterThan(0.08); expect(a.back - b.front).toBeGreaterThan(0.55);
    }
  });

  it("a vehicle knows where its body will be, and whoever stands beside it steps back from that", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    let checked = 0, worst = 0;
    const due = [], way = (v, s, e) => v.latAt(s) + v.latAt(s + e) * 2 + v.latAt(s + 2 * e) * 4 + v.latAt(s + 3 * e) * 8; // another way has been laid since
    r.run(40, () => {
      for (const v of rd.vehicles) if (v.foreN > 4 && v.v > 2 && (v.foresee(), v.foreN > 4)) due.push({ v, way: way(v, v.s, v.foreD), s0: v.s, e: v.foreD, s: v.s + 3 * v.foreD, x: v.fore[12], z: v.fore[13] });
      for (let k = due.length - 1; k >= 0; k--) { const q = due[k]; if (q.v.state === V_IDLE || Math.abs(way(q.v, q.s0, q.e) - q.way) > 0.02) { due.splice(k, 1); continue; } if (q.v.s < q.s) continue; if (q.v.s - q.s < 0.05) { checked++; worst = Math.max(worst, Math.hypot(q.v.x - q.x, q.v.z - q.z)); } due.splice(k, 1); }
    });
    expect(checked).toBeGreaterThan(20);
    expect(worst).toBeLessThan(0.25);
    // one that turns toward somebody at its side
    const v = rd.vehicles.find((q) => q.kind === "craneFlatbed"), c = rd.crew.find((q) => q.phase === _test.C_WORK), F = v.fore, hit = rd.plan.hit, thing = rd.space.thing;
    rd.plan.hit = () => false; rd.space.thing = (x, z, m) => m;
    const pose = (k, x, z, a) => { F[k * 4] = x; F[k * 4 + 1] = z; F[k * 4 + 2] = Math.sin(a); F[k * 4 + 3] = Math.cos(a); };
    v.foreN = 3; v.foreD = 0.6; pose(0, 0, 0, 0); pose(1, 0.05, 0.6, 0.06); pose(2, 0.15, 1.2, 0.14);
    c.px = v.spec.W / 2 + 0.5; c.pz = 3;
    expect(v.reaches(c.px, c.pz, 0.42)).toBeLessThan(1.2);
    expect(rd._backOff(v, c)).toBe(true);
    expect(rd._ax - c.px).toBeGreaterThan(0.2);
    c.px = rd._ax; c.pz = rd._az;
    expect(v.reaches(c.px, c.pz, 0.42)).toBe(1e3);
    c.px = -v.spec.W / 2 - 0.5; // it turns away from this side
    expect(v.reaches(c.px, c.pz, 0.42)).toBe(1e3);
    rd.plan.hit = hit; rd.space.thing = thing;
  });

  it("nobody runs across in front of a vehicle to make way for it", () => {
    const r = rig("gp", { people: true }), { rd } = r, P = rd.plan;
    crash(r, P.len * 0.62, -1, { level: 3 });
    let v = null;
    r.run(60, () => !(v = rd.vehicles.find((q) => q.state === _test.V_IN && q.v > 5 && q.sB - q.s > 20)));
    const c = rd.crew.find((q) => q.phase === _test.C_WORK), hl = v.spec.L / 2, thing = rd.space.thing, hit = P.hit;
    const at = (ahead) => { c.s = v.s + hl + ahead; rd._swept(v, hl + ahead); c.lat = v.side * (rd._hi + 0.9); };
    let side = 1;
    P.hit = () => false;
    rd.space.thing = (x, z, m) => { P.locate(x, z); return (v.side * P.lat - (rd._lo + rd._hi) / 2) * side > 0 ? 0 : m; }; // no room on the near side
    at(4);
    expect(rd._byside(v, c)).toBe(false);
    v.v = 0; at(4); // but when it waits for them they do
    expect(rd._byside(v, c)).toBe(true);
    rd.space.thing = thing; P.hit = hit;
  });

  it("the load goes over the head of somebody who cannot get out of its way, and the crane's feet wait for toes", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    const sc = rd.scenes[0];
    expect(r.run(200, () => sc.lift < _test.L_SWING)).toBeLessThan(200);
    rd._inTheSwing = () => true;
    let low = 9;
    expect(r.run(60, () => { if (sc.lift === _test.L_SWING && sc.over >= 1) low = Math.min(low, sc.P.y - sc.gy); return sc.lift === _test.L_SWING; })).toBeLessThan(45);
    expect(low).toBeGreaterThan(2.1);
    const v = sc.vehicles[_test.VEH_KIND.indexOf("craneFlatbed")], c = rd.crew.find((q) => q.phase === _test.C_WORK), s = Math.sin(v.yaw), q = Math.cos(v.yaw), at = (a, b) => { c.px = v.x + s * a + q * b; c.pz = v.z + q * a - s * b; };
    rd.crew = [c];
    at(1.98, v.spec.W / 2 + 0.4); expect(rd._byFeet(v)).toBe(true);
    at(-1.0, v.spec.W / 2 + 0.4); expect(rd._byFeet(v)).toBe(false);
  });

  it("vehicles go past people at a crawl", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    let v = null;
    r.run(60, () => !(v = rd.vehicles.find((q) => q.state === _test.V_IN && q.v > 6 && q.sB - q.s > 30)));
    const c = rd.crew.find((q) => q.phase === _test.C_WORK && q.scene), all = rd.crew;
    v.foresee();
    c.px = v.fore[40] + v.fore[43] * (v.spec.W / 2 + 1.2); c.pz = v.fore[41] - v.fore[42] * (v.spec.W / 2 + 1.2); // a good step beside its way, some metres ahead
    rd.crew = [c]; rd.roomAhead(v);
    expect(v.easy).toBeLessThan(v.v + 3); expect(v.easy).toBeGreaterThan(2.3);
    c.px += v.fore[43] * 2; c.pz -= v.fore[42] * 2; rd.roomAhead(v);
    expect(v.easy).toBe(1e3);
    rd.crew = all;
  });

  it("people who lock each other in come apart again", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    r.run(20);
    const c = rd.crew.find((q) => q.phase === _test.C_WORK && q.hold <= 0 && q.now === 0), x0 = c.px, z0 = c.pz, go = () => rd._go(c, x0 + 6, z0, 0, 1.5);
    rd.space.safe = () => false; // nobody lets anybody by
    go();
    expect(r.run(60, () => { if (c.there) go(); return Math.hypot(c.px - x0, c.pz - z0) < 1; })).toBeLessThan(59);
  });

  it("nobody walks after the car while it hangs from the crane", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    const sc = rd.scenes[0];
    expect(r.run(200, () => sc.lift < _test.L_SWING)).toBeLessThan(200);
    const c = { scene: sc, px: sc.P.x + 5, pz: sc.P.z };
    while (rd.space.beyond(0, c.px, c.pz) > 1.1) c.px -= 0.05;
    expect(rd._toLoad(c, -1, 0)).toBe(true);
    expect(rd._toLoad(c, 1, 0)).toBe(false);
    sc.over = 1; // it goes over their heads: whoever is left there may go
    expect(rd._toLoad(c, -1, 0)).toBe(false);
  });

  it("nobody stands there for good because the free way allows only a very slow step", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    r.run(20);
    const c = rd.crew.find((q) => q.phase === _test.C_WORK && !q.prop);
    for (const b of rd.space.bodies) if (b.id !== c.id) b.on = false;
    let room = 3; rd.space.thing = () => room; rd.plan.hit = () => 0;
    const go = (v) => { rd._step(c, Math.sin(c.yaw) * v, Math.cos(c.yaw) * v, c.yaw, 1 / 60, true); return c.now; };
    const rest = () => { c.mvx = c.mvz = c.now = 0; }; rest(); // (nobody stops dead out of a walk)
    expect(go(0.12)).toBe(0.2); expect(go(0.02)).toBe(0); expect(go(0.5)).toBeCloseTo(0.2, 6); for (let i = 0; i < 6; i++) go(0.5); expect(c.now).toBeCloseTo(0.5, 6);
    rest(); room = 0.4; expect(go(0.12)).toBe(0); // beside a thing the foot would swing into it
  });

  it("walks like somebody with weight: no dead stop out of a run, no turn on the spot at speed, but never into anything", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, rd.plan.len * 0.62, -1, { level: 3 });
    r.run(20);
    const c = rd.crew.find((q) => q.phase === _test.C_WORK && !q.prop), dt = 1 / 60;
    for (const b of rd.space.bodies) if (b.id !== c.id) b.on = false;
    rd.space.thing = () => 3; rd.plan.hit = () => 0; let free = true; rd.space.safe = () => free; rd._besides = () => true;
    const go = (vx, vz) => { rd._step(c, vx, vz, NaN, dt, true); return [c.mvx, c.mvz]; };
    for (const stop of [[0, 0], [-3, 0], [0, 3]]) {
      c.mvx = 3; c.mvz = 0; c.now = 3; let last = [3, 0], frames = 0;
      for (; frames < 90; frames++) { const v = go(...stop); if (Math.hypot(...v) > 0) expect(Math.hypot(v[0] - last[0], v[1] - last[1]) / dt).toBeLessThan(Math.hypot(...last) > 0.25 ? 13 : 25); last = v; if (Math.hypot(v[0] - stop[0], v[1] - stop[1]) < 0.05) break; }
      expect(frames).toBeGreaterThan(12); expect(frames).toBeLessThan(70);
    }
    c.mvx = 3; c.mvz = 0; c.now = 3; free = false; expect(go(0, 0)).toEqual([0, 0]); // somebody in the way: at once
  });

  it("gets away, or gives up, when a stopped car shuts it in", () => {
    const r = rig("gp", { people: true }), { rd, ctx, P } = r, s = P.len * 0.12, side = 1, hw = P.read(P.half, s);
    crash(r, s, side, { level: 2 });
    P.at(s + 5, side * (hw - 0.4)); ctx.rivals = [{ pos: new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z), speed: 0 }];
    const end = r.run(330, () => rd.active);
    expect(end).toBeLessThan(330);
    expectQuiet(r);
  });
});

// ================================================================
describe("traffic, queues and housekeeping", () => {
  it("a second crash nearby waits, one far away gets its own crew", () => {
    const r = rig("gp"), { rd } = r;
    crash(r, 300, 1, { carIndex: 1 });
    r.run(1);
    crash(r, 325, -1, { carIndex: 2 });
    r.run(1);
    expect(rd.stats.scenes).toBe(1);
    expect(rd.stats.queued).toBe(1);
    crash(r, 1700, 1, { carIndex: 3 });
    r.run(1);
    expect(rd.stats.scenes).toBe(2);
    r.run(330, () => rd.active || rd.queue.some((q) => q.on), 1 / 15);
    expect(rd.wreckPose.length).toBe(RESCUE_LIMITS.scenes);
    expectQuiet(r);
  });

  it("sorts by what the crash has done, not by who sits in the car", () => {
    const hurt = (urgent, more = {}) => ({ condition: { urgent, awake: true, ...more } });
    expect(triage({ level: 2, fire: true })).toBe(1);
    expect(triage({ level: 3, ...hurt(3, { awake: false }) })).toBe(1);
    expect(triage({ level: 2, overturned: true, ...hurt(0, { trapped: true }) })).toBe(1);
    expect(triage({ level: 2, overturned: true })).toBe(2);
    expect(triage({ level: 3, ...hurt(2, { carry: true }) })).toBe(2);
    expect(triage({ level: 2, byPlayer: true, ...hurt(0) })).toBe(3);
    expect(triage({ level: 1, hasCar: false })).toBe(3);
  });

  it("the worse of two cars in one place gets the crew, even if it is reported second", () => {
    const r = rig("gp"), { rd } = r;
    crash(r, 300, 1, { carIndex: 1, level: 2 });
    r.run(0.5);
    crash(r, 312, -1, { carIndex: 2, level: 3, condition: { urgent: 3, awake: false } });
    r.run(0.5);
    expect(rd.scenes.filter((s) => s.on).map((s) => s.carIndex)).toEqual([2]);
    expect(rd.queue.filter((q) => q.on).map((q) => q.carIndex)).toEqual([1]);
    r.run(330, () => !rd.scenes.some((s) => s.on && s.carIndex === 1), 1 / 15); // and the other one is not forgotten
    expect(rd.scenes.some((s) => s.on && s.carIndex === 1)).toBe(true);
  });

  it("six cars in one place: the worst first, the others wait, and no one is forgotten or walked through", () => {
    const r = rig("gp", { people: true }), { rd } = r, seen = new Set();
    for (let k = 0; k < 6; k++) crash(r, 300 + k * 9, k & 1 ? 1 : -1, { carIndex: k + 1, level: 2, ...(k === 4 ? { level: 3, condition: { urgent: 3, awake: false } } : {}) });
    r.run(1);
    expect(rd.scenes.some((s) => s.on && s.carIndex === 5)).toBe(true);
    expect(rd.queue.filter((q) => q.on).length + rd.scenes.filter((s) => s.on).length).toBe(6);
    for (const q of rd.queue) if (q.on) expect(rd.space.wrecks.some((w) => w.on && Math.hypot(w.x - q.pos.x, w.z - q.pos.z) < 3)).toBe(true);
    r.run(1500, () => { for (const s of rd.scenes) if (s.on) seen.add(s.carIndex); return seen.size < 6; }, 1 / 10);
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("somebody who needs help at once does not wait for the crew next door", () => {
    const r = rig("gp"), { rd } = r;
    crash(r, 300, 1, { carIndex: 1, level: 2 });
    r.run(8);
    crash(r, 328, 1, { carIndex: 2, level: 3, condition: { urgent: 3, awake: false } });
    r.run(1);
    expect(rd.scenes.filter((s) => s.on)).toHaveLength(2);
  });

  it("sends the crew of a Grand Prix: 3 in the medical car, 6 to get somebody out, 3 marshals, the Rescue Chief", () => {
    const r = rig("gp", { people: true }), { rd } = r, seen = new Map();
    crash(r, 500, 1, { level: 3, carIndex: 1 });
    r.run(70, () => { for (const c of rd.crew) if (c.phase !== 0) seen.set(c.job, c.veh?.kind ?? "post"); return true; });
    const n = {}; for (const k of seen.values()) n[k] = (n[k] || 0) + 1;
    expect(n).toMatchObject({ medicalCar: 3, rescueTruck: 6, firePickup: 3, ambulance: 2, post: 3 });
    r.run(330, () => rd.active, 1 / 15); // and all of them go home again
    expectQuiet(r);
  });

  it("a wreck that is pushed while it waits is served where it is, and waits only once", () => {
    const r = rig("gp"), { rd, P } = r;
    crash(r, 300, 1, { carIndex: 1 });
    r.run(1);
    crash(r, 330, 1, { carIndex: 2 });
    const { yaw } = crash(r, 331, 1, { carIndex: 2 }); // the same car, reported again
    expect(rd.stats.queued + rd.queue.filter((q) => q.on).length).toBeGreaterThan(0);
    expect(rd.queue.filter((q) => q.on).length).toBe(1);
    P.at(336, 6);
    const now = new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z);
    rd.notify("wreckMoved", { pos: now, yaw, carIndex: 2 });
    let served = null;
    r.run(330, () => { served = rd.scenes.find((s) => s.on && s.carIndex === 2) ?? null; return !served; }, 1 / 15);
    expect(served).not.toBe(null);
    expect(Math.hypot(served.pos.x - now.x, served.pos.z - now.z)).toBeLessThan(0.1);
  });

  it("sweeps up after a crash the driver drove away from", () => {
    const r = rig("gp", { people: true }), { rd } = r;
    crash(r, 500, 1, { level: 1, hasCar: false });
    let swept = 0;
    r.run(60, () => { swept = Math.max(swept, rd.scenes[0].sweepT); return rd.active; });
    expect(swept).toBeGreaterThan(3);
    expect(rd.vehicles.some((v) => v.state !== V_IDLE)).toBe(false);
    expectQuiet(r);
  });

  it("a wreck that slides on after help was called gets its crew where it comes to rest", () => {
    const r = rig("gp"), { rd, ctx, P } = r;
    const { pos } = crash(r, 500, 1, { byPlayer: true, carIndex: -1, quat: ctx.carQuat });
    ctx.carPos.copy(pos);
    r.run(3);
    P.at(552, 6); ctx.carPos.set(P.x, rd.ground(P.x, P.z), P.z); // pushed on, still rolling, too far for its first crew (rescue-rolling.test.js has the shorter ways)
    ctx.carVel.set(3, 0, 0);
    r.run(1);
    expect(rd.scenes.some((s) => s.on && s.hasCar)).toBe(false);
    ctx.carVel.set(0, 0, 0);
    r.run(20, () => !rd.scenes.some((s) => s.on && s.hasCar && !s.standDown));
    const sc = rd.scenes.find((s) => s.on && s.hasCar);
    expect(sc.byPlayer).toBe(true);
    expect(Math.hypot(sc.pos.x - ctx.carPos.x, sc.pos.z - ctx.carPos.z)).toBeLessThan(0.1);
    rd.notify("carMoved"); // and if it does drive on, nobody else is sent
    r.run(1);
    expect(rd.queue.some((q) => q.on)).toBe(false);
  });

  it("a vehicle goes round a car that stands in its lane, or waits behind one it cannot pass", () => {
    for (const shut of [false, true]) {
      const r = rig("gp"), { rd, ctx, P } = r;
      crash(r, 600, 1);
      if (shut) { rd._goRound = () => false; rd._stopped = () => {}; } // neither a way round when it sees the car nor one laid past it from the start
      P.at(570, P.read(P.lanes[1][0], 570));
      ctx.carPos.set(P.x, rd.ground(P.x, P.z), P.z);
      const yaw = Math.atan2(P.fx, P.fz);
      ctx.carQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      let touch = 0;
      r.run(40, () => {
        for (const v of rd.vehicles) if (v.state !== V_IDLE && boxesTouch(v.x, v.z, Math.cos(v.yaw), Math.sin(v.yaw), v.spec.W / 2, v.spec.L / 2, ctx.carPos.x, ctx.carPos.z, Math.cos(yaw), Math.sin(yaw), 1.0, 2.7)) touch++;
      });
      expect(touch).toBe(0);
      const v = rd.vehicles[0];
      expect(v.state).toBe(V_PARKED);
      if (shut) expect(P.gap(v.s, 570)).toBeGreaterThan(4); // stopped short, the crew walk the rest
      else expect(P.gap(570, v.s)).toBeGreaterThan(5);
    }
  });

  it("reports the direction of an approaching or departing vehicle to marshal lifts", () => {
    const { rd, track } = rig("club");
    const race = new AIRaceManager(track), v = rd.vehicles[0];
    const [x, y, z] = track.center[0], pose = [x, y + .86, z, 0];
    Object.assign(v, { state: V_IN, x: x - 9, y, z, yaw: Math.PI / 2, v: 8, fade: 0 });
    rd._report(1 / 60);
    const o = rd.obstacles[0];
    expect(o).toMatchObject({ active: true, y, moving: true, vx: 8 });
    expect(o.vz).toBeCloseTo(0);
    expect(race.rejoinClear(pose, rd.obstacles)).toBe(false);
    v.yaw = -Math.PI / 2;
    rd._report(1 / 60);
    expect(o.vx).toBe(-8);
    expect(race.rejoinClear(pose, rd.obstacles)).toBe(true);
    v.state = V_PARKED;
    rd._report(1 / 60);
    expect(o).toMatchObject({ moving: false, vx: 0, vz: 0 });
    v.x = x;
    rd._report(1 / 60);
    expect(race.rejoinClear(pose, rd.obstacles)).toBe(false);
  });

  it("drives forward only, inside its limits", () => {
    const r = rig("club"), { rd, P } = r;
    crash(r, 400, 1, { level: 3 });
    const last = new Map();
    r.run(170, () => {
      for (const v of rd.vehicles) {
        if (v.state === V_IDLE) { last.delete(v); continue; }
        const s = last.get(v);
        if (s !== undefined) expect(P.gap(s, v.s)).toBeGreaterThan(-1e-3);
        last.set(v, v.s);
        expect(v.v).toBeLessThan(v.spec.vmax + 0.5);
        expect(Math.abs(v.pitch) + Math.abs(v.roll)).toBeLessThan(0.2);
      }
      return rd.active;
    });
  });

  it("pause freezes everything, reset clears it at any moment", () => {
    const r = rig("gp", { people: true }), { rd, ctx } = r;
    for (const t of [2, 9, 21, 48, 70]) {
      crash(r, 300, 1, { level: 3 });
      r.run(t);
      const v = rd.vehicles.map((q) => [q.state, q.x, q.z, q.v]);
      ctx.paused = true;
      for (let k = 0; k < 20; k++) rd.update(1 / 60, ctx);
      expect(rd.vehicles.map((q) => [q.state, q.x, q.z, q.v])).toEqual(v);
      ctx.paused = false;
      rd.reset();
      expectQuiet(r);
      r.crowdLife.reset();
    }
  });

  it("allocates nothing worth collecting", () => {
    // Everything is made in the constructor: a scene adds no meshes, no list grows and no object is replaced
    const r = rig("gp", { people: true }), { rd } = r;
    const parts = () => [rd.root.children.length, rd.obstacles, ...rd.obstacles, rd.emitters, ...rd.emitters, rd.crew, ...rd.crew, ...rd.scenes, ...rd.vehicles, rd.caution, ...rd.wreckPose, rd.stats, rd.blocks.length];
    const before = parts();
    crash(r, 300, 1, { level: 3, fire: true });
    r.run(200, () => rd.active);
    const after = parts();
    expect(after.length).toBe(before.length);
    expect(after.every((v, i) => v === before[i])).toBe(true);
  });

  it("ignores nonsense and works without a crowd, a camera or a car", () => {
    const r = rig("gp"), { rd } = r;
    rd.notify("wreck"); rd.notify("wreck", { pos: { x: NaN, y: 0, z: 0 } }); rd.notify("fire", null); rd.notify("whatever", {}); rd.notify("carMoved");
    rd.update(1 / 60, null); rd.update(NaN, r.ctx);
    expect(rd.active).toBe(false);
    rd.notify("wreck", { pos: new THREE.Vector3(0, 0, 0), level: 1 });
    for (let k = 0; k < 90; k++) rd.update(1 / 30, { timeSec: k / 30 });
    expect(rd.active).toBe(true);
    rd.dispose();
    expect(rd.root.parent).toBe(null);
  });
});
