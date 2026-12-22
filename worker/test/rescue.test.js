import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { RescueDirector, RESCUE_LIMITS, _test } from "../public/js/rescue.js";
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

function rig(name = "gp", { people = false, seed = 5 } = {}) {
  const { track, layout } = world(name), scene = new THREE.Scene(), effects = fakeEffects();
  const ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction() {} } };
  const crowdLife = people ? new CrowdLife({ scene, ambience, THREE, seed, effects, layout, track }) : null;
  const heard = [];
  if (crowdLife) { const n = crowdLife.notify.bind(crowdLife); crowdLife.notify = (k, d) => { heard.push(k); return n(k, d); }; }
  const rd = new RescueDirector({ THREE, scene, ambience, layout, track, effects, crowdLife, seed });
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
describe("vehicles", () => {
  it.each(VEHICLE_KINDS)("%s stands on its wheels, the size it says it is", (kind) => {
    const S = vehicleSpec(kind), g = vehicleGeometry(kind), p = g.attributes.position.array;
    let bad = 0; const lo = [9, 9, 9], hi = [-9, -9, -9];
    for (let i = 0; i < p.length; i++) { if (!Number.isFinite(p[i])) bad++; lo[i % 3] = Math.min(lo[i % 3], p[i]); hi[i % 3] = Math.max(hi[i % 3], p[i]); }
    expect(bad).toBe(0);
    expect(Math.abs(lo[1])).toBeLessThan(0.03);
    expect(Math.abs(hi[2] - lo[2] - S.L)).toBeLessThan(0.7);
    expect(hi[0] - lo[0]).toBeGreaterThan(S.W - 0.05);
    expect(hi[0] - lo[0]).toBeLessThan(S.W + 0.75); // mirrors
    expect(p.length / 9).toBeLessThan(12_000);
    expect(vehicleBones(kind).length).toBeGreaterThanOrEqual(9);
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
    expect(first.wave).toBeGreaterThan(first.out);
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
    const t = r.run(150, () => rd.scenes[0].lift !== _test.L_DONE);
    expect(t).toBeLessThan(120);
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
    P.at(512, 6); ctx.carPos.set(P.x, rd.ground(P.x, P.z), P.z); // pushed on, still rolling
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
      if (shut) rd._goRound = () => false;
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
