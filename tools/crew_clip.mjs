#!/usr/bin/env node
// Do rescue people pass through each other, the wreck, the vehicles or the barriers? Whole bodies, not centres:
// 16 capsules per person from the poses crowd-life.js really draws, plus whatever they carry, against each other,
// the pieces of the car, the vehicles with doors and crane, and every solid of the circuit. No browser needed.
//
//   node tools/crew_clip.mjs [--runs 200] [--tracks gp,club | --dir folder/with/tracks] [--from 0] [--rescue file.js] [--json out.json] [--verbose] [--no-driver] [--second 46: a second car that far along the road, every time]
//
// A fault is an overlap deeper than 3 cm (hands on the surface they work on: 2 cm) that lasts longer than 0.1 s.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { capsulesInVehicle, depthInVehicle, Solid } from "./crew_solid.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FAULT_DEPTH = 0.03, HAND_DEPTH = 0.02, FAULT_TIME = 0.1, BOARD_DEPTH = 0.055; // the last one against drawn triangles in cells of 3 cm
const EVERY = 1 / 15; // seconds between two looks

// The figures of crowd-life.js: instance meshes in this order, and the order of the bones inside them
const PELVIS = 0, TORSO = 1, HEAD = 2, UARM = 4, FARM = 5, THIGH = 6, SHIN = 7;
const PART = ["head", "chest", "belly", "hips", "upper arm L", "forearm L", "hand L", "upper arm R", "forearm R", "hand R", "thigh L", "shin L", "foot L", "thigh R", "shin R", "foot R"];
const NCAP = PART.length, MAXCAP = NCAP + 10;
const DRIVER_PART = [3, 2, 1, 0, 4, 5, 6, 10, 11, 12, 7, 8, 9, 13, 14, 15];
const CARRY = 100; // part numbers from here on are things in their hands

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Shortest distance between two segments (Ericson, Real-Time Collision Detection). */
function segSeg(P, a, Q, b) {
  const d1x = P[a + 3] - P[a], d1y = P[a + 4] - P[a + 1], d1z = P[a + 5] - P[a + 2], d2x = Q[b + 3] - Q[b], d2y = Q[b + 4] - Q[b + 1], d2z = Q[b + 5] - Q[b + 2];
  const rx = P[a] - Q[b], ry = P[a + 1] - Q[b + 1], rz = P[a + 2] - Q[b + 2], A = d1x * d1x + d1y * d1y + d1z * d1z, E = d2x * d2x + d2y * d2y + d2z * d2z, f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (A > 1e-9 && E > 1e-9) {
    const c = d1x * rx + d1y * ry + d1z * rz, q = d1x * d2x + d1y * d2y + d1z * d2z, den = A * E - q * q;
    s = den > 1e-12 ? clamp((q * f - c * E) / den, 0, 1) : 0; t = (q * s + f) / E;
    if (t < 0) { t = 0; s = clamp(-c / A, 0, 1); } else if (t > 1) { t = 1; s = clamp((q - c) / A, 0, 1); }
  } else if (A > 1e-9) s = clamp(-(d1x * rx + d1y * ry + d1z * rz) / A, 0, 1);
  else if (E > 1e-9) t = clamp(f / E, 0, 1);
  const x = rx + d1x * s - d2x * t, y = ry + d1y * s - d2y * t, z = rz + d1z * s - d2z * t;
  return Math.sqrt(x * x + y * y + z * z);
}
/** Signed distance from a point to a box round the origin with half sizes h. */
function boxDist(x, y, z, hx, hy, hz) {
  const a = Math.abs(x) - hx, b = Math.abs(y) - hy, c = Math.abs(z) - hz;
  if (a <= 0 && b <= 0 && c <= 0) return Math.max(a, b, c);
  return Math.hypot(Math.max(0, a), Math.max(0, b), Math.max(0, c));
}

// ================================================================ people as capsules
export class Person {
  constructor() { this.C = new Float64Array(MAXCAP * 7); this.part = new Int16Array(MAXCAP); this.n = 0; this.id = 0; this.x = this.y = this.z = 0; this.r = 1; this.veh = null; this.name = ""; this.boarding = false; this.screen = null; this.work = false; }
  cap(part, ax, ay, az, bx, by, bz, r) {
    if (this.n >= MAXCAP) return;
    const o = this.n * 7, C = this.C; C[o] = ax; C[o + 1] = ay; C[o + 2] = az; C[o + 3] = bx; C[o + 4] = by; C[o + 5] = bz; C[o + 6] = r; this.part[this.n++] = part;
  }
  /** A capsule given in a frame of three axes and an origin at M[o..]. */
  local(part, M, o, x0, y0, z0, x1, y1, z1, r, s = 1) {
    const X = (x, y, z, k) => M[o + 12 + k] + M[o + k] * x + M[o + 4 + k] * y + M[o + 8 + k] * z;
    this.cap(part, X(x0, y0, z0, 0), X(x0, y0, z0, 1), X(x0, y0, z0, 2), X(x1, y1, z1, 0), X(x1, y1, z1, 1), X(x1, y1, z1, 2), r * s);
  }
}

/** Read one drawn person out of crowd-life.js. */
export function readPerson(cl, a, P) {
  const B = cl._bodyArr, i = a.mi * 16, s = a.scale;
  P.n = 0; P.x = a.x; P.y = a.y; P.z = a.z; P.screen = null; P.r = 0.7; P.carer = P.onCar = false;
  P.local(0, B[HEAD], i, 0, 0.17, 0, 0, 0.21, 0, 0.13, s);
  P.local(1, B[TORSO], i, -0.08, 0.35, 0, 0.08, 0.35, 0, 0.108, s);
  P.local(2, B[TORSO], i, -0.05, 0.13, 0, 0.05, 0.13, 0, 0.108, s);
  P.local(3, B[PELVIS], i, -0.05, -0.02, 0, 0.05, -0.02, 0, 0.105, s);
  for (let k = 0; k < 2; k++) {
    const q = (a.mi * 2 + k) * 16;
    P.local(4 + k * 3, B[UARM], q, 0, 0, 0, 0, -0.28, 0, 0.05, s);
    P.local(5 + k * 3, B[FARM], q, 0, 0, 0, 0, -0.23, 0, 0.036, s);
    P.local(6 + k * 3, B[FARM], q, 0, -0.26, 0.002, 0, -0.355, 0.018, 0.02, s);
  }
  for (let k = 0; k < 2; k++) {
    const q = (a.mi * 2 + k) * 16;
    P.local(10 + k * 3, B[THIGH], q, 0, 0, 0, 0, -0.40, 0, 0.066, s);
    P.local(11 + k * 3, B[SHIN], q, 0, 0, 0, 0, -0.35, 0, 0.05, s);
    const F = a.fr, f = 72 + k * 12, at = (y, z, e) => F[f + 9 + e] + F[f + 3 + e] * y + F[f + 6 + e] * z; // the foot as it stands (F_FOOTL, F_FOOTR), from the ankle
    P.cap(12 + k * 3, at(-0.045, -0.03, 0), at(-0.045, -0.03, 1), at(-0.045, -0.03, 2), at(-0.045, 0.135, 0), at(-0.045, 0.135, 1), at(-0.045, 0.135, 2), 0.045 * s);
  }
  // what they carry, from the matrix it is drawn with
  for (let k = 0; k < cl._propSlots.length; k++) for (let j = 0; j < cl._propSlots[k].length; j++) {
    const p = cl._propSlots[k][j];
    if (!p.active || p.owner !== a.i || p.zeroed) continue;
    const M = cl._propArr[k], o = j * 16, name = (cl._propMesh[k].name || "") + "/" + p.sub;
    const kind = kindOfProp(cl, k, p);
    if (kind === "extinguisher") P.local(CARRY, M, o, 0, -0.13, 0, 0, -0.46, 0, 0.065);
    else if (kind === "bag") P.local(CARRY + 1, M, o, -0.12, -0.27, 0, 0.12, -0.27, 0, 0.105);
    else if (kind === "cutter") P.local(CARRY + 2, M, o, 0, 0, -0.10, 0, 0, 0.42, 0.04);
    else if (kind === "broom") { P.local(CARRY + 3, M, o, 0, -1.0, 0, 0, 0.38, 0, 0.015); P.local(CARRY + 3, M, o, -0.2, -1.0, 0, 0.2, -1.0, 0, 0.035); }
    else if (kind === "flag") { P.local(CARRY + 4, M, o, 0, 0.1, 0, 0, -1.1, 0, 0.012); P.r = 1.6; }
    else if (kind === "sack") P.local(CARRY + 5, M, o, 0, -0.14, 0, 0, 0.14, 0, 0.12);
    else if (kind === "screen") { P.screen = { M, o }; P.r = 1.5; }
    else void name;
  }
  return P;
}
let _propNames = null;
function kindOfProp(cl, k, p) {
  if (!_propNames) { // the numbers are private to crowd-life.js: ask it once for each thing
    _propNames = new Map();
    const h = cl.castClaim("RECOVERY", 0, 0, 0, 0, { seed: 1, group: 99 });
    if (h >= 0) {
      const a = cl._actors[h & 255];
      for (const n of ["EXTINGUISHER", "BAG", "SCREEN", "CUTTER", "BROOM", "FLAG", "SACK"]) {
        cl.castProp(h, n);
        for (let q = 0; q < cl._propSlots.length; q++) for (const s of cl._propSlots[q]) if (s.active && s.owner === a.i && !["helmet", "cap"].includes(s.kindName)) {
          const key = s.kind * 100 + s.sub; if (!_propNames.has(key) || n !== "EXTINGUISHER") _propNames.set(key, _propNames.has(key) && s.gi === a.helmProp ? "helmet" : s.gi === a.helmProp ? "helmet" : n.toLowerCase());
        }
      }
      cl.castRelease(h, true);
    }
  }
  return _propNames.get(p.kind * 100 + p.sub) || "";
}

// ================================================================ vehicles as they are drawn
const GRID = 0.15;
const shapes = new Map();
// The mirror and the handle move with the door. Their common box
// fills the air between them. Test the same sphere against the drawn
// leaf inside that box, with enough resolution to keep the mirror.
export function doorOverlap(models, kind, k, x, y, z, r) {
  const leaf = vehicleShape(models, kind).doors.get(k);
  if (!leaf.solid) {
    leaf.solid = new Solid(leaf.triangles, .012, true);
    leaf.triangles = null;
  }
  return leaf.solid.overlap(x, y, z, r);
}

/** Half width of the body in every 15 cm of its length and height, and a box for each door and crane part. */
function vehicleShape(models, kind) {
  let S = shapes.get(kind);
  if (S) return S;
  const g = models.vehicleGeometry(kind, { skinned: true }), p = g.attributes.position.array, bone = g.attributes.skinIndex, ix = g.index?.array, n = ix ? ix.length : p.length / 3;
  const nz = 72, ny = 24; S = { z0: -nz * GRID / 2, nz, ny, w: new Float32Array(nz * ny), lo: new Float32Array(nz * ny).fill(9), hi: new Float32Array(nz * ny).fill(-9), box: new Map(), doors: new Map() };
  for (let t = 0; t < n; t += 3) {
    const a = ix ? ix[t] : t, b = ix ? ix[t + 1] : t + 1, c = ix ? ix[t + 2] : t + 2, k = bone.getX(a);
    if (k >= 5) { // a moving part
      if (k < 9) {
        if (!S.doors.has(k)) S.doors.set(k, { triangles: [] });
        const leaf = S.doors.get(k);
        for (const v of [a, b, c]) leaf.triangles.push(p[3*v], p[3*v+1], p[3*v+2]);
      }
      let q = S.box.get(k); if (!q) S.box.set(k, (q = [9, 9, 9, -9, -9, -9]));
      for (const v of [a, b, c]) for (let m = 0; m < 3; m++) { q[m] = Math.min(q[m], p[v * 3 + m]); q[m + 3] = Math.max(q[m + 3], p[v * 3 + m]); }
      continue;
    }
    const l = Math.max(Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]), Math.hypot(p[a * 3] - p[c * 3], p[a * 3 + 1] - p[c * 3 + 1], p[a * 3 + 2] - p[c * 3 + 2])), m = Math.min(60, Math.ceil(l / 0.08));
    for (let i = 0; i <= m; i++) for (let j = 0; j <= m - i; j++) {
      const u = i / m, v = j / m, w = 1 - u - v, x = Math.abs(p[a * 3] * w + p[b * 3] * u + p[c * 3] * v), y = p[a * 3 + 1] * w + p[b * 3 + 1] * u + p[c * 3 + 1] * v, z = p[a * 3 + 2] * w + p[b * 3 + 2] * u + p[c * 3 + 2] * v;
      const qz = Math.floor((z - S.z0) / GRID), qy = clamp(Math.floor(y / GRID), 0, ny - 1);
      if (qz < 0 || qz >= nz) continue;
      const at = qz * ny + qy; if (x > S.w[at]) S.w[at] = x; if (z < S.lo[at]) S.lo[at] = z; if (z > S.hi[at]) S.hi[at] = z;
    }
  }
  shapes.set(kind, S);
  return S;
}
/** Above the panel, among the levers of the crane. */
function atLevers(v, x, y, z) { const K = v.spec.crane.stand, e = v.body.elements, dx = x - e[12], dy = y - e[13], dz = z - e[14], X = Math.abs(e[0] * dx + e[1] * dy + e[2] * dz), Y = e[4] * dx + e[5] * dy + e[6] * dz, Z = e[8] * dx + e[9] * dy + e[10] * dz; return X > K.x - 0.16 && Y > K.y + 0.05 && Math.abs(Z - K.z) < 0.24; }
/** In the box behind the open lid, or in the opening before it. The solid of the truck knows nothing of it. */
function inLocker(v, x, y, z) { const K = v.spec.crane.locker, e = v.body.elements, dx = x - e[12], dy = y - e[13], dz = z - e[14], X = Math.abs(e[0] * dx + e[1] * dy + e[2] * dz), Y = e[4] * dx + e[5] * dy + e[6] * dz, Z = e[8] * dx + e[9] * dy + e[10] * dz; return X > K.x - 0.30 && Y > K.y - 0.42 && Y < K.y + 0.12 && Math.abs(Z - K.z) < 0.42; }
/** Signed distance from a point in vehicle space to its body, exact within 30 cm of it. */
function bodyDist(S, x, y, z) {
  x = Math.abs(x);
  const cz = Math.floor((z - S.z0) / GRID), cy = Math.floor(y / GRID), at = (a, b) => (a < 0 || b < 0 || a >= S.nz || b >= S.ny ? 0 : S.w[a * S.ny + b]);
  // where the vehicle ends inside a cell: a lamp that sticks out by a centimetre does not make the whole cell solid
  const from = (a, b) => (at(a - 1, b) ? a * GRID + S.z0 : S.lo[a * S.ny + b]), to = (a, b) => (at(a + 1, b) ? (a + 1) * GRID + S.z0 : S.hi[a * S.ny + b]);
  if (at(cz, cy) > x && z >= from(cz, cy) && z <= to(cz, cy)) { // inside: the shortest way out
    let d = at(cz, cy) - x;
    for (let q = 1; q * GRID < d + GRID; q++) {
      if (at(cz + q, cy) <= x) d = Math.min(d, at(cz + q - 1, cy) > x ? to(cz + q - 1, cy) - z : 9);
      if (at(cz - q, cy) <= x) d = Math.min(d, at(cz - q + 1, cy) > x ? z - from(cz - q + 1, cy) : 9);
      if (at(cz, cy + q) <= x) d = Math.min(d, (cy + q) * GRID - y);
    }
    return -d;
  }
  let d = 9;
  for (let a = cz - 2; a <= cz + 2; a++) for (let b = cy - 2; b <= cy + 2; b++) {
    const w = at(a, b); if (!w) continue;
    const dz = Math.max(0, from(a, b) - z, z - to(a, b)), dy = Math.max(0, b * GRID - y, y - (b + 1) * GRID), dx = Math.max(0, x - w);
    d = Math.min(d, Math.sqrt(dx * dx + dy * dy + dz * dz));
  }
  return d;
}

// ================================================================ the rig
/** One circuit with its crowd and crews, without a picture. */
export function makeRig(m, { track, layout, seed = 5, Rescue = m.rescue, drivers = undefined }) {
  const { THREE } = m, scene = new THREE.Scene();
  const effects = {
    fires: [], getWorldFires() { return this.fires; }, emitExtinguisherSpray() {}, emitBounceDust() {},
    suppressWorldFire(id, k) { for (const f of this.fires) if (f.id === id) { f.strength -= k; if (f.strength < 0.02) f.active = false; } },
    engineFire: false, engine: 0, isEngineFireActive() { return this.engineFire; }, suppressEngineFire(k) { this.engine -= k; if (this.engine <= 0) this.engineFire = false; },
  };
  const ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction() {} } };
  const cl = new m.CrowdLife({ scene, ambience, THREE, seed, effects, layout, track });
  const rd = new Rescue.RescueDirector({ THREE, scene, ambience, layout, track, effects, crowdLife: cl, seed, drivers });
  rd.prepare();
  const V = () => new THREE.Vector3();
  const ctx = { timeSec: 0, camPos: V(), camFwd: new THREE.Vector3(0, 0, 1), camFovDeg: 60, camAspect: 16 / 9, carPos: new THREE.Vector3(1e4, 0, 1e4), carVel: V(), carQuat: new THREE.Quaternion(), carUpY: 1,
    racing: true, runOver: false, paused: false, isRace: true, fires: effects.fires, rivals: null, partFlags: 0, loose: null };
  const cc = { timeSec: 0, carPos: ctx.carPos, carSpeed: 0, camPos: V(), camFwd: V(), caution: false, flagMode: 0, paused: false, rivals: null };
  return { m, rd, cl, ctx, cc, effects, layout, track, scene, THREE };
}

/** What kind of crash number n is. */
export function crashKind(n) {
  const pose = ["on wheels", "upside down", "on wheels", "against a rail", "on its side", "on wheels", "nose up", "on wheels"][n % 8];
  const level = pose === "on wheels" ? 1 + (n >> 1) % 3 : 2 + (n >> 3) % 2;
  return { pose, level, hurt: level < 2 || pose === "upside down" ? undefined : n % 10 === 3 ? "trapped" : n % 10 === 6 ? "hurt" : undefined, fire: n % 7 === 3, worldFire: n % 11 === 6, player: n % 2 === 0, two: n % 9 === 5, fps: n % 4 < 2 ? 30 : 60, lost: n % 5 === 2 ? [1 << 11, 1 << 2 | 1 << 10, 1 << 3 | 1 << 13, 1 << 4][n % 4] : 0 };
}

/** Put crash n somewhere along the lap; returns what was set up. */
export function crash(R, n, kind = crashKind(n)) {
  const { rd, ctx, cc, THREE, effects } = R, P = rd.plan, len = P.len, s = (len * ((n * 0.61803) % 1) + 40) % len, side = n % 3 === 1 ? -1 : 1;
  const hw = P.read(P.half, s), room = P.read(P.room[side > 0 ? 1 : 0], s), rail = kind.pose === "against a rail";
  P.at(s, side * (rail ? Math.max(hw, room - 1.0) : Math.max(0, Math.min(hw + 1.5 - (n % 5) * 0.8, room - 1.15))));
  const x = P.x, z = P.z, road = Math.atan2(P.fx, P.fz), gy = rd.ground(x, z), yaw = road + (rail ? (n % 2 ? 0.12 : 3.0) : [0.4, -0.8, 1.5, 0.1, 2.7, -1.9][n % 6]);
  const e = new THREE.Euler(0, yaw, 0, "YXZ"); let up = 0.31;
  if (kind.pose === "upside down") { e.z = Math.PI - 0.08; up = 0.94; }
  if (kind.pose === "on its side") { e.z = (n & 8 ? 1 : -1) * Math.PI / 2; up = 1.05; }
  if (kind.pose === "nose up") { e.x = -0.38; up = 0.98; }
  const quat = new THREE.Quaternion().setFromEuler(e), pos = new THREE.Vector3(x, gy + up - (kind.player ? 0 : 0.30), z), over = kind.pose === "upside down" || kind.pose === "on its side";
  effects.fires.length = 0;
  const data = { pos, normal: null, severity: 1, level: kind.level, fire: kind.fire && kind.level > 1, overturned: over, byPlayer: kind.player, carIndex: kind.player ? -1 : 1, quat, partFlags: kind.lost, condition: kind.hurt };
  if (kind.player) { ctx.carPos.copy(pos); ctx.carQuat.copy(quat); ctx.partFlags = kind.lost; if (data.fire) { effects.engineFire = true; effects.engine = 1; } } else { ctx.carPos.set(x + 1e4, 0, z); ctx.partFlags = 0; }
  ctx.carUpY = over ? (kind.pose === "upside down" ? -1 : 0) : 1;
  ctx.runOver = false; ctx.isRace = !kind.player;
  P.at(s - 9, side * (hw - 1.5));
  ctx.camPos.set(P.x, gy + 3.4, P.z); ctx.camFwd.set(x - P.x, -2.6, z - P.z).normalize();
  cc.camPos.set(P.x - (x - P.x) * 1.8, gy + 16, P.z - (z - P.z) * 1.8); cc.camFwd.set(x - cc.camPos.x, -14, z - cc.camPos.z).normalize(); // sees everybody, so that everybody is posed
  rd.notify("wreck", data);
  let second = null;
  if (kind.two) {
    P.at(s + (kind.apart ?? 4.6), side * Math.max(0, Math.min(hw + 1.0, room - 1.2)));
    second = { pos: new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z), normal: null, severity: 1, level: 2, fire: false, overturned: false, byPlayer: false, carIndex: 2, quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), road + 1.1), partFlags: 0 };
  }
  if (kind.worldFire) effects.fires.push({ id: 5, active: true, smoldering: false, strength: 1, pos: new THREE.Vector3(x + Math.sin(yaw) * 2.6, gy + 0.2, z + Math.cos(yaw) * 2.6) });
  return { n, s, side, yaw, pos, quat, gy, data, second, kind };
}

/** Everything solid near a place, from the world layout: [x, y, z, cos, sin, hx, hy, hz]. */
export function solidsNear(R, x, z, r = 34) {
  const out = [];
  const add = (c, tag) => { const h = c.half, d = Math.hypot(c.pos[0] - x, c.pos[2] - z); if (d < r + Math.hypot(h[0], h[2])) out.push({ x: c.pos[0], y: c.pos[1], z: c.pos[2], c: Math.cos(c.yaw || 0), s: Math.sin(c.yaw || 0), hx: h[0], hy: h[1], hz: h[2], tag }); };
  for (const c of R.layout.worldColliders ?? []) add(c, c.tag || "solid " + c.kind);
  for (const p of R.track.props ?? []) add(p, "prop");
  return out;
}

const D = new Float64Array(8), isArm = (k) => k === 5 || k === 6 || k === 8 || k === 9;
/** Everything that overlaps at this moment, as [key, depth, limit, what] through `report`. */
export function overlaps(R, wrecks, solids, report, pool = R._pool || (R._pool = Array.from({ length: 64 }, () => new Person()))) {
  const { rd, cl, m } = R, on = [], eye = R.cc?.camPos, fwd = R.cc?.camFwd;
  // Behind the camera nobody is drawn and the pose stays what it was, metres from where they are by now
  const old = (a) => { const M = cl._bodyArr[PELVIS], i = a.mi * 16; return !!eye && Math.hypot(M[i + 12] - a.x, M[i + 14] - a.z) > 1.5 && (a.x - eye.x) * fwd.x + (a.z - eye.z) * fwd.z < 0; };
  for (const c of rd.crew) {
    if (!c.phase || !(c.h > 255)) continue;
    const a = cl._actors[c.h & 255];
    if (!a || !a.active || a.gen !== c.h >>> 8 || a.zeroed || !a.posed || a.dodge || a.panicStage || old(a)) continue;
    const P = readPerson(cl, a, pool[on.length]); // drawn poses only
    P.id = c.job; P.veh = c.veh; P.boarding = c.phase === 1 || c.phase === 5 || c.phase === 2; P.name = `${c.job}:${c.act || a.act}/${c.task ?? c.station}${c.there ? "" : ">"}/${c.phase}`; P.inside = c.phase === 1;
    P.cr = c; P.driver = P.seated = false; on.push(P);
  }
  for (const p of rd.medical?.people ?? []) { // those who look after a hurt driver: rescue-medical.js
    const a = p.actor;
    if (!p.used || !p.shown || !a?.active || a.zeroed || !a.posed || !pool[on.length]) continue;
    const P = readPerson(cl, a, pool[on.length]);
    P.id = 60 + p.id; P.carer = true; P.onCar = p.onCar; P.boarding = p.up > 0.3 && !p.onCar; P.veh = P.boarding ? rd.medical.van : null; P.inside = P.driver = P.seated = false; P.name = `${p.name0}:${rd.medical.shot?.name}`; P.cr = null; on.push(P);
  }
  const extra = rd.drivers?.capsules; // the drivers, once they are out of the car: the way out of the seat is measured elsewhere
  if (extra) for (let k = 0; k < 2; k++) {
    const P = pool[on.length]; if (!P) break;
    const n = rd.drivers.capsules(k, P.C), st = rd.drivers.state(k); if (!(n > 0)) continue;
    P.n = Math.min(n, MAXCAP); for (let i = 0; i < P.n; i++) P.part[i] = DRIVER_PART[i] ?? 1;
    P.id = 90 + k; P.boarding = /gets in|in the car/.test(st.phase); P.veh = P.boarding ? rd.vehicles.filter((v) => v.state).sort((a, b) => Math.hypot(a.x - P.C[0], a.z - P.C[2]) - Math.hypot(b.x - P.C[0], b.z - P.C[2]))[0] : null; P.inside = st.phase === "in the car"; P.screen = null; P.cr = null;
    P.name = `driver:${st.phase}`; P.r = 1; P.x = P.C[0]; P.y = P.C[1]; P.z = P.C[2]; P.work = true; P.carer = P.onCar = false; P.driver = true; P.seated = !st.clearOfCar; on.push(P);
  }
  for (let i = 0; i < on.length; i++) {
    const A = on[i], C = A.C;
    for (let j = i + 1; j < on.length; j++) {
      const B = on[j];
      if ((A.x - B.x) ** 2 + (A.z - B.z) ** 2 > (A.r + B.r) ** 2 + 0.5) continue;
      if (A.inside && B.inside && A.veh === B.veh) continue; // two on one bench behind a shut door
      let deep = 0, what = "";
      const held = A.carer && B.driver || A.driver && B.carer; // whoever holds him may touch him, with the arms
      for (let p = 0; p < A.n; p++) for (let q = 0; q < B.n; q++) {
        if (held && (isArm(A.part[p]) || isArm(B.part[q]))) continue;
        const d = C[p * 7 + 6] + B.C[q * 7 + 6] - segSeg(C, p * 7, B.C, q * 7);
        if (d > deep) { deep = d; what = `${nameOf(A.part[p])} in ${nameOf(B.part[q])}`; }
      }
      if (A.screen) { const d = screenDepth(A.screen, B); if (d > deep) { deep = d; what = "screen through a person"; } }
      if (B.screen) { const d = screenDepth(B.screen, A); if (d > deep) { deep = d; what = "screen through a person"; } }
      if (deep > 0.005) report(`p${A.id}-p${B.id}`, deep, FAULT_DEPTH, "people", what, A, B);
    }
    // only what is within arm's length of them
    const nearW = wrecks.filter((w) => w.on && (A.x - w.x) ** 2 + (A.z - w.z) ** 2 < 20 && !(A.driver && A.seated));
    const nearV = rd.vehicles.filter((v) => { if (!v.state) return false; const dx = A.x - v.x, dz = A.z - v.z, c = Math.cos(v.yaw), s = Math.sin(v.yaw), x = Math.abs(dx * c - dz * s) - v.spec.W / 2, z = Math.abs(dx * s + dz * c) - v.spec.L / 2; return x < 2.8 && z < 2.8 || v.spec.crane && x < 8; });
    const nearS = solids.filter((s) => { const dx = A.x - s.x, dz = A.z - s.z; return Math.abs(dx * s.c - dz * s.s) < s.hx + 1.6 && Math.abs(dx * s.s + dz * s.c) < s.hz + 1.6; });
    if (nearW.length || nearV.length || nearS.length) for (let p = 0; p < A.n; p++) {
      const o = p * 7, part = A.part[p], hand = part === 6 || part === 9, l = Math.hypot(C[o + 3] - C[o], C[o + 4] - C[o + 1], C[o + 5] - C[o + 2]), n = Math.max(1, Math.ceil(l / 0.08)), r = C[o + 6];
      let car = 0, body = 0, door = 0, crane = 0, wall = 0, tag = "", piece = "";
      for (let q = 0; q <= n; q++) {
        const t = q / n, x = C[o] + (C[o + 3] - C[o]) * t, y = C[o + 1] + (C[o + 4] - C[o + 1]) * t, z = C[o + 2] + (C[o + 5] - C[o + 2]) * t;
        for (const w of nearW) {
          const l = w.local(x, y, z);
          if (A.carer && m.space.inCockpit(l[0], l[1], l[2])) continue; // in the open cockpit and through the hoop above it, round him: only its rim is solid
          if (A.onCar && part > 9 && l[1] > 0.12) continue; // he kneels on the side box, behind the seat
          const d = r - (A.carer || A.cr?.act === "RIGS" ? m.space.nearCar : m.space.carDistance)(...l, w.flags, D); if (d > car) { car = d; piece = m.space.CLOSE_PIECES[D[7]].name; } }
        for (const v of nearV) {
          const S = vehicleShape(m.models, v.kind), e = v.body.elements, dx = x - e[12], dy = y - e[13], dz = z - e[14];
          if (A.carer && part < 10 && part !== 3 && v === rd.medical.van && v.doors[2] > 0.05 && Math.abs(e[0] * dx + e[1] * dy + e[2] * dz) < 0.85 && e[4] * dx + e[5] * dy + e[6] * dz > 0.7 && e[8] * dx + e[9] * dy + e[10] * dz < 0) continue; // through the open back doors
          if ((hand || part === 5 || part === 8) && v.spec.crane?.stand && A.cr?.job === 11 && atLevers(v, x, hand ? y : y - 0.07, z)) continue; // round the knobs: the grid takes the whole row of rods for one block
          if (v.spec.crane?.locker && /FETCH|PUTS/.test(A.cr?.act) && (hand || part === 5 || part === 8) && inLocker(v, x, y, z)) continue; // through the open lid of the strap's locker
          if (!(A.boarding && A.veh === v)) { const d = r - bodyDist(S, e[0] * dx + e[1] * dy + e[2] * dz, e[4] * dx + e[5] * dy + e[6] * dz, e[8] * dx + e[9] * dy + e[10] * dz); if (d > body) body = d; }
          for (const [k, b] of S.box) {
            if (A.veh === v && (A.inside || (A.cr || A.driver) && A.boarding)) continue; // measured against the drawn leaf below
            const M = v.bones[k].matrixWorld.elements, sx = Math.hypot(M[0], M[1], M[2]) || 1, sy = Math.hypot(M[4], M[5], M[6]) || 1, sz = Math.hypot(M[8], M[9], M[10]) || 1, ax = x - M[12], ay = y - M[13], az = z - M[14];
            const u = (M[0] * ax + M[1] * ay + M[2] * az) / sx, w = (M[4] * ax + M[5] * ay + M[6] * az) / sy, q2 = (M[8] * ax + M[9] * ay + M[10] * az) / sz;
            const d = r - boxDist(u - (b[0] + b[3]) / 2 * sx, w - (b[1] + b[4]) / 2 * sy, q2 - (b[2] + b[5]) / 2 * sz, (b[3] - b[0]) / 2 * sx, (b[4] - b[1]) / 2 * sy, (b[5] - b[2]) / 2 * sz);
            if (k < 9) {
              if (d > door) {
                const depth = doorOverlap(m.models, v.kind, k, u / sx, w / sy, q2 / sz, r);
                door = Math.max(door, depth);
              }
            } else if (k < 16) crane = Math.max(crane, d);
          }
        }
        for (const s of nearS) {
          const dx = x - s.x, dz = z - s.z, d = r - boxDist(dx * s.c - dz * s.s, y - s.y, dx * s.s + dz * s.c, s.hx, s.hy, s.hz);
          if (d > wall) { wall = d; tag = s.tag; }
        }
      }
      const tool = part >= CARRY, blade = part === CARRY + 2, limit = hand ? HAND_DEPTH : blade ? 0.10 : FAULT_DEPTH;
      if (car > 0.005) report(`p${A.id}-car-${part}`, car, limit, hand ? "hand in the car" : tool ? "tool in the car" : "body in the car", `${nameOf(part)} in ${piece}`, A, null);
      if (body > 0.005) report(`p${A.id}-veh-${part}`, body, hand ? HAND_DEPTH : FAULT_DEPTH, "vehicle", nameOf(part), A, null);
      if (door > 0.005) report(`p${A.id}-door-${part}`, door, FAULT_DEPTH, "vehicle door", nameOf(part), A, null);
      if (crane > 0.005) report(`p${A.id}-crane-${part}`, crane, FAULT_DEPTH, "crane", nameOf(part), A, null);
      if (wall > 0.005) report(`p${A.id}-wall-${part}`, wall, FAULT_DEPTH, "circuit", `${nameOf(part)} in ${tag}`, A, null);
    }
    if (A.cr && A.boarding && !A.inside && A.veh) { const d = depthInVehicle(m.models, cl, cl._actors[A.cr.h & 255], A.veh); if (d.deep > 0.005) report(`p${A.id}-board`, d.deep, BOARD_DEPTH, "in and out", d.what, A, null); }
    if (A.driver && A.boarding && !A.inside && A.veh) { const d = capsulesInVehicle(m.models, C, A.n, A.veh, (k) => nameOf(A.part[k])); if (d.deep > 0.005) report(`p${A.id}-board`, d.deep, BOARD_DEPTH, "in and out", d.what, A, null); }
    if (A.screen) for (const w of wrecks) if (w.on) {
      const { M, o } = A.screen; let deep = 0;
      for (let u = -0.88; u <= 0.881; u += 0.11) for (let v = 0.1; v < 1.86; v += 0.12) {
        const x = M[o + 12] + M[o] * u + M[o + 4] * v, y = M[o + 13] + M[o + 1] * u + M[o + 5] * v, z = M[o + 14] + M[o + 2] * u + M[o + 6] * v;
        deep = Math.max(deep, 0.01 - m.space.carDistance(...w.local(x, y, z), w.flags));
      }
      if (deep > 0.005) report(`p${A.id}-car-screen`, deep, FAULT_DEPTH, "tool in the car", "screen", A, null);
    }
  }
  return on;
}
const nameOf = (p) => (p >= CARRY ? ["extinguisher", "bag", "cutter", "broom", "flag", "sack"][p - CARRY] : PART[p]);
function screenDepth({ M, o }, B) {
  let deep = 0;
  for (let p = 0; p < B.n; p++) for (let q = 0; q <= 4; q++) {
    const c = p * 7, t = q / 4, x = B.C[c] + (B.C[c + 3] - B.C[c]) * t - M[o + 12], y = B.C[c + 1] + (B.C[c + 4] - B.C[c + 1]) * t - M[o + 13], z = B.C[c + 2] + (B.C[c + 5] - B.C[c + 2]) * t - M[o + 14];
    deep = Math.max(deep, B.C[c + 6] - boxDist(M[o] * x + M[o + 1] * y + M[o + 2] * z, M[o + 4] * x + M[o + 5] * y + M[o + 6] * z - 0.93, M[o + 8] * x + M[o + 9] * y + M[o + 10] * z, 0.88, 0.93, 0.012));
  }
  return deep;
}

/** Where the game draws a wreck, as the crews have been told and as they hold it. */
export class DrawnWreck {
  constructor(R, c) { this.R = R; this.c = c; this.on = true; this.x = this.y = this.z = 0; this.flags = c.data.partFlags || 0; this.p = new R.THREE.Vector3(); this.q = new R.THREE.Quaternion(); this.i = new R.THREE.Quaternion(); this.v = new R.THREE.Vector3(); this.o = [0, 0, 0]; this.obj = { position: this.p, quaternion: this.q }; }
  update() {
    const { rd } = this.R, d = this.c.data;
    this.p.copy(d.pos); this.q.copy(d.quat); if (!d.byPlayer) this.p.y += 0.30; // the game gives the ground under a rival's car
    for (const w of rd.wreckPose) if (w.byPlayer === d.byPlayer && (d.byPlayer || w.carIndex === d.carIndex)) {
      if (w.removed) { this.on = false; return; }
      if (!w.active) continue;
      if (d.byPlayer) rd.applyWreckPose(this.obj); else { this.p.copy(w.pos); this.p.y += 0.30; this.q.copy(w.quat); }
    }
    this.x = this.p.x; this.y = this.p.y; this.z = this.p.z; this.i.copy(this.q).invert();
  }
  local(x, y, z) { this.v.set(x - this.x, y - this.y, z - this.z).applyQuaternion(this.i); this.o[0] = this.v.x; this.o[1] = this.v.y; this.o[2] = this.v.z; return this.o; }
}

const kind_ = (n) => crashKind(n);
/** One whole rescue. Returns the faults and how it went. */
export function measure(R, n, { kind = crashKind(n), seconds = kind.two ? 560 : 360, each = null, every = EVERY } = {}) {
  const { rd, cl, ctx, cc } = R, dt = 1 / kind.fps, c = crash(R, n, kind), wrecks = [new DrawnWreck(R, c)], solids = solidsNear(R, c.pos.x, c.pos.z);
  const open = new Map(), faults = [], done = {}; let look = 0, people = 0, t = 0, looks = 0, near = 0, worst = 0, before = 0, driver = 0, arrived = 0;
  let secondIn = c.second ? 2.5 : Infinity;
  const report = (key, deep, limit, group, what, A, B) => {
    worst = Math.max(worst, deep);
    if (deep <= limit) return;
    if (A.driver && !B) group = "driver alone"; // the way out of the car, over the barrier and into the seat belong to driver-scene.js
    let f = open.get(key);
    if (!f) open.set(key, (f = { group, what, from: t, last: t, deep: 0, who: B ? `${A.name} + ${B.name}` : A.name, at: "" }));
    f.last = t; if (deep > f.deep) { f.deep = deep; f.what = what; f.who = B ? `${A.name} + ${B.name}` : A.name; f.peak = t; }
  };
  const close = (all) => { for (const [k, f] of open) if (all || f.last < t - every * 1.5) { open.delete(k); if (f.last - f.from >= FAULT_TIME) faults.push(f); } };
  for (; t < seconds; ) {
    if (t >= secondIn) { rd.notify("wreck", c.second); wrecks.push(new DrawnWreck(R, { data: c.second, kind: { pose: "on wheels" } })); secondIn = Infinity; }
    if (kind.player && t > 5) ctx.runOver = true;
    t += dt; ctx.timeSec += dt; cc.timeSec = ctx.timeSec;
    const t0 = performance.now();
    cl.update(dt, cc); rd.update(dt, ctx);
    before += performance.now() - t0;
    if (rd.scenes[0].driverDone && !driver) driver = t;
    if (!arrived && rd.stats.crew > 0) arrived = t;
    people = Math.max(people, rd.stats.crew);
    if ((look -= dt) <= 1e-6) {
      look += every; looks++;
      for (const w of wrecks) w.update();
      const on = overlaps(R, wrecks, solids, report);
      for (const P of on) done[P.cr?.act || ""] = 1;
      for (let i = 0; i < on.length; i++) for (let j = 0; j < i; j++) if ((on[i].x - on[j].x) ** 2 + (on[i].z - on[j].z) ** 2 < 0.09 && !on[i].inside && !on[j].inside) near++;
      close(false);
    }
    each?.(t, dt, wrecks);
    if (!rd.active && t > 8 && secondIn === Infinity) break;
  }
  close(true);
  const hung = rd.active, left = rd.stats.crew;
  rd.reset(); cl.castReleaseGroup?.(1, true); cl.castReleaseGroup?.(2, true); for (const a of cl._actors) if (a.active && a.leaving && a.i >= 36) cl._freeActor(a);
  ctx.runOver = false;
  return { n, kind, clear: t, hung, left, people, looks, near, worst, faults, acts: Object.keys(done).sort(), driver, arrived, ms: before / (t / dt) };
}

export async function loadModules(root = path.join(HERE, ".."), rescueFile = null) {
  const imp = (f) => import(pathToFileURL(path.isAbsolute(f) ? f : path.join(root, "worker/public/js", f)).href);
  return {
    THREE: await import(pathToFileURL(path.join(root, "worker/public/vendor/three.module.js")).href),
    parseTrack: (await imp("track.js")).parseTrack, buildWorldLayout: (await imp("world-colliders.js")).buildWorldLayout, CrowdLife: (await imp("crowd-life.js")).CrowdLife,
    models: await imp("rescue-models.js"), space: await imp("crew-space.js"), rescue: await imp(rescueFile || "rescue.js"),
  };
}

export function table(results) {
  const T = {}, ok = results.length;
  for (const r of results) for (const f of r.faults) { const g = (T[f.group] ??= { faults: 0, seconds: 0, deepest: 0, crashes: new Set(), what: {} }); g.faults++; g.seconds += f.last - f.from; g.deepest = Math.max(g.deepest, f.deep); g.crashes.add(r.track + r.n); g.what[f.what] = (g.what[f.what] || 0) + 1; }
  const lines = [`${ok} crashes on ${new Set(results.map((r) => r.track)).size} circuits, ${(results.reduce((a, r) => a + r.clear, 0) / 3600).toFixed(1)} h of rescue work`];
  lines.push("kind                 faults  seconds  deepest  crashes with it   mostly");
  for (const g of ["people", "body in the car", "hand in the car", "tool in the car", "vehicle", "vehicle door", "in and out", "crane", "circuit", "driver alone"]) {
    const v = T[g] || { faults: 0, seconds: 0, deepest: 0, crashes: new Set(), what: {} };
    lines.push(`${g.padEnd(20)} ${String(v.faults).padStart(6)} ${v.seconds.toFixed(1).padStart(8)} ${(v.deepest * 100).toFixed(1).padStart(6)} cm ${String(v.crashes.size).padStart(8)}          ${Object.entries(v.what).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => `${k} (${c})`).join(", ")}`);
  }
  const mean = (f) => results.reduce((a, r) => a + f(r), 0) / Math.max(1, ok), byLevel = [1, 2, 3].map((l) => { const q = results.filter((r) => r.kind.level === l && !r.hung); return `level ${l}: ${q.length ? (q.reduce((a, r) => a + r.clear, 0) / q.length).toFixed(0) : "-"} s`; });
  const mine = (r) => r.faults.filter((f) => f.group !== "driver alone").length;
  lines.push(`faults of the crews ${results.reduce((a, r) => a + mine(r), 0)}, crashes without any ${results.filter((r) => !mine(r)).length}/${ok}, centres closer than 30 cm: ${results.reduce((a, r) => a + r.near, 0)} looks`);
  lines.push(`scenes that never ended: ${results.filter((r) => r.hung).length}, mean time until clear ${mean((r) => r.clear).toFixed(0)} s (${byLevel.join(", ")}), most people at once ${Math.max(...results.map((r) => r.people))}`);
  return lines.join("\n");
}

async function main() {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
  const root = path.join(HERE, ".."), runs = Number(arg("runs", 200)), from = Number(arg("from", 0)), verbose = process.argv.includes("--verbose"), stored = path.join(root, "assets/tracks");
  let files = [];
  if (arg("dir")) for (const d of readdirSync(arg("dir"))) { const f = path.join(arg("dir"), d, "track.bin"); if (existsSync(f)) files.push([d, f]); }
  for (const t of arg("tracks", arg("dir") ? "" : "gp,club,rot-916936,week-902629,week-902651").split(",").filter(Boolean)) files.push([t, path.join(stored, t, "track.bin")]);
  if (arg("only")) files = files.filter(([n]) => arg("only").split(",").includes(n));
  const m = await loadModules(root, arg("rescue") && path.resolve(arg("rescue"))), all = [], t0 = Date.now();
  for (let k = 0; k < files.length; k++) {
    const track = m.parseTrack(Uint8Array.from(readFileSync(files[k][1])).buffer), layout = m.buildWorldLayout(track), R = makeRig(m, { track, layout, seed: 5 + k, drivers: process.argv.includes("--no-driver") ? null : undefined });
    for (let n = from + k; n < from + runs; n += files.length) {
      const apart = Number(arg("second", 0)), r = measure(R, n, apart ? { kind: { ...crashKind(n), two: true, apart } } : {}); r.track = files[k][0]; all.push(r);
      if (verbose) {
        console.log(`${files[k][0]} #${n} ${r.kind.pose} L${r.kind.level}${r.kind.hurt ? " " + r.kind.hurt : ""}${r.kind.fire ? " fire" : ""}${r.kind.two ? " two" : ""}${r.kind.player ? " player" : ""} ${r.kind.fps}/s: clear ${r.clear.toFixed(0)} s${r.hung ? " HUNG" : ""}, ${r.people} people, ${r.faults.filter((f) => f.group !== "driver alone").length} faults + ${r.faults.filter((f) => f.group === "driver alone").length} of the driver, ${r.ms.toFixed(2)} ms`);
        for (const f of r.faults.sort((a, b) => (a.group === "driver alone") - (b.group === "driver alone") || b.deep - a.deep).slice(0, Number(arg("show", 6)))) console.log(`    ${f.from.toFixed(1)}-${f.last.toFixed(1)} s  ${(f.deep * 100).toFixed(0)} cm  ${f.group}: ${f.what}  [${f.who}]`);
      }
    }
  }
  console.log(table(all)); console.log(`measured in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (arg("json")) writeFileSync(arg("json"), JSON.stringify(all));
  process.exit(all.some((r) => r.faults.some((f) => f.group !== "driver alone") || r.hung) ? 1 : 0);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
