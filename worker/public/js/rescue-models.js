/**
 * rescue-models.js — the trackside service fleet: eight vehicles of our own design, the hand tools their
 * crews use, and the one shader they share.
 *
 * Every vehicle is one mesh and one draw call. Paint, glass, rubber and lamps live in vertex attributes;
 * wheels, doors, crane and outriggers are rigid bones. Origin on the ground under the centre, +Z forward,
 * +Y up, so +X is the vehicle's left. Metres throughout.
 *
 * For parked scenery (race-day-world.js):
 *   createParkedVehicle("fire_pickup" | "medical_car" | "ambulance" | "course_car" | "rescue_truck"
 *     | "crane_flatbed" | "telehandler" | "marshal_buggy", { applyWorldAtmosphere, lights: 0..1 }) -> THREE.Mesh
 *   vehicleSpec(kind) -> { L, W, H, wheelbase, mass, ... }
 */
import * as THREE from "../vendor/three.module.js";
import { AMBER, C, CODE, Kit, SHUTTER_TOP, beacon } from "./fleet-kit.js";
import { courseCar, firePickup, medicalCar } from "./fleet-build.js";
import { marshalBuggy } from "./fleet-buggy.js";
import { ambulance, craneFlatbed, rescueTruck, telehandler } from "./fleet-trucks.js";
import { chooseLook } from "./fleet-look.js";
import { BEACON_CYCLE, LAMP_TIME, createVehicleMaterial, setFleetDust } from "./fleet-surface.js";

const BONE_NAMES = ["body", "wheelFL", "wheelFR", "wheelRL", "wheelRR", "doorFL", "doorFR", "doorRL", "doorRR"];

// ---------------------------------------------------------------- the fleet
const CRANE = { shoulder: [0, 2.44, 1.98], main: 2.30, jib: 2.30, elbow: [0, 2.44, -0.32], tip: [0, 2.44, -2.76], ext: 2.0,
  // the levers: panel and row (x out, y up, z ahead, metres between two), the knobs; the lid of the strap's locker by its upper edge; the steps up to the deck
  stand: { x: 1.185, y: 1.16, z: 2.30, pitch: 0.098, knob: [1.245, 1.335] }, locker: { x: 1.150, y: 0.89, z: 0.345 }, climb: { z: -0.78 } };
const BOOM = { pivot: [0, 1.30, -1.62], outer: 3.0, head: [0, 1.30, 1.84], ext: 1.7 };
/** Sizes in metres, mass in kg. axF and axR are axle positions along +Z. seats: where people sit, by door bone. */
const SPECS = {
  firePickup: { L: 5.53, W: 1.90, H: 1.96, wheelbase: 3.085, track: 1.57, wheelR: 0.39, axF: 1.67, axR: -1.415, mass: 2450, vmax: 32, accel: 3.6, brake: 6, ayMax: 6, spring: 1.55, build: firePickup, bones: 9, roll: 1 },
  medicalCar: { L: 4.86, W: 1.94, H: 1.89, wheelbase: 2.915, track: 1.65, wheelR: 0.38, axF: 1.55, axR: -1.365, mass: 2250, vmax: 34, accel: 4.4, brake: 6.5, ayMax: 6.5, spring: 1.7, build: medicalCar, bones: 9, roll: 0.9 },
  ambulance: { L: 6.02, W: 2.02, H: 2.75, wheelbase: 3.665, track: 1.72, wheelR: 0.355, axF: 1.95, axR: -1.715, mass: 3400, vmax: 24, accel: 2.2, brake: 5, ayMax: 4, spring: 1.25, build: ambulance, bones: 9, roll: 1.3 },
  rescueTruck: { L: 6.80, W: 2.22, H: 3.03, wheelbase: 3.90, track: 1.75, wheelR: 0.375, axF: 2.15, axR: -1.75, mass: 6200, vmax: 22, accel: 1.8, brake: 4.4, ayMax: 3.6, spring: 1.15, build: rescueTruck, bones: 9, roll: 1.25 },
  craneFlatbed: { L: 8.60, W: 2.40, H: 2.95, wheelbase: 4.60, track: 1.95, wheelR: 0.40, axF: 3.05, axR: -1.55, mass: 9000, vmax: 20, accel: 1.5, brake: 4, ayMax: 3.2, spring: 1.05, build: craneFlatbed, bones: 24, roll: 1.1, crane: CRANE },
  telehandler: { L: 4.90, W: 1.86, H: 2.02, wheelbase: 2.39, track: 1.53, wheelR: 0.485, axF: 1.22, axR: -1.17, mass: 5400, vmax: 8, accel: 1.4, brake: 3, ayMax: 2.5, spring: 1.6, build: telehandler, bones: 13, roll: 0.5, boom: BOOM, tools: [12] },
  courseCar: { L: 4.88, W: 1.90, H: 1.58, wheelbase: 2.85, track: 1.66, wheelR: 0.345, axF: 1.46, axR: -1.39, mass: 1850, vmax: 45, accel: 6, brake: 9, ayMax: 9, spring: 2.0, build: courseCar, bones: 9, roll: 0.55 },
  marshalBuggy: { L: 3.02, W: 1.50, H: 2.00, wheelbase: 2.02, track: 1.24, wheelR: 0.32, axF: 0.98, axR: -1.04, mass: 720, vmax: 14, accel: 2.5, brake: 5, ayMax: 4, spring: 1.8, build: marshalBuggy, bones: 9, roll: 0.8 },
};
/**
 * How people sit and get in: the left side of every vehicle, the right side is the mirror image. The cabs are built round these numbers and
 * rescue.test.js holds the drawn floors, cushions, sills and steps against them. hip: middle of the pelvis of somebody who sits (hip joints 0.05
 * below it), lean: how far the back rest lies back [rad]. cushion, floor, sill, step: heights of what carries weight. doorway: the hole that is there
 * once the door is open, leaf: the shut door with its window frame, mirror: what stands off it near the hinge. ceiling: the headlining over the seats. All ranges are [low, high].
 */
const ENTRY = {
  firePickup: { swing: 1.22, ceiling: 1.735, doors: [
    { bone: 5, hip: [0.40, 0.815, 0.12], lean: 0.25, cushion: 0.68, floor: { y: 0.52, x: [0.14, 0.84], z: [0.30, 1.06] }, sill: { y: 0.585, x: [0.84, 0.92], z: [-0.04, 0.98] }, step: { y: 0.476, x: [0.93, 1.0], z: [-0.72, 0.92] }, doorway: { y: [0.585, 1.685], z: [-0.04, 0.98] }, leaf: { x: [0.70, 0.98], y: [0.56, 1.69], z: [-0.04, 0.98] }, mirror: { x: [0.84, 1.15], y: [1.17, 1.42], z: [0.70, 0.94] }, ground: [1.16, 0.40] },
    { bone: 7, hip: [0.40, 0.825, -0.77], lean: 0.11, cushion: 0.69, floor: { y: 0.52, x: [0.14, 0.84], z: [-0.52, -0.12] }, sill: { y: 0.585, x: [0.84, 0.92], z: [-0.94, -0.04] }, step: { y: 0.476, x: [0.93, 1.0], z: [-0.72, 0.92] }, doorway: { y: [0.585, 1.685], z: [-0.94, -0.04] }, leaf: { x: [0.70, 0.98], y: [0.56, 1.69], z: [-0.94, -0.04] }, ground: [1.16, -0.62] }] },
  medicalCar: { swing: 1.22, ceiling: 1.665, doors: [
    { bone: 5, hip: [0.40, 0.72, 0.12], lean: 0.28, cushion: 0.585, floor: { y: 0.40, x: [0.14, 0.83], z: [0.30, 1.04] }, sill: { y: 0.525, x: [0.83, 0.92], z: [-0.03, 1.04] }, step: null, doorway: { y: [0.525, 1.605], z: [-0.03, 1.04] }, leaf: { x: [0.70, 0.99], y: [0.50, 1.61], z: [-0.03, 1.04] }, mirror: { x: [0.86, 1.15], y: [1.09, 1.32], z: [0.72, 0.98] }, ground: [1.17, 0.42] },
    { bone: 7, hip: [0.40, 0.73, -0.79], lean: 0.24, cushion: 0.595, floor: { y: 0.40, x: [0.14, 0.83], z: [-0.52, -0.12] }, sill: { y: 0.525, x: [0.83, 0.92], z: [-0.92, -0.03] }, step: null, doorway: { y: [0.525, 1.605], z: [-0.92, -0.03] }, leaf: { x: [0.70, 0.99], y: [0.50, 1.61], z: [-0.92, -0.03] }, ground: [1.17, -0.56] }] },
  ambulance: { swing: 1.22, ceiling: 2.40, middle: [0, 1.11, 1.34], doors: [
    { bone: 5, hip: [0.46, 1.11, 1.34], lean: 0.15, cushion: 0.975, floor: { y: 0.66, x: [0.10, 0.68], z: [1.56, 2.10] }, sill: { y: 0.605, x: [0.90, 0.985], z: [0.98, 1.49] }, step: { y: 0.387, x: [0.87, 1.02], z: [-0.81, 1.46] }, doorway: { y: [0.605, 2.17], z: [0.98, 2.02] }, leaf: { x: [0.82, 1.04], y: [0.58, 2.17], z: [0.98, 2.02] }, mirror: { x: [0.94, 1.31], y: [1.50, 1.88], z: [1.72, 1.98] }, ground: [1.24, 1.32] }] },
  rescueTruck: { swing: 1.22, ceiling: 2.24, middle: [0, 1.11, 1.52], doors: [
    { bone: 5, hip: [0.46, 1.11, 1.52], lean: 0.12, cushion: 0.975, floor: { y: 0.66, x: [0.10, 0.68], z: [1.74, 2.34] }, sill: { y: 0.605, x: [0.90, 0.985], z: [1.16, 1.69] }, step: { y: 0.4465, x: [0.88, 1.03], z: [1.18, 1.66] }, doorway: { y: [0.605, 2.05], z: [1.16, 2.24] }, leaf: { x: [0.86, 1.04], y: [0.58, 2.05], z: [1.16, 2.24] }, mirror: { x: [0.94, 1.31], y: [1.50, 1.88], z: [1.94, 2.20] }, ground: [1.26, 1.48] }] },
  craneFlatbed: { swing: 1.5, ceiling: 2.65, middle: [0, 1.39, 3.06], doors: [
    { bone: 5, hip: [0.56, 1.39, 3.06], lean: 0.12, cushion: 1.255, floor: { y: 0.92, x: [0.16, 1.02], z: [3.42, 4.06] }, sill: { y: 0.885, x: [1.02, 1.12], z: [3.44, 3.94] }, step: { y: 0.547, x: [0.94, 1.16], z: [3.69, 4.03] }, doorway: { y: [0.885, 2.36], z: [2.92, 3.94] }, leaf: { x: [0.99, 1.16], y: [0.86, 2.36], z: [2.92, 3.94] }, ground: [1.56, 3.58] }] },
  courseCar: { swing: 0, doors: [{ bone: 0, hip: [0.37, 0.47, 0.02], lean: 0.36, cushion: 0.335, floor: { y: 0.24, x: [0.12, 0.80], z: [0.20, 0.98] } }] },
};
for (const k of Object.keys(ENTRY)) SPECS[k].entry = ENTRY[k];
const TAGS = {
  fire_pickup: "firePickup", medical_car: "medicalCar", ambulance: "ambulance", rescue_truck: "rescueTruck",
  crane_flatbed: "craneFlatbed", telehandler: "telehandler", course_car: "courseCar", marshal_buggy: "marshalBuggy",
};
export const VEHICLE_KINDS = Object.freeze(Object.keys(SPECS));
export const VEHICLE_TAGS = Object.freeze({ ...TAGS });

const kindOf = (kind) => (SPECS[kind] ? kind : TAGS[kind] ?? null);
/** Size and handling data of a vehicle, by kind ("firePickup") or layout tag ("fire_pickup"). */
export function vehicleSpec(kind) { return SPECS[kindOf(kind)] ?? null; }

const _kits = new Map();
function kitOf(kind, far) {
  const key = kind + (far ? " far" : "");
  let m = _kits.get(key);
  if (!m) { m = new Kit({ far }); SPECS[kind].build(m, SPECS[kind]); _kits.set(key, m); }
  return m;
}
/** Whose vehicles they are, before the first one is built. place: "eifel", "alpine" or "moab"; name: the circuit's. */
export function setFleetLook(place, name) { setFleetDust(chooseLook(place, name).dust); _kits.clear(); _parked.geo.clear(); }
/** Drop the build buffers once every geometry has been made. */
export function releaseVehicleBuilders() { _kits.clear(); }

/**
 * Merged geometry of a whole vehicle at rest. skinned adds the bone attributes the rescue director uses. far: a cheap shape for the
 * distance. plain: for materials that know neither the atlas nor glass one can see through.
 */
export function vehicleGeometry(kind, { skinned = false, far = false, plain = false } = {}) {
  const k = kindOf(kind), key = `${k} ${skinned} ${far} ${plain}`, ready = ahead.get(key);
  if (ready) { ahead.delete(key); return unpackGeometry(ready); } // every caller gets one of its own
  return k ? kitOf(k, far).geometry({ skinned, plain: plain || far, without: skinned ? null : SPECS[k].tools, skip: skinned ? 0 : CODE.RIDER }) : null;
}

const ahead = new Map(); // what a worker has made already
const LOOKS = [{ skinned: true }, {}]; // the fleet of the rescue crews, and the same vehicles parked
/** In a worker: every vehicle the circuit starts with, as plain arrays. */
export function packVehicles() {
  return Object.keys(SPECS).flatMap((k) => LOOKS.map(({ skinned = false }) => {
    const g = vehicleGeometry(k, { skinned }), { min, max } = g.boundingBox, { center, radius } = g.boundingSphere;
    return [`${k} ${skinned} false false`, {
      attributes: Object.entries(g.attributes).map(([name, a]) => [name, a.array, a.itemSize, a.normalized]), index: g.index.array,
      box: [min.toArray(), max.toArray()], ball: [center.toArray(), radius],
    }];
  }));
}
/** On the page: vehicleGeometry() hands these out instead of building them. */
export function takeVehicles(list) { for (const [key, g] of list) ahead.set(key, g); }
function unpackGeometry(g) {
  const geo = new THREE.BufferGeometry();
  for (const [name, array, size, normalized] of g.attributes) geo.setAttribute(name, new THREE.BufferAttribute(array, size, normalized));
  geo.setIndex(new THREE.BufferAttribute(g.index, 1));
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(...g.box[0]), new THREE.Vector3(...g.box[1]));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(...g.ball[0]), g.ball[1]);
  return geo;
}

/** Rest pivot of each bone, in vehicle space. */
export function vehicleBones(kind) {
  const S = vehicleSpec(kind);
  if (!S) return null;
  const x = S.track / 2, r = S.wheelR, out = [[0, 0, 0], [x, r, S.axF], [-x, r, S.axF], [x, r, S.axR], [-x, r, S.axR]];
  const hinge = DOOR_HINGES[kindOf(kind)];
  if (hinge) for (const h of hinge) out.push([h[0], h[1], h[2]], [-h[0], h[1], h[2]]);
  while (out.length < 9) out.push([0, 1, 0]);
  if (S.crane) out.push([0, 0.8, 1.98], [0, 0.8, 1.98], [0, 1.52, 1.98], S.crane.shoulder, S.crane.elbow, S.crane.elbow, S.crane.elbow, S.crane.tip, [0.047, S.crane.tip[1] - 0.318, S.crane.tip[2]]);
  if (S.crane) { const q = S.crane.stand, k = S.crane.locker; for (let i = 0; i < 4; i++) out.push([0, q.y, q.z + (1.5 - i) * q.pitch]); out.push([k.x, k.y, k.z], [-k.x, k.y, k.z]); }
  if (S.boom) out.push(S.boom.pivot, S.boom.pivot, S.boom.head, [0, S.boom.pivot[1] - 0.6, S.boom.head[2] + 0.7]);
  return out;
}
const DOOR_HINGES = {
  firePickup: [[0.93, 0.9, 0.98], [0.93, 0.9, -0.04]],
  medicalCar: [[0.95, 0.9, 1.04], [0.95, 0.9, -0.03]],
  ambulance: [[0.99, 1.2, 2.02], [0.95, 1.4, -2.96]], // the second pair are the back doors
  rescueTruck: [[0.99, 1.2, 2.24]],
  craneFlatbed: [[1.12, 1.4, 3.94]],
};

// ---------------------------------------------------------------- parked
const _parked = { geo: new Map(), mat: new Map() };
/**
 * A parked vehicle for scenery: one mesh, no bones, origin on the ground under its centre, +Z forward.
 * Geometry and material are shared by every parked copy of the same kind, so only dispose them with the scene.
 * own: a material of its own, for one that can be dented.
 */
export function createParkedVehicle(kind, { applyWorldAtmosphere = null, lights = 0, own = false } = {}) {
  const k = kindOf(kind);
  if (!k) return null;
  let geo = _parked.geo.get(k);
  if (!geo) _parked.geo.set(k, (geo = vehicleGeometry(k)));
  let mat = own ? createVehicleMaterial(applyWorldAtmosphere, { lights, axles: SPECS[k] }) : _parked.mat.get(k + lights);
  if (!mat) _parked.mat.set(k + lights, (mat = createVehicleMaterial(applyWorldAtmosphere, { lights, axles: SPECS[k] })));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Parked " + k;
  mesh.renderOrder = -1;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.vehicle = k;
  mesh.userData.spec = SPECS[k];
  return mesh;
}

export const _test = { Kit, C };
export { Kit as Mesher, C as PAINT, beacon as beaconPaint, AMBER as BEACON_AMBER, BONE_NAMES, SHUTTER_TOP, LAMP_TIME, BEACON_CYCLE, createVehicleMaterial };
