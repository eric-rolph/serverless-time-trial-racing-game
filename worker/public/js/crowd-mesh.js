// crowd-mesh.js: the thousands of spectators drawn on the GPU.
//
//   const crowd = createCrowdSystem({ windUniform, carPosUniform, cheerUniform, flagPhaseUniform, flagModeUniform?, wetUniform?, quality? });
//   root.add(crowd.group);                      // once, on a parent at the world origin
//   const r = crowd.seatStand(standDef, { seed });          // layout.standDefs[i]
//   const b = crowd.fillBank(bankDef, { seed, groundAt });  // layout.banks[i]; groundAt = layout.sampleGroundHeight
//   const f = crowd.fillRail(railDef, { seed, groundAt });  // layout.railCrowds[i]
//
// Every returned group is in WORLD space and is already a child of crowd.group: do not add it to the
// rotated stand group. seatStand also draws the stair nosings and balustrades of the aisles.
// r = { group, count, seats, emptySeats:[{x,row}], columns, aisleXs }  (emptySeats is what CrowdLife uses).
//
// update(), setCars(flat, n), setClear(x, y, z, radius, amt, slot), setCheer(level), setReaction(r),
// setWaveAxis({ base, right, L }), smashArea(x, y, z, radius) -> seats wrecked, restore(), stats, dispose().
//
// uniforms.react : { uCrowdShock, uCrowdPanic, uCrowdPanicAmt, uCrowdWave, uCrowdWaveAxis, ... } (pass on as crowdReaction)
// uniforms.cars  : uniform object uCrowdCars   vec4[4] (x, y, z, speed); speed < 0 = slot not used
// uniforms.clear : uniform object uCrowdClear  vec4[2] (x, z, radius, amt)
// glsl.pars, glsl.clear and bind(shader): the same rules for people drawn by other modules (see CROWD_GLSL).
//
// How it works. A person is one record of 20 floats. The vertex shader turns it into a pose (car passing,
// cheer, hush, shock, fright, clear circles, wave), and three bodies share that pose: ~980 triangles close
// by, ~180 in the middle distance, 6 to 22 far away. The change-over distance differs per person, so a stand
// never changes at once. Near and middle bodies are two draws, refilled from cells of about 4.5 m when the
// camera moves on; the far bodies are one draw per stand or group of banks. BUDGET caps the triangles.
//
// The internals (mesh names, attributes, shader keys, detail levels) are checked by worker/test/crowd-mesh.test.js
// only; tests elsewhere should rely on the interface above.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, atmoCacheKey, WORLD_ATMO } from "./lighting.js";
import { GRASP_GLSL } from "./people-grasp.js";
import { LIP_GLSL } from "./people-lips.js";
import { assignFaces, createNearPeople } from "./people-near.js";
import { startFirst } from "./loader.js";
import { CrowdPhones } from "./crowd-phones.js";
import { HAZARD_PARS, MAX_HAZARDS } from "./crowd-hazards.js";

// ---------------------------------------------------------------------------
// Bodies. One mesh per detail level; the vertex shader poses it from a few numbers per person.
// Rest frame: +Z forward, +X the person's left, metres. Joint lengths match crowd-life.js, so people
// drawn here and people drawn there can sit next to each other.
// ---------------------------------------------------------------------------
const HIP_H = 0.05, HIP_X = 0.09, THIGH = 0.40, SHIN = 0.45;
const WAIST = 0.06, NECK = 0.48, SH_X = 0.183, SH_Y = 0.42, UARM = 0.28, FARM = 0.29;
const SEAT_PITCH = 0.635, BANNER_HALF = 1.5 * SEAT_PITCH, PALM_SPAN = 0.22;
const STEP_H = 0.49, STEP_D = 1.06;
// Keep the instance origin at 56% of the tread for seeding, reactions and LOD.
// The front 72 cm stay clear, with the moving line halfway across that space.
const ROW_ORIGIN = 0.56, SEAT_SETBACK = 0.265, PAN_LIP = 0.138;
const ROW_FORWARD = +(ROW_ORIGIN * STEP_D - 0.36).toFixed(4);
const TURN_LEAD = 0.04, TURN_MID = 0.13, TURN_END = 0.26;

/** Advance towards the track as the chair pivots out of its double bay. */
export function standWheelAdvance(shift) {
  return TURN_LEAD * THREE.MathUtils.smoothstep(shift, 0.04, 0.115)
    + (ROW_FORWARD - TURN_LEAD) * THREE.MathUtils.smoothstep(shift, TURN_MID, TURN_END);
}

// aPart = (chain, blend to the next joint, colour slot, visibility rule)
const CH = { TORSO: 0, HEAD: 1, ARM_L: 2, ARM_R: 3, LEG_L: 4, LEG_R: 5, FOOT_L: 6, FOOT_R: 7, SEAT: 8, CHAIR: 9, BANNER: 10, CANOPY: 11, BLANKET: 12, FLAG: 13 };
const SL = { SHIRT: 0, SLEEVE: 1, FOREARM: 2, HAND: 3, THIGH: 4, SHIN: 5, SHOE: 6, HAT: 7, HEAD: 8, SEAT: 9, DARK: 10, GLASS: 11, PHONE: 12, CUP: 13, TRIM: 14, SKIN: 15, CLOTH: 16, BANNER: 17, STEEL: 18, WHITE: 19, SCREEN: 20, HAIR: 21, GORE: 22, PAPER: 23, LID: 24, STRAW: 25, BUN: 26, LINK: 27, MUSTARD: 28, WRAP: 29, SPOKE: 30, HANDRIM: 31 };
const VIS = { PERSON: 0, SEAT: 1, VISOR: 2, BRIM: 3, LONG_HAIR: 4, GLASSES: 5, EARS: 6, PHONE: 7, CUP: 8, DOME: 9, PROP: 10, CROWN: 11 };

class BodyBuilder {
  constructor() { this.pos = []; this.uv = []; this.part = []; this.idx = []; this.grp = []; this.g = 0; }

  vert(x, y, z, u, v, chain, w, slot, vis) {
    this.pos.push(x, y, chain === CH.SEAT ? z - SEAT_SETBACK : z);
    this.uv.push(u, v);
    this.part.push(chain, w, slot, vis);
    this.grp.push(this.g);
    return this.grp.length - 1;
  }

  /**
   * Skin of stacked ellipses, bottom to top. ring = [y, rx, rz, cz, w, slot, v]; a repeated y with another
   * slot makes a clean colour edge. from/to (radians, 0 = front, + = left) leave the tube open.
   */
  tube(rings, seg, { chain, vis = 0, seam = false, capTop = false, capBottom = false, apex = 0, from = -Math.PI, to = Math.PI, cx = 0, shape = null }) {
    this.g++;
    const closed = to - from > 6.28, dup = seam || !closed, cols = dup ? seg + 1 : seg;
    const start = [];
    // Six or ten corners starting at the front miss the widest points at the sides.
    let side = 0;
    for (let s = 0; closed && s < seg; s++) side = Math.max(side, Math.abs(Math.sin(from + ((to - from) * s) / seg)));
    const wide = closed && seg > 3 ? 1 / side : 1;
    for (const [y, rx, rz, cz = 0, w = 0, slot = 0, v = 0] of rings) {
      const row = [];
      for (let s = 0; s < cols; s++) {
        const u = s / seg, a = from + (to - from) * u;
        const p = [cx + Math.sin(a) * rx * wide, y, cz + Math.cos(a) * rz];
        if (shape) shape(p, a, y);
        row.push(this.vert(p[0], p[1], p[2], closed ? u : a / (Math.PI * 2) + 0.5, v, chain, w, slot, vis));
      }
      start.push(row);
    }
    for (let r = 0; r + 1 < rings.length; r++) {
      if (rings[r][0] === rings[r + 1][0] && rings[r][5] !== rings[r + 1][5]) continue;
      for (let s = 0; s < seg; s++) {
        const a = start[r][s], b = start[r][(s + 1) % cols], c = start[r + 1][(s + 1) % cols], d = start[r + 1][s];
        this.idx.push(a, b, c, a, c, d);
      }
    }
    if (capTop) {
      const t = start[start.length - 1];
      for (let s = 1; s + 1 < seg; s++) this.idx.push(t[0], t[s], t[s + 1]);
    }
    if (apex) {
      const last = rings[rings.length - 1], t = start[start.length - 1], tip = this.vert(cx, apex, last[3] || 0, 0.5, 1, chain, last[4] || 0, last[5] || 0, vis);
      for (let s = 0; s < seg; s++) this.idx.push(t[s], t[(s + 1) % cols], tip);
    }
    if (capBottom) {
      const b = start[0];
      for (let s = 1; s + 1 < seg; s++) this.idx.push(b[0], b[s + 1], b[s]);
    }
  }

  /** faces: string of the sides to draw, from "xXyYzZ" (lower case = negative side). */
  box(cx, cy, cz, w, h, d, { chain, slot, vis = 0, bw = 0, tilt = 0, faces = "xXyYzZ" }) {
    const c = Math.cos(tilt), s = Math.sin(tilt), x = w / 2, y = h / 2, z = d / 2;
    const q = {
      Z: [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]], z: [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]],
      X: [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]], x: [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]],
      Y: [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]], y: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]],
    };
    for (const f of faces) {
      this.g++;
      const v = q[f].map((p, k) => this.vert(cx + p[0], cy + p[1] * c - p[2] * s, cz + p[1] * s + p[2] * c, k === 1 || k === 2 ? 1 : 0, k > 1 ? 1 : 0, chain, bw, slot, vis));
      this.idx.push(v[0], v[1], v[2], v[0], v[2], v[3]);
    }
  }

  /** Grid patch from a function (a, b in 0..1) -> [x, y, z]; flip turns the other side out. */
  patch(na, nb, fn, { chain, slot, vis = 0, bw = 0, flip = false }) {
    this.g++;
    const at = [];
    for (let b = 0; b <= nb; b++) for (let a = 0; a <= na; a++) {
      const p = fn(a / na, b / nb);
      at.push(this.vert(p[0], p[1], p[2], a / na, b / nb, chain, p[3] ?? bw, slot, vis));
    }
    for (let b = 0; b < nb; b++) for (let a = 0; a < na; a++) {
      const i = b * (na + 1) + a, v = [at[i], at[i + 1], at[i + na + 2], at[i + na + 1]];
      if (flip) this.idx.push(v[0], v[2], v[1], v[0], v[3], v[2]);
      else this.idx.push(v[0], v[1], v[2], v[0], v[2], v[3]);
    }
  }

  build() {
    // Smooth normals inside each part; seams and colour edges share their normal.
    const n = this.grp.length, P = this.pos, acc = new Map(), nrm = new Float32Array(n * 3);
    const key = (i) => `${this.grp[i]}|${Math.round(P[i * 3] * 2e4)}|${Math.round(P[i * 3 + 1] * 2e4)}|${Math.round(P[i * 3 + 2] * 2e4)}`;
    const keys = Array.from({ length: n }, (_, i) => key(i));
    for (let t = 0; t < this.idx.length; t += 3) {
      const [a, b, c] = [this.idx[t], this.idx[t + 1], this.idx[t + 2]];
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
      const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const i of [a, b, c]) {
        const e = acc.get(keys[i]);
        if (e) { e[0] += x; e[1] += y; e[2] += z; } else acc.set(keys[i], [x, y, z]);
      }
    }
    for (let i = 0; i < n; i++) {
      const e = acc.get(keys[i]) || [0, 1, 0], l = Math.hypot(e[0], e[1], e[2]) || 1;
      nrm[i * 3] = e[0] / l; nrm[i * 3 + 1] = e[1] / l; nrm[i * 3 + 2] = e[2] / l;
    }
    return {
      position: new THREE.BufferAttribute(new Float32Array(P), 3),
      normal: new THREE.BufferAttribute(nrm, 3),
      aUv: new THREE.BufferAttribute(new Float32Array(this.uv), 2),
      aPart: new THREE.BufferAttribute(new Float32Array(this.part), 4),
      index: new THREE.BufferAttribute(new Uint16Array(this.idx), 1),
      triangles: this.idx.length / 3,
    };
  }
}

const HAND_Y = -(UARM + FARM + 0.045);

// Both snacks read as a small silhouette in the middle rows. Only the
// close pool carries a separate folded paper sleeve, filling and straw.
function distantCup() {
  const b = new BodyBuilder(), S = SL;
  b.tube([[-0.061, 0.028, 0.028, 0, 1, S.CUP], [0.084, 0.037, 0.037, 0, 1, S.CUP]], 4, { chain: CH.ARM_R, vis: VIS.CUP, capTop: true });
  return b.build();
}

function concessions() {
  const b = new BodyBuilder();
  const prop = { chain: CH.ARM_R, vis: VIS.CUP };
  const ring = (y, r, slot, z = 0, depth = r) => [y, r, depth, z, 1, slot];
  b.tube([ring(-0.064, 0.033, SL.CUP), ring(0.038, 0.040, SL.CUP),
    ring(0.038, 0.040, SL.PAPER), ring(0.046, 0.041, SL.PAPER)], 10,
    { ...prop, capBottom: true });
  b.tube([ring(0.046, 0.041, SL.LID), ring(0.071, 0.042, SL.LID),
    ring(0.071, 0.044, SL.LID), ring(0.078, 0.044, SL.LID)], 10, { ...prop, capTop: true });
  b.tube([ring(0.077, 0.0035, SL.STRAW), ring(0.157, 0.0035, SL.STRAW)], 5, prop);
  // A flat seam at the base, a grip around the middle and two uneven
  // corners turned back to expose the bun above the paper.
  const fold = (p, a, y) => {
    if (y < -0.06) p[2] *= 0.22;
    if (y > 0.02) p[1] += 0.013 * Math.abs(Math.sin(a)) - 0.008 * Math.cos(a);
  };
  b.tube([ring(-0.075, 0.032, SL.WRAP), ring(-0.034, 0.036, SL.WRAP, 0, 0.033),
    ring(0.025, 0.041, SL.WRAP, 0, 0.037), ring(0.028, 0.043, SL.WRAP, 0, 0.039),
    ring(0.038, 0.044, SL.WRAP, 0, 0.040)], 8, { ...prop, shape: fold, capBottom: true });
  for (const side of [-1, 1]) {
    b.tube([ring(0.017, 0.013, SL.BUN, 0, 0.021), ring(0.090, 0.017, SL.BUN, 0, 0.030),
      ring(0.106, 0.012, SL.BUN, 0, 0.021), ring(0.110, 0.005, SL.BUN, 0, 0.009)],
      6, { ...prop, capTop: true, cx: side * 0.017 });
  }
  b.tube([ring(0.018, 0.016, SL.LINK, 0.016), ring(0.105, 0.015, SL.LINK, 0.013),
    ring(0.114, 0.009, SL.LINK, 0.008)], 6, { ...prop, capTop: true });
  b.patch(2, 4, (a, r) => [0.008 * Math.cos(10 * r) + (a - 0.5) * 0.004,
    0.048 + r * 0.050, 0.032 - 0.003 * r], { ...prop, bw: 1, slot: SL.MUSTARD });
  return b.build();
}

/** Near body includes hats, glasses, ear defenders, phones, concessions and a seat. */
function buildNearBody() {
  const b = new BodyBuilder(), S = SL;
  b.tube([
    [-0.135, 0.095, 0.085, 0, 0, S.THIGH], [-0.08, 0.158, 0.116, -0.012, 0, S.THIGH], [-0.02, 0.164, 0.119, -0.008, 0, S.THIGH],
    [-0.02, 0.172, 0.127, -0.006, 0, S.SHIRT, 0], [0.05, 0.158, 0.119, 0, 0.35, S.SHIRT, 0.14], [0.13, 0.151, 0.113, 0.002, 0.85, S.SHIRT, 0.31],
    [0.24, 0.163, 0.122, 0.006, 1, S.SHIRT, 0.54], [0.33, 0.184, 0.124, 0.004, 1, S.SHIRT, 0.73], [0.415, 0.204, 0.098, -0.004, 1, S.SHIRT, 0.88],
    [0.460, 0.146, 0.074, -0.010, 1, S.SHIRT, 0.96], [0.486, 0.063, 0.060, -0.006, 1, S.SHIRT, 1],
  ], 10, { chain: CH.TORSO, seam: true });
  b.tube([[-0.05, 0.057, 0.058, -0.008, 0, S.SKIN], [0.06, 0.050, 0.053, 0.004, 0.7, S.SKIN]], 6, { chain: CH.HEAD });
  // Skull and face; the front column makes the nose, brow and chin.
  b.tube([
    [0.034, 0.026, 0.030, 0.034, 1, S.HEAD, 0], [0.052, 0.050, 0.060, 0.026, 1, S.HEAD, 0.08], [0.088, 0.066, 0.080, 0.016, 1, S.HEAD, 0.24],
    [0.126, 0.073, 0.090, 0.010, 1, S.HEAD, 0.41], [0.166, 0.075, 0.095, 0.006, 1, S.HEAD, 0.59], [0.206, 0.070, 0.089, 0.002, 1, S.HEAD, 0.77],
    [0.240, 0.048, 0.062, 0, 1, S.HEAD, 0.92],
  ], 10, {
    chain: CH.HEAD, seam: true, apex: 0.258,
    shape: (p, a, y) => { if (Math.abs(a) < 0.1) p[2] += y > 0.08 && y < 0.10 ? 0.017 : y > 0.12 && y < 0.13 ? 0.006 : 0; },
  });
  const edge = (a) => 0.150 + 0.046 * Math.cos(a) - 0.010 * Math.cos(2 * a);
  b.tube([[0, 0.082, 0.102, 0.004, 1, S.HAT, 0], [0.216, 0.078, 0.097, 0.001, 1, S.HAT, 0.5], [0.252, 0.047, 0.060, 0, 1, S.HAT, 0.85], [0.264, 0.012, 0.015, 0, 1, S.HAT, 1]], 10,
    { chain: CH.HEAD, vis: VIS.DOME, capTop: true, shape: (p, a, y) => { if (y === 0) p[1] = edge(a); } });
  const visor = (up) => (a, r) => { const t = (a - 0.5) * 1.9; return [Math.sin(t) * (0.074 + 0.012 * r), 0.196 - 0.026 * r - 0.010 * Math.abs(t) - (up ? 0 : 0.005), 0.012 + Math.cos(t) * (0.090 + 0.078 * r)]; };
  b.patch(4, 1, visor(true), { chain: CH.HEAD, bw: 1, slot: S.TRIM, vis: VIS.VISOR, flip: true });
  b.patch(4, 1, visor(false), { chain: CH.HEAD, bw: 1, slot: S.DARK, vis: VIS.VISOR });
  const brim = (a, r) => { const t = a * Math.PI * 2; return [Math.sin(t) * (0.076 + 0.062 * r), 0.184 - 0.030 * r, Math.cos(t) * (0.094 + 0.058 * r)]; };
  b.patch(8, 1, brim, { chain: CH.HEAD, bw: 1, slot: S.HAT, vis: VIS.BRIM, flip: true });
  b.tube([[-0.085, 0.074, 0.050, -0.040, 0.45, S.HAIR, 0], [0.02, 0.080, 0.080, -0.018, 0.85, S.HAIR, 0.3], [0.10, 0.083, 0.098, -0.002, 1, S.HAIR, 0.6], [0.19, 0.082, 0.101, 0.002, 1, S.HAIR, 0.9]], 6,
    { chain: CH.HEAD, vis: VIS.LONG_HAIR, from: Math.PI * 0.40, to: Math.PI * 1.60 });
  for (const s of [-1, 1]) b.tube([[0.121, 0.080, 0.100, 0.010, 1, S.GLASS], [0.146, 0.081, 0.102, 0.008, 1, S.GLASS]], 2, { chain: CH.HEAD, vis: VIS.GLASSES, from: s < 0 ? -0.80 : 0.13, to: s < 0 ? -0.13 : 0.80 });
  b.tube([[0.138, 0.080, 0.100, 0.0085, 1, S.GLASS], [0.146, 0.081, 0.102, 0.008, 1, S.GLASS]], 4, { chain: CH.HEAD, vis: VIS.GLASSES, from: -1.45, to: 1.45 });
  for (const s of [-1, 1]) b.box(s * 0.086, 0.128, -0.002, 0.034, 0.068, 0.054, { chain: CH.HEAD, bw: 1, slot: S.TRIM, vis: VIS.EARS, faces: s > 0 ? "XyYzZ" : "xyYzZ" });
  b.patch(6, 1, (a, r) => { const t = (a - 0.5) * Math.PI; return [Math.sin(t) * 0.094, 0.165 + Math.cos(t) * 0.112, (r - 0.5) * 0.030]; }, { chain: CH.HEAD, bw: 1, slot: S.DARK, vis: VIS.EARS, flip: true });
  for (const chain of [CH.ARM_L, CH.ARM_R]) {
    b.tube([
      [-0.675, 0.014, 0.024, 0.004, 1, S.HAND], [-0.615, 0.024, 0.043, 0.006, 1, S.HAND], [-0.565, 0.023, 0.028, 0, 1, S.HAND],
      [-0.565, 0.027, 0.030, 0, 1, S.FOREARM], [-0.42, 0.038, 0.041, 0, 1, S.FOREARM], [-0.305, 0.041, 0.043, 0, 0.78, S.FOREARM],
      [-0.255, 0.042, 0.045, 0, 0.22, S.FOREARM], [-0.165, 0.045, 0.048, 0, 0, S.FOREARM],
      [-0.165, 0.051, 0.055, 0, 0, S.SLEEVE], [-0.050, 0.055, 0.061, 0, 0, S.SLEEVE], [-0.008, 0.045, 0.054, -0.001, 0, S.SLEEVE], [0.018, 0.022, 0.030, -0.002, 0, S.SLEEVE],
    ], 6, { chain, capTop: true, capBottom: true });
  }
  for (const chain of [CH.LEG_L, CH.LEG_R]) {
    b.tube([
      [-0.815, 0.041, 0.046, 0, 1, S.SHIN], [-0.63, 0.053, 0.060, -0.008, 1, S.SHIN], [-0.445, 0.054, 0.058, 0.002, 0.8, S.SHIN], [-0.345, 0.062, 0.066, 0.004, 0.2, S.SHIN],
      [-0.345, 0.066, 0.070, 0.004, 0.2, S.THIGH], [-0.18, 0.078, 0.082, 0, 0, S.THIGH], [0.02, 0.084, 0.092, 0, 0, S.THIGH],
    ], 6, { chain, capTop: true });
  }
  for (const chain of [CH.FOOT_L, CH.FOOT_R]) {
    b.g++;
    const rows = [[-0.075, 0.034, 0.005], [0.02, 0.044, 0.034], [0.12, 0.048, -0.022], [0.185, 0.034, -0.038]].map(([z, w, h]) =>
      [[-w, -0.07], [-w * 0.86, h], [w * 0.86, h], [w, -0.07]].map(([x, y]) => b.vert(x, y, z, 0, 0, chain, 1, S.SHOE, 0)));
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) {
      const p = rows[r], q = rows[r + 1];
      b.idx.push(p[k], q[k], q[k + 1], p[k], q[k + 1], p[k + 1]);
    }
    for (const [r, f] of [[rows[0], 1], [rows[3], 0]]) f ? b.idx.push(r[0], r[1], r[2], r[0], r[2], r[3]) : b.idx.push(r[0], r[2], r[1], r[0], r[3], r[2]);
  }
  b.box(0, HAND_Y - 0.055, 0.030, 0.076, 0.150, 0.010, { chain: CH.ARM_R, bw: 1, slot: S.PHONE, vis: VIS.PHONE, faces: "xXyYZ" });
  b.box(0.022, HAND_Y + 0.004, 0.035, 0.020, 0.022, 0.003, { chain: CH.ARM_R, bw: 1, slot: S.DARK, vis: VIS.PHONE, faces: "Z" });
  b.box(0.022, HAND_Y + 0.005, 0.0367, 0.012, 0.012, 0.001, { chain: CH.ARM_R, bw: 1, slot: S.STEEL, vis: VIS.PHONE, faces: "Z" });
  b.box(0, HAND_Y - 0.055, 0.0245, 0.070, 0.140, 0.001, { chain: CH.ARM_R, bw: 1, slot: S.SCREEN, vis: VIS.PHONE, faces: "z" });
  seatShell(b, true);
  return b.build();
}

/** Moulded tip-up seat bolted to the tread. Front is +Z, the origin is the seat centre on the tread. */
function seatShell(b, near) {
  const o = { chain: CH.SEAT, vis: VIS.SEAT, slot: SL.SEAT };
  if (!near) {
    b.patch(1, 1, (a, r) => [(a - 0.5) * 0.45, 0.43 + r * 0.43, -0.17 - r * 0.07], o);
    b.patch(1, 1, (a, r) => [(a - 0.5) * 0.45, 0.43, PAN_LIP - r * (PAN_LIP + 0.18)], o);
    b.patch(1, 1, (a, r) => [(a - 0.5) * 0.34, 0.06 + r * 0.36, 0.06], { ...o, slot: SL.DARK });
    return;
  }
  const back = (a, r) => { const x = (a - 0.5) * 2; return [x * 0.225 * (1 - 0.16 * r * r), 0.43 + r * 0.44, -0.175 - r * 0.075 + x * x * 0.035]; };
  b.patch(3, 2, back, o);
  b.patch(3, 1, (a, r) => { const x = (a - 0.5) * 2; return [x * 0.225, 0.435 + x * x * 0.022 - (r < 0.5 ? 0.012 : 0), PAN_LIP - r * (PAN_LIP + 0.18)]; }, o);
  b.box(0, 0.408, (PAN_LIP - 0.18) / 2, 0.43, 0.030, PAN_LIP + 0.174, { ...o, faces: "xXyZ" });
  for (const s of [-1, 1]) b.box(s * 0.16, 0.20, -0.06, 0.045, 0.40, 0.070, { ...o, slot: SL.DARK, faces: "xXZz" });
}

/** Middle body: same skeleton, about 175 triangles. */
function buildMidBody() {
  const b = new BodyBuilder(), S = SL;
  b.tube([
    [-0.12, 0.120, 0.095, 0, 0, S.THIGH], [-0.02, 0.166, 0.120, -0.006, 0, S.THIGH],
    [-0.02, 0.174, 0.128, -0.006, 0, S.SHIRT, 0], [0.13, 0.154, 0.116, 0.002, 0.85, S.SHIRT, 0.31], [0.400, 0.206, 0.112, 0.002, 1, S.SHIRT, 0.85], [0.480, 0.088, 0.070, -0.006, 1, S.SHIRT, 1],
  ], 6, { chain: CH.TORSO, seam: true, capTop: true });
  b.tube([[-0.03, 0.050, 0.054, 0.004, 0.6, S.HEAD, 0.05], [0.075, 0.066, 0.082, 0.018, 1, S.HEAD, 0.18], [0.200, 0.076, 0.095, 0.003, 1, S.HEAD, 0.74]], 6, { chain: CH.HEAD, seam: true });
  b.tube([[0, 0.086, 0.106, 0.004, 1, S.HAT, 0], [0.226, 0.073, 0.092, 0, 1, S.HAT, 0.5]], 6,
    { chain: CH.HEAD, vis: VIS.CROWN, apex: 0.270, shape: (p, a, y) => { if (y === 0) p[1] = 0.150 + 0.044 * Math.cos(a); } });
  b.patch(1, 1, (a, r) => [(a - 0.5) * (0.150 - 0.03 * r), 0.190 - 0.026 * r, 0.090 + 0.085 * r], { chain: CH.HEAD, bw: 1, slot: S.TRIM, vis: VIS.VISOR, flip: true });
  b.patch(5, 1, (a, r) => { const t = a * Math.PI * 2; return [Math.sin(t) * (0.076 + 0.062 * r), 0.186 - 0.030 * r, Math.cos(t) * (0.094 + 0.058 * r)]; }, { chain: CH.HEAD, bw: 1, slot: S.HAT, vis: VIS.BRIM, flip: true });
  b.tube([[-0.080, 0.074, 0.052, -0.040, 0.45, S.HAIR], [0.18, 0.085, 0.104, 0.002, 1, S.HAIR]], 3, { chain: CH.HEAD, vis: VIS.LONG_HAIR, from: Math.PI * 0.42, to: Math.PI * 1.58 });
  for (const chain of [CH.ARM_L, CH.ARM_R]) {
    b.tube([[-0.660, 0.022, 0.032, 0, 1, S.FOREARM], [-0.29, 0.046, 0.048, 0, 0.5, S.FOREARM], [-0.29, 0.051, 0.054, 0, 0.5, S.SLEEVE], [0.000, 0.058, 0.064, 0, 0, S.SLEEVE]], 3, { chain, capTop: true, capBottom: true });
  }
  for (const chain of [CH.LEG_L, CH.LEG_R]) {
    b.tube([[-0.82, 0.046, 0.052, 0, 1, S.SHIN], [-0.39, 0.066, 0.070, 0, 0.5, S.SHIN], [-0.39, 0.068, 0.072, 0, 0.5, S.THIGH], [0.02, 0.090, 0.098, 0, 0, S.THIGH]], 3, { chain, from: -Math.PI + 0.001, to: Math.PI - 0.001 + 0.01, seam: true });
  }
  for (const chain of [CH.FOOT_L, CH.FOOT_R]) {
    b.g++;
    const o = [chain, 1, S.SHOE, 0];
    const v = [[-0.042, -0.07, -0.07], [0.042, -0.07, -0.07], [0.046, -0.07, 0.18], [-0.046, -0.07, 0.18], [0, 0.03, 0.0]].map((p) => b.vert(...p, 0, 0, ...o));
    b.idx.push(v[2], v[4], v[3], v[1], v[4], v[2], v[3], v[4], v[0], v[0], v[4], v[1]);
  }
  b.box(0, HAND_Y - 0.055, 0.030, 0.076, 0.150, 0.012, { chain: CH.ARM_R, bw: 1, slot: S.PHONE, vis: VIS.PHONE, faces: "Z" });

  seatShell(b, false);
  return b.build();
}

/**
 * Far body: flat ribbons between joints that the vertex shader turns toward the camera.
 * position = (half width, joint number, 0). The first 6 triangles (torso, face) or 10 (hat, seat) are enough beyond ~150 m.
 */
function buildFarBody() {
  const b = new BodyBuilder(), S = SL;
  const ribbon = (chain, joints, vis = 0) => {
    b.g++;
    const rows = joints.map(([j, w, slot]) => [b.vert(-w, j, 0, 0, 0, chain, 0, slot, vis), b.vert(w, j, 0, 1, 0, chain, 0, slot, vis)]);
    for (let r = 0; r + 1 < rows.length; r++) {
      if (joints[r][0] === joints[r + 1][0]) continue;
      const [a, c] = [rows[r], rows[r + 1]];
      b.idx.push(a[0], a[1], c[1], a[0], c[1], c[0]);
    }
  };
  ribbon(CH.TORSO, [[0, 0.158, S.SHIRT], [1, 0.212, S.SHIRT], [2, 0.080, S.SHIRT]]);
  ribbon(CH.HEAD, [[0, 0.066, S.SKIN], [1, 0.088, S.SKIN], [1, 0.088, S.HAT], [2, 0.058, S.HAT]]);
  seatFar(b);
  ribbon(CH.LEG_L, [[2, 0.075, S.SHOE], [1, 0.135, S.THIGH], [0, 0.155, S.THIGH]]);
  ribbon(CH.ARM_L, [[2, 0.030, S.FOREARM], [1, 0.045, S.SLEEVE], [0, 0.056, S.SLEEVE]]);
  ribbon(CH.ARM_R, [[2, 0.030, S.FOREARM], [1, 0.045, S.SLEEVE], [0, 0.056, S.SLEEVE]]);
  return b.build();
}
/** One quad on the ground, stretched away from the sun by the vertex shader: x across, y along the shadow. */
function buildShade() {
  const b = new BodyBuilder();
  b.patch(1, 1, (a, r) => [a * 2 - 1, r, 0], { chain: 0, slot: SL.DARK });
  return b.build();
}
function seatFar(b) {
  const o = { chain: CH.SEAT, vis: VIS.SEAT, slot: SL.SEAT };
  b.patch(1, 1, (a, r) => [(a - 0.5) * 0.46, 0.40 + r * 0.46, 0.0 - r * 0.24], o);
}

const PROP_GEOS = {
  flag() {
    const b = new BodyBuilder();
    b.tube([[-0.16, 0.011, 0.011, 0, 1, SL.STEEL], [1.18, 0.008, 0.008, 0, 1, SL.STEEL]], 3, { chain: CH.FLAG, vis: VIS.PROP });
    b.patch(7, 3, (a, r) => [a * 0.92, 0.62 + r * 0.55, 0], { chain: CH.FLAG, bw: 1, slot: SL.CLOTH, vis: VIS.PROP });
    return b.build();
  },
  banner() {
    const b = new BodyBuilder();
    // Each half has three intervals of free cloth and two between the
    // carrier's hands. Bake the signed palm weights in the blend channel.
    b.patch(10, 2, (a, r) => {
      const col = Math.round(a * 10) - 5, span = Math.max(-1, Math.min(1, col / 3));
      const weight = col - 4 * span;
      return [span * BANNER_HALF + weight * PALM_SPAN, -r * 0.58, 0, weight];
    }, { chain: CH.BANNER, slot: SL.BANNER, vis: VIS.PROP, flip: true });
    return b.build();
  },
  umbrella() {
    const b = new BodyBuilder(), o = { chain: CH.CANOPY, vis: VIS.PROP };
    for (let k = 0; k < 8; k++) {
      const gore = (a, r) => { const t = (k + a) * Math.PI / 4, q = 0.56 * r; return [Math.sin(t) * q, 0.21 * (1 - r * r), Math.cos(t) * q]; };
      b.patch(1, 2, gore, { ...o, bw: 1, slot: k & 1 ? SL.GORE : SL.CLOTH, flip: true });
    }
    b.tube([[-0.62, 0.009, 0.009, 0, 0, SL.DARK], [0.24, 0.009, 0.009, 0, 0, SL.DARK]], 3, o);
    return b.build();
  },
  wheelchair() {
    const b = new BodyBuilder(), o = { chain: CH.CHAIR, vis: VIS.PROP };
    for (const s of [-1, 1]) {
      // Real tyre and handrim cross sections stay visible head-on.
      const rim = (x, radius, width, slot) => b.patch(32, 6, (a, r) => {
        const t = a * Math.PI * 2, u = r * Math.PI * 2, d = radius + width * Math.cos(u);
        return [s * (x + width * Math.sin(u)), 0.305 + d * Math.cos(t), -0.10 + d * Math.sin(t)];
      }, { ...o, slot, flip: s < 0 });
      rim(0.285, 0.285, 0.020, SL.DARK);
      rim(0.285, 0.266, 0.007, SL.STEEL);
      rim(0.318, 0.242, 0.010, SL.HANDRIM);
      b.tube([[0.0, 0.036, 0.036, 0, 0, SL.DARK], [0.046, 0.034, 0.034, 0, 0, SL.DARK]], 10, {
        ...o, capTop: true, capBottom: true, shape: (p, _a, y) => {
          const x = p[0]; p[0] = s * 0.285 + y - 0.023; p[1] = 0.305 - x; p[2] -= 0.10;
        },
      });
      for (let k = 0; k < 6; k++) {
        const t = k * Math.PI / 6 + 0.3, cs = Math.cos(t), sn = Math.sin(t);
        b.tube([-0.267, 0.267].map(y => [y, 0.0025, 0.0025, 0, 0, SL.SPOKE]), 4, {
          ...o, shape: (p, _a, y) => {
            const q = p[2];
            p[0] += s * 0.285;
            p[1] = 0.305 + cs * y - sn * q;
            p[2] = -0.10 + sn * y + cs * q;
          },
        });
        if (k % 2) continue;
        // A bent bracket joins each end of the spoke to the smaller push rim.
        for (const f of [-1, 1]) b.tube([0, 1].map(y => [y, 0.006, 0.006, 0, 0, SL.SPOKE]), 4, {
          ...o, shape: (p, _a, y) => {
            const q = p[2], r = f * (0.275 - 0.033 * y) - p[0] * s;
            p[0] = s * (0.285 + 0.033 * y);
            p[1] = 0.305 + cs * r - sn * q;
            p[2] = -0.10 + sn * r + cs * q;
          },
        });
      }
      // Front fork, footplate supports and axle tie the casters
      // and drive wheels back to the frame under the cushion.
      b.tube([[0.0, 0.053, 0.053, 0, 0, SL.DARK], [0.024, 0.053, 0.053, 0, 0, SL.DARK]], 10, {
        ...o, capTop: true, capBottom: true, shape: (p, _a, y) => {
          const x = p[0]; p[0] = s * 0.211 + y - 0.012; p[1] = 0.054 - x; p[2] += 0.23;
        },
      });
      const frame = { ...o, slot: SL.STEEL };
      b.box(s * 0.231, 0.111, 0.23, 0.018, 0.134, 0.026, frame);
      b.box(s * 0.225, 0.412, 0.205, 0.022, 0.53, 0.022, { ...frame, tilt: -0.094 });
      b.box(s * 0.225, 0.312, 0.015, 0.024, 0.025, 0.405, frame);
      b.box(s * 0.20, 0.202, 0.245, 0.019, 0.25, 0.019, { ...frame, tilt: -0.42 });
      b.box(s * 0.22, 0.442, 0.0, 0.026, 0.026, 0.43, frame);
      b.box(s * 0.230, 0.69, 0.032, 0.048, 0.030, 0.36, { ...o, slot: SL.DARK });
      b.box(s * 0.225, 0.62, -0.198, 0.022, 0.64, 0.024, frame);
      b.box(s * 0.225, 0.936, -0.261, 0.030, 0.030, 0.136, { ...o, slot: SL.DARK });
    }
    b.box(0, 0.305, -0.10, 0.59, 0.031, 0.03, { ...o, slot: SL.STEEL });
    b.box(0, 0.455, 0.0, 0.44, 0.045, 0.40, { ...o, slot: SL.CLOTH });
    b.box(0, 0.70, -0.20, 0.44, 0.42, 0.025, { ...o, slot: SL.CLOTH, tilt: -0.08 });
    b.box(0, 0.091, 0.385, 0.414, 0.018, 0.25, { ...o, slot: SL.STEEL, faces: "YZz" });
    return b.build();
  },
  blanket() {
    const b = new BodyBuilder();
    b.patch(3, 3, (a, r) => [(a - 0.5) * 1.75, 0.02, (0.5 - r) * 1.45], { chain: CH.BLANKET, slot: SL.CLOTH, vis: VIS.PROP });
    return b.build();
  },
};

// ---------------------------------------------------------------------------
// One cloth/face atlas for everybody. The channels are masks, not colours, so that one design
// can be worn in every team's colours: R = shade, G = second colour, B = white.
// ---------------------------------------------------------------------------
const ATLAS = 1024;
const SHIRT_DESIGNS = 16; // 4 x 4 cells of 256 x 128: u runs around the body (0.5 = chest), v from hem to collar

function shirtTexel(k, u, v, out) {
  const front = Math.abs(u - 0.5), back = 0.5 - front;
  const a = u * Math.PI * 2;
  // Folds: long soft creases that gather at the waist.
  let r = 0.93 + 0.045 * Math.sin(a * 7 + Math.sin(v * 9 + k) * 1.6) * (1 - v * 0.6) + 0.02 * Math.sin(a * 19 + v * 23);
  let g = 0, b = 0;
  if (v < 0.045) r *= 0.86;                       // hem
  const collar = v > 0.93;
  const box = (cx, cy, w, h) => Math.abs(u - cx) < w && Math.abs(v - cy) < h;
  switch (k) {
    case 0: if (collar) g = 1; if (box(0.585, 0.72, 0.022, 0.028)) b = 1; break;
    case 1: if (v > 0.50 && v < 0.68) g = 1; if (Math.abs(v - 0.50) < 0.012 || Math.abs(v - 0.68) < 0.012) b = 1; if (front < 0.085 && Math.abs(v - 0.59) < 0.035) b = 1; break;
    case 2: if (v > 0.74 - 0.12 * Math.cos(a * 2)) g = 1; if (back < 0.055 && v > 0.28 && v < 0.60 && !(back < 0.028 && v > 0.36 && v < 0.52)) b = 1; break;
    case 3: if (u > 0.5) g = 1; if (front < 0.008 || back < 0.008) r *= 0.8; break;
    case 4: if (front > 0.17 && front < 0.33) g = 1; if (Math.abs(front - 0.17) < 0.006) b = 1; if (front < 0.06 && Math.abs(v - 0.66) < 0.05) b = 1; break;
    case 5: if ((v * 7) % 1 > 0.5) g = 1; break;
    case 6: if (front < 0.012) r *= 0.80; if (front < 0.012 && (v * 8) % 1 < 0.16) b = 1; if (collar) r *= 0.9; if (Math.abs(u - 0.60) < 0.04 && Math.abs(v - 0.68) < 0.07) r *= 0.90; break;
    case 7: { const p = (u * 22) % 1 < 0.42 ? 0.5 : 0, q = (v * 9) % 1 < 0.42 ? 0.5 : 0; g = p + q; if ((u * 22) % 1 > 0.94 || (v * 9) % 1 > 0.92) b = 0.5; break; }
    case 8: if (box(0.5, 0.20, 0.12, 0.13)) r *= v < 0.075 || v > 0.315 ? 0.72 : 0.92; if (Math.abs(front - 0.028) < 0.006 && v > 0.70) b = 1; if (collar) r *= 0.75; break;
    case 9: if (front < 0.010) { r *= 0.6; } if (Math.abs(front - 0.15) < 0.008) b = 1; if (front > 0.15) g = 1; if (box(0.60, 0.70, 0.028, 0.03)) b = 1; break;
    case 10: { const d = Math.hypot((u - 0.5) * 2.0, (v - 0.60) * 1.15); if (d < 0.155) g = 1; if (d < 0.155 && Math.abs((u - 0.5) * 2 + (v - 0.6)) < 0.035) b = 1; if (Math.abs(d - 0.170) < 0.010) b = 1; break; }
    case 11: { const d = (v - 0.55) - (u - 0.5) * 2.2 * (u < 0.75 && u > 0.25 ? 1 : -1); if (Math.abs(d) < 0.10) g = 1; if (Math.abs(Math.abs(d) - 0.12) < 0.016) b = 1; break; }
    case 12: if (v > 0.44 && v < 0.62) { const c = (Math.floor(u * 28) + Math.floor((v - 0.44) / 0.06)) & 1; if (c) b = 1; else r *= 0.18; } break;
    case 13: if ((u * 26) % 1 < 0.12) b = 0.8; break;
    case 14: { const w = Math.sin(a * 3 + 1.3) * Math.sin(v * 13 + a) + Math.sin(a * 5 - v * 11); if (w > 0.75) g = 1; else if (w < -1.15) b = 0.9; break; }
    default: if (box(0.5, 0.64, 0.13, 0.055)) b = 1; if (box(0.5, 0.64, 0.105, 0.028)) { b = 0; g = 1; } if (box(0, 0.70, 0.12, 0.05) || box(1, 0.70, 0.12, 0.05)) b = 1; break;
  }
  if (g > 0 && b >= 1) g = 0;
  out[0] = r; out[1] = g; out[2] = b;
}

/** u around the head (0.5 = nose, 0.5 + = left), v chin to crown. G = hair colour, B = white of the eyes. */
function headTexel(k, u, v, out) {
  const s = u - 0.5, f = Math.abs(s);
  let r = 0.96, g = 0, b = 0;
  const e = (x, y, w, h) => { const q = ((f - x) / w) ** 2 + ((v - y) / h) ** 2; return q; };
  // Hair line: high over the forehead, sideburns, down to the neck behind.
  const line = f < 0.13 ? 0.82 : f < 0.20 ? 0.82 - (f - 0.13) * 5.4 : f < 0.235 ? 0.44 : 0.10;
  if (v > line) { g = 1; r = 0.86 + 0.14 * Math.sin(u * 160 + v * 9) * 0.6; }
  else {
    if (e(0.062, 0.535, 0.040, 0.045) < 1) r *= 0.80;                                // eye socket
    if (e(0.060, 0.520, 0.021, 0.022) < 1) { b = 0.85; r = 0.95; }
    if (e(0.060, 0.520, 0.010, 0.020) < 1) { b = 0; r = 0.10; }
    if (Math.abs(v - 0.605 + (f - 0.06) * 0.5) < 0.018 && f > 0.026 && f < 0.098) { g = 0.85; r = 0.8; }  // brow
    if (e(0.0, 0.33, 0.030, 0.022) < 1) r *= 0.72;                                   // under the nose
    if (e(0.0, 0.235, 0.046, 0.024) < 1) { r *= 0.62; }                               // mouth
    if (e(0.0, 0.235, 0.034, 0.008) < 1) { r *= 0.55; }
    if (e(0.235, 0.47, 0.022, 0.10) < 1) r *= 0.82;                                  // ear
    if (e(0.115, 0.36, 0.055, 0.09) < 1) r *= 1.04;                                  // cheek
    if (v < 0.10) r *= 0.80;
    if (k === 1 && v < 0.40 && f < 0.215 && v < 0.20 + f * 1.4 + (f < 0.05 ? 0.10 : 0) && e(0, 0.235, 0.05, 0.03) > 1) { g = 0.72; r *= 0.9; }  // beard
  }
  out[0] = Math.min(1, r); out[1] = g; out[2] = b;
}

/**
 * Fan flags: a team's two colours and nothing else. Three level stripes, a cross or a disc on a plain field are
 * left out on purpose: in black, white and red they turn into political flags.
 */
export function flagTexel(k, u, v, out) {
  let g = 0;
  if (k === 0) g = (Math.floor(u * 6) + Math.floor(v * 4)) & 1;                                     // chequered
  else if (k === 1) { const c = (u + 1.1 - Math.abs(v - 0.5) * 0.9) * 2.6; g = c - Math.floor(c) < 0.42 ? 1 : 0; } // arrows that fly with the cloth
  else if (k === 2) { const d = v - 0.5 + (u - 0.5) * 0.8; g = Math.abs(d + 0.10) < 0.12 || Math.abs(d - 0.18) < 0.05 ? 1 : 0; } // a wide and a narrow sash
  else if (v < 0.25 || v > 0.75) g = (Math.floor(u * 8) + Math.floor(v * 8)) & 1;                    // chequered edges
  out[0] = 0.92 + 0.08 * Math.sin(u * 40) * Math.sin(v * 31); out[1] = g; out[2] = 0;
}

// Each flag uses a 7×7 box filter. Its samples lie exactly one texel
// apart, so neighbouring boxes can reuse the same padded cloth.
function paintFlags(data) {
  const size = 128, radius = 3, side = size + 2 * radius;
  const red = new Float64Array(side * side), green = new Uint8Array(red.length), rgb = [0, 0, 0];
  const uv = (i) => Math.max(0.001, Math.min(0.999, (i - radius + 0.5) / size));
  for (let k = 0; k < 4; k++) {
    const x0 = 768 + (k & 1) * size, y0 = 512 + (k >> 1) * size;
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      flagTexel(k, uv(x), uv(y), rgb);
      red[y * side + x] = rgb[0]; green[y * side + x] = rgb[1];
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let r = 0, g = 0;
      for (let j = 0; j < 7; j++) {
        const row = (y + j) * side + x;
        for (let i = row; i < row + 7; i++) { r += red[i]; g += green[i]; }
      }
      const o = ((y0 + y) * ATLAS + x0 + x) * 4;
      data[o] = Math.round(255 * (r / 49)); data[o + 1] = Math.round(255 * (g / 49));
      data[o + 2] = 0; data[o + 3] = 255;
    }
  }
}

const BANNER_TEXT = ["COME ON!", "FULL THROTTLE", "WE LOVE RACING", "GO GO GO"];

/** Lettering for the banners; a plain striped cloth when there is no 2D canvas (tests, workers). */
function paintBanners(data) {
  let ctx = null, img = null;
  try {
    const c = document.createElement("canvas");
    c.width = ATLAS; c.height = 256;
    ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, ATLAS, 256);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let k = 0; k < 4; k++) {
      let px = 92;
      do { ctx.font = `900 ${px}px "Arial Black", Impact, sans-serif`; px -= 4; } while (px > 30 && ctx.measureText(BANNER_TEXT[k]).width > 450);
      ctx.fillText(BANNER_TEXT[k], (k % 2) * 512 + 256, (k >> 1) * 128 + 68);
    }
    img = ctx.getImageData(0, 0, ATLAS, 256).data;
  } catch { img = null; }
  for (let y = 0; y < 256; y++) for (let x = 0; x < ATLAS; x++) {
    const o = ((768 + y) * ATLAS + x) * 4, u = (x % 512) / 512, v = (y % 128) / 128;
    // Row 0 of the canvas is the top; the cloth's v grows downward in the same way.
    const ink = img ? img[(y * ATLAS + x) * 4] / 255 : 0;
    const edge = v < 0.07 || v > 0.93 || u < 0.012 || u > 0.988 ? 1 : 0;
    data[o] = 238; data[o + 1] = Math.round(255 * Math.max(ink, edge)); data[o + 2] = Math.round(255 * (1 - Math.max(ink, edge)));
    data[o + 3] = 255;
  }
}

let _atlas = null;
function crowdAtlas() {
  if (_atlas) return _atlas;
  const data = new Uint8Array(ATLAS * ATLAS * 4), t = [1, 0, 0];
  const cell = (x0, y0, w, h, fn, k) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      fn(k, (x + 0.5) / w, (y + 0.5) / h, t);
      const o = ((y0 + y) * ATLAS + x0 + x) * 4;
      data[o] = Math.round(255 * Math.min(1, t[0])); data[o + 1] = Math.round(255 * t[1]); data[o + 2] = Math.round(255 * t[2]); data[o + 3] = 255;
    }
  };
  for (let k = 0; k < SHIRT_DESIGNS; k++) cell((k & 3) * 256, (k >> 2) * 128, 256, 128, shirtTexel, k);
  cell(0, 512, 256, 256, headTexel, 0);
  cell(256, 512, 256, 256, headTexel, 1);
  cell(512, 512, 256, 128, (_k, _u, _v, o) => { o[0] = 1; o[1] = 0; o[2] = 0; }, 0);                       // plain
  cell(512, 640, 256, 128, (_k, u, v, o) => { o[0] = 0.80 + 0.20 * Math.sin(u * 190 + Math.sin(v * 7) * 2.5); o[1] = 0; o[2] = 0; }, 0); // hair
  paintFlags(data);
  paintBanners(data);
  const tex = new THREE.DataTexture(data, ATLAS, ATLAS, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = "Crowd atlas";
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  _atlas = tex;
  return tex;
}

// ---------------------------------------------------------------------------
// Rules shared with people drawn by other modules (walkers, campers)
// ---------------------------------------------------------------------------

/**
 * pars : paste after <common> in a vertex shader (call bind(shader) for the uniforms). Gives:
 *          vec4  crowdNearestCar(vec3 worldPos, float seed)  xyz = nearest car as this person sees it (delayed), w = distance
 *          vec3  crowdClearMove(vec3 worldPos, float seed, out float gone)  world offset that leaves the clear circles
 * clear: paste inside main() after <begin_vertex>, where `vec3 crowdWPos` (feet, world) and `float crowdSeed` exist.
 *          Declares `vec3 crowdMove` (add to the world position) and `float crowdGone` (1 = do not draw: scale to 0).
 */
export const CROWD_GLSL = Object.freeze({
  pars: /* glsl */ `
#ifndef CROWD_PARS
#define CROWD_PARS
${HAZARD_PARS}
uniform vec4 uCrowdCars[4];
uniform vec4 uCrowdCarVel[4];
uniform vec4 uCrowdClear[2];
uniform vec4 uCrowdLook;  // world point and sight range, independent of the local escape area
uniform vec4 uCrowdBeat;  // age, duration, signed strength, event seed
// A turn of the head precedes the hands. Friends notice one another, then react and
// sit back down in their own time. x: gaze, y: gesture, z: room for cheers, w: gesture choice.
vec4 crowdResponse(vec3 at, float seed, float friends, bool inStand, out vec3 action) {
  action = vec3(0.0);
  vec4 cue = uCrowdBeat;
  vec4 rest = vec4(0.0, 0.0, 1.0, 0.0);
  if (uCrowdLook.w <= 0.0) return rest;
  float d = distance(at, uCrowdLook.xyz), far = d / uCrowdLook.w;
  if (far >= 1.0) return rest;
  float section = fract(dot(floor(at.xz / 9.0), vec2(0.3183, 0.6719)) + cue.w * 7.17);
  float group = mix(section, fract(friends * 19.37 + cue.w * 3.97), 0.64);
  vec4 own = fract(seed * vec4(47.71, 23.63, 39.23, 53.87) + cue.w * vec4(5.39, 7.81, 4.17, 3.43));
  bool alarm = cue.z < 0.0;
  float wait = 0.04 + d / 315.0 + (alarm ? 0.27 : 0.48) * group + (alarm ? 0.23 : 0.39) * own.x;
  // Some look to their friends before joining in. Leave danger cues alone.
  if (cue.z > 0.0) wait += 0.86 * own.x * own.x;
  float age = cue.x - wait, hold = cue.y * (0.60 + 0.41 * own.y + 0.13 * group - 0.13 * far);
  // CrowdLife keeps the cue two seconds beyond its duration. Leave
  // the latest witnesses room to lower their hands (.87 s), settle
  // back and turn away. Stagger the last few releases too.
  if (inStand && alarm) hold = min(hold, cue.y + 2.0 - wait - .87 - .21 * own.z);
  float near = 1.0 - smoothstep(0.72, 1.0, far);
  float see = near * smoothstep(0.0, 0.23 + 0.16 * own.z, age) * (1.0 - smoothstep(hold, hold + 0.72, age));
  float effort = 0.50 + 0.40 * (1.0 - group) + 0.42 * own.w - 0.41 * far;
  float hands = near * smoothstep(0.10, 0.46 + 0.25 * own.w, age)
    * (1.0 - smoothstep(hold * (alarm ? 0.34 : 0.76), hold + 0.27, age));
  if (alarm) {
    // Turn first, then lower what is in hand and get the feet under
    // the body. A quick glance is not the clock for standing up.
    float start = 0.15 + 0.24 * own.z;
    float rise = smoothstep(start, start + 0.71 + 0.36 * own.w, age);
    action.x = rise * (1.0 - smoothstep(hold * 0.62, hold + 0.35, age))
             * smoothstep(0.18, 0.60, -cue.z * effort * near);
    action.z = wait + hold + 0.32;
    action.y = near * smoothstep(0.0, 0.51 + 0.23 * own.x, age)
             * (1.0 - smoothstep(hold, hold + 0.87, age));
  }
  float pulse = hands * effort * (cue.z == 0.0 ? -0.49 : cue.z);
  // The broadcast cheer can last longer than this person's burst. Some
  // neighbours keep watching, while their friends are still on their feet.
  float support = smoothstep(0.23, 0.66, 0.50 * (1.0 - group) + 0.64 * own.z - 0.20 * far);
  if (cue.z > 0.0) pulse *= support;
  float join = mix(0.13, support, hands);
  join = mix(join, 1.0, smoothstep(hold + 0.7, hold + 2.2, age));
  return vec4(alarm ? see : 0.0, pulse, cue.z > 0.0 ? mix(1.0, join, near) : 1.0 - see, own.z);
}
vec4 crowdResponse(vec3 at, float seed, float friends) {
  vec3 timing;
  return crowdResponse(at, seed, friends, false, timing);
}
vec4 crowdNearestCar(vec3 p, float seed) {
  float delay = 0.08 + 0.34 * fract(seed * 57.31);
  vec4 best = vec4(0.0, -9999.0, 0.0, 1e5);
  for (int i = 0; i < 4; i++) {
    if (uCrowdCars[i].w < 0.0) continue;
    vec3 c = uCrowdCars[i].xyz - uCrowdCarVel[i].xyz * delay;
    float d = distance(c, p);
    if (d < best.w) best = vec4(c, d);
  }
  return best;
}
vec3 crowdClearMove(vec3 p, float seed, out float gone) {
  vec3 mv = vec3(0.0);
  gone = 0.0;
  for (int i = 0; i < 2; i++) {
    float r = uCrowdClear[i].z, amt = uCrowdClear[i].w;
    if (amt < 0.004 || r < 0.05) continue;
    vec2 d = p.xz - uCrowdClear[i].xy;
    float l = length(d), reach = r * 3.4;
    if (l > reach) continue;
    vec2 dir = l > 0.05 ? d / l : vec2(cos(seed * 40.0), sin(seed * 40.0));
    float a = smoothstep(0.30 * fract(seed * 91.7), 0.62 + 0.30 * fract(seed * 91.7), amt);
    // Everybody shifts outward, the nearest the most, so that nobody ends up inside a neighbour.
    mv.xz += dir * (r * 1.04 * (1.0 - l / reach)) * a;
    if (l < r && amt > 0.97) gone = max(gone, 1.0 - smoothstep(r * 0.90, r, length(d + mv.xz)));
  }
  return mv;
}
#endif
`,
  clear: /* glsl */ `
float crowdGone = 0.0;
vec3 crowdMove = crowdClearMove(crowdWPos, crowdSeed, crowdGone);
`,
});

// Flag bits of a person record (kept below 2^24 so that a float32 attribute holds them exactly).
const F = {
  MODE: 3, // 0 seat, 1 on their feet at a seat, 2 sits on the ground, 3 on their feet on open ground
  PERSON: 4, SEAT: 8, LONG_SLEEVE: 16, SHORTS: 32, GLASSES: 64, EARS: 128, CUP: 256, KID: 512, FLAG: 1024, BANNER: 2048,
  UMBRELLA: 4096, WHEELS: 8192, COVERED: 16384, SMASHED: 32768, PARTNER_LEFT: 65536, PONCHO: 131072, SLIGHT: 262144, RAGLAN: 524288,
};
// Head styles: 0 short hair, 1 cap, 2 long hair, 3 bucket hat, 4 beanie, 5 shaved, 6 cap worn backwards, 7 long hair under a cap
const HEADS = { HAIR: 0, CAP: 1, LONG: 2, HAT: 3, BEANIE: 4, SHAVED: 5, BACKWARDS: 6, LONG_CAP: 7 };

const CHAT_PAIR = 1 << 18; // above the face and body in kinds
// Bits 19–22 carry the angle to a neighbour's eyes. Stop at bit 22
// because the shader adds 0.5 before converting this float to an int.
const CHAT_PITCH = 19, CHAT_STEP = 0.11;
const CHAT_MASK = CHAT_PAIR | (15 << CHAT_PITCH);
function eyeLevel(r) {
  const mode = r[6] & F.MODE, scale = r[7];
  const neck = (HIP_H + WAIST + NECK + 0.12) * scale;
  if (r[6] & F.WHEELS) return r[1] + 0.555 + neck;
  if (mode === 0) return r[1] + 0.535 + neck;
  if (mode === 2) return r[1] + 0.115 * scale + neck;
  return r[1] + (0.845 - 0.030 * ((r[4] * 131.7) % 1)) * scale + neck;
}
const REC = 20; // floats per record: iA world x y z yaw | iB seed group flags scale | iC shirt trim trousers skin | iD hair u halfLength slopes | iE seat kinds girth hat

const CROWD_VERTEX = /* glsl */ `
${CROWD_GLSL.pars}
${LIP_GLSL}
${GRASP_GLSL}
attribute vec2 aUv;
attribute vec4 aPart;
attribute vec4 iA;
attribute vec4 iB;
attribute vec4 iC;
attribute vec4 iD;
attribute vec4 iE;
uniform float uWindTime;
uniform float uCrowdFlagPhase;
uniform float uCrowdCheer;
uniform float uFlagMode;
uniform float uCrowdWet;
uniform float uCrowdShock;
uniform float uCrowdNight;
uniform vec4 uCrowdWave;
uniform vec4 uCrowdWaveAxis;
uniform vec4 uCrowdMourn;
uniform vec4 uCrowdWatch;  // unresolved incident, independent of the initial flinch
uniform vec4 uCrowdFlight[2];  // exposed row and lateral extent
uniform vec4 uCrowdFlightK[2]; // approach direction, time to crossing, elapsed
uniform int uCrowdFlightN;
uniform vec4 uCrowdGlad;   // x, z, how far, how much: the driver has climbed out unhurt
uniform vec4 uCrowdZone[2];
uniform vec4 uCrowdZoneK[2];
uniform vec4 uCrowdEvac[2];
uniform vec4 uCrowdRates;
uniform vec4 uCrowdLod;
uniform float uCrowdKind;   // -1: only the pose is wanted (people-near.js)
uniform float uCrowdClose;  // 1: people-near.js draws the bodies close by, the seat and what is held stay here
varying vec2 vCUv;
varying vec4 vCPri;
varying vec4 vCSec;

const float C_THIGH = ${THIGH.toFixed(3)}, C_SHIN = ${SHIN.toFixed(3)}, C_HIP = ${HIP_H.toFixed(3)}, C_WAIST = ${WAIST.toFixed(3)}, C_NECK = ${NECK.toFixed(3)};
const float C_SHX = ${SH_X.toFixed(3)}, C_SHY = ${SH_Y.toFixed(3)}, C_UARM = ${UARM.toFixed(3)}, C_FARM = ${FARM.toFixed(3)};

vec3 cRx(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }
vec3 cRy(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); }
vec3 cRz(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z); }
vec3 cUnpack(float f) {
  float r = floor(f / 65536.0), g = floor((f - r * 65536.0) / 256.0);
  vec3 c = vec3(r, g, f - r * 65536.0 - g * 256.0) / 255.0;
  return c * c;
}
float cHash(float a, float b) { return fract(sin(a * 12.9898 + b * 78.233) * 43758.5453); }

// The pose of this person now. Arms: raise, open, elbow, twist, as in crowd-life.js.
vec4 gArmL, gArmR;
mat3 cMx(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 cMy(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 cMz(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }

vec3 gHip, gAnkL, gAnkR, gMove;
vec2 gToe;
float gShoeTurn;
float gFile = 0.0, gBite = 0.0;
float gTrackShot = 0.0, gViewYaw = 0.0;
float gWheel = 0.0, gDrive = 0.0, gBrake = 0.0;
float gTuck = 0.0;
float gBend, gTwist, gRoll, gHeadYaw, gHeadPitch, gTurn, gGone, gKneeOut, gHold, gFilm, gPut, gRecord, gSip;
// The near pose and the objects carried by its hands share the same joints.
// No additional pose buffers. The far ribbons keep their inexpensive motion.
float gCurl = 0.0;
vec2 gReach, gShrug, gGrip;
vec2 gLap = vec2(0.0);
vec3 gHands;
float gJoin = 0.0, gBrowse = 0.0, gJaw = 0.0;
bool gClose = false;

void crowdDrive(float seed, int fl, float scl) {
  int mode = fl & ${F.MODE};
  bool openGround = mode >= 2;
  bool wheels = (fl & ${F.WHEELS}) != 0;
  bool holder = (fl & ${F.BANNER}) != 0;
  float t = uWindTime;
  vec3 wp = iA.xyz;
  float yaw = iA.w;
  vec3 fwd = vec3(sin(yaw), 0.0, cos(yaw));
  vec3 row = vec3(-fwd.z, 0.0, fwd.x);          // the person's right, along the row
  // Sample the same passing car and local reactions at the centre of the
  // cloth. The two carriers and the banner share a seed and a lifting beat.
  if (holder) wp += row * ((iB.y - 0.5) * ${2 * BANNER_HALF});
  float h1 = fract(seed * 17.93), h2 = fract(seed * 41.37), h3 = fract(seed * 73.19), h4 = fract(seed * 97.51);
  float h5 = fract(seed * 131.7), h6 = fract(seed * 171.3), h7 = fract(seed * 211.9), h8 = fract(seed * 257.3);
  vec3 timing;
  vec4 response = crowdResponse(wp, seed, holder ? seed : iB.y, true, timing);
  // The broadcast reaches the whole circuit, including seats outside a
  // local cue. Give each person a resting interval and an appetite for
  // joining in. The two banner carriers still share the same beat.
  float interest = holder ? 1.0 : smoothstep(0.10, 0.52, fract(seed * 311.7));
  bool mobile = (fl & ${F.CUP | F.KID | F.FLAG | F.BANNER | F.UMBRELLA | F.SMASHED}) == 0
             && fract(seed * 59.83) < .32;
  float interval = fract(t / (4.0 + 4.0 * h3) + h7 * 5.0);
  float burst = smoothstep(0.0, .20, interval) * (1.0 - smoothstep(.58 + .18 * h8, 1.0, interval));
  // A phone operator already has a framing window below. A second
  // rising envelope here would accelerate the handset through the lift.
  float broadcast = max(uCrowdCheer, 0.0) * response.z;
  if (mobile) broadcast *= .82;
  else if (!holder) broadcast *= .20 + .80 * burst;
  float cheer = max(broadcast, response.y) * interest, hush = clamp(-uCrowdCheer, 0.0, 1.0);
  // Somebody has been badly hurt: silence spreads from there, and after a while people sit down.
  float mourn = clamp(uCrowdMourn.w, 0.0, 1.0) * (1.0 - smoothstep(uCrowdMourn.z - 16.0, uCrowdMourn.z, distance(wp.xz, uCrowdMourn.xy) + 12.0 * h5));
  hush = max(hush, mourn); cheer *= 1.0 - mourn;
  float glad = uCrowdGlad.w * (1.0 - smoothstep(uCrowdGlad.z * 0.6, uCrowdGlad.z, distance(wp.xz, uCrowdGlad.xy) + 20.0 * h5)) * (1.0 - mourn);
  glad = smoothstep(0.55 * h6, 0.55 * h6 + 0.4, glad);   // one after the other
  cheer = max(cheer, 1.05 * glad); hush *= 1.0 - glad;
  // Flags are furled and banners folded a few seconds later, one after the other, and then put away.
  gPut = clamp(uCrowdMourn.w, 0.0, 1.0) * smoothstep(20.0, 110.0, uCrowdMourn.z - distance(wp.xz, uCrowdMourn.xy) - 60.0 * h5);
  float stayUp = 0.60 - 0.46 * mourn * clamp(uCrowdMourn.w - 1.0, 0.0, 1.0);

  // ---- Cars: where to look, and how exciting it is. Each person sees them a little late.
  float delay = 0.10 + 0.35 * h1, passing = 0.0, best = 0.0, wSum = 1e-5;
  vec3 look = vec3(0.0);
  vec3 eye = wp + vec3(0.0, 1.25, 0.0);
  for (int i = 0; i < 4; i++) {
    vec3 v = uCrowdCarVel[i].xyz, d = uCrowdCars[i].xyz + vec3(0.0, 0.6, 0.0) - v * delay - eye;   // unused cars are far below the ground
    float dist = max(length(d), 1.0), closing = -dot(d, v) / dist;
    float near = 1.0 - smoothstep(16.0, 88.0, dist - clamp(closing, -22.0, 60.0));
    float loud = smoothstep(3.0, 24.0, uCrowdCars[i].w);
    float s = near * (0.30 + 0.70 * loud);
    float w = s * s * s * s;
    look += d / dist * w;
    wSum += w;
    best = max(best, s);
    passing = max(passing, near * loud);
  }
  look /= wSum;

  wp = iA.xyz; // danger and clearance use this spectator's own row anchor
  // Each row shares some urgency. Keep the variation in translation between
  // adjacent seats small enough for people to keep their order. Flinches,
  // posture, arm drive and step length are independent for each spectator.
  float duck = 0.0, run = 0.0, afraid = 0.0, shift = 0.0, side = 1.0, away = 1.0, speed = 0.0;
  float wheelReady = 0.0;
  for (int i = 0; i < 2; i++) {
    vec4 P = uCrowdZone[i], K = uCrowdZoneK[i];   // amount, age, rate of return
    if (K.x < 0.004 || P.w < 0.1) continue;
    vec3 rel = wp - P.xyz;
    float d = length(rel.xz), du = dot(rel, row), perp = abs(dot(rel, fwd));
    if (d >= P.w) continue;
    // A turning row cannot absorb the same delay per seat as people
    // on the grass. Keep the independent flinch and step clocks.
    float rowBeat = abs(fract(perp * 0.337 + abs(du) * (openGround ? .017 : .004)) * 2.0 - 1.0);
    float start = max(0.0, d - 6.0) / (openGround ? 15.0 : 38.0);
    float age = K.y - start, flinch = age - 0.06 - 0.35 * h1;
    float alarm = (1.0 - smoothstep(P.w * 0.55, P.w, d)) * min(K.x, 1.0);
    // In fixed seating a startled sidestep yields room to the next
    // seat. The car and fire clearance pass below still takes priority.
    float reach = min(P.w * (openGround ? 0.25 : 0.16), 6.4) * (1.0 - d / P.w) * (1.0 - smoothstep(4.0, 11.0, perp));
    float ready = 0.58 + 0.52 * rowBeat + (h2 - 0.5) * (openGround ? 0.15 : 0.062) / max(1.0, reach);
    float duration = 0.51 + reach / mix(3.95, 2.23, rowBeat);
    float u = clamp((age - ready) / duration, 0.0, 1.0);
    float out1 = u * u * (3.0 - 2.0 * u);
    duck = max(duck, alarm * smoothstep(0.0, 0.20, flinch) * (1.0 - smoothstep(ready - 0.09, ready + 0.24, age)));
    float homeAt = 0.065 + 0.12 * rowBeat;
    float h = clamp((K.x - homeAt) / 0.73, 0.0, 1.0);
    float hold = h * h * (3.0 - 2.0 * h), s = reach * hold * out1;
    // Use the row's reaction delay to take the rims before the first
    // turn. Arms follow the same clock home as the danger recedes.
    if (wheels) {
      float prepare = clamp((age - 0.018) / (ready - 0.030), 0.0, 1.0);
      // The return displacement is already eased. Use the remaining
      // alarm directly so the wrists can settle after the wheels stop.
      float release = smoothstep(0.03, homeAt + 0.08, K.x);
      wheelReady = max(wheelReady, min(prepare, release) * smoothstep(0.0, 0.08, reach));
    }
    if (s > shift) {
      side = du >= 0.0 ? 1.0 : -1.0;
      shift = s;
      speed = reach * 6.0 * (u * (1.0 - u) * hold / duration - h * (1.0 - h) * out1 * K.z / 0.73);
    }
    afraid = max(afraid, alarm * smoothstep(0.0, 0.2, flinch));
  }
  // A fragment crossing one row is a reason to cover, not to start a stampede.
  // Banner holders see it together at the centre of the cloth.
  for (int i = 0; i < uCrowdFlightN; i++) {
    vec4 P = uCrowdFlight[i], K = uCrowdFlightK[i];
    vec3 offset = wp - P.xyz;
    if (holder) offset += row * ((iB.y - .5) * ${2 * BANNER_HALF});
    float lateral = abs(dot(offset, row)), front = -dot(K.xy, fwd.xz);
    if (abs(offset.y) > .55 || abs(dot(offset, fwd)) > .42 || lateral >= P.w || front < .1) continue;
    float delay = .09 + .12 * h1 + .09 * (1.0 - front) + .10 * (1.0 - interest)
                + .04 * lateral + .05 * (holder ? h6 : iB.y);
    if (K.z < delay + .05) continue;
    float brace = smoothstep(delay, delay + .19, K.w) * (1.0 - smoothstep(K.z + .13 + .22 * h7, K.z + .58 + .23 * h6, K.w));
    brace *= 1.0 - smoothstep(.42 * P.w, P.w, lateral);
    duck = max(duck, brace);
    afraid = max(afraid, brace);
  }
  // An approaching car, damaged seating or fire sets a hard deadline. Everyone
  // clears the original radius, with a different push and recovery per row.
  float inside = 0.0;
  for (int i = 0; i < 4 + uCrowdHeatN; i++) {
    vec4 C;
    if (i < 4) C = i < 2 ? uCrowdClear[i] : uCrowdEvac[i - 2];
    else {
      if (abs(wp.y - uCrowdHeatInfo[i - 4].x) > 2.8) continue;
      C = uCrowdHeat[i - 4];
    }
    if (C.w < 0.004) continue;
    vec2 rel = wp.xz - C.xy;
    float du = dot(rel, row.xz), perp = dot(rel, fwd.xz);
    // Include both the seat and passing line, even halfway through the turn.
    if (!openGround) perp -= clamp(perp, -${ROW_FORWARD}, ${SEAT_SETBACK});
    float rr = sqrt(max(C.z * C.z - perp * perp, 0.0));
    if (rr < 0.1) continue;
    // On grass the path also goes 0.3 m uphill per metre sideways. If the
    // hazard is behind us that first step can otherwise run into the fire.
    if (openGround && i >= 4 && perp > 0.0)
      rr = (0.30 * perp + sqrt(rr * rr + 0.09 * C.z * C.z)) / 1.09;
    // A stationary fire allows more of the row to make room for the
    // evacuees. Keep shoulder spacing and don't send everyone at once.
    float S = (i >= 4 ? 6.2 : 3.4) * rr + 0.5, l = abs(du);
    float full = (rr * 1.05 + 0.2) * max(1.0 - l / S, 0.0);
    float beat = abs(fract(perp * 0.381) * 2.0 - 1.0);
    float span = 0.66 + 0.085 * beat;
    float u = clamp((C.w - 0.173 * beat - (h1 - 0.5) * 0.058 / max(1.0, full)) / span, 0.0, 1.0);
    float s = full * u * u * (3.0 - 2.0 * u);
    if (wheels) wheelReady = max(wheelReady, min(smoothstep(0.0, 0.08, full),
                                                clamp(C.w / (0.135 + 0.17 * beat), 0.0, 1.0)));
    if (s > shift) {
      side = du >= 0.0 ? 1.0 : -1.0;
      shift = s;
      float rate = i < 4 ? uCrowdRates[i] : uCrowdHeatInfo[i - 4].y;
      speed = rate * full * 6.0 * u * (1.0 - u) / span;
    }
    afraid = max(afraid, C.w * (1.0 - smoothstep(rr, rr * 2.4, l)) * 0.7);
    inside = max(inside, step(l, rr) * smoothstep(0.93, 1.0, C.w) * (1.0 - smoothstep(rr * 0.86, rr * 0.97, l + shift)));
  }
  gMove = row * side * shift;
  gGone = inside;
  float su = floor(iD.w / 4096.0), so = iD.w - su * 4096.0;
  su = su / 2047.5 - 1.0; so = so / 2047.5 - 1.0; // slope of open ground along the row, and going away from the track
  if (openGround) {
    gMove += -fwd * shift * 0.30;
    gMove.y = side * shift * su + shift * 0.30 * so;
  }
  // Past the end of the row they have left.
  gGone = max(gGone, smoothstep(0.0, 0.7, abs(iD.y + side * shift) - iD.z) * step(0.3, shift));
  run = smoothstep(0.04, 1.12, abs(speed));
  // A fast start can reach full stride while still above the seat pan.
  // Blend the rise and pivot over the first step, in either direction.
  float stepOut = clamp(shift / 0.28, 0.0, 1.0);
  if (!openGround && !wheels) run = min(run, stepOut);
  away = speed < 0.0 ? -1.0 : 1.0;
  duck *= 1.0 - run;

  // ---- Shock and hush
  float shock = uCrowdLook.w > 0.0 ? clamp(-response.y, 0.0, 1.2) : clamp(uCrowdShock, 0.0, 1.2) * (0.75 + 0.5 * h8);
  shock *= 1.0 - duck;
  shock = max(shock * (1.0 - glad), hush * 0.55 * step(h8, 0.55));
  // When the short cue expires, lingering silence must not trigger a
  // second flinch across the entire stand. A fresh alarm still takes over.
  if (uCrowdLook.w <= 0.0 || uCrowdBeat.z >= 0.0)
    shock *= 1.0 - smoothstep(0.0, .35, uCrowdWatch.w) * (1.0 - smoothstep(0.0, .11, afraid));
  float still = max(response.x, max(hush, clamp(shock * 1.3, 0.0, 1.0)));

  // ---- Stadium wave (main stand)
  vec2 wr = wp.xz - uCrowdWaveAxis.xy;
  float along = dot(wr, uCrowdWaveAxis.zw), lat = dot(wr, vec2(-uCrowdWaveAxis.w, uCrowdWaveAxis.z));
  float wd = (along - uCrowdWave.x) / max(uCrowdWave.w, 0.5);
  float wave = clamp(uCrowdWave.y, 0.0, 1.0) * step(abs(along), uCrowdWave.z + 1.0) * step(-2.0, lat) * step(lat, 23.0)
    * exp(-wd * wd) * (0.85 + 0.3 * h7) * (1.0 - afraid) * (1.0 - mourn) * (openGround ? 0.0 : 1.0);

  // ---- What people do when nothing forces them. Some talk, eat or look at a phone even while cars pass.
  float ep = t / (8.0 + 6.0 * h2) + h3 * 11.0, ef = fract(ep), eh = cHash(floor(ep), seed);
  float env = smoothstep(0.0, 0.09, ef) * (1.0 - smoothstep(0.91, 1.0, ef));
  float cEp = t / 11.0 + iB.y * 9.0, cf = fract(cEp);     // friends share iB.y, so they talk to each other
  // The conversation belongs to both people. The time to notice the
  // speaker and the decision to turn back to the circuit are individual.
  float chatWindow = step(cHash(floor(cEp), iB.y), 0.24) * smoothstep(0.024 * h4, 0.064 + 0.024 * h4, cf)
    * (1.0 - smoothstep(0.927 - 0.023 * h8, 1.0 - 0.023 * h8, cf));
  // The case belongs to one person, including the quiet moments
  // between checking times and looking up to watch a passing car.
  float busy = mobile ? step(eh, .51) * env : 0.0;
  float up = passing * step(0.36, fract(eh * 91.3)), quiet = (1.0 - clamp(cheer * 1.3, 0.0, 1.0)) * (1.0 - still) * (1.0 - afraid) * (1.0 - wave);
  // The eyes move first. Use the slower hand clock for lowering a
  // timing screen even if this spectator starts filming later.
  float putAway = uCrowdLook.w > 0.0 && uCrowdBeat.z < 0.0
    ? (1.0 - max(hush, timing.y)) * (1.0 - afraid) * (1.0 - wave) : quiet;
  busy *= (1.0 - up) * putAway;
  if ((int(iE.y + 0.5) & ${CHAT_PAIR}) == 0) chatWindow = 0.0;
  chatWindow *= (1.0 - passing * step(0.30, h5)) * quiet;
  if (holder) { busy = 0.0; chatWindow = 0.0; }
  // Most people are watching the track. Food stays in its owner's hand
  // between bites. Vary the wait, look down, lift, pause and recovery.
  bool serving = (fl & ${F.CUP}) != 0;
  float meal = t / (13.0 + 13.0 * h5) + 29.1 * h7;
  float pickUp = fract(meal) * (13.0 + 13.0 * h5);
  float pause = 1.54 + 0.90 * fract(seed * 197.2 + floor(meal) * 0.618);
  float attention = 0.0;
  gSip = 0.0;
  if (serving) {
    attention = smoothstep(0.0, 0.32, pickUp) * (1.0 - smoothstep(0.71, 1.28, pickUp));
    gSip = smoothstep(0.21, 1.13, pickUp) * (1.0 - smoothstep(pause, pause + 0.87, pickUp));
    // A hush can outlast a local alarm. Lower the hand on the same
    // curve across that handoff even after the local cue has cleared.
    float lower = uCrowdLook.w > 0.0 && uCrowdBeat.z < 0.0
      ? max(timing.y, smoothstep(0.0, 0.62, hush)) : smoothstep(0.0, 0.62, still);
    float free = (1.0 - lower) * (1.0 - smoothstep(0.0, 0.38, max(afraid, shift)));
    gSip *= free;
    attention *= free;
    // Expose the next bite from the sleeve while lowering the hand.
    // The meal clock alone used to take bites even with the arm down.
    gBite = smoothstep(pause + .025, pause + .31, pickUp) * smoothstep(.02, .67, gSip) * smoothstep(.85, 1.0, free);
    busy = max(gSip, attention);
    chatWindow *= 1.0 - busy;
  }
  float phoneLow = (fl & ${F.CUP | F.FLAG | F.UMBRELLA | F.BANNER}) != 0 ? 0.0 : busy;

  // ---- Excitement
  float party = uFlagMode > 2.5 && uFlagMode < 3.5 ? 0.35 * response.z : 0.0, yellow = uFlagMode > 3.5 ? 0.25 : uFlagMode > 1.5 && uFlagMode < 2.5 ? 0.5 : 1.0;
  yellow = max(yellow, glad);
  // Seeing a car, hearing the crowd and seeing the flag can describe
  // the same pass. Adding them used to get entire rows out of their seats.
  float follow = passing * interest * (1.0 - 0.6 * max(busy, chatWindow));
  float excite = max(follow * (0.52 + 0.10 * sin(t * 0.21 + h5 * 6.3)), max(cheer * 0.95, party * interest * burst)) * (1.0 - still) * (1.0 - afraid) * yellow;
  float act = smoothstep(0.26 + 0.56 * h5, 0.46 + 0.56 * h5, excite);
  float eager = h4 * 0.95 + (mode == 2 ? 0.22 : 0.0);
  float seatRise = mode == 1 || mode == 3 ? 1.0 : 0.0;
  seatRise = max(seatRise, smoothstep(.08 + eager * .58, .77 + eager * .58, max(follow * .55 * yellow * (1.0 - still), cheer * .85)));
  // Give the legs a longer lead than the hands. At full speed the
  // crest travels 11.5 metres per second and is four metres wide.
  float riseCue = smoothstep(0.15, 0.55, wave);
  if (mode == 0 && wave > 0.0 && !wheels && !holder) {
    float joining = uCrowdWave.y * (1.0 - afraid) * (1.0 - mourn);
    riseCue = smoothstep(.06, .89, joining) * (1.0 - smoothstep(.23, 2.25 + .3*h7, abs(wd)));
  }
  seatRise = max(seatRise, riseCue);
  float alarmRise = uCrowdLook.w > 0.0 && uCrowdBeat.z < 0.0 ? timing.x * (1.0 - glad) : smoothstep(0.18, 0.60, shock);
  // The short alarm gets people up. Silence can last minutes, so let
  // seated witnesses settle on the tread while still looking sideways.
  seatRise = max(seatRise, alarmRise * (1.0 - smoothstep(stayUp, stayUp + 0.04, h6)));
  float crouch = duck;
  // Stay up while waiting in the row. Settle only back over one's own pan.
  seatRise = max(seatRise, max(run, openGround ? smoothstep(0.25, 0.7, shift) : stepOut));
  if (wheels) { seatRise = 0.0; act *= 0.8; }
  float flagAction = (fl & ${F.FLAG}) != 0 ? (1.0 - still * 0.75) * (1.0 - afraid) * (1.0 - smoothstep(0.0, 0.6, gPut)) : 0.0;
  if (flagAction > 0.0) seatRise = max(seatRise, smoothstep(0.1, 0.3, excite));
  if (holder) seatRise = max(seatRise, 1.0 - smoothstep(0.7, 1.0, gPut));

  // ---- Where to look
  float onCar = smoothstep(0.03, 0.22, best) * (1.0 - max(max(busy, chatWindow) , 0.0));
  float bodyYaw = yaw + (h7 - 0.5) * (mode == 0 ? 0.16 : 0.5);
  vec3 dl = cRy(look, -bodyYaw);
  float idleYaw = 0.42 * sin(t * (0.13 + 0.12 * h1) + h2 * 40.0) + 0.16 * sin(t * 0.61 + h6 * 30.0), idlePitch = 0.10;
  float carYaw = atan(dl.x, dl.z), carPitch = -atan(dl.y, length(dl.xz) + 1e-4);
  float behind = 1.0 - smoothstep(2.0, 2.7, abs(carYaw));
  float ly = mix(idleYaw, carYaw + (h7 - 0.5) * 0.10, onCar * behind), lp = mix(idlePitch, carPitch, onCar * behind);
  float partner = (fl & ${F.PARTNER_LEFT}) != 0 ? 1.0 : -1.0;
  ly = mix(ly, partner * 1.12, chatWindow); lp = mix(lp, 0.05 + 0.05 * sin(t * 2.3 + h1 * 9.0), chatWindow);
  ly = mix(ly, (h7 - 0.5) * 0.3, phoneLow); lp = mix(lp, 0.62, phoneLow);
  if (serving) {
    float glance = attention * (0.28 + 0.72 * h2);
    ly = mix(ly, -0.16 - 0.08 * h1, glance);
    lp = mix(lp, 0.39 + 0.16 * h6, glance);
    ly = mix(ly, -0.08 + 0.17 * (h6 - 0.5), gSip * 0.94);
    float eat = fract(seed * 53.71) < 0.38 ? 0.13 : -0.04;
    lp = mix(lp, eat + 0.12 * (h2 - 0.5), gSip);
  }
  // Glance back at the scene between cars. Use the usual chest/neck
  // split, without turning away from a meal, a neighbour or an escape.
  if (uCrowdWatch.w > 0.0 && !holder) {
    vec3 scene = cRy(uCrowdWatch.xyz - eye - gMove, -bodyYaw);
    float view = smoothstep(-.15, .23, scene.z / max(1.0, length(scene.xz)))
               * (1.0 - smoothstep(165.0, 265.0, length(scene)));
    float cycle = t / (5.4 + 6.4 * h3) + h4 * 6.0;
    float dwell = .41 + .38 * fract(h2 + floor(cycle) * .618);
    float glance = smoothstep(0.0, .16, fract(cycle)) * (1.0 - smoothstep(dwell, dwell + .16, fract(cycle)));
    glance *= uCrowdWatch.w * view * smoothstep(.08, .30, h6) * (1.0 - max(busy, chatWindow))
            * (1.0 - smoothstep(0.0, .15, max(afraid, shift))) * (1.0 - glad);
    ly = mix(ly, atan(scene.x, scene.z + .00001) + (h8 - .5) * .09, glance);
    lp = mix(lp, -atan(scene.y, length(scene.xz) + .5), glance);
  }
  // Even a spectator outside the danger zone sees the crash. Keep watching
  // through the next passing car, then ease back to the race or conversation.
  float stare = response.x * (1.0 - run * 0.7) * (1.0 - gSip * gSip);
  if (stare > 0.003) {
    vec3 cl = cRy(uCrowdLook.xyz - eye - gMove, -bodyYaw);
    ly = mix(ly, atan(cl.x, cl.z + 1e-5) + (h8 - 0.5) * 0.046, stare); lp = mix(lp, -atan(cl.y, length(cl.xz) + 0.5), stare);
  }
  ly = clamp(ly, -1.9, 1.9);

  // ---- Trunk and legs. One set of numbers from sitting to standing, so that people get up.
  float hipSit = mode == 2 || mode == 3 ? 0.115 : (wheels ? 0.555 : 0.535) / scl;
  float zStand = openGround ? 0.0 : ${ROW_FORWARD} / scl, ground = openGround ? 1.0 : 0.0;
  float rising = sin(seatRise * 3.14159);
  float sway = sin(t * (0.45 + 0.4 * h1) + h2 * 20.0) * (1.0 - 0.7 * still);
  float bounce = act * seatRise * (0.5 + 0.5 * sin(t * (7.0 + 2.0 * h1) + h2 * 6.28)) * smoothstep(0.5, 1.1, excite);
  float legs = 0.845 - 0.030 * h5 - 0.045 * bounce;
  gHip = mix(vec3(0.0, hipSit, openGround ? -0.02 : -0.045 / scl), vec3(0.016 * sway, legs, zStand), seatRise);
  gHip.y = mix(gHip.y, mix(gHip.y, 0.46, seatRise), crouch);
  float ankleY = 0.07, reach = mix(max(ankleY, hipSit - 0.46), ankleY, max(seatRise, ground));
  float apart = mix(0.085 + 0.055 * h6, 0.088 + 0.02 * h8, seatRise);
  float zFoot = mix(openGround ? 0.50 : (wheels ? 0.40 : 0.335 + 0.05 * h4) / scl, zStand + 0.01, seatRise);
  gAnkL = vec3(apart, reach, zFoot);
  gAnkR = vec3(-apart, reach, zFoot + (h4 - 0.5) * mix(0.10, 0.07, seatRise));
  if (wheels) {
    float footY = 0.100 / scl + 0.070;
    gAnkL = vec3(0.098, footY, 0.272 / scl);
    gAnkR = vec3(-0.098, footY, 0.265 / scl);
  }
  gToe = vec2(0.0);
  gKneeOut = mix(openGround ? 0.35 : 0.22 + 0.25 * h6, 0.12, seatRise);
  float lean = mix(openGround ? 0.10 + 0.25 * h7 : h7 < 0.35 ? 0.34 : h7 < 0.75 ? 0.06 : -0.10, 0.02 + 0.05 * h7, seatRise);
  float elbowsOnKnees = !openGround && h7 < 0.35 && !wheels ? 1.0 - seatRise : 0.0;
  gBend = lean + 0.45 * rising * (openGround ? 1.3 : 1.0) + 0.012 * sin(t * 1.6 + h1 * 6.28);
  gTwist = clamp(ly * mix(0.30, 0.42, seatRise), -0.62, 0.62);
  gRoll = 0.022 * sway * (1.0 + seatRise) - gHip.x * 0.6;
  gTurn = clamp(ly, -1.2, 1.2) * 0.28 * seatRise * (openGround ? 1.5 : 1.0);

  // ---- Arms at rest
  float v = 0.12 * sin(h8 * 50.0);
  vec4 sitL = vec4(0.62 + v, 0.10, 0.80, 0.30), sitR = vec4(0.62 - v, 0.10, 0.80, 0.30);
  if (openGround) { sitL = h6 < 0.5 ? vec4(0.95, 0.10, 0.55, 0.45) : vec4(-0.75, 0.22, 0.05, 0.0); sitR = h6 < 0.72 ? vec4(0.90, 0.10, 0.70, 0.45) : vec4(-0.75, 0.22, 0.05, 0.0); }
  else { sitL = mix(sitL, vec4(0.62, 0.02, 1.10, 0.55), elbowsOnKnees); sitR = mix(sitR, vec4(0.62, 0.02, 1.10, 0.55), elbowsOnKnees); }
  vec4 crossed = vec4(0.56, 0.06, 1.66, 1.20);
  if (h6 > 0.80 && !openGround) { sitL = crossed; sitR = crossed + vec4(0.13, 0.0, 0.05, 0.05); }
  vec4 stdL = vec4(0.04 + v * 0.5, 0.10, 0.22, 0.15), stdR = vec4(0.04 - v * 0.5, 0.10, 0.22, 0.15);
  if (h8 < 0.30) { stdL = crossed; stdR = crossed + vec4(0.13, 0.0, 0.05, 0.05); }
  else if (h8 < 0.52) { stdL = vec4(-0.12, 0.30, 0.95, 0.50); stdR = stdL; }        // hands in pockets
  else if (h8 < 0.62) { stdL = vec4(-0.10, 0.72, 1.60, 1.05); stdR = vec4(0.03, 0.10, 0.20, 0.1); }  // one hand on the hip
  gArmL = mix(sitL, stdL, seatRise);
  gArmR = mix(sitR, stdR, seatRise);
  gFilm = 0.0; gRecord = 0.0;

  // ---- Small habits
  float talk = sin(t * 3.1 + h1 * 20.0) * 0.5 + 0.5;
  gArmR = mix(gArmR, vec4(0.75, 0.15, 1.35 - 0.5 * talk, 0.10), chatWindow * step(0.45, h2) * 0.9);
  gFilm = mobile ? 1.0 : 0.0;
  // ---- Joy: clap, both arms up, fist, filming, pointing. The choice lasts a few seconds.
  float jp = t / (4.5 + 3.0 * h6) + h1 * 7.0, jf = fract(jp), jh = cHash(floor(jp) + 31.0, seed);
  float jenv = act * smoothstep(0.0, 0.10, jf) * (1.0 - smoothstep(0.92, 1.0, jf));
  float bp = t * 9.5 * (0.88 + 0.24 * h2) + h3 * 6.28, pp = t * (6.0 + 2.0 * h1) + h2 * 6.28, vigour = 0.70 + 0.30 * sin(t * 0.85 + h4 * 30.0);
  float beat = sin(bp) * vigour, pump = sin(pp) * vigour, fore = sin(pp - 1.0) * vigour, off = sin(pp - 0.5 - h3) * vigour, half2 = sin(pp * 0.5 + h5 * 6.28);   // the forearms come after the shoulders, left and right not together
  gTwist += 0.08 * jenv * half2; gRoll += 0.030 * jenv * sin(pp * 0.5 + 0.8 + h5 * 6.28); gBend += jenv * (0.030 * sin(pp - 0.4) - 0.03); lp += 0.05 * jenv * sin(pp - 1.2);
  vec4 aL = vec4(1.02, 0.02, 1.55, 0.40 + 0.15 * beat), aR = aL;
  if (mobile && jh < .51) {
    // Some film the race. The other hand stays down instead of
    // clapping through the case or floating beside its bottom edge.
    float shot = smoothstep(.04, 1.1, cheer);
    float window = smoothstep(0.0, .245, jf) * (1.0 - smoothstep(.735, 1.0, jf));
    gTrackShot = window * shot * (1.0 - still) * (1.0 - afraid);
    gViewYaw = clamp(ly, -.68, .68);
    aL = vec4(0.09 + 0.13 * h3, 0.13, 0.34 + .42 * h5, .16);
  } else if (jh > 0.74) {
    aL = gArmL; aR = vec4(1.50, clamp(gTwist + gTurn - ly, -0.5, 1.2), 0.10, 0.0);
  } else if (jh > 0.36) {
    float hi = mix(0.62, 1.0, seatRise);
    if (jh < 0.58) { aL = vec4(2.68 * hi + 0.20 * pump, 0.135 + 0.061 * half2, 0.36 + 0.24 * fore, 0.0); aR = vec4(2.68 * hi + 0.18 * off, 0.135 - 0.061 * half2, 0.36 + 0.22 * sin(pp - 1.5 - h3) * vigour, 0.0); }
    else { aR = vec4(2.25 + 0.40 * pump, 0.14, 1.10 - 0.62 * fore, 0.2); aL = vec4(0.7, 0.10, 1.6, 0.4); }
  }
  gArmL = mix(gArmL, aL, jenv);
  gArmR = mix(gArmR, aR, jenv);
  // Keep lifted arms inside the width of a seat. A wave ripples between
  // rows, and from one shoulder to the other. Some fans keep one hand free.
  float rise = smoothstep(0.06, 0.79, wave - .18 * h3);
  float leftUp = rise * (h2 < .19 ? .12 : 1.0);
  float rightUp = smoothstep(.06, .79, wave - .2 * h7) * (h2 > .88 ? .1 : 1.0);
  gArmL = mix(gArmL, vec4(2.44 + .28 * h5 + .14 * pump, .09 + .05 * half2, .30 + .11 * fore, .11), leftUp);
  gArmR = mix(gArmR, vec4(2.39 + .31 * h8 + .14 * off, .10 - .045 * half2, .34 + .10 * off, .09), rightUp);
  gHold = (1.0 - smoothstep(0.1, 0.4, afraid)) * (1.0 - smoothstep(0.75, 1.0, gPut));        // flags and banners are dropped when there is danger
  if (holder) {
    float high = smoothstep(0.10, 0.45, excite + 0.18 * sin(t * 0.23 + h1 * 20.0)) * (1.0 - still), b1 = 0.05 * sin(t * 1.7 + h2 * 6.28);
    // Lift along the face, rather than sweeping an outstretched arm
    // through the row in front. Solve shoulder and elbow for the hand
    // on the hem. Leave room for cap brims as the bottom edge rises.
    float height = mix(-.115, .458, high) + .34 * b1;
    float forward = .337 + .021 * high - .28 * b1;
    float arm = C_FARM + .045;
    float reach2 = height * height + forward * forward;
    float bend = acos(clamp((reach2 - C_UARM * C_UARM - arm * arm) / (2.0 * C_UARM * arm), -.995, .995));
    float raise = atan(forward, -height) - atan(arm * sin(bend), C_UARM + arm * cos(bend));
    vec4 grip = vec4(raise, .055, bend, 0.0);
    gFilm = 0.0;
    gArmL = mix(gArmL, grip, gHold); gArmR = mix(gArmR, grip, gHold);
    float free = 1.0 - gHold;
    gTwist *= free; gTurn *= free; gRoll *= free; gBend = mix(gBend, 0.02, gHold); gHip.x *= free; bodyYaw = mix(bodyYaw, yaw, gHold);
  }
  float rainy = (fl & ${F.UMBRELLA}) != 0 ? smoothstep(0.25, 0.45, uCrowdWet) * (1.0 - afraid) : 0.0;

  // ---- Horror: hands to the head or the mouth, a pointing arm, or just frozen.
  float g1 = smoothstep(0.16, 0.50, shock) * (holder ? 0.0 : 1.0) * (1.0 - rainy);
  vec4 grasp = vec4(2.25, 0.95, 2.15, 0.35), mouth = vec4(1.12, 0.0, 2.36, 0.56);
  if (gClose) {
    // With the detailed hands the fingertips extend well past the wrist.
    // Keep the palm below the eyes and the elbows inside the seat width.
    mouth = vec4(0.78 + 0.12 * h6, 0.16 + 0.14 * h5, 2.34 + 0.09 * h3, 0.46 + 0.11 * h8);
    grasp = h4 < 0.55 ? vec4(1.37 + 0.15 * h6, 0.33, 2.45 + 0.08 * h3, 0.17)
                      : vec4(2.05 + 0.19 * h6, 0.47, 2.06 + 0.12 * h8, 0.60);
  }
  float gesture = fract(h7 + response.w);
  // A few raise their hands. Most follow the scene with their eyes
  // and shoulders. Let a flinch subside well before the gaze does.
  if (uCrowdLook.w > 0.0 && uCrowdBeat.z < 0.0) {
    float hold = 1.13 + 1.98 * fract(seed * 37.31 + response.w);
    float easeOff = smoothstep(hold, hold + .72 + .51 * h3, uCrowdBeat.x);
    g1 *= mix(gesture < .43 ? 1.0 - easeOff : 0.0, 1.0, smoothstep(0.0, .11, afraid));
  }
  if (gesture < 0.078) { gArmL = mix(gArmL, grasp, g1); gArmR = mix(gArmR, grasp + vec4(0.05, 0.0, -0.03, 0.0), g1); }
  else if (gesture < .235) {
    if (h1 < .49 || mobile || serving) gArmL = mix(gArmL, mouth, g1);
    else gArmR = mix(gArmR, mouth, g1);
  }
  else if (gesture < 0.29 && mourn < 0.01) gArmR = mix(gArmR, vec4(1.45, clamp(gTwist + gTurn - ly, -0.5, 1.2), 0.10, 0.0), g1);
  gBend -= 0.10 * g1 * step(0.3, uCrowdShock);

  // Looking up happens first. One person may reach for a phone while
  // friends put hands to faces. Decide once per seat and incident, never
  // on an animation loop. A clear row and a forward view are prerequisites.
  float fetch = 0.0, aim = 0.0;
  if (uCrowdBeat.z < -0.65 && uCrowdLook.w > 0.0 && response.x > 0.01 &&
      mobile) {
    vec3 sight = cRy(uCrowdLook.xyz - eye, -bodyYaw);
    float d = length(sight), reach = d / uCrowdLook.w;
    float forward = sight.z / max(0.01, length(sight.xz));
    vec4 own = fract(seed * vec4(67.17, 29.39, 93.67, 157.29) + uCrowdBeat.w * vec4(3.51, 4.13, 2.31, 7.17));
    float chance = (uCrowdBeat.z < -0.9 ? 0.36 : 0.14) * (1.0 - smoothstep(0.12, 0.82, reach))
                 * smoothstep(0.38, 0.78, forward) * smoothstep(5.0, 14.0, d);
    if (own.x < chance) {
      float start = 0.65 + 1.67 * own.y + d / 218.0;
      float stop = min(start + 2.25 + 4.85 * own.w, uCrowdBeat.y * (0.69 + 0.30 * h4));
      // Finish putting the case away within this spectator's own glance.
      // Otherwise the fading gaze and the elbow animation both lower
      // the arm at once and the wrist races back to the pocket.
      float phase = min(uCrowdBeat.x - start, min(stop + 1.29, timing.z) - uCrowdBeat.x) / (1.83 + 0.38 * own.z);
      float safe = 1.0 - smoothstep(0.01, 0.26, max(max(max(afraid, shift), max(duck, run)), max(mourn, glad)));
      fetch = smoothstep(0.0, 0.32, phase) * safe;
      aim = smoothstep(0.27, 1.0, phase) * safe;
    }
  }
  if (mobile) {
    // Hang at the hip when standing. Tuck the elbow and clear the
    // knee when seated. Both the case and the fingers travel together.
    vec4 pocket = mix(vec4(.36, .16, 1.32, .29), vec4(.035, .19, .39, .16), seatRise);
    pocket = mix(pocket, vec4(.60, .02, 1.48, .46), phoneLow);
    float correction = 0.018 * sin(2.3 * t + 41.0 * h2);
    vec4 take = vec4(0.99 + 0.27 * h7 + correction, 0.04, 1.72 - 0.07 * h7 + 0.10 * h1, 0.29 + 0.17 * h5);
    float lift = max(aim, gTrackShot);
    gArmR = mix(pocket, take, lift);
    vec4 rest = mix(sitL, vec4(0.08 + v * 0.4, 0.05, 0.34 + 0.24 * h6, 0.20), seatRise);
    gArmL = mix(gArmL, rest, fetch);
    ly = mix(ly, gTwist + gTurn - 0.12 + h5 * 0.09, aim * 0.88);
    lp = mix(lp, 0.20 - 0.18 * h7, aim * 0.89);
    gRecord = aim;
  }

  // ---- Duck, then go.
  vec4 coverHead = vec4(2.07 + 0.23 * h4, 0.21 + 0.25 * h5, 1.88 + 0.21 * h6, 0.60);
  vec4 coverL = coverHead, coverR = coverHead + vec4(0.28 * (h3 - 0.5), 0.0, 0.0, 0.0);
  if (gClose) {
    // The first shoulder comes up before the trailing hand. Some shield
    // both ears, others reach over their head or put a hand out to brace.
    float left = step(0.5, h2), lead = 2.0 * left - 1.0;
    vec2 first = vec2(left, 1.0 - left);
    vec4 crown = vec4(2.10 + 0.26 * h4, 0.39 + 0.17 * h5, 1.96 + 0.17 * h6, 0.55 + 0.11 * h8);
    vec4 ear = vec4(1.38 + 0.16 * h3, 0.26 + 0.20 * h7, 2.49 + 0.10 * h4, 0.18);
    vec4 guard = vec4(1.19 + 0.24 * h5, 0.22, 1.91 + 0.27 * h2, 0.39 + 0.15 * h6);
    vec4 brace = vec4(.47 + .40 * h7, .13 + .17 * h5, .41 + .45 * h6, .22);
    // Keep the forearm over the lap while the spectator ducks.
    if (!openGround && !wheels) brace = vec4(.63 + .23 * h7, .16 + .13 * h5, 1.68 + .31 * h6, .28);
    float reflex = fract(h1 + h6);
    vec4 a = reflex < 0.40 ? ear : reflex < 0.67 ? guard : crown;
    vec4 b = reflex < 0.22 ? ear : reflex < 0.73 ? brace : reflex < 0.87 ? ear : crown;
    b += vec4(0.28 * (h3 - 0.5), 0.05 * h4, -0.07, -0.05);
    coverL = mix(b, a, left); coverR = mix(a, b, left);
    float recoil = crouch * (1.0 - crouch);
    coverL.x += lead * 0.55 * recoil; coverR.x -= lead * 0.55 * recoil;
    gTwist += lead * (0.10 + 0.08 * h4) * crouch;
    gRoll += lead * (0.06 + 0.06 * h6) * crouch;
    // A more distant observer tenses up but can remain in their seat.
    if (gesture >= .29 && gesture < .43) {
      float watch = g1 * (1.0 - crouch);
      vec4 concern = h4 < 0.34 ? ear : mouth;
      float freeHand = mobile || serving ? 1.0 : left;
      gArmL = mix(gArmL, concern, freeHand * watch);
      gArmR = mix(gArmR, concern, (1.0 - freeHand) * watch);
    }
    if (!openGround && !wheels) {
      // On stopping shoulder to shoulder keep the hands in front, until
      // there is room for the usual relaxed pose back at the seat.
      float closeRow = smoothstep(0.0, 0.25, shift) * (1.0 - crouch);
      // In a packed stand a relaxed arm can extend into the adjacent
      // seat before its owner starts moving. Only gather low wrists.
      float prepare = smoothstep(.01, .22, afraid) * g1 * (1.0 - crouch) * (1.0 - max(gFilm, fetch)) * (holder ? 0.0 : 1.0);
      vec2 reach = 1.0 - smoothstep(vec2(0.25), vec2(0.70), vec2(gArmL.x, gArmR.x));
      vec2 gather = max(vec2(closeRow), prepare * reach);
      vec4 tuck = vec4(0.55 + 0.26 * h5, 0.06, 1.94 + 0.33 * h3, 0.46);
      vec4 watch = h8 < 0.29 ? ear : h8 < 0.60 ? vec4(0.70, 0.06, 2.08, 0.75)
                           : vec4(0.76 + 0.24 * h6, 0.07, 1.86 + 0.48 * h7, 0.52);
      gArmL = mix(gArmL, mix(tuck, watch, left), gather.x);
      gArmR = mix(gArmR, mix(watch, tuck, left), gather.y);
    }
    float tense = (0.008 + 0.013 * h3) * g1 * (1.0 - crouch);
    gShrug = (0.021 + 0.015 * first) * crouch + (0.63 + 0.37 * first) * tense;
    gReach = (0.021 + 0.017 * first) * crouch + (0.44 + 0.47 * first) * tense;
    gGrip = vec2(0.16 + h4 * 0.18 + 0.13 * g1) * (1.0 - 0.62 * crouch);
    // Raise the clavicle into the reach and open the hand before the
    // arm peaks. A pumping fist closes, a clapping palm stays open.
    vec2 raised = smoothstep(vec2(1.6), vec2(2.74), vec2(gArmL.x, gArmR.x)) * (1.0 - crouch) * (1.0 - afraid);
    gShrug += .041 * raised;
    gReach += .012 * raised;
    gGrip = mix(gGrip, vec2(.07, .09), raised);
    if (jh < .36) gGrip = mix(gGrip, vec2(.12), jenv);
    if (jh > .58 && jh < .74) gGrip.y = mix(gGrip.y, .83, jenv * (1.0 - rightUp));
  }
  // A standing brace reaches through a seated person's knees. Fold
  // towards the pads instead, keeping the right hand free to stow.
  if (wheels) coverL = coverR = vec4(.24, .16, 1.18, .29);
  gArmL = mix(gArmL, coverL, crouch); gArmR = mix(gArmR, coverR, crouch);
  gBend = mix(gBend, mix(0.95, 0.75, seatRise) + 0.24 * (h3 - 0.5), crouch);
  gRoll += 0.21 * (h2 - 0.5) * crouch;
  lp = mix(lp, 0.45, crouch); ly *= 1.0 - 0.7 * crouch;
  if (run > 0.001) {
    // Distance, not wind time, clocks the steps. Reverse the phase on
    // the way home. The head stays level while the shoulders counterturn.
    float drive = smoothstep(1.35, 4.0, abs(speed));
    float cycle = wheels ? 1.69 : (1.74 + 0.54 * h6) * max(scl, 0.79);
    float ph = seed * 40.0 + away * length(gMove) * 6.2831853 / cycle;
    float s1 = sin(ph), c1 = cos(ph), direction = -side * away;
    if (!wheels) {
      float stride = (0.235 + 0.092 * h6) * (0.88 + 0.24 * drive);
      float lift = 0.068 + (0.085 + 0.063 * h1) * drive;
      // Turn on the walking strip in front of the seat, not around its post.
      gMove += fwd * zStand * scl * run;
      gHip.z -= zStand * run;
      gAnkL.z = mix(gAnkL.z, stride * s1, run); gAnkR.z = mix(gAnkR.z, -stride * s1, run);
      gAnkL.y += lift * run * max(c1, 0.0); gAnkR.y += lift * run * max(-c1, 0.0);
      gToe = vec2(max(-s1, 0.0), max(s1, 0.0)) * (0.44 + 0.34 * drive) * run;
      gHip.y -= (0.019 + 0.028 * drive) * run * (0.46 + s1 * s1);
      float swing = (0.34 + 0.21 * h4 + 0.15 * drive) * (s1 - 0.12 * c1);
      float elbow = 0.78 + 0.37 * h7 + 0.44 * drive;
      vec4 driveL = vec4(-swing, 0.085 + 0.10 * h5, elbow - 0.23 * s1, 0.31);
      vec4 driveR = vec4(swing, 0.085 + 0.10 * h8, elbow + 0.23 * s1, 0.30);
      if (gClose) {
        // Shoulder leads the upper arm. Flexion and the closing hand trail
        // its reversal. The phase still comes entirely from metres travelled.
        vec2 sidePhase = vec2(-1.0, 1.0);
        vec2 shoulder = sidePhase * (s1 + 0.19 * c1);
        vec2 lag = sidePhase * (0.78 * s1 - (0.43 + 0.13 * h2) * c1);
        vec2 bias = vec2(h3, h8) - 0.5;
        vec2 liftArm = sidePhase * swing * (1.0 + bias * 0.21) + 0.09 * bias;
        vec2 flex = elbow + lag * (0.22 + 0.11 * h5) + bias * 0.22;
        if (!openGround) {
          // A full running swing can put even the leading elbow in
          // the back of the next person as the row compresses. Step
          // sideways with a short, alternating arm carry.
          liftArm = 0.42 * liftArm + 0.025;
          // Shorten the reach between seats by folding the elbow rather
          // than extending an open palm into the next person's back.
          flex = 2.39 + 0.06 * drive + lag * (0.10 + 0.04 * h5) + bias * 0.11;
          driveL.yw = vec2(0.23 + 0.10 * h5, 0.08 + 0.045 * drive);
          driveR.yw = vec2(0.23 + 0.10 * h8, 0.08 + 0.045 * drive);
        }
        driveL.xz = vec2(liftArm.x, flex.x); driveR.xz = vec2(liftArm.y, flex.y);
        gReach = mix(gReach, shoulder * (0.017 + 0.013 * drive), run);
        gShrug = mix(gShrug, 0.009 * drive + 0.013 * shoulder - sidePhase * (0.004 * c1), run);
        gGrip = mix(gGrip, 0.31 + 0.31 * h2 + 0.19 * drive + 0.13 * lag, run);
      }
      gArmL = mix(gArmL, driveL, run);
      gArmR = mix(gArmR, driveR, run);
    } else {
      // Seated push and recovery, with both hands moving together.
      vec4 push = vec4(-0.35 + 0.46 * s1, 0.17, 0.61 - 0.32 * s1 + 0.17 * c1, 0.09);
      gArmL = mix(gArmL, push, run); gArmR = mix(gArmR, push, run);
    }
    float check = step(0.54, h7) * smoothstep(0.9, 2.0, shift) * (1.0 - smoothstep(2.0, 3.8, shift)) * step(0.0, speed);
    float leanRun = openGround ? 0.07 + drive * (0.12 + 0.13 * h8) : 0.05 + drive * (0.05 + 0.052 * h8);
    gBend = mix(gBend, wheels ? 0.19 + 0.085 * s1 : leanRun, run);
    gTurn = mix(gTurn, direction * (1.57 + (openGround ? 0.29 * away : 0.0)) - (bodyYaw - yaw), run);
    float swingRun = openGround ? 0.135 : 0.055;
    gTwist = mix(gTwist, (wheels ? 0.0 : swingRun * s1) - direction * (openGround ? 0.24 : 0.07) * check, run);
    gRoll = mix(gRoll, wheels ? 0.0 : -0.051 * c1, run);
    if (gClose && !wheels) {
      gBend += run * (0.018 + 0.012 * h2) * s1 * c1;
      gRoll += run * 0.018 * s1;
      if (!openGround) {
        // Protect the near shoulder while turning across the row. Stay
        // tucked until past the neighbour, then make room for arm drive.
        float shield = run * (0.24 + 2.96 * (1.0 - run));
        vec4 guard = vec4(.32 + .10 * h3, 0.11, 2.33 + .08 * h4, .08);
        gArmL = mix(gArmL, guard, shield);
        gArmR = mix(gArmR, guard, shield);
      }
    }
    ly = mix(ly, gTurn + (h4 - 0.5) * 0.25 - direction * 1.08 * check, run);
    lp = mix(lp, 0.03 + 0.14 * h5, run);
  }
  if (wheels) {
    // The chair turns out of its bay, holds its heading while stopped
    // across the front row and rolls backwards on its return.
    gTurn = -side * 1.570796 * smoothstep(0.0, ${TURN_END}, shift) - (bodyYaw - yaw);
    // Clear the next riser with the rear tyre first. Wait for the footrest
    // to swing past the front wall before completing standWheelAdvance.
    gMove += fwd * (${TURN_LEAD} * smoothstep(0.04, 0.115, shift)
                  + ${(ROW_FORWARD - TURN_LEAD).toFixed(4)} * smoothstep(${TURN_MID}, ${TURN_END}, shift));
    gWheel = shift / 0.302;
    // When the queue stops, catch the rims. Leaving the arms extended
    // in a pointing or waving pose reaches into the next person's back.
    gBrake = smoothstep(0.015, 0.22, shift) * (1.0 - smoothstep(0.06, 1.65, abs(speed)));
    gDrive = smoothstep(0.49, 1.0, wheelReady);
    float brace = smoothstep(0.0, 0.43, wheelReady) * (1.0 - run);
    gBend = mix(gBend, 0.18 + 0.085 * crouch, brace);
    gTwist *= 1.0 - 0.86 * brace;
    gRoll *= 1.0 - 0.84 * brace;
    gBend = mix(gBend, 0.13, gBrake);
    gTwist *= 1.0 - gBrake * 0.82;
    gRoll *= 1.0 - gBrake;
  }
  if (!openGround && !wheels) {
    float seated = ${SEAT_SETBACK} * (1.0 - seatRise) / scl;
    // With a shared banner the carriers stand close to their own seat.
    // Join the escape lane as they put it away and take their first step.
    if (holder) seated += .18 * seatRise * (1.0 - smoothstep(0.0, .34, shift)) / scl;
    gHip.z -= seated; gAnkL.z -= seated; gAnkR.z -= seated;
    // Tuck the elbows as people file across the seats. The step delays
    // differ, so their shoulders are closest while turning and stopping.
    float file = smoothstep(0.01, 0.31, shift);
    gFile = file;
    // Turn the hips partway down the aisle while waiting. Rotating
    // square to the track as the stride stops sweeps the other elbow
    // through somebody who has not quite stopped yet.
    float queued = (1.0 - run) * file;
    gTurn = mix(gTurn, -side * .76 - (bodyYaw - yaw), queued);
    gMove += fwd * zStand * scl * queued;
    gHip.z -= zStand * queued;
    gAnkL.z -= zStand * queued;
    gAnkR.z -= zStand * queued;
    gArmL.y = mix(gArmL.y, min(0.09, gArmL.y), file);
    gArmR.y = mix(gArmR.y, min(0.09, gArmR.y), file);
  }
  if (mode >= 2) {                                  // feet follow the slope
    float down = -so * zFoot * (1.0 - seatRise);
    gAnkL.y += down + su * -gAnkL.x; gAnkR.y += down + su * -gAnkR.x;
  }
  if (serving) {
    // Protect the drink or roll at chest level when startled. The elbow
    // folds under the grip and the free arm can still cheer or shield.
    float shield = max(crouch, max(run, uCrowdLook.w > 0.0 ? timing.y : g1));
    vec4 rest = vec4(0.26 + 0.18 * h7, 0.09, 1.60 + 0.18 * h4, 0.30 + 0.16 * h8);
    rest = mix(rest, vec4(0.52, 0.08, 2.12, 0.51), shield);
    gArmR = mix(rest, vec4(0.82, 0.12, 2.09, 0.51), gSip);
    gArmR.y += 0.05 * (1.0 - gSip);
    float loose = seatRise * (1.0 - max(max(jenv, leftUp), shield));
    gArmL = mix(gArmL, vec4(0.075 + 0.07 * h8, 0.14, 0.19 + 0.13 * h5, 0.10), loose);
    gFilm = 0.0;
    if (gClose) {
      gShrug.y = 0.008 * gSip + 0.015 * shield;
      gReach.y = 0.015 * gSip;
    }
  }
  if ((fl & ${F.FLAG}) != 0) {
    float wv = sin(uCrowdFlagPhase * 2.4 + h2 * 6.28);
    // A pole occupies the right hand even when the waving stops.
    // Keep the staff in front of the shoulder as the elbow rises.
    vec4 rest = vec4(.79 + .18 * h4, .09, 1.04, .18);
    vec4 high = vec4(1.65 + .20 * wv, .11 + .085 * wv, .44, .10);
    gArmR = mix(gArmR, mix(rest, high, smoothstep(.05, .44, excite) * flagAction), gHold);
  }
  if (rainy > 0.0) gArmR = mix(gArmR, vec4(.63, .09, 1.21 + gBend, .26), rainy);
  if (wheels && mobile) {
    // Lower the case to the thigh while still in the grasp, then
    // release it before the fingers open and reach past the armrest.
    gTuck = smoothstep(0.0, 0.35, wheelReady) * (1.0 - smoothstep(0.53, 0.65, wheelReady));
    gFilm *= 1.0 - smoothstep(0.28, 0.42, wheelReady);
    gTrackShot *= 1.0 - gTuck;
    gRecord *= 1.0 - gTuck;
  } else {
    gFilm *= (1.0 - max(crouch, run)) * (1.0 - smoothstep(0.02, 0.25, shift));
  }
  if (gClose) {
    gGrip.y = mix(gGrip.y, 0.64, gFilm);
    if (!openGround && !holder) {
      // Let hands settle separately. A drink or a phone occupies the
      // right hand only. Rising and bracing take priority over rest.
      float settle = (1.0 - smoothstep(0.0, 0.61, seatRise)) * (1.0 - smoothstep(0.0, 0.12, afraid))
                   * (1.0 - max(max(g1, crouch), max(run, smoothstep(0.0, 0.25, shift))));
      // A palm already planted on the pad need not lift and return
      // when the standing spectators start their flinch.
      if (wheels) settle = 1.0 - g1;
      gLap.x = settle * (1.0 - max(jenv, leftUp));
      if ((fl & ${F.CUP | F.FLAG | F.UMBRELLA}) == 0) {
        float speaking = chatWindow * step(0.45, h2);
        float reaching = smoothstep(0.0, 0.47, max(phoneLow, max(gFilm, fetch)));
        gLap.y = settle * (1.0 - max(max(jenv, rightUp), max(speaking, reaching)));
      }
    }
    // Each spectator has a different tempo, amplitude and starting
    // beat. Free both hands before reaching for a phone or giving way.
    if (!holder && (fl & ${F.CUP | F.FLAG | F.UMBRELLA}) == 0) {
      float handsFree = (1.0 - max(max(g1, crouch), max(leftUp, rightUp)))
                      * (1.0 - smoothstep(0.0, 0.23, max(afraid, shift)))
                      * (1.0 - smoothstep(0.0, 0.47, max(max(gFilm, fetch), phoneLow)));
      float applause = jh < 0.36 ? jenv : 0.0;
      float clasp = h7 < 0.35 && h4 < 0.62 ? min(gLap.x, gLap.y) : 0.0;
      gJoin = handsFree * min(1.0, applause + clasp);
      if (gJoin > 0.0) {
        float open = smoothstep(0.13, 1.0, abs(sin(bp * 0.85 + 0.24 * sin(pp * 0.63))));
        float up = applause / max(0.001, applause + clasp);
        gHands = mix(vec3(0.0, 0.174, 0.287),
          vec3(open * (0.095 + h6 * 0.051), 0.272 + 0.096 * h2 + 0.022 * pump,
               0.343 + 0.031 * h8 - 0.042 * open), up);
      }
    }
  }
  if (gClose) {
    if (wheels && wheelReady > 0.0) {
      float free = smoothstep(0.0, 0.37, wheelReady);
      gJoin *= 1.0 - free;
      gLap.x = max(gLap.x, free);
      gLap.y = mobile ? smoothstep(0.39, 0.59, wheelReady) : max(gLap.y, free);
    }
    // Keep a hand planted without twisting the ribs over the elbow.
    // The head takes the rest of a glance toward a neighbour.
    float resting = max(gLap.x,gLap.y) * (1.0 - gJoin) * (1.0 - gDrive);
    gTwist *= 1.0 - 0.56 * resting;
    gBend = mix(gBend, clamp(gBend, .037, .255), resting);
  }
  // Keep the pole facing the circuit. The head can still follow a passing car.
  if ((fl & ${F.FLAG}) != 0) {
    gTurn = mix(gTurn, yaw - bodyYaw, .80 * gHold);
    gTwist *= 1.0 - .70 * gHold;
  }
  gHeadYaw = clamp(ly - gTwist - gTurn, -1.15, 1.15);
  gHeadPitch = clamp(lp - gBend * 0.85, -0.85, 0.85);
  // Look across the gap from this neck, not straight out of a tilted
  // chest. Leave a small part of the side glance to the eyes.
  float listen = chatWindow * (1.0 - max(max(stare, run), max(crouch, busy)));
  if (listen > 0.001) {
    int level = (int(iE.y + 0.5) >> ${CHAT_PITCH}) & 15;
    float pitch = float(level == 0 ? 0 : level - 8) * ${CHAT_STEP};
    float nod = 0.045 * sin(3.2 * t + h1 * 7.0) * smoothstep(0.28, 0.92, sin(t * 1.7 + 10.0 * h6));
    float across = partner * (1.39 + 0.047 * sin(1.48 * t + h3 * 13.0)) - (bodyYaw - yaw) - gTurn - gTwist;
    vec3 target = transpose(cMx(gBend) * cMz(gRoll)) * (cMy(across) * cMx(pitch + nod))[2];
    gHeadYaw = mix(gHeadYaw, clamp(atan(target.x, target.z), -1.15, 1.15), listen);
    gHeadPitch = mix(gHeadPitch, clamp(-atan(target.y, length(target.xz)), -0.85, 0.85), listen);
  }
  // Distant heads follow the action even when a phone is lowered.
  if (uCrowdKind != 2.0) {
    gBrowse = min(gFilm, phoneLow) * (1.0 - max(fetch,jenv));
    float reading = gBrowse * (1.0 - clamp(max(stare, g1), 0.0, 1.0));
    // Angle from the eyes to the two reading positions. Let the
    // spectator scan a few rows of the timing screen.
    bool closeRead = ((int(iE.y + 0.5) >> 15) & 7) == 3;
    gHeadYaw = mix(gHeadYaw, closeRead ? -0.345 : -0.287, reading);
    gHeadPitch = mix(gHeadPitch, (closeRead ? 0.479 : 0.493) + 0.024 * sin(t * 1.7 + h2 * 37.0), reading);
  }
  // Only the head origin in the three-point pose needs a jaw angle.
  // The two basis points keep zero alpha. The far ribbons skip this.
  if (uCrowdKind < -0.5 && aPart.x == ${CH.HEAD}.0 && position.y < 0.5 && position.z < 0.5) {
    float ready = 1.0 - smoothstep(0.02, 0.42, max(max(afraid, shift), max(max(gBrowse, fetch), crouch)));
    float sinceBite = pickUp - pause;
    if (serving && pickUp >= 0.32 && pickUp < pause + 1.67) {
      // Keep a seal on the straw. For a roll, part the lips on approach,
      // close on the bite, then chew twice as the hand comes away.
      if (fract(seed * 53.71) < 0.38) {
        float bite = smoothstep(0.88, 1.10, pickUp) * (1.0 - smoothstep(1.18, 1.40, pickUp));
        float chew = smoothstep(0.16, 0.39, sinceBite) * (1.0 - smoothstep(1.15, 1.56, sinceBite));
        float cycles = clamp((sinceBite - 0.16) * (1.70 + h4 * 0.44), 0.0, 2.0);
        float work = 0.5 - 0.5 * cos(cycles * 6.2831853);
        gJaw = (0.58 * bite * gSip + 0.26 * chew * work) * (1.0 - still);
      }
    } else if (chatWindow > 0.01) {
      // Share the turn-taking clock but vary each person's syllables.
      float line = 4.0 * cf, phraseTime = fract(line);
      bool left = mod(floor(line) + floor(cEp), 2.0) > 0.5;
      if (left == (partner > 0.0)) {
        float phrase = smoothstep(0.05, 0.15, phraseTime) * (1.0 - smoothstep(0.74, 0.94, phraseTime));
        float syllable = t * (18.6 + 7.2 * h5) + sin(9.1 * t + 12.0 * h4);
        float word = 0.46 + 0.36 * sin(syllable) + 0.17 * sin(0.57 * syllable + 5.0 * h3);
        gJaw = 0.75 * phrase * max(0.0, word) * chatWindow * (1.0 - busy);
        if (serving && pickUp > 0.32) gJaw *= smoothstep(1.67, 2.0, sinceBite);
      }
    }
    // A short intake of breath from some witnesses only, after the gaze
    // moves to a new incident. Sustained hush is not a trigger.
    if (uCrowdLook.w > 0.0 && uCrowdBeat.z < 0.0 && gesture < 0.43) {
      float end = 0.49 + 0.28 * h2 + distance(wp, uCrowdLook.xyz) / 315.0;
      float intake = response.x * (1.0 - smoothstep(end, end + 0.43, uCrowdBeat.x));
      gJaw = max(gJaw, 0.72 * intake * (1.0 - smoothstep(0.0, 0.35, gSip)));
    }
    gJaw *= ready * (1.0 - max(hush, glad));
  }
  gTurn += bodyYaw - yaw;
  gShoeTurn = 0.0;
  if (!openGround && !wheels && !holder) {
    // Keep the soles in the frame of the tread while the hips and
    // shoulders turn towards the track. Release for the existing aisle
    // move and duck. The wheelchair and banner routes are independent.
    float load = 1.0 - smoothstep(0.0, 1.0, max(max(stepOut, afraid), max(crouch, run)));
    float stand = mode == 1 ? zStand : (.079 + .036 * h4) / scl;
    float stagger = .048 * (h4 - .5);
    float width = .094 + .021 * h6;
    // Only a wave gives advance notice of the next rise. A warning
    // needs the full interval to lower a drink and move out of the seat.
    float ready = smoothstep(0.0, .18, riseCue);
    float lift = mix(seatRise, smoothstep(.15, 1.0, seatRise), ready);
    float forward = mix(seatRise, smoothstep(.01, .87, seatRise), ready);
    vec3 hip = vec3(.016 * sway * lift, mix(hipSit, legs, lift), mix(-(${SEAT_SETBACK} + .045) / scl, stand + .009, forward));
    // Short legs dangle until the pelvis moves off the pan. Keep the
    // leg within reach, then take weight on the same spot all the way up.
    float drop = .07;
    if (mode == 0 && (fl & ${F.KID}) != 0) {
      // A child's shins clear the lip before the toes reach the floor.
      // For short legs the high seat is a step down rather than up.
      float off = smoothstep(.025, .64, seatRise);
      float swing = 1.0 - smoothstep(.03, .48, seatRise);
      width = mix(width, .085 + .055 * h6, swing);
      stagger = mix(stagger, .10 * (h4 - .5), swing);
      stand = mix(stand, (.07 + .05 * h4) / scl + .5 * stagger, swing);
      drop += max(0.0, hipSit - .53) * (1.0 - off);
      float unseat = smoothstep(.38, .64, seatRise) * (1.0 - smoothstep(.64, 1.0, seatRise));
      hip.y -= .069 * unseat;
    }
    vec3 left = vec3(width, drop, stand - .5 * stagger);
    vec3 right = vec3(-width, drop, stand + .5 * stagger);
    float unturn = (h7 - .5) * (mode == 0 ? .16 : .5) - gTurn;
    mat3 tread = cMy(unturn);
    gAnkL = mix(gAnkL, tread * left, load);
    gAnkR = mix(gAnkR, tread * right, load);
    gShoeTurn = unturn * load;
    gHip = mix(gHip, tread * hip, load);
    // Flex the trunk before the seat unloads. Let the legs finish
    // extending as the upper body straightens above the feet.
    float leanIn = smoothstep(0.0, .33, seatRise) * (1.0 - smoothstep(.33, .97, seatRise));
    gBend += ready * load * (.54 * leanIn - .45 * rising);
  }
}

// Keep the same handle angle while moving between the detailed hand
// and its simpler stand-in. Tilt the canopy back over the carrier.
mat3 cShaft(bool flag, float seed) {
  float sway = flag ? -.15 * (1.0 - gPut) * sin(uCrowdFlagPhase * 2.4 + fract(seed * 41.37) * 6.28 - .5) : .14;
  float tip = flag ? .06 : -.20 + .04 * sin(uWindTime * 1.1 + seed * 30.0);
  return cMz(sway) * cMx(tip);
}

// Swing a rigid limb to its solved endpoint, retaining its axial twist.
// The down-and-out elbow pole excludes a 180-degree flip.
mat3 cSwing(vec3 from, vec3 to) {
  vec3 v = cross(from, to);
  mat3 K = mat3(0.0,v.z,-v.y, -v.z,0.0,v.x, v.y,-v.x,0.0);
  return mat3(1.0) + K + (K * K) * (1.0 / max(0.00001, 1.0 + dot(from, to)));
}

// Width, thumb reach and the space between fingers vary across the
// six adult meshes. Keep a fixed pinch in each forearm frame throughout
// the draw. The back of the phone rests against two finger pads.
mat3 cHandset(int body, out vec3 at, out float curl) {
  vec3 lens, edge;
  if (body == 1) {
    at = vec3(0.0815, -0.3937, 0.0088); curl = 0.330;
    lens = vec3(-0.7657, -0.4297, -0.4786); edge = vec3(0.6393, -0.4265, -0.6398);
  } else if (body == 3) {
    at = vec3(0.1089, -0.4244, -0.0021); curl = 0.880;
    lens = vec3(-0.2558, 0.1932, -0.9472); edge = vec3(0.9632, -0.0334, -0.2669);
  } else if (body == 4) {
    at = vec3(0.0883, -0.4274, 0.0336); curl = 0.420;
    lens = vec3(-0.8308, -0.1927, -0.5222); edge = vec3(0.5566, -0.2862, -0.7799);
  } else if (body == 5) {
    at = vec3(0.0562, -0.4095, 0.0072); curl = 0.210;
    lens = vec3(-0.8452, -0.0808, -0.5283); edge = vec3(0.5289, -0.2678, -0.8053);
  } else if (body == 6) {
    at = vec3(0.0562, -0.4069, 0.0025); curl = 0.340;
    lens = vec3(-0.7968, -0.3421, -0.4980); edge = vec3(0.5647, -0.1283, -0.8153);
  } else {
    at = vec3(0.0708, -0.3931, 0.0236); curl = 0.350;
    lens = vec3(-0.7654, -0.4305, -0.4784); edge = vec3(0.6294, -0.3457, -0.6960);
  }
  return mat3(edge, cross(lens, edge), lens);
}

// Wrist position over the moving thigh, measured on the skinned hands
// and clothes. Each row gives distance along the thigh, height above
// the bone and the fall in the fabric towards the knee. The fingers
// sit differently on the left and right hands of the same mesh.
vec3 cLapProfile(int body, float side) {
  if (body == 1) return vec3(.189, .1395 - side * .0025, .285 - side * .075);
  if (body == 2) return vec3(.175, .1530 + side * .0030, .225);
  if (body == 3) return vec3(.269, .1700 - side * .0010, .170 - side * .070);
  if (body == 4) return vec3(.222, .1475 - side * .0005, .300 + side * .050);
  if (body == 5) return vec3(.258, .1280 - side * .0015, -side * .050);
  if (body == 6) return vec3(.237, .1545 + side * .0020, .120);
  return vec3(.189, .1405 - side * .0035, .130 - side * .010);
}

void cRestArm(vec3 shoulder, vec3 target, vec3 pole, float forearm,
              vec3 across, float amount, inout mat3 upper, inout mat3 lower, inout vec3 elbow) {
  vec3 axis = target - shoulder;
  float d0 = length(axis), d = clamp(d0, 0.18, C_UARM + forearm - 0.003);
  axis /= max(0.00001, d0);
  float a = (d*d + C_UARM*C_UARM - forearm*forearm) / (2.0*d);
  vec3 outwards = normalize(pole - axis * dot(pole, axis));
  vec3 drop = axis * a + outwards * sqrt(max(0.0, C_UARM*C_UARM - a*a));
  vec3 y = normalize(drop - d * axis);
  vec3 x = normalize(across - y * dot(y, across));
  upper = cSwing(-upper[1], normalize(mix(-upper[1], drop / C_UARM, amount))) * upper;
  elbow = shoulder - upper[1] * C_UARM;
  y = normalize(mix(lower[1], y, amount));
  vec3 z = normalize(cross(mix(lower[0], x, amount), y));
  lower = mat3(cross(y, z), y, z);
}

// The prop axis is perpendicular to the line from wrist to grip. Its
// projection along the entire arm is solely the wrist pivot, 241 mm
// from the elbow. The pose alpha stores the sine for the holding hand.
float cWrist(inout vec3 grasp, vec3 direction, vec3 up) {
  float s = clamp(dot(direction, up) * (length(grasp) / 0.241), -0.79, 0.79);
  grasp.yz = vec2(-0.241 - 0.090 * sqrt(1.0 - s*s), -0.090 * s);
  return s;
}

// Rotate the forearm round the line through the elbow and sleeve so the
// thumb tracks the upright cup even when the elbow tucks under the chin.
mat3 cServeFrame(vec3 direction, vec3 up) {
  vec3 across = normalize(cross(direction, up));
  return mat3(direction, across, cross(direction, across));
}

vec3 slotColor(int slot, int fl, int kinds, out vec3 sec) {
  vec3 shirt = cUnpack(iC.x), trim = cUnpack(iC.y), hair = cUnpack(iD.x), skin = cUnpack(iC.w);
  int head = (kinds >> 6) & 7;
  float wetCoat = (fl & ${F.PONCHO}) != 0 ? smoothstep(0.25, 0.5, uCrowdWet) : 0.0;
  vec3 coat = fract(iB.x * 311.7) < 0.45 ? vec3(0.62, 0.70, 0.76) : fract(iB.x * 311.7) < 0.75 ? vec3(0.72, 0.52, 0.06) : vec3(0.10, 0.22, 0.46);
  sec = shirt;
  // Each slot selects one colour. A single exit keeps the compiler from
  // expanding the rest of the vertex shader after each return.
  vec3 pri = vec3(0.035, 0.037, 0.042);
  if (slot == ${SL.SHIRT}) { sec = mix(trim, coat * 0.85, wetCoat); pri = mix(shirt, coat, wetCoat); }
  if (slot == ${SL.SLEEVE}) pri = mix((fl & ${F.RAGLAN}) != 0 ? trim : shirt, coat, wetCoat);
  if (slot == ${SL.FOREARM}) { vec3 c = (fl & ${F.LONG_SLEEVE}) != 0 ? ((fl & ${F.RAGLAN}) != 0 ? trim : shirt) : skin; pri = mix(c, coat, wetCoat); }
  if (slot == ${SL.HAND} || slot == ${SL.SKIN}) pri = skin;
  if (slot == ${SL.HAIR}) pri = mix(hair, coat, wetCoat);
  if (slot == ${SL.HEAD}) { sec = head == ${HEADS.SHAVED} ? skin * 0.82 : hair; pri = skin; }
  if (slot == ${SL.HAT}) { vec3 c = head == ${HEADS.SHAVED} ? skin * 0.94 : head == ${HEADS.HAIR} || head == ${HEADS.LONG} ? hair : cUnpack(iE.w); pri = mix(c, coat, wetCoat); }
  if (slot == ${SL.THIGH}) pri = cUnpack(iC.z);
  if (slot == ${SL.SHIN}) pri = (fl & ${F.SHORTS}) != 0 ? skin : cUnpack(iC.z);
  if (slot == ${SL.SHOE}) pri = fract(iB.x * 61.7) < 0.45 ? vec3(0.55, 0.55, 0.53) : fract(iB.x * 61.7) < 0.7 ? vec3(0.16, 0.09, 0.05) : vec3(0.02, 0.02, 0.025);
  if (slot == ${SL.SEAT}) pri = cUnpack(iE.x);
  if (slot == ${SL.TRIM}) pri = mix(cUnpack(iE.w) * 0.8, coat, wetCoat);
  if (slot == ${SL.PAPER} || slot == ${SL.LID}) pri = vec3(0.80, 0.77, 0.67);
  if (slot == ${SL.STRAW}) pri = vec3(0.72, 0.13, 0.04);
  if (slot == ${SL.WRAP}) pri = fract(iB.x * 33.41) < 0.55 ? vec3(0.79, 0.73, 0.64) : vec3(0.54, 0.31, 0.15);
  if (slot == ${SL.BUN}) pri = vec3(0.82, 0.39, 0.11);
  if (slot == ${SL.LINK}) pri = vec3(0.38, 0.052, 0.023);
  if (slot == ${SL.MUSTARD}) pri = vec3(0.92, 0.57, 0.016);
  if (slot == ${SL.CUP}) pri = fract(iB.x * 77.1) < 0.5 ? vec3(0.62, 0.60, 0.55) : vec3(0.45, 0.05, 0.04);
  if (slot == ${SL.CLOTH} || slot == ${SL.BANNER}) { sec = trim; pri = shirt; }
  if (slot == ${SL.GORE}) pri = fract(iB.x * 7.7) < 0.5 ? trim : shirt;
  if (slot == ${SL.STEEL} || slot == ${SL.SPOKE}) pri = vec3(0.42, 0.44, 0.47);
  if (slot == ${SL.HANDRIM}) pri = vec3(0.25, 0.27, 0.30);
  if (slot == ${SL.SCREEN}) pri = vec3(0.35, 0.52, 0.80);
  if (slot == ${SL.PHONE}) {
    float tone = fract(iB.x * 47.3);
    pri = tone < 0.60 ? vec3(0.045, 0.051, 0.069) : tone < 0.87 ? vec3(0.16, 0.20, 0.22) : vec3(0.36, 0.091, 0.057);
  }
  if (slot == ${SL.GLASS}) pri = vec3(0.012, 0.013, 0.016);
  return pri;
}

float cHas(int fl, int bit) { return (fl & bit) != 0 ? 1.0 : 0.0; }

void crowdVertex(out vec3 oPos, out vec3 oNrm) {
  oPos = iA.xyz; oNrm = vec3(0.0, 1.0, 0.0);
  vCUv = vec2(0.625, 0.5625); vCPri = vec4(0.0); vCSec = vec4(0.0);
  float seed = iB.x, scl = iB.w, w = aPart.y;
  int fl = int(iB.z + 0.5), kinds = int(iE.y + 0.5), head = (kinds >> 6) & 7;
  int chain = int(aPart.x + 0.5), slot = int(aPart.z + 0.5), vis = int(aPart.w + 0.5);

  bool farStand = uCrowdKind == 2.0;
  bool roll = fract(seed * 53.71) < 0.38;
  // ---- Detail level of this person. The change-over distance differs per person, so a stand never changes at once.
  vec3 toCam = cameraPosition - (iA.xyz + vec3(0.0, 0.8, 0.0));
  float dCam = length(toCam), nearR = uCrowdLod.x * (0.86 + 0.14 * fract(seed * 73.1)), midR = uCrowdLod.y * (0.84 + 0.16 * fract(seed * 37.7));
  bool show = uCrowdKind < -0.5 ? true : uCrowdKind < 0.5 ? dCam < nearR : uCrowdKind < 1.5 ? dCam >= nearR && dCam < midR : uCrowdKind < 2.5 ? dCam >= midR : dCam < uCrowdLod.z;
  show = show && ((fl & ${F.SMASHED}) == 0 || (vis != ${VIS.SEAT} && uCrowdEvac[0].w + uCrowdEvac[1].w > 0.02));
  // Parts that this person does not have: hats, hair, glasses, things in the hand, the seat.
  bool visor = head == ${HEADS.CAP} || head == ${HEADS.BACKWARDS} || head == ${HEADS.LONG_CAP};
  bool longHair = head == ${HEADS.LONG} || head == ${HEADS.LONG_CAP};
  show = show && (vis == ${VIS.PROP} || (fl & (vis == ${VIS.SEAT} ? ${F.SEAT} : ${F.PERSON})) != 0);
  show = show && (vis != ${VIS.DOME} || head != ${HEADS.SHAVED}) && (vis != ${VIS.VISOR} || visor) && (vis != ${VIS.BRIM} || head == ${HEADS.HAT}) && (vis != ${VIS.LONG_HAIR} || longHair);
  show = show && (vis != ${VIS.GLASSES} || (fl & ${F.GLASSES}) != 0) && (vis != ${VIS.EARS} || (fl & ${F.EARS}) != 0) && (vis != ${VIS.CUP} || (fl & ${F.CUP}) != 0) && (vis != ${VIS.PHONE} || (fl & ${F.CUP | F.BANNER | F.UMBRELLA | F.FLAG}) == 0);

  if (vis == ${VIS.CUP} && uCrowdKind < 0.5) show = show && (roll == (slot >= ${SL.BUN}));
  show = show && (abs(uCrowdKind) > 0.5 || uCrowdClose < 0.5 || vis == ${VIS.SEAT} || vis == ${VIS.PHONE} || vis == ${VIS.CUP});

  if (show) {
    vec3 sec, pri = slotColor(slot, fl, kinds, sec);
    float ao = 1.0, glow = 0.0, hgt = 1.0;
    vec3 p = position, n = normal, q = p, m = n;
    float su = floor(iD.w / 4096.0), so = iD.w - su * 4096.0;
    su = su / 2047.5 - 1.0; so = so / 2047.5 - 1.0;
    vec2 flagUv = vec2(0.75 + 0.125 * (float((kinds >> 4) & 1) + aUv.x), 0.5 + 0.125 * (float((kinds >> 5) & 1) + aUv.y));

    if (chain == ${CH.SEAT}) {
      ao = mix(0.42, 1.0, smoothstep(0.05, 0.85, p.y)) * ((fl & ${F.PERSON}) != 0 ? 0.72 : 1.0);
      mat3 Y = cMy(iA.w);
      oPos = iA.xyz + Y * p; oNrm = Y * n;
    } else if (chain == ${CH.BLANKET}) {
      p.y += -p.x * su - p.z * so;
      mat3 Y = cMy(iA.w);
      oPos = iA.xyz + Y * p; oNrm = normalize(Y * vec3(su, 1.0, so));
      vCUv = (vec2(((kinds >> 5) & 1) != 0 ? 3.0 : 1.0, 0.5) + vec2(0.03 + aUv.x * 0.94, 0.02 + aUv.y * 0.46)) * 0.25;   // tartan or stripes
    } else {
      gClose = !farStand && (uCrowdKind < -0.5 || (uCrowdClose > 0.5 && dCam < nearR));
      crowdDrive(seed, fl, scl);
      float girth = iE.z, kid = cHas(fl, ${F.KID}), slight = cHas(fl, ${F.SLIGHT});
      // The skeleton, once. sg: this vertex belongs to the left (+1) or the right (-1) side.
      float sg = chain == ${CH.ARM_L} || chain == ${CH.LEG_L} || chain == ${CH.FOOT_L} || chain == ${CH.BANNER} ? 1.0 : -1.0;
      vec4 arm = sg > 0.0 ? gArmL : gArmR;
      mat3 C = cMy(gTwist) * cMx(gBend) * cMz(gRoll);
      vec3 co = gHip + vec3(0.0, C_HIP + C_WAIST, 0.0);
      vec3 sh = vec3(sg * C_SHX * (1.0 - 0.09 * slight + 0.12 * girth * (1.0 - slight)), C_SHY, 0.0);
      if (gClose && ((fl & ${F.BANNER}) == 0 || gHold < 1.0) && (chain == ${CH.ARM_L} || chain == ${CH.ARM_R} || chain == ${CH.FLAG} || chain == ${CH.CANOPY} || chain == ${CH.BANNER})) {
        // The forearm folds inwards only once the elbow is in front of
        // the ribs. A fuller waist needs a wider swing and earlier lift.
        float wide = mix(max(step(0.13001, girth) * (1.0 - slight), 0.33 * slight), 0.58, kid);
        if (chain == ${CH.BANNER}) wide = 0.0;
        float away = 1.0 - smoothstep(0.12, 0.94, arm.x);
        float crossBody = smoothstep(0.68, 1.12, arm.w) * (1.0 - smoothstep(0.75, 1.30, arm.x));
        arm.x += crossBody * (0.07 + 0.21 * wide);
        arm.y = max(arm.y, (0.235 + 0.17 * wide) * away + 0.06 * wide);
        if (sg > 0.0 && (fl & ${F.CUP}) != 0 && arm.x < 0.45) {
          float loose = ((kinds >> 15) & 7) == 6 ? 0.32 : 0.20;
          arm.y = mix(arm.y, loose, 1.0 - smoothstep(0.18, 0.45, arm.x));
        }
        // A relaxed arm hangs below the shoulder. Splaying it to
        // clear the stomach can put it through the next seat's shirt.
        // A standing fan next to a seated neighbour has the latter's
        // shoulder beside the elbow. Give that arm a narrower arc.
        int shape = (kinds >> 15) & 7;
        float rowTuck = (fl & ${F.MODE}) == 1 ? .010 : 0.0;
        if (shape == 3 && (fl & ${F.CUP | F.FLAG | F.UMBRELLA | F.BANNER}) == 0) {
          arm.y = min(arm.y, 0.218 - rowTuck + 0.23 * smoothstep(0.28, 0.67, arm.x));
        }
        // Give the near forearm a clear arc around the lower ribs.
        // Fold across the chest after the elbow clears the widest part.
        if (shape == 3 || shape == 4 || shape == 5) {
          float low = 1.0 - smoothstep(.12, .85, arm.x);
          if (shape == 3) {
            arm.x += .135 * low;
            arm.y = max(arm.y, mix(.214 - rowTuck + .022 * smoothstep(.4,.88,arm.z), .275, gFile) * low);
          }
          if (shape == 5) arm.y = max(arm.y, .246 * low);
          if (shape == 4) arm.y = mix(arm.y, min(arm.y, .205), (1.0 - gFile) * low);
          if (shape == 3 && (fl & ${F.CUP}) != 0 && sg < 0.0) arm.y = max(arm.y,.34 * low);
        }
        if (sg < 0.0 && gFilm > 0.0) arm.y = mix(arm.y, min(0.23, arm.y), smoothstep(0.0, .5, gFilm));
        arm.w = min(arm.w, 0.04 + 1.20 * smoothstep(0.04, 0.64 + 0.20 * wide, arm.x));
        float settled = (sg > 0.0 ? gLap.x : gLap.y) * (1.0 - gDrive);
        bool coat = ((kinds >> 15) & 7) == 6;
        sh += settled * vec3(sg * (coat ? 0.025 : 0.015), -0.018, 0.038);
        if (shape == 3) sh.z += (1.0 - gJoin) * .021 * settled;
        sh.x += sg * (0.010 + 0.018 * wide);
        sh.y += sg > 0.0 ? gShrug.x : gShrug.y;
        sh.z += sg > 0.0 ? gReach.x : gReach.y;
        gCurl = sg > 0.0 ? gGrip.x : gGrip.y;
        if (sg < 0.0 && (fl & (${F.FLAG} | ${F.UMBRELLA})) != 0) gCurl = max(gCurl, gHold * 0.85);
      }
      // A carrier and its prop may straddle a detail boundary. Use the
      // same shoulder and finger grip on both sides and at every LOD.
      if ((fl & ${F.BANNER}) != 0) {
        float lift = smoothstep(1.6, 2.74, arm.x);
        sh = mix(sh, vec3(sg * (C_SHX + 0.006), C_SHY + 0.041 * lift, 0.012 * lift), gHold);
        gCurl = mix(gCurl, 0.92, gHold);
      }
      mat3 UA = C * (cMx(-arm.x) * cMz(sg * arm.y) * cMy(-sg * arm.w));
      mat3 FA = UA * cMx(-arm.z);
      vec3 shoulder = co + C * sh, elbow = shoulder - UA[1] * C_UARM, hand = elbow + FA[1] * ${(HAND_Y + UARM).toFixed(3)};
      mat3 HM = C * (cMy(gHeadYaw) * cMx(gHeadPitch));
      vec3 neck = co + C * vec3(0.0, C_NECK, 0.0);
      // Solve the pose and the separate prop pass from the very same
      // grip, so detailed skinned fingers follow through the entire lift.
      vec3 item = hand;
      mat3 upright = mat3(1.0);
      if (chain == ${CH.ARM_R} && (fl & ${F.CUP}) != 0) {
        vec3 up = normalize(mix(vec3(0.0, 1.0, 0.0), HM * (roll ? vec3(0.10, 0.51, -0.85) : vec3(0.07, 0.74, -0.67)), gSip));
        vec3 side = normalize(cross(up, C[2]));
        upright = mat3(side, up, cross(side, up));
        vec3 grasp = vec3(0.062, -0.349, -0.016), lips = vec3(0.0, 0.068, 0.098);
        vec3 direction = normalize(FA * grasp);
        // The detailed hand closes around the same axis as the prop.
        // Between bites it stays upright while the wrist yields.
        float bend = 0.0;
        if (gClose) {
          grasp = lifeGripCenter(-1.0, 1.0);
          lips.yz = lifeLip((kinds >> 15) & 7, seed) - vec2(0.016, 0.0);
          direction = normalize(FA * grasp);
          bend = cWrist(grasp, direction, up);
        }
        item = elbow + direction * length(grasp);
        if (gSip > 0.0001) {
          vec3 contact = neck + HM * lips - upright * (roll ? vec3(0.0, 0.114, 0.008) : vec3(0.0, 0.157, 0.0));
          vec3 path = mix(item, contact, gSip) + C[2] * (0.14 * gSip * (1.0 - gSip));
          vec3 axis = path - shoulder;
          float d0 = length(axis);
          axis /= max(0.0001, d0);
          int diner = (kinds >> 15) & 7;
          float width = diner == 3 ? .213 : diner == 4 ? .143 : .100;
          vec3 pole = mix(elbow - shoulder, C * vec3(-width, -0.28, -0.015), gSip);
          vec3 outwards = normalize(pole - axis * dot(pole, axis));
          vec3 solved = elbow;
          // The wrist bend shortens the elbow-to-grip distance. Settle
          // that distance and the elbow together before moving the cup.
          for (int j = 0; j < 3; ++j) {
            float forearm = length(grasp);
            float d = clamp(d0, 0.202, C_UARM + forearm - 0.003);
            float along = (d*d + C_UARM*C_UARM - forearm*forearm) / (2.0*d);
            solved = shoulder + axis * along + outwards * sqrt(max(0.0, C_UARM*C_UARM - along*along));
            direction = normalize(shoulder + axis*d - solved);
            if (gClose) bend = cWrist(grasp, direction, up);
            else break;
          }
          UA = cSwing(-UA[1], normalize(solved - shoulder)) * UA;
          FA = cSwing(normalize(FA * grasp), direction) * FA;
          elbow = solved;
        }
        if (gClose) {
          vec3 tip = vec3(0.0, -bend, sqrt(max(0.0, 1.0 - bend*bend)));
          FA = cServeFrame(direction, up) * transpose(cServeFrame(normalize(grasp), tip));
          up = FA * tip;
          side = normalize(cross(up, C[2]));
          upright = mat3(side, up, cross(side, up));
          gCurl = bend;
        }
        hand = elbow + FA[1] * ${(HAND_Y + UARM).toFixed(3)};
        item = elbow + FA * grasp;
      }
      if (gClose && (chain == ${CH.ARM_R} || chain == ${CH.FLAG} || chain == ${CH.CANOPY}) &&
          (fl & ${F.UMBRELLA | F.FLAG}) != 0) {
        bool flag = (fl & ${F.FLAG}) != 0;
        float open = smoothstep(0.25, 0.45, uCrowdWet);
        if ((flag ? gHold : open * gHold) > .02) {
          upright = cShaft(flag, seed);
          vec3 grasp = lifePoleCentre();
          vec3 direction = normalize(FA * grasp);
          // Drive the pole from the elbow. Bring the forearm across
          // the shaft first so the wrist only makes a small correction.
          float slope = dot(direction, upright[1]);
          vec3 planar = direction - upright[1] * slope;
          float reach = clamp(slope, -.205, .205);
          direction = normalize(planar) * sqrt(1.0 - reach * reach) + upright[1] * reach;
          float pitch = cWrist(grasp, direction, upright[1]);
          vec3 tip = vec3(0.0, -pitch, sqrt(1.0 - pitch * pitch));
          FA = cServeFrame(direction, upright[1]) * transpose(cServeFrame(normalize(grasp), tip));
          upright = cSwing(upright[1], normalize(FA * tip)) * upright;
          hand = elbow + FA * grasp;
          gCurl = 2.0 + pitch;
        }
      }
      if (!farStand && chain == ${CH.ARM_R} && max(gFilm,gTuck) > 0.0 && (fl & ${F.CUP | F.BANNER | F.UMBRELLA | F.FLAG}) == 0) {
        vec3 pinch;
        float curl;
        mat3 localFrame = cHandset((kinds >> 15) & 7, pinch, curl);
        if (gBrowse > 0.0) {
          // The reader can only see the display if its back points
          // away from the eyes. Keep the same finger contacts as when
          // filming. The shoulder and elbow adapt to the grip instead.
          bool wide = ((kinds >> 15) & 7) == 3;
          vec3 display = co + C * (wide ? vec3(-0.128, 0.447, 0.356) : vec3(-0.118, 0.421, 0.400));
          vec3 eyes = neck + HM * vec3(0.0, 0.145, 0.089);
          mat3 rest = FA;
          cRestArm(shoulder, display, C * vec3(wide ? -.337 : -.233, -.75, -.4),
                   length(pinch), C[0], gBrowse, UA, rest, elbow);
          mat3 readPose = cServeFrame(normalize(display - elbow), normalize(display - eyes))
                        * transpose(cServeFrame(normalize(pinch), localFrame[2]));
          vec3 y = normalize(mix(FA[1], readPose[1], gBrowse));
          vec3 z = normalize(cross(mix(FA[0], readPose[0], gBrowse), y));
          FA = mat3(cross(y, z), y, z);
        }
        upright = FA * localFrame;
        float frameShot = max(gRecord, gTrackShot);
        if (frameShot > 0.0) {
          // Frame the subject with the forearm and phone as a single
          // unit. Turning only the case would slice through the fingers.
          vec3 subject = transpose(cMy(iA.w + gTurn)) * (uCrowdLook.xyz - iA.xyz - gMove);
          vec3 view = normalize(subject - (elbow + FA * pinch) * scl);
          if (gTrackShot > gRecord) view = normalize(vec3(sin(gViewYaw), -.035, cos(gViewYaw)));
          vec3 back = normalize(mix(upright[2], view, frameShot));
          vec3 right = normalize(cross(mix(upright[1], vec3(0.0, 1.0, 0.0), frameShot), back));
          upright = mat3(right, cross(back, right), back);
          FA = upright * transpose(localFrame);
        }
        if (gTuck > 0.0) {
          // Leave space for the ribs during a forward flinch. Keep
          // the case outside the chest and over the near thigh.
          vec3 pocket = vec3(-.135, .711, .254) / scl;
          mat3 rest = FA;
          cRestArm(shoulder, pocket, vec3(-.62, -.79, -.59), length(pinch), C[0], gTuck, UA, rest, elbow);
          mat3 low = cServeFrame(normalize(pocket - elbow), vec3(0.0, -1.0, 0.0))
                   * transpose(cServeFrame(normalize(pinch), localFrame[2]));
          vec3 y = normalize(mix(FA[1], low[1], gTuck));
          vec3 z = normalize(cross(mix(FA[0], low[0], gTuck), y));
          FA = mat3(cross(y,z), y, z);
          upright = FA * localFrame;
        }
        item = elbow + FA * pinch;
        item.yz -= vec2(0.092, 0.103) * gTuck * (1.0 - gFilm);
        gCurl = mix(gCurl, curl, smoothstep(0.0, 0.5, gFilm));
      }
      // Hip and ankle are given; the knee goes where two bones of fixed length put it.
      vec3 H = gHip + vec3(sg * ${HIP_X}, 0.0, 0.0), A = sg > 0.0 ? gAnkL : gAnkR, d = A - H, ax = normalize(d);
      float l2 = C_SHIN - 0.07, L = clamp(length(d), 0.14, (C_THIGH + l2) * 0.998);
      float ck = clamp((C_THIGH * C_THIGH + L * L - l2 * l2) / (2.0 * C_THIGH * L), -1.0, 1.0);
      vec3 want = vec3(sg * gKneeOut, 0.55, 1.0), kd = normalize(want - ax * dot(want, ax));
      vec3 K = H + ax * (C_THIGH * ck) + kd * (C_THIGH * sqrt(1.0 - ck * ck)), E = H + ax * L;
      vec2 cuff = vec2(0.0);
      float lap = sg > 0.0 ? gLap.x : gLap.y;
      if (lap > 0.0 && (chain == ${CH.ARM_L} || chain == ${CH.ARM_R})) {
        // Use the actual upper surface of this thigh. This includes its
        // outward turn, so the wrist stays planted as the chest turns.
        int body = (kinds >> 15) & 7;
        vec3 ty = normalize(H - K), top = normalize(kd - ty * dot(kd, ty));
        vec3 profile = cLapProfile(body, sg);
        // Short hems expose the tapered leg under a finger. Follow
        // that profile separately on each side, in millimetres.
        bool shorts = (fl & ${F.SHORTS}) != 0 && body < 5;
        float slide = fract(seed * (sg > 0.0 ? 171.3 : 133.7)) - 0.5;
        if (shorts) slide *= 0.85;
        float shiftHand = (body == 2 ? 0.024 : 0.042) * slide;
        float reach = profile.x + shiftHand;
        float height = profile.y - profile.z * shiftHand + 0.036 * (girth - (body == 3 ? 0.24 : body == 4 ? 0.05 : 0.0));
        if (shorts) {
          float drop = 0.0;
          if (body == 0) drop = sg > 0.0 ? 1.8 - 5.0 * slide : 5.3 + 6.5 * slide;
          if (body == 1) drop = sg > 0.0 ? 5.9 - 16.0 * slide * slide : 13.0 - 49.0 * slide * slide - 8.0 * slide;
          if (body == 2) drop = sg > 0.0 ? 8.4 - 10.0 * slide : 5.0;
          if (body == 4) drop = max(0.0, 9.0 + sg * 1.6 - (17.0 - sg * 2.0) * slide);
          height -= 0.001 * drop;
        }
        vec3 target = H - ty * reach + top * height;
        vec3 pole = C * (body == 3 ? vec3(sg, -.21, .016)
                              : body == 4 || body == 5 ? vec3(sg * .85, -.36, -.37)
                              : vec3(sg * 0.64, -0.55, -0.60));
        if ((fl & ${F.WHEELS}) != 0) {
          // Rest the heel of the palm on the pad and let the fingers
          // hang over its front edge, clear of the wheel and lap.
          float height = body == 6 ? 0.024 : body == 5 ? 0.032 : 0.039;
          target = vec3(sg * 0.230, 0.705, 0.174) / scl + vec3(0.0, height, 0.0);
          top = vec3(0.0, 1.0, 0.0);
          pole = vec3(sg * (body == 3 ? .32 : body == 4 ? .202 : .134), -1.0, -.49);
          ty = vec3(0.0, 0.0, -1.0);
        }
        cRestArm(shoulder, target, pole, 0.241, sg * top, lap, UA, FA, elbow);
        vec3 along = normalize(ty + 0.13 * sg * cross(ty, top));
        cuff = lap * asin(clamp(vec2(sg * dot(FA[1], top), dot(FA[2], along)), vec2(-0.80, -0.408), vec2(0.89, 0.408)));
        gCurl = mix(gCurl, 0.08, lap);
      }
      if (!farStand && gJoin > 0.0 && (chain == ${CH.ARM_L} || chain == ${CH.ARM_R})) {
        // Bring the two palms to a single point in the chest frame.
        // Match their inner surfaces after finger flex, not the wrists.
        int body = (kinds >> 15) & 7;
        float inset = body == 0 ? 0.049 : body == 1 ? 0.043 : body == 2 ? 0.047
                    : body == 3 ? 0.045 : body == 4 ? 0.042 : body == 5 ? 0.039 : 0.025;
        vec3 target = co + C * vec3(sg * (inset + gHands.x), gHands.yz);
        // Rest the clasp farther along the lap on a fuller build.
        // This keeps the palm upright within the wrist flexion limit.
        if (body == 3) target += C * vec3(.0, .018, .101) * min(gLap.x, gLap.y);
        // Slip the elbows past the ribs as the palms meet, then
        // tuck them in as the arms open in the next seat's direction.
        float spread = smoothstep(0.0, 0.13, gHands.x);
        vec3 pole = mix(vec3(sg * 0.39, -0.63, -0.19), vec3(sg * 0.20, -0.68, -0.46), spread);
        if (body == 6) pole.x += sg * 0.088;
        if (body == 3) pole = mix(vec3(sg * .58, -.61, -.138), vec3(sg * .45, -.68, -.27), spread);
        cRestArm(shoulder, target, C * pole,
                 0.241, C[0], gJoin, UA, FA, elbow);
        float hinge = asin(clamp(dot(FA[1], C[0]), -0.75, 0.75));
        cuff = mix(cuff, vec2(hinge + sg * 0.16, -0.02), gJoin);
        gCurl = mix(gCurl, 0.045, gJoin);
      }
      if (!farStand && gDrive > 0.0 && (chain == ${CH.ARM_L} || chain == ${CH.ARM_R})) {
        // Roll one radian for every 302 mm. Follow the rim through
        // contact, freewheel while reaching back and close on it again.
        // The hands reverse the same path while backing into the bay.
        float cycle = mod(gWheel + seed * 0.62, 5.2);
        float lift = smoothstep(0.94, 1.95, cycle) * (1.0 - smoothstep(4.05, 5.2, cycle));
        float u = clamp((cycle - 0.94) / 4.26, 0.0, 1.0);
        float arc = -0.22 + min(0.94, cycle) - 0.94 * smoothstep(0.0, 1.0, u)
                  + 0.11 * sin(6.283185 * u);
        arc = mix(arc, 0.24, gBrake);
        lift *= 1.0 - gBrake;
        // The palm is recessed by a different amount on each skin.
        int body = (kinds >> 15) & 7;
        float inset = body == 0 ? 0.049 : body == 1 ? 0.041 : body == 3 ? 0.034
                    : body == 4 ? 0.0435 : body == 5 ? 0.042 : 0.020;
        if (body == 0) inset += .00065 - 0.0015 * (1.0 - smoothstep(0.10, 0.46, arc));
        float radial = 0.242 / scl + 0.025 + 0.055 * lift;
        vec3 target = vec3(sg * (0.318 / scl + inset + 0.052 * lift),
                           0.305 / scl + radial * cos(arc), -0.10 / scl + radial * sin(arc));
        // Clear the end of the pad on the transfer. Preserve the
        // calibrated rim contact throughout each push and recovery.
        float pad = 1.0 - gDrive;
        target += vec3(sg * 0.14, 0.39 * pad, 0.14) * pad;
        cRestArm(shoulder, target, vec3(sg * 0.24, -0.25, -0.8), 0.337,
                 vec3(1.0, 0.0, 0.0), gDrive, UA, FA, elbow);
        cuff = mix(cuff, vec2(sg * 0.183, 0.296 - 0.10 * lift), gDrive);
        gCurl = mix(gCurl, 0.19 - 0.11 * lift, gDrive);
      }
      // Two extra alpha values in the existing three-point forearm
      // frame carry the wrist angles. Origin alpha retains finger curl.
      if (chain == ${CH.HEAD}) gCurl = gJaw;
      else if (chain == ${CH.ARM_L} || chain == ${CH.ARM_R}) {
        if (position.z > 0.5) gCurl = cuff.y;
        else if (position.y > 0.5) gCurl = cuff.x;
      }
      mat3 YW = cMy(iA.w + gTurn);
      float size = scl * (1.0 - gGone);
      if (farStand) {
        // Joints first, then a ribbon that faces the camera.
        float tk = p.y, turned = 0.0;
        vec3 j = p, axis = vec3(0.0, 1.0, 0.0);
        if (chain == ${CH.TORSO}) {
          vec3 top = co + C * vec3(0.0, 0.47, 0.0);
          j = tk < 0.5 ? gHip - vec3(0.0, 0.05, 0.0) : tk < 1.5 ? co + C * vec3(0.0, 0.385, 0.0) : top; axis = top - gHip; turned = 1.0;
          p.x *= 1.0 + 0.5 * max(girth, 0.0);
        } else if (chain == ${CH.HEAD}) {
          axis = HM * vec3(0.0, 1.0, 0.03);
          j = neck + axis * (tk < 0.5 ? -0.03 : tk < 1.5 ? 0.165 : 0.27);
          p.x *= (1.0 + 0.25 * kid) * (slot == ${SL.HAT} && head == ${HEADS.HAT} ? 1.45 : 1.0);
        } else if (chain == ${CH.LEG_L}) {
          // Both legs in one ribbon: the left knee and the middle of the feet.
          vec3 foot = (gAnkL + gAnkR) * 0.5 - vec3(0.0, 0.05, 0.0);
          j = tk < 0.5 ? gHip : tk < 1.5 ? vec3(0.0, K.y, K.z) : foot; axis = foot - gHip;
          p.x += tk > 1.5 ? sign(p.x) * 0.45 * abs(gAnkL.z - gAnkR.z) : 0.0;
          if (slot == ${SL.SHOE}) pri = mix(pri, (fl & ${F.SHORTS}) != 0 ? cUnpack(iC.w) : cUnpack(iC.z), 0.7);
        } else { j = tk < 0.5 ? shoulder : tk < 1.5 ? elbow : hand; axis = hand - shoulder; }
        vec3 view = toCam / max(dCam, 0.1), wide = normalize(cross(YW * axis, view) + vec3(1e-5, 0.0, 0.0));
        // Bodies are deeper than they are flat: about 0.65 of their width from the side.
        turned = mix(1.0, mix(0.66, 1.0, abs(dot(wide, YW[0]))), turned);
        oPos = iA.xyz + gMove + (YW * j + wide * p.x * turned) * size;
        oNrm = normalize(view * 0.70 + vec3(0.0, 0.34, 0.0) + wide * sign(p.x) * 0.42 + YW[2] * 0.35);
        if (slot == ${SL.SHIRT}) pri = mix(pri, sec, 0.20);
        // The far head is a camera-facing strip. Its face and nape still have
        // to change sides when the spectator turns, even at the cheapest LOD.
        if (chain == ${CH.HEAD}) {
          vec3 facing = YW * HM[2];
          oNrm = normalize(oNrm + 0.36 * facing);
          if (slot == ${SL.SKIN} && head != ${HEADS.SHAVED}) {
            float face = dot(facing, view) + sign(p.x) * dot(facing, wide) * 0.78;
            pri = mix(cUnpack(iD.x), pri, smoothstep(-0.72, 0.18, face));
          }
        }
        if (slot == ${SL.HAT} && head == ${HEADS.SHAVED}) pri = cUnpack(iC.w);
        hgt = j.y;
      } else {
        if (chain == ${CH.TORSO}) {
          float b1 = (p.y - 0.08) / 0.13, b2 = (p.y + 0.04) / 0.09, b3 = (p.y - 0.29) / 0.07;
          float waist = exp(-b1 * b1), hips = exp(-b2 * b2), bust = exp(-b3 * b3), top = smoothstep(0.20, 0.40, p.y);
          p.x *= 1.0 + girth * (0.55 * waist + 0.25) - slight * (0.13 * waist + 0.10 * top - 0.05 * hips);
          p.z *= 1.0 + girth * 0.35;
          p.z *= p.z > 0.0 ? 1.0 + 1.9 * max(girth, 0.0) * waist + slight * (1.0 - kid) * 0.20 * bust : 1.0;
          q = mix(gHip + vec3(0.0, C_HIP, 0.0) + p, co + C * (p - vec3(0.0, C_WAIST, 0.0)), w);
          m = mix(n, C * n, w);
          float k = float(kinds & 15);
          if (slot == ${SL.SHIRT} && ((fl & ${F.PONCHO}) == 0 || uCrowdWet < 0.35)) vCUv = (vec2(mod(k, 4.0), floor(k / 4.0) * 0.5) + vec2(0.012 + aUv.x * 0.976, 0.02 + aUv.y * 0.46)) * 0.25;
          ao = 0.90 - 0.18 * (1.0 - abs(n.z)) * (1.0 - top);
        } else if (chain == ${CH.HEAD}) {
          if (head == ${HEADS.BACKWARDS} && vis == ${VIS.VISOR}) { p.xz = -p.xz; p.y -= 0.045; n.xz = -n.xz; }
          if ((vis == ${VIS.DOME} || vis == ${VIS.CROWN}) && (head == ${HEADS.HAIR} || head == ${HEADS.LONG})) { p.xz *= 0.972; p.y += 0.014 * step(0.0, p.z); }   // hair lies closer than a cap
          p *= mix(mix(vec3(1.0), vec3(0.94, 0.97, 0.95), slight), vec3(1.22, 1.14, 1.22), kid);
          p.y -= 0.016;
          if (head == ${HEADS.BEANIE} && vis == ${VIS.DOME}) p.y = p.y * 1.10 - 0.012;
          q = neck + mix(C * p, HM * p, w);
          m = mix(C * n, HM * n, w);
          if (slot == ${SL.HEAD}) vCUv = vec2(0.25 * float((kinds >> 9) & 1) + (0.01 + aUv.x * 0.98) * 0.25, 0.5 + (0.01 + aUv.y * 0.98) * 0.25);
          if (slot == ${SL.HAIR} || (slot == ${SL.HAT} && (head == ${HEADS.HAIR} || head == ${HEADS.LONG}))) vCUv = vec2(0.5 + aUv.x * 0.25, 0.63 + aUv.y * 0.11);
          ao = slot == ${SL.SKIN} ? 0.66 : 1.0;
        } else if (chain == ${CH.ARM_L} || chain == ${CH.ARM_R}) {
          p.xz *= 1.0 + girth * 0.30 - 0.14 * slight;
          vec3 lower = p + vec3(0.0, C_UARM, 0.0);
          q = mix(shoulder + UA * p, elbow + FA * lower, w);
          m = mix(UA * n, FA * n, w);
          ao = 0.95;
          if (vis == ${VIS.CUP}) {
            vec3 food = position;
            if (roll && gBite > 0.0 && position.y > .05) {
              // Leave the outer crust a little taller than the filling.
              // Only the exposed end changes. Never narrow the grip.
              float across = position.x - .004;
              float bite = max(0.0, 1.0 - 810.0 * across * across);
              float tip = clamp((position.y - .05) / .064, 0.0, 1.0);
              food.y -= gBite * tip * (.009 + .016 * bite);
            }
            q = item + upright * food;
            m = upright * n;
          }
          if (vis == ${VIS.PHONE}) {
            q = hand;
            if (gFilm > 0.5 || (gTuck > 0.0 && gFilm > 0.0)) {
              q = item + upright * vec3(position.x, position.y + ${(0.055 - HAND_Y).toFixed(3)}, position.z - 0.030);
              m = upright * n;
            }
            if (slot == ${SL.SCREEN}) {
              vCUv = aUv - vec2(gBrowse > 0.1 ? 2.0 : 4.0, 0.0);
              glow = 0.37 * max(max(gBrowse, gTrackShot), gRecord);
            }
          }
        } else if (chain == ${CH.FLAG}) {
          // The pole stands in the fist; the cloth streams and lags behind the hand.
          if (slot == ${SL.CLOTH}) {
            // Gather the fly around the pole until the lower hem clears heads.
            float lift = smoothstep(1.37, 1.59, hand.y * size);
            float furl = smoothstep(0.1, 0.7, gPut);
            p.x *= mix(.32, 1.0, lift) * (1.0 - .94 * furl);
            float fly = p.x, ph = uCrowdFlagPhase * 5.2 + fract(seed * 19.7) * 6.28;
            p.z = 0.13 * fly * sin(ph - fly * 6.5) + 0.05 * fly * sin(ph * 1.7 - fly * 11.0 + p.y * 3.0);
            p.y -= 0.16 * fly * fly;
            n = normalize(vec3(-0.8 * cos(ph - fly * 6.5) * fly, 0.0, 1.0));
            vCUv = flagUv;
          }
          mat3 S = gCurl > 1.0 ? upright : cShaft(true, seed);
          q = hand + S * p * gHold * (1.0 - smoothstep(uCrowdLod.z * 0.82, uCrowdLod.z, dCam)); m = S * n;
        } else if (chain == ${CH.BANNER}) {
          // Mirror the very same hand transform at both seats. Only the
          // unsupported span and the lower edge wave. Keep the hem on the
          // front of each palm and draw the free edge away from the sleeves.
          float fold = (1.0 - 0.93 * smoothstep(0.1, 0.7, gPut)) * gHold;
          float seat = p.x - w * ${PALM_SPAN}, sag = 1.0 - seat * seat / ${BANNER_HALF * BANNER_HALF};
          float ph = uCrowdFlagPhase * 1.9 + seed * 20.0 + aUv.x * 9.0;
          float wave = (0.014 * sag - 0.040 * p.y) * fold;
          q = vec3(seat + w * hand.x, hand.y + (p.y - 0.045 * sag) * fold,
                   hand.z + 0.015 - 0.088 * p.y * fold + sin(ph) * wave);
          m = normalize(vec3(-3.8 * cos(ph) * wave, 0.088 + 0.040 * sin(ph), 1.0));
          float k = float((kinds >> 4) & 3);
          vCUv = vec2((mod(k, 2.0) + aUv.x) * 0.5, 0.75 + (floor(k / 2.0) + aUv.y) * 0.125);
        } else if (chain == ${CH.CANOPY}) {
          float open = smoothstep(0.25, 0.45, uCrowdWet);
          p.xz *= slot != ${SL.DARK} || p.y > 0.0 ? open : 1.0;
          mat3 S = gCurl > 1.0 ? upright : cShaft(false, seed);
          q = hand + S * (p + vec3(0.0, 0.58, 0.0)) * step(0.02, open * gHold); m = S * n;
          sec = pri;
        } else if (chain == ${CH.CHAIR}) {
          if (slot == ${SL.SPOKE}) {
            vec3 hub = vec3(0.0, 0.305, -0.10);
            p = hub + cMx(gWheel) * (p - hub);
            n = cMx(gWheel) * n;
          }
          q = p / scl; ao = mix(0.6, 1.0, smoothstep(0.0, 0.6, p.y));
        } else if (chain == ${CH.FOOT_L} || chain == ${CH.FOOT_R}) {
          mat3 S = cMy(sg * 0.16 + gShoeTurn) * cMx(sg > 0.0 ? gToe.x : gToe.y);
          q = E + S * p; m = S * n; ao = 0.86;
        } else {
          vec3 ty = normalize(H - K), tz = normalize(kd - ty * dot(kd, ty)), sy = normalize(K - E), sz = normalize(kd - sy * dot(kd, sy));
          mat3 T = mat3(cross(ty, tz), ty, tz), S = mat3(cross(sy, sz), sy, sz);
          p.xz *= (1.0 + girth * 0.35 - 0.05 * slight) * (slot == ${SL.SHIN} && (fl & ${F.SHORTS}) == 0 ? 1.0 + 0.07 * smoothstep(-0.70, -0.40, p.y) : 1.0);
          q = mix(H + T * p, K + S * (p + vec3(0.0, C_THIGH, 0.0)), w);
          m = mix(T * n, S * n, w); ao = 0.86;
        }
        hgt = q.y;
        oPos = iA.xyz + gMove + YW * q * size;
        oNrm = normalize(YW * m + vec3(0.0, 1e-5, 0.0));
      }
      // Neighbours, seats and the row in front take the light away low down.
      ao *= mix(0.50, 1.0, smoothstep(0.0, 1.05, hgt)) * ((fl & ${F.MODE}) == 0 ? 0.93 : 1.0);
      // By day one light falls on all of them. At night each stands in the shade of somebody else or just in the light: a
      // broken mass, not a wall of colours
      float cLot = cHash(seed * 7.3 + 0.17, 0.31);
      ao *= mix(1.0, 0.40 + 0.80 * cLot * cLot, 0.85 * uCrowdNight);
      // At night the lamps under the roof reach the seats; open ground gets what the masts spill.
      glow += uCrowdNight * ((fl & 2) == 0 ? 0.045 : 0.17) * (0.65 + 0.35 * oNrm.y) * ao;
      // Camera flashes: a few of the people who film, at dusk and at night.
      if (vis == ${VIS.PHONE} || (uCrowdKind > 1.5 && chain == ${CH.ARM_R} && slot == ${SL.FOREARM}))
        glow += uCrowdNight * gTrackShot * (uCrowdBeat.z < 0.0 && uCrowdLook.w > 0.0 ? 0.0 : 1.0) * step(0.988, cHash(floor(uWindTime * 9.0 + seed * 100.0), seed)) * 14.0;
    }
    vCPri = vec4(pri, ao);
    vCSec = vec4(sec, glow);
  }
}
`;

const CROWD_FRAGMENT = /* glsl */ `
uniform sampler2D uCrowdAtlas;
uniform float uCrowdNight;
varying vec2 vCUv;
varying vec4 vCPri;
varying vec4 vCSec;
`;

const ATMO_OPTS = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };

/** kind: 0 near, 1 middle, 2 far, 3 hand-held things and furniture. */
function crowdMaterial(kind, uniforms, atmosphere) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0.0, side: THREE.DoubleSide });
  mat.name = ["Crowd near", "Crowd middle", "Crowd far", "Crowd things"][kind];
  mat.userData.atOnce = kind !== 3; // the crowd shows itself only while the first picture is drawn: too late to ask for its program
  // One program across distances. The kind is constant for the whole draw,
  // including the choice between ribbons and articulated bodies.
  mat.customProgramCacheKey = () => "ApexCrowd2027_v4";
  const uKind = { value: kind };
  mat.onBeforeCompile = (shader) => {
    atmosphere?.(shader, ATMO_OPTS);
    Object.assign(shader.uniforms, uniforms, { uCrowdKind: uKind });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${CROWD_VERTEX}`)
      .replace("#include <beginnormal_vertex>", "vec3 crowdPos, crowdNrm;\ncrowdVertex(crowdPos, crowdNrm);\nvec3 objectNormal = crowdNrm;")
      .replace("#include <begin_vertex>", "vec3 transformed = crowdPos;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${CROWD_FRAGMENT}`)
      .replace("#include <color_fragment>", `
vec3 crowdMask = texture2D(uCrowdAtlas, vCUv).rgb;
if (vCUv.x > 0.75 && vCUv.y > 0.5 && vCUv.y < 0.75) crowdMask.g = clamp((crowdMask.g - 0.5) / clamp(fwidth(crowdMask.g), 0.02, 1.0) + 0.5, 0.0, 1.0); // flags
vec3 crowdCol = mix(mix(vCPri.rgb, vCSec.rgb, crowdMask.g), vec3(0.80), crowdMask.b) * crowdMask.r;
if (vCUv.x < -0.5) {
  // The glass is only centimetres across. Keep the controls legible
  // up close and filter the entire display down to one tone at range.
  bool recording = vCUv.x < -2.5;
  vec2 st = vCUv + vec2(recording ? 4.0 : 2.0, 0.0);
  vec3 glass = vec3(0.010, 0.017, 0.028);
  vec3 pale = vec3(0.23, 0.32, 0.39);
  vec3 panel = glass;
  if (recording) {
    // Recording light, finder and shutter.
    if (st.y > 0.19 && st.y < 0.87) {
      panel = mix(vec3(0.091, 0.097, 0.081), vec3(0.071, 0.151, 0.20), smoothstep(0.53, 0.67, st.y));
      vec2 d = abs(st - vec2(0.5, 0.53));
      if (abs(d.x - 0.16) < 0.011 && d.y < 0.08 && d.y > 0.045 ||
          abs(d.y - 0.08) < 0.006 && d.x < 0.16 && d.x > 0.09) panel = pale;
    }
    float button = length(vec2(1.0, 2.0) * (st - vec2(0.5, 0.095)));
    if (abs(button - 0.098) < 0.013) panel = pale;
    if (button < 0.064 || length((st - vec2(0.20, 0.935)) * vec2(1.0, 2.0)) < 0.044) panel = vec3(0.65, 0.025, 0.015);
  } else {
    // Compact live timing. Use colour and short rows instead of
    // unreadable lettering on a texture smaller than a fingernail.
    if (st.y > 0.83 && st.y < 0.95) panel = vec3(0.025, 0.184, 0.225);
    if (st.y > 0.14 && st.y < 0.78 && st.x > 0.08 && st.x < 0.92) {
      float line = fract((st.y - 0.14) / 0.08);
      if (line < 0.78) panel = vec3(0.03, 0.046, 0.071);
      if (line < 0.61 && st.x < 0.16) panel = vec3(0.93, 0.26, 0.036);
      if (abs(line - 0.37) < 0.10 && (st.x > 0.66 || (st.x > 0.22 && st.x < 0.48))) panel = pale;
    }
  }
  crowdCol = mix(panel, vec3(0.067, 0.10, 0.12), smoothstep(0.03, 0.14, fwidth(vCUv.x)));
}
// colours fade in little light
crowdCol = mix(crowdCol, vec3(dot(crowdCol, vec3(0.2126, 0.7152, 0.0722))), 0.45 * uCrowdNight);
diffuseColor.rgb = crowdCol * vCPri.a;`)
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += crowdCol * vCSec.a;");
  };
  return mat;
}

/**
 * The shadow of somebody on open ground: dark at the feet, thinner toward the head, longer when the sun is low.
 * (People are not in the shadow maps; without this they seem to float over the grass.)
 */
function shadeMaterial(uniforms) {
  const mat = new THREE.MeshBasicMaterial({ color: 0x05070a, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  mat.name = "Crowd shadows";
  mat.userData.atOnce = true;
  mat.customProgramCacheKey = () => "ApexCrowdShade2027_v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCrowdHeat = uniforms.uCrowdHeat;
    shader.uniforms.uCrowdHeatInfo = uniforms.uCrowdHeatInfo;
    shader.uniforms.uCrowdHeatN = uniforms.uCrowdHeatN;
    Object.assign(shader.uniforms, { uCrowdClear: uniforms.uCrowdClear, uCrowdEvac: uniforms.uCrowdEvac, uCrowdZone: uniforms.uCrowdZone, uCrowdZoneK: uniforms.uCrowdZoneK, uCrowdSun: WORLD_ATMO?.uSunDir || { value: new THREE.Vector3(0, 1, 0) }, uCrowdSunDisc: WORLD_ATMO?.uSunDisc || { value: 0 } });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec4 iA, iB, iD;
uniform vec4 uCrowdClear[2], uCrowdEvac[2], uCrowdZone[2], uCrowdZoneK[2];
${HAZARD_PARS}
uniform vec3 uCrowdSun;
uniform float uCrowdSunDisc;
varying vec4 vShade;`)
      .replace("#include <begin_vertex>", `
int fl = int(iB.z + 0.5), mode = fl & ${F.MODE};
float lit = clamp(uCrowdSunDisc, 0.0, 1.0) * smoothstep(0.03, 0.16, uCrowdSun.y), tall = (mode == 3 ? 1.62 : 0.78) * iB.w;
vec2 away = -uCrowdSun.xz / max(length(uCrowdSun.xz), 1e-3), side = vec2(-away.y, away.x), front = vec2(sin(iA.w), cos(iA.w)), rowd = vec2(-front.y, front.x);
float reach = mix(0.36, min(tall * length(uCrowdSun.xz) / max(uCrowdSun.y, 0.12), 2.6) + 0.20, lit), back = mode == 3 ? 0.24 : 0.36;
// Sitting people have their legs out in front.
vec2 at = front * (mode == 3 ? 0.03 : 0.20) + side * position.x * (mode == 3 ? 0.30 : 0.42) * iB.w + away * mix(-back, reach, position.y);
float su = floor(iD.w / 4096.0), so = iD.w - su * 4096.0;
su = su / 2047.5 - 1.0; so = so / 2047.5 - 1.0;
float here = (fl & ${F.PERSON}) != 0 && (fl & ${F.SMASHED}) == 0 ? 1.0 : 0.0;
// Whoever runs takes the shadow along; it is simply left out there.
for (int i = 0; i < 2; i++) {
  here *= 1.0 - (1.0 - smoothstep(uCrowdZone[i].w * 0.6, uCrowdZone[i].w, distance(iA.xz, uCrowdZone[i].xz))) * clamp(uCrowdZoneK[i].x * 2.0, 0.0, 1.0);
  here *= 1.0 - (1.0 - smoothstep(uCrowdClear[i].z, uCrowdClear[i].z * 2.2 + 0.1, distance(iA.xz, uCrowdClear[i].xy))) * min(uCrowdClear[i].w * 3.0, 1.0);
  here *= 1.0 - (1.0 - smoothstep(uCrowdEvac[i].z, uCrowdEvac[i].z * 2.2 + 0.1, distance(iA.xz, uCrowdEvac[i].xy))) * min(uCrowdEvac[i].w * 3.0, 1.0);
}
here *= crowdStillHere(iA.xyz) * (1.0 - smoothstep(60.0, 88.0, distance(cameraPosition, iA.xyz)));
vShade = vec4(position.x, mix(-back, reach, position.y), reach, here * mix(0.30, 0.52, lit));
vec3 transformed = iA.xyz + vec3(at.x, 0.02 + dot(at, rowd) * su - dot(at, front) * so, at.y) * step(0.01, here);`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vShade;")
      .replace("#include <color_fragment>", `
float along = clamp(vShade.y / max(vShade.z, 0.1), -1.0, 1.0);
float body = (1.0 - smoothstep(0.45, 1.0, abs(vShade.x))) * smoothstep(-0.30, -0.02, vShade.y) * (1.0 - smoothstep(0.72, 1.0, along));
diffuseColor.a = vShade.w * body * mix(1.0, 0.72, max(along, 0.0));`);
  };
  return mat;
}

// ---------------------------------------------------------------------------
// Who sits where
// ---------------------------------------------------------------------------
const BLOCK_COLS = 18;  // 11.4 m: one aisle per block, so blocks start and end at the same place in every bay
const CELL_COLS = 9, CELL_ROWS = 4;

/** Columns of seats in a stand of length L (the one formula: stairs, walkers and seats must agree). */
export function standColumns(L) {
  return Math.floor((L - 1.2) / SEAT_PITCH);
}

/** Local x of the stairs of a stand of length L. */
export function standAisles(L) {
  const cols = standColumns(L), xs = [];
  for (let col = 5; col < cols - 1; col += 18) xs.push((col + 1 - cols / 2) * SEAT_PITCH);
  return xs;
}

// Fan colours: [shirt, trim]. Rich, a little faded, never neon.
const TEAMS = [[0xb82420, 0xe3ddd2], [0x1e3046, 0xc9962c], [0x24528a, 0xdfe4e8], [0xd96424, 0x23282f], [0x1f4739, 0xd8c069], [0x2c3038, 0xb82420], [0xc9962c, 0x1e3046], [0x5e7d94, 0xe9e6df]];
const PLAIN = [0xdedad0, 0xb4bcc4, 0x2c3038, 0x1e222a, 0x8d8578, 0x5e7d94, 0x255b5a, 0x8c211e, 0x6f7f5a, 0xa9927a, 0x40566b, 0xcfc4ae, 0x7a4a4f, 0x3c4a3a];
const EVERYDAY = [0xdedad0, 0xc9ccd0, 0xb4bcc4, 0x7f858c, 0x2c3038, 0x1e222a, 0x26344c, 0x40566b, 0x6f8fae, 0x9db4c6, 0x5e7d94, 0x6f7f5a, 0x4d5a42, 0x8d8578, 0xb9a88c, 0xd8c9a8, 0x7a5a48, 0x96606a, 0xc8a0a2, 0xb98d4a, 0x3f6f6c, 0x6b5f7c, 0x8a4038];
const EVERYDAY_TRIMS = [0xe8e4da, 0x1e222a, 0x5b646e, 0x8d8578, 0x26344c, 0xb9a88c];
const TRIMS = [0xe8e4da, 0x1e222a, 0xb82420, 0x24528a, 0xc9962c, 0x8d8578];
const PANTS = [0x273549, 0x42566d, 0x566f8a, 0x242830, 0x252d3a, 0x8c7d65, 0x43493a, 0x1c1f24, 0x33465c, 0x9a917f];
const SKINS = [0xd9ae8c, 0xd2a27d, 0xcb9670, 0xbb8560, 0xa56f4c, 0x885638, 0x6a3f29, 0x50301f];
const HAIRS = [0x1b1817, 0x2e221b, 0x4a3324, 0x6d4b32, 0x9c7a4d, 0x7a3d24, 0x9b9994, 0x231a16];
const HATS = [0xb82420, 0x1e3046, 0xd96424, 0x1f4739, 0x262a32, 0xdad6cc, 0x24528a, 0xc9962c];
const BLANKETS = [[0x8c2f29, 0x2b2f36], [0x2f4d68, 0x8fa3ad], [0x3f5a45, 0x9c8a5c], [0x8a6a3c, 0x4a3a2c], [0x5a4a62, 0x9a8f9c]];

const _col = new THREE.Color();
const _packed = new Map();
/** sRGB hex -> 24 bits of square-root-coded linear light, exact in a float32. */
function pack(hex) {
  let v = _packed.get(hex);
  if (v === undefined) {
    _col.set(hex);
    const q = (c) => Math.round(255 * Math.sqrt(Math.max(0, Math.min(1, c))));
    v = q(_col.r) * 65536 + q(_col.g) * 256 + q(_col.b);
    _packed.set(hex, v);
  }
  return v;
}
const packSlopes = (a, b) => {
  const q = (s) => Math.max(0, Math.min(4095, Math.round((s + 1) * 2047.5)));
  return q(a) * 4096 + q(b);
};
const FLAT = packSlopes(0, 0);

/** Small deterministic generator (same numbers on every machine). */
function rng(seed) {
  let s = seed >>> 0;
  const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  next(); next();
  next.pick = (a) => a[Math.floor(next() * a.length)];
  return next;
}

/** Clothes and habits of one person. zone = team of this part of the stand. */
function dress(rnd, zone, group, mode, covered, kidChance) {
  const fan = rnd() < 0.56, team = TEAMS[fan ? zone : Math.floor(rnd() * TEAMS.length)];
  const wearsTeam = fan || rnd() < 0.22;
  let flags = mode | F.PERSON | (covered ? F.COVERED : 0);
  const kid = rnd() < kidChance, slight = kid || rnd() < 0.44;
  let shirt = wearsTeam ? team[0] : rnd.pick(PLAIN), trim = wearsTeam ? team[1] : rnd.pick(TRIMS);
  if (wearsTeam && rnd() < 0.16) [shirt, trim] = [trim, shirt];
  const design = wearsTeam ? rnd.pick([0, 1, 1, 2, 3, 4, 9, 10, 11, 12, 15]) : rnd.pick([0, 0, 0, 5, 6, 6, 7, 8, 8, 9, 10, 13, 14]);
  if (kid) flags |= F.KID;
  if (slight) flags |= F.SLIGHT;
  if (design === 8 || design === 9 || (design === 6 && rnd() < 0.5) || rnd() < 0.14) flags |= F.LONG_SLEEVE;
  if ((design === 2 || design === 4 || design === 9) && rnd() < 0.7) flags |= F.RAGLAN;
  if (rnd() < (kid ? 0.45 : 0.24)) flags |= F.SHORTS;
  if (rnd() < 0.20) flags |= F.GLASSES;
  if (rnd() < 0.30) flags |= F.PONCHO;
  let head;
  const h = rnd();
  if (slight && !kid) head = h < 0.52 ? HEADS.LONG : h < 0.68 ? HEADS.LONG_CAP : h < 0.76 ? HEADS.HAT : h < 0.90 ? HEADS.CAP : HEADS.HAIR;
  else head = h < 0.32 ? HEADS.CAP : h < 0.41 ? HEADS.HAT : h < 0.46 ? HEADS.BEANIE : h < 0.52 ? HEADS.BACKWARDS : h < 0.58 && !kid ? HEADS.SHAVED : kid && h > 0.86 ? HEADS.LONG : HEADS.HAIR;
  if ((kid && rnd() < 0.45) || (!kid && head !== HEADS.HAT && head !== HEADS.BEANIE && rnd() < 0.035)) flags |= F.EARS;
  if (!kid && rnd() < 0.10) flags |= F.CUP;
  const beard = !slight && rnd() < 0.36 ? 1 : 0;
  const girth = kid ? 0.02 : slight ? (rnd() - 0.45) * 0.22 : Math.max(-0.10, (rnd() * rnd() - 0.12) * 0.42);
  return ownClothes({
    seed: rnd(), group, flags, scale: kid ? 0.62 + rnd() * 0.20 : (slight ? 0.90 : 0.95) + rnd() * 0.11,
    shirt: pack(shirt), trim: pack(trim), pants: pack(rnd.pick(PANTS)), skin: pack(rnd.pick(SKINS)), hair: pack(rnd.pick(HAIRS)),
    hat: pack(wearsTeam && rnd() < 0.6 ? team[0] : rnd.pick(HATS)),
    kinds: design | (head << 6) | (beard << 9), girth, kid,
  }, wearsTeam);
}

/**
 * About three in ten wear the colours of a team, the others what they put on that morning. Decided by the person's own
 * number, so that nobody else changes, moves or goes home because of it. Some women wear a dress: a skirt in the colour
 * of the top over bare legs.
 */
function ownClothes(p, wearsTeam) {
  const h = (k) => { const x = p.seed * k; return x - Math.floor(x); }, of = (list, k) => list[Math.floor(h(k) * list.length)];
  if (wearsTeam && h(613.7) > 0.46) {
    p.shirt = pack(of(EVERYDAY, 131.9)); p.trim = pack(of(EVERYDAY_TRIMS, 277.3)); p.hat = pack(of(EVERYDAY, 419.1));
    const design = p.kinds & 15;
    if (design !== 9) p.kinds += of([0, 0, 0, 5, 6, 7, 13, 14, 8], 787.3) - design;
    p.flags &= ~F.RAGLAN;
  }
  if (p.flags & F.SLIGHT && !(p.flags & F.KID) && p.flags & F.SHORTS && h(911.3) < 0.65) {
    p.shirt = pack(of(EVERYDAY, 521.7)); p.trim = pack(of(EVERYDAY_TRIMS, 277.3));
    p.pants = p.shirt;
    p.kinds += of([0, 0, 5, 13, 14], 353.9) - (p.kinds & 15);
    p.flags &= ~F.RAGLAN;
  }
  if (p.flags & F.KID && p.hair === pack(0x9b9994)) p.hair = pack(of(HAIRS, 173.3) === 0x9b9994 ? 0x6d4b32 : of(HAIRS, 173.3));
  return p;
}

/** Everything one stand, bank or rail needs: a flat list of records sorted by block and cell. */
class Venue {
  constructor(name, base, right, fwdOut, halfL, yaw) {
    Object.assign(this, { name, base, right, fwdOut, halfL, yaw });
    this.items = [];   // { block, cell, rec: number[REC], kind: "body"|"flag"|"banner"|"umbrella"|"wheelchair"|"blanket" }
    this.people = 0;
  }

  world(x, z, y) { return [this.base[0] + this.right[0] * x + this.fwdOut[0] * z, y, this.base[2] + this.right[2] * x + this.fwdOut[2] * z]; }

  add(kind, block, cell, x, z, y, p, slopes = FLAT, seatColor = 0) {
    const w = this.world(x, z, y);
    this.items.push({
      kind, block, cell,
      rec: [w[0], w[1], w[2], this.yaw, p.seed, p.group, p.flags, p.scale, p.shirt, p.trim, p.pants, p.skin, p.hair, x, this.halfL, slopes, seatColor, p.kinds, p.girth, p.hat],
    });
    if (kind === "body" && p.flags & F.PERSON) this.people++;
    return this.items[this.items.length - 1].rec;
  }
}
const NOBODY = { seed: 0.5, group: 0, flags: 0, scale: 1, shirt: 0, trim: 0, pants: 0, skin: 0, hair: 0, kinds: 0, girth: 0, hat: 0 };

/** Friends talk in pairs. Columns grow toward a person's right, so the odd ones have their friend on the left. */
const partnerLeft = (k, size) => (k % 2 === 1 || (size > 1 && k === size - 1) ? F.PARTNER_LEFT : 0);

// A standing group needs the footwell of four genuinely empty chairs. Before
// batching, trade the tickets of adults in that bay for unused seats away from
// the stairs. Move only personal fields, leaving position, cell and seat intact.
function frontPlaces(front, donors, families) {
  const personal = [4, 5, 6, 7, 8, 9, 10, 11, 12, 17, 18, 19];
  for (let first = 1; first + 4 < front.length; first++) {
    let need = 0;
    for (let k = first; k < first + 4; k++) {
      const seat = front[k];
      if (!seat || families.has(seat.rec[5])) { need = Infinity; break; }
      if (!seat.free) need++;
    }
    if (need > donors.length) continue;
    for (let k = first; k < first + 4; k++) {
      const seat = front[k];
      if (!seat.free) {
        const other = donors.pop();
        for (const field of personal) {
          const value = seat.rec[field];
          seat.rec[field] = other.rec[field];
          other.rec[field] = value;
        }
        seat.free = other.free;
        seat.free.row = 0;
        seat.free.x = seat.rec[13];
      }
    }
    front[first].free.frontX = front[first].free.x + 1.5 * SEAT_PITCH;
    front[first].free.frontHalf = 1.5 * SEAT_PITCH;
    first += 23; // leave at least twenty columns between standing groups
  }
}

/** Friends sit together: 1-4 neighbours share a group number, and some of them a colour. */
function peopleStand(v, def, seed, covered) {
  const rnd = rng(seed), cols = standColumns(def.L), tiers = def.tiers;
  const seats = [], emptySeats = [], aisleXs = standAisles(def.L);
  const front = new Array(Math.max(0, cols)), donors = [], families = new Set();
  const zone0 = Math.floor(rnd() * TEAMS.length);
  const zoneOf = (col, row) => (zone0 + Math.floor((col + (row % 3) * 2) / 13) * 3 + (row > tiers * 0.6 ? 1 : 0)) % TEAMS.length;
  const chairs = new Set(), taken = new Map();
  // Wheelchair places: front row beside the stairs, with room to turn; the seats there are left out.
  for (let col = 7; col + 1 < cols - 1; col += 18) if (rnd() < 0.62) chairs.add(col);
  // Banners: one person at each end of a four-seat span. Keep the two centre seats free.
  const bannerAt = new Map();
  for (let col = 9; col + 8 < cols; col += 18) if (rnd() < 0.5) {
    const row = 1 + Math.floor(rnd() * Math.min(4, tiers - 2)), c = col + Math.floor(rnd() * 5), id = rnd(), k = Math.floor(rnd() * 4);
    bannerAt.set(row * 1000 + c, { id, k, other: 1 });
    bannerAt.set(row * 1000 + c + 3, { id, k, other: 0 });
    bannerAt.set(row * 1000 + c + 1, null); bannerAt.set(row * 1000 + c + 2, null);
  }
  for (let i = 0; i < tiers; i++) {
    const rowSeat = pack(i % 4 === 0 ? 0x962e29 : i % 4 === 2 ? 0x42505e : 0x2e3b48);
    const y = v.base[1] + (i + 1) * STEP_H, z = (i + ROW_ORIGIN) * STEP_D;
    let left = 0, group = 0, size = 0, family = false;
    for (let j = 0; j < cols; j++) {
      if (j % 18 === 5 || j % 18 === 6) { left = 0; continue; }
      const x = (j + 0.5 - cols / 2) * SEAT_PITCH, block = Math.floor(j / BLOCK_COLS) * 2 + (tiers > 9 && i >= tiers / 2 ? 1 : 0), cell = Math.floor(i / CELL_ROWS) * 2 + Math.floor((j % BLOCK_COLS) / CELL_COLS);
      if (i === 0 && (chairs.has(j) || chairs.has(j - 1))) {
        if (chairs.has(j)) {
          const p = dress(rnd, zoneOf(j, i), rnd(), 0, covered, 0);
          p.flags = (p.flags | F.WHEELS) & ~(F.FLAG | F.CUP);
          v.add("body", block, cell, x + SEAT_PITCH / 2, z, y, p);
          v.add("wheelchair", block, cell, x + SEAT_PITCH / 2, z, y, { ...p, shirt: pack(0x20242b) });
        }
        left = 0;
        continue;
      }
      seats.push({ x, y: (i + 1) * STEP_H, z: z + SEAT_SETBACK });
      if (left <= 0) {
        size = left = 1 + Math.floor(rnd() * rnd() * 5);
        group = rnd();
        family = rnd() < 0.13;
      }
      const banner = bannerAt.get(i * 1000 + j);
      if (!banner && (banner === null || rnd() < 0.08)) {
        const rec = v.add("body", block, cell, x, z, y, { ...NOBODY, flags: F.SEAT }, FLAT, rowSeat);
        if (banner !== null) {
          const free = { x, row: i };
          emptySeats.push(free);
          if (!i && j % 18 !== 4 && j % 18 !== 7) front[j] = { rec, free };
          else if (i && aisleXs.every(ax => Math.abs(x - ax) >= 2.6)) donors.push({ rec, free });
        }
        left = 0;
        continue;
      }
      // About one in seven is on their feet anyway, most of them near the back.
      const mode = banner || rnd() < 0.05 + 0.13 * (i / tiers) ? 1 : 0;
      const p = dress(rnd, zoneOf(j, i), group, mode, covered, family && left < size ? 0.8 : 0.05);
      p.flags |= F.SEAT;
      p.flags |= partnerLeft(size - left, size);
      if (banner) {
        // Instead of a chat group, iB.y identifies the end (1, 0) or centre (0.5).
        Object.assign(p, { scale: 1, kid: false, girth: 0, seed: banner.id, group: banner.other });
        p.flags = (p.flags | F.BANNER) & ~(F.KID | F.CUP | F.FLAG);
        if (banner.other) v.add("banner", block, cell, x + BANNER_HALF, z, y, { ...p, group: 0.5, kinds: banner.k << 4, shirt: pack(0xe9e5da), trim: TEAMS[zoneOf(j, i)] ? pack(TEAMS[zoneOf(j, i)][0]) : p.trim });
      } else if (i > 0 && !p.kid && !(p.flags & F.CUP) && rnd() < 0.034) {
        // Keep the full sweep (arm, pole and cloth) outside the two-seat
        // stair lane. Draw the pattern even when blocked so the rest of the
        // stand, including the vacant seats used by walkers, stays identical.
        const pattern = Math.floor(rnd() * 4);
        if (aisleXs.every(ax => Math.abs(x - ax) > SEAT_PITCH + 1.4)) {
          p.flags |= F.FLAG;
          const t = TEAMS[zoneOf(j, i)];
          v.add("flag", block, cell, x, z, y, { ...p, shirt: pack(t[0]), trim: pack(t[1]), kinds: p.kinds | (pattern << 4) });
        }
      } else if (!covered && !p.kid && rnd() < 0.15) {
        p.flags = (p.flags | F.UMBRELLA) & ~F.CUP;
        const t = rnd.pick(TEAMS);
        v.add("umbrella", block, cell, x, z, y, { ...p, shirt: pack(t[0]), trim: pack(t[1]) });
      }
      const rec = v.add("body", block, cell, x, z, y, p, FLAT, rowSeat);
      if (!i) {
        if (p.kid) families.add(p.group);
        if (j % 18 !== 4 && j % 18 !== 7 && !(p.flags & (F.KID | F.UMBRELLA | F.FLAG | F.BANNER))) front[j] = { rec };
      }
      left--;
    }
  }
  frontPlaces(front, donors, families);
  return { seats, emptySeats, columns: cols, aisleXs };
}

/** Families on a grass bank: groups on blankets, some on their feet behind, a path left free every few metres. */
function peopleBank(v, def, seed, groundAt) {
  const rnd = rng(seed), rows = def.rows || Math.max(2, Math.floor(def.depth / 1.3)), pitch = def.depth / rows;
  const cols = Math.floor(def.L / 0.78), zone0 = Math.floor(rnd() * TEAMS.length);
  const at = (x, z) => {
    const w = v.world(x, z, 0), g = groundAt?.(w[0], w[2]);
    return Number.isFinite(g) ? g : v.base[1] + (def.depth > 0 ? (def.rise * z) / def.depth : 0);
  };
  for (let i = 0; i < rows; i++) {
    let j = 0;
    while (j < cols) {
      if (j % 15 === 14 || rnd() < 0.10 + 0.05 * i / rows) { j++; continue; }
      const size = Math.min(1 + Math.floor(rnd() * 4.4), cols - j), group = rnd(), zone = (zone0 + Math.floor(j / 14) * 3) % TEAMS.length;
      const feet = rnd() < (i >= rows - 2 ? 0.62 : 0.13), family = rnd() < 0.40;
      const x0 = (j + 0.5 - cols / 2) * 0.78, z0 = (i + 0.55) * pitch + (rnd() - 0.5) * 0.25;
      if (!feet && size > 1 && rnd() < 0.62) {
        const cx = x0 + (size - 1) * 0.39, su = (at(cx + 0.8, z0) - at(cx - 0.8, z0)) / 1.6, so = (at(cx, z0 + 0.7) - at(cx, z0 - 0.7)) / 1.4;
        const c = rnd.pick(BLANKETS), blk = Math.floor(((cx + v.halfL) / (2 * v.halfL)) * Math.max(1, Math.round(def.L / 11.4)));
        v.add("blanket", blk, 0, cx, z0, at(cx, z0), { ...NOBODY, seed: rnd(), shirt: pack(c[0]), trim: pack(c[1]), kinds: Math.floor(rnd() * 2) << 5 }, packSlopes(su, so));
      }
      for (let k = 0; k < size; k++) {
        const x = x0 + k * (feet ? 0.70 : 0.74) + (rnd() - 0.5) * 0.10, z = z0 + (rnd() - 0.5) * (feet ? 0.5 : 0.32);
        const nb = Math.max(1, Math.round(def.L / 11.4)), u = Math.max(0, Math.min(0.9999, (x + v.halfL) / (2 * v.halfL)));
        const block = Math.floor(u * nb), cell = Math.floor(i / CELL_ROWS) * 2 + (u * nb - block > 0.5 ? 1 : 0);
        const p = dress(rnd, zone, group, feet ? 3 : 2, false, family && k > 0 ? 0.55 : 0.06);
        p.flags |= partnerLeft(k, size);
        const su = (at(x + 1.5, z) - at(x - 1.5, z)) / 3, so = (at(x, z + 0.8) - at(x, z - 0.8)) / 1.6, sl = packSlopes(su, so), y = at(x, z);
        if (!p.kid && !(p.flags & F.CUP) && rnd() < 0.05) {
          p.flags |= F.FLAG;
          const t = TEAMS[zone];
          v.add("flag", block, cell, x, z, y, { ...p, shirt: pack(t[0]), trim: pack(t[1]), kinds: p.kinds | (Math.floor(rnd() * 4) << 4) }, sl);
        } else if (!p.kid && rnd() < 0.26) {
          p.flags = (p.flags | F.UMBRELLA) & ~F.CUP;
          const t = rnd.pick(TEAMS);
          v.add("umbrella", block, cell, x, z, y, { ...p, shirt: pack(t[0]), trim: pack(t[1]) }, sl);
        }
        v.add("body", block, cell, x, z, y, p, sl);
      }
      j += size + (rnd() < 0.5 ? 1 : 0);
    }
  }
}

/** People behind the perimeter barrier: the front row at the rail, others looking between them. */
function peopleRail(v, def, seed, groundAt) {
  const rnd = rng(seed), rows = Math.max(1, Math.min(3, def.rows || 2)), zone0 = Math.floor(rnd() * TEAMS.length);
  const cols = Math.floor(def.L / 0.62), nb = Math.max(1, Math.round(def.L / 11.4));
  const at = (x, z) => { const w = v.world(x, z, 0), g = groundAt?.(w[0], w[2]); return Number.isFinite(g) ? g : v.base[1]; };
  for (let i = 0; i < rows; i++) {
    let group = rnd(), left = 2;
    for (let j = 0; j < cols; j++) {
      if (--left < 0) { group = rnd(); left = 1 + Math.floor(rnd() * 3); if (rnd() < 0.45) continue; }
      if (rnd() < [0.10, 0.26, 0.48][i]) continue;
      const x = (j + 0.5 + (i % 2) * 0.5 - cols / 2) * 0.62 + (rnd() - 0.5) * 0.12, z = 0.42 + i * 0.72 + (rnd() - 0.5) * 0.18;
      const u = Math.max(0, Math.min(0.9999, (x + v.halfL) / (2 * v.halfL))), block = Math.floor(u * nb), cell = u * nb - block > 0.5 ? 1 : 0;
      const p = dress(rnd, (zone0 + Math.floor(j / 17) * 3) % TEAMS.length, group, 3, false, i === 0 ? 0.20 : 0.03);
      if (left % 2) p.flags |= F.PARTNER_LEFT;
      const su = (at(x + 1.5, z) - at(x - 1.5, z)) / 3, so = (at(x, z + 0.8) - at(x, z)) / 0.8, sl = packSlopes(su, so), y = at(x, z);
      if (i > 0 && !p.kid && !(p.flags & F.CUP) && rnd() < 0.05) {
        p.flags |= F.FLAG;
        const t = TEAMS[zone0];
        v.add("flag", block, cell, x, z, y, { ...p, shirt: pack(t[0]), trim: pack(t[1]), kinds: p.kinds | (Math.floor(rnd() * 4) << 4) }, sl);
      } else if (!p.kid && rnd() < 0.24) {
        p.flags = (p.flags | F.UMBRELLA) & ~F.CUP;
        const t = rnd.pick(TEAMS);
        v.add("umbrella", block, cell, x, z, y, { ...p, shirt: pack(t[0]), trim: pack(t[1]) }, sl);
      }
      v.add("body", block, cell, x, z, y, p, sl);
    }
  }
}

// ---------------------------------------------------------------------------
// Drawing: one set of records per venue, three bodies, and pools for what is close
// ---------------------------------------------------------------------------
const BUDGET = 215000;                     // triangles for everybody in view, props come on top
const NEAR_MAX = 80;                       // people drawn with the near body at most
const FACES_R = 25, FACES_MAX = 340, FACES_CAP = 1200; // once people-near.js draws them: how far, how many in view, how many records may come along
const MID_MIN = 340, MID_MAX = 700;        // the middle body takes what the budget leaves
const NEAR_R = 12, MID_R = 58;             // metres at a 50 degree lens; long lenses reach farther
const HURRY_NEAR = 0.6, HURRY_MID = 0.7;   // shorter reaches for a camera that rushes by with the car
const STAIR_R = 230;                        // a stand further away than this shows its people, not its handrails
const SHADE_R = 90;                         // shadows of people on open ground are drawn within this
const FAR_FULL_R = 150;                    // beyond this (same scale) arms and legs of the far body are left out
const FAR_CHEAP_INDICES = 6 * 5;           // torso, face, hat, seat: see buildFarBody
const FAR_TINY_R = 240, FAR_TINY_INDICES = 6 * 3; // torso and face are all that covers a pixel out there
const PROP_CAPS = { flag: 190, banner: 28, umbrella: 420, wheelchair: 26, blanket: 170 };
const PROP_R = { flag: 175, banner: 210, umbrella: 150, wheelchair: 62, blanket: 160 };
const PROP_KINDS = Object.keys(PROP_CAPS), PROP_FAR = Math.max(...Object.values(PROP_R));
const REF_TAN = Math.tan((25 * Math.PI) / 180);

let _bodies = null;
function crowdBodies() {
  if (!_bodies) _bodies = { near: buildNearBody(), mid: buildMidBody(), far: buildFarBody(), shade: buildShade(), meal: concessions(), cup: distantCup(), ...Object.fromEntries(PROP_KINDS.map((k) => [k, PROP_GEOS[k]()])) };
  return _bodies;
}

/** Instanced geometry that reads `buffer` from record `start` on. */
function instancedGeometry(body, buffer, start, count) {
  const g = new THREE.InstancedBufferGeometry();
  for (const k of ["position", "normal", "aUv", "aPart"]) g.setAttribute(k, body[k]);
  g.setIndex(body.index);
  for (let k = 0; k < 5; k++) g.setAttribute("i" + "ABCDE"[k], new THREE.InterleavedBufferAttribute(buffer, 4, start * REC + k * 4));
  g.instanceCount = count;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  return g;
}

// The GPU moves a spectator out of their original seat. A camera following
// them can then lose the seat, even the whole block, behind a frustum plane.
// This is a visibility estimate only. Never write back to the animation or
// change who owns the near/middle boundary (measured at the original seat).
function createStandView({ uCrowdZone, uCrowdZoneK, uCrowdClear, uCrowdEvac, uCrowdHeat, uCrowdHeatInfo, uCrowdHeatN }) {
  const regions = Array.from({ length: 6 + MAX_HAZARDS }, () => ({})), point = new THREE.Vector3();
  let count = 0, yaw = NaN, c = 0, s = 0;
  const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  const beat = x => Math.abs((x - Math.floor(x)) * 2 - 1);
  function begin() {
    count = 0;
    const total = 6 + (uCrowdHeatN?.value || 0);
    for (let i = 0; i < total; i++) {
      const panic = i < 2;
      const p = panic ? uCrowdZone.value[i] : i < 4 ? uCrowdClear.value[i-2] : i < 6 ? uCrowdEvac.value[i-4] : uCrowdHeat.value[i-6];
      const k = panic ? uCrowdZoneK.value[i] : p;
      if (panic ? k.x <= 0.065 || k.y < 0.5 || p.w < 0.1 : p.w < 0.004 || p.z < 0.1) continue;
      const q = regions[count++];
      q.height = i >= 6 ? uCrowdHeatInfo.value[i-6].x : NaN;
      q.x = p.x; q.z = panic ? p.z : p.y; q.radius = panic ? p.w : p.z;
      q.panic = panic; q.amount = panic ? k.x : p.w; q.age = k.y;
      q.span = i >= 6 ? 6.2 : 3.4;
      q.range = panic ? p.w : q.span * p.z + 0.5 + SEAT_SETBACK;
      q.travel = panic ? Math.min(p.w * 0.25, 6.4) : 1.05 * p.z + 0.2;
      q.fixedTravel = panic ? Math.min(p.w * 0.16, 6.4) : q.travel;
    }
    return count ? moved : null;
  }
  // A cell may be outside the lens even though one of its runners is in
  // front of it. Include the uphill and sideways components on open ground.
  function margin(x, z, r) {
    let extra = 0;
    for (let i = 0; i < count; i++) {
      const q = regions[i], dx = x - q.x, dz = z - q.z, range = r + q.range;
      if (dx * dx + dz * dz < range * range) extra = Math.max(extra, q.travel * 1.68);
    }
    return extra;
  }
  // Keep this centre in step with the row displacement in crowdDrive.
  // No pose or skinning work on the CPU. The body sphere covers the 27 cm
  // walking strip and the small offsets from leaning and swinging the arms.
  function moved(a, o) {
    const x = a[o], z = a[o+2];
    let shift = 0, side = 1;
    for (let i = 0; i < count; i++) {
      const q = regions[i], dx = x - q.x, dz = z - q.z, d2 = dx * dx + dz * dz;
      if (d2 >= q.range * q.range || Math.abs(a[o+1] - q.height) > 2.8) continue;
      // People in the same venue share their row direction.
      if (yaw !== a[o+3]) { yaw = a[o+3]; c = Math.cos(yaw); s = Math.sin(yaw); }
      const along = dz * s - dx * c, open = (a[o+6] & 2) !== 0, l = Math.abs(along);
      let across = dx * s + dz * c;
      if (!open && !q.panic) across -= Math.max(-ROW_FORWARD, Math.min(SEAT_SETBACK, across));
      const w = Math.abs(across);
      let distance;
      if (q.panic) {
        if (w >= 11) continue;
        const d = Math.sqrt(d2), row = beat(w * 0.337 + l * (open ? .017 : .004));
        const reach = (open ? q.travel : q.fixedTravel) * (1 - d / q.radius) * (1 - ease((w - 4) / 7));
        const seed = Math.fround(a[o+4] * Math.fround(41.37));
        const ready = 0.58 + 0.52 * row + (seed - Math.floor(seed) - 0.5) * (open ? 0.15 : 0.062) / Math.max(1, reach);
        const elapsed = q.age - Math.max(0, d - 6) / (open ? 15 : 38) - ready;
        distance = reach * ease((q.amount - 0.065 - 0.12 * row) / 0.73) * ease(elapsed / (0.51 + reach / (3.95 - 1.72 * row)));
      } else {
        if (w >= q.radius) continue;
        let r = Math.sqrt(q.radius * q.radius - w * w);
        if (r < 0.1) continue;
        if (open && Number.isFinite(q.height) && across > 0)
          r = (0.30 * across + Math.sqrt(r * r + 0.09 * q.radius * q.radius)) / 1.09;
        const full = (r * 1.05 + 0.2) * Math.max(0, 1 - l / (q.span * r + 0.5));
        const row = beat(across * 0.381), seed = Math.fround(a[o+4] * Math.fround(17.93));
        const start = 0.173 * row + (seed - Math.floor(seed) - 0.5) * 0.058 / Math.max(1, full);
        distance = full * ease((q.amount - start) / (0.66 + 0.085 * row));
      }
      if (distance > shift) { shift = distance; side = along >= 0 ? 1 : -1; }
    }
    if (!shift) return null;
    point.set(x - c * side * shift, a[o+1] + 0.8, z + s * side * shift);
    if (a[o+6] & 2) {
      const slope = a[o+15], u = Math.floor(slope / 4096);
      point.x -= s * shift * 0.30; point.z -= c * shift * 0.30;
      point.y += shift * (side * (u / 2047.5 - 1) + 0.30 * ((slope - u * 4096) / 2047.5 - 1));
    } else if (a[o+6] & F.WHEELS) {
      const advance = standWheelAdvance(shift);
      point.x += s * advance; point.z += c * advance;
    }
    return point;
  }
  return { begin, margin };
}

export function createCrowdSystem({
  applyWorldAtmosphere: atmosphere = applyWorldAtmosphere,
  windUniform = { value: 0 },
  carPosUniform = { value: new THREE.Vector3(0, -9999, 0) },
  cheerUniform = { value: 0 },
  flagPhaseUniform = null,
  flagModeUniform = null,
  wetUniform = WORLD_ATMO?.uWetness || { value: 0 },
  quality = 1,
} = {}) {
  const V4 = () => new THREE.Vector4();
  const react = {
    uCrowdShock: { value: 0 },
    uCrowdPanic: { value: new THREE.Vector4(0, -9999, 0, 0.01) }, uCrowdPanicAmt: { value: 0 },
    uCrowdPanic2: { value: new THREE.Vector4(0, -9999, 0, 0.01) }, uCrowdPanicAmt2: { value: 0 },
    uCrowdWave: { value: new THREE.Vector4(-1e4, 0, 1, 4) }, uCrowdWaveAxis: { value: new THREE.Vector4(0, 0, 1, 0) },
  };
  const cars = { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, -9999, 0, -1)) };
  const carVel = { value: [0, 1, 2, 3].map(V4) };
  const clear = { value: [V4(), V4()] };
  const heat = { value: Array.from({ length: MAX_HAZARDS }, V4) };
  const heatInfo = { value: Array.from({ length: MAX_HAZARDS }, V4) };
  const heatN = { value: 0 };
  const flight = [V4(), V4()], flightK = [V4(), V4()], flightN = { value: 0 };
  const evac = { value: [V4(), V4()] };
  const zone = { value: [V4(), V4()] }, zoneK = { value: [V4(), V4()] };
  const mourn = { value: new THREE.Vector4(0, 0, 0, 0) }, glad = { value: new THREE.Vector4(0, 0, 100, 0) };
  const watch = { value: new THREE.Vector4(0, 0, 0, 0) };
  const look = { value: new THREE.Vector4(0, 0, 0, 0) }, beat = { value: V4() }, rates = { value: V4() }, lod = { value: new THREE.Vector4(NEAR_R, MID_R, 150, 0) };
  const uniforms = {
    uCrowdAtlas: { value: crowdAtlas() },
    uWindTime: windUniform, uCrowdFlagPhase: flagPhaseUniform || windUniform, uCrowdCheer: cheerUniform,
    uFlagMode: flagModeUniform || { value: 0 }, uCrowdWet: wetUniform, uCrowdNight: WORLD_ATMO?.uNightLampStrength || { value: 0 },
    uCrowdShock: react.uCrowdShock, uCrowdWave: react.uCrowdWave, uCrowdWaveAxis: react.uCrowdWaveAxis,
    uCrowdWatch: watch,
    uCrowdFlight: { value: flight }, uCrowdFlightK: { value: flightK }, uCrowdFlightN: flightN,
    uCrowdCars: cars, uCrowdCarVel: carVel, uCrowdClear: clear, uCrowdEvac: evac, uCrowdZone: zone, uCrowdZoneK: zoneK,
    uCrowdHeat: heat, uCrowdHeatInfo: heatInfo, uCrowdHeatN: heatN,
    uCrowdLook: look, uCrowdBeat: beat, uCrowdRates: rates, uCrowdLod: lod, uCrowdMourn: mourn, uCrowdGlad: glad, uCrowdClose: { value: 0 },
  };
  // Double sided at every distance so the four materials share a program.
  const mats = [0, 1, 2, 3].map((kind) => crowdMaterial(kind, uniforms, atmosphere));
  const shadeMat = shadeMaterial(uniforms);
  const bodies = crowdBodies();

  // three.js calls update(camera) of an "LOD" for every camera that is about to draw it, mirrors and
  // probes included. That is the one place where the right camera is known before the children are listed.
  // (A plain Object3D: the renderer asks isGroup before isLOD.)
  const group = new THREE.Object3D();
  group.name = "Spectators";
  group.isLOD = true;
  group.autoUpdate = true;
  const close = new THREE.Group();   // near bodies and hand-held things
  close.name = "Crowd close by";
  close.userData.skipProbe = true;
  group.add(close);
  group.levels = [{ distance: 0, hysteresis: 0, object: close }];
  group.update = (camera) => chooseLevels(camera);
  const phones = new CrowdPhones(uniforms, { REC, ...F });
  group.add(phones.points);

  const stats = { people: 0, draws: 0, seats: 0, smashed: 0, near: 0, mid: 0, far: 0, triangles: 0 };
  const venues = [];
  const units = [];   // one far draw each: a stand, or a cluster of small open-air venues
  const quiet = (mesh, name, probe = false) => {
    mesh.name = name;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.userData.skipShadowCast = true;
    if (!probe) mesh.userData.skipProbe = true;
    return mesh;
  };

  // ---- Pools: the people around the camera, and hand-held things
  const makePool = (kind, cap, mat, name) => {
    const array = new Float32Array(cap * REC), buffer = new THREE.InstancedInterleavedBuffer(array, REC, 1);
    buffer.setUsage(THREE.DynamicDrawUsage);
    const geo = instancedGeometry(bodies[kind], buffer, 0, 0), mesh = quiet(new THREE.Mesh(geo, mat), name);
    mesh.frustumCulled = false;
    mesh.visible = false;
    close.add(mesh);
    return { kind, cap, array, buffer, geo, mesh, count: 0, key: -1, range: { start: 0, count: 0 }, tris: bodies[kind].triangles };
  };
  const nearPool = makePool("near", typeof window === "undefined" ? NEAR_MAX + 48 : FACES_CAP, mats[0], "Crowd torso pose, near bodies");
  const midPool = makePool("mid", MID_MAX + 420, mats[1], "Crowd middle bodies");
  const mealPool = makePool("meal", nearPool.cap, mats[0], "Crowd food and drink");
  const cupPool = makePool("cup", midPool.cap, mats[1], "Crowd distant concessions");
  const propPools = PROP_KINDS.map((k) => makePool(k, PROP_CAPS[k], mats[3], `Crowd ${k}s`));
  // Faces, hands and real clothes for whoever is close. The files come later; until then, or without them, the bodies above do.
  const nearPeople = typeof window === "undefined" ? null : createNearPeople({ atmosphere, crowdVertex: CROWD_VERTEX, uniforms, pool: nearPool, REC });
  if (nearPeople) {
    group.add(nearPeople.root);
    startFirst().then(() => nearPeople.load());
  }
  const upload = (pool) => {
    pool.geo.instanceCount = pool.count;
    pool.mesh.visible = pool.count > 0;
    if (!pool.count) return;
    pool.range.count = pool.count * REC;
    pool.buffer.updateRanges.length = 0;
    pool.buffer.updateRanges.push(pool.range);
    pool.buffer.needsUpdate = true;
  };

  // ---- Flat lists over all venues (grown while building, read every frame)
  let cells = { n: 0, x: [], y: [], z: [], r: [], start: [], count: [], venue: [] };
  let blocks = { n: 0, x: [], y: [], z: [], r: [], props: [] };
  // Math.hypot makes an array at every call: these loops take the root themselves
  const cellDist = [], midDist = [], order = [];
  let ordered = 0;
  let version = 0; // bumped when records change

  function addVenue(v, name) {
    const g = new THREE.Group();
    g.name = name;
    g.matrixAutoUpdate = false;
    group.add(g);
    const body = v.items.filter((i) => i.kind === "body");
    // Walk the original row before sorting into draw cells. A missed
    // seat, banner or aisle can break an intended conversation pair.
    let previous = null;
    for (const person of body) {
      const r = person.rec;
      if (!(r[6] & F.PERSON) || r[6] & F.BANNER) { previous = null; continue; }
      if (previous && previous.rec[5] === r[5] && !(previous.rec[6] & F.PARTNER_LEFT) && r[6] & F.PARTNER_LEFT &&
          r[13] > previous.rec[13] && r[13] - previous.rec[13] < 1.05) {
        const d = Math.hypot(r[0] - previous.rec[0], r[2] - previous.rec[2]);
        const angle = Math.atan2(eyeLevel(previous.rec) - eyeLevel(r), d);
        const pitch = Math.max(-7, Math.min(7, Math.round(angle / CHAT_STEP)));
        previous.paired = CHAT_PAIR | ((8 + pitch) << CHAT_PITCH);
        person.paired = CHAT_PAIR | ((8 - pitch) << CHAT_PITCH);
      }
      previous = person;
    }
    body.sort((a, b) => a.block - b.block || a.cell - b.cell);
    const array = new Float32Array(Math.max(1, body.length) * REC);
    body.forEach((it, i) => array.set(it.rec, i * REC));
    assignFaces(array, body.length, REC);
    for (let i = 0; i < body.length; ++i) if (body[i].paired) array[i * REC + 17] |= body[i].paired;
    // Loose props have their own draw and colours. Copy the owner's
    // body and conversation flags after nearby faces have been paired.
    const held = new Map();
    for (const p of v.items) if (p.kind === "flag" || p.kind === "umbrella") held.set(p.rec[4], p);
    for (let i = 0; i < body.length; i++) {
      const rec = body[i].rec;
      if (!(rec[6] & (F.FLAG | F.UMBRELLA))) continue;
      const prop = held.get(rec[4]);
      if (prop) prop.rec[17] |= array[i * REC + 17] & ((7 << 15) | CHAT_MASK);
    }
    const buffer = new THREE.InstancedInterleavedBuffer(array, REC, 1);
    const venue = { v, g, array, buffer, count: body.length, unit: null, offset: 0, props: {}, x: 0, y: 0, z: 0, r: 0 };
    const sphere = (from, to) => {
      let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
      for (let i = from; i < to; i++) {
        const o = i * REC;
        x0 = Math.min(x0, array[o]); x1 = Math.max(x1, array[o]); y0 = Math.min(y0, array[o + 1]); y1 = Math.max(y1, array[o + 1]); z0 = Math.min(z0, array[o + 2]); z1 = Math.max(z1, array[o + 2]);
      }
      return [(x0 + x1) / 2, (y0 + y1) / 2 + 0.9, (z0 + z1) / 2, Math.hypot(x1 - x0, y1 - y0 + 1.8, z1 - z0) / 2 + 0.6];
    };
    if (body.length) {
      const all = sphere(0, body.length);
      [venue.x, venue.y, venue.z, venue.r] = all;
      joinUnit(venue, name, v.openGround);
      for (const kind of PROP_KINDS) venue.props[kind] = v.items.filter((i) => i.kind === kind).sort((a, b) => a.block - b.block);
      for (let i = 0; i < body.length;) {
        const block = body[i].block, start = i, id = blocks.n;
        while (i < body.length && body[i].block === block) {
          const cell = body[i].cell, c0 = i;
          while (i < body.length && body[i].block === block && body[i].cell === cell) i++;
          const s = sphere(c0, i), n = cells.n++;
          cells.x[n] = s[0]; cells.y[n] = s[1]; cells.z[n] = s[2]; cells.r[n] = s[3]; cells.start[n] = c0; cells.count[n] = i - c0; cells.venue[n] = venues.length;
        }
        const s = sphere(start, i);
        blocks.n++;
        blocks.x[id] = s[0]; blocks.y[id] = s[1]; blocks.z[id] = s[2]; blocks.r[id] = s[3];
        blocks.props[id] = PROP_KINDS.map((kind) => {
          const list = venue.props[kind].filter((p) => p.block === block), a = new Float32Array(list.length * REC);
          list.forEach((p, k) => a.set(p.rec, k * REC));
          return a;
        });
      }
    }
    venue.props = null;
    v.items = null;
    venues.push(venue);
    g.userData.records = array; // 20 floats per person, read only
    stats.people += v.people;
    version++;
    return g;
  }

  /** Give a venue its far draw. Rail and bank pieces near each other share one. */
  function joinUnit(venue, name, openGround) {
    const small = venue.count < 330;
    let u = small ? units.find((q) => q.small && q.openGround === openGround && q.count + venue.count <= 900 && Math.hypot(q.x - venue.x, q.y - venue.y, q.z - venue.z) < 85) : null;
    if (!u) {
      u = { small, openGround, count: 0, array: venue.array, buffer: venue.buffer, mesh: null, shade: null, x: venue.x, y: venue.y, z: venue.z, r: venue.r, dist: 0, tris: 0, seen: false };
      units.push(u);
    } else {
      const array = new Float32Array((u.count + venue.count) * REC);
      array.set(u.array.subarray(0, u.count * REC));
      array.set(venue.array, u.count * REC);
      u.array = array;
      u.buffer = new THREE.InstancedInterleavedBuffer(array, REC, 1);
      // Smallest sphere around both.
      const dx = venue.x - u.x, dy = venue.y - u.y, dz = venue.z - u.z, d = Math.hypot(dx, dy, dz);
      if (d + venue.r > u.r) {
        const r = Math.max(venue.r, (d + u.r + venue.r) / 2), k = d > 1e-6 ? (r - u.r) / d : 0;
        u.x += dx * k; u.y += dy * k; u.z += dz * k; u.r = r;
      }
      u.mesh.geometry.dispose();
      u.shade?.geometry.dispose();
    }
    venue.unit = u;
    venue.offset = u.count;
    u.count += venue.count;
    const geometry = (body) => {
      const g = instancedGeometry(body, u.buffer, 0, u.count);
      g.boundingSphere.center.set(u.x, u.y, u.z);
      g.boundingSphere.radius = u.r + 1.5;
      return g;
    };
    const geo = geometry(bodies.far);
    if (u.mesh) u.mesh.geometry = geo;
    else {
      u.mesh = quiet(new THREE.Mesh(geo, mats[2]), `${name} far`, true);
      u.mesh.visible = false;
      group.add(u.mesh);
    }
    if (openGround) {
      const under = geometry(bodies.shade);
      if (u.shade) u.shade.geometry = under;
      else {
        u.shade = quiet(new THREE.Mesh(under, shadeMat), `Crowd shadows, ${name}`);
        u.shade.receiveShadow = false;
        u.shade.visible = false;
        group.add(u.shade);
      }
    }
  }

  // ---- Levels of detail
  const _m = new THREE.Matrix4(), _f = new THREE.Frustum(), _s = new THREE.Sphere();
  const inView = (x, y, z, r) => { _s.center.set(x, y, z); _s.radius = r; return _f.intersectsSphere(_s); };
  const standView = createStandView(uniforms);
  function cellInView(i, moved) {
    const x = cells.x[i], y = cells.y[i], z = cells.z[i], r = cells.r[i];
    if (inView(x, y, z, r + 1.5)) return true;
    if (!moved) return false;
    const extra = standView.margin(x, z, r);
    if (!extra || !inView(x, y, z, r + 1.5 + extra)) return false;
    // A runner could enter the lens from an otherwise invisible block.
    // Charge that block to the pool only once somebody actually does.
    const a = venues[cells.venue[i]].array, end = (cells.start[i] + cells.count[i]) * REC;
    for (let o = cells.start[i] * REC; o < end; o += REC) {
      if (!(a[o+6] & F.PERSON)) continue;
      const p = moved(a, o);
      if (p && inView(p.x, p.y, p.z, 1.3)) return true;
    }
    return false;
  }
  let budget = BUDGET * Math.min(1, quality);
  /** 'low' | 'medium' | 'high': who is drawn how well, never who is there. */
  function setDetail(level) {
    quality = level === "low" ? 0.4 : level === "medium" ? 0.7 : 1;
    budget = BUDGET * quality;
    version++;
  }
  let lastX = 0, lastZ = 0, lastT = 0, hurry = 0;
  const BINS = 96, bins = new Uint32Array(BINS);

  /** Copy the records of all cells nearer than `reach` into a pool, if that is another set than last time. */
  function gather(pool, dist, reach) {
    let key = version, n = 0;
    ordered = 0;
    for (let i = 0; i < cells.n; i++) {
      if (dist[i] < 0 || dist[i] - cells.r[i] > reach || n + cells.count[i] > pool.cap) continue;
      order[ordered++] = i;
      n += cells.count[i];
      key = (Math.imul(key, 31) + i + 1) | 0;
    }
    if (key === pool.key) return;
    pool.key = key;
    n = 0;
    for (let k = 0; k < ordered; k++) {
      const c = order[k], src = venues[cells.venue[c]].array, from = cells.start[c] * REC, len = cells.count[c] * REC;
      for (let q = 0, to = n * REC; q < len; q++) pool.array[to + q] = src[from + q];
      n += cells.count[c];
    }
    pool.count = n;
    upload(pool);
  }

  /** How far the people with faces reach: counts heads in view, not blocks of seats, so a full stand has them ten metres deep. */
  function facesReach(nearR, cx, cy, cz, moved) {
    bins.fill(0);
    let records = 0;
    for (let i = 0; i < cells.n; i++) {
      if (cellDist[i] < 0) continue;
      const src = venues[cells.venue[i]].array, end = (cells.start[i] + cells.count[i]) * REC;
      records += cells.count[i];
      for (let o = cells.start[i] * REC; o < end; o += REC) {
        const dx = src[o] - cx, dy = src[o + 1] + 0.8 - cy, dz = src[o + 2] - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d >= nearR) continue;
        const p = moved && (src[o+6] & F.PERSON) && moved(src, o);
        if (p ? inView(p.x, p.y, p.z, 1.3) : inView(src[o], src[o + 1] + 0.8, src[o + 2], 1)) bins[Math.floor((d / nearR) * BINS)]++;
      }
    }
    let sum = 0;
    for (let b = 0; b < BINS; b++) if ((sum += bins[b]) > FACES_MAX * quality) { nearR *= b / BINS; break; }
    // Whole blocks are copied: not more than fit
    for (; records > FACES_CAP; nearR *= 0.95) {
      records = 0;
      for (let i = 0; i < cells.n; i++) if (cellDist[i] >= 0 && cellDist[i] - cells.r[i] <= nearR) records += cells.count[i];
      if (records <= FACES_CAP) break;
    }
    return nearR;
  }

  // Draw the lids, straws and buns only for nearby customers. Derive
  // these instances from the selected body records, including changes
  // to damaged seats. No second cull and no scan on a stationary frame.
  function gatherMeals(pool, meals) {
    if (meals.key === pool.key) return;
    meals.key = pool.key;
    meals.count = 0;
    for (let i = 0; i < pool.count * REC; i += REC) {
      const flags = pool.array[i + 6];
      if ((flags & (F.PERSON | F.CUP)) !== (F.PERSON | F.CUP)) continue;
      const to = meals.count++ * REC;
      for (let k = 0; k < REC; k++) meals.array[to + k] = pool.array[i + k];
    }
    upload(meals);
  }

  /** What people hold and sit on is all that is left of the near bodies once they have faces. */
  function onlyProps(pool) {
    const { aPart } = pool.geo.attributes, index = pool.geo.index.array, keep = [];
    for (let i = 0; i < index.length; i += 3) { const v = Math.round(aPart.getW(index[i])); if (v === VIS.SEAT || v === VIS.PHONE || v === VIS.CUP) keep.push(index[i], index[i + 1], index[i + 2]); }
    pool.geo.setIndex(keep);
    pool.tris = keep.length / 3;
  }

  function chooseLevels(camera) {
    const cam = camera.matrixWorld.elements, cx = cam[12], cy = cam[13], cz = cam[14];
    if ((camera.layers.mask & 1) === 0) {
      phones.points.visible = false;
      // Mirrors see the far bodies only; the blurred paint probe (a cube face, 90 degrees) sees nobody.
      const probe = Math.abs(camera.fov) > 89; // the faces of a cube camera have a negative angle
      lod.value.set(0, 0, 0, 0);
      nearPeople?.hide();
      for (let i = 0; i < units.length; i++) {
        units[i].mesh.visible = !probe;
        units[i].mesh.geometry.setDrawRange(0, FAR_CHEAP_INDICES);
        if (units[i].shade) units[i].shade.visible = false;
      }
      return;
    }
    phones.step(version, venues);
    const e = camera.projectionMatrix.elements;
    // Metres that look like one metre does through the reference lens.
    const zoom = camera.isPerspectiveCamera ? Math.max(0.12, Math.min(2.2, 1 / e[5] / REF_TAN)) : 1;
    _f.setFromProjectionMatrix(_m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));

    // Nobody can study a face from a passing car: 0 up to 10 m/s, 1 from 30 m/s on
    const t = performance.now(), dt = (t - lastT) / 1000;
    if (dt > 0.001) {
      const v = Math.hypot(cx - lastX, cz - lastZ) / dt, want = v > 150 || dt > 0.5 ? 0 : Math.max(0, Math.min(1, (v - 10) / 20)); // a cut is not a move
      hurry += (want - hurry) * Math.min(1, dt * 3);
      lastX = cx; lastZ = cz; lastT = t;
    }

    // Near radius: as wished, or smaller when that would be too many people.
    const moved = standView.begin();
    let nearR = Math.min((nearPeople?.ready ? FACES_R : NEAR_R) * quality * (1 + (HURRY_NEAR - 1) * hurry) / zoom, 90);
    bins.fill(0);
    for (let i = 0; i < cells.n; i++) {
      const dx = cells.x[i] - cx, dy = cells.y[i] - cy, dz = cells.z[i] - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      cellDist[i] = d;
      if (d - cells.r[i] > nearR || !cellInView(i, moved)) { cellDist[i] = -1; continue; }
      bins[Math.min(BINS - 1, Math.floor((Math.max(0, d - cells.r[i]) / nearR) * BINS))] += cells.count[i];
    }
    let sum = 0;
    if (nearPeople?.ready) { nearR = facesReach(nearR, cx, cy, cz, moved); sum = FACES_MAX; }
    else for (let b = 0; b < BINS; b++) {
      sum += bins[b];
      if (sum > NEAR_MAX * quality) { nearR *= Math.max(0, b) / BINS; break; }
    }
    // Middle radius: what is left of the budget after the near people and everybody far away.
    const tinyR = FAR_TINY_R * quality / zoom;
    let base = 0;   // triangles of the far bodies in view, without arms and legs
    for (let i = 0; i < units.length; i++) {
      const v = units[i];
      const dx = v.x - cx, dy = v.y - cy, dz = v.z - cz;
      v.dist = Math.sqrt(dx * dx + dy * dy + dz * dz) - v.r;
      v.seen = inView(v.x, v.y, v.z, v.r + 1.5);
      v.tris = (v.dist < tinyR ? FAR_CHEAP_INDICES : FAR_TINY_INDICES) / 3;
      if (v.seen) base += v.count * v.tris;
    }
    const farTris = bodies.far.triangles, cheapTris = FAR_CHEAP_INDICES / 3, midTris = bodies.mid.triangles;
    const midMax = Math.max(MID_MIN * quality, Math.min(MID_MAX * quality, (budget - base - Math.min(sum, NEAR_MAX * quality) * nearPool.tris) / midTris));
    let midR = Math.min(MID_R * quality * (1 + (HURRY_MID - 1) * hurry) / zoom, 420);
    const inner = nearR * 0.86;
    bins.fill(0);
    for (let i = 0; i < cells.n; i++) {
      const r = cells.r[i], dx = cells.x[i] - cx, dy = cells.y[i] - cy, dz = cells.z[i] - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      midDist[i] = -1;
      if (d - r >= midR || d + r <= inner || !(cellDist[i] >= 0 || cellInView(i, moved))) continue;
      midDist[i] = d;
      bins[Math.min(BINS - 1, Math.floor((Math.max(0, d - r) / midR) * BINS))] += cells.count[i];
    }
    sum = 0;
    for (let b = 0; b < BINS; b++) {
      sum += bins[b];
      if (sum > midMax) { midR *= b / BINS; break; }
    }
    midR = Math.max(midR, nearR * 1.15);

    gather(nearPool, cellDist, nearR);
    gather(midPool, midDist, midR);
    gatherMeals(nearPool, mealPool);
    gatherMeals(midPool, cupPool);
    lod.value.set(nearR, midR, 150 * quality / zoom, 0);
    const faces = nearPeople?.choose(camera, nearR, zoom, quality, moved);
    if (nearPeople?.ready && !uniforms.uCrowdClose.value) { uniforms.uCrowdClose.value = 1; onlyProps(nearPool); }

    // The far bodies of a venue are one draw. People who are drawn better already fold away in the vertex shader.
    const mid = midPool.count;
    let far = 0, draws = (nearPool.count ? 1 : 0) + (mid ? 1 : 0), tris = nearPool.count * nearPool.tris + mid * midTris + base, propKey = version;
    if (cupPool.count) { draws++; tris += cupPool.count * cupPool.tris; }
    if (mealPool.count) { draws++; tris += mealPool.count * mealPool.tris; }
    for (let i = 0; i < blocks.n; i++) {
      const dx = blocks.x[i] - cx, dy = blocks.y[i] - cy, dz = blocks.z[i] - cz, r = blocks.r[i];
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) - r > PROP_FAR * quality / zoom || !inView(blocks.x[i], blocks.y[i], blocks.z[i], r + 1.5)) continue;
      propKey = (Math.imul(propKey, 31) + i + 1) | 0;
    }
    // Arms and legs for the nearest far venues, while the budget lasts.
    let fullR = FAR_FULL_R * quality / zoom;
    bins.fill(0);
    for (let i = 0; i < units.length; i++) {
      const v = units[i];
      if (v.seen && v.dist < fullR) bins[Math.min(BINS - 1, Math.floor((Math.max(0, v.dist) / fullR) * BINS))] += v.count;
    }
    let extra = budget - tris;
    for (let b = 0; b < BINS; b++) {
      extra -= bins[b] * (farTris - cheapTris);
      if (extra < 0) { fullR *= b / BINS; break; }
    }
    for (let i = 0; i < units.length; i++) {
      const v = units[i];
      const cheap = v.dist >= fullR;
      if (v.stairs) v.stairs.visible = v.dist < STAIR_R * quality / zoom;
      if (v.shade) {
        v.shade.visible = v.seen && v.dist < SHADE_R * quality / zoom;
        if (v.shade.visible) { draws++; tris += v.count * 2; }
      }
      v.mesh.visible = v.dist + 2 * v.r > midR * 0.84;
      v.mesh.geometry.setDrawRange(0, cheap ? v.tris * 3 : Infinity);
      if (!v.seen) continue;
      if (!v.mesh.visible) { tris -= v.count * v.tris; continue; }
      draws++; far += v.count;
      if (!cheap) tris += v.count * (farTris - v.tris);
    }
    const raining = wetUniform.value > 0.2;
    propKey = (propKey * 2 + (raining ? 1 : 0)) | 0;
    if (propKey !== propPools[0].key) {
      propPools[0].key = propKey;
      fillProps(cx, cy, cz, zoom, raining);
    }
    for (let k = 0; k < propPools.length; k++) if (propPools[k].count) { draws++; tris += propPools[k].count * propPools[k].tris; }
    stats.near = nearPool.count; stats.mid = mid; stats.far = far; stats.draws = draws + (faces?.draws ?? 0); stats.triangles = tris + (faces?.triangles ?? 0);
  }

  /** Flags, banners, umbrellas, wheelchairs and blankets of the blocks in view. */
  function fillProps(cx, cy, cz, zoom, raining) {
    for (let k = 0; k < propPools.length; k++) {
      const pool = propPools[k], range = PROP_R[pool.kind] * quality / zoom;
      pool.count = 0;
      if (pool.kind !== "umbrella" || raining) {
        for (let b = 0; b < blocks.n && pool.count < pool.cap; b++) {
          const a = blocks.props[b][k];
          if (!a.length || Math.hypot(blocks.x[b] - cx, blocks.y[b] - cy, blocks.z[b] - cz) - blocks.r[b] > range || !inView(blocks.x[b], blocks.y[b], blocks.z[b], blocks.r[b] + 2)) continue;
          const len = Math.min(a.length, (pool.cap - pool.count) * REC);
          for (let q = 0, to = pool.count * REC; q < len; q++) pool.array[to + q] = a[q];
          pool.count += len / REC;
        }
      }
      upload(pool);
    }
  }

  // ---- Venues
  const up = new THREE.Vector3(0, 1, 0);
  let waveHalfL = 0;
  const frame = (def) => {
    const f = new THREE.Vector3(def.sh[0], def.sh[1], def.sh[2]).multiplyScalar(def.out).setY(0).normalize();
    const r = new THREE.Vector3().crossVectors(up, f).normalize();
    return { f: [f.x, 0, f.z], r: [r.x, 0, r.z], yaw: Math.atan2(-f.x, -f.z) };
  };
  const seedOf = (def, opts) => (opts.seed ?? (Math.round(def.base[0] * 200) ^ Math.round(def.base[2] * 733))) >>> 0;

  function setWaveAxis({ base, right, L }) {
    waveHalfL = L * 0.5;
    react.uCrowdWaveAxis.value.set(base[0], base[2], right[0], right[2]);
    react.uCrowdWave.value.set(-1e4, 0, waveHalfL, 4.0); // keep equal to WAVE_WIDTH in crowd-life.js
  }

  function seatStand(def, opts = {}) {
    const { f, r, yaw } = frame(def), covered = def.roof ?? opts.roof ?? true;
    const v = new Venue("Stand crowd", def.base, r, f, def.L * 0.5, yaw);
    const res = peopleStand(v, def, seedOf(def, opts), covered), people = v.people;
    const g = addVenue(v, "Stand crowd");
    const stairs = standStairs(g, def, r, f), unit = venues[venues.length - 1].unit;
    if (unit) unit.stairs = stairs;
    if (def.isMain && waveHalfL === 0) setWaveAxis({ base: def.base, right: r, L: def.L });
    stats.seats += res.seats.length;
    return { group: g, count: people, seats: res.seats, emptySeats: res.emptySeats, columns: res.columns, aisleXs: res.aisleXs };
  }
  const openAir = (fill, name) => (def, opts = {}) => {
    const { f, r, yaw } = frame(def), v = new Venue(name, def.base, r, f, def.L * 0.5 + 1.5, yaw);
    v.openGround = true;
    fill(v, def, seedOf(def, opts), opts.groundAt);
    const count = v.people;
    return { group: addVenue(v, name), count, seats: [], emptySeats: [], columns: 0, aisleXs: [] };
  };
  const fillBank = openAir(peopleBank, "Bank crowd"), fillRail = openAir(peopleRail, "Rail crowd");

  // ---- Per-frame numbers
  let last = null, carsFed = false;
  const prev = new Float32Array(16).fill(NaN);  // x y z t of each car slot at the last call
  const vel = new Float32Array(12);
  const zoneAge = [1e3, 1e3], zonePrev = [0, 0], clearPrev = [0, 0, 0, 0];
  const smashAt = [{ x: 0, z: 0, r: 0, amt: 0, on: false }, { x: 0, z: 0, r: 0, amt: 0, on: false }];
  const _flat = new Float32Array(4), _was = new Float32Array(16), _velWas = new Float32Array(12);

  function carsFrom(flat, n) {
    const now = windUniform.value;
    _was.set(prev);
    _velWas.set(vel);
    for (let i = 0; i < 4; i++) {
      const slot = cars.value[i], s = carVel.value[i];
      if (i >= n || !(flat[i * 4 + 3] >= 0)) { slot.set(0, -9999, 0, -1); s.set(0, 0, 0, 0); prev[i * 4] = NaN; continue; }
      const x = flat[i * 4], y = flat[i * 4 + 1], z = flat[i * 4 + 2];
      // The caller sorts by distance, so find which car this was a moment ago.
      let from = -1, best = 12;
      for (let j = 0; j < 4; j++) {
        const d = Math.hypot(x - _was[j * 4], y - _was[j * 4 + 1], z - _was[j * 4 + 2]);
        if (d < best) { best = d; from = j; }
      }
      let vx = 0, vy = 0, vz = 0;
      if (from >= 0) {
        const dt = now - _was[from * 4 + 3];
        vx = _velWas[from * 3]; vy = _velWas[from * 3 + 1]; vz = _velWas[from * 3 + 2];
        if (dt > 1e-4 && dt < 0.5) {
          const k = Math.min(1, dt * 9);
          vx += ((x - _was[from * 4]) / dt - vx) * k; vy += ((y - _was[from * 4 + 1]) / dt - vy) * k; vz += ((z - _was[from * 4 + 2]) / dt - vz) * k;
        } else if (dt <= 1e-4 && dt >= 0) { // called twice in one frame
          prev[i * 4 + 3] = _was[from * 4 + 3];
        }
      }
      slot.set(x, y, z, flat[i * 4 + 3]);
      s.set(vx, vy, vz, 0);
      vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz;
      prev[i * 4] = x; prev[i * 4 + 1] = y; prev[i * 4 + 2] = z; prev[i * 4 + 3] = now;
    }
  }
  function setCars(flat, n) {
    carsFed = true;
    carsFrom(flat, n);
  }

  function setClear(x, y, z, radius, amt, slot = 0) {
    const c = clear.value[slot ? 1 : 0], a = clampFinite(amt, 0, 1, 0);
    if (!Number.isFinite(x) || !Number.isFinite(z)) { c.w = 0; return; }
    c.set(x, z, clampFinite(radius, 0, 60, 0), a);
  }
  function setCheer(level) {
    cheerUniform.value = clampFinite(level, -1, 1.5, 0);
  }

  function setReaction(r) {
    if (!r) return;
    if (r.flights) {
      let n = 0;
      for (const f of r.flights) {
        if (n === flight.length) break;
        if (!(f.lead > 0 && f.r > 0) || !Number.isFinite(f.x + f.y + f.z + f.r + f.ux + f.uz + f.lead + f.age)) continue;
        flight[n].set(f.x, f.y, f.z, f.r);
        flightK[n++].set(f.ux, f.uz, f.lead, f.age);
      }
      flightN.value = n;
    }
    if (r.shock !== undefined) react.uCrowdShock.value = clampFinite(r.shock, 0, 1.2, react.uCrowdShock.value);
    if (r.watch) {
      const { x, y, z, w } = r.watch;
      if (w > 0 && Number.isFinite(x + y + z + w)) watch.value.set(x, y, z, Math.min(1, w));
      else watch.value.set(0, 0, 0, 0);
    }
    if (r.hazards) {
      let n = 0;
      for (let i = 0; i < r.hazards.length && n < MAX_HAZARDS; i++) {
        const h = r.hazards[i];
        if (!h || !(h.gap > 0.001 && h.clear > 0) || !Number.isFinite(h.x + h.z + h.y + h.clear + h.gap + h.rate)) continue;
        heat.value[n].set(h.x, h.z, h.clear, h.gap);
        heatInfo.value[n++].set(h.y, h.rate, Number.isFinite(h.age) ? h.age : 0, h.peak > h.gap ? h.gap / h.peak : 1);
      }
      heatN.value = n;
    }
    const e = r.cue;
    if (e) {
      if (e.radius > 0 && e.duration > 0 && Number.isFinite(e.x + e.y + e.z + e.radius + e.age + e.duration + e.strength + e.seed)) {
        look.value.set(e.x, e.y, e.z, e.radius);
        beat.value.set(e.age, e.duration, e.strength, e.seed);
      } else { look.value.set(0, 0, 0, 0); beat.value.set(0, 0, 0, 0); }
    }
    const two = r.slot === 1, p = (two ? react.uCrowdPanic2 : react.uCrowdPanic).value, amt = two ? react.uCrowdPanicAmt2 : react.uCrowdPanicAmt, pp = r.panicPos;
    if (pp) {
      const x = Array.isArray(pp) ? pp[0] : pp.x, y = Array.isArray(pp) ? pp[1] : pp.y, z = Array.isArray(pp) ? pp[2] : pp.z;
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        // A second accident somewhere else frightens people afresh.
        if (Math.hypot(x - p.x, z - p.z) > 8) zoneAge[two ? 1 : 0] = 1e3;
        p.x = x; p.y = y; p.z = z;
      }
    }
    if (r.mourn !== undefined && r.mournPos) mourn.value.set(clampFinite(r.mournPos.x, -1e5, 1e5, 0), clampFinite(r.mournPos.z, -1e5, 1e5, 0), clampFinite(r.mournRadius, 0, 1e4, 0), clampFinite(r.mourn, 0, 2, 0));
    if (r.glad !== undefined) glad.value.set(clampFinite(r.gladX, -1e5, 1e5, 0), clampFinite(r.gladZ, -1e5, 1e5, 0), clampFinite(r.gladRadius, 1, 1e4, 100), clampFinite(r.glad, 0, 1, 0));
    if (r.panicRadius !== undefined) p.w = clampFinite(r.panicRadius, 0.01, 120, p.w);
    if (r.panicIntensity !== undefined) amt.value = clampFinite(r.panicIntensity, 0, 1.5, amt.value);
    if (waveHalfL > 0) {
      const ph = clampFinite(r.wavePhase, 0, 1, null);
      if (ph !== null) react.uCrowdWave.value.x = -waveHalfL - 3 + ph * (waveHalfL * 2 + 6);
      if (r.waveActive !== undefined) react.uCrowdWave.value.y = clampFinite(r.waveActive, 0, 1, react.uCrowdWave.value.y);
    }
  }

  /** Once per frame, before drawing. Everything here is arithmetic on existing numbers. */
  function update() {
    const now = windUniform.value;
    const dt = last === null ? 0 : Math.max(0, Math.min(0.1, now - last));
    last = now;
    if (!carsFed) { // nobody sends the cars: use the one position the scene knows
      const c = carPosUniform.value;
      _flat[0] = c.x; _flat[1] = c.y; _flat[2] = c.z;
      _flat[3] = c.y < -900 ? -1 : Math.hypot(vel[0], vel[2]);
      carsFrom(_flat, 1);
    }
    for (let i = 0; i < 2; i++) {
      const p = (i ? react.uCrowdPanic2 : react.uCrowdPanic).value, a = (i ? react.uCrowdPanicAmt2 : react.uCrowdPanicAmt).value;
      if (a > 0.03 && (zonePrev[i] <= 0.03 || zoneAge[i] >= 1e3)) zoneAge[i] = 0;
      else if (a > 0.03) zoneAge[i] = Math.min(999, zoneAge[i] + dt);
      else zoneAge[i] = 1e3;
      const k = zoneK.value[i], fall = dt > 0 ? Math.max(0, (zonePrev[i] - a) / dt) : 0;
      zone.value[i].copy(p);
      k.set(a, zoneAge[i], k.z + (Math.min(0.55, fall) - k.z) * Math.min(1, dt * 5), 0);
      zonePrev[i] = a;
    }
    // Wrecked seats stay empty until restore(); the live circle takes over while it covers the same place.
    for (let i = 0; i < 2; i++) {
      const s = smashAt[i], e = evac.value[i];
      let cover = 0;
      for (let k = 0; k < 2; k++) {
        const c = clear.value[k];
        if (Math.hypot(c.x - s.x, c.y - s.z) < Math.max(c.z, s.r)) cover = Math.max(cover, c.w);
      }
      s.amt = s.on ? Math.min(1, s.amt + dt * 1.7) : 0;
      e.set(s.x, s.z, s.r, s.on ? s.amt * (1 - cover) : 0);
    }
    const rv = rates.value, k4 = Math.min(1, dt * 7);
    if (dt > 0) {
      rv.x += ((clear.value[0].w - clearPrev[0]) / dt - rv.x) * k4;
      rv.y += ((clear.value[1].w - clearPrev[1]) / dt - rv.y) * k4;
      rv.z += ((evac.value[0].w - clearPrev[2]) / dt - rv.z) * k4;
      rv.w += ((evac.value[1].w - clearPrev[3]) / dt - rv.w) * k4;
      clearPrev[0] = clear.value[0].w; clearPrev[1] = clear.value[1].w; clearPrev[2] = evac.value[0].w; clearPrev[3] = evac.value[1].w;
    }
  }

  // ---- Wrecked seating
  let nextSmash = 0;
  const touched = (v) => { v.buffer.needsUpdate = true; v.unit.buffer.needsUpdate = true; version++; };
  /** Take the seats within `radius` of a point away; the people there leave and stay away. Returns how many seats. */
  function smashArea(x, y, z, radius) {
    let seats = 0, people = 0;
    if (!(radius > 0) || !Number.isFinite(x + z)) return 0;
    for (const v of venues) {
      if (!v.count || Math.hypot(v.x - x, v.z - z) > v.r + radius) continue;
      let hit = false;
      for (let i = 0, o = 0; i < v.count; i++, o += REC) {
        const a = v.array, fl = a[o + 6];
        if (fl & F.SMASHED || (a[o] - x) ** 2 + (a[o + 2] - z) ** 2 + (Number.isFinite(y) ? Math.max(0, Math.abs(a[o + 1] - y) - 1.2) ** 2 : 0) > radius * radius) continue;
        a[o + 6] = v.unit.array[(v.offset + i) * REC + 6] = fl | F.SMASHED;
        if (fl & F.SEAT) seats++;
        if (fl & F.PERSON) people++;
        hit = true;
      }
      if (hit) touched(v);
    }
    if (seats || people) {
      let s = smashAt.find((q) => q.on && Math.hypot(q.x - x, q.z - z) < q.r + radius * 0.5);
      if (s) s.r = Math.max(s.r, radius * 1.15);
      else {
        s = smashAt[nextSmash]; nextSmash = 1 - nextSmash;
        s.x = x; s.z = z; s.r = radius * 1.15; s.amt = 0;
      }
      s.on = true;
    }
    stats.smashed += seats;
    return seats;
  }
  function restore() {
    for (const v of venues) {
      let hit = false;
      for (let i = 0, o = 6; i < v.count; i++, o += REC) if (v.array[o] & F.SMASHED) { v.array[o] &= ~F.SMASHED; v.unit.array[(v.offset + i) * REC + 6] = v.array[o]; hit = true; }
      if (hit) touched(v);
    }
    for (const s of smashAt) { s.on = false; s.amt = 0; }
    stats.smashed = 0;
  }

  return {
    group,
    /** Warm the shared crowd program before the first stand comes into view. */
    slow: [nearPool.mesh],
    uniforms: { react, cars, carVel, clear, look, beat, watch, heat, heatInfo, heatN, flight, flightK, flightN },
    glsl: CROWD_GLSL,
    /** Give another vertex shader the uniforms that CROWD_GLSL.pars declares. */
    bind(shader) {
      shader.uniforms.uCrowdLook = look;
      shader.uniforms.uCrowdBeat = beat;
      shader.uniforms.uCrowdCars = cars;
      shader.uniforms.uCrowdCarVel = carVel;
      shader.uniforms.uCrowdClear = clear;
      shader.uniforms.uCrowdHeat = heat;
      shader.uniforms.uCrowdHeatInfo = heatInfo;
      shader.uniforms.uCrowdHeatN = heatN;
    },
    seatStand, fillBank, fillRail, update, setCars, setClear, setCheer, setReaction, setWaveAxis, smashArea, restore, chooseLevels, setDetail,
    dispose() {
      group.removeFromParent();
      group.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
      for (const m of mats) m.dispose();
      phones.dispose();
    },
    stats,
  };
}

function clampFinite(v, lo, hi, fallback) {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

/** Aisle stairs: half treads with pale nosings, and a balustrade on both sides. */
function standStairs(parent, def, r, f) {
  const local = new THREE.Group();
  local.name = "Stand stairs";
  local.position.set(def.base[0], def.base[1], def.base[2]);
  local.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...r), new THREE.Vector3(0, 1, 0), new THREE.Vector3(...f)));
  const detail = buildingDetails(local), steel = 0xa3abb1, tiers = def.tiers;
  for (const x of standAisles(def.L)) {
    for (let row = 0; row < tiers; row++) {
      const y = (row + 1) * STEP_H, z = row * STEP_D;
      // Flush stripes across the through path. Leave a level landing in
      // front of each row, including the full rolling width at row zero.
      detail.block(x, y - 0.015, z + 0.03, 1.16, 0.032, 0.06, 0xdbc995);
      if (row === 0) continue;
      const depth = row === 1 ? 0.30 : 0.34;
      detail.block(x, y - 0.34, z - depth / 2, 1.19, 0.296, depth, 0x707778);
      detail.block(x, y - 0.21, z - depth + 0.02, 1.16, 0.039, 0.038, 0xcbb88b);
      // Handholds above each rise follow the same rake as the stairway.
      // An unbroken rail would fence off the landings from the seat rows.
      const grip = row === 1 ? 0.19 : 0.26, post = grip - 0.02;
      for (const side of [-1, 1]) {
        const ax = x + 0.55 * side, top = y + 0.93, rise = STEP_H / STEP_D;
        detail.beam(ax, y - 0.20, z - post, ax, top - post * rise, z - post, 0.026, steel, 5);
        detail.beam(ax, y, z, ax, top, z, 0.026, steel, 5);
        detail.beam(ax, top - grip * rise, z - grip, ax, top, z, 0.035, steel, 5);
      }
    }
  }
  detail.build("Terrace stair nosings and balustrades");
  parent.add(local);
  return local;
}

/** Merge an array of BufferGeometries (positions + normals, and UVs/colors if present on all). */
function mergeSimpleGeos(geos) {
  const expanded = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  let hasUv = true;
  let hasColor = false;
  for (const g of expanded) {
    totalVerts += g.attributes.position.count;
    if (!g.attributes.uv) hasUv = false;
    if (g.attributes.color) hasColor = true;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = hasUv ? new Float32Array(totalVerts * 2) : null;
  const col = hasColor ? new Float32Array(totalVerts * 3) : null;
  let off = 0;
  for (const g of expanded) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array, off * 3);
    nrm.set(g.attributes.normal.array, off * 3);
    if (uv) uv.set(g.attributes.uv.array, off * 2);
    if (col) {
      if (g.attributes.color) {
        col.set(g.attributes.color.array, off * 3);
      } else {
        col.fill(1.0, off * 3, (off + count) * 3);
      }
    }
    off += count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  if (uv) out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  for (let i = 0; i < expanded.length; i++) {
    if (expanded[i] !== geos[i]) expanded[i].dispose();
  }
  return out;
}

// Static architectural details share one vertex-colour draw per building.
// Keeping these parts local also lets the renderer cull an entire terrace.
function buildingDetails(parent) {
  const box = new THREE.BoxGeometry();
  const parts = [], tints = [];
  const up = new THREE.Vector3(0,1,0);
  const add = (geometry, color, x,y,z) => {
    parts.push(geometry.translate(x,y,z));
    tints.push(new THREE.Color(color));
  };
  return {
    block(x,y,z,w,h,d,color,tilt=0,yaw=0) {
      add(box.clone().scale(w,h,d).rotateX(tilt).rotateY(yaw),color,x,y,z);
    },
    beam(x,y,z,u,v,w,r,color,sides=6) {
      const axis = new THREE.Vector3(u-x,v-y,w-z);
      const stem = new THREE.CylinderGeometry(r,r,axis.length(),sides,1,true);
      stem.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up,axis.normalize()));
      add(stem,color,(x+u)/2,(y+v)/2,(z+w)/2);
    },
    add,
    build(name) {
      if (!parts.length) return;
      const geo = mergeSimpleGeos(parts);
      const posAttr = geo.attributes.position;
      const nrmAttr = geo.attributes.normal;
      const tint = new Float32Array(posAttr.count * 3);
      let cursor = 0;
      parts.forEach((part, i) => {
        const n = part.index?.count ?? part.attributes.position.count;
        for (let j = 0; j < n; ++j) {
          const vi = cursor / 3;
          const py = posAttr.getY(vi);
          const ny = nrmAttr.getY(vi);
          // Subtle architectural ground-contact + overhang soffit AO so pit bays & trusses read with depth
          const baseAo = 0.78 + 0.22 * THREE.MathUtils.clamp(py / 4.2, 0, 1);
          const soffitAo = ny < -0.45 ? 0.78 : ny > 0.45 ? 1.04 : 0.96;
          const ao = Math.min(1.05, baseAo * soffitAo);
          tint[cursor] = tints[i].r * ao;
          tint[cursor + 1] = tints[i].g * ao;
          tint[cursor + 2] = tints[i].b * ao;
          cursor += 3;
        }
      });
      geo.setAttribute("color", new THREE.BufferAttribute(tint, 3));
      for (const part of parts) part.dispose();
      box.dispose();
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true, metalness: 0.14, roughness: 0.61,
      });
      const bldAtmoOpts = {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.60,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      };
      mat.customProgramCacheKey = () => atmoCacheKey(bldAtmoOpts);
      mat.onBeforeCompile = (shader) => {
        applyWorldAtmosphere(shader, bldAtmoOpts);
      };
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      parent.add(mesh);
    }
  };
}
