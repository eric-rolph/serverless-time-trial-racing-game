import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { WAYS, boardAt, boardBag, boardWay, CAB_REACH, liftBag, openDoor, pullDoor, wayAt } from "../public/js/rescue-boarding.js";
import { soles } from "../../tools/gait_check.mjs";
import * as figures from "../public/js/crew-figures.js";
import * as models from "../public/js/rescue-models.js";
import { DOOR_OPEN, DOOR_WIDE } from "../public/js/rescue.js";
import { doorOverlap, FAULT_DEPTH, loadModules, makeRig } from "../../tools/crew_clip.mjs";
import { depthInVehicle } from "../../tools/crew_solid.mjs";

const P = new Float64Array(20), out = new Float64Array(5), flat = () => 0;
const ROLE = { firePickup: "FIRE", medicalCar: "MEDIC", ambulance: "MEDIC", rescueTruck: "RECOVERY", craneFlatbed: "RECOVERY" };
const SEATS = [];
for (const key of Object.keys(WAYS)) {
  const kind = key.replace(/Rear|Middle/g, ""), row = key.includes("Rear") ? 2 : 0;
  for (const side of [0, 1]) SEATS.push([key, side ? "right" : "left", kind, row + side, key.includes("Middle")]);
}

let cl;
const actors = {};
/** A drawn person of the crowd, held in place by hand. */
function person(role) {
  if (!actors[role]) actors[role] = cl._actors[cl.castClaim(role, 0, 0, 0, 0, { seed: 5, group: 1 }) & 255];
  return actors[role];
}
/** The vehicle as the director draws it: its body, and one door wide open. */
function vehicle(kind, door, roll = 0) {
  const pivots = models.vehicleBones(kind), body = new THREE.Matrix4().makeRotationZ(roll), open = models.vehicleSpec(kind).crane ? DOOR_WIDE : DOOR_OPEN;
  const bones = pivots.map((q, k) => {
    const m = body.clone();
    if (k === 5 + door) m.multiply(new THREE.Matrix4().makeTranslation(...q)).multiply(new THREE.Matrix4().makeRotationY((door & 1 ? 1 : -1) * open)).multiply(new THREE.Matrix4().makeTranslation(-q[0], -q[1], -q[2]));
    return { matrixWorld: m };
  });
  return { kind, body, pivots, bones };
}
/** Seat them t seconds into their way and give their parts the matrices they are drawn with. */
function put(a, v, way, door, t, scale = 1, returning = false) {
  boardAt(way, v.body, 0, door, t, scale, flat, P, out, a.tread.contacts);
  if (returning) {
    const panel = v.bones[5 + door].matrixWorld;
    boardBag(v.body, panel, door, t, way.time - t + .45, scale, P, out);
    pullDoor(v.body, panel, door, 1, t, scale, P, out);
  }
  a.scale = scale; a.fin.set(P); a.x = out[0]; a.y = out[1]; a.z = out[2]; a.yaw = out[3]; a.roll = out[4]; a.spin = a.lift = a.feetLow = 0; a.attachTo = -1;
  a.tread.clock(a.x, a.z, a.yaw, scale, 1 / 60);
  a.tread.cut = true;
  a.set = a.tread.free = a.tread.held = true; a.tread.blend = 0; // as after castPlace()
  cl._rig(a);
}

describe("reaching for a medical car", () => {
  it.each([0, 1])("distinguishes the mirror, the handle and the gap between them on side %i", door => {
    const side = door ? -1 : 1;
    const hit = (x, y, z, r) => doorOverlap(models, "medicalCar", 5 + door, side * x, y, z, r);
    // These four points are all inside the old common bounding box.
    expect(hit(1.08, .994, .13, .02)).toBe(0);
    expect(hit(.98, .994, .13, .02)).toBeGreaterThan(FAULT_DEPTH);
    expect(hit(.89, .87, .17, .02)).toBeGreaterThan(FAULT_DEPTH);
    expect(hit(1.10, 1.216, .846, .036)).toBeGreaterThan(FAULT_DEPTH);
    // A forearm can clip the mirror even if its centre misses.
    expect(hit(1.16, 1.216, .846, .036)).toBeGreaterThan(0);
    expect(hit(1.23, 1.216, .846, .036)).toBe(0);
  });

  it.each([0, 1])("leaves the approach and the end of the lift alone on side %i", door => {
    const yaw = door ? 1.45 : -.85, root = [door ? -1.73 : 1.89, 0, -.26, yaw];
    for (const [distance, fraction] of [[CAB_REACH, 0], [0, 1]]) {
      const pose = new Float64Array(20);
      liftBag(pose, door, yaw, fraction * .465);
      const before = pose.slice(), panel = vehicle("medicalCar", door, .11).bones[5 + door].matrixWorld;
      openDoor(panel, door, fraction, fraction, DOOR_OPEN, distance, 1, pose, root, 0);
      expect(pose).toEqual(before);
    }
  });
});

describe("in and out of the vehicles", () => {
  beforeAll(async () => {
    const m = await loadModules(), track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url))).buffer), layout = m.buildWorldLayout(track);
    const R = makeRig(m, { track, layout, seed: 3, drivers: null });
    cl = R.cl;
    for (const r of ["FIRE", "MEDIC", "RECOVERY"]) {
      const a = person(r);
      R.cc.camPos.set(a.x, a.y + 2, a.z - 5); R.cc.camFwd.set(0, 0, 1);
      for (let i = 0; i < 4; i++) cl.update(1 / 60, R.cc);
    }
  }, 120_000);

  it.each(SEATS)("%s, %s side: nobody goes through the floor, the sill, the wheel or the door", (key, side, kind, door, middle) => {
    const way = boardWay(kind, door, middle), v = vehicle(kind, door), a = person(ROLE[kind]);
    let worst = { deep: 0 };
    for (const scale of [0.97, 1.04]) for (let i = 0; i <= 40; i++) {
      put(a, v, way, door, way.time * i / 40, scale);
      const d = depthInVehicle(models, cl, a, v);
      if (d.deep > worst.deep) worst = { ...d, t: +(way.time * i / 40).toFixed(2) };
    }
    expect(worst.deep, JSON.stringify(worst)).toBeLessThan(0.055); // as deep as a cushion gives
  });

  it.each(SEATS)("%s, %s side: he gets in facing the cab, through nothing, with his hands on it", (key, side, kind, door, middle) => {
    const way = boardWay(kind, door, middle, true), v = vehicle(kind, door), a = person(ROLE[kind]), half = models.vehicleSpec(kind).W / 2, hand = [0, 0, 0];
    let worst = { deep: 0 }, away = 0, miss = 0;
    for (const scale of [0.97, 1.04]) for (let i = 0; i <= 40; i++) {
      const t = way.time * i / 40; put(a, v, way, door, t, scale);
      const d = depthInVehicle(models, cl, a, v), m = wayAt(way, t); if (d.deep > worst.deep) worst = { ...d, t: +t.toFixed(2) };
      if (m[0] > half + 0.12) away = Math.max(away, Math.abs(m[3] + Math.PI / 2)); // still outside: how far from facing the cab
      if (i > 24 && i < 37 && !middle) for (const [k, o] of [[door & 1 ? 60 : 48, 14], [door & 1 ? 48 : 60, 17]]) { for (let q = 0; q < 3; q++) hand[q] = m[o + q]; miss = Math.max(miss, Math.hypot(a.fr[k + 9] - hand[0] * (door & 1 ? -1 : 1), a.fr[k + 10] - hand[1], a.fr[k + 11] - hand[2])); }
    }
    expect(worst.deep, JSON.stringify(worst)).toBeLessThan(0.055);
    expect(away * 180 / Math.PI).toBeLessThan(60);
    expect(miss).toBeLessThan(0.10); // a hand's breadth of the grip
  });

  it.each([0, 1])("ducks under the roof while reaching for the pull, door %i", door => {
    const way = boardWay("medicalCar", door, false, true), a = person("MEDIC");
    let worst = { deep: 0 };
    // GP 3, front seat. The unladen return keys alone cleared the roof,
    // but a tall medic straightened too soon with the closing reach.
    for (const roll of [-.16, 0, .16]) {
      const v = vehicle("medicalCar", door, roll);
      for (const scale of [.97, 1.02, 1.04]) for (let i = 66; i >= 12; i--) {
        put(a, v, way, door, i / 60, scale, true);
        const d = depthInVehicle(models, cl, a, v);
        if (d.deep > worst.deep) worst = { ...d, roll, scale, t: i / 60 };
      }
    }
    expect(worst.deep, JSON.stringify(worst)).toBeLessThan(.04);
  });

  it.each([0, 1])("clears the crane sill between keys with the turning boot, door %i", door => {
    const v = vehicle("craneFlatbed", door), way = boardWay(v.kind, door, true), a = person("RECOVERY");
    let worst = { deep: 0 };
    for (const scale of [.97, 1, 1.04]) for (let frame = 0; frame <= 60; frame++) {
      const t = 3.15 + frame / 120;
      put(a, v, way, door, t, scale);
      const d = depthInVehicle(models, cl, a, v);
      if (d.deep > worst.deep) worst = { ...d, t, scale };
    }
    expect(worst.deep, JSON.stringify(worst)).toBeLessThan(.055);
  });

  it.each([0, 1])("holds the rendered boot on the road as the medic pivots, door %i", door => {
    const a = person("MEDIC"), way = boardWay("medicalCar", door), v = vehicle("medicalCar", door);
    const foot = 12 * door, xyz = new Float64Array(24);
    let drift = 0, height = 0;
    for (let i = 0; i <= 144; i++) {
      const t = i / 60;
      put(a, v, way, door, t);
      const marker = wayAt(way, t);
      if (marker[9] > 0.0001) continue;
      soles(figures, a, xyz);
      // The ankle's projection lies 55 mm forward from the heel towards the ball.
      const at = j => xyz[foot + j] + (xyz[foot + 6 + j] - xyz[foot + j]) * 55 / 170;
      drift = Math.max(drift, Math.hypot(at(0) - (door ? -1 : 1) * marker[8], at(2) - marker[10]));
      height = Math.max(height, Math.abs(at(1)));
    }
    expect(drift).toBeLessThan(0.01);
    expect(height).toBeLessThan(0.015);
  });

  it.each([0, 1])("keeps the inside glove clear of the raised knee, door %i", door => {
    const a = person("MEDIC"), way = boardWay("medicalCar", door), v = vehicle("medicalCar", door);
    const f = new Float64Array(31 * 12), relaxed = [0, 0, 0, 0, 0], side = door ? 0 : 13;
    const joint = index => new THREE.Vector3().fromArray(f, (index + side) * 12 + 9);
    const near = new THREE.Vector3();
    let gap = Infinity;
    for (let i = 60; i <= 114; i++) {
      put(a, v, way, door, i / 60);
      f.set(a.fr.subarray(12, 24));
      figures.bones(f, a.fin, relaxed, relaxed, a.fr.subarray(9, 12), [0, 1, 0], null, a.tread.leg, a.fr, 96);
      const thigh = new THREE.Line3(joint(14), joint(16)), shin = new THREE.Line3(joint(16), joint(17));
      for (const point of [joint(9), joint(10), joint(11)]) for (const bone of [thigh, shin]) {
        gap = Math.min(gap, bone.closestPointToPoint(point, true, near).distanceTo(point));
      }
    }
    expect(gap).toBeGreaterThan(0.115);
  });

  it("the check does see somebody who stands upright in a cab", () => {
    const v = vehicle("craneFlatbed", 0), a = person("RECOVERY");
    a.tread.contacts.fill(0); P.fill(0); a.scale = 1; a.fin.set(P); a.x = 0.56; a.y = 0; a.z = 3.1; a.yaw = 0; a.roll = a.spin = a.lift = a.feetLow = 0; a.attachTo = -1;
    cl._rig(a);
    expect(depthInVehicle(models, cl, a, v).deep).toBeGreaterThan(0.12);
  });

  it("leans with a truck that stands on a banked road, and stands upright beside it", () => {
    const door = 0, a = person("RECOVERY");
    for (const roll of [-0.14, 0.14]) {
      const v = vehicle("rescueTruck", door, roll), way = boardWay("rescueTruck", door, true);
      let deep = 0;
      for (let i = 0; i <= 12; i++) { put(a, v, way, door, way.time * i / 40); deep = Math.max(deep, depthInVehicle(models, cl, a, v).deep); }
      expect(deep).toBeLessThan(0.06);
      put(a, v, way, door, way.time);
      expect(Math.abs(a.roll) + Math.abs(P[16])).toBeLessThan(1e-6);
    }
  });

  it("a foot on the ground stays where it is until it is lifted", () => {
    for (const key of Object.keys(WAYS)) {
      const rows = WAYS[key];
      for (const o of [9, 12]) for (let i = 1; i < rows.length; i++) if (rows[i][o + 1] === 0 && rows[i - 1][o + 1] === 0) for (let k = 0; k < 3; k += 2) expect(Math.abs(rows[i][o + k] - rows[i - 1][o + k]), `${key} key ${i}`).toBeLessThan(0.02);
    }
  });

  it("the right side is the mirror image of the left one", () => {
    for (const kind of Object.keys(ROLE)) {
      const v = vehicle(kind, 0), way = boardWay(kind, 0), t = way.time * 0.4;
      boardAt(way, v.body, 0, 0, t, 1, flat, P, out); const L = [...out], p = [...P];
      boardAt(way, v.body, 0, 1, t, 1, flat, P, out);
      expect([-out[0], out[1], out[2], -out[3]].map((x, i) => Math.abs(x - L[i]) < 1e-9)).toEqual([true, true, true, true]);
      expect([P[11], P[12], P[5], P[1]].map((x, i) => Math.abs(x - [p[13], p[14], p[8], -p[1]][i]) < 1e-9)).toEqual([true, true, true, true]);
    }
  });
});
