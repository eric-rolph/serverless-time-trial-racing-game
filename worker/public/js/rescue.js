/**
 * rescue.js — fire, medical and recovery crews for any wreck on any circuit.
 *
 * Presentation only: nothing here reaches the physics kernel or the world colliders. The planner reads the
 * track and the world layout once (prepare(), behind the splash) and finds a lane along both verges; after that
 * update() and notify() allocate nothing.
 *
 *   new RescueDirector({ THREE, scene, ambience, layout, track, effects, crowdLife, applyWorldAtmosphere, seed })
 *   prepare() · notify(type, data) · update(dt, ctx) · setPrewarm(on) · reset() · dispose()
 *   root · stats · caution · obstacles · emitters · active · holdRespawn · wreckPose · applyWreckPose(object3d)
 *
 * notify: "wreck" { pos, normal, severity, level 1|2|3, fire, overturned, byPlayer, carIndex, quat | yaw }
 *         "fire" { pos } · "carMoved" · "runOver" · "wreckMoved" { pos, quat | yaw, carIndex }
 *
 * People come from crowd-life.js (its cast API). Without it, or with an older one, the vehicles still work.
 */
import {
  vehicleGeometry, vehicleBones, vehicleSpec, createVehicleMaterial, LAMP_TIME, BEACON_CYCLE, releaseVehicleBuilders,
} from "./rescue-models.js";
import { WORLD_ATMO } from "./lighting.js";

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };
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
    return 0;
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
const DECK_Y = 1.13;       // flatbed deck
const DECK_Z = -1.62;      // where a car's middle rests on it

/** Lamps that get a glow around them: [x, y, z, colour 0 blue 1 amber 2 green, flash slot 0 left 1 right 2 centre]. */
const BLUE = 0, AMBER = 1;
const GLOWS = {
  firePickup: { head: [0.68, 0.88, 2.62], lamps: [[0.44, 1.91, -0.02, BLUE, 0], [-0.44, 1.91, -0.02, BLUE, 1], [0.62, 1.94, -1.13, BLUE, 0], [-0.62, 1.94, -1.13, BLUE, 1]] },
  medicalCar: { head: [0.68, 0.79, 2.28], lamps: [[0.42, 1.84, -0.18, BLUE, 0], [-0.42, 1.84, -0.18, BLUE, 1], [0.1, 1.84, -0.18, AMBER, 2]] },
  ambulance: { head: [0.72, 0.90, 2.86], lamps: [[0.55, 2.70, 0.92, BLUE, 0], [-0.55, 2.70, 0.92, BLUE, 1], [0.78, 2.55, -2.94, BLUE, 0], [-0.78, 2.55, -2.94, BLUE, 1]] },
  rescueTruck: { head: [0.72, 0.92, 3.18], lamps: [[0.52, 2.45, 1.36, BLUE, 0], [-0.52, 2.45, 1.36, BLUE, 1], [0.96, 2.86, -3.10, BLUE, 0], [-0.96, 2.86, -3.10, BLUE, 1]] },
  craneFlatbed: { head: [0.74, 0.72, 4.36], lamps: [[0.55, 2.87, 3.30, AMBER, 0], [-0.55, 2.87, 3.30, AMBER, 1], [0, 2.84, 2.46, AMBER, 2]] },
  telehandler: { head: [0.30, 0.80, 1.74], lamps: [[0.52, 1.95, -0.3, AMBER, 2]] },
  courseCar: { head: [0.64, 0.62, 2.2], lamps: [[0.42, 1.53, -0.30, AMBER, 0], [-0.42, 1.53, -0.30, AMBER, 1]] },
};
const FLEET = ["firePickup", "medicalCar", "rescueTruck", "ambulance", "craneFlatbed", "firePickup", "medicalCar"];

class Vehicle {
  constructor(dir, kind, index) {
    const T = dir.T;
    this.dir = dir; this.kind = kind; this.index = index;
    this.spec = vehicleSpec(kind);
    this.glow = GLOWS[kind];
    this.lane = this.spec.L > 6.4 ? LANE_TRUCK : LANE_CAR;
    this.W = LANE_W[this.lane];
    this.pivots = vehicleBones(kind);
    const nb = this.spec.bones;
    this.bones = Array.from({ length: nb }, () => { const b = new T.Bone(); b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false; return b; });
    this.mat = createVehicleMaterial(dir.applyWorldAtmosphere);
    this.lamps = this.mat.userData.uLamps.value;
    this.beacon = this.mat.userData.uBeacon.value;
    this.beacon.z = (index * 0.37) % 1;
    const mesh = this.mesh = new T.SkinnedMesh(vehicleGeometry(kind, { skinned: true }), this.mat);
    mesh.name = "Rescue " + kind;
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = true;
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
    this.doors = new Float32Array(4); this.doorT = new Float32Array(4);
    this.wheelY = new Float32Array(4);
    this.block = { on: false, owner: this, x: 0, z: 0, yaw: 0, halfL: this.spec.L / 2, halfW: this.spec.W / 2, s: 0, lat: 0, hs: 0, hl: 0, margin: 0.6 };
    this.crane = { yaw: 0, main: 0, jib: 0, ext: 0, legs: 0, sling: 0, loaded: false, hookYaw: 0, tipX: 0, tipY: 0, tipZ: 0 };
    this.clear();
  }

  clear() {
    this.state = V_IDLE; this.scene = null;
    this.s = this.sA = this.sB = 0; this.n = 0; this.side = 1;
    this.v = 0; this.a = 0; this.hold = 0; this.t = 0; this.stopT = 0; this.gone = 0;
    this.x = this.y = this.z = 0; this.yaw = 0; this.steer = 0; this.spin = 0; this.yawRate = 0;
    this.rx = this.rz = 0;
    this.pitch = this.roll = this.heave = 0; this.vp = this.vr = this.vh = 0;
    this.doors.fill(0); this.doorT.fill(0); this.wheelY.fill(0);
    this.fade = 0; this.dustT = 0; this.siren = 0; this.rpm = 0; this.crewOut = 0; this.wait = 0; this.look = 0; this.waited = 0; this.fading = false; this.slot = -1;
    const c = this.crane; c.yaw = c.main = c.jib = c.ext = c.legs = c.sling = c.hookYaw = 0; c.loaded = false;
    this.inset = 0; this.lock = false; this.stuck = 0; this.roundT = 0; this.barred = 0;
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
      let v = Math.min(S.vmax, Math.sqrt(S.ayMax / Math.max(1e-4, bend)));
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
    this.endX = this.x; this.endZ = this.z; this.endYaw = this.yaw;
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
      this.steer += (st - this.steer) * Math.min(1, dt * 6);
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
    const tp = -this.a * 0.0115 * S.roll + rough * 0.0045 * Math.sin(this.s * 1.7), tr = this.v * this.yawRate * 0.012 * S.roll + rough * 0.006 * Math.sin(this.s * 1.13 + 1);
    const th = rough * 0.010 * Math.sin(this.s * 2.3 + 2);
    for (let k = 0; k < n; k++) {
      this.vp += (w * w * (tp - this.pitch) - 0.8 * w * this.vp) * h; this.pitch += this.vp * h;
      this.vr += (w * w * (tr - this.roll) - 0.8 * w * this.vr) * h; this.roll += this.vr * h;
      this.vh += (w * w * (th - this.heave) - 0.9 * w * this.vh) * h; this.heave += this.vh * h;
    }
    this.pitch = clamp(this.pitch, -0.09, 0.09); this.roll = clamp(this.roll, -0.10, 0.10);
    for (let k = 0; k < 4; k++) this.doors[k] += clamp(this.doorT[k] - this.doors[k], -dt / 0.75, dt / 0.55);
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
    this.lamps.x = mix(this.lamps.x, moving ? 0.55 + 0.45 * night : 0.18 + 0.25 * night, Math.min(1, dt * 6));
    this.lamps.y = mix(this.lamps.y, moving && this.a < -0.8 ? 1 : this.state === V_PARKED && this.stopT < 1 ? 1 : 0.12 + 0.25 * night, Math.min(1, dt * 14));
    this.lamps.w = mix(this.lamps.w, this.state === V_PARKED && night > 0.25 ? 1 : 0, Math.min(1, dt * 2));
    const parked = this.state === V_PARKED && this.stopT > 2.5;
    this.beacon.x = this.state === V_OUT ? mix(this.beacon.x, 0.5, Math.min(1, dt)) : 1;
    this.beacon.y = this.kind === "craneFlatbed" || parked || this.state === V_OUT ? Math.min(1, this.beacon.y + dt) : Math.max(0, this.beacon.y - dt * 2);
    this.beacon.w = this.fade;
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
    A[0] = A[3] = A[4] = 0;
    for (let k = 0; k < 4; k++) {
      const d = this.doors[k];
      A[1] = (k & 1 ? 1 : -1) * 1.15 * d * d * (3 - 2 * d);
      this._joint(B[5 + k].matrixWorld, this.body, pv[5 + k]);
    }
    if (S.crane) this._skinCrane();
    const c = this.mesh.boundingSphere.center;
    c.x = this.x; c.y = this.y + S.H / 2; c.z = this.z;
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
    turn(B[16].matrixWorld, tip);
    if (C.sling > 0.99) B[17].matrixWorld.copy(B[16].matrixWorld);
    else if (C.sling > 0.01) { // the legs drop out of the hook
      const k = C.sling, w = B[17].matrixWorld; w.copy(B[16].matrixWorld);
      for (let q = 0; q < 12; q++) w.elements[q] *= k;
      const o = w.elements, hy = tip[1] - 0.36;
      o[12] = tx - (o[4] * hy + o[8] * tip[2]); o[13] = ty - 0.36 - (o[5] * hy + o[9] * tip[2]); o[14] = tz - (o[6] * hy + o[10] * tip[2]);
    }
    else B[17].matrixWorld.makeScale(0, 0, 0).setPosition(tx, ty, tz);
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
const J_M1 = 0, J_M2 = 1, J_F1 = 2, J_F2 = 3, J_D1 = 4, J_D2 = 5, J_T1 = 6, J_T2 = 7, J_T3 = 8, J_A1 = 9, J_A2 = 10, J_R1 = 11, J_R2 = 12, J_DRIVER = 13;
const NJOB = 14;
const JOB_ROLE = ["MARSHAL", "MARSHAL", "FIRE", "FIRE", "MEDIC", "MEDIC", "RECOVERY", "RECOVERY", "RECOVERY", "MEDIC", "MEDIC", "RECOVERY", "RECOVERY", "DRIVER"];
const CREW_OF = { firePickup: [J_F1, J_F2], medicalCar: [J_D1, J_D2], rescueTruck: [J_T1, J_T2, J_T3], ambulance: [J_A1, J_A2], craneFlatbed: [J_R1, J_R2] };
const MAX_CREW = 14;

// Places to stand, in the frame of the wreck: [beside it (+ is the side they work from), ahead, act there faces 0 the car, 1 the oncoming traffic]
const S_DOOR_A = 0, S_DOOR_B = 1, S_CUT = 2, S_SCREEN_A = 3, S_SCREEN_B = 4, S_NOSE = 5, S_TAIL = 6, S_ENGINE = 7, S_PUSH = 8 /* 4 */, S_STEADY_A = 12, S_STEADY_B = 13,
  S_WAIT = 14 /* 4 */, S_SWEEP = 18 /* 6 */, S_FIRE = 24 /* 4 */, S_FLAG = 28, S_WAVE = 29, S_WAVE_L = 30, S_WAVE_R = 31, S_CONTROL = 32, S_HOME = 33;
const NST = 34;
const SPOTS = [
  [1.42, 0.10], [1.42, -0.72], [1.46, 0.95], [2.55, 1.55], [2.55, -1.60], [0.9, 3.5], [0.9, -3.5], [1.32, 1.80],
  [1.62, 1.25], [1.62, 0.42], [1.62, -0.42], [1.62, -1.25], [0.15, 2.95], [-0.15, -2.95],
  [3.5, -2.7], [3.7, 0.3], [3.4, 2.7], [4.1, -1.2],
  [2.4, 3.0], [-2.3, 1.6], [-2.6, -1.8], [1.4, -4.1], [-1.2, 4.2], [3.0, -0.6],
];
const C_FREE = 0, C_SEAT = 1, C_OUT = 2, C_WORK = 3, C_BACK = 4, C_IN = 5;
const WATCH = [0.25, 0.2, 0.15, 0.2, 0, 0, 0, 0, 0, 0.3, 0.3, 0.1, 0.1, 0];

class Crew {
  constructor() { this.clear(); }
  clear() {
    this.h = -1; this.phase = C_FREE; this.job = -1; this.scene = null; this.veh = null; this.door = 0;
    this.station = -1; this.x = this.z = this.yaw = 0; this.there = false; this.t = 0; this.act = ""; this.prop = ""; this.tries = 0;
    this.px = this.pz = 0; this.homeX = this.homeZ = 0; this.k = 0; this.wait = 0; this.halt = 0; this.hint = -1; this.s = this.lat = this.vl = 0; this.think = 0; this.spray = 0; this.speed = 2;
  }
}

// ================================================================ scenes
const L_NONE = 0, L_LEGS = 1, L_REACH = 2, L_HOOK = 3, L_RAISE = 4, L_UP = 5, L_SWING = 6, L_LOWER = 7, L_STOW = 8, L_DONE = 9;
const LIFT_T = [0, 2.6, 4.6, 3.4, 2.8, 3.6, 6.2, 3.2, 6.0, 0];
const SLING_DROP = 0.36 + 1.05;  // hook and legs of the sling below the boom tip
const ROOF = 1.10;               // where the sling holds the car, above its wheels

class Scene {
  constructor(T) {
    this.stX = new Float32Array(NST); this.stZ = new Float32Array(NST); this.stYaw = new Float32Array(NST); this.stOk = new Uint8Array(NST);
    this.block = { on: false, owner: this, x: 0, z: 0, yaw: 0, halfL: 2.35, halfW: 1.0, s: 0, lat: 0, hs: 0, hl: 0, margin: 1.9 };
    this.fireAt = new T.Vector3(); this.P0 = new T.Vector3(); this.Q0 = new T.Quaternion(); this.Q1 = new T.Quaternion();
    this.P = new T.Vector3(); this.Q = new T.Quaternion();
    this.pos = new T.Vector3();
    this.data = { pos: this.pos, level: 0 };
    this.jobs = new Array(NJOB).fill(null);
    this.vehicles = new Array(5).fill(null); // by VEH_* below
    this.sent = new Uint8Array(5); this.tries = new Uint8Array(5); this.retry = new Float32Array(5);
    this.clear();
  }
  clear() {
    this.on = false; this.level = 0; this.t = 0; this.byPlayer = false; this.carIndex = -1; this.hasCar = false;
    this.s = this.lat = 0; this.side = 1; this.yaw = 0; this.acc = 1; this.gy = 0; this.rest = 0;
    this.upside = false; this.righting = 0; this.righted = false; this.settled = 0;
    this.carFire = false; this.burning = false; this.fireId = 0; this.fireT = 0; this.sprayT = 0;
    this.medT = 0; this.medDone = false; this.cutT = 0; this.okT = 0;
    this.driver = 0; this.driverT = 0; this.driverOut = false; this.driverDone = false;
    this.lift = L_NONE; this.liftT = 0; this.canLift = false; this.loaded = 0; this.offX = this.offZ = 0; this.yaw0 = this.yaw1 = 0;
    this.r0 = this.u0 = this.c0 = this.r1 = this.u1 = this.c1 = 0; this.m0 = this.j0 = this.e0 = 0; this.removed = false; this.posed = false; this.backward = false; this.makeRoom = false;
    this.sentM = 0; this.sprayNow = 0; this.applause = 0;
    this.keepT = 0; this.sweepT = 0; this.standDown = false; this.pack = false; this.packT = 0; this.arrived = false; this.clearSent = false;
    this.jobs.fill(null); this.vehicles.fill(null); this.sent.fill(0); this.tries.fill(0); this.retry.fill(0);
    this.block.on = false;
  }
}
const VEH_PICKUP = 0, VEH_MEDICAL = 1, VEH_TRUCK = 2, VEH_AMBULANCE = 3, VEH_FLATBED = 4;
const VEH_KIND = ["firePickup", "medicalCar", "rescueTruck", "ambulance", "craneFlatbed"];
const VEH_TIME = [2.6, 4.6, 12, 15, 0];          // seconds after the crash when each sets off
const VEH_LEVEL = [2, 2, 3, 3, 2];
/** Stopping places along the road from the wreck, best first. The pickup stands behind it as a shield, the medical car just beyond. */
const VEH_SLOTS = [
  [-11, -12.5, -14, -9.8, -16, -18, -20.5],
  [8.6, 10, 11.5, 13.5, 16, 19, -19, -21, -24, 23],
  [-24, -25.5, -27, -29, -31.5, -34, -37, 19, 22], // far enough back to pull out round the pickup
  [18.5, 20, 22, 24.5, 27, 30, -35, -37, -40, -44], // beyond, so that it can leave first
];
const FLATBED_ALONG = [-0.6, 0.5, -1.6, 1.5, 2.6];
const FLATBED_BESIDE = [3.15, 3.45, 3.8, 4.2, 4.7, 5.2];
const NOSE = [1.5, 0.8, 0, 0, 0];
const CONTROL_AT = [3.5, 4.6, 3.2, 0]; // the crane operator, metres ahead of the middle of the truck: load side twice, then the other

const MAX_SCENES = 2;
const NGLOW = 48, NBLOB = 24;

// ================================================================ the director
export class RescueDirector {
  constructor({ THREE = null, scene = null, ambience = null, layout = null, track = null, effects = null, crowdLife = null, applyWorldAtmosphere = null, seed = 0x5E5C0E } = {}) {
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
    this._m0 = new T.Matrix4(); this._v0 = new T.Vector3(); this._v1 = new T.Vector3(); this._q0 = new T.Quaternion(); this._q1 = new T.Quaternion();
    this._up = new T.Vector3(0, 1, 0);
    this._aside = false; this._ax = this._az = 0;
    this._opts = { seed: 0, scale: 1, group: 0, helmet: true };
    this.night = 0; this.time = 0;
    this.camPos = new T.Vector3(); this.camFwd = new T.Vector3(0, 0, 1); this.camCos = 0.6; this.hasCam = false;
    this.carPos = new T.Vector3(); this.carVel = new T.Vector3(); this.carQuat = new T.Quaternion(); this.carUp = 1;
    this.runOverNow = false;
    this._carHint = -1; this._rivalHint = new Int32Array(8).fill(-1); this._rivals = null; this._fires = null;

    this.vehicles = FLEET.map((k, i) => new Vehicle(this, k, i));
    this.scenes = Array.from({ length: MAX_SCENES }, () => new Scene(T));
    this.queue = Array.from({ length: 3 }, () => ({ on: false, pos: new T.Vector3(), quat: new T.Quaternion(), hasQuat: false, level: 1, fire: false, overturned: false, byPlayer: false, carIndex: -1, hasCar: true, rolling: false, age: 0 }));
    this.crew = Array.from({ length: MAX_CREW }, () => new Crew());
    // a racing car that has stopped in the lane, only while a route round it is laid
    this.carBlock = { on: false, owner: { state: V_IDLE }, x: 0, z: 0, yaw: 0, halfL: 2.9, halfW: 1.1, s: 0, lat: 0, hs: 0, hl: 0, margin: 0.8 };
    this._oldLat = new Float32Array(CELLS); this._oldV = new Float32Array(CELLS);
    this.blocks = [...this.scenes.map((s) => s.block), ...this.vehicles.map((v) => v.block), this.carBlock];

    this._caution = { level: 0, s: 0, lat: 0 };
    this._obstacles = Array.from({ length: 8 }, () => ({ active: false, x: 0, z: 0, yaw: 0, halfL: 0, halfW: 0, mass: 0, moving: false }));
    const em = (kind) => ({ active: false, kind, x: 0, y: 0, z: 0, level: 0, rate: 1 });
    this._emitters = [];
    this._vehEm = this.vehicles.map(() => { const a = [em("siren"), em("diesel")]; this._emitters.push(...a); return a; });
    this._sceneEm = this.scenes.map(() => { const a = [em("fire"), em("extinguisher"), em("crane"), em("beeper"), em("applause_driver"), em("broom")]; this._emitters.push(...a); return a; });
    /** Where the crane or the crew is holding the wreck. For AI cars: pos is the ground point under the car. */
    this.wreckPose = this.scenes.map(() => ({ active: false, carIndex: -1, byPlayer: false, pos: new T.Vector3(), quat: new T.Quaternion(), removed: false, driverOut: false }));
    /** Called when the crew has put out a car fire that is not one of effects.getWorldFires(). */
    this.onCarFireOut = null;
    this._stats = { scenes: 0, queued: 0, vehicles: 0, moving: 0, crew: 0, drawCalls: 0, planMs: 0, dispatched: 0, noRoute: 0, stuck: 0, phase: "" };

    this._buildExtras();
    releaseVehicleBuilders();
    scene?.add(this.root);
  }

  get stats() { return this._stats; }
  get caution() { return this._caution; }
  get obstacles() { return this._obstacles; }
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
    this._stats.planMs = (globalThis.performance?.now?.() ?? 0) - t0;
  }

  // ---------------------------------------------------------------- shadows on the ground and lamp glows
  _buildExtras() {
    const T = this.T;
    this.dayLight = new T.Color(1, 1, 1); // what a white sheet on the ground sends back
    const quad = new T.PlaneGeometry(1, 1);
    const blobGeo = quad.clone().rotateX(-Math.PI / 2);
    this.blobs = new T.InstancedMesh(blobGeo, new T.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      vertexShader: "varying vec2 vP;\nvarying vec3 vTone;\nvoid main() { vP = uv * 2.0 - 1.0; vTone = instanceColor; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4( position, 1.0 ); }",
      // tone.x: how dark; tone.y: 0 vehicle footprint, 1 patch of absorbent powder
      uniforms: { uDay: { value: this.dayLight } },
      fragmentShader: `uniform vec3 uDay;
varying vec2 vP;
varying vec3 vTone;
void main() {
  vec2 q = abs( vP );
  float box = ( 1.0 - smoothstep( 0.62, 1.0, q.x ) ) * ( 1.0 - smoothstep( 0.80, 1.0, q.y ) );
  float r = length( vP ) + 0.16 * sin( atan( vP.y, vP.x ) * 5.0 + vTone.z * 9.0 ) * vTone.y;
  float patchy = ( 1.0 - smoothstep( 0.35, 0.95, r ) );
  float a = mix( box, patchy, vTone.y ) * vTone.x;
  if ( a < 0.01 ) discard;
  gl_FragColor = vec4( mix( vec3( 0.0 ), vec3( 0.42, 0.38, 0.31 ) * uDay, vTone.y ), a );
}`,
    }), NBLOB);
    this.glows = new T.InstancedMesh(quad, new T.ShaderMaterial({
      transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      vertexShader: "varying vec2 vP;\nvarying vec3 vCol;\nvoid main() { vP = uv * 2.0 - 1.0; vCol = instanceColor; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4( position, 1.0 ); }",
      fragmentShader: "varying vec2 vP;\nvarying vec3 vCol;\nvoid main() { float r = 1.0 - min( 1.0, length( vP ) ); float g = r * r * r + 1.8 * pow( r, 9.0 ); gl_FragColor = vec4( vCol * g, 1.0 ); }",
    }), NGLOW);
    for (const m of [this.blobs, this.glows]) {
      m.setColorAt(0, new T.Color(0, 0, 0));
      m.frustumCulled = false; m.visible = false; m.count = 0; m.castShadow = m.receiveShadow = false;
      m.matrixAutoUpdate = false;
      m.userData.skipShadowCast = true; m.userData.hasAtmo = true;
      m.instanceMatrix.setUsage(T.DynamicDrawUsage); m.instanceColor.setUsage(T.DynamicDrawUsage);
      this.root.add(m);
    }
    this.blobs.name = "Rescue contact shadows"; this.blobs.renderOrder = 1;
    this.glows.name = "Rescue lamp glows"; this.glows.renderOrder = 6;
    this._powder = Array.from({ length: 5 }, () => ({ on: false, x: 0, y: 0, z: 0, r: 0, a: 0, k: 0 }));
  }

  /** Make every mesh drawable for shader warm-up, then put things back. */
  setPrewarm(on, pos = null) {
    const x = pos && Number.isFinite(pos.x) ? pos.x : 0, y = pos && Number.isFinite(pos.y) ? pos.y : 0, z = pos && Number.isFinite(pos.z) ? pos.z : 0;
    this._warm = !!on;
    for (const v of this.vehicles) {
      if (on) for (const b of v.bones) b.matrixWorld.makeScale(0.02, 0.02, 0.02).setPosition(x, y, z);
      v.mesh.frustumCulled = !on;
      v.mesh.visible = on || v.state !== V_IDLE;
      if (!on && v.state !== V_IDLE) v._skin();
    }
    for (const m of [this.blobs, this.glows]) {
      if (on) { m.setMatrixAt(0, this._m0.makeScale(0.02, 0.02, 0.02).setPosition(x, y, z)); m.instanceMatrix.needsUpdate = true; m.count = 1; }
      else m.count = 0;
      m.visible = !!on;
    }
  }

  // ---------------------------------------------------------------- news from the race
  notify(type, data = null) {
    switch (type) {
      case "wreck": this._onWreck(data); break;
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
      this._aim(s, d.pos, d.quat || null, d.yaw);
      this._openPose(k, s);
      return;
    }
    const index = Number.isFinite(d.carIndex) ? d.carIndex : -1;
    let slot = null; // the same car may be waiting already
    for (const q of this.queue) if (q.on && q.hasCar && d.hasCar !== false && q.byPlayer === player && q.carIndex === index) slot = q;
    for (const q of this.queue) if (slot ? q === slot : !q.on) {
      q.on = true; q.age = 0; q.rolling = false;
      q.pos.copy(d.pos); q.level = level; q.fire = !!d.fire; q.overturned = !!d.overturned; q.byPlayer = player;
      q.carIndex = index; q.hasCar = d.hasCar !== false;
      q.hasQuat = !!d.quat || Number.isFinite(d.yaw);
      if (d.quat) q.quat.copy(d.quat); else if (Number.isFinite(d.yaw)) q.quat.setFromAxisAngle(this._up, d.yaw);
      break;
    }
    this._startQueued();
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
      q.on = true; q.age = 0; q.rolling = false; q.pos.copy(d.pos); q.level = 2; q.fire = false; q.overturned = false; q.byPlayer = false; q.carIndex = -1; q.hasCar = false; q.hasQuat = false;
      break;
    }
    this._startQueued();
  }

  /** The player comes first; anything else within 60 m of a scene that is already running waits for its crew. */
  _startQueued() {
    for (let pass = 0; pass < 2; pass++) for (const q of this.queue) {
      if (!q.on || (pass === 0 && !q.byPlayer)) continue;
      if (q.rolling) { // pushed on from its first crew: help goes to where it comes to rest
        if (this.carSpeed > 1) continue;
        q.rolling = false; q.pos.copy(this.carPos); q.quat.copy(this.carQuat); q.overturned = this.carUp < 0.35;
      }
      let free = null, near = false;
      for (const s of this.scenes) {
        if (!s.on) { free = free || s; continue; }
        const dx = s.pos.x - q.pos.x, dz = s.pos.z - q.pos.z;
        if (dx * dx + dz * dz < 60 * 60 && !(q.byPlayer && !s.hasCar)) near = true;
      }
      if (!free || near) continue;
      q.on = false;
      this._startScene(free, q);
    }
  }

  _startScene(sc, q) {
    sc.clear();
    sc.on = true; sc.level = q.level; sc.byPlayer = q.byPlayer; sc.carIndex = q.carIndex; sc.hasCar = q.hasCar;
    sc.carFire = q.fire; sc.upside = q.overturned && q.hasCar;
    this._aim(sc, q.pos, q.hasQuat ? q.quat : null, NaN);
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
    sc.P0.copy(sc.pos);
    if (quat) sc.Q0.copy(quat); else sc.Q0.setFromAxisAngle(this._up, sc.yaw);
    sc.Q1.setFromAxisAngle(this._up, sc.yaw);
    sc.rest = clamp(pos.y - sc.gy, 0, 0.6);
    const b = sc.block;
    b.on = sc.hasCar; b.x = pos.x; b.z = pos.z; b.yaw = sc.yaw;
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
    this._stations(sc);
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
  syncBlock(v) { const b = v.block; b.x = v.x; b.z = v.z; b.yaw = v.yaw; this._span(b); }

  _stations(sc) {
    const cy = Math.cos(sc.yaw), sy = Math.sin(sc.yaw), P = this.plan;
    for (let k = 0; k < SPOTS.length; k++) {
      const a = SPOTS[k][0] * sc.acc, z = SPOTS[k][1];
      this._spot(sc, k, sc.pos.x + cy * a + sy * z, sc.pos.z - sy * a + cy * z, sc.pos.x + (k <= S_DOOR_B ? sy * z : 0), sc.pos.z + (k <= S_DOOR_B ? cy * z : 0));
    }
    // yellow flag well before the scene, on the verge, facing the traffic
    const g = sc.side > 0 ? 1 : 0;
    sc.stOk[S_FLAG] = 0;
    for (let d = 38; d >= 18 && !sc.stOk[S_FLAG]; d -= 4) for (let k = 0; k < 3; k++) {
      // out of the way of our own vehicles: behind their lane, before it, or across the road
      const s = sc.s - d, lane = P.read(P.lanes[g][LANE_TRUCK], s), hw = P.read(P.half, s), far = LANE_W[LANE_TRUCK] / 2;
      const lat = k === 0 ? lane + far + 0.7 : k === 1 ? hw + 0.3 : -(hw + 0.7);
      if (k === 0 ? lat > P.read(P.room[g], s) - 0.35 : k === 1 ? lane - far < hw + 0.85 : P.read(P.room[1 - g], s) < hw + 1.1) continue;
      P.at(s, sc.side * lat);
      if (P.hit(P.x, P.z, 0.4)) continue;
      const w = Math.sign(lat) * sc.side;
      sc.stX[S_FLAG] = P.x; sc.stZ[S_FLAG] = P.z; sc.stOk[S_FLAG] = 1;
      sc.stYaw[S_FLAG] = Math.atan2(-P.fx * 10 - P.sx * w * 3, -P.fz * 10 - P.sz * w * 3);
      break;
    }
    // where the driver stops and waves, facing the road
    const s = sc.s + 4.6, lane = P.read(P.lanes[g][LANE_CAR], s);
    P.at(s, sc.side * lane);
    const x = P.x, z = P.z, sx = P.sx * sc.side, sz = P.sz * sc.side, fx = P.fx, fz = P.fz;
    this._spot(sc, S_WAVE, x, z, x - sx * 9 - fx * 2, z - sz * 9 - fz * 2);
    this._spot(sc, S_WAVE_L, x + fx * 0.95 + sx * 0.25, z + fz * 0.95 + sz * 0.25, x - sx * 2, z - sz * 2);
    this._spot(sc, S_WAVE_R, x - fx * 0.95 + sx * 0.25, z - fz * 0.95 + sz * 0.25, x - sx * 2, z - sz * 2);
  }

  /** Set a station; slide it toward the car's free side if something solid is in the way. */
  _spot(sc, k, x, z, lookX, lookZ) {
    const P = this.plan;
    P.at(sc.s, 0);
    const tx = -P.sx * sc.side, tz = -P.sz * sc.side;
    sc.stOk[k] = 0;
    for (let q = 0; q < 10; q++) {
      const e = q < 5 ? q * 0.6 : (4 - q) * 0.6; // toward the road first, then away from it
      const px = x + tx * e, pz = z + tz * e;
      if (P.hit(px, pz, 0.32) || this._onVehicle(px, pz, 0.30)) continue;
      sc.stX[k] = px; sc.stZ[k] = pz; sc.stYaw[k] = Math.atan2(lookX - px, lookZ - pz); sc.stOk[k] = 1;
      return;
    }
  }

  /** Is (x, z) within m of a wreck, a parked vehicle or the place one is heading for? */
  _onVehicle(x, z, m) {
    for (const b of this.blocks) {
      if (!b.on) continue;
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
      if (Math.abs(dx * c - dz * s) < b.halfW + m && Math.abs(dx * s + dz * c) < b.halfL + m) return true;
    }
    return false;
  }

  /** A vehicle is about to take up some of the room: whoever stands there finds another place. */
  _restation(sc) {
    this._stations(sc);
    for (const c of this.crew) {
      const k = c.station;
      if (c.scene !== sc || c.phase !== C_WORK || k < 0 || k === S_HOME || k === S_CONTROL || (k >= S_FIRE && k < S_FIRE + 4)) continue;
      if (!sc.stOk[k] || (sc.stX[k] - c.x) ** 2 + (sc.stZ[k] - c.z) ** 2 > 0.1) { c.station = -1; c.think = 0; }
    }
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
    let ok = false;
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
        ok = true; break;
      }
      if (ok) break;
    }
    if (!ok) { this._stats.noRoute++; return false; }
    v.place(sA);
    v.scene = sc; v.slot = slot; v.fade = fade ? 1 : 0;
    v.start(V_IN);
    sc.vehicles[slot] = v;
    this._restation(sc);
    this._stats.dispatched++;
    return true;
  }

  /** Beside the car, on whichever side has room, so that the crane can reach it. */
  _routeFlatbed(sc, v, sA) {
    const P = this.plan, side = sc.side, S = v.spec, inner = side * sc.lat;
    for (const e of FLATBED_BESIDE) for (const off of FLATBED_ALONG) {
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
      if (r > 2.2 && r < 6.8) return true;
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
    return true;
  }

  /** Metres of free path in front of a moving vehicle: cars, other vehicles and people on foot. */
  roomAhead(v) {
    const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw), hl = v.spec.L / 2, hw = v.spec.W / 2;
    let room = 1e3;
    if (v.roundT > 0) v.roundT -= this._dt;
    if (this.hasCar) {
      room = this._carRoom(v, this.carPos, -1);
      if (room < 45 && this.carSpeed < 0.8 && v.roundT <= 0) {
        const q = this.carQuat, yaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
        if (this._goRound(v, this.carPos.x, this.carPos.z, yaw)) room = 1e3;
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
    for (const c of this.crew) {
      if (c.phase < C_OUT || c.phase > C_BACK) continue;
      let r = inFront(v, sy, cy, c.px, c.pz, hw + 0.38, hl + 1.2);
      const ahead = this.plan.gap(v.s, c.s);
      if (r > 8 && ahead > hl + 4 && ahead < 48) r = Math.abs(v.side * c.lat - v.latAt(v.s + ahead)) < hw + 0.38 ? ahead - hl - 1.6 : 1e3; // round the bend
      if (r < 5 && v.v < 3 && c.phase === C_WORK && c.there && c.job !== J_DRIVER) { // let us through, please
        const l = (c.px - v.x) * cy - (c.pz - v.z) * sy, a = (l < 0 ? -1 : 1) * (hw + 1.25) - l;
        if (this.plan.hit(c.px + cy * a, c.pz - sy * a, 0.3)) continue;
        this._act(c, "IDLE");
        this._walk(c, c.px + cy * a, c.pz - sy * a, 2.2);
        c.station = -1; c.wait = 3.5;
      }
      room = Math.min(room, r);
    }
    // About to pull out onto the tarmac: let the cars through first
    const P = this.plan, s1 = v.s + 9 + v.v * 1.1;
    if (s1 < v.sB && v.offRoad && v.latAt(s1) - hw < P.read(P.half, s1) - 0.4 && this.nextCar(v.s + v.spec.axF) < 4.2) room = Math.min(room, 5);
    // Nobody waits for ever: after a while creep on
    v.waited = room < 1.5 && v.v < 0.7 ? v.waited + this._dt : v.waited > 12 && room < 6 ? v.waited : 0;
    return v.waited > 12 ? Math.min(cars, Math.max(room, 1.0)) : room;
  }

  /** Lay the rest of a route round a car that stands in the way; false (and nothing changed) if there is no room. */
  _goRound(v, x, z, yaw) {
    const b = this.carBlock, du = this.plan.du, k = clamp(Math.floor((v.s - v.sA) / du), 0, v.n - 5);
    const sA = v.sA, sB = v.sB, n = v.n, x1 = v.endX, z1 = v.endZ, yaw1 = v.endYaw;
    v.roundT = 1.5;
    if (v.n < 6) return false;
    this._oldLat.set(v.lat); this._oldV.set(v.vlim);
    b.x = x; b.z = z; b.yaw = yaw; b.on = true; this._span(b);
    const ok = v.layRoute(sA + k * du, sB, v.side, v.lat[k], v.latEnd, v.nose, v.vEnd, v.near)
      && v.tryRoute(v.sA, Math.max(20, this.plan.gap(v.s, b.s) + 25));
    b.on = false;
    v.endX = x1; v.endZ = z1; v.endYaw = yaw1;
    if (ok) return true;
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
    for (const v of this.vehicles) {
      if (v.state === V_IDLE || v.state === V_PARKED || (v.v < 0.4 && !waiting)) continue;
      const hw = v.spec.W / 2, hl = v.spec.L / 2, d = P.gap(v.s, c.s);
      if (d < -hl - 0.4 || d > v.sB - v.s + hl + 0.8 || d > hl + 2.5 + Math.max(v.v * 1.8, waiting ? 5 : 0)) continue; // gone by, stopping short of here, or far off
      const mid = v.latAt(v.s + d), l = v.side * c.lat - mid, a = Math.abs(l);
      if (a > hw + 1.6) continue;
      if (waiting) return true;
      if (a >= hw + 0.3) { if (l * v.side * c.vl < -0.02) return true; continue; }
      if (d < hl) continue;
      for (let k = 0; k < 2; k++) {
        const w = (l < 0 ? -1 : 1) * (k ? -1 : 1);
        P.at(c.s, v.side * (mid + w * (hw + 0.95)));
        if (P.hit(P.x, P.z, 0.3)) continue;
        this._aside = true; this._ax = P.x; this._az = P.z;
        return true;
      }
    }
    return false;
  }

  /** The same for a racing car, measured along the road. A wreck being looked after is part of the route already. */
  _carRoom(v, p, hint) {
    const dx = p.x - v.x, dz = p.z - v.z;
    if (dx * dx + dz * dz > 60 * 60) return 1e3;
    for (const s of this.scenes) if (s.on && s.hasCar && (s.pos.x - p.x) ** 2 + (s.pos.z - p.z) ** 2 < 6) return 1e3;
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
    if (!this.active) this._startQueued();
    if (!this.active) { this._idle(); return; }
    this.time += dt;
    LAMP_TIME.value = this.time % (BEACON_CYCLE * 1000);
    let moving = 0, count = 0;
    for (const sc of this.scenes) if (sc.on) this._stepScene(sc, dt);
    for (const v of this.vehicles) {
      if (v.state === V_IDLE) continue;
      v.update(dt);
      this._leaveMap(v, dt);
      if (v.state === V_IDLE) continue;
      count++; if (v.state !== V_PARKED) moving++;
    }
    for (const sc of this.scenes) if (sc.on) this._stepLift(sc, dt);
    let people = 0;
    for (const c of this.crew) if (c.phase !== C_FREE) { this._stepCrew(c, dt); people++; }
    for (const sc of this.scenes) if (sc.on) this._finish(sc);
    this._startQueued();
    this._report(dt);
    const st = this._stats;
    st.vehicles = count; st.moving = moving; st.crew = people;
    if (!this.active) this._idle();
  }

  _read(ctx) {
    this.night = clamp(WORLD_ATMO.uNightDarken.value, 0, 1);
    this.hasCam = !!(ctx.camPos && ctx.camFwd);
    if (this.hasCam) {
      this.camPos.copy(ctx.camPos); this.camFwd.copy(ctx.camFwd).normalize();
      const v = Math.tan((ctx.camFovDeg || 60) * Math.PI / 360), a = ctx.camAspect || 16 / 9;
      this.camHalf = Math.atan(v * Math.sqrt(1 + a * a)); // to the corner of the picture
    }
    this.hasCar = !!ctx.carPos;
    if (ctx.carPos) this.carPos.copy(ctx.carPos);
    if (ctx.carVel) this.carVel.copy(ctx.carVel); else this.carVel.set(0, 0, 0);
    if (ctx.carQuat) this.carQuat.copy(ctx.carQuat);
    this.carSpeed = Math.sqrt(this.carVel.x ** 2 + this.carVel.z ** 2);
    this.carUp = Number.isFinite(ctx.carUpY) ? ctx.carUpY : 1;
    if (ctx.runOver !== undefined) this.runOverNow = !!ctx.runOver;
    this._rivals = Array.isArray(ctx.rivals) ? ctx.rivals : null;
    this._fires = ctx.fires || null;
    if (ctx.dayLight) this.dayLight.copy(ctx.dayLight);
    this.cam = ctx;
  }

  _idle() {
    if (!this._quiet) {
      this._quiet = true;
      this.blobs.visible = this.glows.visible = false;
      for (const o of this._obstacles) o.active = false;
      for (const e of this._emitters) e.active = false;
      this._caution.level = 0;
      const st = this._stats; st.scenes = st.vehicles = st.moving = st.crew = st.drawCalls = 0; st.phase = "";
    }
  }

  // ---------------------------------------------------------------- one scene
  _stepScene(sc, dt) {
    sc.t += dt;
    const P = this.plan;
    // The player drives on, or a hit has moved the wreck
    if (sc.byPlayer && sc.hasCar && !sc.pack && this.hasCar && !sc.posed) {
      const dx = this.carPos.x - sc.pos.x, dz = this.carPos.z - sc.pos.z, d2 = dx * dx + dz * dz;
      if (d2 > 25) { // too far for this crew, but it may still be a wreck; "carMoved" takes the call back if it drives on
        for (const q of this.queue) if (!q.on) {
          q.on = q.rolling = q.hasQuat = q.byPlayer = q.hasCar = true; q.age = 0;
          q.pos.copy(this.carPos); q.quat.copy(this.carQuat); q.level = sc.level;
          q.fire = sc.carFire; q.overturned = this.carUp < 0.35; q.carIndex = -1;
          break;
        }
        this._leaveIt(sc);
      }
      else if (d2 > 0.5 && this.carSpeed < 0.6) this._aim(sc, this.carPos, this.carQuat, NaN);
      if (sc.upside && this.carUp > 0.75 && sc.t > 1) { sc.upside = false; sc.righted = true; }
    }
    this._fireState(sc, dt);
    const over = !sc.byPlayer || this.runOverNow;

    // marshals first, then the vehicles, one planned per frame
    if (sc.t > 1.3 && !sc.pack) { this._marshal(sc, J_M1); if (sc.t > 1.7) this._marshal(sc, J_M2); }
    if (!this._planned && !sc.pack) for (let k = 0; k < 5; k++) {
      if (sc.sent[k] || sc.level < VEH_LEVEL[k]) continue;
      if (k === VEH_FLATBED ? !(sc.medDone && over && sc.hasCar && sc.driver > 0) : sc.t < VEH_TIME[k] || (k === VEH_MEDICAL && !sc.hasCar)) continue;
      sc.retry[k] -= dt;
      if (sc.retry[k] > 0) continue;
      this._planned = true;
      if (this._send(sc, k)) { sc.sent[k] = 1; if (k === VEH_FLATBED) sc.canLift = true; }
      else {
        sc.retry[k] = 1.5;
        if (++sc.tries[k] > (k === VEH_FLATBED ? 40 : 11)) sc.sent[k] = 2;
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
        if (v.spec.crane) this._controlSpot(sc, v);
        const list = CREW_OF[v.kind];
        for (let i = 0; i < list.length; i++) this._board(sc, v, list[i], i);
      }
    }

    // medics at the cockpit, cutter if it is bad
    const medV = sc.vehicles[VEH_MEDICAL], there = this._at(sc, J_D1) || this._at(sc, J_D2) || this._at(sc, J_A1);
    const byHand = !this.cast && medV && medV.state === V_PARKED;
    if (sc.hasCar && !sc.burning && !sc.upside && !sc.medDone && !sc.pack) {
      if (there || byHand) sc.medT += dt;
      if (this._at(sc, J_T3)) sc.cutT += dt;
      const bad = sc.level >= 3 && sc.sent[VEH_TRUCK] === 1 && sc.t < 75;
      if ((sc.medT > (sc.level >= 3 ? 12 : 6.5) && (!bad || sc.cutT > 9 || !this.cast)) || sc.t > 110) sc.medDone = true;
      else if (sc.level < 2 || (sc.t > 45 && !medV)) sc.medDone = true;
    }
    if (sc.medDone) sc.okT += dt;
    if (sc.medDone && over && sc.driver === 0 && sc.level >= 2 && sc.hasCar && !sc.pack) this._driver(sc);
    if (sc.driver > 0 && !sc.driverDone) this._stepDriver(sc, dt);

    if (sc.upside) this._stepRighting(sc, dt);
    else if (sc.righting > 0 && sc.settled < 1.2) sc.settled += dt;

    // broom time: after the lift, or as soon as the driver is out and there is nothing to lift
    const wait = !sc.sent[VEH_FLATBED] && over && sc.hasCar && sc.level >= 2 && !sc.standDown; // the flatbed is still looking for a place
    const lifted = sc.lift === L_DONE || !(sc.canLift || wait);
    if (!sc.burning && !sc.upside && ((sc.level < 2 && sc.t > 6) || (sc.medDone && (sc.driverDone || !over) && lifted) || (!sc.hasCar && sc.t > 20))) sc.sweepT += dt;

    // everybody home
    if (!sc.pack) {
      const calm = !sc.burning && !sc.upside;
      if (sc.standDown ? sc.packT > 2.6 : calm && (sc.level < 2 ? sc.sweepT > 9 : sc.sweepT > 12 && lifted && (over ? sc.driverDone || !sc.hasCar : sc.okT > 40))) sc.pack = true;
      if (sc.t > 260) sc.pack = true;
      sc.packT += sc.standDown ? dt : 0;
    } else if (sc.loaded) sc.keepT += dt;
    for (let k = 0; k < 5; k++) {
      const v = sc.vehicles[k];
      if (!v) continue;
      if (v.state === V_IDLE || v.scene !== sc) { sc.vehicles[k] = null; continue; }
      if (v.state === V_IN && sc.pack) { // not needed any more: carry on past
        const lat = v.latAt(v.s), v0 = v.v;
        if (v.layRoute(v.s, v.s + Math.min(520, P.len * 0.6), v.side, lat, NaN, 0, 14, sc.s)) { v.v = v0; v.state = V_OUT; v.gone = 0; v.t = 0; }
        continue;
      }
      if (v.state !== V_PARKED || v.stopT < 3) continue;
      if (sc.loaded && sc.byPlayer && sc.keepT < 5) continue; // the convoy waits a moment with the car on board, then goes
      const done = sc.pack || (k === VEH_PICKUP && sc.makeRoom) || (k === VEH_MEDICAL && sc.driverDone) || (k === VEH_FLATBED && sc.lift === L_DONE && !sc.byPlayer) || ((k === VEH_TRUCK || k === VEH_AMBULANCE) && sc.driverDone);
      if (!done || (k === VEH_FLATBED && (sc.lift !== L_NONE && sc.lift !== L_DONE))) continue;
      if (this._crewLeft(v) || v.doors[0] + v.doors[1] + v.doors[2] + v.doors[3] > 0.02) continue;
      v.wait -= dt;
      if (v.wait > 0 || this._planned || this._pullingOut(sc, v) || this.nextCar(v.s) < 3) continue;
      this._planned = true;
      if (!this._depart(v)) v.wait = 1.2;
    }
    this._planned = false;
  }

  _leaveIt(sc) {
    this._letCarGo(sc);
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
    sc.clear();
  }

  /** Gone round the bend, or so far off that it can fade. */
  _leaveMap(v, dt) {
    if (v.fade > 0 && v.state !== V_OUT) v.fade = Math.max(0, v.fade - dt / 0.5);
    if (v.state !== V_OUT || v.gone < 70) return;
    const end = v.sB - v.s < 6;
    v.look -= dt;
    if (v.look <= 0 && !v.fading) { v.look = 0.25; if (this.unseen(v.x, v.z, v.spec.L / 2 + 1) || end || v.gone > 430) v.fading = true; }
    if (!v.fading) return;
    v.fade += dt / 0.45;
    if (v.fade < 1) return;
    const sc = v.scene;
    v.fading = false;
    v.clear();
    if (sc) {
      if (sc.loaded && sc.vehicles[VEH_FLATBED] === v) { const w = this.wreckPose[this.scenes.indexOf(sc)]; w.removed = true; sc.loaded = 0; sc.removed = true; }
      for (let k = 0; k < 5; k++) if (sc.vehicles[k] === v) sc.vehicles[k] = null;
    }
  }

  // ---------------------------------------------------------------- fire
  _fireState(sc, dt) {
    let best = null, bd = 16 * 16;
    if (this._fires) for (let k = 0; k < this._fires.length; k++) {
      const f = this._fires[k];
      if (!f || !f.active || f.smoldering) continue;
      const dx = f.pos.x - sc.pos.x, dz = f.pos.z - sc.pos.z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = f; }
    }
    const was = sc.burning;
    if (best) {
      const far = Math.abs(best.pos.x - sc.fireAt.x) + Math.abs(best.pos.z - sc.fireAt.z) > 0.8;
      sc.burning = true; sc.fireId = best.id; sc.fireAt.copy(best.pos);
      if (!was || far) this._fireStations(sc);
    } else if (sc.carFire) {
      sc.burning = true; sc.fireId = 0;
      sc.fireAt.set(sc.pos.x - Math.sin(sc.yaw) * 1.1, sc.gy + 0.5, sc.pos.z - Math.cos(sc.yaw) * 1.1);
      if (!was) this._fireStations(sc);
      const gone = sc.byPlayer && sc.t > 2 && this.effects?.isEngineFireActive?.() === false; // burnt out by itself
      if (gone || sc.sprayT > 14 || sc.t > 60) {
        if (sc.byPlayer) this.effects?.suppressEngineFire?.(1);
        sc.carFire = false; sc.burning = false; this.onCarFireOut?.(sc.byPlayer ? -1 : sc.carIndex);
      }
    } else sc.burning = false;
    if (sc.burning) sc.fireT += dt;
  }

  /** Four places round the flames, upwind of nothing in particular but never against a wall and never with a wall between. */
  _fireStations(sc) {
    const P = this.plan, f = sc.fireAt;
    P.at(sc.s, 0);
    // Start from the road side and fan out
    const base = Math.atan2(-P.sx * sc.side, -P.sz * sc.side);
    let n = 0;
    for (let k = S_FIRE; k < S_FIRE + 4; k++) sc.stOk[k] = 0;
    for (let ring = 2.7; ring < 4.6 && n < 4; ring += 0.8) for (let k = 0; k < 9 && n < 4; k++) {
      const a = base + (k & 1 ? 1 : -1) * Math.ceil(k / 2) * 0.62, x = f.x + Math.sin(a) * ring, z = f.z + Math.cos(a) * ring;
      if (P.hit(x, z, 0.35)) continue;
      const b = sc.block, c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
      if (b.on && Math.abs(dx * c - dz * s) < b.halfW + 0.35 && Math.abs(dx * s + dz * c) < b.halfL + 0.35) continue;
      let close = false;
      for (let q = 0; q < n; q++) if (Math.hypot(sc.stX[S_FIRE + q] - x, sc.stZ[S_FIRE + q] - z) < 1.3) close = true;
      if (close) continue;
      const q = S_FIRE + n++;
      sc.stX[q] = x; sc.stZ[q] = z; sc.stYaw[q] = Math.atan2(f.x - x, f.z - z); sc.stOk[q] = 1;
    }
    for (const c of this.crew) if (c.scene === sc && c.station >= S_FIRE && c.station < S_FIRE + 4) c.station = -1;
  }

  // ---------------------------------------------------------------- people
  _rand() { this._rng = (Math.imul(this._rng, 1664525) + 1013904223) >>> 0; return this._rng / 4294967296; }
  _group(sc) { return 1 + this.scenes.indexOf(sc); }

  _claim(sc, job, x, z, yaw) {
    if (!this.cast || sc.jobs[job]) return sc.jobs[job];
    let c = null;
    for (const q of this.crew) if (q.phase === C_FREE) { c = q; break; }
    if (!c) return null;
    const o = this._opts;
    o.seed = (this.seed0 ^ Math.imul(job + 1 + sc.t * 1000 | 0, 0x9E3779B1)) >>> 0; o.group = this._group(sc);
    const h = this.cast.castClaim(JOB_ROLE[job], x, this.ground(x, z), z, yaw, o);
    if (!(h >= 0)) return null;
    c.clear();
    c.h = h; c.job = job; c.scene = sc; c.px = c.homeX = x; c.pz = c.homeZ = z; c.yaw = yaw; c.k = job;
    sc.jobs[job] = c;
    if (WATCH[job]) this.cast.castWatch?.(h, WATCH[job]);
    return c;
  }

  _free(c, now = true) {
    if (c.h >= 0) this.cast?.castRelease?.(c.h, now);
    if (c.scene && c.scene.jobs[c.job] === c) c.scene.jobs[c.job] = null;
    if (c.veh) c.veh.doorT[c.door] = 0;
    c.clear();
  }

  /** A marshal sets off from a post nearby, or from a spot along the verge that is out of the picture. */
  _marshal(sc, job) {
    if (sc.jobs[job] || sc.sentM & (1 << job)) return;
    const P = this.plan, g = sc.side > 0 ? 1 : 0, lane = P.lanes[g][LANE_CAR];
    this._best = Infinity;
    for (const m of this.posts) if (m.lat * sc.side > 0 && Math.abs(P.gap(sc.s, m.s)) < 90) { P.at(m.s, 0); this._offer(sc, m.x - P.fx * (1.2 + job * 0.9), m.z - P.fz * (1.2 + job * 0.9), -25); }
    for (let d = 22; d <= 80; d += 6) for (let w = -1; w <= 1; w += 2) {
      const s = sc.s + w * (d + job * 2.5);
      P.at(s, sc.side * Math.max(P.read(lane, s), P.read(P.half, s) + 0.8));
      this._offer(sc, P.x, P.z, w > 0 ? 6 : 0);
    }
    const bx = this._bx, bz = this._bz;
    if (this._best === Infinity) return;
    const c = this._claim(sc, job, bx, bz, Math.atan2(sc.pos.x - bx, sc.pos.z - bz));
    sc.sentM = sc.sentM | 1 << job;
    if (!c) return;
    c.phase = C_WORK; c.wait = job * 0.5;
    this._prop(c, "EXTINGUISHER");
  }

  /** Weigh one starting place for a marshal: near is good, in the picture is bad, in front of the lens is worst. */
  _offer(sc, x, z, cost) {
    const d = Math.hypot(x - sc.pos.x, z - sc.pos.z);
    if (d < 14 || d > 95 || this.plan.hit(x, z, 0.35)) return;
    for (const c of this.crew) if (c.phase !== C_FREE && Math.hypot(c.px - x, c.pz - z) < 1.2) return;
    const seen = !this.unseen(x, z, 1, 0.9), cd = this.hasCam ? Math.hypot(x - this.camPos.x, z - this.camPos.z) : 99;
    const v = d + cost + (seen ? 200 + Math.max(0, 80 - cd) * 3 : 0);
    if (v < this._best) { this._best = v; this._bx = x; this._bz = z; }
  }

  /** The crane operator stands beside the cab, clear of the load, where he sees car and deck. */
  _controlSpot(sc, v) {
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), dx = sc.pos.x - v.x, dz = sc.pos.z - v.z, w = dx * cy - dz * sy >= 0 ? 1 : -1;
    for (let k = 0; k < 4; k++) {
      const a = k < 2 ? w : -w, b = CONTROL_AT[k];
      const x = v.x + cy * a * (v.spec.W / 2 + 0.75) + sy * b, z = v.z - sy * a * (v.spec.W / 2 + 0.75) + cy * b;
      if (this.plan.hit(x, z, 0.35)) continue;
      sc.stX[S_CONTROL] = x; sc.stZ[S_CONTROL] = z; sc.stYaw[S_CONTROL] = Math.atan2(sc.pos.x - x, sc.pos.z - z); sc.stOk[S_CONTROL] = 1;
      return;
    }
  }

  /** Somebody in a vehicle that has just stopped: sitting inside until the door is open. */
  _board(sc, v, job, i) {
    const S = v.spec, van = S.L > 5.9, outer = v.side > 0 ? 0 : 1;
    let side = i === 1 && van ? 1 - outer : outer;
    if (!this._doorFree(v, side)) side = 1 - side;
    if (!this._doorFree(v, side)) side = i & 1;
    const door = !van && i > 0 ? side + 2 : side;
    const p = this._doorPos(v, door, 0.42);
    const c = this._claim(sc, job, p.x, p.z, v.yaw + (side ? -1 : 1) * 1.2);
    if (!c) return;
    c.veh = v; c.door = door; c.phase = C_SEAT; c.wait = 0.15 + i * (van && i > 1 ? 1.5 : 0.45);
    this.cast.castAct(c.h, "SIT");
  }
  _doorPos(v, door, out) {
    const p = v.pivots[5 + door], x = (door & 1 ? -1 : 1) * out, z = p[2] - 0.55;
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw);
    return this._v1.set(v.x + cy * x + sy * z, v.y, v.z - sy * x + cy * z);
  }
  _doorFree(v, side) {
    const p = this._doorPos(v, side, v.spec.W / 2 + 0.62);
    return !this.plan.hit(p.x, p.z, 0.36);
  }
  _crewLeft(v) { for (const c of this.crew) if (c.phase !== C_FREE && c.veh === v) return true; return false; }
  _at(sc, job) { const c = sc.jobs[job]; return !!c && c.phase === C_WORK && c.there; }

  _prop(c, name) {
    if (c.prop === name) return;
    c.prop = name;
    this.cast.castProp?.(c.h, name || null);
  }
  _act(c, name) {
    if (c.act === name) return;
    c.act = name;
    this.cast.castAct(c.h, name);
  }

  /** Straight there if nothing stands in the way, otherwise round the corners of whatever does. */
  _walk(c, x, z, speed) {
    const K = this.cast, P = this.plan;
    c.x = x; c.z = z; c.there = false; c.t = 0; c.speed = speed;
    K.castStop?.(c.h);
    let cx = c.px, cz = c.pz, legs = 0;
    // A long way: keep to the verge instead of cutting across the road or through the barrier
    if ((x - cx) ** 2 + (z - cz) ** 2 > 18 * 18 || !P.walkable(cx, cz, x, z)) {
      const hint = -1, h0 = P.locate(cx, cz, hint), s0 = P.s, l0 = P.lat; P.locate(x, z, h0);
      const s1 = P.s, d = P.gap(s0, s1), g = l0 >= 0 ? 1 : 0, sg = g ? 1 : -1, n = Math.min(4, Math.floor(Math.abs(d) / 9));
      if (l0 * P.lat > 0 || n > 1) for (let k = 1; k <= n; k++) {
        const s = s0 + d * k / (n + 1), room = P.read(P.room[g], s), edge = P.read(P.half, s);
        const past = P.read(P.lanes[g][LANE_TRUCK], s) + LANE_W[LANE_TRUCK] / 2 + 0.6; // beyond the vehicles' lane if there is room
        P.at(s, sg * (past < room - 0.5 ? past : clamp(edge + 1.6, edge - 1, Math.max(edge - 1, room - 0.6))));
        const qx = P.x, qz = P.z;
        if (legs < 5 && !P.hit(qx, qz, 0.25)) { K.castWalk(c.h, qx, qz, speed); cx = qx; cz = qz; legs++; }
      }
    }
    for (let k = 0; k < 3 && legs < 7; k++) {
      let hit = null, at = 2;
      for (const b of this.blocks) {
        if (!b.on || b.owner.state === V_IN) continue;
        const t = segmentBox(cx, cz, x, z, b, 0.24);
        if (t < at && t < 0.985) { at = t; hit = b; }
      }
      if (!hit) break;
      const cy = Math.cos(hit.yaw), sy = Math.sin(hit.yaw);
      let bx = 0, bz = 0, best = Infinity;
      for (let q = 0; q < 4; q++) {
        const a = (q & 1 ? 1 : -1) * (hit.halfW + 0.5), b = (q & 2 ? 1 : -1) * (hit.halfL + 0.5);
        const qx = hit.x + cy * a + sy * b, qz = hit.z - sy * a + cy * b;
        if (P.hit(qx, qz, 0.2) || segmentBox(cx, cz, qx, qz, hit, 0.2) < 0.97) continue;
        const d = Math.hypot(qx - cx, qz - cz) + Math.hypot(x - qx, z - qz) + (segmentBox(qx, qz, x, z, hit, 0.2) < 0.97 ? 6 : 0);
        if (d > 0.3 && d < best && Math.hypot(qx - cx, qz - cz) > 0.2) { best = d; bx = qx; bz = qz; }
      }
      if (best === Infinity) break;
      K.castWalk(c.h, bx, bz, speed); cx = bx; cz = bz; legs++;
    }
    K.castWalk(c.h, x, z, speed);
  }

  _stepCrew(c, dt) {
    const K = this.cast, sc = c.scene, p = this._v0;
    if (!K.castPos(c.h, p)) { this._lost(c); return; } // taken back by crowd-life
    c.px = p.x; c.pz = p.z; c.py = p.y;
    const known = c.hint >= 0, lat0 = c.lat;
    c.hint = this.plan.locate(c.px, c.pz, c.hint); c.s = this.plan.s; c.lat = this.plan.lat;
    c.vl = known ? (c.lat - lat0) / dt : 0;
    const scared = !!K.castScared?.(c.h);
    if (c.halt > 0) {
      c.halt -= dt;
      if (this._giveWay(c, true) && c.halt > 0) return;
      c.halt = 0;
      this._walk(c, c.x, c.z, c.speed);
    } else if ((c.phase === C_WORK || c.phase === C_BACK) && !c.there && !scared && K.castBusy(c.h) && this._giveWay(c, false)) {
      c.halt = 6;
      K.castStop?.(c.h);
      if (this._aside) K.castWalk(c.h, this._ax, this._az, Math.max(3.2, c.speed));
      return;
    }
    if (c.wait > 0) { c.wait -= dt; return; }
    switch (c.phase) {
      case C_SEAT: {
        const v = c.veh;
        v.doorT[c.door] = 1;
        if (v.doors[c.door] < 0.75) return;
        const q = this._doorPos(v, c.door, v.spec.W / 2 + 0.60);
        this._act(c, "IDLE");
        K.castWalk(c.h, q.x, q.z, 1.5);
        c.x = q.x; c.z = q.z; c.t = 0;
        c.phase = C_OUT;
        if (c.job === J_D1 || c.job === J_D2 || c.job === J_A1) this._prop(c, "BAG");
        else if (c.job === J_F1) this._prop(c, "EXTINGUISHER");
        return;
      }
      case C_OUT:
        c.t += dt;
        if (K.castBusy(c.h) && c.t < 4) return;
        this._shut(c);
        c.phase = C_WORK; c.station = -1; c.wait = 0.1;
        return;
      case C_WORK: this._work(c, sc, dt, scared); return;
      case C_BACK: {
        c.t += dt;
        if (scared) { c.t = 0; c.tries = -1; return; }
        if (K.castBusy(c.h) && c.t < 45) return;
        const v = c.veh, q = this._doorPos(v, c.door, v.spec.W / 2 + 0.60), dx = q.x - c.px, dz = q.z - c.pz;
        if (dx * dx + dz * dz > 0.8 && c.tries < 4) { c.tries++; this._walk(c, q.x, q.z, 1.8); return; }
        v.doorT[c.door] = 1;
        K.castFace?.(c.h, v.x, v.z);
        if (v.doors[c.door] < 0.8) return;
        this._prop(c, "");
        const i = this._doorPos(v, c.door, 0.30);
        K.castWalk(c.h, i.x, i.z, 1.15);
        c.x = i.x; c.z = i.z; c.phase = C_IN; c.t = 0;
        return;
      }
      case C_IN: {
        c.t += dt;
        const dx = c.x - c.px, dz = c.z - c.pz;
        if (dx * dx + dz * dz < 0.03 || c.t > 2.2) {
          const v = c.veh, job = c.job, s = c.scene;
          this._free(c, true);
          let more = false;
          for (const o of this.crew) if (o.phase !== C_FREE && o.veh === v && o.door === c.door) more = true;
          if (!more) v.doorT.fill(0);
          if (job === J_DRIVER) s.driverDone = true;
        }
        return;
      }
      default:
    }
  }

  /** Last one out shuts the door. */
  _shut(c) {
    for (const o of this.crew) if (o !== c && o.veh === c.veh && o.door === c.door && (o.phase === C_SEAT || o.phase === C_OUT || o.phase === C_BACK || o.phase === C_IN)) return;
    if (c.veh) c.veh.doorT[c.door] = 0;
  }

  _lost(c) {
    const sc = c.scene, job = c.job;
    if (sc && sc.jobs[job] === c) sc.jobs[job] = null;
    if (c.veh) c.veh.doorT[c.door] = 0;
    c.clear();
    if (job === J_DRIVER && sc) sc.driverDone = true;
  }

  /** Home again: into the vehicle they came with, or back up the verge for the marshals. */
  _home(c) {
    const K = this.cast;
    this._act(c, "IDLE");
    K.castLook?.(c.h, 0, 0, 0, 0);
    if (c.job === J_M1 || c.job === J_M2) this._prop(c, "EXTINGUISHER");
    if (c.veh && c.veh.state === V_PARKED) {
      const q = this._doorPos(c.veh, c.door, c.veh.spec.W / 2 + 0.60);
      c.phase = C_BACK; c.tries = 0;
      this._walk(c, q.x, q.z, c.scene.standDown ? 2.8 : 1.9);
      return true;
    }
    if (c.station !== S_HOME) { c.station = S_HOME; this._walk(c, c.homeX, c.homeZ, 1.7); }
    return false;
  }

  /** What this person should be doing now: returns the station, and sets _a, _p, _sp (act, prop, walking speed) and _lk (0 car, 1 traffic, 2 fire). */
  _decide(c, sc) {
    this._p = ""; this._sp = 1.9; this._lk = 0; this._a = "IDLE";
    const j = c.job, bad = sc.level >= 3, hurry = 5.0;
    if (sc.pack || (sc.makeRoom && (j === J_F1 || j === J_F2))) return S_HOME;
    if (sc.standDown) { this._sp = 3; this._a = "THUMBS_UP"; this._lk = 1; return S_WAIT + (j & 3); }
    if (j === J_DRIVER) return -1;
    const fighter = j === J_M1 ? 0 : j === J_M2 ? 1 : j === J_F1 ? 2 : j === J_F2 ? 3 : -1;
    if (sc.burning) {
      if (fighter >= 0) { this._sp = hurry; this._lk = 2; this._p = "EXTINGUISHER"; if (sc.stOk[S_FIRE + fighter]) { this._a = "SPRAY"; return S_FIRE + fighter; } return S_NOSE; }
      this._sp = 2.6; this._lk = 2; this._p = j <= J_D2 || j >= J_A1 && j <= J_A2 ? "BAG" : "";
      return S_WAIT + (j & 3);
    }
    if (sc.upside) {
      this._sp = hurry;
      const k = fighter >= 0 ? fighter : j === J_D1 ? 2 : j === J_D2 ? 3 : -1;
      if (k >= 0) { this._a = sc.righting > 0 ? "PUSH" : "REACH"; return S_PUSH + (k === 2 && sc.jobs[J_F1] && j === J_D1 ? 0 : k); }
      return S_WAIT + (j & 3);
    }
    if (!sc.hasCar && sc.level > 1) { // a stand, a camp or a truck burned: damp it down, then clear up
      if (fighter === 1) { this._a = "FLAG"; this._lk = 1; this._sp = 3; return S_FLAG; }
      this._p = "EXTINGUISHER"; return sc.stOk[S_FIRE + Math.max(0, fighter)] ? S_FIRE + Math.max(0, fighter) : S_WAIT;
    }
    const broom = sc.sweepT > 0.01 && sc.sweepT < 14;
    const lifting = sc.lift >= L_REACH && sc.lift < L_SWING;
    switch (j) {
      case J_M1:
        this._sp = c.station < 0 ? hurry : 1.9;
        if (broom && !sc.byPlayer | sc.level < 2 || broom && this.runOverNow) { this._a = "SWEEP"; return S_SWEEP + (c.k % 6); }
        if (sc.lift >= L_REACH && sc.lift < L_STOW) { this._p = "EXTINGUISHER"; return S_WAIT; }
        this._p = "EXTINGUISHER";
        if (c.there && c.t < 2.6 && c.station === S_NOSE && !bad) { this._p = ""; this._a = "THUMBS_UP"; }
        return S_NOSE;
      case J_M2:
        if (sc.level < 2) { this._sp = hurry; if (broom) { this._a = "SWEEP"; return S_SWEEP + ((c.k + 2) % 6); } return S_TAIL; }
        this._sp = c.station === S_FLAG || !c.there && c.station < 0 ? 4.4 : 3.4;
        if (sc.t > 9 && (this._at(sc, J_F1) || sc.t > 22)) { this._a = "FLAG"; this._lk = 1; return S_FLAG; }
        this._sp = hurry; this._p = "EXTINGUISHER"; return S_TAIL;
      case J_F1:
        this._sp = c.station < 0 ? 4.2 : 1.9;
        if (lifting) { this._a = sc.lift >= L_HOOK ? "STEADY" : "IDLE"; return S_STEADY_B; }
        if (broom && sc.driverDone) { this._a = "SWEEP"; return S_SWEEP + ((c.k + 3) % 6); }
        this._p = "EXTINGUISHER"; return S_TAIL;
      case J_F2:
        this._sp = c.station < 0 ? 4.0 : 1.9;
        if (broom) { this._a = "SPREAD"; if (sc.sweepT > 7) this._a = "SWEEP"; return S_SWEEP + ((c.k + 4) % 6); }
        if (sc.lift >= L_REACH && sc.lift < L_STOW) return S_WAIT + 1;
        if (!sc.medDone && !(c.station === S_ENGINE && c.there && c.t > 9)) { this._a = "KNEEL_WORK"; return S_ENGINE; }
        return S_WAIT + 1;
      case J_D1: case J_D2:
        this._sp = c.station < 0 ? 3.4 : 1.7;
        if (sc.driver === 0) {
          if (sc.medDone) { this._a = sc.okT < 3 ? "THUMBS_UP" : "IDLE"; return S_WAIT + (j === J_D1 ? 0 : 3); }
          this._p = "BAG"; this._a = "KNEEL_WORK"; return j === J_D1 ? S_DOOR_A : S_DOOR_B;
        }
        if (sc.driver < 3) { this._a = sc.driver === 2 ? "CLAP" : "ESCORT"; this._sp = 1.15; return j === J_D1 ? S_WAVE_L : S_WAVE_R; }
        return S_HOME;
      case J_T1: case J_T2:
        if (sc.driverDone) return S_HOME;
        this._sp = 2.8;
        if (sc.driver < 2) { this._a = "SCREEN"; return j === J_T1 ? S_SCREEN_A : S_SCREEN_B; }
        return S_WAIT + (j & 3);
      case J_T3:
        if (sc.driverDone) return S_HOME;
        this._sp = 2.6;
        if (sc.cutT < 10 && !sc.medDone) { this._a = "CUTTER"; return S_CUT; }
        return S_WAIT + 2;
      case J_A1: case J_A2:
        if (sc.driverDone) return S_HOME;
        this._sp = 2.8; this._p = "BAG";
        if (j === J_A1 && !sc.medDone && !sc.jobs[J_D1]) { this._a = "KNEEL_WORK"; return S_DOOR_A; }
        return S_WAIT + (j === J_A1 ? 2 : 3);
      case J_R1:
        if (sc.lift === L_DONE) return S_HOME;
        this._a = sc.lift >= L_REACH ? "SIGNAL" : "RADIO"; return S_CONTROL;
      case J_R2:
        if (sc.lift === L_DONE) return S_HOME;
        if (lifting || sc.lift <= L_LEGS) { this._a = sc.lift === L_HOOK ? "REACH" : sc.lift > L_HOOK ? "STEADY" : "IDLE"; return S_STEADY_A; }
        return S_WAIT + 2;
      default: return S_WAIT;
    }
  }

  _work(c, sc, dt, scared) {
    const K = this.cast;
    if (scared) { c.station = -2; c.there = false; return; } // crowd-life runs the show until they are safe
    c.t += dt;
    if (c.job === J_DRIVER) return;
    c.think -= dt;
    if (c.think <= 0) {
      c.think = 0.2;
      let st = this._decide(c, sc);
      if (st === S_HOME && c.station !== S_HOME) { if (this._home(c)) return; st = S_HOME; }
      if (st !== S_HOME && !(st >= 0 && sc.stOk[st])) { st = S_WAIT + (c.job & 3); this._a = "IDLE"; for (let k = 0; k < 4 && !sc.stOk[st]; k++) st = S_WAIT + ((st - S_WAIT + 1) & 3); if (!sc.stOk[st]) return; }
      if (st !== c.station) {
        c.station = st; c.tries = 0; c.there = false;
        this._act(c, "IDLE");
        this._prop(c, this._p);
        if (st !== S_HOME) this._walk(c, sc.stX[st], sc.stZ[st], this._sp);
        return;
      }
      if (c.there) { this._prop(c, this._p); this._act(c, this._a); }
    }
    if (!c.there) {
      if (K.castBusy(c.h) && c.t < 40) return;
      const dx = c.x - c.px, dz = c.z - c.pz;
      if (dx * dx + dz * dz > 0.7 && c.tries < 3) { c.tries++; this._walk(c, c.x, c.z, c.speed); return; }
      if (c.station === S_HOME) { this._free(c, false); return; }
      c.there = true; c.t = 0;
      K.castYaw?.(c.h, sc.stYaw[c.station]);
      this._decide(c, sc);
      this._prop(c, this._p); this._act(c, this._a);
      if (this._lk === 0) K.castLook?.(c.h, 1, sc.pos.x, sc.gy + 0.7, sc.pos.z);
      else if (this._lk === 1) K.castLook?.(c.h, 2, 0, 0, 0);
      return;
    }
    // sweeping moves on every few seconds
    if (c.station >= S_SWEEP && c.station < S_SWEEP + 6 && c.t > 3.2 + (c.job & 1)) {
      if (c.act === "SPREAD" || c.act === "SWEEP") this._dust(c);
      c.k++;
    }
    if (c.act === "SPRAY" && sc.burning) this._sprayAt(c, sc, dt);
  }

  _dust(c) {
    let o = this._powder[0];
    for (const p of this._powder) if (!p.on) { o = p; break; } else if (p.a < o.a) o = p;
    o.on = true; o.x = c.px + Math.sin(c.yaw) * 0.6; o.z = c.pz + Math.cos(c.yaw) * 0.6; o.y = this.ground(o.x, o.z); o.r = 0.7 + this._rand() * 0.5; o.a = 0.55; o.k = this._rand();
  }

  _sprayAt(c, sc, dt) {
    const K = this.cast;
    K.castLook?.(c.h, 1, sc.fireAt.x, sc.fireAt.y + 0.25, sc.fireAt.z);
    c.spray += dt; sc.sprayT += dt * 0.5; sc.sprayNow = 0.3;
    if (c.spray < 0.045) return; // effects.js has its own limit
    const step = c.spray; c.spray = 0;
    if (K.castNozzle?.(c.h, this._v0, this._v1)) this.effects?.emitExtinguisherSpray?.(this._v0, this._v1, 1.15, sc.gy);
    if (sc.fireId) this.effects?.suppressWorldFire?.(sc.fireId, (c.job >= J_F1 ? 0.065 : 0.042) * step);
    else if (sc.byPlayer) this.effects?.suppressEngineFire?.(0.036 * step); // the engine bay of the player's car
  }

  // ---------------------------------------------------------------- the driver
  _driver(sc) {
    sc.driver = 1; sc.driverT = 0;
    const cy = Math.cos(sc.yaw), sy = Math.sin(sc.yaw), a = 0.62 * sc.acc, z = -0.28;
    const c = sc.stOk[S_DOOR_A] || sc.stOk[S_DOOR_B] ? this._claim(sc, J_DRIVER, sc.pos.x + cy * a + sy * z, sc.pos.z - sy * a + cy * z, sc.yaw + sc.acc * Math.PI / 2) : null;
    if (c) { c.phase = C_WORK; c.there = true; this._act(c, "DUCK"); }
    else { sc.driverDone = true; return; } // nobody free to play the part: they stay in the car
    sc.driverOut = true;
    this.wreckPose[this.scenes.indexOf(sc)].driverOut = true;
  }

  _stepDriver(sc, dt) {
    const c = sc.jobs[J_DRIVER], K = this.cast;
    if (!c || !K) { sc.driverDone = true; return; }
    if (c.phase !== C_WORK || K.castScared?.(c.h)) return;
    sc.driverT += dt;
    const near = !K.castBusy(c.h);
    switch (sc.driver) {
      case 1: // out of the cockpit, a moment to stand up, then a short walk
        if (sc.driverT > 0.8 && c.act === "DUCK") {
          this._act(c, "HELPED");
          const s = sc.stOk[S_DOOR_A] ? S_DOOR_A : S_DOOR_B;
          K.castWalk(c.h, sc.stX[s], sc.stZ[s], 0.8);
        } else if (sc.driverT > 3.4 && near) {
          if (c.act !== "ESCORT") { this._act(c, "ESCORT"); this._walk(c, sc.stX[S_WAVE], sc.stZ[S_WAVE], 1.05); if (!sc.stOk[S_WAVE]) sc.driverT = 30; }
          else {
            sc.driver = 2; sc.driverT = 0;
            K.castHelmet?.(c.h, false);
            K.castYaw?.(c.h, sc.stYaw[S_WAVE]);
            this._act(c, "WAVE");
            this.crowdLife?.notify?.("driver_ok", sc.data);
            sc.applause = 6;
          }
        }
        if (sc.driverT > 32) { sc.driver = 2; sc.driverT = 0; sc.applause = 6; this.crowdLife?.notify?.("driver_ok", sc.data); }
        break;
      case 2:
        if (sc.driverT > 4.6) {
          sc.driver = 3; sc.driverT = 0;
          this._act(c, "HELPED");
          const v = sc.vehicles[VEH_MEDICAL] || sc.vehicles[VEH_AMBULANCE] || sc.vehicles[VEH_PICKUP];
          if (v && v.state === V_PARKED) {
            const outer = v.side > 0 ? 0 : 1;
            c.veh = v; c.door = (this._doorFree(v, outer) ? outer : 1 - outer) + (v.spec.L < 5.9 ? 2 : 0);
            const q = this._doorPos(v, c.door, v.spec.W / 2 + 0.6);
            c.phase = C_BACK; c.tries = 0; this._walk(c, q.x, q.z, 1.2);
          }
        }
        break;
      default:
        if (sc.driverT > 3) { c.homeX = sc.stX[S_FLAG]; c.homeZ = sc.stZ[S_FLAG]; if (sc.pack || sc.driverT > 20) { this._free(c, false); sc.driverDone = true; } }
    }
  }

  // ---------------------------------------------------------------- putting it back on its wheels
  _stepRighting(sc, dt) {
    let hands = 0;
    for (const c of this.crew) if (c.scene === sc && c.there && c.station >= S_PUSH && c.station < S_PUSH + 4) hands++;
    if (!sc.righting) {
      const ready = hands >= 4 || (hands >= 3 && sc.t > 18) || (hands >= 2 && sc.t > 26) || sc.t > 38;
      if (!ready) return;
      sc.righting = 1e-3; sc.posed = true;
      if (sc.byPlayer && this.hasCar) { sc.P0.copy(this.carPos); sc.Q0.copy(this.carQuat); }
      const v = this._v0.set(0, 0, 1).applyQuaternion(sc.Q0);
      sc.Q1.setFromAxisAngle(this._up, Math.hypot(v.x, v.z) > 0.2 ? Math.atan2(v.x, v.z) : sc.yaw);
      this._pitchTo(sc.Q1, sc);
      for (const c of this.crew) if (c.scene === sc) c.think = 0;
    }
    sc.righting = Math.min(1, sc.righting + dt / 3.4);
    // heave, balance on its side, then drop the last bit
    const u = sc.righting, k = u < 0.55 ? 0.52 * smooth(u / 0.55) : u < 0.72 ? 0.52 + 0.06 * smooth((u - 0.55) / 0.17) : 0.58 + 0.42 * ((u - 0.72) / 0.28) ** 2;
    sc.Q.copy(sc.Q0).slerp(sc.Q1, k);
    // Whichever corner is lowest rests on the ground
    const up = this._v0.set(0, 1, 0).applyQuaternion(sc.Q), side = this._v1.set(1, 0, 0).applyQuaternion(sc.Q);
    const low = up.y >= 0 ? 0.32 * up.y + 0.92 * Math.abs(side.y) : -0.78 * up.y + 0.75 * Math.abs(side.y);
    const start = smooth(u * 6);
    sc.P.set(sc.P0.x, mix(sc.P0.y, sc.gy + Math.max(0.32, low), start), sc.P0.z);
    this._pushPose(sc);
    if (u >= 1) { sc.upside = false; sc.righted = true; sc.settled = 0.01; for (const v of this.crew) if (v.scene === sc) v.think = 0; }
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
  }

  /**
   * Move the player's car (or one of its separate wheels) along with the crane or the crew. Call it for the car
   * group and every wheel after the game has placed them; it does nothing while nobody is holding the car.
   */
  applyWreckPose(obj) {
    for (const sc of this.scenes) {
      if (!sc.on || !sc.byPlayer || !sc.posed) continue;
      const q = this._q1.copy(sc.Q0).invert().premultiply(sc.Q);
      obj.position.sub(sc.P0).applyQuaternion(q).add(sc.P);
      obj.quaternion.premultiply(q);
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
    const v = sc.vehicles[VEH_FLATBED];
    if (!v || v.state === V_IDLE) return;
    if (sc.loaded === 2) this._onDeck(sc, v);
    if (v.state !== V_PARKED || sc.lift === L_DONE || !sc.canLift) return;
    if (sc.lift === L_NONE) {
      if (v.stopT > 1.4 && !sc.pack && sc.hasCar && !sc.upside) { sc.lift = L_LEGS; sc.liftT = 0; }
      return;
    }
    const C = v.crane, T = LIFT_T[sc.lift];
    sc.liftT += dt;
    const u = clamp(sc.liftT / T, 0, 1), top = ROOF + SLING_DROP;
    let next = u >= 1;
    switch (sc.lift) {
      case L_LEGS:
        C.legs = u;
        if (!sc.driverDone && sc.driver < 3 && sc.liftT < 40) next = false; // not while the driver is still beside the car
        if (this.cast && sc.jobs[J_R2] && !this._at(sc, J_R2) && sc.liftT < 14) next = false;
        if (next) {
          this._polar(v, sc.pos.x, sc.gy + top + 0.75, sc.pos.z);
          sc.c1 = this._cy; sc.r1 = this._cr; sc.u1 = this._cu;
          C.legs = 1; sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; sc.c0 = C.yaw;
        }
        break;
      case L_REACH: { // free swing: straight between the two sets of joint angles
        const lift = smooth(u * 1.5), turn = smooth((u - 0.18) / 0.82);
        v.aimCrane(sc.r1, sc.u1);
        C.main = mix(sc.m0, C.main, lift); C.jib = mix(sc.j0, C.jib, lift); C.ext = mix(sc.e0, C.ext, smooth((u - 0.25) / 0.75));
        C.yaw = mix(sc.c0, sc.c1, turn);
        C.sling = smooth((u - 0.45) / 0.3);
        break;
      }
      case L_HOOK: // down onto the roof, legs of the sling made fast
        v.aimCrane(sc.r1, sc.u1 - 0.75 * smooth(u * 1.8));
        C.loaded = true; C.hookYaw = v.yaw + sc.c1 + wrapPi(sc.yaw - v.yaw - sc.c1) * smooth(u * 1.6);
        if (next) {
          v._skin();
          sc.offX = sc.pos.x - C.tipX; sc.offZ = sc.pos.z - C.tipZ;
          sc.u1 -= 0.75; sc.u0 = sc.u1; sc.yaw0 = sc.yaw;
          const d = wrapPi(v.yaw - sc.yaw);
          sc.backward = Math.abs(d) > Math.PI / 2;
          sc.yaw1 = sc.yaw + (sc.backward ? wrapPi(d + Math.PI) : d);
          sc.loaded = 1; sc.posed = true;
          if (sc.byPlayer && this.hasCar) { sc.P0.copy(this.carPos); sc.Q0.copy(this.carQuat); sc.rest = clamp(sc.P0.y - sc.gy, 0, 0.6); }
        }
        break;
      case L_RAISE: v.aimCrane(sc.r1, sc.u0 + 0.40 * smooth(u * 1.55)); break; // hand high, wait, look
      case L_UP: v.aimCrane(sc.r1, sc.u0 + mix(0.40, this._clearance(sc, v), smooth(u))); break;
      case L_SWING: {
        const k = smooth(u), far = v.spec.crane.shoulder[2] - DECK_Z;
        v.aimCrane(mix(sc.r1, far, k), sc.u0 + this._clearance(sc, v));
        C.yaw = sc.c1 * (1 - k); C.hookYaw = mix(sc.yaw0, sc.yaw1, k);
        sc.block.on = false;
        break;
      }
      case L_LOWER: {
        const far = v.spec.crane.shoulder[2] - DECK_Z, deck = DECK_Y + top - v.spec.crane.shoulder[1];
        v.aimCrane(far, mix(sc.u0 + this._clearance(sc, v), deck, smooth(u)));
        if (next) { sc.loaded = 2; sc.m0 = C.main; sc.j0 = C.jib; sc.e0 = C.ext; this._onDeck(sc, v); }
        break;
      }
      case L_STOW: // boom over the car and down: it travels folded behind the cab only when the deck is empty
        C.sling = 1 - smooth(u * 4); C.loaded = u < 0.25;
        C.main = mix(sc.m0, 0.30, smooth((u - 0.1) / 0.5)); C.jib = mix(sc.j0, -0.30, smooth((u - 0.1) / 0.5)); C.ext = mix(sc.e0, 0, smooth((u - 0.1) / 0.5));
        C.legs = 1 - smooth((u - 0.6) / 0.4);
        if (next) this.crowdLife?.notify?.("lift_done", sc.data);
        break;
      default:
    }
    v._skin();
    if (sc.loaded === 1) this._hang(sc, v, dt);
    if (next) { sc.lift++; sc.liftT = 0; }
  }

  /** How far above its resting place the car must go to swing over the deck. */
  _clearance(sc, v) {
    this._polar(v, sc.pos.x, sc.gy, sc.pos.z);
    return Math.max(0.9, DECK_Y + 0.50 - (this._cu + v.spec.crane.shoulder[1]));
  }

  /** The car hangs under the hook, levelling out as its weight comes off the ground. */
  _hang(sc, v) {
    const C = v.crane, top = ROOF + SLING_DROP, settle = sc.lift === L_RAISE ? 1 - smooth(sc.liftT / 1.6) : sc.lift === L_HOOK ? 1 : 0;
    const sway = (sc.lift >= L_UP && sc.lift <= L_SWING ? 1 : 0.3) * 0.012 * Math.sin(this.time * 1.9);
    sc.P.set(C.tipX + sc.offX * settle, C.tipY - top + sc.rest, C.tipZ + sc.offZ * settle);
    if (sc.lift === L_RAISE && sc.liftT < 1.6) sc.P.y = Math.max(sc.P.y, mix(sc.P0.y, sc.P.y, smooth(sc.liftT)));
    this._q0.setFromAxisAngle(this._up, C.hookYaw - sc.yaw0);
    sc.Q.copy(sc.Q0).premultiply(this._q0);
    this._q0.setFromAxisAngle(this._up, C.hookYaw).multiply(this._q1.setFromAxisAngle(this._v0.set(0, 0, 1), sway));
    sc.Q.slerp(this._q0, 1 - settle);
    this._pushPose(sc);
  }
  _onDeck(sc, v) {
    v.toWorld(sc.P, 0, DECK_Y + sc.rest, DECK_Z);
    this._m0.copy(v.body);
    sc.Q.setFromRotationMatrix(this._m0);
    if (sc.backward) sc.Q.multiply(this._q0.setFromAxisAngle(this._up, Math.PI));
    this._pushPose(sc);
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
      if (sc.sweepT > 0.01 && !sc.pack) for (const c of this.crew) if (c.scene === sc && c.station >= S_SWEEP && c.station < S_SWEEP + 6) l = 2;
      const d = P.wrap(sc.s - me);
      if (l > level || (l === level && l > 0 && d < bd)) { level = l; bs = sc.s; bl = sc.lat; bd = d; }
    }
    cau.level = level; cau.s = bs; cau.lat = bl;

    // boxes for the other cars to steer round
    const ob = this._obstacles;
    for (let k = 0; k < ob.length; k++) {
      const o = ob[k], v = this.vehicles[k];
      o.active = !!v && v.state !== V_IDLE && v.fade < 0.5;
      if (!o.active) continue;
      o.x = v.x; o.z = v.z; o.yaw = v.yaw; o.halfL = v.spec.L / 2; o.halfW = v.spec.W / 2; o.mass = v.spec.mass; o.moving = v.state !== V_PARKED;
    }

    // sounds
    for (let k = 0; k < this.vehicles.length; k++) {
      const v = this.vehicles[k], a = this._vehEm[k], on = v.state !== V_IDLE;
      const siren = a[0], diesel = a[1];
      siren.active = on && v.state === V_IN && v.kind !== "craneFlatbed" && !!v.scene && Math.abs(P.gap(v.s, v.scene.s)) > 60;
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
      clap.x = sc.stX[S_WAVE]; clap.y = sc.gy + 1.5; clap.z = sc.stZ[S_WAVE]; clap.level = clamp(sc.applause / 2, 0, 1);
      const v = sc.vehicles[VEH_FLATBED];
      if (v && v.state === V_PARKED && sc.lift > L_NONE && sc.lift < L_DONE) {
        crane.active = true; crane.x = beep.x = v.x; crane.y = beep.y = v.y + 2; crane.z = beep.z = v.z; crane.level = sc.lift === L_HOOK ? 0.25 : 0.8;
        beep.active = sc.lift === L_LEGS || sc.lift === L_SWING; beep.level = 0.5;
      }
      if (sc.sweepT > 0) for (const c of this.crew) if (c.scene === sc && c.there && c.act === "SWEEP") { broom.active = true; broom.x = c.px; broom.y = c.py; broom.z = c.pz; broom.level = 0.6; break; }
    }

    // shadows under the vehicles, powder on the road, light round the lamps
    let nb = 0, ng = 0;
    const m = this._m0, bm = this.blobs, gm = this.glows, tone = bm.instanceColor.array;
    for (const v of this.vehicles) {
      if (v.state === V_IDLE) continue;
      draws++;
      const e = m.elements, r = v.root.elements, w = v.spec.W * 1.32, l = v.spec.L * 1.10;
      for (let q = 0; q < 3; q++) { e[q] = r[q] * w; e[4 + q] = r[4 + q]; e[8 + q] = r[8 + q] * l; }
      e[3] = e[7] = e[11] = 0; e[15] = 1;
      e[12] = r[12] + r[4] * 0.025; e[13] = r[13] + r[5] * 0.025; e[14] = r[14] + r[6] * 0.025;
      bm.setMatrixAt(nb, m); tone[nb * 3] = 0.50 * (1 - v.fade); tone[nb * 3 + 1] = 0; tone[nb * 3 + 2] = 0; nb++;
      if (v.fade < 0.9) ng = this._lampGlows(v, ng);
    }
    for (const p of this._powder) {
      if (!p.on) continue;
      p.a -= dt * 0.004;
      if (p.a <= 0.02) { p.on = false; continue; }
      m.makeScale(p.r * 2, 1, p.r * 2).setPosition(p.x, p.y + 0.02, p.z);
      bm.setMatrixAt(nb, m); tone[nb * 3] = p.a; tone[nb * 3 + 1] = 1; tone[nb * 3 + 2] = p.k; nb++;
    }
    bm.count = nb; bm.visible = nb > 0; gm.count = ng; gm.visible = ng > 0;
    if (nb) { bm.instanceMatrix.needsUpdate = true; bm.instanceColor.needsUpdate = true; draws++; }
    if (ng) { gm.instanceMatrix.needsUpdate = true; gm.instanceColor.needsUpdate = true; draws++; }
    this._quiet = false;
    const st = this._stats;
    st.scenes = scenes; st.drawCalls = draws;
    let nq = 0; for (const q of this.queue) if (q.on) nq++;
    st.queued = nq;
  }

  /** One disc facing the camera, a little in front of the lamp. */
  _glow(n, p) { // size and colour in A[0..3]
    const size = A[0], r = A[1], g = A[2], b = A[3];
    if (n >= NGLOW || r + g + b < 0.01) return n;
    const fw = this.camFwd, col = this.glows.instanceColor.array;
    let rx = -fw.z, rz = fw.x; const rl = Math.sqrt(rx * rx + rz * rz) || 1; rx /= rl; rz /= rl;
    const dx = this.camPos.x - p.x, dy = this.camPos.y - p.y, dz = this.camPos.z - p.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const k = Math.min(0.5, d * 0.3) / d, e = this._m0.elements, s = size * Math.min(1, 0.25 + d * 0.06) * (1 + Math.min(1.5, d * 0.008));
    e[0] = rx * s; e[1] = 0; e[2] = rz * s; e[3] = 0;
    e[4] = -rz * fw.y * s; e[5] = (rz * fw.x - rx * fw.z) * s; e[6] = rx * fw.y * s; e[7] = 0;
    e[8] = -fw.x; e[9] = -fw.y; e[10] = -fw.z; e[11] = 0;
    e[12] = p.x + dx * k; e[13] = p.y + dy * k; e[14] = p.z + dz * k; e[15] = 1;
    this.glows.setMatrixAt(n, this._m0);
    col[n * 3] = r; col[n * 3 + 1] = g; col[n * 3 + 2] = b;
    return n + 1;
  }

  /** Additive discs at the beacons and headlamps; the bloom pass does the rest. */
  _lampGlows(v, n) {
    if (!this.hasCam) return n;
    const G = v.glow, p = this._v0, on = 1 - v.fade, night = this.night;
    const t = this.time / BEACON_CYCLE + v.beacon.z;
    for (let k = 0; k < G.lamps.length; k++) {
      const L = G.lamps[k], slot = L[4];
      const ph = (t + (slot === 1 ? 0.5 : 0)) % 1, dbl = ph < 0.055 || (ph > 0.115 && ph < 0.17) ? 1 : 0;
      const slow = clamp(ph / 0.12, 0, 1) * (1 - clamp((ph - 0.30) / 0.25, 0, 1)) * 0.6;
      const a = mix(dbl, slow, v.beacon.y) * v.beacon.x * on * (0.38 + 0.85 * night);
      if (a < 0.02) continue;
      v.toWorld(p, L[0], L[1], L[2]);
      if (L[3] === BLUE) { A[0] = 1.5 + night; A[1] = 0.10 * a; A[2] = 0.32 * a; A[3] = 1.6 * a; } else { A[0] = 1.4 + night; A[1] = 1.5 * a; A[2] = 0.62 * a; A[3] = 0.06 * a; }
      n = this._glow(n, p);
    }
    const e = v.root.elements, h = v.lamps.x * on;
    if (h > 0.05) for (let s = -1; s <= 1; s += 2) {
      v.toWorld(p, s * G.head[0], G.head[1], G.head[2]);
      const dx = this.camPos.x - p.x, dy = this.camPos.y - p.y, dz = this.camPos.z - p.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const f = (dx * e[8] + dy * e[9] + dz * e[10]) / d;
      if (f <= 0.05) continue;
      const a = h * f * f * (0.22 + 1.0 * night);
      A[0] = 1.1 + 1.3 * night; A[1] = a; A[2] = a * 0.95; A[3] = a * 0.85;
      n = this._glow(n, p);
    }
    return n;
  }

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
    for (const c of this.crew) if (c.phase !== C_FREE) { if (c.h >= 0) this.cast?.castRelease?.(c.h, true); c.clear(); }
    if (this.cast?.castReleaseGroup) for (let g = 1; g <= MAX_SCENES; g++) this.cast.castReleaseGroup(g, true);
    for (const v of this.vehicles) v.clear();
    for (const s of this.scenes) s.clear();
    for (const q of this.queue) q.on = false;
    for (const p of this._powder) p.on = false;
    for (const w of this.wreckPose) { w.active = w.removed = w.driverOut = false; w.carIndex = -1; }
    this.runOverNow = false; this.time = 0; this._rng = this.seed0; this._planned = false;
    this._carHint = -1; this._rivalHint.fill(-1);
    this._quiet = false; this._idle(); this._caution.s = this._caution.lat = 0;
    this._stats.dispatched = this._stats.noRoute = this._stats.stuck = 0;
  }

  dispose() {
    this.reset();
    if (this.cast && "externalRescue" in this.cast) this.cast.externalRescue = false;
    this.root.parent?.remove(this.root);
    for (const v of this.vehicles) { v.mesh.geometry.dispose(); v.mesh.skeleton.dispose(); v.mat.dispose(); }
    for (const m of [this.blobs, this.glows]) { m.geometry.dispose(); m.material.dispose(); m.dispose(); }
  }
}

export const RESCUE_LIMITS = Object.freeze({ crew: MAX_CREW, vehicles: FLEET.length, scenes: MAX_SCENES, glows: NGLOW, blobs: NBLOB });
export const _test = { boxesTouch, segmentBox, turn, A, V_IDLE, V_IN, V_PARKED, V_OUT, C_FREE, L_DONE, VEH_KIND, VEH_SLOTS, LANE_CAR, LANE_TRUCK, LANE_W, LANE_L };
