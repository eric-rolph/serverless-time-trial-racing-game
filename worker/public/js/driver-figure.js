// The racing driver as a person: skeleton, inverse kinematics, movement and drawing. No decisions here (driver-scene.js),
// no DOM beyond two canvases, no import of three.js: the caller hands it over.
//
//   Body         joints from a pose: hands and feet are put where they are asked for, elbows, knees and spine follow
//   Mover        moves a Body: overlapping reaches, steps that stay where they are put, look, breath, things in the hands
//   DriverFigure one skinned mesh with one material: overalls, gloves, boots, helmet, face, hair and what is carried
//
// Frames are right-handed, y up, +z ahead, +x to the left, like the car's.
import { paintPortrait, showPortrait, PORTRAIT_NORMAL, PORTRAIT_VERTEX, PORTRAIT_FRAGMENT } from "./driver-portrait.js";
import { FIGURE, FIGURE_DATA } from "./driver-figure-mesh.js";
import { CH } from "./crew-space.js";
import { sway } from "./crew-motion.js";

const NAMES = [...FIGURE.bones, "gloveL", "gloveR"]; // the last two: the gloves once they are off
export const BONES = Object.freeze(Object.fromEntries(NAMES.map((n, i) => [n, i])));
const NB = NAMES.length, J = FIGURE.joints, B = BONES;
const HUMERUS = FIGURE.humerus, FOREARM = FIGURE.forearm;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;
/** Start and stop without a jerk, the way a hand reaches. */
export const reach = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (10 + t * (6 * t - 15)));
/** What is left of the speed somebody had when he changed his mind: sets off with it, and is gone at the end. */
const carry = (t) => (t <= 0 || t >= 1 ? 0 : t * (1 - t) * (1 - t) * (1 - t));
/** A hand is fast early and arrives gently: most of the way is done before half of the time. */
const early = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * (1.12 - 0.12 * t));
const hump = (t) => (t <= 0 || t >= 1 ? 0 : 16 * t * t * (1 - t) * (1 - t));
const wrap = (a) => {
    a = (a + Math.PI) % (2 * Math.PI);
  return a < 0 ? a + Math.PI : a - Math.PI;
};

// ---------------------------------------------------------------- small vector kit: plain arrays, rotations as [x, y, z, w]
const V = (x = 0, y = 0, z = 0) => new Float64Array([x, y, z]);
const Q = () => new Float64Array([0, 0, 0, 1]);
const set = (o, x, y, z) => {
  o[0] = x;
  o[1] = y;
  o[2] = z;
  return o;
};
const copy = (o, a) => {
  for (let i = 0; i < a.length; i++) o[i] = a[i];
  return o;
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.sqrt(dot(a, a));
const sub = (o, a, b) => set(o, a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const addS = (o, a, b, k) => set(o, a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k);
const lerp = (o, a, b, t) => set(o, mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t));
const cross = (o, a, b) => set(o, a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
const unit = (o, a) => {
  const l = len(a) || 1;
  return set(o, a[0] / l, a[1] / l, a[2] / l);
};
/** a without its part along the unit vector n, made unit; `spare` stands in when nothing is left. */
const square = (o, a, n, spare) => {
  const k = dot(a, n);
  set(o, a[0] - n[0] * k, a[1] - n[1] * k, a[2] - n[2] * k);
  if (dot(o, o) < 1e-8) {
    const s = dot(spare, n);
    set(o, spare[0] - n[0] * s, spare[1] - n[1] * s, spare[2] - n[2] * s);
  }
  return unit(o, o);
};
const qmul = (o, a, b) => {
  const x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
  const z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    w = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
  o[0] = x;
  o[1] = y;
  o[2] = z;
  o[3] = w;
  return o;
};
const qinv = (o, a) => {
  o[0] = -a[0];
  o[1] = -a[1];
  o[2] = -a[2];
  o[3] = a[3];
  return o;
};
const turn = (o, q, v) => {
  const x = q[0], y = q[1], z = q[2], w = q[3], a = v[0], b = v[1], c = v[2];
  const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
  return set(o, a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx);
};
const axisQ = (o, x, y, z, a) => {
  const s = Math.sin(a / 2);
  o[0] = x * s;
  o[1] = y * s;
  o[2] = z * s;
  o[3] = Math.cos(a / 2);
  return o;
};
const slerp = (o, a, b, t) => {
  let c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = c < 0 ? -1 : 1;
  c *= s;
  let ka = 1 - t, kb = t;
  if (c < 0.9995) {
    const h = Math.acos(c), i = 1 / Math.sin(h);
      ka = Math.sin((1 - t) * h) * i;
      kb = Math.sin(t * h) * i;
  }
  let x = a[0] * ka + b[0] * kb * s,
    y = a[1] * ka + b[1] * kb * s,
    z = a[2] * ka + b[2] * kb * s,
    w = a[3] * ka + b[3] * kb * s;
  const l = 1 / (Math.sqrt(x * x + y * y + z * z + w * w) || 1);
  o[0] = x * l;
  o[1] = y * l;
  o[2] = z * l;
  o[3] = w * l;
  return o;
};
/** Rotation whose columns are the three given unit vectors. */
const fromAxes = (o, x, y, z) => {
  const t = x[0] + y[1] + z[2];
  let s;
  if (t > 0) {
      s = Math.sqrt(t + 1) * 2;
    o[3] = s / 4;
    o[0] = (y[2] - z[1]) / s;
    o[1] = (z[0] - x[2]) / s;
    o[2] = (x[1] - y[0]) / s;
  }
  else if (x[0] > y[1] && x[0] > z[2]) {
      s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2;
    o[3] = (y[2] - z[1]) / s;
    o[0] = s / 4;
    o[1] = (y[0] + x[1]) / s;
    o[2] = (z[0] + x[2]) / s;
  }
  else if (y[1] > z[2]) {
      s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2;
    o[3] = (z[0] - x[2]) / s;
    o[0] = (y[0] + x[1]) / s;
    o[1] = s / 4;
    o[2] = (z[1] + y[2]) / s;
  }
  else {
      s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2;
    o[3] = (x[1] - y[0]) / s;
    o[0] = (z[0] + x[2]) / s;
    o[1] = (z[1] + y[2]) / s;
    o[2] = s / 4;
  }
  return o;
};
/** Yaw, then lean forward, then lean to the left side. */
export const euler = (o, yaw, lean = 0, side = 0) => {
  const cy = Math.cos(yaw / 2),
    sy = Math.sin(yaw / 2),
    cx = Math.cos(lean / 2),
    sx = Math.sin(lean / 2),
    cz = Math.cos(-side / 2),
    sz = Math.sin(-side / 2);
  const ax = cy * sx, ay = sy * cx, az = -sy * sx, aw = cy * cx;
  o[0] = ax * cz + ay * sz;
  o[1] = ay * cz - ax * sz;
  o[2] = aw * sz + az * cz;
  o[3] = aw * cz - az * sz;
  return o;
};
export const kit = { V, Q, set, copy, dot, len, sub, addS, lerp, cross, unit, square, qmul, qinv, turn, axisQ, slerp, fromAxes, euler, mix, clamp, wrap, reach };

// ---------------------------------------------------------------- the rest pose, as rotations to undo
const joint = (n, s = 1) => V(J[n][0] * s, J[n][1], J[n][2]);
const REST = new Array(NB).fill(null);
{
  for (const n of ["pelvis", "spine", "chest", "neck", "head"]) REST[B[n]] = joint(n);
  for (const [L, s] of [["L", 1], ["R", -1]]) {
    const arm = V(FIGURE.arm[0] * s, FIGURE.arm[1], 0),
      palm = V(FIGURE.palm[0] * s, FIGURE.palm[1], 0),
      S = joint("shoulder", s);
    const at = (a, t, h) => V(W[0] + arm[0] * a + palm[0] * h, W[1] + arm[1] * a + palm[1] * h, W[2] + t + palm[2] * h);
    const E = addS(V(), S, arm, HUMERUS), W = addS(V(), E, arm, FOREARM);
    REST[B["clav" + L]] = joint("clavicle", s);
    REST[B["upper" + L]] = S;
    REST[B["fore" + L]] = REST[B["half" + L]] = REST[B["twist" + L]] = E;
    REST[B["hand" + L]] = W;
    REST[B["index1" + L]] = at(0.086, 0.030, 0);
    REST[B["index2" + L]] = at(0.125, 0.034, 0.006);
    REST[B["finger1" + L]] = at(0.0855, -0.010, 0);
    REST[B["finger2" + L]] = at(0.1265, -0.011, 0.006);
    REST[B["thumb1" + L]] = at(0.024, 0.030, 0.010);
    REST[B["thumb2" + L]] = at(0.056, 0.055, 0.018);
    REST[B["thigh" + L]] = joint("hip", s);
    REST[B["shin" + L]] = joint("knee", s);
    REST[B["foot" + L]] = joint("ankle", s);
    REST[B["toe" + L]] = joint("ball", s);
  }
}
/** The helmet hangs on the head by the eye point the cockpit camera uses. */
export const HELMET_AT = V(0, 1.622, 0.010);
REST[B.helmet] = HELMET_AT;
REST[B.hans] = REST[B.chest];
REST[B.hairA] = REST[B.hairB] = REST[B.head];
export const _test = { REST };
for (const n of ["cloth", "wheel", "headrest", "gloveL", "gloveR"]) REST[B[n]] = V();
const D_SPINE = sub(V(), REST[B.spine], REST[B.pelvis]),
  D_CHEST = sub(V(), REST[B.chest], REST[B.spine]),
  D_NECK = sub(V(), REST[B.neck], REST[B.chest]),
  D_HEAD = sub(V(), REST[B.head], REST[B.neck]);
const D_HELMET = sub(V(), HELMET_AT, REST[B.head]);
const THIGH = len(sub(V(), REST[B.shinL], REST[B.thighL])), SHIN = len(sub(V(), REST[B.footL], REST[B.shinL]));
/** From the middle of the palm's surface to the wrist: back along the fingers and out of the back of the hand. */
export const PALM_BACK = 0.082, PALM_THICK = 0.0205;
/** Height of the ankle over the sole, and where the ball of the foot is ahead of it. */
export const ANKLE = J.ankle[1], BALL = J.ball[2] - J.ankle[2], TOE = 0.196, HEEL = 0.078;

/** x, but never past the limit: exact at first, then ever less. */
const soft = (x, lim) => {
  const k = lim * 0.7, a = Math.abs(x);
  return a <= k ? x : Math.sign(x) * (k + (lim - k) * (1 - Math.exp(-(a - k) / (lim - k))));
};
/** v turned about the unit vector n. */
const spin = (o, v, n, a) => {
  const c = Math.cos(a),
    s = Math.sin(a),
    d = dot(v, n) * (1 - c),
    x = v[0] * c + (n[1] * v[2] - n[2] * v[1]) * s + n[0] * d,
    y = v[1] * c + (n[2] * v[0] - n[0] * v[2]) * s + n[1] * d,
    z = v[2] * c + (n[0] * v[1] - n[1] * v[0]) * s + n[2] * d;
  return set(o, x, y, z);
};
class Limb {
  constructor(s) {
    const L = s > 0 ? "L" : "R";
    this.s = s;
    this.L = L;
    this.arm0 = V(FIGURE.arm[0] * s, FIGURE.arm[1], 0);
    this.palm0 = V(FIGURE.palm[0] * s, FIGURE.palm[1], 0);
    this.thumb0 = V(0, 0, 1);
    this.hand = Math.sign(this.arm0[0] * this.palm0[1] - this.arm0[1] * this.palm0[0]);
    this.back = Q();
    this.handBack = Q();
    this.legBack = Q();
    this.shinBack = Q();
    const x = V(), y = V(), z = V(), q = Q();
    // arm: aim, bend (forward), hinge
    copy(x, this.arm0);
    set(y, 0, 0, 1);
    cross(z, x, y);
    qinv(this.back, fromAxes(q, x, y, z));
    copy(x, this.arm0);
    copy(y, this.palm0);
    cross(z, x, y);
    qinv(this.handBack, fromAxes(q, x, y, z));
    unit(x, sub(x, REST[B["shin" + L]], REST[B["thigh" + L]]));
    square(y, set(y, 0, 0, -1), x, y);
    cross(z, x, y);
    qinv(this.legBack, fromAxes(q, x, y, z));
    unit(x, sub(x, REST[B["foot" + L]], REST[B["shin" + L]]));
    square(y, set(y, 0, 0, -1), x, y);
    cross(z, x, y);
    qinv(this.shinBack, fromAxes(q, x, y, z));
    this.b = Object.fromEntries(["clav", "upper", "fore", "half", "twist", "hand", "index1", "index2", "finger1", "finger2", "thumb1", "thumb2", "thigh", "shin", "foot", "toe"].map((n) => [n, B[n + L]]));
    // what is asked for
    this.palm = V();
    this.fingers = V(0, -1, 0);
    this.normal = V(-s, 0, 0);
    this.pole = V(0, -1, -1);
    this.bendA = new Float64Array(4);
    this.bendL = new Float64Array(4);
    this.curl = 0.25;
    this.index = 0.25;
    this.thumb = 0.3;
    this.shrug = 0;
    this.sole = V();
    this.footQ = Q();
    this.toe = 0;
    this.knee = V(0, 0, 1);
    // what came out
    this.shoulder = V();
    this.elbow = V();
    this.wrist = V();
    this.sideS = this.rollS = 0;
    this.sleeveRoll = null;
    this.swing = 0;
    this.was = Q();
    this.known = false;
    this.wishP = V();
    this.wishQ = Q();
    this.off = V();
    this.offV = V();
    this.hip = V();
    this.kneeAt = V();
    this.ankle = V();
    this.short = 0;
    this.legShort = 0;
  }
}

const X = V(1, 0, 0),
  Y = V(0, 1, 0),
  _xq = Q(),
  _xp = Q(),
  _x1 = V(),
  _x2 = V(),
  _x3 = V(),
  _x4 = V(),
  _x5 = V(),
  _x6 = V(),
  _x7 = V(),
  _hp = V(),
  _push = V(),
  _own = V(),
  _o = new Float64Array(3);
// where the finger tips and the thumb are from the palm, from an open hand to a fist
const TIPS = { e: [0.088, 0.068, 0.042, 0.018, -0.008, -0.026, -0.042], f: [0, 0.026, 0.047, 0.052, 0.045, 0.028, 0.014], b: [0, 0, 0, 0, 0, 0, 0] },
  THUMB = { e: [0.014, 0.010, 0.006, 0.002, -0.004, -0.014, -0.024], f: [0.002, 0.012, 0.022, 0.034, 0.042, 0.050, 0.054], b: [0.068, 0.064, 0.060, 0.055, 0.050, 0.044, 0.038] };
// how wide the trunk is under the overalls, from below upward: to the side, to the front, to the back
const HIPS = { x: [0.165, 0.163, 0.162, 0.165], front: [0.100, 0.110, 0.116, 0.120], back: [0.135, 0.130, 0.115, 0.108] },
  CHEST = { x: [0.166, 0.170, 0.182, 0.180, 0.125], front: [0.120, 0.131, 0.148, 0.125, 0.085], back: [0.110, 0.110, 0.125, 0.125, 0.085] };
const _a = V(),
  _b = V(),
  _c = V(),
  _d = V(),
  _e = V(),
  _f = V(),
  _w1 = V(),
  _w2 = V(),
  _w3 = V(),
  _q = Q(),
  _r = Q(),
  _p = Q(),
  _wq = Q();

/** Joints of one person from a pose. Everything is in world space, metres and radians. */
export class Body {
  constructor() {
    this.pos = Array.from({ length: NB }, () => V());
    this.rot = Array.from({ length: NB }, () => Q());
    this.size = Array.from({ length: NB }, () => V(1, 1, 1));
    this.pelvis = V(0, 1, 0);
    this.pelvisQ = Q();
    this.chestQ = Q();
    this.headQ = Q();
    this.stiff = false;  // hanging in a narrow cockpit every elbow goes exactly where it is told
    this.belted = false; // in the seat an elbow takes the short way round
    this.close = false;  // between the bars of the halo no elbow gives for the sake of a wrist
    this.tight = false;  // on the way through a gap every hand turns exactly as it is told
    this.dt = 0;       // since the last picture; 0: take the pose as asked, without a way there
    this.tuck = 0;     // 1: folded into the cockpit, where nobody sees that a real one is longer
    this.breath = 0;
    this.limbs = [new Limb(1), new Limb(-1)];
    this.left = this.limbs[0];
    this.right = this.limbs[1];
    this.legLength = THIGH + SHIN;
  }

  _bone(i, p, q) {
    copy(this.pos[i], p);
    copy(this.rot[i], q);
  }

  /** Spine, neck, head and shoulders. Call before asking for hands that follow the chest or the head. */
  solveTrunk() {
    const { pos, rot, size } = this, k = 1 - 0.42 * this.tuck, flat = 1 - 0.30 * this.tuck;
    this._bone(B.pelvis, this.pelvis, this.pelvisQ);
    slerp(rot[B.spine], this.pelvisQ, this.chestQ, 0.5);
    turn(_a, this.pelvisQ, D_SPINE);
    addS(pos[B.spine], this.pelvis, _a, k);
    turn(_a, rot[B.spine], D_CHEST);
    addS(pos[B.chest], pos[B.spine], _a, k);
    copy(rot[B.chest], this.chestQ);
    slerp(rot[B.neck], this.chestQ, this.headQ, 0.45);
    turn(_a, this.chestQ, D_NECK);
    addS(pos[B.neck], pos[B.chest], _a, 1);
    turn(_a, rot[B.neck], D_HEAD);
    addS(pos[B.head], pos[B.neck], _a, 1);
    copy(rot[B.head], this.headQ);
    set(size[B.pelvis], 1, 1, flat);
    set(size[B.spine], 1, 1, flat);
    set(size[B.chest], 1 + this.breath * 0.4, 1, 1 + this.breath);
    this._bone(B.hans, pos[B.chest], this.chestQ);
    this._bone(B.hairA, pos[B.head], this.headQ);
    this._bone(B.hairB, pos[B.head], this.headQ);
    for (const l of this.limbs) { // where the shoulder is before the arm pulls at it
      turn(_a, this.chestQ, sub(_b, REST[l.b.upper], REST[B.chest]));
      addS(l.shoulder, pos[B.chest], _a, 1);
    }
  }
  /** Where the helmet sits when it is on. */
  helmetOnHead(p, q) {
    turn(_a, this.headQ, D_HELMET);
    addS(p, this.pos[B.head], _a, 1);
    copy(q, this.headQ);
  }

  /** An elbow or knee keeps its side and swings round to a new one, a long way round on the outside; slowly where the pole says little. `S`: the side as the body sees it, and the speed. */
  _ease(b, aim, S, q, out, pole, top = 45) {
    const h = this.stiff ? 0 : Math.min(this.dt, 0.1);
    if (h > 0 && S[0] * S[0] + S[1] * S[1] + S[2] * S[2] > 0.5) {
      turn(_w1, q, S);
      addS(_w1, _w1, aim, -dot(_w1, aim));
      if (len(_w1) > 0.15) {
        unit(_w1, _w1);
        cross(_w2, aim, _w1);
        let a = Math.atan2(dot(b, _w2), dot(b, _w1));
        if (Math.abs(a) > 1.7) {
          turn(_w3, q, out);
          const m = dot(_w3, _w1) * Math.cos(a / 2) + dot(_w3, _w2) * Math.sin(a / 2);
          if (Math.abs(S[3]) > 0.4 ? S[3] * a < 0 : m < 0 && !this.belted) a -= 6.2832 * Math.sign(a);
        }
        const sure = dot(pole, b) / (len(pole) || 1) * Math.min(1, len(pole) * len(pole) * 2),
          k = clamp((sure - 0.12) / 0.40, 0, 1),
          w = mix(15, top < 45 ? 24 : 38, k * k),
          most = mix(7, top, k * k);
        const f = Math.exp(-w * h),
          u = S[3] - w * a,
          g = clamp((u * h - a) * f + a, -most * h, most * h),
          c = Math.cos(g),
          s = Math.sin(g);
        S[3] = clamp((S[3] - w * u * h) * f, -most, most);
        for (let i = 0; i < 3; i++) b[i] = _w1[i] * c + _w2[i] * s;
      } else S[3] = 0;
    } else S[3] = 0;
    turn(_w1, qinv(_wq, q), b);
    S[0] = _w1[0];
    S[1] = _w1[1];
    S[2] = _w1[2];
  }

  /** No wrist bends sideways or twists like a rope. The palm stays where it is and flat as asked; the fingers come round toward the forearm, and what is left the elbow gives. */
  _wrist(l) {
    const full = HUMERUS + FOREARM, e = _e, f = _f, mem = this.dt > 0 && dot(l.bendA, l.bendA) > 0.5, n = mem ? 1 : 3;
    let sw = l.swing;
    for (let k = 0; k <= n; k++) {
      addS(_x1, l.palm, e, -PALM_BACK);
      addS(_x1, _x1, f, -PALM_THICK);
      sub(_x1, _x1, l.shoulder);
      const d = clamp(len(_x1), 0.12, full * 0.9985);
      unit(_x1, _x1); // toward the wrist
      const along = (HUMERUS * HUMERUS - FOREARM * FOREARM + d * d) / (2 * d),
        out = Math.sqrt(Math.max(0, HUMERUS * HUMERUS - along * along));
      if (mem) {
        turn(_x2, this.chestQ, set(_x3, l.bendA[0], l.bendA[1], l.bendA[2]));
        square(_x2, _x2, _x1, l.pole);
      } else {
        square(_x2, l.pole, _x1, set(_x3, l.s * 0.3, -1, -0.4));
        spin(_x2, _x2, _x1, sw);
      }
      set(_x3, _x1[0] * (d - along) - _x2[0] * out, _x1[1] * (d - along) - _x2[1] * out, _x1[2] * (d - along) - _x2[2] * out);
      unit(_x3, _x3);
      cross(_x4, _x2, _x1);
      unit(_x4, _x4);
      cross(_x5, _x4, _x3); // forearm, hinge of the elbow, where the thumb points at rest
      // sideways: about the palm's normal
      const m = dot(_x3, f);
      addS(_x6, _x3, f, -m);
      const w = len(_x6);
      if (w > 0.05) {
        set(_x6, _x6[0] / w, _x6[1] / w, _x6[2] / w);
        cross(_x7, f, _x6);
        let a = Math.atan2(dot(e, _x7), dot(e, _x6));
        if (Math.abs(a) > 2.4 && l.sideS && Math.sign(a) !== l.sideS) a += 6.2832 * l.sideS;
        l.sideS = Math.sign(a);
        a = soft(a, 0.55 / Math.max(w, 0.35));
        set(e, _x6[0] * Math.cos(a) + _x7[0] * Math.sin(a), _x6[1] * Math.cos(a) + _x7[1] * Math.sin(a), _x6[2] * Math.cos(a) + _x7[2] * Math.sin(a));
      }
      // to and fro: about the thumb
      const fl = Math.asin(clamp(m, -1, 1)), g = soft(fl, 1.5);
      if (Math.abs(fl - g) > 1e-4) {
        cross(_x7, e, f);
        spin(e, e, _x7, g - fl);
        spin(f, f, _x7, g - fl);
      }
      // the twist of the forearm: the thumb, straightened to the forearm, against its place at rest
      cross(_x7, e, f);
      set(_x7, _x7[0] * l.hand, _x7[1] * l.hand, _x7[2] * l.hand);
      cross(_x6, e, _x3);
      const sn = len(_x6), cs = dot(e, _x3);
      if (sn > 1e-4) {
        set(_x6, _x6[0] / sn, _x6[1] / sn, _x6[2] / sn);
        spin(_x7, _x7, _x6, Math.atan2(sn, cs));
      }
      cross(_x6, _x3, _x5);
      let r = Math.atan2(dot(_x7, _x6), dot(_x7, _x5));
      if (Math.abs(r) > 2.4 && l.rollS && Math.sign(r) !== l.rollS) r += 6.2832 * l.rollS;
      l.rollS = Math.sign(r);
      const q = soft(r, this.belted ? 2.6 : 1.65);
      if (Math.abs(q - r) > 1e-4) { if (k === n || mem) {
          spin(e, e, _x3, q - r);
          spin(f, f, _x3, q - r);
        } }
      const want = this.belted || this.close ? 0 : clamp((r - soft(r, 1.25)) * 1.0, -0.9, 0.9);
      sw = mem ? sw : clamp(sw + want, -0.9, 0.9);
      if (mem && k === 0) l.swing += (clamp(l.swing + want, -0.9, 0.9) * (Math.abs(want) > 0.01 ? 1 : 0.985) - l.swing) * (1 - Math.exp(-6 * Math.min(this.dt, 0.1)));
    }
    if (!mem) l.swing = sw;
    // from one side to the other it takes its time
    cross(_x7, e, f);
    fromAxes(_xq, e, f, _x7);
    if (mem && l.known) {
      qmul(_xp, this.chestQ, l.was);
      const c = Math.abs(_xp[0] * _xq[0] + _xp[1] * _xq[1] + _xp[2] * _xq[2] + _xp[3] * _xq[3]),
        a = 2 * Math.acos(Math.min(1, c)),
        most = 15 * Math.min(this.dt, 0.1);
      if (a > most) {
        slerp(_xq, _xp, _xq, most / a);
        turn(e, _xq, X);
        turn(f, _xq, Y);
      }
    }
    qmul(l.was, qinv(_xp, this.chestQ), _xq);
    l.known = true;
  }

  /** Skin does not go through skin: a hand that would end up in a leg or in the trunk is moved out to the surface, and round to the other side in its own time. w: how much of that, 0 to 1. */
  _off(l, w) {
    unit(_e, l.fingers);
    square(_f, l.normal, _e, set(_a, 0, -1, 0.01));
    cross(_b, _e, _f);
    copy(_own, l.palm);
    const c = clamp(l.curl, 0, 1);
    for (let pass = 0; pass < 2 && w > 0; pass++) {
      _o[0] = 0;
      for (let k = 0; k < 5; k++) { // heel, middle and knuckles of the hand, the finger tips, the thumb
        if (k < 3) {
          addS(_hp, l.palm, _e, k * 0.041 - 0.060);
          addS(_hp, _hp, _f, -0.016);
          _o[1] = 0.026 - 0.004 * k;
          _o[2] = 0.042 - 0.004 * k;
        }
        else {
          const t = k === 3 ? TIPS : THUMB, u = c * 6, n = Math.min(Math.floor(u), 5), v = u - n;
          addS(_hp, l.palm, _e, mix(t.e[n], t.e[n + 1], v));
          addS(_hp, _hp, _f, mix(t.f[n], t.f[n + 1], v));
          addS(_hp, _hp, _b, -l.s * mix(t.b[n], t.b[n + 1], v));
          _o[1] = 0.013;
          _o[2] = k === 3 ? 0.032 : 0.012;
        }
        for (let j = 0; j < 2; j++) {
          const o = this.limbs[j], thin = this.size[o.b.thigh][0];
          this._fromBone(o.hip, this.pos[o.b.shin], 0.106 * thin, 0.066 * thin);
          this._fromBone(this.pos[o.b.shin], o.ankle, 0.070 * thin, 0.058 * thin);
        }
        this._fromTrunk(this.pelvis, this.pelvisQ, -0.12, 0.17, HIPS);
        this._fromTrunk(this.pos[B.chest], this.chestQ, -0.03, 0.25, CHEST);
      }
      if (_o[0] < 1e-5) break;
      addS(l.palm, l.palm, _push, w * Math.min(_o[0], 0.13));
    }
    turn(_x1, qinv(_q, this.chestQ), sub(_x1, l.palm, _own));
    const h = this.stiff || !l.known ? 0 : Math.min(this.dt, 0.1), f = Math.exp(-28 * h);
    for (let i = 0; i < 3; i++) {
      const d = h > 0 ? l.off[i] - _x1[i] : 0, v = h > 0 ? l.offV[i] : 0, m = (v + 28 * d) * h;
      l.off[i] = _x1[i] + (d + m) * f;
      l.offV[i] = (v - 28 * m) * f;
    }
    turn(_x1, this.chestQ, l.off);
    addS(l.palm, _own, _x1, 1);
  }
  /** Half the thickness of the hand toward d. */
  _thick(d) {
    const f = _o[1] * dot(d, _f), b = _o[2] * dot(d, _b);
    return Math.sqrt(f * f + b * b) + 0.004;
  }
  _fromBone(a, b, ra, rb) {
    sub(_x1, b, a);
    const n = _x1[0] * _x1[0] + _x1[1] * _x1[1] + _x1[2] * _x1[2];
    sub(_x2, _hp, a);
    const u = clamp(dot(_x2, _x1) / n, 0, 1);
    addS(_x2, _x2, _x1, -u);
    const d = len(_x2);
    if (d > 0.17 || d < 1e-4) return;
    unit(_x2, _x2);
    const deep = ra + (rb - ra) * u + this._thick(_x2) - d;
    if (deep > _o[0]) {
      _o[0] = deep;
      copy(_push, _x2);
    }
  }
  _fromTrunk(p, q, lo, hi, T) {
    sub(_x1, _hp, p);
    turn(_x1, qinv(_q, q), _x1);
    const y = _x1[1];
    if (y < lo - 0.05 || y > hi) return;
    const end = clamp((hi - y) / 0.06, 0, 1) * clamp((y - lo) / 0.05 + 1, 0, 1);
    set(_x2, _x1[0], 0, _x1[2]);
    const d = len(_x2);
    if (d < 1e-4) return;
    const t = clamp((y - lo) / (hi - lo), 0, 1) * (T.x.length - 1),
      i = Math.min(Math.floor(t), T.x.length - 2),
      s = t - i,
      back = _x1[2] < 0 ? T.back : T.front;
    unit(_x2, _x2);
    turn(_x1, q, _x2);
    const th = this._thick(_x1),
      a = mix(T.x[i], T.x[i + 1], s) + th,
      c = mix(back[i], back[i + 1], s) + th,
      r = a * c / Math.sqrt(_x2[0] * _x2[0] * c * c + _x2[2] * _x2[2] * a * a),
      deep = (r - d) * end;
    if (deep > _o[0]) {
      _o[0] = deep;
      copy(_push, _x1);
    }
  }
  solveArm(l, planted = 0) {
    const { pos, rot } = this, s = l.s, q = this.chestQ;
    // hand: fingers and palm as asked, the wrist behind them
    unit(_e, l.fingers);
    square(_f, l.normal, _e, set(_a, 0, -1, 0.01));
    // what the hand holds goes exactly where it was meant to; the hand itself may turn round its palm
    addS(l.wishP, l.palm, _e, -PALM_BACK);
    addS(l.wishP, l.wishP, _f, -PALM_THICK);
    cross(_b, _e, _f);
    fromAxes(_r, _e, _f, _b);
    qmul(l.wishQ, _r, l.handBack);
    if (this.tight) {
      l.swing = 0;
      l.known = true;
      cross(_b, _e, _f);
      fromAxes(_r, _e, _f, _b);
      qmul(l.was, qinv(_xp, this.chestQ), _r);
    } else this._wrist(l);
    addS(l.wrist, l.palm, _e, -PALM_BACK);
    addS(l.wrist, l.wrist, _f, -PALM_THICK);
    // the shoulder blade gives a little toward a far or a high hand
    sub(_a, l.wrist, l.shoulder);
    const far = len(_a), full = HUMERUS + FOREARM;
    turn(_b, qinv(_q, q), _a);
    const give = clamp((far - full * 0.86) / (full * 0.22), 0, 1), up = clamp(_b[1] / 0.35, 0, 1);
    set(_c, clamp(_b[0], -0.25, 0.25) * 0.10 * give, 0.030 * up + 0.022 * l.shrug + 0.02 * give * clamp(_b[1] * 3, -0.5, 1), clamp(_b[2], -0.2, 0.5) * 0.11 * give + 0.012 * up);
    turn(_c, q, _c);
    addS(l.shoulder, l.shoulder, _c, 1);
    // Carry a loaded glove through the last few millimetres with the
    // shoulder blade. Keep both arm bones at their measured lengths.
    if (planted > 0) {
      sub(_c, l.wrist, l.shoulder);
      const distance = len(_c), left = distance - full * 0.9985;
      if (left > 0) addS(l.shoulder, l.shoulder, _c, Math.min(0.012 * planted, left) / distance);
    }
    turn(_c, q, sub(_c, REST[l.b.clav], REST[B.chest]));
    addS(pos[l.b.clav], pos[B.chest], _c, 1);
    sub(_c, l.shoulder, pos[l.b.clav]);
    unit(_c, _c);
    turn(_d, q, sub(_d, REST[l.b.upper], REST[l.b.clav]));
    unit(_d, _d);
    cross(_b, _d, _c);
    const w = 1 + dot(_d, _c);
    _q[0] = _b[0];
    _q[1] = _b[1];
    _q[2] = _b[2];
    _q[3] = w;
    const n = 1 / Math.hypot(_q[0], _q[1], _q[2], _q[3]);
    for (let i = 0; i < 4; i++) _q[i] *= n;
    qmul(rot[l.b.clav], _q, q);
    // two bones
    sub(_a, l.wrist, l.shoulder);
    let d = len(_a);
    l.short = Math.max(0, d - full * 0.9985);
    if (l.short > 0) {
      addS(l.wrist, l.shoulder, _a, (full * 0.9985) / d);
      d = full * 0.9985;
    }
    d = Math.max(d, 0.12);
    unit(_a, _a);
    const along = (HUMERUS * HUMERUS - FOREARM * FOREARM + d * d) / (2 * d),
      out = Math.sqrt(Math.max(0, HUMERUS * HUMERUS - along * along));
    square(_b, l.pole, _a, set(_c, s * 0.3, -1, -0.4));
    if (l.swing) spin(_b, _b, _a, l.swing);
    this._ease(_b, _a, l.bendA, q, set(_c, s, -0.7, 0.2), l.pole);
    addS(l.elbow, l.shoulder, _a, along);
    addS(l.elbow, l.elbow, _b, out);
    // both bones share the hinge of the elbow
    const h = _d;
    cross(h, _b, _a);
    unit(h, h); // bend goes away from the pole: aim x bend
    unit(_a, sub(_a, l.elbow, l.shoulder));
    cross(_c, h, _a);
    fromAxes(_q, _a, _c, h);
    qmul(rot[l.b.upper], _q, l.back);
    copy(pos[l.b.upper], l.shoulder);
    unit(_a, sub(_a, l.wrist, l.elbow));
    cross(_c, h, _a);
    fromAxes(_q, _a, _c, h);
    qmul(rot[l.b.fore], _q, l.back);
    copy(pos[l.b.fore], l.elbow);
    // A free greeting has no handle or palm target to support. Keep
    // the knuckles over the forearm even as the elbow changes direction.
    if (l.greeting) {
      const bend = Math.acos(clamp(dot(_a, _e), -1, 1));
      const limit = .50 - .24 * l.curl;
      if (bend > limit) {
        unit(_x1, cross(_x1, _a, _e));
        spin(_e, _e, _x1, limit - bend);
        spin(_f, _f, _x1, limit - bend);
      }
    }
    cross(_b, _e, _f);
    fromAxes(_r, _e, _f, _b);
    qmul(rot[l.b.hand], _r, l.handBack);
    copy(pos[l.b.hand], l.wrist);
    // the forearm turns with the hand, more toward the wrist
    turn(_b, rot[l.b.hand], l.thumb0);
    square(_b, _b, _a, _c);
    l.roll = Math.atan2(dot(_b, h), dot(_b, _c));
    // A whole turn is invisible at the hand but a 43% turn flips the
    // sleeve. Follow the short arc across ±π, even on a locked grip.
    // Outside that seam, return to the measured roll so turns can't
    // accumulate. Only the cloth bones have a slew limit.
    let roll = l.roll;
    if (this.dt > 0 && l.sleeveRoll !== null) {
      const delta = roll - l.sleeveRoll, step = Math.min(20 * this.dt, 0.4);
      roll = l.sleeveRoll + clamp(Math.abs(roll) > 2.6 ? wrap(delta) : delta, -step, step);
    }
    l.sleeveRoll = roll;
    qmul(rot[l.b.half], axisQ(_q, _a[0], _a[1], _a[2], roll * 0.43), rot[l.b.fore]);
    copy(pos[l.b.half], l.elbow);
    qmul(rot[l.b.twist], axisQ(_q, _a[0], _a[1], _a[2], roll * 0.86), rot[l.b.fore]);
    copy(pos[l.b.twist], l.elbow);
    this._fingers(l);
  }

  _fingers(l) {
    const { pos, rot } = this, H = rot[l.b.hand], f = l.arm0, n = l.palm0;
    const joint2 = (b1, b2, a1, a2, axis) => {
      const r1 = REST[b1], r2 = REST[b2];
      turn(_a, H, sub(_a, r1, REST[l.b.hand]));
      addS(pos[b1], pos[l.b.hand], _a, 1);
      axisQ(_q, axis[0], axis[1], axis[2], a1);
      qmul(rot[b1], H, _q);
      turn(_a, rot[b1], sub(_a, r2, r1));
      addS(pos[b2], pos[b1], _a, 1);
      axisQ(_q, axis[0], axis[1], axis[2], a2);
      qmul(rot[b2], rot[b1], _q);
    };
    cross(_b, f, n); // turning about this closes the hand
    joint2(l.b.index1, l.b.index2, l.index * 1.38, l.index * 1.72, _b);
    joint2(l.b.finger1, l.b.finger2, l.curl * 1.42, l.curl * 1.80, _b);
    set(_c, _b[0] * 0.55 - f[0] * 0.75 * l.s * -1, _b[1] * 0.55 - f[1] * 0.75 * l.s * -1, _b[2] * 0.55);
    unit(_c, _c);
    joint2(l.b.thumb1, l.b.thumb2, l.thumb * 0.62, l.thumb * 0.95, _c);
  }

  solveLeg(l) {
    const { pos, rot, size } = this, k = 1 - 0.24 * this.tuck, th = THIGH * k, sh = SHIN * k, thin = 1 - 0.40 * this.tuck;
    turn(_a, this.pelvisQ, sub(_a, REST[l.b.thigh], REST[B.pelvis]));
    addS(l.hip, this.pelvis, _a, 1);
    set(_a, 0, ANKLE, 0);
    turn(_a, l.footQ, _a);
    addS(l.ankle, l.sole, _a, 1);
    sub(_a, l.ankle, l.hip);
    let d = len(_a);
    const full = (th + sh) * 0.9975;
    l.legShort = Math.max(0, d - full);
    if (l.legShort > 0) {
      addS(l.ankle, l.hip, _a, full / d);
      d = full;
    }
    d = Math.max(d, 0.10);
    unit(_a, _a);
    const along = (th * th - sh * sh + d * d) / (2 * d), out = Math.sqrt(Math.max(0, th * th - along * along));
    turn(_c, this.pelvisQ, set(_c, 0, 0.2, 1));
    square(_b, l.knee, _a, _c);
    this._ease(_b, _a, l.bendL, this.pelvisQ, set(_c, l.s * 0.5, 0.2, 1), l.knee, 20);
    addS(l.kneeAt, l.hip, _a, along);
    addS(l.kneeAt, l.kneeAt, _b, out);
    const h = _d;
    cross(h, _b, _a);
    unit(h, h);
    unit(_a, sub(_a, l.kneeAt, l.hip));
    cross(_c, h, _a);
    fromAxes(_q, _a, _c, h);
    qmul(rot[l.b.thigh], _q, l.legBack);
    copy(pos[l.b.thigh], l.hip);
    unit(_a, sub(_a, l.ankle, l.kneeAt));
    cross(_c, h, _a);
    fromAxes(_q, _a, _c, h);
    qmul(rot[l.b.shin], _q, l.shinBack);
    copy(pos[l.b.shin], l.kneeAt);
    copy(rot[l.b.foot], l.footQ);
    copy(pos[l.b.foot], l.ankle);
    turn(_a, l.footQ, sub(_a, REST[l.b.toe], REST[l.b.foot]));
    addS(pos[l.b.toe], l.ankle, _a, 1);
    axisQ(_q, 1, 0, 0, -l.toe);
    qmul(rot[l.b.toe], l.footQ, _q);
    set(size[l.b.thigh], thin, k, thin);
    set(size[l.b.shin], mix(1, 0.72, this.tuck), k, mix(1, 0.72, this.tuck));
    set(size[l.b.foot], mix(1, 0.8, this.tuck), mix(1, 0.8, this.tuck), mix(1, 0.8, this.tuck));
    copy(size[l.b.toe], size[l.b.foot]);
  }
}

// ---------------------------------------------------------------- places to put a hand or a foot in
/** What a target is fixed to. HANG_L/R: under the shoulder, swinging as one walks. */
export const AT = Object.freeze({ WORLD: 0, CAR: 1, SELF: 2, PELVIS: 3, CHEST: 4, HEAD: 5, HAND_L: 6, HAND_R: 7, HANG_L: 8, HANG_R: 9, WHEEL: 10, REST: 11, HELMET: 12, CLOTH: 13, OTHER: 14, KNEE_L: 15, KNEE_R: 16, GLOVE_L: 17, GLOVE_R: 18 });
const NF = 19;
class Frame {
  constructor() {
    this.p = V();
    this.q = Q();
  }
  out(o, a) {
    turn(o, this.q, a);
    return addS(o, o, this.p, 1);
  }
  into(o, a) {
    sub(_a, a, this.p);
    return turn(o, qinv(_q, this.q), _a);
  }
}
export class Ramp { // a number on its way
  constructor(v = 0) {
    this.a = this.b = this.v = v;
    this.t = this.d = 1;
    this.s = this.s0 = 0; // speed now, and when this way began
  }
  to(b, d = 0.4) {
    this.a = this.v;
    this.s0 = this.t < this.d ? clamp(this.s, -4, 4) : 0;
    this.b = b;
    this.t = 0;
    this.d = d;
    if (d <= 0) {
      this.v = this.a = b;
      this.t = this.d = 1;
    }
  }
  step(dt) {
    if (this.t < this.d) {
      this.t += dt;
      const was = this.v, u = this.t / this.d;
      this.v = mix(this.a, this.b, reach(u)) + this.s0 * this.d * carry(u);
      if (dt > 0) this.s = (this.v - was) / dt;
    }
    return this.v;
  }
}
class Errand { // one hand, foot or the hips on the way to a target
  constructor() {
    this.f = 0;
    this.p0 = V();
    this.q0 = Q();
    this.p1 = V();
    this.q1 = Q();
    this.arc = V();
    this.t = 1;
    this.d = 1e-3;
    this.bow = 0;
    this.wp = V();
    this.wq = Q();
    this.auto = true;
    this.pole0 = V(0, -1, -0.5);
    this.pole1 = V(0, -1, -0.5);
    this.pole = V(0, -1, -0.5);
    this.c = new Float64Array(4);
    this.c0 = new Float64Array(4);
    this.c1 = new Float64Array(4);
    this.was = V(); this.vel = V(); this.v0 = V(); // where it was, how fast it goes and how fast it went when this way began, as the target sees it
    this.dt = 0; this.seen = false;
  }
  get done() { return this.t >= this.d; }
  go(frames, f, p, q, d, arc, pole, c, late = 0) { // late: up first, across later
    const F = frames[f];
    if (this.t < this.d && this.seen) { // still on the way somewhere else: it goes on from there, without a stop
      turn(_c, frames[this.f].q, this.vel);
      turn(this.v0, qinv(_r, F.q), _c);
      const l = len(this.v0);
      if (l > 2.5) for (let i = 0; i < 3; i++) this.v0[i] *= 2.5 / l;
    } else set(this.v0, 0, 0, 0);
    this.seen = false;
    F.into(this.p0, this.wp);
    qmul(this.q0, qinv(_r, F.q), this.wq);
    copy(this.pole0, this.pole);
    copy(this.c0, this.c);
    this.f = f;
    copy(this.p1, p);
    copy(this.q1, q);
    this.t = 0;
    this.d = Math.max(d, 1e-3);
    this.late = late;
    this.bow = 0;
    if (arc) copy(this.arc, arc); else set(this.arc, 0, 0, 0);
    if (pole) copy(this.pole1, pole);
    if (c) copy(this.c1, c);
    this.auto = false;
  }
  step(dt) { this.dt = dt; if (this.t < this.d) this.t += dt; }
  solve(frames) {
    const F = frames[this.f],
      u = this.t / this.d,
      L = this.late,
      k = L > 0 ? reach(Math.max(0, (u - L) / (1 - L))) : reach(early(u)),
      h = hump(L > 0 ? Math.pow(Math.min(u, 1), 1 - L * 0.7) : u);
    lerp(_c, this.p0, this.p1, k);
    addS(_c, _c, this.arc, h);
    addS(_c, _c, this.v0, this.d * carry(u));
    if (u < 1 && this.dt > 1e-4) { if (this.seen) for (let i = 0; i < 3; i++) this.vel[i] = (_c[i] - this.was[i]) / this.dt; copy(this.was, _c); this.seen = true; }
    F.out(this.wp, _c);
    slerp(_p, this.q0, this.q1, k);
    if (this.bow && h > 0) {
      axisQ(_r, 1, 0, 0, this.bow * h);
      qmul(_p, _p, _r);
    }
    qmul(this.wq, F.q, _p);
    lerp(this.pole, this.pole0, this.pole1, k);
    for (let i = 0; i < 4; i++) this.c[i] = mix(this.c0[i], this.c1[i], k);
  }
}
class Spring { // follow-through: something heavy on something that gives
  constructor(w, z) {
    this.x = 0;
    this.v = 0;
    this.w = w;
    this.z = z;
  }
  step(dt) {
    const n = dt > 0.02 ? 2 : 1, h = Math.min(dt, 0.05) / n;
    for (let i = 0; i < n; i++) {
      this.v += (-this.w * this.w * this.x - 2 * this.z * this.w * this.v) * h;
      this.x += this.v * h;
    }
    if (Math.abs(this.x) + Math.abs(this.v) < 1e-6) this.x = this.v = 0;
    return this.x;
  }
}
class Prop { constructor() {
    this.on = false;
    this.f = 0;
    this.p = V();
    this.q = Q();
    this.wp = V();
    this.wq = Q();
    this.fall = false;
    this.v = V();
    this.spin = 0;
    this.hang = false; // a glove: held by the finger tips, the rest hangs down
    this.held = 0;     // how long
    this.to = V();     // where the hand holds it in the end
  } }

/** Hand shapes: other fingers, index finger, thumb (0 straight, 1 closed), shoulder raised. */
export const GRIP = Object.freeze({ open: [0.06, 0.04, 0.05, 0], soft: [0.30, 0.22, 0.30, 0], hold: [0.62, 0.58, 0.55, 0], fist: [0.97, 0.97, 0.85, 0], flat: [0.0, 0.0, 0.15, 0], brace: [0, 0, -0.26, 0], thumb: [1, 1, -0.55, 0], one: [0.95, 0.02, 0.8, 0], bar: [0.60, 0.60, 0.45, 0], tips: [0.42, 0.40, 0.5, 0], press: [0.60, 0.60, 0.10, 0] });
const STAND = 0.982, HIP_W = 0.098, TOE_OUT = 0.13;
const HANG = [V(0.050, -0.592, 0.045), V(-0.050, -0.592, 0.045)];
const PROPS = ["wheel", "headrest", "helmet", "cloth", "gloveL", "gloveR"], PROP_AT = [AT.WHEEL, AT.REST, AT.HELMET, AT.CLOTH, AT.GLOVE_L, AT.GLOVE_R], GLOVES = ["gloveL", "gloveR"];
const _h1 = V(), _h2 = V(), _h3 = V(), _hq = Q(), FWD = V(0, 0, 1);
/** Hand rotation from the way the fingers and the palm face. */
export const handQ = (o, fingers, palm) => {
  unit(_h1, fingers);
  square(_h2, palm, _h1, set(_h3, 0.1, -1, 0.1));
  cross(_h3, _h1, _h2);
  return fromAxes(o, _h1, _h2, _h3);
};

export class Mover {
  constructor() {
    this.body = new Body();
    this.frames = Array.from({ length: NF }, () => new Frame());
    this.hands = [new Errand(), new Errand()];
    this.skin = [1, 1];
    this.feet = [new Errand(), new Errand()];
    this.hips = new Errand();
    this.lean = new Ramp();
    this.side = new Ramp();
    this.twist = new Ramp();
    this.tuck = new Ramp();
    this.anchor = new Ramp();
    this.air = new Ramp(0.3);
    this.alert = new Ramp(1);
    this.crouch = new Ramp();
    this.hood = new Ramp(1);
    this.belts = new Ramp(1);
    this.eyes = new Ramp(1);
    this.tilt = new Ramp();
    this.ramps = [this.lean, this.side, this.twist, this.tuck, this.anchor, this.air, this.alert, this.crouch, this.hood, this.belts, this.eyes, this.tilt];
    this.neckAt = V();
    this.neckOff = V();
    this.sLean = new Spring(9, 0.42);
    this.sSide = new Spring(9, 0.42);
    this.sNod = new Spring(13, 0.38);
    this.sTurn = new Spring(13, 0.38);
    this.sDrop = new Spring(11, 0.6);
    this.sRoll = new Spring(13, 0.38);
    this.live = new Float32Array(20); // what a filmed man does while he does nothing
    this.hipWas = V(); this.hipSpeed = V(); this.hipPush = V();
    this.springs = [this.sLean, this.sSide, this.sNod, this.sTurn, this.sDrop, this.sRoll];
    this.props = Object.fromEntries(PROPS.map((n) => [n, new Prop()]));
    this.gait = [0, 1].map(() => ({ x: 0, z: 0, y: 0, yaw: 0, fx: 0, fz: 0, fy: 0, fyaw: 0, fp: 0, tx: 0, tz: 0, tyaw: 0, u: 1, d: 0.4, pitch: 0, since: 9 }));
    this.look = { on: false, f: 0, p: V(), yaw: 0, pitch: 0, vy: 0, vp: 0, fast: 7, limit: 1.25 };
    this.osc = { kind: 0, t: 0, d: 0, n: 0, a: 0 };
    this.ground = () => 0;
    this.floor = (x, y, z) => this.ground(x, z);
    this.reset();
  }
  reset(seed = 1) {
    this.seed = seed;
    this.time = (seed % 97) * 1.37;
    this.breathT = (seed % 13) / 13;
    this.x = this.y = this.z = this.yaw = this.yawV = this.vx = this.vz = this.speed = 0;
    this.weight = this.weightT = this.weightTo = 0;
    this.nextShift = 3;
    this.swing = this.stride = this.armSwing = this.armSwingV = this.bobPhase = this.swayV = this.fly = 0;
    this.hipY = NaN;
    this.steps = 0;
    this.stepPause = 0;
    this.limp = 0;
    this.pump = 0;
    this.auto = 0;
    this.hipsAuto = true;
    this.blink = 0;
    this.blinkT = 1;
    this.nextBlink = 1;
    this.gazeX = this.gazeY = 0;
    const L = this.look;
    L.on = false;
    L.yaw = L.pitch = L.vy = L.vp = 0;
    L.fast = 6;
    L.limit = 1.25;
    this.osc.t = this.osc.d = 0;
    for (const r of this.ramps) r.to(0, 0);
    this.air.to(0.3, 0);
    this.alert.to(1, 0);
    this.hood.to(1, 0);
    this.belts.to(1, 0);
    this.eyes.to(1, 0);
    for (const s of this.springs) {
      s.x = 0;
      s.v = 0;
    }
    for (const n of PROPS) {
      this.props[n].on = false;
      this.props[n].fall = this.props[n].hang = false;
    }
    this.bare = [0, 0];
    this.flight = null;
    this.landed = false;
    const h = this.props.helmet;
    h.on = true;
    h.f = AT.HEAD;
    set(h.p, 0, 0, 0);
    h.q.set([0, 0, 0, 1]);
    this.body.stiff = this.body.tight = this.body.close = false;
    this.body.right.greeting = false;
    for (const l of this.body.limbs) {
      l.sleeveRoll = null;
      l.sideS = l.rollS = l.swing = 0;
      l.bendA.fill(0);
      l.bendL.fill(0);
    }
    set(this.neckOff, 0, 0, 0);
    for (const F of this.frames) {
      set(F.p, 0, 0, 0);
      F.q.set([0, 0, 0, 1]);
    }
  }
  /** Stand here, at rest, at once. */
  place(x, z, yaw) {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.y = this.ground(x, z);
    this.vx = this.vz = this.speed = 0;
    this.hipsAuto = true;
    this.hips.t = this.hips.d;
    this.hipY = NaN;
    for (let i = 0; i < 2; i++) {
      const g = this.gait[i], s = i ? -1 : 1;
      g.u = 1;
      g.pitch = 0;
      g.x = x + Math.cos(yaw) * HIP_W * s;
      g.z = z - Math.sin(yaw) * HIP_W * s;
      g.y = this.ground(g.x, g.z);
      g.yaw = yaw + s * TOE_OUT;
      this.feet[i].auto = true;
      this.feet[i].t = this.feet[i].d;
    }
    this.update(1e-4);
    this.rest(0, 0);
    this.rest(1, 0);
    this.update(2e-3);
  }

  // ---- orders
  hand(i, f, p, fingers, palm, d = 0.5, o = {}) {
    handQ(_hq, fingers, palm);
    const s = i ? -1 : 1;
    this.hands[i].go(this.frames, f, p, _hq, d, o.arc, o.pole ?? set(_h1, s * 0.45, -0.8, -0.45), GRIP[o.grip ?? "soft"]);
  }
  grip(i, name, d = 0.2) {
    const h = this.hands[i], g = GRIP[name];
    if (h.t < h.d) {
      copy(h.c1, g);
      return;
    }
    copy(h.c0, h.c);
    copy(h.c1, g);
    copy(h.p0, h.p1);
    copy(h.q0, h.q1);
    copy(h.pole0, h.pole1);
    set(h.arc, 0, 0, 0);
    h.late = 0;
    h.t = 0;
    h.d = d;
  }
  /** Let the arm hang. */
  rest(i, d = 0.6, o = {}) {
    const s = i ? -1 : 1, l = this.body.limbs[i];
    if (!o.arc && l.wrist[1] > l.shoulder[1] + 0.04 && this.anchor.v < 0.5) {
      o = { ...o, arc: [s * 0.08, 0, 0.25] };
      d = Math.max(d, 0.8);
    } // from above it comes down in front of him, not through the shoulder
    this.hand(i, i ? AT.HANG_R : AT.HANG_L, HANG[i], [0.02 * s, -1, 0.10], [-s, 0, -0.25], d, { grip: "soft", pole: [s * 0.35, -0.2, -1], ...o });
  }
  foot(i, f, p, yaw, d = 0.5, o = {}) {
    euler(_hq, yaw, o.pitch ?? 0, o.roll ?? 0);
    this.feet[i].go(this.frames, f, p, _hq, d, o.arc, o.knee ?? set(_h1, (i ? -1 : 1) * 0.15, 0.2, 1), null, o.late);
    this.feet[i].bow = o.bow ?? 0;
  }
  pelvis(f, p, yaw, lean, side, d = 0.6, o = {}) {
    euler(_hq, yaw, lean, side);
    this.hips.go(this.frames, f, p, _hq, d, o.arc, null, null);
    this.hipsAuto = false;
  }
  bend(lean, side = 0, twist = 0, d = 0.6) {
    this.lean.to(lean, d);
    this.side.to(side, d);
    this.twist.to(twist, d);
  }
  /** Feet on the ground again under their own control; comes up from whatever pose it was. */
  onFeet(d = 0.7) {
    this.body.stiff = this.body.tight = this.body.close = false;
    this.body.right.greeting = false;
    for (let i = 0; i < 2; i++) {
      const e = this.feet[i], g = this.gait[i];
      if (e.auto) continue;
      turn(_a, e.wq, FWD);
      g.yaw = Math.atan2(_a[0], _a[2]);
      const p = g.pitch = clamp(-Math.asin(clamp(_a[1], -1, 1)), 0, 1.2), f = BALL * (1 - Math.cos(p));
      g.x = e.wp[0] - Math.sin(g.yaw) * f;
      g.z = e.wp[2] - Math.cos(g.yaw) * f;
      g.y = this.ground(g.x, g.z);
      g.u = 1;
      g.since = 9;
      e.auto = true;
    }
    turn(_a, this.hips.wq, FWD);
    this.yaw = Math.atan2(_a[0], _a[2]);
    this.x = (this.gait[0].x + this.gait[1].x) / 2;
    this.z = (this.gait[0].z + this.gait[1].z) / 2;
    this.y = this.ground(this.x, this.z);
    this.vx = this.vz = this.speed = 0;
    this.weight = this.weightTo = 0;
    copy(this.hips.p0, this.hips.wp);
    copy(this.hips.q0, this.hips.wq);
    this.hips.t = 0;
    this.hips.d = d;
    this.hipsAuto = true;
  }
  lookAt(f, x, y, z, fast = 6, limit = 1.25) {
    const l = this.look;
    l.on = true;
    l.f = f;
    set(l.p, x, y, z);
    l.fast = fast;
    l.limit = limit;
  }
  lookFree(fast = 5) {
    this.look.on = false;
    this.look.fast = fast;
  }
  shake(n = 2, a = 0.30, d = 1.0) {
    const o = this.osc;
    o.kind = 1;
    o.t = 0;
    o.d = d;
    o.n = n;
    o.a = a;
  }
  nod(n = 2, a = 0.16, d = 0.8) {
    const o = this.osc;
    o.kind = 2;
    o.t = 0;
    o.d = d;
    o.n = n;
    o.a = a;
  }
  /** Fix a thing to something else without moving it: into the hand that holds it, or down where it is. */
  attach(name, f) {
    const o = this.props[name], F = this.frames[f];
    F.into(o.p, o.wp);
    qmul(o.q, qinv(_r, F.q), o.wq);
    o.f = f;
    o.on = true;
    o.fall = false;
  }
  show(name, f, p, q) {
    const o = this.props[name];
    o.f = f;
    copy(o.p, p);
    copy(o.q, q);
    o.on = true;
    this._prop(PROPS.indexOf(name));
  }
  /** The other hand draws the glove off hand i by the finger tips and keeps it. */
  pullGlove(i) {
    const o = this.props[GLOVES[i]], b = this.body, h = i ? B.handR : B.handL;
    turn(o.wp, b.rot[h], GLOVE_TIP[i]);
    addS(o.wp, o.wp, b.pos[h], 1);
    qmul(o.wq, b.rot[h], GLOVE_Q[i]);
    this.takeGlove(i, 1 - i);
    o.held = 0;
    this.bare[i] = 1;
  }
  /** Hand j holds the glove of hand i from now on. */
  takeGlove(i, j) {
    const o = this.props[GLOVES[i]];
    o.f = j ? AT.HAND_R : AT.HAND_L;
    this.frames[o.f].into(o.p, o.wp);
    copy(o.to, this.inHand(j, 0.092 + 0.012 * i, 0.012 + 0.010 * i));
    o.on = o.hang = true;
    o.fall = false;
  }
  /** Is there a glove in this hand? */
  holdsGlove(j) {
    const L = this.props.gloveL, R = this.props.gloveR, f = j ? AT.HAND_R : AT.HAND_L;
    return (L.on && L.f === f) || (R.on && R.f === f);
  }
  /** Bring what hand i holds to a place: the hand goes where it has to be for that. */
  carry(name, i, f, p, q, d, o = {}) {
    const P = this.props[name], l = this.body.limbs[i];
    qmul(_hq, q, qinv(_r, P.q));
    turn(_h1, _hq, P.p);
    set(_h2, p[0] - _h1[0], p[1] - _h1[1], p[2] - _h1[2]); // the hand and its wrist
    qmul(_hq, _hq, qinv(_r, l.handBack));
    turn(_h1, _hq, set(_h3, PALM_BACK, PALM_THICK, 0));
    addS(_h2, _h2, _h1, 1);
    const s = i ? -1 : 1;
    this.hands[i].go(this.frames, f, _h2, _hq, d, o.arc, o.pole ?? (this.tuck.v > 0.5 ? set(_h1, s * 0.12, -1, -0.1) : set(_h1, s * 0.7, -0.7, -0.3)), GRIP[o.grip ?? "hold"]);
  }
  /** Let go of a thing with some speed. */
  toss(name, v, spin = 0) {
    const o = this.props[name];
    o.f = AT.WORLD;
    copy(o.p, o.wp);
    copy(o.q, o.wq);
    copy(o.v, v);
    o.spin = spin;
    o.fall = true;
  }
  /** A place in the closed hand, as seen from the wrist. */
  inHand(i, along, off) {
    const l = this.body.limbs[i];
    set(_h1, along, off, 0);
    return turn(V(), qinv(_r, qinv(_hq, l.handBack)), _h1) && turn(V(), l.handBack, _h1);
  }
  /** Off the feet: the hips fly to a place `h` above the ground at (x, z). Returns the time in the air. */
  leap(x, gy, z, yaw, h, up = 1.0) {
    const p = this.hips.wp, D = p[1] + 0 - gy - h, T = (up + Math.sqrt(Math.max(0.01, up * up + 2 * 9.81 * D))) / 9.81;
    this.flight = { t: 0, T, x: p[0], y: p[1], z: p[2], vx: (x - p[0]) / T, vz: (z - p[2]) / T, up, q: copy(Q(), this.hips.wq), to: euler(Q(), yaw, 0.12) };
    this.landed = false;
    this.hipsAuto = false;
    return T;
  }
  _fall(o, dt) {
    o.v[1] -= 9.81 * dt;
    addS(o.p, o.p, o.v, dt);
    const y = this.floor(o.p[0], o.p[1], o.p[2]) + 0.045;
    if (o.spin) {
      unit(_a, set(_a, -o.v[2], 0.3, o.v[0]));
      qmul(o.q, axisQ(_q, _a[0], _a[1], _a[2], o.spin * dt), o.q);
    }
    if (o.p[1] < y) {
      o.p[1] = y;
      o.v[1] = o.v[1] < -0.8 ? -0.22 * o.v[1] : 0;
      o.v[0] *= 0.55;
      o.v[2] *= 0.55;
      o.spin *= 0.4;
    }
    if (o.p[1] < y + 0.02) { // tips over onto its flat side
      o.lain = (o.lain || 0) + dt;
      const wheel = o === this.props.wheel;
      turn(_a, o.q, set(_a, 0, wheel ? 0 : 1, wheel ? 1 : 0));
      const up = _a[1] < 0 ? -1 : 1, tip = Math.acos(Math.min(1, Math.abs(_a[1])));
      if (tip > 0.02) {
        const l = Math.hypot(_a[0], _a[2]) || 1;
        qmul(o.q, axisQ(_q, -_a[2] / l * up, 0, _a[0] / l * up, Math.min(tip, dt * (2 + 9 * (1 - tip / 1.6)))), o.q);
      } else if (Math.hypot(o.v[0], o.v[1], o.v[2]) < 0.25) { o.p[1] = y; o.fall = false; o.lain = 0; } // asked after the ground has stopped it: with the speed of this one picture's fall it never came to rest at 30 pictures a second
      if (o.lain > 4) { o.fall = false; o.lain = 0; } // rocking on an edge: enough
    }
  }
  get standing() { return this.hipsAuto && this.hips.done; }
  get stepping() { return this.gait[0].u < 1 || this.gait[1].u < 1; }
  /** Move the standing person: wanted velocity and heading. */
  walk(dt, vx, vz, yaw, turnRate = 4) {
    // legs can only push so hard
    let a = 1 - Math.exp(-dt * 5);
    const d = Math.hypot(vx - this.vx, vz - this.vz) * a,
      most = (Math.max(this.speed, Math.hypot(vx, vz)) > 2.3 ? 5 : 2.8) * dt;
    if (d > most) a *= most / d;
    this.vx += (vx - this.vx) * a;
    this.vz += (vz - this.vz) * a;
    if (Math.hypot(this.vx, this.vz) < 0.02) this.vx = this.vz = 0;
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    const dy = wrap(yaw - this.yaw);
    let twist = 0;
    for (let i = 0; i < 2; i++) {
      const g = this.gait[i];
      if (g.u >= 1) twist = Math.max(twist, wrap(yaw - this.yaw) > 0 ? wrap(this.yaw - g.yaw) : wrap(g.yaw - this.yaw));
    }
    turnRate = Math.min(turnRate, 1.85 + 3 * this.speed) * clamp((1.25 - twist) / 0.5, 0.12, 1);
    const by = clamp(dy * Math.min(1, dt * 6), -turnRate * dt, turnRate * dt);
    this.yaw = wrap(this.yaw + by);
    this.yawV += (by / Math.max(dt, 1e-4) - this.yawV) * Math.min(1, dt * 12);
    this.speed = Math.hypot(this.vx, this.vz);
  }

  // ---- one frame
  /** Steps come about by themselves: a foot stays where it stands until the hips have left it behind. */
  _gait(dt) {
    const s = this.speed,
      go = s > 0.12,
      run = clamp((s - 2.1) / 0.6, 0, 1),
      hx = Math.sin(this.yaw),
      hz = Math.cos(this.yaw),
      L = mix(0.36 + 0.27 * s, 1.0 + 0.06 * s, run);
    const T = go ? clamp(L / s, 0.26, 0.72) : 0.46,
      ahead = go ? mix(0.49, 0.22, run) * L : 0,
      behind = go ? mix(0.46 * L, 0.42, run) : 0.055,
      dur = clamp(T * mix(0.80, 1.25, run), 0.26, 0.5);
    const ux = s > 0.05 ? this.vx / s : hx, uz = s > 0.05 ? this.vz / s : hz, brisk = clamp(s, 0, 1);
    let best = -1, most = 0;
    this.stepPause -= dt;
    if (!go) this.set0 = true;
    const lim = go && this.set0 ? 0.05 : behind;
    for (let i = 0; i < 2; i++) {
      const g = this.gait[i],
        sd = i ? -1 : 1,
        w = mix(HIP_W, 0.055, clamp(s * 0.8, 0, 1)) * sd,
        ix = this.x + hz * w,
        iz = this.z - hx * w;
      g.since += dt;
      if (g.u < 1) {
        const left = (1 - g.u) * g.d;
        if (g.u < 0.8) {
          const soft = g.u > 0 ? 1 - Math.exp(-dt * 14) : 1;
          g.tx += (ix + this.vx * left + ux * ahead - g.tx) * soft;
          g.tz += (iz + this.vz * left + uz * ahead - g.tz) * soft;
          g.tyaw = this.yaw + clamp(this.yawV * (left + (go ? 0 : 0.22)), -0.75, 0.75) + sd * TOE_OUT * (s > 0.5 ? 0.5 : 1);
        }
        const o = this.gait[1 - i],
          late = go && o.u >= 1 ? 1 + clamp((-((o.x - this.x) * ux + (o.z - this.z) * uz) / behind - 0.85) * 2.2, 0, 1) : 1;
        g.u = Math.min(1, g.u + dt * late / (go ? Math.min(g.d, dur * 1.3) : g.d));
        const rawU = g.u;
        // Asymmetric swing progression: brisk toe-off lift, steady mid-swing glide, controlled heel-strike deceleration.
        const k = rawU < 0.35 ? (rawU / 0.35) ** 2 * 0.24 : rawU > 0.72 ? 1 - ((1 - rawU) / 0.28) ** 2 * 0.22 : mix(0.24, 0.78, (rawU - 0.35) / 0.37);
        const sideArc = sd * 0.014 * Math.sin(Math.PI * rawU) ** 2 * brisk;
        const y1 = this.ground(g.tx, g.tz);
        g.x = mix(g.fx, g.tx, k) + hz * sideArc;
        g.z = mix(g.fz, g.tz, k) - hx * sideArc;
        g.y = mix(g.fy, y1, k) + ((go ? 0.062 + 0.038 * s : 0.056) + 0.105 * run) * Math.sin(Math.PI * Math.pow(rawU, 0.80)) * (1 - Math.pow(1 - Math.min(1, rawU / 0.28), 2));
        g.yaw = g.fyaw + wrap(g.tyaw - g.fyaw) * k;
        const land = -0.28 * brisk * (1 - run * 0.75);
        const pushPeak = mix(0.42 * brisk, 0.56 * brisk, run);
        g.pitch = rawU < 0.24 ? mix(g.fp, pushPeak, Math.sin((rawU / 0.24) * Math.PI * 0.5)) : mix(pushPeak, land, Math.pow((rawU - 0.24) / 0.76, 1.15));
        if (g.u >= 1) {
          g.y = y1;
          g.since = 0;
          this.steps++;
        }
      } else {
        const dx = g.x - ix,
          dz = g.z - iz,
          back = -(dx * ux + dz * uz),
          wide = (Math.abs(this.yawV) > 0.3 ? Math.max(0, wrap(this.yaw + sd * TOE_OUT - g.yaw) * Math.sign(this.yawV) * 1.4) : Math.abs(wrap(g.yaw - this.yaw - sd * TOE_OUT))) / 0.36;
        const off = Math.max(go ? back / lim : Math.hypot(dx, dz) / behind, go ? wide * 0.6 : wide);
        // Smooth heel-strike roll onto the flat sole, then progressive heel lift for push-off as the hips pass forward.
        const flatSettle = go && g.since < 0.14 ? g.pitch * (1 - g.since / 0.14) * 0.65 : 0;
        const up = go ? 0.68 * brisk * Math.pow(clamp((back - 0.08) / 0.36, 0, 1), 1.35) : 0;
        const wantPitch = g.pitch < 0 && g.since < 0.14 ? flatSettle : up;
        g.pitch += (wantPitch - g.pitch) * Math.min(1, dt * (wantPitch < g.pitch ? 18 : go ? 24 : 7));
        const other = this.gait[1 - i];
        if (off > 1 && off > most && (run > 0.5 ? other.u > 0.35 : other.u >= 1 && other.since > 0.10 * T)) {
          most = off;
          best = i;
        }
      }
    }
    if (best >= 0 && this.hipsAuto && this.feet[best].auto && (go || this.stepPause <= 0)) {
      const g = this.gait[best];
      g.u = 0;
      g.d = go ? dur * (this.set0 ? 0.66 : mix(1, 0.68, clamp(Math.abs(this.yawV) / 1.2, 0, 1))) * (this.limp && best === this.limp - 1 ? 1.25 : this.limp ? 0.75 : 1) : mix(0.42, 0.30, clamp(Math.abs(this.yawV) / 1.5, 0, 1));
      g.fx = g.tx = g.x;
      g.fz = g.tz = g.z;
      g.fy = g.y;
      g.fyaw = g.tyaw = g.yaw;
      g.fp = g.pitch;
      if (go) this.set0 = false; else this.stepPause = Math.abs(this.yawV) > 0.5 ? 0 : 0.16;
    }
  }
  /** The sole of a planted foot when its heel is raised by `pitch`. */
  sole(i, pitch, o) {
    const g = this.gait[i], p = g.pitch;
    g.pitch = pitch;
    this._sole(g, o, _q);
    g.pitch = p;
    return o;
  }
  /** Where the sole under the ankle is, when the foot stands on ball or heel. */
  _sole(g, o, q) {
    const p = g.pitch, r = p > 0 ? BALL : -HEEL + 0.02, f = r - r * Math.cos(p);
    euler(q, g.yaw, p);
    set(o, g.x + Math.sin(g.yaw) * f, g.y + r * Math.sin(p), g.z + Math.cos(g.yaw) * f);
  }
  _prop(i) {
    const o = this.props[PROPS[i]], F = this.frames[PROP_AT[i]];
    if (o.hang) this._hang(o); else if (o.f === AT.HEAD) this.body.helmetOnHead(o.wp, o.wq); else {
      this.frames[o.f].out(o.wp, o.p);
      qmul(o.wq, this.frames[o.f].q, o.q);
    }
    copy(F.p, o.wp);
    copy(F.q, o.wq);
  }
  /** A glove slides off with the hand that draws it, then it falls limp and hangs from the finger tips. */
  _hang(o) {
    const dt = this.body.dt, k = 1 - Math.exp(-dt * 7), j = o.f === AT.HAND_R ? 1 : 0, l = this.body.limbs[j];
    o.held += dt;
    if (o.held > 0.16) for (let n = 0; n < 3; n++) o.p[n] += (o.to[n] - o.p[n]) * k;
    this.frames[o.f].out(o.wp, o.p);
    if (o.held < 0.22) return;
    set(_h1, 0, 1, 0);
    square(_h2, l.normal, _h1, set(_h3, 1, 0, 0));
    cross(_h3, _h1, _h2);
    slerp(o.wq, o.wq, fromAxes(_hq, _h1, _h2, _h3), k);
  }
  /** The hips lead: back and head stay behind when they set off, and swing on when they stop. */
  _follow(dt, p) {
    const W = this.hipWas, S = this.hipSpeed;
    if (!(dt > 1e-4) || (p[0] - W[0]) ** 2 + (p[1] - W[1]) ** 2 + (p[2] - W[2]) ** 2 > 0.09 || this.anchor.v > 0.05 || this.flight) { copy(W, p); set(S, 0, 0, 0); return; }
    const k = 1 - Math.exp(-18 * dt);
    for (let i = 0; i < 3; i++) { const v = (p[i] - W[i]) / dt, was = S[i]; S[i] += (v - was) * k; this.hipPush[i] = clamp((S[i] - was) / dt, -9, 9); W[i] = p[i]; }
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw), A = this.hipPush, ahead = A[0] * s + A[2] * c, left = A[0] * c - A[2] * s;
    this.sLean.v -= 1.15 * ahead * dt; this.sSide.v += 1.0 * left * dt;
    this.sNod.v += (0.9 * A[1] - 1.3 * ahead) * dt; this.sRoll.v += 0.9 * left * dt;
  }
  update(dt) {
    const b = this.body, F = this.frames, L = this.look;
    b.dt = dt;
    b.belted = this.anchor.v > 0.5;
    this.time += dt;
    const t = this.time;
    for (let i = 0; i < this.ramps.length; i++) this.ramps[i].step(dt);
    this.hands[0].step(dt);
    this.hands[1].step(dt);
    this.feet[0].step(dt);
    this.feet[1].step(dt);
    this.hips.step(dt);
    this.y += (this.ground(this.x, this.z) - this.y) * Math.min(1, dt * 8);
    set(F[AT.SELF].p, this.x, this.y, this.z);
    euler(F[AT.SELF].q, this.yaw);
    this._gait(dt);
    const air = this.air.v;
    this.breathT += dt * (0.22 + 0.62 * air);
    const br = Math.sin(this.breathT * 6.283) * 0.5 + 0.5;
    b.breath = br * (0.018 + 0.045 * air);
    b.tuck = this.tuck.v;
    const sl = this.sLean.step(dt),
      ss = this.sSide.step(dt),
      sd = this.sDrop.step(dt),
      H = this.hips,
      s = this.speed,
      brisk = clamp(s, 0, 1);
    if (this.hipsAuto) {
      const run = clamp((s - 2.1) / 0.6, 0, 1), still = clamp(1 - s * 3, 0, 1), g0 = this.gait[0], g1 = this.gait[1];
      if (still > 0.9 && !this.stepping) {
        this.weightT += dt;
        if (this.weightT > this.nextShift) {
          this.weightT = 0;
          this.nextShift = 3.5 + 4 * Math.abs(Math.sin(t * 12.9898 + this.seed));
          this.weightTo = this.weightTo > 0 ? -1 : 1;
        }
      } else this.weightTo *= 1 - Math.min(1, dt * 4);
      this.weight += (this.weightTo - this.weight) * Math.min(1, dt * 1.6);
      const st = g0.u < 1 ? -1 : g1.u < 1 ? 1 : 0, lame = this.limp ? (g0.u < 1) === (this.limp === 1) ? 0.6 : 1.5 : 1;
      this.swayV += (st * 0.026 * lame * brisk - this.swayV) * Math.min(1, dt * 8);
      const sway = 0.040 * this.weight * still + this.swayV + 0.006 * Math.sin(t * 0.9 + this.seed),
        hx = Math.sin(this.yaw),
        hz = Math.cos(this.yaw);
      // Double-frequency vertical CoM vaulting: rises smoothly at mid-stance, cushions on heel-strike loading response.
      const swingU = g0.u < 1 ? g0.u : g1.u < 1 ? g1.u : -1;
      const targetBob = swingU >= 0 ? Math.sin(Math.PI * swingU) * 0.018 - Math.exp(-Math.pow((swingU - 0.08) / 0.09, 2)) * 0.012 : 0;
      this.bobPhase += (targetBob * brisk - this.bobPhase) * Math.min(1, dt * 11);
      let h = STAND + 0.014 - 0.008 * brisk + this.bobPhase * (1 - 0.5 * run) - 0.07 * run - this.crouch.v;
      this.fly += ((g0.u < 1 && g1.u < 1 ? 1 : 0) - this.fly) * Math.min(1, dt * 14);
      h += 0.055 * this.fly * run;
      const px = this.x + hz * sway, pz = this.z - hx * sway, R = (THIGH + SHIN) * (0.988 - 0.022 * run);
      let top = this.y + h; // no higher than the standing legs allow
      for (let i = 0; i < 2; i++) {
        const g = this.gait[i];
        if (g.u > 0.2 && g.u < 0.5) continue;
        this._sole(g, _d, _q);
        const d2 = Math.max(0, Math.hypot(_d[0] - px, _d[2] - pz) - 0.06 + 0.04 * run),
          lim = _d[1] + ANKLE + Math.sqrt(Math.max(0.05, R * R - d2 * d2)) + 0.058;
        if (lim < top) top = lim;
      }
      for (let i = 0; i < 2; i++) {
        const g = this.gait[i];
        if (g.u >= 1 || g.u < 0.5) continue;
        const left = (1 - g.u) * g.d,
          d2 = Math.max(0, Math.hypot(g.tx - px - this.vx * left, g.tz - pz - this.vz * left) - 0.06 + 0.04 * run),
          k = reach(clamp((g.u - 0.5) / 0.48, 0, 1)),
          low = this.ground(g.tx, g.tz) + ANKLE + Math.sqrt(Math.max(0.05, R * R - d2 * d2)) + 0.058;
        top = Math.min(top, mix(this.y + h, low, k));
      } // the hips already sink toward the next step
      this.hipY = !(Math.abs(this.hipY - top) < 0.6) || !H.done ? top : this.hipY + (top - this.hipY) * Math.min(1, dt * (top < this.hipY ? 60 : 12));
      set(H.wp, px, this.hipY, pz);
      const step = (g0.u < 1 ? Math.sin(Math.PI * g0.u) : 0) - (g1.u < 1 ? Math.sin(Math.PI * g1.u) : 0);
      this.stride += (step - this.stride) * Math.min(1, dt * 10);
      const walkRoll = 0.058 * brisk * (1 - 0.45 * run) * (this.swayV / 0.026);
      euler(H.wq, this.yaw - 0.115 * this.stride * brisk, 0.055 * clamp(s, 0, 2) + 0.14 * run + this.crouch.v * 0.9, 0.05 * this.weight * still + walkRoll);
      if (!H.done) {
        const k = reach(H.t / H.d);
        lerp(H.wp, H.p0, H.wp, k);
        slerp(H.wq, H.q0, H.wq, k);
      }
      if (Math.abs(this.stride) < 1e-6) this.stride = 0;
      if (Math.abs(this.weight) < 1e-6) this.weight = 0;
      if (Math.abs(this.swayV) < 1e-7) this.swayV = 0;
      if (Math.abs(this.fly) < 1e-6) this.fly = 0;
      if (Math.abs(this.swing) < 1e-6) this.swing = 0;
      const swingTarget = -this.stride * clamp(s * 0.50, 0, 0.85);
      this.swing += (swingTarget - this.swing) * Math.min(1, dt * 9.5);
      // Smooth damped pendulum lag for natural arm follow-through.
      const hStep = Math.min(dt, 0.04);
      this.armSwingV += (110 * (swingTarget - this.armSwing) - 16 * this.armSwingV) * hStep;
      this.armSwing = clamp(this.armSwing + this.armSwingV * hStep, -1.0, 1.0);
      if (Math.abs(this.armSwing) + Math.abs(this.armSwingV) < 1e-5) this.armSwing = this.armSwingV = 0;
    } else {
      if (this.flight) {
        const f = this.flight;
        f.t = Math.min(f.T, f.t + dt);
        set(H.wp, f.x + f.vx * f.t, f.y + f.up * f.t - 4.905 * f.t * f.t, f.z + f.vz * f.t);
        slerp(H.wq, f.q, f.to, reach(f.t / f.T));
        if (f.t >= f.T) {
          this.flight = null;
          this.landed = true;
          copy(H.p0, H.wp);
          copy(H.p1, H.wp);
          copy(H.q0, H.wq);
          copy(H.q1, H.wq);
          set(H.arc, 0, 0, 0);
          H.f = AT.WORLD;
          H.t = H.d;
        }
      } else H.solve(F);
      this.swing *= 1 - Math.min(1, dt * 4);
      this.stride *= 1 - Math.min(1, dt * 4);
      this.hipY = H.wp[1];
    }
    this._follow(dt, H.wp);
    copy(b.pelvis, H.wp);
    b.pelvis[1] += sd;
    copy(b.pelvisQ, H.wq);
    this.auto += ((this.hipsAuto ? 1 : 0) - this.auto) * Math.min(1, dt * 5);
    if (this.auto < 1e-5) this.auto = 0;
    const auto = this.auto;
    const Z = this.live, hangs = b.pos[B.neck][1] < b.pelvis[1], seated = this.anchor.v > 0.5;
    Z.fill(0);
    if (!hangs && !this.flight) sway(Z, this.lean.v > 0.45 ? "lean" : "wait", t, (this.seed * 0.618) % 1, this.alert.v * (seated ? 0.35 : 0.8) * (1 - 0.8 * brisk), 0);
    const walkCounterRoll = auto * 0.048 * brisk * (1 - 0.45 * clamp((s - 2.1) / 0.6, 0, 1)) * (this.swayV / 0.026);
    const walkSagittal = auto * 0.014 * brisk * Math.abs(this.stride);
    euler(_q, this.twist.v + auto * (0.21 * this.stride * brisk + 0.18 * clamp(L.yaw, -1, 1)) + Z[CH.SY], this.lean.v + sl + Z[CH.SB] + 0.012 * Math.sin(t * 0.7) - 0.034 * br * air + walkSagittal, this.side.v + ss + Z[CH.SR] - auto * 0.05 * this.weight - walkCounterRoll);
    qmul(b.chestQ, b.pelvisQ, _q);
    // the head turns toward what it looks at, within what a neck allows, and starts and stops softly
    let wy = 0.10 * Math.sin(t * 0.43 + this.seed * 2) * this.alert.v, wp = 0.02 + 0.03 * Math.sin(t * 0.31 + this.seed);
    if (L.on) {
      F[L.f].out(_c, L.p);
      sub(_c, _c, b.pos[B.head]);
      _c[1] -= 0.06;
      qinv(_q, b.chestQ);
      turn(_c, _q, _c);
      wy = Math.atan2(_c[0], _c[2]);
      if (Math.abs(wy) > 2.6 && L.yaw * wy < 0) wy = -wy;
      wy = clamp(wy, -L.limit, L.limit);
      wp = clamp(-Math.atan2(_c[1], Math.hypot(_c[0], _c[2])), -0.85, 0.80);
    } else if (this.hipsAuto) wp -= (this.lean.v + 0.05 * s) * 0.6;
    {
      // no head is ever locked onto a thing: it drifts about it, and the eyes make up for that (hanging in the belts there is no room for it)
      const e = hangs ? 0 : this.alert.v, n = this.seed * 1.7;
      wy += e * (0.044 * Math.sin(t * 1.07 + n) + 0.024 * Math.sin(t * 2.21 + n * 2.3)); wp += e * (0.028 * Math.sin(t * 0.87 + n * 1.9) + 0.016 * Math.sin(t * 2.31 + n));
      const k = L.fast * 1.7, h = Math.min(dt, 0.03);
      L.vy += ((wy - L.yaw) * k * k - 2 * k * L.vy) * h;
      L.yaw += L.vy * h;
      L.vp += ((wp - L.pitch) * k * k - 2 * k * L.vp) * h;
      L.pitch += L.vp * h;
    }
    let oy = this.sTurn.step(dt), op = this.sNod.step(dt);
    const O = this.osc;
    if (O.t < O.d) {
      O.t += dt;
      const u = clamp(O.t / O.d, 0, 1), w = O.a * Math.sin(u * O.n * 6.283) * Math.pow(Math.sin(Math.PI * u), 0.6);
      if (O.kind === 1) oy += w; else op += w;
    }
    const headStabR = this.hipsAuto && s > 0.15 ? 0.028 * brisk * (this.swayV / 0.026) : 0;
    const headStabP = this.hipsAuto && s > 0.15 ? -0.012 * brisk * Math.abs(this.stride) : 0;
    euler(_q, L.yaw + oy + 0.5 * Z[CH.HY], L.pitch + op + 0.5 * Z[CH.HP] + headStabP, this.tilt.v + this.sRoll.step(dt) + 0.02 * Math.sin(t * 0.53) - headStabR);
    qmul(b.headQ, b.chestQ, _q);
    b.solveTrunk();
    if (this.anchor.v > 0) {
      addS(_c, this.neckAt, this.neckOff, 1);
      F[AT.CAR].out(_d, _c);
      sub(_c, _d, b.pos[B.neck]);
      addS(b.pelvis, b.pelvis, _c, this.anchor.v);
      b.solveTrunk();
    } // held by the belts: the neck keeps its place, the hips follow
    copy(F[AT.PELVIS].p, b.pelvis);
    copy(F[AT.PELVIS].q, b.pelvisQ);
    copy(F[AT.CHEST].p, b.pos[B.chest]);
    copy(F[AT.CHEST].q, b.chestQ);
    copy(F[AT.HEAD].p, b.pos[B.head]);
    copy(F[AT.HEAD].q, b.headQ);
    this.nextBlink -= dt;
    if (this.nextBlink < 0) {
      this.nextBlink = 1.8 + 3 * Math.abs(Math.sin(t * 7.7));
      this.blinkT = 0;
    }
    this.blinkT += dt;
    this.blink = Math.max(1 - this.eyes.v, 1 - Math.abs(this.blinkT - 0.08) / 0.08, 0);
    this.gazeX = clamp((wy - L.yaw) * 1.4, -0.5, 0.5);
    this.gazeY = clamp((wp - L.pitch) * -1.2, -0.35, 0.35);
    for (let i = 0; i < PROPS.length; i++) {
      const o = this.props[PROPS[i]];
      if (o.on && o.fall) this._fall(o, dt);
      if (o.on && o.f !== AT.HAND_L && o.f !== AT.HAND_R) this._prop(i);
    }
    this.pump += (clamp((this.speed - 2.0) / 0.8, 0, 1) - this.pump) * Math.min(1, dt * 6);
    if (this.pump < 1e-4) this.pump = 0; // running: the elbows bend
    for (let i = 0; i < 2; i++) {
      const h = F[i ? AT.HANG_R : AT.HANG_L], sgn = i ? 1 : -1;
      copy(h.p, b.limbs[i].shoulder);
      turn(_a, b.chestQ, FWD);
      // Natural pendulum arm swing with subtle asymmetry and progressive elbow bend on the forward swing.
      const baseSwing = this.armSwing || this.swing;
      const go = sgn * baseSwing * (1 + sgn * 0.18 * Math.sin(this.seed * 2.3));
      const ahead = Math.max(0, -go) * (1 - this.pump);
      const back = Math.max(0, go) * (1 - this.pump);
      euler(h.q, Math.atan2(_a[0], _a[2]) - sgn * 0.08 * ahead, go * (0.98 - 0.44 * this.pump) - 0.07 * brisk - 0.66 * this.pump - 0.30 * ahead + 0.05 * back, 0);
      h.p[1] += 0.19 * this.pump + 0.135 * ahead - 0.015 * back;
      addS(h.p, h.p, _a, -0.10 * this.pump + 0.028 * ahead);
    }
    for (let i = 0; i < 2; i++) {
      const l = b.limbs[i], e = this.feet[i], g = this.gait[i];
      if (e.auto) {
        this._sole(g, l.sole, l.footQ);
        copy(e.wp, l.sole);
        copy(e.wq, l.footQ);
        l.toe = Math.max(0, g.pitch) * (g.u < 1 ? 0.4 : 1);
        set(e.pole, 0, 0.1, 1);
        turn(_a, l.footQ, FWD);
        set(l.knee, _a[0], 0.15, _a[2]);
      }
      else {
        e.solve(F);
        copy(l.sole, e.wp);
        copy(l.footQ, e.wq);
        l.toe = 0;
        turn(l.knee, b.pelvisQ, e.pole);
      }
      b.solveLeg(l);
      const k = F[i ? AT.KNEE_R : AT.KNEE_L];
      copy(k.p, b.pos[l.b.shin]);
      copy(k.q, b.pelvisQ);
    }
    const first = this.hands[0].f >= AT.WHEEL || this.hands[0].f === AT.HAND_R ? 1 : 0;
    this._arm(first);
    this._arm(1 - first); // after the legs: a hand keeps out of them. A hand on something the other hand holds comes second
  }
  _arm(i) {
    const e = this.hands[i], l = this.body.limbs[i], F = this.frames, me = i ? AT.HAND_R : AT.HAND_L;
    e.solve(F);
    copy(l.palm, e.wp);
    turn(l.fingers, e.wq, set(_b, 1, 0, 0));
    turn(l.normal, e.wq, set(_b, 0, 1, 0));
    turn(l.pole, this.body.chestQ, e.pole);
    if (this.pump > 0 && e.f === (i ? AT.HANG_R : AT.HANG_L)) {
      l.pole[1] -= 1.6 * this.pump;
      turn(_a, this.body.chestQ, FWD);
      addS(l.fingers, l.fingers, _a, 1.5 * this.pump);
      l.fingers[1] += 0.9 * this.pump;
      unit(l.fingers, l.fingers);
    }
    l.curl = e.c[0];
    l.index = e.c[1];
    l.thumb = e.c[2];
    l.shrug = e.c[3] + 2.5 * this.body.breath * this.air.v;
    const to = e.f === AT.WORLD || e.f === AT.CAR || (e.f >= AT.WHEEL && e.f <= AT.OTHER) ? 0 : 1;
    this.skin[i] += clamp(to - this.skin[i], -4 * this.body.dt, 4 * this.body.dt);
    if (this.skin[i] > 0 || len(l.off) > 1e-4) this.body._off(l, reach(this.skin[i]));
    this.body.solveArm(l, e.f === AT.CAR ? 1 - this.skin[i] : 0);
    copy(F[me].p, l.wishP);
    copy(F[me].q, l.wishQ);
    for (let k = 0; k < PROPS.length; k++) {
      const o = this.props[PROPS[k]];
      if (o.on && o.f === me) this._prop(k);
    }
  }
}

// ---------------------------------------------------------------- drawing
const PART_HELMET = 5, SUIT_DARK = 0x151820, ROWS = 16;
const bytes = (s) => {
  const b = atob(s), o = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i);
  return o;
};

/** Corners, weights and triangles as they come out of the generator. Works without three.js. */
export function readFigure() {
  const n = FIGURE.vertices, m = FIGURE.triangles, raw = bytes(FIGURE_DATA).buffer;
  let at = 0;
  const cut = (T, k) => {
    const a = new T(raw.slice(at, at + k * T.BYTES_PER_ELEMENT));
    at += k * T.BYTES_PER_ELEMENT;
    return a;
  };
  const p16 = cut(Uint16Array, n * 3),
    uv16 = cut(Uint16Array, n * 2),
    index = cut(Uint16Array, m * 3),
    n8 = cut(Int8Array, n * 3),
    b = cut(Uint8Array, n * 3),
    w = cut(Uint8Array, n * 2),
    ao = cut(Uint8Array, n),
    part = cut(Uint8Array, n);
  const position = new Float32Array(n * 3),
    normal = new Float32Array(n * 3),
    uv = new Float32Array(n * 2),
    skinIndex = new Uint8Array(n * 4),
    skinWeight = new Float32Array(n * 4),
    look = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      position[i * 3 + k] = FIGURE.lo[k] + (FIGURE.hi[k] - FIGURE.lo[k]) * p16[i * 3 + k] / 65535;
      normal[i * 3 + k] = n8[i * 3 + k] / 127;
      skinIndex[i * 4 + k] = b[i * 3 + k];
    }
    uv[i * 2] = uv16[i * 2] / 65535;
    uv[i * 2 + 1] = uv16[i * 2 + 1] / 65535;
    const a = w[i * 2] / 255, c = w[i * 2 + 1] / 255;
    skinWeight[i * 4] = a;
    skinWeight[i * 4 + 1] = c;
    skinWeight[i * 4 + 2] = Math.max(0, 1 - a - c);
    look[i * 2] = part[i];
    look[i * 2 + 1] = ao[i] / 255;
  }
  return { position, normal, uv, index, skinIndex, skinWeight, look };
}

/** The sleeve and the hand in the rest pose: along the arm, out of the palm, and square to both. */
const ARM = [0, 1].map((i) => V(FIGURE.arm[0] * (i ? -1 : 1), FIGURE.arm[1], 0)),
  PALM = [0, 1].map((i) => V(FIGURE.palm[0] * (i ? -1 : 1), FIGURE.palm[1], FIGURE.palm[2])),
  EDGE = [0, 1].map((i) => cross(V(), ARM[i], PALM[i]));
const GLOVE_LONG = 0.186, GLOVE_TIP = ARM.map((a) => V(a[0] * GLOVE_LONG, a[1] * GLOVE_LONG, a[2] * GLOVE_LONG)), GLOVE_Q = ARM.map((a, i) => fromAxes(Q(), a, PALM[i], EDGE[i]));
const PART_GLOVE = 1, PART_LIMP = 10;
/** The figure with its gloves a second time, coarser: they hang from a hand once they are off. The finger tips are their origin. */
export function withGloves(f, cell = 0.0095) {
  const n = f.look.length / 2, out = { p: [], nrm: [], uv: [], bone: [], look: [], index: [] }, seen = new Map(), at = new Int32Array(n).fill(-1), W = [REST[B.handL], REST[B.handR]];
  for (let v = 0; v < n; v++) {
    if (f.look[v * 2] !== PART_GLOVE) continue;
    const i = f.position[v * 3] > 0 ? 0 : 1, d = V(f.position[v * 3] - W[i][0], f.position[v * 3 + 1] - W[i][1], f.position[v * 3 + 2] - W[i][2]), nn = V(f.normal[v * 3], f.normal[v * 3 + 1], f.normal[v * 3 + 2]);
    const a = dot(d, ARM[i]), h = dot(d, PALM[i]), e = dot(d, EDGE[i]), key = `${i} ${Math.round(a / cell)} ${Math.round(e / cell)} ${h > 0.004 ? 1 : 0}`;
    if (seen.has(key)) { at[v] = seen.get(key); continue; }
    at[v] = n + out.bone.length;
    seen.set(key, at[v]);
    out.p.push(a - GLOVE_LONG, h, e);
    out.nrm.push(dot(nn, ARM[i]), dot(nn, PALM[i]), dot(nn, EDGE[i]));
    out.uv.push(f.uv[v * 2], f.uv[v * 2 + 1]);
    out.bone.push(i ? B.gloveR : B.gloveL);
    out.look.push(PART_LIMP, 0.85);
  }
  for (let t = 0; t < f.index.length; t += 3) {
    const a = at[f.index[t]], b = at[f.index[t + 1]], c = at[f.index[t + 2]];
    if (a >= 0 && a !== b && b !== c && a !== c) out.index.push(a, b, c);
  }
  const join = (x, y) => {
    const o = new x.constructor(x.length + y.length);
    o.set(x);
    o.set(y, x.length);
    return o;
  };
  return { position: join(f.position, out.p), normal: join(f.normal, out.nrm), uv: join(f.uv, out.uv), index: join(f.index, out.index), skinIndex: join(f.skinIndex, out.bone.flatMap((b) => [b, 0, 0, 0])), skinWeight: join(f.skinWeight, out.bone.flatMap(() => [1, 0, 0, 0])), look: join(f.look, out.look) };
}

/** The overalls: red = team colour, green = piping, blue = seams. Places are given in body measures. */
function drawSuit(doc) {
  const N = 1024, c = doc.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  g.fillStyle = "#000";
  g.fillRect(0, 0, N, N);
  g.globalCompositeOperation = "lighter";
  const R = "#f00", G = "#0f0", S = "#00f", v = (y) => N * 0.55 * (1.56 - y) / 0.76;
  const line = (col, w, ...p) => {
    g.beginPath();
    p.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])));
    g.strokeStyle = col;
    g.lineWidth = w;
    g.lineJoin = "round";
    g.stroke();
  };
  const area = (col, ...p) => {
    g.beginPath();
    p.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])));
    g.closePath();
    g.fillStyle = col;
    g.fill();
  };
  const band = (col, u, a, b) => area(col, [u(-0.1), a], [u(1.1), a], [u(1.1), b], [u(-0.1), b]),
    ring = (col, w, u, a) => line(col, w, [u(-0.1), a], [u(1.1), a]);
  for (const k of [0, 1]) { // front, back
    const x = (a) => N * (0.25 + 0.5 * k + 0.245 * a), yoke = [];
    for (let i = -10; i <= 10; i++) yoke.push([x(i / 10), v(1.392 - 0.052 * Math.cos((i / 10) * Math.PI) * (k ? -0.6 : 1) - 0.05 * Math.abs(i / 10))]);
    area(R, ...yoke, [x(1), v(1.086)], [x(-1), v(1.086)]);
    area(R, [x(-1), v(1.040)], [x(1), v(1.040)], [x(1), v(0.80)], [x(-1), v(0.80)]);
    line(G, 9, ...yoke);
    for (const s of [-1, 1]) {
      line(G, 5, [x(s * 0.62), v(1.36)], [x(s * 0.70), v(1.2)], [x(s * 0.66), v(1.09)]);
      line(S, 5, ...(k ? [[x(s * 0.18), v(0.98)], [x(s * 0.55), v(0.97)]] : [[x(s * 0.34), v(1.02)], [x(s * 0.60), v(0.94)]]));
    }
    line(S, 4, [x(-1), v(1.086)], [x(1), v(1.086)]);
    line(S, 4, [x(-1), v(1.040)], [x(1), v(1.040)]);
    if (!k) line(S, 6, [x(0), v(1.50)], [x(0), v(0.94)]); else {
      line(S, 5, [x(-0.8), v(1.16)], [x(0.8), v(1.16)]);
      line(S, 5, [x(-0.8), v(1.135)], [x(0.8), v(1.135)]);
    }
  }
  for (const k of [0, 1]) { // sleeves: the outside is in the middle
    const u = (a) => N * (0.25 * k + 0.25 * (0.07 + 0.86 * a)), w = (s) => N * (0.56 + 0.43 * (s + 0.08) / 0.68);
    line(G, 9, [u(0.5), w(0.02)], [u(0.5), w(0.52)]);
    band(R, u, w(0.145), w(0.235));
    ring(G, 6, u, w(0.245));
    ring(S, 5, u, w(0.565));
    line(S, 4, [u(0.02), w(0)], [u(0.02), w(0.56)]);
    ring(S, 4, u, w(0.075));
  }
  {
    const u = (a) => N * (0.50 + 0.25 * (0.07 + 0.86 * a)), w = (y) => N * (0.56 + 0.43 * (0.90 - y) / 0.80); // legs, both alike
    band(R, u, w(0.90), w(0.24));
    g.globalCompositeOperation = "source-over";
    const panel = [[u(0.40), w(0.235)], [u(0.365), w(0.755)], [u(0.38), w(0.785)], [u(0.50), w(0.822)], [u(0.62), w(0.785)], [u(0.635), w(0.755)], [u(0.60), w(0.235)]]; // it ends below the seam to the hips: there the charts meet along the edges of the faces
    area("#000", ...panel);
    g.globalCompositeOperation = "lighter";
    line(G, 7, ...panel);
    line(S, 4, [u(0), w(0.9)], [u(0), w(0.12)]);
    ring(S, 6, u, w(0.13));
  }
  {
    const u = (a) => N * (0.75 + 0.125 * a), w = (a) => N * (0.56 + 0.22 * a);
    area(R, [u(0.10), w(0.32)], [u(0.95), w(0.32)], [u(0.95), w(0.50)], [u(0.10), w(0.54)]);
    line(G, 7, [u(0), w(0.20)], [u(1), w(0.20)]);
    line(S, 3, [u(1.1), w(0.45)], [u(1.9), w(0.45)]);
  }
  {
    const w = (y) => N * (0.79 + 0.12 * (0.21 - y) / 0.21), a = N * 0.75;
    line(G, 4, [a, w(0.028)], [N, w(0.028)]);
    for (let i = 0; i < 5; i++) line(S, 3, [N * (0.858 + i * 0.012), w(0.12 - i * 0.012)], [N * (0.876 + i * 0.012), w(0.13 - i * 0.012)]);
  }
  return c;
}
/** One line of lettering for every team: partner for the chest, team for the back. */
function drawNames(doc, teams) {
  const c = doc.createElement("canvas");
  c.width = 1024;
  c.height = ROWS * 64;
  const g = c.getContext("2d");
  g.fillStyle = "#000";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const put = (s, x, y) => {
      s = String(s || "").toUpperCase();
    let px = 50;
    do {
      g.font = `800 italic ${px}px "Arial Narrow", "Segoe UI", Arial, sans-serif`;
      px -= 2;
    } while (g.measureText(s).width > 480 && px > 14);
    g.fillText(s, x, y);
  };
  teams.slice(0, ROWS).forEach((t, i) => {
    put(t.titleSponsor, 256, i * 64 + 34);
    put(t.short ?? t.name, 768, i * 64 + 34);
  });
  return c;
}

const VERT_HEAD = "uniform vec2 uPortrait;\nattribute vec2 aLook;\nuniform mat4 uHelmInv;\nuniform vec2 uHood;\nvarying vec3 vRest;\nvarying vec3 vRestN;\nvarying vec2 vFigUv;\nvarying vec2 vLook;\n";
// The balaclava is the skin of the head, painted and drawn smooth. Its lower edge is higher in front: there he pulls.
const VERT_NORMAL = `#include <beginnormal_vertex>
  float figEdge = position.y - 0.35 * position.z - uHood.y, figCloth = abs(aLook.x - 3.0) < 0.5 && uHood.x > 0.5 && figEdge > 0.0 ? 1.0 : 0.0;
  float figEye = (1.0 - smoothstep(0.045, 0.066, abs(position.x))) * (1.0 - smoothstep(0.020, 0.036, abs(position.y - 1.680))) * step(0.03, position.z);
  if (figCloth > 0.5) objectNormal = normalize(mix(objectNormal, normalize(vec3(position.x, (position.y - 1.650) * 0.7, position.z + 0.004)), 0.72 * (1.0 - figEye)));
  ${PORTRAIT_NORMAL}`;
const VERT = `#include <begin_vertex>
  vLook = aLook; vFigUv = uv; vRest = position; vRestN = objectNormal;
  if (abs(aLook.x - 5.0) < 0.5) { vRest = (uHelmInv * vec4(position, 1.0)).xyz; vRestN = normalize(mat3(uHelmInv) * objectNormal); }
  if (figCloth > 0.5) {
    float rim = (figEdge - 0.010) / 0.010; transformed += objectNormal * (0.0030 * (1.0 - figEye) + 0.009 * smoothstep(1.46, 1.50, uHood.y) * exp(-rim * rim)); transformed.x = clamp(transformed.x, -0.0815, 0.0815); // pressed ears, a roll at the edge while it goes up
  }
  if (abs(aLook.x - 4.0) < 0.5) {
    transformed += objectNormal * (0.0024 * sin(position.x * 210.0 + position.y * 60.0) * sin(position.z * 150.0 - position.y * 80.0) - 0.0026); // hours under a helmet: flat and in strands
    if (uHood.x > 0.5) { float k = smoothstep(-0.005, 0.015, figEdge); vec3 mid = vec3(0.0, 1.665, -0.005); transformed = mix(transformed, mid + (transformed - mid) * 0.80, k); transformed.z = max(transformed.z, mix(-1.0, -0.07, k)); }
  }
  ${PORTRAIT_VERTEX}
  if (abs(aLook.x - ${PART_LIMP}.0) < 0.5) vRest = vec3(0.0, 1.0, 0.0);`;
const FRAG_HEAD = `uniform vec2 uPortrait; uniform sampler2D uPortraitMap;
uniform sampler2D uSuitMask; uniform sampler2D uNames; uniform sampler2D uHMap; uniform sampler2D uHNrm; uniform sampler2D uHOrm;
uniform vec3 uDark; uniform vec3 uPri; uniform vec3 uAcc; uniform vec3 uPipe; uniform vec3 uInk; uniform vec3 uHelmetPri; uniform vec3 uSkin; uniform vec3 uHair; uniform vec3 uHoodCol; uniform vec3 uIris;
uniform vec2 uHood; uniform float uRow; uniform float uBelts; uniform vec3 uEye; uniform float uBeard; uniform float uDust; uniform vec2 uBare;
varying vec3 vRest; varying vec3 vRestN; varying vec2 vFigUv; varying vec2 vLook;
float figRough; float figMetal; float figCoat; float figHelm; vec3 figNrm;
vec3 figPerturb(vec3 N, vec3 m) {
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition); vec2 s0 = dFdx(vFigUv), s1 = dFdy(vFigUv); vec3 a = cross(q1, N), b = cross(N, q0);
  vec3 T = a * s0.x + b * s1.x, U = a * s0.y + b * s1.y; float d = max(dot(T, T), dot(U, U)), s = d == 0.0 ? 0.0 : inversesqrt(d); return normalize(T * (m.x * s) + U * (m.y * s) + N * m.z);
}
float figNoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec4 k = vec4(0.0, 57.0, 113.0, 170.0) + dot(i, vec3(1.0, 57.0, 113.0)); vec4 a = fract(sin(k) * 43758.5453), b = fract(sin(k + 1.0) * 43758.5453); vec4 m = mix(a, b, f.x); return mix(mix(m.x, m.y, f.y), mix(m.z, m.w, f.y), f.z); }
float figIn(float a, float b, float x) { return step(a, x) * step(x, b); }
`;
const num = (x) => x.toFixed(4), SHOULDER = REST[B.upperL], WRIST = REST[B.handL];
// Parts: 0 overalls, 1 gloves, 2 boots, 3 head, 4 hair, 5 helmet, 6 carbon, 7 cloth, 8 foam, 9 soles, 10 gloves in the hand
const FRAG = `
{
  int part = int(vLook.x + 0.5); bool limp = part == ${PART_LIMP}; if (limp) part = 1; if (part == 2 && vRest.y < 0.0166) part = 9; vec3 c = uDark; figRough = 0.88; figMetal = 0.0; figCoat = 0.0; figHelm = 0.0;
  vec3 mk = texture2D(uSuitMask, vFigUv).rgb; vec3 hm = texture2D(uHMap, vFigUv).rgb; vec3 orm = texture2D(uHOrm, vFigUv).rgb; figNrm = texture2D(uHNrm, vFigUv).xyz * 2.0 - 1.0; figNrm.xy *= 0.85;
  float bk = step(0.5, vFigUv.x); vec4 r = bk > 0.5 ? vec4(0.75, 0.151, 0.150, 0.0275) : vec4(0.25, 0.2220, 0.122, 0.0215); vec2 e = (vFigUv - r.xy) / r.zw; // the charts are mirrored, so is the lettering
  float ink = texture2D(uNames, vec2(bk * 0.5 + 0.25 - 0.25 * clamp(e.x, -1.0, 1.0), (uRow + clamp(e.y * 0.5 + 0.5, 0.03, 0.97)) / ${ROWS}.0)).r * step(abs(e.x), 1.0) * step(abs(e.y), 1.0);
  // Sleeve, trunk and palm have charts of their own that meet along the edges of the faces. So that no colour ends there, the line is drawn by the place on the body.
  vec2 arm = vec2(${num(FIGURE.arm[0])}, ${num(FIGURE.arm[1])}); float along = dot(vec2(abs(vRest.x), vRest.y) - vec2(${num(SHOULDER[0])}, ${num(SHOULDER[1])}), arm);
  if (part == 0) {
    float p0 = along - 0.055, p1 = abs(vRest.x) - 0.205, pk = max(0.03 - abs(p0 - p1), 0.0) / 0.03, hole = min(p0, p1) - pk * pk * 0.0075 + 0.022, wide = max(fwidth(hole), 0.0004), up = step(1.22, vRest.y);
    float sleeve = smoothstep(-wide, wide, hole) * up * max(step(vFigUv.y, 0.5505), 1.0 - smoothstep(0.070, 0.0705, along)); mk = mix(mk, vec3(1.0, 0.0, 0.0), sleeve); // the sleeves one sees from the cockpit
    mk.b = max(mk.b, (1.0 - smoothstep(0.0008, 0.0008 + 2.0 * wide, abs(hole - 0.002))) * up * step(along, 0.20));
    c = mix(mix(mix(uDark, uPri, mk.r), uPipe, mk.g), uInk, ink) * (1.0 - 0.45 * mk.b) * (0.93 + 0.14 * figNoise(vRest * 90.0)); figRough = 0.90 - 0.10 * mk.g;
    if (uBelts > 0.0 && vRest.z > 0.0) {
      float w = abs(abs(vRest.x) - mix(0.030, 0.092, smoothstep(1.10, 1.30, vRest.y))), open = 1.0 - uBelts;
      float s = (1.0 - smoothstep(0.0225, 0.0240, w)) * figIn(1.095 + open * 0.42, 1.48, vRest.y); s = max(s, (1.0 - smoothstep(0.022, 0.024, abs(vRest.y - 1.055))) * step(open * 0.2, abs(vRest.x) + 0.0001));
      c = mix(c, uAcc * 0.75, s); figRough = mix(figRough, 0.6, s); c = mix(c, vec3(0.32), (1.0 - smoothstep(0.030, 0.032, length(vRest.xy - vec2(0.0, 1.075)))) * step(0.99, uBelts));
    }
  } else if (part == 1) { if (!limp) mk.r *= 1.0 - smoothstep(-0.0105, -0.0095, dot(vec3(abs(vRest.x), vRest.yz) - vec3(${num(WRIST[0])}, ${num(WRIST[1])}, ${num(WRIST[2])}), vec3(${FIGURE.palm.map(num).join(", ")}))); c = mix(mix(uDark * 0.92, uPri * 0.9, mk.r), uPipe, mk.g) * (1.0 - 0.4 * mk.b); figRough = 0.82; if (!limp && (vRest.x > 0.0 ? uBare.x : uBare.y) > 0.5) { float cuff = smoothstep(0.6115, 0.6125, along); c = mix(uDark, uSkin * (0.92 + 0.14 * figNoise(vRest * 150.0)), cuff); figRough = mix(0.9, 0.55, cuff); } }
  else if (part == 2) { c = mix(mix(mix(vec3(0.018), uPri, mk.r), uPipe, mk.g), vec3(0.55), mk.b * 0.6); figRough = 0.62; }
  else if (part == 9) { c = vec3(0.055); figRough = 0.95; }
  ${PORTRAIT_FRAGMENT}
  else if (part == 3) {
    vec3 p = vRest; float ax = abs(p.x), n = figNoise(p * 160.0), front = step(0.055, p.z); c = uSkin * (0.94 + 0.12 * n);
    vec3 ck = (vec3(ax, p.yz) - vec3(0.044, 1.640, 0.070)) * 38.0; c = mix(c, uSkin * vec3(1.12, 0.74, 0.68), 0.45 * exp(-dot(ck, ck)) + 0.25 * exp(-pow((p.y - 1.640) * 90.0, 2.0) - pow(ax * 60.0, 2.0)) * step(0.09, p.z)); c = mix(c, uSkin * vec3(1.05, 0.78, 0.72), step(0.0775, ax) * 0.5);
    float jaw = smoothstep(1.640, 1.615, p.y) * smoothstep(-0.01, 0.03, p.z) * smoothstep(1.535, 1.560, p.y); jaw = max(jaw, (1.0 - smoothstep(0.026, 0.034, ax)) * smoothstep(1.612, 1.618, p.y) * (1.0 - smoothstep(1.624, 1.632, p.y)) * step(0.07, p.z)); c = mix(c, c * 0.35 + uHair * 0.45, uBeard * jaw * (0.55 + 0.45 * n));
    float lip = (1.0 - smoothstep(0.0055, 0.0110, abs(p.y - 1.6066 + ax * ax * 3.0))) * (1.0 - smoothstep(0.019, 0.025, ax)) * step(0.075, p.z); c = mix(c, uSkin * vec3(0.92, 0.52, 0.50), lip * 0.75); figRough = mix(0.52, 0.40, lip);
    float brow = (1.0 - smoothstep(0.0035, 0.0062, abs(p.y - 1.6985 + pow((ax - 0.026) * 9.0, 2.0) * 0.06))) * smoothstep(0.010, 0.015, ax) * (1.0 - smoothstep(0.044, 0.051, ax)) * front; c = mix(c, uHair, brow * (0.65 + 0.35 * figNoise(p * vec3(900.0, 300.0, 300.0))));
    vec3 q = vec3(ax - 0.031, p.y - 1.675, p.z - 0.0735); float ball = (1.0 - smoothstep(0.0128, 0.0134, length(q))) * step(0.004, q.z) * step(abs(q.y), 0.0074);
    if (ball > 0.0) { vec2 g = vec2(q.x * sign(p.x) - uEye.x * 0.006, q.y - uEye.y * 0.006); float ir = length(g); vec3 w = vec3(0.72, 0.70, 0.67) * (0.62 + 0.38 * smoothstep(0.0075, -0.003, q.y)); w = mix(w, uIris, 1.0 - smoothstep(0.0050, 0.0056, ir)); w = mix(w, vec3(0.008), 1.0 - smoothstep(0.0021, 0.0026, ir)); float lid = step(0.0070 - uEye.z * 0.0145, q.y); c = mix(c, mix(w, uSkin * 0.82, lid), ball); figRough = mix(figRough, 0.12, ball * (1.0 - lid)); }
    c = mix(c, c * 0.45, (1.0 - smoothstep(0.0006, 0.0018, abs(q.y - 0.0078))) * step(length(q.xz), 0.0150) * step(0.0, q.z));
    if (uHood.x > 0.5 && p.y - 0.35 * p.z > uHood.y) { // one opening for both eyes with a hem, drawn cloth, folds under the chin
      vec2 o = abs(vec2(ax, p.y - 1.680)) - vec2(0.047, 0.015); float hem = p.z > 0.03 ? length(max(o, 0.0)) + min(max(o.x, o.y), 0.0) - 0.011 : 1.0;
      if (hem > 0.0) { float fold = smoothstep(1.500, 1.525, p.y) * (1.0 - smoothstep(1.560, 1.592, p.y)) * smoothstep(0.1, 0.9, sin((p.y + 0.22 * ax) * 330.0 + 3.0 * figNoise(p * 28.0)));
        c = uHoodCol * (0.86 + 0.10 * figNoise(p * 260.0) + 0.10 * figNoise(p * vec3(26.0, 14.0, 26.0))) * (1.0 - 0.34 * fold) * (1.0 - 0.30 * (1.0 - smoothstep(0.0030, 0.0042, hem)) * smoothstep(0.0, 0.0008, hem)); figRough = 0.95; }
      else c *= mix(1.0, 0.62, smoothstep(-0.006, 0.0, hem));
    }
  }
  else if (part == 4) { float s = figNoise(vRest * vec3(420.0, 60.0, 60.0)), wet = figNoise(vRest * vec3(120.0, 26.0, 34.0) + 7.0); c = uHair * (0.34 + 0.50 * s) * (0.62 + 0.62 * wet); figRough = 0.30 + 0.22 * s + 0.12 * wet; }
  else if (part == ${PART_HELMET}) {
    figHelm = 1.0; c = hm; vec3 hN = normalize(vRestN); float lum = dot(c, vec3(0.299, 0.587, 0.114)); // the same paint as on the helmet in the cockpit
    float vm = smoothstep(0.050, 0.095, vRest.z) * smoothstep(-0.026, 0.002, vRest.y) * (1.0 - smoothstep(0.068, 0.095, vRest.y)) * smoothstep(0.18, 0.48, hN.z) * (1.0 - smoothstep(0.20, 0.44, lum));
    float red = smoothstep(0.05, 0.18, c.r - max(c.g, c.b)), shell = smoothstep(0.38, 0.68, lum) * (1.0 - red); vec3 a = uHelmetPri * (0.45 + 0.95 * lum), b = uAcc * (0.42 + 0.90 * lum); float db = 1.0 - smoothstep(0.08, 0.25, max(uHelmetPri.r, max(uHelmetPri.g, uHelmetPri.b)));
    c = mix(c, mix(a, b, db * 0.85), red * 0.96 * (1.0 - vm)); c = mix(c, mix(a, b, 0.48), shell * 0.68 * (1.0 - vm));
    float fr = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 1.85); vec3 ir = mix(vec3(0.04, 0.05, 0.08), vec3(0.96, 0.48, 0.10), smoothstep(0.06, 0.48, fr)); ir = mix(ir, vec3(0.16, 0.64, 0.98), smoothstep(0.45, 0.90, fr)); c = mix(c, ir, vm * 0.92);
    figRough = mix(orm.g * 0.32, 0.045, vm); figMetal = mix(orm.b * 0.35, 0.92, vm); figCoat = 1.0;
  }
  else if (part == 6) { c = vec3(0.022) + 0.012 * step(0.5, fract((vRest.x + vRest.y) * 160.0)); figRough = 0.38; figCoat = 0.35; }
  else if (part == 7) { c = uHoodCol * 0.9; figRough = 0.95; }
  else { c = vec3(0.030, 0.031, 0.034); figRough = 0.93; }
  if (part < 3 || part == 9) c = mix(c, vec3(0.27, 0.23, 0.18), uDust * smoothstep(0.50, 0.0, vRest.y) * (0.5 + 0.5 * figNoise(vRest * 24.0)));
  diffuseColor.rgb = c;
}`;

const SKINS = [0xe8b896, 0xd9a47e, 0xc68b62, 0x9a6440, 0x6f452b, 0xf0c6a6],
  HAIRS = [0x15110e, 0x2a1a10, 0x4a2f1b, 0x7a5532, 0xa88350, 0x3a2416],
  IRISES = [0x2f1c10, 0x4a3018, 0x3c5a6e, 0x4d6040, 0x24140c];

/** What all figures share: shape, charts and lettering. Built once while loading. */
export class FigureKit {
  constructor({ THREE, scene = null, teams = [], applyWorldAtmosphere = null, doc = globalThis.document }) {
    this.THREE = THREE;
    this.atmosphere = applyWorldAtmosphere;
    this.teams = teams;
    this.doc = doc;
    this.bones = BONES;
    const f = withGloves(readFigure()), src = scene?.getObjectByName?.("AR-01 / hero helmet");
    let helm = null;
    src?.traverse?.((o) => { if (o.isMesh && !helm) helm = o; });
    const M = new THREE.Matrix4();
    let hg, own = false; // the helmet of the car itself, so that nobody sees the change
    if (helm) {
      helm.updateWorldMatrix(true, false);
      src.parent.updateWorldMatrix(true, false);
      M.copy(src.parent.matrixWorld).invert().multiply(helm.matrixWorld);
      hg = helm.geometry;
    }
    else {
      hg = new THREE.SphereGeometry(0.135, 28, 20);
      hg.scale(0.96, 1.08, 1.28);
      M.makeTranslation(0, 0.02, 0);
      own = true;
    }
    M.premultiply(new THREE.Matrix4().makeTranslation(HELMET_AT[0], HELMET_AT[1], HELMET_AT[2]));
    const inRig = M.clone();
    this.helmInv = M.clone().invert();
    const N3 = new THREE.Matrix3().getNormalMatrix(inRig);
    const hp = hg.attributes.position,
      hn = hg.attributes.normal,
      hu = hg.attributes.uv,
      hi = hg.index,
      nh = hp.count,
      n = f.look.length / 2,
      tot = n + nh,
      v = new THREE.Vector3();
    const join = (a, k, T) => {
      const o = new T(tot * k);
      o.set(a);
      return o;
    },
      P = join(f.position, 3, Float32Array),
      No = join(f.normal, 3, Float32Array),
      U = join(f.uv, 2, Float32Array),
      SI = join(f.skinIndex, 4, Uint8Array),
      SW = join(f.skinWeight, 4, Float32Array),
      L = join(f.look, 2, Float32Array);
    for (let i = 0; i < n; i++) if (L[i * 2] === 9) L[i * 2] = 2; // the shader finds the sole by its height: across a seam from 2 to 9 it would paint everything in between
    for (let i = 0; i < nh; i++) {
      const j = n + i;
      v.fromBufferAttribute(hp, i).applyMatrix4(M).toArray(P, j * 3);
      v.fromBufferAttribute(hn, i).applyMatrix3(N3).normalize().toArray(No, j * 3);
      U[j * 2] = hu ? hu.getX(i) : 0;
      U[j * 2 + 1] = hu ? hu.getY(i) : 0;
      SI[j * 4] = B.helmet;
      SW[j * 4] = 1;
      L[j * 2] = PART_HELMET;
      L[j * 2 + 1] = 1;
    }
    const nf = f.index.length, ni = hi ? hi.count : nh, I = new Uint16Array(nf + ni);
    I.set(f.index);
    for (let i = 0; i < ni; i++) I[nf + i] = n + (hi ? hi.getX(i) : i);
    this.triangles = I.length / 3;
    const g = this.geometry = new THREE.BufferGeometry(),
      put = (name, a, k) => g.setAttribute(name, new THREE.BufferAttribute(a, k));
    put("position", P, 3);
    put("normal", No, 3);
    put("uv", U, 2);
    put("skinIndex", SI, 4);
    put("skinWeight", SW, 4);
    put("aLook", L, 2);
    g.setIndex(new THREE.BufferAttribute(I, 1));
    if (own) hg.dispose();
    const flat = (r, gg, b) => {
      const t = new THREE.DataTexture(new Uint8Array([r, gg, b, 255]), 1, 1);
      t.needsUpdate = true;
      return t;
    },
      m = helm?.material;
    this.hMap = m?.map ?? flat(235, 235, 235);
    this.hNrm = m?.normalMap ?? flat(128, 128, 255);
    this.hOrm = m?.roughnessMap ?? flat(0, 160, 40);
    const tex = (c) => {
      const t = new THREE.CanvasTexture(c);
      t.flipY = false;
      t.anisotropy = 4;
      return t;
    };
    this.mask = doc ? tex(drawSuit(doc)) : flat(0, 0, 0);
    this.names = doc ? tex(drawNames(doc, teams)) : flat(0, 0, 0);
  }
  /** The helmet's own pictures belong to the car and stay. */
  dispose() {
    this.geometry.dispose();
    this.mask.dispose();
    this.names.dispose();
    this.faces?.then(image => image?.close?.());
    this.paper?.dispose();
    if (this.heads) { for (const h of this.heads) h?.dispose?.(); this.heads = null; }
    this.disposed = true;
    this.championReady?.then(hero => {
      hero?.geometry.dispose();
      hero?.map.dispose();
      hero?.map.image.close?.();
    });
  }
}

export class DriverFigure {
  constructor(kit, scene) {
    const { THREE } = kit, col = (h) => ({ value: new THREE.Color(h) }), val = (value) => ({ value });
    this.kit = kit;
    this.u = { uSuitMask: val(kit.mask), uNames: val(kit.names), uHMap: val(kit.hMap), uHNrm: val(kit.hNrm), uHOrm: val(kit.hOrm), uHelmInv: val(kit.helmInv), uDark: col(SUIT_DARK), uPri: col(0x888888), uAcc: col(0xcccccc), uPipe: col(0xffffff), uInk: col(0xffffff), uHelmetPri: col(0xffffff), uSkin: col(SKINS[0]), uHair: col(HAIRS[0]), uHoodCol: col(0xdedcd4), uIris: col(IRISES[0]), uHood: val(new THREE.Vector2(1, 1.4)), uRow: val(0), uBelts: val(1), uEye: val(new THREE.Vector3()), uBeard: val(0), uDust: val(0), uBare: val(new THREE.Vector2()) };
    this.portrait = null;
    this.portraitBare = false;
    this.u.uPortrait = val(new THREE.Vector2(-1, -1));
    this.u.uPortraitMap = val(kit.mask);
    const mat = this.material = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.045 });
    mat.userData.hasAtmo = true;
    mat.customProgramCacheKey = () => "apex_driver_figure_4";
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = VERT_HEAD + s.vertexShader.replace("#include <beginnormal_vertex>", VERT_NORMAL).replace("#include <begin_vertex>", VERT);
      s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\n${FRAG_HEAD}`)
      .replace("#include <map_fragment>", FRAG).replace("#include <roughnessmap_fragment>", "float roughnessFactor = figRough;").replace("#include <metalnessmap_fragment>", "float metalnessFactor = figMetal;")
      .replace("#include <normal_fragment_maps>", "if (figHelm > 0.5) normal = figPerturb(normal, figNrm);").replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\nmaterial.clearcoat *= figCoat;")
      .replace("#include <aomap_fragment>", "float figAO = mix(0.35, 1.0, vLook.y); reflectedLight.indirectDiffuse *= figAO; reflectedLight.indirectSpecular *= figAO; reflectedLight.directDiffuse *= mix(0.72, 1.0, vLook.y);");
      kit.atmosphere?.(s, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
      if (s.vertexShader.includes("vAtmoWorldPos")) s.vertexShader = s.vertexShader.replace("#include <skinning_vertex>", "#include <skinning_vertex>\nvAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    };
    this.bones = NAMES.map((n) => {
      const b = new THREE.Bone();
      b.name = `driver ${n}`;
      b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false;
      return b;
    });
    const mesh = this.mesh = new THREE.SkinnedMesh(kit.geometry, mat);
    mesh.name = "driver figure";
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.visible = false;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.6);
    mesh.bind(new THREE.Skeleton(this.bones, REST.map((r) => new THREE.Matrix4().makeTranslation(-r[0], -r[1], -r[2]))), new THREE.Matrix4());
    mesh.bindMode = THREE.DetachedBindMode; // the bones stand in the world; "attached" would take the last frame's place of the car off again
    scene?.add(mesh);
    this.car = null;
    this.back = new THREE.Matrix4();
    mesh.onBeforeRender = () => { if (this.car) mesh.matrixWorld.multiplyMatrices(this.car.matrixWorld, this.back); };
    this.hairB = false;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.skeleton.dispose();
    this.portraitMap?.dispose();
    this.portraitMap = null;
    this.material.dispose();
  }
  /** Overalls of a team and a face of one's own. */
  dress(team, seed = 1) {
    const u = this.u,
      t = team ?? {},
      pri = t.primaryHex ?? 0x8a2020,
      r = (k) => {
      const x = Math.sin((seed + 1) * (k + 1) * 78.233) * 43758.5453;
      return x - Math.floor(x);
    };
    u.uPri.value.setHex(pri);
    u.uAcc.value.setHex(t.accentHex ?? 0xdddddd);
    u.uPipe.value.setHex(t.suitPipingHex ?? t.accentHex ?? 0xffffff);
    u.uHelmetPri.value.setHex(t.helmetHex ?? pri);
    const c = u.uPri.value;
    u.uInk.value.setHex(0.3 * c.r + 0.59 * c.g + 0.11 * c.b > 0.28 ? 0x0d0f14 : 0xf4f4f0);
    const row = this.kit.teams.findIndex((q) => q.id === t.id);
    u.uRow.value = row < 0 ? ROWS - 1 : row % ROWS;
    u.uSkin.value.setHex(SKINS[Math.floor(r(1) * SKINS.length)]);
    const dark = u.uSkin.value.r < 0.4;
    u.uHair.value.setHex(HAIRS[Math.floor(r(2) * (dark ? 2 : HAIRS.length))]);
    u.uIris.value.setHex(IRISES[Math.floor(r(3) * (dark ? 2 : IRISES.length))]);
    u.uHoodCol.value.setHex(r(4) < 0.6 ? 0xdedcd4 : 0x1b1d22);
    this.hairB = r(5) < 0.35;
    u.uBeard.value = this.hairB ? 0 : r(6) < 0.45 ? 0.35 + 0.65 * r(7) : 0.12;
    u.uDust.value = 0;
    if (this.portrait !== null) paintPortrait(this);
  }
  /** The default (null) is the ordinary driver. Levels 0..5 are a
   * six-tier progression on the bare head only, even when carrying a helmet. */
  setPortrait(level = null) {
    this.portrait = Number.isInteger(level) && level >= 0 && level <= 5 ? level : null;
    const pending = paintPortrait(this);
    showPortrait(this);
    return pending;
  }
  /** Whoever sits in a car is drawn where the car is drawn, also when it is put there after the pose was made. Null: on his own feet. */
  seat(car) {
    if (car) this.back.copy(car.matrixWorld).invert(); else if (this.car) this.mesh.matrixWorld.identity();
    this.car = car;
  }
  /** Too small to see, at a place in the picture. */
  speck(x, y, z) {
    for (const b of this.bones) {
      const e = b.matrixWorld.elements;
      e.fill(0);
      e[0] = e[5] = e[10] = 0.0005;
      e[12] = x;
      e[13] = y;
      e[14] = z;
      e[15] = 1;
    }
    this.mesh.boundingSphere.center.set(x, y, z);
  }
  /** Take over the joints of a Mover. `hide` leaves out the head, for a camera that looks through these eyes; `ownWheel`: the car's own wheel is drawn instead. */
  pose(m, hide = false, ownWheel = false) {
    const b = m.body,
      P = m.props,
      H = P.helmet,
      bare = (H.f !== AT.HEAD || (!H.on && this.portrait !== null)) && m.hood.v < 0.96,
      size = (i, k) => set(b.size[i], k, k, k),
      put = (i, p, on) => {
      copy(b.pos[i], p.wp);
      copy(b.rot[i], p.wq);
      size(i, on ? 1 : 0);
    };
    put(B.helmet, H, H.on && !hide);
    put(B.wheel, P.wheel, P.wheel.on && !ownWheel);
    put(B.headrest, P.headrest, P.headrest.on);
    put(B.cloth, P.cloth, P.cloth.on);
    for (let i = 0; i < 2; i++) {
      const o = P[GLOVES[i]], k = i ? B.gloveR : B.gloveL;
      put(k, o, o.on);
      if (o.on) b.size[k][1] = mix(0.95, 0.42, clamp((o.held - 0.1) / 0.4, 0, 1)); // empty, it falls flat
    }
    size(B.hairA, bare && !this.hairB && !hide ? 1 : 0);
    size(B.hairB, bare && this.hairB && !hide ? 1 : 0);
    size(B.head, hide ? 0 : 1);
    size(B.hans, 1);
    for (let i = 0; i < NB; i++) {
      const q = b.rot[i],
        p = b.pos[i],
        s = b.size[i],
        x = q[0],
        y = q[1],
        z = q[2],
        w = q[3],
        e = this.bones[i].matrixWorld.elements;
      e[0] = (1 - 2 * (y * y + z * z)) * s[0];
      e[1] = 2 * (x * y + z * w) * s[0];
      e[2] = 2 * (x * z - y * w) * s[0];
      e[4] = 2 * (x * y - z * w) * s[1];
      e[5] = (1 - 2 * (x * x + z * z)) * s[1];
      e[6] = 2 * (y * z + x * w) * s[1];
      e[8] = 2 * (x * z + y * w) * s[2];
      e[9] = 2 * (y * z - x * w) * s[2];
      e[10] = (1 - 2 * (x * x + y * y)) * s[2];
      e[12] = p[0];
      e[13] = p[1];
      e[14] = p[2];
    }
    const u = this.u, h = clamp(m.hood.v, 0, 1);
    this.portraitBare = !hide && h === 0 && (!H.on || H.f !== AT.HEAD);
    showPortrait(this);
    u.uHood.value.set(h > 0 ? 1 : 0, mix(1.835, 1.42, h));
    u.uBelts.value = clamp(m.belts.v, 0, 1);
    u.uBare.value.set(m.bare[0], m.bare[1]);
    u.uEye.value.set(m.gazeX, m.gazeY, clamp(m.blink, 0, 1));
    this.mesh.boundingSphere.center.set(b.pelvis[0], b.pelvis[1], b.pelvis[2]);
  }
}
