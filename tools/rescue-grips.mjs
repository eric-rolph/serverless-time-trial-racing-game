#!/usr/bin/env node
// node tools/rescue-grips.mjs fresh.json [--every-frame] [--banks | --assisted | --pulse]
// --pulse follows both hands as the helper steadies the slumped head.
// --banks checks moving gloves on the shell, handles and suit through ten
// lifts on uneven ground. Add --app-track to repeat with per-circuit actors.
// --assisted checks the transfer around the halo and the wrist coming
// over the side of the car, including arm motion at 30, 48 and 60 Hz.
// Run through the shared queue. Replays representative rescues without a display.
// Optional --workers N splits complete rescues over N threads, including
// this one. Reserve the same CPU/worker count and enough RAM in the queue.
// A wrist target alone cannot prove contact. Measure the posed glove vertices
// against the surface the hand is working on, in metres. The nearest vertex is
// an upper bound on a mesh gap. Contact samples do not rule out penetration.
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { Worker, parentPort, workerData } from "node:worker_threads";
import assert from "node:assert/strict";
import { GLTFLoader } from "../worker/public/vendor/GLTFLoader.js";
import { buildCar } from "../worker/public/js/car.js";
import { fnv1a64 } from "../worker/public/js/track.js";
import { seedOf } from "../worker/public/js/injury.js";
import { makeRig, loadModules, crashKind, measure } from "./crew_clip.mjs";
import { helmetMesh } from "./helmet-mesh.mjs";
import { HURT } from "./medic_clip.mjs";
import { MedicalKit, PARTS } from "../worker/public/js/medical-kit.js";
import * as D from "../worker/public/js/driver-figure.js";
import { SCREEN } from "../worker/public/js/crew-space.js";
import * as F from "../worker/public/js/crew-figures.js";

const root = fileURLToPath(new URL("../", import.meta.url)), file = path => readFileSync(new URL(path, import.meta.url));
const out = process.argv[2];
assert(out && !out.startsWith("-"), "Supply a new path for the report");
const option = process.argv.indexOf("--workers");
const workers = option < 0 ? 1 : Number(process.argv[option + 1]);
assert(Number.isInteger(workers) && workers >= 1 && workers <= 8, "--workers must be 1 to 8");
const banks = process.argv.includes("--banks");
const pulse = process.argv.includes("--pulse");
const checkHelmet = banks || pulse;
const circuitCast = process.argv.includes("--app-track");
const closeUp = (name, n, fps) => circuitCast && name === "gp" && n === 126 && fps === 48;
const assisted = process.argv.includes("--assisted");
assert([banks, pulse, assisted].filter(Boolean).length <= 1, "Select one replay set");
const stride = checkHelmet || assisted || process.argv.includes("--every-frame") ? 1 : 8;
const modules = await loadModules(root);
const { THREE } = modules;
const raw = file("../worker/public/models/crew.bin"), data = raw[0] === 31 ? gunzipSync(raw) : raw;
const kit = F.unfold(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
const rest = F.standing(), frame = new Float64Array(rest.length), pose = new Float64Array(rest.length);
const only = (p, index) => {
  const part = p.parts[index];
  return [...new Set(p.index.subarray(part.start, part.start + part.count))];
};
// The game picks an outfit by role, seed and variant. Use the finest
// model for that choice before the camera varies the mix of faces.
const map = new Map();
function armJoint(v, side) {
  const q = v * 4;
  let nearest = 0;
  for (let i = 1; i < 4; ++i) if (kit.weight[q + i] > kit.weight[q + nearest]) nearest = i;
  return kit.skin[q + nearest] - (9 + 13 * side);
}
function glove(body, side, topology = false) {
  const key = 2 * body + side;
  if (!map.has(key)) {
    const vertices = [], unique = new Map();
    for (const v of only(kit, 3 * body)) {
      const q = v * 4, joint = armJoint(v, side);
      if (joint < 0 || joint > 3) continue;
      const point = { q, joint };
      vertices.push(point);
      // Keep every UV seam for finger connectivity, but measure an
      // identical skinned point once. Require all four influences in
      // the same order so every multiply and add sees the same inputs.
      const id = [kit.position.subarray(q, q + 3), kit.skin.subarray(q, q + 4), kit.weight.subarray(q, q + 4)].join("/");
      if (!unique.has(id)) unique.set(id, point);
    }
    assert(vertices.length > 10);
    map.set(key, { vertices, contacts: Array.from(unique.values()) });
  }
  const { vertices, contacts } = map.get(key);
  return topology ? vertices : contacts;
}
// The four fingers share joints. Separate the actual mesh beyond the
// webbing, welding split UV seams in bind space before following edges.
function fingerIds(body, side) {
  const links = new Map(), seams = new Map(), wrist = (9 + 13 * side) * 12;
  function link(a, b) {
    if (!links.has(a) || !links.has(b)) return;
    links.get(a).add(b);
    links.get(b).add(a);
  }
  for (const { q, joint } of glove(body, side, true)) {
    if (joint === 3) continue; // thumb
    const [x, y, z] = kit.position.subarray(q, q + 3);
    const along = (rest[wrist + 1] * x + rest[wrist + 4] * y + rest[wrist + 7] * z) / 4096;
    if (along + rest[wrist + 10] >= -.105) continue;
    links.set(q, new Set());
    const id = [x, y, z].join();
    if (seams.has(id)) link(q, seams.get(id));
    else seams.set(id, q);
  }
  const { start, count } = kit.parts[3 * body];
  for (let j = start; j < start + count; j += 3) {
    const [a, b, c] = kit.index.subarray(j, j + 3);
    link(4 * a, 4 * b);
    link(4 * b, 4 * c);
    link(4 * c, 4 * a);
  }
  const ids = new Map();
  let n = 0;
  for (const q of links.keys()) {
    if (ids.has(q)) continue;
    ++n;
    const pending = [q];
    while (pending.length) {
      const p = pending.pop();
      if (ids.has(p)) continue;
      ids.set(p, n);
      pending.push(...links.get(p));
    }
  }
  assert.equal(n, 4, "Expected four separate fingers beyond the webbing");
  return ids;
}
function skin(a) {
  frame.set(a.fr.subarray(12, 24));
  F.bones(frame, a.fin, a.leftHand, a.rightHand, null, null, null, a.tread.leg, a.fr, 96, a.tracking || !!(a.fixation && a.balance));
  for (let o = 0; o < frame.length; o += 12)
    for (let j = o; j < o + 12; j += 3) for (let i = 0; i < 3; ++i)
      pose[j + i] = frame[o + i] * rest[j] + frame[o + 3 + i] * rest[j + 1] + frame[o + 6 + i] * rest[j + 2] + (j === o + 9 ? frame[o + 9 + i] : 0);
}
function vertex(q, out) {
  const x = kit.position[q] / 4096, y = kit.position[q + 1] / 4096, z = kit.position[q + 2] / 4096;
  let u = 0, v = 0, t = 0;
  for (let i = 0; i < 4; ++i) {
    const w = kit.weight[q + i] / 255;
    if (!w) continue;
    const k = 12 * kit.skin[q + i];
    u += w * (pose[k] * x + pose[k + 3] * y + pose[k + 6] * z + pose[k + 9]);
    v += w * (pose[k + 1] * x + pose[k + 4] * y + pose[k + 7] * z + pose[k + 10]);
    t += w * (pose[k + 2] * x + pose[k + 5] * y + pose[k + 8] * z + pose[k + 11]);
  }
  out[0] = u; out[1] = v; out[2] = t;
  return out;
}

const driver = D.readFigure(), bind = D._test.REST, skinDriver = bind.map(() => new THREE.Matrix4());
const scratch = new THREE.Vector3(), nearest = new THREE.Vector3();
// The closest point may lie far from all three corners of a long face.
// Build a small tree once, and update the bounds as the patient moves.
function surface(points, faces) {
  const build = (list, depth) => {
    if (list.length < 12) return { list, box: new THREE.Box3() };
    const axis = ["x", "y", "z"][depth % 3], centre = f => f.a[axis] + f.b[axis] + f.c[axis];
    list.sort((a, b) => centre(a) - centre(b));
    const i = list.length >> 1;
    return { a: build(list.slice(0, i), depth + 1), b: build(list.slice(i), depth + 1), box: new THREE.Box3() };
  };
  const tree = build(faces, 0);
  let closest;
  function update(n = tree) {
    if (!n.list) return n.box.copy(update(n.a)).union(update(n.b));
    n.box.makeEmpty();
    for (const tri of n.list) n.box.expandByPoint(tri.a).expandByPoint(tri.b).expandByPoint(tri.c);
    return n.box;
  }
  function dist2(p, box) {
    const x = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
    const y = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
    const z = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
    return x*x + y*y + z*z;
  }
  function search(p, best, node = tree) {
    if (node.list) {
      for (const tri of node.list) {
        if (tri.x0 !== undefined) {
          const x = p.x < tri.x0 ? tri.x0 - p.x : p.x > tri.x1 ? p.x - tri.x1 : 0;
          const y = p.y < tri.y0 ? tri.y0 - p.y : p.y > tri.y1 ? p.y - tri.y1 : 0;
          const z = p.z < tri.z0 ? tri.z0 - p.z : p.z > tri.z1 ? p.z - tri.z1 : 0;
          if (x*x + y*y + z*z > best) continue;
        }
        const d = tri.closestPointToPoint(p, nearest).distanceToSquared(p);
        if (d < best) { best = d; closest = tri; }
      }
    } else {
      const da = dist2(p, node.a.box), db = dist2(p, node.b.box);
      if (da < db) {
        if (da < best) best = search(p, best, node.a);
        if (db < best) best = search(p, best, node.b);
      } else {
        if (db < best) best = search(p, best, node.b);
        if (da < best) best = search(p, best, node.a);
      }
    }
    return best;
  }
  function crossings(ray, node = tree) {
    if (!ray.intersectsBox(node.box)) return 0;
    if (!node.list) return crossings(ray, node.a) + crossings(ray, node.b);
    let count = 0;
    for (const tri of node.list)
      if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, nearest)) ++count;
    return count;
  }
  update();
  return { points, faces, update, search, crossings, get closest() { return closest; } };
}
function triangles(positions, index, stride, scale, first, last, y = -Infinity) {
  const points = new Map(), faces = [];
  function point(v) {
    if (!points.has(v)) points.set(v, new THREE.Vector3().fromArray(positions, stride*v).multiplyScalar(scale));
    return points.get(v);
  }
  for (let i = first; i < last; i += 3) {
    const a = index[i], b = index[i+1], c = index[i+2];
    if (Math.max(positions[a*stride+1], positions[b*stride+1], positions[c*stride+1]) * scale < y) continue;
    faces.push(new THREE.Triangle(point(a), point(b), point(c)));
  }
  return surface(points, faces);
}
// The helmet and equipment move as rigid objects. In their own frame,
// individual triangle boxes are fixed. Pad them outwards for roundoff,
// preserve original face order on ties and leave deforming meshes alone.
function rigid(mesh) {
  for (const t of mesh.faces) for (const axis of ["x", "y", "z"]) {
    t[axis + "0"] = Math.min(t.a[axis], t.b[axis], t.c[axis]) - 1e-10;
    t[axis + "1"] = Math.max(t.a[axis], t.b[axis], t.c[axis]) + 1e-10;
  }
  return mesh;
}
// Headrest, wheel and loose cloth share the suit draw call. They must
// never count as a shoulder touch. The rim moves in its own frame.
const separated = new Set(["wheel", "headrest", "cloth"].map(name => D.BONES[name]));
function driverPart(take) {
  const ix = [];
  for (let i = 0; i < driver.index.length; i += 3) {
    const a = driver.index[i], b = driver.index[i + 1], c = driver.index[i + 2];
    if (take(driver.skinIndex[4 * a])) ix.push(a, b, c);
  }
  assert(ix.length);
  return triangles(driver.position, ix, 3, 1, 0, ix.length);
}
const occupant = driverPart(b => !separated.has(b)), wheel = driverPart(b => b === D.BONES.wheel);
const labels = Object.fromEntries(Object.entries(D.BONES).map(([label, id]) => [id, label]));
for (const [v, point] of occupant.points) {
  const i = 4 * v;
  let j = i;
  for (let k = i + 1; k < i + 4; ++k) if (driver.skinWeight[k] > driver.skinWeight[j]) j = k;
  point.joint = labels[driver.skinIndex[j]];
}

// Group the deformed triangles by limb. A doctor's glove brushing the
// uninjured boot or another knee must not count as a hold.
function sideMeshes(joints) {
  return ["L", "R"].map(side => {
    const labels = new Set(joints.map(name => name + side));
    const faces = occupant.faces.filter(f => labels.has(f.a.joint));
    assert(faces.length);
    return surface(null, faces);
  });
}
const arms = sideMeshes(["upper", "fore", "twist", "hand"]);
const boots = sideMeshes(["foot", "toe"]);
function sleeveOrBoot(s, p, h, injury) {
  if (h.fn?.anchor || !["under the arms", "out by himself", "over the side"].includes(s.shot.name)) return;
  if (s.shot.name === "over the side" && p.name0 === "doc") return boots[injury.leg - 1];
  return arms[s._i(p.name0 === "m1" ? 0 : 1)];
}

// Use the exterior triangles, including the thin, flattened halo. The
// simulator's contact boxes are wider in places than the drawn body.
async function carSurface() {
  const bytes = file("../worker/public/models/ar01_body.glb");
  const model = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
  const car = buildCar(0xed3b31, 1, true, true, { ar01Body: model });
  car.updateMatrixWorld(true);
  const faces = [];
  function add(mesh) {
    const g = mesh.geometry, pos = g.attributes.position;
    const vertices = new Array(pos.count);
    const part = mesh.userData.partName ?? mesh.name;
    const point = j => {
      const k = g.index ? g.index.getX(j) : j;
      return vertices[k] ??= new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(mesh.matrixWorld);
    };
    for (let j = 0; j < (g.index?.count ?? pos.count); j += 3) {
      const a = point(j), b = point(j + 1), c = point(j + 2);
      if (Math.max(a.y, b.y, c.y) < .18 || Math.max(a.z, b.z, c.z) < -.45 || Math.min(a.z, b.z, c.z) > 1.7) continue;
      const face = new THREE.Triangle(a, b, c);
      face.part = part || (Math.min(a.y, b.y, c.y) > .56 ? "halo" : "chassis");
      faces.push(face);
    }
  }
  for (const mesh of car.userData.bodyMeshes) add(mesh);
  // All assisted-exit car holds are on the halo. Test that rail alone so
  // a hand close to the tub cannot pass. GP 116 also lost a wheel.
  if (assisted) {
    const halo = faces.filter(face => face.part === "halo");
    assert(halo.length, "No halo on this car");
    return surface(null, halo);
  }
  // The player has four independent wheels. A paused-car capture of
  // this fixture places the front centres 16.075 mm above the body origin.
  const rest = car.userData.attachedWheels[0].position.y;
  for (const pivot of car.userData.attachedWheels.slice(0, 2)) {
    pivot.position.y = FRONT;
    pivot.updateMatrixWorld(true);
    const tyre = pivot.getObjectByName("AR-01 / carcass");
    assert(tyre);
    add(tyre);
  }
  return Object.assign(surface(null, faces), { rest });
}
const FRONT = .016075;
let exterior;
const faceNormal = new THREE.Vector3(), delta = new THREE.Vector3();
function tyreDepth(row) {
  const tri = exterior.closest;
  assert.equal(tri.part, "AR-01 / carcass", "Tread brace missed the front wheel");
  tri.getNormal(faceNormal);
  tri.closestPointToPoint(scratch, nearest);
  delta.set(nearest.x - .84 * Math.sign(nearest.x), nearest.y - FRONT, nearest.z - 1.30);
  if (faceNormal.dot(delta) < 0) faceNormal.negate();
  const depth = -delta.copy(scratch).sub(nearest).dot(faceNormal);
  row.depth = Math.max(row.depth ?? 0, depth);
}

const ambulance = modules.models.vehicleGeometry("ambulance", { skinned: true });
const doors = [7, 8].map(j => {
  const { position, skinIndex } = ambulance.attributes, ix = [];
  for (let i = 0; i < (ambulance.index?.count ?? position.count); i += 3) {
    const a = ambulance.index?.getX(i) ?? i;
    if (skinIndex.getX(a) === j) ix.push(a, ambulance.index?.getX(i + 1) ?? i + 1, ambulance.index?.getX(i + 2) ?? i + 2);
  }
  assert(ix.length);
  return triangles(position.array, ix, 3, 1, 0, ix.length);
});
ambulance.dispose();
const zero = new THREE.Vector3(), offset = new THREE.Vector3(), scale = new THREE.Vector3(), rotation = new THREE.Quaternion();
function updateDriver(body) {
  // Same rigid joint transforms as the visible suit, including bone scale.
  for (let i = 0; i < bind.length; ++i) {
    if (!bind[i]) continue;
    const m = skinDriver[i].compose(zero,
      rotation.fromArray(body.rot[i]), scale.fromArray(body.size[i]));
    offset.fromArray(bind[i]).applyMatrix4(m);
    m.setPosition(scratch.fromArray(body.pos[i]).sub(offset));
  }
  for (const [v, point] of occupant.points) {
    point.set(0, 0, 0);
    for (let i = 4*v; i < 4*v + 4; ++i) {
      const w = driver.skinWeight[i];
      if (!w) continue;
      scratch.fromArray(driver.position, v * 3).applyMatrix4(skinDriver[driver.skinIndex[i]]);
      point.addScaledVector(scratch, w);
    }
  }
  occupant.update();
}
const handles = ["EXTINGUISHER", "BAG"].map(name => {
  const part = kit.parts[24 + 2 * F.THING[name]];
  return triangles(kit.position, kit.index, 4, 1 / 4096, part.start, part.start + part.count, -0.045);
});

// Only count the two handholds on the cutter. Exclude the cylinder
// and jaws from glove checks even when they pass near the fingers.
function cutterSurface(keep) {
  const part = kit.parts[24 + 2 * F.THING.CUTTER], ids = [];
  for (let j = part.start; j < part.start + part.count; j += 3) {
    const a = kit.index[j], b = kit.index[j + 1], c = kit.index[j + 2];
    const mid = i => (kit.position[4*a+i] + kit.position[4*b+i] + kit.position[4*c+i]) / 12288;
    if (keep(mid(0), mid(1), mid(2))) ids.push(a, b, c);
  }
  assert(ids.length > 12);
  return triangles(kit.position, ids, 4, 1 / 4096, 0, ids.length);
}
const trigger = cutterSurface((x, y, z) => y > .09 && z < .02);
const ring = [1,-1].map(sign => cutterSurface((x, y, z) => sign*x > .084 && z > .12 && z < .19));
// Test the upper and lower edges separately. The pivot can touch the
// bar even with both blades well clear of it.
const jaws = [cutterSurface((x, y, z) => z > .31 && y > .005),
  cutterSurface((x, y, z) => z > .31 && y < -.030)];
const jawFrame = new THREE.Matrix4();
function jawCheck(s, row) {
  jawFrame.copy(propInverse).invert();
  for (const jaw of jaws) {
    let best = Infinity;
    for (const pt of jaw.points.values()) {
      scratch.copy(pt).applyMatrix4(jawFrame).toArray(point);
      best = Math.min(best, distance(s, "panel", best));
    }
    const [x, y, z, yaw] = s.piece, c = Math.cos(yaw), t = Math.sin(yaw);
    for (const pt of panel.points.values()) {
      s.world(x + c*pt.x + t*pt.z, y + pt.y, z - t*pt.x + c*pt.z, point);
      scratch.fromArray(point).applyMatrix4(propInverse);
      best = Math.sqrt(jaw.search(scratch, best * best));
    }
    row.jaw = Math.max(row.jaw || 0, round(best));
  }
  row.atBar = (row.atBar || 0) + 1;
}

const propInverse = new THREE.Matrix4();
const point = [0,0,0], local = [0,0,0];

// Select the silver bed rails, black end grips and short board handles
// from the same generated triangles as the visible kit.
function kitSurface(geometry, part, keep) {
  const { position, skinIndex, color } = geometry.attributes;
  const faces = [], indices = geometry.index.array;
  const matches = v => skinIndex.getX(v) === PARTS.indexOf(part) &&
    keep(position.getX(v), position.getY(v), position.getZ(v), color.getW(v));
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i+1], c = indices[i+2];
    if (part === "BED" && (position.getX(a) * position.getX(b) < 0 ||
      position.getX(a) * position.getX(c) < 0)) continue; // exclude the crossbars
    if (matches(a) && matches(b) && matches(c)) faces.push(a, b, c);
  }
  assert(faces.length, "No surface found for " + part);
  return rigid(triangles(position.array, faces, 3, 1, 0, faces.length));
}
const equipment = new MedicalKit({ THREE });
// Skin every glove vertex in the moving helmet frame, including the thumb.
// The unsigned closest distance catches separation. For an additional depth
// estimate, treat the side facing the centre as inside. At the liner and
// spoiler this sign is approximate. Keep the independent outer-ray test.
const helmet = checkHelmet ? helmetMesh() : null;
const headwear = helmet && rigid(triangles(helmet.positions, helmet.indices, 3, 1, 0, helmet.indices.length));
function onShell(scene, row, side) {
  const hat = scene.m.frames[D.AT.HELMET], center = helmet.center;
  // A curled hand can skim the shell with the back of every finger.
  // Follow the palm normal used in helmet-contact on the circuit cast too.
  const b = 12 * (9 + 13 * side);
  for (let j = 0; j < 3; j++) point[j] = frame[b + 9 + j] - .055 * frame[b + 3 + j];
  hat.into(local, point);
  const x = local[0], y = local[1], z = local[2];
  for (let j = 0; j < 3; j++) point[j] += (side ? .019 : -.019) * frame[b + j];
  hat.into(local, point);
  const dx = center[0] - x, dy = center[1] - y, dz = center[2] - z;
  const nx = local[0] - x, ny = local[1] - y, nz = local[2] - z;
  const inward = (dx * nx + dy * ny + dz * nz) / (Math.hypot(nx, ny, nz) * Math.hypot(dx, dy, dz));
  row.facing = Math.min(row.facing ?? 1, inward);
  const step = Math.round(scene.t * 48);
  const first = row.support && step >= 116 && step <= 139;
  const holding = row.cupped && (step >= 144 && step <= 171 || row.support && step >= 188 && step <= 249);
  const touching = first || holding ? new Set() : null;
  let gap = Infinity, palm = Infinity;
  for (const { q, joint } of glove(row.body, side)) {
    vertex(q, point);
    hat.into(local, point);
    const distance = Math.sqrt(headwear.search(scratch.fromArray(local), Infinity));
    if (touching && distance <= .005 && row.fingerIds.has(q)) touching.add(row.fingerIds.get(q));
    if (holding && !joint && palmPad(q, side)) palm = Math.min(palm, distance);
    gap = Math.min(gap, distance);
    headwear.closest.closestPointToPoint(scratch, nearest);
    const outward = (scratch.x - nearest.x) * (scratch.x - center[0]) +
      (scratch.y - nearest.y) * (scratch.y - center[1]) + (scratch.z - nearest.z) * (scratch.z - center[2]);
    if (outward < 0) row.depth = Math.max(row.depth, distance);
  }
  if (first) row.support.push([step, touching.size]);
  if (holding) row.cupped.push([step, touching.size, round(palm)]);
  row.n++;
  row.minimum = Math.min(row.minimum, gap);
  row.peak = Math.max(row.peak, gap);
  row.sum += gap;
}

const rails = kitSurface(equipment.geometry, "BED", (x, y) => Math.abs(x) > .263 && Math.abs(y + .055) < .022);
const grips = kitSurface(equipment.geometry, "BOARD", (x, y, z, roughness) =>
  Math.abs(x) > .18 && z < -.10 && roughness === .75);
const panel = kitSurface(equipment.geometry, "PIECE", () => true);
equipment.dispose();

const gripAt = [0,0,0];
// A small nearest distance can also mean a bar is passing through the
// back of the glove. On the long section of each grip, find the axis
// from the vertices on either end of the two rings. The bar must sit
// in front of the palm plane, on the same side as the curled fingers.
const barCentres = [];
for (const side of [-1, 1]) for (const y of [-.34, -.12, .10]) {
  const group = new Set();
  for (const { a, b, c } of grips.faces) {
    const lo = Math.min(a.y, b.y, c.y), hi = Math.max(a.y, b.y, c.y);
    if (Math.sign(a.x) === side && lo < y - .05 && hi > y + .05) group.add(a).add(b).add(c);
  }
  assert.equal(group.size, 16);
  const at = new THREE.Vector3();
  for (const p of group) at.add(p);
  barCentres.push(at.multiplyScalar(1 / group.size));
}
const centre = [0, 0, 0];
function gripSide(s, row, k) {
  const c = (9 + 13 * k) * 12;
  let best = Infinity, handle;
  for (const bar of barCentres) {
    const d = (bar.y - gripAt[1]) ** 2 + (bar.x - gripAt[0]) ** 2;
    if (d < best) { handle = bar; best = d; }
  }
  s.m.frames[D.AT.CHEST].out(centre, handle.toArray(local));
  const dx = centre[0] - frame[c + 9], dy = centre[1] - frame[c + 10], dz = centre[2] - frame[c + 11];
  const scale = Math.hypot(frame[c], frame[c + 1], frame[c + 2]);
  const inward = (k ? 1 : -1) * (frame[c] * dx + frame[c + 1] * dy + frame[c + 2] * dz) / scale;
  row.inward = Math.min(row.inward ?? Infinity, round(inward));
}

// In the rest mesh, the palm lies on the negative side of the wrist.
// Exclude both the back of the hand and the cuff from the support pad.
function gloveSide(q, k, pad) {
  const j = (9 + 13 * k) * 12, x = kit.position[q] / 4096, y = kit.position[q + 1] / 4096, z = kit.position[q + 2] / 4096;
  const across = (k ? -1 : 1) * (rest[j + 9] + rest[j] * x + rest[j + 3] * y + rest[j + 6] * z);
  const along = -(rest[j + 10] + rest[j + 1] * x + rest[j + 4] * y + rest[j + 7] * z);
  return pad ? across <= -.003 && along >= .012 && along <= .088 :
               across > .010 && along > .005 && along < .080;
}
function dorsal(q, k) { return gloveSide(q, k, false); }
function palmPad(q, k) { return gloveSide(q, k, true); }

function target(s, p, h, i) {
  const shot = s.shot.name, anchor = h.fn?.anchor;
  if (!h.on || h.t < 1 || h.shape === "OPEN") return;
  if (shot === "loaded" && (p.name0 === "f1" && i === 0 || p.name0 === "m4" && i === 1)) return "door";
  if (s.bed.on && h.shape === "GRIP" && (p.inner === i || shot === "loaded")) return "rail";
  if (s.shot.board && anchor === D.AT.CHEST && h.shape === "GRIP") {
    s.m.frames[D.AT.CHEST].into(gripAt, s.world(...h.at));
    if (Math.abs(gripAt[0]) > .23) return "board";
  }
  if (anchor === D.AT.CAR) return "car";
  if ([D.AT.CHEST, D.AT.KNEE_L, D.AT.KNEE_R, D.AT.PELVIS].includes(anchor)) return "suit";
  if (shot === "onto the stretcher" && h.shape === "SUPPORT") return "suit";
  if (["under the arms", "out by himself", "over the side", "away"].includes(shot) && ["m1", "m2", "doc"].includes(p.name0)) return "suit";
  if (shot === "cut free" && (p.name0 === "m1" || p.name0 === "m2") && s.pieceOn) return "panel";
  if ((shot === "do not move" || shot === "the doctor") && p.name0 === "m1" && s.m.props.wheel.on) return "rim";
}

// Rigid surfaces are stored in the local frame of each prop or vehicle.
function distance(s, type, best, propMesh) {
  if (type === "car") {
    s.m.frames[D.AT.CAR].into(local, point);
    return Math.sqrt(exterior.search(scratch.fromArray(local), best * best));
  }
  let mesh;
  if (type === "board" || type === "rail") {
    s.m.frames[type === "rail" ? D.AT.OTHER : D.AT.CHEST].into(local, point);
    scratch.fromArray(local);
    mesh = type === "rail" ? rails : grips;
  } else if (type === "rim") {
    s.m.frames[D.AT.WHEEL].into(local, point);
    scratch.fromArray(local);
    mesh = wheel;
  } else if (type === "panel") {
    s.local(point, local);
    const [x, y, z, yaw] = s.piece, c = Math.cos(yaw), t = Math.sin(yaw);
    scratch.set((local[0]-x)*c - (local[2]-z)*t, local[1]-y, (local[2]-z)*c + (local[0]-x)*t);
    mesh = panel;
  } else if (type === "suit") {
    scratch.fromArray(point);
    mesh = propMesh ?? occupant;
  } else {
    scratch.fromArray(point).applyMatrix4(propInverse);
    mesh = propMesh;
  }
  return Math.sqrt(mesh.search(scratch, best * best));
}

const round = n => +n.toFixed(5);
// Finding one vertex on the strap is insufficient when the rest of the
// glove is inside the chest. For the two shoulder bearers in the close-up,
// test the posed glove against the skinned suit, including the harness.
// At mesh seams require both the face normal and three independent rays
// to agree before calling an interior point.
const suitRay = new THREE.Ray(), suitNormal = new THREE.Vector3();
const through = [[1, .05, -.13], [-.02, 1, .08], [.033, -.15, 1]].map(v => new THREE.Vector3(...v).normalize());
function suitContact(row, t) {
  const f = occupant.closest;
  f.closestPointToPoint(scratch, nearest);
  const depth = nearest.sub(scratch).dot(f.getNormal(suitNormal));
  if (depth <= row.inside) return;
  suitRay.origin.copy(scratch);
  for (const dir of through) {
    suitRay.direction.copy(dir);
    if (occupant.crossings(suitRay) % 2 === 0) return;
  }
  row.inside = depth;
  row.insideAt = round(t);
}

// A hand hanging over the cockpit can look as though it is braced.
// Check the actual finger vertices against the rounded lip, and keep
// sampling for the first half-second of the release over the hoop.
function cockpitLip(s, row, body, side) {
  let contact = Infinity;
  // Track the fingertip in the car frame. The glove should advance
  // along the lip as the bearer shifts forward.
  const car = s.m.frames[D.AT.CAR], holding = s.t < 4.48;
  const j = 12 * (11 + side * 13);
  for (let k = 0; k < 3; k++) point[k] = frame[j+9+k] - .038 * frame[j+3+k];
  car.into(local, point);
  if (s.t >= 2.05 && s.t <= 3.58) {
    row.start ??= local[2];
    row.slide = local[2] - row.start;
  }
  if (row.tip && s.t > row.time)
    row.speed = Math.max(row.speed, Math.hypot(...local.map((x, k) => x - row.tip[k])) / (s.t - row.time));
  row.time = s.t;
  row.tip = Array.from(local);
  for (const { q, joint } of glove(body, side)) {
    vertex(q, point);
    car.into(local, point);
    const gap = Math.sqrt(exterior.search(scratch.fromArray(local), Infinity));
    const face = exterior.closest;
    if (holding && (joint === 1 || joint === 2) && face.part === "chassis") contact = Math.min(contact, gap);
    // A nearest triangle is only a local sign test at the lip.
    if (gap > .05) continue;
    const inside = face.closestPointToPoint(scratch, nearest).sub(scratch).dot(face.getNormal(suitNormal));
    row.depth = Math.max(row.depth, inside);
  }
  if (holding) {
    row.n++;
    row.peak = Math.max(row.peak, contact);
  }
}

// The loose sleeve can pass through the hollow cockpit edge even when
// the forearm capsule clears it. Follow its skinned vertices too.
function checkSleeve(s, row, side) {
  const vertices = row.sleeve ??= only(kit, 3 * row.body).filter(v => {
    const joint = armJoint(v, side);
    return joint >= -3 && joint <= -1;
  });
  assert(vertices.length, "Missing sleeve geometry");
  let clearance = row.clearance ?? Infinity;
  for (const v of vertices) {
    vertex(4 * v, point);
    clearance = Math.min(clearance, distance(s, "car", clearance));
  }
  assert(Number.isFinite(clearance), "Missing sleeve distance");
  row.clearance = clearance;
}

// Include the open-hand transfer. A measured shoulder grip and a
// measured board grip can still have a path through the visor or arm.
function checkRelease(s, row, side, rear, far) {
  const r = row.release ??= {
    body: row.body, depth: 0, n: 0, minimum: Infinity, peak: 0, sum: 0,
    lip: 0, rests: 0, inside: 0,
  };
  if (rear) onShell(s, r, side);
  const start = rear ? (far ? 2.48 : 2.31) : 3.41;
  const resting = s.t >= start && s.t <= (rear ? start + .19 : 4.68);
  if (!rear && !resting) return;
  let gap = Infinity;
  for (const { q } of glove(row.body, side)) {
    vertex(q, point);
    if (rear && distance(s, "suit", Infinity) > r.inside) suitContact(r, s.t);
    if (!resting) continue;
    const d = distance(s, "car", gap);
    if (d >= gap || exterior.closest.part !== "chassis") continue;
    exterior.closest.closestPointToPoint(scratch, nearest);
    // Exclude the hoop, intake and body below the cockpit edge.
    if (Math.abs(nearest.x) > .25 && nearest.y > .4 && nearest.y < .55 && Math.abs(nearest.z) < .22)
      gap = d;
  }
  if (resting) {
    r.lip = Math.max(r.lip, gap);
    r.rests++;
  }
}

function record(row, s, type, k, propMesh) {
  let palm = Infinity, fingers = Infinity, tips = Infinity, surface;
  if (type === "board") gripSide(s, row, k);
  for (const { q, joint } of glove(row.body, k)) {
    vertex(q, point);
    const back = type === "board" && !joint && dorsal(q, k);
    let d;
    if (type === "SCREEN") {
      // Locate the working hand on its own upright in the rendered prop
      // frame. A glove meeting the cloth alone does not count as a grip.
      scratch.fromArray(point).applyMatrix4(propInverse);
      const x = (k ? -1 : 1) * scratch.x;
      d = Math.hypot(x - SCREEN.span, scratch.z + SCREEN.inset,
        Math.max(0, SCREEN.low - scratch.y, scratch.y - SCREEN.high)) - SCREEN.radius;
      row.clearance = Math.min(row.clearance ?? Infinity, round(-scratch.z));
    } else d = distance(s, type, row.tread || back || row.inside !== undefined ? Infinity : joint ? fingers : palm, propMesh);
    if (row.inside !== undefined && d > row.inside) suitContact(row, s.t);
    if (back) row.dorsal = Math.min(row.dorsal ?? Infinity, round(d));
    if (row.tread) {
      // A planted palm should work at both simulated and static hub
      // heights. Require the same contact patch at both positions.
      tyreDepth(row);
      scratch.y += FRONT - exterior.rest;
      d = Math.max(d, Math.sqrt(exterior.search(scratch, Infinity)));
      tyreDepth(row);
      if (joint === 2) tips = Math.min(tips, d);
    }
    if (type === "door") {
      // Distance alone could be small at the entry and exit of a
      // glove through a thin leaf. Check penetration between its skins.
      const x = (k ? -1 : 1) * scratch.x;
      const deep = Math.min(x - .008, .834 - x, scratch.z + 2.964, -2.908 - scratch.z);
      row.depth = Math.max(row.depth ?? 0, deep);
    }
    if (d < Math.min(palm, fingers)) {
      if (type === "car") surface = exterior.closest.part;
      if (type === "suit") surface = (propMesh ?? occupant).closest.a.joint;
    }
    if (joint) fingers = Math.min(fingers, d);
    else palm = Math.min(palm, d);
  }
  assert(Number.isFinite(palm) && Number.isFinite(fingers), type + " missing glove surface");
  const gap = Math.min(palm, fingers);
  row.n++;
  row.sum += Math.max(0, gap);
  if (gap <= .005) row.within5++;
  if (gap <= .020) row.within20++;
  if (row.tread) row.tipGap = Math.max(row.tipGap || 0, round(tips));
  if (palm <= .020) row.palmWithin20++;
  if (fingers <= .020) row.fingersWithin20++;
  if (surface) {
    const near = row.near ??= {};
    near[surface] = (near[surface] ?? 0) + 1;
  }
  if (gap < row.minimum) row.minimum = gap;
  if (gap > row.peak) {
    row.peak = gap;
    row.time = round(s.t);
    row.palm = round(palm);
    row.fingers = round(fingers);
    if (surface) row.piece = surface;
  }
}

// Each bearer braces against the hoop until the driver is high enough
// to take the weight. Keep the full contact durations, including through
// the hand change between shoulder and elbow.
function underArms(hold, far = true) {
  for (const [who, hand, seconds] of [
    ["m1", 0, 2.9], ["doc", 0, 4.4], ["doc", 1, 4.4],
  ]) hold(["under the arms", who, hand, "car"].join("/"), seconds, .020);
  for (const [who, hand, seconds] of [
    ["m1", 0, 3], ["m1", 1, 6.5], ["doc", 0, 1.8],
  ]) hold(["under the arms", who, hand, "suit"].join("/"), seconds, .020);
  if (far) {
    hold("under the arms/m2/0/car", 3.3, .020);
    hold("under the arms/m2/1/car", 3.2, .020);
    hold("under the arms/m2/0/suit", 1, .020);
    hold("under the arms/m2/1/suit", .34, .020);
  }
}

function overSide(hold, folded = false) {
  hold("over the side/m1/0/suit", 6.8, .020);
  hold("over the side/m1/1/suit", 4.3, .020);
  // When the far wrist is folded against the suit, this helper has to
  // wait for the torso to clear the hoop. The elbow is held from 1.87
  // to 4.54 s, the wrist from 1.71 s until the switch to the shoulder.
  hold("over the side/m2/0/suit", folded ? 2.66 : 3.3, .020);
  hold("over the side/m2/1/suit", folded ? 5.39 : 6.0, .020);
}

// The shoulder hand starts below the halo and comes back over the top.
// Interpolate the palm path at rail height to catch a jump through the
// bar even at 30 Hz. In this part of the hoop the outer edge is at 345 mm.
function crossing(s, k, pass) {
  const c = 12 * (9 + 13*k);
  for (let j = 0; j < 3; ++j) point[j] = frame[c + 9 + j] - .055 * frame[c + 3 + j];
  s.m.frames[D.AT.CAR].into(local, point);
  const x = Math.abs(local[0]), y = local[1];
  if (pass.y < .733 && y >= .733) {
    const t = (.733 - pass.y) / (y - pass.y);
    const breadth = pass.x + (x - pass.x) * t;
    pass.breadth = Math.min(pass.breadth ?? Infinity, round(breadth));
  }
  pass.x = x;
  pass.y = y;
}

// The visible sleeve can rotate rapidly even when the wrist hardly
// moves. Compare the rendered upper arm and forearm axes in world
// space. Normalising each column removes the actor's uniform scale.
function armMotion(fps) {
  const previous = new Map(), bones = [6, 8, 19, 21];
  const peak = { samples: 0, upper: 0, forearm: 0, elbow: 0 };
  function sample(p, a, tick, t) {
    let last = previous.get(a);
    if (!last) {
      last = { frame: new Float64Array(48) };
      previous.set(a, last);
    }
    // Skip the first frame after a cut or a return to view.
    const step = last.tick + 1 === tick && last.who === p.name0 && t > last.t;
    for (let i = 0; i < bones.length; i++) {
      const c = 12 * bones[i], base = 12 * i;
      let dot = 0;
      for (let j = 0; j < 9; j += 3) {
        const k = c + j, length = Math.hypot(frame[k], frame[k + 1], frame[k + 2]);
        assert(length > 0 && Number.isFinite(length), "Invalid arm basis");
        for (let d = j; d < j + 3; d++) {
          const v = frame[c + d] / length;
          dot += last.frame[base + d] * v;
          last.frame[base + d] = v;
        }
      }
      if (step) {
        const speed = fps * Math.acos(Math.max(-1, Math.min(1, (dot - 1) / 2)));
        const key = i % 2 ? "forearm" : "upper";
        if (speed > peak[key]) {
          peak[key] = speed;
          peak[key + "At"] = [p.name0, i < 2 ? "L" : "R", round(t)];
        }
        if (i % 2) {
          peak.samples++;
          peak.elbow = Math.max(peak.elbow, fps * Math.hypot(
            frame[c + 9] - last.frame[base + 9], frame[c + 10] - last.frame[base + 10],
            frame[c + 11] - last.frame[base + 11]));
        }
      }
      for (let d = 9; d < 12; d++) last.frame[base + d] = frame[c + d];
    }
    last.who = p.name0;
    last.tick = tick;
    last.t = t;
  }
  return { sample, peak };
}

// Cache only the read-only circuit geometry, as in crew_clip. Each pose
// still starts with a new crowd, director, cars and seed.
const circuits = new Map();
function run([name, n, hurt, orientation, seed, fps = 60, stage]) {
  if (!circuits.has(name)) {
    const track = modules.parseTrack(Uint8Array.from(file("../assets/tracks/" + name + "/track.bin")).buffer);
    circuits.set(name, { track, layout: modules.buildWorldLayout(track) });
  }
  const { track, layout } = circuits.get(name);
  const rig = makeRig(modules, { track, layout, seed });
  // The interactive build derives cast proportions from the active circuit.
  // Retain the earlier unseeded cast as an independent control.
  if (circuitCast)
    rig.cl.casualties.trackId = seedOf(fnv1a64(track.bytes).toString(16).padStart(16, "0"));
  rig.cl.figures.load = () => false; // The mesh is read directly above.
  const kind = { ...crashKind(n*2), pose: orientation, level: 2, hurt: HURT[hurt],
    fire: false, worldFire: false, two: false, player: true, fps };
  const lip = banks && closeUp(name, n, fps) ? {} : undefined;
  const rows = {}, pass = stage === "under the arms" ? {} : null;
  const tips = checkHelmet ? [{}, {}] : null;
  const motion = assisted ? armMotion(fps) : null;
  let tick = 0, folded, unsupported;
  const report = measure(rig, n, { kind, seconds: pulse ? 29 : banks || assisted ? 45 : 69, every: 1 / fps, each() {
    const s = rig.rd.medical;
    if (!s?.live || !s.m || !s.shot) return;
    if (checkHelmet && s.shot.name !== (pulse ? "the pulse" : "the lift")) return;
    if (stage && s.shot.name !== stage) return;
    let supporting = false;
    if (stage === "over the side") folded = kind.hurt.arm === (s.at.side > 0 ? 2 : 1);
    // The ambulance can be behind the original crash camera. Keep the
    // group in view so the crowd actually evaluates all the fingers.
    if (s.shot.name === "loaded") {
      rig.cc.camPos.set(...s.world(0, 12, -5));
      rig.cc.camFwd.set(0, -1, 0);
    }
    // A one-frame jump during the wheel hand-off disappears at the
    // usual sampling stride. Record the moving wheel and doors every frame.
    const sample = tick++ % stride === 0;
    const wheelShot = (s.shot.name === "do not move" || s.shot.name === "the doctor") && s.m.props.wheel.on;
    // Catch the trailing boot between its lift and the doctor's release,
    // including the few frames after the second palm takes the weight.
    const exitShot = s.shot.name === "over the side";
    // During the transfer one palm changes between two parts of the
    // suit. Sampling every eighth frame counted just 384 of 393 held
    // frames on Club 124, below the 390 required. Time both arms in full.
    const supportShot = s.shot.name === "under the arms";
    if (!sample && !wheelShot && !exitShot && !supportShot && s.shot.name !== "loaded") return;
    let updated = false;
    for (const p of s.people) {
      const a = p.actor;
      if (pass && p.used && p.shown && p.name0 === "m2") pass.far = true;
      if (!p.used || !p.shown || !a?.active || !a.posed || !a.inView || a.zeroed) continue;
      let ready = false;
      if (motion) {
        skin(a);
        ready = true;
        motion.sample(p, a, tick, s.t);
      }
      for (let i = 0; i < 2; i++) {
        const k = s.at.side < 0 ? 1-i : i, h = p.hands[i];
        if (pass && p.name0 === "m1" && i === 1 && h.shape === "OPEN") crossing(s, k, pass);
        if (sample && banks && closeUp(name, n, fps) && s.t >= 1.8 && (p.name0 === "m4" || p.name0 === "f1")) {
          const far = p.name0 === "m4", rear = i === (far ? 0 : 1);
          if (rear ? s.t <= 3.8 : far && s.t <= 4.68) {
            if (!ready) { skin(a); ready = true; }
            if (!updated) { updateDriver(s.m.body); updated = true; }
            const hold = rows["the lift/" + p.name0 + "/" + i + "/suit"];
            if (hold) checkRelease(s, hold, k, rear, far);
          }
        }
        if (lip && sample && s.t <= 4.98 && (p.name0 === "m1" && i === 1 || p.name0 === "m2" && i === 0)) {
          if (!ready) { skin(a); ready = true; }
          const row = lip[p.name0] ??= { n: 0, peak: 0, depth: 0, speed: 0 };
          cockpitLip(s, row, F.crewLook(p.role, a.seed, a.look).body, k);
        }
        if (headwear && sample && p.name0 === "aid" && s.helmetCenter(h)) {
          if (!ready) { skin(a); ready = true; }
          const id = [s.shot.name, p.name0, i, "shell"].join("/");
          const row = rows[id] ??= { stride, body: F.crewLook(p.role, a.seed, a.look).body,
            n: 0, sum: 0, minimum: Infinity, peak: 0, depth: 0 };
          // Use the same fingertip as helmet-contact, on consecutive
          // frames of this hold. A fast hand can cross the helmet and
          // finish each frame close to its surface.
          const c = (11 + 13 * k) * 12;
          const x = frame[c + 9] - .038 * frame[c + 3];
          const y = frame[c + 10] - .038 * frame[c + 4];
          const z = frame[c + 11] - .038 * frame[c + 5];
          const last = tips[i];
          if (last.tick + 1 === tick && last.t < s.t) {
            const speed = fps * Math.hypot(x - last.x, y - last.y, z - last.z);
            assert(Number.isFinite(speed), "Invalid fingertip");
            if (speed > (row.speed ?? 0)) {
              row.speed = speed;
              row.fastest = round(s.t);
            }
          }
          last.tick = tick;
          last.t = s.t;
          last.x = x; last.y = y; last.z = z;
          if (closeUp(name, n, fps) && !row.fingerIds) {
            row.fingerIds = fingerIds(row.body, k);
            if (i === 1) row.support = [];
            row.cupped = [];
          }
          onShell(s, row, k);
          continue;
        }
        if (pulse) continue;
        const prop = s.crowd._props[p.holds === "CUTTER" || p.holds === "SCREEN" || k ? a.propR : a.propL];
        let type, propMesh;
        if (prop?.active && (p.holds === "CUTTER" || p.holds === "SCREEN" || handles[F.THING[p.holds]])) {
          type = p.holds;
          propMesh = type === "CUTTER" ? (i ? ring[k] : trigger) : handles[F.THING[type]];
          propInverse.fromArray(s.crowd._propArr[prop.kind], 16*prop.idx).invert();
        } else type = target(s, p, h, i);
        const moving = type === "rim" || type === "door" || (exitShot && p.name0 === "doc") ||
          (supportShot && type === "suit");
        if (!type || !sample && !moving) continue;
        if (banks && type !== "board" && type !== "suit") continue;
        if (!ready) { skin(a); ready = true; }
        if (type === "suit") {
          if (!updated) { updateDriver(s.m.body); updated = true; }
          propMesh = sleeveOrBoot(s, p, h, kind.hurt);
          propMesh?.update();
        }
        const id = [s.shot.name, p.name0, i, type].join("/");
        const row = rows[id] ??= { stride: moving ? 1 : stride, body: F.crewLook(p.role, a.seed, a.look).body,
          n: 0, within5: 0,
          within20: 0, palmWithin20: 0, fingersWithin20: 0, sum: 0, peak: -Infinity, minimum: Infinity };
        if (type === "car") {
          if (assisted) assert(!(s.bodies.flags & 0x1f0) && h.shape !== "TREAD", "Expected a cockpit hold");
          else assert(!(s.bodies.flags & 0xdf0), "The fixture needs intact bodywork and front wheels");
          if (h.shape === "TREAD") row.tread = true;
        }
        if (type === "door") {
          const door = p.name0 === "f1" ? 0 : 1;
          propMesh = doors[door];
          propInverse.copy(s.van.bones[7 + door].matrixWorld).invert();
        }
        if (type === "CUTTER" && !i && s.shot.name === "cut free" && s.t >= .5 && s.t <= 3.3) jawCheck(s, row);
        if (type === "suit" && banks && closeUp(name, n, fps) && (p.name0 === "m4" || p.name0 === "f1")) {
          row.inside ??= 0;
          if (p.name0 === "m4" && i === 1) checkSleeve(s, row, k);
        }
        record(row, s, type, k, propMesh);
        if (type === "suit" && p.name0 === "m1") supporting = true;
      }
    }
    if (stage === "over the side" && !supporting) unsupported ??= round(s.t);
  } });
  for (const r of Object.values(rows)) {
    if (r.release) {
      const { depth, n, lip, rests, inside, insideAt } = r.release;
      r.release = { depth, n, lip, rests, inside, insideAt };
    }
    r.mean = round(r.sum / r.n);
    r.peak = round(r.peak);
    r.minimum = round(r.minimum);
    if (r.depth !== undefined) r.depth = round(r.depth);
    delete r.sum;
    delete r.fingerIds;
    delete r.sleeve;
  }
  return { name, n, hurt, fps, stride, stage, trackId: rig.cl.casualties.trackId, crossing: pass?.breadth, far: pass?.far, folded, unsupported,
    motion: motion?.peak, lip, rows, faults: report.faults };
}

// The downhill pair share very little room between their boots. A
// rolled tub or a different step interval changes which arm clears the
// rail first. Replay each approach before measuring the settled hold.
// Match the accident numbers, cast, tilt and cadence of medic_clip.
// GP 128 mirrors the supporting hand. Club 137 starts on its side.
const fixtures = (pulse ? [
  ["gp", 124, "unconscious", "on wheels", 5, 30],
  ["gp", 128, "unconscious", "nose up", 5, 30],
  ["gp", 131, "dead", "nose up", 5, 60],
  ["club", 137, "unconscious", "on its side", 6, 60],
  ["club", 134, "dead", "on wheels", 6, 30],
] : assisted ? [
  ["gp", 107, "arm", "nose up", 5, "under the arms"],
  ["gp", 108, "arm2", "against a rail", 5, "under the arms"],
  ["gp", 110, "arm2", "nose up", 5, "under the arms"],
  // A boot planted higher on the bank raises the shoulders after
  // the initial reach. Both rail hands must remain on the hoop.
  ["gp", 111, "leg", "against a rail", 5, "under the arms"],
  ["gp", 114, "arm2", "upside down", 5, "under the arms"],
  ["gp", 115, "leg", "on its side", 5, "under the arms"],
  ["gp", 116, "leg1", "nose up", 5, "under the arms"],
  ["gp", 117, "leg", "upside down", 5, "under the arms"],
  ["gp", 123, "dizzy", "upside down", 5, "under the arms"],
  ["club", 109, "arm", "on wheels", 6, "under the arms"],
  ["club", 118, "arm", "upside down", 6, "under the arms"],
  ["gp", 108, "arm2", "against a rail", 5, "over the side"],
  ["gp", 111, "leg", "against a rail", 5, "over the side"],
  ["gp", 111, "arm", "upside down", 5, "over the side"],
  ["gp", 121, "dizzy", "on its side", 5, "over the side"],
  ["club", 116, "arm", "on its side", 6, "over the side"],
  ["club", 117, "arm2", "nose up", 6, "over the side"],
  ["club", 119, "arm2", "on its side", 6, "over the side"],
  ["club", 124, "leg", "upside down", 6, "over the side"],
].flatMap(([name, n, hurt, pose, seed, stage]) =>
  [30, 48, 60].map(fps => [name, n, hurt, pose, seed, fps, stage])
) : banks ? [
  ["club", 112, "trapped", "on wheels", 6],
  ["club", 136, "trapped", "upside down", 6],
  ["gp", 100, "back", "on wheels", 5],
  ["gp", 121, "trapped", "on wheels", 5],
  // The far side slopes down toward a barrier or a rolled cockpit.
  ["gp", 123, "trapped", "against a rail", 5],
  ["club", 127, "back", "against a rail", 6],
  ["gp", 126, "back", "upside down", 5],
  ["club", 132, "trapped", "nose up", 6],
  ["club", 130, "trapped", "against a rail", 6],
].flatMap(story => {
  // In opposite camber the two elbows clear the hoop at different
  // times. Test intermediate steps as well as slow and fast playback.
  const hz = story[3] === "against a rail" ? [24, 30, 36, 45, 48, 55, 60, 72, 90, 120] : [24, 30, 48, 60];
  // At 25 Hz a knee passing the upper handle finds a different
  // gap than at 24 or 30 Hz. Retain both adjacent rates.
  if (story[0] === "club" && story[1] === 136) hz.splice(1, 0, 25);
  return hz.map(fps => [...story, fps]);
}).concat(
  [24, 45, 72].map(fps => ["gp", 132, "trapped", "on wheels", 5, fps])
) : [
  ["gp", 115, "trapped", "against a rail", 5],
  ["club", 109, "back", "on wheels", 6],
  ["club", 115, "trapped", "against a rail", 5],
  ["gp", 111, "leg", "against a rail", 5],
  ["club", 124, "leg", "upside down", 6],
]);

// A pose is a fresh rig. Never split its timeline, including the approach,
// and never share its actor, skinning, or fault state with another thread.
// Start long cases first, restoring fixture order before checking the report.
const order = fixtures.map((_, i) => i);
if (workers > 1) order.sort((a, b) => (fixtures[b][5] ?? 60) - (fixtures[a][5] ?? 60));
const child = workerData?.gripIndex;
const index = child ?? new Int32Array(new SharedArrayBuffer(4));
async function batch() {
  const rows = [];
  for (;;) {
    const id = order[Atomics.add(index, 0, 1)];
    if (id === undefined) return rows;
    const args = fixtures[id];
    // The bank sweep needs the car triangles only in the close-up.
    if (!exterior && !pulse && (!banks || closeUp(args[0], args[1], args[5]))) exterior = await carSurface();
    rows.push([id, run(args)]);
  }
}
async function collect() {
  if (child) {
    parentPort.postMessage(await batch());
    return [];
  }
  const pool = [];
  try {
    const pending = [];
    for (let i = 1; i < Math.min(workers, fixtures.length); i++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: { gripIndex: index }, argv: process.argv.slice(2) });
      pool.push(worker);
      pending.push(new Promise((resolve, reject) => {
        let result;
        worker.once("message", rows => { result = rows; });
        worker.once("error", reject);
        worker.once("exit", code => {
          if (code || !result) reject(new Error("Grip worker exited without a report, code " + code));
          else resolve(result);
        });
      }));
    }
    const rows = (await Promise.all([...pending, batch()])).flat().sort(([a], [b]) => a - b);
    assert.deepEqual(rows.map(([id]) => id), fixtures.map((_, i) => i), "Missing or duplicate grip trials");
    return rows.map(([, trial]) => trial);
  } catch (error) {
    await Promise.all(pool.map(worker => worker.terminate()));
    throw error;
  }
}
const trials = await collect();
if (!child) writeFileSync(out, JSON.stringify(trials, null, 2) + "\n", { flag: "wx" });

const errors = [];
for (const { name, n, hurt, fps, rows, faults, stage, crossing, far, folded, unsupported, motion, lip } of trials) {
  const entries = Object.entries(rows);
  const label = name + " " + n + "@" + fps + (assisted ? " " + hurt : "");
  const check = (where, ok) => { if (!ok) errors.push(label + " " + where); };
  const hold = (id, seconds, limit) => {
    const r = rows[id];
    check(id + " missing or short", r && r.n * r.stride >= fps * seconds);
    check(id + " lost contact", r && r.peak <= limit);
  };
  console.log(name, n, fps, "Hz holds", entries.length, "glove samples", entries.reduce((m, [, r]) => m + r.n, 0));
  for (const [id, r] of entries) {
    if (id.endsWith("/SCREEN")) {
      check(id + " missed grip", r.peak <= .005 && r.fingersWithin20 === r.n && r.palmWithin20 === r.n);
      check(id + " too close to cloth", r.clearance >= .035);
    }
    if (id.endsWith("/shell")) {
      check(id + " through helmet", r.depth <= .022);
      check(id + " missed helmet", r.peak <= .012 && r.mean <= .005);
    }
    if (id.endsWith("/board")) check(id + " through back of glove", r.inward >= .018 && r.dorsal >= .004);
    if (id.endsWith("/rail") || id.endsWith("/board") || id.endsWith("/BAG") || id.endsWith("/EXTINGUISHER"))
      check(id + " left the handle", r.peak <= .012);
  }
  if (pulse) {
    for (const i of [0, 1]) {
      const id = "the pulse/aid/" + i + "/shell";
      hold(id, 7, .006);
      check(id + " deep contact", rows[id]?.depth <= .012);
      check(id + " fingertip discontinuity", rows[id]?.speed <= 7.5);
      check(id + " reversed palm", rows[id]?.facing >= 0);
    }
    check("sustained overlap during pulse check", !faults.some(e =>
      e.group !== "driver alone" && e.who.includes(":the pulse")));
    continue;
  }
  if (assisted) {
    check("missing continuous arm motion", motion.samples > fps);
    for (const [bone, limit] of [["upper", 20], ["forearm", 24]]) {
      check(stage + " " + bone + " at " + motion[bone + "At"] + " reached " + round(motion[bone]) + " rad/s", motion[bone] <= limit);
    }
    // A hand floating a centimetre off the rail for the entire hold
    // would pass the single-frame limit. Check its mean gap as well.
    for (const [id, r] of entries) check(id + " sustained gap", r.mean <= .005);
    if (stage === "under the arms") {
      // In GP 115 the car can leave no space for a far helper.
      // If present, that helper still has to take the same holds.
      underArms(hold, far || n !== 115);
      check("shoulder hand did not go around the hoop", crossing >= .38);
    } else {
      overSide(hold, folded);
      if (hurt === "leg") for (const hand of [0, 1])
        hold("over the side/doc/" + hand + "/suit", n === 124 ? 1.08 : .22, .020);
      check("near arm left unsupported at " + unsupported, unsupported === undefined);
    }
    check("sustained overlap during assisted exit", !faults.some(e =>
      e.group !== "driver alone" && /:under the arms|:over the side/.test(e.who)));
    continue;
  }
  if (banks) {
    // The bearers can push the medic beyond arm's reach while the
    // board and suit still pass. Check both gloves all the way up.
    for (const i of [0, 1]) {
      const id = "the lift/aid/" + i + "/shell";
      hold(id, 9, .012);
      check(id + " fingertip discontinuity", rows[id]?.speed <= 7.5);
      check(id + " reversed palm", rows[id]?.facing >= 0);
    }
    if (closeUp(name, n, fps)) {
      const counts = rows["the lift/aid/1/shell"]?.support ?? [];
      check("missing close-up frames", counts.length === 24 && counts.every(([step], i) => step === i + 116));
      check("narrow support during lift", counts.filter(([, digits]) => digits >= 2).length >= 18);
      check("lost second finger during handover", counts.filter(([step]) => step >= 128 && step <= 134).every(([, digits]) => digits >= 2));
      for (const who of ["m1", "m2"]) {
        const hand = lip?.[who];
        check(who + " lost the cockpit lip", hand?.n >= 210 && hand.peak <= .005);
        check(who + " through cockpit edge", hand?.depth <= .012);
        check(who + " frozen on cockpit edge", hand?.slide >= .025);
        check(who + " jumped off cockpit edge", hand?.speed <= 7.5);
      }
      check("sleeve on the cockpit edge", rows["the lift/m4/1/suit"]?.clearance >= .001);
      // A heel-of-palm contact can leave the fingers high above the
      // helmet as the other responders release the shoulders.
      const paired = ([, digits, palm]) => digits >= 2 && palm <= .012;
      for (const hand of [0, 1]) {
        const grip = rows["the lift/aid/" + hand + "/shell"]?.cupped ?? [];
        const taking = grip.slice(0, 28);
        check("missing support frames " + hand, taking.length === 28 && taking.every(([step], i) => step === i + 144));
        check("fingers raised off helmet " + hand, taking.filter(paired).length >= 21);
        if (hand === 1) {
          const turning = grip.slice(28);
          check("missing turn frames", turning.length === 62 && turning.every(([step], i) => step === i + 188));
          check("lost fingers during turn", turning.every(([, digits, palm]) => digits >= 1 && palm <= .012));
          check("insufficient two-finger support during turn", turning.filter(paired).length >= 28);
        }
      }
      for (const who of ["m4", "f1"]) for (const hand of [0, 1]) {
        const key = "the lift/" + who + "/" + hand + "/suit";
        check(key + " glove through suit", rows[key]?.inside <= .020);
        const release = rows[key]?.release, rear = hand === (who === "m4" ? 0 : 1);
        if (rear || who === "m4")
          check(key + " missed the cockpit edge", release?.rests >= (rear ? 9 : 60) && release.lip <= .005);
        if (rear) {
          check(key + " through helmet on release", release?.n >= 95 && release.depth <= .020);
          check(key + " through suit on release", release?.inside <= .020);
        }
      }
    }
    for (const [who, hand] of [["m1", 1], ["m2", 0]]) {
      hold("the lift/" + who + "/" + hand + "/board", 2, .012);
      hold("the lift/" + who + "/" + (1 - hand) + "/suit", 2, .020);
    }
    for (const who of ["f1", "m4"]) for (const hand of [0, 1]) {
      hold("the lift/" + who + "/" + hand + "/board", 3, .012);
      hold("the lift/" + who + "/" + hand + "/suit", 1.75, .020);
    }
    check("sustained overlap while lifting", !faults.some(e =>
      e.group !== "driver alone" && e.who.includes(":the lift")));
    continue;
  }
  if (n === 115 || n === 109) {
    for (const [who, hand] of [["m1", 1], ["m2", 0]]) {
      hold(["the lift", who, hand, "board"].join("/"), 2, .012);
      hold(["the lift", who, 1-hand, "suit"].join("/"), 2, .020);
    }
    for (const who of ["f1", "m4"]) for (const hand of [0, 1]) {
      hold(["onto the stretcher", who, hand, "board"].join("/"), 4, .012);
    }
    for (const shot of ["strapped", "carried"]) {
      for (const [who, hand] of [["m1", 1], ["m2", 0], ["f1", 1], ["m4", 0]]) hold([shot, who, hand, "rail"].join("/"), 6, .012);
    }
    for (const [who, hand] of [["m1", 1], ["m2", 0]]) {
      hold(["loaded", who, hand, "rail"].join("/"), 4.5, .012);
      hold(["loaded", who, 1-hand, "rail"].join("/"), 1.6, .012);
    }
    for (const [who, hand] of [["f1", 1], ["m4", 0]]) hold(["loaded", who, hand, "rail"].join("/"), 1, .012);
    for (const id of ["loaded/f1/0/door", "loaded/m4/1/door"]) {
      hold(id, 1.95, .020);
      check(id + " glove through leaf", rows[id]?.depth <= .020);
    }
    check("sustained overlap while lifting or loading", !faults.some(e =>
      e.group !== "driver alone" && /:cut free|:carried|:loaded/.test(e.who)));
    hold("carried/doc/1/suit", 7, .020);
    hold("carried/aid/" + (rows["carried/aid/1/BAG"] ? 1 : 0) + "/BAG", 6, .012);
  } else {
    underArms(hold);
    overSide(hold);
    for (const hand of [0, 1]) hold("over the side/doc/" + hand + "/suit", n === 124 ? 1.08 : .22, .020);
    check("sustained overlap during assisted exit", !faults.some(e =>
      e.group !== "driver alone" && /:under the arms|:over the side/.test(e.who)));
    for (const who of ["m1", "m2"]) for (const hand of [0,1]) hold(["away", who, hand, "suit"].join("/"), 6, .020);
  }
  // During the assessment one hand moves from the shoulder to the rail.
  // Check the planted partners for both kinds of assessment as well.
  if (n === 109 || n === 111 || n === 124) {
    const shot = n === 109 ? "do not move" : "the doctor";
    for (const [who, hand, surface, duration] of [
      ["doc", 0, "car", 8], ["doc", 1, "car", 7], ["m2", 0, "suit", 3],
      ["m2", 0, "car", 4], ["m2", 1, "car", 8],
    ]) hold([shot, who, hand, surface].join("/"), duration, .020);
    if (shot === "the doctor") {
      hold("the doctor/aid/0/car", 4.8, .020);
      hold("the doctor/aid/0/suit", 2.2, .020);
      check("the doctor/aid/0/suit sustained gap", rows["the doctor/aid/0/suit"]?.mean <= .005);
      hold("the doctor/aid/1/suit", 8, .020);
    }
    check("sustained overlap during assessment", !faults.some(e =>
      e.group !== "driver alone" && e.who.includes(":" + shot)));
  }
  if (n === 109 || n === 124) {
    for (const hand of [0, 1]) {
      const id = (n === 109 ? "do not move" : "the doctor") + "/m1/" + hand + "/rim";
      hold(id, 8, .012);
      const r = rows[id];
      check(id + " palm or fingertips off grip", r && r.palmWithin20 === r.n && r.fingersWithin20 === r.n);
    }
  }
  if (n === 115) {
    for (const hand of [0, 1]) check("missing screen grip " + hand,
      entries.some(([id, r]) => id.endsWith("/" + hand + "/SCREEN") && r.n * r.stride >= 4 * fps));
    for (const [shot, seconds] of [["his legs are stuck", 6], ["cut free", 7]]) for (const hand of [0, 1]) {
      const id = [shot, "f1", hand, "CUTTER"].join("/");
      hold(id, seconds, .012);
      const r = rows[id];
      check(id + " palm or fingertips off grip", r && r.palmWithin20 === r.n && r.fingersWithin20 === r.n);
    }
    const r = rows["cut free/f1/0/CUTTER"];
    check("jaws away from bar", r && r.jaw <= .006 && r.atBar * r.stride >= 60 * 2.5);
  }
  if (name === "club" && n === 115) {
    for (const who of ["m1", "m2"]) for (const hand of [0, 1])
      hold(["cut free", who, hand, "panel"].join("/"), 7, .012);
  }
  if (name === "gp" && n === 115) {
    for (const hand of [0,1]) {
      hold("cut free/m1/" + hand + "/panel", 7, .012);
      for (const [shot, who, duration] of [["his legs are stuck", "m2", 4], ["the lift", "m4", 8]]) {
        const id = [shot, who, hand, "car"].join("/");
        hold(id, duration, .012);
        const r = rows[id];
        check(id + " only thumb on tyre", r?.tread && r.palmWithin20 === r.n && r.tipGap <= .020);
        check(id + " glove inside tyre", r?.depth <= .020);
      }
    }
    check("through the sign or another rescuer", !faults.some(e =>
      e.group !== "driver alone" && /his legs are stuck|the lift/.test(e.who)));
  }
}
assert.deepEqual(errors, []);
