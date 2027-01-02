/**
 * rescue.js — fire, medical and recovery crews for any wreck on any circuit.
 *
 * Presentation only: nothing here reaches the physics kernel or the world colliders. The planner reads the
 * track and the world layout once (prepare(), behind the splash) and finds a lane along both verges; after that
 * update() and notify() allocate nothing.
 *
 *   new RescueDirector({ THREE, scene, ambience, layout, track, effects, crowdLife, applyWorldAtmosphere, seed })
 *   prepare() · notify(type, data) · update(dt, ctx) · setPrewarm(on) · reset() · dispose()
 *   root · stats · caution · closures (the lane that is open) · obstacles · emitters · active · holdRespawn · wreckPose · applyWreckPose(object3d)
 *
 * notify: "wreck" { pos, normal, severity, level 1|2|3, fire, overturned, byPlayer, carIndex, quat | yaw }
 *         "fire" { pos } · "carMoved" · "runOver" · "wreckMoved" { pos, quat | yaw, carIndex }
 *
 * People come from crowd-life.js (its cast API). Without it, or with an older one, the vehicles still work.
 * Where they stand, how they get there and what their hands may touch is worked out in crew-space.js; the driver
 * plays his own part in driver-scene.js, and the crews do what he needs (see _decide).
 *
 * update() also takes, if the game has them: ctx.partFlags (the parts the player's car has lost) and ctx.loose
 * [{ on, x, z, yaw, halfL, halfW, height }] (pieces lying about); "wreck" may carry partFlags, hitBy, model, team, condition.
 */
import {
  vehicleGeometry, vehicleBones, vehicleSpec, createVehicleMaterial, LAMP_TIME, BEACON_CYCLE, releaseVehicleBuilders, PAINT,
} from "./rescue-models.js";
import { LOOK } from "./fleet-look.js";
import { WORLD_ATMO } from "./lighting.js";
import { HANDS } from "./crew-figures.js";
import { boardAt, boardBag, boardWay, liftBag, CAB_REACH, openDoor, pullDoor } from "./rescue-boarding.js";
import { CrewThings } from "./rescue-things.js";
import { CrewIdle } from "./crew-idle.js";
import { sway } from "./crew-motion.js";
import { CrewSpace, CAR_RIDE, touch } from "./crew-space.js";
import { DriverScene, UNHURT } from "./driver-scene.js";
import { DrawnSolids } from "./drawn-solids.js";
import { MedicalStage } from "./rescue-medical.js";
import { RescueRiders } from "./rescue-riders.js";
import { LiftGear } from "./lift-gear.js";
import { LINE, SLOT } from "./lift-load.js";
import { DONE as STRAP_ON, HOOK_UP, LiftRig } from "./rescue-rig.js";
import { CraneCrew, T_GETW, T_GUIDE, T_LASH, T_SETW, T_SIGNAL, T_STANDBY, T_UNHOOK } from "./crane-crew.js";
import { PostBuggies, buggyPlaces } from "./fleet-posts.js";
import { planThings } from "./trackside-things.js";
import { LAMPS, NGLOW, RescueLights } from "./rescue-lights.js";
import { WreckRest } from "./wreck-rest.js";
import { Approach, T_CHECK, T_CLEAR, T_WEDGE } from "./rescue-approach.js";
import { Haul, T_HAUL } from "./rescue-haul.js";
import { RoadClosure } from "./rescue-closure.js";
import { Sidle } from "./rescue-sidle.js";
import { Litter, T_PICK } from "./rescue-litter.js";

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;
/** Past somebody: the shoulder on that side goes back, the forearm before the belly. side 1 left, -1 right. */
const tuckArm = (P, side, lowElbow) => {
  // An elbow sticking out at chest height calls for a small lean as well.
  // Keep the head upright where the other arm is raised to signal.
  P[1] = lowElbow ? 0.15 * side : 0;
  P[2] = (lowElbow ? 0.48 : 0.38) * side;
  const q = side > 0 ? 5 : 8;
  P[q] = 0.34; P[q + 1] = lowElbow ? -0.36 : -0.24; P[q + 2] = 1.30; P[side > 0 ? 18 : 19] = 0.75;
};
const smooth = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };
const OTHERS = 800; // from here on the bodies in the space are people who do not belong to the crews
const headingOf = (q) => Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
const wrapPi = (a) => { a = (a + Math.PI) % (Math.PI * 2); return a < 0 ? a + Math.PI : a - Math.PI; };

// ================================================================ planner
const CELL = 5;           // collider grid [m]
const REACH = 7.5;        // how far beyond the road edge the verge is surveyed [m]
const LANE_CAR = 0, LANE_TRUCK = 1;
const LANE_W = [2.02, 2.42], LANE_L = [5.8, 8.6];
const LANE_SLOPE = 0.10;  // sideways metres per metre of road
const KERB_GAP = 1.0;     // clear verge between the tarmac and a vehicle that has the room
const WALL_GAP = 0.35;

/**
 * Finds where service vehicles can drive and stop. Positions along the road are metres of arc length `s`
 * from sample 0; sideways, `lat` is signed along the game's side vector (up x tangent), +left of travel.
 */
export class RescuePlanner {
  constructor(track, layout, ground) {
    this.track = track;
    this.layout = layout;
    this.ground = ground;
    this.drawn = null; // drawn-solids.js: only people ask it, the lanes of the vehicles are laid without it
    this.ready = false;
    // results of locate() and at()
    this.s = 0; this.lat = 0; this.dist = 0;
    this.x = 0; this.z = 0; this.fx = 0; this.fz = 1; this.sx = 1; this.sz = 0; this.hw = 5;
  }

  prepare() {
    if (this.ready) return this;
    const tr = this.track, n = tr.S;
    const nx = this.nx = new Float32Array(n), nz = this.nz = new Float32Array(n);
    const sx = new Float32Array(n), sz = new Float32Array(n), cum = this.cum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const t = tr.tangent[i], u = tr.up[i];
      const a = u[1] * t[2] - u[2] * t[1], b = u[0] * t[1] - u[1] * t[0], l = Math.hypot(a, b) || 1;
      sx[i] = a / l; sz[i] = b / l;
      const c = tr.center[i], d = tr.center[(i + 1) % n];
      nx[i] = c[0]; nz[i] = c[2];
      cum[i + 1] = cum[i] + Math.hypot(d[0] - c[0], d[1] - c[1], d[2] - c[2]);
    }
    this.n = n;
    this.len = cum[n];
    this._boxes();

    // How much clear, drivable ground lies beside each sample
    const free = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) for (let k = 0; k < 2; k++) {
      const g = k ? 1 : -1, hw = tr.width[i] / 2, c = tr.center[i];
      let f = REACH, last = c[1];
      march: for (let e = -1.5; e <= REACH; e += 0.25) {
        const x = c[0] + sx[i] * g * (hw + e), z = c[2] + sz[i] * g * (hw + e);
        for (let q = -1.5; q <= 1.51; q += 0.5) if (this.hit(x - sz[i] * q, z + sx[i] * q, 0.08)) { f = e; break march; }
        if (e >= 0 && e % 1 === 0) { // no bank steeper than a loaded truck can stand on
          const y = this.ground(x, z);
          if (!Number.isFinite(y) || (e > 0 && Math.abs(y - last) > 0.30)) { f = Math.max(0, e - 1); break; }
          last = y;
        }
      }
      free[k][i] = f;
    }

    // Everything the vehicles follow, once per metre
    const U = this.U = Math.max(8, Math.round(this.len)), du = this.du = this.len / U;
    const F = () => new Float32Array(U);
    this.cx = F(); this.cz = F(); this.ux = F(); this.uz = F(); this.half = F(); this.bend = F();
    this.room = [F(), F()];
    let i = 0;
    for (let k = 0; k < U; k++) {
      const s = k * du;
      while (i < n - 1 && cum[i + 1] <= s) i++;
      const j = (i + 1) % n, t = clamp((s - cum[i]) / Math.max(1e-6, cum[i + 1] - cum[i]), 0, 1);
      this.cx[k] = mix(nx[i], nx[j], t); this.cz[k] = mix(nz[i], nz[j], t);
      const a = mix(sx[i], sx[j], t), b = mix(sz[i], sz[j], t), l = Math.hypot(a, b) || 1;
      this.ux[k] = a / l; this.uz[k] = b / l;
      this.half[k] = mix(tr.width[i], tr.width[j], t) / 2;
      for (let g = 0; g < 2; g++) this.room[g][k] = Math.min(free[g][i], free[g][j]) + Math.min(tr.width[i], tr.width[j]) / 2;
    }
    for (let k = 0; k < U; k++) {
      const a = (k - 4 + U) % U, b = (k + 4) % U; // heading change, + toward +lat
      this.bend[k] = Math.asin(clamp(-this.uz[a] * this.ux[b] + this.ux[a] * this.uz[b], -1, 1)) / (8 * du) * -1;
    }
    this.lanes = [0, 1].map((g) => [LANE_CAR, LANE_TRUCK].map((c) => this._lane(g, LANE_W[c], LANE_L[c])));
    this.ready = true;
    return this;
  }

  /** Solid things as flat arrays in a grid; what hangs higher than a truck does not count. */
  _boxes() {
    const list = [];
    const add = (p, yaw, h) => {
      const bottom = p[1] - h[1], g = this.ground(p[0], p[2]);
      if (Number.isFinite(g) && bottom > g + 3.4) return;
      list.push([p[0], p[2], Math.cos(yaw), Math.sin(yaw), h[0], h[2], Math.min(h[0], h[2]) > 0.6 ? p[1] + h[1] : -1e6]); // thin things (fences, boards) hide nothing
    };
    for (const c of this.layout?.worldColliders ?? []) add(c.pos, c.yaw || 0, c.half);
    for (const p of this.track.props ?? []) add(p.pos, p.yaw || 0, p.half);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < this.n; i++) {
      x0 = Math.min(x0, this.nx[i]); x1 = Math.max(x1, this.nx[i]); z0 = Math.min(z0, this.nz[i]); z1 = Math.max(z1, this.nz[i]);
    }
    this.gx0 = x0 - 60; this.gz0 = z0 - 60;
    const W = this.gw = Math.ceil((x1 - x0 + 120) / CELL), H = this.gh = Math.ceil((z1 - z0 + 120) / CELL);
    const count = new Int32Array(W * H + 1), B = list.length;
    const each = (b, fn) => {
      const rx = Math.abs(b[2]) * b[4] + Math.abs(b[3]) * b[5] + 0.7, rz = Math.abs(b[3]) * b[4] + Math.abs(b[2]) * b[5] + 0.7;
      const ax = Math.max(0, Math.floor((b[0] - rx - this.gx0) / CELL)), bx = Math.min(W - 1, Math.floor((b[0] + rx - this.gx0) / CELL));
      const az = Math.max(0, Math.floor((b[1] - rz - this.gz0) / CELL)), bz = Math.min(H - 1, Math.floor((b[1] + rz - this.gz0) / CELL));
      for (let q = az; q <= bz; q++) for (let p = ax; p <= bx; p++) fn(q * W + p);
    };
    for (const b of list) each(b, (c) => count[c + 1]++);
    for (let c = 0; c < W * H; c++) count[c + 1] += count[c];
    const items = new Int32Array(count[W * H]), at = count.slice();
    this.box = new Float32Array(B * 7);
    for (let b = 0; b < B; b++) { this.box.set(list[b], b * 7); each(list[b], (c) => { items[at[c]++] = b; }); }
    this.cellAt = count; this.cellItems = items;
  }

  _cell(x, z) {
    const a = Math.floor((x - this.gx0) / CELL), b = Math.floor((z - this.gz0) / CELL);
    return a < 0 || b < 0 || a >= this.gw || b >= this.gh ? -1 : b * this.gw + a;
  }

  /** Is (x, z) within `m` (at most 0.7) of something solid? Returns the height of its top (-1e6 if it hides nothing), or 0. */
  hit(x, z, m = 0) {
    const c = this._cell(x, z);
    if (c < 0) return 0;
    const B = this.box;
    for (let q = this.cellAt[c]; q < this.cellAt[c + 1]; q++) {
      const o = this.cellItems[q] * 7, dx = x - B[o], dz = z - B[o + 1];
      if (Math.abs(dx * B[o + 2] - dz * B[o + 3]) <= B[o + 4] + m && Math.abs(dx * B[o + 3] + dz * B[o + 2]) <= B[o + 5] + m) return B[o + 6] || 1e-6;
    }
    return this.drawn?.hit(x, z, m) ? -1e6 : 0;
  }

  /** Does an upright box (half length hl along its heading, half width hw) touch anything solid? */
  boxHits(x, z, yaw, hl, hw) {
    const c = Math.cos(yaw), s = Math.sin(yaw), B = this.box;
    const rx = Math.abs(s) * hl + Math.abs(c) * hw, rz = Math.abs(c) * hl + Math.abs(s) * hw;
    const a0 = Math.max(0, Math.floor((x - rx - this.gx0) / CELL)), a1 = Math.min(this.gw - 1, Math.floor((x + rx - this.gx0) / CELL));
    const b0 = Math.max(0, Math.floor((z - rz - this.gz0) / CELL)), b1 = Math.min(this.gh - 1, Math.floor((z + rz - this.gz0) / CELL));
    for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
      const k = b * this.gw + a;
      for (let q = this.cellAt[k]; q < this.cellAt[k + 1]; q++) {
        const o = this.cellItems[q] * 7;
        if (boxesTouch(x, z, c, s, hw, hl, B[o], B[o + 1], B[o + 2], B[o + 3], B[o + 4], B[o + 5])) return true;
      }
    }
    return false;
  }

  /** Can somebody walk straight from a to b? */
  walkable(x0, z0, x1, z1) {
    const d = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(d / 0.4);
    for (let k = 1; k <= n; k++) if (this.hit(mix(x0, x1, k / n), mix(z0, z1, k / n), 0.18)) return false;
    return true;
  }

  _lane(g, W, L) {
    const U = this.U, h = new Float32Array(U), win = Math.ceil(L * 0.6 / this.du), room = this.room[g], du = this.du;
    for (let i = 0; i < U; i++) {
      let f = Infinity, bend = 0;
      for (let j = -win; j <= win; j++) { const k = (i + j + U) % U; f = Math.min(f, room[k]); bend = Math.max(bend, cutIn(this.bend[k] * (g ? 1 : -1), this.half[k] + 1)); }
      // the back of a long vehicle cuts the corner
      h[i] = Math.min(f - W / 2 - WALL_GAP - bend * L * L / 5.5, this.half[i] + W / 2 + KERB_GAP);
    }
    for (let p = 0; p < 2; p++) {
      for (let i = 0; i < U; i++) h[i] = Math.min(h[i], h[(i - 1 + U) % U] + LANE_SLOPE * du);
      for (let i = U - 1; i >= 0; i--) h[i] = Math.min(h[i], h[(i + 1) % U] + LANE_SLOPE * du);
    }
    return h;
  }

  wrap(s) { s %= this.len; return s < 0 ? s + this.len : s; }
  /** Shortest signed way along the lap from a to b. */
  gap(a, b) { const d = this.wrap(b - a); return d > this.len / 2 ? d - this.len : d; }

  /** Nearest place on the lap: fills s, lat and dist. `hint` (a sample) keeps the search local. */
  locate(x, z, hint = -1) {
    const n = this.n;
    let best = Infinity, bi = 0;
    if (hint >= 0) for (let k = -14; k <= 14; k++) {
      const i = (hint + k + n) % n, dx = x - this.nx[i], dz = z - this.nz[i], d = dx * dx + dz * dz;
      if (d < best) { best = d; bi = i; }
    }
    if (best > 900) for (let i = 0; i < n; i++) {
      const dx = x - this.nx[i], dz = z - this.nz[i], d = dx * dx + dz * dz;
      if (d < best) { best = d; bi = i; }
    }
    let k = Math.round(this.cum[bi] / this.du) % this.U;
    for (let p = 0; p < 3; p++) {
      const along = (x - this.cx[k]) * -this.uz[k] + (z - this.cz[k]) * this.ux[k];
      const step = clamp(Math.round(along / this.du), -3, 3);
      if (!step) break;
      k = (k + step + this.U) % this.U;
    }
    const along = (x - this.cx[k]) * -this.uz[k] + (z - this.cz[k]) * this.ux[k];
    this.s = this.wrap(k * this.du + clamp(along, -2, 2));
    this.lat = (x - this.cx[k]) * this.ux[k] + (z - this.cz[k]) * this.uz[k];
    this.dist = Math.sqrt(best);
    return bi;
  }

  /** World position of (s, lat): fills x, z, the direction of travel, the side vector and the half width. */
  at(s, lat) {
    const f = this.wrap(s) / this.du, a = Math.floor(f) % this.U, b = (a + 1) % this.U, t = f - Math.floor(f);
    let sx = mix(this.ux[a], this.ux[b], t), sz = mix(this.uz[a], this.uz[b], t);
    const l = Math.sqrt(sx * sx + sz * sz) || 1; sx /= l; sz /= l;
    this.sx = sx; this.sz = sz; this.fx = -sz; this.fz = sx;
    this.hw = mix(this.half[a], this.half[b], t);
    this.x = mix(this.cx[a], this.cx[b], t) + sx * lat;
    this.z = mix(this.cz[a], this.cz[b], t) + sz * lat;
  }
  /** One value of a per-metre table. */
  read(table, s) {
    const f = this.wrap(s) / this.du, a = Math.floor(f) % this.U;
    return mix(table[a], table[(a + 1) % this.U], f - Math.floor(f));
  }
}

/** Curvature of a line `lat` metres inside a bend of curvature k, 0 on the outside of it. */
function cutIn(k, lat) { return k > 0 ? k / Math.max(0.35, 1 - k * lat) : 0; }

/** Two boxes seen from above; (c, s) are cos and sin of the yaw, first the half size along local x, then z. */
function boxesTouch(ax, az, ac, as, ahx, ahz, bx, bz, bc, bs, bhx, bhz) {
  const dx = bx - ax, dz = bz - az;
  const cc = Math.abs(ac * bc + as * bs), cs = Math.abs(ac * bs - as * bc);
  if (Math.abs(dx * ac - dz * as) > ahx + bhx * cc + bhz * cs) return false;
  if (Math.abs(dx * as + dz * ac) > ahz + bhx * cs + bhz * cc) return false;
  if (Math.abs(dx * bc - dz * bs) > bhx + ahx * cc + ahz * cs) return false;
  return Math.abs(dx * bs + dz * bc) <= bhz + ahx * cs + ahz * cc;
}

/** Where the segment enters a box grown by m, as a fraction of its length, or 2. */
function segmentBox(x0, z0, x1, z1, b, m) {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  const ax = (x0 - b.x) * c - (z0 - b.z) * s, az = (x0 - b.x) * s + (z0 - b.z) * c;
  const dx = (x1 - x0) * c - (z1 - z0) * s, dz = (x1 - x0) * s + (z1 - z0) * c;
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 2; k++) {
    const p = k ? az : ax, d = k ? dz : dx, h = (k ? b.halfL : b.halfW) + m;
    if (Math.abs(d) < 1e-6) { if (Math.abs(p) > h) return 2; continue; }
    const u = (-h - p) / d, v = (h - p) / d;
    t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return 2;
  }
  return t0;
}

// ================================================================ vehicles
const CELLS = 1024;        // longest route [m]
const V_IDLE = 0, V_IN = 1, V_PARKED = 2, V_OUT = 3;
const FORE = 11, PAST = 2.4; // places ahead a vehicle looks at; how fast it goes close by people [m/s]
const DECK_Y = 1.13;       // flatbed deck
const DECK_Z = -1.62;      // where a car's middle rests on it

/** Lamps that get a glow around them: [x, y, z, colour 0 blue 1 amber 2 green, flash slot 0 left 1 right 2 centre]. */
const BLUE = 0, AMBER = 1;
const FLEET = ["firePickup", "medicalCar", "rescueTruck", "ambulance", "craneFlatbed", "firePickup", "medicalCar", "rescueTruck", "ambulance", "craneFlatbed"]; // two of everything: a second accident does not wait for the first

class Vehicle {
  constructor(dir, kind, index) {
    const T = dir.T;
    this.dir = dir; this.kind = kind; this.index = index;
    this.spec = vehicleSpec(kind);
    this.lane = this.spec.L > 6.4 ? LANE_TRUCK : LANE_CAR;
    this.W = LANE_W[this.lane];
    this.pivots = vehicleBones(kind);
    const nb = this.spec.bones;
    this.bones = Array.from({ length: nb }, () => { const b = new T.Bone(); b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false; return b; });
    this.mat = createVehicleMaterial(dir.applyWorldAtmosphere, { axles: this.spec });
    this.lamps = this.mat.userData.uLamps.value;
    this.beacon = this.mat.userData.uBeacon.value;
    this.beacon.z = (index * 0.37) % 1; this.turned = ((index * 0.61) % 1 - 0.5) * 0.5; // nobody leaves a vehicle with its wheels dead straight
    this.pose = this.mat.userData.uPose.value;
    this.full = vehicleGeometry(kind, { skinned: true }); this.less = this.full.userData.less ?? this.full; // what is drawn from close by and from afar
    const mesh = this.mesh = new T.SkinnedMesh(this.full, this.mat);
    mesh.name = "Rescue " + kind;
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = true;
    let own = null; // the shadow is drawn from fewer triangles over the same corners
    mesh.onBeforeShadow = (_r, _o, _c, _s, g) => { if (g.userData.shade && !own) { own = g.index; g.index = g.userData.shade; } }; mesh.onAfterShadow = (_r, _o, _c, _s, g) => { if (own) { g.index = own; own = null; } };
    mesh.renderOrder = -1; // glass in it: before smoke, spray and glows
    mesh.visible = false;
    mesh.bind(new T.Skeleton(this.bones, this.bones.map(() => new T.Matrix4())), new T.Matrix4());
    mesh.boundingSphere = new T.Sphere(new T.Vector3(), Math.hypot(this.spec.L, this.spec.W, this.spec.H) / 2 + (this.spec.crane ? 5.5 : 0.6));
    dir.root.add(mesh);
    this.root = new T.Matrix4();   // the ground plane under the wheels
    this.body = new T.Matrix4();   // on its springs
    this.lat = new Float32Array(CELLS);
    this.vlim = new Float32Array(CELLS);
    this.tmp = new Float32Array(CELLS);
    this.keep = new Float64Array(6);
    this.fore = new Float64Array(FORE * 4); this.foreN = 0; this.foreD = 0; // its next places: x, z, sine and cosine of the heading
    this.doors = new Float32Array(4); this.doorT = new Float32Array(4);
    this.wheelY = new Float32Array(4);
    this.block = { on: false, owner: this, x: 0, z: 0, yaw: 0, halfL: this.spec.L / 2, halfW: this.spec.W / 2, s: 0, lat: 0, hs: 0, hl: 0, margin: 0.6 };
    this.crane = { yaw: 0, main: 0, jib: 0, ext: 0, legs: 0, loaded: false, hookYaw: 0, tipX: 0, tipY: 0, tipZ: 0, swX: 0, swZ: 0, swU: 0, swW: 0, lastX: NaN, lastZ: 0, latch: 0, levers: new Float32Array(4), lids: new Float32Array(2) };
    this.clear();
  }

  clear() {
    this.state = V_IDLE; this.scene = null;
    this.trip = (this.trip || 0) + 1; // cargo belongs to one trip even if the vehicle is immediately reused
    this.s = this.sA = this.sB = 0; this.n = 0; this.side = 1;
    this.v = 0; this.a = 0; this.hold = 0; this.t = 0; this.stopT = 0; this.gone = 0;
    this.x = this.y = this.z = 0; this.yaw = 0; this.steer = 0; this.spin = 0; this.yawRate = 0;
    this.rx = this.rz = 0; this.foreN = 0; this.easy = 1e3;
    this.pitch = this.roll = this.heave = 0; this.vp = this.vr = this.vh = 0;
    this.doors.fill(0); this.doorT.fill(0); this.wheelY.fill(0);
    this.ride = this.guest = 0; this.burden = this.load = this.lean = 0; this.aboard = true; this.fade = 0; this.dustT = 0; this.siren = 0; this.rpm = 0; this.crewOut = 0; this.wait = 0; this.look = 0; this.waited = 0; this.fading = false; this.slot = -1;
    this.staged = this.tail = this.patient = this.solemn = this.calm = false; // played by rescue-medical.js: back doors, somebody on board, no hurry any more
    const c = this.crane; c.yaw = c.main = c.jib = c.ext = c.legs = c.hookYaw = c.swX = c.swZ = c.swU = c.swW = 0; c.lastX = NaN; c.loaded = false; c.latch = 0; c.levers.fill(0); c.lids.fill(0);
    this.inset = 0; this.lock = false; this.stuck = 0; this.hitS = this.stopS = Infinity; this.known = 0; this.roundT = 0; this.barred = 0;
    this.latEnd = NaN; this.nose = 0; this.vEnd = 0; this.near = 0;
    this.block.on = false;
    this.mesh.visible = false;
    this.lamps.set(0, 0, 0, 0); this.beacon.x = 0; this.beacon.y = 0; this.beacon.w = 0;
  }

  /**
   * Lay a route from sA to sB (metres of arc length for the middle of the vehicle) along one verge, round everything
   * that stands in the way. lat0 is where it is now (NaN: in its lane), latEnd where it must stop (NaN: in its
   * lane), nose turns the front toward the road over the last metres. Returns false if there is no way through.
   */
  layRoute(sA, sB, side, lat0, latEnd, nose, vEnd, near) {
    const P = this.dir.plan, S = this.spec, lat = this.lat, lo = this.tmp, du = P.du, W = S.W;
    const n = this.n = Math.min(CELLS, Math.ceil((sB - sA) / du) + 1);
    if (n < 4) return false;
    this.sA = sA; this.sB = sA + (n - 1) * du; this.side = side;
    this.latEnd = latEnd; this.nose = nose; this.vEnd = vEnd; this.near = near;
    const g = side > 0 ? 1 : 0, lane = P.lanes[g][this.lane], room = P.room[g], U = P.U;
    const k0 = Math.floor(P.wrap(sA + S.axF) / du), cell = (k) => (k0 + k) % U;
    for (let k = 0; k < n; k++) { lat[k] = lane[(k0 + k) % U] - this.inset; lo[k] = -1e9; }
    const blocks = this.dir.blocks;
    for (let b = 0; b < blocks.length; b++) {
      const o = blocks[b];
      if (!o.on || o.owner === this) continue;
      const mid = P.gap(sA, o.s), reach = o.hs + S.L / 2 + 2.5;
      const a = Math.max(0, Math.floor((mid - reach) / du)), z = Math.min(n - 1, Math.ceil((mid + reach) / du));
      if (a > z || mid - o.hs - S.L / 2 - 0.6 > (n - 1) * du) continue; // stops short of it
      // Pass on the road side, clear of the people working behind it; behind it only if the road side is shut
      const inner = side * o.lat - o.hl, outer = side * o.lat + o.hl, hw = P.half[cell((a + z) >> 1)];
      const cut = cutIn(P.bend[cell((a + z) >> 1)] * side, Math.max(0, inner - 2)) * S.L * S.L / 5.5;
      const m = Math.min(o.margin, Math.max(0.6, inner + hw - W - 0.8)) + cut, inside = inner - m - W / 2 > -hw + W / 2 + 0.2;
      let clear = true;
      for (let k = a; k <= z; k++) {
        if (lat[k] - W / 2 < outer + 0.4) clear = false;
        if (!inside && room[cell(k)] < outer + W + 0.8) return false;
      }
      if (clear) continue;
      for (let k = a; k <= z; k++) {
        if (inside) lat[k] = Math.min(lat[k], inner - m - W / 2);
        else { lo[k] = Math.max(lo[k], outer + 0.4 + W / 2); lat[k] = Math.max(lat[k], lo[k]); }
      }
    }
    if (latEnd === latEnd) for (let k = Math.max(0, n - 1 - Math.ceil(6 / du)); k < n; k++) lat[k] = lo[k] = latEnd;
    if (lat0 === lat0) lat[0] = lo[0] = lat0;
    for (let p = 0; p < 2; p++) {
      for (let k = 1; k < n; k++) { const m = this._slope(sA + k * du, near) * du; lat[k] = Math.min(lat[k], lat[k - 1] + m); lo[k] = Math.max(lo[k], lo[k - 1] - m); }
      for (let k = n - 2; k >= 0; k--) { const m = this._slope(sA + k * du, near) * du; lat[k] = Math.min(lat[k], lat[k + 1] + m); lo[k] = Math.max(lo[k], lo[k + 1] - m); }
    }
    for (let k = 0; k < n; k++) lat[k] = Math.max(lat[k], lo[k]);
    // Steering wheels turn smoothly: round off the kinks
    for (let p = 0; p < 3; p++) {
      let prev = lat[0];
      for (let k = 1; k < n - 1; k++) { const c = lat[k]; lat[k] = (prev + c * 2 + lat[k + 1]) / 4; prev = c; }
    }
    if (nose) for (let k = Math.max(0, n - 9); k < n; k++) { const u = (k - (n - 9)) / 8; lat[k] -= nose * u * u; }

    const vl = this.vlim, kap = (k) => P.bend[cell(k)] * side;
    for (let k = 0; k < n; k++) {
      const a = Math.max(0, k - 2), b = Math.min(n - 1, k + 2), m = (a + b) >> 1;
      const c = (lat[a] - 2 * lat[m] + lat[b]) / Math.max(1, ((b - a) / 2 * du) ** 2);
      const bend = Math.abs(kap(k) / Math.max(0.3, 1 - kap(k) * lat[k]) + c);
      let v = Math.min(this.solemn ? 8 : this.calm ? 12.5 : S.vmax, Math.sqrt(S.ayMax / Math.max(1e-4, bend)));
      const d = Math.abs(sA + k * du - near); // slow past people at work
      if (d < 38) v = Math.min(v, 6.5 + Math.max(0, d - 12) * 0.45);
      vl[k] = v;
    }
    vl[n - 1] = Math.min(vl[n - 1], vEnd);
    for (let k = n - 2; k >= 0; k--) vl[k] = Math.min(vl[k], Math.sqrt(vl[k + 1] * vl[k + 1] + 2 * S.brake * 0.72 * du));
    return true;
  }

  /** Sideways metres per metre: full lock pulling out of a parking place, brisk round the scene, gentle elsewhere. */
  _slope(s, near) { return this.lock && s - this.sA < 13 ? 0.52 : Math.abs(s - near) < 40 ? 0.27 : LANE_SLOPE; }

  latAt(s) {
    const f = clamp((s - this.sA) / this.dir.plan.du, 0, this.n - 1.001), k = Math.floor(f);
    return mix(this.lat[k], this.lat[k + 1], f - k);
  }

  /** Put the vehicle at distance s along its route, straight behind its own front wheels. */
  place(s) {
    const P = this.dir.plan, S = this.spec, wb = S.axF - S.axR;
    this.s = s;
    P.at(s + S.axF, this.side * this.latAt(s));
    const fx = P.x, fz = P.z;
    P.at(s + S.axR, this.side * this.latAt(s - wb));
    const d = Math.hypot(fx - P.x, fz - P.z) || 1;
    this.rx = fx - (fx - P.x) / d * wb; this.rz = fz - (fz - P.z) / d * wb;
    this._pose(fx, fz);
    this.yawRate = 0;
  }

  /** Front wheels on the route, rear wheels trailing. */
  _roll(ds) {
    const P = this.dir.plan, S = this.spec, wb = S.axF - S.axR, steps = Math.max(1, Math.ceil(ds / 0.6));
    for (let k = 1; k <= steps; k++) {
      const s = this.s + ds * k / steps;
      P.at(s + S.axF, this.side * this.latAt(s));
      const dx = P.x - this.rx, dz = P.z - this.rz, d = Math.sqrt(dx * dx + dz * dz) || 1;
      this.rx = P.x - dx / d * wb; this.rz = P.z - dz / d * wb;
    }
    this.s += ds;
    this._pose(P.x, P.z);
  }
  /** Where its body will be over the next metres of the route. In a bend the nose, or the tail, comes out well beyond the lane. */
  foresee() {
    const P = this.dir.plan, S = this.spec, wb = S.axF - S.axR, t = -S.axR / wb, F = this.fore, e = this.foreD = 0.3 + this.v * 0.1;
    let x = this.rx, z = this.rz, n = 1;
    F[0] = this.x; F[1] = this.z; F[2] = Math.sin(this.yaw); F[3] = Math.cos(this.yaw);
    for (; n < FORE && this.s + (n - 1) * e < this.sB; n++) {
      const s = Math.min(this.sB, this.s + n * e), q = n * 4;
      P.at(s + S.axF, this.side * this.latAt(s));
      const dx = P.x - x, dz = P.z - z, d = Math.sqrt(dx * dx + dz * dz) || 1;
      x = P.x - dx / d * wb; z = P.z - dz / d * wb;
      F[q] = x + dx / d * wb * t; F[q + 1] = z + dz / d * wb * t; F[q + 2] = dx / d; F[q + 3] = dz / d;
    }
    this.foreN = n;
  }
  /** Metres until some part of it comes closer than `m` to a place, and closer than now; 1000 if it does not. Where: _fk, on which side: _fb, by how much: _fc. */
  reaches(x, z, m) {
    const F = this.fore, hl = this.spec.L / 2, hw = this.spec.W / 2, D = this.dir;
    let now = 0;
    for (let k = 0; k < this.foreN; k++) {
      const q = k * 4, dx = x - F[q], dz = z - F[q + 1], a = Math.abs(dx * F[q + 2] + dz * F[q + 3]) - hl, b = dx * F[q + 3] - dz * F[q + 2], c = Math.max(a, Math.abs(b) - hw);
      if (!k) { now = c; if (c > 32) return 1e3; continue; }
      if (c < m && c < now - 0.03) { D._fk = q; D._fb = b < 0 ? -1 : 1; D._fc = Math.abs(b) - hw; return Math.max(0, (k - 1) * this.foreD - 0.2); }
    }
    return 1e3;
  }
  _pose(fx, fz) {
    const S = this.spec, wb = S.axF - S.axR;
    this.yaw = Math.atan2(fx - this.rx, fz - this.rz);
    const t = -S.axR / wb;
    this.x = this.rx + (fx - this.rx) * t; this.z = this.rz + (fz - this.rz) * t;
  }

  /** Drive the last (or first) `span` metres without drawing: does the body stay clear of everything? Leaves the end pose in endX/endZ/endYaw. */
  tryRoute(from, span) {
    const P = this.dir.plan, S = this.spec, b = this.dir.blocks, hl = S.L / 2, hw = S.W / 2;
    const keep = this.keep; keep[0] = this.s; keep[1] = this.x; keep[2] = this.z; keep[3] = this.yaw; keep[4] = this.rx; keep[5] = this.rz;
    const a = clamp(from, this.sA, this.sB);
    if (from > this.sA || this.state === V_IDLE) this.place(a);
    let ok = true;
    const c = this.block;
    for (let d = 0; ok && d <= span && this.s < this.sB - 0.01; d += 0.75) {
      this._roll(Math.min(0.75, this.sB - this.s));
      if (P.boxHits(this.x, this.z, this.yaw, hl, hw)) ok = false;
      const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
      for (let k = 0; ok && k < b.length; k++) {
        const o = b[k];
        if (o.on && o !== c && boxesTouch(this.x, this.z, cy, sy, hw + 0.12, hl + 0.12, o.x, o.z, Math.cos(o.yaw), Math.sin(o.yaw), o.halfW, o.halfL)) ok = false;
      }
    }
    this.endX = this.x; this.endZ = this.z; this.endYaw = this.yaw; this.hitS = ok ? Infinity : this.s;
    this.s = keep[0]; this.x = keep[1]; this.z = keep[2]; this.yaw = keep[3]; this.rx = keep[4]; this.rz = keep[5];
    return ok;
  }

  start(state) {
    this.state = state; this.t = 0; this.stopT = 0; this.gone = 0; this.waited = 0;
    this.mesh.visible = true;
    const k = clamp(Math.floor((this.s - this.sA) / this.dir.plan.du), 0, this.n - 1);
    if (state === V_IN) { // its parking place is taken from now on
      const b = this.block;
      this.v = this.vlim[k] * 0.75;
      b.x = this.endX; b.z = this.endZ; b.yaw = this.endYaw; b.on = true; this.dir._span(b);
    }
    this.stopS = Infinity; this.known = this.dir._moved;
    this._ground(); this._springsRest();
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    const S = this.spec, D = this.dir;
    this.t += dt;
    if (this.state === V_IN || this.state === V_OUT) {
      const P = D.plan, f = clamp((this.s - this.sA) / P.du, 0, this.n - 1.001), k = Math.floor(f);
      let want = mix(this.vlim[k], this.vlim[k + 1], f - k);
      const left = this.sB - this.s;
      if (this.state === V_IN) want = Math.max(want, Math.min(0.9, 0.25 + left * 0.8));
      const stop = D.roomAhead(this);
      if (stop < 60) { const w = Math.sqrt(2 * S.brake * 0.8 * Math.max(0, stop - 0.8)); if (w < want) want = w; }
      if (this.easy < want) want = this.easy;
      const acc = clamp((want - this.v) / 0.30, -S.brake * 1.15, S.accel);
      this.a += (acc - this.a) * Math.min(1, dt * 7);
      this.v = Math.max(0, this.v + this.a * dt);
      if (want < 0.02 && this.v < 0.12) { this.v = 0; this.a *= 0.5; }
      const yaw0 = this.yaw, ds = Math.min(this.v * dt, Math.max(0, left));
      if (ds > 0) this._roll(ds);
      this.yawRate += (wrapPi(this.yaw - yaw0) / Math.max(1e-3, dt) - this.yawRate) * Math.min(1, dt * 9);
      this.spin = (this.spin + ds / S.wheelR) % (Math.PI * 2);
      P.at(this.s + S.axF + 0.9, this.side * this.latAt(this.s + 0.9));
      const ax = P.x - this.x - Math.sin(this.yaw) * S.axF, az = P.z - this.z - Math.cos(this.yaw) * S.axF;
      const st = ds > 1e-4 || this.v > 0.05 ? clamp(wrapPi(Math.atan2(ax, az) - this.yaw), -0.6, 0.6) : this.steer;
      this.steer += (st + (this.state === V_IN && left < 1.6 ? this.turned * (1 - left / 1.6) : 0) - this.steer) * Math.min(1, dt * 6);
      this.gone += ds;
      if (ds > 0) this._ground();
      if (this.state === V_IN && left < 0.06) {
        this.state = V_PARKED; this.v = 0; this.stopT = 0; D.syncBlock(this); this.block.on = true;
      }
      this._dust(dt);
    } else { this.stopT += dt; this.v = 0; this.a *= Math.exp(-6 * dt); this.yawRate = 0; }

    // springs: nose down under braking, body leaning out of the corner
    const w = S.spring * Math.PI * 2, n = Math.max(1, Math.ceil(dt / 0.012)), h = dt / n;
    const rough = Math.min(1, this.v / 9) * (this.offRoad ? 1 : 0.25);
    // a car on the deck presses the tail down, the boom with a load leans the truck its way; two people who get out let the springs up
    this.load += (this.burden - this.load) * Math.min(1, dt * 1.6);
    const C = this.crane; this.lean = S.crane && C.legs > 0 ? clamp(((C.tipX - this.x) * Math.cos(this.yaw) - (C.tipZ - this.z) * Math.sin(this.yaw)) / 6, -1, 1) * (C.loaded ? 0.012 : 0.004) : 0;
    if (!this.crewOut !== this.aboard) { this.aboard = !this.crewOut; const m = (this.aboard ? -1 : 1) * 160 / S.mass; this.vh += m; this.vr -= m * 0.5; }
    const tp = -this.a * 0.0115 * S.roll - 0.007 * this.load + rough * 0.0045 * Math.sin(this.s * 1.7), tr = this.v * this.yawRate * 0.012 * S.roll - this.lean + rough * 0.006 * Math.sin(this.s * 1.13 + 1);
    const th = rough * 0.010 * Math.sin(this.s * 2.3 + 2) - 0.022 * this.load;
    for (let k = 0; k < n; k++) {
      this.vp += (w * w * (tp - this.pitch) - 0.8 * w * this.vp) * h; this.pitch += this.vp * h;
      this.vr += (w * w * (tr - this.roll) - 0.8 * w * this.vr) * h; this.roll += this.vr * h;
      this.vh += (w * w * (th - this.heave) - 0.9 * w * this.vh) * h; this.heave += this.vh * h;
    }
    this.pitch = clamp(this.pitch, -0.09, 0.09); this.roll = clamp(this.roll, -0.10, 0.10);
    for (let k = 0; k < 4; k++) this.doors[k] += clamp(this.doorT[k] - this.doors[k], -dt / 0.75, dt / OPEN_TIME);
    this._lights(dt);
    this._skin();
  }

  _dust(dt) {
    if (!this.offRoad || this.v < 7) return;
    this.dustT -= dt;
    if (this.dustT > 0) return;
    this.dustT = 0.13;
    const p = this.dir._v0, cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), S = this.spec, x = this.gone * 7 % 2 < 1 ? 0.7 : -0.7;
    p.set(this.x + cy * x + sy * (S.axR - 0.3), this.y + 0.05, this.z - sy * x + cy * (S.axR - 0.3));
    this.dir.effects?.emitBounceDust?.(p, undefined, clamp(this.v / 26, 0.2, 0.6));
  }

  _springsRest() { this.pitch = this.roll = this.heave = this.vp = this.vr = this.vh = 0; }

  /** Plane through the four contact patches; each wheel keeps what is left over. */
  _ground() {
    const S = this.spec, g = this.dir.ground, cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), t = S.track / 2, w = this.wheelY;
    for (let k = 0; k < 4; k++) {
      const x = k & 1 ? -t : t, z = k < 2 ? S.axF : S.axR;
      const y = g(this.x + cy * x + sy * z, this.z - sy * x + cy * z);
      w[k] = Number.isFinite(y) ? y : this.y;
    }
    const front = (w[0] + w[1]) / 2, rear = (w[2] + w[3]) / 2, left = (w[0] + w[2]) / 2, right = (w[1] + w[3]) / 2, wb = S.axF - S.axR;
    const gp = Math.atan2(front - rear, wb), gr = Math.atan2(left - right, S.track);
    this.y = mix(rear, front, -S.axR / wb);
    this.groundPitch = gp; this.groundRoll = gr;
    // twist, shared by all four
    const tw = ((w[0] - w[1]) - (w[2] - w[3])) / 4;
    w[0] = clamp(tw, -0.09, 0.09); w[1] = -w[0]; w[2] = -w[0]; w[3] = w[0];
    this.offRoad = this.latAt(this.s) - S.W / 2 > this.dir.plan.read(this.dir.plan.half, this.s) - 0.5;
    // root matrix: columns left, up, forward
    const e = this.root.elements, cp = Math.cos(gp), sp = Math.sin(gp);
    const fx = sy * cp, fy = sp, fz = cy * cp;
    let lx = cy * Math.cos(gr), ly = Math.sin(gr), lz = -sy * Math.cos(gr);
    const d = lx * fx + ly * fy + lz * fz; lx -= fx * d; ly -= fy * d; lz -= fz * d;
    const l = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1; lx /= l; ly /= l; lz /= l;
    e[0] = lx; e[1] = ly; e[2] = lz; e[3] = 0;
    e[4] = fy * lz - fz * ly; e[5] = fz * lx - fx * lz; e[6] = fx * ly - fy * lx; e[7] = 0;
    e[8] = fx; e[9] = fy; e[10] = fz; e[11] = 0;
    e[12] = this.x; e[13] = this.y; e[14] = this.z; e[15] = 1;
  }

  _lights(dt) {
    const moving = this.state === V_IN || this.state === V_OUT, D = this.dir;
    const night = D.night;
    this.lamps.x = mix(this.lamps.x, moving ? 0.55 + 0.45 * night : 0.18 + 0.47 * night, Math.min(1, dt * 6));
    this.lamps.y = mix(this.lamps.y, moving && this.a < -0.8 ? 1 : this.state === V_PARKED && this.stopT < 1 ? 1 : 0.12 + 0.25 * night, Math.min(1, dt * 14));
    this.lamps.w = mix(this.lamps.w, this.state === V_PARKED && night > 0.25 ? 1 : 0, Math.min(1, dt * 2));
    const parked = this.state === V_PARKED && this.stopT > 2.5;
    this.beacon.x = this.solemn ? Math.max(0, this.beacon.x - dt * 0.6) : this.state === V_OUT && !this.patient ? mix(this.beacon.x, 0.5, Math.min(1, dt)) : 1;
    this.beacon.y = this.kind === "craneFlatbed" || parked || this.state === V_OUT && !this.patient ? Math.min(1, this.beacon.y + dt) : Math.max(0, this.beacon.y - dt * 2);
    this.beacon.w = this.fade;
    // seats empty while the crew is out; the lockers open once they work
    this.pose.x = this.crewOut && this.state === V_PARKED ? 0 : 1;
    this.pose.y = mix(this.pose.y, this.crewOut && this.state === V_PARKED ? 1 : 0, Math.min(1, dt * 1.6));
  }

  /** Every bone from the root down. */
  _skin() {
    const S = this.spec, B = this.bones, pv = this.pivots, w = this.wheelY;
    // body: turns about a point a little above the axles
    A[0] = this.pitch; A[1] = 0; A[2] = this.roll; A[3] = 0; A[4] = this.heave; A[5] = 0;
    this._joint(this.body, this.root, SPRING_AT);
    B[0].matrixWorld.copy(this.body);
    for (let k = 0; k < 4; k++) {
      A[0] = this.spin; A[1] = k < 2 ? this.steer : 0; A[2] = 0; A[3] = 0; A[4] = w[k]; A[5] = 0;
      this._joint(B[1 + k].matrixWorld, this.root, pv[1 + k]);
    }
    for (let k = 0; k < 4; k++) this.poseDoor(k);
    if (S.crane) this._skinCrane();
    const c = this.mesh.boundingSphere.center;
    c.x = this.x; c.y = this.y + S.H / 2; c.z = this.z;
  }
  /** The crowd can move a door before the vehicle update. Pose just
   * that leaf so a glove uses the same hinge angle as the renderer. */
  poseDoor(k) {
    const d = this.doors[k];
    const angle = k > 1 && this.tail ? TAIL_OPEN : this.spec.crane ? DOOR_WIDE : DOOR_OPEN;
    A[0] = A[2] = A[3] = A[4] = A[5] = 0;
    A[1] = (k & 1 ? 1 : -1) * angle * d * d * (3 - 2 * d);
    this._joint(this.bones[5 + k].matrixWorld, this.body, this.pivots[5 + k]);
  }
  /** out = parent, turned about pivot p by the angles in A[0..2] and moved by A[3..5]. */
  _joint(out, parent, p) { out.multiplyMatrices(parent, turn(this.dir._m0, p)); }

  _skinCrane() {
    const C = this.crane, B = this.bones, K = this.spec.crane, pv = this.pivots, tip = K.tip, m = this.dir._m0;
    // outriggers: out on their beam, then down to the ground (the bone stretches below the beam)
    const out = 0.42 * smooth(C.legs * 2), k = 1 + 1.33 * smooth(C.legs * 2 - 1);
    A[0] = A[1] = A[2] = A[5] = 0; A[4] = 0.80 * (1 - k);
    for (let q = 0; q < 2; q++) {
      A[3] = q ? -out : out;
      turn(m, pv[0]); m.elements[5] = k;
      B[9 + q].matrixWorld.multiplyMatrices(this.body, m);
    }
    A[3] = A[4] = 0;
    A[1] = C.yaw; this._joint(B[11].matrixWorld, this.body, pv[11]); A[1] = 0;
    A[0] = C.main; this._joint(B[12].matrixWorld, B[11].matrixWorld, K.shoulder);
    A[0] = C.jib; this._joint(B[13].matrixWorld, B[12].matrixWorld, K.elbow);
    A[0] = 0; A[5] = -C.ext / 2; this._joint(B[14].matrixWorld, B[13].matrixWorld, pv[0]);
    A[5] = -C.ext; this._joint(B[15].matrixWorld, B[13].matrixWorld, pv[0]);
    // hook: hangs plumb from the boom tip
    const e = B[15].matrixWorld.elements;
    const tx = e[0] * tip[0] + e[4] * tip[1] + e[8] * tip[2] + e[12], ty = e[1] * tip[0] + e[5] * tip[1] + e[9] * tip[2] + e[13], tz = e[2] * tip[0] + e[6] * tip[1] + e[10] * tip[2] + e[14];
    C.tipX = tx; C.tipY = ty; C.tipZ = tz;
    const yaw = C.loaded ? C.hookYaw : this.yaw + C.yaw;
    A[1] = yaw; A[3] = tx - tip[0]; A[4] = ty - tip[1]; A[5] = tz - tip[2];
    A[0] = -(C.swX * Math.sin(yaw) + C.swZ * Math.cos(yaw)) / 2.2; A[2] = (C.swX * Math.cos(yaw) - C.swZ * Math.sin(yaw)) / 2.2; // in line with the ropes
    turn(B[16].matrixWorld, tip); A[0] = A[2] = 0;
    A[2] = C.latch * 0.9; A[0] = A[1] = A[3] = A[4] = A[5] = 0; this._joint(B[17].matrixWorld, B[16].matrixWorld, pv[17]); A[2] = 0; // the latch
    for (let k = 0; k < 4; k++) { const e = turn(m, pv[0]).elements; e[4] = Math.tan(C.levers[k] * 0.34); e[12] = -e[4] * K.stand.y; B[18 + k].matrixWorld.multiplyMatrices(this.body, m); } // linked across the truck: pushed in on one side they come out on the other
    for (let k = 0; k < 2; k++) { A[2] = (k ? -1 : 1) * 1.9 * smooth(C.lids[k]); this._joint(B[22 + k].matrixWorld, this.body, pv[22 + k]); } A[2] = 0;
  }

  /** Vehicle space to world, on the sprung body. */
  toWorld(out, x, y, z) {
    const e = this.body.elements;
    return out.set(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
  }

  /** Swing the boom so that its tip is `up` above the shoulder at `reach` from the column. */
  aimCrane(reach, up) {
    const C = this.crane, K = this.spec.crane, a = K.main, b0 = K.elbow[2] - K.tip[2];
    let pitch = mix(1.15, 0.42, clamp((reach - 1.6) / 6, 0, 1));
    let ex = 0, len = 0, ang = 0;
    for (let k = 0; k < 6; k++) {
      const px = a * Math.cos(pitch), py = a * Math.sin(pitch), dx = reach - px, dy = up - py;
      len = Math.sqrt(dx * dx + dy * dy); ang = Math.atan2(dy, dx); ex = len - b0;
      if (ex >= 0 && ex <= K.ext * 2) break;
      pitch += ex < 0 ? 0.13 : -0.10; // too folded: lift the main boom; too far: lay it down
    }
    C.main = pitch; C.jib = ang - pitch; C.ext = clamp(ex, 0, K.ext * 2);
  }
}

/** Free metres before (x, z) if it lies within `wide` of the vehicle's path, less `gap`. */
function inFront(v, sy, cy, x, z, wide, gap) {
  const dx = x - v.x, dz = z - v.z, f = dx * sy + dz * cy;
  return f > 0 && f < 20 && Math.abs(dx * cy - dz * sy) < wide ? Math.max(0, f - gap) : 1e3;
}

/** One step of what hangs from the boom tip: a pendulum of length `len` whose upper end moves. C.swX, C.swZ is how far it hangs out. */
function swing(C, len, drag, free, dt) {
  if (!(dt > 0)) return;
  if (!(Math.abs(C.tipX - C.lastX) < 1 && Math.abs(C.tipZ - C.lastZ) < 1)) { C.lastX = C.tipX; C.lastZ = C.tipZ; }
  const T = Math.min(dt, 0.1), n = Math.max(1, Math.ceil(T / 0.01)), h = T / n, vx = (C.tipX - C.lastX) / T, vz = (C.tipZ - C.lastZ) / T, w = G / len * free;
  C.lastX = C.tipX; C.lastZ = C.tipZ;
  for (let i = 0; i < n; i++) { // swU, swW: speed of the load itself; the drag is against the air and the hands on the guide line
    C.swU += (-w * C.swX - drag * (C.swU - vx * 0.5)) * h; C.swW += (-w * C.swZ - drag * (C.swW - vz * 0.5)) * h;
    C.swX += (C.swU - vx) * h; C.swZ += (C.swW - vz) * h;
  }
  const r = Math.hypot(C.swX, C.swZ); if (r > 0.45) { C.swX *= 0.45 / r; C.swZ *= 0.45 / r; C.swU = mix(vx, C.swU, 0.5); C.swW = mix(vz, C.swW, 0.5); }
}

const A = new Float64Array(6); // angles about x, y, z, then a shift; handed over here because boxed numbers are garbage
const SPRING_AT = [0, 0.42, 0];
/** out = shift · T(p) · Ry · Rx · Rz · T(-p), with the angles and the shift from A, written straight into a Matrix4. */
function turn(out, p) {
  const e = out.elements, cx = Math.cos(A[0]), sx = Math.sin(A[0]), cy = Math.cos(A[1]), sy = Math.sin(A[1]), cz = Math.cos(A[2]), sz = Math.sin(A[2]);
  e[0] = cy * cz + sy * sx * sz; e[1] = cx * sz; e[2] = -sy * cz + cy * sx * sz; e[3] = 0;
  e[4] = -cy * sz + sy * sx * cz; e[5] = cx * cz; e[6] = sy * sz + cy * sx * cz; e[7] = 0;
  e[8] = sy * cx; e[9] = -sx; e[10] = cy * cx; e[11] = 0;
  e[12] = p[0] + A[3] - (e[0] * p[0] + e[4] * p[1] + e[8] * p[2]);
  e[13] = p[1] + A[4] - (e[1] * p[0] + e[5] * p[1] + e[9] * p[2]);
  e[14] = p[2] + A[5] - (e[2] * p[0] + e[6] * p[1] + e[10] * p[2]);
  e[15] = 1;
  return out;
}

// ================================================================ crews
// Jobs, in the order they are filled. Vehicles bring their own people; marshals come on foot.
const SOFT = 4.5; // and how early they start to brake for something they see coming [m/s2]
const HARD = 8; // how hard people brake, set off and swerve on foot [m/s2]
const J_M1 = 0, J_M2 = 1, J_F1 = 2, J_F2 = 3, J_D1 = 4, J_D2 = 5, J_T1 = 6, J_T2 = 7, J_T3 = 8, J_A1 = 9, J_A2 = 10, J_R1 = 11, J_R2 = 12;
const J_M3 = 13, J_D3 = 14, J_T4 = 15, J_T5 = 16, J_T6 = 17, J_RC = 18; // the flag, the driver of the medical car, the doctor, a helper and the leader of the extrication team, the Rescue Chief
const NJOB = 19;
const JOB_ROLE = ["MARSHAL", "MARSHAL", "FIRE", "FIRE", "MEDIC", "MEDIC", "RECOVERY", "RECOVERY", "RECOVERY", "MEDIC", "MEDIC", "RECOVERY", "RECOVERY", "MARSHAL", "MEDIC", "MEDIC", "RECOVERY", "RECOVERY", "FIRE"];
/**
 * FIA Sporting Code, Appendix H (2026). Medical car: a driver, the FIA doctor and a local one who treats (2.8.3.2). Extrication: six
 * people in one vehicle, one of them the leader, and a doctor with them (Supplement 7). The Rescue Chief directs everybody but the doctors and
 * is the first at the scene (2.8.2.4, 2.8.3.2), so he comes with the fire crew. At once from the post: two marshals with an extinguisher each
 * (2.6.3.1) and the flag. Two extrication teams on a circuit (2.8.3.3), two ambulances (2.8.3.5). The rest is not laid down there.
 */
const CREW_OF = { firePickup: [J_F1, J_F2, J_RC], medicalCar: [J_D1, J_D2, J_D3], rescueTruck: [J_T1, J_T2, J_T3, J_T4, J_T5, J_T6], ambulance: [J_A1, J_A2], craneFlatbed: [J_R1, J_R2] };
const TUCK = 0.32; // knees of somebody on the bench of the truck [rad]
const DOCTORS = [J_D1, J_D2, J_T4, J_A1];
const MAX_CREW = 38; // two accidents with everybody there: 3 marshals and 16 in the vehicles each

// What they can be busy with
const T_NONE = -1, T_WAIT = 0, T_HOME = 1, T_FIRE = 2, T_LOOK = 3, T_GUARD = 4, T_TEND = 5, T_CUT = 6, T_SCREEN = 7, T_PUSH = 8, T_STRAP = 9, T_FLAG = 10, T_CONTROL = 11, T_SWEEP = 12, T_HOST = 13, T_ASIDE = 14, T_ERRAND = 15;
// Places round the wreck: angles from the nose [rad], or metres along the car
const LOOK_AT = [0.75, 0.95, 0.55, -0.75, 1.2, 0.2], GUARD_AT = [2.1, 1.8, 2.5, 2.9, 2.3, 1.6, 2.7, 3.1], TEND_Z = [0.05, 0.35, -0.3, 0.6], PUSH_Z = [0.55, -0.45, 1.5, -1.4, 0.05, 1.0, -0.9, 0.3, -1.1, 1.25, -0.2, 1.75],
  FIRE_FAN = [0, 0.62, -0.62, 1.24, -1.24, 1.86, -1.86, 2.48, -2.48, 3.1], HOST_AT = [1.7, 2.2, 1.2, 2.7, 0.8, 0.5, 3.1, 0.2];
/** Where the loose group stands, by job: metres along the road from the wreck, and out from it. */
const WAIT_AT = [[3.4, 1.8], [-3.6, 1.8], [-3.0, 1.6], [-4.3, 2.0], [4.4, 2.0], [5.4, 2.2], [-5.4, 1.6], [-6.2, 2.2], [-4.9, 2.6], [6.2, 1.8], [7.0, 2.2], [-2.6, 2.6], [-3.4, 2.8], [5, 2.4], [4.4, 2.8], [5.8, 2.8], [6.6, 1.6], [7.6, 2.8], [-4.4, 3.2]];
/** Hands on the car: height and half spread of the palms, how far ahead at most, how far they lean, how much the knees bend. */
const GRIP = [{ high: 1.0, wide: 0.17, far: 0.84, lean: 0.35, bend: 0.12 }, { high: 0.9, wide: 0.24, far: 0.72, lean: 0.15, bend: 0.22 }, { high: 1.05, wide: 0.16, far: 0.86, lean: 0.35, bend: 0.12 },
  { high: 1.02, wide: 0.21, far: 0.96, lean: 0.30, bend: 0, push: true }];
/** Room to book for each way of standing [m]. */
const ROOM = { stand: 0.32, talk: 0.36, hips: 0.38, reach: 0.46, push: 0.4, cut: 0.46, kneel: 0.5, sweep: 0.72, screen: 0.8, flag: 0.7 };
/** How far the doors of a vehicle swing [rad]. The step of the crane truck lies right behind the hinge: its doors open wider. */
const BY = { yaw: 0, side: 1 };
export const DOOR_OPEN = 1.22, DOOR_WIDE = 1.5;
const TAIL_OPEN = 2.45, OPEN_TIME = .55, RELEASE_LATCH = .91;
const ROOF_HAND = [0.705, 1.75]; // edge of the medical car's roof over its rear doors: where a hand goes
const DOOR_CLEAR = [0.92, 1.24]; // clear of the open leaf: out from the side of the body, back from the hinge [m]
/** Mirrors: how far out, how far forward and how high on the vehicle [m]. */
const MIRROR = { firePickup: [1.14, 0.83, 1.3], medicalCar: [1.16, 0.86, 1.2], ambulance: [1.32, 1.88, 1.6], rescueTruck: [1.32, 2.10, 1.6], craneFlatbed: [1.41, 4.08, 1.9] };
const AROUND = 4.2; // so far from the car those without a task wait while the crane works [m]
const STEP_IN = 0.46, HANDS_UP = 0.3, BAG_OUT = 0.53; // how far along the car they come up to it [m]; hands off it before they turn away [s]
const doorFeet = new Float64Array(10), O12 = new Float64Array(12), O13 = new Float64Array(12);
const W = new Float64Array(8), O2 = new Float64Array(2), O3 = new Float64Array(3), O4 = new Float64Array(5), O8 = new Float64Array(8), LEVEL = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });
const C_FREE = 0, C_SEAT = 1, C_OUT = 2, C_WORK = 3, C_BACK = 4, C_IN = 5;
const WATCH = [0.25, 0.2, 0.15, 0.2, 0, 0, 0, 0, 0, 0.3, 0.3, 0.1, 0.1, 0.1, 0.1, 0.3, 0.1, 0.1, 0.1];

class Crew {
  constructor(id) { this.id = id; this.way = new Float64Array(24); this.P = new Float64Array(20); this.on = new Float64Array(6); this.clear(); }
  clear() {
    this.h = -1; this.phase = C_FREE; this.job = -1; this.scene = null; this.veh = null; this.door = 0; this.scale = 1;
    this.act = ""; this.prop = ""; this.cabBag = false; this.cabGrip = null; this.latch = null; this.homeX = this.homeZ = 0;
    // where they are, and where the road is from there
    this.px = this.py = this.pz = 0; this.yaw = this.face = 0; this.v = this.now = 0; this.moving = false; this.hint = -1; this.s = this.lat = this.vl = 0;
    // where they are going
    this.x = this.z = this.goal = 0; this.rest = 0; this.restOf = -1; this.tuck = 0; this.speed = 1.5; this.near = false; this.gait = 0; this.leg = 1; this.ax = this.az = 0; this.plantTurn = false; this.first = this.lined = this.mid = this.sat = this.under = false; this.turns = this.lost = this.barsT = this.swap = this.aside = this.asideT = this.spin = this.spinT = 0; this.front = false; this.there = false; this.free = false; this.back = 0; this.heat = false;
    this.waited = 0; this.homing = 0; this.ringed = false; this.leftKit = this.kitGrip = null; this.stoop = 0; this.stoopHow = 0; this.stoopFor = ""; this.stoopYaw = 0;
    this.wayN = this.wayI = 0; this.plan = 0; this.stall = 0; this.mx = this.mz = this.my = 0; this.tries = 0; this.halt = 0; this.ofx = this.ofz = this.ofy = this.ofT = 0; this.squeeze = 0; this.sqx = this.sqz = 0; this.sidle = this.sidleT = this.side = 0; this.jamT = 0; this.jx = this.jz = 0;
    // what they are doing
    this.wv = this.mvx = this.mvz = this.runs = this.goes = 0; this.task = T_NONE; this.arg = 0; this.skip = T_NONE; this.skipT = 0; this.scan = 0; this.scanning = false; this.kind = "stand"; this.t = 0; this.age = 0; this.think = 0; this.wait = 0; this.until = 0; this.stage = 0;
    this.sp = 1.5; this.carry = ""; this.wx = this.wz = this.turn = 0; this.idle = 0; this.eyes = 0; this.roam = false; this.lookK = -1; this.lx = this.ly = this.lz = 0; this.spray = 0;
    this.tight = this.sliding = this.calm = false; this.grab = 0; this.hold = -1; this.grip = 0; this.slingHands = ""; this.lean = this.head = 0;
  }
}

// ================================================================ scenes
const L_NONE = 0, L_LEGS = 1, L_REACH = 2, L_HOOK = 3, L_RAISE = 4, L_UP = 5, L_SWING = 6, L_LOWER = 7, L_STOW = 8, L_DONE = 9;
const LIFT_T = [0, 2.6, 4.6, 5.8, 3.4, 3.2, 4.8, 3.8, 6.0, 0];
const DAMP = 3;                  // seconds they go on spraying when the flames are gone
const SEAT = 1.4, G = 9.81;

class Scene {
  constructor(T, index, rd = null) {
    this.index = index; this.rig = new LiftRig(rd, this);
    this.block = { on: false, owner: this, x: 0, z: 0, yaw: 0, x0: 0, z0: 0, halfL: 2.35, halfW: 1.0, s: 0, lat: 0, hs: 0, hl: 0, margin: 1.9 };
    this.flames = []; this.engine = { id: 0, pos: new T.Vector3(), radius: 1.1 };
    this.fireAt = new T.Vector3(); this.P0 = new T.Vector3(); this.Q0 = new T.Quaternion(); this.Q1 = new T.Quaternion();
    this.P = new T.Vector3(); this.Q = new T.Quaternion(); this.PH = new T.Vector3(); this.QH = new T.Quaternion(); this.QE = new T.Quaternion();
    this.pos = new T.Vector3();
    this.data = { pos: this.pos, level: 0 };
    this.still = new WreckRest(); this.seenAt = { on: false, x: 0, z: 0 };
    this.jobs = new Array(NJOB).fill(null);
    this.vehicles = new Array(5).fill(null); // by VEH_* below
    this.sent = new Uint8Array(5); this.tries = new Uint8Array(5); this.retry = new Float32Array(5);
    this.clear();
  }
  clear() {
    this.on = false; this.level = 0; this.t = 0; this.byPlayer = false; this.carIndex = -1; this.hasCar = false;
    this.s = this.lat = 0; this.side = 1; this.yaw = 0; this.acc = 1; this.gy = 0; this.rest = this.rest1 = 0;
    this.flags = 0; this.severity = 0.5; this.hitBy = undefined; this.model = this.team = this.condition = undefined;
    this.drv = null; this.begun = false; this.freed = false; this.okSent = false; this.clearT = 0; this.wx = this.wz = 0; this.held = 0; this.dvX = this.dvZ = this.dvYaw = 0; this.dvT = NaN;
    this.ctlOk = false; this.ctlX = this.ctlZ = this.ctlYaw = 0; this.sweepX = this.sweepZ = 0; this.phi = 0; this.push = 1; this.away = 0;
    this.faceAt = -1; this.face = 0; this.crept = false; this.upside = false; this.righting = 0; this.righted = false; this.settled = 0;
    this.flames.length = 0; this.carFire = false; this.burning = false; this.fireId = 0; this.fireRadius = 1.1; this.fireT = 0; this.sprayT = 0; this.litT = 0; this.damp = 0;
    this.medT = 0; this.medDone = false; this.cutT = 0; this.okT = 0;
    this.driver = 0; this.driverT = 0; this.driverOut = false; this.driverDone = false; this.noWay = 0;
    this.rig.reset(); CraneCrew.fresh(this);
    this.lift = L_NONE; this.liftT = 0; this.flow = 1; this.heldT = 0; this.over = 0; this.feetT = 0; this.sits = false; this.sitsT = 0; this.canLift = false; this.loaded = 0; this.offX = this.offZ = 0; this.yaw0 = this.yaw1 = 0;
    this.r0 = this.u0 = this.c0 = this.r1 = this.u1 = this.c1 = 0; this.m0 = this.j0 = this.e0 = 0; this.removed = false; this.posed = false; this.backward = false; this.makeRoom = false;
    this.sentM = 0; this.sprayNow = 0; this.applause = 0; this.beyond = false; this.seekT = 0; this.seekN = 0; this.rideV = null; this.rideD = this.rideT = 0;
    this.keepT = 0; this.sweepT = 0; this.standDown = false; this.pack = false; this.packT = 0; this.arrived = false; this.clearSent = false;
    this.still.reset(); this.seenAt.on = false; Approach.fresh(this); Haul.fresh(this); Litter.fresh(this); this.again = 0; this.workT = this.idleT = 0; this.moved = false; this.homeX = this.homeZ = this.rest0 = 0;
    this.jobs.fill(null); this.vehicles.fill(null); this.sent.fill(0); this.tries.fill(0); this.retry.fill(0);
    this.block.on = false;
  }
}
const VEH_PICKUP = 0, VEH_MEDICAL = 1, VEH_TRUCK = 2, VEH_AMBULANCE = 3, VEH_FLATBED = 4;
const VEH_KIND = ["firePickup", "medicalCar", "rescueTruck", "ambulance", "craneFlatbed"];
const RIDES = [VEH_MEDICAL, VEH_PICKUP, VEH_AMBULANCE];  // what can take a driver away, best first
const VEH_TIME = [2.6, 4.6, 12, 15, 0];          // seconds after the crash when each sets off
const VEH_LEVEL = [2, 2, 3, 3, 2];
/** Stopping places along the road from the wreck, best first. The pickup stands behind it as a shield, the medical car just beyond. */
const VEH_SLOTS = [
  [-11, -12.5, -14, -9.8, -16, -18, -20.5],
  [8.6, 10, 11.5, 13.5, 16, 19, -19, -21, -24, 23],
  [-24, -25.5, -27, -29, -31.5, -34, -37, 19, 22], // far enough back to pull out round the pickup
  [18.5, 20, 22, 24.5, 27, 30, -35, -37, -40, -44], // beyond, so that it can leave first
];
const DEEP = [-23, -26, -30, -34];
const FLATBED_ALONG = [-0.6, 0.5, -1.6, 1.5, 2.6];
const FLATBED_BESIDE = [3.15, 3.45, 3.8, 4.2, 4.7, 5.2];
const NOSE = [1.5, 0.8, 0, 0, 0];

const MAX_SCENES = 2;
const ONE_PLACE = 40;            // wrecks nearer to each other than this share a crew [m] ...
const OWN_CREW = 22;             // ... unless somebody in the second one needs help now: then it gets its own from here on
const ROLLED = 38;              // so far from where help was called for it the crew goes with a car that rolls on [m]
const SWAP = 1.2;                // so long after a crash nobody has set off yet: a worse one takes the crew over [s]
/**
 * Triage, as a doctor sorts casualties: 1 at once (fire, not conscious, bleeding, shut in upside down), 2 soon (cannot get out or
 * walk, on its roof, a very hard crash), 3 can wait (he moves and answers). It asks what the crash has done, never who sits in the car.
 * The FIA lays down no order: at the scene the doctors decide (Appendix H, 2.8.3).
 */
export function triage(o) {
  const c = o.condition, u = c?.urgent || 0, roof = !!(o.overturned || o.upside);
  if (o.hasCar === false) return o.level > 1 ? 2 : 3; // a stand or a camp burns, or there is only litter
  if (o.fire || o.carFire || o.burning || u >= 3 || c?.awake === false || c?.name === "dead" || roof && c?.trapped) return 1;
  return roof || u === 2 || c?.trapped || c?.carry || o.level >= 3 ? 2 : 3;
}
/** Who gets help first: the triage above, within it fire, the roof and the harder crash; and nobody waits for ever. */
const urgency = (q) => 10 * (4 - triage(q)) + (q.fire ? 3 : 0) + (q.overturned ? 2 : 0) + clamp(q.severity || 0, 0, 2) + (q.byPlayer ? 0.5 : 0) + Math.min(8, q.age / 20);
const SIDES = [1, -1], NBLOB = 110, SEES = 72; // metres a driver looks ahead: a lorry at 20 m/s needs fifty to stop
const GREY = { r: 0.4, g: 0.4, b: 0.4 }, PAINTS = { firePickup: () => LOOK.fire.body, rescueTruck: () => LOOK.truck.body, craneFlatbed: () => LOOK.crane.body, ambulance: () => LOOK.ambulance.body, medicalCar: () => PAINT.white };

// ================================================================ the director
export class RescueDirector {
  constructor({ THREE = null, scene = null, ambience = null, layout = null, track = null, effects = null, crowdLife = null, applyWorldAtmosphere = null, seed = 0x5E5C0E, drivers = undefined } = {}) {
    const T = this.T = THREE;
    this.scene = scene; this.ambience = ambience; this.effects = effects;
    const ud = ambience?.userData;
    this.layout = layout || ud?.layout || { worldColliders: ud?.worldColliders ?? [], marshalSites: ud?.marshalSites ?? [] };
    this.track = track;
    this.applyWorldAtmosphere = applyWorldAtmosphere;
    this.seed0 = seed >>> 0; this._rng = this.seed0;
    this.crowdLife = crowdLife;
    this.cast = crowdLife && typeof crowdLife.castClaim === "function" ? crowdLife : null;
    if (this.cast && "externalRescue" in crowdLife) crowdLife.externalRescue = true;
    const g = ambience?.userData?.sampleGroundHeight || this.layout?.sampleGroundHeight;
    this.ground = typeof g === "function" ? g : () => 0;
    this.root = new T.Group();
    this.root.name = "Rescue crews";
    this.root.userData.skipShadowCast = true; // set per mesh here
    this.plan = new RescuePlanner(track, this.layout, this.ground);
    this._m0 = new T.Matrix4(); this._v0 = new T.Vector3(); this._v1 = new T.Vector3(); this._q0 = new T.Quaternion(); this._q1 = new T.Quaternion(); this._qs = new T.Quaternion();
    this._up = new T.Vector3(0, 1, 0); this._ring = new T.Vector3();
    this._aside = false; this._ax = this._az = 0;
    this._opts = { seed: 0, scale: 1, group: 0, helmet: true };
    this.night = 0; this.time = 0;
    this.camPos = new T.Vector3(); this.camFwd = new T.Vector3(0, 0, 1); this.camCos = 0.6; this.hasCam = false;
    this.things = new CrewThings(this);
    this._others = new Int16Array(20).fill(-1); this._othersD = new Float32Array(20); this._othersT = 0; this._mine = new Uint8Array(256);
    this.carPos = new T.Vector3(); this.carVel = new T.Vector3(); this.carQuat = new T.Quaternion(); this.carUp = 1;
    this.runOverNow = false;
    this._carHint = -1; this._rivalHint = new Int32Array(8).fill(-1); this._rivals = null; this._fires = null;

    this.vehicles = FLEET.map((k, i) => new Vehicle(this, k, i));
    this.riders = new RescueRiders(this.cast, FLEET.length);
    this.scenes = Array.from({ length: MAX_SCENES }, (_, i) => new Scene(T, i, this));
    this.approach = new Approach(this); this.root.add(this.approach.mesh); this.haul = new Haul(this); this.closure = new RoadClosure(this); this.sidle = new Sidle(this); this.litter = new Litter(this);
    this.space = new CrewSpace({ hit: (x, z, m) => this.plan.hit(x, z, m), ground: this.ground });
    this._ways = this._looks = 0; this._f = new T.Vector3(); this._qh = new T.Quaternion(); this._bits = null; this._flags = -1; this._roped = 0;
    /** The driver of each wreck (driver-scene.js). */
    this._ownDrivers = drivers === undefined;
    this.drivers = drivers !== undefined ? drivers : new DriverScene({ THREE: T, scene, ambience, layout: this.layout, track, crowdLife, applyWorldAtmosphere, seed });
    // The incident simulation also runs without the browser entry point.
    if (this._ownDrivers) this.drivers.vehicles = this.vehicles;
    if (this.drivers) this.drivers.held = (slot) => { const s = this.scenes[slot]; return s?.on && s.posed ? s : null; };
    this.queue = Array.from({ length: 8 }, () => ({ on: false, asked: false, looked: 0, pos: new T.Vector3(), quat: new T.Quaternion(), hasQuat: false, level: 1, fire: false, overturned: false, byPlayer: false, carIndex: -1, hasCar: true, rolling: false, age: 0, flags: 0, severity: 0.5, hitBy: undefined, model: undefined, team: undefined, condition: undefined }));
    this.crew = Array.from({ length: MAX_CREW }, (_, i) => new Crew(i));
    this._try = new Float64Array(24); // a way that is only looked at
    this.idle = new CrewIdle(this); // what they do while nothing is asked of them
    // a racing car that has stopped in the lane, only while a route round it is laid
    this._left = Array.from({ length: 4 }, () => ({ on: false, carIndex: -1, x: 0, z: 0, yaw: 0 }));
    this.standing = Array.from({ length: 8 }, () => ({ on: false, owner: null, x: 0, z: 0, yaw: 0, halfL: 2.7, halfW: 1.05, s: 0, lat: 0, hs: 0, hl: 0, margin: 0.4 })); // other cars that stand about
    this.carBlock = { on: false, owner: { state: V_IDLE }, x: 0, z: 0, yaw: 0, halfL: 2.9, halfW: 1.1, s: 0, lat: 0, hs: 0, hl: 0, margin: 0.8 };
    this._oldLat = new Float32Array(CELLS); this._oldV = new Float32Array(CELLS);
    this._moved = 1; // counts up when a vehicle stops elsewhere than planned
    this.blocks = [...this.scenes.map((s) => s.block), ...this.vehicles.map((v) => v.block), this.carBlock, ...this.standing];

    this._caution = { level: 0, s: 0, lat: 0 };
    this._obstacles = Array.from({ length: FLEET.length }, () => ({ active: false, x: 0, y: 0, z: 0, vx: 0, vz: 0, yaw: 0, halfL: 0, halfW: 0, mass: 0, moving: false }));
    const em = (kind) => ({ active: false, kind, x: 0, y: 0, z: 0, level: 0, rate: 1 });
    this._emitters = [];
    this._vehEm = this.vehicles.map(() => { const a = [em("siren"), em("diesel")]; this._emitters.push(...a); return a; });
    this._sceneEm = this.scenes.map(() => { const a = [em("fire"), em("extinguisher"), em("crane"), em("beeper"), em("applause_driver"), em("broom")]; this._emitters.push(...a); return a; });
    /** Where the crane or the crew is holding the wreck. For AI cars: pos is the ground point under the car. */
    this.wreckPose = this.scenes.map(() => ({ active: false, carIndex: -1, byPlayer: false, pos: new T.Vector3(), quat: new T.Quaternion(), lift: 0, removed: false, driverOut: false }));
    /** Called when the crew has put out a car fire that is not one of effects.getWorldFires(). */
    this.onCarFireOut = null;
    this._stats = { scenes: 0, queued: 0, vehicles: 0, moving: 0, crew: 0, drawCalls: 0, planMs: 0, dispatched: 0, noRoute: 0, stuck: 0, swapped: 0, calledOff: 0, phase: "" };

    this._buildExtras();
    /** Those who cannot help themselves: rescue-medical.js plays them, in the crowd's update, before the people are posed. */
    this.medical = crowdLife ? crowdLife.medical = new MedicalStage({ THREE: T, rescue: this, crowdLife, applyWorldAtmosphere }) : null;
    releaseVehicleBuilders();
    scene?.add(this.root);
  }

  get stats() { return this._stats; }
  get caution() { return this._caution; }
  get obstacles() { return this._obstacles; }
  get closures() { return this.closure.list; }
  get emitters() { return this._emitters; }
  get active() { for (const s of this.scenes) if (s.on) return true; for (const v of this.vehicles) if (v.state !== V_IDLE) return true; return false; }
  /** The car must stay where it is: people are turning it back onto its wheels. */
  get holdRespawn() {
    for (const s of this.scenes) if (s.on && s.byPlayer && s.upside && s.t < 60) return true;
    return false;
  }

  /** Survey both verges. About a tenth of a second; call it while loading. */
  prepare() {
    if (this.plan.ready) return;
    const t0 = globalThis.performance?.now?.() ?? 0;
    this.plan.prepare();
    // Marshal posts, by distance into the lap
    this.posts = [];
    const sites = this.layout.marshalSites?.length ? this.layout.marshalSites.map((m) => m.p)
      : (this.layout.worldColliders ?? []).filter((c) => c.tag === "marshal_post").map((c) => c.pos);
    for (const p of sites) {
      this.plan.locate(p[0], p[2]);
      this.posts.push({ x: p[0], z: p[2], s: this.plan.s, lat: this.plan.lat });
    }
    if (this.layout.marshalSites?.length && !this.posted) { // the marshals came in something
      const P = this.plan, drawn = P.drawn ??= new DrawnSolids(this.ambience), S = vehicleSpec("marshalBuggy"), built = planThings(this.track, this.layout); // platforms, camera towers, generators: drawn only
      const at = buggyPlaces(this.layout.marshalSites, this.ground, (x, z, m) => { drawn.near(x, z); return P.hit(x, z, m) || built.some((b) => Math.hypot(b.at.x - x, b.at.z - z) < Math.max(1.4, b.r + 0.5)); });
      for (const p of at) drawn._add(p.x, p.z, Math.cos(p.yaw), Math.sin(p.yaw), S.W / 2, S.L / 2);
      this.posted = new PostBuggies(this.root, at, { applyWorldAtmosphere: this.applyWorldAtmosphere });
    }
    this._stats.planMs = (globalThis.performance?.now?.() ?? 0) - t0;
  }

  // ---------------------------------------------------------------- shadows on the ground and lamp glows
  _buildExtras() {
    const T = this.T;
    this.wet = 0; this.dayLight = new T.Color(1, 1, 1); // what a white sheet on the ground sends back
    const quad = new T.PlaneGeometry(1, 1);
    const blobGeo = quad.clone().rotateX(-Math.PI / 2);
    this.blobs = new T.InstancedMesh(blobGeo, new T.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      // the last row of the matrix has nothing to do in a flat piece: it brings a colour
      vertexShader: "varying vec2 vP;\nvarying vec3 vTone;\nvarying vec3 vCol;\nvoid main() { vP = uv * 2.0 - 1.0; vTone = instanceColor; mat4 m = instanceMatrix; vCol = vec3( m[ 0 ][ 3 ], m[ 1 ][ 3 ], m[ 2 ][ 3 ] ); m[ 0 ][ 3 ] = m[ 1 ][ 3 ] = m[ 2 ][ 3 ] = 0.0; gl_Position = projectionMatrix * viewMatrix * m * vec4( position, 1.0 ); }",
      // tone.x: how dark; tone.y: 0 vehicle footprint (tone.z: half the way between the axles, vCol.x: where its middle lies), 1 patch of absorbent powder,
      // 2 what a wet road mirrors of the body (tone.z: how much of it is side), 3 the streak of a lamp on the water, 4 the two tracks the tyres leave in it
      uniforms: { uDay: { value: this.dayLight } },
      fragmentShader: `uniform vec3 uDay;
varying vec2 vP;
varying vec3 vTone;
varying vec3 vCol;
void main() {
  vec2 q = abs( vP );
  if ( vTone.y > 3.5 ) { // tyres press the water away: darker, with a soft bright rim where it runs back
    float d = abs( q.x - 0.70 ) / 0.13, a = vTone.x * ( 1.0 - smoothstep( 0.55, 1.0, d ) ) * smoothstep( 1.0, 0.1, 0.5 + 0.5 * vP.y ) * ( 0.8 + 0.2 * sin( vP.y * 31.0 + q.x * 9.0 ) );
    if ( a < 0.004 ) discard; gl_FragColor = vec4( vec3( 0.0 ), a ); return;
  }
  if ( vTone.y > 2.5 ) { // broken into ripples, longest toward the eye
    float y = 0.5 + 0.5 * vP.y, a = vTone.x * exp( - q.x * q.x * 5.5 ) * smoothstep( 0.0, 0.34, y ) * pow( 1.0 - y, 1.25 ) * ( 0.72 + 0.28 * sin( vP.y * 41.0 + sin( vP.x * 5.0 + vP.y * 13.0 ) * 1.6 ) );
    if ( a < 0.004 ) discard; gl_FragColor = vec4( vCol, a ); return;
  }
  if ( vTone.y > 1.5 ) { // from its feet up: the dark under the sill and the tyres, the paint, the band of windows, the roof, more and more blurred
    float y = 0.5 + 0.5 * vP.y, wob = 0.030 * sin( vP.x * 19.0 + sin( vP.y * 17.0 ) * 1.4 ) * ( 0.3 + y ), t = y + wob, s = 0.05 + 0.10 * y;
    float wheel = vTone.z * smoothstep( 0.20, 0.10, abs( q.x - 0.62 ) ) * ( 1.0 - smoothstep( 0.27 - s, 0.27 + s, t ) );
    float sill = 1.0 - smoothstep( 0.15 - s, 0.15 + s, t ), pane = smoothstep( 0.55 - s, 0.55 + s, t ) * ( 1.0 - smoothstep( 0.84 - s, 0.84 + s, t ) ) * ( 1.0 - smoothstep( 0.55, 0.85, q.x ) );
    float grey = dot( vCol, vec3( 0.3, 0.6, 0.1 ) ); vec3 c = mix( mix( vec3( grey * 0.5 + 0.10 ), vCol, 0.55 ) * uDay, vec3( 0.05 ) * uDay, max( max( sill * 0.85, wheel ), 0.72 * pane ) ); // the film of water itself is grey
    float side = 1.0 - smoothstep( 0.45 - 0.20 * y, 1.0, q.x ), a = vTone.x * side * side * smoothstep( 0.0, 0.03, y ) * ( 1.0 - 0.62 * y ) * ( 1.0 - smoothstep( 0.72, 1.0, y ) );
    if ( a < 0.004 ) discard;
    gl_FragColor = vec4( c, a ); return;
  }
  float box = ( 1.0 - smoothstep( 0.62, 1.0, q.x ) ) * ( 1.0 - smoothstep( 0.80, 1.0, q.y ) );
  float ang = atan( vP.y, vP.x ), r = length( vP ) + ( 0.07 * sin( ang * 3.0 + vTone.z * 9.0 ) + 0.05 * sin( ang * 7.0 + vTone.z * 23.0 ) + 0.05 * sin( vP.x * 9.0 + 4.0 * sin( vP.y * 5.0 ) ) ) * vTone.y;
  float patchy = ( 1.0 - smoothstep( 0.35, 0.95, r ) );
  float a = mix( box, patchy, vTone.y ) * vTone.x;
  if ( vTone.y < 0.5 ) { a *= 0.45 + 0.55 * smoothstep( 1.0, 0.55, max( q.x, q.y ) ); vec2 w = vec2( ( q.x - 0.62 ) * 5.5, ( abs( vP.y + vCol.x ) - vTone.z ) * 9.0 ); a = max( a, vTone.x * 1.75 * exp( - dot( w, w ) ) ); } // where the tyres stand there is no light at all
  if ( a < 0.01 ) discard;
  gl_FragColor = vec4( mix( vec3( 0.0 ), vec3( 0.42, 0.38, 0.31 ) * uDay, vTone.y ), a );
}`,
    }), NBLOB);
    for (const m of [this.blobs]) {
      m.setColorAt(0, new T.Color(0, 0, 0));
      m.frustumCulled = false; m.visible = false; m.count = 0; m.castShadow = m.receiveShadow = false;
      m.matrixAutoUpdate = false;
      m.userData.skipShadowCast = true; m.userData.hasAtmo = true;
      m.instanceMatrix.setUsage(T.DynamicDrawUsage); m.instanceColor.setUsage(T.DynamicDrawUsage);
      this.root.add(m);
    }
    this.blobs.name = "Rescue contact shadows"; this.blobs.renderOrder = 1;
    this.gear = new LiftGear(T, this.applyWorldAtmosphere); this.root.add(this.gear.mesh); this.crane = new CraneCrew(this);
    this.lights = new RescueLights(T); this.glows = this.lights.glows; this.root.add(this.glows, this.lights.pools);
    this._powder = Array.from({ length: 5 }, () => ({ on: false, x: 0, y: 0, z: 0, r: 0, a: 0, k: 0 }));
  }

  /** Make every mesh drawable for shader warm-up, then put things back. */
  setPrewarm(on, pos = null) {
    const x = pos && Number.isFinite(pos.x) ? pos.x : 0, y = pos && Number.isFinite(pos.y) ? pos.y : 0, z = pos && Number.isFinite(pos.z) ? pos.z : 0;
    this._warm = !!on; if (on) this.posted?.show();
    this.medical?.setPrewarm(on, pos);
    if (this._ownDrivers) { if (on) this._dress(); this.drivers.setPrewarm?.(on, pos); }
    for (const v of this.vehicles) {
      if (on) for (const b of v.bones) b.matrixWorld.makeScale(0.02, 0.02, 0.02).setPosition(x, y, z);
      v.mesh.frustumCulled = !on;
      v.mesh.visible = on || v.state !== V_IDLE;
      if (!on && v.state !== V_IDLE) v._skin();
    }
    this.lights.prewarm(on, x, y, z);
    if (on) this.gear.warm(x, y, z); else this.gear.mesh.visible = false;
    for (const m of [this.blobs, this.glows, this.approach.mesh]) {
      if (on) { m.setMatrixAt(0, this._m0.makeScale(0.02, 0.02, 0.02).setPosition(x, y, z)); m.instanceMatrix.needsUpdate = true; m.count = 1; }
      else m.count = 0;
      m.visible = !!on;
    }
  }

  // ---------------------------------------------------------------- news from the race
  notify(type, data = null) {
    switch (type) {
      case "wreck": this.drivers?.heard?.(data); this._onWreck(data); break;
      case "fire": this._onFire(data); break;
      case "wreckMoved": {
        const sc = this._sceneOfCar(data?.carIndex ?? -1, data?.byPlayer !== false && !(data?.carIndex >= 0));
        if (sc && data?.pos && !sc.posed) this._aim(sc, data.pos, data.quat || null, data.yaw);
        else if (!sc && data?.pos) for (const q of this.queue) if (q.on && q.hasCar && !q.byPlayer && q.carIndex === data.carIndex) {
          q.pos.copy(data.pos);
          if (Number.isFinite(data.yaw)) { q.quat.setFromAxisAngle(this._up, data.yaw); q.hasQuat = true; }
        }
        break;
      }
      case "carMoved": for (const s of this.scenes) if (s.on && s.byPlayer) this._leaveIt(s); for (const q of this.queue) if (q.byPlayer) q.on = false; break;
      case "runOver": this.runOverNow = true; break;
      case "runStart": this.runOverNow = false; break;
      default: break;
    }
  }

  _sceneOfCar(index, player) {
    for (const s of this.scenes) if (s.on && s.hasCar && (player ? s.byPlayer : !s.byPlayer && s.carIndex === index)) return s;
    return null;
  }

  _onWreck(d) {
    if (!d || !d.pos || !Number.isFinite(d.pos.x) || !Number.isFinite(d.pos.z)) return;
    this.prepare();
    const player = !!d.byPlayer, level = clamp(Math.round(d.level || 2), 1, 3);
    const same = this._sceneOfCar(d.carIndex ?? -1, player);
    if (same && !same.pack) { // the same car again: it came to rest, caught fire or got worse
      if (d.pos && !same.posed) this._aim(same, d.pos, d.quat || null, d.yaw);
      same.level = Math.max(same.level, level);
      if (d.fire) same.carFire = true;
      if (d.overturned) same.upside = !same.righted;
      this._more(same, d);
      return;
    }
    for (let k = 0; k < this.scenes.length; k++) { // a crew that came for the flames alone takes the car on as well
      const s = this.scenes[k];
      if (!s.on || s.hasCar || s.pack || s.standDown) continue;
      const dx = s.pos.x - d.pos.x, dz = s.pos.z - d.pos.z;
      if (dx * dx + dz * dz > 30 * 30) continue;
      s.hasCar = d.hasCar !== false; s.byPlayer = player; s.carIndex = Number.isFinite(d.carIndex) ? d.carIndex : -1;
      s.level = Math.max(s.level, level, s.burning ? 3 : 1);
      s.carFire = !!d.fire; s.upside = !!d.overturned && s.hasCar;
      s.sweepT = 0; s.data.level = s.level;
      this._more(s, d);
      this._aim(s, d.pos, d.quat || null, d.yaw);
      this._openPose(k, s);
      return;
    }
    const index = Number.isFinite(d.carIndex) ? d.carIndex : -1;
    let slot = null; // the same car may be waiting already
    for (const q of this.queue) if (q.on && q.hasCar && d.hasCar !== false && q.byPlayer === player && q.carIndex === index) slot = q;
    for (const q of this.queue) if (slot ? q === slot : !q.on) {
      if (!slot) q.flags = q.looked = 0; // nothing is known to be missing from this car yet
      q.on = true; q.age = 0; q.rolling = false;
      q.pos.copy(d.pos); q.level = level; q.fire = !!d.fire; q.overturned = !!d.overturned; q.byPlayer = player;
      q.carIndex = index; q.hasCar = d.hasCar !== false;
      this._more(q, d);
      q.hasQuat = !!d.quat || Number.isFinite(d.yaw);
      if (d.quat) q.quat.copy(d.quat); else if (Number.isFinite(d.yaw)) q.quat.setFromAxisAngle(this._up, d.yaw);
      break;
    }
    this._startQueued();
  }

  /** What the game may or may not know about a crash. */
  _more(o, d) {
    if (Number.isFinite(d.partFlags)) o.flags = d.partFlags | 0;
    if (Number.isFinite(d.severity)) o.severity = d.severity;
    o.hitBy = d.hitBy; o.model = d.model; o.team = d.team; o.condition = d.condition;
  }

  _onFire(d) {
    if (!d || !d.pos) return;
    this.prepare();
    for (const s of this.scenes) {
      if (!s.on || s.pack) continue;
      const dx = s.pos.x - d.pos.x, dz = s.pos.z - d.pos.z;
      if (dx * dx + dz * dz < 35 * 35) { s.level = Math.max(s.level, 3); return; }
    }
    // Something burns with no car beside it: a stand, a camp, a truck
    for (const q of this.queue) if (!q.on) {
      q.on = true; q.age = 0; q.rolling = false; q.pos.copy(d.pos); q.level = 2; q.fire = false; q.overturned = false; q.byPlayer = false; q.carIndex = -1; q.hasCar = false; q.hasQuat = false; q.flags = 0;
      break;
    }
    this._startQueued();
  }

  /** A wreck that waits for a crew of its own, near this scene, and that nobody has looked at yet: somebody walks over (crew-idle.js). */
  unseenWreck(sc) {
    let best = null;
    for (const q of this.queue) {
      if (!q.on || !q.hasCar || q.rolling || q.fire || q.looked === q.carIndex * 2 + (q.byPlayer ? 1 : 0) + 3) continue;
      const dx = q.pos.x - sc.pos.x, dz = q.pos.z - sc.pos.z;
      if (dx * dx + dz * dz < 36 * 36 && Math.abs(q.pos.y - sc.pos.y) < 3 && (!best || urgency(q) > urgency(best))) best = q;
    }
    return best;
  }
  rank(q) { return triage(q); }
  /** A worse accident is reported before anybody has set off to this one: they change places. False: too late, or no reason to. */
  _swap(s, q, rank) {
    if (!s || s.t > SWAP || !s.hasCar || s.pack || s.standDown || this.medical?.live && this.medical.sc === s || triage(s) <= rank) return false;
    let o = null; for (const w of this.queue) if (!w.on) { o = w; break; }
    if (!o) return false;
    o.on = o.asked = o.hasQuat = true; o.rolling = false; o.age = s.t; o.looked = 0; o.pos.copy(s.pos); o.quat.copy(s.Q0);
    o.level = s.level; o.fire = s.carFire; o.overturned = s.upside; o.byPlayer = s.byPlayer; o.carIndex = s.carIndex; o.hasCar = true;
    o.flags = s.flags; o.severity = s.severity; o.hitBy = s.hitBy; o.model = s.model; o.team = s.team; o.condition = s.condition;
    this._letCarGo(s); this._endDriver(s);
    for (const c of this.crew) if (c.scene === s && c.phase !== C_FREE) this._free(c, true);
    this.space.drop(900 + s.index); this.space.drop(910 + s.index); this.space.unwreck(s.index); this.space.unkeep(1 + s.index); this.space.unkeep(3 + s.index); this.space.unfield(s.index);
    q.on = false;
    this._startScene(s, q);
    this._stats.swapped++;
    return true;
  }
  /** Both crews are out and somebody else needs one: whoever only has a car to clear away leaves it behind the barrier for later. */
  _callOff() {
    for (const s of this.scenes) if (s.pack && s.on) return; // one is on its way home already
    for (const s of this.scenes) {
      if (!s.on || s.byPlayer || !s.hasCar || s.standDown || !s.driverDone || s.burning || s.upside || s.lift !== L_NONE) continue;
      s.pack = true; s.canLift = false; this._stats.calledOff++;
      return;
    }
  }
  /** The most urgent first; anything within ONE_PLACE of a scene that is already running waits for its crew, unless it cannot. */
  _startQueued() {
    for (const q of this.queue) q.asked = false;
    for (;;) {
      let q = null;
      for (const o of this.queue) if (o.on && !o.asked && (!q || urgency(o) > urgency(q))) q = o;
      if (!q) return;
      q.asked = true;
      if (q.rolling) { // pushed on from its first crew: help goes to where it comes to rest
        if (this.carSpeed > 1) continue;
        q.rolling = false; q.pos.copy(this.carPos); q.quat.copy(this.carQuat); q.overturned = this.carUp < 0.35;
      }
      let free = null, near = false, least = null;
      const rank = triage(q), own = rank < 3 ? OWN_CREW : ONE_PLACE;
      for (const s of this.scenes) {
        if (!s.on) { if (!free || this.wreckPose[free.index].removed) free = s; continue; } // a car that was taken away stays away: better not its place
        const dx = s.pos.x - q.pos.x, dz = s.pos.z - q.pos.z;
        if (dx * dx + dz * dz < own * own && !(q.byPlayer && !s.hasCar)) { near = true; least = s; }
        else if (!near && (!least || triage(s) > triage(least))) least = s;
      }
      if (near || !free) { if (!this._swap(least, q, rank) && !near && rank < 3) this._callOff(); continue; }
      q.on = false;
      this._startScene(free, q);
    }
  }

  _startScene(sc, q) {
    sc.clear();
    sc.on = true; sc.level = q.level; sc.byPlayer = q.byPlayer; sc.carIndex = q.carIndex; sc.hasCar = q.hasCar;
    sc.carFire = q.fire; sc.upside = q.overturned && q.hasCar;
    sc.flags = q.flags; sc.severity = q.severity; sc.hitBy = q.hitBy; sc.model = q.model; sc.team = q.team; sc.condition = q.condition;
    this._aim(sc, q.pos, q.hasQuat ? q.quat : null, NaN);
    sc.homeX = sc.pos.x; sc.homeZ = sc.pos.z; sc.rest0 = clamp(sc.pos.y - sc.gy, 0, 0.6);
    sc.data.level = sc.level;
    this._openPose(this.scenes.indexOf(sc), sc);
    this.crowdLife?.notify?.("wreck", sc.data);
  }
  _openPose(k, sc) {
    const wp = this.wreckPose[k];
    wp.active = false; wp.removed = false; wp.driverOut = false; wp.carIndex = sc.carIndex; wp.byPlayer = sc.byPlayer;
  }

  /** Where the wreck stands and which way it points; everything the crews do hangs on this. */
  _aim(sc, pos, quat, yaw) {
    const P = this.plan;
    P.locate(pos.x, pos.z);
    sc.s = P.s; sc.lat = P.lat;
    P.at(sc.s, sc.lat);
    const road = Math.atan2(P.fx, P.fz);
    if (quat) { // heading of the nose, whatever way up it is
      const v = this._v0.set(0, 0, 1).applyQuaternion(quat);
      if (Math.hypot(v.x, v.z) < 0.2) v.set(0, -1, 0).applyQuaternion(quat);
      sc.yaw = Math.atan2(v.x, v.z);
    } else sc.yaw = Number.isFinite(yaw) ? yaw : road;
    sc.pos.set(pos.x, pos.y, pos.z);
    const gy = this.ground(pos.x, pos.z);
    sc.gy = Number.isFinite(gy) ? gy : pos.y;
    sc.beyond = sc.hasCar && Math.abs(sc.lat) > P.read(P.room[sc.lat > 0 ? 1 : 0], sc.s) + 1; // over the wall, in a camp
    sc.P0.copy(sc.pos);
    if (quat) sc.Q0.copy(quat); else sc.Q0.setFromAxisAngle(this._up, sc.yaw);
    sc.Q1.setFromAxisAngle(this._up, sc.yaw);
    sc.rest = clamp(pos.y - sc.gy, 0, 0.6);
    const b = sc.block;
    b.on = sc.hasCar; b.x = b.x0 = pos.x; b.z = b.z0 = pos.z; b.yaw = sc.yaw;
    this._span(b);
    // Work from the verge if there is room between car and barrier, otherwise from the road
    const out = sc.lat >= 0 ? 1 : -1, cy = Math.cos(sc.yaw), sy = Math.sin(sc.yaw);
    const left = P.sx * cy - P.sz * sy >= 0 ? out : -out; // which side of the car faces outward
    sc.side = out;
    if (Math.abs(sc.lat) < 1.6) { // mid-road: take the roomier verge
      const k = Math.floor(sc.s / P.du) % P.U;
      if (P.room[out > 0 ? 0 : 1][k] > P.room[out > 0 ? 1 : 0][k] + 1.5) sc.side = -out;
    }
    let ok = true;
    for (let z = -1; ok && z <= 1; z++) for (let x = 1.45; x < 2.3; x += 0.75) if (P.hit(pos.x + cy * left * x + sy * z, pos.z - sy * left * x + cy * z, 0.3)) { ok = false; break; }
    sc.acc = ok ? left : -left;
    sc.sweepX = pos.x; sc.sweepZ = pos.z;
    if (sc.upside) this._roll(sc);
    (this.plan.drawn ??= new DrawnSolids(this.ambience)).near(pos.x, pos.z);
    this.space.field(sc.index, pos.x, pos.z);
  }

  /** Something has pushed the player's car a little: the crews work on it where it is now, not where it was when they were called. */
  _creep(sc) {
    const v = this._v0.set(0, 0, 1).applyQuaternion(this.carQuat), b = sc.block;
    if (Math.hypot(v.x, v.z) > 0.2) sc.yaw = Math.atan2(v.x, v.z);
    sc.pos.copy(this.carPos); sc.P0.copy(sc.pos); sc.Q0.copy(this.carQuat); sc.Q1.setFromAxisAngle(this._up, sc.yaw);
    b.x = sc.pos.x; b.z = sc.pos.z; b.yaw = sc.yaw; this._span(b); sc.crept = true;
  }
  /** Extent of a standing box along and across the road. */
  _span(b) {
    const P = this.plan;
    P.locate(b.x, b.z);
    b.s = P.s; b.lat = P.lat;
    P.at(b.s, b.lat);
    const a = b.yaw - Math.atan2(P.fx, P.fz), c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
    b.hs = b.halfL * c + b.halfW * s; b.hl = b.halfL * s + b.halfW * c;
  }
  syncBlock(v) { this._parkAt(v, v.x, v.z, v.yaw); }
  /** Where it stands or is going to stand. If that is not what the others have planned with, they look at their way again. */
  _parkAt(v, x, z, yaw) {
    const b = v.block;
    if (!b.on || (b.x - x) ** 2 + (b.z - z) ** 2 > 0.03 || Math.abs(wrapPi(b.yaw - yaw)) > 0.05) this._moved++;
    b.x = x; b.z = z; b.yaw = yaw; this._span(b);
  }
  /** Is the rest of its way free of everything that stands? stopS: as far as it can go. True if it can go all the way. */
  _lookAhead(v) {
    const x = v.endX, z = v.endZ, yaw = v.endYaw, far = v.sB - v.s, ok = v.state === V_IN && far > 90 ? v.tryRoute(v.sB - 60, 70) : v.tryRoute(v.sA, Math.min(110, far + 1));
    v.stopS = ok ? Infinity : v.hitS - 0.9;
    if (ok && v.state === V_IN) this._parkAt(v, v.endX, v.endZ, v.endYaw); else { v.endX = x; v.endZ = z; v.endYaw = yaw; }
    return ok;
  }
  /** Somebody has stopped elsewhere than planned: lay the rest of the way anew if it leads through there. */
  _newWay(v) {
    v.known = this._moved; v.roundT = 1.5; this._stopped(true); this._relay(v); this._stopped(false);
  }
  _relay(v) {
    if (this._lookAhead(v) || v.n < 6) return;
    const k = clamp(Math.floor((v.s - v.sA) / this.plan.du), 0, v.n - 5), sA = v.sA, sB = v.sB, n = v.n, stop = v.stopS;
    this._oldLat.set(v.lat); this._oldV.set(v.vlim);
    if (v.layRoute(sA + k * this.plan.du, sB, v.side, v.lat[k], v.latEnd, v.nose, v.vEnd, v.near) && this._lookAhead(v)) return;
    v.lat.set(this._oldLat); v.vlim.set(this._oldV); v.sA = sA; v.sB = sB; v.n = n; v.stopS = stop;
  }

  // ---------------------------------------------------------------- can anybody see it?
  /** Outside the picture, or behind a hill or a building. r: size of the thing, h: height of its middle. */
  unseen(x, z, r = 3, h = 1.2) {
    this.outside = !this.hasCam;
    if (this.outside) return true;
    const y = this.ground(x, z) + h, cx = this.camPos.x, cy = this.camPos.y, cz = this.camPos.z;
    const dx = x - cx, dy = y - cy, dz = z - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < r + 2) return false;
    const a = Math.acos(clamp((dx * this.camFwd.x + dy * this.camFwd.y + dz * this.camFwd.z) / d, -1, 1));
    this.outside = a > this.camHalf + Math.asin(Math.min(1, r / d)) + 0.05;
    if (this.outside) return true;
    const n = Math.min(160, Math.floor(d / 3));
    for (let k = 1; k < n; k++) {
      const t = k / n, px = cx + dx * t, pz = cz + dz * t, py = cy + dy * t;
      if (d * (1 - t) < r + 1) break;
      if (this.ground(px, pz) > py + 1.3) return true;
      if (this.plan.hit(px, pz) > py + 1.5) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- sending vehicles
  _send(sc, slot) {
    const kind = VEH_KIND[slot];
    let v = null;
    for (const q of this.vehicles) if (q.kind === kind && q.state === V_IDLE) { v = q; break; }
    if (!v) return false;
    const P = this.plan, side = sc.side, lane = P.lanes[side > 0 ? 1 : 0][v.lane];
    // A start nobody can see: outside the picture, else hidden, else far away and faded in
    let back = 0, least = 140, fade = false;
    for (const o of this.vehicles) if (o.state === V_IN && o.side === side) least = Math.max(least, Math.min(P.len * 0.6, P.gap(o.s, sc.s) + 26)); // nobody jumps the queue
    const most = Math.max(least, Math.min(v.lane === LANE_CAR ? 340 : 400, P.len * 0.45));
    for (let D = least; D <= most && !back; D += 20) {
      const s = sc.s - D;
      P.at(s, side * P.read(lane, s));
      if (!this._clearOfOthers(P.x, P.z, 24)) continue;
      const dx = P.x - this.camPos.x, dz = P.z - this.camPos.z, x = P.x, z = P.z, hx = P.fx * v.spec.L / 2, hz = P.fz * v.spec.L / 2;
      if (this.hasCam && dx * dx + dz * dz < 3600) continue;
      // nose, tail and middle: a lamp post does not hide a truck
      if (this.unseen(x, z, v.spec.L / 2) && this.unseen(x + hx, z + hz, 1, v.spec.H - 0.3) && this.unseen(x - hx, z - hz, 1, v.spec.H - 0.3)) { back = D; if (!this.outside) fade = true; }
    }
    if (!back) { back = most; fade = true; }
    const sA = sc.s - back;
    let ok = false, spare = null;
    v.lock = false; v.inset = 0;
    if (slot === VEH_FLATBED) ok = this._routeFlatbed(sc, v, sA);
    else for (let q = 0; q < 5; q++) { // turned out as a shield, then straight, then closer to the road
      const nose = slot === VEH_PICKUP ? NOSE[q] : 0;
      if (slot !== VEH_PICKUP && q < 2) continue;
      v.inset = q < 3 ? 0 : (q - 2) * 0.7;
      for (const off of VEH_SLOTS[slot]) {
        const sB = sc.s + off;
        if (!v.layRoute(sA, sB, side, NaN, NaN, nose, 0, sc.s)) continue;
        if (!v.tryRoute(sB - 60, 70)) continue;
        if (this._roadLeft(v.endX, v.endZ, v.endYaw, v.spec) < 3.6) continue;
        if (!this.haul.holdsBay(sc, v)) { spare ??= [v.inset, nose, off]; continue; } // the crane truck has to get past it later
        ok = true; break;
      }
      if (ok) break;
    }
    if (!ok && spare) for (const off of [...VEH_SLOTS[slot], ...DEEP]) { // well off the road the wreck needs no shield: close to the barrier behind it, or further back
      const sB = sc.s + off, g = side > 0 ? 1 : 0; v.inset = 0;
      if (!v.layRoute(sA, sB, side, NaN, off < -21 ? NaN : Math.min(P.read(P.room[g], sB), P.read(P.room[g], sB - 3)) - v.W / 2 - 0.45, 0, 0, sc.s) || !v.tryRoute(sB - 60, 70) || this._roadLeft(v.endX, v.endZ, v.endYaw, v.spec) < 3.6 || !this.haul.holdsBay(sc, v)) continue;
      ok = true; break;
    }
    if (!ok && spare) { v.inset = spare[0]; ok = v.layRoute(sA, sc.s + spare[2], side, NaN, NaN, spare[1], 0, sc.s) && v.tryRoute(sc.s + spare[2] - 60, 70); }
    if (!ok) { this._stats.noRoute++; return false; }
    v.place(sA);
    v.scene = sc; v.slot = slot; v.fade = fade ? 1 : 0;
    v.start(V_IN);
    sc.vehicles[slot] = v;
    const hx = Math.sin(v.endYaw) * v.spec.L / 2, hz = Math.cos(v.endYaw) * v.spec.L / 2;
    this.space.keep(10 + v.index, v.endX - hx, v.endZ - hz, v.endX + hx, v.endZ + hz, v.spec.W / 2 + 0.45); // nobody waits where it will stop
    this._stats.dispatched++;
    return true;
  }

  /** Would the crane truck find a place by the wreck now? One of them that is at home drives there in the mind only. at: that place and no other. */
  couldPark(sc, at = null) {
    const v = this.vehicles.find((q) => q.kind === "craneFlatbed" && q.state === V_IDLE); if (!v) return true;
    v.lock = false; v.inset = 0; return this._routeFlatbed(sc, v, sc.s - 110, at);
  }
  /** Does a car of this size and heading touch something that stands about there? The wreck of this scene does not count. */
  standsIn(x, z, yaw, hl, hw, sc) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const o of this.blocks) if (o.on && o !== sc.block && !(o.owner instanceof Vehicle && o.owner.state !== V_PARKED && o.owner.kind === "craneFlatbed") && boxesTouch(x, z, c, s, hw, hl, o.x, o.z, Math.cos(o.yaw), Math.sin(o.yaw), o.halfW, o.halfL)) return true;
    return false;
  }
  /** Beside the car, on whichever side has room, so that the crane can reach it. */
  _routeFlatbed(sc, v, sA, at = null) {
    const P = this.plan, side = sc.side, S = v.spec, inner = side * sc.lat;
    for (const e of FLATBED_BESIDE) for (const off of FLATBED_ALONG) {
      if (at && (at.e !== e || at.off !== off)) continue;
      const sB = sc.s + off;
      if (!v.layRoute(sA, sB, side, NaN, inner - e, 0, 0, sc.s)) continue;
      const m = sc.block.margin; sc.block.margin = 0.7;
      const again = v.layRoute(sA, sB, side, NaN, inner - e, 0, 0, sc.s);
      sc.block.margin = m;
      if (!again || !v.tryRoute(sB - 60, 70)) continue;
      const room = this._roadLeft(v.endX, v.endZ, v.endYaw, S);
      P.at(sc.s, 0);
      if (room < 3.6) continue;
      const c = Math.cos(v.endYaw), s = Math.sin(v.endYaw), kx = v.endX + s * v.pivots[11][2], kz = v.endZ + c * v.pivots[11][2];
      const r = Math.hypot(sc.pos.x - kx, sc.pos.z - kz);
      if (r > 2.2 && r < 6.8) { this._bayE = e; this._bayO = off; return true; }
    }
    return false;
  }

  /** Free width of tarmac on the widest side of a standing vehicle [m]. */
  _roadLeft(x, z, yaw, S) {
    const P = this.plan;
    P.locate(x, z);
    const lat = P.lat; P.at(P.s, 0);
    const a = yaw - Math.atan2(P.fx, P.fz), h = Math.abs(Math.sin(a)) * S.L / 2 + Math.abs(Math.cos(a)) * S.W / 2;
    return Math.max(P.hw + (lat - h), P.hw - (lat + h));
  }

  /** One at a time, please. */
  _pullingOut(sc, me) {
    for (const v of this.vehicles) {
      if (v === me || v.state === V_IDLE || v.state === V_PARKED || v.side !== me.side) continue;
      const d = this.plan.gap(v.s, me.s);
      if (v.state === V_OUT ? (v.scene === sc && v.gone < 26) || (d > -18 && d < 30) : d > -me.spec.L && d < 75) return true;
    }
    return false;
  }

  _clearOfOthers(x, z, r) {
    for (const v of this.vehicles) if (v.state !== V_IDLE && (v.x - x) ** 2 + (v.z - z) ** 2 < r * r) return false;
    return true;
  }

  /** Routes are planned round cars that stand near the scenes: the next wreck, a rival that has stopped. */
  _stopped(on) {
    for (const b of this.standing) b.on = false;
    if (!on) return;
    let n = 0;
    for (const q of this.queue) if (q.on && q.hasCar && !q.rolling) {
      const { x, y, z, w } = q.quat;
      n = this._stand(n, q.pos, q.hasQuat ? Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) : NaN);
    }
    for (const o of this._left) if (o.on) n = this._stand(n, o, o.yaw);
    const R = this._rivals;
    if (R) for (let k = 0; k < R.length && k < 8; k++) if (R[k]?.pos && !(R[k].speed > 0.8)) n = this._stand(n, R[k].pos, R[k].yaw);
    if (this.hasCar && this.carSpeed < 0.8 && !this.scenes.some((s) => s.on && s.byPlayer)) { const { x, y, z, w } = this.carQuat; n = this._stand(n, this.carPos, Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y))); }
  }
  /** No flatbed could get at it: the wreck stays, and the next crew has to know. */
  _leftHere(sc) {
    const p = sc.posed ? sc.P : sc.pos, w = this.wreckPose[sc.index], { x, y, z, w: s } = w.quat;
    let o = this._left.find((q) => q.on && q.carIndex === sc.carIndex) || this._left.find((q) => !q.on) || this._left[0];
    o.on = true; o.carIndex = sc.carIndex; o.x = p.x; o.z = p.z; o.yaw = sc.posed ? Math.atan2(2 * (x * z + s * y), 1 - 2 * (x * x + y * y)) : sc.yaw;
  }
  _stand(n, p, yaw) {
    if (n >= this.standing.length) return n;
    let near = false;
    for (const s of this.scenes) if (s.on) {
      const d = (s.pos.x - p.x) ** 2 + (s.pos.z - p.z) ** 2;
      if (s.hasCar && d < 6 || s.posed && (s.P.x - p.x) ** 2 + (s.P.z - p.z) ** 2 < 6) return n; // the scene has its own outline for it
      if (d < 8100) near = true;
    }
    for (let k = 0; k < n; k++) if ((this.standing[k].x - p.x) ** 2 + (this.standing[k].z - p.z) ** 2 < 6) return n;
    if (!near) return n;
    const b = this.standing[n];
    if (!Number.isFinite(yaw)) { this.plan.locate(p.x, p.z); this.plan.at(this.plan.s, 0); yaw = Math.atan2(this.plan.fx, this.plan.fz) + 0.4; }
    b.x = p.x; b.z = p.z; b.yaw = yaw; b.on = true; this._span(b);
    return n + 1;
  }

  /** Off it goes, past whatever still stands there. */
  _depart(v) {
    const sc = v.scene, s = v.s, P = this.plan;
    const far = Math.min(520, P.len * 0.6);
    const lat = v.latAt(v.s);
    v.lock = true; v.v = 0; v.block.on = false;
    let ok = false;
    for (v.inset = 0; v.inset < 2.5 && !ok; v.inset += 0.6) ok = v.layRoute(s, s + far, v.side, lat, NaN, 0, 14, sc ? sc.s : s) && v.tryRoute(s, 110);
    if (!ok) {
      v.block.on = true;
      // Boxed in for good (it does not happen on any known circuit): fade away when nobody is looking, or after half a minute
      for (const o of this.vehicles) { // only waiting for the one in front
        if (o === v || o.state === V_IDLE) continue;
        const d = P.gap(s, o.s);
        if (d > 0 && d < 45) return false;
      }
      if (++v.stuck > 24 || (v.stuck > 4 && this.unseen(v.x, v.z, v.spec.L / 2 + 1))) { v.state = V_OUT; v.gone = 70; v.fading = true; this._stats.stuck++; }
      return false;
    }
    v.start(V_OUT);
    this.space.unkeep(10 + v.index);
    return true;
  }

  /** Metres of free path in front of a moving vehicle: cars, other vehicles and people on foot. */
  roomAhead(v) {
    const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw), hl = v.spec.L / 2, hw = v.spec.W / 2;
    let room = 1e3;
    if (v.roundT > 0) v.roundT -= this._dt;
    const held = this._carHeld();
    if (this.hasCar && !held?.loaded) {
      const p = held ? held.P : this.carPos; room = this._carRoom(v, p, -1);
      if (room < 45 && (held || this.carSpeed < 0.8) && v.roundT <= 0) {
        const q = held ? held.Q : this.carQuat, yaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
        if (this._goRound(v, p.x, p.z, yaw)) room = 1e3;
      }
    }
    if (this._rivals) for (let k = 0; k < this._rivals.length && k < 8; k++) {
      const o = this._rivals[k];
      if (!o?.pos) continue;
      let r = this._carRoom(v, o.pos, -1);
      if (r < 45 && !(o.speed > 0.8) && v.roundT <= 0) {
        this.plan.locate(o.pos.x, o.pos.z); this.plan.at(this.plan.s, 0);
        if (this._goRound(v, o.pos.x, o.pos.z, Math.atan2(this.plan.fx, this.plan.fz) + 0.4)) r = 1e3;
      }
      room = Math.min(room, r);
    }
    if (v.known !== this._moved || v.stopS < 1e9 && v.roundT <= 0) this._newWay(v);
    if (v.stopS < 1e9) room = Math.min(room, Math.max(0, v.stopS - v.s));
    for (const s of this.scenes) if (s.on && s.hasCar && s.still.moving) { // short of a car that rolls, and of where it will roll to
      const r = s.still; let near = 1e3;
      for (let k = 0; k < 2; k++) { this.plan.locate(k ? r.endX() : r.x, k ? r.endZ() : r.z); const d = this.plan.gap(v.s, this.plan.s); if (d > -hl) near = Math.min(near, d); }
      if (near < 90) room = Math.min(room, Math.max(0, near - hl - 15));
    }
    const cars = room;
    // Barred by a car that does not move: stop here and walk the rest (the crane has to get closer, so it waits)
    v.barred = cars < 1.5 && v.v < 0.3 ? v.barred + this._dt : 0;
    if (v.barred > 14 && v.state === V_IN && v.slot !== VEH_FLATBED && this._roadLeft(v.x, v.z, v.yaw, v.spec) > 3) v.sB = v.s;
    for (const o of this.vehicles) {
      if (o === v || o.state === V_IDLE) continue;
      const gap = hl + o.spec.L / 2;
      if (o.state === V_PARKED) { room = Math.min(room, inFront(v, sy, cy, o.x, o.z, hw + o.spec.W / 2 - 0.1, gap + 0.5)); continue; } // the route goes round it already
      if (o.side !== v.side) continue;
      const along = this.plan.gap(v.s, o.s), d = Math.min(Math.abs(along), Math.sqrt((o.x - v.x) ** 2 + (o.z - v.z) ** 2)); // shorter on the inside of a bend
      if (v.state === V_OUT && v.gone < 26 && o.state === V_IN && d < gap + 2) { room = 0; continue; } // let it go by first
      if (along <= 0 || d > 70) continue;
      const pulls = o.state === V_OUT && o.gone < 40 && along > gap - 1;
      if (!pulls && Math.abs(v.latAt(o.s) - o.latAt(o.s)) > hw + o.spec.W / 2 + 1.1) continue;
      const free = Math.max(0, d - gap - 1.4);
      room = Math.min(room, free + Math.min(free * 2, o.v * o.v / 14));
    }
    let people = 1e3;
    if (v.v > 0.05 || v.waited > 0) v.foresee(); else v.foreN = 0;
    v.easy = 1e3;
    for (const c of this.crew) {
      if (c.phase < C_OUT || c.phase > C_IN) continue;
      const touch = inFront(v, sy, cy, c.px, c.pz, hw + 0.38, hl + 0.7), ahead = this.plan.gap(v.s, c.s);
      let r = Math.min(touch, v.reaches(c.px, c.pz, 0.3));
      if (c.prop === "BAG" || c.prop === "EXTINGUISHER") { const s = Math.sin(c.yaw), q = Math.cos(c.yaw), f = c.front && c.act === "LOAD"; r = Math.min(r, f ? v.reaches(c.px + s * 0.45, c.pz + q * 0.45, 0.16) : v.reaches(c.px - q * 0.42, c.pz + s * 0.42, 0.16)); } // and what he carries
      people = Math.min(people, r);
      if (v.v > PAST) { const e = v.reaches(c.px, c.pz, 1.7); if (e < 1e3) v.easy = Math.min(v.easy, Math.sqrt(PAST * PAST + v.spec.brake * e)); } // past people it goes at a crawl: one more may step out from behind something
      if (r < 1.5 && v.waited > 5 && v.state === V_IN && c.phase === C_WORK && c.there && c.hold <= 0 && (c.task === T_GUARD || c.task === T_LOOK || c.task === T_WAIT || c.task === T_SWEEP)) { // he works right where it has to pass: somewhere else, and nobody takes up the way after him
        const sx = Math.sin(v.yaw) * hl, sz = Math.cos(v.yaw) * hl; this.space.keep(10 + v.index, v.x - sx, v.z - sz, v.endX + sx, v.endZ + sz, hw + 0.45);
        if (c.task !== T_WAIT) { c.skip = c.task; c.skipT = 12; } c.task = T_NONE; c.think = 0; c.roam = true;
      }
      if (r < 8 && c.phase === C_WORK && c.there && c.hold <= 0 && c.task !== T_ASIDE && v.reaches(c.px, c.pz, 0.42) < 1e3 && this._backOff(v, c)) this._shove(c, this._ax, this._az);
      if (ahead > 0 && ahead < SEES && ahead < v.sB - v.s + hl + 1) {
        this._swept(v, ahead);
        const l = v.side * c.lat;
        if (l > this._lo - hw - 0.4 && l < this._hi + hw + 0.4) r = Math.min(r, Math.max(0, ahead - hl - 1.3));
        if (r < 5 && v.v < 3 && c.phase === C_WORK && (c.there || c.stall > 0.7) && this._byside(v, c)) this._shove(c, this._ax, this._az); // let us through, please
      }
      room = Math.min(room, r);
    }
    // The medical cast has its own walking controller. While it steps
    // back from a flare the approaching vehicles have to see it too.
    if (this.medical?.withdrawal) for (const q of this.medical.withdrawal.team) {
      const { x, z } = q.p.actor;
      let touch = Math.min(inFront(v, sy, cy, x, z, hw + .45, hl + .9), v.reaches(x, z, .45));
      // Brake for the intended step as well. By the time a person has
      // reached the lane an approaching ambulance may need metres to stop.
      for (const to of q.path) {
        const [tx, , tz] = this.medical.world(to.x, 0, to.z);
        touch = Math.min(touch, inFront(v, sy, cy, tx, tz, hw + .5, hl + 1), v.reaches(tx, tz, .5));
      }
      people = Math.min(people, touch);
      room = Math.min(room, touch);
    }
    for (const sc of this.scenes) if (sc.on && sc.drv && sc.drv.out && !sc.drv.done && sc.drv.phase !== "in the car") { // the driver has right of way, for as long as he is about
      const D = sc.drv; this.plan.locate(D.x, D.z);
      const lat = v.side * this.plan.lat, ahead = this.plan.gap(v.s, this.plan.s), touch = Math.min(inFront(v, sy, cy, D.x, D.z, hw + 0.45, hl + 1.0), v.reaches(D.x, D.z, 0.5));
      if (v.v > PAST) { const e = v.reaches(D.x, D.z, 1.7); if (e < 1e3) v.easy = Math.min(v.easy, Math.sqrt(PAST * PAST + v.spec.brake * e)); }
      people = Math.min(people, touch); room = Math.min(room, touch);
      if (touch < 1.5 && v.waited > 4 && v.state === V_OUT) { v.barred = Math.max(v.barred, v.waited); if (v.roundT <= 0) this._goRound(v, D.x, D.z, v.yaw); } // he stands there and watches: round him, or it is shut in like between cars that do not move
      if (touch < 1.5 && v.waited > 6 && v.state === V_IN && v.slot !== VEH_FLATBED) v.sB = v.s; // he stands before it and waits for it: this is where it stops
      if (ahead > 0 && ahead < SEES && ahead < v.sB - v.s + hl + 1.5) { this._swept(v, ahead); if (lat > this._lo - hw - 0.7 && lat < this._hi + hw + 0.7) room = Math.min(room, Math.max(0, ahead - hl - 2)); }
    }
    // About to pull out onto the tarmac: let the cars through first
    const P = this.plan, s1 = v.s + 9 + v.v * 1.1;
    if (s1 < v.sB && v.offRoad && v.latAt(s1) - hw < P.read(P.half, s1) - 0.4 && this.nextCar(v.s + v.spec.axF) < 4.2) room = Math.min(room, 5);
    // Nobody waits for ever: after a while creep on
    v.waited = room < 1.5 && v.v < 0.7 ? v.waited + this._dt : v.waited > 12 && room < 6 ? v.waited : 0;
    return v.waited > 12 ? Math.min(cars, people, Math.max(room, 1.0)) : room; // but never into anybody
  }

  /** Lay the rest of a route round a car that stands in the way; false (and nothing changed) if there is no room. */
  _goRound(v, x, z, yaw) {
    const b = this.carBlock, du = this.plan.du, k = clamp(Math.floor((v.s - v.sA) / du), 0, v.n - 5);
    const sA = v.sA, sB = v.sB, n = v.n, x1 = v.endX, z1 = v.endZ, yaw1 = v.endYaw;
    v.roundT = 1.5;
    if (v.n < 6) return false;
    this._stopped(true); // and not into the next one behind it
    this._oldLat.set(v.lat); this._oldV.set(v.vlim);
    b.x = x; b.z = z; b.yaw = yaw; b.on = true; this._span(b);
    const ok = v.layRoute(sA + k * du, sB, v.side, v.lat[k], v.latEnd, v.nose, v.vEnd, v.near)
      && v.tryRoute(v.sA, Math.max(20, this.plan.gap(v.s, b.s) + 25));
    b.on = false; this._stopped(false);
    v.endX = x1; v.endZ = z1; v.endYaw = yaw1;
    if (ok) { this._lookAhead(v); return true; } // it may come to stand elsewhere now
    v.lat.set(this._oldLat); v.vlim.set(this._oldV); v.sA = sA; v.sB = sB; v.n = n;
    return false;
  }

  /**
   * On foot: wait for a moving vehicle to go by instead of stepping in front of it, and get off its route when it is
   * coming along behind or ahead (_aside, with the place in _ax, _az). waiting: already doing so, until it is past.
   */
  _giveWay(c, waiting) {
    const P = this.plan;
    this._aside = false;
    for (const v of this.vehicles) if (v.foreN && v.v > 0.1 && v.reaches(c.px, c.pz, 0.42) < 1e3 && this._backOff(v, c)) { this._aside = true; return true; }
    for (const v of this.vehicles) {
      if (v.state === V_IDLE || v.state === V_PARKED || (v.v < 0.4 && !waiting)) continue;
      const hw = v.spec.W / 2, hl = v.spec.L / 2, d = P.gap(v.s, c.s);
      if (d < -hl - 0.4 || d > v.sB - v.s + hl + 0.8 || d > hl + 2.5 + Math.max(v.v * 1.8, waiting ? 5 : 0)) continue; // gone by, stopping short of here, or far off
      this._swept(v, d);
      const lo = this._lo, hi = this._hi, l = v.side * c.lat, w = l - lo > hi - l ? 1 : -1, a = w > 0 ? l - hi : lo - l, away = w * v.side * c.vl;
      if (a > hw + 1.6) continue;
      const stands = v.waited > 3 && v.v < 0.2; // it waits for them, and they for it: somebody has to go first
      if (stands && v.waited > 5 && c.phase !== C_WORK) continue; // whoever is on the way home does
      if (a >= hw + 0.6) { if (!stands && (waiting || away < -0.02)) return true; continue; }
      if (d < hl) { if (!stands && away < 0.1) return true; continue; }
      if (this._byside(v, c)) { this._aside = true; return true; }
      if (v.v > 0.4 && a > hw + 0.15) return true; // no way out: still, it brakes
    }
    return false;
  }
  /** A step back from the side of a vehicle that swings out: _ax, _az. After reaches. */
  _backOff(v, c) {
    const F = v.fore, q = this._fk, w = this._fb, need = -this._fc;
    if (need > 0.35) return false; // right in front of it: that is for _byside
    for (let k = 0; k < 2; k++) {
      const l = need + (k ? 0.45 : 0.65), x = c.px + F[q + 3] * w * l, z = c.pz - F[q + 2] * w * l;
      if (this.plan.hit(x, z, 0.3) || this.space.thing(x, z, 0.4) < 0.32) continue;
      this._ax = x; this._az = z;
      return true;
    }
    return false;
  }
  /** What a vehicle sweeps `d` metres ahead, from nose to tail, as the middle of its lane: _lo to _hi. In a bend that is wide. */
  _swept(v, d) {
    const h = v.spec.L * 0.3;
    let lo = Infinity, hi = -Infinity;
    for (let k = -2; k <= 2; k++) { const q = v.latAt(clamp(v.s + d + k * h, v.s - 2 * h, v.sB)); lo = Math.min(lo, q); hi = Math.max(hi, q); }
    this._lo = lo; this._hi = hi;
  }
  /** Where somebody can step aside for it: _ax, _az. After _swept. */
  _byside(v, c) {
    const P = this.plan, l = v.side * c.lat, w = l - this._lo > this._hi - l ? 1 : -1, t = v.v < 0.4 ? 1e3 : (P.gap(v.s, c.s) - v.spec.L / 2) / v.v;
    for (let k = 0; k < 5; k++) {
      const e = k === 2 || k === 4 ? -w : w, q = (e > 0 ? this._hi : this._lo) + e * (v.spec.W / 2 + (k > 2 ? 1.6 : k === 1 ? 0.7 : 1.0));
      if (e !== w && Math.abs(q - l) / 2.4 + 0.7 > t) continue; // nobody runs across in front of it
      P.at(c.s, v.side * q);
      if (P.hit(P.x, P.z, 0.3) || this.space.thing(P.x, P.z, 0.4) < 0.3) continue;
      this._ax = P.x; this._az = P.z;
      return true;
    }
    return false;
  }

  /** The same for a racing car, measured along the road. A wreck being looked after is part of the route already. */
  _carRoom(v, p, hint) {
    const dx = p.x - v.x, dz = p.z - v.z;
    if (dx * dx + dz * dz > 60 * 60) return 1e3;
    for (const s of this.scenes) if (s.on && s.hasCar && !s.still.moving && (s.pos.x - p.x) ** 2 + (s.pos.z - p.z) ** 2 < 6) return 1e3;
    const P = this.plan; P.locate(p.x, p.z, hint);
    const d = P.gap(v.s, P.s);
    // the shorter way counts on the inside of a bend
    return d > 0 && d < 50 && Math.abs(P.lat - v.side * v.latAt(v.s + d)) < v.spec.W / 2 + 1.25 ? Math.max(0, Math.min(d, Math.sqrt(dx * dx + dz * dz)) - v.spec.L / 2 - 3.6) : 1e3;
  }

  /** Seconds until the next car on the road comes past s. */
  nextCar(s) {
    const P = this.plan;
    let best = Infinity;
    if (this.hasCar) best = this._carTime(s, this.carPos.x, this.carPos.z, this.carSpeed, -1);
    if (this._rivals) for (let k = 0; k < this._rivals.length && k < 8; k++) {
      const r = this._rivals[k];
      if (r?.pos) best = Math.min(best, this._carTime(s, r.pos.x, r.pos.z, r.speed || 0, k));
    }
    return best;
  }
  _carTime(s, x, z, speed, k) {
    if (speed < 3) return Infinity;
    const P = this.plan, h = P.locate(x, z, k < 0 ? this._carHint : this._rivalHint[k]);
    if (k < 0) this._carHint = h; else this._rivalHint[k] = h;
    const d = P.wrap(s - P.s);
    return d > P.len - 6 ? 0 : d / speed;
  }

  // ---------------------------------------------------------------- per frame
  update(dtSec, ctx) {
    if (!ctx || ctx.paused || this._warm) return;
    const dt = Math.min(0.1, Math.max(0, dtSec || 0));
    if (dt <= 0) return;
    this._dt = dt;
    this._read(ctx);
    if (this.hasCam) this.posted?.update(this.camPos, Math.tan(this.camHalf) * 0.85, this.active);
    this.things.update(dt);
    if (!this.active) this._startQueued();
    if (!this.active) { this.drivers?.update(dt, ctx, this.space); this._idle(); return; } // the drivers watch for the blow

    this.time += dt; this._ways = 2; this._looks = 9;
    for (const q of this.queue) if (q.on) q.age += dt;
    this._syncSpace();
    this._syncOthers(dt);
    LAMP_TIME.value = this.time % (BEACON_CYCLE * 1000);
    let moving = 0, count = 0;
    for (const sc of this.scenes) if (sc.on) this._stepScene(sc, dt);
    for (const v of this.vehicles) {
      if (v.state === V_IDLE) continue;
      v.update(dt);
      this._leaveMap(v, dt);
      if (v.kind === "medicalCar") this.cast?.castRideBags?.(v);
      if (v.state === V_IDLE) continue;
      count++; if (v.state !== V_PARKED) moving++;
    }
    for (const sc of this.scenes) if (sc.on) this._stepLift(sc, dt);
    this.gear.begin(); for (const sc of this.scenes) if (sc.on) this.crane.draw(sc, this.gear); this.gear.end(); this.approach.draw();
    const F = this.ambience?.userData?.dropFence;
    if (F) { // a rope across their way is let down, not walked through; and nothing stands in the wreck
      const c = this.crew[this._roped = (this._roped + 1) % this.crew.length]; if (c && c.phase >= C_OUT && c.phase <= C_BACK) F(c.px, c.pz, 1.1, 0, 0, true);
      for (const sc of this.scenes) if (sc.on && sc.hasCar && !sc.loaded) F(sc.pos.x, sc.pos.z, 2.7, 0, 0, false);
    }
    this.drivers?.update(dt, ctx, this.space);
    for (const sc of this.scenes) if (sc.on) { this._driverRoom(sc); this._makeWay(sc, dt); this.litter.step(sc, dt); }
    this._doors();
    let people = 0;
    for (const c of this.crew) if (c.phase !== C_FREE) { this._stepCrew(c, dt); people++; }
    this.space.about(NaN, NaN);
    let ended = false;
    for (const sc of this.scenes) if (sc.on) { this._finish(sc); ended ||= !sc.on; }
    if (!ended) this._startQueued(); // else in the next frame: the game has to see that the last car is gone
    this._report(dt);
    const st = this._stats;
    st.vehicles = count; st.moving = moving; st.crew = people;
    if (!this.active) this._idle();
  }

  _read(ctx) {
    this.night = clamp(WORLD_ATMO.uNightDarken.value, 0, 1);
    this.hasCam = !!(ctx.camPos && ctx.camFwd); this.isRace = !!ctx.isRace;
    if (this.hasCam) {
      this.camPos.copy(ctx.camPos); this.camFwd.copy(ctx.camFwd).normalize();
      const v = Math.tan((ctx.camFovDeg || 60) * Math.PI / 360), a = ctx.camAspect || 16 / 9;
      this.camHalf = Math.atan(v * Math.sqrt(1 + a * a)); // to the corner of the picture
    }
    this.hasCar = !!ctx.carPos;
    for (const w of this.wreckPose) if (w.byPlayer && w.removed) this.hasCar = false; // it has been taken away
    if (ctx.carPos) this.carPos.copy(ctx.carPos);
    if (ctx.carVel) this.carVel.copy(ctx.carVel); else this.carVel.set(0, 0, 0);
    if (ctx.carQuat) this.carQuat.copy(ctx.carQuat);
    this.carSpeed = Math.sqrt(this.carVel.x ** 2 + this.carVel.z ** 2);
    this.carUp = Number.isFinite(ctx.carUpY) ? ctx.carUpY : 1;
    if (ctx.runOver !== undefined) this.runOverNow = !!ctx.runOver;
    this._rivals = Array.isArray(ctx.rivals) ? ctx.rivals : null;
    this._fires = ctx.fires || null; this._bits = Array.isArray(ctx.loose) ? ctx.loose : null; this._flags = Number.isFinite(ctx.partFlags) ? ctx.partFlags | 0 : -1;
    if (ctx.dayLight) this.dayLight.copy(ctx.dayLight);
    this.wet = WORLD_ATMO.uWetness?.value || 0;
    this.cam = ctx;
  }

  _idle() {
    if (!this._quiet) {
      this._quiet = true;
      this.blobs.visible = this.gear.mesh.visible = this.approach.mesh.visible = false; this.lights.hide();
      for (const o of this._obstacles) o.active = false;
      this.closure.reset();
      for (const e of this._emitters) e.active = false;
      this._caution.level = 0;
      const st = this._stats; st.scenes = st.vehicles = st.moving = st.crew = st.drawCalls = 0; st.phase = "";
    }
  }

  // ---------------------------------------------------------------- one scene
  _stepScene(sc, dt) {
    sc.t += dt;
    const P = this.plan;
    this.approach.step(sc, dt); this.haul.step(sc, dt);
    const R = sc.still;
    // The player drives on, it rolls away, or a hit has moved the wreck
    if (sc.byPlayer && sc.hasCar && !sc.pack && this.hasCar && !sc.posed) {
      const dx = this.carPos.x - sc.pos.x, dz = this.carPos.z - sc.pos.z, d2 = dx * dx + dz * dz;
      if ((this.carPos.x - sc.homeX) ** 2 + (this.carPos.z - sc.homeZ) ** 2 > ROLLED * ROLLED) { // too far for this crew, but it may still be a wreck; "carMoved" takes the call back if it drives on
        for (const q of this.queue) if (!q.on) {
          q.on = q.rolling = q.hasQuat = q.byPlayer = q.hasCar = true; q.age = 0;
          q.pos.copy(this.carPos); q.quat.copy(this.carQuat); q.level = sc.level;
          q.fire = sc.carFire; q.overturned = this.carUp < 0.35; q.carIndex = -1;
          break;
        }
        this._leaveIt(sc);
      }
      else if (R.moving) { this._creep(sc); sc.gy = this._level(sc); } // they keep their eyes on it, and their distance
      else if (this.carSpeed < 0.6) {
        if ((this.carPos.x - sc.block.x0) ** 2 + (this.carPos.z - sc.block.z0) ** 2 > 0.5) { this._aim(sc, this.carPos, this.carQuat, NaN); this._redirect(sc); }
        else if (d2 > 0.0016 || Math.abs(sc.Q0.dot(this.carQuat)) < 0.99985) this._creep(sc);
      }
      if (sc.upside && this.carUp > 0.75 && sc.t > 1) { sc.upside = false; sc.righted = true; }
    }
    this._fireState(sc, dt);
    if ((this.medical?.live || R.stands) && this.medical?.takes(sc, dt)) return;
    const over = !sc.byPlayer || this.runOverNow;

    // marshals first, then the vehicles, one planned per frame
    if (sc.t > 1.3 && !sc.pack) { if (sc.level > 1 && !sc.beyond) this._marshal(sc, J_M3); this._marshal(sc, J_M1); if (sc.t > 1.7) this._marshal(sc, J_M2); // the following drivers are warned first (FIA driver guide)
      if (sc.beyond && sc.t > 3 && sc.level > 1) this._marshal(sc, J_D1); }
    if (!this._planned && !sc.pack && !R.moving) for (let k = 0; k < 5; k++) {
      if (sc.sent[k] || sc.level < VEH_LEVEL[k]) continue;
      if (k === VEH_FLATBED ? !(sc.medDone && over && sc.hasCar && sc.driver > 0 && !sc.upside && (!sc.begun || sc.driver >= 2 || this._away(sc))) : /* it takes a quarter of a minute to get here: it sets off when he stands on the ground, and waits with its crane until he has gone */ sc.t < VEH_TIME[k] || (k === VEH_MEDICAL && !sc.hasCar)) continue;
      sc.retry[k] -= dt;
      if (sc.retry[k] > 0 || k === VEH_FLATBED && this.haul.busy(sc)) continue;
      this._planned = true;
      this._stopped(k === VEH_FLATBED || sc.tries[k] < 7); // rather stop before a second wreck than not come at all
      const goes = this._send(sc, k); this._stopped(false);
      if (goes) { sc.sent[k] = 1; if (k === VEH_FLATBED) sc.canLift = true; }
      else {
        sc.retry[k] = 1.5; if (k === VEH_FLATBED && sc.tries[k] % 6 === 2) this.haul.ask(sc); // no way in: perhaps the car can come out to it
        if (++sc.tries[k] > (k === VEH_FLATBED ? 60 : 11)) sc.sent[k] = 2;
        else if (k === VEH_FLATBED && sc.tries[k] > 7 && sc.driverDone) sc.makeRoom = true; // in a hairpin the pickup is in the way: it leaves first
      }
      break;
    }

    // crews get out where they have stopped
    for (let k = 0; k < 5; k++) {
      const v = sc.vehicles[k];
      if (!v || v.state !== V_PARKED) continue;
      if (!v.crewOut && v.stopT > 0.6 && !sc.pack) {
        v.crewOut = 1;
        if (!sc.arrived) { sc.arrived = true; this.crowdLife?.notify?.("rescue_arrived", sc.data); }
        if (v.spec.crane) this.crane.controls(sc, v);
        if (v.spec.crane) this._craneCrew(sc, v);
        else { const list = CREW_OF[v.kind]; for (let i = 0; i < list.length; i++) this._board(sc, v, list[i], i); }
      }
    }

    // The doctors look after whoever is in the car; the driver himself decides when he is out
    const medV = sc.vehicles[VEH_MEDICAL], byHand = !this.cast && medV && medV.state === V_PARKED;
    if (!sc.begun && over && sc.hasCar && sc.level >= 2 && !sc.pack && sc.t > 0.4 && R.stands && !this.medical?.waits(sc)) this._begin(sc);
    if (sc.hasCar && !sc.pack && (sc.begun || !sc.burning && !sc.upside) && !sc.medDone) {
      if (byHand || this._busy(sc, J_D1, T_TEND) || this._busy(sc, J_D2, T_TEND) || this._busy(sc, J_A1, T_TEND)) sc.medT += dt;
      if (this._busy(sc, J_T3, T_CUT)) sc.cutT += dt;
      if (!sc.begun) {
        const bad = sc.level >= 3 && sc.sent[VEH_TRUCK] === 1 && sc.t < 75;
        if ((sc.medT > (sc.level >= 3 ? 12 : 6.5) && (!bad || sc.cutT > 9 || !this.cast)) || sc.t > 110) sc.medDone = true;
        else if (sc.level < 2 || (sc.t > 45 && !medV)) sc.medDone = true;
      }
    }
    if (sc.medDone) sc.okT += dt;
    if (sc.begun) this._followDriver(sc, dt);
    else if (sc.medDone && over && !sc.driver && sc.level >= 2 && sc.hasCar && !sc.pack && !sc.upside) { sc.driver = 1; sc.driverDone = sc.driverOut = this.wreckPose[sc.index].driverOut = true; } // nobody plays him: the work goes on

    if (sc.upside) this._stepRighting(sc, dt);
    else if (sc.righting > 0 && sc.settled < 1.2) sc.settled += dt;

    // broom time: after the lift, or as soon as the driver is out and there is nothing to lift
    const wait = !sc.sent[VEH_FLATBED] && over && sc.hasCar && sc.level >= 2 && !sc.standDown; // the flatbed is still looking for a place
    const lifted = sc.lift >= L_STOW || !(sc.canLift || wait);
    if (!sc.burning && !sc.upside && ((sc.level < 2 && sc.t > 6) || (sc.medDone && (sc.driverDone || sc.begun && sc.driver >= 3 || !over) && lifted) || (!sc.hasCar && sc.t > 20))) sc.sweepT += dt;

    // everybody home
    if (!sc.pack) {
      const calm = !sc.burning && !sc.upside;
      if (sc.standDown ? sc.packT > 2.6 : calm && (sc.level < 2 ? sc.sweepT > 9 : sc.sweepT > 12 && (sc.sweepT > 30 || !this.litter.open(sc)) && lifted && (sc.lift === L_NONE || sc.lift === L_DONE) && (over ? sc.driverDone || !sc.hasCar : sc.okT > 40))) sc.pack = true;
      if (sc.t > (sc.lift > L_NONE && sc.lift < L_DONE ? 420 : 240)) sc.pack = true; // whatever has gone wrong, it ends; but nobody walks away from a car on the hook
      sc.packT += sc.standDown ? dt : 0;
    } else if (sc.loaded) sc.keepT += dt;
    for (let k = 0; k < 5; k++) {
      const v = sc.vehicles[k];
      if (!v) continue;
      if (v.state === V_IDLE || v.scene !== sc) { sc.vehicles[k] = null; continue; }
      if (k === VEH_FLATBED && v.state === V_IN && v.barred > 40 && !sc.pack) { sc.canLift = false; sc.sent[k] = 2; } // a car that will not move is in its way: the wreck has to stay
      if (v.state === V_IN && (sc.pack || sc.sent[k] === 2 || k === VEH_MEDICAL && sc.driverDone)) { // not needed any more: carry on past
        const lat = v.latAt(v.s), v0 = v.v;
        if (v.layRoute(v.s, v.s + Math.min(520, P.len * 0.6), v.side, lat, NaN, 0, 14, sc.s)) { v.v = v0; v.barred = 0; v.state = V_OUT; v.gone = 0; v.t = 0; v.block.on = false; v.known = 0; }
        continue;
      }
      if (v.state !== V_PARKED || v.stopT < 3) continue;
      if (sc.loaded && sc.byPlayer && sc.keepT < 5) continue; // the convoy waits a moment with the car on board, then goes
      const done = sc.pack || (k === VEH_PICKUP && sc.makeRoom) || (k === VEH_MEDICAL && sc.driverDone) || (k === VEH_FLATBED && sc.lift === L_DONE && !sc.byPlayer) || ((k === VEH_TRUCK || k === VEH_AMBULANCE) && (sc.driverDone || sc.begun && sc.driver >= 3));
      if (!done || (k === VEH_FLATBED && (sc.lift !== L_NONE && sc.lift !== L_DONE))) continue;
      if (this._crewLeft(v) || v.doors[0] + v.doors[1] + v.doors[2] + v.doors[3] > 0.02) continue;
      v.wait -= dt;
      if (v.wait > 0 || this._planned || this._pullingOut(sc, v) || this.nextCar(v.s) < 3) continue;
      this._planned = true;
      this._stopped(true);
      if (!this._depart(v)) v.wait = 1.2;
      this._stopped(false);
    }
    this._planned = false;
  }

  _level(sc) { const g = this.ground(sc.pos.x, sc.pos.z); return Number.isFinite(g) ? g : sc.gy; }
  /** It has come to rest elsewhere: whoever is still on the way stops at the new place. */
  _redirect(sc) {
    const P = this.plan;
    for (let k = 0; k < 4; k++) {
      const v = sc.vehicles[k]; if (!v || v.state !== V_IN || v.n < 6) continue;
      const q = clamp(Math.floor((v.s - v.sA) / P.du), 0, v.n - 5), sA = v.sA, sB = v.sB, n = v.n, x = v.endX, z = v.endZ, yaw = v.endYaw, from = sA + q * P.du;
      this._oldLat.set(v.lat); this._oldV.set(v.vlim); let ok = false;
      for (const off of VEH_SLOTS[k]) { const to = from + P.gap(from, sc.s + off); if (to < v.s + 6) continue; if (v.layRoute(from, to, v.side, v.lat[q], NaN, 0, 0, sc.s) && v.tryRoute(to - 60, 70)) { ok = true; break; } v.lat.set(this._oldLat); v.vlim.set(this._oldV); v.sA = sA; v.n = n; }
      if (ok) { this._parkAt(v, v.endX, v.endZ, v.endYaw); const hx = Math.sin(v.endYaw) * v.spec.L / 2, hz = Math.cos(v.endYaw) * v.spec.L / 2; this.space.keep(10 + v.index, v.endX - hx, v.endZ - hz, v.endX + hx, v.endZ + hz, v.spec.W / 2 + 0.45); }
      else { v.lat.set(this._oldLat); v.vlim.set(this._oldV); v.sA = sA; v.sB = sB; v.n = n; v.endX = x; v.endZ = z; v.endYaw = yaw; }
    }
  }
  _leaveIt(sc) {
    this._letCarGo(sc);
    this._endDriver(sc);
    if (sc.pack || sc.standDown) return;
    sc.standDown = true; sc.hasCar = false; sc.block.on = false; sc.upside = false;
    sc.canLift = false;
  }

  /** Nobody has the car in hand any more: the game draws it where the simulation has it. */
  _letCarGo(sc) {
    sc.posed = false;
    const w = this.wreckPose[this.scenes.indexOf(sc)];
    if (w) w.active = w.removed = w.driverOut = false;
  }

  _finish(sc) {
    if (!sc.pack) return;
    for (const c of this.crew) if (c.scene === sc && c.phase !== C_FREE) return;
    if (!sc.clearSent) {
      let near = false;
      for (const v of sc.vehicles) if (v && v.state !== V_IDLE && v.state !== V_OUT) near = true;
      if (near) return; // still packing
      sc.clearSent = true;
      this.crowdLife?.notify?.("scene_clear", sc.data);
    }
    for (const v of sc.vehicles) if (v && v.state === V_OUT && v.gone < 70) return;
    if (sc.loaded) return; // the car is still on the flatbed
    for (const v of sc.vehicles) if (v && v.scene === sc) v.scene = null;
    if (!sc.removed && sc.posed && sc.standDown) this._letCarGo(sc);
    this._endDriver(sc);
    if (sc.hasCar && !sc.byPlayer && !sc.removed && !sc.standDown) this._leftHere(sc);
    sc.clear();
    this.space.drop(900 + sc.index); this.space.drop(910 + sc.index); this.space.unwreck(sc.index); this.space.unkeep(1 + sc.index); this.space.unkeep(3 + sc.index); this.space.unfield(sc.index);
  }

  /** Gone round the bend, or so far off that it can fade. */
  _leaveMap(v, dt) {
    if (v.fade > 0 && v.state !== V_OUT) v.fade = Math.max(0, v.fade - dt / 0.5);
    if (v.state === V_OUT && !v.fading && v.barred > 18 && (v.barred > 45 || this.unseen(v.x, v.z, v.spec.L / 2 + 1))) { v.gone = Math.max(70, v.gone); v.fading = true; } // shut in between cars that never move again
    if (v.state !== V_OUT || v.gone < 70) return;
    const end = v.sB - v.s < 6;
    v.look -= dt;
    if (v.look <= 0 && !v.fading) { v.look = 0.25; if (this.unseen(v.x, v.z, v.spec.L / 2 + 1) || end || v.gone > 430) v.fading = true; }
    if (!v.fading) return;
    v.fade += dt / 0.45;
    if (v.fade < 1) return;
    const sc = v.scene;
    v.fading = false;
    this.space.unkeep(10 + v.index);
    v.clear();
    if (sc) {
      if (sc.loaded && sc.vehicles[VEH_FLATBED] === v) { const w = this.wreckPose[this.scenes.indexOf(sc)]; w.removed = true; sc.loaded = 0; sc.removed = true; }
      for (let k = 0; k < 5; k++) if (sc.vehicles[k] === v) sc.vehicles[k] = null;
    }
  }

  // ---------------------------------------------------------------- fire
  _fireState(sc, dt) {
    let best = null, bd = 16 * 16;
    sc.flames.length = 0;
    if (this._fires) for (let k = 0; k < this._fires.length; k++) {
      const f = this._fires[k];
      if (!f || !f.active || f.smoldering) continue;
      const dx = f.pos.x - sc.pos.x, dz = f.pos.z - sc.pos.z, d = dx * dx + dz * dz;
      sc.flames.push(f);
      if (d < bd || !best && sc.staged && this.medical?.byFire(f)) { bd = Math.min(d, bd); best = f; }
    }
    const was = sc.burning, lit = sc.byPlayer ? this.effects?.isEngineFireActive?.() : undefined; // the flames themselves, where they can be seen
    sc.litT = lit ? sc.litT + dt : 0;
    if ((sc.litT > 0.3 || sc.staged && lit) && !sc.carFire) { sc.carFire = true; sc.fireT = 0; sc.sprayT = Math.min(sc.sprayT, 9); } // it caught fire later, or burns again
    if (sc.carFire && (!sc.byPlayer || !this.effects?.getEngineFirePos?.(sc.engine.pos))) {
      sc.engine.pos.set(sc.pos.x - Math.sin(sc.yaw) * 1.1, sc.gy + 0.5, sc.pos.z - Math.cos(sc.yaw) * 1.1);
    }
    if (best) {
      const far = Math.abs(best.pos.x - sc.fireAt.x) + Math.abs(best.pos.z - sc.fireAt.z) > 0.8;
      sc.burning = true; sc.fireId = best.id; sc.fireRadius = best.radius || 1.4; sc.fireAt.copy(best.pos);
      if (was && far) for (const c of this.crew) if (c.scene === sc && c.task === T_FIRE) { c.skip = T_NONE; c.task = T_NONE; c.think = 0; } // it has jumped
    } else if (sc.carFire) {
      sc.burning = true; sc.fireId = 0; sc.fireRadius = sc.engine.radius; sc.fireAt.copy(sc.engine.pos);
      const gone = lit === false && sc.t > 2; // burnt out by itself
      if (gone || sc.sprayT > 14 || sc.fireT > 60) {
        if (sc.byPlayer) this.effects?.suppressEngineFire?.(1);
        sc.carFire = false; sc.burning = false; this.onCarFireOut?.(sc.byPlayer ? -1 : sc.carIndex);
      }
    } else sc.burning = false;
    if (sc.carFire) sc.flames.push(sc.engine);
    if (sc.burning) { sc.fireT += dt; sc.damp = DAMP; } else if (was || sc.damp > 0) sc.damp = this._fighting(sc) ? Math.max(0, sc.damp - dt) : 0;
    if (sc.burning && !was) for (const c of this.crew) if (c.scene === sc && c.phase === C_WORK) { c.think = 0; if (c.task === T_WAIT) c.roam = true; } // everybody back, at once
  }
  /** Is somebody there with an extinguisher in his hands? */
  _fighting(sc) { for (const c of this.crew) if (c.scene === sc && c.task === T_FIRE && c.there) return true; return false; }

  // ---------------------------------------------------------------- people
  _rand() { this._rng = (Math.imul(this._rng, 1664525) + 1013904223) >>> 0; return this._rng / 4294967296; }
  _group(sc) { return 1 + sc.index; }

  _claim(sc, job, x, z, yaw) {
    if (!this.cast || sc.jobs[job]) return sc.jobs[job];
    let c = null;
    for (const q of this.crew) if (q.phase === C_FREE) { c = q; break; }
    if (!c) for (const q of this.crew) if (q.sat) { this._free(q, true); c = q; break; } // somebody who only sits there
    if (!c) return null;
    const o = this._opts;
    o.seed = (this.seed0 ^ Math.imul(job + 1 + sc.t * 1000 | 0, 0x9E3779B1)) >>> 0; o.group = this._group(sc);
    o.scale = 0.97 + 0.07 * this._rand();
    const h = this.cast.castClaim(JOB_ROLE[job], x, this.ground(x, z), z, yaw, o);
    if (!(h >= 0)) return null;
    c.clear();
    c.h = h; c.job = job; c.scene = sc; c.px = c.x = c.homeX = x; c.pz = c.z = c.homeZ = z; c.yaw = c.face = c.goal = yaw; c.scale = o.scale;
    c.think = this._rand() * 0.2;
    sc.jobs[job] = c;
    if (WATCH[job]) this.cast.castWatch?.(h, WATCH[job]);
    return c;
  }

  _free(c, now = true) {
    if (c.sat && c.veh && !c.mid && c.veh.state !== V_PARKED) this.riders.take(c.veh, c.door, c.h); // he drives now
    if (c.h >= 0) this.cast?.castRelease?.(c.h, now);
    if (c.scene && c.scene.jobs[c.job] === c) c.scene.jobs[c.job] = null;
    this.space.drop(c.id);
    c.clear();
  }

  /** A marshal sets off from a post nearby, or from a spot along the verge that is out of the picture. */
  _marshal(sc, job) {
    if (sc.jobs[job] || sc.sentM & (1 << job)) return;
    if (!this._start(sc, job)) return;
    const bx = this._bx, bz = this._bz, c = this._claim(sc, job, bx, bz, Math.atan2(sc.pos.x - bx, sc.pos.z - bz));
    sc.sentM = sc.sentM | 1 << job;
    if (!c) return;
    c.phase = C_WORK; c.wait = job === J_M2 ? 0.5 : 0;
    if (job !== J_M3) this._prop(c, job === J_D1 ? "BAG" : "EXTINGUISHER");
  }
  _start(sc, job) { return sc.beyond && sc.seekN < 6 ? this._behind(sc) : this._verge(sc, job === J_M3 ? 2 : job); }
  /** Beyond the wall help comes from the same side of it, by a way that can be walked: nobody gets there from the road. A few places a second are tried. */
  _behind(sc) {
    this._best = Infinity;
    if (sc.t < sc.seekT) return false;
    sc.seekT = sc.t + 0.5; sc.seekN++;
    const S = this.space, P = this.plan; let tx = NaN, tz = 0, tries = 0;
    // A clear patch on the racing side can be closer than the service
    // aisle, especially once the first marshal occupies that aisle.
    // Search for a reachable work position on the wreck's side first.
    const room = P.room[sc.side > 0 ? 1 : 0];
    for (let radius = 2.7; radius <= 4.7 && tx !== tx; radius += 1) {
      for (let q = 0; q < 12; q++) {
        const a = sc.yaw + (q + 3) * Math.PI / 6;
        const x = sc.pos.x + Math.sin(a) * radius, z = sc.pos.z + Math.cos(a) * radius;
        if (!S.clear(x, z, 0.35)) continue;
        P.locate(x, z);
        if (sc.side * P.lat <= P.read(room, P.s) + 1) continue;
        tx = x; tz = z; break;
      }
    }
    if (tx !== tx) return false;
    for (let r = 10; r < 25; r += 3) for (let q = 0; q < 14; q++) {
      const a = q * Math.PI / 7 + sc.seekN * 0.17 + r, x = sc.pos.x + Math.sin(a) * r, z = sc.pos.z + Math.cos(a) * r;
      if (P.hit(x, z, 0.45) || !S.clear(x, z, 0.5)) continue;
      const cd = this.hasCam ? Math.hypot(x - this.camPos.x, z - this.camPos.z) : 99, v = r + (this.unseen(x, z, 1, 0.9) ? 0 : 200 + Math.max(0, 80 - cd) * 3);
      if (v >= this._best || tries > 7) continue;
      tries++;
      if (!S.path(tx, tz, x, z, 0.33, -1, this._try)) continue;
      this._best = v; this._bx = x; this._bz = z;
    }
    return this._best < Infinity;
  }
  /** Where they come from and go back to: _bx, _bz. */
  _verge(sc, job) {
    const P = this.plan, g = sc.side > 0 ? 1 : 0, lane = P.lanes[g][LANE_CAR];
    this._best = Infinity;
    for (const m of this.posts) if (m.lat * sc.side > 0 && Math.abs(P.gap(sc.s, m.s)) < 90) { P.at(m.s, 0); this._offer(sc, m.x - P.fx * (1.2 + job * 0.9), m.z - P.fz * (1.2 + job * 0.9), -25); }
    for (let d = 22; d <= 80; d += 6) for (let w = -1; w <= 1; w += 2) {
      const s = sc.s + w * (d + job * 2.5);
      P.at(s, sc.side * Math.max(P.read(lane, s), P.read(P.half, s) + 0.8));
      this._offer(sc, P.x, P.z, w > 0 ? 6 : 0);
    }
    return this._best < Infinity;
  }

  /** Weigh one starting place for a marshal: near is good, in the picture is bad, in front of the lens is worst. */
  _offer(sc, x, z, cost) {
    const d = Math.hypot(x - sc.pos.x, z - sc.pos.z);
    if (d < 14 || d > 95 || this.plan.hit(x, z, 0.45) || !this.space.clear(x, z, 0.5)) return;
    const seen = !this.unseen(x, z, 1, 0.9), cd = this.hasCam ? Math.hypot(x - this.camPos.x, z - this.camPos.z) : 99;
    const v = d + cost + (seen ? 200 + Math.max(0, 80 - cd) * 3 : 0);
    if (v < this._best) { this._best = v; this._bx = x; this._bz = z; }
  }

  // ---- in and out of vehicles
  /** Two men, two doors: the operator gets out where his levers are, the other one toward the wreck. Is one side shut, both use the
   *  free one, and the operator comes second: his place at the levers is right beside that door. */
  _craneCrew(sc, v) {
    const load = sc.rig.away(v) > 0 ? 0 : 1, free = [this._doorFree(v, 0), this._doorFree(v, 1)], lever = sc.leverAt ? (sc.leverAt > 0 ? 0 : 1) : 1 - load;
    if (free[0] && free[1]) { this._board(sc, v, J_R2, 0, 1 - lever); this._board(sc, v, J_R1, 1, lever); return; }
    const side = free[0] ? 0 : 1;
    this._board(sc, v, J_R2, 0, side); this._board(sc, v, J_R1, 1, side);
  }
  /** Somebody in a vehicle that has just stopped: sitting inside until the door is open. own: the side of his own seat, if that is laid down. */
  _board(sc, v, job, i, own = -1) {
    if (sc.jobs[job]) return; // somebody does that already: the doctor from beyond the wall
    const S = v.spec, van = S.L > 5.9, outer = v.side > 0 ? 0 : 1;
    let side = own >= 0 ? own : i & 1 || job === J_D3 ? 1 - outer : outer; // one on each side, the next behind them; the seat behind the door on the verge is for the driver who has crashed
    // A rail beside the rear step can leave the front door clear. Choose
    // the actual seat before checking the landing and the step beyond it.
    let mate = this._seated(v, side, van);
    let door = !van && mate ? side + 2 : side;
    if ((!van && mate > 1) || !this._doorFree(v, door)) {
      side = 1 - side;
      mate = this._seated(v, side, van);
      door = !van && mate ? side + 2 : side;
      if ((!van && mate > 1) || !this._doorFree(v, door)) return;
    }
    const c = this._claim(sc, job, v.x, v.z, v.yaw);
    if (!c) return;
    c.veh = v; c.door = door; c.mid = van && mate > 0; c.under = mate > 1 || c.mid && this._middle(c); if (c.under) this.cast.castDraw?.(c.h, false); // nobody sits on somebody else's knees
    c.phase = C_SEAT; c.wait = 0.15 + i * (mate ? 1.6 : 0.55);
    this._sit(c);
    if (!c.mid) this.riders.give(v, door, c.h);
  }
  _seated(v, side, van) {
    let n = 0;
    for (const o of this.crew) if (o.veh === v && o.phase === C_SEAT &&
      (o.door === side || !van && o.door === side + 2)) n++;
    return n;
  }
  /** Where they are on the way out of their seat, t seconds after they moved. */
  _sit(c, t = 0) {
    const v = c.veh, w = boardWay(v.kind, c.door, c.mid, c.phase === C_IN || c.sat && c.cabBag);
    if (!w) return 0;
    boardAt(w, v.body, v.yaw, c.door, t, c.scale, this.ground, c.P, O4, doorFeet);
    this._feetIn(c, t > 0 || !c.mid && !c.sat ? 0 : 1);
    if (c.ofT > 0) {
      const k = smooth(c.ofT / 0.45); O4[0] += c.ofx * k; O4[2] += c.ofz * k; O4[3] += c.ofy * k;
      const F = c.feet; if (F?.on && F.far) for (let i = 0; i < 2; i++) { // one small step with each foot to where the way in begins, instead of sliding there
        const u = clamp((0.45 - c.ofT) / 0.225 - (i === F.first ? 0 : 1), 0, 1), q = smooth(u), o = i * 5; if (q >= 1) continue;
        // One foot can already be close to its mark. Scale its lift to
        // the ankle travel and the turn at the ball of the boot.
        const edge = Math.min(u, 1 - u), turn = wrapPi(F.turn[i] - doorFeet[o + 3]);
        const span = Math.hypot(F.at[i * 3] - doorFeet[o], F.at[i * 3 + 2] - doorFeet[o + 2], .11 * c.scale * turn);
        const lift = .12 * smooth(span / (.08 * c.scale));
        doorFeet[o] = mix(F.at[i * 3], doorFeet[o], q);
        doorFeet[o + 1] = mix(F.at[i * 3 + 1], doorFeet[o + 1], q) + lift * smooth(edge * 2);
        doorFeet[o + 2] = mix(F.at[i * 3 + 2], doorFeet[o + 2], q);
        doorFeet[o + 3] += turn * (1 - q);
        doorFeet[o + 4] = 1 - 0.15 * smooth(edge * 4);
      }
    }
    if (c.phase === C_IN && c.cabBag) {
      const elapsed = w.time - t + .45 - c.ofT, panel = v.bones[5 + c.door].matrixWorld;
      const supported = boardBag(v.body, panel, c.door, t, elapsed, c.scale, c.P, O4);
      if (c.prop === "BAG") {
        const yaw = v.yaw + (c.door ? -1 : 1) * (Math.PI / 2 - DOOR_OPEN);
        this.cast.castBagYaw?.(c.h, 0, yaw, smooth(elapsed / .85));
      }
      if (supported && c.prop === "BAG") {
        if (this.cast.castStowBag?.(c.h, v, c.door)) c.prop = "";
        else this._prop(c, "");
      }
    }
    if (c.cabBag && (c.phase === C_IN || c.sat)) {
      const open = v.doors[c.door];
      pullDoor(v.body, v.bones[5 + c.door].matrixWorld, c.door, open, t, c.scale, c.P, O4);
      // The wrist targets and the fingers follow the same door. Shape
      // the gloves over several frames, including the transfer to the rim.
      if (t < .75) {
        if (!c.cabGrip) {
          const inner = new Float32Array(5), outer = new Float32Array(5);
          c.cabGrip = { inner, outer };
          if (c.door) this.cast.castHands?.(c.h, inner, outer);
          else this.cast.castHands?.(c.h, outer, inner);
        }
        const { inner, outer } = c.cabGrip;
        const brace = smooth((.75 - t) / .34);
        const grip = smooth((.34 - t) / .22) * smooth((open - .26) / .21);
        const sit = smooth((.21 - open) / .20);
        const support = c.door ? HANDS.WORK : HANDS.UPRIGHT;
        const rest = c.door ? HANDS.WORK : HANDS.GRIP;
        for (let i = 0; i < 5; i++) {
          inner[i] = mix(HANDS.LOOSE[i], support[i], brace);
          outer[i] = mix(mix(HANDS.LOOSE[i], HANDS.GRIP[i], grip), rest[i], sit);
        }
      }
    }
    this.cast.castPlace?.(c.h, O4[0], O4[1], O4[2], O4[3], O4[4], doorFeet);
    this.cast.castPose?.(c.h, c.P, 0);
    c.px = O4[0]; c.pz = O4[2]; c.yaw = c.face = O4[3]; c.act = "DOOR"; c.hold = -1; c.now = c.v = 0; c.moving = false;
    return w.time;
  }
  /** Three on a bench: whoever sits in the middle, or has come back, pulls the feet in, so that the others get past their shins. Beside the door they are out first. */
  _feetIn(c, to) {
    if (c.veh.kind !== "rescueTruck") return;
    c.tuck = clamp(c.tuck + clamp(to - c.tuck, -this._dt / 0.45, this._dt / 0.45), 0, 1);
    const k = TUCK * smooth(c.tuck); c.P[12] += k; c.P[14] += k;
  }
  /** The way through a door: past the sill, on both feet beside it, and clear of the open leaf. Three points in W from W[2] on; O4[0] is the heading beside the door. */
  _doorWay(v, door, inward = false) {
    const q = v.pivots[5 + door], w = door & 1 ? -1 : 1, hw = v.spec.W / 2, b = boardWay(v.kind, door, false, inward), cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), bz = b ? b.z : q[2] - 1;
    for (let k = 1; k < 4; k++) {
      const x = w * (k === 1 ? hw + 0.02 : k === 2 && b ? b.x : hw + DOOR_CLEAR[0]), z = k < 3 ? bz : Math.min(bz, q[2] - DOOR_CLEAR[1]);
      W[k * 2] = v.x + cy * x + sy * z; W[k * 2 + 1] = v.z - sy * x + cy * z;
    }
    O4[0] = v.yaw + w * (b ? b.turn : Math.PI / 2);
  }
  _doorFree(v, door) {
    this._doorWay(v, door);
    for (let k = 2; k < 8; k += 2) {
      if (k > 2 && this.plan.hit(W[k], W[k + 1], 0.36)) return false;
      for (let q = 0; q < this.space.wrecks.length; q++) if (this.space.beyond(q, W[k], W[k + 1]) < 0.55) return false; // a wreck right beside it
    }
    return !this._tight(v);
  }
  /** Does another vehicle stand where somebody would step out? For the place `_doorWay` has just put into W. */
  _tight(v) {
    for (const u of this.vehicles) {
      if (u === v || u.state === V_IDLE || u.state !== V_PARKED && u.v > 1.5) continue;
      const cy = Math.cos(u.yaw), sy = Math.sin(u.yaw);
      for (let k = 4; k < 8; k += 2) { const x = W[k] - u.x, z = W[k + 1] - u.z; if (Math.abs(x * cy - z * sy) < u.spec.W / 2 + 0.34 && Math.abs(x * sy + z * cy) < u.spec.L / 2 + 0.34) return true; }
    }
    return false;
  }
  _crewLeft(v) { for (const c of this.crew) if (c.phase !== C_FREE && c.veh === v && !c.sat) return true; return false; }
  _at(sc, job) { const c = sc.jobs[job]; return !!c && c.phase === C_WORK && c.there; }
  /** Doors stand open while somebody is using them. */
  _doors() {
    for (const v of this.vehicles) if (v.state === V_PARKED && !v.staged) for (let k = 0; k < 4; k++) v.doorT[k] = v.ride === k + 1 && !this._doorTaken(v, k) ? 1 : 0;
    for (const c of this.crew) if (c.veh && c.veh.state === V_PARKED && (c.phase === C_OUT || c.phase === C_IN || (c.phase === C_SEAT && !c.sat && c.wait <= 0 || c.phase === C_BACK && c.there && c.first) && this._turnIs(c, c.phase === C_SEAT ? C_OUT : C_IN))) c.veh.doorT[c.door] = 1;
    for (const v of this.vehicles) if (v.state === V_PARKED && !v.staged) for (let k = 0; k < 4; k++) if (Math.abs(v.doorT[k] - v.doors[k]) > 0.02 && this._inDoor(v, k)) v.doorT[k] = v.doors[k]; // not against anybody
  }
  /** Does the door swing through this spot? x out and z ahead of the hinge. Open: on its way out, a little wider; shut: on its way back. */
  _swing(v, k, px, pz, opens) {
    const q = v.pivots[5 + k], cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), dx = px - v.x, dz = pz - v.z, x = (dx * cy - dz * sy) * (k & 1 ? -1 : 1) - Math.abs(q[0]), z = dx * sy + dz * cy - q[2];
    return x > -0.2 && x < (opens ? 1.56 : 1.42) && x * 0.344 + z * 0.939 < (opens ? 0.54 : 0.2) && z > -1.35 && x * x + z * z < (opens ? 2.45 : 2.0); // who stands before the open door is not in its way
  }
  /** Does somebody stand where this door swings? Whoever gets in or out by it knows where to stand. */
  _inDoor(v, k) {
    if (!v.pivots[5 + k]) return false;
    const opens = v.doorT[k] > v.doors[k];
    for (const c of this.crew) if (c.phase > 1 && !c.sat && (c.prop === "BAG" || c.prop === "EXTINGUISHER") && !(c.veh === v && c.door === k)) { // what he carries swings with him
      const s = Math.sin(c.yaw), q = Math.cos(c.yaw), f = c.front && c.act === "LOAD"; for (const r of f ? [-0.12, 0.12] : [0.2, 0.4]) { const a = f ? 0.55 : 0.1; if (this._swing(v, k, c.px - q * r + s * a, c.pz + s * r + q * a, opens)) return true; }
    }
    for (const b of this.space.bodies) {
      if (!b.on) continue;
      const c = b.id < MAX_CREW ? this.crew[b.id] : null, far = b.f > 0.55 && b.yaw === b.yaw ? b.f - 0.12 : 0;
      if (c && c.veh === v && c.door === k && (c.phase === C_OUT || c.phase === C_IN || c.phase === C_BACK && c.there && c.first)) continue;
      if (this._swing(v, k, b.x, b.z, opens) || far && this._swing(v, k, b.x + Math.sin(b.yaw) * far, b.z + Math.cos(b.yaw) * far, opens)) return true; // the body, and a hand held out
      if (opens && v.doors[k] < 0.3 && b.vx * b.vx + b.vz * b.vz > 0.25) for (let u = 0.5; u < 1.6; u += 0.5) if (this._swing(v, k, b.x + b.vx * u, b.z + b.vz * u, true)) return true; // or somebody who is about to walk past it
    }
    return false;
  }

  /** Bags and extinguishers do not turn up in a hand while somebody looks: they come out of a vehicle, unless it burns. */
  _mayTake(c, name) {
    if (!name || c.prop || c.task === T_FIRE) return true;
    const v = c.veh;
    return !!v && (c.px - v.x) ** 2 + (c.pz - v.z) ** 2 < 25 || this.unseen(c.px, c.pz, 1);
  }
  _reachCab(c, near, dt) {
    const v = c.veh, k = c.door, q = v.doors[k];
    if (near >= CAB_REACH || q >= RELEASE_LATCH) return false;
    const close = smooth((.245 - near) / .16) * (1 - smooth((q - .10) / .21));
    if (!c.latch) {
      c.latch = new Float32Array(5);
      this.cast.castHands?.(c.h, c.latch, null);
    }
    const hand = c.latch;
    hand[0] = .15 + .62 * close;
    hand[1] = .05 + .16 * close;
    hand[2] = .16 + .35 * close;
    hand[3] = .22 + .65 * close;
    hand[4] = .42 * close;
    // The next crowd pose is displayed after the next hinge update.
    // Stay on the current leaf if the swing has been stopped.
    const ahead = q < v.doorT[k] ? Math.min(q + dt / OPEN_TIME, v.doorT[k]) : q;
    // The last standing base includes weight transfer and a shorter
    // supporting leg on a slope. Undo the neutral hip height for armTo.
    const hip = c.scale * .9;
    const stance = this.cast._castFrame?.(c.h, 96, O12) && Math.abs(O12[10] - c.py - hip) < .25;
    O4[0] = stance ? O12[9] - O12[3] * hip : c.px;
    O4[1] = stance ? O12[10] - O12[4] * hip : c.py;
    O4[2] = stance ? O12[11] - O12[5] * hip : c.pz;
    O4[3] = c.yaw;
    openDoor(v.bones[5 + k].matrixWorld, k, q, ahead, DOOR_OPEN, near, c.scale, c.P, O4, v.yaw);
    // Still settling over the last step. Hold the arm on the grip
    // without straightening both legs the instant the walk stops.
    this.cast.castBrace?.(c.h, true, .6, false);
    this.cast.castPose?.(c.h, c.P, 0);
    return true;
  }
  _raiseKit(c, t, dt) {
    const yaw = wrapPi(c.yaw - c.veh.yaw);
    if (c.phase === C_BACK) c.cabApproach = yaw;
    const turn = liftBag(c.P, c.door, yaw, t, c.cabApproach);
    this.cast.castBagYaw?.(c.h, -Math.PI / 2 * (1 - turn));
    if (c.phase !== C_BACK || !this._reachCab(c, 0, dt)) this.cast.castPose?.(c.h, c.P, .20);
  }
  _prop(c, name) {
    if (c.prop === name || this.things.change(c, name)) return;
    c.prop = name;
    this.cast.castProp?.(c.h, name || null);
  }
  _act(c, name) {
    if ((name === "ARMS_CROSSED" || name === "HIPS" || name === "THUMBS_UP") && (c.prop === "BAG" || c.prop === "EXTINGUISHER")) name = "IDLE"; // not with something heavy in one hand
    if (c.hold === 2 || c.act === name) return;
    c.hold = -1;
    this.cast.castAct(c.h, name);
    if (c.act === "SWEEP") this.cast.castProp?.(c.h, c.prop || null); // the broom was handed over
    c.act = name;
    if (name === "IDLE" && (c.prop === "EXTINGUISHER" || c.prop === "BAG" || c.phase === C_BACK && this.space.thing(c.px, c.pz, 0.5) < 0.5)) { // nobody folds the arms round one of those, or with an elbow at a door
      const P = c.P; P.fill(0); P[0] = 0.02; P[1] = 0.05; P[4] = (c.id % 3 - 1) * 0.08; P[5] = 0.04 * (c.id % 2); P[6] = 0.06; P[7] = 0.22 + 0.08 * (c.id % 3); P[9] = c.phase === C_BACK && c.prop === "BAG" ? .25 : .10; P[10] = 0.12;
      this.cast.castPose?.(c.h, P, 0.35);
    }
  }

  // ---- getting about
  /** A new goal. near: right up to something, the last step taken facing it. */
  _go(c, x, z, yaw, speed, near = false) {
    // An assignment ends here. Let the walker look into the path ahead,
    // even when the last person they spoke to is behind them.
    if (c.lookK !== 0) this._look(c, 0);
    c.x = x; c.z = z; c.goal = yaw; c.speed = speed; c.near = near; c.leg = 1; c.there = false;
    if (c.act === "HIPS" || c.act === "WORD") this._act(c, "IDLE"); // nobody walks off like that
    if (near) { // they come alongside and then turn to it, so that no foot swings into the car
      const tx = Math.cos(yaw) * STEP_IN, tz = -Math.sin(yaw) * STEP_IN, S = this.space, far = (k) => (x + k * tx - c.px) ** 2 + (z + k * tz - c.pz) ** 2;
      for (let k = far(1) < far(-1) ? 1 : -1, q = 0; q < 2 && c.leg; q++, k = -k) if (S.clear(x + k * tx, z + k * tz, 0.3, c.id, 0.33)) { c.leg = 0; c.ax = x + k * tx; c.az = z + k * tz; }
    }
    c.wayN = 0; c.plan = 0; c.stall = 0; c.mx = c.px; c.mz = c.pz; c.my = c.yaw; c.t = 0;
  }

  /** Corner points of the way to (x, z) in c.way. Far from the wreck they keep to the verge, a few metres at a time. */
  _route(c, x, z) {
    const S = this.space, P = this.plan, W = c.way, here = S.mapped(c.px, c.pz);
    c.wayI = 0;
    if (here && S.mapped(x, z)) {
      const wide = c.prop === "BAG" || c.prop === "EXTINGUISHER";
      c.tight = !wide;
      if (wide) c.wayN = S.path(c.px, c.pz, x, z, 0.47, c.id, W);
      if (!wide || !c.wayN) { c.tight = true; c.wayN = S.path(c.px, c.pz, x, z, 0.33, c.id, W) || S.path(c.px, c.pz, x, z, 0.29, c.id, W); }
      return;
    }
    const h0 = P.locate(c.px, c.pz, c.hint), s0 = P.s, l0 = P.lat; P.locate(x, z);
    const d = P.gap(s0, P.s), sg = Math.sign(l0) || 1, g = sg > 0 ? 1 : 0;
    W[0] = x; W[1] = z; c.wayN = 1;
    if (Math.abs(d) < 5 || h0 < 0) { this._around(c); return; }
    for (let step = 6; step > 1.5; step -= 2) { // the side of the road they are on, off the tarmac, wherever there is a gap
      const s = s0 + Math.sign(d) * step, edge = P.read(P.half, s) + 0.7, most = P.read(P.room[g], s) - 0.5;
      let best = Infinity;
      for (let q = 0; q < 9; q++) {
        const l = q === 0 ? clamp(Math.abs(l0), edge, Math.max(edge, most)) : edge + (q - 1) * 0.7;
        if (l > most && q > 1) break;
        P.at(s, sg * l);
        const px = P.x, pz = P.z, cost = Math.abs(l - Math.abs(l0)) + (l > most ? 3 : 0);
        if (cost >= best || P.hit(px, pz, 0.4) || S.thing(px, pz, 0.5) < 0.4 || !S.straight(c.px, c.pz, px, pz, 0.32)) continue;
        best = cost; W[0] = px; W[1] = pz;
      }
      if (best < Infinity) { this._around(c); return; }
    }
  }
  /** Outside the map: a solid between them and the next point is passed by way of a third one. */
  _around(c) {
    const S = this.space, W = c.way, x = W[0], z = W[1];
    if (S.straight(c.px, c.pz, x, z, 0.36)) return;
    const a = Math.atan2(x - c.px, z - c.pz);
    let best = Infinity;
    for (let r = 1; r < 5; r += 0.8) for (let q = -4; q <= 4; q++) {
      const px = c.px + Math.sin(a + q * 0.4) * r, pz = c.pz + Math.cos(a + q * 0.4) * r, cost = r + Math.hypot(x - px, z - pz);
      if (cost >= best || this.plan.hit(px, pz, 0.4) || S.thing(px, pz, 0.5) < 0.4 || !S.straight(c.px, c.pz, px, pz, 0.36) || !S.straight(px, pz, x, z, 0.36)) continue;
      best = cost; W[0] = px; W[1] = pz; W[2] = x; W[3] = z; c.wayN = 2;
    }
  }

  /**
   * One step. crowd-life.js moves and turns people; here is decided how fast and which way, afresh in every
   * frame, so that they walk the way they face, turn no faster than a person can, and never into anybody.
   */
  _drive(c, dt) {
    const S = this.space, K = this.cast;
    let tx = c.x, tz = c.z, speed = c.speed, stop = false, slip = false, face = c.goal;
    if (c.leg === 0) { tx = c.ax; tz = c.az; face = NaN; }
    if (c.back > 0) { // hands off first
      c.back -= dt;
      const k = c.scene.index;
      if (c.back <= 0) this._drop(c); else if (S.wrecks[k].on) { this._lay(c, c.scene, c.px, c.pz, c.yaw, smooth(1 - c.back / HANDS_UP), c.sliding, dt, c.sliding ? 0 : 0.10); c.hold = 2; }
      this._step(c, 0, 0, c.yaw, dt, false);
      return;
    }
    if ((c.px - c.jx) ** 2 + (c.pz - c.jz) ** 2 > 1) { c.jx = c.px; c.jz = c.pz; c.jamT = 0; } else c.jamT += dt;
    if (this.sidle.step(c, dt)) return;
    if (c.squeeze > 0) { c.squeeze -= c.now > 0 ? dt : dt * 0.2; this._step(c, c.sqx * 0.9, c.sqz * 0.9, NaN, dt, false); return; }
    if (this._giveWay(c, c.halt > 0)) {
      c.halt = 0.4;
      if (this._aside) { tx = this._ax; tz = this._az; speed = Math.max(3.2, speed); c.wayN = 0; } else stop = true;
    } else if (c.halt > 0) { c.halt -= dt; stop = c.halt > 0; if (!stop) c.plan = 0; }
    const dx = tx - c.px, dz = tz - c.pz, d = Math.sqrt(dx * dx + dz * dz);
    if (stop) { this._step(c, 0, 0, c.yaw, dt, false); return; }
    if (c.leg === 0 && (d < 0.14 || d < 0.8 && c.stall > 1) && c.halt <= 0) { c.leg = 1; c.wayN = 0; c.plan = 9; }
    if (d < (c.near && c.leg ? 0.64 : 0.55) && c.halt <= 0) { // the last bit: turn, then settle onto the spot (from the place beside it, which they reach within 14 cm)
      if (c.near && d >= 0.05) face = NaN; // alongside first, then the turn
      const off = face === face ? Math.abs(wrapPi(face - c.yaw)) : 0;
      if (d < (c.near ? 0.05 : 0.035)) {
        this._step(c, 0, 0, face, dt, false);
        if (off > (c.near ? 0.10 : 0.5)) return;
        this._arrive(c); return;
      }
      if (d < 0.22 && c.phase === C_BACK && c.first && c.stall > 0.6 && off < 0.6) { this._step(c, 0, 0, face, dt, false); this._arrive(c); return; } // somebody stands right behind: near enough to get in
      slip = true;
      const v = Math.min(0.75, Math.max(0.24, d * 2.2), d / dt * 0.98), k = off > 1.2 ? 0 : 1;
      if (this._stalled(c, dt)) return;
      if (!k) { this._step(c, 0, 0, face, dt, false); return; }
      S.steer(c.id, dx / d * v, dz / d * v, dt, O2);
      this._step(c, O2[0], O2[1], face, dt, face === face);
      return;
    }
    c.plan -= dt;
    if (c.halt <= 0 && (c.plan <= 0 || c.wayN && c.wayI >= c.wayN) && this._ways > 0) { this._ways--; this._route(c, tx, tz); c.plan = c.wayN ? 2.2 + (c.id % 5) * 0.21 : 1.1; c.lost = c.wayN ? 0 : c.lost + 1; }
    if (!c.wayN && c.halt <= 0 && (c.tries < 4 || c.phase === C_WORK && c.scene.beyond && c.task === T_WAIT)) { // no way there: not head first into the wall, but somewhere else
      if (c.lost > 1 && c.phase === C_WORK) { c.lost = 0; this._stuck(c); return; }
      this._step(c, 0, 0, c.yaw, dt, false);
      this._stalled(c, dt);
      return;
    }
    let gx = tx, gz = tz, left = d;
    if (c.halt <= 0) {
      const W = c.way;
      while (c.wayI < c.wayN - 1 && (W[c.wayI * 2] - c.px) ** 2 + (W[c.wayI * 2 + 1] - c.pz) ** 2 < 0.12) c.wayI++;
      if (c.wayI < c.wayN) { gx = W[c.wayI * 2]; gz = W[c.wayI * 2 + 1]; left = Math.hypot(gx - c.px, gz - c.pz); if (left < 0.25 && c.wayI === c.wayN - 1 && d > 1) c.wayI++; for (let k = c.wayI + 1; k < c.wayN; k++) left += Math.hypot(W[k * 2] - W[k * 2 - 2], W[k * 2 + 1] - W[k * 2 - 1]); }
    }
    if (this._stalled(c, dt)) return;
    const ex = gx - c.px, ez = gz - c.pz, e = Math.sqrt(ex * ex + ez * ez) || 1e-6;
    speed = Math.min(speed, 0.45 + Math.sqrt(2 * 1.5 * Math.max(0, d - 0.3)));
    if (speed > 1.9 && (S.thing(c.px, c.pz, 0.6) < 0.6 || this.plan.hit(c.px, c.pz, 0.6) || S.thing(c.px + ex / e * 0.9, c.pz + ez / e * 0.9, 0.55) < 0.55 || this.plan.hit(c.px + ex / e * 0.9, c.pz + ez / e * 0.9, 0.5))) { speed = 1.9; c.v = Math.min(c.v, Math.max(1.9, c.now - dt * 6)); } // no running where it is narrow
    c.v = Math.min(speed, c.v + dt * (speed > 2.5 ? 4 : 2.6));
    S.steer(c.id, ex / e * c.v, ez / e * c.v, dt, O2);
    // A helper beside an overturned car can step sideways while watching
    // the driver emerge. Turning all the way round in place blocks the exit.
    const aside = c.task === T_HOST && c.scene?.drv?.phase === "crawls out";
    this._step(c, O2[0], O2[1], O2[0] * O2[0] + O2[1] * O2[1] < 0.003 ? Math.atan2(S.wayX, S.wayZ) : NaN, dt, aside);
  }

  /** Not a step further for a while: after 3 s another way, after 8 s another place. */
  _stalled(c, dt) {
    const gone = (c.px - c.mx) ** 2 + (c.pz - c.mz) ** 2 > 0.09;
    if (gone || c.turns < 3 && Math.abs(wrapPi(c.yaw - c.my)) > 0.5) { c.turns = gone ? 0 : c.turns + 1; c.mx = c.px; c.mz = c.pz; c.my = c.yaw; c.stall = 0; return false; }
    c.stall += dt;
    if (c.stall > 3 && c.stall - dt <= 3) c.plan = 0;
    if (c.stall < (c.task === T_HOME ? 4 : (c.task === T_WAIT || c.task === T_STANDBY) && c.phase === C_WORK && this._facing(c) ? 1.5 : 8)) return false; // on the way back nobody waits for long, any other place will do; nor does one who only looks for a place to stand, chest to chest with somebody
    this._stuck(c);
    return true;
  }

  /** Does somebody stand right before him? */
  _facing(c) { const s = Math.sin(c.yaw), k = Math.cos(c.yaw); for (const o of this.crew) if (o !== c && o.phase === C_WORK) { const dx = o.px - c.px, dz = o.pz - c.pz; if (dx * dx + dz * dz < 0.9 && dx * s + dz * k > 0.4) return true; } return false; }

  /** Hand one step to crowd-life.js. face NaN: the way they go; slip: small steps sideways or back are fine. */
  _step(c, vx, vz, face, dt, slip) {
    const K = this.cast, S = this.space, G = c.scene?.rig;
    if (G && (vx || vz)) for (const o of this.crew) { // somebody bends over the rope he ties or over something on the ground: round him, or wait the two seconds
      if (o === c || !o.there || o.phase !== C_WORK || o.scene !== c.scene || o.act !== "RIGS" && o.act !== "PICKS" || o.act === "RIGS" && !(o.task === T_GUIDE && G.guides[o.arg].state < 2)) continue;
      const dx = c.px - o.px - Math.sin(o.yaw) * 0.35, dz = c.pz - o.pz - Math.cos(o.yaw) * 0.35, d = dx * dx + dz * dz, to = vx * dx + vz * dz; if (d > 1.05 || to >= 0) continue;
      vx -= (dx * to) / d; vz -= (dz * to) / d; if (!S.safe(c.id, vx, vz, dt)) vx = vz = 0;
    }
    const by = c.free || c.task === T_GUIDE ? null : this._drivesBy(c); if (by) { vx = vz = 0; face = c.prop === "BAG" || c.prop === "EXTINGUISHER" ? c.yaw : Math.atan2(Math.cos(by.yaw) * by.side, -Math.sin(by.yaw) * by.side); } // he stops and faces it: that way he takes up least room, unless something hangs from his hand
    let v = Math.sqrt(vx * vx + vz * vz), dir = v > 0.02 ? Math.atan2(vx, vz) : c.yaw;
    const tightly = c.free || c.phase === C_BACK && (c.x - c.px) ** 2 + (c.z - c.pz) ** 2 < 9; // round the open doors of a vehicle every step is measured
    const want = face === face ? face : dir, d = wrapPi(want - c.yaw), most = v > 2.4 ? 3.4 : v > 0.3 || tightly ? 2.7 : 2.2; // on the spot a quarter turn takes about a second, with small steps
    let w = clamp(d * (v > 0.3 || tightly ? 5 : 4), -most, most);
    if (Math.abs(d) < 0.004) w = 0;
    v *= 1 - 0.85 * (K.castLow?.(c.h) || 0); // on the feet first
    if (Math.abs(d) > 0.12 && (c.prop === "BAG" || c.prop === "EXTINGUISHER") && !c.free && (S.thing(c.px, c.pz, 0.73) < 0.72 || this.plan.hit(c.px, c.pz, 0.7))) { // what they carry swings with them: round the free way
      const q = Math.sign(d);
      if (c.asideT > 0 && !c.there && S.safe(c.id, Math.sin(c.aside) * 0.4, Math.cos(c.aside) * 0.4, dt) && this._besides(c, Math.sin(c.aside) * dt, Math.cos(c.aside) * dt)) { c.asideT -= dt; w = 0; v = 0.4; dir = c.aside; slip = true; }
      else if ((c.spinT -= dt) > 0 && q !== c.spin && this._swings(c, -q, 2 * Math.PI - Math.abs(d))) w = -q * most; // the long way round, once begun
      else if (!this._swings(c, q, Math.abs(d))) {
        c.asideT = 0;
        if (this._swings(c, -q, 2 * Math.PI - Math.abs(d))) { w = -q * most; c.spin = -q; c.spinT = 2.5; }
        else { // a step away from it first, or the other way of holding it
          const a = c.yaw + q * 0.35, k = c.front && c.act === "LOAD" ? a : a - Math.PI / 2;
          w = 0; v = 0;
          for (let n = c.there ? 5 : 0; n < 5 && !v; n++) { const e = k + Math.PI + (n & 1 ? 1 : -1) * ((n + 1) >> 1) * 0.7; vx = Math.sin(e) * 0.4; vz = Math.cos(e) * 0.4; if (S.safe(c.id, vx, vz, dt) && this._besides(c, vx * dt * 2, vz * dt * 2)) { v = 0.4; dir = c.aside = e; c.asideT = 0.5; slip = true; } }
          if (!v && c.act === "LOAD" && c.swap <= 0) {
            c.front = !c.front;
            if (this._swings(c, q, Math.abs(d)) || this._swings(c, -q, 2 * Math.PI - Math.abs(d))) c.swap = 3; else c.front = !c.front;
          }
        }
      }
    }
    if (w && !c.free && (c.prop === "BAG" || c.prop === "EXTINGUISHER")) { // and never into anything, however small the turn
      const f = c.front && c.act === "LOAD", D = S.burden(c.px, c.pz, c.yaw + Math.sign(w) * 0.06, f);
      if (D < 0.015 && D < S.burden(c.px, c.pz, c.yaw, f) - 1e-4 || !S.turns(c.id, c.yaw + Math.sign(w) * 0.06)) w = 0;
    }
    if (!slip && v > 0) { // feet go where the body points
      const off = wrapPi(dir - c.yaw), lim = 0.42;
      if (Math.abs(off) > (S.beside < 0.6 ? 0.6 : 1.35)) v = 0; else if (Math.abs(off) > lim) { v *= Math.max(0.25, Math.cos(off)); dir = c.yaw + clamp(off, -lim, lim); }
    }
    if (v > 0.08 && v < 0.2 && S.thing(c.px, c.pz, 0.6) >= 0.6 && !this.plan.hit(c.px, c.pz, 0.6)) v = 0.2; // the slowest step there is: with less they would stand there for good
    S.berth(c.id, c.phase !== C_WORK ? 0.02 : c.task === T_ERRAND ? 0.20 : 0.08); // on the way into a vehicle they have to queue close
    if (v > 0.5 && !c.free && !(c.squeeze > 0)) { // they see what is coming and slow down for it, instead of running up to it and stopping dead
      const sx = Math.sin(dir), sz = Math.cos(dir), top = Math.min(v, c.now + 0.6); let u = top;
      for (let n = 0; n < 5 && u > 0.4 && !S.safe(c.id, sx * u, sz * u, u / (2 * SOFT) + 0.10); n++) u *= 0.7;
      if (u < top) v = Math.max(0.35, u);
    }
    if (tightly && !c.free) {
      // After stepping aside with the bag, plant before changing feet.
      // Build speed along the new path only. Carrying the old sideways
      // velocity here could push the bag into an open door.
      v = Math.min(v, 0.9);
      const along = c.mvx * Math.sin(dir) + c.mvz * Math.cos(dir);
      if (v >= 0.2 && along < -0.1) {
        c.plantTurn = true;
        v = 0;
      } else if (c.plantTurn) {
        const next = Math.max(0.2, along + HARD * Math.min(dt, 0.05));
        c.plantTurn = next < v;
        v = Math.min(v, next);
      }
    } else c.plantTurn = false;
    if (v > 0) {
      vx = Math.sin(dir) * v; vz = Math.cos(dir) * v;
      const clear = !this._toLoad(c, vx, vz) && (c.free ? S.mates(c.id, vx, vz, dt)
        : (c.squeeze > 0 ? S.stepFits(c.id, vx, vz, dt, true) : S.safe(c.id, vx, vz, dt))
          && this._besides(c, vx * dt * 2, vz * dt * 2));
      if (!clear) { v = 0; c.squeeze = 0; }
    }
    // Nobody stops dead or changes his mind about a direction within a thirtieth of a second: as fast as legs can do it, unless something is in the way
    if (v < 0.2) vx = vz = v = 0;
    const ax = vx - c.mvx, az = vz - c.mvz, far = Math.sqrt(ax * ax + az * az), can = HARD * Math.min(dt, 0.05);
    if (far > can && !(c.squeeze > 0) && !tightly) {
      const ux = c.mvx + ax / far * can, uz = c.mvz + az / far * can, u = Math.sqrt(ux * ux + uz * uz), until = u / (2 * HARD) + 0.08; // all of the way he needs to stop has to be free
      if (u < 0.2) { if (v > 0) { vx *= 0.2 / v; vz *= 0.2 / v; v = 0.2; } } // the first step
      else if (!this._toLoad(c, ux, uz) && S.safe(c.id, ux, uz, dt) && S.safe(c.id, ux, uz, until * 0.45) && S.safe(c.id, ux, uz, until) && this._besides(c, ux * until, uz * until)) { vx = ux; vz = uz; v = u; }
      else if (vx * c.mvx + vz * c.mvz < 0) vx = vz = v = 0; // no space to brake with the bag: plant before reversing
    }
    c.mvx = vx; c.mvz = vz;
    K.castStop?.(c.h);
    if (v >= 0.2) { K.castWalk(c.h, c.px + vx / v, c.pz + vz / v, v); c.moving = true; }
    else { v = 0; c.moving = false; }
    c.v = Math.min(c.v, v + 0.5);
    c.wv = tightly ? w : w === 0 && !(Math.abs(d) < 0.004) ? 0 : c.wv + clamp(w - c.wv, -16 * dt, 16 * dt); // a body has to get going to turn as well; where it must not turn it stops
    c.face = c.yaw + c.wv / (c.moving ? 7 : 4.5);
    K.castYaw?.(c.h, c.face);
    c.now = v;
  }

  /** A vehicle that rolls past within a hand's breadth of his shoulders; side: on which side of him its flank is. */
  _drivesBy(c) {
    for (const v of this.vehicles) {
      if (v.state === V_IDLE || v.state === V_PARKED || v.v < 0.2) continue;
      const dx = v.x - c.px, dz = v.z - c.pz, s = Math.sin(v.yaw), q = Math.cos(v.yaw), x = dx * q - dz * s;
      if (Math.abs(x) < v.spec.W / 2 + 0.42 && Math.abs(x) > v.spec.W / 2 && Math.abs(dx * s + dz * q) < v.spec.L / 2 + 0.3) { BY.yaw = v.yaw; BY.side = x > 0 ? 1 : -1; return BY; }
    }
    return null;
  }

  /** Keep the approach clear during the whole roll. A last step can
   * leave a boot planted under a wheel even after the person stops. */
  _toLoad(c, vx, vz) {
    const sc = c.scene;
    if (!sc) return false;
    const rolling = sc.righting > 0 && sc.righting < 1 && c.task !== T_PUSH;
    if (!rolling && (sc.loaded !== 1 || sc.lift < L_RAISE || sc.lift > L_LOWER || sc.over >= 1)) return false;
    const d = this.space.beyond(sc.index, c.px, c.pz);
    if (d >= (rolling ? 3.5 : 2)) return false;
    const x = c.px + vx * 0.4, z = c.pz + vz * 0.4;
    const room = rolling ? this._rollRoom(sc, x, z) : sc.lift === L_RAISE ? 0.80 : 1.2;
    return this.space.beyond(sc.index, x, z) < Math.min(room, d - 0.02);
  }
  /** Can they turn this far (q: 1 to the left) without knocking against something with what they carry? */
  _swings(c, q, far) {
    for (let a = 0.25; a < far + 0.25; a += 0.25) if (this.space.burden(c.px, c.pz, c.yaw + q * Math.min(a, far), c.front && c.act === "LOAD") < 0.015) return false;
    return true;
  }
  /** Would this step take them into a vehicle on the move? The ones that stand are on the map. */
  _besides(c, dx, dz) {
    for (const v of this.vehicles) {
      if (v.state === V_IDLE || v.state === V_PARKED || v.v < 1.5) continue;
      const x = c.px - v.x, z = c.pz - v.z;
      if (x * x + z * z > 64) continue;
      const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), hw = v.spec.W / 2 + 0.45, hl = v.spec.L / 2 + 0.6;
      const now = Math.max(Math.abs(x * cy - z * sy) - hw, Math.abs(x * sy + z * cy) - hl), then = Math.max(Math.abs((x + dx) * cy - (z + dz) * sy) - hw, Math.abs((x + dx) * sy + (z + dz) * cy) - hl);
      if (then < 0 && then < now) return false;
    }
    return true;
  }

  _gapAt(x, z, r) { return this.space.thing(x, z, r) > r - 0.01 && !this.plan.hit(x, z, r); }
  /** Does a colleague walk past right beside them? */
  _comesBy(c) {
    for (const o of this.crew) if (o !== c && o.h >= 0 && o.now > 0.15 && (o.px - c.px) ** 2 + (o.pz - c.pz) ** 2 < 1.7) return true;
    return false;
  }
  /** Is somebody close beside them, or about to be? c.tuck: on which side, 1 left, -1 right. */
  _passing(c, dt) {
    let near = 1.05, side = 0; const s = Math.sin(c.yaw), k = Math.cos(c.yaw), C = this.crew, E = this.scenes;
    for (let i = 0; i < C.length + E.length; i++) {
      const o = i < C.length ? C[i] : E[i - C.length].drv; if (!o || o === c || i < C.length && o.h < 0) continue;
      const dx = (i < C.length ? o.px : o.x) - c.px, dz = (i < C.length ? o.pz : o.z) - c.pz, d = Math.hypot(dx, dz), l = dx * k - dz * s;
      if (d < near && d > 0.05 && Math.abs(l) < 0.75 && dx * s + dz * k > -0.35) { near = d; side = l > 0 ? 1 : -1; }
    }
    if (side) { if (!(c.tuckT > 0)) c.tuck = side; c.tuckT = 0.35; } else c.tuckT = Math.max(0, (c.tuckT || 0) - dt);
    return side !== 0;
  }
  _faceToFace(c) {
    const s = Math.sin(c.yaw), k = Math.cos(c.yaw);
    for (const o of this.crew) {
      if (o === c || o.phase <= C_SEAT || o.sat) continue;
      const dx = o.px - c.px, dz = o.pz - c.pz;
      if (dx * dx + dz * dz < .68 ** 2 && dx * s + dz * k > .35 && Math.abs(dx * k - dz * s) < .38) return true;
    }
    return false;
  }
  _elbowBeside(c) {
    const driver = c.scene?.drv;
    if (!driver?.out || (driver.x - c.px) ** 2 + (driver.z - c.pz) ** 2 > 1.1 ** 2) return false;
    const C = this._bones(c.scene);
    if (!C) return false;
    // The two upper arms end at the elbows. Check height and lateral reach
    // against this worker's own side of the path.
    const a = Math.cos(c.yaw), b = Math.sin(c.yaw);
    for (let j = 31; j <= 73; j += 42) {
      const x = C[j] - c.px, z = C[j + 2] - c.pz, height = (C[j + 1] - c.py) / c.scale;
      if (height > 0.85 && height < 1.46 && x * x + z * z < 0.58 ** 2 &&
          (x * a - z * b) * c.tuck > 0.10) return true;
    }
    return false;
  }
  /** Something heavy in the hand hangs still at their side; where it is narrow they hold it before them with both arms. */
  _burden(c, dt) {
    if (c.hold > 0 || c.act !== "IDLE" && c.act !== "LOAD") return;
    const load = c.prop === "BAG" || c.prop === "EXTINGUISHER", tightBy = c.now > 0 && (this.space.beside < 0.6 || this.plan.hit(c.px, c.pz, 0.6) !== 0), past = this._passing(c, dt), by = (c.nearBy = tightBy || past ? 0.7 : Math.max(0, (c.nearBy || 0) - dt)) > 0; // and a moment longer: not in and out with every post they pass
    if (!load && !by) { if (c.act === "LOAD") this._act(c, "IDLE"); return; }
    if (load && !((c.swap -= dt) > 0)) { // beside them if there is room for it
      const S = this.space, s = Math.sin(c.yaw), k = Math.cos(c.yaw), f = S.burden(c.px, c.pz, c.yaw, true), h = S.burden(c.px, c.pz, c.yaw, false);
      if ((c.front ? !c.tight && this._gapAt(c.px - k * 0.36, c.pz + s * 0.36, 0.32) || f < 0.01 && h > 0.03 : (c.tight || h < 0.01) && f > 0.03) && this._gapAt(c.px + (s - k) * 0.28, c.pz + (k + s) * 0.28, 0.15)) { c.front = !c.front; c.swap = 0.6; c.moves = 0.5; }
    }
    c.runs += clamp((c.now > (c.runs > 0.5 ? 2.1 : 2.6) ? 1 : 0) - c.runs, -3.5 * dt, 3.5 * dt); c.goes += clamp((c.now > 0 ? 1 : 0) - c.goes, -5 * dt, 5 * dt);
    const P = c.P, r = smooth(c.runs), g = smooth(c.goes), s = Math.sin(this.cast.castStride ? this.cast.castStride(c.h) : (c.gait += dt * c.now * (r > 0.5 ? 2.55 : 4.5))); // the arms go with the legs
    const O = this.cast.castSwing?.(c.h) ?? null; // the free arm swings the way this person walks
    P.fill(0);
    if (!load) { // close to the car the arms stay down, and who passes somebody takes the arm on that side before his body
      P[5] = -0.08 * s * g; P[8] = 0.08 * s * g; P[7] = P[10] = 0.22;
      // Side-stepping through a queue can put somebody directly
      // ahead. Folding an arm across the chest then puts the wrist
      // into their sleeve. Keep both hands low against the hips.
      if (c.sidle && this._faceToFace(c)) {
        P[5] = P[8] = -.14;
        P[6] = P[9] = -.07;
        P[7] = P[10] = .24;
      } else if (c.tuckT > 0) tuckArm(P, c.tuck, this._elbowBeside(c));
    }
    else if (c.front) { P[0] = 0.05; P[5] = P[8] = 0.40; P[6] = -0.45; P[9] = -0.55; P[7] = P[10] = 1.35; }
    else { // from a walk to a run and back without a jump: how much of each
      // Keep the inside face of the case clear of the moving thigh.
      const bag = c.phase === C_BACK && c.prop === "BAG" && c.veh.kind === "medicalCar";
      P[0] = 0.2 * r; P[1] = 0.05 * (1 - r); P[8] = 0.05 * r;
      P[9] = bag ? mix(.308, .26, r) : mix(.10, .16, r); P[10] = mix(.12, .55, r);
      if (O) { P[5] = g * (O[13] + O[5]); P[6] = g * (O[14] + 0.5 * O[6]); P[7] = mix(0.3, O[15] + O[7], g); P[18] = g * (O[16] + O[8]); }
      else { P[5] = g * mix(-0.32 * s, 0.2 - 0.75 * s, r); P[7] = mix(0.3, 1.3, r) - 0.18 * r * g * s; }
      if (c.tuckT > 0 && c.tuck > 0) { P[5] = 0; P[6] = -0.10; P[7] = 0.12; P[18] = 0; } // the right hand holds the load: no turn with it, the free arm hangs close and still
    }
    c.moves = Math.max(0, (c.moves || 0) - dt);
    this.cast.castPose?.(c.h, P, 0.18 + 0.3 * c.moves); // from the side to the front with it takes a moment
    c.act = "LOAD"; c.hold = -1;
  }

  /** No way there: somebody or something is in the way. Find another place, or for a door wait and try again. */
  /** They stand so that nobody can move: one goes out between the others, once and at a walk. Better than to stand there for good. */
  _squeeze(c) {
    const S = this.space, g = Math.atan2(c.x - c.px, c.z - c.pz);
    for (let k = 0; k < 12; k++) {
      const a = g + (k & 1 ? 1 : -1) * ((k + 1) >> 1) * Math.PI / 6, x = Math.sin(a), z = Math.cos(a);
      let free = true, room = S.thing(c.px, c.pz, 0.36);
      for (let l = 0.15; l < 1.5 && free; l += 0.15) { const r = S.thing(c.px + x * l, c.pz + z * l, 0.36); free = r >= Math.min(0.30, room + 0.02) && !this.plan.hit(c.px + x * l, c.pz + z * l, 0.3); room = r; } // past people, never into a thing
      if (!free || !S.clear(c.px + x * 1.4, c.pz + z * 1.4, 0.32, c.id) || !S.canPass(c.id, x * 1.4, z * 1.4)) continue;
      c.squeeze = 1.5; c.sqx = x; c.sqz = z; c.halt = 0;
      return true;
    }
    return false;
  }
  _stuck(c) {
    c.stall = 0; c.wayN = 0; c.plan = 0; c.v = 0;
    c.tries++;
    this._step(c, 0, 0, c.yaw, 1 / 60, false);
    if (c.jamT > 15 && this._squeeze(c)) { c.jamT = 0; return; }
    if (c.phase !== C_WORK) { c.wait = 0.4 + this._rand(); return; }
    if (c.near && Math.hypot(c.x - c.px, c.z - c.pz) < 0.06 || !c.near && Math.hypot(c.x - c.px, c.z - c.pz) < 0.3) { this._arrive(c); return; }
    this.space.release(c.id);
    c.skip = c.task; c.skipT = 5; c.task = T_NONE; c.think = 0;
  }
  _arrive(c) {
    if (c.near && c.prop === "BAG") { c.carry = ""; this._prop(c, ""); } // the bag goes on the ground beside them
    c.there = true; c.t = 0; c.v = c.now = c.mvx = c.mvz = 0; c.moving = false; c.idle = 0; c.stage = 0; }

  /** Which outline somebody has at this moment. */
  _outline(c) {
    if (c.kitGrip) return "reach";
    if (c.moving) return c.now > 2.4 ? "run" : !c.tight && (c.prop === "BAG" || c.prop === "EXTINGUISHER") ? "carry" : "walk";
    return c.there ? c.kind : "stand";
  }

  // A patch of burning fuel can reach a flag post well beyond the
  // wreck. Check active fires near the person, not just the incident.
  _hotAt(sc, x, z, margin = 0) {
    let hot = null, best = 1;
    for (const f of sc.flames) {
      const r = Math.max(1.85, (f.radius || 1.4) + .35) + margin;
      const d = ((x - f.pos.x) ** 2 + (z - f.pos.z) ** 2) / (r * r);
      if (d < best) { best = d; hot = f.pos; }
    }
    return hot;
  }

  /** Get clear now. The normal task search can take several frames, and
   * finding a safe destination does not guarantee a safe first step. */
  _withdraw(c, sc, dt) {
    const f = this._hotAt(sc, c.px, c.pz, c.heat ? .38 : 0);
    if (!f) { c.heat = false; return false; }
    const S = this.space;
    if (!c.heat) {
      this._letGo(c); S.release(c.id);
      c.heat = true; c.there = c.scanning = c.free = false;
      if (c.phase === C_WORK) c.task = T_NONE;
      c.think = c.wait = c.squeeze = c.plan = c.wayN = 0;
      c.leg = 1; c.kind = "stand";
    }
    if (c.back > 0) { this._drive(c, dt); return true; }
    if (c.act !== "IDLE" && c.act !== "LOAD") this._act(c, "IDLE");
    this._look(c, 1, f.x, f.y + .35, f.z);
    const dx = c.px - f.x, dz = c.pz - f.z;
    const away = dx * dx + dz * dz > .01 ? Math.atan2(dx, dz) : Math.atan2(c.px - sc.pos.x, c.pz - sc.pos.z);
    let vx = 0, vz = 0;
    for (let k = 0; k < 17; k++) {
      const a = away + Math.ceil(k / 2) * (k % 2 ? .24 : -.24);
      const x = 2.25 * Math.sin(a), z = 2.25 * Math.cos(a);
      if (!S.safe(c.id, x, z, .12) || !this._besides(c, x * dt * 2, z * dt * 2)) continue;
      vx = x; vz = z;
      break;
    }
    this._step(c, vx, vz, away + Math.PI, dt, true);
    this._burden(c, dt);
    return true;
  }

  _stepCrew(c, dt) {
    const K = this.cast, sc = c.scene, p = this._v0, S = this.space;
    if (!K.castPos(c.h, p)) { this._lost(c); return; } // taken back by crowd-life
    if (c.latch && (c.phase !== C_BACK || !c.first || c.prop !== "BAG" ||
        c.veh.doors[c.door] >= RELEASE_LATCH || !c.there && Math.hypot(c.x - p.x, c.z - p.z) >= CAB_REACH)) {
      this.cast.castHands?.(c.h);
      c.latch = null;
    }
    K.castSill?.(c.h, c.phase === C_IN && c.wayI === 0 ? c.veh : null, c.door);
    K.castBrace?.(c.h, c.hold > 0, c.prop === "BAG" || c.prop === "EXTINGUISHER" ? 0.6 : 0);
    c.px = p.x; c.pz = p.z; c.py = p.y; S.about(c.px, c.pz);
    if (((c.beat = (c.beat | 0) + 1) & 7) === 0) c.tightly = this.plan.hit(c.px, c.pz, 0.5) ? 1 : 1 - clamp((S.room(c.px, c.pz, c.id) - 0.35) / 0.45, 0, 1);
    K.castCalm?.(c.h, c.tightly || 0);
    c.yaw = wrapPi(c.yaw + wrapPi(c.face - c.yaw) * (1 - Math.exp(-(c.moving ? 7 : 4.5) * dt)));
    const known = c.hint >= 0, lat0 = c.lat;
    c.hint = this.plan.locate(c.px, c.pz, c.hint); c.s = this.plan.s; c.lat = this.plan.lat;
    c.vl = known ? (c.lat - lat0) / dt : 0;
    const scared = !!K.castScared?.(c.h);
    if (c.phase !== C_SEAT) { S.body(c.id, c.px, c.pz, 0.3, this._outline(c), c.yaw); if (c.prop === "BAG" || c.prop === "EXTINGUISHER") { const f = c.front && c.act === "LOAD"; S.holding(c.id, f ? 0.52 : 0.3, f ? 0.3 : BAG_OUT); } }
    if (scared) { // crowd-life runs the show until they are safe
      c.lookK = -1;
      if (c.phase === C_WORK) { c.task = T_NONE; S.release(c.id); }
      c.squeeze = 0; c.there = false; c.moving = true; c.wayN = 0; c.plan = 0; c.back = 0; c.halt = 0; c.think = 0.3; c.free = c.near = false; if (c.hold > 0) this._drop(c);
      return;
    }
    if ((c.phase === C_WORK || c.phase === C_BACK) && (c.heat || sc.flames.length) && this._withdraw(c, sc, dt)) return;
    if (c.wait > 0) { c.wait -= dt; if (c.phase === C_SEAT) { this._sit(c); if (c.wait <= 0 && this._traffic(c)) c.wait = 0.4; } else this._step(c, 0, 0, c.yaw, dt, false); return; }
    if ((c.phase === C_WORK || c.phase === C_BACK) && this.things.step(c, dt)) return;
    // After a squeeze, recover the case as soon as the medic has
    // room to turn back and take the handle again.
    const item = c.leftKit;
    if (item?.on && !c.prop && !c.sidle && c.phase === C_WORK && c.carry === item.name &&
        c.hold <= 0 && !c.near && c.back <= 0 && Math.hypot(item.x - c.px, item.z - c.pz) < 0.53 &&
        this.things.collect(c, dt)) return;
    switch (c.phase) {
      case C_SEAT: {
        const v = c.veh;
        if (c.sat) { if (v.state === V_PARKED) this._sit(c); else this._free(c, true); return; } // back on board: they sit there until it drives away
        this._sit(c);
        if (c.under && (sc.pack || sc.driverDone || sc.driver >= 2 && !(c.job === J_T4 && this.unseenWreck(sc)))) { c.sat = true; return; } // not needed any more: stays on board
        if (!this._turnIs(c, C_OUT)) return;
        if (c.under) { if (this._middle(c)) return; c.under = false; this.cast.castDraw?.(c.h, true); }
        if (v.doors[c.door] < 0.92) return;
        if (this._traffic(c)) { c.wait = 0.4; return; } // one more look: something may have come up while the door opened
        c.phase = C_OUT; c.t = 0; c.free = true; c.wayI = 1;
        return;
      }
      case C_OUT:
        if (!this._through(c, 1, dt)) return;
        c.free = false; c.phase = C_WORK; c.task = T_NONE; c.think = 0;
        return;
      case C_WORK: this._work(c, sc, dt); return;
      case C_BACK: {
        c.t += dt;
        const v = c.veh;
        if (v.state !== V_PARKED) { this._free(c, false); return; } // it has gone without them
        if (this.things.collect(c, dt)) return;
        if (c.first || (c.first = this._mayBoard(c))) this._doorWay(v, c.door, true); else this._queueAt(c);
        if ((W[6] - c.x) ** 2 + (W[7] - c.z) ** 2 > 0.01) { const t = c.t; this._go(c, W[6], W[7], Math.atan2(v.x - W[6], v.z - W[7]), c.speed); c.t = t; }
        if (!c.there) {
          // Finish a gesture made in the queue before walking through the door.
          c.kind = "stand";
          if (c.act !== "IDLE" && c.act !== "LOAD") this._act(c, "IDLE");
          this._drive(c, dt);
          if (!c.there) this._burden(c, dt);
          if (c.prop === "BAG" && v.kind === "medicalCar" && c.door < 2) {
            this.cast.castBagYaw?.(c.h, c.front ? 0 : -Math.PI / 2);
            if (c.first && c.there) this._raiseKit(c, 0, dt);
            else if (c.first) this._reachCab(c, Math.hypot(c.x - c.px, c.z - c.pz), dt);
          }
          if (c.t > 60 && this.unseen(c.px, c.pz, 1, 0.9) || c.t > 90) this._free(c, false);
          return;
        }
        if (c.t > 60 && this.unseen(c.px, c.pz, 1, 0.9) || c.t > 120) { this._free(c, false); return; } // a door that never opens keeps nobody here
        this._step(c, 0, 0, c.goal, dt, false);
        if (!c.first) { this._linger(c, sc, dt, this._focus(sc)); return; }
        if (c.act !== "IDLE") this._act(c, "IDLE");
        if (c.prop === "BAG" && v.kind === "medicalCar" && c.door < 2) this._raiseKit(c, Math.max(0, (v.doors[c.door] - .04) * .485), dt);
        if (!this._turnIs(c, C_IN)) return;
        if (v.doors[c.door] < 0.92) return;
        const mid = v.spec.L > 5.9 && this._another(c); // who comes first moves over for the next one
        if (mid) { let taken = false; for (const o of this.crew) if (o !== c && o.veh === v && o.mid && !o.under && !o.sat && (o.phase === C_SEAT || o.phase === C_OUT || o.phase === C_IN)) taken = true; if (taken) return; } // from the other side, at this moment
        // Keep the same case in the same hand on the approach. The
        // medic is still several steps outside when the door opens.
        c.cabBag = v.kind === "medicalCar" && c.door < 2 && c.prop === "BAG";
        if (!c.cabBag && c.stoop > 0) return;
        c.phase = C_IN; c.t = c.stall = 0; c.free = true; c.wayI = 0;
        if (!c.cabBag) this._prop(c, "");
        c.mid = mid;
        for (const o of this.crew) if (o !== c && o.sat && o.veh === v && o.mid === c.mid && (mid || o.door === c.door)) this.cast.castDraw?.(o.h, false); // his seat, behind the glass
        return;
      }
      case C_IN:
        if (this._through(c, -1, dt)) { c.phase = C_SEAT; c.sat = true; S.drop(c.id); }
        return;
      default:
    }
  }

  /** Is another vehicle about to pass on the side where they get out? */
  _traffic(c) {
    const P = this.plan;
    this._doorWay(c.veh, c.door); P.locate(W[6], W[7]);
    const s = P.s, lat = P.lat;
    if (c.waited < 24) for (const o of this.crew) if (o !== c && (o.phase === C_WORK || o.phase === C_BACK) && !o.there && (o.px - W[6]) ** 2 + (o.pz - W[7]) ** 2 < 2.6) { c.waited += 0.4; return true; } // somebody on his way past the door goes by first
    if (c.waited < 40 && this._tight(c.veh)) { c.waited += 0.4; return true; } // the one beside them leaves first
    for (const u of this.vehicles) {
      if (u === c.veh || u.state === V_IDLE || u.state === V_PARKED) continue;
      const d = P.gap(u.s, s), hl = u.spec.L / 2;
      if (d < -hl - 1 || d > hl + 10 + u.v * 3 || d > u.sB - u.s + hl + 1) continue;
      this._swept(u, d);
      if (u.side * lat > this._lo - u.spec.W / 2 - 1.2 && u.side * lat < this._hi + u.spec.W / 2 + 1.2) return true;
    }
    return false;
  }
  /** One at a time on each side of a vehicle; the others wait where no door can touch them, and nobody is in their way. */
  /** The driver sits where one of them came from: he takes another seat. */
  _seat(c) {
    const v = c.veh, d = c.door;
    if (v.guest !== d + 1) return;
    for (let q = v.spec.L > 5.9 ? 1 : 3; q > 0; q--) { // on his side if there is a second door
      const k = q === 3 ? d ^ 2 : q === 2 ? d ^ 1 : v.spec.L > 5.9 ? d ^ 1 : d ^ 3; let mine = this._doorFree(v, k);
      for (const o of this.crew) if (o !== c && o.phase !== C_FREE && o.veh === v && o.door === k) mine = false;
      if (mine) { c.door = k; return; }
    }
    if (v.spec.L <= 5.9) c.door = d ^ 2; // after one of the others, through the same door
  }
  _mayBoard(c) {
    const v = c.veh, side = c.door & 1;
    if (v.ride && (v.ride - 1 & 1) === side || v.doors[c.door ^ 2] > 0.05) return false;
    for (const o of this.crew) if (o !== c && o.veh === v && (o.door & 1) === side && (o.phase === C_SEAT && !o.sat || o.phase === C_OUT || o.phase === C_IN || o.phase === C_BACK && o.first)) return false;
    return true;
  }
  _queueAt(c) {
    const v = c.veh, w = c.door & 1 ? -1 : 1, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), q = v.pivots[5 + c.door];
    let F = null; for (const o of this.crew) if (o !== c && o.veh === v && o.first && (o.door & 1) === (c.door & 1) && o.phase === C_BACK) F = o;
    if (F) { // whose turn it is gets past: out of the way
      const dx = c.px - F.px, dz = c.pz - F.pz, d = Math.hypot(dx, dz) || 1;
      const bars = F.there && v.doors[F.door] < 0.05 && this._swing(v, F.door, c.px, c.pz, true);
      c.barsT = bars ? c.barsT + this._dt : 0; // the door cannot open while they stand there
      if (d < 1.2 && !c.there && c.stall > 1.5 || c.barsT > 1.2) {
        c.barsT = 0;
        for (let k = 0; k < 27; k++) {
          const m = k % 9, l = 0.7 + 0.5 * (k / 9 | 0), a = Math.atan2(dx, dz) + (m & 1 ? 1 : -1) * ((m + 1) >> 1) * 0.42, x = c.px + Math.sin(a) * l, z = c.pz + Math.cos(a) * l;
          if (this._swing(v, F.door, x, z, true) || !this.space.clear(x, z, 0.32, c.id) || !this.space.straight(c.px, c.pz, x, z, 0.29)) continue;
          this.space.reserve(c.id, x, z, 0.32); W[6] = x; W[7] = z; c.lined = true; return;
        }
      }
    }
    W[6] = c.x; W[7] = c.z;
    if (c.lined) return;
    // A vacant spot across a guardrail can cost a long trip back to the
    // door. Try behind it, then in front. Keep the first vacant spot if
    // all the ways back need a detour.
    let bx, bz;
    for (let k = 0; k < 27; k++) {
      const row = k / 3 | 0, z = q[2] - 0.6 + (row < 5 ? -row : row - 4) * 0.75;
      const x = w * (v.spec.W / 2 + 1.9 + 0.6 * (k % 3)), px = v.x + cy * x + sy * z, pz = v.z - sy * x + cy * z;
      if (!this.space.clear(px, pz, 0.34, c.id) || this.space.kept(px, pz, 0.3)) continue;
      if (bx === undefined) { bx = px; bz = pz; }
      if (!this.space.straight(px, pz, c.x, c.z, 0.29)) continue;
      bx = px; bz = pz;
      break;
    }
    if (bx !== undefined) {
      this.space.reserve(c.id, bx, bz, 0.34); W[6] = bx; W[7] = bz;
    }
    c.lined = true;
  }
  /** One at a time through a door, and never two open doors side by side. */
  _turnIs(c, phase) {
    const v = c.veh;
    if (v.doors[c.door ^ 2] > 0.05) return false;
    if (phase === C_OUT) this._doorWay(v, c.door);
    for (const o of this.crew) {
      if (o === c || o.veh !== v || o.sat || o.door !== c.door && o.door !== (c.door ^ 2)) continue;
      if (o.phase === phase || o.door !== c.door && o.phase === (phase === C_OUT ? C_SEAT : C_BACK) && o.id < c.id && (phase === C_OUT || o.there && o.first)) return false;
      if (phase === C_OUT && (o.phase === C_SEAT && c.mid && (!o.mid || o.id < c.id) || o.phase === C_WORK && (o.px - W[6]) ** 2 + (o.pz - W[7]) ** 2 < 0.8)) return false; // the one beside the door first, and he takes a step away from it
    }
    return true;
  }
  /** Is the other door on this side open, or somebody on the way through it? Its leaf and this one swing through the same place. */
  _doorTaken(v, k) {
    if (v.doors[k ^ 2] > 0.05) return true;
    this._doorWay(v, k);
    for (const o of this.crew) if (o.veh === v && o.door === (k ^ 2) && (o.phase === C_OUT || o.phase === C_IN || o.phase === C_WORK && (o.px - W[6]) ** 2 + (o.pz - W[7]) ** 2 < 0.8)) return true;
    return false;
  }
  /** Is somebody else in the middle of the bench, or on the way from it? There is one such place, whichever door they use. */
  _middle(c) { for (const o of this.crew) if (o !== c && o.veh === c.veh && o.mid && !o.under && (o.phase === C_SEAT || o.phase === C_OUT || o.phase === C_IN)) return true; return false; }
  /** Does somebody else still have to get in by this door? */
  _another(c) { for (const o of this.crew) if (o !== c && o.veh === c.veh && o.door === c.door && !o.sat && o.phase !== C_FREE) return true; return false; }

  /** Do both boots stand, and have they for a moment? Nobody takes hold of a cab in the middle of a step. */
  _planted(c, dt) {
    if (!this.cast._castFrame?.(c.h, 72, O12) || !this.cast._castFrame(c.h, 84, O13)) return true;
    const A = c.ankles ??= new Float64Array(5), d = Math.max(Math.hypot(O12[9] - A[0], O12[11] - A[1]), Math.hypot(O13[9] - A[2], O13[11] - A[3])); A[0] = O12[9]; A[1] = O12[11]; A[2] = O13[9]; A[3] = O13[11];
    const low = (Q) => { const g = this.ground(Q[9], Q[11]); return g !== g || Q[10] - g < 0.125; }; A[4] = d < 0.004 && low(O12) && low(O13) ? A[4] + dt : 0; return A[4] > 0.06;
  }
  /** Out of the seat and clear of the door (1), or back in (-1). c.t: how far they are on the way of rescue-boarding.js. True at the end of it. */
  _through(c, way, dt) {
    const v = c.veh, b = boardWay(v.kind, c.door, c.mid, way < 0);
    if (!b) return true;
    if (way < 0 && c.wayI === 0) { // before the open door, facing the cab
      this._doorWay(v, c.door, true);
      const h = O4[0], dx = W[4] - c.px, dz = W[5] - c.pz, d = Math.hypot(dx, dz);
      // Stop the idle arm swing before turning between the door and seat.
      // A little elbow flex keeps both hands beside the hips on either side.
      if (c.cabBag) this._raiseKit(c, c.stall + .485);
      else if (!c.stall && c.act === "IDLE") {
        const P = c.P;
        P.fill(0); P[5] = P[8] = 0.05; P[7] = P[10] = 0.20;
        this.cast.castPose?.(c.h, P, 0.22);
      }
      c.stall += dt;
      if (d > 0.05 && c.stall < (d > 0.3 ? 25 : 6)) { const k = Math.min(1.05, d / dt * 0.98, 0.3 + 2 * d); this._step(c, dx / d * k, dz / d * k, d < 0.2 ? h : NaN, dt, d < 0.2); return false; }
      this._step(c, 0, 0, h, dt, false);
      if (Math.abs(wrapPi(h - c.yaw)) > 0.06 && c.stall < 8) return false;
      if (!this._planted(c, dt) && c.stall < 9) return false;
      c.wayI = 1; c.t = b.time;
      boardAt(b, v.body, v.yaw, c.door, b.time, c.scale, this.ground, c.P, O4); c.ofx = c.px - O4[0]; c.ofz = c.pz - O4[2]; c.ofy = wrapPi(c.yaw - O4[3]); c.ofT = 0.45; // from where they stand, not from where they should
      const F = c.feet ??= { at: new Float64Array(6), turn: new Float64Array(2), on: false, first: 0 }; F.on = !!(this.cast._castFrame?.(c.h, 72, O12) && this.cast._castFrame(c.h, 84, O13)); // the ankles
      if (F.on) for (let i = 0; i < 2; i++) { const Q = i ? O13 : O12, g = this.ground(Q[9], Q[11]); F.at[i * 3] = Q[9]; F.at[i * 3 + 1] = g === g ? g : O4[1]; F.at[i * 3 + 2] = Q[11]; F.turn[i] = Math.atan2(Q[6], Q[8]); }
      boardAt(b, v.body, v.yaw, c.door, b.time, c.scale, this.ground, c.P, O4, doorFeet); F.far = F.on && Math.max(Math.hypot(F.at[0] - doorFeet[0], F.at[2] - doorFeet[2]), Math.hypot(F.at[3] - doorFeet[5], F.at[5] - doorFeet[7])) > 0.28; // gait.js takes the small step by itself
      F.first = c.door & 1 ? 1 : 0;
    }
    if (c.wayI === 1) {
      c.t = clamp(c.t + way * dt, 0, b.time); c.ofT = way < 0 ? Math.max(0, c.ofT - dt) : 0;
      // On the way in, leave the boots on the ground until the 450 ms
      // approach ends. Keep the door and crew schedules unchanged.
      this._sit(c, way < 0 ? Math.min(b.time, c.t * b.time / (b.time - 0.45)) : c.t);
      if (way > 0 ? c.t < b.time : c.t > 0) return false;
      if (way < 0) return true;
      this.cast.castPlace?.(c.h, null); c.wayI = 2; c.stall = 0; this._act(c, "IDLE");
    }
    this._doorWay(v, c.door);
    const dx = W[6] - c.px, dz = W[7] - c.pz, d = Math.hypot(dx, dz), k = Math.min(1.2, d / dt * 0.98, 0.35 + 2.4 * c.stall);
    c.stall += dt;
    if (c.stall > 1.2 && c.stall % 0.8 < dt) this._letOut(c, v);
    if (d < 0.10 || c.stall > 6 && (this.space.thing(c.px, c.pz, 0.5) > 0.31 || c.stall > 40)) return true; // and on, without a halt; but whoever has been held up there comes out from between the door and the step first
    this._step(c, dx / d * k, dz / d * k, NaN, dt, false);
    return false;
  }

  /** Somebody has stopped right before the door they get out by: he makes room, outward or along the vehicle. */
  _letOut(c, v) {
    const s = c.door & 1 ? -1 : 1, ox = Math.cos(v.yaw) * s, oz = -Math.sin(v.yaw) * s, ax = Math.sin(v.yaw), az = Math.cos(v.yaw);
    for (const o of this.crew) if (o !== c && o.phase === C_WORK && o.now < 0.3 && (o.px - c.px) ** 2 + (o.pz - c.pz) ** 2 < 1) for (let k = 0; k < 8 && o.task !== T_ASIDE; k++) { const l = 0.9 + (k >> 2) * 0.6, a = [0, 0.7, -0.7, -1.3][k & 3]; this._shove(o, o.px + (ox * Math.cos(a) + ax * Math.sin(a)) * l, o.pz + (oz * Math.cos(a) + az * Math.sin(a)) * l); }
  }

  _lost(c) {
    const sc = c.scene, job = c.job;
    if (sc && sc.jobs[job] === c) sc.jobs[job] = null;
    this.space.drop(c.id);
    c.clear();
  }

  /** Home again: into the vehicle they came with, or back up the verge for the marshals. */
  _home(c) {
    this._letGo(c);
    this._act(c, "IDLE");
    if ((c.job === J_M1 || c.job === J_M2) && this._mayTake(c, "EXTINGUISHER")) this._prop(c, "EXTINGUISHER");
    this.space.release(c.id);
    const v = c.veh, sp = c.scene.standDown ? 2.6 : 1.9;
    if (v && v.state === V_PARKED) {
      this._seat(c); this._doorWay(v, c.door);
      // The previous work pose (especially an extended flag) no longer
      // describes a crew member waiting to board. Loads reserve their own room.
      c.phase = C_BACK; c.kind = "stand"; c.tries = 0; c.first = c.lined = false;
      this._go(c, W[6], W[7], Math.atan2(W[4] - W[6], W[5] - W[7]), sp);
      return;
    }
    c.task = T_HOME;
    if (c.tries > 3 && !this.space.kept(c.px, c.pz, 0.3) && Math.abs(c.lat) > this.plan.read(this.plan.half, c.s) + 0.8) { c.homeX = c.px; c.homeZ = c.pz; } // no way back for them: this is as good a post as any
    else if ((c.tries || !this.space.clear(c.homeX, c.homeZ, 0.5, c.id) || this.space.kept(c.homeX, c.homeZ, 0.3)) && (c.scene.beyond ? this._behind(c.scene) : this._verge(c.scene, c.job & 1))) { c.homeX = this._bx; c.homeZ = this._bz; }
    this._go(c, c.homeX, c.homeZ, c.yaw, Math.hypot(c.homeX - c.px, c.homeZ - c.pz) > 16 ? 3 : sp);
  }

  // ---- what to do
  /** What this person should be doing now. Sets _arg (which of several places), _p (what they carry), _sp (how fast they go there). */
  _decide(c, sc) {
    this._p = ""; this._sp = 1.5; this._arg = 0;
    const j = c.job, run = 4.6, D = sc.drv, inside = sc.driver < 2 && !sc.driverDone;
    if (sc.pack || (sc.makeRoom && (j === J_F1 || j === J_F2 || j === J_RC))) return T_HOME;
    if (sc.standDown) return T_WAIT;
    const haul = this.haul.decide(c, sc); if (haul === haul) return haul;
    const first = this.approach.decide(c, sc); if (first === first) return first; // while it is not at rest, or nobody has looked yet
    if ((j === J_M1 || j === J_M2) && !c.there && (c.tries > 0 || c.task === T_HOME) && (c.px - sc.pos.x) ** 2 + (c.pz - sc.pos.z) ** 2 > 225) { c.tries = Math.max(c.tries, 4); return T_HOME; } // no way through from this post: they stay where they are
    if (j === J_M3) { this._sp = c.task === T_FLAG ? 4 : 3.2; return T_FLAG; } // the others work behind that flag
    const fighter = j === J_M1 ? 0 : j === J_M2 ? 1 : j === J_F1 ? 2 : j === J_F2 ? 3 : j === J_D3 && !sc.jobs[J_F1] ? 4 : -1, medic = j === J_D1 || j === J_D2 || j === J_A1 || j === J_A2 || j === J_T4;
    this._arg = Math.max(0, fighter);
    if (sc.burning || sc.damp > 0) { // the fire comes first: nobody bends over a car that burns, or that may flare up again
      if (fighter >= 0) { this._sp = run; this._p = "EXTINGUISHER"; return T_FIRE; }
      this._sp = 2.3; if (medic) this._p = "BAG";
      return T_WAIT;
    }
    if (sc.upside && !(sc.begun && inside)) { // nobody hangs in it any more, or the race goes on for whoever does
      if (sc.righting > 0 && !(c.task === T_PUSH && c.there && c.hold === 1)) return c.task === T_PUSH || c.task < 0 ? T_WAIT : c.task; // it is on its way over: too late to lend a hand
      if (fighter === 0 && sc.sits) { this._arg = 0; return T_HOST; }
      if (fighter >= 0 && sc.sits) return T_WAIT;
      if (fighter >= 0) { this._sp = run; return T_PUSH; }
      if (j === J_D1 && !sc.jobs[J_F1] && !sc.sits) { this._sp = run; this._arg = 2; return T_PUSH; }
      if (medic) this._p = "BAG";
      if (j === J_D1 && D && D.out && !D.done && sc.driver < 3 && Math.hypot(D.x - sc.pos.x, D.z - sc.pos.z) > 1.9) { this._arg = 1; return T_HOST; } // the doctor has only one patient
      return T_WAIT;
    }
    if (!sc.hasCar && sc.level > 1) { // a stand, a camp or a truck burned: damp it down, then clear up
      if (fighter === 1) { this._sp = 3; return T_FLAG; }
      if (sc.sweepT > 4 && fighter >= 0) return T_SWEEP;
      this._p = "EXTINGUISHER"; return fighter >= 0 ? T_FIRE : T_WAIT;
    }
    const broom = sc.sweepT > 0.01 && sc.sweepT < 14, lifting = sc.lift >= L_LEGS && sc.lift < L_STOW;
    const bad = D ? D.wants === "extrication" || D.wants === "medic" && inside : inside && sc.level >= 3 && !sc.medDone; // somebody has to be got out
    if (sc.litter.who === c.id) { const on = this.litter.decide(c, sc); if (on === on) return on; } // he has it in his hand, or is on his way to it
    const lift = this.crane.decide(c, sc); if (lift === lift) return lift; this._p = ""; this._sp = 1.5; this._arg = Math.max(0, fighter);
    const pick = this.litter.decide(c, sc); if (pick === pick) return pick; this._p = ""; this._sp = 1.5; this._arg = Math.max(0, fighter);
    if (medic) this._p = "BAG";
    switch (j) {
      case J_M1:
        this._sp = c.task === T_NONE && sc.t < 20 ? run : 1.5;
        if (sc.level < 2) { if (broom) return T_SWEEP; if (sc.hasCar) { this._p = "EXTINGUISHER"; return T_LOOK; } return T_SWEEP; }
        if (inside && D && sc.driver && sc.upside && (D.out || D.phase === "crawls out")) { this._arg = 0; this._sp = 2.4; this._p = ""; return T_HOST; }
        if (inside) { this._p = "EXTINGUISHER"; return bad && this._at(sc, J_D1) ? T_GUARD : T_LOOK; }
        if (D && !D.done && sc.driver < 3) { this._arg = 0; return T_HOST; }
        if (broom && !lifting) return T_SWEEP;
        this._p = "EXTINGUISHER"; return T_WAIT;
      case J_M2:
        if (sc.level < 2) { this._sp = run; if (broom || !sc.hasCar) return T_SWEEP; this._p = "EXTINGUISHER"; return T_GUARD; }
        if (sc.jobs[J_M3] && (!inside || sc.t > 9 && (this._at(sc, J_F1) || sc.t > 22))) return this.unseenWreck(sc) && !inside ? T_WAIT : T_HOME; // hands over to the fire crew, back to the post
        if (!sc.jobs[J_M3] && !sc.beyond && sc.t > 9 && (this._at(sc, J_F1) || sc.t > 22)) { this._sp = c.task === T_FLAG ? 4 : 3; return T_FLAG; }
        this._sp = run; this._p = "EXTINGUISHER"; return T_GUARD;
      case J_F1:
        this._sp = c.task === T_NONE && sc.t < 30 ? 3.6 : 1.5; this._arg = 1;
        if (sc.lift >= L_LEGS && sc.lift <= L_UP) return T_WAIT;
        if (broom && !lifting) return T_SWEEP;
        this._p = "EXTINGUISHER"; return lifting ? T_WAIT : T_GUARD;
      case J_F2:
        this._sp = c.task === T_NONE && sc.t < 30 ? 3.2 : 1.5;
        if (broom && !lifting) return T_SWEEP;
        if (bad && !sc.medDone) { this._p = "EXTINGUISHER"; this._arg = 0; return T_GUARD; }
        return T_WAIT;
      case J_D1: case J_D2:
        this._sp = inside ? 3.0 : 1.5; this._arg = j - J_D1;
        if (inside && !sc.medDone && (bad || !D)) { this._p = ""; if ((c.px - sc.pos.x) ** 2 + (c.pz - sc.pos.z) ** 2 > 13) this._p = "BAG"; else if (c.prop) this._sp = 1.4; return T_TEND; } // the bag goes down two steps from the car
        if (inside) return T_WAIT;
        if (D) { if (j === J_D1) this._arg = 1; return D.done ? T_HOME : j === J_D1 ? T_HOST : T_WAIT; }
        return sc.driver < 3 ? T_WAIT : T_HOME;
      case J_RC: this._sp = 2.6; return T_WAIT; // a few steps back, where he sees everything
      case J_D3: // stays with the car and the radio, and has the engine running when the others come back
        this._sp = 1.6; return sc.driver >= 2 || sc.driverDone ? T_HOME : T_WAIT;
      case J_T4: // the doctor of the extrication team: beside the first one, or on to the next car
        this._sp = 2.4;
        if (this.unseenWreck(sc)) return T_WAIT;
        if (sc.driverDone || !inside && c.age > 9 && c.task === T_WAIT && !(D && D.wants === "medic")) return T_HOME;
        if (bad && !sc.medDone && !sc.jobs[J_D2]) { this._arg = 1; this._p = ""; if ((c.px - sc.pos.x) ** 2 + (c.pz - sc.pos.z) ** 2 > 13) this._p = "BAG"; else if (c.prop) this._sp = 1.4; return T_TEND; }
        return T_WAIT;
      case J_T5: case J_T6: // one more pair of hands at the car; the leader stands back and sees everything
        this._sp = 2.2; this._arg = 0;
        if (sc.driverDone || !inside && c.age > 9 && c.task === T_WAIT) return T_HOME;
        return bad && j === J_T5 ? T_GUARD : T_WAIT;
      case J_T1: case J_T2: case J_T3:
        this._sp = 2.2; this._arg = j - J_T1;
        if (sc.driverDone || !inside && c.age > 9 && c.task === T_WAIT) return T_HOME;
        if (!bad) return T_WAIT;
        return j === J_T3 ? sc.cutT < 10 && !sc.medDone && this._doctor(sc) ? T_CUT : T_WAIT : T_SCREEN;
      case J_A1: case J_A2:
        this._sp = 2.2;
        if (sc.driverDone || !inside && c.age > 9 && c.task === T_WAIT && !(D && D.wants === "medic")) return T_HOME;
        if (j === J_A1 && bad && !sc.medDone && !sc.jobs[J_D1]) { this._p = ""; if ((c.px - sc.pos.x) ** 2 + (c.pz - sc.pos.z) ** 2 > 13) this._p = "BAG"; else if (c.prop) this._sp = 1.4; return T_TEND; } // the bag goes down two steps from the car
        return T_WAIT;
      case J_R1:
        if (sc.lift === L_DONE) return T_HOME;
        for (const o of this.crew) if (o !== c && o.veh === c.veh && o.phase === C_SEAT && !o.sat && o.door === c.door) return T_WAIT; // not before the door somebody else still has to come out of
        return sc.ctlOk ? T_CONTROL : T_WAIT;
      case J_R2:
        this._sp = 2.1;
        if (sc.lift >= L_STOW) return T_HOME;
        return T_WAIT;
      default: return T_WAIT;
    }
  }

  // ---- where to do it
  /** A place beside the wreck: `off` metres from its outline, seen from the point (ax, az) of the car toward `a` (0 ahead, + to its left). */
  _beside(sc, ax, az, a, off, kind, hands = -1) {
    const y = sc.yaw, cy = Math.cos(y), sy = Math.sin(y), x0 = sc.pos.x + cy * ax + sy * az, z0 = sc.pos.z - sy * ax + cy * az, dx = Math.sin(y + a), dz = Math.cos(y + a), S = this.space;
    let t = -1;
    for (let q = 3.4; q > 0.1; q -= 0.1) { const d = S.thing(x0 + dx * q, z0 + dz * q, off + 0.12); if (d >= off) t = q; else if (t > 0) break; }
    if (t < 0) return 2;
    this._cx = x0 + dx * t; this._cz = z0 + dz * t; this._cw = Math.atan2(-dx, -dz); this._ck = kind; this._ct = Math.min(0.3, off - 0.01); this._cg = hands;
    return 1;
  }
  /** Candidate j of the places for what c is to do: 0 there are no more, 1 look at it (_cx _cz _cw _ck _ct _cg), 2 not this one. */
  _candidate(c, sc, j) {
    const w = sc.acc, P = this.plan, S = this.space, arg = c.arg;
    this._ck = "stand"; this._ct = 0.42; this._cg = -1; this._keep = false; this._near = false;
    switch (c.task) {
      case T_ERRAND: return this.idle.place(c, sc, j);
      case T_PICK: return this.litter.place(c, sc, j);
      case T_CLEAR: case T_CHECK: case T_WEDGE: return this.approach.place(c, sc, j);
      case T_LOOK: {
        if (j < 6) return this._beside(sc, 0, 0.9, (this._exit(sc) || w) * LOOK_AT[j], sc.upside ? 0.85 : 0.62, "stand");
        // If the nose is up against the stand, signal from the open end
        // of the aisle, facing the cockpit.
        if (!sc.beyond || j >= 17) return 0;
        const a = Math.atan2(c.px - sc.pos.x, c.pz - sc.pos.z) - sc.yaw + (j & 1 ? 1 : -1) * ((j - 5) >> 1) * 0.38;
        return this._beside(sc, 0, 0, a, 0.9, "stand");
      }
      case T_GUARD: return j < 8 ? this._beside(sc, 0, -0.9, (arg & 1 ? -w : w) * GUARD_AT[j], 0.75 + (j >> 2) * 0.4, "stand") : 0;
      case T_TEND: { // the doctor on the side the driver does not need, the other one across from him
        const e = arg ? -1 : 1, k = j >> 2, out = -this._exit(sc) || w;
        this._near = true;
        return j < 16 ? this._beside(sc, 0, TEND_Z[j & 3], (k & 1 ? -e : e) * out * Math.PI / 2, 0.33 + (k >> 1) * 0.04, "hips", 0) : 0;
      }
      case T_CUT: // the blades at the cockpit, not in it
        this._near = this._keep = true;
        if (j > 7) return 0;
        if (this._beside(sc, 0, 0.55 - (j >> 1) * 0.25, (j & 1 ? w : -w) * Math.PI / 2, 0.42, "cut") === 2) return 2;
        for (let q = 0; q < 15; q++) { // upright holds them higher, then a little further away
          const sx = Math.sin(this._cw), cz = Math.cos(this._cw), y = this.ground(this._cx, this._cz), m = c.scale, up = (q % 5) * 0.11, cu = Math.cos(up), su = Math.sin(up); let d = 1;
          for (let k = 0; k < 10; k++) { // arms and tool turn about the waist with the chest
            const i = (k >> 1) - 1, f = i < 0 ? 0.46 : 0.52 + i * 0.163, h = i < 0 ? 0.1 : 0.07 - i * 0.06, l = (k & 1 ? 1 : -1) * (i < 0 ? 0.2 : 0.08) * m, a = (f * cu - h * su) * m;
            d = Math.min(d, this.space.surface(sc.index, this._cx + sx * a + cz * l, y + (0.928 + h * cu + f * su) * m, this._cz + cz * a - sx * l, O8));
          }
          if (d > 0.06) { this._cl = 0.36 - up; return 1; }
          if (q % 5 === 4) { this._cx -= sx * 0.1; this._cz -= cz * 0.1; }
        }
        return 2;
      case T_SCREEN: { // a wall between the car and the road, then wherever there is room
        const r = -sc.side * this._leftSign(sc), k = j >> 1;
        if (j > 9) return 0;
        return this._beside(sc, 0, (arg ? -1 : 1) * (0.98 + 0.15 * (k & 1)), (j & 1 ? -r : r) * Math.PI / 2, 0.95 + 0.25 * k, "screen");
      }
      case T_PUSH: this._near = true; return j < 36 ? this._beside(sc, 0, PUSH_Z[(arg + j) % 12], sc.push * Math.PI / 2, j < 12 ? 0.62 : j < 24 ? 0.54 : 0.33, j < 24 ? "push" : "hips", j < 24 ? 3 : 1) : 0; // with their weight behind it, or as near as they get
      case T_STRAP: case T_GUIDE: case T_SIGNAL: case T_LASH: case T_UNHOOK: case T_GETW: case T_SETW: case T_STANDBY: return this.crane.place(c, sc, j);
      case T_HAUL: return this.haul.place(c, sc, j);
      case T_FLAG: {
        const n = 6 * 3; if (j >= n) return 0;
        const d = 38 - (j / 3 | 0) * 4, k = j % 3, g = sc.side > 0 ? 1 : 0, s = sc.s - d, lane = P.read(P.lanes[g][LANE_TRUCK], s), hw = P.read(P.half, s), far = LANE_W[LANE_TRUCK] / 2;
        const lat = k === 0 ? lane + far + 1.8 : k === 1 ? hw + 0.9 : -(hw + 1.1); // behind the lane of our vehicles, before it, or across the road
        if (k === 0 ? lat > P.read(P.room[g], s) - 0.7 : k === 1 ? lane - far < hw + 2.8 : P.read(P.room[1 - g], s) < hw + 1.7) return 2;
        P.at(s, sc.side * lat);
        const m = Math.sign(lat) * sc.side;
        this._cx = P.x; this._cz = P.z; this._cw = Math.atan2(-P.fx * 10 - P.sx * m * 3, -P.fz * 10 - P.sz * m * 3); this._ck = "flag";
        return 1;
      }
      case T_CONTROL: this._cx = sc.ctlX; this._cz = sc.ctlZ; this._cw = sc.ctlYaw; this._keep = true; this._ct = 0.30; return j ? 0 : 1;
      case T_FIRE: { // round the flames, the road side first, never with a wall between
        const f = sc.fireAt, k = Math.floor(j / 10), i = (j + arg * 2) % 10; if (k > 3) return 0;
        P.at(sc.s, 0);
        const a = Math.atan2(-P.sx * sc.side, -P.sz * sc.side) + FIRE_FAN[i], r = Math.max(2.7, sc.fireRadius + .85) + k * .6, x = f.x + Math.sin(a) * r, z = f.z + Math.cos(a) * r;
        this._cx = x; this._cz = z; this._cw = Math.atan2(f.x - x, f.z - z); this._ck = "reach"; this._ct = 0.68;
        return P.walkable(x + (f.x - x) * 0.45, z + (f.z - z) * 0.45, x, z) ? 1 : 2;
      }
      case T_SWEEP: {
        if (j > 24) return 0;
        const a = this._rand() * 6.283, r = 1.2 + Math.sqrt(this._rand()) * 3.6; // litter lies all round the place
        this._cx = sc.sweepX + Math.sin(a) * r; this._cz = sc.sweepZ + Math.cos(a) * r; this._cw = this._rand() * 6.283; this._ck = "sweep";
        if (sc.loaded && Math.hypot(this._cx - sc.P.x, this._cz - sc.P.z) < 3.9) return 2; // no brooms swung up at the load
        for (let q = 0; q < 3; q++) { const y = this._cw - 2.4 + q * 0.5; if (!this._gapAt(this._cx + Math.sin(y) * 1.4, this._cz + Math.cos(y) * 1.4, 0.32)) return 2; } // the first stroke comes from behind
        return 1;
      }
      case T_HOST: { // beside the driver, never in front of where he is going
        const D = sc.drv; if (!D || j > 15) return 0;
        if (sc.driver < 2 && j < 8) { // he is still on his way out: at the side of that way
          const l = (this._exit(sc) || w) * (j & 2 ? 1.5 : 1.9), z = (j & 1 ? -1.0 : 1.5) + (j & 4 ? j & 1 ? -0.35 : 0.35 : 0), cy = Math.cos(sc.yaw), sy = Math.sin(sc.yaw);
          this._cx = sc.pos.x + cy * l + sy * z; this._cz = sc.pos.z - sy * l + cy * z; this._cw = Math.atan2(sc.pos.x + cy * l + sy * 0.2 - this._cx, sc.pos.z - sy * l + cy * 0.2 - this._cz); this._keep = true;
          return 1;
        }
        const down = D.phase === "sits down" && arg === 1, a = (this._sits(D) ? sc.dvYaw : D.yaw) + (down ? (j & 1 ? -1 : 1) * (1.15 + (j >> 1) * 0.3) : (j & 1 ^ arg ? -1 : 1) * HOST_AT[j >> 1]), r = down ? 1.25 : D.phase === "over the barrier" || D.phase === "picks up the helmet" ? 2.2 : 1.2;
        this._cx = D.x + Math.sin(a) * r; this._cz = D.z + Math.cos(a) * r; this._cw = Math.atan2(D.x - this._cx, D.z - this._cz); this._ck = down ? "kneel" : "stand"; this._keep = sc.driver < 3; if (!this._keep) this._ct = 0.85; // not between him and the door
        return 1;
      }
      default: return this._loose(c, sc, j);
    }
  }
  /** The side of the wreck the driver comes out on, as it lies there: 1 left, -1 right, 0 nobody knows yet. */
  _exit(sc) {
    const D = sc.drv; if (!D || !D.side) return 0;
    const q = sc.posed ? sc.Q : sc.Q0, x = 2 * (q.x * q.y - q.w * q.z), y = 1 - 2 * (q.x * q.x + q.z * q.z), z = 2 * (q.y * q.z + q.w * q.x);
    if (y > 0.5) return D.side;
    return y < -0.5 ? -D.side : Math.sign(x * Math.cos(sc.yaw) - z * Math.sin(sc.yaw)) || D.side; // through what is the top of the car
  }
  _leftSign(sc) { const P = this.plan; P.at(sc.s, 0); return P.sx * Math.cos(sc.yaw) - P.sz * Math.sin(sc.yaw) >= 0 ? 1 : -1; }

  /** While the crane works only those with a task are near the car. */
  _cordon(sc) { return sc.lift >= L_LEGS && sc.lift <= L_LOWER; }
  /** Would somebody here stand between the operator and the one who gives him the signals? */
  _between(sc, x, z) {
    const o = sc.jobs[J_R1], s = this.crane.worker(sc, 4); if (!o || !s || o.phase !== C_WORK) return false;
    const dx = s.px - o.px, dz = s.pz - o.pz, l = dx * dx + dz * dz || 1, t = clamp(((x - o.px) * dx + (z - o.pz) * dz) / l, 0, 1); return Math.hypot(x - o.px - t * dx, z - o.pz - t * dz) < 0.9;
  }
  /** Room to wait in: a loose group on the safe side, each near what they came with, nobody in the road if it can be helped. */
  _loose(c, sc, j) {
    if (j === 0) {
      const v = c.veh, P = this.plan, W = WAIT_AT[c.job], g = sc.side > 0 ? 1 : 0;
      if (v && v.state === V_PARKED && c.job >= J_D1 && c.job !== J_R2 && c.job !== J_RC && !(c.job === J_D1 && sc.driver < 2)) { // beside their own vehicle
        const out = v.side > 0 ? 1 : -1, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), z = ((c.job * 5) % 4 - 1.7) * 1.0, x = out * (v.spec.W / 2 + 1.0);
        c.wx = v.x + cy * x + sy * z; c.wz = v.z - sy * x + cy * z;
        if (P.hit(c.wx, c.wz, 0.4)) { c.wx = v.x - cy * x + sy * z; c.wz = v.z + sy * x + cy * z; }
      } else if (this._cordon(sc) && sc.vehicles[VEH_PICKUP]?.state === V_PARKED) { // together by the fire car, on its side away from the road
        const u = sc.vehicles[VEH_PICKUP], out = u.side > 0 ? 1 : -1, cy = Math.cos(u.yaw), sy = Math.sin(u.yaw), z = 1.6 - ((c.job * 3) % 5) * 0.8, x = out * (u.spec.W / 2 + 0.95);
        c.wx = u.x + cy * x + sy * z; c.wz = u.z - sy * x + cy * z;
        if (P.hit(c.wx, c.wz, 0.4)) { c.wx = u.x - cy * x + sy * z; c.wz = u.z + sy * x + cy * z; }
      } else if (sc.beyond) {
        // The verge can be on the other side of an unbroken rail. Start the
        // search on the approach side of the wreck, outside the working area.
        const dx = c.px - sc.pos.x, dz = c.pz - sc.pos.z, k = (sc.burning ? 6 : 2.85) / (Math.hypot(dx, dz) || 1);
        c.wx = sc.pos.x + k * dx; c.wz = sc.pos.z + k * dz;
      } else {
        const s = sc.s + W[0], hw = P.read(P.half, s), room = P.read(P.room[g], s) - 0.6;
        P.at(s, sc.side * clamp(Math.max(hw + 0.9, sc.side * sc.lat + W[1]), 0, Math.max(room, hw - 0.5)));
        c.wx = P.x; c.wz = P.z;
      }
      c.turn = this._rand() * 6.283;
    }
    if (j > 95) return 0;
    const e = j === 0 ? 0 : 0.55 * Math.ceil((Math.sqrt(1 + j * 4 / 3) - 1) / 2), a = c.turn + j * 2.39996, x = c.wx + Math.sin(a) * e, z = c.wz + Math.cos(a) * e, P = this.plan;
    if (j < 60) { P.locate(x, z, c.hint); P.at(P.s, 0); if (Math.abs(P.lat) < P.hw - 0.2) return 2; }
    if ((x - sc.pos.x) ** 2 + (z - sc.pos.z) ** 2 < (sc.burning ? 30 : 6.8) && j < 80) return 2;
    this._cx = x; this._cz = z; this._cw = Math.atan2(sc.pos.x - x, sc.pos.z - z);
    return 1;
  }

  /** Try the places for c's task, a few in each frame. 1 found and booked, 0 not done yet, -1 there is none. */
  _seek(c, sc) {
    const S = this.space;
    while (this._looks > 0) {
      const r = this._candidate(c, sc, c.scan);
      if (!r) return -1;
      c.scan++;
      if (r === 2) { this._looks -= 0.2; continue; }
      this._looks--;
      if (this._near && this._ct > 0.3) this._ct = 0.3; // whoever walks up to a place needs room for the last stride
      const x = this._cx, z = this._cz, yaw = this._cw, kind = this._ck, m = ROOM[kind] || 0.3, right = !this._near && (c.carry === "BAG" || c.carry === "EXTINGUISHER") ? BAG_OUT : 0;
      if (sc.flames.length && this._hotAt(sc, x, z, .5)) continue;
      // Don't reserve a waiting spot inside the crane's exclusion area.
      // A marshal carrying a bottle needs room for a final stride as well.
      if ((c.task === T_WAIT || c.task === T_ERRAND) && this._cordon(sc) && (S.beyond(sc.index, x, z) < AROUND || this._between(sc, x, z))) continue;
      if (!this._keep && S.kept(x, z, 0.3)) continue;
      if (!S.clear(x, z, m, c.id, this._ct) || !S.free(c.id, x, z, yaw, kind === "cut" ? "hips" : kind, right)) continue;
      // A free spot in a stand aisle can still be cut off by the car or
      // the rail. Spend the ordinary route budget before claiming it.
      if (sc.beyond && (c.task === T_WAIT || c.task === T_LOOK || c.task === T_GUARD || c.task === T_TEND || c.task === T_HOST)) {
        // Leave space to point or signal without putting a hand through
        // the backboard. A medic working at the car uses the grip test.
        if (!this._near && this.plan.hit(x, z, 0.68)) continue;
        if (S.mapped(c.px, c.pz) && S.mapped(x, z) && !S.straight(c.px, c.pz, x, z, 0.33)) {
          if (this._ways <= 0) { c.scan--; return 0; }
          this._ways--;
          if (!S.path(c.px, c.pz, x, z, 0.29, c.id, this._try)) continue;
        }
      }
      if (this._cg >= 0) { this._looks -= 4; if (!this._grip(c, sc, x, z, yaw, this._cg)) continue; }
      S.reserve(c.id, x, z, m, this._ct, kind, yaw, right);
      c.kind = kind; c.grip = this._cg;
      if (kind === "cut") c.lean = this._cl;
      this._go(c, x, z, yaw, this._sp, this._near);
      return 1;
    }
    return 0;
  }

  // ---- hands
  /**
   * Can they reach the car with both hands from here, without touching it with anything else? Leaves the pose in
   * c.P and the places of the hands, in the car's own axes, in c.on.
   */
  /** Knees a little bent; or, to push with their weight, one foot in front and the other far behind on its toes. */
  _stance(P, id, G) {
    if (!G.push) { P[11] = P[13] = G.bend; P[12] = P[14] = G.bend * 1.9; return; }
    const a = id & 1 ? 13 : 11, b = 24 - a;
    P[a] = 0.85; P[a + 1] = 0.73; P[b] = -0.44; P[b + 1] = 0.32; P[15] = 0.043; P[16] = 0.12;
  }
  _grip(c, sc, x, z, yaw, g) {
    const S = this.space, k = sc.index, G = GRIP[g], P = c.P, o = O8, y = this.ground(x, z), sx = Math.sin(yaw), cz = Math.cos(yaw), s = c.scale;
    for (let q = 0; q < 6; q++) {
      P.fill(0); P[0] = G.lean + q * 0.13; P[3] = -0.1 - q * 0.05;
      this._stance(P, c.id, G);
      let ok = true;
      for (let i = 0; i < 2 && ok; i++) {
        const sd = i ? -1 : 1; ok = false;
        // Stay close to the edge of an overturned floor. A distant palm
        // target leaves no path for the forearm around the projecting lip.
        const reach = sc.upside && c.task === T_TEND ? Math.min(0.60, G.far) : G.far;
        for (let f = reach; f > 0.2 && !ok; f -= 0.12) {
          S.surface(k, x + sx * f + cz * sd * G.wide, y + G.high - (0.6 - f) * 0.25, z + cz * f - sx * sd * G.wide, o);
          if (o[3] * sx + o[5] * cz > 0.4 || o[1] < y + 0.25) continue; // behind it, or too low
          if (S.press(k, P, sd, x, y, z, yaw, s, o[0], o[1], o[2], o[3], o[4], o[5]) > 0.004) continue;
          S.toCar(k, o[0], o[1], o[2], O3); c.on[i * 3] = O3[0]; c.on[i * 3 + 1] = O3[1]; c.on[i * 3 + 2] = O3[2]; ok = true;
        }
      }
      if (!ok) continue;
      if (S.fits(k, P, x, y, z, yaw, s, false) < 0.03 || S.armGap < -0.007) continue;
      for (let e = 0; e < 4 && ok; e++) { // and still while they breathe
        const i = (e & 1) * 3; P[0] = G.lean + q * 0.13 + (e < 2 ? 0.016 : -0.016);
        S.toWorld(k, c.on[i], c.on[i + 1], c.on[i + 2], O3); S.surface(k, O3[0], O3[1], O3[2], o);
        ok = S.press(k, P, i ? -1 : 1, x, y, z, yaw, s, o[0], o[1], o[2], o[3], o[4], o[5]) < 0.012;
      }
      P[0] = G.lean + q * 0.13;
      if (!ok) continue;
      c.sliding = c.calm = false; c.lean = P[0]; c.head = P[3];
      return true;
    }
    return false;
  }
  /**
   * Both hands on the car, seen from a place to stand: `lift` 1 holds them ready a hand's breadth in front of it, 0 puts
   * them down. slide: the car rolls under them. Returns how far they are from where they should be [m].
   */
  /** The cutter held out: how far the chest leans sets how high the blades are. */
  _saw(c) {
    const P = c.P, t = this.time;
    P.fill(0); P[0] = c.lean; P[2] = 0.03 * Math.sin(t * 0.9); P[3] = 0.28; P[5] = 0.98 + 0.02 * Math.sin(t * 21); P[6] = 0.04; P[7] = 0.66; P[8] = 0.72 + 0.02 * Math.sin(t * 23 + 1); P[9] = 0.12; P[10] = 1.05;
    P[11] = 0.4; P[12] = 0.45; P[13] = -0.12; P[14] = 0.25; P[18] = 0.45; P[19] = 0.4;
    this.cast.castPose?.(c.h, P, 0.35);
  }
  _lay(c, sc, x, z, yaw, lift, slide, dt, blend) {
    const S = this.space, k = sc.index, P = c.P, o = O8, G = GRIP[c.grip], on = c.on, sx = Math.sin(yaw), cz = Math.cos(yaw), y = c.py;
    P.fill(0); P[0] = c.lean + 0.012 * Math.sin(this.time * 1.9 + c.id) + (c.task === T_TEND ? 0.03 * Math.sin(this.time * 0.37 + c.id) : 0); P[3] = c.head; P[4] = 0.10 * Math.sin(this.time * 0.6 + c.id * 2); this._stance(P, c.id, G);
    if (!slide && !lift) sway(P, G.push ? "push" : c.lean > 0.5 ? "lift" : "lean", this.time, (c.id * 0.137) % 1, (c.calm ? 0.25 : 0.7) * smooth((c.t - 0.6) / 0.8), 0); // the back works and breathes, and the arms are worked out after it: the hands stay where they are
    if (G.push && slide) P[0] += 0.14 * Math.sin(Math.PI * clamp(sc.righting * 1.7, 0, 1)); // now all together
    let miss = 0;
    for (let i = 0; i < 2; i++) {
      const sd = i ? -1 : 1, q = i * 3;
      if (slide) { // follow the car at the height of the chest
        if (!c.sliding) { S.toWorld(k, on[q], on[q + 1], on[q + 2], O3); on[q] = O3[0]; on[q + 1] = O3[1]; on[q + 2] = O3[2]; if (i) c.sliding = true; }
        S.surface(k, x + sx * 0.05 + cz * sd * G.wide, y + G.high + 0.1, z + cz * 0.05 - sx * sd * G.wide, o);
        const e = 1 - Math.exp(-9 * dt), px = o[0], py = o[1], pz = o[2];
        on[q] += (px - on[q]) * e; on[q + 1] += (py - on[q + 1]) * e; on[q + 2] += (pz - on[q + 2]) * e;
        if (S.surface(k, on[q], on[q + 1], on[q + 2], o) < -0.015) { on[q] = px; on[q + 1] = py; on[q + 2] = pz; S.surface(k, px, py, pz, o); }
      } else { // hands at work do not lie still
        const to = c.calm ? 0 : (1 - lift) * (c.task === T_TEND ? 0.055 * Math.sin(this.time * 0.8 + c.id + i * 2.1) + 0.02 * Math.sin(this.time * 2.7 + i * 1.3) : 0);
        S.toWorld(k, on[q], on[q + 1], on[q + 2], O3);
        const bx = O3[0], by = O3[1], bz = O3[2];
        S.toWorld(k, on[q], on[q + 1], on[q + 2] + to, O3); S.surface(k, O3[0], O3[1], O3[2], o);
        if (Math.hypot(o[0] - bx, o[1] - by, o[2] - bz) > Math.abs(to) + 0.03) S.surface(k, bx, by, bz, o); // not over an edge
      }
      const h = lift * (0.13 + 0.72 * (1 - lift)); // in an arc, over whatever sticks out
      let m = S.press(k, P, sd, x, y, z, yaw, c.scale, o[0] + o[3] * h - sx * h * 0.5, o[1] + h * 0.5, o[2] + o[5] * h - cz * h * 0.5, o[3], o[4], o[5]);
      if (m > 0.015 && !slide && !lift && !c.calm) { // no room to move about there: hands still
        c.calm = true; S.toWorld(k, on[q], on[q + 1], on[q + 2], O3); S.surface(k, O3[0], O3[1], O3[2], o);
        m = S.press(k, P, sd, x, y, z, yaw, c.scale, o[0], o[1], o[2], o[3], o[4], o[5]);
      }
      miss = Math.max(miss, m);
    }
    if (lift > 0) { // on the way there and back the hands come past the chest, not up from below through the floor of the car
      P[5] = mix(P[5], -0.6, lift); P[8] = mix(P[8], -0.6, lift); P[6] = mix(P[6], 0.05, lift); P[9] = mix(P[9], 0.05, lift); P[7] = mix(P[7], 2.25, lift); P[10] = mix(P[10], 2.25, lift);
    }
    this.cast.castPose?.(c.h, P, blend);
    c.act = ""; c.hold = 1;
    return miss;
  }
  /** Do the holds they chose fit from where they have really come to stand? */
  _stillHolds(c, sc) {
    const S = this.space, k = sc.index, P = c.P, o = O8, on = c.on;
    P.fill(0); P[0] = c.lean; P[3] = c.head; this._stance(P, c.id, GRIP[c.grip]);
    for (let i = 0; i < 2; i++) {
      S.toWorld(k, on[i * 3], on[i * 3 + 1], on[i * 3 + 2], O3); S.surface(k, O3[0], O3[1], O3[2], o);
      if (S.press(k, P, i ? -1 : 1, c.px, c.py, c.pz, c.goal, c.scale, o[0], o[1], o[2], o[3], o[4], o[5]) > 0.02) return false;
    }
    return S.fits(k, P, c.px, c.py, c.pz, c.goal, c.scale, false) > 0.02 && S.armGap > -0.018;
  }
  /** Keep the hands where they are on the car, breathe, and follow it if it moves. False once it is out of reach. */
  _holdOn(c, sc, dt, slide = false) {
    if (!this.space.wrecks[sc.index].on) return false;
    if (!c.stage && !slide) { c.stage = 1; if (!this._stillHolds(c, sc) && !this._grip(c, sc, c.px, c.pz, c.goal, c.grip)) return false; }
    if (!slide && c.think === 0.2 && c.hold === 1 && c.t > 0.8 && (this.space.fits(sc.index, c.P, c.px, c.py, c.pz, c.yaw, c.scale, false) < 0 || this.space.armGap < -0.02)) return false; // the car has moved under their hands
    return this._lay(c, sc, c.px, c.pz, c.yaw, slide ? 0 : 1 - smooth((c.t - 0.2) / 0.4), slide, dt, slide ? 0 : 0.10) < (c.calm ? 0.02 : 0.07);
  }
  /** Hands off first, and only then down with the arms. */
  _letGo(c) {
    if (c.back > 0) return;
    if (c.slingHands) this._drop(c); // the bar pose already includes the withdrawal
    if (c.hold > 0) { c.back = HANDS_UP; c.hold = 2; }
    c.near = false;
  }
  _drop(c) {
    if (c.slingHands) { this.cast.castHands?.(c.h); c.slingHands = ""; }
    if (c.hold > 0) this.cast.castPose?.(c.h, null);
    c.hold = -1; c.act = ""; this._act(c, "IDLE");
  }

  // ---- doing it
  _work(c, sc, dt) {
    const K = this.cast, S = this.space;
    c.t += dt; c.age += dt; c.think -= dt; c.skipT -= dt;
    if (c.think <= 0) {
      c.think = 0.2;
      let task = c.task === T_ASIDE && c.until > this.time ? T_ASIDE : sc.beyond || this._cordon(sc) || sc.rig.state === 1 && sc.slots[0] === c.id ? this._decide(c, sc) /* with the strap in his hand nobody strolls about, nor does anybody while the crane works */ : this.idle.choose(c, sc, this._decide(c, sc), T_ERRAND);
      const arg = this._arg;
      if (task === c.skip && c.skipT > 0) task = T_WAIT;
      if (task === T_HOME) { if (c.task !== T_HOME) { this._home(c); return; } } else if (task !== T_ASIDE) {
        // the driver walks on, the sweeping moves on, a vehicle needs the room
        let move = task !== c.task || arg !== c.arg;
        if (!move && task === T_HOST && (c.there || c.t > 0.8)) { const d = Math.hypot(sc.drv.x - c.x, sc.drv.z - c.z); if (d < 0.72 || d > (sc.driver < 2 ? 2.9 : 2.1)) move = true; }
        if (!move && task === T_SWEEP && c.there && c.t > c.until) { this._dust(c); move = true; }
        if (!move && !c.scanning && task !== T_CONTROL && task !== T_GUIDE && task !== T_SIGNAL && task !== T_STANDBY && task !== T_PICK && task !== T_STRAP && task !== T_LASH && task !== T_UNHOOK && task !== T_SETW && task !== T_HAUL && (task !== T_HOST || sc.driver > 2) && task !== T_CUT && (S.kept(c.x, c.z, 0.2) || !c.near && S.thing(c.x, c.z, 0.3) < 0.2)) move = true;
        if (!move && task === T_GUIDE && c.there && sc.rig.guides[c.arg].state === 2 && sc.lift < L_RAISE && !sc.rig.handsOn(c.arg) && S.beyond(sc.index, c.px, c.pz) < 0.7) move = true; // the strap comes round on his side: room for it
        if (!move && task === T_CLEAR && c.t > 0.8 && !c.scanning && !this.approach.ok(sc, c.x, c.z)) move = true;
        if (!move && task === T_WAIT && c.there && (c.roam || this._cordon(sc) && !c.ringed && (S.beyond(sc.index, c.px, c.pz) < AROUND - 0.6 || this._between(sc, c.px, c.pz)))) {
          c.ringed = this._cordon(sc); // told once: whoever finds nothing better stays
          c.roam = false; move = true;
        }
        if (move) { this._letGo(c); c.task = task; c.arg = arg; c.scan = 0; c.scanning = true; c.kind = "stand"; S.release(c.id); if (c.there) { this._act(c, "IDLE"); c.there = false; c.x = c.px; c.z = c.pz; c.goal = c.yaw; } }
        if (c.kind === "kneel" && c.there) this._p = ""; // both hands for whoever sits there
        c.sp = this._sp; c.carry = this._p;
        if (c.hold < 0 && (c.act === "IDLE" || c.act === "LOAD" || c.act === "" || c.prop && !this._p) && c.act !== "SWEEP" && (this._p !== "BAG" && this._p !== "EXTINGUISHER" || S.thing(c.px, c.pz, 0.56) > 0.55) && this._mayTake(c, this._p)) this._prop(c, this._p); // nothing heavy swung about where it is narrow
      }
    }
    if (c.back > 0) { this._drive(c, dt); return; }
    if (c.rest > 0 && (c.task !== c.restOf || !c.there)) { // his hands were at something
      if (!(c.prop && c.act === "LOAD") && (S.thing(c.px, c.pz, 0.75) < 0.72 || S.beyond(sc.index, c.px, c.pz) < 0.75)) { sc.rig.rest(c, dt); if (sc.loaded !== 1 || S.beyond(sc.index, c.px, c.pz) > 0.9) { this._step(c, 0, 0, c.yaw, dt, true); return; } } else c.rest = 0;
    }
    if (c.scanning) {
      this._sp = c.sp;
      const r = this._seek(c, sc);
      if (r > 0) c.scanning = false;
      else if (r < 0) {
        if (c.task !== T_WAIT) { c.skip = c.task; c.skipT = 4; c.task = T_WAIT; c.scan = 0; } else { c.scan = 0; c.scanning = false; c.x = c.px; c.z = c.pz; c.goal = c.yaw; c.think = 2; this._arrive(c); c.kind = "stand"; }
      }
      if (c.scanning) { this._step(c, 0, 0, c.yaw, dt, false); return; }
    }
    if (c.task === T_HOME) { c.homing += dt; if (c.homing > 32 && Math.abs(c.lat) > this.plan.read(this.plan.half, c.s) + 0.8) { this._free(c, false); return; } } else c.homing = 0; // no way back to his post: where he is now, off the road, is as good
    if (!c.there) {
      if (c.act !== "IDLE" && c.act !== "LOAD" && c.hold < 0) this._act(c, "IDLE");
      this._drive(c, dt);
      if (!c.there && c.task === T_GUIDE && sc.loaded === 1 && sc.lift >= L_RAISE && sc.rig.guides[c.arg].state === 2) this._arrive(c); // it hangs already: no walk to a place any more, he keeps clear of it with the rope he has
      if (!c.there && c.task >= T_STRAP && c.stall > 0.7 && (c.task === T_STRAP || c.task > T_SIGNAL || c.task === T_GUIDE || c.task === T_CONTROL) && (c.x - c.px) ** 2 + (c.z - c.pz) ** 2 < (c.task === T_LASH || c.task === T_UNHOOK || c.task === T_SETW || c.task === T_CONTROL ? 0.025 : c.task === T_STRAP && (c.arg === 2 || c.scene.rig.fetchT < 1.7) ? 0.015 : 0.05) && !(c.back > 0)) this._arrive(c); // a hand's breadth short, and no closer for something in the way: near enough
      if (c.task === T_ERRAND) this.idle.walk(c);
      if (!c.there) this._burden(c, dt);
      if (c.there && c.task === T_HOME) this._free(c, false);
      return;
    }
    this._perform(c, sc, dt);
  }

  /** Look at a point, or at the traffic, without giving the order again in every frame. */
  _look(c, mode, x = 0, y = 0, z = 0) {
    if (c.lookK === mode && Math.abs(x - c.lx) + Math.abs(z - c.lz) + Math.abs(y - c.ly) < 0.025) return;
    if (this.cast.castLook?.(c.h, mode, x, y, z) === false) { c.lookK = -1; return; }
    c.lookK = mode; c.lx = x; c.ly = y; c.lz = z;
  }
  /** How high the driver's face is, wherever he stands, sits or lies: asked for once a frame. */
  _faceOf(sc) {
    if (sc.faceAt !== this.time) {
      const C = this._bones(sc), g = this.ground(sc.drv.x, sc.drv.z), low = Number.isFinite(g) ? g : sc.gy;
      sc.faceAt = this.time; sc.face = C ? clamp(C[22], low + 0.15, low + 2.2) : low + 1.5;
    }
    return sc.face;
  }
  /** What everybody looks at: the driver on foot, the flames, the load, or the cockpit. */
  _focus(sc) {
    const o = this._f, D = sc.drv;
    if (sc.burning) o.set(sc.fireAt.x, sc.fireAt.y + 0.3, sc.fireAt.z);
    else if (D && D.out && !sc.driverDone) o.set(D.x, this._faceOf(sc), D.z);
    else if (sc.lift >= L_REACH && sc.lift < L_STOW) { const C = sc.vehicles[VEH_FLATBED]?.crane; if (C) o.set(C.tipX, Math.max(sc.gy + 1, C.tipY - 2), C.tipZ); }
    else o.set(sc.pos.x, sc.gy + 0.9, sc.pos.z);
    return o;
  }

  _perform(c, sc, dt) {
    const f = this._focus(sc), D = sc.drv;
    if (this.crane.moves(c)) { this.crane.perform(c, sc, dt); return; } // he walks with the load
    if (this.haul.moves(c)) { this.haul.perform(c, sc, dt); return; }
    this._step(c, 0, 0, c.goal, dt, false);
    switch (c.task) {
      case T_ERRAND: this.idle.perform(c, sc, dt); return;
      case T_CLEAR: case T_CHECK: case T_WEDGE: if (!this.approach.perform(c, sc, dt)) this._linger(c, sc, dt, f); return;
      case T_FIRE:
        if (sc.burning || sc.damp > 0) { this._look(c, 1, sc.fireAt.x, sc.fireAt.y + 0.25, sc.fireAt.z); this._act(c, "SPRAY"); this._sprayAt(c, sc, dt); }
        else if (sc.hasCar || c.t > 2) this._linger(c, sc, dt, f);
        return;
      case T_LOOK: { // from the front, where the driver can see them without turning the head
        const k = c.t < 1.6 ? 0 : c.t < 4 && sc.level < 3 ? 1 : 2;
        this._look(c, 1, f.x, f.y, f.z);
        if (this._peer(c, sc, dt)) return;
        if (k === 1 || D && D.phase === "thumb up") this._thumb(c); else if (k === 2) this._linger(c, sc, dt, f); else this._act(c, "IDLE");
        return;
      }
      case T_STRAP: case T_SIGNAL: case T_LASH: case T_UNHOOK: case T_GETW: case T_SETW: case T_STANDBY: case T_GUIDE: if (!this.crane.perform(c, sc, dt)) this._linger(c, sc, dt, f); return;
      case T_HAUL: this.haul.perform(c, sc, dt); return;
      case T_PICK: this.litter.perform(c, sc, dt); return;
      case T_TEND:
        this._look(c, 1, sc.pos.x, sc.gy + 0.9, sc.pos.z);
        if (!this._holdOn(c, sc, dt)) { this._letGo(c); c.skip = c.task; c.skipT = 6; c.task = T_NONE; c.think = 0; }
        return;
      case T_PUSH:
        if (c.hold > 0) this._look(c, 0); else this._look(c, 1, sc.pos.x, sc.gy + 0.9, sc.pos.z);
        if (sc.righting > 0.58) { if (c.near) this._letGo(c); if (c.back > 0) this._drive(c, dt); } else if (!this._holdOn(c, sc, dt, sc.righting > 0) && !sc.righting) { this._letGo(c); c.skip = T_PUSH; c.skipT = 3; c.task = T_NONE; c.think = 0; }
        return;
      case T_CUT: this._look(c, 1, sc.pos.x, sc.gy + 0.9, sc.pos.z); this._act(c, "CUTTER"); this._saw(c); return;
      case T_SCREEN: if (this._ready(c, "screen")) this._act(c, "SCREEN"); return;
      case T_FLAG: this._look(c, 2); if (c.act === "FLAG" && c.think === 0.2 && !this.space.free(c.id, c.px, c.pz, c.yaw, "flag", 0, true)) this._act(c, "IDLE"); // something has stopped beside them
        if (this._ready(c, "flag")) this._act(c, "FLAG"); return;
      case T_CONTROL: this.crane.control(c, sc, dt); return;
      case T_SWEEP: if (c.until <= c.age - c.t) c.until = 2.6 + this._rand() * 2.4; this._look(c, 0); if (this._ready(c, "sweep")) {
          const act = c.job === J_F2 && sc.sweepT < 7 ? "SPREAD" : "SWEEP";
          if (c.act !== act) { this._act(c, act); c.grab = act === "SWEEP" ? 0.5 : 0; if (c.grab) this.cast.castProp?.(c.h, null); } else if (c.grab > 0 && (c.grab -= dt) <= 0) this.cast.castProp?.(c.h, "BROOM"); // hands first: on their way it would swing out to the side
        }
        return;
      case T_HOST:
        this._look(c, 1, D.x, this._faceOf(sc), D.z);
        { const a = Math.atan2(D.x - c.px, D.z - c.pz); if (c.prop !== "BAG" || this.space.free(c.id, c.px, c.pz, a, "stand", BAG_OUT) && this.space.burden(c.px, c.pz, a, false) > 0.02) c.goal = a; } // the bag swings with them
        if (this._peer(c, sc, dt)) return;
        if (c.kind === "kneel") { if (c.prop === "BAG") this._kneel(c); else this._act(c, "KNEEL"); } else this._linger(c, sc, dt, f, true);
        return;
      case T_ASIDE: this._act(c, "IDLE"); return;
      default:
        if (c.job === J_M1 && c.task === T_GUARD && this._peer(c, sc, dt)) return;
        if (sc.standDown && c.t < 3) { this._look(c, 2); this._thumb(c); return; }
        this._linger(c, sc, dt, f);
    }
  }

  /** Thumb up, with the left hand if there is something heavy in the right one. */
  _thumb(c) {
    if (c.prop !== "EXTINGUISHER" && c.prop !== "BAG") { this._act(c, "THUMBS_UP"); return; }
    const P = c.P; P.fill(0); P[5] = 1.15 + 0.05 * Math.sin(this.time * 4.5); P[6] = 0.1; P[7] = 1.1; P[9] = 0.10; P[10] = 0.12;
    this.cast.castPose?.(c.h, P, 0.2); c.act = "THUMB"; c.hold = -1;
  }
  /** A word with the free hand; the bag stays where it hangs. */
  _talk(c) {
    const P = c.P, t = this.time * 1.7 + c.id; P.fill(0); P[2] = 0.06 * Math.sin(t * 0.6); P[4] = 0.08 * Math.sin(t * 0.8); P[5] = 0.5 + 0.16 * Math.sin(t); P[6] = 0.12; P[7] = 1.25 + 0.22 * Math.sin(t * 1.4 + 1); P[9] = 0.10; P[10] = 0.12;
    this.cast.castPose?.(c.h, P, 0.35); c.act = "WORD"; c.hold = -1;
  }
  /** On one knee, the bag on the ground beside it, the free hand with the patient. */
  _kneel(c) {
    const P = c.P, t = this.time * 1.3 + c.id; P.fill(0); P[0] = 0.30 + 0.02 * Math.sin(t * 0.7); P[3] = 0.3; P[5] = 1.0 + 0.09 * Math.sin(t); P[7] = 0.55 + 0.13 * Math.sin(t * 1.6 + 1); P[18] = 0.3; P[8] = 0.35; P[9] = 0.2; P[10] = 0.15; P[11] = P[12] = 1.5; P[13] = 0.1; P[14] = 1.65;
    this.cast.castPose?.(c.h, P, 0.35); c.act = "KNEELS"; c.hold = -1;
  }
  /** Hands on the hips, or the one that is free. */
  _akimbo(c, full) {
    const P = c.P; P.fill(0); P[0] = -0.03; P[5] = -0.35; P[6] = 0.62; P[7] = 1.55; P[18] = 0.95;
    if (full) { P[9] = 0.10; P[10] = 0.12; } else { P[8] = -0.35; P[9] = 0.62; P[10] = 1.55; P[19] = 0.95; }
    this.cast.castPose?.(c.h, P, 0.35); c.act = "HIPS"; c.hold = -1;
  }

  /** Somebody down there under the car, or on hands and knees: down to him, and a hand held out. */
  _peer(c, sc, dt) {
    const D = sc.drv, low = D && sc.driver < 2 && c.t > 0.8 && (sc.upside && !D.out || D.phase === "crawls out" || D.phase === "on hands and knees");
    c.stoop = clamp((c.stoop || 0) + (low ? dt : -dt) * 1.6, 0, 1);
    if (!c.stoop) return false;
    const x = D.out ? D.x : sc.pos.x, z = D.out ? D.z : sc.pos.z, a = Math.atan2(x - c.px, z - c.pz), P = c.P, k = smooth(c.stoop), load = c.prop === "EXTINGUISHER";
    if (low && Math.abs(wrapPi(a - c.goal)) > 0.25 && (!load || this.space.free(c.id, c.px, c.pz, a, "stand", BAG_OUT))) c.goal = a;
    this._look(c, 1, x, sc.gy + 0.45, z);
    P.fill(0); P[0] = 0.42 * k; P[3] = 0.1 * k; P[4] = 0.06 * Math.sin(this.time * 0.9 + c.id);
    P[11] = P[13] = 0.62 * k; P[12] = P[14] = 1.18 * k; // knees bent
    P[5] = (0.95 + 0.12 * Math.sin(this.time * 2.1)) * k; P[6] = 0.1; P[7] = 0.35; // the free hand toward him
    P[8] = (load ? 0.25 : 0.5) * k; P[9] = 0.12; P[10] = load ? 0.12 : 0.9 * k;
    this.cast.castPose?.(c.h, P, 0.2); c.act = "PEER"; c.hold = -1; c.kind = "stand";
    return true;
  }

  /** Is there room to swing it, with everybody who is walking by? They wait a moment, and look for another place if it lasts. */
  _ready(c, kind) {
    if (c.kind === kind && c.act !== "IDLE") return true;
    if (this.space.free(c.id, c.x, c.z, c.goal, kind, 0, true)) { c.kind = kind; return true; }
    c.kind = "stand"; this._act(c, "IDLE");
    if (c.t > 6) { c.skip = c.task; c.skipT = 4; c.task = T_NONE; c.think = 0; }
    return false;
  }
  /**
   * Nobody is a post. Every few seconds, and never in step with the others, something else: a word with a
   * neighbour or into the radio, a look up the road, arms folded, a finger at the car, another place to stand.
   */
  _linger(c, sc, dt, f, host = false) {
    if (this._comesBy(c)) { if (c.act !== "IDLE" && c.act !== "LOAD") this._act(c, "IDLE"); return; } // arms down while somebody squeezes past
    if ((c.idle -= dt) > 0) {
      if (c.act === "SMALL") this.idle.gesture(c, dt);
      else if (c.act === "WORD") { if (Math.floor(this.time * 6) === Math.floor((this.time - dt) * 6) || this.space.free(c.id, c.px, c.pz, c.yaw, "talk", BAG_OUT)) this._talk(c); else { c.kind = "stand"; this._act(c, "IDLE"); } } // the hand comes down when something gets in its way
      else if ((c.act === "POINT" || c.act === "TALK" || c.act === "HIPS") && Math.floor(this.time * 8) !== Math.floor((this.time - dt) * 8) && !this.space.free(c.id, c.px, c.pz, c.yaw, c.act === "POINT" ? "point" : "talk")) { c.kind = "stand"; this._act(c, "IDLE"); }
      if (c.eyes === 1) this._look(c, 1, f.x, f.y, f.z);
      return;
    }
    const S = this.space, r = this._rand(), full = c.prop === "EXTINGUISHER" || c.prop === "BAG";
    c.idle = 3.6 + this._rand() * 4.8; c.kind = "stand"; c.eyes = 1;
    let mate = null;
    if (!host) for (const o of this.crew) if (o !== c && o.phase === C_WORK && o.there && o.hold <= 0 && (o.task === T_WAIT || o.task === T_GUARD) && Math.hypot(o.px - c.px, o.pz - c.pz) < 2.3) mate = o;
    const out = full ? BAG_OUT : 0, wide = (a) => S.free(c.id, c.px, c.pz, a, "talk", out);
    if (host ? r < 0.5 && wide(c.goal) : mate && r < 0.34 && wide(Math.atan2(mate.px - c.px, mate.pz - c.pz))) {
      if (mate) { c.goal = Math.atan2(mate.px - c.px, mate.pz - c.pz); this._look(c, 1, mate.px, mate.py + 1.6, mate.pz); mate.goal = Math.atan2(c.px - mate.px, c.pz - mate.pz); mate.eyes = 0; mate.idle = Math.max(mate.idle, c.idle - 1); this._look(mate, 1, c.px, c.py + 1.6, c.pz); c.eyes = 0; }
      c.kind = "talk"; if (full) this._talk(c); else this._act(c, "TALK");
    } else if (r < 0.44 && !this._onAir(sc)) { this._act(c, "RADIO"); c.idle = Math.min(c.idle, 6); }
    else if (r < 0.56 && !full && !host) { const a = Math.atan2(f.x - c.px, f.z - c.pz); if (S.free(c.id, c.px, c.pz, a, "point", 0, true)) { c.goal = a; c.kind = "point"; this._act(c, "POINT"); c.idle = 2.4; } else this._act(c, "IDLE"); }
    else if (r < 0.64) { this.idle.rest(c); c.eyes = 0; this._look(c, 2); } // up the road
    else if (r < 0.72 && wide(c.goal) && S.thing(c.px, c.pz, 0.52) > 0.5 && !this.plan.hit(c.px, c.pz, 0.5)) { c.kind = "talk"; this._akimbo(c, full); }
    else if (r < 0.80 && !host && c.task === T_WAIT) { this._act(c, "IDLE"); c.roam = true; }
    else if (r < 0.88) this.idle.begin(c);
    else this.idle.rest(c);
    if (c.eyes === 1) this._look(c, 1, f.x, f.y, f.z);
    if (c.eyes === 1 && !mate && !host && c.kind !== "point") { const a = Math.atan2(f.x - c.px, f.z - c.pz) + (this._rand() - 0.5) * 0.7; if (!full || S.free(c.id, c.px, c.pz, a, "stand", out, true)) c.goal = a; }
  }

  /** One voice at a time on the radio. */
  _onAir(sc) { for (const o of this.crew) if (o.scene === sc && o.act === "RADIO") return true; return false; }

  _dust(c) {
    let o = this._powder[0];
    for (const p of this._powder) if (!p.on) { o = p; break; } else if (p.a < o.a) o = p;
    o.on = true; o.x = c.px + Math.sin(c.yaw) * 0.6; o.z = c.pz + Math.cos(c.yaw) * 0.6; o.y = this.ground(o.x, o.z); o.r = 0.7 + this._rand() * 0.5; o.a = 0.55; o.k = this._rand();
  }

  _sprayAt(c, sc, dt) {
    const K = this.cast;
    c.spray += dt; sc.sprayT += dt * 0.5; sc.sprayNow = 0.3;
    if (c.spray < 0.045) return; // effects.js has its own limit
    const step = c.spray; c.spray = 0;
    if (K.castNozzle?.(c.h, this._v0, this._v1)) this.effects?.emitExtinguisherSpray?.(this._v0, this._v1, 1.15, sc.gy);
    if (sc.fireId) this.effects?.suppressWorldFire?.(sc.fireId, (c.job >= J_F1 ? 0.065 : 0.042) * step);
    else if (sc.byPlayer) this.effects?.suppressEngineFire?.(0.036 * step); // the engine bay of the player's car
  }

  /** Room for the driver himself: where he is about to land, and his legs when he sits on the ground. */
  _driverRoom(sc) {
    const D = sc.drv, S = this.space, id = 900 + sc.index;
    if (!D) return;
    if (D.phase === "in the car") { S.drop(id); S.drop(id + 10); return; }
    const jumps = D.phase === "on the side of the car" || D.phase === "ready to jump" || D.phase === "jump", crawls = sc.upside && (jumps || D.phase === "crawls out");
    if (!D.out && (jumps || crawls)) { // where he comes down, or out from under it
      const k = Math.cos(sc.yaw), q = Math.sin(sc.yaw), C = crawls && this._bones(sc);
      // DriverScene.capsules starts at the pelvis. The helmet is capsule 3,
      // well ahead of it when the driver emerges on hands and knees.
      if (C && ((C[21] - sc.pos.x) * k - (C[23] - sc.pos.z) * q) * this._exit(sc) > 0.9) {
        const dx = C[21] - C[0], dz = C[23] - C[2], ahead = 0.16 / Math.max(0.16, Math.hypot(dx, dz));
        S.body(id, C[21] + dx * ahead, C[23] + dz * ahead, 0.34, "stand", sc.yaw);
        S.body(id + 10, C[0], C[2], 0.36, "stand", sc.yaw);
        return;
      }
      for (let n = 0; n < (crawls ? 2 : 1); n++) { const e = (n ? 0.95 : 1.55) * this._exit(sc); S.body(id + n * 10, sc.pos.x + k * e + q * 0.15, sc.pos.z - q * e + k * 0.15, 0.34, "stand", sc.yaw); }
      return;
    }
    S.drop(id + 10);
    if (this._sits(D)) {
      let yaw = sc.yaw + this._exit(sc) * Math.PI / 2; // with his back to the car
      const C = this._bones(sc);
      if (C) { const x = (C[66] + C[108]) / 2 - C[0], z = (C[68] + C[110]) / 2 - C[2]; if (x * x + z * z > 0.2) yaw = Math.atan2(x, z); }
      sc.dvYaw = yaw; S.body(id, D.x, D.z, 0.3, "down", yaw);
    }
  }
  /** The driver's body as he lies or sits, starting at the pelvis. */
  _bones(sc) { const C = this._caps || (this._caps = new Float64Array(20 * 7)); return this.drivers.capsules?.(sc.index, C) > 15 ? C : null; }
  _sits(D) { return D.out && (D.phase === "sits down" || D.phase === "gets up"); }
  /** The driver has right of way: whoever stands right where he sits down, gets up or comes along steps aside. */
  _makeWay(sc, dt) {
    const D = sc.drv;
    if (!D || !D.out || D.phase === "in the car") { sc.dvT = NaN; return; }
    const mx = D.x - sc.dvX, mz = D.z - sc.dvZ, m = Math.hypot(mx, mz), v = sc.dvT === sc.dvT ? m / dt : 0, up = D.phase === "gets up", sit = D.phase === "sits down", over = D.phase === "over the barrier"; // he needs the room on both sides of it
    sc.dvX = D.x; sc.dvZ = D.z; sc.dvT = 0;
    if (!up && !sit && !over && (v < 0.3 || v > 8)) return;
    for (const c of this.crew) {
      // Even a driver from another wreck can pass a waiting responder.
      if (c.scene !== sc && c.task !== T_ERRAND && c.task !== T_WAIT) continue;
      if (c.phase !== C_WORK || c.hold > 0 || c.task === T_ASIDE || c.task === T_HOST && !up && !sit && !over || c.now > 0.3) continue;
      const dx = c.px - D.x, dz = c.pz - D.z, d = Math.hypot(dx, dz) || 1;
      if (d > (up ? 1.05 : sit ? 1.35 : over ? 1.7 : 1.25 + Math.max(0, v - 1.4) * 0.6) || sit && c.kind === "kneel") continue; // sooner when he runs
      let x = dx / d, z = dz / d;
      if (sit) { // out of the way of his legs
        const ux = Math.sin(sc.dvYaw), uz = Math.cos(sc.dvYaw), l = dx * uz - dz * ux, f = dx * ux + dz * uz;
        if (f < -0.55 || Math.abs(l) > 0.62) continue;
        x = uz * (l < 0 ? -1 : 1); z = -ux * (l < 0 ? -1 : 1);
      } else if (!up && !over) { // off to the side of the way he goes
        const ux = mx / m, uz = mz / m, l = dx * uz - dz * ux;
        if (dx * ux + dz * uz < 0.1 || Math.abs(l) > (c.prop ? 0.85 : 0.68)) continue;
        x = uz * (l < 0 ? -1 : 1); z = -ux * (l < 0 ? -1 : 1);
      }
      for (let k = 0; k < 5 && c.task !== T_ASIDE; k++) { const a = (k & 1 ? 1 : -1) * ((k + 1) >> 1) * 0.5, s = Math.sin(a), q = Math.cos(a), l = over ? 0.9 : 0.65; this._shove(c, c.px + (x * q + z * s) * l, c.pz + (z * q - x * s) * l); }
    }
  }
  /** Between an open door and the seat: whoever is sent there is shut in by the one who wants to get in. */
  _behindDoor(x, z) {
    for (const v of this.vehicles) if (v.state === V_PARKED) for (let k = 0; k < 4; k++) {
      const q = v.pivots[5 + k]; if (!q || v.doors[k] < 0.05) continue;
      const dx = x - v.x, dz = z - v.z, s = Math.sin(v.yaw), c = Math.cos(v.yaw), out = (dx * c - dz * s) * (k & 1 ? -1 : 1) - v.spec.W / 2, on = dx * s + dz * c - q[2];
      if (out > -0.1 && out < 1.05 && on > -1.35 && on < 0.1) return true;
    }
    return false;
  }
  _shove(c, x, z) {
    if (c.task === T_ASIDE || c.hold > 0 || this._behindDoor(x, z) || !this.space.clear(x, z, 0.3, c.id) || !this.space.free(c.id, x, z, c.yaw, "stand", c.prop === "BAG" || c.prop === "EXTINGUISHER" ? BAG_OUT : 0, true)) return;
    this._letGo(c); c.scanning = false; c.task = T_ASIDE; c.until = this.time + 3.5; c.kind = "stand";
    this.space.reserve(c.id, x, z, 0.3);
    this._go(c, x, z, c.yaw, 2.2);
  }

  // ---------------------------------------------------------------- everything that takes up room
  /** Where the car's origin is at this moment, in the picture. For the others `pos` is the ground under the car. */
  _origin(sc, out) {
    const up = sc.byPlayer ? 0 : CAR_RIDE;
    if (sc.posed) out.set(sc.P.x, sc.P.y + up, sc.P.z); else out.set(sc.pos.x, sc.pos.y + up, sc.pos.z);
    return out;
  }
  /** Whoever else stands, sits or walks near a crash: nobody goes through a visitor or a flag marshal either. */
  _syncOthers(dt) {
    const A = this.crowdLife?._actors, S = this.space, L = this._others;
    if (!A) return;
    if ((this._othersT -= dt) <= 0) {
      this._othersT = 0.5; L.fill(-1); this._othersD.fill(25 * 25);
      this._mine.fill(0); for (const c of this.crew) if (c.phase !== C_FREE && c.h > 0) this._mine[c.h & 255] = 1;
      for (let i = 0; i < A.length; i++) {
        const a = A[i]; if (!a.active || this._mine[i] || !a.shown || a.attachTo >= 0) continue;
        let d = 1e9; for (const s of this.scenes) if (s.on && Math.abs(a.y - s.gy) < 3) d = Math.min(d, (a.x - s.pos.x) ** 2 + (a.z - s.pos.z) ** 2);
        for (const c of this.crew) if (c.phase > C_SEAT && Math.abs(a.y - c.py) < 2.5) d = Math.min(d, 3 * ((a.x - c.px) ** 2 + (a.z - c.pz) ** 2)); // whoever stands on the way of somebody who goes far off, too
        for (let k = 0; k < L.length; k++) if (d < this._othersD[k]) { L.copyWithin(k + 1, k, L.length - 1); this._othersD.copyWithin(k + 1, k, L.length - 1); L[k] = i; this._othersD[k] = d; break; }
      }
      for (const b of S.bodies) if (b.on && b.id >= OTHERS && !L.includes(b.id - OTHERS)) S.drop(b.id);
    }
    for (let k = 0; k < L.length && L[k] >= 0; k++) {
      const a = A[L[k]], id = OTHERS + L[k], P = a.fin; if (!a.active) { S.drop(id); continue; }
      S.body(id, a.x, a.z, 0.3, a.moving ? "walk" : Math.abs(P[16]) > 1 ? "lie" : P[11] > 0.9 || P[13] > 0.9 ? "sit" : "stand", a.yaw); S.rank(id, 8);
    }
  }
  /** Do the crews have the player's car in hand? Then it is where they hold it, not where the simulation has left it. */
  _carHeld() { for (const s of this.scenes) if (s.on && s.byPlayer && s.posed) return s; return null; }
  /** A car that stands near a crash and is none of the wrecks: true if it is one. */
  _stander(id, p, yaw) {
    let near = false;
    for (const s of this.scenes) if (s.on) {
      if (s.hasCar && ((s.pos.x - p.x) ** 2 + (s.pos.z - p.z) ** 2 < 2 || s.posed && (s.P.x - p.x) ** 2 + (s.P.z - p.z) ** 2 < 2)) return false;
      near ||= (s.pos.x - p.x) ** 2 + (s.pos.z - p.z) ** 2 < 95 * 95; // as far as the way home goes
    }
    if (!near) return false;
    for (const q of this.queue) if (q.on && q.hasCar && (q.pos.x - p.x) ** 2 + (q.pos.z - p.z) ** 2 < 2) return false;
    this.space.box(id, Math.round(p.x * 40) / 40, Math.round(p.z * 40) / 40, Math.round(yaw * 80) / 80, 2.4, 1.04); // a trembling car is the same car
    return true;
  }
  _syncSpace() {
    const S = this.space;
    for (const sc of this.scenes) {
      const k = sc.index;
      if (!sc.on || !sc.hasCar || sc.removed) { S.unwreck(k); S.unkeep(1 + k); S.unkeep(3 + k); continue; }
      if (sc.byPlayer && this._flags >= 0) sc.flags = this._flags;
      S.wreck(k, this._origin(sc, this._v0), sc.posed ? sc.Q : sc.Q0, sc.flags);
      // the driver's way out, on the side he has chosen
      const a = this._exit(sc) || sc.acc, cy = Math.cos(sc.yaw), sy = Math.sin(sc.yaw);
      if (sc.begun && sc.driver < 2 && !sc.driverDone) S.keep(1 + k, sc.pos.x + sy * 0.3, sc.pos.z + cy * 0.3, sc.pos.x + cy * a * 2.5 + sy * 0.3, sc.pos.z - sy * a * 2.5 + cy * 0.3, 0.75); else S.unkeep(1 + k);
      const v = sc.vehicles[VEH_FLATBED];
      if (v && sc.lift >= L_RAISE && sc.lift < L_STOW && sc.loaded !== 2) { v.toWorld(this._v0, 0, 0, DECK_Z); S.keep(3 + k, sc.pos.x, sc.pos.z, this._v0.x, this._v0.z, 3.0); } else S.unkeep(3 + k); // under the load
    }
    for (let k = 0; k < this.queue.length; k++) {
      const q = this.queue[k];
      if (!q.on || !q.hasCar || q.rolling) { S.unwreck(2 + k); continue; }
      if (q.byPlayer && this.hasCar && this.carSpeed < 0.6 && q.pos.distanceToSquared(this.carPos) > 0.0016) { q.pos.copy(this.carPos); q.quat.copy(this.carQuat); }
      this._v0.set(q.pos.x, Math.max(q.pos.y + (q.byPlayer ? 0 : CAR_RIDE), this.ground(q.pos.x, q.pos.z) + S.stands(q.quat) - 0.02), q.pos.z);
      S.wreck(2 + k, this._v0, q.quat, 0);
    }
    for (const v of this.vehicles) {
      const id = 100 + v.index * 10, on = v.state === V_PARKED || v.state !== V_IDLE && v.v < 1.5;
      const e = v.body.elements, ux = on ? e[4] : 0, uz = on ? e[6] : 0, lean = ux * Math.cos(v.yaw) - uz * Math.sin(v.yaw); // on a banked road its flank and mirrors hang over
      if (on) S.box(id, v.x + ux * 0.5, v.z + uz * 0.5, v.yaw, v.spec.L / 2 + 0.07, v.spec.W / 2 + 0.05 + Math.abs(lean) * 0.5); else S.unbox(id);
      const m = MIRROR[v.kind]; // they stick out at the height of a face
      if (m) for (let k = 0; k < 2; k++) {
        if (!on) { S.unbox(id + 7 + k); continue; }
        const x = (k ? -1 : 1) * (v.spec.W / 2 + m[0]) / 2, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw);
        S.box(id + 7 + k, v.x + cy * x + sy * m[1] + ux * m[2], v.z - sy * x + cy * m[1] + uz * m[2], v.yaw, 0.09, (m[0] - v.spec.W / 2) / 2, 1);
      }
      for (let k = 0; k < 4; k++) {
        const d = v.doors[k], q = v.pivots[5 + k];
        if (!on || d < 0.03 || !q) { S.unbox(id + 1 + k); S.unkeep(200 + v.index * 4 + k); continue; }
        const w = k & 1 ? -1 : 1, a = -w * (v.spec.crane ? DOOR_WIDE : DOOR_OPEN) * d * d * (3 - 2 * d), c = Math.cos(a), s = Math.sin(a), out = v.kind === "rescueTruck" ? 0.13 : 0, /* its mirror is on the leaf */ lx = w * (out - 0.09), lz = -0.51, x = q[0] + c * lx + s * lz, z = q[2] - s * lx + c * lz, cy = Math.cos(v.yaw), sy = Math.sin(v.yaw);
        S.box(id + 1 + k, v.x + cy * x + sy * z + ux * 0.8, v.z - sy * x + cy * z + uz * 0.8, v.yaw + a, 0.53, 0.14 + out / 2 + Math.abs(lean) * 0.3, 0.4);
        this._doorWay(v, k); S.keep(200 + v.index * 4 + k, W[2], W[3], W[6], W[7], 0.45);
      }
      if (v.spec.crane) for (let k = 0; k < 2; k++) {
        if (!on || v.crane.legs < 0.02) { S.unbox(id + 5 + k); continue; }
        const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), at = v.spec.W / 2 + 0.25, w = k ? -1 : 1, sc = v.scene, gap = sc?.hasCar && sc.loaded !== 2 && sc.on ? S.beyond(sc.index, v.x + cy * w * at + sy * 1.98, v.z - sy * w * at + cy * 1.98) - 0.25 : 9;
        const more = gap > 0.02 && gap < 0.80 ? gap / 2 : 0, x = w * (at + more); // too narrow to get through between the foot and the wreck: everybody goes round
        S.box(id + 5 + k, v.x + cy * x + sy * 1.98, v.z - sy * x + cy * 1.98, v.yaw, 0.17, 0.25 + more);
      }
    }
    // Cars that have stopped here are in the way like anything else. The wrecks are known already.
    if (!this.hasCar || this.carSpeed >= 1.5 || this._carHeld() || !this._stander(481, this.carPos, headingOf(this.carQuat))) S.unbox(481);
    let n = 482;
    const cars = this.drivers?.seenCars;
    if (cars?.length && cars[0].m) { // every car there is, where it really stands; what the game hands over are the few nearest to the camera
      for (const o of cars) if (n < 490 && !o.mine && o.m?.visible && !o.ghost && (o.speed < 1.5 || o.n === 0) && this._stander(n, o.m.position, headingOf(o.m.quaternion))) n++;
    } else for (let k = 0; k < 8 && this._rivals && k < this._rivals.length; k++) {
      const o = this._rivals[k], p = o.pos;
      if (!p || Math.abs(o.speed || 0) >= 1.5) continue;
      let yaw = o.yaw;
      if (!Number.isFinite(yaw)) { this.plan.locate(p.x, p.z, this._rivalHint[k]); this.plan.at(this.plan.s, 0); yaw = Math.atan2(this.plan.fx, this.plan.fz); }
      if (this._stander(n, p, yaw)) n++;
    }
    for (; n < 490; n++) S.unbox(n);
    // a wreck that had to stay when its crew left
    for (let k = 0; k < this._left.length; k++) { const o = this._left[k]; if (o.on) S.box(490 + k, o.x, o.z, o.yaw, 2.4, 1.04); else S.unbox(490 + k); }
    // pieces that have come off, wherever they lie
    const L = this._bits;
    for (let k = 0; k < 24; k++) {
      const o = L && L[k];
      if (o && o.on !== false && Number.isFinite(o.x + o.z)) S.box(400 + k, o.x, o.z, o.yaw || 0, o.halfL || 0.3, o.halfW || 0.3, 0, o.height || 0.5); else S.unbox(400 + k);
    }
  }

  // ---------------------------------------------------------------- the driver
  /** The figure wears the helmet of the car, so its shapes are made once there is a car. */
  _dress() { if (this._ownDrivers && !this._dressed) { this._dressed = true; this.drivers.prepare?.(); } }
  /** Somebody in the car: from now on he decides what happens next, and the crews help. */
  _begin(sc) {
    const D = this.drivers;
    if (!D || !this.cast) return;
    this._dress();
    const i = this._info || (this._info = { pos: null, quat: null });
    i.pos = this._origin(sc, this._v1); i.quat = sc.posed ? sc.Q : sc.byPlayer && this.hasCar ? this.carQuat : sc.Q0;
    i.carIndex = sc.carIndex; i.byPlayer = sc.byPlayer; i.level = sc.level; i.severity = sc.severity; i.fire = sc.burning || sc.carFire; i.overturned = sc.upside;
    i.hitBy = sc.hitBy; i.model = sc.model; i.team = sc.team; i.condition = sc.condition;
    if (D.begin(sc.index, i) === false) return;
    sc.begun = true; sc.driver = 1; sc.driverT = 0; sc.drv = D.state(sc.index);
  }
  _endDriver(sc) { this.medical?.leave(sc); if (sc.begun) { this.drivers?.end(sc.index); sc.begun = false; sc.drv = null; } }
  /** Far enough from the car for the crane to come? */
  _away(sc) { const D = sc.drv; return sc.driverDone || sc.driver >= 3 || sc.driver === 2 && (Math.hypot(D.x - sc.pos.x, D.z - sc.pos.z) > 6 || sc.clearT > 5); }

  _followDriver(sc, dt) {
    const D = sc.drv = this.drivers.state(sc.index), slot = sc.index, w = this.wreckPose[slot];
    sc.driverT += dt; sc.wx = D.x; sc.wz = D.z;
    if (sc.driverDone) return;
    if (D.out && !sc.driverOut) { sc.driverOut = true; w.driverOut = true; w.carIndex = sc.carIndex; w.byPlayer = sc.byPlayer; }
    if (sc.driver < 2) {
      if (D.clearOfCar) { sc.driver = 2; sc.driverT = 0; sc.medDone = true; }
      else {
        if (sc.posed || sc.crept) this.drivers.setPose?.(slot, this._origin(sc, this._v0), sc.posed ? sc.Q : sc.Q0);
        sc.crept = false;
        // He cannot get out by himself: hands first, then the cutter if that is not enough
        if (!sc.freed && (D.wants === "extrication" || D.wants === "medic")) {
          const near = this._at(sc, J_M1) || this._at(sc, J_F1);
          const cutter = sc.jobs[J_T3], cuts = !!cutter && cutter.phase === C_WORK && cutter.task === T_CUT && (cutter.there || sc.cutT > 0 || sc.medT < 26); // worth waiting for, unless he finds no way to his place
          if (sc.upside ? near && sc.t > 8 && (this._doctor(sc) || sc.burning || sc.carFire || sc.t > 40) : sc.cutT > 7 || sc.medT > (cuts ? 60 : sc.sent[VEH_TRUCK] === 1 && sc.t < 50 ? 30 : 8) || sc.t > (cuts ? 85 : 70)) { sc.freed = true; sc.clearT = 0; this.drivers.free?.(slot); }
        }
        if (sc.freed || sc.t > 60) sc.clearT += dt;
        if (sc.clearT > 45 && this.medical?.fetch(sc)) return; // nobody is left behind in a wreck
        if (sc.clearT > 45) { sc.medDone = sc.driverDone = true; sc.canLift = false; sc.sent[VEH_FLATBED] = 2; sc.upside = false; } // he stays, and the doctors with him
      }
      return;
    }
    sc.clearT += dt;
    if (!sc.okSent && sc.driverT > 1.5) { sc.okSent = true; sc.applause = 6; sc.data.unhurt = sc.freed ? 0 : UNHURT[D.condition] ?? 0; this.crowdLife?.notify?.("driver_ok", sc.data); }
    if (D.wants === "ride" && sc.driver === 2) { sc.driver = 3; sc.driverT = 0; }
    if (sc.driver === 2 && sc.clearT > 80) { sc.driver = 3; sc.driverT = 0; }
    if (sc.driver < 3) return;
    if (sc.noWay !== D.noWay) { sc.noWay = D.noWay; this._noRide(sc); } // he did not get to that door: another one
    const v = this._rideFor(sc);
    if (D.done) { sc.driverDone = true; this._noRide(sc); return; }
    if (v && v.state === V_PARKED && v.stopT > 1.5 && !v.ride && sc.driverT > 4) {
      const van = v.spec.L > 5.9, side = this._rideSide, k = side + (van ? 0 : 2), q = v.pivots[5 + k], e = side ? -1 : 1;
      const R = { vehicle: v, side: e, door: [e * (v.spec.W / 2 + 0.50), q[2] - 0.80], seat: [e * 0.42, 0.62, q[2] - 0.74], floor: 0.32, way: boardWay(v.kind, k), roof: ROOF_HAND };
      if (this.drivers.offerRide?.(slot, R) !== false) { v.ride = v.guest = k + 1; for (const c of this.crew) if (c.phase === C_BACK && c.veh === v && !c.first) this._seat(c); }
    }
    if (v && v.ride) { // walking up to that door, or standing before it for ever?
      const d = Math.hypot(D.x - v.x, D.z - v.z);
      if (sc.rideV !== v || d < sc.rideD - 0.4) { sc.rideV = v; sc.rideD = d; sc.rideT = 0; } else if (D.wants === "ride") sc.rideT += dt;
    }
    if (sc.driverT > (v ? 150 : 40) || sc.rideT > 40 || sc.t > 225) { sc.driverDone = true; this._noRide(sc); } // nothing on wheels gets near him: he watches the rest from where he is
  }
  _noRide(sc) { for (const v of sc.vehicles) if (v) v.ride = 0; }
  /** Somebody of the crew is back in the seat behind that door, or on his way into it. */
  _seatTaken(v, door) { for (const o of this.crew) if (o.veh === v && o.door === door && (o.phase === C_IN || o.phase === C_SEAT && o.sat)) return true; return false; }
  /** What takes him away, and by which door (`_rideSide`): the medical car by its side away from the road; with every way that proved shut the next door, then the next vehicle. */
  _rideFor(sc) {
    const med = sc.vehicles[VEH_MEDICAL]; this._rideSide = 0;
    for (const v of sc.vehicles) if (v && v.ride) { this._rideSide = v.ride - 1 & 1; return v; }
    if (med && med.state !== V_PARKED && med.state !== V_OUT && !(sc.noWay > 1)) return med; // still on its way
    let n = 0;
    for (let pass = 0; pass < 2; pass++) { // count the doors, then take the one whose turn it is
      let at = 0;
      for (let i = 0; i < 6; i++) {
        const v = sc.vehicles[RIDES[i >> 1]], side = v ? (v.side > 0 ? 0 : 1) ^ (i & 1) : 0;
        if (!v || v.state !== V_PARKED || !this._doorFree(v, side + (v.spec.L > 5.9 ? 0 : 2)) || this._seatTaken(v, side + (v.spec.L > 5.9 ? 0 : 2))) continue;
        if (pass && at === (sc.noWay || 0) % n) { this._rideSide = side; return v; }
        at++;
      }
      n = at; if (!n) break;
    }
    return med || null;
  }

  /** Nobody is cut or lifted out before a doctor is there, unless his life is in danger at this moment (Appendix H, 2.6.3.1 and Supplement 7). */
  _doctor(sc) { for (const j of DOCTORS) { const c = sc.jobs[j]; if (c && c.phase === C_WORK) return true; } return false; }
  /** Is this person at it? */
  _busy(sc, job, task) { const c = sc.jobs[job]; return !!c && c.phase === C_WORK && c.there && c.task === task; }
  // ---------------------------------------------------------------- putting it back on its wheels
  /** Which way it rolls, and from which side they push. On its roof it can go either way: they take the side with room. */
  _roll(sc) {
    const q = this._q0.copy(sc.Q1).invert().multiply(sc.Q0);
    sc.phi = wrapPi(2 * Math.atan2(q.z, q.w));
    if (Math.abs(sc.phi) > 2.3 && Math.sign(sc.phi) === sc.acc) sc.phi -= Math.PI * 2 * Math.sign(sc.phi);
    sc.push = sc.phi > 0 ? -1 : 1;
    sc.QE.setFromAxisAngle(this._v1.set(0, 0, 1), -sc.phi).multiply(q);
    if (sc.QE.w < 0) sc.QE.set(-sc.QE.x, -sc.QE.y, -sc.QE.z, -sc.QE.w);
  }

  _rollRoom(sc, x, z) {
    const across = ((x - sc.pos.x) * Math.cos(sc.yaw) - (z - sc.pos.z) * Math.sin(sc.yaw)) * sc.push;
    return across < 0.4 ? 1.9 : 0.8; // more space where it will land
  }
  /** Is somebody near it who does not push? The car comes over away from the hands. */
  _inTheRoll(sc) {
    let any = false;
    for (const c of this.crew) {
      if (c.scene !== sc || c.phase < C_OUT || c.task === T_PUSH && c.there) continue;
      const needed = this._rollRoom(sc, c.px, c.pz);
      const room = this.space.beyond(sc.index, c.px, c.pz);
      if (room >= needed) continue;
      if (c.phase === C_WORK && c.now < 0.3 && c.task !== T_PUSH) for (let k = 0; k < 7 && c.task !== T_ASIDE; k++) { // "stand clear!"
        const a = Math.atan2(c.px - sc.pos.x, c.pz - sc.pos.z) + (k & 1 ? 1 : -1) * ((k + 1) >> 1) * 0.4, r = needed + 0.4 - room; this._shove(c, c.px + Math.sin(a) * r, c.pz + Math.cos(a) * r);
      }
      any = true;
    }
    return any;
  }
  _stepRighting(sc, dt) {
    if (sc.begun && sc.driver < 2 && !sc.driverDone) return; // not with somebody on his way out of it
    let hands = 0, coming = 0;
    for (const c of this.crew) if (c.scene === sc && c.task === T_PUSH) { if (c.there && c.hold === 1 && c.t > 0.7) hands++; else coming++; }
    if (!sc.righting) {
      const D = sc.drv;
      sc.sits = (sc.sits || !sc.sitsT && !hands) && sc.sitsT < 30 && D !== null && D.out && !sc.driverDone && sc.driver < 3 && Math.hypot(D.x - sc.pos.x, D.z - sc.pos.z) < 2.8;
      if (sc.sits) { sc.sitsT += dt; return; } // first the driver, who gets his breath back beside it; then the car
      sc.settled += dt;
      const T = sc.begun ? sc.settled : sc.t, ready = hands >= 4 || (hands === 3 && !coming && T > 5) || (hands >= 3 && T > 18) || (hands >= 2 && T > 26) || T > 38;
      if (!ready || this._inTheRoll(sc) && (sc.held += dt) < 9) return;
      sc.righting = 1e-3; sc.away = 0; sc.posed = true; sc.settled = 0;
      if (sc.byPlayer && this.hasCar) { sc.P0.copy(this.carPos); sc.Q0.copy(this.carQuat); }
      const v = this._v0.set(0, 0, 1).applyQuaternion(sc.Q0);
      sc.Q1.setFromAxisAngle(this._up, Math.hypot(v.x, v.z) > 0.2 ? Math.atan2(v.x, v.z) : sc.yaw);
      this._pitchTo(sc.Q1, sc);
      const side = sc.push; this._roll(sc);
      if (sc.push !== side && Math.abs(sc.phi) > 2.3) { sc.phi -= Math.PI * 2 * Math.sign(sc.phi); sc.push = side; }
      for (const c of this.crew) if (c.scene === sc) c.think = 0;
    }
    sc.righting = Math.min(1, sc.righting + dt / 3.4);
    const u = sc.righting;
    this._rolled(sc, u);
    this._pushPose(sc);
    // where it will be in the next picture is where their hands have to be
    if (u < 1) {
      const x = sc.P.x, y = sc.P.y, z = sc.P.z; this._qh.copy(sc.Q); const next = Math.min(1, u + dt / 3.4), S = this.space;
      this._rolled(sc, next); S.wreck(sc.index, this._origin(sc, this._v0), sc.Q, sc.flags);
      const least = next > 0.6 ? 0.42 : 0.32; // more once their hands are off it
      let near = 0.5; // a wheel that swings toward one of them: the whole car moves off a little
      for (const c of this.crew) if (c.scene === sc && c.phase === C_WORK && (c.task === T_PUSH || (c.px - x) * Math.cos(sc.yaw) * sc.push - (c.pz - z) * Math.sin(sc.yaw) * sc.push > 0.6)) {
        if (c.hold > 0) near = Math.min(near, least - 0.10 + S.fits(sc.index, c.P, c.px, c.py, c.pz, c.yaw, c.scale, false)); // head over the hands, front leg under the car
        near = Math.min(near, S.beyond(sc.index, c.px, c.pz), least - 0.18 * c.scale + S.surface(sc.index, c.px + Math.sin(c.yaw) * 0.26 * c.scale, c.py + 1.58 * c.scale, c.pz + Math.cos(c.yaw) * 0.26 * c.scale, O8));
      }
      if (near < least) { sc.away += Math.min(least - near, dt * 2.4); this._rolled(sc, next); S.wreck(sc.index, this._origin(sc, this._v0), sc.Q, sc.flags); }
      sc.P.set(x, y, z); sc.Q.copy(this._qh);
    }
    if (u >= 1) { sc.upside = false; sc.righted = true; sc.settled = 0.01; sc.pos.x = sc.P.x; sc.pos.z = sc.P.z; for (const v of this.crew) if (v.scene === sc) v.think = 0; }
  }
  /** Heave, balance on its side, then drop the last bit: P and Q at step u of it. */
  _rolled(sc, u) {
    const k = u < 0.55 ? 0.52 * smooth(u / 0.55) : u < 0.72 ? 0.52 + 0.06 * smooth((u - 0.55) / 0.17) : 0.58 + 0.42 * ((u - 0.72) / 0.28) ** 2;
    sc.Q.copy(sc.Q1).multiply(this._q0.setFromAxisAngle(this._v1.set(0, 0, 1), sc.phi * (1 - k))).multiply(this._q0.copy(sc.QE).slerp(this._q1.identity(), k));
    // Its lowest point rests on the ground, and it rolls away from them, not into their knees
    const S = this.space, dx = Math.cos(sc.yaw) * sc.push, dz = -Math.sin(sc.yaw) * sc.push; let off = Math.max(0, S.reaches(sc.Q, dx, dz) - S.reaches(sc.Q0, dx, dz));
    off += sc.away;
    const x = sc.P0.x - dx * off, z = sc.P0.z - dz * off;
    sc.P.set(x, mix(sc.P0.y, this._restsAt(sc.Q, x, z) - (sc.byPlayer ? 0 : CAR_RIDE), smooth(u * 6)), z);
  }
  /** Height of its origin at (x, z) when its lowest point rests on the ground there, which may slope. */
  _restsAt(q, x, z) {
    const g = this.ground, a = clamp((g(x + 1.2, z) - g(x - 1.2, z)) / 2.4, -0.4, 0.4) || 0, b = clamp((g(x, z + 1.2) - g(x, z - 1.2)) / 2.4, -0.4, 0.4) || 0, l = Math.hypot(a, 1, b);
    this._qs.setFromUnitVectors(this._up, this._v1.set(-a / l, 1 / l, -b / l)).invert().multiply(q);
    return g(x, z) + this.space.stands(this._qs) * l;
  }
  /** Lean an upright heading onto the slope of the ground. */
  _pitchTo(q, sc) {
    const f = this._v0.set(0, 0, 1).applyQuaternion(q), g = this.ground;
    const a = Math.atan2(g(sc.pos.x + f.x, sc.pos.z + f.z) - g(sc.pos.x - f.x, sc.pos.z - f.z), 2);
    const b = Math.atan2(g(sc.pos.x + f.z, sc.pos.z - f.x) - g(sc.pos.x - f.z, sc.pos.z + f.x), 2);
    q.multiply(this._q0.setFromAxisAngle(this._v1.set(1, 0, 0), clamp(-a, -0.3, 0.3))).multiply(this._q0.setFromAxisAngle(this._v1.set(0, 0, 1), clamp(b, -0.3, 0.3)));
  }

  _pushPose(sc) {
    const w = this.wreckPose[this.scenes.indexOf(sc)];
    w.active = true; w.pos.copy(sc.P); w.quat.copy(sc.Q); w.driverOut = sc.driverOut;
    const g = sc.loaded ? this.ground(sc.P.x, sc.P.z) : NaN; w.lift = g === g ? Math.max(0, sc.P.y - g - sc.rest1 - 0.02) : 0; // for the shadow below it
  }

  /**
   * Move the player's car (or one of its separate wheels) along with the crane or the crew. Call it for the car
   * group and every wheel after the game has placed them; it does nothing while nobody is holding the car.
   * wheel: it turns as far as the car has been rolled by hand.
   */
  applyWreckPose(obj, wheel = false) {
    for (const sc of this.scenes) {
      if (!sc.on || !sc.byPlayer || !sc.posed) continue;
      const q = this._q1.copy(sc.Q0).invert().premultiply(sc.Q);
      obj.position.sub(sc.P0).applyQuaternion(q).add(sc.P);
      obj.quaternion.premultiply(q);
      if (wheel && sc.haul.roll) obj.quaternion.premultiply(this._q1.setFromAxisAngle(this._v1.set(1, 0, 0).applyQuaternion(sc.Q), sc.haul.roll));
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- crane
  /** World point to polar coordinates round the crane's column: _cy yaw, _cr reach, _cu height above the shoulder. */
  _polar(v, x, y, z) {
    const e = v.body.elements, dx = x - e[12], dy = y - e[13], dz = z - e[14], K = v.spec.crane;
    const lx = dx * e[0] + dy * e[1] + dz * e[2], ly = dx * e[4] + dy * e[5] + dz * e[6], lz = dx * e[8] + dy * e[9] + dz * e[10] - K.shoulder[2];
    this._cy = Math.atan2(-lx, -lz); this._cr = Math.sqrt(lx * lx + lz * lz); this._cu = ly - K.shoulder[1];
  }

  _stepLift(sc, dt) {
    const v = sc.vehicles[VEH_FLATBED], G = sc.rig, K = this.crane;
    if (!v || v.state === V_IDLE) return;
    if (sc.loaded === 2) { v.burden = 1; if (v.state === V_PARKED) sc.landedT += dt; this._onDeck(sc, v); }
    if (v.state === V_PARKED && sc.lift === L_NONE && G.fetchT > 0) { v.crane.lids[G.lidSide > 0 ? 0 : 1] = G.lid; v._skin(); G.step(v, dt); } // he has the strap already
    if (v.state !== V_PARKED || sc.lift === L_DONE || !sc.canLift) return;
    if (sc.lift === L_NONE) {
      if (v.stopT > 1.4 && !sc.pack && sc.hasCar && !sc.upside && !this.haul.live(sc)) { sc.lift = L_LEGS; sc.liftT = 0; }
      return;
    }
    const C = v.crane, T = LIFT_T[sc.lift] + (sc.lift === L_SWING ? 3.2 * Math.max(0, Math.abs(wrapPi(sc.yaw1 - sc.yaw0)) - 0.5) : 0), O = G.cmd, S = this.space; // a car that lies across the road has further to turn
    // everything below speaks of what the operator orders; the crane follows a quarter of a second later
    const yaw = C.yaw, main = C.main, jib = C.jib, ext = C.ext, legs = C.legs; if (G.ran) { C.yaw = O.yaw; C.main = O.main; C.jib = O.jib; C.ext = O.ext; C.legs = O.legs; } else { O.yaw = yaw; O.main = main; O.jib = jib; O.ext = ext; O.legs = legs; Object.assign(G.was, O); G.ran = true; }
    if (sc.lift === L_SWING) { // nobody swings it at people
      const held = sc.over < 1 && this._inTheSwing(sc, v);
      if (held && (sc.heldT += dt) > 16) sc.over = Math.min(1, sc.over + dt / 3); // somebody cannot get out of there: then it goes over their heads
      sc.flow = clamp(sc.flow + (held ? -2.5 : 1.2) * dt, 0, 1);
      sc.liftT += dt * sc.flow;
    } else sc.liftT += dt;
    const u = clamp(sc.liftT / T, 0, 1), rise = G.taut - HOOK_UP - LINE;
    let next = u >= 1;
    switch (sc.lift) {
      case L_LEGS:
        if (u < 0.8 && sc.feetT < 15 && (this._byFeet(v) || K.pocket(sc, v))) { sc.feetT += dt; sc.liftT -= dt; next = false; break; } // not onto anybody's toes, and nobody shut in between the two
        C.legs = u;
        if (!sc.driverDone && (sc.driver < 3 && sc.liftT < 40 || sc.begun && sc.liftT < 60 && Math.hypot(sc.wx - sc.pos.x, sc.wz - sc.pos.z) < (sc.drv?.safe ? 4 : 6))) next = false; // not while the driver is still beside the car
        if (next && this.cast && sc.liftT < 40) { const o = sc.jobs[J_R1]; if (sc.ctlOk && o && !(o.there && o.task === T_CONTROL) && !(o.skip === T_CONTROL && o.skipT > 0)) next = false; } // the boom does not move before somebody has his hands on the levers
        if (next) { this._overSlot(sc, v); C.legs = 1; sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; sc.c0 = C.yaw; }
        break;
      case L_REACH: { // free swing: straight between the two sets of joint angles
        const lift = smooth(u * 1.5), turn = smooth((u - 0.18) / 0.82);
        v.aimCrane(sc.r1, sc.u1);
        C.main = mix(sc.m0, C.main, lift); C.jib = mix(sc.j0, C.jib, lift); C.ext = mix(sc.e0, C.ext, smooth((u - 0.25) / 0.75));
        C.yaw = mix(sc.c0, sc.c1, turn);
        if (next && this.cast && sc.liftT < (sc.again ? 15 : 24) && !K.strapThere(sc)) next = false; // the hook waits overhead for the one with the strap
        if (this.haul.busy(sc)) { next = false; sc.moved = true; sc.liftT = Math.min(sc.liftT, T); } else if (sc.moved) { sc.moved = false; sc.liftT = 0; this._overSlot(sc, v); sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; sc.c0 = C.yaw; next = false; } // it stands elsewhere now
        if (next) sc.workT = sc.idleT = 0;
        break;
      }
      case L_HOOK: // down between the two at the roll hoop, who hang the strap on it
        this._overSlot(sc, v); v.aimCrane(sc.r1, sc.u1 - 0.75 * smooth(sc.liftT / SEAT)); C.yaw = sc.c1;
        C.loaded = true; C.hookYaw = v.yaw + sc.c1 + wrapPi(sc.yaw - v.yaw - sc.c1) * smooth(sc.liftT / SEAT);
        if (!this.cast?.castPose) { if (sc.liftT > SEAT) { G.state = Math.max(2, G.state); G.t = Math.min(STRAP_ON, G.t + dt); if (G.secured) G.state = 3; } next = G.released; } // the vehicles alone, without people
        else {
          next = G.released && sc.liftT > SEAT && K.clear(sc);
          // No clock lifts a car through a person or on half a strap, and nobody goes home without it: they begin again, from the other side, with others, or roll it to a better place first.
          if (G.t > sc.workT) { sc.workT = G.t; sc.idleT = 0; } else sc.idleT += dt;
          if (!next && sc.pack) this._breakOff(sc, C);
          else if (!next && G.released) K.waitFor(sc, dt);
          else if (!next && sc.idleT > (G.t > 0 ? 14 : 18)) { if (sc.again > 4) this._breakOff(sc, C); else this._again(sc, v, C); }
        }
        if (next) {
          sc.u1 -= 0.75; sc.u0 = sc.u1; sc.yaw0 = sc.yaw;
          const d = wrapPi(v.yaw - sc.yaw);
          sc.backward = Math.abs(d) > Math.PI / 2; sc.yaw1 = sc.yaw + (sc.backward ? wrapPi(d + Math.PI) : d);
          if (!sc.posed) { if (sc.byPlayer && this.hasCar) { sc.P0.copy(this.carPos); sc.Q0.copy(this.carQuat); } sc.P.copy(sc.P0); sc.Q.copy(sc.Q0); } // else as they have put it down, or as the wedges hold it
          K.leaveRopes(sc);
          sc.loaded = 1; sc.posed = true; sc.kept = false;
          sc.rest1 = S.stands(LEVEL, sc.flags) - (sc.byPlayer ? 0 : CAR_RIDE); // as it will stand on the deck
          G.lift(v);
        }
        break;
      case L_RAISE: // hand high, wait, look; it goes no further while anybody stands where the load will pass
        v.aimCrane(sc.r1, sc.u0 + (rise + 0.35) * smooth((sc.liftT - 0.6) / (T - 0.9)));
        if (next && sc.liftT < 8 && this._under(sc)) next = false; // and in the swing it waits again for whoever is still in the way
        break;
      case L_UP: v.aimCrane(sc.r1, mix(sc.u0 + rise + 0.35, this._clearance(sc, v), smooth(u))); break;
      case L_SWING: {
        const k = smooth(u), far = v.spec.crane.shoulder[2] - K.hoopZ(sc);
        v.aimCrane(mix(sc.r1, far, k), this._clearance(sc, v));
        C.yaw = sc.c1 * (1 - k); C.hookYaw = mix(sc.yaw0, sc.yaw1, k);
        sc.block.on = false;
        if (next && sc.liftT < T + (Math.abs(wrapPi(G.load.yaw - sc.yaw1)) > 0.3 ? 16 : 5) && (Math.hypot(G.load.hook[0] - G.load.tip[0], G.load.hook[2] - G.load.tip[2]) > 0.05 || Math.abs(wrapPi(G.load.yaw - sc.yaw1)) > 0.16)) { next = false; sc.liftT = Math.max(sc.liftT, T); } // not before it hangs still and lies along the deck
        break;
      }
      case L_LOWER: {
        const far = v.spec.crane.shoulder[2] - K.hoopZ(sc), deck = DECK_Y + CAR_RIDE + G.taut - v.spec.crane.shoulder[1];
        if (sc.loaded === 1) {
          v.aimCrane(far, mix(this._clearance(sc, v), deck - 0.16, smooth((sc.liftT - 0.5) / (T - 0.5)))); next = false;
          G.landT = G.load.weightOnWheels > 0.85 && G.load.tension < 900 ? G.landT + dt : 0;
          if (G.landT > 0.35 || sc.liftT > T + 6) { sc.PH.copy(sc.P); sc.QH.copy(sc.Q); sc.loaded = 2; sc.landedT = 0; G.live = false; G.castOff(); C.lastX = NaN; sc.r1 = far; sc.u1 = deck - 0.16; }
          break;
        }
        next = this._besideDeck(sc, v, dt);
        break;
      }
      case L_STOW: // boom over the car and down: it travels folded behind the cab only when the deck is empty
        C.loaded = u < 0.16; C.yaw = sc.c0 * (1 - smooth(sc.loaded ? u / 0.5 : (u - 0.32) / 0.56));
        C.main = mix(sc.m0, sc.loaded ? 0.42 : 0.30, smooth((u - 0.1) / 0.5)); C.jib = mix(sc.j0, sc.loaded ? -0.42 : -0.30, smooth((u - 0.1) / 0.5)); C.ext = mix(sc.e0, 0, smooth((u - 0.1) / 0.5));
        C.legs = 1 - smooth((u - 0.6) / 0.4);
        if (sc.loaded) { sc.deckT += dt; if (next && !K.done(sc)) next = false; }
        if (next && sc.loaded) this.crowdLife?.notify?.("lift_done", sc.data);
        break;
      default:
    }
    O.yaw = C.yaw; O.main = C.main; O.jib = C.jib; O.ext = C.ext; O.legs = C.legs; C.yaw = yaw; C.main = main; C.jib = jib; C.ext = ext; C.legs = legs; G.obey(v, dt);
    v._skin();
    if (sc.loaded !== 1) swing(C, 1.3, 0.8, 1, dt); // the empty hook swings as well
    G.load.turnTo = C.hookYaw; G.step(v, dt);
    if (sc.loaded === 1) { this._pushPose(sc); S.wreck(sc.index, this._origin(sc, this._v0), sc.Q, sc.flags); }
    if (next) { sc.lift++; sc.liftT = 0; }
  }
  /** The boom folds without a load. */
  _breakOff(sc, C) { const G = sc.rig; sc.lift = L_STOW; sc.liftT = 0; sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; sc.c0 = C.yaw; if (G.state < 5) { G.state = 5; G.castOff(); } }
  /** Nobody has got the strap on: once more, with whoever is free now and from the other side; the third time the car is rolled away from what is in the way. */
  _again(sc, v, C) {
    const G = sc.rig, first = G.state === 0 ? this.crew[sc.slots[0]] : null; sc.again++; sc.slots.fill(-1); sc.slotFail.fill(0); sc.swapped = false; sc.flip = !sc.flip; sc.turns = 0;
    for (const c of this.crew) if (c.scene === sc && (c.skip === T_STRAP || c.skip === T_GUIDE)) c.skipT = 0;
    if (first && first.scene === sc && !first.there) { first.skip = T_STRAP; first.skipT = 45; } // he has not even got to the locker: somebody else goes
    if (G.state === 2) { G.state = this.crew[G.carrier]?.scene === sc ? 1 : 0; if (!G.state) G.fetchT = 0; }
    G.t = 0; G.a.whole = undefined; G.side = -G.side; G.sideOk = true;
    if (sc.again > 1 && this.haul.ask(sc)) G.side = -G.side;
    sc.lift = L_REACH; sc.liftT = 0; this._overSlot(sc, v); sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; sc.c0 = C.yaw;
  }
  /** Where the tip of the boom has to be for the hook to hang over the slot of the roll hoop: sc.c1, sc.r1, sc.u1 (with 0.75 m to come down). */
  _overSlot(sc, v) {
    this.space.toWorld(sc.index, sc.lift === L_HOOK ? sc.rig.reachOut : 0, SLOT[1], sc.rig.along - (sc.lift === L_HOOK ? 0.05 * (1 - smooth((sc.rig.t - 5.2) / 0.5)) : 0), O3); this._polar(v, O3[0], O3[1] + HOOK_UP - SLOT[1] + LINE + 0.75, O3[2]);
    sc.c1 = this._cy; sc.r1 = this._cr; sc.u1 = this._cu;
  }
  /** The car stands: slack, then the hook comes over the edge of the deck, to the one who takes the strap off it. True when it is free. */
  _besideDeck(sc, v, dt) {
    const C = v.crane, G = sc.rig, t = sc.landedT; void dt;
    this.crane.unhookAt(sc, v, this._v0); this._polar(v, this._v0.x, this._v0.y + LINE, this._v0.z);
    const k = smooth((t - 1.4) / 2.6), up = 0.22 * Math.sin(Math.PI * k); C.yaw = this._cy * k; v.aimCrane(mix(sc.r1, this._cr, k), mix(sc.u1, this._cu, k) + up); C.yaw = this._cy * k; sc.hookLow = t > 4.5;
    if (!this.cast || t > 32 && !G.off || t > 48) { G.hookFree = true; if (G.state < 5) G.state = 5; } // nobody there to do it
    if (!G.hookFree || t < 48 && G.off && G.off < 1.9) return false;
    sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; sc.c0 = C.yaw; return true;
  }

  /** Does anybody stand where the crane's feet come out? */
  _byFeet(v) {
    const s = Math.sin(v.yaw), q = Math.cos(v.yaw);
    for (const c of this.crew) if (c.phase >= C_OUT && c.phase <= C_IN) {
      const dx = c.px - v.x, dz = c.pz - v.z, b = Math.abs(dx * q - dz * s);
      if (Math.abs(dx * s + dz * q - 1.98) < 0.65 && b > v.spec.W / 2 - 0.1 && b < v.spec.W / 2 + 0.95) return true;
    }
    return false;
  }
  /** Is anybody under the way of the load? */
  _under(sc) {
    const S = this.space, k = S.keeps.find((p) => p.on && p.id === 3 + sc.index);
    if (!k) return false;
    for (const c of this.crew) if (c.phase >= C_OUT && c.task !== T_CONTROL && c.task !== T_GUIDE && !(c.task === T_SIGNAL && S.beyond(sc.index, c.px, c.pz) > 2) && S.within(k, c.px, c.pz)) return true;
    return false;
  }
  /** Does the load come at somebody? Behind it only whoever stands close matters. */
  _inTheSwing(sc, v) {
    const g = v.toWorld(this._v1, 0, 0, DECK_Z).sub(sc.P);
    for (const c of this.crew) {
      if (c.phase < C_OUT || c.task === T_GUIDE) continue; // whoever has a rope sees it come and goes with it
      const before = (c.px - sc.P.x) * g.x + (c.pz - sc.P.z) * g.z >= 0; // it turns while it swings: close behind it nobody is safe either
      if (this.space.beyond(sc.index, c.px, c.pz) < (before ? 1.05 : 0.45)) return true;
    }
    return false;
  }
  /** How high the tip of the boom has to be over the shoulder of the crane to swing the car over the deck: the car hangs nose or tail down. */
  _clearance(sc, v) { return Math.max(sc.u0 + sc.rig.taut - HOOK_UP - LINE + 0.35, DECK_Y + CAR_RIDE + 0.62 + sc.rig.taut - v.spec.crane.shoulder[1]) + 0.9 * smooth(sc.over); }
  _onDeck(sc, v) {
    v.toWorld(sc.P, 0, DECK_Y + sc.rest1, DECK_Z);
    this._m0.copy(v.body);
    sc.Q.setFromRotationMatrix(this._m0);
    if (sc.backward) sc.Q.multiply(this._q0.setFromAxisAngle(this._up, Math.PI));
    if (sc.landedT < 1.2) { const k = 1 - smooth(sc.landedT / 1.2); sc.P.lerp(sc.PH, k); sc.Q.slerp(sc.QH, k); } // from where it has come down: it settles on its tyres
    this._pushPose(sc);
  }

  /** On a wet road the side of the body one looks at stands on its head before it, soft and drawn out toward the eye. */
  _mirrored(v, nb, m, tone) {
    const dx = this.camPos.x - v.x, dz = this.camPos.z - v.z, d = Math.hypot(dx, dz) || 1, h = this.camPos.y - v.y; if (d > 90 || h < 0.3) return nb;
    const ux = dx / d, uz = dz / d, c = Math.cos(v.yaw), s = Math.sin(v.yaw), S = v.spec, along = Math.abs(ux * s + uz * c), across = Math.abs(ux * c - uz * s), wide = S.L * across + S.W * along, near = Math.min(S.L / 2 / Math.max(along, 1e-3), S.W / 2 / Math.max(across, 1e-3)) * 0.92;
    const long = Math.min(d - near - 0.5, S.H * (d - near) / (h + S.H) * 1.1); nb = this._tracks(v, nb, m, tone); if (long < 0.4) return nb; // the mirrored roof lies so far before the car
    const e = m.elements, q = near + long / 2, x = v.x + ux * q, z = v.z + uz * q, g = this.ground(x, z), g0 = v.y, paint = PAINTS[v.kind]?.() ?? GREY, k = (1 - v.fade) * clamp((this.wet - 0.15) / 0.5, 0, 1) * (0.34 + 0.56 * d / (d + 3 * h)); // the flatter one looks at the water, the more it mirrors
    const wx = -uz * wide * 0.525, wz = ux * wide * 0.525, tilt = this.ground(x + wx, z + wz) - this.ground(x - wx, z - wz), fall = this.ground(v.x + ux * near, v.z + uz * near) - this.ground(v.x + ux * (near + long), v.z + uz * (near + long)); // it lies on the road, which leans and bends
    e[0] = 2 * wx; e[1] = tilt || 0; e[2] = 2 * wz; e[3] = paint.r * 0.6; e[4] = 0; e[5] = 1; e[6] = 0; e[7] = paint.g * 0.6; e[8] = -ux * long; e[9] = fall || 0; e[10] = -uz * long; e[11] = paint.b * 0.6; e[12] = x; e[13] = (g === g ? g : g0) + 0.045; e[14] = z; e[15] = 1;
    this.blobs.setMatrixAt(nb, m); tone[nb * 3] = 0.66 * k; tone[nb * 3 + 1] = 2; tone[nb * 3 + 2] = across; nb++;
    // lamps: two in front or two behind, and whatever flashes on the roof
    const M = v.body.elements, ahead = (dx * s + dz * c) > 0 ? 1 : -1, H = LAMPS[v.kind]?.head, lit = ahead > 0 ? v.lamps.x : v.lamps.y, face = Math.abs(ux * s + uz * c);
    if (H && lit > 0.05 && face > 0.25) for (const q of SIDES) nb = this._streak(M, q * H[0], H[1], ahead * H[2], 0.30, ahead > 0 ? 1.0 : 0.95, ahead > 0 ? 0.95 : 0.05, ahead > 0 ? 0.84 : 0.03, k * face * Math.min(1, lit * (ahead > 0 ? 1.0 : 0.9)), nb, m, tone);
    const roof = LAMPS[v.kind]?.lamps; if (roof) for (let i = 0; i < 2; i++) { const L = roof[i], f = this.lights.flash(v, L[4]); if (f > 0.05) nb = this._streak(M, L[0], L[1], L[2], 0.42, L[3] ? 1.5 : 0.08, L[3] ? 0.62 : 0.30, L[3] ? 0.05 : 1.9, k * Math.min(1, f) * 0.8, nb, m, tone); }
    return nb;
  }
  /** Where a lamp mirrors on the water: a long streak toward the eye. */
  _streak(M, lx, ly, lz, w, r, g, b, a, nb, m, tone) {
    if (a < 0.02 || nb >= NBLOB - 6) return nb;
    const x = M[0] * lx + M[4] * ly + M[8] * lz + M[12], y = M[1] * lx + M[5] * ly + M[9] * lz + M[13], z = M[2] * lx + M[6] * ly + M[10] * lz + M[14], g0 = this.ground(x, z), up = Math.max(0.2, y - (g0 === g0 ? g0 : y - 0.8)), h = this.camPos.y - (y - up), dx = this.camPos.x - x, dz = this.camPos.z - z, d = Math.hypot(dx, dz) || 1;
    if (h < 0.3 || d < 2) return nb; const far = d * up / (up + h), from = far * 0.30, to = Math.min(d * 0.9, far * 2.1 + 0.6), ux = dx / d, uz = dz / d, n = (from + to) / 2, long = to - from, X = x + ux * n, Z = z + uz * n, G = this.ground(X, Z), e = m.elements; if (G !== G) return nb;
    const fall = this.ground(x + ux * from, z + uz * from) - this.ground(x + ux * to, z + uz * to), W = w * (0.8 + d * 0.012);
    e[0] = -uz * W; e[1] = 0; e[2] = ux * W; e[3] = r; e[4] = 0; e[5] = 1; e[6] = 0; e[7] = g; e[8] = -ux * long; e[9] = fall || 0; e[10] = -uz * long; e[11] = b; e[12] = X; e[13] = G + 0.05; e[14] = Z; e[15] = 1;
    this.blobs.setMatrixAt(nb, m); tone[nb * 3] = a; tone[nb * 3 + 1] = 3; tone[nb * 3 + 2] = 0; return nb + 1;
  }
  /** The tracks behind it on the wet road; the rain closes them within half a minute once it stands. */
  _tracks(v, nb, m, tone) {
    const S = v.spec, a = 0.34 * clamp((this.wet - 0.15) / 0.5, 0, 1) * (1 - v.fade) * (v.state === V_PARKED ? Math.exp(-v.stopT / 22) : 1); if (a < 0.02) return nb;
    const s = Math.sin(v.yaw), c = Math.cos(v.yaw), long = 9, z0 = S.axR - 0.1, mid = z0 - long / 2, x = v.x + s * mid, z = v.z + c * mid, e = m.elements, w = S.track / 0.70, G = this.ground(x, z); if (G !== G) return nb;
    const fall = this.ground(v.x + s * z0, v.z + c * z0) - this.ground(v.x + s * (z0 - long), v.z + c * (z0 - long)), tilt = this.ground(x + c * 0.8, z - s * 0.8) - this.ground(x - c * 0.8, z + s * 0.8);
    e[0] = c * w; e[1] = (tilt || 0) * w / 1.6; e[2] = -s * w; e[3] = 0; e[4] = 0; e[5] = 1; e[6] = 0; e[7] = 0; e[8] = -s * long; e[9] = -(fall || 0); e[10] = -c * long; e[11] = 0; e[12] = x; e[13] = G + 0.03; e[14] = z; e[15] = 1;
    this.blobs.setMatrixAt(nb, m); tone[nb * 3] = a; tone[nb * 3 + 1] = 4; tone[nb * 3 + 2] = 0; return nb + 1;
  }
  // ---------------------------------------------------------------- what the rest of the game needs to know
  _report(dt) {
    const P = this.plan, cau = this._caution;
    let level = 0, bs = 0, bl = 0, bd = Infinity, scenes = 0, draws = 0;
    let me = 0;
    if (this.hasCar) { this._carHint = P.locate(this.carPos.x, this.carPos.z, this._carHint); me = P.s; }
    for (const sc of this.scenes) {
      if (!sc.on) continue;
      scenes++;
      let l = sc.t > 0.8 && !sc.clearSent ? 1 : 0;
      for (const v of sc.vehicles) if (v && v.state !== V_IDLE) {
        const d = Math.abs(P.gap(sc.s, v.s));
        if (v.state !== V_PARKED && (v.state === V_IN || d < 120)) l = 2; // parked, the local yellow covers it
      }
      if (sc.sweepT > 0.01 && !sc.pack) for (const c of this.crew) if (c.scene === sc && c.task === T_SWEEP) l = 2;
      const d = P.wrap(sc.s - me);
      if (l > level || (l === level && l > 0 && d < bd)) { level = l; bs = sc.s; bl = sc.lat; bd = d; }
    }
    cau.level = level; cau.s = bs; cau.lat = bl;

    // boxes for the other cars to steer round, and the lane they may take
    this.closure.step(dt);
    const ob = this._obstacles;
    for (let k = 0; k < ob.length; k++) {
      const o = ob[k], v = this.vehicles[k];
      o.active = !!v && v.state !== V_IDLE && v.fade < 0.5;
      if (!o.active) continue;
      o.x = v.x; o.y = v.y; o.z = v.z; o.yaw = v.yaw;
      o.halfL = v.spec.L / 2; o.halfW = v.spec.W / 2; o.mass = v.spec.mass; o.moving = v.state !== V_PARKED;
      // Director vehicles drive forward only. Supply world velocity for
      // contact impulses and for the marshals checking a landing site.
      o.vx = o.moving ? Math.sin(v.yaw) * v.v : 0;
      o.vz = o.moving ? Math.cos(v.yaw) * v.v : 0;
    }

    // sounds
    for (let k = 0; k < this.vehicles.length; k++) {
      const v = this.vehicles[k], a = this._vehEm[k], on = v.state !== V_IDLE;
      const siren = a[0], diesel = a[1];
      siren.active = on && (v.state === V_IN && v.kind !== "craneFlatbed" && !!v.scene && Math.abs(P.gap(v.s, v.scene.s)) > 60 || v.state === V_OUT && v.patient);
      diesel.active = on;
      if (!on) continue;
      siren.x = diesel.x = v.x; siren.y = diesel.y = v.y + 1.2; siren.z = diesel.z = v.z;
      siren.level = 1; siren.rate = v.kind === "ambulance" || v.kind === "rescueTruck" ? 0.92 : 1;
      const rpm = v.state === V_PARKED ? (v.kind === "craneFlatbed" && v.scene && v.scene.lift > L_NONE && v.scene.lift < L_DONE ? 0.75 : 0.5) : 0.55 + 0.45 * ((v.v * 0.34) % 1) + 0.25 * clamp(v.a / 3, 0, 1);
      v.rpm += (rpm - v.rpm) * Math.min(1, dt * 5);
      diesel.rate = v.rpm; diesel.level = (v.spec.L > 6 ? 0.9 : 0.6) * (v.state === V_PARKED ? 0.55 : 0.75 + 0.25 * clamp(v.a / 2, 0, 1)) * (1 - v.fade);
    }
    for (let k = 0; k < this.scenes.length; k++) {
      const sc = this.scenes[k], E = this._sceneEm[k], fire = E[0], ext = E[1], crane = E[2], beep = E[3], clap = E[4], broom = E[5];
      sc.sprayNow = Math.max(0, sc.sprayNow - dt); sc.applause = Math.max(0, sc.applause - dt);
      fire.active = sc.on && sc.burning; ext.active = sc.on && sc.sprayNow > 0; clap.active = sc.on && sc.applause > 0;
      crane.active = beep.active = broom.active = false;
      if (!sc.on) continue;
      fire.x = ext.x = sc.fireAt.x; fire.y = ext.y = sc.fireAt.y + 0.6; fire.z = ext.z = sc.fireAt.z; fire.level = 1; ext.level = 1;
      clap.x = sc.wx; clap.y = sc.gy + 1.5; clap.z = sc.wz; clap.level = clamp(sc.applause / 2, 0, 1);
      const v = sc.vehicles[VEH_FLATBED];
      if (v && v.state === V_PARKED && sc.lift > L_NONE && sc.lift < L_DONE) {
        crane.active = true; crane.x = beep.x = v.x; crane.y = beep.y = v.y + 2; crane.z = beep.z = v.z; crane.level = sc.lift === L_HOOK ? 0.25 : 0.8;
        beep.active = sc.lift === L_LEGS || sc.lift === L_SWING; beep.level = 0.5;
      }
      if (sc.sweepT > 0) for (const c of this.crew) if (c.scene === sc && c.there && c.act === "SWEEP") { broom.active = true; broom.x = c.px; broom.y = c.py; broom.z = c.pz; broom.level = 0.6; break; }
    }

    // shadows under the vehicles, powder on the road, light round the lamps
    let nb = 0;
    const m = this._m0, bm = this.blobs, L = this.lights, tone = bm.instanceColor.array;
    if (this.hasCam) L.begin(this.camPos, this.camFwd, this.night, this.time, dt);
    for (const v of this.vehicles) {
      const out = v.crewOut && v.state === V_PARKED;
      const real = this.riders.update(v, v.state !== V_IDLE && !out && this.hasCam, v.state === V_PARKED, JOB_ROLE[CREW_OF[v.kind][0]], v.index * 0.37 + (this.seed0 % 89) / 89, this.camPos, this.time, dt);
      v.pose.x = real || out ? 0 : 1;
      this.riders.back(v, this.camPos, dt);
      if (v.state === V_IDLE) continue;
      draws++;
      const e = m.elements, r = v.root.elements, w = v.spec.W * 1.32, l = v.spec.L * 1.10;
      for (let q = 0; q < 3; q++) { e[q] = r[q] * w; e[4 + q] = r[4 + q]; e[8 + q] = r[8 + q] * l; }
      e[3] = (v.spec.axF + v.spec.axR) / l; e[7] = e[11] = 0; e[15] = 1;
      e[12] = r[12] + r[4] * 0.025; e[13] = r[13] + r[5] * 0.025; e[14] = r[14] + r[6] * 0.025;
      bm.setMatrixAt(nb, m); tone[nb * 3] = (0.50 + 0.26 * this.wet) * (1 - v.fade); tone[nb * 3 + 1] = 0; tone[nb * 3 + 2] = (v.spec.axF - v.spec.axR) / (v.spec.L * 1.1); nb++;
      if (this.hasCam && this.wet > 0.15 && nb < NBLOB - 14) nb = this._mirrored(v, nb, m, tone);
      if (this.hasCam) { L.add(v, this.ground); const d = Math.hypot(this.camPos.x - v.x, this.camPos.y - v.y, this.camPos.z - v.z) * Math.tan(this.camHalf) * 0.85, near = v.mesh.geometry === v.full; if (near ? d > 44 : d < 38) v.mesh.geometry = near ? v.less : v.full; } // through a long lens it is close
    }
    for (const p of this._powder) {
      if (!p.on) continue;
      p.a -= dt * 0.004;
      if (p.a <= 0.02) { p.on = false; continue; }
      m.makeScale(p.r * 2, 1, p.r * 2).setPosition(p.x, p.y + 0.02, p.z);
      bm.setMatrixAt(nb, m); tone[nb * 3] = p.a; tone[nb * 3 + 1] = 1; tone[nb * 3 + 2] = p.k; nb++;
    }
    bm.count = nb; bm.visible = nb > 0;
    if (nb) { bm.instanceMatrix.needsUpdate = true; bm.instanceColor.needsUpdate = true; draws++; }
    // Cars that were hit hard flash blue until the scene is over: the waiting ones too, for that is how the crews tell them apart
    if (this.hasCam) for (const list of [this.scenes, this.queue]) for (const q of list) {
      let e = q.on && q.hasCar !== false && q.model?.visible !== false && q.model?.matrixWorld?.elements;
      if (e && q.posed) { // on the hook and on the deck the light goes with the car; strapped down it has done its work
        if (q.removed || q.lift >= L_DONE) continue;
        e = this._m0.makeRotationFromQuaternion(q.Q).setPosition(q.P.x, q.P.y + (q.byPlayer ? 0 : CAR_RIDE), q.P.z).elements;
      }
      if (e && (triage(q) < 3 || q.severity >= 0.8)) L.medical(e, (q.carIndex + 1) * 0.37);
    }
    if (this.hasCam) draws += L.end(); else L.hide();
    this._quiet = false;
    const st = this._stats;
    st.scenes = scenes; st.drawCalls = draws + Number(this.gear.mesh.visible) + Number(this.approach.mesh.visible);
    let nq = 0; for (const q of this.queue) if (q.on) nq++;
    st.queued = nq;
  }

  /** One disc facing the camera, a little in front of the lamp. */

  /** A car has run into vehicle k: rock it on its springs. */
  nudge(k, vx, vz) {
    const v = this.vehicles[k];
    if (!v || v.state === V_IDLE || !Number.isFinite(vx) || !Number.isFinite(vz)) return;
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), m = 1200 / v.spec.mass;
    v.vr += clamp((vx * cy - vz * sy) * m * 0.10, -0.9, 0.9);
    v.vp += clamp((vx * sy + vz * cy) * m * 0.06, -0.5, 0.5);
  }

  // ---------------------------------------------------------------- clearing the stage
  /** Everybody and everything gone at once: a new run, a restart or a jump in the replay. */
  reset() {
    this.medical?.reset();
    for (const c of this.crew) if (c.phase !== C_FREE) { if (c.h >= 0) this.cast?.castRelease?.(c.h, true); c.clear(); }
    if (this.cast?.castReleaseGroup) for (let g = 1; g <= MAX_SCENES; g++) this.cast.castReleaseGroup(g, true);
    this.riders.clear();
    for (const v of this.vehicles) v.clear();
    for (const s of this.scenes) { this._endDriver(s); s.clear(); }
    for (const q of this.queue) q.on = false;
    for (const q of this._left) q.on = false;
    for (const p of this._powder) p.on = false;
    this.things.reset(); this.space.reset(); this.drivers?.reset();
    for (const w of this.wreckPose) { w.active = w.removed = w.driverOut = false; w.carIndex = -1; }
    this.runOverNow = false; this.time = 0; this._rng = this.seed0; this._planned = false;
    this._carHint = -1; this._rivalHint.fill(-1);
    this._quiet = false; this._idle(); this._caution.s = this._caution.lat = 0;
    this._stats.dispatched = this._stats.noRoute = this._stats.stuck = 0;
  }

  dispose() {
    this.reset();
    if (this._ownDrivers) this.drivers.dispose?.();
    if (this.cast && "externalRescue" in this.cast) this.cast.externalRescue = false;
    this.root.parent?.remove(this.root);
    for (const v of this.vehicles) { v.less.dispose(); v.full.dispose(); v.mesh.skeleton.dispose(); v.mat.dispose(); }
    this.gear.dispose();
    for (const m of [this.blobs, this.approach.mesh]) { m.geometry.dispose(); m.material.dispose(); m.dispose(); }
    this.posted?.dispose(); this.lights.dispose();
  }
}

export const RESCUE_LIMITS = Object.freeze({ crew: MAX_CREW, vehicles: FLEET.length, scenes: MAX_SCENES, glows: NGLOW, blobs: NBLOB });
export const _test = { ROOF_HAND, T_PUSH, boxesTouch, segmentBox, turn, A, V_IDLE, V_IN, V_PARKED, V_OUT, C_FREE, C_OUT, C_WORK, C_IN, L_SWING, L_DONE, VEH_KIND, VEH_SLOTS, LANE_CAR, LANE_TRUCK, LANE_W, LANE_L };
